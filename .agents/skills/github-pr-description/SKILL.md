---
name: github-pr-description
description: Draft, open, or update a Powdercrawl GitHub pull request using the repository template and attach screenshots for user-visible web changes.
---

# GitHub pull request description

## Prepare the PR body

- Check the current branch and working tree status. Confirm the intended PR head and base, and review the full branch diff against that base, including for updates after follow-up commits. Before publishing, verify the intended changes are committed and pushed to the PR head branch.
- Read `.github/pull_request_template.md` from the repository root and use its structure. Summarize what reviewers or users will see and why the change matters before describing implementation details. Base the title and body on the full branch diff. Record the checks actually run and their results. Include relevant impact, review guidance, and issue links. Remove instructional comments and inapplicable optional sections.
- Before opening a PR or retrying a failed creation, look for an open PR with the intended head and base. If one exists, update it in place. Read its current body, update the relevant sections, and preserve unrelated text, existing attachments, and its draft or ready-for-review status.

## Capture web screenshots

- For user-visible web changes, including copy and interaction states, capture the affected pages or states from the changed branch and save the images in `.tmp/`. Omit the Screenshots section when the web UI is unaffected.
- Include before and after images when comparison helps. Capture the before image from the base branch and match the viewport, display language, and interaction state across both captures. For pages with changing observations or rankings, use the same data when practical.
- Review each image before uploading. Crop, redact, or recapture any image that shows credentials or other non-public information.

## Attach and verify

- Embed images with descriptive alt text inside the template's `<details>` block. Leave a blank line after `<summary>`. Use GitHub's PR editor to upload the images, or use `gh pr create` or `gh pr edit` with `--body-file` and `--attach` if the command supports it.
- With the CLI, reference each local image inside the block and pass the matching file with `--attach`. Markdown paths in the body file resolve from its directory, with a fallback to the working directory. Matching references become GitHub attachment URLs in place. Unmatched attachments are appended to the end of the PR body.
- Open the posted PR and verify that each image renders inside the collapsed section. Check that no local image references or duplicate attachments remain. If an image was appended at the end, move its uploaded reference into the block. If capture or upload is blocked, explain what is missing in Verification and keep the screenshot requirement pending.
