import { subscribeLocale, tr } from '../shared/i18n.js';
import { measureWork } from '../shared/performance.js';
/* [INPUT]: Verified input target, shared right-side composer mount, explicit clicks and restricted model bridge.
 * [OUTPUT]: Event-driven optimize/cancel/restore controls; compare-before-write replacement, never send.
 * [POS]: Composer adapter; keeps only a temporary draft backup and no conversation history.
 * [PROTOCOL]: 变更时更新此头部，然后检查 AGENTS.md。 */
import { rawComposerText, setEditableText, setNativeValue } from './composer.js';
import { PALBOO_SURFACES } from './page-context.js';
import { iconSvg } from '../shared/icons/index.js';
import {
  mountComposerAction,
  acquireComposerAction,
  composerActionBusy,
  observeComposerAction,
} from './composer-actions.js';

const OWN = `[data-palboo-prompt],${PALBOO_SURFACES}`;
const EDITOR = '[data-codex-composer-root],.ProseMirror,[contenteditable],textarea';
const SURFACE = `${EDITOR},[role="dialog"],dialog,[data-conversation-id],[data-thread-id],[role="tabpanel"]`;
const invalidResult = '未收到有效的优化结果，原文未修改。';
const draftChanged = '输入已变化，优化已取消。';
const targetChanged = '聊天或输入框已切换，优化结果未填入。';
const unsupportedDraft = '输入含引用或特殊内容，已保留原文。';
const unconfirmedWrite = '输入框未完整接收结果，请检查当前草稿。';
const recoverOriginal = '输入框未完整接收结果。可用「恢复原提示词」取回原文。';
const serviceFailed = '提示词优化失败，当前草稿已保留。请再次点按「优化提示词」。';
const modelUnconfigured = '优化模型未配置，草稿已保留。请检查 Palboo 的模型设置。';
const serviceMessages = new Map([
  ['提示词过长，未进行截断或发送', '提示词过长，草稿已保留。请缩短后再优化。'],
  ['优化结果格式不正确，原文未修改', invalidResult],
  ['优化结果缺少正文，原文未修改', invalidResult],
  ['优化结果为空或过长，原文未修改', invalidResult],
  ['请在配置网页填写模型和 API 密钥', modelUnconfigured],
  ['API 密钥未配置', modelUnconfigured],
  ['功能或模型配置已变化，请求已取消', '优化配置已变化，当前草稿已保留。请确认模型设置后再优化。'],
  ['输入目标或配置已变化，结果未写回', '输入目标或优化设置已变化，优化结果未填入。'],
]);
class PromptFeedback extends Error {}

