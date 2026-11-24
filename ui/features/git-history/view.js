/* [INPUT]: 承载元素或 ShadowRoot、当前 Git 快照、语言、导航和按需读取回调。
 * [OUTPUT]: mountGitHistory；实例支持刷新、逐级返回、更新快照和卸载。
 * [POS]: 工作台可复用的纯 DOM 入口；交互、滚动与焦点只属于本次挂载。
 * [PROTOCOL]: 变更时更新此头部，然后检查 AGENTS.md */
import { layoutGitHistory } from './graph.js';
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

const emptyText = {
  loading: '正在读取…',
  empty: '此仓库还没有提交',
  notRepository: '当前聊天未关联 Git 仓库',
  noChat: '找不到当前聊天',
  unavailable: '暂时无法读取 Git 历史',
};

/**
 * 支持 (container, options) 先挂载加载态，或 (container, snapshot, options) 直接显示。
 * update(snapshot, options?) 接收累计快照，可同时更新语言和回调。
 */
export function mountGitHistory(container, snapshot = null, options = {}) {
  if (snapshot && !('status' in snapshot)) {
    options = snapshot;
    snapshot = null;
  }
  const doc = container.ownerDocument;
  const host = element(doc, 'div');
  const shadow = host.attachShadow({ mode: 'open' });
  const panel = element(doc, 'section', 'panel');
  const header = element(doc, 'div', 'context');
  const directory = element(doc, 'ul', 'trees');
  directory.id = 'worktrees';
  directory.hidden = true;
  const notice = element(doc, 'p', 'notice');
  notice.setAttribute('role', 'alert');
  notice.hidden = true;
  const listPane = element(doc, 'div', 'scroll log');
  const list = element(doc, 'ol');
  const footer = element(doc, 'div');
  const detail = element(doc, 'div', 'scroll detail');
  detail.tabIndex = -1;
  detail.setAttribute('role', 'region');
  const empty = element(doc, 'p', 'empty');
  empty.setAttribute('role', 'status');
  listPane.append(list, footer);
  panel.append(header, directory, notice, listPane, detail, empty);
  shadow.append(element(doc, 'style', '', gitHistoryStyles), panel);
  container.append(host);

  let locale, t, info, refs, selected, savedAnchor, moreButton, refreshButton, request;
  let compared, pageRead, pageData, pageName;
  let commits = new Map();
  let buttons = new Map();
  let alive = true;

  function readAnchor(selectedId) {
    const top = listPane.scrollTop;
    const left = listPane.scrollLeft;
    const viewportTop = listPane.getBoundingClientRect().top;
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
    listPane.scrollLeft = anchor.left;
    listPane.scrollTop = anchor.top;
    const button = buttons.get(anchor.id);
    if (button) {
      listPane.scrollTop +=
        button.getBoundingClientRect().top - listPane.getBoundingClientRect().top - anchor.offset;
    }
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
  }

  function setPage(name) {
    const embedded = !!options.onPageChange;
    header.hidden = embedded && name !== 'list';
    if (name !== pageName) {
      pageName = name;
      options.onPageChange?.(name);
    }
  }

  function comparedTree() {
    return snapshot?.worktrees?.find((tree) => tree.path === compared);
  }

  function renderPageData() {
    if (!pageData) return;
    const result = pageRead?.value ?? null;
    const content = selected
      ? fileChanges(doc, result, t)
      : comparisonContent(doc, info, comparedTree(), result, t);
    pageData.replaceChildren(content);
  }

  async function readPage(force = false) {
    if (!pageData) return;
    const key = selected ? [selected] : [info.head, comparedTree().head];
    const existing = pageRead;
    if (
      !force &&
      existing &&
      existing.key.length === key.length &&
      key.every((id, i) => id === existing.key[i])
    ) {
      renderPageData();
      return;
    }
    clearPageRead();
    const job = { key, controller: new AbortController(), value: null };
    pageRead = job;
    renderPageData();
    try {
      job.value = selected
        ? await options.onFiles(selected, job.controller.signal)
        : await options.onCompare(key[0], key[1], job.controller.signal);
    } catch {
      job.value = { status: 'unavailable' };
    }
    if (alive && pageRead === job) {
      job.value ||= { status: 'unavailable' };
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
      detail.scrollTop = 0;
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
    if (previousTree) toggleDirectory(true);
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
      return true;
    }
    if (!selected && !compared) return false;
    backToList();
    return true;
  }

  function syncActions() {
    refreshButton?.setAttribute(
      'aria-disabled',
      String(!!request || (snapshot?.status ?? 'loading') === 'loading'),
    );
    moreButton?.setAttribute('aria-disabled', String(!!request));
  }

  async function invoke(name) {
    const callback = name === 'refresh' ? options.onRefresh : options.onLoadMore;
    if (!callback || request) return;
    const ticket = {};
    request = ticket;
    notice.hidden = true;
    syncActions();
    try {
      const pageAtStart = pageRead;
      await callback();
      if (!alive || request !== ticket) return;
      if (name === 'refresh' && pageAtStart && pageRead === pageAtStart) await readPage(true);
    } catch {
      if (alive && request === ticket) {
        notice.textContent = t(name === 'refresh' ? '刷新失败，请重试' : '加载失败，请重试');
        notice.hidden = false;
      }
    } finally {
      if (alive && request === ticket) {
        request = null;
        syncActions();
      }
    }
  }

  panel.addEventListener('click', (event) => {
    const button = event.target.closest('button');
    if (!button || button.getAttribute('aria-disabled') === 'true') return;
    if (button.dataset.commit) {
      if (!directory.hidden) toggleDirectory(false);
      selected = button.dataset.commit;
      savedAnchor = readAnchor(selected);
      compared = null;
      showPage(true);
    } else if (button.dataset.compare) {
      if (!selected && !compared) savedAnchor = readAnchor();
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
    }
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

  function update(next, changes = {}) {
    if (!alive) return;
    const nextInfo = contextInfo(next);
    const sameTree = info && info.root === nextInfo.root && info.path === nextInfo.path;
    const anchor = sameTree && (selected || compared ? savedAnchor : readAnchor());
    const active = shadow.activeElement?.dataset;
    const detailScroll = detail.scrollTop;
    const previousIds = active?.action === 'more' ? buttons : null;
    snapshot = next;
    options = { ...options, ...changes };
    locale = /^en\b/i.test(options.locale ?? doc.documentElement.lang) ? 'en' : 'zh-CN';
    t = translate(locale);
    panel.lang = locale;
    info = nextInfo;
    if (!sameTree) {
      selected = null;
      compared = null;
      clearPageRead();
      savedAnchor = null;
      request = null;
    }
    notice.hidden = true;
    const hasDirectory = next?.worktrees?.length > 1;
    const expanded = !!(hasDirectory && sameTree && !directory.hidden);
    const directoryScroll = directory.scrollTop;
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
    if (expanded) directory.scrollTop = directoryScroll;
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
          t('已显示最近 {{count}} 条提交').replace(
            '{{count}}',
            new Intl.NumberFormat(locale).format(data.length),
          ),
        ),
      );
    } else if (data.length && next.hasMore && options.onLoadMore) {
      moreButton = action(doc, 'more', 'more', t('加载更多'));
      footer.append(moreButton);
    }
    syncActions();
    empty.hidden = !!data.length;
    empty.textContent = data.length
      ? ''
      : t(emptyText[status === 'ready' ? 'empty' : status] || emptyText.unavailable);
    if (
      (selected && commits.has(selected)) ||
      (compared && info.head && comparedTree()?.head && comparedTree().head !== info.head)
    ) {
      showPage(false);
      detail.scrollTop = detailScroll;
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
    back,
    refresh: () => invoke('refresh'),
    destroy() {
      alive = false;
      clearPageRead();
      host.remove();
      shadow.replaceChildren();
      buttons.clear();
      commits.clear();
    },
  };
}
