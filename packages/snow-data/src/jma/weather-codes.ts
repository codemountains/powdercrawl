// Present weather from automatic observation, with the Japanese and English labels on JMA's AMeDAS page
// (https://www.jma.go.jp/bosai/amedas/).
const labels: Readonly<Record<number, readonly [string, string]>> = {
  0: ['晴', 'Clear'],
  1: ['曇', 'Cloudy'],
  2: ['煙霧', 'Haze'],
  3: ['霧', 'Fog'],
  4: ['降水またはしゅう雨性の降水', 'Precipitation or showery precipitation'],
  5: ['霧雨', 'Drizzle'],
  6: ['着氷性の霧雨', 'Freezing drizzle'],
  7: ['雨', 'Rain'],
  8: ['着氷性の雨', 'Freezing rain'],
  9: ['みぞれ', 'Rain and snow mixed'],
  10: ['雪', 'Snow'],
  11: ['凍雨', 'Ice pellets'],
  12: ['霧雪', 'Snow grains'],
  13: ['しゅう雨または止み間のある雨', 'Rain shower or intermittent precipitation'],
  14: ['しゅう雪または止み間のある雪', 'Snow shower or intermittent snow'],
  15: ['ひょう', 'Hail'],
  16: ['雷', 'Thunderstorm'],
};

/** The same page labels code 30 unknown (天気不明) and 31 missing (欠測). Neither reports weather. */
export const noWeatherCodes = [30, 31] as const;

export function weatherLabel(code: number, lang: 'ja' | 'en'): string | null {
  return labels[code]?.[lang === 'ja' ? 0 : 1] ?? null;
}
