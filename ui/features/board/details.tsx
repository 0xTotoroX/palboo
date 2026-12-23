import { useLocale } from '../../shared/use-locale';
import { tr } from '../../shared/i18n.js';
/* [INPUT]: Task snapshot, retained draft, active category columns, and the existing revision-checked task command.
 * [OUTPUT]: Focused task with collapsible children, parent trail and pinned save action.
 * [POS]: Focused branch. Text and attachment edits share one guarded save.
 * [PROTOCOL]: Keep board/AGENTS.md in sync. */
import { useLayoutEffect, useState, useRef, useId, type ReactNode } from 'react';
import { Icon } from '../../shared/icons/react';
import { TaskFeedback } from './notice';
import { readOnlyList, type TaskNotice } from './feedback';
import {
  columns as defaultColumns,
  columnTitle,
  dueText,
  type BoardColumn,
  type Fields,
  type Task,
} from './api';
export type TaskDraft = { task: Task; fields: Fields; open: boolean };
export function TaskDetails({
  trail,
  branch,
  addChild,
  addingChild,
  childToggle,
  pictures,
  draft,
  current,
  columns,
  busy,
  notice,
  noticeAction,
  noticeRequired,
  dismissNotice,
  writeLocked,
  calendarReadOnly,
  change,
  close,
  save,
  reload,
  remove,
  removeBoth,
}: {
  addChild?: (origin: HTMLButtonElement) => void;
  addingChild: boolean;
  childToggle?: ReactNode;
  trail: ReactNode;
  branch?: ReactNode;
  pictures?: ReactNode;
  draft: TaskDraft;
  current?: Task;
  columns?: BoardColumn[];
  busy: boolean;
  notice: TaskNotice | null;
  noticeAction?: ReactNode;
  noticeRequired: boolean;
  dismissNotice?: () => void;
  writeLocked: boolean;
  calendarReadOnly?: boolean;
  change: (fields: Fields) => void;
  close: () => void;
  save: () => void;
  reload: () => void;
  remove?: () => void;
  removeBoth?: () => void;
}) {
  useLocale();
  const fieldId = useId();
  const dialog = useRef<HTMLDialogElement>(null);
  const [expanded, setExpanded] = useState<'date' | 'time' | 'remove' | null>(null);
  const onLeave = useRef(close);
  onLeave.current = close;
  const notes = useRef<HTMLTextAreaElement>(null);
  const title = useRef<HTMLTextAreaElement>(null);
  function fitText() {
    for (const field of [title.current, notes.current]) {
      if (!field) continue;
      const scroll = field.scrollTop;
      field.style.height = 'auto';
      field.style.height = field.scrollHeight + 'px';
      field.scrollTop = scroll;
    }
  }
  useLayoutEffect(() => {
    const node = dialog.current;
    if (!node || !draft.open) return;
    const outside = (event: PointerEvent) => {
      if (event.button === 0 && !event.composedPath().includes(node)) onLeave.current();
    };
    const fit = () => {
      const box = node.getBoundingClientRect();
      const zoom = (node as HTMLElement & { currentCSSZoom?: number }).currentCSSZoom || 1;
      node.style.maxWidth = Math.max(0, (window.innerWidth - box.left) / zoom) + 'px';
      node.style.maxHeight = Math.max(0, (window.innerHeight - box.top) / zoom) + 'px';
      fitText();
    };
    fit();
    const observer = new ResizeObserver(fit);
    const escape = (event: KeyboardEvent) => {
      if (
        event.key === 'Escape' &&
        !event.defaultPrevented &&
        !event.isComposing &&
        !event.composedPath().includes(node) &&
        (event.target === document.body || event.target === document.documentElement)
      )
        onLeave.current();
    };
    window.addEventListener('resize', fit);
    window.addEventListener('keydown', escape);
    observer.observe(node);
    window.addEventListener('pointerdown', outside, true);
    return () => {
      observer.disconnect();
      window.removeEventListener('resize', fit);
      window.removeEventListener('keydown', escape);
      window.removeEventListener('pointerdown', outside, true);
    };
  }, [draft.open]);
  useLayoutEffect(() => {
    if (!draft.open) return;
    fitText();
  }, [draft.open, draft.fields.title, draft.fields.notes]);
  const changed = !!current && JSON.stringify(current) !== JSON.stringify(draft.task);
  const readonly =
    calendarReadOnly ||
    !current ||
    current.remoteMissing ||
    !!current.conflict ||
    !!current.remote?.recurring ||
    current.deleteRequested;
  const readOnlyHelp = calendarReadOnly
    ? readOnlyList
    : current?.remote?.recurring
      ? '重复提醒请在 Apple 提醒事项中编辑，本地只读'
      : current?.conflict || current?.remoteMissing
        ? '请返回清单，打开「需要处理」。'
        : '请返回清单核对同步状态。';
  const needsRecovery =
    !calendarReadOnly &&
    !current?.remote?.recurring &&
    (current?.conflict || current?.remoteMissing || current?.deleteRequested);
  const operationFeedback =
    notice && (!changed || noticeAction || !current || writeLocked) ? notice : null;
  const detailFeedback =
    draft.open &&
    (operationFeedback ? (
      <TaskFeedback notice={operationFeedback} required={noticeRequired} onDismiss={dismissNotice}>
        {noticeAction}
      </TaskFeedback>
    ) : !current ? (
      <TaskFeedback
        notice={{ text: '任务已被移除，请返回清单。草稿已保留。', failed: true }}
        required
      />
    ) : changed ? (
      <TaskFeedback notice={{ text: '任务已在其他位置更新，草稿已保留。', failed: true }}>
        <button type="button" disabled={busy} onClick={reload}>
          {tr('重新载入')}
        </button>
      </TaskFeedback>
    ) : needsRecovery ? (
      <TaskFeedback notice={{ text: readOnlyHelp }} required />
    ) : null);
  const fields = draft.fields;
  const activeColumns = (columns ?? defaultColumns)
    .filter((col) => col.id !== 'done')
    .map((col) => ({ ...col, title: columnTitle(col) }));
  const effectiveColumn =
    fields.column === 'waiting'
      ? 'todo'
      : activeColumns.some((col) => col.id === fields.column)
        ? fields.column
        : (activeColumns[0]?.id ?? 'todo');
  const date = dueText(fields.due).slice(0, 10);
  const time = fields.due?.hour == null ? '' : dueText(fields.due).slice(11);
  function updateDue(day: string, clock: string) {
    if (!day) return change({ ...fields, due: null });
    const [year, month, d] = day.split('-').map(Number);
    const [hour, minute] = clock ? clock.split(':').map(Number) : [null, null];
    change({
      ...fields,
      due: { year, month, day: d, hour, minute, timeZone: fields.due?.timeZone ?? null },
    });
  }
  const locked = busy || writeLocked || changed;
  const canRemove = remove && current && (!calendarReadOnly || current.remoteMissing);
  const canDeleteBoth = !!removeBoth && !readonly;
  function dateRow(kind: 'date' | 'time') {
    const isDate = kind === 'date';
    const value = isDate ? date : time;
    const caption = tr(isDate ? '截止日期' : '提醒时间');
    const disabled = busy || readonly || (!isDate && !date);
    const open = expanded === kind;
    const control = fieldId + '-' + kind;
    return (
      <div className="task-detail-property" data-disclosure={kind}>
        <button
          type="button"
          className="task-detail-row"
          aria-expanded={open}
          aria-controls={control}
          disabled={disabled}
          onClick={() => setExpanded(open ? null : kind)}
        >
          <Icon name={isDate ? 'task-calendar' : 'task-clock'} />
          <span>{caption}</span>
          <span className="task-detail-value">{value || tr('无')}</span>
          <Icon name={open ? 'chevron-down' : 'chevron-right'} />
        </button>
        <div id={control} className="task-detail-input" hidden={!open}>
          <input
            type={kind}
            aria-label={tr(isDate ? '截止日期' : '时间（可选）')}
            value={value}
            disabled={disabled}
            onChange={(e) =>
              isDate ? updateDue(e.target.value, time) : updateDue(date, e.target.value)
            }
          />
          {value && (
            <button
              type="button"
              disabled={disabled}
              aria-label={tr(isDate ? '清除日期' : '清除时间')}
              onClick={() => {
                if (isDate) updateDue('', '');
                else updateDue(date, '');
                setExpanded(null);
              }}
            >
              <Icon name="close" />
            </button>
          )}
        </div>
      </div>
    );
  }
  return (
    <dialog
      ref={dialog}
      className="task-details"
      aria-label={tr('任务详情')}
      open
      onKeyDown={(e) => {
        if (e.key !== 'Escape' || e.defaultPrevented || e.nativeEvent.isComposing) return;
        if (e.target instanceof Element && e.target.closest('option,select:open')) return;
        e.stopPropagation();
        if (expanded) setExpanded(null);
        else if (!busy) close();
      }}
    >
      <div
        className="task-detail-layout"
        onClickCapture={(event) => {
          if (
            expanded &&
            (event.target as Element)
              .closest('[data-disclosure]')
              ?.getAttribute('data-disclosure') !== expanded
          )
            setExpanded(null);
        }}
      >
        <header>
          <button
            type="button"
            className="task-detail-close"
            aria-label={tr('关闭任务详情')}
            disabled={busy}
            onClick={close}
          >
            <Icon name="back" />
          </button>
          {trail}
          <button
            className="primary"
            onClick={save}
            type="button"
            disabled={locked || readonly || !fields.title.trim()}
          >
            {busy ? tr('正在保存…') : tr('保存')}
          </button>
        </header>
        <div className="task-details-content" data-feedback-host>
          {detailFeedback}
          <div className="task-details-fields">
            {!operationFeedback && current && !changed && readonly && !needsRecovery && (
              <p role="status">{tr(readOnlyHelp)}</p>
            )}
            <div className="task-detail-text">
              <div className="task-root-heading">
                {childToggle}
                <textarea
                  className="task-detail-title"
                  ref={title}
                  rows={1}
                  aria-label={tr('标题')}
                  placeholder={tr('标题')}
                  autoFocus
                  required
                  maxLength={1000}
                  value={fields.title}
                  disabled={busy || readonly}
                  onKeyDown={(e) => {
                    if (
                      e.key === 'Enter' &&
                      !e.nativeEvent.isComposing &&
                      e.nativeEvent.keyCode !== 229
                    ) {
                      e.preventDefault();
                      if (!locked && !readonly && fields.title.trim()) save();
                    }
                  }}
                  onChange={(e) =>
                    change({ ...fields, title: e.target.value.replace(/[\r\n]+/g, ' ') })
                  }
                />
                {addChild && !readonly && (
                  <button
                    className="task-add-inside"
                    type="button"
                    title={tr('添加子任务')}
                    aria-label={tr('添加子任务')}
                    aria-expanded={addingChild}
                    disabled={locked}
                    onMouseDown={(e) => e.preventDefault()}
                    onClick={(e) => addChild(e.currentTarget)}
                  >
                    <Icon name="plus" />
                  </button>
                )}
              </div>
              <textarea
                ref={notes}
                className="task-detail-notes"
                aria-label={tr('备注')}
                placeholder={tr('添加备注…')}
                rows={1}
                maxLength={8000}
                value={fields.notes}
                disabled={busy || readonly}
                onChange={(e) => change({ ...fields, notes: e.target.value })}
              />
            </div>
            {draft.open && !changed && pictures}
            {branch}
            <div className="task-detail-properties">
              {activeColumns.length > 0 && (
                <label className="task-detail-row">
                  <Icon name="folder" />
                  <span>{tr('分组')}</span>
                  <select
                    data-slot="native-select"
                    aria-label={tr('分组')}
                    value={effectiveColumn}
                    disabled={busy || readonly}
                    onChange={(e) => {
                      const column = e.target.value;
                      change({
                        ...fields,
                        column,
                        ...(fields.parentId && column !== effectiveColumn
                          ? { parentId: null }
                          : {}),
                      });
                    }}
                  >
                    {activeColumns.map((col) => (
                      <option key={col.id} value={col.id}>
                        {col.title}
                      </option>
                    ))}
                  </select>
                  <Icon name="chevron-right" />
                </label>
              )}
              {dateRow('date')}
              {dateRow('time')}
              <label className="task-detail-row">
                <Icon name="task-flag" />
                <span>{tr('优先级')}</span>
                <select
                  data-slot="native-select"
                  aria-label={tr('优先级')}
                  value={fields.priority}
                  disabled={busy || readonly}
                  onChange={(e) => change({ ...fields, priority: Number(e.target.value) })}
                >
                  <option value={0}>{tr('无')}</option>
                  <option value={fields.priority > 0 && fields.priority < 5 ? fields.priority : 1}>
                    {tr('高')}
                  </option>
                  <option value={5}>{tr('中')}</option>
                  <option value={fields.priority > 5 ? fields.priority : 9}>{tr('低')}</option>
                </select>
                <Icon name="chevron-right" />
              </label>
            </div>
          </div>
        </div>
        {canRemove && (
          <footer data-disclosure="remove">
            {canDeleteBoth && expanded === 'remove' ? (
              <>
                <button type="button" disabled={locked} onClick={remove}>
                  {tr('从 Palboo 移除')}
                </button>
                <button
                  type="button"
                  className="task-details-remove"
                  disabled={locked}
                  onClick={removeBoth}
                >
                  {tr('删除两端')}
                </button>
              </>
            ) : (
              <button
                className="task-details-remove"
                type="button"
                disabled={locked}
                aria-label={tr(canDeleteBoth ? '移除待办' : '从 Palboo 移除')}
                aria-expanded={canDeleteBoth ? false : undefined}
                onClick={canDeleteBoth ? () => setExpanded('remove') : remove}
              >
                <Icon name="trash" />
                {tr(canDeleteBoth ? '移除待办' : '从 Palboo 移除')}
              </button>
            )}
          </footer>
        )}
      </div>
    </dialog>
  );
}
