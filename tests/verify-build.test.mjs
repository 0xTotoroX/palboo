/* [INPUT]: Real verification helper with isolated compiler/build command substitutes.
 * [OUTPUT]: Shared web builds, receipt inputs, writer cancellation/recovery, both Rust profiles and stale/missing output.
 * [POS]: Build reuse regression; never compiles or overwrites the working checkout.
 * [PROTOCOL]: 变更时更新此头部，然后检查 AGENTS.md。 */
import test from 'node:test';
import assert from 'node:assert/strict';
import {
  existsSync,
  mkdtempSync,
  mkdirSync,
  copyFileSync,
  symlinkSync,
  writeFileSync,
  readFileSync,
  statSync,
  utimesSync,
  rmSync,
} from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { tmpdir } from 'node:os';
import { once } from 'node:events';
import { createServer } from 'node:net';
import { runInNewContext } from 'node:vm';
import { prepareFixtureClipboard } from './fixture-clipboard.mjs';
import { closeFailedBrowser, reportFixtureFailure } from './e2e-failure.mjs';
import { fixtureDebugArgs, fixtureDebugEndpoint, fixtureDebugPort } from './fixture-debug-port.mjs';
import { setTimeout as delay } from 'node:timers/promises';
import { execFileSync, spawn, spawnSync } from 'node:child_process';
import { prepareWebAssets } from '../scripts/dev-web.mjs';
import {
  gateEnvironment,
  runPlan,
  verificationBudget,
  verificationPlan,
} from '../scripts/verify-schedule.mjs';
import { selectShardFiles } from '../scripts/test-node.mjs';

