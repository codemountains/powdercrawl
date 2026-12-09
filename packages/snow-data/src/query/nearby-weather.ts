import { hourlySnowfallSourceUrl, weatherKeys } from '../jma/hourly-snowfall.ts';
import { HOUR, JST } from '../jma/source.ts';
import { noWeatherCodes, weatherLabel } from '../jma/weather-codes.ts';
import type { QueryContext } from './context.ts';
import { retainedAfter } from './hourly-time.ts';

function jstHour(input: string) {
  const time = Date.parse(input + ':00+09:00');
  if (!Number.isFinite(time) || new Date(time + JST).toISOString().slice(0, 16) !== input || time % HOUR !== 0) {
    throw new RangeError('Use a whole JST hour in YYYY-MM-DDTHH:00 format.');
  }
  return time;
}

export function nearbyWeatherWindow(from: string | undefined, to: string | undefined, now: number) {
  if (from === undefined) {
    if (to !== undefined) throw new RangeError('weather_to_jst requires weather_from_jst.');
    return undefined;
  }
  const start = jstHour(from);
  const end = to === undefined ? start : jstHour(to);
  if (start > end || start <= retainedAfter(now) || end > now) {
    throw new RangeError(
      'Choose chronological JST observation hours within the retained history, through the current hour.',
    );
  }
  return { start, end, requestedHours: (end - start) / HOUR + 1 };
}

interface WeatherMatch {
  reportedHours: number;
  latest: { observedAt: string; value: number; label: string | null; quality: number; sourceUrl: string };
}

// The code and its AQC flag follow the station's earlier pairs of map cells.
const codeCell = weatherKeys.indexOf('weather') * 2;

export async function nearbyWeatherMatches(
  q: QueryContext,
  ids: string[],
  { start, end }: { start: number; end: number },
) {
  const matches = new Map<string, WeatherMatch>();
  if (!ids.length) return matches;
  const rows = await q.read<{ station_id: string; reported: number; last_at: number; code: number; quality: number }>(
    'nearby',
    // One indexed range per station group in the radius. SQLite takes bare code and quality
    // from the row supplying the only MAX; each station appears once per hour.
    `WITH samples AS (
      SELECT r.key AS station_id, w.observed_at AS hour, r.value->>${codeCell} AS code,
        r.value->>${codeCell + 1} AS quality
      FROM hourly_weather w JOIN json_each(w.readings) r
      WHERE w.station_group IN (SELECT substr(value,1,2) FROM json_each(?1)) AND w.observed_at BETWEEN ?2 AND ?3
        AND r.key IN (SELECT value FROM json_each(?1))
    )
    SELECT station_id, count(*) AS reported, max(hour) AS last_at, code, quality FROM samples
    WHERE code IS NOT NULL AND code NOT IN (${noWeatherCodes.join(',')}) AND quality IN (0,1,4)
    GROUP BY station_id`,
    [JSON.stringify(ids), start, end],
  );
  for (const row of rows) {
    matches.set(row.station_id, {
      reportedHours: row.reported,
      latest: {
        observedAt: new Date(row.last_at).toISOString(),
        value: row.code,
        label: weatherLabel(row.code, q.lang),
        quality: row.quality,
        sourceUrl: hourlySnowfallSourceUrl(row.last_at),
      },
    });
  }
  return matches;
}
