import { cardCss, cardHtml } from '../../avalanche/card';
import { expiryWatcher } from '../../avalanche/expiry';
import {
  avalancheCardId,
  avalanchePath,
  parseSelection,
  type SearchResult,
  type Selection,
  search,
} from '../../avalanche/service';
import type { Env } from '../../env';
import { type Locale, localPath, type Page, translator } from '../model';
import { escapeHtml as esc } from '../render/html';
import { type Format, pageResponse } from '../respond';

const css =
  cardCss +
  `
.avalanche{display:grid;grid-template-columns:minmax(0,1fr) minmax(16rem,20rem);gap:clamp(2rem,5vw,4rem);margin-top:2rem}
.avalanche aside{align-self:start;padding-left:1.6rem;border-left:1px solid var(--line)}
.avalanche aside h2{font-size:1.1rem;font-weight:600;color:var(--deep)}
.avalanche .nearby-form{margin:.9rem 0;gap:.5rem}
.avalanche .nearby-form label{flex-basis:6rem}
.avalanche .nearby-form input{margin-top:.15rem}
.avalanche .nearby-form button{padding-inline:.85rem}
.avalanche .nearby-form button,.avalanche summary{font-size:.9rem}
.avalanche summary{color:var(--accent);cursor:pointer}
@media(max-width:47.99rem){.avalanche{grid-template-columns:minmax(0,1fr);margin-top:1.5rem}.avalanche aside{padding:1rem 0 0;border:0;border-top:1px solid var(--line)}}
`;

function controls(input: Selection, result: SearchResult | undefined, lang: Locale) {
  const t = translator(lang);
  const path = localPath(avalanchePath, lang);
  const region = t('発表区域名', 'Bulletin region');
  const place = t('山名・スキー場名', 'Mountain or ski resort');
  const button = `<button>${t('検索', 'Search')}</button>`;
  const field = (name: 'query' | 'region', label: string, placeholder: string) => `
    <form class="nearby-form" role="search" aria-label="${label}" action="${path}">
      <label>${label}<input type="search" name="${name}" required value="${esc(input[name] ?? '')}" placeholder="${placeholder}"></label>
      ${button}
    </form>`;
  return `<aside><h2>${t('発表区域を探す', 'Find a region')}</h2>
    ${field('region', region, t('白馬', 'Hakuba'))}
    ${field('query', place, '白馬岳')}
    <details${input.latitude !== undefined ? ' open' : ''}>
      <summary>${t('緯度・経度から探す', 'Search by coordinates')}</summary>
      <form class="nearby-form" action="${path}">
        <label>${t('緯度', 'Latitude')}<input type="number" name="latitude" required min="-90" max="90" step="any" value="${input.latitude ?? ''}"></label>
        <label>${t('経度', 'Longitude')}<input type="number" name="longitude" required min="-180" max="180" step="any" value="${input.longitude ?? ''}"></label>
        ${button}
      </form>
    </details>
    ${result?.status === 'regions' ? '' : `<p><a href="${path}">${t('発表区域の一覧へ', 'Browse all regions')}</a></p>`}
  </aside>`;
}

// A page restored from history or a suspended tab must not reuse the earlier assessment.
// Never show the ratings until the browser can enforce the cutoff. Cap a slow device clock
// by the remaining lifetime at the server, less time since the navigation started.
const expiryScript = `<script>
(()=>{
  ${expiryWatcher}
  const box=document.getElementById('jan-current');
  const expired=document.getElementById('jan-expired');
  const end=Number(box.dataset.end);
  const left=Math.min(end-Date.now(),end-Number(box.dataset.served)-performance.now());
  let stopWatching;
  function clear(){
    stopWatching?.();
    box.hidden=true;
    box.replaceChildren();
    expired.hidden=false;
  }
  if(!(left>0))return clear();
  stopWatching=watchExpiry(end,left,clear);
  box.hidden=false;
  addEventListener('pagehide',clear);
  addEventListener('pageshow',event=>{if(event.persisted)location.reload()});
  document.addEventListener('visibilitychange',()=>{
    if(document.hidden)clear();
    else if(box.hidden)location.reload();
  });
})();
</script>`;

