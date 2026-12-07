import { useLocale } from '../shared/use-locale';
import { tr } from '../shared/i18n.js';
/* [INPUT]: Authenticated host colors, shared icons and revision-checked theme preferences.
 * [OUTPUT]: Automatic ChatGPT colors in ordinary mode and independent theme options in advanced mode.
 * [POS]: Settings-only preference; revision-checked Palboo persistence, never writes Codex appearance.
 * [PROTOCOL]: Keep settings/AGENTS.md in sync. */
import { useEffect, useId, useLayoutEffect, useRef, useState } from 'react';
import { Icon } from '../shared/icons/react';
import type { AppearanceSettings, HostSettingsAppearance } from '../shared/contracts';
import { useHostAppearance } from './use-host-appearance';
import { useSettingsTooltip } from './use-settings-tooltip';
import { request } from './api';
import { migrateBrowserBrandStorage } from '../shared/brand-storage.js';

type Theme = 'light' | 'dark';
type Preference = Theme | 'codex';
type Palette = 'palboo' | 'chatgpt';
type Preferences = Pick<AppearanceSettings, 'settingsTheme' | 'settingsStyle'>;
const storageKey = 'palboo-settings-theme';
const paletteKey = 'palboo-settings-palette';
const options = [
  ['codex', '自动'],
  ['light', '浅色'],
  ['dark', '深色'],
] as const;
const isTheme = (value: unknown): value is Theme => value === 'light' || value === 'dark';

function readPreference(): Preference {
  try {
    migrateBrowserBrandStorage();
    const saved = localStorage.getItem(storageKey);
    return isTheme(saved) ? saved : 'codex';
  } catch {
    return 'codex';
  }
}

function readPalette(): Palette {
  try {
    return localStorage.getItem(paletteKey) === 'chatgpt' ? 'chatgpt' : 'palboo';
  } catch {
    return 'palboo';
  }
}

