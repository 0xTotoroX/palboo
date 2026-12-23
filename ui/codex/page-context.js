/*
 * [INPUT]: 宿主可见对话框、聊天滚动区、输入框及直接或经 display:contents 参与分栏的标签区。
 * [OUTPUT]: 可按需复用候选节点并实时过滤归属和可见性，排除回答内的 Markdown 编辑器，只在当前消息区及承载内读取身份标记；最近操作的聊天记录、任意右侧标签并排时的主聊天、模态窗口、独立聊天容器与全功能页面范围识别；普通注释/编辑浮层不改变停靠目标。
 * [POS]: 布局和聊天关联共用的只读宿主识别，不读取正文。
 * [PROTOCOL]: 变更时检查 codex/AGENTS.md。
 */
export const TAB = '[data-app-shell-tab-panel-controller],[role="tabpanel"][data-tab-id]';
export const RIGHT_PANEL = '[data-app-shell-focus-area="right-panel"]';
export const DOTS_SURFACE = '.messaging-root.messaging-embedded';
export const MAIN_CONTENT =
  '[data-app-shell-main-pane="true"],[data-app-shell-main-content-layout],main[data-app-shell-active-page="true"]';
const MAIN = `.app-shell-main-content-frame,[class*="_MainContentFrame_"],${MAIN_CONTENT},${TAB}`;
const CHAT = 'section[role="dialog"][class*="floatingSurface"]';
export const CHAT_BOUNDARY = `[role="dialog"],dialog,${TAB}`;
export const PALBOO_SURFACES =
  '[data-companion-stepwise-root],[data-palboo-features-root],[data-palboo-launcher],[data-palboo-dock]';
const INACTIVE =
  '[hidden],[inert],[aria-hidden="true"],[data-app-shell-active-page="false"],[role="tabpanel"][data-state="inactive"]';
// An existing wrapper can become a chat surface, or stop being one, without a childList change.
export const CHAT_SCOPE_ATTRIBUTES = new Set([
  'role',
  'hidden',
  'inert',
  'aria-hidden',
  'data-app-shell-active-page',
  'data-state',
  'data-tab-id',
  'data-app-shell-tab-panel-controller',
  'data-companion-stepwise-root',
  'data-palboo-features-root',
  'data-palboo-launcher',
  'data-palboo-dock',
]);

export const TRANSCRIPT_MARKDOWN = '.thread-scroll-container [data-markdown-copy-content]';
const EDITOR =
  '.ProseMirror,[contenteditable="true"],textarea[data-codex-composer],[data-codex-composer-root] textarea';
// The ChatGPT home composer has no transcript or Codex composer marker.
const HOME_EDITOR =
  '[data-app-shell-main-content-layout="default"] [data-home-feed-composer] form[data-composer-placement] [data-composer-markdown][contenteditable="true"]';
export const HOME_COMPOSER_ATTRIBUTES = [
  'data-home-feed-composer',
  'data-composer-placement',
  'data-composer-markdown',
  'contenteditable',
];
const REQUEST_CARD =
  '[data-question-transcript],[data-codex-composer-request-navigation],[data-codex-composer-request]';
let selectedSurface = null;
let selectedTopChat = null;

// 保留用户最后操作的聊天；点击 Palboo 入口不会改变其所属聊天。
export function rememberChatTarget(target) {
  if (target === null) {
    selectedSurface = selectedTopChat = null;
    return;
  }
  if (!(target instanceof Element) || target.closest(PALBOO_SURFACES) || target.closest(INACTIVE))
    return;
  const dialog = target.closest('[role="dialog"],dialog');
  if (dialog && !dialog.matches(CHAT)) return;
  const surface = dialog || target.closest(MAIN);
  if (
    !surface &&
    !target.closest('.thread-scroll-container,[data-codex-composer],[data-codex-composer-root]')
  )
    return;
  // 旧分栏可能只有消息区标记。直接操作它时解除上一标签的优先权，
  // 让 context 按实际被点击的消息区跟随，布局继续使用已验证的停靠行。
  selectedSurface = surface;
  selectedTopChat = [...document.querySelectorAll(CHAT)].filter(visibleSurface).at(-1) || null;
}

