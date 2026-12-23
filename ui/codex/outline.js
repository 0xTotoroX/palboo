import { tr } from '../shared/i18n.js';
/*
 * [INPUT]: 本机 Markdown 与当前回答 DOM、context 的统一最新轮次身份与上下文、窗口投影和大纲状态。
 * [OUTPUT]: 可注入宿主读接口的独立大纲控制器及 Work 默认实例，同次扫描复用宿主已核对的轮次与忙碌状态，先量取原生操作行，按已登记的轮次保留按钮并清理副本，每批只构建一次新按钮的图标和固定样式，核对重挂载后点击归属；复用刷新、历史选择和定位、回复操作栏目录入口；虚拟卸载保留只读目录，重挂载核验身份和原文后恢复导航，真实变更使旧刷新失效。自动解析已取得的最新回答时，完成后通知视图。
 * [POS]: Codex 大纲协调；outline-reading 判断阅读位置，手动固定优先，outline-parser 解析原文，features/outline 渲染列表。
 * [PROTOCOL]: 变更时更新此头部，然后检查 AGENTS.md。
 */

import {
  CONVERSATION_TURN_SELECTOR,
  FLASH_MS,
  HIGHLIGHT_CLASS,
  IS_POPOUT,
  MARK_ATTR,
  MIN_OUTLINE_ITEMS,
  MIN_OUTLINE_TEXT_LEN,
  OUTLINE_SCROLL_RECHECK_MS,
  OUTLINE_SCROLL_SETTLE_MS,
  OUTLINE_TARGET_TOP_OFFSET,
  PANEL_SAFE_MARGIN,
  STREAM_IDLE_MS,
} from '../shared/constants.js';
import {
  MAX_ACTION_ROW_HEIGHT,
  actionRowForMessage,
  assistantMessageId,
  chatBusy,
  chatRoot,
  bindingSourceReady,
  contextMatches,
  contextSnapshot,
  conversationTurn,
  conversationTurnElements,
  findWorkAssistantMessage,
  labeledMessageContainer,
  labeledMessageText,
  latestConversationTurn,
} from './context.js';
import {
  clamp,
  contextState,
  hashText,
  isCurrentRuntime,
  outlineEnabled,
  outlineState,
  shellState,
} from './runtime/state.js';
import { localWork } from './local-work.js';
import { workOutlineItems } from './work-outline.js';
import { outlineCollectItems } from './outline-parser.js';
import { contentSafeBounds } from './appearance.js';
import { emitSignal } from './runtime/signals.js';
import { remotePanelAction } from '../surfaces/desktop/legacy/transport.js';
import { iconSvg } from '../shared/icons/index.js';
import { visibleReplyKey, watchOutlineReading } from '../shared/outline-reading.js';

const outlineBindings = {
  actionRowForMessage,
  assistantMessageId,
  chatBusy,
  chatRoot,
  bindingSourceReady,
  contextMatches,
  contextSnapshot,
  conversationTurn,
  conversationTurnElements,
  findLatestAssistantMessage: findWorkAssistantMessage,
  labeledMessageContainer,
  latestConversationTurn: () => findWorkAssistantMessage() || latestConversationTurn(),
  contextState:
    /** @type {{ latestTurnAnchor: typeof contextState.latestTurnAnchor, chatBinding: { mode: string } }} */ (
      contextState
    ),
  isCurrentRuntime,
  outlineEnabled,
  outlineState,
  shellState: /** @type {Pick<typeof shellState, "activeTab" | "layoutMode" | "panel">} */ (
    shellState
  ),
  contentSafeBounds,
  emitSignal,
  IS_POPOUT,
  CONVERSATION_TURN_SELECTOR,
  turnKeyForElement: (turn) => turn.getAttribute('data-content-search-turn-key'),
  collectItems: (message) => outlineCollectItems(message.node),
  readHistoricalMarkdown: (root, id, key, current) => Promise.resolve(undefined),
  decorateReplyButton: (button) => {},
  canFollowReading: () => true,
  scrollBehavior: () => /** @type {ScrollBehavior} */ ('smooth'),
};

