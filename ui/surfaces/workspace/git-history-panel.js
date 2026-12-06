/* [INPUT]: An open workbench, its current host chat, and the authenticated Git history bridge.
 * [OUTPUT]: A shared toolbar and chat-scoped reads for the log, commit details and worktree comparison.
 * [POS]: Embedded workbench navigation, independent of saved pane layout. [PROTOCOL]: See AGENTS.md. */
import { gitChatTarget } from '../../codex/git-chat-target.js';
import { titles } from '../../shared/features';
import { onSignal } from '../../codex/runtime/signals.js';
import { bridgeCall, gitHistoryEnabled } from '../../codex/runtime/state.js';
import { getLocale, subscribeLocale, tr } from '../../shared/i18n.js';
import { iconSvg } from '../../shared/icons/index.js';
import { mountGitHistory } from '../../features/git-history/view.js';

const PAGE = 50;
const REFRESH_MS = 15000;
const TITLES = { detail: '提交详情', compare: '工作树对比' };

export function openGitHistory(root, trigger) {
  if (!gitHistoryEnabled() || root.hasAttribute('data-git-history-open')) return;
  const panel = root.ownerDocument.createElement('section');
  panel.className = 'csw-git-history-panel';
  panel.innerHTML = `<header><button type="button" class="csw-icon" data-history-back>${iconSvg('back')}</button><h2></h2><button type="button" class="csw-icon" data-history-refresh>${iconSvg('refresh')}</button></header><p role="alert" hidden></p><div class="csw-git-history-content"></div>`;
  const title = panel.querySelector('h2');
  const back = panel.querySelector('[data-history-back]');
  const refresh = panel.querySelector('[data-history-refresh]');
  const error = panel.querySelector('[role="alert"]');
  const content = panel.querySelector('.csw-git-history-content');
  const life = new AbortController();
  const queries = new Set();
  let page = 'list';
  let refreshing = null;
  let identity;
  let limit = PAGE;
  let pending = null;
  let lastRead = 0;
  let fingerprint;
  let snapshot = { status: 'loading' };
  let check = 0;
  function labels() {
    title.textContent = page === 'list' ? titles['git-history'] : tr(TITLES[page]);
    panel.setAttribute('aria-label', title.textContent);
    back.title = page === 'list' ? tr('返回工作台') : tr('返回');
    back.setAttribute('aria-label', back.title);
    refresh.title = tr('刷新');
    refresh.setAttribute('aria-label', refresh.title);
    if (!error.hidden) error.textContent = tr('刷新失败，请重试');
  }
  function updateBusy() {
    const busy = !!(refreshing || pending || queries.size || snapshot.status === 'loading');
    refresh.setAttribute('aria-disabled', String(busy));
    refresh.setAttribute('aria-busy', String(busy));
  }
  root.append(panel);
  root.setAttribute('data-git-history-open', '');
  labels();
  updateBusy();
  const view = mountGitHistory(content, {
    locale: getLocale(),
    onPageChange(next) {
      if (page !== next) error.hidden = true;
      page = next;
      labels();
    },
    onRefresh: () => sync(true, { manual: true }),
    onFiles: (commit, signal) => query({ op: 'files', commit }, signal),
    onCompare: (base, other, signal) => query({ op: 'compare', base, other }, signal),
    onLoadMore: () => {
      if (!pending && snapshot.hasMore) {
        limit += PAGE;
        return sync(true, { manual: true });
      }
    },
  });
  const draw = () => view.update(snapshot, { locale: getLocale() });
  const unsubscribe = subscribeLocale(() => {
    labels();
    draw();
  });
  function showRefreshError() {
    error.textContent = tr('刷新失败，请重试');
    error.hidden = false;
  }
  function show(value, manual = false) {
    if (value.status === 'unavailable' && snapshot.status === 'ready') {
      if (manual) showRefreshError();
      return;
    }
    error.hidden = true;
    const key = JSON.stringify(value);
    if (key === fingerprint) return;
    fingerprint = key;
    snapshot = value;
    updateBusy();
    draw();
  }
  function cancelReads() {
    pending?.abort();
    pending = null;
    for (const controller of queries) controller.abort();
    queries.clear();
    refreshing = null;
    error.hidden = true;
  }
  function close(returnFocus = true) {
    life.abort();
    cancelReads();
    window.clearInterval(timer);
    unsubscribe();
    stopWatchingSettings();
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
  // Recheck the actual foreground chat even between the workbench's polling ticks.
  async function currentTarget(expected, signal) {
    signal.throwIfAborted();
    const target = await gitChatTarget().catch(() => null);
    if (signal.aborted || life.signal.aborted || !visible() || identity !== expected)
      throw new DOMException('Git history request cancelled', 'AbortError');
    if (!target || target.threadId !== expected) {
      void sync();
      throw new DOMException('Git history target changed', 'AbortError');
    }
    return target;
  }
  async function read(target, payload, signal) {
    const value = await bridgeCall('/git/history', { ...target, ...payload }, { signal }).catch(
      () => null,
    );
    await currentTarget(target.threadId, signal);
    return value?.status ? value : { status: 'unavailable' };
  }
  async function query(payload, signal) {
    const controller = new AbortController();
    const cancel = () => controller.abort();
    if (signal?.aborted) cancel();
    signal?.addEventListener('abort', cancel, { once: true });
    queries.add(controller);
    updateBusy();
    try {
      const target = await currentTarget(identity, controller.signal);
      return await read(target, payload, controller.signal);
    } finally {
      queries.delete(controller);
      signal?.removeEventListener('abort', cancel);
      updateBusy();
    }
  }
  async function sync(force = false, { manual = false } = {}) {
    if (life.signal.aborted) return;
    if (!root.isConnected || !panel.isConnected) return close(false);
    if (!visible()) return;
    const revision = ++check;
    const target = await gitChatTarget().catch(() => null);
    if (life.signal.aborted || revision !== check) return;
    const next = target?.threadId || '';
    if (identity !== next) {
      identity = next;
      cancelReads();
      lastRead = 0;
      limit = PAGE;
      content.scrollTop = 0;
      show({ status: target ? 'loading' : 'noChat' });
    }
    if (!target || pending || (!force && Date.now() - lastRead < REFRESH_MS)) return;
    const controller = new AbortController();
    pending = controller;
    updateBusy();
    try {
      const value = await read(target, { limit }, controller.signal);
      if (pending !== controller || controller.signal.aborted) return;
      show(value, manual);
    } catch (cause) {
      if (cause?.name !== 'AbortError' && pending === controller)
        show({ status: 'unavailable' }, manual);
    } finally {
      if (pending === controller) {
        pending = null;
        lastRead = Date.now();
        updateBusy();
      }
    }
  }
  const timer = window.setInterval(sync, 700);
  const stopWatchingSettings = onSignal('tools', () => {
    if (!gitHistoryEnabled()) close();
  });
  function goBack() {
    if (!view.back()) close();
  }
  back.addEventListener('click', goBack);
  refresh.addEventListener('click', async () => {
    if (refresh.getAttribute('aria-disabled') === 'true') return;
    const ticket = {};
    const startPage = page;
    refreshing = ticket;
    error.hidden = true;
    updateBusy();
    try {
      await view.refresh();
    } catch (cause) {
      if (refreshing === ticket && page === startPage && cause?.name !== 'AbortError')
        showRefreshError();
    } finally {
      if (refreshing === ticket) {
        refreshing = null;
        updateBusy();
      }
    }
  });
  panel.addEventListener('keydown', (event) => {
    if (event.key === 'Escape' && !event.defaultPrevented) {
      event.preventDefault();
      event.stopPropagation();
      goBack();
    }
  });
  window.addEventListener('focus', () => void sync(true), { signal: life.signal });
  document.addEventListener('visibilitychange', () => void sync(true), { signal: life.signal });
  back.focus();
  void sync();
}
