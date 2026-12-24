/*
 * [INPUT]: 临时源码路径、进程锁与实际开发启动入口。
 * [OUTPUT]: 开发入口唤起/重连/失效窗口回查、重开确认计时、早期错误透传、其他会话保护与启动参数回归、宿主退出冻结/等待/幂等及跨来源数据目录。
 * [POS]: 独立 Node 验收，不连接宿主或启动实际开发后台。
 * [PROTOCOL]: 变更时更新此头部，然后检查 AGENTS.md。
 */
import { test } from 'node:test';
import { existsSync, copyFileSync, cpSync, symlinkSync } from 'node:fs';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync, rmSync, readFileSync, realpathSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { spawnSync, spawn, execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { setTimeout as delay } from 'node:timers/promises';
import { createServer } from 'node:http';
import { once } from 'node:events';
import { runInNewContext } from 'node:vm';
import {
  hasDevelopmentOwner,
  startBackgroundDevelopment,
  stopBackgroundDevelopment,
  revealDevelopment,
  developmentSettingsUrl,
  openDevelopmentSettings,
  openDevelopment,
  stableNodePath,
} from '../scripts/dev-launcher.mjs';
import { readHostProcess, watchHostProcess } from '../scripts/dev-host.mjs';
import { until, stopChild } from '../scripts/dev-runtime.mjs';

test('install:dev upgrades an incapable app before registration and reuses a capable app', async () => {
  const source = readFileSync(new URL('../scripts/dev-launcher.mjs', import.meta.url), 'utf8');
  // Exercise the no-argument CLI path. All filesystem, Dock and subprocess calls stay in this fixture.
  const entry = ['command', 'install', 'main']
    .map((name) => {
      const declaration = source.match(new RegExp(`^(?:async )?function ${name}\\([^]*?^}`, 'm'));
      assert.ok(declaration, name);
      return declaration[0];
    })
    .join('\n');
  const app = '/Applications/Palboo.app';
  const cli = join(app, 'Contents/MacOS/palboo');
  const root = '/fixture/source';
  const node = '/fixture/node';
  async function run(available, help, marker, installOk, menu = marker, prompt = marker) {
    const actions = [];
    const start = runInNewContext(entry + '\nmain', {
      root,
      join,
      process: { platform: 'darwin', argv: [node, 'dev-launcher.mjs'], execPath: node },
      existsSync: (file) => file === cli && available,
      hasDevelopmentOwner: () => false,
      stableNodePath: () => node,
      repairDevelopmentDock: () => ({ changed: false }),
      console: { log() {} },
      spawnSync(program, args) {
        if (program === cli && args.slice(-2).join(' ') === 'app-mode --help')
          return { status: help ? 0 : 1 };
        if (program === '/usr/libexec/PlistBuddy') {
          if (args[1] === 'Print :PalbooRestartPromptVersion') {
            return {
              status: prompt === null ? 1 : 0,
              stdout: prompt === null ? '' : prompt + '\n',
            };
          }
          if (args[1] === 'Print :PalbooWorkbenchMenuVersion') {
            return { status: menu === null ? 1 : 0, stdout: menu === null ? '' : menu + '\n' };
          }
          assert.deepEqual(
            [...args],
            ['-c', 'Print :PalbooWindowHostVersion', join(app, 'Contents/Info.plist')],
          );
          return { status: marker === null ? 1 : 0, stdout: marker === null ? '' : marker + '\n' };
        }
        if (program === node && args[0] === join(root, 'scripts/install.mjs')) {
          actions.push('install');
          return { status: installOk ? 0 : 1, stdout: '', stderr: 'fixture install failed' };
        }
        if (program === cli && args.join(' ') === 'app-mode status')
          return { status: 0, stdout: '{}' };
        assert.equal(program, cli);
        assert.deepEqual([...args], ['app-mode', 'register', '--source', root, '--node', node]);
        actions.push('register');
        return { status: 0, stdout: '' };
      },
    });
    if (installOk) await start();
    else await assert.rejects(start(), /fixture install failed/);
    return actions;
  }
  assert.deepEqual(await run(true, true, '1', true, '1', null), ['install', 'register']);
  assert.deepEqual(await run(true, true, '1', true, null), ['install', 'register']);
  for (const [available, help] of [
    [false, false],
    [true, false],
    [true, true],
  ]) {
    for (const marker of [null, '0', '1', '2']) {
      const reuse = available && help && marker === '1';
      assert.deepEqual(
        await run(available, help, marker, true),
        reuse ? ['register'] : ['install', 'register'],
        JSON.stringify({ available, help, marker }),
      );
    }
  }
  assert.deepEqual(await run(true, true, null, false), ['install']);
});

test('host-exit cleanup freezes handoff, awaits the backend and leaves installation disconnected', async () => {
  const source = readFileSync(new URL('../scripts/dev.mjs', import.meta.url), 'utf8');
  const start = source.indexOf('function cleanup(');
  const body = source.slice(start, source.indexOf('for (const signal of', start));
  async function check(hostExited, alive, canRestore, sourceFailure, owner) {
    const events = [];
    let finishSwitch;
    const service = { pid: 2, exitCode: alive ? null : 0, signalCode: null };
    const context = {
      closing: false,
      cleanupTask: undefined,
      webBuildStop: new AbortController(),
      timer: undefined,
      children: new Set([{ pid: 1 }]),
      watchers: [{ close: () => events.push('watchers') }],
      stopHostWatch: () => events.push('monitor'),
      clearTimeout: () => {},
      switchTask: new Promise((resolve) => {
        finishSwitch = resolve;
      }),
      service,
      stopChild: async (child, options) => {
        events.push(child === service ? `backend:${options.timeout}` : 'build');
        child.exitCode = 0;
      },
      api: async () => events.push('shutdown'),
      until: async (check) => {
        events.push('await-backend');
        service.exitCode = 0;
        assert.equal(check(), true);
      },
      runtime: {},
      vite: undefined,
      httpServer: undefined,
      gateway: undefined,
      canRestore,
      restoreInstallation: async () => events.push('restore'),
      journal: '/synthetic/journal',
      directory: '/synthetic/source',
      controllerDirectory: '/synthetic/controller',
      join,
      readRecord: (path) => ({
        token: path.includes('/controller/') ? 'synthetic' : owner,
      }),
      rmSync: (path) => events.push('remove:' + path),
      token: 'synthetic',
      releaseSource: () => {
        events.push('source');
        if (sourceFailure) throw new Error('EPERM');
      },
      releaseTarget: () => events.push('target'),
      releaseController: () => events.push('controller'),
      console: { log: () => {}, error: () => {} },
    };
    const cleanup = runInNewContext(`${body}\ncleanup`, context);
    const pending = cleanup({ hostExited });
    assert.equal(context.closing, true);
    assert.equal(
      context.webBuildStop.signal.aborted,
      true,
      'cancel web waits before awaiting handoff',
    );
    assert.equal(cleanup({ hostExited: !hostExited }), pending);
    await Promise.resolve();
    assert.equal(events.includes('shutdown'), false);
    finishSwitch();
    await pending;
    assert.equal(events.includes('restore'), canRestore && !hostExited);
    assert.equal(events.includes('remove:/synthetic/source/session.json'), owner === 'synthetic');
    assert.equal(events.includes('remove:/synthetic/controller/session.json'), true);
    assert.equal(events.includes('shutdown'), hostExited && alive);
    assert.equal(events.includes('await-backend'), hostExited && alive);
    if (hostExited && alive)
      assert.ok(events.indexOf('shutdown') < events.indexOf('backend:25000'));
    assert.equal(events.filter((event) => event === 'source').length, 1);
    assert.ok(events.includes('target') && events.includes('controller'));
  }
  for (const hostExited of [false, true])
    for (const alive of [false, true])
      for (const canRestore of [false, true])
        for (const sourceFailure of [false, true])
          for (const owner of ['synthetic', 'replacement'])
            await check(hostExited, alive, canRestore, sourceFailure, owner);
});

test('source handoff keeps each data directory without passing on legacy ownership', () => {
  const source = readFileSync(new URL('../scripts/dev.mjs', import.meta.url), 'utf8');
  const start = source.indexOf('function context(path)');
  const body = source.slice(start, source.indexOf('function useContext', start));
  const context = runInNewContext(`${body}\ncontext`, {
    join,
    mkdirSync: () => {},
    compatibleEnvironment: (value) => value,
    process: {
      env: {
        PALBOO_DEV_CODEX_HOST_OWNER: '/original',
        CODEX_BUDDY_DEV_CODEX_HOST_OWNER: '/original',
      },
    },
    sourceBinaryName: () => 'palboo',
    settingsUrl: undefined,
  });
  for (const root of ['/worktree/first', '/worktree/second']) {
    const result = context(root);
    assert.equal(result.env.PALBOO_DEV_CODEX_HOST_OWNER, undefined);
    assert.equal(result.env.PALBOO_HOME, join(root, 'target/dev/real'));
  }
});

test('App sessions clean up after host exit and concurrent reopen starts one replacement', async (t) => {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'buddy-app-lifetime-')));
  mkdirSync(join(root, 'scripts'));
  mkdirSync(join(root, 'target/dev/real'), { recursive: true });
  const hostModule = new URL('../scripts/dev-host.mjs', import.meta.url).href;
  writeFileSync(
    join(root, 'scripts/dev.mjs'),
    `
    import fs from 'node:fs';
    import {createServer} from 'node:http';
    import {watchHostProcess} from ${JSON.stringify(hostModule)};
    const identity = JSON.parse(fs.readFileSync('host.json'));
    const server=createServer((req,res)=>{
      if(req.url==='/api/state' && fs.existsSync('drop-session')){
        fs.rmSync('drop-session');res.end(JSON.stringify({connection:{status:'disconnected'}}));
        queueMicrotask(cleanup);return;
      }
      if(req.url==='/api/connect') fs.rmSync('disconnected',{force:true});
      res.end(JSON.stringify(req.url==='/api/state'
        ? {connection:{status:fs.existsSync('disconnected')?'disconnected':'connected'}} : {ok:true}));
    });
    fs.appendFileSync('starts.log',process.pid+'\\n');
    fs.writeFileSync('target/dev/owner.json',JSON.stringify({pid:process.pid}));
    server.listen(0,'127.0.0.1',()=>{
      fs.writeFileSync('target/dev/real/runtime.json',JSON.stringify({nativeDesktop:true,pid:process.pid,port:server.address().port,token:'fixture'}));
      fs.writeFileSync('target/dev/session.json',JSON.stringify({nativeDesktop:true,supervisorPid:process.pid,runtime:process.cwd()+'/target/dev/real',exitWithHost:true,hostProcess:identity}));
    });
    let stopping=false,stopWatch;
    function cleanup(){
      if(stopping)return;stopping=true;stopWatch?.();
      server.closeAllConnections();server.close(()=>{
        for(const path of ['owner.json','session.json','real/runtime.json'])fs.rmSync('target/dev/'+path,{force:true});
        process.exit(0);
      });
    }
    if(!fs.existsSync('hold-cleanup'))stopWatch=watchHostProcess(identity,cleanup,{interval:20});
    process.on('SIGTERM',cleanup);
  `,
  );
  let host;
  t.after(async () => {
    await stopBackgroundDevelopment(root);
    await stopChild(host);
    rmSync(root, { recursive: true, force: true });
  });
  async function launchHost() {
    host = spawn(process.execPath, ['-e', 'setInterval(()=>{},1000)'], { stdio: 'ignore' });
    await once(host, 'spawn');
    const identity = await readHostProcess(host.pid);
    writeFileSync(join(root, 'host.json'), JSON.stringify(identity));
  }
  await launchHost();
  // A stale session from a crashed supervisor must not reject the replacement's first click.
  writeFileSync(
    join(root, 'target/dev/session.json'),
    JSON.stringify({
      supervisorPid: 2147483647,
      exitWithHost: true,
      hostProcess: { pid: 2147483647, startedAt: 'old', executable: 'old' },
    }),
  );
  for (const name of ['owner.json', 'launcher-owner.json'])
    writeFileSync(join(root, 'target/dev', name), JSON.stringify({ pid: 2147483647 }));
  await Promise.all([openDevelopment(root), openDevelopment(root)]);
  const first = JSON.parse(readFileSync(join(root, 'target/dev/owner.json'))).pid;
  assert.equal(readFileSync(join(root, 'starts.log'), 'utf8').trim().split('\n').length, 1);
  writeFileSync(join(root, 'disconnected'), '');
  writeFileSync(
    join(root, 'target/dev/real/config.json'),
    JSON.stringify({ cdpEndpoint: 'http://127.0.0.1:9231', targetId: 'original' }),
  );
  await openDevelopment(root);
  assert.equal(JSON.parse(readFileSync(join(root, 'target/dev/owner.json'))).pid, first);
  writeFileSync(join(root, 'drop-session'), '');
  await openDevelopment(root);
  assert.notEqual(JSON.parse(readFileSync(join(root, 'target/dev/owner.json'))).pid, first);
  await stopChild(host);
  await until(
    () => !existsSync(join(root, 'target/dev/owner.json')),
    'App session exits with host',
  );
  assert.equal(existsSync(join(root, 'target/dev/real/runtime.json')), false);

  // Leave one previous supervisor alive to exercise clicking during delayed cleanup.
  writeFileSync(join(root, 'hold-cleanup'), '');
  await launchHost();
  await openDevelopment(root);
  const second = JSON.parse(readFileSync(join(root, 'target/dev/owner.json'))).pid;
  assert.notEqual(second, first);
  await stopChild(host);
  await launchHost();
  await Promise.all([openDevelopment(root), openDevelopment(root)]);
  const third = JSON.parse(readFileSync(join(root, 'target/dev/owner.json'))).pid;
  assert.notEqual(third, second);
  assert.equal(readFileSync(join(root, 'starts.log'), 'utf8').trim().split('\n').length, 4);
  assert.match(
    readFileSync(join(root, 'target/dev/launcher.log'), 'utf8'),
    /原 Codex 主进程已退出/,
  );
});

