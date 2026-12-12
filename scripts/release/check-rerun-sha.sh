#!/usr/bin/env bash
set -euo pipefail

head_sha=$(gh api "repos/$GITHUB_REPOSITORY/git/ref/heads/main" --jq '.object.sha')
if [[ "$head_sha" != "$GITHUB_SHA" ]]; then
  echo "::error::This run uses an older revision. Start a new release from main."
  exit 1
fi
