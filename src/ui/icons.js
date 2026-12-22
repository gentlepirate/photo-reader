/** 内联 SVG 图标集（stroke 风格，currentColor）。 */
const PATHS = {
  camera: '<path d="M4 8.5A2.5 2.5 0 0 1 6.5 6h1.2l1-1.6h6.6l1 1.6h1.2A2.5 2.5 0 0 1 20 8.5v8A2.5 2.5 0 0 1 17.5 19h-11A2.5 2.5 0 0 1 4 16.5z"/><circle cx="12" cy="12.4" r="3.4"/>',
  gallery: '<rect x="3" y="4" width="18" height="16" rx="3"/><circle cx="8.5" cy="9.5" r="1.6"/><path d="M4 17l4.6-4.4 3.4 3.2 2.6-2.4L20 17.5"/>',
  book: '<path d="M4 5.5A2.5 2.5 0 0 1 6.5 3H20v15.5H6.5A2.5 2.5 0 0 0 4 21z"/><path d="M4 18.5A2.5 2.5 0 0 1 6.5 16H20"/><path d="M8.5 7.5h7M8.5 11h5"/>',
  clock: '<circle cx="12" cy="12" r="9"/><path d="M12 7v5.2l3.4 2"/>',
  settings: '<circle cx="12" cy="12" r="3.1"/><path d="M19.4 13.5a7.7 7.7 0 0 0 0-3l1.7-1.3-1.9-3.3-2 .8a7.6 7.6 0 0 0-2.6-1.5L14.2 3h-3.8l-.4 2.2a7.6 7.6 0 0 0-2.6 1.5l-2-.8-1.9 3.3 1.7 1.3a7.7 7.7 0 0 0 0 3l-1.7 1.3 1.9 3.3 2-.8a7.6 7.6 0 0 0 2.6 1.5l.4 2.2h3.8l.4-2.2a7.6 7.6 0 0 0 2.6-1.5l2 .8 1.9-3.3z"/>',
  play: '<path d="M8 5.5v13l11-6.5z" fill="currentColor" stroke="none"/>',
  pause: '<rect x="6.5" y="5" width="4" height="14" rx="1.2" fill="currentColor" stroke="none"/><rect x="13.5" y="5" width="4" height="14" rx="1.2" fill="currentColor" stroke="none"/>',
  restart: '<path d="M4.5 12a7.5 7.5 0 1 0 2.2-5.3L4 9"/><path d="M4 4.5V9h4.5"/>',
  skipBack: '<path d="M11 6l-5.5 6 5.5 6z" fill="currentColor" stroke="none"/><path d="M18.5 6L13 12l5.5 6z" fill="currentColor" stroke="none"/>',
  skipForward: '<path d="M13 6l5.5 6-5.5 6z" fill="currentColor" stroke="none"/><path d="M5.5 6L11 12l-5.5 6z" fill="currentColor" stroke="none"/>',
  trash: '<path d="M4 7h16"/><path d="M9.5 7V4.8h5V7"/><path d="M6.5 7l.9 12.2h9.2L17.5 7"/><path d="M10 11v5M14 11v5"/>',
  back: '<path d="M15 5l-7 7 7 7"/>',
  check: '<path d="M5 12.5l4.6 4.5L19 7.5"/>',
  alert: '<path d="M12 4.5l9 15.5H3z"/><path d="M12 10v4.5"/><circle cx="12" cy="17.2" r=".9" fill="currentColor" stroke="none"/>',
  spark: '<path d="M12 3l1.8 5.4L19 10l-5.2 1.6L12 17l-1.8-5.4L5 10l5.2-1.6z"/><path d="M18.5 15.5l.8 2.2 2.2.8-2.2.8-.8 2.2-.8-2.2-2.2-.8 2.2-.8z"/>',
  chevronRight: '<path d="M9 5l7 7-7 7"/>',
  refresh: '<path d="M19.5 12a7.5 7.5 0 1 1-2.2-5.3L19.5 9"/><path d="M19.5 4.5V9H15"/>',
  eye: '<path d="M2.5 12s3.6-6.5 9.5-6.5S21.5 12 21.5 12s-3.6 6.5-9.5 6.5S2.5 12 2.5 12z"/><circle cx="12" cy="12" r="2.8"/>',
  eyeOff: '<path d="M4 4l16 16"/><path d="M9.9 5.8A9.8 9.8 0 0 1 12 5.5c5.9 0 9.5 6.5 9.5 6.5a17 17 0 0 1-2.7 3.6M6.3 7.4A16.6 16.6 0 0 0 2.5 12s3.6 6.5 9.5 6.5c1.5 0 2.8-.4 4-1"/><path d="M9.9 9.9a3 3 0 0 0 4.2 4.2"/>',
  close: '<path d="M6 6l12 12M18 6L6 18"/>',
  update: '<path d="M12 3.5v11"/><path d="M7.5 10.5L12 15l4.5-4.5"/><path d="M4 16.5v2.3A1.7 1.7 0 0 0 5.7 20.5h12.6a1.7 1.7 0 0 0 1.7-1.7v-2.3"/>',
  key: '<circle cx="8" cy="15" r="3.5"/><path d="M10.6 12.4L19 4"/><path d="M15.5 7.5l2.3 2.3M18 5l2 2"/>',
  volume: '<path d="M4 9.5v5h3.4l4.6 3.8V5.7L7.4 9.5z"/><path d="M15.5 9a4.2 4.2 0 0 1 0 6M18 6.5a7.8 7.8 0 0 1 0 11"/>',
  shield: '<path d="M12 3l7.5 3v5.6c0 4.4-2.9 7.5-7.5 9.4-4.6-1.9-7.5-5-7.5-9.4V6z"/><path d="M8.7 12.2l2.3 2.3 4.3-4.6"/>',
  crop: '<path d="M6.5 3v13.5H20"/><path d="M3 6.5h13.5V20"/>',
  wifi: '<path d="M3.5 9.5a12.5 12.5 0 0 1 17 0"/><path d="M6.5 13a8.2 8.2 0 0 1 11 0"/><path d="M9.5 16.3a3.8 3.8 0 0 1 5 0"/><circle cx="12" cy="19.2" r="1" fill="currentColor" stroke="none"/>',
  plus: '<path d="M12 5v14M5 12h14"/>',
  image: '<rect x="3" y="4" width="18" height="16" rx="3"/><path d="M4 17l4.6-4.4 3.4 3.2 2.6-2.4L20 17.5"/><circle cx="8.5" cy="9.5" r="1.6"/>',
  sun: '<circle cx="12" cy="12" r="4"/><path d="M12 2.5v2M12 19.5v2M4.6 4.6l1.4 1.4M18 18l1.4 1.4M2.5 12h2M19.5 12h2M4.6 19.4L6 18M18 6l1.4-1.4"/>',
  moon: '<path d="M20 14.5A8.5 8.5 0 0 1 9.5 4 8.5 8.5 0 1 0 20 14.5z"/>',
  monitor: '<rect x="3" y="4.5" width="18" height="12" rx="2.5"/><path d="M8 20h8M12 16.5V20"/>'
};

export function icon(name, size = 24, className = '') {
  const body = PATHS[name] || PATHS.spark;
  return '<svg class="icon ' + className + '" width="' + size + '" height="' + size + '" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">' + body + '</svg>';
}
