import { tr } from '../shared/i18n.js';
/*
 * [INPUT]: 启动令牌、React 与本机认证 API/SSE。
 * [OUTPUT]: 入口凭据接收、公开数据类型、可取消 request、认证宿主字体读取与 useCompanion 状态订阅。首次连接及重新显示设置页按需读取宿主外观，由同一事件流交付。
 * [POS]: 网页通信层，令牌在同源标签页共享并自动恢复认证连接；认证状态中的 Dev 地址将普通设置入口导向监督进程。
 * [PROTOCOL]: 变更时更新此头部，然后检查 AGENTS.md。
 */

import { useEffect, useState } from 'react';
import type { AppearanceSettings } from '../shared/contracts';
export interface View {
  settingsUrl?: string | null;
  version: string;
  connection: {
    status: 'disconnected' | 'connecting' | 'connected' | 'unresponsive' | 'incompatible';
    message: string;
    endpoint: string | null;
    targetId: string | null;
    targets: { id: string; title: string; url: string }[];
  };
  desktop: { hasAnswer: boolean; headings: number };
  model: { provider: string; model: string; label: string; available: boolean; reason: string };
  updatedAt: number;
  configurationRevision: number;
  systemLanguage?: 'zh-CN' | 'en';
  settingsAdvanced?: boolean;
  panelPreferences: AppearanceSettings;
  panelTheme: string | null;
  settingsAppearance?: import('../shared/contracts').HostSettingsAppearance | null;
  panelFontBase: number;
  panelTypography?: import('../shared/typography').Typography | null;
}
export type { EditableSettings, Settings } from '../shared/contracts';
export interface Failure {
  ok: false;
  code: string;
  message: string;
}

const credentialKey = 'companion-token';
let memoryToken = '';
function stored(storage: 'localStorage' | 'sessionStorage') {
  try {
    return window[storage].getItem(credentialKey) || '';
  } catch {
    return '';
  }
}
function remember(storage: 'localStorage' | 'sessionStorage', token: string) {
  try {
    if (window[storage].getItem(credentialKey) !== token)
      window[storage].setItem(credentialKey, token);
  } catch {
    /* Restricted browser storage still permits this page's in-memory connection. */
  }
}
function readToken() {
  const params = new URLSearchParams(location.hash.slice(1));
  const incoming = params.get('token');
  // An authenticated entry link is authoritative; otherwise reuse the latest same-origin token.
  const token = incoming || stored('localStorage') || stored('sessionStorage') || memoryToken;
  if (token) {
    memoryToken = token;
    remember('localStorage', token);
    remember('sessionStorage', token);
  }
  if (incoming) {
    params.delete('token');
    history.replaceState(
      null,
      '',
      location.pathname + location.search + (params.size ? `#${params}` : ''),
    );
  }
  return token;
}

// 预加载窗口在发起第一条网页请求前就可能长时间处于隐藏状态。
export function consumeEntryToken(): void {
  readToken();
}

export class ApiError extends Error {
  constructor(public data: Failure) {
    super(tr(data.message));
  }
}

const headers = () => ({
  Authorization: `Bearer ${readToken()}`,
  'Content-Type': 'application/json',
});

export async function request<T = { ok: boolean }>(
  path: string,
  body?: unknown,
  signal?: AbortSignal,
): Promise<T> {
  const response = await fetch(`/api/${path}`, {
    method: body === undefined ? 'GET' : 'POST',
    headers: headers(),
    keepalive: path === 'settings/preview',
    body: body === undefined ? undefined : JSON.stringify(body),
    signal,
  });
  const value = await response.json().catch(() => ({
    ok: false,
    code: 'invalid_response',
    message: tr('服务暂时没有响应，请检查 Palboo 是否正在运行。'),
  }));
  if (!response.ok || value.ok === false) throw new ApiError(value);
  return value as T;
}

export const hostFontSource: import('../shared/host-fonts').HostFontSource = {
  list: (signal) => request('host-fonts', undefined, signal),
  read: requestHostFont,
};

export async function requestHostFont(id: string, signal: AbortSignal): Promise<ArrayBuffer> {
  const response = await fetch(`/api/host-fonts/${encodeURIComponent(id)}`, {
    headers: { Authorization: headers().Authorization },
    signal,
    cache: 'no-store',
  });
  if (!response.ok || response.headers.get('Content-Type') !== 'font/woff2')
    throw new Error('Host font unavailable');
  const bytes = await response.arrayBuffer();
  if (bytes.byteLength < 48 || bytes.byteLength > 2 * 1024 * 1024)
    throw new Error('Invalid host font size');
  return bytes;
}

