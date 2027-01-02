import { type CameraView, camerasForResort, feedWarning } from '../../live-cameras';
import { type Cell, type Locale, link, type Section, translator } from '../model';

type Feed = CameraView['feeds'][number];

function joined(items: Cell[]): Cell {
  return { kind: 'parts', parts: items.flatMap((item, i) => (i ? [' · ', item] : [item])) };
}

function feedLink(lang: Locale, feed: Feed, suffix: string): Cell {
  const t = translator(lang);
  const format = {
    latest_image: 'JPEG',
    weathernews_index: t('WebP 画像一覧（JSON）', 'WebP index (JSON)'),
    stream: feed.format.toUpperCase(),
    watch_page: 'YouTube',
    channel_live_page: t('YouTube チャンネル', 'YouTube channel'),
    embedded_player: t('動画プレーヤー', 'Video player'),
  }[feed.access];
  const value = link(format + suffix, feed.url);
  const notes = [];
  const seconds = feed.reportedIntervalSeconds;
  if (seconds && feed.reportedIntervalKind === 'image_update') {
    notes.push(seconds % 60 === 0 ? seconds / 60 + t('分ごと', ' min') : seconds + t('秒ごと', ' s'));
  } else if (feed.access === 'latest_image' || feed.access === 'weathernews_index') {
    // Page reloads and observed file gaps do not establish how often the image changes.
    notes.push(t('更新間隔は未確認', 'Update interval unknown'));
  }
  const warning = feedWarning(feed);
  if (warning) {
    notes.push(
      {
        stale: t('調査時は古い画像', 'Stale image at last check'),
        placeholder: t('調査時は停止表示', 'Placeholder at last check'),
        review: t('調査時は要確認', 'Flagged for review'),
        unavailable: t('調査時は取得不可', 'Unavailable at last check'),
      }[warning],
    );
  }
  return notes.length ? { kind: 'annotated', value, note: notes.join(' · ') } : value;
}

function cameraRow(lang: Locale, camera: CameraView): Cell[] {
  const t = translator(lang);
  const { location, relation, status, feeds, gauges, pages } = camera;
  const details = [];
  if (status === 'candidate') details.push(t('候補', 'Candidate'));
  if (relation === 'nearby') details.push(t('スキー場周辺', 'Near the resort'));
  if (relation === 'unknown') details.push(t('設置場所未確認', 'Location unconfirmed'));
  const labels = pages.map((page) =>
    page.sourceType === 'official'
      ? t('公式サイト', 'Official site')
      : new URL(page.url).hostname.replace(/^www\./, ''),
  );
  const listings = pages.map((page, i) => {
    let label = labels[i];
    if (labels.indexOf(label) !== labels.lastIndexOf(label)) label += ' ' + (i + 1);
    if (page.listingStatus === 'candidate') label += t('（候補）', ' (candidate)');
    return link(label, page.url);
  });
  const formats = feeds.map((feed, i) => {
    const repeated = feeds.some((f) => f !== feed && f.format === feed.format);
    return feedLink(lang, feed, repeated ? ' ' + (i + 1) : '');
  });
  const instruments = gauges.map((gauge) => {
    const name = {
      snow_depth: t('積雪計', 'Snow depth gauge'),
      new_snow: t('降雪台', 'New snow board'),
      unknown: t('目盛りあり（用途不明）', 'Scale of unknown purpose'),
    }[gauge.kind];
    return gauge.evidence === 'thumbnail' ? name + t('（サムネイルで確認）', ' (thumbnail only)') : name;
  });
  return [
    details.length ? { kind: 'annotated', value: location, note: details.join(' · ') } : location,
    joined(listings),
    formats.length ? joined(formats) : t('掲載ページで確認', 'See listing page'),
    instruments.join(t('・', ', ')) || t('未確認', 'Unconfirmed'),
  ];
}

export function liveCameraSection(lang: Locale, resortId: string): Section & { id: string; heading: string } {
  const t = translator(lang);
  const cameras = camerasForResort(resortId);
  const heading = { id: 'live-cameras', heading: t('ライブカメラ', 'Live cameras') };
  if (!cameras.length) {
    return {
      ...heading,
      paragraphs: [t('このスキー場のライブカメラは未登録です。', 'No live cameras are listed for this resort.')],
    };
  }
  return {
    ...heading,
    paragraphs: [
      t(
        '映像内の撮影日時をご確認ください。配信リンクがない場合や映像が開けない場合は、掲載ページをご覧ください。',
        'Check the capture time in the image or video. If a feed link is missing or unavailable, try the listing page.',
      ),
    ],
    table: {
      presentation: 'stacked',
      headers: [
        t('撮影場所', 'Camera location'),
        t('掲載ページ', 'Listing page'),
        t('配信形式・更新間隔', 'Feed format and update interval'),
        t('積雪計・降雪台', 'Snow gauges'),
      ],
      rows: cameras.map((camera) => cameraRow(lang, camera)),
    },
  };
}
