/* [INPUT]: 开发版已启用的模型快切、官方高级菜单、已提交的模型行与选择器能力。
 * [OUTPUT]: 临时菜单子节点、滑选预览与单次经原适配器核验的选择；返回清理函数。
 * [POS]: Work/Codex 菜单交互，普通 Chat 及原生单击不接管。 [PROTOCOL]: 见 ui/codex/AGENTS.md。 */
import { nativePath } from './side-chat-native.js';
import { createMenuArc } from './model-menu-arc.js';
import { reasoningLevels, modelSpeeds, supportsModelSpeed } from '../features/model/catalog';
import { createFloatingFeedback } from '../shared/floating-feedback-dom.js';
import { tr } from '../shared/i18n.js';
import { clamp } from '../shared/text.js';

const one = (items) => (items.length === 1 ? items[0] : null);
const blocked = (node) =>
  node.matches(
    ':disabled,[aria-disabled=true],[data-disabled],[aria-describedby],[data-interactive=false]',
  );
function menuFor(trigger) {
  const menu = document.getElementById(trigger.getAttribute('aria-controls'));
  return trigger.isConnected &&
    trigger.id &&
    trigger.getAttribute('aria-expanded') !== 'false' &&
    menu?.matches('[role=menu][data-state=open]') &&
    menu.getAttribute('aria-labelledby') === trigger.id
    ? menu
    : null;
}
function pickerFor(trigger) {
  return one(
    (nativePath(trigger) || [])
      .map((f) => f.memoizedProps)
      .filter(
        (p) =>
          typeof p?.onSelectModel === 'function' &&
          typeof p.onCommitPower === 'function' &&
          Array.isArray(p.powerSelections),
      ),
  );
}
function readRows(view, trigger, snap, known) {
  if (
    snap.source === 'chatgpt' ||
    !['ready', 'waiting'].includes(snap.status) ||
    !snap.models.length
  )
    return;
  const picker = pickerFor(trigger);
  if (
    !picker ||
    picker.disabled ||
    picker.modelOptionsDisabled ||
    picker.reasoningEffortDisabled ||
    picker.isSelectionPreview ||
    picker.serviceTierOptionsLoading
  )
    return;
  if (!Array.isArray(picker.models) || !Array.isArray(picker.serviceTierOptions)) return;
  const byId = new Map(snap.models.map((m) => [m.id, m]));
  const current = byId.get(picker.model);
  if (!current) return;
  const powers = picker.powerSelections
    .filter((p) => !p.isLocked && !p.isCurrentOnly && p.model === current.id)
    .map((p) => p.reasoningEffort);
  if (!powers.length) return;
  // 部分目录比当前滑杆多报档位。只在同一选择器目录内复用已确认的限制。
  const cache = known.get(picker.models) ?? new Map();
  known.set(picker.models, cache);
  cache.set(current.id, powers);
  const tiers = new Set(
    picker.serviceTierOptions
      ?.filter((o) => !o.disabled && !o.isLocked && !o.isDisabled)
      .map((o) => o.value),
  );
  const rows = new Map(),
    seen = new Set();
  for (const row of view.querySelectorAll('[role=menuitemradio]')) {
    if (!row.getClientRects().length) continue;
    const ids = new Set((nativePath(row) || []).map((f) => f.key).filter((id) => byId.has(id)));
    const model = byId.get(one([...ids]));
    if (!model) continue;
    if (seen.has(model.id)) return;
    seen.add(model.id);
    if (blocked(row)) continue;
    const confirmed = cache.get(model.id);
    const allowed = model.reasoning.filter((r) => !confirmed || confirmed.includes(r));
    const speeds = modelSpeeds.filter(
      (speed) =>
        supportsModelSpeed(model, speed) &&
        (speed === 'standard' || tiers.has(speed === 'fast' ? 'priority' : 'ultrafast')),
    );
    if (allowed.length) rows.set(row, { ...model, allowed, speeds });
  }
  const checked = one(
    [...rows.keys()].filter((row) => row.getAttribute('aria-checked') === 'true'),
  );
  if (!checked || rows.get(checked).id !== current.id) return;
  const models = [...rows.values()];
  const levels = reasoningLevels(models);
  if (models.some((m) => m.reasoning.includes('persistent'))) levels.push('persistent');
  return {
    rows,
    checked,
    levels,
    current: snap.current ?? {
      model: current.id,
      reasoning: trigger.dataset.selectedReasoningEffort,
      speed: 'standard',
    },
  };
}

