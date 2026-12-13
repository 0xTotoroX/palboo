import { normalizeText, clamp, escapeHtml, escapeAttr, hashText } from '../../shared/text.js';
/*
 * [INPUT]: 工作台纯布局模型的默认偏好及默认关闭的新聊天/Dots 侧栏开关；稳定常量、初始化偏好与页面桥接。
 * [OUTPUT]: 独立大纲状态工厂 createOutlineState；常用语独立运行开关、五组状态与宿主本地聊天锁定元数据（弹出初始化展开）、窗口交接动画与表情点击记录与单击计时状态、兼容调试投影、完整输入采集、自选位置数量和能力判断（字符预算仅在后台应用）。
 * [POS]: 无上层依赖的状态基础层，初始化由 lifecycle 显式调用。大纲的阅读目标与手动固定按实例隔离。
 * [PROTOCOL]: 变更时更新此头部，然后检查 AGENTS.md。
 */

import { normalizeWorkbenchLayout } from '../../surfaces/workspace/legacy-layout.js';
import {
  CHAT_BINDING_KEY,
  DETACHED_KEY,
  API_KEY,
  BRIDGE_TIMEOUT_MS,
  DEFAULT_PROMPT_CLICK_MODE,
  DEFAULT_STEPWISE_ITEMS,
  DEFAULT_VIEW_ORDER,
  INSTANCE_ID,
  IS_POPOUT,
  LABEL_ONLY_KEY,
  MAX_STEPWISE_ITEMS,
  PAGE_BRIDGE,
  POPOUT,
  PROMPT_CLICK_MODES,
  PROMPT_CLICK_MODE_KEY,
  ROOT_ATTR,
  VIEW_ORDER_KEY,
} from '../../shared/constants.js';

('use strict');

const storage = {
  get(key) {
    try {
      return localStorage.getItem(key);
    } catch {
      return null;
    }
  },
  set(key, value) {
    try {
      localStorage.setItem(key, value);
      if (IS_POPOUT && window[API_KEY]?.instanceId === INSTANCE_ID)
        POPOUT.save(window[API_KEY].panelPreferences());
    } catch {}
  },
  remove(key) {
    try {
      localStorage.removeItem(key);
    } catch {}
  },
};

function normalizePromptClickMode(value) {
  return PROMPT_CLICK_MODES.includes(value) ? value : DEFAULT_PROMPT_CLICK_MODE;
}

function readPromptClickMode() {
  const stored = storage.get(PROMPT_CLICK_MODE_KEY);
  if (PROMPT_CLICK_MODES.includes(stored)) return stored;
  storage.set(PROMPT_CLICK_MODE_KEY, DEFAULT_PROMPT_CLICK_MODE);
  return DEFAULT_PROMPT_CLICK_MODE;
}

function normalizeViewOrder(value) {
  const source = Array.isArray(value) ? value : [];
  const result = source.filter(
    (tab, index) => DEFAULT_VIEW_ORDER.includes(tab) && source.indexOf(tab) === index,
  );
  DEFAULT_VIEW_ORDER.forEach((tab) => {
    if (!result.includes(tab)) result.push(tab);
  });
  return result;
}

function readViewOrder() {
  try {
    return normalizeViewOrder(JSON.parse(storage.get(VIEW_ORDER_KEY) || 'null'));
  } catch {
    return DEFAULT_VIEW_ORDER.slice();
  }
}

function createRuntimeState(preferences) {
  return {
    settingsPromise: null,
    startupPromise: null,
    settingsRequestId: 0,
    settingsSyncEpoch: 0,
    pendingSettingsPatch: {},
    observer: null,
    timer: 0,
    settings: /** @type {import("../../shared/contracts").Settings|null} */ (null),
    settingsLoaded: false,
    settingsFingerprint: '',
    settingsSyncTimer: 0,
    settingsStatus: '',
    settingsOpenStatus: '',
    settingsOpening: false,
    scans: 0,
    runtimeGeneration: 0,
    runtimeActive: false,
    domReadyHandler: null,
    destroyed: false,
    diagnostics: preferences.diagnostics,
    signalCleanup: null,
  };
}

/** @type {ReturnType<typeof createRuntimeState>} */
const runtimeState = /** @type {any} */ ({});

