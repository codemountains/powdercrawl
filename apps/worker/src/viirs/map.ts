import { placeSources } from '@powdercrawl/snow-data/query';
import type { Locale } from '../web/model';
import { escapeHtml } from '../web/render/html';
import { icon } from '../web/render/icons';
import { snowCoverDoi } from './service';

// MCP Apps can cache the document. The host supplies the selection after initialization.
export function snowCoverMap(origin: string, lang: Locale, app: boolean) {
  const assets = escapeHtml(origin) + '/viirs/';
  return `<link rel="stylesheet" href="${assets}maplibre/maplibre-gl.css">
<link rel="stylesheet" href="${assets}map.css">
<div class="viirs-unavailable" role="status" hidden></div>
<div class="viirs" lang="${lang}"${app ? ' data-app' : ''} hidden>
  <div class="viirs-tools">
    <div class="viirs-search">
      ${icon('search')}
      <input type="search" role="combobox" autocomplete="off" spellcheck="false" aria-autocomplete="list" aria-controls="viirs-places" aria-expanded="false">
      <div id="viirs-places" role="listbox" hidden></div>
      <div role="status"></div>
    </div>
    <label><span></span><select name="date"></select></label>
    <button type="button"></button>
  </div>
  <div class="viirs-map"></div>
  <div class="viirs-warning" role="alert" hidden></div>
  <ul class="viirs-key">
    <li class="viirs-today"></li>
    <li class="viirs-earlier"></li>
    <li class="viirs-clear"></li>
    <li class="viirs-water"></li>
    <li class="viirs-missing"></li>
  </ul>
  <div class="viirs-result" role="status"></div>
  <div class="viirs-credit"><a href="${snowCoverDoi}" target="_blank" rel="noopener noreferrer">NASA NSIDC DAAC · NOAA-20 VIIRS VJ110A1F V2</a> · 375&nbsp;m<span></span>
    · <a href="${placeSources.mountain}" target="_blank" rel="noopener noreferrer">MountainSet JP</a> / <a href="${placeSources.ski_resort}" target="_blank" rel="noopener noreferrer">Powdercrawl</a> · <a href="${placeSources.license}" target="_blank" rel="noopener noreferrer">CC BY 4.0</a>
  </div>
</div>
<script type="module" src="${assets}map.js"></script>`;
}
