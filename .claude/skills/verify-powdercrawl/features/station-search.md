# Station search

A user finds a station by name, kana, romanized name, or place. The home page and the station directory have the same search box, and both show suggestions as the user types. Submitting the form, or using the page without JavaScript, opens the station directory with the query. An agent searches through MCP.

## Sub-features

- `search-suggest`: typing in either search box shows matching stations in a listbox (Pagefind, so no D1 reads).
- `search-keyboard`: the arrow keys and Enter open the highlighted suggestion.
- `search-submit`: submitting the form opens `/stations?q=<query>` with the matches listed.
- `search-empty`: a query that matches nothing shows the no-match message.
- `search-clear`: submitting the emptied box of a directory search lists every station again. The area and observation filters stay.
- `search-mcp`: `search_stations` returns the same station.

## How to get to it (user POV)

- Use the search box under the station finder heading on `/` or `/en`.
- Open the station directory (`場所を探す` then `観測所`, or `Places` then `Stations`, in the header) and use its search box.
- Call the `search_stations` tool from an MCP client.

## Driving it with pc.mjs

Preconditions:

- The baseline holds. Pagefind assets come from the launch build, so no ingest is needed for suggestions.

- **Suggest and open.** Type `白馬` and choose the first suggestion. Run `node $S browser / --fill '#station-query=白馬' --wait '#station-suggestions [role=option]' --press ArrowDown --press Enter --as search-hakuba`. The URL printed is `/stations/48141`, and the ARIA snapshot's level-1 heading starts with `白馬（長野県）`.
- **English.** Run `node $S browser /en --fill '#station-query=Hakuba' --wait '#station-suggestions [role=option]' --press ArrowDown --press Enter --as search-hakuba-en`. The URL is `/en/stations/48141`.
- **Directory box.** Run `node $S browser /stations --fill '#station-query=白馬' --wait '#station-suggestions [role=option]' --press ArrowDown --press Enter --as search-directory`. The URL is `/stations/48141`.
- **Directory query.** Run `node $S fetch '/en/stations.md?q=Hakuba'`. The status is 200 and the body has a row starting `| Hakuba | 48141 |`.
- **No match.** Run `node $S fetch '/en/stations.md?q=NoMatchingStation'`. The body contains `No stations match this query.`
- **MCP.** Run `node $S mcp search_stations '{"query":"白馬"}'`. The result includes station `48141`. Read the input schema from `node $S mcp`'s saved `mcp-list-tools.json` when a field name changes.

## Gotchas

- Suggestions wait for a short debounce. Use `--wait` on `#station-suggestions [role=option]`, not a sleep.
- `--fill` on `#station-query` replaces the text. Pressing Enter with no highlighted suggestion submits the form, which goes to the directory instead.
- The `q` query string keeps the directory out of the edge cache. Repeated runs read D1 each time and count against the read budget.