function readChatBinding() {
  try {
    const value = JSON.parse(storage.get(CHAT_BINDING_KEY) || 'null');
    if (
      value?.mode === 'locked' &&
      typeof value.sessionId === 'string' &&
      value.sessionId.length > 0 &&
      value.sessionId.length <= 256 &&
      !value.sessionId.startsWith('pane:')
    )
      return {
        mode: 'locked',
        sessionId: value.sessionId,
        label: String(value.label || '').slice(0, 100),
      };
  } catch {}
  return { mode: 'follow', sessionId: '', label: '' };
}

function createContextState(preferences) {
  return {
    lastAssistantHash: '',
    lastAssistantAt: 0,
    scanStatus: 'idle',
    scanBusy: false,
    lastScanStatus: '',
    chatBinding: IS_POPOUT ? { mode: 'follow', sessionId: '', label: '' } : readChatBinding(),
    bindingAvailable: false,
    pinnedThreadRoot: null,
    pinnedThreadAt: 0,
    pinnedPaneKey: '',
    pinnedSessionId: '',
    latestTurnAnchor: null,
    nodeKeySeq: 0,
    nodeKeys: new WeakMap(),
    activeContext: {
      paneRoot: null,
      paneKey: '',
      sessionId: '',
      assistantMessageId: '',
      generation: 0,
    },
    focusHandler: null,
    pointerHandler: null,
    selectionHandler: null,
  };
}

/** @type {ReturnType<typeof createContextState>} */
const contextState = /** @type {any} */ ({});

function createStepwiseState(preferences) {
  return {
    currentHash: '',
    bridgeCache: new Map(),
    bridgeActiveKey: '',
    bridgePendingHash: '',
    bridgePendingRequestId: 0,
    bridgePendingMode: 'auto',
    bridgeRequestSequence: 0,
    bridgeStatus: 'idle',
    bridgeError: '',
    prompts: [],
    promptContext: null,
    stepwiseEpoch: 0,
  };
}

/** @type {ReturnType<typeof createStepwiseState>} */
const stepwiseState = /** @type {any} */ ({});

function createOutlineState(preferences) {
  return {
    flashTimer: 0,
    outlineItems: [],
    outlineStatus: 'idle',
    outlineError: '',
    outlineFingerprint: '',
    outlineSourceHash: '',
    outlineContext: null,
    outlineRefreshPromise: null,
    outlineMessage: null,
    // 非末轮的阅读目标和手动固定的回答分开保存，手动也可以固定当前末轮。
    outlineSelectedTurnKey: '',
    outlinePinnedTurnKey: '',
    outlineHistorical: false,
    outlineScrollCleanup: null,
    outlineEpoch: 0,
  };
}

/** @type {ReturnType<typeof createOutlineState>} */
const outlineState = /** @type {any} */ ({});

