import { titles } from '../../shared/features';
import { useLocale } from '../../shared/use-locale';
import { tr } from '../../shared/i18n.js';
/* [INPUT]: Task API, optional surface-supplied state and read recovery, header slot and polling policy.
 * [OUTPUT]: A group-selectable task list with original write targets, retained disclosure and drafts.
 * [POS]: Task-only application entry; no Codex/model dependencies.
 * [PROTOCOL]: Keep board/AGENTS.md in sync. */
import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { Icon } from '../../shared/icons/react';
import { createPortal } from 'react-dom';
import {
  columns as defaults,
  columnTitle,
  calendarWritable,
  scopedTasks,
  taskReadOnly,
  taskGroup,
  taskCalendarId,
  useTasks,
  type Task,
  type TaskRequest,
  type TaskState,
} from './api';
import { TaskDetails, type TaskDraft } from './details';
import { Checklist, type AddTarget } from './checklist';
import { TaskSearch } from './search';
import { EditableTitle } from './editable-title';
import { GroupMenu } from './group-menu';
import { TaskFeedback } from './notice';
import { createPending, inflightSyncNotice, reviewSync, type TaskNotice } from './feedback';
import { activeTask, dragTasks } from './chat-task';
import { useComposerDrag } from '../../shared/composer-drag';
import {
  ListGroups,
  allGroups,
  appleGroups,
  inGroup,
  boardLists,
  groupKeys,
  listGroup,
  matchesList,
  matchesTask,
  type BoardList,
} from './apple-lists';

import { useInputModality } from '../../shared/use-input-modality';

type AddDraft = AddTarget & { title: string; scope?: string };

function sameTarget(a: AddDraft, b: AddDraft) {
  return (
    a.scope === b.scope &&
    a.column === b.column &&
    a.calendarId === b.calendarId &&
    (a.parentId ?? null) === (b.parentId ?? null)
  );
}

