import { tr } from '../shared/i18n.js';
/*
 * [INPUT]: 已核对完成的本地或页面问答、事件取消与模型阶段复核、独立生成版本、模型桥接与宿主写入接口。
 * [OUTPUT]: 独立常用语填入、建议生成、按聊天/回答/完整用户问题保留的有限内存缓存；建议填入从空编辑器首行开始，有草稿时只补齐必要换行并追加且不发送；来源失联时禁止生成和填入；空聊天快捷词使用唯一官方编辑器临时身份，编辑器位于正文内时复核该正文的归属。
 * [POS]: 下一步与常用语的 Codex 业务协调；不依赖大纲，通过通知请求外壳反馈。
 * [PROTOCOL]: 变更时更新此头部，然后检查 AGENTS.md。
 */

import {
  EDITABLE_SUBMIT_DELAY_MS,
  INSTANCE_ID,
  IS_POPOUT,
  MAX_PROMPT_SUMMARY_LENGTH,
} from '../shared/constants.js';
import {
  assistantMessageId,
  chatBusy,
  composerCandidates,
  bindingSourceReady,
  availableTranscriptRoot,
  contextMatches,
  contextSnapshot,
  findWorkAssistantMessage,
  workAnswerComplete,
  prepareWorkExchange,
  findPreviousUserText,
  mainComposerCandidate,
  setScanStatus,
} from './context.js';
import {
  bridgeCall,
  clamp,
  configuredMaxPromptItems,
  contextState,
  hashText,
  isCurrentRuntime,
  normalizeGenerationMode,
  normalizeText,
  runtimeState,
  shellState,
  stepwiseEnabled,
  quickPromptsEnabled,
  stepwiseGenerationMode,
  stepwiseInputText,
  stepwiseState,
} from './runtime/state.js';
import {
  composerDraftText,
  composerHasInlineContent,
  composerRootForContext,
  rawComposerText,
  scheduleComposerSubmit,
  setEditableText,
  setNativeValue,
  submitComposerWhenReady,
} from './composer.js';
import { localWork } from './local-work.js';
import { emitSignal } from './runtime/signals.js';
import { pushDiagnostic, rectSummary } from './runtime/diagnostics.js';
import { remotePanelAction } from '../surfaces/desktop/legacy/transport.js';

function uniquePrompts(items) {
  const seen = new Set();
  const result = [];
  const maxItems = configuredMaxPromptItems();
  for (const item of Array.isArray(items) ? items : []) {
    const prompt = normalizeText(typeof item === 'string' ? item : item.prompt);
    const dedupeKey = prompt.replace(/\s+/g, ' ');
    if (!prompt || seen.has(dedupeKey)) continue;
    seen.add(dedupeKey);
    result.push({
      label: leadingPromptText(
        typeof item === 'string' ? labelForPrompt(prompt) : item.label || labelForPrompt(prompt),
        36,
      ),
      summary: leadingPromptText(
        typeof item === 'string'
          ? summaryForPrompt(prompt)
          : item.summary || summaryForPrompt(prompt),
        MAX_PROMPT_SUMMARY_LENGTH,
      ),
      prompt,
    });
    if (result.length >= maxItems) break;
  }
  return result;
}

function normalizePromptState(items = stepwiseState.prompts) {
  const normalized = uniquePrompts(items);
  stepwiseState.prompts = normalized;
  shellState.promptPreviewIndex = normalized.length
    ? clamp(Number(shellState.promptPreviewIndex) || 0, 0, normalized.length - 1)
    : 0;
  return normalized;
}

function leadingPromptText(value, limit) {
  const characters = Array.from(normalizeText(value).replace(/\s+/g, ' '));
  if (characters.length <= limit) return characters.join('');
  return `${characters
    .slice(0, Math.max(0, limit - 1))
    .join('')
    .trimEnd()}…`;
}

function summaryForPrompt(prompt) {
  return leadingPromptText(prompt, MAX_PROMPT_SUMMARY_LENGTH);
}