function createShellState(preferences) {
  return {
    detached: !IS_POPOUT && sessionStorage.getItem(DETACHED_KEY) === 'true',
    presentationFingerprint: '',
    remoteSource: /** @type {import("../../shared/contracts").PanelSnapshot|null} */ (null),
    remoteFingerprint: '',
    nativeSizeChanging: false,
    pinnedOnTop: true,
    launcherAction: 'inside',
    launcherDoubleAction: 'toggle',
    launcherContextAction: 'settings',
    detachPending: false,
    detachedRecoveryTimer: 0,
    handoffAnimation: null,
    handoffGeneration: 0,
    handoffPromise: null,
    handoffTarget: null,
    themeObserver: null,
    promptPreviewTimer: 0,
    promptClickTimer: 0,
    lastFaceClick: null,
    faceClickTimer: 0,
    promptPreviewIndex: 0,
    expressionTimer: 0,
    completionBeamTimer: 0,
    snapTimer: 0,
    materialAnimTimer: 0,
    viewAnimation: null,
    viewIndicatorFrame: 0,
    viewReorderCleanup: null,
    suppressViewTabClickUntil: 0,
    viewTransitioning: false,
    pendingTab: '',
    pendingRender: false,
    root: null,
    fab: null,
    popover: null,
    glass: null,
    rim: null,
    completionBeam: null,
    panel: null,
    contentFadeCleanup: null,
    open: IS_POPOUT,
    morphAnimation: null,
    rimMorphAnimation: null,
    panelMorphAnimation: null,
    fabMorphAnimation: null,
    morphTransition: null,
    morphGeneration: 0,
    layout: null,
    focusAfterMorph: '',
    activeTab: 'next',
    layoutMode: /** @type {'capsule'|'workbench'} */ ('capsule'),
    dockWidth: 340,
    feature: /** @type {'workbench'|'outline'|'board'} */ ('workbench'),
    taskView: { search: '', stage: 'todo', tab: 'board' },
    splitRatio: 0.45,
    dockLayout: normalizeWorkbenchLayout(null),
    popoutLayout: normalizeWorkbenchLayout(null),
    dockOpen: true,
    dockRect: null,
    dockStatus: '',
    workbenchSettings: false,
    workbenchLayoutCleanup: null,
    restoringWorkbench: false,
    viewOrder: readViewOrder(),
    position: null,
    width: preferences.width,
    height: preferences.height,
    hostTypography: /** @type {import("../../shared/contracts").HostTypography} */ (
      preferences.hostTypography
    ),
    sharedTypography: /** @type {import("../../shared/typography").Typography|null} */ (null),
    fontOffset: preferences.fontOffset,
    fontSizes: /** @type {import("../../shared/features").FontSizes} */ ({}),
    material: preferences.material,
    liquidVariant: preferences.liquidVariant,
    labelOnly: storage.get(LABEL_ONLY_KEY) === 'true',
    promptClickMode: readPromptClickMode(),
    drag: null,
    dragCleanup: null,
    resizeDrag: null,
    resizeCleanup: null,
    suppressFabClick: false,
    suppressHeadFaceClick: false,
    eyePointer: null,
    eyeRaf: 0,
    eyeCleanup: null,
    sourceCueAngle: null,
    sourceCueAnimation: 0,
    surpriseUntil: 0,
    fabExpression: 'idle',
    theme: 'dark',
    themeMode: 'auto',
    keyHandler: null,
  };
}

/** @type {ReturnType<typeof createShellState>} */
const shellState = /** @type {any} */ ({});

function initializeState(preferences) {
  Object.assign(runtimeState, createRuntimeState(preferences));
  Object.assign(contextState, createContextState(preferences));
  Object.assign(stepwiseState, createStepwiseState(preferences));
  Object.assign(outlineState, createOutlineState(preferences));
  Object.assign(shellState, createShellState(preferences));
}

// Legacy diagnostic shape; runtime code uses the five owned state objects.
function debugState() {
  return { ...runtimeState, ...contextState, ...stepwiseState, ...outlineState, ...shellState };
}

function isCurrentInstance() {
  return !runtimeState.destroyed && window[API_KEY]?.instanceId === INSTANCE_ID;
}

function isCurrentRuntime(generation = runtimeState.runtimeGeneration) {
  return (
    isCurrentInstance() &&
    runtimeState.runtimeActive &&
    generation === runtimeState.runtimeGeneration
  );
}

function stepwiseEnabled(settings = runtimeState.settings) {
  return settings?.enabled === true;
}

function quickPromptsEnabled(settings = runtimeState.settings) {
  return settings?.quickPromptsEnabled ?? stepwiseEnabled(settings);
}

function normalizeGenerationMode(value) {
  return value === 'manual' ? 'manual' : 'auto';
}

function stepwiseGenerationMode(settings = runtimeState.settings) {
  return normalizeGenerationMode(settings?.generationMode);
}

function gitHistoryEnabled(settings = runtimeState.settings) {
  return settings?.gitHistoryEnabled !== false;
}

function outlineEnabled(settings = runtimeState.settings) {
  return settings?.answerOutlineEnabled === true;
}

export function grokbotEnabled(settings = runtimeState.settings) {
  return settings?.agentDelegationMasterEnabled !== false && settings?.grokbotEnabled === true;
}

function runtimeEnabled(settings = runtimeState.settings) {
  return (
    IS_POPOUT ||
    grokbotEnabled(settings) ||
    settings?.agentDelegationEnabled === true ||
    settings?.terminologyEnabled === true ||
    settings?.modelControlEnabled === true ||
    settings?.webLibraryEnabled === true ||
    settings?.taskBoardEnabled === true ||
    stepwiseEnabled(settings) ||
    quickPromptsEnabled(settings) ||
    outlineEnabled(settings)
  );
}

function enabledViewOrder() {
  return shellState.viewOrder.filter((tab) =>
    tab === 'next' ? stepwiseEnabled() : outlineEnabled(),
  );
}

function viewNavigationOrder() {
  return [...enabledViewOrder(), 'settings'];
}

