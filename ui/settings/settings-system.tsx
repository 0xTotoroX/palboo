/* [INPUT]: Connection readiness, running version and revision-checked appearance preferences.
 * [OUTPUT]: Global language and advanced settings controls, product site and running version.
 * [POS]: Settings header; preference changes use the existing local appearance API.
 * [PROTOCOL]: Keep settings/AGENTS.md in sync. */
import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import type { AppearanceSettings } from '../shared/contracts';
import { tr } from '../shared/i18n.js';
import { Icon } from '../shared/icons/react';
import { request } from './api';
import { NativeSelect } from './components/ui/native-select';
import { Toggle } from './settings-controls';

type SystemPreferences = Pick<AppearanceSettings, 'language' | 'settingsAdvanced'>;

export function SettingsSystem({
  live,
  appearance,
  advanced,
  version,
  onSaved,
  notify,
}: {
  live: boolean;
  appearance?: AppearanceSettings;
  advanced: boolean;
  version?: string;
  onSaved: (next: AppearanceSettings) => void;
  notify: (message: string, failed: boolean) => void;
}) {
  const [open, setOpen] = useState(false);
  const root = useRef<HTMLDivElement>(null);
  const trigger = useRef<HTMLButtonElement>(null);
  const menu = useRef<HTMLDivElement>(null);
  const pending = useRef(false);
  const editable = live && !!appearance;
  useLayoutEffect(() => {
    const reveal = () => setOpen(true);
    const element = root.current;
    element?.addEventListener('buddy-settings-detail-reveal', reveal);
    return () => element?.removeEventListener('buddy-settings-detail-reveal', reveal);
  }, []);
  useLayoutEffect(() => {
    if (open)
      (menu.current?.querySelector<HTMLSelectElement>('select:enabled') ?? menu.current)?.focus();
  }, [open]);
  useEffect(() => {
    if (!open) return;
    const outside = (event: PointerEvent) => {
      if (!root.current?.contains(event.target as Node)) setOpen(false);
    };
    document.addEventListener('pointerdown', outside);
    return () => document.removeEventListener('pointerdown', outside);
  }, [open]);

  async function save(change: Partial<SystemPreferences>) {
    if (!editable || pending.current) return;
    pending.current = true;
    try {
      const latest = await request<AppearanceSettings>('appearance');
      const saved = await request<AppearanceSettings>('appearance', {
        expectedRevision: latest.revision,
        ...change,
      });
      onSaved(saved);
    } catch (error) {
      notify(error instanceof Error ? error.message : tr('保存失败'), true);
    } finally {
      pending.current = false;
    }
  }

  return (
    <div
      ref={root}
      className="settings-system"
      data-settings-navigation
      onBlur={(event) => {
        if (event.relatedTarget && !event.currentTarget.contains(event.relatedTarget))
          setOpen(false);
      }}
      onKeyDown={(event) => {
        if (event.key !== 'Escape' || !open) return;
        event.preventDefault();
        event.stopPropagation();
        setOpen(false);
        trigger.current?.focus({ preventScroll: true });
      }}
    >
      <button
        ref={trigger}
        type="button"
        className="settings-system-trigger"
        aria-label={tr('系统')}
        title={tr('系统')}
        aria-expanded={open}
        aria-controls="settings-system-menu"
        onClick={() => setOpen(!open)}
      >
        <Icon name="settings" />
      </button>
      <div
        ref={menu}
        id="settings-system-menu"
        className="settings-system-menu"
        role="group"
        aria-label={tr('系统')}
        tabIndex={-1}
        hidden={!open}
      >
        <div className="settings-system-row">
          <label htmlFor="interface-language">{tr('语言')}</label>
          <NativeSelect
            id="interface-language"
            value={appearance?.language || 'system'}
            disabled={!editable}
            onChange={(event) =>
              void save({ language: event.target.value as SystemPreferences['language'] })
            }
          >
            <option value="system">{tr('跟随系统')}</option>
            <option value="zh-CN" lang="zh-CN">
              简体中文
            </option>
            <option value="en" lang="en">
              English
            </option>
          </NativeSelect>
        </div>
        <Toggle
          id="settings-advanced"
          label={tr('高级设置')}
          checked={advanced}
          disabled={!editable}
          onChange={(enabled) => void save({ settingsAdvanced: enabled })}
        />
        <div className="settings-system-footer">
          <a href="https://palboo.0xtotoro.com/" target="_blank" rel="noopener noreferrer">
            {tr('Palboo 宣传页')}
          </a>
          {live && version && <span>v{version}</span>}
        </div>
      </div>
    </div>
  );
}