function labelForPrompt(prompt) {
  const text = normalizeText(prompt);
  /** @type {[RegExp, string][]} */
  const rules = [
    [/diff|风险分级|改动.*总结/i, '查看 diff'],
    [/commit|提交/i, '整理 commit'],
    [/截图验证|遮挡|浮球|面板/i, '验证界面'],
    [/设置|配置|Bridge|API/i, '检查配置'],
    [/用户脚本|reload|生效/i, '检查脚本'],
    [/只读验证|确认.*生效|验证步骤/i, '验证生效'],
    [/错误|失败|最小复现|排查/i, '继续排查'],
    [/P0|P1|P2|执行顺序/i, '分级排序'],
    [/维护成本|长期稳定性|审查/i, '重新审查'],
    [/文件路径|当前状态|继续追踪/i, '列出路径'],
    [/下一步|改哪些文件/i, '继续下一步'],
    [/遗漏的风险|回滚方式/i, '风险回滚'],
  ];

  for (const [pattern, label] of rules) {
    if (pattern.test(text)) return tr(label);
  }

  return (
    text
      .replace(/^(帮我|请|把|给我|继续|检查|执行一次|基于刚才的)/, '')
      .replace(/[，。,.].*$/, '')
      .trim()
      .slice(0, 10) || tr('继续')
  );
}

function payloadItems(payload) {
  return Array.isArray(payload?.items) ? payload.items : [];
}

function payloadPrompts(payload) {
  return uniquePrompts(
    payloadItems(payload).filter((item) => item && typeof item.prompt === 'string'),
  );
}

function bridgeRequestKey(userText, assistantText, answerHash = contextState.lastAssistantHash) {
  return hashText(
    `${contextState.activeContext.sessionId || contextState.activeContext.paneKey}\n${contextState.activeContext.assistantMessageId}\n${answerHash}\n${userText}\n\n--- assistant ---\n\n${assistantText}`,
  );
}

// 保留最近 32 次结果，切换聊天可复用；不把建议或聊天正文写入持久存储。
function cacheBridgeResult(key, result) {
  stepwiseState.bridgeCache.delete(key);
  stepwiseState.bridgeCache.set(key, result);
  while (stepwiseState.bridgeCache.size > 32)
    stepwiseState.bridgeCache.delete(stepwiseState.bridgeCache.keys().next().value);
}

// 后台等待本次请求的失效事件；模型阶段与交付另行读取当前问答。
let activeRequest;
export function cancelStepwiseRequest() {
  const request = activeRequest;
  activeRequest = null;
  request?.finish();
}

export function waitForStepwiseCancellation(id) {
  return activeRequest?.id === id ? activeRequest.cancelled : true;
}

export function verifyStepwiseRequest(context, hash, id) {
  return (
    activeRequest?.id === id &&
    activeRequest.hash === hash &&
    contextMatches(context, { answer: false }) &&
    activeRequest.verify()
  );
}

