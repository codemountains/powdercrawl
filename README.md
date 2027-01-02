<p align="center">
  <img src="apps/worker/public/powdercrawl-icon.svg" alt="" width="72" height="72">
</p>

<h1 align="center">Powdercrawl</h1>

<p align="center"><strong>Find your next powder day.</strong></p>

<p align="center">
  <a href="https://powdercrawl.com/en">Website</a> ·
  <a href="https://powdercrawl.com/en/docs/mcp">MCP guide</a> ·
  <a href="https://powdercrawl.com/en/methodology">Metrics and quality</a> ·
  <a href="docs/product.md">Docs</a> ·
  <a href="#contributing">Contributing</a>
</p>

<p align="center">
  <a href="https://github.com/codemountains/powdercrawl/actions/workflows/check.yml"><img src="https://github.com/codemountains/powdercrawl/actions/workflows/check.yml/badge.svg" alt="Check"></a>
  <a href="LICENSE"><img src="https://img.shields.io/badge/license-Apache--2.0-blue.svg" alt="License: Apache-2.0"></a>
</p>

Powdercrawl is an AI-native snow data service for Japan. Compare fresh snowfall, check station weather and follow the temperature and wind aloft from balloon observations. Look ahead with hourly forecasts and daily snowfall totals from [Open-Meteo](https://open-meteo.com/). The same data is available as HTML, Markdown, and through a read-only [MCP](https://modelcontextprotocol.io/) server.

Ask your AI assistant where the fresh snow is. Powdercrawl gives it numbers it can check and cite.

- **Traceable observations.** Readings come with sources and times. Powdercrawl distinguishes measurements, agency aggregates and its own calculations. Use the observation time for hourly readings, reporting dates for daily and seasonal values, and the sounding time and pressure level for upper-air comparisons.
- **One query, three formats.** HTML pages, Markdown pages, and MCP tools use the same definitions and numbers for observations and forecasts.
- **Backcountry avalanche information.** Japan Avalanche Network (JAN) danger ratings appear only [on the web](https://powdercrawl.com/en/avalanche) and in clients that support MCP Apps. Other MCP clients receive the issue and expiry times of a current bulletin and a direct link to the ratings. Markdown links to the web view.
- **Free and open.** No sign-up, no API key, no ads. Japanese and English.

## Use it

### Connect an AI client over MCP

| | |
| --- | --- |
| Endpoint | `https://powdercrawl.com/mcp` |
| Transport | Streamable HTTP |
| Authentication | None |

Add the endpoint as a custom MCP server in any client that supports remote MCP servers, such as ChatGPT, Claude, or Cursor. See the [connection guide](https://powdercrawl.com/en/docs/mcp) for details.

In Claude Code:

```sh
claude mcp add --transport http powdercrawl https://powdercrawl.com/mcp
```

In clients configured with an `mcpServers` JSON file, such as Cursor:

```json
{
  "mcpServers": {
    "powdercrawl": { "url": "https://powdercrawl.com/mcp" }
  }
}
```

If your agent can read URLs, you can also tell it:

```text
Read the guide below and follow its instructions.
https://powdercrawl.com/agent-onboarding/SKILL.md
```

### Tools

All tools are read-only. The [connection guide](https://powdercrawl.com/en/docs/mcp) lists their arguments and limits.

| Tool | What it returns |
| --- | --- |
| `search_stations` | Stations matching a name, reading, address, or station number |
| `list_regions` | Regions, prefectures, and areas accepted by the `region` argument |
| `find_nearby_stations` | Stations near a coordinate, sorted by distance |
| `show_weather_map` | An interactive timeline of JMA snowfall analyses and model forecasts with wind and temperatures aloft, plus the available times and a [map link](https://powdercrawl.com/en/forecast/map) |
| `show_snow_cover` | NASA VIIRS satellite snow cover across Japan, optionally with the observation date and snow detection at a point |
| `get_nearby_snow` | Snow depth and snowfall at nearby JMA stations for a mountain or ski resort, or matching places to choose from |
| `get_live_cameras` | Ski resort webcam links, survey dates and instructions for checking current frames and reading snow gauges |
| `get_latest_observations` | The latest snow, precipitation, temperature, wind, and weather at a station |
| `get_observation_history` | Hourly or daily history for one station |
| `get_upper_air_observations` | Temperature, humidity, and wind at 850, 700, and 500 hPa across Japan |
| `get_upper_air_history` | Up to seven days of radiosonde reports for one station |
| `get_statistics` | Minimum, maximum, and mean snow depth with data coverage |
| `search_observations` | Stations filtered by region, elevation, snow depth, and snowfall |
| `get_rankings` | Snowfall rankings over 3, 6, 12, 24, 48, or 72 hours, nationwide or by region |
| `get_snowfall_totals` | Snowfall added up between chosen JST hours, ranked or compared |
| `compare_stations` | Snow depth and snowfall for 2–10 stations at the same time |
| `get_weather_forecast` | Open-Meteo hourly forecasts and daily snowfall totals by model for a mountain, ski resort point or coordinates with optional elevation. Use `hourly` to select total and layered cloud cover or temperatures at 850, 700 and 500 hPa. |
| `compare_places` | Compare nearby station snow and model forecasts, including optional cloud cover and temperatures aloft, for 2–5 mountains or resort points such as the upper area and base of one resort |
| `show_avalanche_danger` | Matching regions or places, bulletin availability, a web link and, for clients without MCP Apps, the issue and expiry times of a current bulletin |
| `refresh_avalanche_danger` | **MCP App only.** Refreshes the view with current JAN ratings when available |

### Example questions

- Where can I find fresh powder snow in Japan?
- Which three stations in Nagano Prefecture recorded the most snowfall in the past 24 hours?
- How much snow fell in the past 24 hours at the stations closest to Mount Yotei (`羊蹄山`)?
- How much snow fell each hour at Hakuba over the last three hours?
- Compare snowfall at Hakuba and Myoko over the past 12 hours.
- How did the 850 hPa temperature change over Sapporo in the last three days?
- How much snow does each model forecast per hour tomorrow morning near 36.7° N, 137.83° E at 1,800 m? Do they agree?
- Where can I read the current avalanche bulletin for this mountain?

### Read the data without MCP

The [satellite map](https://powdercrawl.com/en/snow-cover) is also available in MCP Apps. For JSON, request `/api/snow-cover` for the available UTC dates. Optionally select a `date` (YYYY-MM-DD) and pass `latitude` and `longitude` together for a point. Check the pixel's observation date before citing a result. See [Metrics and quality](https://powdercrawl.com/en/methodology#snow-cover).

```sh
curl "https://powdercrawl.com/api/snow-cover?latitude=36.7&longitude=137.83&lang=en"
```

Every data page has a Markdown version. Append `.md` to the path:

```sh
curl https://powdercrawl.com/en/stations/48141.md                     # Hakuba, latest
curl "https://powdercrawl.com/en/stations/48141/hourly.md?hours=3"    # Hakuba, last 3 hours
curl "https://powdercrawl.com/en/regions/nagano/rankings/snowfall/24h.md?limit=3"
curl https://powdercrawl.com/en/upper-air.md                           # Latest soundings
curl https://powdercrawl.com/en/upper-air/47412.md                     # Sapporo soundings
curl "https://powdercrawl.com/en/forecast.md?latitude=36.7&longitude=137.83&elevation=1800&hourly=snowfall"
curl "https://powdercrawl.com/en/forecast.md?latitude=36.7&longitude=137.83&hourly=temperature_850hPa,temperature_700hPa,temperature_500hPa"
```

Omit `/en` for Japanese. An overview for AI crawlers is at [`/llms.txt`](https://powdercrawl.com/llms.txt).

## Data and limitations

- **Sources.** The [Japan Meteorological Agency](https://www.jma.go.jp/) (JMA) supplies surface data through nationwide CSV files and AMeDAS, and radiosonde observations through [WIS 2.0](https://community.wmo.int/site/knowledge-hub/programmes-and-initiatives/wmo-information-system-wis/wis2-overview) Core data. You can reuse the observations and Powdercrawl's calculations freely. The [terms](https://powdercrawl.com/en/terms#reuse) say how to credit them.
- **Forecasts.** Powdercrawl sends the requested coordinates and optional elevation to [Open-Meteo](https://open-meteo.com/) and relays each model’s values unchanged. Forecasts can differ from conditions on a slope. For reuse, credit Open-Meteo, link to [CC BY 4.0](https://creativecommons.org/licenses/by/4.0/) and disclose any changes.
- **Avalanche ratings.** JAN assesses regional backcountry conditions at the time of issue. Ratings are for viewing only and do not cover ski resort terrain or individual slopes. Follow the link beside the ratings to read the full JAN bulletin.
- **Collection and retention.** Hourly observation data is collected every hour, and missed hours are backfilled automatically. Hourly values are kept for 14 days and daily values for 30 days. Powdercrawl focuses on recent conditions and does not keep a long-term archive.
- **Scope.** Powdercrawl does not produce its own forecasts, score powder, or rate snow quality. Your AI client can interpret observations and forecasts. The final decision is yours.

> [!WARNING]
> Stations are often far below the summit or the upper slopes. Balloons drift, and pressure levels vary in height. Neither reading describes conditions on a specific slope. Powdercrawl does not assess avalanche risk, snow quality or slope safety, or report lift operations. Always check local conditions and avalanche forecasts before heading out.

See [Metrics and quality](https://powdercrawl.com/en/methodology) for how to interpret observation times and quality codes.

## Development

Powdercrawl runs on Cloudflare Workers with D1 and R2. The repository is an npm workspace:

| Path | Contents |
| --- | --- |
| [`apps/worker`](apps/worker) | Worker: scheduled ingestion, web pages, and the MCP server |
| [`apps/heartbeat`](apps/heartbeat) | Worker that reports successful hourly ingestion to the external monitor |
| [`packages/snow-data`](packages/snow-data) | Surface data parsers, BUFR decoder, station directories, and query logic |
| [`data`](data) | Mountain and ski resort catalogs, representative points, and source credits |
| [`migrations`](migrations) | D1 schema and the station master seed |
| [`plugins`](plugins) | ChatGPT and Claude plugins and their agent skills |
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

[Operations](docs/operations.md#tests) lists every check. The [Check workflow](.github/workflows/check.yml) defines the ones that run on every pull request.

### Documentation

The code is the source of truth. The documents cover only what the code cannot express.

| Document | Topic |
| --- | --- |
| [product.md](docs/product.md) | Goals, principles, non-goals, disclaimers, licensing |
| [architecture.md](docs/architecture.md) | Data flow, technology choices, where each behavior is defined in code |
| [data-sources.md](docs/data-sources.md) | Observation and forecast sources, distribution, upstream behavior and reasons behind the data rules |
| [operations.md](docs/operations.md) | Local development, recovery, backfill, deployment, WAF, monitoring, ChatGPT and Claude plugins, release measurements |

The public [Metrics and quality](https://powdercrawl.com/en/methodology) page explains metrics, quality codes, and reporting periods.

## Contributing

Bug reports, data accuracy reports, and pull requests are welcome. Read [CONTRIBUTING.md](CONTRIBUTING.md) for how to report a problem, propose a change, and open a pull request.

## Security

Report vulnerabilities privately, not in public issues. See the [security policy](SECURITY.md).

## License

The source code, including page text and design, is licensed under the [Apache License 2.0](LICENSE). See [NOTICE](NOTICE).

The [ski resort data](data/ski-resorts/LICENSE) and [mountain data adapted from MountainSet JP](data/mountains/LICENSE) are available under CC BY 4.0. Third-party sources retain their own terms.

The Powdercrawl name and logo are not covered by the license, except for use as attribution. Bundled third-party assets (fonts and client logos) keep their own licenses. See [Licensing](docs/product.md#licensing) for details.
