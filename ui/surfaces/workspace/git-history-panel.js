/* [INPUT]: An open workbench, its current host chat, and the authenticated Git history bridge.
 * [OUTPUT]: An in-place read-only history panel. Closing restores the underlying workbench and focus.
 * [POS]: Embedded workbench navigation, independent of saved pane layout. [PROTOCOL]: See AGENTS.md. */
import { gitChatTarget } from '../../codex/git-chat-target.js';
import { bridgeCall } from '../../codex/runtime/state.js';
import { getLocale, subscribeLocale, tr } from '../../shared/i18n.js';
import { iconSvg } from '../../shared/icons/index.js';
import { mountGitHistory } from '../../features/git-history/view.js';

const PAGE = 50;
const REFRESH_MS = 15000;

export function openGitHistory(root, trigger) {
  if (root.hasAttribute('data-git-history-open')) return;
  const panel = root.ownerDocument.createElement('section');
  panel.className = 'csw-git-history-panel';
  panel.innerHTML = `<header><button type="button" class="csw-icon" data-history-back>${iconSvg('back')}</button><span></span></header><div class="csw-git-history-content"></div>`;
  const back = panel.querySelector('button');
  const content = panel.querySelector('.csw-git-history-content');
  const life = new AbortController();
  let identity;
  let limit = PAGE;
  let pending = null;
  let lastRead = 0;
  let fingerprint;
  let snapshot = { status: 'loading' };
  let check = 0;
  function labels() {
    panel.setAttribute('aria-label', tr('Git 追踪'));
    panel.querySelector('header span').textContent = tr('Git 追踪');
    back.title = tr('返回工作台');
    back.setAttribute('aria-label', back.title);
  }
  root.append(panel);
  root.setAttribute('data-git-history-open', '');
  labels();
  const view = mountGitHistory(content, {
    onRefresh: () => sync(true),
    onLoadMore: () => {
      if (!pending && snapshot.hasMore) {
        limit += PAGE;
        return sync(true);
      }
    },
  });
  const draw = () => view.update(snapshot, { locale: getLocale() });
  const unsubscribe = subscribeLocale(() => {
    labels();
    draw();
  });
  function show(value) {
    const key = JSON.stringify(value);
    if (key === fingerprint) return;
    fingerprint = key;
    snapshot = value;
    draw();
  }
  function close(returnFocus = true) {
    life.abort();
    pending?.abort();
    window.clearInterval(timer);
    unsubscribe();
    view.destroy();
    panel.remove();
    root.removeAttribute('data-git-history-open');
    if (returnFocus && trigger.isConnected) trigger.focus();
  }
  function visible() {
    return (
      !document.hidden &&
      panel.getClientRects().length > 0 &&
      getComputedStyle(panel).visibility !== 'hidden'
    );
  }
  async function sync(force = false) {
    if (life.signal.aborted) return;
    if (!root.isConnected || !panel.isConnected) return close(false);
    if (!visible()) return;
    const revision = ++check;
    const target = await gitChatTarget().catch(() => null);
    if (life.signal.aborted || revision !== check) return;
    const next = target?.threadId || '';
    if (identity !== next) {
      identity = next;
      pending?.abort();
      pending = null;
      lastRead = 0;
      limit = PAGE;
      content.scrollTop = 0;
      show({ status: target ? 'loading' : 'noChat' });
    }
    if (!target || pending || (!force && Date.now() - lastRead < REFRESH_MS)) return;
    const controller = new AbortController();
    pending = controller;
    try {
      const value = await bridgeCall(
        '/git/history',
        { ...target, limit },
        { signal: controller.signal },
      );
      if (controller.signal.aborted || !visible()) return;
      if ((await gitChatTarget().catch(() => null))?.threadId !== next) {
        void sync();
        return;
      }
      if (pending !== controller || controller.signal.aborted) return;
      show(value?.status ? value : { status: 'unavailable' });
    } catch {
      if (!controller.signal.aborted && pending === controller) show({ status: 'unavailable' });
    } finally {
      if (pending === controller) {
        pending = null;
        lastRead = Date.now();
      }
    }
  }
  const timer = window.setInterval(sync, 700);
  back.addEventListener('click', () => close());
  panel.addEventListener('keydown', (event) => {
    if (event.key === 'Escape' && !event.defaultPrevented) {
      event.preventDefault();
      event.stopPropagation();
      close();
    }
  });
  window.addEventListener('focus', () => void sync(true), { signal: life.signal });
  document.addEventListener('visibilitychange', () => void sync(true), { signal: life.signal });
  back.focus();
  void sync();
}
