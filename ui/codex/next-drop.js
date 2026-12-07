/* [INPUT]: 工作台拖放、本机桌面拖动桥、当前投影与唯一聊天输入框。
 * [OUTPUT]: 经聊天及来源复核的落点反馈与草稿写入。
 * [POS]: Codex 宿主拖放适配，停用/销毁清理全部监听和临时轮廓。
 * [PROTOCOL]: 变更时更新此头部，然后检查 AGENTS.md。 */
import {
  COMPOSER_DRAG_TYPE,
  activeComposerDrag,
  connectComposerDrag,
  desktopDragTicket,
  hasDesktopDragType,
  takeComposerDrag,
} from '../shared/composer-drag';
import { NEXT_DRAG_TYPE } from '../shared/next-drag.js';
import {
  composerCandidates,
  mainComposerCandidate,
  bindingSourceReady,
  contextMatches,
} from './context.js';
import { composerActionBusy } from './composer-actions.js';
import {
  composerDraftText,
  composerRootForContext,
  setEditableText,
  setNativeValue,
} from './composer.js';
export function installNextDrop({
  read,
  command,
  readComposer = () => null,
  tasksEnabled = () => false,
  finishDesktopDrop = async (_input) => null,
}) {
  const disconnect = connectComposerDrag(readComposer);
  let desktopDrag = null;
  let desktopExpiry = 0;
  const matches = (target) => {
    const next = readComposer();
    return (
      !composerActionBusy() && next?.token === target.token && next.composer === target.composer
    );
  };
  const clearDesktop = () => {
    window.clearTimeout(desktopExpiry);
    desktopDrag = null;
  };
  const desktopBridge = {
    prepare({ id, owner, ticket, value }) {
      const target = readComposer();
      if (!target || !matches(target) || ('task' in value && !tasksEnabled())) return false;
      clearDesktop();
      desktopDrag = { id, owner, ticket, target, value };
      desktopExpiry = window.setTimeout(clearDesktop, 120000);
      return true;
    },
    end(ticket) {
      if (desktopDrag?.ticket !== ticket) return;
      // WebKit and Chromium deliver dragend/drop on separate event loops.
      window.clearTimeout(desktopExpiry);
      desktopExpiry = window.setTimeout(clearDesktop, 500);
    },
    matches(token) {
      const target = readComposer();
      return target?.token === token && matches(target);
    },
  };
  window.__palbooDesktopDrag = desktopBridge;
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
    if (!type) {
      if (!desktopDrag || !hasDesktopDragType(event.dataTransfer)) return;
      const target = desktopTarget(event);
      if (target) {
        event.preventDefault();
        event.dataTransfer.dropEffect = 'copy';
        show(target);
      } else clear();
      return;
    }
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
      return appendTask(drag.value.task, drag.target);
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
  function appendTask(task, { composer, token }) {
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
    const draft = composerDraftText(composer);
    if (draft === task) return true;
    const attachment =
      '[contenteditable="false"],[data-attachment],[data-testid*="attachment" i],[data-file-id],img';
    const addition = (draft && !draft.endsWith('\n') ? '\n\n' : '') + task;
    if (textInput) setNativeValue(composer, draft + addition);
    else setEditableText(composer, addition, Boolean(draft || composer.querySelector(attachment)));
    composer.dispatchEvent(
      new InputEvent('input', { bubbles: true, inputType: 'insertText', data: addition }),
    );
    if (textInput) composer.dispatchEvent(new Event('change', { bubbles: true }));
    return true;
  }
  function inserted(target) {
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
  }
  function desktopTarget(event) {
    const drag = desktopDrag;
    if (!drag || !matches(drag.target) || ('task' in drag.value && !tasksEnabled())) return null;
    return hitComposer(event, drag.target.composer) ? drag.target.composer : null;
  }
  async function acceptDesktopDrop(event, ticket) {
    const drag = desktopDrag;
    if (!event.isTrusted || drag?.ticket !== ticket) return;
    const target = desktopTarget(event);
    clearDesktop();
    clear();
    if (!target) return;
    const { id, owner, value } = drag;
    try {
      const result = await finishDesktopDrop({
        op: 'drag-drop',
        id,
        owner,
        token: drag.target.token,
        ...(id === 'bots' && { data: value.agent }),
      });
      if (!result?.ok || !matches(drag.target)) return;
      if ('agent' in value || appendTask(value.task, drag.target)) inserted(target);
    } catch {
      clear();
    }
  }
  const drop = (event) => {
    const type = dropType(event);
    const ticket = !type && desktopDragTicket(event.dataTransfer);
    if (!type && !ticket) return;
    event.preventDefault();
    event.stopImmediatePropagation();
    if (ticket) {
      void acceptDesktopDrop(event, ticket);
      return;
    }
    const target = targetAt(event, type);
    if (target && acceptDrop(event, type)) inserted(target);
    else clear();
  };
  const leave = (event) => {
    if (!event.relatedTarget) clear();
  };
  const end = () => {
    if (ring?.dataset.buddyNextDrop !== 'inserted') clear();
  };
  const key = (event) => {
    if (event.key === 'Escape') {
      clearDesktop();
      clear();
    }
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
    clearDesktop();
    if (window.__palbooDesktopDrag === desktopBridge) delete window.__palbooDesktopDrag;
    clear();
    for (const [name, handler] of listeners) window.removeEventListener(name, handler, true);
    window.removeEventListener('blur', clear);
  };
}
