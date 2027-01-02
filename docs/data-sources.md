# Data sources

This document describes observations from the Japan Meteorological Agency (JMA), geographic data from the Geospatial Information Authority of Japan (GSI), forecasts from Open-Meteo, and the reasons behind the data rules.

The rules themselves are defined in code and published on the [Metrics and quality](https://powdercrawl.com/en/methodology) page (`apps/worker/src/web/pages/guide.ts`). That page covers metric definitions, quality codes, observation times, ranking eligibility, snow depth changes, and hourly totals. Do not restate them here.

## Sources

JMA publishes surface observations on its website and distributes reports from balloon launches through the World Meteorological Organization (WMO) Information System 2.0 (WIS 2.0). A surface station can have separate sensor sites for different elements.

| Source | Used for | Reference |
| --- | --- | --- |
| Nationwide CSV, hourly (`snc`, `sndall`, `mxsnc`, `preall`, `mxtemsadext`, `mntemsadext`, `mxwsp`, `gust`) | Snow depth, rolling snowfall for 3–72 hours, daily maximum snow depth, precipitation, temperature, and wind | [CSV download specification](https://www.data.jma.go.jp/stats/data/mdrr/docs/csv_dl_readme.html) |
| Nationwide CSV, daily (`mxsncMMDD.csv`, `sndallMMDD.csv`) | Daily snow history: maximum snow depth and maximum 24-hour snowfall for each completed day | Same as above |
| Daily precipitation CSV | Precipitation total for a completed reporting day | [Column definitions](https://www.data.jma.go.jp/stats/data/mdrr/docs/csv_dl_format_predaily.html) |
| Season total CSV (`smsnd_smMMDD.csv`) | Season snowfall total and its accumulation period | [Column definitions](https://www.data.jma.go.jp/stats/data/mdrr/docs/csv_dl_format_smsnd.html) |
| AMeDAS map JSON (`/bosai/amedas/data/map/YYYYMMDDHH0000.json`) | Hourly temperature, wind direction and speed, relative humidity, sunshine duration in the preceding hour, weather, visibility, and 1-hour snowfall, each with its AQC flag | [AMeDAS](https://www.jma.go.jp/bosai/amedas/) |
| Station lists (regional stations and snow stations) | Station master: names, readings, location, coordinates, elevation | [AMeDAS station lists](https://www.jma.go.jp/jma/kishou/know/amedas/kaisetsu.html) |
| High-resolution land radiosonde bulletins in BUFR, distributed as WIS 2.0 Core data | Temperature, dew point, geopotential height and wind at standard pressure levels | [JMA radiosondes](https://www.jma.go.jp/jma/kishou/know/upper/kaisetsu.html), [bulletin specification](https://www.data.jma.go.jp/suishin/catalogue/format/FcdIctJikkyo102_format.pdf) |

AMeDAS reports wind direction and speed as averages over the ten minutes ending at the observation time. The temperature and wind extrema in JMA's hourly CSVs cover the JST reporting day through the file’s reference time. The value, occurrence time and wind direction have independent quality flags. See [AMeDAS observations](https://www.jma.go.jp/jma/kishou/know/amedas/kaisetsu.html) and [JMA’s wind CSV specification](https://www.data.jma.go.jp/stats/data/mdrr/docs/csv_dl_format_mxwsp.html).

JMA uses sunshine recorders at meteorological observatories and special automated weather stations. Since March 2, 2021, the other regional AMeDAS stations have reported sunshine duration estimated from satellite and other data. [JMA’s AMeDAS measurement methods](https://www.jma.go.jp/jma/kishou/know/amedas/kaisetsu.html)

Only weather stations, such as meteorological observatories, report weather and horizontal visibility in the map. The weather is from automatic observation and arrives as a numeric code. The map has no code table, so the [labels](../packages/snow-data/src/jma/weather-codes.ts) follow the inline table on the [AMeDAS page](https://www.jma.go.jp/bosai/amedas/), which also names code 30 unknown weather and code 31 missing.

Beyond its [non-goals](product.md#out-of-scope), Powdercrawl omits JMA's climatological normals, ratios to normal, all-time records, analyzed snow depth, and surface pressure.

## Weather map

JMA publishes [hourly analyzed snowfall](https://www.jma.go.jp/jma/kishou/know/kurashi/snow.html) on a roughly 5 km grid. The [map tiles](https://www.jma.go.jp/bosai/snow/) encode classes of snowfall in centimetres. The same [time list](https://www.jma.go.jp/bosai/jmatile/data/snow/targetTimes.json) also includes short-range forecasts. Analysis entries have matching base and valid times. [JMA’s terms](https://www.jma.go.jp/jma/kishou/info/coment.html) call for source attribution and identification of edits. [GSI’s terrain tiles](https://maps.gsi.go.jp/development/ichiran.html#hillshademap) are subject to the [GSI tile usage conditions](https://maps.gsi.go.jp/help/use.html).

The [Open-Meteo database on AWS](https://registry.opendata.aws/open-meteo/) is available under CC BY 4.0. Its [spatial files](https://github.com/open-meteo/open-data#updates-to-real-time-weather-forecasts) keep each run’s native time steps. An accumulation covers the interval ending at the valid time. The initial step has no preceding interval. Snowfall water equivalent measures the water content of snow in millimetres. The [MSM surface inventory](https://openmeteo.s3.amazonaws.com/data_spatial/jma_msm/latest.json) supplies total precipitation without a separate snowfall field. The [MSM initial state](https://www.jma.go.jp/jma/kishou/books/nwpkaisetu/latest/1_7_5.pdf) combines analysis and model information.

## Satellite snow cover

Riggs, G. A. and D. K. Hall (2021). [VIIRS/JPSS1 CGF Snow Cover Daily L3 Global 375m SIN Grid, Version 2](https://doi.org/10.5067/2YJ7GZPW2NNB). Japan subset, NOAA-20 (VJ110A1F). NASA National Snow and Ice Data Center Distributed Active Archive Center. Each response identifies the product date and retrieval time.

The [Earthdata collection record](https://cmr.earthdata.nasa.gov/search/collections.umm_json?short_name=VJ110A1F) allows reuse with attribution under the [NSIDC citation policy](https://nsidc.org/about/data-use-and-copyright). See the [product guide](https://nsidc.org/sites/default/files/documents/user-guide/multi_vnp10a1f-v002-userguide.pdf) for the sinusoidal grid, cloud gap filling and flags. The [public guide](https://powdercrawl.com/en/methodology#snow-cover) explains the dates and limitations of each pixel.

## Mountain locations

Powdercrawl uses a [pinned release](../data/mountains/source-versions.json) of [MountainSet JP](https://github.com/codemountains/mountainset-jp/releases). Each release's `metadata.json` lists the source editions and evidence for additional names. See the [mountain data license and credits](../data/mountains/LICENSE).

MountainSet JP uses GSI's [major mountain list](https://www.gsi.go.jp/kihonjohochousa/kihonjohochousa41139.html) for summit positions, elevations and prefectures. A mountain can have several listed peaks. GSI's [natural name tiles](https://github.com/gsi-cyberjapan/experimental_pni) also locate mountains by representative points. A point may describe a whole massif or lie away from the highest ground. Different locations can share a name. Coverage depends on the surveyed tiles.

For representative points, the prefecture comes from the Ministry of Land, Infrastructure, Transport and Tourism's [administrative areas](https://nlftp.mlit.go.jp/ksj/gml/datalist/KsjTmplt-N03-2026.html). Boundaries can be unsettled, and a point can miss other prefectures spanned by a mountain. The [DEM10B tiles](https://maps.gsi.go.jp/development/hyokochi.html) give an estimate of the ground height at that point. Neither a mountain location nor its elevation establishes that snow was measured there.

GSI's [mountain directory](https://maps.gsi.go.jp/3d/mountain/mountain.html), map labels and [Wikidata](https://www.wikidata.org/wiki/Wikidata:Licensing) supplement the names and mountain ranges. Matching names and positions can miss or misidentify a feature.

## Ski resort locations

The [facility and lift sources](../data/ski-resorts/sources.csv) include operators, local governments and tourism associations. Powdercrawl used the Ministry of Land, Infrastructure, Transport and Tourism's [2024 administrative areas](https://nlftp.mlit.go.jp/ksj/gml/datalist/KsjTmplt-N03-2024.html) to check municipal boundaries and codes and identify [municipality names](../data/ski-resorts/municipalities.json). A resort's lifts can cross those boundaries.

Powdercrawl processes GSI's experimental [Optimized Vector Tiles](https://github.com/gsi-cyberjapan/optimal_bvmap) (PMTiles) to find candidate ropeways nationwide at zoom 13 and [trace their routes and endpoints](../scripts/ski-resorts/extract.ts) around each resort at zoom 16. A mapped endpoint only approximates a lift station. GSI warns that the map can lag behind changes on the ground.

When the vector map omits a lift, Powdercrawl compares the operator's trail map with [GSI aerial photographs](https://maps.gsi.go.jp/development/ichiran.html#seamlessphoto) to locate the terminal. GSI derives its [DEM10B elevation tiles](https://maps.gsi.go.jp/development/hyokochi.html) from a terrain model with roughly 10 m grid spacing. Powdercrawl samples the tiles to estimate ground elevation at each endpoint. Elevations published by resort operators may refer to different locations or structures.

The [GSI terms](https://www.gsi.go.jp/kikakuchousei/kikakuchousei40182.html) require source credit and disclosure of edits. Japan's [Public Data License 1.0](https://www.digital.go.jp/resources/open_data/public_data_license_v1.0) allows reuse under CC BY 4.0. See the [ski resort data license and credits](../data/ski-resorts/LICENSE).

## Avalanche information

The [Japan Avalanche Network (JAN) publication rules](https://nadare.jp/snow/avalanche_information.html#api) cover the free display of regional backcountry danger ratings. JAN assesses conditions at the time of publication. Its ratings do not describe ski runs or predict future avalanches. JAN requires advance approval of the presentation and locations and prohibits redistribution. See the [display procedure](operations.md#jan-avalanche-display).

## External forecasts

The [Open-Meteo Forecast API](https://open-meteo.com/en/docs) provides weather model output for coordinates. The returned coordinates describe the forecast grid and may differ from the request. Open-Meteo selects grid cells, applies statistical downscaling for elevation and can interpolate model time steps to hourly values. A model may lack a variable or cover only part of the requested period.

[Model updates](https://open-meteo.com/en/docs/model-updates) distinguish initialization, processing and availability. One time series can span multiple model runs. An API retrieval time cannot establish which run produced an individual value.

[Open-Meteo’s licence](https://open-meteo.com/en/licence) requires a link alongside the data, credit, a link to [CC BY 4.0](https://creativecommons.org/licenses/by/4.0/) and disclosure of changes. The [API terms](https://open-meteo.com/en/terms) restrict the free endpoint to non-commercial use. The [call budget](https://open-meteo.com/en/pricing) depends on locations, models, variables and duration.

## Upstream behavior

### Radiosondes

JMA schedules routine soundings for 00 and 12 UTC. The balloon can launch before or after the nominal time, drift horizontally and reach each pressure level at a different time. JMA sends an intermediate report (`IUKC`) when the balloon reaches 100 hPa and a full profile (`IUSC`) at the end of the sounding. Both can be revised. The [JMA specification](https://www.data.jma.go.jp/suishin/catalogue/format/FcdIctJikkyo102_format.pdf) distinguishes high-resolution land reports from other bulletins with similar headers.

In sequence 3 03 054 on page 18 of the [JMA BUFR specification](https://www.data.jma.go.jp/suishin/catalogue/format/FcdIctJikkyo102_format.pdf#page=18), air temperature (0 12 101) is followed by dew point (0 12 103), a 16-bit field in kelvin with scale 2. The [JMA sounding tables](https://www.data.jma.go.jp/stats/data/mdrr/man/data_u.html) list humidity separately.

The same pressure can occur at a standard level and at an ordinary sampling point. The BUFR vertical significance flags distinguish them. See the [sample reports](../tests/fixtures/jma/upper-air/README.md) and [decoder](../packages/snow-data/src/jma/upper-air.ts).

The [Japanese](https://registry.opendata.aws/wis2-global-cache-jma/) and [UK–US](https://registry.opendata.aws/wis2-global-cache/) Global Caches can hold copies of the same bulletin. Each object's modification time belongs to that cache. It cannot establish the first publication time or the order of corrections. [WMO Manual §4.5.4](https://wmo-im.github.io/wis2-manual/manual/wis2-manual-APPROVED.html) requires at least 24 hours of storage. Links to individual files can expire.

The full profile holds all data from the surface to the end of the sounding, so it includes the levels of the intermediate report. See pages 2 and 3 of the [JMA specification](https://www.data.jma.go.jp/suishin/catalogue/format/FcdIctJikkyo102_format.pdf#page=2). Under the [WMO Manual on the Global Telecommunication System (GTS)](https://library.wmo.int/idurl/4/35800), each abbreviated heading, such as `IUSC68 RJTD 160000`, can be used only once. A later bulletin with the same heading adds a BBB indicator: `RRx` for an additional issue, `CCx` for a correction, or `AAx` for an amendment. Each form has its own sequence of `x`, starting at `A` (Part II, paragraph 2.3.2.2, and Attachment II-12). The intermediate and full reports have different headings, so their indicators have no common sequence. The GTS should relay bulletins with a BBB indicator even when they arrive out of sequence (Attachment II-12, paragraph 3).

When one observation has two releases, JMA's bulletins reuse the heading and the BUFR update sequence, and the second release has no BBB indicator. The release number (0 01 083) tells the releases apart. [Note 12 of BUFR Table B, class 01](https://github.com/wmo-im/BUFR4/blob/v47/notes/BUFRCREX_TableB_notes.csv?plain=1#L46) defines it for sequential releases in one reporting period. The same note defines the ascension number (0 01 082) as a count of reporting periods within a year or a locally defined period. JMA instead gives each release its own ascension number and radiosonde serial number (0 01 081), so both numbers identify a flight. Neither number orders flights. The ascension number counts only within a year or a local period, and the second Shionomisaki release has the lower serial number. See the [sample reports](../tests/fixtures/jma/upper-air/README.md) and their [decoded identities](../tests/upper-air/bufr.test.ts).

The [upper-air publisher](../apps/worker/src/ingest/upper-air/publish.ts) defines how Powdercrawl chooses which report to publish.

### Surface observations

- **Publication window.** JMA lists time-specified hourly CSV files for 24 hours, and the daily files for each day's 24:00 for 7 days. Files sometimes stay available longer, which is why the manual backfill tries a wider range. This window is why automatic backfill covers only the last 24 hours. JMA answers 404 or 410 for a file that it has not published or has already removed. Older observations can be downloaded per station from [Past weather data](https://www.data.jma.go.jp/risk/obsdl/).
- **Update timing.** JMA publishes each hour's snow observations after 50 minutes past the hour. It updates the daily files, including season totals, around 05:00, 13:00, 19:00, and 01:00 the following day (JST). See [JMA's CSV specification](https://www.data.jma.go.jp/stats/data/mdrr/docs/csv_dl_readme.html).
- **Midnight.** The file stamped `YYYYMMDD0000` contains the previous day's 24:00 observation.
- **Encoding.** CSV files are Shift_JIS with CRLF line endings.
- **AMeDAS JSON has no timestamp.** The hour comes only from the JST timestamp in the URL.
- **AMeDAS map retention.** Judging from the response headers, JMA's server deletes each map eight days after its last update, rounded up to 00:00 UTC. JMA does not guarantee this period. Maps are often rewritten a day or two after the hour, and deletion can lag, so some stay longer. This is why the AMeDAS backfill covers a shorter window than the CSV files.
- **Map rows vary by station.** A station's row lists only the elements it observes. A missing reading keeps its element, with a `null` value and its AQC flag.
- **Seasonal suspension.** JMA's download calendar hides the snow products from May to October. A 404 or 410 during that period is a seasonal suspension, not a failure, but files that do exist are still accepted.
- **"--" in snow depth** means no snow phenomenon at meteorological observatories, and at some stations also less than 1 cm. It is not a missing value and not 0 cm.
- **Season total CSV.** The start day is written without zero padding (`1`), and the hour and minute fields are empty.
- **Duplicate station rows.** In the general station list, a station can appear twice when its observation types are at different addresses (for example Kochi).

Fixtures in `tests/fixtures` reproduce these cases from real files. Their README files describe each excerpt.

## Why the data rules look the way they do

- **Use JMA's own aggregates.** Rolling 3–72-hour snowfall comes from JMA's `sndall` values rather than sums of hourly values. JMA quality-controls snowfall using temperature and humidity, and its aggregates carry their own quality codes. JMA publishes no total for chosen hours, so [time-window snowfall](../packages/snow-data/src/query/snowfall-totals.ts) adds hourly AMeDAS values instead.
- **Snowfall is not snow depth gain.** An increase in snow depth and JMA's snowfall are separate metrics, and a decrease in snow depth is not melt or settling. Powdercrawl never converts one into the other.
- **Daily maxima cannot be summed.** A day's maximum 24-hour snowfall can cover part of the previous day, so adding daily values does not give a multi-day total.
- **Missing is not zero.** Missing, no phenomenon, out of season, and not observed each keep their own state.
- **No mixed times.** Values from different observation times are never treated as simultaneous, and an incomplete total is never shown as complete.
- **No estimation of observations.** Retries and backfill only fetch data again. Values that never existed upstream stay missing.
- **The CSV files and AMeDAS JSON are independent.** They are fetched and published separately, so a delay in one does not hold back the other.
- **Recent data only.** Retention limits follow from the upstream publication window, the Cloudflare [plan allowances](../infra/cloudflare-plans.json), and the *recent data only* principle. Ingestion deletes expired rows ([surface](../apps/worker/src/ingest/hourly/schedule.ts), [upper air](../apps/worker/src/ingest/upper-air/schedule.ts)), and the [backfill window](../scripts/backfill/range.ts) stays within them.
- **Limit upstream traffic.** Collect on a schedule so page views and tool calls never trigger downloads from observing agencies or distribution networks.

## Terms of use

See [Data use and disclaimers](product.md#data-use-and-disclaimers).
