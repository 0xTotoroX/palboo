/* [INPUT]: 已识别聊天的正文元素、宿主字体变量和祖先 CSS zoom。
 * [OUTPUT]: 按来源稳定缓存的只读快照、分窗口字体解析与有效布局缩放；不包含聊天文本。
 * [POS]: 宿主排版适配；由统一字体跟随、术语与工作台消费，不修改宿主样式。
 * [PROTOCOL]: 变更时更新此头部，然后检查 AGENTS.md。 */
import { measureWork } from '../shared/performance.js';
import {
  layoutZoom,
  defaultTypography,
  fallbackTypography,
  resolveTypography,
  surfaceTypography,
} from '../shared/typography';
export { layoutZoom } from '../shared/typography';
export function readTypography(element = document.body, paragraph = true) {
  const source =
    (paragraph && element?.closest('p,li')) ||
    (paragraph && element?.querySelector('p,li')) ||
    element ||
    document.documentElement;
  const style = getComputedStyle(source),
    tokens = getComputedStyle(document.documentElement);
  const size = Number.parseFloat(style.fontSize) || 16;
  const titleToken = tokens.getPropertyValue('--text-base').trim();
  const titleSize = /^\d+(\.\d+)?px$/.test(titleToken) ? Number.parseFloat(titleToken) : size;
  return {
    fontFamily: style.fontFamily,
    fontSize: size,
    fontWeight: style.fontWeight,
    lineHeight: Number.parseFloat(style.lineHeight) || size * 1.6,
    letterSpacing: style.letterSpacing,
    titleFamily: tokens.getPropertyValue('--font-ui-family').trim() || style.fontFamily,
    titleSize,
    titleWeight: tokens.getPropertyValue('--font-weight-semibold').trim() || '600',
    zoom: layoutZoom(source),
  };
}
export function sessionTypography(fallback) {
  return (
    window.__palbooTypography?.resolved() ||
    window.__palbooTerminology?.typography?.() ||
    readTypography(fallback)
  );
}

