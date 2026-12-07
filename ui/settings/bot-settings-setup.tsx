// First-use settings for an existing or Palboo-managed loopback BDK.
import { useEffect, useId, useRef, useState } from 'react';
import { useLocale } from '../shared/use-locale';
import { tr } from '../shared/i18n.js';
import { request } from './api';
import { SettingsDetail } from './settings-detail';
import { Button, IconButton } from './components/ui/button';
import { Icon } from '../shared/icons/react';

const labels = {
  checking: '',
  absent: '',
  ready: '已连接',
  portConflict: '请检查占用本机 3417 端口的服务，再点「重新检查」。',
  installConflict: '安装目录已有内容。请检查 Palboo 数据目录中的 grokbot-provider-v1。',
  nodeRequired: '请安装 Node.js 22.16 或更高版本及 npm，再点「重新检查」。',
  installing: '',
  upstreamUnavailable: '下载失败。请检查 npm 网络连接，再安装。',
  upstreamIncompatible: 'BDK 版本不兼容。请检查 Palboo 更新。',
  loginRequired: '请用 Grok Bot 桌面应用中的账号登录 BDK。',
  loggingIn: '请在浏览器完成登录。',
  loginFailed: '无法确认登录。请用 Grok Bot 桌面应用中的账号重新登录 BDK。',
  identityUnavailable: '无法确认登录。请用 Grok Bot 桌面应用中的账号重新登录 BDK。',
  rosterRequired: '请打开 Grok Bot 同步名单，再点「重新检查」。',
  accountMismatch: '请用 Grok Bot 桌面应用中的账号登录 BDK。',
  providerAccountMismatch: '请将本机 BDK 和 Grok Bot 切换到同一账号，再点「重新检查」。',
  canConnect: '',
  starting: '',
  startFailed: '请打开 Grok Bot 同步名单，再点「重新检查」。',
  busy: '',
  setupFailed: '接入未完成。请点「重新检查」。',
} as const;
type State = keyof typeof labels;
type Action = 'status' | 'install' | 'login' | 'connect';
const pending = {
  status: 'checking',
  install: 'installing',
  login: 'loggingIn',
  connect: 'starting',
} as const;

export function BotSetupSettings({ hidden, live }: { hidden: boolean; live: boolean }) {
  const en = useLocale() === 'en';
  const connectWarning = useId();
  const [state, setState] = useState<State>('checking');
  const [busy, setBusy] = useState(false);
  const lock = useRef<boolean | AbortSignal>(false);
  async function run(action: Action, signal?: AbortSignal) {
    if (lock.current) return;
    lock.current = signal ?? true;
    setBusy(true);
    setState(pending[action]);
    try {
      const result = await request<{
        state: State;
        source?: 'existing' | 'managed';
        count?: number;
      }>('grokbot/setup', { action }, signal);
      if (!signal?.aborted)
        setState(Object.hasOwn(labels, result.state) ? result.state : 'setupFailed');
    } catch {
      if (!signal?.aborted) setState('setupFailed');
    } finally {
      if (!signal?.aborted) {
        lock.current = false;
        setBusy(false);
      }
    }
  }
  useEffect(() => {
    if (hidden || !live || lock.current) return;
    const controller = new AbortController();
    void run('status', controller.signal);
    return () => {
      controller.abort();
      if (lock.current === controller.signal) {
        lock.current = false;
        setBusy(false);
      }
    };
  }, [hidden, live]);
  const signIn = [
    'loginRequired',
    'loginFailed',
    'accountMismatch',
    'identityUnavailable',
  ].includes(state);
  const failed = ![
    'ready',
    'loginRequired',
    'loggingIn',
    'nodeRequired',
    'rosterRequired',
  ].includes(state);
  return (
    <div className="bot-settings-setup" hidden={hidden}>
      <SettingsDetail id="settings-bot-setup" title={tr('接入 Grok Bot')} hidden={hidden}>
        {labels[state] && (
          <p role={failed ? 'alert' : 'status'} className="settings-description">
            {tr(labels[state])}
          </p>
        )}
        {state === 'canConnect' && (
          <p id={connectWarning} className="settings-description">
            {tr(
              'BDK 按名称发送消息。若 Bot 在名单核对后改名或被删除，发送时可能按旧名称新建 Bot。',
            )}
          </p>
        )}
        <div className="settings-actions" aria-busy={busy}>
          {state === 'nodeRequired' && (
            <a href="https://nodejs.org/en/download" target="_blank" rel="noreferrer">
              Node.js
            </a>
          )}
          {state === 'rosterRequired' && (
            <a href="https://grok.com/product/download" target="_blank" rel="noreferrer">
              {en ? 'Download Grok Bot' : '下载 Grok Bot'}
            </a>
          )}
          <IconButton
            aria-label={en ? 'Check again' : '重新检查'}
            disabled={!live || busy}
            onClick={() => void run('status')}
          >
            <Icon name="refresh" />
          </IconButton>
          {['absent', 'upstreamUnavailable', 'upstreamIncompatible'].includes(state) && (
            <Button type="button" disabled={!live || busy} onClick={() => void run('install')}>
              {en ? 'Install official BDK' : '安装官方 BDK'}
            </Button>
          )}
          {signIn && (
            <Button type="button" disabled={!live || busy} onClick={() => void run('login')}>
              {en ? 'Sign in to BDK' : '登录 BDK'}
            </Button>
          )}
          {state === 'canConnect' && (
            <Button
              type="button"
              aria-describedby={connectWarning}
              disabled={!live || busy}
              onClick={() => void run('connect')}
            >
              {en ? 'Connect BDK' : '连接 BDK'}
            </Button>
          )}
        </div>
      </SettingsDetail>
    </div>
  );
}
