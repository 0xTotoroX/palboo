/* [INPUT]: Visible main chat and active chat tab in the same native flex row.
 * [OUTPUT]: One trailing dock host and reversible proportional sizing for the two chats.
 * [POS]: Layout only; the active conversation is still selected by page-context.
 * [PROTOCOL]: Keep embedded/AGENTS.md in sync. */
import { MAIN_CONTENT, TAB, contentKind, visibleSurface } from '../../codex/page-context.js';

export function splitChatHost(recent) {
  const tabs = [...document.querySelectorAll(TAB)].filter(visibleSurface);
  if (tabs.length !== 1) return null;
  const tab = tabs[0];
  const tabKind = contentKind(tab);
  if (!tabKind) return null;
  for (const content of document.querySelectorAll(MAIN_CONTENT)) {
    if (content.closest(TAB) || content.contains(tab) || !visibleSurface(content)) continue;
    const row = content.parentElement;
    const style = getComputedStyle(row);
    if (style.display !== 'flex' || style.flexDirection !== 'row' || !row.contains(tab)) continue;
    const peer = [...row.children].find((child) => child.contains(tab));
    if (!peer || peer.getBoundingClientRect().left < content.getBoundingClientRect().right - 2)
      continue;
    const kind = contentKind(content);
    if (kind) return { row, content, peer, kind: recent && peer.contains(recent) ? tabKind : kind };
  }
  return null;
}

// The native trailing pane often has an explicit width and a second fixed-width
// frame inside it. Let flexbox deduct the dock proportionally from both chats.
export function sizeSplitChats(host) {
  const { content, peer } = host;
  const style = getComputedStyle(peer);
  const basis =
    style.flexBasis === 'auto'
      ? peer.computedStyleMap?.().get('width')?.toString() || peer.style.width || 'auto'
      : style.flexBasis;
  const property = '--palboo-peer-basis';
  if (style.flexGrow === '0' && basis !== 'auto' && CSS.supports('flex-basis', basis)) {
    if (content.style.getPropertyValue(property) !== basis)
      content.style.setProperty(property, basis);
  } else if (content.style.getPropertyValue(property)) {
    content.style.removeProperty(property);
  }
}

export function clearSplitChatHost({ row, content, peer }) {
  row.removeAttribute('data-palboo-split-row');
  content.removeAttribute('data-palboo-split-main');
  content.style.removeProperty('--palboo-peer-basis');
  peer.removeAttribute('data-palboo-split-peer');
}
