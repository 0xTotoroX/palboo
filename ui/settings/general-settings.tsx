/* [INPUT]: Appearance and startup preferences, app mode and update APIs.
 * [OUTPUT]: Aligned language/startup, saved lifecycle preview, run mode and App update groups.
 * [POS]: System settings presentation; reuses the existing independent save and update flows.
 * [PROTOCOL]: 变更时更新此头部，然后检查 AGENTS.md。 */
import { tr } from '../shared/i18n.js';
import { useRef, useState } from 'react';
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

export function GeneralSettings({
  live,
  view,
  editor,
  advanced,
  onMode,
}: {
  live: boolean;
  view: View | null;
  editor: SettingsEditor;
  advanced: boolean;
  onMode: (appearance: AppearanceSettings) => void;
}) {
  useLocale();
  const pending = useRef(false);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');
  async function setMode(enabled: boolean) {
    if (!live || pending.current) return;
    pending.current = true;
    setSaving(true);
    setError('');
    try {
      const current = await request<AppearanceSettings>('appearance');
      onMode(
        await request<AppearanceSettings>('appearance', {
          expectedRevision: current.revision,
          settingsAdvanced: enabled,
        }),
      );
    } catch (reason) {
      setError((reason as Error).message);
    } finally {
      pending.current = false;
      setSaving(false);
    }
  }
  return (
    <div className="settings-general">
      <Card id="settings-startup">
        <h2>{tr(advanced ? '语言与启动' : '语言')}</h2>
        <LanguageSettings value={view?.panelPreferences} />
        {advanced && (
          <StartupSettings
            value={view?.panelPreferences}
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
          {advanced && <LifecyclePreviewSettings value={view?.panelPreferences} live={live} />}
        </div>
      </SettingsDisclosure>
      <AppModeSettings live={live} editor={editor} advanced={advanced} />
      <Card>
        <Toggle
          id="settings-advanced"
          label={tr('高级设置')}
          checked={advanced}
          disabled={!live || saving}
          onChange={(value) => void setMode(value)}
        />
        <Feedback text={error} failed={!!error} />
      </Card>
    </div>
  );
}
