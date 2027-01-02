# Architecture

Powdercrawl is one Cloudflare Worker that collects observations on a schedule and serves them as HTML, Markdown, and MCP, plus a private Worker for requests with sensitive URLs. This document explains how the pieces fit and why they were chosen. For details, read the code that each section points to.

## Data flow

```mermaid
flowchart LR
  JMA[JMA CSV files and AMeDAS JSON] -->|Cron| Ingest[apps/worker/src/ingest]
  WIS[WIS 2.0 Global Cache, JMA radiosonde BUFR] -->|Cron| Ingest
  Ingest -->|original CSV and BUFR files| R2[(R2: raw files)]
  Ingest -->|normalized rows| D1[(D1)]
  NASA[NASA NSIDC DAAC] -->|GitHub Actions| VIIRS[Daily satellite conversion]
  VIIRS --> Snow[R2: native pixels and map tiles]
  Snow --> Cover[Satellite snow cover]
  Cover --> Web
  Cover --> MCP
  Cover --> API[Map tiles and JSON]
  AWS[Open-Meteo on AWS] -->|GitHub Actions| Grids[R2: regional forecast grids]
  Grids --> Map[Weather map]
  JMA -->|analyzed snowfall tiles| Map
  Map --> Web
  Map --> MCP
  Map --> API
  D1 --> Query[packages/snow-data/src/query]
  Query --> Web[Web: HTML and Markdown]
  Query --> MCP["MCP: /mcp"]
  OpenMeteo[Open-Meteo] -->|on demand via private Worker| Forecast[apps/worker/src/forecast]
  KV[(Workers KV)] <--> Forecast
  D1 -->|usage reservations| Forecast
  Forecast --> Web
  Forecast --> MCP
  JAN[Japan Avalanche Network] -->|on demand via private Worker| Avalanche[Regional avalanche display]
  Avalanche <--> JANCache[Dedicated Workers KV via private Worker]
  Avalanche --> HTML[Web page]
  Avalanche --> App[MCP App]
```

