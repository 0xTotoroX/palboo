/*
 * [INPUT]: 临时源码路径、进程锁与启动器脚本生成函数。
 * [OUTPUT]: 开发入口唤起/重连/失效窗口回查、早期错误透传、前台目标注册等待与非阻塞失败通知、其他会话保护与 shell 转义回归、宿主退出冻结/等待/幂等及跨来源数据目录；可选合成原生窗口焦点验收。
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
  terminalScript,
  revealDevelopment,
  launcherSource,
  developmentSettingsUrl,
  openDevelopmentSettings,
  openDevelopment,
  stableNodePath,
} from '../scripts/dev-launcher.mjs';
import { readHostProcess, watchHostProcess } from '../scripts/dev-host.mjs';
import { until, stopChild } from '../scripts/dev-runtime.mjs';

test('host-exit cleanup freezes handoff, awaits the backend and leaves installation disconnected', async () => {
  const source = readFileSync(new URL('../scripts/dev.mjs', import.meta.url), 'utf8');
  const start = source.indexOf('function cleanup(');
  const body = source.slice(start, source.indexOf('for (const signal of', start));
  for (const hostExited of [true, false, 'inaccessible-source']) {
    const events = [];
    let finishSwitch;
    const service = { pid: 2, exitCode: null, signalCode: null };
    const context = {
      closing: false,
      cleanupTask: undefined,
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
      canRestore: true,
      restoreInstallation: async () => events.push('restore'),
      journal: '/synthetic/journal',
      directory: '/synthetic/source',
      controllerDirectory: '/synthetic/controller',
      join,
      readRecord: () => null,
      rmSync: () => {},
      token: 'synthetic',
      releaseSource: () => {
        events.push('source');
        if (hostExited === 'inaccessible-source') throw new Error('EPERM');
      },
      releaseTarget: () => events.push('target'),
      releaseController: () => events.push('controller'),
      console: { log: () => {}, error: () => {} },
    };
    const cleanup = runInNewContext(`${body}\ncleanup`, context);
    const pending = cleanup({ hostExited });
    assert.equal(context.closing, true);
    assert.equal(cleanup({ hostExited }), pending);
    await Promise.resolve();
    assert.equal(events.includes('shutdown'), false);
    finishSwitch();
    await pending;
    assert.equal(events.includes('restore'), !hostExited);
    assert.equal(events.includes('await-backend'), Boolean(hostExited));
    if (hostExited) assert.ok(events.indexOf('shutdown') < events.indexOf('backend:25000'));
    assert.equal(events.filter((event) => event === 'source').length, 1);
    assert.ok(events.includes('target') && events.includes('controller'));
  }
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

test('host monitoring preserves uncertain processes and detects reused process identities', async () => {
  const identity = await readHostProcess(process.pid);
  let exited = false,
    errors = 0;
  const observations = [
    null,
    new Error('inspection unavailable'),
    identity,
    { ...identity, startedAt: 'replacement' },
    { ...identity, startedAt: 'replacement' },
  ];
  const stop = watchHostProcess(
    identity,
    () => {
      exited = true;
    },
    {
      interval: 10,
      read: async () => {
        const value = observations.shift();
        if (value instanceof Error) throw value;
        return value ?? null;
      },
      onError: () => errors++,
    },
  );
  try {
    await until(() => exited, 'changed process identity');
  } finally {
    stop();
  }
  assert.equal(errors, 1);
  assert.equal(observations.length, 0, 'uncertain or recovered checks must not close the session');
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

test('reveal retries an exited window and returns the replacement without reconnecting', async (t) => {
  let reveals = 0;
  const { root, requests } = await developmentFixture(t, (req, res) => {
    res.end(
      JSON.stringify(
        req.url === '/api/state'
          ? { connection: { status: 'connected' } }
          : { ok: true, pid: ++reveals === 1 ? 2147483647 : process.pid },
      ),
    );
  });
  assert.deepEqual(await revealDevelopment(root, { timeout: 2000, interval: 5 }), {
    ok: true,
    pid: process.pid,
  });
  assert.equal(reveals, 2);
  assert.deepEqual(
    requests.map((r) => r.path),
    ['/api/state', '/api/development/reveal', '/api/state', '/api/development/reveal'],
  );
});

test('reveal never reports an exited window as ready', async (t) => {
  const { root } = await developmentFixture(t, (req, res) => {
    res.end(
      JSON.stringify(
        req.url === '/api/state'
          ? { connection: { status: 'connected' } }
          : { ok: true, pid: 2147483647 },
      ),
    );
  });
  await assert.rejects(
    revealDevelopment(root, { timeout: 150, interval: 5 }),
    /开发工作台尚未就绪.*开发浮窗进程已退出/,
  );
});

test('reopening reveals the connected workbench without reconnecting or opening a panel', async (t) => {
  const { root, requests } = await developmentFixture(t, (req, res) => {
    res.end(
      JSON.stringify(
        req.url === '/api/state' ? { connection: { status: 'connected' } } : { ok: true },
      ),
    );
  });
  await revealDevelopment(root, { timeout: 500, interval: 5 });
  await revealDevelopment(root, { timeout: 500, interval: 5 });
  assert.deepEqual(
    requests.map((r) => r.path),
    ['/api/state', '/api/development/reveal', '/api/state', '/api/development/reveal'],
  );
});

test('disconnected development reconnects the original target once, then reveals', async (t) => {
  let connected = false;
  const { root, requests } = await developmentFixture(t, (req, res) => {
    if (req.url === '/api/connect') connected = true;
    res.end(
      JSON.stringify(
        req.url === '/api/state'
          ? { connection: { status: connected ? 'connected' : 'disconnected' } }
          : { ok: true },
      ),
    );
  });
  await revealDevelopment(root, { timeout: 500, interval: 5 });
  assert.deepEqual(
    requests.filter((r) => r.path === '/api/connect'),
    [
      {
        path: '/api/connect',
        body: { endpoint: 'http://127.0.0.1:9231', targetId: 'original-window' },
      },
    ],
  );
  assert.equal(requests.at(-1).path, '/api/development/reveal');
});

test('reopening a paused integration keeps the service available without reconnecting', async (t) => {
  const { root, requests } = await developmentFixture(t, (_req, res) => {
    res.end(JSON.stringify({ connection: { status: 'disconnected' } }));
  });
  const config = join(root, 'target/dev/real/config.json');
  writeFileSync(
    config,
    JSON.stringify({
      cdpEndpoint: 'http://127.0.0.1:9231',
      targetId: 'original-window',
      performance: { integrationEnabled: false },
    }),
  );
  assert.deepEqual(await revealDevelopment(root, { timeout: 500, interval: 5 }), { paused: true });
  assert.deepEqual(
    requests.map((r) => r.path),
    ['/api/state'],
  );
});

test('failed reconnect is bounded and does not restart a host or select another target', async (t) => {
  const { root, requests } = await developmentFixture(t, (req, res) => {
    if (req.url === '/api/connect') res.statusCode = 400;
    res.end(JSON.stringify({ connection: { status: 'disconnected' } }));
  });
  await assert.rejects(revealDevelopment(root, { timeout: 100, interval: 5 }), /尚未就绪/);
  assert.equal(requests.filter((r) => r.path === '/api/connect').length, 1);
  assert.ok(requests.every((r) => ['/api/state', '/api/connect'].includes(r.path)));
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

test('terminal entry preserves spaces and shell metacharacters without evaluating them', () => {
  const root = mkdtempSync(join(tmpdir(), "buddy ' $() `quote`-"));
  try {
    mkdirSync(join(root, 'scripts'));
    writeFileSync(
      join(root, 'scripts/dev-launcher.mjs'),
      'console.log(JSON.stringify({cwd:process.cwd(), args:process.argv.slice(2), path:process.env.PATH}))',
    );
    const path = "/tmp/' $(echo wrong) `echo wrong`:/usr/bin";
    const result = spawnSync('/bin/sh', ['-s'], {
      input: terminalScript(root, process.execPath, path),
      encoding: 'utf8',
    });
    assert.equal(result.status, 0, result.stderr);
    assert.deepEqual(JSON.parse(result.stdout), { cwd: realpathSync(root), args: ['--run'], path });
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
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
      'launcher.mjs',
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
  pid = await startBackgroundDevelopment(root, {
    connection: { endpoint: 'http://127.0.0.1:12345', targetId: 'fixture-original' },
  });
  for (let i = 0; i < 100 && !hasDevelopmentOwner(root); i++) await delay(20);
  await stopBackgroundDevelopment(root);
  assert.equal(hasDevelopmentOwner(root), false);
  const connection = { endpoint: 'http://127.0.0.1:12345', targetId: 'fixture-starting' };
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

test(
  'foreground failures notify without blocking, while startup failures still alert',
  { skip: process.platform !== 'darwin' },
  () => {
    const original = launcherSource('/usr/bin/true');
    // Compile the actual notification command, then replace only OS effects for deterministic execution.
    const root = mkdtempSync(join(tmpdir(), 'buddy-focus-notice-'));
    try {
      const compiled = spawnSync('/usr/bin/osacompile', ['-o', join(root, 'launcher.scpt'), '-'], {
        input: original,
        encoding: 'utf8',
      });
      assert.equal(compiled.status, 0, compiled.stderr);
      for (const [
        name,
        active,
        accepted,
        activationError,
        notificationError,
        startupError,
        targetReadyAfter,
        expected,
        outcome = 'host',
      ] of [
        ['already active', true, true, false, false, false, 1, [0, 0, 1]],
        ['activation refused', false, false, false, false, false, 1, [0, 1, 1]],
        ['activation timeout', false, true, false, false, false, 1, [0, 1, 1]],
        ['activation API error', false, true, true, false, false, 1, [0, 1, 1]],
        ['notification unavailable', false, false, false, true, false, 1, [0, 1, 1]],
        ['startup failed', false, false, false, false, true, 1, [1, 0, 2]],
        ['registration delayed', true, true, false, false, false, 3, [0, 0, 1]],
        ['target gone after startup', true, true, false, false, false, 41, [0, 1, 1]],
        [
          'target gone and notifications unavailable',
          true,
          true,
          false,
          true,
          false,
          41,
          [0, 1, 1],
        ],
        ['native registration delayed', true, true, false, false, false, 3, [0, 0, 1], '123'],
        ['native target gone after startup', true, true, false, false, false, 41, [0, 1, 1], '123'],
      ]) {
        const fixture = `
property alertCount : 0
property noticeCount : 0
property activationCount : 0
property lookupCount : 0
script targetFixture
  on unhide()
  end unhide
  on isActive()
    return ${active}
  end isActive
  on activateFromApplication:sender options:flags
    if ${activationError} then error "synthetic activation failure"
    return ${accepted}
  end activateFromApplication:options:
end script
script nativeFixture
  on yieldActivationToApplication:targetApp
  end yieldActivationToApplication:
end script
`;
        const script = original
          .replace(
            'on run\n  my openWorkbench()\nend run',
            `${fixture}\non run\n  my openWorkbench()\n  return {alertCount, noticeCount, activationCount, lookupCount}\nend run`,
          )
          .replace(
            /set outcome to do shell script .*\n/,
            `if ${startupError} then error "synthetic startup failure"\n    set outcome to "${outcome}"\n`,
          )
          .replace(
            /set targets to .*\n.*\n.*set targetApp to targets's firstObject\(\)/,
            `set lookupCount to lookupCount + 1
        set targetApp to missing value
        if lookupCount >= ${targetReadyAfter} then set targetApp to targetFixture`,
          )
          .replace(
            /set targetApp to current application's NSRunningApplication's runningApplicationWithProcessIdentifier:.*\n/,
            `set lookupCount to lookupCount + 1
        set targetApp to missing value
        if lookupCount >= ${targetReadyAfter} then set targetApp to targetFixture\n`,
          )
          .replace(
            /set launcherApp to current application's .*\n/,
            'set launcherApp to missing value\n',
          )
          .replace(
            /set nativeApp to current application's .*\n/,
            'set nativeApp to nativeFixture\n',
          )
          .replaceAll('\n    activate\n', '\n    set activationCount to activationCount + 1\n')
          .replace(/display alert .*\n/, 'set alertCount to alertCount + 1\n')
          .replace(
            /display notification .*\n/,
            `set noticeCount to noticeCount + 1\n    if ${notificationError} then error "synthetic notification failure"\n`,
          )
          .replaceAll('delay 0.05', '-- no wall-clock wait in the fixture');
        const result = spawnSync('/usr/bin/osascript', ['-'], {
          input: script,
          encoding: 'utf8',
          timeout: 5000,
        });
        assert.equal(result.status, 0, `${name}: ${result.stderr}`);
        assert.deepEqual(
          result.stdout.trim().split(', ').map(Number),
          [...expected, startupError ? 0 : Math.min(targetReadyAfter, 40)],
          name,
        );
      }
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  },
);

// Explicit opt-in: this check briefly takes foreground focus using only synthetic windows.
test(
  'native launcher shows in Dock and cooperatively activates an existing window',
  {
    skip: process.platform !== 'darwin' || process.env.PALBOO_NATIVE_LAUNCHER_TEST !== '1',
    timeout: 30000,
  },
  async () => {
    const root = mkdtempSync(join(tmpdir(), 'buddy-launcher-native-'));
    const swift = join(root, 'probe.swift');
    const probe = join(root, 'probe');
    const app = join(root, 'Launcher Test.app');
    let native;
    let launcherPid;
    try {
      writeFileSync(
        swift,
        `import AppKit
if CommandLine.arguments.count > 1 {
    let app = NSWorkspace.shared.frontmostApplication
    let found = NSRunningApplication.runningApplications(withBundleIdentifier: CommandLine.arguments[1]).first
    print(String(data: try! JSONSerialization.data(withJSONObject: ["front": app?.processIdentifier ?? 0, "pid": found?.processIdentifier ?? 0, "policy": found?.activationPolicy.rawValue ?? -1]), encoding: .utf8)!)
} else {
    let app = NSApplication.shared
    app.setActivationPolicy(.accessory)
    let observer = NotificationCenter.default.addObserver(forName: NSApplication.didBecomeActiveNotification, object: app, queue: .main) { _ in
        try! Data("active".utf8).write(to: URL(fileURLWithPath: ${JSON.stringify(join(root, 'activated'))}))
    }
    let window = NSWindow(contentRect: NSRect(x:100,y:100,width:300,height:180), styleMask:[.titled], backing:.buffered, defer:false)
    window.title = "Palboo launcher test"
    window.makeKeyAndOrderFront(nil)
    try! Data("ready".utf8).write(to: URL(fileURLWithPath: ${JSON.stringify(join(root, 'ready'))}))
    app.run()
}`,
      );
      const run = promisify(execFile);
      await run('swiftc', [swift, '-o', probe]);
      native = spawn(probe, [], { stdio: 'ignore' });
      await once(native, 'spawn');
      const compiled = spawnSync('/usr/bin/osacompile', ['-o', app, '-'], {
        input: launcherSource('/bin/sleep 2; /bin/echo ' + native.pid),
        encoding: 'utf8',
      });
      assert.equal(compiled.status, 0, compiled.stderr);
      await run('/usr/bin/plutil', [
        '-replace',
        'CFBundleIdentifier',
        '-string',
        'local.palboo.launcher-test',
        join(app, 'Contents/Info.plist'),
      ]);
      await run('/usr/bin/codesign', ['--force', '--sign', '-', app]);
      const inspect = async () =>
        JSON.parse((await run(probe, ['local.palboo.launcher-test'])).stdout);
      for (let i = 0; i < 100 && !existsSync(join(root, 'ready')); i++) await delay(20);
      assert.ok(existsSync(join(root, 'ready')));
      rmSync(join(root, 'activated'), { force: true });
      const opened = run('/usr/bin/open', ['-W', app], { timeout: 12000 });
      opened.catch(() => {});
      let during;
      for (let i = 0; i < 20; i++) {
        during = await inspect();
        if (during.pid) {
          launcherPid = during.pid;
          break;
        }
        await delay(50);
      }
      assert.ok(launcherPid);
      assert.equal(during.policy, 0, 'regular applications participate in Dock');
      await opened;
      launcherPid = undefined;
      for (let i = 0; i < 100 && !existsSync(join(root, 'activated')); i++) await delay(20);
      assert.equal(
        readFileSync(join(root, 'activated'), 'utf8'),
        'active',
        'target actually received foreground activation',
      );
    } finally {
      native?.kill();
      if (launcherPid) {
        try {
          process.kill(launcherPid, 'SIGTERM');
        } catch {}
      }
      rmSync(root, { recursive: true, force: true });
    }
  },
);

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
  writeFileSync(
    join(root, 'target/dev/session.json'),
    JSON.stringify({
      nativeDesktop: true,
      url: `http://127.0.0.1:${runtime.port}`,
      token: runtime.token,
      sourceEpoch,
    }),
  );
  assert.deepEqual(await openDevelopmentSettings(root), { ok: true, status: 'submitted' });
  failed = true;
  await assert.rejects(() => openDevelopmentSettings(root), /宿主尚未就绪/);
  assert.deepEqual(requests, [
    { path: '/api/settings/open', body: {} },
    { path: '/api/settings/open', body: {} },
  ]);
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
