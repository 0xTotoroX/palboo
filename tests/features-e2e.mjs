/* [INPUT]: Matching debug binary, private Chromium, legacy edge placement and explicit --native AppKit probe.
 * [OUTPUT]: Real HTTP/CDP ownership, native pickup geometry and all six placement directions, native wake from hidden, draft handoff and task independence.
 * [POS]: Isolated end-to-end acceptance; no real chat, model requests or EventKit writes.
 * [PROTOCOL]: Keep tests/AGENTS.md in sync. */
import { fixtureDebugArgs, fixtureDebugPort } from './fixture-debug-port.mjs';
import { nativeGeometryProbe } from './native-app.mjs';
import { checkDesktopMotion, checkPlacementMotion } from './placement-motion.mjs';
import assert from 'node:assert/strict';
// Independent fixture encoding checks the installed adapter contract.
function cacheFile(key) {
  let bits = '';
  for (const byte of Buffer.from(key)) bits += byte.toString(2).padStart(8, '0');
  const alphabet = 'abcdefghijklmnopqrstuvwxyz234567';
  return (
    bits
      .match(/.{1,5}/g)
      .map((v) => alphabet[parseInt(v.padEnd(5, '0'), 2)])
      .join('') + '.blob'
  );
}
import { spawn, execFileSync } from 'node:child_process';
import { createServer } from 'node:http';
import { readFileSync, writeFileSync, mkdtempSync, mkdirSync, rmSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { tmpdir } from 'node:os';
import { createHash } from 'node:crypto';
import { chromium } from 'playwright';
import { prepareTestBinary } from '../scripts/verify.mjs';
const root = resolve(import.meta.dirname, '..'),
  // Bot URL/cache overrides are deliberately absent from release builds.
  artifact = prepareTestBinary('debug'),
  native = process.argv.includes('--native');
const executablePath = process.env.PALBOO_CHROME_BIN || undefined;
const directory = mkdtempSync(join(tmpdir(), 'buddy-features-')),
  output = join(root, 'target/reports', native ? 'independent-native' : 'features-e2e');
mkdirSync(output, { recursive: true });
const report = { artifact, native, passed: false, checks: [] },
  record = (name) => {
    report.checks.push(name);
    console.log(`PASS ${name}`);
  };
const delay = (ms) => new Promise((r) => setTimeout(r, ms));
async function wait(fn, label) {
  for (let i = 0; i < 150; i++) {
    const result = await fn();
    if (result) return result;
    await delay(100);
  }
  throw Error(label);
}
let botListCalls = 0;
let botCatalog = {
  version: 1,
  account: createHash('sha256').update('fixture').digest('hex'),
  revision: 'r1',
  stale: false,
  bots: ['X 资讯', '随口一问', '通用', '环境运维'].map((name, i) => ({
    id: `bot-${i}`,
    name,
    available: true,
    avatar: { shape: 'cloud', color: 'violet' },
    preview: '合成资料摘要',
    description: `合成简介：${name}`,
  })),
};
const fixture = createServer((req, res) => {
  if (req.url === '/v1/tools/grokbot__list') {
    botListCalls++;
    res.setHeader('Content-Type', 'application/json');
    res.end(
      JSON.stringify({
        toolName: 'grokbot__list',
        isError: false,
        result: { catalog: botCatalog },
      }),
    );
    return;
  }
  res.setHeader('Content-Type', 'text/html');
  res.end(readFileSync(join(root, 'tests/host-fixture.html')));
});
let chrome, browser, service, runtime;
try {
  await new Promise((r) => fixture.listen(0, '127.0.0.1', r));
  chrome = await chromium.launchServer({
    host: '127.0.0.1',
    executablePath,
    headless: true,
    args: fixtureDebugArgs,
  });
  browser = await chromium.connect(chrome.wsEndpoint());
  report.browser = browser.version();
  const context = await browser.newContext({
    locale: 'zh-CN',
    viewport: { width: 1440, height: 960 },
    reducedMotion: 'reduce',
  });
  const page = await context.newPage();
  const errors = [];
  page.on('pageerror', (e) => errors.push(e.message));
  await page.goto(`http://127.0.0.1:${fixture.address().port}/fixture`);
  await page.evaluate(() => {
    const workspace = document.querySelector('.workspace');
    workspace.classList.add('app-shell-main-content-frame');
    const row = document.createElement('div');
    row.style.cssText = 'display:flex;flex-direction:row;height:100%;min-width:0';
    const content = document.createElement('div');
    content.style.cssText = 'flex:1;min-width:0;display:flex;flex-direction:column;height:100%';
    content.append(...workspace.childNodes);
    content.append(content.querySelector('.composer'));
    content.querySelector('.composer').style.width = 'min(760px, 100%)';
    row.append(content);
    workspace.append(row);
  });
  const cdp = await context.newCDPSession(page);
  const { targetInfo } = await cdp.send('Target.getTargetInfo');
  const debugPort = fixtureDebugPort(chrome);
  await cdp.detach();
  writeFileSync(
    join(directory, 'config.json'),
    JSON.stringify({
      cdpEndpoint: `http://127.0.0.1:${debugPort}`,
      targetId: targetInfo.targetId,
      stepwise: {
        enabled: true,
        answerOutlineEnabled: true,
        quickPromptsEnabled: true,
        generationMode: 'manual',
      },
    }),
  );
  const env = { ...process.env };
  writeFileSync(join(directory, 'model-control.json'), JSON.stringify({ enabled: true }));
  writeFileSync(
    join(directory, 'panel.json'),
    JSON.stringify({
      language: 'zh-CN',
      revision: 1,
      ui: {
        layoutMode: 'capsule',
        open: true,
        width: 620,
        height: 520,
        dockLayout: { group: 'split', active: 'next', mode: 'horizontal', first: 'next' },
      },
    }),
  );
  for (const key of Object.keys(env))
    if (/^(PALBOO_|CODEX_BUDDY_|COMPANION_)/.test(key)) delete env[key];
  env.HOME = join(directory, 'agent-home');
  env.CODEX_HOME = join(env.HOME, '.codex');
  const policyDir = join(env.CODEX_HOME, 'palboo');
  const legacySkill = join(env.CODEX_HOME, 'skills/palboo');
  const adapters = join(env.HOME, '.config/palboo/agent-adapters');
  for (const path of [policyDir, legacySkill, adapters]) mkdirSync(path, { recursive: true });
  writeFileSync(join(policyDir, 'delegation.json'), 'false');
  writeFileSync(join(legacySkill, 'SKILL.md'), 'synthetic fixture');
  const localAdapter = join(adapters, 'fixture.json');
  writeFileSync(localAdapter, JSON.stringify({ command: ['/usr/bin/false'] }));
  env.PALBOO_LAUNCHER_HOME = join(directory, 'launcher');
  env.PALBOO_PANEL_TEST = native ? '1' : 'headless';
  env.PALBOO_TEST_GROKBOT_CACHE = directory;
  env.PALBOO_TEST_GROKBOT_URL = `http://127.0.0.1:${fixture.address().port}`;
  service = spawn(
    artifact.binary,
    ['--data-dir', directory, 'serve', '--port', '0', '--allow-fixture'],
    { env, stdio: 'ignore' },
  );
  runtime = await wait(() => {
    try {
      return JSON.parse(readFileSync(join(directory, 'runtime.json'), 'utf8'));
    } catch {
      return null;
    }
  }, 'service startup');
  const base = `http://127.0.0.1:${runtime.port}`;
  async function api(path, data) {
    const response = await fetch(`${base}/api/${path}`, {
      method: data === undefined ? 'GET' : 'POST',
      headers: { Authorization: `Bearer ${runtime.token}`, 'Content-Type': 'application/json' },
      body: data === undefined ? undefined : JSON.stringify(data),
    });
    const value = await response.json();
    if (!response.ok) throw Error(value.message || JSON.stringify(value));
    return value;
  }
  const state = () => api('features', { op: 'state' }),
    entry = async (id) => (await state()).features.find((e) => e.id === id);
  await page.waitForFunction(() => window.__companionFloatingPanel?.state.runtimeActive);
  await page.waitForFunction(() => window.__companionFloatingPanel?.state.outlineItems.length > 0);
  await wait(async () => {
    const current = await state();
    return (
      current.mainManaged &&
      current.mainPlacement === 'overlay' &&
      ['outline', 'next', 'prompts'].every((id) =>
        current.features.some((e) => e.id === id && e.open && e.placement === 'overlay'),
      )
    );
  }, 'old overlay did not adopt the shared workspace with Stepwise still enabled');
  const tabs = page.locator('.csw-feature-panes [data-pane-tab]');
  const nextTab = tabs.and(page.locator('[data-pane-tab="next"]'));
  const outlineTab = tabs.and(page.locator('[data-pane-tab="outline"]'));
  await nextTab.waitFor();
  const nextViewOnOpen = page.locator('[data-feature="next"]');
  const empty = nextViewOnOpen.getByText('点「生成建议」获取下一步。', { exact: true });
  await empty.waitFor();
  const size = await page.locator('.csw-panel').boundingBox();
  assert.ok(Math.abs(size.width - 620) < 2 && Math.abs(size.height - 520) < 2);
  assert.equal(await page.locator('.csw-feature-controls').count(), 0);
  assert.equal(await nextViewOnOpen.locator('.csw-quick-prompts').count(), 0);
  assert.ok((await nextTab.boundingBox()).x < (await outlineTab.boundingBox()).x);
  assert.ok(
    (await empty.evaluate((el) => {
      const text = el.getBoundingClientRect();
      const body = el.closest('.feature-body').getBoundingClientRect();
      return Math.hypot(
        text.x + text.width / 2 - body.x - body.width / 2,
        text.y + text.height / 2 - body.y - body.height / 2,
      );
    })) < 2,
    'empty suggestions should be centered in the content area',
  );
  await tabs.and(page.locator('[data-pane-tab="prompts"]')).click();
  await page
    .locator('[data-feature="prompts"]')
    .getByRole('button', { name: '继续', exact: true })
    .waitFor();
  const restoredModel = await entry('model');
  assert.equal(restoredModel.placement, 'edge');
  assert.equal(restoredModel.open, true);
  record(
    'legacy floating layout, separate quick phrases and model edge survive cold startup with Stepwise enabled',
  );
  // Count only work initiated by the embedded panel on the isolated CDP target.
  report.idlePanel = await page.evaluate(async () => {
    const panel = window.__companionFloatingPanel;
    const originalRequest = window.__companionDesktopRequest,
      originalExport = panel.exportPanelState;
    const counts = { states: 0, exports: 0 };
    window.__companionDesktopRequest = (path, p, ...rest) => {
      if (path === '/features' && p?.op === 'state') counts.states++;
      return originalRequest(path, p, ...rest);
    };
    panel.exportPanelState = (...args) => {
      counts.exports++;
      return originalExport(...args);
    };
    try {
      await new Promise((resolve) => setTimeout(resolve, 7000));
      return counts;
    } finally {
      window.__companionDesktopRequest = originalRequest;
      panel.exportPanelState = originalExport;
    }
  });
  assert.ok(
    report.idlePanel.states <= 2 && report.idlePanel.exports <= 2,
    JSON.stringify(report.idlePanel),
  );
  if (!native) {
    assert.equal((await api('surfaces', { op: 'window' })).pid, null);
    assert.equal((await state()).mainWindow.pid, null);
    record('headless legacy edge restore keeps the model open without a native window process');
  }
  const controls = (body) => api('workbench', body);
  const menuState = () => controls({ op: 'state' });
  const blocked = await fetch(`${base}/api/workbench`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ op: 'hide' }),
  });
  assert.equal(blocked.status, 401, 'an unauthenticated caller cannot hide the workbench');
  // The remaining ownership and Bot cases use the original fixture with Stepwise disabled.
  const disabling = Date.now();
  await api('settings', { enabled: false });
  await wait(async () => {
    const next = await entry('next');
    return !next.open && !next.pending;
  }, 'Stepwise closes before the placement cases');
  report.settingsCloseMs = Date.now() - disabling;
  assert.ok(report.settingsCloseMs < 4500, 'close acknowledged before the backend timeout');
  const switching = Date.now();
  execFileSync(artifact.binary, [
    '--data-dir',
    directory,
    'config',
    'set',
    'layout',
    '--json',
    JSON.stringify({ op: 'main-placement', placement: 'sidebar' }),
  ]);

  await wait(async () => {
    const current = await state();
    return current.mainPlacement === 'sidebar' && !current.pendingPlacement;
  }, 'adopted workspace did not move to the sidebar');
  await page.waitForFunction(() => window.__companionFloatingPanel?.state.dockStatus === 'open');
  report.cliSwitchMs = Date.now() - switching;
  assert.ok(report.cliSwitchMs < 4000, 'external CLI move completes before idle reconciliation');
  record('isolated idle counts, settings close and CLI placement through desktop notifications');
  assert.equal(await page.locator('[data-palboo-dock]').count(), 1);
  assert.ok(await page.locator('.csw-panel').isVisible());
  let tasks = await api('tasks/state');
  await api('tasks/command', {
    op: 'modules',
    revision: tasks.store.revision,
    boardEnabled: true,
    syncEnabled: false,
  });
  tasks = await api('tasks/state');
  await api('tasks/command', {
    op: 'create',
    revision: tasks.store.revision,
    fields: {
      title: '隔离验收任务',
      notes: '保留原内容',
      due: null,
      priority: 0,
      column: 'todo',
      completed: false,
    },
  });
  await wait(async () => {
    const e = await entry('board');
    return e?.open && !e.pending && e.placement === 'sidebar';
  }, 'enabled board joins the shared sidebar');
  await api('features', { op: 'move', id: 'board', placement: 'overlay' });
  await wait(async () => {
    const e = await entry('board');
    return e?.open && !e.pending;
  }, 'board ready');
  const board = page.locator('[data-feature="board"]');
  await page.locator('.csw-feature-panes [data-pane-tab="board"]').click();
  await page.locator('.board-list-add').first().click();
  await board.getByRole('textbox', { name: '添加待办', exact: true }).fill('仍未保存的草稿');

  const before = await api('tasks/state');
  const original = await entry('board');
  const destination = native ? 'desktop' : 'sidebar';
  await api('features', { op: 'move', id: 'board', placement: destination });
  const moved = await wait(async () => {
    const e = await entry('board');
    return e.placement === destination && !e.pending && e;
  }, 'destination automatically ready');
  assert.notEqual(moved.owner, original.owner);
  assert.ok(
    (await state()).features
      .filter((e) => e.placement !== 'edge')
      .every((e) => e.placement === destination),
  );
  assert.equal(moved.view.board.quickAdd.title, '仍未保存的草稿');
  assert.deepEqual((await api('tasks/state')).store, before.store);
  record('external placement waits for source draft and commits a new owner without task writes');
  await assert.rejects(() =>
    api('features', {
      op: 'action',
      id: 'board',
      owner: original.owner,
      data: { op: 'archive', id: before.store.tasks[0].id, archived: true },
    }),
  );
  record('late source writes are rejected');
  const helper = native ? nativeGeometryProbe() : null;
  if (native) {
    const lease = await api('features', { op: 'window', id: 'board', owner: moved.owner });
    assert.ok(lease.pid);
    const outlineLease = await api('features', {
      op: 'window',
      id: 'outline',
      owner: (await entry('outline')).owner,
    });
    assert.equal(outlineLease.pid, lease.pid, 'all main features share one native process');
    const windows = await wait(() => {
      const rows = JSON.parse(
        execFileSync(helper, ['windows', String(lease.pid), '--background-only'], {
          encoding: 'utf8',
        }),
      );
      return rows.some((w) => w.kCGWindowBounds.Width >= 320) && rows;
    }, 'native feature window visible');
    assert.equal(
      windows.filter((w) => w.kCGWindowBounds.Width >= 320).length,
      1,
      'only one visible main window',
    );
    report.windows = windows;
    assert.ok(windows.some((w) => w.kCGWindowBounds.Width >= 320));
    record('actual Wry window loaded the feature page and completed readiness');
    const windowVisible = () =>
      JSON.parse(
        execFileSync(helper, ['windows', String(lease.pid), '--background-only'], {
          encoding: 'utf8',
        }),
      ).some((w) => w.kCGWindowBounds.Width >= 320);
    await wait(async () => {
      const menu = await menuState();
      return menu.visible && !menu.busy;
    }, 'main window visible receipt');
    await controls({ op: 'hide' });
    await wait(() => !windowVisible(), 'hide native workspace without moving');
    assert.equal((await menuState()).visible, false);
    assert.equal((await state()).mainWindow.pid, lease.pid);
    await controls({ op: 'show' });
    await wait(windowVisible, 'restore the same native workspace');
    assert.equal((await entry('board')).owner, moved.owner);
    record('native menu hide/show confirmed by WindowServer with one unchanged owner');
    const revealed = await api('features', { op: 'reveal', id: 'board' });
    assert.equal(revealed.features.find((e) => e.id === 'board').owner, moved.owner);
    assert.equal(
      (await api('features', { op: 'window', id: 'board', owner: moved.owner })).pid,
      lease.pid,
    );
    record('reveal reuses the native process');
    for (const kind of ['new-chat', 'dots']) {
      await page.evaluate((kind) => {
        window.scopeThread = document.querySelector('.thread-scroll-container');
        window.scopeThreadParent = window.scopeThread.parentElement;
        window.scopeThreadNext = window.scopeThread.nextSibling;
        window.scopeThread.remove();
        const form = document.querySelector('#composer-form');
        form.setAttribute('data-codex-composer-root', '');
        if (kind === 'dots') form.classList.add('messaging-root', 'messaging-embedded');
      }, kind);
      await page.waitForFunction(
        (kind) => window.__companionFloatingPanel.desktopStatus().pageKind === kind,
        kind,
      );
      assert.equal((await state()).scopeAllowed, true);
      assert.ok(
        JSON.parse(
          execFileSync(helper, ['windows', String(lease.pid), '--background-only'], {
            encoding: 'utf8',
          }),
        ).some((w) => w.kCGWindowBounds.Width >= 320),
        `desktop stays visible in ${kind}`,
      );
      assert.equal((await entry('board')).owner, moved.owner);
      await page.evaluate(() => {
        window.scopeThreadParent.insertBefore(window.scopeThread, window.scopeThreadNext);
        document
          .querySelector('#composer-form')
          .classList.remove('messaging-root', 'messaging-embedded');
      });
    }
    record('new-chat and Dots keep the same native workspace visible');
    // Capture only geometry from the synthetic host, including the destination
    // that the real backend passes before it retires the native lease.
    await page.evaluate(() => {
      const panel = window.__companionFloatingPanel;
      const read = panel.panelWindowAnchor;
      panel.panelWindowAnchor = (destination) => {
        const rect = read(destination);
        if (destination) window.returnAnchor = { destination, rect };
        return rect;
      };
    });
  }
  const checkLanding = async (destination) => {
    await page.locator(`.csw-workbench[data-inline-menu="${destination}"]`).waitFor();
    const { expected, actual } = await page.evaluate(() => ({
      expected: window.returnAnchor,
      actual: window.__companionFloatingPanel.panelWindowAnchor(),
    }));
    assert.equal(expected?.destination, destination);
    assert.ok(expected.rect && actual, 'the returning window has a visible host destination');
    for (const key of ['x', 'y', 'width', 'height'])
      assert.ok(
        Math.abs(expected.rect[key] - actual[key]) < 1,
        JSON.stringify({ destination, expected, actual }),
      );
  };
  await api('features', { op: 'move', id: 'board', placement: 'overlay' });
  await wait(async () => {
    const e = await entry('board');
    return e.placement === 'overlay' && !e.pending;
  }, 'return to host');
  if (native)
    assert.equal(
      (await state()).mainWindow.pid,
      null,
      'return retires the desktop lease before another move',
    );

  assert.equal(
    await board.getByRole('textbox', { name: '添加待办', exact: true }).inputValue(),
    '仍未保存的草稿',
  );

  record('round trip restores the original unsaved task snapshot and draft');
  if (native) {
    await checkLanding('overlay');
    for (const id of ['outline', 'next', 'model']) {
      if (id === 'next') {
        const settings = await api('settings');
        await api('settings', {
          expectedRevision: settings.configurationRevision,
          enabled: true,
          generationMode: 'manual',
        });
      }
      if (id === 'model') {
        const model = await api('model-control/state');
        await api('model-control/preferences', {
          revision: model.revision,
          patch: { enabled: true },
        });
      }
      await wait(async () => !(await entry(id))?.pending, `${id} enabled and ready`);
      await api('features', { op: 'move', id, placement: 'desktop' });
      const feature = await wait(async () => {
        const e = await entry(id);
        return e?.placement === 'desktop' && !e.pending && e;
      }, `${id} native ready`);
      const lease = await api('features', { op: 'window', id, owner: feature.owner });
      await wait(
        () =>
          JSON.parse(
            execFileSync(helper, ['windows', String(lease.pid), '--background-only'], {
              encoding: 'utf8',
            }),
          ).some((w) => w.kCGWindowBounds.Width >= 320),
        `${id} native visible`,
      );
      await api('features', { op: 'move', id, placement: 'sidebar' });
      await wait(async () => {
        const e = await entry(id);
        return e.placement === 'sidebar' && !e.pending;
      }, `${id} returned`);
      await checkLanding('sidebar');
      assert.equal(
        (await state()).mainWindow.pid,
        null,
        'no departing desktop process can be reused',
      );
      record(`${id} native view automatically readies and returns to sidebar`);
    }
  }
  if (native) {
    for (const id of ['board', 'outline', 'next', 'model']) {
      await api('features', { op: 'move', id, placement: 'edge' });
      await wait(async () => {
        const e = await entry(id);
        return e?.placement === 'edge' && !e.pending;
      }, `${id} edge ready`);
    }
    const edgePid = (await api('surfaces', { op: 'window' })).pid;
    assert.ok(edgePid);
    const edgeVisible = () =>
      JSON.parse(
        execFileSync(helper, ['windows', String(edgePid)], {
          encoding: 'utf8',
        }),
      ).some((w) => w.kCGWindowBounds.Width > 0);
    await wait(edgeVisible, 'edge initially visible');
    for (const kind of ['new-chat', 'dots']) {
      await page.evaluate((kind) => {
        window.scopeThread.remove();
        if (kind === 'dots')
          document
            .querySelector('#composer-form')
            .classList.add('messaging-root', 'messaging-embedded');
      }, kind);
      await page.waitForFunction(
        (kind) => window.__companionFloatingPanel.desktopStatus().pageKind === kind,
        kind,
      );
      await wait(edgeVisible, `edge remains visible in ${kind}`);
      assert.equal((await api('surfaces', { op: 'window' })).pid, edgePid);
      await page.evaluate(() => {
        window.scopeThreadParent.insertBefore(window.scopeThread, window.scopeThreadNext);
        document
          .querySelector('#composer-form')
          .classList.remove('messaging-root', 'messaging-embedded');
      });
    }
    record('new-chat and Dots keep the same native edge window visible');
    assert.equal((await entry('board')).view.board.quickAdd.title, '仍未保存的草稿');
    await api('model-control/close', {});
    await wait(async () => !(await entry('model')).open, 'model close acknowledged');
    const boardOwner = (await entry('board')).owner;
    assert.equal((await entry('board')).open, true);
    assert.equal(
      (await api('features', { op: 'read', id: 'board', owner: boardOwner })).store.tasks.length,
      1,
    );
    await api('features', { op: 'move', id: 'board', placement: 'overlay' });
    await wait(async () => {
      const e = await entry('board');
      return e.placement === 'overlay' && !e.pending;
    }, 'board returns from edge');
    await api('features', { op: 'reveal', id: 'board' });

    assert.equal(
      await board.getByRole('textbox', { name: '添加待办', exact: true }).inputValue(),
      '仍未保存的草稿',
    );

    await assert.rejects(() =>
      api('features', { op: 'save', id: 'board', owner: boardOwner, view: {} }),
    );
    assert.deepEqual((await api('tasks/state')).store, before.store);
    record(
      'all four features share edge, disabling model preserves board, edge round trip retains draft and rejects stale owner',
    );
  }
  // Both legacy bridge and shared feature editor save only quick prompts.
  let quickSettings = await api('settings');
  const legacySaved = await page.evaluate(
    (settings) =>
      window.__companionDesktopRequest('/settings/set', {
        quickPrompts: [
          { label: '继续', prompt: '继续' },
          { label: '执行', prompt: '执行' },
        ],
        expectedRevision: settings.configurationRevision,
      }),
    quickSettings,
  );
  assert.equal(legacySaved.settings.quickPrompts.length, 2);
  assert.equal(legacySaved.settings.generationRevision, quickSettings.generationRevision);
  const staleQuick = await page.evaluate(
    (settings) =>
      window.__companionDesktopRequest('/settings/set', {
        quickPrompts: [],
        expectedRevision: settings.configurationRevision,
      }),
    quickSettings,
  );
  assert.ok(staleQuick.error);
  quickSettings = await api('settings', {
    enabled: false,
    answerOutlineEnabled: false,
    quickPromptsEnabled: true,
    generationMode: 'manual',
  });
  await wait(async () => {
    const e = await entry('prompts');
    return e.open && !e.pending;
  }, 'next enabled before moving');
  await api('features', { op: 'move', id: 'prompts', placement: 'sidebar' });
  await wait(async () => {
    const e = await entry('prompts');
    return e.open && !e.pending && e.placement === 'sidebar';
  }, 'next editor ready');
  await page.locator('.csw-feature-panes [data-pane-tab="prompts"]').click();
  const nextView = page.locator('[data-feature="prompts"]');
  await nextView.getByRole('button', { name: '添加快捷指令', exact: true }).click();
  await nextView.getByLabel('快捷指令名称', { exact: true }).fill('检查');
  await nextView.getByLabel('快捷指令内容', { exact: true }).fill('检查当前方案');
  await nextView.getByRole('button', { name: '保存', exact: true }).click();
  await nextView.getByRole('button', { name: '检查', exact: true }).waitFor();
  const quickSaved = await api('settings');
  assert.equal(quickSaved.quickPrompts[2].prompt, '检查当前方案');
  assert.equal(quickSaved.generationRevision, quickSettings.generationRevision);
  assert.equal(
    JSON.parse(readFileSync(join(directory, 'config.json'), 'utf8')).stepwise.quickPrompts[2].label,
    '检查',
  );
  record(
    'quick prompt editor and legacy bridge persist guarded changes without invalidating suggestions',
  );
  const quickComposer = page.getByRole('textbox', { name: '测试草稿' });
  await quickComposer.fill('保留草稿');
  const quickSends = await page.evaluate(() => window.submitCount);
  await nextView.getByRole('button', { name: '检查', exact: true }).click();
  await wait(
    async () => (await quickComposer.innerText()).includes('检查当前方案'),
    'standalone quick fill while next and outline disabled',
  ).catch(async (error) => {
    report.quickFillFailure = await page.evaluate(() => ({
      snapshot: window.__companionFloatingPanel?.exportPanelState(),
      diagnostics: window.__companionFloatingPanel?.diagnostics(),
    }));
    report.quickFillFailure.text = await nextView.innerText();
    throw error;
  });
  assert.match(await quickComposer.innerText(), /^保留草稿\n检查当前方案$/);
  assert.equal(await page.evaluate(() => window.submitCount), quickSends);
  await quickComposer.fill('');
  record(
    'standalone quick phrases fill with Stepwise and outline disabled and preserve existing drafts',
  );
  await api('settings', { enabled: true });
  const callsBeforeLocal = botListCalls;
  const setDelegation = async (enabled) => {
    const status = await api('agent-delegation');
    await api('agent-delegation', { enabled, expectedRevision: status.revision });
  };
  await setDelegation(true);
  const localCatalog = await api('features', { op: 'bots-catalog' });
  const expected = { id: 'fixture', name: 'fixture', available: true };
  assert.deepEqual(
    localCatalog.localAgents.find((r) => r.id === expected.id),
    expected,
  );
  assert.equal(localCatalog.localEnabled, true);
  assert.equal(localCatalog.botEnabled, false);
  assert.deepEqual(localCatalog.bots, []);
  await wait(async () => {
    const e = await entry('bots');
    return e?.open && !e.pending && (await page.evaluate(() => !!window.__palbooBots));
  }, 'local-only panel and host bridge');
  const localOwner = (await entry('bots')).owner;
  const localView = await api('features', { op: 'read', id: 'bots', owner: localOwner });
  assert.deepEqual(localView.snapshot.localAgents, localCatalog.localAgents);
  const localEditor = page.getByRole('textbox', { name: '测试草稿' });
  await localEditor.fill('原草稿');
  const localSends = await page.evaluate(() => window.submitCount);
  const select = {
    ...localView.snapshot.target,
    action: 'select-local',
    agentId: 'fixture',
    agent: 'fixture',
  };
  const selectRequest = (data, owner = localOwner) =>
    api('features', { op: 'action', id: 'bots', owner, data });
  await assert.rejects(selectRequest(select, 'previous-owner'));
  await assert.rejects(selectRequest({ ...select, threadId: 'previous-chat' }));
  await assert.rejects(selectRequest({ ...select, token: 'previous-composer' }));
  await assert.rejects(selectRequest({ ...select, agent: 'renamed' }));
  for (const action of ['ask', 'followup', 'check', 'stop', 'refresh', 'latest-reply', 'open-app'])
    await assert.rejects(selectRequest({ ...select, action }));
  assert.equal(await localEditor.innerText(), '原草稿');
  await selectRequest(select);
  await selectRequest(select);
  assert.equal((await localEditor.innerText()).trimEnd(), '原草稿@fixture');
  writeFileSync(localAdapter, JSON.stringify({ command: ['/missing/fixture-agent'] }));
  await assert.rejects(selectRequest(select));
  rmSync(localAdapter);
  await assert.rejects(selectRequest(select));
  assert.equal(await page.evaluate(() => window.submitCount), localSends);
  assert.equal(botListCalls, callsBeforeLocal);
  await api('settings', { grokbotEnabled: true });
  assert.equal((await entry('bots')).owner, localOwner);
  await api('settings', { grokbotEnabled: false });
  const stillLocal = await entry('bots');
  assert.equal(stillLocal.owner, localOwner);
  assert.ok(stillLocal.open && !stillLocal.closing && !stillLocal.pending);
  await setDelegation(false);
  await assert.rejects(selectRequest(select));
  await wait(async () => {
    const e = await entry('bots');
    return (
      !e.open && !e.closing && !e.pending && !(await page.evaluate(() => !!window.__palbooBots))
    );
  }, 'both disabled, panel closed and bridge removed');
  await localEditor.fill('');
  record(
    'local-only real owner/HTTP/CDP fill, stale adapter and disabled Bot operations, zero sends and zero BDK calls',
  );
  const botSettings = await api('settings');
  assert.equal(botSettings.grokbotEnabled, false);
  const botEnabled = await api('settings', {
    grokbotEnabled: true,
    expectedRevision: botSettings.configurationRevision,
  });
  assert.equal(botEnabled.generationRevision, botSettings.generationRevision);
  await wait(async () => {
    const e = await entry('bots');
    return e?.open && !e.pending;
  }, 'Bot feature ready');
  assert.equal((await api('agent-delegation/master')).enabled, true);
  await api('agent-delegation/master', { enabled: false });
  const paused = await api('features', { op: 'bots-catalog' });
  assert.deepEqual(
    { local: paused.localEnabled, bot: paused.botEnabled, targets: paused.localAgents },
    { local: false, bot: false, targets: [] },
  );
  assert.equal((await api('settings')).grokbotEnabled, true);
  assert.equal((await api('agent-delegation')).enabled, false);
  await assert.rejects(api('features', { op: 'reveal', id: 'bots' }));
  await wait(
    () => page.evaluate(() => !window.__palbooBots),
    'master pause removes the Bot bridge while preserving the independent setting',
  );
  await api('agent-delegation/master', { enabled: true });
  await wait(async () => {
    const e = await entry('bots');
    return e?.open && !e.pending && (await page.evaluate(() => !!window.__palbooBots));
  }, 'saved Bot availability resumes');
  assert.equal((await api('agent-delegation')).enabled, false);
  record('delegation master gates real catalog, reveal and host bridge and restores child choices');
  const botEntry = await entry('bots');
  const botRead = () => api('features', { op: 'read', id: 'bots', owner: botEntry.owner });
  const botView = await botRead();
  assert.equal(botView.snapshot.target.threadId, 'fixture-thread-a');
  assert.deepEqual(
    botView.snapshot.bots.map((b) => b.name),
    ['X 资讯', '随口一问', '通用', '环境运维'],
  );
  const composer = page.getByRole('textbox', { name: '测试草稿' });
  await composer.fill('保留我的原草稿');
  const sends = await page.evaluate(() => window.submitCount);
  assert.equal(botView.snapshot.bots[2].current, null);
  await api('features', {
    op: 'action',
    id: 'bots',
    owner: botEntry.owner,
    data: {
      ...botView.snapshot.target,
      botId: 'bot-2',
      revision: 'r1',
      agent: '通用',
      action: 'followup',
    },
  });
  assert.equal(await composer.innerText(), '保留我的原草稿\n追问@通用：');
  assert.equal(await page.evaluate(() => window.submitCount), sends);
  record(
    'existing Bot replies allow guarded follow-up without an in-memory call or automatic send',
  );
  await composer.fill('保留我的原草稿');
  await composer.press('Home');
  await composer.press('ArrowRight');
  await api('features', {
    op: 'action',
    id: 'bots',
    owner: botEntry.owner,
    data: {
      ...botView.snapshot.target,
      botId: 'bot-2',
      revision: 'r1',
      agent: '通用',
      action: 'ask',
    },
  });
  assert.equal(await composer.innerText(), '保@通用 留我的原草稿');
  assert.equal(await page.evaluate(() => window.submitCount), sends);
  await assert.rejects(
    api('features', {
      op: 'action',
      id: 'bots',
      owner: 'stale-owner',
      data: {
        ...botView.snapshot.target,
        botId: 'bot-2',
        revision: 'r1',
        agent: '通用',
        action: 'ask',
      },
    }),
  );
  await assert.rejects(
    api('features', {
      op: 'action',
      id: 'bots',
      owner: 'stale-owner',
      data: { action: 'open-app' },
    }),
  );
  await assert.rejects(
    api('features', {
      op: 'action',
      id: 'bots',
      owner: botEntry.owner,
      data: { ...botView.snapshot.target, token: 'stale-composer', agent: '通用', action: 'ask' },
    }),
  );
  const reportBotFinished = (id = 'synthetic-bot-call') =>
    page.evaluate((id) => {
      const item = {
        type: 'mcpToolCall',
        id,
        server: 'grokbot',
        tool: 'call_tool',
        arguments: { toolName: 'grokbot__ask', input: { agent: '通用' } },
        result: {
          content: [
            {
              type: 'text',
              text: JSON.stringify({
                toolName: 'grokbot__ask',
                result: {
                  agent: '通用',
                  status: 'finished',
                  reply: 'DO_NOT_PROJECT',
                  earlierReplies: ['DO_NOT_PROJECT'],
                },
              }),
            },
          ],
        },
      };
      window.dispatchEvent(
        new MessageEvent('message', {
          source: window,
          data: {
            type: 'mcp-notification',
            hostId: 'local',
            method: 'item/started',
            params: {
              threadId: 'fixture-thread-a',
              turnId: 'synthetic-bot-turn',
              item: { ...item, result: undefined },
            },
          },
        }),
      );
      window.dispatchEvent(
        new MessageEvent('message', {
          source: window,
          data: {
            type: 'mcp-notification',
            hostId: 'local',
            method: 'item/completed',
            params: { threadId: 'fixture-thread-a', turnId: 'synthetic-bot-turn', item },
          },
        }),
      );
    }, id);
  await reportBotFinished();
  const returned = await botRead();
  assert.equal(returned.snapshot.bots[2].current.status, 'finished');
  assert.doesNotMatch(JSON.stringify(returned), /DO_NOT_PROJECT/);
  await page.locator('.csw-feature-panes [data-pane-tab="bots"]').click();
  await page.getByRole('button', { name: '通用', exact: true }).waitFor();
  await page.getByRole('status', { name: '已回复', exact: true }).waitFor();
  assert.equal(
    await page.locator('[data-feature="bots"] textarea,[data-feature="bots"] input').count(),
    0,
  );
  const botGeometry = await page.locator('[data-feature="bots"] .palboo-bot').evaluateAll((rows) =>
    rows.map((row) => {
      const label = row.querySelector('.palboo-bot-select > span:last-child');
      const status = row.querySelector('.palboo-bot-avatar-status[role="status"]');
      const action = row.querySelector('.palboo-bot-actions button');
      return {
        label: label.getBoundingClientRect().left,
        inset: label.getBoundingClientRect().left - row.getBoundingClientRect().left,
        status: status ? status.getBoundingClientRect().left : null,
        action: action?.getBoundingClientRect().left,
        hidden: !action || getComputedStyle(action.parentElement).visibility === 'hidden',
      };
    }),
  );
  assert.ok(botGeometry.every((row) => Math.abs(row.inset - 36) < 1));
  assert.equal(botGeometry.filter((row) => row.status !== null).length, 1);
  assert.ok(Math.abs(botGeometry[2].label - botGeometry[2].status - 36) < 1);
  assert.ok(botGeometry.every((row) => row.hidden));
  assert.equal(await page.locator('.palboo-bot-tools').count(), 0);
  await page.getByRole('button', { name: '通用', exact: true }).hover();
  const followup = page
    .getByRole('group', { name: '通用', exact: true })
    .getByRole('button', { name: '追问', exact: true });
  await followup.waitFor();
  const followupData = {
    ...returned.snapshot.target,
    botId: 'bot-2',
    revision: 'r1',
    agent: '通用',
    action: 'followup',
    key: returned.snapshot.bots[2].current.key,
  };
  const beforeFollowup = await composer.innerText();
  await assert.rejects(
    api('features', { op: 'action', id: 'bots', owner: 'stale-owner', data: followupData }),
  );
  await assert.rejects(
    api('features', {
      op: 'action',
      id: 'bots',
      owner: botEntry.owner,
      data: { ...followupData, key: 'stale-call' },
    }),
  );
  assert.equal(await composer.innerText(), beforeFollowup);
  await followup.click();
  const followupPrompt = '追问@通用，沿用本聊天中对该 Bot 的上一次调用和上下文，不要新建会话：';
  await wait(async () => (await composer.innerText()).endsWith(followupPrompt), 'follow-up draft');
  assert.equal(await composer.innerText(), `${beforeFollowup}\n${followupPrompt}`);
  assert.equal(await composer.evaluate((node) => document.activeElement === node), true);
  await page.keyboard.type('请补充一个例子');
  const followupDraft = await composer.innerText();
  assert.equal(followupDraft, `${beforeFollowup}\n${followupPrompt}请补充一个例子`);
  await page.getByRole('button', { name: '通用', exact: true }).hover();
  await followup.click();
  await wait(
    () => composer.evaluate((node) => document.activeElement === node),
    'repeated follow-up focuses composer',
  );
  assert.equal(await composer.innerText(), followupDraft);
  assert.equal(await page.evaluate(() => window.submitCount), sends);
  record(
    'Bot follow-up crosses owner-checked HTTP/CDP, preserves draft and focuses without sending',
  );
  await page.mouse.move(0, 0);
  assert.doesNotMatch(await page.locator('[data-feature="bots"]').innerText(), /已回复|追问/);
  await page.locator('[data-feature="bots"]').screenshot({ path: join(output, 'palboo-bots.png') });
  assert.equal(await page.locator('[data-feature="bots"] details').count(), 0);
  assert.equal(await page.locator('[data-refresh="bots"]').count(), 0);
  assert.equal(await page.locator('.palboo-bot-preview').count(), 0);
  assert.equal(await page.locator('.palboo-bot-history').count(), 1);
  const botHeader = page.locator('.csw-feature-header-actions').filter({
    has: page.locator('.palboo-bot-history'),
  });
  assert.equal(await botHeader.locator('.palboo-bot-open').count(), 1);
  assert.equal(
    (await botHeader.innerText()).trim(),
    '',
    'Bot header actions have no visible captions',
  );
  assert.equal(await page.locator('.palboo-bots .palboo-bot-toolbar').count(), 0);
  const botTop = await page.locator('.palboo-bot').first().boundingBox();
  const botHead = await botHeader.boundingBox();
  assert.ok(
    botTop.y >= botHead.y && botTop.y - (botHead.y + botHead.height) <= 24,
    'Bot content begins directly below the existing header without a second toolbar or padding',
  );
  await page.getByRole('button', { name: '最近消息', exact: true }).click();
  assert.equal(await page.locator('.palboo-bot-select').count(), 0);
  assert.equal(await page.locator('.palboo-bot-preview').count(), 4);
  assert.ok(
    (await page.locator('.palboo-bot-preview').allTextContents()).every(
      (text) => text === '合成资料摘要',
    ),
  );
  const cache = (key, schemaVersion, value) =>
    writeFileSync(join(directory, cacheFile(key)), JSON.stringify({ schemaVersion, value }));
  cache('sand.client.slice.client-meta.account-slot', 1, 'fixture');
  cache('sand.client.slice.account.fixture.roster.last-roster', 4, {
    rows: [{ id: 'bot-2', name: '通用', newestEntryId: 'e2' }],
  });
  const fullReply = '# 合成完整回答\n\n' + '完整正文。\n\n'.repeat(100) + 'END_OF_FULL_REPLY';
  cache('sand.client.slice.account.fixture.transcript.replicas.bot-2', 1, {
    entries: [
      { id: 'e1', seq: 1, kind: 'message', role: 'user', requestId: 'r0' },
      {
        id: 'e2',
        seq: 2,
        kind: 'send-message',
        requestId: 'r1',
        message: { type: 'text', content: fullReply },
      },
    ],
    precedingTimestampMs: 0,
  });
  const draftBeforeReading = await composer.innerText();
  await page.getByRole('button', { name: '查看「通用」的完整回答', exact: true }).click();
  await page.getByRole('heading', { name: '合成完整回答', exact: true }).waitFor();
  assert.match(await page.locator('.palboo-bot-markdown').textContent(), /END_OF_FULL_REPLY/);
  assert.equal(await composer.innerText(), draftBeforeReading);
  assert.equal(await page.evaluate(() => window.submitCount), sends);
  await assert.rejects(
    api('features', {
      op: 'action',
      id: 'bots',
      owner: 'stale-owner',
      data: { action: 'latest-reply', botId: 'bot-2', agent: '通用', revision: 'r1' },
    }),
  );
  await page.getByRole('button', { name: '返回最近消息', exact: true }).click();
  record('Bot full reply uses the guarded read path and preserves the main composer');
  await page.getByRole('button', { name: '返回 Bot 列表', exact: true }).click();
  assert.equal(await page.locator('.palboo-bot-preview').count(), 0);
  const quietCalls = botListCalls;
  await delay(6500);
  assert.equal(botListCalls, quietCalls, 'unchanged roster does not poll BDK every five seconds');
  botCatalog = {
    ...botCatalog,
    revision: 'r2',
    bots: [
      ...botCatalog.bots,
      {
        id: 'bot-4',
        name: '新测试 Bot',
        available: true,
        avatar: { shape: 'sparkle', color: 'green' },
        preview: '更新后的合成摘要',
      },
    ],
  };
  writeFileSync(
    join(directory, cacheFile('sand.client.slice.account.fixture.roster.last-roster')),
    'changed',
  );
  await page.getByRole('button', { name: '新测试 Bot', exact: true }).waitFor({ timeout: 15000 });
  await page.getByRole('button', { name: '新测试 Bot', exact: true }).click();
  await wait(
    async () => (await composer.innerText()).includes('@新测试 Bot'),
    'dynamic Bot selection',
  );
  assert.equal(await page.evaluate(() => window.submitCount), sends);
  assert.equal((await botRead()).snapshot.bots[2].current.status, 'finished');
  await assert.rejects(
    api('features', {
      op: 'action',
      id: 'bots',
      owner: botEntry.owner,
      data: {
        ...botView.snapshot.target,
        botId: 'bot-2',
        revision: 'r1',
        agent: '通用',
        action: 'ask',
      },
    }),
  );
  record(
    'dynamic Bot addition appears without restart, preserves call status and rejects stale catalog actions',
  );
  const beforeManual = await api('settings');
  const manual = await api('settings', {
    grokbotAutoSync: false,
    expectedRevision: beforeManual.configurationRevision,
  });
  assert.equal(manual.generationRevision, beforeManual.generationRevision);
  assert.equal(
    JSON.parse(readFileSync(join(directory, 'config.json'), 'utf8')).stepwise.grokbotAutoSync,
    false,
  );
  await page.getByRole('button', { name: '刷新 Bot 资料', exact: true }).waitFor();
  const manualCalls = botListCalls;
  botCatalog = {
    ...botCatalog,
    revision: 'r3',
    bots: [
      ...botCatalog.bots,
      {
        id: 'manual-bot',
        name: '手动新增 Bot',
        available: true,
        description: '仅在设置展示的简介',
      },
    ],
  };
  writeFileSync(
    join(directory, cacheFile('sand.client.slice.account.fixture.roster.last-roster')),
    'manual change',
  );
  await delay(6500);
  assert.equal(botListCalls, manualCalls, 'manual mode ignores file changes and background reads');
  assert.equal(await page.getByRole('button', { name: '手动新增 Bot', exact: true }).count(), 0);
  await page.getByRole('button', { name: '刷新 Bot 资料', exact: true }).click();
  await page.getByRole('button', { name: '手动新增 Bot', exact: true }).waitFor();
  assert.equal(await page.evaluate(() => window.submitCount), sends);
  const settingsPage = await context.newPage();
  await settingsPage.goto(`${base}/#token=${runtime.token}`);
  await settingsPage.evaluate(() => {
    location.hash = 'settings-bots';
  });
  await settingsPage.getByRole('switch', { name: '自动同步 Bot 资料', exact: true }).waitFor();
  assert.equal(
    await settingsPage.getByText('仅在设置展示的简介', { exact: true }).isVisible(),
    false,
  );
  assert.equal(
    await settingsPage.getByRole('complementary', { name: '工作台预览' }).isVisible(),
    true,
  );
  const settingsBot = settingsPage
    .locator('[data-settings-page="bots"]')
    .getByRole('button', { name: '手动新增 Bot', exact: true });
  const profileDetail = settingsPage.getByRole('region', { name: '手动新增 Bot', exact: true });
  const returnFromDetail = async (detail) => {
    await detail.getByRole('button', { name: '返回设置', exact: true }).click();
    await detail.waitFor({ state: 'hidden' });
  };
  await settingsBot.click();
  await profileDetail.getByText('仅在设置展示的简介', { exact: true }).waitFor();
  await settingsPage.keyboard.press('Escape');
  await profileDetail.waitFor({ state: 'hidden' });
  assert.equal(await settingsBot.evaluate((el) => document.activeElement === el), true);
  assert.equal(await page.getByText('仅在设置展示的简介', { exact: true }).count(), 0);
  const setupRow = await settingsPage
    .getByRole('button', { name: '接入 Grok Bot', exact: true })
    .evaluate((control) => {
      const setup = control.getBoundingClientRect();
      const content = document.querySelector('.settings-content').getBoundingClientRect();
      return { width: setup.width, height: setup.height, right: setup.right, edge: content.right };
    });
  assert.ok(setupRow.width >= 28 && setupRow.height >= 28 && setupRow.right <= setupRow.edge);
  assert.equal(
    await settingsPage.getByRole('switch', { name: '启用Grok Bot', exact: true }).count(),
    0,
    'feature pages keep management actions while the enable switch stays on Common switches',
  );
  const callsBeforeSettingsRefresh = botListCalls;
  await settingsPage
    .locator('.bot-settings-heading')
    .getByRole('button', { name: '刷新 Bot 资料', exact: true })
    .click();
  await wait(() => botListCalls > callsBeforeSettingsRefresh, 'settings requested the Bot list');
  await settingsPage.locator('.bot-settings-catalog[aria-busy="false"]').waitFor();
  assert.equal(botListCalls, callsBeforeSettingsRefresh + 1);
  const geometry = await settingsPage.evaluate(() => {
    const heading = document.querySelector('.bot-settings-heading h2').getBoundingClientRect();
    const refresh = document
      .querySelector('.bot-settings-heading button[aria-label="刷新 Bot 资料"]')
      .getBoundingClientRect();
    const entries = [
      ...document.querySelectorAll('.bot-settings-profiles .settings-detail-trigger'),
    ].map((el) => el.getBoundingClientRect());
    return {
      aligned: entries.every((rect) => Math.abs(rect.left - heading.left) < 1 && rect.height >= 48),
      centers: Math.abs(heading.top + heading.height / 2 - refresh.top - refresh.height / 2),
    };
  });
  assert.equal(geometry.aligned, true);
  assert.ok(geometry.centers < 1, 'refresh is centered on its heading');
  await settingsPage.screenshot({ path: join(output, 'palboo-bot-settings-manual.png') });
  await settingsPage.setViewportSize({ width: 390, height: 844 });
  assert.equal(
    await settingsPage.evaluate(() => document.documentElement.scrollWidth <= innerWidth),
    true,
  );
  await settingsBot.click();
  await profileDetail.getByText('仅在设置展示的简介', { exact: true }).waitFor();
  await returnFromDetail(profileDetail);
  await settingsPage.screenshot({ path: join(output, 'palboo-bot-settings-narrow.png') });
  await settingsPage.setViewportSize({ width: 1440, height: 960 });
  await settingsPage.getByRole('button', { name: '接入 Grok Bot', exact: true }).click();
  const setupDetail = settingsPage.getByRole('region', { name: '接入 Grok Bot', exact: true });
  await setupDetail.getByRole('button', { name: '重新检查' }).click();
  await setupDetail.getByRole('status').filter({ hasText: '已连接' }).waitFor();
  assert.equal(await setupDetail.getByRole('button', { name: '安装官方 BDK' }).count(), 0);
  await returnFromDetail(setupDetail);
  await settingsPage.getByRole('switch', { name: '自动同步 Bot 资料', exact: true }).click();
  await wait(
    async () => (await api('settings')).grokbotAutoSync === true,
    'auto sync saved from settings',
  );
  await wait(
    async () => !(await page.locator('[data-refresh="bots"]').count()),
    'automatic mode hides manual refresh',
  );
  await settingsPage.screenshot({ path: join(output, 'palboo-bot-settings.png') });
  const goodCatalog = botCatalog;
  botCatalog = { ...goodCatalog, stale: true };
  const cachedCatalog = await api('features', { op: 'bots-catalog', refresh: true });
  assert.equal(cachedCatalog.stale, true);
  assert.equal(cachedCatalog.bots.length, goodCatalog.bots.length);
  assert.equal(cachedCatalog.error, undefined);
  await settingsPage
    .locator('[data-settings-page="bots"]')
    .getByText('请打开 Grok Bot 更新资料。', { exact: true })
    .waitFor();
  botCatalog = { version: 1, bots: [{ name: '无身份 Bot', available: true }] };
  await api('features', { op: 'bots-catalog', refresh: true });
  await settingsPage
    .locator('#settings-feedback-center')
    .getByText('无法读取 Bot 资料。请在设置中检查「接入 Grok Bot」。', { exact: true })
    .waitFor();
  assert.equal((await botRead()).snapshot.catalog.stale, true);
  botCatalog = {
    ...goodCatalog,
    revision: 'r4',
    bots: [
      ...goodCatalog.bots,
      { id: 'settings-live', name: '自动同步新增', available: true, description: '实时更新的资料' },
    ],
  };
  writeFileSync(
    join(directory, cacheFile('sand.client.slice.account.fixture.roster.last-roster')),
    'settings change',
  );
  await settingsPage
    .locator('[data-settings-page="bots"]')
    .getByRole('button', { name: '自动同步新增', exact: true })
    .waitFor({ timeout: 15000 });
  await settingsPage
    .locator('[data-settings-page="bots"]')
    .getByRole('button', { name: '自动同步新增', exact: true })
    .click();
  const updatedDetail = settingsPage.getByRole('region', { name: '自动同步新增', exact: true });
  await updatedDetail.getByText('实时更新的资料', { exact: true }).waitFor();
  await returnFromDetail(updatedDetail);
  record(
    'visible automatic settings recover from invalid identities and update file-driven catalog changes',
  );
  // Settings can finish rendering before the host tracker receives the recovered catalog.
  await wait(async () => {
    const catalog = (await botRead()).snapshot.catalog;
    return catalog.revision === 'r4' && catalog.stale === false;
  }, 'recovered Bot catalog reaches the host before a new call');
  // The invalid-identity recovery retired the old item; seed a genuinely new call.
  await reportBotFinished('saved-sidebar-call');
  assert.equal(
    (await botRead()).snapshot.bots.find((b) => b.id === 'bot-2').current.status,
    'finished',
  );
  // The independent adapter supplies order; Rust validates it and both views use it.
  botCatalog.bots.find((b) => b.id === 'bot-3').hidden = true;
  const unassigned = botCatalog.bots
    .filter((b) => !b.hidden && !['bot-2', 'bot-0'].includes(b.id))
    .map((b) => b.id);
  botCatalog.sidebar = {
    version: 1,
    groups: [
      { id: 'pins', kind: 'pinned', name: '置顶', botIds: ['bot-2'] },
      { id: 'work', kind: 'section', name: '工作分组', botIds: ['bot-0'] },
      { id: 'rest', kind: 'unassigned', name: '未分组', botIds: unassigned },
    ],
  };
  writeFileSync(
    join(directory, cacheFile('sand.client.slice.account.fixture.sidebar.last-sections')),
    'sections changed',
  );
  await settingsPage
    .locator('[data-settings-page="bots"]')
    .getByRole('heading', { name: '工作分组', exact: true })
    .waitFor();
  await page.getByRole('heading', { name: '工作分组', exact: true }).waitFor();
  await page
    .locator('[data-feature="bots"]')
    .screenshot({ path: join(output, 'bot-saved-groups.png') });
  await settingsPage.screenshot({ path: join(output, 'bot-saved-groups-settings.png') });
  const sidebarViewport = settingsPage.viewportSize();
  await settingsPage.setViewportSize({ width: 390, height: 844 });
  assert.equal(
    await settingsPage.evaluate(() => document.documentElement.scrollWidth <= innerWidth),
    true,
  );
  await settingsPage.screenshot({
    path: join(output, 'bot-saved-groups-settings-narrow.png'),
    fullPage: true,
  });
  await settingsPage.setViewportSize(sidebarViewport);
  assert.equal(await page.getByRole('button', { name: '环境运维', exact: true }).count(), 0);
  assert.equal(
    await settingsPage.getByRole('button', { name: '环境运维', exact: true }).count(),
    0,
  );
  assert.equal(
    (await botRead()).snapshot.bots.find((b) => b.id === 'bot-2').current.status,
    'finished',
  );
  assert.deepEqual(await page.locator('.palboo-bot-select').allTextContents(), [
    '通用',
    'X 资讯',
    '随口一问',
    '新测试 Bot',
    '手动新增 Bot',
    '自动同步新增',
  ]);
  botCatalog.sidebar.groups[0].botIds = ['bot-0', 'bot-2'];
  botCatalog.sidebar.groups[1].botIds = [];
  writeFileSync(
    join(directory, cacheFile('sand.client.slice.account.fixture.ui-agent-refs')),
    'pins changed',
  );
  await wait(
    async () =>
      (await page.locator('.palboo-bot-select').first().getAttribute('aria-label')) === 'X 资讯',
    'saved pin order event',
  );
  await settingsPage.getByRole('switch', { name: '自动同步 Bot 资料', exact: true }).click();
  await wait(async () => (await api('settings')).grokbotAutoSync === false, 'manual sidebar sync');
  const beforeSidebarRefresh = botListCalls;
  botCatalog.sidebar.groups[0].botIds.reverse();
  writeFileSync(
    join(directory, cacheFile('sand.client.slice.account.fixture.ui-agent-refs')),
    'manual pins changed',
  );
  await delay(6500);
  assert.equal(botListCalls, beforeSidebarRefresh, 'manual sidebar changes do not read BDK');
  assert.equal(
    await page.locator('.palboo-bot-select').first().getAttribute('aria-label'),
    'X 资讯',
  );
  await settingsPage
    .locator('.bot-settings-heading')
    .getByRole('button', { name: '刷新 Bot 资料', exact: true })
    .click();
  await wait(
    async () =>
      (await page.locator('.palboo-bot-select').first().getAttribute('aria-label')) === '通用',
    'explicit sidebar refresh',
  );
  await settingsPage.getByRole('switch', { name: '自动同步 Bot 资料', exact: true }).click();
  await wait(async () => (await api('settings')).grokbotAutoSync === true, 'restore auto sync');
  record(
    'saved sections, pins and hidden items update in both views; manual mode waits for explicit refresh and call status survives',
  );
  await settingsPage.close();
  record(
    'manual sync ignores file events until refresh; settings verify and reuse the existing BDK; automatic sync can resume',
  );
  await api('settings', { grokbotEnabled: false });
  await page.waitForFunction(() => !window.__palbooBots);
  const callsAfterDisable = botListCalls;
  await assert.rejects(botRead(), /功能归属已变化|功能正在交接|功能已关闭/);
  assert.equal(botListCalls, callsAfterDisable);
  await wait(async () => {
    const bot = await entry('bots');
    return !bot.open && !bot.closing && !bot.pending;
  }, 'disabled Bot finishes its view close handshake');
  record(
    'Palboo Bot owner/composer guards, main-chat-only input, scoped MCP result and disable cleanup',
  );
  await api('features', { op: 'main-placement', placement: 'overlay' });
  await wait(
    async () => (await state()).mainPlacement === 'overlay',
    'restore overlay for menu test',
  );
  await controls({ op: 'show' });
  const modelBeforeMenu = await entry('model');
  const menu = await menuState();
  assert.equal(menu.placement, 'overlay');
  assert.equal(menu.visible, true);
  assert.ok(menu.revision);
  assert.deepEqual(
    menu.groups.map((g) => g.kind),
    ['placement', 'builtin'],
  );
  assert.deepEqual(
    menu.groups[0].options.map((o) => o.id),
    ['overlay', 'sidebar', 'desktop'],
  );
  assert.equal(menu.groups[0].options.find((o) => o.checked).id, 'overlay');
  assert.equal('features' in menu || 'mainWindow' in menu, false);
  const beforeVisibility = await state();
  await controls({ op: 'dock', foreground: true });
  await wait(async () => !(await menuState()).visible, 'Dock hides the foreground overlay');
  const cliMenu = (...args) =>
    JSON.parse(
      execFileSync(artifact.binary, ['--data-dir', directory, 'config', 'workbench', ...args], {
        env,
        encoding: 'utf8',
      }),
    );
  assert.equal(cliMenu('state').visible, false);
  cliMenu('show');
  await wait(async () => (await menuState()).visible, 'show restores overlay');
  await controls({ op: 'dock', foreground: false });
  assert.equal((await menuState()).visible, true);
  assert.deepEqual((await state()).features, beforeVisibility.features);
  const choose = async (kind, id) =>
    controls({ op: 'choose', kind, id, expectedRevision: (await menuState()).revision });
  await choose('builtin', 'tabs-left');
  await wait(async () => (await state()).layouts.overlay?.tabPosition === 'left', 'native layout');
  await assert.rejects(
    () =>
      controls({
        op: 'choose',
        kind: 'builtin',
        id: 'two-column',
        expectedRevision: menu.revision,
      }),
    /变化/,
  );
  const dots = page.locator('[data-window-menu]');
  await dots.click();
  assert.equal(
    await page.locator('[data-preset="tabs-left"]').getAttribute('aria-checked'),
    'true',
  );
  await page.locator('[data-preset="tabs-top"]').click();
  await wait(
    async () => (await menuState()).groups[1].options.find((o) => o.checked)?.id === 'tabs-top',
    'window layout reflected in status',
  );
  await checkPlacementMotion(page, (position) => choose('placement', position));
  record(
    'one live surface resizes with the chat, reverses from its current frame, and honors reduced motion',
  );
  await wait(async () => (await state()).mainPlacement === 'sidebar', 'move via workspace menu');
  await page.waitForFunction(() => window.__companionFloatingPanel.state.dockStatus === 'open');
  if (native) {
    report.desktopMotion = await checkDesktopMotion(page, {
      state,
      wait,
      probe: helper,
      directory,
      choose: (position) => choose('placement', position),
    });
    record('native workbench moves between both embedded surfaces and the desktop without a fade');
  }
  await controls({ op: 'hide' });
  await wait(async () => !(await menuState()).visible, 'hide sidebar');
  if (native) {
    const probe = helper;
    await choose('placement', 'desktop');
    const hiddenPID = await wait(async () => {
      const f = await state();
      return f.mainPlacement === 'desktop' && !f.pendingPlacement && f.mainWindow.pid;
    }, 'desktop receives a hidden workspace');
    const visibleWindows = () =>
      JSON.parse(
        execFileSync(probe, ['windows', String(hiddenPID), '--background-only'], {
          encoding: 'utf8',
        }),
      ).filter((w) => w.kCGWindowBounds.Width >= 320);
    assert.equal((await menuState()).visible, false);
    assert.equal(visibleWindows().length, 0);
    await controls({ op: 'dock', foreground: false });
    await wait(() => visibleWindows().length === 1, 'Dock shows one desktop window');
    await controls({ op: 'dock', foreground: true });
    await wait(() => !visibleWindows().length, 'Dock hides only the desktop workbench');
    assert.equal((await state()).mainWindow.pid, hiddenPID);
    // Exercise the path where WebKit has gone idle in the hidden window.
    // No desktop poll or focus from the test should bring it forward.
    await delay(1200);
    assert.equal(visibleWindows().length, 0);
  }
  await choose('placement', 'overlay');
  await wait(async () => (await state()).mainPlacement === 'overlay', 'change hidden location');
  await page.waitForFunction(() => window.__companionFloatingPanel.state.layoutMode === 'capsule');
  assert.equal((await menuState()).visible, false);
  await controls({ op: 'show' });
  await wait(async () => (await menuState()).visible, 'show after move');
  assert.equal((await entry('model')).owner, modelBeforeMenu.owner);
  record(
    'Dock visibility, CLI reveal, status and workspace menu placement/layout agree without touching edge owners',
  );
  const recoverySettings = await api('settings');
  const enabledViews = {
    outline: recoverySettings.answerOutlineEnabled,
    next: recoverySettings.enabled,
    prompts: recoverySettings.quickPromptsEnabled,
    board: recoverySettings.taskBoardEnabled,
    model: recoverySettings.modelControlEnabled,
    terms: recoverySettings.terminologyEnabled,
    bots: recoverySettings.grokbotEnabled,
  };
  const recoveryTasks = (await api('tasks/state')).store;
  const recoveryFeatures = (await state()).features;
  const edgeBeforeReopen = recoveryFeatures.filter((e) => e.placement === 'edge');
  const commonReopened = recoveryFeatures
    .filter((e) => e.placement !== 'edge' && enabledViews[e.id])
    .map((e) => e.id)
    .sort();
  assert.ok(commonReopened.length > 1);
  // Closed desktop views retain their placement after a window exits. Exercise
  // that saved state only where desktop is supported, without opening a window.
  const recoveryPlacements = ['overlay', 'sidebar'];
  if (recoverySettings.popoutSupported) recoveryPlacements.push('desktop');
  for (const placement of recoveryPlacements) {
    const localOnly = placement === 'sidebar';
    if (localOnly) {
      await setDelegation(true);
      await wait(
        async () =>
          (await entry('bots')).open && (await page.evaluate(() => !!window.__palbooBots)),
        'enable local-only for reopen',
      );
    }
    const expectedReopened = localOnly ? [...commonReopened, 'bots'].sort() : commonReopened;
    for (const e of (await state()).features.filter((e) => e.open && e.placement !== 'edge'))
      await api('features', { op: 'close', id: e.id, owner: e.owner, view: e.view });
    await page.waitForFunction(
      () => document.querySelectorAll('[data-palboo-features-root]').length === 0,
    );
    await api('features', { op: 'main-placement', placement });
    await page.waitForFunction(
      (placement) =>
        window.__companionFloatingPanel.state.layoutMode ===
        (placement === 'sidebar' ? 'workbench' : 'capsule'),
      placement,
    );
    const expectedPlacement = !native && placement === 'desktop' ? 'sidebar' : placement;
    if (placement !== expectedPlacement) await choose('placement', expectedPlacement);
    await controls({ op: 'show' });
    await wait(async () => {
      const f = await state();
      return expectedReopened.every((id) =>
        f.features.some((e) => e.id === id && e.open && !e.pending),
      );
    }, `workbench menu reopens closed ${placement} views`);
    if (expectedPlacement === 'desktop')
      await wait(async () => (await state()).mainWindow.visible, 'visible desktop');
    else
      await page.waitForFunction(() =>
        [...document.querySelectorAll('[data-palboo-features-root]')].some(
          (e) => e.getBoundingClientRect().width > 0 && e.getBoundingClientRect().height > 0,
        ),
      );
    const recovered = await state();
    assert.equal(recovered.mainPlacement, expectedPlacement);
    if (!native) assert.equal(recovered.mainWindow.pid, null);
    assert.deepEqual(
      recovered.features
        .filter((e) => e.placement !== 'edge' && e.open)
        .map((e) => e.id)
        .sort(),
      expectedReopened,
    );
    assert.deepEqual(
      recovered.features.filter((e) => e.placement === 'edge'),
      edgeBeforeReopen,
    );
    assert.equal(recovered.features.find((e) => e.id === 'bots').open, localOnly);
    if (localOnly) {
      await setDelegation(false);
      await wait(async () => !(await entry('bots')).open, 'disable local-only after reopen');
    }
  }
  assert.deepEqual((await api('tasks/state')).store, recoveryTasks);
  record(
    `workbench menu reopens closed ${recoveryPlacements.join(', ')} views; disabled tools, edge owners and tasks are retained`,
  );
  if (!recoverySettings.popoutSupported) {
    const before = await state();
    await assert.rejects(
      () => api('features', { op: 'main-placement', placement: 'desktop' }),
      /当前系统不支持桌面窗口/,
    );
    const after = await state();
    assert.equal(after.mainPlacement, before.mainPlacement);
    assert.deepEqual(after.mainWindow, before.mainWindow);
    const owners = (snapshot) =>
      snapshot.features.map(({ id, owner, placement, open }) => ({ id, owner, placement, open }));
    assert.deepEqual(owners(after), owners(before));
    record('unsupported desktop placement is rejected without changing restored sidebar views');
  }
  await page.screenshot({ path: join(output, 'independent-surfaces.png') });
  await api('disconnect', {});
  const current = await entry('board');
  const read = await api('features', { op: 'read', id: 'board', owner: current.owner });
  assert.equal(read.store.tasks.length, 1);
  const task = read.store.tasks[0];
  await api('features', {
    op: 'action',
    id: 'board',
    owner: current.owner,
    data: {
      op: 'update',
      revision: read.store.revision,
      id: task.id,
      expectedTask: task,
      fields: { ...task.fields, column: 'doing' },
    },
  });
  assert.equal((await api('tasks/state')).store.tasks[0].fields.column, 'doing');
  assert.equal((await api('tasks/state')).store.syncEnabled, false);
  record('board editing remains available without chat and keeps Apple sync paused');
  assert.deepEqual(errors, []);
  report.passed = true;
} finally {
  writeFileSync(join(output, 'report.json'), JSON.stringify(report, null, 2) + '\n');
  if (service) {
    service.kill('SIGTERM');
    await delay(1000);
    if (service.exitCode === null) service.kill('SIGKILL');
  }
  await browser?.close();
  await chrome?.close();
  fixture.closeAllConnections();
  await new Promise((r) => fixture.close(r));
  rmSync(directory, { recursive: true, force: true });
}
