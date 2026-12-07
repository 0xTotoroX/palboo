/* [INPUT]: Current Apple lists and sections, scoped revision-checked task commands.
 * [OUTPUT]: On-demand list and section management with per-list drafts in task settings. */
import { useLayoutEffect, useRef, useState } from 'react';
import { tr } from '../shared/i18n.js';
import { Icon } from '../shared/icons/react';
import { useTasks, type Calendar } from '../features/board/api';
import {
  inflightSyncNotice,
  syncSettingsNotice,
  updateConnector,
} from '../features/board/feedback';
import { Button, IconButton } from './components/ui/button';
import { ControlGroup } from './components/ui/card';
import { Input } from './components/ui/input';
import { NativeSelect } from './components/ui/native-select';
import { ConfirmationButton } from './settings-confirmation';
import { SettingsDetail } from './settings-detail';
import { TaskSettingsFeedback } from './task-settings-feedback';
import { useFeedbackTarget } from './settings-feedback';

type Tasks = ReturnType<typeof useTasks>;
type Group = { id: string; name: string };
type CatalogAccount = { listIds: string[]; groups: Group[] };
type Kind = 'List' | 'Section';
type Edit = {
  mode: 'create' | 'rename';
  kind: Kind;
  id: string;
  original: string;
  title: string;
  requestId: string;
  targetGroup: string;
};

