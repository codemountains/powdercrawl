locals {
  dashboard_datasource = { type = "yesoreyeram-infinity-datasource", uid = grafana_data_source.cloudflare.uid }
  dashboard_d1_rows    = "if .success == true and .result[0].success == true then .result[0].results[] else error(\"D1 query failed\") end"
  dashboard_account    = "if (.errors | length) == 0 and (.data.viewer.accounts | length) == 1 then .data.viewer.accounts[0] else error(\"Cloudflare Analytics query failed\") end"
  dashboard_queries = {
    for name, env in local.environments : name => {
      worker = {
        url = "/graphql"
        body = jsonencode({ query = templatefile("${path.module}/queries/worker.graphql.tftpl", {
          account = jsonencode(var.cloudflare_account_id), worker = jsonencode(env.worker_name)
        }) })
        rows = "${local.dashboard_account} | .workersInvocationsAdaptive[] | {time: .dimensions.datetimeHour, requests: .sum.requests, errors: .sum.errors, cpu: (.quantiles.cpuTimeP95 / 1000)}"
        columns = [
          { selector = "time", text = "Time", type = "timestamp" },
          { selector = "requests", text = "Requests", type = "number" },
          { selector = "errors", text = "Execution errors", type = "number" },
          { selector = "cpu", text = "CPU p95", type = "number" },
        ]
        format = "timeseries"
      }
      database = {
        url = "/graphql"
        body = jsonencode({ query = templatefile("${path.module}/queries/database.graphql.tftpl", {
          account = jsonencode(var.cloudflare_account_id), database = jsonencode(env.database_id)
        }) })
        rows = "${local.dashboard_account} | .d1AnalyticsAdaptiveGroups[] | {time: .dimensions.datetimeHour, reads: .sum.rowsRead, writes: .sum.rowsWritten}"
        columns = [
          { selector = "time", text = "Time", type = "timestamp" },
          { selector = "reads", text = "Rows read", type = "number" },
          { selector = "writes", text = "Rows written", type = "number" },
        ]
        format = "timeseries"
      }
      coverage = {
        url  = "/accounts/${var.cloudflare_account_id}/d1/database/${env.database_id}/query"
        body = jsonencode({ sql = file("${path.module}/queries/coverage.sql") })
        rows = local.dashboard_d1_rows
        columns = [
          { selector = "depth", text = "Snow depth", type = "number" },
          { selector = "snowfall", text = "24-hour snowfall", type = "number" },
        ]
      }
      failures = {
        url  = "/accounts/${var.cloudflare_account_id}/d1/database/${env.database_id}/query"
        body = jsonencode({ sql = "SELECT count(*) FILTER (WHERE expired=0) AS pending, count(*) FILTER (WHERE expired=1) AS expired FROM ingest_failures" })
        rows = local.dashboard_d1_rows
        columns = [
          { selector = "pending", text = "Pending recovery", type = "number" },
          { selector = "expired", text = "Retrieval window expired", type = "number" },
        ]
      }
      station_list = {
        url  = "/accounts/${var.cloudflare_account_id}/d1/database/${env.database_id}/query"
        body = jsonencode({ sql = "SELECT name || ' (' || id || ')' AS __text, id AS __value FROM stations WHERE is_active=1 AND snow_id IS NOT NULL ORDER BY id" })
        rows = local.dashboard_d1_rows
        columns = [
          { selector = "__text", text = "__text", type = "string" },
          { selector = "__value", text = "__value", type = "string" },
        ]
      }
      history = {
        url = "/accounts/${var.cloudflare_account_id}/d1/database/${env.database_id}/query"
        body = jsonencode({
          sql    = file("${path.module}/queries/station-history.sql")
          params = ["$${station:percentencode}", "$${__timeFrom}", "$${__timeTo}"]
        })
        rows = local.dashboard_d1_rows
        columns = [
          { selector = "time", text = "Time", type = "timestamp_epoch" },
          { selector = "depth", text = "Snow depth", type = "number" },
          { selector = "snowfall", text = "24-hour snowfall", type = "number" },
        ]
        format = "timeseries"
      }
      mcp = {
        url          = "/accounts/${var.cloudflare_account_id}/analytics_engine/sql"
        content_type = "text/plain"
        body         = templatefile("${path.module}/queries/mcp.sql.tftpl", { dataset = env.analytics_dataset })
        rows         = ".data[]"
        columns = [
          { selector = "tool", text = "Tool", type = "string" },
          { selector = "calls", text = "Calls", type = "number" },
          { selector = "success_pct", text = "Success rate", type = "number" },
          { selector = "p95_ms", text = "Latency p95", type = "number" },
        ]
      }
    }
  }
  dashboard_targets = {
    for env, queries in local.dashboard_queries : env => {
      for name, query in queries : name => {
        refId         = "A"
        datasource    = local.dashboard_datasource
        type          = "json"
        source        = "url"
        parser        = "jq-backend"
        format        = try(query.format, "table")
        url           = query.url
        url_options   = { method = "POST", body_type = "raw", body_content_type = try(query.content_type, "application/json"), data = query.body }
        root_selector = query.rows
        columns       = query.columns
      }
    }
  }
}

resource "grafana_dashboard" "operations" {
  for_each = local.environments
  folder   = grafana_folder.powdercrawl.uid
  config_json = templatefile("${path.module}/dashboards/operations.json.tftpl", {
    environment = each.key
    datasource  = local.dashboard_datasource
    targets = merge(local.dashboard_targets[each.key], {
      freshness = local.freshness_targets[each.key]
      budget    = local.d1_budget_target
    })
  })
}
