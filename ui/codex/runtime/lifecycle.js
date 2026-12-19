import { hostPageKind, hostPageAllowed } from '../page-context.js';
import { tr } from '../../shared/i18n.js';
import { measureWork, samplePerformance, stopPerformance } from '../../shared/performance.js';
import { bridgeCall, grokbotEnabled } from './state.js';
import { localWork } from '../local-work.js';
import { gitChatTarget } from '../git-chat-target.js';
import { installModelMenuDial } from '../model-menu-dial.js';
import { installNextDrop } from '../next-drop.js';
import { installPromptEnhancer } from '../prompt-enhancement.js';
import { installSideChatSwitcher } from '../side-chat.js';
import { archivedSidebarIds, createLocalChatArchive } from '../chat-archive.js';
import { createArchivedSidebar } from '../archived-sidebar.js';
import { installBots } from '../bots.js';
import { installTerminologyImports } from '../terminology-import.js';
import { composerDraftText, streamingReplyChange, textMutation } from '../message-dom.js';
import { createTypographyTracker } from '../typography.js';
import { installTerminology } from '../../terminology/host.js';
/*
 * [INPUT]: 宿主上下文、本地轮次缓存及失效通知、页面回退、独立功能、设置协调、外壳与通知。
 * [OUTPUT]: 只读颜色与排版接口，支持显式重读排版；生成期间复用已核验的历史入口，正文以外的变动恢复完整核验，最新回答等待完成；虚拟卸载与回挂载只更新目录可用性，不反复解析缺失节点；术语侧路分别读取聊天身份与显式分析所需的问答；过滤宿主内的自有控件变动，单次扫描复用已核对的聊天、轮次与忙碌状态；相邻输入框与整段正文交接与已确认的 Work 正文替换优先重验，流式正文不推迟已排队的结构扫描，正文 Markdown 编辑器标记变化重验，草稿文字不扫描，已完成的另一聊天先更新大纲，新回答同时清空大纲和建议后统一重绘，文本稳定后扫描生成、启停与通知订阅，连接入口与停靠开合，交接防重入；切换聊天恢复有效建议缓存，来源失联保留只读结果并使异步请求失效。
 * [POS]: 模块组合入口；开发版随快切开关挂载和回收原生菜单拨盘；含独立侧边聊天入口，随宿主设置启停归档，统一回收观察器、定时器、订阅与旧浮窗字体资源。
 * [PROTOCOL]: 变更时更新此头部，然后检查 AGENTS.md。
 */
import {
  startFeatureHost,
  stopFeatureHost,
  independentFeatures,
  popoutSelectedFeature,
  toggleFeatureDock,
  featurePlacement,
  featureTransitioning,
  revealMainFeature,
  revealFeature,
  reopenMainFeatures,
} from '../../surfaces/embedded/features.js';
import { syncLauncher, stopLauncher } from '../../surfaces/embedded/launcher.js';
import {
  panelAppearance,
  disposePopoutFonts,
} from '../../surfaces/embedded/shell/panel-appearance.js';

import {
  DETACHED_KEY,
  DEVELOPMENT,
  API_KEY,
  CONVERSATION_TURN_SELECTOR,
  INSTANCE_ID,
  IS_POPOUT,
  MARK_ATTR,
  NEW_ANSWER_EXPRESSION_MS,
  ROOT_ATTR,
  SCAN_DELAY_MS,
  SCRIPT_VERSION,
  STREAM_IDLE_MS,
  STYLE_ID,
} from '../../shared/constants.js';
import {
  replacementSessionHint,
  assistantMessageId,
  activePaneCue,
  chatBusy,
  chatRoot,
  conversationTurnElements,
  contextSnapshot,
  findWorkAssistantMessage,
  prepareWorkExchange,
  updateMountedTurnAnchor,
  terminologyExchange,
  findPreviousUserText,
  installContextTracking,
  removeContextTracking,
  setScanStatus,
} from '../context.js';
import {
  bridgeRequestKey,
  cancelStepwiseRequest,
  waitForStepwiseCancellation,
  verifyStepwiseRequest,
  clearPromptsForNewAssistant,
  requestBridgeStepwise,
  resetStepwiseFeature,
  quickInputTarget,
} from '../next.js';
import {
  cancelMorphAnimations,
  dockRightKeepHeight,
  setOpen,
} from '../../surfaces/embedded/shell/geometry.js';
import {
  cancelSourceCueAnimation,
  clearPromptInteractionTimers,
  installFloat,
  renderFloat,
} from '../../surfaces/embedded/shell/views.js';
import {
  cancelViewAnimation,
  resolveFabExpression,
  fabExpressionLabel,
  scheduleExpressionRefresh,
  triggerCompletionBeam,
} from '../../surfaces/embedded/shell/shell.js';
import {
  contextState,
  debugState,
  hashText,
  initializeState,
  isCurrentInstance,
  isCurrentRuntime,
  normalizeActiveTab,
  normalizeText,
  outlineEnabled,
  outlineState,
  runtimeEnabled,
  runtimeState,
  shellState,
  stepwiseEnabled,
  stepwiseGenerationMode,
  stepwiseState,
} from './state.js';
import {
  cancelSettingsOpening,
  ensureSettings,
  loadSettings,
  reloadSettings,
  openSettings,
  openWebsite,
  scheduleSettingsSync,
  syncSettings,
} from './settings-sync.js';
import {
  togglePanelWindow,
  exportPanelState,
  panelReadingState,
  panelWindowAnchor,
  blinkHandoff,
  panelCommand,
  panelDisconnected,
  receivePanelState,
  setDetached,
  syncPanelPreferences,
} from './presentation.js';
import { fallbackHostTypography, readSettingsAppearance } from '../appearance.js';
import { installStyle } from '../../surfaces/embedded/shell/install-styles.js';
import {
  clearOutlineReplyControls,
  observeOutlineRowSizes,
  invalidateOutline,
  refreshOutline,
  resetOutlineFeature,
  syncOutlineReplyControls,
  syncSelectedOutline,
} from '../outline.js';
import { nativeGestureEnded, panelPreferences } from '../../surfaces/desktop/legacy/transport.js';
import {
  cancelFaceClick,
  onResize,
  onLauncherClick,
  onLauncherPointerDown,
  onLauncherKeyDown,
} from '../../surfaces/embedded/shell/interaction.js';
import {
  stopWorkbench,
  setWorkbench,
  openWorkbench,
  closeWorkbench,
} from '../../surfaces/embedded/legacy.js';
import { onSignal, emitSignal } from './signals.js';
import { pushDiagnostic, readDiagnostics } from './diagnostics.js';
import {
  readFontOffset,
  readMaterial,
  readLiquidVariant,
  readPanelHeight,
  readPanelWidth,
  syncTheme,
  toggleMaterial,
  writeMaterial,
} from '../../surfaces/embedded/shell/panel-appearance.js';
import { updateGenerationModeControl } from '../../surfaces/embedded/shell/settings-view.js';