function requestBridgeStepwise(
  key,
  userText,
  assistantText,
  requestMode = stepwiseGenerationMode(),
  options = {},
) {
  if (
    !stepwiseEnabled() ||
    chatBusy() ||
    !key ||
    stepwiseState.bridgePendingHash === key ||
    stepwiseState.bridgeCache.has(key)
  )
    return;

  const normalizedMode = normalizeGenerationMode(requestMode);
  if (normalizedMode === 'manual' && options.userInitiated !== true) return;
  const requestContext = contextSnapshot();
  const requestEpoch = stepwiseState.stepwiseEpoch;
  const requestId = ++stepwiseState.bridgeRequestSequence;
  const requestAssistantMessageId = requestContext.assistantMessageId;
  const requestOwned = () =>
    stepwiseState.bridgePendingHash === key &&
    stepwiseState.bridgePendingRequestId === requestId &&
    stepwiseState.bridgePendingMode === normalizedMode;
  const requestCurrent = () =>
    activeRequest?.id === requestId &&
    stepwiseEnabled() &&
    stepwiseGenerationMode() === normalizedMode &&
    requestEpoch === stepwiseState.stepwiseEpoch &&
    contextMatches(requestContext, { answer: false }) &&
    contextState.activeContext.assistantMessageId === requestAssistantMessageId &&
    stepwiseState.bridgeActiveKey === key &&
    !chatBusy();
  cancelStepwiseRequest();
  const local = options.local === true;
  const pending = {
    id: requestId,
    hash: contextState.lastAssistantHash,
    finish: null,
    cancelled: null,
    async verify() {
      if (!requestOwned() || !requestCurrent()) return false;
      if (local && !(await prepareWorkExchange(true))) return false;
      if (!requestOwned() || !requestCurrent()) return false;
      const message = findWorkAssistantMessage();
      if (
        !workAnswerComplete(message) ||
        Boolean(message.markdown) !== local ||
        assistantMessageId(message) !== requestAssistantMessageId
      )
        return false;
      // 页面回退必须重新读到实际挂载的回答；本地完整记录不要求挂载。
      return (
        (local || message.node?.isConnected === true) &&
        (message.markdown ?? stepwiseInputText(message.text)) === assistantText &&
        (local ? message.userText : findPreviousUserText(message)) === userText
      );
    },
  };
  pending.cancelled = new Promise((resolve) => {
    pending.finish = () => resolve(true);
  });
  activeRequest = pending;
  stepwiseState.bridgePendingHash = key;
  stepwiseState.bridgePendingRequestId = requestId;
  stepwiseState.bridgePendingMode = normalizedMode;
  stepwiseState.bridgeStatus = 'pending';
  stepwiseState.bridgeError = '';
  stepwiseState.promptContext = requestContext;
  pushDiagnostic('request:started', {
    id: requestId,
    epoch: requestEpoch,
    runtime: runtimeState.runtimeGeneration,
    trigger: options.userInitiated === true ? 'user' : 'automatic',
  });
  emitSignal('render', undefined);

  bridgeCall('/stepwise/generate', {
    request: {
      lastUserMessage: userText,
      lastAssistantMessage: assistantText,
      threadTitle: document.title || '',
      pageUrl: location.href,
      sessionId: requestContext.sessionId,
      answerId: requestAssistantMessageId,
      requestId,
      context: requestContext,
      instanceId: INSTANCE_ID,
      answerHash: contextState.lastAssistantHash,
      generationRevision: runtimeState.settings?.generationRevision,
      generationMode: normalizedMode,
      userInitiated: options.userInitiated === true,
    },
  })
    .then(async (payload) => {
      if (!requestOwned() || !requestCurrent()) return;
      if (!payload?.error && !payload?.disabled && !(await pending.verify())) return;
      if (!requestOwned() || !requestCurrent()) return;
      const prompts = payload?.disabled || payload?.error ? [] : payloadPrompts(payload);
      const bridgeStatus = payload?.disabled ? 'disabled' : payload?.error ? 'failed' : 'ok';
      cacheBridgeResult(key, {
        status: bridgeStatus,
        disabled: Boolean(payload?.disabled),
        error: normalizeText(payload?.error || ''),
        prompts,
      });
      stepwiseState.bridgeStatus = bridgeStatus;
      stepwiseState.bridgeError = normalizeText(payload?.error || '');
      stepwiseState.promptContext = requestContext;
      if (bridgeStatus === 'ok') emitSignal('complete', prompts.length);
    })
    .catch((error) => {
      if (!requestOwned() || !requestCurrent()) return;
      cacheBridgeResult(key, {
        status: 'failed',
        disabled: true,
        error: error.message,
        prompts: [],
      });
      stepwiseState.bridgeStatus = 'failed';
      stepwiseState.bridgeError = error.message;
    })
    .finally(() => {
      pending.finish();
      if (activeRequest === pending) activeRequest = null;
      if (!requestOwned()) return;
      stepwiseState.bridgePendingHash = '';
      stepwiseState.bridgePendingRequestId = 0;
      stepwiseState.bridgePendingMode = stepwiseGenerationMode();
      if (stepwiseState.bridgeStatus === 'pending') {
        stepwiseState.bridgeStatus = 'idle';
        stepwiseState.bridgeError = '';
        stepwiseState.promptContext = null;
      }
      emitSignal('scan', 0);
    });
}

