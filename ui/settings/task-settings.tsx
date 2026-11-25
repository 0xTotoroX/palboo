import { useLocale } from '../shared/use-locale';
import { tr } from '../shared/i18n.js';
/* [INPUT]: Independent task API, shared settings controls and action icons.
 * [OUTPUT]: Checklist group management (create/rename/delete custom groups) and Apple Reminders single-list sync UI.
 * [POS]: Task settings do not modify model-control or workbench preferences.
 * [PROTOCOL]: Keep settings/AGENTS.md in sync. */
import { useSettingsListMotion } from './settings-list-motion';
import { useState } from 'react';
import { Button, IconButton } from './components/ui/button';
import { Input } from './components/ui/input';
import { Switch } from './components/ui/switch';
import { NativeSelect } from './components/ui/native-select';
import { Icon } from '../shared/icons/react';
import { Feedback } from './settings-controls';
import { useFeedbackTarget } from './settings-feedback';
import {
  useTasks,
  columnTitle,
  columns as defaultColumns,
  type Bindings,
  type Calendar,
} from '../features/board/api';
const remindersSettingsVisible = true;
export function TaskSettings({ tasks }: { tasks: ReturnType<typeof useTasks> }) {
  useLocale();
  const listRef = useSettingsListMotion();
  const feedback = useFeedbackTarget();
  const { state, error, busy, command } = tasks;
  const [groupNames, setGroupNames] = useState<Record<string, string>>({});
  const [newGroup, setNewGroup] = useState('');
  const [calendars, setCalendars] = useState<Calendar[]>([]);
  const [bindings, setBindings] = useState<Bindings | null>(null);
  const [confirmed, setConfirmed] = useState(false);
  async function load(op: string) {
    feedback.capture();
    const result = await command<{ calendars: Calendar[] }>({ op });
    if (result?.calendars) {
      setCalendars(result.calendars);
      setBindings(state?.store.bindings ?? { calendarId: '' });
    }
  }
  const chosen = bindings ?? state?.store.bindings ?? { calendarId: '' };
  const currentId = state?.store.bindings.calendarId ?? '';
  const hasLinks = state?.store.tasks.some((t) => t.remote !== null);
  const needsRepair =
    !!currentId && calendars.length > 0 && !calendars.some((c) => c.id === currentId && c.writable);
  const locked =
    !!state?.store.syncEnabled ||
    (!!state?.store.inflight && !!currentId) ||
    (!!hasLinks && !!currentId && !needsRepair);
  return (
    <section id="settings-tasks" className="settings-section space-y-5">
      <section id="board-groups">
        <h2>{tr('清单分组')}</h2>
        <div ref={listRef} data-settings-list="board-groups" className="space-y-3">
          {(state?.store.columns ?? defaultColumns).map((column) => (
            <form
              key={column.id}
              data-settings-list-item={column.id}
              className="flex items-center gap-3"
              data-settings-feedback-anchor
              onSubmit={(event) => {
                event.preventDefault();
                feedback.capture();
                void command({
                  op: 'renameColumn',
                  id: column.id,
                  title: groupNames[column.id],
                }).then((result) => {
                  if (result)
                    setGroupNames((names) => {
                      const next = { ...names };
                      delete next[column.id];
                      return next;
                    });
                });
              }}
            >
              <Input
                aria-label={tr('分组名称：{{value1}}', { value1: columnTitle(column) })}
                maxLength={40}
                disabled={busy || !state}
                value={groupNames[column.id] ?? columnTitle(column)}
                onChange={(event) =>
                  setGroupNames({ ...groupNames, [column.id]: event.target.value })
                }
              />
              <IconButton
                type="submit"
                aria-label={tr('保存分组：{{value1}}', { value1: columnTitle(column) })}
                disabled={
                  busy || !groupNames[column.id]?.trim() || groupNames[column.id] === column.title
                }
              >
                <Icon name="check" />
              </IconButton>
              {column.id !== 'todo' && column.id !== 'done' ? (
                <IconButton
                  type="button"
                  aria-label={tr('删除分组：{{value1}}', { value1: columnTitle(column) })}
                  title={tr('删除分组')}
                  disabled={busy || !state}
                  onClick={() => {
                    feedback.capture();
                    void command({ op: 'deleteColumn', id: column.id }).then((result) => {
                      if (result)
                        setGroupNames((names) => {
                          if (!(column.id in names)) return names;
                          const next = { ...names };
                          delete next[column.id];
                          return next;
                        });
                    });
                  }}
                >
                  <Icon name="trash" />
                </IconButton>
              ) : (
                <span aria-hidden="true" className="inline-block size-[32px] shrink-0" />
              )}
            </form>
          ))}
          <form
            data-settings-list-item="add"
            className="flex items-center gap-3"
            data-settings-feedback-anchor
            onSubmit={(event) => {
              event.preventDefault();
              feedback.capture();
              void command({ op: 'createColumn', title: newGroup }).then((result) => {
                if (result) setNewGroup('');
              });
            }}
          >
            <Input
              aria-label={tr('新分组名称')}
              placeholder={tr('新分组名称')}
              maxLength={40}
              disabled={busy || !state}
              value={newGroup}
              onChange={(event) => setNewGroup(event.target.value)}
            />
            <IconButton
              type="submit"
              aria-label={tr('新增分组')}
              disabled={busy || !state || !newGroup.trim()}
            >
              <Icon name="plus" />
            </IconButton>
            <span aria-hidden="true" className="inline-block size-[32px] shrink-0" />
          </form>
        </div>
      </section>
      {remindersSettingsVisible && (
        <>
          <div className="flex items-center justify-between gap-4">
            <label htmlFor="reminders-enabled" className="settings-row-label">
              {tr('Apple 提醒事项同步')}
            </label>
            <Switch
              id="reminders-enabled"
              checked={state?.store.syncEnabled ?? false}
              disabled={busy || !state || !!state.error}
              onCheckedChange={(syncEnabled) => {
                feedback.capture();
                void command({ op: 'modules', syncEnabled });
              }}
            />
          </div>
          <p role="status" className="settings-description text-muted-foreground">
            {state?.status ? tr(state.status) : tr('正在读取任务设置…')}
          </p>
          <div className="flex flex-wrap gap-2">
            <Button
              variant="outline"
              size="sm"
              disabled={busy}
              onClick={() => void load('authorize')}
            >
              {busy ? tr('处理中…') : tr('授权并选择列表')}
            </Button>
            <Button
              variant="ghost"
              size="sm"
              disabled={busy}
              onClick={() => void load('calendars')}
            >
              {tr('刷新列表')}
            </Button>
          </div>
          <p className="settings-description text-muted-foreground">
            {tr(
              '一个列表，只同步标题、备注和完成状态。分类分组、子任务层级与归档仅在 Palboo 内管理；归档不会删除提醒事项。',
            )}
          </p>
          {!currentId && hasLinks && (
            <p className="settings-description text-muted-foreground">
              {tr(
                '旧同步已暂停，所有任务和关联已保留。请先在 Apple 提醒事项中将原列表的任务移入一个列表，再在这里选择它。未找到的任务保留本地，不会自动重建。',
              )}
            </p>
          )}
          {state?.store.inflight?.action === 'create' && (
            <p className="settings-description text-muted-foreground">
              {tr('此前创建结果尚未确认，请先在清单中核对恢复记录。')}
            </p>
          )}
          {calendars.length > 0 && (
            <div className="space-y-3">
              <label className="flex items-center justify-between gap-4">
                <span className="settings-row-label">{tr('同步列表')}</span>
                <NativeSelect
                  aria-label={tr('同步列表')}
                  disabled={busy || locked}
                  value={chosen.calendarId}
                  onChange={(e) => {
                    setBindings({ calendarId: e.target.value });
                    setConfirmed(false);
                  }}
                >
                  <option value="">{tr('选择提醒事项列表')}</option>
                  {calendars
                    .filter((c) => c.writable)
                    .map((list) => (
                      <option key={list.id} value={list.id}>
                        {list.sourceTitle} / {list.title}
                      </option>
                    ))}
                </NativeSelect>
              </label>
              {!locked && (
                <>
                  <label className="settings-row-label flex items-start gap-2">
                    <input
                      type="checkbox"
                      checked={confirmed}
                      onChange={(e) => setConfirmed(e.target.checked)}
                    />
                    {tr(
                      '我确认这是要同步的 iCloud 列表；启用后会导入其中的任务，并同步本地未归档任务。',
                    )}
                  </label>
                  <Button
                    variant="outline"
                    size="sm"
                    disabled={busy || !confirmed || !chosen.calendarId}
                    onClick={() => {
                      feedback.capture();
                      void command({
                        op: needsRepair ? 'repairBindings' : 'bindings',
                        bindings: chosen,
                        iCloudConfirmed: true,
                        confirmRepair: needsRepair,
                      });
                    }}
                  >
                    {needsRepair ? tr('保存替代列表') : tr('保存列表')}
                  </Button>
                </>
              )}
            </div>
          )}
        </>
      )}
      <Feedback
        text={error || (busy && feedback.target ? tr('正在保存…') : '')}
        failed={!!error}
        target={feedback.target}
      />
    </section>
  );
}
