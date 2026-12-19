import { tr, subscribeLocale } from '../../shared/i18n.js';
/* [INPUT]: Existing desktop return callback and restricted native window messages.
 * [OUTPUT]: Native-confirmed visibility, geometry and fallback controls for older window runtimes.
 * [POS]: Shared desktop header adapter; never owns task data or window leases.
 * [PROTOCOL]: Keep workspace/AGENTS.md in sync. */
import { iconSvg } from '../../shared/icons/index.js';
export function windowControlsHtml() {
  if (typeof window !== 'undefined' && window.__buddyNativeChrome) return '';
  return `<div class="csw-window-controls" role="group" aria-label="${tr('窗口操作')}">${[
    ['dock', tr('收回聊天'), 'minus'],
    ['maximize', tr('放大'), 'window-expand'],
  ]
    .map(
      ([action, label, icon]) =>
        `<button type="button" class="csw-icon" data-window-control="${action}" aria-label="${label}"${action === 'maximize' ? ' aria-pressed="false"' : ''}>${iconSvg(icon)}</button>`,
    )
    .join('')}</div>`;
}
export function installWindowControls(
  root,
  { dock, post, isBusy = () => false, error = (_error) => {} },
) {
  window.__buddyWindowControls?.destroy?.();
  const events = new AbortController();
  let state = {
      maximized: false,
      minimized: false,
      fullscreen: false,
      hidden: false,
      normalFrame: null,
    },
    pending = false,
    settlingUntil = 0;
  let timer = 0;
  const refresh = () => {
    root.querySelector('.csw-window-controls')?.setAttribute('aria-label', tr('窗口操作'));
    root.querySelector('[data-window-control=dock]')?.setAttribute('aria-label', tr('收回聊天'));
    for (const button of root.querySelectorAll('[data-window-control]'))
      button.disabled = pending || isBusy();
    const zoom = root.querySelector('[data-window-control="maximize"]');
    if (zoom) {
      const label = state.maximized ? tr('还原') : tr('放大');
      zoom.setAttribute('aria-label', label);
      zoom.removeAttribute('title');
      zoom.setAttribute('aria-pressed', String(state.maximized));
      zoom.innerHTML = iconSvg(state.maximized ? 'window-restore' : 'window-expand');
    }
    root.toggleAttribute('data-window-maximized', state.maximized);
    document.documentElement.toggleAttribute('data-buddy-maximized', state.maximized);
  };
  const unsubscribe = subscribeLocale(refresh);
  const controller = {
    refresh,
    visible: () => !state.hidden && !state.minimized && state.visible !== false,
    destroy() {
      unsubscribe();
      events.abort();
      clearTimeout(timer);
    },
    geometryTransient: () =>
      pending ||
      state.maximized ||
      state.minimized ||
      state.fullscreen ||
      performance.now() < settlingUntil,
    normalSize: () =>
      state.normalFrame ? [state.normalFrame.width - 24, state.normalFrame.height - 24] : null,
    update(next) {
      state = { ...state, ...next };
      pending = false;
      settlingUntil = performance.now() + 100;
      clearTimeout(timer);
      refresh();
    },
  };
  window.__buddyWindowControls = controller;
  root.addEventListener(
    'click',
    async (event) => {
      const button = event.target.closest('[data-window-control]');
      if (!button || pending || isBusy()) return;
      event.stopPropagation();
      pending = true;
      refresh();
      try {
        if (button.dataset.windowControl === 'dock') {
          await dock();
          pending = false;
          refresh();
        } else {
          timer = window.setTimeout(() => {
            pending = false;
            refresh();
            error(Error(tr('窗口操作未确认，请重试。')));
          }, 2000);
          post({ kind: 'toggle-maximize' });
        }
      } catch (e) {
        clearTimeout(timer);
        pending = false;
        refresh();
        error(e);
      }
    },
    { signal: events.signal },
  );
  post({ kind: 'window-state' });
  return controller;
}
