import { tr, subscribeLocale, getLocale } from '../../shared/i18n.js';
/* [INPUT]: The independent eyes anchor, confirmed main location and action/capability callbacks.
 * [OUTPUT]: An inline sidebar menu with staggered drops, current location, cancellable three-second close delay, handoff-aware actions and keyboard access.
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
    :host,*,*::before,*::after {transition:none;}
    :host {position:relative;font-family:system-ui,sans-serif;color:var(--menu-fg,#292929);width:56px;max-width:100%;height:0;margin-bottom:-8px;overflow:hidden;}
    :host([data-open]) {height:176px;margin-bottom:-4px;}
    .menu-shell {position:absolute;left:0;bottom:0;width:56px;max-width:100%;height:176px;pointer-events:none;}
    .menu-shell::before {content:'';position:absolute;inset:0;border-radius:12px;background:var(--menu-panel,transparent);}
    .hit {position:absolute;inset:0;border-radius:18px;pointer-events:none;}
    .slot {display:contents;}
    .drop {display:none;}
    button {position:absolute;left:6px;top:var(--top);display:flex;flex-direction:column;align-items:center;justify-content:center;
      width:44px;height:50px;box-sizing:border-box;padding:4px;border:0;border-radius:12px;background:transparent;color:inherit;
      font:500 11px/1.3 system-ui;gap:4px;cursor:pointer;opacity:0;pointer-events:none;visibility:hidden;}
    button>svg {width:18px;height:18px;flex:none;}
    button:hover {background:var(--menu-hover,#00000009);}button:active {background:var(--menu-hover,#00000012);}
    button:focus-visible {outline:2px solid currentColor;outline-offset:1px;}
    button[aria-current='true']::after {content:'';position:absolute;right:4px;top:5px;width:4px;height:4px;border-radius:50%;background:currentColor;opacity:.5;}
    button:disabled {--action-opacity:.3;cursor:default;}
    :host([data-open]) .hit {pointer-events:auto;}
    :host([data-open]) button {opacity:var(--action-opacity,1);pointer-events:auto;visibility:visible;}

    /* 远端先弹出，近端先收回。墨滴不参与命中，按钮在落位时才可见。 */
    @media (prefers-reduced-motion:no-preference) and (forced-colors:none) {
      :host {
        transition:height 240ms cubic-bezier(.56,0,.64,.82) 90ms,margin-bottom 240ms ease 90ms;
        & .menu-shell::before {opacity:0;transition:opacity 120ms ease-out 120ms;}
        & .drop {
          display:block;position:absolute;left:6px;top:calc(var(--top) + 3px);width:44px;height:44px;
          pointer-events:none;border-radius:50%;background:linear-gradient(#343438,#0c0c0d);
          box-shadow:inset 0 0 0 1px #ffffff38;
          /* 菜单高 176px，入口半高 14px，按钮中心距顶边 25px。 */
          translate:0 calc(176px + 14px - 25px - var(--top));scale:.36 .54;opacity:1;
          transition:translate 230ms cubic-bezier(.56,0,.64,.82) var(--return),
            scale 155ms ease-in var(--return),opacity 65ms ease-in calc(var(--return) + 35ms);
        }
        & .drop::after {
          content:'';position:absolute;inset:62% 28% -25%;border-radius:50%;transform-origin:center top;
          background:linear-gradient(#1b1b1d,#0c0c0d);transition:scale 90ms ease-in calc(var(--return) + 90ms);
        }
        & button {
          scale:.72;transition:opacity 75ms ease-out var(--return),scale 100ms ease-in var(--return),
            visibility 0s calc(var(--return) + 90ms),background-color 120ms ease-out;
        }
      }
      :host([data-open]) {
        transition:height 220ms cubic-bezier(.2,.8,.2,1),margin-bottom 220ms cubic-bezier(.2,.8,.2,1);
        & .menu-shell::before {opacity:1;transition:opacity 115ms ease-out 110ms;}
        & .drop {
          translate:0 0;scale:1;opacity:0;
          transition:translate 285ms cubic-bezier(.32,0,.22,1.09) var(--launch),
            scale 170ms cubic-bezier(.18,.85,.3,1.2) calc(var(--launch) + 90ms),
            opacity 95ms ease-out calc(var(--launch) + 170ms);
        }
        & .drop::after {scale:0;transition:scale 65ms ease-out calc(var(--launch) + 100ms);}
        & button {
          scale:1;transition:opacity 100ms ease-out calc(var(--launch) + 190ms),
            scale 150ms cubic-bezier(.22,1.6,.45,1) calc(var(--launch) + 190ms),
            visibility 0s calc(var(--launch) + 190ms),background-color 120ms ease-out;
        }
      }
      :host([data-keyboard]) .drop {visibility:hidden;}
      :host([data-keyboard]),:host([data-keyboard]) button,:host([data-keyboard]) .drop,
      :host([data-keyboard]) .drop::after,:host([data-keyboard]) .menu-shell::before {transition:none;}
    }
  </style><div class="menu-shell"><div class="hit"></div><div role="menu" aria-label="${tr('Palboo 快捷菜单')}">${actions
    .map(
      ([id, label, title, icon], i) => `
    <div class="slot" role="none" style="--top:${6 + i * 57}px;--launch:${i * 50}ms;--return:${(actions.length - 1 - i) * 45}ms">
      <div class="drop" aria-hidden="true"></div>
      <button type="button" role="menuitem" data-action="${id}" aria-label="${tr(title)}" tabindex="-1">${iconSvg(icon)}<span>${tr(label)}</span></button>
    </div>`,
    )
    .join('')}</div></div>`;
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
    if (destroyed || !anchor.isConnected || (open && !keyboard)) return;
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
    if (returnFocus) host.setAttribute('data-keyboard', '');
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
    } else if (e.key === 'Escape' && open) close(true);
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
