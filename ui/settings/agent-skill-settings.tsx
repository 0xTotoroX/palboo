/* [INPUT]: Authenticated local Codex Skill status and revisions.
 * [OUTPUT]: Skill installation and enablement, with one shared save path for the feature switch.
 * [POS]: Read on entry/focus and explicit retry. No polling or layout registration. */
import { useCallback, useEffect, useRef, useState } from 'react';
import { request } from './api';
import { Button } from './components/ui/button';
import { Feedback } from './settings-controls';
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
  skill,
  live,
}: {
  skill: ReturnType<typeof useAgentSkill>;
  live: boolean;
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
      {live && status?.installed && (
        <div className="settings-row" role="status">
          <span>{tr('委派状态')}</span>
          <span>{tr(status.enabled ? '已启用' : '已停用')}</span>
        </div>
      )}
      {live && error && (
        <div className="settings-row">
          <Feedback text={error} failed />
          <Button variant="outline" size="sm" disabled={busy} onClick={refresh}>
            {tr('重新读取')}
          </Button>
        </div>
      )}
      <p>
        {tr(
          '插件随 Palboo 更新。安装后在新聊天里委派 Agent、咨询 Grok Bot 或汇报长任务。在 Codex 设置的 Hooks 中审阅进度钩子。',
        )}
      </p>
      {live && status?.installed && (
        <p>{tr('在 Codex 聊天里说「让 Antigravity 检查这次改动」。')}</p>
      )}
    </section>
  );
}
