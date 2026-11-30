/*
 * [INPUT]: 带令牌和租约的启动链接、本机 panel/font API 与 Wry IPC。
 * [OUTPUT]: scopeAllowed 临时隐藏/恢复原生窗口；宿主主题随背景 IPC 同步；窗口交接及结束后的控件可用状态；位置、置顶、外观写入共用串行队列与修订号，收回偏好携带动画前捕获的修订号，在宿主确认前允许取消回程。
 * [POS]: 系统窗口页面引导层，复用共享胶囊而不采集聊天正文。
 * [PROTOCOL]: 变更时更新此头部，然后检查 AGENTS.md。
 */

(() => {
  'use strict';
  // The legacy window is loaded as a classic script, before the shared workspace.
  const tr = (source) => window.__companionFloatingPanel?.translate?.(source) ?? source;
  const params = new URLSearchParams(location.hash.slice(1));
  const token = params.get('token') || sessionStorage.getItem('companion-popout-token');
  const lease = params.get('lease') || sessionStorage.getItem('companion-popout-lease');
  if (token) sessionStorage.setItem('companion-popout-token', token);
  if (lease) sessionStorage.setItem('companion-popout-lease', lease);
  history.replaceState(null, '', '/panel');
  document.documentElement.dataset.presentation = 'popout';
  const pendingSizes = new Map();
  let sizeSequence = 0;
  let started = false;
  let stopped = false;
  let docking = false;
  let saveTimer = 0;
  let moveTimer = 0;
  let noticeTimer = 0;
  let lastSaved = '';
  let failures = 0;
  let revision;
  let webRevision;
  let saving = Promise.resolve();
  let presenting = null;
  let presentationSignaled = false;
  let lastPosition = '';
  let moving = false;
  let returnPending = null;
  let cancelReturning = false;
  let committingDock = false;

  function travelHome(anchor) {
    if (!window.__companionNativeMotion) return Promise.resolve(true);
    moving = true;
    clearTimeout(moveTimer);
    return new Promise((resolve) => {
      const timer = setTimeout(() => {
        native({ kind: 'cancel-return' });
        returned(false);
      }, 1500);
      returnPending = (completed) => {
        clearTimeout(timer);
        resolve(completed);
      };
      native({ kind: 'return', anchor });
    });
  }
  function returned(completed) {
    const pending = returnPending;
    returnPending = null;
    pending?.(completed);
  }

  async function request(path, input = {}) {
    const response = await fetch(`/api/panel/${path}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
      body: JSON.stringify({ lease, ...input }),
      signal: AbortSignal.timeout(path === 'request' ? 310000 : 8000),
    });
    const result = await response.json();
    if (!response.ok) throw new Error(result.message || tr('浮窗连接中断'));
    return result;
  }
  function native(message) {
    window.ipc?.postMessage(JSON.stringify(message));
  }
  // Only geometry follows DOM/animation changes. The desktop backdrop is composited by AppKit.
  if (window.__companionNativeBackdrop) {
    document.documentElement.dataset.nativeBackdrop = 'true';
    let frame = 0;
    let queued = false;
    let lastGeometry = '';
    function syncBackdrop() {
      const panel = window.__companionFloatingPanel?.state;
      const glass = panel?.glass;
      const rect = glass?.getBoundingClientRect();
      const style = glass && getComputedStyle(glass);
      const geometry = JSON.stringify({
        kind: 'backdrop',
        viewportWidth: window.innerWidth,
        viewportHeight: window.innerHeight,
        hidden: !rect || !panel.runtimeActive,
        x: rect?.x,
        y: rect?.y,
        width: rect?.width,
        height: rect?.height,
        radius: style ? parseFloat(style.borderTopLeftRadius) : 0,
        material: panel?.material,
        theme: panel?.theme,
        liquidVariant: panel?.liquidVariant === 'clear' ? 'clear' : 'regular',
        open: panel?.open !== false,
      });
      if (geometry !== lastGeometry) {
        lastGeometry = geometry;
        window.ipc.postMessage(geometry);
      }
      if (!frame && glass?.getAnimations().some((animation) => animation.playState === 'running')) {
        frame = requestAnimationFrame(() => {
          frame = 0;
          syncBackdrop();
        });
      }
    }
    function scheduleBackdrop() {
      if (queued) return;
      queued = true;
      queueMicrotask(() => {
        queued = false;
        syncBackdrop();
      });
    }
    function affectsBackdrop(mutation) {
      const panel = window.__companionFloatingPanel?.state;
      const targets = [panel?.root, panel?.popover, panel?.glass].filter(Boolean);
      if (mutation.type === 'attributes') return targets.includes(mutation.target);
      return [...mutation.addedNodes, ...mutation.removedNodes].some((node) =>
        targets.some((target) => node === target || node.contains?.(target)),
      );
    }
    // AppKit must receive appearance/visibility changes even when WebKit pauses frames.
    // Frames only sample geometry during an animation; mutations publish immediately.
    new MutationObserver((mutations) => {
      if (mutations.some(affectsBackdrop)) scheduleBackdrop();
    }).observe(document.body, {
      subtree: true,
      childList: true,
      attributes: true,
      attributeFilter: [
        'class',
        'style',
        'data-material',
        'data-theme',
        'data-liquid-variant',
        'data-hidden',
        'data-detached',
        'data-effective-material',
        'data-morphing',
        'data-open',
        'data-resizing',
      ],
    });
    window.addEventListener('resize', scheduleBackdrop);
    window.addEventListener('palboo:appearance', scheduleBackdrop);
    syncBackdrop();
  }
  function notice(message) {
    const target = document.getElementById('popout-notice');
    if (target) target.textContent = message;
    clearTimeout(noticeTimer);
    noticeTimer = setTimeout(() => {
      if (target) target.textContent = '';
    }, 5000);
  }
  async function size(width, height) {
    if (!window.ipc || (window.innerWidth === width && window.innerHeight === height)) return;
    const id = ++sizeSequence;
    await new Promise((resolve) => {
      const timer = setTimeout(() => {
        pendingSizes.delete(id);
        resolve();
      }, 800);
      pendingSizes.set(id, () => {
        clearTimeout(timer);
        resolve();
      });
      native({ kind: 'size', id, width, height });
    });
  }
  function enqueueSave(action) {
    const task = saving.then(action);
    saving = task.catch((error) => notice(error.message));
    return task;
  }
  async function savePreferences(patch) {
    const result = await request('preferences', patch);
    revision = Math.max(revision ?? 0, result.revision);
    return result;
  }
  async function save(ui) {
    const fingerprint = JSON.stringify(ui);
    if (
      !started ||
      moving ||
      docking ||
      window.__buddyWindowControls?.geometryTransient() ||
      fingerprint === lastSaved
    )
      return;
    await savePreferences({ ui, expectedRevision: revision });
    lastSaved = fingerprint;
  }
  async function dock({ expand = false } = {}) {
    if (stopped) return;
    if (docking) return cancelDock();
    docking = true;
    cancelReturning = false;
    clearTimeout(saveTimer);
    clearTimeout(moveTimer);
    try {
      await saving;
      const panel = window.__companionFloatingPanel;
      const ui = panel?.panelPreferences();
      const normalSize =
        window.__buddyWindowControls?.geometryTransient() &&
        window.__buddyWindowControls.normalSize();
      if (ui && normalSize) {
        ui.width = normalSize[0];
        ui.height = normalSize[1];
      }
      const expectedRevision = revision;
      const presentation = panel?.panelReadingState();
      const { anchor } = await request('anchor');
      if (cancelReturning) return;
      const arrived = await travelHome(anchor);
      if (!arrived || cancelReturning) return;
      committingDock = true;
      await request('dock', {
        expand,
        ui,
        expectedRevision,
        presentation,
      });
      stopped = true;
      native({ kind: 'close' });
      if (!window.ipc) document.body.dataset.docked = 'true';
    } catch (error) {
      native({ kind: 'cancel-return' });
      notice(error.message);
    } finally {
      committingDock = false;
      docking = false;
      window.__buddyWindowControls?.refresh();
    }
  }
  function cancelDock() {
    if (!docking || committingDock) return;
    cancelReturning = true;
    if (returnPending) native({ kind: 'cancel-return' });
  }
  async function presented() {
    if (stopped || docking) return;
    presentationSignaled = true;
    if (!presenting) presenting = request('presented');
    try {
      await presenting;
    } catch (error) {
      presenting = null;
      notice(error.message);
    }
  }
  async function poll() {
    if (stopped) return;
    try {
      await saving;
      if (docking || (moving && started)) {
        setTimeout(poll, 100);
        return;
      }
      const result = await request('state');
      if (stopped) return;
      native({ kind: 'scope-visible', value: result.scopeAllowed !== false });
      if (revision !== undefined && result.preferences.revision < revision) {
        setTimeout(poll, 400);
        return;
      }
      revision = result.preferences.revision;
      if (webRevision !== result.preferences.webRevision) {
        webRevision = result.preferences.webRevision;
        clearTimeout(saveTimer);
        lastSaved = JSON.stringify(result.preferences.ui);
        native({ kind: 'pin', value: result.preferences.alwaysOnTop });
        const position = JSON.stringify(result.preferences.position);
        if (position !== lastPosition && result.preferences.position)
          native({ kind: 'position', ...result.preferences.position });
        lastPosition = position;
      }
      failures = 0;
      const panel = window.__companionFloatingPanel;
      if (panel?.state.runtimeActive) {
        if (!started) {
          await panel.receivePanelState(result, true);
          const { anchor } = await request('ready');
          started = true;
          lastSaved = JSON.stringify(panel.panelPreferences());
          native({ kind: 'pin', value: result.preferences.alwaysOnTop });
          moving = Boolean(window.__companionNativeMotion);
          clearTimeout(moveTimer);
          native({ kind: 'show', anchor });
          if (!window.ipc) await presented();
        } else {
          if (!result.ready && !result.preferences.detached) {
            stopped = true;
            native({ kind: 'close' });
            return;
          }
          if (presentationSignaled && !result.presented) void presented();
          await panel.receivePanelState(result, false);
        }
      }
    } catch (error) {
      if (stopped) return;
      failures += 1;
      window.__companionFloatingPanel?.panelDisconnected(error.message);
      if (failures >= 3) {
        stopped = true;
        native({ kind: 'close' });
        notice(error.message);
      }
    }
    if (!stopped) setTimeout(poll, 400);
  }

  window.__companionPopout = {
    request,
    hostFonts: {
      async list(signal) {
        const response = await fetch('/api/host-fonts', {
          headers: { Authorization: `Bearer ${token}` },
          signal,
          cache: 'no-store',
        });
        if (!response.ok) throw new Error('Host fonts unavailable');
        return response.json();
      },
      async read(id, signal) {
        const response = await fetch(`/api/host-fonts/${encodeURIComponent(id)}`, {
          headers: { Authorization: `Bearer ${token}` },
          signal,
          cache: 'no-store',
        });
        if (!response.ok || response.headers.get('Content-Type') !== 'font/woff2')
          throw new Error('Host font unavailable');
        const bytes = await response.arrayBuffer();
        if (bytes.byteLength < 48 || bytes.byteLength > 2 * 1024 * 1024)
          throw new Error('Invalid host font size');
        return bytes;
      },
    },
    async taskRequest(path, body) {
      if (!['tasks/state', 'tasks/command'].includes(path)) throw new Error(tr('不支持的任务请求'));
      const response = await fetch(`/api/${path}`, {
        method: body === undefined ? 'GET' : 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
        body: body === undefined ? undefined : JSON.stringify(body),
        signal: AbortSignal.timeout(15000),
      });
      const result = await response.json();
      if (!response.ok) throw new Error(result.message || tr('任务服务不可用'));
      return result;
    },
    native,
    notice,
    size,
    dock,
    presented,
    returned,
    cancelDock,
    motionActive() {
      return moving || docking;
    },
    motionFinished() {
      moving = false;
      window.__buddyWindowControls?.refresh();
      window.__companionFloatingPanel?.blinkHandoff();
    },
    resized(id) {
      pendingSizes.get(id)?.();
      pendingSizes.delete(id);
    },
    moved(position) {
      if (moving || docking || stopped || window.__buddyWindowControls?.geometryTransient()) return;
      clearTimeout(moveTimer);
      moveTimer = setTimeout(() => {
        void enqueueSave(() => savePreferences({ position })).catch(() => {});
      }, 350);
    },
    save(ui) {
      if (moving || docking) return;
      clearTimeout(saveTimer);
      saveTimer = setTimeout(() => {
        void enqueueSave(() => save(ui)).catch(() => {});
      }, 250);
    },
    async pin(value) {
      await enqueueSave(async () => {
        await savePreferences({ alwaysOnTop: value });
        native({ kind: 'pin', value });
      });
    },
  };
  window.__companionHostRequest = (raw) => {
    const input = JSON.parse(raw);
    request('request', { request: input })
      .then((value) => window.__companionDesktop?.complete(input.id, value))
      .catch((error) => window.__companionDesktop?.complete(input.id, { error: error.message }));
  };
  setTimeout(poll, 0);
})();
