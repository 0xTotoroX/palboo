import { useLocale } from '../shared/use-locale';
import { tr } from '../shared/i18n.js';
/* [INPUT]: Independent task API, shared settings controls and action icons.
 * [OUTPUT]: Checklist group management, Apple Reminders sync controls and one summary per projected root.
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
  rootProgress,
  columns as defaultColumns,
  scopedTasks,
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
  const [loadedCalendars, setCalendars] = useState<Calendar[] | null>(null);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [confirmed, setConfirmed] = useState(false);
  async function load(op: string) {
    feedback.capture();
    const result = await command<{ calendars: Calendar[] }>({ op });
    if (result?.calendars) {
      setCalendars(result.calendars);
      setSelectedId(null);
      setConfirmed(false);
    }
  }
  const allLists = !!state?.store.bindings.allLists;
  const calendars = loadedCalendars ?? state?.store.appleLists ?? [];
  const currentId = state?.store.bindings.calendarId ?? '';
  const hasLinks = state?.store.tasks.some((t) => t.remote !== null);
  const summaries =
    state &&
    scopedTasks(state.store).filter(
      (task) => !task.archived && rootProgress(task, state.store.progress),
    );
  const syncAll = !!state?.store.syncEnabled;
  const syncSummaries = syncAll || !!state?.store.progressSyncEnabled;
  const syncStatus =
    state?.status === '同步已暂停；本地修改已保存' && syncSummaries ? '' : state?.status;
  const needsRepair =
    !!currentId && calendars.length > 0 && !calendars.some((c) => c.id === currentId && c.writable);
  const locked =
    syncSummaries ||
    (!!state?.store.inflight && !!currentId) ||
    (!!hasLinks && !!currentId && !needsRepair);
  return (
    <section id="settings-tasks" className="settings-section space-y-5">
      <section id="board-groups" hidden={allLists}>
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
          <div className="flex items-center justify-between gap-4" data-settings-feedback-anchor>
            <label htmlFor="reminders-all-lists" className="settings-row-label">
              {tr('全部提醒事项列表')}
            </label>
            <Switch
              id="reminders-all-lists"
              title={!currentId ? tr('请先在任务设置绑定提醒事项列表') : undefined}
              checked={allLists}
              disabled={!currentId || busy || !!state?.store.inflight}
              onCheckedChange={(allLists) => {
                feedback.capture();
                void command({ op: 'syncScope', allLists });
              }}
            />
          </div>
          {(!state || syncStatus) && (
            <p role="status" className="settings-description text-muted-foreground">
              {syncStatus ? tr(syncStatus) : tr('正在读取任务设置…')}
            </p>
          )}
          <section aria-label={tr('长任务摘要')} className="space-y-2">
            <div className="flex items-center justify-between gap-4" data-settings-feedback-anchor>
              <h3 className="settings-row-label">
                <label htmlFor="progress-sync-enabled">{tr('长任务摘要')}</label>
              </h3>
              <Switch
                id="progress-sync-enabled"
                aria-label={tr(syncAll ? '同步长任务摘要' : '仅同步长任务摘要')}
                checked={syncSummaries}
                disabled={!state || busy || !!state.error || syncAll}
                onCheckedChange={(progressSyncEnabled) => {
                  feedback.capture();
                  void command({ op: 'modules', progressSyncEnabled });
                }}
              />
            </div>
            {state && (
              <p className="settings-description text-muted-foreground">
                {tr(
                  syncAll
                    ? '长任务摘要随全部任务同步。'
                    : syncSummaries
                      ? '仅同步长任务摘要，每个长任务对应一条提醒。'
                      : '打开后只同步长任务摘要，普通待办保留在本地。',
                )}
              </p>
            )}
            {!!summaries?.length && (
              <ul className="space-y-3">
                {summaries.map(({ id, fields }) => (
                  <li key={id} className="flex items-start gap-2">
                    <span
                      className="mt-1 inline-flex size-4 shrink-0 items-center justify-center rounded-full border border-current text-muted-foreground [--buddy-action-icon-size:12px]"
                      role="img"
                      aria-label={tr(fields.completed ? '已完成' : '未完成')}
                    >
                      {fields.completed && <Icon name="check" />}
                    </span>
                    <div className="min-w-0 [overflow-wrap:anywhere]">
                      <span className="settings-row-label">{fields.title}</span>
                      {fields.notes && (
                        <p className="settings-description whitespace-pre-wrap text-muted-foreground">
                          {fields.notes}
                        </p>
                      )}
                    </div>
                  </li>
                ))}
              </ul>
            )}
          </section>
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
              allLists
                ? '同步时，新待办和长任务摘要默认写入已绑定列表。'
                : '一个列表，只同步标题、备注和完成状态。分类分组、子任务层级与归档仅在 Palboo 内管理；归档不会删除提醒事项。',
            )}
          </p>
          {!allLists && !currentId && hasLinks && (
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
                <span className="settings-row-label">{tr(allLists ? '默认列表' : '同步列表')}</span>
                <NativeSelect
                  aria-label={tr(allLists ? '默认列表' : '同步列表')}
                  disabled={busy || locked}
                  value={selectedId ?? currentId}
                  onChange={(e) => {
                    setSelectedId(e.target.value);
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
                      allLists
                        ? '我确认使用这个 iCloud 列表作为默认列表。'
                        : '我确认使用这个 iCloud 列表。开启全部任务同步后会导入列表中的任务；仅开启摘要同步时，每个长任务只更新一条提醒。',
                    )}
                  </label>
                  <Button
                    variant="outline"
                    size="sm"
                    disabled={busy || !confirmed || !(selectedId ?? currentId)}
                    onClick={() => {
                      feedback.capture();
                      void command({
                        op: needsRepair ? 'repairBindings' : 'bindings',
                        bindings: { ...state?.store.bindings, calendarId: selectedId ?? currentId },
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
