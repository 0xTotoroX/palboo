import { setLocale, tr } from '../../shared/i18n.js';
import { measureWork } from '../../shared/performance.js';
import { errorMessage } from '../../shared/text.js';
import { createFloatingFeedback } from '../../shared/floating-feedback-dom.js';
/* [INPUT]: Feature owners, main ownership, saved placements, opt-in sidebar page switches and the existing capsule/dock.
 * [OUTPUT]: Bounded transfers, one failure notice per group, immediate desktop departure, owner-checked projections, immediate placement and continuation of a committed desktop landing, measured single and split chat positions and the shared live menu.
 * [POS]: Embedded surface adapter. Geometry and gestures remain in shell.
 * [PROTOCOL]: Keep embedded/AGENTS.md in sync. */
import { mountFeature } from '../workspace/mount';
import { installFeatureLayout, resolveFeatureLayout } from '../workspace/layout';
import { applyWorkbenchChoice, workbenchChoices } from '../workspace/workbench-actions.js';
import { mainFeatureIds } from '../workspace/layout-presets.js';
import { installHandoffMotion } from '../workspace/handoff.js';
import { installPlacementMotion } from './shell/placement-motion.js';
import { installWindowMenu } from '../workspace/window-menu.js';
import { openSettings } from '../../codex/runtime/settings-sync.js';
import { bindDockResize, DOCK_MIN_WIDTH } from './width.js';
import { createDock, dockWidthLimit } from './dock.js';
import {
  bridgeCall,
  contextState,
  grokbotEnabled,
  outlineState,
  shellState,
  stepwiseState,
  runtimeState,
} from '../../codex/runtime/state.js';
import { INSTANCE_ID, IS_POPOUT } from '../../shared/constants.js';
import { emitSignal, onSignal } from '../../codex/runtime/signals.js';
import { stopWorkbench } from './legacy.js';
import { resolveFabExpression } from './shell/shell.js';
import { cancelMorphAnimations, setOpen } from './shell/geometry.js';
import { workbenchHeadHtml } from '../workspace/chrome.js';
let timer = 0,
  epoch = 0,
  polling = null,
  independent = false;
let stateVersion = 0;
let collecting = null;
let batchSupported = true;
const isHostProjection = (id) => ['outline', 'next', 'prompts'].includes(id);
const RECONCILE_MS = 12000;
let projectionInputs = [];
let projectionRevision = 0;
let wakeTimer = 0;
let lastStateRead = -Infinity;
let lastHeartbeat = -Infinity;
let handoffSettlesAt = -Infinity;
let backendRevision = '';
let ownershipDirty = false;
let handoffDue = false;
let stopSettingsWake = null;
const HEARTBEAT_TIMEOUT_MS = 2500;
const FALLBACK_MS = 2750;
// Only an owner-checked read from this runtime can establish a local revision.
const refreshers = new Map();
const subscribeRefresh = (key, id) => (refresh) => {
  refreshers.set(key, {
    refresh,
    projected: isHostProjection(id),
    localRevision: -1,
    checkedAt: 0,
  });
  return () => refreshers.delete(key);
};
let state = null,
  dock = null;
let composition = null;
let handoffMotion = null;
let placementMotion = null;
let openDrawerOnArrival = false;
let layoutMenu = null;
let syncingDock = false;
let dockValue = { status: '', rect: null };
let primary = 'overlay';
let selected = '';
let mainReopen = null;
let mainMove = null;
let departing = false;

let lastError = '';
let workbenchError;
let returnState = null;
let stateFingerprint = '';
let appearanceFingerprint = '';
const mounts = new Map();
const movingInside = () =>
  (primary === 'sidebar' && state?.pendingPlacement === 'overlay') ||
  (primary === 'overlay' && state?.pendingPlacement === 'sidebar');

