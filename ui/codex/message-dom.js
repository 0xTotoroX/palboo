/* [INPUT]: Explicit Chat role labels and a native action-row reader.
 * [OUTPUT]: Answer-only containers, sibling reply controls, and draft/text mutation predicates.
 * [POS]: Shared DOM boundary for App Chat and embedded Chat; no runtime, route or composer state.
 * [PROTOCOL]: 变更时更新此头部，然后检查 AGENTS.md。 */
import { CONVERSATION_TURN_SELECTOR as TURN } from '../shared/constants.js';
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

export function explicitMessageContainer(turn, role) {
  if (!(turn instanceof Element)) return null;
  const labels = [...turn.querySelectorAll(ROLE)].filter(
    (node) => node.getAttribute('data-conversation-role') === role && node.closest(TURN) === turn,
  );
  if (labels.length !== 1) return null;
  const label = labels[0];
  // A label directly on a turn has no narrower speaker container. Never escape
  // the turn or treat both speakers' combined text as one answer.
  if (label.parentElement === turn) {
    const mixed = [...turn.querySelectorAll(ROLE)].some(
      (node) => node.closest(TURN) === turn && node.getAttribute('data-conversation-role') !== role,
    );
    return mixed ? null : turn;
  }
  if (role === 'user') return label.parentElement;
  if (role !== 'assistant') return null;
  // Chat can put both speakers inside one group and controls outside the answer.
  // Stop before the shared parent so user headings never become answer entries.
  let node = label.parentElement;
  while (node.parentElement && node.parentElement !== turn) {
    const parent = node.parentElement;
    if (parent.querySelector(`${ROLE}[data-conversation-role="user"]`)) break;
    node = parent;
  }
  return node;
}

export function siblingReplyActionRow(message, nativeActionRow) {
  if (!(message instanceof Element)) return null;
  const turn = message.closest(TURN);
  const rows = [...(turn?.querySelectorAll('.turn-action-controls') || [])]
    .filter(
      (row) =>
        row.closest(TURN) === turn &&
        (message.contains(row) ||
          Boolean(message.compareDocumentPosition(row) & Node.DOCUMENT_POSITION_FOLLOWING)),
    )
    .map(nativeActionRow)
    .filter(Boolean);
  return rows.length === 1 ? rows[0] : null;
}
