mock_provider "cloudflare" {}

variables {
  cloudflare_zone_id = "00000000000000000000000000000000"
}

run "preview_public_rules" {
  command = plan

  assert {
    condition = (
      toset(cloudflare_ruleset.rate_limit.rules[0].ratelimit.characteristics) == toset(["cf.colo.id", "ip.src"]) &&
      cloudflare_ruleset.rate_limit.rules[0].ratelimit.period == 10 &&
      cloudflare_ruleset.rate_limit.rules[0].ratelimit.mitigation_timeout == 10
    )
    error_message = "The Free zone supports a per-IP rate limit with a ten-second window and mitigation period."
  }

  assert {
    condition     = startswith(cloudflare_ruleset.emergency.rules[0].expression, "http.host eq \"powdercrawl.com\" and (")
    error_message = "Emergency blocking must be scoped to the production hostname."
  }
}
