export const kinds = [
  "snc", "sndall", "mxsnc", "preall", "mxtemsadext", "mntemsadext", "mxwsp", "gust",
] as const;
export type Kind = typeof kinds[number];
export const HOUR = 3_600_000;
const JST = 9 * HOUR;
const dirs: Record<Kind, string> = {
  snc: "snc", sndall: "snc", mxsnc: "snc", preall: "pre",
  mxtemsadext: "tem", mntemsadext: "tem", mxwsp: "wind", gust: "wind",
};

export function sourceUrl(kind: Kind, hour: number): string {
  const stamp = new Date(hour + JST).toISOString().slice(0, 16).replace(/[-T:]/g, "");
  return `https://www.data.jma.go.jp/stats/data/mdrr/${dirs[kind]}_rct/alltable/${kind}00_${stamp}.csv`;
}

// JMA's published CSV download calendar hides the three snow products May–October.
// Accept real files throughout the year. Only a documented-season 404/410 is a suspension.
export function canBeSuspended(kind: Kind, hour: number): boolean {
  const month = new Date(hour + JST).getUTCMonth() + 1;
  return dirs[kind] === "snc" && month >= 5 && month < 11;
}

type Cell = string | number | null;
export type FileRows = Map<string, Cell[]>;
export type ParsedFile = { kind: Kind; rows: FileRows | null; fetchedAt: number };

// Each field definition matches the published header as well as identifying its column.
// Dynamic day-of-month prefixes in JMA's extrema columns are normalized to 当日.
function pair(index: number, label: string, unit: string) {
  return [{ index, label: label + unit }, { index: index + 1, label: label + "の品質情報" }];
}
function extreme(label: string, unit: string, wind = false) {
  const time = wind ? 13 : 11;
  return [
    ...pair(9, label, unit),
    ...(wind ? pair(11, label + "観測時の風向", "") : []),
    { index: time, label: label + "起時(時)" },
    { index: time + 1, label: label + "起時(分)" },
    { index: time + 2, label: label + "起時の品質情報" },
  ];
}
const snowfallPeriods = [3, 6, 12, 24, 48, 72];
const fields = {
  snc: pair(9, "現在の積雪の深さ", "(cm)"),
  sndall: snowfallPeriods.flatMap((hours, i) => [
    ...pair(21 + 4 * i, hours + "時間降雪量 現在値", "(cm)"),
    ...pair(23 + 4 * i, hours + "時間降雪量 当日の最大値", "(cm)"),
  ]),
  mxsnc: extreme("当日の最大値", "(cm)"),
  preall: [
    ...[1, ...snowfallPeriods].flatMap((h, i) => pair(25 + 4 * i, h + "時間降水量 現在値", "(mm)")),
    ...pair(53, "日降水量 当日の値", "(mm)"),
  ],
  mxtemsadext: extreme("当日の最高気温", "(°C)"),
  mntemsadext: extreme("当日の最低気温", "(°C)"),
  mxwsp: extreme("当日の最大値", "(m/s)", true),
  gust: extreme("当日の最大値", "(m/s)", true),
};

const decoder = new TextDecoder("shift_jis", { fatal: true, ignoreBOM: false });
const common = ["観測所番号", "都道府県", "地点", "国際地点番号", ...["年", "月", "日", "時", "分"].map(unit => `現在時刻(${unit})`)];

export function parseCsv(kind: Kind, bytes: ArrayBuffer, hour: number, stations: Set<string>): FileRows {
  const lines = decoder.decode(bytes).trimEnd().split(/\r?\n/);
  const header = lines[0].normalize("NFKC").replace(/\d{1,2}日(?=の)/g, "当日").split(",");
  if (common.some((label, i) => header[i]?.replace("観測時刻", "現在時刻") !== label)
    || fields[kind].some(({ index, label }) => header[index] !== label)) {
    throw new Error(`${kind}: unexpected JMA CSV columns`);
  }
  if (lines.length < 2) throw new Error(`${kind}: empty CSV`);
  // Midnight rows use the previous calendar day's 24:00; URLs use the new day's 00:00.
  const date = new Date(hour + JST).toISOString();
  const previous = new Date(hour + JST - 24 * HOUR).toISOString();
  const stamp = (iso: string, h: string) => [iso.slice(0, 4), iso.slice(5, 7), iso.slice(8, 10), h, "00"].join(",");
  const target = stamp(date, date.slice(11, 13));
  const midnight = date.slice(11, 13) === "00" ? stamp(previous, "24") : undefined;
  const rows: FileRows = new Map();
  for (let i = 1; i < lines.length; i++) {
    const line = lines[i];
    let timeOffset = 0;
    for (let field = 0; field < 4; field++) timeOffset = line.indexOf(",", timeOffset) + 1;
    if (!line.startsWith(target + ",", timeOffset) && !(midnight && line.startsWith(midnight + ",", timeOffset))) {
      throw new Error(`${kind}: wrong observation time in row ${i}`);
    }
    const id = line.slice(0, 5);
    if (!stations.has(id)) continue;
    if (line[5] !== ",") throw new Error(`${kind}: invalid station ID`);
    const cells = line.split(",", fields[kind].at(-1)!.index + 1);
    if (rows.has(id)) throw new Error(`${kind}: duplicate station ${id}`);
    const values = fields[kind].map(({ index, label }) => {
      const value = cells[index];
      if (value === undefined) throw new Error(`${kind}: truncated row for ${id}`);
      if (value === "") return null;
      if (label.endsWith("の風向")) return value;
      if (!/^-?\d+(\.\d+)?$/.test(value)) throw new Error(`${kind}: invalid ${label} for ${id}`);
      return Number(value);
    });
    // A JMA surface station may report an observed absence of snow with a blank
    // depth and a valid quality flag. Keep its international number for that distinction.
    if (kind === "snc") values.push(cells[3] || null);
    rows.set(id, values);
  }
  if (!rows.size) throw new Error(`${kind}: no matching stations in national CSV`);
  return rows;
}

function measure(file: ParsedFile, id: string, offset: number) {
  const cells = file.rows?.get(id);
  const value = cells?.[offset] ?? null;
  const quality = cells?.[offset + 1] ?? null;
  let status = "observed";
  if (file.rows === null) status = "out_of_season";
  else if (quality === 0) status = "not_observed";
  else if (file.kind === "snc" && value === null && cells?.[2] && [4, 5, 8].includes(Number(quality))) {
    status = "no_phenomenon";
  } else if (value === null) status = "missing";
  return { value, quality, status };
}

export function observationRows(stations: Set<string>, files: ParsedFile[]) {
  const depth = files.find(file => file.kind === "snc");
  const snowfall = files.find(file => file.kind === "sndall");
  if (!depth || !snowfall) throw new Error("incomplete snow products");
  return Array.from(stations, id => {
    const a = measure(depth, id, 0);
    const b = measure(snowfall, id, 12); // 3, 6, 12 and then 24 hours; four fields per period.
    const extra = Object.fromEntries(files.filter(f => f.kind !== "snc").map(f => [f.kind, f.rows?.get(id) ?? null]));
    return [id, a.value, a.quality, b.value, b.quality, a.status, b.status, JSON.stringify(extra)];
  });
}
