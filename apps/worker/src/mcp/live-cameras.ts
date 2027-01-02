import type { McpServer } from '@modelcontextprotocol/server';
import { matchPlaceNames, placePageSize } from '@powdercrawl/snow-data/query';
import { normalizeStationQuery } from '@powdercrawl/snow-data/query/filters';
import { normalizeAreaInput } from '@powdercrawl/snow-data/stations/regions';
import * as z from 'zod';
import type { Env } from '../env';
import type { RequestRecord } from '../observability';
import { translator } from '../web/model';
import index from './live-camera-index.json' with { type: 'json' };
import { cacheJsonSchema } from './schema-cache';
import { language, placeQuery } from './schemas';

export const liveCamerasTool = 'get_live_cameras';
const resortId = z.string().regex(/^ski-\d{6,}$/);
export const cameraSelection = z
  .strictObject({
    query: placeQuery
      .describe(
        'Resort name or known alias, including areas such as Hakuba Valley. Use the registered name for a direct match.',
      )
      .optional(),
    place_id: resortId.describe('Ski resort ID from get_nearby_snow or a camera search.').optional(),
    offset: z.int().nonnegative().default(0).describe('Skip this many name matches.'),
    lang: language,
  })
  .refine((s) => (s.query === undefined) !== (s.place_id === undefined), 'Pass either query or place_id.')
  .refine((s) => !s.place_id || !s.offset, 'Offset applies only to a name search.')
  .refine((s) => !s.query || !!normalizeAreaInput(s.query), 'Enter a ski resort name.');

const place = z.object({ id: resortId, name: z.string(), location: z.string(), cameraCount: z.int() });
const page = z.object({
  url: z.url(),
  sourceType: z.string(),
  listingStatus: z.enum(['listed', 'candidate']),
  checkedOn: z.iso.date(),
});
const feed = z.object({
  url: z.url(),
  format: z.string(),
  provider: z.string().nullable(),
  access: z.enum(['latest_image', 'weathernews_index', 'stream', 'watch_page', 'channel_live_page', 'embedded_player']),
  checkResult: z.string(),
  checkedOn: z.iso.date(),
  reportedIntervalSeconds: z.int().positive().nullable(),
  reportedIntervalKind: z.enum(['image_update', 'page_reload', 'unspecified']).nullable(),
  intervalSourceUrl: z.url().nullable(),
  observedGapSeconds: z.int().positive().nullable().describe('A past file-time gap, not a guaranteed update interval.'),
  lastFileTimeJst: z.iso
    .datetime({ offset: true })
    .nullable()
    .describe('File time at the survey, not a live capture time.'),
});
const gauge = z.object({
  position: z.string(),
  kind: z.enum(['snow_depth', 'new_snow', 'unknown']),
  unit: z.enum(['cm', 'm', 'unknown']),
  resetJst: z.string().nullable(),
  evidence: z.enum(['image', 'thumbnail']),
  feedUrl: z.url(),
});
const view = z.object({
  id: z.string(),
  location: z.string(),
  elevationM: z.int().nullable(),
  status: z.enum(['verified', 'candidate']).describe('Identity of the view, independent of stream availability.'),
  relation: z.enum(['on_site', 'nearby', 'unknown']),
  pages: z.array(page),
  feeds: z.array(feed),
  gauges: z.array(gauge),
});
export const cameraResult = z.object({
  status: z.enum(['cameras', 'candidates', 'not_found', 'no_cameras']),
  query: z.string().nullable(),
  place: place.nullable(),
  candidates: z.array(place),
  candidateTotal: z.int(),
  offset: z.int(),
  guidance: z.string(),
  cameras: z.array(
    view.extend({
      feeds: z.array(feed.extend({ instructions: z.string() })),
      gauges: z.array(gauge.extend({ instructions: z.string() })),
    }),
  ),
});

const names = index.places.map((r) => r.key);
const aliases = new Map(Object.entries(index.aliases));

function matchResorts(input: string, offset: number) {
  const query = normalizeAreaInput(input);
  const ids = aliases.get(query.replaceAll(' ', ''));
  // Only expose an exact alias to the place matcher. A search for 白 must not match all of 白馬.
  const keys = ids ? names.map((key, i) => (ids.includes(index.places[i].id) ? key + '\t' + query : key)) : names;
  return matchPlaceNames(keys, query, offset, () => true);
}

