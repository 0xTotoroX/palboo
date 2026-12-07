/* [INPUT]: 无正文宿主外观快照、明暗模式和可选配色来源。
 * [OUTPUT]: 语义配色、减少动效偏好及阅读器的原生选项菜单样式。
 * [POS]: 设置与独立阅读器共用双色快照，不更改功能布局、业务字体偏好或宿主。
 * [PROTOCOL]: 变更时更新此头部，然后检查 AGENTS.md。 */
import { useLayoutEffect, useRef } from 'react';
import type { HostSettingsAppearance } from '../shared/contracts';

export function useHostAppearance(
  snapshot: HostSettingsAppearance | null | undefined,
  theme: 'light' | 'dark',
  settingsPalette?: 'palboo' | 'chatgpt',
) {
  const palettes = useRef<Partial<Record<'light' | 'dark', HostSettingsAppearance>>>({});
  const last = useRef<HostSettingsAppearance | null>(null);
  if (snapshot && ['light', 'dark'].includes(snapshot.theme) && snapshot.typography) {
    for (const mode of ['light', 'dark'] as const) {
      const saved = snapshot.palettes?.[mode];
      if (saved?.theme === mode && saved.typography) palettes.current[mode] = saved;
    }
    last.current = snapshot;
    palettes.current[snapshot.theme] = snapshot;
  }
  const palette = settingsPalette === 'palboo' ? undefined : palettes.current[theme];
  const readerRadius = settingsPalette
    ? undefined
    : (palette?.geometry ?? last.current?.geometry)?.controlRadius;
  const reducedMotion = last.current?.reducedMotion === true;
  useLayoutEffect(() => {
    const root = document.documentElement;
    if (reducedMotion) root.dataset.settingsReducedMotion = 'true';
    else delete root.dataset.settingsReducedMotion;
    window.dispatchEvent(new Event('settings-motion-change'));
    return () => {
      delete root.dataset.settingsReducedMotion;
    };
  }, [reducedMotion]);
  useLayoutEffect(() => {
    const root = document.documentElement;
    root.dataset.settingsStyle = settingsPalette ?? 'chatgpt';
    const colors = Object.fromEntries(
      Object.entries(palette?.colors || {}).filter(
        ([, color]) => typeof color === 'string' && CSS.supports('color', color),
      ),
    );
    // 未观察到另一种模式时使用中性黑白；不会将浅色读数套进深色模式。
    const paper = colors.page || (theme === 'dark' ? '#000000' : '#ffffff');
    const ink = colors.text || (theme === 'dark' ? '#ececec' : '#1f2328');
    const mix = (amount: number) => `color-mix(in srgb, ${ink} ${amount}%, ${paper})`;
    const accent = colors.accent || ink;
    const accentText = colors.accentText || accent;
    const accentFill = (amount: number) => `color-mix(in srgb, ${accent} ${amount}%, ${paper})`;
    const hostValues: Record<string, string> = {
      '--settings-nav-selected': colors.navSelected || colors.ghostHover || mix(8),
      '--settings-nav-group-color': colors.tertiary || colors.muted || mix(55),
      '--settings-group-border': colors.groupBorder || colors.border || mix(8),
      '--settings-tooltip-background': colors.tooltip || ink,
      '--settings-tooltip-text': colors.tooltipText || paper,
      '--settings-tooltip-border': colors.tooltipBorder || 'transparent',
      '--settings-scrollbar-hover': colors.scrollbarHover || colors.scrollbar || mix(40),
      '--settings-input-hover-border': colors.inputHoverBorder || colors.border || mix(25),
      '--settings-input-focus-border': colors.inputFocusBorder || colors.focus || accent,
      '--settings-input-border': colors.inputBorder || colors.border || mix(15),
      '--settings-ghost-hover': colors.ghostHover || colors.hover || mix(5),
      '--settings-ghost-active': colors.ghostActive || colors.ghostHover || mix(12),
      '--settings-segmented': colors.segmented || mix(8),
      '--settings-segmented-hover': colors.segmentedHover || colors.segmented || mix(12),
      '--settings-slider-track': colors.sliderTrack || colors.border || mix(15),
      '--settings-placeholder': colors.placeholder || colors.muted || mix(65),
      '--settings-disabled-background': colors.disabledBackground || mix(5),
      '--settings-disabled-border': colors.disabledBorder || mix(6),
      '--settings-disabled-text': colors.disabledText || mix(45),
      '--settings-button-background': colors.primary || ink,
      '--settings-button-hover': colors.primaryHover || mix(85),
      '--settings-button-active': colors.primaryActive || mix(75),
      '--settings-button-text': colors.primaryText || paper,
      '--settings-menu-hover': colors.menuHover || colors.hover || mix(6),
      '--settings-backdrop': colors.backdrop || (theme === 'dark' ? '#0008' : '#0005'),
      '--settings-selection': colors.selection || colors.selected || mix(15),
      '--settings-scrollbar': colors.scrollbar || mix(30),
      '--settings-switch-disabled': colors.switchDisabled || mix(8),
      '--settings-switch-on-disabled': colors.switchOnDisabled || mix(25),
      '--settings-switch-thumb-disabled': colors.switchThumbDisabled || paper,
      '--buddy-page': paper,
      '--buddy-surface': colors.surface || paper,
      '--buddy-text': ink,
      '--buddy-muted': colors.muted || mix(65),
      '--buddy-border': colors.border || mix(14),
      '--buddy-input': colors.input || mix(4),
      '--buddy-subtle': colors.hover || mix(6),
      '--buddy-accent': accent,
      '--buddy-focus': colors.focus || accent,
      '--settings-control-border': colors.border || mix(14),
      '--settings-control-hover': colors.hover || mix(6),
      '--settings-menu-surface': colors.menu || colors.surface || paper,
      '--settings-rule': colors.border || mix(14),
      '--settings-orange': accentText,
      '--settings-accent-text': accentText,
      '--settings-selected': colors.selected || accentFill(14),
      '--settings-selected-text': colors.text || ink,
      '--settings-switch-on': colors.switchOn || accent,
      '--settings-switch-thumb': colors.switchThumb || '#ffffff',
      '--switch-track': colors.switchTrack || mix(15),
      '--settings-primary-text': colors.primaryText || paper,
      '--error-foreground': colors.danger || (theme === 'dark' ? '#ff8583' : '#b42318'),
      '--error': `color-mix(in srgb, var(--error-foreground) 8%, ${paper})`,
      '--error-border': `color-mix(in srgb, var(--error-foreground) 25%, ${paper})`,
      '--notice': mix(4),
      '--notice-border': colors.border || mix(14),
      '--notice-foreground': ink,
    };
    // The reader uses host-styled native pickers and has no settings palette preference.
    if (!settingsPalette) {
      const shadow = palette?.geometry?.menuShadow;
      const defaultShadow = theme === 'dark' ? '0 8px 24px #0006' : '0 8px 24px #0002';
      hostValues['--picker-radius'] =
        readerRadius && CSS.supports('border-radius', readerRadius) ? readerRadius : '0.625rem';
      hostValues['--picker-shadow'] =
        shadow && CSS.supports('box-shadow', shadow) ? shadow : defaultShadow;
    }
    for (const [key, value] of Object.entries(hostValues)) root.style.setProperty(key, value);
    return () => {
      for (const key of Object.keys(hostValues)) root.style.removeProperty(key);
    };
  }, [palette, theme, settingsPalette, readerRadius]);
}
