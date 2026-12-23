import { useLocale } from '../shared/use-locale';
import { tr } from '../shared/i18n.js';
/* [INPUT]: Independent task API, shared settings controls and action icons.
 * [OUTPUT]: Checklist group management, Apple Reminders sync controls and local read recovery.
 * [POS]: Task settings do not modify model-control or workbench preferences.
 * [PROTOCOL]: Keep settings/AGENTS.md in sync. */
import { ReminderCatalog, ReminderListSelect } from './reminder-catalog';
import { useSettingsListMotion } from './settings-list-motion';
import { useState } from 'react';
import { Button, IconButton } from './components/ui/button';
import { ControlGroup } from './components/ui/card';
import { Input } from './components/ui/input';
import { Switch } from './components/ui/switch';
import { Icon } from '../shared/icons/react';
import { TaskReadFeedback, TaskSettingsFeedback } from './task-settings-feedback';
import {
  connectReminder,
  inflightSyncNotice,
  reviewSync,
  syncSettingsNotice,
} from '../features/board/feedback';
import { useFeedbackTarget } from './settings-feedback';
import {
  useTasks,
  columnTitle,
  columns as defaultColumns,
  type Calendar,
} from '../features/board/api';
export function TaskSettings({
  tasks,
  active = true,
}: {
  tasks: ReturnType<typeof useTasks>;
  active?: boolean;
}) {
  useLocale();
  const listRef = useSettingsListMotion();
  const feedback = useFeedbackTarget();
  const { state, readError, notice, busy, command, review } = tasks;
  const writeDisabled = busy || !!notice?.review || !!readError;
  const ownNotice =
    notice?.at === 'settings' || (notice?.at === 'switch' && notice.review) ? notice : null;
  function save(data: Record<string, unknown>) {
    feedback.capture();
    return command(data, { at: 'settings' });
  }
  const [groupNames, setGroupNames] = useState<Record<string, string>>({});
  const [newGroup, setNewGroup] = useState('');
  const [loadedCalendars, setCalendars] = useState<Calendar[] | null>(null);
  const [connectorSetupOpened, setConnectorSetupOpened] = useState(false);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [confirmed, setConfirmed] = useState(false);
  async function load(op: 'authorize' | 'calendars') {
    feedback.capture();
    const result = await command<{ calendars?: Calendar[]; setupOpened?: boolean }>(
      { op },
      { at: 'settings' },
    );
    if (result) setConnectorSetupOpened(result.setupOpened === true);
    if (result?.calendars) setCalendars(result.calendars);
  }
  const allLists = !!state?.store.bindings.allLists;
  const liveLists = state?.store.syncEnabled ? state.store.appleLists : undefined;
  const calendars = liveLists ?? loadedCalendars ?? state?.store.appleLists ?? [];
  const currentId = state?.store.bindings.calendarId ?? '';
  const hasLinks = state?.store.tasks.some((t) => t.remote !== null);
  const syncEnabled = !!state?.store.syncEnabled;
  const syncStatus = state && (inflightSyncNotice(state) || syncSettingsNotice(state));
  const inflight = state?.store.inflight?.action;
  const setupReminder = connectorSetupOpened || syncStatus === connectReminder;
  const issue =
    (syncStatus !== connectReminder ? syncStatus : '') ||
    (inflight === 'create' && !setupReminder ? reviewSync : '');
  const selectedList = selectedId ?? currentId;
  const canBind = calendars.some((calendar) => calendar.id === selectedList && calendar.writable);
  const needsRepair =
    !!currentId && calendars.length > 0 && !calendars.some((c) => c.id === currentId && c.writable);
  const locked =
    syncEnabled ||
    (!!state?.store.inflight && !!currentId) ||
    (!!hasLinks && !!currentId && !needsRepair);
  return (
    <section id="settings-tasks" className="settings-section" onPointerDownCapture={feedback.track}>
      <section id="board-groups" className="settings-section" hidden={allLists}>
        <h2>{tr('清单分组')}</h2>
        <div
          ref={listRef}
          data-settings-list="board-groups"
          className="space-y-3"
          data-settings-search-ignore
        >
          {(state?.store.columns ?? defaultColumns).map((column) => (
            <form
              key={column.id}
              data-settings-list-item={column.id}
              className="flex items-center gap-3"
              data-settings-feedback-anchor
              onSubmit={(event) => {
                event.preventDefault();
                if (writeDisabled || !state || !groupNames[column.id]?.trim()) return;
                void save({
                  op: 'renameColumn',
                  id: column.id,
                  title: groupNames[column.id],
                }).then((result) => {
                  if (result)
                    setGroupNames((names) => {
                      if (names[column.id] !== groupNames[column.id]) return names;
                      const next = { ...names };
                      delete next[column.id];
                      return next;
                    });
                });
              }}
            >
              <Input
                className="min-w-0"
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
                  writeDisabled ||
                  !groupNames[column.id]?.trim() ||
                  groupNames[column.id] === column.title
                }
              >
                <Icon name="check" />
              </IconButton>
              {column.id !== 'todo' && column.id !== 'done' ? (
                <IconButton
                  type="button"
                  aria-label={tr('删除分组：{{value1}}', { value1: columnTitle(column) })}
                  title={tr('删除分组')}
                  disabled={writeDisabled || !state}
                  onClick={() => {
                    void save({ op: 'deleteColumn', id: column.id }).then((result) => {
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
              if (writeDisabled || !state || !newGroup.trim()) return;
              void save({ op: 'createColumn', title: newGroup }).then((result) => {
                if (result) setNewGroup((title) => (title === newGroup ? '' : title));
              });
            }}
          >
            <Input
              className="min-w-0"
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
              disabled={writeDisabled || !state || !newGroup.trim()}
            >
              <Icon name="plus" />
            </IconButton>
            <span aria-hidden="true" className="inline-block size-[32px] shrink-0" />
          </form>
        </div>
      </section>
      <section id="board-reminders-sync" className="settings-section space-y-3">
        <ControlGroup>
          <div className="settings-row" data-settings-feedback-anchor data-settings-focus-target>
            <label htmlFor="reminders-enabled" className="settings-row-label">
              {tr('Apple 提醒事项同步')}
            </label>
            <Switch
              id="reminders-enabled"
              checked={state?.store.syncEnabled ?? false}
              disabled={writeDisabled || !state || !!state.error}
              onCheckedChange={(syncEnabled) => {
                if (syncEnabled && !currentId) {
                  void load('authorize');
                  return;
                }
                void save({ op: 'modules', syncEnabled });
              }}
            />
          </div>
          <div className="settings-row" data-settings-feedback-anchor>
            <label htmlFor="reminders-all-lists" className="settings-row-label">
              {tr('全部提醒事项列表')}
            </label>
            <Switch
              id="reminders-all-lists"
              title={!currentId ? tr('请先在任务设置绑定提醒事项列表') : undefined}
              checked={allLists}
              disabled={!currentId || writeDisabled || !!state?.store.inflight}
              onCheckedChange={(allLists) => {
                void save({ op: 'syncScope', allLists });
              }}
            />
          </div>
          {calendars.length > 0 && (
            <div className="settings-row" data-settings-feedback-anchor>
              <div className="min-w-0 flex-1 space-y-3">
                <label className="flex flex-wrap items-center justify-between gap-2">
                  <span className="settings-row-label">
                    {tr(allLists ? '默认列表' : '同步列表')}
                  </span>
                  <ReminderListSelect
                    lists={calendars.filter((c) => c.writable)}
                    aria-label={tr(allLists ? '默认列表' : '同步列表')}
                    disabled={busy || locked}
                    value={selectedList}
                    onChange={(e) => {
                      setSelectedId(e.target.value);
                      setConfirmed(false);
                    }}
                  >
                    <option value="">{tr('选择提醒事项列表')}</option>
                    {selectedList && !canBind && (
                      <option value={selectedList} disabled>
                        {tr('所选列表暂不可用')}
                      </option>
                    )}
                  </ReminderListSelect>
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
                          : '我确认使用这个 iCloud 列表。开启同步后会导入其中的待办。',
                      )}
                    </label>
                    <div className="settings-actions">
                      <Button
                        type="button"
                        variant="outline"
                        disabled={writeDisabled || !confirmed || !canBind}
                        onClick={() => {
                          void save({
                            op: needsRepair ? 'repairBindings' : 'bindings',
                            bindings: { ...state?.store.bindings, calendarId: selectedList },
                            iCloudConfirmed: true,
                            confirmRepair: needsRepair,
                          }).then((result) => {
                            if (result) setConfirmed(false);
                          });
                        }}
                      >
                        {needsRepair ? tr('保存替代列表') : tr('保存列表')}
                      </Button>
                    </div>
                  </>
                )}
              </div>
            </div>
          )}
          {state?.store.syncEnabled && (
            <div className="settings-row" data-settings-feedback-anchor>
              <label className="settings-row-label" htmlFor="prune-empty-sections">
                {tr('自动删除 Apple 的空分区')}
              </label>
              <Switch
                id="prune-empty-sections"
                checked={state.store.pruneEmptySections ?? false}
                disabled={writeDisabled}
                onCheckedChange={(pruneEmptySections) => {
                  void save({ op: 'modules', pruneEmptySections });
                }}
              />
            </div>
          )}
          {state?.store.syncEnabled && allLists && (
            <div className="settings-row" data-settings-feedback-anchor>
              <label className="settings-row-label" htmlFor="prune-empty-lists">
                {tr('自动删除连续五分钟为空的 Apple 列表与群组')}
              </label>
              <Switch
                id="prune-empty-lists"
                checked={state.store.pruneEmptyLists ?? false}
                disabled={writeDisabled}
                onCheckedChange={(pruneEmptyLists) => {
                  void save({ op: 'modules', pruneEmptyLists });
                }}
              />
            </div>
          )}
          {state?.store.syncEnabled && allLists && state.store.pruneEmptyLists && (
            <div className="settings-row" data-settings-feedback-anchor>
              <div className="min-w-0">
                <label className="settings-row-label" htmlFor="prune-completed-lists">
                  {tr('也删除只有已完成事项的 Apple 列表')}
                </label>
                <p id="prune-completed-lists-description" className="settings-description">
                  {tr('未完成事项连续五分钟为零时，已完成事项随列表删除。')}
                </p>
              </div>
              <Switch
                id="prune-completed-lists"
                aria-describedby="prune-completed-lists-description"
                checked={state.store.pruneCompletedLists ?? false}
                disabled={writeDisabled}
                onCheckedChange={(pruneCompletedLists) => {
                  void save({ op: 'modules', pruneCompletedLists });
                }}
              />
            </div>
          )}
        </ControlGroup>
        <div className="settings-actions" data-settings-feedback-anchor>
          <a
            href="https://github.com/0xTotoroX/reminders-connector/releases"
            target="_blank"
            rel="noreferrer"
            className="settings-description me-auto underline"
          >
            {tr('连接器下载与更新')}
          </a>
          <div className="settings-actions">
            <Button
              variant="outline"
              type="button"
              disabled={busy}
              onClick={() => void load('authorize')}
            >
              {tr('授权并选择列表')}
            </Button>
            <IconButton
              aria-label={tr('刷新列表')}
              title={tr('刷新列表')}
              disabled={busy}
              onClick={() => void load('calendars')}
            >
              <Icon name="refresh" />
            </IconButton>
          </div>
        </div>
        {setupReminder && !issue && !notice && (
          <p className="settings-description" role="status">
            {tr(connectReminder)}
          </p>
        )}
        {!allLists && !currentId && hasLinks && (
          <p className="settings-description text-muted-foreground">
            {tr('请在 Apple 提醒事项中将原任务移入一个列表，再在这里选择该列表。')}
          </p>
        )}
      </section>
      {!notice?.review && <TaskReadFeedback tasks={tasks} />}
      {!notice && !readError && (issue || !state) && (
        <p role="status" className="settings-description">
          {tr(issue || '正在读取任务设置…')}
        </p>
      )}

      <ReminderCatalog tasks={tasks} active={active} />
      <TaskSettingsFeedback
        notice={ownNotice}
        target={feedback.target}
        busy={busy}
        review={review}
      />
    </section>
  );
}
