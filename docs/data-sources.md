# Data sources

This document covers facts about Japan Meteorological Agency (JMA) data that the code cannot tell you, along with the reasons behind Powdercrawl's data rules.

The rules themselves are defined in code and published on the [Metrics and quality](https://powdercrawl.com/en/methodology) page (`apps/worker/src/web/pages/guide.ts`). That page covers metric definitions, quality codes, observation times, ranking eligibility, snow depth changes, and hourly totals. Do not restate them here.

## Sources

Powdercrawl uses JMA observations from weather stations in Japan. A station can have separate sensor sites for different elements.

| Source | Used for | Reference |
| --- | --- | --- |
| Nationwide CSV, hourly (`snc`, `sndall`, `mxsnc`, `preall`, `mxtemsadext`, `mntemsadext`, `mxwsp`, `gust`) | Snow depth, rolling snowfall for 3–72 hours, daily maximum snow depth, precipitation, temperature, and wind | [CSV download specification](https://www.data.jma.go.jp/stats/data/mdrr/docs/csv_dl_readme.html) |
| Nationwide CSV, daily (`mxsncMMDD.csv`, `sndallMMDD.csv`) | Daily snow history: maximum snow depth and maximum 24-hour snowfall for each completed day | Same as above |
| Daily precipitation CSV | Precipitation total for a completed reporting day | [Column definitions](https://www.data.jma.go.jp/stats/data/mdrr/docs/csv_dl_format_predaily.html) |
| Season total CSV (`smsnd_smMMDD.csv`) | Season snowfall total and its accumulation period | [Column definitions](https://www.data.jma.go.jp/stats/data/mdrr/docs/csv_dl_format_smsnd.html) |
| AMeDAS map JSON (`/bosai/amedas/data/map/YYYYMMDDHH0000.json`) | Hourly temperature, wind direction and speed, relative humidity, sunshine duration in the preceding hour, weather, visibility, and 1-hour snowfall, each with its AQC flag | [AMeDAS](https://www.jma.go.jp/bosai/amedas/) |
| Station lists (regional stations and snow stations) | Station master: names, readings, location, coordinates, elevation | [AMeDAS station lists](https://www.jma.go.jp/jma/kishou/know/amedas/kaisetsu.html) |

JMA reports wind direction and speed as averages over the ten minutes ending at the observation time. The temperature and wind extrema in its hourly CSVs cover the JST reporting day through the file’s reference time. The value, occurrence time and wind direction have independent quality flags. See [AMeDAS observations](https://www.jma.go.jp/jma/kishou/know/amedas/kaisetsu.html) and [JMA’s wind CSV specification](https://www.data.jma.go.jp/stats/data/mdrr/docs/csv_dl_format_mxwsp.html).

JMA uses sunshine recorders at meteorological observatories and special automated weather stations. Since March 2, 2021, the other regional AMeDAS stations have reported sunshine duration estimated from satellite and other data. [JMA’s AMeDAS measurement methods](https://www.jma.go.jp/jma/kishou/know/amedas/kaisetsu.html)

Only weather stations, such as meteorological observatories, report weather and horizontal visibility in the map. The weather is from automatic observation and arrives as a numeric code. The map has no code table, so the [labels](../packages/snow-data/src/jma/weather-codes.ts) follow the inline table on the [AMeDAS page](https://www.jma.go.jp/bosai/amedas/), which also names code 30 unknown weather and code 31 missing.

Not collected: climatological normals, ratios to normal, all-time records, past seasons, forecasts, analyzed snow depth or snowfall, and pressure.

## Upstream behavior

These facts come from JMA, not from Powdercrawl's code, and explain several design choices.

- **Publication window.** JMA lists time-specified hourly CSV files for 24 hours, and the daily files for each day's 24:00 for 7 days. Files sometimes stay available longer, which is why the manual backfill tries a wider range. This window is why automatic backfill covers only the last 24 hours. Older observations can be downloaded per station from [Past weather data](https://www.data.jma.go.jp/risk/obsdl/).
- **Update timing.** JMA publishes each hour's snow observations after 50 minutes past the hour. It updates the daily files, including season totals, around 05:00, 13:00, 19:00, and 01:00 the following day (JST). See [JMA's CSV specification](https://www.data.jma.go.jp/stats/data/mdrr/docs/csv_dl_readme.html).
- **Midnight.** The file stamped `YYYYMMDD0000` contains the previous day's 24:00 observation.
- **Encoding.** CSV files are Shift_JIS with CRLF line endings.
- **AMeDAS JSON has no timestamp.** The hour comes only from the JST timestamp in the URL.
- **AMeDAS map retention.** Judging from the response headers, JMA's server deletes each map eight days after its last update, rounded up to 00:00 UTC. JMA does not guarantee this period. Maps are often rewritten a day or two after the hour, and deletion can lag, so some stay longer. This is why the AMeDAS backfill covers a shorter window than the CSV files.
- **Map rows vary by station.** A station's row lists only the elements it observes. A missing reading keeps its element, with a `null` value and its AQC flag.
- **Seasonal suspension.** JMA's download calendar hides the snow products from May to October. A 404 during that period is a seasonal suspension, not a failure, but files that do exist are still accepted.
- **"--" in snow depth** means no snow phenomenon at meteorological observatories, and at some stations also less than 1 cm. It is not a missing value and not 0 cm.
- **Season total CSV.** The start day is written without zero padding (`1`), and the hour and minute fields are empty.
- **Duplicate station rows.** In the general station list, a station can appear twice when its observation types are at different addresses (for example Kochi).

Fixtures in `tests/fixtures` reproduce these cases from real files. Their README files describe each excerpt.

## Why the data rules look the way they do

- **Use JMA's own aggregates.** Rolling 3–72-hour snowfall comes from JMA's `sndall` values rather than sums of hourly values. JMA quality-controls snowfall using temperature and humidity, and its aggregates carry their own quality codes.
- **Snowfall is not snow depth gain.** An increase in snow depth and JMA's snowfall are separate metrics, and a decrease in snow depth is not melt or settling. Powdercrawl never converts one into the other.
- **Daily maxima cannot be summed.** A day's maximum 24-hour snowfall can cover part of the previous day, so adding daily values does not give a multi-day total.
- **Missing is not zero.** Missing, no phenomenon, out of season, and not observed each keep their own state. A displayed 0 cm is always a reported zero. Any assumption, such as a missing endpoint in a snow depth change, is labeled as an estimate.
- **No mixed times.** Values from different observation times are never treated as simultaneous, and an incomplete total is never shown as complete.
- **No estimation of observations.** Retries and backfill only fetch data again. Values that never existed upstream stay missing.
- **The CSV files and AMeDAS JSON are independent.** They are fetched and published separately, so a delay in one does not hold back the other.
- **Recent data only.** Retention limits follow from the upstream publication window, the Cloudflare [plan allowances](../infra/cloudflare-plans.json), and the *recent data only* principle. The limits are constants in the query code that ingestion and the backfill share.
- **Be gentle with JMA.** Fetch only what is needed, on a fixed schedule.

## Terms of use

See [Data use and disclaimers](product.md#data-use-and-disclaimers).
