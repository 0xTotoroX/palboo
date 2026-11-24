/* [INPUT]: The chat surface beside the workbench and the host's local-thread identity.
 * [OUTPUT]: The selected thread and host only; no message content or filesystem paths.
 * [POS]: Read-only host adapter for Git history. [PROTOCOL]: See codex/AGENTS.md. */
import { foregroundSurface, recentChatSurface, visibleSurface } from './page-context.js';
import { loadedRuntime, nativeScope } from './side-chat-native.js';

export async function gitChatTarget() {
  const foreground = foregroundSurface();
  const surface = foreground?.thread || recentChatSurface() || document;
  if (foreground && !foreground.thread) return null;
  const sidePanel = surface.closest?.('[role="tabpanel"][data-tab-id^="sidechat:"]');
  if (sidePanel) {
    const id = sidePanel.dataset.tabId;
    const scope = nativeScope(sidePanel);
    if (!scope || scope.value.routeKind !== 'local-thread') return null;
    const runtime = await loadedRuntime();
    const controller = runtime.c.XXJV?.exports?.getThreadPanelTabController?.('right');
    const content = controller && scope.get(controller.tabById$, id)?.props?.content;
    if (
      content?.kind !== 'side-conversation' ||
      content.hostId !== 'local' ||
      !content.persistent ||
      id !== 'sidechat:' + content.conversationId
    )
      return null;
    return { hostId: 'local', threadId: content.conversationId };
  }
  const roots = surface.matches?.('.thread-scroll-container')
    ? [surface]
    : [...surface.querySelectorAll('.thread-scroll-container')].filter(
        (node) =>
          visibleSurface(node) &&
          !node.closest(
            '[data-app-shell-focus-area="right-panel"],[data-app-shell-active-page="false"]',
          ),
      );
  if (roots.length !== 1) return null;
  const scope = nativeScope(roots[0]);
  if (scope?.value?.routeKind !== 'local-thread' || !scope.value.conversationId) return null;
  const threadId = scope.value.conversationId;
  let hostId = scope.value.hostId;
  if (!hostId) {
    const runtime = await loadedRuntime();
    const hostKey = runtime.c.tl5a?.exports?.qX;
    if (!hostKey) return null;
    hostId = scope.get(hostKey, threadId);
  }
  return hostId === 'local' ? { hostId, threadId } : null;
}
