/*
 * [INPUT]: 临时 Git worktrees、真实 Dev CLI/Vite、进程租约和合成宿主。
 * [OUTPUT]: 首次启动的窗口选择、后台参数及暂停/重连意图，来源白名单、原子租约发布与互斥占用、失效租约恢复与孤儿后台保护、并发/失败回退及认证网关行为验收，等待就绪按经过时间计时。
 * [POS]: 开发切换契约；不连接官方宿主、不终止真实开发会话。
 * [PROTOCOL]: 变更时更新此头部，然后检查 AGENTS.md。
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  mkdtempSync,
  mkdirSync,
  writeFileSync,
  readFileSync,
  rmSync,
  existsSync,
  realpathSync,
  readdirSync,
  renameSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { execFileSync, spawn } from 'node:child_process';
import { once } from 'node:events';
import { Worker } from 'node:worker_threads';
import {
  readRecord,
  worktrees,
  inspectWorktrees,
  selectSource,
  sourcePreference,
  claimLease,
  claimTarget,
  sourceSwitcher,
} from '../scripts/dev-sources.mjs';
import { startGateway, stopChild, until } from '../scripts/dev-runtime.mjs';
import {
  fixtureHost,
  installFixtureTools,
  linkFixtureDependencies,
  prepareFixtureSource,
} from './dev-source-setup.mjs';
const temporary = (t) => {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'buddy-sources-')));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  return root;
};
test('Dev startup keeps its remaining wait when the wall clock moves forward', async (t) => {
  const now = Date.now();
  let wallTime = now;
  t.mock.method(Date, 'now', () => wallTime);
  let checks = 0;
  const ready = await until(
    () => {
      checks++;
      wallTime = now + 60000;
      return checks === 2 && 'ready';
    },
    'startup timed out',
    5000,
  );
  assert.equal(ready, 'ready');
  assert.equal(checks, 2);
});

test('lease publication never exposes partial JSON to a concurrent reader', async (t) => {
  const root = temporary(t),
    path = join(root, 'owner.json'),
    shared = new SharedArrayBuffer(4),
    stop = new Int32Array(shared);
  const reader = new Worker(
    `const {workerData,parentPort}=require('node:worker_threads');
     const {readFileSync}=require('node:fs');
     const stop=new Int32Array(workerData.shared);
     let reads=0,invalid=0;
     parentPort.postMessage('ready');
     while(!Atomics.load(stop,0)) {
       try { JSON.parse(readFileSync(workerData.path,'utf8')); reads++; }
       catch(error) { if(error.code!=='ENOENT') invalid++; }
     }
     parentPort.postMessage({reads,invalid});`,
    { eval: true, workerData: { path, shared } },
  );
  t.after(() => reader.terminate());
  await once(reader, 'message');
  const done = once(reader, 'message');
  const payload = 'x'.repeat(256 * 1024);
  for (let index = 0; index < 64; index++) {
    const release = claimLease(path, { index, payload });
    release();
  }
  Atomics.store(stop, 0, 1);
  const [result] = await done;
  assert.ok(result.reads > 0, 'reader sampled published leases');
  assert.equal(result.invalid, 0, 'readers see complete JSON or no lease');
});
test('worktree discovery handles spaces, dirty files, shared preferences and rejects arbitrary paths', async (t) => {
  const directory = temporary(t),
    root = join(directory, 'main tree'),
    other = join(directory, 'other tree');
  mkdirSync(root);
  const git = (...args) => execFileSync('git', ['-C', root, ...args], { stdio: 'pipe' });
  git('init', '-b', 'main');
  git('config', 'user.name', 'Fixture');
  git('config', 'user.email', 'fixture@example.invalid');
  writeFileSync(join(root, 'marker'), 'main');
  git('add', '.');
  git('commit', '-m', 'fixture');
  git('worktree', 'add', '-b', 'Stepwise', other);
  assert.deepEqual(
    worktrees(root).map((s) => s.branch),
    ['main', 'Stepwise'],
  );
  for (const parent of [root, other, directory]) {
    for (const relative of ['archive', 'with space/子目录']) {
      const nested = join(parent, relative);
      mkdirSync(nested, { recursive: true });
      assert.equal(sourcePreference(nested), join(nested, 'target/dev/source.json'));
      assert.deepEqual(
        worktrees(nested).map(({ path }) => path),
        [nested],
      );
      assert.deepEqual(await inspectWorktrees(nested), worktrees(nested));
    }
  }
  assert.equal(sourcePreference(root), sourcePreference(other));
  assert.throws(() => selectSource(root, directory), /清单/);
  assert.throws(() => selectSource(root, other), /尚未准备/);
  for (const file of [
    'Cargo.toml',
    'ui/codex/runtime/lifecycle.js',
    'ui/settings/vite.config.ts',
    'node_modules/vite/package.json',
  ]) {
    const path = join(other, file);
    mkdirSync(join(path, '..'), { recursive: true });
    writeFileSync(path, '');
  }
  assert.equal(selectSource(root, other).dirty, true);
  assert.deepEqual(await inspectWorktrees(root), worktrees(root));
});
test('a target lease excludes another worktree, normalizes localhost and never releases a replacement', (t) => {
  const directory = temporary(t);
  const host = { endpoint: 'http://localhost:9333', target: { id: 'synthetic' } };
  const release = claimTarget(host, 'main', directory);
  assert.throws(
    () => claimTarget({ ...host, endpoint: 'http://127.0.0.1:9333' }, 'Stepwise', directory),
    /已有开发会话/,
  );
  const other = claimTarget({ ...host, target: { id: 'another' } }, 'other', directory);
  other();
  release();
  claimTarget(host, 'Stepwise', directory)();
  const file = join(directory, 'owner.json');
  const close = claimLease(file);
  writeFileSync(file, JSON.stringify({ pid: process.pid, nonce: 'replacement' }));
  close();
  assert.equal(existsSync(file), true);
});
test('leases left by an exited process recover while live and invalid records stay untouched', (t) => {
  const directory = temporary(t);
  const file = join(directory, 'owner.json');
  const module = new URL('../scripts/dev-sources.mjs', import.meta.url).href;
  execFileSync(process.execPath, [
    '--input-type=module',
    '-e',
    `import {claimLease} from ${JSON.stringify(module)}; claimLease(${JSON.stringify(file)}, {root:${JSON.stringify(directory)}});`,
  ]);
  const prior = readFileSync(file, 'utf8');
  const release = claimLease(file, { root: directory });
  assert.notEqual(readFileSync(file, 'utf8'), prior);
  assert.equal(existsSync(file + '.recovery'), false);
  assert.throws(() => claimLease(file), /已有开发会话/);
  release();
  for (const record of ['{', '{}', '{"pid":-1}', '{"pid":"2147483647"}']) {
    writeFileSync(file, record);
    assert.throws(() => claimLease(file), /未自动清理/);
    assert.equal(readFileSync(file, 'utf8'), record);
    assert.equal(existsSync(file + '.recovery'), false);
  }
});

test('unreadable recovery records preserve the previous owner and all existing data', (t) => {
  const root = temporary(t);
  const runtime = join(root, 'target/dev/real');
  mkdirSync(runtime, { recursive: true });
  const lease = join(root, 'lease.json');
  const previous = JSON.stringify({ root, pid: 2147483647 });
  for (const path of [
    lease,
    join(root, 'target/dev/session.json'),
    join(runtime, 'runtime.json'),
  ]) {
    for (const invalid of ['null', 'false', '0', '""', '"text"', '[]', '[{}]', '{']) {
      writeFileSync(lease, previous);
      writeFileSync(path, invalid);
      assert.throws(() => claimLease(lease, { root }), /未自动清理/);
      assert.equal(readFileSync(path, 'utf8'), invalid);
      assert.equal(readFileSync(lease, 'utf8'), path === lease ? invalid : previous);
      assert.equal(existsSync(lease + '.recovery'), false);
    }
    rmSync(path);
  }
  writeFileSync(lease, previous);
  claimLease(lease, { root })();
  assert.equal(existsSync(lease), false);
});

test('recovery refuses uncertain process status and an interrupted recovery guard', (t) => {
  const file = join(temporary(t), 'owner.json');
  const prior = JSON.stringify({ pid: 2147483647 });
  writeFileSync(file, prior);
  const kill = t.mock.method(process, 'kill', () => {
    throw Object.assign(new Error('denied'), { code: 'EPERM' });
  });
  assert.throws(() => claimLease(file), /无法确认/);
  assert.equal(readFileSync(file, 'utf8'), prior);
  kill.mock.restore();
  writeFileSync(file + '.recovery', 'interrupted');
  assert.throws(() => claimLease(file), /恢复被中断/);
  assert.equal(readFileSync(file, 'utf8'), prior);
  assert.equal(readFileSync(file + '.recovery', 'utf8'), 'interrupted');
});

test('stale target recovery protects a live backend in a handoff source before session publication', (t) => {
  const directory = temporary(t),
    root = join(directory, 'main'),
    other = join(directory, 'other');
  mkdirSync(root);
  const git = (...args) => execFileSync('git', ['-C', root, ...args], { stdio: 'pipe' });
  git('init', '-b', 'main');
  git('config', 'user.name', 'Fixture');
  git('config', 'user.email', 'fixture@example.invalid');
  writeFileSync(join(root, '.gitignore'), 'target/');
  git('add', '.');
  git('commit', '-m', 'fixture');
  git('worktree', 'add', '-b', 'other', other);
  mkdirSync(join(other, 'target/dev/real'), { recursive: true });
  writeFileSync(
    join(other, 'target/dev/owner.json'),
    JSON.stringify({ pid: 2147483647, controller: root }),
  );
  const runtime = join(other, 'target/dev/real/runtime.json');
  writeFileSync(runtime, JSON.stringify({ pid: process.pid }));
  const file = join(directory, 'target.json');
  const prior = JSON.stringify({ pid: 2147483647, root });
  writeFileSync(file, prior);
  assert.throws(() => claimLease(file, { root }), /后台仍在运行/);
  assert.equal(readFileSync(file, 'utf8'), prior);
  writeFileSync(runtime, JSON.stringify({ pid: 2147483647 }));
  claimLease(file, { root })();
  assert.equal(existsSync(file), false);
});

test(
  'simultaneous recovery has one owner and cannot remove the winning lease',
  { timeout: 10000 },
  async (t) => {
    const file = join(temporary(t), 'owner.json');
    writeFileSync(file, JSON.stringify({ pid: 2147483647 }));
    const module = new URL('../scripts/dev-sources.mjs', import.meta.url).href;
    const children = Array.from({ length: 8 }, () =>
      spawn(
        process.execPath,
        [
          '--input-type=module',
          '-e',
          `
    import {claimLease} from ${JSON.stringify(module)};
    let release;
    process.on('message', (message) => {
      if (message === 'go') {
        try { release = claimLease(${JSON.stringify(file)}); process.send({won:true,pid:process.pid}); }
        catch (error) { process.send({won:false,message:error.message}); }
      } else { release?.(); process.exit(0); }
    });
    process.send('ready');
  `,
        ],
        { stdio: ['ignore', 'ignore', 'pipe', 'ipc'] },
      ),
    );
    t.after(async () => {
      await Promise.all(
        children.map(async (child) => {
          if (child.exitCode !== null || child.signalCode !== null) return;
          const exited = once(child, 'exit');
          child.kill();
          await exited;
        }),
      );
    });
    await Promise.all(children.map((child) => once(child, 'message')));
    const outcomes = children.map((child) => once(child, 'message'));
    for (const child of children) child.send('go');
    const winners = (await Promise.all(outcomes))
      .map(([result]) => result)
      .filter((result) => result.won);
    assert.equal(winners.length, 1);
    assert.equal(JSON.parse(readFileSync(file)).pid, winners[0].pid);
    const exits = children.map((child) => once(child, 'exit'));
    for (const child of children) child.send('stop');
    await Promise.all(exits);
    assert.equal(existsSync(file), false);
    assert.equal(existsSync(file + '.recovery'), false);
  },
);

test('source switching is serialized and prepares before disconnecting, persists only on success', async () => {
  const events = [];
  let finish;
  const ready = new Promise((r) => {
    finish = r;
  });
  const controller = sourceSwitcher({
    initial: 'main',
    prepare: async (path) => {
      events.push('prepare');
      await ready;
      return { path, dispose: (ok) => events.push(`dispose:${ok}`) };
    },
    activate: async () => events.push('activate'),
    rollback: async () => events.push('rollback'),
    commit: async () => events.push('commit'),
  });
  const switched = controller.switch('Stepwise');
  assert.equal(controller.state().current, 'main');
  await assert.rejects(controller.switch('other'), /等待/);
  assert.deepEqual(events, ['prepare']);
  finish();
  await switched;
  assert.equal(controller.state().current, 'Stepwise');
  assert.deepEqual(events, ['prepare', 'activate', 'commit', 'dispose:true']);
});
test('source handoff restores the last committed source and always releases its switch lock', async () => {
  for (const failAt of ['none', 'prepare', 'activate', 'commit']) {
    for (const rollbackFails of [false, true]) {
      for (const cleanupFails of [false, true]) {
        const events = [];
        let retry = false;
        function step(name, fails) {
          events.push(name);
          if (!retry && fails) throw new Error(name);
        }
        const controller = sourceSwitcher({
          initial: 'main',
          prepare: async () => {
            step('prepare', failAt === 'prepare');
            return { dispose: (accepted) => step(`dispose:${accepted}`, cleanupFails) };
          },
          activate: async () => step('activate', failAt === 'activate'),
          commit: async () => step('commit', failAt === 'commit'),
          rollback: async () => step('rollback', rollbackFails),
        });
        const accepted = failAt === 'none';
        const prepared = failAt !== 'prepare';
        const restoring = prepared && !accepted;
        const switching = controller.switch('next');
        if (accepted && !cleanupFails) await switching;
        else await assert.rejects(switching);
        const state = controller.state();
        assert.equal(state.busy, false);
        assert.equal(state.current, accepted ? 'next' : 'main');
        assert.equal(state.phase, restoring && rollbackFails ? 'failed' : 'ready');
        if (!accepted) assert.ok(state.error.includes(failAt), state.error);
        if (prepared && cleanupFails) assert.match(state.error, /dispose:/);
        const expected = ['prepare'];
        if (prepared) expected.push('activate');
        if (accepted || failAt === 'commit') expected.push('commit');
        if (restoring) expected.push('rollback');
        if (prepared) expected.push(`dispose:${accepted}`);
        assert.deepEqual(events, expected);
        retry = true;
        await controller.switch('another');
        assert.deepEqual(controller.state(), {
          current: 'another',
          busy: false,
          phase: 'ready',
          error: '',
        });
      }
    }
  }
});
test('source endpoint remains authenticated and available without a backend', async (t) => {
  const calls = [];
  const gateway = await startGateway('fixture-secret', () => undefined, {
    switch: async (path) => {
      if (path !== 'Stepwise') throw new Error('not registered');
      calls.push(path);
    },
    status: async () => ({ active: calls.at(-1) || 'main' }),
  });
  t.after(() => gateway.close());
  const send = (body, headers = {}) =>
    fetch(gateway.origin + '/api/dev/sources', {
      method: body ? 'POST' : 'GET',
      headers: { Authorization: 'Bearer fixture-secret', ...headers },
      body,
    });
  assert.equal((await send()).status, 200);
  assert.equal((await send('{"path":"Stepwise"}', { Authorization: 'invalid' })).status, 401);
  assert.equal((await send('{"path":"Stepwise"}', { Origin: 'https://example.com' })).status, 403);
  assert.equal((await send('{"path":"arbitrary"}')).status, 409);
  assert.equal((await send('{')).status, 409);
  assert.equal((await send('a'.repeat(9000))).status, 413);
  assert.deepEqual(await (await send('{"path":"Stepwise"}')).json(), { active: 'Stepwise' });
  assert.deepEqual(calls, ['Stepwise']);
});

test('source status failure returns a conflict and the gateway can serve the next read', async (t) => {
  let fail = true;
  const gateway = await startGateway('fixture', () => null, {
    status() {
      if (fail) throw new Error('source unavailable');
      return { loaded: true };
    },
  });
  t.after(() => gateway.close());
  const query = () =>
    fetch(gateway.origin + '/api/dev/sources', {
      headers: { Authorization: 'Bearer fixture' },
    });
  const failed = await query();
  assert.equal(failed.status, 409);
  assert.equal((await failed.json()).message, 'source unavailable');
  fail = false;
  assert.deepEqual(await (await query()).json(), { loaded: true });
});

test('fresh Dev serve preserves the selected endpoint, window and pause intent', async (t) => {
  const base = realpathSync(mkdtempSync(join(tmpdir(), 'palboo-dev-serve-')));
  const root = join(base, 'source');
  const install = join(base, 'install');
  const directory = join(root, 'target/dev');
  const data = join(directory, 'real');
  const bin = join(base, 'bin');
  const home = join(base, 'home');
  const project = resolve(import.meta.dirname, '..');
  let focused = 'window-a';
  const handshake = [];
  const { endpoint, closeHost } = await fixtureHost(
    ['window-a', 'window-b'],
    () => focused,
    (stage) => {
      if (handshake.length === 16) handshake.shift();
      handshake.push(stage);
    },
  );
  t.after(async () => {
    await closeHost();
    rmSync(base, { recursive: true, force: true });
  });
  for (const dir of [root, install, bin, home]) mkdirSync(dir);
  prepareFixtureSource(project, root);
  // The startup handshake needs a published revision. The browser handoff test builds the real panel.
  const builder = join(root, 'scripts/dev-panel.mjs');
  renameSync(builder, join(root, 'scripts/full-dev-panel.mjs'));
  writeFileSync(
    builder,
    `
    export * from './full-dev-panel.mjs';
    import { writeFileSync } from 'node:fs';
    export function buildDevPanel(_root, output) { writeFileSync(output, '{"revision":"fixture"}'); }
  `,
  );
  mkdirSync(join(root, 'ui/settings'), { recursive: true });
  writeFileSync(join(root, 'ui/settings/dev-sources.js'), '');
  installFixtureTools(project, bin);
  linkFixtureDependencies(project, root);
  writeFileSync(
    join(root, 'ui/settings/vite.config.ts'),
    'export default { optimizeDeps: { noDiscovery: true } };',
  );
  writeFileSync(join(base, 'settings.json'), '{}');
  for (const pinned of [false, true]) {
    for (focused of ['window-a', 'window-b']) {
      const targetId = pinned ? 'window-b' : focused;
      for (const phase of ['connected', 'disconnected', 'connecting', 'paused']) {
        handshake.length = 0;
        const label = JSON.stringify({ pinned, focused, phase });
        const enabled = phase !== 'paused';
        const status = enabled ? phase : 'disconnected';
        const config = { performance: { integrationEnabled: enabled } };
        writeFileSync(join(install, 'config.json'), JSON.stringify(config));
        rmSync(data, { recursive: true, force: true });
        const eventsPath = join(base, 'events.jsonl');
        writeFileSync(eventsPath, '');
        const dev = spawn(
          process.execPath,
          [
            '--import',
            new URL('./dev-source-handshake.mjs', import.meta.url).href,
            join(root, 'scripts/dev.mjs'),
            '--no-open',
            '--cdp',
            endpoint,
            ...(pinned ? ['--target', targetId] : []),
          ],
          {
            cwd: root,
            env: {
              HOME: home,
              TMPDIR: base,
              PALBOO_HOME: install,
              BUDDY_FIXTURE_DIRECTORY: base,
              BUDDY_FIXTURE_CONNECTION: status,
              PATH: [bin, resolve(process.execPath, '..'), '/usr/bin', '/bin'].join(':'),
            },
            stdio: ['ignore', 'pipe', 'pipe'],
          },
        );
        let log = '';
        for (const stream of [dev.stdout, dev.stderr])
          stream.on('data', (chunk) => {
            log += chunk;
          });
        try {
          const session = await until(
            () => {
              if (dev.exitCode !== null || dev.signalCode) throw new Error(label + '\n' + log);
              return readRecord(join(directory, 'session.json'));
            },
            'Dev startup ' + label,
            30000,
          );
          const events = readFileSync(eventsPath, 'utf8').trim().split('\n').map(JSON.parse);
          const [start] = events;
          assert.equal(start.action, 'spawn', label);
          const args = ['--native-desktop', '--data-dir', data, 'serve', '--port', '0'];
          if (!pinned) args.push('--cdp', endpoint);
          assert.deepEqual(start.argv, args, label);
          assert.equal(start.endpoint, endpoint, label);
          assert.equal(start.target, targetId, label);
          assert.equal(start.enabled, enabled, label);
          const leases = join(home, 'Library/Caches/codex-buddy/dev-targets');
          const records = readdirSync(leases).map((name) => readRecord(join(leases, name)));
          assert.deepEqual(
            records.map(({ root, endpoint, target, pid }) => ({ root, endpoint, target, pid })),
            [{ root, endpoint, target: targetId, pid: dev.pid }],
            label,
          );
          assert.equal(session.endpoint, endpoint, label);
          assert.deepEqual(
            session.launchConnection,
            pinned ? { endpoint, targetId } : undefined,
            label,
          );
          assert.deepEqual(
            events.filter((e) => e.action === 'reconnect').map((e) => e.body),
            phase === 'disconnected' ? [{ endpoint, targetId }] : [],
            label,
          );
          const states = events.filter((e) => e.action === 'state').map((e) => e.status);
          assert.equal(states[0], status, label);
          assert.equal(states.at(-1), enabled ? 'connected' : 'disconnected', label);
          assert.equal(
            events.some((e) => e.action === 'development'),
            enabled,
            label,
          );
          assert.deepEqual(readRecord(join(install, 'config.json')), config, label);
        } catch (cause) {
          throw new Error(
            `Dev startup ${label}\nFixture CDP server: ${JSON.stringify(handshake)}\n${log}`,
            { cause },
          );
        } finally {
          await stopChild(dev);
        }
      }
    }
  }
});
