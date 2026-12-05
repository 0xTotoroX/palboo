/* [INPUT]: Authenticated local Codex Skill status and revisions.
 * [OUTPUT]: Skill installation and enablement, with one shared save path for the feature switch.
 * [POS]: Read on entry/focus and explicit retry. No polling or layout registration. */
import { useCallback, useEffect, useRef, useState } from 'react';
import { request } from './api';
import { Button } from './components/ui/button';
import { Feedback } from './settings-controls';
import { tr } from '../shared/i18n.js';
import { useLocale } from '../shared/use-locale';

type Status = { installed: boolean; enabled: boolean; revision: string };

export function useAgentSkill(active: boolean) {
  const [status, setStatus] = useState<Status | null>(null);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const pending = useRef(false);
  const load = useCallback(async (change?: { enabled: boolean; expectedRevision: string }) => {
    if (pending.current) return;
    pending.current = true;
    setBusy(true);
    setError('');
    try {
      setStatus(await request<Status>('agent-delegation', change));
    } catch (cause) {
      setStatus(null);
      setError(cause instanceof Error ? cause.message : String(cause));
    } finally {
      pending.current = false;
      setBusy(false);
    }
  }, []);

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
  const installation = !live
    ? tr('未连接')
    : status
      ? tr(status.installed ? '已安装' : '未安装')
      : tr(busy ? '正在读取…' : '未读取');
  return (
    <section className="settings-section" data-settings-page="agent-delegation">
      <div className="settings-row" role="status">
        <span>palboo Skill</span>
        <span>{installation}</span>
      </div>
      {live && status?.installed && (
        <div className="settings-row" role="status">
          <span>{tr('委派状态')}</span>
          <span>{tr(status.enabled ? '已启用' : '已停用')}</span>
        </div>
      )}
      {live && (error || status?.installed === false) && (
        <div className="settings-row">
          <Feedback text={error || tr('请先在 Codex 中安装 palboo Skill。')} failed={!!error} />
          <Button variant="outline" size="sm" disabled={busy} onClick={refresh}>
            {tr('重新读取')}
          </Button>
        </div>
      )}
      {live && status?.installed && (
        <p>{tr('在 Codex 聊天里说「让 Antigravity 检查这次改动」。')}</p>
      )}
    </section>
  );
}