export function liveCameras({ query: input, place_id, offset, lang = 'ja' }: z.infer<typeof cameraSelection>) {
  const t = translator(lang);
  const query = input ? normalizeStationQuery(input) : null;
  const matches = place_id
    ? { selected: index.places.findIndex((r) => r.id === place_id), candidates: [], total: 0 }
    : matchResorts(query!, offset);
  const selected = matches.selected === undefined ? undefined : index.places[matches.selected];
  const describe = (p: (typeof index.places)[number]) => ({
    id: p.id,
    name: p.name,
    location: p[lang],
    cameraCount: p.cameraCount,
  });
  const result = {
    query,
    offset,
    place: selected ? describe(selected) : null,
    candidates: matches.candidates.map((i) => describe(index.places[i])),
    candidateTotal: matches.total,
  };
  if (!selected?.cameraCount) {
    const status = selected ? 'no_cameras' : matches.total ? 'candidates' : 'not_found';
    const guidance = {
      no_cameras: t('このスキー場のカメラは未登録です。', 'No camera is cataloged for this resort.'),
      not_found: t('スキー場名またはIDを確認してください。', 'Check the resort name or ID.'),
      candidates: t(
        '所在地を確認し、選んだIDを place_id に指定してください。',
        'Check the location and retry with the chosen place_id.',
      ),
    };
    return { ...result, status, guidance: guidance[status], cameras: [] };
  }

  const access = {
    latest_image: t(
      '画像内の撮影日時を優先し、前の画像と比較してから空の状態を確認。',
      'Prefer the capture time shown in the image. Compare with the previous frame before assessing the sky.',
    ),
    weathernews_index: t(
      'JSONのbaseurlとfreeの末尾のfileを連結し、画像内の撮影日時を優先して前の画像と比較。',
      'Join baseurl and the last free entry’s file in the JSON index. Prefer the time shown in the image and compare consecutive frames.',
    ),
    stream: t('対応プレーヤーでライブ位置の映像を確認。', 'Use a compatible player at the live edge.'),
    watch_page: t(
      '広告や録画、待機画面を除き、ライブ本編の再生を確認。終了時は掲載元で同じ画角の現行配信を探す。',
      'Verify live playback beyond ads, replays and waiting screens. If the stream ended, check the listing for a live replacement of the same view.',
    ),
    channel_live_page: t(
      '広告や録画、待機画面を除き、対象の画角のライブ本編か確認。埋め込みURLが直接開けない場合は掲載元で再生。',
      'Check for live playback of this view beyond ads, replays and waiting screens. If an embed fails to open directly, play it on the listing page.',
    ),
    embedded_player: t('掲載元のプレーヤーで映像と撮影日時を確認。', 'Check the source player and frame timestamp.'),
  };
  function feedInstructions(f: z.infer<typeof feed>) {
    const steps = [access[f.access]];
    if (f.checkResult === 'stale') {
      steps.push(
        t(
          '調査時は古い画像。新しい撮影日時を確認できるまで現況には使わない。',
          'The survey found a stale image. Verify a new capture time before reporting current conditions.',
        ),
      );
    } else if (f.checkResult === 'placeholder') {
      steps.push(
        t(
          '調査時は停止表示。別の配信か掲載元を確認。',
          'The survey found a placeholder. Check another feed or the listing.',
        ),
      );
    } else if (f.checkResult === 'review') {
      steps.push(
        t(
          '調査時は要確認。掲載元で画角と撮影日時を照合できなければ現況は不明。',
          'Flagged for review. Report current conditions as unknown unless the source confirms the view and capture time.',
        ),
      );
    } else if (['http_403', 'http_404', 'unreachable', 'not_decoded', 'empty_response'].includes(f.checkResult)) {
      steps.push(
        t(
          '調査時は直接取得できず。掲載元の公開プレーヤーか同じ画角の別配信を確認。',
          'Direct access failed during the survey. Try the public player on the listing or another feed of the same view.',
        ),
      );
    }
    if (f.access === 'latest_image' || f.access === 'weathernews_index') {
      steps.push(
        f.reportedIntervalKind === 'image_update'
          ? t(
              '公表された画像更新間隔を目安に再取得し、撮影日時が進んだか確認。',
              'Recheck after the published image update interval and verify the capture time advanced.',
            )
          : t(
              '画像の更新周期は未確認。ページの再読み込み間隔や過去のファイル時刻差から周期や停止を推定しない。',
              'Image cadence is unconfirmed. Page reloads and past file gaps establish neither cadence nor an outage.',
            ),
      );
    }
    return steps.join(' ');
  }
  const methods = {
    new_snow: t(
      '単位と前回のリセットを確認できた場合のみ、それ以降の新雪と対象時間を示す。リセットをまたいで比較しない。',
      index.guidance.new_snow,
    ),
    snow_depth: t('固定雪尺と雪面の交点で積雪深を読む。積雪深の差を降雪量に換算しない。', index.guidance.snow_depth),
    unknown: t('目盛り、単位、用途が不明な場合は数値を出さず、見える状況のみ説明する。', index.guidance.unknown),
  };
  const cameras = z
    .array(view)
    .parse(JSON.parse(selected.cameras))
    .map((c) => ({
      ...c,
      feeds: c.feeds.map((f) => ({ ...f, instructions: feedInstructions(f) })),
      gauges: c.gauges.map((g) => ({ ...g, instructions: methods[g.kind] })),
    }));
  const guidance = [
    t(
      '掲載元を引用し、画角を確認。連続した映像で降雪中か地面の積雪かを区別する。',
      'Cite the listing page. ' + index.guidance.scene,
    ),
    t(
      '画像内の撮影日時を優先し、読めなければ掲載元で確認する。HTTPのLast-Modifiedを撮影時刻とみなさず、同じ画像を新しい観測として扱わない。鮮度を確認できなければ現況は不明と伝える。',
      'Prefer the timestamp in the frame. If unreadable, check the source for the capture time. HTTP Last-Modified cannot establish capture time. Ignore repeated frames. If freshness is uncertain, report current conditions as unknown.',
    ),
    t(
      '確認日は調査日。古い画像、サムネイル、停止表示から現在の状況を推定しない。配信にアクセスできない場合は掲載元を確認する。',
      'checkedOn is the survey date. Ignore stale frames, thumbnails and placeholders for current conditions. Try the listing page if a feed is unavailable.',
    ),
    t(
      '候補や周辺の映像はゲレンデの状態と区別し、単位・用途・時刻が不明なら数値を出さない。',
      'Flag uncertain and nearby views separately. Withhold amounts if the unit, purpose or timing is unclear.',
    ),
  ].join(' ');
  return { ...result, status: 'cameras', cameras, guidance };
}

