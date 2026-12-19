<p align="center">
  <img src="apps/worker/public/powdercrawl-icon.svg" alt="" width="72" height="72">
</p>

<h1 align="center">Powdercrawl</h1>

<p align="center"><strong>Find your next powder day.</strong></p>

<p align="center">
  <a href="https://powdercrawl.com/en">Website</a> ·
  <a href="https://powdercrawl.com/en/docs/mcp">MCP guide</a> ·
  <a href="https://powdercrawl.com/en/methodology">Metrics and quality</a> ·
  <a href="docs/product.md">Docs</a>
</p>

<p align="center">
  <a href="https://github.com/codemountains/powdercrawl/actions/workflows/check.yml"><img src="https://github.com/codemountains/powdercrawl/actions/workflows/check.yml/badge.svg" alt="Check"></a>
  <a href="LICENSE"><img src="https://img.shields.io/badge/license-Apache--2.0-blue.svg" alt="License: Apache-2.0"></a>
</p>

Powdercrawl is an AI-native snow data service for Japan. Compare fresh snowfall, check station weather and follow the temperature and wind aloft from balloon observations. The same data is available as HTML, Markdown, and through a read-only [MCP](https://modelcontextprotocol.io/) server.

Ask your AI assistant where the fresh snow is. Powdercrawl gives it numbers it can check and cite.

- **Traceable observations.** Readings come with sources and times. Powdercrawl distinguishes measurements, agency aggregates and its own calculations. Use the observation time for hourly readings, reporting dates for daily and seasonal values, and the sounding time and pressure level for upper-air comparisons.
- **One dataset, three formats.** HTML pages, Markdown pages, and MCP tools return the same definitions and the same numbers.
- **Free and open.** No sign-up, no API key, no ads. Japanese and English.

## Use it

### Connect an AI client over MCP

| | |
| --- | --- |
| Endpoint | `https://powdercrawl.com/mcp` |
| Transport | Streamable HTTP |
| Authentication | None |

Add the endpoint as a custom MCP server in any client that supports remote MCP servers, such as ChatGPT, Claude, or Cursor. See the [connection guide](https://powdercrawl.com/en/docs/mcp) for client-specific steps.

If your agent can read URLs, you can also tell it:

```text
Read the guide below and follow its instructions.
https://powdercrawl.com/agent-onboarding/SKILL.md
```

### Tools

All tools are read-only.

| Tool | What it returns |
| --- | --- |
| `search_stations` | Stations that match a place name, reading, romanized name, address, or station number, optionally filtered by observed element |
| `list_regions` | Regions, prefectures, and multi-prefecture areas accepted by the `region` argument, with their slugs, names, readings, and membership |
| `find_nearby_stations` | Stations within a radius of a coordinate, sorted by distance, optionally filtered by observed element or by weather reported during given hours |
| `get_latest_observations` | Snow depth, snowfall, precipitation, hourly temperature, wind, relative humidity, sunshine, weather, and visibility, the reporting day’s temperature and wind extremes, 3- and 7-day snow depth changes, and the season snowfall total, where observed |
| `get_observation_history` | Hourly (up to 14 days, counted back or between JST hours, optionally 1-hour snowfall only) or daily (up to 30 days) history for one station |
| `get_upper_air_observations` | Temperature, geopotential height and wind at 850, 700 and 500 hPa across Japan for one sounding time |
| `get_upper_air_history` | Up to seven days of twice-daily radiosonde reports for one WMO station |
| `get_statistics` | Minimum, maximum, and mean hourly snow depth with data coverage |
| `search_observations` | Stations filtered by region, elevation, snow depth, and snowfall |
| `get_rankings` | Snowfall rankings over 3, 6, 12, 24, 48, or 72 hours, nationwide or by region |
| `get_snowfall_totals` | Time-window snowfall: 1-hour snowfall added up between chosen JST hours, such as overnight, ranked nationwide or by region, or compared for up to 10 stations |
| `compare_stations` | Snow depth and snowfall for 2–10 stations at the same observation time |

### Example questions

- Where can I find fresh powder snow in Japan?
- Which three stations in Nagano Prefecture recorded the most snowfall in the past 24 hours?
- How much snow fell each hour at Hakuba over the last three hours?
- Compare snowfall at Hakuba and Myoko over the past 12 hours.
- How did the 850 hPa temperature change over Sapporo in the last three days?

### Read the data without MCP

Every data page has a Markdown version. Append `.md` to the path:

```sh
curl https://powdercrawl.com/en/stations/48141.md                     # Hakuba, latest
curl "https://powdercrawl.com/en/stations/48141/hourly.md?hours=3"    # Hakuba, last 3 hours
curl "https://powdercrawl.com/en/regions/nagano/rankings/snowfall/24h.md?limit=3"
curl https://powdercrawl.com/en/upper-air.md                           # Latest soundings
curl https://powdercrawl.com/en/upper-air/47412.md                     # Sapporo soundings
```

Omit `/en` for Japanese. An overview for AI crawlers is at [`/llms.txt`](https://powdercrawl.com/llms.txt).

## Data and limitations

- **Sources.** The [Japan Meteorological Agency](https://www.jma.go.jp/) (JMA) supplies surface data through nationwide CSV files and AMeDAS, and radiosonde observations through [WIS 2.0](https://community.wmo.int/site/knowledge-hub/programmes-and-initiatives/wmo-information-system-wis/wis2-overview) Core data. You can reuse the observations and Powdercrawl's calculations freely. Please credit JMA, mention the distribution network when applicable, and describe any processing.
- **Collection and retention.** Hourly data is collected every hour, and missed hours are backfilled automatically. Hourly values are kept for 14 days and daily values for 30 days. Powdercrawl focuses on recent conditions and does not keep a long-term archive.
- **Scope.** Powdercrawl does not forecast weather, score powder, or rate snow quality. It leaves interpretation to the AI client and the final decision to you.

> [!WARNING]
> Stations are often far below the summit or the upper slopes. Balloons drift, and pressure levels vary in height. Neither reading describes conditions on a specific slope. Powdercrawl says nothing about avalanche risk, snow quality, lift operations, or whether a slope is safe to ride. Always check local conditions and avalanche forecasts before heading out.

See [Metrics and quality](https://powdercrawl.com/en/methodology) for how to interpret observation times and quality codes.

## Development

Powdercrawl runs on Cloudflare Workers with D1 and R2. The repository is an npm workspace:

| Path | Contents |
| --- | --- |
| [`apps/worker`](apps/worker) | Worker: scheduled ingestion, web pages, and the MCP server |
| [`packages/snow-data`](packages/snow-data) | Surface data parsers, BUFR decoder, station directories, and query logic |
| [`migrations`](migrations) | D1 schema and the station master seed |
| [`plugins/chatgpt/powdercrawl`](plugins/chatgpt/powdercrawl) | ChatGPT plugin manifest and the agent skill |
| [`scripts`](scripts) | Build, backfill, station master update, packaging, pull request checks, and release measurement scripts |
| [`tests`](tests) | Unit, end-to-end, and browser tests with JMA fixtures |
| [`infra`](infra) | Terraform for the Cloudflare zone WAF and Grafana monitoring |
| [`docs`](docs) | Product principles, architecture, data sources, and operations |

### Run locally

Requires Node.js 24 or later and npm 11.19.1 or later. The [Nix development shell](docs/operations.md#nix-development-shell) provides both.

```sh
npm ci
npm run db:local   # apply D1 migrations locally
npm run dev        # http://localhost:8787
```

Open `http://localhost:8787` for Japanese, `/en` for English, and connect an MCP client to `http://localhost:8787/mcp`. Local runs use local D1 and R2; nothing touches the deployed environments. To ingest the latest hour of real JMA data into your local database, see [Operations](docs/operations.md#local-development).

### Test

```sh
npm run check         # type check
npm run lint          # format and lint check (npm run format to fix)
npm test              # unit and integration tests
npm run build         # Wrangler dry run (required before test:e2e)
npm run test:e2e      # end-to-end: cron, D1, R2, web, and MCP on a local Worker
npm run test:browser  # browser tests (requires Google Chrome)
```

CI runs all of these on every pull request.

### Documentation

The code is the source of truth. The documents cover only what the code cannot express.

| Document | Topic |
| --- | --- |
| [product.md](docs/product.md) | Goals, principles, non-goals, disclaimers, licensing |
| [architecture.md](docs/architecture.md) | Data flow, technology choices, where each behavior is defined in code |
| [data-sources.md](docs/data-sources.md) | Observation sources, distribution, upstream behavior and reasons behind the data rules |
| [operations.md](docs/operations.md) | Local development, recovery, backfill, deployment, WAF, monitoring, ChatGPT plugin, release measurements |

The public [Metrics and quality](https://powdercrawl.com/en/methodology) page explains metrics, quality codes, and reporting periods.

## Contributing

Bug reports, data accuracy reports, and pull requests are welcome. Please [open an issue](https://github.com/codemountains/powdercrawl/issues) first for larger changes. Powdercrawl intentionally stays small, so check the [out-of-scope list](docs/product.md#out-of-scope) before proposing a new feature.

When a change affects a goal, an upstream fact, or a manual procedure, update the matching document in `docs/` in the same pull request, and make sure `npm run lint`, `npm run check`, and `npm test` pass.

## License

The source code, including page text and design, is licensed under the [Apache License 2.0](LICENSE). See [NOTICE](NOTICE).

The Powdercrawl name and logo are not covered by the license, except for use as attribution. Bundled third-party assets (fonts and client logos) keep their own licenses. See [Licensing](docs/product.md#licensing) for details.