function view(result: SearchResult, lang: Locale) {
  const t = translator(lang);
  const { place, bulletin } = result;
  let card = cardHtml(result, lang);
  if (result.status === 'ok' && bulletin) {
    card = `<div hidden id="jan-current" data-end="${Date.parse(bulletin.expires_at)}" data-served="${Date.now()}">${card}</div>
      <p hidden id="jan-expired" role="status">${t('この発表の有効期限が切れました。', 'This bulletin has expired.')} <a href="${esc(result.url)}">${t('最新の発表を確認する', 'Check for a new bulletin')}</a></p>
      <noscript><a href="${esc(t(bulletin.url_ja, bulletin.url_en))}">${t('日本雪崩ネットワーク（JAN）の雪崩情報を確認する', 'View the Japan Avalanche Network (JAN) bulletin')}</a></noscript>
      ${expiryScript}`;
  }
  if (place?.kind === 'ski_resort') {
    const point = place.point === 'upper' ? 'base' : 'upper';
    const href = localPath(avalanchePath, lang) + '?' + new URLSearchParams({ place_id: place.id, point });
    card += `<p><a href="${esc(href)}">${point === 'base' ? t('山麓の位置で調べる', 'Use the base location') : t('上部の位置で調べる', 'Use the upper slope location')}</a></p>`;
  }
  return card;
}

export async function avalanchePage(env: Env, request: Request, lang: Locale, format: Format): Promise<Response> {
  const t = translator(lang);
  const url = new URL(request.url);
  const page: Page = {
    title: t('雪崩情報', 'Backcountry avalanche information'),
    description: t(
      '日本雪崩ネットワーク（JAN）が発表する雪崩情報を地域ごとに確認できます。',
      'Find the Japan Avalanche Network (JAN) bulletin for a mountain region.',
    ),
    sections: [],
  };
  let input: Selection = {};
  let result: SearchResult | undefined;
  try {
    input = parseSelection(url.searchParams);
    result = await search(env, url.origin, lang, input);
    // Link to the resolved region instead of copying the visitor's coordinates into metadata.
    if (result.coordinates) url.search = new URL(result.url).search;
    if (result.status === 'unavailable') page.status = 503;
    if (format === 'markdown') {
      page.description = t(
        '最新の雪崩危険度は次の Web ページでご確認ください。',
        'Open the web page below to check current avalanche danger ratings.',
      );
    }
  } catch (error) {
    if (!(error instanceof RangeError)) throw error;
    url.search = '';
    input = {};
    page.status = 400;
    page.description = t('検索条件を確認してください。', 'Check your search criteria.');
  }
  if (format === 'html') {
    const information = result
      ? view(result, lang)
      : `<p>${t('発表区域、山・スキー場、緯度・経度のいずれかで検索してください。', 'Search by region, mountain, ski resort or a pair of coordinates.')}</p>`;
    const region = result?.region;
    page.avalanche = {
      css,
      html: `<div class="avalanche"><div id="${avalancheCardId}">${information}</div>${controls(input, result, lang)}</div>`,
      // Clients can keep link previews after a bulletin expires. Only identify the region.
      preview: region && {
        title: t(`${region.name}の雪崩情報`, `Avalanche information for ${region.name}`),
        description: t(
          `日本雪崩ネットワーク（JAN）が発表する${region.name}の雪崩危険度を確認できます。対象は山岳域（バックカントリー）です。`,
          `Check backcountry avalanche danger ratings for ${region.name} from the Japan Avalanche Network (JAN).`,
        ),
        url: region.url,
      },
    };
  }
  // Revalidate against JAN rather than reusing a client's copy via If-None-Match.
  const response = await pageResponse(page, {
    env,
    path: avalanchePath,
    url,
    lang,
    format,
    request: new Request(url),
    status: page.status,
  });
  response.headers.delete('ETag');
  response.headers.set('Cache-Control', 'no-store');
  response.headers.set('Referrer-Policy', 'no-referrer');
  response.headers.set('X-Robots-Tag', 'noindex, noarchive, nosnippet');
  return response;
}