function hasCompletedReplyControl(message, turns) {
  const turn = message.node?.closest(CONVERSATION_TURN_SELECTOR);
  if (
    !turn ||
    !message.turnKey ||
    turn.getAttribute('data-content-search-turn-key') !== message.turnKey
  )
    return false;
  const matches = turns.filter(
    (item) => item.getAttribute('data-content-search-turn-key') === message.turnKey,
  );
  return (
    matches.length === 1 &&
    matches[0] === turn &&
    Boolean(turn.querySelector(`[data-palboo-outline-reply="${CSS.escape(message.turnKey)}"]`))
  );
}

let lastScannedSession = '';
let streamingControls = null;

function releaseStreamingControls() {
  streamingControls?.disconnect();
  streamingControls = null;
}

// Only reuse a fully verified set during the existing busy timer. A missing or hidden
// historical row stays on the full path so it can appear without a transcript mutation.
function observeStreamingControls(root, rows, newest, session) {
  const latest = rows.at(-1);
  const body = latest?.reply?.querySelector(
    '.markdown,[data-markdown-text-style],[class*="markdownContent"]',
  );
  if (!body || latest.key !== newest || rows.length < 2) return;
  const history = rows.slice(0, -1);
  if (history.some(({ row }) => !row)) return;
  const invalidate = () => {
    if (streamingControls === watch) releaseStreamingControls();
  };
  const changed = new MutationObserver((records) => {
    if (
      records.every(
        (record) =>
          (record.type === 'attributes' && record.attributeName === MARK_ATTR) ||
          streamingReplyChange(record, body),
      )
    )
      return;
    invalidate();
  });
  const size = observeOutlineRowSizes(history, invalidate);
  const watch = {
    root,
    session,
    turn: latest.turn,
    body,
    selected: outlineState.outlineSelectedTurnKey,
    timer: 0,
    disconnect() {
      changed.disconnect();
      size.disconnect();
    },
  };
  streamingControls = watch;
  // Subscribe after installing the verified controls; those writes are not host changes.
  changed.observe(root, { subtree: true, attributes: true, childList: true, characterData: true });
}

