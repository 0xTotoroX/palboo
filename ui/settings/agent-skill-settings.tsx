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
  modified: '已更改，需重新审阅',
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
    : tr(
        !hook
          ? '正在读取…'
          : hook.state === 'notRegistered'
            ? '未发现进度钩子'
            : '无法读取钩子状态',
      );
  return (
    <>
      <div className="settings-row" role="status">
        <span>{tr('长任务进度钩子')}</span>
        <span>
          {label}
          {registered?.enabled === false && ` · ${tr('已停用')}`}
        </span>
      </div>
      {review && (
        <p>
          {tr(
            '在 Hooks 的插件列表展开 Palboo，核对 PostToolUse 后选择「信任」。终端版在 /hooks 进入 PostToolUse，选中 Palboo 的 /bin/echo 后按 t。',
          )}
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
  const load = useCallback(
    async (change?: { enabled: boolean; expectedRevision: string } | 'install') => {
      if (pending.current) return;
      pending.current = true;
      setBusy(true);
      setError('');
      try {
        setStatus(
          change === 'install'
            ? await request<Status>('agent-delegation/plugin', {})
            : await request<Status>('agent-delegation', change),
        );
      } catch (cause) {
        if (!change) setStatus(null);
        setError(cause instanceof Error ? cause.message : String(cause));
      } finally {
        pending.current = false;
        setBusy(false);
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
      : tr(status ? '未安装' : busy ? '正在读取…' : '未读取');
  return (
    <section className="settings-section" data-settings-page="agent-delegation">
      <div className="settings-row" role="status">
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
      <p>{tr('插件自带 palboo Skill，随 Palboo 更新。安装后可在新聊天中使用。')}</p>
      {live && status?.installed && (
        <p>{tr('在 Codex 聊天里说「让 Antigravity 检查这次改动」。')}</p>
      )}
    </section>
  );
}
