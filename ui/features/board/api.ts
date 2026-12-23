import { tr } from '../../shared/i18n.js';
/* [INPUT]: Authenticated local task API. [OUTPUT]: Task/group/display DTOs with optional native list metadata, completed parent visibility and a refreshable state hook with optional surface-owned passive reads.
 * [POS]: Shared board/settings task client with guarded writes during read failures. [PROTOCOL]: Keep board/AGENTS.md in sync. */
import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import {
  appleSaved,
  catalogEditObserved,
  taskCommandFailure,
  taskReadNotice,
  type TaskNotice,
} from './feedback';
export type TaskRequest = <T = TaskState>(path: string, body?: unknown) => Promise<T>;
const localRequest: TaskRequest = async (path, body) => {
  const { request } = await import('../../settings/api');
  return request(path, body);
};
export type Due = {
  year: number;
  month: number;
  day: number;
  hour: number | null;
  minute: number | null;
  timeZone: string | null;
};
export type Fields = {
  title: string;
  notes: string;
  due: Due | null;
  priority: number;
  column: string;
  completed: boolean;
  parentId?: string | null;
  calendarId?: string | null;
};
export type Remote = {
  id: string;
  fields: Fields;
  marker?: string | null;
  recurring: boolean;
  calendarId?: string | null;
  readOnly?: boolean;
};
export type Task = {
  id: string;
  fields: Fields;
  archived: boolean;
  deleteRequested: boolean;
  remote: Remote | null;
  remoteMissing: boolean;
  conflict: { fields: string[]; remote: Remote } | null;
};
export type Bindings = {
  calendarId: string;
  allLists?: boolean;
  todo?: string;
  doing?: string;
  waiting?: string;
};
export type Calendar = {
  id: string;
  title: string;
  source?: string;
  sourceTitle: string;
  writable: boolean;
  group?: string | null;
  groupId?: string | null;
  sections?: BoardColumn[];
};
export type BoardColumn = { id: string; title: string };
export type BoardViewMode = 'merged' | 'expanded';
export type TaskDisplayMode = 'board' | 'list';
export type TaskState = {
  store: {
    revision: number;
    nativeLists?: Record<string, import('./native-tasks').NativeList>;
    inlineImagesEnabled?: boolean;
    pendingImages?: Record<string, { file: string; count: number; index: number; review: boolean }>;
    boardEnabled: boolean;
    viewMode?: BoardViewMode;
    displayMode?: TaskDisplayMode;
    syncEnabled: boolean;
    pruneEmptySections?: boolean;
    pruneEmptyLists?: boolean;
    pruneCompletedLists?: boolean;
    bindings: Bindings;
    appleLists?: Calendar[];
    appleCatalogAccounts?: {
      name?: string;
      listIds: string[];
      groups: { id: string; name: string }[];
    }[];
    appleSections?: Record<string, string>;
    pendingSections?: Record<string, { listId: string; sectionId: string; review: boolean }>;
    appleSectionsFresh?: boolean;
    columns?: BoardColumn[];
    collapsedColumns?: string[];
    collapsedTasks?: string[];
    completedChildren?: Record<string, string[]>;
    tasks: Task[];
    inflight: { taskId: string; action: string } | null;
  };
  status: string;
  checkedDelete?: boolean;
  hierarchyEditable?: boolean;
  groupEditable?: boolean;
  groupManagement?: boolean;
  error?: string | null;
};
export function taskCalendarId(task: Task) {
  return task.remote ? task.remote.calendarId : task.fields.calendarId;
}
export function scopedTasks(store: TaskState['store']) {
  const { allLists, calendarId } = store.bindings;
  // An older file or an incoming Apple snapshot can contain an open child under a
  // completed parent. Keep the link and never project that child as a new root.
  const completed = new Set(
    store.tasks.filter((t) => t.fields.completed && !t.archived).map((t) => t.id),
  );
  return store.tasks.filter((task) => {
    if (
      task.fields.parentId &&
      completed.has(task.fields.parentId) &&
      !task.fields.completed &&
      !task.conflict &&
      !task.remoteMissing
    )
      return false;
    if (allLists) return true;
    const id = taskCalendarId(task);
    return !id || id === calendarId;
  });
}
export function calendarWritable(store: TaskState['store'], id: string) {
  const list = store.appleLists?.find((list) => list.id === id);
  return list
    ? list.writable
    : !!id && id === store.bindings.calendarId && !store.appleLists?.length;
}
export function taskReadOnly(task: Task, store: TaskState['store']) {
  const id = taskCalendarId(task) || (task.remote ? store.bindings.calendarId : undefined);
  return (
    !!task.remote?.readOnly || !!store.appleLists?.some((list) => list.id === id && !list.writable)
  );
}
export const columns: BoardColumn[] = [
  {
    id: 'todo',
    get title() {
      return tr('待办');
    },
  },
  {
    id: 'doing',
    get title() {
      return tr('进行中');
    },
  },
  {
    id: 'done',
    get title() {
      return tr('完成');
    },
  },
];
export function taskGroup(task: Task) {
  return task.archived || task.fields.completed
    ? 'done'
    : task.fields.column === 'waiting'
      ? 'todo'
      : task.fields.column;
}
export const emptyFields = (): Fields => ({
  title: '',
  notes: '',
  due: null,
  priority: 0,
  column: 'todo',
  completed: false,
  parentId: null,
});
type FeedbackTarget = Pick<TaskNotice, 'at'> & {
  passive?: boolean;
};
type CommandNotice = TaskNotice & {
  checkCatalog?: { data: Record<string, unknown>; resultId: unknown };
};

