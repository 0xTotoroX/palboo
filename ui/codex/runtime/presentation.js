/*
 * [INPUT]: 工作台纯布局模型的旧比例迁移及新聊天/Dots 侧栏许可；后台 popoutSupported 能力、共享胶囊状态、宿主上下文与弹出页通信对象。
 * [OUTPUT]: 本地工作台共用来源摘要，跨窗口请求才补齐完整投影； 宿主明暗/语义色投影及原生外观同步；既有桌面心跳的功能归属变更通知； 共享关联及双面板阅读投影、关联/快捷词填入或发送命令及独立 quickPromptToken/聊天身份校验，大纲成功回执不携带失败文案；阅读状态与自定义任务分组按实际渲染外壳接续，窗口往返优先使用左栏图标锚点，桌面置顶按钮串行保存目标值；桌面草稿就绪时立即请求归属核验，收回确认同步解除交互锁。
 * [POS]: 内嵌与系统窗口的显示边界，宿主保留业务权威状态，在不可见宿主中仍提供临时屏幕区域与交接眨眼，配合原生窗口位置接续。
 * [PROTOCOL]: 变更时更新此头部，然后检查 AGENTS.md。
 */
import { setLocale, getLocale, tr } from '../../shared/i18n.js';
import { quickPromptToken } from '../../shared/quick-prompts.js';
import { measureWork } from '../../shared/performance.js';
import { DOCK_MIN_WIDTH } from '../../surfaces/embedded/width.js';
import { panelAppearance, syncTheme } from '../../surfaces/embedded/shell/panel-appearance.js';
import { syncFeatureRevision } from '../../surfaces/embedded/features.js';
import { launcherButton } from '../../surfaces/embedded/launcher.js';

import { iconSvg } from '../../shared/icons/index.js';
import { readWorkbenchScroll, writeWorkbenchScroll } from '../../surfaces/workspace/reading.js';
import { normalizeWorkbenchLayout } from '../../surfaces/workspace/legacy-layout.js';
import {
  DETACHED_KEY,
  FONT_OFFSET_KEY,
  HEIGHT_KEY,
  INSTANCE_ID,
  IS_POPOUT,
  LABEL_ONLY_KEY,
  MATERIAL_KEY,
  LIQUID_VARIANT_KEY,
  POPOUT,
  PROMPT_CLICK_MODE_KEY,
  VIEW_ORDER_KEY,
  WIDTH_KEY,
} from '../../shared/constants.js';
import {
  bridgeCall,
  clamp,
  contextState,
  hashText,
  isCurrentRuntime,
  normalizeActiveTab,
  normalizePromptClickMode,
  normalizeViewOrder,
  outlineState,
  runtimeState,
  shellState,
  stepwiseState,
  storage,
} from './state.js';
import {
  chatBindingStatus,
  changeChatBinding,
  bindingSourceReady,
  chatBusy,
  contextMatches,
  contextSnapshot,
} from '../context.js';
import { foregroundSurface } from '../page-context.js';
import {
  clampFontOffset,
  effectiveFontSize,
  clampPanelWidth,
  clampPanelHeight,
  normalizeMaterial,
} from '../../surfaces/embedded/shell/panel-appearance.js';
import { defaultPosition, shellLayout } from '../../surfaces/embedded/shell/geometry.js';
import { emitSignal } from './signals.js';
import {
  fillComposer,
  forceRefreshStepwise,
  normalizePromptState,
  quickInputTarget,
} from '../next.js';
import {
  followLatestOutline,
  outlineJumpTo,
  outlineJumpToAnchor,
  refreshOutline,
} from '../outline.js';
import { panelPreferences, sizeNativePanel } from '../../surfaces/desktop/legacy/transport.js';

let preferencesRevision = -1;

