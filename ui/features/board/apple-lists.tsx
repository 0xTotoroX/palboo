/* [INPUT]: Apple list catalogue, section membership and visible tasks from one store snapshot.
 * [OUTPUT]: Collapsible group/list/section outline; creation targets a writable list by ID.
 * [POS]: Board presentation only; task rows and operations remain in Checklist.
 * [PROTOCOL]: Keep board/AGENTS.md in sync. */
import { useState, type ReactNode } from 'react';
import { tr } from '../../shared/i18n.js';
import { Icon } from '../../shared/icons/react';
import { calendarWritable, taskCalendarId, type Calendar, type Task, type TaskState } from './api';

function Branch({
  title,
  level,
  reveal,
  add,
  description,
  busy,
  children,
}: {
  title: string;
  level: 'group' | 'list' | 'section';
  reveal: boolean;
  add?: (origin: HTMLButtonElement) => void;
  busy?: boolean;
  description?: string;
  children: ReactNode;
}) {
  const [collapsed, setCollapsed] = useState(false);
  const open = reveal || !collapsed;
  return (
    <section aria-label={title} className="task-group apple-branch" data-apple-level={level}>
      <div className="task-group-header">
        <button
          type="button"
          className="task-group-toggle"
          title={description}
          aria-description={description}
          aria-expanded={open}
          onClick={() => setCollapsed(open)}
        >
          <Icon name={open ? 'chevron-down' : 'chevron-right'} className="task-group-chevron" />
          <span className="task-group-title">{title}</span>
        </button>
        {add && (
          <button
            type="button"
            className="task-list-action task-group-add"
            disabled={busy}
            aria-label={tr('在{{name}}中添加待办', { name: title })}
            title={tr('在{{name}}中添加待办', { name: title })}
            onMouseDown={(e) => e.preventDefault()}
            onClick={(e) => {
              setCollapsed(false);
              add(e.currentTarget);
            }}
          >
            <Icon name="plus" />
          </button>
        )}
      </div>
      {open && <div className="apple-branch-content">{children}</div>}
    </section>
  );
}

export function AppleLists({
  store,
  tasks,
  history,
  searching,
  addingTo,
  addForm,
  startAdd,
  renderRows,
  busy,
}: {
  store: TaskState['store'];
  tasks: Task[];
  history: boolean;
  searching: boolean;
  addingTo?: string;
  addForm: ReactNode;
  startAdd: (id: string, origin: HTMLButtonElement) => void;
  renderRows: (tasks: Task[], label: string) => ReactNode;
  busy: boolean;
}) {
  type List = { id: string; calendar?: Calendar; tasks: Task[] };
  const lists = new Map<string, List>();
  const getList = (id: string) => {
    let list = lists.get(id);
    if (!list) {
      list = { id, tasks: [] };
      lists.set(id, list);
    }
    return list;
  };
  for (const calendar of store.appleLists ?? []) getList(calendar.id).calendar = calendar;
  if (addingTo) getList(addingTo);
  for (const task of tasks)
    getList(taskCalendarId(task) || store.bindings.calendarId).tasks.push(task);

  const groups = new Map<string, { title?: string; lists: List[] }>();
  const showEmpty = !history && !searching;
  for (const list of lists.values()) {
    if (!showEmpty && !list.tasks.length) continue;
    const title = list.calendar?.group;
    const key = title
      ? JSON.stringify([list.calendar?.source || list.calendar?.sourceTitle, title])
      : '';
    if (!groups.has(key)) groups.set(key, { title: title || undefined, lists: [] });
    groups.get(key)!.lists.push(list);
  }
  function renderList({ id, calendar, tasks }: List) {
    const title = calendar?.title ?? (id ? tr('列表信息暂缺') : tr('本地任务'));
    const sections = calendar?.sections ?? [];
    const members = new Map(sections.map((section) => [section.id, [] as Task[]]));
    const unsectioned: Task[] = [];
    for (const task of tasks) {
      const sectionId = task.remote && store.appleSections?.[task.remote.id];
      const bucket = sectionId ? members.get(sectionId) : undefined;
      (bucket ?? unsectioned).push(task);
    }
    return (
      <Branch
        key={id}
        title={title}
        level="list"
        reveal={searching || addingTo === id}
        busy={busy}
        add={!history && calendarWritable(store, id) ? (origin) => startAdd(id, origin) : undefined}
      >
        {renderRows(unsectioned, title)}
        {addingTo === id && addForm}
        {sections.map((section) => {
          const rows = members.get(section.id)!;
          return (
            (showEmpty || rows.length > 0) && (
              <Branch
                key={section.id}
                title={section.title}
                level="section"
                reveal={searching}
                description={
                  store.appleSectionsFresh === false ? tr('上次读取的分区归属') : undefined
                }
              >
                {renderRows(rows, section.title)}
              </Branch>
            )
          );
        })}
      </Branch>
    );
  }
  return (
    <>
      {!tasks.length && !addingTo && (
        <div className={`task-list-empty${groups.size ? '' : ' centered'}`} role="status">
          {tr(searching ? '没有匹配的任务' : history ? '暂无已完成任务' : '暂无待办')}
        </div>
      )}
      {Array.from(groups, ([key, group]) =>
        group.title ? (
          <Branch
            key={key}
            title={group.title}
            level="group"
            reveal={searching || group.lists.some((list) => list.id === addingTo)}
          >
            {group.lists.map(renderList)}
          </Branch>
        ) : (
          group.lists.map(renderList)
        ),
      )}
    </>
  );
}
