'use strict';

// The settings window's icons: drawn here on a 24 px grid, 1.6 px round strokes, no files and no
// fonts to load. `p` are stroked paths, `f` filled ones. icon(name) makes the <svg>.
const ICONS = (() => {
  // A rounded rectangle and a circle as path data.
  const R = (x, y, w, h, r = 1.5) => `M${x + r} ${y}h${w - 2 * r}a${r} ${r} 0 0 1 ${r} ${r}v${h - 2 * r}a${r} ${r} 0 0 1 -${r} ${r}h-${w - 2 * r}a${r} ${r} 0 0 1 -${r} -${r}v-${h - 2 * r}a${r} ${r} 0 0 1 ${r} -${r}z`;
  const C = (cx, cy, r) => `M${cx - r} ${cy}a${r} ${r} 0 1 0 ${2 * r} 0a${r} ${r} 0 1 0 -${2 * r} 0z`;
  return {
    // views
    library: { p: [R(3.5, 3.5, 7, 7), R(13.5, 3.5, 7, 7), R(3.5, 13.5, 7, 7), R(13.5, 13.5, 7, 7)] },
    colors: { p: [C(12, 8.6, 4.6), C(7.9, 15.2, 4.6), C(16.1, 15.2, 4.6)] },
    look: { p: ['M4 7h8.5M17.5 7H20M4 12h2.5M11.5 12H20M4 17h10.5M19.5 17h.5', C(15, 7, 2.3), C(9, 12, 2.3), C(17, 17, 2.3)] },
    sound: { p: ['M4 10v4M8 6.5v11M12 3.5v17M16 7.5v9M20 10v4'] },
    playlist: { p: ['M4 6.5h16M4 12h9.5M4 17.5h9.5'], f: ['M16.5 13.2v6.6l5-3.3z'] },
    performance: { p: ['M5.2 18a8.5 8.5 0 1 1 13.6 0', 'M12 13.5l4-5.2'], f: [C(12, 13.5, 1.5)] },
    system: { p: [R(3, 4.5, 18, 12, 2), 'M8.5 20h7M12 16.5V20'] },
    about: { p: [C(12, 12, 8.5), 'M12 11v5.2M12 7.7v.1'] },
    // actions
    search: { p: [C(10.5, 10.5, 6.2), 'M15.2 15.2L20 20'] },
    star: { p: ['M12 3.8l2.5 5.2 5.7.8-4.1 4 1 5.7-5.1-2.7-5.1 2.7 1-5.7-4.1-4 5.7-.8z'] },
    more: { f: [C(5.5, 12, 1.5), C(12, 12, 1.5), C(18.5, 12, 1.5)] },
    plus: { p: ['M12 5v14M5 12h14'] },
    check: { p: ['M5 12.5l4.5 4.5L19 7.5'] },
    close: { p: ['M6.5 6.5l11 11M17.5 6.5l-11 11'] },
    play: { f: ['M8 5.2v13.6a.6.6 0 0 0 .9.5l10.6-6.8a.6.6 0 0 0 0-1L8.9 4.7a.6.6 0 0 0-.9.5z'] },
    pause: { f: [R(6.8, 5, 3.6, 14, 1), R(13.6, 5, 3.6, 14, 1)] },
    prev: { p: ['M6.5 6v12'], f: ['M18.5 6.4v11.2a.6.6 0 0 1-.9.5L9 12.5a.6.6 0 0 1 0-1l8.6-5.6a.6.6 0 0 1 .9.5z'] },
    next: { p: ['M17.5 6v12'], f: ['M5.5 6.4v11.2a.6.6 0 0 0 .9.5l8.6-5.6a.6.6 0 0 0 0-1L6.4 5.9a.6.6 0 0 0-.9.5z'] },
    shuffle: { p: ['M3 7h3.2c2 0 3.3.9 4.4 2.7l2.6 4.6c1.1 1.8 2.4 2.7 4.4 2.7H21M3 17h3.2c1.5 0 2.6-.5 3.5-1.5M14.3 8.5c.9-1 2-1.5 3.3-1.5H21M18.5 4.5L21 7l-2.5 2.5M18.5 14.5L21 17l-2.5 2.5'] },
    folder: { p: ['M3.5 7.5A1.5 1.5 0 0 1 5 6h4l2 2.5h8a1.5 1.5 0 0 1 1.5 1.5v7.5A1.5 1.5 0 0 1 19 19H5a1.5 1.5 0 0 1-1.5-1.5z'] },
    trash: { p: ['M4.5 7h15M9.5 7V5.2A1.2 1.2 0 0 1 10.7 4h2.6a1.2 1.2 0 0 1 1.2 1.2V7M6.5 7l.8 11.6A1.5 1.5 0 0 0 8.8 20h6.4a1.5 1.5 0 0 0 1.5-1.4L17.5 7M10 11v5M14 11v5'] },
    edit: { p: ['M4.5 19.5l1-4.2L16.1 4.7a1.8 1.8 0 0 1 2.6 0l.6.6a1.8 1.8 0 0 1 0 2.6L8.7 18.5zM14.3 6.5l3.2 3.2'] },
    copy: { p: [R(8.5, 8.5, 11.5, 11.5, 2), 'M5.5 15.5H5A1.5 1.5 0 0 1 3.5 14V5A1.5 1.5 0 0 1 5 3.5h9A1.5 1.5 0 0 1 15.5 5v.5'] },
    reload: { p: ['M19.5 12a7.5 7.5 0 1 1-2.5-5.6M19.5 4.5v4.4h-4.4'] },
    reset: { p: ['M4.5 12a7.5 7.5 0 1 0 2.5-5.6M4.5 4.5v4.4h4.4'] },
    export: { p: ['M12 15V4.5M8 8.5l4-4 4 4M4.5 14.5V18A1.5 1.5 0 0 0 6 19.5h12a1.5 1.5 0 0 0 1.5-1.5v-3.5'] },
    import: { p: ['M12 4.5V15M8 11l4 4 4-4M4.5 14.5V18A1.5 1.5 0 0 0 6 19.5h12a1.5 1.5 0 0 0 1.5-1.5v-3.5'] },
    camera: { p: ['M4 8.5A1.5 1.5 0 0 1 5.5 7h2.2L9 4.8h6L16.3 7h2.2A1.5 1.5 0 0 1 20 8.5v9a1.5 1.5 0 0 1-1.5 1.5h-13A1.5 1.5 0 0 1 4 17.5z', C(12, 12.8, 3.2)] },
    book: { p: ['M5 19V5.5a2 2 0 0 1 2-2h12V17H7a2 2 0 0 0 0 4h12M9 8h6'] },
    link: { p: ['M10 14a4 4 0 0 0 5.7 0l3-3A4 4 0 0 0 13 5.3l-1 1M14 10a4 4 0 0 0-5.7 0l-3 3a4 4 0 0 0 5.7 5.7l1-1'] },
    power: { p: ['M12 3.5v8M6.7 6.8a7.5 7.5 0 1 0 10.6 0'] },
    external: { p: ['M14 4.5h5.5V10M19.5 4.5L11 13M17.5 14v4a1.5 1.5 0 0 1-1.5 1.5H6A1.5 1.5 0 0 1 4.5 18V8A1.5 1.5 0 0 1 6 6.5h4'] },
    chevron: { p: ['M6.5 9.5L12 15l5.5-5.5'] },
    'chevron-right': { p: ['M9.5 6.5L15 12l-5.5 5.5'] },
    // kinds of wallpaper
    scene: { p: ['M12 3.5l7.5 4.2v8.6L12 20.5l-7.5-4.2V7.7zM4.5 7.7L12 12l7.5-4.3M12 12v8.5'] },
    video: { p: [R(3.5, 5, 17, 14, 2), 'M10.2 9.3v5.4l4.6-2.7z'] },
    image: { p: [R(3.5, 4.5, 17, 15, 2), C(8.6, 9.6, 1.5), 'M4 17l4.5-4.5 3.5 3.5 3-3 5 5'] },
    web: { p: [C(12, 12, 8.5), 'M3.5 12h17M12 3.5c2.5 2.6 3.7 5.4 3.7 8.5s-1.2 5.9-3.7 8.5c-2.5-2.6-3.7-5.4-3.7-8.5S9.500 6.100 12 3.500z'] },
    portrait: { p: [C(12, 8.6, 3.7), 'M4.800 20c.8-3.600 3.600-5.500 7.200-5.500s6.400 1.900 7.200 5.500'] },
    // states
    alert: { p: ['M12 4.500l8.500 14.500h-17zM12 10v4.200M12 16.900v.1'] },
    info: { p: [C(12, 12, 8.5), 'M12 11v5.200M12 7.700v.1'] },
    ok: { p: [C(12, 12, 8.5), 'M8 12.300l2.700 2.700L16 9.500'] },
    battery: { p: [R(3, 8, 16, 8, 2), 'M21.500 11v2M6.500 11v2'] },
    offline: { p: ['M4 9.500a12 12 0 0 1 16 0M7 13a7.500 7.500 0 0 1 10 0M4 4l16 16'], f: [C(12, 17, 1.4)] },
  };
})();

const SVG_NS = 'http://www.w3.org/2000/svg';

function icon(name, className) {
  const def = ICONS[name] || ICONS.info;
  const svg = document.createElementNS(SVG_NS, 'svg');
  svg.setAttribute('viewBox', '0 0 24 24');
  svg.setAttribute('class', `ico${className ? ` ${className}` : ''}`);
  svg.setAttribute('aria-hidden', 'true');
  svg.setAttribute('focusable', 'false');
  for (const d of def.p || []) {
    const path = document.createElementNS(SVG_NS, 'path');
    path.setAttribute('d', d);
    path.setAttribute('class', 'ico-line');
    svg.appendChild(path);
  }
  for (const d of def.f || []) {
    const path = document.createElementNS(SVG_NS, 'path');
    path.setAttribute('d', d);
    path.setAttribute('class', 'ico-fill');
    svg.appendChild(path);
  }
  return svg;
}

// <i data-icon="name"></i> in index.html becomes the icon.
function placeIcons(scope) {
  for (const slot of (scope || document).querySelectorAll('i[data-icon]')) slot.replaceWith(icon(slot.dataset.icon, slot.className));
}