// 仅在交接时读取；屏幕坐标不写入偏好，也不包含宿主正文。
function panelWindowAnchor() {
  if (IS_POPOUT || !shellState.glass?.isConnected) return null;
  const layout = shellLayout();
  const rail = launcherButton()?.getBoundingClientRect();
  // 弹出后玻璃背景层 display:none；从同一套布局计算收回位置，不能读取零尺寸 DOM。
  const dock =
    shellState.layoutMode === 'workbench' && shellState.dockRect?.anchor?.width > 0
      ? shellState.dockRect
      : null;
  const rect =
    rail ||
    (dock
      ? dock.anchor
      : !shellState.open
        ? {
            left: layout.anchor.x,
            top: layout.anchor.y,
            width: layout.chip.width,
            height: layout.chip.height,
            right: layout.anchor.x + layout.chip.width,
            bottom: layout.anchor.y + layout.chip.height,
          }
        : shellState.detached || document.hidden
          ? {
              left: layout.left,
              top: layout.top,
              width: layout.width,
              height: layout.height,
              right: layout.left + layout.width,
              bottom: layout.top + layout.height,
            }
          : shellState.glass.getBoundingClientRect());
  const border = Math.max(0, (window.outerWidth - window.innerWidth) / 2);
  const titlebar = Math.max(0, window.outerHeight - window.innerHeight - border);
  if (
    border > 20 ||
    titlebar > 140 ||
    rect.width < (rail ? 24 : 40) ||
    rect.height < 20 ||
    rect.left < 0 ||
    rect.top < 0 ||
    rect.right > innerWidth ||
    rect.bottom > innerHeight
  )
    return null;
  return {
    x: screenX + border + rect.left,
    y: screenY + titlebar + rect.top,
    width: rect.width,
    height: rect.height,
  };
}

function blinkHandoff() {
  if (matchMedia('(prefers-reduced-motion: reduce)').matches) return;
  for (const eye of shellState.panel?.querySelectorAll('.csw-fab-eye') || []) {
    eye.animate(
      [
        { transform: 'scaleY(1)' },
        { transform: 'scaleY(.14)', offset: 0.45 },
        { transform: 'scaleY(1)' },
      ],
      { duration: 180, easing: 'ease-in-out' },
    );
  }
}

function applyWorkbenchPreferences(ui) {
  shellState.layoutMode = ui.layoutMode === 'workbench' ? 'workbench' : 'capsule';
  shellState.feature =
    ui.feature === 'outline' || ui.feature === 'board' ? ui.feature : 'workbench';
  shellState.dockWidth = Math.max(DOCK_MIN_WIDTH, Number(ui.dockWidth) || 340);
  shellState.splitRatio = clamp(Number(ui.splitRatio) || 0.45, 0.2, 0.8);
  shellState.dockLayout = normalizeWorkbenchLayout(ui.dockLayout, shellState.splitRatio);
  shellState.popoutLayout = normalizeWorkbenchLayout(ui.popoutLayout, shellState.splitRatio);
  shellState.splitRatio = shellState.dockLayout.verticalRatio;
  shellState.dockOpen = ui.dockOpen !== false;
}

function applyPanelPreferences(ui) {
  if (!ui) return;
  applyWorkbenchPreferences(ui);
  // 保留浮窗请求尺寸；内嵌只在布局时收敛，避免收回后丢失大窗口偏好。
  shellState.width = clampPanelWidth(ui.width, Infinity);
  shellState.height = clampPanelHeight(ui.height, Infinity);
  shellState.fontOffset = clampFontOffset(ui.fontOffset);
  shellState.fontSizes = ui.fontSizes || {};
  shellState.material = normalizeMaterial(ui.material);
  shellState.liquidVariant = ui.liquidVariant === 'clear' ? 'clear' : 'regular';
  shellState.labelOnly = ui.labelOnly === true;
  shellState.promptClickMode = normalizePromptClickMode(ui.promptClickMode);
  shellState.viewOrder = normalizeViewOrder(ui.viewOrder);
  shellState.activeTab = normalizeActiveTab(ui.activeTab);
  shellState.open = IS_POPOUT || ui.open === true;
  for (const [key, value] of [
    [WIDTH_KEY, shellState.width],
    [HEIGHT_KEY, shellState.height],
    [FONT_OFFSET_KEY, shellState.fontOffset],
    [MATERIAL_KEY, shellState.material],
    [LIQUID_VARIANT_KEY, shellState.liquidVariant],
    [LABEL_ONLY_KEY, shellState.labelOnly],
    [PROMPT_CLICK_MODE_KEY, shellState.promptClickMode],
  ])
    storage.set(key, String(value));
  storage.set(VIEW_ORDER_KEY, JSON.stringify(shellState.viewOrder));
  emitSignal('render', undefined);
}

