import { jstTime } from '../web/data-format';
import { type Locale, translator } from '../web/model';
import { originLabel, placeSource } from '../web/place-format';
import { escapeHtml as esc, renderCell } from '../web/render/html';
import { icon } from '../web/render/icons';
import { levelName } from './provider';
import type { SearchResult } from './service';

// The Web page and the sandboxed MCP App share this self-contained view.
export const cardCss = `
.jan{font:1rem/1.6 var(--display,system-ui,sans-serif);color:var(--ink,inherit);overflow-wrap:anywhere}
.jan h2{font-size:1.3rem;line-height:1.4;font-weight:600;letter-spacing:-.02em;margin:0 0 .5rem;color:var(--deep,inherit)}
.jan p{margin:.45rem 0;font-size:.9rem}
.jan a{color:var(--accent,light-dark(#116582,#79cce7));text-underline-offset:.2em}
.jan small,.jan .jan-time{display:block;color:var(--muted,light-dark(#555f68,#a6b5bf));font-size:.83rem}
.jan .jan-time{display:flex;flex-wrap:wrap;gap:.15rem 1.2rem;font-variant-numeric:tabular-nums}
.jan table{width:100%;border-collapse:collapse;margin:.9rem 0}
.jan table tbody tr,.jan th{background:none}
.jan th,.jan td{border-block:1px solid var(--line,light-dark(#d8e0e4,#42535f));padding:.6rem 0;text-align:left;vertical-align:middle;font-size:.95rem}
.jan th{font-weight:500;white-space:normal;width:46%}
.jan-band{display:inline-flex;flex-wrap:wrap;align-items:center;gap:.2rem .45rem}
.jan-band span{padding:.08rem .4rem;border:1px solid var(--line,light-dark(#d8e0e4,#42535f));border-radius:.35rem;background:light-dark(#f3f6f8,#25323b);color:var(--muted,light-dark(#555f68,#a6b5bf));font-size:.78rem;line-height:1.4;white-space:nowrap}
.jan td{padding-left:.5rem;font-weight:600}
.jan td span{display:flex;align-items:center;gap:.65rem}
.jan td b{display:grid;place-items:center;flex:none;width:2.1rem;height:2.1rem;border-radius:.3rem;box-shadow:0 0 0 1px light-dark(#0002,#fff4) inset;font-size:1.15rem;line-height:1;color:#111;forced-color-adjust:none;print-color-adjust:exact}
.jan .jan-more{display:inline-flex;align-items:center;gap:.15rem;font-size:1rem;font-weight:600;margin-bottom:.4rem}
.jan ul{padding:0;margin:.85rem 0;list-style:none}
.jan li{padding:.6rem 0;border-top:1px solid var(--line,light-dark(#d8e0e4,#42535f))}
.jan li a{font-weight:500}
.jan li:last-child{border-bottom:1px solid var(--line,light-dark(#d8e0e4,#42535f))}
`;

function location(result: SearchResult, lang: Locale) {
  const { place, coordinates } = result;
  if (place)
    return `<p>${esc(place.name)} · ${esc(originLabel(place, lang))} · ${place.latitude}, ${place.longitude}</p>`;
  if (coordinates) return `<p>${coordinates.latitude}, ${coordinates.longitude}</p>`;
  return '';
}

