import { useLocale } from '../shared/use-locale';
import { tr } from '../shared/i18n.js';
/* [INPUT]: 版本化外观偏好与认证 API。
 * [OUTPUT]: 下一步的显示/点击设置，及按布局/外观页面分组显示的分窗口字体、侧栏页面开关、整数宽度和置顶设置，草稿持续挂载。
 * [POS]: 保留有效旧字段的设置适配；不再编辑旧两功能布局、主题或窗口归属。
 * [PROTOCOL]: 变更时同步 settings/AGENTS.md。 */
import { DOCK_MIN_WIDTH } from '../surfaces/embedded/width.js';
import { useEffect, useState } from 'react';
import { Icon } from '../shared/icons/react';
import { SurfaceTypographySettings } from './typography-settings';
import { Input } from './components/ui/input';
import { NativeSelect } from './components/ui/native-select';
import { Field, Toggle, Feedback } from './settings-controls';
import { SettingsDisclosure } from './settings-disclosure';
import { LauncherSettings } from './launcher-settings';
import { useFeedbackTarget } from './settings-feedback';
import { request } from './api';
import type { AppearanceSettings, PanelPreferences } from '../shared/contracts';
export function PanelSettings({
  value,
  section = 'surfaces',
  page,
  outsideAvailable = false,
  desktopActive = true,
  advanced = true,
}: {
  value?: AppearanceSettings;
  section?: 'next' | 'surfaces';
  page?: 'surfaces' | 'appearance';
  outsideAvailable?: boolean;
  desktopActive?: boolean;
  advanced?: boolean;
}) {
  useLocale();
  const feedback = useFeedbackTarget();
  const [prefs, setPrefs] = useState(value),
    [busy, setBusy] = useState(false),
    [error, setError] = useState('');
  useEffect(() => {
    if (value)
      setPrefs((current) => (!current || value.revision >= current.revision ? value : current));
  }, [value]);
  if (!prefs) return null;
  const { ui } = prefs;
  const showNewChat = advanced || ui.sidebarNewChat === true;
  const showDots = advanced || ui.sidebarDots === true;
  const showPinning = advanced || (outsideAvailable && desktopActive);
  async function update(body: object) {
    if (!prefs || busy) return;
    feedback.capture();
    setBusy(true);
    setError('');
    try {
      setPrefs(
        await request<AppearanceSettings>('appearance', {
          ...body,
          expectedRevision: prefs.revision,
        }),
      );
      return true;
    } catch (e) {
      setError((e as Error).message);
      try {
        setPrefs(await request<AppearanceSettings>('appearance'));
      } catch {}
    } finally {
      setBusy(false);
    }
  }
  const change = (key: keyof PanelPreferences, value: unknown) =>
    void update({ ui: { [key]: value } });
  const number = (
    id: string,
    label: string,
    value: number,
    min: number,
    max: number,
    commit: (n: number) => void,
    decimal = false,
  ) => {
    const bump = (input: HTMLInputElement, delta: number) => {
      const current = input.valueAsNumber;
      const next =
        Math.round(
          Math.max(min, Math.min(max, (Number.isFinite(current) ? current : value) + delta)) * 10,
        ) / 10;
      input.value = String(next);
      return next;
    };
    return (
      <Field id={id} label={label}>
        <div className={decimal ? 'font-stepper' : undefined}>
          <Input
            key={decimal ? `${value}` : value}
            id={id}
            type="number"
            defaultValue={value}
            min={min}
            max={Number.isFinite(max) ? max : undefined}
            step={1}
            onKeyDown={(e) => {
              if (decimal && ['ArrowUp', 'ArrowDown'].includes(e.key)) {
                e.preventDefault();
                bump(e.currentTarget, e.key === 'ArrowUp' ? 1 : -1);
              }
              if (e.key === 'Enter') {
                e.preventDefault();
                e.currentTarget.blur();
              }
            }}
            onBlur={(e) => {
              if (
                e.relatedTarget instanceof Element &&
                e.relatedTarget.closest('[data-settings-navigation]')
              )
                return;
              const entered = e.currentTarget.valueAsNumber;
              const n = decimal ? Math.round(entered * 10) / 10 : Math.round(entered);
              if (Number.isFinite(n) && n >= min && n <= max) {
                e.currentTarget.value = String(n);
                if (n !== value) commit(n);
              } else {
                feedback.capture();
                e.currentTarget.value = String(value);
                setError(
                  Number.isFinite(max)
                    ? tr('{{label}}范围为 {{min}}–{{max}}', { label: label, min: min, max: max })
                    : tr('{{label}}不能小于 {{min}}', { label: label, min: min }),
                );
              }
            }}
          />
          {decimal &&
            [-1, 1].map((delta) => (
              <button
                type="button"
                key={delta}
                aria-label={`${delta < 0 ? tr('减小') : tr('增大')}${label}`}
                onPointerDown={(e) => e.preventDefault()}
                onClick={(e) => {
                  const input = e.currentTarget.parentElement!.querySelector('input')!;
                  const next = bump(input, delta);
                  if (next !== value) commit(next);
                }}
              >
                {delta < 0 ? <Icon name="minus" /> : <Icon name="plus" />}
              </button>
            ))}
        </div>
      </Field>
    );
  };
  return (
    <fieldset
      className="min-w-0 border-0 p-0"
      disabled={busy}
      onBlurCapture={feedback.track}
      onChangeCapture={feedback.track}
      onPointerDownCapture={feedback.track}
    >
      {section === 'next' ? (
        <>
          <Field id="suggestion-labels" label={tr('内容显示')}>
            <NativeSelect
              id="suggestion-labels"
              controlWidth="short"
              value={String(ui.labelOnly)}
              onChange={(e) => change('labelOnly', e.target.value === 'true')}
            >
              <option value="false">{tr('标题 + 摘要')}</option>
              <option value="true">{tr('仅标题')}</option>
            </NativeSelect>
          </Field>
          <Field id="suggestion-click" label={tr('指令执行模式')}>
            <NativeSelect
              id="suggestion-click"
              controlWidth="medium"
              value={ui.promptClickMode}
              onChange={(e) => change('promptClickMode', e.target.value)}
            >
              <option value="fill">{tr('仅填入')}</option>
              <option value="direct">{tr('直接发送')}</option>
              <option value="hybrid">{tr('单击填入 · 双击发送')}</option>
            </NativeSelect>
          </Field>
        </>
      ) : (
        <>
          <SettingsDisclosure
            className="settings-disclosure settings-subsection"
            id="settings-fonts"
            data-settings-page="overview"
            hidden={!advanced || page === 'surfaces'}
            data-settings-advanced-only
            initiallyOpen={false}
          >
            <summary>
              <span className="settings-disclosure-title">{tr('窗口字体')}</span>
              <Icon name="chevron-right" />
            </summary>
            <div className="settings-disclosure-content settings-control-group">
              <SurfaceTypographySettings
                value={prefs.surfaceTypography}
                legacy={prefs.typography}
                save={(surface, typography) =>
                  update({ surfaceTypography: { [surface]: typography } })
                }
              />
            </div>
          </SettingsDisclosure>
          <SettingsDisclosure
            id="settings-surfaces-more"
            className="settings-disclosure settings-subsection"
            data-settings-page="overview"
            hidden={page === 'appearance' || !(showNewChat || showDots || showPinning)}
            data-settings-advanced-only
            initiallyOpen={false}
          >
            <summary>
              <span>
                <span className="settings-disclosure-title">{tr('更多窗口选项')}</span>
                <span className="settings-disclosure-summary">
                  {advanced && tr('启用位置、窗口大小、置顶与菜单栏眼睛')}
                </span>
              </span>
              <Icon name="chevron-right" />
            </summary>
            <div className="settings-disclosure-content">
              <section
                className="settings-section settings-surface-group"
                id="settings-sidebar-pages"
                data-settings-page="overview"
                hidden={!showNewChat && !showDots}
                data-settings-advanced-only
              >
                <h2>{tr('在哪里启用')}</h2>
                <div className="settings-surface-rows">
                  <div
                    id="sidebar-new-chat"
                    className="settings-surface-item"
                    hidden={!showNewChat}
                    data-settings-advanced-only
                  >
                    <Toggle
                      label={tr('在新聊天中启用 Palboo')}
                      checked={ui.sidebarNewChat === true}
                      onChange={(v) => change('sidebarNewChat', v)}
                    />
                  </div>
                  <div
                    id="sidebar-dots"
                    className="settings-surface-item"
                    hidden={!showDots}
                    data-settings-advanced-only
                  >
                    <Toggle
                      label={tr('在 Dots 中启用 Palboo')}
                      checked={ui.sidebarDots === true}
                      onChange={(v) => change('sidebarDots', v)}
                    />
                  </div>
                </div>
              </section>
              <section
                className="settings-section settings-surface-group"
                id="settings-window"
                data-settings-page="overview"
                hidden={!showPinning}
                data-settings-advanced-only
              >
                <h2>{tr('尺寸与窗口')}</h2>
                <div className="settings-surface-rows">
                  <div
                    className="settings-surface-item"
                    hidden={!advanced}
                    data-settings-advanced-only
                  >
                    {number(
                      'dock-width',
                      tr('侧栏宽度'),
                      Math.round(ui.dockWidth),
                      DOCK_MIN_WIDTH,
                      Infinity,
                      (n) => change('dockWidth', n),
                    )}
                  </div>
                  <div
                    id="window-pinning"
                    className="settings-surface-item"
                    hidden={!showPinning}
                    data-settings-advanced-only
                  >
                    <Toggle
                      label={tr('桌面窗口置顶')}
                      checked={prefs.alwaysOnTop}
                      onChange={(v) => void update({ alwaysOnTop: v })}
                    />
                  </div>
                </div>
              </section>
              <div hidden={!advanced} data-settings-advanced-only>
                <LauncherSettings value={prefs} outsideAvailable={outsideAvailable} />
              </div>
            </div>
          </SettingsDisclosure>
        </>
      )}
      <Feedback text={error} failed={!!error} target={feedback.target} />
    </fieldset>
  );
}
