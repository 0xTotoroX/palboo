/* [INPUT]: Leased read-only Chat settings, Chat DOM adapter and shared outline controller/view.
 * [OUTPUT]: Native answer-row buttons and an isolated outline surface sharing one turn snapshot per scan; confirmed navigation preempts pending scans and yields the first frame of a fresh transcript, and a pending outline follows observed stop and historical row changes, retrying unobserved geometry and coalescing scrolls at the streaming tail.
 * [POS]: Standalone Chat entry. The shared reading controller follows the open outline and preserves manual pins during reload.
 * [PROTOCOL]: 变更时更新此头部，然后检查 AGENTS.md。 */
import { titles } from '../shared/features';
import { STREAM_IDLE_MS } from '../shared/constants.js';
import { createChatModelPanel } from './chat-model-panel.js';
import { createChatContext, chatConversationId, chatRouteOwnership } from './chat-context.js';
import { CHAT_SCOPE_ATTRIBUTES } from './page-context.js';
import { composerDraftText, streamingReplyChange, textMutation } from './message-dom.js';
import { assistantMessageFromTurnAnchor } from './context.js';
import { createOutlineController, observeOutlineRowSizes } from './outline.js';
import { createOutlineState, hashText } from './runtime/state.js';
import {
  alignOutlineNestedText,
  attachOutlineEvents,
  destroyOutlineFeedback,
  outlineHtml,
  syncOutlineAvailability,
} from '../features/outline/view.js';
import { setLocale, getLocale, tr } from '../shared/i18n.js';
import { iconSvg } from '../shared/icons/index.js';
import contentCss from '../features/content.css';
import surfaceCss from '../surfaces/workspace/content.css';
import chatCss from './chat-outline.css';
import hostCss from './chat-outline-host.css';

