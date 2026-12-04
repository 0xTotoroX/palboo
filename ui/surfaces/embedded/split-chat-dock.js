/* [INPUT]: Visible main chat and active chat or browser tab in the same native flex row.
 * [OUTPUT]: One trailing dock host and reversible proportional sizing for the chat and the right pane.
 * [POS]: Layout only; the active conversation is still selected by page-context.
 * [PROTOCOL]: Keep embedded/AGENTS.md in sync. */
import {
  TAB,
  contentKind,
  isBrowserTab,
  splitMainChat,
  visibleSurface,
} from '../../codex/page-context.js';

export function splitChatHost(recent) {
  const tabs = [...document.querySelectorAll(TAB)].filter(visibleSurface);
  if (tabs.length !== 1) return null;
  const tab = tabs[0];
  const browser = isBrowserTab(tab);
  const tabKind = browser ? null : contentKind(tab);
  // The native side-chat shell can appear a frame before its composer.
  if (!browser && !tabKind && !tab.matches('[data-tab-id^="sidechat:"]')) return null;
  const host = splitMainChat(tab);
  if (host && tabKind && recent && host.peer.contains(recent)) host.kind = tabKind;
  return host;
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
