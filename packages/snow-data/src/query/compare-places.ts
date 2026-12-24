import { type SnowfallHours, snowfallOffset } from '../jma/snowfall-periods.ts';
import { jma as source } from '../jma/source.ts';
import { integer, type QueryContext } from './context.ts';
import {
  defaultNearbyRadiusKm,
  defaultSnowfallHours,
  maxComparePlaces,
  maxNearbyRadiusKm,
  minComparePlaces,
} from './defaults.ts';
import { within } from './discovery.ts';
import { nearbySnowUrl, type Place, placeSources } from './places.ts';
import { stationSnapshots } from './snapshots.ts';
import { snowfallTotals, snowfallWindow, UnpublishedSnowfallError } from './snowfall-totals.ts';
import { nearestSnowStations } from './stations.ts';

export interface ComparePlacesOptions {
  hours?: SnowfallHours;
  radiusKm?: number;
  from?: string;
  to?: string;
}

export async function comparePlaces(
  q: QueryContext,
  points: readonly Place[],
  { hours = defaultSnowfallHours, radiusKm = defaultNearbyRadiusKm, from, to }: ComparePlacesOptions = {},
) {
  integer(points.length, minComparePlaces, maxComparePlaces, 'place count');
  if (new Set(points.map(({ id, point }) => id + '/' + point)).size !== points.length) {
    throw new RangeError('Choose distinct points. An omitted ski resort point means upper.');
  }
  if (!within(radiusKm, 0, maxNearbyRadiusKm) || !radiusKm) throw new RangeError('Invalid radius');
  snowfallOffset(hours);

  const nearest = await nearestSnowStations(q, points, radiusKm);
  const places = points.map((place, index) => ({
    ...place,
    stationId: nearest[index]?.station.id ?? null,
    distanceKm: nearest[index]?.distanceKm ?? null,
    url: nearbySnowUrl(q.base, place, hours, radiusKm, 1),
  }));
  const stationIds = [...new Set(places.flatMap(({ stationId }) => (stationId ? [stationId] : [])))];
  const common = { places, radiusKm, hours, source, placeSources };
  if (!stationIds.length) {
    snowfallWindow(q.now, from, to);
    return { ...common, observedAt: null, rows: [], totals: null, totalsError: null };
  }

  let totals = null;
  let totalsError = null;
  if (from !== undefined || to !== undefined) {
    try {
      totals = await snowfallTotals(q, { stationIds, from, to });
    } catch (error) {
      if (!(error instanceof UnpublishedSnowfallError)) throw error;
      totalsError = error.message;
    }
  }
  // The rolling readings share one publication hour. The optional hourly sum has its own start and end.
  const snapshots = await stationSnapshots(q, 'compare', stationIds, hours);
  const rows = stationIds.flatMap((id) => snapshots.get(id) ?? []);
  return { ...common, observedAt: rows[0]?.observation.observedAt ?? null, rows, totals, totalsError };
}
