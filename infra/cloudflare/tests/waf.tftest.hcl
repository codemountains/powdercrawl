mock_provider "cloudflare" {}

variables {
  cloudflare_zone_id  = "00000000000000000000000000000000"
  waf_verify_hostname = "test-fixture.powdercrawl.com"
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
}

run "reject_production_as_verification_host" {
  command = plan

  variables {
    waf_verify_hostname = "powdercrawl.com"
  }

  expect_failures = [var.waf_verify_hostname]
}
