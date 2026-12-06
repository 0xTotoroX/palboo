/* [INPUT]: Ordinary Chat's visible official model trigger, menu and composer identity.
 * [OUTPUT]: On-demand ChatGPT model choices, guarded selection and native result readback.
 * [POS]: DOM-only Chat adapter. It has no Work binding, model API or composer write access.
 * [PROTOCOL]: 变更时检查 codex/AGENTS.md。 */
const triggerSelector =
  'button:is([data-testid="model-switcher-dropdown-button"],[data-testid="model-selector-button"],' +
  '[aria-haspopup]:is([aria-label^="Model selector" i],[aria-label^="模型选择"]))';
const menuSelector = '[role="menu"],[role="listbox"]';
const editorSelector = '#prompt-textarea,main .ProseMirror[contenteditable="true"],form textarea';
const stale = '聊天或输入框已切换。请重新打开模型选择器。';
const unavailable = '无法读取 ChatGPT 的模型菜单。请关闭已打开的菜单后刷新。';
const optionsChanged = 'ChatGPT 的模型选项已变化。请刷新后重新选择。';
export const unconfirmedChatModel = '模型切换结果尚未确认，请刷新核对';
export class ChatModelError extends Error {}
const norm = (v) => v?.trim().replace(/\s+/g, ' ') || '';
/** @param {unknown} node @returns {node is HTMLElement} */
const visible = (node) =>
  node instanceof HTMLElement &&
  node.isConnected &&
  node.getClientRects().length > 0 &&
  getComputedStyle(node).visibility === 'visible';
/** @param {string} selector @param {ParentNode} [root] */
const shown = (selector, root = document) => [...root.querySelectorAll(selector)].filter(visible);

// Hosts may name the popup, one of its options, or the container around it.
function controlledMenu(ids) {
  const menus = new Set();
  for (const id of ids.trim().split(/\s+/)) {
    const linked = document.getElementById(id);
    if (!linked) continue;
    const parent = linked.closest(menuSelector);
    if (parent) {
      if (visible(parent)) menus.add(parent);
    } else {
      for (const menu of shown(menuSelector, linked)) menus.add(menu);
    }
  }
  return menus.size === 1 ? menus.values().next().value : null;
}

const unavailableControl = '[role="dialog"],dialog,[hidden],[inert],[aria-hidden="true"]';
const outsideChat = `${unavailableControl},aside,nav`;
/** @param {Element} node @param {string} outside @returns {node is HTMLElement} */
const availableControl = (node, outside) =>
  node instanceof HTMLElement &&
  node.isConnected &&
  !node.closest(outside) &&
  node.checkVisibility({ opacityProperty: true, visibilityProperty: true });

export function retainsChatModelTarget({ editor, button, path }) {
  return (
    path === location.pathname &&
    editor.matches(editorSelector) &&
    availableControl(editor, outsideChat) &&
    button.matches(triggerSelector) &&
    availableControl(button, unavailableControl)
  );
}

export function chatModelTarget() {
  // The three selectors overlap on real composers. Keep duplicate IDs on different nodes distinct.
  const candidates = new Set([
    ...document.querySelectorAll('#prompt-textarea'),
    ...document.getElementsByClassName('ProseMirror'),
    ...document.getElementsByTagName('textarea'),
  ]);
  const editors = [...candidates].filter(
    (e) => e.matches(editorSelector) && availableControl(e, outsideChat),
  );
  if (editors.length !== 1) return null;
  const buttons = [...document.querySelectorAll(triggerSelector)].filter((b) =>
    availableControl(b, unavailableControl),
  );
  if (buttons.length !== 1) return null;
  return { button: buttons[0], editor: editors[0], path: location.pathname };
}

function menuEntries(menu) {
  const entries = [];
  const seen = new Set();
  for (const item of shown('[role="option"],[role^="menuitem"]', menu)) {
    if (item.closest(menuSelector) !== menu || item.matches('[aria-disabled="true"],:disabled'))
      continue;
    const id = item.getAttribute('data-testid') || '';
    const label = norm(item.getAttribute('aria-label') || item.innerText.split('\n')[0]);
    const group = item.getAttribute('aria-haspopup') === 'menu';
    if (!label || item.getAttribute('role') === 'menuitemcheckbox') continue;
    if (group) {
      if (!/model|模型/i.test(id + ' ' + label)) continue;
    } else if (
      !item.matches('[role="option"],[role="menuitemradio"],[aria-checked]') &&
      !/^model-switcher-(?!dropdown|settings|config)/.test(id) &&
      !/^(?:(?:ChatGPT\s+)?(?:GPT[-\s]?\d|o\d)|Auto\b|Instant\b|Thinking\b|Pro$|自动$|即时$|思考$)/i.test(
        label,
      )
    )
      continue;
    const key = id || label;
    if (seen.has(key)) throw new ChatModelError(unavailable);
    seen.add(key);
    const selected =
      item.matches('[aria-selected="true"],[aria-checked="true"],[data-state="checked"]') ||
      Boolean(item.querySelector('[data-testid="selected-model"],[data-state="checked"]'));
    entries.push({ item, key, label, selected, group });
  }
  return entries;
}

function selectedEntry(entries, button) {
  const choices = entries.filter((entry) => !entry.group);
  const marked = choices.filter((entry) => entry.selected);
  const visibleLabel = norm(button.innerText);
  const triggerLabel = norm(button.getAttribute('aria-label'));
  const confirmed = marked.length
    ? marked
    : choices.filter(
        (entry) => entry.label === visibleLabel || triggerLabel.endsWith(' ' + entry.label),
      );
  return confirmed.length === 1 ? confirmed[0] : null;
}

