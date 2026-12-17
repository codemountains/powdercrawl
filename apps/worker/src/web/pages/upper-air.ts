import {
  type UpperAirLevel,
  type UpperAirObservation,
  upperAirPressures,
  upperAirSoundingId,
} from '@powdercrawl/snow-data/query';
import { calendarDate, coverage, dataFormat, jstTime, schema } from '../data-format';
import {
  type Cell,
  type Locale,
  link,
  type Page,
  type PageContext,
  type Section,
  type TimeCell,
  translator,
} from '../model';

const radiosondes = 'https://www.jma.go.jp/jma/kishou/know/upper/kaisetsu.html';

function upperAirDataset(place: string, period: string | null, detail = false) {
  const measurements = [
    ['Air temperature', '°C'],
    ['Dew point', '°C'],
    ['Relative humidity (calculated)', '%'],
  ];
  if (detail) measurements.push(['Geopotential height', 'gpm'], ['Wind direction', '°'], ['Wind speed', 'm/s']);
  return {
    ...schema(
      [],
      place,
      period,
      [],
      measurements.map(([name, unitText]) => ({ '@type': 'PropertyValue', name, unitText })),
    ),
    isBasedOn: radiosondes,
  };
}

function format(lang: Locale) {
  const t = translator(lang);
  const source = link(
    t('気象庁のラジオゾンデ観測（WIS 2.0 Core経由）', 'JMA radiosonde observations via WIS 2.0 Core'),
    radiosondes,
  );
  const missing = t('欠測', 'Missing');
  const absent = t('指定面なし', 'Level absent');
  const report = (o: UpperAirObservation) => {
    switch (o.status) {
      case 'not_received':
        return t('未着', 'Not received');
      case 'before_start':
        return t('掲載開始前', 'Before coverage');
      case 'unavailable':
        return t('取り込み失敗', 'Ingestion failed');
      case 'received':
        return o.source?.bulletin.startsWith('IUKC') ? t('途中報', 'Interim') : t('終了報', 'Completed');
    }
  };
  const degrees = (l: UpperAirLevel, n: number | null) =>
    l.status === 'level_absent' ? absent : n === null ? missing : n.toFixed(2) + ' °C';
  const temperature = (l: UpperAirLevel) => degrees(l, l.temperatureC);
  const dewPoint = (l: UpperAirLevel) => degrees(l, l.dewPointC);
  const dewLabel = t('露点温度', 'Dew point');
  const humidityLabel = t('相対湿度（算出）', 'Relative humidity (calculated)');
  const humidityNote = t(
    'Powdercrawlが同じ気圧面の気温と露点温度から液体の水を基準に算出します。入力値の精度や丸めにより100%を超えることがあります。',
    'Powdercrawl calculates humidity over liquid water from temperature and dew point at the same level. Input precision or rounding can yield values above 100%.',
  );
  const humidity = (l: UpperAirLevel) => {
    if (l.status === 'level_absent') return absent;
    if (l.temperatureC === null || l.dewPointC === null) return missing;
    return l.relativeHumidityPercent === null
      ? t('算出範囲外', 'Out of range')
      : l.relativeHumidityPercent.toFixed(1) + ' %';
  };
  const published = t('Powdercrawl公開', 'Published by Powdercrawl');
  const exactTime = (iso: string) => {
    const jst = jstTime(iso);
    return calendarDate(jst, lang) + ' ' + jst.slice(11, 19) + ' JST';
  };
  // Each level has its own time. Never substitute the reference, publication or another level's time.
  const levelTime = (l: UpperAirLevel, referenceAt?: string): Cell => {
    if (l.status === 'level_absent') return '—';
    if (!l.levelAt) return t('不明', 'Unknown');
    const cell: TimeCell = { kind: 'time', iso: l.levelAt, label: exactTime(l.levelAt) };
    if (!referenceAt) return cell;
    const jst = jstTime(l.levelAt);
    const clock = jst.slice(11, 19);
    const sameDay = jst.slice(0, 10) === jstTime(referenceAt).slice(0, 10);
    return { ...cell, shortLabel: sameDay ? clock : calendarDate(jst, lang) + ' ' + clock };
  };
  return {
    source,
    report,
    temperature,
    dewPoint,
    humidity,
    dewLabel,
    humidityLabel,
    humidityNote,
    missing,
    published,
    exactTime,
    levelTime,
  };
}

