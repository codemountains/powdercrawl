terraform {
  required_version = ">= 1.10, < 2.0"

  required_providers {
    cloudflare = {
      source  = "cloudflare/cloudflare"
      version = "~> 5.30"
    }
  }

  backend "s3" {
    key                         = "production/waf.tfstate"
    region                      = "auto"
    use_lockfile                = true
    use_path_style              = true
    skip_credentials_validation = true
    skip_metadata_api_check     = true
    skip_region_validation      = true
    skip_requesting_account_id  = true
    skip_s3_checksum            = true
  }
}

variable "cloudflare_zone_id" {
  type        = string
  description = "Cloudflare zone ID for powdercrawl.com."
}

variable "waf_verify_hostname" {
  type        = string
  description = "Access-protected hostname for WAF verification."

  validation {
    condition     = can(regex("^[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?\\.powdercrawl\\.com$", var.waf_verify_hostname))
    error_message = "Use a hostname directly under powdercrawl.com."
  }
}