async function forceRefreshStepwise() {
  if (!bindingSourceReady() || !stepwiseEnabled()) return false;
  if (IS_POPOUT) {
    void remotePanelAction('generate');
    return;
  }
  if (!isCurrentRuntime() || !stepwiseEnabled()) return;
  if (stepwiseState.bridgeStatus === 'pending') {
    setScanStatus('manual-refresh-pending', {});
    return;
  }
  if (chatBusy()) {
    withholdStepwiseSuggestions();
    setScanStatus('answer-incomplete', { busy: true });
    emitSignal('render', undefined);
    return;
  }

  const snapshot = contextSnapshot();
  const epoch = stepwiseState.stepwiseEpoch;
  const reading = prepareWorkExchange(true);
  if (reading) {
    if (!(await reading)) return;
    if (
      epoch !== stepwiseState.stepwiseEpoch ||
      !contextMatches(snapshot, { answer: false }) ||
      !stepwiseEnabled() ||
      chatBusy() ||
      stepwiseState.bridgeStatus === 'pending'
    )
      return;
  }
  const message = findWorkAssistantMessage();
  const { paneRoot, sessionId } = contextState.activeContext;
  const busy = localWork.peek(paneRoot, sessionId)?.busy === true;
  if (busy || (message && !workAnswerComplete(message))) {
    withholdStepwiseSuggestions();
    setScanStatus('answer-incomplete', { busy });
    emitSignal('render', undefined);
    return;
  }
  if (!message) {
    stepwiseState.bridgeError = tr('未找到可用于生成的回答');
    stepwiseState.prompts = [];
    stepwiseState.promptContext = null;
    shellState.promptPreviewIndex = 0;
    setScanStatus('manual-refresh-no-assistant', {});
    emitSignal('render', undefined);
    return;
  }

  const nextAssistantMessageId = assistantMessageId(message);
  if (contextState.activeContext.assistantMessageId !== nextAssistantMessageId) {
    contextState.activeContext.assistantMessageId = nextAssistantMessageId;
  }

  const assistantText = message.markdown ?? stepwiseInputText(message.text);
  const answerHash = hashText(assistantText);
  const userText = message.markdown ? message.userText : findPreviousUserText(message);
  const bridgeKey = bridgeRequestKey(userText, assistantText, answerHash);
  const generationMode = stepwiseGenerationMode();
  stepwiseState.bridgeActiveKey = bridgeKey;
  stepwiseState.stepwiseEpoch += 1;
  stepwiseState.bridgePendingHash = '';
  stepwiseState.bridgePendingRequestId = 0;
  stepwiseState.bridgePendingMode = generationMode;
  if (bridgeKey) stepwiseState.bridgeCache.delete(bridgeKey);

  contextState.lastAssistantHash = answerHash;
  contextState.lastAssistantAt = 0;
  stepwiseState.currentHash = `${contextState.lastAssistantHash}:manual-refresh`;
  stepwiseState.prompts = [];
  stepwiseState.promptContext = contextSnapshot();
  shellState.promptPreviewIndex = 0;
  stepwiseState.bridgeError = '';
  setScanStatus('manual-refresh', {
    hash: contextState.lastAssistantHash,
    textLength: assistantText.length,
  });
  requestBridgeStepwise(bridgeKey, userText, assistantText, generationMode, {
    userInitiated: true,
    local: Boolean(message.markdown),
  });
  emitSignal('render', undefined);
}

function clearPromptsForNewAssistant(hash, { render = true } = {}) {
  cancelStepwiseRequest();
  stepwiseState.stepwiseEpoch += 1;
  stepwiseState.bridgeActiveKey = '';
  stepwiseState.bridgePendingHash = '';
  stepwiseState.bridgePendingRequestId = 0;
  stepwiseState.bridgePendingMode = stepwiseGenerationMode();
  stepwiseState.bridgeStatus =
    stepwiseState.bridgePendingMode === 'manual' ? 'manual-ready' : 'idle';
  stepwiseState.currentHash = `${hash}:pending`;
  stepwiseState.prompts = [];
  stepwiseState.promptContext = contextSnapshot();
  shellState.promptPreviewIndex = 0;
  stepwiseState.bridgeError = '';
  if (render) emitSignal('render', undefined);
}

export function withholdStepwiseSuggestions() {
  if (
    !stepwiseState.bridgeActiveKey &&
    !stepwiseState.bridgePendingHash &&
    !stepwiseState.prompts.length
  )
    return false;
  clearPromptsForNewAssistant(contextState.lastAssistantHash, { render: false });
  return true;
}

export function quickInputTarget() {
  if (IS_POPOUT || contextState.chatBinding.mode === 'locked') return null;
  const target = window.__palbooModelControl?.inputTarget({ includeTrigger: false });
  if (!target?.token || target.scope.querySelector('.thread-scroll-container')) return null;
  // querySelector excludes the scope itself. A nested Work composer shares the transcript
  // as its scope and must also pass the live ownership check before accepting a quick prompt.
  if (
    target.root?.matches('.thread-scroll-container') &&
    !availableTranscriptRoot(target.root, target.id, false)
  )
    return null;
  return target;
}

