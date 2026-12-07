import { Notice } from './settings-controls';
/* [INPUT]: 手动更新 API 返回的版本与摘要、现有设置草稿及共享控件。
 * [OUTPUT]: 本地安装版本、显式检查、版本说明和更新进度页交接；断线失效旧读数与更新候选。
 * [POS]: 通用设置；不后台联网检查，不自动下载或切换开发模式。
 * [PROTOCOL]: 变更时更新此头部，然后检查 AGENTS.md。 */
import { useEffect, useRef, useState } from 'react';
import { useLocale } from '../shared/use-locale';
import { tr } from '../shared/i18n.js';
import { request } from './api';
import { Card } from './components/ui/card';
import { Button } from './components/ui/button';
import { ActionLabel } from './components/ui/action-feedback';
import type { SettingsEditor } from './use-settings-form';

type UpdateState = {
  currentVersion: string;
  revision: number;
  canInstall: boolean;
  reason: string | null;
  checked: boolean;
  hasUpdate?: boolean;
  release?: { version: string; url: string; asset: { sha256: string } | null };
};
export function AppUpdateSettings({
  live,
  editor,
  modeEditing = false,
}: {
  live: boolean;
  editor: SettingsEditor;
  modeEditing?: boolean;
}) {
  useLocale();
  const [state, setState] = useState<UpdateState | null>(null);
  const [busy, setBusy] = useState('');
  const [error, setError] = useState('');
  const sequence = useRef(0);
  const pending = useRef(false);
  const dirty = editor.dirty || editor.saving || editor.remoteChanged || modeEditing;
  useEffect(() => {
    if (!live) {
      sequence.current++;
      setState(null);
      setError('');
      return;
    }
    let disposed = false;
    const current = ++sequence.current;
    request<UpdateState>('app-update')
      .then((value) => {
        if (!disposed && current === sequence.current) setState(value);
      })
      .catch((reason) => {
        if (!disposed && current === sequence.current) setError(reason.message);
      });
    return () => {
      disposed = true;
    };
  }, [live]);
  async function check() {
    if (!live || pending.current) return;
    pending.current = true;
    const current = ++sequence.current;
    setBusy('check');
    setError('');
    try {
      const value = await request<UpdateState>('app-update/check', {});
      if (current === sequence.current) setState(value);
    } catch (reason) {
      if (current === sequence.current) setError((reason as Error).message);
    } finally {
      pending.current = false;
      setBusy('');
    }
  }
  async function install() {
    if (
      !live ||
      pending.current ||
      dirty ||
      !state?.canInstall ||
      !state.hasUpdate ||
      !state.release?.asset
    )
      return;
    pending.current = true;
    setBusy('install');
    setError('');
    try {
      const value = await request<{ url: string }>('app-update', {
        version: state.release.version,
        sha256: state.release.asset.sha256,
        currentVersion: state.currentVersion,
        expectedRevision: state.revision,
      });
      window.location.assign(value.url);
    } catch (reason) {
      setError((reason as Error).message);
      pending.current = false;
      setBusy('');
    }
  }
  const available = state?.checked && state.hasUpdate ? state.release : undefined;
  const checkLabel = tr('检查更新');
  const checkingLabel = tr('正在检查…');
  return (
    <Card tabIndex={-1} id="settings-app-update" aria-labelledby="app-update-title">
      <div className="settings-section-heading settings-update-row">
        <div className="settings-update-title">
          <span className="settings-row-label" id="app-update-title">
            {tr('应用更新')}
          </span>
          <output id="app-update-version" tabIndex={-1} aria-label={tr('当前版本')} aria-live="off">
            {state ? `v${state.currentVersion}` : '—'}
          </output>
        </div>
        <Button
          className="settings-update-action"
          type="button"
          variant="outline"
          disabled={!live || !!busy}
          onClick={() => void check()}
        >
          <ActionLabel
            labels={[checkLabel, checkingLabel]}
            text={busy === 'check' ? checkingLabel : checkLabel}
          />
        </Button>
      </div>
      {state?.checked && (
        <Notice>
          {available
            ? tr('发现新版本 v{{version}}', { version: available.version })
            : tr('当前无需更新。')}
          {available && !available.asset && ` ${tr('此版本仅提供源码，没有安装包。')}`}
        </Notice>
      )}
      {available && state?.reason && <Notice>{tr(state.reason)}</Notice>}
      {available?.asset && dirty && <Notice>{tr('请先保存或还原当前设置，再更新。')}</Notice>}
      {error && <Notice failed>{tr(error)}</Notice>}
      {available && (
        <div className="settings-actions">
          <Button asChild variant="ghost">
            <a href={available.url} target="_blank" rel="noreferrer">
              {tr('更新说明')}
            </a>
          </Button>
          {available.asset && (
            <Button
              type="button"
              disabled={!live || !!busy || dirty || !state?.canInstall}
              onClick={() => void install()}
            >
              {tr(busy === 'install' ? '正在准备…' : '更新并重启')}
            </Button>
          )}
        </div>
      )}
    </Card>
  );
}
