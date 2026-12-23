const paths = {
  check: '<path d="m5 12 4 4L19 6"/>',
  copy: '<rect x="8" y="8" width="12" height="13" rx="2"/><path d="M15 8V5a2 2 0 0 0-2-2H5a2 2 0 0 0-2 2v9a2 2 0 0 0 2 2h3"/>',
  languages: '<path d="M2 5h12M8 2v3m4 0c-1 6-5 10-10 12M5 8c1 3 3 5 6 7m0 6 5-12h1l5 12m-9-4h7"/>',
  monitor: '<rect x="2" y="3" width="20" height="14" rx="2"/><path d="M12 17v4m-4 0h8"/>',
  moon: '<path d="M20.8 13.9A9 9 0 0 1 10.1 3.2a9 9 0 1 0 10.7 10.7Z"/>',
  sun: '<circle cx="12" cy="12" r="4"/><path d="M12 2v2m0 16v2M2 12h2m16 0h2M5 5l1.4 1.4m11.2 11.2L19 19M5 19l1.4-1.4M17.6 6.4 19 5"/>',
  search: '<circle cx="10.5" cy="10.5" r="7"/><path d="m15.5 15.5 5 5"/>',
  station:
    '<path d="M12 11v10m-4 0h8M8.5 11.5a5 5 0 0 1 0-7m7 0a5 5 0 0 1 0 7M5.5 14a9 9 0 0 1 0-12m13 0a9 9 0 0 1 0 12"/><circle cx="12" cy="8" r="1.5"/>',
  mountain: '<path d="m2 20 7-14 4 8 2.5-4L22 20ZM6.5 11 9 13l2-3"/>',
  lift: '<path d="m3 5 18-3m-9 1.5V8m0 0v7m-7 0h14"/><rect x="5" y="8" width="14" height="13" rx="4"/>',
  forward: '<path d="M4 12h15m-6-6 6 6-6 6"/>',
  external: '<path d="M7 17 17 7M8 7h9v9"/>',
  chevron: '<path d="m6 9 6 6 6-6"/>',
  pause: '<path d="M8 5v14m8-14v14" stroke-width="2.5"/>',
  play: '<path d="m8 5 10 7-10 7z"/>',
  add: '<path d="M5 12h14m-7-7v14"/>',
  mic: '<rect x="9" y="3" width="6" height="12" rx="3"/><path d="M5 11a7 7 0 0 0 14 0m-7 7v3"/>',
  voice: '<path d="M4 10v4m4-8v12m4-15v18m4-14v10m4-7v4"/>',
  send: '<path d="M12 19V5m-6 6 6-6 6 6"/>',
  clock: '<circle cx="12" cy="12" r="9"/><path d="M12 7v5l3 2"/>',
};

export function icon(name: keyof typeof paths) {
  return (
    '<svg class="icon" aria-hidden="true" width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.65" stroke-linecap="round" stroke-linejoin="round">' +
    paths[name] +
    '</svg>'
  );
}