/** @param {string | {language?: string, systemLanguage?: string, action?: string, doubleAction?: string, contextAction?: string, featureRevision?: string, restoreSavedUi?: boolean} | null} launcherAction */
function syncPanelPreferences(ui, revision, detached, launcherAction = 'inside') {
  const previousLocale = getLocale();
  const gestures = typeof launcherAction === 'object' ? launcherAction : null;
  if (gestures?.featureRevision) syncFeatureRevision(gestures.featureRevision);
  for (const [key, value, fallback] of [
    ['launcherDoubleAction', gestures?.doubleAction, 'toggle'],
    ['launcherContextAction', gestures?.contextAction, 'settings'],
  ]) {
    shellState[key] = ['inside', 'outside', 'settings', 'toggle'].includes(value)
      ? value
      : fallback;
  }
  if (launcherAction && typeof launcherAction === 'object') {
    setLocale(launcherAction.language || 'zh-CN', launcherAction.systemLanguage);
    launcherAction = launcherAction.action;
  }
  if (getLocale() !== previousLocale) emitSignal('render', undefined);
  const nextAction =
    typeof launcherAction === 'string' && ['inside', 'outside', 'settings'].includes(launcherAction)
      ? launcherAction
      : 'inside';
  if (shellState.launcherAction !== nextAction) {
    shellState.launcherAction = nextAction;
    emitSignal('render', undefined);
  }
  if (preferencesRevision !== revision) {
    const initial = preferencesRevision === -1;
    preferencesRevision = revision;
    // First read restores a saved host layout even if it has never been edited in Web settings.
    if (revision > 0 || (initial && gestures?.restoreSavedUi === true)) {
      if (ui && JSON.stringify(panelPreferences()) !== JSON.stringify(ui))
        applyPanelPreferences(ui);
    } else if (initial && ui) {
      applyWorkbenchPreferences(ui);
      emitSignal('render', undefined);
    }
  }
  void setDetached(detached, ui, null);
}

function readingContentToken(tab) {
  return hashText(
    JSON.stringify(
      tab === 'next'
        ? [
            runtimeState.settings?.generationRevision,
            stepwiseState.prompts.map(({ label, summary, prompt }) => [label, summary, prompt]),
          ]
        : tab === 'outline'
          ? outlineState.outlineItems.map(({ id, text }) => [id, text])
          : 'settings',
    ),
  );
}

function readingState(viewToken) {
  const body = shellState.panel?.querySelector(
    `.csw-body[data-view-body="${shellState.activeTab}"]`,
  );
  const promptScroll = shellState.panel?.querySelector('.csw-prompt-preview-scroll');
  return {
    viewToken,
    contentToken: readingContentToken(shellState.activeTab),
    taskView: { ...shellState.taskView },
    activeTab: shellState.activeTab,
    scrollTop: readWorkbenchScroll(body),
    promptPreviewIndex: Number(shellState.promptPreviewIndex) || 0,
    promptScrollTop: readWorkbenchScroll(promptScroll),
    ...(shellState.panel?.querySelector('.csw-workbench')
      ? {
          panes: Object.fromEntries(
            ['outline', 'next'].map((kind) => [
              kind,
              {
                contentToken: readingContentToken(kind),
                scrollTop: readWorkbenchScroll(
                  shellState.panel?.querySelector(`.csw-body[data-view-body="${kind}"]`),
                ),
              },
            ]),
          ),
        }
      : {}),
  };
}

function panelReadingState() {
  const viewToken = IS_POPOUT
    ? shellState.remoteSource?.viewToken
    : isCurrentRuntime()
      ? viewTokenForContext(contextSnapshot())
      : null;
  return viewToken || shellState.feature === 'board' ? readingState(viewToken || '') : null;
}

