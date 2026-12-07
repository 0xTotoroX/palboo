/* [INPUT]: Packaged archive API, sidebar, settings component and synthetic host.
 * [OUTPUT]: Project selection, scoped visibility and refresh, confirmation and narrow settings flow.
 * [POS]: No connection to the user's local ChatGPT history.
 * [PROTOCOL]: Keep tests/AGENTS.md in sync. */
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import test from 'node:test';
import { build } from 'esbuild';
import { chromium } from 'playwright';
import { buildPanel } from '../scripts/build-panel.mjs';
import { createLocalChatArchive } from '../ui/codex/chat-archive.js';
import { normalizeArchiveFilters, selectArchiveChats } from '../ui/codex/chat-archive-filters.js';

let browserPromise;
async function isolatedPage(t, options) {
  browserPromise ??= chromium.launch();
  const page = await (await browserPromise).newPage(options);
  t.after(() => page.close());
  return page;
}
test.after(async () => (await browserPromise)?.close());

test('archives only the confirmed local snapshot and reports partial failures', async () => {
  const firstPage = [
    { id: 'one', name: 'A title' },
    { id: 'side', attachedToThreadId: 'one' },
  ];
  const nextPage = [
    { id: 'two', status: { type: 'active' }, preview: 'A message snippet' },
    { id: 'temporary', ephemeral: true },
  ];
  const requests = [];
  const archived = [];
  const scheduled = new Set(['one']);
  const host = {
    identity: ['account', 'user'],
    sameAccount: () => true,
    async list(cursor) {
      requests.push(cursor);
      return cursor ? { data: nextPage } : { data: firstPage, nextCursor: 'next' };
    },
    scheduled: async () => scheduled,
    active: (thread) => thread.status?.type === 'active',
    async archive(id) {
      archived.push(id);
      if (id === 'two') throw Error('unavailable');
    },
  };
  const run = createLocalChatArchive({ isCurrent: () => true, resolve: async () => host });
  await assert.rejects(() => run('apply', 'unknown'), /预览已失效/);
  const { id, ...preview } = await run('preview');
  assert.deepEqual(preview, {
    cli: null,
    total: 2,
    groups: [{ cli: 'codex', count: 2 }],
    count: 2,
    running: 1,
    scheduled: 1,
  });
  assert.deepEqual(requests, [null, 'next']);
  assert.deepEqual(archived, []);
  await assert.rejects(() => run('apply', 'wrong'), /预览已失效/);
  scheduled.add('two');
  await assert.rejects(() => run('apply', id), /聊天或连接已变化/);
  assert.deepEqual(archived, []);
  const confirmed = await run('preview', null, null, {}, true);
  assert.deepEqual(
    confirmed.sessions.map(({ id, title, active, scheduled }) => ({
      id,
      title,
      active,
      scheduled,
    })),
    [
      { id: 'one', title: 'A title', active: false, scheduled: true },
      { id: 'two', title: null, active: true, scheduled: true },
    ],
  );
  assert.deepEqual(await run('apply', confirmed.id), { archived: 1, failed: 1, skipped: 0 });
  assert.deepEqual(archived, ['one', 'two']);
  await assert.rejects(() => run('apply', confirmed.id), /预览已失效/);

  nextPage.push({ id: 'one' });
  await assert.rejects(() => run('preview'), /无法完整读取/);
});

test('native archive leaves legacy external chats out of previews and writes', async () => {
  const archived = [];
  const host = {
    identity: ['account', 'user'],
    sameAccount: () => true,
    list: async () => ({
      data: [
        { id: 'native' },
        { id: 'legacy', modelProvider: 'codexhost' },
        { id: 'legacy-cli', cliVersion: 'codexhost' },
      ],
    }),
    scheduled: async () => new Set(),
    active: () => false,
    archive: async (id) => archived.push(id),
  };
  const run = createLocalChatArchive({ isCurrent: () => true, resolve: async () => host });
  const plan = await run('preview', null, null, {}, true);
  assert.deepEqual(
    plan.sessions.map(({ id }) => id),
    ['native'],
  );
  await run('apply', plan.id);
  assert.deepEqual(archived, ['native']);
});

test('a disconnection inside a batch stops further dispatch', async () => {
  let connected = true;
  const archived = [];
  const host = {
    identity: [],
    sameAccount: () => true,
    list: async () => ({
      data: Array.from({ length: 9 }, (_, n) => ({ id: String(n) })),
    }),
    scheduled: async () => new Set(),
    active: () => false,
    async archive(id) {
      archived.push(id);
      connected = false;
    },
  };
  const run = createLocalChatArchive({ isCurrent: () => connected, resolve: async () => host });
  const plan = await run('preview');
  assert.deepEqual(await run('apply', plan.id), { archived: 1, failed: 0, skipped: 8 });
  assert.equal(archived.length, 1);
});

test('inclusive local dates select the correct chats', () => {
  const filters = normalizeArchiveFilters({
    project: 'p',
    dateField: 'created',
    from: '2026-11-01',
    through: '2026-11-01',
  });
  const chat = (id, date, project = 'p') => ({
    cli: 'codex',
    project,
    thread: { id, createdAt: new Date(date).getTime() / 1000 },
  });
  const result = selectArchiveChats(
    [
      chat('begin', '2026-11-01T00:00:00'),
      chat('end', '2026-11-01T23:59:59'),
      chat('next', '2026-11-02T00:00:00'),
      chat('other', '2026-11-01T12:00:00', 'q'),
    ],
    'codex',
    filters,
  );
  assert.deepEqual(
    result.selected.map(({ thread }) => thread.id),
    ['begin', 'end'],
  );
  assert.throws(() => normalizeArchiveFilters({ from: '2026-02-30' }), /归档规则无效/);
  assert.throws(
    () => normalizeArchiveFilters({ from: '2026-11-01', inactiveDays: 7 }),
    /归档规则无效/,
  );
});

test('the weekly rule preserves recent, pinned and scheduled chats and verifies archiving', async () => {
  const day = 86_400_000;
  const thread = (id, days, projectId = 'p') => ({
    id,
    projectId,
    updatedAt: Date.now() - days * day,
    status: { type: 'idle' },
  });
  const threads = [
    thread('one', 8),
    thread('two', 9),
    thread('three', 10),
    thread('archive', 11),
    thread('pinned', 12),
    thread('scheduled', 13),
    thread('busy', 14),
    thread('q-only', 16, 'q'),
    thread('unknown-project', 16, 'not-known'),
    thread('free', 16, null),
  ];
  const done = new Set();
  const workspace = {
    projects: new Map([
      ['p', { label: 'P', roots: [] }],
      ['q', { label: 'Q', roots: [] }],
    ]),
    assignments: {},
    aliases: new Map(),
    projectless: new Set(['free']),
  };
  const host = {
    identity: ['fixture'],
    sameAccount: () => true,
    projectMetadata: async () => workspace,
    list: async (_, archived) => ({
      data: threads.filter(({ id }) => Boolean(archived) === done.has(id)),
    }),
    read: async (id) => threads.find((thread) => thread.id === id),
    active: ({ id }) => id === 'busy',
    idle: ({ id }) => id !== 'busy',
    pinned: async () => new Set(['pinned']),
    scheduled: async () => new Set(['scheduled']),
    archive: async (id) => {
      done.add(id);
    },
  };
  const run = createLocalChatArchive({ isCurrent: () => true, resolve: async () => host });
  const filters = { inactiveDays: 7, keepRecent: 3, protect: true };
  const plan = await run('preview', null, 'codex', filters);
  assert.equal(plan.count, 3);
  assert.equal(plan.unresolvedProjects, 1);
  assert.equal(plan.projects.find((p) => p.id === 'projectless').count, 2);
  assert.equal(done.size, 0);
  const result = await run('apply', plan.id);
  assert.deepEqual([...done], ['archive', 'free', 'unknown-project']);
  assert.equal(result.verified, true);
  assert.deepEqual(
    result.projects.find(({ id }) => id === 'p'),
    { id: 'p', label: 'P', remaining: 6 },
  );
});