async function until(check, valid) {
  const end = performance.now() + 850;
  do {
    if (!valid()) throw new ChatModelError(stale);
    const value = check();
    if (value) return value;
    await new Promise((resolve) => setTimeout(resolve, 18));
  } while (performance.now() < end);
  throw new ChatModelError(unavailable);
}

const keypress = (node, key) =>
  node.dispatchEvent(
    new KeyboardEvent('keydown', { key, code: key, bubbles: true, cancelable: true }),
  );

export async function readChatModels(target, groups, choice, isCurrent, onSelect = () => {}) {
  const { button, editor, path } = target;
  const valid = () => {
    if (!isCurrent() || path !== location.pathname) return false;
    const now = chatModelTarget();
    return now?.editor === editor && now.button === button;
  };
  if (!valid()) throw new ChatModelError(stale);
  if (
    button.matches(':disabled,[aria-disabled="true"]') ||
    shown(menuSelector).length ||
    shown('[role="dialog"][aria-modal="true"],dialog[open]').length
  )
    throw new ChatModelError(unavailable);
  // The host may focus its trigger on open or Escape. Retain the last actual
  // control outside that menu, including a Palboo button inside its shadow root.
  let focus = document.activeElement?.shadowRoot?.activeElement || document.activeElement;
  function trackFocus(event) {
    const node = event.composedPath()[0];
    if (node instanceof HTMLElement && node !== button && !node.closest(menuSelector)) focus = node;
  }
  const openedMenus = [];
  async function open(trigger, owner) {
    const before = new Set(shown(menuSelector));
    const identify = () => {
      const ids = trigger.getAttribute('aria-controls')?.trim();
      if (ids) {
        const menu = controlledMenu(ids);
        return menu && !before.has(menu) ? menu : null;
      }
      const menus = shown(menuSelector).filter((m) => !before.has(m));
      return menus.length === 1 && trigger.getAttribute('aria-expanded') === 'true'
        ? menus[0]
        : null;
    };
    if (owner) keypress(trigger, 'ArrowRight');
    else button.click();
    await Promise.resolve();
    // Some native menu triggers open on a keyboard event instead of click.
    if (!owner && !identify() && button.getAttribute('aria-expanded') !== 'true' && valid())
      keypress(button, 'ArrowDown');
    const menu = await until(identify, valid);
    openedMenus.push(menu);
    return menu;
  }
  async function walk() {
    let menu = await open(button, null);
    for (const group of groups) {
      const next = menuEntries(menu).find((e) => e.group && e.key === group);
      if (!valid()) throw new ChatModelError(stale);
      if (!next) throw new ChatModelError(optionsChanged);
      menu = await open(next.item, menu);
    }
    return menu;
  }
  function close() {
    const root = openedMenus[0];
    for (const menu of openedMenus.splice(0).reverse()) {
      if (visible(menu)) keypress(menu, 'Escape');
    }
    // A submenu may close on Escape even when its parent needs the original trigger.
    if (!visible(root) || !visible(button) || button.getAttribute('aria-expanded') !== 'true')
      return;
    const now = chatModelTarget();
    if (now?.button !== button || now.editor !== editor || now.path !== path) return;
    const ids = button.getAttribute('aria-controls')?.trim();
    if (ids ? controlledMenu(ids) === root : shown(menuSelector).every((m) => m === root))
      button.click();
  }
  document.addEventListener('focusin', trackFocus, true);
  let clicked = false;
  try {
    let opened = await walk();
    let entries = menuEntries(opened);
    if (entries.filter((e) => !e.group && e.selected).length > 1)
      throw new ChatModelError(unavailable);
    if (choice != null) {
      const matchesChoice = (e) => !e.group && e.key === choice.key && e.label === choice.label;
      const entry = entries.find(matchesChoice);
      if (!valid()) throw new ChatModelError(stale);
      if (!entry) throw new ChatModelError(optionsChanged);
      if (selectedEntry(entries, button) !== entry) {
        clicked = true;
        onSelect();
        entry.item.click();
        await until(
          () =>
            !visible(opened) || menuEntries(opened).some((e) => e.key === choice.key && e.selected),
          valid,
        );
        if (!visible(opened)) {
          close();
          opened = await walk();
        }
        entries = menuEntries(opened);
        const confirmed = selectedEntry(entries, button);
        if (!confirmed || !matchesChoice(confirmed)) throw new ChatModelError(unconfirmedChatModel);
      }
    }
    if (!entries.length) throw new ChatModelError(unavailable);
    const selected = selectedEntry(entries, button);
    return entries.map((entry) => ({
      key: entry.key,
      label: entry.label,
      selected: entry === selected,
      group: entry.group,
    }));
  } catch (error) {
    if (clicked) throw new ChatModelError(unconfirmedChatModel);
    throw error instanceof ChatModelError ? error : new ChatModelError(unavailable);
  } finally {
    document.removeEventListener('focusin', trackFocus, true);
    close();
    if (
      isCurrent() &&
      focus instanceof HTMLElement &&
      focus.isConnected &&
      (document.activeElement === button || document.activeElement === document.body)
    ) {
      focus.focus({ preventScroll: true });
    }
  }
}
