import { tr } from '../../shared/i18n.js';
import { setLocale, getLocale } from '../../shared/i18n.js';
import { measureWork } from '../../shared/performance.js';
import { errorMessage } from '../../shared/text.js';
/* [INPUT]: Feature owners, main ownership, saved placements, opt-in sidebar page switches and the existing capsule/dock.
 * [OUTPUT]: Batched visible projections, business views, whole-workbench handoff motion, single-flight window switching with retry feedback cleanup, and reopening enabled main views after window closure.
 * [POS]: Embedded surface adapter. Geometry and gestures remain in shell.
 * [PROTOCOL]: Keep embedded/AGENTS.md in sync. */
import { mountFeature } from '../workspace/mount';
import { installFeatureLayout } from '../workspace/layout';
import { installHandoffMotion } from '../workspace/handoff.js';
import { installWindowMenu } from '../workspace/window-menu.js';
import { openSettings } from '../../codex/runtime/settings-sync.js';
import { bindDockResize } from './width.js';
import { createDock, dockWidthLimit } from './dock.js';
import { bridgeCall, shellState, runtimeState } from '../../codex/runtime/state.js';
import { IS_POPOUT } from '../../shared/constants.js';
import { emitSignal } from '../../codex/runtime/signals.js';
import { stopWorkbench } from './legacy.js';
import { resolveFabExpression } from './shell/shell.js';
import { cancelMorphAnimations } from './shell/geometry.js';
import { openGitHistory } from '../workspace/git-history-panel.js';
import { workbenchHeadHtml } from '../workspace/chrome.js';
let timer = 0,
  epoch = 0,
  polling = null,
  independent = false;
let stateVersion = 0;
let collecting = null;
const refreshers = new Set();
const subscribeRefresh = (refresh) => {
  refreshers.add(refresh);
  return () => refreshers.delete(refresh);
};
let state = null,
  dock = null;
