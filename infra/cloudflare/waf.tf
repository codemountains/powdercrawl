locals {
  zone_plans = jsondecode(file("${path.module}/../cloudflare-plans.json")).zone
  zone_plan  = local.zone_plans.plans[local.zone_plans.plan]

  rate_limited_hosts = ["powdercrawl.com", var.waf_verify_hostname]
  host_set           = join(" ", [for host in local.rate_limited_hosts : jsonencode(host)])

  # The zone plan has no regex (customRules.regex), so wildcards match the paths. Each
  # wildcard stands in for a station number; the Worker validates the five-digit station ID.
  protected_paths = trimspace(<<-RULE
    http.request.uri.path in {"/mcp" "/observations/search" "/observations/search.md" "/en/observations/search" "/en/observations/search.md"}
    or http.request.uri.path strict wildcard "/stations/*/hourly"
    or http.request.uri.path strict wildcard "/stations/*/hourly.md"
    or http.request.uri.path strict wildcard "/en/stations/*/hourly"
    or http.request.uri.path strict wildcard "/en/stations/*/hourly.md"
  RULE
  )

  data_paths = join("\n", [
    for path in ["/stations*", "/regions*", "/rankings*", "/observations*", "/forecast*"] :
    "or http.request.uri.path strict wildcard ${jsonencode(path)} or http.request.uri.path strict wildcard ${jsonencode("/en${path}")}"
  ])

  bot_challenge_hosts = ["powdercrawl.com", var.waf_verify_hostname]

  forecast_hosts = ["powdercrawl.com", var.waf_verify_hostname]
  forecast_paths = flatten([
    for prefix in ["", "/ja", "/en"] : [
      "${prefix}/forecast", "${prefix}/forecast.md", "${prefix}/forecast/map", "${prefix}/forecast/map.md"
    ]
  ])
  forecast_path = "http.request.uri.path in {${join(" ", [for path in local.forecast_paths : jsonencode(path)])}}"

  # Keep the Worker exceptions in web/pages/forecast.ts even for unverified
  # assistants whose user agents contain a crawler help URL.
  forecast_assistant = trimspace(<<-RULE
    cf.verified_bot_category eq "AI Assistant"
    or http.user_agent wildcard "*ChatGPT-User*"
    or http.user_agent wildcard "*Claude-User*"
    or http.user_agent wildcard "*Perplexity-User*"
    or http.user_agent wildcard "*ExaUser*"
    or http.user_agent wildcard "*meta-externalfetcher*"
    or http.user_agent wildcard "*openai-mcp*"
  RULE
  )

  forecast_crawler_block = trimspace(<<-RULE
    http.host in {${join(" ", [for host in local.forecast_hosts : jsonencode(host)])}}
    and ${local.forecast_path}
    and not (${local.forecast_assistant})
    and (
      cf.client.bot
      or http.user_agent wildcard "*bot*"
      or http.user_agent wildcard "*spider*"
      or http.user_agent wildcard "*slurp*"
      or (http.user_agent wildcard "*crawl*" and not http.user_agent wildcard "powdercrawl-release-*")
      or http.user_agent wildcard "*meta-externalagent*"
      or http.user_agent wildcard "*meta-webindexer*"
      or http.user_agent wildcard "*meta-externalads*"
      or http.user_agent wildcard "*Google-InspectionTool*"
      or http.user_agent wildcard "*GoogleOther*"
      or http.user_agent wildcard "*BingPreview*"
    )
  RULE
  )

  # Crawlers on residential networks send ordinary browser user agents and use each IP address
  # about once, so only a challenge can tell them from readers. Location search needs no forecast,
  # and .md paths stay open to scripts and agents.
  forecast_page_view = trimspace(<<-RULE
    http.request.uri.path in {"/forecast" "/en/forecast"}
      and http.request.uri.query ne ""
      and not http.request.uri.query wildcard "q=*"
      and http.user_agent wildcard "Mozilla/*"
  RULE
  )

  hosting_asns = [
    24940,  # Hetzner
    8560,   # IONOS
    45102,  # Alibaba Cloud
    14061,  # DigitalOcean
    132203, # Tencent Cloud
    36352,  # ColoCrossing
    18779,  # EGIHosting
  ]

  # The wildcard operator ignores case. "crawler", not "crawl", so the release probes'
  # powdercrawl-* user agents still pass.
  unverified_bot_challenge = trimspace(<<-RULE
    http.host in {${join(" ", [for host in local.bot_challenge_hosts : jsonencode(host)])}}
    and not cf.client.bot
    and not (${local.forecast_path} and (${local.forecast_assistant}))
    and (${trimprefix(local.data_paths, "or ")})
    and (
      http.user_agent wildcard "*bot*"
      or http.user_agent wildcard "*crawler*"
      or http.user_agent wildcard "*spider*"
      or ip.src.asnum in {${join(" ", local.hosting_asns)}}
      or (${local.forecast_page_view})
    )
  RULE
  )

  rate_limit_rules = [{
    ref         = "powdercrawl_public_burst_limit"
    description = "Rate limit bursts on MCP, observation search, and hourly history"
    expression  = local.protected_paths
    action      = "block"
    enabled     = true
    ratelimit = {
      characteristics     = local.zone_plan.rateLimiting.characteristics
      period              = local.zone_plan.rateLimiting.periodSeconds
      requests_per_period = 60
      mitigation_timeout  = local.zone_plan.rateLimiting.mitigationTimeoutSeconds
    }
  }]

  custom_rules = [
    {
      ref         = "powdercrawl_rate_limit_host_filter"
      description = "Skip rate limiting on matching paths outside the rollout hosts"
      expression  = "not (http.host in {${local.host_set}}) and (${local.protected_paths})"
      action      = "skip"
      action_parameters = {
        phases = ["http_ratelimit"]
      }
      logging = { enabled = false }
      enabled = true
    },
    {
      ref         = "powdercrawl_emergency_block"
      description = "Pause production MCP, observation search, and hourly history during an incident"
      expression  = "http.host eq \"powdercrawl.com\" and (${local.protected_paths})"
      action      = "block"
      enabled     = false
    },
    {
      # Retain the existing rule reference across updates to the WAF verification host.
      ref         = "powdercrawl_staging_emergency_block"
      description = "Pause MCP, observation search, and hourly history on the WAF verification host"
      expression  = "http.host eq ${jsonencode(var.waf_verify_hostname)} and (${local.protected_paths})"
      action      = "block"
      enabled     = false
    },
    {
      ref         = "powdercrawl_forecast_crawler_block"
      description = "Block automated forecast crawls before they reach the Worker"
      expression  = local.forecast_crawler_block
      action      = "block"
      enabled     = true
    },
    {
      ref         = "powdercrawl_unverified_bot_challenge"
      description = "Challenge unverified bots and hosting-network clients on data pages, and browsers on point forecasts"
      expression  = local.unverified_bot_challenge
      action      = "managed_challenge"
      enabled     = true
    },
  ]
}

resource "cloudflare_ruleset" "rate_limit" {
  # The zone plan's rate limit cannot filter on Host (rateLimiting.fields). Install its host filter first.
  depends_on = [cloudflare_ruleset.custom]

  zone_id = var.cloudflare_zone_id
  name    = "Powdercrawl rate limiting"
  kind    = "zone"
  phase   = "http_ratelimit"
  rules   = local.rate_limit_rules

  # An imported entry point can have a dashboard-assigned, immutable name.
  lifecycle {
    ignore_changes = [name]
    precondition {
      condition     = length(local.rate_limit_rules) <= local.zone_plan.rateLimiting.rules
      error_message = "The zone plan in infra/cloudflare-plans.json allows fewer rate limiting rules."
    }
  }
}

resource "cloudflare_ruleset" "custom" {
  zone_id = var.cloudflare_zone_id
  name    = "Powdercrawl custom rules"
  kind    = "zone"
  phase   = "http_request_firewall_custom"
  rules   = local.custom_rules

  lifecycle {
    ignore_changes = [name]
    precondition {
      condition     = length(local.custom_rules) <= local.zone_plan.customRules.rules
      error_message = "The zone plan in infra/cloudflare-plans.json allows fewer custom rules."
    }
  }
}
