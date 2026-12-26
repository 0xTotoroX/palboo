import { tr } from '../shared/i18n.js';
/*
 * [INPUT]: 宿主 DOM（角色属性及旧版可访问标签）、共享嵌套角色/正文外操作栏边界、上下文状态和基础可见性工具。
 * [OUTPUT]: 供 Chat 复用的纯轮次缓存与正文读取；宿主交互目标记录、唯一聊天内已核验编辑器的折叠光标去重（锁定时重新核验锁定证据）及相邻输入区的节点查找复用、工作台跟随/锁定策略、稳定聊天身份重绑与来源可用性、唯一可见主聊天身份；本地/云端共用轮次节点识别，排除重复正文子单元，为 Work 按已核验本地轮次匹配挂载节点，回退按 DOM 顺序读取问答，生成期间可只刷新身份；为已替换的 Work 正文提供经末轮与容器共同确认的扫描提示；可见相邻表单与回退栏位身份冲突时暂缓读取，相邻输入框或 Work 正文容器切换身份后，正式读取与快捷填入核对旧回答及暂留历史末行；已确认的历史节点只保留弱引用；聊天编号仅采用本消息区及其承载内的标记，锁定和写入前排除相互矛盾的聊天编号；排除正文内 Markdown 编辑器的相邻输入区与输入目标、忙碌状态、按需向前读取最近三轮已完成问答、轻量聊天身份及上下文变更通知；常用语可仅核验聊天身份而不依赖回答扫描；只有多个候选消息区时才测量来源指示方向。
 * [POS]: App 普通 Chat 与 Work 的宿主读取边界；保留 Work 直接父级规则，Chat 回退只读正文与同轮次操作栏；主扫描按轮次身份维护顺序，仅解析最新候选的正文；候选循环复用本次前景快照，生成期间可重验同一消息区已找到的停止按钮，每次重新判断归属与可见性。
 * [PROTOCOL]: 变更时更新此头部，然后检查 AGENTS.md。
 */

import {
  CHAT_BINDING_KEY,
  CHIP_HEIGHT,
  CHIP_WIDTH,
  CONVERSATION_TURN_SELECTOR,
  IS_POPOUT,
  ROOT_ATTR,
} from '../shared/constants.js';
import {
  storage,
  hashText,
  contextState,
  directText,
  elementText,
  isCurrentRuntime,
  normalizeText,
  runtimeState,
  shellState,
  stripOwnUi,
} from './runtime/state.js';
import { localWork } from './local-work.js';
import { emitSignal } from './runtime/signals.js';
import { pushDiagnostic, rectSummary, visibleElement, visibleRect } from './runtime/diagnostics.js';

import {
  CHAT_BOUNDARY,
  activeSurfaceCandidate,
  readTranscriptMarker,
  transcriptNodeFilter,
  foregroundSurface,
  queryChatNodes,
  recentChatSurface,
  rememberChatTarget,
  scopedChatNodes,
  scopedComposerNodes,
  TAB,
  TRANSCRIPT_MARKDOWN,
  visibleSurface,
} from './page-context.js';
import {
  containsOtherSpeaker,
  messageNodeFilter,
  nestedSpeakerTurns,
  legacyMessageLabelRole,
  isTurnSpeaker,
  SPEAKER_LABEL,
  explicitMessageContainer,
  siblingReplyActionRow,
  readTurnSpeakers,
} from './message-dom.js';

function roleFromElement(node) {
  if (!(node instanceof Element)) return '';
  const explicit = node.getAttribute('data-message-author-role');
  if (explicit) return explicit.toLowerCase();

  const text = elementText(node);
  if (/^(assistant|codex|assistant\s+said)\b/i.test(text)) return 'assistant';
  if (/^(user|you)\b/i.test(text)) return 'user';
  return '';
}

function threadRootCandidates() {
  return Array.from(document.querySelectorAll('.thread-scroll-container')).filter(
    (node) =>
      activeSurfaceCandidate(node) &&
      !node.closest('[data-palboo-dock],[data-palboo-features-root]') &&
      !shellState.root?.contains(node),
  );
}

function threadRoots(candidates = threadRootCandidates()) {
  return candidates.filter(
    (node) => visibleElement(node) && getComputedStyle(node).visibility === 'visible',
  );
}

function threadRootOf(node) {
  if (!(node instanceof Element)) return null;
  return node.closest?.('.thread-scroll-container') || null;
}

function interactionThreadRoot(target) {
  if (target.closest('[data-palboo-launcher],nav,[role="menu"]')) return null;
  const surface = recentChatSurface();
  const direct = threadRootOf(target);
  if (
    direct &&
    direct.closest(CHAT_BOUNDARY) === target.closest(CHAT_BOUNDARY) &&
    visibleSurface(direct)
  )
    return direct;
  // 空标签页或浮层没有消息区；不能越过它到外层选中后台聊天。
  let container = target.parentElement;
  while (container && container !== document.body) {
    const roots = scopedChatNodes(container, '.thread-scroll-container');
    if (roots.length === 1) return roots[0];
    if (roots.length > 1 || container === surface || container.matches(CHAT_BOUNDARY)) break;
    container = container.parentElement;
  }
  return null;
}

function stablePaneKeyForRoot(root, onlyThread = false) {
  if (!(root instanceof Element)) return '';
  const dialog = root.closest('section[role="dialog"][class*="floatingSurface"]');
  if (dialog) return `pane:${nodeIdentity(dialog, 'dialog')}`;
  let current = root;
  for (let depth = 0; current && depth < 10; depth += 1, current = current.parentElement) {
    const controller = current.getAttribute('data-app-shell-tab-panel-controller');
    if (controller) return `pane:controller:${controller}`;
    const focusArea = current.getAttribute('data-app-shell-focus-area');
    if (focusArea) return `pane:focus:${focusArea}`;
    const anchorHost = current.getAttribute('data-pip-anchor-host');
    if (anchorHost)
      return `pane:anchor:${anchorHost === 'codex-main-thread' ? 'main' : anchorHost}`;
  }

  if (onlyThread) return 'pane:main';
  const roots = threadRoots();
  if (roots.length <= 1) return 'pane:main';
  const ordered = roots
    .map((node) => ({ node, left: visibleRect(node)?.left ?? Number.POSITIVE_INFINITY }))
    .sort((left, right) => left.left - right.left);
  const index = Math.max(
    0,
    ordered.findIndex((item) => item.node === root),
  );
  return index === 0 ? 'pane:main' : `pane:secondary:${index}`;
}

function nodeIdentity(node, prefix = 'node') {
  if (!(node instanceof Element)) return '';
  const explicit = [
    node.getAttribute('data-conversation-id'),
    node.getAttribute('data-session-id'),
    node.getAttribute('data-thread-id'),
    node.getAttribute('data-message-id'),
    node.getAttribute('data-turn-id'),
    node.id,
  ].find(Boolean);
  if (explicit) return `${prefix}:${explicit}`;
  if (!contextState.nodeKeys.has(node)) {
    contextState.nodeKeySeq += 1;
    contextState.nodeKeys.set(node, `${prefix}:${contextState.nodeKeySeq}`);
  }
  return contextState.nodeKeys.get(node);
}

const composerMarker = 'data-above-composer-conversation-id';
const conversationMarkers = [composerMarker, 'data-response-annotation-conversation'];
const sessionAttributes = ['data-conversation-id', 'data-session-id', 'data-thread-id'];
const sessionSelector = sessionAttributes.map((name) => `[${name}]`).join(', ');

function markedConversationId(root, read = queryChatNodes) {
  for (const attribute of conversationMarkers) {
    const value =
      root.getAttribute(attribute) ||
      readTranscriptMarker(root, `[${attribute}]`, (node) => node.getAttribute(attribute), read);
    if (value) return value;
  }
  return '';
}

function explicitSessionId(node) {
  for (const name of sessionAttributes) {
    const value = node.getAttribute(name);
    if (value) return value;
  }
  return '';
}

// A floating chat or side tab may be mounted inside a different conversation.
function* chatAncestors(root) {
  const boundary = root.closest(CHAT_BOUNDARY);
  let node = root;
  for (let depth = 0; node && depth < 8; depth++, node = node.parentElement) {
    if (node !== root && node.classList.contains('thread-scroll-container')) break;
    yield node;
    if (node === boundary) break;
  }
}

// A desktop Chat composer can switch before its unlabelled transcript. Keep only
// the last completed exchange for each live surface; DOM clones lose JS identity.
let lastReadReplies = new WeakMap();
let adjacentReplySlots = new WeakMap();
let lastStopByRoot = new WeakMap();

function adjacentChatForm(root, allowKeyedPane = false) {
  const form = root?.nextElementSibling;
  return form?.tagName === 'FORM' &&
    (form.hasAttribute(composerMarker) || (allowKeyedPane && root.hasAttribute('data-thread-id')))
    ? form
    : null;
}

