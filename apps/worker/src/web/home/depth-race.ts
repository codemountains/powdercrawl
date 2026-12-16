import { icon } from '../render/icons';

// Illustrative snow depths on the same day as the Chubu chat, in descending order at the first frame.
const times = ['Day 1 07:00', 'Day 1 13:00', 'Day 1 19:00', 'Day 2 01:00', 'Day 2 07:00'];
const stations = [
  { name: 'Nozawa Onsen', depths: [139, 140, 146, 153, 182] },
  { name: 'Tsunan', depths: [126, 135, 158, 172, 175] },
  { name: 'Hakuba', depths: [120, 144, 150, 149, 172] },
  { name: 'Sumon', depths: [103, 107, 115, 121, 127] },
  { name: 'Otari', depths: [91, 110, 112, 115, 134] },
];

export function renderDepthRace() {
  const rows = stations
    .map(
      ({ name, depths }) =>
        `<li data-depths="${depths.join(',')}">
          <div class="depth-reading">
            <span>${name}</span>
            <div class="depth-bar" style="--cm:${depths[0]}"><strong><span>${depths[0]}</span> cm</strong></div>
          </div>
        </li>`,
    )
    .join('');
  return `<div class="depth-race" data-nosnippet lang="en">
    <div class="depth-window">
      <div class="depth-chart" role="img" aria-labelledby="depth-title" aria-describedby="depth-sample">
        <div class="depth-caption">
          <span id="depth-title">Snow depth (cm)</span>
          <span class="depth-time">${icon('clock')}<span data-times="${times.join(',')}">${times[0]}</span> JST</span>
        </div>
        <ol>${rows}</ol>
      </div>
      <div class="sample-controls">
        <small class="sample-label" id="depth-sample">SAMPLE DATA</small>
        <button type="button" data-depth-pause hidden aria-label="Pause snow depth animation" title="Pause snow depth animation">${icon('pause')}${icon('play')}</button>
      </div>
    </div>
  </div>`;
}
