/* [INPUT]: Current main window, checked layout snapshots and existing pin/settings callbacks.
 * [OUTPUT]: Shared placement and layout controls, settings, pinning and draft-preserving preset saves.
 * [POS]: Shared sidebar/overlay/desktop chrome; only desktop receives pin/lease capabilities.
 * [PROTOCOL]: Keep workspace/AGENTS.md in sync. */
import { tr } from '../../shared/i18n.js';
import { iconSvg } from '../../shared/icons/index.js';
import { errorMessage } from '../../shared/text.js';
import { layoutZoom, typographyStyle } from '../../shared/typography';
import { mainFeatureIds, layoutSnapshot } from './layout-presets.js';
import { workbenchChoices, applyWorkbenchChoice, layoutContext } from './workbench-actions.js';

export function installWindowMenu(
  container,
  {
    request,
    lease = null,
    layout,
    pin = null,
    move,
    settings,
    refresh,
    isBusy,
    canUndo = () => false,
    undo,
  },
) {
  container.innerHTML = `<div class="csw-window-menu"><button type="button" class="csw-icon" data-window-menu aria-haspopup="menu" aria-expanded="false">${iconSvg('more')}</button><div class="csw-window-menu-panel" role="menu" hidden><button type="button" role="menuitemcheckbox" data-menu-pin aria-checked="true">${iconSvg('pin')}<span data-copy="窗口置顶"></span><span class="csw-menu-check">${iconSvg('check')}</span></button><div class="csw-menu-divider"></div><div data-presets></div><div class="csw-menu-divider" role="separator"></div><button type="button" role="menuitem" data-open-delegation hidden>${iconSvg('feature-bots')}<span data-copy="Agent 委派"></span></button><button type="button" role="menuitem" data-undo-layout>${iconSvg('return')}<span data-copy="撤销布局"></span></button><button type="button" role="menuitem" data-save-preset>${iconSvg('plus')}<span data-copy="保存布局…"></span></button><button type="button" role="menuitem" data-manage-presets>${iconSvg('bookmark')}<span data-copy="管理预设…"></span></button><div class="csw-menu-divider" role="separator"></div><button type="button" role="menuitem" data-workbench-settings>${iconSvg('settings')}<span data-copy="设置…"></span></button></div><form class="csw-window-menu-panel csw-preset-save" hidden><label><span data-copy="预设名称"></span><input name="name" maxlength="40" autocomplete="off" required></label><div class="csw-preset-save-actions"><button type="button" data-cancel-save data-copy="取消"></button><button type="submit" data-copy="保存"></button></div></form><p class="csw-window-menu-error" role="alert" hidden></p></div>`;
  const root = container.firstElementChild;
  const trigger = root.querySelector('[data-window-menu]');
  const menu = root.querySelector('[role=menu]');
  const form = root.querySelector('form');
  const name = form.querySelector('input');
  const message = root.querySelector('[role=alert]');
  const presets = root.querySelector('[data-presets]');
  const undoButton = root.querySelector('[data-undo-layout]');
  root.querySelector('[data-menu-pin]').hidden = !pin;
  root.querySelector('[data-menu-pin] + .csw-menu-divider').hidden = !pin;
  const events = new AbortController();
  let state,
    pinned = true,
    pending = false,
    signature = '',
    saveContext;
  const busy = () => pending || isBusy();
  function fitMenu() {
    // 页面浮层可小于聊天视口，按实际工作台的可用高度限制菜单。
    const frame = root.closest('.csw-workbench');
    if (!frame || menu.hidden) return;
    const zoom = layoutZoom(menu);
    const available =
      (frame.getBoundingClientRect().bottom - menu.getBoundingClientRect().top) / zoom;
    menu.style.maxHeight = Math.max(64, Math.floor(available) - 8) + 'px';
  }
  function close(focus = false) {
    menu.hidden = form.hidden = true;
    message.hidden = true;
    trigger.setAttribute('aria-expanded', 'false');
    delete container.dataset.menuOpen;
    if (focus) trigger.focus();
  }
  function applyTypography() {
    const { typography, typographyPreferences } = state?.appearance || {};
    if (typographyPreferences)
      Object.assign(
        menu.style,
        typographyStyle(
          typography,
          { ...typographyPreferences, source: 'session' },
          layoutZoom(menu),
        ),
      );
    else menu.removeAttribute('style');
  }
  function open() {
    if (!state || busy()) return;
    message.hidden = true;
    form.hidden = true;
    render();
    menu.hidden = false;
    applyTypography();
    fitMenu();
    trigger.setAttribute('aria-expanded', 'true');
    container.dataset.menuOpen = 'true';
    menu.querySelector('button:not(:disabled):not([hidden])')?.focus();
  }
  async function run(action, onSuccess = () => close(true)) {
    if (busy()) return;
    pending = true;
    message.hidden = true;
    render();
    try {
      await action();
      await refresh();
      onSuccess();
    } catch (error) {
      message.textContent = errorMessage(error);
      (form.hidden ? menu : form).append(message);
      message.hidden = false;
    } finally {
      pending = false;
      render();
    }
  }
  function render() {
    const label = tr(pin ? '窗口操作' : '工作台菜单');
    trigger.setAttribute('aria-label', label);
    menu.setAttribute('aria-label', label);
    root.querySelectorAll('[data-copy]').forEach((node) => {
      node.textContent = tr(node.dataset.copy);
    });
    root.querySelector('[data-menu-pin]').setAttribute('aria-checked', String(pinned));
    const groups = state ? workbenchChoices(state, layout()) : [];
    const next = JSON.stringify(
      groups.map((group) => [group.label, group.options.map(({ id, label }) => [id, label])]),
    );
    if (signature !== next) {
      signature = next;
      presets.replaceChildren(
        ...groups
          .filter(({ options }) => options.length)
          .map(({ kind, label, options }) => {
            const group = document.createElement('div');
            group.setAttribute('role', 'group');
            group.setAttribute('aria-label', label);
            const caption = document.createElement('div');
            caption.className = 'csw-menu-caption';
            caption.setAttribute('aria-hidden', 'true');
            caption.textContent = label;
            group.append(caption);
            for (const preset of options) {
              const button = document.createElement('button');
              button.type = 'button';
              button.setAttribute('role', 'menuitemradio');
              button.dataset.choice = kind;
              if (kind === 'placement') button.dataset.windowPlacement = preset.id;
              else button.dataset.preset = preset.id;
              button.innerHTML = iconSvg(preset.icon);
              const label = document.createElement('span');
              label.textContent = preset.label;
              const check = document.createElement('span');
              check.className = 'csw-menu-check';
              check.innerHTML = iconSvg('check');
              button.append(label, check);
              group.append(button);
            }
            return group;
          }),
      );
    }
    root.querySelectorAll('button,input').forEach((node) => {
      node.disabled = busy() || !state;
    });
    root.querySelector('[data-open-delegation]').hidden =
      !state?.delegationSetupAvailable ||
      state.features.some((entry) => entry.id === 'bots' && (entry.open || entry.pending));
    undoButton.hidden = !canUndo();
    const items = groups.flatMap((group) => group.options);
    presets.querySelectorAll('button').forEach((button, index) => {
      button.setAttribute('aria-checked', String(items[index].checked));
      button.disabled ||= items[index].disabled;
    });
  }
  trigger.addEventListener(
    'click',
    () => (trigger.getAttribute('aria-expanded') === 'true' ? close(true) : open()),
    { signal: events.signal },
  );
  trigger.addEventListener(
    'keydown',
    (event) => {
      if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
        event.preventDefault();
        event.stopPropagation();
        open();
      }
    },
    { signal: events.signal },
  );
  menu.addEventListener(
    'click',
    (event) => {
      const button = event.target.closest('button');
      if (!button || button.disabled || busy()) return;
      if (button.hasAttribute('data-open-delegation'))
        void run(() => request({ op: 'reveal', id: 'bots' }));
      else if (button === undoButton && canUndo()) void run(undo);
      else if (button.hasAttribute('data-menu-pin')) void run(() => pin(!pinned));
      else if (button.dataset.choice)
        void run(() =>
          applyWorkbenchChoice(
            { state, layout: layout(), lease, request, move },
            button.dataset.choice,
            button.dataset.windowPlacement || button.dataset.preset,
          ),
        );
      else if (button.hasAttribute('data-manage-presets'))
        void run(() => settings('layout-presets'));
      else if (button.hasAttribute('data-workbench-settings')) void run(() => settings());
      else if (button.hasAttribute('data-save-preset')) {
        saveContext = {
          ...layoutContext(state, lease),
          layout: layoutSnapshot(layout(), mainFeatureIds(state)),
        };
        menu.hidden = true;
        form.hidden = false;
        name.focus();
      }
    },
    { signal: events.signal },
  );
  form.addEventListener(
    'submit',
    (event) => {
      event.preventDefault();
      if (!name.value.trim()) {
        name.focus();
        return;
      }
      void run(
        () =>
          request({
            op: 'main-preset-save',
            ...saveContext,
            expectedRevision: state.layoutPresetsRevision || 0,
            name: name.value.trim(),
          }),
        () => {
          name.value = '';
          close(true);
        },
      );
    },
    { signal: events.signal },
  );
  root
    .querySelector('[data-cancel-save]')
    .addEventListener('click', () => close(true), { signal: events.signal });
  root.addEventListener(
    'keydown',
    (event) => {
      if (event.key === 'Escape') {
        event.preventDefault();
        event.stopPropagation();
        close(true);
      }
      if (menu.hidden || !['ArrowDown', 'ArrowUp', 'Home', 'End'].includes(event.key)) return;
      event.preventDefault();
      const buttons = [...menu.querySelectorAll('button:not(:disabled):not([hidden])')];
      const current = buttons.indexOf(document.activeElement);
      const index =
        event.key === 'Home'
          ? 0
          : event.key === 'End'
            ? buttons.length - 1
            : (current + (event.key === 'ArrowDown' ? 1 : -1) + buttons.length) % buttons.length;
      buttons[index]?.focus();
    },
    { signal: events.signal },
  );
  document.addEventListener(
    'pointerdown',
    (event) => {
      if (!root.contains(event.target)) close();
    },
    { signal: events.signal },
  );
  root.addEventListener(
    'focusout',
    (event) => {
      if (event.relatedTarget && !root.contains(event.relatedTarget) && !pending) close();
    },
    { signal: events.signal },
  );
  const resize = new ResizeObserver(fitMenu);
  const frame = root.closest('.csw-workbench');
  if (frame) resize.observe(frame);
  return {
    update(next, alwaysOnTop) {
      state = next;
      pinned = alwaysOnTop;
      render();
      if (!menu.hidden) {
        applyTypography();
        fitMenu();
      }
    },
    destroy() {
      resize.disconnect();
      events.abort();
      root.remove();
    },
  };
}