1. **Collect.** Cron triggers in `wrangler.jsonc` call `scheduled()` in `apps/worker/src/index.ts`, which hands them to `apps/worker/src/ingest/index.ts` to dispatch to the jobs. Each CSV and BUFR job stores the original file in R2, validates it, and publishes the normalized rows to D1 in one batch. The AMeDAS map job keeps no copy and compares each map's digest with the stored one before writing.
2. **Recover.** Surface jobs retry missing hours or days within the upstream publication window. Upper-air jobs track individual bulletins because each station can report at a different time and issue corrections. CSV and upper-air recovery reuse raw files already in R2. AMeDAS recovery fetches the map again, so its window follows the [map retention](data-sources.md#upstream-behavior).
3. **Serve.** `fetch()` checks the client's request and D1 read budgets, then routes `/mcp` to the Hono MCP app and everything else to the Hono web app. Both call the same query functions, so every format returns the same numbers.

## Technology choices

| Choice | Reason |
| --- | --- |
| Cloudflare Workers, D1, R2 (Workers Paid in production, Workers Free in staging) | One deployable unit for collection and serving, within the included usage of each environment's plan for the expected load. [`infra/cloudflare-plans.json`](../infra/cloudflare-plans.json) records each environment's Workers plan, the zone plan, and the limits that alerts, the release budget and the WAF rules use. The release decision depends on measuring that load; see [Operations](operations.md#release-measurements). |
| Python in GitHub Actions for satellite conversion | HDF5 decoding and reprojection run once per daily product. Keeping the native bytes separate from display tiles lets a point query read one pixel without decoding a raster. A shared index makes a new day visible only after all its files arrive. |
| TypeScript in the Workers | Parsing, calculation, and serving share one implementation in `packages/snow-data`. |
| D1 read replication for serving, through one D1 session per request | The primary is in Asia-Pacific, and most uncached requests come from North America, where each D1 round trip to the primary takes about 190 ms. Requests read from a nearby replica. The publication revision is read from the primary, and data cached under it is read from the position of that read or later, so a lagging replica cannot store older data under a newer key. A replica can stop answering or fail at once while the primary stays healthy, so a [read that waits too long or fails with a transient error](../packages/snow-data/src/query/query.ts) also goes to the primary and the first success is served. Ingestion writes and reads through the primary without a session. |
| [Forecast cache](../apps/worker/src/forecast/cache.ts) in Workers KV | A forecast can be reused across Cloudflare locations and response formats. Observation publications do not invalidate it. A private digest and model ID let single-model and comparison requests reuse the same series. Separate requests preserve each model’s grid and retrieval time. [Availability hints](../apps/worker/src/forecast/updates.ts) trigger refresh after propagation, with an age limit per model because KV and the provider can both lag. |
| Raw files in R2, normalized rows in D1 | Lets an interrupted job resume or a correction be reprocessed without fetching the source file again. |
| Independent upper-air collection and publication | A delayed balloon launch should not hold up surface data or other stations. Keeping a complete sounding together prevents a correction from mixing readings from different revisions. |
| A dedicated BUFR decoder | The JMA land soundings use a known template. Reading the required fields directly avoids expanding thousands of samples into objects. Rejecting unknown layouts protects against silent errors when the template changes. |
| Stateless Streamable HTTP MCP (`createMcpHandler` from the MCP TypeScript SDK) | No session state to store, so any client can connect without authentication. |
| No browser `Origin` check on `/mcp` | The data is public and read-only, with no cookies or credentials, so browser-based clients on any origin may connect. The per-client budgets still apply. |
| [Forecast reservations](../apps/worker/src/forecast/budget.ts) | An atomic D1 update bounds total upstream calls across locations. Each environment gets a separate share. Web pages can spend only part of it, so a crawl cannot use up the calls left for MCP. Only cache misses consume this allowance. Failure leaves observations available. |
| Per-client budgets for requests and D1 rows read, in the Worker | D1 rows read are the scarcest plan allowance, and one uncached ranking page reads more rows than a thousand cached pages. A request count alone cannot protect them, so each served request also pays for the rows it read. The site has no accounts, so a client is its IP address, or its /64 network for IPv6, where one subscriber or server usually holds the whole network. Workers Rate Limiting needs no storage and counts per Cloudflare location. The Zone WAF still limits a few expensive paths before the Worker runs. It also challenges self-declared bots that Cloudflare has not verified, and browser-like clients from hosting networks, on data pages: these crawled from many IPs, each below any rate limit. Point forecast pages challenge every browser, because crawlers on residential networks look like readers and each page spends the shared forecast allowance. Verified crawlers pass, so AI crawlers stay allowed. |
| A private Worker for heartbeats and [forecast requests](../apps/heartbeat/src/forecast.ts) | The monitor URL is a credential, and Workers Traces record the full URL of every outbound fetch. Only the heartbeat Worker holds the URL, with tracing and logs off, and the main Worker calls it through a service binding. |
| Hono for HTML, Markdown, and `/mcp` | Lightweight routing with content negotiation. MCP is a separate Hono app so that web-only middleware stays off it. CORS and the DNS rebinding Host check are Hono middleware (`hono/cors`, `@modelcontextprotocol/hono`) in front of the SDK handler, so MCP needs no Workers-specific wrapper. |
| Pagefind for station suggestions | The index is built at deploy time from the station master in the migrations and served as static assets. Search needs no D1 reads. |
| WebGL 2 without a library for the home hero scene | The scene draws everything with its own few shaders, so a 3D library would add over 100 KB of compressed script and gain nothing. Like the other browser scripts, it needs no build step. |

The weather map shares regional grids across viewers. Extracting them once per model run keeps map playback independent of the point forecast quota and avoids sending global datasets to the browser. The publisher switches the index after all referenced files are available so a failed transfer leaves the previous map usable.

## Where things are defined

The code is the source of truth. Look here, not in prose:

| Topic | Source of truth |
| --- | --- |
| Worker Cron schedules, bindings, environments | [Wrangler configuration](../wrangler.jsonc) |
| Execution log lines, trace attributes, and their export to Grafana Cloud | `apps/worker/src/observability.ts`, `observability` in the [Wrangler configuration](../wrangler.jsonc) |
| Public traffic limits before the Worker | [Zone WAF rules](../infra/cloudflare/waf.tf) |
| Per-client request and D1 read budgets in the Worker | `apps/worker/src/rate-limit.ts`, with the budget sizes and `READ_LIMIT_MODE` in the [Wrangler configuration](../wrangler.jsonc) |
| Collection, retries, automatic backfill, retention | `apps/worker/src/ingest/` (`index.ts`, `hourly/`, `daily.ts`, `season.ts`, `shared/`) |
| Manual backfill and its windows | `scripts/backfill/` |
| WIS 2.0 discovery, recovery and report selection | [Upper-air ingestion](../apps/worker/src/ingest/upper-air/) |
| Radiosonde identifiers, BUFR decoding and upper-air observations | [Launch sites](../packages/snow-data/src/stations/upper-air.ts), [decoder](../packages/snow-data/src/jma/upper-air.ts), [queries](../packages/snow-data/src/query/upper-air.ts) |
| Ingestion heartbeat to the external monitor | `apps/heartbeat/`, called from `apps/worker/src/ingest/shared/heartbeat.ts` |
| JMA file URLs and parsers | `packages/snow-data/src/jma/` |
| JMA daily and season release times | `packages/snow-data/src/jma/release-slots.ts` |
| Station master, regions, romanization | `packages/snow-data/src/stations/`, `migrations/`, [station master update workflow](../.github/workflows/propose-station-master-update.yml) |
| Quality, observation times, rankings, search, statistics | `packages/snow-data/src/query/` |
| D1 schema | `migrations/` |
| Mountain names, locations and elevations | [Pinned MountainSet JP release](../data/mountains/source-versions.json), [import and validation](../scripts/mountains/master.ts), [maintenance procedure](operations.md#maintain-the-mountain-master) |
| Representative points inside ski areas | [Master and boundary decisions](../scripts/ski-resorts/master.ts), [terminal selection](../scripts/ski-resorts/endpoints.ts), [map features](../scripts/ski-resorts/terrain-map.ts), [boundary review page](../scripts/ski-resorts/boundaries/client.js), [master workflow](operations.md#build-the-resort-master) |
| Live camera catalog | [Source survey](../scripts/live-cameras/survey.ts), [camera schema and evidence links](../scripts/live-cameras/catalog.ts), [ID assignment and master generation](../scripts/live-cameras/master.ts), [review procedure](operations.md#maintain-the-live-camera-master) |
| Resort catalog and lift terminals | [Input schema](../scripts/ski-resorts/catalog.ts), [route identity](../scripts/ski-resorts/match.ts), [snapshot reconciliation](../scripts/ski-resorts/survey.ts), [endpoint selection](../scripts/ski-resorts/generate.ts), [review tool](../scripts/ski-resorts/review.ts), [lift review procedure](operations.md#review-lift-terminals) |
| Weather map | [Update workflow](../.github/workflows/weather-map.yml), [grid extraction](../scripts/weather-map/update.py), [publication](../scripts/weather-map/publish.mjs), [shared service](../apps/worker/src/weather-map/), [map](../apps/worker/public/weather-map/), [MCP App](../apps/worker/src/mcp/weather-map.ts) |
| Satellite snow cover | [Daily workflow](../.github/workflows/viirs.yml), [Earthdata](../scripts/viirs/earthdata.py), [day selection](../scripts/viirs/update.py), [conversion](../scripts/viirs/convert.py), [publication](../scripts/viirs/publish.mjs), [point lookup](../apps/worker/src/viirs/service.ts), [API](../apps/worker/src/viirs/api.ts), [shared map](../apps/worker/public/viirs/map.js), [Web page](../apps/worker/src/web/pages/snow-cover.ts), [MCP App](../apps/worker/src/mcp/snow-cover.ts) |
| Avalanche display and area lookup | [Private fetch](../apps/heartbeat/src/avalanche.ts), [regional selection](../apps/worker/src/avalanche/service.ts), [shared view](../apps/worker/src/avalanche/card.ts), [Web page](../apps/worker/src/web/pages/avalanche.ts), [MCP App](../apps/worker/src/mcp/avalanche.ts) |
| Forecast requests and model output | [Provider](../apps/worker/src/forecast/provider.ts), [shared service](../apps/worker/src/forecast/service.ts), [citation pages](../apps/worker/src/web/pages/forecast.ts) |
| MCP tools: names, inputs, outputs, descriptions | [Observations](../apps/worker/src/mcp/tools.ts), [schemas](../apps/worker/src/mcp/schemas.ts), [forecasts](../apps/worker/src/mcp/forecast.ts), [live cameras](../apps/worker/src/mcp/live-cameras.ts) and their [search index](../scripts/build/live-cameras.mjs) |
| MCP transport, CORS, and the Host check | `apps/worker/src/mcp/index.ts` |
| Web URLs, HTML, Markdown, JSON-LD, caching | `apps/worker/src/web/` |
| Home hero scene (snow falling on mountains, and Santa's sleigh at Christmas) | `apps/worker/public/home-scene.js`, `apps/worker/public/home-santa.js` |
| Station suggestion index (Pagefind) | `scripts/build/station-search.mjs` |
| Discovery documents: `llms.txt`, `robots.txt`, sitemaps, the API catalog, the MCP Server Card, and the ARD manifest | `apps/worker/src/web/discovery.ts`, with the server name, version, capabilities and protocol versions in `apps/worker/src/mcp/info.ts` |
| Public guides, Metrics and quality page, terms, privacy | `apps/worker/src/web/pages/` (`guide.ts`, `terms.ts`, `privacy.ts`) |
| Agent onboarding skill (`/agent-onboarding/SKILL.md`) and the Agent Skills discovery index that lists it (`/.well-known/agent-skills/index.json`) | `plugins/chatgpt/skills/powdercrawl/SKILL.md` (copied at build time), with the index written by `scripts/build/agent-skills-index.mjs` |
| ChatGPT plugin listing and review test cases | `plugins/chatgpt/plugin.json` |
| Claude plugin listing and skill | [Manifest](../plugins/powdercrawl/.claude-plugin/plugin.json), [description](../plugins/powdercrawl/README.md), [skill](../plugins/powdercrawl/skills/powdercrawl/SKILL.md) |
| Grafana data sources, dashboards, and alerts | `infra/grafana/` |
| Release verification, probes, and budget projection | `scripts/release/` |
| Expected behavior | `tests/` (unit tests in one directory per area, `tests/repository/` for documentation, dashboards and scripts, `tests/scenarios/` for end-to-end and browser tests) |
