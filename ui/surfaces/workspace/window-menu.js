/* [INPUT]: Current main window, checked layout snapshots and existing pin/settings callbacks.
 * [OUTPUT]: Viewport-bound embedded menus and preset forms, shared placement, settings and desktop pinning.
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
  const frame = root.closest('.csw-workbench');
  // A manual popover keeps the existing DOM, theme and focus handlers but
  // paints outside the clipped dock, even when the host has two chat panes.
  const floating = !!container.closest('[data-window="embedded"]') && !!menu.showPopover;
  if (floating) menu.popover = form.popover = 'manual';
  // The top layer can outlive a collapsed shell. Its inert state changes
  // even when its box stays the same size and no resize is delivered.
  const collapse = new MutationObserver(() => {
    if (trigger.closest('[inert]')) close();
  });
  let state,
    pinned = true,
    pending = false,
    signature = '',
    saveContext;
  const busy = () => pending || isBusy();
  function fitMenu() {
    const panel = menu.hidden ? form : menu;
    if (!frame || panel.hidden) return;
    const zoom = panel.currentCSSZoom || layoutZoom(panel);
    if (!floating) {
      const available =
        (frame.getBoundingClientRect().bottom - panel.getBoundingClientRect().top) / zoom;
      panel.style.maxHeight = Math.max(64, Math.floor(available) - 8) + 'px';
      return;
    }
    const anchor = trigger.getBoundingClientRect();
    if (!anchor.width || !anchor.height || trigger.closest('[inert]')) return close();
    // Opening the menu refreshes ownership. A newly discovered placement can
    // reparent the visible shell and remove its popover from the top layer.
    if (!panel.matches(':popover-open')) {
      if (panel === form || pending) return close();
      panel.showPopover();
      if (document.activeElement === document.body) focusFirst();
    }
    const viewport = window.visualViewport;
    const edge = 8 * zoom;
    const gap = 4 * zoom;
    const left = (viewport?.offsetLeft ?? 0) + edge;
    const top = (viewport?.offsetTop ?? 0) + edge;
    const right = left + (viewport?.width ?? window.innerWidth) - 2 * edge;
    const bottom = top + (viewport?.height ?? window.innerHeight) - 2 * edge;
    const below = bottom - anchor.bottom - gap;
    const above = anchor.top - gap - top;
    panel.style.maxWidth = Math.max(0, (right - left) / zoom) + 'px';
    panel.style.maxHeight = Math.max(0, Math.max(above, below) / zoom) + 'px';
    const box = panel.getBoundingClientRect();
    const x = Math.max(left, Math.min(anchor.right, right) - box.width);
    const y =
      box.height > below && above > below ? anchor.top - gap - box.height : anchor.bottom + gap;
    panel.style.left = x / zoom + 'px';
    panel.style.top = Math.max(top, Math.min(y, bottom - box.height)) / zoom + 'px';
  }
  function hide(panel) {
    if (floating && panel.matches(':popover-open')) panel.hidePopover();
    panel.hidden = true;
  }
  function show(panel) {
    hide(panel === form ? menu : form);
    panel.hidden = false;
    if (floating && !panel.matches(':popover-open')) panel.showPopover();
    if (panel === menu) applyTypography();
    fitMenu();
  }
  function focusFirst() {
    menu.querySelector('button:not(:disabled):not([hidden])')?.focus({ preventScroll: true });
  }
  function close(focus = false) {
    if (menu.hidden && form.hidden) return;
    collapse.disconnect();
    hide(menu);
    hide(form);
    message.hidden = true;
    trigger.setAttribute('aria-expanded', 'false');
    delete container.dataset.menuOpen;
    if (focus) trigger.focus({ preventScroll: true });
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
    render();
    trigger.setAttribute('aria-expanded', 'true');
    container.dataset.menuOpen = 'true';
    const panel = trigger.closest('.csw-panel');
    if (floating && panel)
      collapse.observe(panel, { attributes: true, attributeFilter: ['inert'] });
    show(menu);
    menu.scrollTop = 0;
    focusFirst();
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
        show(form);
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
    { capture: true, signal: events.signal },
  );
  root.addEventListener(
    'focusout',
    (event) => {
      if (event.relatedTarget && !root.contains(event.relatedTarget) && !pending) close();
    },
    { signal: events.signal },
  );
  const resize = new ResizeObserver(fitMenu);
  if (frame) resize.observe(frame);
  if (floating) {
    resize.observe(menu);
    resize.observe(form);
    const options = { signal: events.signal };
    document.addEventListener(
      'visibilitychange',
      () => {
        if (document.hidden) close();
      },
      options,
    );
    window.addEventListener('resize', fitMenu, options);
    window.visualViewport?.addEventListener('resize', fitMenu, options);
    window.visualViewport?.addEventListener('scroll', fitMenu, options);
  }
  return {
    update(next, alwaysOnTop) {
      state = next;
      pinned = alwaysOnTop;
      render();
      if (!menu.hidden) applyTypography();
      fitMenu();
    },
    destroy() {
      resize.disconnect();
      events.abort();
      close();
      root.remove();
    },
  };
}
