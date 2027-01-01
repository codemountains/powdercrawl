import type { Locale } from '../web/model';
import { escapeHtml } from '../web/render/html';
import { icon } from '../web/render/icons';

// The host may reuse the same resource for different requests and languages.
export function weatherMap(origin: string, lang: Locale, app: boolean) {
  const site = escapeHtml(origin);
  return `<link rel="stylesheet" href="${site}/viirs/maplibre/maplibre-gl.css">
<link rel="stylesheet" href="${site}/weather-map/map.css">
<div class="weather-status" role="status" hidden></div>
<div class="weather-map" lang="${lang}"${app ? ' data-app' : ''} hidden>
  <div class="weather-tools">
    <label><span data-label="model"></span><select name="model">
      <option value="icon">ICON</option><option value="ifs">ECMWF IFS</option>
      <option value="gfs">GFS</option><option value="msm">MSM</option>
    </select></label>
    <label><span data-label="layer"></span><select name="layer">
      <option value="snow" data-label="snow"></option><option value="precipitation" data-label="rain"></option>
    </select></label>
    <label><span data-label="temperature"></span><select name="temperature">
      <option value="" data-label="off"></option><option value="850">850 hPa</option><option value="700">700 hPa</option>
    </select></label>
    <label class="weather-check"><input type="checkbox" name="wind"><span data-label="wind"></span></label>
    <label class="weather-check"><input type="checkbox" name="relief" checked><span data-label="relief"></span></label>
  </div>
  <div class="weather-viewport">
    <div class="weather-base"></div>
    <canvas class="weather-field" aria-hidden="true"></canvas>
    <canvas class="weather-wind" aria-hidden="true"></canvas>
    <div class="weather-caption">
      <span class="weather-mode"></span><time></time>
      <span class="weather-metric"></span>
    </div>
    <div class="weather-loading" role="status" data-label="loading" hidden></div>
    <div class="weather-legend"></div>
  </div>
  <div class="weather-transport">
    <button type="button" class="weather-play" aria-pressed="false">${icon('play')}${icon('pause')}</button>
    <div class="weather-scrub">
      <input name="time" type="range" step="1" min="0" max="72">
      <div class="weather-ticks" aria-hidden="true"></div>
    </div>
    <button type="button" class="weather-latest" data-label="latest"></button>
    <select name="speed"><option value="0.5">0.5×</option><option value="1" selected>1×</option><option value="2">2×</option></select>
  </div>
  <div class="weather-warning" role="status" hidden></div>
  <div class="weather-info"></div>
  <div class="weather-credit">
    <a href="https://www.jma.go.jp/bosai/snow/" target="_blank" rel="noopener noreferrer" data-label="jma"></a>
    · <a href="https://maps.gsi.go.jp/development/ichiran.html#hillshademap" target="_blank" rel="noopener noreferrer" data-label="gsi"></a>
    · <a href="https://open-meteo.com/" target="_blank" rel="noopener noreferrer">Open-Meteo</a>
    (<a href="https://creativecommons.org/licenses/by/4.0/" target="_blank" rel="noopener noreferrer">CC BY 4.0</a>)
    · <span data-label="edits"></span>
  </div>
</div>
<script type="module" src="${site}/weather-map/map.js"></script>`;
}