export type BoardView = {
  editor?: TaskDraft | null;
  search: string;
  searchOpen?: boolean;
  listAdding?: boolean;
  stage: string;
  tab: string;
  gridLeft?: number;
  quickAdd?: AddDraft | null;
  savedAdds?: AddDraft[];
  appleGroup?: string;
  completed?: boolean;
  collapsedGroups?: string[];
  collapsedLists?: string[];
  listScrollTop?: number;
  pendingReview?: TaskNotice;
};
export function Board({
  request,
  embedded = false,
  locked = false,
  view,
  headerActions,
  poll = true,
  suppliedState,
  connectionError,
  lastReadAt,
  refreshSource,
}: {
  poll?: boolean;
  suppliedState?: TaskState | null;
  connectionError?: string;
  lastReadAt?: number;
  refreshSource?: () => Promise<void>;
  headerActions?: HTMLElement;
  request: TaskRequest;
  embedded?: boolean;
  locked?: boolean;
  view?: BoardView;
}) {
  useLocale();
  const bindDrag = useComposerDrag();
  const {
    state,
    readError,
    notice: commandNotice,
    busy: taskBusy,
    command,
    review,
    reload,
  } = useTasks(poll, request, suppliedState, view?.pendingReview, true, {
    disconnected: !!connectionError,
    lastReadAt,
  });
  const readNotice: TaskNotice | null = readError ? { text: readError, failed: true } : null;
  const retryRead = connectionError && refreshSource ? refreshSource : reload;
  const [dismissedOccurrence, setDismissedOccurrence] = useState<number>();
  const operationNotice =
    commandNotice?.occurrence !== undefined && commandNotice.occurrence === dismissedOccurrence
      ? null
      : commandNotice;
  const writeBlocked = !!commandNotice?.review || !!readError;
  useLayoutEffect(() => {
    if (view) view.pendingReview = commandNotice?.review ? commandNotice : undefined;
  }, [view, commandNotice]);
  const busy = taskBusy || locked;
  const element = useRef<HTMLDivElement>(null);
  const [history, setHistory] = useState(view?.completed ?? false);
  const [settlingList, setSettlingList] = useState<string | null>(null);
  const settling = settlingList !== null;
  const historyButton = useRef<HTMLButtonElement>(null);
  const searchButtonRef = useRef<HTMLButtonElement>(null);
  const returnSearchFocus = useRef(false);

  const addOrigin = useRef<HTMLButtonElement | null>(null);
  const [collapsedGroups, setCollapsedGroups] = useState(view?.collapsedGroups ?? []);
  const [collapsedLists, setCollapsedLists] = useState(view?.collapsedLists ?? []);
  const [searchFold, setSearchFold] = useState({
    query: '',
    groups: [] as string[],
    lists: [] as string[],
  });
  const scroll = useRef<HTMLDivElement>(null);
  const firstRow = useRef<HTMLSpanElement>(null);
  const lastRow = useRef<HTMLSpanElement>(null);
  const boardReady = state?.store.boardEnabled === true;
  useLayoutEffect(() => {
    const list = scroll.current;
    const first = firstRow.current;
    const last = lastRow.current;
    if (!list || !first || !last || !boardReady) return;
    const observer = new IntersectionObserver(
      (entries) => {
        for (const { target, intersectionRatio } of entries)
          list.toggleAttribute(
            target === first ? 'data-more-above' : 'data-more-below',
            intersectionRatio < 1,
          );
      },
      { root: list, threshold: 1 },
    );
    observer.observe(first);
    observer.observe(last);
    return () => observer.disconnect();
  }, [boardReady]);
  const initialScrollTop = useRef(view?.listScrollTop ?? 0);
  const [localCollapsedTasks, setLocalCollapsedTasks] = useState<Record<string, boolean>>({});
  useInputModality();
  const viewKey = history;
  const previousViewKey = useRef(viewKey);
  useLayoutEffect(() => {
    const node = scroll.current;
    const before = previousViewKey.current;
    previousViewKey.current = viewKey;
    if (!node || before === viewKey) return;
    const reduce = matchMedia('(prefers-reduced-motion: reduce)');
    if (
      reduce.matches ||
      document.documentElement.dataset.settingsReducedMotion === 'true' ||
      document.documentElement.dataset.settingsInput === 'keyboard'
    )
      return;
    node.getAnimations().forEach((animation) => animation.cancel());
    const animation = node.animate(
      [
        { opacity: 0.45, transform: 'translateY(3px)' },
        { opacity: 1, transform: 'none' },
      ],
      { duration: 190, easing: 'cubic-bezier(0.22, 1, 0.36, 1)' },
    );
    const cancel = () => animation.cancel();
    reduce.addEventListener('change', cancel);
    window.addEventListener('settings-motion-change', cancel);
    window.addEventListener('keydown', cancel, true);
    return () => {
      cancel();
      reduce.removeEventListener('change', cancel);
      window.removeEventListener('settings-motion-change', cancel);
      window.removeEventListener('keydown', cancel, true);
    };
  }, [viewKey]);
  const tab = 'board';
  const [search, setSearch] = useState(view?.search ?? '');
  const [searchOpen, setSearchOpen] = useState(view?.searchOpen === true);
  useLayoutEffect(() => {
    if (!searchOpen && returnSearchFocus.current) {
      searchButtonRef.current?.focus({ preventScroll: true });
      returnSearchFocus.current = false;
    }
  }, [searchOpen]);
  const [requestedGroup, setRequestedGroup] = useState(view?.appleGroup);
  const [addDrafts, setAddDrafts] = useState<AddDraft[]>(() => [
    ...(view?.quickAdd ? [view.quickAdd] : []),
    ...(view?.savedAdds ?? []),
  ]);
  const [listAdding, setListAdding] = useState(
    !view?.searchOpen && (view?.listAdding ?? !!view?.quickAdd?.title),
  );
  const [draft, setDraft] = useState<TaskDraft | null>(
    view?.editor?.task?.id && view.editor.fields ? view.editor : null,
  );
  const removalFocus = useRef<HTMLElement | null>(null);
  useLayoutEffect(() => {
    if (draft || !removalFocus.current) return;
    const target = removalFocus.current;
    removalFocus.current = null;
    const searchInput = (headerActions ?? element.current)?.querySelector<HTMLInputElement>(
      '.board-search',
    );
    const fallback = searchInput ?? searchButtonRef.current ?? historyButton.current;
    (target.isConnected ? target : fallback)?.focus({ preventScroll: true });
  }, [draft, headerActions]);

  async function removeTask(task: Task, both = false) {
    if (both && !confirm(tr('同时删除 Palboo 和 Apple 提醒事项中的这条任务？'))) return;
    const row = scroll.current?.querySelector<HTMLElement>(
      `[data-list-task="${CSS.escape(task.id)}"]`,
    );
    const group = row?.closest('[data-board-list]');
    const toggles = Array.from(
      group?.querySelectorAll<HTMLButtonElement>('.task-list-row > .task-list-toggle') ?? [],
    ).filter((button) => !row?.contains(button) && !button.disabled && !button.closest('[hidden]'));
    const next = toggles.find(
      (button) =>
        row && (row.compareDocumentPosition(button) & Node.DOCUMENT_POSITION_FOLLOWING) !== 0,
    );
    const target =
      next ??
      toggles.at(-1) ??
      group?.querySelector<HTMLButtonElement>('.board-list-toggle') ??
      group?.closest('[data-board-group]')?.querySelector<HTMLButtonElement>('[data-board-fold]');
    const result = await command(
      {
        op: both ? 'deleteBoth' : 'remove',
        id: task.id,
        expectedTask: task,
        ...(both ? { confirmBoth: true } : {}),
      },
      { at: `detail:${task.id}` },
    );
    if (result) {
      removalFocus.current = target ?? searchButtonRef.current ?? historyButton.current;
      updateDraft(null);
    }
  }
  function updateDraft(next: TaskDraft | null) {
    if (view) view.editor = next;
    setDraft(next);
  }
  const columns = (state?.store.columns ?? defaults).map((column) => ({
    ...column,
    title: columnTitle(column),
  }));
  const defaultColumnId = columns.find((column) => column.id !== 'done')?.id || 'todo';
  const store = state?.store;
  const apple = !!store?.bindings.allLists;
  const scope = JSON.stringify([apple, apple ? '' : store?.bindings.calendarId]);
  const tasks = store ? scopedTasks(store) : [];
  const lists = store ? boardLists(store, columns, tasks) : new Map<string, BoardList>();
  const query = searchOpen ? search.trim().toLowerCase() : '';
  const groups = apple ? appleGroups(lists, store?.appleCatalogAccounts) : [];
  const defaultList = lists.get(apple ? (store?.bindings.calendarId ?? '') : defaultColumnId);
  const project = groups.filter((group) => group.title === 'Project');
  const current = groups.find((group) => group.key === requestedGroup);
  const prior =
    requestedGroup && !current ? groups.filter((group) => group.legacyKey === requestedGroup) : [];
  const migrated = prior.length === 1 ? prior[0].key : undefined;
  // An older cached list only had a group name. Adopt its native ID when the directory arrives.
  useEffect(() => {
    if (migrated) setRequestedGroup(migrated);
  }, [migrated]);
  const selection =
    current?.key ??
    migrated ??
    project.find((group) => defaultList && inGroup(defaultList, group.key))?.key ??
    project[0]?.key ??
    allGroups;
  const visibleLists = Array.from(lists.values()).filter((list) => inGroup(list, selection));

  function draftTarget(d: AddDraft) {
    if (!store || (d.scope && d.scope !== scope)) return;
    const id = apple ? d.calendarId : d.column;
    const list = id !== undefined && lists.get(id);
    if (!list || !inGroup(list, selection)) return;
    if (apple ? !calendarWritable(store, list.id) : !!d.calendarId) return;
    if (d.parentId) {
      const parent = list.tasks.find((t) => t.id === d.parentId);
      if (
        !parent ||
        parent.fields.parentId ||
        parent.archived ||
        parent.fields.completed ||
        taskReadOnly(parent, store) ||
        parent.remoteMissing ||
        parent.conflict ||
        parent.remote?.recurring
      )
        return;
    }
    return list;
  }
  const quickAdd = addDrafts.find(draftTarget);
  const draftList = quickAdd && draftTarget(quickAdd);
  const adding = !history && listAdding && !!draftList && !searchOpen;
  function openAdd(target: AddDraft) {
    setAddDrafts((previous) => {
      const saved = previous.find((d) => sameTarget(d, target));
      const others = previous.filter((d) => d !== saved && d.title);
      return [saved ?? target, ...others];
    });
    setListAdding(true);
  }
  const foldedGroups = query
    ? searchFold.query === query
      ? searchFold.groups
      : []
    : collapsedGroups;
  const foldedLists = query ? (searchFold.query === query ? searchFold.lists : []) : collapsedLists;

  function listKey(list: BoardList) {
    return JSON.stringify([scope, list.id]);
  }
  function toggleFold(type: 'groups' | 'lists', key: string) {
    const toggle = (ids: string[]) =>
      ids.includes(key) ? ids.filter((id) => id !== key) : [...ids, key];
    if (query) {
      setSearchFold((previous) => {
        const current = previous.query === query ? previous : { query, groups: [], lists: [] };
        return { ...current, [type]: toggle(current[type]) };
      });
    } else if (type === 'groups') setCollapsedGroups(toggle);
    else setCollapsedLists(toggle);
  }
  function toggleAdd(list: BoardList, origin: HTMLButtonElement) {
    const resume = draftList === list && !quickAdd?.parentId;
    if (adding && resume) {
      setListAdding(false);
      origin.focus({ preventScroll: true });
      return;
    }
    addOrigin.current = origin;
    const key = listKey(list);
    const group = listGroup(list).key;
    setCollapsedGroups((ids) => ids.filter((id) => id !== group));
    setCollapsedLists((ids) => ids.filter((id) => id !== key));
    if (resume) setListAdding(true);
    else
      openAdd({
        scope,
        column: apple ? defaultColumnId : list.id,
        title: '',
        parentId: null,
        ...(apple ? { calendarId: list.id } : {}),
      });
  }

  const loaded = !!store;
  useLayoutEffect(() => {
    if (loaded && scroll.current) scroll.current.scrollTop = initialScrollTop.current;
  }, [loaded]);

  useEffect(() => {
    if (view)
      Object.assign(view, {
        search,
        searchOpen,
        listAdding,
        stage: view.stage || defaultColumnId,
        tab,
        quickAdd: addDrafts[0] ?? null,
        savedAdds: addDrafts.slice(1),
        appleGroup: requestedGroup,
        editor: draft,
        completed: history,
        collapsedGroups,
        collapsedLists,
      });
  }, [
    view,
    search,
    searchOpen,
    listAdding,
    defaultColumnId,
    tab,
    addDrafts,
    requestedGroup,
    draft,
    history,
    collapsedGroups,
    collapsedLists,
  ]);
  useEffect(() => {
    const resize = (e: Event) => {
      void request('tasks/command', { op: 'windowSize', size: (e as CustomEvent).detail }).catch(
        () => {},
      );
    };
    window.addEventListener('board-size', resize);
    return () => window.removeEventListener('board-size', resize);
  }, [request]);
  const readAction = readNotice && (
    <button type="button" disabled={busy} onClick={() => void retryRead()}>
      {tr('重新读取')}
    </button>
  );
  if (!state || !store)
    return (
      <main className="loading">
        <h1>{titles.board}</h1>
        {readNotice ? (
          <TaskFeedback notice={readNotice} required>
            {readAction}
          </TaskFeedback>
        ) : (
          <p role="status">{tr('正在读取本地任务…')}</p>
        )}
      </main>
    );
  if (!state.store.boardEnabled)
    return <div className="loading">{tr('任务清单已停用，请在设置页开启。')}</div>;
  const selected = groups.find((group) => group.key === selection);
  function groupActions(group: typeof selected) {
    if (!group?.anchor || !group.id || history || busy || settling || writeBlocked) return {};
    const { anchor: listId, id: groupId, title: expectedTitle, key } = group;
    function createList() {
      const requestId = crypto.randomUUID();
      return async (title: string) => {
        const result = await command<{ id: string }>(
          {
            op: 'editHierarchy',
            action: 'createList',
            listId,
            targetGroupId: groupId,
            requestId,
            title,
          },
          { at: `group:${key}` },
        );
        if (result) {
          setSearchOpen(false);
          setSearch('');
          setRequestedGroup(selection);
          setCollapsedGroups((ids) => ids.filter((id) => id !== key));
          if (result.id) {
            addOrigin.current = null;
            openAdd({
              scope,
              column: defaultColumnId,
              calendarId: result.id.toUpperCase(),
              title: '',
              parentId: null,
            });
          }
        }
        return result;
      };
    }
    function renameGroup(title: string) {
      setRequestedGroup(selection);
      return command(
        {
          op: 'editHierarchy',
          action: 'renameGroup',
          listId,
          groupId,
          expectedTitle,
          title,
        },
        { at: `group:${key}` },
      );
    }
    return {
      create: state?.hierarchyEditable ? createList : undefined,
      rename: state?.groupEditable ? renameGroup : undefined,
    };
  }
  const entries = visibleLists.flatMap((list) => {
    const nameMatch = !!query && matchesList(list, query);
    const matching =
      query && !nameMatch ? list.tasks.filter((task) => matchesTask(task, query)) : list.tasks;
    const hasRows = matching.some((task) => (taskGroup(task) === 'done') === history);
    const addingHere = adding && draftList === list;
    const keepEmpty = settlingList === listKey(list) || addingHere;
    const showEmpty = !history && !list.unavailable && (nameMatch || (!apple && !query));
    if (!hasRows && !keepEmpty && !showEmpty) return [];
    return [{ list, matching, hasRows }];
  });
  const canDrag = !history && !locked && !connectionError && !busy && !settling;
  const hasRows = entries.some((entry) => entry.hasRows);
  const editingTask = tasks.find((task) => task.id === draft?.task.id);
  const editingList =
    editingTask && lists.get(taskCalendarId(editingTask) || store.bindings.calendarId);
  const editorInGroup = !apple || !editingList || inGroup(editingList, selection);
  const showEditor =
    draft &&
    editorInGroup &&
    (editingTask || !store.tasks.some((task) => task.id === draft.task.id));
  const inflight = store.inflight;
  const pendingText = inflight?.action === 'create' ? createPending : inflightSyncNotice(state);
  const pendingNotice: TaskNotice | null =
    inflight && pendingText
      ? {
          text: pendingText,
          at: `detail:${inflight.taskId}`,
        }
      : null;
  const notice =
    (pendingNotice && (operationNotice?.text === reviewSync || operationNotice?.checkDelete)
      ? pendingNotice
      : operationNotice || pendingNotice) || readNotice;
  const noticeRequired = !!notice && (notice === pendingNotice || notice === readNotice);
  const dismissNotice =
    notice && notice === operationNotice
      ? () => setDismissedOccurrence(notice.occurrence)
      : undefined;
  const detailNotice =
    showEditor &&
    draft.open &&
    (notice?.at === `detail:${draft.task.id}` ||
      notice?.at === `task:${draft.task.id}` ||
      notice?.review ||
      (notice && !notice.at))
      ? notice
      : null;
  const noticeAction =
    notice === readNotice ? (
      readAction
    ) : notice?.review ? (
      <button type="button" disabled={busy} onClick={() => void review()}>
        {tr('已核对，关闭提示')}
      </button>
    ) : notice?.text === createPending && inflight?.action === 'create' ? (
      <button
        type="button"
        disabled={busy}
        onClick={() => {
          if (confirm(tr('确认已核对 Apple 提醒事项？此操作会归档本地记录。')))
            void command({ op: 'uncertain', confirmChecked: true });
        }}
      >
        {tr('已核对，归档本地记录')}
      </button>
    ) : null;
  const isTaskCollapsed = (id: string) =>
    store.collapsedTasks?.includes(id) ?? !!localCollapsedTasks[id];
  async function setCollapsed(id: string, collapsed: boolean, passive = false) {
    if (locked || !store) return;
    if (store.collapsedTasks === undefined) {
      setLocalCollapsedTasks((previous) => ({ ...previous, [id]: collapsed }));
      return;
    }
    await command({ op: 'collapse', target: 'task', id, collapsed }, { at: `task:${id}`, passive });
  }
  const editTask = (task: Task) => {
    if (draft?.task.id === task.id) return updateDraft({ ...draft, open: true });
    if (
      draft &&
      JSON.stringify(draft.fields) !== JSON.stringify(draft.task.fields) &&
      !confirm(tr('放弃之前未保存的任务修改？'))
    )
      return;
    updateDraft({
      task: structuredClone(task),
      fields: structuredClone(task.fields),
      open: true,
    });
  };
  const searchButton = (
    <button
      ref={searchButtonRef}
      type="button"
      aria-label={tr('搜索任务')}
      title={tr('搜索任务')}
      aria-expanded={searchOpen}
      onClick={() => {
        setListAdding(false);
        setSearchOpen(true);
      }}
    >
      <Icon name="search" />
    </button>
  );
  const tools = searchOpen ? (
    <TaskSearch
      value={search}
      change={setSearch}
      slot={headerActions}
      dismissEmpty={() => setSearchOpen(false)}
      close={() => {
        returnSearchFocus.current = true;
        setSearch('');
        setSearchOpen(false);
        setSearchFold({ query: '', groups: [], lists: [] });
      }}
    />
  ) : (
    <>
      {searchButton}
      <button
        ref={historyButton}
        type="button"
        aria-label={tr(history ? '返回待办' : '查看已完成')}
        title={tr(history ? '返回待办' : '查看已完成')}
        disabled={busy || settling}
        onClick={() => setHistory(!history)}
      >
        <Icon name={history ? 'back' : 'task-completed'} />
      </button>
    </>
  );
  return (
    <div
      ref={element}
      className={`board-app ${embedded ? 'embedded' : ''}`}
      data-view-mode="list"
      data-completed-view={history || undefined}
      data-intrinsic-width="content"
    >
      {!embedded && (
        <header className="board-header">
          <h1>{tr(history ? '已完成' : '待办事项')}</h1>
        </header>
      )}
      {showEditor && (
        <TaskDetails
          draft={draft}
          current={editingTask}
          calendarReadOnly={!!editingTask && taskReadOnly(editingTask, store)}
          columns={apple ? [] : columns}
          busy={busy}
          writeLocked={writeBlocked || inflight?.taskId === draft.task.id}
          notice={detailNotice}
          noticeAction={detailNotice && noticeAction}
          noticeRequired={noticeRequired}
          dismissNotice={dismissNotice}
          change={(fields) => updateDraft({ ...draft, fields })}
          remove={history ? undefined : () => void removeTask(draft.task)}
          removeBoth={
            !history && state.checkedDelete && editingTask?.remote
              ? () => void removeTask(draft.task, true)
              : undefined
          }
          close={() => updateDraft({ ...draft, open: false })}
          reload={() => {
            const task = state.store.tasks.find((t) => t.id === draft.task.id);
            if (task && confirm(tr('丢弃未保存修改并载入最新任务？')))
              updateDraft({
                task: structuredClone(task),
                fields: structuredClone(task.fields),
                open: true,
              });
          }}
          save={() => {
            void command(
              {
                op: 'update',
                id: draft.task.id,
                expectedTask: draft.task,
                fields: { ...draft.fields, title: draft.fields.title.trim() },
              },
              { at: `detail:${draft.task.id}` },
            ).then((result) => {
              if (result) updateDraft(null);
            });
          }}
        />
      )}
      <main className="board-main" data-feedback-host>
        {!headerActions && (
          <div className="task-list-toolbar">
            <div className="board-tools">{tools}</div>
          </div>
        )}
        {apple && (
          <div>
            <EditableTitle
              key={selection}
              title={selected?.title ?? ''}
              {...groupActions(selected)}
            >
              {(bindings) => (
                <GroupMenu
                  bindings={bindings}
                  groups={groups}
                  drag={dragTasks(
                    bindDrag,
                    groups.find(({ key }) => key === selection)?.title || '',
                    visibleLists.flatMap((list) => list.tasks),
                    canDrag &&
                      selection !== allGroups &&
                      visibleLists.some((list) => list.tasks.some(activeTask)),
                  )}
                  value={selection}
                  disabled={busy || settling}
                  change={(key) => {
                    setRequestedGroup(key);
                    if (scroll.current) scroll.current.scrollTop = 0;
                  }}
                />
              )}
            </EditableTitle>
          </div>
        )}
        {notice && !(draft?.open && showEditor) && (
          <TaskFeedback notice={notice} required={noticeRequired} onDismiss={dismissNotice}>
            {noticeAction}
          </TaskFeedback>
        )}
        <div
          className="task-list"
          ref={scroll}
          onKeyDown={groupKeys}
          onScroll={(event) => {
            if (view) view.listScrollTop = event.currentTarget.scrollTop;
          }}
        >
          <span ref={firstRow} className="task-scroll-edge" aria-hidden="true" />
          <ListGroups
            entries={entries}
            drag={(key, heading) => {
              const tasks = visibleLists
                .filter((list) => listGroup(list).key === key)
                .flatMap((list) => list.tasks);
              return dragTasks(bindDrag, heading, tasks, canDrag && tasks.some(activeTask));
            }}
            selection={selection}
            choices={groups}
            groupActions={groupActions}
            collapsed={foldedGroups}
            toggle={(key) => {
              if (adding && draftList && listGroup(draftList).key === key) setListAdding(false);
              toggleFold('groups', key);
            }}
            render={({ list, matching }) => {
              const key = listKey(list);
              const expanded = list.unavailable || !foldedLists.includes(key);
              const listAdd = adding && draftList === list;
              const rootAdd = listAdd && !quickAdd?.parentId;
              const addLabel = tr('添加待办：{{title}}', { title: list.title });
              return (
                <section
                  className={list.unavailable ? undefined : 'board-list'}
                  key={key}
                  data-board-list={list.id}
                  aria-label={list.unavailable ? undefined : list.title}
                >
                  {!list.unavailable && (
                    <div className="board-list-heading">
                      <button
                        type="button"
                        className="board-list-toggle"
                        aria-label={tr(expanded ? '收起列表：{{title}}' : '展开列表：{{title}}', {
                          title: list.title,
                        })}
                        data-board-fold
                        data-board-entry={list.id}
                        aria-expanded={expanded}
                        onClick={() => {
                          if (expanded && listAdd) setListAdding(false);
                          toggleFold('lists', key);
                        }}
                      >
                        <Icon
                          name={expanded ? 'chevron-down' : 'chevron-right'}
                          className="task-group-chevron"
                        />
                      </button>
                      <EditableTitle
                        title={list.title}
                        rename={
                          !history &&
                          !busy &&
                          !writeBlocked &&
                          !settling &&
                          (!apple || (state.hierarchyEditable && list.calendar?.writable))
                            ? (title) =>
                                command(
                                  apple
                                    ? {
                                        op: 'editHierarchy',
                                        action: 'renameList',
                                        listId: list.id,
                                        expectedTitle: list.title,
                                        title,
                                      }
                                    : {
                                        op: 'renameColumn',
                                        id: list.id,
                                        title,
                                        revision: store.revision,
                                      },
                                  { at: `list:${key}` },
                                )
                            : undefined
                        }
                      >
                        {(bindings, start) => (
                          <button
                            type="button"
                            className="board-list-name"
                            {...bindings}
                            {...dragTasks(
                              bindDrag,
                              list.title,
                              list.tasks,
                              canDrag && list.tasks.some(activeTask),
                            )}
                            onClick={start}
                            aria-disabled={!start}
                          >
                            {list.title}
                          </button>
                        )}
                      </EditableTitle>
                      {!history &&
                        (!searchOpen || (apple && !!query && matchesList(list, query))) &&
                        (!apple || calendarWritable(store, list.id)) && (
                          <button
                            type="button"
                            className="task-list-action board-list-add"
                            aria-label={addLabel}
                            title={addLabel}
                            aria-expanded={rootAdd}
                            disabled={busy || settling}
                            onMouseDown={(event) => {
                              if (rootAdd) event.preventDefault();
                            }}
                            onClick={(event) => {
                              if (searchOpen) {
                                setSearchOpen(false);
                                setSearch('');
                                setSearchFold({ query: '', groups: [], lists: [] });
                              }
                              toggleAdd(list, event.currentTarget);
                            }}
                          >
                            <Icon name="plus" />
                          </button>
                        )}
                    </div>
                  )}
                  <div
                    className={list.unavailable ? undefined : 'board-list-content'}
                    hidden={!expanded}
                  >
                    <Checklist
                      list={list}
                      tasks={matching}
                      store={store}
                      history={history}
                      canDrag={canDrag}
                      busy={busy || (settling && settlingList !== key)}
                      inflight={store.inflight?.taskId}
                      command={(data) =>
                        command(data, {
                          at: data.id ? `task:${data.id}` : `add:${key}`,
                        })
                      }
                      writeBlocked={writeBlocked}
                      edit={editTask}
                      title={quickAdd?.title ?? ''}
                      adding={listAdd}
                      addTarget={{
                        column: quickAdd?.column || defaultColumnId,
                        parentId: quickAdd?.parentId ?? null,
                        calendarId: quickAdd?.calendarId,
                      }}
                      searching={!!query}
                      isTaskCollapsed={isTaskCollapsed}
                      onToggleTaskCollapse={(id) => void setCollapsed(id, !isTaskCollapsed(id))}
                      onStartSubtaskAdd={(task, origin) => {
                        addOrigin.current = origin;
                        setSearchOpen(false);
                        if (listAdding && quickAdd?.parentId === task.id) {
                          setListAdding(false);
                          origin?.focus({ preventScroll: true });
                          return;
                        }
                        const col = apple
                          ? task.fields.column === 'waiting'
                            ? 'todo'
                            : task.fields.column
                          : list.id;
                        if (isTaskCollapsed(task.id)) void setCollapsed(task.id, false, true);
                        openAdd({
                          scope,
                          column: col,
                          title: '',
                          parentId: task.id,
                          ...(apple ? { calendarId: list.id } : {}),
                        });
                      }}
                      onIndent={async (task, parent) => {
                        const wasCollapsed = isTaskCollapsed(parent.id);
                        const result = await command(
                          {
                            op: 'update',
                            id: task.id,
                            expectedTask: task,
                            fields: {
                              ...task.fields,
                              column: parent.fields.column,
                              parentId: parent.id,
                            },
                          },
                          { at: `task:${task.id}` },
                        );
                        if (result && wasCollapsed) await setCollapsed(parent.id, false, true);
                        return !!result;
                      }}
                      onOutdent={async (task) => {
                        const result = await command(
                          {
                            op: 'update',
                            id: task.id,
                            expectedTask: task,
                            fields: {
                              ...task.fields,
                              parentId: null,
                            },
                          },
                          { at: `task:${task.id}` },
                        );
                        return !!result;
                      }}
                      setTitle={(title) =>
                        setAddDrafts((current) =>
                          current.map((d) => (d === quickAdd ? { ...d, title } : d)),
                        )
                      }
                      dismissEmpty={() => setListAdding(false)}
                      finishAdding={() => {
                        setListAdding(false);
                        setAddDrafts((current) => current.filter((d) => d !== quickAdd));
                        (addOrigin.current?.isConnected
                          ? addOrigin.current
                          : searchButtonRef.current
                        )?.focus({
                          preventScroll: true,
                        });
                      }}
                      focusFallback={() => {
                        const searchInput = (
                          headerActions ?? element.current
                        )?.querySelector<HTMLInputElement>('.board-search');
                        const add = element.current?.querySelector<HTMLButtonElement>(
                          `[data-board-list="${CSS.escape(list.id)}"] .board-list-add`,
                        );
                        (
                          searchInput ??
                          (add?.disabled ? null : add) ??
                          searchButtonRef.current
                        )?.focus({
                          preventScroll: true,
                        });
                      }}
                      setSettling={(active) =>
                        setSettlingList((previous) =>
                          active ? key : previous === key ? null : previous,
                        )
                      }
                    />
                  </div>
                </section>
              );
            }}
          />
          {!hasRows && !adding && !settling && !notice && (
            <div className="task-list-empty" role="status">
              {tr(query ? '没有匹配的任务' : history ? '暂无已完成任务' : '暂无待办')}
            </div>
          )}
          <span ref={lastRow} className="task-scroll-edge" aria-hidden="true" />
        </div>
        {headerActions && createPortal(tools, headerActions)}
      </main>
    </div>
  );
}
