---
name: powdercrawl
description: Look up Japanese station observations for snow, precipitation, temperature, wind, weather, humidity and sunshine. Compare regional snowfall and check upper-air temperature, height and wind from radiosondes.
---

# Powdercrawl

## Connect to Powdercrawl

If a Powdercrawl plugin or MCP connection is already available, use its tools directly.

To set up a new remote MCP connection, follow these steps.

1. If you are reading this skill on a Powdercrawl site, use `/mcp` on that site. If you are reading a copy from GitHub or a local file, use `https://powdercrawl.com/mcp`. The English connection guide is at `/en/docs/mcp` on the same host as the endpoint.
2. Add the endpoint to your MCP client. Select Streamable HTTP and set authentication to **None**. In ChatGPT Work on the web, open **Plugins**, select **Add**, then choose the option to add a custom MCP server. Select the connected plugin in a new chat.
3. To check the connection, call `search_stations` with the following arguments. Look for Hakuba, station ID `48141`, in the returned `stations` list.

   ```json
   {"query":"Hakuba","region":"nagano","lang":"en"}
   ```

## WebMCP

1. Open the Powdercrawl home page in the browser. Use the same origin as this guide when reading it on a Powdercrawl site, or `https://powdercrawl.com` for a GitHub or local copy. Open `/` for Japanese or `/en` for English.
2. Check whether the page offers `search_station_directory`. Use the station name, number, or place the user supplied. Ask what to search for only if they have not supplied a search term.
3. If the tool is available, call it with the search term (for example, `{"q":"Hakuba"}`) and use the matching station links in the returned Markdown. If the tool is unavailable, tell the user and submit the same search term using the station search form on the home page.

## Choose a tool

