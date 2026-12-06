import { tr } from '../../shared/i18n.js';
import { setLocale, getLocale } from '../../shared/i18n.js';
/* [INPUT]: Native edge geometry/events, effective fonts and feature owners. [OUTPUT]: Reorderable tabs, a stable expanded footprint, bounded dialogs and per-view header slots.
 * [POS]: Native hover opens the window. Keeps views mounted; model leave waits 500ms, other views 450ms; retries held collapse on the existing state poll.
 * [PROTOCOL]: Keep AGENTS.md in this module in sync. */
import { createEdgeTabs } from './tabs';
import { createFloatingFeedback } from '../../shared/floating-feedback-dom.js';
import { mountFeature } from '../workspace/mount';
import { type FeatureState, type Request } from '../../shared/features';
import { typographyStyle, layoutZoom } from '../../shared/typography';
import { createHostFontSync, type HostFontSource } from '../../shared/host-fonts';
import { surfaceStyle } from '../theme/appearance';
import styles from './styles.css?inline';
export function startEdge(request: Request, fontSource?: HostFontSource) {
  const fonts = fontSource && createHostFontSync(fontSource);
  const style = document.createElement('style');
  style.textContent = styles;
  document.head.append(style);
  const root = document.getElementById('root')!;
  root.innerHTML = `<button id="edge-handle" aria-label="${tr('展开功能面板')}"></button><section id="edge-panel" data-feedback-host><header><nav aria-label="${tr('功能')}"></nav></header><div id="edge-views"></div></section>`;
  const panel = document.getElementById('edge-panel')!,
    handle = document.getElementById('edge-handle')!,
    tabs = panel.querySelector('nav')!,
    views = document.getElementById('edge-views')!;
  const feedback = createFloatingFeedback(panel);
  const error = document.createElement('p');
  error.id = 'edge-error';
  error.setAttribute('role', 'alert');
  feedback.content.append(error);
  const mounts = new Map<
    string,
    {
      id: string;
      owner: string;
      node: HTMLElement;
      headerActions: HTMLElement;
      mount: ReturnType<typeof mountFeature>;
      reveal: number;
    }
  >();
  let running = false,
    stopped = false,
    expanded = false,
    inside = false,
    buttons = 0;
  let native: Record<string, any> = {},
    scene = -1,
    leave = 0,
    measureFrame = 0,
    measured = '',
    pointerInteraction = false,
    collapsePending = false;
  let expandedSize: { width: number; height: number } | null = null;
  const navigation = createEdgeTabs(
    tabs,
    request,
    () => {
      const retryCollapse = collapsePending && !inside;
      clearTimeout(leave);
      leave = 0;
      collapsePending = false;
      if (expanded && retryCollapse) scheduleCollapse();
      visibility();
      measure();
    },
    (message) => {
      error.textContent = message;
      if (message) feedback.show();
      else feedback.hide();
    },
  );
  const ipc = (value: object) => window.ipc?.postMessage(JSON.stringify(value));
  const measure = () => {
    if (stopped || measureFrame || native.animating) return;
    measureFrame = requestAnimationFrame(() => {
      measureFrame = 0;
      if (native.animating) return;
      const item = [...mounts.values()].find(
        ({ id, node }) => id === navigation.selected() && node.dataset.active === 'true',
      );
      const style = getComputedStyle(panel);
      const padding = parseFloat(style.paddingLeft) + parseFloat(style.paddingRight);
      const size = item?.mount.measure({
        minWidth: (expandedSize?.width || 0) - padding,
        maxWidth: Math.max(1, (native.layoutWidthLimit ?? Infinity) - padding),
      });
      if (!size) return;
      const width = size.width + padding;
      const height =
        size.height +
        panel.querySelector('header')!.getBoundingClientRect().height +
        parseFloat(style.paddingTop) +
        parseFloat(style.paddingBottom);
      // Fractional WebKit text metrics can alternate by one pixel after native resizing.
      // Keep the larger size for that single-pixel shrink so scene-ready can settle.
      const [previousWidth, previousHeight] = measured.split(':').map(Number);
      const stable = (size: number, previous: number) => {
        const rounded = Math.ceil(size);
        return rounded === previous - 1 ? previous : rounded;
      };
      const nextWidth = Math.max(stable(width, previousWidth), expandedSize?.width || 0);
      const nextHeight = Math.max(stable(height, previousHeight), expandedSize?.height || 0);
      if (expanded) expandedSize = { width: nextWidth, height: nextHeight };
      const key = `${nextWidth}:${nextHeight}`;
      if (key === measured) return;
      measured = key;
      ipc({ action: 'content-size', width: nextWidth, height: nextHeight });
    });
  };
  const contentChanges = new MutationObserver(measure);
  const contentResize = new ResizeObserver(measure);
  contentResize.observe(panel.querySelector('header')!);

  const focusedEditors = () => {
    const active = document.activeElement;
    return [
      active && panel.contains(active) ? active : null,
      ...[...mounts.values()].map(({ node }) => node.shadowRoot?.activeElement),
    ].filter(
      (candidate): candidate is HTMLElement =>
        candidate instanceof HTMLElement &&
        candidate.matches('input,textarea,select,[contenteditable="true"]'),
    );
  };
  const held = () =>
    focusedEditors().some((active) => active.dataset.editing !== 'false') ||
    [...mounts.values()].some(({ node }) =>
      node.shadowRoot?.querySelector('[data-busy="true"],dialog[open],[role="dialog"]'),
    );
  function collapse() {
    clearTimeout(leave);
    leave = 0;
    collapsePending = false;
    if (stopped) return;
    // Empty transient editors opt out of the editing hold; blur lets their own UI retract.
    focusedEditors().forEach((active) => {
      if (active.dataset.editing === 'false') active.blur();
    });
    ipc({ action: 'collapse' });
  }
  const canCollapse = () =>
    !stopped &&
    !inside &&
    expanded &&
    !buttons &&
    !native.keepOpen &&
    (!native.keyboard || pointerInteraction) &&
    !tabs.dataset.dragging &&
    !held();
  function scheduleCollapse() {
    if (stopped || !expanded) return;
    clearTimeout(leave);
    collapsePending = true;
    leave = window.setTimeout(
      () => {
        leave = 0;
        if (canCollapse()) collapse();
      },
      navigation.selected() === 'model' ? 500 : 450,
    );
  }
  function visibility(revealModel = false) {
    panel.inert = !expanded;
    for (const item of mounts.values()) {
      const wasInert = item.node.inert;
      item.node.hidden = item.id !== navigation.selected();
      item.headerActions.hidden = item.node.hidden || item.node.dataset.active !== 'true';
      item.node.inert =
        !expanded ||
        item.id !== navigation.selected() ||
        document.documentElement.dataset.buddyReloading === 'true';
      item.headerActions.inert = item.node.inert;
      if (
        item.id === 'model' &&
        (wasInert !== item.node.inert || (revealModel && !item.node.inert))
      )
        item.node.dispatchEvent(new Event('edge-model-visibility'));
    }
    for (const item of mounts.values()) {
      if (item.node.hidden) continue;
      const rect = item.node.getBoundingClientRect();
      for (const [key, value] of Object.entries({
        x: rect.left,
        y: rect.top,
        width: rect.width,
        height: rect.height,
      }))
        item.node.style.setProperty(`--edge-view-${key}`, `${value}px`);
    }
  }
  async function refresh() {
    if (running || stopped) return;
    running = true;
    try {
      const state = await request<FeatureState>({ op: 'state' }),
        wanted = new Set<string>(),
        ids: string[] = [];
      let revealed = '';
      setLocale(state.appearance?.language || 'zh-CN', state.appearance?.systemLanguage);
      root.lang = getLocale();
      root.querySelector('#edge-handle')?.setAttribute('aria-label', tr('展开功能面板'));
      tabs.setAttribute('aria-label', tr('功能'));
      if (state.appearance?.typographyPreferences) {
        const font = typographyStyle(
          state.appearance.typography,
          state.appearance.edgeTypographyPreferences || state.appearance.typographyPreferences,
          layoutZoom(panel),
        );
        Object.assign(panel.style, font);
        fonts?.update(
          [font.fontFamily, state.appearance.typography?.sources?.session?.fontFamily].join(','),
        );
      }
      for (const entry of state.features) {
        for (const candidate of [
          ...(entry.open ? [{ owner: entry.owner, placement: entry.placement }] : []),
          ...(entry.pending?.ready ? [entry.pending] : []),
        ]) {
          if (candidate.placement !== 'edge') continue;
          const key = `${entry.id}:${candidate.owner}`;
          wanted.add(key);
          let item = mounts.get(key);
          if (!item) {
            const node = document.createElement('div');
            node.className = 'edge-view';
            views.append(node);
            const headerActions = document.createElement('span');
            headerActions.className = 'edge-feature-actions';
            headerActions.hidden = true;
            tabs.after(headerActions);
            item = {
              id: entry.id,
              owner: candidate.owner,
              node,
              headerActions,
              mount: mountFeature(
                node,
                entry,
                candidate.owner,
                'edge',
                request,
                () => void refresh(),
                undefined,
                headerActions,
              ),
              reveal: entry.reveal,
            };
            mounts.set(key, item);
            contentChanges.observe(node.shadowRoot!, {
              subtree: true,
              childList: true,
              characterData: true,
              attributes: true,
            });
            contentResize.observe(node);
          } else item.mount.update(entry);
          const active = entry.owner === candidate.owner && entry.open;
          item.node.dataset.active = String(active);
          if (active) {
            ids.push(entry.id);
            if (item.reveal !== entry.reveal) revealed = entry.id;
          }
          item.reveal = entry.reveal;
        }
      }
      for (const [key, item] of mounts)
        if (!wanted.has(key)) {
          contentResize.unobserve(item.node);
          item.mount.dispose();
          item.headerActions.remove();
          mounts.delete(key);
        }
      navigation.update(ids, state);
      const alreadyShowingModel = revealed === 'model' && navigation.selected() === revealed;
      if (revealed) navigation.select(revealed);
      visibility(alreadyShowingModel);
      measure();
      for (const item of mounts.values())
        if (item.node.dataset.active !== 'true') item.node.hidden = true;
    } catch {
      /* Retain views and drafts across a transient reconnect. */
    } finally {
      running = false;
    }
  }
  window.addEventListener('edge-native', (event) => {
    if (stopped) return;
    const previous = native;
    const wasExpanded = expanded;
    native = (event as CustomEvent).detail;
    expanded = !!native.expanded;
    const unfold = native.unfold ?? (expanded ? 1 : 0);
    panel.style.opacity = String(unfold);
    handle.style.opacity = String(1 - unfold);
    // The native contour moves inside a stable viewport. Only a changed scene or
    // the end of motion needs layout and measurement again.
    if (native.animating && previous.animating && native.sceneRevision === scene) return;
    if (expanded && !wasExpanded)
      expandedSize = { width: native.layoutWidth || 0, height: native.layoutHeight || 0 };
    if (!expanded && wasExpanded) {
      expandedSize = null;
      measured = '';
    }
    if (!expanded) {
      pointerInteraction = false;
      collapsePending = false;
      clearTimeout(leave);
      leave = 0;
    }
    window.__buddyNativeSurface = true;
    window.__buddyNativeGlass = !!native.nativeGlassAvailable;
    panel.style.left = `${native.layoutX || 0}px`;
    panel.style.top = `${native.layoutY || 0}px`;
    panel.style.width = `${native.layoutWidth || 480}px`;
    panel.style.height = `${native.layoutHeight || 600}px`;
    handle.style.left = `${native.compactX || 0}px`;
    handle.style.top = `${native.compactY || 0}px`;
    handle.style.width = `${native.compactWidth || 16}px`;
    handle.style.height = `${native.compactHeight || 64}px`;
    handle.inert = expanded;
    const appearance = {
      theme: native.appearance?.hostTheme?.theme || (native.nativeDark ? 'dark' : 'light'),
      colors: native.appearance?.hostTheme?.colors,
      surface: { theme: native.theme, liquidVariant: native.liquidVariant },
    };
    Object.assign(
      panel.style,
      Object.fromEntries(
        Object.entries(surfaceStyle(appearance, true)).filter(([, value]) => value !== undefined),
      ),
    );
    Object.assign(handle.style, surfaceStyle(appearance, true));
    visibility();
    measure();
    if (native.sceneRevision !== scene) {
      scene = native.sceneRevision;
      const revision = scene;
      requestAnimationFrame(() =>
        requestAnimationFrame(() => {
          if (!stopped && scene === revision) ipc({ action: 'scene-ready', revision });
        }),
      );
    }
  });
  window.addEventListener('edge-pointer', (event) => {
    if (stopped) return;
    const detail = (event as CustomEvent).detail;
    const wasInside = inside;
    inside = detail.inside;
    panel.dataset.pointerInside = String(inside);
    buttons = detail.buttons;
    if (inside) {
      if (!wasInside && expanded && navigation.selected() === 'model') visibility(true);
      clearTimeout(leave);
      leave = 0;
      collapsePending = false;
    } else {
      if (wasInside && focusedEditors().some((active) => active.dataset.editing === 'false'))
        pointerInteraction = true;
      if (!collapsePending) scheduleCollapse();
    }
  });
  handle.onclick = (event) => {
    pointerInteraction = event.detail > 0;
    ipc({ action: 'expand', keyboard: true });
  };
  panel.addEventListener('pointerdown', () => {
    // Native key focus enables clicking/editing; only keyboard navigation holds the panel open.
    pointerInteraction = true;
    ipc({ action: 'focus' });
  });
  document.addEventListener('keydown', (event) => {
    pointerInteraction = false;
    if (event.key === 'Escape' && !held()) collapse();
  });
  void refresh();
  const timer = setInterval(() => {
    void refresh();
    // 业务忙碌、编辑或拖动结束后重试；复用低频回读，不另建持续计时器。
    if (collapsePending && !leave && canCollapse()) {
      if (navigation.selected() === 'model') collapse();
      else scheduleCollapse();
    }
  }, 600);
  window.addEventListener(
    'pagehide',
    () => {
      stopped = true;
      feedback.destroy();
      collapsePending = false;
      fonts?.destroy();
      clearInterval(timer);
      cancelAnimationFrame(measureFrame);
      contentChanges.disconnect();
      contentResize.disconnect();
      for (const item of mounts.values()) item.mount.dispose();
      mounts.clear();
      clearTimeout(leave);
    },
    { once: true },
  );
  ipc({ action: 'ready' });
}