test('projectless with pinned-only protection rechecks pins and includes task impact', async () => {
  const threads = ['active', 'hidden-pin', 'pin', 'project', 'scheduled', 'unknown'].map((id) => ({
    id,
    updatedAt: 123456,
    isPinned: id === 'hidden-pin',
    projectId: id === 'project' ? 'p' : null,
  }));
  const metadata = {
    projects: new Map([['p', { roots: [], label: 'Project' }]]),
    aliases: new Map(),
    assignments: {},
    projectless: new Set(['active', 'hidden-pin', 'pin', 'scheduled']),
  };
  const pinned = new Set(['pin']);
  const done = new Set();
  const host = {
    identity: ['fixture'],
    sameAccount: () => true,
    projectMetadata: async () => metadata,
    list: async (_, archived) => ({
      data: threads.filter((t) => Boolean(archived) === done.has(t.id)),
    }),
    read: async (id) => threads.find((t) => t.id === id),
    active: (t) => t.id === 'active',
    idle: (t) => t.id !== 'active',
    pinned: async () => pinned,
    scheduled: async () => new Set(['scheduled']),
    archive: async (id) => {
      done.add(id);
      pinned.add('scheduled');
    },
  };
  const run = createLocalChatArchive({ isCurrent: () => true, resolve: async () => host });
  const plan = await run('preview', null, null, { project: 'projectless', keepPinned: true }, true);
  assert.deepEqual(
    plan.sessions.map((t) => t.id),
    ['active', 'scheduled', 'unknown'],
  );
  assert.equal(plan.sessions.find((t) => t.id === 'unknown').project, 'projectless');
  assert.equal(plan.sessions.find((t) => t.id === 'unknown').projectUnresolved, true);
  assert.equal(plan.running, 1);
  assert.equal(plan.scheduled, 1);
  assert.equal(plan.filters.keepPinned, true);
  const result = await run('apply', plan.id);
  assert.deepEqual([...done], ['active']);
  assert.equal(result.skipped, 2);
  assert.equal(result.verified, true);
  assert.deepEqual(result.projects, [{ id: 'projectless', label: null, remaining: 4 }]);

  const next = await run('preview', null, null, { project: 'projectless', keepPinned: true });
  metadata.assignments.unknown = { projectKind: 'local', projectId: 'p' };
  await assert.rejects(run('apply', next.id), /变化/);
  assert.deepEqual([...done], ['active']);
});

test('a cloud preview binds confirmation to the cloud host and excludes other sources', async () => {
  const source = { custom: 'codex-cloud-agent' };
  const threads = [
    { id: 'shared-id', source, updatedAt: 12345 },
    { id: 'pinned', source, updatedAt: 12345 },
    { id: 'child', source, updatedAt: 12345, parentThreadId: 'shared-id' },
    { id: 'other', source: 'vscode', updatedAt: 12345 },
  ];
  const localCalls = [];
  const saved = new Set();
  const cloud = {
    identity: ['test-account', 'test-user'],
    sameAccount: () => true,
    async list(_, archived = false) {
      return { data: threads.filter(({ id }) => archived === saved.has(id)) };
    },
    projectMetadata: async () => ({
      projects: new Map(),
      aliases: new Map(),
      assignments: {},
      projectless: new Set(),
    }),
    read: async (id) => threads.find((t) => t.id === id),
    pinned: async () => new Set(['pinned']),
    scheduled: async () => new Set(),
    active: () => false,
    archive: async (id) => saved.add(id),
  };
  const run = createLocalChatArchive({
    isCurrent: () => true,
    resolve: async (source) => {
      if (source === 'cloud') return cloud;
      localCalls.push(source);
      throw Error('unexpected local host');
    },
  });
  const list = await run('list', null, null, undefined, false, 'cloud');
  assert.equal(list.source, 'cloud');
  assert.equal(list.total, 2);
  const plan = await run(
    'preview',
    null,
    null,
    { project: 'projectless', keepPinned: true },
    true,
    'cloud',
  );
  assert.equal(plan.source, 'cloud');
  assert.deepEqual(
    plan.sessions.map(({ id }) => id),
    ['shared-id'],
  );
  assert.equal(saved.size, 0);
  const result = await run('apply', plan.id);
  assert.deepEqual([...saved], ['shared-id']);
  assert.deepEqual(localCalls, []);
  assert.equal(result.verified, true);
  assert.equal(result.source, 'cloud');
});

test('all scopes bind one preview to four inventories and stop on drift or partial failure', async () => {
  const sources = ['local', 'cloud', 'chatgpt', 'chatgpt-work'];
  const hosts = new Map();
  const rows = new Map();
  const writes = [];
  let failing;
  let unavailable;
  for (const source of sources) {
    const thread = {
      id: 'same-id',
      title: 'Same title',
      updatedAt: 12345,
      ...(source === 'cloud' && { source: { custom: 'codex-cloud-agent' } }),
    };
    const pinned = { ...thread, id: 'pinned', isPinned: true };
    const data = [thread, pinned];
    rows.set(source, data);
    const saved = new Set();
    hosts.set(source, {
      identity: ['acct', 'user'],
      sameAccount: () => true,
      list: async (_, archived = false) => ({
        data: data.filter((t) => saved.has(t.id) === archived),
      }),
      projectMetadata: async () => ({
        projects: new Map(),
        assignments: {},
        aliases: new Map(),
        projectless: new Set(),
      }),
      pinned: () => new Set(),
      scheduled: () => (source.startsWith('chatgpt') ? null : new Set()),
      idle: () => true,
      active: () => (source.startsWith('chatgpt') ? null : source === 'local'),
      read: async (id) => data.find((t) => t.id === id),
      archive: async (id) => {
        writes.push([source, id]);
        if (source === failing) throw Error('write failed');
        saved.add(id);
      },
    });
  }
  const run = createLocalChatArchive({
    isCurrent: () => true,
    resolve: async (source) => {
      if (source === unavailable) throw Error('source unavailable');
      return hosts.get(source);
    },
  });
  const preview = () => run('preview', null, null, { keepPinned: true }, true, 'all');
  const list = () => run('list', null, null, undefined, false, 'all');
  const protectedPlan = await run('preview', null, null, { protect: true }, true, 'all');
  assert.deepEqual(
    protectedPlan.sessions.map((s) => s.source),
    ['cloud', 'chatgpt', 'chatgpt-work'],
  );
  const plan = await preview();
  assert.deepEqual(
    plan.scopes.map((s) => [s.source, s.total, s.count]),
    sources.map((s) => [s, 2, 1]),
  );
  assert.deepEqual(
    plan.sessions.map((s) => [s.source, s.id]),
    sources.map((s) => [s, 'same-id']),
  );
  assert.equal(plan.count, 4);
  assert.equal((await list()).total, 8);
  rows.get('chatgpt-work')[0].updatedAt++;
  await assert.rejects(run('apply', plan.id), /已变化/);
  assert.deepEqual(writes, []);
  const changed = await preview();
  hosts.get('chatgpt-work').identity = ['other', 'user'];
  await assert.rejects(run('apply', changed.id), /已变化/);
  hosts.get('chatgpt-work').identity = ['acct', 'user'];
  unavailable = 'cloud';
  await assert.rejects(preview(), /source unavailable/);
  unavailable = undefined;
  assert.deepEqual(writes, []);
  const next = await preview();
  await list();
  failing = 'cloud';
  const partial = await run('apply', next.id);
  assert.deepEqual(writes, [
    ['local', 'same-id'],
    ['cloud', 'same-id'],
  ]);
  assert.deepEqual(
    [partial.archived, partial.failed, partial.skipped, partial.verified],
    [1, 1, 2, false],
  );
  await assert.rejects(run('apply', next.id), /已失效/);
  failing = undefined;
  const rest = await preview();
  assert.equal(rest.scopes[0].count, 0);
  const done = await run('apply', rest.id);
  assert.deepEqual([done.archived, done.failed, done.skipped, done.verified], [3, 0, 0, true]);
  assert.equal((await preview()).count, 0);
  assert.equal((await list()).total, 4);
  await assert.rejects(
    run('preview', null, null, { project: 'projectless' }, false, 'all'),
    /所有范围/,
  );
});

