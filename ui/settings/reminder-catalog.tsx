/* [INPUT]: Current Apple lists and sections, scoped revision-checked task commands.
 * [OUTPUT]: Inline list and section management with per-list drafts and read-failure protection. */
import { useEffect, useRef, useState, type ComponentProps } from 'react';
import { tr } from '../shared/i18n.js';
import { Icon } from '../shared/icons/react';
import { useTasks, type Calendar } from '../features/board/api';
import { updateConnector } from '../features/board/feedback';
import { Button, IconButton } from './components/ui/button';
import { Card, ControlGroup } from './components/ui/card';
import { Input } from './components/ui/input';
import { NativeSelect } from './components/ui/native-select';
import { ConfirmationButton } from './settings-confirmation';
import { TaskSettingsFeedback } from './task-settings-feedback';
import { useFeedbackTarget } from './settings-feedback';

type Tasks = ReturnType<typeof useTasks>;
type Group = { id: string; name: string };
type CatalogAccount = { listIds: string[]; groups: Group[] };
type Kind = 'Group' | 'List' | 'Section';
type Edit = {
  mode: 'create' | 'rename';
  kind: Kind;
  id: string;
  original: string;
  title: string;
  requestId: string;
  targetGroup: string;
};

function listPath(list: Calendar) {
  return [list.sourceTitle, list.group].filter(Boolean).join(' / ');
}

