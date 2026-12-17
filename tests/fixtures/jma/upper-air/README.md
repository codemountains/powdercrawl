These unmodified [JMA high-resolution land soundings](https://www.data.jma.go.jp/suishin/catalogue/format/FcdIctJikkyo102_format.pdf) came through the [WIS 2.0 Global Cache of Japan](https://registry.opendata.aws/wis2-global-cache-jma/) as Core data. The file names retain the bulletin codes.

On 2026-12-16 at 00 UTC, Shionomisaki reported two releases for the same observation. IUSC68-1 is the completion for the first release. IUKC68-2 and IUSC68-2 are the intermediate and complete profiles for the second release. Both completions have the same GTS heading and BUFR update sequence.

The remaining reports have the nominal time 2026-12-17 00 UTC.

- IUKC61 and IUSC61 are the intermediate and complete profiles from Sapporo. The balloon was released on the previous UTC date.
- IUKC65 from Tateno includes two samples at 850 hPa. Only one is flagged as a standard level.
- IUKC69 from Fukuoka has no standard 500 hPa sample.

Reference values in the [decoder tests](../../../upper-air-bufr.test.ts) were read with ECMWF ecCodes 2.43.0. The correction and corruption cases are generated in memory.
