/* [INPUT]: Explicit Chat role labels and a native action-row reader.
 * [OUTPUT]: Single-speaker containers scoped to the owning turn, sibling reply controls, and draft/text mutation predicates.
 * [POS]: Shared DOM boundary for App Chat and embedded Chat; no runtime, route or composer state.
 * [PROTOCOL]: 变更时更新此头部，然后检查 AGENTS.md。 */
import { CONVERSATION_TURN_SELECTOR as TURN } from '../shared/constants.js';
import { normalizeText } from '../shared/text.js';

export function textMutation(record) {
  return (
    record.type === 'characterData' ||
    (record.type === 'childList' &&
      [...record.addedNodes, ...record.removedNodes].every(
        (node) => node.nodeType === Node.TEXT_NODE,
      ))
  );
}

function plainDraftNode(node) {
  if (node.nodeType === Node.TEXT_NODE) return true;
  return (
    node instanceof Element &&
    node.matches('p,div,br') &&
    !node.hasAttributes() &&
    [...node.childNodes].every(plainDraftNode)
  );
}

// Typing can change the draft without changing any answer, action row or composer identity.
export function composerDraftText(target, record) {
  return Boolean(
    target?.closest(
      '.ProseMirror[contenteditable="true"],[data-codex-composer][contenteditable="true"]',
    ) &&
    !target.closest(`${TURN},button,[role="button"]`) &&
    (record.type === 'characterData' ||
      (record.type === 'childList' &&
        [...record.addedNodes, ...record.removedNodes].every(plainDraftNode))),
  );
}

const ROLE = 'h4[data-conversation-role]';
export const SPEAKER_LABEL = `${ROLE},h4.sr-only`;

export function legacyMessageLabelRole(label) {
  // 打印专用的隐藏名称不能拼进旧版角色标签（例如「ChatGPT 说：ChatGPT」）。
  const readable = /** @type {Element} */ (label.cloneNode(true));
  readable
    .querySelectorAll('[aria-hidden="true"],[hidden],.hidden')
    .forEach((node) => node.remove());
  const text = normalizeText(readable.textContent || '');
  if (/^(你说|you said|user)\s*[:：]?$/i.test(text)) return 'user';
  if (/^(ChatGPT|assistant|codex)(?:\s+说|\s+said)?\s*[:：]?$/i.test(text)) return 'assistant';
  return '';
}

export function isTurnSpeaker(label, role) {
  return (
    (role === 'user' || role === 'assistant') &&
    (label.hasAttribute('data-conversation-role') ||
      label.parentElement.classList.contains(role === 'user' ? 'items-end' : 'group'))
  );
}

// A search key also occurs on headings, text fragments and control rows. Only the
// nearest keyed ancestor of a speaker label owns that message, regardless of the key string.
export function nestedSpeakerTurns(root, labels = root.querySelectorAll(SPEAKER_LABEL)) {
  const turns = new Set();
  for (const label of labels) {
    const turn = label.closest(TURN);
    if (!turn || turn === root || !root.contains(turn) || turns.has(turn)) continue;
    const role = label.getAttribute('data-conversation-role') ?? legacyMessageLabelRole(label);
    if (isTurnSpeaker(label, role)) turns.add(turn);
  }
  return [...turns];
}

export function messageNodeFilter(root) {
  let nested;
  return (node) => {
    const marker = node.closest(TURN);
    if (marker === root || !root.contains(marker)) return true;
    nested ??= nestedSpeakerTurns(root);
    return !nested.some((turn) => turn.contains(node));
  };
}

// Read only the role markers once. Nested turns own their own labels.
export function readTurnSpeakers(turn, legacyRole = null) {
  const markers = turn.querySelectorAll(legacyRole ? SPEAKER_LABEL : ROLE);
  const labels = [];
  for (const label of markers) {
    if (label.closest(TURN) !== turn) continue;
    const explicit = label.getAttribute('data-conversation-role');
    const role = explicit ?? legacyRole?.(label);
    if (explicit !== null || role) labels.push({ label, role });
  }
  return labels;
}

export function containsOtherSpeaker(container, role, speakers) {
  return speakers.some((other) => other.role !== role && container.contains(other.label));
}

export function explicitMessageContainer(turn, role, speakers = null) {
  if (!(turn instanceof Element)) return null;
  speakers ??= readTurnSpeakers(turn);
  const matches = speakers.filter(
    (speaker) => speaker.role === role && speaker.label.hasAttribute('data-conversation-role'),
  );
  if (matches.length !== 1) return null;
  let node = matches[0].label.parentElement;
  if (containsOtherSpeaker(node, role, speakers)) return null;
  if (role === 'user') return node;
  if (role !== 'assistant') return null;
  // Include the answer body up to, but never across, a shared speaker boundary.
  while (node !== turn && node.parentElement !== turn) {
    const parent = node.parentElement;
    if (containsOtherSpeaker(parent, role, speakers)) break;
    node = parent;
  }
  return node;
}

export function siblingReplyActionRow(message, nativeActionRow) {
  if (!(message instanceof Element)) return null;
  const turn = message.closest(TURN);
  if (!turn) return null;
  const belongs = messageNodeFilter(turn);
  const rows = [...turn.querySelectorAll('.turn-action-controls')]
    .filter(
      (row) =>
        belongs(row) &&
        (message.contains(row) ||
          Boolean(message.compareDocumentPosition(row) & Node.DOCUMENT_POSITION_FOLLOWING)),
    )
    .map(nativeActionRow)
    .filter(Boolean);
  return rows.length === 1 ? rows[0] : null;
}
