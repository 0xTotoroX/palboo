/* [INPUT]: Appearance and startup preferences, app mode and update APIs.
 * [OUTPUT]: Aligned language/startup, saved lifecycle preview, run mode and App update groups.
 * [POS]: System settings presentation; reuses the existing independent save and update flows.
 * [PROTOCOL]: 变更时更新此头部，然后检查 AGENTS.md。 */
import { tr } from '../shared/i18n.js';
import { useLocale } from '../shared/use-locale';
import { AppModeSettings } from './app-mode-settings';
import { Card } from './components/ui/card';
import { LanguageSettings } from './language-settings';
import { StartupSettings } from './startup-settings';
import { LifecyclePreviewSettings } from './lifecycle-preview';
import { SettingsDisclosure } from './settings-disclosure';
import { Icon } from '../shared/icons/react';
import type { View } from './api';
import type { SettingsEditor } from './use-settings-form';

export function GeneralSettings({
  live,
  view,
  editor,
}: {
  live: boolean;
  view: View | null;
  editor: SettingsEditor;
}) {
  useLocale();
  return (
    <div className="settings-general">
      <Card id="settings-startup">
        <h2>{tr('语言与启动')}</h2>
        <LanguageSettings value={view?.panelPreferences} />
        <StartupSettings
          value={view?.panelPreferences}
          live={live}
          outsideAvailable={editor.saved?.popoutSupported === true}
        />
      </Card>
      <SettingsDisclosure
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
          <LifecyclePreviewSettings value={view?.panelPreferences} live={live} />
        </div>
      </SettingsDisclosure>
      <AppModeSettings live={live} editor={editor} />
    </div>
  );
}