export function useTasks(
  poll = false,
  request: TaskRequest = localRequest,
  suppliedState?: TaskState | null,
  initialReview?: TaskNotice,
  active = true,
  source?: { disconnected: boolean; lastReadAt?: number },
) {
  const managed = suppliedState !== undefined;
  const [state, setState] = useState<TaskState | null>(null);
  const [commandNotice, setCommandNotice] = useState<CommandNotice | null>(initialReview ?? null);
  const [readFailed, setReadFailed] = useState(false);
  const [showStale, setShowStale] = useState(false);
  const confirmedAt = useRef(0);
  const interrupted = readFailed || !!source?.disconnected;
  // 行内编辑器保留打开时的提交回调，失焦时也必须按此刻的连接状态判断。
  const interruptedNow = useRef(interrupted);
  useLayoutEffect(() => {
    interruptedNow.current = interrupted;
  }, [interrupted]);
  useEffect(() => {
    if (!active || !interrupted) {
      setShowStale(false);
      return;
    }
    // 与功能容器的短暂断线提示保持一致。用户要写入时立即提示。
    const timer = setTimeout(() => setShowStale(true), 2500);
    return () => clearTimeout(timer);
  }, [active, interrupted]);
  const [busy, setBusy] = useState(false);
  const writing = useRef(false);
  const generation = useRef(0);
  const feedbackOccurrence = useRef(initialReview?.occurrence ?? 0);
  const latest = useRef<TaskState | null>(null);
  const awaitingReview = useRef(!!initialReview?.review);
  const accept = useCallback((next: TaskState) => {
    if (writing.current && latest.current && next.store.revision < latest.current.store.revision)
      return false;
    if (!next.error) confirmedAt.current = Date.now();
    latest.current = next;
    setState(next);
    setReadFailed(false);
    return !next.error;
  }, []);
  // 功能容器负责可见性和首次读取。命令结束仍立即回读，下一次写入使用新修订。
  useLayoutEffect(() => {
    if (suppliedState) accept(suppliedState);
  }, [accept, suppliedState]);
  const readState = useCallback(async () => {
    const epoch = ++generation.current;
    try {
      const next = await request<TaskState>('tasks/state');
      if (epoch !== generation.current) return false;
      return accept(next);
    } catch {
      if (epoch === generation.current) setReadFailed(true);
      return false;
    }
  }, [accept, request]);
  const reload = useCallback(async () => {
    if (!writing.current) await readState();
  }, [readState]);
  useEffect(() => {
    if (managed || !active)
      return () => {
        generation.current++;
      };
    void reload();
    window.addEventListener('focus', reload);
    const interval = poll
      ? setInterval(() => {
          if (!document.hidden) void reload();
        }, 2000)
      : undefined;
    return () => {
      generation.current++;
      window.removeEventListener('focus', reload);
      clearInterval(interval);
    };
  }, [managed, active, poll, reload]);

  const recoveredDelete =
    commandNotice?.checkDelete && !!state && state.store.inflight?.action !== 'deleteBoth';
  const pendingCatalog = commandNotice?.checkCatalog;
  const recoveredCatalog =
    pendingCatalog &&
    catalogEditObserved(state?.store, pendingCatalog.data, pendingCatalog.resultId);
  const resolved = recoveredDelete || recoveredCatalog;
  useEffect(() => {
    if (resolved) setCommandNotice((notice) => (notice === commandNotice ? null : notice));
  }, [commandNotice, resolved]);
  const notice = resolved ? null : commandNotice;

  async function review() {
    if (writing.current || !awaitingReview.current) return false;
    writing.current = true;
    setBusy(true);
    try {
      if (await readState()) {
        awaitingReview.current = false;
        setCommandNotice(null);
        return true;
      }
      return false;
    } finally {
      writing.current = false;
      setBusy(false);
    }
  }

  async function command<T = TaskState>(
    data: Record<string, unknown>,
    target: FeedbackTarget = {},
  ): Promise<T | null> {
    const readOnly = ['authorize', 'calendars', 'refreshHierarchy'].includes(String(data.op));
    if (writing.current || (awaitingReview.current && !readOnly)) return null;
    if (!readOnly && (interruptedNow.current || latest.current?.error)) {
      if (!target.passive) setShowStale(true);
      return null;
    }
    const before = latest.current;
    writing.current = true;
    generation.current++;
    setBusy(true);
    if (!awaitingReview.current && !target.passive) setCommandNotice(null);
    try {
      const result = await request<T & { presentationError?: string; id?: string }>(
        'tasks/command',
        {
          revision: before?.store.revision,
          ...data,
        },
      );
      const snapshot = result as Partial<TaskState>;
      if (snapshot.store) accept(result as unknown as TaskState);
      const refreshed = await readState();
      if (!awaitingReview.current && !target.passive) {
        if (data.op === 'editHierarchy' && (result.presentationError || !refreshed)) {
          setCommandNotice({
            at: target.at,
            occurrence: ++feedbackOccurrence.current,
            text: appleSaved,
            failed: true,
            checkCatalog: { data, resultId: result.id },
          });
        }
      }
      return result;
    } catch (error) {
      await readState();
      if (!awaitingReview.current && !target.passive) {
        const failure = taskCommandFailure(data, error, latest.current);
        awaitingReview.current = !!failure.review;
        setCommandNotice({
          ...failure,
          at: target.at,
          occurrence: ++feedbackOccurrence.current,
        });
      }
      return null;
    } finally {
      writing.current = false;
      setBusy(false);
    }
  }
  const readError = taskReadNotice(
    state,
    interrupted,
    showStale ? Math.max(confirmedAt.current, source?.lastReadAt ?? 0) : undefined,
  );
  return {
    state,
    readError,
    notice,
    error: tr(notice?.failed ? notice.text : readError),
    busy,
    command,
    reload,
    review,
  };
}
export function dueText(due: Due | null) {
  if (!due) return '';
  const day = `${due.year}-${String(due.month).padStart(2, '0')}-${String(due.day).padStart(2, '0')}`;
  return due.hour == null
    ? day
    : `${day} ${String(due.hour).padStart(2, '0')}:${String(due.minute ?? 0).padStart(2, '0')}`;
}

/** Translate untouched default titles; custom group names are user content. */
export function columnTitle(column: { id: string; title: string }): string {
  const defaults: Record<string, string> = { todo: '待办', doing: '进行中', done: '完成' };
  return defaults[column.id] === column.title ? tr(column.title) : column.title;
}
