import { HOUR, JST } from '../jma/source.ts';
import { obsdlWeatherLabel } from '../jma/weather-codes.ts';
import type { QueryContext } from './context.ts';
import { historicalWeatherDayRange } from './historical-weather.ts';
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
  latest: { observedAt: string; value: number; label: string | null; quality: number };
}

export async function nearbyWeatherMatches(
  q: QueryContext,
  ids: string[],
  { start, end }: { start: number; end: number },
) {
  const matches = new Map<string, WeatherMatch>();
  if (!ids.length) return matches;
  const rows = await q.read<{ station_id: string; reported: number; last_at: number; code: number; quality: number }>(
    'nearby',
    // One indexed station/day range per in-radius candidate. SQLite takes bare code and quality
    // from the row supplying the only MAX; the ending hour is unique within each station.
    `WITH samples AS (
      SELECT d.station_id, d.day+(h.key+1)*?4 AS hour, h.value->>'$.weather.value' AS code,
        h.value->>'$.weather.quality' AS quality
      FROM obsdl_station_days d JOIN json_each(d.readings) h
      WHERE d.station_id IN (SELECT value FROM json_each(?1)) AND d.day BETWEEN ?2 AND ?3
    )
    SELECT station_id, count(*) AS reported, max(hour) AS last_at, code, quality FROM samples
    WHERE hour BETWEEN ?5 AND ?6 AND code IS NOT NULL GROUP BY station_id`,
    [JSON.stringify(ids), ...historicalWeatherDayRange(start, end), HOUR, start, end],
  );
  for (const row of rows) {
    matches.set(row.station_id, {
      reportedHours: row.reported,
      latest: {
        observedAt: new Date(row.last_at).toISOString(),
        value: row.code,
        label: obsdlWeatherLabel(row.code, q.lang),
        quality: row.quality,
      },
    });
  }
  return matches;
}
