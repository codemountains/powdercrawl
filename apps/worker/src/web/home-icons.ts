const paths = {
  copy: '<rect x="8" y="8" width="12" height="13" rx="2"/><path d="M15 8V5a2 2 0 0 0-2-2H5a2 2 0 0 0-2 2v9a2 2 0 0 0 2 2h3"/>',
  terminal: '<rect x="2.5" y="4.5" width="19" height="15" rx="2.5"/><path d="m6.5 9 3 3-3 3m6 0h4"/>',
  globe: '<circle cx="12" cy="12" r="9"/><ellipse cx="12" cy="12" rx="4" ry="9"/><path d="M3 12h18"/>',
  search: '<circle cx="10.5" cy="10.5" r="7"/><path d="m15.5 15.5 5 5"/>',
  forward: '<path d="M4 12h15m-6-6 6 6-6 6"/>',
  chevron: '<path d="m6 9 6 6 6-6"/>',
  pause: '<path d="M8 5v14m8-14v14" stroke-width="2.5"/>',
  play: '<path d="m8 5 10 7-10 7z"/>',
  add: '<path d="M5 12h14m-7-7v14"/>',
  mic: '<rect x="9" y="3" width="6" height="12" rx="3"/><path d="M5 11a7 7 0 0 0 14 0m-7 7v3"/>',
  voice: '<path d="M4 10v4m4-8v12m4-15v18m4-14v10m4-7v4"/>',
  send: '<path d="M12 19V5m-6 6 6-6 6 6"/>',
}

export function homeIcon(name: keyof typeof paths) {
  return '<svg class="icon" aria-hidden="true" width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.65" stroke-linecap="round" stroke-linejoin="round">' + paths[name] + '</svg>'
}
