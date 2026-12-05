# Architecture

Powdercrawl is a single Cloudflare Worker that collects JMA data on a schedule and serves it as HTML, Markdown, and MCP. This document explains how the pieces fit and why they were chosen. For details, read the code that each section points to.

## Data flow

```mermaid
flowchart LR
  JMA[JMA CSV files and AMeDAS JSON] -->|Cron| Ingest[apps/worker/src/ingest]
  Ingest -->|original files| R2[(R2: raw, 14-day lifecycle)]
  Ingest -->|normalized rows| D1[(D1)]
  D1 --> Query[packages/snow-data/src/query]
  Query --> Web[Web: HTML and Markdown]
  Query --> MCP["MCP: /mcp"]
```

1. **Collect.** Cron triggers in `wrangler.jsonc` call `scheduled()` in `apps/worker/src/index.ts`, which dispatches to the jobs in `apps/worker/src/ingest/`. Each job stores the original file in R2, validates it, and publishes the normalized rows to D1 in one batch.
2. **Recover.** One observation hour (or one day for daily data) is the unit of work. Failed hours are recorded and retried. Later runs fill gaps within the upstream publication window, oldest first, and reuse raw files already in R2.
3. **Serve.** `fetch()` applies the per-IP rate limit and routes `/mcp` to the MCP server and everything else to the Hono web app. Both call the same query functions, so every format returns the same numbers.

## Technology choices

| Choice | Reason |
| --- | --- |
| Cloudflare Workers, D1, R2 (Free plan) | One deployable unit for collection and serving, at no cost for the expected load. The release decision depends on measuring that load; see [Operations](operations.md#release-measurements). |
| TypeScript everywhere | Parsing, calculation, and serving share one implementation in `packages/snow-data`. |
| Raw files in R2, normalized rows in D1 | Lets an interrupted job resume or a correction be reprocessed without fetching from JMA again. |
| Stateless Streamable HTTP MCP (`createMcpHandler` and the MCP TypeScript SDK) | No session state to store, so any client can connect without authentication. |
| No browser `Origin` check on `/mcp` | The data is public and read-only, with no cookies or credentials, so browser-based clients on any origin may connect. The per-IP rate limit still applies. |
| Hono for HTML and Markdown | Lightweight routing with content negotiation. |
| Pagefind for station suggestions | The index is built at deploy time from the station master in the migrations and served as static assets. Search needs no D1 reads. |

## Where things are defined

The code is the source of truth. Look here, not in prose:

| Topic | Source of truth |
| --- | --- |
| Cron schedule, bindings, environments | `wrangler.jsonc` |
| Public traffic limits before the Worker | [Zone WAF rules](../infra/cloudflare/waf.tf) |
| Collection, retries, backfill, retention | `apps/worker/src/ingest/` (`jobs.ts`, `hourly-snowfall.ts`, `daily.ts`, `season.ts`) |
| JMA file URLs and parsers | `packages/snow-data/src/jma/` |
| JMA daily and season release times | `packages/snow-data/src/jma/release-slots.ts` |
| Station master, regions, romanization | `packages/snow-data/src/stations/`, `migrations/`, [station master update workflow](../.github/workflows/propose-station-master-update.yml) |
| Quality, observation times, rankings, search, statistics | `packages/snow-data/src/query/` |
| D1 schema | `migrations/` |
| MCP tools: names, inputs, outputs, descriptions | `apps/worker/src/mcp/mcp.ts` |
| Web URLs, HTML, Markdown, JSON-LD, caching | `apps/worker/src/web/` |
| `llms.txt`, `robots.txt`, `sitemap.xml` | `apps/worker/src/web/discovery.ts` |
| Public guides, Metrics and quality page, terms, privacy | `apps/worker/src/web/guide.ts`, `terms.ts`, `privacy.ts` |
| Agent onboarding skill (`/agent-onboarding/SKILL.md`) | `plugins/powdercrawl/skills/powdercrawl/SKILL.md` (copied at build time) |
| ChatGPT plugin listing and review test cases | `plugins/powdercrawl/plugin.json` |
| Expected behavior | `tests/` (unit tests, `tests/scenarios/` for end-to-end and browser tests) |

## Repository layout

| Path | Contents |
| --- | --- |
| `apps/worker/` | The Worker: ingestion, web, and MCP |
| `packages/snow-data/` | JMA parsing, source URLs, station master, and D1 queries, shared by the Worker, the seed script, and the replay test |
| `migrations/` | D1 schema and station master seed |
| `plugins/powdercrawl/` | ChatGPT plugin and agent skill |
| `scripts/` | Asset and search index builds, backfill, plugin packaging, release measurements |
| `tests/` | Tests, JMA fixtures, and helpers that start a local Worker |