// A group move may start a read, a draft handoff and a ready receipt for
// every tab. Keep half the eight bridge slots free for status and user input.
const transfers = [];
let transfersInFlight = 0;
/** @type {import('../../shared/features').Request} */
const request = async (input, signal) => {
  const limited =
    !!state?.pendingPlacement && ['handoff', 'read', 'ready'].includes(String(input.op));
  const generation = epoch;
  if (limited) {
    if (transfersInFlight < 4) transfersInFlight++;
    else await new Promise((resolve) => transfers.push(resolve));
  }
  try {
    for (let attempt = 0; ; attempt++) {
      signal?.throwIfAborted();
      if (generation !== epoch) throw Error(tr('工作台状态已变化，请重新打开菜单。'));
      const result = await bridgeCall('/features', input, { signal });
      signal?.throwIfAborted();
      if (!result.error) return result;
      // Only retry a refused dispatch. A timeout or a stale owner must never
      // replay a write, even if the destination is still pending.
      if (
        !limited ||
        attempt >= 2 ||
        !state?.pendingPlacement ||
        !/^(请求较多，请稍后再试|请求不可用，请稍后重试)$/.test(result.error)
      )
        throw new Error(result.error);
      await new Promise((resolve) => setTimeout(resolve, 16 * (attempt + 1)));
    }
  } finally {
    if (limited) {
      const next = transfers.shift();
      if (next) next();
      else transfersInFlight--;
    }
  }
};
function singleProjection(input, revision) {
  const view = refreshers.get(`${input.id}:${input.owner}`);
  if (view) view.localRevision = -1;
  /** @type {Promise<{snapshot?: import('../../shared/contracts').PanelSnapshot | null}>} */
  const read = request(input);
  return read.then((result) => {
    // Single reads also validate the owner when a tab becomes visible.
    if (view && result.snapshot?.instanceId === INSTANCE_ID) {
      view.localRevision = revision;
      view.checkedAt = performance.now();
    }
    return result;
  });
}
const featureRequest = (input, signal) => {
  // The last ready acknowledgement already contains the committed owners.
  // Paint it now rather than leaving a gap while the normal refresh catches up.
  if (input.op === 'ready' && state?.pendingPlacement) {
    const generation = epoch;
    return request(input, signal).then((next) => {
      if (
        generation === epoch &&
        state?.pendingPlacement &&
        next.mainPlacement === state.pendingPlacement &&
        !next.pendingPlacement &&
        state.features.some((e) => e.id === input.id && e.pending?.owner === input.owner) &&
        next.features?.some((e) => e.id === input.id && e.owner === input.owner && e.open)
      ) {
        stateVersion++;
        render(next);
      }
      return next;
    });
  }
  if (input.id === 'bots' && input.op === 'setup-plugin')
    return openSettings({ section: 'agent-delegation' }).then((result) => {
      if (!result.ok && !result.cancelled) throw Error(result.message);
      return result;
    });
  if (input.op !== 'read' || !isHostProjection(input.id)) return request(input, signal);
  // Host projections share a batch. An individual panel discards its own cancelled result.
  if (collecting)
    return new Promise((resolve, reject) => collecting.push({ input, resolve, reject }));
  return singleProjection(input, projectionRevision);
};
export const independentFeatures = () => !IS_POPOUT && independent;
export async function revealFeature(id, placement) {
  const generation = epoch;
  const result = await request({ op: placement ? 'move' : 'reveal', id, placement });
  if (epoch !== generation) return;
  selected = id;
  if (!timer) startFeatureHost();
  stateVersion++;
  render(result);
}
export function desktopPickup(placement) {
  if (placement === primary && state?.pendingPlacement === 'desktop')
    return handoffMotion?.pickup();
}
export function featurePlacement() {
  return primary;
}
export function featureTransitioning() {
  return !!(
    mainMove ||
    mainReopen ||
    state?.pendingPlacement ||
    state?.features.some((e) => e.pending)
  );
}
export async function reopenMainFeatures() {
  if (mainReopen) return mainReopen;
  const entries = group(primary);
  if (entries.some((entry) => entry.open || entry.pending)) return false;
  const switches = {
    outline: 'answerOutlineEnabled',
    next: 'enabled',
    prompts: 'quickPromptsEnabled',
    board: 'taskBoardEnabled',
    'task-progress': 'taskProgressEnabled',
    model: 'modelControlEnabled',
    terms: 'terminologyEnabled',
    sites: 'webLibraryEnabled',
    'git-history': 'gitHistoryEnabled',
  };
  const closed = entries.filter((entry) =>
    entry.id === 'bots'
      ? grokbotEnabled() || runtimeState.settings?.agentDelegationEnabled === true
      : runtimeState.settings?.[switches[entry.id]] === true,
  );
  if (!closed.length) return false;
  const generation = epoch;
  mainReopen = (async () => {
    // Window closure hides views without disabling their features. Reuse the
    // normal owner/ready handshake; edge assignments and disabled tools stay put.
    for (const entry of closed) {
      const result = await request({ op: 'reveal', id: entry.id });
      if (generation !== epoch) return false;
      stateVersion++;
      render(result);
    }
    return true;
  })();
  try {
    return await mainReopen;
  } finally {
    if (generation === epoch) {
      mainReopen = null;
      emitSignal('render', undefined);
    }
  }
}
export function featureTheme() {
  return state?.appearance?.themes[primary];
}
function group(placement) {
  return (
    state?.features.filter(
      (e) => e.placement === placement || e.pending?.placement === placement,
    ) || []
  );
}
function showError(error) {
  lastError = errorMessage(error);
  const host = shellState.panel?.querySelector('.csw-workbench');
  if (host?.getBoundingClientRect().width) {
    workbenchError?.destroy();
    workbenchError = createFloatingFeedback(host, { onDismiss: clearError });
    const message = document.createElement('p');
    message.dataset.featureError = '';
    message.setAttribute('role', 'alert');
    message.textContent = lastError;
    workbenchError.content.append(message);
    workbenchError.show();
  } else {
    runtimeState.settingsOpenStatus = lastError;
    emitSignal('render', undefined);
  }
}
function clearError() {
  workbenchError?.destroy();
  workbenchError = undefined;
  if (lastError && runtimeState.settingsOpenStatus === lastError)
    runtimeState.settingsOpenStatus = '';
  lastError = '';
}
export async function popoutSelectedFeature() {
  return moveWorkspace(primary === 'desktop' ? state.returnPlacement || 'sidebar' : 'desktop');
}