let composition = null;
let handoffMotion = null;
let layoutMenu = null;
let dockValue = { status: '', rect: null };
let primary = 'overlay';
let selected = '';
let mainReopen = null;
let mainMove = null;
let lastError = '';
let returnState = null;
let stateFingerprint = '';
const mounts = new Map();
/** @type {import('../../shared/features').Request} */
const request = async (input) => {
  const result = await bridgeCall('/features', input);
  if (result.error) throw new Error(result.error);
  return result;
};
// 仅周期只读请求加入当前批次。初次挂载、显式操作与重新显现直接回读自己的 owner。
const featureRequest = (input) => {
  if (collecting && input.op === 'read' && ['outline', 'next', 'prompts'].includes(input.id))
    return new Promise((resolve, reject) => collecting.push({ input, resolve, reject }));
  return request(input);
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
    model: 'modelControlEnabled',
    terms: 'terminologyEnabled',
    bots: 'grokbotEnabled',
    sites: 'webLibraryEnabled',
  };
  const closed = entries.filter((entry) => runtimeState.settings?.[switches[entry.id]] === true);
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
export async function revealMainFeature() {
  if (featureTransitioning()) return;
  if (await reopenMainFeatures()) return;
  const entries = group(primary).filter((entry) => entry.open);
  const id = entries.find((entry) => entry.id === selected)?.id || entries[0]?.id;
  if (!id) return;
  try {
    await revealFeature(id);
  } catch (error) {
    showError(error);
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
  const node = shellState.panel?.querySelector('[data-feature-error]');
  if (node) {
    node.textContent = lastError;
    node.hidden = false;
  }
  if (!node?.getBoundingClientRect().width) {
    runtimeState.settingsOpenStatus = lastError;
    emitSignal('render', undefined);
  }
}
function clearError() {
  const node = shellState.panel?.querySelector('[data-feature-error]');
  if (node) {
    node.textContent = '';
    node.hidden = true;
  }
  if (lastError && runtimeState.settingsOpenStatus === lastError)
    runtimeState.settingsOpenStatus = '';
  lastError = '';
}
export async function popoutSelectedFeature() {
  if (mainMove) return mainMove;
  if (featureTransitioning()) return;
  const id = selected || group(primary)[0]?.id;
  if (!id) return;
  const generation = epoch;
  const placement = primary === 'desktop' ? state.returnPlacement || 'sidebar' : 'desktop';
  clearError();
  mainMove = (async () => {
    try {
      const result = await request({ op: 'main-placement', placement });
      if (generation !== epoch) return;
      stateVersion++;
      render(result);
      await reopenMainFeatures();
    } catch (e) {
      if (generation === epoch) showError(e);
    } finally {
      if (generation === epoch) {
        mainMove = null;
        emitSignal('render', undefined);
      }
    }
  })();
  emitSignal('render', undefined);
  return mainMove;
}
export function toggleFeatureDock(open) {
  shellState.dockOpen = open;
  emitSignal('render', undefined);
}
function frame(container, faceClick) {
  let root = container.querySelector(':scope > .csw-workbench');
  if (root) return root;
  root = document.createElement('div');
  root.className = 'csw-workbench';
  root.innerHTML = `${workbenchHeadHtml()}<p data-feature-error role="alert" hidden></p><div class="csw-workbench-resize" role="separator" tabindex="0" aria-label="${tr('调整工作台宽度')}" aria-orientation="vertical"></div>`;
  root.querySelector('.csw-workbench-face').addEventListener('click', faceClick);
  composition?.destroy();
  handoffMotion?.destroy();
  handoffMotion = installHandoffMotion(root);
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
    gitHistory: (trigger) => openGitHistory(root, trigger),
    canUndo: () => composition.canUndo(),
    undo: () => composition.undo(),
    settings: async () => {
      const result = await openSettings({ section: 'layout-presets' });
      if (!result.ok) throw Error(result.message || tr('设置打开已取消。'));
    },
    refresh: refreshOwnership,
    isBusy: () =>
      featureTransitioning() ||
      !!root.querySelector(
        '[data-layout-saving="true"],[data-arranging="true"],[data-resizing="true"]',
      ),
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
      updateDock();
      emitSignal('render', undefined);
    },
  );
  container.replaceChildren(root);
  return root;
}
function content(root, placement) {
  handoffMotion?.update(placement, state.pendingPlacement);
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
  handle.setAttribute('aria-valuemax', String(dockWidthLimit()));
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
  const root = frame(shellState.panel, faceClick);
  content(root, primary);
  updateDock();
}
function updateDock() {
  if (!state || !shellState.root) return;
  const entries =
    primary === 'sidebar' ? group('sidebar').filter((entry) => entry.open || entry.pending) : [];
  if (primary !== 'sidebar' && dock) {
    dock.destroy();
    dock = null;
    dockValue = { status: '', rect: null };
  }
  if (!dock && entries.length)
    dock = createDock((value) => {
      dockValue = value;
      if (primary === 'sidebar') {
        shellState.dockStatus = value.status;
        shellState.dockRect = value.rect;
        // createDock already deduplicates geometry; a resize needs shell layout even
        // when the business state and the dock's open status remain unchanged.
        emitSignal('render', undefined);
      }
    });
  if (!dock) return;
  if (primary !== 'sidebar') {
    delete shellState.root.dataset.dockMounted;
    shellState.dockRect = null;
    shellState.dockStatus = '';
  }
  dock.attachRoot(shellState.root);
  dock.update({
    width: shellState.dockWidth,
    open: entries.length > 0 && shellState.dockOpen,
    detached: false,
    sidebarNewChat: shellState.sidebarNewChat,
    sidebarDots: shellState.sidebarDots,
  });
}
/** @param {import('../../shared/features').FeatureState} next */
function render(next) {
  return measureWork('features', () => renderState(next));
}
function renderState(next) {
  if (!next.features.length) return;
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
  if (
    previous &&
    primary !== 'desktop' &&
    previous.pendingPlacement !== 'desktop' &&
    (next.pendingPlacement === 'desktop' || next.mainPlacement === 'desktop')
  )
    returnState = { placement: primary, open: shellState.open, dockOpen: shellState.dockOpen };
  const returning = primary === 'desktop' && next.mainPlacement !== 'desktop';
  state = { ...previous, ...next };
  setLocale(state.appearance?.language || 'zh-CN', state.appearance?.systemLanguage);
  if (!independent) {
    stopWorkbench();
    independent = true;
    if (next.mainPlacement !== 'overlay') shellState.open = false;
  }
  const nextPrimary =
    next.mainPlacement || next.features.find((e) => e.placement !== 'edge')?.placement || 'sidebar';
  if (nextPrimary !== primary) shellState.dragCleanup?.();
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
            subscribeRefresh,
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
  emitSignal('render', undefined);
}
// 命令完成后必须看见该次写入；并发命令在旧读取结束后合用下一次读取。
async function refreshOwnership() {
  const generation = epoch;
  if (polling) await polling;
  if (generation === epoch && timer) await poll();
}
function poll(refreshContent = false) {
  if (polling) return polling;
  const generation = epoch;
  const version = stateVersion;
  const batch = [];
  if (refreshContent) {
    collecting = batch;
    try {
      for (const refresh of refreshers) refresh();
    } finally {
      collecting = null;
    }
  }
  polling = (async () => {
    try {
      const { projection, ...next } = await request({
        op: 'state',
        ...(batch.length && {
          projections: batch.map(({ input: { id, owner } }) => ({ id, owner })),
        }),
      });
      if (generation !== epoch) throw Error('功能归属已变化');
      if (version === stateVersion) render(next);
      for (const [index, { input, resolve, reject }] of batch.entries()) {
        if (!projection) {
          // 旧后台忽略可选的投影请求，沿用逐项读取。
          resolve(request(input));
          continue;
        }
        const placement = projection.placements[index];
        if (placement)
          resolve({ snapshot: projection.snapshot, appearance: projection.appearances[placement] });
        else reject(Error('功能归属已变化'));
      }
    } catch (error) {
      for (const { reject } of batch) reject(error);
    } finally {
      if (generation === epoch) polling = null;
    }
  })();
  return polling;
}
export function startFeatureHost() {
  if (IS_POPOUT || timer) return;
  void poll();
  let refreshContent = false;
  timer = window.setInterval(() => {
    if (polling) return;
    refreshContent = !refreshContent;
    if (refreshContent || featureTransitioning() || state?.features.some((entry) => entry.closing))
      void poll(true);
  }, 750);
}
export function stopFeatureHost() {
  epoch++;
  polling = null;
  mainReopen = null;
  mainMove = null;
  clearError();
  clearInterval(timer);
  timer = 0;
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