export function activeSurfaceCandidate(node) {
  return node instanceof HTMLElement && !node.closest(INACTIVE);
}

export function visibleSurface(node) {
  if (!activeSurfaceCandidate(node)) return false;
  const rect = node.getBoundingClientRect();
  return rect.width > 0 && rect.height > 0 && getComputedStyle(node).visibility === 'visible';
}

// The outer pane persists while the host replaces or temporarily clears its tab contents.
export function splitMainChat(member = null) {
  for (const content of document.querySelectorAll(MAIN_CONTENT)) {
    if (content.closest(CHAT_BOUNDARY) || !visibleSurface(content)) continue;
    const row = content.parentElement;
    const style = getComputedStyle(row);
    if (style.display !== 'flex' || style.flexDirection !== 'row') continue;
    const right = content.getBoundingClientRect().right;
    // 活动页可能只有 display:contents，真正参与横排分配的是里面的标签栏。
    const panes = [...row.children].flatMap((child) =>
      child.matches('[data-app-shell-active-page="true"]') &&
      getComputedStyle(child).display === 'contents'
        ? [...child.children]
        : [child],
    );
    const peers = panes.filter(
      (child) =>
        child !== content &&
        (!member || child.contains(member)) &&
        !child.matches(PALBOO_SURFACES) &&
        (child.matches(RIGHT_PANEL) ||
          child.matches(`[data-app-shell-tabs],${TAB}`) ||
          child.querySelector(`[data-app-shell-tabs],${TAB}`)) &&
        visibleSurface(child) &&
        child.getBoundingClientRect().left >= right - 2,
    );
    if (peers.length !== 1) continue;
    const kind = contentKind(content);
    if (kind) return { row, content, peer: peers[0], kind };
  }
  return null;
}

export function recentChatSurface() {
  if (!selectedSurface?.isConnected || !visibleSurface(selectedSurface)) return null;
  // Keep a partially rendered chat scoped to itself until its identity is verifiable.
  if (
    selectedSurface.matches(TAB) &&
    !selectedSurface.matches('[data-tab-id^="sidechat:"]') &&
    !scopedChatNodes(
      selectedSurface,
      '.thread-scroll-container,[data-codex-composer],[data-codex-composer-root]',
      true,
    ).length
  )
    return splitMainChat(selectedSurface)?.content ?? selectedSurface;
  return selectedSurface;
}

export function queryChatNodes(scope, selector, first = false) {
  return first ? scope.querySelector(selector) : scope.querySelectorAll(selector);
}

function inChatSurface(node, boundary) {
  return !node.closest(PALBOO_SURFACES) && node.closest(CHAT_BOUNDARY) === boundary;
}

export function transcriptNodeFilter(root) {
  const boundary = root.closest(CHAT_BOUNDARY);
  return (node) =>
    node.closest('.thread-scroll-container') === root &&
    inChatSurface(node, boundary) &&
    !node.closest(INACTIVE);
}

// A transcript can contain another surface's identifiers ahead of its own.
export function readTranscriptMarker(root, selector, valueOf, read = queryChatNodes) {
  const first = read(root, selector, true);
  if (!first) return '';
  const belongs = transcriptNodeFilter(root);
  const value = (node) => (belongs(node) ? valueOf(node) : '');
  const firstValue = value(first);
  if (firstValue) return firstValue;
  for (const node of read(root, selector)) {
    if (node === first) continue;
    const next = value(node);
    if (next) return next;
  }
  return '';
}

// 主聊天可包住侧聊标签、浮层甚至 Palboo 自身，后代节点只归实际承载所有。
export function scopedChatNodes(scope, selector, marker = false, read = queryChatNodes) {
  const boundary = scope.closest?.(CHAT_BOUNDARY) || null;
  const nodes = [...read(scope, selector)];
  if (scope.matches?.(selector)) nodes.unshift(scope);
  return nodes.filter(
    (node) =>
      inChatSurface(node, boundary) && (marker ? !node.closest(INACTIVE) : visibleSurface(node)),
  );
}