export function observeOutlineRowSizes(rows, invalidate) {
  const size = new ResizeObserver((entries) => {
    // A stylesheet on an ancestor can hide a native row without changing the transcript.
    if (
      entries.some(({ borderBoxSize }) => {
        const box = borderBoxSize[0];
        return !box || !box.inlineSize || !box.blockSize || box.blockSize > MAX_ACTION_ROW_HEIGHT;
      })
    )
      invalidate();
  });
  for (const { row } of rows) size.observe(row, { box: 'border-box' });
  return size;
}

/** @param {Partial<typeof outlineBindings>} overrides */
function createOutlineController(overrides = {}) {
  const {
    actionRowForMessage,
    assistantMessageId,
    chatBusy,
    chatRoot,
    bindingSourceReady,
    contextMatches,
    contextSnapshot,
    conversationTurn,
    conversationTurnElements,
    findLatestAssistantMessage,
    labeledMessageContainer,
    latestConversationTurn,
    contextState,
    isCurrentRuntime,
    outlineEnabled,
    outlineState,
    shellState,
    contentSafeBounds,
    emitSignal,
    IS_POPOUT,
    CONVERSATION_TURN_SELECTOR,
    turnKeyForElement,
    decorateReplyButton,
    canFollowReading,
    readHistoricalMarkdown,
    collectItems,
    scrollBehavior,
  } = { ...outlineBindings, ...overrides };
  const REPLY_ACTION = 'data-palboo-outline-reply';
  const replyTargets = new WeakMap();
  let reading = null;

  function releaseReading() {
    reading?.watch.destroy();
    reading = null;
  }

  function selectReply(key, latest, manual) {
    if (reading) {
      reading.watch.cancel();
      reading.awaitingRows = false;
    }
    invalidateOutline(null, false, { render: false });
    outlineState.outlinePinnedTurnKey = manual ? key : '';
    outlineState.outlineSelectedTurnKey = key === latest ? '' : key;
    outlineState.outlineHistorical = Boolean(outlineState.outlineSelectedTurnKey);
    void refreshOutline({ automatic: !manual });
  }

  function readingKey(scroller = reading.root) {
    const { root, rows, latest } = reading;
    const key = visibleReplyKey(root, rows, latest, contentSafeBounds(), scroller);
    if (!key || key === latest) return key;
    const source = rows.find((entry) => entry.key === key);
    return source &&
      turnKeyForElement(source.turn) === key &&
      labeledMessageContainer(source.turn, 'assistant') === source.reply
      ? key
      : '';
  }

  function followReading(scroller) {
    const current = reading;
    if (
      outlineState.outlinePinnedTurnKey ||
      !current ||
      !isCurrentRuntime() ||
      !outlineEnabled() ||
      !canFollowReading() ||
      !bindingSourceReady() ||
      chatRoot() !== current.root ||
      reading !== current
    )
      return;
    const key = readingKey(scroller);
    // 虚拟列表可能在最后一次滚动后才替换正文，等宿主下一次确认归属再读。
    current.awaitingRows = !key;
    if (!key || key === (outlineState.outlineSelectedTurnKey || current.latest)) return;
    selectReply(key, current.latest, false);
  }

  function trackReading(root, rows, newest) {
    if (!root) return releaseReading();
    if (root !== reading?.root) {
      releaseReading();
      reading = {
        root,
        watch: watchOutlineReading(root, followReading),
        // 只在绑定已有阅读位置时主动取一次。单纯卸载末轮不能让旧回答接管。
        awaitingRows: canFollowReading() && root.scrollHeight > root.clientHeight + 2,
      };
    }
    reading.rows = rows;
    reading.latest = newest || '';
    const pinned = outlineState.outlinePinnedTurnKey;
    if (pinned) {
      // 手动选中的末轮在下一轮开始后成为历史回答，固定目标不变。
      if (newest && pinned !== newest && !outlineState.outlineSelectedTurnKey) {
        outlineState.outlineSelectedTurnKey = pinned;
        outlineState.outlineHistorical = true;
      }
    } else if (reading.awaitingRows && rows.length) {
      reading.awaitingRows = false;
      reading.watch.schedule();
    }
  }

  function selectedOutlineTurn() {
    const key = outlineState.outlineSelectedTurnKey;
    const turns = conversationTurnElements().filter((turn) => turnKeyForElement(turn) === key);
    return turns.length === 1 ? conversationTurn(turns[0]) : null;
  }

  let historicalSource;
  let pageHash;
  function selectedOutlineMessage(turn = selectedOutlineTurn()) {
    const message = turn?.assistantMessage;
    if (
      !message ||
      !historicalSource ||
      historicalSource.key !== message.turnKey ||
      historicalSource.pageText !== message.text
    )
      return message || null;
    if (historicalSource.markdown === null) return null;
    return historicalSource.markdown
      ? {
          ...message,
          text: historicalSource.markdown,
          markdown: historicalSource.markdown,
          outlineSource: historicalSource,
        }
      : message;
  }

  function clearOutlineReplyControls() {
    releaseReading();
    document.querySelectorAll(`[${REPLY_ACTION}]`).forEach((button) => button.remove());
  }

  function syncOutlineReplyStyle(button, row) {
    const reference = row.querySelector(
      `button:not([${REPLY_ACTION}]):not([data-palboo-side-chat])`,
    );
    const className = reference?.getAttribute('class') || '';
    if (button.className !== className) button.className = className;
    const native = Boolean(className);
    if (button.hasAttribute('data-palboo-outline-native') !== native)
      button.toggleAttribute('data-palboo-outline-native', native);
    const svg = button.querySelector('svg');
    const iconClass = reference?.querySelector('svg')?.getAttribute('class') || '';
    if (svg && svg.getAttribute('class') !== iconClass) svg.setAttribute('class', iconClass);
  }

  function syncOutlineReplyControls(
    reveal,
    newest,
    turns = conversationTurnElements(),
    busy = undefined,
    speakersByTurn = null,
    root = chatRoot(),
  ) {
    // 先读取所有原生操作行的几何，再写入任何按钮，避免每一轮都强制宿主重新布局。
    const rowsByTurn = new Map();
    const rows = turns.map((turn) => {
      const key = turnKeyForElement(turn);
      const reply = key && labeledMessageContainer(turn, 'assistant', speakersByTurn?.get(turn));
      const row = reply && !(key === newest && (busy ?? chatBusy())) && actionRowForMessage(reply);
      const entry = { turn, key, reply, row, previous: null };
      rowsByTurn.set(turn, entry);
      return entry;
    });
    trackReading(root, rows, newest);
    // Action bars can carry their own turn key. A cloned button has no registered owner.
    document.querySelectorAll(`[${REPLY_ACTION}]`).forEach((button) => {
      const owner = replyTargets.get(button);
      const entry = owner && rowsByTurn.get(owner.turn);
      if (
        entry?.row &&
        !entry.previous &&
        owner.reply === entry.reply &&
        entry.row.contains(button) &&
        button.getAttribute(REPLY_ACTION) === entry.key
      ) {
        entry.previous = button;
      } else {
        button.remove();
      }
    });
    let buttonTemplate;
    for (const { turn, key, reply, row, previous } of rows) {
      if (!row) continue;
      if (previous) {
        if (previous.parentElement !== row) row.append(previous);
        syncOutlineReplyStyle(previous, row);
        const pressed = String(outlineState.outlinePinnedTurnKey === key);
        if (previous.getAttribute('aria-pressed') !== pressed)
          previous.setAttribute('aria-pressed', pressed);
        continue;
      }
      if (!buttonTemplate) {
        buttonTemplate = document.createElement('button');
        buttonTemplate.type = 'button';
        buttonTemplate.title = tr('查看此回复的大纲');
        buttonTemplate.setAttribute('aria-label', buttonTemplate.title);
        buttonTemplate.setAttribute('aria-pressed', 'false');
        buttonTemplate.innerHTML = iconSvg('feature-outline');
        decorateReplyButton(buttonTemplate);
      }
      const button = /** @type {HTMLButtonElement} */ (buttonTemplate.cloneNode(true));
      button.setAttribute(REPLY_ACTION, key);
      if (outlineState.outlinePinnedTurnKey === key) button.setAttribute('aria-pressed', 'true');
      syncOutlineReplyStyle(button, row);
      button.addEventListener('click', (event) => {
        event.stopPropagation();
        if (!outlineEnabled() || !bindingSourceReady() || !chatRoot()?.contains(turn)) return;
        if (
          turnKeyForElement(turn) !== key ||
          conversationTurn(turn)?.assistantMessage?.node !== reply
        )
          return;
        const latest = latestConversationTurn();
        if (chatBusy() && latest?.turnKey === key) return;
        selectReply(key, latest?.turnKey, true);
        reveal();
        emitSignal('scan', 0);
      });
      replyTargets.set(button, { reply, turn });
      row.append(button);
    }
    return rows;
  }

  // 保留旧浮窗的 outline-latest 命令，解除固定时以当前视口为准，不移动聊天正文。
  function followLatestOutline() {
    if (IS_POPOUT) return remotePanelAction('outline-latest');
    if (!outlineState.outlinePinnedTurnKey || !bindingSourceReady()) return false;
    const root = chatRoot();
    if (!root || root !== reading?.root) return false;
    const key = readingKey();
    selectReply(key || reading.latest, reading.latest, false);
    reading.awaitingRows = !key;
    emitSignal('scan', 0);
    return true;
  }

  function syncSelectedOutline() {
    const turn = selectedOutlineTurn();
    const message = selectedOutlineMessage(turn);
    if (message) {
      if (
        outlineState.outlineMessage !== message.node ||
        outlineState.outlineSourceHash !== hashText(message.text) ||
        outlineState.outlineStatus === 'unavailable'
      )
        void refreshOutline();
    } else if (outlineState.outlineStatus !== (turn?.assistantMounted ? 'empty' : 'unavailable')) {
      void refreshOutline();
    }
  }

  function outlineMarkItems(items, sourceHash) {
    items.forEach((item, index) => {
      const id = `stepwise-outline-${hashText(`${sourceHash}:${index}:${item.kind}:${item.anchorText}`)}-${index + 1}`;
      item.id = id;
      item.el?.setAttribute(MARK_ATTR, id);
    });
    return items;
  }

  function outlineClearMarks(root = document) {
    if (!root?.querySelectorAll) return;
    root.querySelectorAll(`[${MARK_ATTR}]`).forEach((node) => node.removeAttribute(MARK_ATTR));
    root
      .querySelectorAll(`.${HIGHLIGHT_CLASS}`)
      .forEach((node) => node.classList.remove(HIGHLIGHT_CLASS));
  }

  function outlineFindScrollContainer(fromElement) {
    let node = fromElement instanceof Element ? fromElement.parentElement : null;
    while (node && node !== document.documentElement) {
      const style = window.getComputedStyle(node);
      const overflowY = style.overflowY || style.overflow;
      if (/(auto|scroll|overlay)/.test(overflowY) && node.scrollHeight > node.clientHeight + 4)
        return node;
      node = node.parentElement;
    }
    return document.scrollingElement || document.documentElement;
  }

  function outlineIsDocumentScroller(container) {
    return (
      container === document.scrollingElement ||
      container === document.documentElement ||
      container === document.body
    );
  }

  function outlineScrollBounds(container) {
    const maxDistance = Math.max(0, container.scrollHeight - container.clientHeight);
    const style = window.getComputedStyle(container);
    const reversed =
      !outlineIsDocumentScroller(container) &&
      (style.flexDirection === 'column-reverse' || container.scrollTop < -1);
    return reversed ? { min: -maxDistance, max: 0 } : { min: 0, max: maxDistance };
  }

  function outlineScrollViewportTop(container) {
    const safeTop = Math.max(0, contentSafeBounds().top - PANEL_SAFE_MARGIN);
    if (outlineIsDocumentScroller(container)) return safeTop;
    return Math.max(safeTop, container.getBoundingClientRect().top);
  }

  function outlineScrollScale(container) {
    const layoutHeight = container.clientHeight;
    const visualHeight = container.getBoundingClientRect().height;
    if (!(layoutHeight > 0) || !(visualHeight > 0)) return 1;
    const scale = visualHeight / layoutHeight;
    return Number.isFinite(scale) && scale > 0.01 ? scale : 1;
  }

  function outlineTargetScrollTop(element, container) {
    const bounds = outlineScrollBounds(container);
    const elementTop = element.getBoundingClientRect().top;
    const targetViewportTop = outlineScrollViewportTop(container) + OUTLINE_TARGET_TOP_OFFSET;
    const delta = elementTop - targetViewportTop;
    const deltaInScrollSpace = delta / outlineScrollScale(container);
    return clamp(container.scrollTop + deltaInScrollSpace, bounds.min, bounds.max);
  }

  function outlineScheduleScrollSettle(element, container) {
    outlineState.outlineScrollCleanup?.();
    let settleTimer = 0;
    let recheckTimer = 0;
    let finished = false;
    const cleanup = () => {
      if (settleTimer) window.clearTimeout(settleTimer);
      if (recheckTimer) window.clearTimeout(recheckTimer);
      settleTimer = 0;
      recheckTimer = 0;
      container.removeEventListener('scrollend', settle);
      container.removeEventListener('wheel', cancel);
      container.removeEventListener('pointerdown', cancel);
      if (outlineState.outlineScrollCleanup === cancel) outlineState.outlineScrollCleanup = null;
    };
    const cancel = () => {
      if (finished) return;
      finished = true;
      cleanup();
    };
    const correct = () => {
      if (!isCurrentRuntime() || !element.isConnected || !container.isConnected) return false;
      const targetTop = outlineTargetScrollTop(element, container);
      if (Math.abs(container.scrollTop - targetTop) > 1) container.scrollTop = targetTop;
      return true;
    };
    const finish = () => {
      if (finished) return;
      finished = true;
      cleanup();
    };
    const settle = () => {
      if (finished) return;
      container.removeEventListener('scrollend', settle);
      if (settleTimer) window.clearTimeout(settleTimer);
      settleTimer = 0;
      if (!correct()) {
        finish();
        return;
      }
      recheckTimer = window.setTimeout(() => {
        recheckTimer = 0;
        correct();
        finish();
      }, OUTLINE_SCROLL_RECHECK_MS);
    };
    outlineState.outlineScrollCleanup = cancel;
    container.addEventListener('scrollend', settle, { once: true });
    container.addEventListener('wheel', cancel, { once: true, passive: true });
    container.addEventListener('pointerdown', cancel, { once: true, passive: true });
    settleTimer = window.setTimeout(settle, OUTLINE_SCROLL_SETTLE_MS);
  }

  function outlineScrollToElement(element) {
    const container = outlineFindScrollContainer(element);
    if (!(container instanceof Element)) return false;
    // Use one bounded destination instead of chaining scrollIntoView with a corrective scroll.
    const targetTop = outlineTargetScrollTop(element, container);
    if (!Number.isFinite(targetTop)) return false;
    if (Math.abs(container.scrollTop - targetTop) < 0.5) {
      outlineState.outlineScrollCleanup?.();
      return true;
    }
    outlineScheduleScrollSettle(element, container);
    reading?.watch.navigate();
    try {
      container.scrollTo({ top: targetTop, behavior: scrollBehavior() });
    } catch {
      outlineState.outlineScrollCleanup?.();
      container.scrollTop = targetTop;
    }
    return true;
  }

  function outlineScrollToEnd(fromElement, historical) {
    const container = outlineFindScrollContainer(fromElement);
    if (!(container instanceof Element)) return false;
    outlineState.outlineScrollCleanup?.();
    const bounds = outlineScrollBounds(container);
    const viewportBottom = outlineIsDocumentScroller(container)
      ? window.innerHeight
      : container.getBoundingClientRect().bottom;
    const targetTop = historical
      ? clamp(
          container.scrollTop +
            (fromElement.getBoundingClientRect().bottom - viewportBottom) /
              outlineScrollScale(container),
          bounds.min,
          bounds.max,
        )
      : bounds.max;
    if (Math.abs(container.scrollTop - targetTop) < 0.5) return true;
    reading?.watch.navigate();
    try {
      container.scrollTo({ top: targetTop, behavior: scrollBehavior() });
    } catch {
      container.scrollTop = targetTop;
    }
    return true;
  }

  function outlineCurrentMessage() {
    const historical = Boolean(outlineState.outlineSelectedTurnKey);
    if (!contextMatches(outlineState.outlineContext, { answer: !historical })) return null;
    const message = historical ? selectedOutlineMessage() : findLatestAssistantMessage();
    if (
      !message?.node?.isConnected ||
      assistantMessageId(message) !== outlineState.outlineContext.assistantMessageId ||
      (message.markdown && hashText(labeledMessageText(message.node)) !== pageHash) ||
      hashText(message.text) !== outlineState.outlineSourceHash
    )
      return null;
    return message;
  }

  function outlineResolveElement(id) {
    const item = outlineState.outlineItems.find((entry) => entry.id === id) || null;
    const message = item && outlineCurrentMessage();
    if (!message) return null;
    // 标签可能截断或重复；重挂载后按原回答中的次序和完整锚点文本核验，不猜匹配。
    const candidate = outlineCollectItems(
      message.node,
      Boolean(message.markdown && item.supplement),
    )[item.anchorIndex];
    if (!candidate || candidate.kind !== item.kind || candidate.anchorText !== item.anchorText)
      return null;
    candidate.el.setAttribute(MARK_ATTR, id);
    item.el = candidate.el;
    return item.el;
  }

  function outlineFlash(element) {
    if (!(element instanceof Element)) return;
    element.classList.add(HIGHLIGHT_CLASS);
    if (outlineState.flashTimer) window.clearTimeout(outlineState.flashTimer);
    outlineState.flashTimer = window.setTimeout(() => {
      element.classList.remove(HIGHLIGHT_CLASS);
      outlineState.flashTimer = 0;
    }, FLASH_MS);
  }

  function outlineSetActiveTarget({ id = '', anchor = '' } = {}) {
    shellState.panel
      ?.querySelectorAll('[data-outline-id],[data-outline-anchor]')
      .forEach((button) => {
        const isActive = id
          ? button.dataset.outlineId === id
          : anchor && button.dataset.outlineAnchor === anchor;
        button.dataset.active = isActive ? 'true' : 'false';
        if (isActive) button.setAttribute('aria-current', 'location');
        else button.removeAttribute('aria-current');
      });
  }

  function outlineJumpTo(id) {
    if (!bindingSourceReady()) return false;
    if (IS_POPOUT) {
      void remotePanelAction('outline-jump', { id }).then((ok) => {
        if (ok) outlineSetActiveTarget({ id });
      });
      return true;
    }
    if (
      contextState.chatBinding.mode === 'locked' &&
      !contextMatches(contextSnapshot(), {
        answer: !outlineState.outlineHistorical,
      })
    )
      return false;
    const element = outlineResolveElement(id);
    if (!(element instanceof Element)) return false;
    if (!outlineScrollToElement(element)) return false;
    outlineSetActiveTarget({ id });
    outlineFlash(element);
    return true;
  }

  function outlineTurnStartElement(message) {
    const turn =
      message?.closest?.(CONVERSATION_TURN_SELECTOR) ||
      (contextState.latestTurnAnchor?.turnNode?.isConnected
        ? contextState.latestTurnAnchor.turnNode
        : null);
    if (!(turn instanceof Element)) return message;
    return labeledMessageContainer(turn, 'user') || turn;
  }

  function outlineJumpToAnchor(anchor) {
    if (!bindingSourceReady()) return false;
    if (IS_POPOUT) {
      void remotePanelAction('outline-anchor', { anchor }).then((ok) => {
        if (ok) outlineSetActiveTarget({ anchor });
      });
      return true;
    }
    if (
      contextState.chatBinding.mode === 'locked' &&
      !contextMatches(contextSnapshot(), {
        answer: !outlineState.outlineHistorical,
      })
    )
      return false;
    const message = outlineCurrentMessage()?.node;
    if (!(message instanceof Element)) return false;
    if (anchor === 'start') {
      const startElement = outlineTurnStartElement(message);
      if (!(startElement instanceof Element)) return false;
      outlineSetActiveTarget({ anchor });
      outlineScrollToElement(startElement);
      outlineFlash(startElement);
      return true;
    }
    if (anchor === 'end') {
      outlineSetActiveTarget({ anchor });
      return outlineScrollToEnd(message, Boolean(outlineState.outlineSelectedTurnKey));
    }
    return false;
  }

  function outlineBuild(message, sourceHash) {
    if (!message?.node && !message?.markdown) {
      outlineClearMarks();
      return { items: [], fingerprint: sourceHash || '', message: null };
    }
    const textLength = message.text.length;
    const items = collectItems(message);
    pageHash = message.markdown && message.node ? hashText(labeledMessageText(message.node)) : null;
    const structuredEnough = items.length >= Math.max(MIN_OUTLINE_ITEMS, 3) && textLength >= 160;
    outlineClearMarks();
    if (
      !items.length ||
      (!items.some((item) => item.kind === 'semantic' || item.supplement) &&
        textLength < MIN_OUTLINE_TEXT_LEN &&
        !structuredEnough)
    ) {
      return { items: [], fingerprint: `${sourceHash}|empty`, message: message.node };
    }
    outlineMarkItems(items, `${assistantMessageId(message)}:${sourceHash}`);
    return {
      items,
      fingerprint: `${sourceHash}|${hashText(items.map((item) => `${item.level}:${item.text}`).join('|'))}`,
      message: message.node,
    };
  }

  function invalidateOutline(message = null, busy = chatBusy(), { render = true } = {}) {
    historicalSource = null;
    outlineState.outlineEpoch += 1;
    outlineState.outlineRefreshPromise = null;
    outlineState.outlineScrollCleanup?.();
    outlineState.outlineScrollCleanup = null;
    outlineClearMarks();
    outlineState.outlineItems = [];
    outlineState.outlineStatus = busy ? 'pending' : 'idle';
    outlineState.outlineError = '';
    outlineState.outlineFingerprint = '';
    outlineState.outlineSourceHash = '';
    outlineState.outlineContext = null;
    outlineState.outlineMessage = message?.node || null;
    if (
      render &&
      (shellState.layoutMode === 'workbench' || shellState.activeTab === 'outline') &&
      shellState.panel
    )
      emitSignal('render', { preserveMorph: true });
  }

  async function refreshOutline(options = {}) {
    if (!bindingSourceReady()) return false;
    if (IS_POPOUT) return remotePanelAction('outline-refresh');
    if (!isCurrentRuntime() || !outlineEnabled()) return;
    if (outlineState.outlineRefreshPromise) return outlineState.outlineRefreshPromise;
    const requestContext = contextSnapshot();
    const requestEpoch = outlineState.outlineEpoch;
    const historical = Boolean(outlineState.outlineSelectedTurnKey);
    let sourceId = '';
    let sourceHash = '';
    const requestCurrent = () =>
      outlineEnabled() &&
      requestEpoch === outlineState.outlineEpoch &&
      contextMatches(requestContext, { answer: !historical });
    outlineState.outlineStatus = 'pending';
    outlineState.outlineError = '';
    // 自动跟随只解析眼前的页面，手选旧回答才向本机请求该轮的完整 Markdown。
    const automaticHistory = historical && !outlineState.outlinePinnedTurnKey;
    if (
      !options.automatic &&
      !automaticHistory &&
      (historical || !options.message) &&
      (shellState.layoutMode === 'workbench' || shellState.activeTab === 'outline')
    )
      emitSignal('render', { preserveMorph: true });

    const task = Promise.resolve()
      .then(async () => {
        if (!requestCurrent()) return;
        const selected = historical ? selectedOutlineTurn() : null;
        const page = selected?.assistantMessage;
        if (
          page &&
          !automaticHistory &&
          (!historicalSource ||
            historicalSource.key !== page.turnKey ||
            historicalSource.pageText !== page.text)
        ) {
          const key = outlineState.outlineSelectedTurnKey;
          const markdown = await readHistoricalMarkdown(
            chatRoot(),
            requestContext.sessionId,
            key,
            requestCurrent,
          ).catch(() => undefined);
          if (
            !requestCurrent() ||
            !page.node.isConnected ||
            selectedOutlineTurn()?.assistantMessage?.text !== page.text
          )
            return;
          historicalSource = { key, pageText: page.text, markdown };
        }
        const message = historical
          ? selectedOutlineMessage(selected)
          : options.message || findLatestAssistantMessage();
        sourceHash = (historical ? '' : options.assistantHash) || hashText(message?.text || '');
        sourceId = historical
          ? `turn:${outlineState.outlineSelectedTurnKey}`
          : assistantMessageId(message);
        if (
          historical
            ? !selected?.assistantMounted
            : !message?.node?.isConnected && (message?.markdown || message?.node)
        ) {
          // 滚动虚拟卸载不等于回答被删除。保留同一来源的目录，禁止用零尺寸节点的空解析覆盖它。
          const cached =
            contextMatches(outlineState.outlineContext, { answer: !historical }) &&
            outlineState.outlineContext.assistantMessageId === sourceId &&
            (!message || outlineState.outlineSourceHash === sourceHash);
          if (!cached) {
            const result = outlineBuild(message?.markdown ? message : null, sourceHash);
            outlineState.outlineItems = result.items;
            outlineState.outlineFingerprint = result.fingerprint;
            outlineState.outlineSourceHash = sourceHash;
            outlineState.outlineMessage = message?.node || null;
          }
          outlineState.outlineContext = { ...requestContext, assistantMessageId: sourceId };
          if (message?.markdown && !message.node) outlineState.outlineMessage = null;
          outlineState.outlineStatus = 'unavailable';
          return;
        }
        if (!historical && chatBusy()) {
          outlineState.outlineError = tr('回答尚未完成，完成后再试');
          outlineState.outlineStatus = 'pending';
          emitSignal('scan', STREAM_IDLE_MS);
          return;
        }
        const result = outlineBuild(message, sourceHash);
        if (!requestCurrent()) return;
        outlineState.outlineItems = result.items;
        outlineState.outlineFingerprint = result.fingerprint;
        outlineState.outlineSourceHash = sourceHash;
        outlineState.outlineContext = {
          ...requestContext,
          assistantMessageId: sourceId,
        };
        outlineState.outlineMessage = result.message;
        outlineState.outlineStatus = result.items.length ? 'ready' : 'empty';
        outlineState.outlineError = '';
      })
      .catch((error) => {
        if (!requestCurrent()) return;
        outlineClearMarks();
        if (
          !sourceId ||
          outlineState.outlineContext?.assistantMessageId !== sourceId ||
          outlineState.outlineSourceHash !== sourceHash ||
          !contextMatches(outlineState.outlineContext, { answer: !historical })
        ) {
          outlineState.outlineItems = [];
        }
        outlineState.outlineStatus = 'error';
        outlineState.outlineError = error?.message || tr('大纲暂不可用');
      })
      .finally(() => {
        if (outlineState.outlineRefreshPromise === task) outlineState.outlineRefreshPromise = null;
        if (!requestCurrent()) return;
        if (
          options.render !== false &&
          (shellState.layoutMode === 'workbench' || shellState.activeTab === 'outline')
        )
          emitSignal('render', { preserveMorph: true });
      });
    outlineState.outlineRefreshPromise = task;
    return task;
  }

  function resetOutlineFeature() {
    releaseReading();
    invalidateOutline(null, false, { render: false });
    outlineState.outlineSelectedTurnKey = '';
    outlineState.outlinePinnedTurnKey = '';
    outlineState.outlineHistorical = false;
  }

  return {
    clearOutlineReplyControls,
    followLatestOutline,
    invalidateOutline,
    outlineClearMarks,
    outlineJumpTo,
    outlineJumpToAnchor,
    refreshOutline,
    resetOutlineFeature,
    syncOutlineReplyControls,
    syncSelectedOutline,
  };
}

const {
  clearOutlineReplyControls,
  followLatestOutline,
  invalidateOutline,
  outlineClearMarks,
  outlineJumpTo,
  outlineJumpToAnchor,
  refreshOutline,
  resetOutlineFeature,
  syncOutlineReplyControls,
  syncSelectedOutline,
} = /* @__PURE__ */ createOutlineController({
  readHistoricalMarkdown: localWork.historical,
  collectItems: (message) =>
    message.markdown ? workOutlineItems(message) : outlineCollectItems(message.node),
});

export {
  createOutlineController,
  clearOutlineReplyControls,
  followLatestOutline,
  invalidateOutline,
  outlineClearMarks,
  outlineJumpTo,
  outlineJumpToAnchor,
  refreshOutline,
  resetOutlineFeature,
  syncOutlineReplyControls,
  syncSelectedOutline,
};
