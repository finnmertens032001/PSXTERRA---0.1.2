/**
 * Cohesive Aqua Retro-Futurism early-desktop SVG icon library.
 * Simple geometric silhouettes with consistent 1.5px stroke weight,
 * ready for reuse across menus, the generator, HUD, and future globe UI.
 */

export type AqIconName =
  | 'globe'
  | 'map'
  | 'compass'
  | 'folder'
  | 'sliders'
  | 'wave'
  | 'river'
  | 'lake'
  | 'pond'
  | 'outline'
  | 'select'
  | 'snow'
  | 'sun'
  | 'cloud'
  | 'thunder'
  | 'flame'
  | 'undo'
  | 'trash'
  | 'check'
  | 'close'
  | 'play'
  | 'save'
  | 'export'
  | 'import'
  | 'search'
  | 'fit'
  | 'layers'
  | 'arrowLeft';

const ICON_PATHS: Record<AqIconName, string> = {
  globe:
    '<circle cx="8" cy="8" r="6"/><ellipse cx="8" cy="8" rx="3" ry="6"/><path d="M2.2 6h11.6M2.2 10h11.6"/>',
  map:
    '<path d="M2 3.5l4-1.5 4 2 4-1.5v10l-4 1.5-4-2-4 1.5z"/><path d="M6 2v10M10 4v10"/>',
  compass:
    '<circle cx="8" cy="8" r="6"/><polygon points="10.8,5.2 9.1,9.1 5.2,10.8 6.9,6.9" fill="currentColor" fill-opacity="0.28"/>',
  folder:
    '<path d="M2 4.5a1 1 0 011-1h3.2l1.3 1.5H13a1 1 0 011 1v6.5a1 1 0 01-1 1H3a1 1 0 01-1-1z"/>',
  sliders:
    '<path d="M2.5 4.5h11M2.5 8h11M2.5 11.5h11"/><circle cx="5.5" cy="4.5" r="1.4" fill="currentColor"/><circle cx="10.5" cy="8" r="1.4" fill="currentColor"/><circle cx="6.8" cy="11.5" r="1.4" fill="currentColor"/>',
  wave:
    '<path d="M1.8 6.5c1.6-1.8 3.2-1.8 4.8 0s3.2 1.8 4.8 0 2.2-1.2 2.8-.6"/><path d="M1.8 10.5c1.6-1.8 3.2-1.8 4.8 0s3.2 1.8 4.8 0 2.2-1.2 2.8-.6"/>',
  river:
    '<path d="M9.5 2c-3 1.8-4.2 3.2-1.8 5s2 3.2-1.7 7"/><path d="M12.2 2c-1.8 1.5-2.6 2.8-1.4 4.2"/>',
  lake:
    '<path d="M2.2 8.5c0-2.6 2.6-4.5 5.8-4.5s5.8 1.9 5.8 4.5S11.2 13 8 13s-5.8-1.9-5.8-4.5z" fill="currentColor" fill-opacity="0.22"/><path d="M4.8 8.2h6.4M6 10.4h4"/>',
  pond:
    '<circle cx="8" cy="8" r="4.6" fill="currentColor" fill-opacity="0.2"/><circle cx="8" cy="8" r="1.8"/>',
  outline:
    '<polygon points="3,4 9.5,2.5 13.5,6.5 11,13 4.5,12" fill="currentColor" fill-opacity="0.16"/><circle cx="3" cy="4" r="1.1"/><circle cx="9.5" cy="2.5" r="1.1"/><circle cx="13.5" cy="6.5" r="1.1"/><circle cx="11" cy="13" r="1.1"/><circle cx="4.5" cy="12" r="1.1"/>',
  select:
    '<path d="M4 2.2l8.5 5.8-3.8.8-1.9 4.5-1.4-4.2L4 2.2z" fill="currentColor" fill-opacity="0.2"/>',
  snow:
    '<path d="M8 1.8v12.4M2.6 4.9l10.8 6.2M13.4 4.9L2.6 11.1"/><path d="M6.4 3.4L8 5l1.6-1.6M6.4 12.6L8 11l1.6 1.6"/>',
  sun:
    '<circle cx="8" cy="8" r="3.1" fill="currentColor" fill-opacity="0.25"/><path d="M8 1.6v1.8M8 12.6v1.8M1.6 8h1.8M12.6 8h1.8M3.5 3.5l1.3 1.3M11.2 11.2l1.3 1.3M12.5 3.5l-1.3 1.3M4.8 11.2l-1.3 1.3"/>',
  cloud:
    '<path d="M4.5 11.8h7.2a2.6 2.6 0 00.3-5.2 3.5 3.5 0 00-6.6-1.1A2.8 2.8 0 004.5 11.8z" fill="currentColor" fill-opacity="0.22"/>',
  thunder:
    '<path d="M9.2 1.8L4 8.6h3.8L6.8 14.2 12 7.4H8.2z" fill="currentColor" fill-opacity="0.28"/>',
  flame:
    '<path d="M8 1.8c2.2 2.4 4.2 4.8 4.2 7.3a4.2 4.2 0 11-8.4 0C3.8 7 5.2 5 6.4 3.8c.2 1.3.9 2.1 1.6 2.1-.6-1.4-.5-2.8 0-4.1z" fill="currentColor" fill-opacity="0.24"/>',
  undo:
    '<path d="M5.5 3.5L2.5 6.5l3 3"/><path d="M2.5 6.5h6.2a4 4 0 010 8H6.5"/>',
  trash:
    '<path d="M3 4.5h10M6 4.5V3h4v1.5M4.5 4.5l.6 8.5a1 1 0 001 1h3.8a1 1 0 001-1l.6-8.5"/>',
  check:
    '<path d="M3.2 8.2l3.1 3.1 6.5-6.6"/>',
  close:
    '<path d="M4 4l8 8M12 4l-8 8"/>',
  play:
    '<polygon points="4.5,2.8 13,8 4.5,13.2" fill="currentColor" fill-opacity="0.32"/>',
  save:
    '<path d="M3 2.5h8.2L13.5 4.8V13a1 1 0 01-1 1h-9a1 1 0 01-1-1V3.5a1 1 0 011-1z"/><rect x="5" y="2.5" width="5" height="3.2"/><rect x="4.8" y="8.8" width="6.4" height="5.2" fill="currentColor" fill-opacity="0.18"/>',
  export:
    '<path d="M8 2.2v7.6M5.2 5L8 2.2 10.8 5"/><path d="M3 10.5v2.2a1 1 0 001 1h8a1 1 0 001-1v-2.2"/>',
  import:
    '<path d="M8 9.8V2.2M5.2 7L8 9.8 10.8 7"/><path d="M3 10.5v2.2a1 1 0 001 1h8a1 1 0 001-1v-2.2"/>',
  search:
    '<circle cx="7" cy="7" r="4.2"/><path d="M10.2 10.2L13.8 13.8"/>',
  fit:
    '<path d="M2.5 5.8V2.5h3.3M10.2 2.5h3.3v3.3M13.5 10.2v3.3h-3.3M5.8 13.5H2.5v-3.3"/>',
  layers:
    '<polygon points="8,2.2 14,5.4 8,8.6 2,5.4" fill="currentColor" fill-opacity="0.2"/><path d="M2 8.2l6 3.2 6-3.2M2 10.9L8 14l6-3.1"/>',
  arrowLeft:
    '<path d="M10.5 3L5.5 8l5 5"/>',
};

export function createAqIcon(name: AqIconName, size = 14, extraClass = ''): SVGSVGElement {
  const ns = 'http://www.w3.org/2000/svg';
  const svg = document.createElementNS(ns, 'svg');
  svg.setAttribute('viewBox', '0 0 16 16');
  svg.setAttribute('width', String(size));
  svg.setAttribute('height', String(size));
  svg.setAttribute('fill', 'none');
  svg.setAttribute('stroke', 'currentColor');
  svg.setAttribute('stroke-width', '1.45');
  svg.setAttribute('stroke-linecap', 'round');
  svg.setAttribute('stroke-linejoin', 'round');
  svg.setAttribute('aria-hidden', 'true');
  svg.classList.add('shrink-0');
  if (extraClass) {
    for (const cls of extraClass.split(/\s+/)) {
      if (cls) svg.classList.add(cls);
    }
  }
  svg.innerHTML = ICON_PATHS[name];
  return svg;
}
