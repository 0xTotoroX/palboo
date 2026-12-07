import type { ReactNode } from 'react';
/* [INPUT]: Authenticated local Codex plugin, delegation policy and native hook discovery.
 * [OUTPUT]: Installation, an independent delegation switch and user-controlled hook review.
 * [POS]: Read on entry/focus and explicit retry. No polling or layout registration. */
import { useCallback, useEffect, useRef, useState } from 'react';
import { request } from './api';
import { Button } from './components/ui/button';
import { Feedback, Toggle } from './settings-controls';
import { tr } from '../shared/i18n.js';
import { useLocale } from '../shared/use-locale';

type Status = {
  installed: boolean;
  enabled: boolean;
  revision: string;
  plugin: {
    version: string | null;
    enabled: boolean;
    availableVersion: string;
    updateAvailable: boolean;
  };
};

type Hook =
  | { state: 'notRegistered' | 'unavailable' }
  | {
      state: 'registered';
      trustStatus: 'untrusted' | 'modified' | 'trusted' | 'managed';
      enabled: boolean;
    };

const trustLabels = {
  untrusted: '待审阅',
  modified: '待审阅',
  trusted: '已信任',
  managed: '由策略信任',
};

function ProgressHook({ plugin }: { plugin: Status['plugin'] }) {
  const [hook, setHook] = useState<Hook | null>(null);
  const [attempt, setAttempt] = useState(0);
  useEffect(() => {
    const controller = new AbortController();
    setHook(null);
    request<Hook>('agent-delegation/hook', undefined, controller.signal)
      .then((result) => {
        if (!controller.signal.aborted) setHook(result);
      })
      .catch(() => {
        if (!controller.signal.aborted) setHook({ state: 'unavailable' });
      });
    return () => controller.abort();
  }, [plugin, attempt]);

  const registered = hook?.state === 'registered' ? hook : null;
  const review = registered?.trustStatus === 'untrusted' || registered?.trustStatus === 'modified';
  const label = registered
    ? tr(trustLabels[registered.trustStatus])
    : hook
      ? tr('无法确认钩子状态')
      : '';
  return (
    <>
      <div className="settings-row" role="status" aria-busy={!hook}>
        <span>{tr('长任务进度钩子')}</span>
        <span>
          {label}
          {registered?.enabled === false && ` · ${tr('已停用')}`}
        </span>
      </div>
      {review && (
        <p>
          {tr('在 Codex 的 Hooks 中审阅 Palboo 的 PostToolUse，再选「信任」。终端版用 /hooks。')}
        </p>
      )}
      <div className="settings-actions">
        {review && (
          <Button asChild variant="outline" size="sm">
            <a href="codex://settings">{tr('打开 Codex 设置')}</a>
          </Button>
        )}
        <Button
          variant="outline"
          size="sm"
          disabled={!hook}
          onClick={() => setAttempt((value) => value + 1)}
        >
          {tr('重新读取')}
        </Button>
      </div>
    </>
  );
}

export function useAgentSkill(active: boolean) {
  const [status, setStatus] = useState<Status | null>(null);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const pending = useRef(false);
  const readAbort = useRef<AbortController | null>(null);
  const load = useCallback(
    async (change?: { enabled: boolean; expectedRevision: string } | 'install') => {
      if (pending.current) return;
      pending.current = true;
      const controller = !change ? new AbortController() : null;
      readAbort.current = controller;
      setBusy(true);
      setError('');
      try {
        const next =
          change === 'install'
            ? await request<Status>('agent-delegation/plugin', {})
            : await request<Status>('agent-delegation', change, controller?.signal);
        if (!controller?.signal.aborted) setStatus(next);
      } catch {
        if (!controller?.signal.aborted) {
          if (!change) setStatus(null);
          setError(change ? '无法确认变更是否已保存。' : '无法读取插件状态。');
        }
      } finally {
        if (!controller?.signal.aborted) {
          readAbort.current = null;
          pending.current = false;
          setBusy(false);
        }
      }
    },
    [],
  );

  const refresh = useCallback(() => {
    if (!document.hidden) void load();
  }, [load]);

  useEffect(() => {
    if (!active) return;
    refresh();
    window.addEventListener('focus', refresh);
    document.addEventListener('visibilitychange', refresh);
    return () => {
      if (readAbort.current) {
        readAbort.current.abort();
        readAbort.current = null;
        pending.current = false;
        setBusy(false);
      }
      window.removeEventListener('focus', refresh);
      document.removeEventListener('visibilitychange', refresh);
    };
  }, [active, refresh]);

  return {
    status,
    busy,
    error,
    refresh,
    install: () => {
      if (active) void load('install');
    },
    change: (enabled: boolean) => {
      if (active && status?.installed) void load({ enabled, expectedRevision: status.revision });
    },
  };
}

export function AgentSkillSettings({
  children,
  skill,
  live,
  active,
}: {
  children?: ReactNode;
  skill: ReturnType<typeof useAgentSkill>;
  live: boolean;
  active: boolean;
}) {
  useLocale();
  const { status, busy, error, refresh } = skill;
  const plugin = status?.plugin;
  const installation = !live
    ? tr('未连接')
    : plugin?.version
      ? `${plugin.version} · ${tr(plugin.enabled ? '已启用' : '已停用')}`
      : status
        ? tr('未安装')
        : '';
  return (
    <section className="settings-section" data-settings-page="agent-delegation">
      <div className="settings-row" role="status" aria-busy={busy}>
        <span>{tr('Palboo 插件')}</span>
        <span>{installation}</span>
      </div>
      {live && plugin && (!plugin.enabled || plugin.updateAvailable) && (
        <div className="settings-row">
          <Button variant="outline" size="sm" disabled={busy} onClick={skill.install}>
            {tr(!plugin.version ? '安装插件' : !plugin.enabled ? '启用插件' : '更新插件')}
          </Button>
        </div>
      )}
      {active && live && plugin?.enabled && <ProgressHook plugin={plugin} />}
      {live && status?.installed && (
        <Toggle
          label={tr('本机 Agent 委派')}
          checked={status.enabled}
          disabled={busy}
          onChange={skill.change}
        />
      )}
      {children}
      {live && error && (
        <div className="settings-row">
          <Feedback text={error} failed />
          <Button variant="outline" size="sm" disabled={busy} onClick={refresh}>
            {tr('重新读取')}
          </Button>
        </div>
      )}
    </section>
  );
}