export async function uploadTerminology<T>(file: File): Promise<T> {
  const response = await fetch(`/api/terminology/file?name=${encodeURIComponent(file.name)}`, {
    method: 'POST',
    headers: { Authorization: headers().Authorization, 'Content-Type': 'application/octet-stream' },
    body: file,
  });
  const value = await response.json().catch(() => ({
    ok: false,
    code: 'upload_failed',
    message: tr('文件上传失败，请检查文件大小和连接。'),
  }));
  if (!response.ok || value.ok === false) throw new ApiError(value);
  return value as T;
}

export function useCompanion(followSettingsUrl = true) {
  const [view, setView] = useState<View | null>(null);
  const [live, setLive] = useState(false);
  const [error, setError] = useState('');
  const [credential, setCredential] = useState(readToken);
  useEffect(() => {
    document.documentElement.dataset.palbooSettingsReady = String(live);
    return () => {
      delete document.documentElement.dataset.palbooSettingsReady;
    };
  }, [live]);
  useEffect(() => {
    const sync = () => setCredential(readToken());
    const shared = (event: StorageEvent) => {
      if (event.key === credentialKey) sync();
    };
    window.addEventListener('storage', shared);
    window.addEventListener('hashchange', sync);
    window.addEventListener('focus', sync);
    return () => {
      window.removeEventListener('storage', shared);
      window.removeEventListener('hashchange', sync);
      window.removeEventListener('focus', sync);
    };
  }, []);
  useEffect(() => {
    setLive(false);
    if (!credential) {
      setError(tr('尚未连接 Palboo。请从 macOS 状态栏的 Palboo 菜单重新打开设置。'));
      return;
    }
    const controller = new AbortController();
    let disposed = false;
    let receiving = false;
    let refreshingAppearance = false;
    const refreshAppearance = async () => {
      if (document.hidden || !receiving || refreshingAppearance) return;
      refreshingAppearance = true;
      try {
        await request<View>('state?refresh=settings-appearance', undefined, controller.signal);
      } catch {
        // The state stream retains its last valid appearance and handles reconnects.
      } finally {
        refreshingAppearance = false;
      }
    };
    const restorePage = (event: PageTransitionEvent) => {
      if (event.persisted) void refreshAppearance();
    };
    document.addEventListener('visibilitychange', refreshAppearance);
    window.addEventListener('pageshow', restorePage);
    async function connect() {
      let delay = 750;
      while (!disposed) {
        try {
          const response = await fetch('/api/events', {
            headers: { Authorization: `Bearer ${credential}` },
            signal: controller.signal,
          });
          if (response.status === 401) {
            setLive(false);
            setError(tr('尚未连接 Palboo。请从 macOS 状态栏的 Palboo 菜单重新打开设置。'));
            return;
          }
          if (!response.ok || !response.body) throw new Error(tr('服务连接暂时中断'));
          delay = 750;
          const reader = response.body.getReader();
          const decoder = new TextDecoder();
          let buffer = '';
          try {
            while (!disposed) {
              const { value, done } = await reader.read();
              if (done) throw new Error(tr('本地服务已停止'));
              buffer += decoder.decode(value, { stream: true });
              let boundary: number;
              while ((boundary = buffer.indexOf('\n\n')) >= 0) {
                const block = buffer.slice(0, boundary);
                buffer = buffer.slice(boundary + 2);
                const data = block
                  .split('\n')
                  .filter((line) => line.startsWith('data:'))
                  .map((line) => line.slice(5).trimStart())
                  .join('\n');
                if (data) {
                  const next = JSON.parse(data) as View;
                  if (
                    followSettingsUrl &&
                    next.settingsUrl &&
                    new URL(next.settingsUrl).origin !== location.origin
                  ) {
                    location.replace(next.settingsUrl);
                    return;
                  }
                  setView(next);
                  receiving = true;
                  setLive(true);
                  setError('');
                }
              }
            }
          } finally {
            reader.releaseLock();
          }
        } catch {
          receiving = false;
          if (disposed) return;
          setLive(false);
          setError(delay >= 3000 ? tr('服务暂时没有响应，请检查 Palboo 是否正在运行。') : '');
          await new Promise((resolve) => setTimeout(resolve, delay));
          delay = Math.min(delay * 2, 6000);
        }
      }
    }
    void connect();
    return () => {
      disposed = true;
      document.removeEventListener('visibilitychange', refreshAppearance);
      window.removeEventListener('pageshow', restorePage);
      controller.abort();
    };
  }, [credential, followSettingsUrl]);
  return { view, live, error };
}
