import { tr } from '../../shared/i18n.js';
/*
 * [INPUT]: Codex 主内容、标签页及最近操作的聊天承载、前景聊天、期望侧栏宽度、开合状态、临时拖动预览和默认关闭的新聊天/Dots 独立许可。
 * [OUTPUT]: 任意并排标签的共用右栏、临时抽屉、CSS 像素宽度上限、当前承载给宽度手柄共用的上限（自有控件的指针和聚焦不重新量宿主）、正文 Markdown 标记变化后的承载复核、换位时单聊天同步占宽与分屏单次排版、聊天/侧栏边界与可逆220ms占位收放；保留内容宽度与节点，缩窄优先保留最小侧栏，手动收起占位归零。收放时暂缓排版屏外自有历史，Dots 和暂缓屏外历史的展开从当前动画帧起算，末帧保持悬停到内容接手。
 * [POS]: 宿主布局适配；共用占位直属分栏行，独立于标签页的挂载周期。不移动聊天节点，不读取正文，不包含功能视图。
 * [PROTOCOL]: 变更时更新此头部，然后检查 AGENTS.md。
 */
import {
  foregroundSurface,
  MAIN_CONTENT,
  RIGHT_PANEL,
  PALBOO_SURFACES,
  HOME_COMPOSER_ATTRIBUTES,
  TAB,
  visibleSurface,
  scopedChatNodes,
  contentKind as dockContentKind,
  recentChatSurface,
} from '../../codex/page-context.js';
import { DOCK_MIN_WIDTH, CHAT_PREFERRED_WIDTH } from './width.js';
import { splitChatHost, sizeSplitChats, clearSplitChatHost } from './split-chat-dock.js';
import { elementScale } from '../workspace/separator.js';
import { measureWork } from '../../shared/performance.js';
const SLOT = 'data-palboo-dock';
const OWN_UI = `[${SLOT}],[data-companion-stepwise-root],[data-palboo-features-root]`;
const FRAMES =
  '.app-shell-main-content-frame,[class*="_MainContentFrame_"],[data-app-shell-thread-edge-divider],[data-app-shell-tabs]';
const CHAT_CONTENT = `${MAIN_CONTENT},${TAB}`;
const SURFACE_CHANGES = `${RIGHT_PANEL},${FRAMES},${CHAT_CONTENT},[role="dialog"],dialog`;
const HOST_CONTENT =
  '.thread-scroll-container,[data-codex-composer-root],[data-codex-composer],.ProseMirror,.messaging-root.messaging-embedded';
const STRUCTURE = `${SURFACE_CHANGES},${HOST_CONTENT}`;
const visible = visibleSurface;

function chatHost(content) {
  const row = content.parentElement;
  if (!visible(row) || content.matches(OWN_UI) || !visible(content)) return null;
  const style = getComputedStyle(row);
  if (
    style.display !== 'flex' ||
    style.flexDirection !== 'row' ||
    getComputedStyle(content).flexGrow === '0'
  )
    return null;
  const kind = dockContentKind(content);
  return kind ? { row, content, kind, adjacent: content.matches(CHAT_CONTENT) } : null;
}

// App 原生 Chat 有自己的嵌套回答标记。宿主没有旧版 frame 时，从已确认
// 的聊天向外找到能同时容纳正文和输入框的横排，最多查到本聊天的宿主边界。
function nativeChatHost(scope) {
  const threads = scopedChatNodes(scope, '.thread-scroll-container');
  if (threads.length !== 1) return null;
  const [thread] = threads;
  if (!thread.querySelector('[data-chatgpt-search-unit-key] [data-conversation-role="assistant"]'))
    return null;
  const pane = thread.closest(`${CHAT_CONTENT},[data-pip-anchor-host="codex-main-thread"]`);
  if (!pane) return null;
  for (let content = thread; content && pane.contains(content); content = content.parentElement) {
    const host = chatHost(content);
    if (host) return { ...host, adjacent: true };
  }
  return null;
}