async function moveWorkspace(placement, visible) {
  if (mainMove) return mainMove;
  if (featureTransitioning()) return;
  const id = selected || group(primary)[0]?.id;
  if (!id) return;
  const generation = epoch;
  clearError();
  departing = placement === 'desktop' && visible !== false && primary !== 'desktop';
  if (departing) {
    placementMotion?.stop();
    handoffMotion?.update(primary, placement);
  }
  mainMove = (async () => {
    try {
      const result = await request({
        op: 'main-placement',
        placement,
        expectedPlacement: primary,
        ...(typeof visible === 'boolean' && { visible }),
      });
      if (generation !== epoch) return;
      stateVersion++;
      render(result);
      if (visible !== false) await reopenMainFeatures();
    } catch (e) {
      if (generation !== epoch) return;
      if (typeof visible === 'boolean') throw e;
      showError(e);
    } finally {
      if (generation === epoch) {
        mainMove = null;
        if (departing) {
          departing = false;
          handoffMotion?.update(primary, state?.pendingPlacement);
        }
        layoutMenu?.update(state);
      }
    }
  })();
  layoutMenu?.update(state);
  return mainMove;
}

function editingLayout() {
  return !!shellState.panel?.querySelector(
    '[data-layout-saving="true"],[data-arranging="true"],[data-resizing="true"]',
  );
}

