locals {
  rate_limited_hosts = ["powdercrawl.com", var.waf_verify_hostname]
  host_set           = join(" ", [for host in local.rate_limited_hosts : jsonencode(host)])

  # The Free zone can match paths without a regex. Each wildcard stands in
  # for a station number; the Worker validates the five-digit station ID.
  protected_paths = trimspace(<<-RULE
    http.request.uri.path in {"/mcp" "/observations/search" "/observations/search.md" "/en/observations/search" "/en/observations/search.md"}
    or http.request.uri.path strict wildcard "/stations/*/hourly"
    or http.request.uri.path strict wildcard "/stations/*/hourly.md"
    or http.request.uri.path strict wildcard "/en/stations/*/hourly"
    or http.request.uri.path strict wildcard "/en/stations/*/hourly.md"
  RULE
  )
}

resource "cloudflare_ruleset" "rate_limit" {
  # The Free rate limit cannot filter on Host. Install its host filter first.
  depends_on = [cloudflare_ruleset.custom]

  zone_id = var.cloudflare_zone_id
  name    = "Powdercrawl rate limiting"
  kind    = "zone"
  phase   = "http_ratelimit"

  rules = [{
    ref         = "powdercrawl_public_burst_limit"
    description = "Rate limit bursts on MCP, observation search, and hourly history"
    expression  = local.protected_paths
    action      = "block"
    enabled     = true
    ratelimit = {
      characteristics     = ["cf.colo.id", "ip.src"]
      period              = 10
      requests_per_period = 60
      mitigation_timeout  = 10
    }
  }]

  # An imported entry point can have a dashboard-assigned, immutable name.
  lifecycle {
    ignore_changes = [name]
  }
}

resource "cloudflare_ruleset" "custom" {
  zone_id = var.cloudflare_zone_id
  name    = "Powdercrawl custom rules"
  kind    = "zone"
  phase   = "http_request_firewall_custom"

  rules = [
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
  ]

  lifecycle {
    ignore_changes = [name]
  }
}
