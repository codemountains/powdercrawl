// WMO identifiers and launch coordinates from JMA's high-resolution BUFR soundings.
// "number" is ii in IUKCii / IUSCii RJTD. These are not AMeDAS stations.
export const upperAirStations = [
  { wmoId: '47401', number: 60, ja: '稚内', en: 'Wakkanai', latitude: 45.415, longitude: 141.6786 },
  { wmoId: '47412', number: 61, ja: '札幌', en: 'Sapporo', latitude: 43.06, longitude: 141.3286 },
  { wmoId: '47418', number: 62, ja: '釧路', en: 'Kushiro', latitude: 42.9531, longitude: 144.4376 },
  { wmoId: '47582', number: 63, ja: '秋田', en: 'Akita', latitude: 39.7172, longitude: 140.0994 },
  { wmoId: '47600', number: 64, ja: '輪島', en: 'Wajima', latitude: 37.3914, longitude: 136.8953 },
  { wmoId: '47646', number: 65, ja: '館野', en: 'Tateno', latitude: 36.0571, longitude: 140.1267 },
  { wmoId: '47678', number: 66, ja: '八丈島', en: 'Hachijojima', latitude: 33.1222, longitude: 139.7792 },
  { wmoId: '47741', number: 67, ja: '松江', en: 'Matsue', latitude: 35.4578, longitude: 133.066 },
  { wmoId: '47778', number: 68, ja: '潮岬', en: 'Shionomisaki', latitude: 33.4502, longitude: 135.7573 },
  { wmoId: '47807', number: 69, ja: '福岡', en: 'Fukuoka', latitude: 33.5823, longitude: 130.3769 },
  { wmoId: '47827', number: 70, ja: '鹿児島', en: 'Kagoshima', latitude: 31.555, longitude: 130.5486 },
  { wmoId: '47909', number: 71, ja: '名瀬／本茶峠', en: 'Naze', latitude: 28.3933, longitude: 129.5519 },
  { wmoId: '47918', number: 72, ja: '石垣島', en: 'Ishigakijima', latitude: 24.3369, longitude: 124.1647 },
  { wmoId: '47945', number: 73, ja: '南大東島', en: 'Minamidaitojima', latitude: 25.8292, longitude: 131.2286 },
  { wmoId: '47971', number: 74, ja: '父島', en: 'Chichijima', latitude: 27.0922, longitude: 142.1914 },
  { wmoId: '47991', number: 75, ja: '南鳥島', en: 'Minamitorishima', latitude: 24.2894, longitude: 153.9836 },
] as const;
