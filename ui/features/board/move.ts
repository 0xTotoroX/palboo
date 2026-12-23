/* [INPUT]: Board-wide task rows, list/section targets and current native capabilities.
 * [OUTPUT]: Guarded relocation commands and a single local drop indicator.
 * [POS]: A drag crossing checklists stays in this mounted board. No task text in native drag data.
 * [PROTOCOL]: See board/AGENTS.md. */
import { useEffect, useRef, type DragEvent } from 'react';
import { taskReadOnly, taskCalendarId, type Task, type TaskState } from './api';
import { nativeList, nativeCommand } from './native-tasks';

export type Store = TaskState['store'];
export type Destination = {
  parentId: string | null;
  column?: string;
  listId?: string;
  sectionId?: string | null;
  anchorId?: string;
  after?: boolean;
};
export type Write = (data: Record<string, unknown>) => Promise<unknown>;

export function editable(store: Store, task: Task) {
  return (
    !taskReadOnly(task, store) &&
    !task.archived &&
    !task.conflict &&
    !task.remoteMissing &&
    !task.deleteRequested &&
    !task.remote?.recurring &&
    store.inflight?.taskId !== task.id
  );
}
export function location(store: Store, task: Task): Destination {
  const root = store.tasks.find((t) => t.id === task.fields.parentId) ?? task;
  const listId = taskCalendarId(root) || store.bindings.calendarId;
  const sectionId =
    (root.remote && store.appleSections?.[root.remote.id]) ||
    store.pendingSections?.[root.id]?.sectionId ||
    null;
  return {
    column: task.fields.column,
    parentId: task.fields.parentId ?? null,
    ...(store.bindings.allLists && { listId, sectionId }),
  };
}
export function destination(store: Store, target: Element): Destination | undefined {
  const host = target.closest<HTMLElement>('[data-board-list]');
  if (!host) return;
  const key = host.dataset.boardList!;
  const sectionId = target.closest<HTMLElement>('[data-section-id]')?.dataset.sectionId ?? null;
  return store.bindings.allLists
    ? { listId: key, sectionId, parentId: null }
    : { column: key, parentId: null };
}
// 与后端一致：跨列表不迁移整棵树；暂停同步时同分区仍能本地调整。
export function canPlace(store: Store, task: Task, to: Destination) {
  if (
    !editable(store, task) ||
    task.fields.completed ||
    store.pendingImages?.[task.id] ||
    store.pendingSections?.[task.id]
  )
    return false;
  const parent = to.parentId ? store.tasks.find((t) => t.id === to.parentId) : null;
  if (
    to.parentId &&
    (!parent ||
      !editable(store, parent) ||
      parent.id === task.id ||
      parent.fields.parentId ||
      parent.fields.completed)
  )
    return false;
  const here = location(store, task);
  const target = parent ? location(store, parent) : to;
  const cross = here.listId !== target.listId;
  if ((parent || cross) && store.tasks.some((t) => t.fields.parentId === task.id)) return false;
  if (!store.bindings.allLists) return !cross;
  if (!store.syncEnabled) return !cross && here.sectionId === target.sectionId;
  const src = store.appleLists?.find((l) => l.id === here.listId);
  const dest = store.appleLists?.find((l) => l.id === target.listId);
  return (
    !!src?.writable && !!dest?.writable && (!cross || (!!src.source && src.source === dest.source))
  );
}

export function relocation(store: Store, task: Task, to: Destination, title?: string) {
  return {
    op: 'relocate',
    revision: store.revision,
    id: task.id,
    expectedTask: task,
    ...to,
    ...(title !== undefined && { title }),
  };
}

