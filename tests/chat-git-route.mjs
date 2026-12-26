// [INPUT]: 当前构建的 Palboo、独立 Chrome 配置、临时 Git 工作树与合成聊天元数据。
// [OUTPUT]: 真实 HTTP/CDP 路由、新版主机归属、右侧活动标签、身份切换、分页上限及固定 Git 工作台验收。
// [POS]: verify 的 Git 端到端入口；设置及工作台共用临时数据目录中的真实后台。
// [PROTOCOL]: 变更时更新此头部，然后检查 AGENTS.md。
import assert from 'node:assert/strict';
import { execFileSync, spawn } from 'node:child_process';
import { once } from 'node:events';
import { mkdtempSync, mkdirSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { chromium } from 'playwright';
import { pinnedGitWorkbench } from './pinned-git-workbench.mjs';

const binary = resolve(process.env.PALBOO_TEST_BINARY || 'target/debug/palboo');
const directory = realpathSync(mkdtempSync(join(tmpdir(), 'palboo-chat-git-')));
const repo = join(directory, 'repo');
const data = join(directory, 'data');
let context, service;
try {
  mkdirSync(data);
  mkdirSync(repo);
  const git = (args, input, cwd = repo) =>
    execFileSync('/usr/bin/git', ['-c', 'core.hooksPath=/dev/null', ...args], {
      cwd,
      input,
      encoding: 'utf8',
      env: { GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_NOSYSTEM: '1' },
    }).trim();
  git(['init', '-q', '-b', 'main']);
  const entry = (n, parent = '') => {
    const subject = `Workspace change ${n}`;
    return [
      'commit refs/heads/main',
      `committer Fixture <test@example.invalid> ${1000000 + n} +0000`,
      `data ${subject.length}`,
      subject,
      ...(parent ? [`from ${parent}`] : []),
      'M 100644 inline workbench.txt',
      `data ${String(n).length}`,
      String(n),
      ...(n === 425
        ? Array.from(
            { length: 48 },
            (_, index) => `M 100644 inline notes/file-${index}.txt\ndata 1\nx`,
          )
        : []),
      '',
      '',
    ].join('\n');
  };
  const entries = Array.from({ length: 501 }, (_, n) => entry(n)).join('');
  git(['fast-import', '--quiet'], entries);
  git(['worktree', 'add', '-q', '-b', 'previous', join(directory, 'previous'), 'HEAD^']);

  const profile = join(directory, 'chrome');
  context = await chromium.launchPersistentContext(profile, {
    executablePath: process.env.PALBOO_CHROME_BIN || process.env.CHROME_PATH || undefined,
    headless: true,
    args: ['--remote-debugging-port=0'],
    locale: 'zh-CN',
    reducedMotion: 'reduce',
    viewport: { width: 1440, height: 900 },
  });
  const page = context.pages()[0];
  const hostUrl = 'http://127.0.0.1/fixture';
  await page.route(hostUrl, (route) =>
    route.fulfill({
      path: join(import.meta.dirname, 'host-fixture.html'),
      contentType: 'text/html; charset=utf-8',
    }),
  );
  await page.addInitScript(
    (cwd) =>
      document.addEventListener('DOMContentLoaded', () => {
        const workspace = document.querySelector('.workspace');
        workspace.classList.add('app-shell-main-content-frame');
        const row = document.createElement('div');
        const body = document.createElement('div');
        row.style.cssText = 'display:flex;height:100%';
        body.style.cssText = 'display:flex;flex:1;min-width:0;flex-direction:column';
        body.append(...workspace.childNodes);
        body.append(body.querySelector('.composer'));
        row.append(body);
        workspace.append(row);
        const root = body.querySelector('.thread-scroll-container');
        // Use a different module id from the installed host to catch code tied to bundle ids.
        const hostKey = Symbol('threadHostId');
        const executorKey = Symbol('threadExecutor');
        const runtime = () => {};
        runtime.m = {};
        runtime.c = {
          fixtureChunk: { exports: { threadExecutorTargetByThread$: executorKey } },
          workspace: {
            exports: { threadHostId$: 'workspaceHost', threadCwd$: 'workspaceDirectory' },
          },
        };
        const src = 'app://-/assets/git-fixture.js';
        const map = document.createElement('script');
        map.type = 'importmap';
        map.textContent = JSON.stringify({
          imports: {
            [src]: 'data:text/javascript,export const __webpack_require__=window.fixture.runtime',
          },
        });
        document.head.append(map);
        const script = document.createElement('script');
        script.type = 'application/json';
        script.src = src;
        document.head.append(script);
        const scope = {
          node: {},
          scope: {},
          get(key, id) {
            const fixture = window.fixture;
            if (key === hostKey) return fixture.host;
            if (key === 'workspaceHost') return 'local';
            if (key === 'workspaceDirectory') return '/wrong';
            if (key === executorKey && id?.kind === 'app-server') {
              const threadId = id.conversationId;
              return {
                hostId: fixture.host,
                fileRootsThreadId: fixture.returnedId ?? threadId,
                get cwd() {
                  fixture.directories.push(threadId);
                  if (fixture.metadata?.id !== threadId) return null;
                  const first = fixture.metadata.cwd;
                  if (fixture.switchDirectory) {
                    fixture.metadata.cwd = fixture.switchDirectory;
                    fixture.switchDirectory = null;
                  }
                  return first;
                },
              };
            }
            if (key === 'tab' && id === fixture.side?.tabId) return fixture.side;
            if (key === 'active') return fixture.active;
          },
          set() {},
          value: { routeKind: 'local-thread', hostId: null, conversationId: 'alpha' },
        };
        root.__reactFiber$fixture = { memoizedProps: { value: scope }, stateNode: {} };
        root.__reactFiber$fixture.stateNode.current = root.__reactFiber$fixture;
        window.fixture = {
          scope,
          runtime,
          hostKey,
          host: 'local',
          metadata: { id: 'alpha', cwd },
          reads: [],
          directories: [],
        };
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
      }),
    repo,
  );
  await page.goto(hostUrl);
  const cdp = await context.newCDPSession(page);
  const { targetInfo } = await cdp.send('Target.getTargetInfo');
  const [port] = readFileSync(join(profile, 'DevToolsActivePort'), 'utf8').split('\n');
  writeFileSync(
    join(data, 'config.json'),
    JSON.stringify({
      cdpEndpoint: `http://127.0.0.1:${port}`,
      targetId: targetInfo.targetId,
      stepwise: { enabled: false, answerOutlineEnabled: false, quickPromptsEnabled: true },
    }),
  );
  writeFileSync(
    join(data, 'panel.json'),
    JSON.stringify({
      language: 'zh-CN',
      ui: { layoutMode: 'workbench', dockOpen: true, dockWidth: 720 },
    }),
  );
  writeFileSync(
    join(data, 'features.json'),
    JSON.stringify({
      main: {
        placement: 'sidebar',
        // Older named layouts have neither a Git member nor an explicit visible list.
        layoutPresets: [
          {
            id: 'old-prompts',
            name: '仅提示词',
            layout: { axis: 'auto', groups: [{ ids: ['prompts'], active: 'prompts', weight: 1 }] },
          },
        ],
      },
      features: { prompts: { open: true, placement: 'sidebar' } },
    }),
  );
  service = spawn(binary, ['--data-dir', data, 'serve', '--port', '0', '--allow-fixture'], {
    env: Object.fromEntries(
      Object.entries(process.env).filter(
        ([name]) => !/^(PALBOO_|CODEX_BUDDY_|COMPANION_)/.test(name),
      ),
    ),
    stdio: 'ignore',
  });
  await page.waitForFunction(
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
  assert.equal(await page.evaluate(() => window.fixture.reads.length), 0);
  const target = () => page.evaluate(() => window.__companionFloatingPanel.gitChatTarget());
  assert.deepEqual(await target(), payload);
  assert.deepEqual(
    await page.evaluate(() => window.fixture.directories),
    [],
    'identity polls never fetch directories',
  );
  for (const cwd of [null, 'relative', '/invalid\0path']) {
    await page.evaluate((cwd) => {
      window.fixture.metadata.cwd = cwd;
    }, cwd);
    assert.equal((await post(payload)).value.status, 'unavailable');
  }
  await page.evaluate(
    ({ repo, other }) => {
      window.fixture.metadata.cwd = repo;
      window.fixture.switchDirectory = other;
    },
    { repo, other: join(directory, 'previous') },
  );
  assert.deepEqual(
    (await post(payload)).value,
    { status: 'noChat' },
    'discard a read after the same chat changes worktree',
  );
  assert.equal((await post(payload)).value.branch, 'previous');
  await page.evaluate((cwd) => {
    window.fixture.metadata.cwd = cwd;
  }, repo);
  assert.equal((await post(payload)).value.branch, 'main');
  assert.equal(
    await page.evaluate(() => window.fixture.reads.length),
    0,
    'modern host has no Electron thread/read',
  );
  for (const host of [null, 'remote']) {
    await page.evaluate((host) => {
      window.fixture.host = host;
    }, host);
    assert.deepEqual((await post(payload)).value, { status: 'noChat' });
  }
  assert.equal(await page.evaluate(() => window.fixture.reads.length), 0);
  await page.evaluate(() => {
    const f = window.fixture;
    f.host = 'local';
    f.returnedId = 'stale';
  });
  assert.equal(await target(), null, 'a different file owner cannot provide this chat directory');
  await page.evaluate(() => {
    const f = window.fixture;
    f.returnedId = null;
    f.scope.value.hostId = 'remote';
  });
  assert.equal(await target(), null, 'an explicit remote host cannot be overridden');
  await page.evaluate(() => {
    const f = window.fixture;
    f.scope.value.hostId = null;
    f.scope.value.routeKind = 'chatgpt-thread';
  });
  assert.equal(await target(), null);
  await page.evaluate(() => {
    window.fixture.scope.value.routeKind = 'local-thread';
  });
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
  const bridge = await page.evaluate(
    (p) => window.__companionDesktopRequest('/git/history', { ...p, limit: 1 }),
    payload,
  );
  assert.equal(bridge.status, 'ready');
  assert.equal(bridge.commits.length, 1);
  assert.equal(await page.evaluate(() => window.fixture.reads.length), 0);
  // A selected right-hand chat owns its own worktree. A stale tab must not fall
  // back to the main chat even if both scopes have the same parent conversation.
  await page.evaluate(
    (cwd) => {
      const f = window.fixture;
      f.metadata = { id: 'side', cwd };
      const aside = document.createElement('div');
      aside.dataset.appShellFocusArea = 'right-panel';
      aside.style.cssText = 'position:fixed;top:0;right:0;width:200px;height:80px';
      const panel = document.createElement('section');
      panel.setAttribute('role', 'tabpanel');
      panel.dataset.tabId = 'sidechat:side';
      panel.dataset.appShellTabPanelController = 'right';
      panel.tabIndex = 0;
      panel.style.height = '70px';
      const controller = { panelId: 'right', tabById$: 'tab', activeTab$: 'active' };
      f.active = f.side = {
        tabId: panel.dataset.tabId,
        contentInstance: {},
        props: {
          content: {
            kind: 'side-conversation',
            persistent: true,
            conversationId: 'side',
            hostId: 'local',
          },
        },
      };
      const fiber = { memoizedProps: { value: f.scope, controller, tab: f.side } };
      fiber.stateNode = { current: fiber };
      panel.__reactFiber$fixture = fiber;
      aside.append(panel);
      document.body.append(aside);
      panel.focus();
      f.sidePanel = panel;
    },
    join(directory, 'previous'),
  );
  const side = { threadId: 'side', hostId: 'local' };
  assert.deepEqual(await target(), side);
  assert.equal((await post(side)).value.branch, 'previous');
  assert.equal(await page.evaluate(() => window.fixture.directories.at(-1)), 'side');
  assert.deepEqual((await post(payload)).value, { status: 'noChat' });
  const rejected = await page.evaluate(async () => {
    const f = window.fixture;
    const target = () => window.__companionFloatingPanel.gitChatTarget();
    const results = [];
    f.active = { ...f.side, contentInstance: {} };
    results.push(await target());
    f.active = f.side;
    const content = f.side.props.content;
    content.persistent = false;
    results.push(await target());
    content.persistent = true;
    content.hostId = 'remote';
    results.push(await target());
    content.hostId = 'local';
    f.sidePanel.dataset.appShellTabPanelController = 'bottom';
    results.push(await target());
    f.sidePanel.dataset.appShellTabPanelController = 'right';
    f.active = f.side = { ...f.side, contentInstance: {} };
    results.push(await target());
    return results;
  });
  assert.deepEqual(rejected, Array(5).fill(null));
  await page.evaluate((cwd) => {
    const f = window.fixture;
    f.sidePanel.parentElement.remove();
    f.metadata = { id: 'alpha', cwd };
  }, repo);
  assert.equal((await post(payload)).value.branch, 'main');
  console.log(
    'PASS local host discovery, remote rejection and active right-tab worktree selection',
  );
  await page.evaluate(() => {
    const f = window.fixture;
    f.runtime.c = { tl5a: { exports: { qX: f.hostKey } } };
    f.scope.value.hostId = 'local';
  });
  assert.deepEqual(await target(), payload, 'explicit host on older builds');
  await page.evaluate(() => {
    window.fixture.scope.value.hostId = null;
  });
  assert.equal(
    (await post(payload)).value.branch,
    'main',
    'legacy lookup and Electron thread/read',
  );
  assert.deepEqual(await page.evaluate(() => window.fixture.reads[0]), {
    hostId: 'local',
    threadId: 'alpha',
    includeTurns: false,
  });
  await page.evaluate(() => {
    const saved = window.__companionFloatingPanel;
    window.fixture.savedPanel = saved;
    window.__companionFloatingPanel = Object.create(saved, {
      __palbooOwner: { value: 'different-backend' },
    });
  });
  const foreign = await post(payload);
  assert.equal(foreign.http, 503);
  assert.equal(foreign.value.root, undefined);
  await page.evaluate(() => {
    window.__companionFloatingPanel = window.fixture.savedPanel;
  });
  const emptyRepo = join(directory, 'empty');
  mkdirSync(emptyRepo);
  git(['init', '-q'], undefined, emptyRepo);
  for (const [cwd, status] of [
    [emptyRepo, 'empty'],
    [data, 'notRepository'],
  ]) {
    await page.evaluate((cwd) => {
      window.fixture.metadata = { id: 'alpha', cwd };
    }, cwd);
    assert.equal((await post(payload)).value.status, status);
  }
  for (const metadata of [
    null,
    { id: 'beta', cwd: repo },
    { id: 'alpha', cwd: 'relative' },
    { id: 'alpha', cwd: repo, hostId: 'remote' },
    { id: 'alpha', cwd: repo, ephemeral: true },
  ]) {
    await page.evaluate((m) => {
      window.fixture.metadata = m;
    }, metadata);
    const r = await post(payload);
    assert.equal(r.http, 503);
    assert.equal(r.value.status, 'unavailable');
    assert.equal(r.value.root, undefined);
  }
  await page.evaluate((cwd) => {
    window.fixture.metadata = { id: 'alpha', cwd };
    window.fixture.switchChat = true;
  }, repo);
  assert.deepEqual((await post(payload)).value, { status: 'noChat' });
  await page.evaluate(() => {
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
  await page.reload(); // Restore the fixture chat and the original target reader after the stale-reply cases.
  await pinnedGitWorkbench({
    page,
    cdp,
    runtime,
    data,
    commit: git(['rev-parse', 'HEAD~75']),
    head: git(['rev-parse', 'HEAD']),
    previous: git(['rev-parse', 'previous']),
    appendCommit() {
      git(['fast-import', '--quiet'], entry(501, git(['rev-parse', 'HEAD'])));
      return git(['rev-parse', 'HEAD']);
    },
  });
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
  await context?.close();
  rmSync(directory, { recursive: true, force: true });
}