function place(menu, levels) {
  const count = levels.length;
  const r = menu.getBoundingClientRect();
  const minWidth = 196;
  const left = innerWidth - r.right - 8 < minWidth;
  const width = Math.min(282, Math.floor((left ? r.left : innerWidth - r.right) - 8));
  const height = Math.min(
    innerHeight - 16,
    Math.max(count * 29 + 66, 238, Math.min(420, r.height)),
  );
  if (width < minWidth || height < count * 22 + 66) return;
  const host = document.createElement('div');
  host.dataset.palbooModelDial = '';
  host.dataset.palbooFeaturesRoot = 'model-dial';
  // 原生 popover 仍属于该菜单，长列表继续由宿主滚动，不改 overflow 或焦点。
  host.popover = 'manual';
  Object.assign(host.style, {
    position: 'fixed',
    inset: 'auto',
    margin: '0',
    padding: '0',
    boxSizing: 'border-box',
    pointerEvents: 'auto',
    colorScheme: getComputedStyle(menu).colorScheme,
    left: (left ? r.left - width + 1 : r.right - 1) + 'px',
    top: clamp(r.bottom - height, 8, innerHeight - height - 8) + 'px',
    width: width + 'px',
    height: height + 'px',
  });
  menu.append(host);
  try {
    host.showPopover();
    return { host, arc: createMenuArc(host, levels, left) };
  } catch {
    host.remove();
  }
}

