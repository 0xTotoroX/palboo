import { useLocale } from '../../shared/use-locale';
import { tr } from '../../shared/i18n.js';
/* [INPUT]: Task sync conflict or missing-remote snapshot and command handler.
 * [OUTPUT]: Conditional inline recovery choices; no task detail editor.
 * [POS]: Board-only exception handling. [PROTOCOL]: Keep board/AGENTS.md in sync. */
import { Icon } from '../../shared/icons/react';
import { dueText, type Fields, type Task } from './api';

const conflictLabels: Record<string, string> = {
  title: '标题',
  notes: '备注',
  due: '截止日期',
  priority: '优先级',
  column: '阶段',
  completed: '完成状态',
  delete: '删除',
};

function fieldValue(fields: Fields, key: string) {
  switch (key) {
    case 'title':
    case 'notes':
      return fields[key] || tr('无');
    case 'completed':
      return tr(fields.completed ? '已完成' : '未完成');
    case 'due':
      return dueText(fields.due) || tr('无');
    case 'priority':
      return tr(
        fields.priority === 0
          ? '无'
          : fields.priority < 5
            ? '高'
            : fields.priority === 5
              ? '中'
              : '低',
      );
    default:
      return tr('有修改');
  }
}
export function Recovery({
  task,
  busy,
  calendarReadOnly,
  command,
}: {
  task: Task;
  busy: boolean;
  calendarReadOnly: boolean;
  command: (data: Record<string, unknown>) => Promise<unknown>;
}) {
  useLocale();
  const action = (data: Record<string, unknown>) =>
    command({ id: task.id, expectedTask: task, ...data });
  return (
    <details className="task-recovery">
      <summary className="attention">
        <Icon name="warning" />
        {tr('需要处理')}
      </summary>
      {task.conflict && (
        <section className="recovery">
          <h3>{tr('两端修改需要选择')}</h3>
          {task.conflict.fields.map((key) => (
            <div key={key} className="conflict-values">
              <strong>{tr(conflictLabels[key] ?? '修改')}</strong>
              <p>
                {tr('本地：')}
                {key === 'delete' ? tr('请求永久删除') : fieldValue(task.fields, key)}
              </p>
              <p>
                {tr('Apple：')}
                {key === 'delete'
                  ? tr('任务已修改')
                  : fieldValue(task.conflict!.remote.fields, key)}
              </p>
            </div>
          ))}
          <div className="actions">
            <button
              type="button"
              disabled={busy || calendarReadOnly || task.deleteRequested}
              onClick={() => void action({ op: 'resolve', choice: 'local' })}
            >
              {tr('保留本地修改')}
            </button>
            <button
              type="button"
              disabled={busy}
              onClick={() => void action({ op: 'resolve', choice: 'remote' })}
            >
              {tr('使用 Apple 版本')}
            </button>
          </div>
        </section>
      )}
      {task.remoteMissing && (
        <section className="recovery">
          <p>{tr('请先在 Apple 提醒事项中找原提醒。恢复会创建一条新提醒。')}</p>
          <button
            type="button"
            disabled={busy}
            onClick={() => {
              if (confirm(tr('已检查 Apple 提醒事项，确认要创建一条新的提醒？')))
                void action({ op: 'restore', confirmNew: true });
            }}
          >
            {tr('创建新提醒并恢复同步')}
          </button>
        </section>
      )}
    </details>
  );
}
