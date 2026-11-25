/* [INPUT]: 认证 SSE 中的字体快照与用户偏好。
 * [OUTPUT]: 独立窗口字体基准及设置页的聊天正文和会话标题排版。
 * [POS]: 仅调整自有设置网页，不访问或修改宿主页面。
 * [PROTOCOL]: 变更时更新此头部，然后检查 AGENTS.md。 */
import { useLayoutEffect, useRef } from 'react';
import {
  fallbackTypography,
  typographyStyle,
  layoutZoom,
  type Typography,
  type TypographyPreferences,
} from '../shared/typography';
export function useTypography(snapshot?: Typography | null, preferences?: TypographyPreferences) {
  const last = useRef<Typography | null>(null);
  if (snapshot && snapshot.source !== 'fallback') last.current = snapshot;
  useLayoutEffect(() => {
    const style = typographyStyle(
      last.current || snapshot,
      preferences,
      layoutZoom(document.documentElement),
    );
    Object.assign(document.documentElement.style, style);
    document.documentElement.style.setProperty('--buddy-type-size', style.fontSize);
    return () => {
      for (const key of [
        'font-family',
        'font-style',
        'font-stretch',
        'font-feature-settings',
        'font-variation-settings',
        'font-optical-sizing',
        'font-size',
        'font-weight',
        'line-height',
        'letter-spacing',
        '--buddy-type-size',
      ])
        document.documentElement.style.removeProperty(key);
    };
  }, [snapshot, preferences]);
  return last.current || snapshot;
}

export function useSettingsTypography(
  snapshot: Typography | null | undefined,
  { mode, scale, customSize, fontFamily }: TypographyPreferences,
) {
  const lastBody = useRef<Typography | undefined>(undefined);
  const lastSession = useRef<Typography | undefined>(undefined);
  lastBody.current =
    snapshot?.sources?.body ?? (snapshot?.source === 'body' ? snapshot : lastBody.current);
  lastSession.current = snapshot?.sources?.session ?? lastSession.current;
  const body = lastBody.current;
  const session = lastSession.current;
  useLayoutEffect(() => {
    const root = document.documentElement;
    const preferences = { mode, scale, customSize, fontFamily };
    // The browser provides its own page zoom. Use the host's logical text size here
    // without scaling rem-based control geometry or applying host CSS zoom twice.
    const text = (sample?: Typography) =>
      typographyStyle(sample && { ...sample, sources: undefined, zoom: 1 }, preferences);
    const { fontSize, ...bodyStyle } = text(body);
    Object.assign(root.style, bodyStyle);
    const variables: Record<string, string> = {
      '--buddy-type-size': fontSize,
      '--settings-text-size': fontSize,
      '--settings-body-family': bodyStyle.fontFamily,
      '--settings-body-weight': bodyStyle.fontWeight,
      '--settings-body-line-height': bodyStyle.lineHeight,
      '--settings-body-tracking': bodyStyle.letterSpacing,
    };
    const menuSource =
      session ??
      (body && {
        ...fallbackTypography,
        fontSize: body.fontSize,
        lineHeight: body.fontSize * 1.5,
      });
    if (menuSource) {
      const menu = text(menuSource);
      Object.assign(variables, {
        '--settings-nav-family': menu.fontFamily,
        '--settings-nav-size': menu.fontSize,
        '--settings-nav-weight': menu.fontWeight,
        '--settings-nav-line-height': menu.lineHeight,
        '--settings-nav-tracking': menu.letterSpacing,
      });
    }
    for (const [key, value] of Object.entries(variables)) root.style.setProperty(key, value);
    return () => {
      for (const key of Object.keys(bodyStyle))
        root.style.removeProperty(key.replace(/[A-Z]/g, (part) => `-${part.toLowerCase()}`));
      for (const key of Object.keys(variables)) root.style.removeProperty(key);
    };
  }, [body, session, mode, scale, customSize, fontFamily]);
  return [fontFamily, body?.fontFamily, session?.fontFamily].filter(Boolean).join(', ');
}
