// [INPUT]: 当前构建的 Palboo、隔离 Chromium、临时 Git 仓库与合成宿主元数据。
// [OUTPUT]: 真实 HTTP/binding、身份切换、分页上限及无映射拒绝的端到端回归。
// [POS]: 后端路由专项验收；不读取用户仓库、账号或宿主窗口。
// [PROTOCOL]: 变更时更新此头部，然后检查 AGENTS.md。
import assert from 'node:assert/strict';
import { execFileSync, spawn } from 'node:child_process';
import { once } from 'node:events';
import { mkdtempSync, mkdirSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { ownershipPeer } from './cdp-ownership-peer.mjs';

const binary = resolve(process.env.PALBOO_TEST_BINARY || 'target/debug/palboo');
const directory = realpathSync(mkdtempSync(join(tmpdir(), 'palboo-chat-git-')));
const repo = join(directory, 'repo');
const data = join(directory, 'data');
let peer, server, service;
try {
  mkdirSync(data);
  mkdirSync(repo);
  const git = (args, input) => execFileSync('/usr/bin/git', ['-C', repo, ...args], { input });
  git(['init', '-q', '-b', 'main']);
  const entries = Array.from(
    { length: 501 },
    (_, n) =>
      `commit refs/heads/main\ncommitter Fixture <test@example.invalid> ${1000000 + n} +0000\ndata 1\nx\n\n`,
  ).join('');
  git(['fast-import', '--quiet'], entries);
  peer = await ownershipPeer();
  server = createServer((req, res) => {
    assert.equal(req.url, '/json/list');
    res.end(
      JSON.stringify([
        {
          id: 'git-test',
          title: 'Fixture',
          url: 'http://127.0.0.1/fixture',
          type: 'page',
          webSocketDebuggerUrl: peer.endpoint,
        },
      ]),
    );
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  writeFileSync(
    join(data, 'config.json'),
    JSON.stringify({
      cdpEndpoint: `http://127.0.0.1:${server.address().port}`,
      targetId: 'git-test',
    }),
  );
  await peer.page.evaluate((cwd) => {
    const root = document.createElement('div');
    root.className = 'thread-scroll-container';
    root.style.cssText = 'width:200px;height:200px';
    document.body.append(root);
    const scope = {
      node: {},
      scope: {},
      get() {},
      set() {},
      value: { routeKind: 'local-thread', hostId: 'local', conversationId: 'alpha' },
    };
    root.__reactFiber$fixture = { memoizedProps: { value: scope }, stateNode: {} };
    root.__reactFiber$fixture.stateNode.current = root.__reactFiber$fixture;
    window.fixture = { scope, metadata: { id: 'alpha', cwd }, reads: [] };
    window.electronBridge = {
      sendMessageFromView(message) {
        if (message.type !== 'mcp-request' || message.request.method !== 'thread/read') return;
        const { request, hostId } = message;
        window.fixture.reads.push({ hostId, ...request.params });
        const emit = (id, hostId, thread) =>
          window.dispatchEvent(
            new MessageEvent('message', {
              data: { type: 'mcp-response', hostId, message: { id, result: { thread } } },
            }),
          );
        emit(request.id, 'remote', { id: 'alpha', cwd: '/wrong' });
        emit('foreign', 'local', { id: 'alpha', cwd: '/wrong' });
        if (window.fixture.switchChat) scope.value.conversationId = 'beta';
        emit(request.id, hostId, window.fixture.metadata);
      },
    };
  }, repo);
  service = spawn(binary, ['--data-dir', data, 'serve', '--port', '0', '--allow-fixture'], {
    stdio: 'ignore',
  });
  await peer.page.waitForFunction(
    () =>
      typeof window.__companionFloatingPanel?.gitChatTarget === 'function' &&
      !!window.__companionFloatingPanel.__palbooOwner,
  );
  const runtime = JSON.parse(readFileSync(join(data, 'runtime.json'), 'utf8'));
  const endpoint = `http://127.0.0.1:${runtime.port}/api/git/history`;
  const payload = { threadId: 'alpha', hostId: 'local' };
  async function post(body, headers = {}, url = endpoint) {
    const response = await fetch(url, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${runtime.token}`,
        'Content-Type': 'application/json',
        ...headers,
      },
      body: JSON.stringify(body),
    });
    return { http: response.status, value: await response.json() };
  }
  assert.equal((await post(payload, { Authorization: 'invalid' })).http, 401);
  assert.equal((await post(payload, { Origin: 'https://example.invalid' })).http, 403);
  for (const body of [
    { ...payload, cwd: repo },
    { ...payload, limit: 501 },
    { ...payload, limit: 0 },
  ]) {
    const r = await post(body);
    assert.equal(r.http, 400);
    assert.equal(r.value.status, 'unavailable');
  }
  assert.equal((await post(payload, {}, endpoint + '?cwd=/test')).http, 400);
  for (const body of [{}, { ...payload, hostId: 'remote' }, { ...payload, threadId: 'beta' }]) {
    assert.deepEqual((await post(body)).value, { status: 'noChat' });
  }
  assert.equal(await peer.page.evaluate(() => window.fixture.reads.length), 0);
  for (const limit of [undefined, 100, 500]) {
    const { http, value } = await post({ ...payload, limit });
    assert.equal(http, 200);
    assert.equal(value.status, 'ready');
    assert.equal(value.root, repo);
    assert.equal(value.commits.length, limit ?? 50);
    assert.equal(value.hasMore, true);
    assert.equal(value.limitReached, limit === 500 ? true : undefined);
    assert.equal(value.branch, 'main');
    assert.equal(value.head, value.commits[0].id);
  }
  const bridge = await peer.page.evaluate(
    (p) => window.__companionDesktopRequest('/git/history', { ...p, limit: 1 }),
    payload,
  );
  assert.equal(bridge.status, 'ready');
  assert.equal(bridge.commits.length, 1);
  assert.deepEqual(await peer.page.evaluate(() => window.fixture.reads[0]), {
    hostId: 'local',
    threadId: 'alpha',
    includeTurns: false,
  });
  await peer.page.evaluate(() => {
    const saved = window.__companionFloatingPanel;
    window.fixture.savedPanel = saved;
    window.__companionFloatingPanel = Object.create(saved, {
      __palbooOwner: { value: 'different-backend' },
    });
  });
  const foreign = await post(payload);
  assert.equal(foreign.http, 503);
  assert.equal(foreign.value.root, undefined);
  await peer.page.evaluate(() => {
    window.__companionFloatingPanel = window.fixture.savedPanel;
  });
  const emptyRepo = join(directory, 'empty');
  mkdirSync(emptyRepo);
  execFileSync('/usr/bin/git', ['-C', emptyRepo, 'init', '-q']);
  for (const [cwd, status] of [
    [emptyRepo, 'empty'],
    [data, 'notRepository'],
  ]) {
    await peer.page.evaluate((cwd) => {
      window.fixture.metadata = { id: 'alpha', cwd };
    }, cwd);
    assert.equal((await post(payload)).value.status, status);
  }
  for (const metadata of [
    null,
    { id: 'beta', cwd: repo },
    { id: 'alpha', cwd: 'relative' },
    { id: 'alpha', cwd: repo, hostId: 'remote' },
  ]) {
    await peer.page.evaluate((m) => {
      window.fixture.metadata = m;
    }, metadata);
    const r = await post(payload);
    assert.equal(r.http, 503);
    assert.equal(r.value.status, 'unavailable');
    assert.equal(r.value.root, undefined);
  }
  await peer.page.evaluate((cwd) => {
    window.fixture.metadata = { id: 'alpha', cwd };
    window.fixture.switchChat = true;
  }, repo);
  assert.deepEqual((await post(payload)).value, { status: 'noChat' });
  await peer.page.evaluate(() => {
    const f = window.fixture,
      panel = window.__companionFloatingPanel;
    f.switchChat = false;
    f.scope.value.conversationId = 'alpha';
    const before = f.reads.length;
    const original = panel.gitChatTarget;
    panel.gitChatTarget = async () => {
      const target = await original();
      // 元数据回读完成后立即换聊，已开始的 Git 快照必须在返回前丢弃。
      if (f.reads.length > before) f.scope.value.conversationId = 'beta';
      return target;
    };
  });
  assert.deepEqual((await post(payload)).value, { status: 'noChat' });
  console.log(
    'PASS authenticated Git HTTP and desktop bridge, verified cwd, paging, stale replies and unmapped chats',
  );
} finally {
  if (service && service.exitCode === null && service.signalCode === null) {
    const stopped = once(service, 'exit');
    service.kill('SIGTERM');
    await Promise.race([stopped, delay(3000, undefined, { ref: false })]);
    if (service.exitCode === null && service.signalCode === null) {
      service.kill('SIGKILL');
      await stopped;
    }
  }
  if (server?.listening) await new Promise((done) => server.close(done));
  await peer?.close();
  rmSync(directory, { recursive: true, force: true });
}