test('settings requires confirmation and displays the real result', async (t) => {
  const {
    outputFiles: [script],
  } = await build({
    stdin: {
      resolveDir: process.cwd(),
      loader: 'tsx',
      contents: `
import React from 'react'; import {createRoot} from 'react-dom/client';
import {ChatArchiveSettings} from './ui/settings/chat-archive-settings';
import {setLocale} from './ui/shared/i18n.js';
setLocale('en');
createRoot(document.querySelector('main')).render(<React.StrictMode><ChatArchiveSettings disabled={false}
  targetId="fixture" notify={(text, failed) => { document.getElementById('result').textContent = text;
  document.getElementById('result').dataset.failed = String(failed); }} /></React.StrictMode>);`,
    },
    bundle: true,
    write: false,
    format: 'iife',
    jsx: 'automatic',
    define: { 'import.meta.url': '"https://archive.test/settings.js"' },
  });
  const page = await isolatedPage(t, {
    viewport: { width: 320, height: 640 },
    reducedMotion: 'reduce',
  });
  const requests = [];
  let echoRules = true;
  let includeSessions = true;
  let applyResult = { archived: 3, failed: 1, skipped: 0 };
  let failList = false;
  let inventory = {
    total: 10,
    groups: [
      { cli: 'codex', count: 6 },
      { cli: 'antigravity', count: 4 },
    ],
  };
  await page.route('https://archive.test/**', async (route) => {
    if (new URL(route.request().url()).pathname === '/api/chat-archive') {
      assert.equal(route.request().headers().authorization, 'Bearer fixture');
      const body = route.request().postDataJSON();
      requests.push(body);
      if (body.op === 'list' && failList)
        return route.fulfill({ status: 503, json: { error: 'Fixture list read failed' } });
      if (body.op === 'apply') {
        inventory = {
          total: 6,
          groups: [{ cli: 'codex', count: 6 }],
          projects: [{ id: 'palboo', label: 'Palboo', count: 5 }],
        };
      }
      const scopes = ['local', 'cloud', 'chatgpt', 'chatgpt-work'];
      const data =
        body.source === 'all'
          ? {
              total: 4,
              groups: [],
              scopes: scopes.map((source) => ({ source, total: 1, count: 1 })),
            }
          : inventory;
      return route.fulfill({
        json:
          body.op === 'list'
            ? { ...data, ...(body.source && { source: body.source }) }
            : body.op === 'preview'
              ? {
                  ...data,
                  ...(body.source && { source: body.source }),
                  id: 'fixture-plan',
                  cli: body.cli,
                  ...(echoRules && body.filters ? { filters: body.filters } : {}),
                  count: 4,
                  running: 1,
                  scheduled: 2,
                  sessions: includeSessions
                    ? Array.from({ length: 4 }, (_, index) => ({
                        id: body.source === 'all' ? 'shared-id' : `fixture-session-${index + 1}`,
                        ...(body.source === 'all' && { source: scopes[index] }),
                        cli: body.source === 'chatgpt-work' ? body.source : (body.cli ?? 'codex'),
                        title: `Example chat ${index + 1}`,
                        project: 'palboo',
                        projectLabel: 'Palboo',
                        created: Date.UTC(2026, 10, 8),
                        updated: Date.UTC(2026, 10, 12),
                        active: index === 0,
                        scheduled: index < 2,
                      }))
                    : [],
                }
              : applyResult,
      });
    }
    await route.fulfill({
      contentType: 'text/html',
      body: '<meta name="viewport" content="width=device-width"><main></main><output id="result"></output>',
    });
  });
  await page.goto('https://archive.test/#token=fixture');
  await page.addScriptTag({ content: script.text });
  const scope = page.getByRole('combobox', { name: 'Chat source' });
  assert.equal(await scope.inputValue(), '');
  assert.equal(await scope.locator('option:checked').innerText(), 'Select…');
  assert.equal(await scope.locator('option[value="all"]').innerText(), 'All local chats (10)');
  assert.deepEqual(requests, [{ op: 'list' }]);
  const archive = page.getByRole('button', { name: 'Preview archive' });
  assert.equal(await archive.isEnabled(), false);
  await scope.selectOption({ value: 'cli:antigravity' });
  await archive.click();
  const dialog = page.getByRole('dialog');
  await dialog.getByRole('heading', { name: 'Archive 4 local chats from antigravity?' }).waitFor();
  assert.match(await dialog.innerText(), /stop 1 running chats/);
  assert.match(await dialog.innerText(), /scheduled tasks linked to 2 chats/);
  assert.match(await dialog.innerText(), /Settings → Archived chats/);
  assert.equal(
    await dialog
      .getByRole('button', { name: 'Cancel', exact: true })
      .evaluate((n) => n === document.activeElement),
    true,
    'initial focus lands safely on Cancel',
  );
  const sessions = dialog.getByRole('list', { name: 'Sessions to archive' });
  assert.equal(await sessions.getByRole('listitem').count(), 4);
  const firstItem = sessions.getByRole('listitem').first();
  const collapsedText = await firstItem.innerText();
  assert.match(collapsedText, /Example chat 1.*In progress.*Scheduled/s);
  assert.doesNotMatch(collapsedText, /fixture-session-1/);
  await firstItem.getByRole('button').click();
  assert.match(
    await firstItem.innerText(),
    /Example chat 1.*antigravity.*Palboo.*Linked scheduled task.*fixture-session-1/s,
  );
  await page.keyboard.press('Escape');
  await dialog.waitFor({ state: 'hidden' });
  const previewRequest = { op: 'preview', cli: 'antigravity', includeSessions: true };
  assert.deepEqual(requests, [{ op: 'list' }, previewRequest]);
  await archive.click();
  await dialog.getByRole('button', { name: 'Confirm archive', exact: true }).click();
  await page
    .getByText('Archived 3 chats. 1 failed and 0 were skipped. Preview the remaining chats again.')
    .waitFor();
  await scope.getByText('All local chats (6)', { exact: true }).waitFor({ state: 'attached' });
  assert.equal(await page.locator('#result').getAttribute('data-failed'), 'true');
  assert.deepEqual(requests, [
    { op: 'list' },
    previewRequest,
    previewRequest,
    { op: 'apply', id: 'fixture-plan' },
    { op: 'list' },
  ]);
  assert.equal(await scope.inputValue(), '');
  assert.equal(await archive.isEnabled(), false);
  await scope.selectOption('all');
  await page.getByRole('combobox', { name: 'Projects', exact: true }).selectOption('palboo');
  const archiveFilters = page.locator('#chat-archive-filters');
  const openFilters = async () => {
    if (!(await archiveFilters.evaluate((details) => details.open)))
      await archiveFilters.locator('summary').click();
  };
  await openFilters();
  await page.getByRole('combobox', { name: 'Time filter' }).selectOption('range');
  assert.equal(await archive.isEnabled(), false);
  await page.getByRole('combobox', { name: 'Date field' }).selectOption('created');
  await page.getByLabel('Start date').fill('2026-11-01');
  await page.getByRole('combobox', { name: 'Archive protection' }).selectOption('pinned');
  echoRules = false;
  await archive.click();
  await page.getByText('Could not verify the archive preview. Preview again.').waitFor();
  assert.equal(await dialog.isVisible(), false);
  echoRules = true;
  includeSessions = false;
  await archive.click();
  await page.getByText('Could not verify the archive preview. Preview again.').waitFor();
  assert.equal(await dialog.isVisible(), false);
  includeSessions = true;
  await archive.click();
  await dialog.getByRole('button', { name: 'Confirm archive', exact: true }).waitFor();
  assert.match(await dialog.innerText(), /Project: Palboo.*Created from 2026-11-01/s);
  await sessions.getByRole('listitem').first().getByRole('button').click();
  assert.match(await sessions.getByRole('listitem').first().innerText(), /Date created/);
  assert.deepEqual(requests.at(-1), {
    op: 'preview',
    cli: null,
    includeSessions: true,
    filters: { project: 'palboo', dateField: 'created', from: '2026-11-01', keepPinned: true },
  });
  await dialog.getByRole('button', { name: 'Cancel', exact: true }).click();
  await page.getByRole('combobox', { name: 'Archive scope' }).selectOption('cloud');
  await archive.click();
  await dialog.getByRole('heading', { name: 'Archive 4 Codex cloud chats?' }).waitFor();
  assert.deepEqual(requests.slice(-2), [
    { op: 'list', source: 'cloud' },
    { op: 'preview', cli: null, source: 'cloud', includeSessions: true },
  ]);
  await dialog.getByRole('button', { name: 'Cancel', exact: true }).click();
  await page.getByRole('combobox', { name: 'Archive scope' }).selectOption('chatgpt');
  await archive.click();
  await dialog.getByRole('heading', { name: 'Archive 4 standard ChatGPT chats?' }).waitFor();
  assert.deepEqual(requests.slice(-2), [
    { op: 'list', source: 'chatgpt' },
    { op: 'preview', cli: null, source: 'chatgpt', includeSessions: true },
  ]);
  assert.equal(await page.locator('#chat-archive-protect option[value="all"]').count(), 0);
  await dialog.getByRole('button', { name: 'Cancel', exact: true }).click();
  await page.getByRole('combobox', { name: 'Archive scope' }).selectOption('chatgpt-work');
  await archive.click();
  await dialog.getByRole('heading', { name: 'Archive 4 ChatGPT Work chats?' }).waitFor();
  assert.deepEqual(requests.slice(-2), [
    { op: 'list', source: 'chatgpt-work' },
    { op: 'preview', cli: null, source: 'chatgpt-work', includeSessions: true },
  ]);
  await sessions.getByRole('listitem').first().getByRole('button').click();
  assert.match(await sessions.getByRole('listitem').first().innerText(), /ChatGPT Work/);
  await dialog.getByRole('button', { name: 'Cancel', exact: true }).click();
  await page.getByRole('combobox', { name: 'Archive scope' }).selectOption('all');
  await openFilters();
  await page.getByRole('combobox', { name: 'Archive protection' }).selectOption('pinned');
  await archive.click();
  await dialog.getByRole('heading', { name: 'Archive 4 chats across all scopes?' }).waitFor();
  assert.match(await dialog.innerText(), /Codex cloud chats \(1\)/);
  const cloudRow = sessions.getByRole('listitem').nth(1);
  await cloudRow.getByRole('button').click();
  assert.match(await cloudRow.innerText(), /Codex cloud chats/);
  assert.equal(await sessions.getByRole('button', { expanded: true }).count(), 1);
  assert.deepEqual(requests.at(-1), {
    op: 'preview',
    source: 'all',
    cli: null,
    includeSessions: true,
    filters: { keepPinned: true },
  });
  applyResult = { archived: 3, failed: 0, skipped: 0, verified: false };
  failList = true;
  await dialog.getByRole('button', { name: 'Confirm archive', exact: true }).click();
  const unknown = 'Could not confirm the result. Check Archived Chats in ChatGPT Settings first.';
  await page.getByText(unknown, { exact: true }).waitFor();
  const refresh = page.getByRole('button', { name: 'Refresh', exact: true });
  await refresh.and(page.locator('button:not(:disabled)')).waitFor();
  assert.equal(await page.locator('#result').textContent(), unknown);
  failList = false;
  await refresh.click();
  await archive.click();
  applyResult = { archived: 4, failed: 0, skipped: 0, verified: true };
  await dialog.getByRole('button', { name: 'Confirm archive', exact: true }).click();
  await dialog.waitFor({ state: 'hidden' });
  assert.equal(await page.locator('#result').textContent(), '');
});