function validReadingState(value, viewToken) {
  return (
    Boolean(value && viewToken) &&
    value.viewToken === viewToken &&
    ['next', 'outline', 'settings'].includes(value.activeTab) &&
    (value.panes ? true : value.contentToken === readingContentToken(value.activeTab)) &&
    Number.isFinite(value.scrollTop) &&
    Number.isInteger(value.promptPreviewIndex) &&
    Number.isFinite(value.promptScrollTop)
  );
}

function applyReadingSelection(value, viewToken) {
  let restoredTasks = false;
  if (
    value?.taskView &&
    typeof value.taskView.search === 'string' &&
    ['board', 'archive', 'attention'].includes(value.taskView.tab) &&
    typeof value.taskView.stage === 'string' &&
    /^[a-z0-9-]{1,64}$/i.test(value.taskView.stage)
  ) {
    shellState.featureCleanup?.();
    Object.assign(shellState.taskView, value.taskView);
    restoredTasks = true;
  }
  if (!validReadingState(value, viewToken)) return restoredTasks;
  shellState.activeTab = normalizeActiveTab(value.activeTab);
  shellState.restoringWorkbench = Boolean(value.panes);
  shellState.promptPreviewIndex = clamp(
    value.panes && value.panes.next?.contentToken !== readingContentToken('next')
      ? 0
      : value.promptPreviewIndex,
    0,
    Math.max(0, stepwiseState.prompts.length - 1),
  );
  return true;
}

function restoreReadingScroll(value, viewToken) {
  shellState.restoringWorkbench = false;
  if (!validReadingState(value, viewToken)) return;
  if (value.panes) {
    for (const kind of ['outline', 'next']) {
      if (value.panes[kind]?.contentToken !== readingContentToken(kind)) continue;
      const pane = shellState.panel?.querySelector(`.csw-body[data-view-body="${kind}"]`);
      writeWorkbenchScroll(pane, value.panes[kind].scrollTop);
    }
    if (value.panes.next?.contentToken === readingContentToken('next')) {
      const preview = shellState.panel?.querySelector('.csw-prompt-preview-scroll');
      writeWorkbenchScroll(preview, value.promptScrollTop);
    }
    return;
  }
  const body = shellState.panel?.querySelector('.csw-body[data-view-body]');
  if (
    !body ||
    body.dataset.viewBody !== value.activeTab ||
    shellState.activeTab !== value.activeTab
  )
    return;
  writeWorkbenchScroll(
    body,
    body.clientHeight
      ? clamp(value.scrollTop, 0, Math.max(0, body.scrollHeight - body.clientHeight))
      : value.scrollTop,
  );
  const promptScroll = body.querySelector('.csw-prompt-preview-scroll');
  if (promptScroll) writeWorkbenchScroll(promptScroll, value.promptScrollTop);
}

async function animateHandoff(next) {
  const root = shellState.root;
  if (!root) return;
  const from = root.dataset.detached === 'true' ? 0 : Number(getComputedStyle(root).opacity);
  shellState.handoffAnimation?.cancel?.();
  shellState.handoffAnimation = null;
  const generation = ++shellState.handoffGeneration;
  root.style.pointerEvents = 'none';
  root.inert = true;
  if (!next) {
    root.style.visibility = '';
    root.setAttribute('data-detached', 'false');
  }
  window.dispatchEvent(new Event('palboo:appearance'));
  if (!next || document.hidden || matchMedia('(prefers-reduced-motion: reduce)').matches) {
    root.style.opacity = '';
  } else {
    const animation = root.animate([{ opacity: from }, { opacity: 0 }], {
      duration: 110,
      easing: 'cubic-bezier(.2, .72, .2, 1)',
      fill: 'forwards',
    });
    shellState.handoffAnimation = animation;
    await animation.finished.catch(() => null);
    if (generation !== shellState.handoffGeneration) return;
    // 先落实可见性，再取消 fill，避免透明动画留在根节点。
    root.style.visibility = 'hidden';
    animation.cancel();
    shellState.handoffAnimation = null;
    root.style.opacity = '';
  }
  if (generation !== shellState.handoffGeneration) return;
  root.style.visibility = next ? 'hidden' : '';
  root.style.pointerEvents = next ? 'none' : '';
  root.setAttribute('data-detached', String(next));
  root.inert = next;
  if (!next) blinkHandoff();
}