test('host monitoring requires two consecutive identity losses and honours cancellation during inspection', async (t) => {
  const identity = await readHostProcess(process.pid);
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const samples = {
    same: identity,
    gone: null,
    pid: { ...identity, pid: identity.pid + 1 },
    start: { ...identity, startedAt: 'replacement' },
    path: { ...identity, executable: 'replacement' },
    error: new Error('inspection unavailable'),
  };
  async function check(sequence, cancelLast) {
    let exits = 0,
      errors = 0,
      reads = 0,
      pending;
    const stop = watchHostProcess(identity, () => exits++, {
      interval: 1,
      read(pid) {
        assert.equal(pid, identity.pid);
        reads++;
        pending = Promise.withResolvers();
        return pending.promise;
      },
      onError: () => errors++,
    });
    // The first pair of uninterrupted negative observations ends the session.
    const losses = sequence.map((key) => key !== 'same' && key !== 'error');
    let ended = false,
      expectedErrors = 0;
    try {
      for (const [i, key] of sequence.entries()) {
        t.mock.timers.tick(1);
        assert.equal(reads, i + 1);
        const cancelled = cancelLast && i === sequence.length - 1;
        if (cancelled) stop();
        if (key === 'error') pending.reject(samples.error);
        else pending.resolve(samples[key]);
        await pending.promise.catch(() => {});
        if (!cancelled && key === 'error' && sequence[i - 1] !== 'error') expectedErrors++;
        ended = !cancelled && losses[i] && !!losses[i - 1];
        assert.equal(exits, Number(ended), JSON.stringify({ sequence, i, cancelLast }));
        assert.equal(errors, expectedErrors);
        if (ended || cancelled) {
          t.mock.timers.tick(2);
          assert.equal(reads, i + 1, 'shutdown and cancellation stop the watcher');
          break;
        }
      }
    } finally {
      stop();
    }
  }
  for (const a of Object.keys(samples))
    for (const b of Object.keys(samples))
      for (const c of Object.keys(samples))
        for (const cancel of [false, true]) await check([a, b, c], cancel);
  await check(['gone', 'error', 'same', 'start', 'start'], false);
});