export function installModelMenuDial(isCurrent) {
  const life = new AbortController(),
    known = new WeakMap();
  const opts = { capture: true, signal: life.signal };
  const live = () => !life.signal.aborted && isCurrent();
  let session = null,
    watch = 0,
    attempt = 0,
    feedback,
    pending = false;
  function dismiss() {
    attempt++;
    cancelAnimationFrame(watch);
    session?.abort();
    session = null;
  }
  function warn(message) {
    if (!live()) return;
    feedback ??= createFloatingFeedback(document.body, { fixed: true });
    feedback.content.textContent = message || tr('模型设置可能未完全生效。');
    feedback.show();
  }
  function open(event) {
    if (
      !live() ||
      pending ||
      !event.isTrusted ||
      !event.target.closest?.(
        'button[data-selected-reasoning-effort],[data-model-picker-view-toggle]',
      )
    )
      return;
    dismiss();
    const api = window.__palbooModelControl;
    const target = api?.inputTarget(),
      trigger = target?.trigger;
    if (
      !trigger ||
      trigger.matches(':disabled,[aria-disabled=true],[data-disabled]') ||
      !trigger.matches('[data-selected-reasoning-effort]') ||
      (!trigger.contains(event.target) && !menuFor(trigger)?.contains(event.target))
    )
      return;
    const id = attempt,
      deadline = performance.now() + 1200;
    let previous, stableSince;
    function inspect() {
      void lookForMenu().catch(() => {
        if (attempt === id) dismiss();
      });
    }
    async function lookForMenu() {
      if (id !== attempt || !live() || !trigger.isConnected || performance.now() > deadline) return;
      const menu = menuFor(trigger);
      if (!menu || !menu.querySelector('[data-model-picker-view]')) {
        watch = requestAnimationFrame(inspect);
        return;
      }
      const view = menu.querySelector('[data-model-picker-view=advanced]');
      if (!view?.getClientRects().length) {
        if (event.target.closest?.('[data-model-picker-view-toggle]'))
          watch = requestAnimationFrame(inspect);
        return;
      }
      const rect = menu.getBoundingClientRect();
      if (
        !previous ||
        rect.height < 64 ||
        ['x', 'y', 'width', 'height'].some((k) => Math.abs(rect[k] - previous[k]) > 0.25)
      ) {
        stableSince = performance.now();
        previous = rect;
        watch = requestAnimationFrame(inspect);
        return;
      }
      // 高级列表先装入较矮的简版菜单，等容器高度动画结束再挂载。
      if (performance.now() - stableSince < 52) {
        watch = requestAnimationFrame(inspect);
        return;
      }
      const snap = await api.snapshot(false);
      const same = () =>
        live() &&
        window.__palbooModelControl === api &&
        menuFor(trigger) === menu &&
        menu.contains(view) &&
        api.inputTarget()?.token === target.token;
      if (id !== attempt || !same()) return;
      const data = readRows(view, trigger, snap, known);
      if (!data) return;
      const placed = place(menu, data.levels);
      if (!placed) return;
      session = new AbortController();
      const { signal } = session;
      const { host, arc } = placed;
      signal.addEventListener('abort', () => host.remove(), { once: true });
      async function commit(row, selection) {
        if (pending || signal.aborted || !selection) return;
        if (!same()) {
          dismiss();
          return;
        }
        const fresh = readRows(view, trigger, snap, known)?.rows.get(row);
        if (
          !fresh ||
          fresh.id !== selection.model ||
          !fresh.allowed.includes(selection.reasoning) ||
          !fresh.speeds.includes(selection.speed)
        ) {
          dismiss();
          warn(tr('官方配置已变化，请刷新后重试'));
          return;
        }
        pending = true;
        feedback?.hide();
        dismiss();
        const generation = attempt;
        try {
          // 让本次 pointerup/click 退出宿主事件栈，避免合成的官方操作被当作用户再次接管。
          await new Promise((resolve) => setTimeout(resolve, 0));
          if (generation !== attempt || !same()) return;
          const result = await api.apply({
            target: snap.target,
            expectedRevision: snap.revision,
            selection,
          });
          if (result.status !== 'success') warn(result.message);
        } catch {
          warn();
        } finally {
          pending = false;
        }
      }
      bind({ menu, view, trigger, host, arc, data, signal, commit, dismiss });
    }
    watch = requestAnimationFrame(inspect);
  }
  window.addEventListener('pointerdown', open, opts);
  window.addEventListener(
    'keydown',
    (event) => {
      if (['Enter', ' ', 'ArrowDown', 'ArrowUp'].includes(event.key)) open(event);
    },
    opts,
  );
  return () => {
    life.abort();
    dismiss();
    feedback?.destroy();
  };
}

