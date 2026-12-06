---
name: github-pr-description
description: Draft, open, or update a Powdercrawl GitHub pull request, with screenshots for user-visible web changes.
---

# GitHub pull request description

CI checks every PR body against `.github/pull_request_template.md`. Check a draft before posting it with `node scripts/check-pr-body.mjs .tmp/pr-body.md`.

- Write the title and body from the full branch diff against the base, and again after follow-up commits. Lead with what reviewers or users will see and why it matters. In Verification, list only the checks you ran and their results.
- If an open PR already exists for the branch, edit it in place and keep unrelated text, attachments, and its draft state.
- For user-visible web changes, including copy and interaction states, capture the affected pages from the changed branch into `.tmp/`. When a comparison helps, add before images from the base branch with the same viewport, language, interaction state, and data. Check each image for credentials or other non-public information.
- Upload images with `gh pr create --attach` or `gh pr edit --attach`, then open the PR and confirm each image renders in the Screenshots block. If capture or upload is blocked, say what is missing in Verification.
