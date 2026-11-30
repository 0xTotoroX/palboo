/* [INPUT]: Ordinary Chat's visible official model trigger, menu and composer identity.
 * [OUTPUT]: On-demand ChatGPT model choices, guarded selection and native result readback.
 * [POS]: DOM-only Chat adapter. It has no Work binding, model API or composer write access.
 * [PROTOCOL]: 变更时检查 codex/AGENTS.md。 */
const triggerSelector = [
  'button[data-testid="model-switcher-dropdown-button"]',
  'button[data-testid="model-selector-button"]',
  'button[aria-haspopup][aria-label^="Model selector" i]',
  'button[aria-haspopup][aria-label^="模型选择"]',
].join(',');
const menuSelector = '[role="menu"],[role="listbox"]';
const editorSelector = '#prompt-textarea,main .ProseMirror[contenteditable="true"],form textarea';
const stale = '目标来源已变化，请刷新后重选';
const unavailable = '无法确认当前聊天的模型菜单';
const norm = (v) => v?.trim().replace(/\s+/g, ' ') || '';
const visible = (node) =>
  node instanceof HTMLElement &&
  node.isConnected &&
  node.getClientRects().length > 0 &&
  getComputedStyle(node).visibility === 'visible';
const shown = (selector, root = document) => [...root.querySelectorAll(selector)].filter(visible);

export function chatModelTarget() {
  const editors = shown(editorSelector).filter((e) => !e.closest('[role="dialog"],aside,nav'));
  if (editors.length !== 1) return null;
  const buttons = shown(triggerSelector);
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
    if (seen.has(key)) throw Error(unavailable);
    seen.add(key);
    const selected =
      item.matches('[aria-selected="true"],[aria-checked="true"],[data-state="checked"]') ||
      Boolean(item.querySelector('[data-testid="selected-model"],[data-state="checked"]'));
    entries.push({ item, key, label, selected, group });
  }
  return entries;
}

async function until(check, valid) {
  const end = performance.now() + 850;
  do {
    if (!valid()) throw Error(stale);
    const value = check();
    if (value) return value;
    await new Promise((resolve) => setTimeout(resolve, 18));
  } while (performance.now() < end);
  throw Error(unavailable);
}

const keypress = (node, key) =>
  node.dispatchEvent(
    new KeyboardEvent('keydown', { key, code: key, bubbles: true, cancelable: true }),
  );

export async function readChatModels(target, groups, choice, isCurrent) {
  const { button, editor, path } = target;
  const valid = () => {
    if (!isCurrent() || path !== location.pathname) return false;
    const now = chatModelTarget();
    return now?.editor === editor && now.button === button;
  };
  if (!valid()) throw Error(stale);
  if (
    button.matches(':disabled,[aria-disabled="true"]') ||
    shown(menuSelector).length ||
    shown('[role="dialog"][aria-modal="true"],dialog[open]').length
  )
    throw Error(unavailable);
  let opened = null;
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
      const id = trigger.getAttribute('aria-controls'),
        linked = id && document.getElementById(id);
      if (linked && visible(linked) && linked.matches(menuSelector) && !before.has(linked))
        return linked;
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
      if (!next || !valid()) throw Error(stale);
      menu = await open(next.item, menu);
    }
    return menu;
  }
  function close() {
    for (const menu of openedMenus.splice(0).reverse()) {
      if (visible(menu)) keypress(menu, 'Escape');
    }
    if (
      visible(button) &&
      opened &&
      visible(opened) &&
      button.getAttribute('aria-expanded') === 'true'
    )
      button.click();
  }
  document.addEventListener('focusin', trackFocus, true);
  try {
    opened = await walk();
    let entries = menuEntries(opened);
    if (entries.filter((e) => !e.group && e.selected).length > 1) throw Error(unavailable);
    if (choice != null) {
      const matchesChoice = (e) => !e.group && e.key === choice.key && e.label === choice.label;
      const entry = entries.find(matchesChoice);
      if (!entry || !valid()) throw Error(stale);
      if (!entry.selected) {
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
        const current = entries.find(matchesChoice);
        const triggerLabel = norm(button.getAttribute('aria-label') || button.innerText);
        const choices = entries.filter((e) => !e.group);
        const marked = choices.filter((e) => e.selected);
        const visibleLabel = norm(button.innerText);
        const confirmed = marked.length
          ? marked
          : choices.filter((e) => e.label === visibleLabel || triggerLabel.endsWith(' ' + e.label));
        if (!current || confirmed.length !== 1 || confirmed[0] !== current)
          throw Error('模型切换结果尚未确认，请刷新核对');
        current.selected = true;
      }
    }
    if (!entries.length) throw Error(unavailable);
    return entries.map(({ key, label, selected, group }) => ({ key, label, selected, group }));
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
