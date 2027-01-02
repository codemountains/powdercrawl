import { isTransientD1Error } from '../d1-errors.ts';
import type { SnowfallHours } from '../jma/snowfall-periods.ts';
import type { StationRecord } from '../stations/master.ts';
import { areaByName, areaDirectory, type Language } from '../stations/regions.ts';
import { type ComparePlacesOptions, comparePlaces } from './compare-places.ts';
import type { QueryContext, QueryDatabase } from './context.ts';
import type { ObservationFilters } from './discovery.ts';
import { dailyHistory, type HistoryRange, history, statistics } from './history.ts';
import { latest } from './latest.ts';
import { type NearbySnowOptions, nearbySnow } from './places.ts';
import type { Station } from './readings.ts';
import { compare, rankings, regionObservations, searchObservations } from './snapshots.ts';
import { type SnowfallTotalsOptions, snowfallTotals } from './snowfall-totals.ts';
import {
  listStations,
  nearby,
  regions,
  type StationFilters,
  searchStations,
  snowAreas,
  stationIds,
} from './stations.ts';
import { upperAirHistory, upperAirObservations } from './upper-air.ts';

export type { MetricState } from '../jma/csv.ts';
export { type SnowfallHours, snowfallHours } from '../jma/snowfall-periods.ts';
export { dailyHistoryDefaultDays, dailyHistoryLimitDays } from './daily.ts';
export * from './defaults.ts';
export type { ObservationFilters } from './discovery.ts';
export type { HistoryRange } from './history.ts';
export { snowDepthChangeHours } from './latest.ts';
export { matchPlaceNames } from './place-index.ts';
export {
  listPlaces,
  type NearbySnowOptions,
  type NearbySnowResult,
  type Place,
  type PlaceKind,
  placeDirectory,
  placeKinds,
  placeSources,
  resolvePlace,
  type SnowPlace,
  searchPlaces,
} from './places.ts';
export { type PrecipitationMetric, precipitationHours } from './precipitation.ts';
export { hasReading, type Metric, type Observation, type Station } from './readings.ts';
export {
  type UpperAirHistory,
  type UpperAirLevel,
  type UpperAirObservation,
  type UpperAirSnapshot,
  type UpperAirStation,
  upperAirHistoryDays,
  upperAirPressures,
  upperAirReferenceAt,
  upperAirSoundingId,
} from './upper-air.ts';
export type { DayExtremes, ExtremeReading, PresentWeatherReading, WeatherBlock, WeatherReading } from './weather.ts';

/**
 * How long a read may wait for the session before it is also sent to the primary. Reads normally
 * finish within a second, and ChatGPT gives up on a page after about five.
 */
const replicaPatienceMs = 2000;

/**
 * Read-only queries for one request: each method's SQL lives in the module it delegates to.
 * rowsRead totals the D1 rows behind the answers it used, which the client's read budget pays for.
 *
 * The queries share one D1 session, which may read from a replica. A bookmark starts it at that
 * position or later; without one, any replica will do.
 *
 * A replica can stop answering for minutes, or fail at once, while the primary stays healthy. A read
 * that waits too long or fails with a transient error is therefore also sent to the primary, outside
 * the session, and the first success wins. If both fail, the session's error is reported. Once
 * the primary has answered, the later reads go straight there, so they never see older data.
 * The client does not pay for the duplicate read, which only our own fallback caused.
 */
export class SnowData implements QueryContext {
  readonly #database: D1Database;
  readonly #bookmark: D1SessionBookmark | null | undefined;
  #session: D1DatabaseSession | undefined;
  #replicaFailed = false;
  readonly base: string;
  readonly lang: Language;
  readonly now: number;
  rowsRead = 0;

  constructor(
    db: D1Database,
    origin: string,
    lang: Language = 'ja',
    now: number = Date.now(),
    bookmark?: D1SessionBookmark | null,
  ) {
    this.#database = db;
    this.#bookmark = bookmark;
    this.base = new URL(origin).origin + (lang === 'en' ? '/en' : '');
    this.lang = lang;
    this.now = now;
  }