test('38-candidate archive dialog keeps first row unclipped, safe focus and keyboard details', async (t) => {
  const {
    outputFiles: [script],
  } = await build({
    stdin: {
      resolveDir: process.cwd(),
      loader: 'tsx',
      contents: `
import React from 'react';
import { createRoot } from 'react-dom/client';
import { ChatArchiveSettings } from './ui/settings/chat-archive-settings';
import { setLocale } from './ui/shared/i18n.js';
setLocale('zh-CN');
createRoot(document.querySelector('main')).render(
  <div className="settings-app">
    <ChatArchiveSettings disabled={false} targetId="fixture" notify={() => {}} />
  </div>
);`,
    },
    bundle: true,
    write: false,
    format: 'iife',
    jsx: 'automatic',
    define: { 'import.meta.url': '"https://archive.test/settings.js"' },
  });
  const styles =
    '*,*::before,*::after{box-sizing:border-box}body{margin:0}\n' +
    (
      await Promise.all([
        readFile('ui/shared/tokens.css', 'utf8'),
        readFile('ui/settings/settings-layout.css', 'utf8'),
        readFile('ui/settings/settings-controls.css', 'utf8'),
        readFile('ui/settings/chat-archive-sessions.css', 'utf8'),
      ])
    ).join('\n');
  const sessions38 = Array.from({ length: 38 }, (_, i) => ({
    id: `019a2f3c-8d1e-7b2a-9c4f-${String(100000000000 + i).slice(-12)}`,
    cli: 'antigravity',
    title:
      i === 0
        ? '这是一条非常长的会话标题用于验证折行与展开效果，确保长标题在窄窗口和桌面端都能清楚辨认'
        : `归档候选会话 ${i + 1}`,
    project: i % 2 === 0 ? 'palboo' : 'projectless',
    projectLabel: i % 2 === 0 ? 'Palboo' : null,
    created: Date.UTC(2026, 9, 1 + (i % 20)),
    updated: Date.UTC(2026, 10, 22 - (i % 20)),
    active: i === 0,
    scheduled: i < 2,
  }));
  const page = await isolatedPage(t, {
    viewport: { width: 960, height: 760 },
    reducedMotion: 'reduce',
  });
  await page.route('https://archive.test/**', async (route) => {
    if (new URL(route.request().url()).pathname === '/api/chat-archive') {
      const body = route.request().postDataJSON();
      return route.fulfill({
        json:
          body.op === 'list'
            ? {
                total: 38,
                groups: [{ cli: 'antigravity', count: 38 }],
                projects: [
                  { id: 'palboo', label: 'Palboo', count: 19 },
                  { id: 'projectless', label: null, count: 19 },
                ],
              }
            : {
                total: 38,
                groups: [{ cli: 'antigravity', count: 38 }],
                projects: [
                  { id: 'palboo', label: 'Palboo', count: 19 },
                  { id: 'projectless', label: null, count: 19 },
                ],
                id: 'plan-38',
                cli: body.cli,
                count: 38,
                running: 1,
                scheduled: 2,
                sessions: sessions38,
              },
      });
    }
    await route.fulfill({
      contentType: 'text/html',
      body: '<meta name="viewport" content="width=device-width"><main></main>',
    });
  });
  await page.goto('https://archive.test/#token=fixture');
  await page.addStyleTag({ content: styles });
  await page.addScriptTag({ content: script.text });
  await page.getByRole('combobox', { name: '聊天来源' }).selectOption('cli:antigravity');
  await page.getByRole('button', { name: '预览归档' }).click();
  const dialog = page.getByRole('dialog');
  await dialog.getByRole('heading', { name: '归档 antigravity 的 38 个本地聊天？' }).waitFor();

  for (const theme of ['light', 'dark']) {
    await page.evaluate((mode) => {
      document.documentElement.dataset.settingsTheme = mode;
    }, theme);
    const geometry = await page.evaluate(() => {
      const dlg = document.querySelector('dialog[open]');
      const list = dlg.querySelector('.archive-session-list');
      const first = list.querySelector('.archive-session-row');
      const impact = dlg.querySelector('.archive-confirm-impact');
      const footer = dlg.querySelector('.settings-confirm-footer');
      const dlgRect = dlg.getBoundingClientRect();
      const listRect = list.getBoundingClientRect();
      const firstRect = first.getBoundingClientRect();
      const impactRect = impact.getBoundingClientRect();
      const footerRect = footer.getBoundingClientRect();
      return {
        dialogScrollTop: dlg.scrollTop,
        listScrollTop: list.scrollTop,
        firstClippedTop: firstRect.top < listRect.top - 0.5,
        listScrolls: list.scrollHeight > list.clientHeight + 20,
        visibleRows: listRect.height / firstRect.height,
        impactVisible: impactRect.top >= dlgRect.top && impactRect.bottom <= listRect.top + 1,
        footerVisible: footerRect.bottom <= window.innerHeight + 0.5,
        overflowX: document.documentElement.scrollWidth > window.innerWidth,
        cancelFocused: document.activeElement?.textContent?.trim() === '取消',
        headerCountBadge: Boolean(dlg.querySelector('.archive-sessions-count')),
      };
    });
    assert.equal(geometry.dialogScrollTop, 0);
    assert.equal(geometry.listScrollTop, 0);
    assert.equal(geometry.firstClippedTop, false);
    assert.equal(geometry.listScrolls, true);
    assert.ok(geometry.visibleRows >= 6, `expected >=6 rows visible, got ${geometry.visibleRows}`);
    assert.equal(geometry.impactVisible, true);
    assert.equal(geometry.footerVisible, true);
    assert.equal(geometry.overflowX, false);
    assert.equal(geometry.cancelFocused, true);
    assert.equal(geometry.headerCountBadge, false);
  }

  // Keyboard navigation: Shift+Tab into list, roving arrows, Enter expands details, single Tab back to Cancel.
  await page.keyboard.press('Shift+Tab');
  assert.match(
    await page.evaluate(() => document.activeElement?.textContent ?? ''),
    /非常长的会话标题/,
  );
  await page.keyboard.press('Enter');
  const firstItem = dialog.getByRole('list', { name: '待归档会话' }).getByRole('listitem').first();
  assert.match(
    await firstItem.innerText(),
    /antigravity.*Palboo.*019a2f3c-8d1e-7b2a-9c4f-100000000000/s,
  );
  await page.keyboard.press('End');
  assert.match(
    await page.evaluate(() => document.activeElement?.textContent ?? ''),
    /归档候选会话 38/,
  );
  await page.keyboard.press('Tab');
  assert.equal(await page.evaluate(() => document.activeElement?.textContent?.trim()), '取消');

  // Re-opening always resets to row 1 and safe initial focus on Cancel.
  await page.keyboard.press('Escape');
  await dialog.waitFor({ state: 'hidden' });
  await page.getByRole('button', { name: '预览归档' }).click();
  await dialog.waitFor({ state: 'visible' });
  const reopened = await page.evaluate(() => {
    const dlg = document.querySelector('dialog[open]');
    const list = dlg.querySelector('.archive-session-list');
    return {
      dialogScrollTop: dlg.scrollTop,
      listScrollTop: list.scrollTop,
      cancelFocused: document.activeElement?.textContent?.trim() === '取消',
      expandedCount: dlg.querySelectorAll('[aria-expanded="true"]').length,
    };
  });
  assert.deepEqual(reopened, {
    dialogScrollTop: 0,
    listScrollTop: 0,
    cancelFocused: true,
    expandedCount: 0,
  });

  // Narrow viewport keeps no horizontal overflow and pinned footer.
  await page.setViewportSize({ width: 320, height: 640 });
  const narrow = await page.evaluate(() => {
    const dlg = document.querySelector('dialog[open]');
    const footer = dlg.querySelector('.settings-confirm-footer');
    return {
      overflowX: document.documentElement.scrollWidth > window.innerWidth,
      footerVisible: footer.getBoundingClientRect().bottom <= window.innerHeight + 0.5,
    };
  });
  assert.deepEqual(narrow, { overflowX: false, footerVisible: true });
});

