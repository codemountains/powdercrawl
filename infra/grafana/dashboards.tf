locals {
  dashboard_d1_rows = "if .success == true and .result[0].success == true then .result[0].results[] else error(\"D1 query failed\") end"
  dashboard_account = "if (.errors | length) == 0 and (.data.viewer.accounts | length) == 1 then .data.viewer.accounts[0] else error(\"Cloudflare Analytics query failed\") end"
  dashboard_queries = {
    for name, env in local.environments : name => {
      worker = {
        url = "/graphql"
        body = jsonencode({ query = templatefile("${path.module}/queries/worker.graphql.tftpl", {
          account = jsonencode(env.account_id), worker = jsonencode(env.worker_name)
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
          account = jsonencode(env.account_id), database = jsonencode(env.database_id)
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
        url  = "/accounts/${env.account_id}/d1/database/${env.database_id}/query"
        body = jsonencode({ sql = file("${path.module}/queries/coverage.sql") })
        rows = local.dashboard_d1_rows
        columns = [
          { selector = "depth", text = "Snow depth", type = "number" },
          { selector = "snowfall", text = "24-hour snowfall", type = "number" },
        ]
      }
      failures = {
        url  = "/accounts/${env.account_id}/d1/database/${env.database_id}/query"
        body = jsonencode({ sql = "SELECT count(*) FILTER (WHERE expired=0) AS pending, count(*) FILTER (WHERE expired=1) AS expired FROM ingest_failures" })
        rows = local.dashboard_d1_rows
        columns = [
          { selector = "pending", text = "Pending recovery", type = "number" },
          { selector = "expired", text = "Retrieval window expired", type = "number" },
        ]
      }
      station_list = {
        url  = "/accounts/${env.account_id}/d1/database/${env.database_id}/query"
        body = jsonencode({ sql = "SELECT name || ' (' || id || ')' AS __text, id AS __value FROM stations WHERE is_active=1 AND snow_id IS NOT NULL ORDER BY id" })
        rows = local.dashboard_d1_rows
        columns = [
          { selector = "__text", text = "__text", type = "string" },
          { selector = "__value", text = "__value", type = "string" },
        ]
      }
      history = {
        url = "/accounts/${env.account_id}/d1/database/${env.database_id}/query"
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
        url          = "/accounts/${env.account_id}/analytics_engine/sql"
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
        datasource    = local.datasources[env]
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
    datasource  = local.datasources[each.key]
    targets = merge(local.dashboard_targets[each.key], {
      freshness = local.freshness_targets[each.key]
      budget    = local.d1_budget_targets[each.key]
    })
  })
}

locals {
  # A line filter runs before the JSON parser so that invocation lines are not parsed.
  log_streams = { for name, env in local.environments : name => format("{service_name=%q}", env.worker_name) }
  log_lines = {
    for name, stream in local.log_streams : name => {
      request  = "${stream} |= `\"operation\":\"request\"` | json | __error__=\"\" | operation=\"request\""
      forecast = "${stream} |= `\"operation\":\"forecast.request\"` | json | __error__=\"\" | operation=\"forecast.request\""
      cron     = "${stream} |= `\"elapsedMs\":` | json | __error__=\"\" | outcome!=\"\""
      d1       = "${stream} |~ `\"operation\":\"(query\\.|web\\.cache_revision|mcp\\.cache_hit)` | json | __error__=\"\""
      view     = "${stream} |= `\"operation\":\"request\"` |= `\"navigation\":true` | json | __error__=\"\" | operation=\"request\" | client=\"browser\" | format=\"html\" | status=~\"200|304\""
      problems = "${stream} |~ `\"operation\":\"(error|heartbeat)\"|\"outcome\":\"failed\"`"
    }
  }
  trace_roots = {
    for name, env in local.environments : name => {
      http = format("{ resource.service.name = %q && span.powdercrawl.route != \"\" }", env.worker_name)
      mcp  = format("{ resource.service.name = %q && span.powdercrawl.surface = \"mcp\" }", env.worker_name)
    }
  }

  traffic_log_queries = {
    for name, q in local.log_lines : name => {
      views         = [{ instant = true, expr = "sum(count_over_time(${q.view} [$__range])) or vector(0)" }]
      view_pages    = [{ expr = "sum by (page) (count_over_time(${q.view} | label_format page=`{{ regexReplaceAll \"^(/[^/]*).*\" .route \"$1\" }}` [$__auto]))", legend = "{{page}}" }]
      requests      = [{ expr = "sum by (surface, status) (count_over_time(${q.request} [$__auto]))", legend = "{{surface}} {{status}}" }]
      clients       = [{ expr = "sum by (client) (count_over_time(${q.request} [$__auto]))", legend = "{{client}}" }]
      server_errors = [{ instant = true, expr = "(sum(count_over_time(${q.request} | status >= 500 [$__range])) or vector(0)) / sum(count_over_time(${q.request} [$__range])) * 100" }]
      rate_limited  = [{ instant = true, expr = "(sum(count_over_time(${q.request} | status = 429 [$__range])) or vector(0)) / sum(count_over_time(${q.request} [$__range])) * 100" }]
      limits        = [{ expr = "sum by (client, limit) (count_over_time(${q.request} | limit!=\"\" [$__auto]))", legend = "{{client}} {{limit}}" }]
      cache_hits    = [{ instant = true, expr = "(sum(count_over_time(${q.request} | cache=\"hit\" [$__range])) or vector(0)) / sum(count_over_time(${q.request} | cache=~\"hit|miss\" [$__range])) * 100" }]
      cold_starts   = [{ instant = true, expr = "sum(count_over_time(${q.request} | mcpColdStart=\"true\" [$__range])) or vector(0)" }]
      route_counts  = [{ instant = true, expr = "topk(15, sum by (route) (count_over_time(${q.request} [$__range])))", legend = "{{route}}" }]
      route_rows    = [{ instant = true, expr = "topk(15, sum by (route) (sum_over_time(${q.request} | unwrap rowsRead [$__range])))", legend = "{{route}}" }]
      route_latency = [{ instant = true, expr = "topk(15, quantile_over_time(0.95, ${q.request} | unwrap durationMs [$__range]) by (route))", legend = "{{route}}" }]
      route_cache   = [{ instant = true, expr = "sum by (route) (count_over_time(${q.request} | cache=\"hit\" [$__range])) / sum by (route) (count_over_time(${q.request} | cache=~\"hit|miss\" [$__range])) * 100 or 0 * sum by (route) (count_over_time(${q.request} | cache=~\"hit|miss\" [$__range]))", legend = "{{route}}" }]
      cron_runs     = [{ expr = "sum by (operation, outcome) (count_over_time(${q.cron} [$__auto]))", legend = "{{operation}} {{outcome}}" }]
      cron_rows     = [{ expr = "sum by (operation) (sum_over_time(${q.cron} | unwrap rowsWritten [$__auto]))", legend = "{{operation}}" }]
      d1_reads      = [{ expr = "sum by (operation) (sum_over_time(${q.d1} | unwrap rowsRead [$__auto]))", legend = "{{operation}}" }]
      forecasts     = [{ expr = "sum by (cache, outcome) (count_over_time(${q.forecast} [$__auto]))", legend = "{{cache}} {{outcome}}" }]
      reserved      = [{ expr = "sum(sum_over_time(${q.forecast} | unwrap reservedCalls [$__auto]))", legend = "Calls reserved" }]
      problems      = [{ expr = q.problems }]
    }
  }
  # Tempo answers trace metrics for at most 25 hours, so these panels have their own fixed-range dashboard.
  cpu_queries = {
    for name, roots in local.trace_roots : name => {
      cpu_surface = [{ query = "${roots.http} | quantile_over_time(span.cpu_time_ms, .95) by (span.powdercrawl.surface)" }]
      cpu_routes  = [{ instant = true, query = "${roots.http} | quantile_over_time(span.cpu_time_ms, .95) by (span.powdercrawl.route)" }]
      cpu_clients = [{ instant = true, query = "${roots.http} | sum_over_time(span.cpu_time_ms) by (span.powdercrawl.client)" }]
      cpu_mcp     = [{ instant = true, query = "${roots.mcp} | quantile_over_time(span.cpu_time_ms, .95) by (span.powdercrawl.rpc, span.powdercrawl.mcp_cold_start)" }]
    }
  }
  traffic_targets = {
    for name in keys(local.environments) : name => {
      for panel, queries in local.traffic_log_queries[name] : panel => [
        for i, q in queries : {
          refId        = ["A", "B", "C", "D"][i]
          datasource   = local.loki
          editorMode   = "code"
          queryType    = try(q.instant, false) ? "instant" : "range"
          expr         = q.expr
          legendFormat = try(q.legend, "")
        }
      ]
    }
  }
  cpu_targets = {
    for name in keys(local.environments) : name => {
      for panel, queries in local.cpu_queries[name] : panel => [
        for i, q in queries : {
          refId            = ["A", "B", "C", "D"][i]
          datasource       = local.tempo
          queryType        = "traceql"
          metricsQueryType = try(q.instant, false) ? "instant" : "range"
          query            = q.query
        }
      ]
    }
  }
}

resource "grafana_dashboard" "traffic" {
  for_each = local.environments
  folder   = grafana_folder.powdercrawl.uid
  config_json = templatefile("${path.module}/dashboards/traffic.json.tftpl", {
    environment = each.key
    loki        = local.loki
    targets     = local.traffic_targets[each.key]
  })
}

resource "grafana_dashboard" "cpu" {
  for_each = local.environments
  folder   = grafana_folder.powdercrawl.uid
  config_json = templatefile("${path.module}/dashboards/cpu.json.tftpl", {
    environment = each.key
    tempo       = local.tempo
    targets     = local.cpu_targets[each.key]
  })
}
