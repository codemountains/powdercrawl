mock_provider "grafana" {}

variables {
  cloudflare_account_id = "0123456789abcdef0123456789abcdef"
  cloudflare_read_token = "unit-test-only"
  alert_email           = "test@example.invalid"
  d1_database_ids = {
    staging    = "00000000-0000-0000-0000-000000000001"
    production = "00000000-0000-0000-0000-000000000002"
  }
}

run "monitor_both_environments" {
  command = plan

  assert {
    condition = alltrue([
      for env, dashboard in grafana_dashboard.operations :
      strcontains(dashboard.config_json, var.d1_database_ids[env]) &&
      !strcontains(dashboard.config_json, var.d1_database_ids[env == "production" ? "staging" : "production"]) &&
      strcontains(dashboard.config_json, local.environments[env].analytics_dataset) &&
      strcontains(dashboard.config_json, local.environments[env].worker_name)
    ])
    error_message = "Each dashboard must query its own Worker, D1 database and MCP dataset."
  }

  assert {
    condition = (
      toset([for rule in grafana_rule_group.operations.rule : rule.uid]) ==
      toset(["powdercrawl-freshness-production", "powdercrawl-freshness-staging", "powdercrawl-d1-budget"]) &&
      alltrue([for rule in grafana_rule_group.operations.rule :
        one(rule.notification_settings).contact_point == grafana_contact_point.operations.name
      ])
    )
    error_message = "Route both environment freshness rules and a single account quota rule to operations."
  }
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