| What the user wants to know | How to look it up |
| --- | --- |
| Which station serves this area? | Call `search_stations` with a place name or station number. Use `region` to narrow the search. Check the station name and prefecture, then pass its `id` to the next tool. |
| How much snow is there at a ski resort or mountain? | Resolve the resort's or mountain's coordinates, then call `find_nearby_stations` with `{"latitude":…,"longitude":…,"element":"snow_depth"}`. Give each station's `elevation` and `distanceKm`. Never present a station reading as a summit or slope reading. When `search_stations` returns a `hint`, follow it. |
| How much precipitation fell? | Use `get_latest_observations` or `get_observation_history`. Choose a rolling period from `precipitationPeriods`, the total for `precipitationDate` from `precipitationToday`, or the completed daily total from `precipitationTotal`. Report precipitation in mm. For sites with both measurements, give snowfall in cm first. |
| What temperature and wind accompanied the snowfall? | Use `get_latest_observations` or hourly `get_observation_history`. Read `weather.observedAt` for temperature, wind direction and 10-minute mean wind speed. Cite the separate `dayExtremes.asOf`, JST reporting date and occurrence time for highs, lows, maximum wind and gusts. Use `station.sensorSites` for separately located instruments. |
| How cold was the air at 850 hPa across Japan? | Call `get_upper_air_observations` with `{"pressure_hpa":850,"lang":"en"}`. Compare stations at the same `referenceAt`. Check `latestScheduledAt` and report `receivedStations` out of `expectedStations`. For a particular sounding, pass `reference_at` as an ISO date and time at 09:00 or 21:00 JST with a time zone. |
| How have temperature and wind aloft changed over Sapporo? | Find the launch site's `wmoStationId` in `get_upper_air_observations`, then call `get_upper_air_history` with `{"wmo_station_id":"47412","days":3,"lang":"en"}`. Choose 1–7 days. Omit `pressure_hpa` for all three levels or select 850, 700 or 500. Use WMO station numbers only for these upper-air tools. |
| What were the humidity, sunshine, weather and visibility? | Use `get_latest_observations` or hourly `get_observation_history`. At `weather.observedAt`, report `weather.relativeHumidity` (%), `weather.sunshineDuration` (hours of sunshine in the preceding hour), `weather.presentWeather.label` and `weather.visibility` (m). A station omits elements it does not observe, and only JMA weather stations report weather and visibility. |
| Was rain observed after the snow? | At a weather station, call hourly `get_observation_history` with `from_jst` and `to_jst` for the period and compare `snowfall1h` and `weather.presentWeather` for the same hour. Without a weather code, the site's weather is unknown: precipitation or temperature alone does not show rain. For nearby evidence, call `find_nearby_stations` with coordinates and `weather_from_jst` (e.g. `"2026-12-07T21:00"`). Add `weather_to_jst` for a range including both hours. Report the matching station, distance and `weatherMatch.latest` time, and cite its `sourceUrl`; compare `reportedHours` with `weatherWindow.requestedHours` for gaps. Check its history for earlier reports. If there are no matches, a wider radius may help. |
| How deep is the snow? How much has fallen? | Call `get_latest_observations`. Use `observation.snowDepth` for snow on the ground. For snowfall over a given period, select the entry in `observation.snowfallPeriods` with the requested `hours`. |
| How has snow depth at Hakuba changed in three days? | Call `get_latest_observations` with `{"station_id":"48141","lang":"en"}`. In `snowDepthChanges`, select `hours: 72` (or `168` for seven days). Report the signed change in cm and both endpoint times, `start.observedAt` and `end.observedAt`. |
| How much snow fell each hour at Hakuba over the last three hours? | Call `get_observation_history` with `{"station_id":"48141","hours":3,"lang":"en"}`. Pair each `snowfall1h.value` with its own hour-ending time, `snowfall1h.observedAt`. For daily history, set `interval` to `"daily"` and specify `days`. |
| How much snow fell at Hakuba during a chosen period, such as overnight? | Call `get_snowfall_totals` with `{"station_ids":["48141"],"lang":"en"}`. Without `from_jst`, the period starts at the latest 21:00 JST before its end. Without `to_jst`, it ends at `latestPublishedAt`. For other hours, pass whole JST hours such as `"from_jst":"2026-12-17T16:00"`. The total excludes the start hour and includes the end hour, so 21:00–06:00 adds the nine readings ending at 22:00 through 06:00. Report `start`, `end`, `snowfall.value` in cm and `validCount` out of `expectedCount`. A `null` value means an hour was missing or failed the quality rule below: report the total as unavailable, never as 0 cm. For the hours behind a total, call `get_observation_history` with the same `from_jst` and `to_jst`: its rows' `snowfall1h` add up to the total. |
| Which three stations in Nagano Prefecture recorded the most snowfall in the past 24 hours? | Call `get_rankings` with `{"region":"nagano","period_hours":24,"limit":3,"lang":"en"}`. Use the common `observedAt` and each row's `rank`, `station`, and `reading`. Keep tied ranks. |
| Where did the most snow fall between 16:00 yesterday and 06:00 today? | Call `get_snowfall_totals` with `from_jst` and `to_jst` for those hours, plus `region` and `limit` (omit `region` for all of Japan). Report each row's `rank`, `station` and `snowfall.value` in cm, and keep tied ranks. Report `excluded` out of `total` as stations without a complete total. If `unpublishedHours` is not empty, say that those hours are not published yet. |
| Where did snow fall early this morning? | Call `get_snowfall_totals` with `from_jst` at 03:00 JST that morning, such as `"2026-12-18T03:00"`, and omit `to_jst` to end at `latestPublishedAt`. Report the rows as in the previous question. For the latest 3 or 6 hours instead, call `get_rankings` with `period_hours`. |

For surface observations, use `search_stations` for a place name or region and `find_nearby_stations` for coordinates. Both tools accept an `element` filter. Set it to `"snow_depth"` for snow depth, `"precipitation"` for precipitation, `"temperature"` for air temperature, or `"wind"` for wind direction and speed. For example, `search_stations({"region":"nagano","element":"wind"})` finds stations that measure wind in Nagano Prefecture.