function scan(generation = runtimeState.runtimeGeneration, timerId = 0) {
  return measureWork('scan', () => scanCurrent(generation, timerId));
}
function scanCurrent(generation, timerId) {
  if (IS_POPOUT || !isCurrentRuntime(generation)) return;
  if (timerId && runtimeState.timer !== timerId) return;
  if (timerId) runtimeState.timer = 0;
  runtimeState.scans += 1;
  installStyle();
  installFloat();
  const stepwiseActive = stepwiseEnabled();
  const outlineActive = outlineEnabled();
  if (!stepwiseActive && !outlineActive) {
    releaseStreamingControls();
    localWork.clear();
    renderFloat();
    return;
  }

  const root = chatRoot();
  if (!root && contextState.chatBinding.mode === 'locked') {
    releaseStreamingControls();
    localWork.clear();
    cancelStepwiseRequest();
    clearOutlineReplyControls();
    setScanStatus('source-unavailable', {});
    renderFloat();
    return;
  }
  const busy = Boolean(root && chatBusy(root));
  const ready = root && !busy;
  if (ready) {
    releaseStreamingControls();
    const read = prepareWorkExchange(false, root);
    if (read) {
      void read.then((current) => {
        if (current && isCurrentRuntime(generation)) scheduleScan(0);
      });
      return;
    }
  } else {
    localWork.clear();
    cancelStepwiseRequest();
  }
  const session = root ? contextState.activeContext.sessionId : '';
  const switched = Boolean(session && lastScannedSession && session !== lastScannedSession);
  if (session) lastScannedSession = session;
  const reuseControls =
    busy &&
    outlineActive &&
    timerId &&
    streamingControls?.timer === timerId &&
    streamingControls.root === root &&
    streamingControls.session === session &&
    streamingControls.selected === outlineState.outlineSelectedTurnKey &&
    streamingControls.turn === contextState.latestTurnAnchor?.turnNode;
  if (!reuseControls) releaseStreamingControls();
  const turns = outlineActive && !reuseControls ? conversationTurnElements(root) : undefined;
  const message = ready ? findWorkAssistantMessage(root, turns) : null;
  if (outlineActive && !reuseControls) {
    // 操作入口属于已完成的回答；当前一轮生成不能清掉历史回答的入口。
    // 生成期间只核对轮次身份，不为挂载按钮反复解析全部正文。
    if (!ready) updateMountedTurnAnchor(root, turns, false);
    const newest = message?.turnKey || contextState.latestTurnAnchor?.turnKey || '';
    const rows = syncOutlineReplyControls(revealReplyOutline, newest, turns, busy, null, root);
    if (busy) observeStreamingControls(root, rows, newest, session);
    if (outlineState.outlineHistorical) syncSelectedOutline();
  } else if (!outlineActive) clearOutlineReplyControls();
  if (!ready) {
    if (
      outlineActive &&
      !outlineState.outlineHistorical &&
      (outlineState.outlineItems.length || outlineState.outlineMessage)
    )
      invalidateOutline(null, busy);
    const statusChanged = setScanStatus('not-ready', { busy });
    if (statusChanged) renderFloat();
    // Always recheck the live stop control, even when the native rows can be reused.
    if (busy) {
      scheduleScan(STREAM_IDLE_MS);
      if (streamingControls) streamingControls.timer = runtimeState.timer;
    }
    return;
  }
  const followLatest = outlineActive && !outlineState.outlineHistorical;
  if (contextState.scanBusy) contextState.lastAssistantAt = Date.now();

  if (!message) {
    if (contextState.lastAssistantHash) {
      contextState.lastAssistantHash = '';
      contextState.activeContext.assistantMessageId = '';
      clearPromptsForNewAssistant('');
    }
    if (followLatest && (outlineState.outlineItems.length || outlineState.outlineMessage))
      invalidateOutline(null, false);
    const busy =
      localWork.peek(contextState.activeContext.paneRoot, contextState.activeContext.sessionId)
        ?.busy === true;
    if (busy) scheduleScan(STREAM_IDLE_MS);
    const statusChanged = setScanStatus(busy ? 'not-ready' : 'no-assistant-message', { busy });
    if (statusChanged) renderFloat();
    return;
  }

  const nextAssistantMessageId = assistantMessageId(message);
  const answerChanged = contextState.activeContext.assistantMessageId !== nextAssistantMessageId;
  if (answerChanged) {
    cancelStepwiseRequest();
    contextState.activeContext.assistantMessageId = nextAssistantMessageId;
  }

  const assistantText = message.markdown ?? normalizeText(message.text);
  const hash = hashText(assistantText);
  const now = Date.now();

  const textChanged = hash !== contextState.lastAssistantHash;
  if (followLatest && (answerChanged || textChanged))
    invalidateOutline(message, busy, { render: !textChanged });

  if (textChanged) {
    contextState.lastAssistantHash = hash;
    contextState.lastAssistantAt = now;
    shellState.surpriseUntil = now + NEW_ANSWER_EXPRESSION_MS;
    scheduleExpressionRefresh(NEW_ANSWER_EXPRESSION_MS);
    setScanStatus('assistant-changed', { hash, textLength: assistantText.length });
    // 已完成的另一聊天可马上阅读。生成仍使用同一稳定窗口和上下文校验。
    const refreshOnSwitch =
      switched &&
      followLatest &&
      (message.outlineSource || hasCompletedReplyControl(message, turns));
    const renderTogether =
      refreshOnSwitch &&
      (shellState.layoutMode === 'workbench' || shellState.activeTab === 'outline');
    if (stepwiseActive) {
      clearPromptsForNewAssistant(hash, { render: !renderTogether });
    } else if (!renderTogether) {
      emitSignal('render', undefined);
    }
    if (refreshOnSwitch) {
      const refresh = refreshOutline({ message, assistantHash: hash, render: !renderTogether });
      if (renderTogether)
        void refresh.finally(() => {
          if (isCurrentRuntime(generation)) emitSignal('render', undefined);
        });
    }
    scheduleScan(STREAM_IDLE_MS + 120);
    return;
  }

  if (now - contextState.lastAssistantAt < STREAM_IDLE_MS) {
    setScanStatus('assistant-settling', { hash });
    scheduleScan(STREAM_IDLE_MS);
    return;
  }

  if (
    followLatest &&
    (outlineState.outlineSourceHash !== hash ||
      outlineState.outlineMessage !== message.node ||
      (message.markdown && outlinePageDirty) ||
      (outlineState.outlineStatus === 'unavailable'
        ? message.node?.isConnected
        : !message.node?.isConnected)) &&
    !outlineState.outlineRefreshPromise
  ) {
    outlinePageDirty = false;
    void refreshOutline({ message, assistantHash: hash });
  }
  if (!stepwiseActive) {
    const statusChanged = setScanStatus('ready', {
      hash,
      outlineOnly: true,
      outlineCount: outlineState.outlineItems.length,
    });
    if (statusChanged) renderFloat();
    return;
  }

  const userText = message.markdown ? message.userText : findPreviousUserText(message);
  const bridgeKey = bridgeRequestKey(userText, assistantText);
  if (stepwiseState.bridgePendingHash && stepwiseState.bridgePendingHash !== bridgeKey)
    clearPromptsForNewAssistant(hash);
  const generationMode = stepwiseGenerationMode();
  const manualRequestPending =
    generationMode === 'manual' &&
    stepwiseState.bridgeStatus === 'pending' &&
    stepwiseState.bridgePendingHash === bridgeKey;
  stepwiseState.bridgeActiveKey = bridgeKey;
  const bridgeResult = stepwiseState.bridgeCache.get(bridgeKey);
  const hasSuccessfulCache = bridgeResult?.status === 'ok';
  let prompts = [];

  if (generationMode === 'manual' && !hasSuccessfulCache && !manualRequestPending) {
    stepwiseState.bridgeStatus = 'manual-ready';
    stepwiseState.bridgeError = '';
    stepwiseState.promptContext = contextSnapshot();
  } else if (manualRequestPending) {
    stepwiseState.bridgeError = '';
    stepwiseState.promptContext = contextSnapshot();
  } else if (hasSuccessfulCache) {
    prompts = Array.isArray(bridgeResult.prompts) ? bridgeResult.prompts : [];
    stepwiseState.bridgeStatus = 'ok';
    stepwiseState.bridgeError = '';
    stepwiseState.promptContext = contextSnapshot();
  } else {
    if (bridgeResult) {
      stepwiseState.bridgeStatus =
        bridgeResult.status ||
        (bridgeResult.error ? 'failed' : bridgeResult.disabled ? 'disabled' : 'ok');
      stepwiseState.bridgeError = bridgeResult.error || '';
      stepwiseState.promptContext = contextSnapshot();
    } else {
      requestBridgeStepwise(bridgeKey, userText, assistantText, 'auto', {
        local: Boolean(message.markdown),
      });
    }
  }
  setScanStatus('ready', {
    hash,
    bridgeCached: Boolean(bridgeResult),
    promptCount: prompts.length,
  });

  const nextHash = hashText(
    `${generationMode}:${stepwiseState.bridgeStatus}:${prompts.map((item) => `${item.label}\n${item.prompt}`).join('\n\n')}`,
  );
  const renderedHash = `${hash}:${nextHash}`;
  if (stepwiseState.currentHash !== renderedHash) {
    stepwiseState.currentHash = renderedHash;
    stepwiseState.prompts = prompts;
    stepwiseState.promptContext = contextSnapshot();
    shellState.promptPreviewIndex = 0;
    renderFloat();
  }
}

