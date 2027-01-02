locals {
  alert_target = {
    refId  = "A"
    type   = "json"
    source = "url"
    parser = "jq-backend"
    format = "table"
  }
  json_post = { method = "POST", body_type = "raw", body_content_type = "application/json" }

  # D1 rows per UTC day. A daily plan limit applies as is. A monthly allowance resets on the
  # subscription renewal date, so its daily share is a thirtieth: a day over 80% of it is on pace
  # to exceed the month.
  d1_daily_allowances = {
    for key, plan in local.workers_plans.plans : key => {
      reads   = plan.d1.period == "month" ? floor(plan.d1.rowsRead / 30) : plan.d1.rowsRead
      writes  = plan.d1.period == "month" ? floor(plan.d1.rowsWritten / 30) : plan.d1.rowsWritten
      summary = plan.d1.period == "month" ? "a thirtieth of its monthly ${plan.name} D1 {{ $labels.quota }} allowance in one UTC day" : "its daily ${plan.name} D1 {{ $labels.quota }} allowance"
    }
  }

  freshness_targets = {
    for env, config in local.environments : env => merge(local.alert_target, {
      datasource = local.datasources[env]
      url        = "/accounts/${config.account_id}/d1/database/${config.database_id}/query"
      url_options = merge(local.json_post, {
        data = jsonencode({
          sql = <<-SQL
            SELECT (unixepoch() * 1000 - observed_at) / 3600000.0 AS age_hours
            FROM observations
            WHERE observed_at <= unixepoch() * 1000
              AND observed_at > unixepoch('now', '-14 days') * 1000
            ORDER BY observed_at DESC
            LIMIT 1
          SQL
        })
      })
      root_selector = "if .success and .result[0].success then .result[0].results[] else error(\"D1 freshness query failed\") end"
      columns       = [{ selector = "age_hours", text = "age_hours", type = "number" }]
    })
  }

  weather_freshness_targets = {
    for env, target in local.freshness_targets : env => merge(target, {
      url_options = merge(local.json_post, {
        data = jsonencode({ sql = file("${path.module}/queries/weather-freshness.sql") })
      })
    })
  }

  jma_issue_targets = {
    for env, target in local.freshness_targets : env => merge(target, {
      url_options = merge(local.json_post, {
        data = jsonencode({ sql = file("${path.module}/queries/jma-issues.sql") })
      })
      columns = [
        { selector = "dataset", text = "dataset", type = "string" },
        { selector = "reason", text = "reason", type = "string" },
        { selector = "example_station", text = "example_station", type = "string" },
        { selector = "stations", text = "stations", type = "number" }
      ]
    })
  }

  forecast_limits = jsondecode(file("${path.module}/../../apps/worker/src/forecast/limits.json"))
  forecast_budget_targets = {
    for env, target in local.freshness_targets : env => merge(target, {
      url_options = merge(local.json_post, {
        data = jsonencode({
          sql    = file("${path.module}/queries/forecast-budget.sql")
          params = [tostring(local.forecast_limits[env].day), tostring(local.forecast_limits[env].webDay)]
        })
      })
      root_selector = "if .success and .result[0].success then .result[0].results[] else error(\"D1 forecast budget query failed\") end"
      columns       = [{ selector = "used_pct", text = "used_pct", type = "number" }]
    })
  }

  d1_budget_targets = {
    for env, config in local.environments : env => merge(local.alert_target, {
      datasource = local.datasources[env]
      url        = "/graphql"
      url_options = merge(local.json_post, {
        data = jsonencode({
          query     = <<-GQL
            query DailyQuota($account: string!, $day: Date!) {
              viewer {
                accounts(filter: {accountTag: $account}) {
                  d1AnalyticsAdaptiveGroups(limit: 1, filter: {date_geq: $day, date_leq: $day}) {
                    sum { rowsRead rowsWritten }
                  }
                }
              }
            }
          GQL
          variables = { account = config.account_id, day = "$${__timeTo:date:YYYY-MM-DD}" }
        })
      })
      # A valid, empty UTC day has zero consumption. Missing accounts and GraphQL errors
      # must surface as query errors even when Cloudflare returns HTTP 200.
      root_selector = <<-JQ
        if (.errors | length) > 0 or (.data.viewer.accounts | length) != 1 then
          error("D1 analytics unavailable")
        else
          .data.viewer.accounts[0].d1AnalyticsAdaptiveGroups
          | if type != "array" then error("Missing D1 analytics")
            elif length == 0 then {rowsRead: 0, rowsWritten: 0}
            else .[0].sum end
          | if (.rowsRead | type) != "number" or (.rowsWritten | type) != "number" then
              error("Missing D1 row counts")
            else
              {quota: "reads", used_pct: (.rowsRead * 100 / ${local.d1_daily_allowances[config.workers_plan].reads})},
              {quota: "writes", used_pct: (.rowsWritten * 100 / ${local.d1_daily_allowances[config.workers_plan].writes})}
            end
        end
      JQ
      columns = [
        { selector = "quota", text = "quota", type = "string" },
        { selector = "used_pct", text = "used_pct", type = "number" }
      ]
    })
  }
}

locals {
  log_target = { refId = "A", datasource = local.loki, editorMode = "code", queryType = "instant" }

  error_log_targets = {
    for env, stream in local.log_streams : env => merge(local.log_target, {
      expr = "sum(count_over_time(${stream} |= `\"operation\":\"error\"` [15m])) or vector(0)"
    })
  }

  export_log_targets = {
    for env, stream in local.log_streams : env => merge(local.log_target, {
      expr = "sum(count_over_time(${stream} |= `\"elapsedMs\":` [30m])) or vector(0)"
    })
  }

  ai_limit_log_targets = {
    for env, stream in local.log_streams : env => merge(local.log_target, {
      expr = "sum(count_over_time(${stream} |= `\"operation\":\"request\"` |= `\"limit\":` | json | __error__=\"\" | limit=\"requests\" or limit=\"reads\" | route=\"/mcp\" or client=~\"chatgpt-user|openai-mcp|claude-user\" | client!=\"release-check\" [1h])) or vector(0)"
    })
  }
}

