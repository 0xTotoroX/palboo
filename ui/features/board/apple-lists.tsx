/* [INPUT]: Current task scope, calendars, categories and ordinary tasks.
 * [OUTPUT]: Account-aware directory including empty groups, editable group names, double-click navigation and scoped section membership.
 * [POS]: Read-only grouping; Checklist owns task rows and writes.
 * [PROTOCOL]: Keep board/AGENTS.md in sync. */
import { type KeyboardEvent, type ReactNode } from 'react';
import type { composerDrag } from '../../shared/composer-drag';
import { EditableTitle } from './editable-title';
import { orderTasks } from './native-tasks';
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
    for (const calendar of store.appleLists ?? []) {
      lists.set(calendar.id, { id: calendar.id, title: calendar.title, calendar, tasks: [] });
    }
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
  for (const list of lists.values()) orderTasks(store, list.tasks);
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
    const pending = store.pendingSections?.[(parent || task).id];
    const section =
      (remote && store.appleSections?.[remote.id]) ||
      (pending && !pending.review && pending.listId === list.id ? pending.sectionId : undefined);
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

function groupKey(source: string | undefined, title: string, id?: string | null) {
  return JSON.stringify(id ? [source, 'id', id] : [source, title]);
}

export function listGroup(list: BoardList) {
  // Only the heading is shared. Each checklist keeps its actual calendar and task snapshots.
  if (list.unavailable) return { title: list.title, key: 'unavailable' };
  const calendar = list.calendar;
  if (calendar && !calendar.group) return { title: tr('未分组'), key: ungrouped };
  const title = calendar?.group || undefined;
  const source = calendar?.source || calendar?.sourceTitle;
  return { title, key: title ? groupKey(source, title, calendar?.groupId) : '' };
}

export const allGroups = 'all';
export const ungrouped = 'ungrouped';

export function inGroup(list: BoardList, selection: string) {
  if (selection === allGroups) return true;
  if (selection === ungrouped) return !list.calendar?.group;
  return listGroup(list).key === selection;
}

type GroupChoice = {
  id?: string | null;
  anchor?: string;
  key: string;
  title: string;
  label: string;
  legacyKey?: string;
};

export function appleGroups(
  lists: Map<string, BoardList>,
  accounts: TaskState['store']['appleCatalogAccounts'],
): GroupChoice[] {
  type Group = {
    key: string;
    title: string;
    account: string;
    source: string;
    id?: string | null;
    anchor?: string;
  };
  const groups = new Map<string, Group>();
  function add(
    title: string,
    id: string | null | undefined,
    source: string,
    account: string,
    anchor?: string,
  ) {
    const key = groupKey(source, title, id);
    if (!groups.has(key)) groups.set(key, { key, title, account, source, id, anchor });
  }
  for (const account of accounts ?? []) {
    const anchor = account.listIds.map((id) => lists.get(id)?.calendar).find(Boolean);
    if (!anchor && account.listIds.length) continue;
    const label = anchor?.sourceTitle || account.name || '';
    const writable = account.listIds.find((id) => lists.get(id)?.calendar?.writable);
    for (const group of account.groups)
      add(group.name, group.id, anchor?.source || label, label, writable);
  }
  for (const { calendar } of lists.values())
    if (calendar?.group)
      add(
        calendar.group,
        calendar.groupId,
        calendar.source || calendar.sourceTitle,
        calendar.sourceTitle,
      );

  const options = [
    { key: allGroups, title: tr('全部'), label: tr('全部') },
    { key: ungrouped, title: tr('未分组'), label: tr('未分组') },
  ];
  const byTitle = new Map<string, Group[]>();
  for (const group of groups.values()) {
    const bucket = byTitle.get(group.title);
    if (bucket) bucket.push(group);
    else byTitle.set(group.title, [group]);
  }
  const named = Array.from(groups.values(), (group) => {
    const peers = byTitle.get(group.title)!.filter((other) => other !== group);
    const collides = peers.length > 0 || options.some((o) => o.title === group.title);
    const suffix = [group.account];
    if (peers.some((p) => p.account === group.account) && group.source !== group.account)
      suffix.push(group.source);
    if (peers.some((p) => p.source === group.source) || !suffix.some(Boolean))
      suffix.push(group.id || group.source);
    return {
      key: group.key,
      id: group.id,
      anchor: group.anchor,
      title: group.title,
      legacyKey: groupKey(group.source, group.title),
      label: collides ? [group.title, ...suffix.filter(Boolean)].join(' · ') : group.title,
    };
  });
  const hasUngrouped = Array.from(lists.values()).some((list) => inGroup(list, ungrouped));
  return hasUngrouped ? [options[0], ...named, options[1]] : [options[0], ...named];
}

export function ListGroups<T extends { list: BoardList }>({
  entries,
  selection,
  showDirectory,
  choices,
  groupActions,
  focusGroup,
  drag,
  collapsed,
  toggle,
  render,
}: {
  entries: T[];
  selection: string;
  showDirectory: boolean;
  choices: GroupChoice[];
  focusGroup: (key: string) => void;
  groupActions: (
    group: GroupChoice | undefined,
  ) => Pick<React.ComponentProps<typeof EditableTitle>, 'rename' | 'create'>;
  drag: (key: string, title: string) => ReturnType<typeof composerDrag>;
  collapsed: string[];
  toggle: (key: string) => void;
  render: (entry: T) => ReactNode;
}) {
  const groups = new Map<string, { title?: string; entries: T[] }>();
  // 没有菜单兜底，目录里尚无待办的原生群组也必须能进入和创建列表。
  if (showDirectory) {
    for (const choice of choices) {
      if (choice.key !== allGroups && choice.key !== ungrouped)
        groups.set(choice.key, { title: choice.title, entries: [] });
    }
  }
  for (const entry of entries) {
    const { title, key } = listGroup(entry.list);
    if (!groups.has(key)) groups.set(key, { title, entries: [] });
    groups.get(key)!.entries.push(entry);
  }
  return Array.from(groups, ([key, group]) => {
    if (!group.title || selection === key || (key === ungrouped && choices.length === 2))
      return group.entries.map(render);
    const choice = choices.find((choice) => choice.key === key);
    const heading = choice?.label ?? group.title;
    const empty = !group.entries.length;
    const expanded = !empty && !collapsed.includes(key);
    return (
      <section key={key} aria-label={heading} className="board-list-group" data-board-group>
        <button
          className="board-group-fold"
          type="button"
          data-board-fold
          disabled={empty}
          aria-label={tr(expanded ? '收起群组：{{title}}' : '展开群组：{{title}}', {
            title: heading,
          })}
          aria-expanded={empty ? undefined : expanded}
          onClick={() => toggle(key)}
        >
          <Icon name={expanded ? 'task-group-open' : 'task-group'} />
        </button>
        <EditableTitle
          branch
          focus={choice ? () => focusGroup(key) : () => toggle(key)}
          title={group.title}
          {...groupActions(choice)}
        >
          {(bindings) => (
            <button
              {...bindings}
              type="button"
              className="task-group-toggle"
              {...drag(key, choice?.title ?? heading)}
            >
              <span className="task-group-title">{heading}</span>
            </button>
          )}
        </EditableTitle>
        <div className="board-list-group-content" hidden={!expanded}>
          {group.entries.map(render)}
        </div>
      </section>
    );
  });
}
