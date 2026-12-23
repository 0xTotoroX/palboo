/* [INPUT]: Task commands and confirmed snapshots for a single mounted checklist.
 * [OUTPUT]: Guarded inverses for edits, creation, completion, indentation and relocation.
 * [POS]: Memory only. Replays use the same owner, revision and remote guards. See board/AGENTS.md. */
import { useRef } from 'react';
import { tr } from '../../shared/i18n';
import { taskCalendarId, type Task, type TaskState, type useTasks } from './api';
import { editable, location, relocation, type Store, type Destination } from './move';
import { nativeList, nativeCommand, orderTasks } from './native-tasks';

type Command = ReturnType<typeof useTasks>['command'];
type Op = Record<string, unknown>;
type Frame = {
  id: string;
  signature: string;
  data: Op;
  mode: 'edit' | 'create' | 'erase' | 'place' | 'order';
  remote?: string;
  scope: string;
};
function scopeKey(s: Store) {
  return JSON.stringify([s.syncEnabled, s.bindings.calendarId, !!s.bindings.allLists]);
}
function signature(s: Store, t: Task) {
  const value = (row: Task) => [
    row.id,
    { ...row.fields, calendarId: undefined },
    row.archived,
    taskCalendarId(row) ?? s.bindings.calendarId,
  ];
  const parent = s.tasks.find((p) => p.id === t.fields.parentId);
  return JSON.stringify([
    value(t),
    parent && [
      value(parent),
      s.completedChildren?.[parent.id] ?? [],
      s.tasks.filter((sibling) => sibling.fields.parentId === parent.id).map(value),
    ],
    s.tasks.filter((c) => c.fields.parentId === t.id).map(value),
    location(s, t),
    s.completedChildren?.[t.id] ?? [],
  ]);
}
function order(s: Store, t: Task) {
  const here = location(s, t);
  const siblings = s.tasks.filter(
    (row) =>
      !row.fields.completed &&
      !row.archived &&
      JSON.stringify(location(s, row)) === JSON.stringify(here),
  );
  orderTasks(s, siblings);
  const i = siblings.indexOf(t);
  return { anchorId: siblings[i - 1]?.id ?? siblings[i + 1]?.id, after: i > 0 };
}

function inverse(op: Op, before: Store, after: Store): Frame | undefined {
  if (op.pastedImages || op.removedImages) return;
  const prev = before.tasks.find((t) => t.id === op.id);
  const row =
    op.op === 'create'
      ? after.tasks.find((t) => !before.tasks.some((old) => old.id === t.id))
      : after.tasks.find((t) => t.id === op.id);
  if (!row) return;
  const base = {
    id: row.id,
    signature: signature(after, row),
    remote: row.remote?.id,
    scope: scopeKey(after),
  };
  if (op.op === 'create') return { ...base, mode: 'erase', data: op };
  if (!prev) return;
  if (op.op === 'nativeTasks' && op.action === 'move') {
    const anchor = order(before, prev);
    if (!anchor.anchorId) return;
    return {
      ...base,
      mode: 'order',
      data: { ...anchor, version: nativeList(after, row)?.version },
    };
  }
  if (
    op.op === 'relocate' ||
    (op.op === 'nativeTasks' && op.action === 'parent') ||
    (op.op === 'update' && prev.fields.parentId !== row.fields.parentId)
  ) {
    return {
      ...base,
      mode: 'place',
      data: {
        ...location(before, prev),
        ...(!before.syncEnabled && order(before, prev)),
        title: prev.fields.title,
      },
    };
  }
  if (op.op === 'update' && prev.archived === row.archived) {
    const pid = prev.fields.parentId;
    const reopened =
      pid &&
      prev.fields.completed &&
      !row.fields.completed &&
      before.tasks.some((t) => t.id === pid && t.fields.completed) &&
      after.tasks.some((t) => t.id === pid && !t.fields.completed);
    return {
      ...base,
      mode: 'edit',
      data: {
        fields: prev.fields,
        ...(reopened && {
          recompleteParent: { id: pid, children: before.completedChildren?.[pid] ?? [] },
        }),
      },
    };
  }
}

export function useBoardHistory(
  state: TaskState | null,
  send: Command,
  warn: (msg: string) => void,
) {
  const stacks = useRef<{ undo: Frame[]; redo: Frame[] }>({ undo: [], redo: [] });
  const store = state?.store;
  async function command<T = TaskState>(
    op: Op,
    target?: Parameters<Command>[1],
  ): Promise<T | null> {
    const result = await send<T>(op, target);
    const after = (result as TaskState | null)?.store;
    if (
      !store ||
      !result ||
      op.op === 'collapse' ||
      (op.op === 'nativeTasks' && op.action === 'image')
    )
      return result;
    const entry = after && inverse(op, store, after);
    const { undo, redo } = stacks.current;
    redo.length = 0;
    if (entry) {
      undo.push(entry);
      if (undo.length > 30) undo.shift();
    } else undo.length = 0;
    return result;
  }
  async function replay(redo = false) {
    const from = redo ? stacks.current.redo : stacks.current.undo;
    const to = redo ? stacks.current.undo : stacks.current.redo;
    const step = from.at(-1);
    if (!store || !step) return;
    const row = store.tasks.find((t) => t.id === step.id);
    const stale = () => warn('待办已变化，无法安全撤销或重做。');
    let op: Op;
    if (step.scope !== scopeKey(store)) return stale();
    if (step.mode === 'create') {
      if (row) return stale();
      op = { ...step.data, revision: store.revision };
    } else {
      if (
        !row ||
        !editable(store, row) ||
        signature(store, row) !== step.signature ||
        (step.remote && row.remote?.id !== step.remote)
      )
        return stale();
      if (step.mode === 'erase') {
        if (store.tasks.some((t) => t.fields.parentId === row.id) || store.pendingImages?.[row.id])
          return stale();
        if (row.remote) {
          const attachments = nativeList(store, row)?.images?.[row.remote.id.toLowerCase()];
          if (
            !state?.checkedDelete ||
            !store.syncEnabled ||
            row.remote.marker !== 'palboo://task/' + row.id ||
            !attachments ||
            attachments.length
          )
            return stale();
          if (!confirm(tr('撤销新增会同时删除 Apple 提醒事项中的这条待办，确定继续？'))) return;
        } else if (store.syncEnabled) return stale();
        op = {
          op: row.remote ? 'deleteBoth' : 'remove',
          id: row.id,
          expectedTask: row,
          confirmBoth: !!row.remote,
          undoCreation: !!row.remote,
        };
      } else if (step.mode === 'order') {
        const info = nativeList(store, row);
        if (!info?.version || step.data.version !== info.version) return stale();
        op = nativeCommand(row, 'move', { ...step.data, expectedVersion: info.version });
      } else if (step.mode === 'place') {
        op = relocation(store, row, step.data as Destination);
      } else op = { op: 'update', id: row.id, expectedTask: row, ...step.data };
    }
    const reply = await send<TaskState>({ ...op, revision: store.revision });
    if (!reply?.store) return;
    from.pop();
    const reverse =
      step.mode === 'erase'
        ? { ...step, mode: 'create' as const }
        : inverse(op, store, reply.store);
    if (reverse) to.push(reverse);
  }
  return {
    command,
    replay,
    canUndo: () => !!stacks.current.undo.length,
    canRedo: () => !!stacks.current.redo.length,
  };
}
