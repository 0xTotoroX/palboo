/* [INPUT]: 当前列表的有序任务、临时多选、Apple 分区及原地新增目标、子任务折叠状态、保存命令、详情入口、新建草稿及空输入失焦回调。
 * [OUTPUT]: 分区图标收放、当前分区路径、单击编辑与双击进入、行尾子任务收放、连续图文录入、同级排序、标题编辑与录入层级变更、实心圆完成和恢复。
 * [POS]: 同页清单的任务操作与键盘交互。
 * [PROTOCOL]: 变更时更新此头部，然后检查 AGENTS.md。 */
import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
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
import { catalogRequestId, TaskFold, Trail, type Crumb } from './outline';
import { EditableTitle } from './editable-title';
import { ImageProgress, usePastedImages } from './pasted-images';
import { nativeList, imageIds, moveActions, parentCommand } from './native-tasks';
import { Recovery } from './recovery';
import { activeTask, dragTasks } from './chat-task';
import type { TaskSelection } from './task-selection';
import { useComposerDrag } from '../../shared/composer-drag';

type Command = (data: Record<string, unknown>) => Promise<unknown>;
export type AddTarget = {
  column: string;
  parentId?: string | null;
  calendarId?: string;
  sectionId?: string;
  imageKey?: string;
  sectionRequest?: string;
};
const reducedMotion = () => matchMedia('(prefers-reduced-motion: reduce)').matches;

