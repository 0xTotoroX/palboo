/* [INPUT]: Appearance and startup preferences, app mode and update APIs.
 * [OUTPUT]: General preferences and the shared inline disclosure for optional system sections.
 * [POS]: System settings presentation; reuses the existing independent save and update flows.
 * [PROTOCOL]: 变更时更新此头部，然后检查 AGENTS.md。 */
import { useRef, useState, type ComponentProps } from 'react';
import { tr } from '../shared/i18n.js';
import { useLocale } from '../shared/use-locale';
import { AppModeSettings } from './app-mode-settings';
import { Card } from './components/ui/card';
import { LanguageSettings } from './language-settings';
import { StartupSettings } from './startup-settings';
import { LifecyclePreviewSettings } from './lifecycle-preview';
import { SettingsDisclosure } from './settings-disclosure';
import { Icon } from '../shared/icons/react';
import { request, type View } from './api';
import type { AppearanceSettings } from '../shared/contracts';
import { Feedback, Toggle } from './settings-controls';
import type { SettingsEditor } from './use-settings-form';

export function SystemSettingsGroup({
  title,
  children,
  ...props
}: Omit<ComponentProps<'details'>, 'open'> & { title: string }) {
  return (
    <SettingsDisclosure
      {...props}
      className="settings-disclosure settings-subsection settings-system-disclosure"
      data-settings-page="general"
    >
      <summary data-settings-navigation>
        <span className="settings-disclosure-title">{title}</span>
        <Icon name="chevron-right" />
      </summary>
      <div className="settings-disclosure-content">{children}</div>
    </SettingsDisclosure>
  );
}

export function GeneralSettings({
  live,
  view,
  appearance,
  editor,
  advanced = false,
  onAppearanceSaved,
}: {
  live: boolean;
  view: View | null;
  appearance?: AppearanceSettings;
  editor: SettingsEditor;
  advanced?: boolean;
  onAppearanceSaved?: (next: AppearanceSettings) => void;
}) {
  useLocale();
  const prefs = appearance ?? view?.panelPreferences;
  const pending = useRef(false);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');
  async function setMode(enabled: boolean) {
    if (!live || !prefs || pending.current) return;
    pending.current = true;
    setSaving(true);
    setError('');
    try {
      const current = await request<AppearanceSettings>('appearance');
      const saved = await request<AppearanceSettings>('appearance', {
        expectedRevision: current.revision,
        settingsAdvanced: enabled,
      });
      onAppearanceSaved?.(saved);
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : tr('保存失败'));
    } finally {
      pending.current = false;
      setSaving(false);
    }
  }
  return (
    <div className="settings-general">
      <Card id="settings-general-preferences">
        <Toggle
          id="settings-advanced"
          label={tr('高级设置')}
          checked={advanced}
          disabled={!live || !prefs || saving}
          onChange={(value) => void setMode(value)}
        />
        <Feedback text={error} failed={!!error} />
        <div hidden={!advanced} data-settings-advanced-only>
          <LanguageSettings live={live && advanced} value={prefs} onSaved={onAppearanceSaved} />
        </div>
      </Card>
      <Card id="settings-startup" hidden={!advanced} data-settings-advanced-only>
        <h2>{tr('启动')}</h2>
        {advanced && (
          <StartupSettings
            value={prefs}
            live={live}
            outsideAvailable={editor.saved?.popoutSupported === true}
          />
        )}
      </Card>
      <SettingsDisclosure
        hidden={!advanced}
        data-settings-advanced-only
        id="settings-lifecycle-more"
        className="settings-disclosure settings-subsection"
        initiallyOpen={false}
      >
        <summary>
          <span>
            <span className="settings-disclosure-title">{tr('启停反馈')}</span>
            <span className="settings-disclosure-summary">{tr('启动与退出提示方式')}</span>
          </span>
          <Icon name="chevron-right" />
        </summary>
        <div className="settings-disclosure-content">
          {advanced && <LifecyclePreviewSettings value={prefs} live={live} />}
        </div>
      </SettingsDisclosure>
      <AppModeSettings live={live} editor={editor} advanced={advanced} />
    </div>
  );
}
