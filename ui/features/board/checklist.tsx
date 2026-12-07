/* [INPUT]: 当前列表的有序任务、Apple 分区、子任务折叠状态、保存命令、详情入口、新建草稿及空输入失焦回调。
 * [OUTPUT]: 列表内的分区与待办、Tab/Shift+Tab 缩进、完成划线/收走、图标恢复及无底板内联添加行；失败保留原任务。
 * [POS]: 同页清单的任务操作与键盘交互。
 * [PROTOCOL]: 变更时更新此头部，然后检查 AGENTS.md。 */
import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { tr } from '../../shared/i18n.js';
import { Icon } from '../../shared/icons/react';
import {
  calendarWritable,
  emptyFields,
  taskGroup,
  taskReadOnly,
  type Task,
  type TaskState,
} from './api';
import { listSections, type BoardList } from './apple-lists';
import { EditableTitle } from './editable-title';
import { Recovery } from './recovery';
import { activeTask, dragTasks } from './chat-task';
import { useComposerDrag } from '../../shared/composer-drag';

type Command = (data: Record<string, unknown>) => Promise<unknown>;
export type AddTarget = { column: string; parentId?: string | null; calendarId?: string };
const reducedMotion = () => matchMedia('(prefers-reduced-motion: reduce)').matches;