For `region` in `search_stations`, `search_observations`, `get_rankings` and `get_snowfall_totals`, pass the slug or name of a region, prefecture or multi-prefecture area. For example, `get_rankings({"region":"北陸","period_hours":24,"limit":3})` ranks stations across Niigata, Toyama, Ishikawa and Fukui in one call. Use `hokuriku-3` for Toyama, Ishikawa and Fukui. Call `list_regions` for each area's slug and member prefectures. Cite the result's `url` for the requested area. Each station's `regionId` identifies its own region.

Use `search_observations` to filter by criteria such as elevation and snow depth. Use `compare_stations` to compare several stations at the same observation time. For the minimum, maximum, and mean snow depth and the number of valid observations at one station, use `get_statistics`.

## Report readings and cite sources

- Answer in the user's language. Set `lang` to `en` for English source pages or `ja` for Japanese ones. Use `nameEn` for English surface station names. Give the station, metric, period, observation time in Japan Standard Time (JST), and value with its unit. Cite the response's `url` and, when available, the reading's `sourceUrl` from the Japan Meteorological Agency (JMA).
- For upper-air reports, cite JMA via WIS 2.0 Core, the station's `name` and `url`, `referenceAt` and `pressureHpa`. Report `levelAt` when available. It can differ from the scheduled sounding time. Balloons drift from the launch site and each pressure level varies in height. Never describe a sounding as a summit or slope reading.
- Check each upper-air station's `status`. Distinguish reports pending receipt (`not_received`), unavailable reports and times before collection began (`before_start`). For received reports, distinguish an absent pressure level (`level_absent`) from individual null fields. Never fill a gap using another station or time. An IUKC bulletin is an intermediate report. IUSC covers the completed sounding. Either can be corrected.
- When `value` is `null`, use `state` to explain whether the reading is missing, no snow phenomenon was observed, or observations were suspended for the season. For a snow depth change with `zeroAssumedAt` set to `start` or `end`, label the change as an estimate and say which missing reading was assumed to be 0 cm. If `observedSpan` is present, also report the measured change and its actual start and end times.
- For hourly readings, report the observation date and time in JST with each metric. Read the latest values from `observation` and hourly history from each row in `observations`. Within either, use `observedAt` for snow depth and rolling totals and `snowfall1h.observedAt` for 1-hour snowfall.
- `weather.presentWeather.value` is the JMA weather code and `label` its name in the requested language. JMA's codes for unknown and missing weather arrive as a `null` value. Cite `weather.sourceUrl` for every reading in the `weather` block.
- JMA measures sunshine duration at observatories and special automated stations and publishes satellite-based estimates at other regional stations. Report a numeric 0 as 0 h and a `null` value as unavailable.
- Use the common `observedAt` for rankings, observation searches and comparisons. Give `start` and `end` for snowfall totals. For statistics, report `lastValidObservedAt` when a valid reading exists. Use each row’s `date` for daily history and the inclusive `seasonSnowfall.endDate` for season totals.
- Mark CSV readings with quality code 5 as *quasi-normal*. For 1-hour snowfall, air temperature, wind, relative humidity, sunshine duration, weather, and visibility, check each hourly reading’s AMeDAS quality flag (AQC). Mark each reading with AQC 1 as *quasi-normal*. A snowfall total needs a numeric reading with an AQC of 0 or 1 for every hour in the period. Mark a total whose `quasiNormalCount` is above 0 as *quasi-normal*.

## Read observations without MCP

Fetch the Markdown version from the same origin as the MCP endpoint. Append `.md` to the HTML path before the query string. Keep the language prefix, station or region, time window, and row limit. For Hakuba's three-hour history in English, use `/en/stations/48141/hourly.md?hours=3`; for 21:00–06:00 JST, use `?from_jst=2026-12-17T21:00&to_jst=2026-12-18T06:00`. For the top three stations in Nagano over 24 hours, use `/en/regions/nagano/rankings/snowfall/24h.md?limit=3`. For Nagano's totals since 21:00 JST, use `/en/observations/snowfall-totals.md?region=nagano`. Use `/en/upper-air.md` for the latest soundings and `/en/upper-air/47412.md` for Sapporo's upper-air history. Cite the matching HTML link at the top of the Markdown page and the sources for the readings you use.
