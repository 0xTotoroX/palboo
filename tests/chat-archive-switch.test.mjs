/*
 * [INPUT]: 宿主归档控制器、真实设置生命周期及合成聊天。
 * [OUTPUT]: 验证开关阻断、预览失效、执行途中停发与实际回执计数。
 * [POS]: 宿主归档开关回归，仅使用隔离页面与内存数据。
 * [PROTOCOL]: 变更时更新此头部，然后检查 AGENTS.md。
 */
import assert from 'node:assert/strict';
import test from 'node:test';
import { chromium } from 'playwright';
import { buildPanel } from '../scripts/build-panel.mjs';
import { createLocalChatArchive } from '../ui/codex/chat-archive.js';

function fixture() {
  const threads = Array.from({ length: 10 }, (_, i) => ({ id: String(i), updatedAt: 1700000000 }));
  const sent = [];
  const host = {
    identity: ['fixture'],
    sameAccount: () => true,
    list: async (_, external) => ({ data: external ? [] : threads }),
    projectMetadata: async () => ({
      projects: new Map(),
      assignments: {},
      aliases: new Map(),
      projectless: new Set(threads.map(({ id }) => id)),
    }),
    active: () => false,
    idle: () => true,
    scheduled: async () => new Set(),
    pinned: async () => new Set(),
    archive: async (id) => {
      sent.push(id);
    },
  };
  let connections = 0;
  const run = createLocalChatArchive({
    isCurrent: () => true,
    resolve: async () => {
      connections++;
      return host;
    },
  });
  return { run, host, sent, connections: () => connections };
}

test('disable blocks all host operations and reopening requires fresh confirmation', async () => {
  const { run, connections, sent } = fixture();
  const plan = await run('preview');
  run.setEnabled(false);
  for (const op of ['list', 'preview', 'apply']) {
    await assert.rejects(run(op, plan.id), /归档已关闭/);
  }
  run.setEnabled(true);
  await assert.rejects(run('apply', plan.id), /预览已失效/);
  assert.equal(connections(), 1);
  assert.deepEqual(sent, []);
  const fresh = await run('preview');
  run.setEnabled(true);
  assert.equal((await run('apply', fresh.id)).archived, 10);
});

test('disable inside a batch stops the next unsent item, even after immediate re-enable', async () => {
  const { run, host, sent } = fixture();
  const receipt = Promise.withResolvers();
  const dispatched = Promise.withResolvers();
  host.archive = (id) => {
    sent.push(id);
    run.setEnabled(false);
    run.setEnabled(true);
    dispatched.resolve();
    return receipt.promise;
  };
  const plan = await run('preview');
  const result = run('apply', plan.id);
  await dispatched.promise;
  await assert.rejects(run('preview'), /正在处理/);
  receipt.resolve();
  assert.deepEqual(await result, { archived: 1, failed: 0, skipped: 9 });
  assert.deepEqual(sent, ['0']);
});

test('disable during protected eligibility check prevents the first send', async () => {
  const { run, host, sent } = fixture();
  const reading = Promise.withResolvers();
  const reply = Promise.withResolvers();
  host.read = (id) => {
    reading.resolve(id);
    return reply.promise;
  };
  const plan = await run('preview', null, null, { protect: true });
  assert.equal(plan.count, 10);
  const result = run('apply', plan.id);
  const id = await reading.promise;
  run.setEnabled(false);
  run.setEnabled(true);
  reply.resolve({ id, updatedAt: 1700000000 });
  assert.deepEqual(await result, { archived: 0, failed: 0, skipped: 10, verified: false });
  assert.deepEqual(sent, []);
});

test('an outstanding preview cannot publish a plan across disable and re-enable', async () => {
  const { run, host, sent } = fixture();
  const reading = Promise.withResolvers();
  const reply = Promise.withResolvers();
  host.scheduled = () => {
    reading.resolve();
    return reply.promise;
  };
  const preview = run('preview');
  await reading.promise;
  run.setEnabled(false);
  run.setEnabled(true);
  reply.resolve(new Set());
  await assert.rejects(preview, /重新预览/);
  assert.deepEqual(sent, []);
});

test('public host API waits for saved settings and follows pushes and recovery reads', async (t) => {
  const bundle = await buildPanel();
  const browser = await chromium.launch({
    executablePath: process.env.PALBOO_CHROME_BIN || undefined,
  });
  t.after(() => browser.close());
  const page = await browser.newPage();
  await page.route('https://fixture.test/**', (route) =>
    route.fulfill({ contentType: 'text/html', body: '<!doctype html><main></main>' }),
  );
  await page.goto('https://fixture.test');
  await page.evaluate(() => {
    window.__companionHostRequest = (raw) => {
      const { id, path } = JSON.parse(raw);
      if (path === '/stepwise/settings') window.settingsRequest = id;
      else queueMicrotask(() => window.__companionDesktop.complete(id, {}));
    };
  });
  await page.evaluate(bundle);
  await page.waitForFunction(() => !!window.settingsRequest);
  const observed = await page.evaluate(async () => {
    const panel = window.__companionFloatingPanel;
    const apply = () => panel.archiveLocalChats('apply', 'no-preview').catch((e) => e.message);
    const reply = (settings) =>
      window.__companionDesktop.complete(window.settingsRequest, { settings });
    const legacy = { promptEnhancementEnabled: false, terminologyEnabled: false };
    const cold = apply();
    reply({ ...legacy, chatArchiveEnabled: false });
    const saved = await cold;
    await panel.syncSettings({ chatArchiveEnabled: true });
    const reopened = await apply();
    const staleRead = panel.loadSettings();
    await Promise.resolve();
    await panel.syncSettings({ chatArchiveEnabled: false });
    reply({ ...legacy, chatArchiveEnabled: true });
    await staleRead;
    const disabled = await apply();
    const recovery = panel.loadSettings();
    await Promise.resolve();
    reply(legacy);
    await recovery;
    return { saved, reopened, disabled, legacy: await apply() };
  });
  assert.match(observed.saved, /归档已关闭/);
  assert.match(observed.reopened, /预览已失效/);
  assert.match(observed.disabled, /归档已关闭/);
  assert.match(observed.legacy, /预览已失效/);
});