export function findDockHost() {
  const surface = foregroundSurface();
  if (surface) return surface.row ? surface : null;
  const recent = recentChatSurface();
  const shared = splitChatHost(recent);
  if (shared) return shared;
  // 先收集不同的宿主内容节点，再核验几何；嵌套标记只占一个侧栏位置。
  const contents = new Set(document.querySelectorAll(CHAT_CONTENT));
  for (const frame of document.querySelectorAll(FRAMES)) {
    if (!visible(frame) || (recent && !recent.contains(frame) && !frame.contains(recent))) continue;
    for (const row of frame.children) for (const child of row.children) contents.add(child);
  }
  const hosts = [];
  for (const content of contents) {
    if (recent && !recent.contains(content)) continue;
    const host = chatHost(content);
    if (host) hosts.push(host);
  }
  if (!hosts.length) return nativeChatHost(recent || document);
  const main = hosts.filter((host) => !host.content.closest(TAB));
  const peers = main.length ? main : hosts;
  const panes = peers.filter(
    (host) => !peers.some((other) => other !== host && host.content.contains(other.content)),
  );
  return panes.length === 1 ? panes[0] : null;
}

export function dockWidthLimit(host = findDockHost()) {
  if (!host) return DOCK_MIN_WIDTH;
  if (host.peer) return Math.max(DOCK_MIN_WIDTH, host.row.clientWidth - 2 * CHAT_PREFERRED_WIDTH);
  const slot = host.row.querySelector(`[${SLOT}]`);
  const available = Math.min(
    host.row.getBoundingClientRect().width,
    host.content.getBoundingClientRect().width + (slot?.getBoundingClientRect().width || 0),
  );
  return Math.max(DOCK_MIN_WIDTH, available / elementScale(host.row).x - CHAT_PREFERRED_WIDTH);
}

// Predict the same trailing edge without opening a second sidebar or moving the chat.
export function dockReturnRect(preferred) {
  const host = findDockHost();
  if (!host) return null;
  const bounds = host.row.getBoundingClientRect();
  const scale = elementScale(host.row).x;
  const room = host.peer
    ? host.row.clientWidth
    : Math.min(bounds.width, host.content.getBoundingClientRect().width) / scale;
  const drawer = host.peer && room < 2 * CHAT_PREFERRED_WIDTH + DOCK_MIN_WIDTH;
  const width =
    Math.min(Math.max(DOCK_MIN_WIDTH, preferred), drawer ? room : dockWidthLimit(host)) * scale;
  const top = Math.max(48, bounds.top);
  const right = host.adjacent ? host.content.getBoundingClientRect().right : bounds.right;
  if (!(width > 0 && width <= room * scale && bounds.bottom - top >= 426)) return null;
  return {
    left: right - width,
    top,
    width,
    height: bounds.bottom - top,
    right,
    bottom: bounds.bottom,
  };
}

// Historical messages restored by Palboo may be many screens above the current turn.
// Keep their actual height during motion. Chromium can lay them out immediately
// if the reader scrolls to them, selects text there or uses find-in-page.
function deferOffscreenHistory(content) {
  const sections = scopedChatNodes(content, 'section[data-palboo-side-chat="transcript"]', true);
  if (sections.length !== 1) return null;
  const [section] = sections;
  const scroll = section.closest('.thread-scroll-container');
  if (!scroll || !content.contains(scroll) || section.hasAttribute('data-before-composer'))
    return null;
  const viewport = scroll.getBoundingClientRect();
  const bounds = section.getBoundingClientRect();
  if (
    !viewport.height ||
    !bounds.height ||
    (bounds.bottom > viewport.top && bounds.top < viewport.bottom)
  )
    return null;
  const style = getComputedStyle(section);
  const contentHeight =
    section.clientHeight - parseFloat(style.paddingTop) - parseFloat(style.paddingBottom);
  section.style.setProperty('--palboo-history-block-size', contentHeight + 'px');
  section.setAttribute('data-palboo-dock-reflow', '');
  return () => {
    section.removeAttribute('data-palboo-dock-reflow');
    section.style.removeProperty('--palboo-history-block-size');
  };
}

