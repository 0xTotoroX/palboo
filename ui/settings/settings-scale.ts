/* [INPUT]: Settings viewport and the tab-local marker from settings_navigation/tabs.rs.
 * [OUTPUT]: External page scale and layout measurements in unscaled CSS units.
 * [POS]: Web settings only. Pointer hit testing stays in viewport coordinates.
 * [PROTOCOL]: See DESIGN.md §4 and settings/AGENTS.md. */
export function installSettingsScale() {
  const root = document.documentElement;
  try {
    if (sessionStorage.getItem('palboo-settings-embedded') === 'true')
      root.dataset.settingsEmbedded = 'true';
  } catch {
    // Host inspection can still mark this document when storage is blocked.
  }
  const update = () => {
    const wide = 1 + (window.innerWidth - 1120) / 1600;
    // Leave at least 600 layout pixels vertically and avoid stacking another
    // enlargement on a Retina browser already zoomed to 150% (3 device px).
    const scale = Math.max(1, Math.min(wide, 1.5, window.innerHeight / 600, 3 / devicePixelRatio));
    root.style.setProperty('--settings-wide-scale', String(scale));
  };
  update();
  window.addEventListener('resize', update);
  return () => window.removeEventListener('resize', update);
}

// DOMRects include CSS zoom, while scroll offsets and assigned styles exclude it.
export function settingsRect(node: Element) {
  const rect = node.getBoundingClientRect();
  const scale = node.currentCSSZoom || 1;
  if (scale === 1) return rect;
  return new DOMRect(rect.x / scale, rect.y / scale, rect.width / scale, rect.height / scale);
}
