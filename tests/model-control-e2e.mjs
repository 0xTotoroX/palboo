/*
 * [INPUT]: Caller-built PALBOO_TEST_BINARY (default target/debug/palboo), synthetic Chrome with its own bound debug port.
 * [OUTPUT]: Authenticated HTTP -> Rust -> real CDP -> embedded host.js -> official fixture readback.
 * [POS]: Bounded standalone integration test; no live-host discovery, build, native window or model calls.
 * [PROTOCOL]: Parent prepares the binary and integrates verify/maps. Only fixture setup uses page.evaluate;
 * adapter installation and every snapshot/apply under test must pass through the real backend.
 */
import { fixtureDebugArgs, fixtureDebugPort } from './fixture-debug-port.mjs';
import { openSettingsPage } from './settings-navigation.mjs';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import { createServer } from 'node:http';
import {
  existsSync,
  mkdtempSync,
  mkdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
  statSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { chromium } from 'playwright';
import { exercisePanels, prepareModelPanel } from './model-control-panels.mjs';
import { records, installModelControlFixture } from './model-control-fixture.mjs';

const root = resolve(import.meta.dirname, '..');
const binary = resolve(process.env.PALBOO_TEST_BINARY || join(root, 'target/debug/palboo'));
assert.ok(existsSync(binary), 'Build the test binary first, or set PALBOO_TEST_BINARY');
const output = process.env.PALBOO_MODEL_REPORT || join(root, 'target/reports/model-control-e2e');
mkdirSync(output, { recursive: true });
const report = {
  binary,
  sha256: createHash('sha256').update(readFileSync(binary)).digest('hex'),
  passed: false,
  checks: [],
  errors: [],
};
const directory = mkdtempSync(join(tmpdir(), 'buddy-model-control-e2e-'));
const record = (name) => {
  report.checks.push(name);
  console.log(`PASS ${name}`);
};
let service,
  chromeServer,
  browser,
  settingsPage,
  runtime,
  serviceError = '',
  serviceLog = '',
  expired = false;
const unexpectedRequests = [],
  pageErrors = [];
const fixture = createServer((request, response) => {
  const path = new URL(request.url, 'http://127.0.0.1').pathname;
  if (path === '/fixture' && request.method === 'GET') {
    response.writeHead(200, { 'Content-Type': 'text/html', 'Cache-Control': 'no-store' });
    const kind = new URL(request.url, 'http://127.0.0.1').searchParams.get('modelSurface');
    const prepare = ['Work', 'Codex', 'Dots', 'new', 'tab', 'floating'].includes(kind)
      ? `(${prepareModelPanel})(${JSON.stringify(kind)});`
      : '';
    response.end(
      `<!doctype html><title>Model control synthetic host</title><body><script>(${installModelControlFixture.toString()})(${JSON.stringify({ records, options: { persistent: kind === 'Work', modern: new URL(request.url, 'http://127.0.0.1').searchParams.has('modern'), bridge: new URL(request.url, 'http://127.0.0.1').searchParams.has('bridge'), manualCatalog: true, openPlaceholder: true, speedFlyout: true } })});${prepare}</script></body>`,
    );
  } else if (path === '/favicon.ico') {
    response.writeHead(204);
    response.end();
  } else {
    unexpectedRequests.push({ method: request.method, path });
    response.writeHead(503);
    response.end('No model service exists in this fixture');
  }
});
const budget = setTimeout(() => {
  expired = true;
  report.passed = false;
  report.errors.push('Integration test exceeded its 90s budget');
  process.exitCode = 1;
  service?.kill('SIGKILL');
  chromeServer?.process().kill('SIGKILL');
}, 90000);
async function waitFor(read, message, timeout = 10000) {
  const end = Date.now() + timeout;
  do {
    if (expired) throw new Error('Integration test exceeded its 90s budget');
    if (serviceError) throw new Error(serviceError);
    if (service && service.exitCode !== null)
      throw new Error(`Backend exited (${service.exitCode})`);
    const value = await read();
    if (value) return value;
    await delay(50);
  } while (Date.now() < end);
  throw new Error(message);
}
async function stopService() {
  if (!service || service.exitCode !== null || service.signalCode !== null) return;
  const exited = new Promise((done) => service.once('exit', done));
  service.kill('SIGTERM');
  await Promise.race([exited, delay(2500, undefined, { ref: false })]);
  if (service.exitCode === null && service.signalCode === null) {
    service.kill('SIGKILL');
    await Promise.race([exited, delay(1000, undefined, { ref: false })]);
  }
}
integration: try {
  await new Promise((done) => fixture.listen(0, '127.0.0.1', done));
  const fixtureOrigin = `http://127.0.0.1:${fixture.address().port}`;

  chromeServer = await chromium.launchServer({
    host: '127.0.0.1',
    executablePath: process.env.PALBOO_CHROME_BIN || undefined,
    headless: true,
    timeout: 10000,
    args: fixtureDebugArgs,
  });
  browser = await chromium.connect(chromeServer.wsEndpoint(), { timeout: 10000 });
  const context = await browser.newContext({ locale: 'zh-CN' });
  context.setDefaultTimeout(8000);
  context.setDefaultNavigationTimeout(8000);
  // A second eligible page makes selecting the configured target observable, rather than incidental.
  const page = await context.newPage();
  const decoy = await context.newPage();
  page.on('pageerror', (error) => pageErrors.push(error.stack || error.message));
  decoy.on('pageerror', (error) => pageErrors.push(error.stack || error.message));
  await page.goto(`${fixtureOrigin}/fixture?selected=1`);
  await decoy.goto(`${fixtureOrigin}/fixture?decoy=1`);
  await page.bringToFront();
  assert.equal(await page.evaluate(() => typeof window.__palbooModelControl), 'undefined');
  const cdp = await context.newCDPSession(page);
  const { targetInfo } = await cdp.send('Target.getTargetInfo');
  await cdp.detach();
  const targetId = targetInfo.targetId;
  const debugPort = fixtureDebugPort(chromeServer);
  // Exercise the enabled service without a native control bar adding passive polls.
  writeFileSync(
    join(directory, 'features.json'),
    JSON.stringify({ model: { placement: 'sidebar', open: false, size: [840, 620] } }),
    { mode: 0o600 },
  );
  writeFileSync(join(directory, 'model-control.json'), JSON.stringify({ enabled: true }), {
    mode: 0o600,
  });
  // Use the current layout and opt into the new-chat scope exercised below.
  writeFileSync(
    join(directory, 'panel.json'),
    JSON.stringify({
      language: 'zh-CN',
      ui: { layoutMode: 'workbench', sidebarNewChat: true, sidebarDots: true },
    }),
    { mode: 0o600 },
  );
  writeFileSync(
    join(directory, 'config.json'),
    JSON.stringify({
      cdpEndpoint: `http://127.0.0.1:${debugPort}`,
      targetId,
      provider: 'api',
      model: 'unused-synthetic',
      baseUrl: `${fixtureOrigin}/forbidden-model`,
      stepwise: { enabled: false, answerOutlineEnabled: false, generationMode: 'manual' },
    }),
    { mode: 0o600 },
  );
  const env = { ...process.env, PALBOO_PANEL_TEST: '1' };
  // Do not inherit development asset overrides, real credentials or model routing from the caller.
  for (const key of Object.keys(env))
    if (/^(PALBOO_|CODEX_BUDDY_|COMPANION_)/.test(key)) delete env[key];
  env.PALBOO_LAUNCHER_HOME = join(directory, 'launcher');
  env.PALBOO_PANEL_TEST = '1';
  env.RUST_LOG = 'palboo=debug';
  service = spawn(binary, ['--data-dir', directory, 'serve', '--port', '0', '--allow-fixture'], {
    cwd: tmpdir(),
    env,
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  service.on('error', (error) => {
    serviceError = error.message;
  });
  for (const stream of [service.stdout, service.stderr])
    stream.on('data', (bytes) => {
      serviceLog = (serviceLog + bytes).slice(-5000);
    });
  runtime = await waitFor(() => {
    try {
      return JSON.parse(readFileSync(join(directory, 'runtime.json'), 'utf8'));
    } catch {
      return null;
    }
  }, 'Backend runtime was not created');
  assert.equal(runtime.pid, service.pid);
  const base = `http://127.0.0.1:${runtime.port}`;
  async function request(path, body, auth = true) {
    const response = await fetch(`${base}/api/${path}`, {
      method: body === undefined ? 'GET' : 'POST',
      headers: {
        ...(auth ? { Authorization: `Bearer ${runtime.token}` } : {}),
        'Content-Type': 'application/json',
      },
      body: body === undefined ? undefined : JSON.stringify(body),
      signal: AbortSignal.timeout(23000),
    }).catch((error) => {
      throw new Error(`${path}: ${error.message}`, { cause: error });
    });
    return { status: response.status, body: await response.json() };
  }
  async function api(action, body) {
    const response = await request(`model-control/${action}`, body);
    assert.equal(response.status, 200, JSON.stringify(response.body));
    return response.body;
  }
  let checkedCliPreferences = false;
  async function closeModelSurface() {
    // Enabling the feature reveals a real view whose passive polls share the operation lock.
    // Return to this fixture's API-only setup before testing explicit refresh/apply calls.
    const entry = await waitFor(async () => {
      const state = await request('features', { op: 'state' });
      const model = state.body.features.find(({ id }) => id === 'model');
      return model?.open && !model.closing && !model.pending ? model : null;
    }, 'model surface did not finish opening');
    if (!checkedCliPreferences) {
      const before = await api('state');
      const response = await request('features', {
        op: 'action',
        id: 'model',
        owner: entry.owner,
        action: 'preferences',
        data: {
          revision: before.revision,
          patch: {
            agentOrganizations: {
              ...before.preferences.agentOrganizations,
              antigravity: { pinned: ['external-alpha'], modelColumnWidth: 180 },
            },
          },
        },
      });
      assert.equal(response.status, 200, JSON.stringify(response.body));
      const persisted = await api('state');
      assert.deepEqual(persisted.preferences.agentOrganizations.antigravity.pinned, [
        'external-alpha',
      ]);
      assert.deepEqual(persisted.preferences.pinned, before.preferences.pinned);
      assert.deepEqual(persisted.preferences.presets, before.preferences.presets);
      const restored = await request('features', {
        op: 'action',
        id: 'model',
        owner: entry.owner,
        action: 'preferences',
        data: {
          revision: persisted.revision,
          patch: { agentOrganizations: before.preferences.agentOrganizations },
        },
      });
      assert.equal(restored.status, 200, JSON.stringify(restored.body));
      assert.deepEqual(restored.body.preferences, before.preferences);
      checkedCliPreferences = true;
      record('real feature owner route saves external CLI pins and preserves other preferences');
    }
    const closed = await request('features', { op: 'close', id: 'model', owner: entry.owner });
    assert.equal(closed.status, 200, JSON.stringify(closed.body));
    assert.equal(closed.body.features.find(({ id }) => id === 'model').open, false);
    await waitFor(async () => {
      const state = await api('state');
      assert.equal(state.preferences.enabled, true);
      return state.snapshot.status !== 'busy';
    }, 'model view read did not finish after closing');
  }
  const command = (snapshot, selection) => ({
    target: snapshot.target,
    expectedRevision: snapshot.revision,
    selection,
  });
  const initial = { model: 'alpha', reasoning: 'low', speed: 'standard' };
  const fast = { model: 'alpha', reasoning: 'high', speed: 'fast' };
  const beta = { model: 'beta', reasoning: 'high', speed: 'standard' };
  try {
    await page.waitForFunction(() => typeof window.__palbooModelControl?.snapshot === 'function');
  } catch (error) {
    report.startup = {
      connection: (await request('state')).body.connection,
      page: await page.evaluate(() => ({
        adapter: typeof window.__palbooModelControl,
        panel: !!window.__companionFloatingPanel,
        settingsLoaded: window.__companionFloatingPanel?.state.settingsLoaded,
      })),
    };
    console.error(JSON.stringify(report.startup));
    throw error;
  }
  await waitFor(
    async () => (await request('state')).body.connection?.targetId === targetId,
    'Backend did not use the configured target',
  );
  if (process.argv.includes('--panels')) {
    await exercisePanels({ page, api, request, waitFor, fixtureOrigin, record });
    assert.deepEqual(pageErrors, []);
    assert.deepEqual(unexpectedRequests, []);
    report.passed = true;
    break integration;
  }
  for (const [path, body] of [
    ['state', undefined],
    ['state?scope=switch', undefined],
    ['refresh', {}],
    ['apply', command({ target: { id: 'chat-a' }, revision: 'fake' }, fast)],
  ]) {
    assert.equal((await request(`model-control/${path}`, body, false)).status, 401);
  }
  assert.equal(await page.evaluate(() => host.triggerEvents), 0);
  record(
    'real backend installs adapter into the configured CDP target; API requires authentication',
  );

  const missing = await api('state');
  assert.deepEqual(await api('state?scope=switch'), {
    preferences: { enabled: missing.preferences.enabled },
  });
  assert.equal(missing.snapshot.status, 'waiting', JSON.stringify(missing.snapshot));
  assert.deepEqual(missing.snapshot.models, []);
  await page.evaluate(() => capability('backend-observed'));
  const passive = await api('state');
  assert.ok(passive.snapshot.target, JSON.stringify(passive.snapshot));
  assert.equal(passive.snapshot.target.id, 'chat-a');
  assert.equal(passive.snapshot.status, 'waiting');
  assert.equal(passive.snapshot.current, null);
  assert.deepEqual(
    passive.snapshot.models.map((model) => model.id),
    ['alpha', 'beta'],
  );
  assert.equal(await page.evaluate(() => host.triggerEvents), 0);
  record('authenticated passive state observes correlated capabilities without opening menus');
  assert.equal((await request('settings')).body.codexModel, null);
  assert.equal((await request('settings', { codexModel: 'unlisted' })).status, 400);
  const catalogSettings = await request('settings', { codexModel: 'alpha' });
  assert.equal(catalogSettings.status, 200);
  const menusBefore = await page.evaluate(() => host.triggerEvents);
  const catalog = await request('settings/models');
  assert.equal(catalog.status, 200);
  assert.deepEqual(
    catalog.body.models,
    passive.snapshot.models.map((model) => model.id),
  );
  assert.equal(await page.evaluate(() => host.triggerEvents), menusBefore);
  const disabledCatalog = await api('preferences', {
    revision: passive.revision,
    patch: { enabled: false },
  });
  assert.deepEqual((await request('settings/models')).body.models, ['alpha', 'beta']);
  await api('preferences', { revision: disabledCatalog.revision, patch: { enabled: true } });
  await closeModelSurface();
  assert.equal((await request('settings', { provider: 'api' })).status, 400);
  record(
    'settings list matches quick switch catalog even when switching is disabled, without selecting a model',
  );

  const refreshed = await api('refresh', {});
  assert.equal(refreshed.snapshot.status, 'ready');
  assert.deepEqual(refreshed.snapshot.current, initial);
  assert.ok(await page.evaluate(() => host.triggerEvents > 0));
  assert.equal(await page.locator('[data-fixture-menu]').count(), 0);
  record('authenticated refresh opens official fixture menus and returns complete readback');

  const applied = await api('apply', command(refreshed.snapshot, fast));
  assert.equal(applied.result.status, 'success');
  assert.deepEqual(applied.result.previous, initial);
  assert.deepEqual(applied.snapshot.current, fast);
  assert.deepEqual(await page.evaluate(() => host.configs['chat-a']), fast);
  assert.deepEqual((await api('state')).snapshot.current, fast);
  assert.notEqual(applied.snapshot.revision, refreshed.snapshot.revision);
  record(
    'authenticated apply changes reasoning and speed via official menus and returns actual state',
  );
  const diagnosticPath = join(directory, 'model-control-diagnostic.json');
  const diagnosticText = readFileSync(diagnosticPath, 'utf8');
  const diagnostic = JSON.parse(diagnosticText);
  assert.equal(diagnostic.kind, 'apply');
  assert.equal(diagnostic.status, 'success');
  assert.equal(diagnostic.diagnostic.failure, null);
  assert.ok(diagnostic.diagnostic.steps.includes('读取当前配置'));
  assert.equal(statSync(diagnosticPath).mode & 0o777, 0o600);
  assert.ok(!diagnosticText.includes('chat-a') && !diagnosticText.includes('Draft'));
  await api('state');
  assert.equal(readFileSync(diagnosticPath, 'utf8'), diagnosticText);
  record('private bounded operation diagnostic excludes chat data and survives passive polling');

  let clicks = await page.evaluate(() => host.triggerEvents);
  const staleRevision = await api('apply', command(refreshed.snapshot, beta));
  assert.equal(staleRevision.result.status, 'failed');
  const invalid = await api('apply', command(applied.snapshot, { ...beta, speed: 'fast' }));
  assert.equal(invalid.result.status, 'failed');
  assert.equal(await page.evaluate(() => host.triggerEvents), clicks);
  record('stale revision and invalid complete preset reject through real API before menu mutation');

  await page.evaluate(() => {
    host.holdCommit = true;
  });
  const pending = api('apply', command(applied.snapshot, beta));
  await page.waitForFunction(() => typeof host.pendingCommit === 'function');
  assert.equal((await api('state')).snapshot.status, 'busy');
  const competing = await request('model-control/apply', command(applied.snapshot, initial));
  assert.equal(competing.status, 400);
  assert.equal(competing.body.message, '已有功能操作正在进行');
  await page.evaluate(() => {
    host.forcedOverlap = false;
    host.onOpen = () => {
      if (!host.pendingCommit) return;
      const commit = host.pendingCommit;
      host.pendingCommit = null;
      host.holdCommit = false;
      host.onOpen = null;
      queueMicrotask(() => {
        const menu = document.getElementById('main-chat-a');
        commit();
        host.forcedOverlap = Boolean(
          menu &&
          menu.textContent.includes('Alpha') &&
          document.querySelector('form button')?.dataset.selectedReasoningEffort === 'medium',
        );
      });
    };
  });
  const delayed = await pending;
  assert.equal(await page.evaluate(() => host.forcedOverlap), true);
  assert.equal(delayed.result.status, 'success', delayed.result.message);
  assert.deepEqual(delayed.snapshot.current, beta);
  assert.deepEqual(await page.evaluate(() => host.configs['chat-a']), beta);
  assert.equal(
    await page.evaluate(
      () => host.clicks.filter((entry) => entry.action === 'select:model:beta').length,
    ),
    1,
  );
  record(
    'backend serializes operations and recovers stale legacy readback during delayed model commit',
  );

  await page.evaluate(() => {
    host.delay = 0;
    addChat('chat-b').querySelector('.ProseMirror').focus();
  });
  clicks = await page.evaluate(() => host.triggerEvents);
  const targetStale = await api('apply', command(delayed.snapshot, fast));
  assert.equal(targetStale.result.status, 'failed');
  assert.equal(targetStale.snapshot.target.id, 'chat-b');
  assert.equal(await page.evaluate(() => host.triggerEvents), clicks);
  assert.deepEqual(await page.evaluate(() => host.configs['chat-b']), initial);
  assert.deepEqual((await api('refresh', {})).snapshot.current, initial);
  record('old chat target fails through backend/CDP without changing the newly focused composer');

  await page.evaluate(() => {
    document.querySelector('[data-thread-id="chat-a"]').remove();
    const pane = document.querySelector('[data-thread-id="chat-b"]');
    pane.removeAttribute('data-thread-id');
    pane.classList.add('thread-pane');
    pane.querySelector('.thread-scroll-container').remove();
    pane.querySelector('.ProseMirror').setAttribute('data-codex-composer', 'true');
    pane.querySelector('form').setAttribute('data-above-composer-conversation-id', '');
    pane.querySelector('.ProseMirror').focus();
  });
  await page.waitForFunction(() => window.__companionFloatingPanel?.hostPageAllowed?.() === true);
  const draft = await api('state');
  assert.match(draft.snapshot.target.id, /^draft:/);
  assert.equal(draft.snapshot.current, null);
  const newChat = await api('apply', command(draft.snapshot, beta));
  assert.equal(newChat.result.status, 'success', newChat.result.message);
  assert.deepEqual(newChat.snapshot.current, beta);
  assert.deepEqual(await page.evaluate(() => host.configs['chat-b']), beta);
  assert.equal(await page.locator('[data-fixture-menu]').count(), 0);
  record(
    'unsent new chat switches and reads back through authenticated backend/CDP without a saved ID',
  );

  assert.deepEqual(await page.evaluate(() => host.unexpected), []);
  await page.reload();
  // No test-side injection: this must come from backend Page.addScriptToEvaluateOnNewDocument.
  try {
    await page.waitForFunction(() => typeof window.__palbooModelControl?.snapshot === 'function');
  } catch (error) {
    report.startup = {
      connection: (await request('state')).body.connection,
      page: await page.evaluate(() => ({
        adapter: typeof window.__palbooModelControl,
        panel: !!window.__companionFloatingPanel,
        settingsLoaded: window.__companionFloatingPanel?.state.settingsLoaded,
      })),
    };
    console.error(JSON.stringify(report.startup));
    throw error;
  }
  await page.evaluate(() => capability('after-navigation'));
  const navigated = await api('refresh', {});
  assert.equal(navigated.snapshot.status, 'ready');
  assert.deepEqual(navigated.snapshot.current, initial);
  assert.notEqual(
    navigated.snapshot.revision.split(':')[0],
    refreshed.snapshot.revision.split(':')[0],
  );
  clicks = await page.evaluate(() => host.triggerEvents);
  assert.equal((await api('apply', command(refreshed.snapshot, fast))).result.status, 'failed');
  assert.equal(await page.evaluate(() => host.triggerEvents), clicks);
  record('navigation reinstalls embedded adapter and rejects the prior document revision');

  await page.goto(`${fixtureOrigin}/fixture?modern=1&bridge=1`);
  await page.waitForFunction(() => typeof window.__palbooModelControl?.snapshot === 'function');
  const bridgePending = await waitFor(async () => {
    const state = await api('state');
    return state.snapshot.revision.split(':')[0] !== navigated.snapshot.revision.split(':')[0] &&
      state.snapshot.status !== 'busy' &&
      (await page.evaluate(() => host.catalogRequests.length > 0))
      ? state
      : null;
  }, 'new document catalog read did not start');
  assert.equal(bridgePending.snapshot.models.length, 0);
  assert.equal(await page.evaluate(() => host.catalogRequests.length), 1);
  const disabledBridge = await api('preferences', {
    revision: bridgePending.revision,
    patch: { enabled: false },
  });
  assert.deepEqual(
    await page.evaluate(() => host.catalogAbandoned),
    await page.evaluate(() => host.catalogRequests.map(({ id }) => id)),
  );
  await page.evaluate(() => catalogResponse(host.catalogRequests[0].id, { data: host.records }));
  assert.equal((await api('state')).snapshot.models.length, 0);
  const enabledBridge = await api('preferences', {
    revision: disabledBridge.revision,
    patch: { enabled: true },
  });
  await closeModelSurface();
  await api('state');
  assert.equal(await page.evaluate(() => host.catalogRequests.length), 2);
  await page.evaluate(() =>
    catalogResponse(host.catalogRequests.at(-1).id, { data: host.records }),
  );
  const bridgeRecovered = await api('state');
  assert.deepEqual(
    bridgeRecovered.snapshot.models.map(({ id }) => id),
    ['alpha', 'beta'],
  );
  assert.deepEqual(bridgeRecovered.preferences.presets, enabledBridge.preferences.presets);
  assert.equal(await page.evaluate(() => host.triggerEvents), 0);
  assert.equal(
    (await api('apply', command(bridgeRecovered.snapshot, beta))).result.status,
    'success',
  );
  assert.deepEqual(await page.evaluate(() => host.configs['chat-a']), beta);
  assert.deepEqual(await page.evaluate(() => host.unexpected), []);
  record(
    'modern bridge recovers the catalog through Rust/CDP; disable cancels reads and re-enable retries without stale responses',
  );

  await page.goto(`${fixtureOrigin}/fixture?modern=1`);
  try {
    await page.waitForFunction(() => typeof window.__palbooModelControl?.snapshot === 'function');
  } catch (error) {
    report.startup = {
      connection: (await request('state')).body.connection,
      page: await page.evaluate(() => ({
        adapter: typeof window.__palbooModelControl,
        panel: !!window.__companionFloatingPanel,
        settingsLoaded: window.__companionFloatingPanel?.state.settingsLoaded,
      })),
    };
    console.error(JSON.stringify(report.startup));
    throw error;
  }
  await page.evaluate(() => capability('modern-view'));
  const modern = await api('refresh', {});
  assert.equal(modern.snapshot.status, 'ready');
  const modernFast = await api('apply', command(modern.snapshot, fast));
  assert.equal(modernFast.result.status, 'success', modernFast.result.message);
  const opens = await page.evaluate(() => host.triggerEvents);
  await page.evaluate(() => {
    const stop = document.createElement('button');
    stop.textContent = 'Stop';
    document.querySelector('form').append(stop);
  });
  const live = await api('state');
  const preserved = await api('apply', {
    ...command(live.snapshot, { ...initial, reasoning: 'low' }),
    preserveSpeed: true,
  });
  assert.equal(preserved.result.status, 'success', preserved.result.message);
  assert.equal(preserved.snapshot.current.speed, 'fast');
  assert.equal(await page.evaluate(() => host.triggerEvents), opens + 1);
  assert.equal(await page.getByRole('button', { name: 'Stop', exact: true }).count(), 1);
  record('single transaction preserves actual Fast and changes configuration during generation');
  const modernBeta = await api('apply', command(preserved.snapshot, beta));
  assert.equal(modernBeta.result.status, 'success', modernBeta.result.message);
  assert.deepEqual(modernBeta.snapshot.current, beta);
  assert.equal(await page.locator('[data-fixture-menu]').count(), 0);
  record('embedded adapter switches modern same-root model view, slider and Fast through Rust/CDP');

  await page.evaluate(() => {
    for (const model of host.records)
      model.supportedReasoningEfforts = ['low', 'medium', 'high', 'xhigh', 'max', 'ultra'];
    capability('full-reasoning-levels');
  });
  for (const model of ['alpha', 'beta']) {
    const state = await api('state');
    const selection = { model, reasoning: 'ultra', speed: 'standard' };
    const result = await api('apply', command(state.snapshot, selection));
    assert.equal(result.result.status, 'success', result.result.message);
    assert.deepEqual(result.snapshot.current, selection);
    assert.deepEqual((await api('refresh', {})).snapshot.current, selection);
    assert.deepEqual(await page.evaluate(() => host.configs['chat-a']), selection);
  }
  record(
    'Ultra follows the selected model through authenticated Rust/CDP apply and official readback',
  );

  assert.equal(await decoy.evaluate(() => typeof window.__palbooModelControl), 'undefined');
  assert.equal(await decoy.evaluate(() => host.triggerEvents), 0);
  assert.deepEqual(await page.evaluate(() => host.unexpected), []);
  assert.deepEqual(unexpectedRequests, []);
  assert.deepEqual(pageErrors, []);
  record('decoy target untouched; no model requests or page errors');
  settingsPage = await browser.newPage({ locale: 'zh-CN', viewport: { width: 1100, height: 900 } });
  settingsPage.on('pageerror', (error) => pageErrors.push(error.stack || error.message));
  await settingsPage.goto(`${base}/#token=${runtime.token}`);
  {
    await openSettingsPage(settingsPage, 'model-control');
    const modelSettings = settingsPage.locator('#settings-model-control');
    await modelSettings.getByRole('region', { name: '整理模型列表', exact: true }).waitFor();
    const preserved = (await api('state')).preferences;
    const toggle = modelSettings.getByRole('switch', { name: '显示持续模式入口 ∞' });
    assert.ok(await toggle.isChecked());
    await settingsPage.getByRole('button', { name: '搜索设置', exact: true }).click();
    const search = settingsPage.getByRole('searchbox', { name: '搜索设置' });
    await search.fill('persistent');
    await settingsPage
      .locator('#settings-search-results button')
      .filter({ hasText: '显示持续模式入口' })
      .click();
    await modelSettings.locator('#model-show-persistent:focus').waitFor();
    for (const visible of [false, true]) {
      await toggle.click();
      await waitFor(
        async () => (await api('state')).preferences.showPersistent === visible,
        'Persistent visibility saved',
      );
      await modelSettings
        .locator('#model-show-persistent[aria-checked="' + visible + '"]:enabled')
        .waitFor();
      assert.deepEqual((await api('state')).preferences, { ...preserved, showPersistent: visible });
    }
    record('search opens the Persistent switch and visibility changes preserve model preferences');
    await modelSettings.getByLabel('新模型分组名称').fill('合成分组');
    await modelSettings.getByRole('button', { name: '新增分组', exact: true }).click();
    const created = await waitFor(
      async () => (await api('state')).preferences.groups.find((g) => g.name === '合成分组'),
      'custom model group persisted',
    );
    await modelSettings.locator('[data-model-id="alpha"] input[type="checkbox"]').check();
    await modelSettings.getByLabel('批量操作', { exact: true }).selectOption('maker');
    await modelSettings.getByLabel('批量指定厂家').fill('合成厂家');
    await modelSettings.getByRole('button', { name: '指定厂家', exact: true }).click();
    await waitFor(
      async () =>
        (await api('state')).preferences.modelOverrides.alpha?.manufacturer === '合成厂家',
      'manufacturer persisted through settings',
    );
    await modelSettings.getByLabel('批量操作', { exact: true }).selectOption('group');
    await modelSettings.getByLabel('批量移动分组').selectOption(created.id);
    await modelSettings.getByRole('button', { name: '移动模型', exact: true }).click();
    await waitFor(
      async () => (await api('state')).preferences.modelOverrides.alpha?.groupId === created.id,
      'model group persisted through settings',
    );
    await settingsPage.reload();
    await modelSettings.getByRole('region', { name: '整理模型列表', exact: true }).waitFor();
    await modelSettings
      .getByRole('region', { name: '分组：合成分组' })
      .locator('[data-model-id="alpha"]')
      .waitFor();
    const restored = (await api('state')).preferences;
    assert.deepEqual(restored.pinned, preserved.pinned);
    assert.deepEqual(restored.presets, preserved.presets);
    assert.deepEqual(restored.modelOrder, preserved.modelOrder);
    await modelSettings.getByRole('button', { name: '删除分组 合成分组', exact: true }).click();
    await modelSettings
      .locator('.settings-key-dialog[open]')
      .getByRole('button', { name: '确认删除', exact: true })
      .click();
    await modelSettings
      .getByRole('region', { name: '分组：合成厂家' })
      .locator('[data-model-id="alpha"]')
      .waitFor();
    await modelSettings.locator('[data-model-id="alpha"] input[type="checkbox"]').check();
    await modelSettings.getByLabel('批量操作', { exact: true }).selectOption('reset');
    await modelSettings.getByRole('button', { name: '恢复自动分类', exact: true }).click();
    await modelSettings
      .locator('.settings-key-dialog[open]')
      .getByRole('button', { name: '确认恢复', exact: true })
      .click();
    await waitFor(
      async () => !(await api('state')).preferences.modelOverrides.alpha,
      'automatic classification restored',
    );
    record(
      'real settings persist manufacturer and custom group across reload, delete safely and preserve favorites/order/presets',
    );
  }

  await openSettingsPage(settingsPage, 'general');
  const advanced = settingsPage.getByRole('switch', { name: '高级设置', exact: true });
  if (!(await advanced.isChecked())) await advanced.click();
  await settingsPage.locator('.settings-app[data-settings-advanced="true"]').waitFor();
  await settingsPage
    .getByRole('navigation', { name: '设置分类' })
    .getByRole('link', { name: '总览', exact: true })
    .click();
  const themeControl = async (placement, label) => {
    await settingsPage.getByLabel('材质位置', { exact: true }).selectOption(placement);
    await settingsPage.locator(`#settings-surface-materials #theme-${placement}`).waitFor();
    return settingsPage.getByLabel(`${label}主题`, { exact: true });
  };
  const surfaceState = async () => (await request('surfaces', { op: 'state' })).body;
  // Wait for the projected advanced preference and sidebar normalization before comparing.
  const beforeAppearance = await waitFor(async () => {
    const { panelPreferences } = (await request('state')).body;
    return panelPreferences.settingsAdvanced && panelPreferences.ui.layoutMode === 'workbench'
      ? panelPreferences
      : null;
  }, 'appearance projection settles before comparing independent feature settings');
  const beforeModel = (await api('state')).preferences;
  const chosen = { sidebar: 'black', overlay: 'frosted', desktop: 'matte', edge: 'native-glass' };
  await openSettingsPage(settingsPage, 'overview');
  for (const [placement, label] of Object.entries({
    sidebar: '侧栏',
    overlay: '页面浮层',
    desktop: '桌面窗口',
    edge: '贴边 / 刘海',
  })) {
    const control = await themeControl(placement, label);
    await waitFor(() => control.isEnabled(), `${label} ready`);
    await control.selectOption(chosen[placement]);
    await waitFor(
      async () => (await surfaceState()).preferences.themes[placement].theme === chosen[placement],
      `${label} saves`,
    );
  }
  await settingsPage.getByLabel('贴边 / 刘海液态变体', { exact: true }).click();
  await waitFor(
    async () => (await surfaceState()).preferences.themes.edge.liquidVariant === 'clear',
    'variant saves',
  );
  // Search reveals the edge controls even when the fixture has no features on that edge.
  await settingsPage.getByRole('button', { name: '搜索设置', exact: true }).click();
  const search = settingsPage.getByRole('searchbox', { name: '搜索设置' });
  await search.fill('贴边 / 刘海位置');
  await search.press('Enter');
  await settingsPage.getByLabel('贴边边缘', { exact: true }).selectOption('left');
  await waitFor(async () => (await surfaceState()).preferences.edge.edge === 'left', 'edge saves');
  const position = settingsPage.getByLabel('贴边位置', { exact: true });
  await waitFor(() => position.isEnabled(), 'position ready after saving edge');
  await position.focus();
  await position.press('Home');
  await waitFor(
    async () => (await surfaceState()).preferences.edge.position === 0,
    'keyboard position saves',
  );
  await settingsPage.reload();
  await openSettingsPage(settingsPage, 'overview');
  for (const [placement, label] of Object.entries({
    sidebar: '侧栏',
    overlay: '页面浮层',
    desktop: '桌面窗口',
    edge: '贴边 / 刘海',
  })) {
    const control = await themeControl(placement, label);
    await waitFor(
      async () => (await control.inputValue()) === chosen[placement],
      `${label} restored`,
    );
  }
  assert.equal(
    await settingsPage
      .getByLabel('贴边 / 刘海液态变体', { exact: true })
      .getAttribute('aria-pressed'),
    'true',
  );
  assert.deepEqual((await request('state')).body.panelPreferences, beforeAppearance);
  assert.deepEqual((await api('state')).preferences, beforeModel);
  await settingsPage.getByRole('link', { name: '总览', exact: true }).click();
  for (const [id, name] of [
    ['outline', '回答大纲'],
    ['next', '下一步建议'],
  ]) {
    await settingsPage.getByRole('switch', { name: `启用${name}`, exact: true }).click();
    await settingsPage.locator(`#placement-${id}:enabled`).waitFor();
  }
  await settingsPage
    .getByRole('group', { name: '主界面形式', exact: true })
    .getByRole('button', { name: '页面浮层', exact: true })
    .click();
  await waitFor(
    async () => (await request('features', { op: 'state' })).body.mainPlacement === 'overlay',
    'one main placement saved',
  );
  for (const name of ['回答大纲', '任务清单', '下一步建议', '模型切换']) {
    const placement = settingsPage.getByLabel(`${name}默认位置`, { exact: true });
    await waitFor(() => placement.isEnabled(), `${name} placement unlocked after handoff`);
    await placement.locator('option[value="overlay"]').waitFor({ state: 'attached' });
    assert.deepEqual(
      await waitFor(async () => {
        const options = await settingsPage
          .getByLabel(`${name}默认位置`, { exact: true })
          .locator('option')
          .evaluateAll((nodes) => nodes.map((n) => n.value));
        return options[0] === 'overlay' ? options : null;
      }, `${name} placement options updated`),
      ['overlay', 'edge'],
    );
  }
  await settingsPage
    .getByRole('main', { name: '总览', exact: true })
    .screenshot({ path: join(output, 'settings-placement-themes.png') });
  await settingsPage.close();
  record(
    'four surface themes persist independently without changing model or legacy workbench preferences',
  );
  await exercisePanels({ page, api, request, waitFor, fixtureOrigin, record });
  assert.deepEqual(pageErrors, []);
  assert.deepEqual(unexpectedRequests, []);
  report.passed = true;
} catch (error) {
  report.errors.push(String(error.stack || error));
  if (settingsPage && !settingsPage.isClosed()) {
    report.settingsFailure = await settingsPage
      .evaluate(() => ({
        title: document.title,
        width: innerWidth,
        links: [...document.querySelectorAll('nav a')].map((node) => node.textContent),
        text: document.body.innerText.slice(0, 6000),
      }))
      .catch(() => null);
    await settingsPage.screenshot({ path: join(output, 'settings-failure.png') }).catch(() => {});
  }
  if (serviceLog)
    report.serviceLog = serviceLog.replaceAll(runtime?.token || 'never-match-token', '[redacted]');
  console.error(error);
  process.exitCode = 1;
} finally {
  await stopService();
  if (browser)
    await Promise.race([browser.close().catch(() => {}), delay(2500, undefined, { ref: false })]);
  if (chromeServer) {
    await Promise.race([
      chromeServer.close().catch(() => {}),
      delay(2500, undefined, { ref: false }),
    ]);
    if (chromeServer.process().exitCode === null && chromeServer.process().signalCode === null)
      chromeServer.process().kill('SIGKILL');
  }
  fixture.closeAllConnections();
  await new Promise((done) => fixture.close(done));
  clearTimeout(budget);
  rmSync(directory, { recursive: true, force: true });
  report.expired = expired;
  report.pageErrors = pageErrors;
  report.unexpectedRequests = unexpectedRequests;
  writeFileSync(join(output, 'report.json'), JSON.stringify(report, null, 2) + '\n');
}
console.log(
  `${report.checks.length} integration checks ${report.passed ? 'passed' : 'completed before failure'}`,
);
