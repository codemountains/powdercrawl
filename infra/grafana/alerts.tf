locals {
  alert_target = {
    refId  = "A"
    type   = "json"
    source = "url"
    parser = "jq-backend"
    format = "table"
  }
  json_post = { method = "POST", body_type = "raw", body_content_type = "application/json" }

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

  obsdl_freshness_targets = {
    for env, target in local.freshness_targets : env => merge(target, {
      url_options = merge(local.json_post, {
        data = jsonencode({ sql = file("${path.module}/queries/obsdl-freshness.sql") })
      })
      columns = [{ selector = "overdue", text = "overdue", type = "number" }]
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
              {quota: "reads", used_pct: (.rowsRead * 100 / 5000000)},
              {quota: "writes", used_pct: (.rowsWritten * 100 / 100000)}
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

# The replacement App Platform receiver requires Grafana 13.4. The existing
# Cloud stack can also run 13.3, which supports this provisioning API.
resource "grafana_contact_point" "operations" {
  name = "Powdercrawl operations"
  email {
    addresses = [var.alert_email]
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
      } },
      { for env, target in local.obsdl_freshness_targets : "obsdl-freshness-${env}" => {
        title      = "Missing JMA hourly weather CSV (${env})"
        summary    = "Check the scheduled hourly weather CSV in ${env}. Backfill the missing JST reporting date with dataset=obsdl."
        labels     = { environment = env }
        target     = target
        expression = "$A > 0"
        no_data    = "Alerting"
      } },
      { for env, target in local.d1_budget_targets : (env == "production" ? "d1-budget" : "d1-budget-${env}") => {
        title      = "D1 daily free allowance (${env})"
        summary    = "The ${env} Cloudflare account has consumed at least 80% of its daily D1 {{ $labels.quota }} allowance."
        labels     = { scope = "account", environment = env }
        target     = target
        expression = "$A >= 80"
        no_data    = "NoData"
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
      for            = "0s"

      data {
        ref_id         = "A"
        datasource_uid = rule.value.target.datasource.uid
        model          = jsonencode(rule.value.target)
        relative_time_range {
          from = 300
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
