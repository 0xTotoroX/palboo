import { tr, subscribeLocale, getLocale } from '../../shared/i18n.js';
/* [INPUT]: The independent eyes anchor, confirmed main location and action/capability callbacks.
 * [OUTPUT]: Three round shortcuts with staggered drops, focus/hover labels, current location, cancellable close delay and keyboard access.
 * [POS]: Launcher presentation only; actions remain in the runtime coordinator.
 * [PROTOCOL]: Keep embedded/AGENTS.md in sync. */
import { iconSvg } from '../../shared/icons/index.js';
const actions = [
  ['inside', '在聊天内打开', 'dock'],
  ['outside', '在桌面打开', 'detach'],
  ['settings', '打开设置', 'settings'],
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
    :host {--menu-shadow:#12171e1c;}
    :host([data-theme="dark"]) {--menu-shadow:#0006;}
    .hit {position:absolute;inset:0;border-radius:18px;pointer-events:none;}
    .slot {display:contents;}
    .drop,button {position:absolute;inset-inline:0;margin-inline:auto;top:var(--top);
      width:min(48px,100%);aspect-ratio:1;box-sizing:border-box;border-radius:50%;}
    .drop {display:none;}
    button {display:grid;place-items:center;padding:0;border:1px solid var(--menu-border);
      background:var(--menu-bg);box-shadow:0 2px 5px var(--menu-shadow);color:inherit;
      cursor:pointer;opacity:0;pointer-events:none;visibility:hidden;}
    button>svg {width:24px;height:24px;pointer-events:none;}
    button:enabled:hover {background:linear-gradient(var(--menu-hover),var(--menu-hover)),var(--menu-bg);}
    button:enabled:active {transform:scale(.96);}
    button:focus-visible {outline:2px solid currentColor;outline-offset:1px;}
    button[aria-current='true']::after {content:'';position:absolute;right:8px;top:8px;width:5px;height:5px;border-radius:50%;background:currentColor;opacity:.72;}
    button:disabled {cursor:default;}
    button:disabled>svg {opacity:.35;}
    button[data-hint] {anchor-name:--launcher-action;}
    .hint {position:fixed;position-anchor:--launcher-action;position-area:right center;position-try-fallbacks:flip-inline;
      inset:auto;margin:0 9px;width:max-content;max-width:calc(100vw - 24px);padding:6px 11px;border:0;border-radius:16px;
      font:500 13px/1.4 system-ui,sans-serif;pointer-events:none;color:#fafaf8;background:#222321;
      box-shadow:inset 0 0 0 1px var(--menu-border),0 2px 5px var(--menu-shadow);}
    :host([data-open]) .hit {pointer-events:auto;}
    :host([data-open]) button {opacity:1;pointer-events:auto;visibility:visible;}

    /* 远端先弹出，近端先收回。墨滴不参与命中，按钮在落位时才可见。 */
    @media (prefers-reduced-motion:no-preference) and (forced-colors:none) {
      :host(:not([data-keyboard])) .hint:popover-open {animation:reveal-hint 90ms 170ms backwards;}
      @keyframes reveal-hint {from {opacity:0;}}
      :host {
        transition:height 240ms cubic-bezier(.56,0,.64,.82) 90ms,margin-bottom 240ms ease 90ms;
        & .drop {
          display:block;pointer-events:none;background:linear-gradient(#343438,#0c0c0d);
          box-shadow:inset 0 0 0 1px #ffffff38;
          /* 菜单高 176px，入口半高 14px，扣掉墨滴自身半高。 */
          translate:0 calc(176px + 14px - 50% - var(--top));scale:.36 .54;opacity:1;
          transition:translate 230ms cubic-bezier(.56,0,.64,.82) var(--return),
            scale 155ms ease-in var(--return),opacity 65ms ease-in calc(var(--return) + 35ms);
        }
        & .drop::after {
          content:'';position:absolute;inset:62% 28% -25%;border-radius:50%;transform-origin:center top;
          background:linear-gradient(#1b1b1d,#0c0c0d);transition:scale 90ms ease-in calc(var(--return) + 90ms);
        }
        & button {
          transition:opacity 75ms ease-out var(--return),visibility 0s calc(var(--return) + 90ms);
        }
        & button>svg {scale:.65;transition:scale 90ms ease-in var(--return);}
      }
      :host([data-open]) {
        transition:height 220ms cubic-bezier(.2,.8,.2,1),margin-bottom 220ms cubic-bezier(.2,.8,.2,1);
        & .drop {
          translate:0 0;scale:1;opacity:0;
          transition:translate 285ms cubic-bezier(.32,0,.22,1.09) var(--launch),
            scale 170ms cubic-bezier(.18,.85,.3,1.2) calc(var(--launch) + 90ms),
            opacity 95ms ease-in calc(var(--launch) + 190ms);
        }
        & .drop::after {scale:0;transition:scale 65ms ease-out calc(var(--launch) + 100ms);}
        & button {
          transition:opacity 95ms ease-out calc(var(--launch) + 190ms),visibility 0s calc(var(--launch) + 190ms);
        }
        & button>svg {scale:1;transition:scale 150ms cubic-bezier(.22,1.6,.45,1) calc(var(--launch) + 190ms);}
      }
      :host([data-keyboard]) .drop {visibility:hidden;}
      :host([data-keyboard]),:host([data-keyboard]) button,:host([data-keyboard]) .drop,
      :host([data-keyboard]) .drop::after,:host([data-keyboard]) button>svg {transition:none;}
    }
  </style><div class="menu-shell"><div class="hit"></div><div role="menu" aria-label="${tr('Palboo 快捷菜单')}">${actions
    .map(
      ([id, title, icon], i) => `
    <div class="slot" role="none" style="--top:${7 + i * 57}px;--launch:${i * 50}ms;--return:${(actions.length - 1 - i) * 45}ms">
      <div class="drop" aria-hidden="true"></div>
      <button type="button" role="menuitem" data-action="${id}" aria-label="${tr(title)}" tabindex="-1">${iconSvg(icon)}</button>
    </div>`,
    )
    .join('')}</div></div><span class="hint" popover="manual" aria-hidden="true"></span>`;
  const hint = shadow.querySelector('.hint');
  anchor.before(host);
  let open = false,
    enterTimer = 0,
    leaveTimer = 0,
    busy = false,
    destroyed = false;
  const events = new AbortController();
  const listen = (node, event, handler) =>
    node.addEventListener(event, handler, { signal: events.signal });
  // 只有提示进入顶层，避免被窄栏裁切。圆钮和点击区域留在原侧栏。
  function showHint(button) {
    shadow.querySelector('[data-hint]')?.removeAttribute('data-hint');
    if (!button || !open || !host.isConnected) {
      if (hint.matches(':popover-open')) hint.hidePopover();
      return;
    }
    button.setAttribute('data-hint', '');
    hint.textContent = button.getAttribute('aria-label');
    if (!hint.matches(':popover-open')) hint.showPopover();
  }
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
      const label = tr(item[1]);
      button.setAttribute('aria-label', label);
      if (button.hasAttribute('data-hint') && hint.textContent !== label) hint.textContent = label;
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
    showHint(null);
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
  for (const button of shadow.querySelectorAll('button')) {
    listen(button, 'pointerenter', () => showHint(button));
    listen(button, 'pointerleave', () => showHint(null));
    listen(button, 'focus', () => {
      if (button.matches(':focus-visible')) showHint(button);
    });
    listen(button, 'blur', () => showHint(null));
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
  }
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
