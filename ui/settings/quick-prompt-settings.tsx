import { useEffect, useRef, useState } from 'react';
import { useLocale } from '../shared/use-locale';
import { tr } from '../shared/i18n.js';
/* [INPUT]: Shared settings editor and legacy click-mode preference.
 * [OUTPUT]: Inline phrase editing with on-demand names, global name-only display and execution mode using the shared save queue.
 * [POS]: Functional settings only; shared model configuration lives in model-settings.
 * [PROTOCOL]: 变更时更新此头部，然后检查 AGENTS.md。 */
import { usePromptKeys, useSettingsListMotion } from './settings-list-motion';
import { IconButton } from './components/ui/button';
import { Input } from './components/ui/input';
import { Card } from './components/ui/card';
import type { View } from './api';
import type { SettingsEditor } from './use-settings-form';
import { Icon } from '../shared/icons/react';
import { ConfirmationButton } from './settings-confirmation';
import { Field, Toggle } from './settings-controls';
import { quickPromptName } from '../shared/quick-prompts.js';
import { NativeSelect } from './components/ui/native-select';
import { SettingsDisclosure } from './settings-disclosure';
export function QuickPromptSettings({
  editor,
  appearance,
}: {
  editor: SettingsEditor;
  appearance?: View['panelPreferences'];
}) {
  useLocale();
  const { form, saved, change } = editor;
  const listRef = useSettingsListMotion();
  const { keys: promptKeys, trackRemoval } = usePromptKeys(
    form?.quickPrompts ?? [],
    saved?.configurationRevision,
  );
  const [editingLabelKey, setEditingLabelKey] = useState<string | null>(null);
  const labelInputRef = useRef<HTMLInputElement>(null);
  const labelButtonRef = useRef<HTMLButtonElement>(null);

  useEffect(() => {
    if (editingLabelKey && !promptKeys.includes(editingLabelKey)) {
      setEditingLabelKey(null);
    }
  }, [editingLabelKey, promptKeys]);

  useEffect(() => {
    if (editingLabelKey) {
      labelInputRef.current?.focus();
    }
  }, [editingLabelKey]);

  if (!form || !saved) return null;
  return (
    <div data-settings-page="prompts">
      <SettingsDisclosure
        id="quick-prompt-display"
        className="settings-disclosure settings-subsection"
        initiallyOpen={false}
      >
        <summary>
          <span>
            <span className="settings-disclosure-title">{tr('显示与操作')}</span>
            <span className="settings-disclosure-summary">{tr('名称显示与点击发送方式')}</span>
          </span>
          <Icon name="chevron-right" />
        </summary>
        <div className="settings-disclosure-content settings-control-group">
          <Toggle
            id="quick-prompt-label-only"
            label={tr('仅显示名称')}
            checked={form.quickPromptLabelOnly ?? false}
            onChange={(value) => change('quickPromptLabelOnly', value)}
          />
          <Field id="quick-prompt-click" label={tr('指令执行模式')}>
            <NativeSelect
              id="quick-prompt-click"
              controlWidth="command"
              value={form.quickPromptClickMode ?? appearance?.ui.promptClickMode ?? 'fill'}
              onChange={(e) =>
                change('quickPromptClickMode', e.target.value as 'fill' | 'direct' | 'hybrid')
              }
            >
              <option value="fill">{tr('仅填入')}</option>
              <option value="direct">{tr('直接发送')}</option>
              <option value="hybrid">{tr('单击填入 · 双击发送')}</option>
            </NativeSelect>
          </Field>
        </div>
      </SettingsDisclosure>
      <Card tabIndex={-1} id="settings-quick-prompts" aria-labelledby="quick-prompts-title">
        <h2 id="quick-prompts-title">{tr('提示词列表')}</h2>
        <div
          ref={listRef}
          data-settings-list="quick-prompts"
          className="settings-entry-list"
          data-settings-search-ignore
        >
          {form.quickPrompts.map((item, index) => {
            const rowKey = promptKeys[index];
            const trimmedLabel = item.label.trim();
            const trimmedPrompt = item.prompt.trim();
            const hasDistinctLabel = Boolean(trimmedLabel && trimmedLabel !== trimmedPrompt);
            const isEditingLabel = editingLabelKey === rowKey;
            return (
              <div
                key={rowKey}
                data-settings-list-item={rowKey}
                className="settings-entry settings-prompt-entry"
              >
                <div className="settings-prompt-main">
                  <textarea
                    aria-label={tr('常用提示词 {{value1}} 内容', { value1: index + 1 })}
                    value={item.prompt}
                    maxLength={4000}
                    required
                    rows={1}
                    placeholder={tr('指令内容')}
                    className="settings-entry-content"
                    onChange={(e) =>
                      change(
                        'quickPrompts',
                        form.quickPrompts.map((p, i) =>
                          i === index ? { ...p, prompt: e.target.value } : p,
                        ),
                      )
                    }
                  />
                  {isEditingLabel ? (
                    <Input
                      ref={labelInputRef}
                      className="settings-entry-name"
                      aria-label={tr('常用提示词 {{value1}} 名称', { value1: index + 1 })}
                      value={item.label}
                      maxLength={20}
                      placeholder={tr('短名称（选填）')}
                      onChange={(e) =>
                        change(
                          'quickPrompts',
                          form.quickPrompts.map((p, i) =>
                            i === index ? { ...p, label: e.target.value } : p,
                          ),
                        )
                      }
                      onKeyDown={(event) => {
                        if (
                          (event.key === 'Escape' || event.key === 'Enter') &&
                          !event.nativeEvent.isComposing &&
                          event.nativeEvent.keyCode !== 229
                        ) {
                          event.preventDefault();
                          event.stopPropagation();
                          // Move focus before unmounting so the form can save on blur.
                          labelButtonRef.current?.focus({ preventScroll: true });
                          setEditingLabelKey(null);
                        }
                      }}
                    />
                  ) : hasDistinctLabel ? (
                    <span className="settings-prompt-label-tag">{trimmedLabel}</span>
                  ) : null}
                </div>
                <div className="settings-prompt-actions">
                  <IconButton
                    ref={isEditingLabel ? labelButtonRef : undefined}
                    variant="ghost"
                    aria-label={tr('常用提示词 {{value1}} 名称', { value1: index + 1 })}
                    aria-expanded={isEditingLabel}
                    title={tr(isEditingLabel ? '完成编辑' : '短名称（选填）')}
                    onClick={() => setEditingLabelKey(isEditingLabel ? null : rowKey)}
                  >
                    <Icon name={isEditingLabel ? 'check' : 'pencil'} />
                  </IconButton>
                  <ConfirmationButton
                    type="button"
                    variant="ghost"
                    size="icon"
                    aria-label={tr('删除常用提示词 {{value1}}', { value1: index + 1 })}
                    revision={saved.configurationRevision}
                    disabled={editor.saving || editor.remoteChanged}
                    title={tr('删除提示词“{{value1}}”？', {
                      value1: quickPromptName(item) || tr('未命名'),
                    })}
                    description={tr('会删除这条常用提示词的名称与内容，其他提示词保持不变。')}
                    confirmLabel={tr('确认删除')}
                    onConfirm={() =>
                      trackRemoval(index, () =>
                        editor.removeEntry('prompt', index, saved.configurationRevision),
                      )
                    }
                  >
                    <Icon name="trash" />
                  </ConfirmationButton>
                </div>
              </div>
            );
          })}
          <IconButton
            variant="outline"
            data-settings-list-item="add"
            aria-label={tr('添加提示词')}
            title={tr('添加提示词')}
            disabled={form.quickPrompts.length >= 8}
            onClick={() =>
              change('quickPrompts', [...form.quickPrompts, { label: '', prompt: '' }])
            }
          >
            <Icon name="plus" />
          </IconButton>
        </div>
      </Card>
    </div>
  );
}
