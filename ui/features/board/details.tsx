import { useLocale } from '../../shared/use-locale';
import { tr } from '../../shared/i18n.js';
/* [INPUT]: Task snapshot, retained draft, active category columns, and the existing revision-checked task command.
 * [OUTPUT]: Task details with category selection, Palboo-only removal and conflict-safe editing.
 * [POS]: Board-only presentation; never migrates tasks or writes reminder metadata.
 * [PROTOCOL]: Keep board/AGENTS.md in sync. */
import { useEffect, useRef, useId, type ReactNode } from 'react';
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
  useEffect(() => {
    const node = dialog.current;
    if (draft.open) node?.showModal();
    else node?.close();
    return () => {
      node?.close();
    };
  }, [draft.open]);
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
  return (
    <dialog
      ref={dialog}
      className="task-details"
      aria-labelledby={`${fieldId}-heading`}
      onCancel={(e) => {
        e.preventDefault();
        if (!busy) close();
      }}
    >
      <form
        onSubmit={(e) => {
          e.preventDefault();
          if (!busy && !writeLocked && !readonly && !changed) save();
        }}
      >
        <header>
          <h2 id={`${fieldId}-heading`}>{tr('任务详情')}</h2>
          <button type="button" aria-label={tr('关闭任务详情')} disabled={busy} onClick={close}>
            <Icon name="close" />
          </button>
        </header>
        <div className="task-details-content" data-feedback-host>
          {detailFeedback}
          <div className="task-details-fields">
            {!operationFeedback && current && !changed && readonly && !needsRecovery && (
              <p role="status">{tr(readOnlyHelp)}</p>
            )}
            <label htmlFor={`${fieldId}-title`}>
              <span>{tr('标题')}</span>
              <input
                id={`${fieldId}-title`}
                aria-label={tr('标题')}
                autoFocus
                required
                maxLength={1000}
                value={fields.title}
                disabled={busy || readonly}
                onChange={(e) => change({ ...fields, title: e.target.value })}
              />
            </label>
            <label htmlFor={`${fieldId}-notes`}>
              <span>{tr('备注')}</span>
              <textarea
                id={`${fieldId}-notes`}
                aria-label={tr('备注')}
                rows={5}
                maxLength={8000}
                value={fields.notes}
                disabled={busy || readonly}
                onChange={(e) => change({ ...fields, notes: e.target.value })}
              />
            </label>
            {activeColumns.length > 0 && (
              <label htmlFor={`${fieldId}-column`}>
                <span>{tr('分组')}</span>
                <select
                  data-slot="native-select"
                  id={`${fieldId}-column`}
                  aria-label={tr('分组')}
                  value={effectiveColumn}
                  disabled={busy || readonly}
                  onChange={(e) => {
                    const column = e.target.value;
                    change({
                      ...fields,
                      column,
                      ...(fields.parentId && column !== effectiveColumn ? { parentId: null } : {}),
                    });
                  }}
                >
                  {activeColumns.map((col) => (
                    <option key={col.id} value={col.id}>
                      {col.title}
                    </option>
                  ))}
                </select>
              </label>
            )}
            <label htmlFor={`${fieldId}-priority`}>
              <span>{tr('优先级')}</span>
              <select
                data-slot="native-select"
                id={`${fieldId}-priority`}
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
            </label>
            <div className="task-details-date">
              <label htmlFor={`${fieldId}-date`}>
                <span>{tr('截止日期')}</span>
                <input
                  id={`${fieldId}-date`}
                  type="date"
                  value={date}
                  disabled={busy || readonly}
                  onChange={(e) => updateDue(e.target.value, time)}
                />
              </label>
              <label htmlFor={`${fieldId}-time`}>
                <span>{tr('时间（可选）')}</span>
                <input
                  id={`${fieldId}-time`}
                  type="time"
                  value={time}
                  disabled={busy || readonly || !date}
                  onChange={(e) => updateDue(date, e.target.value)}
                />
              </label>
            </div>
          </div>
        </div>
        <footer>
          {remove && current && (!calendarReadOnly || current.remoteMissing) && (
            <button
              className="task-details-remove"
              type="button"
              disabled={busy || writeLocked || changed}
              onClick={remove}
            >
              {tr('从 Palboo 移除')}
            </button>
          )}
          {removeBoth && !readonly && (
            <button type="button" disabled={busy || writeLocked || changed} onClick={removeBoth}>
              {tr('删除两端')}
            </button>
          )}
          <button type="button" disabled={busy} onClick={close}>
            {tr('返回')}
          </button>
          <button
            className="primary"
            type="submit"
            disabled={busy || writeLocked || readonly || changed || !fields.title.trim()}
          >
            {busy ? tr('正在保存…') : tr('保存')}
          </button>
        </footer>
      </form>
    </dialog>
  );
}