function persistViewOrder(order) {
  shellState.viewOrder = normalizeViewOrder(order);
  storage.set(VIEW_ORDER_KEY, JSON.stringify(shellState.viewOrder));
}

function configuredMaxPromptItems(settings = runtimeState.settings) {
  const value = Number(
    settings?.directionSource === 'manual'
      ? settings.selectedDirections?.length
      : settings?.maxItems,
  );
  if (!Number.isFinite(value)) return DEFAULT_STEPWISE_ITEMS;
  return clamp(Math.floor(value), 1, MAX_STEPWISE_ITEMS);
}

function stepwiseInputText(value) {
  // Budgeting happens once in the backend so original lengths and role boundaries survive.
  return normalizeText(value);
}

function normalizeActiveTab(tab = shellState.activeTab) {
  if (tab === 'settings') return 'settings';
  if (tab === 'next' && stepwiseEnabled()) return 'next';
  if (tab === 'outline' && outlineEnabled()) return 'outline';
  if (stepwiseEnabled()) return 'next';
  if (outlineEnabled()) return 'outline';
  return IS_POPOUT ? 'settings' : 'next';
}

function settingsFingerprint(settings) {
  if (!settings || typeof settings !== 'object') return '';
  return JSON.stringify(
    Object.keys(settings)
      .sort()
      .map((key) => [key, settings[key]]),
  );
}

function stripOwnUi(clone) {
  clone.querySelectorAll?.(`[${ROOT_ATTR}]`).forEach((item) => item.remove());
  return clone;
}

function elementText(node) {
  if (!(node instanceof Element)) return normalizeText(node?.textContent || '');
  return normalizeText(stripOwnUi(node.cloneNode(true)).textContent || '');
}

function directText(node) {
  if (!(node instanceof Element)) return '';
  const clone = stripOwnUi(node.cloneNode(true));
  clone.querySelectorAll?.("button,[role='button'],svg").forEach((item) => item.remove());
  return normalizeText(clone.textContent || '');
}

/** @param {string} path @param {any} payload @param {{signal?:AbortSignal}} options */
function bridgeCall(path, payload, { signal } = {}) {
  if (signal?.aborted) return Promise.resolve({ error: '请求已取消', cancelled: true });
  if (typeof window[PAGE_BRIDGE] !== 'function') {
    return Promise.resolve({ error: 'page bridge is not installed', items: [] });
  }
  const controller = new AbortController();
  let timer = 0;
  let cancel;
  const interrupted = new Promise((resolve) => {
    cancel = () => {
      resolve({ error: '请求已取消', cancelled: true });
      controller.abort();
    };
    signal?.addEventListener('abort', cancel, { once: true });
    timer = window.setTimeout(
      () =>
        resolve({
          error: path === '/settings/open' ? '设置请求未收到响应，请重试' : 'page bridge timed out',
          items: [],
        }),
      path === '/settings/open' ? 10000 : BRIDGE_TIMEOUT_MS,
    );
  });
  // 外层结束也回收内层请求；旧桥忽略第三参数时仍有独立短超时。
  const request = Promise.resolve().then(() =>
    window[PAGE_BRIDGE](path, payload || {}, { signal: controller.signal }),
  );
  return Promise.race([request, interrupted]).finally(() => {
    window.clearTimeout(timer);
    signal?.removeEventListener('abort', cancel);
    controller.abort();
  });
}

function roundPixel(value) {
  return Math.round(Number(value) * 100) / 100;
}

export {
  createOutlineState,
  bridgeCall,
  clamp,
  configuredMaxPromptItems,
  contextState,
  debugState,
  directText,
  elementText,
  enabledViewOrder,
  escapeAttr,
  escapeHtml,
  hashText,
  initializeState,
  isCurrentInstance,
  isCurrentRuntime,
  normalizeActiveTab,
  normalizeGenerationMode,
  normalizePromptClickMode,
  normalizeText,
  normalizeViewOrder,
  outlineEnabled,
  gitHistoryEnabled,
  outlineState,
  persistViewOrder,
  roundPixel,
  runtimeEnabled,
  runtimeState,
  settingsFingerprint,
  shellState,
  stepwiseEnabled,
  quickPromptsEnabled,
  stepwiseGenerationMode,
  stepwiseInputText,
  stepwiseState,
  storage,
  stripOwnUi,
  viewNavigationOrder,
};
