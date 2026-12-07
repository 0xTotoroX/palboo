// [INPUT]: A built Palboo CLI/service, an isolated Chromium host and temporary Codex project metadata.
// [OUTPUT]: Project-scoped progress, stale-write rejection and durable removal after CLI finish.
// Run: PALBOO_TEST_BINARY=/path/to/palboo node tests/progress-project-e2e.mjs
import assert from 'node:assert/strict';
import { execFileSync, spawn, spawnSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { once } from 'node:events';
import {
  accessSync,
  constants,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { chromium } from 'playwright';
import { fixtureDebugArgs, fixtureDebugPort } from './fixture-debug-port.mjs';

const binary = resolve(process.env.PALBOO_TEST_BINARY || 'target/debug/palboo');
accessSync(binary, constants.X_OK);
const root = realpathSync(mkdtempSync(join(tmpdir(), 'palboo-project-progress-')));
const data = join(root, 'palboo');
const codex = join(root, 'codex');
const env = {
  PATH: process.env.PATH,
  HOME: join(root, 'home'),
  CFFIXED_USER_HOME: join(root, 'home'),
  CODEX_HOME: codex,
  CODEX_SQLITE_HOME: codex,
  PALBOO_HOME: data,
  PALBOO_LAUNCHER_HOME: join(root, 'launcher'),
  PALBOO_PANEL_TEST: 'headless',
};
const aRoot = join(root, 'one', 'workspace');
const secondRoot = join(root, 'another-root-of-one');
const bRoot = join(root, 'two', 'workspace');
const alias = join(root, 'checkout-alias');
const chats = [
  { label: 'A · 来源聊天', id: randomUUID(), cwd: aRoot, project: 'project-A' },
  { label: 'A · 另一根目录', id: randomUUID(), cwd: secondRoot, project: 'project-A' },
  { label: 'B · 来源聊天', id: randomUUID(), cwd: bRoot, project: null },
  { label: 'B · 同目录别名', id: randomUUID(), cwd: alias, project: null },
  { label: '未识别项目', id: randomUUID(), cwd: null },
  { label: 'B · 仅宿主有记录', id: randomUUID(), cwd: bRoot, project: null, hostOnly: true },
];
const [a, peer, b, bPeer, unknown, hostOnly] = chats;
const runA = randomUUID(),
  runB = randomUUID();
const goalA = '验收项目甲的清单',
  goalB = '验收项目乙的清单';
const readJson = (name) => JSON.parse(readFileSync(join(data, name), 'utf8'));
const progressFile = () => readJson('progress.json');
function cli(chat, args) {
  // The agent may have changed directory. Only the source chat identifies its project.
  return spawnSync(binary, ['--data-dir', data, 'tasks', ...args], {
    cwd: root,
    env: { ...env, CODEX_THREAD_ID: chat.id },
    encoding: 'utf8',
    timeout: 15000,
  });
}
function output(receipt) {
  assert.ifError(receipt.error);
  assert.equal(receipt.status, 0, receipt.stderr);
  return JSON.parse(receipt.stdout);
}
function report(chat, id, goal, finish = false) {
  return cli(chat, [
    'progress',
    '--local-only',
    '--active-only',
    '--run-id',
    id,
    '--module',
    'check',
    '--title',
    '核对',
    '--goal',
    goal,
    '--status',
    finish ? 'done' : 'running',
    '--step',
    goal + (finish ? '已完成' : '正在读取样本'),
    ...(finish ? ['--finish'] : ['--next', goal + '的下一项']),
  ]);
}
function setGoal(chat, id, state) {
  const sql = state
    ? 'INSERT OR REPLACE INTO thread_goals VALUES (?, ?, ?)'
    : 'DELETE FROM thread_goals WHERE thread_id = ?';
  const params = state ? [chat.id, id, state] : [chat.id];
  execFileSync(
    'python3',
    [
      '-c',
      `
import json, sqlite3, sys
with sqlite3.connect(sys.argv[1]) as db:
    db.execute("CREATE TABLE IF NOT EXISTS thread_goals (thread_id TEXT PRIMARY KEY, goal_id TEXT, status TEXT)")
    db.execute(sys.argv[2], json.load(sys.stdin))
`,
      join(codex, 'goals_1.sqlite'),
      sql,
    ],
    { input: JSON.stringify(params), env },
  );
}
function status(chat, id) {
  return output(cli(chat, ['progress-status', '--local-only', '--run-id', id]));
}

let chrome, browser, service;
try {
  for (const dir of [data, codex, env.HOME, aRoot, secondRoot, bRoot])
    mkdirSync(dir, { recursive: true });
  symlinkSync(bRoot, alias);
  execFileSync(
    'python3',
    [
      '-c',
      `
import json, sqlite3, sys
with sqlite3.connect(sys.argv[1]) as db:
    db.execute("CREATE TABLE threads (id TEXT PRIMARY KEY, cwd TEXT, project_id TEXT)")
    db.executemany("INSERT INTO threads VALUES (?, ?, ?)", json.load(sys.stdin))
`,
      join(codex, 'state_5.sqlite'),
    ],
    {
      input: JSON.stringify(
        chats
          .filter((chat) => chat.cwd && !chat.hostOnly)
          .map((chat) => [chat.id, chat.cwd, chat.project]),
      ),
      env,
    },
  );

  chrome = await chromium.launchServer({
    headless: true,
    host: '127.0.0.1',
    args: fixtureDebugArgs,
    executablePath: process.env.PALBOO_CHROME_BIN || undefined,
  });
  browser = await chromium.connect(chrome.wsEndpoint());
  const page = await browser.newPage({
    locale: 'zh-CN',
    reducedMotion: 'reduce',
    viewport: { width: 1440, height: 900 },
  });
  const errors = [];
  page.on('pageerror', (error) => errors.push(error.message));
  const url = 'http://127.0.0.1/fixture';
  await page.route(url, (route) =>
    route.fulfill({
      path: join(import.meta.dirname, 'host-fixture.html'),
      contentType: 'text/html; charset=utf-8',
    }),
  );
  await page.goto(url);
  // Only simulate host surfaces: the production injector resolves the selected chat through CDP.
  await page.evaluate((chats) => {
    const workspace = document.querySelector('.workspace');
    workspace.classList.add('app-shell-main-content-frame');
    const row = document.createElement('div'),
      body = document.createElement('div');
    row.style.cssText = 'display:flex;height:100%;min-width:0';
    body.style.cssText = 'display:flex;flex:1;min-width:0;flex-direction:column';
    body.append(...workspace.childNodes);
    body.append(body.querySelector('.composer'));
    row.append(body);
    workspace.append(row);
    const thread = body.querySelector('.thread-scroll-container');
    const scope = {
      node: {},
      scope: {},
      get() {},
      set() {},
      value: { routeKind: 'local-thread', hostId: 'local' },
    };
    const fiber = { memoizedProps: { value: scope }, stateNode: {} };
    fiber.stateNode.current = fiber;
    thread.__reactFiber$fixture = fiber;
    const menu = document.querySelector('aside');
    menu.replaceChildren();
    menu.style.cssText = 'padding-inline-start:58px;display:flex;flex-direction:column;gap:8px';
    function select(chat) {
      scope.value.conversationId = chat.id;
      document.body.dataset.companionThreadId = chat.id;
      thread.dataset.threadId = chat.id;
      thread.querySelector('article').dataset.responseAnnotationConversation = chat.id;
      workspace.querySelector('.app-bar span').textContent = chat.label;
    }
    for (const chat of chats) {
      const button = document.createElement('button');
      button.textContent = chat.label;
      button.onclick = () => select(chat);
      menu.append(button);
    }
    select(chats[0]);
    window.progressContextChanges = 0;
    window.addEventListener('palboo-chat-context', () => window.progressContextChanges++);
    window.electronBridge = {
      async sendMessageFromView(message) {
        if (message.type !== 'mcp-request' || message.request.method !== 'thread/read') return;
        const { hostId, request } = message;
        const chat = chats.find((c) => c.id === request.params.threadId);
        if (request.params.includeTurns !== false) throw Error('Progress requested chat content');
        if (chat?.hostOnly && window.holdMetadata)
          await new Promise((resolve) => {
            window.releaseMetadata = resolve;
          });
        window.dispatchEvent(
          new MessageEvent('message', {
            data: {
              type: 'mcp-response',
              hostId,
              message: {
                id: request.id,
                result: { thread: chat && { id: chat.id, cwd: chat.cwd, projectId: chat.project } },
              },
            },
          }),
        );
      },
    };
  }, chats);
  const cdp = await page.context().newCDPSession(page);
  const { targetInfo } = await cdp.send('Target.getTargetInfo');
  await cdp.detach();
  const save = (file, obj) => writeFileSync(join(data, file), JSON.stringify(obj));
  save('config.json', {
    cdpEndpoint: 'http://127.0.0.1:' + fixtureDebugPort(chrome),
    targetId: targetInfo.targetId,
    stepwise: { enabled: false, answerOutlineEnabled: false, taskProgressEnabled: true },
  });
  save('panel.json', {
    language: 'zh-CN',
    ui: { layoutMode: 'workbench', dockOpen: true, dockWidth: 480 },
  });
  const id = 'task-progress';
  save('features.json', {
    main: { placement: 'sidebar' },
    features: { [id]: { open: true, placement: 'sidebar' } },
  });
  service = spawn(binary, ['--data-dir', data, 'serve', '--port', '0', '--allow-fixture'], {
    env,
    cwd: root,
    stdio: 'ignore',
  });
  await page.waitForFunction(() => !!window.__companionFloatingPanel?.__palbooOwner);
  const { token, port } = readJson('runtime.json');
  async function api(path, body) {
    const res = await fetch('http://127.0.0.1:' + port + '/api/' + path, {
      method: body ? 'POST' : 'GET',
      headers: { Authorization: 'Bearer ' + token, 'Content-Type': 'application/json' },
      body: body && JSON.stringify(body),
      signal: AbortSignal.timeout(10000),
    });
    return { ok: res.ok, value: await res.json() };
  }
  async function read(path, body) {
    const response = await api(path, body);
    assert.ok(response.ok, JSON.stringify(response.value));
    return response.value;
  }
  const ordinaryBefore = (await read('tasks/state')).store;
  assert.equal(ordinaryBefore.syncEnabled, false);
  assert.equal(ordinaryBefore.bindings.calendarId, '');
  const noGoal = report(a, runA, goalA);
  assert.ifError(noGoal.error);
  assert.notEqual(noGoal.status, 0);
  assert.match(noGoal.stderr, /\/goal/);
  setGoal(a, runA, 'active');
  setGoal(b, runB, 'active');
  assert.equal(output(report(a, runA, goalA)).id, runA);
  assert.equal(output(report(b, runB, goalB)).id, runB);
  const panel = page.locator('[data-feature="task-progress"]');
  const tab = page.locator('[data-pane-tab="task-progress"]');
  await tab.click();
  const owner = (await read('features', { op: 'state' })).features.find((f) => f.id === id).owner;
  async function select(chat, expectedGoal, expectedRuns) {
    const previous = await page.evaluate(
      (next) =>
        document.body.dataset.companionThreadId === next ? null : window.progressContextChanges,
      chat.id,
    );
    await page.getByRole('button', { name: chat.label, exact: true }).click();
    if (previous !== null)
      await page.waitForFunction((count) => window.progressContextChanges > count, previous);
    const expected = expectedGoal
      ? panel.getByRole('region', { name: expectedGoal, exact: true })
      : panel.getByText(
          chat === unknown ? '打开项目中的 Codex 聊天以查看进度。' : '暂无进行中的长任务',
          { exact: true },
        );
    await expected.waitFor().catch((cause) => {
      throw new Error(`选择「${chat.label}」后，进度面板没有显示预期内容`, { cause });
    });
    assert.deepEqual(
      await panel
        .locator('section[aria-label]')
        .evaluateAll((nodes) => nodes.map((n) => n.getAttribute('aria-label'))),
      expectedGoal ? [expectedGoal] : [],
    );
    const feature = await read('features', { op: 'read', id, owner });
    const preview = await read('progress/state');
    for (const state of [feature, preview])
      assert.deepEqual(
        state.runs.map((run) => run.runId),
        expectedRuns,
      );
    assert.equal(feature.scope, preview.scope);
    return feature;
  }
  const fromA = await select(a, goalA, [runA]);
  assert.ok(fromA.scope);
  assert.equal((await select(peer, goalA, [runA])).scope, fromA.scope);
  const first = panel.getByRole('region', { name: goalA });
  await first.getByRole('button', { name: /核对/ }).click();
  await first.getByRole('button', { name: '暂缓计划' }).click();
  await first.getByRole('button', { name: '恢复计划' }).waitFor();
  assert.ok(status(a, runA).modules[0].next.deferred);
  setGoal(a, runA, 'paused');
  assert.notEqual(report(a, runA, goalA).status, 0);
  const paused = await read('progress/state');
  assert.equal(paused.runs[0].goalStatus, 'paused');
  await first.getByText('已暂停', { exact: true }).waitFor();
  setGoal(a, runA, 'active');
  assert.equal(output(report(a, runA, goalA)).id, runA);
  assert.ok(status(a, runA).modules[0].next.deferred);
  const beforeSwitch = await read('features', { op: 'read', id, owner });
  const fromB = await select(b, goalB, [runB]);
  assert.ok(fromB.scope && fromB.scope !== fromA.scope);
  assert.equal(
    beforeSwitch.revision,
    fromB.revision,
    'same store revision across a project switch',
  );
  const persisted = progressFile();
  assert.equal(persisted.runs.find((r) => r.runId === runA).projectKey, fromA.scope);
  assert.equal(persisted.runs.find((r) => r.runId === runB).projectKey, fromB.scope);
  const edit = {
    action: 'set-guidance',
    revision: beforeSwitch.revision,
    scope: fromA.scope,
    runId: runA,
    moduleId: 'check',
    guidance: '不应写入的旧指引',
    deferred: false,
  };
  for (const data of [edit, { ...edit, runId: runB }, { ...edit, scope: fromB.scope }]) {
    const rejected = await api('features', { op: 'action', id, owner, data });
    assert.equal(rejected.ok, false, 'a stale scope or out-of-project run was accepted');
    assert.deepEqual(progressFile(), persisted);
  }
  assert.equal((await select(bPeer, goalB, [runB])).scope, fromB.scope);
  assert.equal((await select(unknown, null, [])).scope, null);
  assert.equal((await api('features', { op: 'action', id, owner, data: edit })).ok, false);
  assert.deepEqual(progressFile(), persisted);
  await select(peer, goalA, [runA]);
  const finished = output(report(a, runA, goalA, true));
  assert.equal(finished.completed, true);
  assert.deepEqual(finished.modules, []);
  await select(peer, null, []);
  await select(a, null, []);
  assert.deepEqual(status(a, runA), { id: runA, completed: true, modules: [] });
  const after = progressFile();
  assert.deepEqual(
    after.runs.map((run) => run.runId),
    [runB],
  );
  assert.ok(!JSON.stringify(after).includes(goalA));
  assert.equal(after.finishedRuns[runA], persisted.runs.find((r) => r.runId === runA).threadId);
  assert.equal(output(report(a, runA, goalA, true)).revision, finished.revision);
  const late = report(a, runA, goalA);
  assert.ifError(late.error);
  assert.notEqual(late.status, 0);
  assert.deepEqual(progressFile(), after);
  await select(b, goalB, [runB]);
  setGoal(b, runB, null);
  assert.notEqual(report(b, runB, goalB).status, 0);
  await select(b, null, []);
  assert.ok(!JSON.stringify(progressFile()).includes(goalB));
  // Close the workbench panel so its polling cannot consume the delayed metadata reply.
  await read('features', { op: 'close', id, owner });
  await panel.waitFor({ state: 'hidden' });
  await page.getByRole('button', { name: hostOnly.label, exact: true }).click();
  assert.equal((await read('progress/state')).scope, fromB.scope);
  await page.evaluate(() => {
    window.holdMetadata = true;
  });
  const pending = read('progress/state');
  await page.waitForFunction(() => !!window.releaseMetadata);
  await page.getByRole('button', { name: a.label, exact: true }).click();
  await page.evaluate(() => window.releaseMetadata());
  assert.deepEqual(await pending, { scope: null, revision: 0, runs: [] });
  assert.deepEqual((await read('tasks/state')).store, ordinaryBefore);
  assert.deepEqual(errors, []);
  console.log(
    'PASS project selection → scoped progress in the workbench and settings API; same-project guidance, stale writes, unidentified chat and durable finish',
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
  await browser?.close();
  await chrome?.close();
  rmSync(root, { recursive: true, force: true });
}
