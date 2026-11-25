import { Feedback } from './settings-controls';
import { useLocale } from '../shared/use-locale';
import { tr } from '../shared/i18n.js';
/* [INPUT]: 模型状态、带修订校验的保存与刷新操作、共用候选与列表排序控件。
 * [OUTPUT]: 可搜索/分类的模型分组、固定搜索、按选择出现的底部批量操作与拖动排序；删除和恢复分类统一确认并校验修订。
 * [POS]: 只管理模型展示偏好，不切换模型或修改预设。
 * [PROTOCOL]: 变更时更新此头部，然后检查 AGENTS.md。 */
import { SettingsDetail } from './settings-detail';
import { SettingsCollapse } from './settings-collapse';
import { useSettingsListMotion } from './settings-list-motion';
import { useState } from 'react';
import { SettingsSortableList, replaceVisibleOrder } from './settings-sortable-list';
import { ConfirmationButton } from './settings-confirmation';
import { Button, IconButton } from './components/ui/button';
import { Input } from './components/ui/input';
import { NativeSelect } from './components/ui/native-select';
import { SuggestionInput } from './components/ui/suggestion-input';
import { ActionIcon, type ActionState } from './components/ui/action-feedback';
import { Icon } from '../shared/icons/react';
import {
  automaticManufacturer,
  manufacturer,
  manufacturerNames,
  manufacturerLabel,
  manufacturerValue,
  groupedModels,
  orderedModelIds,
  type Model,
  type ModelState,
  type ModelPreferences,
  type ModelOverride,
} from '../features/model/catalog';