export function createDock(onChange, beforeMove = () => {}) {
  let host = null,
    slot = null,
    frame = 0,
    fingerprint = '';
  let options = { width: 340, open: true, detached: false };
  let destroyed = false;
  let observer = null;
  let attachedRoot = null;
  let dockExpanded = false;
  let allocatedWidth = null;
  let preferredWidth = null;
  let chatReserve = CHAT_PREFERRED_WIDTH;
  let drawer = false,
    drawerOpen = false;
  let hostResize = null;
  let preview = null;
  let restoreHistory = null;
  let hoverHandoffFrame = 0;
  let motion = null,
    motionWidth = 0,
    desiredOpen = null,
    keyboard = false,
    instant = false;
  const reduced = matchMedia('(prefers-reduced-motion: reduce)');
  function stopMotion() {
    cancelAnimationFrame(hoverHandoffFrame);
    hoverHandoffFrame = 0;
    motion?.cancel();
    motion = null;
    restoreHistory?.();
    restoreHistory = null;
    if (slot) {
      delete slot.dataset.dockMotion;
      delete slot.dataset.dockHoverHandoff;
      slot.style.removeProperty('--csw-dock-motion-width');
      slot.style.overflow = 'visible';
    }
    if (attachedRoot) attachedRoot.inert = false;
  }
  function settleMotion() {
    instant = true;
    schedule();
  }
  function inputMode(event) {
    keyboard = event.type === 'keydown';
    if (keyboard && motion) settleMotion();
  }
  const schedule = () => {
    if (!destroyed && !frame)
      frame = requestAnimationFrame(() => {
        frame = 0;
        update();
      });
  };
  function onHostInteraction(event) {
    if (event.target instanceof Element && event.target.closest(PALBOO_SURFACES)) return;
    schedule();
  }
  const mutations = new MutationObserver((records) =>
    measureWork('dock-observer', () => {
      // The queued frame already reads the latest host and slot.
      if (frame) return;
      if (
        (slot && !slot.isConnected) ||
        records.some((record) => {
          const target = record.target;
          if (!(target instanceof Element) || target.closest(OWN_UI)) return false;
          if (record.type === 'attributes') {
            return (
              target.matches(STRUCTURE) ||
              record.attributeName === 'data-app-shell-active-page' ||
              record.attributeName === 'data-app-shell-focus-area' ||
              record.attributeName === 'data-app-shell-tabs' ||
              target === host?.content ||
              target === host?.peer ||
              target.contains(host?.row) ||
              record.attributeName === 'role' ||
              record.attributeName === 'data-codex-composer-root' ||
              record.attributeName === 'data-codex-composer' ||
              record.attributeName === 'data-markdown-copy-content' ||
              (HOME_COMPOSER_ATTRIBUTES.includes(record.attributeName || '') &&
                !!target.closest('[data-app-shell-main-content-layout="default"]')) ||
              (!target.closest('.thread-scroll-container') &&
                !!target.querySelector('[role="dialog"],dialog'))
            );
          }
          return [...record.addedNodes, ...record.removedNodes].some(
            (node) =>
              node instanceof Element &&
              !node.matches(OWN_UI) &&
              (target === host?.row ||
                node.matches(STRUCTURE) ||
                !!node.querySelector(STRUCTURE) ||
                node.contains(host?.row)),
          );
        })
      )
        schedule();
    }),
  );
  mutations.observe(document.body, {
    childList: true,
    subtree: true,
    attributes: true,
    attributeFilter: [
      'open',
      'aria-hidden',
      'aria-modal',
      'aria-selected',
      'hidden',
      'inert',
      'style',
      'class',
      'role',
      'data-state',
      'data-app-shell-active-page',
      'data-app-shell-main-content-layout',
      'data-app-shell-focus-area',
      'data-app-shell-tabs',
      'data-app-shell-tab-panel-controller',
      'data-tab-id',
      'data-codex-composer-root',
      'data-codex-composer',
      'data-markdown-copy-content',
      ...HOME_COMPOSER_ATTRIBUTES,
    ],
  });
  window.addEventListener('resize', settleMotion);
  reduced.addEventListener('change', settleMotion);
  document.addEventListener('keydown', inputMode, true);
  document.addEventListener('pointerdown', inputMode, true);
  document.addEventListener('focusin', onHostInteraction);
  document.addEventListener('pointerdown', onHostInteraction);
  document.addEventListener('pointerdown', startHostResize, true);
  window.addEventListener('pointermove', moveHostResize, true);
  window.addEventListener('pointerup', endHostResize, true);
  window.addEventListener('pointercancel', endHostResize, true);
  window.addEventListener('lostpointercapture', endHostResize, true);
  function startHostResize(event) {
    if (event.button !== 0 || !dockExpanded || !slot || host?.peer) return;
    const separator = event.target instanceof Element && event.target.closest('[role="separator"]');
    if (!separator || separator.closest(OWN_UI)) return;
    const bounds = separator.getBoundingClientRect();
    const rect = slot.getBoundingClientRect();
    // Only the host divider bordering this chat; never intercept its gesture.
    if (
      bounds.height <= bounds.width ||
      Math.abs((bounds.left + bounds.right) / 2 - rect.right) > 24
    )
      return;
    hostResize = { pointerId: event.pointerId, left: rect.left };
    chatReserve = Math.min(
      CHAT_PREFERRED_WIDTH,
      host.content.getBoundingClientRect().width / elementScale(host.row).x,
    );
  }
  function moveHostResize(event) {
    if (hostResize?.pointerId === event.pointerId) schedule();
  }
  function endHostResize(event) {
    if (!hostResize || (event.pointerId !== undefined && event.pointerId !== hostResize.pointerId))
      return;
    update();
    hostResize = null;
  }
  function unavailable(suspended) {
    removeSlot();
    publish({ status: suspended ? 'suspended' : 'unsupported', rect: null });
  }
  function removeSlot() {
    stopMotion();
    desiredOpen = null;
    if (slot) beforeMove();
    observer?.disconnect();
    observer = null;
    if (attachedRoot) {
      if (attachedRoot.parentElement !== document.body) document.body.append(attachedRoot);
      delete attachedRoot.dataset.dockMounted;
    }
    if (host?.peer) clearSplitChatHost(host);
    drawer = drawerOpen = false;
    host?.row.removeAttribute('data-palboo-chat-row');
    host?.content.removeAttribute('data-palboo-chat-content');
    slot?.remove();
    slot = null;
    host = null;
    allocatedWidth = null;
    preferredWidth = null;
    chatReserve = CHAT_PREFERRED_WIDTH;
    hostResize = null;
    preview = null;
  }
  function update(next, entering = false) {
    if (destroyed) return;
    // A split host reports both chat panes and the spacer on every frame.
    // Their intermediate sizes are not new dock preferences. The transfer
    // releases with a fresh measurement, even after a resize or interruption.
    if (!next && slot?.isConnected && slot.hasAttribute('data-dock-transfer')) return;
    if (
      next &&
      slot?.isConnected &&
      !instant &&
      Object.keys(next).every((key) => options[key] === next[key])
    )
      return;
    if (next) options = next;
    return measureWork('dock-layout', () => updateLayout(entering));
  }
  function updateLayout(entering) {
    const found = findDockHost();
    if (!found) {
      unavailable(!!foregroundSurface());
      return;
    }
    if (
      host?.row !== found.row ||
      host?.content !== found.content ||
      host?.peer !== found.peer ||
      !slot?.isConnected
    ) {
      removeSlot();
      host = found;
      if (host.dialog) {
        host.row.setAttribute('data-palboo-chat-row', 'true');
        host.content.setAttribute('data-palboo-chat-content', 'true');
      }
      slot = document.createElement('aside');
      slot.setAttribute(SLOT, 'true');
      slot.setAttribute('aria-label', tr('Palboo 工作台入口'));
      slot.style.cssText =
        'order:1;flex:0 0 auto;min-width:0;position:relative;align-self:stretch;overflow:visible;padding:0;border:0;margin:0;box-sizing:border-box;';
      if (host.peer) {
        host.row.setAttribute(
          'data-palboo-split-row',
          getComputedStyle(host.row).position === 'static' ? 'static' : '',
        );
        host.content.setAttribute('data-palboo-split-main', '');
        host.peer.setAttribute('data-palboo-split-peer', '');
        slot.style.order = getComputedStyle(host.peer).order;
        host.row.append(slot);
      } else if (host.adjacent) {
        slot.style.order = getComputedStyle(host.content).order;
        host.content.after(slot);
      } else host.row.append(slot);
      // During the width animation, the slot borrows space from the same chat.
      // ResizeObserver delivers both sizes after layout. Keep native resizes,
      // including a sibling taking space while the row itself stays the same size.
      const chat = host.content;
      const dockSlot = slot;
      let lastChatSize = null;
      let lastSlotSize = null;
      observer = new ResizeObserver((entries) => {
        if (dockSlot !== slot) return;
        const chatSize = entries.find((entry) => entry.target === chat)?.contentRect;
        const slotSize = entries.find((entry) => entry.target === dockSlot)?.contentRect;
        const onlyMotion =
          motion &&
          entries.length === 2 &&
          chatSize &&
          slotSize &&
          lastChatSize &&
          lastSlotSize &&
          chatSize.height === lastChatSize.height &&
          slotSize.height === lastSlotSize.height &&
          chatSize.width + slotSize.width === lastChatSize.width + lastSlotSize.width;
        if (chatSize) lastChatSize = chatSize;
        if (slotSize) lastSlotSize = slotSize;
        if (!onlyMotion && !(entries.length === 1 && slotSize)) schedule();
      });
      observer.observe(host.row);
      observer.observe(chat);
      observer.observe(dockSlot);
      if (host.peer) observer.observe(host.peer);
      if (host.dialog) observer.observe(host.dialog);
    }
    const bounds = host.row.getBoundingClientRect();
    const scale = elementScale(host.row).x;
    // 共用侧栏按整条分栏量宽；单聊天按正文与自身占位量宽。
    const previousRect = slot.getBoundingClientRect();
    const availableWidth = host.peer
      ? host.row.clientWidth
      : Math.min(bounds.width, host.content.getBoundingClientRect().width + previousRect.width) /
        scale;
    if (allocatedWidth === null || preferredWidth !== options.width) {
      allocatedWidth = options.width;
      preferredWidth = options.width;
      chatReserve = CHAT_PREFERRED_WIDTH;
    }
    if (hostResize && options.open)
      allocatedWidth = Math.max(DOCK_MIN_WIDTH, (previousRect.right - hostResize.left) / scale);
    const reserve = host.peer
      ? 2 * CHAT_PREFERRED_WIDTH
      : preview
        ? CHAT_PREFERRED_WIDTH
        : chatReserve;
    // Leave a small margin when returning to docking near a window-size boundary.
    const useDrawer = !!host.peer && availableWidth < reserve + DOCK_MIN_WIDTH + (drawer ? 16 : 0);
    if (useDrawer !== drawer) {
      preview = null;
      stopMotion();
      desiredOpen = null;
      drawer = useDrawer;
      drawerOpen = false;
      slot.toggleAttribute('data-split-drawer', drawer);
    }
    if (host.peer) sizeSplitChats(host);
    if (options.enabled === false) drawerOpen = false;
    const requestedWidth = drawer
      ? Math.min(allocatedWidth, availableWidth)
      : Math.min(
          preview?.width ?? allocatedWidth,
          Math.max(DOCK_MIN_WIDTH, availableWidth - reserve),
        );
    const enough =
      availableWidth >= requestedWidth && bounds.bottom - Math.max(bounds.top, 48) >= 426;
    // 空间变化只是暂时让位；聊天切换不能覆盖用户的开合意愿。
    const returnExpanded = (drawer ? drawerOpen : (preview?.open ?? options.open)) && enough;
    const expanded = !options.detached && returnExpanded;
    const width = expanded ? requestedWidth : 0;
    const changed = desiredOpen !== null && desiredOpen !== expanded;
    const from = previousRect.width / scale;
    // Preserve the closing content width when release restores the saved preference.
    if (changed || instant) stopMotion();
    else if (motion && expanded && motionWidth !== requestedWidth) {
      if (preview) {
        // Keep the opening timeline while the pointer continues past the minimum.
        const first = motion.effect.getKeyframes()[0].width;
        motion.effect.setKeyframes([{ width: first }, { width: `${width}px` }]);
        motionWidth = requestedWidth;
        slot.style.setProperty('--csw-dock-motion-width', `${motionWidth}px`);
      } else stopMotion();
    }
    const animate =
      changed &&
      enough &&
      !options.detached &&
      !keyboard &&
      !reduced.matches &&
      !instant &&
      attachedRoot &&
      Math.abs(from - width) > 1;
    if (animate && !drawer) restoreHistory = deferOffscreenHistory(host.content);
    // Reserve the final rectangle before the first width write. When two
    // chats share a row, both should rewrap only once, at the handoff.
    const stagingSplit = entering && host.peer && expanded && !drawer;
    if (stagingSplit) slot.dataset.dockTransfer = 'in';
    if (slot.style.width !== `${width}px`) slot.style.width = `${width}px`;
    if (animate) {
      motionWidth = requestedWidth;
      slot.dataset.dockMotion = expanded ? 'opening' : 'closing';
      slot.style.overflow = 'hidden';
      slot.style.setProperty('--csw-dock-motion-width', `${requestedWidth}px`);
      attachedRoot.inert = true;
      const animation = slot.animate([{ width: `${from}px` }, { width: `${width}px` }], {
        duration: 220 * Math.min(1, Math.abs(from - width) / requestedWidth),
        easing: 'cubic-bezier(.22,1,.36,1)',
      });
      // Home, Dots and long side-chat histories can take a frame to lay out.
      // Start a fully closed reveal on this frame; keep reversals on their own timeline.
      if (
        expanded &&
        from === 0 &&
        (found.kind === 'new-chat' || found.kind === 'dots' || restoreHistory) &&
        document.timeline.currentTime !== null
      )
        animation.startTime = document.timeline.currentTime;
      motion = animation;
      animation.finished
        .then(() => {
          if (destroyed || motion !== animation) return;
          stopMotion();
          if (expanded && slot) {
            // Let the browser move hover from the slot to the newly interactive workbench.
            const revealed = slot;
            revealed.dataset.dockHoverHandoff = '';
            hoverHandoffFrame = requestAnimationFrame(() => {
              hoverHandoffFrame = requestAnimationFrame(() => {
                delete revealed.dataset.dockHoverHandoff;
                hoverHandoffFrame = 0;
              });
            });
          }
          update();
        })
        .catch(() => {});
    }
    desiredOpen = expanded;
    instant = false;
    const presenting = expanded || !!motion;
    if (dockExpanded && !presenting) beforeMove();
    dockExpanded = presenting;
    slot.dataset.expanded = String(presenting);
    placeRoot();
    slot.dataset.reason = enough ? '' : 'space';
    const rect = slot.getBoundingClientRect();
    const scaleY = slot.offsetHeight > 0 ? rect.height / slot.offsetHeight : 1;
    slot.style.setProperty('--csw-dock-inset', `${Math.max(0, 48 - rect.top) / scaleY}px`);
    // 确认宿主真的让出了空间；失败时撤销，不用浮层冒充停靠。
    if (
      (!drawer &&
        !stagingSplit &&
        (host.peer || host.content).getBoundingClientRect().right > rect.left + 1) ||
      rect.right > bounds.right + 1
    ) {
      unavailable(!!host.dialog);
      return;
    }
    publish({
      status: presenting ? 'open' : options.detached ? 'detached' : enough ? 'closed' : 'space',
      transient: !!host.dialog,
      rect: {
        left: motion ? rect.right - motionWidth * scale : rect.left,
        top: Math.max(rect.top, 48),
        width: motion ? motionWidth * scale : rect.width,
        scale,
        maxWidth: Math.max(
          DOCK_MIN_WIDTH,
          availableWidth - (host.peer ? reserve : CHAT_PREFERRED_WIDTH),
        ),
        height: rect.bottom - Math.max(rect.top, 48),
        right: rect.right,
        bottom: rect.bottom,
        anchor: {
          left: returnExpanded ? rect.right - requestedWidth * scale : rect.right,
          top: Math.max(rect.top, 48),
          right: rect.right,
          bottom: returnExpanded ? rect.bottom : Math.max(rect.top, 48),
          width: returnExpanded ? requestedWidth * scale : 0,
          height: returnExpanded ? rect.bottom - Math.max(rect.top, 48) : 0,
        },
      },
    });
  }
  function publish(value) {
    const key = JSON.stringify(value);
    if (key === fingerprint) return;
    fingerprint = key;
    onChange(value);
  }
  function placeRoot() {
    if (!attachedRoot) return;
    const parent = dockExpanded && slot ? slot : document.body;
    if (attachedRoot.parentElement !== parent) {
      attachedRoot.dataset.dockMoved = 'true';
      parent.append(attachedRoot);
    }
    if (dockExpanded && slot) attachedRoot.dataset.dockMounted = 'true';
    else delete attachedRoot.dataset.dockMounted;
  }
  // Keep the slot until the chat has recovered its width, but move the one
  // live workspace to its destination immediately after the owner commits.
  function reserve(leaving = false) {
    if (!dockExpanded || !slot?.isConnected || !attachedRoot) return;
    const element = slot;
    const scale = elementScale(host.row).x;
    const width = element.getBoundingClientRect().width / scale;
    if (!width || !Number.isFinite(width)) {
      delete element.dataset.dockTransfer;
      schedule();
      return;
    }
    const restore = drawer || host.peer ? null : deferOffscreenHistory(host.content);
    element.dataset.dockTransfer = leaving ? 'out' : 'in';
    if (leaving) {
      dockExpanded = false;
      placeRoot();
      attachedRoot = null;
      element.style.width = '0px';
    } else {
      element.style.setProperty('--csw-dock-transfer-width', width + 'px');
    }
    return {
      slot: element,
      width,
      scale,
      release() {
        restore?.();
        element.style.removeProperty('--csw-dock-transfer-width');
        delete element.dataset.dockTransfer;
        if (leaving) removeSlot();
        else if (!destroyed) schedule();
      },
    };
  }
  return {
    update,
    reserve,
    setDrawerOpen(open, immediate = false) {
      if (!drawer) return false;
      if (immediate) instant = true;
      drawerOpen = open ?? !drawerOpen;
      update();
      return true;
    },
    previewResize(next) {
      if (destroyed || drawer || !slot?.isConnected) return;
      preview = next;
      update();
    },
    resize(width) {
      instant = !preview;
      preview = null;
      allocatedWidth = width;
      preferredWidth = width;
      chatReserve = CHAT_PREFERRED_WIDTH;
    },
    attachRoot(root) {
      if (destroyed) return;
      attachedRoot = root;
      placeRoot();
    },
    reopen() {
      update({ ...options, open: true });
    },
    destroy(transfer = false) {
      if (destroyed) return;
      destroyed = true;
      mutations.disconnect();
      observer?.disconnect();
      window.removeEventListener('resize', settleMotion);
      reduced.removeEventListener('change', settleMotion);
      document.removeEventListener('keydown', inputMode, true);
      document.removeEventListener('pointerdown', inputMode, true);
      document.removeEventListener('focusin', onHostInteraction);
      document.removeEventListener('pointerdown', onHostInteraction);
      document.removeEventListener('pointerdown', startHostResize, true);
      window.removeEventListener('pointermove', moveHostResize, true);
      window.removeEventListener('pointerup', endHostResize, true);
      window.removeEventListener('pointercancel', endHostResize, true);
      window.removeEventListener('lostpointercapture', endHostResize, true);
      cancelAnimationFrame(frame);
      if (transfer) {
        stopMotion();
        const held = reserve(true);
        if (held) return held;
      }
      removeSlot();
      attachedRoot = null;
    },
  };
}
