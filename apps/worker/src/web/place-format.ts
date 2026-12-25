import { type Place, placeSources } from '@powdercrawl/snow-data/query';
import { type Cell, type Locale, link, translator } from './model';

export function placeSource(lang: Locale, place?: Pick<Place, 'kind'>): Cell {
  const t = translator(lang);
  const mountains = link(t('山岳', 'Mountains'), placeSources.mountain);
  const resorts = link(t('スキー場', 'Ski resorts'), placeSources.ski_resort);
  return {
    kind: 'parts',
    parts: [
      'Powdercrawl · ',
      ...(place ? [place.kind === 'mountain' ? mountains : resorts] : [mountains, ' / ', resorts]),
      ' · ',
      link('CC BY 4.0', placeSources.license),
    ],
  };
}

export function elevation(place: Place) {
  return place.elevation === null ? '—' : place.elevation + ' m';
}

export function originLabel(place: Place, lang: Locale) {
  const t = translator(lang);
  const label = {
    summit: t('山頂', 'Summit'),
    representative: t('代表点', 'Representative point'),
    upper: t('上部', 'Upper slope'),
    base: t('山麓', 'Base'),
  }[place.point];
  return label + (place.estimated ? t('（推定）', ' (estimated)') : '');
}