  async read<T>(operation: string, sql: string, params: unknown[] = []) {
    const response = await this.#run(operation, (db) =>
      db
        .prepare(sql)
        .bind(...params)
        .all<T>(),
    );
    this.record(operation, [response]);
    return response.results;
  }

  async batch<T = unknown>(operation: string, statements: (db: QueryDatabase) => D1PreparedStatement[]) {
    const results = await this.#run(operation, (db) => db.batch<T>(statements(db)));
    this.record(operation, results);
    return results;
  }

  record(operation: string, results: D1Result<unknown>[]) {
    const rowsRead = results.reduce((sum, response) => sum + response.meta.rows_read, 0);
    this.rowsRead += rowsRead;
    console.log(JSON.stringify({ operation: 'query.' + operation, rowsRead, rowsWritten: 0 }));
  }

  async #run<T>(operation: string, send: (db: QueryDatabase) => Promise<T>): Promise<T> {
    if (this.#replicaFailed) return send(this.#database);
    this.#session ??= this.#database.withSession(this.#bookmark ?? 'first-unconstrained');
    const first = send(this.#session);
    let failure: string | undefined;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const stalled = new Promise<true>((resolve) => {
      timer = setTimeout(resolve, replicaPatienceMs, true);
    });
    try {
      if ((await Promise.race([first.then(() => false), stalled])) === false) return await first;
    } catch (error) {
      if (!isTransientD1Error(error)) throw error;
      failure = error.message;
    } finally {
      clearTimeout(timer);
    }
    console.warn(JSON.stringify({ operation: 'query.primary_fallback', query: operation, error: failure }));
    const primary = send(this.#database).then((value) => {
      this.#replicaFailed = true;
      return value;
    });
    return Promise.any([first, primary]).catch((error: AggregateError) => {
      throw error.errors[0];
    });
  }

  station(row: StationRecord): Station {
    return {
      id: row.id,
      elements: JSON.parse(row.elements),
      name: row.name,
      nameEn: row.name_en,
      kana: row.kana,
      address: row.address,
      ...(row.sensor_sites ? { sensorSites: JSON.parse(row.sensor_sites) } : {}),
      latitude: row.latitude,
      longitude: row.longitude,
      elevation: row.elevation,
      prefectureId: row.prefecture_id,
      prefecture: areaByName(row.prefecture_id)![this.lang],
      regionId: row.region_id,
      region: areaByName(row.region_id)![this.lang],
      url: this.base + '/stations/' + row.id,
    };
  }

  upperAirObservations(referenceAt?: string, pressureHpa?: number) {
    return upperAirObservations(this, referenceAt, pressureHpa);
  }
  upperAirHistory(wmoStationId: string, days?: number, pressureHpa?: number) {
    return upperAirHistory(this, wmoStationId, days, pressureHpa);
  }
  listStations(filters?: StationFilters) {
    return listStations(this, filters);
  }
  search(filters?: StationFilters & { limit?: number; offset?: number }) {
    return searchStations(this, filters);
  }
  stationIds() {
    return stationIds(this);
  }
  regions() {
    return regions(this);
  }
  areas() {
    return { areas: areaDirectory(), url: this.base + '/regions' };
  }
  snowAreas() {
    return snowAreas(this);
  }
  nearby(location: Parameters<typeof nearby>[1]) {
    return nearby(this, location);
  }
  nearbySnow(options: NearbySnowOptions) {
    return nearbySnow(this, options);
  }
  comparePlaces(places: Parameters<typeof comparePlaces>[1], options?: ComparePlacesOptions) {
    return comparePlaces(this, places, options);
  }
  latest(id: string) {
    return latest(this, id);
  }
  region(id: string) {
    return regionObservations(this, id);
  }
  history(id: string, hours?: number, range?: HistoryRange) {
    return history(this, id, hours, range);
  }
  dailyHistory(id: string, days?: number) {
    return dailyHistory(this, id, days);
  }
  statistics(id: string, hours?: number) {
    return statistics(this, id, hours);
  }
  compare(stationIds: string[], hours?: SnowfallHours) {
    return compare(this, stationIds, hours);
  }
  searchObservations(filters?: ObservationFilters) {
    return searchObservations(this, filters);
  }
  rankings(options?: Parameters<typeof rankings>[1]) {
    return rankings(this, options);
  }
  snowfallTotals(options?: SnowfallTotalsOptions) {
    return snowfallTotals(this, options);
  }
}
