import { tr } from '../../shared/i18n.js';
/* [INPUT]: Authenticated local task API. [OUTPUT]: Task/group/display DTOs and a refreshable state hook with optional surface-owned passive reads.
 * [POS]: Shared board/settings task client. [PROTOCOL]: Keep board/AGENTS.md in sync. */
import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import {
  applePending,
  appleSaved,
  catalogEditObserved,
  createPending,
  deletePending,
  updatePending,
  sameReminderFields,
  shouldCheckApple,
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
    boardEnabled: boolean;
    viewMode?: BoardViewMode;
    displayMode?: TaskDisplayMode;
    syncEnabled: boolean;
    pruneEmptySections?: boolean;
    pruneEmptyLists?: boolean;
    bindings: Bindings;
    appleLists?: Calendar[];
    appleCatalogAccounts?: {
      name?: string;
      listIds: string[];
      groups: { id: string; name: string }[];
    }[];
    appleSections?: Record<string, string>;
    appleSectionsFresh?: boolean;
    columns?: BoardColumn[];
    collapsedColumns?: string[];
    collapsedTasks?: string[];
    tasks: Task[];
    inflight: { taskId: string; action: string } | null;
  };
  status: string;
  checkedDelete?: boolean;
  hierarchyEditable?: boolean;
  groupEditable?: boolean;
  error?: string | null;
};
export function taskCalendarId(task: Task) {
  return task.remote ? task.remote.calendarId : task.fields.calendarId;
}
export function scopedTasks(store: TaskState['store']) {
  const { allLists, calendarId } = store.bindings;
  if (allLists) return store.tasks;
  return store.tasks.filter((task) => {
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
type FeedbackTarget = Pick<TaskNotice, 'at' | 'fallback'> & {
  success?: string;
  passive?: boolean;
  loading?: string;
};
type CommandNotice = TaskNotice & {
  transient?: boolean;
  checkApple?: { id: string; fields: Fields };
  checkCatalog?: { data: Record<string, unknown>; resultId: unknown };
};

export function useTasks(
  poll = false,
  request: TaskRequest = localRequest,
  suppliedState?: TaskState | null,
  initialReview?: TaskNotice,
) {
  const managed = suppliedState !== undefined;
  const [state, setState] = useState<TaskState | null>(null);
  const [commandNotice, setCommandNotice] = useState<CommandNotice | null>(initialReview ?? null);
  const [readFailed, setReadFailed] = useState(false);
  const [busy, setBusy] = useState(false);
  const [pending, setPending] = useState<TaskNotice | null>(null);
  const writing = useRef(false);
  const generation = useRef(0);
  const latest = useRef<TaskState | null>(null);
  const awaitingReview = useRef(!!initialReview?.review);
  const accept = useCallback((next: TaskState) => {
    if (writing.current && latest.current && next.store.revision < latest.current.store.revision)
      return false;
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
    if (managed)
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
  }, [managed, poll, reload]);

  const pendingApple = commandNotice?.checkApple;
  const current = pendingApple && state?.store.tasks.find((task) => task.id === pendingApple.id);
  const inflight = state?.store.inflight;
  const recoveredDelete =
    commandNotice?.text === deletePending && !!state && inflight?.action !== 'deleteBoth';
  const recoveredApple =
    !!pendingApple &&
    (!current ||
      (!!current.remote && sameReminderFields(current.remote.fields, pendingApple.fields)));
  const pendingCatalog = commandNotice?.checkCatalog;
  const recoveredCatalog =
    pendingCatalog &&
    catalogEditObserved(state?.store, pendingCatalog.data, pendingCatalog.resultId);
  const resolved = recoveredDelete || recoveredApple || recoveredCatalog;
  useEffect(() => {
    if (resolved) setCommandNotice((notice) => (notice === commandNotice ? null : notice));
  }, [commandNotice, resolved]);
  useEffect(() => {
    if (!commandNotice?.transient) return;
    const timer = window.setTimeout(
      () => setCommandNotice((notice) => (notice === commandNotice ? null : notice)),
      6000,
    );
    return () => window.clearTimeout(timer);
  }, [commandNotice]);
  const uncertainApple = pendingApple && inflight?.taskId === pendingApple.id;
  const notice = resolved
    ? null
    : uncertainApple && commandNotice
      ? { ...commandNotice, text: inflight.action === 'create' ? createPending : updatePending }
      : commandNotice;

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
    const before = latest.current;
    writing.current = true;
    generation.current++;
    setBusy(true);
    if (!awaitingReview.current && !target.passive) {
      setCommandNotice(null);
      if (target.loading) setPending({ at: target.at, text: target.loading });
    }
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
        const { at, fallback } = target;
        if (data.op === 'editHierarchy' && (result.presentationError || !refreshed)) {
          setCommandNotice({
            at,
            fallback,
            text: appleSaved,
            failed: true,
            checkCatalog: { data, resultId: result.id },
          });
        } else if (shouldCheckApple(data, before)) {
          const saved = snapshot.store?.tasks ?? latest.current?.store.tasks ?? [];
          const task =
            data.op === 'create'
              ? saved.find((item) => !before?.store.tasks.some(({ id }) => id === item.id))
              : saved.find(({ id }) => id === data.id);
          const fields = (data.fields as Fields | undefined) ?? task?.fields;
          if (!task?.remote || (fields && !sameReminderFields(task.remote.fields, fields)))
            setCommandNotice({
              at,
              fallback,
              text: applePending,
              checkApple: task && fields ? { id: task.id, fields } : undefined,
            });
        } else if (target.success)
          setCommandNotice({ at, fallback, text: target.success, transient: true });
      }
      return result;
    } catch (error) {
      await readState();
      if (!awaitingReview.current && !target.passive) {
        const failure = taskCommandFailure(data, error, latest.current);
        awaitingReview.current = !!failure.review;
        setCommandNotice({ ...failure, at: target.at, fallback: target.fallback });
      }
      return null;
    } finally {
      setPending(null);
      writing.current = false;
      setBusy(false);
    }
  }
  const readError = taskReadNotice(state, readFailed);
  return {
    state,
    readError,
    notice,
    error: tr(notice?.failed ? notice.text : readError),
    busy,
    pending,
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
