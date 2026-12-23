/* [INPUT]: Per-surface material and host appearance. [OUTPUT]: Shared colors, control tints and material styles.
 * [POS]: Presentation only; used by feature views and container tabs. [PROTOCOL]: Keep AGENTS.md in sync. */
import { typographyStyle, layoutZoom } from '../../shared/typography';
import type { CSSProperties } from 'react';
export type SurfaceTheme = {
  theme: 'black' | 'matte' | 'frosted' | 'native-glass';
  liquidVariant: 'regular' | 'clear';
};
export type Appearance = {
  language?: 'system' | 'zh-CN' | 'en';
  systemLanguage?: 'zh-CN' | 'en';
  typography?: import('../../shared/typography').Typography | null;
  typographyPreferences?: import('../../shared/typography').TypographyPreferences;
  theme?: string | null;
  fontSize?: number;
  fontSizes?: import('../../shared/features').FontSizes;
  legacyFontSize?: number;
  colors?: Record<string, string>;
  surface?: SurfaceTheme;
};
declare global {
  interface Window {
    ipc?: { postMessage: (message: string) => void };
    __buddyNativeSurface?: boolean;
    __buddyNativeGlass?: boolean;
  }
}
export function surfaceStyle(appearance: Appearance, native = false): CSSProperties {
  const material = appearance.surface?.theme || 'matte';
  const black = material === 'black';
  const dark =
    black ||
    appearance.theme === 'dark' ||
    (!appearance.theme && matchMedia('(prefers-color-scheme: dark)').matches);
  const glass = material === 'native-glass';
  const translucent = material === 'frosted' || (glass && (!native || window.__buddyNativeGlass));
  const colors = black ? {} : appearance.colors || {};
  const ink = black ? '#eee' : colors.text || (dark ? '#f3f3f3' : '#202020');
  const paper = black ? '#000' : colors['surface-opaque'] || (dark ? '#2b2b2b' : '#fafafa');
  const tint =
    material === 'frosted'
      ? `color-mix(in srgb, ${dark ? '#252525' : '#ededed'} 72%, transparent)`
      : 'transparent';
  // 控件只加衬色。模糊、折射和原生背景统一由外层工作台提供。
  const liquid = glass && translucent;
  let controlFill = `color-mix(in srgb, ${ink} 7%, transparent)`;
  if (material === 'frosted') controlFill = `color-mix(in srgb, ${paper} 28%, transparent)`;
  if (liquid) {
    const clear = appearance.surface?.liquidVariant === 'clear';
    controlFill = dark ? (clear ? '#1212120f' : '#1212123d') : clear ? '#ffffff0f' : '#ffffff47';
  }
  const typography: Partial<ReturnType<typeof typographyStyle>> = appearance.typographyPreferences
    ? typographyStyle(
        appearance.typography,
        appearance.typographyPreferences,
        layoutZoom(document.documentElement),
      )
    : {};
  return {
    '--csw-chrome-font': typography.fontSize,
    colorScheme: dark ? 'dark' : 'light',
    color: ink,
    background: translucent ? (native ? 'transparent' : tint) : paper,
    backdropFilter:
      translucent && !native ? (glass ? undefined : 'blur(24px) saturate(110%)') : undefined,
    '--paper': paper,
    '--board-bg': 'transparent',
    '--surface': translucent ? `color-mix(in srgb, ${paper} 28%, transparent)` : paper,
    '--control-fill': controlFill,
    '--control-edge': liquid ? '#ffffff66' : `color-mix(in srgb, ${ink} 10%, transparent)`,
    '--ink': ink,
    '--muted': black ? '#999' : colors.muted || (dark ? '#aaa' : '#6f6f6f'),
    '--danger': colors.danger || (dark ? '#f69a91' : '#ac3b38'),
    '--accent': colors.accent || ink,
    '--host-accent': appearance.colors?.accent,
    '--hover': colors.hover || `color-mix(in srgb, ${ink} 6%, transparent)`,
    '--line': colors.divider || `color-mix(in srgb, ${ink} 9%, transparent)`,
    fontSize: appearance.fontSize ? `${appearance.fontSize}px` : undefined,
    ...typography,
  } as CSSProperties;
}
