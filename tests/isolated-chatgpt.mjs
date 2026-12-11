/* [INPUT]: Installed macOS ChatGPT, the current checkout's verified Palboo binary and a test callback.
 * [OUTPUT]: A Playwright Page bound to one new hidden host, with private ChatGPT and Palboo data.
 * [POS]: Explicit real-host acceptance. [PROTOCOL]: See tests/AGENTS.md. */
import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  renameSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { createInterface } from 'node:readline';
import { pathToFileURL } from 'node:url';
import { chromium } from 'playwright';
import { realTarget, requestRuntime } from '../scripts/dev-host.mjs';
import { until } from '../scripts/dev-runtime.mjs';
import { prepareTestBinary } from '../scripts/verify-artifacts.mjs';

async function unusedPort() {
  const server = createServer();
  await new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', resolve);
  });
  const port = server.address().port;
  await new Promise((resolve, reject) =>
    server.close((error) => (error ? reject(error) : resolve())),
  );
  return port;
}

function ownsListener(pid, port) {
  const check = spawnSync(
    '/usr/sbin/lsof',
    ['-nP', '-a', '-p', String(pid), '-iTCP:' + port, '-sTCP:LISTEN', '-Fn'],
    { encoding: 'utf8' },
  );
  return check.status === 0 && check.stdout.split('\n').includes('n127.0.0.1:' + port);
}

