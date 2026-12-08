// Weather codes in the hourly download: https://www.data.jma.go.jp/risk/obsdl/top/help3.html
const labels: Readonly<Record<number, readonly [string, string]>> = {
  1: ['快晴', 'Clear sky'],
  2: ['晴れ', 'Fair'],
  3: ['薄曇', 'Thin cloud'],
  4: ['曇', 'Cloudy'],
  5: ['煙霧', 'Haze'],
  6: ['砂じん嵐', 'Dust or sandstorm'],
  7: ['地ふぶき', 'Blowing snow'],
  8: ['霧', 'Fog'],
  9: ['霧雨', 'Drizzle'],
  10: ['雨', 'Rain'],
  11: ['みぞれ', 'Rain and snow'],
  12: ['雪', 'Snow'],
  13: ['あられ', 'Graupel'],
  14: ['ひょう', 'Hail'],
  15: ['雷', 'Thunder'],
  16: ['しゅう雨または止み間のある雨', 'Rain showers or intermittent rain'],
  17: ['着氷性の雨', 'Freezing rain'],
  18: ['着氷性の霧雨', 'Freezing drizzle'],
  19: ['しゅう雪または止み間のある雪', 'Snow showers or intermittent snow'],
  22: ['霧雪', 'Snow grains'],
  23: ['凍雨', 'Ice pellets'],
  24: ['細氷', 'Diamond dust'],
  28: ['もや', 'Mist'],
  101: ['降水またはしゅう雨性の降水', 'Precipitation or showers'],
};

export function obsdlWeatherLabel(code: number, lang: 'ja' | 'en'): string | null {
  return labels[code]?.[lang === 'ja' ? 0 : 1] ?? null;
}
