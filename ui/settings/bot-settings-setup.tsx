// First-use settings for an existing or Palboo-managed loopback BDK.
import { useEffect, useRef, useState } from 'react';
import { useLocale } from '../shared/use-locale';
import { tr } from '../shared/i18n.js';
import { request } from './api';
import { SettingsDetail } from './settings-detail';
import { Button } from './components/ui/button';

const labels = {
  checking: ['正在检查本机 BDK…', 'Checking the local BDK…'],
  absent: [
    '本机尚未连接 BDK。可从 npm 官方源安装兼容版本 0.2.27。',
    'Install compatible BDK 0.2.27 from the official npm registry to connect this Mac.',
  ],
  ready: [
    '已连接本机 BDK，当前账号与 Bot 名单已核对。',
    'Connected to the local BDK. Account and roster verified.',
  ],
  portConflict: [
    '本机 3417 端口上的服务未返回兼容名单。请检查该服务，再重新检查。',
    'The service on port 3417 did not return a compatible roster. Check that service and try again.',
  ],
  installConflict: [
    '安装目录已有其他内容。请检查 Palboo 数据目录内的 grokbot-provider-v1。',
    'The install folder is occupied. Inspect grokbot-provider-v1 in the Palboo data directory.',
  ],
  nodeRequired: [
    '请安装 Node.js 22.16 或更高版本及 npm，再重新检查。',
    'Install Node.js 22.16 or later with npm, then check again.',
  ],
  installing: ['正在下载并验证官方 BDK…', 'Downloading and validating the official BDK…'],
  upstreamUnavailable: [
    '官方依赖未能下载。请检查 npm 网络连接，再重试安装。',
    'Could not download the official dependencies. Check access to npm and retry.',
  ],
  upstreamIncompatible: [
    '已下载的 BDK 未通过工具兼容性检查。请检查 Palboo 更新。',
    'The downloaded BDK failed tool validation. Check for a Palboo update.',
  ],
  loginRequired: [
    '请通过官方登录页，使用 Grok Bot 桌面应用中的同一账号登录 BDK。',
    'Sign in to BDK in the official browser flow with the account used in the Grok Bot desktop app.',
  ],
  loggingIn: ['请在浏览器完成官方登录。', 'Complete the official sign-in in your browser.'],
  loginFailed: [
    '官方登录未完成。请检查默认浏览器与网络，再重新登录。',
    'Sign-in did not finish. Check your default browser and network and sign in again.',
  ],
  identityUnavailable: [
    'BDK 未能验证登录身份。请检查网络，必要时重新登录。',
    'BDK could not verify the signed-in identity. Check the network or sign in again.',
  ],
  rosterRequired: [
    '请打开 Grok Bot，登录并等待名单同步，再重新检查。',
    'Open Grok Bot, sign in and wait for the roster to sync, then check again.',
  ],
  accountMismatch: [
    'BDK 与 Grok Bot 使用了不同账号。请切换到同一账号，再重新检查。',
    'BDK and Grok Bot use different accounts. Sign in with the same account and check again.',
  ],
  providerAccountMismatch: [
    '当前服务与 Grok Bot 的账号无法匹配。请核对原服务的登录和桌面账号，再重新检查。',
    'The running provider and desktop account could not be matched. Verify both sign-ins and check again.',
  ],
  canConnect: [
    '账号和名单已核对。连接后，Palboo 会在启动时恢复本机 BDK。',
    'Account and roster verified. After connecting, Palboo will restore this local BDK on startup.',
  ],
  starting: ['正在连接本机 BDK…', 'Connecting to the local BDK…'],
  startFailed: [
    '本机 BDK 启动后未返回已核验的名单。请打开 Grok Bot 并重新检查。',
    'BDK did not return a verified roster after startup. Open Grok Bot and check again.',
  ],
  busy: [
    '另一项接入操作正在进行，请稍后重新检查。',
    'Another setup action is running. Check again shortly.',
  ],
  setupFailed: [
    '接入未完成，请重新检查本机 BDK 状态。',
    'Setup did not finish. Check the local BDK status again.',
  ],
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
  const [state, setState] = useState<State>('checking');
  const [busy, setBusy] = useState(false);
  const [connection, setConnection] = useState('');
  const lock = useRef(false);
  async function run(action: Action) {
    if (lock.current) return;
    lock.current = true;
    setBusy(true);
    setState(pending[action]);
    try {
      const result = await request<{
        state: State;
        source?: 'existing' | 'managed';
        count?: number;
      }>('grokbot/setup', { action });
      if (result.state === 'ready') {
        setConnection(result.source === 'existing' ? 'existing' : 'managed');
      }
      setState(Object.hasOwn(labels, result.state) ? result.state : 'setupFailed');
    } catch {
      setState('setupFailed');
    } finally {
      lock.current = false;
      setBusy(false);
    }
  }
  useEffect(() => {
    if (!hidden && live) void run('status');
  }, [hidden, live]);
  const signIn = [
    'loginRequired',
    'loginFailed',
    'accountMismatch',
    'identityUnavailable',
  ].includes(state);
  return (
    <div className="bot-settings-setup" hidden={hidden}>
      <SettingsDetail id="settings-bot-setup" title={tr('接入 Grok Bot')} hidden={hidden}>
        <p role="status" className="settings-description">
          {state === 'ready' && connection === 'existing'
            ? en
              ? 'Connected to the existing local BDK. Account and roster verified.'
              : '已复用本机 BDK，当前账号与 Bot 名单已核对。'
            : labels[state][en ? 1 : 0]}
        </p>
        {state === 'ready' && (
          <p>
            {en
              ? 'For calls from Codex, install the Palboo plugin under Agent delegation.'
              : '要从 Codex 调用，请在「Agent 委派」安装 Palboo 插件。'}
          </p>
        )}
        {state === 'canConnect' && (
          <p>
            {en
              ? 'BDK looks up Bots by name. If a Bot is renamed or deleted just before a call, the upstream service can create a Bot with the old name.'
              : 'BDK 按名称调用。如果 Bot 恰好在调用前改名或删除，上游服务可能按旧名称新建 Bot。'}
          </p>
        )}
        <div className="settings-actions">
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
          <Button
            type="button"
            variant="ghost"
            disabled={!live || busy}
            onClick={() => void run('status')}
          >
            {en ? 'Check again' : '重新检查'}
          </Button>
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
            <Button type="button" disabled={!live || busy} onClick={() => void run('connect')}>
              {en ? 'Connect BDK' : '连接 BDK'}
            </Button>
          )}
        </div>
      </SettingsDetail>
    </div>
  );
}
