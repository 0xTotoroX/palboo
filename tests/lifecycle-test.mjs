/*
 * [INPUT]: release 程序、安装器与独立临时数据目录。
 * [OUTPUT]: target/reports/lifecycle.json，记录启动器、安装、服务复用、升级及回滚验收结果；中断时回收测试后台。
 * [POS]: 进程生命周期测试入口，不使用真实聊天数据。
 * [PROTOCOL]: 变更时更新此头部，然后检查 AGENTS.md。
 */

import assert from 'node:assert/strict';
import { prepareTestBinary } from '../scripts/verify.mjs';
import { spawn, spawnSync, execFile } from 'node:child_process';
import { once } from 'node:events';
import { setTimeout as delay } from 'node:timers/promises';
import { promisify } from 'node:util';
import { createServer as createHttpServer } from 'node:http';
import { createServer } from 'node:net';
import { createHash } from 'node:crypto';
import { wsServer } from 'playwright-core/lib/utilsBundle';
import {
  mkdtempSync,
  mkdirSync,
  readFileSync,
  writeFileSync,
  rmSync,
  chmodSync,
  existsSync,
  lstatSync,
  realpathSync,
  copyFileSync,
  renameSync,
} from 'node:fs';
import { tmpdir, homedir } from 'node:os';
import { resolve, join } from 'node:path';
import { armLifecycleCleanup } from './lifecycle-cleanup.mjs';

const root = resolve(import.meta.dirname, '..');
const scratch = mkdtempSync(join(tmpdir(), 'companion-lifecycle-'));
process.env.PALBOO_LAUNCHER_HOME = join(scratch, 'launcher');
const binDir = join(scratch, 'bin');
const dataDir = join(scratch, 'data');
const appDir = join(scratch, 'Applications');
const binary = join(binDir, 'palboo');
// 所有测试子进程使用临时程序和 Codex 配置，避免连接日常宿主或改写插件市场。
const lifecycleEnv = {
  ...process.env,
  CODEX_HOME: join(scratch, 'codex'),
  PALBOO_DESKTOP_BIN: binary,
  CARGO_HOME: process.env.CARGO_HOME || join(homedir(), '.cargo'),
  RUSTUP_HOME: process.env.RUSTUP_HOME || join(homedir(), '.rustup'),
};
const artifact = prepareTestBinary('release');
const source = artifact.binary;
const hash = (path) => createHash('sha256').update(readFileSync(path)).digest('hex');
const checks = [];
const record = (text) => {
  checks.push(text);
  console.log(`PASS ${text}`);
};
function run(program, args, expected = 0) {
  const result = spawnSync(program, args, {
    cwd: tmpdir(),
    env: lifecycleEnv,
    encoding: 'utf8',
    timeout: args.includes(join(root, 'scripts/install.mjs')) ? 90000 : 25000,
  });
  if (result.error) throw result.error;
  assert.equal(result.status, expected, result.stderr || result.stdout);
  return result.stdout;
}
const cli = (args, expected = 0) => run(binary, ['--data-dir', dataDir, ...args], expected);
const runtime = () => JSON.parse(readFileSync(join(dataDir, 'runtime.json')));

