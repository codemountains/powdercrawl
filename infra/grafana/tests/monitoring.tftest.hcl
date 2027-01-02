mock_provider "grafana" {}

variables {
  cloudflare_account_id         = "0123456789abcdef0123456789abcdef"
  staging_cloudflare_account_id = "fedcba9876543210fedcba9876543210"
  cloudflare_read_token         = "production-test-token"
  staging_cloudflare_read_token = "staging-test-token"
  alert_email                   = "test@example.invalid"
  d1_database_ids = {
    staging    = "00000000-0000-0000-0000-000000000001"
    production = "00000000-0000-0000-0000-000000000002"
  }
}

run "monitor_both_environments" {
  command = plan

  assert {
    condition = (
      grafana_data_source.cloudflare["production"].uid == "powdercrawl-cloudflare" &&
      grafana_data_source.cloudflare["production"].uid != grafana_data_source.cloudflare["staging"].uid &&
      alltrue([for env, source in grafana_data_source.cloudflare :
        jsondecode(source.secure_json_data_encoded).bearerToken == (env == "production" ? var.cloudflare_read_token : var.staging_cloudflare_read_token)
      ])
    )
    error_message = "Preserve the production data source and authenticate each account with its own token."
  }

  assert {
    condition = alltrue([
      for env, dashboard in grafana_dashboard.operations :
      strcontains(dashboard.config_json, var.d1_database_ids[env]) &&
      !strcontains(dashboard.config_json, var.d1_database_ids[env == "production" ? "staging" : "production"]) &&
      strcontains(dashboard.config_json, env == "production" ? var.cloudflare_account_id : var.staging_cloudflare_account_id) &&
      !strcontains(dashboard.config_json, env == "production" ? var.staging_cloudflare_account_id : var.cloudflare_account_id) &&
      strcontains(dashboard.config_json, local.environments[env].analytics_dataset) &&
      strcontains(dashboard.config_json, local.environments[env].worker_name)
    ])
    error_message = "Each dashboard must query its own Worker, D1 database and MCP dataset."
  }

  assert {
    condition = alltrue([
      for env, dashboard in grafana_dashboard.operations : (
        alltrue([for panel in jsondecode(dashboard.config_json).panels :
          panel.datasource.uid == grafana_data_source.cloudflare[env].uid &&
          alltrue([for target in panel.targets : target.datasource.uid == grafana_data_source.cloudflare[env].uid])
        ]) &&
        alltrue([for variable in jsondecode(dashboard.config_json).templating.list :
          variable.datasource.uid == grafana_data_source.cloudflare[env].uid &&
          variable.query.infinityQuery.datasource.uid == grafana_data_source.cloudflare[env].uid
        ])
      )
    ])
    error_message = "All panels and the station selector must use the dashboard environment's data source."
  }

  assert {
    condition = (
      toset([for rule in grafana_rule_group.operations.rule : rule.uid]) ==
      toset([
        "powdercrawl-freshness-production", "powdercrawl-freshness-staging",
        "powdercrawl-weather-freshness-production", "powdercrawl-weather-freshness-staging",
        "powdercrawl-jma-issues-production", "powdercrawl-jma-issues-staging",
        "powdercrawl-d1-budget", "powdercrawl-d1-budget-staging",
        "powdercrawl-forecast-budget-production", "powdercrawl-forecast-budget-staging",
        "powdercrawl-worker-errors-production", "powdercrawl-worker-errors-staging",
        "powdercrawl-log-export-production", "powdercrawl-log-export-staging",
        "powdercrawl-ai-rate-limit-production", "powdercrawl-ai-rate-limit-staging"
      ]) &&
      alltrue([for rule in grafana_rule_group.operations.rule :
        one(rule.notification_settings).contact_point == grafana_contact_point.operations.name &&
        rule.labels.environment == (endswith(rule.uid, "-staging") ? "staging" : "production")
      ])
    )
    error_message = "Preserve existing rule UIDs and send both accounts' labeled freshness and quota alerts to operations."
  }

  assert {
    condition = alltrue([for rule in grafana_rule_group.operations.rule :
      rule.for == (strcontains(rule.uid, "freshness") ? "10m" : "0s")
    ])
    error_message = "Freshness alerts must wait 10 minutes for late JMA publications; other alerts fire at once."
  }

  assert {
    condition = alltrue(flatten([
      for rule in grafana_rule_group.operations.rule : [
        for query in rule.data :
        query.datasource_uid == grafana_data_source.cloudflare[rule.labels.environment].uid &&
        jsondecode(query.model).datasource.uid == query.datasource_uid && (
          startswith(rule.uid, "powdercrawl-d1-budget") ?
          jsondecode(jsondecode(query.model).url_options.data).variables.account == (rule.labels.environment == "production" ? var.cloudflare_account_id : var.staging_cloudflare_account_id) :
          jsondecode(query.model).url == "/accounts/${rule.labels.environment == "production" ? var.cloudflare_account_id : var.staging_cloudflare_account_id}/d1/database/${var.d1_database_ids[rule.labels.environment]}/query"
        ) if query.ref_id == "A" && query.datasource_uid != var.loki_datasource_uid
      ]
    ]))
    error_message = "Every alert query must target the Cloudflare account and data source of its labeled environment."
  }

  assert {
    condition = alltrue(flatten([
      for rule in grafana_rule_group.operations.rule : [
        for query in rule.data : (
          rule.labels.environment == "production" ?
          strcontains(jsondecode(query.model).root_selector, "/ 833333333)") && strcontains(jsondecode(query.model).root_selector, "/ 1666666)") :
          strcontains(jsondecode(query.model).root_selector, "/ 5000000)") && strcontains(jsondecode(query.model).root_selector, "/ 100000)")
        ) if query.ref_id == "A"
      ] if startswith(rule.uid, "powdercrawl-d1-budget")
    ]))
    error_message = "Measure D1 use against the daily limit or a thirtieth of the monthly allowance of each environment's plan in infra/cloudflare-plans.json."
  }

  assert {
    condition = alltrue(flatten([
      for rule in grafana_rule_group.operations.rule : [
        for query in rule.data : query.ref_id == "A" ? (
          jsondecode(jsondecode(query.model).url_options.data).sql == file("${path.module}/queries/forecast-budget.sql") &&
          jsondecode(jsondecode(query.model).url_options.data).params == [for limit in ["day", "webDay"] : tostring(local.forecast_limits[rule.labels.environment][limit])] &&
          one(jsondecode(query.model).columns).selector == "used_pct"
        ) : jsondecode(query.model).expression == "$A >= 80"
      ] if startswith(rule.uid, "powdercrawl-forecast-budget-")
    ]))
    error_message = "Alert at 80% of the daily forecast allowance, or of its web share, used by each environment's Worker."
  }

  assert {
    condition = (
      length([for rule in grafana_rule_group.operations.rule : rule if anytrue([for query in rule.data : query.datasource_uid == var.loki_datasource_uid])]) == 6 &&
      alltrue(flatten([
        for rule in grafana_rule_group.operations.rule : [
          for query in rule.data :
          jsondecode(query.model).datasource.uid == query.datasource_uid &&
          strcontains(jsondecode(query.model).expr, "{service_name=\"${local.environments[rule.labels.environment].worker_name}\"}") &&
          !strcontains(jsondecode(query.model).expr, local.environments[rule.labels.environment == "production" ? "staging" : "production"].worker_name)
          if query.datasource_uid == var.loki_datasource_uid
        ]
      ]))
    )
    error_message = "Each environment's log alerts must read only its own Worker's lines from Loki."
  }

  assert {
    condition = alltrue(flatten([
      for kind, dashboards in { (var.loki_datasource_uid) = grafana_dashboard.traffic, (var.tempo_datasource_uid) = grafana_dashboard.cpu } : [
        for env, dashboard in dashboards : (
          strcontains(dashboard.config_json, local.environments[env].worker_name) &&
          !strcontains(dashboard.config_json, local.environments[env == "production" ? "staging" : "production"].worker_name) &&
          alltrue([for panel in jsondecode(dashboard.config_json).panels :
            panel.datasource.uid == kind &&
            alltrue([for target in panel.targets : target.datasource.uid == kind])
          ])
        )
      ]
    ]))
    error_message = "Traffic dashboards must read only their own Worker's logs from Loki, and CPU dashboards only its traces from Tempo."
  }

  assert {
    condition = alltrue([
      for env, dashboard in grafana_dashboard.cpu : (
        jsondecode(dashboard.config_json).time.from == "now-24h" &&
        jsondecode(dashboard.config_json).timepicker.hidden &&
        !contains(jsondecode(dashboard.config_json).tags, "powdercrawl") &&
        alltrue([for panel in jsondecode(dashboard.config_json).panels : !can(panel.timeFrom)])
      )
    ])
    error_message = "Tempo rejects trace metrics over 25 hours. Keep CPU dashboards on a fixed 24-hour range, out of the time-keeping dashboard links."
  }
}

run "reject_shared_account_id" {
  command = plan
  variables {
    staging_cloudflare_account_id = "0123456789abcdef0123456789abcdef"
  }
  expect_failures = [var.staging_cloudflare_account_id]
}

run "reject_shared_database_id" {
  command = plan
  variables {
    d1_database_ids = {
      staging    = "00000000-0000-0000-0000-000000000001"
      production = "00000000-0000-0000-0000-000000000001"
    }
  }
  expect_failures = [var.d1_database_ids]
}

run "slack_alerts_stay_off_without_a_webhook" {
  command = plan
  variables {
    slack_webhook_url = ""
  }

  assert {
    condition     = length(grafana_contact_point.operations.slack) == 0 && length(grafana_contact_point.operations.email) == 1
    error_message = "Without the Slack webhook, keep email alerts and add no Slack integration."
  }
}

run "slack_alerts_join_email" {
  command = plan
  variables {
    slack_webhook_url = "https://hooks.slack.com/services/T000/B000/test"
  }

  assert {
    condition = (
      length(grafana_contact_point.operations.email) == 1 &&
      one(grafana_contact_point.operations.slack).url == "https://hooks.slack.com/services/T000/B000/test"
    )
    error_message = "Send alerts to both email and the Slack webhook."
  }
}
