/*
 * [INPUT]: Git worktrees、Rust/Node、来源选择器与独立开发数据目录。
 * [OUTPUT]: 原子发布私有会话记录，设置页热更新、胶囊热加载及阅读器网页先构建后内嵌；宿主准备与内嵌资源跨进程共用内容及工具链验证后的程序缓存，后台启动或交接时确认目标替换后同步刷新租约与配置；显式 --target 通过配置绑定后台；Rust/内嵌资源编译成功后交接后台；显式 --restart-running 复用宿主准备，安全恢复失效租约，启动错误传回 App；App 会话按宿主身份冻结交接、等待 Palboo 后台退出。
 * [POS]: 持久开发编排与统一设置入口；先绑定稳定地址供后台齿轮打开，各来源隔离 Vite 缓存；持有目标租约并串行交接 worktree，仅构建输入变化延后热更新，显式启用时委托共享宿主启动策略，暂停并恢复安装版连接，不改写官方应用包。
 * [PROTOCOL]: 变更时更新此头部，然后检查 AGENTS.md。
 */
import { compatibleEnvironment, sourceBinaryName } from './brand.mjs';
import { startupPhase } from './startup-progress.mjs';
import {
  readFileSync,
  statSync,
  writeFileSync,
  existsSync,
  mkdirSync,
  rmSync,
  copyFileSync,
  renameSync,
  watch,
} from 'node:fs';
import { join, resolve } from 'node:path';
import { homedir } from 'node:os';
import { debuglog, parseArgs } from 'node:util';
import { spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { createServer as createHttpServer } from 'node:http';
import { createServer } from 'vite';
import { buildDevPanel, isDevPanelInput } from './dev-panel.mjs';
import { nativeSourceFingerprint, prepareNativeBinary } from './dev-native.mjs';
import { isWebInput, prepareWebAssets } from './dev-web.mjs';
import { startGateway, command, stopChild, until } from './dev-runtime.mjs';
import {
  sourcePreference,
  inspectWorktrees,
  selectSource,
  readRecord,
  claimLease,
  claimTarget,
  sourceSwitcher,
} from './dev-sources.mjs';
import {
  connectedHostReplacement,
  findDevelopmentHost,
  hostSettingsDirectory,
  initializeData,
  inspectLiveHost,
  pauseInstallation,
  restoreInstallation,
  findHostProcess,
  watchHostProcess,
} from './dev-host.mjs';

startupPhase('supervisor');
const controllerRoot = resolve(import.meta.dirname, '..');
const controllerDirectory = join(controllerRoot, 'target/dev');
const preference = sourcePreference(controllerRoot);
let root = controllerRoot;
const { values: args } = parseArgs({
  options: {
    'no-open': { type: 'boolean' },
    'restart-running': { type: 'boolean' },
    'exit-with-host': { type: 'boolean' },
    help: { type: 'boolean' },
    cdp: { type: 'string' },
    target: { type: 'string' },
    source: { type: 'string' },
  },
});
if (args.help) {
  console.log(
    'npm run dev [-- --no-open] [--restart-running] [--cdp PORT] [--target ID] [--source WORKTREE_PATH]：连接真实 Codex；保存自动更新，Ctrl+C 恢复安装版。',
  );
  process.exit(0);
}
const source = resolve(
  process.env.PALBOO_HOME || join(homedir(), 'Library/Application Support/palboo'),
);
const lock = join(controllerDirectory, 'owner.json');
let releaseController;
const journal = join(controllerDirectory, 'paused-installation.json');
let directory, data, binary, snapshot, options, env;
let releaseSource = () => {},
  releaseTarget = () => {};
function context(path) {
  const directory = join(path, 'target/dev');
  const data = join(directory, 'real');
  const snapshot = join(directory, 'panel.json');
  mkdirSync(join(directory, 'bin'), { recursive: true, mode: 0o700 });
  mkdirSync(data, { recursive: true, mode: 0o700 });
  const env = compatibleEnvironment({
    ...process.env,
    CARGO_TARGET_DIR: join(path, 'target'),
    PALBOO_HOME: data,
    PALBOO_DEV_ASSETS: snapshot,
    ...(settingsUrl
      ? { PALBOO_DEV_SETTINGS: `${settingsUrl}/#token=${encodeURIComponent(token)}` }
      : {}),
  });
  delete env.PALBOO_DEV_CODEX_HOST_OWNER;
  delete env.CODEX_BUDDY_DEV_CODEX_HOST_OWNER;
  delete env.PALBOO_PANEL_TEST;
  delete env.CODEX_BUDDY_PANEL_TEST;
  return {
    root: path,
    directory,
    data,
    binary: join(directory, 'bin/palboo'),
    snapshot,
    env,
    options: { cwd: path, env },
  };
}
function useContext(value) {
  ({ root, directory, data, binary, snapshot, options, env } = value);
}
function syncHostTarget(target = host.target) {
  const nextTarget = claimTarget({ ...host, target }, controllerRoot);
  releaseTarget();
  releaseTarget = nextTarget;
  host.target = target;
  initializeData(source, data, host);
}
const children = new Set();
const watchers = [];
const watchLog = debuglog('palboo-dev-watch');
let service,
  runtime,
  gateway,
  host,
  vite,
  httpServer,
  closing = false,
  rebuilding = false,
  canRestore = false;
let pendingNative = false,
  pendingPanel = false,
  timer;
const webBuildStop = new AbortController();
// Vite sets the server process to development after startup. Keep the packaged build mode.
const packagedNodeEnv = process.env.NODE_ENV || 'production';
const execute = (program, args, buildOptions = options) => {
  if (closing) throw new Error('开发会话正在退出，不再启动构建进程');
  return command(program, args, buildOptions, children);
};
function prepareSourceWeb(path, buildOptions) {
  const buildEnv = { ...buildOptions.env, NODE_ENV: packagedNodeEnv };
  return prepareWebAssets(
    path,
    () => {
      if (closing) throw new Error('开发会话正在退出，不再启动构建进程');
      return command(
        'npm',
        ['run', 'build:web'],
        { ...buildOptions, env: buildEnv },
        children,
        true,
      );
    },
    webBuildStop.signal,
    buildEnv,
  );
}
const token = randomUUID();
let nativeFingerprint, switcher, settingsUrl, switchTask;
let buildError = '';
let sourceEpoch = randomUUID();
let injectedSettings;
let hostProcess, stopHostWatch, cleanupTask;

async function api(path, body) {
  const response = await fetch(`http://127.0.0.1:${runtime.port}/api/${path}`, {
    method: body === undefined ? 'GET' : 'POST',
    headers: { Authorization: `Bearer ${runtime.token}`, 'Content-Type': 'application/json' },
    body: body === undefined ? undefined : JSON.stringify(body),
    signal: AbortSignal.timeout(path === 'settings/open' ? 16000 : 10000),
  });
  const result = await response.json();
  if (!response.ok) throw new Error(result.message || '开发后台请求失败');
  return result;
}
function assertBackendStopped() {
  if (existsSync(join(data, 'runtime.json'))) {
    const prior = JSON.parse(readFileSync(join(data, 'runtime.json')));
    try {
      process.kill(prior.pid, 0);
      throw new Error('开发数据目录仍有后台运行；请先关闭该开发后台，再启动。');
    } catch (error) {
      if (error.code !== 'ESRCH') throw error;
    }
  }
}
// The supervisor publishes snapshots by rename. Only keep the revision, never the bundle.
let lastSnapshot;
function snapshotRevision() {
  const file = statSync(snapshot, { bigint: true, throwIfNoEntry: false });
  if (!file) {
    lastSnapshot = undefined;
    return;
  }
  if (
    lastSnapshot?.path !== snapshot ||
    lastSnapshot.ino !== file.ino ||
    lastSnapshot.changed !== file.ctimeNs ||
    lastSnapshot.size !== file.size
  ) {
    lastSnapshot = {
      path: snapshot,
      ino: file.ino,
      changed: file.ctimeNs,
      size: file.size,
      revision: readRecord(snapshot)?.revision,
    };
  }
  return lastSnapshot.revision;
}
async function startService() {
  if (closing) return;
  startupPhase('connecting');
  assertBackendStopped();
  rmSync(join(data, 'runtime.json'), { force: true });
  rmSync(join(data, 'development.json'), { force: true });
  const log = join(directory, 'service.log');
  const { openSync, closeSync } = await import('node:fs');
  const fd = openSync(log, 'a', 0o600);
  const args = ['--native-desktop', '--data-dir', data, 'serve', '--port', '0'];
  // --cdp overrides the configured target. An explicit --target is already saved by initializeData.
  if (host?.endpoint && !host.pinnedTarget) args.push('--cdp', host.endpoint);
  service = spawn(binary, args, {
    ...options,
    stdio: ['ignore', fd, fd],
  });
  closeSync(fd);
  let spawnError;
  service.on('error', (error) => {
    spawnError = error;
  });
  let paused = false;
  await until(
    async () => {
      if (closing) throw new Error('开发模式退出中');
      if (spawnError || service.exitCode !== null)
        throw new Error(`开发后台启动失败，请查看 ${log}`);
      let state;
      try {
        runtime = JSON.parse(readFileSync(join(data, 'runtime.json')));
        state = await api('state');
      } catch {
        return false;
      }
      if (state.connection.status !== 'connected') {
        try {
          paused = (await api('performance'))?.preferences?.integrationEnabled === false;
        } catch {
          /* Older sources still use the connected-state handshake. */
        }
        if (!paused && state.connection.status === 'disconnected') {
          if (!host.pinnedTarget) {
            const previousTarget = host.target.id;
            try {
              await inspectLiveHost(host);
            } catch {}
            if (host.target.id !== previousTarget) syncHostTarget();
          }
          await api('connect', { endpoint: host.endpoint, targetId: host.target.id }).catch(
            () => {},
          );
        }
        return paused;
      }
      if (
        state.connection.endpoint !== host.endpoint ||
        state.connection.targetId !== host.target.id
      ) {
        const replacement = await connectedHostReplacement(host, state.connection);
        if (closing) throw new Error('开发模式退出中');
        if (!replacement) throw new Error('开发后台连接了不同的宿主目标，停止此次交接。');
        syncHostTarget(replacement);
      }
      return true;
    },
    `真实 Codex 连接超时，请查看 ${log}`,
    45000,
  );
  if (paused) return;
  startupPhase('workspace');
  await until(async () => {
    if (closing) throw new Error('开发模式退出中');
    const report = await api('development');
    return (
      (report?.development === true || report?.native === true) &&
      report?.roots === 1 &&
      !!report.revision &&
      report.revision === snapshotRevision()
    );
  }, '真实 Codex 胶囊未完成安装');
}
async function rebuildNative() {
  if (closing) return;
  watchLog('checking native rebuild inputs');
  await prepareSourceWeb(root, options);
  if (closing) return;
  const before = nativeSourceFingerprint(root);
  if (before === nativeFingerprint && existsSync(binary)) return;
  let prepared;
  try {
    prepared = await prepareNativeBinary(
      root,
      () => {
        console.log('正在编译 Rust；现有开发窗口保持运行…');
        return execute('cargo', ['build', '--locked']);
      },
      env,
    );
  } catch (error) {
    if (error.code !== 'PALBOO_BUILD_INPUT_CHANGED') throw error;
    pendingNative = true;
    return;
  }
  if (closing) return;
  const sourceBinary = prepared.binary;
  const previous = binary + '.previous';
  if (existsSync(binary)) copyFileSync(binary, previous);
  copyFileSync(sourceBinary, binary + '.next');
  if (!service) {
    canRestore = true;
    const previousTarget = host.target.id;
    await pauseInstallation(host, journal);
    if (host.target.id !== previousTarget) syncHostTarget();
  }
  await stopChild(service, { timeout: 25000 });
  runtime = undefined;
  renameSync(binary + '.next', binary);
  try {
    await startService();
    nativeFingerprint = before;
    console.log('Rust 更新完成，开发胶囊已重新连接。');
  } catch (error) {
    await stopChild(service, { timeout: 25000 });
    if (!closing && existsSync(previous)) {
      copyFileSync(previous, binary);
      await startService();
      console.error('新版启动失败，已恢复上一版开发程序。');
    }
    throw error;
  }
}
async function flush() {
  if (switcher?.state().busy || rebuilding || closing) return;
  rebuilding = true;
  try {
    while (!closing && (pendingPanel || pendingNative)) {
      const panel = pendingPanel,
        native = pendingNative;
      pendingPanel = pendingNative = false;
      try {
        if (panel) {
          await buildDevPanel(root, snapshot);
          if (closing) return;
          console.log('胶囊资源已更新（CSS 保留实例，逻辑重新加载）。');
        }
        if (native) await rebuildNative();
        buildError = '';
      } catch (error) {
        buildError = error.message;
        if (!closing) console.error(`更新失败，保留上次可用版本：${error.message}`);
      }
    }
  } finally {
    rebuilding = false;
  }
}
function changed(path) {
  if (path.endsWith('.md') || path.endsWith('.log')) return;
  const panel = isDevPanelInput(path);
  const native =
    isWebInput(path) ||
    path.startsWith('src/') ||
    path === 'ui/codex/model.js' ||
    path.startsWith('ui/model-control/') ||
    [
      'ui/shared/tokens.css',
      'ui/shared/icons/index.js',
      'ui/tokens.css',
      'ui/panel/icons/index.js',
    ].includes(path) ||
    path.startsWith('.cargo/') ||
    ['build.rs', 'Cargo.toml', 'Cargo.lock'].includes(path);
  if (/^(scripts\/|package(-lock)?\.json)/.test(path))
    console.log('开发工具或依赖已变更，请 Ctrl+C 后重新运行 npm run dev。');
  if (!panel && !native) return;
  pendingPanel ||= panel;
  pendingNative ||= native;
  watchLog('queued %s', path);
  clearTimeout(timer);
  timer = setTimeout(flush, 200);
}
function startWatchers() {
  for (const directory of ['ui', 'src', '.cargo', 'scripts']) {
    watchers.push(
      watch(join(root, directory), { recursive: true }, (_, name) => {
        if (name) changed(directory + '/' + name);
      }),
    );
  }
  watchers.push(
    watch(root, (_, name) => {
      if (name && !String(name).includes('/')) changed(String(name));
    }),
  );
}
function stopWatchers() {
  clearTimeout(timer);
  for (const watcher of watchers.splice(0)) watcher.close();
  pendingNative = pendingPanel = false;
}
async function startSettings() {
  vite = await createServer({
    configFile: join(root, 'ui/settings/vite.config.ts'),
    cacheDir: join(directory, 'vite'),
    resolve: { dedupe: ['react', 'react-dom'] },
    plugins: [
      {
        name: 'buddy-dev-source',
        transformIndexHtml: () => [
          {
            tag: 'script',
            injectTo: 'head-prepend',
            children: `(() => {
            const epoch = ${JSON.stringify(sourceEpoch)};
            const original = window.fetch.bind(window);
            window.fetch = (input, init) => {
              const request = new Request(input, init), url = new URL(request.url);
              if (url.origin === location.origin && url.pathname.startsWith('/api/') && url.pathname !== '/api/dev/sources') {
                const headers = new Headers(request.headers); headers.set('X-Palboo-Source', epoch);
                return original(new Request(request, { headers }));
              }
              return original(request);
            };
          })();`,
          },
          { tag: 'script', attrs: { type: 'module', src: '/__buddy_dev.js' }, injectTo: 'body' },
        ],
      },
    ],
    server: { middlewareMode: true, hmr: { server: httpServer } },
  });
}
// The settings listener and its token remain stable while Vite and the backend change.
async function proxySettings(req, res) {
  const port = req.socket.localPort;
  if (
    ![`127.0.0.1:${port}`, `localhost:${port}`].includes(req.headers.host) ||
    (req.headers.origin &&
      ![`http://127.0.0.1:${port}`, `http://localhost:${port}`].includes(req.headers.origin))
  ) {
    res.writeHead(403).end();
    return;
  }
  const { request } = await import('node:http');
  const upstream = request(
    gateway.origin + req.url,
    {
      method: req.method,
      headers: { ...req.headers, host: new URL(gateway.origin).host, origin: gateway.origin },
    },
    (reply) => {
      res.writeHead(reply.statusCode, reply.headers);
      reply.pipe(res);
    },
  );
  upstream.on('error', () => {
    if (!res.headersSent) res.writeHead(502);
    res.end();
  });
  res.on('close', () => upstream.destroy());
  req.pipe(upstream);
}
function saveSession() {
  const record = JSON.stringify({
    url: settingsUrl,
    token,
    endpoint: host.endpoint,
    runtime: data,
    source: root,
    controller: controllerRoot,
    sourceEpoch,
    exitWithHost: !!args['exit-with-host'],
    launchConnection:
      args.cdp && args.target ? { endpoint: host.endpoint, targetId: args.target } : undefined,
    hostProcess,
    supervisorPid: process.pid,
    nativeDesktop: true,
  });
  for (const destination of new Set([directory, controllerDirectory])) {
    const path = join(destination, 'session.json');
    const temporary = path + '.' + randomUUID() + '.tmp';
    try {
      writeFileSync(temporary, record, { flag: 'wx', mode: 0o600 });
      renameSync(temporary, path);
    } finally {
      rmSync(temporary, { force: true });
    }
  }
}
async function connectionReport() {
  let connected = false,
    report;
  if (runtime && !switcher.state().busy) {
    try {
      connected = (await api('state')).connection.status === 'connected';
      if (connected) report = await api('development');
    } catch {}
  }
  return { connected, report };
}
async function sourceStatus() {
  const epoch = sourceEpoch;
  const [choices, { connected, report }] = await Promise.all([
    inspectWorktrees(controllerRoot),
    connectionReport(),
  ]);
  const revision = snapshotRevision();
  return {
    ...switcher.state(),
    buildError,
    sources: choices,
    controller: controllerRoot,
    active: root,
    connected: epoch === sourceEpoch && connected,
    loaded:
      epoch === sourceEpoch &&
      !switcher.state().busy &&
      !!revision &&
      report?.revision === revision &&
      report?.roots === 1,
    resource: revision?.slice(0, 12) || '',
  };
}
function createSourceSwitcher() {
  return sourceSwitcher({
    initial: root,
    async prepare(path) {
      const selected = selectSource(controllerRoot, path);
      const release =
        selected.path === controllerRoot
          ? () => {}
          : claimLease(join(selected.path, 'target/dev/owner.json'), {
              root: selected.path,
              controller: controllerRoot,
            });
      const next = context(selected.path);
      const previous = {
        ...context(root),
        fingerprint: nativeFingerprint,
        release: releaseSource,
        sourceEpoch,
      };
      try {
        const prior = readRecord(join(next.data, 'runtime.json'));
        if (prior) {
          let alive = true;
          try {
            process.kill(prior.pid, 0);
          } catch (e) {
            if (e.code === 'ESRCH') alive = false;
          }
          if (alive) throw new Error('目标 worktree 的后台仍在运行，请先从原会话正常退出。');
        }
        await buildDevPanel(next.root, next.snapshot);
        await prepareSourceWeb(next.root, next.options);
        webBuildStop.signal.throwIfAborted();
        const prepared = await prepareNativeBinary(
          next.root,
          () => command('cargo', ['build', '--locked'], next.options, children),
          next.env,
        );
        const before = prepared.source;
        if (closing) throw new Error('开发会话正在退出');
        if (before !== nativeSourceFingerprint(next.root))
          throw new Error('编译期间目标源码已变化，请重新切换。');
        await buildDevPanel(next.root, next.snapshot);
        copyFileSync(join(next.root, 'target/debug', sourceBinaryName(next.root)), next.binary);
        initializeData(source, next.data, host);
        return {
          next,
          previous,
          fingerprint: before,
          release,
          dispose: (accepted) => {
            if (!accepted) release();
          },
        };
      } catch (error) {
        release();
        throw error;
      }
    },
    async activate({ next, fingerprint: compiled }) {
      stopWatchers();
      await stopChild(service, { timeout: 25000 });
      runtime = undefined;
      await vite?.close();
      vite = undefined;
      useContext(next);
      nativeFingerprint = compiled;
      await startService();
      await startSettings();
    },
    async rollback({ previous }) {
      stopWatchers();
      await stopChild(service, { timeout: 25000 });
      runtime = undefined;
      await vite?.close();
      vite = undefined;
      useContext(previous);
      nativeFingerprint = previous.fingerprint;
      sourceEpoch = previous.sourceEpoch;
      if (closing) return;
      writeFileSync(preference, JSON.stringify({ path: previous.root }), { mode: 0o600 });
      await startService();
      await startSettings();
      saveSession();
      startWatchers();
    },
    async commit({ next, previous, release }) {
      if (closing) throw new Error('开发会话正在退出');
      sourceEpoch = randomUUID();
      saveSession();
      startWatchers();
      writeFileSync(preference, JSON.stringify({ path: next.root }), { mode: 0o600 });
      if (previous.directory !== controllerDirectory)
        rmSync(join(previous.directory, 'session.json'), { force: true });
      previous.release();
      releaseSource = release;
      buildError = '';
      pendingPanel = pendingNative = true;
      console.log(`开发来源已切换：${next.root}；Codex 保持运行。`);
    },
  });
}
function cleanup({ hostExited = false } = {}) {
  closing = true;
  return (cleanupTask ??= cleanupDevelopment(hostExited));
}
async function cleanupDevelopment(hostExited) {
  closing = true;
  webBuildStop.abort();
  stopHostWatch?.();
  clearTimeout(timer);
  for (const watcher of watchers) watcher.close();
  await Promise.allSettled([...children].map(stopChild));
  await switchTask?.catch(() => {});
  // 宿主退出先冻结构建/来源交接，再让 Palboo 后台正常退出。
  const ending = service;
  if (hostExited && ending && ending.exitCode === null && ending.signalCode === null) {
    await api('shutdown', {}).catch(() => {});
    await until(
      () => ending.exitCode !== null || ending.signalCode !== null,
      '关联后台仍在退出，将继续清理开发会话。',
      25000,
    ).catch((error) => console.error(error.message));
  }
  await stopChild(service, { timeout: 25000 });
  runtime = undefined;
  await vite?.close();
  if (httpServer) {
    httpServer.closeAllConnections();
    await new Promise((resolve) => httpServer.close(resolve));
  }
  await gateway?.close();
  if (canRestore && !hostExited) {
    try {
      await restoreInstallation(journal);
    } catch (error) {
      console.error(error.message);
    }
  }
  for (const path of new Set([directory, controllerDirectory].filter(Boolean))) {
    const session = join(path, 'session.json');
    try {
      if (readRecord(session)?.token === token) rmSync(session, { force: true });
    } catch (error) {
      console.error(`无法清理开发会话记录：${error.message}`);
    }
  }
  // A source folder becoming inaccessible must not strand other owned leases.
  for (const release of [releaseSource, releaseTarget, releaseController]) {
    try {
      release?.();
    } catch (error) {
      console.error(`无法清理开发归属记录，已保留供下次核验：${error.message}`);
    }
  }
  console.log(`[${new Date().toISOString()}] 开发会话已退出。`);
}
for (const signal of ['SIGINT', 'SIGTERM'])
  process.once(signal, () => cleanup().then(() => process.exit(0)));
try {
  releaseController = claimLease(lock, { root: controllerRoot });
  const remembered = args.source
    ? resolve(args.source)
    : readRecord(preference)?.path || controllerRoot;
  const selected =
    remembered === controllerRoot
      ? { path: controllerRoot }
      : selectSource(controllerRoot, remembered);
  if (selected.path !== controllerRoot)
    releaseSource = claimLease(join(selected.path, 'target/dev/owner.json'), {
      root: selected.path,
      controller: controllerRoot,
    });
  useContext(context(selected.path));
  assertBackendStopped();
  host = await findDevelopmentHost(
    source,
    args,
    async () => {
      // Build before any host restart; use current source, not an older installed CLI.
      console.log('正在准备宿主启动器；将按「启动行为」设置处理没有调试连接的应用…');
      await prepareSourceWeb(root, options);
      await prepareNativeBinary(root, () => execute('cargo', ['build', '--locked']), env);
      if (closing) throw new Error('开发模式退出中');
      return command(
        join(root, 'target/debug', sourceBinaryName(root)),
        [
          '--native-desktop',
          '--data-dir',
          hostSettingsDirectory(source, data),
          'launch',
          '--host-only',
          '--restart-running',
          '--no-open',
        ],
        options,
        children,
        true,
      );
    },
    hostSettingsDirectory(source, data),
  );
  const { build: bundleSourceWidget } = await import('esbuild');
  injectedSettings = (
    await bundleSourceWidget({
      absWorkingDir: controllerRoot,
      entryPoints: ['ui/settings/dev-sources.js'],
      bundle: true,
      format: 'iife',
      write: false,
      target: 'safari17',
    })
  ).outputFiles[0].text;
  releaseTarget = claimTarget(host, controllerRoot);
  if (args['exit-with-host']) {
    hostProcess = await findHostProcess(host.endpoint);
    console.log(
      `[${new Date().toISOString()}] Dev 跟随 Codex 主进程 ${hostProcess.pid}；网页断连不触发退出。`,
    );
  }
  await restoreInstallation(journal, host);
  initializeData(source, data, host);
  switcher = createSourceSwitcher();
  gateway = await startGateway(token, () => runtime, {
    status: sourceStatus,
    epoch: () => sourceEpoch,
    busy: () => switcher.state().busy,
    switch: async (path) => {
      if (closing || rebuilding) throw new Error('开发后台正在编译或退出，请稍后再切换。');
      try {
        if (switcher.state().busy) throw new Error('正在切换来源，请等待完成。');
        switchTask = switcher.switch(path);
        await switchTask;
      } finally {
        void flush();
      }
    },
  });
  process.env.PALBOO_DEV_API = gateway.origin;
  httpServer = createHttpServer((request, response) => {
    if (request.url === '/__buddy_dev.js') {
      response.writeHead(200, { 'Content-Type': 'text/javascript', 'Cache-Control': 'no-store' });
      response.end(injectedSettings);
    } else if (request.url?.startsWith('/api/')) {
      proxySettings(request, response);
    } else if (vite) vite.middlewares(request, response);
    else {
      response.writeHead(503).end('开发设置页正在切换，请稍后刷新。');
    }
  });
  await startSettings();
  await new Promise((resolve, reject) => {
    httpServer.once('error', reject);
    httpServer.listen(0, '127.0.0.1', resolve);
  });
  const url = (settingsUrl = `http://127.0.0.1:${httpServer.address().port}`);
  env.PALBOO_DEV_SETTINGS = `${settingsUrl}/#token=${encodeURIComponent(token)}`;
  Object.assign(env, compatibleEnvironment(env));
  await buildDevPanel(root, snapshot);
  await rebuildNative();
  if (closing) throw new Error('开发模式退出中');
  saveSession();
  if (args.source) writeFileSync(preference, JSON.stringify({ path: root }), { mode: 0o600 });
  console.log(
    `Palboo · 开发版\n设置页开发服务：${url}\n真实 Codex · 默认内嵌；保存自动更新，Ctrl+C 退出并恢复安装版。\n开发配置：${data}`,
  );
  if (!args['no-open']) {
    await api('settings/open', {}).catch((error) =>
      console.error(`无法在 ChatGPT 内打开开发设置页：${error.message}`),
    );
  }
  startWatchers();
  if (hostProcess)
    stopHostWatch = watchHostProcess(hostProcess, async () => {
      console.log(`[${new Date().toISOString()}] Codex 主进程已退出，正在清理开发会话。`);
      await cleanup({ hostExited: true });
      process.exit(0);
    });
} catch (error) {
  console.error(error.message);
  try {
    mkdirSync(controllerDirectory, { recursive: true, mode: 0o700 });
    writeFileSync(
      join(controllerDirectory, 'launcher-error.json'),
      JSON.stringify({ message: error.message, pid: process.pid }),
      { mode: 0o600 },
    );
  } catch (failure) {
    console.error(`无法保存启动错误：${failure.message}`);
  }
  await cleanup();
  process.exitCode = 1;
}