function bind({ menu, view, trigger, host, arc, data, signal, commit, dismiss }) {
  const { rows, current } = data;
  let source = data.checked,
    drag = null,
    frame = 0;
  const options = { capture: true, signal };
  const rowOf = (e) => e.target.closest?.('[role=menuitemradio]');
  const own = (e) => e.composedPath().includes(host);
  const stop = (e) => {
    e.preventDefault();
    e.stopImmediatePropagation();
  };
  const show = (row) => {
    source = row;
    arc.show(rows.get(row), current);
  };
  show(source);
  const valid = () =>
    menuFor(trigger) === menu &&
    menu.contains(view) &&
    view.matches('[data-model-picker-view=advanced]') &&
    host.matches(':popover-open') &&
    [...rows.keys()].every((row) => view.contains(row));
  const observer = new MutationObserver(() => {
    if (!valid()) dismiss();
  });
  observer.observe(menu, {
    childList: true,
    subtree: true,
    attributes: true,
    attributeFilter: ['data-state', 'data-model-picker-view', 'aria-checked'],
  });
  observer.observe(menu.parentNode, { childList: true });
  observer.observe(trigger, {
    attributes: true,
    attributeFilter: ['aria-controls', 'aria-expanded'],
  });
  const size = new ResizeObserver(() => {
    if (!valid() || menu.offsetWidth !== initialWidth || menu.offsetHeight !== initialHeight)
      dismiss();
  });
  const initialWidth = menu.offsetWidth,
    initialHeight = menu.offsetHeight;
  size.observe(menu);
  window.addEventListener('resize', dismiss, options);
  window.addEventListener('blur', dismiss, { signal });
  signal.addEventListener(
    'abort',
    () => {
      observer.disconnect();
      size.disconnect();
      cancelAnimationFrame(frame);
      if (drag && host.hasPointerCapture(drag.id)) host.releasePointerCapture(drag.id);
    },
    { once: true },
  );
  window.addEventListener(
    'pointerdown',
    (e) => {
      const row = rowOf(e);
      if (!e.isTrusted || e.button !== 0 || !e.isPrimary || e.pointerType === 'touch' || drag)
        return;
      if (!own(e) && (!rows.has(row) || blocked(row))) return;
      if (row) show(row);
      const inside = e.composedPath().includes(arc.board);
      if (own(e) && !inside) {
        stop(e);
        return;
      }
      drag = {
        id: e.pointerId,
        x: e.clientX,
        y: e.clientY,
        held: inside,
        rect: arc.board.getBoundingClientRect(),
      };
      if (inside) {
        stop(e);
        host.setPointerCapture(e.pointerId);
        arc.point(e, drag.rect);
      }
    },
    options,
  );
  window.addEventListener(
    'pointermove',
    (e) => {
      if (!drag) {
        const row = rowOf(e);
        if (rows.has(row) && row !== source && !blocked(row)) show(row);
        return;
      }
      if (drag.id !== e.pointerId) return;
      if (!drag.held) {
        if (Math.hypot(e.clientX - drag.x, e.clientY - drag.y) < 6) return;
        drag.held = true;
        host.setPointerCapture(e.pointerId);
      }
      stop(e);
      drag.last = e;
      if (!frame)
        frame = requestAnimationFrame(() => {
          frame = 0;
          if (drag?.last) arc.point(drag.last, drag.rect);
        });
    },
    options,
  );
  function finish(e) {
    if (e.pointerId !== drag?.id) return;
    const { held, rect } = drag;
    drag = null;
    if (!held) return;
    stop(e);
    cancelAnimationFrame(frame);
    frame = 0;
    if (host.hasPointerCapture(e.pointerId)) host.releasePointerCapture(e.pointerId);
    const choice = e.type === 'pointerup' && valid() ? arc.point(e, rect) : null;
    if (choice) void commit(source, choice);
    else show(source);
  }
  for (const type of ['pointerup', 'pointercancel', 'lostpointercapture'])
    window.addEventListener(type, finish, options);
  window.addEventListener(
    'click',
    (e) => {
      if (own(e)) stop(e);
    },
    options,
  );
  window.addEventListener(
    'wheel',
    (e) => {
      if (!own(e) || !e.deltaY || e.ctrlKey) return;
      stop(e);
      if (!drag) arc.move(Math.sign(e.deltaY));
    },
    { ...options, passive: false },
  );
  window.addEventListener(
    'keydown',
    (e) => {
      if (e.key === 'Escape') {
        dismiss();
        return;
      }
      if (drag || !e.isTrusted || (!own(e) && !menu.contains(e.target))) return;
      const onDial = own(e);
      if (!onDial && e.key !== 'ArrowRight') return;
      if (!onDial) {
        const row = rowOf(e);
        if (!rows.has(row) || blocked(row)) return;
        show(row);
        stop(e);
        arc.board.focus({ preventScroll: true });
        return;
      }
      if (e.key === 'Enter' || e.key === ' ') {
        stop(e);
        void commit(source, arc.selection());
        return;
      }
      if (['ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight'].includes(e.key)) {
        stop(e);
        arc.move(
          ['ArrowUp', 'ArrowLeft'].includes(e.key) ? -1 : 1,
          ['ArrowLeft', 'ArrowRight'].includes(e.key),
        );
      }
    },
    options,
  );
}