// 缺少有效宿主节点时保留上次值；新读数连续两次一致才发布，避免切换动画和空页面闪回默认值。
export function createTypographyTracker(getRoot, getComposer) {
  let preferences = { ...defaultTypography };
  let last = { ...fallbackTypography };
  let surfaces = {};
  const samples = new Map(),
    pending = new Map();
  function visible(node) {
    return (
      node instanceof HTMLElement &&
      node.isConnected &&
      node.getClientRects().length > 0 &&
      getComputedStyle(node).visibility !== 'hidden' &&
      !node.closest('[inert],[aria-hidden="true"]')
    );
  }
  const anchors = new Map();
  let dirty = true;
  let revision = 0;
  let confirmationAt = Infinity;
  let snapshotValue;
  const invalidate = () => {
    dirty = true;
    revision++;
  };
  const attributes = {
    attributes: true,
    attributeFilter: [
      'class',
      'style',
      'hidden',
      'inert',
      'aria-hidden',
      'data-theme',
      'color-scheme',
      'data-appearance',
      'data-color-mode',
      'data-app-shell-active-page',
      'data-app-shell-focus-area',
    ],
  };
  const paths = new MutationObserver(invalidate);
  const sheets = new MutationObserver(invalidate);
  const life = new AbortController();
  if (document.head)
    sheets.observe(document.head, {
      subtree: true,
      childList: true,
      characterData: true,
      attributes: true,
    });
  window.addEventListener('resize', invalidate, { signal: life.signal });
  window.addEventListener('pageshow', invalidate, { signal: life.signal });
  document.fonts?.addEventListener('loadingdone', invalidate, { signal: life.signal });
  document.addEventListener(
    'load',
    (event) => {
      if (event.target instanceof HTMLLinkElement && event.target.relList.contains('stylesheet'))
        invalidate();
    },
    { capture: true, signal: life.signal },
  );
  for (const query of ['(prefers-color-scheme: dark)', '(prefers-reduced-motion: reduce)']) {
    matchMedia(query).addEventListener('change', invalidate, { signal: life.signal });
  }

  const sourceSelectors = {
    body: '[data-message-author-role="assistant"] p, [data-message-author-role="user"] p, [data-content-search-turn-key] p, .markdown p',
    session:
      'aside.app-shell-left-panel [data-marquee-text] [data-marquee-content], aside.app-shell-left-panel [data-thread-id] [class*="truncate"], aside.app-shell-left-panel a[href*="/threads/"] [class*="truncate"], aside.app-shell-left-panel a[href*="/threads/"]',
    composer: '[data-codex-composer], .ProseMirror, [contenteditable="true"], textarea',
  };
  // 仅在缺少来源时检查新挂载的元素；已有来源的移除在下次读取时由 isConnected 检出。
  function addedSources(records) {
    if (dirty || anchors.size === 3) return;
    const selectors = Object.keys(sourceSelectors)
      .filter((name) => !anchors.has(name))
      .map((name) => sourceSelectors[name])
      .join(',');
    for (const record of records) {
      for (const node of record.addedNodes) {
        if (
          node instanceof Element &&
          !node.closest('[data-companion-stepwise-root],[data-palboo-features-root]') &&
          (node.matches(selectors) || (node.childElementCount && node.querySelector(selectors)))
        ) {
          invalidate();
          return;
        }
      }
    }
  }
  function sample(name, scopes) {
    let source;
    if (name === 'composer') source = getComposer();
    else {
      const root = name === 'body' ? getRoot() : document;
      if (name === 'body' && root) scopes.add(root);
      if (root === document || visible(root)) {
        const selector = sourceSelectors[name];
        const first = root.querySelector(selector);
        source = visible(first) ? first : Array.from(root.querySelectorAll(selector)).find(visible);
      }
    }
    if (source) scopes.add(source);
    if (!visible(source)) {
      anchors.delete(name);
      pending.delete(name);
      return;
    }
    anchors.set(name, source);
    const next = {
      ...readTypography(source, name === 'body'),
      source: name,
    };
    const key = JSON.stringify(next);
    const previous = pending.get(name);
    const now = performance.now();
    if (previous?.key === key && now >= previous.at + 200) samples.set(name, next);
    else {
      if (previous?.key !== key) pending.set(name, { key, at: now });
      confirmationAt = Math.min(confirmationAt, pending.get(name).at + 200);
    }
  }
  function snapshot() {
    if (paths.takeRecords().length || sheets.takeRecords().length) invalidate();
    if (
      !dirty &&
      performance.now() < confirmationAt &&
      [...anchors.values()].every((node) => node.isConnected)
    )
      return snapshotValue;
    return measureWork('desktop-typography', () => {
      confirmationAt = Infinity;
      const scopes = new Set();
      for (const source of ['body', 'session', 'composer']) sample(source, scopes);
      paths.disconnect();
      const ancestors = new Set([document.documentElement, document.body]);
      for (const source of scopes) {
        for (let node = source; node && !ancestors.has(node); node = node.parentElement)
          ancestors.add(node);
      }
      for (const node of ancestors) if (node) paths.observe(node, attributes);
      dirty = false;
      last = samples.get(preferences.source) || last;
      snapshotValue = { ...last, sources: Object.fromEntries(samples) };
      return snapshotValue;
    });
  }
  let configurationKey;
  return {
    configure(value) {
      const key = JSON.stringify(value || {});
      if (configurationKey === key) return false;
      configurationKey = key;
      const { surfaces: nextSurfaces, ...legacy } = value || {};
      preferences = { ...defaultTypography, ...legacy };
      surfaces = nextSurfaces || {};
      invalidate();
      return true;
    },
    snapshot,
    invalidate,
    addedSources,
    revision: () => revision,
    destroy() {
      paths.disconnect();
      sheets.disconnect();
      life.abort();
      anchors.clear();
    },
    resolved: (surface) => {
      const value = surface ? surfaceTypography(surface, surfaces, preferences) : preferences;
      return resolveTypography(snapshot(), value);
    },
    preferences: () => ({ ...preferences }),
  };
}