export function Checklist({
  tasks,
  store,
  list,
  history,
  canDrag,
  busy,
  inflight,
  command,
  writeBlocked,
  edit,
  title,
  adding,
  addTarget,
  searching,
  isTaskCollapsed,
  onToggleTaskCollapse,
  onStartSubtaskAdd,
  onIndent,
  onOutdent,
  setTitle,
  dismissEmpty,
  finishAdding,
  focusFallback,
  setSettling,
}: {
  tasks: Task[];
  store: TaskState['store'];
  list: BoardList;
  history: boolean;
  canDrag: boolean;
  busy: boolean;
  inflight?: string;
  command: Command;
  writeBlocked: boolean;
  edit: (task: Task) => void;
  title: string;
  adding: boolean;
  addTarget: AddTarget;
  searching: boolean;
  isTaskCollapsed: (id: string) => boolean;
  onToggleTaskCollapse: (id: string) => void;
  onStartSubtaskAdd: (task: Task, origin: HTMLButtonElement | null) => void;
  onIndent: (task: Task, parent: Task) => Promise<boolean>;
  onOutdent: (task: Task) => Promise<boolean>;
  setTitle: (title: string) => void;
  dismissEmpty: () => void;
  finishAdding: () => void;
  focusFallback: () => void;
  setSettling: (busy: boolean) => void;
}) {
  const bindDrag = useComposerDrag();
  const [collapsedSections, setCollapsedSections] = useState<string[]>([]);
  const [collapsedResults, setCollapsedResults] = useState<string[]>([]);
  useEffect(() => {
    if (!searching) setCollapsedResults([]);
  }, [searching]);
  const canCreate = !store.bindings.allLists || calendarWritable(store, list.id);
  const root = useRef<HTMLDivElement>(null);
  const addForm = useRef<HTMLFormElement>(null);
  const wasAdding = useRef(adding);
  const [finishing, setFinishing] = useState<Task | null>(null);
  const [composing, setComposing] = useState(false);
  const alive = useRef(true),
    locked = useRef(false),
    animations = useRef(new Set<Animation>());
  const positions = useRef<Map<string, number> | null>(null);
  const focusNext = useRef<{ index: number; origin: Element | null } | null>(null);
  const restoreTitleFocus = useRef<string | null>(null);
  useEffect(() => {
    alive.current = true;
    return () => {
      alive.current = false;
      setSettling(false);
      animations.current.forEach((animation) => animation.cancel());
      animations.current.clear();
    };
  }, []);
  useLayoutEffect(() => {
    const form = addForm.current;
    const opened = !wasAdding.current && adding;
    wasAdding.current = adding;
    if (
      !opened ||
      !form ||
      reducedMotion() ||
      document.documentElement.dataset.settingsReducedMotion === 'true' ||
      document.documentElement.dataset.settingsInput === 'keyboard'
    )
      return;
    const animation = form.animate(
      [
        { opacity: 0, transform: 'translateY(-3px)' },
        { opacity: 1, transform: 'none' },
      ],
      { duration: 170, easing: 'cubic-bezier(0.22, 1, 0.36, 1)' },
    );
    animations.current.add(animation);
    const cleanup = () => {
      animation.cancel();
      animations.current.delete(animation);
    };
    const media = matchMedia('(prefers-reduced-motion: reduce)');
    media.addEventListener('change', cleanup);
    window.addEventListener('settings-motion-change', cleanup);
    window.addEventListener('keydown', cleanup, true);
    animation.addEventListener('finish', () => animations.current.delete(animation), {
      once: true,
    });
    return () => {
      cleanup();
      media.removeEventListener('change', cleanup);
      window.removeEventListener('settings-motion-change', cleanup);
      window.removeEventListener('keydown', cleanup, true);
    };
  }, [adding, addTarget.column, addTarget.parentId, addTarget.calendarId]);

  const rows = tasks.filter(
    (task) => task.id === finishing?.id || (taskGroup(task) === 'done') === history,
  );
  if (finishing && !rows.some((task) => task.id === finishing.id)) rows.push(finishing);

  function capture() {
    positions.current = new Map(
      [...(root.current?.querySelectorAll<HTMLElement>('[data-list-task]') || [])].map((node) => [
        node.dataset.listTask!,
        node.getBoundingClientRect().top,
      ]),
    );
  }
  function animate(node: HTMLElement, frames: Keyframe[], duration: number) {
    const animation = node.animate(frames, {
      duration,
      easing: 'cubic-bezier(.16,1,.3,1)',
      fill: 'both',
    });
    animations.current.add(animation);
    return animation.finished
      .catch(() => {})
      .finally(() => {
        animation.cancel();
        animations.current.delete(animation);
      });
  }
  useLayoutEffect(() => {
    const previous = positions.current;
    positions.current = null;
    if (previous && !reducedMotion())
      root.current?.querySelectorAll<HTMLElement>('[data-list-task]').forEach((node) => {
        const before = previous.get(node.dataset.listTask!);
        const delta = before === undefined ? 0 : before - node.getBoundingClientRect().top;
        if (delta)
          void animate(node, [{ transform: `translateY(${delta}px)` }, { transform: 'none' }], 220);
      });
    if (restoreTitleFocus.current) {
      const targetId = restoreTitleFocus.current;
      restoreTitleFocus.current = null;
      const target = root.current?.querySelector<HTMLButtonElement>(
        `[data-list-task="${CSS.escape(targetId)}"] > .task-list-row > .task-list-title`,
      );
      target?.focus({ preventScroll: true });
    }
    if (focusNext.current !== null) {
      const { index, origin } = focusNext.current;
      focusNext.current = null;
      if (!mayRestoreFocus(origin)) return;
      const buttons = root.current?.querySelectorAll<HTMLButtonElement>('.task-list-toggle');
      const target =
        buttons?.[Math.min(index, buttons.length - 1)] ||
        root.current?.querySelector<HTMLInputElement>('.task-list-add input');
      if (target) target.focus({ preventScroll: true });
      else focusFallback();
    }
  });
  function mayRestoreFocus(origin: Element | null) {
    const document = root.current?.ownerDocument;
    let active = document?.activeElement;
    while (active?.shadowRoot?.activeElement) active = active.shadowRoot.activeElement;
    const host = (root.current?.getRootNode() as ShadowRoot)?.host;
    // A delayed save must not pull focus back after the user starts another action.
    return !active || active === origin || active === document?.body || active === host;
  }
  function continueFocus(index: number, origin: Element | null) {
    if ((searching || history || (store.bindings.allLists && !adding)) && rows.length === 1) {
      // The board removes this list when its last matching task leaves.
      if (mayRestoreFocus(origin)) focusFallback();
    } else focusNext.current = { index, origin };
  }
  async function toggle(task: Task, node: HTMLElement) {
    if (busy || locked.current) return;
    locked.current = true;
    const completing = !history,
      started = performance.now();
    const active = (node.getRootNode() as Document | ShadowRoot).activeElement;
    const renderedIds = [
      ...(root.current?.querySelectorAll<HTMLElement>('[data-list-task]') || []),
    ].map((item) => item.dataset.listTask);
    const index = Math.max(0, renderedIds.indexOf(task.id));
    const moveFocus = !!active && node.contains(active);
    setFinishing(task);
    setSettling(true);
    // 与动效并行保存；仅确认成功才收走，重复/冲突提醒保持原有后端保护。
    const result = await command({
      op: 'update',
      id: task.id,
      expectedTask: task,
      fields: { ...task.fields, completed: completing },
      archived: false,
    });
    if (!alive.current) return;
    if (result && completing && !reducedMotion()) {
      const wait = Math.max(0, 280 - (performance.now() - started));
      if (wait) await new Promise((resolve) => setTimeout(resolve, wait));
      if (alive.current && node.isConnected)
        await animate(
          node,
          [
            { opacity: 1, clipPath: 'inset(0)' },
            { opacity: 0, clipPath: 'inset(0 0 0 100%)' },
          ],
          180,
        );
    }
    if (!alive.current) return;
    if (result) {
      capture();
      if (moveFocus) continueFocus(index, active);
    }
    locked.current = false;
    setFinishing(null);
    setSettling(false);
  }
  async function handleIndent(task: Task, parent: Task) {
    if (busy || locked.current) return;
    locked.current = true;
    setSettling(true);
    capture();
    const ok = await onIndent(task, parent);
    if (!alive.current) return;
    locked.current = false;
    setSettling(false);
    if (ok) restoreTitleFocus.current = task.id;
  }
  async function handleOutdent(task: Task) {
    if (busy || locked.current) return;
    locked.current = true;
    setSettling(true);
    capture();
    const ok = await onOutdent(task);
    if (!alive.current) return;
    locked.current = false;
    setSettling(false);
    if (ok) restoreTitleFocus.current = task.id;
  }

  function renderAddForm(target: AddTarget, isSubtask = false) {
    const label = tr(isSubtask ? '添加子任务' : '添加待办');
    const hasText = !!title.trim();
    return (
      <form
        ref={addForm}
        className={`task-list-add${isSubtask ? ' task-list-add-subtask' : ''}`}
        onSubmit={(event) => {
          event.preventDefault();
          if (busy || writeBlocked || finishing || composing || !title.trim()) return;
          void command({
            op: 'create',
            fields: {
              ...emptyFields(),
              title: title.trim(),
              column: target.column === 'done' ? 'todo' : target.column,
              parentId: target.parentId ?? null,
              ...(target.calendarId ? { calendarId: target.calendarId } : {}),
            },
          }).then((result) => {
            if (result) finishAdding();
          });
        }}
      >
        {hasText ? (
          <button
            type="submit"
            className="task-list-add-icon"
            aria-label={tr('保存待办')}
            title={tr('保存待办')}
            disabled={busy || writeBlocked || !!finishing || composing}
          >
            <Icon name="check" />
          </button>
        ) : (
          <span className="task-list-add-icon" aria-hidden="true" />
        )}
        <input
          autoFocus
          aria-label={label}
          placeholder={label}
          maxLength={1000}
          value={title}
          data-editing={!!title.trim() || composing}
          disabled={busy || !!finishing}
          onChange={(event) => setTitle(event.target.value)}
          onCompositionStart={() => setComposing(true)}
          onCompositionEnd={() => setComposing(false)}
          onBlur={(event) => {
            setComposing(false);
            if (
              !title.trim() &&
              !composing &&
              !event.currentTarget.form?.contains(event.relatedTarget)
            )
              dismissEmpty();
          }}
          onKeyDown={(event) => {
            if (composing || event.nativeEvent.isComposing || event.nativeEvent.keyCode === 229) {
              if (event.key === 'Enter') event.preventDefault();
              return;
            }
            if (event.key === 'Escape') {
              event.stopPropagation();
              finishAdding();
            }
          }}
        />
      </form>
    );
  }

  function renderTaskRow(
    task: Task,
    options: {
      level: 2 | 3;
      subtasks?: Task[];
      prevRoot?: Task;
      hasChildrenInStore?: boolean;
    },
  ) {
    const completing = !history && finishing?.id === task.id;
    const completed = history || completing;
    const calendarReadOnly = taskReadOnly(task, store);
    const readonly =
      calendarReadOnly ||
      busy ||
      !!finishing ||
      inflight === task.id ||
      writeBlocked ||
      task.remoteMissing ||
      !!task.conflict ||
      !!task.remote?.recurring;
    const subtasks = options.subtasks ?? [];
    const hasSubtasks = subtasks.length > 0;
    const addingChildHere =
      !history &&
      adding &&
      options.level === 2 &&
      !task.fields.parentId &&
      addTarget.parentId === task.id;
    const taskCollapsed = !searching && !addingChildHere && isTaskCollapsed(task.id);
    const canBeParent = !history && options.level === 2 && !task.fields.parentId;
    const canIndent =
      !history &&
      !readonly &&
      options.level === 2 &&
      !task.fields.parentId &&
      !options.hasChildrenInStore &&
      !!options.prevRoot;
    const canOutdent = !history && !readonly && !!task.fields.parentId;

    return (
      <li
        key={task.id}
        data-list-task={task.id}
        data-level={options.level}
        data-completing={completing || undefined}
        data-completed={completed || undefined}
      >
        <div className="task-list-row">
          <button
            type="button"
            className="task-list-toggle"
            role="checkbox"
            aria-checked={completed}
            aria-label={tr(history ? '恢复任务：{{value1}}' : '完成任务：{{value1}}', {
              value1: task.fields.title,
            })}
            title={
              calendarReadOnly
                ? tr('提醒事项列表只读')
                : task.remote?.recurring
                  ? tr('重复提醒请在 Apple 提醒事项中编辑，本地只读')
                  : history
                    ? tr('恢复任务')
                    : undefined
            }
            disabled={readonly}
            onClick={(event) => void toggle(task, event.currentTarget.closest('li')!)}
          >
            <span className="task-list-circle">{completed && <Icon name="check" />}</span>
          </button>
          <EditableTitle
            title={task.fields.title}
            rename={
              !readonly && !history
                ? (title) =>
                    command({
                      op: 'update',
                      id: task.id,
                      expectedTask: task,
                      fields: { ...task.fields, title },
                    })
                : undefined
            }
            actions={[
              { label: tr('任务详情'), run: () => edit(task) },
              ...(canBeParent && canCreate && !readonly
                ? [
                    {
                      label: tr('添加子任务'),
                      run: (origin: HTMLButtonElement) => onStartSubtaskAdd(task, origin),
                    },
                  ]
                : []),
            ]}
          >
            {(bindings, start) => (
              <button
                {...bindings}
                type="button"
                className="task-list-title"
                {...dragTasks(
                  bindDrag,
                  task.fields.title,
                  () => [
                    task,
                    ...(options.level === 2
                      ? list.tasks.filter((child) => child.fields.parentId === task.id)
                      : []),
                  ],
                  canDrag && !busy && !finishing && activeTask(task),
                )}
                disabled={busy || !!finishing}
                onClick={start ?? (() => edit(task))}
                onKeyDown={(event) => {
                  bindings.onKeyDown?.(event);
                  if (event.key !== 'Tab' || event.ctrlKey || event.metaKey || event.altKey) return;
                  if (event.shiftKey && canOutdent) {
                    event.preventDefault();
                    void handleOutdent(task);
                  } else if (!event.shiftKey && canIndent && options.prevRoot) {
                    event.preventDefault();
                    void handleIndent(task, options.prevRoot);
                  }
                }}
              >
                <span>{task.fields.title}</span>
              </button>
            )}
          </EditableTitle>
          {!history && hasSubtasks && (
            <button
              type="button"
              className="task-list-subtasks-toggle"
              disabled={busy || !!finishing}
              aria-expanded={!taskCollapsed}
              aria-label={tr(taskCollapsed ? '展开子任务：{{value1}}' : '收起子任务：{{value1}}', {
                value1: task.fields.title,
              })}
              title={tr(taskCollapsed ? '展开子任务' : '收起子任务')}
              onClick={() => onToggleTaskCollapse(task.id)}
            >
              <Icon name={taskCollapsed ? 'chevron-right' : 'chevron-down'} />
              <span>{subtasks.length}</span>
            </button>
          )}
        </div>
        {(task.conflict || task.remoteMissing) && (
          <Recovery
            task={task}
            busy={busy || writeBlocked || inflight === task.id}
            calendarReadOnly={calendarReadOnly}
            command={command}
          />
        )}
        {!history && ((hasSubtasks && !taskCollapsed) || addingChildHere) && (
          <ul
            className="task-list-subtasks"
            aria-label={tr('子任务：{{value1}}', { value1: task.fields.title })}
          >
            {subtasks.map((sub) => renderTaskRow(sub, { level: 3 }))}
            {addingChildHere && (
              <li className="task-list-add-item">{renderAddForm(addTarget, true)}</li>
            )}
          </ul>
        )}
      </li>
    );
  }

  const activeParentIds = new Set(
    store.tasks.filter((t) => !t.archived && t.fields.parentId).map((t) => t.fields.parentId!),
  );
  function renderRows(colTasks: Task[], label: string) {
    if (!colTasks.length) return null;
    if (history)
      return (
        <ul className="task-list-rows" aria-label={label}>
          {colTasks.map((task) => renderTaskRow(task, { level: 2 }))}
        </ul>
      );
    const rootParentIds = new Set(
      colTasks.filter((task) => !task.fields.parentId).map((task) => task.id),
    );
    const childrenMap = new Map<string, Task[]>();
    const rootTasks: Task[] = [];
    for (const task of colTasks) {
      if (task.fields.parentId && rootParentIds.has(task.fields.parentId)) {
        const list = childrenMap.get(task.fields.parentId);
        if (list) list.push(task);
        else childrenMap.set(task.fields.parentId, [task]);
      } else {
        rootTasks.push(task);
      }
    }
    let previous: Task | undefined;
    return (
      <ul className="task-list-rows" aria-label={label}>
        {rootTasks.map((task) => {
          const prevRoot = previous;
          if (!task.fields.parentId && !taskReadOnly(task, store)) previous = task;
          return renderTaskRow(task, {
            level: 2,
            subtasks: childrenMap.get(task.id),
            prevRoot,
            hasChildrenInStore: activeParentIds.has(task.id),
          });
        })}
      </ul>
    );
  }

  const { sections, unsectioned } = listSections(list, store, rows);
  const fullSections = canDrag && searching ? listSections(list, store, list.tasks).sections : null;
  return (
    <div ref={root} data-busy={busy || !!finishing || undefined}>
      {renderRows(unsectioned, list.title)}
      {!history && adding && !addTarget.parentId && renderAddForm(addTarget)}
      {sections.map((section) => {
        if (!section.tasks.length) return null;
        const expanded = !(searching ? collapsedResults : collapsedSections).includes(section.id);
        return (
          <section className="task-group" key={section.id} aria-label={section.title}>
            <button
              type="button"
              className="task-group-toggle"
              {...dragTasks(
                bindDrag,
                section.title,
                fullSections?.find(({ id }) => id === section.id)?.tasks ?? section.tasks,
                canDrag && section.tasks.some(activeTask),
              )}
              aria-expanded={expanded}
              title={store.appleSectionsFresh === false ? tr('上次读取的分区归属') : undefined}
              onClick={() =>
                (searching ? setCollapsedResults : setCollapsedSections)((ids) =>
                  expanded ? [...ids, section.id] : ids.filter((id) => id !== section.id),
                )
              }
            >
              <Icon
                name={expanded ? 'chevron-down' : 'chevron-right'}
                className="task-group-chevron"
              />
              <span className="task-group-title">{section.title}</span>
            </button>
            {expanded && renderRows(section.tasks, section.title)}
          </section>
        );
      })}
    </div>
  );
}
