/* [INPUT]: Actual archive controller and settings component with synthetic host and API.
 * [OUTPUT]: Paged preview, confirmation validation, partial results and narrow settings flow.
 * [POS]: No connection to the user's local ChatGPT history.
 * [PROTOCOL]: Keep tests/AGENTS.md in sync. */
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import test from 'node:test';
import { build } from 'esbuild';
import { chromium } from 'playwright';
import { createLocalChatArchive } from '../ui/codex/chat-archive.js';
import {
  normalizeArchiveFilters,
  resolveArchiveProject,
  selectArchiveChats,
} from '../ui/codex/chat-archive-filters.js';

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
    async list(cursor, externalOnly) {
      if (externalOnly) return { data: [] };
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

test('includes CodexHost chats and verifies the selected CLI again before archiving', async () => {
  const external = (id, extra) => ({
    id,
    modelProvider: 'codexhost',
    cliVersion: 'codexhost',
    ...extra,
  });
  const agents = new Map([
    ['agy-1', 'antigravity'],
    ['agy-2', 'antigravity'],
    ['grok-1', 'grok'],
  ]);
  const archived = [];
  const native = [{ id: 'codex-1' }, external('agy-1')];
  const host = {
    identity: ['account', 'user'],
    sameAccount: () => true,
    async list(cursor, externalOnly) {
      if (!externalOnly) return { data: native };
      return cursor
        ? { data: [external('agy-2'), external('child', { parentThreadId: 'agy-1' })] }
        : {
            data: [
              external('agy-1'),
              external('grok-1'),
              { id: 'other-account', modelProvider: 'codexhost' },
            ],
            nextCursor: 'next',
          };
    },
    async ownership(ids) {
      return {
        threads: ids.map((threadId) => ({
          threadId,
          owner: 'external',
          harnessId: agents.get(threadId),
        })),
      };
    },
    scheduled: async () => new Set(['grok-1']),
    active: ({ id }) => id === 'grok-1',
    async archive(id) {
      archived.push(id);
    },
  };
  const run = createLocalChatArchive({ isCurrent: () => true, resolve: async () => host });
  assert.deepEqual(await run('list'), {
    total: 4,
    groups: [
      { cli: 'codex', count: 1 },
      { cli: 'antigravity', count: 2 },
      { cli: 'grok', count: 1 },
    ],
  });
  const stale = await run('preview', null, 'antigravity');
  assert.equal(stale.count, 2);
  assert.equal(stale.running, 0);
  assert.equal(stale.scheduled, 0);
  agents.set('agy-2', 'grok');
  await assert.rejects(() => run('apply', stale.id), /聊天或连接已变化/);
  assert.deepEqual(archived, []);
  agents.set('agy-2', 'antigravity');
  const fresh = await run('preview', null, 'antigravity');
  native.push({ id: 'codex-2' });
  assert.equal((await run('list')).total, 5);
  const result = await run('apply', fresh.id, 'grok');
  assert.deepEqual(result, { archived: 2, failed: 0, skipped: 0 });
  assert.deepEqual(archived, ['agy-1', 'agy-2']);

  agents.delete('grok-1');
  await assert.rejects(() => run('list'), /无法确认 CodexHost 聊天的 CLI 归属/);
});

test('a disconnected host only archives its in-flight batch', async () => {
  let connected = true;
  const archived = [];
  const host = {
    identity: [],
    sameAccount: () => true,
    list: async (_cursor, externalOnly) => ({
      data: externalOnly ? [] : Array.from({ length: 9 }, (_, n) => ({ id: String(n) })),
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
  assert.deepEqual(await run('apply', plan.id), { archived: 8, failed: 0, skipped: 1 });
  assert.equal(archived.length, 8);
});

test('project aliases and inclusive local dates select the correct chats', () => {
  const metadata = {
    projects: new Map([
      ['p', { roots: ['/projects/p'] }],
      ['q', { roots: ['/projects/q'] }],
    ]),
    aliases: new Map([['native-p', 'p']]),
    assignments: { attached: { projectKind: 'local', projectId: 'p' } },
    projectless: new Set(['free']),
  };
  assert.equal(
    resolveArchiveProject(
      { id: 'attached', projectId: 'native-p', cwd: '/worktrees/one' },
      metadata,
    ),
    'p',
  );
  assert.equal(resolveArchiveProject({ id: 'attached', projectId: 'q' }, metadata), null);
  assert.equal(resolveArchiveProject({ id: 'free', cwd: '/projects/p' }, metadata), 'projectless');
  assert.equal(resolveArchiveProject({ id: 'rooted', cwd: '/projects/p/sub' }, metadata), 'p');
  assert.equal(resolveArchiveProject({ id: 'unknown', cwd: '/projects/pp' }, metadata), null);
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
    list: async (_, external, archived) => ({
      data: external ? [] : threads.filter(({ id }) => Boolean(archived) === done.has(id)),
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
    list: async (_, external, archived) => ({
      data: external ? [] : threads.filter((t) => Boolean(archived) === done.has(t.id)),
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
    async list(_, external, archived = false) {
      assert.equal(external, false);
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
  const browser = await chromium.launch();
  t.after(() => browser.close());
  const page = await browser.newPage({
    viewport: { width: 320, height: 640 },
    reducedMotion: 'reduce',
  });
  const requests = [];
  let echoRules = true;
  let includeSessions = true;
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
      if (body.op === 'apply') {
        inventory = {
          total: 6,
          groups: [{ cli: 'codex', count: 6 }],
          projects: [{ id: 'palboo', label: 'Palboo', count: 5 }],
        };
      }
      return route.fulfill({
        json:
          body.op === 'list'
            ? { ...inventory, ...(body.source && { source: body.source }) }
            : body.op === 'preview'
              ? {
                  ...inventory,
                  ...(body.source && { source: body.source }),
                  id: 'fixture-plan',
                  cli: body.cli,
                  ...(echoRules && body.filters ? { filters: body.filters } : {}),
                  count: 4,
                  running: 1,
                  scheduled: 2,
                  sessions: includeSessions
                    ? Array.from({ length: 4 }, (_, index) => ({
                        id: `fixture-session-${index + 1}`,
                        cli: body.cli ?? 'codex',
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
              : { archived: 3, failed: 1, skipped: 0 },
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
  await dialog
    .getByRole('heading', { name: 'Archive 4 local chats from Antigravity CLI?' })
    .waitFor();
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
    /Example chat 1.*Antigravity CLI.*Palboo.*Linked scheduled task.*fixture-session-1/s,
  );
  await page.keyboard.press('Escape');
  await dialog.waitFor({ state: 'hidden' });
  const previewRequest = { op: 'preview', cli: 'antigravity', includeSessions: true };
  assert.deepEqual(requests, [{ op: 'list' }, previewRequest]);
  await archive.click();
  await dialog.getByRole('button', { name: 'Confirm archive', exact: true }).click();
  await page.getByText('Archived 3 chats. 1 failed and 0 were skipped.').waitFor();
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
  await page.getByRole('combobox', { name: 'Time filter' }).selectOption('range');
  assert.equal(await archive.isEnabled(), false);
  await page.getByRole('combobox', { name: 'Date field' }).selectOption('created');
  await page.getByLabel('Start date').fill('2026-11-01');
  await page.getByRole('combobox', { name: 'Archive protection' }).selectOption('pinned');
  echoRules = false;
  await archive.click();
  await page
    .getByText('The current Palboo connection did not confirm the selected rules. Preview again.')
    .waitFor();
  assert.equal(await dialog.isVisible(), false);
  echoRules = true;
  includeSessions = false;
  await archive.click();
  await page
    .getByText(
      'The current Palboo connection did not return the complete session list. Preview again.',
    )
    .waitFor();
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
  const browser = await chromium.launch();
  t.after(() => browser.close());
  const page = await browser.newPage({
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
  await dialog.getByRole('heading', { name: '归档 Antigravity CLI 的 38 个本地聊天？' }).waitFor();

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
    /Antigravity CLI.*Palboo.*019a2f3c-8d1e-7b2a-9c4f-100000000000/s,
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
  const browser = await chromium.launch();
  t.after(() => browser.close());
  const page = await browser.newPage();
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
  assert.equal(await link.getAttribute('href'), '#settings-features');
  await link.press('Enter');
  assert.deepEqual(await page.evaluate(() => window.destinations), ['features']);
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

test('sidebar hides verified archives without hiding projects or flashing during refresh', async (t) => {
  const id = '01234567-abcd-4321-8abc-eeeeee000000';
  const pin = '01234567-abcd-4321-8abc-eeeeee000001';
  const cloud = '01234567-abcd-4321-8abc-eeeeee000002';
  const live = '01234567-abcd-4321-8abc-eeeeee000003';
  const {
    outputFiles: [script],
  } = await build({
    stdin: {
      resolveDir: process.cwd(),
      contents: `
        import { createArchivedSidebar } from './ui/codex/archived-sidebar.js';
        const current = {
          local: new Set([${JSON.stringify(id)}, ${JSON.stringify(pin)}]),
          cloud: new Set([${JSON.stringify(cloud)}])
        };
        window.archiveReads = 0;
        window.holdArchiveReads = false;
        const pending = [];
        window.releaseArchiveReads = () => {
          window.holdArchiveReads = false;
          pending.splice(0).forEach(resolve => resolve());
        };
        window.filter = createArchivedSidebar({
          isCurrent: () => true,
          read: async source => {
            window.archiveReads++;
            if (window.holdArchiveReads) await new Promise(resolve => pending.push(resolve));
            return new Set(current[source]);
          },
        });
        window.restore = (id) => {
          current.local.delete(id);
          window.postMessage({type:'mcp-notification',hostId:'local',
            notification:{method:'thread/unarchived',params:{threadId:id}}}, '*');
        };
        window.filter.setEnabled(true);`,
    },
    bundle: true,
    format: 'iife',
    write: false,
  });
  const browser = await chromium.launch();
  t.after(() => browser.close());
  const page = await browser.newPage();
  const row = (name, key, host = 'local', attrs = '') => `
    <section data-sidebar-archive-motion>
      <button id="${name}" data-app-action-sidebar-thread-row
        data-app-action-sidebar-thread-kind="local" data-app-action-sidebar-thread-host-id="${host}"
        data-app-action-sidebar-thread-id="${key}" ${attrs}>${name}</button>
    </section>`;
  await page.setContent(
    `<aside class="app-shell-left-panel">${[
      `<section data-sidebar-archive-motion>
        <div data-sidebar-project-container-id="project">
          <button id="project" data-app-action-sidebar-project-row>Project</button>
          ${row('old', `local:${id}`)}
        </div>
      </section>`,
      `<section data-sidebar-archive-motion>
        <button id="other-heading">Group</button>
        ${row('other-archived', `local:${id}`)}
      </section>`,
      row('pinned', `local:${pin}`, 'local', 'data-app-action-sidebar-thread-pinned="true"'),
      row('selected', `local:${id}`, 'local', 'data-app-action-sidebar-thread-selected="true"'),
      row('unarchived', `local:${live}`),
      row('cloud', `durable:local:${cloud}`, 'durable'),
      row('same-id-other-host', `durable:local:${id}`, 'durable'),
    ].join('')}</aside>`,
  );
  assert.ok(await page.locator('#old').isVisible());
  await page.addScriptTag({ content: script.text });
  await page.locator('#old').waitFor({ state: 'hidden' });
  await page.locator('#cloud').waitFor({ state: 'hidden' });
  assert.ok(await page.locator('#other-archived').isHidden());
  for (const name of [
    'project',
    'other-heading',
    'pinned',
    'selected',
    'unarchived',
    'same-id-other-host',
  ])
    assert.ok(await page.locator(`#${name}`).isVisible(), name);
  assert.equal(await page.evaluate(() => window.archiveReads), 2);
  // A virtualized row can retain its DOM node while changing conversation identity.
  await page.locator('#old').evaluate((row, id) => {
    row.dataset.appActionSidebarThreadId = `local:${id}`;
  }, live);
  await page.locator('#old').waitFor({ state: 'visible' });
  await page.locator('#old').evaluate((row, id) => {
    row.dataset.appActionSidebarThreadId = `local:${id}`;
  }, id);
  await page.locator('#old').waitFor({ state: 'hidden' });
  assert.equal(await page.evaluate(() => window.archiveReads), 2);
  await page.evaluate(() => {
    window.holdArchiveReads = true;
    document.dispatchEvent(new Event('visibilitychange'));
  });
  await page.waitForFunction(() => window.archiveReads === 4);
  assert.ok(await page.locator('#project').isVisible());
  assert.ok(await page.locator('#old').isHidden());
  assert.ok(await page.locator('#cloud').isHidden());
  await page.evaluate((id) => window.restore(id), id);
  await page.locator('#old').waitFor({ state: 'visible' });
  assert.ok(await page.locator('#cloud').isHidden());
  await page.evaluate(() =>
    window.postMessage(
      { type: 'mcp-notification', hostId: 'local', method: 'account/updated' },
      '*',
    ),
  );
  await page.locator('#cloud').waitFor({ state: 'visible' });
  await page.evaluate(() => window.releaseArchiveReads());
  await page.locator('#cloud').waitFor({ state: 'hidden' });
  await page.evaluate(() => window.filter.setEnabled(false));
  await page.locator('#cloud').waitFor({ state: 'visible' });
  assert.equal(await page.locator('[data-palboo-sidebar-archived]').count(), 0);
});
