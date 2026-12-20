import { tr } from '../../shared/i18n.js';
import { setLocale, getLocale } from '../../shared/i18n.js';
/* [INPUT]: Shared page/font scope, main-window lease, feature owners, checked layout saves and the original native window IPC.
 * [OUTPUT]: Desktop menu, deadline-driven first read with a diagnostic marker and no repeated layout while waiting, one landing pulse timed to the native frame, control refresh at landing, native wake for hidden handoff, hidden-state preservation on reload, cancellable return and two-way presentation notifications.
 * [POS]: Desktop surface adapter; feature content and actions stay in features/content.
 * [PROTOCOL]: Keep AGENTS.md in this module in sync. */
import { typographyStyle, layoutZoom } from '../../shared/typography';
import { createHostFontSync } from '../../shared/host-fonts';
import { createFloatingFeedback } from '../../shared/floating-feedback-dom.js';
import { mountFeature } from '../workspace/mount';
import { installFeatureLayout } from '../workspace/layout';
import { installHandoffMotion } from '../workspace/handoff.js';
import { installStyle } from '../embedded/shell/install-styles.js';
import { installWindowControls } from '../workspace/window-controls.js';
import { installWindowMenu } from '../workspace/window-menu.js';
import { workbenchHeadHtml } from '../workspace/chrome.js';
import { installNativeResize } from './resize.js';
/** @param {import('../../shared/features').Request} request
 * @param {string} lease
 * @param {import('../../shared/host-fonts').HostFontSource} [fontSource] */
