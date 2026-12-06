/* [INPUT]: Current Apple lists and sections, scoped revision-checked task commands.
 * [OUTPUT]: Edit a real Apple list or section within task settings. */
import { useState } from 'react';
import { tr } from '../shared/i18n.js';
import { Icon } from '../shared/icons/react';
import { useTasks, type Calendar } from '../features/board/api';
import { Button, IconButton } from './components/ui/button';
import { Input } from './components/ui/input';
import { NativeSelect } from './components/ui/native-select';

type Tasks = ReturnType<typeof useTasks>;
type Group = { id: string; name: string };
type CatalogAccount = { listIds: string[]; groups: Group[] };
type Kind = 'List' | 'Section';
type Mode = 'create' | 'rename' | 'delete';
type Edit = {
  mode: Mode;
  kind: Kind;
  id: string;
  original: string;
  title: string;
  requestId: string;
};

function Action({
  label,
  icon,
  disabled,
  onClick,
}: {
  label: string;
  icon: string;
  disabled?: boolean;
  onClick: () => void;
}) {
  return (
    <IconButton
      type="button"
      aria-label={label}
      title={label}
      disabled={disabled}
      onClick={onClick}
    >
      <Icon name={icon} />
    </IconButton>
  );
}

function ListEditor({
  list,
  tasks,
  onCreated,
  groups,
}: {
  list: Calendar;
  tasks: Tasks;
  onCreated: (id: string) => void;
  groups: Group[];
}) {
  const [targetGroup, setTargetGroup] = useState('same');
  const [edit, setEdit] = useState<Edit | null>(null);
  const { state, command, busy } = tasks;
  const writable = !!state?.hierarchyEditable && list.writable;
  const start = (mode: Mode, kind: Kind, id = '', original = '') =>
    setEdit({ mode, kind, id, original, title: original, requestId: crypto.randomUUID() });
  async function save() {
    if (!edit) return;
    const result = await command<{ id: string }>({
      op: 'editHierarchy',
      action: edit.mode + edit.kind,
      listId: list.id,
      ...(edit.mode === 'create' && edit.kind === 'List' && targetGroup !== 'same'
        ? { targetGroupId: targetGroup || null }
        : {}),
      ...(edit.kind === 'Section' && edit.id ? { sectionId: edit.id } : {}),
      ...(edit.mode === 'create'
        ? { requestId: edit.requestId }
        : { expectedTitle: edit.original }),
      ...(edit.mode === 'delete' ? {} : { title: edit.title.trim() }),
    });
    if (result) {
      setEdit(null);
      if (edit.mode === 'create' && edit.kind === 'List') onCreated(result.id.toUpperCase());
    }
  }
  const row = (kind: Kind, id: string, title: string) => (
    <div key={id} className="flex min-w-0 items-center gap-2">
      <Icon name={kind === 'List' ? 'folder' : 'outline'} />
      <span className="min-w-0 flex-1 break-words">{title}</span>
      {writable && (
        <>
          <Action
            label={tr('重命名「{{value1}}」', { value1: title })}
            icon="pencil"
            disabled={busy}
            onClick={() => start('rename', kind, id, title)}
          />
          <Action
            label={tr('删除「{{value1}}」', { value1: title })}
            icon="trash"
            disabled={busy || (kind === 'List' && id === state?.store.bindings.calendarId)}
            onClick={() => start('delete', kind, id, title)}
          />
        </>
      )}
    </div>
  );
  return (
    <div className="space-y-2">
      {row('List', list.id, list.title)}
      <div className="space-y-1 ps-5">
        {list.sections?.map((s) => row('Section', s.id, s.title))}
      </div>
      {writable && (
        <div className="flex flex-wrap gap-2">
          <Button
            type="button"
            variant="ghost"
            size="sm"
            disabled={busy}
            onClick={() => start('create', 'Section')}
          >
            <Icon name="plus" />
            {tr('新建分区')}
          </Button>
          {state?.store.bindings.allLists && (
            <Button
              type="button"
              variant="ghost"
              size="sm"
              disabled={busy}
              onClick={() => {
                setTargetGroup('same');
                start('create', 'List');
              }}
            >
              <Icon name="plus" />
              {tr('新建列表')}
            </Button>
          )}
        </div>
      )}
      {writable && edit && (
        <form
          className="flex flex-wrap items-center gap-2"
          onSubmit={(e) => {
            e.preventDefault();
            void save();
          }}
        >
          {edit.mode === 'create' && edit.kind === 'List' && (
            <NativeSelect
              aria-label={tr('所属群组')}
              disabled={busy}
              value={targetGroup}
              onChange={(e) => {
                setTargetGroup(e.target.value);
                setEdit({ ...edit, requestId: crypto.randomUUID() });
              }}
            >
              <option value="same">{tr('与当前列表同组')}</option>
              <option value="">{tr('账户顶层')}</option>
              {groups.map((g) => (
                <option key={g.id} value={g.id}>
                  {g.name}
                </option>
              ))}
            </NativeSelect>
          )}
          {edit.mode === 'delete' ? (
            <span className="settings-description">
              {tr('从 Apple 和 Palboo 删除「{{value1}}」？', { value1: edit.original })}
            </span>
          ) : (
            <Input
              autoFocus
              maxLength={100}
              className="min-w-24 flex-1"
              aria-label={tr(edit.kind === 'List' ? '列表名称' : '分区名称')}
              placeholder={tr(edit.kind === 'List' ? '列表名称' : '分区名称')}
              value={edit.title}
              disabled={busy}
              onChange={(e) =>
                setEdit({ ...edit, title: e.target.value, requestId: crypto.randomUUID() })
              }
            />
          )}
          <Button
            type="submit"
            variant="outline"
            size="sm"
            disabled={
              busy ||
              (edit.mode !== 'delete' &&
                (!edit.title.trim() || edit.title.trim() === edit.original))
            }
          >
            {tr(edit.mode === 'delete' ? '确认删除' : '保存')}
          </Button>
          <Button
            type="button"
            variant="ghost"
            size="sm"
            disabled={busy}
            onClick={() => setEdit(null)}
          >
            {tr('取消')}
          </Button>
        </form>
      )}
    </div>
  );
}

