---
name: github-pr-description
description: Draft, open, or update a Powdercrawl GitHub pull request using the repository template and attach screenshots for user-visible web changes.
---

# GitHub pull request description

1. From the repository root, read `.github/pull_request_template.md` and use it as the starting point for the PR body. Review the diff against the PR base before filling it in. Explain why the change is needed, what it changes, and how it works. Record the checks actually run and their results. Include relevant impact, review guidance, and issue links. Remove instructional comments and inapplicable optional sections. When editing an existing PR, preserve relevant context and attachments.
2. For user-visible web changes, including copy and interaction states, capture the affected pages or states from the changed branch and save the images in `.tmp/`. Include before and after images when comparison helps. Embed the images with descriptive alt text inside the template's `<details>` block. Keep a blank line between `<summary>` and the image Markdown. Remove the Screenshots section when the web UI is unaffected.
3. Use GitHub's PR editor to upload the images and insert the attachment Markdown inside the block. With a GitHub CLI version that supports `--attach`, you can reference each local image inside the block in the body file and pass the same path with `--attach` to `gh pr create` or `gh pr edit` together with `--body-file`. The CLI rewrites matching image paths to GitHub attachment URLs in place. Check the posted PR to confirm the images render inside the collapsed section. If capture or upload is blocked, explain what is missing in Verification and keep the screenshot requirement pending.
