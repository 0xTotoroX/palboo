/* [INPUT]: Existing connection, restart and performance preferences with authenticated APIs.
 * [OUTPUT]: 连接状态、暂停、聊天归档导航、连接诊断与性能监测；采样限于当前可见页。
 * [POS]: Keeps temporary disconnect separate from persisted integration pause; no configuration or API changes.
 * [PROTOCOL]: 变更时更新此头部，然后检查 AGENTS.md。 */
import { toolTitles } from '../shared/features';
import { useState, useEffect } from 'react';
import { useLocale } from '../shared/use-locale';
import { tr } from '../shared/i18n.js';
import { ConfirmationButton, useConfirmation } from './settings-confirmation';
import { Button } from './components/ui/button';
import { Input } from './components/ui/input';
import { Card } from './components/ui/card';
import { NativeSelect } from './components/ui/native-select';
import { Field, Feedback } from './settings-controls';
import { SettingsDisclosure } from './settings-disclosure';
import { Icon } from '../shared/icons/react';
import { PerformanceSettings, usePerformanceSettings } from './performance-settings';
import { request, type View } from './api';
import type { SettingsEditor } from './use-settings-form';

export function ConnectionSettings({
  advanced = true,
  editor,
  view,
  live,
  active = true,
  notify,
}: {
  advanced?: boolean;
  editor: SettingsEditor;
  view: View | null;
  live: boolean;
  active?: boolean;
  notify: (text: string, failed?: boolean) => void;
}) {
  useLocale();
  const { form, change } = editor;
  const { confirm, confirmation } = useConfirmation(
    editor.saved?.configurationRevision,
    editor.saving || editor.remoteChanged,
  );
  const [endpoint, setEndpoint] = useState(''),
    [targetId, setTargetId] = useState(''),
    [connectionEdited, setConnectionEdited] = useState(false),
    [busy, setBusy] = useState('');
  const [retryFailed, setRetryFailed] = useState(false);
  const performance = usePerformanceSettings(live, active);
  const paused = performance.state?.preferences.integrationEnabled === false;
  const connection = view?.connection;
  const connected = connection?.status === 'connected';
  const unresponsive = connection?.status === 'unresponsive';
  const connecting = connection?.status === 'connecting';
  const attached = connected || unresponsive;
  const showRecovery =
    live && !paused && (retryFailed || unresponsive || (attached && connectionEdited));
  const showRestartPolicy =
    advanced || form?.hostRestartPolicy === 'force' || editor.saved?.hostRestartPolicy === 'force';
  const showPerformance = advanced || performance.monitoring;
  const showDiagnostics = advanced || showRecovery || showRestartPolicy || showPerformance;
  const blocked = !live || !!busy || performance.busy || connecting;
  const needsLaunch =
    live &&
    !paused &&
    !attached &&
    !connecting &&
    !import.meta.env?.DEV &&
    !connection?.endpoint &&
    !connection?.targets.length;

  useEffect(() => {
    if (!connectionEdited && connection?.endpoint) {
      setEndpoint(connection.endpoint);
      setTargetId(connection.targetId || '');
    }
  }, [connection?.endpoint, connection?.targetId, connectionEdited]);

  async function run(name: 'connect' | 'copy' | 'disconnect', action: () => Promise<unknown>) {
    if (blocked) return;
    setBusy(name);
    try {
      await action();
    } catch {
      if (name === 'disconnect')
        throw Error(tr('无法确认是否已断开。关闭此窗口后，查看桌面连接状态。'));
      if (name === 'connect') setRetryFailed(true);
      notify(
        tr(
          name === 'connect'
            ? '未能连接 Codex。确认 ChatGPT 已打开，再检查本机调试端口。'
            : '复制失败，请再点「复制启动命令」。',
        ),
        true,
      );
    } finally {
      setBusy('');
    }
  }

  const connectButton = (
    <Button
      id="connect-codex-manual"
      type="button"
      variant={attached ? 'outline' : 'default'}
      disabled={blocked || paused}
      onClick={() =>
        void run('connect', async () => {
          await request('connect', { endpoint, targetId: targetId || null });
          setConnectionEdited(false);
          setRetryFailed(false);
        }).catch(() => {})
      }
    >
      {tr(busy === 'connect' || connecting ? '正在连接…' : attached ? '重新连接' : '连接 Codex')}
    </Button>
  );
  const pauseButton = (
    <Button
      id="connection-pause"
      aria-label={tr(paused ? '恢复连接' : '持续暂停')}
      type="button"
      variant={paused ? 'default' : 'outline'}
      disabled={blocked || performance.disabled}
      onClick={() => void performance.save({ integrationEnabled: paused })}
    >
      {tr(paused ? '恢复连接' : '持续暂停')}
    </Button>
  );
  return (
    <>
      {confirmation}
      <Card id="settings-connection" aria-labelledby="connection-title" tabIndex={-1}>
        <div className="settings-section-heading">
          <h2 id="connection-title">{tr('桌面连接')}</h2>
          <span role="status" className="text-sm text-muted-foreground">
            {tr(
              !live
                ? '本地服务未连接'
                : paused
                  ? '已暂停'
                  : unresponsive
                    ? '页面暂未响应'
                    : connected
                      ? '已连接'
                      : connecting
                        ? '正在连接…'
                        : '未连接',
            )}
          </span>
        </div>
        {paused && <p className="settings-help">{tr('重启后仍保持暂停。')}</p>}
        {needsLaunch && (
          <p className="settings-help">
            {tr(
              import.meta.env?.DEV
                ? '首次接入：等待任务结束并完整退出 ChatGPT，再在终端运行启动命令。'
                : '首次接入：请先完整退出 ChatGPT，再按下方按钮准备连接。',
            )}
          </p>
        )}
        <div className="settings-actions mt-4" data-settings-navigation>
          {needsLaunch && (
            <Button
              id="copy-codex-launch"
              type="button"
              disabled={blocked}
              onClick={() =>
                void run('copy', async () => {
                  await navigator.clipboard.writeText('palboo launch --restart-running');
                  notify(tr('已复制启动命令'));
                }).catch(() => {})
              }
            >
              {tr(import.meta.env?.DEV ? '复制启动命令' : '准备启动命令')}
            </Button>
          )}
          {pauseButton}
          {live && !connected && !paused && !needsLaunch && connectButton}
          {attached && !paused && (
            <ConfirmationButton
              id="disconnect-codex"
              type="button"
              variant="ghost"
              disabled={blocked}
              title={tr('断开本次 Codex 连接？')}
              description={tr('Palboo 将停止跟随当前聊天并收回桌面浮窗，启动偏好不会改变。')}
              confirmLabel={tr('确认断开')}
              onConfirm={() =>
                run('disconnect', async () => {
                  await request('disconnect', {});
                })
              }
            >
              {tr('断开本次')}
            </ConfirmationButton>
          )}
          <Button asChild variant="outline" data-settings-navigation>
            <a href="#settings-chat-archive">{toolTitles.chatArchive}</a>
          </Button>
        </div>
        {live && !paused && !connected && !connecting && !needsLaunch && connection?.message && (
          <p className="settings-help">
            {tr(
              unresponsive
                ? '切回 ChatGPT，再试「重新连接」。'
                : '确认 ChatGPT 已打开，再试「连接 Codex」。',
            )}
          </p>
        )}
        <Feedback
          text={performance.message}
          failed={!!performance.message}
          target={performance.target}
        />
      </Card>
      <SettingsDisclosure
        id="connection-diagnostics"
        className="settings-disclosure settings-subsection"
        initiallyOpen={false}
        hidden={!showDiagnostics}
        data-settings-advanced-only
        forceOpen={
          showRecovery || (!advanced && (showRestartPolicy || showPerformance)) || undefined
        }
      >
        <summary>
          <span>
            <span className="settings-disclosure-title">{tr('高级连接选项')}</span>
            <span className="settings-disclosure-summary">{tr('自动重开与排查工具')}</span>
          </span>
          <Icon name="chevron-right" />
        </summary>
        <div className="settings-disclosure-content space-y-5">
          <div className="settings-control-group">
            {form && showRestartPolicy && (
              <Field id="host-restart-policy" label={tr('ChatGPT 已打开却无法自动连接时')}>
                <NativeSelect
                  id="host-restart-policy"
                  controlWidth="medium"
                  value={form.hostRestartPolicy}
                  onChange={(event) => {
                    if (event.target.value === 'force') {
                      event.stopPropagation();
                      confirm({
                        title: tr('允许直接强制重开？'),
                        description: tr(
                          '以后无法连接已打开的 Codex 时，将不再询问而直接强制退出，可能中断任务或丢失未保存内容。',
                        ),
                        confirmLabel: tr('确认启用'),
                        action: () => {
                          change('hostRestartPolicy', 'force');
                          return editor.save();
                        },
                      });
                    } else change('hostRestartPolicy', 'ask');
                  }}
                >
                  <option value="ask">{tr('询问后正常重开')}</option>
                  <option value="force" disabled={!advanced}>
                    {tr('直接强制重开')}
                  </option>
                </NativeSelect>
              </Field>
            )}
          </div>
          <SettingsDisclosure
            id="connection-troubleshooting"
            className="settings-disclosure settings-subsection"
            initiallyOpen={false}
            hidden={!advanced && !showRecovery && !showPerformance}
            data-settings-advanced-only
            forceOpen={showRecovery || (!advanced && showPerformance) || undefined}
          >
            <summary>
              <span>
                <span className="settings-disclosure-title">{tr('排查连接问题')}</span>
                <span className="settings-disclosure-summary">{tr('端口、窗口与性能监测')}</span>
              </span>
              <Icon name="chevron-right" />
            </summary>
            <div className="settings-disclosure-content space-y-5">
              <div
                className="settings-control-group"
                hidden={!advanced && !showRecovery}
                data-settings-advanced-only
              >
                <div
                  data-settings-navigation
                  onChange={(event) => event.stopPropagation()}
                  onKeyDown={(event) => {
                    if (
                      event.key === 'Enter' &&
                      !event.nativeEvent.isComposing &&
                      event.target instanceof HTMLInputElement
                    )
                      event.preventDefault();
                  }}
                >
                  <Field id="cdp-endpoint" label={tr('本机调试端口')}>
                    <Input
                      id="cdp-endpoint"
                      readOnly={import.meta.env?.DEV}
                      value={endpoint}
                      onChange={(event) => {
                        setEndpoint(event.target.value);
                        setTargetId('');
                        setConnectionEdited(true);
                      }}
                      placeholder={tr('9229 或 http://127.0.0.1:9229')}
                      spellCheck={false}
                    />
                  </Field>
                  {(connection?.targets.length || 0) > 1 && (
                    <Field id="target" label={tr('Codex 窗口')}>
                      <NativeSelect
                        id="target"
                        disabled={import.meta.env?.DEV}
                        value={targetId}
                        onChange={(event) => {
                          setTargetId(event.target.value);
                          setConnectionEdited(true);
                        }}
                      >
                        <option value="">{tr('自动选择')}</option>
                        {connection?.targets.map((target) => (
                          <option key={target.id} value={target.id}>
                            {target.title}
                          </option>
                        ))}
                      </NativeSelect>
                    </Field>
                  )}
                  {!paused && (connected || needsLaunch) && (
                    <div className="settings-actions">{connectButton}</div>
                  )}
                </div>
              </div>
              {showPerformance && <PerformanceSettings performance={performance} active={active} />}
            </div>
          </SettingsDisclosure>
        </div>
      </SettingsDisclosure>
    </>
  );
}