test('archive feature off discards lists, late previews and open confirmations across re-enablement', async (t) => {
  const {
    outputFiles: [script],
  } = await build({
    stdin: {
      resolveDir: process.cwd(),
      loader: 'tsx',
      contents: `
import React from 'react'; import {createRoot} from 'react-dom/client'; import {flushSync} from 'react-dom';
import {ChatArchiveSettings} from './ui/settings/chat-archive-settings';
import {FeatureDetailsContext} from './ui/settings/settings-controls';
import {setLocale} from './ui/shared/i18n.js';
setLocale('en');
const root = createRoot(document.querySelector('main'));
const props = { enabled:false, disabled:false, targetId:'fixture', notify:(text) => window.notices.push(text) };
window.notices = []; window.destinations = [];
window.change = (patch) => flushSync(() => {
  Object.assign(props, patch);
  root.render(<React.StrictMode>
    <FeatureDetailsContext.Provider value={(page) => window.destinations.push(page)}>
      <ChatArchiveSettings {...props}/>
    </FeatureDetailsContext.Provider>
  </React.StrictMode>);
});
window.change({});
`,
    },
    bundle: true,
    write: false,
    format: 'iife',
    jsx: 'automatic',
    define: { 'import.meta.url': '"https://archive.test/settings.js"' },
  });
  const page = await isolatedPage(t);
  const calls = [];
  let gate;
  function hold(op) {
    const started = Promise.withResolvers();
    const resume = Promise.withResolvers();
    gate = { op, started, resume };
    return { started: started.promise, release: resume.resolve };
  }
  const inventory = { total: 1, groups: [{ cli: 'codex', count: 1 }] };
  let previewCount = 0;
  await page.route('https://archive.test/**', async (route) => {
    if (new URL(route.request().url()).pathname !== '/api/chat-archive') {
      return route.fulfill({ contentType: 'text/html', body: '<main></main>' });
    }
    const body = route.request().postDataJSON();
    calls.push(body);
    const result =
      body.op === 'list'
        ? inventory
        : body.op === 'apply'
          ? { archived: 1, failed: 0, skipped: 0 }
          : {
              ...inventory,
              id: 'plan-' + ++previewCount,
              cli: body.cli,
              count: 1,
              running: 0,
              scheduled: 0,
              sessions: [
                {
                  id: 'session',
                  cli: 'codex',
                  title: 'Example local chat',
                  project: null,
                  projectLabel: null,
                  created: null,
                  updated: null,
                  active: false,
                  scheduled: false,
                },
              ],
            };
    if (gate?.op === body.op) {
      const { started, resume } = gate;
      gate = null;
      started.resolve();
      await resume.promise;
    }
    await route.fulfill({ json: result });
  });
  await page.goto('https://archive.test/#token=fixture');
  await page.addScriptTag({ content: script.text });
  const change = (patch) => page.evaluate((patch) => window.change(patch), patch);
  const status = page.getByText('Local chat archive is off.', { exact: true });
  const preview = page.getByRole('button', { name: 'Preview archive' });
  const dialog = page.getByRole('dialog');
  const scope = page.getByRole('combobox', { name: 'Chat source' });
  const ops = () => calls.map(({ op }) => op);

  await status.waitFor();
  const link = page.getByRole('link', { name: 'Feature switches' });
  assert.equal(await link.getAttribute('href'), '#settings-overview/settings-features');
  await link.press('Enter');
  assert.equal(new URL(page.url()).hash, '#settings-overview/settings-features');
  assert.equal(await preview.count(), 0);
  await change({ enabled: true, disabled: true });
  assert.equal(await status.count(), 0);
  assert.ok(await page.getByRole('button', { name: 'Refresh' }).isDisabled());
  assert.deepEqual(calls, []);

  const firstList = hold('list');
  await change({ disabled: false });
  await firstList.started;
  await change({ enabled: false });
  await change({ enabled: true });
  assert.deepEqual(ops(), ['list']);
  firstList.release();
  await scope.selectOption('all');
  assert.deepEqual(ops(), ['list', 'list']);

  const latePreview = hold('preview');
  await preview.click();
  await latePreview.started;
  await change({ enabled: false });
  await status.waitFor();
  await change({ enabled: true });
  latePreview.release();
  await scope.waitFor();
  assert.ok(await preview.isEnabled());
  assert.equal(await dialog.count(), 0);
  assert.deepEqual(ops(), ['list', 'list', 'preview', 'list']);

  await preview.click();
  await dialog.waitFor();
  await dialog.getByRole('button', { name: 'Archive all' }).evaluate((n) => {
    window.oldConfirm = n;
  });
  await change({ enabled: false });
  await status.waitFor();
  assert.equal(await page.locator('dialog').count(), 0);
  await page.evaluate(() => window.oldConfirm.click());
  await change({ enabled: true });
  await scope.waitFor();
  await page.evaluate(() => window.oldConfirm.click());
  assert.equal(await dialog.count(), 0);
  assert.deepEqual(ops(), ['list', 'list', 'preview', 'list', 'preview', 'list']);

  // A merely hidden/disconnected page has no feature-off notice and cannot reuse its plan either.
  await preview.click();
  await dialog.waitFor();
  await change({ disabled: true });
  assert.equal(await status.count(), 0);
  assert.equal(await dialog.count(), 0);
  await change({ disabled: false });
  await scope.waitFor();
  assert.equal(await dialog.count(), 0);

  await preview.click();
  const write = hold('apply');
  await dialog.getByRole('button', { name: 'Archive all' }).click();
  await write.started;
  await change({ enabled: false });
  await change({ enabled: true });
  assert.equal(ops().at(-1), 'apply');
  write.release();
  await scope.waitFor();
  assert.deepEqual(
    calls.filter(({ op }) => op === 'apply'),
    [{ op: 'apply', id: 'plan-4' }],
  );
  assert.deepEqual(ops(), [
    'list',
    'list',
    'preview',
    'list',
    'preview',
    'list',
    'preview',
    'list',
    'preview',
    'apply',
    'list',
  ]);
  assert.deepEqual(await page.evaluate(() => window.notices), []);
});

