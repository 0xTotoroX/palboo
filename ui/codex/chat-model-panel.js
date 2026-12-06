/* [INPUT]: Official ChatGPT webview, visible navigation, model feature and new-chat scope preferences.
 * [OUTPUT]: A Palboo entry and on-demand model list backed by the current chat's native menu.
 * [POS]: Isolated Chat surface; content, focus and menu requests stay in this document.
 * [PROTOCOL]: 变更时检查 codex/AGENTS.md。 */
import {
  chatModelTarget,
  retainsChatModelTarget,
  readChatModels,
  ChatModelError,
  unconfirmedChatModel,
} from './chat-model-picker.js';
import { iconSvg } from '../shared/icons/index.js';
import { getLocale, tr } from '../shared/i18n.js';
import { createFloatingFeedback } from '../shared/floating-feedback-dom.js';

const sidebar = '[data-testid="sidebar"],aside nav,aside [role="navigation"]';
const navigation = `${sidebar},nav[aria-label],[role="navigation"][aria-label]`;
const outsideNavigation =
  'main,dialog,[role="dialog"],[hidden],[inert],[aria-hidden="true"],.thread-scroll-container,[data-content-search-turn-key],[contenteditable="true"]';
const checkNativeModel = '仍无法确认当前模型。请在 ChatGPT 的模型菜单中核对。';
const sameTarget = (a, b) =>
  a && b && a.editor === b.editor && a.button === b.button && a.path === b.path;

function visibleRail(node) {
  if (
    !node.matches(navigation) ||
    !node.checkVisibility({ opacityProperty: true, visibilityProperty: true })
  )
    return false;
  const bounds = node.getBoundingClientRect();
  // An empty navigation can acquire its height from our button.
  return (
    bounds.width > 0 &&
    bounds.right > 0 &&
    bounds.left < innerWidth &&
    bounds.bottom >= 0 &&
    bounds.top < innerHeight
  );
}

function findRail() {
  let fallback = null;
  const walk = document.createTreeWalker(document.body, NodeFilter.SHOW_ELEMENT, {
    acceptNode(node) {
      if (!(node instanceof Element) || node.matches(outsideNavigation))
        return NodeFilter.FILTER_REJECT;
      if (!visibleRail(node)) return NodeFilter.FILTER_SKIP;
      if (node.matches(sidebar)) return NodeFilter.FILTER_ACCEPT;
      // A named navigation is usable while the sidebar loads. Its links need no inspection.
      fallback ??= node;
      return NodeFilter.FILTER_REJECT;
    },
  });
  const next = walk.nextNode();
  return next instanceof Element ? next : fallback;
}

