# AGENTS.md

These instructions apply to the ChatGPT and Claude plugins in this directory, in addition to the [repository instructions](../AGENTS.md). See the [README](README.md) for what each file does.

## Which plugin a file belongs to

- **Both plugins:** the metadata that `chatgpt/plugin.json` and `powdercrawl/.claude-plugin/plugin.json` have in common. Change both manifests together; [`tests/release/claude-plugin.test.ts`](../tests/release/claude-plugin.test.ts) lists the fields that must match.
- **ChatGPT only:** `chatgpt/`. The website also serves its skill.
- **Claude only:** everything else in `powdercrawl/`.

## Rules

- Everything in `chatgpt/` and `powdercrawl/`, including the README, is public: it is submitted to OpenAI, installed by Claude users, or served on the website. Keep secrets, App IDs, and staging hostnames out of both. Put maintainer notes in this directory.
- Claude installs only `powdercrawl/`. Keep files for other tools out of it: the Claude directory accepts scripts and most configuration files only from organizations that Anthropic has verified. Do not add symbolic links or refer to paths outside it, and do not link to them from its README. Do not add a `CLAUDE.md` there, because the Claude directory warns about it.
- Keep web addresses, email addresses, links, code blocks, HTML-like tags, commands, and dotted names that end in a domain suffix, such as `station.id`, out of the README and the skill in `powdercrawl/`. The Claude directory does not accept text changes that contain them automatically. Links to forecasts and licenses come from the MCP results.
- Do not move or rename `powdercrawl/`. The Claude directory cannot change the folder of an existing submission.
- Keep production URLs (`https://powdercrawl.com`). The packaging script rewrites them for ChatGPT staging packages, and the tests fail if staging URLs appear here.
- To add, rename, or remove a file in the ChatGPT ZIP, update [`scripts/release/package-chatgpt-plugin.mjs`](../scripts/release/package-chatgpt-plugin.mjs) and [`tests/release/chatgpt-plugin.test.ts`](../tests/release/chatgpt-plugin.test.ts) in the same change. Moving the skill or the logo also affects [`scripts/build/worker-assets.mjs`](../scripts/build/worker-assets.mjs) and `build.watch_dir` in [`wrangler.jsonc`](../wrangler.jsonc).
- The MCP tools are defined in `apps/worker/src/mcp/tools.ts` and `apps/worker/src/mcp/schemas.ts`. When a tool name, input, or output field changes, update both skills, the review test cases, and the listing text that mention it in the same change.
- Changes to the ChatGPT skill also change the public `/agent-onboarding/SKILL.md` and the digest in the Agent Skills index, so check them as website changes too.
- Write the listings in English, and update the `ja-JP` translation whenever the English ChatGPT description changes. Default prompts and review prompts may be in Japanese or English, matching the questions users ask.
- When the README's account of what is sent where or the [privacy policy](../apps/worker/src/web/pages/privacy.ts) changes, keep the two consistent.
- Both plugins share one `version`. Claude users receive an update only when it is raised. When a skill, a manifest, an MCP file, or the README changes, ask the user whether to bump `version`. When the ChatGPT listing changes, also update `publication.release_notes`.

## Verification

- Run `npm test`, `npm run package:chatgpt`, and `claude plugin validate --strict --profile directory plugins/powdercrawl`.
- Do not commit `plugins/dist/chatgpt/` or a personal ZIP.
- Ask the user to run the [manual check](../docs/operations.md#manual-check) in ChatGPT, which an agent cannot do.
