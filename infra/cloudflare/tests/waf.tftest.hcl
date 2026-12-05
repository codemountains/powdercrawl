mock_provider "cloudflare" {}

variables {
  cloudflare_zone_id = "00000000000000000000000000000000"
}

run "preview_public_rules" {
  command = plan

  assert {
    # The first-activation check in the WAF workflow locates rules by ref.
    condition = (
      cloudflare_ruleset.rate_limit.rules[0].ref == "powdercrawl_public_burst_limit" &&
      cloudflare_ruleset.custom.rules[0].ref == "powdercrawl_rate_limit_host_filter" &&
      cloudflare_ruleset.rate_limit.rules[0].ratelimit.period == 10 &&
      toset(cloudflare_ruleset.rate_limit.rules[0].ratelimit.characteristics) == toset(["cf.colo.id", "ip.src"]) &&
      cloudflare_ruleset.rate_limit.rules[0].ratelimit.mitigation_timeout == 10
    )
    error_message = "Preserve the workflow rule references and the Free zone's per-IP ten-second rate limit settings."
  }

  assert {
    # Review this expectation when promoting the rate limit to another host.
    condition = (
      cloudflare_ruleset.custom.rules[0].enabled &&
      cloudflare_ruleset.custom.rules[0].action == "skip" &&
      toset(cloudflare_ruleset.custom.rules[0].action_parameters.phases) == toset(["http_ratelimit"]) &&
      cloudflare_ruleset.custom.rules[0].expression == "not (http.host in {\"staging.powdercrawl.com\"}) and (${cloudflare_ruleset.rate_limit.rules[0].expression})"
    )
    error_message = "During the staging trial only staging may reach the rate limiting phase for the selected paths."
  }

  assert {
    condition = (
      startswith(cloudflare_ruleset.custom.rules[1].expression, "http.host eq \"powdercrawl.com\" and (") &&
      startswith(cloudflare_ruleset.custom.rules[2].expression, "http.host eq \"staging.powdercrawl.com\" and (") &&
      (contains(local.rate_limited_hosts, "powdercrawl.com") || !cloudflare_ruleset.custom.rules[1].enabled)
    )
    error_message = "The staging emergency switch must be independent of the disabled production switch during the trial."
  }
}
