/* [INPUT]: Official ChatGPT webview, model feature and new-chat scope preferences.
 * [OUTPUT]: A Palboo entry and on-demand model list backed by the current chat's native menu.
 * [POS]: Isolated Chat surface; content, focus and menu requests stay in this document.
 * [PROTOCOL]: 变更时检查 codex/AGENTS.md。 */
import { chatModelTarget, readChatModels } from './chat-model-picker.js';
import { iconSvg } from '../shared/icons/index.js';
import { getLocale, tr } from '../shared/i18n.js';

export function createChatModelPanel(container, shadow, outlineView, css) {
  let enabled = false,
    allowNew = false,
    generation = 0,
    owner = null,
    groups = [],
    busy = false;
  const entry = document.createElement('button');
  entry.type = 'button';
  entry.dataset.palbooChatModels = '';
  entry.innerHTML = iconSvg('feature-model');
  const view = document.createElement('section');
  view.className = 'feature-view chat-model-view';
  view.hidden = true;
  view.innerHTML =
    '<header class="feature-head"><strong></strong><button type="button" data-back></button><button type="button" data-refresh></button><button type="button" data-close></button></header><div class="feature-body" aria-live="polite"></div>';
  const body = view.querySelector('.feature-body');
  function control(selector, icon) {
    const button = /** @type {HTMLButtonElement} */ (view.querySelector(selector));
    button.innerHTML = iconSvg(icon);
    return button;
  }
  const back = control('[data-back]', 'back');
  const refresh = control('[data-refresh]', 'refresh');
  const closeButton = control('[data-close]', 'close');
  const controls = new Map([
    [entry, '选择模型'],
    [back, '返回'],
    [refresh, '刷新'],
    [closeButton, '关闭'],
  ]);
  let locale;
  function labels() {
    if (locale === getLocale()) return;
    locale = getLocale();
    for (const [node, label] of controls) {
      node.title = tr(label);
      node.setAttribute('aria-label', tr(label));
    }
    view.querySelector('strong').textContent = tr('选择模型');
    view.setAttribute('aria-label', tr('选择模型'));
  }
  const inScope = () =>
    enabled &&
    (/\/c\/[^/]+\/?$/.test(location.pathname) ||
      (allowNew && (location.pathname === '/' || /^\/g\/[^/]+\/?$/.test(location.pathname))));
  function reset() {
    generation++;
    busy = false;
    owner = null;
    groups = [];
    if (!view.hidden) {
      view.hidden = true;
      outlineView.hidden = false;
      container.hidden = true;
      view.remove();
    }
    entry.setAttribute('aria-expanded', 'false');
    body.replaceChildren();
  }
  function close() {
    reset();
    if (entry.isConnected) entry.focus({ preventScroll: true });
  }
  async function load(choice = null, nextGroups = groups) {
    if (!owner || busy) return;
    const session = generation,
      target = owner;
    const current = () => session === generation && inScope() && !view.hidden && !container.hidden;
    const previousGroups = groups;
    groups = nextGroups;
    busy = true;
    refresh.setAttribute('aria-disabled', 'true');
    body.setAttribute('aria-busy', 'true');
    try {
      const entries = await readChatModels(target, groups, choice, current);
      if (!current()) return;
      // A menu read may outlive a Tab or a click outside. Use focus at replacement time.
      const active = shadow.activeElement;
      const focusedRow = body.contains(active) ? active : null;
      const parentGroup =
        active === back && groups.length < previousGroups.length ? previousGroups.at(-1) : null;
      const sameGroup = previousGroups === groups;
      const key = sameGroup ? focusedRow?.dataset.modelKey : parentGroup;
      const isGroup = Boolean(parentGroup || focusedRow?.hasAttribute('aria-haspopup'));
      let nextFocus = null;
      if (focusedRow || parentGroup) nextFocus = !sameGroup && groups.length ? back : refresh;
      const fragment = document.createDocumentFragment();
      for (const option of entries) {
        const row = document.createElement('button');
        row.type = 'button';
        row.className = 'chat-model-option';
        row.dataset.modelKey = option.key;
        row.textContent = option.label;
        if (key === option.key && isGroup === option.group) nextFocus = row;
        if (option.group) row.setAttribute('aria-haspopup', 'true');
        else row.setAttribute('aria-pressed', String(option.selected));
        if (option.selected) row.insertAdjacentHTML('beforeend', iconSvg('check'));
        row.addEventListener('click', () => {
          if (!current() || busy) return;
          if (option.group) void load(null, [...groups, option.key]);
          else void load(option);
        });
        fragment.append(row);
      }
      body.replaceChildren(fragment);
      back.hidden = !groups.length;
      nextFocus?.focus({ preventScroll: true });
    } catch (err) {
      if (current()) {
        const active = shadow.activeElement;
        const removingFocus = body.contains(active) || (active === back && !groups.length);
        back.hidden = !groups.length;
        body.textContent = tr(err instanceof Error ? err.message : '刷新失败，请重试');
        if (removingFocus) refresh.focus({ preventScroll: true });
      }
    } finally {
      if (current()) {
        busy = false;
        refresh.removeAttribute('aria-disabled');
        body.removeAttribute('aria-busy');
      }
    }
  }
  let mounted = null;
  function sync() {
    if (!inScope()) {
      entry.remove();
      mounted = null;
      if (owner) reset();
      return;
    }
    // Stable Chat leases use the retained controls; every explicit selection re-resolves identity.
    if (
      mounted &&
      mounted.path === location.pathname &&
      entry.isConnected &&
      mounted.button.isConnected &&
      mounted.editor.isConnected &&
      mounted.button.getClientRects().length &&
      mounted.editor.getClientRects().length
    )
      return;
    const target = chatModelTarget();
    mounted = target;
    if (
      owner &&
      (target?.editor !== owner.editor ||
        target?.button !== owner.button ||
        owner.path !== location.pathname)
    )
      reset();
    if (!target) {
      entry.remove();
      return;
    }
    const rail = [
      ...document.querySelectorAll('nav[aria-label],aside nav,[data-testid="sidebar"]'),
    ].find((n) => !n.closest('main,[role="dialog"]') && n.getBoundingClientRect().width > 0);
    const parent = rail || target.button.parentElement;
    if (entry.parentElement !== parent) {
      if (rail) rail.prepend(entry);
      else target.button.after(entry);
    }
  }
  entry.addEventListener('click', () => {
    if (owner && !view.hidden) {
      close();
      return;
    }
    if (!inScope()) return;
    owner = chatModelTarget();
    if (!owner) {
      sync();
      return;
    }
    generation++;
    groups = [];
    if (!container.isConnected) document.body.append(container);
    shadow.append(view);
    outlineView.hidden = true;
    view.hidden = false;
    container.hidden = false;
    entry.setAttribute('aria-expanded', 'true');
    refresh.focus({ preventScroll: true });
    void load();
  });
  closeButton.addEventListener('click', close);
  refresh.addEventListener('click', () => void load());
  back.addEventListener('click', () => {
    if (!busy && groups.length) void load(null, groups.slice(0, -1));
  });
  view.addEventListener('keydown', (e) => {
    if (e.key === 'Escape') {
      e.stopPropagation();
      close();
    }
  });
  return {
    update(settings) {
      const on = Boolean(settings.modelSwitching),
        scope = Boolean(settings.newChat);
      if (on && !css.isConnected) document.head.append(css);
      if (!on && !enabled) return;
      if (!on && !settings.enabled) css.remove();
      enabled = on;
      allowNew = scope;
      labels();
      sync();
    },
    // Opening the answer outline hands the shared container back to its original view.
    leave: reset,
    active: () => !view.hidden,
    destroy() {
      enabled = false;
      reset();
      entry.remove();
      view.remove();
    },
  };
}
