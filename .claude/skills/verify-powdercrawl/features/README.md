# Powdercrawl verification map

This directory holds the recipes for verifying what Powdercrawl's users see. Read this index first, then drive the app with the matching feature file. The commands assume `S=.claude/skills/verify-powdercrawl/scripts/pc.mjs` and a `PC_RUN` set as in [SKILL.md](../SKILL.md).

## Baseline preconditions

- Run `node $S launch`, then `node $S ingest`, on a run name of your own.
- `node $S doctor` passes every check, and observations has more than 0 rows.
- Never drive the user's `npm run dev` on port 8787 or a deployed environment.

## Driving conventions

- Start from the baseline. Ingest only adds rows, so the recipes can run in any order.
- Prefer element ids, ARIA names, and route paths over position on the page.
- Check both languages when a change touches copy: `/...` is Japanese and `/en/...` is English.
- Quote values together with their observed time, because real JMA data changes every hour.

## Proof and skip reporting

- Browser proof is the `.aria.txt` file (with its final URL) plus the `.png` screenshot.
- Page proof is the `fetch-*.txt` file, which has the status, headers, and body.
- MCP proof is the `mcp-*.json` file.
- For data, the same value appears in HTML or Markdown and in MCP.
- When a precondition is not met (for example, JMA has not published the hour yet), report the command you ran and the reason. Never mark an entry point verified through a different path.

## Features

- [Station search](./station-search.md): suggestions on the home page and the station directory, the directory query, and the MCP `search_stations` tool.
- [Station pages](./station-pages.md): the latest, hourly, daily, and statistics views in HTML, in Markdown, and through MCP.
- [Rankings](./rankings.md): snowfall rankings for the whole country and by region, on the web and through MCP.
- [Hourly ingest](./hourly-ingest.md): the cron, its D1 rows, and the published values.
- [MCP and discovery](./mcp-discovery.md): the tool list, the server card, `llms.txt`, and the Agent Skills index.
