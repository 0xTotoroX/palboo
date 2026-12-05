/* [INPUT]: Current task scope, calendars, categories and ordinary tasks.
 * [OUTPUT]: Apple and unavailable-list headings, original list membership and section membership.
 * [POS]: Read-only grouping; Checklist owns task rows and writes.
 * [PROTOCOL]: Keep board/AGENTS.md in sync. */
import { type KeyboardEvent, type ReactNode } from 'react';
import { tr } from '../../shared/i18n.js';
import { Icon } from '../../shared/icons/react';
import {
  calendarWritable,
  taskCalendarId,
  type BoardColumn,
  type Calendar,
  type Task,
  type TaskState,
} from './api';

export type BoardList = {
  id: string;
  title: string;
  calendar?: Calendar;
  unavailable?: boolean;
  tasks: Task[];
};

export function boardLists(store: TaskState['store'], columns: BoardColumn[], tasks: Task[]) {
  const lists = new Map<string, BoardList>();
  if (store.bindings.allLists) {
    for (const calendar of store.appleLists ?? [])
      lists.set(calendar.id, { id: calendar.id, title: calendar.title, calendar, tasks: [] });
    function listFor(id: string) {
      if (!lists.has(id)) {
        const unavailable = !!id && !calendarWritable(store, id);
        const title = tr(unavailable ? '原列表暂缺的任务' : id ? '默认列表' : '本地任务');
        lists.set(id, { id, title, unavailable, tasks: [] });
      }
      return lists.get(id)!;
    }
    if (store.bindings.calendarId) listFor(store.bindings.calendarId);
    for (const task of tasks)
      listFor(taskCalendarId(task) || store.bindings.calendarId).tasks.push(task);
  } else {
    for (const col of columns) if (col.id !== 'done') lists.set(col.id, { ...col, tasks: [] });
    const fallback = lists.values().next().value;
    for (const task of tasks) {
      const id = task.fields.column === 'waiting' ? 'todo' : task.fields.column;
      (lists.get(id) ?? fallback)?.tasks.push(task);
    }
  }
  return lists;
}

export function matchesTask(task: Task, query: string) {
  return (task.fields.title + '\n' + task.fields.notes).toLowerCase().includes(query);
}
export function matchesList(list: BoardList, query: string) {
  return [list.title, list.calendar?.group].some((name) => name?.toLowerCase().includes(query));
}

// Apple supplies section membership by remote ID. A new local child follows its parent.
export function listSections(list: BoardList, store: TaskState['store'], rows: Task[]) {
  const sections = (list.calendar?.sections ?? []).map((section) => ({
    ...section,
    tasks: [] as Task[],
  }));
  if (!sections.length) return { sections, unsectioned: rows };
  const buckets = new Map(sections.map((section) => [section.id, section.tasks]));
  const unsectioned: Task[] = [];
  const parents = new Map(list.tasks.map((task) => [task.id, task]));
  for (const task of rows) {
    const parent = task.fields.parentId && parents.get(task.fields.parentId);
    const remote = (parent && parent.remote) || task.remote;
    const section = remote && store.appleSections?.[remote.id];
    const members = section ? buckets.get(section) : undefined;
    (members ?? unsectioned).push(task);
  }
  return { sections, unsectioned };
}

export function groupKeys(event: KeyboardEvent<HTMLElement>) {
  const button = event.target;
  if (!(button instanceof HTMLButtonElement) || !button.hasAttribute('data-board-fold')) return;
  if (event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return;
  const buttons = Array.from(
    event.currentTarget.querySelectorAll<HTMLButtonElement>('[data-board-fold]'),
  ).filter((entry) => !entry.closest('[hidden]') && !entry.disabled);
  const index = buttons.indexOf(button);
  const last = buttons.length - 1;
  const expanded = button.getAttribute('aria-expanded');
  switch (event.key) {
    case 'ArrowUp':
      buttons[Math.max(0, index - 1)]?.focus();
      break;
    case 'ArrowDown':
      buttons[Math.min(last, index + 1)]?.focus();
      break;
    case 'Home':
      buttons[0]?.focus();
      break;
    case 'End':
      buttons[last]?.focus();
      break;
    case 'ArrowRight':
      if (expanded === 'false') button.click();
      else if (!button.hasAttribute('data-board-entry'))
        button
          .closest('[data-board-group]')
          ?.querySelector<HTMLButtonElement>('[data-board-entry]')
          ?.focus();
      break;
    case 'ArrowLeft':
      if (expanded === 'true') button.click();
      else if (button.hasAttribute('data-board-entry'))
        button.closest('[data-board-group]')?.querySelector('button')?.focus();
      break;
    default:
      return;
  }
  event.preventDefault();
  event.stopPropagation();
}

export function listGroup(list: BoardList) {
  // Only the heading is shared. Each checklist keeps its actual calendar and task snapshots.
  if (list.unavailable) return { title: list.title, key: 'unavailable' };
  const title = list.calendar?.group || undefined;
  return {
    title,
    key: title ? JSON.stringify([list.calendar?.source || list.calendar?.sourceTitle, title]) : '',
  };
}

export function ListGroups<T extends { list: BoardList }>({
  entries,
  collapsed,
  toggle,
  render,
}: {
  entries: T[];
  collapsed: string[];
  toggle: (key: string) => void;
  render: (entry: T) => ReactNode;
}) {
  const groups = new Map<string, { title?: string; entries: T[] }>();
  for (const entry of entries) {
    const { title, key } = listGroup(entry.list);
    if (!groups.has(key)) groups.set(key, { title, entries: [] });
    groups.get(key)!.entries.push(entry);
  }
  return Array.from(groups, ([key, group]) => {
    if (!group.title) return group.entries.map(render);
    const expanded = !collapsed.includes(key);
    return (
      <section key={key} aria-label={group.title} className="board-list-group" data-board-group>
        <button
          type="button"
          className="task-group-toggle"
          data-board-fold
          aria-expanded={expanded}
          onClick={() => toggle(key)}
        >
          <Icon name={expanded ? 'chevron-down' : 'chevron-right'} className="task-group-chevron" />
          <span className="task-group-title">{group.title}</span>
        </button>
        <div className="board-list-group-content" hidden={!expanded}>
          {group.entries.map(render)}
        </div>
      </section>
    );
  });
}
