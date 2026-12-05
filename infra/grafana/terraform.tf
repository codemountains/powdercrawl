terraform {
  required_version = ">= 1.10, < 2.0"

  required_providers {
    grafana = {
      source  = "grafana/grafana"
      version = "~> 4.57"
    }
  }

  backend "s3" {
    key                         = "grafana/stack.tfstate"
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

variable "cloudflare_account_id" {
  type = string
  validation {
    condition     = can(regex("^[a-f0-9]{32}$", var.cloudflare_account_id))
    error_message = "Use the Cloudflare account ID that owns the monitored resources."
  }
}

variable "d1_database_ids" {
  type = object({
    staging    = string
    production = string
  })
  validation {
    condition = (
      var.d1_database_ids.staging != var.d1_database_ids.production &&
      alltrue([for id in values(var.d1_database_ids) : can(regex("^[a-f0-9]{8}(-[a-f0-9]{4}){3}-[a-f0-9]{12}$", id))])
    )
    error_message = "Supply distinct staging and production D1 database UUIDs."
  }
}

variable "cloudflare_read_token" {
  type        = string
  sensitive   = true
  nullable    = false
  description = "Cloudflare token with Account Analytics Read and D1 Read for the monitored account."
}

variable "alert_email" {
  type        = string
  sensitive   = true
  description = "Operations email address for Grafana alerts."
}

locals {
  wrangler = jsondecode(file("${path.module}/../../wrangler.jsonc"))
  environments = {
    for name, id in var.d1_database_ids : name => {
      database_id = id
      worker_name = name == "production" ? local.wrangler.env.production.name : local.wrangler.name
      analytics_dataset = one([
        for binding in(name == "production" ? local.wrangler.env.production.analytics_engine_datasets : local.wrangler.analytics_engine_datasets) :
        binding.dataset if binding.binding == "MCP_USAGE"
      ])
    }
  }
}

resource "grafana_data_source" "cloudflare" {
  type = "yesoreyeram-infinity-datasource"
  name = "Powdercrawl Cloudflare"
  uid  = "powdercrawl-cloudflare"
  url  = "https://api.cloudflare.com/client/v4"
  json_data_encoded = jsonencode({
    auth_method  = "bearerToken"
    allowedHosts = ["https://api.cloudflare.com"]
  })
  secure_json_data_encoded = jsonencode({ bearerToken = var.cloudflare_read_token })
}

resource "grafana_folder" "powdercrawl" {
  title = "Powdercrawl"
  uid   = "powdercrawl"
}
