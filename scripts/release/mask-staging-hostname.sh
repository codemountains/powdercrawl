#!/usr/bin/env bash
set -euo pipefail

: "${STAGING_HOSTNAME:?Set the STAGING_HOSTNAME secret in the staging environment}"
: "${CLOUDFLARE_ACCOUNT_ID:?Set the CLOUDFLARE_ACCOUNT_ID secret}"
: "${CLOUDFLARE_API_TOKEN:?Set the CLOUDFLARE_API_TOKEN secret}"

# Check the account before Wrangler can print a deployment or preview URL.
subdomain=$(curl --fail --silent --show-error --max-time 30 \
  --header @- "https://api.cloudflare.com/client/v4/accounts/$CLOUDFLARE_ACCOUNT_ID/workers/subdomain" \
  <<< "Authorization: Bearer $CLOUDFLARE_API_TOKEN" | jq -er '.result.subdomain | strings | select(length > 0)')
if [[ "$STAGING_HOSTNAME" != "powdercrawl-staging.$subdomain.workers.dev" ]]; then
  echo "STAGING_HOSTNAME does not match the staging Worker's hostname in the selected Cloudflare account." >&2
  exit 1
fi

# A URL for another Worker in this account can reveal the same subdomain.
printf '::add-mask::%s\n' "$subdomain"