/** @param {{request:(path:string,payload:object)=>Promise<any>, getTarget?:()=>any, isEnabled?:()=>boolean}} options */
export function installPromptEnhancer({
  request,
  isEnabled = () => true,
  getTarget = () => window.__palbooModelControl?.inputTarget({ includeTrigger: false }),
}) {
  window.__palbooPromptEnhancer?.destroy();
  const life = new AbortController();
  let mounted = null,
    pending = null,
    undo = null,
    disposed = false,
    applying = false;
  let composing = false;
  const host = document.createElement('span');
  host.dataset.palbooPrompt = 'true';
  host.style.cssText = 'display:inline-flex;align-items:center;flex:none;margin-inline-end:4px;';
  const shadow = host.attachShadow({ mode: 'open' });
  shadow.innerHTML = `<style>
    :host{color:inherit}button{font:inherit;display:inline-flex;align-items:center;justify-content:center;width:var(--buddy-composer-button-size,28px);height:var(--buddy-composer-button-size,28px);padding:0;border:0;border-radius:999px;background:transparent;color:inherit;cursor:pointer;opacity:.75}
    button:hover,button:focus-visible{opacity:1}button:focus-visible{outline:1px solid currentColor;outline-offset:-1px}button:disabled{opacity:.35;cursor:default}svg{width:18px;height:18px;display:block}
  </style><button type="button" aria-label="${tr('优化提示词')}">${iconSvg('prompt-improve')}</button>`;
  const button = shadow.querySelector('button');
  const message = document.createElement('div');
  message.dataset.palbooPrompt = 'true';
  message.style.cssText =
    'font-size:.875em;line-height:1.5;padding:4px 8px;color:inherit;overflow-wrap:anywhere';
  message.hidden = true;
  let statusKey = '';
  const status = (key = '', failed = false) => {
    statusKey = key;
    message.setAttribute('role', failed ? 'alert' : 'status');
    message.hidden = !key;
    const text = key ? tr(key) : '';
    if (message.textContent !== text) message.textContent = text;
  };
  const signature = (editor) =>
    editor instanceof HTMLTextAreaElement || editor instanceof HTMLInputElement
      ? editor.value
      : editor.innerHTML;
  const editable = (editor) =>
    editor instanceof HTMLTextAreaElement || editor instanceof HTMLInputElement
      ? !editor.disabled && !editor.readOnly
      : editor?.isContentEditable;
  const complex = (editor) =>
    !!editor.querySelector?.(
      '[contenteditable="false"],img,svg,button,[data-mention],[data-type="mention"]',
    );
  function sameTarget(snapshot, target = getTarget()) {
    return (
      !disposed &&
      isEnabled() &&
      target?.id === snapshot.id &&
      target?.composer === snapshot.editor &&
      target?.root === snapshot.root &&
      snapshot.editor.isConnected &&
      location.pathname === snapshot.route &&
      editable(snapshot.editor)
    );
  }
  function matches(snapshot, target) {
    return (
      sameTarget(snapshot, target) &&
      !composing &&
      signature(snapshot.editor) === snapshot.signature
    );
  }
  function cancel(key) {
    const previous = pending;
    pending = null;
    previous?.release();
    status(key);
    refresh();
  }
  function refresh() {
    if (!mounted) return;
    if (undo && !matches(undo, mounted)) undo = null;
    button.disabled =
      !pending &&
      (composerActionBusy() ||
        composing ||
        !editable(mounted.composer) ||
        (!undo &&
          !rawComposerText(mounted.composer)
            .replace(/\u200b/g, '')
            .trim()));
    button.setAttribute(
      'aria-label',
      pending ? tr('取消优化') : undo ? tr('恢复原提示词') : tr('优化提示词'),
    );
    button.title = button.getAttribute('aria-label');
    const icon = pending ? 'close' : undo ? 'return' : 'prompt-improve';
    if (button.querySelector('svg')?.dataset.icon !== icon) button.innerHTML = iconSvg(icon);
    button.setAttribute('aria-busy', String(!!pending));
  }
  function write(snapshot, text) {
    if (!sameTarget(snapshot)) throw new PromptFeedback(targetChanged);
    if (!matches(snapshot)) throw new PromptFeedback('草稿已变化，当前输入已保留。');
    if (complex(snapshot.editor)) throw new PromptFeedback(unsupportedDraft);
    snapshot.writeStarted = true;
    applying = true;
    try {
      const editor = snapshot.editor;
      if (editor instanceof HTMLTextAreaElement || editor instanceof HTMLInputElement)
        setNativeValue(editor, text);
      else setEditableText(editor, text);
      editor.dispatchEvent(
        new InputEvent('input', { bubbles: true, inputType: 'insertText', data: text }),
      );
      if (!sameTarget(snapshot) || rawComposerText(editor) !== text)
        throw new PromptFeedback(unconfirmedWrite);
    } finally {
      applying = false;
    }
  }
  function failedWrite(snapshot, original, error) {
    if (!snapshot.writeStarted) {
      status(error instanceof PromptFeedback ? error.message : unconfirmedWrite, true);
      return;
    }
    if (sameTarget(snapshot) && !complex(snapshot.editor)) {
      undo = { ...snapshot, signature: signature(snapshot.editor), original, writeStarted: false };
      status(recoverOriginal, true);
    } else {
      status(unconfirmedWrite, true);
    }
  }
  button.addEventListener('click', async () => {
    if (pending) {
      cancel('优化已取消，当前草稿已保留。');
      return;
    }
    if (undo) {
      const release = acquireComposerAction();
      if (!release) return;
      try {
        write(undo, undo.original);
        undo = null;
        status('');
      } catch (error) {
        failedWrite(undo, undo.original, error);
      } finally {
        release();
      }
      refresh();
      return;
    }
    if (!isEnabled()) return;
    const target = getTarget();
    if (!target || target.composer !== mounted?.composer || composing) return;
    if (complex(target.composer)) {
      status(unsupportedDraft, true);
      return;
    }
    const snapshot = {
      id: target.id,
      editor: target.composer,
      root: target.root,
      route: location.pathname,
      text: rawComposerText(target.composer),
      signature: signature(target.composer),
      requestId: Array.from(crypto.getRandomValues(new Uint32Array(4))).join('-'),
      writeStarted: false,
    };
    if (!snapshot.text.replace(/\u200b/g, '').trim()) return;
    const release = acquireComposerAction();
    if (!release) return;
    snapshot.release = release;
    undo = null;
    pending = snapshot;
    status('正在优化提示词…');
    refresh();
    try {
      const result = await request('/prompt/enhance', {
        requestId: snapshot.requestId,
        text: snapshot.text,
      });
      if (pending !== snapshot) return;
      const target = getTarget();
      if (!matches(snapshot, target)) {
        cancel(sameTarget(snapshot, target) ? draftChanged : targetChanged);
        return;
      }
      if (result?.error)
        throw new PromptFeedback(serviceMessages.get(result.error) || serviceFailed);
      if (typeof result?.prompt !== 'string' || !result.prompt.trim())
        throw new PromptFeedback(invalidResult);
      if (result.prompt === snapshot.text) {
        status('优化完成，草稿内容未变化。');
        return;
      }
      write(snapshot, result.prompt);
      undo = {
        ...snapshot,
        signature: signature(snapshot.editor),
        original: snapshot.text,
        writeStarted: false,
      };
      status('');
    } catch (error) {
      if (pending === snapshot) {
        if (snapshot.writeStarted) failedWrite(snapshot, snapshot.text, error);
        else if (!sameTarget(snapshot)) status(targetChanged);
        else status(error instanceof PromptFeedback ? error.message : serviceFailed, true);
      }
    } finally {
      if (pending === snapshot) pending = null;
      release();
      refresh();
    }
  });
  function changed(event) {
    if (applying || !mounted || !event.composedPath().includes(mounted.composer)) return;
    if (event.type === 'compositionstart') composing = true;
    if (event.type === 'compositionend') composing = false;
    if (pending) cancel(draftChanged);
    else if (event.type === 'input') status('');
    undo = null;
    refresh();
  }
  for (const type of ['input', 'compositionstart', 'compositionend'])
    document.addEventListener(type, changed, { signal: life.signal, capture: true });
  let frame = 0;
  let mountedRoot = null;
  function schedule() {
    if (disposed || document.hidden || frame) return;
    frame = requestAnimationFrame(() => {
      frame = 0;
      measureWork('composer', checkComposer);
    });
  }
  const insideOwn = (node) => node instanceof Element && !!node.closest(OWN);
  const local = new MutationObserver((records) => {
    let remount = false;
    let draftChanged = false;
    for (const record of records) {
      if (insideOwn(record.target)) continue;
      if (mounted?.composer.contains(record.target)) {
        draftChanged = true;
      } else if (
        record.type === 'attributes' ||
        [...record.addedNodes, ...record.removedNodes].some((node) => !insideOwn(node))
      )
        remount = true;
    }
    if (draftChanged) {
      if (pending && !matches(pending, mounted))
        cancel(sameTarget(pending, mounted) ? draftChanged : targetChanged);
      else refresh();
    }
    if (remount) schedule();
  });
  const structure = new MutationObserver((records) => {
    if (
      records.some((record) => {
        if (insideOwn(record.target)) return false;
        if (mounted && (!mounted.composer.isConnected || !host.isConnected)) return true;
        if (record.type === 'attributes' && record.target instanceof Element)
          return (
            record.target.matches(SURFACE) || !!(mountedRoot && record.target.contains(mountedRoot))
          );
        if (mounted?.composer.contains(record.target)) return false;
        return [...record.addedNodes, ...record.removedNodes].some(
          (node) =>
            node instanceof Element &&
            !insideOwn(node) &&
            (node.matches(SURFACE) || node.querySelector(SURFACE)),
        );
      })
    )
      schedule();
  });
  structure.observe(document.body, {
    childList: true,
    subtree: true,
    attributes: true,
    attributeFilter: [
      'data-codex-composer-root',
      'data-conversation-id',
      'data-thread-id',
      'aria-hidden',
      'aria-modal',
      'open',
      'hidden',
      'inert',
      'contenteditable',
    ],
  });
  for (const type of ['focusin', 'pointerup', 'visibilitychange'])
    document.addEventListener(
      type,
      (event) => {
        if (!insideOwn(event.target) && !mounted?.composer.contains(event.target)) schedule();
      },
      { signal: life.signal },
    );
  for (const type of ['popstate', 'hashchange'])
    window.addEventListener(type, schedule, { signal: life.signal });

  function checkComposer() {
    if (document.hidden) return;
    if (!isEnabled()) {
      const previous = pending;
      pending = null;
      previous?.release();
      undo = null;
      mounted = null;
      mountedRoot = null;
      local.disconnect();
      composing = false;
      host.remove();
      message.remove();
      status('');
      return;
    }
    const target = getTarget();
    if (pending && !matches(pending, target))
      cancel(sameTarget(pending, target) ? draftChanged : targetChanged);
    if (undo && !matches(undo, target)) undo = null;
    if (!target || target.id !== mounted?.id || target.composer !== mounted?.composer) {
      host.remove();
      message.remove();
      status('');
      undo = null;
      composing = false;
      mounted = target;
    }
    const composerRoot = target
      ? target.composer.closest('[data-codex-composer-root]') || target.scope
      : null;
    if (mountedRoot !== composerRoot) {
      local.disconnect();
      mountedRoot = composerRoot;
      if (mountedRoot)
        local.observe(mountedRoot, {
          subtree: true,
          childList: true,
          characterData: true,
          attributes: true,
          attributeFilter: ['aria-label', 'disabled', 'readonly', 'contenteditable'],
        });
    }
    if (!target) return;
    if (!mountComposerAction(host, composerRoot) && host.parentElement !== composerRoot)
      composerRoot.append(host);
    if (composerRoot && message.parentElement !== composerRoot) composerRoot.append(message);
    refresh();
  }
  const unobserve = observeComposerAction(refresh);
  const unsubscribeLocale = subscribeLocale(() => {
    status(statusKey, message.getAttribute('role') === 'alert');
    refresh();
  });
  const api = {
    verify: (requestId) => !!pending && pending.requestId === requestId && matches(pending),
    destroy() {
      disposed = true;
      const previous = pending;
      pending = null;
      unobserve();
      unsubscribeLocale();
      previous?.release();
      undo = null;
      cancelAnimationFrame(frame);
      local.disconnect();
      structure.disconnect();
      life.abort();
      host.remove();
      message.remove();
      if (window.__palbooPromptEnhancer === api) delete window.__palbooPromptEnhancer;
    },
  };
  window.__palbooPromptEnhancer = api;
  measureWork('composer', checkComposer);
  return api;
}