// Only the host transport, account and published React scope are synthetic. The complete release
// panel discovers them itself, then serves both the archive API and the sidebar observer.
let archivePanel;
async function openArchivePanel(t, fixture, sidebar = '') {
  archivePanel ??= buildPanel();
  const page = await isolatedPage(t);
  await page.route('**/*', (route) =>
    route.request().url() === 'https://archive.test/'
      ? route.fulfill({
          contentType: 'text/html',
          body: '<!doctype html><aside class="app-shell-left-panel">' + sidebar + '</aside>',
        })
      : route.abort(),
  );
  await page.goto('https://archive.test/');
  await page.evaluate((fixture) => {
    const state = (window.archiveFixture = {
      threads: [],
      projects: {},
      assignments: {},
      projectless: [],
      aliases: {},
      archived: { local: [], durable: [] },
      pins: [],
      reads: [],
      pending: [],
      hold: false,
      writes: [],
      ...fixture,
    });
    const scope = {
      node: {},
      scope: {},
      get: (key) => (key === 'identity' ? 'fixture' : undefined),
      set() {},
      query: { fetch: async () => ({ items: [] }) },
    };
    const fiber = { memoizedProps: { value: scope } };
    fiber.stateNode = { current: fiber };
    document.querySelector('aside').__reactFiber$archive = fiber;
    const runtime = () => {};
    runtime.m = {};
    runtime.c = {
      Dgwo: {
        exports: {
          V: (_, host) => ({
            async sendRequest(method, query) {
              if (method !== 'thread/list') throw Error('unexpected host request: ' + method);
              if (query.modelProviders?.includes('codexhost')) return { data: [] };
              if (!query.currentAccountOnly) throw Error('missing account filter');
              if (!query.archived) return { data: state.threads };
              state.reads.push(host);
              const data = structuredClone(state.archived[host]);
              if (state.hold) await new Promise((resolve) => state.pending.push({ host, resolve }));
              return { data };
            },
            archiveConversation(id) {
              state.writes.push(id);
              throw Error('preview is read-only');
            },
          }),
        },
      },
      SPnB: {
        exports: {
          chatGptAuthenticatedAccountId$: 'identity',
          chatGptAuthenticatedUserId$: 'identity',
        },
      },
      tl5a: { exports: { F9: 'status' } },
      qKlE: { exports: { Pu: 'automations' } },
      ay73: { exports: { XF: 'pins' } },
      GaA7: {
        exports: {
          appServices: {
            projectCatalog: { readLocalProjects: async () => state.projects },
            threadProjectAssignments: {
              readMemberships: async () => ({
                assignments: state.assignments,
                projectlessThreadIds: state.projectless,
              }),
            },
            pinnedThreads: { list: async () => ({ threadIds: state.pins }) },
          },
        },
      },
      Wbxh: { exports: { Ts: async () => ({ value: { local: state.aliases } }) } },
    };
    window.archiveRuntime = runtime;
    const src = 'app://-/assets/fixture-archive.js';
    const map = document.createElement('script');
    map.type = 'importmap';
    map.textContent = JSON.stringify({
      imports: {
        [src]: 'data:text/javascript,export const __webpack_require__=window.archiveRuntime',
      },
    });
    document.head.append(map);
    const script = document.createElement('script');
    script.type = 'application/json';
    script.src = src;
    document.head.append(script);
    window.__companionHostRequest = (raw) => {
      const { id, path } = JSON.parse(raw);
      const settings = {
        chatArchiveEnabled: true,
        promptEnhancementEnabled: false,
        terminologyEnabled: false,
      };
      queueMicrotask(() =>
        window.__companionDesktop.complete(id, path === '/stepwise/settings' ? { settings } : {}),
      );
    };
  }, fixture);
  if (sidebar) await page.clock.install();
  await page.evaluate(await archivePanel);
  // Wait for real settings and the synthetic host module to be available, including on old builds.
  await page.evaluate(() => window.__companionFloatingPanel.archiveLocalChats('list'));
  return page;
}