function replyConfirmsSession(root, turn, reply, session) {
  return Boolean(
    readTranscriptMarker(root, '[data-response-annotation-conversation]', (node) =>
      node.getAttribute('data-response-annotation-conversation') === session &&
      node.closest(CONVERSATION_TURN_SELECTOR) === turn &&
      (node === turn || reply.contains(node) || node.contains(reply))
        ? session
        : '',
    ),
  );
}

// Keep only weak references to the other mounted turns. Read an old reply's text
// only if the next chat presents its key as the last visible answer.
function retainedHistoryRows(nodes, previous) {
  if (nodes.length < 2) return null;
  if (
    previous?.size === nodes.length &&
    nodes.every(
      (node) => previous.get(node.getAttribute('data-content-search-turn-key'))?.deref() === node,
    )
  )
    return previous;
  const rows = new Map();
  for (const node of nodes) {
    const key = node.getAttribute('data-content-search-turn-key');
    const cached = previous?.get(key);
    if (rows.has(key)) rows.set(key, null);
    else rows.set(key, cached?.deref() === node ? cached : new WeakRef(node));
  }
  return rows;
}

function retainsPreviousReply(root, previous, session) {
  const selector = previous.rawKey.includes('\0')
    ? CONVERSATION_TURN_SELECTOR
    : `[data-content-search-turn-key="${CSS.escape(previous.rawKey)}"]`;
  const retained = readTranscriptMarker(root, selector, (turn) => {
    if (turn.getAttribute('data-content-search-turn-key') !== previous.rawKey) return '';
    const reply = labeledMessageContainer(turn, 'assistant');
    return labeledMessageText(reply) === previous.assistantText &&
      !replyConfirmsSession(root, turn, reply, session)
      ? 'retained'
      : '';
  });
  if (retained) return true;
  if (!previous.history?.size && !previous.historyKeys?.size) return false;

  const belongs = transcriptNodeFilter(root);
  // Work normally ends in a direct turn. Inspect it without listing the new chat's history.
  // A wrapper, nested turn or trailing question still needs the last owned assistant turn.
  const tail = root.lastElementChild;
  const tailReply =
    tail?.matches(CONVERSATION_TURN_SELECTOR) &&
    belongs(tail) &&
    !tail.querySelector(CONVERSATION_TURN_SELECTOR) &&
    labeledMessageContainer(tail, 'assistant');
  const turns = tailReply ? [tail] : root.querySelectorAll(CONVERSATION_TURN_SELECTOR);
  for (let i = turns.length - 1; i >= 0; i--) {
    const turn = turns[i];
    if (!belongs(turn)) continue;
    const reply = tailReply || labeledMessageContainer(turn, 'assistant');
    if (!reply) continue;
    const key = turn.getAttribute('data-content-search-turn-key');
    if (
      key === previous.rawKey ||
      (!previous.history?.has(key) && !previous.historyKeys?.has(normalizeText(key))) ||
      replyConfirmsSession(root, turn, reply, session)
    )
      return false;
    const text = labeledMessageText(reply);
    if (!text) return false;
    // A retained node can be edited in place after the composer switches.
    // Freeze its first conflicting text so fresh content on the same key can recover.
    if (previous.ambiguousHistory?.key !== key) {
      const oldTurn = previous.history?.get(key)?.deref();
      const oldReply = oldTurn && oldTurn !== turn && labeledMessageContainer(oldTurn, 'assistant');
      previous.ambiguousHistory = { key, text: oldReply ? labeledMessageText(oldReply) : text };
    }
    return text === previous.ambiguousHistory.text;
  }
  return false;
}