// ChatGPT can render both editable and read-only Markdown blocks in ProseMirror.
// Recheck their ancestry even when the caller reuses a list of matching nodes.
export function scopedComposerNodes(scope, selector, read = queryChatNodes) {
  return scopedChatNodes(scope, selector, true, read).filter(
    (node) => !node.closest(TRANSCRIPT_MARKDOWN) && visibleSurface(node),
  );
}

function chatParts(scope) {
  const threads = scopedChatNodes(scope, '.thread-scroll-container');
  const editors = scopedComposerNodes(scope, EDITOR).filter(
    (node) =>
      !node.closest(REQUEST_CARD) &&
      (threads.length ||
        node.closest('[data-codex-composer],[data-codex-composer-root]') ||
        node.matches(HOME_EDITOR)),
  );
  if (threads.length > 1 || editors.length !== 1) return null;
  const [editor] = editors;
  const thread = threads[0] || null;
  const kind = editor.closest(DOTS_SURFACE) ? 'dots' : thread ? 'chat' : 'new-chat';
  return { thread, editor, kind };
}

export function foregroundSurface() {
  const dialogs = [...document.querySelectorAll('[role="dialog"],dialog[open]')].filter(
    (node) => !node.closest(PALBOO_SURFACES) && visibleSurface(node),
  );
  const modal = dialogs.filter(
    (node) => node.getAttribute('aria-modal') === 'true' || node.matches(':modal'),
  );
  const chats = dialogs.filter((node) => node.matches(CHAT));
  const topChat = chats.at(-1) || null;
  const recent = recentChatSurface();
  const selected = recent ? (selectedTopChat === topChat ? recent : null) : document.activeElement;
  const inMain = selected instanceof Element && !!selected.closest(MAIN);
  const dialog =
    modal.at(-1) || chats.findLast((node) => node.contains(selected)) || (inMain ? null : topChat);
  if (!dialog) return null;

  const parts = dialog.matches(CHAT) && chatParts(dialog);
  const thread = parts?.thread || null;
  const kind = parts?.kind || null;
  if (parts) {
    // 无消息的浮层从官方输入区外侧开始找可整体让位的内容列。
    const anchor =
      thread || parts.editor.closest('form,[data-codex-composer-root]') || parts.editor;
    for (
      let content = anchor.parentElement;
      content && content !== dialog;
      content = content.parentElement
    ) {
      const row = content.parentElement;
      if (!row || row === dialog) break;
      if (
        content.contains(parts.editor) &&
        getComputedStyle(content).flexGrow !== '0' &&
        getComputedStyle(row).display === 'flex' &&
        [...row.children].every((child) => child === content || child.matches('[data-palboo-dock]'))
      )
        return { dialog, thread, row, content, kind };
    }
  }
  return { dialog, thread, row: null, content: null, kind };
}

export function contentKind(content) {
  return chatParts(content)?.kind || null;
}

// An empty Dots view keeps its container when the host remounts the composer.
export function emptyMainChatSource() {
  const parts = chatParts(document);
  if (!parts || parts.thread) return null;
  return parts.editor.closest(DOTS_SURFACE) || parts.editor;
}

export function hostPageKind(foreground = foregroundSurface()) {
  if (foreground) return foreground.kind;
  const recent = recentChatSurface();
  if (recent) return contentKind(recent);
  const main = contentKind(document);
  if (main) return main;
  const tabs = [...document.querySelectorAll(TAB)].filter(visibleSurface);
  return tabs.length === 1 ? contentKind(tabs[0]) : null;
}

export function hostPageAllowed() {
  const foreground = foregroundSurface();
  const kind = hostPageKind(foreground);
  // 外部目标由连接端排除；原生壳的设置对话框或浏览器面板也不能借用后台聊天。
  if (
    !kind &&
    (foreground ||
      recentChatSurface()?.matches(TAB) ||
      document.querySelector(
        '[data-app-shell-active-page="true"][data-rail-home-surface="other"],[data-app-shell-active-page="true"] webview,[data-app-shell-active-page="true"] iframe',
      ))
  )
    return false;
  // 旧宿主缺少布局标记时仍需经过工作台原有的撤销/清理路径。
  return true;
}