function buildFixture(t) {
  const root = resolve(import.meta.dirname, '..');
  const dir = mkdtempSync(join(tmpdir(), 'palboo-verify-build-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  for (const path of ['scripts', 'src', 'ui', '.cargo', 'bin', 'tests']) mkdirSync(join(dir, path));
  for (const name of [
    'verify.mjs',
    'verify-schedule.mjs',
    'test-node.mjs',
    'project-licenses.mjs',
    'source-audit.mjs',
    'verify-artifacts.mjs',
    'dev-sources.mjs',
    'brand.mjs',
    'artifact-audit.mjs',
  ])
    copyFileSync(join(root, 'scripts', name), join(dir, 'scripts', name));
  for (const name of [
    'Cargo.toml',
    'Cargo.lock',
    'package.json',
    'package-lock.json',
    'build.rs',
    'scripts/build-panel.mjs',
    'scripts/third-party-notices.mjs',
    'scripts/license-texts.json',
    'tsconfig.json',
    'ui/entry.js',
  ])
    writeFileSync(join(dir, name), '{}');
  for (const tool of ['npm', 'cargo', 'rustc', 'python3'])
    copyFileSync(join(root, 'tests/verify-build-tool.sh'), join(dir, 'bin', tool));
  const run = (extra = {}) =>
    spawnSync(
      process.execPath,
      [
        '--input-type=module',
        '-e',
        "import {prepareTestBinary} from './scripts/verify.mjs'; prepareTestBinary('debug'); prepareTestBinary('release');",
      ],
      {
        cwd: dir,
        encoding: 'utf8',
        env: { ...process.env, PATH: `${join(dir, 'bin')}:${process.env.PATH}`, ...extra },
      },
    );
  const builds = () => readFileSync(join(dir, 'target/calls.txt'), 'utf8').trim().split('\n');
  return { dir, run, builds };
}

function writerFixture(t) {
  const { dir, builds } = buildFixture(t);
  // This child loads the helper from the temporary fixture. Its instrumentation
  // cannot change built-ins in the runner or any other test.
  const peer = String.raw`
    import assert from 'node:assert/strict';
    import fs from 'node:fs';
    import { syncBuiltinESMExports } from 'node:module';
    import { join } from 'node:path';
    const { prepareDevWebBuild, prepareWebBuild } = await import('./scripts/verify-artifacts.mjs');

    const lock = join(process.cwd(), 'target/web-build.lock');
  `;
  const peerArgs = (source) => ['--input-type=module', '-e', peer + source];
  const options = {
    cwd: dir,
    env: { ...process.env, PATH: join(dir, 'bin') + ':' + process.env.PATH },
    timeout: 10000,
  };
  const receiptPath = join(dir, 'target/verified-web.json');
  return {
    dir,
    builds,
    lock: join(dir, 'target/web-build.lock'),
    receipt: () => JSON.parse(readFileSync(receiptPath, 'utf8')),
    build: () => execFileSync(join(dir, 'bin/npm'), ['run', 'build:web'], options),
    runPeer: (source) => execFileSync(process.execPath, peerArgs(source), options),
    startPeer: (source) =>
      spawn(process.execPath, peerArgs(source), {
        ...options,
        stdio: ['ignore', 'pipe', 'inherit'],
      }),
  };
}
test('verification reuses web bytes across profiles and rebuilds changed or damaged outputs', (t) => {
  const { dir, run, builds } = buildFixture(t);
  let result = run();
  assert.equal(result.status, 0, result.stderr);
  assert.deepEqual(builds(), [
    'npm run build:web',
    'cargo build --locked',
    'cargo build --locked --release',
  ]);
  result = run();
  assert.equal(result.status, 0, result.stderr);
  assert.equal(builds().length, 3);

  // A cache may restore an ordinary CLI that cargo test did not rebuild.
  writeFileSync(join(dir, 'target/debug/palboo'), '#!/bin/sh\nprintf "palboo stale"\n');
  assert.equal(run().status, 0);
  assert.equal(builds().filter((line) => line === 'cargo build --locked').length, 2);
  assert.equal(builds().filter((line) => line === 'cargo build --locked --release').length, 1);
  assert.match(readFileSync(join(dir, 'target/debug/palboo'), 'utf8'), /palboo 1\.0\.0/);

  writeFileSync(join(dir, 'target/web/reader.html'), 'corrupted');
  assert.equal(run().status, 0);
  assert.equal(readFileSync(join(dir, 'target/web/reader.html'), 'utf8'), '{}');
  rmSync(join(dir, 'target/web/index.html'));
  assert.equal(run().status, 0);
  assert.equal(builds().filter((line) => line.startsWith('npm')).length, 3);
  assert.equal(builds().filter((line) => line.startsWith('cargo')).length, 3);

  writeFileSync(join(dir, 'ui/entry.js'), 'new source');
  assert.notEqual(run({ BUILD_FAIL: '1' }).status, 0);
  result = run();
  assert.equal(result.status, 0, result.stderr);
  assert.equal(readFileSync(join(dir, 'target/web/reader.html'), 'utf8'), 'new source');
  assert.equal(builds().filter((line) => line.startsWith('cargo')).length, 5);
});

test('Cargo profile overrides rebuild the affected verification binary only', (t) => {
  const { run, builds } = buildFixture(t);
  const verify = (devDebug, releaseDebug, jobs = '1') => {
    const result = run({
      CARGO_PROFILE_DEV_DEBUG: devDebug,
      CARGO_PROFILE_RELEASE_DEBUG: releaseDebug,
      CARGO_BUILD_JOBS: jobs,
    });
    assert.equal(result.status, 0, result.stderr);
  };

  verify('full', 'none');
  const original = ['npm run build:web', 'cargo build --locked', 'cargo build --locked --release'];
  assert.deepEqual(builds(), original);
  verify('full', 'none', '2');
  assert.deepEqual(builds(), original, 'a different job limit keeps both built binaries');

  verify('line-tables-only', 'none');
  const newDebug = [...original, 'cargo build --locked'];
  assert.deepEqual(builds(), newDebug, 'changing dev debug info rebuilds only the debug binary');

  verify('line-tables-only', 'line-tables-only');
  const newRelease = [...newDebug, 'cargo build --locked --release'];
  assert.deepEqual(builds(), newRelease, 'changing release debug info rebuilds only release');
  verify('line-tables-only', 'line-tables-only');
  assert.deepEqual(builds(), newRelease, 'identical compiler inputs reuse both rebuilt binaries');
});

for (const [first, second] of [
  ['dev', 'verify'],
  ['verify', 'dev'],
  ['dev', 'standalone'],
  ['standalone', 'dev'],
]) {
  test(`unchanged packaged web files keep their Cargo mtimes across ${first} to ${second}`, async (t) => {
    const { dir, builds } = buildFixture(t);
    const run = (file, args, extra) => {
      const child = spawnSync(file, args, {
        cwd: dir,
        encoding: 'utf8',
        env: { ...process.env, ...extra, PATH: join(dir, 'bin') + ':' + process.env.PATH },
      });
      assert.equal(child.status, 0, child.stderr);
    };
    const verify = (extra) => run(process.execPath, ['scripts/verify-artifacts.mjs', 'web'], extra);
    const dev = () => prepareWebAssets(dir, () => run('npm', ['run', 'build:web']));
    const entry = {
      dev,
      verify,
      standalone: () => run(process.execPath, ['scripts/verify-artifacts.mjs', 'debug']),
    };
    const produce = entry[first],
      consume = entry[second];
    const bundleCount = () => builds().filter((s) => s.startsWith('npm run build:web')).length;
    await produce();
    const paths = [
      '',
      '/index.html',
      '/board.html',
      '/reader.html',
      '/feature.html',
      '/font.woff2',
    ].map((s) => join(dir, 'target/web') + s);
    // Setting a known old timestamp avoids relying on the clock or the filesystem resolution.
    for (const file of paths) utimesSync(file, 1000000, 1000000);
    const mtimes = () => paths.map((f) => statSync(f, { bigint: true }).mtimeNs);
    const before = mtimes();
    await consume();
    assert.equal(bundleCount(), 1, 'second producer must reuse the first complete artifact');
    assert.deepEqual(mtimes(), before);
    if (first === 'standalone' || second === 'standalone') {
      assert.equal(builds().filter((s) => s === 'cargo build --locked').length, 1);
      return;
    }
    assert.equal(builds().filter((s) => s === 'npm run typecheck').length, 1);
    const record = () => readFileSync(join(dir, 'target/verified-web.json'), 'utf8');
    const good = record();
    assert.throws(() => verify({ FAIL_TYPES: '1' }));
    assert.equal(record(), good);
    assert.deepEqual(mtimes(), before);
    await produce();
    assert.equal(record(), good, 'cache hits keep the same generation');
    // This input is outside the legacy reader-only fingerprint.
    writeFileSync(join(dir, 'ui/entry.js'), 'new settings code');
    await consume();
    assert.equal(bundleCount(), 2);
    assert.equal(readFileSync(paths[1], 'utf8'), 'new settings code');
    writeFileSync(paths.at(-1), Buffer.from([254]));
    await produce();
    assert.deepEqual(readFileSync(paths.at(-1)), Buffer.from([255]));
    rmSync(paths[2]);
    await consume();
    assert.equal(
      bundleCount(),
      4,
      'a binary mismatch and a missing board entry each force a build',
    );
    verify({ NODE_ENV: process.env.NODE_ENV === 'development' ? 'production' : 'development' });
    assert.equal(bundleCount(), 5, 'a different Vite build mode invalidates the shared receipt');
  });
}

test('Dev and verification identify a bundle by the environment of the compiler child', async (t) => {
  const { dir, builds } = buildFixture(t);
  const receipt = () => JSON.parse(readFileSync(join(dir, 'target/verified-web.json'), 'utf8'));
  const initialMode = process.env.NODE_ENV;
  t.after(() => {
    if (initialMode === undefined) delete process.env.NODE_ENV;
    else process.env.NODE_ENV = initialMode;
  });
  // Starting the Vite development server changes its parent process environment.
  process.env.NODE_ENV = 'development';
  let previous;
  for (const [mode, variant, first] of [
    ['production', 'a', 'verify'],
    ['production', 'b', 'dev'],
    ['development', 'b', 'verify'],
  ]) {
    const env = {
      ...process.env,
      NODE_ENV: mode,
      VITE_FIXTURE_VARIANT: variant,
      PATH: join(dir, 'bin') + ':' + process.env.PATH,
    };
    const invoke = (file, args) => {
      const result = spawnSync(file, args, { cwd: dir, env, encoding: 'utf8' });
      assert.equal(result.status, 0, result.stderr);
    };
    const verify = () => invoke(process.execPath, ['scripts/verify-artifacts.mjs', 'web']);
    const dev = () =>
      prepareWebAssets(dir, () => invoke('npm', ['run', 'build:web']), undefined, env);
    const [produce, consume] = first === 'dev' ? [dev, verify] : [verify, dev];
    await produce();
    const fresh = receipt();
    assert.equal(readFileSync(join(dir, 'target/web/reader.html'), 'utf8'), mode + '/' + variant);
    if (previous) {
      assert.notEqual(fresh.output, previous.output);
      assert.notEqual(fresh.source, previous.source);
      assert.notEqual(fresh.generation, previous.generation);
    }
    await consume();
    assert.deepEqual(receipt(), fresh, 'both producers preserve the same verified generation');
    previous = fresh;
  }
  assert.equal(builds().filter((line) => line.startsWith('npm run build:web')).length, 3);
});

test('Dev stays responsive while verify writes and revalidates the completed web bundle', async (t) => {
  for (const changeSource of [false, true]) {
    const { dir, builds } = buildFixture(t);
    const target = join(dir, 'target');
    mkdirSync(target);
    const pause = join(target, 'pause');
    writeFileSync(pause, '');
    const env = { ...process.env, PATH: join(dir, 'bin') + ':' + process.env.PATH };
    const verify = spawn(process.execPath, ['scripts/verify-artifacts.mjs', 'web'], {
      cwd: dir,
      env: { ...env, WAIT_FOR_WEB: '1' },
      stdio: 'ignore',
    });
    const finished = once(verify, 'close');
    try {
      const deadline = Date.now() + 10000;
      while (!existsSync(join(target, 'writing'))) {
        assert.equal(verify.exitCode, null, 'verify exited before reaching the real writer');
        assert.ok(Date.now() < deadline, 'verify reached the compiler');
        await delay(10);
      }
      const timeline = [];
      const owner = readFileSync(join(target, 'web-build.lock'), 'utf8');
      const stop = new AbortController();
      const cancelled = assert.rejects(
        prepareWebAssets(dir, () => assert.fail('cancelled waiter built'), stop.signal),
        { name: 'AbortError' },
      );
      const dev = prepareWebAssets(dir, () => {
        timeline.push('dev rebuild');
        const result = spawnSync('npm', ['run', 'build:web'], { cwd: dir, env, encoding: 'utf8' });
        assert.equal(result.status, 0, result.stderr);
      }).then(() => timeline.push('dev ready'));
      const resume = delay(250).then(async () => {
        timeline.push('event loop responsive');
        stop.abort();
        await cancelled;
        assert.equal(readFileSync(join(target, 'web-build.lock'), 'utf8'), owner);
        if (changeSource) writeFileSync(join(dir, 'ui/entry.js'), 'edited during build');
        rmSync(pause);
      });
      await Promise.all([dev, resume, cancelled]);
      assert.deepEqual(
        timeline,
        changeSource
          ? ['event loop responsive', 'dev rebuild', 'dev ready']
          : ['event loop responsive', 'dev ready'],
      );
      assert.equal((await finished)[0], changeSource ? 1 : 0);
      assert.equal(
        builds().filter((s) => s.startsWith('npm run build:web')).length,
        changeSource ? 2 : 1,
      );
      assert.equal(
        readFileSync(join(target, 'web/index.html'), 'utf8'),
        changeSource ? 'edited during build' : '{}',
      );
      assert.ok(JSON.parse(readFileSync(join(target, 'verified-web.json'))).generation);
    } finally {
      rmSync(pause, { force: true });
      await finished;
    }
  }
});

test('cancelling an active Dev writer preserves the receipt and releases its lease', async (t) => {
  for (const warm of [false, true]) {
    const { dir, lock, build, receipt } = writerFixture(t);
    if (warm) await prepareWebAssets(dir, build);
    const prior = warm ? receipt() : null;
    writeFileSync(join(dir, 'ui/entry.js'), 'new input');
    const stop = new AbortController();
    await assert.rejects(
      prepareWebAssets(
        dir,
        () => {
          assert.equal(JSON.parse(readFileSync(lock, 'utf8')).pid, process.pid);
          build();
          stop.abort();
        },
        stop.signal,
      ),
      { name: 'AbortError' },
    );
    if (prior) assert.deepEqual(receipt(), prior);
    else assert.throws(receipt, { code: 'ENOENT' });
    assert.equal(existsSync(lock), false);
    let retries = 0;
    await prepareWebAssets(dir, () => {
      retries++;
      build();
    });
    assert.equal(retries, 1);
    assert.ok(receipt().generation);
    assert.notEqual(receipt().generation, prior?.generation);
    assert.equal(readFileSync(join(dir, 'target/web/reader.html'), 'utf8'), 'new input');
  }
});

test('synchronous verify waits for a Dev writer and rechecks after publication or cancellation', async (t) => {
  for (const cancel of [false, true]) {
    const { dir, lock, build, builds, startPeer } = writerFixture(t);
    const stop = new AbortController();
    let exited;
    const dev = prepareWebAssets(
      dir,
      async () => {
        const owner = readFileSync(lock, 'utf8');
        const waiter = startPeer(String.raw`
          const wait = Atomics.wait;
          Atomics.wait = (...args) => {
            Atomics.wait = wait;
            fs.writeSync(1, 'waiting\n');
            return wait(...args);
          };
          const verified = prepareWebBuild();
          assert.deepEqual(verified, JSON.parse(fs.readFileSync('target/verified-web.json', 'utf8')));
        `);
        exited = once(waiter, 'close');
        t.after(() => exited);
        const marker = await Promise.race([
          once(waiter.stdout, 'data').then(([bytes]) => bytes.toString()),
          exited.then(([code, signal]) => `waiter exited before waiting: ${code ?? signal}`),
        ]);
        assert.equal(marker, 'waiting\n');
        assert.equal(readFileSync(lock, 'utf8'), owner);
        build();
        if (cancel) stop.abort();
      },
      stop.signal,
    );
    if (cancel) await assert.rejects(dev, { name: 'AbortError' });
    else await dev;
    assert.deepEqual(await exited, [0, null]);
    assert.equal(builds().filter((line) => line === 'npm run build:web').length, cancel ? 2 : 1);
    assert.equal(existsSync(lock), false);
  }
});

test('only settings Markdown participates in packaged web input identity', async (t) => {
  const { dir, runPeer, builds, receipt } = writerFixture(t);
  const files = ['settings/guide.md', 'settings/nested/guide.md', 'reader/guide.md'];
  for (const file of files) {
    const path = join(dir, 'ui', file);
    mkdirSync(dirname(path), { recursive: true });
    writeFileSync(path, 'old');
  }
  const verify = () => runPeer('prepareWebBuild();');
  verify();
  for (const file of files) {
    const old = receipt();
    const calls = builds().length;
    writeFileSync(join(dir, 'ui', file), 'new');
    verify();
    const next = receipt();
    if (file.startsWith('settings/')) {
      assert.notEqual(next.source, old.source, file);
      assert.notEqual(next.generation, old.generation);
      assert.equal(builds().length, calls + 1);
    } else {
      assert.deepEqual(next, old);
      assert.equal(builds().length, calls);
    }
    assert.equal(next.output, old.output, 'fixture compiler emits the same bytes');
    await prepareWebAssets(dir, () => assert.fail('unchanged Markdown caused another build'));
    assert.deepEqual(receipt(), next);
  }
});

test('stale web leases recover without replacing a winning live Dev writer', async (t) => {
  for (const contender of [false, true]) {
    const { dir, lock, build, builds, receipt, runPeer } = writerFixture(t);
    // Exit inside the acquired writer's callback, leaving a real stale lease.
    runPeer(
      'await prepareDevWebBuild(() => process.exit(0)); throw Error("expected a cold build");',
    );
    const dead = JSON.parse(readFileSync(lock, 'utf8'));
    assert.equal(dead.kind, 'web-build');
    assert.notEqual(dead.pid, process.pid);
    if (contender) {
      runPeer(`
        const link = fs.linkSync;
        const restore = () => {
          fs.linkSync = link;
          syncBuiltinESMExports();
        };
        const finish = Promise.withResolvers();
        const stop = new AbortController();
        let winner, record;
        // Publish a real Dev lease after recovery unlinks the dead owner's file and
        // immediately before the recovering writer attempts its exclusive link.
        fs.linkSync = (from, to) => {
          if (to === lock && fs.existsSync(lock + '.recovery') && !fs.existsSync(lock)) {
            restore();
            winner = prepareDevWebBuild(() => {
              record = fs.readFileSync(lock, 'utf8');
              return finish.promise;
            }, stop.signal);
          }
          return link(from, to);
        };
        syncBuiltinESMExports();
        try {
          assert.throws(() => prepareWebBuild(), /不能同步等待本进程的异步网页构建/);
          assert.equal(JSON.parse(record).pid, process.pid);
          assert.equal(fs.readFileSync(lock, 'utf8'), record);
          assert.equal(fs.existsSync(lock + '.recovery'), false);
        } finally {
          restore();
          stop.abort();
          finish.resolve();
          if (winner) await assert.rejects(winner, { name: 'AbortError' });
        }
      `);
      assert.equal(existsSync(lock), false, 'winner released its own lease');
      assert.throws(receipt, { code: 'ENOENT' });
    }
    await prepareWebAssets(dir, () => {
      const owner = JSON.parse(readFileSync(lock, 'utf8'));
      assert.equal(owner.pid, process.pid);
      assert.equal(owner.worktree, dead.worktree);
      assert.notEqual(owner.nonce, dead.nonce);
      build();
    });
    assert.ok(receipt().generation);
    assert.deepEqual(builds(), ['npm run build:web']);
    assert.equal(existsSync(lock), false);
    assert.equal(existsSync(lock + '.recovery'), false);
  }
});

test('unknown or damaged web writer records are preserved', async (t) => {
  const { dir } = buildFixture(t);
  const target = join(dir, 'target'),
    lock = join(target, 'web-build.lock');
  mkdirSync(target);
  const dead = Number(
    spawnSync(process.execPath, ['-p', 'process.pid'], { encoding: 'utf8' }).stdout,
  );
  const owned = {
    pid: dead,
    kind: 'web-build',
    worktree: dir,
    nonce: '7e27c2d3-66a8-4a20-98a2-8ec4f9aad9c6',
  };
  for (const text of [
    '{',
    'null',
    JSON.stringify({ pid: dead }),
    JSON.stringify({ ...owned, worktree: dir + '/different' }),
    JSON.stringify({ ...owned, pid: -1 }),
    JSON.stringify({ ...owned, nonce: 'damaged' }),
  ]) {
    writeFileSync(lock, text);
    await assert.rejects(
      prepareWebAssets(dir, () => assert.fail('foreign record was cleared')),
      /未自动清理|保留锁/,
    );
    assert.equal(readFileSync(lock, 'utf8'), text);
  }
});

test('verification strips inherited runtime and Dev session env vars while keeping test flags', async () => {
  const { isolatedEnvironment } = await import('../scripts/verify.mjs');
  const privateKeys = [
    'PALBOO_DEV_ASSETS',
    'CODEX_BUDDY_DEV_ASSETS',
    'PALBOO_DEV_SETTINGS',
    'CODEX_BUDDY_DEV_SETTINGS',
    'PALBOO_DEV_CODEX_HOST_OWNER',
    'PALBOO_HOME',
    'CODEX_BUDDY_HOME',
    'PALBOO_LAUNCHER_HOME',
    'CODEX_BUDDY_LAUNCHER_HOME',
    'PALBOO_STARTUP_PROGRESS',
    'CODEX_BUDDY_STARTUP_PROGRESS',
    'PALBOO_START_DISCONNECTED',
  ];
  const allowed = {
    PATH: '/usr/bin',
    PALBOO_NATIVE_LAUNCHER_TEST: '0',
    PALBOO_TEST_BINARY: '/tmp/target/release/palboo',
    PALBOO_TEST_WEB_DIR: '/tmp/target/web',
  };
  for (let mask = 0; mask < 1 << privateKeys.length; mask++) {
    const selected = privateKeys.filter((_, i) => mask & (1 << i));
    const env = Object.freeze({
      ...allowed,
      ...Object.fromEntries(selected.map((key) => [key, 'fixture'])),
    });
    assert.deepEqual(isolatedEnvironment(env), allowed, String(mask));
  }
});

test('successful compiler exit cannot certify any missing web entry or its dependent binaries', (t) => {
  const { dir, run, builds } = buildFixture(t);
  for (const entry of ['index', 'board', 'feature', 'reader']) {
    rmSync(join(dir, 'target'), { recursive: true, force: true });
    const result = run({ OMIT_ENTRY: entry });
    assert.notEqual(result.status, 0, entry);
    assert.throws(() => readFileSync(join(dir, 'target/verified-web.json')), { code: 'ENOENT' });
    assert.ok(!builds().some((line) => line.startsWith('cargo build')), entry);
  }
  assert.equal(run().status, 0, 'subsequent complete build recovers');
});

test('full CLI reports all independent results after failure and never reuses a suite result', (t) => {
  const { dir } = buildFixture(t);
  const suites = [
    'workbench',
    'model-control-host',
    'features-e2e',
    'feature-views',
    'e2e',
    'lifecycle-test',
    'model-control-e2e',
    'board',
    'config-cli',
    'backup-e2e',
    'chat-git-route',
    'web-library',
    'native-check',
  ];
  for (const name of suites)
    writeFileSync(
      join(dir, 'tests', name + '.mjs'),
      `
    import assert from 'node:assert/strict'; import fs from 'node:fs';
    assert.equal(process.env.WORKBENCH_CASE,undefined);
    const name=${JSON.stringify(name)};
    if(name==='workbench') assert.ok(Number(process.env.PALBOO_WORKBENCH_WORKERS) >= 1 && Number(process.env.PALBOO_WORKBENCH_WORKERS) <= 6);
    assert.equal(process.env.CARGO_BUILD_JOBS,'1');
    const release=['e2e','lifecycle-test','model-control-e2e','board','config-cli','backup-e2e','chat-git-route','web-library','native-check'].includes(name);
    assert.equal(process.env.PALBOO_TEST_BINARY,release?process.cwd()+'/target/release/palboo':undefined);
    if(name==='web-library' && process.env.MUTATE) {
      for(let i=0; i<500; i++){
        if(fs.existsSync('target/node-calls') && fs.readFileSync('target/node-calls','utf8').trim().split('\\n').length===4)break;
        await new Promise(resolve=>setTimeout(resolve,10));
      }
      assert.equal(fs.readFileSync('target/node-calls','utf8').trim().split('\\n').length,4);
      const file={source:'ui/entry.js',web:'target/web/index.html',release:'target/release/palboo'}[process.env.MUTATE];
      fs.appendFileSync(file,'changed');
    }
    fs.appendFileSync('target/suite-calls',${JSON.stringify(name + '\n')});
  `,
    );
  // Include a browser-free file and an unknown file to exercise the conservative fallback.
  for (const name of [
    'brand.test.mjs',
    'app-mode.test.mjs',
    'cdp-ownership.test.mjs',
    'new.test.mjs',
  ])
    writeFileSync(
      join(dir, 'tests', name),
      `import fs from 'node:fs';import assert from 'node:assert/strict';
       assert.equal(Boolean(process.env.PALBOO_TEST_WEB_DIR), ${JSON.stringify(name !== 'brand.test.mjs')});
       fs.mkdirSync('target',{recursive:true});fs.appendFileSync('target/node-calls',${JSON.stringify(name + '\n')});`,
    );
  const invoke = (args, extra) =>
    spawnSync(process.execPath, ['scripts/verify.mjs', ...args], {
      cwd: dir,
      encoding: 'utf8',
      env: {
        ...process.env,
        PATH: join(dir, 'bin') + ':' + process.env.PATH,
        WORKBENCH_CASE: 'one case',
        PALBOO_WORKBENCH_WORKERS: '99',
        CARGO_BUILD_JOBS: '1',
        ...extra,
      },
    });
  const read = () => JSON.parse(readFileSync(join(dir, 'target/reports/verify.json'), 'utf8'));
  const failed = invoke(['--native'], { FAIL_FORMAT: '1' });
  assert.equal(failed.status, 1, failed.stderr);
  const first = read();
  assert.equal(first.passed, false);
  assert.equal(first.steps.find((s) => s.id === 'format').exitCode, 37);
  assert.deepEqual(
    first.steps.filter((s) => !s.passed).map((s) => s.id),
    ['format'],
  );
  assert.equal(first.native, 'full');
  assert.equal(first.steps.length, 25);
  assert.equal(
    first.steps.find((s) => s.id === 'workbench').browserSlots,
    first.budget.browserSlots === 4 ? 3 : first.budget.browserSlots,
  );
  assert.equal(invoke(['--native-appearance'], {}).status, 0);
  const second = read();
  assert.equal(second.passed, true);
  assert.equal(second.native, 'appearance');
  assert.notEqual(second.runId, first.runId);
  assert.deepEqual(
    JSON.parse(readFileSync(join(dir, 'target/reports/verify', first.runId, 'report.json'))),
    first,
  );
  const calls = readFileSync(join(dir, 'target/suite-calls'), 'utf8').trim().split('\n');
  for (const name of suites) assert.equal(calls.filter((n) => n === name).length, 2, name);
  const nodeCalls = readFileSync(join(dir, 'target/node-calls'), 'utf8').trim().split('\n').sort();
  assert.deepEqual(nodeCalls, [
    'app-mode.test.mjs',
    'app-mode.test.mjs',
    'brand.test.mjs',
    'brand.test.mjs',
    'cdp-ownership.test.mjs',
    'cdp-ownership.test.mjs',
    'new.test.mjs',
    'new.test.mjs',
  ]);
  assert.ok(!verificationPlan('not-run').some((g) => g.id === 'native'));
  const childCalls = readFileSync(join(dir, 'target/calls.txt'), 'utf8').trim().split('\n');
  for (const cmd of [
    'npm run format:check',
    'cargo fmt --check',
    'npm run audit:source',
    'python3 -B -m unittest discover -s tests -p test_agent*.py',
    'npm run typecheck',
    'cargo clippy --locked -- -D warnings',
    'cargo test --locked',
  ])
    assert.equal(childCalls.filter((value) => value === cmd).length, 2, cmd);
  for (const cmd of [
    'npm run build:web:assets',
    'cargo build --locked',
    'cargo build --locked --release',
  ])
    assert.equal(childCalls.filter((value) => value === cmd).length, 1, cmd);
  for (const [key, message] of Object.entries({
    source: 'inputs changed',
    web: 'web output changed',
    release: 'release binary changed',
  })) {
    rmSync(join(dir, 'target/node-calls'));
    assert.equal(invoke(['--native'], { MUTATE: key }).status, 1, key);
    const result = read();
    assert.ok(
      result.steps.every((step) => step.passed),
      key,
    );
    assert.equal(result.passed, false);
    assert.match(result.validationError, new RegExp(message));
  }
  // The audit rejects this fixture link. A missing web entry separately blocks its consumers.
  symlinkSync('ui/entry.js', join(dir, 'invalid-source-link'));
  rmSync(join(dir, 'target/web'), { recursive: true });
  assert.equal(invoke(['--native'], { OMIT_ENTRY: 'reader' }).status, 1);
  const partial = read();
  assert.equal(partial.passed, false);
  assert.match(partial.validationError, /Cannot attest verification inputs/);
  assert.deepEqual(
    partial.steps
      .filter((s) => s.passed)
      .map((s) => s.id)
      .sort(),
    ['audit', 'format', 'model-host', 'node-cpu', 'python', 'rustfmt', 'workbench'],
  );
  assert.deepEqual(
    partial.steps.filter((s) => s.status === 'failed').map((s) => s.id),
    ['web'],
  );
  assert.equal(partial.steps.filter((s) => s.status === 'blocked').length, 17);
  assert.equal(partial.native, 'not-run');
});

test('bounded scheduler runs exactly the reachable successful prerequisites and independent failures', async () => {
  const ids = ['a', 'b', 'c'];
  for (let edges = 0; edges < 8; edges++)
    for (let fail = 0; fail < 8; fail++)
      for (const limit of [1, 2, 3])
        for (const reverse of [false, true])
          for (const resource of ['cargo', 'exclusive']) {
            const plan = ids.map((id, i) => ({
              id,
              command: id,
              resource: i === 1 ? undefined : resource,
              needs: [],
            }));
            for (const [bit, [src, dst]] of [
              [0, 1],
              [0, 2],
              [1, 2],
            ].entries())
              if (edges & (1 << bit)) plan[dst].needs.push(ids[src]);
            const expected = {};
            for (const [i, gate] of plan.entries())
              expected[gate.id] = gate.needs.some((id) => expected[id] !== 'passed')
                ? 'blocked'
                : fail & (1 << i)
                  ? 'failed'
                  : 'passed';
            const running = new Map(),
              started = new Set(),
              complete = new Set();
            const steps = await runPlan(reverse ? [...plan].reverse() : plan, {
              limit,
              execute: async (gate) => {
                assert.ok(!started.has(gate.id));
                started.add(gate.id);
                assert.ok(gate.needs.every((id) => complete.has(id)));
                assert.ok(running.size < limit);
                assert.ok(![...running.values()].includes('exclusive'));
                if (gate.resource === 'exclusive') assert.equal(running.size, 0);
                if (gate.resource) assert.ok(![...running.values()].includes(gate.resource));
                running.set(gate.id, gate.resource);
                await new Promise((resolve) => setImmediate(resolve));
                running.delete(gate.id);
                if (fail & (1 << ids.indexOf(gate.id))) throw Error('fixture failure');
                complete.add(gate.id);
              },
            });
            for (const step of steps.filter((s) => s.status === 'failed'))
              assert.equal(step.error, 'fixture failure');
            assert.deepEqual(
              Object.fromEntries(steps.map((s) => [s.id, s.status])),
              expected,
              JSON.stringify({ edges, fail, limit, reverse, resource }),
            );
            assert.deepEqual(
              [...started].sort(),
              ids.filter((id) => expected[id] !== 'blocked'),
            );
          }
});

test('browser admission limits nested suite fan-out and releases every reservation after failure', async () => {
  for (const cpus of [1, 2, 4, 8, 10, 12, 32]) {
    for (const gib of [2, 4, 8, 12, 16, 20, 24, 64]) {
      const budget = verificationBudget(cpus, gib * 1024 ** 3);
      const plan = verificationPlan('full', budget);
      const byId = new Map(plan.map((gate) => [gate.id, gate]));
      const slots = (id) => byId.get(id).browserSlots;
      assert.equal(slots('workbench'), budget.browserSlots === 4 ? 3 : budget.browserSlots);
      assert.equal(slots('model-host'), Math.min(4, budget.browserSlots));
      if (budget.browserSlots < 4) assert.equal(byId.get('model-host').resource, 'exclusive');
      assert.equal(slots('rust-tests'), 1);
      assert.equal(byId.get('rust-tests').resource, 'cargo');
      assert.equal(slots('node-cpu'), 0);
      assert.deepEqual(byId.get('node-cpu').needs, []);
      assert.equal(slots('node-debug'), 0);
      assert.deepEqual(byId.get('node-debug').needs, ['debug']);
      assert.equal(byId.get('node-debug').resource, undefined);
      assert.equal(slots('lifecycle'), 0);
      assert.deepEqual(byId.get('lifecycle').needs, ['release']);
      assert.equal(byId.get('lifecycle').resource, 'desktop');
      assert.ok(slots('node') >= 1 && slots('node') <= 4);
      assert.equal(byId.get('node').timeoutMs, 20 * 60_000);
      assert.ok(plan.every((gate) => gate.id === 'node' || gate.timeoutMs === undefined));
      for (const gate of plan) {
        const env = gateEnvironment(gate, budget, Object.freeze({ RUST_TEST_THREADS: '1' }));
        assert.equal(Number(env.CARGO_BUILD_JOBS), budget.compilerJobs);
        assert.equal(env.RUST_TEST_THREADS, '1');
        if (gate.id === 'workbench')
          assert.equal(Number(env.PALBOO_WORKBENCH_WORKERS), slots(gate.id));
        if (['node-cpu', 'node-debug'].includes(gate.id))
          assert.equal(env.PALBOO_NODE_WORKERS, '1');
        if (gate.id === 'node') assert.equal(Number(env.PALBOO_NODE_WORKERS), slots(gate.id));
      }
      for (const failing of ['workbench', 'node', 'model-host']) {
        let used = 0;
        const steps = await runPlan(plan, {
          ...budget,
          execute: async (gate) => {
            used += gate.browserSlots;
            assert.ok(
              used <= budget.browserSlots,
              JSON.stringify({ cpus, gib, gate: gate.id, used }),
            );
            await new Promise((resolve) => setImmediate(resolve));
            used -= gate.browserSlots;
            if (gate.id === failing) throw Error('case failure');
          },
        });
        assert.equal(used, 0);
        assert.deepEqual(
          steps.filter((s) => !s.passed).map((s) => [s.id, s.error]),
          [[failing, 'case failure']],
        );
      }
    }
  }
  assert.deepEqual(verificationBudget(10, 16 * 1024 ** 3), {
    limit: 4,
    browserSlots: 4,
    compilerJobs: 4,
  });
  assert.deepEqual(verificationBudget(3, 7 * 1024 ** 3), {
    limit: 1,
    browserSlots: 1,
    compilerJobs: 3,
  });
  assert.deepEqual(verificationBudget(1, 2 * 1024 ** 3), {
    limit: 1,
    browserSlots: 1,
    compilerJobs: 1,
  });
  assert.deepEqual(verificationBudget(8, 7 * 1024 ** 3), {
    limit: 1,
    browserSlots: 1,
    compilerJobs: 4,
  });
});

test('scoped verification plans partition all 24 gates with zero gaps and self-contained dependencies', (t) => {
  const budget = verificationBudget(3, 7 * 1024 ** 3);
  const all = verificationPlan('not-run', budget, 'all');
  const linux = verificationPlan('not-run', budget, 'linux-static');
  const macos = verificationPlan('not-run', budget, 'macos');
  const ids = (plan) => plan.map((gate) => gate.id).sort();
  assert.equal(all.length, 24);
  assert.deepEqual(ids(linux), ['audit', 'feature-views', 'format', 'model-host', 'python', 'web']);
  assert.deepEqual(ids(macos), [
    'backup',
    'board',
    'clippy',
    'config',
    'debug',
    'e2e',
    'features',
    'git',
    'library',
    'lifecycle',
    'model',
    'node-cpu',
    'node-debug',
    'release',
    'rust-tests',
    'rustfmt',
    'web',
  ]);
  for (const plan of [linux, macos]) {
    const present = new Set(ids(plan));
    for (const gate of plan)
      for (const dep of gate.needs || [])
        assert.ok(present.has(dep), `${gate.id} requires ${dep} within its scope`);
  }
  const union = [...new Set([...ids(linux), 'workbench', 'node', ...ids(macos)])].sort();
  assert.deepEqual(union, ids(all));
  assert.ok(verificationPlan('full', budget, 'macos').some((gate) => gate.id === 'native'));
  assert.throws(() => verificationPlan('not-run', budget, 'invalid'), /Invalid verification scope/);

  const { dir } = buildFixture(t);
  for (const name of ['feature-views', 'model-control-host'])
    writeFileSync(join(dir, 'tests', name + '.mjs'), 'export {};\n');
  const invoke = (args) =>
    spawnSync(process.execPath, ['scripts/verify.mjs', ...args], {
      cwd: dir,
      encoding: 'utf8',
      env: { ...process.env, PATH: join(dir, 'bin') + ':' + process.env.PATH },
    });
  const ok = invoke(['--scope=linux-static']);
  assert.equal(ok.status, 0, ok.stderr);
  const report = JSON.parse(readFileSync(join(dir, 'target/reports/verify.json'), 'utf8'));
  assert.equal(report.passed, true);
  assert.equal(report.scope, 'linux-static');
  assert.equal(report.steps.length, 6);
  assert.deepEqual(ids(report.steps), ids(linux));
  for (const bad of [
    ['--scope=nope'],
    ['--scope=linux-static', '--native'],
    ['--scope=linux-static', '--scope=macos'],
    ['--unknown'],
  ]) {
    const result = invoke(bad);
    assert.notEqual(result.status, 0, JSON.stringify(bad));
  }
});

test('test-node --shard partitions sorted --browser-tests files into disjoint exhaustive shards', (t) => {
  const { dir } = buildFixture(t);
  const browserFiles = Array.from({ length: 7 }, (_, i) => `b-${i}.test.mjs`).sort();
  for (const name of [
    ...browserFiles,
    'brand.test.mjs',
    'app-mode.test.mjs',
    'reminders-sync.test.mjs',
  ]) {
    writeFileSync(
      join(dir, 'tests', name),
      `import fs from 'node:fs'; fs.appendFileSync('target/shard-run', ${JSON.stringify(name + '\n')});`,
    );
  }
  const runShard = (args) => {
    const log = join(dir, 'target/shard-run');
    rmSync(log, { force: true });
    const result = spawnSync(process.execPath, ['scripts/test-node.mjs', ...args], {
      cwd: dir,
      encoding: 'utf8',
      env: { ...process.env, PATH: join(dir, 'bin') + ':' + process.env.PATH },
    });
    const ran = existsSync(log) ? readFileSync(log, 'utf8').trim().split('\n').filter(Boolean) : [];
    return { result, ran };
  };
  const shards = ['1/3', '2/3', '3/3'].map((spec) => {
    const { result, ran } = runShard(['--browser-tests', `--shard=${spec}`]);
    assert.equal(result.status, 0, result.stderr);
    const index = Number(spec.split('/')[0]);
    const expected = browserFiles.filter((_, i) => i % 3 === index - 1);
    assert.deepEqual(ran.sort(), expected, spec);
    return ran;
  });
  const combined = shards.flat();
  assert.equal(combined.length, new Set(combined).size, 'shards must be disjoint');
  assert.deepEqual(combined.sort(), browserFiles, 'union must equal full browser-tests list');
  const reversed = runShard(['--shard=1/3', '--browser-tests']);
  assert.equal(reversed.result.status, 0, reversed.result.stderr);
  assert.deepEqual(reversed.ran.sort(), shards[0].slice().sort());
  for (const invalid of [
    ['--browser-tests', '--shard=0/3'],
    ['--browser-tests', '--shard=4/3'],
    ['--browser-tests', '--shard=1/0'],
    ['--browser-tests', '--shard=-1/3'],
    ['--browser-tests', '--shard=1.5/3'],
    ['--browser-tests', '--shard=abc'],
    ['--browser-tests', '--shard=1/2', '--shard=2/2'],
    ['--browser-tests', '--shard=10/10'],
  ]) {
    const { result } = runShard(invalid);
    assert.notEqual(result.status, 0, JSON.stringify(invalid));
  }
});

test('selectShardFiles balances shards with deterministic LPT, includes unknown files, and handles missing timings', () => {
  // Heavy files sort to indices 0, 3, 6 where round-robin would stack all 3 into shard 1/3.
  const files = [
    'a-heavy.test.mjs',
    'b-small.test.mjs',
    'c-small.test.mjs',
    'd-heavy.test.mjs',
    'e-small.test.mjs',
    'f-small.test.mjs',
    'g-heavy.test.mjs',
    'h-small.test.mjs',
    'i-small.test.mjs',
  ];
  const timings = {
    'a-heavy.test.mjs': 30,
    'd-heavy.test.mjs': 30,
    'g-heavy.test.mjs': 30,
    'b-small.test.mjs': 2,
    'c-small.test.mjs': 2,
    'e-small.test.mjs': 2,
    'f-small.test.mjs': 2,
    'h-small.test.mjs': 2,
    'i-small.test.mjs': 2,
  };
  const shardLoad = (list, map) => list.reduce((sum, f) => sum + (map[f] ?? 0), 0);
  const rrMax = Math.max(
    ...[1, 2, 3].map((i) =>
      shardLoad(
        [...files].sort().filter((_, idx) => idx % 3 === i - 1),
        timings,
      ),
    ),
  );
  const lptShards = [1, 2, 3].map((index) => selectShardFiles(files, { index, total: 3 }, timings));
  const lptMax = Math.max(...lptShards.map((list) => shardLoad(list, timings)));
  assert.equal(rrMax, 90, 'round-robin should be heavily skewed on this fixture');
  assert.equal(lptMax, 34, 'LPT should spread the three 30s files across distinct shards');
  assert.deepEqual(lptShards.flat().sort(), [...files].sort());
  assert.equal(lptShards.flat().length, new Set(lptShards.flat()).size);

  // Determinism & tie-breaking: descending weight, ascending name, lowest load, lowest shard index.
  assert.deepEqual(
    [1, 2].map((index) =>
      selectShardFiles(
        ['c.test.mjs', 'a.test.mjs', 'b.test.mjs', 'd.test.mjs'],
        { index, total: 2 },
        {
          'd.test.mjs': 10,
          'c.test.mjs': 5,
          'b.test.mjs': 5,
          'a.test.mjs': 5,
        },
      ),
    ),
    [
      ['c.test.mjs', 'd.test.mjs'],
      ['a.test.mjs', 'b.test.mjs'],
    ],
  );

  // Unknown files get median weight (odd: 8; even: (2 + 10) / 2 = 6) and stay in exactly one shard.
  const oddTimings = { 'a.test.mjs': 2, 'b.test.mjs': 8, 'c.test.mjs': 20 };
  const oddShards = [1, 2].map((index) =>
    selectShardFiles(
      ['a.test.mjs', 'b.test.mjs', 'c.test.mjs', 'new.test.mjs'],
      { index, total: 2 },
      oddTimings,
    ),
  );
  assert.deepEqual(oddShards, [['c.test.mjs'], ['a.test.mjs', 'b.test.mjs', 'new.test.mjs']]);
  const evenTimings = {
    'a.test.mjs': 2,
    'b.test.mjs': 10,
    'c.test.mjs': -5,
    'd.test.mjs': Number.NaN,
  };
  const evenShards = [1, 2].map((index) =>
    selectShardFiles(
      ['a.test.mjs', 'b.test.mjs', 'c.test.mjs', 'd.test.mjs', 'new.test.mjs'],
      { index, total: 2 },
      evenTimings,
    ),
  );
  assert.deepEqual(evenShards.flat().sort(), [
    'a.test.mjs',
    'b.test.mjs',
    'c.test.mjs',
    'd.test.mjs',
    'new.test.mjs',
  ]);
  assert.equal(evenShards.flat().length, 5);
  // With median 6 for c/d/new and weights 10 (b), 6 (c), 6 (d), 6 (new), 2 (a):
  // b(10)->0, c(6)->1, d(6)->1(12), new(6)->0(16), a(2)->1(14).
  assert.deepEqual(evenShards, [
    ['b.test.mjs', 'new.test.mjs'],
    ['a.test.mjs', 'c.test.mjs', 'd.test.mjs'],
  ]);

  // Missing or empty timings fall back to uniform 10.0s weight (identical to sorted round-robin).
  for (const fallback of [null, undefined, {}]) {
    for (const total of [1, 2, 3, 4]) {
      const shards = Array.from({ length: total }, (_, i) =>
        selectShardFiles(files, { index: i + 1, total }, fallback),
      );
      const expected = Array.from({ length: total }, (_, i) =>
        [...files].sort().filter((_, idx) => idx % total === i),
      );
      assert.deepEqual(shards, expected);
    }
  }

  assert.throws(() => selectShardFiles(files, { index: 0, total: 2 }, null), /Invalid shard/);
  assert.throws(() => selectShardFiles(files, { index: 3, total: 2 }, null), /Invalid shard/);
});

test('test-node --shard reads browser-test-timings.json and --write-timings records rounded sorted durations', (t) => {
  const { dir } = buildFixture(t);
  writeFileSync(
    join(dir, 'tests', 'z-fast.test.mjs'),
    "import test from 'node:test'; test('fast', () => {});\n",
  );
  writeFileSync(
    join(dir, 'tests', 'a-slow.test.mjs'),
    "import test from 'node:test'; import { setTimeout } from 'node:timers/promises'; test('slow', () => setTimeout(250));\n",
  );
  writeFileSync(
    join(dir, 'tests', 'ci-timings.test.mjs'),
    "import fs from 'node:fs'; fs.mkdirSync('target', { recursive: true }); fs.appendFileSync('target/cpu-ran', 'ci-timings\\n');\n",
  );
  const env = { ...process.env, PATH: join(dir, 'bin') + ':' + process.env.PATH };
  const runCli = (args) =>
    spawnSync(process.execPath, ['scripts/test-node.mjs', ...args], {
      cwd: dir,
      encoding: 'utf8',
      env,
    });

  // ci-timings.test.mjs belongs to --cpu-tests, not --browser-tests.
  const cpu = runCli(['--cpu-tests']);
  assert.equal(cpu.status, 0, cpu.stderr);
  assert.equal(readFileSync(join(dir, 'target/cpu-ran'), 'utf8'), 'ci-timings\n');

  // Invalid combinations rejected.
  assert.notEqual(runCli(['--write-timings']).status, 0);
  assert.notEqual(runCli(['--cpu-tests', '--write-timings']).status, 0);
  assert.notEqual(runCli(['--browser-tests', '--shard=1/2', '--write-timings']).status, 0);

  // --write-timings writes sorted rounded durations for --browser-tests only.
  const written = runCli(['--browser-tests', '--write-timings']);
  assert.equal(written.status, 0, written.stderr);
  const snapshotPath = join(dir, 'tests', 'browser-test-timings.json');
  const snapshot = JSON.parse(readFileSync(snapshotPath, 'utf8'));
  assert.deepEqual(Object.keys(snapshot), ['a-slow.test.mjs', 'z-fast.test.mjs']);
  for (const value of Object.values(snapshot)) {
    assert.equal(typeof value, 'number');
    assert.equal(value, Math.round(value * 10) / 10);
  }
  assert.ok(snapshot['a-slow.test.mjs'] >= 0.2, JSON.stringify(snapshot));

  // Verify CLI consumes tests/browser-test-timings.json using LPT.
  const skewed = {
    'h1.test.mjs': 40,
    'h2.test.mjs': 40,
    'h3.test.mjs': 40,
    's1.test.mjs': 1,
    's2.test.mjs': 1,
    's3.test.mjs': 1,
  };
  for (const name of Object.keys(skewed)) {
    writeFileSync(
      join(dir, 'tests', name),
      `import fs from 'node:fs'; fs.appendFileSync('target/lpt-run', ${JSON.stringify(name + '\n')});`,
    );
  }
  writeFileSync(
    join(dir, 'tests', 'unknown-new.test.mjs'),
    "import fs from 'node:fs'; fs.appendFileSync('target/lpt-run', 'unknown-new.test.mjs\\n');",
  );
  writeFileSync(snapshotPath, JSON.stringify(skewed, null, 2) + '\n');
  rmSync(join(dir, 'tests', 'a-slow.test.mjs'));
  rmSync(join(dir, 'tests', 'z-fast.test.mjs'));
  const allBrowser = [...Object.keys(skewed), 'unknown-new.test.mjs'].sort();
  const seen = [];
  for (const index of [1, 2, 3]) {
    const log = join(dir, 'target/lpt-run');
    rmSync(log, { force: true });
    const res = runCli(['--browser-tests', `--shard=${index}/3`]);
    assert.equal(res.status, 0, res.stderr);
    const ran = readFileSync(log, 'utf8').trim().split('\n').filter(Boolean).sort();
    assert.deepEqual(ran, selectShardFiles(allBrowser, { index, total: 3 }, skewed));
    seen.push(...ran);
  }
  assert.equal(seen.length, new Set(seen).size);
  assert.deepEqual(seen.sort(), allBrowser);
});

test('prepareWebBuild skips typecheck only when PALBOO_SKIP_WEB_TYPECHECK=1 and checkTypes is false', (t) => {
  const { dir, builds } = buildFixture(t);
  const runPrepare = (optionsLiteral, extraEnv = {}) =>
    spawnSync(
      process.execPath,
      [
        '--input-type=module',
        '-e',
        `import { prepareWebBuild } from './scripts/verify-artifacts.mjs'; prepareWebBuild(${optionsLiteral});`,
      ],
      {
        cwd: dir,
        encoding: 'utf8',
        env: { ...process.env, PATH: `${join(dir, 'bin')}:${process.env.PATH}`, ...extraEnv },
      },
    );
  const reset = () => {
    rmSync(join(dir, 'target'), { recursive: true, force: true });
  };

  // Default run stays strict (build:web includes tsc --noEmit).
  let res = runPrepare('');
  assert.equal(res.status, 0, res.stderr);
  assert.deepEqual(builds(), ['npm run build:web']);

  // PALBOO_SKIP_WEB_TYPECHECK=0 also stays strict.
  reset();
  res = runPrepare('', { PALBOO_SKIP_WEB_TYPECHECK: '0' });
  assert.equal(res.status, 0, res.stderr);
  assert.deepEqual(builds(), ['npm run build:web']);

  // PALBOO_SKIP_WEB_TYPECHECK=1 with checkTypes: false runs build:web:assets only.
  reset();
  res = runPrepare('', { PALBOO_SKIP_WEB_TYPECHECK: '1' });
  assert.equal(res.status, 0, res.stderr);
  assert.deepEqual(builds(), ['npm run build:web:assets']);

  // checkTypes: true always runs typecheck even when PALBOO_SKIP_WEB_TYPECHECK=1.
  reset();
  res = runPrepare('{ checkTypes: true }', { PALBOO_SKIP_WEB_TYPECHECK: '1' });
  assert.equal(res.status, 0, res.stderr);
  assert.deepEqual(builds(), ['npm run typecheck', 'npm run build:web:assets']);
});

test('standard headless acceptance can overlap lifecycle while native window owners stay serialized', async () => {
  for (const mode of ['not-run', 'appearance', 'full']) {
    const plan = verificationPlan(mode, { browserSlots: 4 });
    const gate = (id) => plan.find((item) => item.id === id);
    for (const [id, file] of [
      ['e2e', 'e2e'],
      ['model', 'model-control-e2e'],
    ]) {
      assert.deepEqual(gate(id).args, ['tests/' + file + '.mjs']);
      assert.deepEqual(gate(id).needs, ['release']);
      assert.equal(gate(id).browserSlots, 1);
    }
    assert.deepEqual(gate('features').args, ['tests/features-e2e.mjs']);
    assert.deepEqual(gate('features').needs, ['debug']);
    assert.equal(gate('features').browserSlots, 1);
    assert.equal(gate('lifecycle').browserSlots, 0);
    const headless = ['e2e', 'features', 'model'];
    const owners = ['lifecycle', ...(mode === 'not-run' ? [] : ['native'])];
    assert.equal(Boolean(gate('native')), mode !== 'not-run');
    const exclusiveNative = process.env.PALBOO_NATIVE_LAUNCHER_TEST === '1';
    for (const id of owners)
      assert.equal(gate(id).resource, id === 'native' && exclusiveNative ? 'exclusive' : 'desktop');

    // Admit each pair after its actual build prerequisites have completed.
    for (const first of [...owners, ...headless]) {
      for (const second of [...owners, ...headless].filter((id) => id !== first)) {
        const active = new Set();
        let overlapped = false;
        const pair = [gate('web'), gate('release'), gate('debug'), gate(first), gate(second)];
        const steps = await runPlan(pair, {
          limit: 4,
          browserSlots: 4,
          execute: async ({ id }) => {
            if (id !== first && id !== second) return;
            if (active.size) overlapped = true;
            active.add(id);
            await new Promise((resolve) => setImmediate(resolve));
            active.delete(id);
          },
        });
        assert.ok(steps.every((step) => step.passed));
        assert.equal(
          overlapped,
          (headless.includes(first) || headless.includes(second)) &&
            !(exclusiveNative && [first, second].includes('native')),
          [mode, first, second].join('/'),
        );
      }
    }
  }
});

test('stalled E2E diagnostics preserve the original failure and other observations', async (t) => {
  const messages = [];
  t.mock.method(console, 'error', (...parts) => messages.push(parts));
  const original = new Error('Popout did not become ready');
  const stuck = Promise.withResolvers();
  const signals = [];
  await reportFixtureFailure(
    original,
    {
      PANEL_STATE: (signal) => {
        signals.push(signal);
        return stuck.promise;
      },
      PAGE_ERRORS: (signal) => {
        signals.push(signal);
        return [];
      },
      SETTINGS_NAV: () => {
        throw new Error('page closed');
      },
      SKIPPED: false,
    },
    10,
  );
  assert.deepEqual(messages[0], [original]);
  assert.equal(signals[0], signals[1], 'both probes share the same deadline');
  assert.equal(signals[0].aborted, true);
  assert.deepEqual(messages.slice(1).sort(), [
    ['PAGE_ERRORS', []],
    ['PANEL_STATE', 'unavailable:', 'timed out'],
    ['SETTINGS_NAV', 'unavailable:', 'page closed'],
  ]);
  stuck.resolve('late panel state');
  await Promise.resolve();
  assert.equal(messages.length, 4);
});

test('only a still-running failed fixture browser receives a graceful signal after close stalls', async (t) => {
  t.mock.method(console, 'error', () => {});
  for (const [closes, exitCode, signalCode, expected] of [
    [true, null, null, []],
    [false, 0, null, []],
    [false, null, 'SIGTERM', []],
    [false, null, null, ['SIGTERM']],
  ]) {
    const sent = [];
    const server = {
      close: () => (closes ? Promise.resolve() : new Promise(() => {})),
      process: () => ({ exitCode, signalCode, kill: (signal) => sent.push(signal) }),
    };
    await closeFailedBrowser(server, 10);
    assert.deepEqual(sent, expected);
  }
});

test('concurrent Chromium fixtures read only the port bound in their own profile', async (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'palboo debug profiles '));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const endpoints = await Promise.all(
    ['first', 'second'].map(async (name) => {
      const listener = createServer();
      listener.listen(0, '127.0.0.1');
      await once(listener, 'listening');
      t.after(() => new Promise((resolve) => listener.close(resolve)));
      const profile = join(dir, name);
      mkdirSync(profile);
      const port = listener.address().port;
      writeFileSync(join(profile, 'DevToolsActivePort'), port + '\n/devtools/browser/' + name);
      return { name, profile, port };
    }),
  );
  // Playwright exposes the local child process; its documented spawnargs includes the profile.
  const child = (...args) => ({ process: () => ({ spawnargs: ['chromium', ...args] }) });
  assert.deepEqual(fixtureDebugArgs, [
    '--remote-debugging-address=127.0.0.1',
    '--remote-debugging-port=0',
  ]);
  const fixture = (profile) => child(...fixtureDebugArgs, '--user-data-dir=' + profile);
  const read = (profile) => fixtureDebugPort(fixture(profile));
  assert.notEqual(endpoints[0].port, endpoints[1].port);
  for (const { name, profile, port } of endpoints) {
    assert.equal(read(profile), port);
    assert.deepEqual(fixtureDebugEndpoint(fixture(profile)), {
      port,
      browserSocket: `ws://127.0.0.1:${port}/devtools/browser/${name}`,
    });
  }
  const profile = endpoints[0].profile;
  const arg = '--user-data-dir=' + profile;
  for (const args of [
    [],
    [arg],
    [...fixtureDebugArgs],
    [...fixtureDebugArgs, arg, arg],
    [...fixtureDebugArgs, '--user-data-dir=relative'],
  ])
    assert.throws(
      () => fixtureDebugPort(child(...args)),
      /Missing isolated Chromium debug profile/,
    );
  for (const receipt of [
    '',
    '0\n/devtools/browser/id',
    '65536\n/devtools/browser/id',
    '123\n',
    '123\n/devtools/page/id',
    '-5\n/devtools/browser/id',
  ]) {
    writeFileSync(join(profile, 'DevToolsActivePort'), receipt);
    assert.throws(() => read(profile), /Invalid Chromium debug port/);
    assert.equal(read(endpoints[1].profile), endpoints[1].port);
  }
  rmSync(join(profile, 'DevToolsActivePort'));
  assert.throws(() => read(profile), { code: 'ENOENT' });
});

