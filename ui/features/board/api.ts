import { tr } from '../../shared/i18n.js';
/* [INPUT]: Authenticated local task API. [OUTPUT]: Task/group/display DTOs and a refreshable state hook with optional surface-owned passive reads.
 * [POS]: Shared board/settings task client. [PROTOCOL]: Keep board/AGENTS.md in sync. */
import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import { errorMessage } from '../../shared/text.js';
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
  sections?: BoardColumn[];
};
export type BoardColumn = { id: string; title: string };
export type ProgressModule = {
  id: string;
  title: string;
  status: 'running' | 'pending' | 'blocked' | 'waiting' | 'done' | 'deferred';
  owner: string;
  step: string;
  changes: { reason: string; step: string }[];
  next?: { title: string; deferred: boolean; edited: boolean } | null;
};
export type TaskProgress = { threadId: string; runId: string; modules: ProgressModule[] };
export type BoardViewMode = 'merged' | 'expanded';
export type TaskDisplayMode = 'board' | 'list';
export type TaskState = {
  store: {
    revision: number;
    boardEnabled: boolean;
    viewMode?: BoardViewMode;
    displayMode?: TaskDisplayMode;
    syncEnabled: boolean;
    progressSyncEnabled?: boolean;
    bindings: Bindings;
    appleLists?: Calendar[];
    appleSections?: Record<string, string>;
    appleSectionsFresh?: boolean;
    columns?: BoardColumn[];
    collapsedColumns?: string[];
    collapsedTasks?: string[];
    tasks: Task[];
    progress?: Record<string, TaskProgress>;
    inflight: { taskId: string; action: string } | null;
  };
  status: string;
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
export function rootProgress(task: Task, progress: TaskState['store']['progress']) {
  if (!task.fields.parentId && progress && Object.hasOwn(progress, task.id))
    return progress[task.id];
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
export function useTasks(
  poll = false,
  request: TaskRequest = localRequest,
  suppliedState?: TaskState | null,
) {
  const managed = suppliedState !== undefined;
  const [state, setState] = useState<TaskState | null>(null);
  const [error, setError] = useState('');
  const [readError, setReadError] = useState('');
  const [busy, setBusy] = useState(false);
  const writing = useRef(false);
  const generation = useRef(0);
  const revisionRef = useRef<number | undefined>(undefined);
  // 功能容器负责可见性、外观和首次 ready。命令结束仍立即回读，下一次写入使用新修订。
  useLayoutEffect(() => {
    if (!suppliedState) return;
    revisionRef.current = suppliedState.store.revision;
    setState(suppliedState);
    setReadError(suppliedState.error || '');
  }, [suppliedState]);
  const readState = useCallback(async () => {
    const epoch = ++generation.current;
    try {
      const next = await request<TaskState>('tasks/state');
      if (epoch === generation.current) {
        revisionRef.current = next?.store?.revision;
        setState(next);
        setReadError(next.error || '');
      }
    } catch (e) {
      if (epoch === generation.current) setReadError(errorMessage(e));
    }
  }, [request]);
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
  async function command<T = TaskState>(data: Record<string, unknown>): Promise<T | null> {
    if (writing.current) return null;
    writing.current = true;
    generation.current++;
    setBusy(true);
    setError('');
    try {
      const result = await request<T & { presentationError?: string }>('tasks/command', {
        revision: revisionRef.current ?? state?.store.revision,
        ...data,
      });
      if (result.presentationError) setError(result.presentationError);
      return result;
    } catch (e) {
      setError(errorMessage(e));
      return null;
    } finally {
      // The next edit needs the revision produced by this one.
      await readState();
      writing.current = false;
      setBusy(false);
    }
  }
  return { state, error: error || readError, busy, command, reload, setError };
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