function ListEditor({
  list,
  tasks,
  onCreated,
  groups,
  edit,
  setEdit,
  capture,
}: {
  list: Calendar;
  tasks: Tasks;
  onCreated: (id: string) => void;
  groups: Group[];
  edit: Edit | null;
  setEdit: (edit: Edit | null) => void;
  capture: () => void;
}) {
  const { state, command, busy, notice } = tasks;
  const writeDisabled = busy || !!notice?.review || !!state?.store.inflight;
  const writable = !!state?.hierarchyEditable && list.writable;
  const allLists = state?.store.bindings.allLists;
  const creatingList = edit?.mode === 'create' && edit.kind === 'List';
  const start = (kind: Kind, id = '', original = '') =>
    setEdit({
      mode: id ? 'rename' : 'create',
      kind,
      id,
      original,
      title: original,
      targetGroup: 'same',
      requestId: crypto.randomUUID(),
    });

  const missingSection =
    edit?.mode === 'rename' &&
    edit.kind === 'Section' &&
    !list.sections?.some((section) => section.id === edit.id);
  const canDelete =
    !missingSection &&
    edit?.mode === 'rename' &&
    (edit.kind === 'Section' || list.id !== state?.store.bindings.calendarId);
  const canSave =
    !missingSection &&
    edit &&
    !!edit.title.trim() &&
    edit.title.trim() !== edit.original &&
    (!creatingList || allLists);
  async function save(remove = false) {
    if (!edit || writeDisabled || !writable || !(remove ? canDelete : canSave)) return;
    capture();
    const result = await command<{ id: string }>(
      {
        op: 'editHierarchy',
        action: (remove ? 'delete' : edit.mode) + edit.kind,
        listId: list.id,
        ...(creatingList && edit.targetGroup !== 'same'
          ? { targetGroupId: edit.targetGroup || null }
          : {}),
        ...(edit.kind === 'Section' && edit.id ? { sectionId: edit.id } : {}),
        ...(edit.mode === 'create'
          ? { requestId: edit.requestId }
          : { expectedTitle: edit.original }),
        ...(remove ? {} : { title: edit.title.trim() }),
      },
      { at: 'catalog' },
    );
    if (result) {
      setEdit(null);
      if (creatingList && result.id) onCreated(result.id.toUpperCase());
    }
  }

  const name = tr(edit?.kind === 'List' ? '列表名称' : '分区名称');
  const editor = writable && edit && (
    <form
      className="flex min-w-0 flex-wrap items-center gap-2"
      data-settings-feedback-anchor
      onSubmit={(event) => {
        event.preventDefault();
        void save();
      }}
    >
      <Input
        autoFocus
        maxLength={100}
        className="min-w-0 flex-[1_1_10rem]"
        aria-label={name}
        placeholder={name}
        value={edit.title}
        disabled={busy}
        onChange={(event) =>
          setEdit({ ...edit, title: event.target.value, requestId: crypto.randomUUID() })
        }
      />
      {creatingList && (
        <NativeSelect
          aria-label={tr('所属群组')}
          disabled={busy}
          value={edit.targetGroup}
          onChange={(event) =>
            setEdit({ ...edit, targetGroup: event.target.value, requestId: crypto.randomUUID() })
          }
        >
          <option value="same">{tr('与当前列表同组')}</option>
          <option value="">{tr('账户顶层')}</option>
          {groups.map((group) => (
            <option key={group.id} value={group.id}>
              {group.name}
            </option>
          ))}
        </NativeSelect>
      )}
      <div className="settings-actions ms-auto">
        {canDelete && (
          <ConfirmationButton
            size="icon"
            variant="ghost"
            aria-label={tr('删除「{{value1}}」', { value1: edit.original })}
            title={tr('确认删除')}
            description={tr('从 Apple 和 Palboo 删除「{{value1}}」？', { value1: edit.original })}
            confirmLabel={tr('确认删除')}
            revision={state?.store.revision}
            disabled={writeDisabled}
            onConfirm={() => save(true)}
          >
            <Icon name="trash" />
          </ConfirmationButton>
        )}
        <Button type="button" variant="outline" disabled={busy} onClick={() => setEdit(null)}>
          {tr('取消')}
        </Button>
        <Button type="submit" disabled={writeDisabled || !canSave}>
          {tr('保存')}
        </Button>
      </div>
    </form>
  );

  function row(kind: Kind, id: string, title: string) {
    const label = tr('重命名「{{value1}}」', { value1: title });
    const editing = editor && edit?.kind === kind && edit.id === id;
    return (
      <div key={id} className="settings-row">
        <div className={kind === 'Section' ? 'min-w-0 flex-1 ps-12' : 'min-w-0 flex-1'}>
          {editing ? (
            editor
          ) : (
            <div className="flex min-w-0 items-center gap-2">
              {kind === 'List' && <Icon name="folder" />}
              <span className="min-w-0 flex-1 wrap-anywhere">{title}</span>
              {writable && !edit && (
                <IconButton
                  aria-label={label}
                  title={label}
                  disabled={writeDisabled}
                  onClick={() => start(kind, id, title)}
                >
                  <Icon name="pencil" />
                </IconButton>
              )}
              {!list.writable && kind === 'List' && (
                <span className="settings-description">{tr('只读')}</span>
              )}
            </div>
          )}
        </div>
      </div>
    );
  }
  return (
    <div className="space-y-3">
      <ControlGroup>
        {row('List', list.id, list.title)}
        {list.sections?.map((section) => row('Section', section.id, section.title))}
        {editor && (missingSection || (edit?.mode === 'create' && !creatingList)) && (
          <div className="settings-row">
            <div className="min-w-0 flex-1 ps-12">
              {missingSection && (
                <p className="settings-description" role="alert">
                  {tr('分区已移走或删除')}
                </p>
              )}
              {editor}
            </div>
          </div>
        )}
      </ControlGroup>
      {creatingList && editor}
      {writable && !edit && (
        <div className="settings-actions">
          {allLists && (
            <Button
              type="button"
              variant="outline"
              disabled={writeDisabled}
              onClick={() => start('List')}
            >
              {tr('新建列表')}
            </Button>
          )}
          <Button
            type="button"
            variant="outline"
            disabled={writeDisabled}
            onClick={() => start('Section')}
          >
            {tr('新建分区')}
          </Button>
        </div>
      )}
    </div>
  );
}

