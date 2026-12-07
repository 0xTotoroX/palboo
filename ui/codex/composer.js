/*
 * [INPUT]: 宿主输入框、已校验上下文与显式写入意图。
 * [OUTPUT]: 输入框定位、跳过宿主装饰的草稿读取与写入、内联内容识别、在原草稿未被接管时重试发送。
 * [POS]: 宿主写入边界，不生成建议或调用大纲。
 * [PROTOCOL]: 变更时更新此头部，然后检查 AGENTS.md。
 */

import { SUBMIT_RETRY_DELAY_MS, SUBMIT_RETRY_LIMIT } from '../shared/constants.js';
import {
  buttonLabel,
  chatRoot,
  composerBusy,
  composerCandidates,
  contextMatches,
  disabledButton,
  iconPathData,
  mainComposerCandidate,
  nearbySubmitButton,
  rootForContext,
} from './context.js';
import { normalizeText } from './runtime/state.js';
import { pushDiagnostic, rectSummary } from './runtime/diagnostics.js';

// The host renders an inert prompt hint and a separator inside an otherwise empty paragraph.
const COMPOSER_DECORATION_SELECTOR =
  '.ProseMirror-widget[data-cumberbatch][inert][aria-hidden="true"],img.ProseMirror-separator';

function composerHasInlineContent(target) {
  const candidates = target.querySelectorAll(
    '[contenteditable="false"],[data-attachment],[data-file-id],img',
  );
  return Array.from(candidates).some((node) => !node.closest(COMPOSER_DECORATION_SELECTOR));
}

function composerRootForContext(snapshot) {
  if (snapshot?.paneKey) return rootForContext(snapshot.paneKey, snapshot.sessionId);
  return chatRoot();
}

function composerTargetForContext(snapshot) {
  const root = composerRootForContext(snapshot);
  if (!root) return null;
  return mainComposerCandidate(composerCandidates(root), root);
}

function setNativeValue(element, value) {
  const prototype = Object.getPrototypeOf(element);
  const descriptor = Object.getOwnPropertyDescriptor(prototype, 'value');
  if (descriptor && typeof descriptor.set === 'function') descriptor.set.call(element, value);
  else element.value = value;
}

function composerText(target) {
  if (target instanceof HTMLTextAreaElement || target instanceof HTMLInputElement)
    return normalizeText(target.value);
  return normalizeText(target?.innerText || target?.textContent || '');
}

function pressEnter(target) {
  target.focus();
  const base = {
    key: 'Enter',
    code: 'Enter',
    keyCode: 13,
    which: 13,
    bubbles: true,
    cancelable: true,
    composed: true,
  };
  const down = target.dispatchEvent(new KeyboardEvent('keydown', base));
  target.dispatchEvent(new KeyboardEvent('keypress', base));
  target.dispatchEvent(new KeyboardEvent('keyup', base));
  pushDiagnostic('submit:enter-fallback', { defaultAllowed: down });
  return true;
}

function submitComposer(target, allowFallback = false) {
  if (!(target instanceof HTMLElement)) return false;
  if (composerBusy(target)) {
    pushDiagnostic('submit:blocked-local-stop', { attemptFallback: allowFallback });
    return false;
  }

  const button = nearbySubmitButton(target);
  if (button) {
    pushDiagnostic('submit:button-click', {
      label: buttonLabel(button),
      disabled: disabledButton(button),
      rect: rectSummary(button),
      className: String(button.className || '').slice(0, 160),
      composerTextLength: composerText(target).length,
      iconPath: iconPathData(button).slice(0, 160),
    });
    button.click();
    return true;
  }

  const pendingButton = nearbySubmitButton(target, { includeDisabled: true });
  if (pendingButton && disabledButton(pendingButton)) {
    pushDiagnostic('submit:button-disabled', {
      label: buttonLabel(pendingButton),
      rect: rectSummary(pendingButton),
      className: String(pendingButton.className || '').slice(0, 160),
      composerTextLength: composerText(target).length,
      iconPath: iconPathData(pendingButton).slice(0, 160),
    });
    return false;
  }

  const form = target.closest('form');
  if (form && allowFallback) {
    pushDiagnostic('submit:form-fallback', { rect: rectSummary(form) });
    try {
      form.requestSubmit();
    } catch {
      pushDiagnostic('submit:form-fallback-failed', {});
      return false;
    }
    return true;
  }

  if (allowFallback) return pressEnter(target);
  pushDiagnostic('submit:no-button-yet', { allowFallback });
  return false;
}