export function startDesktop(request, lease, fontSource) {
  const fonts = fontSource && createHostFontSync(fontSource);
  window.addEventListener('pagehide', () => fonts?.destroy(), { once: true });
  installStyle();
  document.documentElement.dataset.nativeBackdrop = 'true';
  const root = document.getElementById('root');
  root.setAttribute('data-companion-stepwise-root', 'true');
  root.dataset.workbench = 'true';
  root.style.cssText =
    '--csw-default-chip-width:84px;--csw-default-chip-height:36px;--csw-default-panel-radius:24px;position:fixed;inset:12px;width:auto;height:auto;pointer-events:auto;';
  root.innerHTML = `<div class="csw-popover" data-open="true" data-morphing="false" style="position:absolute;inset:0;width:100%;height:100%"><div class="csw-glass" style="inset:0;width:100%;height:100%;border-radius:24px"></div><section class="csw-panel" style="inset:0;width:100%;height:100%;border-radius:24px"><div class="csw-workbench">${workbenchHeadHtml(true)}</div></section><div class="csw-resize-handle" data-corner="bl" style="position:absolute;left:0;bottom:0;width:20px;height:20px;pointer-events:auto" aria-label="${tr('从左下角调整窗口大小')}"></div><div class="csw-resize-handle" data-corner="br" style="position:absolute;right:0;bottom:0;width:20px;height:20px;pointer-events:auto" aria-label="${tr('从右下角调整窗口大小')}"></div></div>`;
  const mounts = new Map();
  const workbench = root.querySelector('.csw-workbench');
  workbench.dataset.feedbackHost = '';
  const feedback = createFloatingFeedback(workbench);
  const alertText = document.createElement('p');
  alertText.setAttribute('role', 'alert');
  feedback.content.append(alertText);
  const handoffMotion = installHandoffMotion(workbench, {
    native: true,
  });
  let state,
    selected = '',
    pinned,
    sized = false,
    showing = null,
    returnMotion = null;
  let shown = false,
    stopped = false,
    moving = false,
    placementReadDue = false;
  let returning = null,
    presented = null,
    resizeTimer = 0,
    polling = false,
    requestingDock = false,
    failures = 0;
  const native = (message) => window.ipc?.postMessage(JSON.stringify(message));
  const call = (op, data = {}) => request({ op: `main-${op}`, lease, ...data });
  // The incoming window gets one presentation. Its first read must not
  // expose an empty shell while the other panes are still loading.
  let releasePreview;
  const previewReady = new Promise((resolve) => {
    releasePreview = resolve;
  });
  async function ready(item, owner) {
    const arriving = state.pendingPlacement === 'desktop';
    if (arriving && !shown) {
      item.prepared = true;
      const prepared = state.features.every(
        (e) =>
          e.pending?.placement !== 'desktop' || mounts.get(`${e.id}:${e.pending.owner}`)?.prepared,
      );
      if (prepared) releasePreview();
      await previewReady;
      if (stopped || cancelling || mounts.get(`${item.id}:${owner}`) !== item) return;
    }
    await show();
    const next = await request({ op: 'ready', id: item.id, owner });
    if (arriving && next.mainPlacement === 'desktop' && !next.pendingPlacement)
      void call('presented').catch(() => {});
  }
  function error(e) {
    if (stopped) return;
    alertText.textContent = String(e);
    feedback.show();
  }
  async function show() {
    if (shown) return;
    if (showing) return showing;
    showing = (async () => {
      const { anchor } = await call('anchor');
      moving = true;
      await new Promise((resolve) => {
        presented = () => {
          shown = true;
          resolve();
        };
        native({ kind: 'show', anchor, placement: state.mainPlacement });
        if (!window.ipc) presented();
      });
    })();
    return showing;
  }
  async function handoff() {
    if (!state.pendingPlacement || state.pendingPlacement === 'desktop') return;
    if (state.mainWindow?.visible === false || !windowControls.visible()) return;
    const owner = state.features.find((entry) => entry.pending)?.pending.owner;
    if (!owner) return;
    if (returnMotion?.owner !== owner) {
      const motion = { owner, cancelled: false, promise: null };
      returnMotion = motion;
      motion.promise = returnWindow(motion);
    }
    return returnMotion.promise;
  }
  async function returnWindow(motion) {
    const { anchor } = await call('anchor');
    if (motion.cancelled || returnMotion !== motion) throw Error(tr('窗口返回未完成，保留原位置'));
    moving = true;
    return new Promise((resolve, reject) => {
      const timeout = setTimeout(() => {
        native({ kind: 'cancel-return' });
        returning?.finish(false);
      }, 1500);
      returning = {
        finish(ok) {
          clearTimeout(timeout);
          returning = null;
          if (ok) resolve();
          else {
            handoffMotion.cancelLanding();
            reject(Error(tr('窗口返回未完成，保留原位置')));
          }
        },
      };
      native({ kind: 'return', anchor, placement: state.pendingPlacement });
      if (!window.ipc) returning.finish(true);
    });
  }
  let cancelling = false;
  function recover(id, owner, pendingOwner, silent = false) {
    const current = state?.features.find((e) => e.id === id)?.pending;
    if (!current || current.owner !== pendingOwner || cancelling) return;
    cancelling = true;
    handoffMotion.cancelLanding();
    if (!silent && state?.mainPlacement === 'desktop') error(tr('未能切换位置，请重试。'));
    if (returnMotion) returnMotion.cancelled = true;
    if (moving || returnMotion) native({ kind: 'cancel-return' });
    returning?.finish(false);
    if (!returnMotion || !window.ipc) moving = false;
    void request({ op: 'cancel-move', id, owner, pendingOwner }).catch(() => {});
  }
  // 只重试新窗口首次只读请求。委派名单是可选预览，草稿和其余窗格仍须全部就绪。
  function readPreview(input, signal, retry = false) {
    const roster = input.id === 'bots' && !retry;
    const timeout = new AbortController();
    const guard = signal ? AbortSignal.any([signal, timeout.signal]) : timeout.signal;
    return new Promise((resolve, reject) => {
      // 隐藏 WebView 可能迟迟不交付 fetch 的取消回调。计时到点直接接管，忽略旧结果。
      const timer = setTimeout(
        () => {
          timeout.abort();
          failed(timeout.signal.reason);
        },
        roster ? 350 : retry ? 2200 : 1200,
      );
      function failed(error) {
        clearTimeout(timer);
        const entry = state?.features.find((item) => item.id === input.id);
        if (
          stopped ||
          cancelling ||
          signal?.aborted ||
          entry?.pending?.owner !== input.owner ||
          state?.pendingPlacement !== 'desktop'
        )
          return reject(error);
        // 仅对已收到来源快照的名单超时使用只读等待态。明确拒绝仍走正常恢复路径。
        if (roster && timeout.signal.aborted && entry.pending.ready)
          return resolve({ previewOnly: true, snapshot: null });
        if (!retry) return resolve(readPreview(input, signal, true));
        recover(input.id, input.owner, input.owner);
        reject(error);
      }
      request({ ...input, desktopPreview: true }, guard).then(
        (value) => {
          clearTimeout(timer);
          if (!timeout.signal.aborted) resolve(value);
        },
        (error) => {
          if (!timeout.signal.aborted) failed(error);
        },
      );
    });
  }
  async function featureRequest(input, signal) {
    if (
      input.op === 'read' &&
      !input.data &&
      !shown &&
      state?.pendingPlacement === 'desktop' &&
      state.features.some((entry) => entry.id === input.id && entry.pending?.owner === input.owner)
    )
      return readPreview(input, signal);
    if (input.op === 'handoff' && returnMotion?.landingAt && !returnMotion.cancelled)
      input = { ...input, landingAt: returnMotion.landingAt };
    const result = await request(input, signal);
    if (
      input.op === 'handoff' &&
      result.pendingPlacement &&
      result.mainPlacement === 'desktop' &&
      result.features.every((entry) => !entry.pending || entry.pending.ready)
    ) {
      // A missed notice is reconciled by the existing host heartbeat.
      void call('return-prepared').catch(() => {});
    }
    return result;
  }
  async function dock(placement = state?.returnPlacement || 'sidebar') {
    if (returnMotion && state?.pendingPlacement && state.pendingPlacement !== 'desktop') {
      const source = state.features.find((entry) => entry.placement === 'desktop' && entry.pending);
      if (source) recover(source.id, source.owner, source.pending.owner, true);
      return;
    }
    if (!state || state.pendingPlacement || moving || requestingDock) return;
    requestingDock = true;
    try {
      const next = await request({
        op: 'main-placement',
        placement,
        expectedPlacement: 'desktop',
        lease,
        visible: true,
      });
      if (stopped || next.mainPlacement !== 'desktop' || !next.pendingPlacement) return;
      // The receipt already contains the pending owners. Let each source flush its
      // draft through its usual handoff hook without waiting for a periodic state read.
      state = { ...state, ...next };
      handoffMotion.update('desktop', next.pendingPlacement);
      windowControls.refresh();
      for (const entry of next.features) {
        const item = mounts.get(`${entry.id}:${entry.owner}`);
        if (item?.active && entry.pending) item.mount.update(entry);
      }
    } finally {
      requestingDock = false;
    }
  }
  function refreshPlacement() {
    if (polling) placementReadDue = true;
    else void poll();
  }
  Object.assign(window, {
    __companionPopout: {
      refreshPlacement,
      presented: () => presented?.(),
      landing(direction) {
        if (
          !moving ||
          stopped ||
          cancelling ||
          !windowControls.visible() ||
          state?.scopeAllowed === false
        )
          return;
        if (direction === 'enter' && !returnMotion) handoffMotion.land();
        if (direction === 'return' && returning && returnMotion && !returnMotion.cancelled)
          returnMotion.landingAt = handoffMotion.land();
      },
      returned(ok) {
        if (!ok) handoffMotion.cancelLanding();
        returning?.finish(ok);
      },
      motionFinished: () => {
        moving = false;
        if (stopped || !state) return;
        // Re-evaluate the normal owner and editing locks on the landing frame.
        // A status-menu choice must also see the end of the native move.
        windowMenu.update(state, pinned);
        windowControls.refresh();
        refreshPlacement();
      },
      resized: () => {},
      moved: () => {},
      dock,
    },
    __companionFloatingPanel: { nativeGestureEnded: () => nativeResize.finish() },
  });
  const head = root.querySelector('.csw-workbench-head');
  const windowMenu = installWindowMenu(head.querySelector('.csw-workbench-controls'), {
    request,
    lease,
    layout: () => composition.snapshot(),
    canUndo: () => composition.canUndo(),
    undo: () => composition.undo(),
    pin: async (value) => {
      await call('pin', { value });
      native({ kind: 'pin', value });
    },
    move: dock,
    settings: (section) => call('settings', { section }),
    refresh: poll,
    isBusy: () =>
      moving ||
      !!state?.pendingPlacement ||
      !!root.querySelector(
        '[data-layout-saving="true"],[data-arranging="true"],[data-resizing="true"]',
      ),
  });
  const windowControls = installWindowControls(root, {
    dock,
    post: native,
    isBusy: () => moving || !!state?.pendingPlacement,
    error,
  });
  head
    .querySelector('.csw-workbench-face')
    .addEventListener('dblclick', () => void dock().catch(error));
  root.addEventListener('keydown', (e) => {
    if (e.altKey && e.key === 'Enter' && !e.repeat) {
      e.preventDefault();
      void dock().catch(error);
    }
  });
  head.addEventListener('pointerdown', (event) => {
    if (
      event.button !== 0 ||
      event.target.closest('button') ||
      event.target.closest('.csw-window-menu') ||
      root.hasAttribute('data-window-maximized')
    )
      return;
    const x = event.clientX,
      y = event.clientY;
    const cleanup = () => {
      window.removeEventListener('pointermove', move);
      window.removeEventListener('pointerup', cleanup);
    };
    const move = (e) => {
      if (Math.hypot(e.clientX - x, e.clientY - y) >= 5) {
        cleanup();
        native({ kind: 'drag' });
      }
    };
    window.addEventListener('pointermove', move);
    window.addEventListener('pointerup', cleanup, { once: true });
  });
  const nativeResize = installNativeResize(root, {
    post: native,
    enabled: () => !stopped && !moving && !windowControls.geometryTransient(),
    finished: scheduleResize,
  });
  function appearance(value) {
    if (value.typographyPreferences) {
      const font = typographyStyle(value.typography, value.typographyPreferences, layoutZoom(root));
      fonts?.update([font.fontFamily, value.typography?.sources?.session?.fontFamily].join(','));
      Object.assign(root.style, font);
      root.style.setProperty('--csw-font-family', font.fontFamily);
      root.style.setProperty('--csw-chrome-font', font.fontSize);
    }
    const theme = value.surface?.theme || 'matte';
    const black = theme === 'black';
    const popover = root.querySelector('.csw-popover');
    root.dataset.material = black ? 'matte' : theme;
    root.dataset.theme = black ? 'dark' : value.theme || 'light';
    root.dataset.liquidVariant = value.surface?.liquidVariant || 'regular';
    popover.dataset.effectiveMaterial = theme === 'frosted' ? 'native-frosted' : theme;
    for (const [key, color] of Object.entries(value.colors || {}))
      root.style.setProperty(`--csw-${key}`, String(color));
    if (black) {
      root.style.setProperty('--csw-surface-opaque', '#000');
      root.style.setProperty('--csw-text', '#eee');
    }
    native({
      kind: 'backdrop',
      viewportWidth: innerWidth,
      viewportHeight: innerHeight,
      hidden: false,
      x: 12,
      y: 12,
      width: innerWidth - 24,
      height: innerHeight - 24,
      radius: 24,
      material: black ? 'matte' : theme,
      theme: root.dataset.theme,
      liquidVariant: root.dataset.liquidVariant,
      open: true,
    });
  }
  const composition = installFeatureLayout(root.querySelector('.csw-workbench'), {
    save: async (placement, layout, expectedLayout) => {
      const item = [...mounts.values()].find((item) => item.active);
      if (item)
        await request({
          op: 'layout',
          id: item.id,
          owner: item.entry.owner,
          placement,
          layout,
          expectedLayout,
        });
    },
    error,
  });
  function renderContent() {
    handoffMotion.update('desktop', state.pendingPlacement);
    const items = [...mounts.values()];
    for (const item of items)
      item.node.inert = !item.active || document.documentElement.dataset.buddyReloading === 'true';
    // Give the incoming nodes their final layout before native presentation.
    // The workspace and nodes stay inert until the group changes owners.
    composition.update(
      state.pendingPlacement === 'desktop'
        ? items.map((item) => ({ ...item, active: true }))
        : items,
      'desktop',
      state.layouts?.desktop,
      state.legacyLayouts?.desktop,
      selected,
      state.features.find((entry) => entry.id === selected)?.reveal,
    );
  }
  async function poll() {
    if (polling || stopped) return;
    // 来源快照全部就绪后，首屏依靠各面板的读取结果推进。隐藏期间无需每 400ms 重排整组。
    if (
      !shown &&
      state?.pendingPlacement === 'desktop' &&
      mounts.size &&
      state.features.every(
        (entry) =>
          !entry.pending ||
          (entry.pending.ready && mounts.has(`${entry.id}:${entry.pending.owner}`)),
      )
    )
      return;
    polling = true;
    const previous = state;
    try {
      const [next, windowState] = await Promise.all([
        request({ op: 'state' }),
        call('window', {
          busy:
            moving ||
            requestingDock ||
            !!root.querySelector(
              '[data-layout-saving="true"],[data-arranging="true"],[data-resizing="true"]',
            ),
        }),
      ]);
      if (previous !== state) return; // A newer placement receipt has already updated the sources.
      const groupCommitted = !!state?.pendingPlacement && !next.pendingPlacement;
      if (
        groupCommitted &&
        state.mainPlacement === 'desktop' &&
        next.mainPlacement === 'desktop' &&
        !cancelling
      )
        error(tr('未能切换位置，请重试。'));
      if (!next.pendingPlacement) cancelling = false;
      if (next.activeFeature && next.activeFeature !== state?.activeFeature)
        selected = next.activeFeature;
      state = next;
      native({ kind: 'scope-visible', value: next.scopeAllowed !== false });
      setLocale(state.appearance?.language || 'zh-CN', state.appearance?.systemLanguage);
      root.lang = getLocale();
      root
        .querySelector('[data-corner=bl]')
        ?.setAttribute('aria-label', tr('从左下角调整窗口大小'));
      root
        .querySelector('[data-corner=br]')
        ?.setAttribute('aria-label', tr('从右下角调整窗口大小'));
      if (!windowState.valid) {
        stopped = true;
        feedback.destroy();
        fonts?.destroy();
        nativeResize.destroy();
        windowMenu.destroy();
        composition.destroy();
        handoffMotion.destroy();
        for (const item of mounts.values()) item.mount.dispose();
        native({ kind: 'close' });
        return;
      }
      // A cold window also starts invisible. Only a reload of the same settled
      // desktop lease can inherit a previous hide without replaying native show.
      const resumeHidden =
        !previous &&
        state.mainPlacement === 'desktop' &&
        !state.pendingPlacement &&
        state.mainWindow?.lease === lease &&
        state.mainWindow.visible === false &&
        performance.getEntriesByType('navigation')[0]?.type === 'reload';
      if (!shown && (windowState.startHidden || resumeHidden)) {
        shown = true;
        native({ kind: 'prepare-hidden' });
      }
      if (!state.pendingPlacement && returnMotion) {
        handoffMotion.cancelLanding();
        if (!returnMotion.cancelled) native({ kind: 'cancel-return' });
        returnMotion.cancelled = true;
        returning?.finish(false);
        returnMotion = null;
        if (!window.ipc) moving = false;
      }
      if (state.appearance)
        appearance({ ...state.appearance, surface: state.appearance.themes.desktop });
      if (pinned !== (windowState.alwaysOnTop !== false)) {
        pinned = windowState.alwaysOnTop !== false;
        native({ kind: 'pin', value: pinned });
      }
      if (!sized) {
        const size = state.mainWindow?.size || [840, 620];
        native({ kind: 'size', width: size[0] + 24, height: size[1] + 24, id: 0 });
        sized = true;
      }
      const wanted = new Set();
      for (const entry of state.features) {
        const candidates = [
          ...(entry.open && entry.placement === 'desktop' ? [{ owner: entry.owner }] : []),
          ...(entry.pending?.placement === 'desktop' && entry.pending.ready ? [entry.pending] : []),
        ];
        for (const candidate of candidates) {
          const owner = candidate.owner,
            key = `${entry.id}:${owner}`;
          wanted.add(key);
          let item = mounts.get(key);
          if (!item) {
            const node = document.createElement('div');
            node.style.cssText = 'height:100%;min-height:0';
            item = { node, id: entry.id, entry, mount: null, active: false, reveal: entry.reveal };
            mounts.set(key, item);
            item.mount = mountFeature(
              node,
              entry,
              owner,
              'desktop',
              featureRequest,
              () => void poll(),
              {
                ready: () => ready(item, owner),
                handoff,
                failed: (pendingOwner) => recover(entry.id, owner, pendingOwner),
              },
            );
          } else item.mount.update(entry);
          item.entry = entry;
          item.active = entry.open && entry.owner === owner;
          if (!groupCommitted && item.active && item.reveal !== entry.reveal) {
            selected = entry.id;
            if (shown && !moving) native({ kind: 'reveal' });
          }
          item.reveal = entry.reveal;
          if (item.active) void show().catch(error);
        }
      }
      for (const [key, item] of mounts)
        if (!wanted.has(key)) {
          item.mount.dispose();
          mounts.delete(key);
        }
      renderContent();
      windowMenu.update(state, windowState.alwaysOnTop !== false);
      windowControls.refresh();
      if (failures) feedback.hide();
      failures = 0;
    } catch (e) {
      error(e);
      if (++failures >= 3) {
        stopped = true;
        feedback.destroy();
        fonts?.destroy();
        nativeResize.destroy();
        windowMenu.destroy();
        composition.destroy();
        handoffMotion.destroy();
        for (const item of mounts.values()) item.mount.dispose();
        mounts.clear();
        native({ kind: 'close' });
      }
    } finally {
      polling = false;
      if (placementReadDue && !stopped) {
        placementReadDue = false;
        void poll();
      }
    }
  }
  function scheduleResize() {
    clearTimeout(resizeTimer);
    resizeTimer = window.setTimeout(() => {
      if (state && !moving && !state.pendingPlacement && !windowControls.geometryTransient())
        void call('size', { size: [innerWidth - 24, innerHeight - 24] }).catch(error);
      void poll();
    }, 350);
  }
  window.addEventListener('resize', scheduleResize);
  void poll();
  const timer = setInterval(() => {
    if (stopped) clearInterval(timer);
    else void poll();
  }, 400);
}
