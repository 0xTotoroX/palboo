/* [INPUT]: 当前可见聊天的已提交作用域、宿主线程归属查询与右侧标签控制器。
 * [OUTPUT]: 默认仅返回本机聊天身份，按指定聊天核对并读取宿主工作目录，不读消息。
 * [POS]: Git 历史的只读宿主适配。 [PROTOCOL]: 变更时核对 codex/AGENTS.md。 */
import { foregroundSurface, recentChatSurface, visibleSurface } from './page-context.js';
import { activeRightTab, loadedRuntime, nativePath, nativeScope } from './side-chat-native.js';

// 只缓存已加载的查询接口。threadCwd$ 属于整个窗口，不能代替指定聊天的目录。
const threadQueries = new WeakMap();
function threadQuery(runtime) {
  const modules = runtime.c;
  if (threadQueries.has(modules)) return threadQueries.get(modules);
  const source = Object.values(modules).find(
    (item) => item?.exports && Object.hasOwn(item.exports, 'threadExecutorTargetByThread$'),
  );
  const query = source?.exports.threadExecutorTargetByThread$;
  if (query) threadQueries.set(modules, query);
  return query;
}

function selectedChat() {
  const foreground = foregroundSurface();
  if (foreground && !foreground.thread) return null;
  const surface = foreground?.thread || recentChatSurface() || document;
  const panel = surface.closest?.('[role="tabpanel"][data-tab-id^="sidechat:"]');
  if (panel) return panel;
  const roots = surface.matches?.('.thread-scroll-container')
    ? [surface]
    : [...surface.querySelectorAll('.thread-scroll-container')].filter(
        (node) =>
          visibleSurface(node) &&
          !node.closest(
            '[data-app-shell-focus-area="right-panel"],[data-app-shell-active-page="false"]',
          ),
      );
  return roots.length === 1 ? roots[0] : null;
}

function sideThread(panel, scope, runtime) {
  const id = panel.dataset.tabId;
  // 新版直接在已提交的标签上提供控制器。切换期间 DOM、活动标签和内容实例必须一致。
  const props = nativePath(panel)?.find(
    (fiber) => fiber.memoizedProps?.tab && fiber.memoizedProps.controller,
  )?.memoizedProps;
  let tab;
  if (props) {
    const { controller } = props;
    if (
      !controller.tabById$ ||
      !controller.activeTab$ ||
      props.tab.tabId !== id ||
      !props.tab.contentInstance
    )
      return null;
    tab = activeRightTab({ panel, tabId: id }, scope, controller);
    if (tab?.contentInstance !== props.tab.contentInstance) return null;
  } else {
    const controller = runtime.c.XXJV?.exports?.getThreadPanelTabController?.('right');
    if (!controller?.tabById$) return null;
    tab = scope.get(controller.tabById$, id);
  }
  const content = tab?.props?.content;
  if (
    content?.kind !== 'side-conversation' ||
    content.hostId !== 'local' ||
    content.persistent !== true ||
    !content.conversationId ||
    id !== 'sidechat:' + content.conversationId
  )
    return null;
  return content.conversationId;
}

export async function gitChatTarget(directoryFor = null) {
  const root = selectedChat();
  if (!root) return null;
  const scope = nativeScope(root);
  const value = scope?.value;
  if (value?.routeKind !== 'local-thread' || !value.conversationId || value.ephemeral) return null;
  const side = root.matches('[role="tabpanel"]');
  const id = value.conversationId;
  const host = value.hostId;
  if (host != null && host !== 'local') return null;

  // Older builds may supply an explicit host and only the Electron metadata bridge.
  const runtime = await loadedRuntime().catch(() => null);
  if (
    selectedChat() !== root ||
    nativeScope(root) !== scope ||
    scope.value !== value ||
    value.routeKind !== 'local-thread' ||
    value.conversationId !== id ||
    value.hostId !== host
  )
    return null;
  const threadId = side ? runtime && sideThread(root, scope, runtime) : id;
  if (!threadId || (directoryFor !== null && directoryFor !== threadId)) return null;
  const target = { hostId: 'local', threadId };
  const query = runtime && threadQuery(runtime);
  if (query) {
    const executor = scope.get(query, { kind: 'app-server', conversationId: threadId });
    if (executor?.hostId !== 'local' || executor.fileRootsThreadId !== threadId) return null;
    return directoryFor === threadId ? { ...target, cwd: executor.cwd ?? null } : target;
  }
  // Older hosts return the directory separately via thread/read.
  if (side || host === 'local') return target;
  const hostKey = runtime?.c.tl5a?.exports?.qX;
  return hostKey && scope.get(hostKey, threadId) === 'local' ? target : null;
}
