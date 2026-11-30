/* [INPUT]: Ordinary Chat webview DOM, stable conversation route and shared latest-turn cache.
 * [OUTPUT]: Read-only Chat outline context. Validate the address against annotations in the active transcript. Index its role owners in DOM order and only extract the latest candidate body. Identify the visible stop control for streaming.
 * [POS]: Embedded Chat web adapter sharing message-dom with App Chat. No composer, model or host bridge operations.
 * [PROTOCOL]: 变更时更新此头部，然后检查 AGENTS.md。 */
import {
  actionRowForMessage,
  assistantMessageFromTurnAnchor,
  labeledMessageText,
  nextLatestTurnAnchor,
} from './context.js';
import { readTranscriptMarker, transcriptNodeFilter, visibleSurface } from './page-context.js';
import { explicitMessageContainer as messageContainer, readTurnSpeakers } from './message-dom.js';

const TURN = '[data-content-search-turn-key]';
const ROLE = 'h4[data-conversation-role]';

export function chatConversationId() {
  return location.pathname.match(/(?:^|\/)c\/([^/]+)\/?$/)?.[1] || '';
}

const conversationAttribute = 'data-response-annotation-conversation';
const annotation = (node) => node.getAttribute(conversationAttribute);

function conflictingChatRoute(current, root) {
  const thread = root.getAttribute('data-thread-id');
  const marked = annotation(root);
  if ((thread && thread !== current) || (marked && marked !== current)) return true;
  const different = `[${conversationAttribute}]:not([${conversationAttribute}=""]):not([${conversationAttribute}="${CSS.escape(current)}"])`;
  return Boolean(readTranscriptMarker(root, different, annotation));
}

export function chatRouteOwnership(current, root) {
  if (!root || !current) return 'unknown';
  if (conflictingChatRoute(current, root)) return 'conflict';
  const matches = `[${conversationAttribute}="${CSS.escape(current)}"]`;
  return annotation(root) === current || readTranscriptMarker(root, matches, annotation)
    ? 'confirmed'
    : 'unknown';
}

function chatRoot() {
  const roots = [...document.querySelectorAll('.thread-scroll-container')].filter(visibleSurface);
  return roots.length === 1 ? roots[0] : null;
}

function turnElements(root = chatRoot(), speakersByTurn = new Map()) {
  if (!root) return [];
  const belongs = transcriptNodeFilter(root);
  for (const label of root.querySelectorAll(ROLE)) {
    if (!belongs(label)) continue;
    const turn = label.closest(TURN);
    if (!turn) continue;
    let speakers = speakersByTurn.get(turn);
    if (!speakers) {
      speakers = [];
      speakersByTurn.set(turn, speakers);
    }
    speakers.push({ label, role: label.getAttribute('data-conversation-role') });
  }
  const turns = [...root.querySelectorAll(TURN)].filter((node) => speakersByTurn.has(node));
  const seen = new Set();
  const duplicates = new Set();
  for (const turn of turns) {
    const key = turn.getAttribute('data-content-search-turn-key');
    if (seen.has(key)) duplicates.add(key);
    seen.add(key);
  }
  return turns.filter((turn) => {
    const key = turn.getAttribute('data-content-search-turn-key');
    return key && !duplicates.has(key);
  });
}

function chatSpeakers(turn, root = turn?.closest('.thread-scroll-container')) {
  if (!root) return [];
  const belongs = transcriptNodeFilter(root);
  return readTurnSpeakers(turn).filter(({ label }) => belongs(label));
}

function conversationTurn(node, root = chatRoot(), speakers = null) {
  if (!root) return null;
  if (!transcriptNodeFilter(root)(node)) return null;
  const turnKey = node.getAttribute('data-content-search-turn-key');
  speakers ??= chatSpeakers(node, root);
  const assistant = messageContainer(node, 'assistant', speakers);
  const text = labeledMessageText(assistant);
  return {
    node,
    turnKey,
    userText: labeledMessageText(messageContainer(node, 'user', speakers)),
    assistantMounted: Boolean(assistant),
    assistantMessage:
      text.length > 8 ? { node: assistant, role: 'assistant', text, turnKey } : null,
  };
}

function visibleStopButton() {
  return [
    ...document.querySelectorAll('button[aria-label^="stop" i],button[aria-label^="停止"]'),
  ].find(
    (button) =>
      /^(停止(?:生成|回答|响应|流式传输)?|Stop(?: generating| generation| response| streaming)?)$/i.test(
        button.getAttribute('aria-label') || '',
      ) && button.getBoundingClientRect().width > 0,
  );
}

export function createChatContext(isActive) {
  const contextState = { latestTurnAnchor: null, chatBinding: { mode: 'follow' } };
  let sessionId = '';
  let generation = 0;
  const latestConversationTurn = (
    root = chatRoot(),
    nodes = turnElements(root),
    speakersByTurn = null,
  ) => {
    if (sessionId !== chatConversationId()) {
      sessionId = chatConversationId();
      generation += 1;
      contextState.latestTurnAnchor = null;
    }
    // 历史轮次只参与顺序和身份核验，正文只需读取末轮。
    const turns = nodes.map((node) => ({
      node,
      turnKey: node.getAttribute('data-content-search-turn-key'),
    }));
    const last = turns.at(-1);
    if (last)
      Object.assign(last, conversationTurn(last.node, root, speakersByTurn?.get(last.node)));
    contextState.latestTurnAnchor = nextLatestTurnAnchor(
      contextState.latestTurnAnchor,
      turns,
      sessionId,
      root,
    );
    return contextState.latestTurnAnchor;
  };
  const findLatestAssistantMessage = () => assistantMessageFromTurnAnchor(latestConversationTurn());
  const assistantMessageId = (message) => (message?.turnKey ? `turn:${message.turnKey}` : '');
  const contextSnapshot = () => {
    const latest = latestConversationTurn();
    return {
      runtimeGeneration: 1,
      generation,
      paneKey: 'chat',
      sessionId,
      assistantMessageId: latest?.turnKey ? `turn:${latest.turnKey}` : '',
    };
  };
  const bindingSourceReady = (root = chatRoot()) => {
    const current = chatConversationId();
    return Boolean(isActive() && current && root && !conflictingChatRoute(current, root));
  };
  return {
    contextState,
    chatRoot,
    bindingSourceReady,
    latestConversationTurn,
    findLatestAssistantMessage,
    assistantMessageId,
    contextSnapshot,
    contextMatches: (snapshot, { answer = true } = {}) => {
      const current = contextSnapshot();
      return Boolean(
        bindingSourceReady() &&
        snapshot &&
        snapshot.sessionId === current.sessionId &&
        snapshot.generation === current.generation &&
        (!answer || snapshot.assistantMessageId === current.assistantMessageId),
      );
    },
    conversationTurn,
    conversationTurnElements: turnElements,
    labeledMessageContainer: (turn, role, speakers) =>
      messageContainer(turn, role, speakers ?? chatSpeakers(turn)),
    actionRowForMessage,
    visibleStopButton,
    chatBusy: () => Boolean(visibleStopButton()),
    CONVERSATION_TURN_SELECTOR: TURN,
  };
}
