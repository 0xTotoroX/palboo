import { titles } from '../../shared/features';
import { useLocale } from '../../shared/use-locale';
import { tr } from '../../shared/i18n.js';
/* [INPUT]: Task API, optional surface-supplied state and read recovery, header slot and polling policy.
 * [OUTPUT]: Board-scoped history, moves, context menu, editable breadcrumbs, per-branch and scoped bulk disclosure, scoped drafts and safe task operations.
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
import { parentCommand, imageIds } from './native-tasks';
import { TaskPictures, useDetailPictures } from './detail-pictures';
import { Checklist, type AddTarget } from './checklist';
import { TaskSearch } from './search';
import { EditableTitle } from './editable-title';
import {
  TaskFold,
  Trail,
  boardRoot,
  useBranch,
  useFolds,
  catalogRequestId,
  type Branch,
  type OutlineView,
  type Crumb,
} from './outline';
import { location, relocation, useBoardDrag } from './move';
import { useBoardHistory } from './history';
import { useBoardActions } from './actions';
import { GroupPath } from './group-menu';
import { TaskFeedback } from './notice';
import { createPending, inflightSyncNotice, reviewSync, type TaskNotice } from './feedback';
import { activeTask, dragTasks } from './chat-task';
import { useTaskSelection } from './task-selection';
import { useComposerDrag } from '../../shared/composer-drag';
import {
  ListGroups,
  allGroups,
  ungrouped,
  appleGroups,
  inGroup,
  boardLists,
  groupKeys,
  listGroup,
  listSections,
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
    a.sectionId === b.sectionId &&
    (a.parentId ?? null) === (b.parentId ?? null)
  );
}

export type BoardView = OutlineView & {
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
  revealedParents?: string[];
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
    command: send,
    review,
    reload,
  } = useTasks(poll, request, suppliedState, view?.pendingReview, true, {
    disconnected: !!connectionError,
    lastReadAt,
  });
  const [warning, setWarning] = useState<TaskNotice | null>(null);
  const warn = (text: string) => setWarning({ text, failed: true });
  const edits = useBoardHistory(state, send, warn);
  const { command } = edits;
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
  // 展开全部只临时显示原来收起的子任务，避免逐条写入任务服务。
  const [revealedParents, setRevealedParents] = useState<string[]>(view?.revealedParents ?? []);
  const groupFolds = useFolds('group', view?.collapsedGroups);
  const listFolds = useFolds('list', view?.collapsedLists);
  const sectionFolds = useFolds('section', view?.foldedSections);
  const { keys: collapsedGroups } = groupFolds;
  const { keys: collapsedLists } = listFolds;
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
  const pictures = useDetailPictures();
  const removalFocus = useRef<HTMLElement | null>(null);
  useLayoutEffect(() => {
    if (draft?.open || !removalFocus.current) return;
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
    ).filter(
      (button) =>
        !row?.contains(button) &&
        !button.disabled &&
        !button.closest('.board-list-content[hidden],.board-list-group-content[hidden]'),
    );
    const next = toggles.find(
      (button) =>
        row && (row.compareDocumentPosition(button) & Node.DOCUMENT_POSITION_FOLLOWING) !== 0,
    );
    const target =
      next ??
      toggles.at(-1) ??
      group?.querySelector<HTMLButtonElement>('.board-list-name') ??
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
    if (!next) pictures.clear();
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
  const current = groups.find((group) => group.key === requestedGroup);
  const prior =
    requestedGroup && !current ? groups.filter((group) => group.legacyKey === requestedGroup) : [];
  const migrated = prior.length === 1 ? prior[0].key : undefined;
  // An older cached list only had a group name. Adopt its native ID when the directory arrives.
  useEffect(() => {
    if (migrated) setRequestedGroup(migrated);
  }, [migrated]);
  const selection = current?.key ?? migrated ?? allGroups;
  const { branch, go } = useBranch(view, scroll, selection);
  const visibleLists = Array.from(lists.values()).filter((list) => inGroup(list, selection));
  const taskSelection = useTaskSelection(scroll, visibleLists);
  const dragTree = useBoardDrag(
    store,
    !history &&
      !searchOpen &&
      !busy &&
      !settling &&
      !connectionError &&
      !writeBlocked &&
      (taskSelection.ids?.size ?? 0) <= 1,
    command,
    (id) => {
      if (isTaskCollapsed(id)) void setCollapsed(id, false, true);
    },
  );
  const actions = useBoardActions(
    store,
    busy || settling || !!connectionError || writeBlocked,
    history,
    !!query,
    edits,
    warn,
    (task) => editTask(task),
    changeLevel,
    (id) => {
      if (isTaskCollapsed(id)) void setCollapsed(id, false, true);
    },
  );
  const scopedList = branch && visibleLists.find((list) => list.id === branch.listId);
  const scopedSection = scopedList?.calendar?.sections?.find((sec) => sec.id === branch?.sectionId);
  const focusList = !history && !searchOpen ? scopedList : undefined;
  const focusSection = focusList ? scopedSection : undefined;
  function chooseGroup(key: string) {
    taskSelection.clear();
    setListAdding(false);
    go(undefined, key);
    setRequestedGroup(key);
    scroll.current?.focus({ preventScroll: true });
  }
  function navigate(to?: Branch) {
    taskSelection.clear();
    setListAdding(false);
    setSearchOpen(false);
    setSearch('');
    go(to);
    scroll.current?.focus({ preventScroll: true });
  }
  function back() {
    navigate(focusList && focusSection ? { listId: focusList.id } : undefined);
  }

  function draftTarget(d: AddDraft) {
    if (!store || (d.scope && d.scope !== scope)) return;
    const id = apple ? d.calendarId : d.column;
    const list = id !== undefined && lists.get(id);
    if (!list || !inGroup(list, selection)) return;
    if (apple ? !calendarWritable(store, list.id) : !!d.calendarId) return;
    if (d.sectionId && !list.calendar?.sections?.some((section) => section.id === d.sectionId))
      return;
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
      return [
        saved ?? {
          ...target,
          imageKey: Array.from(crypto.getRandomValues(new Uint32Array(3))).join('-'),
        },
        ...others,
      ];
    });
    setListAdding(true);
  }
  const foldedGroups = query
    ? searchFold.query === query
      ? searchFold.groups
      : []
    : visibleLists.map((list) => listGroup(list).key).filter(groupFolds.has);
  const foldedLists = query
    ? searchFold.query === query
      ? searchFold.lists
      : []
    : visibleLists.map(listKey).filter(listFolds.has);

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
    } else if (type === 'groups') groupFolds.set(key, !groupFolds.has(key));
    else listFolds.set(key, !listFolds.has(key));
  }
  function toggleAdd(list: BoardList, origin: HTMLButtonElement, sectionId?: string) {
    const resume = draftList === list && !quickAdd?.parentId && quickAdd?.sectionId === sectionId;
    if (adding && resume) {
      setListAdding(false);
      origin.focus({ preventScroll: true });
      return;
    }
    addOrigin.current = origin;
    const key = listKey(list);
    const group = listGroup(list).key;
    groupFolds.set(group, false);
    listFolds.set(key, false);
    if (resume) setListAdding(true);
    else
      openAdd({
        scope,
        column: apple ? defaultColumnId : list.id,
        title: '',
        parentId: null,
        sectionId,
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
        revealedParents,
        collapsedGroups,
        collapsedLists,
        foldedSections: sectionFolds.keys,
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
    revealedParents,
    collapsedGroups,
    collapsedLists,
    sectionFolds.keys,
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
  // 路径跟随列表的实际归属。从总览直接进入时，当前筛选范围仍是「全部」。
  function ancestors(list?: BoardList): Crumb[] {
    const crumbs: Crumb[] = [{ label: boardRoot, jump: () => chooseGroup(allGroups) }];
    const key = list && !list.unavailable ? listGroup(list).key : selection;
    const group = groups.find((g) => g.key === key);
    if (group && group.key !== allGroups && !(group.key === ungrouped && groups.length === 2))
      crumbs.push({ label: group.label, jump: () => chooseGroup(group.key) });
    return crumbs;
  }
  const path = focusList ? ancestors(focusList) : [];
  if (focusList && focusSection) path.push({ label: focusList.title, jump: back });
  function groupActions(group: typeof selected) {
    if (!group?.anchor || !group.id || history || busy || settling || writeBlocked) return {};
    const { anchor: listId, id: groupId, title: expectedTitle, key } = group;
    function createList() {
      const requestId = catalogRequestId();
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
          groupFolds.set(key, false);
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
  const canManage = apple && store.syncEnabled && !!state.hierarchyEditable && !history;
  async function createSection(list: BoardList, requestId: string, title: string) {
    const result = await command<{ id: string }>(
      {
        op: 'editHierarchy',
        action: 'createSection',
        listId: list.id,
        requestId,
        title,
      },
      { at: 'list:' + listKey(list) },
    );
    if (result?.id) {
      setAddDrafts((current) =>
        current.filter((d) => !(d.calendarId === list.id && !d.parentId && !d.sectionId)),
      );
      setSearchOpen(false);
      setSearch('');
      listFolds.set(listKey(list), false);
      groupFolds.set(listGroup(list).key, false);
      addOrigin.current = null;
      openAdd({
        scope,
        column: defaultColumnId,
        calendarId: list.id,
        sectionId: result.id.toLowerCase(),
        title: '',
      });
    }
    return result;
  }
  const entries = visibleLists.flatMap((list) => {
    if (focusList && focusList.id !== list.id) return [];
    const nameMatch = !!query && matchesList(list, query);
    const matching =
      query && !nameMatch ? list.tasks.filter((task) => matchesTask(task, query)) : list.tasks;
    const hasRows = matching.some((task) => (taskGroup(task) === 'done') === history);
    const addingHere = adding && draftList === list;
    const keepEmpty = focusList === list || settlingList === listKey(list) || addingHere;
    const canFill =
      canManage &&
      list.calendar?.writable &&
      (!list.tasks.length || !!list.calendar.sections?.length);
    const showEmpty =
      !history && !list.unavailable && (nameMatch || ((!apple || canFill) && !query));
    if (!hasRows && !keepEmpty && !showEmpty) return [];
    return [{ list, matching, hasRows }];
  });
  const canDrag = !history && !locked && !connectionError && !busy && !settling;
  const dragLists = (sources: BoardList[], group?: string) =>
    dragTasks(
      bindDrag,
      store,
      canDrag && sources.some((list) => list.tasks.some(activeTask)),
      () => sources.map((list) => ({ list, tasks: list.tasks })),
      group,
    );
  const hasRows = entries.some((entry) => entry.hasRows);
  const editingTask = tasks.find((task) => task.id === draft?.task.id);
  const pictureConflict =
    pictures.dirty &&
    (!editingTask ||
      history ||
      !!store.pendingImages?.[editingTask.id] ||
      JSON.stringify(imageIds(store, editingTask)) !== JSON.stringify(pictures.original));
  const editingList =
    editingTask &&
    Array.from(lists.values()).find((list) => list.tasks.some((t) => t.id === editingTask.id));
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
    !revealedParents.includes(id) &&
    (store.collapsedTasks?.includes(id) ?? !!localCollapsedTasks[id]);
  async function setCollapsed(id: string, collapsed: boolean, passive = false) {
    if (locked || !store) return;
    if (revealedParents.includes(id)) {
      setRevealedParents((previous) => previous.filter((key) => key !== id));
      if ((store.collapsedTasks?.includes(id) ?? !!localCollapsedTasks[id]) === collapsed) return;
    }
    if (store.collapsedTasks === undefined) {
      setLocalCollapsedTasks((previous) => ({ ...previous, [id]: collapsed }));
      return;
    }
    await command({ op: 'collapse', target: 'task', id, collapsed }, { at: `task:${id}`, passive });
  }
  function toggleTaskFold(id: string) {
    if (quickAdd?.parentId === id && listAdding) setListAdding(false);
    void setCollapsed(id, !isTaskCollapsed(id));
  }
  const editTask = (task: Task) => {
    if (
      draft?.task.id === task.id &&
      (pictures.dirty || JSON.stringify(draft.fields) !== JSON.stringify(draft.task.fields))
    )
      return updateDraft({ ...draft, open: true });
    if (
      draft &&
      (pictures.dirty || JSON.stringify(draft.fields) !== JSON.stringify(draft.task.fields)) &&
      !confirm(tr('放弃之前未保存的任务修改？'))
    )
      return;
    pictures.clear();
    updateDraft({
      task: structuredClone(task),
      fields: structuredClone(task.fields),
      open: true,
    });
  };
  function addChild(list: BoardList, task: Task, origin: HTMLButtonElement | null) {
    addOrigin.current = origin;
    setSearchOpen(false);

    if (listAdding && quickAdd?.parentId === task.id) {
      setListAdding(false);
      origin?.focus({ preventScroll: true });
      return;
    }
    const col = apple ? (task.fields.column === 'waiting' ? 'todo' : task.fields.column) : list.id;
    if (isTaskCollapsed(task.id)) void setCollapsed(task.id, false, true);
    openAdd({
      scope,
      column: col,
      title: '',
      parentId: task.id,
      ...(apple ? { calendarId: list.id } : {}),
    });
  }
  async function changeLevel(task: Task, parent: Task | null, title?: string) {
    if (!store) return false;
    const label = title ?? task.fields.title;
    const destination = {
      ...location(store, task),
      parentId: parent?.id ?? null,
      column: parent?.fields.column ?? task.fields.column,
    };
    const native =
      label === task.fields.title && (parent || !store.bindings.allLists)
        ? parentCommand(store, task, parent)
        : null;
    const move = store.syncEnabled
      ? (native ?? relocation(store, task, destination, label))
      : {
          op: 'update',
          id: task.id,
          expectedTask: task,
          fields: {
            ...task.fields,
            title: label,
            parentId: destination.parentId,
            column: destination.column,
          },
        };
    const result = await command({ ...move, revision: store.revision }, { at: 'task:' + task.id });
    if (result && parent && isTaskCollapsed(parent.id)) await setCollapsed(parent.id, false, true);
    return !!result;
  }
  function renderChecklist(list: BoardList, matching: Task[], focusRoot?: Task) {
    if (!store) return null;
    const key = listKey(list);
    const listAdd = adding && draftList === list;
    const sectionEditable = !!(canManage && list.calendar?.writable && !list.unavailable);
    return (
      <Checklist
        list={list}
        focusRoot={focusRoot}
        sectionEditable={sectionEditable && !searchOpen}
        saveSection={(id, title) => createSection(list, id, title)}
        focusSection={focusSection?.id}
        sectionPath={focusSection ? path : undefined}
        enterSection={(sectionId) => {
          sectionFolds.set(JSON.stringify([key, sectionId]), false);
          navigate({ listId: list.id, sectionId });
        }}
        sectionFolded={(sectionId) => sectionFolds.has(JSON.stringify([key, sectionId]))}
        foldSection={(sectionId, closed) =>
          sectionFolds.set(JSON.stringify([key, sectionId]), closed)
        }
        retarget={(target) => {
          setAddDrafts((current) => current.map((d) => (d === quickAdd ? { ...d, ...target } : d)));
          if (target.parentId && isTaskCollapsed(target.parentId))
            void setCollapsed(target.parentId, false, true);
        }}
        toggleSectionAdd={(sectionId, origin) => toggleAdd(list, origin, sectionId)}
        taskSelection={taskSelection}
        tasks={matching}
        store={store}
        history={history}
        canDrag={canDrag}
        busy={busy || (settling && settlingList !== key)}
        inflight={store?.inflight?.taskId}
        command={(data) =>
          command(data, {
            at: data.id ? `task:${data.id}` : `add:${key}`,
          })
        }
        writeBlocked={writeBlocked}
        edit={editTask}
        title={quickAdd?.title ?? ''}
        adding={listAdd && (focusRoot ? quickAdd?.parentId === focusRoot.id : !draft?.open)}
        addTarget={{
          column: quickAdd?.column || defaultColumnId,
          sectionId: quickAdd?.sectionId,
          parentId: quickAdd?.parentId ?? null,
          calendarId: quickAdd?.calendarId,
          imageKey: quickAdd?.imageKey,
          sectionRequest: quickAdd?.sectionRequest,
        }}
        searching={!!query}
        isTaskCollapsed={isTaskCollapsed}
        onToggleTaskCollapse={toggleTaskFold}
        onStartSubtaskAdd={(task, origin) => addChild(list, task, origin)}
        onIndent={(task, parent, title) => changeLevel(task, parent, title)}
        onOutdent={(task, title) => changeLevel(task, null, title)}
        setTitle={(title) =>
          setAddDrafts((current) => current.map((d) => (d === quickAdd ? { ...d, title } : d)))
        }
        dismissEmpty={() => setListAdding(false)}
        finishAdding={(more = false) => {
          if (more) {
            setAddDrafts((current) =>
              current.map((d) => (d === quickAdd ? { ...d, title: '' } : d)),
            );
            return;
          }
          setListAdding(false);
          setAddDrafts((current) => current.filter((d) => d !== quickAdd));
          (addOrigin.current?.isConnected ? addOrigin.current : searchButtonRef.current)?.focus({
            preventScroll: true,
          });
        }}
        focusFallback={() => {
          const searchInput = (headerActions ?? element.current)?.querySelector<HTMLInputElement>(
            '.board-search',
          );
          const add = element.current?.querySelector<HTMLButtonElement>(
            `[data-board-list="${CSS.escape(list.id)}"] .board-list-add`,
          );
          (searchInput ?? (add?.disabled ? null : add) ?? searchButtonRef.current)?.focus({
            preventScroll: true,
          });
        }}
        setSettling={(active) =>
          setSettlingList((previous) => (active ? key : previous === key ? null : previous))
        }
      />
    );
  }
  function leaveTask() {
    if (!draft || busy) return;
    if (quickAdd?.parentId === draft.task.id) setListAdding(false);
    removalFocus.current =
      scroll.current?.querySelector<HTMLElement>(
        `[data-list-task="${CSS.escape(draft.task.id)}"] > .task-list-row > .task-list-title`,
      ) ?? scroll.current;
    updateDraft({ ...draft, open: false });
  }
  const taskRoot =
    editingTask && editingList && !history && !editingTask.fields.parentId
      ? editingTask
      : undefined;
  const addingInTask = !!taskRoot && adding && quickAdd?.parentId === taskRoot.id;
  const hasTaskChildren =
    !!taskRoot &&
    !!editingList?.tasks.some((t) => t.fields.parentId === taskRoot.id && taskGroup(t) !== 'done');
  const hideTaskChildren = hasTaskChildren && !addingInTask && isTaskCollapsed(taskRoot.id);
  const parent = editingTask?.fields.parentId
    ? editingList?.tasks.find((t) => t.id === editingTask.fields.parentId)
    : undefined;
  const section =
    editingList &&
    editingTask &&
    listSections(editingList, store, [editingTask]).sections.find((s) => s.tasks.length);
  const taskPath: Crumb[] = ancestors(editingList).map(({ label, jump }) => ({
    label,
    jump: () => {
      leaveTask();
      setSearchOpen(false);
      setSearch('');
      setHistory(false);
      jump();
    },
  }));
  if (editingList && !editingList.unavailable) {
    const listId = editingList.id;
    taskPath.push({
      label: editingList.title,
      jump: () => {
        leaveTask();
        navigate({ listId });
      },
    });
    if (section)
      taskPath.push({
        label: section.title,
        jump: () => {
          leaveTask();
          navigate({ listId, sectionId: section.id });
        },
      });
  }
  if (parent) taskPath.push({ label: parent.fields.title, jump: () => editTask(parent) });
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
  const roots = entries
    .filter(
      ({ list, hasRows }) =>
        !list.unavailable && (focusSection ? hasRows : hasRows || list.calendar?.sections?.length),
    )
    .map(({ list }) => list);
  const groupRoots = !focusList && selection === allGroups;
  const expandAll = roots.every((list) => {
    const group = listGroup(list);
    if (groupRoots && group.title) return groupFolds.has(group.key);
    return focusSection
      ? sectionFolds.has(JSON.stringify([listKey(list), focusSection.id]))
      : listFolds.has(listKey(list));
  });
  function foldAll() {
    if (!store) return;

    setListAdding(false);
    taskSelection.clear();
    if (groupRoots)
      groupFolds.set(roots.map((list) => listGroup(list).key).filter(Boolean), !expandAll);
    if (!focusSection) listFolds.set(roots.map(listKey), !expandAll);
    sectionFolds.set(
      roots.flatMap((list) =>
        (list.calendar?.sections ?? [])
          .filter((section) => !focusSection || section.id === focusSection.id)
          .map((section) => JSON.stringify([listKey(list), section.id])),
      ),
      !expandAll,
    );
    const parents = new Set<string>();
    for (const list of roots) {
      const rows = focusSection
        ? (listSections(list, store, list.tasks).sections.find((s) => s.id === focusSection.id)
            ?.tasks ?? [])
        : list.tasks;
      for (const row of rows) if (row.fields.parentId) parents.add(row.fields.parentId);
    }
    setRevealedParents((previous) => [
      ...previous.filter((id) => !parents.has(id)),
      ...(expandAll
        ? Array.from(parents).filter(
            (id) => store.collapsedTasks?.includes(id) ?? localCollapsedTasks[id],
          )
        : []),
    ]);
  }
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
      {!history && roots.length > 0 && (
        <button
          type="button"
          aria-label={tr(expandAll ? '全部展开' : '全部折叠')}
          title={tr(expandAll ? '全部展开' : '全部折叠')}
          disabled={busy || settling}
          onClick={foldAll}
        >
          <Icon name={expandAll ? 'task-expand-all' : 'task-collapse-all'} />
        </button>
      )}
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
      data-board-overview={
        (apple && selection === allGroups && !focusList && !history) || undefined
      }
      data-completed-view={history || undefined}
      data-intrinsic-width="content"
      data-native-task-drop=""
      {...dragTree}
      {...actions.bindings}
      onKeyDown={(event) => {
        if (
          event.key === 'Escape' &&
          !event.defaultPrevented &&
          !draft?.open &&
          !searchOpen &&
          (focusList || selection !== allGroups) &&
          !taskSelection.ids
        ) {
          event.stopPropagation();
          if (focusList) back();
          else chooseGroup(allGroups);
        }
      }}
    >
      {actions.menu}
      {warning && <TaskFeedback notice={warning} onDismiss={() => setWarning(null)} />}
      {!embedded && (
        <header className="board-header">
          <h1>{tr(history ? '已完成' : '待办事项')}</h1>
        </header>
      )}
      {showEditor && draft.open && (
        <TaskDetails
          key={draft.task.id}
          trail={<Trail items={taskPath} />}
          addChild={
            editingTask &&
            editingList &&
            !history &&
            !editingTask.fields.parentId &&
            !editingTask.fields.completed &&
            !editingList.unavailable
              ? (origin) => addChild(editingList, editingTask, origin)
              : undefined
          }
          addingChild={addingInTask}
          childToggle={
            hasTaskChildren && (
              <TaskFold
                title={taskRoot.fields.title}
                collapsed={hideTaskChildren}
                disabled={busy || settling || writeBlocked}
                toggle={() => toggleTaskFold(taskRoot.id)}
              />
            )
          }
          branch={
            taskRoot &&
            editingList &&
            (addingInTask || hasTaskChildren) && (
              <div
                className="task-list task-focused-children"
                hidden={hideTaskChildren}
                data-children={hasTaskChildren || undefined}
              >
                {renderChecklist(editingList, editingList.tasks, taskRoot)}
              </div>
            )
          }
          pictures={
            editingTask &&
            (!history || pictures.dirty) && (
              <TaskPictures
                key={editingTask.id}
                task={editingTask}
                store={store}
                request={request}
                changes={pictures}
                conflict={pictureConflict}
                readonly={
                  taskReadOnly(editingTask, store) ||
                  !!editingTask.remote?.recurring ||
                  editingTask.fields.completed
                }
                disabled={
                  busy ||
                  pictures.files.loading ||
                  writeBlocked ||
                  !!store.pendingImages?.[editingTask.id] ||
                  inflight?.taskId === editingTask.id
                }
              />
            )
          }
          draft={draft}
          current={editingTask}
          calendarReadOnly={!!editingTask && taskReadOnly(editingTask, store)}
          columns={apple ? [] : columns}
          busy={busy || pictures.files.loading}
          writeLocked={writeBlocked || pictureConflict || inflight?.taskId === draft.task.id}
          notice={detailNotice || notice}
          noticeAction={noticeAction}
          noticeRequired={noticeRequired}
          dismissNotice={dismissNotice}
          change={(fields) => updateDraft({ ...draft, fields })}
          remove={history ? undefined : () => void removeTask(draft.task)}
          removeBoth={
            !history && state.checkedDelete && editingTask?.remote
              ? () => void removeTask(draft.task, true)
              : undefined
          }
          close={leaveTask}
          reload={() => {
            const task = state.store.tasks.find((t) => t.id === draft.task.id);
            if (task && confirm(tr('丢弃未保存修改并载入最新任务？'))) {
              pictures.clear();
              updateDraft({
                task: structuredClone(task),
                fields: structuredClone(task.fields),
                open: true,
              });
            }
          }}
          save={() => {
            void pictures
              .submit((patch) =>
                command(
                  {
                    op: 'update',
                    id: draft.task.id,
                    expectedTask: draft.task,
                    ...patch,
                    fields: { ...draft.fields, title: draft.fields.title.trim() },
                  },
                  { at: `detail:${draft.task.id}` },
                ),
              )
              .then((result) => {
                if (result) updateDraft(null);
              });
          }}
        />
      )}
      <main className="board-main" data-feedback-host hidden={!!(draft?.open && showEditor)}>
        {!headerActions && (
          <div className="task-list-toolbar">
            <div className="board-tools">{tools}</div>
          </div>
        )}
        {!focusList && apple && selection !== allGroups && selected && (
          <GroupPath
            key={selection}
            label={selected.label}
            title={selected.title}
            groupKey={selection}
            back={() => chooseGroup(allGroups)}
            drag={dragLists(visibleLists, selected.title)}
            {...groupActions(selected)}
          />
        )}
        {embedded && history && selection === allGroups && (
          <div className="board-history-title">{tr('已完成')}</div>
        )}
        {notice && !(draft?.open && showEditor) && (
          <TaskFeedback notice={notice} required={noticeRequired} onDismiss={dismissNotice}>
            {noticeAction}
          </TaskFeedback>
        )}
        <div
          className="task-list"
          tabIndex={-1}
          ref={scroll}
          onClick={(event) => {
            if (
              event.target !== event.currentTarget ||
              query ||
              history ||
              adding ||
              busy ||
              settling ||
              writeBlocked ||
              searchOpen
            )
              return;
            // Blank space only creates when the destination is unambiguous.
            const target = focusList ?? (entries.length === 1 ? entries[0].list : undefined);
            if (!target) return;
            const region = event.currentTarget.querySelector<HTMLElement>(
              `[data-board-list="${CSS.escape(target.id)}"]`,
            );
            region
              ?.querySelector<HTMLButtonElement>(
                focusSection ? '.board-section-add' : '.board-list-add',
              )
              ?.click();
          }}
          onDragEnd={taskSelection.clear}
          onKeyDown={(event) => {
            if (event.key === 'Escape' && taskSelection.ids) {
              taskSelection.clear();
              event.stopPropagation();
            } else if (event.key === 'Escape' && focusList) {
              event.stopPropagation();
              back();
            } else groupKeys(event);
          }}
          onScroll={(event) => {
            if (view) view.listScrollTop = event.currentTarget.scrollTop;
          }}
        >
          <span ref={firstRow} className="task-scroll-edge" aria-hidden="true" />
          <ListGroups
            entries={entries}
            drag={(key, heading) =>
              dragLists(
                visibleLists.filter((list) => listGroup(list).key === key),
                heading,
              )
            }
            selection={focusList ? listGroup(focusList).key : selection}
            showDirectory={apple && !focusList && selection === allGroups && !history && !query}
            focusGroup={chooseGroup}
            choices={groups}
            groupActions={groupActions}
            collapsed={foldedGroups}
            toggle={(key) => {
              if (adding && draftList && listGroup(draftList).key === key) setListAdding(false);
              toggleFold('groups', key);
            }}
            render={({ list, matching }) => {
              const key = listKey(list);
              // A focused section bypasses its hidden ancestor. The visible root still folds.
              const expanded = !!focusSection || list.unavailable || !foldedLists.includes(key);
              const enterList =
                history || busy || settling || focusList === list
                  ? undefined
                  : () => {
                      listFolds.set(key, false);
                      navigate({ listId: list.id });
                    };
              const hasChildren =
                !!list.calendar?.sections?.some(
                  (s) =>
                    !history ||
                    matching.some((t) => t.remote && store.appleSections?.[t.remote.id] === s.id),
                ) || matching.some((t) => (taskGroup(t) === 'done') === history);
              const listAdd = adding && draftList === list;
              const rootAdd = listAdd && !quickAdd?.parentId && !quickAdd?.sectionId;

              const showListActions =
                !history &&
                (!searchOpen || (apple && !!query && matchesList(list, query))) &&
                (!apple || calendarWritable(store, list.id));
              const addLabel = tr('添加待办：{{title}}', { title: list.title });
              return (
                <section
                  className={list.unavailable ? undefined : 'board-list'}
                  key={key}
                  data-board-list={list.id}
                  aria-label={list.unavailable ? undefined : list.title}
                >
                  {!list.unavailable && !focusSection && (
                    <div className="board-list-heading">
                      <button
                        type="button"
                        className="board-list-toggle"
                        data-empty={!hasChildren || undefined}
                        disabled={!hasChildren}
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
                        <Icon name="task-list" />
                      </button>
                      <Trail items={focusList ? path : undefined} current={list.title}>
                        <EditableTitle
                          branch
                          title={list.title}
                          focus={enterList}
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
                              aria-current={focusList ? 'page' : undefined}
                              {...bindings}
                              title={
                                focusList
                                  ? [list.title, bindings.title].filter(Boolean).join('\n')
                                  : bindings.title
                              }
                              {...dragLists([list])}
                              aria-disabled={!enterList && !start}
                            >
                              {list.title}
                            </button>
                          )}
                        </EditableTitle>
                      </Trail>
                      {showListActions && (
                        <button
                          type="button"
                          className="task-list-action board-list-add"
                          aria-label={addLabel}
                          title={tr('新建待办')}
                          aria-expanded={rootAdd}
                          disabled={busy || settling || writeBlocked}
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
                    data-focused={focusList ? (focusSection ? 'section' : 'list') : undefined}
                    className={list.unavailable ? undefined : 'board-list-content'}
                    hidden={!expanded}
                  >
                    {renderChecklist(list, matching)}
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
        {headerActions && !(draft?.open && showEditor) && createPortal(tools, headerActions)}
      </main>
    </div>
  );
}