export function ReminderCatalog({ tasks }: { tasks: Tasks }) {
  const { state, busy, command, notice, review } = tasks;
  const feedback = useFeedbackTarget();
  const [accounts, setAccounts] = useState<CatalogAccount[] | null>(null);
  const [drafts, setDrafts] = useState<Record<string, Edit | null>>({});
  const [selected, setSelected] = useState('');
  const [open, setOpen] = useState(false);
  const container = useRef<HTMLDivElement>(null);
  const enabled = !!state?.store.syncEnabled;
  async function refresh(passive = false) {
    if (!passive) feedback.capture();
    const response = await command<{ accounts: CatalogAccount[] }>(
      { op: 'refreshHierarchy' },
      { at: 'catalog', passive },
    );
    if (response?.accounts) setAccounts(response.accounts);
  }

  // 点击、搜索定位和浏览器前进都以同一个二级页的实际打开状态为准。
  useLayoutEffect(() => {
    const entry = container.current?.querySelector('[data-settings-detail]');
    if (!entry) return;
    const sync = () => setOpen(entry.hasAttribute('data-settings-detail-open'));
    const observer = new MutationObserver(sync);
    observer.observe(entry, { attributes: true, attributeFilter: ['data-settings-detail-open'] });
    sync();
    return () => observer.disconnect();
  }, [enabled]);
  const refreshed = useRef(false);
  useLayoutEffect(() => {
    if (!open || !enabled) refreshed.current = false;
    else if (!busy && !refreshed.current) {
      refreshed.current = true;
      void refresh(true);
    }
  }, [open, enabled, busy]);

  if (!enabled || !state) return null;
  const { appleLists = [], appleCatalogAccounts, bindings } = state.store;
  const catalogNotice = notice?.at === 'catalog' ? notice : null;
  const needsUpdate =
    state.hierarchyEditable === false &&
    (state.status === '已与 Apple 提醒事项核对' || state.status?.startsWith('已核对'));
  const status =
    inflightSyncNotice(state) || syncSettingsNotice(state) || (needsUpdate ? updateConnector : '');
  const lists = appleLists.filter((l) => bindings.allLists || l.id === bindings.calendarId);
  const list =
    lists.find((l) => l.id === selected) ??
    lists.find((l) => l.id === bindings.calendarId) ??
    lists[0];
  const message = (
    <TaskSettingsFeedback
      notice={catalogNotice}
      target={feedback.target}
      busy={busy}
      review={review}
    />
  );
  return (
    <div ref={container} className="grid min-w-0 gap-2" onPointerDownCapture={feedback.track}>
      <SettingsDetail id="reminders-catalog" compact title={tr('管理 Apple 列表与分区')}>
        {open && (
          <div data-settings-search-ignore className="space-y-3">
            <div
              className="flex flex-wrap items-center justify-between gap-2"
              data-settings-feedback-anchor
            >
              <div className="flex min-w-0 items-center gap-2">
                <span className="settings-row-label">{tr('清单目录')}</span>
                <IconButton
                  aria-label={tr('刷新目录')}
                  title={tr('刷新目录')}
                  disabled={busy}
                  onClick={() => void refresh()}
                >
                  <Icon name="refresh" />
                </IconButton>
              </div>
              {lists.length > 1 && (
                <NativeSelect
                  value={list?.id ?? ''}
                  aria-label={tr('选择管理的列表')}
                  disabled={busy}
                  onChange={(e) => setSelected(e.target.value)}
                >
                  {lists.map((l) => (
                    <option key={l.id} value={l.id}>
                      {[l.sourceTitle, l.group, l.title].filter(Boolean).join(' / ')}
                    </option>
                  ))}
                </NativeSelect>
              )}
              {lists.length === 1 && (
                <span className="settings-description wrap-anywhere">
                  {[list.sourceTitle, list.group].filter(Boolean).join(' / ')}
                </span>
              )}
            </div>
            {message}
            {!notice && (status || (!list && !busy)) && (
              <p className="settings-description" role="status">
                {tr(status || '提醒事项没有列表')}
              </p>
            )}
            {list && (
              <ListEditor
                groups={
                  (appleCatalogAccounts ?? accounts)?.find((a) => a.listIds.includes(list.id))
                    ?.groups ?? []
                }
                key={list.id}
                list={list}
                tasks={tasks}
                capture={feedback.capture}
                edit={drafts[list.id] ?? null}
                setEdit={(edit) => setDrafts((current) => ({ ...current, [list.id]: edit }))}
                onCreated={setSelected}
              />
            )}
          </div>
        )}
      </SettingsDetail>
      {!open && catalogNotice?.review && message}
    </div>
  );
}
