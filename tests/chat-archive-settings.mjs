/* [INPUT]: Isolated desktop and authenticated production settings pages.
 * [OUTPUT]: Source inventories, failed aggregate recovery and guarded preview through HTTP/CDP.
 * [POS]: Part of the settings and full desktop e2e runs. [PROTOCOL]: See tests/AGENTS.md. */
import assert from 'node:assert/strict';
import { installArchiveHost } from './chat-archive-fixture.mjs';
import { openSettingsPage } from './settings-navigation.mjs';

const sources = [
  ['local', 2],
  ['cloud', 1],
  ['chatgpt', 2],
  ['chatgpt-work', 1],
];
const timestamp = Date.UTC(2026, 0, 1);
const localThread = (id, name, type) => ({
  id,
  name,
  createdAt: timestamp,
  updatedAt: timestamp,
  status: { type },
});
const chatSummary = (id, title, extras) => ({
  id,
  title,
  create_time: new Date(timestamp).toISOString(),
  update_time: new Date(timestamp).toISOString(),
  is_archived: false,
  is_temporary_chat: false,
  ...extras,
});

function archiveRequest(request) {
  if (request.method() === 'POST' && new URL(request.url()).pathname === '/api/chat-archive')
    return request.postDataJSON();
}

export async function checkChatArchiveSettings(desktop, page) {
  const writes = [];
  const observe = (request) => {
    if (archiveRequest(request)?.op === 'apply') writes.push('apply');
  };
  await desktop.evaluate(installArchiveHost, {
    modern: true,
    threads: [
      localThread('local-eligible', 'Local candidate', 'idle'),
      localThread('local-running', 'Running Codex chat', 'active'),
    ],
    cloudThreads: [
      {
        ...localThread('cloud-eligible', 'Cloud candidate', 'idle'),
        source: { custom: 'codex-cloud-agent' },
      },
    ],
    chatGptThreads: [
      chatSummary('chat-eligible', 'ChatGPT candidate', {}),
      chatSummary('chat-pinned', 'Pinned ChatGPT chat', { is_starred: true }),
      chatSummary('work-eligible', 'Work candidate', { conversation_origin: 'tpp' }),
    ],
  });
  page.on('request', observe);
  try {
    await page.locator('.settings-nav').waitFor();
    const scope = page.locator('#chat-archive-host');
    const preview = page.getByRole('button', { name: '预览归档', exact: true });
    const refresh = page
      .locator('#chat-archive')
      .getByRole('button', { name: '刷新', exact: true });
    async function after(action, op, source, status = 200) {
      const [response] = await Promise.all([
        page.waitForResponse((res) => {
          const body = archiveRequest(res.request());
          return body?.op === op && (body.source ?? 'local') === source;
        }),
        action(),
      ]);
      const result = await response.json();
      assert.equal(response.status(), status, `${source} ${op}: ${JSON.stringify(result)}`);
      return result;
    }

    for (const [source, total] of sources) {
      const result = await after(
        () =>
          source === 'local' ? openSettingsPage(page, 'chat-archive') : scope.selectOption(source),
        'list',
        source,
      );
      assert.equal(result.total, total);
    }

    await desktop.evaluate(() => {
      window.archiveFixture.workUnavailable = true;
    });
    await after(() => scope.selectOption('all'), 'list', 'all', 400);
    const failure = page.getByText('未能读取聊天列表', { exact: true });
    await failure.waitFor();
    assert.equal(await preview.isEnabled(), false);
    assert.equal(await page.locator('#chat-archive-filters').count(), 0);

    await desktop.evaluate(() => {
      window.archiveFixture.workUnavailable = false;
    });
    const inventory = await after(() => refresh.click(), 'list', 'all');
    assert.equal(inventory.total, 6);
    assert.deepEqual(
      inventory.scopes.map(({ source, total }) => [source, total]),
      sources,
    );
    await failure.waitFor({ state: 'hidden' });

    await page.locator('#chat-archive-protect').selectOption('all');
    const plan = await after(() => preview.click(), 'preview', 'all');
    assert.deepEqual(
      plan.scopes.map(({ source, count }) => [source, count]),
      [
        ['local', 1],
        ['cloud', 1],
        ['chatgpt', 1],
        ['chatgpt-work', 1],
      ],
    );
    assert.equal(plan.count, 4);
    assert.equal(plan.filters.protect, true);
    const dialog = page.getByRole('dialog').filter({ has: page.locator('.archive-session-list') });
    await dialog.waitFor();
    assert.deepEqual((await dialog.locator('.archive-session-title').allTextContents()).sort(), [
      'ChatGPT candidate',
      'Cloud candidate',
      'Local candidate',
      'Work candidate',
    ]);
    await dialog.getByRole('button', { name: '取消', exact: true }).click();
    await dialog.waitFor({ state: 'hidden' });
    assert.deepEqual(writes, []);
    assert.deepEqual(await desktop.evaluate(() => window.archiveFixture.writes), []);
  } finally {
    page.off('request', observe);
    await desktop.evaluate(() => {
      document.querySelectorAll('[data-archive-host-fixture]').forEach((node) => node.remove());
      delete window.archiveRuntime;
      delete window.archiveFixture;
    });
  }
}
