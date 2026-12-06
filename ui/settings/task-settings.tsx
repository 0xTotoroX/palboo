import { useLocale } from '../shared/use-locale';
import { tr } from '../shared/i18n.js';
/* [INPUT]: Independent task API, shared settings controls and action icons.
 * [OUTPUT]: Checklist group management, Apple Reminders sync controls for ordinary reminders.
 * [POS]: Task settings do not modify model-control or workbench preferences.
 * [PROTOCOL]: Keep settings/AGENTS.md in sync. */
import { ReminderCatalog } from './reminder-catalog';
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
  const [connectorSetupOpened, setConnectorSetupOpened] = useState(false);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [confirmed, setConfirmed] = useState(false);
  async function load(op: 'authorize' | 'calendars') {
    feedback.capture();
    const result = await command<{ calendars?: Calendar[]; setupOpened?: boolean }>({ op });
    if (result) setConnectorSetupOpened(result.setupOpened === true);
    if (result?.calendars) {
      setCalendars(result.calendars);
      setSelectedId(null);
      setConfirmed(false);
    }
  }
  const allLists = !!state?.store.bindings.allLists;
  const liveLists = state?.store.syncEnabled ? state.store.appleLists : undefined;
  const calendars = liveLists?.length
    ? liveLists
    : (loadedCalendars ?? state?.store.appleLists ?? []);
  const currentId = state?.store.bindings.calendarId ?? '';
  const hasLinks = state?.store.tasks.some((t) => t.remote !== null);
  const syncEnabled = !!state?.store.syncEnabled;
  const syncStatus =
    state?.status === '同步已暂停；本地修改已保存' && syncEnabled ? '' : state?.status;
  const needsRepair =
    !!currentId && calendars.length > 0 && !calendars.some((c) => c.id === currentId && c.writable);
  const locked =
    syncEnabled ||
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
                if (syncEnabled && !currentId) {
                  void load('authorize');
                  return;
                }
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
          {state?.store.syncEnabled && (
            <div className="flex items-center justify-between gap-4" data-settings-feedback-anchor>
              <label className="settings-row-label" htmlFor="prune-empty-sections">
                {tr('自动删除 Apple 的空分区')}
              </label>
              <Switch
                id="prune-empty-sections"
                checked={state.store.pruneEmptySections ?? false}
                disabled={busy}
                onCheckedChange={(pruneEmptySections) => {
                  feedback.capture();
                  void command({ op: 'modules', pruneEmptySections });
                }}
              />
            </div>
          )}
          {state?.store.syncEnabled && allLists && (
            <div className="flex items-center justify-between gap-4" data-settings-feedback-anchor>
              <label className="settings-row-label" htmlFor="prune-empty-lists">
                {tr('自动删除已空置五分钟的 Apple 列表')}
              </label>
              <Switch
                id="prune-empty-lists"
                checked={state.store.pruneEmptyLists ?? false}
                disabled={busy}
                onCheckedChange={(pruneEmptyLists) => {
                  feedback.capture();
                  void command({ op: 'modules', pruneEmptyLists });
                }}
              />
            </div>
          )}
          <ReminderCatalog tasks={tasks} />
          {(!state || syncStatus) && (
            <p role="status" className="settings-description text-muted-foreground">
              {syncStatus ? tr(syncStatus) : tr('正在读取任务设置…')}
            </p>
          )}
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
            <a
              href="https://github.com/0xTotoroX/reminders-connector/releases"
              target="_blank"
              rel="noreferrer"
              className="settings-description self-center underline"
            >
              {tr('连接器下载与更新')}
            </a>
          </div>
          {connectorSetupOpened && (
            <p className="settings-description" role="status">
              {tr('在提醒事项连接器中点击「连接」，完成后刷新列表。')}
            </p>
          )}
          <p className="settings-description text-muted-foreground">
            {tr(
              allLists
                ? '新待办默认写入已绑定列表。'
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
                        : '我确认使用这个 iCloud 列表。开启同步后会导入其中的待办。',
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
