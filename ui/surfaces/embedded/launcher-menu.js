import { tr, subscribeLocale, getLocale } from '../../shared/i18n.js';
/* [INPUT]: The independent eyes anchor, confirmed main location and action/capability callbacks.
 * [OUTPUT]: An inline sidebar menu with the current location indicator, cancellable three-second close delay, handoff-aware actions, keyboard access and shared launcher feedback.
 * [POS]: Launcher presentation only; actions remain in the runtime coordinator.
 * [PROTOCOL]: Keep embedded/AGENTS.md in sync. */
import { iconSvg } from '../../shared/icons/index.js';
const actions = [
  ['inside', '内', '在聊天内打开', 'dock'],
  ['outside', '外', '在桌面打开', 'detach'],
  ['settings', '设置', '打开设置', 'settings'],
];
export function createLauncherMenu(anchor, options) {
  const host = document.createElement('div');
  host.setAttribute('data-palboo-launcher-menu', '');
  host.inert = true;
  host.style.cssText = 'display:block;flex:none;align-self:center;pointer-events:none;';
  const shadow = host.attachShadow({ mode: 'open' });
  shadow.innerHTML = `<style>
    :host {position:relative;font-family:system-ui,sans-serif;color:var(--menu-fg,#292929);width:56px;max-width:100%;height:0;margin-bottom:-8px;overflow:hidden;transition:height 220ms cubic-bezier(.2,.8,.2,1),margin-bottom 220ms cubic-bezier(.2,.8,.2,1);}
    :host([data-open]) {height:176px;margin-bottom:-4px;}
    .menu-shell {position:absolute;left:0;bottom:0;width:56px;max-width:100%;height:176px;pointer-events:none;}
    .hit {position:absolute;inset:0;border-radius:18px;pointer-events:none;}
    button {position:absolute;left:6px;top:var(--top);display:flex;flex-direction:column;align-items:center;justify-content:center;
      width:44px;height:50px;box-sizing:border-box;padding:4px;border:0;border-radius:12px;background:transparent;color:inherit;
      font:500 11px/1.3 system-ui;gap:4px;cursor:pointer;opacity:0;pointer-events:none;
      transform:translateY(var(--enter-y,10px));transition:opacity 100ms ease-out,transform 180ms cubic-bezier(.2,.85,.2,1),background-color 120ms ease-out;}
    button>svg {width:18px;height:18px;flex:none;}
    button:hover {background:var(--menu-hover,#00000009);}button:active {background:var(--menu-hover,#00000012);}
    button:focus-visible {outline:2px solid currentColor;outline-offset:1px;}
    button[aria-current='true']::after {content:'';position:absolute;right:4px;top:5px;width:4px;height:4px;border-radius:50%;background:currentColor;opacity:.5;}
    button:disabled {opacity:.3!important;cursor:default;}
    :host([data-open]) .hit {pointer-events:auto;}
    :host([data-open]) button {opacity:1;pointer-events:auto;transform:translateY(0);transition-delay:var(--delay,0ms);}
    :host([data-keyboard]),:host([data-keyboard]) * {transition:none!important;}
    @media(prefers-reduced-motion:reduce) {:host,*{transition:none!important;}}
  </style><div class="menu-shell"><div class="hit"></div><div role="menu" aria-label="${tr('Palboo 快捷菜单')}">${actions.map(([id, label, title, icon], i) => `<button type="button" role="menuitem" data-action="${id}" aria-label="${tr(title)}" style="--top:${6 + i * 57}px;--delay:${(2 - i) * 20}ms" tabindex="-1">${iconSvg(icon)}<span>${tr(label)}</span></button>`).join('')}</div></div>`;
  anchor.before(host);
  let open = false,
    enterTimer = 0,
    leaveTimer = 0,
    busy = false,
    destroyed = false;
  const events = new AbortController();
  const listen = (node, event, handler) =>
    node.addEventListener(event, handler, { signal: events.signal });
  function place() {
    const root = anchor.getRootNode();
    const rail = root instanceof ShadowRoot ? root.host.parentElement || anchor : anchor;
    const style = getComputedStyle(rail);
    const value = options();
    const { colors = {}, theme = 'light' } = value.appearance?.() || value;
    host.dataset.theme = theme;
    host.style.setProperty(
      '--menu-bg',
      colors['surface-opaque'] || (theme === 'dark' ? '#252525' : '#fff'),
    );
    host.style.setProperty('--menu-fg', colors.text || style.color);
    host.style.setProperty(
      '--menu-hover',
      colors.hover || `color-mix(in srgb, ${style.color} 8%, transparent)`,
    );
    host.style.setProperty(
      '--menu-border',
      colors.divider || `color-mix(in srgb, ${style.color} 12%, transparent)`,
    );
  }
  function update() {
    const value = options();
    host.lang = getLocale();
    shadow.querySelector('[role=menu]').setAttribute('aria-label', tr('Palboo 快捷菜单'));
    for (const button of shadow.querySelectorAll('button')) {
      const item = actions.find(([id]) => id === button.dataset.action);
      button.setAttribute('aria-label', tr(item[2]));
      button.querySelector('span').textContent = tr(item[1]);
      button.disabled =
        busy ||
        (value.switching && button.dataset.action !== 'settings') ||
        (button.dataset.action === 'outside' && value.outsideAvailable === false);
      button.setAttribute('aria-current', String(button.dataset.action === value.currentLocation));
    }
    if (open) place();
  }
  function show(keyboard = false) {
    clearTimeout(enterTimer);
    clearTimeout(leaveTimer);
    if (destroyed || !anchor.isConnected) return;
    place();
    update();
    open = true;
    host.inert = false;
    host.toggleAttribute('data-keyboard', keyboard);
    host.setAttribute('data-open', '');
    anchor.setAttribute('aria-expanded', 'true');
    for (const button of shadow.querySelectorAll('button')) button.tabIndex = 0;
    if (keyboard)
      [...shadow.querySelectorAll('button')].find((button) => !button.disabled)?.focus();
  }
  function close(returnFocus = false) {
    clearTimeout(enterTimer);
    clearTimeout(leaveTimer);
    open = false;
    host.removeAttribute('data-open');
    if (!returnFocus && shadow.activeElement instanceof HTMLElement) shadow.activeElement.blur();
    host.inert = true;
    anchor.setAttribute('aria-expanded', 'false');
    for (const button of shadow.querySelectorAll('button')) button.tabIndex = -1;
    if (returnFocus) anchor.focus();
  }
  function leave() {
    if (destroyed) return;
    clearTimeout(enterTimer);
    clearTimeout(leaveTimer);
    leaveTimer = window.setTimeout(() => {
      if (!busy && !shadow.activeElement) close();
    }, 3000);
  }
  listen(anchor, 'pointerenter', (e) => {
    if (e.pointerType !== 'touch') {
      clearTimeout(leaveTimer);
      enterTimer = window.setTimeout(() => show(), 110);
    }
  });
  listen(anchor, 'pointerleave', leave);
  listen(host, 'pointerenter', () => {
    clearTimeout(leaveTimer);
  });
  listen(host, 'pointerleave', leave);
  listen(anchor, 'keydown', (e) => {
    if (['ArrowRight', 'ArrowUp', 'ArrowDown'].includes(e.key)) {
      e.preventDefault();
      show(true);
    } else if (e.key === 'Escape') close();
  });
  listen(shadow, 'keydown', (e) => {
    if (e.key === 'Escape') {
      e.preventDefault();
      e.stopPropagation();
      close(true);
      return;
    }
    if (['ArrowRight', 'ArrowDown', 'ArrowLeft', 'ArrowUp'].includes(e.key)) {
      e.preventDefault();
      const items = [...shadow.querySelectorAll('button')].filter((button) => !button.disabled);
      const i = items.findIndex((item) => item === shadow.activeElement);
      items[
        (i + (['ArrowRight', 'ArrowDown'].includes(e.key) ? 1 : items.length - 1)) % items.length
      ]?.focus();
    }
  });
  listen(shadow, 'focusout', () => {
    setTimeout(() => {
      if (!shadow.activeElement) leave();
    }, 0);
  });
  listen(document, 'pointerdown', (e) => {
    if (!e.composedPath().includes(anchor) && !e.composedPath().includes(host)) close();
  });
  listen(window, 'blur', () => close());
  listen(window, 'resize', () => close());
  listen(document, 'scroll', () => {
    if (open) place();
  });
  for (const button of shadow.querySelectorAll('button'))
    listen(button, 'click', async (e) => {
      e.stopPropagation();
      if (busy) return;
      busy = true;
      update();
      try {
        await options().action?.(button.dataset.action);
        if (!destroyed) close();
      } catch (error) {
        if (!destroyed) options().onError?.(String(error?.message || error));
      } finally {
        busy = false;
        if (!destroyed) update();
      }
    });
  const unsubscribe = subscribeLocale(update);
  update();
  anchor.setAttribute('aria-haspopup', 'menu');
  return {
    update,
    close,
    destroy() {
      destroyed = true;
      unsubscribe();
      close();
      events.abort();
      host.remove();
      anchor.removeAttribute('aria-haspopup');
      anchor.removeAttribute('aria-expanded');
    },
  };
}