export async function upperAirPage({ data, lang }: PageContext): Promise<Page> {
  const { t, timestamp, labels } = dataFormat(lang);
  const { source, report, temperature, dewPoint, humidity, dewLabel, humidityLabel, humidityNote, levelTime } =
    format(lang);
  const result = await data.upperAirObservations();
  const comparison = (display: (l: UpperAirLevel) => string, showTime = false) => ({
    headers: [
      t('放球地点（WMO番号）', 'Launch site (WMO ID)'),
      ...upperAirPressures.map((p) => p + ' hPa'),
      t('受信状況', 'Report status'),
    ],
    rows: result.stations.map((s) => [
      link(s.name + ' (' + s.wmoStationId + ')', s.url),
      ...upperAirPressures.map((p) => {
        const level = s.levels.find((l) => l.pressureHpa === p);
        if (!level) return '—';
        const value = display(level);
        return showTime ? ({ kind: 'annotated', value, note: levelTime(level, s.referenceAt) } as const) : value;
      }),
      report(s),
    ]),
  });
  return {
    title: t('全国の高層観測', 'Upper-air observations in Japan'),
    description: t(
      '同じ基準時刻の上空の気温、露点温度、算出相対湿度を比較できます。地点名を選ぶと、放球時刻や気圧面ごとの高度・風を確認できます。',
      'Compare temperature, dew point and calculated relative humidity at the same sounding time. Select a station for launch times, heights and winds at each pressure level.',
    ),
    dataset: upperAirDataset('Japan', result.receivedStations ? result.referenceAt : null),
    dataView: {
      facts: [
        { label: t('表示中の観測基準日時', 'Sounding reference time'), value: timestamp(result.referenceAt) },
        { label: t('直近の定時観測', 'Latest scheduled time'), value: timestamp(result.latestScheduledAt) },
        {
          label: t('受信地点数', 'Stations received'),
          value: result.receivedStations + ' / ' + result.expectedStations,
        },
        { label: labels.source, value: source },
      ],
    },
    sections: [
      {
        id: 'soundings',
        heading: t('気圧面ごとの気温', 'Air temperature by pressure level'),
        paragraphs: [
          ...(result.referenceAt !== result.latestScheduledAt
            ? [
                t(
                  '直近の定時観測はまだ公開されていないため、観測値がある最新の回を表示しています。',
                  'No reports have been published for the latest scheduled time yet. The table shows the most recent sounding with available data.',
                ),
              ]
            : []),
          t(
            '気温の下の時刻は通過日時（JST）で、ラジオゾンデがその気圧面を通過した日時です。観測基準日時（9時・21時）とは異なり、地点や気圧面ごとに変わります。観測基準日と同じ日付は省略しています。',
            'The time below each temperature is when the radiosonde passed that pressure level, in JST. It differs from the 09:00 or 21:00 reference time and varies by station and level. Dates are shown only when they differ from the reference date.',
          ),
        ],
        table: comparison(temperature, true),
      },
      { id: 'dew-point', heading: dewLabel, table: comparison(dewPoint) },
      { id: 'humidity', heading: humidityLabel, paragraphs: [humidityNote], table: comparison(humidity) },
    ],
  };
}

export async function upperAirStationPage({ data, lang }: PageContext, id: string): Promise<Page | null> {
  const result = await data.upperAirHistory(id);
  if (!result) return null;
  const { station, observations } = result;
  const received = observations.filter((o) => o.status === 'received');
  const { t, href, labels, timeLabel } = dataFormat(lang);
  const {
    source,
    report,
    temperature,
    dewPoint,
    humidity,
    dewLabel,
    humidityLabel,
    humidityNote,
    missing,
    published,
    exactTime,
    levelTime,
  } = format(lang);
  const supplementTime = (iso: string | null) => (iso ? exactTime(iso) : missing);
  const sounding = (o: UpperAirObservation): Section => {
    const id = upperAirSoundingId(o.referenceAt);
    const heading = timeLabel(o.referenceAt) + ' · ' + report(o);
    if (!o.source) return { id, heading };
    const bulletin = [o.source.bulletin, o.source.bbb].filter(Boolean).join(' ');
    const levelCells = (level: UpperAirLevel): Cell[] => {
      const value = (n: number | null, unit: string) =>
        level.status === 'level_absent' ? '—' : n === null ? missing : n + unit;
      return [
        level.pressureHpa + ' hPa',
        temperature(level),
        dewPoint(level),
        humidity(level),
        value(level.geopotentialHeightGpm, ' gpm'),
        value(level.windDirectionDeg, '°'),
        value(level.windSpeedMs, ' m/s'),
        levelTime(level),
      ];
    };
    return {
      id,
      heading,
      paragraphs: [
        t('放球 ', 'Launch ') +
          supplementTime(o.launchAt) +
          ' · ' +
          published +
          ' ' +
          supplementTime(o.source.publishedAt),
      ],
      table: {
        headers: [
          t('気圧面', 'Pressure'),
          t('気温', 'Temperature'),
          dewLabel,
          humidityLabel,
          t('ジオポテンシャル高度', 'Geopotential height'),
          t('風向', 'Wind direction'),
          t('風速', 'Wind speed'),
          t('通過日時', 'Time at level'),
        ],
        rows: o.levels.map(levelCells),
      },
      links: [link(bulletin + ' · BUFR', o.source.objectUrl)],
    };
  };
  return {
    title: t(station.name + 'の高層観測', 'Upper-air observations at ' + station.name),
    description: t(
      '過去7日間の定時観測を新しい順に表示します。気球は風に流され、各気圧面の高度も変わります。原電文へのリンクには有効期限があります。',
      'Scheduled soundings over the last seven days, newest first. Balloons drift with the wind and pressure levels vary in height. Links to raw reports expire.',
    ),
    dataset: upperAirDataset(
      station.name,
      coverage(received[0]?.referenceAt ?? null, received.at(-1)?.referenceAt ?? null),
      true,
    ),
    dataView: {
      facts: [
        { label: t('WMO地点番号', 'WMO station ID'), value: station.wmoStationId },
        {
          label: t('放球地点（緯度・経度）', 'Launch site (latitude, longitude)'),
          value: station.latitude + '°, ' + station.longitude + '°',
        },
        { label: labels.source, value: source },
      ],
      navigation: [link(t('全国の高層観測', 'Upper-air observations in Japan'), href('/upper-air'))],
    },
    sections: [{ paragraphs: [humidityNote] }, ...observations.toReversed().map(sounding)],
  };
}
