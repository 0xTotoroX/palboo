/* [INPUT]: 开发版已启用的模型快切、官方高级菜单、已提交的模型行与选择器能力。
 * [OUTPUT]: 随菜单定位与缩放的临时子节点、滑选预览与单次经原适配器核验的选择；返回清理函数。
 * [POS]: Work/Codex 菜单交互，普通 Chat 及原生单击不接管。 [PROTOCOL]: 见 ui/codex/AGENTS.md。 */
import { nativePath } from './side-chat-native.js';
import { createMenuArc } from './model-menu-arc.js';
import { reasoningLevels, modelSpeeds, supportsModelSpeed } from '../features/model/catalog';
import { createFloatingFeedback } from '../shared/floating-feedback-dom.js';
import { layoutZoom } from '../shared/typography';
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
        // 速度控件只描述当前模型。跨模型预览以目标目录为准，写入由官方菜单再核对。
        (speed === 'standard' ||
          (model.id !== current.id && tiers.size > 0) ||
          tiers.has(speed === 'fast' ? 'priority' : 'ultrafast')),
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
    current: {
      speed: snap.current?.model === current.id ? snap.current.speed : 'standard',
      model: current.id,
      reasoning: [
        picker.reasoningEffort,
        trigger.dataset.selectedReasoningEffort,
        snap.current?.reasoning,
      ].find((effort) => current.reasoning.includes(effort)),
    },
  };
}

// Rect 和鼠标坐标属于视口。顶层 popover 仍继承菜单的 CSS 缩放，
// 在比较两侧空间、限高和写入 fixed 坐标前，统一换回菜单的布局单位。
function dialBounds(menu, count) {
  const rect = menu.getBoundingClientRect();
  const zoom = menu.currentCSSZoom || layoutZoom(menu);
  const viewport = window.visualViewport;
  const x = viewport?.offsetLeft ?? 0;
  const y = viewport?.offsetTop ?? 0;
  const right = x + (viewport?.width ?? innerWidth);
  const bottom = y + (viewport?.height ?? innerHeight);
  const minWidth = 196;
  const spaceRight = (right - rect.right) / zoom - 8;
  const spaceLeft = (rect.left - x) / zoom - 8;
  const left = spaceRight < minWidth;
  // 首次打开就按视口留出横向拖选空间，模型变化只影响可选速度。
  const available = Math.floor(left ? spaceLeft : spaceRight);
  const width = Math.min(186, available - 56);
  const extension = Math.min(92, available - width);
  const minHeight = count * 22 + 64;
  const height = Math.min((bottom - y) / zoom - 16, Math.max(minHeight, rect.height / zoom));
  if (available < minWidth || height < minHeight) return;
  return {
    left,
    width,
    extension,
    height,
    zoom,
    x: left ? rect.left / zoom - width + 1 : rect.right / zoom - 1,
    y: clamp(rect.bottom / zoom - height, y / zoom + 8, bottom / zoom - height - 8),
  };
}
// 只对包含打开拨盘的菜单生效，不覆盖宿主内联样式或修改滚动容器。
const joinedMenu = '[role="menu"]:has(> [data-palboo-model-dial]:popover-open)';
function joinSurface(menu, host) {
  const sheet = new CSSStyleSheet();
  const radii = {};
  function read() {
    sheet.disabled = true;
    const base = getComputedStyle(menu);
    const {
      backgroundColor,
      color,
      colorScheme,
      borderTopLeftRadius,
      borderTopRightRadius,
      borderBottomRightRadius,
      borderBottomLeftRadius,
    } = base;
    const paper =
      backgroundColor === 'rgba(0, 0, 0, 0)'
        ? 'light-dark(#fcfcfd, #202022)'
        : 'color(from ' + backgroundColor + ' srgb r g b / 1)';
    radii.left = [borderTopLeftRadius, borderBottomLeftRadius];
    radii.right = [borderTopRightRadius, borderBottomRightRadius];
    host.style.setProperty('--palboo-dial-paper', paper);
    host.style.setProperty('--palboo-dial-ink', color);
    host.style.colorScheme = colorScheme;
    sheet.replaceSync(`
      ${joinedMenu} {
        opacity: 1 !important;
        animation: none !important;
        transition: none !important;
        background: ${paper} !important;
        border-color: transparent !important;
        box-shadow: none !important;
        backdrop-filter: none !important;
      }
      ${joinedMenu}:has(> [data-dial-side="right"]:popover-open) {
        border-top-right-radius: 0 !important;
        border-bottom-right-radius: 0 !important;
      }
      ${joinedMenu}:has(> [data-dial-side="left"]:popover-open) {
        border-top-left-radius: 0 !important;
        border-bottom-left-radius: 0 !important;
      }
    `);
    sheet.disabled = false;
  }
  read();
  document.adoptedStyleSheets.push(sheet);
  return {
    read,
    radii,
    dispose: () => {
      document.adoptedStyleSheets = document.adoptedStyleSheets.filter(
        (active) => active !== sheet,
      );
    },
  };
}
function position(host, bounds, surface) {
  const { x, y, width, height } = bounds;
  const side = bounds.left ? 'left' : 'right';
  const [top, bottom] = surface.radii[side];
  host.dataset.dialSide = side;
  host.style.setProperty('--dial-width', width + 'px');
  host.style.setProperty('--palboo-dial-top', top);
  host.style.setProperty('--palboo-dial-bottom', bottom);
  Object.assign(host.style, {
    left: bounds.left ? 'auto' : x + 'px',
    right: bounds.left ? 'calc(100% - ' + (x + width) + 'px)' : 'auto',
    top: y + 'px',
    width: 'calc(var(--dial-width) + var(--pull-width, 0px))',
    height: height + 'px',
  });
}