// 状态栏只取菜单条目，不把正文、视图草稿和窗口租约交给启动器。
export async function controlWorkbench(command, legacy) {
  const generation = epoch;
  let version = stateVersion;
  let next = await request({ op: 'state' });
  // 并行菜单读取可能先返回。只复查一次状态，命令和版本校验仍各执行一次。
  if (generation === epoch && version !== stateVersion && !featureTransitioning()) {
    version = stateVersion;
    next = await request({ op: 'state' });
  }
  if (generation !== epoch || version !== stateVersion)
    throw Error(tr('工作台状态已变化，请重新打开菜单。'));
  stateVersion++;
  render(next);
  const managed = independentFeatures();
  const placement = managed
    ? primary
    : shellState.detached
      ? 'desktop'
      : shellState.layoutMode === 'workbench'
        ? 'sidebar'
        : 'overlay';
  const desktop = placement === 'desktop';
  const visible = desktop
    ? managed
      ? !!next.mainWindow?.visible
      : !!next.legacyWindowVisible
    : placement === 'sidebar'
      ? shellState.dockStatus === 'open'
      : !!shellState.open;
  const busy = !!(
    featureTransitioning() ||
    editingLayout() ||
    shellState.morphAnimation ||
    next.features.some((entry) => entry.closing) ||
    (desktop && next.mainWindow?.busy)
  );
  const ids = mainFeatureIds(next);
  const layout =
    (!desktop && composition?.snapshot()) ||
    resolveFeatureLayout(next.layouts?.[placement], next.legacyLayouts?.[placement], ids);
  if (command.op === 'state') {
    const choices = managed
      ? workbenchChoices(next, layout)
      : workbenchChoices(
          {
            mainPlacement: placement,
            features: [{ desktopSupported: runtimeState.settings?.popoutSupported }],
          },
          null,
        ).filter((group) => group.kind === 'placement');
    return {
      placement,
      visible,
      busy,
      revision: next.workbenchRevision,
      groups: choices,
    };
  }
  if (busy && command.op === 'dock') return { placement, busy };
  if (busy) throw Error(tr('工作台正在切换，请稍后重试。'));
  if (command.expectedRevision && command.expectedRevision !== next.workbenchRevision)
    throw Error(tr('工作台状态已变化，请重新打开菜单。'));
  if (command.op === 'choose') {
    if (!managed) {
      if (command.kind !== 'placement' || !['overlay', 'sidebar', 'desktop'].includes(command.id))
        throw Error(tr('工作台尚未就绪。'));
      if (command.id !== placement) await legacy(command.id, visible);
      return { placement };
    }
    await applyWorkbenchChoice(
      {
        state: next,
        layout,
        request,
        lease: desktop ? next.mainWindow?.lease : null,
        move: (target) => moveWorkspace(target, visible),
      },
      command.kind,
      command.id,
    );
    if (command.kind !== 'placement') await refreshOwnership();
    return { placement };
  }
  if (!['show', 'hide', 'dock'].includes(command.op))
    throw Error(tr('工作台状态已变化，请重新打开菜单。'));
  const show = command.op === 'dock' ? !visible || !command.foreground : command.op === 'show';
  if (managed && show && !ids.length) {
    if (!(await reopenMainFeatures())) throw Error(tr('请先在设置中启用工作台功能。'));
    if (generation !== epoch || primary !== placement)
      throw Error(tr('工作台状态已变化，请重新打开菜单。'));
  }
  if (desktop && managed) {
    if (!state.mainWindow?.lease) {
      if (show) throw Error(tr('工作台尚未就绪。'));
    } else await request({ op: 'main-visibility', lease: state.mainWindow.lease, visible: show });
  } else if (!desktop) {
    placementMotion?.stop();
    setOpen(show);
  } else {
    // 兼容未完成迁移的旧原生窗口，租约与进程身份只在本机后台核对。
    return { placement, show, legacy: true };
  }
  return { placement, show };
}
export function toggleFeatureDock(open = undefined) {
  if (dock?.setDrawerOpen(open)) {
    if (shellState.dockStatus === 'open') wakeOwnership();
    return;
  }
  open ??= !shellState.dockOpen;
  shellState.dockOpen = open;
  if (open) wakeOwnership();
  emitSignal('render', undefined);
}
function frame(container, faceClick) {
  let root = container.querySelector(':scope > .csw-workbench');
  if (root) return root;
  root = document.createElement('div');
  root.className = 'csw-workbench';
  root.dataset.feedbackHost = '';
  root.innerHTML = `${workbenchHeadHtml()}<div class="csw-workbench-resize" role="separator" tabindex="0" aria-label="${tr('调整工作台宽度')}" aria-orientation="vertical"></div>`;
  root.querySelector('.csw-workbench-face').addEventListener('click', faceClick);
  composition?.destroy();
  handoffMotion?.destroy();
  composition = installFeatureLayout(root, {
    inlineMenu: true,
    save: async (placement, layout, expectedLayout) => {
      const entry = state.features.find((entry) => entry.open && entry.placement === placement);
      if (entry)
        await request({
          op: 'layout',
          id: entry.id,
          owner: entry.owner,
          placement,
          layout,
          expectedLayout,
        });
    },
    error: showError,
  });
  layoutMenu?.destroy();
  layoutMenu = installWindowMenu(root.querySelector('.csw-workbench-controls'), {
    request,
    layout: () => composition.snapshot(),
    canUndo: () => composition.canUndo(),
    undo: () => composition.undo(),
    move: (placement) => moveWorkspace(placement, true),
    settings: async (section) => {
      const result = await openSettings({ section });
      if (!result.ok) throw Error(result.message || tr('设置打开已取消。'));
    },
    refresh: refreshOwnership,
    isBusy: () => featureTransitioning() || editingLayout(),
  });
  // The menu uses the active placement for subsequent preset writes.
  const menuButton = root.querySelector('[data-window-menu]');
  let intentTimer = 0;
  const cancelIntent = () => clearTimeout(intentTimer);
  const prepareDesktop = () => {
    cancelIntent();
    if (
      menuButton.isConnected &&
      !menuButton.disabled &&
      !document.hidden &&
      primary !== 'desktop' &&
      state?.features.some(
        (entry) => entry.desktopSupported && entry.open && entry.placement === primary,
      )
    )
      void request({ op: 'main-prepare' }).catch(() => {});
  };
  // 掠过按钮不启动进程。停留后提前准备，直接点击和键盘打开仍可复用同一空壳。
  menuButton.addEventListener('pointerenter', () => {
    cancelIntent();
    intentTimer = window.setTimeout(prepareDesktop, 90);
  });
  menuButton.addEventListener('pointerleave', cancelIntent);
  const opened = () => {
    void refreshOwnership();
    if (menuButton.getAttribute('aria-expanded') === 'true') prepareDesktop();
  };
  menuButton.addEventListener('click', opened);
  menuButton.addEventListener('keydown', (event) => {
    if (event.key === 'ArrowDown' || event.key === 'ArrowUp') opened();
  });
  const handle = root.querySelector('.csw-workbench-resize');
  bindDockResize(
    handle,
    () => ({
      width: dockValue.rect?.width / (dockValue.rect?.scale || 1) || shellState.dockWidth,
      scale: dockValue.rect?.scale || 1,
      saved: shellState.dockWidth,
      maximum: dockWidthLimit(),
    }),
    (width, open) => {
      shellState.dockWidth = width;
      shellState.dockOpen = open;
      dock?.resize(width);
      emitSignal('render', undefined);
    },
  );
  container.replaceChildren(root);
  handoffMotion = installHandoffMotion(root);
  return root;
}
function content(root, placement) {
  handoffMotion?.update(
    placement,
    state.pendingPlacement || (departing && placement !== 'desktop' ? 'desktop' : null),
  );
  const entries = group(placement).filter((entry) => entry.open || entry.pending);
  if (!entries.some((e) => e.id === selected)) selected = entries[0]?.id || '';
  root.querySelector('.csw-workbench-face').dataset.expression = resolveFabExpression();
  const handle = root.querySelector('.csw-workbench-resize');
  handle.hidden = placement !== 'sidebar';
  handle.setAttribute(
    'aria-valuenow',
    String(
      Math.round(dockValue.rect?.width / (dockValue.rect?.scale || 1) || shellState.dockWidth),
    ),
  );
  handle.setAttribute('aria-valuemax', String(dockValue.rect?.maxWidth ?? DOCK_MIN_WIDTH));
  const items = [...mounts.values()].filter((item) => item.placement === placement);
  for (const item of items)
    item.node.inert = !item.active || document.documentElement.dataset.buddyReloading === 'true';
  composition.update(
    items,
    placement,
    state.layouts?.[placement],
    state.legacyLayouts?.[placement],
    selected,
    state.features.find((entry) => entry.id === selected)?.reveal,
  );
  layoutMenu?.update(state);
}
// Called after the original shell has installed its DOM. Never replace live mounts on collapse.
export function renderFeatureShell(faceClick) {
  if (!state || !shellState.panel) return;
  if (projectionChanged()) scheduleProjection();
  const root = frame(shellState.panel, faceClick);
  content(root, primary);
}
export function syncFeatureDock() {
  if (!state || !shellState.root) return;
  const from = placementMotion?.capture(primary);
  let reservation;
  const entries =
    primary === 'sidebar' ? group('sidebar').filter((entry) => entry.open || entry.pending) : [];
  if (primary !== 'sidebar' && dock) {
    reservation = dock.destroy(!!from);
    dock = null;
    dockValue = { status: '', rect: null };
  }
  if (!dock && entries.length)
    dock = createDock((value) => {
      dockValue = value;
      if (primary === 'sidebar') {
        shellState.dockStatus = value.status;
        shellState.dockRect = value.rect;
        // The current render consumes synchronous geometry below. Observer-driven
        // changes still need a render, including resizes with the same open status.
        if (!syncingDock) emitSignal('render', undefined);
      }
    });
  if (!dock) return from ? () => placementMotion.play(from, reservation) : undefined;
  if (primary !== 'sidebar') {
    delete shellState.root.dataset.dockMounted;
    shellState.dockRect = null;
    shellState.dockStatus = '';
  }
  syncingDock = true;
  try {
    dock.attachRoot(shellState.root);
    dock.update(
      {
        width: shellState.dockWidth,
        enabled: entries.length > 0,
        open: entries.length > 0 && shellState.dockOpen,
        detached: false,
      },
      !!from,
    );
    // A narrow split has no room to reserve width. An explicit move of an open
    // workspace should still land visibly, without changing either chat's size.
    if (openDrawerOnArrival && shellState.dockOpen && dockValue.status === 'closed')
      dock.setDrawerOpen(true, true);
  } finally {
    openDrawerOnArrival = false;
    syncingDock = false;
  }
  if (from) return () => placementMotion.play(from, dock?.reserve());
}
/** @param {import('../../shared/features').FeatureState} next */
function render(next) {
  return measureWork('features', () => renderState(next));
}
function renderState(next) {
  if (!independent && !next.features.length) return;
  // A restored model edge window does not own the legacy outline/next workbench.
  // Older backends omit the flag; retain their existing takeover behavior.
  if (!independent && next.mainManaged === false) return;
  const fingerprint = JSON.stringify(next);
  if (fingerprint === stateFingerprint) {
    // 桥繁忙后的来源交接须能在状态完全相同时重试，保留已挂载的工作台。
    for (const entry of next.features)
      if (entry.pending && !entry.pending.ready)
        mounts.get(`${entry.id}:${entry.owner}`)?.mount.update(entry);
    return;
  }
  stateFingerprint = fingerprint;
  const previous = state;
  // Unversioned backends cannot announce a quick reversal just after committing a move.
  if (
    previous?.features.some((entry) => entry.pending) &&
    !next.features.some((entry) => entry.pending)
  )
    handoffSettlesAt = performance.now() + 2250;
  if (
    previous &&
    primary !== 'desktop' &&
    previous.pendingPlacement !== 'desktop' &&
    (next.pendingPlacement === 'desktop' || next.mainPlacement === 'desktop')
  )
    returnState = { placement: primary, open: shellState.open, dockOpen: shellState.dockOpen };
  const rolledBack =
    previous?.pendingPlacement &&
    primary !== 'desktop' &&
    next.mainPlacement === primary &&
    !next.pendingPlacement &&
    next.features.some((entry) =>
      previous.features.some(
        (old) => old.pending && old.id === entry.id && old.owner === entry.owner && entry.open,
      ),
    );
  const returning = primary === 'desktop' && next.mainPlacement !== 'desktop';
  state = { ...previous, ...next };
  appearanceFingerprint = JSON.stringify(state.appearance || {});
  setLocale(state.appearance?.language || 'zh-CN', state.appearance?.systemLanguage);
  if (!independent) {
    stopWorkbench();
    independent = true;
    if (next.mainPlacement !== 'overlay') shellState.open = false;
  }
  const nextPrimary =
    next.mainPlacement || next.features.find((e) => e.placement !== 'edge')?.placement || 'sidebar';
  if (nextPrimary !== primary) {
    shellState.dragCleanup?.();
    openDrawerOnArrival =
      !!previous &&
      nextPrimary === 'sidebar' &&
      (next.workbenchArrival?.placement === 'sidebar' &&
      typeof next.workbenchArrival.visible === 'boolean'
        ? next.workbenchArrival.visible
        : primary === 'overlay' && shellState.open);
  }
  if (nextPrimary !== primary && shellState.morphAnimation) {
    cancelMorphAnimations();
    shellState.popover.dataset.morphing = 'false';
  }
  primary = nextPrimary;
  shellState.layoutMode = primary === 'sidebar' ? 'workbench' : 'capsule';
  shellState.dockStatus = primary === 'sidebar' ? dockValue.status : '';
  shellState.dockRect = primary === 'sidebar' ? dockValue.rect : null;
  if (next.activeFeature && next.activeFeature !== previous?.activeFeature)
    selected = next.activeFeature;
  const wanted = new Set();
  for (const entry of next.features) {
    const candidates = [
      ...(entry.open ? [{ owner: entry.owner, placement: entry.placement }] : []),
      ...(entry.pending?.ready ? [entry.pending] : []),
    ];
    for (const candidate of candidates) {
      if (!['sidebar', 'overlay'].includes(candidate.placement)) continue;
      const key = `${entry.id}:${candidate.owner}`;
      wanted.add(key);
      let item = mounts.get(key);
      if (!item) {
        const node = document.createElement('div');
        node.setAttribute('data-palboo-features-root', 'true');
        node.style.cssText = 'height:100%;min-height:0;';
        item = {
          node,
          id: entry.id,
          placement: candidate.placement,
          active: false,
          mount: mountFeature(
            node,
            entry,
            candidate.owner,
            candidate.placement,
            featureRequest,
            refreshOwnership,
            undefined,
            undefined,
            subscribeRefresh(key, entry.id),
          ),
        };
        mounts.set(key, item);
      } else item.mount.update(entry);
      item.placement = candidate.placement;
      item.active = entry.owner === candidate.owner && entry.open;
      if (
        item.active &&
        previous &&
        previous.features.find((e) => e.id === entry.id)?.reveal !== entry.reveal
      ) {
        if (!previous.pendingPlacement) selected = entry.id;
        if (candidate.placement === 'sidebar') shellState.dockOpen = true;
        else shellState.open = true;
      }
    }
  }
  for (const [key, item] of mounts)
    if (!wanted.has(key)) {
      item.mount.dispose();
      mounts.delete(key);
    }
  if (returning) {
    if (returnState?.placement === primary) {
      shellState.open = returnState.open;
      shellState.dockOpen = returnState.dockOpen;
    }
    returnState = null;
  }
  // 明确选择位置时沿用这次操作的显隐。只在交接成功的一刻消费，避免覆盖后续手动收起。
  const arrival = next.workbenchArrival;
  const arrived =
    previous &&
    arrival &&
    arrival.id !== previous.workbenchArrival?.id &&
    arrival.placement === primary;
  if (arrived && typeof arrival.visible === 'boolean') {
    if (primary === 'sidebar') shellState.dockOpen = arrival.visible;
    if (primary === 'overlay') shellState.open = arrival.visible;
  }
  // Partial draft and ready receipts can arrive one tab at a time. New owners
  // are mounted above, but the visible layout stays put until the group commits.
  if (movingInside() && previous?.pendingPlacement === state.pendingPlacement) return;
  emitSignal('render', undefined);
  if (returning && arrived && arrival.landingAt && !next.pendingPlacement)
    handoffMotion?.land(arrival.landingAt);
  if (rolledBack) showError(tr('未能切换位置，请重试。'));
}
// Host renders also cover shell-only changes. Compare cheap source fields without
// exporting the panel, walking the DOM or serializing lists on every render.
function projectionChanged() {
  if (![...refreshers.values()].some((view) => view.projected)) return false;
  const context = contextState.activeContext;
  const inputs = [
    primary,
    appearanceFingerprint,
    runtimeState.settingsFingerprint,
    context?.generation,
    context?.sessionId,
    context?.paneKey,
    context?.assistantMessageId,
    contextState.lastAssistantHash,
    contextState.scanStatus,
    contextState.scanBusy,
    contextState.bindingAvailable,
    contextState.chatBinding,
    contextState.pinnedPaneKey,
    outlineState.outlineFingerprint,
    outlineState.outlineHistorical,
    outlineState.outlineSelectedTurnKey,
    outlineState.outlinePinnedTurnKey,
    outlineState.outlineStatus,
    outlineState.outlineError,
    stepwiseState.prompts,
    stepwiseState.bridgeStatus,
    stepwiseState.bridgeError,
    shellState.fontOffset,
    shellState.labelOnly,
    shellState.promptClickMode,
    shellState.theme,
    shellState.hostTypography,
    window.__palbooTypography?.revision(),
  ];
  if (
    inputs.length === projectionInputs.length &&
    inputs.every((value, i) => value === projectionInputs[i])
  )
    return false;
  projectionInputs = inputs;
  projectionRevision++;
  return true;
}
// Only an invalidation hint crosses the desktop status channel. Every read
// still goes through the backend's normal owner/placement checks.
export function syncFeatureRevision(revision, handoffReady = false) {
  if (!timer) return;
  const now = performance.now();
  const resumed = now - lastHeartbeat > HEARTBEAT_TIMEOUT_MS;
  lastHeartbeat = now;
  if (backendRevision === revision && !resumed) return;
  backendRevision = revision;
  // A saved tab layout changes the ownership token without changing chat content.
  // After a heartbeat gap also refresh content that may have changed while offline.
  if (resumed) projectionRevision++;
  ownershipDirty = true;
  if (handoffReady) handoffDue = true;
  scheduleProjection();
}
function wakeOwnership() {
  projectionRevision++;
  ownershipDirty = true;
  scheduleProjection();
}
function wakeVisible() {
  if (!document.hidden) wakeOwnership();
}
function scheduleProjection() {
  if (polling || !timer) return;
  // The desktop has presented or handed back its drafts. Check ownership immediately.
  if (handoffDue) {
    clearTimeout(wakeTimer);
    wakeTimer = 0;
    void poll('changed');
    return;
  }
  if (wakeTimer) return;
  wakeTimer = window.setTimeout(() => {
    wakeTimer = 0;
    // A periodic read that started meanwhile covers (or will replay) this revision.
    if (!polling) void poll('changed');
  }, 60);
}
// 命令完成后必须看见该次写入；并发命令在旧读取结束后合用下一次读取。
async function refreshOwnership() {
  const generation = epoch;
  if (polling) await polling;
  if (generation === epoch && timer) {
    // Each destination does its own first read. Group acknowledgements only
    // need ownership. The 750 ms watchdog still retries failed first reads.
    if (state?.pendingPlacement) await poll();
    else {
      projectionRevision++;
      await poll('all');
    }
  }
}
function poll(content = 'none') {
  if (polling) return polling;
  const checkOwnership = ownershipDirty;
  if (checkOwnership && content !== 'all') content = 'periodic';
  ownershipDirty = false;
  handoffDue = false;
  const generation = epoch;
  const version = stateVersion;
  const revision = projectionRevision;
  const now = performance.now();
  // With no heartbeat leave time for the backend's five-second close handshake.
  const ownerInterval = now - lastHeartbeat < HEARTBEAT_TIMEOUT_MS ? RECONCILE_MS : FALLBACK_MS;
  const ownershipDue = now - lastStateRead >= ownerInterval;
  const batch = [];
  if (content !== 'none') {
    collecting = batchSupported || ownershipDue || content !== 'periodic' ? batch : null;
    try {
      for (const view of refreshers.values()) {
        if (content === 'changed' && !view.projected) continue;
        if (
          content !== 'all' &&
          view.localRevision === revision &&
          now - view.checkedAt < ownerInterval
        )
          continue;
        view.refresh();
      }
    } finally {
      collecting = null;
    }
  }
  if (
    !checkOwnership &&
    !batch.length &&
    (content === 'changed' || (content === 'periodic' && !ownershipDue))
  )
    return;
  lastStateRead = now;
  polling = (async () => {
    try {
      const { projection, ...next } = await request({
        op: 'state',
        ...(batch.length && {
          projections: batch.map(({ input: { id, owner } }) => ({ id, owner })),
        }),
      });
      if (generation !== epoch || version !== stateVersion) throw Error('功能归属已变化');
      render(next);
      if (batch.length) batchSupported = !!projection;
      for (const [index, { input, resolve, reject }] of batch.entries()) {
        const placement = projection?.placements[index];
        const view = refreshers.get(`${input.id}:${input.owner}`);
        if (view) {
          view.localRevision =
            placement && projection.snapshot?.instanceId === INSTANCE_ID ? revision : -1;
          view.checkedAt = performance.now();
        }
        if (!projection) {
          // 旧后台忽略可选的投影请求，沿用逐项读取。
          resolve(singleProjection(input, revision));
          continue;
        }
        if (placement)
          resolve({ snapshot: projection.snapshot, appearance: projection.appearances[placement] });
        else reject(Error('功能归属已变化'));
      }
    } catch (error) {
      if (generation === epoch) {
        // An ownership-only failure must reach previously healthy views, too.
        if (!batch.length && [...refreshers.values()].some((view) => view.localRevision >= 0))
          projectionRevision++;
        for (const view of refreshers.values()) view.localRevision = -1;
      }
      for (const { reject } of batch) reject(error);
    } finally {
      if (generation === epoch) {
        polling = null;
        if (revision !== projectionRevision || ownershipDirty) scheduleProjection();
      }
    }
  })();
  return polling;
}
export function startFeatureHost() {
  if (IS_POPOUT || timer) return;
  placementMotion = installPlacementMotion(shellState);
  stopSettingsWake = onSignal('tools', wakeOwnership);
  document.addEventListener('visibilitychange', wakeVisible);
  window.addEventListener('focus', wakeVisible);
  window.addEventListener('online', wakeOwnership);
  let regular = false;
  timer = window.setInterval(() => {
    if (polling) return;
    regular = !regular;
    const transitioning = featureTransitioning() || state?.features.some((entry) => entry.closing);
    if (!regular && !transitioning) {
      const now = performance.now();
      if (now < handoffSettlesAt && now - lastHeartbeat >= HEARTBEAT_TIMEOUT_MS) void poll();
      return;
    }
    // Some host inputs settle asynchronously without requesting a shell render.
    projectionChanged();
    void poll(transitioning ? 'all' : 'periodic');
  }, 750);
  void poll();
}
export function stopFeatureHost() {
  epoch++;
  polling = null;
  mainReopen = null;
  mainMove = null;
  departing = false;
  clearError();
  clearTimeout(wakeTimer);
  wakeTimer = 0;
  projectionInputs = [];
  lastHeartbeat = lastStateRead = handoffSettlesAt = -Infinity;
  backendRevision = '';
  batchSupported = true;
  ownershipDirty = false;
  handoffDue = false;
  stopSettingsWake?.();
  stopSettingsWake = null;
  window.removeEventListener('online', wakeOwnership);
  window.removeEventListener('focus', wakeVisible);
  document.removeEventListener('visibilitychange', wakeVisible);
  clearInterval(timer);
  timer = 0;
  placementMotion?.destroy();
  placementMotion = null;
  openDrawerOnArrival = false;
  composition?.destroy();
  composition = null;
  handoffMotion?.destroy();
  handoffMotion = null;
  layoutMenu?.destroy();
  layoutMenu = null;
  for (const item of mounts.values()) item.mount.dispose();
  mounts.clear();
  dock?.destroy();
  dock = null;
  state = null;
  stateFingerprint = '';
  returnState = null;
  independent = false;
}