test('development launcher respects a live owner and leaves stale records for dev cleanup', () => {
  const root = mkdtempSync(join(tmpdir(), 'buddy-launcher-'));
  try {
    mkdirSync(join(root, 'target/dev'), { recursive: true });
    const lock = join(root, 'target/dev/owner.json');
    assert.equal(hasDevelopmentOwner(root), false);
    writeFileSync(lock, JSON.stringify({ pid: process.pid }));
    assert.equal(hasDevelopmentOwner(root), true);
    writeFileSync(lock, JSON.stringify({ pid: 2147483647 }));
    assert.equal(hasDevelopmentOwner(root), false);
    assert.ok(readFileSync(lock));
    writeFileSync(lock, JSON.stringify({ pid: -1 }));
    assert.throws(() => hasDevelopmentOwner(root), /记录无效/);
    writeFileSync(lock, '{');
    assert.throws(() => hasDevelopmentOwner(root), /无法读取/);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

async function developmentFixture(t, handler) {
  const root = mkdtempSync(join(tmpdir(), 'buddy-reveal-'));
  const data = join(root, 'target/dev/real');
  mkdirSync(data, { recursive: true });
  const requests = [];
  const server = createServer(async (req, res) => {
    assert.equal(req.headers.authorization, 'Bearer fixture-token');
    let body = '';
    for await (const chunk of req) body += chunk;
    requests.push({ path: req.url, body: body ? JSON.parse(body) : undefined });
    handler(req, res);
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(async () => {
    server.closeAllConnections();
    await new Promise((resolve) => server.close(resolve));
    rmSync(root, { recursive: true, force: true });
  });
  writeFileSync(
    join(data, 'runtime.json'),
    JSON.stringify({ nativeDesktop: true, port: server.address().port, token: 'fixture-token' }),
  );
  writeFileSync(
    join(data, 'config.json'),
    JSON.stringify({ cdpEndpoint: 'http://127.0.0.1:9231', targetId: 'original-window' }),
  );
  return { root, requests };
}

test('reopening an old Dev backend leaves the old process and window alone', async (t) => {
  const { root, requests } = await developmentFixture(t, () =>
    assert.fail('old backend was contacted'),
  );
  const path = join(root, 'target/dev/real/runtime.json');
  const runtime = JSON.parse(readFileSync(path, 'utf8'));
  delete runtime.nativeDesktop;
  writeFileSync(path, JSON.stringify(runtime));
  await assert.rejects(revealDevelopment(root), /旧版 Palboo 开发后台/);
  assert.equal(requests.length, 0);
  assert.deepEqual(JSON.parse(readFileSync(path, 'utf8')), runtime);
});

test('reopening follows the saved session once, respects pause, and reveals only a surviving window', async (t) => {
  let connected, reconnectFails, replies;
  const { root, requests } = await developmentFixture(t, (req, res) => {
    if (req.url === '/api/connect') {
      if (reconnectFails) res.statusCode = 400;
      else connected = true;
    }
    if (req.url === '/api/state')
      res.end(JSON.stringify({ connection: { status: connected ? 'connected' : 'disconnected' } }));
    else if (req.url === '/api/development/reveal') {
      const pid = replies.length > 1 ? replies.shift() : replies[0];
      res.end(JSON.stringify({ ok: true, pid }));
    } else res.end('{}');
  });
  const pinned = { endpoint: 'http://127.0.0.1:9231', targetId: 'original-window' };
  const dead = 2147483647;
  for (const initial of ['connected', 'disconnected', 'paused', 'refused']) {
    for (const sequence of [[undefined], [process.pid], [dead, process.pid], [dead]]) {
      connected = initial === 'connected';
      reconnectFails = initial === 'refused';
      replies = [...sequence];
      requests.length = 0;
      writeFileSync(
        join(root, 'target/dev/real/config.json'),
        JSON.stringify({
          cdpEndpoint: pinned.endpoint,
          targetId: pinned.targetId,
          performance: { integrationEnabled: initial !== 'paused' },
        }),
      );
      const failed = initial === 'refused' || (initial !== 'paused' && sequence.at(-1) === dead);
      const timeout =
        initial === 'refused' ? 100 : failed ? 150 : sequence[0] === dead ? 2000 : 500;
      const run = () => revealDevelopment(root, { timeout, interval: 5 });
      if (failed)
        await assert.rejects(
          run(),
          initial === 'refused' ? /尚未就绪/ : /开发工作台尚未就绪.*开发浮窗进程已退出/,
        );
      else if (initial === 'paused') assert.deepEqual(await run(), { paused: true });
      else {
        const expected = { ok: true };
        if (sequence.at(-1) !== undefined) expected.pid = sequence.at(-1);
        assert.deepEqual(await run(), expected);
        // Reopening an already revealed workbench repeats state + reveal without reconnecting.
        const first = requests.length;
        assert.deepEqual(await run(), expected);
        assert.deepEqual(
          requests.splice(first).map((r) => r.path),
          ['/api/state', '/api/development/reveal'],
        );
      }
      const connects = requests.filter((r) => r.path === '/api/connect');
      assert.deepEqual(
        connects,
        ['disconnected', 'refused'].includes(initial)
          ? [{ path: '/api/connect', body: pinned }]
          : [],
      );
      if (initial === 'paused')
        assert.deepEqual(
          requests.map((r) => r.path),
          ['/api/state'],
        );
      else if (initial === 'refused')
        assert.ok(requests.every((r) => ['/api/state', '/api/connect'].includes(r.path)));
      else if (!failed)
        assert.deepEqual(
          requests.map((r) => r.path),
          [
            ...(initial === 'disconnected' ? ['/api/state', '/api/connect'] : []),
            ...sequence.flatMap(() => ['/api/state', '/api/development/reveal']),
          ],
        );
      else assert.ok(requests.filter((r) => r.path === '/api/development/reveal').length > 0);
    }
  }
});

test('a failed terminal startup is reported without waiting for the full readiness timeout', async (t) => {
  const { root, requests } = await developmentFixture(t, (_, res) => res.end('{}'));
  writeFileSync(join(root, 'target/dev/launcher-error.json'), JSON.stringify({ failed: true }));
  await assert.rejects(revealDevelopment(root, { checkStartupError: true }), /启动失败/);
  assert.equal(requests.length, 0);
  writeFileSync(
    join(root, 'target/dev/launcher-error.json'),
    JSON.stringify({ message: '没有找到可调试的真实 Codex' }),
  );
  await assert.rejects(
    revealDevelopment(root, { checkStartupError: true }),
    /没有找到可调试的真实 Codex/,
  );
});

test('Dev can recover its workspace after restart confirmation outlasts the readiness budget', async (t) => {
  const { root, requests } = await developmentFixture(t, (req, res) => {
    res.end(
      JSON.stringify(
        req.url === '/api/state' ? { connection: { status: 'connected' } } : { ok: true },
      ),
    );
  });
  t.mock.timers.enable({ apis: ['Date'], now: 10_000 });
  const data = join(root, 'target/dev');
  const progressFile = join(data, 'events.jsonl');
  const supervisorPid = 321;
  const phases = [
    { phase: 'supervisor', atMs: 10_000, pid: supervisorPid },
    { phase: 'confirmation', atMs: 10_010, pid: 456 },
  ];
  const writeProgress = () =>
    writeFileSync(progressFile, phases.map(JSON.stringify).join('\n') + '\n', { mode: 0o600 });
  writeProgress();
  const revealed = revealDevelopment(root, {
    progressFile,
    supervisorPid,
    timeout: 100,
    interval: 5,
  });
  const verified = assert.doesNotReject(revealed);
  // Pass the original deadline with no session available while confirmation is still on screen.
  t.mock.timers.setTime(10_200);
  assert.equal(await Promise.race([revealed, delay(25, 'waiting')]), 'waiting');
  phases.push({ phase: 'closing', atMs: 10_200, pid: 456 });
  writeProgress();
  t.mock.timers.setTime(10_250);
  writeFileSync(join(data, 'session.json'), JSON.stringify({ supervisorPid }));
  assert.deepEqual(await revealed, { ok: true });
  await verified;
  assert.deepEqual(
    requests.map((r) => r.path),
    ['/api/state', '/api/development/reveal'],
  );
});

test('confirmation cannot hide cancellation, a workspace timeout or a stale startup', async (t) => {
  const { root } = await developmentFixture(t, (_, res) => res.end('{}'));
  t.mock.timers.enable({ apis: ['Date'], now: 10_000 });
  const data = join(root, 'target/dev');
  const progressFile = join(data, 'events.jsonl');
  const failure = join(data, 'launcher-error.json');
  const writeProgress = (supervisorPid, closed) => {
    const phases = [
      { phase: 'supervisor', atMs: 10_000, pid: supervisorPid },
      { phase: 'confirmation', atMs: 10_010, pid: 456 },
    ];
    if (closed) phases.push({ phase: 'closing', atMs: 10_200, pid: 456 });
    writeFileSync(progressFile, phases.map(JSON.stringify).join('\n') + '\n', { mode: 0o600 });
  };
  const reveal = () =>
    revealDevelopment(root, {
      progressFile,
      supervisorPid: 321,
      checkStartupError: true,
      timeout: 100,
      interval: 5,
    });

  writeProgress(321, false);
  const cancelled = reveal();
  t.mock.timers.setTime(10_200);
  writeFileSync(failure, JSON.stringify({ pid: 321, message: '已取消重开，ChatGPT 保持运行。' }));
  await assert.rejects(cancelled, /已取消重开/);
  rmSync(failure);

  for (const [pid, closed] of [
    [321, true],
    [999, false],
  ]) {
    t.mock.timers.setTime(10_000);
    writeProgress(pid, closed);
    const pending = reveal();
    t.mock.timers.setTime(10_300);
    await assert.rejects(pending, /开发工作台尚未就绪/);
  }
});

test('early supervisor failures reach the launcher without removing another session', async (t) => {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'buddy-early-failure-')));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  cpSync(new URL('../scripts', import.meta.url), join(root, 'scripts'), { recursive: true });
  symlinkSync(new URL('../node_modules', import.meta.url), join(root, 'node_modules'));
  const data = join(root, 'target/dev');
  mkdirSync(data, { recursive: true });
  const session = JSON.stringify({ token: 'existing-session', runtime: join(data, 'real') });
  writeFileSync(join(data, 'session.json'), session);
  for (const record of ['{', JSON.stringify({ pid: process.pid, root })]) {
    writeFileSync(join(data, 'owner.json'), record);
    const result = spawnSync(process.execPath, [join(root, 'scripts/dev.mjs'), '--no-open'], {
      encoding: 'utf8',
      timeout: 10000,
    });
    assert.equal(result.status, 1, result.stderr);
    const failure = JSON.parse(readFileSync(join(data, 'launcher-error.json')));
    assert.match(failure.message, /占用记录无法读取|已有开发会话/);
    assert.match(result.stderr, /占用记录无法读取|已有开发会话/);
    assert.equal(readFileSync(join(data, 'session.json'), 'utf8'), session);
    assert.equal(readFileSync(join(data, 'owner.json'), 'utf8'), record);
    if (record === '{')
      await assert.rejects(revealDevelopment(root, { checkStartupError: true }), /owner.json/);
  }
});

test('a concurrent losing startup cannot fail the live winning launcher', async (t) => {
  const { root } = await developmentFixture(t, (req, res) =>
    res.end(
      JSON.stringify(
        req.url === '/api/state' ? { connection: { status: 'connected' } } : { ok: true },
      ),
    ),
  );
  writeFileSync(join(root, 'target/dev/owner.json'), JSON.stringify({ pid: process.pid }));
  writeFileSync(
    join(root, 'target/dev/launcher-error.json'),
    JSON.stringify({ pid: 2147483647, message: '已有开发会话占用' }),
  );
  assert.deepEqual(await revealDevelopment(root, { checkStartupError: true }), { ok: true });
});

test(
  'Dev App terminal entry opts into the shared host policy',
  { skip: process.platform !== 'darwin' },
  async (t) => {
    const root = mkdtempSync(join(tmpdir(), 'buddy-app-policy-'));
    t.after(() => rmSync(root, { recursive: true, force: true }));
    for (const directory of ['scripts', 'target/dev', 'node_modules/vite'])
      mkdirSync(join(root, directory), { recursive: true });
    writeFileSync(join(root, 'node_modules/vite/package.json'), '{}');
    for (const name of [
      'dev-launcher.mjs',
      'dev-host.mjs',
      'dev-sources.mjs',
      'dev-dock.mjs',
      'startup-progress.mjs',
    ])
      copyFileSync(new URL('../scripts/' + name, import.meta.url), join(root, 'scripts', name));
    writeFileSync(
      join(root, 'scripts/dev.mjs'),
      'console.log(JSON.stringify(process.argv.slice(2)))',
    );
    const { stdout } = await promisify(execFile)(process.execPath, [
      realpathSync(join(root, 'scripts/dev-launcher.mjs')),
      '--run',
    ]);
    assert.deepEqual(JSON.parse(stdout), ['--no-open', '--restart-running']);
  },
);

test('background launch survives the launcher, logs privately, reuses its owner and stops cleanly', async (t) => {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'buddy-background-')));
  mkdirSync(join(root, 'scripts'));
  mkdirSync(join(root, 'target/dev'), { recursive: true });
  writeFileSync(
    join(root, 'scripts/dev.mjs'),
    `
    import fs from 'node:fs';
    import {claimLease} from ${JSON.stringify(new URL('../scripts/dev-sources.mjs', import.meta.url).href)};
    const lock = 'target/dev/owner.json';
    let release = () => {};
    const at=process.argv.indexOf('--cdp');
    if(at>=0)fs.writeFileSync('target/dev/session.json',JSON.stringify({launchConnection:{endpoint:process.argv[at+1],targetId:process.argv[at+3]}}));
    console.log('background ready');
    console.error('background stderr');
    const timer = setInterval(() => {}, 100);
    process.on('SIGTERM', () => {
      clearInterval(timer);
      fs.writeFileSync('target/dev/stopped', 'normal');
      release();
    });
    release = claimLease(lock);
  `,
  );
  let pid;
  t.after(() => {
    if (pid) {
      try {
        process.kill(pid, 'SIGTERM');
      } catch {}
    }
    rmSync(root, { recursive: true, force: true });
  });
  const module = new URL('../scripts/dev-launcher.mjs', import.meta.url).href;
  const { stdout } = await promisify(execFile)(
    process.execPath,
    [
      '--input-type=module',
      '-e',
      `import {startBackgroundDevelopment} from ${JSON.stringify(module)}; console.log(await startBackgroundDevelopment(${JSON.stringify(root)}));`,
    ],
    { timeout: 5000 },
  );
  pid = Number(stdout.trim());
  for (let i = 0; i < 100 && !hasDevelopmentOwner(root); i++) await delay(20);
  assert.equal(hasDevelopmentOwner(root), true);
  process.kill(pid, 0);
  for (
    let i = 0;
    i < 100 &&
    !readFileSync(join(root, 'target/dev/launcher.log'), 'utf8').includes('background stderr');
    i++
  )
    await delay(20);
  const contents = readFileSync(join(root, 'target/dev/launcher.log'), 'utf8');
  assert.match(contents, /background ready/);
  assert.match(contents, /background stderr/);
  assert.equal(
    (await import('node:fs')).statSync(join(root, 'target/dev/launcher.log')).mode & 0o777,
    0o600,
  );
  assert.equal(await startBackgroundDevelopment(root), undefined);
  assert.equal(readFileSync(join(root, 'target/dev/launcher.log'), 'utf8'), contents);
  await stopBackgroundDevelopment(root);
  assert.equal(readFileSync(join(root, 'target/dev/stopped'), 'utf8'), 'normal');
  assert.equal(hasDevelopmentOwner(root), false);
  const endpoint = 'http://127.0.0.1:12345';
  const sessionPath = join(root, 'target/dev/session.json');
  for (const targetId of ['', null, 'a'.repeat(257), 'a b', 'a/b', 'a.b', '窗口']) {
    await assert.rejects(
      startBackgroundDevelopment(root, { connection: { endpoint, targetId } }),
      /固定窗口身份无效/,
    );
    assert.equal(hasDevelopmentOwner(root), false);
  }
  const maximum = { endpoint, targetId: 'A0-_'.repeat(64) };
  pid = await startBackgroundDevelopment(root, { connection: maximum });
  for (let i = 0; i < 100 && !hasDevelopmentOwner(root); i++) await delay(20);
  const saved = readFileSync(sessionPath, 'utf8');
  assert.deepEqual(JSON.parse(saved).launchConnection, maximum);
  writeFileSync(
    sessionPath,
    JSON.stringify({ launchConnection: { endpoint, targetId: 'replaced' } }),
  );
  await assert.rejects(stopBackgroundDevelopment(root), /未结束其他进程/);
  assert.equal(hasDevelopmentOwner(root), true);
  writeFileSync(sessionPath, saved);
  await stopBackgroundDevelopment(root);
  assert.equal(hasDevelopmentOwner(root), false);
  const connection = { endpoint, targetId: 'X' };
  pid = await startBackgroundDevelopment(root, { connection });
  for (let i = 0; i < 100 && !hasDevelopmentOwner(root); i++) await delay(20);
  rmSync(join(root, 'target/dev/session.json'));
  // Startup can fail before publishing the session. Only its own launch request may clean up.
  await assert.rejects(stopBackgroundDevelopment(root), /未结束其他进程/);
  await stopBackgroundDevelopment(root, { connection, expectedPid: pid });
  assert.equal(hasDevelopmentOwner(root), false);
  pid = undefined;
});