export function ReminderCatalog({ tasks }: { tasks: Tasks }) {
  const { state, busy, command } = tasks;
  const [accounts, setAccounts] = useState<CatalogAccount[]>([]);
  async function refresh() {
    const response = await command<{ accounts: CatalogAccount[] }>({ op: 'refreshHierarchy' });
    if (response) setAccounts(response.accounts);
  }
  const [selected, setSelected] = useState('');
  if (!state?.store.syncEnabled) return null;
  const { appleLists = [], bindings } = state.store;
  const lists = appleLists.filter((l) => bindings.allLists || l.id === bindings.calendarId);
  const list =
    lists.find((l) => l.id === selected) ??
    lists.find((l) => l.id === bindings.calendarId) ??
    lists[0];
  return (
    <details
      className="space-y-3"
      onToggle={(e) => {
        if (e.currentTarget.open) void refresh();
      }}
    >
      <summary className="settings-row-label cursor-pointer">{tr('管理 Apple 列表与分区')}</summary>
      <div className="flex items-center gap-2">
        <NativeSelect
          value={list?.id ?? ''}
          aria-label={tr('选择管理的列表')}
          disabled={!lists.length || busy}
          onChange={(e) => setSelected(e.target.value)}
        >
          {lists.map((l) => (
            <option key={l.id} value={l.id}>
              {[l.sourceTitle, l.group, l.title].filter(Boolean).join(' / ')}
            </option>
          ))}
        </NativeSelect>
        <Action
          label={tr('刷新目录')}
          icon="refresh"
          disabled={busy}
          onClick={() => void refresh()}
        />
      </div>
      {list && (
        <ListEditor
          groups={accounts.find((a) => a.listIds.includes(list.id))?.groups ?? []}
          key={list.id}
          list={list}
          tasks={tasks}
          onCreated={setSelected}
        />
      )}
      {state.hierarchyEditable === false && (
        <p className="settings-description">
          {tr('管理 Apple 列表与分区需要提醒事项连接器 build 11 或更高')}
        </p>
      )}
    </details>
  );
}