async function setDetached(value, ui = null, presentation = null) {
  if (IS_POPOUT || !isCurrentRuntime()) return;
  const next = value === true;
  const changed = next !== shellState.detached;
  const fingerprint = next || shellState.detached ? JSON.stringify(ui) : null;
  const preferencesChanged =
    (next || shellState.detached) && shellState.presentationFingerprint !== fingerprint;
  if (preferencesChanged) {
    shellState.presentationFingerprint = fingerprint;
    applyPanelPreferences(ui);
  }
  shellState.detached = next;
  if ((changed || preferencesChanged) && shellState.layoutMode === 'workbench')
    emitSignal('render', undefined);
  clearTimeout(shellState.detachedRecoveryTimer);
  shellState.detachedRecoveryTimer = next
    ? window.setTimeout(() => {
        if (isCurrentRuntime() && shellState.detached) void setDetached(false, null, null);
      }, 15000)
    : 0;
  if (changed || sessionStorage.getItem(DETACHED_KEY) !== String(next))
    sessionStorage.setItem(DETACHED_KEY, String(next));
  const currentToken = presentation ? viewTokenForContext(contextSnapshot()) : null;
  if (!next && applyReadingSelection(presentation, currentToken)) emitSignal('render', undefined);
  if (!next) restoreReadingScroll(presentation, currentToken);
  if (
    shellState.root &&
    (shellState.handoffPromise || shellState.root.getAttribute('data-detached') !== String(next))
  ) {
    if (shellState.handoffTarget !== next) {
      shellState.handoffTarget = next;
      const handoff = animateHandoff(next).finally(() => {
        if (shellState.handoffPromise === handoff) {
          shellState.handoffPromise = null;
          shellState.handoffTarget = null;
        }
      });
      shellState.handoffPromise = handoff;
    }
    await shellState.handoffPromise;
  }
  // 浮层先完成原有淡化交接，再刷新入口；提前 render 会写 data-detached 并跳过动画。
  if (changed && shellState.layoutMode !== 'workbench') emitSignal('render', undefined);
  if (changed || preferencesChanged) window.dispatchEvent(new Event('palboo:appearance'));
}

/** @returns {import("../../shared/contracts").PanelSnapshot|null} */
function exportPanelState() {
  return measureWork('panel-state', readPanelState);
}

function viewTokenForContext(context) {
  return hashText(
    JSON.stringify([
      quickInputTarget()?.token,
      context.runtimeGeneration,
      context.generation,
      context.sessionId || context.paneKey,
      context.assistantMessageId,
      contextState.lastAssistantHash,
    ]),
  );
}

function workbenchSource() {
  if (IS_POPOUT || !isCurrentRuntime()) return null;
  const context = contextSnapshot();
  const foreground = foregroundSurface();
  const chatTitle =
    foreground?.thread === contextState.activeContext.paneRoot
      ? foreground?.dialog.querySelector('header')?.textContent?.trim().slice(0, 100)
      : '';
  const association = chatBindingStatus();
  return {
    context,
    viewToken: viewTokenForContext(context),
    answerHash: contextState.lastAssistantHash,
    association,
    sourceLabel:
      association.mode === 'locked'
        ? tr('已锁定：{{label}}{{status}}', {
            label: association.label || association.sessionId,
            status: association.available ? '' : tr(' · 来源暂不可用'),
          })
        : chatTitle
          ? tr('聊天 · {{title}}', { title: chatTitle })
          : context.sessionId
            ? tr('Codex · 任务 {{id}}', { id: context.sessionId.slice(-8) })
            : tr('Codex · 未选择任务'),
  };
}