test('packaged archive previews partition same-name sessions by resolved project and preserve automatic protections', async (t) => {
  // Membership is an independent, explicit expectation. Projects and sessions deliberately share labels.
  const records = [
    ['alias', 'p', { projectId: 'native-p', cwd: '/worktree' }],
    ['root', 'p', { cwd: '/projects/p/sub' }],
    ['direct', 'q', { projectId: 'q' }],
    ['unresolved', null, { cwd: '/projects/pp' }],
    ['conflict', null, { projectId: 'q' }],
    ['free', 'projectless', { cwd: '/projects/p' }],
    ['recent', 'p', { projectId: 'p' }],
    ['pin', 'projectless', { isPinned: true }],
  ];
  const page = await openArchivePanel(t, {
    projects: {
      p: { id: 'p', name: 'Same', rootPaths: ['/projects/p'] },
      q: { id: 'q', name: 'Same', rootPaths: ['/projects/q'] },
    },
    aliases: { p: 'native-p' },
    assignments: {
      alias: { projectKind: 'local', projectId: 'p' },
      conflict: { projectKind: 'local', projectId: 'p' },
    },
    projectless: ['free', 'pin'],
    threads: records.map(([id, , data], i) => ({
      id,
      name: 'Same',
      updatedAt: id === 'recent' ? Date.now() : 1700000000000 + i,
      status: { type: 'idle' },
      ...data,
    })),
  });
  for (const reverse of [false, true]) {
    if (reverse) await page.evaluate(() => window.archiveFixture.threads.reverse());
    for (const project of ['projectless', 'p', 'q', null]) {
      for (const keepRecent of [0, 1]) {
        for (const protect of [false, true]) {
          const filters = { project, keepRecent, protect, inactiveDays: 7 };
          const preview = await page.evaluate(
            (filters) =>
              window.__companionFloatingPanel.archiveLocalChats(
                'preview',
                null,
                'codex',
                filters,
                true,
              ),
            filters,
          );
          const expected = records
            .filter(
              ([id, group]) =>
                (!project || (group ?? 'projectless') === project) &&
                id !== 'recent' &&
                !(keepRecent && id === 'direct') &&
                !(protect && id === 'pin'),
            )
            .map(([id, group]) => [id, group ?? 'projectless', group === null])
            .sort();
          const label = JSON.stringify({ filters, reverse });
          assert.deepEqual(
            preview.sessions.map((r) => [r.id, r.project, r.projectUnresolved === true]).sort(),
            expected,
            label,
          );
          assert.equal(preview.count, expected.length, label);
          assert.equal(preview.unresolvedProjects, 2, label);
          assert.deepEqual(
            Object.fromEntries(preview.projects.map((p) => [p.id, p.count])),
            { p: 3, q: 1, projectless: 4 },
            label,
          );
        }
      }
    }
  }
  assert.deepEqual(await page.evaluate(() => window.archiveFixture.writes), []);
});

const archiveKey = (n) => '01234567-abcd-4321-8abc-' + String(n).padStart(12, '0');
function archiveRow(id, key, host, { pinned = false, selected = false, kind = 'local' } = {}) {
  return `<button id="${id}" data-app-action-sidebar-thread-row data-app-action-sidebar-thread-id="${key}"
    data-app-action-sidebar-thread-host-id="${host}" data-app-action-sidebar-thread-kind="${kind}"
    data-app-action-sidebar-thread-pinned="${pinned}" data-app-action-sidebar-thread-selected="${selected}">Same</button>`;
}
const cloudRow = (id) => ({ id, source: { custom: 'codex-cloud-agent' } });
async function sidebarState(page) {
  return page
    .locator('aside button')
    .evaluateAll((rows) =>
      Object.fromEntries(
        rows.map((row) => [
          row.id,
          [row.hasAttribute('data-palboo-sidebar-archived'), row.getClientRects().length > 0],
        ]),
      ),
    );
}

test('packaged sidebar hides only confirmed session rows across mixed hosts, same names and grouping', async (t) => {
  const rows = [];
  const expected = {};
  const add = (id, key, host, flags, hidden) => {
    rows.push(archiveRow(id, key, host, flags));
    expected[id] = [hidden, !hidden];
  };
  for (const host of ['local', 'durable']) {
    for (const [index, membership] of ['neither', 'local', 'cloud', 'both'].entries()) {
      const id = archiveKey(index);
      for (const prefixed of [false, true]) {
        for (const pinned of [false, true]) {
          for (const selected of [false, true]) {
            const key = !prefixed ? id : host === 'local' ? 'local:' + id : 'durable:local:' + id;
            const belongs =
              membership === 'both' || membership === (host === 'local' ? 'local' : 'cloud');
            add(
              [host, membership, prefixed, pinned, selected].join('-'),
              key,
              host,
              { pinned, selected },
              belongs && !pinned && !selected,
            );
          }
        }
      }
    }
  }
  const local = archiveKey(1),
    cloud = archiveKey(2),
    both = archiveKey(3),
    pin = archiveKey(4);
  add('host-pin', pin, 'local', {}, false);
  add('wrong-host-prefix', 'durable:' + local, 'local', {}, false);
  add('wrong-kind', local, 'local', { kind: 'project' }, false);
  add('unknown-host', local, 'external', {}, false);
  add('invalid-id', 'Same', 'local', {}, false);
  const project =
    '<section data-sidebar-archive-motion><div data-sidebar-project-container-id="p"><button id="project" data-app-action-sidebar-project-row>Same</button>' +
    archiveRow('project-chat', local, 'local') +
    '</div></section>';
  const group =
    '<section data-sidebar-archive-motion><button id="heading">Same</button>' +
    archiveRow('group-chat', local, 'local') +
    '</section>';
  const page = await openArchivePanel(
    t,
    {
      archived: {
        local: [{ id: local }, { id: both }, { id: pin }],
        durable: [cloudRow(cloud), cloudRow(both)],
      },
      pins: [pin],
    },
    project + group + rows.join(''),
  );
  await page.clock.runFor(200);
  const state = await sidebarState(page);
  assert.deepEqual(state['project-chat'], [true, false], 'verified local session');
  assert.deepEqual(state.project, [false, true], 'project heading above archived session');
  assert.deepEqual(state.heading, [false, true], 'group heading above archived session');
  assert.deepEqual(state['group-chat'], [true, false]);
  for (const [id, value] of Object.entries(expected)) assert.deepEqual(state[id], value, id);
  assert.deepEqual(await page.evaluate(() => window.archiveFixture.reads.toSorted()), [
    'durable',
    'local',
  ]);
  // A recycled row can acquire a project role or become a group while retaining stale thread data.
  const recycled = page.locator('#project-chat');
  for (const role of ['data-app-action-sidebar-project-row', 'data-sidebar-project-container-id']) {
    for (const present of [true, false]) {
      const visible = await recycled.evaluate(
        (row, { role, present }) => {
          row.toggleAttribute(role, present);
          return row.getClientRects().length > 0;
        },
        { role, present },
      );
      if (present) assert.ok(visible, 'project is visible before reconciliation');
      await page.clock.runFor(100);
      assert.deepEqual(
        (await sidebarState(page))['project-chat'],
        [!present, present],
        role + '=' + present,
      );
    }
  }
  for (const role of [
    'data-app-action-sidebar-project-row',
    'data-app-action-sidebar-thread-row',
  ]) {
    const visible = await recycled.evaluate((row, role) => {
      const child = document.createElement('span');
      child.setAttribute(role, '');
      row.append(child);
      return row.getClientRects().length > 0;
    }, role);
    assert.ok(visible, 'group is visible before reconciliation');
    await page.clock.runFor(100);
    assert.deepEqual(
      (await sidebarState(page))['project-chat'],
      [false, true],
      'container of ' + role,
    );
    await recycled.locator('span').evaluate((child) => child.remove());
    await page.clock.runFor(100);
    assert.deepEqual((await sidebarState(page))['project-chat'], [true, false], 'leaf row again');
  }
  // The host reuses one DOM node first for a live chat, then for its original archived chat.
  for (const [key, hidden] of [
    [archiveKey(0), false],
    [local, true],
  ]) {
    await page
      .locator('#project-chat')
      .evaluate((row, id) => (row.dataset.appActionSidebarThreadId = id), key);
    await page.clock.runFor(100);
    assert.deepEqual((await sidebarState(page))['project-chat'], [hidden, !hidden]);
  }
  assert.deepEqual(await page.evaluate(() => window.archiveFixture.reads.toSorted()), [
    'durable',
    'local',
  ]);
});
test('packaged archive refresh retains each host snapshot and ignores obsolete replies after restore or account change', async (t) => {
  const id = archiveKey(3);
  const hosts = ['local', 'durable'];
  const page = await openArchivePanel(
    t,
    {},
    archiveRow('local', id, 'local') + archiveRow('durable', 'durable:local:' + id, 'durable'),
  );
  const step = async () => {
    await page.clock.runFor(150);
  };
  async function expectHidden(local, durable, phase) {
    const state = await sidebarState(page);
    assert.deepEqual(state, { local: [local, !local], durable: [durable, !durable] }, phase);
  }
  async function seed() {
    await page.evaluate((id) => {
      const f = window.archiveFixture;
      f.hold = false;
      f.archived = { local: [{ id }], durable: [{ id, source: { custom: 'codex-cloud-agent' } }] };
      document.dispatchEvent(new Event('visibilitychange'));
    }, id);
    await step();
    await expectHidden(true, true, 'both sources have verified the same id');
  }
  async function hold() {
    await page.evaluate(() => {
      window.archiveFixture.hold = true;
      document.dispatchEvent(new Event('visibilitychange'));
    });
    await step();
    assert.deepEqual(
      await page.evaluate(() => window.archiveFixture.pending.map((p) => p.host).sort()),
      ['durable', 'local'],
    );
    await expectHidden(true, true, 'verified rows remain hidden while both reads are pending');
  }
  async function release(host, newest = false) {
    await page.evaluate(
      ({ host, newest }) => {
        const pending = window.archiveFixture.pending;
        const index = newest
          ? pending.findLastIndex((p) => p.host === host)
          : pending.findIndex((p) => p.host === host);
        if (index < 0) throw Error('expected pending ' + host + ' read');
        pending.splice(index, 1)[0].resolve();
      },
      { host, newest },
    );
    await step();
  }
  for (const host of hosts) {
    for (const freshFirst of [false, true]) {
      await seed();
      await hold();
      await page.evaluate(
        ({ host, id }) => {
          window.archiveFixture.archived[host] = [];
          window.postMessage(
            {
              type: 'mcp-notification',
              hostId: host,
              notification: {
                method: 'thread/unarchived',
                params: { threadId: host === 'local' ? 'local:' + id : 'durable:local:' + id },
              },
            },
            '*',
          );
        },
        { host, id },
      );
      await step();
      const check = (phase) =>
        expectHidden(host !== 'local', host !== 'durable', phase + ' ' + host + ' ' + freshFirst);
      await check('unarchive immediately reveals only the notified source');
      await release(host, freshFirst);
      await check('first reply');
      await release(host);
      await release(host === 'local' ? 'durable' : 'local');
      await check('settled');
    }
  }
  await seed();
  await hold();
  await page.evaluate(() => {
    window.archiveFixture.archived.local = [];
    window.postMessage(
      { type: 'mcp-notification', hostId: 'local', method: 'account/updated' },
      '*',
    );
  });
  await step();
  await expectHidden(false, false, 'account change clears both snapshots before the replies');
  for (const host of hosts) await release(host);
  await expectHidden(false, false, 'previous account replies cannot mark a row');
  for (const host of hosts) await release(host);
  await expectHidden(false, true, 'new account snapshots applied');
  await page.evaluate(() =>
    window.__companionFloatingPanel.syncSettings({ chatArchiveEnabled: false }),
  );
  await expectHidden(false, false, 'feature disabled');
  assert.equal(await page.locator('[data-palboo-sidebar-archived]').count(), 0);
  assert.deepEqual(await page.evaluate(() => window.archiveFixture.writes), []);
});

