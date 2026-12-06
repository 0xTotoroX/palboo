/* [INPUT]: 原生推荐拖放、当前投影、唯一聊天输入框与受校验 panelCommand。
 * [OUTPUT]: 输入框落点反馈、释放后追加；错误来源或过期推荐不会写入或发送。
 * [POS]: Codex 宿主拖放适配，停用/销毁清理全部监听和临时轮廓。
 * [PROTOCOL]: 变更时更新此头部，然后检查 AGENTS.md。 */
import {
  COMPOSER_DRAG_TYPE,
  activeComposerDrag,
  connectComposerDrag,
  takeComposerDrag,
} from '../shared/composer-drag';
import { NEXT_DRAG_TYPE } from '../shared/next-drag.js';
import {
  composerCandidates,
  mainComposerCandidate,
  bindingSourceReady,
  contextMatches,
  composerBusy,
} from './context.js';
import { composerActionBusy } from './composer-actions.js';
import {
  composerRootForContext,
  rawComposerText,
  setEditableText,
  setNativeValue,
  submitComposerWhenReady,
} from './composer.js';
export function installNextDrop({
  read,
  command,
  readComposer = () => null,
  tasksEnabled = () => false,
}) {
  const disconnect = connectComposerDrag(readComposer);
  let ring,
    animation,
    timer = 0;
  const clear = () => {
    clearTimeout(timer);
    animation?.cancel();
    animation = null;
    ring?.remove();
    ring = null;
  };
  const dropType = (event) => {
    const types = event.dataTransfer?.types;
    return types?.includes(COMPOSER_DRAG_TYPE)
      ? COMPOSER_DRAG_TYPE
      : types?.includes(NEXT_DRAG_TYPE)
        ? NEXT_DRAG_TYPE
        : null;
  };
  const hitComposer = (event, target) =>
    target &&
    !target.matches(':disabled,[readonly],[aria-disabled="true"]') &&
    event
      .composedPath()
      .some((node) => node === target || (node instanceof Node && target.contains(node)));
  const taskOrAgentTarget = (event) => {
    if (composerActionBusy()) return null;
    const drag = activeComposerDrag();
    if (!drag || ('task' in drag.value && !tasksEnabled())) return null;
    return hitComposer(event, drag.target.composer) ? drag.target.composer : null;
  };
  const recommendationTarget = (event) => {
    const snapshot = read();
    if (
      !snapshot?.settings?.enabled ||
      snapshot.scanBusy ||
      !bindingSourceReady() ||
      !contextMatches(snapshot.context)
    )
      return null;
    const root = composerRootForContext(snapshot.context);
    const target = root && mainComposerCandidate(composerCandidates(root), root);
    return hitComposer(event, target) ? target : null;
  };
  const targetAt = (event, type) =>
    type === COMPOSER_DRAG_TYPE ? taskOrAgentTarget(event) : recommendationTarget(event);
  const show = (target) => {
    if (!ring) {
      ring = document.createElement('div');
      ring.dataset.buddyNextDrop = 'ready';
      ring.setAttribute('aria-hidden', 'true');
      ring.style.cssText =
        'position:fixed;pointer-events:none;z-index:2147483647;box-sizing:border-box;border:2px solid currentColor;border-radius:10px;opacity:.55;background:transparent';
      document.body.append(ring);
    }
    const rect = target.getBoundingClientRect();
    Object.assign(ring.style, {
      left: `${rect.left - 5}px`,
      top: `${rect.top - 5}px`,
      width: `${rect.width + 10}px`,
      height: `${rect.height + 10}px`,
      color: getComputedStyle(target).color,
    });
  };
  const over = (event) => {
    const type = dropType(event);
    if (!type) return;
    event.preventDefault();
    event.stopImmediatePropagation();
    const target = targetAt(event, type);
    event.dataTransfer.dropEffect = target ? 'copy' : 'none';
    if (target) show(target);
    else clear();
  };
  function acceptDrop(event, type) {
    if (type === COMPOSER_DRAG_TYPE) {
      const drag = takeComposerDrag(event);
      if (!drag) return false;
      if ('agent' in drag.value) return window.__palbooBots?.fill(drag.value.agent)?.ok;
      return dispatchTask(drag.value.task, drag.target);
    }
    try {
      const data = JSON.parse(event.dataTransfer.getData(NEXT_DRAG_TYPE));
      if (data?.kind === 'fill' && Number.isInteger(data.index))
        return command({ ...data, submit: false })?.ok;
    } catch {
      return false;
    }
    return false;
  }
  function dispatchTask(task, { composer, token }) {
    const isCurrent = () =>
      tasksEnabled() &&
      !composerActionBusy() &&
      readComposer()?.token === token &&
      !composer.matches(':disabled,[readonly],[aria-disabled="true"]');
    const textInput =
      composer instanceof HTMLTextAreaElement || composer instanceof HTMLInputElement;
    if (!textInput && !composer.isContentEditable) return false;
    composer.focus();
    if (!isCurrent()) return false;
    const current = rawComposerText(composer);
    const attachment =
      '[contenteditable="false"],[data-attachment],[data-testid*="attachment" i],[data-file-id],img';
    const scope = composer.closest('form,[class*="ComposerLayoutRoot"]');
    const attachments = composer.querySelector(attachment) || scope?.querySelector(attachment);
    if (current === task) return true;
    const addition = (current && !current.endsWith('\n') ? '\n\n' : '') + task;
    if (textInput) setNativeValue(composer, current + addition);
    else setEditableText(composer, addition, Boolean(current || attachments));
    composer.dispatchEvent(
      new InputEvent('input', { bubbles: true, inputType: 'insertText', data: addition }),
    );
    if (textInput) composer.dispatchEvent(new Event('change', { bubbles: true }));
    if (!current && !attachments && scope && !composerBusy(composer)) {
      submitComposerWhenReady(
        composer,
        {
          isCurrent: () => isCurrent() && !scope.querySelector(attachment),
          resolveTarget: () => readComposer()?.composer,
          nativeButtonOnly: true,
        },
        task,
      );
    }
    return true;
  }
  const drop = (event) => {
    const type = dropType(event);
    if (!type) return;
    event.preventDefault();
    event.stopImmediatePropagation();
    const target = targetAt(event, type);
    if (!target || !acceptDrop(event, type)) {
      clear();
      return;
    }
    show(target);
    ring.dataset.buddyNextDrop = 'inserted';
    if (matchMedia('(prefers-reduced-motion: reduce)').matches) {
      timer = window.setTimeout(clear, 160);
    } else {
      animation = ring.animate(
        [
          { opacity: 0.65, transform: 'scale(1)' },
          { opacity: 0, transform: 'scale(1.035)' },
        ],
        { duration: 240, easing: 'ease-out' },
      );
      animation.onfinish = clear;
    }
  };
  const leave = (event) => {
    if (!event.relatedTarget) clear();
  };
  const end = () => {
    if (ring?.dataset.buddyNextDrop !== 'inserted') clear();
  };
  const key = (event) => {
    if (event.key === 'Escape') clear();
  };
  /** @type {Array<[string, EventListener]>} */
  const listeners = [
    ['dragover', over],
    ['dragenter', over],
    ['drop', drop],
    ['dragleave', leave],
    ['dragend', end],
    ['keydown', key],
  ];
  for (const [name, handler] of listeners) window.addEventListener(name, handler, true);
  window.addEventListener('blur', clear);
  return () => {
    disconnect();
    clear();
    for (const [name, handler] of listeners) window.removeEventListener(name, handler, true);
    window.removeEventListener('blur', clear);
  };
}
