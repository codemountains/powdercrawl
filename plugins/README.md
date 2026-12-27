# Powdercrawl plugins

This directory is the source of two plugins, one for ChatGPT and one for Claude. Both connect to the read-only [Powdercrawl MCP server](https://powdercrawl.com/en/docs/mcp) and include a skill that explains which tool answers which question.

[`powdercrawl`](powdercrawl) is the Claude plugin. Claude installs only that folder, and its directory rejects symbolic links, paths outside the folder, and most configuration files for other tools. [`chatgpt`](chatgpt) holds the files that only ChatGPT needs. OpenAI receives them as a ZIP.

## Contents

| Path | Used by | Contents |
| --- | --- | --- |
| [`powdercrawl/skills/powdercrawl/SKILL.md`](powdercrawl/skills/powdercrawl/SKILL.md) | Claude | Skill for the Claude plugin only. It assumes the MCP connection, and holds no web addresses or code blocks because the Claude directory does not accept updates that contain them automatically |
| [`chatgpt/skills/powdercrawl/SKILL.md`](chatgpt/skills/powdercrawl/SKILL.md) | ChatGPT | Onboarding skill. The website also serves it at [`/agent-onboarding/SKILL.md`](https://powdercrawl.com/agent-onboarding/SKILL.md) |
| [`powdercrawl/README.md`](powdercrawl/README.md) | Claude | Public description. The Claude directory shows it on the listing |
| [`powdercrawl/.claude-plugin/plugin.json`](powdercrawl/.claude-plugin/plugin.json) | Claude | Plugin manifest. It repeats the metadata it has in common with the ChatGPT manifest. Its `description` is the ChatGPT `longDescription`, which must fit the Claude directory's 500 characters |
| [`powdercrawl/.claude-plugin/icon.png`](powdercrawl/.claude-plugin/icon.png) | Claude | Listing icon, rendered from [`powdercrawl-icon.svg`](../apps/worker/public/powdercrawl-icon.svg) |
| [`powdercrawl/.mcp.json`](powdercrawl/.mcp.json) | Claude | MCP server connection in Claude's format |
| [`chatgpt/plugin.json`](chatgpt/plugin.json) | ChatGPT | Plugin manifest: the ChatGPT listing, default prompts, review test cases, release notes, and the Japanese listing translation |
| [`chatgpt/mcp.json`](chatgpt/mcp.json) | ChatGPT | MCP server connection in OpenAI's format |
| [`chatgpt/assets/`](chatgpt/assets/) | ChatGPT | Composer icon and listing logo. The website also serves the logo at [`/brand/powdercrawl-logo.png`](https://powdercrawl.com/brand/powdercrawl-logo.png) |

The two MCP files stay separate because OpenAI and Claude require different `type` values for the same server.

These files always point to production. [`scripts/release/package-chatgpt-plugin.mjs`](../scripts/release/package-chatgpt-plugin.mjs) rewrites the origin for ChatGPT staging packages, and [`scripts/build/worker-assets.mjs`](../scripts/build/worker-assets.mjs) copies the skill and the logo into the website.

## Build the ChatGPT package

```sh
npm run package:chatgpt
```

The command writes `plugins/dist/chatgpt/powdercrawl-<version>.zip`, using the `version` in `chatgpt/plugin.json`. The ZIP contains only the files that the packaging script lists, so the README and the Claude files stay out of it. For staging packages, domain verification, uploading, and the manual check, see [Operations](../docs/operations.md#chatgpt-plugin).

## Release the Claude plugin

The Claude plugin needs no build. The Claude directory reads `plugins/powdercrawl` from this repository. See [Operations](../docs/operations.md#claude-plugin) for validation, submission, and updates.

## Tests

`npm test` runs these checks:

- [`tests/release/chatgpt-plugin.test.ts`](../tests/release/chatgpt-plugin.test.ts) checks the contents of each ChatGPT package.
- [`tests/release/claude-plugin.test.ts`](../tests/release/claude-plugin.test.ts) checks that the two manifests agree and that Claude can install the folder.
- [`tests/repository/agent-skills-index.test.ts`](../tests/repository/agent-skills-index.test.ts) checks the discovery index for the skill.

## License

The Powdercrawl name and logos, including the plugin icons, are not covered by the Apache License 2.0, except for use as attribution. See [Licensing](../docs/product.md#licensing).
