import { useState } from 'react';
import { Notice } from './settings-controls';
import { directionCopy } from './direction-copy';
import { useLocale } from '../shared/use-locale';
import { tr } from '../shared/i18n.js';
/*
 * [INPUT]: 共用设置草稿、版本化保存队列和判断服务凭据状态。
 * [OUTPUT]: 生成时机、方向来源、可拖动排序的方向与条件显示的 Jev 配置；选择小面板和方向库二级页分离。
 * [POS]: Web 设置中的 Stepwise 方向配置，不在日常面板增加控制项。
 * [PROTOCOL]: 变更时更新此头部，然后检查 AGENTS.md。
 */
import { useSettingsListMotion } from './settings-list-motion';
import { SettingsCollapse } from './settings-collapse';
import { SettingsSortableList } from './settings-sortable-list';
import { Icon } from '../shared/icons/react';
import { Card, ControlGroup } from './components/ui/card';
import { ChoiceField, Field } from './settings-controls';
import { Input } from './components/ui/input';
import { IconButton } from './components/ui/button';
import { NativeSelect } from './components/ui/native-select';
import { ModelApiKey, DeleteModelApiKey } from './model-credentials';
import { DirectionLibrary } from './direction-library';
import { DirectionPicker } from './direction-picker';
import type { SettingsEditor } from './use-settings-form';
import type { EditableSettings } from '../shared/contracts';

export function DirectionSettings({ editor }: { editor: SettingsEditor }) {
  useLocale();
  const [interacted, setInteracted] = useState(false);
  const { form: draft, saved: baseline, change, schedule } = editor;
  const form = draft!,
    saved = baseline!;
  const listRef = useSettingsListMotion<HTMLElement>();
  const library = form.directionLibrary;
  function slots(ids: string[]) {
    change('selectedDirections', ids);
    schedule();
  }
  return (
    <>
      <Card
        ref={listRef}
        tabIndex={-1}
        id="settings-directions"
        aria-labelledby="direction-title"
        onChangeCapture={() => setInteracted(true)}
      >
        <div className="settings-section-heading direction-section-heading">
          <h2 id="direction-title">{tr('建议生成')}</h2>
          <DirectionLibrary editor={editor} />
        </div>
        <ControlGroup>
          <ChoiceField
            id="generation-mode"
            label={tr('生成方式')}
            value={form.generationMode}
            options={[
              ['manual', tr('手动刷新')],
              ['auto', tr('自动生成')],
            ]}
            onValueChange={(value, button) => {
              setInteracted(true);
              editor.trackFeedback(button);
              change('generationMode', value);
              schedule(button.form ?? undefined);
            }}
          />
          <Field id="direction-source" label={tr('方向来源')}>
            <NativeSelect
              id="direction-source"
              controlWidth="short"
              value={form.directionSource}
              onChange={(e) =>
                change('directionSource', e.target.value as EditableSettings['directionSource'])
              }
            >
              <option value="auto">{tr('自动探索')}</option>
              <option value="manual">{tr('我来选择')}</option>
              <option value="smart">{tr('智能挑选（实验）')}</option>
            </NativeSelect>
          </Field>
          <SettingsCollapse open={form.directionSource !== 'manual'} unmountOnExit>
            <Field id="max-items" label={tr('最多建议数量')}>
              <Input
                id="max-items"
                type="number"
                min="1"
                max="6"
                value={form.maxItems}
                onChange={(e) => change('maxItems', Number(e.target.value))}
              />
            </Field>
          </SettingsCollapse>
          <SettingsCollapse open={form.directionSource === 'manual'} unmountOnExit>
            <div className="settings-field direction-selection">
              <span id="selected-directions-label" className="direction-selection-label">
                {tr('已选方向')}
              </span>
              <div
                role="group"
                aria-labelledby="selected-directions-label"
                data-settings-list="direction-slots"
                className="direction-slots"
                data-settings-search-ignore
              >
                <SettingsSortableList ids={form.selectedDirections} onReorder={slots}>
                  {(rowProps) =>
                    form.selectedDirections.map((id, index) => (
                      <div
                        key={id}
                        data-settings-list-item={id}
                        className="direction-slot"
                        {...rowProps(id)}
                        aria-label={tr('方向 {{value1}}：{{value2}}', {
                          value1: index + 1,
                          value2:
                            directionCopy(
                              library.find((item) => item.id === id),
                              saved.builtInDirections,
                            ) || tr('未命名方向'),
                        })}
                      >
                        <span className="direction-slot-number">{index + 1}</span>
                        <span className="direction-slot-name" id={`direction-slot-${index}`}>
                          {directionCopy(
                            library.find((item) => item.id === id),
                            saved.builtInDirections,
                          ) || tr('未命名方向')}
                        </span>
                        <IconButton
                          aria-label={tr('移除方向位置 {{value1}}', { value1: index + 1 })}
                          onClick={() =>
                            slots(form.selectedDirections.filter((_, i) => i !== index))
                          }
                        >
                          <Icon name="minus" />
                        </IconButton>
                      </div>
                    ))
                  }
                </SettingsSortableList>
                <div data-settings-list-item="add">
                  <DirectionPicker
                    library={library}
                    builtIns={saved.builtInDirections}
                    selected={form.selectedDirections}
                    onSelect={(id) => slots([...form.selectedDirections, id])}
                  />
                </div>
                {interacted && !form.selectedDirections.length && (
                  <Notice>{tr('请选择至少一个方向后再生成。')}</Notice>
                )}
              </div>
            </div>
          </SettingsCollapse>
        </ControlGroup>
      </Card>
      <SettingsCollapse open={form.directionSource === 'smart'} unmountOnExit>
        <Card id="settings-jev-advanced" aria-labelledby="jev-service-title">
          <h2 id="jev-service-title">{tr('智能挑选服务')}</h2>
          <div className="space-y-5">
            <label className="settings-row-label flex gap-2">
              <input
                className="mt-1 self-start"
                type="checkbox"
                checked={form.jev.consent}
                onChange={(e) => {
                  change('jev', { ...form.jev, consent: e.target.checked });
                  if (e.target.checked) schedule();
                }}
              />
              {tr(
                '我同意将最近一问一答发送到下方 Jev 判断服务。它使用独立密钥和额度；切回其他模式后不再请求。',
              )}
            </label>
            <Field id="jev-endpoint" label={tr('Jev 请求地址')}>
              <Input
                id="jev-endpoint"
                type="url"
                required
                value={form.jev.endpoint}
                onChange={(e) =>
                  change('jev', { ...form.jev, endpoint: e.target.value, consent: false })
                }
              />
            </Field>
            <Field id="jev-model" label={tr('Jev 模型')}>
              <Input
                id="jev-model"
                required
                value={form.jev.model}
                onChange={(e) => change('jev', { ...form.jev, model: e.target.value })}
              />
            </Field>
            <ModelApiKey editor={editor} busy={editor.saving} kind="jev" />
            {saved.storedJevApiKey && (
              <DeleteModelApiKey editor={editor} busy={editor.saving} kind="jev" />
            )}
            {interacted &&
              saved.directionSource === 'smart' &&
              saved.jev.consent &&
              !saved.jevKeyConfigured && (
                <Notice>{tr('尚未连接：可保存密钥，或在后台环境设置 TYPESAFE_API_KEY。')}</Notice>
              )}
          </div>
        </Card>
      </SettingsCollapse>
    </>
  );
}
