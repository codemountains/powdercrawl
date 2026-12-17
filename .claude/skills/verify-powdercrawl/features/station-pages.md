# Station pages

Each station has four views: latest, hourly, daily, and statistics. Each view exists as HTML in Japanese and English and as Markdown at the same path plus `.md`. MCP returns the same numbers.

## Sub-features

- `station-latest`: snow depth, 1/24-hour snowfall, snowfall and precipitation by period, temperature, wind, observation and publication times, and sources.
- `station-hourly`: hourly history with `?hours=`.
- `station-daily`: daily history with `?days=`.
- `station-statistics`: statistics over `?hours=`.
- `station-markdown`: the `.md` twin, with `link` headers for canonical and alternate.
- `station-parity`: the same values in HTML, Markdown, and MCP (`get_latest_observations`, `get_observation_history`, `get_statistics`).

## How to get to it (user POV)

- Open a station from search, a ranking, or a region page, then use the `最新 / 1時間ごと / 日ごと / 期間統計` tabs (`Latest / Hourly / Daily / Statistics`).
- Follow the Markdown link at the bottom of the page.
- Call the station tools from an MCP client.

## Driving it with pc.mjs

Preconditions:

- The baseline holds, with ingest done. Hakuba `48141` is a snow-depth station that also reports precipitation, temperature, and wind.

- **Latest HTML.** Run `node $S browser /en/stations/48141 --as hakuba-latest`. The ARIA snapshot has the heading `Snow depth and snowfall`, and the screenshot shows the values and their times.
- **Latest Markdown.** Run `node $S fetch /en/stations/48141.md`. The status is 200, `content-type` is `text/markdown`, and the body has `- Snow depth: <n> cm` and the reference time.
- **MCP parity.** Run `node $S mcp get_latest_observations '{"station_id":"48141"}'`. `observation.snowDepth.value`, `snowfall24h.value`, and `observedAt` equal the Markdown values.
- **Hourly.** Run `node $S fetch '/en/stations/48141/hourly.md?hours=6'`. The table lists the ingested hour.
- **Daily and statistics.** Run `node $S fetch /en/stations/48141/daily.md` and `node $S fetch '/en/stations/48141/statistics.md?hours=24'`. Both return 200.
- **Non-canonical query.** Run `node $S fetch '/en/stations/48141/hourly?hours=06'`. A 308 redirects to the canonical spelling (`?hours=6`).

## Gotchas

- With a single ingested hour, the daily view and the season totals can say the data has not been collected yet. That is correct for the data, not a regression. Seed more hours with the cron URL if the change needs them.
- Some readings read `欠測` (missing) because a single AMeDAS hour leaves gaps. Compare the same field across surfaces, not against an expectation.
- The `x-powdercrawl-cache: miss` header is normal locally on a first request.
