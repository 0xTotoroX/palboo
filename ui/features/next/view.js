import { titles } from '../../shared/features';
import { tr, getLocale } from '../../shared/i18n.js';
/* [INPUT]: Suggestion projection, display preferences and guarded action callback.
 * [OUTPUT]: List/preview with native guarded copy-drag, leading turn arrows and hover/focus; quick prompts share suggestion single/double-click rules and guarded inline management.
 * [POS]: Content interaction only; generation and input validation stay in Codex/backend services.
 * [PROTOCOL]: Keep features/next/AGENTS.md in sync. */
import { createQuickPrompts } from './quick-prompts.js';
import { bindNextDrag } from './drag.js';
import { createPromptFeedback } from './feedback.js';
import { escapeAttr, escapeHtml, normalizeText, clamp } from '../../shared/text.js';
import {
  FRIENDLY_BRIDGE_ERRORS,
  PROMPT_CLICK_DELAY_MS,
  PROMPT_PREVIEW_SWITCH_MS,
} from '../../shared/constants.js';
import { iconSvg } from '../../shared/icons/index.js';
export function createNextView({
  read,
  reading,
  command,
  dragSnapshot = read,
  saveQuickPrompts,
  includeQuickPrompts = true,
  changed = () => {},
}) {
  let dragCleanups = [];
  const feedback = createPromptFeedback();
  let lastSuggestions;
  let container,
    previewTimer = 0,
    clickTimer = 0;
  function bridgeErrorTitle(snapshot) {
    if (snapshot.scanStatus === 'manual-refresh-no-assistant') return tr('暂无回答，请先开始聊天');
    const text = normalizeText(snapshot.bridgeError);
    const match = FRIENDLY_BRIDGE_ERRORS.find((item) => item.pattern.test(text));
    if (snapshot.scanStatus === 'manual-refresh-busy' || match?.title === '等待回答完成后重试')
      return '';
    if (match?.title === '暂无回答，请先开始聊天') return tr(match.title);
    if (match?.title === '模型访问失败，请检查配置')
      return tr('模型访问失败，请在设置中检查模型配置。');
    return tr('生成失败，请稍后点「生成建议」重试。');
  }

  function nextProgressTitle(snapshot) {
    if (snapshot.bridgeStatus === 'pending') return tr('正在生成建议');
    if (
      snapshot.scanStatus === 'answer-incomplete' ||
      (snapshot.scanStatus === 'not-ready' && snapshot.scanBusy)
    )
      return tr('回答完成后生成建议');
    if ((snapshot.settings?.generationMode || 'manual') === 'manual') return '';
    if (['assistant-changed', 'assistant-settling'].includes(snapshot.scanStatus))
      return tr('正在整理回答');
    return '';
  }

  function suggestionReadout(snapshot) {
    const context = snapshot.context || snapshot.activeContext;
    const answerHash = snapshot.answerHash || snapshot.lastAssistantHash;
    const identity =
      context?.assistantMessageId && (context.sessionId || context.paneKey) && answerHash
        ? JSON.stringify([
            snapshot.instanceId,
            context.runtimeGeneration,
            context.generation,
            context.sessionId,
            context.paneKey,
            context.assistantMessageId,
            answerHash,
            snapshot.settings?.generationRevision,
          ])
        : null;
    if (lastSuggestions?.identity !== identity || snapshot.settings?.enabled === false)
      lastSuggestions = undefined;
    const failed = snapshot.bridgeStatus === 'failed' || !!snapshot.bridgeError;
    const progress = snapshot.association?.available === false ? '' : nextProgressTitle(snapshot);
    if (
      identity &&
      snapshot.settings?.enabled !== false &&
      snapshot.bridgeStatus === 'ok' &&
      !failed
    )
      lastSuggestions = snapshot.prompts.length ? { identity, items: snapshot.prompts } : undefined;
    const items = snapshot.prompts.length
      ? snapshot.prompts
      : failed || snapshot.bridgeStatus === 'pending'
        ? lastSuggestions?.items || []
        : [];
    const unavailable = snapshot.association?.available === false;
    const notice = unavailable
      ? tr('关联聊天暂不可用，请回到关联聊天。')
      : !progress && failed
        ? bridgeErrorTitle(snapshot)
        : '';
    return { items, progress, notice, readonly: unavailable || failed || !!progress };
  }

  const quickPrompts = createQuickPrompts({
    read,
    reading,
    save: saveQuickPrompts,
    beforeEdit: clearClickTimers,
    rendered: (root) => {
      attachPromptEvents(root);
      changed();
    },
  });
  function nextHtml() {
    return `<div class="csw-next-content">${includeQuickPrompts && read().settings?.quickPromptsEnabled !== false ? quickPrompts.html() : ''}${nextSuggestionsHtml()}</div>`;
  }

  function nextSuggestionsHtml() {
    const snapshot = read();
    const { items, progress, notice, readonly } = suggestionReadout(snapshot);
    if (progress && !items.length) {
      return `<div class="csw-progress" role="status" aria-label="${escapeAttr(progress)}">
        <span class="csw-progress-ring" aria-hidden="true"></span>
      </div>`;
    }
    if (!items.length) {
      const empty = notice ? '' : nextEmptyTitle(snapshot);
      if (!empty) return '';
      return `<div class="csw-empty" role="status">
        <div class="csw-empty-title">${escapeHtml(empty)}</div>
      </div>`;
    }
    const previewIndex = clamp(Number(reading.selected) || 0, 0, items.length - 1);
    const previewItem = items[previewIndex];
    reading.selected = previewIndex;
    return `<div class="csw-next-layout"${progress ? ' aria-busy="true"' : ''}>
      <div class="csw-list" data-label-only="${snapshot.display?.labelOnly ?? true}" aria-label="${titles.next}">${items
        .map(
          (item, index) => `
        <button class="csw-row" type="button" data-index="${index}" data-preview-active="${index === previewIndex}" aria-current="${index === previewIndex ? 'true' : 'false'}"${readonly ? ' aria-disabled="true"' : ''}>
          <span class="csw-row-arrow" aria-hidden="true">${iconSvg('return')}</span>
          <span class="csw-row-copy">
            <span class="csw-row-label">${escapeHtml(item.label || item.prompt)}</span>
            ${(read().display?.labelOnly ?? true) ? '' : `<span class="csw-row-prompt">${escapeHtml(item.summary || item.prompt)}</span>`}
          </span>
        </button>
      `,
        )
        .join('')}</div>
      <section class="csw-prompt-preview" data-preview-index="${previewIndex}" aria-label="${tr('建议完整内容')}">
        <div class="csw-prompt-preview-scroll" tabindex="0">
          <div class="csw-prompt-preview-content">
            <span class="csw-prompt-preview-body">${escapeHtml(previewItem.prompt)}</span>
          </div>
        </div>
      </section>
    </div>`;
  }

  function nextEmptyTitle(snapshot) {
    if (snapshot.bridgeStatus === 'ok') return tr('暂无建议');
    if (
      (snapshot.settings?.generationMode || 'manual') === 'manual' &&
      snapshot.bridgeStatus === 'manual-ready' &&
      snapshot.scanStatus === 'ready' &&
      !snapshot.scanBusy
    )
      return tr('点「生成建议」获取下一步。');
    return '';
  }

  function syncNextFeedback() {
    const snapshot = read();
    const context = snapshot.context || snapshot.activeContext;
    const { notice } = suggestionReadout(snapshot);
    feedback.sync(
      container,
      notice,
      JSON.stringify([
        snapshot.viewToken,
        context?.sessionId || context?.paneKey,
        context?.assistantMessageId,
        snapshot.bridgeError,
        notice,
      ]),
    );
  }

  function attachNextEvents(root) {
    container = root;
    syncNextFeedback();
    quickPrompts.bind(root);
    attachPromptEvents(root);
  }

  function attachPromptEvents(root) {
    root.querySelectorAll('[data-quick-prompt], .csw-row').forEach((button) => {
      const quick = button.hasAttribute('data-quick-prompt');
      const select = (detail) => {
        const submit = promptClickSubmits(detail);
        if (quick) {
          const index = Number(button.dataset.quickPrompt);
          const item = quickPrompts.state().items[index];
          if (
            item?.prompt &&
            JSON.stringify(item) === JSON.stringify(read().settings?.quickPrompts?.[index])
          )
            command('quick-fill', { index, submit });
        } else {
          showPromptPreview(button, true);
          selectPrompt(button, submit);
        }
      };
      if (!quick) {
        if (!button.hasAttribute('aria-disabled'))
          dragCleanups.push(bindNextDrag(button, dragSnapshot, clearClickTimers));
        button.addEventListener('pointerenter', () => schedulePromptPreview(button));
        button.addEventListener('pointerleave', cancelScheduledPromptPreview);
        button.addEventListener('focus', () => showPromptPreview(button, true));
      }
      button.addEventListener('click', (event) => {
        if (event.detail >= 2) {
          event.preventDefault();
          if (clickTimer) window.clearTimeout(clickTimer);
          clickTimer = 0;
          select(event.detail);
          return;
        }

        if (clickTimer) window.clearTimeout(clickTimer);
        const generation = read().promptToken;
        clickTimer = window.setTimeout(() => {
          clickTimer = 0;
          if (generation !== read().promptToken || !button.isConnected) return;
          select(1);
        }, PROMPT_CLICK_DELAY_MS);
      });
      button.addEventListener('dblclick', (event) => event.preventDefault());
    });
  }

  function clearPromptInteractionTimers() {
    feedback.clear();
    quickPrompts.clear();
    for (const cleanup of dragCleanups) cleanup();
    dragCleanups = [];
    clearClickTimers();
  }

  function clearClickTimers() {
    if (previewTimer) window.clearTimeout(previewTimer);
    if (clickTimer) window.clearTimeout(clickTimer);
    previewTimer = 0;
    clickTimer = 0;
  }

  function schedulePromptPreview(button) {
    if (previewTimer) window.clearTimeout(previewTimer);
    previewTimer = 0;
    showPromptPreview(button);
  }

  function cancelScheduledPromptPreview() {
    if (previewTimer) window.clearTimeout(previewTimer);
    previewTimer = 0;
  }

  function showPromptPreview(button, immediate = false) {
    const index = Number(button.dataset.index);
    const item = suggestionReadout(read()).items[index];
    const preview = container?.querySelector('.csw-prompt-preview');
    if (!item?.prompt || !preview) return;

    if (Number(preview.dataset.previewIndex) === index) {
      container.querySelectorAll('.csw-row').forEach((row) => {
        const active = row === button;
        row.dataset.previewActive = String(active);
        row.setAttribute('aria-current', active ? 'true' : 'false');
      });
      preview.removeAttribute('data-switching');
      return;
    }

    const applyPreview = () => {
      if (!button.isConnected || !preview.isConnected) return;
      container.querySelectorAll('.csw-row').forEach((row) => {
        const active = row === button;
        row.dataset.previewActive = String(active);
        row.setAttribute('aria-current', active ? 'true' : 'false');
      });
      const body = preview.querySelector('.csw-prompt-preview-body');
      const scroll = preview.querySelector('.csw-prompt-preview-scroll');
      if (body) body.textContent = item.prompt;
      if (scroll) scroll.scrollTop = 0;
      preview.dataset.previewIndex = String(index);
      reading.selected = index;
      reading.previewTop = 0;
      changed();
      window.requestAnimationFrame(() => {
        preview.removeAttribute('data-switching');
        if (preview.isConnected) changed();
      });
    };

    if (immediate) {
      if (previewTimer) window.clearTimeout(previewTimer);
      previewTimer = 0;
      preview.removeAttribute('data-switching');
      applyPreview();
      return;
    }
    const generation = read().promptToken;
    previewTimer = window.setTimeout(() => {
      previewTimer = 0;
      if (generation !== read().promptToken || !button.matches(':hover, :focus, :focus-within'))
        return;
      preview.dataset.switching = 'true';
      applyPreview();
    }, PROMPT_PREVIEW_SWITCH_MS);
  }

  function selectPrompt(button, submit) {
    const snapshot = read();
    const item = snapshot.prompts[Number(button.dataset.index)];
    if (
      button.hasAttribute('aria-disabled') ||
      suggestionReadout(snapshot).readonly ||
      !item?.prompt
    )
      return;
    command('fill', { index: Number(button.dataset.index), submit });
  }

  function promptClickSubmits(clickDetail, value = read().display?.promptClickMode || 'fill') {
    const mode = value;
    if (mode === 'direct') return true;
    if (mode === 'fill') return false;
    return clickDetail >= 2;
  }

  function contentKey() {
    const snapshot = read();
    return JSON.stringify([
      getLocale(),
      snapshot.prompts,
      snapshot.promptToken,
      snapshot.display,
      snapshot.settings?.quickPrompts,
      snapshot.settings?.generationMode,
      snapshot.bridgeStatus,
      snapshot.bridgeError,
      snapshot.scanStatus,
      snapshot.scanBusy,
      snapshot.association?.available,
    ]);
  }
  return {
    html: nextHtml,
    key: contentKey,
    bind: attachNextEvents,
    clear: clearPromptInteractionTimers,
    setDisabled: (disabled) => {
      if (container) syncNextFeedback();
      quickPrompts.setDisabled(disabled);
      container?.querySelectorAll('.csw-row[aria-disabled="true"]').forEach((row) => {
        row.disabled = false;
      });
    },
  };
}
