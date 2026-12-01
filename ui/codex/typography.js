/* [INPUT]: 已识别的聊天正文、侧栏会话标签与输入框，宿主字体变量和祖先 CSS zoom。
 * [OUTPUT]: 按来源稳定缓存的只读快照，大批挂载时跳过不含缺失来源的子树；支持显式刷新、外观回退和有效布局缩放。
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
function appearanceTypography(source, scope, tokens) {
  const token = (name, property) => {
    const value = tokens.getPropertyValue(name).trim();
    return !/^(inherit|initial|unset|revert|revert-layer)$/.test(value) &&
      CSS.supports(property, value)
      ? value
      : '';
  };
  const body = source === 'body';
  const size = tokens.getPropertyValue(body ? '--codex-chat-font-size' : '--font-ui-size').trim();
  const fontSize = /^(?:\d+(?:\.\d+)?|\.\d+)px$/.test(size) ? Number.parseFloat(size) : 0;
  if (!Number.isFinite(fontSize) || fontSize <= 0) return;
  const base = readTypography(scope, false);
  const family = body
    ? token('--codex-content-font-family', 'font-family') || token('--font-content', 'font-family')
    : token('--font-ui-family', 'font-family');
  return {
    ...base,
    source,
    fontSize,
    fontFamily: family || base.fontFamily,
    fontWeight: (!body && token('--font-ui-weight', 'font-weight')) || base.fontWeight,
    lineHeight: (base.lineHeight / base.fontSize) * fontSize,
  };
}
export function sessionTypography(fallback) {
  return (
    window.__palbooTypography?.resolved() ||
    window.__palbooTerminology?.typography?.() ||
    readTypography(fallback)
  );
}

// 缺少有效宿主节点时保留上次值，普通读数连续两次一致后发布变化。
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

  const sidebar = 'aside.app-shell-left-panel';
  const sessionLabel = '[data-marquee-text] [data-marquee-content]';
  const sessionLabelSelector = `${sidebar} [data-app-action-sidebar-thread-row] ${sessionLabel}`;
  const sourceSelectors = {
    body: '[data-message-author-role="assistant"] p, [data-message-author-role="user"] p, [data-content-search-turn-key] p, .markdown p',
    session: [
      sessionLabelSelector,
      `${sidebar} [data-thread-id] [class*="truncate"]`,
      `${sidebar} a[href*="/threads/"] [class*="truncate"]`,
      `${sidebar} a[href*="/threads/"]`,
      `${sidebar}:not(:has([data-app-action-sidebar-section],[data-app-action-sidebar-thread-row])) ${sessionLabel}`,
    ].join(','),
    composer: '[data-codex-composer], .ProseMirror, [contenteditable="true"], textarea',
  };
  function firstVisible(root, selector) {
    const first = root.querySelector(selector);
    return visible(first) ? first : Array.from(root.querySelectorAll(selector)).find(visible);
  }
  // 仅在缺少来源时检查新挂载的元素；已有来源的移除在下次读取时由 isConnected 检出。
  function addedSources(records) {
    if (dirty || anchors.size === 3) return;
    const selectors = Object.keys(sourceSelectors)
      .filter((name) => !anchors.has(name))
      .map((name) => sourceSelectors[name])
      .join(',');
    for (const { target, addedNodes } of records) {
      // 整批换文时先查一次目标容器。命中后仍核对实际新增元素和自有界面归属。
      if (addedNodes.length > 1 && target instanceof Element && !target.querySelector(selectors))
        continue;
      for (const node of addedNodes) {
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
  function sample(name, scopes, force) {
    let source;
    if (name === 'composer') source = getComposer();
    else {
      const root = name === 'body' ? getRoot() : document;
      if (name === 'body' && root) scopes.add(root);
      if (root === document || visible(root)) {
        source =
          (name === 'session' && firstVisible(root, sessionLabelSelector)) ||
          firstVisible(root, sourceSelectors[name]);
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
    if (key === JSON.stringify(samples.get(name))) {
      pending.delete(name);
      return;
    }
    const previous = pending.get(name);
    const now = performance.now();
    if (force || (previous?.key === key && now >= previous.at + 200)) {
      samples.set(name, next);
      pending.delete(name);
      return;
    }
    const at = previous?.key === key ? previous.at : now;
    pending.set(name, { key, at });
    confirmationAt = Math.min(confirmationAt, at + 200);
  }
  function snapshot(force = false) {
    if (paths.takeRecords().length || sheets.takeRecords().length) invalidate();
    if (
      !force &&
      !dirty &&
      performance.now() < confirmationAt &&
      [...anchors.values()].every((node) => node.isConnected)
    )
      return snapshotValue;
    return measureWork('desktop-typography', () => {
      confirmationAt = Infinity;
      const scopes = new Set();
      // CSSOM edits can change computed fonts without notifying the observers.
      for (const source of ['body', 'session', 'composer']) sample(source, scopes, force);
      const sources = Object.fromEntries(samples);
      for (const name of ['body', 'session']) {
        if (sources[name]) continue;
        if (anchors.has(name)) {
          const previous = snapshotValue?.sources[name];
          if (previous) sources[name] = previous;
          continue;
        }
        const selector =
          name === 'body'
            ? '.app-shell-main-content-frame,[data-app-shell-main-content-layout]'
            : sidebar;
        const scope = firstVisible(document, selector) || document.body || document.documentElement;
        const sample = appearanceTypography(
          name,
          scope,
          getComputedStyle(document.documentElement),
        );
        if (sample) {
          scopes.add(scope);
          sources[name] = sample;
        }
      }
      paths.disconnect();
      const ancestors = new Set([document.documentElement, document.body]);
      for (const source of scopes) {
        for (let node = source; node && !ancestors.has(node); node = node.parentElement)
          ancestors.add(node);
      }
      for (const node of ancestors) if (node) paths.observe(node, attributes);
      dirty = false;
      last = samples.get(preferences.source) || last;
      snapshotValue = { ...(sources[preferences.source] || last), sources };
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