function scheduleScan(delay = SCAN_DELAY_MS) {
  if (IS_POPOUT) return;
  if (!isCurrentRuntime()) return;
  if (runtimeState.timer) window.clearTimeout(runtimeState.timer);
  const generation = runtimeState.runtimeGeneration;
  const timer = window.setTimeout(() => scan(generation, timer), delay);
  runtimeState.timer = timer;
}

let outlinePageDirty = false;

const scanOwnUi = `[${ROOT_ATTR}],[data-palboo-features-root],[data-palboo-outline-reply],[data-palboo-side-chat],[data-palboo-prompt],[data-palboo-launcher]`;
const chatStructure =
  '.thread-scroll-container,[role="dialog"],dialog,[data-thread-id],[data-session-id],[data-conversation-id],[data-tab-id],[data-above-composer-conversation-id],[data-response-annotation-conversation],a[href*="/c/"],a[href*="/conversation/"]';
const composerControl = 'button,[role="button"],textarea,.ProseMirror,[contenteditable="true"]';

function affectsChatScan(mutation) {
  const target =
    mutation.target instanceof Element ? mutation.target : mutation.target.parentElement;
  if (!target || target.closest(scanOwnUi) || composerDraftText(target, mutation)) return false;
  const active = contextState.activeContext.paneRoot;
  const inActive = !active?.isConnected || active.contains(target);
  if (mutation.type === 'attributes')
    return inActive || (target.tagName === 'FORM' && target === active?.nextElementSibling);
  const otherThread = !inActive && target.closest('.thread-scroll-container');
  const inControl = !otherThread && target.closest(composerControl);
  if (mutation.type === 'characterData') return inActive || Boolean(inControl);
  // 自有按钮由 Palboo 插入宿主操作栏；同批混有宿主节点时仍要扫描。
  const structure = otherThread ? chatStructure : `${chatStructure},${composerControl}`;
  return [...mutation.addedNodes, ...mutation.removedNodes].some((node) => {
    if (node instanceof Element && node.matches(scanOwnUi)) return false;
    if (inActive || inControl) return true;
    return (
      node instanceof Element && (node.matches(structure) || Boolean(node.querySelector(structure)))
    );
  });
}

function isReplyTextChange(record) {
  const target = record.target instanceof Element ? record.target : record.target.parentElement;
  if (!target?.closest(CONVERSATION_TURN_SELECTOR) || target.closest(composerControl)) return false;
  return textMutation(record) || streamingReplyChange(record, streamingControls?.body);
}

function installObserver() {
  if (!isCurrentRuntime()) return false;
  const root = document.body || document.documentElement;
  if (!root) return false;

  const generation = runtimeState.runtimeGeneration;
  let structureTimer = 0;
  runtimeState.observer = new MutationObserver((mutations) => {
    if (!isCurrentRuntime(generation)) return;
    window.__palbooTypography?.addedSources(mutations);
    archivedSidebar?.sync();
    const relevant = mutations.filter(affectsChatScan);
    if (relevant.length || !shellState.root?.isConnected) {
      localWork.pageChanged(relevant);
      if (
        outlineState.outlineMessage &&
        relevant.some((m) => outlineState.outlineMessage.contains(m.target))
      )
        outlinePageDirty = true;
      // 已排队的挂载/切换不能被后续文字推迟。生成中只改正文时，沿用已有忙碌复查。
      const pane = contextState.activeContext.paneRoot;
      const replaced = relevant.some(
        (record) =>
          record.target === pane && record.removedNodes.length && record.addedNodes.length,
      );
      const nextSession =
        replaced &&
        lastScannedSession &&
        contextState.chatBinding.mode !== 'locked' &&
        replacementSessionHint(pane, lastScannedSession);
      const switching = nextSession && nextSession !== lastScannedSession;
      if (!switching && runtimeState.timer && runtimeState.timer === structureTimer) return;
      const textOnly =
        shellState.root?.isConnected && relevant.length > 0 && relevant.every(isReplyTextChange);
      if (textOnly && contextState.scanBusy && runtimeState.timer) return;
      scheduleScan(switching ? 0 : SCAN_DELAY_MS);
      if (!textOnly) structureTimer = runtimeState.timer;
    }
  });
  runtimeState.observer.observe(root, {
    childList: true,
    subtree: true,
    characterData: true,
    attributeFilter: [
      'data-markdown-copy-content',
      'data-above-composer-conversation-id',
      'data-response-annotation-conversation',
      'data-content-search-turn-key',
    ],
  });
  return true;
}

