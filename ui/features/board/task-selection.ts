/* [INPUT]: Mounted checklist, visible lists and modified title clicks.
 * [OUTPUT]: Temporary selection in visible row order, grouped by the original list, not by name.
 * [POS]: Shared across lists in a single board. See board/AGENTS.md. */
import { useEffect, useState, type MouseEvent, type RefObject } from 'react';
import type { Task } from './api';
import type { BoardList } from './apple-lists';

type Selection = { ids: Set<string>; anchor: string };
const titleSelector = '.task-list-title[data-composer-drag]:not(:disabled)';

// Sections, nested tasks, search and folded lists can all change the order from the store.
function visibleIds(root: HTMLElement) {
  return Array.from(root.querySelectorAll<HTMLButtonElement>(titleSelector))
    .filter((button) => !button.closest('[hidden]'))
    .map((button) => button.closest<HTMLElement>('[data-list-task]')!.dataset.listTask!);
}

export function useTaskSelection(root: RefObject<HTMLElement | null>, lists: BoardList[]) {
  const [selection, setSelection] = useState<Selection | null>(null);
  const clear = () => setSelection(null);
  useEffect(() => {
    const list = root.current;
    if (!selection || !list) return;
    const outside = (event: Event) => {
      const path = event.composedPath();
      if (
        !path.includes(list) ||
        !path.some((el) => el instanceof Element && el.matches(titleSelector))
      )
        clear();
    };
    const doc = list.ownerDocument;
    doc.addEventListener('pointerdown', outside, true);
    doc.addEventListener('focusin', outside, true);
    return () => {
      doc.removeEventListener('pointerdown', outside, true);
      doc.removeEventListener('focusin', outside, true);
    };
  }, [selection, root]);

  function select(event: MouseEvent<HTMLButtonElement>, id: string) {
    if (!root.current || !event.currentTarget.draggable || !(event.metaKey || event.shiftKey)) {
      clear();
      return false;
    }
    event.currentTarget.focus({ preventScroll: true });
    const order = visibleIds(root.current);
    const end = order.indexOf(id);
    if (end < 0) return false;
    const ids = new Set(order.filter((key) => selection?.ids.has(key)));
    const previous = selection?.anchor;
    let anchor = id;
    if (event.shiftKey) {
      if (!event.metaKey) ids.clear();
      if (previous && order.includes(previous)) anchor = previous;
      const from = order.indexOf(anchor);
      for (const key of order.slice(Math.min(from, end), Math.max(from, end) + 1)) ids.add(key);
    } else if (ids.delete(id)) {
      anchor = previous && ids.has(previous) ? previous : (Array.from(ids).at(-1) ?? id);
    } else {
      ids.add(id);
    }
    setSelection(ids.size ? { ids, anchor } : null);
    return true;
  }

  function selectedLists() {
    if (!selection || !root.current) return [];
    const byId = new Map<string, { list: BoardList; task: Task }>();
    for (const list of lists) {
      for (const task of list.tasks) {
        if (selection.ids.has(task.id)) byId.set(task.id, { list, task });
      }
    }
    const grouped = new Map<BoardList, Task[]>();
    for (const id of visibleIds(root.current)) {
      const row = byId.get(id);
      if (!row) continue;
      if (!grouped.has(row.list)) grouped.set(row.list, []);
      grouped.get(row.list)!.push(row.task);
    }
    return Array.from(grouped, ([list, tasks]) => ({ list, tasks }));
  }

  return { ids: selection?.ids, select, selectedLists, clear };
}
export type TaskSelection = ReturnType<typeof useTaskSelection>;