for (const source of ['chatgpt', 'chatgpt-work']) {
  test(`${source} pages through summaries and archives only the confirmed account and source`, async () => {
    const chosenOrigin = source === 'chatgpt-work' ? 'tpp' : null;
    const otherOrigin = chosenOrigin ? null : 'tpp';
    const { chatGptArchiveHost } = await import('../ui/codex/chatgpt-archive.js');
    let accountId = 'a';
    const activeRows = [
      { id: 'chosen', gizmo_id: 'g-p-p' },
      { id: 'pin', pinned_time: '2026-10-07T12:00:00Z' },
      { id: 'same-title', title: 'chosen', conversation_origin: otherOrigin },
      { id: 'temp', is_temporary_chat: true },
      { id: 'other', gizmo_id: 'g-custom' },
    ].map((row) => ({
      title: row.id,
      conversation_origin: chosenOrigin,
      is_archived: false,
      is_temporary_chat: false,
      create_time: '2026-10-05T09:00:00Z',
      update_time: '2026-10-07T09:00:00Z',
      ...row,
    }));
    const calls = [];
    let failArchive = false;
    function makeHost() {
      const identity = [accountId, 'user'];
      const request = {
        async safeGet(path, { parameters: { query }, expectedIdentity }) {
          assert.equal(expectedIdentity.accountId, identity[0]);
          if (path === '/gizmos/snorlax/sidebar') {
            return {
              cursor: null,
              items: [{ gizmo: { gizmo: { id: 'g-p-p', display: { name: 'Example' } } } }],
            };
          }
          assert.equal(path, '/conversations');
          assert.equal(query.hide_snorlax, false);
          assert.equal(query.conversation_origin, chosenOrigin ?? undefined);
          assert.equal(query.exclude_conversation_origin, chosenOrigin ? undefined : 'tpp');
          assert.equal(query.expand, false);
          const rows = activeRows.filter((row) => row.is_archived === query.is_archived);
          return {
            items: rows.slice(query.offset, query.offset + 2),
            limit: 2,
            offset: query.offset,
            total: rows.length,
          };
        },
        async safePost(path, { requestBody }) {
          assert.equal(path, '/conversations/batch');
          assert.equal(requestBody.include_full_history, false);
          return activeRows.filter((row) => requestBody.conversation_ids.includes(row.id));
        },
      };
      const scope = {};
      const archive = ({ scope: actual, conversationId }) => {
        assert.equal(actual, scope);
        calls.push(conversationId);
        if (failArchive) return { promise: Promise.reject(Error('denied')) };
        activeRows.find((row) => row.id === conversationId).is_archived = true;
        return { promise: Promise.resolve('archived') };
      };
      return chatGptArchiveHost(
        { c: { Kwur: { exports: { Request: request } }, QmkR: { exports: { tx: archive } } } },
        scope,
        {
          identity,
          sameAccount: () => identity[0] === accountId,
        },
        source,
      );
    }
    const run = createLocalChatArchive({
      isCurrent: () => true,
      resolve: async (requested) => {
        assert.equal(requested, source);
        return makeHost();
      },
    });
    const inventory = await run('list', null, null, {}, false, source);
    assert.equal(inventory.total, 3);
    assert.deepEqual(inventory.groups, [{ cli: source, count: 3 }]);
    const preview = () =>
      run('preview', null, null, { project: 'g-p-p', keepPinned: true }, true, source);
    const plan = await preview();
    assert.equal(plan.source, source);
    assert.deepEqual([plan.running, plan.scheduled], [null, null]);
    assert.deepEqual(
      plan.sessions.map(({ id, cli, projectLabel }) => [id, cli, projectLabel]),
      [['chosen', source, 'Example']],
    );
    activeRows[0].is_starred = true;
    await assert.rejects(run('apply', plan.id), /重新预览/);
    activeRows[0].is_starred = false;
    const oldAccount = await preview();
    accountId = 'b';
    await assert.rejects(run('apply', oldAccount.id), /重新预览/);
    assert.deepEqual(calls, []);
    await assert.rejects(
      run('preview', null, null, { protect: true }, true, source),
      /Codex 任务保护/,
    );
    const beforeConversion = await preview();
    activeRows[0].conversation_origin = otherOrigin;
    await assert.rejects(run('apply', beforeConversion.id), /重新预览/);
    assert.deepEqual(calls, []);
    activeRows[0].conversation_origin = chosenOrigin;
    failArchive = true;
    assert.equal((await run('apply', (await preview()).id)).failed, 1);
    failArchive = false;
    const applied = await run('apply', (await preview()).id);
    assert.deepEqual([applied.source, applied.archived, applied.verified], [source, 1, true]);
    assert.deepEqual(
      activeRows.filter((row) => row.is_archived).map((row) => row.id),
      ['chosen'],
    );
    activeRows[0].conversation_origin = otherOrigin;
    assert.equal((await makeHost().archivedFor(['chosen'])).size, 0);
  });
}
