/*
 * [INPUT]: 宿主侧栏行、经宿主确认的归档 ID 与当前 Palboo 生命周期。
 * [OUTPUT]: 仅对已归档的独立会话行应用可撤销的显示标记，保留项目与分组。
 * [POS]: 只调整侧栏呈现；按宿主和会话 ID 核对，不写入归档或项目目录。
 * [PROTOCOL]: 变更时更新此头部，然后检查 AGENTS.md。
 */
const sidebarSelector = 'aside.app-shell-left-panel';
const rowAttribute = 'data-app-action-sidebar-thread-row';
const rowSelector = `[${rowAttribute}]`;
const projectAttributes = [
  'data-app-action-sidebar-project-row',
  'data-sidebar-project-container-id',
];
const projectSelector = projectAttributes.map((attribute) => `[${attribute}]`).join(',');
const structureSelector = `${rowSelector},${projectSelector}`;
// A recycled project or group can still carry its former conversation's attributes.
const individualRow = `${rowSelector}:not(${projectSelector}):not(:has(${structureSelector}))`;
const marker = 'data-palboo-sidebar-archived';
const styleId = 'palboo-sidebar-archived-style';
const rowAttributes = [
  rowAttribute,
  ...projectAttributes,
  'data-app-action-sidebar-thread-id',
  'data-app-action-sidebar-thread-host-id',
  'data-app-action-sidebar-thread-kind',
  'data-app-action-sidebar-thread-pinned',
  'data-app-action-sidebar-thread-selected',
];
const sources = new Map([
  ['local', 'local'],
  ['durable', 'cloud'],
]);

function threadKey(host, value) {
  if (typeof value !== 'string') return null;
  const id = value.startsWith(`${host}:`) ? value.slice(host.length + 1) : value;
  // Durable 行中当前宿主使用 durable:local:<id>，原生归档清单使用裸 ID。
  const key = host === 'durable' && id.startsWith('local:') ? id.slice(6) : id;
  return /^[a-f\d]{8}(?:-[a-f\d]{4}){3}-[a-f\d]{12}$/i.test(key) ? key : null;
}

function identity(row) {
  const data = row.dataset;
  const host = data.appActionSidebarThreadHostId;
  const source = sources.get(host);
  if (!source || data.appActionSidebarThreadKind !== 'local') return null;
  const key = threadKey(host, data.appActionSidebarThreadId);
  return key ? { source, key } : null;
}

export function createArchivedSidebar({ read, isCurrent, doc = document }) {
  const snapshots = new Map();
  const marked = new Set();
  let sidebar = null;
  let observer = null;
  let style = null;
  let timer = 0;
  let enabled = false;

  function clearMarks() {
    for (const row of marked) row.removeAttribute(marker);
    marked.clear();
  }

  function schedule() {
    if (enabled && sidebar && !timer) timer = window.setTimeout(reconcile, 45);
  }

  function reconcile() {
    timer = 0;
    if (!enabled || !isCurrent() || !sidebar?.isConnected) return;
    const next = new Set();
    const needed = new Set();
    for (const row of sidebar.querySelectorAll(rowSelector)) {
      const result = identity(row);
      if (
        !result ||
        row.dataset.appActionSidebarThreadPinned === 'true' ||
        row.dataset.appActionSidebarThreadSelected === 'true'
      )
        continue;
      const { source, key } = result;
      needed.add(source);
      if (snapshots.get(source)?.ids?.has(key) && row.matches(individualRow)) next.add(row);
    }
    for (const row of marked) {
      if (!next.has(row)) {
        row.removeAttribute(marker);
        marked.delete(row);
      }
    }
    for (const row of next) {
      if (marked.has(row)) continue;
      row.setAttribute(marker, '');
      marked.add(row);
    }
    for (const source of needed) {
      const cached = snapshots.get(source);
      if (cached?.loading || cached?.current || cached?.retryAfter > Date.now()) continue;
      const snapshot = { ids: cached?.ids, loading: true };
      snapshots.set(source, snapshot);
      void Promise.resolve()
        .then(() =>
          read(source, () => enabled && isCurrent() && snapshots.get(source) === snapshot),
        )
        .then((ids) => {
          if (snapshots.get(source) !== snapshot) return;
          snapshot.ids = ids;
          snapshot.loading = false;
          snapshot.current = true;
          schedule();
        })
        .catch(() => {
          if (snapshots.get(source) !== snapshot) return;
          snapshot.loading = false;
          snapshot.retryAfter = Date.now() + 2000;
        });
    }
  }

  function sync() {
    if (!enabled || !isCurrent() || sidebar?.isConnected) return;
    const next = doc.querySelector(sidebarSelector);
    if (next === sidebar) return;
    observer?.disconnect();
    clearMarks();
    sidebar = next;
    if (sidebar) {
      observer = new MutationObserver((mutations) => {
        if (
          mutations.some(
            ({ type, addedNodes, removedNodes }) =>
              type === 'attributes' ||
              [...addedNodes, ...removedNodes].some(
                (node) =>
                  node instanceof Element &&
                  (node.matches(structureSelector) || node.querySelector(structureSelector)),
              ),
          )
        )
          schedule();
      });
      observer.observe(sidebar, {
        childList: true,
        subtree: true,
        attributes: true,
        attributeFilter: rowAttributes,
      });
      schedule();
    }
  }

  function refresh(source) {
    // 同一连接重新读取时保留已核验的显示，避免旧聊天在分页期间闪现。
    for (const [key, snapshot] of snapshots) {
      if (!source || key === source) snapshots.set(key, { ids: snapshot.ids });
    }
    sync();
    schedule();
  }

  function reset() {
    snapshots.clear();
    clearMarks();
    refresh();
  }

  function onVisible() {
    if (!doc.hidden) refresh();
  }

  function onNotification(event) {
    if (event.source && event.source !== doc.defaultView) return;
    const data = event.data;
    if (data?.type === 'codex-app-server-connection-changed') return reset();
    if (data?.type !== 'mcp-notification') return;
    const notice = data.method ? data : data.notification;
    if (notice?.method === 'account/updated') return reset();
    if (notice?.method === 'thread/archived' || notice?.method === 'thread/unarchived') {
      const source = sources.get(data.hostId);
      if (!source) return;
      if (notice.method === 'thread/unarchived') {
        snapshots.get(source)?.ids?.delete(threadKey(data.hostId, notice.params?.threadId));
      }
      refresh(source);
    }
  }

  return {
    sync,
    refresh,
    setEnabled(next) {
      if (enabled === next) return;
      enabled = next;
      if (enabled) {
        style = doc.createElement('style');
        style.id = styleId;
        style.textContent = `${sidebarSelector} ${individualRow}[${marker}] { display: none !important; }`;
        doc.head.append(style);
        doc.defaultView?.addEventListener('message', onNotification);
        doc.addEventListener('visibilitychange', onVisible);
        sync();
        return;
      }
      doc.defaultView?.removeEventListener('message', onNotification);
      doc.removeEventListener('visibilitychange', onVisible);
      window.clearTimeout(timer);
      timer = 0;
      observer?.disconnect();
      observer = null;
      sidebar = null;
      snapshots.clear();
      clearMarks();
      style?.remove();
      style = null;
    },
  };
}