function place(menu, levels) {
  const bounds = dialBounds(menu, levels.length);
  if (!bounds) return;

  const host = document.createElement('div');
  host.lang = 'en';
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
  });
  const surface = joinSurface(menu, host);
  position(host, bounds, surface);
  menu.append(host);
  try {
    host.showPopover();
    return { host, bounds, surface, arc: createMenuArc(host, levels, bounds) };
  } catch {
    host.remove();
    surface.dispose();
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
  let reveal = () => {};
  function dismiss() {
    reveal();
    attempt++;
    cancelAnimationFrame(watch);
    session?.abort();
    session = null;
  }
  function warn(message) {
    if (!live()) return;
    feedback ??= createFloatingFeedback(document.body, { fixed: true });
    feedback.content.textContent = message || 'Some model settings may not have taken effect.';
    feedback.show();
  }
  function open(event) {
    if (
      !live() ||
      pending ||
      event.altKey ||
      (event.type === 'pointerdown' && event.button !== 0) ||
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
    const direct = trigger.contains(event.target) && !!trigger.id && !menuFor(trigger);
    let opened = false;
    if (direct) {
      const rule = new CSSStyleSheet();
      const selector =
        '[role="menu"][aria-labelledby="' + CSS.escape(trigger.id) + '"][data-state="open"]';
      rule.replaceSync(
        selector +
          ' {opacity:0 !important; pointer-events:none !important} ' +
          selector +
          ', ' +
          selector +
          ' * {transition:none !important; animation:none !important}',
      );
      document.adoptedStyleSheets.push(rule);
      const timer = setTimeout(() => dismiss(), 1400);
      reveal = () => {
        clearTimeout(timer);
        document.adoptedStyleSheets = document.adoptedStyleSheets.filter((s) => s !== rule);
        reveal = () => {};
      };
    }
    let previous, stableSince;
    function inspect() {
      void lookForMenu().catch(() => {
        if (attempt === id) dismiss();
      });
    }
    async function lookForMenu() {
      if (id !== attempt) return;
      if (!live() || !trigger.isConnected || performance.now() > deadline) return dismiss();
      const menu = menuFor(trigger);
      if (!menu || !menu.querySelector('[data-model-picker-view]')) {
        watch = requestAnimationFrame(inspect);
        return;
      }
      const view = menu.querySelector(
        '[data-model-picker-view=advanced]:not([aria-hidden=true]):not([inert])',
      );
      if (!view?.getClientRects().length) {
        if (direct && !opened) {
          const toggle = one(
            [...menu.querySelectorAll('[data-model-picker-view-toggle]')].filter(
              (n) => n.getClientRects().length,
            ),
          );
          if (
            toggle &&
            !toggle.matches(
              ':disabled,[aria-disabled=true],[data-disabled],[data-interactive=false]',
            )
          ) {
            const picker = pickerFor(trigger);
            if (
              !picker ||
              picker.disabled ||
              picker.modelOptionsDisabled ||
              api.inputTarget()?.token !== target.token
            )
              return dismiss();
            opened = true;
            toggle.click();
          }
        }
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
      // 直达期间禁用展开动画。手动展开时等宿主高度动画结束。
      if (!direct && performance.now() - stableSince < 52) {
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
      if (id !== attempt) return;
      if (!same()) return dismiss();
      const data = readRows(view, trigger, snap, known);
      if (!data) return dismiss();
      const placed = place(menu, data.levels);
      if (!placed) return dismiss();
      session = new AbortController();
      const { signal } = session;
      const { host, surface } = placed;
      signal.addEventListener(
        'abort',
        () => {
          host.remove();
          surface.dispose();
        },
        { once: true },
      );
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
          warn('The model picker changed. Reopen it and try again.');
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
          if (result.status !== 'success') warn();
        } catch {
          warn();
        } finally {
          pending = false;
        }
      }
      bind({ menu, view, trigger, ...placed, data, signal, commit, dismiss });
      reveal();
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

function bind({ menu, view, trigger, host, arc, bounds, surface, data, signal, commit, dismiss }) {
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
  const nativeEffort = trigger.dataset.selectedReasoningEffort;
  const valid = () =>
    menuFor(trigger) === menu &&
    menu.contains(view) &&
    view.matches('[data-model-picker-view=advanced]') &&
    host.matches(':popover-open') &&
    trigger.dataset.selectedReasoningEffort === nativeEffort &&
    data.checked.getAttribute('aria-checked') === 'true' &&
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
    attributeFilter: ['aria-controls', 'aria-expanded', 'data-selected-reasoning-effort'],
  });
  function align() {
    if (signal.aborted) return;
    if (!valid()) return dismiss();
    const next = dialBounds(menu, data.levels.length);
    if (!next) return dismiss();
    const redraw =
      next.left !== bounds.left ||
      next.width !== bounds.width ||
      next.extension !== bounds.extension ||
      next.height !== bounds.height;
    if (!redraw && next.x === bounds.x && next.y === bounds.y && next.zoom === bounds.zoom) return;
    // 已开始的手势只使用按下时的坐标系，不能把旧落点提交给移动后的列表。
    if (drag) return dismiss();
    bounds = next;
    position(host, bounds, surface);
    if (redraw) {
      const focused = arc.board.matches(':focus');
      const preview = arc.selection() ?? current;
      arc = createMenuArc(host, data.levels, bounds);
      arc.show(rows.get(source), preview);
      if (focused) arc.board.focus({ preventScroll: true });
    }
  }
  const size = new ResizeObserver(align);
  size.observe(menu);
  // 宿主用外层 transform 移动菜单，单看尺寸无法发现。只观察已打开菜单的祖先属性。
  const placement = new MutationObserver((changes) => {
    if (
      valid() &&
      changes.some(
        ({ target }) =>
          target === menu || target === document.documentElement || target === document.body,
      )
    ) {
      surface.read();
      position(host, bounds, surface);
    }
    align();
  });
  for (let node = menu; node; node = node.parentElement) {
    placement.observe(node, { attributes: true, attributeFilter: ['style', 'class'] });
  }
  window.addEventListener('resize', align, options);
  window.visualViewport?.addEventListener('resize', align, options);
  window.visualViewport?.addEventListener('scroll', align, options);

  window.addEventListener('blur', dismiss, { signal });
  signal.addEventListener(
    'abort',
    () => {
      observer.disconnect();
      size.disconnect();
      placement.disconnect();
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
        point: arc.startDrag(e),
      };
      if (inside) {
        stop(e);
        host.setPointerCapture(e.pointerId);
        drag.point(e);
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
          if (drag?.last) drag.point(drag.last);
        });
    },
    options,
  );
  function finish(e) {
    if (e.pointerId !== drag?.id) return;
    const { held, point } = drag;
    drag = null;
    if (!held) return;
    stop(e);
    cancelAnimationFrame(frame);
    frame = 0;
    if (host.hasPointerCapture(e.pointerId)) host.releasePointerCapture(e.pointerId);
    const choice = e.type === 'pointerup' && valid() ? point(e) : null;
    arc.collapse();
    if (choice) void commit(source, choice);
    else show(source);
  }
  for (const type of ['pointerup', 'pointercancel', 'lostpointercapture'])
    window.addEventListener(type, finish, options);
  window.addEventListener(
    'click',
    (e) => {
      if (!own(e)) return;
      stop(e);
      const speed = e.composedPath().find((n) => n.dataset?.speed)?.dataset.speed;
      const preview = arc.selection();
      if (e.isTrusted && speed && preview) void commit(source, { ...preview, speed });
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