test('background startup failures retain logs and become visible to the App', async (t) => {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'buddy-background-error-')));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  mkdirSync(join(root, 'scripts'));
  writeFileSync(
    join(root, 'scripts/dev.mjs'),
    'console.error("synthetic startup failure"); process.exit(1)',
  );
  await startBackgroundDevelopment(root);
  // Wait for the child exit report before asserting it, and before deleting its directory.
  await until(
    () => existsSync(join(root, 'target/dev/launcher-error.json')),
    'background error report was not written',
    10000,
  );
  await assert.rejects(
    revealDevelopment(root, { checkStartupError: true, interval: 10, timeout: 2000 }),
    /launcher.log/,
  );
  assert.match(
    readFileSync(join(root, 'target/dev/launcher.log'), 'utf8'),
    /synthetic startup failure/,
  );
});

test('stop refuses an owner record pointing at an unrelated process', async (t) => {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'buddy-stop-owner-')));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  mkdirSync(join(root, 'target/dev'), { recursive: true });
  writeFileSync(join(root, 'target/dev/owner.json'), JSON.stringify({ pid: process.pid }));
  await assert.rejects(stopBackgroundDevelopment(root), /未结束其他进程/);
});

test('Dev settings and reveal follow the selected source session without reopening the host', async (t) => {
  const { root, requests } = await developmentFixture(t, (req, res) => {
    res.end(
      JSON.stringify(
        req.url === '/api/state' ? { connection: { status: 'connected' } } : { ok: true },
      ),
    );
  });
  const selected = join(root, 'selected');
  mkdirSync(selected);
  copyFileSync(join(root, 'target/dev/real/runtime.json'), join(selected, 'runtime.json'));
  rmSync(join(root, 'target/dev/real/runtime.json'));
  writeFileSync(join(root, 'target/dev/owner.json'), JSON.stringify({ pid: process.pid }));
  writeFileSync(
    join(root, 'target/dev/session.json'),
    JSON.stringify({
      nativeDesktop: true,
      runtime: selected,
      url: 'http://127.0.0.1:12345',
      token: 'fixture-token',
    }),
  );
  assert.equal(developmentSettingsUrl(root), 'http://127.0.0.1:12345/#token=fixture-token');
  await revealDevelopment(root, { timeout: 500, interval: 5 });
  assert.deepEqual(
    requests.map((r) => r.path),
    ['/api/state', '/api/development/reveal'],
  );
});

