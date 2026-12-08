import { sha256Hex } from '@powdercrawl/snow-data/digest';
import { type ObsdlStation, obsdlRequest, parseObsdl } from '@powdercrawl/snow-data/jma/obsdl';
import { DAY, jstDayStart } from '@powdercrawl/snow-data/jma/source';
import { obsdlStations } from '@powdercrawl/snow-data/stations/obsdl';
import { fetchJma, readJmaBody } from './shared/fetch';
import { sendHeartbeat } from './shared/heartbeat';
import { activeStations, assertRawWrites, type IngestEnv, putRaw, readRaw } from './shared/raw';
import { emptyUsage, measureCron, measureD1, type Usage } from './shared/usage';

const stationById = new Map<string, ObsdlStation>(obsdlStations.map((station) => [station.id, station]));

async function loadDay(env: IngestEnv, day: number, stations: ObsdlStation[], usage: Usage) {
  // A changed selection must not reuse an unpublished CSV from a previous station master.
  const selection = stations.map((station) => station.obsdlId).join(',');
  const key = `raw/obsdl/${day}/${await sha256Hex(new TextEncoder().encode(selection))}.csv`;
  async function recover() {
    const raw = await readRaw(env, key, usage);
    return raw && { key, sha256: raw.sha256, fetchedAt: raw.fetchedAt, rows: parseObsdl(raw.bytes, day, stations) };
  }
  const previous = await recover();
  if (previous) return previous;

  const request = obsdlRequest(day, stations);
  usage.fetches++;
  const response = await fetchJma(request, { redirect: 'manual' });
  if (!response.ok) {
    await response.body?.cancel();
    throw new Error(`obsdl: JMA HTTP ${response.status}`);
  }
  const bytes = await readJmaBody(response);
  const fetchedAt = Date.now();
  const rows = parseObsdl(bytes, day, stations);
  const sha256 = await sha256Hex(bytes);
  if (await putRaw(env, key, bytes, { sourceUrl: request.url, sha256, fetchedAt }, usage)) {
    return { key, sha256, fetchedAt, rows };
  }
  // Another invocation wrote the first validated response; publish from that exact object.
  const winner = await recover();
  if (!winner) throw new Error('obsdl: concurrent raw write unavailable');
  return winner;
}

export async function ingestObsdlDay(env: IngestEnv, day: number, usage = emptyUsage()) {
  const stored = await measureD1(usage, env.DB.prepare('SELECT 1 FROM obsdl_days WHERE day=?').bind(day).all());
  if (stored.results.length) return;
  assertRawWrites(env);
  const ids = await activeStations(env.DB, usage);
  const stations = Array.from(ids, (id) => {
    const station = stationById.get(id);
    if (!station) throw new Error(`obsdl: missing JMA download ID for active snow station ${id}`);
    return station;
  });
  usage.stations = stations.length;

  const file = await loadDay(env, day, stations, usage);
  usage.files++;
  const statements = [
    env.DB.prepare(`INSERT INTO obsdl_days(day,raw_key,sha256,fetched_at,published_at) VALUES(?,?,?,?,?)
      ON CONFLICT(day) DO NOTHING`).bind(day, file.key, file.sha256, file.fetchedAt, Date.now()),
  ];
  // Bound each SQL parameter while keeping the day marker and all station rows in one D1 transaction.
  const rows = Array.from(file.rows);
  const chunkSize = 32;
  for (let offset = 0; offset < rows.length; offset += chunkSize) {
    statements.push(
      env.DB.prepare(`INSERT INTO obsdl_station_days(station_id,day,readings)
        SELECT key,?1,value FROM json_each(?2)
        WHERE EXISTS(SELECT 1 FROM obsdl_days WHERE day=?1 AND raw_key=?3 AND sha256=?4)
        ON CONFLICT(station_id,day) DO NOTHING`).bind(
        day,
        JSON.stringify(Object.fromEntries(rows.slice(offset, offset + chunkSize))),
        file.key,
        file.sha256,
      ),
    );
  }
  const [publication] = await measureD1(usage, env.DB.batch(statements));
  if (publication.meta.changes) usage.published = true;
}

export function scheduledObsdlDay(scheduledTime: number, env: IngestEnv) {
  return measureCron('obsdl', async (usage) => {
    const day = jstDayStart(scheduledTime) - DAY;
    usage.target = day;
    await ingestObsdlDay(env, day, usage);
    // A delayed event may fill an older gap after the next JST midnight.
    if (usage.published && day === jstDayStart(Date.now()) - DAY) await sendHeartbeat(env.OBSDL_HEARTBEAT_URL);
  });
}
