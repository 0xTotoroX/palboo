/* [INPUT]: 开发版已启用的模型快切、官方高级菜单、共享档位偏好、已提交的模型行与选择器能力。
 * [OUTPUT]: 悬停预览模型，滚动时校准引导线，拨盘单次提交，点选模型行交回官方简版；返回清理函数。
 * [POS]: Work/Codex 菜单交互，普通 Chat 及原生单击不接管。 [PROTOCOL]: 见 ui/codex/AGENTS.md。 */
import { nativePath } from './side-chat-native.js';
import { pickerFor, pickerPowers, pickerSpeedAvailable } from './model-picker-options.js';
import { createMenuArc } from './model-menu-arc.js';
import { holdDialMenu } from './model-menu-hold.js';
import {
  modelLabel,
  reasoningLevels,
  modelSpeeds,
  sameModelSelection,
  supportsModelSpeed,
} from '../features/model/catalog';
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
const advancedSelector = '[data-model-picker-view="advanced"]:not([aria-hidden=true]):not([inert])';
function visibleRows(view) {
  return [...view.querySelectorAll('[role=menuitemradio]')].filter(
    (row) => row.getClientRects().length && !row.closest('[aria-hidden=true],[inert],[hidden]'),
  );
}
function isDefaultRow(picker, radios, checked) {
  if (typeof picker.onSelectDefault !== 'function' || checked.hasAttribute('data-model-selected'))
    return false;
  const option = nativePath(checked)?.find(
    (fiber) => fiber.memoizedProps?.modelListConfig?.defaultOption,
  )?.memoizedProps.modelListConfig.defaultOption;
  const index = option?.index ?? picker.defaultOptionIndex;
  return (
    Number.isInteger(index) &&
    radios[index] === checked &&
    (!option || (option.selected === true && !option.disabled))
  );
}
function visibleLevels(model, hidden, current, showPersistent) {
  // 如果普通档位都被隐藏，则回退到该模型可选的普通档，不能借此重新打开持续入口。
  const allowed = model.allowed.filter((level) => showPersistent || level !== 'persistent');
  if (!allowed.length) return [];
  const visible = allowed.filter((level) => level === 'persistent' || !hidden.has(level));
  const reasoning = visible.length ? visible : allowed;
  if (current && model.reasoning.includes(current)) reasoning.push(current);
  return reasoningLevels(
    [{ id: model.id, label: model.label, fast: model.fast, reasoning }],
    showPersistent,
  );
}
function readRows(view, target, snap, known) {
  const { trigger } = target;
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
  if (!current || (snap.current && snap.current.model !== current.id)) return;
  if (!snap.current && (current.fast || current.ultrafast)) return;
  const radios = visibleRows(view);
  const checked = one(radios.filter((row) => row.getAttribute('aria-checked') === 'true'));
  if (!checked || blocked(checked)) return;
  // 默认项表示推荐模型集，勾选行和实际模型行是两个节点。
  const recommended = picker.selectionMode === 'default';
  if (
    recommended &&
    (!isDefaultRow(picker, radios, checked) ||
      picker.reasoningEffort !== trigger.dataset.selectedReasoningEffort ||
      (snap.current && snap.current.reasoning !== picker.reasoningEffort))
  )
    return;
  const powers = pickerPowers(picker);
  if (!powers.length) return;
  // 宿主切换模型时可能重建整个数组。同一输入区和同一份目录内按模型复用
  // 已核实的滑杆限制，换聊或能力变化时失效。
  const scope = target.scope ?? trigger;
  const catalog = JSON.stringify([target.token, snap.models]);
  const saved = known.get(scope);
  const cache = saved?.catalog === catalog ? saved.levels : new Map();
  const rows = new Map(),
    seen = new Set();
  let anchor;
  for (const row of radios) {
    const ids = new Set((nativePath(row) || []).map((f) => f.key).filter((id) => byId.has(id)));
    if (ids.size > 1) return;
    const model = byId.get(one([...ids]));
    if (!model) continue;
    if (recommended && row === checked) return;
    if (seen.has(model.id)) return;
    seen.add(model.id);
    if (blocked(row)) continue;
    const confirmed = model.id === current.id ? powers : cache.get(model.id);
    const allowed = model.reasoning.filter((r) => !confirmed || confirmed.includes(r));
    const speeds = modelSpeeds.filter(
      (speed) =>
        supportsModelSpeed(model, speed) &&
        // 非当前模型按目录预览，切换后仍由官方菜单核验。当前模型遵守原生速度能力。
        (model.id !== current.id || pickerSpeedAvailable(picker, speed)),
    );
    if (!allowed.length || !speeds.includes('standard')) continue;
    rows.set(row, { ...model, allowed, speeds });
    if (model.id === current.id) anchor = row;
  }
  if (!anchor || (!recommended && checked !== anchor)) return;
  // 推荐滑杆会跨模型，不能用它覆盖用户选中具体模型时确认过的能力。
  if (!recommended) cache.set(current.id, powers);
  known.set(scope, { catalog, levels: cache });
  return {
    rows,
    radios,
    checked,
    anchor,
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
  const minHeight = Math.min(count, 8) * 22 + 52;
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
      ${joinedMenu} [role="menuitemradio"] {
        user-select: none !important;
        -webkit-user-select: none !important;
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
    padding: '20px 0 0',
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

export function installModelMenuDial(isCurrent, getPreferences = () => ({})) {
  const life = new AbortController(),
    known = new WeakMap();
  const opts = { capture: true, signal: life.signal };
  const live = () => !life.signal.aborted && isCurrent();
  let session = null,
    watch = 0,
    attempt = 0,
    feedback,
    pending = false,
    resumePending,
    suspendedByBlur = false;
  let reveal = () => {};
  let hold, holdTimeout;
  function releaseHold() {
    clearTimeout(holdTimeout);
    hold?.dispose();
    hold = null;
  }
  let retryTimer = 0;
  let transition;
  function stopTransition() {
    transition?.disconnect();
    transition = null;
  }
  function dismiss() {
    suspendedByBlur = false;
    releaseHold();
    resetSession();
  }
  function resetSession() {
    feedback?.hide();
    resumePending = null;
    reveal();
    attempt++;
    cancelAnimationFrame(watch);
    clearTimeout(retryTimer);
    stopTransition();
    session?.abort();
    session = null;
  }
  function warn(message, { trigger, composer }) {
    if (!live()) return;
    feedback ??= createFloatingFeedback(document.body, { fixed: true });
    feedback.content.textContent = message || 'Some model settings may not have taken effect.';
    feedback.show();
    // 窄窗的右下角可能正是模型入口。只抬高本条提示，保留关闭按钮及输入区命中。
    const card = feedback.content.parentElement;
    card.style.removeProperty('margin-bottom');
    const rect = card.getBoundingClientRect();
    const button = trigger.getBoundingClientRect();
    if (
      rect.left < button.right &&
      rect.right > button.left &&
      rect.top < button.bottom &&
      rect.bottom > button.top
    ) {
      const top = Math.min(button.top, composer?.getBoundingClientRect().top ?? button.top);
      card.style.marginBottom =
        (rect.bottom - top) / (card.currentCSSZoom || layoutZoom(card)) + 8 + 'px';
    }
  }
  function open(event) {
    if (!live() || !event.isTrusted || event.button > 0) return;
    if (event.type === 'pointerdown' && feedback?.content.isConnected) feedback.hide();
    const targetNode = event.target;
    const row = targetNode.closest?.('[role=menuitemradio]');
    if (row) {
      const select =
        event.type === 'click' || (event.type === 'keydown' && ['Enter', ' '].includes(event.key));
      if (!select || !row.closest(advancedSelector) || blocked(row)) return;
    } else if (
      event.type === 'click' ||
      !targetNode.closest?.(
        'button[data-selected-reasoning-effort],[data-model-picker-view-toggle]',
      )
    )
      return;
    if (event.altKey) return dismiss();
    const api = window.__palbooModelControl;
    const target = api?.inputTarget(),
      trigger = target?.trigger;
    if (
      !trigger?.matches('[data-selected-reasoning-effort]') ||
      trigger.matches(':disabled,[aria-disabled=true],[data-disabled]')
    )
      return;
    const main = menuFor(trigger);
    const fromTrigger = trigger.contains(targetNode);
    if (!fromTrigger && !main?.contains(targetNode)) return;
    // 点模型行由宿主选中并返回简版。只有主动打开列表或拨盘提交才允许再次展开。
    if (row) return dismiss();
    watchMenu(api, target, fromTrigger && !main);
  }

  function watchMenu(api, target, direct, previousMenu = null, continueCommit = false) {
    suspendedByBlur = false;
    if (continueCommit) resetSession();
    else dismiss();
    const { trigger } = target;
    const stillTarget = () => {
      if (!live() || !trigger.isConnected || window.__palbooModelControl !== api) return false;
      const active = api.inputTarget();
      return (
        active?.trigger === trigger &&
        active.token === target.token &&
        active.scope === target.scope
      );
    };
    const id = attempt;
    let deadline = performance.now() + 1200;
    let opened = false;
    let reading = false;
    if (direct && trigger.id && !hold) {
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
      const timer = setTimeout(() => reveal(), 240);
      reveal = () => {
        clearTimeout(timer);
        document.adoptedStyleSheets = document.adoptedStyleSheets.filter((s) => s !== rule);
        reveal = () => {};
      };
    }
    let previous,
      stableSince,
      delay = 25;
    let seenMenu = !!previousMenu;
    function retry() {
      reading = false;
      // 等待官方异步提交、换行重绘或速度列表加载，使用原始截止时间。
      reveal();
      retryTimer = window.setTimeout(inspect, delay);
      delay = Math.min(200, delay * 2);
    }
    function waitForChange(menu) {
      // 长时间加载或空间不足时停止轮询，只等这个菜单出现可核验的新变化。
      if (!menu || !stillTarget()) return dismiss();
      releaseHold();
      reveal();
      stopTransition();
      const waiting = new AbortController();
      session = waiting;
      function wake() {
        if (waiting.signal.aborted || id !== attempt) return;
        if (!stillTarget() || !menuFor(trigger)) return dismiss();
        waiting.abort();
        stopTransition();
        deadline = performance.now() + 1200;
        delay = 25;
        inspect();
      }
      transition = new MutationObserver(wake);
      transition.observe(trigger, {
        attributes: true,
        attributeFilter: ['aria-controls', 'aria-expanded', 'data-selected-reasoning-effort'],
      });
      transition.observe(menu, {
        childList: true,
        subtree: true,
        attributes: true,
        attributeFilter: ['aria-checked', 'data-model-picker-view', 'data-disabled'],
      });
      transition.observe(menu.parentNode, { childList: true });
      for (const type of ['pointerover', 'focusin'])
        menu.addEventListener(type, wake, { signal: waiting.signal });
      window.addEventListener('resize', wake, { signal: waiting.signal });
      window.addEventListener('palboo-model-preferences', wake, { signal: waiting.signal });
    }
    function inspect() {
      if (id !== attempt || reading) return;
      clearTimeout(retryTimer);
      cancelAnimationFrame(watch);
      void lookForMenu().catch(() => {
        if (attempt === id) dismiss();
      });
    }
    async function lookForMenu() {
      if (id !== attempt) return;
      if (!live() || !trigger.isConnected) return dismiss();
      const menu = menuFor(trigger);
      if (pending) {
        resumePending = () => {
          deadline = performance.now() + 1200;
          inspect();
        };
        return;
      }
      if (performance.now() > deadline) return waitForChange(menu);
      if (!menu) {
        if (seenMenu && trigger.getAttribute('aria-expanded') === 'false') return dismiss();
        watch = requestAnimationFrame(inspect);
        return;
      }
      seenMenu = true;
      const view = menu.querySelector(advancedSelector);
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
            if (!stillTarget()) return dismiss();
            if (!picker || picker.disabled || picker.modelOptionsDisabled) return retry();
            opened = true;
            toggle.click();
          }
        }
        watch = requestAnimationFrame(inspect);
        return;
      }
      const rect = menu.getBoundingClientRect();
      if (
        rect.height < 64 ||
        (menu !== previousMenu &&
          (!previous ||
            ['x', 'y', 'width', 'height'].some((k) => Math.abs(rect[k] - previous[k]) > 0.25)))
      ) {
        stableSince = performance.now();
        previous = rect;
        watch = requestAnimationFrame(inspect);
        return;
      }
      // 直达期间禁用展开动画。手动展开时等宿主高度动画结束。
      if (!direct && menu !== previousMenu && performance.now() - stableSince < 52) {
        watch = requestAnimationFrame(inspect);
        return;
      }
      reading = true;
      const preferences = await getPreferences();
      if (id !== attempt) return;
      if (!stillTarget()) return dismiss();
      const snap = await api.snapshot(false);
      const linked = () =>
        menuFor(trigger) === menu && menu.contains(view) && view.matches(advancedSelector);
      const same = () => stillTarget() && linked();
      if (id !== attempt) return;
      if (!stillTarget() || snap.source === 'chatgpt' || snap.status === 'conflict')
        return dismiss();
      if (!linked()) return retry();
      const data = readRows(view, target, snap, known);
      if (!data) return retry();
      stopTransition();
      if (!preferences) return retry();
      const excluded = new Set(preferences.hiddenReasoningLevels);
      for (const [row, model] of data.rows) {
        const actual = model.id === data.current.model ? data.current.reasoning : null;
        model.levels = visibleLevels(model, excluded, actual, preferences.showPersistent !== false);
        if (!model.levels.length) data.rows.delete(row);
      }
      if (!data.rows.has(data.anchor)) return waitForChange(menu);
      hold?.restore(menu, view);
      const placed = place(menu, data.rows.get(data.anchor).levels);
      if (!placed) return retry();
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
        // 重复点击当前档位也回读当前输入区，读数一致时保留原菜单和焦点。
        if (
          sameModelSelection(snap.current, selection) &&
          sameModelSelection(data.current, selection)
        ) {
          const actual = await api.snapshot(false).catch(() => null);
          if (signal.aborted) return;
          if (!same()) return dismiss();
          if (
            !actual ||
            actual.target?.id !== snap.target.id ||
            actual.revision !== snap.revision ||
            !sameModelSelection(actual.current, selection)
          )
            reconnect();
          return;
        }
        hold = holdDialMenu(menu, host, trigger, dismiss);
        pending = true;
        // 异常慢的宿主仍须允许用户接管。
        if (hold) holdTimeout = setTimeout(releaseHold, 1200);
        const generation = attempt;
        const writing = new AbortController();
        session = writing;
        let failure;
        window.addEventListener(
          'pointerdown',
          (event) => {
            if (event.isTrusted && generation === attempt) dismiss();
          },
          { signal: writing.signal, capture: true },
        );
        try {
          // 让本次 pointerup/click 退出宿主事件栈，避免合成的官方操作被当作用户再次接管。
          await new Promise((resolve) => setTimeout(resolve, 0));
          if (generation !== attempt || !stillTarget()) return;
          // 等待期间生成状态或触发器样式可能改变修订号。以松手时的同一输入目标复核，
          // 不把过期的选择重放到已经切换过的模型或档位上。
          const latest = await api.snapshot(false);
          if (generation !== attempt || !stillTarget()) return;
          const updated =
            linked() && latest.target?.id === snap.target.id
              ? readRows(view, target, latest, known)
              : null;
          const fresh = updated?.rows.get(row);
          const matched = sameModelSelection(latest.current, selection);
          if (
            !fresh ||
            updated.checked !== data.checked ||
            updated.anchor !== data.anchor ||
            fresh.id !== selection.model ||
            !fresh.allowed.includes(selection.reasoning) ||
            !fresh.speeds.includes(selection.speed) ||
            !sameModelSelection(data.current, updated.current) ||
            (latest.revision !== snap.revision && !sameModelSelection(snap.current, latest.current))
          ) {
            const active = menuFor(trigger);
            if (active) {
              watchMenu(api, target, false, active, true);
              if (!matched) warn('The model picker changed. Try again.', target);
            }
            return;
          }
          if (matched) {
            watchMenu(api, target, false, menu, true);
            return;
          }
          const result = await api.apply(
            {
              target: latest.target,
              expectedRevision: latest.revision,
              selection,
            },
            menu,
            writing.signal,
          );
          if (result.status === 'success') {
            const active = menuFor(trigger);
            if (generation === attempt && stillTarget() && active) {
              // 速度子菜单消失后焦点可能落到 body，Esc 应继续交给同一个原生菜单。
              if (document.activeElement === document.body || document.activeElement === trigger)
                active.focus({ preventScroll: true });
              watchMenu(
                api,
                target,
                true,
                active.querySelector(advancedSelector)?.getClientRects().length ? active : null,
                true,
              );
            }
            return;
          }
          const actual = result.snapshot?.current;
          if (
            result.status === 'partial' &&
            result.snapshot?.target?.id === snap.target.id &&
            actual?.model === selection.model &&
            actual.reasoning &&
            actual.reasoning !== selection.reasoning &&
            actual.speed === selection.speed
          )
            failure = `${modelLabel(selection.reasoning)} wasn’t applied. ${fresh.label} is set to ${modelLabel(actual.reasoning)}.`;
          if (result.status === 'failed')
            failure =
              result.snapshot?.status === 'busy'
                ? 'The model picker is busy. Try again.'
                : 'The model switch failed. Try again.';
        } catch {
          // 异常和宿主明确拒绝共用下方的反馈与恢复路径。
        } finally {
          if (session === writing) session = null;
          writing.abort();
          if (generation === attempt) releaseHold();
          pending = false;
          const resume = resumePending;
          resumePending = null;
          resume?.();
        }
        if (generation !== attempt || !stillTarget()) return;
        if (linked()) watchMenu(api, target, false, menu);
        warn(failure, target);
      }
      function reconnect() {
        if (signal.aborted) return;
        if (!stillTarget() || trigger.getAttribute('aria-expanded') === 'false') return dismiss();
        watchMenu(api, target, false, menu);
      }
      window.addEventListener('palboo-model-preferences', reconnect, { signal });
      bind({ menu, view, trigger, ...placed, data, signal, commit, reconnect });
      releaseHold();
      reveal();
    }
    if (previousMenu) {
      // 拨盘提交后原生列表可能在同一帧内替换两次。直接跟随这次局部提交，
      // 避免先露出空白菜单再等新一帧测量。
      transition = new MutationObserver(inspect);
      transition.observe(previousMenu, {
        subtree: true,
        childList: true,
        attributes: true,
        attributeFilter: [
          'aria-checked',
          'data-state',
          'data-model-picker-view',
          'inert',
          'aria-hidden',
        ],
      });
    }
    watch = requestAnimationFrame(inspect);
  }
  window.addEventListener('pointerdown', open, opts);
  window.addEventListener('click', open, opts);
  window.addEventListener(
    'keydown',
    (event) => {
      // 适配器会向子菜单发送 Escape，不应取消用户刚提交的连续选择。
      if (event.key === 'Escape' && event.isTrusted) dismiss();
      else if (['Enter', ' ', 'ArrowDown', 'ArrowUp'].includes(event.key)) open(event);
    },
    opts,
  );
  function resumeOpenMenu() {
    if (
      !live() ||
      pending ||
      session ||
      !document.querySelector('button[data-selected-reasoning-effort][aria-expanded=true]')
    )
      return;
    const api = window.__palbooModelControl,
      target = api?.inputTarget();
    const menu = target?.trigger && menuFor(target.trigger);
    if (menu?.querySelector(advancedSelector)?.getClientRects().length)
      watchMenu(api, target, false, menu);
  }
  window.addEventListener(
    'blur',
    () => {
      const active = Boolean(session || watch || retryTimer || transition);
      dismiss();
      suspendedByBlur = active;
    },
    { signal: life.signal },
  );
  window.addEventListener(
    'focus',
    () => {
      if (!suspendedByBlur) return;
      suspendedByBlur = false;
      resumeOpenMenu();
    },
    { signal: life.signal },
  );
  resumeOpenMenu();
  return () => {
    life.abort();
    dismiss();
    feedback?.destroy();
  };
}