export function Checklist({
  tasks,
  taskSelection,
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
  sectionEditable,
  saveSection,
  focusSection,
  sectionPath,
  enterSection,
  sectionFolded,
  foldSection,
  retarget,
  focusRoot,
  toggleSectionAdd,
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
  taskSelection: TaskSelection;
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
  sectionEditable: boolean;
  saveSection: (id: string, name: string) => Promise<unknown>;
  focusSection?: string;
  sectionPath?: Crumb[];
  enterSection: (id: string) => void;
  sectionFolded: (id: string) => boolean;
  foldSection: (id: string, closed: boolean) => void;
  retarget: (target: Partial<AddTarget> & { title?: string }) => void;
  focusRoot?: Task;
  toggleSectionAdd: (section: string, origin: HTMLButtonElement) => void;
  searching: boolean;
  isTaskCollapsed: (id: string) => boolean;
  onToggleTaskCollapse: (id: string) => void;
  onStartSubtaskAdd: (task: Task, origin: HTMLButtonElement | null) => void;
  onIndent: (task: Task, parent: Task, title?: string) => Promise<boolean>;
  onOutdent: (task: Task, title?: string) => Promise<boolean>;
  setTitle: (title: string) => void;
  dismissEmpty: () => void;
  finishAdding: (more?: boolean) => void;
  focusFallback: () => void;
  setSettling: (busy: boolean) => void;
}) {
  const bindDrag = useComposerDrag();

  const saveNext = useRef(false);
  const submitting = useRef(false);
  const addField = useRef<HTMLInputElement | null>(null);
  const [collapsedResults, setCollapsedResults] = useState<string[]>([]);
  useEffect(() => {
    if (!searching) setCollapsedResults([]);
  }, [searching]);
  const canCreate = !store.bindings.allLists || calendarWritable(store, list.id);
  const root = useRef<HTMLDivElement>(null);
  const addForm = useRef<HTMLFormElement>(null);
  const focusAfterExpand = useRef<{ field: HTMLInputElement; origin: Element | null } | null>(null);
  const mountAddField = useCallback((field: HTMLInputElement | null) => {
    addField.current = field;
    // Expanding a collapsed parent can mount the new field while the save still disables it.
    focusAfterExpand.current = field?.disabled
      ? { field, origin: (field.getRootNode() as Document | ShadowRoot).activeElement }
      : null;
  }, []);
  const pictures = usePastedImages(
    addTarget.imageKey ??
      JSON.stringify([list.id, addTarget.calendarId, addTarget.parentId, addTarget.sectionId]),
    store.syncEnabled && store.inlineImagesEnabled === true,
  );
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
  }, [adding, addTarget.column, addTarget.parentId, addTarget.calendarId, addTarget.sectionId]);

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
    const waiting = focusAfterExpand.current;
    if (waiting && !waiting.field.disabled) {
      focusAfterExpand.current = null;
      if (mayRestoreFocus(waiting.origin)) waiting.field.focus();
    }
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
  async function handleIndent(task: Task, parent: Task, title?: string) {
    if (busy || locked.current) return;
    locked.current = true;
    setSettling(true);
    capture();
    const ok = await onIndent(task, parent, title);
    if (!alive.current) return;
    locked.current = false;
    setSettling(false);
    if (ok) restoreTitleFocus.current = task.id;
    return ok;
  }
  async function handleOutdent(task: Task, title?: string) {
    if (busy || locked.current) return;
    locked.current = true;
    setSettling(true);
    capture();
    const ok = await onOutdent(task, title);
    if (!alive.current) return;
    locked.current = false;
    setSettling(false);
    if (ok) restoreTitleFocus.current = task.id;
    return ok;
  }

  function renderAddForm(target: AddTarget, isSubtask = false) {
    const canSection =
      sectionEditable && !target.parentId && !target.sectionId && !pictures.hasImages;
    const creating = target.sectionRequest;
    const label = tr(creating ? '新建分区' : isSubtask ? '添加子任务' : '添加待办');
    function switchType(section: boolean) {
      retarget({ sectionRequest: section ? catalogRequestId() : undefined });
      addField.current?.focus();
    }
    function indent(out: boolean) {
      if (creating || focusRoot || busy || writeBlocked || submitting.current || pictures.loading)
        return false;
      if (out && target.parentId) {
        const sectionId = sections.find((s) => s.tasks.some((t) => t.id === target.parentId))?.id;
        retarget({ parentId: null, sectionId });
        return true;
      }
      if (out || isSubtask) return false;
      const peers = target.sectionId
        ? sections.find((s) => s.id === target.sectionId)?.tasks
        : unsectioned;
      const parent = peers?.filter((t) => !t.fields.parentId).at(-1);
      if (
        !parent ||
        taskReadOnly(parent, store) ||
        parent.fields.completed ||
        parent.deleteRequested ||
        parent.conflict ||
        parent.remote?.recurring ||
        parent.remoteMissing
      )
        return false;
      retarget({
        parentId: parent.id,
        sectionId: undefined,
        column: parent.fields.column === 'waiting' ? 'todo' : parent.fields.column,
      });
      return true;
    }
    const hasText = !!title.trim();
    return (
      <form
        ref={addForm}
        className={`task-list-add${isSubtask ? ' task-list-add-subtask' : ''}`}
        onSubmit={(event) => {
          event.preventDefault();
          if (busy || writeBlocked || finishing || composing || !title.trim() || submitting.current)
            return;
          const more = saveNext.current;
          saveNext.current = false;
          submitting.current = true;
          if (creating) {
            if (!canSection) {
              submitting.current = false;
              return;
            }
            void saveSection(creating, title.trim())
              .then((ok) => {
                if (!ok) addField.current?.focus();
              })
              .finally(() => {
                submitting.current = false;
              });
            return;
          }
          void pictures
            .submit((pastedImages) =>
              command({
                op: 'create',
                ...(target.sectionId && { sectionId: target.sectionId }),
                ...(pastedImages.length > 0 && { pastedImages }),
                // A just-created parent may still be waiting for its Apple ID. The service
                // checks actual support and both identities before linking the new child.
                ...(isSubtask && store.syncEnabled && { nativeParent: true }),
                fields: {
                  ...emptyFields(),
                  title: title.trim(),
                  column: target.column === 'done' ? 'todo' : target.column,
                  parentId: target.parentId ?? null,
                  ...(target.calendarId ? { calendarId: target.calendarId } : {}),
                },
              }),
            )
            .then((result) => {
              if (result) finishAdding(more);
              if ((more || !result) && addField.current && mayRestoreFocus(addField.current)) {
                if (addField.current.disabled)
                  focusAfterExpand.current = { field: addField.current, origin: addField.current };
                else addField.current.focus();
              }
            })
            .finally(() => {
              submitting.current = false;
            });
        }}
      >
        {hasText ? (
          <button
            type="submit"
            className="task-list-add-icon"
            aria-label={tr('保存待办')}
            title={tr('保存待办')}
            disabled={busy || writeBlocked || !!finishing || composing || pictures.loading}
          >
            <Icon name="check" />
          </button>
        ) : (
          <span className="task-list-add-icon" aria-hidden="true" />
        )}
        <input
          ref={mountAddField}
          autoFocus
          aria-label={label}
          placeholder={label}
          maxLength={creating ? 100 : 1000}
          value={title}
          data-editing={!!title.trim() || composing || pictures.hasImages}
          disabled={busy || !!finishing}
          readOnly={pictures.loading}
          onPaste={creating ? undefined : pictures.paste}
          onChange={(event) => {
            if (canSection && !creating && event.target.value === '## ') {
              retarget({ title: '', sectionRequest: catalogRequestId() });
            } else setTitle(event.target.value);
          }}
          onCompositionStart={() => setComposing(true)}
          onCompositionEnd={() => setComposing(false)}
          onBlur={(event) => {
            setComposing(false);
            if (
              !title.trim() &&
              !pictures.hasImages &&
              !composing &&
              !(
                event.relatedTarget instanceof Element &&
                event.relatedTarget.closest(
                  '.task-list-action,.board-section-add,.board-catalog-add',
                )
              ) &&
              !event.currentTarget.form?.contains(event.relatedTarget)
            )
              dismissEmpty();
          }}
          onKeyDown={(event) => {
            if (composing || event.nativeEvent.isComposing || event.nativeEvent.keyCode === 229) {
              if (event.key === 'Enter') event.preventDefault();
              return;
            }
            if (
              event.key === 'Tab' &&
              !event.ctrlKey &&
              !event.altKey &&
              !event.metaKey &&
              indent(event.shiftKey)
            ) {
              event.preventDefault();
              event.stopPropagation();
              return;
            }
            if (event.key === 'Enter') {
              event.preventDefault();
              event.stopPropagation();
              if (submitting.current || pictures.loading || busy) return;
              if (!title.trim()) {
                if (!pictures.hasImages) finishAdding();
                return;
              }
              saveNext.current = !(event.metaKey || event.ctrlKey);
              event.currentTarget.form?.requestSubmit();
              return;
            }
            if (event.key === 'Escape') {
              event.stopPropagation();
              if (submitting.current) return;
              if (pictures.loading) return;
              pictures.clear();
              finishAdding();
            }
          }}
        />
        {canSection && (
          <button
            className="task-change-kind"
            type="button"
            disabled={busy || writeBlocked || title.length > 100}
            onMouseDown={(e) => e.preventDefault()}
            onClick={() => switchType(!creating)}
          >
            {tr(creating ? '转为待办' : '转为分区')}
          </button>
        )}
        {pictures.tray}
      </form>
    );
  }

  function renderTaskRow(
    task: Task,
    options: {
      level: 2 | 3;
      subtasks?: Task[];
      prevRoot?: Task;
      above?: Task;
      below?: Task;
      hasChildrenInStore?: boolean;
    },
  ) {
    const completing = !history && finishing?.id === task.id;
    const completed = history || completing;
    const draggable = canDrag && !busy && !finishing && activeTask(task);
    const selected = draggable ? taskSelection.ids?.has(task.id) : undefined;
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
    const resultKey = 'task:' + task.id;
    const taskCollapsed =
      !addingChildHere &&
      (searching ? collapsedResults.includes(resultKey) : isTaskCollapsed(task.id));
    const canAddChild =
      !history &&
      options.level === 2 &&
      !task.fields.parentId &&
      canCreate &&
      !list.unavailable &&
      !calendarReadOnly &&
      !task.remoteMissing &&
      !task.conflict &&
      !task.remote?.recurring &&
      !task.deleteRequested &&
      !completed;
    const canIndent =
      !searching &&
      !history &&
      !readonly &&
      options.level === 2 &&
      !task.fields.parentId &&
      !options.hasChildrenInStore &&
      !!options.prevRoot;
    const canOutdent = !searching && !history && !readonly && !!task.fields.parentId;
    const images = imageIds(store, task);
    const pendingSection = store.pendingSections?.[task.id];
    const moves =
      history || readonly || searching
        ? []
        : moveActions(store, task, options.above, options.below, command);
    const localParent =
      task.fields.parentId && list.tasks.find((t) => t.id === task.fields.parentId);
    const nativeParent =
      task.remote && nativeList(store, task)?.parents?.[task.remote.id.toLowerCase()];
    const link = localParent && nativeParent === '' && parentCommand(store, task, localParent);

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
            <span className="task-list-circle" aria-hidden="true" />
          </button>
          <EditableTitle
            title={task.fields.title}
            pasteImages={
              !history &&
              !readonly &&
              !!images &&
              nativeList(store, task)?.canAdd === true &&
              !store.pendingImages?.[task.id]
            }
            rename={
              !readonly && !history
                ? (title, pastedImages) =>
                    command({
                      op: 'update',
                      ...(pastedImages?.length && { pastedImages, expectedImages: images }),
                      id: task.id,
                      expectedTask: task,
                      fields: { ...task.fields, title },
                    })
                : undefined
            }
            indent={
              canIndent && options.prevRoot
                ? (title) => handleIndent(task, options.prevRoot!, title)
                : undefined
            }
            outdent={canOutdent ? (title) => handleOutdent(task, title) : undefined}
            focus={() => edit(task)}
          >
            {(bindings) => (
              <button
                {...bindings}
                type="button"
                className="task-list-title"
                data-indent={canIndent ? options.prevRoot?.id : undefined}
                data-outdent={canOutdent || undefined}
                draggable={draggable && !readonly && !searching}
                aria-pressed={selected}
                {...dragTasks(
                  bindDrag,
                  store,
                  draggable,
                  selected
                    ? taskSelection.selectedLists
                    : () => {
                        const children =
                          options.level === 2
                            ? list.tasks.filter((child) => child.fields.parentId === task.id)
                            : [];
                        return [{ list, tasks: [task, ...children] }];
                      },
                )}
                disabled={busy || !!finishing}
                onMouseDown={(event) => {
                  if (event.shiftKey && event.currentTarget.draggable) event.preventDefault();
                }}
                onClick={(event) => {
                  if (taskSelection.select(event, task.id)) return;
                  bindings.onClick?.(event);
                }}
                onKeyDown={(event) => {
                  bindings.onKeyDown?.(event);
                  if (event.altKey && ['ArrowUp', 'ArrowDown'].includes(event.key)) {
                    const move = moves.find(
                      (m) => m.label === tr(event.key === 'ArrowUp' ? '上移待办' : '下移待办'),
                    );
                    if (move) {
                      event.preventDefault();
                      move.run();
                    }
                  }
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
          {!history && !!images?.length && (
            <span className="task-row-counts">
              {!!images?.length && (
                <button
                  type="button"
                  className="task-photo-indicator"
                  aria-label={tr('图片附件') + ' ' + images.length}
                  onClick={() => edit(task)}
                >
                  <Icon name="task-photo" />
                </button>
              )}
            </span>
          )}
          {!history && hasSubtasks && (
            <TaskFold
              title={task.fields.title}
              collapsed={taskCollapsed}
              disabled={busy || !!finishing}
              toggle={() => {
                if (searching)
                  setCollapsedResults((ids) =>
                    taskCollapsed ? ids.filter((id) => id !== resultKey) : [...ids, resultKey],
                  );
                else onToggleTaskCollapse(task.id);
              }}
            />
          )}
          {canAddChild && (
            <button
              type="button"
              className="task-list-action task-list-subtask-add"
              disabled={readonly}
              title={tr('添加子任务')}
              aria-label={tr('添加子任务：{{value1}}', { value1: task.fields.title })}
              aria-expanded={addingChildHere}
              onMouseDown={(event) => {
                if (addingChildHere) event.preventDefault();
              }}
              onClick={(event) => onStartSubtaskAdd(task, event.currentTarget)}
            >
              <Icon name="plus" />
            </button>
          )}
        </div>
        {link && !history && !readonly && (
          <button type="button" className="task-link-parent" onClick={() => void command(link)}>
            {tr('同步本地父项到提醒事项')}
          </button>
        )}
        {(task.conflict || task.remoteMissing) && (
          <Recovery
            task={task}
            busy={busy || writeBlocked || inflight === task.id}
            calendarReadOnly={calendarReadOnly}
            command={command}
          />
        )}
        {pendingSection?.review && !history && (
          <div className="task-paste-progress" role="status">
            <span>{tr('待办已保存，分区待核对')}</span>
            {(['retry', 'dismiss'] as const).map((action) => (
              <button
                key={action}
                type="button"
                disabled={busy || writeBlocked}
                onClick={() =>
                  void command({
                    op: 'reviewSection',
                    action,
                    id: task.id,
                    listId: pendingSection.listId,
                    sectionId: pendingSection.sectionId,
                  })
                }
              >
                {tr(action === 'retry' ? '重试' : '保留当前位置')}
              </button>
            ))}
          </div>
        )}
        <ImageProgress store={store} task={task} command={command} busy={busy || !!finishing} />
        {!history && ((hasSubtasks && !taskCollapsed) || addingChildHere) && (
          <ul
            className="task-list-subtasks"
            aria-label={tr('子任务：{{value1}}', { value1: task.fields.title })}
          >
            {subtasks.map((sub, i) =>
              renderTaskRow(sub, { level: 3, above: subtasks[i - 1], below: subtasks[i + 1] }),
            )}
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
        {rootTasks.map((task, i) => {
          const prevRoot = previous;
          previous =
            !task.fields.parentId &&
            !taskReadOnly(task, store) &&
            !task.remote?.recurring &&
            !task.conflict &&
            !task.remoteMissing
              ? task
              : undefined;
          return renderTaskRow(task, {
            level: 2,
            above: rootTasks[i - 1],
            below: rootTasks[i + 1],
            subtasks: childrenMap.get(task.id),
            prevRoot,
            hasChildrenInStore: activeParentIds.has(task.id),
          });
        })}
      </ul>
    );
  }

  const { sections, unsectioned } = listSections(list, store, rows);
  if (focusRoot) {
    const children = rows.filter((t) => t.fields.parentId === focusRoot.id);
    const canAdd =
      !history &&
      !focusRoot.fields.completed &&
      !focusRoot.fields.parentId &&
      canCreate &&
      !list.unavailable &&
      !taskReadOnly(focusRoot, store) &&
      !focusRoot.conflict &&
      !focusRoot.remoteMissing &&
      !focusRoot.remote?.recurring &&
      !focusRoot.deleteRequested;
    if (!canAdd && !children.length) return null;
    return (
      <div ref={root} className="task-branch-root">
        <ul className="task-list-rows">
          {children.map((sub, i) =>
            renderTaskRow(sub, { level: 3, above: children[i - 1], below: children[i + 1] }),
          )}
        </ul>
        {canAdd && adding && addTarget.parentId === focusRoot.id && renderAddForm(addTarget, true)}
      </div>
    );
  }
  const fullSections = canDrag && searching ? listSections(list, store, list.tasks).sections : null;
  return (
    <div ref={root} data-busy={busy || !!finishing || undefined}>
      {!focusSection && renderRows(unsectioned, list.title)}
      {!history &&
        adding &&
        !addTarget.parentId &&
        !focusSection &&
        !addTarget.sectionId &&
        renderAddForm(addTarget)}
      {sections.map((section) => {
        if (focusSection && focusSection !== section.id) return null;
        const active = adding && addTarget.sectionId === section.id;
        if (!section.tasks.length && !sectionEditable && !active && !focusSection) return null;
        const expanded = searching
          ? !collapsedResults.includes(section.id)
          : !sectionFolded(section.id);
        function toggleBranch() {
          if (searching)
            setCollapsedResults((ids) =>
              expanded ? [...ids, section.id] : ids.filter((id) => id !== section.id),
            );
          else foldSection(section.id, expanded);
        }
        return (
          <section
            className="task-group"
            data-section-id={section.id}
            key={section.id}
            aria-label={section.title}
          >
            <div className="task-branch-heading">
              <button
                type="button"
                className="task-section-fold"
                aria-expanded={expanded}
                disabled={!section.tasks.length}
                aria-label={tr(expanded ? '收起分区：{{title}}' : '展开分区：{{title}}', {
                  title: section.title,
                })}
                onClick={toggleBranch}
              >
                <Icon name="task-section" />
              </button>
              <Trail items={sectionPath} current={section.title}>
                <EditableTitle
                  branch
                  title={section.title}
                  focus={
                    focusSection
                      ? undefined
                      : history
                        ? toggleBranch
                        : () => enterSection(section.id)
                  }
                  rename={
                    sectionEditable && !busy && !writeBlocked && !finishing
                      ? (title) =>
                          command({
                            op: 'editHierarchy',
                            action: 'renameSection',
                            listId: list.id,
                            sectionId: section.id,
                            expectedTitle: section.title,
                            title,
                          })
                      : undefined
                  }
                >
                  {(bindings) => (
                    <button
                      type="button"
                      {...bindings}
                      className="task-group-toggle"
                      aria-current={sectionPath ? 'page' : undefined}
                      {...dragTasks(
                        bindDrag,
                        store,
                        canDrag && section.tasks.some(activeTask),
                        () => [
                          {
                            list,
                            tasks:
                              fullSections?.find(({ id }) => id === section.id)?.tasks ??
                              section.tasks,
                          },
                        ],
                      )}
                      title={
                        store.appleSectionsFresh === false
                          ? tr('上次读取的分区归属')
                          : bindings.title
                      }
                    >
                      <span className="task-group-title">{section.title}</span>
                    </button>
                  )}
                </EditableTitle>
              </Trail>
              {sectionEditable && (
                <button
                  type="button"
                  className="board-section-add"
                  disabled={busy || writeBlocked || !!finishing}
                  aria-label={tr('添加待办：{{title}}', { title: section.title })}
                  title={tr('添加待办：{{title}}', { title: section.title })}
                  aria-expanded={active && expanded}
                  onMouseDown={(event) => {
                    if (active) event.preventDefault();
                  }}
                  onClick={(event) => {
                    if (!expanded) foldSection(section.id, false);
                    if (!active || expanded) toggleSectionAdd(section.id, event.currentTarget);
                  }}
                >
                  <Icon name="plus" />
                </button>
              )}
            </div>
            {expanded && (
              <div className="task-section-children">
                {renderRows(section.tasks, section.title)}
                {active && renderAddForm(addTarget)}
              </div>
            )}
          </section>
        );
      })}
    </div>
  );
}