export function createChatModelPanel(container, shadow, outlineView, css) {
  let enabled = false,
    allowNew = false,
    generation = 0,
    owner = null,
    groups = [],
    busy = false,
    blocked = false,
    verificationTarget = null,
    noticeKey = '',
    floating = null;
  const entry = document.createElement('button');
  entry.type = 'button';
  entry.className = 'palboo-chat-model-entry';
  entry.dataset.palbooChatModels = '';
  entry.innerHTML = iconSvg('feature-model');
  const view = document.createElement('section');
  view.className = 'feature-view chat-model-view';
  view.hidden = true;
  view.innerHTML =
    '<header class="feature-head"><strong></strong><button type="button" data-back></button><button type="button" data-refresh></button><button type="button" data-close></button></header><div data-model-notice role="status" hidden></div><div class="feature-body"></div>';
  const body = view.querySelector('.feature-body');
  const notice = /** @type {HTMLDivElement} */ (view.querySelector('[data-model-notice]'));
  notice.style.cssText =
    'padding:4px 8px;color:inherit;line-height:1.5;overflow-wrap:anywhere;max-block-size:50%;overflow:auto';
  const errorNotice = document.createElement('div');
  errorNotice.setAttribute('role', 'alert');
  function renderNotice() {
    const node = floating ? errorNotice : notice;
    const text = noticeKey ? tr(noticeKey) : '';
    notice.hidden = !!floating || !noticeKey;
    if (node.textContent !== text) node.textContent = text;
  }
  function status(key, failed = false) {
    floating?.destroy();
    floating = null;
    errorNotice.remove();
    noticeKey = key;
    if (failed) {
      floating = createFloatingFeedback(refresh, {
        dismissible: key !== unconfirmedChatModel && key !== checkNativeModel,
        onDismiss: () => status(''),
      });
      floating.content.append(errorNotice);
    }
    renderNotice();
    floating?.show();
  }
  function disableOptions(uncertain = false) {
    for (const row of body.querySelectorAll('button')) {
      row.setAttribute('aria-disabled', 'true');
      if (uncertain) {
        row.removeAttribute('aria-pressed');
        row.querySelector('svg')?.remove();
      }
    }
  }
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
    renderNotice();
  }
  const inScope = () =>
    enabled &&
    (/\/c\/[^/]+\/?$/.test(location.pathname) ||
      (allowNew && (location.pathname === '/' || /^\/g\/[^/]+\/?$/.test(location.pathname))));
  function reset() {
    generation++;
    busy = false;
    blocked = false;
    owner = null;
    groups = [];
    status('');
    refresh.removeAttribute('aria-disabled');
    body.removeAttribute('aria-busy');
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
    if (!owner || busy || (choice && blocked)) return;
    const session = generation,
      target = owner;
    const current = () => session === generation && inScope() && !view.hidden && !container.hidden;
    const checkingSelection = () => sameTarget(target, verificationTarget);
    busy = true;
    status(body.childElementCount ? '' : '正在读取 ChatGPT 的模型…');
    refresh.setAttribute('aria-disabled', 'true');
    body.setAttribute('aria-busy', 'true');
    disableOptions();
    try {
      const entries = await readChatModels(target, nextGroups, choice, current, () => {
        verificationTarget = target;
      });
      if (!current()) return;
      // A menu read may outlive a Tab or a click outside. Use focus at replacement time.
      const active = shadow.activeElement;
      const focusedRow = body.contains(active) ? active : null;
      const parentGroup =
        active === back && nextGroups.length < groups.length ? groups.at(-1) : null;
      const sameGroup = groups === nextGroups;
      const key = sameGroup ? focusedRow?.dataset.modelKey : parentGroup;
      const isGroup = Boolean(parentGroup || focusedRow?.hasAttribute('aria-haspopup'));
      let nextFocus = null;
      if (focusedRow || parentGroup) nextFocus = !sameGroup && nextGroups.length ? back : refresh;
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
          if (!current() || busy || blocked) return;
          if (option.group) void load(null, [...groups, option.key]);
          else void load(option);
        });
        fragment.append(row);
      }
      groups = nextGroups;
      if (checkingSelection() && entries.some((option) => option.selected))
        verificationTarget = null;
      blocked = Boolean(checkingSelection());
      body.replaceChildren(fragment);
      back.hidden = !groups.length;
      if (blocked) {
        disableOptions(true);
        status(checkNativeModel, true);
      } else status('');
      (blocked && focusedRow ? refresh : nextFocus)?.focus({ preventScroll: true });
    } catch (err) {
      if (current()) {
        const key = err instanceof ChatModelError ? err.message : '刷新失败，请重试';
        const wasFocused = body.contains(shadow.activeElement);
        const uncertain = checkingSelection();
        blocked = true;
        disableOptions(uncertain);
        status(uncertain ? (choice ? unconfirmedChatModel : checkNativeModel) : key, true);
        if (wasFocused) refresh.focus({ preventScroll: true });
      }
    } finally {
      if (current()) {
        busy = false;
        refresh.removeAttribute('aria-disabled');
        body.removeAttribute('aria-busy');
      }
    }
  }
  let mounted = null,
    rail = null;
  const liveEntries = document.getElementsByClassName(entry.className);
  let firstMount = true;
  function clearCopies() {
    // Older entries only had a data attribute. Later leases use the live collection and
    // take a snapshot only when a host has copied our button without its listeners.
    if (
      !firstMount &&
      (!liveEntries.length || (liveEntries.length === 1 && liveEntries[0] === entry))
    )
      return;
    const copies = firstMount
      ? document.querySelectorAll('button[data-palboo-chat-models]')
      : [...liveEntries];
    firstMount = false;
    for (const node of copies) {
      if (
        node !== entry &&
        node.matches('button[data-palboo-chat-models]') &&
        !node.closest(
          'article,[data-content-search-turn-key],[data-message-author-role],[contenteditable="true"]',
        )
      )
        node.remove();
    }
  }
  function sync() {
    clearCopies();
    if (!inScope()) {
      entry.remove();
      mounted = null;
      rail = null;
      if (owner) reset();
      return;
    }
    // A visible list belongs to a unique live composer. Idle leases reuse its known controls.
    const target =
      !owner && mounted && retainsChatModelTarget(mounted) ? mounted : chatModelTarget();
    mounted = target;
    if (verificationTarget && target && !sameTarget(verificationTarget, target))
      verificationTarget = null;
    if (owner && !sameTarget(owner, target)) reset();
    if (!target) {
      entry.remove();
      rail = null;
      return;
    }
    if (
      !rail?.isConnected ||
      !rail.matches(sidebar) ||
      rail.closest(outsideNavigation) ||
      !visibleRail(rail)
    )
      rail = findRail();
    const parent = rail || target.button.parentElement;
    if (
      entry.parentElement !== parent ||
      (!rail && entry.previousElementSibling !== target.button)
    ) {
      const focused = document.activeElement === entry;
      if (rail) rail.prepend(entry);
      else target.button.after(entry);
      if (focused) entry.focus({ preventScroll: true });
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
      mounted = null;
      entry.remove();
      return;
    }
    generation++;
    groups = [];
    back.hidden = true;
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
      if (!firstMount) clearCopies();
      enabled = false;
      verificationTarget = null;
      reset();
      entry.remove();
      view.remove();
    },
  };
}