function onWorkNotification(event) {
  if (localWork.changed(event)) {
    cancelStepwiseRequest();
    if (outlineState.outlineHistorical) invalidateOutline();
    scheduleScan();
  }
}

function stopRuntime() {
  releaseStreamingControls();
  window.removeEventListener('message', onWorkNotification);
  cancelStepwiseRequest();
  localWork.clear();
  cancelSettingsOpening();
  stopLauncher();
  stopFeatureHost();
  stopWorkbench();
  cancelFaceClick();
  window.dispatchEvent(
    new CustomEvent('palboo:stop', { detail: { destroy: runtimeState.destroyed } }),
  );
  runtimeState.runtimeActive = false;
  runtimeState.runtimeGeneration += 1;
  contextState.latestTurnAnchor = null;
  if (runtimeState.domReadyHandler)
    document.removeEventListener('DOMContentLoaded', runtimeState.domReadyHandler);
  runtimeState.domReadyHandler = null;
  if (runtimeState.timer) window.clearTimeout(runtimeState.timer);
  if (shellState.expressionTimer) window.clearTimeout(shellState.expressionTimer);
  if (outlineState.flashTimer) window.clearTimeout(outlineState.flashTimer);
  if (shellState.materialAnimTimer) window.clearTimeout(shellState.materialAnimTimer);
  if (shellState.completionBeamTimer) window.clearTimeout(shellState.completionBeamTimer);
  if (shellState.snapTimer) window.clearTimeout(shellState.snapTimer);
  if (shellState.eyeRaf) window.cancelAnimationFrame(shellState.eyeRaf);
  runtimeState.timer = 0;
  shellState.expressionTimer = 0;
  outlineState.flashTimer = 0;
  shellState.materialAnimTimer = 0;
  shellState.completionBeamTimer = 0;
  shellState.snapTimer = 0;
  shellState.eyeRaf = 0;
  shellState.surpriseUntil = 0;
  stepwiseState.bridgeActiveKey = '';
  stepwiseState.bridgePendingHash = '';
  stepwiseState.bridgePendingRequestId = 0;
  shellState.viewTransitioning = false;
  shellState.pendingTab = '';
  shellState.pendingRender = false;
  shellState.popover?.removeAttribute?.('data-snap-right');
  cancelViewAnimation();
  cancelSourceCueAnimation();
  cancelMorphAnimations();
  shellState.handoffGeneration += 1;
  shellState.handoffAnimation?.cancel?.();
  shellState.handoffAnimation = null;
  shellState.handoffPromise = null;
  shellState.handoffTarget = null;
  shellState.dragCleanup?.();
  shellState.resizeCleanup?.();
  shellState.viewReorderCleanup?.();
  shellState.contentFadeCleanup?.();
  shellState.eyeCleanup?.();
  shellState.eyeCleanup = null;
  shellState.contentFadeCleanup = null;
  shellState.eyePointer = null;
  document
    .querySelectorAll('.companion-stepwise-active-pane, .companion-stepwise-pane-flash')
    .forEach((node) => {
      node.classList.remove('companion-stepwise-active-pane', 'companion-stepwise-pane-flash');
    });
  removeContextTracking();
  if (shellState.keyHandler) document.removeEventListener('keydown', shellState.keyHandler, true);
  shellState.keyHandler = null;
  window.removeEventListener('resize', onResize);
  runtimeState.observer?.disconnect();
  runtimeState.observer = null;
  shellState.themeObserver?.disconnect();
  shellState.themeObserver = null;
  disposePopoutFonts();
  clearPromptInteractionTimers();
  clearOutlineReplyControls();
  resetOutlineFeature();
  shellState.featureCleanup?.();
  shellState.root?.remove();
  shellState.root = null;
  shellState.fab = null;
  shellState.popover = null;
  shellState.glass = null;
  shellState.rim = null;
  shellState.completionBeam = null;
  shellState.panel = null;
  shellState.layout = null;
  shellState.drag = null;
  shellState.resizeDrag = null;
  shellState.dragCleanup = null;
  shellState.resizeCleanup = null;
  shellState.viewReorderCleanup = null;
  shellState.suppressViewTabClickUntil = 0;
  shellState.focusAfterMorph = '';
  contextState.pinnedThreadRoot = null;
  contextState.pinnedThreadAt = 0;
  lastScannedSession = '';
  contextState.activeContext = {
    paneRoot: null,
    paneKey: '',
    sessionId: '',
    assistantMessageId: '',
    generation: contextState.activeContext.generation + 1,
  };
  document.getElementById(STYLE_ID)?.remove();
  shellState.open = false;
}

function activateRuntime() {
  if (!isCurrentInstance()) return false;
  if (!runtimeState.runtimeActive) {
    runtimeState.runtimeGeneration += 1;
    runtimeState.runtimeActive = true;
  }
  const generation = runtimeState.runtimeGeneration;
  shellState.activeTab = normalizeActiveTab();
  installStyle();
  installFloat();
  if (IS_POPOUT) {
    renderFloat();
    return true;
  }
  startFeatureHost();
  installContextTracking();
  window.addEventListener('message', onWorkNotification);
  if (!runtimeState.observer && !installObserver()) {
    const domReadyHandler = () => {
      if (runtimeState.domReadyHandler === domReadyHandler) runtimeState.domReadyHandler = null;
      if (!isCurrentRuntime(generation)) return;
      installObserver();
      installFloat();
      void ensureSettings();
      scheduleScan(0);
    };
    runtimeState.domReadyHandler = domReadyHandler;
    document.addEventListener('DOMContentLoaded', domReadyHandler, { once: true });
  }
  scheduleScan(0);
  return true;
}