function sessionIdForRoot(root, read = queryChatNodes) {
  if (!(root instanceof Element)) return '';
  const marked = markedConversationId(root, read);
  if (marked) return marked;
  let tabId = '';
  for (const node of chatAncestors(root)) {
    const value = explicitSessionId(node);
    if (value) return value;
    tabId ||= node.getAttribute('data-tab-id') || '';
  }
  if (tabId) return tabId;
  const descendant = readTranscriptMarker(root, sessionSelector, explicitSessionId, read);
  if (descendant) return descendant;
  // 普通 Chat 的身份标记也可能与消息滚动区并列在输入框上方。
  const siblingId = siblingConversationId(root, read);
  if (siblingId) return siblingId;
  const routeMatch = location.pathname.match(/\/(?:c|conversation)\/([^/?#]+)\/?$/i);
  const paneKey = stablePaneKeyForRoot(root);
  if (
    !root.closest(`${TAB},[role="dialog"],dialog`) &&
    threadRoots().length === 1 &&
    routeMatch?.[1]
  )
    return routeMatch[1];
  return paneKey;
}

function siblingMarkers(root, selector, read = queryChatNodes) {
  const scope = composerScope(root, read);
  if (scope === root) return [];
  const enclosingThread = root.parentElement?.closest('.thread-scroll-container');
  return scopedChatNodes(scope, selector, true, read).filter(
    (node) => node.closest('.thread-scroll-container') === enclosingThread,
  );
}

function siblingConversationId(root, read = queryChatNodes) {
  const ids = new Set(
    siblingMarkers(root, `[${composerMarker}]`, read)
      .map((node) => node.getAttribute(composerMarker))
      .filter(Boolean),
  );
  return ids.size === 1 ? [...ids][0] : '';
}

function hasConversationMarker(root, id, comparison) {
  // The common ID alphabet can be compared by CSS without escaping. Other
  // IDs are compared as DOM strings, including controls and Unicode.
  const equal = comparison === 'equal';
  const accepts = (value) => value && (equal ? value === id : value !== id);
  const simple = /^[\w.:-]+$/.test(id);
  const selectors = conversationMarkers.map((name) => {
    if (!simple) return `[${name}]`;
    const exact = `[${name}="${id}"]`;
    return equal ? exact : `[${name}]:not([${name}=""]):not(${exact})`;
  });
  const selector = selectors.join(',');
  const surface = root.closest(CHAT_BOUNDARY) || document;
  if (!surface.matches?.(selector) && !surface.querySelector(selector)) return false;
  const read = (node) => {
    for (const name of conversationMarkers) {
      const value = node.getAttribute(name);
      if (accepts(value)) return value;
    }
    return '';
  };
  if (read(root) || readTranscriptMarker(root, selector, read)) return true;
  return siblingMarkers(root, selectors[0]).some((node) =>
    accepts(node.getAttribute(composerMarker)),
  );
}

function assistantMessageId(message) {
  if (message?.turnKey) return `turn:${message.turnKey}`;
  const node = message?.node;
  if (!(node instanceof Element)) return '';
  return nodeIdentity(node, 'assistant');
}

function resetContextContent() {
  contextState.latestTurnAnchor = null;
  contextState.lastAssistantHash = '';
  contextState.lastAssistantAt = 0;
  emitSignal('context', undefined);
}

let editorPin = null;

function clearEditorPin() {
  editorPin?.nodes?.release();
  editorPin = null;
}

// Cache selector matches, never resolved IDs or visibility. The transcript and its
// sibling form can be reused for another chat before observer callbacks run.
function adjacentCaretRead(root) {
  const parent = root.parentElement;
  const pin = editorPin;
  if (pin.nodes?.parent === parent && !pin.nodes.observer.takeRecords().length)
    return pin.nodes.read;
  pin.nodes?.release();
  const matches = new Map([
    [root, new Map()],
    [parent, new Map()],
  ]);
  const read = (scope, selector, first = false) => {
    const cache = matches.get(scope);
    if (!cache) return queryChatNodes(scope, selector, first);
    const key = first ? `first:${selector}` : selector;
    if (!cache.has(key)) cache.set(key, queryChatNodes(scope, selector, first));
    return cache.get(key);
  };
  const release = () => {
    observer.disconnect();
    pin.editor.removeEventListener('focusout', release);
    if (pin.nodes?.observer === observer) pin.nodes = null;
  };
  const observer = new MutationObserver(release);
  pin.editor.addEventListener('focusout', release, { once: true });
  // Only the raw selectors used by sessionIdForRoot and composerScope are cached.
  observer.observe(parent, {
    subtree: true,
    childList: true,
    attributes: true,
    attributeFilter: [
      'class',
      'data-codex-composer',
      'data-above-composer-conversation-id',
      'data-response-annotation-conversation',
      'data-conversation-id',
      'data-session-id',
      'data-thread-id',
    ],
  });
  pin.nodes = { parent, observer, read, release };
  return read;
}

function sameEditorCaret(target) {
  const editor = document.activeElement;
  if (
    !editorPin ||
    editorPin.editor !== editor ||
    !editor.contains(target) ||
    editorPin.context !== contextState.activeContext
  )
    return false;
  const { paneRoot, paneKey, sessionId } = editorPin.context;
  if (
    paneRoot !== contextState.pinnedThreadRoot ||
    !sessionId ||
    sessionId.startsWith('pane:') ||
    !(paneRoot.contains(editor) || editor.closest('form')?.previousElementSibling === paneRoot)
  )
    return false;

  // With one mounted thread, a full lookup can only find this root or no root.
  // Recheck the live IDs: the host can reuse both DOM nodes for a different chat.
  const threads = document.getElementsByClassName('thread-scroll-container');
  if (
    threads.length !== 1 ||
    threads[0] !== paneRoot ||
    stablePaneKeyForRoot(paneRoot, true) !== paneKey ||
    editor.closest(CHAT_BOUNDARY) !== paneRoot.closest(CHAT_BOUNDARY)
  )
    return false;
  const read = paneRoot.contains(editor) ? queryChatNodes : adjacentCaretRead(paneRoot);
  if (contextState.chatBinding.mode === 'locked') {
    return (
      contextState.bindingAvailable &&
      contextState.chatBinding.sessionId === sessionId &&
      visibleSurface(paneRoot) &&
      lockableSessionId(paneRoot, read) === sessionId
    );
  }
  return sessionIdForRoot(paneRoot, read) === sessionId;
}

function installContextTracking() {
  if (!contextState.pointerHandler) {
    contextState.pointerHandler = (event) => {
      rememberChatTarget(event.target);
      if (pinThreadFromTarget(event.target, 'pointer')) emitSignal('scan', 0);
    };
    document.addEventListener('pointerdown', contextState.pointerHandler, true);
  }
  if (!contextState.focusHandler) {
    contextState.focusHandler = (event) => {
      rememberChatTarget(event.target);
      if (pinThreadFromTarget(event.target, 'focus')) emitSignal('scan', 0);
    };
    document.addEventListener('focusin', contextState.focusHandler, true);
  }
  if (!contextState.selectionHandler) {
    contextState.selectionHandler = () => {
      const selection = document.getSelection();
      const node = selection?.anchorNode;
      const target = node instanceof Element ? node : node?.parentElement;
      if (selection?.isCollapsed && sameEditorCaret(target)) return;
      if (target && pinThreadFromTarget(target, 'selection')) emitSignal('scan', 0);
    };
    document.addEventListener('selectionchange', contextState.selectionHandler, true);
  }
}

function removeContextTracking() {
  lastReadReplies = new WeakMap();
  adjacentReplySlots = new WeakMap();
  lastStopByRoot = new WeakMap();
  clearEditorPin();
  rememberChatTarget(null);
  if (contextState.pointerHandler)
    document.removeEventListener('pointerdown', contextState.pointerHandler, true);
  if (contextState.focusHandler)
    document.removeEventListener('focusin', contextState.focusHandler, true);
  if (contextState.selectionHandler)
    document.removeEventListener('selectionchange', contextState.selectionHandler, true);
  contextState.pointerHandler = null;
  contextState.focusHandler = null;
  contextState.selectionHandler = null;
}

// 只允许宿主明确标记的聊天身份用于长期锁定；位置、引用链接不能代替聊天身份。
function lockableSessionId(root, read = queryChatNodes) {
  if (!(root instanceof Element) || !root.isConnected) return '';
  const id = sessionIdForRoot(root, read);
  if (!id || id.startsWith('pane:') || id.length > 256) return '';
  let hasExplicitAncestor = false;
  for (const ancestor of chatAncestors(root)) {
    for (const name of sessionAttributes) {
      const explicit = ancestor.getAttribute(name);
      if (!explicit) continue;
      if (explicit !== id) return '';
      hasExplicitAncestor = true;
    }
  }
  if (
    !hasExplicitAncestor &&
    markedConversationId(root, read) !== id &&
    siblingConversationId(root, read) !== id
  )
    return '';
  return hasConversationMarker(root, id, 'different') ? '' : id;
}

// A replacement can wake a scan before the normal debounce. A new pane key alone
// cannot distinguish a new reply from a clone of the previous chat's last turn.
function replacementSessionHint(root, previousSession) {
  const composer = adjacentChatForm(root);
  if (composer) return composer.getAttribute(composerMarker);
  const id = root.getAttribute('data-thread-id');
  const anchor = contextState.latestTurnAnchor;
  if (
    !id ||
    id === previousSession ||
    anchor?.sessionId !== previousSession ||
    anchor.turnNode?.isConnected !== false
  )
    return '';
  const turn = root.lastElementChild;
  if (!turn?.matches(CONVERSATION_TURN_SELECTOR)) return '';
  const reply = labeledMessageContainer(turn, 'assistant');
  return reply?.getAttribute('data-response-annotation-conversation') === id &&
    lockableSessionId(root) === id
    ? id
    : '';
}

// 插件入口只跟随可见主聊天，不受工作台阅读锁定影响，也不采用位置或最近事件猜身份。
function mainChatSessionId() {
  const roots = threadRoots().filter(
    (root) => !root.closest('section[role="dialog"],[data-app-shell-focus-area="right-panel"]'),
  );
  return roots.length === 1 ? lockableSessionId(roots[0]) || null : null;
}

function sourceLabel(root) {
  const foreground = foregroundSurface();
  const title =
    foreground?.thread === root
      ? foreground.dialog.querySelector('header')?.textContent?.trim().slice(0, 90)
      : '';
  return title
    ? tr('聊天 · {{title}}', { title })
    : tr('Codex · 任务 {{id}}', { id: sessionIdForRoot(root).slice(-8) });
}

function selectedThreadRoot() {
  const surface = foregroundSurface();
  if (surface) return surface.thread;
  const recent = recentChatSurface();
  const roots = recent ? scopedChatNodes(recent, '.thread-scroll-container') : threadRoots();
  const selected = roots.find(
    (root) =>
      root === contextState.pinnedThreadRoot &&
      sessionIdForRoot(root) === contextState.pinnedSessionId,
  );
  return selected || (roots.length === 1 ? roots[0] : null);
}

function chatBindingStatus() {
  const binding = contextState.chatBinding;
  const current = contextState.activeContext.paneRoot;
  const selected = selectedThreadRoot();
  const selectedId = lockableSessionId(selected);
  return {
    ...binding,
    available: binding.mode !== 'locked' || contextState.bindingAvailable,
    canLock: Boolean(current === selected ? selectedId : lockableSessionId(current)),
    canRetarget: Boolean(selectedId && selectedId !== binding.sessionId),
    selectedSessionId: selectedId,
  };
}

function changeChatBinding(action, expectedSessionId = '') {
  if (!['follow', 'lock', 'current'].includes(action))
    return { ok: false, message: tr('不支持的聊天关联操作。') };
  const root = action === 'lock' ? resolveActiveThreadRoot() : selectedThreadRoot();
  const id = action === 'follow' ? '' : lockableSessionId(root);
  if (action !== 'follow' && (!id || (expectedSessionId && id !== expectedSessionId)))
    return { ok: false, message: tr('聊天来源已经变化或无法确认身份，请重新选择。') };
  contextState.chatBinding =
    action === 'follow'
      ? { mode: 'follow', sessionId: '', label: '' }
      : { mode: 'locked', sessionId: id, label: sourceLabel(root) };
  storage.set(CHAT_BINDING_KEY, JSON.stringify(contextState.chatBinding));
  if (root) setActiveThreadRoot(root, 'binding');
  if (action !== 'follow') resolveActiveThreadRoot();
  emitSignal('render', undefined);
  emitSignal('scan', 0);
  return { ok: true };
}

function lockedThreadRoot(roots) {
  const id = contextState.chatBinding.sessionId;
  const visible = roots.filter(
    (root) =>
      getComputedStyle(root).visibility === 'visible' &&
      !root.closest('[inert],[aria-hidden="true"]'),
  );
  // A contradictory source can still claim the locked ID. Count it before
  // validating any single candidate, so the lock cannot jump to its duplicate.
  const candidates =
    visible.length < 2
      ? visible
      : visible.filter((root) => {
          for (const ancestor of chatAncestors(root)) {
            if (sessionAttributes.some((name) => ancestor.getAttribute(name) === id)) return true;
          }
          return hasConversationMarker(root, id, 'equal');
        });
  const root =
    candidates.length === 1 && lockableSessionId(candidates[0]) === id ? candidates[0] : null;
  const available = Boolean(root);
  if (contextState.bindingAvailable !== available) {
    contextState.bindingAvailable = available;
    if (!available) emitSignal('bindingUnavailable', undefined);
    // 不重置结果或上下文身份；请求 epoch 在失联时失效，阅读状态保留。
  }
  if (root) setActiveThreadRoot(root, 'locked');
  return root;
}

function bindingSourceReady() {
  if (IS_POPOUT)
    return Boolean(
      shellState.remoteSource && shellState.remoteSource.association?.available !== false,
    );
  return contextState.chatBinding.mode !== 'locked' || Boolean(resolveActiveThreadRoot());
}

function setActiveThreadRoot(root, reason = 'resolve') {
  if (!(root instanceof HTMLElement) || !root.isConnected) return false;
  const paneKey = stablePaneKeyForRoot(root);
  const sessionId = sessionIdForRoot(root);
  const previous = contextState.activeContext;
  const sessionChanged = previous.sessionId !== sessionId;
  const identityChanged =
    sessionChanged ||
    (previous.paneKey !== paneKey &&
      contextState.chatBinding.mode !== 'locked' &&
      reason !== 'binding');
  if (!identityChanged && previous.paneRoot === root) return false;
  if (!identityChanged) {
    contextState.activeContext = {
      ...previous,
      paneKey,
      paneRoot: root,
    };
    if (contextState.pinnedPaneKey === paneKey && contextState.pinnedSessionId === sessionId) {
      contextState.pinnedThreadRoot = root;
    }
    pushDiagnostic('context:rebound', {
      reason,
      paneKey,
      sessionId,
      generation: contextState.activeContext.generation,
      paneCount: threadRoots().length,
      paneRect: rectSummary(root),
    });
    emitSignal('render', undefined);
    return true;
  }
  contextState.activeContext = {
    paneRoot: root,
    paneKey,
    sessionId,
    assistantMessageId: '',
    generation: previous.generation + 1,
  };
  if (contextState.pinnedPaneKey === paneKey && contextState.pinnedThreadRoot === root) {
    contextState.pinnedSessionId = sessionId;
  }
  resetContextContent();
  pushDiagnostic('context:changed', {
    reason,
    paneKey,
    sessionId,
    sessionChanged,
    generation: contextState.activeContext.generation,
    paneCount: threadRoots().length,
    paneRect: rectSummary(root),
  });
  emitSignal('render', undefined);
  return true;
}

function contextSnapshot() {
  return {
    runtimeGeneration: runtimeState.runtimeGeneration,
    generation: contextState.activeContext.generation,
    paneKey: contextState.activeContext.paneKey,
    sessionId: contextState.activeContext.sessionId,
    assistantMessageId: contextState.activeContext.assistantMessageId,
  };
}

function contextMatches(snapshot, { answer = true } = {}) {
  if (!snapshot) return false;
  if (!isCurrentRuntime(snapshot.runtimeGeneration)) return false;
  if (!bindingSourceReady() || (!IS_POPOUT && !chatRoot(answer))) return false;
  const current = contextState.activeContext;
  if (answer && contextState.chatBinding.mode === 'locked') {
    const message = findWorkAssistantMessage();
    if (
      hashText(message?.markdown ?? normalizeText(message?.text || '')) !==
      contextState.lastAssistantHash
    )
      return false;
  }
  return (
    snapshot.generation === current.generation &&
    snapshot.sessionId === current.sessionId &&
    (!answer || snapshot.assistantMessageId === current.assistantMessageId)
  );
}

function pinThreadFromTarget(target, reason) {
  if (
    !(target instanceof Element) ||
    shellState.root?.contains(target) ||
    target.closest('[data-palboo-dock]')
  )
    return false;
  const root = interactionThreadRoot(target);
  if (!root) return false;
  clearEditorPin();
  contextState.pinnedPaneKey = stablePaneKeyForRoot(root);
  contextState.pinnedSessionId = sessionIdForRoot(root);
  contextState.pinnedThreadRoot = root;
  contextState.pinnedThreadAt = Date.now();
  const locked = contextState.chatBinding.mode === 'locked';
  const changed = !locked && setActiveThreadRoot(root, reason);
  const editor = document.activeElement;
  if (
    root === contextState.activeContext.paneRoot &&
    editor?.contains(target) &&
    editor.matches(
      '.ProseMirror[contenteditable="true"],[data-codex-composer][contenteditable="true"]',
    )
  ) {
    editorPin = { editor, context: contextState.activeContext };
  }
  if (locked) emitSignal('render', undefined);
  return changed;
}

function rootMatchesContext(root, paneKey, sessionId) {
  if (!(root instanceof Element) || !paneKey) return false;
  if (stablePaneKeyForRoot(root) !== paneKey) return false;
  return !sessionId || sessionIdForRoot(root) === sessionId;
}

function rootForContext(paneKey, sessionId, roots = threadRoots(), allowPaneFallback = false) {
  if (contextState.chatBinding.mode === 'locked') {
    if (sessionId !== contextState.chatBinding.sessionId) return null;
    return lockedThreadRoot(roots);
  }
  if (!paneKey) return null;
  return (
    roots.find((root) => rootMatchesContext(root, paneKey, sessionId)) ||
    (allowPaneFallback && roots.find((root) => stablePaneKeyForRoot(root) === paneKey)) ||
    null
  );
}

function noActiveThread() {
  const current = contextState.activeContext;
  if (current.paneRoot || current.sessionId) {
    contextState.activeContext = {
      paneRoot: null,
      paneKey: '',
      sessionId: '',
      assistantMessageId: '',
      generation: current.generation + 1,
    };
    resetContextContent();
  }
  return null;
}

function resolveActiveThreadRoot() {
  const roots = threadRoots();
  if (contextState.chatBinding.mode === 'locked') return lockedThreadRoot(roots);
  const foreground = foregroundSurface();
  if (foreground?.thread && roots.includes(foreground.thread)) {
    setActiveThreadRoot(foreground.thread, 'foreground-chat');
    return foreground.thread;
  }
  if (foreground || !roots.length) return noActiveThread();
  const recent = recentChatSurface();
  if (recent) {
    const scoped = scopedChatNodes(recent, '.thread-scroll-container');
    if (scoped.length !== 1 || !roots.includes(scoped[0])) return noActiveThread();
    setActiveThreadRoot(scoped[0], 'selected-chat');
    return scoped[0];
  }
  const current = contextState.activeContext.paneRoot;
  if (current?.isConnected && roots.includes(current)) {
    const sessionId = sessionIdForRoot(current);
    if (sessionId !== contextState.activeContext.sessionId)
      setActiveThreadRoot(current, 'session-change');
    return current;
  }
  const pinned =
    rootForContext(contextState.pinnedPaneKey, contextState.pinnedSessionId, roots, true) ||
    (contextState.pinnedThreadRoot?.isConnected && roots.includes(contextState.pinnedThreadRoot)
      ? contextState.pinnedThreadRoot
      : null);
  if (pinned) {
    contextState.pinnedThreadRoot = pinned;
    setActiveThreadRoot(pinned, 'pinned');
    return pinned;
  }
  const rebound = rootForContext(
    contextState.activeContext.paneKey,
    contextState.activeContext.sessionId,
    roots,
    true,
  );
  if (rebound) {
    setActiveThreadRoot(rebound, 'active-rebound');
    return rebound;
  }
  const focused = threadRootOf(document.activeElement);
  if (focused && roots.some((root) => root === focused)) {
    setActiveThreadRoot(focused, 'focus');
    return focused;
  }
  const primary = roots.filter((root) => !root.closest(`${TAB},[role="dialog"],dialog`));
  const fallback = roots.length === 1 ? roots[0] : primary.length === 1 ? primary[0] : null;
  if (!fallback) return noActiveThread();
  setActiveThreadRoot(fallback, 'single-pane');
  return fallback;
}

function activePaneCue() {
  if (IS_POPOUT) return { direction: 'single', angle: null };
  const active = contextState.activeContext.paneRoot;
  const centerCue = paneCueForTrack({ direction: 'single', angle: null }, CHIP_HEIGHT);
  if (!active?.isConnected) return centerCue;
  const candidates = threadRootCandidates();
  // A directional cue needs two visible panes. Avoid forcing chat layout for a lone pane.
  if (candidates.length < 2) return centerCue;
  const roots = threadRoots(candidates);
  if (roots.length < 2) return centerCue;
  const activeRect = visibleRect(active);
  if (!activeRect) return centerCue;
  const rects = roots.map(visibleRect).filter(Boolean);
  if (rects.length < 2) return centerCue;
  const bounds = {
    left: Math.min(...rects.map((rect) => rect.left)),
    top: Math.min(...rects.map((rect) => rect.top)),
    right: Math.max(...rects.map((rect) => rect.right)),
    bottom: Math.max(...rects.map((rect) => rect.bottom)),
  };
  const boundsWidth = Math.max(1, bounds.right - bounds.left);
  const boundsHeight = Math.max(1, bounds.bottom - bounds.top);
  const offsetX =
    (activeRect.left + activeRect.width / 2 - (bounds.left + boundsWidth / 2)) / (boundsWidth / 2);
  const offsetY =
    (activeRect.top + activeRect.height / 2 - (bounds.top + boundsHeight / 2)) / (boundsHeight / 2);
  if (Math.abs(offsetX) < 0.01 && Math.abs(offsetY) < 0.01) return centerCue;
  const angle = Math.atan2(offsetY, offsetX);
  const direction =
    Math.abs(offsetX) >= Math.abs(offsetY)
      ? offsetX < 0
        ? 'left'
        : 'right'
      : offsetY < 0
        ? 'top'
        : 'bottom';
  return paneCueForTrack({ direction, angle }, CHIP_HEIGHT);
}

function paneCueForTrack(paneCue, trackHeight = CHIP_HEIGHT) {
  if (paneCue.direction === 'single' || !Number.isFinite(paneCue.angle)) {
    return { direction: 'single', angle: null, x: CHIP_WIDTH / 2, y: trackHeight / 2 };
  }
  const point = capsuleBoundaryPoint(paneCue.angle, CHIP_WIDTH, trackHeight);
  return {
    direction: paneCue.direction,
    angle: paneCue.angle,
    x: point.x,
    y: point.y,
  };
}

function capsuleBoundaryPoint(angle, width, height) {
  const halfWidth = width / 2;
  const halfHeight = height / 2;
  const radius = halfHeight;
  const innerHalfWidth = Math.max(0, halfWidth - radius);
  const cosine = Math.cos(angle);
  const sine = Math.sin(angle);
  let inside = 0;
  let outside = Math.hypot(halfWidth, halfHeight) + radius;
  for (let index = 0; index < 24; index += 1) {
    const distance = (inside + outside) / 2;
    const x = Math.abs(cosine * distance) - innerHalfWidth;
    const y = Math.abs(sine * distance);
    const outsideX = Math.max(x, 0);
    const outsideY = Math.max(y, 0);
    const signedDistance = Math.hypot(outsideX, outsideY) + Math.min(Math.max(x, y), 0) - radius;
    if (signedDistance <= 0) inside = distance;
    else outside = distance;
  }
  return {
    x: Math.round((halfWidth + cosine * inside) * 10) / 10,
    y: Math.round((halfHeight + sine * inside) * 10) / 10,
  };
}

function chatRoot(answer = true) {
  const root = resolveActiveThreadRoot();
  return root && availableTranscriptRoot(root, contextState.activeContext.sessionId, answer);
}

function availableTranscriptRoot(root, session, answer) {
  // An unmarked Markdown editor can hide the adjacent form from composerScope.
  // Do not remember its answer under a temporary pane identity, or authorize a fill there.
  const active = contextState.activeContext;
  if (root === active.paneRoot && session === active.paneKey) {
    const form = adjacentChatForm(root);
    const formId = form?.getAttribute(composerMarker);
    if (
      formId &&
      formId !== session &&
      form.closest(CHAT_BOUNDARY) === root.closest(CHAT_BOUNDARY) &&
      visibleSurface(form)
    )
      return null;
  }
  let previous = lastReadReplies.get(root);
  if (!previous) {
    const form = adjacentChatForm(root, true);
    previous = lastReadReplies.get(form);
    const slot = form && adjacentReplySlots.get(root.parentElement);
    if (!previous && slot && !slot.root.deref()?.isConnected) previous = slot.reply;
  }
  if (!previous) return root;
  const paneId = root.getAttribute('data-thread-id');
  // The annotation on A's old reply can still resolve to A after the verified pane switches to B.
  if (previous.keyed && paneId && paneId !== previous.sessionId) {
    const composerId = adjacentChatForm(root)?.getAttribute(composerMarker);
    if (paneId !== session || (composerId && composerId !== session)) return null;
  }
  if (previous.sessionId === session) return root;
  if (paneId !== session && siblingConversationId(root) !== session) return root;
  // A separately identified composer can accept an answer-independent command during handoff.
  if (
    !answer &&
    (paneId !== session || adjacentChatForm(root)?.getAttribute(composerMarker) === session)
  )
    return root;
  if (retainsPreviousReply(root, previous, session)) return null;
  return root;
}

function elementCenter(rect) {
  if (!rect) return { x: 0, y: 0 };
  return {
    x: rect.left + rect.width / 2,
    y: rect.top + rect.height / 2,
  };
}

function horizontalOverlapRatio(left, right) {
  if (!left || !right) return 0;
  const overlap = Math.max(0, Math.min(left.right, right.right) - Math.max(left.left, right.left));
  return overlap / Math.max(1, Math.min(left.width, right.width));
}

function ignoredComposerContainer(node, targetRoot = null, surface = foregroundSurface()) {
  if (!(node instanceof Element)) return true;
  if (shellState.root?.contains(node) || node.closest(TRANSCRIPT_MARKDOWN) || !visibleSurface(node))
    return true;
  const activeRoot = targetRoot || chatRoot();
  if (
    activeRoot &&
    node.closest(`${TAB},[role="dialog"],dialog`) !==
      activeRoot.closest(`${TAB},[role="dialog"],dialog`)
  )
    return true;
  const allowedDialog =
    surface && activeRoot && surface.thread === activeRoot ? surface.dialog : null;
  if (surface && (!allowedDialog || !allowedDialog.contains(node))) return true;
  const blockedAncestor = node.closest(
    [
      `[${ROOT_ATTR}="true"]`,
      '[data-palboo-dock]',
      '[data-palboo-features-root]',
      '[data-question-transcript]',
      '[data-codex-composer-request-navigation]',
      '[data-codex-composer-request]',
      'nav',
      "[role='dialog']",
      "[aria-modal='true']",
      "[role='menu']",
      "[role='listbox']",
    ].join(','),
  );
  if (blockedAncestor && blockedAncestor !== allowedDialog) return true;

  if (activeRoot?.contains(node)) return false;

  const nodeAside = node.closest('aside');
  if (!nodeAside) return false;

  const activeAside = activeRoot?.closest('aside');
  return !(activeAside && nodeAside === activeAside);
}

function composerCandidateScore(node, rootRect, targetRoot, surface) {
  const rect = visibleRect(node);
  if (!rect || !rootRect) return -Infinity;
  if (rect.width < 120 || rect.height < 20) return -Infinity;
  if (rect.bottom < window.innerHeight * 0.35) return -Infinity;
  if (ignoredComposerContainer(node, targetRoot, surface)) return -Infinity;

  const overlap = horizontalOverlapRatio(rect, rootRect);
  const center = elementCenter(rect);
  const rootCenter = elementCenter(rootRect);
  const centerDrift = Math.abs(center.x - rootCenter.x) / Math.max(1, rootRect.width);
  const centerInsideRoot = center.x >= rootRect.left - 24 && center.x <= rootRect.right + 24;
  if (overlap < 0.45 && !centerInsideRoot) return -Infinity;

  const lowerScreen = rect.bottom / Math.max(1, window.innerHeight);
  const widthMatch =
    Math.min(rect.width, rootRect.width) / Math.max(1, Math.max(rect.width, rootRect.width));
  return overlap * 100 + lowerScreen * 24 + widthMatch * 18 - centerDrift * 48;
}

function mainComposerCandidate(candidates, targetRoot = null) {
  const root = targetRoot || chatRoot();
  const surface = foregroundSurface();
  const rootRect = visibleRect(root);
  const ranked = candidates
    .map((node) => ({ node, score: composerCandidateScore(node, rootRect, root, surface) }))
    .filter((item) => Number.isFinite(item.score))
    .sort((left, right) => right.score - left.score);
  const editable = ranked.filter(({ node }) => node.matches('textarea,[contenteditable="true"]'));
  if (editable.length > 1) {
    const official = editable.filter(({ node }) =>
      node.closest('[data-codex-composer],[data-codex-composer-root],[data-composer-input]'),
    );
    if (official.length) return official.length === 1 ? official[0].node : null;
    const editors = editable.filter(({ node }) => node.matches('.ProseMirror'));
    const legacy = editors.length === 1 ? editors[0].node : null;
    const send = legacy?.nextElementSibling;
    return send?.matches('button,[role="button"]') &&
      sendButtonLabel(buttonLabel(send)) &&
      visibleElement(send)
      ? legacy
      : null;
  }
  if (ranked[0]?.node) return ranked[0].node;

  if (targetRoot || threadRoots().length > 1) return null;

  const fallback = candidates
    .map((node) => ({ node, score: globalComposerCandidateScore(node, root, surface) }))
    .filter((item) => Number.isFinite(item.score))
    .sort((left, right) => right.score - left.score)[0];
  if (fallback?.node) {
    pushDiagnostic('composer:global-fallback', {
      score: fallback.score,
      targetTag: fallback.node.tagName || '',
      targetRole: fallback.node.getAttribute?.('role') || '',
      targetClass: String(fallback.node.className || '').slice(0, 120),
      targetRect: rectSummary(fallback.node),
    });
  }
  return fallback?.node || null;
}

function globalComposerCandidateScore(node, root, surface) {
  const rect = visibleRect(node);
  if (!rect || rect.width < 120 || rect.height < 20) return -Infinity;
  if (rect.bottom < window.innerHeight * 0.35 || ignoredComposerContainer(node, root, surface))
    return -Infinity;

  const label = normalizeText(
    [
      node.getAttribute?.('aria-label'),
      node.getAttribute?.('placeholder'),
      node.getAttribute?.('data-placeholder'),
    ]
      .filter(Boolean)
      .join(' '),
  );
  if (/search|find|查找|搜索/i.test(label)) return -Infinity;

  let score = (rect.bottom / Math.max(1, window.innerHeight)) * 40;
  score += Math.min(rect.width / Math.max(1, window.innerWidth), 1) * 20;
  if (node.matches?.('div.ProseMirror')) score += 160;
  if (node instanceof HTMLTextAreaElement) score += 130;
  if (node.getAttribute?.('role') === 'textbox') score += 90;
  if (node.isContentEditable) score += 70;
  if (/message|prompt|send|ask|消息|输入|提问|发送/i.test(label)) score += 60;
  return score;
}

// 部分宿主将输入框放在消息滚动区旁边；只扩展到恰好包含此聊天的最近父容器。
function composerScope(root, read = queryChatNodes) {
  if (!(root instanceof Element)) return document;
  const selector = '.ProseMirror,[data-codex-composer],textarea';
  let scope = root;
  while (scope && scope !== document.body) {
    if (
      scope !== root &&
      scopedChatNodes(scope, '.thread-scroll-container', false, read).length !== 1
    )
      break;
    if (scopedComposerNodes(scope, selector, read).length) return scope;
    if (
      scope.matches(
        `${TAB},[role="dialog"],dialog,[data-app-shell-main-content-layout],main[data-app-shell-active-page]`,
      )
    )
      break;
    scope = scope.parentElement;
  }
  return root;
}

function composerCandidates(targetRoot = null) {
  const surface = foregroundSurface();
  const scope =
    surface && surface.thread === targetRoot
      ? surface.content || surface.dialog
      : composerScope(targetRoot);
  return Array.from(
    scope.querySelectorAll(
      ['textarea', "[contenteditable='true']", "[role='textbox']", 'div.ProseMirror'].join(','),
    ),
  ).filter((node) => {
    if (!(node instanceof HTMLElement)) return false;
    const rect = node.getBoundingClientRect();
    if (rect.width < 120 || rect.height < 20) return false;
    if (rect.bottom < window.innerHeight * 0.35) return false;
    const owner = threadRootOf(node);
    if (targetRoot && owner && owner !== targetRoot) return false;
    if (ignoredComposerContainer(node, targetRoot, surface)) return false;
    return true;
  });
}

function buttonLabel(node) {
  return normalizeText(
    node.getAttribute('aria-label') || node.getAttribute('title') || node.textContent || '',
  );
}

function sendButtonLabel(label) {
  return /^(send message|send|add to queue|发送消息|发送|提交|加入队列|添加到队列)$/i.test(label);
}

function stopButtonLabel(label) {
  return /^(stop(?: generating| generation| response)?|停止(?:生成|回答|响应)?)$/i.test(label);
}

function iconPathData(node) {
  return Array.from(node.querySelectorAll?.('svg path') || [])
    .map((path) => path.getAttribute('d') || '')
    .join('\n');
}

const stopIconSelector =
  'svg path[d*="H14.25C14.9404 4.5 15.5 5.05964 15.5 5.75V14.25C15.5 14.9404"]';
function stopButton(node) {
  return stopButtonLabel(buttonLabel(node)) || Boolean(node.querySelector(stopIconSelector));
}

function disabledButton(node) {
  return Boolean(
    node.disabled ||
    node.getAttribute('aria-disabled') === 'true' ||
    node.dataset.disabled === 'true',
  );
}

function submitButtonCandidate(button, containerRect) {
  const label = buttonLabel(button);
  if (stopButton(button)) return false;
  if (sendButtonLabel(label)) return true;
  if (label) return false;

  const rect = visibleRect(button);
  if (!rect || !containerRect) return false;
  const className = String(button.className || '');
  const compactIcon =
    rect.width >= 24 && rect.width <= 48 && rect.height >= 24 && rect.height <= 48;
  const composerIcon =
    className.includes('size-token-button-composer') || className.includes('bg-token-foreground');
  const lowerRight =
    rect.left > containerRect.left + containerRect.width * 0.58 &&
    rect.top > containerRect.top + containerRect.height * 0.42;
  return compactIcon && composerIcon && lowerRight;
}

function nearbySubmitButton(target, options = {}) {
  const includeDisabled = options.includeDisabled === true;
  const targetRoot = options.root || threadRootOf(target);
  let current = target?.parentElement || null;
  for (let depth = 0; current && depth < 8; depth += 1, current = current.parentElement) {
    if (current === document.body || current === document.documentElement) break;
    if (shellState.root?.contains(current)) return null;
    if (targetRoot && !targetRoot.contains(current)) break;
    const buttons = Array.from(current.querySelectorAll("button,[role='button']")).filter(
      (node) =>
        node instanceof HTMLElement &&
        !shellState.root?.contains(node) &&
        visibleElement(node) &&
        (includeDisabled || !disabledButton(node)),
    );

    const labeled = buttons.find((button) => sendButtonLabel(buttonLabel(button)));
    if (labeled) return labeled;

    const rect = visibleRect(current);
    if (rect && rect.width > 260 && rect.height > 52) {
      const lowerRight = buttons
        .filter((button) => !stopButton(button))
        .filter((button) => submitButtonCandidate(button, rect))
        .sort((a, b) => b.getBoundingClientRect().right - a.getBoundingClientRect().right);
      if (lowerRight.length) return lowerRight[0];
    }
  }
  return null;
}

function chatBusy(root = null) {
  if (IS_POPOUT) return contextState.scanBusy;
  root ||= chatRoot();
  if (!root) return false;

  // The composer can be a sibling of the transcript. Keep the scope tied to this chat.
  const scope = composerScope(root);
  const buttonSelector = "button,[role='button']";
  const previous = lastStopByRoot.get(root)?.deref();
  if (previous) {
    // The full search admits only descendants of the current scope, never the scope itself.
    if (
      root.isConnected &&
      previous.isConnected &&
      scope.contains(previous.parentNode) &&
      previous.matches(buttonSelector) &&
      stopButton(previous) &&
      !ignoredComposerContainer(previous, root) &&
      visibleElement(previous)
    )
      return true;
    lastStopByRoot.delete(root);
  }

  const iconPresent = scope.querySelector(stopIconSelector);
  const candidates = Array.from(scope.querySelectorAll(buttonSelector)).filter(
    (button) =>
      stopButtonLabel(buttonLabel(button)) ||
      (iconPresent && button.querySelector(stopIconSelector)),
  );
  if (!candidates.length) return false;
  const surface = foregroundSurface();
  const stop = candidates.find(
    (node) => !ignoredComposerContainer(node, root, surface) && visibleElement(node),
  );
  if (stop) lastStopByRoot.set(root, new WeakRef(stop));
  return Boolean(stop);
}

function setScanStatus(status, details = {}) {
  const key = `${status}:${JSON.stringify(details)}`;
  contextState.scanStatus = status;
  contextState.scanBusy = status === 'manual-refresh-busy' || Boolean(details.busy);
  if (contextState.lastScanStatus === key) return false;
  contextState.lastScanStatus = key;
  pushDiagnostic(`scan:${status}`, details);
  return true;
}

function composerBusy(target, options = {}) {
  const targetRoot = options.root || threadRootOf(target);
  let hasStopButton = false;
  let current = target?.parentElement || null;
  for (let depth = 0; current && depth < 8; depth += 1, current = current.parentElement) {
    if (current === document.body || current === document.documentElement) break;
    if (shellState.root?.contains(current)) return false;
    if (targetRoot && !targetRoot.contains(current)) break;
    const buttons = Array.from(current.querySelectorAll("button,[role='button']")).filter(
      (node) => node instanceof HTMLElement && visibleElement(node),
    );
    if (buttons.some((node) => !disabledButton(node) && sendButtonLabel(buttonLabel(node))))
      return false;
    if (buttons.some((node) => stopButton(node))) hasStopButton = true;
  }
  return hasStopButton;
}

function messageCandidates(root = chatRoot()) {
  if (!root) return [];

  const selectors = [
    '[data-message-author-role]',
    '[data-thread-find-target]',
    "[data-testid*='message' i]",
    "[data-test-id*='message' i]",
    'article',
  ].join(',');

  return Array.from(root.querySelectorAll(selectors))
    .map((node) => ({
      node,
      role: roleFromElement(node),
      text: elementText(node),
    }))
    .filter((item) => item.text.length > 8);
}

function actionButton(node) {
  const label = normalizeText(node.getAttribute('aria-label') || node.textContent || '');
  return /^(复制|喜欢|不喜欢|评价回复|反馈$|朗读|更多操作|从此处开始分叉|挂钩|copy|like|dislike|rate (?:this )?(?:response|reply)|give feedback|feedback$|read aloud|more actions|fork)/i.test(
    label,
  );
}

function assistantBubbleCandidates(root = chatRoot()) {
  if (!root) return [];

  return Array.from(root.querySelectorAll('.group.flex.min-w-0.flex-col'))
    .filter((node) => {
      if (!(node instanceof HTMLElement)) return false;
      if (shellState.root?.contains(node)) return false;
      if (node.classList.contains('items-end')) return false;
      const text = directText(node);
      if (text.length < 24) return false;
      return true;
    })
    .map((node) => ({
      node,
      role: 'assistant',
      text: elementText(node),
    }));
}

function labeledMessageContainer(turn, role, speakers = null) {
  if (!(turn instanceof Element)) return null;
  speakers ??= readTurnSpeakers(turn, legacyMessageLabelRole);
  for (let index = speakers.length - 1; index >= 0; index -= 1) {
    const { label, role: speaker } = speakers[index];
    if (speaker !== role || !label.classList.contains('sr-only')) continue;
    const container = label.parentElement;
    if (!(container instanceof Element)) continue;
    if (container === turn && label.hasAttribute('data-conversation-role')) break;
    if (role === 'user' && !container.classList.contains('items-end')) continue;
    if (role === 'assistant' && !container.classList.contains('group')) continue;
    return containsOtherSpeaker(container, role, speakers) ? null : container;
  }
  return explicitMessageContainer(turn, role, speakers);
}

function labeledMessageText(container) {
  if (!(container instanceof Element)) return '';
  const clone = stripOwnUi(container.cloneNode(true));
  const excluded = [...clone.querySelectorAll(`${SPEAKER_LABEL},button,[role='button'],svg`)];
  const labels = excluded.filter((node) => node.tagName === 'H4');
  nestedSpeakerTurns(clone, labels).forEach((turn) => turn.remove());
  excluded.forEach((node) => node.remove());
  return normalizeText(clone.textContent || '');
}

function conversationTurn(turn) {
  if (!(turn instanceof Element)) return null;
  const turnKey = normalizeText(turn.getAttribute('data-content-search-turn-key') || '');
  const speakers = readTurnSpeakers(turn, legacyMessageLabelRole);
  const userNode = labeledMessageContainer(turn, 'user', speakers);
  const assistantNode = labeledMessageContainer(turn, 'assistant', speakers);
  const userText = labeledMessageText(userNode);
  const assistantText = labeledMessageText(assistantNode);
  return {
    node: turn,
    turnKey,
    userText,
    assistantMounted: Boolean(assistantNode),
    assistantMessage:
      assistantText.length > 8
        ? {
            node: assistantNode,
            role: 'assistant',
            text: assistantText,
            turnKey,
          }
        : null,
  };
}

function conversationTurnElements(root = chatRoot()) {
  // 云端普通 div 与本地 contents 共用身份；正文子单元可能重复 key，
  // 只接受拥有角色标签的最近轮次，不把代码块/段落当成另一条回复。
  return Array.from(root?.querySelectorAll(CONVERSATION_TURN_SELECTOR) || []).filter((turn) => {
    const speakers = readTurnSpeakers(turn, legacyMessageLabelRole);
    return speakers.some(({ label, role }) => isTurnSpeaker(label, role));
  });
}

function nextLatestTurnAnchor(previous, turns, sessionId, root = chatRoot()) {
  const sameSession = Boolean(sessionId) && previous?.sessionId === sessionId;
  // turnKey 包含随机 UUID，只能校验身份；querySelectorAll 已按聊天中的 DOM 顺序返回。
  const mounted = turns.findLast((turn) => turn?.turnKey);
  if (!mounted) return sameSession ? previous : null;
  const previousTurnKeys = (sameSession && previous.previousTurnKeys) || new Set();
  const latestStillMounted = sameSession && turns.some((turn) => turn.turnKey === previous.turnKey);
  // 最新轮次卸载后，已确认在它之前的历史轮次不能接管缓存；重挂载也按 ID 保留关系。
  if (sameSession && !latestStillMounted && previousTurnKeys.has(mounted.turnKey)) {
    turns.forEach((turn) => {
      if (turn.turnKey) previousTurnKeys.add(turn.turnKey);
    });
    return { ...previous, previousTurnKeys };
  }
  if (sameSession && !latestStillMounted && previous.turnNode !== mounted.node) {
    // 没有共同轮次的窗口可能是刚上翻加载的旧历史；到聊天末尾才接纳未知轮次。
    if (!root || root.scrollTop + root.clientHeight < root.scrollHeight - 2) return previous;
  }

  if (sameSession && previous.turnKey !== mounted.turnKey) previousTurnKeys.add(previous.turnKey);
  turns.forEach((turn) => {
    if (turn.turnKey && turn !== mounted) previousTurnKeys.add(turn.turnKey);
  });
  previousTurnKeys.delete(mounted.turnKey);

  const sameTurn = sameSession && previous?.turnKey === mounted.turnKey;
  const assistant = mounted.assistantMessage;
  return {
    sessionId,
    turnKey: mounted.turnKey,
    previousTurnKeys,
    userText: mounted.userText || (sameTurn ? previous.userText : ''),
    // An empty mounted answer invalidates old text; only virtualized/unmounted content keeps its anchor.
    assistantText:
      assistant?.text || (sameTurn && !mounted.assistantMounted ? previous.assistantText : ''),
    turnNode: mounted.node || (sameTurn ? previous.turnNode : null),
    assistantNode:
      assistant?.node || (sameTurn && !mounted.assistantMounted ? previous.assistantNode : null),
  };
}

function assistantMessageFromTurnAnchor(anchor) {
  if (!anchor?.assistantText || anchor.assistantText.length <= 8) return null;
  return {
    node: anchor.assistantNode,
    role: 'assistant',
    text: anchor.assistantText,
    turnKey: anchor.turnKey,
    userText: anchor.userText,
    turnNode: anchor.turnNode,
  };
}

function latestConversationTurn() {
  const root = chatRoot();
  return updateMountedTurnAnchor(root, conversationTurnElements(root), true);
}

// 虚拟滚动需要已挂载轮次的顺序；只有最后一个有效候选可能提供新的问答正文。
function updateMountedTurnAnchor(root, nodes, readText) {
  if (!root) return null;
  const turns = nodes.map((node) => ({
    node,
    turnKey: normalizeText(node.getAttribute('data-content-search-turn-key') || ''),
  }));
  const latest = readText && turns.findLast((turn) => turn.turnKey);
  if (latest) Object.assign(latest, conversationTurn(latest.node));
  contextState.latestTurnAnchor = nextLatestTurnAnchor(
    contextState.latestTurnAnchor,
    turns,
    contextState.activeContext.sessionId,
    root,
  );
  const anchor = contextState.latestTurnAnchor;
  if (
    latest &&
    anchor?.sessionId &&
    anchor.turnNode === latest.node &&
    anchor.assistantNode?.isConnected &&
    anchor.assistantText
  ) {
    const form = adjacentChatForm(root, true);
    const keyed = root.getAttribute('data-thread-id') === anchor.sessionId;
    const previous = lastReadReplies.get(root);
    const witness = {
      keyed,
      // The anchor already recorded these keys while resolving the latest mounted turn.
      historyKeys: keyed ? anchor.previousTurnKeys : null,
      history: form?.hasAttribute(composerMarker)
        ? retainedHistoryRows(
            nodes,
            previous?.sessionId === anchor.sessionId ? previous.history : null,
          )
        : null,
      sessionId: anchor.sessionId,
      rawKey: anchor.turnNode.getAttribute('data-content-search-turn-key'),
      assistantText: anchor.assistantText,
    };
    lastReadReplies.set(root, witness);
    if (form) {
      lastReadReplies.set(form, witness);
      const slot = adjacentReplySlots.get(root.parentElement);
      if (slot?.root.deref() === root) slot.reply = witness;
      else adjacentReplySlots.set(root.parentElement, { root: new WeakRef(root), reply: witness });
    }
  }
  return anchor;
}

function latestMessageByDocumentOrder(candidates) {
  return (
    candidates
      .filter((item) => item?.node instanceof Node && item.text?.length > 8)
      .sort((left, right) => {
        if (left.node === right.node) return 0;
        const position = left.node.compareDocumentPosition(right.node);
        if (position & Node.DOCUMENT_POSITION_FOLLOWING) return -1;
        if (position & Node.DOCUMENT_POSITION_PRECEDING) return 1;
        if (left.node.contains(right.node)) return -1;
        if (right.node.contains(left.node)) return 1;
        return 0;
      })
      .at(-1) || null
  );
}

export const MAX_ACTION_ROW_HEIGHT = 96;

function nativeActionRowForMessage(root) {
  const belongs = messageNodeFilter(root);
  const ownAction = (button) => belongs(button) && actionButton(button);
  const buttons = Array.from(root.querySelectorAll("button,[role='button']")).filter(ownAction);
  for (const button of buttons) {
    let current = button.parentElement;
    for (let depth = 0; current && depth < 5; depth += 1, current = current.parentElement) {
      const rect = visibleRect(current);
      if (!rect || rect.height > MAX_ACTION_ROW_HEIGHT) continue;
      const count = Array.from(current.querySelectorAll("button,[role='button']")).filter(
        ownAction,
      ).length;
      if (count >= 3) return current;
    }
  }
  return null;
}

function actionRowForMessage(root) {
  return nativeActionRowForMessage(root) || siblingReplyActionRow(root, nativeActionRowForMessage);
}

function assistantContainerForActionRow(actionRow) {
  let current = actionRow?.parentElement;

  for (let depth = 0; current && depth < 7; depth += 1, current = current.parentElement) {
    const text = directText(current);
    if (text.length < 24) continue;
    if (!actionRowForMessage(current)) continue;
    return current;
  }

  return null;
}

function allActionRows(root = chatRoot()) {
  if (!root) return [];

  const rows = [];
  const seen = new Set();
  const buttons = Array.from(root.querySelectorAll("button,[role='button']")).filter(actionButton);

  for (const button of buttons) {
    let current = button.parentElement;
    for (let depth = 0; current && depth < 5; depth += 1, current = current.parentElement) {
      if (seen.has(current)) continue;
      if (!visibleElement(current)) continue;
      const rect = visibleRect(current);
      if (!rect || rect.height > MAX_ACTION_ROW_HEIGHT) continue;
      const count = Array.from(current.querySelectorAll("button,[role='button']")).filter(
        actionButton,
      ).length;
      if (count < 3) continue;
      seen.add(current);
      rows.push(current);
      break;
    }
  }

  return rows;
}

function findLatestAssistantMessage(root = chatRoot(), turns = conversationTurnElements(root)) {
  if (turns.length || contextState.latestTurnAnchor) {
    return assistantMessageFromTurnAnchor(updateMountedTurnAnchor(root, turns, true));
  }

  const candidates = [];
  const rows = allActionRows(root);
  for (let index = 0; index < rows.length; index += 1) {
    const node = assistantContainerForActionRow(rows[index]);
    const text = elementText(node);
    if (text.length > 8) candidates.push({ node, role: 'assistant', text });
  }

  candidates.push(...messageCandidates(root).filter((item) => item.role === 'assistant'));
  candidates.push(...assistantBubbleCandidates(root));
  return latestMessageByDocumentOrder(candidates);
}

// 本地问答可在整轮虚拟卸载时存在；页面节点只用于该轮的标题增补及点击定位。
function findWorkAssistantMessage(root = chatRoot(), turns = undefined) {
  const exchange = localWork.peek(root, contextState.activeContext.sessionId);
  if (exchange === undefined) return findLatestAssistantMessage(root, turns);
  if (!exchange || exchange.busy) return null;
  const selector = `[data-content-search-turn-key="${CSS.escape(exchange.turnKey)}"]`;
  const replies = Array.from(root.querySelectorAll(selector))
    .map((turn) => labeledMessageContainer(turn, 'assistant'))
    .filter(
      (reply) =>
        reply?.closest(CONVERSATION_TURN_SELECTOR)?.getAttribute('data-content-search-turn-key') ===
        exchange.turnKey,
    );
  const unique = [...new Set(replies)];
  return {
    ...exchange,
    outlineSource: exchange,
    node: unique.length === 1 ? unique[0] : null,
    role: 'assistant',
  };
}

function prepareWorkExchange(fresh = false, root = chatRoot()) {
  return localWork.prepare(root, contextState.activeContext.sessionId, fresh);
}

function workAnswerComplete(message, root = chatRoot()) {
  if (!message) return false;
  if (message.markdown) return true;
  const node = message.node;
  if (
    !node?.isConnected ||
    !root?.contains(node) ||
    localWork.isLocal(root, contextState.activeContext.sessionId)
  )
    return false;

  // 云端及旧宿主用同一条答复的原生操作栏作为完成证据。代码块里的复制控件属于正文。
  const row = actionRowForMessage(node);
  if (!row || row.closest(TRANSCRIPT_MARKDOWN + ',.markdown,[data-markdown-text-style]'))
    return false;
  if (message.turnKey) return node.closest(CONVERSATION_TURN_SELECTOR) === message.turnNode;

  const userMessages = root.querySelectorAll(
    '[data-message-author-role="user"],[data-conversation-role="user"]',
  );
  return ![...userMessages].some(
    (user) => node.compareDocumentPosition(user) & Node.DOCUMENT_POSITION_FOLLOWING,
  );
}

// 新回答生成时保留已完成问答供只读旁路分析，不采集未完成的输出。
function terminologyExchange() {
  const root = chatRoot();
  const turns = conversationTurnElements(root);
  const busy = chatBusy(root);
  const newest = updateMountedTurnAnchor(root, turns, true);
  const completed = [];
  for (let i = turns.length - 1; i >= 0 && completed.length < 3; i--) {
    const node = turns[i];
    if (
      busy &&
      normalizeText(node.getAttribute('data-content-search-turn-key')) === newest?.turnKey
    )
      continue;
    const turn = conversationTurn(node);
    if (turn?.assistantMessage) completed.unshift(turn);
  }
  if (completed.length)
    return {
      turnKeys: completed.map((turn) => turn.turnKey),
      question: completed
        .map((turn) => turn.userText)
        .filter(Boolean)
        .join('\n\n'),
      answer: completed.map((turn) => turn.assistantMessage.text).join('\n\n'),
      complete: true,
    };
  if (busy) return null;
  const message = findLatestAssistantMessage(root, turns);
  return message?.text
    ? {
        turnKeys: [assistantMessageId(message)],
        question: findPreviousUserText(message),
        answer: message.text,
        complete: true,
      }
    : null;
}

function findPreviousUserText(message) {
  const snapshotUserText = normalizeText(message?.userText || '');
  if (snapshotUserText) return snapshotUserText;

  const assistantNode = message?.node || message;
  const turn = assistantNode?.closest?.(CONVERSATION_TURN_SELECTOR);
  const turnUserText = conversationTurn(turn)?.userText || '';
  if (turnUserText) return turnUserText;

  const candidates = messageCandidates();
  const before = candidates.filter((item) => {
    if (item.node === assistantNode) return false;
    if (!(item.node instanceof Node) || !(assistantNode instanceof Node)) return false;
    return Boolean(
      item.node.compareDocumentPosition(assistantNode) & Node.DOCUMENT_POSITION_FOLLOWING,
    );
  });

  for (let cursor = before.length - 1; cursor >= 0; cursor -= 1) {
    const item = before[cursor];
    if (item.role === 'user') return normalizeText(item.text);
    if (/^(user|you)\b/i.test(item.text)) return normalizeText(item.text);
  }
  return '';
}

export {
  availableTranscriptRoot,
  replacementSessionHint,
  nextLatestTurnAnchor,
  assistantMessageFromTurnAnchor,
  labeledMessageText,
  actionRowForMessage,
  bindingSourceReady,
  chatBindingStatus,
  changeChatBinding,
  activePaneCue,
  assistantMessageId,
  buttonLabel,
  capsuleBoundaryPoint,
  chatBusy,
  chatRoot,
  composerBusy,
  composerCandidates,
  contextMatches,
  contextSnapshot,
  conversationTurn,
  conversationTurnElements,
  disabledButton,
  findLatestAssistantMessage,
  findWorkAssistantMessage,
  workAnswerComplete,
  prepareWorkExchange,
  terminologyExchange,
  findPreviousUserText,
  iconPathData,
  installContextTracking,
  labeledMessageContainer,
  latestConversationTurn,
  updateMountedTurnAnchor,
  mainChatSessionId,
  mainComposerCandidate,
  nearbySubmitButton,
  paneCueForTrack,
  removeContextTracking,
  rootForContext,
  setScanStatus,
};