export async function withIsolatedChatGPT(check) {
  assert.equal(process.platform, 'darwin', 'This test requires macOS.');
  const { binary } = prepareTestBinary('debug');
  const port = await unusedPort();
  const endpoint = 'http://127.0.0.1:' + port;
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'palboo-host-test-')));
  const data = join(root, 'palboo');
  for (const name of ['palboo', 'profile', 'codex']) mkdirSync(join(root, name), { mode: 0o700 });

  const host = spawn(
    '/usr/bin/swift',
    [join(import.meta.dirname, 'isolated-chatgpt.swift'), root, binary, String(port)],
    {
      detached: true,
      stdio: ['pipe', 'pipe', 'inherit'],
    },
  );
  const stopped = new AbortController();
  const stop = (message) => stopped.abort(new Error(message));
  const done = new Promise((resolve) => {
    host.once('error', () => {
      stop('无法运行测试宿主启动器');
      resolve(false);
    });
    host.once('close', (code) => {
      stop('测试宿主或后台已退出');
      resolve(code === 0);
    });
  });
  host.stdin.on('error', () => stop('测试宿主控制管道已关闭'));
  const interrupt = () => stop('隔离测试已取消');
  process.on('SIGTERM', interrupt);
  process.on('SIGINT', interrupt);
  const { signal } = stopped;
  const cancelled = new Promise((_, reject) => {
    signal.addEventListener('abort', () => reject(signal.reason), { once: true });
  });
  const lines = createInterface({ input: host.stdout });
  let pid, browser;
  lines.on('line', (line) => {
    if (/^[1-9]\d*$/.test(line) && !pid) pid = Number(line);
    else stop('无效的测试宿主进程编号');
  });

  async function run() {
    await until(
      () => {
        signal.throwIfAborted();
        return pid && ownsListener(pid, port);
      },
      '没有找到属于新 ChatGPT 进程的测试端口',
      45000,
    );
    // Never attach by an app name, active window, saved configuration or default port.
    const version = await fetch(endpoint + '/json/version', {
      signal: AbortSignal.any([signal, AbortSignal.timeout(3000)]),
      redirect: 'error',
    });
    const socket = new URL((await version.json()).webSocketDebuggerUrl);
    assert.equal(socket.origin, 'ws://127.0.0.1:' + port);
    assert.match(socket.pathname, /^\/devtools\/browser\/[\w-]+$/);
    assert.ok(ownsListener(pid, port), '测试端口已换主');
    browser = await chromium.connectOverCDP(socket.href, { timeout: 5000 });
    browser.on('disconnected', () => stop('测试实例已断开'));
    const [context] = browser.contexts();
    const page = await until(
      () => {
        signal.throwIfAborted();
        const candidates = context
          .pages()
          .filter((p) => realTarget({ type: 'page', url: p.url() }));
        assert.ok(candidates.length <= 1, '多个测试主窗口，无法确认归属');
        return candidates[0];
      },
      '未找到测试实例的 ChatGPT 主页面',
      20000,
    );
    page.once('close', () => stop('指定测试窗口已关闭'));
    page.once('crash', () => stop('指定测试窗口已崩溃'));
    page.on('framenavigated', (frame) => {
      if (frame === page.mainFrame() && !realTarget({ type: 'page', url: frame.url() }))
        stop('指定测试窗口已离开 ChatGPT 主页面');
    });
    const session = await context.newCDPSession(page);
    const { targetInfo } = await session.send('Target.getTargetInfo');
    assert.ok(realTarget(targetInfo) && targetInfo.targetId, '测试窗口身份无效');
    await session.detach();

    signal.throwIfAborted();
    // Publishing the exact target starts the isolated backend. Passing --cdp on its command
    // line would discard the pinned ID. --allow-fixture keeps discovery on this endpoint.
    const config = {
      cdpEndpoint: endpoint,
      targetId: targetInfo.targetId,
      provider: 'api',
      model: 'fixture',
      baseUrl: 'http://127.0.0.1:9',
      stepwise: { generationMode: 'manual', grokbotEnabled: false },
    };
    writeFileSync(join(data, 'config.next'), JSON.stringify(config), { mode: 0o600 });
    renameSync(join(data, 'config.next'), join(data, 'config.json'));
    await until(
      async () => {
        signal.throwIfAborted();
        if (!existsSync(join(data, 'runtime.json'))) return false;
        const runtime = JSON.parse(readFileSync(join(data, 'runtime.json'), 'utf8'));
        const { connection } = await requestRuntime(runtime, 'state');
        if (connection.status !== 'connected') return false;
        assert.equal(connection.targetId, targetInfo.targetId);
        assert.equal(connection.endpoint, endpoint);
        return true;
      },
      '独立 Palboo 后台未连上测试窗口',
      20000,
    );
    signal.throwIfAborted();
    const result = await check(page, signal);
    signal.throwIfAborted();
    assert.ok(!page.isClosed() && browser.isConnected(), '指定测试窗口已关闭');
    return result;
  }

  let completed = false;
  try {
    const result = await Promise.race([run(), cancelled]);
    completed = true;
    return result;
  } finally {
    host.stdin.end();
    const clean = await done;
    lines.close();
    await browser?.close().catch(() => {});
    process.off('SIGTERM', interrupt);
    process.off('SIGINT', interrupt);
    if (clean || existsSync(join(root, 'stopped'))) rmSync(root, { recursive: true, force: true });
    else console.error('未确认宿主清理结果，保留临时目录：' + root);
    if (completed && !clean) throw Error('测试宿主未正常完成焦点检查或退出清理');
  }
}

async function smoke(page) {
  await page.waitForFunction(
    () => typeof window.__companionHostRequest === 'function' && !!window.__companionFloatingPanel,
    null,
    { timeout: 15000 },
  );
  await page.evaluate(() => {
    const input = document.createElement('input');
    input.id = 'palboo-isolated-typing-check';
    document.body.append(input);
  });
  const field = page.locator('#palboo-isolated-typing-check');
  await field.focus();
  await page.keyboard.insertText('Palboo 测试');
  assert.equal(await field.inputValue(), 'Palboo 测试');
  await field.evaluate((input) => input.remove());
}

if (process.argv[1] && pathToFileURL(resolve(process.argv[1])).href === import.meta.url) {
  assert.equal(process.argv.length, 2, '此入口自动创建新的测试实例，无需传入端口或窗口。');
  await withIsolatedChatGPT(smoke);
  console.log('通过：独立 ChatGPT 已加载 Palboo，后台输入正确，测试实例已关闭。');
}