function submitDraftMatches(target, expectedText) {
  // 原生控件按 LF 回读；富文本编辑器还会用 NBSP 保留连续空格。
  const rich = !(target instanceof HTMLTextAreaElement || target instanceof HTMLInputElement);
  const comparable = (text) => {
    const lines = text.replace(/\r\n?/g, '\n');
    return rich ? lines.replace(/\u00a0/g, ' ') : lines;
  };
  const actual = comparable(rawComposerText(target));
  const expected = comparable(expectedText);
  if (actual === expected) return true;
  if (!rich || actual.length >= expected.length || comparable(target.innerText) !== expected)
    return false;
  // 宿主有时用段落间距表示换行。仅允许可见原文比草稿多布局换行，不能吞掉草稿中的字符。
  let offset = 0;
  for (let i = 0; i < expected.length; i++) {
    if (actual[offset] === expected[i]) offset++;
    else if (expected[i] !== '\n') return false;
  }
  return offset === actual.length;
}

function scheduleComposerSubmit(target, intent, expectedText, delay, attempt = 0) {
  const waiting = new AbortController();
  const timer = window.setTimeout(() => {
    waiting.abort();
    submitComposerWhenReady(target, intent, expectedText, attempt);
  }, delay);
  function edited(event) {
    if (!event.isTrusted && !event.isComposing && event.type !== 'compositionstart') return;
    if (event.type === 'input' && !event.isComposing && submitDraftMatches(target, expectedText))
      return;
    clearTimeout(timer);
    waiting.abort();
  }
  // 只监听这一次等待；程序填入已结束。用户接管后，即使撤销回原文也不再发送。
  for (const type of ['beforeinput', 'input', 'compositionstart'])
    target.addEventListener(type, edited, { capture: true, signal: waiting.signal });
}

function submitComposerWhenReady(target, intent, expectedText = '', attempt = 0) {
  let currentTarget = target;
  if (!intent.isCurrent()) return false;
  if (intent.resolveTarget) {
    // 常用语仅接受发起时的同一编辑器；节点替换后不能重新绑定发送。
    if (intent.resolveTarget() !== target || !target.isConnected) return false;
  } else if (!intent.context || !contextMatches(intent.context)) return false;
  if (!(currentTarget instanceof HTMLElement)) return false;
  if (!document.contains(currentTarget)) {
    currentTarget = composerTargetForContext(intent.context);
    pushDiagnostic('submit:target-detached', {
      attempt,
      rebound: Boolean(currentTarget),
      paneKey: intent.context.paneKey,
      sessionId: intent.context.sessionId,
    });
    if (!currentTarget) {
      if (attempt >= SUBMIT_RETRY_LIMIT) return false;
      scheduleComposerSubmit(target, intent, expectedText, SUBMIT_RETRY_DELAY_MS, attempt + 1);
      return false;
    }
  }
  if (!submitDraftMatches(currentTarget, expectedText)) {
    pushDiagnostic('submit:composer-changed', {
      attempt,
      expectedLength: expectedText.length,
      actualLength: rawComposerText(currentTarget).length,
    });
    return false;
  }
  if (composerBusy(currentTarget)) {
    if (attempt === 0 || attempt % 10 === 0 || attempt >= SUBMIT_RETRY_LIMIT) {
      pushDiagnostic('submit:blocked-local-stop', {
        attempt,
        retrying: attempt < SUBMIT_RETRY_LIMIT,
        targetRect: rectSummary(currentTarget),
      });
    }
    if (attempt >= SUBMIT_RETRY_LIMIT) {
      pushDiagnostic('submit:blocked-local-stop-timeout', {
        attempt,
        targetRect: rectSummary(currentTarget),
      });
      return false;
    }
    scheduleComposerSubmit(currentTarget, intent, expectedText, SUBMIT_RETRY_DELAY_MS, attempt + 1);
    return false;
  }
  if (submitComposer(currentTarget, attempt >= SUBMIT_RETRY_LIMIT)) return true;
  if (attempt >= SUBMIT_RETRY_LIMIT) return false;
  scheduleComposerSubmit(currentTarget, intent, expectedText, SUBMIT_RETRY_DELAY_MS, attempt + 1);
  return false;
}