function readPanelState() {
  const source = workbenchSource();
  if (!source) return null;
  const outline = outlineState.outlineItems.map(
    ({ id, text, displayLevel, numberPrefix, labelText }) => ({
      id,
      text,
      displayLevel,
      numberPrefix,
      labelText,
    }),
  );
  const promptToken = hashText(
    JSON.stringify([
      runtimeState.settings?.generationRevision,
      stepwiseState.prompts,
      runtimeState.settings?.quickPrompts,
    ]),
  );
  const outlineToken = hashText(
    JSON.stringify([
      outlineState.outlineContext?.assistantMessageId,
      outlineState.outlineHistorical,
      outlineState.outlinePinnedTurnKey,
      outline,
    ]),
  );
  const appearance = panelAppearance();
  return {
    instanceId: INSTANCE_ID,
    quickPromptToken: quickPromptToken(runtimeState.settings),
    display: {
      labelOnly: shellState.labelOnly,
      promptClickMode: shellState.promptClickMode,
      fontSize: effectiveFontSize(),
    },
    ...source,
    promptToken,
    outlineToken,
    readingState: readingState(source.viewToken),
    prompts: stepwiseState.prompts,
    outlineItems: outline,
    outlineStatus: outlineState.outlineStatus,
    outlineHistorical: outlineState.outlineHistorical,
    outlinePinnedTurnKey: outlineState.outlinePinnedTurnKey,
    // Presence only. The command verifies the current answer and its identity on click.
    outlineSourceAvailable:
      !!contextState.activeContext.paneRoot?.isConnected && source.association.available,
    outlineError: outlineState.outlineError,
    bridgeStatus: stepwiseState.bridgeStatus,
    bridgeError: stepwiseState.bridgeError,
    scanBusy: chatBusy(),
    scanStatus: contextState.scanStatus,
    ...appearance,
    accentColor: getComputedStyle(shellState.root).getPropertyValue('--csw-accent').trim(),
    hostTypography: shellState.hostTypography,
    typography: window.__palbooTypography?.resolved('desktop'),
    settings: runtimeState.settings,
  };
}

/** @param {import("../../shared/contracts").PanelCommand | {kind:"main-return-prepared", revision:string}} command */
function panelCommand(command) {
  if (command?.kind === 'main-return-prepared') {
    if (IS_POPOUT || !isCurrentRuntime()) return { ok: false };
    syncFeatureRevision(command.revision, true);
    return { ok: true };
  }
  if (
    ![
      'association',
      'fill',
      'quick-fill',
      'generate',
      'outline-refresh',
      'outline-jump',
      'outline-anchor',
      'outline-latest',
    ].includes(command?.kind)
  )
    return { ok: false, message: tr('不支持的浮窗操作。') };
  emitSignal('verify', undefined);
  const current = exportPanelState();
  if (!current || command.instanceId !== INSTANCE_ID || command.viewToken !== current.viewToken)
    return { ok: false, message: tr('回答或任务已经变化，请刷新后重试。') };
  if (command.kind === 'association') return changeChatBinding(command.action, command.sessionId);
  const historicalOutline = command.kind.startsWith('outline-') && outlineState.outlineHistorical;
  if (
    !bindingSourceReady() ||
    (!contextMatches(command.context, {
      answer: command.kind !== 'quick-fill' && !historicalOutline,
    }) &&
      !(command.kind === 'quick-fill' && quickInputTarget()))
  )
    return { ok: false, message: tr('聊天来源暂不可用或已变化，请重新确认。') };
  if (['fill', 'generate'].includes(command.kind) && command.promptToken !== current.promptToken)
    return { ok: false, message: tr('建议或生成配置已经更新，请刷新后重试。') };
  if (
    chatBusy() &&
    !historicalOutline &&
    (command.kind !== 'quick-fill' || command.submit === true)
  )
    return { ok: false, message: tr('回答正在生成，请等待完成。') };
  if (command.kind === 'generate') {
    forceRefreshStepwise();
    return { ok: true };
  }
  if (command.kind === 'outline-refresh') {
    void refreshOutline();
    return { ok: true };
  }
  if (command.kind.startsWith('outline-') && command.outlineToken !== current.outlineToken)
    return { ok: false, message: tr('大纲已经更新，请重新选择小节。') };
  if (command.kind === 'outline-latest') return { ok: followLatestOutline() === true };
  if (command.kind === 'outline-jump')
    return outlineJumpTo(command.id)
      ? { ok: true }
      : { ok: false, message: tr('找不到对应小节，请刷新后重试。') };
  if (command.kind === 'outline-anchor')
    return outlineJumpToAnchor(command.anchor)
      ? { ok: true }
      : { ok: false, message: tr('找不到当前回答位置。') };
  if (command.kind === 'fill' || command.kind === 'quick-fill') {
    if (
      command.kind === 'quick-fill' && command.quickPromptToken
        ? command.quickPromptToken !== current.quickPromptToken
        : command.promptToken !== current.promptToken
    )
      return { ok: false, message: tr('建议已经更新，请重新选择。') };
    const index = Number(command.index);
    const items =
      command.kind === 'quick-fill' ? runtimeState.settings?.quickPrompts : stepwiseState.prompts;
    const prompt = Number.isInteger(index) ? items?.[index]?.prompt : null;
    if (!prompt) return { ok: false, message: tr('这条建议已经失效。') };
    const result = fillComposer(prompt, command.submit === true, {
      remote: true,
      quick: command.kind === 'quick-fill',
      append: command.append === true,
      draftFingerprint: command.draftFingerprint,
    });
    return typeof result === 'object'
      ? result
      : result === true
        ? { ok: true }
        : { ok: false, message: tr('无法填入关联的 Codex 输入框。') };
  }
  return { ok: false, message: tr('不支持的浮窗操作。') };
}

