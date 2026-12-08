import { tr } from '../../shared/i18n.js';
/*
 * [INPUT]: 工作台 DOM、当前布局与统一提交回调、功能可用状态及定位父级的页面缩放。
 * [OUTPUT]: 标题/标签拖动、双击及键盘放大、隐藏编排命令、可取消落位预览与标签导航。
 * [POS]: 只编排现有视图；不创建窗口、不读取正文、不发业务请求。
 * [PROTOCOL]: 变更时核对 workspace/AGENTS.md。
 */
import { arrangeWorkbench } from './legacy-layout.js';
import { elementScale } from './separator.js';

export function installArrangement(
  root,
  {
    read,
    write,
    update,
    enabled,
    arrange = /** @returns {import('../../shared/features').FeatureLayout | import('../../shared/contracts').WorkbenchLayout} */ (
      value,
      pane,
      action,
      width,
      height,
      _target,
    ) => arrangeWorkbench(value, pane, action, width, height),
    targetAt = null,
    deferActivation = (_id) => false,
  },
) {
  const events = new AbortController();
  const panes = root.querySelector('.csw-workbench-panes');
  const preview = document.createElement('div');
  preview.className = 'csw-drop-preview';
  preview.hidden = true;
  preview.setAttribute('aria-hidden', 'true');
  root.append(preview);
  let focused = '';
  let drag = null;
  let suppressClick = false;
  let suppressTimer;
  let activationTimer;
  let activatedTab;
  const paneSize = () =>
    `${window.innerWidth}:${window.innerHeight}:${panes.clientWidth}:${panes.clientHeight}`;
  const bounds = () => {
    const style = getComputedStyle(panes);
    return {
      width: panes.clientWidth - parseFloat(style.paddingLeft) - parseFloat(style.paddingRight),
      height: panes.clientHeight - parseFloat(style.paddingTop) - parseFloat(style.paddingBottom),
    };
  };
  function command(pane, action, target) {
    if (focused && action !== 'focus') return false;
    if (action === 'focus') {
      cancel();
      focused = focused === pane ? '' : pane;
      update();
      return true;
    }
    const { width, height } = bounds();
    const next = arrange(read(), pane, action, width, height, target);
    if (!next) return false;
    write(next, pane, action, target);
    return true;
  }
  function cancel() {
    clearTimeout(activationTimer);
    if (drag?.moved) suppressClick = true;
    if (drag && panes.hasPointerCapture(drag.pointerId))
      panes.releasePointerCapture(drag.pointerId);
    drag = null;
    preview.hidden = true;
    delete root.dataset.arranging;
  }
  root.addEventListener(
    'pointerdown',
    () => {
      if (!drag) suppressClick = false;
    },
    { capture: true, signal: events.signal },
  );
  root.addEventListener(
    'change',
    (event) => {
      const menu = event.target.closest('[data-pane-arrange]');
      if (!menu) return;
      command(menu.dataset.paneArrange, menu.value);
      menu.value = '';
    },
    { signal: events.signal },
  );
  root.addEventListener(
    'click',
    (event) => {
      clearTimeout(activationTimer);
      if (suppressClick) {
        event.preventDefault();
        event.stopPropagation();
        suppressClick = false;
        return;
      }
      const tab = event.target.closest('[data-pane-tab]');
      if (!tab) return;
      // The OS can still emit a double-click after the first click has already changed the split.
      if (event.detail > 1 && !(event.detail === 2 && tab === activatedTab)) return;
      if (event.detail <= 1) activatedTab = null;
      const id = tab.dataset.paneTab;
      // Wait when activation would move the tab before the second click can focus it.
      if (event.detail && deferActivation(id))
        activationTimer = setTimeout(() => {
          if (command(id, 'activate')) activatedTab = tab;
        }, 220);
      else command(id, 'activate');
    },
    { capture: true, signal: events.signal },
  );
  root.addEventListener(
    'dblclick',
    (event) => {
      const title = event
        .composedPath()
        .find(
          (node) => node instanceof Element && node.matches('[data-pane-focus], [data-pane-tab]'),
        );
      if (!title || suppressClick) return;
      event.preventDefault();
      event.stopPropagation();
      if (title === activatedTab) return;
      command(title.dataset.paneFocus || title.dataset.paneTab, 'focus');
    },
    { signal: events.signal },
  );
  root.addEventListener(
    'keydown',
    (event) => {
      const title = event
        .composedPath()
        .find((node) => node instanceof Element && node.matches('[data-pane-focus]'));
      if (!title || !['Enter', ' '].includes(event.key)) return;
      event.preventDefault();
      command(title.dataset.paneFocus, 'focus');
    },
    { signal: events.signal },
  );
  root.addEventListener(
    'keydown',
    (event) => {
      const tab = event.target.closest('[data-pane-tab]');
      if (!tab) return;
      if (targetAt && event.shiftKey && event.key === 'Enter') {
        event.preventDefault();
        if (!event.repeat) command(tab.dataset.paneTab, 'focus');
        return;
      }
      const list = tab.closest('[role="tablist"]');
      const vertical = list?.getAttribute('aria-orientation') === 'vertical';
      const previous = vertical ? 'ArrowUp' : 'ArrowLeft';
      const next = vertical ? 'ArrowDown' : 'ArrowRight';
      if (![previous, next, 'Home', 'End'].includes(event.key)) return;
      if (event.altKey && targetAt && (event.key === previous || event.key === next)) {
        event.preventDefault();
        const id = tab.dataset.paneTab;
        const siblings = [...list.querySelectorAll('[data-pane-tab]')];
        const after = event.key === next;
        const sibling = siblings[siblings.indexOf(tab) + (after ? 1 : -1)];
        if (sibling && command(id, after ? 'tab-after' : 'tab-before', sibling.dataset.paneTab)) {
          const moved = panes.querySelector(`[data-pane-tab="${id}"]`);
          moved?.focus();
        }
        return;
      }
      event.preventDefault();
      const tabs = [...(vertical || focused ? list : panes).querySelectorAll('[data-pane-tab]')];
      const index =
        event.key === 'Home'
          ? 0
          : event.key === 'End'
            ? tabs.length - 1
            : (tabs.indexOf(tab) + (event.key === next ? 1 : -1) + tabs.length) % tabs.length;
      tabs.forEach((button, i) => {
        button.tabIndex = i === index ? 0 : -1;
      });
      tabs[index].focus();
    },
    { signal: events.signal },
  );
  window.addEventListener(
    'keydown',
    (event) => {
      if (event.key !== 'Escape' || (!drag && !focused)) return;
      event.preventDefault();
      event.stopImmediatePropagation();
      if (drag) cancel();
      else {
        focused = '';
        update();
      }
    },
    { capture: true, signal: events.signal },
  );
  window.addEventListener('blur', cancel, { signal: events.signal });
  window.addEventListener('resize', cancel, { signal: events.signal });
  panes.addEventListener(
    'pointerdown',
    (event) => {
      if (event.button !== 0 || focused) return;
      const tab = event.target.closest('[data-pane-tab]');
      const title = /** @type {HTMLElement|undefined} */ (
        event
          .composedPath()
          .find((node) => node instanceof HTMLElement && node.matches('[data-pane-focus]'))
      );
      const header = event.target.closest('.csw-workbench-pane > header');
      if (!tab && !title && (!header || event.target.closest('button,select,input,summary')))
        return;
      const pane =
        tab?.dataset.paneTab ||
        title?.dataset.paneFocus ||
        header.closest('[data-pane]').dataset.pane;
      if (!enabled(pane)) return;
      event.stopPropagation();
      drag = {
        pane,
        pointerId: event.pointerId,
        x: event.clientX,
        y: event.clientY,
        size: paneSize(),
        moved: false,
        target: null,
      };
      // 超过拖动阈值才捕获指针，保留标签的普通点击目标。
    },
    { signal: events.signal },
  );
  function destination(event) {
    const rect = panes.getBoundingClientRect();
    if (
      event.clientX < rect.left ||
      event.clientX > rect.right ||
      event.clientY < rect.top ||
      event.clientY > rect.bottom
    )
      return null;
    if (targetAt) return targetAt(event, drag.pane, bounds());
    const other = drag.pane === 'outline' ? 'next' : 'outline';
    if (!enabled(drag.pane) || !enabled(other)) return null;
    const target = read().group === 'tabs' ? panes : panes.querySelector(`[data-pane="${other}"]`);
    if (!target?.isConnected || !target.clientHeight) return null;
    const box = target.getBoundingClientRect();
    const x = (event.clientX - box.left) / box.width,
      y = (event.clientY - box.top) / box.height;
    if (x < 0 || x > 1 || y < 0 || y > 1) return null;
    const edge = Math.min(x, 1 - x, y, 1 - y);
    const action =
      edge >= 0.25
        ? 'merge'
        : edge === x
          ? 'left'
          : edge === 1 - x
            ? 'right'
            : edge === y
              ? 'top'
              : 'bottom';
    const { width, height } = bounds();
    if (!arrangeWorkbench(read(), drag.pane, action, width, height)) return null;
    return { action, box };
  }
  window.addEventListener(
    'pointermove',
    (event) => {
      if (!drag || event.pointerId !== drag.pointerId) return;
      if (!drag.moved && Math.hypot(event.clientX - drag.x, event.clientY - drag.y) < 6) return;
      if (!drag.moved) panes.setPointerCapture(event.pointerId);
      drag.moved = true;
      event.preventDefault();
      root.dataset.arranging = 'true';
      drag.target = destination(event);
      preview.hidden = !drag.target;
      if (!drag.target) return;
      const { action, box } = drag.target;
      const insertion = action === 'tab-before' || action === 'tab-after';
      preview.toggleAttribute('data-tab-insertion', insertion);
      const parent = preview.offsetParent || root;
      const origin = parent.getBoundingClientRect();
      const scale = elementScale(parent);
      let { width, height } = box;
      let left = box.left - origin.left,
        top = box.top - origin.top;
      if (['left', 'right'].includes(action)) {
        width /= 2;
        if (action === 'right') left += width;
      }
      if (['top', 'bottom'].includes(action)) {
        height /= 2;
        if (action === 'bottom') top += height;
      }
      if (['before', 'after'].includes(action)) {
        if (action === 'after') top += height - 4;
        height = 4;
      }
      Object.assign(preview.style, {
        left: `${left / scale.x - parent.clientLeft + parent.scrollLeft}px`,
        top: `${top / scale.y - parent.clientTop + parent.scrollTop}px`,
        width: `${width / scale.x}px`,
        height: `${height / scale.y}px`,
      });
      preview.textContent =
        insertion || ['before', 'after'].includes(action)
          ? ''
          : action === 'merge'
            ? tr('合并为标签')
            : tr('分栏');
    },
    { signal: events.signal },
  );
  window.addEventListener(
    'pointerup',
    (event) => {
      if (!drag || event.pointerId !== drag.pointerId) {
        clearTimeout(suppressTimer);
        suppressTimer = setTimeout(() => {
          suppressClick = false;
        }, 0);
        return;
      }
      // A release can arrive before ResizeObserver delivers the new pane size.
      const target = drag.moved && drag.size === paneSize() ? destination(event) : null;
      const { pane, moved } = drag;
      cancel();
      if (moved) {
        suppressClick = true;
        clearTimeout(suppressTimer);
        suppressTimer = setTimeout(() => {
          suppressClick = false;
        }, 0);
      }
      if (target) command(pane, target.action, target.id);
    },
    { signal: events.signal },
  );
  window.addEventListener('pointercancel', cancel, { signal: events.signal });
  panes.addEventListener('lostpointercapture', cancel, { signal: events.signal });
  let lastSize = '';
  const observer = new ResizeObserver(() => {
    const size = paneSize();
    if (lastSize && lastSize !== size) cancel();
    lastSize = size;
  });
  observer.observe(panes);
  return {
    get focused() {
      return focused;
    },
    command,
    cancel,
    sync() {
      if (
        drag &&
        (!root.isConnected ||
          root.closest('[data-dock-visible="false"]') ||
          !enabled(drag.pane) ||
          (!targetAt && !enabled(drag.pane === 'outline' ? 'next' : 'outline')) ||
          panes.hidden)
      )
        cancel();
      for (const menu of root.querySelectorAll('[data-pane-arrange]')) {
        menu.disabled = Boolean(focused);
        const { width, height } = bounds();
        for (const option of menu.options)
          if (option.value)
            option.disabled = !arrange(
              read(),
              menu.dataset.paneArrange,
              option.value,
              width,
              height,
            );
      }
      for (const title of root.querySelectorAll('[data-pane-focus]')) {
        const expanded = focused === title.dataset.paneFocus;
        title.setAttribute(
          'aria-label',
          tr('{{value1}}：{{value2}}', {
            value1: title.getAttribute('title') || title.textContent,
            value2: expanded ? tr('恢复原布局') : tr('放大查看'),
          }),
        );
        title.setAttribute('aria-pressed', String(expanded));
      }
    },
    destroy() {
      cancel();
      clearTimeout(suppressTimer);
      events.abort();
      observer.disconnect();
      preview.remove();
    },
  };
}
