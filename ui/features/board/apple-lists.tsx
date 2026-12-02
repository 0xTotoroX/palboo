/* [INPUT]: Current task scope, calendars, categories and ordinary tasks.
 * [OUTPUT]: A group/list directory and section membership for a single open list.
 * [POS]: Read-only navigation; Checklist owns task rows and writes.
 * [PROTOCOL]: Keep board/AGENTS.md in sync. */
import { useState, type KeyboardEvent } from 'react';
import { tr } from '../../shared/i18n.js';
import { Icon } from '../../shared/icons/react';
import {
  taskCalendarId,
  taskGroup,
  type BoardColumn,
  type Calendar,
  type Task,
  type TaskState,
} from './api';

export type BoardList = {
  id: string;
  title: string;
  calendar?: Calendar;
  tasks: Task[];
};

export function boardLists(store: TaskState['store'], columns: BoardColumn[], tasks: Task[]) {
  const lists = new Map<string, BoardList>();
  if (store.bindings.allLists) {
    for (const calendar of store.appleLists ?? [])
      lists.set(calendar.id, { id: calendar.id, title: calendar.title, calendar, tasks: [] });
    function listFor(id: string) {
      if (!lists.has(id))
        lists.set(id, { id, title: tr(id ? '列表信息暂缺' : '本地任务'), tasks: [] });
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

function directoryKeys(event: KeyboardEvent<HTMLElement>) {
  const button = event.target;
  if (!(button instanceof HTMLButtonElement) || event.altKey || event.ctrlKey || event.metaKey)
    return;
  const buttons = Array.from(event.currentTarget.querySelectorAll('button'));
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
      if (expanded === 'true') buttons[index + 1]?.focus();
      else button.click();
      break;
    case 'ArrowLeft':
      if (expanded === 'true') button.click();
      else button.closest('section')?.querySelector('button')?.focus();
      break;
    default:
      return;
  }
  event.preventDefault();
  event.stopPropagation();
}

export function ListDirectory({
  lists,
  query,
  history,
  collapsed,
  toggle,
  open,
}: {
  lists: Iterable<BoardList>;
  query: string;
  history: boolean;
  collapsed: string[];
  toggle: (key: string) => void;
  open: (list: BoardList) => void;
}) {
  const [searchCollapsed, setSearchCollapsed] = useState<string[]>([]);
  const folded = query ? searchCollapsed : collapsed;
  function toggleGroup(key: string) {
    if (query)
      setSearchCollapsed((ids) =>
        ids.includes(key) ? ids.filter((id) => id !== key) : [...ids, key],
      );
    else toggle(key);
  }
  const groups = new Map<string, { title?: string; lists: BoardList[] }>();
  for (const list of lists) {
    if (query || history) {
      const nameMatch = matchesList(list, query);
      const relevant = list.tasks.some(
        (task) =>
          (taskGroup(task) === 'done') === history && (nameMatch || matchesTask(task, query)),
      );
      if (!relevant && (history || !nameMatch)) continue;
    }
    const title = list.calendar?.group || undefined;
    const key = title
      ? JSON.stringify([list.calendar?.source || list.calendar?.sourceTitle, title])
      : '';
    if (!groups.has(key)) groups.set(key, { title, lists: [] });
    groups.get(key)!.lists.push(list);
  }
  function entry(list: BoardList) {
    return (
      <button
        key={list.id}
        type="button"
        className="board-directory-entry"
        data-board-entry={list.id}
        onClick={() => open(list)}
      >
        <Icon name="feature-board" />
        <span>{list.title}</span>
        <Icon name="chevron-right" className="board-entry-chevron" />
      </button>
    );
  }
  return (
    <nav
      className="task-list board-directory"
      aria-label={tr('清单目录')}
      onKeyDown={directoryKeys}
    >
      {!groups.size && (
        <div className="task-list-empty centered" role="status">
          {tr(query ? '没有匹配的任务' : history ? '暂无已完成任务' : '暂无待办')}
        </div>
      )}
      {Array.from(groups, ([key, group]) => {
        if (!group.title) return group.lists.map(entry);
        const expanded = !folded.includes(key);
        return (
          <section key={key} aria-label={group.title} className="task-group">
            <button
              type="button"
              className="task-group-toggle"
              aria-expanded={expanded}
              onClick={() => toggleGroup(key)}
            >
              <Icon
                name={expanded ? 'chevron-down' : 'chevron-right'}
                className="task-group-chevron"
              />
              <span className="task-group-title">{group.title}</span>
            </button>
            {expanded && group.lists.map(entry)}
          </section>
        );
      })}
    </nav>
  );
}