test('feature copy uses browser permissions on the bundled shell and isolates a custom browser unless explicitly requested', async () => {
  const origin = 'http://127.0.0.1:1234';
  for (const executablePath of [undefined, '/custom/browser']) {
    for (const browserClipboard of [false, true]) {
      const browser = !executablePath || browserClipboard;
      const grants = [];
      function page() {
        const navigator = Object.create({
          get clipboard() {
            throw Error('attempted to access the underlying clipboard');
          },
        });
        return {
          navigator,
          context: () => ({ grantPermissions: (...args) => grants.push(args) }),
          addInitScript: (fn) => runInNewContext('(' + fn.toString() + ')()', { navigator }),
        };
      }
      const pages = [page(), page()];
      for (const p of pages)
        assert.equal(
          await prepareFixtureClipboard(p, origin, { executablePath, browserClipboard }),
          browser ? 'browser' : 'fixture-memory',
        );
      if (browser) {
        assert.deepEqual(
          grants,
          pages.map(() => [['clipboard-read', 'clipboard-write'], { origin }]),
        );
        assert.ok(pages.every((p) => !Object.hasOwn(p.navigator, 'clipboard')));
      } else {
        assert.deepEqual(grants, []);
        for (const text of ['保留换行。\n第二行', '', '最后一次复制']) {
          await pages[0].navigator.clipboard.writeText(text);
          assert.equal(await pages[0].navigator.clipboard.readText(), text);
          assert.equal(await pages[1].navigator.clipboard.readText(), '');
        }
      }
    }
  }
});