function fillComposer(prompt, submit = false, options = {}) {
  const enabled = () => (options.quick ? quickPromptsEnabled() : stepwiseEnabled());
  if (!bindingSourceReady() || !enabled()) return false;
  if (IS_POPOUT) {
    void remotePanelAction(options.quick ? 'quick-fill' : 'fill', {
      index: options.quick
        ? runtimeState.settings.quickPrompts.findIndex((item) => item.prompt === prompt)
        : stepwiseState.prompts.findIndex((item) => item.prompt === prompt),
      submit,
    });
    return true;
  }
  const quickTarget = options.quick ? quickInputTarget() : null;
  const matches = () =>
    quickTarget
      ? quickInputTarget()?.token === quickTarget.token
      : contextMatches(context, { answer: !options.quick });
  const context = options.quick
    ? contextState.activeContext
    : stepwiseState.promptContext || contextState.activeContext;
  const epoch = stepwiseState.stepwiseEpoch;
  const generation = runtimeState.runtimeGeneration;
  const quickVersion = JSON.stringify(runtimeState.settings.quickPrompts);
  const intent = {
    context,
    resolveTarget: options.quick
      ? () => (matches() ? quickTarget?.composer || target : null)
      : undefined,
    isCurrent: () =>
      isCurrentRuntime(generation) &&
      enabled() &&
      (options.quick || stepwiseState.stepwiseEpoch === epoch) &&
      (!options.quick || JSON.stringify(runtimeState.settings.quickPrompts) === quickVersion) &&
      matches(),
  };
  const targetRoot = quickTarget?.scope || composerRootForContext(context);
  const candidates = targetRoot ? composerCandidates(targetRoot) : [];
  const target =
    quickTarget?.composer || (targetRoot ? mainComposerCandidate(candidates, targetRoot) : null);
  pushDiagnostic('fill:start', {
    submit,
    candidateCount: candidates.length,
    paneKey: context?.paneKey || '',
    sessionId: context?.sessionId || '',
    targetTag: target?.tagName || '',
    targetRole: target?.getAttribute?.('role') || '',
    targetClass: String(target?.className || '').slice(0, 120),
    targetRect: rectSummary(target),
    chatRootRect: rectSummary(targetRoot),
    promptLength: normalizeText(prompt).length,
  });
  if (!target) {
    pushDiagnostic('fill:no-main-composer', { candidateCount: candidates.length });
    if (options.remote) return { ok: false, message: tr('找不到关联的 Codex 输入框。') };
    window.prompt('Copy Stepwise prompt', prompt);
    return false;
  }

  if (!matches()) return false;
  const textControl = target instanceof HTMLTextAreaElement || target instanceof HTMLInputElement;
  const hasInlineContent = !textControl && composerHasInlineContent(target);
  // 建议只填入时忽略编辑器占位。保留常用语、发送校验及内联附件的草稿边界。
  const keepBlankDraft = options.quick || submit || hasInlineContent;
  const existing = keepBlankDraft ? rawComposerText(target) : composerDraftText(target);
  let append = hasInlineContent;
  if (existing.length) {
    // 草稿无论是否与建议相同都不发送；相同内容不重复追加。
    if (normalizeText(existing) === normalizeText(prompt)) return true;
    if (!matches()) return false;
    // 只补齐一处换行；保留用户已有的末尾换行，不人为插入空段。
    prompt = `${/[\r\n]$/.test(existing) ? '' : '\n'}${prompt}`;
    append = true;
  }
  if (append) submit = false;
  target.focus();
  if (textControl) {
    setNativeValue(target, append ? existing + prompt : prompt);
    target.dispatchEvent(
      new InputEvent('input', { bubbles: true, inputType: 'insertText', data: prompt }),
    );
    target.dispatchEvent(new Event('change', { bubbles: true }));
    pushDiagnostic('fill:text-control', { valueLength: normalizeText(target.value).length });
    if (submit) submitComposerWhenReady(target, intent, prompt);
    return true;
  }

  if (target.isContentEditable || target.getAttribute('role') === 'textbox') {
    setEditableText(target, prompt, append);
    target.dispatchEvent(
      new InputEvent('input', { bubbles: true, inputType: 'insertText', data: prompt }),
    );
    pushDiagnostic('fill:editable', { valueLength: normalizeText(target.textContent).length });
    if (submit) scheduleComposerSubmit(target, intent, prompt, EDITABLE_SUBMIT_DELAY_MS);
    return true;
  }

  window.prompt('Copy Stepwise prompt', prompt);
  return false;
}

function resetStepwiseFeature(status = 'idle', { preserveCache = false } = {}) {
  cancelStepwiseRequest();
  stepwiseState.stepwiseEpoch += 1;
  emitSignal('preview', undefined);
  shellState.promptPreviewIndex = 0;
  stepwiseState.bridgeActiveKey = '';
  stepwiseState.bridgePendingHash = '';
  stepwiseState.bridgePendingRequestId = 0;
  stepwiseState.bridgePendingMode = stepwiseGenerationMode();
  stepwiseState.bridgeStatus = status;
  stepwiseState.bridgeError = '';
  if (!preserveCache) stepwiseState.bridgeCache.clear();
  stepwiseState.prompts = [];
  stepwiseState.promptContext = null;
  stepwiseState.currentHash = '';
}

export {
  bridgeRequestKey,
  clearPromptsForNewAssistant,
  fillComposer,
  forceRefreshStepwise,
  labelForPrompt,
  normalizePromptState,
  requestBridgeStepwise,
  resetStepwiseFeature,
  summaryForPrompt,
};