function setEditableText(target, prompt, append = false, { softLineBreak = false } = {}) {
  target.focus();
  const selection = window.getSelection?.();
  const range = document.createRange();
  range.selectNodeContents(target);
  if (append) range.collapse(false);
  selection?.removeAllRanges();
  selection?.addRange(range);

  let inserted = false;
  let insertedLineBreak = false;
  try {
    // In a rich composer, inserting a newline as text can create a new paragraph.
    insertedLineBreak =
      append &&
      softLineBreak &&
      prompt.startsWith('\n') &&
      document.execCommand?.('insertLineBreak', false) === true;
    if (insertedLineBreak) prompt = prompt.slice(1);
    inserted = document.execCommand?.('insertText', false, prompt) === true;
  } catch {
    inserted = false;
  }
  if (!inserted) {
    const caret = insertedLineBreak && selection?.rangeCount ? selection.getRangeAt(0) : null;
    if (caret?.collapsed && target.contains(caret.startContainer)) {
      caret.insertNode(document.createTextNode(prompt));
    } else if (append) target.appendChild(document.createTextNode(prompt));
    else target.textContent = prompt;
  }
}

function rawComposerText(target) {
  if (target instanceof HTMLTextAreaElement || target instanceof HTMLInputElement)
    return target.value;
  const block = (node) =>
    node instanceof Element && /^(P|DIV|LI|UL|OL|PRE|BLOCKQUOTE|H[1-6])$/.test(node.tagName);
  const read = (node, trailingBreak = null) => {
    if (node.nodeType === Node.TEXT_NODE) return node.nodeValue || '';
    if (!(node instanceof Element)) return '';
    if (node.matches(COMPOSER_DECORATION_SELECTOR)) return '';
    if (node.tagName === 'BR') return node === trailingBreak ? '' : '\n';
    // 编辑器在末尾放置 BR 作为空行的光标占位；只忽略这个节点，不裁剪原始文本换行。
    if (node === target || block(node)) {
      let tail = node.lastChild;
      while (tail instanceof Element && !block(tail) && tail.lastChild) tail = tail.lastChild;
      trailingBreak = tail instanceof Element && tail.tagName === 'BR' ? tail : null;
    }
    let value = '',
      previousBlock = false,
      seen = false;
    for (const child of node.childNodes) {
      const isBlock = block(child),
        text = read(child, trailingBreak);
      if (!isBlock && !text) continue;
      // 块之间，以及裸文本与块之间各隔一行；空块也占一行，内联格式不增加分隔。
      if (seen && (previousBlock || (isBlock && !value.endsWith('\n')))) value += '\n';
      value += text;
      previousBlock = isBlock;
      seen = true;
    }
    return value;
  };
  return target ? read(target) : '';
}

function composerDraftText(target) {
  const text = rawComposerText(target);
  // Word joiners, bidi marks, and other invisible formatting can occupy an empty paragraph.
  // Keep them verbatim when they accompany draft text.
  return /[^\s\p{Default_Ignorable_Code_Point}]/u.test(text) ? text : '';
}

export {
  composerDraftText,
  composerHasInlineContent,
  composerRootForContext,
  rawComposerText,
  scheduleComposerSubmit,
  setEditableText,
  setNativeValue,
  submitComposerWhenReady,
};