test('Dev settings use the authenticated host route and preserve failure without opening a browser', async (t) => {
  let failed = false;
  const sourceEpoch = 'current-source';
  const { root, requests } = await developmentFixture(t, (req, res) => {
    const wrongSource = req.headers['x-palboo-source'] !== sourceEpoch;
    res.statusCode = failed || wrongSource ? 409 : 200;
    res.end(
      JSON.stringify(
        wrongSource
          ? { ok: false, message: '开发来源已改变' }
          : failed
            ? { ok: false, message: '宿主尚未就绪' }
            : { ok: true, status: 'submitted' },
      ),
    );
  });
  const runtime = JSON.parse(readFileSync(join(root, 'target/dev/real/runtime.json')));
  writeFileSync(join(root, 'target/dev/owner.json'), JSON.stringify({ pid: process.pid }));
  for (const epoch of [sourceEpoch, 'previous-source', undefined]) {
    for (failed of [false, true]) {
      requests.length = 0;
      writeFileSync(
        join(root, 'target/dev/session.json'),
        JSON.stringify({
          nativeDesktop: true,
          url: `http://127.0.0.1:${runtime.port}`,
          token: runtime.token,
          sourceEpoch: epoch,
        }),
      );
      if (epoch !== sourceEpoch)
        await assert.rejects(openDevelopmentSettings(root), /开发来源已改变/);
      else if (failed) await assert.rejects(openDevelopmentSettings(root), /宿主尚未就绪/);
      else assert.deepEqual(await openDevelopmentSettings(root), { ok: true, status: 'submitted' });
      assert.deepEqual(requests, [{ path: '/api/settings/open', body: {} }]);
    }
  }
});