function destroy() {
  archivedSidebar?.setEnabled(false);
  archivedSidebar = null;
  stopModelDial?.();
  stopModelDial = null;
  stopNextDrop?.();
  stopNextDrop = null;
  stopPerformance();
  if (!IS_POPOUT) window.__palbooPromptEnhancer?.destroy();
  if (!IS_POPOUT) window.__palbooSideChat?.destroy();
  if (!IS_POPOUT) window.__palbooTerminology?.destroy();
  if (!IS_POPOUT) window.__palbooTerminologyImports?.destroy();
  if (!IS_POPOUT) window.__palbooBots?.destroy();
  shellState.featureCleanup?.();
  clearTimeout(shellState.detachedRecoveryTimer);
  if (!IS_POPOUT) sessionStorage.removeItem(DETACHED_KEY);
  runtimeState.destroyed = true;
  stepwiseState.promptContext = null;
  contextState.latestTurnAnchor = null;
  contextState.pinnedPaneKey = '';
  contextState.pinnedSessionId = '';
  contextState.pinnedThreadRoot = null;
  if (runtimeState.settingsSyncTimer) window.clearTimeout(runtimeState.settingsSyncTimer);
  runtimeState.settingsSyncTimer = 0;
  cancelSourceCueAnimation();
  cancelViewAnimation();
  stopRuntime();
  runtimeState.signalCleanup?.();
  if (window[API_KEY]?.instanceId === INSTANCE_ID) {
    if (!IS_POPOUT) {
      window.__palbooTypography?.destroy();
      delete window.__palbooTypography;
    }
    delete window[API_KEY];
  }
}

async function start() {
  scheduleSettingsSync();
  if (runtimeState.startupPromise) return runtimeState.startupPromise;
  const generation = runtimeState.runtimeGeneration;
  runtimeState.startupPromise = (async () => {
    const settings = await ensureSettings();
    if (!isCurrentInstance() || generation !== runtimeState.runtimeGeneration) return;
    if (!runtimeEnabled(settings)) {
      pushDiagnostic('startup:disabled', {});
      runtimeState.startupPromise = null;
      return;
    }
    activateRuntime();
  })();
  return runtimeState.startupPromise;
}

function revealReplyOutline() {
  if (independentFeatures()) {
    const epoch = outlineState.outlineEpoch;
    void revealFeature('outline').catch((error) => {
      if (outlineState.outlineEpoch !== epoch) return;
      outlineState.outlineError = String(error);
      outlineState.outlineStatus = 'error';
      emitSignal('render', undefined);
    });
    return;
  }
  shellState.activeTab = 'outline';
  setOpen(true, 'panel');
  emitSignal('render', { preserveMorph: true });
}

async function launcherAction(action, toggle = false) {
  if (!hostPageAllowed() && action !== 'settings') return;
  if (!toggle) cancelFaceClick();
  if (action !== 'settings' && independentFeatures() && featureTransitioning()) return;
  if (action === 'toggle') {
    if (runtimeState.settings?.popoutSupported === true) emitSignal('windowToggle', undefined);
    return;
  }
  if (action === 'settings') {
    const result = await openSettings();
    if (!result.ok && !result.cancelled) throw Error(result.message);
    return;
  }
  if (action === 'outside') {
    if (runtimeState.settings?.popoutSupported !== true) return;
    if (independentFeatures()) {
      if (featurePlacement() === 'desktop') await revealMainFeature();
      else await popoutSelectedFeature();
    } else if (!shellState.detached) await togglePanelWindow({ expand: true });
    return;
  }
  if (independentFeatures() && featurePlacement() === 'desktop') {
    await popoutSelectedFeature();
    toggleFeatureDock(true);
  } else if (shellState.detached) {
    const result = await bridgeCall('/panel/return', {});
    if (result.error) throw Error(result.error);
  } else if (independentFeatures() && featurePlacement() === 'sidebar') {
    const reopened = await reopenMainFeatures();
    toggleFeatureDock(reopened || !toggle ? true : undefined);
  } else {
    const reopened = independentFeatures() && (await reopenMainFeatures());
    setOpen(reopened || (toggle ? !shellState.open : true));
  }
}

let stopNextDrop = null;
let stopModelDial = null;
let archivedSidebar = null;
function syncTools() {
  if (IS_POPOUT || !isCurrentInstance() || !runtimeState.settingsLoaded) return;
  if (PALBOO_DEVELOPMENT) {
    if (runtimeState.settings?.modelControlEnabled === true) {
      stopModelDial ??= installModelMenuDial(isCurrentInstance);
    } else {
      stopModelDial?.();
      stopModelDial = null;
    }
  }
  if (!window.__palbooSideChat) installSideChatSwitcher({ isEnabled: isCurrentInstance });
  else window.__palbooSideChat.refresh();
  if (!stopNextDrop)
    stopNextDrop = installNextDrop({
      read: exportPanelState,
      command: panelCommand,
      readComposer: () => (isCurrentInstance() ? quickInputTarget() : null),
      tasksEnabled: () => isCurrentInstance() && runtimeState.settings?.taskBoardEnabled === true,
      finishDesktopDrop: (input) => bridgeCall('/features', input),
    });
  if (grokbotEnabled() || runtimeState.settings?.agentDelegationEnabled === true) {
    if (!window.__palbooBots)
      installBots({
        isEnabled: isCurrentInstance,
        botEnabled: grokbotEnabled,
        localEnabled: () => runtimeState.settings?.agentDelegationEnabled === true,
      });
    else window.__palbooBots.syncAccess();
  } else window.__palbooBots?.destroy();
  if (runtimeState.settings?.promptEnhancementEnabled !== false) {
    if (!window.__palbooPromptEnhancer)
      installPromptEnhancer({
        request: bridgeCall,
        isEnabled: () =>
          isCurrentInstance() && runtimeState.settings?.promptEnhancementEnabled !== false,
      });
  } else window.__palbooPromptEnhancer?.destroy();
  if (runtimeState.settings?.terminologyImportsPending === true) {
    if (!window.__palbooTerminologyImports)
      installTerminologyImports({
        request: bridgeCall,
        isEnabled: () =>
          isCurrentInstance() && runtimeState.settings?.terminologyImportsPending === true,
      });
  } else window.__palbooTerminologyImports?.destroy();
  if (runtimeState.settings?.terminologyEnabled !== false) {
    if (!window.__palbooTerminology)
      installTerminology({
        request: bridgeCall,
        getRoot: chatRoot,
        getSessionId: () => contextSnapshot().sessionId,
        isBusy: chatBusy,
        getExchange: () => ({
          ...terminologyExchange(),
          title: document.title,
        }),
      });
  } else window.__palbooTerminology?.destroy();
}

