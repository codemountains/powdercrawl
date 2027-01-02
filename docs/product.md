# Product

This document records what Powdercrawl is for, the principles behind its design, and what it deliberately does not do. Behavior lives in the code; see [Architecture](architecture.md#where-things-are-defined) for where each part is defined.

## Vision and mission

**Find your next powder day.**

Powdercrawl helps skiers and snowboarders in Japan decide where to ride next. A rider choosing a destination needs to know both where snow has fallen and what forecasters expect. Powdercrawl makes recent observations and external weather forecasts easy for AI clients to compare and cite separately.

We choose sources for their reliability, traceability and quality information. We distinguish data that may be redistributed from material approved only for display. The [current sources](data-sources.md) include surface measurements and balloon soundings from the Japan Meteorological Agency (JMA). We identify the observing agency separately from the network that distributes its reports. For forecasts, we identify the provider and the model behind each series.

**Concept:** the AI-native data source for powder hunters. Powdercrawl collects, normalizes, calculates, and serves data. AI clients such as ChatGPT interpret, analyze, and visualize it.

Showing snow data to people is not the main goal. Powdercrawl aims to be the accurate, fresh source an AI consults when someone asks where the powder is.

## Users and use cases

Skiers, snowboarders, and backcountry riders looking for fresh snow anywhere in Japan, usually through an AI client.

Typical questions:

- Where is it snowing right now? Where did the most snow fall in the past 24 or 72 hours?
- Which areas in Nagano Prefecture have the most fresh snow?
- How much snow fell at Hakuba in the last three hours, hour by hour?
- Compare snowfall at Hakuba and Myoko.
- Show snow depth over the past seven days.
- Which stations above 1,000 m have the most snowfall?
- How cold was the air at 850 hPa in the morning soundings from Sapporo and Akita?
- What do the models say about snowfall and wind at the coordinates and elevation I supply?
- Where should I go for powder tomorrow? Powdercrawl supplies observations and external forecasts. The AI forms the recommendation.

## Design principles

- **AI native.** AI clients are the primary consumers of the data.
- **Data first.** Accuracy and traceability come before features.
- **Freshness first.** The latest observations and forecast updates matter most. Keep the time a forecast describes separate from the time it was retrieved.
- **Data, not opinions.** No subjective ratings.
- **Preserve forecasts.** Calculate metrics from observations. Relay external forecasts without changing their values, units, times, missing data or meaning. Leave each model’s output separate.
- **AI as the interface.** AI clients interpret and analyze the data. Shared maps help riders and their AI clients explore patterns across places and times.
- **Minimal UI.** Most pages use text and tables. Maps show where snow cover extends between stations and how snowfall moves across terrain. Keep satellite detections, analyzed snowfall and model forecasts distinct. Prioritize snowy regions with many ski resorts in the opening view so riders can compare destinations at a glance. Keep nationwide coverage within easy reach.
- **Open access.** No sign-up or login.
- **Recent data only.** Keep weather observations in a rolling window.
- **Single source of truth.** HTML, Markdown, and MCP share one query layer and return the same numbers.
- **KISS and YAGNI.** Build only what is needed now. No abstractions for hypothetical data sources or features.

## Voice

The official name is **Powdercrawl**.

- Start from the joy of looking for snow. Headlines speak plainly to someone choosing where to ride next.
- Include the station name, reference time, unit, and source with every value. For forecasts, give the requested location, the location returned by the provider, the model, the time the forecast covers and the source. Distinguish the observing agency's measurements and aggregates from Powdercrawl's calculations.
- Keep wording consistent across formats so values are easy to compare. Name the period in each metric ("24-hour snowfall"), place the source next to the value, and identify missing readings.
- Keep sentences short and concrete.

## Delivery principles

**Web.** Every observation and weather forecast page works without JavaScript and has a Markdown twin, available by appending `.md` or sending `Accept: text/markdown`. Pages use semantic HTML tables, JSON-LD, `llms.txt`, `sitemap.xml`, and `robots.txt`. URLs are permanent. The site serves the latest data and recent history at fixed URLs and does not generate a page per date. Pages for arbitrary search conditions are not indexed. Markdown, JSON-LD, and `llms.txt` help, but nothing guarantees that a page will be cited.

**Crawling.** Powdercrawl welcomes AI crawlers on observation pages. [`robots.txt`](../apps/worker/src/web/discovery.ts) declares [Content Signals](https://contentsignals.org/) that permit search, AI input, and AI training, because reach in AI answers matters more than page views. It turns away SemrushBot, DataForSeoBot, MJ12bot and SERankingBacklinksBot, which crawl every page for SEO analysis and serve none of these uses. We exclude [forecast pages](../apps/worker/src/web/pages/forecast.ts) from automated crawling because fetching a new forecast for every location can exhaust the shared allowance that riders and their AI clients depend on.

**MCP.** The server needs no authentication and is read-only. AI clients can cite observations using their observation time or reporting date, quality information, source, and matching web page. Clients can render the data themselves. The satellite and weather tools offer maps in MCP Apps. Each provides the same selection and source information in text and structured data. The [JAN avalanche display](data-sources.md#avalanche-information) is an exception. Its required presentation and expiry make a dedicated view necessary. Markdown and clients without MCP Apps link to that view so that a saved answer cannot repeat an outdated rating. The [issue and expiry times](../apps/worker/src/mcp/avalanche.ts) help readers of a saved chat tell when to check again.

**Search and rankings.** Compare stations only at a common reference time. Rank by the metric value alone, give equal values the same rank, exclude missing, stale, and low-quality readings, and report how many stations were ranked and excluded. Use no weighting or scores. A recent-snowfall search can only show that snow fell, not that it is still falling.

## Responsibilities

| Party | Responsible for |
| --- | --- |
| Powdercrawl | Maintain ski resort locations and use [MountainSet JP](data-sources.md#mountain-locations) for mountain names and positions. Collect, validate, search and aggregate observations. Retrieve and cite external forecasts |
| AI client | Identify the rider's intended destination, compare observations with forecasts, interpret and visualize the data, and recommend where to ride |
| User | Choose where to ride, check local conditions, and judge safety |

## Service terms

The website, MCP server, and ChatGPT and Claude plugins are free. There is no registration, login, paid plan, advertising, personalization, favorites, or notifications. The service covers all of Japan, in Japanese and English. It stores no user information beyond what the [privacy policy](https://powdercrawl.com/en/privacy) describes. Rate limits prevent abuse and keep forecast requests within the shared provider allowance.

## Data use and disclaimers

The published [terms](https://powdercrawl.com/en/terms#reuse) say how the observations, external forecasts and Powdercrawl’s calculations may be reused and credited, and what Powdercrawl does not guarantee. Every page and tool response also follows these rules:

- Distinguish observed values from Powdercrawl's calculations.
- Keep model output separate from observed conditions. A grid cell can cover terrain far beyond the requested slope.
- Never present a station or balloon reading as a summit or upper-slope reading. Balloons drift, and the height of a pressure level varies.

## Out of scope

The following are deliberate non-goals:

- Filling gaps by interpolating observations or substituting readings from another station or time
- Long-term archives, past-season data, and year-over-year comparisons
- Creating, adjusting or blending forecasts, including calculating new snowfall totals from forecast values
- Powder scores, snow quality ratings, rideability ratings, and custom anomaly detection
- Charts and dashboards
- Powdercrawl's own LLM or chat
- A general-purpose REST API, SDKs, or a CLI
- Accounts, favorites, notifications, ads, and paid plans
- Designing for features that are not yet planned

Planned features are tracked in [GitHub Issues](https://github.com/codemountains/powdercrawl/issues).

## Metrics of success

Page views matter less than how often AI clients fetch, cite, and use the data.

| KPI | Meaning |
| --- | --- |
| Data freshness | How current the served observations are |
| Forecast fidelity | Agreement with the provider for each model, location, time and value, including gaps |
| Data completeness | Share of expected observations available |
| Data accuracy | Agreement with the source report for the same station, time and revision |
| AI citation rate | How often test AI answers cite Powdercrawl |
| AI search visibility | Presence in powder-related searches |
| MCP tool usage | Number of MCP tool calls |
| MCP success rate | Share of MCP calls that succeed |

## Licensing

- The source code, including page text and design, is licensed under the [Apache License 2.0](../LICENSE). Copyright notices are in [NOTICE](../NOTICE).
- The [ski resort data](../data/ski-resorts/LICENSE) and [mountain data adapted from MountainSet JP](../data/mountains/LICENSE) are available under CC BY 4.0. Third-party sources retain their own terms.
- The Powdercrawl name and logo are not licensed, except for use in attribution. This covers `apps/worker/public/powdercrawl-*`, `apps/worker/public/apple-touch-icon.png`, `apps/worker/public/favicon.ico`, the logos in [the ChatGPT plugin assets directory](../plugins/chatgpt/assets/), and the [Claude plugin icon](../plugins/powdercrawl/.claude-plugin/icon.png).
- Bundled third-party assets keep their own licenses:

| Asset | License |
| --- | --- |
| OpenAI, Claude, and Muse logos on the connect button | Owned by their respective rights holders. See [asset sources](../apps/worker/public/clients/LICENSE.txt). |
| GitHub Invertocat linking to the repository | Owned by GitHub. See [GitHub’s logo guidelines](https://brand.github.com/foundations/logo). |
| `cursor.svg` in `apps/worker/public/clients` (Lobe Icons) | MIT (`LICENSE.txt` in the same folder). The mark belongs to its owner. |
| MapLibre GL JS for both maps | [BSD-3-Clause](https://github.com/maplibre/maplibre-gl-js/blob/main/LICENSE.txt), bundled with its [static assets](../scripts/build/viirs-map.mjs) |
| Geist in `apps/worker/public/fonts` | SIL Open Font License 1.1 (`Geist-OFL.txt`) |
| `apps/worker/public/pagefind`, generated at build time | MIT (`LICENSE.txt` is added at build time) |
