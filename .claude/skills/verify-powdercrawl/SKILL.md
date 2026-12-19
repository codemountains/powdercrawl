---
name: verify-powdercrawl
description: Launch an isolated local Powdercrawl Worker (wrangler dev with its own D1/R2 state and port), ingest a real hour of JMA data, and drive the web pages, Markdown, MCP endpoint, and home page in Google Chrome to prove a change works the way a user or MCP client sees it. Use after changing apps/worker, packages/snow-data, migrations, or public assets, and whenever a pull request needs evidence beyond unit tests.
---

# Verify Powdercrawl

Powdercrawl is one Cloudflare Worker. Users touch three surfaces of it: HTML pages (Japanese at `/`, English at `/en`), the Markdown twin of each page (`<path>.md`), and the MCP endpoint at `/mcp`. Cron triggers fill D1 from JMA. This skill drives all of these on a private local instance through one helper, `.claude/skills/verify-powdercrawl/scripts/pc.mjs`.

Run every command from the repository root. Set `PC_RUN` to name the run. Every command in one run uses the same name, and two runs with different names can work side by side.

```sh
export PC_RUN=my-change
S=.claude/skills/verify-powdercrawl/scripts/pc.mjs
```

## Launch

```sh
node $S launch    # migrations into an empty state dir, then wrangler dev on a free port
node $S ingest    # real JMA hourly CSVs and AMeDAS snowfall for the previous full hour
```

- `launch` applies all `migrations/` (they include the station master) to `.tmp/verify-runs/$PC_RUN/state`, starts `wrangler dev` with the main and heartbeat configs, `--local --test-scheduled`, its own port and inspector port, and that state dir. The Wrangler build step runs `npm run build:assets`, which also builds the Pagefind search index. Launch prints `READY http://localhost:<port>` only when `/en/stations/48141` serves Hakuba's page, and gives up after 120 seconds.
- `launch` refuses to start a second instance for the same `PC_RUN`. Set `PC_PORT` to choose the port.
- An instance that has just launched has stations but no observations. `ingest` triggers the two hourly crons through `/cdn-cgi/local/scheduled`, the same path `docs/operations.md` gives for local development. This fetches public JMA files over the network. It ends by printing the number of observation rows and fails when D1 has none.
- The instance never touches `.wrangler/state` (the user's `npm run dev` database) or any deployed environment. `wrangler dev --local` uses local D1, R2, rate limits, and the heartbeat Worker.
- Use the `localhost` URL that `launch` prints. The MCP Host check in `apps/worker/src/mcp/index.ts` also accepts `127.0.0.1` and `[::1]`, and rejects other hosts on local runs.

## Doctor

```sh
node $S doctor
```

This command only reads. It checks that the wrangler process is alive, that the port's listener belongs to this run's process group, that the launch commit equals `HEAD`, that `/en` returns 200, and that `observations` has rows. Run it first whenever anything looks off. If the commit differs, run `stop` and then `launch` again. `wrangler dev` rebuilds when a file changes, but a launch from an older commit misreports what you proved. If a check fails, read the log file whose path doctor prints.

## Drive

| Surface | Command | Notes |
| --- | --- | --- |
| Page or Markdown | `node $S fetch /en/stations/48141.md` | Saves the status, headers, and body. Add headers as `'Accept: text/markdown'`. Redirects are not followed, so a redirect (308) is visible. |
| MCP | `node $S mcp` lists tools; `node $S mcp get_latest_observations '{"station_id":"48141"}'` | A real MCP client (`@modelcontextprotocol/client`) over Streamable HTTP. The exit code is 1 when the tool result has `isError`. |
| Browser | `node $S browser / --fill '#station-query=白馬' --wait '#station-suggestions [role=option]' --press ArrowDown --press Enter --as search-hakuba` | Installed Google Chrome through `playwright-core`. Steps run in order: `--fill sel=text`, `--click sel`, `--press key`, `--wait sel`, plus `--width px` and `--as name` for the evidence file name. It saves an ARIA snapshot, a full-page screenshot, and any page or console errors. |
| D1 | `node $S sql "SELECT count(*) FROM observations"` | Runs any statement on this run's local D1. Use `SELECT` only, to check side effects of ingest. |
| Cron | `curl "http://localhost:<port>/cdn-cgi/local/scheduled?cron=<cron>&time=<ms>"` | Cron strings come from `triggers.crons` in `wrangler.jsonc`. `ingest` covers the hourly ones. |

Use stable handles: element ids such as `#station-query` and `#station-suggestions`, ARIA names, route paths from `apps/worker/src/web/routes.ts`, and MCP tool names from `apps/worker/src/mcp/tools.ts`. Read the feature recipes in [features/README.md](features/README.md).

## Evidence

Every `fetch`, `mcp`, and `browser` call writes to `.tmp/verify-evidence/$PC_RUN/` and prints the path. `.tmp/` is ignored by Git. Proof standards:

- Go through the user's path. Use a page URL, a form, or an MCP call. Do not call a query function directly.
- Capture the action and the state it produced. For a browser flow, the ARIA snapshot records the final URL along with the page.
- When a change affects numbers, show that the same value appears in HTML or Markdown and in MCP, the way `npm run test:e2e` checks it.
- For an ingest change, show the D1 rows (`sql`) as well as the page that displays them.
- Real JMA data changes every hour. Quote the observed time next to each value you report.

## Cleanup

```sh
node $S stop
```

This kills the process group that `launch` started, never processes chosen by name, and deletes `.tmp/verify-runs/$PC_RUN`. Evidence in `.tmp/verify-evidence/$PC_RUN` stays. Run `stop` after a failed attempt as well.

## Gotchas

- `launch` fails right away if the dependencies are missing. Run `npm ci` first. `predev` (`npm run types`) is skipped on purpose, so verification does not rewrite `worker-configuration.d.ts`.
- `ingest` fetches the previous full hour. Shortly after the hour, JMA may not have published that hour yet. If rows are 0, wait a few minutes and run it again.
- The footer status reads `https://status.powdercrawl.com/index.json` from the browser. Offline, or blocked by CORS, the footer shows only its dot. That does not mean the instance is broken.
- Local per-client budgets from `ratelimits` in `wrangler.jsonc` apply (see `apps/worker/src/rate-limit.ts`). A tight loop of uncached pages can get a 429. That 429 is real behavior, not a fault of the harness.
- Pages set `x-robots-tag: noindex` because staging config sets `NOINDEX`.