export function ModelOrganization({
  state,
  busy,
  save,
  refresh,
  feedback,
}: {
  state: ModelState;
  busy: boolean;
  save: (patch: Partial<ModelPreferences>) => Promise<boolean>;
  refresh: () => Promise<boolean>;
  feedback?: string;
}) {
  useLocale();
  const listRef = useSettingsListMotion();
  const [refreshState, setRefreshState] = useState<ActionState>('idle');
  const prefs = state.preferences;
  const [selected, setSelected] = useState<string[]>([]);
  const [newName, setNewName] = useState('');
  const [names, setNames] = useState<Record<string, string>>({});
  const [maker, setMaker] = useState('');
  const [destination, setDestination] = useState('');
  const [query, setQuery] = useState('');
  const [category, setCategory] = useState('all');
  const [bulkMode, setBulkMode] = useState('group');
  const [detail, setDetail] = useState<string | null>(null);
  const available = state.snapshot.models;
  const remembered = [
    ...new Set([
      ...(prefs.modelOrder || []),
      ...prefs.pinned,
      ...Object.keys(prefs.modelOverrides || {}),
      ...prefs.presets.map((p) => p.selection.model),
    ]),
  ];
  const models: Model[] = [
    ...available,
    ...remembered
      .filter((id) => !available.some((m) => m.id === id))
      .map((id) => ({ id, label: id, reasoning: [], fast: false })),
  ];
  const groups = groupedModels(models, prefs, true);
  const term = query.trim().toLocaleLowerCase();
  const categoryId = category === 'all' || groups.some((g) => g.id === category) ? category : 'all';
  const visibleGroups = groups
    .filter((group) => categoryId === 'all' || group.id === categoryId)
    .map((group) => ({
      ...group,
      models: group.models.filter(
        (model) =>
          !term ||
          `${model.label} ${model.id} ${manufacturer(model, prefs)} ${group.name}`
            .toLocaleLowerCase()
            .includes(term),
      ),
    }))
    .filter((group) => !term || group.models.length);
  const visibleModels = visibleGroups.flatMap((group) => group.models);
  const order = orderedModelIds(models, prefs);
  const groupOrder = [...new Set([...(prefs.groupOrder || []), ...groups.map((g) => g.id)])];
  const blocked = busy || !selected.length;
  async function updateSelected(update: (value: ModelOverride) => ModelOverride) {
    const overrides = { ...prefs.modelOverrides };
    for (const id of selected) {
      const value = update({ ...overrides[id] });
      if (value.manufacturer || value.groupId) overrides[id] = value;
      else delete overrides[id];
    }
    return save({ modelOverrides: overrides });
  }
  async function deleteGroup(id: string) {
    const overrides = Object.fromEntries(
      Object.entries(prefs.modelOverrides || {}).map(([key, item]) => {
        const next = { ...item };
        if (next.groupId === id) delete next.groupId;
        return [key, next];
      }),
    );
    const ok = await save({
      groups: (prefs.groups || []).filter((g) => g.id !== id),
      modelOverrides: overrides,
      groupOrder: groupOrder.filter((key) => key !== `custom:${id}`),
      expandedGroups: prefs.expandedGroups?.filter((key) => key !== `custom:${id}`),
    });
    if (ok && destination === id) setDestination('');
    return ok;
  }
  return (
    <SettingsDetail
      id="model-organization"
      title={tr('模型分组')}
      toolbar={
        <>
          <div className="settings-catalog-tools" data-settings-feedback-anchor>
            <Input
              type="search"
              aria-label={tr('搜索模型')}
              placeholder={tr('搜索模型或厂家')}
              value={query}
              onChange={(e) => setQuery(e.target.value)}
            />
            <NativeSelect
              aria-label={tr('筛选模型分组')}
              value={categoryId}
              onChange={(e) => setCategory(e.target.value)}
            >
              <option value="all">{tr('全部分组')}</option>
              {groups.map((group) => (
                <option key={group.id} value={group.id}>
                  {group.name}
                </option>
              ))}
            </NativeSelect>
            <IconButton
              variant="outline"
              aria-label={tr('刷新可用模型')}
              disabled={busy || !prefs.enabled}
              onClick={async () => {
                setRefreshState('pending');
                try {
                  setRefreshState((await refresh()) ? 'success' : 'idle');
                } catch {
                  setRefreshState('idle');
                }
              }}
              aria-busy={refreshState === 'pending'}
            >
              <ActionIcon name="refresh" state={refreshState} />
            </IconButton>
          </div>
          <div className="settings-catalog-selection" data-settings-navigation>
            <Button
              type="button"
              variant="ghost"
              disabled={busy || !visibleModels.length}
              onClick={() =>
                setSelected([...new Set([...selected, ...visibleModels.map((m) => m.id)])])
              }
            >
              {tr('全选当前列表')}
            </Button>
          </div>
        </>
      }
      footer={
        <>
          <SettingsCollapse open={selected.length > 0}>
            <fieldset
              disabled={busy || !selected.length}
              className="settings-catalog-bulk"
              aria-label={tr('批量调整')}
              data-settings-feedback-anchor
            >
              <div className="settings-catalog-selection" data-settings-navigation>
                <span role="status" className="mr-auto">
                  {tr('已选 {{count}} 项', { count: selected.length })}
                </span>
                <Button type="button" variant="ghost" onClick={() => setSelected([])}>
                  {tr('取消选择')}
                </Button>
              </div>
              <div className="settings-catalog-bulk-controls">
                <NativeSelect
                  aria-label={tr('批量操作')}
                  value={bulkMode}
                  onChange={(e) => setBulkMode(e.target.value)}
                >
                  <option value="group">{tr('移动分组')}</option>
                  <option value="maker">{tr('指定厂家')}</option>
                  <option value="reset">{tr('恢复自动分类')}</option>
                </NativeSelect>
                <div hidden={bulkMode !== 'maker'} className="settings-catalog-bulk-value">
                  <SuggestionInput
                    aria-label={tr('批量指定厂家')}
                    options={manufacturerNames.map(manufacturerLabel)}
                    placeholder={tr('选择或填写厂家')}
                    maxLength={60}
                    value={manufacturerLabel(maker)}
                    onValueChange={(name) => setMaker(manufacturerValue(name))}
                  />
                  <IconButton
                    variant="outline"
                    aria-label={tr('指定厂家')}
                    disabled={blocked || !maker.trim()}
                    onClick={() =>
                      void updateSelected((value) => ({ ...value, manufacturer: maker.trim() }))
                    }
                  >
                    <Icon name="check" />
                  </IconButton>
                </div>
                <div hidden={bulkMode !== 'group'} className="settings-catalog-bulk-value">
                  <NativeSelect
                    aria-label={tr('批量移动分组')}
                    value={destination}
                    onChange={(e) => setDestination(e.target.value)}
                  >
                    <option value="">{tr('按厂家归类')}</option>
                    {(prefs.groups || []).map((group) => (
                      <option key={group.id} value={group.id}>
                        {group.name}
                      </option>
                    ))}
                  </NativeSelect>
                  <IconButton
                    variant="outline"
                    aria-label={tr('移动模型')}
                    disabled={
                      blocked || (!!destination && !prefs.groups?.some((g) => g.id === destination))
                    }
                    onClick={() =>
                      void updateSelected((value) => {
                        delete value.groupId;
                        return destination ? { ...value, groupId: destination } : value;
                      })
                    }
                  >
                    <Icon name="check" />
                  </IconButton>
                </div>
                <div hidden={bulkMode !== 'reset'} className="settings-actions">
                  <ConfirmationButton
                    type="button"
                    variant="outline"
                    disabled={blocked}
                    revision={state.revision}
                    title={tr('恢复 {{value1}} 个模型的自动分类？', { value1: selected.length })}
                    description={tr('会移除所选模型的手动厂家与分组归属，保留常用、预设和排序。')}
                    confirmLabel={tr('确认恢复')}
                    onConfirm={() => updateSelected(() => ({}))}
                  >
                    {tr('恢复自动分类')}
                  </ConfirmationButton>
                </div>
              </div>
            </fieldset>
          </SettingsCollapse>
          {feedback && <Feedback text={feedback} failed />}
          {!feedback && busy && (
            <Feedback text={refreshState === 'pending' ? tr('正在刷新…') : tr('正在保存…')} />
          )}
        </>
      }
    >
      <div ref={listRef} data-settings-list="model-groups" className="space-y-5">
        <form
          data-settings-feedback-anchor
          className="flex flex-wrap gap-2"
          onSubmit={(event) => {
            event.preventDefault();
            void save({
              groups: [...(prefs.groups || []), { id: crypto.randomUUID(), name: newName.trim() }],
            }).then((ok) => {
              if (ok) setNewName('');
            });
          }}
        >
          <Input
            className="min-w-0 flex-1 basis-40"
            aria-label={tr('新模型分组名称')}
            placeholder={tr('新分组名称')}
            maxLength={60}
            disabled={busy}
            value={newName}
            onChange={(e) => setNewName(e.target.value)}
          />
          <IconButton
            type="submit"
            variant="outline"
            aria-label={tr('新增分组')}
            disabled={busy || !newName.trim()}
          >
            <Icon name="plus" />
          </IconButton>
        </form>
        {!models.length && (
          <p className="text-muted-foreground">{tr('暂无模型。开启模型切换后刷新可用列表。')}</p>
        )}
        {term && !visibleGroups.length && (
          <p role="status" className="settings-feedback">
            {tr('没有匹配的模型')}
          </p>
        )}
        <SettingsSortableList
          ids={visibleGroups.map((g) => g.id)}
          disabled={busy || !!term || categoryId !== 'all'}
          onReorder={(next) => void save({ groupOrder: replaceVisibleOrder(groupOrder, next) })}
        >
          {(groupProps) =>
            visibleGroups.map((group) => {
              const custom = prefs.groups?.find((g) => `custom:${g.id}` === group.id);
              return (
                <section
                  key={group.id}
                  data-settings-list-item={group.id}
                  data-settings-list={group.id}
                  className="space-y-2"
                  aria-label={tr('分组：{{value1}}', { value1: group.name })}
                >
                  <div
                    {...groupProps(group.id)}
                    aria-label={tr('排序分组 {{value1}}', { value1: group.name })}
                    className="model-organization-heading"
                  >
                    <h2 className="settings-detail-subtitle mr-auto">
                      {group.name} · {group.models.length}
                    </h2>
                  </div>
                  {custom && (
                    <form
                      data-settings-feedback-anchor
                      className="flex flex-wrap gap-2"
                      onSubmit={(e) => {
                        e.preventDefault();
                        void save({
                          groups: prefs.groups!.map((g) =>
                            g.id === custom.id ? { ...g, name: (names[g.id] ?? g.name).trim() } : g,
                          ),
                        }).then((ok) => {
                          if (ok)
                            setNames((drafts) => {
                              const next = { ...drafts };
                              delete next[custom.id];
                              return next;
                            });
                        });
                      }}
                    >
                      <Input
                        className="min-w-0 flex-1 basis-32"
                        aria-label={tr('分组名称 {{value1}}', { value1: custom.name })}
                        maxLength={60}
                        disabled={busy}
                        value={names[custom.id] ?? custom.name}
                        onChange={(e) => setNames({ ...names, [custom.id]: e.target.value })}
                      />
                      <IconButton
                        type="submit"
                        aria-label={tr('保存分组名称 {{value1}}', { value1: custom.name })}
                        disabled={
                          busy ||
                          !(names[custom.id] || '').trim() ||
                          names[custom.id]?.trim() === custom.name
                        }
                      >
                        <Icon name="check" />
                      </IconButton>
                      <ConfirmationButton
                        type="button"
                        variant="ghost"
                        disabled={busy}
                        revision={state.revision}
                        title={tr('删除分组“{{value1}}”？', { value1: custom.name })}
                        description={tr('组内模型会回到厂家分类，常用、预设和模型本身保持不变。')}
                        confirmLabel={tr('确认删除')}
                        onConfirm={() => deleteGroup(custom.id)}
                        size="icon"
                        aria-label={tr('删除分组 {{value1}}', { value1: custom.name })}
                      >
                        <Icon name="trash" />
                      </ConfirmationButton>
                    </form>
                  )}
                  <SettingsSortableList
                    ids={group.models.map((m) => m.id)}
                    disabled={busy || !!term}
                    onReorder={(next) =>
                      void save({ modelOrder: replaceVisibleOrder(order, next) })
                    }
                  >
                    {(modelProps) =>
                      group.models.map((model) => {
                        const manual = prefs.modelOverrides?.[model.id];
                        const offline = !available.some((m) => m.id === model.id);
                        const annotations = [
                          custom
                            ? manufacturerLabel(manufacturer(model, prefs)) || tr('未分类')
                            : '',
                          manual?.manufacturer || manual?.groupId ? tr('手动') : '',
                          prefs.pinned.includes(model.id) ? tr('常用') : '',
                          offline ? tr('暂不可用') : '',
                        ].filter(Boolean);
                        return (
                          <div
                            key={model.id}
                            data-settings-list-item={model.id}
                            className="model-organization-row"
                            data-model-id={model.id}
                            {...modelProps(model.id)}
                            aria-label={tr('排序模型 {{value1}}', { value1: model.label })}
                          >
                            <label className="flex min-w-0 flex-1 items-start gap-3">
                              <input
                                type="checkbox"
                                className="mt-1 shrink-0"
                                aria-label={tr('选择 {{value1}}', { value1: model.label })}
                                checked={selected.includes(model.id)}
                                disabled={busy}
                                onChange={(e) =>
                                  setSelected(
                                    e.target.checked
                                      ? [...selected, model.id]
                                      : selected.filter((id) => id !== model.id),
                                  )
                                }
                              />
                              <span className="min-w-0 break-words">
                                <span className="settings-row-label">{model.label}</span>
                                {models.some(
                                  (other) => other.id !== model.id && other.label === model.label,
                                ) && (
                                  <span className="block break-all text-muted-foreground">
                                    {model.id}
                                  </span>
                                )}
                                {!!annotations.length && (
                                  <span className="block text-muted-foreground">
                                    {annotations.join(' · ')}
                                  </span>
                                )}
                              </span>
                            </label>
                            <div className="flex flex-wrap gap-1">
                              <IconButton
                                aria-expanded={detail === model.id}
                                aria-label={tr('详情 {{value1}}', { value1: model.label })}
                                onClick={() => setDetail(detail === model.id ? null : model.id)}
                              >
                                <Icon name="more" />
                              </IconButton>
                            </div>
                            <SettingsCollapse
                              open={detail === model.id}
                              unmountOnExit
                              outerClassName="basis-full"
                              className="space-y-2 break-all text-muted-foreground"
                            >
                              <div>{model.id}</div>
                              <div>
                                {tr('自动识别：')}
                                {automaticManufacturer(model) || tr('未分类')}
                              </div>
                              {(manual?.manufacturer || manual?.groupId) && (
                                <ConfirmationButton
                                  type="button"
                                  variant="ghost"
                                  disabled={busy}
                                  revision={state.revision}
                                  title={tr('恢复“{{value1}}”的自动分类？', {
                                    value1: model.label,
                                  })}
                                  description={tr(
                                    '会移除这个模型的手动厂家与分组归属，保留常用和预设。',
                                  )}
                                  confirmLabel={tr('确认恢复')}
                                  onConfirm={() => {
                                    const overrides = { ...prefs.modelOverrides };
                                    delete overrides[model.id];
                                    return save({ modelOverrides: overrides });
                                  }}
                                >
                                  {tr('恢复自动')}
                                </ConfirmationButton>
                              )}
                            </SettingsCollapse>
                          </div>
                        );
                      })
                    }
                  </SettingsSortableList>
                </section>
              );
            })
          }
        </SettingsSortableList>
      </div>
    </SettingsDetail>
  );
}
