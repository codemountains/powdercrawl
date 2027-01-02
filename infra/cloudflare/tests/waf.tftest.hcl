mock_provider "cloudflare" {}

variables {
  cloudflare_zone_id  = "00000000000000000000000000000000"
  waf_verify_hostname = "test-fixture.powdercrawl.com"
}

run "preview_public_rules" {
  command = plan

  assert {
    condition = (
      cloudflare_ruleset.rate_limit.rules[0].ref == "powdercrawl_public_burst_limit" &&
      cloudflare_ruleset.custom.rules[0].ref == "powdercrawl_rate_limit_host_filter" &&
      cloudflare_ruleset.rate_limit.rules[0].ratelimit.period == 10 &&
      toset(cloudflare_ruleset.rate_limit.rules[0].ratelimit.characteristics) == toset(["cf.colo.id", "ip.src"]) &&
      cloudflare_ruleset.rate_limit.rules[0].ratelimit.mitigation_timeout == 10
    )
    error_message = "Preserve the workflow rule references and the zone plan's per-IP ten-second rate limit settings."
  }

  assert {
    condition = (
      cloudflare_ruleset.custom.rules[0].enabled &&
      cloudflare_ruleset.custom.rules[0].action == "skip" &&
      toset(cloudflare_ruleset.custom.rules[0].action_parameters.phases) == toset(["http_ratelimit"]) &&
      cloudflare_ruleset.custom.rules[0].expression == "not (http.host in {\"powdercrawl.com\" ${jsonencode(var.waf_verify_hostname)}}) and (${cloudflare_ruleset.rate_limit.rules[0].expression})"
    )
    error_message = "Only production and the WAF verification host should reach the rate limiting phase for the selected paths."
  }

  assert {
    condition = (
      cloudflare_ruleset.custom.rules[1].action == "block" &&
      startswith(cloudflare_ruleset.custom.rules[1].expression, "http.host eq \"powdercrawl.com\" and (") &&
      cloudflare_ruleset.custom.rules[2].action == "block" &&
      startswith(cloudflare_ruleset.custom.rules[2].expression, "http.host eq ${jsonencode(var.waf_verify_hostname)} and (")
    )
    error_message = "Each emergency rule must block only its own host's selected paths."
  }

  assert {
    condition = (
      cloudflare_ruleset.custom.rules[3].ref == "powdercrawl_forecast_crawler_block" &&
      cloudflare_ruleset.custom.rules[3].enabled &&
      cloudflare_ruleset.custom.rules[3].action == "block" &&
      startswith(cloudflare_ruleset.custom.rules[3].expression, "http.host in {\"powdercrawl.com\" ${jsonencode(var.waf_verify_hostname)}}\nand ${local.forecast_path}\nand not (${local.forecast_assistant})\nand (\n  cf.client.bot\n") &&
      toset(local.forecast_paths) == toset([
        "/forecast", "/forecast.md", "/ja/forecast", "/ja/forecast.md", "/en/forecast", "/en/forecast.md",
        "/forecast/map", "/forecast/map.md", "/ja/forecast/map", "/ja/forecast/map.md", "/en/forecast/map", "/en/forecast/map.md"
      ]) &&
      alltrue([for marker in ["meta-externalagent", "meta-webindexer", "meta-externalads", "bot", "crawl", "spider", "slurp"] :
        strcontains(cloudflare_ruleset.custom.rules[3].expression, "http.user_agent wildcard \"*${marker}*\"")
      ])
    )
    error_message = "Block verified bots and self-declared crawlers on exact forecast routes before the data challenge."
  }

  assert {
    condition = (
      startswith(local.forecast_assistant, "cf.verified_bot_category eq \"AI Assistant\"") &&
      alltrue([for agent in ["ChatGPT-User", "Claude-User", "Perplexity-User", "ExaUser", "meta-externalfetcher", "openai-mcp"] :
        strcontains(local.forecast_assistant, "or http.user_agent wildcard \"*${agent}*\"")
      ]) &&
      strcontains(cloudflare_ruleset.custom.rules[4].expression, "and not (${local.forecast_path} and (${local.forecast_assistant}))")
    )
    error_message = "User-directed AI fetches must also avoid the hosting network and crawler challenge on forecasts only."
  }

  assert {
    condition = (
      cloudflare_ruleset.custom.rules[4].ref == "powdercrawl_unverified_bot_challenge" &&
      cloudflare_ruleset.custom.rules[4].enabled &&
      cloudflare_ruleset.custom.rules[4].action == "managed_challenge" &&
      startswith(cloudflare_ruleset.custom.rules[4].expression, "http.host in {\"powdercrawl.com\" ${jsonencode(var.waf_verify_hostname)}}\nand not cf.client.bot\n") &&
      strcontains(cloudflare_ruleset.custom.rules[4].expression, "http.request.uri.path strict wildcard \"/en/stations*\"") &&
      strcontains(cloudflare_ruleset.custom.rules[4].expression, "http.request.uri.path strict wildcard \"/forecast*\"") &&
      strcontains(cloudflare_ruleset.custom.rules[4].expression, "http.request.uri.path strict wildcard \"/en/forecast*\"") &&
      strcontains(cloudflare_ruleset.custom.rules[4].expression, "http.user_agent wildcard \"*crawler*\"") &&
      strcontains(cloudflare_ruleset.custom.rules[4].expression, "ip.src.asnum in {24940 ")
    )
    error_message = "Challenge unverified bots and hosting networks only on data pages of the hosts in rollout."
  }

  assert {
    condition = (
      strcontains(cloudflare_ruleset.custom.rules[4].expression, "or (${local.forecast_page_view})") &&
      strcontains(local.forecast_page_view, "http.request.uri.path in {\"/forecast\" \"/en/forecast\"}") &&
      strcontains(local.forecast_page_view, "and http.request.uri.query ne \"\"") &&
      strcontains(local.forecast_page_view, "and not http.request.uri.query wildcard \"q=*\"") &&
      strcontains(local.forecast_page_view, "and http.user_agent wildcard \"Mozilla/*\"") &&
      length(cloudflare_ruleset.custom.rules[4].expression) <= 4096
    )
    error_message = "Challenge browsers on point forecasts, but leave location search, Markdown and the map open."
  }

  assert {
    condition = alltrue([
      for excluded in ["\"/mcp", "\"/\"", "robots", "well-known", "*crawl*"] :
      !strcontains(cloudflare_ruleset.custom.rules[4].expression, excluded)
    ])
    error_message = "Keep the home page, MCP, discovery files and the release probes out of the bot challenge."
  }
}

run "reject_production_as_verification_host" {
  command = plan

  variables {
    waf_verify_hostname = "powdercrawl.com"
  }

  expect_failures = [var.waf_verify_hostname]
}