export function SettingsTheme({
  advanced = true,
  codexTheme,
  hostAppearance,
  appearance,
  notify,
}: {
  advanced?: boolean;
  codexTheme?: string | null;
  hostAppearance?: HostSettingsAppearance | null;
  appearance?: AppearanceSettings;
  notify?: (message: string, failed?: boolean) => void;
}) {
  useLocale();
  const [saving, setSaving] = useState(false);
  const pending = useRef(false);
  const acceptedRevision = useRef(-1);
  const persisted = useRef(false);
  const [open, setOpen] = useState(false);
  const root = useRef<HTMLDivElement>(null);
  const trigger = useRef<HTMLButtonElement>(null);
  const menu = useRef<HTMLDivElement>(null);
  const menuId = useId();
  useLayoutEffect(() => {
    if (open) menu.current?.querySelector<HTMLButtonElement>('[aria-pressed=true]')?.focus();
  }, [open]);
  useEffect(() => {
    if (!open) return;
    const outside = (event: PointerEvent) => {
      if (!root.current?.contains(event.target as Node)) setOpen(false);
    };
    document.addEventListener('pointerdown', outside);
    return () => document.removeEventListener('pointerdown', outside);
  }, [open]);
  const [preference, setPreference] = useState<Preference>(readPreference);
  const [palette, setPalette] = useState<Palette>(readPalette);
  useEffect(() => {
    if (appearance && appearance.revision >= acceptedRevision.current) {
      persisted.current = true;
      acceptedRevision.current = appearance.revision;
      remember({
        settingsTheme: appearance.settingsTheme,
        settingsStyle: appearance.settingsStyle ?? 'palboo',
      });
    }
  }, [appearance?.settingsTheme, appearance?.settingsStyle, appearance?.revision]);
  const [systemTheme, setSystemTheme] = useState<Theme>(() =>
    matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light',
  );
  const lastCodexTheme = useRef<Theme | null>(null);
  const effectivePreference = advanced ? preference : 'codex';
  const theme =
    effectivePreference === 'codex'
      ? isTheme(codexTheme)
        ? codexTheme
        : lastCodexTheme.current || systemTheme
      : effectivePreference;
  useHostAppearance(hostAppearance, theme, advanced ? palette : 'chatgpt');
  useSettingsTooltip(true);

  useLayoutEffect(() => {
    if (isTheme(codexTheme)) lastCodexTheme.current = codexTheme;
    document.documentElement.dataset.settingsTheme = theme;
    document.documentElement.dataset.settingsThemeMode = effectivePreference;
  }, [codexTheme, effectivePreference, theme]);
  useEffect(() => {
    if (!advanced) setOpen(false);
  }, [advanced]);

  useEffect(() => {
    const media = matchMedia('(prefers-color-scheme: dark)');
    const syncSystem = () => setSystemTheme(media.matches ? 'dark' : 'light');
    const syncStorage = (event: StorageEvent) => {
      if (event.key === paletteKey || event.key === null) setPalette(readPalette());
      if (event.key !== storageKey && event.key !== null) return;
      if (persisted.current && !['codex', 'light', 'dark'].includes(event.newValue || '')) return;
      setPreference(readPreference());
    };
    syncSystem();
    media.addEventListener('change', syncSystem);
    window.addEventListener('storage', syncStorage);
    return () => {
      media.removeEventListener('change', syncSystem);
      window.removeEventListener('storage', syncStorage);
    };
  }, [!!appearance]);

  function remember(next: Preferences) {
    if (next.settingsTheme) setPreference(next.settingsTheme);
    if (next.settingsStyle) setPalette(next.settingsStyle);
    try {
      if (next.settingsTheme) localStorage.setItem(storageKey, next.settingsTheme);
      if (next.settingsStyle) localStorage.setItem(paletteKey, next.settingsStyle);
    } catch {
      // Keep the current tab usable when browser storage is unavailable.
    }
  }

  async function select(next: Preference) {
    if (next === preference && persisted.current) return;
    await save({ settingsTheme: next });
  }

  async function save(change: Preferences) {
    if (pending.current) return;
    if (!appearance) return remember(change);
    pending.current = true;
    setSaving(true);
    try {
      const latest = await request<AppearanceSettings>('appearance');
      const saved = await request<AppearanceSettings>('appearance', {
        expectedRevision: latest.revision,
        ...change,
      });
      persisted.current = true;
      acceptedRevision.current = saved.revision;
      remember(saved);
    } catch (error) {
      notify?.(error instanceof Error ? error.message : tr('主题保存失败，请重试。'), true);
    } finally {
      pending.current = false;
      setSaving(false);
    }
  }

  const label = tr(options.find(([value]) => value === preference)![1]);
  const symbol = (value: Preference) =>
    value === 'codex' ? 'theme-auto' : value === 'light' ? 'sun' : 'moon';
  if (!advanced) return null;
  return (
    <div
      className="settings-theme"
      ref={root}
      data-settings-navigation
      onBlur={(event) => {
        if (!event.currentTarget.contains(event.relatedTarget)) setOpen(false);
      }}
      onKeyDown={(event) => {
        if (event.key === 'Escape' && open) {
          event.preventDefault();
          event.stopPropagation();
          setOpen(false);
          trigger.current?.focus();
        }
      }}
    >
      <button
        ref={trigger}
        type="button"
        className="settings-theme-trigger"
        aria-label={tr('设置页主题：{{label}}', { label: label })}
        title={tr('设置页主题：{{label}}', { label })}
        disabled={saving}
        aria-expanded={open}
        aria-controls={menuId}
        onClick={() => setOpen(!open)}
      >
        <Icon name={symbol(preference)} />
      </button>
      <div
        id={menuId}
        ref={menu}
        className="settings-theme-menu settings-menu-motion"
        role="group"
        aria-label={tr('设置页主题')}
        hidden={!open}
        inert={!open}
        aria-hidden={!open}
        onKeyDown={(event) => {
          if (!['ArrowDown', 'ArrowUp', 'Home', 'End'].includes(event.key)) return;
          event.preventDefault();
          const buttons = Array.from(event.currentTarget.querySelectorAll('button'));
          const index = buttons.indexOf(document.activeElement as HTMLButtonElement);
          const next =
            event.key === 'Home'
              ? 0
              : event.key === 'End'
                ? buttons.length - 1
                : (index + (event.key === 'ArrowDown' ? 1 : -1) + buttons.length) % buttons.length;
          buttons[next]?.focus();
        }}
      >
        {options.map(([value, name]) => (
          <button
            key={value}
            type="button"
            aria-label={tr(name)}
            aria-pressed={preference === value}
            disabled={saving}
            onClick={() => {
              void select(value);
              setOpen(false);
              trigger.current?.focus();
            }}
          >
            <Icon name={symbol(value)} />
            <span>{tr(name)}</span>
            <Icon name="check" className="settings-theme-check" />
          </button>
        ))}
        <div className="settings-theme-divider" aria-hidden="true" />
        <button
          type="button"
          aria-pressed={palette === 'chatgpt'}
          disabled={saving}
          onClick={() => {
            void save({ settingsStyle: palette === 'chatgpt' ? 'palboo' : 'chatgpt' });
            setOpen(false);
            trigger.current?.focus();
          }}
        >
          <Icon name="theme-auto" />
          <span>{tr('采用 ChatGPT 配色')}</span>
          <Icon name="check" className="settings-theme-check" />
        </button>
      </div>
    </div>
  );
}
