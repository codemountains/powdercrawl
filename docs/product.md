# Product

This document records what Powdercrawl is for, the principles behind its design, and what it deliberately does not do. Behavior lives in the code; see [Architecture](architecture.md#where-things-are-defined) for where each part is defined.

## Vision and mission

**Find your next powder day.**

Powdercrawl helps skiers and snowboarders in Japan decide where to ride next. It collects recent snow and weather observations from trusted observing agencies and makes them easy for AI clients to search, compare, analyze, and cite.

We choose sources for their reliability, traceable measurements, quality information and terms that allow redistribution. The [current sources](data-sources.md) include surface measurements and balloon soundings from the Japan Meteorological Agency (JMA). We identify the observing agency separately from the network that distributes its reports.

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
- Where should I go for powder tomorrow? (Powdercrawl supplies the observations; the AI forms the recommendation.)

## Design principles

- **AI native.** AI clients are the primary consumers of the data.
- **Data first.** Accuracy and traceability come before features.
- **Freshness first.** The latest observations matter most.
- **Data, not opinions.** No subjective ratings.
- **Calculate, not predict.** Calculate from observations; never forecast.
- **AI as the interface.** Interpretation, analysis, and visualization belong to the AI client.
- **Minimal UI.** Pages for people are text and tables, with no charts or dashboards.
- **Open access.** No sign-up or login.
- **Recent data only.** Keep a rolling window, not an archive.
- **Single source of truth.** HTML, Markdown, and MCP share one query layer and return the same numbers.
- **KISS and YAGNI.** Build only what is needed now. No abstractions for hypothetical data sources or features.

## Voice

The official name is **Powdercrawl**.

- Start from the joy of looking for snow. Headlines speak plainly to someone choosing where to ride next.
- Include the station name, reference time, unit, and source with every value. Distinguish the observing agency's measurements and aggregates from Powdercrawl's calculations.
- Keep wording consistent across formats so values are easy to compare. Name the period in each metric ("24-hour snowfall"), place the source next to the value, and identify missing readings.
- Keep sentences short and concrete.

## Delivery principles

**Web.** Every data page works without JavaScript and has a Markdown twin, available by appending `.md` or sending `Accept: text/markdown`. Pages use semantic HTML tables, JSON-LD, `llms.txt`, `sitemap.xml`, and `robots.txt`, and allow AI crawlers. `robots.txt` declares [Content Signals](https://contentsignals.org/) that permit search, AI input, and AI training, because reach in AI answers matters more than page views. URLs are permanent: the site serves the latest data and recent history at fixed URLs and does not generate a page per date. Pages for arbitrary search conditions are not indexed. Markdown, JSON-LD, and `llms.txt` help, but nothing guarantees that a page will be cited.

**MCP.** The server needs no authentication and is read-only. AI clients can cite observations using their observation time or reporting date, quality information, source, and matching web page. There is no powder-scoring tool and no custom rich UI; ChatGPT and other clients render text, tables, and charts themselves.

**Search and rankings.** Compare stations only at a common reference time. Rank by the metric value alone, give equal values the same rank, exclude missing, stale, and low-quality readings, and report how many stations were ranked and excluded. Use no weighting or scores. A recent-snowfall search can only show that snow fell, not that it is still falling.

## Responsibilities

| Party | Responsible for |
| --- | --- |
| Powdercrawl | Collect, normalize, validate, calculate, aggregate, search, compare, and serve data |
| AI client | Interpret, analyze, visualize, and recommend; combine with weather forecasts; resolve mountain or resort names to coordinates |
| User | Choose where to ride, check local conditions, and judge safety |

## Service terms

The website, MCP server, and ChatGPT plugin are free. There is no registration, login, paid plan, advertising, personalization, favorites, or notifications. The service covers all of Japan, in Japanese and English. It stores no user information beyond what the [privacy policy](https://powdercrawl.com/en/privacy) describes. Rate limits exist only to prevent abuse.

The published [terms](https://powdercrawl.com/en/terms) and [privacy policy](https://powdercrawl.com/en/privacy) are defined in `apps/worker/src/web/pages/terms.ts` and `privacy.ts`.

## Data use and disclaimers

- Reuse of content from the JMA website follows the [JMA website terms of use](https://www.jma.go.jp/jma/en/copyright.html). Numerical data such as observations is outside the scope of the [Public Data License v1.0](https://www.digital.go.jp/resources/open_data/public_data_license_v1.0) and is free to use.
- The [WMO Unified Data Policy](https://public.wmo.int/wmo-unified-data-policy) allows free use, reuse and sharing of Core data, including the JMA soundings distributed through WIS 2.0. Other data categories may have different terms.
- Powdercrawl's derived values, such as snow depth changes and rankings, are also free to use, including commercially.
- Credit the observing agency, identify the distribution network where applicable, and describe any processing.
- Distinguish observed values from Powdercrawl's calculations.
- Never present a station or balloon reading as a summit or upper-slope reading. Balloons drift, and the height of a pressure level varies.

Powdercrawl does not guarantee powder, snow quality, rideability, safety, avalanche risk, resort or lift operations, or that a station's readings match conditions on any slope.

## Out of scope

The following are deliberate non-goals:

- Filling gaps by interpolating observations or substituting readings from another station or time
- Long-term archives, past-season data, and year-over-year comparisons
- Weather forecasts or Powdercrawl's own predictions
- Powder scores, snow quality ratings, rideability ratings, and custom anomaly detection
- Mountain or ski resort master data
- Interactive maps, charts, and dashboards
- Powdercrawl's own LLM or chat
- A public REST API for developers, SDKs, or a CLI
- Accounts, favorites, notifications, ads, and paid plans
- Designing for features that are not yet planned

Planned features are tracked in [GitHub Issues](https://github.com/codemountains/powdercrawl/issues).

## Metrics of success

Page views matter less than how often AI clients fetch, cite, and use the data.

| KPI | Meaning |
| --- | --- |
| Data freshness | How current the served observations are |
| Data completeness | Share of expected observations available |
| Data accuracy | Agreement with the source report for the same station, time and revision |
| AI citation rate | How often test AI answers cite Powdercrawl |
| AI search visibility | Presence in powder-related searches |
| MCP tool usage | Number of MCP tool calls |
| MCP success rate | Share of MCP calls that succeed |

## Licensing

- The source code, including page text and design, is licensed under the [Apache License 2.0](../LICENSE). Copyright notices are in [NOTICE](../NOTICE).
- The Powdercrawl name and logo are not licensed, except for use in attribution. This covers `apps/worker/public/powdercrawl-icon.svg`, `apps/worker/public/powdercrawl-icon.png`, and the logos in [the plugin assets directory](../plugins/chatgpt/powdercrawl/assets/).
- Bundled third-party assets keep their own licenses:

| Asset | License |
| --- | --- |
| OpenAI, Claude, and Muse logos on the connect button | Owned by their respective rights holders. See [asset sources](../apps/worker/public/clients/LICENSE.txt). |
| GitHub Invertocat linking to the repository | Owned by GitHub. See [GitHub’s logo guidelines](https://brand.github.com/foundations/logo). |
| `cursor.svg` in `apps/worker/public/clients` (Lobe Icons) | MIT (`LICENSE.txt` in the same folder). The mark belongs to its owner. |
| Geist in `apps/worker/public/fonts` | SIL Open Font License 1.1 (`Geist-OFL.txt`) |
| `apps/worker/public/pagefind`, generated at build time | MIT (`LICENSE.txt` is added at build time) |