// A navigation script can run on another origin after its target navigates away.
if (
  location.origin === 'https://chatgpt.com' &&
  window.top === window &&
  !/^\/(?:api|backend-api|auth|cdn|assets|_next)(?:\/|$)/.test(location.pathname)
) {
  const host = /** @type {any} */ (window);
  host.__palbooChatOutlinePending?.();
  const install = () => {
    delete host.__palbooChatOutlinePending;
    const previous = host.__palbooChatOutline?.handoff?.();
    host.__palbooChatOutline?.destroy();
    let active = true;
    let enabled = false;
    let lease = performance.now();
    let scanTimer = 0;
    let immediateScan = false;
    let routeFrame = 0;
    let verifyAfterFrame = false;
    let streamingRetry = 0;
    let scrollTimer = 0;
    let scrollDeadline = 0;
    let streamingStop = null;
    let streamingReply = null;
    let streamingRows = null;
    let session = chatConversationId();
    let rendered = '';
    let renderedReply = '';
    let opener = null;
    let restoredScroll = previous?.session === session ? previous.scroll : null;
    const outline = createOutlineState({});
    const hostStyle = document.createElement('style');
    hostStyle.dataset.palbooChatOutlineStyle = '';
    hostStyle.textContent = `${hostCss}`;
    const container = document.createElement('aside');
    container.dataset.palbooChatOutline = '';
    container.hidden = true;
    const shadow = container.attachShadow({ mode: 'open' });
    const style = document.createElement('style');
    style.textContent = `${surfaceCss}${contentCss}${chatCss}`;
    shadow.append(style);
    const view = document.createElement('section');
    view.className = 'feature-view';
    view.setAttribute('role', 'region');
    view.innerHTML =
      '<header class="feature-head"><strong></strong><button type="button" data-refresh></button><button type="button" data-close></button></header><div class="feature-body"></div>';
    shadow.append(view);
    const body = view.querySelector('.feature-body');
    const modelPanel = createChatModelPanel(container, shadow, view, hostStyle);
    const shellState = {
      activeTab: 'outline',
      layoutMode: /** @type {const} */ ('workbench'),
      panel: shadow,
    };
    const context = createChatContext(() => active && enabled);
    const render = () => {
      if (!active) return;
      view.setAttribute('aria-label', titles.outline);
      view.querySelector('strong').textContent = titles.outline;
      for (const [selector, icon, label] of [
        ['[data-refresh]', 'refresh', '刷新大纲'],
        ['[data-close]', 'close', '关闭'],
      ]) {
        const button = view.querySelector(selector);
        button.setAttribute('aria-label', tr(label));
        button.setAttribute('title', tr(label));
        if (!button.firstChild) button.innerHTML = iconSvg(icon);
      }
      // Availability does not replace cached rows or the reader's scroll position.
      const fingerprint = `${getLocale()}|${outline.outlineContext?.sessionId || ''}|${outline.outlineContext?.assistantMessageId || ''}|${outline.outlinePinnedTurnKey}|${outline.outlineFingerprint}|${outline.outlineItems.length ? 'items' : outline.outlineStatus}`;
      if (rendered !== fingerprint) {
        const reply = outline.outlineContext?.assistantMessageId || '';
        const scroll = reply === renderedReply ? body.scrollTop : 0;
        renderedReply = reply;
        body.innerHTML = outlineHtml(outline);
        attachOutlineEvents(body, (command, data) => {
          if (command === 'outline-jump') controller.outlineJumpTo(data.id);
          if (command === 'outline-anchor') controller.outlineJumpToAnchor(data.anchor);
          if (command === 'outline-latest') controller.followLatestOutline();
        });
        alignOutlineNestedText(body);
        body.scrollTop = restoredScroll ?? scroll;
        if (outline.outlineItems.length) restoredScroll = null;
        rendered = fingerprint;
      }
      syncOutlineAvailability(view, outline, !context.bindingSourceReady());
    };
    const schedule = (delay = 80, urgent = false) => {
      if (!active || !enabled || routeFrame || (scanTimer && (!urgent || immediateScan))) return;
      if (scanTimer) clearTimeout(scanTimer);
      immediateScan = delay === 0;
      scanTimer = window.setTimeout(() => {
        scanTimer = 0;
        scan();
      }, delay);
    };
    // A width change can end generation without removing the stop button. Observe its
    // rendered size once instead of forcing layout after each appended text node.
    const checkStop = () => {
      if (
        streamingStop &&
        (!streamingStop.isConnected || !streamingStop.getBoundingClientRect().width)
      )
        schedule(0, true);
    };
    const stopSize = new ResizeObserver(checkStop);
    function trackStreaming(reply = null, stop = null, rows = [], newest = '') {
      clearTimeout(scrollTimer);
      scrollTimer = 0;
      clearTimeout(streamingRetry);
      streamingRetry = 0;
      streamingRows?.disconnect();
      streamingRows = null;
      if (stop && reply && rows.at(-1)?.key === newest) {
        const history = rows.slice(0, -1);
        if (history.every((entry) => entry.reply)) {
          const missing = history.filter((entry) => !entry.row);
          const visible = missing.length ? history.filter((entry) => entry.row) : history;
          streamingRows = observeOutlineRowSizes(visible, () => schedule(0, true));
          // A hidden action row cannot be observed yet. Check only those replies, even
          // when the outline is closed or showing history. DOM changes still trigger scans.
          if (missing.length) {
            const checkMissing = () => {
              streamingRetry = 0;
              if (
                !stop.isConnected ||
                session !== chatConversationId() ||
                missing.some(
                  ({ reply }) => !reply.isConnected || context.actionRowForMessage(reply),
                )
              )
                schedule(0, true);
              else streamingRetry = window.setTimeout(checkMissing, STREAM_IDLE_MS);
            };
            streamingRetry = window.setTimeout(checkMissing, STREAM_IDLE_MS);
          }
        }
      }
      streamingReply = reply;
      if (stop === streamingStop) return;
      stopSize.disconnect();
      streamingStop = stop;
      if (stop) stopSize.observe(stop, { box: 'border-box' });
    }
    function resetSession(current) {
      trackStreaming();
      session = current;
      controller.resetOutlineFeature();
      destroyOutlineFeedback(view);
      body.scrollTop = 0;
      rendered = '';
    }
    function cancelRouteFrame() {
      cancelAnimationFrame(routeFrame);
      routeFrame = 0;
      verifyAfterFrame = false;
    }
    function queueRouteScan() {
      routeFrame = 0;
      schedule(0, true);
    }
    function prioritizeRoute() {
      if (!active || !enabled) return false;
      const current = chatConversationId();
      if (
        !current ||
        current === session ||
        chatRouteOwnership(current, context.chatRoot()) !== 'confirmed'
      )
        return false;
      if (!document.hidden && !document.querySelector('[data-palboo-outline-reply]')) {
        // A freshly replaced transcript has no old buttons to reconcile. Invalidate the
        // old reader now, then let the native text paint before scanning all action rows.
        resetSession(current);
        if (!container.hidden && !modelPanel.active()) render();
        clearTimeout(scanTimer);
        scanTimer = 0;
        verifyAfterFrame = true;
        if (!routeFrame) routeFrame = requestAnimationFrame(queueRouteScan);
      } else {
        cancelRouteFrame();
        schedule(0, true);
      }
      return true;
    }
    const controller = createOutlineController({
      ...context,
      outlineState: outline,
      shellState,
      IS_POPOUT: false,
      isCurrentRuntime: () => active,
      outlineEnabled: () => active && enabled,
      canFollowReading: () => !container.hidden && !modelPanel.active(),
      decorateReplyButton: (button) => {
        button.style.cssText =
          'min-width:28px;min-height:28px;display:inline-flex;align-items:center;justify-content:center';
        button.querySelector('svg').style.cssText = 'width:18px;height:18px;flex:none';
      },
      scrollBehavior: () =>
        matchMedia('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth',
      contentSafeBounds: () => ({
        top: 56,
        left: 0,
        right: innerWidth,
        bottom: innerHeight,
        width: innerWidth,
        height: innerHeight - 56,
      }),
      emitSignal: (name, payload) => {
        if (name === 'render') render();
        else if (name === 'scan' && payload === STREAM_IDLE_MS) {
          // A missing native row can return through CSS alone. Its fallback must never
          // occupy the scan timer used by a real navigation, stop or transcript change.
          if ((!streamingRows || !streamingStop?.isConnected) && !streamingRetry)
            streamingRetry = window.setTimeout(() => {
              streamingRetry = 0;
              schedule(0, true);
            }, STREAM_IDLE_MS);
        } else if (name === 'scan') schedule(typeof payload === 'number' ? payload : 80);
      },
    });
    const close = () => {
      container.hidden = true;
      destroyOutlineFeedback(view);
      if (opener?.isConnected) opener.focus({ preventScroll: true });
    };
    const reveal = () => {
      modelPanel.leave();
      opener = document.activeElement;
      if (!container.isConnected) document.body.append(container);
      container.hidden = false;
      render();
      view.querySelector('button').focus({ preventScroll: true });
    };
    function scan() {
      if (!active || !enabled) return;
      const current = chatConversationId();
      const root = context.chatRoot();
      if (verifyAfterFrame) {
        const owner = chatRouteOwnership(current, root);
        if (owner === 'conflict') return;
        if (current !== session && prioritizeRoute()) return;
        verifyAfterFrame = false;
        if (owner !== 'confirmed') {
          schedule(); // Unannotated hosts keep the ordinary structural debounce.
          return;
        }
      }
      if (current !== session) resetSession(current);
      if (!context.bindingSourceReady(root)) {
        trackStreaming();
        controller.clearOutlineReplyControls();
        render();
        return;
      }
      // This index belongs to this synchronous scan only. Each later click rereads its turn.
      const speakersByTurn = new Map();
      const turns = context.conversationTurnElements(root, speakersByTurn);
      const latest = context.latestConversationTurn(root, turns, speakersByTurn);
      const stop = latest && context.visibleStopButton();
      const busy = Boolean(stop);
      const rows = controller.syncOutlineReplyControls(
        reveal,
        latest?.turnKey,
        turns,
        busy,
        speakersByTurn,
        root,
      );
      trackStreaming(busy ? latest.assistantNode : null, stop || null, rows, latest?.turnKey);
      if (container.hidden || modelPanel.active()) return;
      if (outline.outlineSelectedTurnKey) controller.syncSelectedOutline();
      else {
        const message = assistantMessageFromTurnAnchor(latest);
        if (
          outline.outlineContext?.assistantMessageId !== context.assistantMessageId(message) ||
          outline.outlineSourceHash !== hashText(message?.text || '') ||
          outline.outlineMessage !== message?.node ||
          busy ||
          outline.outlineStatus === 'idle' ||
          outline.outlineStatus === 'pending' ||
          (message?.node?.isConnected
            ? outline.outlineStatus === 'unavailable'
            : outline.outlineStatus !== 'unavailable')
        )
          void controller.refreshOutline();
      }
      render();
    }
    const own = (node) =>
      node instanceof Element &&
      Boolean(
        node.closest(
          '[data-palboo-chat-outline],[data-palboo-outline-reply],[data-palboo-chat-outline-style]',
        ),
      );
    const observer = new MutationObserver((records) => {
      if (!enabled || (scanTimer && immediateScan) || prioritizeRoute() || scanTimer) return;
      const currentStream = streamingStop?.isConnected && session === chatConversationId();
      if (
        records.some((record) => {
          // Incomplete text cannot supply a new outline. A stop control, route, row or
          // historical answer changing still requires the usual identity and geometry checks.
          if (
            currentStream &&
            (streamingRows || textMutation(record)) &&
            streamingReplyChange(record, streamingReply)
          )
            return false;
          const target =
            record.target instanceof Element ? record.target : record.target.parentElement;
          if (own(target) || composerDraftText(target, record)) return false;
          if (
            CHAT_SCOPE_ATTRIBUTES.has(record.attributeName) &&
            !target.closest('.thread-scroll-container') &&
            !target.querySelector('.thread-scroll-container')
          )
            return false;
          return (
            record.type !== 'childList' ||
            [...record.addedNodes, ...record.removedNodes].some((node) => !own(node))
          );
        })
      )
        schedule();
    });
    view.querySelector('[data-close]').addEventListener('click', close);
    view
      .querySelector('[data-refresh]')
      .addEventListener('click', () => controller.refreshOutline());
    const keydown = (event) => {
      if (event.key === 'Escape' && !container.hidden) {
        event.stopPropagation();
        close();
      }
    };
    shadow.addEventListener('keydown', keydown);
    const scroll = (event) => {
      const scroller = event.target;
      if (!active || !enabled || own(scroller)) return;
      const following =
        streamingRows &&
        streamingStop?.isConnected &&
        scroller instanceof HTMLElement &&
        scroller === streamingReply?.closest('.thread-scroll-container') &&
        session === chatConversationId() &&
        Math.abs(scroller.scrollHeight - scroller.clientHeight - scroller.scrollTop) <= 1;
      // Manual scrolling keeps its first deadline. Continuous following can wait
      // for a quiet moment, while a host mutation always gets its own scan timer.
      const now = performance.now();
      const deadline = now + (following ? STREAM_IDLE_MS : 120);
      scrollDeadline = scrollTimer ? Math.min(scrollDeadline, deadline) : deadline;
      clearTimeout(scrollTimer);
      scrollTimer = window.setTimeout(
        () => {
          scrollTimer = 0;
          schedule(0, true);
        },
        Math.max(0, Math.min(120, scrollDeadline - now)),
      );
    };
    document.addEventListener('scroll', scroll, true);
    const activation = () => {
      if (document.hidden && routeFrame) {
        cancelAnimationFrame(routeFrame);
        queueRouteScan();
      } else schedule(0);
    };
    document.addEventListener('visibilitychange', activation);
    window.addEventListener('resize', activation);
    window.addEventListener('popstate', prioritizeRoute);
    const watchdog = window.setInterval(() => {
      if (performance.now() - lease > 8000) api.destroy();
      else if (enabled && session !== chatConversationId()) schedule(0);
      else checkStop();
    }, 2000);
    const api = {
      update(settings) {
        lease = performance.now();
        const locale = getLocale();
        setLocale(settings.language, settings.systemLanguage);
        const changed = locale !== getLocale() || enabled !== Boolean(settings.enabled);
        if (locale !== getLocale()) controller.clearOutlineReplyControls();
        if (enabled !== Boolean(settings.enabled)) {
          enabled = Boolean(settings.enabled);
          observer.disconnect();
          if (enabled) {
            document.head.append(hostStyle);
            observer.observe(document.body, {
              childList: true,
              subtree: true,
              characterData: true,
              attributes: true,
              attributeFilter: [
                ...CHAT_SCOPE_ATTRIBUTES,
                'data-thread-id',
                'data-response-annotation-conversation',
                'data-content-search-turn-key',
                'data-conversation-role',
                'aria-label',
              ],
            });
          } else {
            cancelRouteFrame();
            clearTimeout(scanTimer);
            scanTimer = 0;
            controller.clearOutlineReplyControls();
            controller.resetOutlineFeature();
            destroyOutlineFeedback(view);
            trackStreaming();
            if (!modelPanel.active()) {
              container.remove();
              container.hidden = true;
            }
            if (!settings.modelSwitching) hostStyle.remove();
          }
        }
        modelPanel.update(settings);
        if (changed) schedule(0);
      },
      handoff: () => ({
        session,
        open: !container.hidden && !modelPanel.active(),
        selected: outline.outlineSelectedTurnKey,
        pinned: outline.outlinePinnedTurnKey,
        scroll: body.scrollTop,
      }),
      destroy() {
        if (!active) return;
        active = false;
        cancelRouteFrame();
        modelPanel.destroy();
        trackStreaming();
        observer.disconnect();
        clearTimeout(scanTimer);
        clearInterval(watchdog);
        document.removeEventListener('scroll', scroll, true);
        document.removeEventListener('visibilitychange', activation);
        window.removeEventListener('resize', activation);
        window.removeEventListener('popstate', prioritizeRoute);
        controller.clearOutlineReplyControls();
        controller.resetOutlineFeature();
        destroyOutlineFeedback(view);
        clearTimeout(outline.flashTimer);
        container.remove();
        hostStyle.remove();
        if (host.__palbooChatOutline === api) delete host.__palbooChatOutline;
      },
      status: () => ({
        active,
        enabled,
        open: !container.hidden,
        status: outline.outlineStatus,
        historical: outline.outlineHistorical,
        items: outline.outlineItems.length,
      }),
    };
    host.__palbooChatOutline = api;
    if (previous?.session === session && previous.open) {
      outline.outlineSelectedTurnKey = previous.selected || '';
      outline.outlinePinnedTurnKey = previous.pinned ?? previous.selected ?? '';
      outline.outlineHistorical = Boolean(previous.selected);
      document.body.append(container);
      container.hidden = false;
    }
  };
  if (document.readyState === 'loading') {
    host.__palbooChatOutlinePending = () => {
      document.removeEventListener('DOMContentLoaded', install);
      delete host.__palbooChatOutlinePending;
    };
    document.addEventListener('DOMContentLoaded', install, { once: true });
  } else install();
}