function bind({
  menu,
  view,
  trigger,
  host,
  arc,
  bounds,
  surface,
  data,
  signal,
  commit,
  reconnect,
}) {
  const { rows, current } = data;
  let source = data.anchor,
    drag = null,
    frame = 0;
  const options = { capture: true, signal };
  const rowOf = (e) => e.target.closest?.('[role=menuitemradio]');
  const own = (e) => e.composedPath().includes(host);
  const stop = (e) => {
    e.preventDefault();
    e.stopImmediatePropagation();
  };
  const alignGuide = () => arc.anchor(source, menu);
  const show = (row) => {
    const levels = rows.get(row).levels;
    const previous = rows.get(source).levels;
    if (levels.length !== previous.length || levels.some((level, i) => level !== previous[i])) {
      arc.cancelDrag();
      arc = createMenuArc(host, levels, bounds);
    }
    source = row;
    arc.show(rows.get(row), current);
    alignGuide();
  };
  show(source);
  menu.addEventListener('scroll', alignGuide, options);
  // 上下扫过列表时保留已预览的模型。斜向拨盘时沿用稍长的保护时间。
  // 轨迹与拨盘均换算到视口坐标，镜像布局同样适用。
  let origin = null,
    pending = null;
  function cancelPreview() {
    if (pending) clearTimeout(pending.timer);
    pending = null;
  }
  function clearHover() {
    cancelPreview();
    origin = null;
  }
  function movingToDial(x, y) {
    if (!origin) return false;
    const edge = (bounds.x + (bounds.left ? bounds.width : 0)) * bounds.zoom;
    if (edge === origin.x) return false;
    const progress = (x - origin.x) / (edge - origin.x);
    if (progress <= 0 || progress > 1) return false;
    // 在当前横坐标上，指针应位于通向拨盘近侧两个角的连线之间。
    const top = origin.y + (bounds.y * bounds.zoom - origin.y) * progress;
    return y >= top && y <= top + bounds.height * bounds.zoom * progress;
  }
  function hover(e) {
    if (drag || !e.isTrusted || e.pointerType !== 'mouse' || e.buttons) return;
    const row = rowOf(e);
    if (!row) return cancelPreview();
    const next = row === data.checked ? data.anchor : row;
    const x = e.clientX,
      y = e.clientY;
    if (next === source) {
      cancelPreview();
      origin = { x, y };
      return;
    }
    // 同行的手部微动不重置计时，继续滑动或换行则重新等待。
    if (pending?.row === row && Math.hypot(x - pending.x, y - pending.y) <= 4) return;
    cancelPreview();
    const delay = movingToDial(x, y) ? 140 : 120;
    const timer = setTimeout(() => {
      pending = null;
      if (!rows.has(next) || blocked(row) || !view.contains(row)) return;
      origin = { x, y };
      show(next);
    }, delay);
    pending = { row, x, y, timer };
  }
  view.addEventListener('pointerover', hover, options);
  view.addEventListener('pointermove', hover, options);
  view.addEventListener('pointerleave', clearHover, { signal });
  const nativeEffort = trigger.dataset.selectedReasoningEffort;
  const valid = () =>
    menuFor(trigger) === menu &&
    menu.contains(view) &&
    view.matches(advancedSelector) &&
    menu.contains(host) &&
    host.matches(':popover-open') &&
    trigger.dataset.selectedReasoningEffort === nativeEffort &&
    data.checked.getAttribute('aria-checked') === 'true' &&
    data.radios.every((row) => view.contains(row));
  const observer = new MutationObserver(() => {
    if (!valid()) return reconnect();
    const next = visibleRows(view);
    if (
      next.length !== data.radios.length ||
      next.some(
        (row, i) =>
          row !== data.radios[i] ||
          (row.getAttribute('aria-checked') === 'true') !== (row === data.checked),
      )
    )
      reconnect();
  });
  observer.observe(menu, {
    childList: true,
    subtree: true,
    attributes: true,
    attributeFilter: [
      'data-state',
      'data-model-picker-view',
      'aria-checked',
      'inert',
      'aria-hidden',
    ],
  });
  observer.observe(menu.parentNode, { childList: true });
  observer.observe(trigger, {
    attributes: true,
    attributeFilter: ['aria-controls', 'aria-expanded', 'data-selected-reasoning-effort'],
  });
  function align() {
    if (signal.aborted) return;
    if (!valid()) return reconnect();
    const next = dialBounds(menu, rows.get(source).levels.length);
    if (!next) return reconnect();
    const redraw =
      next.left !== bounds.left ||
      next.width !== bounds.width ||
      next.extension !== bounds.extension ||
      next.height !== bounds.height;
    if (!redraw && next.x === bounds.x && next.y === bounds.y && next.zoom === bounds.zoom)
      return alignGuide();
    // 已开始的手势只使用按下时的坐标系，不能把旧落点提交给移动后的列表。
    if (drag) return reconnect();
    bounds = next;
    position(host, bounds, surface);
    if (redraw) {
      const focused = arc.board.matches(':focus');
      const preview = arc.selection() ?? current;
      arc = createMenuArc(host, rows.get(source).levels, bounds);
      arc.show(rows.get(source), preview);
      if (focused) arc.board.focus({ preventScroll: true });
    }
    alignGuide();
  }
  const size = new ResizeObserver(align);
  size.observe(menu);
  size.observe(view);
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

  signal.addEventListener(
    'abort',
    () => {
      clearHover();
      arc.cancelDrag();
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
      clearHover();
      // 点拨盘锁定眼前预览的模型和档位。只有从模型行起拖才由按下的行决定。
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
      if (!drag) return;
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
    if (choice) {
      // 快速点按可能在吸附动画首帧之前松手，交接时小球须已对齐选中的刻度。
      arc.show(rows.get(source), choice);
      void commit(source, choice);
    } else show(data.anchor);
  }
  for (const type of ['pointerup', 'pointercancel', 'lostpointercapture'])
    window.addEventListener(type, finish, options);
  for (const type of ['selectstart', 'dragstart'])
    window.addEventListener(
      type,
      (e) => {
        if (drag) stop(e);
      },
      options,
    );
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
      if (drag || !e.isTrusted || (!own(e) && !menu.contains(e.target))) return;
      const onDial = own(e);
      if (!onDial && e.key !== 'ArrowRight') return;
      if (!onDial) {
        const row = rowOf(e);
        if (!rows.has(row) || blocked(row)) return;
        clearHover();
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