const cleanup = await armLifecycleCleanup(source, dataDir, lifecycleEnv);
let blocker;
let completed = false;
try {
  run(process.execPath, [
    join(root, 'scripts/install.mjs'),
    '--skip-build',
    '--bin-dir',
    binDir,
    '--data-dir',
    dataDir,
    '--app-dir',
    appDir,
  ]);
  assert.equal(hash(binary), hash(source));
  record('异目录安装及单文件版本检查');
  run('/usr/bin/codesign', ['--verify', '--strict', join(appDir, 'Palboo.app')]);
  const appInfo = JSON.parse(
    run('/usr/bin/plutil', [
      '-convert',
      'json',
      '-o',
      '-',
      join(appDir, 'Palboo.app/Contents/Info.plist'),
    ]),
  );
  assert.equal(appInfo.LSUIElement, true);
  assert.equal(appInfo.CFBundleExecutable, 'PalbooLauncher');
  assert.equal(
    run(join(appDir, 'Palboo.app/Contents/MacOS/PalbooLauncher'), ['--check']).trim(),
    run(source, ['--version']).trim(),
  );
  assert.ok(existsSync(join(appDir, 'Palboo.app/Contents/Resources/manifest.json')));
  const decoded = join(scratch, 'installed.iconset');
  run('/usr/bin/iconutil', [
    '-c',
    'iconset',
    join(appDir, 'Palboo.app/Contents/Resources', appInfo.CFBundleIconFile),
    '-o',
    decoded,
  ]);
  for (const points of [16, 32, 128, 256, 512]) {
    for (const scale of [1, 2]) {
      const name = `icon_${points}x${points}${scale === 2 ? '@2x' : ''}.png`;
      const png = readFileSync(join(decoded, name));
      assert.equal(png.toString('ascii', 12, 16), 'IHDR', name);
      assert.equal(png.readUInt32BE(16), points * scale, name);
      assert.equal(png.readUInt32BE(20), points * scale, name);
    }
  }
  record('完整 App 启动器、签名、十种图标规格和包内主程序有效');
  const oldHost = join(scratch, 'old-host');
  const witness = join(scratch, 'old-host-called');
  writeFileSync(oldHost, '#!/bin/sh\ntouch "$PALBOO_TEST_HOST_WITNESS"\nexit 1\n', { mode: 0o700 });
  lifecycleEnv.PALBOO_TEST_HOST_WITNESS = witness;
  const history = join(dataDir, 'handoff', 'old.md');
  mkdirSync(join(dataDir, 'handoff'));
  writeFileSync(history, 'synthetic old conversation');
  const config = {
    codexHost: { enabled: true, executable: oldHost, startupUpdate: 'automatic', revision: 8 },
    cdpEndpoint: 'http://127.0.0.1:9',
    model: 'lifecycle-do-not-call',
    provider: 'codex',
  };
  writeFileSync(join(dataDir, 'config.json'), JSON.stringify(config));
  cli(['start', '--port', '0', '--no-open']);
  const first = runtime();
  assert.equal(first.nativeDesktop, true);
  for (const [method, route] of [
    ['GET', 'codex-host'],
    ['POST', 'codex-host'],
    ['GET', 'codex-host/agents'],
  ]) {
    const response = await fetch(`http://127.0.0.1:${first.port}/api/${route}`, {
      method,
      headers: { Authorization: `Bearer ${first.token}`, 'Content-Type': 'application/json' },
      body: method === 'POST' ? JSON.stringify({ op: 'start' }) : undefined,
    });
    assert.ok([404, 405].includes(response.status), method + ' ' + route);
  }
  cli(['codex-host-restart', '--lease', 'old'], 2);
  cli(['codex-host-session', '--request', 'old'], 2);
  const html = await (await fetch(`http://127.0.0.1:${first.port}/`)).text();
  assert.match(html, /assets\/index-.*\.js/);
  cli(['start', '--no-open']);
  assert.equal(runtime().pid, first.pid);
  assert.deepEqual(JSON.parse(readFileSync(join(dataDir, 'config.json'))), config);
  record('脱离源码目录提供内嵌网页、启动复用');
  const guardStart = Date.now();
  cli(['launch', '--app', binary, '--no-open'], 1);
  assert.ok(Date.now() - guardStart < 5000);
  assert.equal(runtime().pid, first.pid);
  assert.equal(JSON.parse(cli(['status'])).running, true);
  record('无连接的已有宿主立即提示，保留进程且不尝试第二次启动');
  {
    const before = hash(binary);
    cli(['update', '--from', source, '--sha256', '0'.repeat(64)], 1);
    assert.equal(hash(binary), before);
    assert.equal(runtime().pid, first.pid);
    record('错误 SHA 不覆盖程序或中断服务');
    cli(['update', '--from', source, '--sha256', hash(source)]);
    assert.notEqual(runtime().pid, first.pid);
    assert.deepEqual(JSON.parse(readFileSync(join(dataDir, 'config.json'))), config);
    assert.equal(JSON.parse(cli(['status'])).running, true);
    record('合法本地升级、服务恢复及配置保留');
    const broken = join(scratch, 'broken-companion');
    writeFileSync(
      broken,
      '#!/bin/sh\nif [ "$1" = "--version" ]; then echo "palboo 0.2.0"; exit 0; fi\nexit 3\n',
    );
    chmodSync(broken, 0o755);
    cli(['update', '--from', broken, '--sha256', hash(broken)], 1);
    assert.equal(hash(binary), before);
    assert.equal(JSON.parse(cli(['status'])).running, true);
    record('新版启动失败回滚并恢复服务');
  }
  run(process.execPath, [
    join(root, 'scripts/install.mjs'),
    '--skip-build',
    '--bin-dir',
    binDir,
    '--data-dir',
    dataDir,
    '--app-dir',
    appDir,
  ]);
  assert.equal(JSON.parse(cli(['status'])).running, true);
  assert.deepEqual(JSON.parse(readFileSync(join(dataDir, 'config.json'))), config);
  record('重复源码安装保留配置并恢复原端口服务');
  {
    let app = join(scratch, 'Portable Palboo.app');
    mkdirSync(join(app, 'Contents/MacOS'), { recursive: true });
    writeFileSync(
      join(app, 'Contents/Info.plist'),
      '<?xml version="1.0"?><plist version="1.0"><dict><key>CFBundleIdentifier</key><string>local.palboo.fixture</string></dict></plist>',
    );
    copyFileSync(source, join(app, 'Contents/MacOS/palboo'));
    const appCli = (args, expected = 0) =>
      run(join(app, 'Contents/MacOS/palboo'), ['--data-dir', dataDir, ...args], expected);
    const oldPid = runtime().pid;
    appCli(['start', '--port', '0', '--no-open']);
    assert.notEqual(runtime().pid, oldPid);
    assert.equal(
      realpathSync(runtime().executable),
      realpathSync(join(app, 'Contents/MacOS/palboo')),
    );
    const bundlePid = runtime().pid;
    appCli(['start', '--no-open']);
    assert.equal(runtime().pid, bundlePid);
    const bytesBefore = hash(join(app, 'Contents/MacOS/palboo'));
    appCli(['update', '--from', source, '--sha256', hash(source)], 1);
    assert.equal(runtime().pid, bundlePid);
    assert.equal(hash(join(app, 'Contents/MacOS/palboo')), bytesBefore);
    const moved = join(scratch, "Moved app's folder.app");
    renameSync(app, moved);
    app = moved;
    appCli(['start', '--port', '0', '--no-open']);
    assert.notEqual(runtime().pid, bundlePid);
    assert.equal(
      realpathSync(runtime().executable),
      realpathSync(join(app, 'Contents/MacOS/palboo')),
    );
    assert.deepEqual(JSON.parse(readFileSync(join(dataDir, 'config.json'))), config);
    const movedPid = runtime().pid;
    writeFileSync(
      join(dataDir, 'runtime.json'),
      JSON.stringify({ ...runtime(), version: '0.0.0-fixture' }),
    );
    appCli(['start', '--port', '0', '--no-open']);
    assert.notEqual(runtime().pid, movedPid);
    assert.equal(runtime().version, artifact.version.replace('palboo ', ''));
    const samePath = runtime();
    delete samePath.nativeDesktop;
    writeFileSync(join(dataDir, 'runtime.json'), JSON.stringify(samePath));
    appCli(['start', '--port', '0', '--no-open']);
    assert.notEqual(runtime().pid, samePath.pid);
    assert.equal(runtime().nativeDesktop, true);
    assert.equal(runtime().version, samePath.version);
    assert.equal(readFileSync(history, 'utf8'), 'synthetic old conversation');
    assert.equal(existsSync(witness), false);
    record('同版本旧后台按原数据目录交接，旧管理接口不可调用，保留会话记录');
    record('完整 App 接续外置 CLI、移动与版本升级后切换后台；拒绝单文件覆盖且保留配置');
  }
  cli(['stop']);
  assert.equal(JSON.parse(cli(['status'])).running, false);
  assert.equal(existsSync(join(dataDir, 'runtime.json')), false);
  // Cold starts read persisted layout independently of the currently mounted host.
  for (const ui of [
    { width: 510, height: 600, material: 'matte' },
    { layoutMode: 'workbench', dockWidth: 380, splitRatio: 0.6, dockOpen: true },
    { layoutMode: 'workbench', dockWidth: 300, splitRatio: 0.4, dockOpen: false },
  ]) {
    writeFileSync(join(dataDir, 'panel.json'), JSON.stringify({ ui }));
    let previousPid;
    for (let boot = 0; boot < 2; boot += 1) {
      cli(['start', '--port', '0', '--no-open']);
      const active = runtime();
      assert.notEqual(active.pid, previousPid);
      previousPid = active.pid;
      const response = await fetch(`http://127.0.0.1:${active.port}/api/appearance`, {
        headers: { Authorization: `Bearer ${active.token}` },
      });
      assert.equal(response.status, 200);
      const saved = await response.json();
      for (const [key, value] of Object.entries(ui)) assert.equal(saved.ui[key], value, key);
      assert.equal(saved.ui.layoutMode, ui.layoutMode || 'capsule');
      assert.equal(saved.detached, false);
      cli(['stop']);
      assert.equal(existsSync(join(dataDir, 'runtime.json')), false);
    }
  }
  record('正式程序冷启动保留旧胶囊偏好、工作台展开意图及独立宽度/比例');
  rmSync(join(dataDir, 'panel.json'), { force: true });
  // Exercise real Codex CLI and CDP catalog requests against local stalled fixtures.
  const asyncExec = promisify(execFile);
  let arrived;
  let cdpConnected;
  const modelServer = createHttpServer((req, res) => {
    if (req.url === '/arrived') {
      arrived?.();
      res.end('ok');
      return;
    }
    res.end(
      JSON.stringify([
        {
          type: 'page',
          id: 'codex-page',
          url: 'app://-/index.html',
          title: 'Codex',
          webSocketDebuggerUrl: `ws://127.0.0.1:${modelServer.address().port}/codex-page`,
        },
      ]),
    );
  });
  const modelSockets = new wsServer({ server: modelServer });
  modelSockets.on('connection', (socket) => {
    cdpConnected?.();
    socket.on('message', (raw) => {
      const msg = JSON.parse(String(raw));
      if (msg.method === 'Runtime.evaluate') {
        const expr = String(msg.params?.expression || '');
        if (expr.includes('codexCatalog(true)')) {
          arrived?.();
          return;
        }
        if (expr.includes('codexCatalog(false)')) {
          socket.send(
            JSON.stringify({
              id: msg.id,
              result: { result: { value: { models: [{ id: 'gpt-5.4' }] } } },
            }),
          );
          return;
        }
        socket.send(
          JSON.stringify({
            id: msg.id,
            result: { result: { value: { occupied: false, focused: true } } },
          }),
        );
        return;
      }
      socket.send(JSON.stringify({ id: msg.id, result: {} }));
    });
  });
  await new Promise((resolve) => modelServer.listen(0, '127.0.0.1', resolve));
  const cdpEndpoint = `http://127.0.0.1:${modelServer.address().port}`;
  const modelUrl = `${cdpEndpoint}/arrived`;
  const stalledCodex = join(scratch, 'stalled-codex');
  writeFileSync(
    stalledCodex,
    `#!${process.execPath}\nfetch(${JSON.stringify(modelUrl)}).catch(() => {});\nsetInterval(() => {}, 60000);\n`,
    { mode: 0o755 },
  );
  const modelEnv = {
    ...lifecycleEnv,
    PALBOO_CODEX_BIN: stalledCodex,
  };
  try {
    writeFileSync(
      join(dataDir, 'config.json'),
      JSON.stringify({
        ...config,
        cdpEndpoint,
        nextCodexModel: 'gpt-5.4',
      }),
    );
    for (const route of ['settings/test', 'settings/models']) {
      const connected = new Promise((resolve) => {
        cdpConnected = resolve;
      });
      await asyncExec(binary, ['--data-dir', dataDir, 'start', '--port', '0', '--no-open'], {
        env: modelEnv,
        timeout: 15000,
      });
      await Promise.race([connected, delay(5000)]);
      await delay(150);
      const active = runtime();
      let arrivalTimer;
      const received = new Promise((resolve, reject) => {
        arrived = () => {
          clearTimeout(arrivalTimer);
          resolve();
        };
        arrivalTimer = setTimeout(() => reject(new Error('Model fixture was not reached')), 5000);
      });
      const pending = fetch(`http://127.0.0.1:${active.port}/api/${route}`, {
        method: route.endsWith('/test') ? 'POST' : 'GET',
        headers: { Authorization: `Bearer ${active.token}` },
        signal: AbortSignal.timeout(12000),
      })
        .then(async (response) => ({ status: response.status, body: await response.json() }))
        .catch((error) => ({ error: error.message }));
      await received;
      const beforeStop = Date.now();
      await asyncExec(binary, ['--data-dir', dataDir, 'stop'], { env: modelEnv, timeout: 10000 });
      assert.ok(Date.now() - beforeStop < 5000, 'Stop must not wait for the model timeout');
      assert.equal(existsSync(join(dataDir, 'runtime.json')), false);
      const response = await pending;
      assert.equal(response.status, 400, JSON.stringify(response));
      assert.match(response.body.message, /请求已取消/);
    }
    record('模型测试与模型列表请求进行中仍可及时退出并取消请求');
  } finally {
    for (const socket of modelSockets.clients) socket.terminate();
    modelSockets.close();
    modelServer.closeAllConnections();
    await new Promise((resolve) => modelServer.close(resolve));
    writeFileSync(join(dataDir, 'config.json'), JSON.stringify(config));
  }
  async function checkMigration(legacyName) {
    const migrationHome = join(scratch, `migration-home-${legacyName}`);
    // A separate home has its own signing identities and installed application identity.
    const migrationAppDir = join(migrationHome, 'Applications');
    const migrationBinDir = join(migrationHome, 'bin');
    const legacyData = join(migrationHome, 'Library/Application Support', legacyName);
    const migratedData = join(migrationHome, 'Library/Application Support/palboo');
    mkdirSync(legacyData, { recursive: true });
    writeFileSync(join(legacyData, 'config.json'), JSON.stringify(config));
    writeFileSync(join(legacyData, 'secrets.json'), '{"apiKey":"fixture-only"}');
    const migrationEnv = {
      ...lifecycleEnv,
      HOME: migrationHome,
      PALBOO_LAUNCHER_HOME: join(migrationHome, 'launcher'),
    };
    delete migrationEnv.PALBOO_HOME;
    delete migrationEnv.CODEX_BUDDY_HOME;
    const install = () =>
      asyncExec(
        process.execPath,
        [
          join(root, 'scripts/install.mjs'),
          '--skip-build',
          '--bin-dir',
          migrationBinDir,
          '--app-dir',
          migrationAppDir,
        ],
        { cwd: root, env: migrationEnv, encoding: 'utf8', timeout: 90000 },
      );
    await install();
    assert.ok(lstatSync(legacyData).isSymbolicLink());
    assert.equal(realpathSync(legacyData), realpathSync(migratedData));
    assert.deepEqual(JSON.parse(readFileSync(join(migratedData, 'config.json'))), config);
    assert.equal(
      readFileSync(join(migratedData, 'secrets.json'), 'utf8'),
      '{"apiKey":"fixture-only"}',
    );
    await install();
    assert.equal(realpathSync(legacyData), realpathSync(migratedData));
    assert.equal(
      readFileSync(join(legacyData, 'secrets.json'), 'utf8'),
      '{"apiKey":"fixture-only"}',
    );
    record(`${legacyName} 默认目录迁移保留兼容链接，配置及密钥逐字保留，重复安装幂等`);
    const conflict = join(
      migrationHome,
      'Library/Application Support',
      legacyName === 'codex-buddy' ? 'codex-companion' : 'codex-buddy',
    );
    mkdirSync(conflict);
    writeFileSync(join(conflict, 'config.json'), '{"unrelated":"keep"}');
    await assert.rejects(install, (error) => {
      assert.equal(typeof error.code, 'number');
      assert.notEqual(error.code, 0);
      assert.match(error.stderr, /多份独立应用数据/);
      return true;
    });
    assert.equal(readFileSync(join(conflict, 'config.json'), 'utf8'), '{"unrelated":"keep"}');
    assert.deepEqual(JSON.parse(readFileSync(join(migratedData, 'config.json'))), config);
    record('安装器发现独立旧数据时提前拒绝，两个目录均未覆盖');
  }
  // Each chain keeps its original install/reinstall/conflict order. Both use distinct
  // homes, bundles, launch records and data. Join even on failure before scratch cleanup.
  const migrations = await Promise.allSettled(
    ['codex-buddy', 'codex-companion'].map(checkMigration),
  );
  for (const result of migrations) if (result.status === 'rejected') throw result.reason;
  blocker = createServer();
  await new Promise((resolve) => blocker.listen(0, '127.0.0.1', resolve));
  cli(['serve', '--port', String(blocker.address().port)], 1);
  record('停止后清理运行信息及端口冲突报错');

  // Use the same guard as this test with a disposable owner that can actually be killed.
  const abortData = join(scratch, 'aborted');
  mkdirSync(abortData);
  writeFileSync(join(abortData, 'config.json'), JSON.stringify(config));
  const owner = spawn(
    process.execPath,
    [
      '--input-type=module',
      '--eval',
      `import { armLifecycleCleanup } from './lifecycle-cleanup.mjs';
       const [executable, dataDir] = process.argv.slice(1);
       process.stdin.on('end', () => process.exit(0));
       process.stdin.resume();
       await armLifecycleCleanup(executable, dataDir, process.env);
       console.log('armed');`,
      source,
      abortData,
    ],
    {
      cwd: import.meta.dirname,
      detached: true,
      env: lifecycleEnv,
      stdio: ['pipe', 'pipe', 'inherit'],
    },
  );
  owner.stdin.on('error', () => {});
  await once(owner, 'spawn');
  const ownerExited = once(owner, 'exit');
  const fixture = (args) => run(source, ['--data-dir', abortData, ...args]);
  try {
    const [ready] = await once(owner.stdout, 'data', { signal: AbortSignal.timeout(10000) });
    assert.equal(String(ready).trim(), 'armed');
    fixture(['start', '--port', '0', '--no-open']);
    const abortRuntimePath = join(abortData, 'runtime.json');
    const active = JSON.parse(readFileSync(abortRuntimePath));
    const url = `http://127.0.0.1:${active.port}/api/state`;
    const response = await fetch(url, {
      headers: { Authorization: `Bearer ${active.token}`, Connection: 'close' },
      signal: AbortSignal.timeout(5000),
    });
    assert.equal(response.ok, true);
    await response.body.cancel();

    process.kill(-owner.pid, 'SIGKILL');
    assert.deepEqual(await ownerExited, [null, 'SIGKILL']);
    function serviceRunning() {
      try {
        process.kill(active.pid, 0);
        return true;
      } catch (error) {
        if (error.code !== 'ESRCH') throw error;
        return false;
      }
    }
    const deadline = performance.now() + 5000;
    while (serviceRunning() && performance.now() < deadline) await delay(20);
    assert.equal(serviceRunning(), false, 'aborted fixture still has a running process');
    assert.equal(
      existsSync(abortRuntimePath),
      false,
      'aborted fixture still has a running service',
    );
    await assert.rejects(
      fetch(url, { signal: AbortSignal.timeout(2000) }),
      (error) => error.cause?.code === 'ECONNREFUSED',
      'aborted fixture port still accepts connections',
    );
    record('强制结束测试所有者及同组进程后，独立测试后台和端口退出');
  } finally {
    owner.stdin.end();
    if (owner.pid && owner.exitCode === null && owner.signalCode === null) {
      process.kill(-owner.pid, 'SIGKILL');
      await ownerExited;
    }
    if (existsSync(join(abortData, 'runtime.json'))) fixture(['stop']);
  }
  completed = true;
} finally {
  const stopped = cleanup(completed);
  if (blocker) await new Promise((resolve) => blocker.close(resolve));
  await stopped;
  rmSync(scratch, { recursive: true, force: true });
}

const output = join(root, 'target/reports/lifecycle.json');
mkdirSync(join(root, 'target/reports'), { recursive: true });
writeFileSync(
  output,
  JSON.stringify(
    {
      artifact,
      passed: checks.length,
      checks,
      platform: process.platform,
      arch: process.arch,
      at: new Date().toISOString(),
    },
    null,
    2,
  ),
);
console.log(`\n${checks.length} lifecycle checks passed.`);