# The replacement App Platform receiver requires Grafana 13.4. The existing
# Cloud stack can also run 13.3, which supports this provisioning API.
resource "grafana_contact_point" "operations" {
  name = "Powdercrawl operations"
  email {
    addresses = [var.alert_email]
  }

  dynamic "slack" {
    for_each = local.slack_alerts_enabled ? [1] : []
    content {
      url = var.slack_webhook_url
    }
  }
}

resource "grafana_rule_group" "operations" {
  name             = "Powdercrawl operations"
  folder_uid       = grafana_folder.powdercrawl.uid
  interval_seconds = 300

  dynamic "rule" {
    for_each = merge(
      { for env, target in local.freshness_targets : "freshness-${env}" => {
        title      = "Stale hourly observations (${env})"
        summary    = "Check hourly ingestion in ${env}. The newest served observation is over two hours old or unavailable."
        labels     = { environment = env }
        target     = target
        expression = "$A > 2"
        no_data    = "Alerting"
        # JMA occasionally publishes over an hour late; let the :05 and :10 retries land before alerting.
        pending = "10m"
      } },
      { for env, target in local.weather_freshness_targets : "weather-freshness-${env}" => {
        title      = "Stale AMeDAS weather (${env})"
        summary    = "Check AMeDAS map ingestion in ${env}. The newest hourly weather is over two hours old or unavailable. Backfill missing hours with dataset=amedas."
        labels     = { environment = env }
        target     = target
        expression = "$A > 2"
        no_data    = "Alerting"
        pending    = "10m"
      } },
      { for env, target in local.jma_issue_targets : "jma-issues-${env}" => {
        title      = "JMA station data warnings (${env})"
        summary    = "JMA {{ $labels.dataset }} in ${env} reported {{ $labels.reason }} at {{ $values.A.Value }} station(s), including {{ $labels.example_station }}. Check jma_issues in D1 for affected fields and pending repairs."
        labels     = { environment = env }
        target     = target
        expression = "$A > 0"
        no_data    = "NoData"
      } },
      { for env, target in local.d1_budget_targets : (env == "production" ? "d1-budget" : "d1-budget-${env}") => {
        title      = "D1 daily allowance (${env})"
        summary    = "The ${env} Cloudflare account has consumed at least 80% of ${local.d1_daily_allowances[local.environments[env].workers_plan].summary}."
        labels     = { scope = "account", environment = env }
        target     = target
        expression = "$A >= 80"
        no_data    = "NoData"
      } },
      { for env, target in local.forecast_budget_targets : "forecast-budget-${env}" => {
        title      = "Daily forecast allowance (${env})"
        summary    = "The ${env} Worker has reserved {{ $values.A.Value }}% of its daily Open-Meteo allowance or of the share for web pages. Check forecast cache misses and clients on the traffic dashboard. The allowance resets at 00:00 UTC."
        labels     = { environment = env }
        target     = target
        expression = "$A >= 80"
        no_data    = "NoData"
      } },
      { for env, target in local.error_log_targets : "worker-errors-${env}" => {
        title      = "Worker errors (${env})"
        summary    = "The ${env} Worker logged a handled error in the last 15 minutes. Open the error panel of its traffic dashboard, then the trace with the same trace_id."
        labels     = { environment = env }
        target     = target
        expression = "$A > 0"
        no_data    = "NoData"
        range      = 900
      } },
      { for env, target in local.export_log_targets : "log-export-${env}" => {
        title      = "Log export stopped (${env})"
        summary    = "No Cron summary line from the ${env} Worker reached Grafana in 30 minutes. Check the Cron triggers in Cloudflare, then the powdercrawl-grafana-logs destination and its token."
        labels     = { environment = env }
        target     = target
        expression = "$A < 1"
        no_data    = "Alerting"
        range      = 1800
      } },
      { for env, target in local.ai_limit_log_targets : "ai-rate-limit-${env}" => {
        title      = "AI clients over a budget (${env})"
        summary    = "MCP requests or ChatGPT and Claude fetches were refused by a ${env} Worker budget in the last hour. Compare the budget panel of the traffic dashboard with their usage, and raise that budget if the traffic is legitimate."
        labels     = { environment = env }
        target     = target
        expression = "$A > 0"
        no_data    = "NoData"
        range      = 3600
      } }
    )
    content {
      uid            = "powdercrawl-${rule.key}"
      name           = rule.value.title
      labels         = rule.value.labels
      annotations    = { summary = rule.value.summary }
      condition      = "B"
      no_data_state  = rule.value.no_data
      exec_err_state = "Error"
      for            = try(rule.value.pending, "0s")

      data {
        ref_id         = "A"
        datasource_uid = rule.value.target.datasource.uid
        model          = jsonencode(rule.value.target)
        relative_time_range {
          from = try(rule.value.range, 300)
          to   = 0
        }
      }
      data {
        ref_id         = "B"
        datasource_uid = "__expr__"
        model = jsonencode({
          refId      = "B"
          type       = "math"
          expression = rule.value.expression
          datasource = { type = "__expr__", uid = "__expr__" }
        })
        relative_time_range {
          from = 0
          to   = 0
        }
      }
      notification_settings {
        contact_point = grafana_contact_point.operations.name
      }
    }
  }
}
