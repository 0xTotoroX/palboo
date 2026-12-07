import { useLocale } from '../shared/use-locale';
import { tr } from '../shared/i18n.js';
/* [INPUT]: Existing appearance preferences and revision-checked settings API.
 * [OUTPUT]: Persisted single-click, double-click and context-menu actions for the eyes launcher.
 * [POS]: 总览的菜单栏眼睛分组，按高级设置显隐，保留外观配置存储。
 * [PROTOCOL]: 变更时更新此头部，然后检查 AGENTS.md。 */
import { useEffect, useState } from 'react';
import { request } from './api';
import { Field, Feedback } from './settings-controls';
import { Card, ControlGroup } from './components/ui/card';
import { NativeSelect } from './components/ui/native-select';
import type { AppearanceSettings } from '../shared/contracts';
export function LauncherSettings({
  value,
  outsideAvailable,
  hidden,
}: {
  value?: AppearanceSettings;
  outsideAvailable: boolean;
  hidden?: boolean;
}) {
  useLocale();
  const [prefs, setPrefs] = useState(value);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  useEffect(() => {
    if (value)
      setPrefs((current) => (!current || value.revision >= current.revision ? value : current));
  }, [value]);
  async function change(key: string, action: string) {
    if (!prefs || busy) return;
    setBusy(true);
    setError('');
    try {
      setPrefs(
        await request<AppearanceSettings>('appearance', {
          expectedRevision: prefs.revision,
          [key]: action,
        }),
      );
    } catch (e) {
      setError((e as Error).message);
      try {
        setPrefs(await request<AppearanceSettings>('appearance'));
      } catch {}
    } finally {
      setBusy(false);
    }
  }
  return (
    <Card
      id="settings-launcher"
      aria-labelledby="launcher-title"
      hidden={hidden}
      data-settings-advanced-only
    >
      <h2 id="launcher-title">{tr('菜单栏眼睛')}</h2>
      <p className="settings-help mb-3">{tr('控制菜单栏那双眼睛的单击、双击和右键会打开哪里。')}</p>
      <ControlGroup data-settings-focus-target>
        {(
          [
            ['launcherAction', 'launcher-click-action', '单击', 'inside'],
            ['launcherDoubleAction', 'launcher-double-action', '双击', 'toggle'],
            ['launcherContextAction', 'launcher-context-action', '右键', 'settings'],
          ] as const
        ).map(([key, id, label, fallback]) => (
          <Field key={key} id={id} label={tr(label)}>
            <NativeSelect
              id={id}
              controlWidth="medium"
              aria-label={tr(label)}
              disabled={!prefs || busy}
              value={prefs?.[key] ?? fallback}
              onChange={(e) => void change(key, e.target.value)}
            >
              <option value="inside">{tr('打开聊天内工作台')}</option>
              <option value="outside" disabled={!outsideAvailable}>
                {tr('打开桌面浮窗')}
              </option>
              {key !== 'launcherAction' && (
                <option value="toggle" disabled={!outsideAvailable}>
                  {tr('在聊天与桌面之间切换')}
                </option>
              )}
              <option value="settings">{tr('打开设置')}</option>
            </NativeSelect>
          </Field>
        ))}
      </ControlGroup>
      <Feedback text={error} failed />
    </Card>
  );
}