async function receivePanelState(result, initial) {
  setLocale(result.preferences?.language || 'system', result.systemLanguage);
  document.documentElement.lang = getLocale();
  if (result.snapshot?.typography) shellState.sharedTypography = result.snapshot.typography;
  if (result.snapshot?.hostTypography) shellState.hostTypography = result.snapshot.hostTypography;
  if (initial || result.preferences.webRevision !== preferencesRevision) {
    preferencesRevision = result.preferences.webRevision;
    applyPanelPreferences(result.preferences.ui);
    shellState.pinnedOnTop = result.preferences.alwaysOnTop;
    await sizeNativePanel(shellState.open);
    if (initial) shellState.position = defaultPosition();
  }
  const source = result.snapshot;
  if (!source) {
    panelDisconnected(tr('Codex 尚未连接；连接恢复后会自动更新。'));
    return;
  }
  const fingerprint = JSON.stringify([getLocale(), source]);
  shellState.remoteSource = source;
  if (fingerprint === shellState.remoteFingerprint && !initial) return;
  shellState.remoteFingerprint = fingerprint;
  if (source.theme === 'light' || source.theme === 'dark') shellState.theme = source.theme;
  for (const name of [
    'surface-opaque',
    'text',
    'muted',
    'faint',
    'accent',
    'hover',
    'divider',
    'danger',
  ]) {
    const value = source.colors?.[name] || (name === 'accent' ? source.accentColor : null);
    for (const target of [shellState.root, document.documentElement]) {
      if (value && CSS.supports('color', value)) target.style.setProperty(`--csw-${name}`, value);
      else target.style.removeProperty(`--csw-${name}`);
    }
  }
  normalizePromptState(source.prompts);
  outlineState.outlineItems = source.outlineItems;
  outlineState.outlineStatus = source.outlineStatus;
  outlineState.outlineHistorical = source.outlineHistorical === true;
  outlineState.outlinePinnedTurnKey = source.outlinePinnedTurnKey ?? '';
  outlineState.outlineError = source.outlineError;
  stepwiseState.bridgeStatus = source.bridgeStatus;
  stepwiseState.bridgeError = source.bridgeError;
  contextState.scanBusy = source.scanBusy;
  contextState.scanStatus = source.scanStatus;
  runtimeState.settings = source.settings;
  shellState.hostTypography = source.hostTypography;
  syncTheme();
  window.dispatchEvent(new Event('palboo:appearance'));
  runtimeState.settingsLoaded = true;
  contextState.lastAssistantHash = source.answerHash;
  stepwiseState.promptContext = source.context;
  if (initial) applyReadingSelection(source.readingState, source.viewToken);
  emitSignal('render', undefined);
  if (initial) restoreReadingScroll(source.readingState, source.viewToken);
}