function choices(result: SearchResult, lang: Locale) {
  const t = translator(lang);
  const headings = {
    regions: t('発表区域を選ぶ', 'Choose a bulletin region'),
    candidates: t('地点を選ぶ', 'Choose a location'),
    ambiguous: t('発表区域を確認してください', 'Check the bulletin region'),
    not_found: t('該当する区域や地点が見つかりません。', 'No matching region or location.'),
    outside: t('この地点は発表区域外です。', 'This location is outside the bulletin regions.'),
    unavailable: t('情報を取得できませんでした。', 'Could not retrieve avalanche information.'),
    no_bulletin: t('現在、有効な発表はありません。', 'No current bulletin.'),
    ok: t('現在、有効な発表はありません。', 'No current bulletin.'),
  };
  const { status, region, regions, candidates, nextUrl } = result;
  const names = candidates.map(
    (place) => `<li><a href="${esc(place.url)}">${esc(place.name)}</a>
    <small>${esc(place.location)} · ${esc(originLabel(place, lang))}${place.elevation === null ? '' : ' · ' + place.elevation + ' m'} · ${place.latitude}, ${place.longitude}</small></li>`,
  );
  if (status !== 'ok' && status !== 'no_bulletin') {
    for (const area of regions) names.push(`<li><a href="${esc(area.url)}">${esc(area.name)}</a></li>`);
  }
  return `<h2>${region ? esc(region.name) : headings[status]}</h2>
    ${location(result, lang)}
    ${region ? '<p>' + headings[status] + '</p>' : ''}
    ${status === 'ambiguous' && (result.place || result.coordinates) ? '<p>' + t('区域の境界上、または複数の区域に含まれる地点です。', 'This point lies on a boundary or in overlapping regions.') + '</p>' : ''}
    ${names.length ? '<ul>' + names.join('') + '</ul>' : ''}
    ${nextUrl ? `<a href="${esc(nextUrl)}">${t('次の候補', 'Next matches')}</a>` : ''}`;
}

function bulletin(result: SearchResult, lang: Locale) {
  const { region, bulletin: info } = result;
  if (result.status !== 'ok' || !region || !info || !(Date.now() < Date.parse(info.expires_at)))
    return choices(result, lang);
  const t = translator(lang);
  const band = (ja: string, en: string) => t(`<span class="jan-band">${ja} <span lang="en">${en}</span></span>`, en);
  const row = (label: string, { level, color }: typeof info.alpine) =>
    `<tr><th scope="row">${label}</th><td><span><b style="background:${esc(color)}${level === 5 ? ';color:white' : ''}">${level ?? ''}</b>${levelName(level, lang)}</span></td></tr>`;
  return `<h2>${esc(region.name)} · ${t('雪崩危険度', 'Avalanche danger')}</h2>
    ${location(result, lang)}
    <p class="jan-time">
      <span>${t('発表', 'Issued')} <time datetime="${esc(info.announced_at)}">${jstTime(info.announced_at)} JST</time></span>
      <span>${t('有効期限', 'Expires')} <time datetime="${esc(info.expires_at)}">${jstTime(info.expires_at).slice(11, 16)} JST</time></span>
    </p>
    <table aria-label="${t('標高帯ごとの雪崩危険度', 'Avalanche danger by elevation band')}"><tbody>
      ${row(band('アルパイン', 'Alpine'), info.alpine)}
      ${row(band('森林限界', 'Treeline'), info.treeline)}
      ${row(band('森林帯', 'Below Treeline'), info.below_treeline)}
    </tbody></table>
    <a class="jan-more" href="${esc(t(info.url_ja, info.url_en))}" target="_blank" rel="noopener noreferrer">${t('JAN の雪崩情報で詳細を確認する', 'Read the full JAN bulletin')}${icon('external')}</a>
    <p>${t('この危険度は雪崩情報の一部です。必ず詳細をご確認ください。', 'These ratings are only part of the avalanche bulletin. Please read the full bulletin.')}</p>
    <p>${t('対象は山岳域（バックカントリー）です。スキー場内の危険度を示すものではありません。発表時点の積雪と雪崩の状況を評価したもので、今後の雪崩の発生を予測・保証するものではありません。', 'These ratings cover the backcountry and do not apply inside ski resorts. They describe snow and avalanche conditions at the time of issue. They cannot predict or guarantee whether an avalanche will occur.')}</p>`;
}

export function cardHtml(result: SearchResult, lang: Locale): string {
  const t = translator(lang);
  const credits =
    result.place || result.candidates.length
      ? `<small>${t('地点情報', 'Place data')} · ${renderCell(placeSource(lang, result.place), lang)}</small>`
      : '';
  return `<article class="jan" lang="${lang}">${bulletin(result, lang)}
    <small>${t('雪崩情報の出典　日本雪崩ネットワーク（JAN）', 'Avalanche information · Japan Avalanche Network (JAN) · <span lang="ja">日本雪崩ネットワーク（JAN）</span>')}</small>${credits}</article>`;
}