type Source = { task: Task; revision: number; node: HTMLElement };
export function useBoardDrag(
  store: Store | undefined,
  enabled: boolean,
  write: Write,
  expand: (id: string) => void,
) {
  const source = useRef<Source | null>(null);
  const marker = useRef<HTMLElement | null>(null);
  function clear() {
    marker.current?.removeAttribute('data-insert');
    marker.current = null;
  }
  function end() {
    clear();
    source.current = null;
  }
  useEffect(() => end, [enabled, store?.revision]);
  function hover(e: DragEvent<HTMLElement>) {
    const from = source.current;
    if (!from || !e.isTrusted) return;
    const target = e.target as Element;
    const row = target.closest<HTMLElement>(
      '.task-list-row,.task-branch-heading,.board-list-heading',
    );
    const input = target.closest('textarea,input,[contenteditable=true]');
    if (input) {
      e.preventDefault();
      e.stopPropagation();
    }
    if (
      !store ||
      !enabled ||
      !row ||
      input ||
      !from.node.isConnected ||
      !e.currentTarget.contains(row) ||
      from.revision !== store.revision
    ) {
      clear();
      return;
    }
    const { task } = from;
    const dest = destination(store, row);
    let kind = 'inside';
    let payload: Record<string, unknown> | undefined;
    if (row.matches('.task-list-row')) {
      const anchor = store.tasks.find(
        (t) => t.id === row.closest<HTMLElement>('[data-list-task]')?.dataset.listTask,
      );
      if (!anchor || anchor.id === task.id || anchor.fields.completed || !editable(store, anchor)) {
        clear();
        return;
      }
      const rect = row.getBoundingClientRect();
      const y = (e.clientY - rect.top) / rect.height;
      const siblings = from.node.closest('li')?.parentElement === row.parentElement?.parentElement;
      if (siblings && (y < 0.26 || y > 0.74 || anchor.fields.parentId)) {
        const after = y > 0.5;
        kind = after ? 'below' : 'above';
        const native = nativeList(store, task);
        if (!store.syncEnabled)
          payload = relocation(store, task, {
            ...location(store, task),
            anchorId: anchor.id,
            after,
          });
        else if (
          native?.canMove &&
          native.version &&
          nativeList(store, anchor) === native &&
          task.remote &&
          anchor.remote &&
          native.parents?.[task.remote.id.toLowerCase()] !== undefined &&
          native.parents[task.remote.id.toLowerCase()] ===
            native.parents[anchor.remote.id.toLowerCase()]
        )
          payload = nativeCommand(task, 'move', {
            anchorId: anchor.id,
            after,
            expectedVersion: native.version,
            revision: store.revision,
          });
      } else if (
        !anchor.fields.parentId &&
        task.fields.parentId !== anchor.id &&
        !store.tasks.some((t) => t.fields.parentId === task.id)
      ) {
        payload = relocation(store, task, { parentId: anchor.id });
      }
    } else if (dest) {
      const here = location(store, task);
      if (
        store.bindings.allLists &&
        !store.appleLists?.some((l) => l.id === dest.listId && l.writable)
      ) {
        clear();
        return;
      }
      if (
        here.parentId ||
        (here.column !== dest.column && !store.bindings.allLists) ||
        here.listId !== dest.listId ||
        here.sectionId !== dest.sectionId
      )
        payload = relocation(store, task, dest);
    }
    if (!payload || (payload.op === 'relocate' && !canPlace(store, task, payload as Destination))) {
      clear();
      return;
    }
    e.preventDefault();
    e.stopPropagation();
    e.dataTransfer.dropEffect = 'copy';
    if (marker.current !== row) clear();
    marker.current = row;
    row.dataset.insert = kind;
    if (e.type === 'drop') {
      end();
      const parent = payload.parentId;
      void write(payload).then((result) => {
        if (result && typeof parent === 'string') expand(parent);
      });
    }
  }
  return {
    onDragStartCapture: (e: DragEvent<HTMLElement>) => {
      end();
      const button = e.target as HTMLElement;
      if (!store || !enabled || !e.isTrusted || !button.matches('.task-list-title[draggable=true]'))
        return;
      const id = button.closest<HTMLElement>('[data-list-task]')?.dataset.listTask;
      const task = store.tasks.find((t) => t.id === id);
      if (!task || task.fields.completed || !editable(store, task)) return;
      source.current = { task, node: button, revision: store.revision };
      e.dataTransfer.setData('application/x-palboo-board', crypto.randomUUID());
      e.dataTransfer.effectAllowed = 'copy';
    },
    onDragOverCapture: hover,
    onDropCapture: hover,
    onDragLeaveCapture: (e: DragEvent<HTMLElement>) => {
      if (!marker.current?.contains(e.relatedTarget as Node | null)) clear();
    },
    onDragEndCapture: end,
  };
}