test('stableNodePath normalizes Homebrew Cellar Node binaries to their matching stable symlinks', (t) => {
  const root = mkdtempSync(join(tmpdir(), 'palboo-node-path-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const brew = join(root, 'brew');
  const current = join(brew, 'Cellar/node/26.13.1/bin');
  const older = join(brew, 'Cellar/node/26.12.0/bin');
  const v22 = join(brew, 'Cellar/node@22/22.16.0/bin');
  const binDir = join(brew, 'bin');
  const optDir = join(brew, 'opt');
  for (const dir of [current, older, v22, binDir, optDir]) mkdirSync(dir, { recursive: true });
  const currentNode = join(current, 'node');
  const olderNode = join(older, 'node');
  const v22Node = join(v22, 'node');
  for (const file of [currentNode, olderNode, v22Node]) writeFileSync(file, '#!/bin/sh\n');
  const stableMain = join(binDir, 'node');
  symlinkSync('../Cellar/node/26.13.1/bin/node', stableMain);
  symlinkSync('../Cellar/node@22/22.16.0', join(optDir, 'node@22'));

  assert.equal(stableNodePath(currentNode), stableMain);
  assert.equal(stableNodePath(olderNode), olderNode);
  assert.equal(stableNodePath(v22Node), join(optDir, 'node@22/bin/node'));
  assert.equal(stableNodePath('/usr/local/custom/bin/node'), '/usr/local/custom/bin/node');
});
