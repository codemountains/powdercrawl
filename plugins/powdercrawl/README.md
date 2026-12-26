# Powdercrawl

Find your next powder day in Japan. This plugin connects your AI assistant to [Powdercrawl](https://powdercrawl.com/en), a free snow data service, and includes a skill that tells the assistant which tool answers which question.

With it, your assistant can:

- look up snowfall and snow depth at the stations near a mountain or ski resort
- rank stations by snowfall, nationwide or by region
- check temperature, wind, precipitation, humidity, and visibility at a station
- read weather balloon observations at 850, 700, and 500 hPa
- compare nearby snow observations and model forecasts across mountains and ski resorts, including the upper area and base of the same resort
- find backcountry avalanche bulletins by region, mountain, supported ski resort or coordinates

Answers can cite the observation time, unit, source, and matching Powdercrawl page.

## Example questions

Ask in English or Japanese.

- Where in Japan did the most snow fall in the past 24 hours? Show the top three stations and the snowfall at each.
- How much snow fell in the past 24 hours at the stations near Hakuba Happo-One ski resort, and how deep is the snow there?
- Compare tomorrow morning's hourly snowfall forecasts from Open-Meteo’s JMA Seamless and ECMWF IFS models at 36.7° N, 137.83° E, elevation 1,800 m.

## Connect

You do not need an account or an API key. All tools are read-only.

- **Claude Code.** The Powdercrawl MCP server loads with the plugin. Run `/mcp` to check the connection.
- **Claude chat and Cowork.** Open the plugin's page and connect Powdercrawl under **Connectors**.
- **Other clients.** Follow the [connection guide](https://powdercrawl.com/en/docs/mcp).

The plugin contains the skill and the address of the MCP server, `https://powdercrawl.com/mcp`.

Clients that support MCP Apps can display current avalanche danger ratings. In other clients, the assistant can show when JAN issued the current bulletin and when it expires (JST). Follow the link in the answer to see the ratings for all three elevation bands or [search on the web](https://powdercrawl.com/en/avalanche).

## Data sources

- **Observations.** The [Japan Meteorological Agency](https://www.jma.go.jp/) (JMA) supplies station and weather balloon observations. Powdercrawl calculates some figures from them, such as rankings and changes in snow depth.
- **Forecasts.** [Open-Meteo](https://open-meteo.com/) supplies forecasts under [CC BY 4.0](https://creativecommons.org/licenses/by/4.0/). Powdercrawl passes on each model's values unchanged.
- **Avalanche information.** Japan Avalanche Network (JAN) ratings describe regional backcountry conditions at the time of issue. They are for viewing only and do not cover individual slopes or ski resort terrain. Follow the link beside the ratings to read the full JAN bulletin.

The [terms of use](https://powdercrawl.com/en/terms#reuse) explain how to credit observations and forecasts. Stations are often far below the upper slopes, and Powdercrawl does not assess avalanche risk or slope safety, or report lift operations. Check local conditions before you go.

## What is sent where

- **To Powdercrawl.** Your AI client sends the tool inputs, such as a station name, region, period, or coordinates. The tools do not request your conversation history. Some clients also send your language setting, approximate location, and anonymized user or conversation identifiers, which Powdercrawl does not use.
- **To Open-Meteo.** For a forecast, Powdercrawl sends the coordinates, any selected elevation, the forecast period, models, and weather variables. When you select a mountain or resort, Powdercrawl uses its registered coordinates and elevation. Forecast links contain the place ID and any upper or base selection, or your explicit coordinates and elevation. Avoid private locations such as your home.
- **In logs.** Cloudflare hosts the server. Execution logs include the connecting IP address, an approximate location inferred from it, the request time, the client type, and the name of the tool, but not the tool inputs. Copies of the logs go to Grafana Cloud for monitoring.

The [privacy policy](https://powdercrawl.com/en/privacy) has the full details.

## Support

Email [contact@powdercrawl.com](mailto:contact@powdercrawl.com), or open an issue on [GitHub](https://github.com/codemountains/powdercrawl/issues).

## License

This plugin is licensed under the [Apache License 2.0](https://github.com/codemountains/powdercrawl/blob/main/LICENSE). The Powdercrawl name and logos are not covered by the license, except for use as attribution. See [Licensing](https://github.com/codemountains/powdercrawl/blob/main/docs/product.md#licensing).
