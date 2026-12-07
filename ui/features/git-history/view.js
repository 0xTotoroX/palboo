/* [INPUT]: 承载元素或 ShadowRoot、当前 Git 快照、临时阅读位置、语言和可撤销的读取。
 * [OUTPUT]: mountGitHistory 实例，支持捕获内层阅读位置、恢复时核对列表提示、刷新、逐级返回、更新与卸载。
 * [POS]: Git 面板与设置、官网预览共用的纯 DOM 视图，管理 Git 内层滚动和键盘焦点。
 * [PROTOCOL]: 变更时更新此头部，然后检查 AGENTS.md */
import { layoutGitHistory } from './graph.js';
import { createFloatingFeedback } from '../../shared/floating-feedback-dom.js';
import { hashText } from '../../shared/text.js';
import { readWorkbenchScroll, writeWorkbenchScroll } from '../../shared/scroll.js';
import { gitHistoryStyles } from './styles.js';
import {
  action,
  commitDetails,
  commitRow,
  comparisonContent,
  contextInfo,
  contextRow,
  element,
  fileChanges,
  gutter,
  refsByCommit,
  translate,
  worktreeDirectory,
} from './content.js';

const connectedEvent = 'palboo-git-history-connected';
const emptyText = {
  loading: '正在读取 Git 历史…',
  empty: '此仓库还没有提交',
  notRepository: '请打开关联 Git 仓库的本机聊天。',
  noChat: '请打开关联 Git 仓库的本机聊天。',
  unavailable: '无法读取 Git 历史，请刷新。',
  disconnected: '无法连接 Codex。请在「设置 → 系统 → Codex 连接」查看状态。',
  transitioning: '正在读取 Git 历史…',
};
const missingList = (snapshot) => snapshot?.status === 'ready' && !Array.isArray(snapshot.commits);

/**
 * 支持 (container, options) 先挂载加载态，或 (container, snapshot, options) 直接显示。
 * update(snapshot, options?) 接收累计快照，可同时更新语言和回调。
 * @param {HTMLElement | ShadowRoot} container
 * @param {object | null} [snapshot] Git 快照，或仅传入 options 先挂载加载态。
 * @param {object} [options]
 */