export function ReminderListSelect({
  lists,
  children,
  ...props
}: ComponentProps<typeof NativeSelect> & { lists: Calendar[] }) {
  const groups = new Map<string, Calendar[]>();
  for (const list of lists) {
    const path = listPath(list);
    const group = groups.get(path);
    if (group) group.push(list);
    else groups.set(path, [list]);
  }
  const current = lists.find((list) => list.id === props.value);
  return (
    <NativeSelect
      {...props}
      title={current && [listPath(current), current.title].filter(Boolean).join(' / ')}
    >
      {children}
      {Array.from(groups, ([path, items]) => {
        const options = items.map((list) => (
          <option key={list.id} value={list.id}>
            {list.title}
          </option>
        ));
        return path ? (
          <optgroup key={path} label={path}>
            {options}
          </optgroup>
        ) : (
          options
        );
      })}
    </NativeSelect>
  );
}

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
  const writeDisabled = busy || !!tasks.readError || !!notice?.review || !!state?.store.inflight;
  const writable = !!state?.hierarchyEditable && list.writable;
  const allLists = state?.store.bindings.allLists;
  const groupEditable = writable && allLists && state?.groupEditable;
  const groupManagement = groupEditable && state?.groupManagement;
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
  const missingGroup =
    edit?.mode === 'rename' &&
    edit.kind === 'Group' &&
    !groups.some((group) => group.id === edit.id);
  const groupEdit = edit?.kind === 'Group';
  const canEdit = groupEdit ? (edit.mode === 'create' ? groupManagement : groupEditable) : writable;
  const canDelete =
    !missingSection &&
    !missingGroup &&
    edit?.mode === 'rename' &&
    (edit.kind === 'Group'
      ? groupManagement
      : edit.kind === 'Section' || list.id !== state?.store.bindings.calendarId);
  const canSave =
    !missingSection &&
    !missingGroup &&
    edit &&
    !!edit.title.trim() &&
    edit.title.trim() !== edit.original &&
    (!creatingList || allLists);
  async function save(remove = false) {
    if (!edit || writeDisabled || !canEdit || !(remove ? canDelete : canSave)) return;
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
        ...(groupEdit && edit.id ? { groupId: edit.id } : {}),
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

  const name = tr(groupEdit ? '群组名称' : edit?.kind === 'List' ? '列表名称' : '分区名称');
  const editor = canEdit && edit && (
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
            description={tr(
              groupEdit
                ? '从 Apple 和 Palboo 删除空群组「{{value1}}」？'
                : '从 Apple 和 Palboo 删除「{{value1}}」？',
              { value1: edit.original },
            )}
            confirmLabel={tr('确认删除')}
            revision={state?.store.revision}
            disabled={writeDisabled}
            onConfirm={() => save(true)}
          >
            <Icon name="trash" />
          </ConfirmationButton>
        )}
        <IconButton aria-label={tr('取消')} disabled={busy} onClick={() => setEdit(null)}>
          <Icon name="close" />
        </IconButton>
        <IconButton
          type="submit"
          variant="outline"
          aria-label={tr('保存')}
          disabled={writeDisabled || !canSave}
        >
          <Icon name="check" />
        </IconButton>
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
              {kind !== 'Section' && <Icon name="folder" />}
              <span className="min-w-0 flex-1 wrap-anywhere">{title}</span>
              {(kind === 'Group' ? groupEditable : writable) && !edit && (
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
        {allLists && groups.map((group) => row('Group', group.id, group.name))}
        {editor && (missingGroup || (groupEdit && edit.mode === 'create')) && (
          <div className="settings-row">
            {missingGroup && <p role="alert">{tr('群组已移走或删除')}</p>}
            {editor}
          </div>
        )}
        {row('List', list.id, list.title)}
        {list.sections?.map((section) => row('Section', section.id, section.title))}
        {editor && (missingSection || (edit.kind === 'Section' && edit.mode === 'create')) && (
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
          {groupManagement && (
            <Button
              type="button"
              variant="outline"
              disabled={writeDisabled}
              onClick={() => start('Group')}
            >
              {tr('新建群组')}
            </Button>
          )}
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

export function ReminderCatalog({ tasks, active }: { tasks: Tasks; active: boolean }) {
  const { state, busy, command, notice, review } = tasks;
  const feedback = useFeedbackTarget();
  const [accounts, setAccounts] = useState<CatalogAccount[] | null>(null);
  const [drafts, setDrafts] = useState<Record<string, Edit | null>>({});
  const [selected, setSelected] = useState('');
  const enabled = !!state?.store.syncEnabled;
  async function refresh(passive = false) {
    if (!passive) feedback.capture();
    const response = await command<{ accounts: CatalogAccount[] }>(
      { op: 'refreshHierarchy' },
      { at: 'catalog', passive },
    );
    if (response?.accounts) setAccounts(response.accounts);
  }

  const refreshed = useRef(false);
  useEffect(() => {
    if (!active || !enabled) refreshed.current = false;
    else if (!busy && !refreshed.current) {
      refreshed.current = true;
      void refresh(true);
    }
  }, [active, enabled, busy]);

  if (!enabled || !state) return null;
  const { appleLists = [], appleCatalogAccounts, bindings } = state.store;
  const catalogNotice = notice?.at === 'catalog' ? notice : null;
  const needsUpdate =
    state.hierarchyEditable === false &&
    (state.status === '已与 Apple 提醒事项核对' || state.status?.startsWith('已核对'));
  const lists = appleLists.filter((l) => bindings.allLists || l.id === bindings.calendarId);
  const list =
    lists.find((l) => l.id === selected) ??
    lists.find((l) => l.id === bindings.calendarId) ??
    lists[0];
  return (
    <Card
      id="reminders-catalog"
      aria-labelledby="reminders-catalog-title"
      tabIndex={-1}
      onPointerDownCapture={feedback.track}
    >
      <div className="settings-section-heading flex-wrap" data-settings-feedback-anchor>
        <h2 id="reminders-catalog-title">{tr('管理 Apple 群组、列表与分区')}</h2>
        <div className="ms-auto flex min-w-0 items-center gap-2" data-settings-search-ignore>
          <IconButton
            aria-label={tr('刷新目录')}
            title={tr('刷新目录')}
            disabled={busy}
            onClick={() => void refresh()}
          >
            <Icon name="refresh" />
          </IconButton>
          {lists.length > 1 && (
            <ReminderListSelect
              lists={lists}
              value={list?.id ?? ''}
              aria-label={tr('选择管理的列表')}
              disabled={busy}
              onChange={(e) => setSelected(e.target.value)}
            />
          )}
          {lists.length === 1 && (
            <span className="settings-description wrap-anywhere">{listPath(list)}</span>
          )}
        </div>
      </div>
      <div data-settings-search-ignore className="space-y-3">
        <TaskSettingsFeedback
          notice={catalogNotice}
          target={feedback.target}
          busy={busy}
          review={review}
        />
        {!notice && (needsUpdate || (!list && !busy)) && (
          <p className="settings-description" role="status">
            {tr(needsUpdate ? updateConnector : '提醒事项没有列表')}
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
    </Card>
  );
}
