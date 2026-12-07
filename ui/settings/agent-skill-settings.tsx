import type { ReactNode } from 'react';
/* [INPUT]: Authenticated local Codex plugin and delegation policy.
 * [OUTPUT]: Installation, updates and independent adapter switches.
 * [POS]: Read on entry/focus and explicit retry. No polling or layout registration. */
import { useCallback, useEffect, useRef, useState } from 'react';
import { request } from './api';
import { Icon } from '../shared/icons/react';
import { Button, IconButton } from './components/ui/button';
import { Feedback, Toggle } from './settings-controls';
import { tr } from '../shared/i18n.js';
import { useLocale } from '../shared/use-locale';

export function useAgentDelegationMaster(active: boolean) {
  const [enabled, setEnabled] = useState<boolean | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const anchor = useRef<HTMLDivElement>(null);
  const saving = useRef(false);
  const readVersion = useRef(0);

  useEffect(() => {
    if (!active) return;
    const controller = new AbortController();
    const refresh = () => {
      if (document.hidden || saving.current) return;
      const version = ++readVersion.current;
      void request<{ enabled: boolean }>('agent-delegation/master', undefined, controller.signal)
        .then((status) => {
          if (controller.signal.aborted || version !== readVersion.current) return;
          setEnabled(status.enabled);
          setError('');
        })
        .catch(() => {
          if (controller.signal.aborted || version !== readVersion.current) return;
          setEnabled(null);
          setError('无法读取委派状态。');
        });
    };
    refresh();
    window.addEventListener('focus', refresh);
    return () => {
      controller.abort();
      window.removeEventListener('focus', refresh);
    };
  }, [active]);

  const change = async (next: boolean) => {
    if (!active || enabled === null || saving.current) return;
    saving.current = true;
    readVersion.current++;
    setBusy(true);
    setError('');
    try {
      const status = await request<{ enabled: boolean }>('agent-delegation/master', {
        enabled: next,
      });
      setEnabled(status.enabled);
    } catch {
      setError('无法确认变更是否已保存。');
      const current = await request<{ enabled: boolean }>('agent-delegation/master').catch(
        () => null,
      );
      setEnabled(current?.enabled ?? null);
    } finally {
      saving.current = false;
      setBusy(false);
    }
  };
  return { enabled, busy, error, anchor, change };
}

type Status = {
  installed: boolean;
  enabled: boolean;
  revision: string;
  agents: { id: string; name: string; enabled: boolean; available: boolean }[];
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
  const readAbort = useRef<AbortController | null>(null);
  const load = useCallback(
    async (
      change?: { agentId: string; enabled: boolean; expectedRevision: string } | 'install',
    ) => {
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
    change: (agentId: string, enabled: boolean) => {
      if (active && status?.installed)
        void load({ agentId, enabled, expectedRevision: status.revision });
    },
  };
}

export function AgentSkillSettings({
  children,
  skill,
  live,
}: {
  children?: ReactNode;
  skill: ReturnType<typeof useAgentSkill>;
  live: boolean;
}) {
  useLocale();
  const { status, busy, error, refresh } = skill;
  const plugin = status?.plugin;
  return (
    <section
      className="settings-section settings-control-group"
      data-settings-page="agent-delegation"
    >
      {live && plugin && (!plugin.version || !plugin.enabled || plugin.updateAvailable) && (
        <div className="settings-row">
          <span>{tr('Palboo 插件')}</span>
          <Button variant="outline" size="sm" disabled={busy} onClick={skill.install}>
            {tr(!plugin.version ? '安装插件' : !plugin.enabled ? '启用插件' : '更新插件')}
          </Button>
        </div>
      )}
      {live &&
        status?.installed &&
        status.agents?.map((agent) => (
          <Toggle
            key={agent.id}
            label={agent.name}
            checked={agent.enabled}
            disabled={busy}
            onChange={(value) => skill.change(agent.id, value)}
          />
        ))}
      {children}
      {live && error && (
        <div className="settings-row">
          <Feedback text={error} failed />
          <IconButton aria-label={tr('重新读取')} disabled={busy} onClick={refresh}>
            <Icon name="refresh" />
          </IconButton>
        </div>
      )}
    </section>
  );
}
