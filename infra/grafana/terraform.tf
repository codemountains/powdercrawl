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
    error_message = "Use the Cloudflare account ID that owns the production resources."
  }
}

variable "staging_cloudflare_account_id" {
  type = string
  validation {
    condition = (
      can(regex("^[a-f0-9]{32}$", var.staging_cloudflare_account_id)) &&
      var.staging_cloudflare_account_id != var.cloudflare_account_id
    )
    error_message = "Supply the staging Cloudflare account ID, distinct from production."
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
  description = "Cloudflare token with Account Analytics Read and D1 Read for the production account."
}

variable "staging_cloudflare_read_token" {
  type        = string
  sensitive   = true
  nullable    = false
  description = "Cloudflare token with Account Analytics Read and D1 Read for the staging account."
}

variable "alert_email" {
  type        = string
  sensitive   = true
  description = "Operations email address for Grafana alerts."
}

variable "alert_triage_token" {
  type        = string
  sensitive   = true
  default     = null
  description = "Fine-grained GitHub token with only Actions write on the alert triage repository, for the dispatch. Empty disables the webhook."
}

variable "alert_triage_repository" {
  type        = string
  default     = "codemountains/powdercrawl-devops"
  description = "Private repository whose alert triage workflow the webhook starts. Its reports come from production logs and stay there until a person files an issue here."
  validation {
    condition     = can(regex("^[A-Za-z0-9_.-]+/[A-Za-z0-9_.-]+$", var.alert_triage_repository))
    error_message = "Use owner/name."
  }
}

variable "loki_datasource_uid" {
  type        = string
  default     = "grafanacloud-logs"
  description = "Grafana Cloud Loki data source that receives the Workers Logs export."
}

variable "tempo_datasource_uid" {
  type        = string
  default     = "grafanacloud-traces"
  description = "Grafana Cloud Tempo data source that receives the Workers Traces export."
}

locals {
  alert_triage_enabled = nonsensitive(var.alert_triage_token != null && var.alert_triage_token != "")

  datasources = { for env, ds in grafana_data_source.cloudflare : env => { type = ds.type, uid = ds.uid } }
  loki        = { type = "loki", uid = var.loki_datasource_uid }
  tempo       = { type = "tempo", uid = var.tempo_datasource_uid }
  wrangler    = jsondecode(file("${path.module}/../../wrangler.jsonc"))
  # Each environment's Workers plan and its D1 allowances, shared with scripts/release/budget.mjs.
  workers_plans = jsondecode(file("${path.module}/../cloudflare-plans.json")).workers
  environments = {
    for name, id in var.d1_database_ids : name => {
      account_id   = name == "production" ? var.cloudflare_account_id : var.staging_cloudflare_account_id
      database_id  = id
      worker_name  = name == "production" ? local.wrangler.env.production.name : local.wrangler.name
      workers_plan = local.workers_plans.environments[name]
      analytics_dataset = one([
        for binding in(name == "production" ? local.wrangler.env.production.analytics_engine_datasets : local.wrangler.analytics_engine_datasets) :
        binding.dataset if binding.binding == "MCP_USAGE"
      ])
    }
  }
}

moved {
  from = grafana_data_source.cloudflare
  to   = grafana_data_source.cloudflare["production"]
}

resource "grafana_data_source" "cloudflare" {
  for_each = local.environments
  type     = "yesoreyeram-infinity-datasource"
  name     = each.key == "production" ? "Powdercrawl Cloudflare" : "Powdercrawl Cloudflare staging"
  uid      = each.key == "production" ? "powdercrawl-cloudflare" : "powdercrawl-cloudflare-staging"
  url      = "https://api.cloudflare.com/client/v4"
  json_data_encoded = jsonencode({
    auth_method  = "bearerToken"
    allowedHosts = ["https://api.cloudflare.com"]
  })
  secure_json_data_encoded = jsonencode({ bearerToken = each.key == "production" ? var.cloudflare_read_token : var.staging_cloudflare_read_token })
}

resource "grafana_folder" "powdercrawl" {
  title = "Powdercrawl"
  uid   = "powdercrawl"
}
