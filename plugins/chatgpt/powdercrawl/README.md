# Powdercrawl plugin for ChatGPT

This directory is the source of the Powdercrawl plugin for ChatGPT. The plugin connects ChatGPT to the read-only [Powdercrawl MCP server](https://powdercrawl.com/en/docs/mcp) and bundles an onboarding skill that explains which tool answers which question. It needs no authentication.

## Contents

| Path | Contents |
| --- | --- |
| [`plugin.json`](plugin.json) | Plugin manifest: the ChatGPT listing, default prompts, review test cases, release notes, and the Japanese listing translation |
| [`mcp.json`](mcp.json) | The MCP server the plugin connects to, `https://powdercrawl.com/mcp`, over Streamable HTTP without authentication |
| [`skills/powdercrawl/SKILL.md`](skills/powdercrawl/SKILL.md) | Onboarding skill. The website also serves it at [`/agent-onboarding/SKILL.md`](https://powdercrawl.com/agent-onboarding/SKILL.md) |
| [`assets/`](assets/) | Composer icon and listing logo. The website also serves the logo at [`/brand/powdercrawl-logo.png`](https://powdercrawl.com/brand/powdercrawl-logo.png) |

The files here always point to production. [`scripts/package-chatgpt-plugin.mjs`](../../../scripts/package-chatgpt-plugin.mjs) rewrites the origin for staging packages, and [`scripts/build-worker-assets.mjs`](../../../scripts/build-worker-assets.mjs) copies the skill and the logo into the website.

## Build the package

```sh
npm run package:chatgpt
```

The command writes `plugins-zip/powdercrawl.zip` at the repository root. The ZIP contains only the files that the packaging script lists, so this README and the agent instructions stay out of it. For staging packages, domain verification, uploading, and the manual check, see [Operations](../../../docs/operations.md#chatgpt-plugin).

## Tests

`npm test` runs [`tests/release/chatgpt-plugin.test.ts`](../../../tests/release/chatgpt-plugin.test.ts), which checks the contents of each package, and [`tests/agent-skills-index.test.ts`](../../../tests/agent-skills-index.test.ts), which checks the discovery index for the skill.

## License

The Powdercrawl name and the logos in `assets/` are not covered by the Apache License 2.0, except for use as attribution. See [Licensing](../../../docs/product.md#licensing).
