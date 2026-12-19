# MCP and discovery

AI clients connect to `/mcp` with no authentication and find the server through discovery files.

## Sub-features

- `mcp-tools`: `tools/list` returns every tool registered in `apps/worker/src/mcp/tools.ts`.
- `mcp-call`: a tool call returns structured JSON with source URLs.
- `mcp-error`: invalid input returns `isError` with a validation message.
- `discovery-files`: `/mcp/server-card`, `/.well-known/mcp/server-card.json`, `/llms.txt`, `/.well-known/agent-skills/index.json`, `/robots.txt`.

## How to get to it (user POV)

- Add `http://localhost:<port>/mcp` as a connector in an MCP client, or use the Connect button on the home page.
- Fetch the discovery URLs.

## Driving it with pc.mjs

Preconditions:

- The baseline holds.

- **List.** Run `node $S mcp`. The names printed match the tools registered in `apps/worker/src/mcp/tools.ts`.
- **Call.** Run `node $S mcp list_regions`. The exit code is 0 and the result lists the regions.
- **Invalid input.** Run `node $S mcp get_latest_observations '{}'`. The exit code is 1 and the text starts with `Input validation error`.
- **Server card.** Run `node $S fetch /.well-known/mcp/server-card.json`. The status is 200 and the JSON names the server and `/mcp`.
- **Skills index.** Run `node $S fetch /.well-known/agent-skills/index.json`. Its listed SKILL.md URL also returns 200 with `fetch`.

## Gotchas

- Connect with `localhost`, `127.0.0.1`, or `[::1]`. `apps/worker/src/mcp/index.ts` rejects other Host headers on local runs.
- URLs in tool results use the request origin, so locally they point to `http://localhost:<port>`.