const inputSchema = cacheJsonSchema(cameraSelection);
const outputSchema = cacheJsonSchema(cameraResult);

export function registerLiveCameras(
  server: McpServer,
  env: Env,
  notice: { type: 'text'; text: string },
  record?: RequestRecord,
) {
  server.registerTool(
    liveCamerasTool,
    {
      title: 'Find live cameras at a Japanese ski resort',
      description: [
        'Find ski resort webcam URLs and instructions for reading snow gauges. Supply a name or alias in query, or use place_id.',
        'For candidates, choose by location and retry with place_id. Use offset for the next ' +
          placePageSize +
          ' matches.',
        'The catalog supplies links only. Verify the current frame independently and cite pages[].url. Never infer current snow from a link or past check.',
      ].join(' '),
      inputSchema,
      outputSchema,
      annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
    },
    (args) => {
      const start = performance.now();
      let outcome = 'error';
      try {
        const data = liveCameras(args);
        outcome = 'ok';
        return { structuredContent: data, content: [{ type: 'text' as const, text: JSON.stringify(data) }, notice] };
      } finally {
        if (record) record.cache = 'bypass';
        try {
          env.MCP_USAGE.writeDataPoint({
            indexes: [liveCamerasTool],
            blobs: [outcome, 'bypass'],
            doubles: [performance.now() - start],
          });
        } catch {}
      }
    },
  );
}
