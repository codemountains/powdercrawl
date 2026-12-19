# Rankings

Rankings list the stations with the most snowfall over a period, for the whole country or for one region. Ties share a rank.

## Sub-features

- `rankings-index`: `/rankings` with the default period.
- `rankings-period`: `/rankings/snowfall/<hours>h` for each period in `snowfallHours`.
- `rankings-region`: `/regions/<area>/rankings/snowfall/<hours>h`.
- `rankings-mcp`: `get_rankings` with the same ordering and values.

## How to get to it (user POV)

- Choose `ランキング` / `Rankings` in the header.
- On a region page, follow the link to the region's 24-hour snowfall ranking.
- Call `get_rankings` from an MCP client.

## Driving it with pc.mjs

Preconditions:

- The baseline holds, with ingest done. Rankings need snowfall rows. In a dry hour, every value can be 0, and the order is still compared.

- **Country, 24 hours.** Run `node $S fetch /en/rankings/snowfall/24h.md`. The status is 200 and there is a ranked table.
- **MCP parity.** Run `node $S mcp get_rankings '{}'`. The first rows' station ids, `rank`, and `reading.value` match the Markdown table's first rows.
- **Region.** Run `node $S fetch /en/regions/hokkaido/rankings/snowfall/24h.md`. Every station is in Hokkaido.
- **Browser.** Run `node $S browser /en/rankings --as rankings`. The ARIA snapshot has a region for the ranking table, and the page logs no errors.

## Gotchas

- Rankings are among the D1 reads that cost the most. Repeating them in a tight loop can get a 429 from the read budget.
- The default period of `get_rankings` is `defaultSnowfallHours` in `packages/snow-data/src/query/defaults.ts`. Check it there before you compare it with a URL.
