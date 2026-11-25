import { titles } from '../../shared/features';
import { useLocale } from '../../shared/use-locale';
import { tr } from '../../shared/i18n.js';
/* [INPUT]: Task API, optional surface-supplied state, header slot and polling policy.
 * [OUTPUT]: Unified 3-level outline checklist with inline search/add disclosure, retained drafts and existing task identities.
 * [POS]: Task-only application entry; no Codex/model dependencies.
 * [PROTOCOL]: Keep board/AGENTS.md in sync. */
import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { Icon } from '../../shared/icons/react';
import { createPortal } from 'react-dom';
import {
  columns as defaults,
  columnTitle,
  useTasks,
  type Task,
  type TaskRequest,
  type TaskState,
} from './api';
import { TaskDetails, type TaskDraft } from './details';
import { Checklist } from './checklist';
import { TaskSearch } from './search';

import { useInputModality } from '../../shared/use-input-modality';

export type BoardView = {
  editor?: TaskDraft | null;
  search: string;
  searchOpen?: boolean;
  listAdding?: boolean;
  stage: string;
  tab: string;
  gridLeft?: number;
  quickAdd?: { column: string; title: string; parentId?: string | null } | null;
  completed?: boolean;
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
}: {
  poll?: boolean;
  suppliedState?: TaskState | null;
  connectionError?: string;
  headerActions?: HTMLElement;
  request: TaskRequest;
  embedded?: boolean;
  locked?: boolean;
  view?: BoardView;
}) {
  useLocale();
  const {
    state,
    error: taskError,
    busy: taskBusy,
    command,
  } = useTasks(poll, request, suppliedState);
  const error = taskError || connectionError || '';
  const busy = taskBusy || locked;
  const element = useRef<HTMLDivElement>(null);
  const [history, setHistory] = useState(view?.completed ?? false);
  const [settling, setSettling] = useState(false);
  const historyButton = useRef<HTMLButtonElement>(null);
  const searchButtonRef = useRef<HTMLButtonElement>(null);
  const returnSearchFocus = useRef(false);
  const addButton = useRef<HTMLButtonElement>(null);
  const addOrigin = useRef<HTMLButtonElement | null>(null);
  const [localCollapsedCols, setLocalCollapsedCols] = useState<Record<string, boolean>>({});
  const [localCollapsedTasks, setLocalCollapsedTasks] = useState<Record<string, boolean>>({});
  useInputModality();
  const viewKey = `list:${history ? 'history' : 'active'}`;
  const previousViewKey = useRef(viewKey);
  useLayoutEffect(() => {
    const node = element.current?.querySelector<HTMLElement>('.board-main > .task-list');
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
  const [quickAdd, setQuickAdd] = useState(view?.quickAdd ?? null);
  const [listAdding, setListAdding] = useState(
    !view?.searchOpen && (view?.listAdding ?? !!view?.quickAdd?.title),
  );
  const [draft, setDraft] = useState<TaskDraft | null>(
    view?.editor?.task?.id && view.editor.fields ? view.editor : null,
  );
  function updateDraft(next: TaskDraft | null) {
    if (view) view.editor = next;
    setDraft(next);
  }
  const columns = (state?.store.columns ?? defaults).map((column) => ({
    ...column,
    title: columnTitle(column),
  }));
  const defaultColumnId = columns.find((column) => column.id !== 'done')?.id || 'todo';
  useEffect(() => {
    if (view)
      Object.assign(view, {
        search,
        searchOpen,
        listAdding,
        stage: view.stage || defaultColumnId,
        tab,
        quickAdd,
        editor: draft,
        completed: history,
      });
  }, [view, search, searchOpen, listAdding, defaultColumnId, tab, quickAdd, draft, history]);
  useEffect(() => {
    const resize = (e: Event) => {
      void request('tasks/command', { op: 'windowSize', size: (e as CustomEvent).detail }).catch(
        () => {},
      );
    };
    window.addEventListener('board-size', resize);
    return () => window.removeEventListener('board-size', resize);
  }, [request]);
  if (!state)
    return (
      <main className="loading">
        <h1>{titles.board}</h1>
        <p role="status">{error || tr('正在读取本地任务…')}</p>
      </main>
    );
  if (!state.store.boardEnabled)
    return <div className="loading">{tr('任务清单已停用，请在设置页开启。')}</div>;
  const tasks = state.store.tasks;
  const visible = tasks.filter(
    (t) =>
      !searchOpen ||
      `${t.fields.title}\n${t.fields.notes}`.toLowerCase().includes(search.toLowerCase()),
  );
  const isColumnCollapsed = (id: string) =>
    id in localCollapsedCols
      ? localCollapsedCols[id]
      : (state.store.collapsedColumns ?? []).includes(id);
  const isTaskCollapsed = (id: string) =>
    id in localCollapsedTasks
      ? localCollapsedTasks[id]
      : (state.store.collapsedTasks ?? []).includes(id);
  async function setColumnCollapsed(id: string, collapsed: boolean) {
    setLocalCollapsedCols((prev) => ({ ...prev, [id]: collapsed }));
    const result = (await command({
      op: 'collapse',
      target: 'column',
      id,
      collapsed,
    })) as TaskState | null;
    if (result && Array.isArray(result.store?.collapsedColumns)) {
      setLocalCollapsedCols((prev) => {
        const next = { ...prev };
        delete next[id];
        return next;
      });
    }
  }
  async function setTaskCollapsed(id: string, collapsed: boolean) {
    setLocalCollapsedTasks((prev) => ({ ...prev, [id]: collapsed }));
    const result = (await command({
      op: 'collapse',
      target: 'task',
      id,
      collapsed,
    })) as TaskState | null;
    if (result && Array.isArray(result.store?.collapsedTasks)) {
      setLocalCollapsedTasks((prev) => {
        const next = { ...prev };
        delete next[id];
        return next;
      });
    }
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
      }}
    />
  ) : (
    <>
      {!history && (
        <button
          ref={addButton}
          type="button"
          aria-label={tr('添加待办')}
          title={tr('添加待办')}
          aria-expanded={listAdding}
          disabled={busy || settling}
          onMouseDown={(event) => {
            // Keep an empty input's blur dismissal from reopening it on this same click.
            if (listAdding) event.preventDefault();
          }}
          onClick={() => {
            addOrigin.current = addButton.current;
            setListAdding(!listAdding);
            if (listAdding) addButton.current?.focus({ preventScroll: true });
            else
              setQuickAdd(
                (current) => current ?? { column: defaultColumnId, title: '', parentId: null },
              );
          }}
        >
          <Icon name="plus" />
        </button>
      )}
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
      {draft && (
        <TaskDetails
          draft={draft}
          current={state.store.tasks.find((t) => t.id === draft.task.id)}
          columns={columns}
          busy={busy || state.store.inflight?.taskId === draft.task.id}
          error={error}
          syncEnabled={state.store.syncEnabled}
          change={(fields) => updateDraft({ ...draft, fields })}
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
            void command({
              op: 'update',
              id: draft.task.id,
              expectedTask: draft.task,
              fields: { ...draft.fields, title: draft.fields.title.trim() },
            }).then((result) => {
              if (result) updateDraft(null);
            });
          }}
        />
      )}
      <main className="board-main">
        {!headerActions && (
          <div className="task-list-toolbar">
            <div className="board-tools">{tools}</div>
          </div>
        )}
        {error && (
          <p role="alert" className="error">
            {error}
          </p>
        )}
        {state.store.inflight?.action === 'create' && (
          <div className="recovery">
            <strong>{tr('创建结果待确认')}</strong>
            <p>{tr('请先在 Apple 提醒事项中检查。同步会尝试找到此前创建的任务，不会盲目重建。')}</p>
            <button
              disabled={busy}
              onClick={() => {
                if (
                  confirm(tr('确认已核对 Apple 提醒事项？此次操作将保留并归档本地记录，停止重试。'))
                )
                  void command({ op: 'uncertain', confirmChecked: true });
              }}
            >
              {tr('已核对，归档并停止重试')}
            </button>
          </div>
        )}
        <Checklist
          tasks={visible}
          allTasks={tasks}
          columns={columns}
          history={history}
          busy={busy}
          inflight={state.store.inflight?.taskId}
          command={command}
          edit={editTask}
          title={quickAdd?.title ?? ''}
          adding={listAdding}
          addTarget={{
            column: quickAdd?.column || defaultColumnId,
            parentId: quickAdd?.parentId ?? null,
          }}
          searching={searchOpen && !!search.trim()}
          isColumnCollapsed={isColumnCollapsed}
          isTaskCollapsed={isTaskCollapsed}
          onToggleColumnCollapse={(id) => void setColumnCollapsed(id, !isColumnCollapsed(id))}
          onToggleTaskCollapse={(id) => void setTaskCollapsed(id, !isTaskCollapsed(id))}
          onStartCategoryAdd={(columnId, origin) => {
            addOrigin.current = origin;
            setSearchOpen(false);
            if (listAdding && !quickAdd?.parentId && quickAdd?.column === columnId) {
              setListAdding(false);
              origin?.focus({ preventScroll: true });
              return;
            }
            if (isColumnCollapsed(columnId)) void setColumnCollapsed(columnId, false);
            setQuickAdd((cur) => ({
              column: columnId,
              title: cur && !cur.parentId && cur.column === columnId ? cur.title : '',
              parentId: null,
            }));
            setListAdding(true);
          }}
          onStartSubtaskAdd={(task, origin) => {
            addOrigin.current = origin;
            setSearchOpen(false);
            if (listAdding && quickAdd?.parentId === task.id) {
              setListAdding(false);
              origin?.focus({ preventScroll: true });
              return;
            }
            const col = task.fields.column === 'waiting' ? 'todo' : task.fields.column;
            if (isColumnCollapsed(col)) {
              setLocalCollapsedCols((prev) => ({ ...prev, [col]: false }));
            }
            if (isTaskCollapsed(task.id)) void setTaskCollapsed(task.id, false);
            setQuickAdd((cur) => ({
              column: col,
              title: cur?.parentId === task.id ? cur.title : '',
              parentId: task.id,
            }));
            setListAdding(true);
          }}
          onIndent={async (task, parent) => {
            const wasCollapsed = isTaskCollapsed(parent.id);
            if (wasCollapsed) setLocalCollapsedTasks((prev) => ({ ...prev, [parent.id]: false }));
            const result = await command({
              op: 'update',
              id: task.id,
              expectedTask: task,
              fields: {
                ...task.fields,
                column: parent.fields.column,
                parentId: parent.id,
              },
            });
            if (result && (state.store.collapsedTasks ?? []).includes(parent.id)) {
              void setTaskCollapsed(parent.id, false);
            }
            return !!result;
          }}
          onOutdent={async (task) => {
            const result = await command({
              op: 'update',
              id: task.id,
              expectedTask: task,
              fields: {
                ...task.fields,
                parentId: null,
              },
            });
            return !!result;
          }}
          setTitle={(title) =>
            setQuickAdd((current) => ({
              column: current?.column || defaultColumnId,
              title,
              parentId: current?.parentId ?? null,
            }))
          }
          dismissEmpty={() => setListAdding(false)}
          finishAdding={() => {
            setListAdding(false);
            setQuickAdd(null);
            (addOrigin.current?.isConnected ? addOrigin.current : addButton.current)?.focus({
              preventScroll: true,
            });
          }}
          focusFallback={() => {
            const searchInput = (headerActions ?? element.current)?.querySelector<HTMLInputElement>(
              '.board-search',
            );
            (searchInput ?? addButton.current ?? historyButton.current)?.focus({
              preventScroll: true,
            });
          }}
          setSettling={setSettling}
        />
        {headerActions && createPortal(tools, headerActions)}
      </main>
    </div>
  );
}