export function mountGitHistory(container, snapshot = null, options = {}) {
  if (snapshot && !('status' in snapshot)) {
    options = snapshot;
    snapshot = null;
  }
  const doc = container.ownerDocument;
  // A workbench layout can disconnect and reconnect the entire pane without a
  // resize. Use the owning document's lifecycle even when mounted in an iframe.
  const tag = 'palboo-git-history';
  const { customElements, HTMLElement } = doc.defaultView;
  if (!customElements.get(tag)) {
    customElements.define(
      tag,
      class extends HTMLElement {
        connectedCallback() {
          this.dispatchEvent(new this.ownerDocument.defaultView.Event(connectedEvent));
        }
      },
    );
  }
  const host = doc.createElement(tag);
  const shadow = host.attachShadow({ mode: 'open' });
  const panel = element(doc, 'section', 'panel');
  panel.dataset.feedbackHost = '';
  const header = element(doc, 'div', 'context');
  const directory = element(doc, 'ul', 'trees');
  directory.id = 'worktrees';
  directory.hidden = true;
  const listPane = element(doc, 'div', 'scroll log');
  const list = element(doc, 'ol');
  const footer = element(doc, 'div');
  const detail = element(doc, 'div', 'scroll detail');
  detail.tabIndex = -1;
  detail.setAttribute('role', 'region');
  const empty = element(doc, 'p', 'empty');
  empty.setAttribute('role', 'status');
  listPane.append(list, footer);
  panel.append(header, directory, listPane, detail, empty);
  shadow.append(element(doc, 'style', '', gitHistoryStyles), panel);
  container.append(host);
  const feedback = createFloatingFeedback(panel);
  const notice = element(doc, 'span');
  feedback.content.append(notice);
  let noticeKey = '';

  let locale, t, info, refs, selected, savedAnchor, moreButton, refreshButton, request;
  let compared, pageRead, pageData, pageName, savedDirectoryTop;
  let listFailure;
  let resuming = false;
  let pendingReading = options.reading;
  let listLeft = 0;
  let commits = new Map();
  let buttons = new Map();
  let alive = true;

  // The workbench can reparent the pane before handoff. Chromium then reports zero even
  // with the same viewport height, without delivering a user scroll event.
  const positions = new WeakMap();
  let visibility;
  function writeTop(viewport, top) {
    positions.set(viewport, top);
    writeWorkbenchScroll(viewport, top);
    // Files and the final viewport size can arrive in either order.
    if (
      top > 0 &&
      (!viewport.clientHeight || viewport.scrollHeight - viewport.clientHeight < top)
    ) {
      visibility ??= new doc.defaultView.ResizeObserver((entries) => {
        for (const { target } of entries) {
          if (alive && target.clientHeight) writeTop(target, positions.get(target));
        }
      });
      visibility.observe(viewport);
    } else {
      visibility?.unobserve(viewport);
    }
  }
  function savedTop(viewport) {
    // A save or handoff can precede delivery of the browser's scroll event.
    if (viewport.clientHeight) positions.set(viewport, readWorkbenchScroll(viewport));
    return positions.get(viewport) ?? 0;
  }
  const viewports = [listPane, detail, directory];
  function restoreOnConnect() {
    for (const viewport of viewports) {
      const top = positions.get(viewport);
      if (top > 0) writeTop(viewport, top);
    }
  }
  host.addEventListener(connectedEvent, restoreOnConnect);
  for (const viewport of viewports) {
    viewport.addEventListener('scroll', () => {
      if (viewport.clientHeight) {
        writeTop(viewport, readWorkbenchScroll(viewport));
        if (viewport === listPane) listLeft = viewport.scrollLeft;
      }
    });
  }

  function readAnchor(selectedId, top = readWorkbenchScroll(listPane), left = listPane.scrollLeft) {
    if (!listPane.clientHeight) return { top, left: listLeft };
    const viewportTop = listPane.getBoundingClientRect().top + top - listPane.scrollTop;
    const selectedRow = buttons.get(selectedId);
    if (selectedRow) {
      return {
        top,
        left,
        id: selectedId,
        offset: selectedRow.getBoundingClientRect().top - viewportTop,
      };
    }
    if (top > 0) {
      for (const [id, button] of buttons) {
        const rect = button.getBoundingClientRect();
        if (rect.bottom > viewportTop + 1) return { top, left, id, offset: rect.top - viewportTop };
      }
    }
    return { top, left };
  }

  function restoreAnchor(anchor) {
    if (!anchor) return;
    listLeft = anchor.left;
    listPane.scrollLeft = listLeft;
    writeTop(listPane, anchor.top);
    const button = buttons.get(anchor.id);
    if (button && listPane.clientHeight && Number.isFinite(anchor.offset)) {
      writeTop(
        listPane,
        listPane.scrollTop +
          button.getBoundingClientRect().top -
          listPane.getBoundingClientRect().top -
          anchor.offset,
      );
    }
  }

  function focusedData() {
    const active = shadow.activeElement;
    return active instanceof HTMLElement ? active.dataset : undefined;
  }

  function captureReading() {
    if (snapshot?.status !== 'ready' || !info.path) return null;
    return {
      tree: hashText(info.path),
      list:
        (selected || compared ? savedAnchor : null) ||
        readAnchor(focusedData()?.commit, savedTop(listPane), listLeft),
      commit: selected || undefined,
      comparison: compared ? hashText(compared) : undefined,
      directoryOpen: !directory.hidden,
      directoryTop: compared ? savedDirectoryTop : savedTop(directory),
      detailTop: selected || compared ? savedTop(detail) : 0,
      focused: !!shadow.activeElement,
    };
  }

  function toggleDirectory(open) {
    const trigger = header.querySelector('[data-action="trees"]');
    trigger?.setAttribute('aria-expanded', String(open));
    directory.hidden = !open;
    if (open) {
      directory.setAttribute('aria-label', t('工作树目录'));
      directory.replaceChildren(
        worktreeDirectory(doc, snapshot.worktrees, info.head, commits, t, !!options.onCompare),
      );
    } else {
      directory.replaceChildren();
    }
  }

  function locateHead(head) {
    const button = buttons.get(head);
    if (!button) return;
    if (selected || compared) backToList();
    toggleDirectory(false);
    const top = button.getBoundingClientRect().top - listPane.getBoundingClientRect().top;
    if (top < 0 || top + button.offsetHeight > listPane.clientHeight) {
      listPane.scrollTop += top - Math.max(0, (listPane.clientHeight - button.offsetHeight) / 2);
    }
    button.focus({ preventScroll: true });
  }

  function clearPageRead() {
    pageRead?.controller.abort();
    pageRead = null;
    syncActions();
  }

  function setPage(name) {
    const embedded = !!options.onPageChange;
    header.hidden = embedded && name !== 'list';
    if (name !== pageName) {
      pageName = name;
      listFailure = undefined;
      options.onPageChange?.(name);
      renderNotice();
    }
  }

  function comparedTree() {
    return snapshot?.worktrees?.find((tree) => tree.path === compared);
  }

  function renderPageData() {
    if (!pageData) return;
    const result = pageRead?.value ?? null;
    const showStatus = !noticeKey;
    const content = selected
      ? fileChanges(doc, result, t, showStatus)
      : comparisonContent(doc, info, comparedTree(), result, t, showStatus);
    const top = savedTop(detail);
    pageData.replaceChildren(content);
    writeTop(detail, top);
  }

  function failureMessage() {
    if (listFailure) return listFailure;
    if (snapshot?.status === 'disconnected') return emptyText.disconnected;
    if (snapshot?.status === 'unavailable') return emptyText.unavailable;
    if (!pageRead?.failed) return '';
    if (pageRead.value?.status === 'ready')
      return selected ? '未能刷新文件变更。' : '未能刷新工作树对比。';
    return selected ? '无法读取文件变更，请刷新。' : '无法比较工作树，请刷新。';
  }

  function renderNotice() {
    const message = failureMessage();
    empty.hidden = !!message || !!commits.size;
    const text = message ? t(message) : '';
    if (notice.textContent !== text) notice.textContent = text;
    if (noticeKey === message) return;
    noticeKey = message;
    notice.setAttribute('role', message === emptyText.disconnected ? 'status' : 'alert');
    if (message) feedback.show();
    else feedback.hide();
  }

  async function readPage(force = false) {
    if (!pageData) return;
    const key = selected ? [selected] : [info.head, comparedTree().head];
    const existing = pageRead;
    const samePage =
      existing &&
      existing.key.length === key.length &&
      key.every((id, i) => id === existing.key[i]);
    if (!force && samePage) {
      renderPageData();
      return;
    }
    clearPageRead();
    const job = {
      key,
      controller: new AbortController(),
      value: samePage && existing.value?.status === 'ready' ? existing.value : null,
      pending: true,
      failed: false,
    };
    pageRead = job;
    syncActions();
    renderNotice();
    if (!job.value) renderPageData();
    let result;
    try {
      result = selected
        ? await options.onFiles(selected, job.controller.signal)
        : await options.onCompare(key[0], key[1], job.controller.signal);
    } catch {
      result = { status: 'unavailable' };
    }
    if (alive && pageRead === job) {
      job.pending = false;
      syncActions();
      job.failed =
        result?.status !== 'ready' ||
        (job.key.length === 1
          ? !Array.isArray(result.files)
          : !Array.isArray(result.baseOnly) || !Array.isArray(result.otherOnly));
      if (!job.failed) job.value = result;
      else if (!job.value) job.value = { status: 'unavailable' };
      renderNotice();
      renderPageData();
    }
  }

  function showPage(focus) {
    const embedded = !!options.onPageChange;
    listPane.hidden = true;
    detail.hidden = false;
    detail.setAttribute('aria-label', t(selected ? '提交详情' : '工作树对比'));
    pageData = null;
    if (selected) {
      detail.replaceChildren(
        commitDetails(doc, commits.get(selected), refs.get(selected) || [], locale, t, {
          embeddedBack: embedded,
        }),
      );
      if (options.onFiles) {
        pageData = element(doc, 'div', 'page-data');
        detail.querySelector('dl').before(pageData);
      }
    } else {
      detail.replaceChildren();
      if (!embedded) {
        detail.append(
          action(doc, 'back', 'back', t('提交列表'), 'back'),
          element(doc, 'h3', '', t('工作树比较')),
        );
      }
      pageData = element(doc, 'div', 'page-data');
      detail.append(pageData);
    }
    setPage(selected ? 'detail' : 'compare');
    void readPage();
    if (focus) {
      writeTop(detail, 0);
      (embedded ? detail : detail.firstElementChild).focus({ preventScroll: true });
    }
  }

  function backToList() {
    const previousTree = compared;
    const button = buttons.get(selected);
    clearPageRead();
    selected = null;
    compared = null;
    pageData = null;
    detail.hidden = true;
    detail.replaceChildren();
    listPane.hidden = false;
    setPage('list');
    if (previousTree) {
      toggleDirectory(true);
      writeTop(directory, savedDirectoryTop);
    }
    restoreAnchor(savedAnchor);
    const parent = previousTree
      ? Array.from(directory.querySelectorAll('[data-compare]')).find(
          (row) => row.dataset.compare === previousTree,
        )
      : button;
    parent?.focus({ preventScroll: true });
  }

  function back() {
    if (!directory.hidden) {
      toggleDirectory(false);
      header.querySelector('[data-action="trees"]')?.focus();
    } else if (selected || compared) {
      backToList();
    } else {
      return false;
    }
    options.onReadingChange?.();
    return true;
  }

  function syncActions() {
    const busy = !!(request || pageRead?.pending || (snapshot?.status ?? 'loading') === 'loading');
    if (alive) options.onBusyChange?.(busy);
    refreshButton?.setAttribute('aria-disabled', String(busy));
    moreButton?.setAttribute('aria-disabled', String(!!request));
  }

  async function invoke(name, refreshDetails = true) {
    const callback = name === 'refresh' ? options.onRefresh : options.onLoadMore;
    if (!callback || request || (name === 'refresh' && refreshDetails && pageRead?.pending)) return;
    const ticket = new AbortController();
    request = ticket;
    listFailure = undefined;
    // Only retract a visible warning on resume. Keep dismissed and periodic feedback stable.
    if (
      snapshot?.status === 'unavailable' &&
      (refreshDetails || (resuming && notice.isConnected))
    ) {
      feedback.hide();
      noticeKey = '';
    } else renderNotice();
    resuming = false;
    syncActions();
    const showFailure = () => {
      // 后台轮询失败且仍有可读历史时，不打断阅读。
      listFailure =
        !refreshDetails && snapshot?.status === 'ready'
          ? undefined
          : name === 'refresh'
            ? '未能刷新提交列表。'
            : '未能加载更多提交。';
      renderNotice();
      renderPageData();
    };
    try {
      const pageAtStart = pageRead;
      const next = await callback(ticket.signal);
      if (!alive || request !== ticket) return;
      if (next?.status) {
        if ((next.status === 'unavailable' || missingList(next)) && snapshot?.status === 'ready') {
          showFailure();
        } else {
          update(next, {}, ticket);
          if (name === 'more' && next.status === 'ready') options.onReadingChange?.();
        }
      }
      if (
        name === 'refresh' &&
        pageData &&
        pageRead === pageAtStart &&
        (refreshDetails || !pageRead || pageRead.interrupted)
      )
        await readPage(refreshDetails || pageRead?.interrupted);
    } catch {
      if (alive && request === ticket) {
        if ((snapshot?.status ?? 'loading') === 'loading')
          update({ status: 'unavailable' }, {}, ticket);
        else showFailure();
      }
    } finally {
      if (alive && request === ticket) {
        request = null;
        renderNotice();
        syncActions();
      }
    }
  }

  function cancelReads() {
    resuming = true;
    request?.abort();
    request = null;
    if (pageRead?.pending) {
      if (pageRead.value?.status === 'ready') {
        pageRead.controller.abort();
        pageRead = { ...pageRead, pending: false, interrupted: true };
      } else clearPageRead();
    }
    syncActions();
  }

  panel.addEventListener('click', (event) => {
    const button = event.target.closest('button');
    if (!button || button.getAttribute('aria-disabled') === 'true') return;
    if (button.dataset.commit) {
      if (!directory.hidden) toggleDirectory(false);
      selected = button.dataset.commit;
      savedAnchor = readAnchor(selected);
      compared = null;
      showPage(event.isTrusted || !!shadow.activeElement);
    } else if (button.dataset.compare) {
      if (!selected && !compared) savedAnchor = readAnchor();
      savedDirectoryTop = directory.scrollTop;
      compared = button.dataset.compare;
      selected = null;
      toggleDirectory(false);
      showPage(true);
    } else if (button.dataset.tree) {
      locateHead(button.dataset.head);
    } else if (button.dataset.action === 'trees') {
      toggleDirectory(directory.hidden);
    } else if (button.dataset.action === 'back') {
      backToList();
    } else if (button.dataset.action) {
      void invoke(button.dataset.action);
      return;
    }
    options.onReadingChange?.();
  });

  panel.addEventListener('keydown', (event) => {
    if (event.key === 'Escape' && back()) {
      event.preventDefault();
      event.stopPropagation();
      return;
    }
    const button = event.target.closest('[data-commit]');
    if (!button || event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return;
    const row = button.parentElement;
    const target = {
      ArrowDown: row.nextElementSibling,
      ArrowUp: row.previousElementSibling,
      Home: list.firstElementChild,
      End: list.lastElementChild,
    }[event.key];
    if (target) {
      event.preventDefault();
      event.stopPropagation();
      target.firstElementChild.focus();
    }
  });

  function update(next, changes = {}, sourceRequest = null) {
    if (!alive) return;
    if (missingList(next)) next = { status: 'unavailable' };
    const nextInfo = contextInfo(next);
    const reading =
      next?.status === 'ready' && pendingReading?.tree === hashText(nextInfo.path)
        ? pendingReading
        : null;
    if (['ready', 'empty', 'notRepository', 'noChat'].includes(next?.status)) pendingReading = null;
    const sameTree = info && info.root === nextInfo.root && info.path === nextInfo.path;
    const anchor =
      reading?.list || (sameTree && (selected || compared ? savedAnchor : readAnchor()));
    const active = focusedData();
    const detailScroll = reading?.detailTop ?? savedTop(detail);
    const previousIds = active?.action === 'more' ? buttons : null;
    snapshot = next;
    options = { ...options, ...changes };
    locale = /^en\b/i.test(options.locale ?? doc.documentElement.lang) ? 'en' : 'zh-CN';
    t = translate(locale);
    panel.lang = locale;
    info = nextInfo;
    if (sourceRequest || !sameTree) listFailure = undefined;
    if (!sameTree) {
      selected = null;
      compared = null;
      clearPageRead();
      savedAnchor = null;
      if (request !== sourceRequest) {
        request?.abort();
        request = null;
      }
    }
    if (reading) {
      selected = reading.commit;
      const peers = reading.comparison
        ? next.worktrees?.filter((tree) => hashText(tree.path) === reading.comparison)
        : null;
      compared = peers?.length === 1 ? peers[0].path : null;
      savedAnchor = anchor;
      savedDirectoryTop = reading.directoryTop;
    }
    const hasDirectory = next?.worktrees?.length > 1;
    const expanded = !!(
      hasDirectory && (reading ? reading.directoryOpen : sameTree && !directory.hidden)
    );
    const directoryScroll = reading?.directoryTop ?? savedTop(directory);
    header.replaceChildren(contextRow(doc, info, t, hasDirectory ? expanded : null));
    refreshButton = null;
    if (options.onRefresh && !options.onPageChange) {
      refreshButton = action(doc, 'icon', 'refresh', t('刷新'), 'refresh');
      header.append(refreshButton);
    }

    const status = next?.status ?? 'loading';
    const data = status === 'ready' ? next.commits || [] : [];
    refs = refsByCommit(next || {});
    commits = new Map(data.map((commit) => [commit.id, commit]));
    toggleDirectory(expanded);
    if (expanded) writeTop(directory, directoryScroll);
    const { rows, laneCount } = layoutGitHistory(data, info.head);
    list.style.setProperty('--max-gutter', gutter(laneCount) + 'px');
    list.setAttribute('aria-label', t('提交列表'));
    const items = doc.createDocumentFragment();
    buttons = new Map();
    for (const row of rows) {
      const item = element(doc, 'li');
      let labels = refs.get(row.commit.id);
      if (row.commit.id === info.head) {
        labels = labels?.filter(
          (ref) => ref.value !== (ref.kind === 'branch' ? info.branch : info.path),
        );
      }
      const button = commitRow(doc, row, labels, info.head, t);
      buttons.set(row.commit.id, button);
      item.append(button);
      items.append(item);
    }
    list.replaceChildren(items);
    footer.replaceChildren();
    moreButton = null;
    if (data.length && next.limitReached) {
      footer.append(
        element(
          doc,
          'p',
          'limit',
          t('仅显示最近 {{count}} 条提交。用 git log 查看更多。').replace(
            '{{count}}',
            new Intl.NumberFormat(locale).format(data.length),
          ),
        ),
      );
    } else if (data.length && next.hasMore && options.onLoadMore) {
      moreButton = action(doc, 'more', 'more', t('加载更多'));
      footer.append(moreButton);
    }
    renderNotice();
    syncActions();
    empty.textContent =
      data.length || status === 'unavailable' || status === 'disconnected'
        ? ''
        : t(emptyText[status === 'ready' ? 'empty' : status] || emptyText.unavailable);
    if (
      (selected && commits.has(selected)) ||
      (compared && info.head && comparedTree()?.head && comparedTree().head !== info.head)
    ) {
      showPage(false);
      writeTop(detail, detailScroll);
    } else {
      selected = null;
      compared = null;
      clearPageRead();
      pageData = null;
      setPage('list');
      detail.hidden = true;
      detail.replaceChildren();
      listPane.hidden = !data.length;
      restoreAnchor(anchor || { top: 0, left: 0 });
    }
    if (reading?.focused && doc.activeElement === doc.body) {
      const focus =
        selected || compared
          ? detail
          : expanded
            ? header.querySelector('[data-action="trees"]')
            : buttons.get(anchor?.id);
      focus?.focus({ preventScroll: true });
    }
    if (active && sameTree) {
      let focus = buttons.get(active.commit);
      if (active.tree || active.action === 'trees') {
        focus =
          Array.from(directory.querySelectorAll('[data-tree]')).find(
            (row) => row.dataset.tree === active.tree,
          ) ||
          header.querySelector('[data-action="trees"]') ||
          refreshButton;
      }
      if (active.compare) {
        focus =
          Array.from(directory.querySelectorAll('[data-compare]')).find(
            (row) => row.dataset.compare === active.compare,
          ) || header.querySelector('[data-action="trees"]');
      }
      if (active.action === 'refresh') focus = refreshButton;
      if (active.action === 'back')
        focus =
          selected || compared
            ? detail.firstElementChild
            : list.querySelector('button') || refreshButton;
      if (active.action === 'more') {
        focus =
          Array.from(buttons).find(([id]) => !previousIds.has(id))?.[1] ||
          moreButton ||
          list.lastElementChild?.firstElementChild;
      }
      focus?.focus({ preventScroll: true });
    }
  }

  update(snapshot);
  return {
    update,
    captureReading,
    setLocale(nextLocale) {
      if (locale !== nextLocale) update(snapshot, { locale: nextLocale });
    },
    back,
    setRefreshError(failed) {
      if (!alive) return;
      listFailure = failed ? '刷新失败，请重试' : undefined;
      renderNotice();
    },
    refresh: (refreshDetails = true) => invoke('refresh', refreshDetails),
    cancelReads,
    destroy() {
      alive = false;
      feedback.destroy();
      host.removeEventListener(connectedEvent, restoreOnConnect);
      visibility?.disconnect();
      request?.abort();
      clearPageRead();
      host.remove();
      shadow.replaceChildren();
      buttons.clear();
      commits.clear();
    },
  };
}
