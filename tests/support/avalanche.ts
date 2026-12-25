import type { Env } from '../../apps/worker/src/env.ts';

/** Synthetic, with no request to the provider. All coordinates are longitude first. */
export function avalancheData(now: number) {
  const day = new Date(now + 9 * 3600000).toISOString().slice(0, 10);
  const region = { code: 'demo', name_ja: 'テスト山域', name_en: 'Test Range' };
  const bulletin = {
    announced_at: day + 'T07:00:00+09:00',
    expires_at: day + 'T22:00:00+09:00',
    url_ja: 'https://nadare.jp/example/ja',
    url_en: 'https://nadare.jp/example/en',
    alpine: { level: 3, color: '#f7941e' },
    treeline: { level: 1, color: '#50b848' },
    below_treeline: { level: null, color: '#ffffff' },
  };
  return {
    ratings: [{ ...region, avalanche_information: bulletin }],
    areas: {
      type: 'FeatureCollection',
      features: [
        {
          type: 'Feature',
          properties: region,
          geometry: {
            type: 'Polygon',
            coordinates: [
              [
                [137.5, 36.5],
                [137.9, 36.5],
                [137.9, 37],
                [137.5, 37],
                [137.5, 36.5],
              ],
            ],
          },
        },
      ],
    },
  };
}

export function avalancheEnv(now: number): Env {
  const data = avalancheData(now);
  return {
    AVALANCHE_WEB_ENABLED: 'true',
    AVALANCHE_APP_ENABLED: 'true',
    AVALANCHE_REGION_CODES: 'demo',
    AVALANCHE_RESORT_IDS: 'ski-000360,ski-000008,ski-000199,ski-000269',
    HEARTBEAT: { avalanche: async (kind: keyof typeof data) => data[kind] },
    MCP_USAGE: { writeDataPoint() {} },
  } as unknown as Env;
}
