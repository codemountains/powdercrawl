# AGENTS.md

These instructions apply to the ChatGPT plugin in this directory, in addition to the [repository instructions](../../../AGENTS.md). See the [README](README.md) for what each file does.

- Everything here except `README.md`, `AGENTS.md`, and `CLAUDE.md` is submitted to OpenAI or served on the website. Edit these files as public text, and keep secrets, App IDs, and staging hostnames out of them.
- Keep production URLs (`https://powdercrawl.com`). The packaging script rewrites them for staging, and its tests fail if staging URLs appear here.
- To add, rename, or remove a packaged file, update [`scripts/package-chatgpt-plugin.mjs`](../../../scripts/package-chatgpt-plugin.mjs) and [`tests/release/chatgpt-plugin.test.ts`](../../../tests/release/chatgpt-plugin.test.ts) in the same change. Moving the skill or the logo also affects [`scripts/build-worker-assets.mjs`](../../../scripts/build-worker-assets.mjs) and `build.watch_dir` in [`wrangler.jsonc`](../../../wrangler.jsonc).
- The MCP tools are defined in `apps/worker/src/mcp/tools.ts` and `apps/worker/src/mcp/schemas.ts`. When a tool name, input, or output field changes, update the skill, the review test cases, and the listing text that mention it in the same change.
- Changes to the skill also change the public `/agent-onboarding/SKILL.md` and the digest in the Agent Skills index, so check them as website changes too.
- Write the listing in English, and update the `ja-JP` translation whenever the English description changes. Default prompts and review prompts may be in Japanese or English, matching the questions users ask.
- When the submitted listing changes, update `publication.release_notes` and ask the user whether to bump `version`.
- Verify with `npm test` and `npm run package:chatgpt`. Do not commit `plugins/dist/chatgpt/` or a personal ZIP. Ask the user to run the [manual check](../../../docs/operations.md#manual-check) in ChatGPT, which an agent cannot do.
