#!/usr/bin/env bash
set -euo pipefail

plan="$RUNNER_TEMP/grafana.tfplan"
status=0
terraform plan -lock-timeout=5m -detailed-exitcode -out="$plan" || status=$?
case "$status" in
  0) result="No changes" ;;
  2)
    result="Changes planned"
    if [[ "$OPERATION" == "apply" ]]; then
      terraform apply -lock-timeout=5m "$plan"
      result="Changes applied"
    fi
    ;;
  *) exit "$status" ;;
esac
echo "Grafana: $result." >> "$GITHUB_STEP_SUMMARY"
