/* [INPUT]: 承载元素或 ShadowRoot、当前 Git 快照、语言及刷新/分页回调。
 * [OUTPUT]: mountGitHistory；实例以 update 更新完整快照，以 destroy 卸载。
 * [POS]: 工作台可复用的纯 DOM 入口；交互、滚动与焦点只属于本次挂载。
 * [PROTOCOL]: 变更时更新此头部，然后检查 AGENTS.md */
import { layoutGitHistory } from './graph.js';
import { gitHistoryStyles } from './styles.js';
import {
  action,
  commitDetails,
  commitRow,
  contextInfo,
  contextRow,
  element,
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
 * update(snapshot, options?) 接收累计快照。locale/onRefresh/onLoadMore 可原位替换。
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
  const empty = element(doc, 'p', 'empty');
  empty.setAttribute('role', 'status');
  listPane.append(list, footer);
  panel.append(header, directory, notice, listPane, detail, empty);
  shadow.append(element(doc, 'style', '', gitHistoryStyles), panel);
  container.append(host);

  let locale, t, info, refs, selected, savedAnchor, moreButton, refreshButton, request;
  let commits = new Map();
  let buttons = new Map();
  let alive = true;

  function readAnchor() {
    const top = listPane.scrollTop;
    const left = listPane.scrollLeft;
    const viewportTop = listPane.getBoundingClientRect().top;
    if (top > 0) {
      for (const [id, button] of buttons) {
        const rect = button.getBoundingClientRect();
        if (rect.bottom > viewportTop) return { top, left, id, offset: rect.top - viewportTop };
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
      directory.replaceChildren(worktreeDirectory(doc, snapshot.worktrees, info.head, commits, t));
    } else {
      directory.replaceChildren();
    }
  }

  function locateHead(head) {
    const button = buttons.get(head);
    if (!button) return;
    toggleDirectory(false);
    if (selected) backToList();
    const top = button.getBoundingClientRect().top - listPane.getBoundingClientRect().top;
    if (top < 0 || top + button.offsetHeight > listPane.clientHeight) {
      listPane.scrollTop += top - Math.max(0, (listPane.clientHeight - button.offsetHeight) / 2);
    }
    button.focus({ preventScroll: true });
  }

  function showDetail(id, focus) {
    selected = id;
    listPane.hidden = true;
    detail.replaceChildren(commitDetails(doc, commits.get(id), refs.get(id) || [], locale, t));
    detail.hidden = false;
    if (focus) {
      detail.scrollTop = 0;
      detail.firstElementChild.focus();
    }
  }

  function backToList() {
    const button = buttons.get(selected);
    selected = null;
    detail.hidden = true;
    detail.replaceChildren();
    listPane.hidden = false;
    restoreAnchor(savedAnchor);
    button?.focus({ preventScroll: true });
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
      await callback();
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
      savedAnchor = readAnchor();
      showDetail(button.dataset.commit, true);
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
    if (event.key === 'Escape' && !directory.hidden) {
      event.preventDefault();
      event.stopPropagation();
      toggleDirectory(false);
      header.querySelector('[data-action="trees"]').focus();
      return;
    }
    if (event.key === 'Escape' && selected) {
      event.preventDefault();
      event.stopPropagation();
      backToList();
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
    const anchor = sameTree && (selected ? savedAnchor : readAnchor());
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
      savedAnchor = null;
      request = null;
    }
    notice.hidden = true;
    const hasDirectory = next?.worktrees?.length > 1;
    const expanded = !!(hasDirectory && sameTree && !directory.hidden);
    const directoryScroll = directory.scrollTop;
    header.replaceChildren(contextRow(doc, info, t, hasDirectory ? expanded : null));
    refreshButton = null;
    if (options.onRefresh) {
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
    if (selected && commits.has(selected)) {
      showDetail(selected, false);
      detail.scrollTop = detailScroll;
    } else {
      selected = null;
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
      if (active.action === 'refresh') focus = refreshButton;
      if (active.action === 'back')
        focus = selected ? detail.firstElementChild : list.querySelector('button') || refreshButton;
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
    destroy() {
      alive = false;
      host.remove();
      shadow.replaceChildren();
      buttons.clear();
      commits.clear();
    },
  };
}