function install() {
  // Re-injection replaces stale instances instead of layering another UI on top.
  const previous = window[API_KEY];
  const previousRuntimeHealthy =
    previous?.state?.runtimeActive === true &&
    previous?.state?.settingsLoaded === true &&
    document.readyState !== 'loading' &&
    previous?.state?.root?.isConnected === true &&
    previous?.state?.popover?.isConnected === true &&
    Boolean(previous?.state?.observer) &&
    document.querySelectorAll?.(`[${ROOT_ATTR}="true"]`).length === 1 &&
    document.querySelectorAll?.(`#${STYLE_ID}`).length === 1 &&
    document.querySelectorAll('[data-palboo-dock]').length <= 1 &&
    document.getElementById(STYLE_ID)?.dataset.codexStepwiseStyleVersion === SCRIPT_VERSION;
  if (
    previous?.version === SCRIPT_VERSION &&
    previous?.state?.destroyed !== true &&
    previousRuntimeHealthy
  ) {
    previous.syncSettings?.();
    previous.start?.();
    return;
  }
  if (previous && typeof previous.destroy === 'function') previous.destroy();
  document.querySelectorAll?.(`[${ROOT_ATTR}="true"]`).forEach((node) => node.remove());
  // Older runtimes could leave empty layout slots after replacing their root.
  document
    .querySelectorAll('[data-palboo-dock],[data-codex-buddy-dock]')
    .forEach((node) => node.remove());
  document.getElementById(STYLE_ID)?.remove();

  initializeState({
    width: readPanelWidth(),
    height: readPanelHeight(),
    hostTypography: fallbackHostTypography(),
    fontOffset: readFontOffset(),
    material: readMaterial(),
    liquidVariant: readLiquidVariant(),
    diagnostics: readDiagnostics(),
  });
  const archive = IS_POPOUT
    ? null
    : createLocalChatArchive({ isCurrent: isCurrentInstance, enabled: false });
  archivedSidebar = archive
    ? createArchivedSidebar({ read: archivedSidebarIds, isCurrent: isCurrentInstance })
    : null;
  const stopSignals = [
    onSignal('tools', () => {
      const enabled =
        runtimeState.settingsLoaded && runtimeState.settings?.chatArchiveEnabled !== false;
      archive?.setEnabled(enabled);
      archivedSidebar?.setEnabled(enabled);
    }),
    onSignal('tools', syncTools),
    onSignal('render', (options) =>
      measureWork('render', () => {
        renderFloat(options);
        if (IS_POPOUT || !runtimeState.runtimeActive) return;
        const expression = resolveFabExpression();
        syncLauncher({
          open:
            shellState.open ||
            shellState.detached ||
            (independentFeatures() && featurePlacement() === 'desktop'),
          root: shellState.root,
          canUseOfficial: () => Boolean(chatRoot()),
          pluginOpened: () => {
            cancelFaceClick();
            if (independentFeatures()) toggleFeatureDock(false);
            else if (!shellState.detached) setOpen(false);
          },
          expression,
          expressionLabel: fabExpressionLabel(expression),
          sourceCue: activePaneCue(),
          currentLocation: (
            independentFeatures() ? featurePlacement() === 'desktop' : shellState.detached
          )
            ? 'outside'
            : 'inside',
          settingsStatus: runtimeState.settingsOpenStatus,
          settingsBusy: runtimeState.settingsOpening,
          dismissSettingsStatus: () => {
            runtimeState.settingsOpenStatus = '';
            emitSignal('render', undefined);
          },
          appearance: panelAppearance,
          outsideAvailable: runtimeState.settings?.popoutSupported === true,
          switching: independentFeatures() && featureTransitioning(),
          action: (action) => launcherAction(action),
          click: (event) => {
            const run = (action) => {
              void launcherAction(action, true).catch((error) => {
                if (action !== 'settings') {
                  stepwiseState.bridgeError = String(error);
                  runtimeState.settingsOpenStatus = String(error);
                }
                emitSignal('render', undefined);
              });
            };
            onLauncherClick(
              event,
              () => run(shellState.launcherAction),
              () => run(shellState.launcherDoubleAction),
            );
          },
          pointerDown: onLauncherPointerDown,
          keyDown: onLauncherKeyDown,
          settingsBrowser: () => emitSignal('openSettings', 'web'),
          settings: () => {
            cancelFaceClick();
            void launcherAction(shellState.launcherContextAction).catch((error) => {
              runtimeState.settingsOpenStatus = String(error);
              emitSignal('render', undefined);
            });
          },
        });
      }),
    ),
    onSignal('scan', (delay) => scheduleScan(delay)),
    onSignal('runtime', (enabled) => (enabled ? activateRuntime() : stopRuntime())),
    onSignal('bindingUnavailable', () => {
      window.dispatchEvent(new Event('palboo-chat-context'));
      cancelStepwiseRequest();
      localWork.clear();
      stepwiseState.stepwiseEpoch += 1;
      stepwiseState.bridgePendingHash = '';
      stepwiseState.bridgePendingRequestId = 0;
      if (stepwiseState.bridgeStatus === 'pending') stepwiseState.bridgeStatus = 'idle';
      outlineState.outlineEpoch += 1;
      outlineState.outlineRefreshPromise = null;
      if (outlineState.outlineStatus === 'pending')
        outlineState.outlineStatus = outlineState.outlineItems.length ? 'ready' : 'idle';
    }),
    onSignal('context', () => {
      window.dispatchEvent(new Event('palboo-chat-context'));
      window.__palbooTypography?.invalidate();
      window.__palbooTerminology?.contextChanged();
      localWork.clear();
      resetStepwiseFeature('idle', { preserveCache: true });
      resetOutlineFeature();
    }),
    onSignal('complete', (count) => triggerCompletionBeam(count)),
    onSignal('preview', () => clearPromptInteractionTimers()),
    onSignal('openSettings', () => {
      cancelFaceClick();
      void openSettings();
    }),
    onSignal('settings', () => {
      void reloadSettings();
    }),
    onSignal('generationControl', ({ mode, busy }) => updateGenerationModeControl(mode, busy)),
    onSignal('verify', () => scan()),
    onSignal('theme', () => syncTheme()),
    onSignal(
      'windowToggle',
      (options) =>
        void (independentFeatures() ? popoutSelectedFeature() : togglePanelWindow(options)),
    ),
    onSignal('workbenchToggle', (expanded) =>
      independentFeatures()
        ? toggleFeatureDock(expanded)
        : expanded
          ? openWorkbench()
          : closeWorkbench(),
    ),
  ];
  runtimeState.signalCleanup = () => stopSignals.forEach((stop) => stop());
  if (!IS_POPOUT)
    window.__palbooTypography = createTypographyTracker(
      chatRoot,
      () => window.__palbooModelControl?.inputTarget({ includeTrigger: false })?.composer,
    );
  let appliedTypography;
  let appliedRoot;
  let settingsRevision = -1;
  let settingsAppearance;
  let colorRevision = -1;
  let colorRoot;
  let colors;
  window[API_KEY] = {
    version: SCRIPT_VERSION,
    instanceId: INSTANCE_ID,
    gitChatTarget,
    translate: tr,
    development: DEVELOPMENT,
    get state() {
      return debugState();
    },
    scan,
    samplePerformance,
    stopPerformance,
    start,
    destroy,
    loadSettings,
    openSettings,
    openWebsite,
    archiveLocalChats: archive
      ? async (...args) => {
          if (!runtimeState.settingsLoaded && runtimeState.settings?.chatArchiveEnabled !== false) {
            await ensureSettings();
            if (!runtimeState.settingsLoaded) throw Error('无法确认本地聊天归档设置，请重试。');
          }
          const result = await archive(...args);
          if (args[0] === 'apply' && 'archived' in result && result.archived > 0) {
            archivedSidebar?.refresh(result.source ?? 'local');
          }
          return result;
        }
      : undefined,
    syncSettings,
    setOpen,
    setWorkbench,
    setMaterial: writeMaterial,
    toggleMaterial,
    dockRight: dockRightKeepHeight,
    getFabExpression: () => resolveFabExpression(),
    renderFloat,
    panelPreferences,
    exportPanelState,
    panelAppearance: () => {
      const revision = window.__palbooTypography?.revision();
      if (revision !== colorRevision || colorRoot !== shellState.root || !colors) {
        colors = panelAppearance();
        colorRevision = revision;
        colorRoot = shellState.root;
      }
      return colors;
    },
    settingsAppearance: (force = false) => {
      const revision = window.__palbooTypography?.revision();
      if (force || revision !== settingsRevision) {
        const sample = measureWork('settings-appearance', () => readSettingsAppearance(force));
        if (sample) settingsAppearance = sample;
        settingsRevision = revision;
      }
      if (!settingsAppearance) return settingsAppearance;
      const language = document.documentElement.lang.split('-')[0].toLowerCase();
      return {
        ...settingsAppearance,
        language: language === 'zh' ? 'zh-CN' : language === 'en' ? 'en' : undefined,
      };
    },
    syncTypography: (value) => window.__palbooTypography?.configure(value),
    typography: (force = false) => {
      const value = window.__palbooTypography?.snapshot(force);
      if (appliedTypography !== value || appliedRoot !== shellState.root) {
        appliedTypography = value;
        appliedRoot = shellState.root;
        syncTheme();
      }
      return value;
    },
    panelReadingState,
    panelWindowAnchor,
    blinkHandoff,
    panelCommand,
    setDetached,
    syncPanelPreferences,
    receivePanelState,
    panelDisconnected,
    nativeGestureEnded,
    hostPageAllowed,
    desktopStatus: () =>
      measureWork('desktop-status', () => {
        if (runtimeState.runtimeActive && !shellState.root?.isConnected) scheduleScan(0);
        return {
          pageKind: hostPageKind(),
          hasAnswer: Boolean(contextState.lastAssistantHash),
          headings:
            contextState.lastAssistantHash &&
            contextState.lastAssistantHash === outlineState.outlineSourceHash
              ? outlineState.outlineItems.length
              : 0,
        };
      }),
    diagnostics: () => runtimeState.diagnostics.slice(),
    verifyRequest: verifyStepwiseRequest,
    waitForStepwiseCancellation,
  };

  void start();
}

install();
