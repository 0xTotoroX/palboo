/* [INPUT]: Optional, identity-scoped native reminder metadata and the existing board transport.
 * [OUTPUT]: Sibling order, guarded commands and on-demand attachment references.
 * [POS]: No image bytes in board snapshots or persisted drafts. See board/AGENTS.md. */
import { tr } from '../../shared/i18n.js';
import type { Task, TaskState } from './api';

export type NativeList = {
  order?: string[];
  parents?: Record<string, string>;
  images?: Record<string, string[]>;
  canAdd?: boolean;
  canRemove?: boolean;
  canMove?: boolean;
  canParent?: boolean;
  version?: string;
};
type Store = TaskState['store'];
type Write = (data: Record<string, unknown>) => Promise<unknown>;
export function nativeList(store: Store, task?: Task) {
  const id = task?.remote?.calendarId;
  return id && store.syncEnabled && !task?.remoteMissing && !task?.conflict
    ? store.nativeLists?.[id.toLowerCase()]
    : undefined;
}
export function imageIds(store: Store, task: Task) {
  const ids = task.remote && nativeList(store, task)?.images?.[task.remote.id.toLowerCase()];
  return Array.isArray(ids) ? ids : undefined;
}
export function nativeCommand(task: Task, action: string, params: Record<string, unknown> = {}) {
  return { op: 'nativeTasks', action, id: task.id, remoteId: task.remote?.id, ...params };
}

// Only reorder mapped rows in their own slots. Local and other-list rows retain their position.
export function orderTasks(store: Store, tasks: Task[]) {
  if (!store.nativeLists || !store.syncEnabled) return;
  const slots = new Map<NativeList, number[]>();
  tasks.forEach((task, index) => {
    const list = nativeList(store, task);
    if (!list || !Array.isArray(list.order)) return;
    if (!slots.has(list)) slots.set(list, []);
    slots.get(list)!.push(index);
  });
  for (const [list, indices] of slots) {
    const rank = new Map(list.order!.map((id, i) => [id, i]));
    const getRank = (index: number) => rank.get(tasks[index].remote!.id.toLowerCase());
    const mapped = indices.filter((i) => getRank(i) !== undefined);
    const ordered = [...mapped].sort((a, b) => getRank(a)! - getRank(b)!).map((i) => tasks[i]);
    mapped.forEach((slot, i) => {
      tasks[slot] = ordered[i];
    });
  }
}

export function parentCommand(store: Store, task: Task, parent: Task | null) {
  const list = nativeList(store, task);
  if (
    !list?.canParent ||
    !list.version ||
    !task.remote ||
    !list.parents ||
    !(task.remote.id.toLowerCase() in list.parents)
  )
    return null;
  if (parent && (!parent.remote || parent.remote.calendarId !== task.remote.calendarId))
    return null;
  return nativeCommand(task, 'parent', {
    expectedVersion: list.version,
    parentId: parent?.id ?? '',
  });
}

export function moveActions(
  store: Store,
  task: Task,
  above: Task | undefined,
  below: Task | undefined,
  write: Write,
) {
  const list = nativeList(store, task);
  if (!list?.canMove || !list.version || !task.remote || !list.parents) return [];
  const parent = list.parents[task.remote.id.toLowerCase()];
  return [above, below].flatMap((anchor, i) => {
    if (
      parent === undefined ||
      !anchor?.remote ||
      anchor.remote.readOnly ||
      anchor.remote.recurring ||
      nativeList(store, anchor) !== list ||
      list.parents?.[anchor.remote.id.toLowerCase()] !== parent
    )
      return [];
    return [
      {
        label: tr(i ? '下移待办' : '上移待办'),
        run: () =>
          void write(
            nativeCommand(task, 'move', {
              anchorId: anchor.id,
              after: i === 1,
              expectedVersion: list.version,
            }),
          ),
      },
    ];
  });
}
