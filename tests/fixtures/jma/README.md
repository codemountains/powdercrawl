These fixtures are excerpts of JMA's nationwide CSV files for 00:00 JST on November 30, 2026: the header and the rows for Wakkanai (11016), Shintoku (20356), and Hakuba (48141). The snow depth CSV also includes the Sapporo observatory (14163). The files keep the published Shift_JIS encoding and CRLF line endings. The time-specified URL is stamped `202611300000`, while the date and time inside the CSV are November 29 at 24:00. Hakuba reports a normal 0 cm and Shintoku has no data. Sapporo's snow depth is empty with quality 8, which JMA labels `現象なし` (no phenomenon).

The daily files `20261129-mxsnc.csv` and `20261129-sndall.csv` cover the same four stations for November 29. Their original names are `mxsnc1129.csv` and `sndall1129.csv`. The hour and minute after the target date are empty, and each snowfall period holds the day's maximum and its quality.

[JMA CSV download specification](https://www.data.jma.go.jp/stats/data/mdrr/docs/csv_dl_readme.html)

`202611300000-amedas.json` is an excerpt of the [JMA AMeDAS nationwide map data](https://www.jma.go.jp/bosai/amedas/data/map/20261130000000.json) for the same time, with the snow depth, 1-hour snowfall, and 24-hour snowfall fields of five stations. For 1-hour snowfall, Hakuba reports a normal 0 cm, Shintoku is missing, and Cape Soya (11001) does not observe it. Only the JST file name identifies the hour; the JSON body has no timestamp.

`202612060700-amedas.json` is the whole [AMeDAS nationwide map](https://www.jma.go.jp/bosai/amedas/data/map/20261206070000.json) for 07:00 JST on December 6, 2026, unchanged, with 1,286 stations. It pins the weather readings parsed for every station. Station 35426 reports calm wind as 0 m/s. Station 50066 has no wind elements and a missing sunshine value with quality 5.

`20261129-smsnd.csv` is an excerpt of the original season snowfall totals for November 1–29, 2026: the header and five stations. Hakuba reports 68 cm with quality 8, Oma 0 cm with quality 5, and Nemuro an empty value with quality 8, labeled `現象なし`. The observation date is November 29, 2026, with empty hour and minute fields, and the day of the accumulation start date is recorded as `1`, without zero padding. [JMA season snowfall CSV specification](https://www.data.jma.go.jp/stats/data/mdrr/docs/csv_dl_format_smsnd.html)

`20261205-predaily.csv` is an excerpt of the [JMA daily precipitation CSV](https://www.data.jma.go.jp/stats/data/mdrr/docs/csv_dl_format_predaily.html) for December 5, 2026, with Cape Soya, Sapporo, and Hakuba.