function panelDisconnected(message) {
  if (shellState.remoteSource?.association?.mode === 'locked') {
    shellState.remoteSource.association.available = false;
    shellState.remoteSource.sourceLabel = tr('已锁定：{{label}}{{status}}', {
      label: shellState.remoteSource.association.label,
      status: tr(' · 来源暂不可用'),
    });
    shellState.remoteFingerprint = '';
    emitSignal('render', undefined);
    return;
  }
  if (!shellState.remoteSource && stepwiseState.bridgeError === message) return;
  shellState.remoteSource = null;
  shellState.remoteFingerprint = '';
  stepwiseState.prompts = [];
  outlineState.outlineItems = [];
  stepwiseState.bridgeStatus = 'failed';
  stepwiseState.bridgeError = message;
  outlineState.outlineStatus = 'error';
  outlineState.outlineError = message;
  emitSignal('render', undefined);
}

function panelWindowControls({ includePin = true, includeToggle = true } = {}) {
  const unsupported = !IS_POPOUT && runtimeState.settings?.popoutSupported !== true;
  const label = IS_POPOUT
    ? tr('放回聊天')
    : unsupported
      ? tr('桌面浮窗仅支持 macOS 15 及以上的 Apple Silicon 设备')
      : shellState.detachPending
        ? tr('正在弹出…')
        : tr('移到独立窗口');
  const popIcon = iconSvg(IS_POPOUT ? 'return' : 'detach');
  const pinTitle = shellState.pinnedOnTop ? tr('取消窗口置顶') : tr('窗口置顶');
  const pin =
    IS_POPOUT && includePin
      ? `<button class="csw-icon csw-desktop-pin" type="button" data-action="pin" aria-pressed="${shellState.pinnedOnTop}" aria-label="${pinTitle}">${iconSvg('pin')}</button>`
      : '';
  if (!includeToggle) return pin;
  return `${pin}<button class="csw-icon" type="button" data-action="detach" aria-label="${label}" ${unsupported || shellState.detachPending ? 'disabled' : ''}>${popIcon}</button>`;
}

async function togglePanelWindow(options = {}) {
  if (IS_POPOUT && shellState.detachPending) {
    POPOUT.cancelDock?.();
    return;
  }
  if (shellState.detachPending || (!IS_POPOUT && runtimeState.settings?.popoutSupported !== true))
    return;
  shellState.detachPending = true;
  emitSignal('render', undefined);
  try {
    if (IS_POPOUT) await POPOUT.dock(options);
    else {
      const result = await bridgeCall('/panel/detach', { ui: panelPreferences() });
      if (result.error) throw new Error(result.error);
    }
  } catch (error) {
    if (IS_POPOUT) POPOUT.notice(error.message);
    else {
      stepwiseState.bridgeError = error.message;
      stepwiseState.bridgeStatus = 'failed';
    }
  } finally {
    shellState.detachPending = false;
    emitSignal('render', undefined);
  }
}

function bindPanelWindowControls() {
  shellState.panel
    .querySelector('[data-action="detach"]')
    ?.addEventListener('click', () => void togglePanelWindow());
  shellState.panel
    .querySelector('[data-action="pin"]')
    ?.addEventListener('click', async (event) => {
      const button = event.currentTarget;
      const pinned = !shellState.pinnedOnTop;
      button.disabled = true;
      try {
        await POPOUT.pin(pinned);
        shellState.pinnedOnTop = pinned;
        emitSignal('render', undefined);
      } catch (error) {
        POPOUT.notice(error.message);
      } finally {
        button.disabled = false;
      }
    });
  if (IS_POPOUT) POPOUT.save(panelPreferences());
}

export {
  togglePanelWindow,
  bindPanelWindowControls,
  exportPanelState,
  workbenchSource,
  panelCommand,
  panelDisconnected,
  panelReadingState,
  readingContentToken,
  panelWindowAnchor,
  blinkHandoff,
  panelWindowControls,
  receivePanelState,
  setDetached,
  syncPanelPreferences,
};
