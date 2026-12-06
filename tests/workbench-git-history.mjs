/* [INPUT]: Embedded workbench, local chat bindings and controlled Git bridge responses.
 * [OUTPUT]: Verifies the host toolbar, per-page refresh, navigation and cross-chat isolation.
 * [POS]: Browser acceptance for Git tracking. [PROTOCOL]: See tests/AGENTS.md. */
import assert from 'node:assert/strict';

const head = 'b'.repeat(40);
const other = 'c'.repeat(40);
const fileResult = (path) => ({ status: 'ready', files: [{ path, added: 2, deleted: 1 }] });
const comparison = (subject) => ({
  status: 'ready',
  baseOnly: [],
  otherOnly: [{ id: other, subject }],
  baseMore: false,
  otherMore: false,
});

async function request(page, op, index) {
  const handle = await page.waitForFunction(
    ([op, index]) => window.workbenchFixture.git.requests.filter((r) => r.payload.op === op)[index],
    [op, index],
  );
  return handle.jsonValue();
}

const complete = (page, id, value) =>
  page.evaluate(([id, value]) => window.__companionDesktop.complete(id, value), [id, value]);

export async function checkMenuWithoutGit(scope) {
  const trigger = scope.getByRole('button', { name: '工作台菜单', exact: true });
  await trigger.click();
  const menu = scope.getByRole('menu', { name: '工作台菜单', exact: true });
  const save = menu.getByRole('menuitem', { name: '保存布局…', exact: true });
  await save.waitFor();
  assert.equal(await menu.getByRole('menuitem', { name: /\bGit\b/i }).count(), 0);
  assert.equal(await menu.locator('[data-menu-git], [data-git-menu-divider]').count(), 0);
  await save.press('Escape');
  await menu.waitFor({ state: 'hidden' });
  assert.ok(await trigger.evaluate((node) => node.getRootNode().activeElement === node));
}

export async function gitHistoryInWorkbench(page, mode) {
  await mode(page, true);
  await page.evaluate(
    ([head, other]) => {
      const binding = { routeKind: 'local-thread', conversationId: 'first', hostId: 'local' };
      const scope = { value: binding, node: {}, scope: {}, get() {}, set() {} };
      const fiber = { memoizedProps: { value: scope }, stateNode: {} };
      fiber.stateNode.current = fiber;
      document.querySelector('.thread-scroll-container').__reactFiber$fixture = fiber;
      const original = window.__companionHostRequest;
      const requests = [];
      window.workbenchFixture.git = { binding, requests };
      window.__companionHostRequest = (raw) => {
        const { id, path, payload } = JSON.parse(raw);
        if (path !== '/git/history') return original(raw);
        requests.push({ id, payload });
        if (payload.threadId === 'first' || payload.op) return;
        const status = window.workbenchFixture.git.nextListStatus;
        if (status) {
          delete window.workbenchFixture.git.nextListStatus;
          queueMicrotask(() => window.__companionDesktop.complete(id, { status }));
          return;
        }
        const root = '/fixture/current';
        const snapshot = {
          status: 'ready',
          root,
          branch: 'topic',
          head,
          hasMore: false,
          worktrees: [
            { path: root, branch: 'topic', head, current: true, ahead: 0, behind: 0 },
            {
              path: '/fixture/peer',
              branch: 'peer',
              head: other,
              current: false,
              ahead: 1,
              behind: 0,
            },
          ],
          branches: [{ name: 'topic', head }],
          commits: [
            {
              id: head,
              parents: [],
              author: 'Fixture',
              subject: 'commit in ' + payload.threadId,
              timestamp: 1700000000,
            },
          ],
        };
        queueMicrotask(() => window.__companionDesktop.complete(id, snapshot));
      };
    },
    [head, other],
  );

  // Exercise the original picker in the legacy fixture without adding a public entry.
  const entry = page.locator('[data-palboo-dock] [data-feature-picker]');
  const beforeOpen = await page.evaluate(() => window.workbenchFixture.requests.length);
  await entry.selectOption('git-history');
  const panel = page.locator('.csw-git-history-panel');
  const title = panel.locator('header h2');
  const refresh = panel.getByRole('button', { name: '刷新', exact: true });
  const back = panel.locator('[data-history-back]');
  const row = panel.getByText('commit in second', { exact: true });
  const first = await request(page, undefined, 0);
  assert.ok(await refresh.isDisabled());
  assert.equal(await refresh.evaluate((node) => getComputedStyle(node).opacity), '0.5');
  await page.evaluate(() => {
    window.workbenchFixture.git.binding.conversationId = 'second';
  });
  await row.waitFor();
  await complete(page, first.id, { status: 'notRepository' });
  assert.equal(await title.innerText(), 'Git');
  assert.equal(await refresh.count(), 1);
  const insets = () =>
    panel.locator('.csw-git-history-content').evaluate((node) => {
      const bounds = node.getBoundingClientRect();
      const inner = node.firstElementChild.getBoundingClientRect();
      return [Math.round(inner.left - bounds.left), Math.round(bounds.right - inner.right)];
    });
  assert.deepEqual(await insets(), [12, 12]);
  await refresh.click();
  assert.deepEqual((await request(page, undefined, 2)).payload, {
    hostId: 'local',
    threadId: 'second',
    limit: 50,
  });

  await row.click();
  const files = await request(page, 'files', 0);
  assert.deepEqual(files.payload, {
    hostId: 'local',
    threadId: 'second',
    op: 'files',
    commit: head,
  });
  assert.equal(await title.innerText(), '提交详情');
  assert.deepEqual(await insets(), [12, 12]);
  assert.equal(await panel.locator('button:visible').count(), 2);
  assert.ok(await refresh.isDisabled());
  await complete(page, files.id, { error: 'fixture read failed' });
  await panel.locator('.palboo-feedback').getByText('无法读取文件变更，请刷新。').waitFor();
  await refresh.evaluate((button) => {
    button.click();
    button.click();
  });
  const retry = await request(page, 'files', 1);
  assert.ok(await refresh.isDisabled());
  assert.equal(await refresh.getAttribute('aria-busy'), 'true');
  await complete(page, retry.id, fileResult('retried.js'));
  await panel.getByText('retried.js', { exact: true }).waitFor();
  assert.ok(await refresh.isEnabled());
  assert.equal(await refresh.getAttribute('aria-busy'), 'false');
  assert.notEqual(await refresh.evaluate((node) => getComputedStyle(node).opacity), '0.5');
  assert.deepEqual(
    await page.evaluate(() =>
      window.workbenchFixture.git.requests.map((r) => r.payload.op || 'list'),
    ),
    ['list', 'list', 'list', 'files', 'list', 'files'],
  );
  const nextListStatus = (status) =>
    page.evaluate((status) => {
      window.workbenchFixture.git.nextListStatus = status;
    }, status);
  const failure = panel.locator('.palboo-feedback').getByText('刷新失败，请重试', { exact: true });
  await nextListStatus('unavailable');
  await page.clock.setFixedTime(new Date((await page.evaluate(() => Date.now())) + 16000));
  await page.waitForFunction(() => window.workbenchFixture.git.nextListStatus !== 'unavailable');
  await page.waitForFunction(() => window.__companionDesktop.pending() === 0);
  assert.ok(await failure.isHidden());
  assert.equal(await title.innerText(), '提交详情');
  assert.ok(await panel.getByText('retried.js', { exact: true }).isVisible());
  await nextListStatus('unavailable');
  await refresh.click();
  const duringFailure = await request(page, 'files', 2);
  await complete(page, duringFailure.id, fileResult('still-in-detail.js'));
  await panel.getByText('still-in-detail.js', { exact: true }).waitFor();
  assert.ok(await failure.isVisible());
  await refresh.click();
  const recovered = await request(page, 'files', 3);
  await complete(page, recovered.id, fileResult('recovered.js'));
  await panel.getByText('recovered.js', { exact: true }).waitFor();
  assert.ok(await failure.isHidden());
  assert.equal(await title.innerText(), '提交详情');
  await back.click();
  assert.equal(await title.innerText(), 'Git');
  const directory = panel.getByRole('button', { name: /工作树目录/ });
  await directory.click();
  const peer = panel.getByRole('button', { name: /比较工作树.*peer/ });
  await peer.click();
  const compare = await request(page, 'compare', 0);
  assert.deepEqual(compare.payload, {
    hostId: 'local',
    threadId: 'second',
    op: 'compare',
    base: head,
    other,
  });
  assert.equal(await title.innerText(), '工作树对比');
  assert.equal(await panel.locator('button:visible').count(), 2);
  assert.ok(await refresh.isDisabled());
  await complete(page, compare.id, comparison('peer-only commit'));
  await panel.getByText('peer-only commit').waitFor();
  await refresh.click();
  const stale = await request(page, 'compare', 1);
  assert.ok(await refresh.isDisabled());
  await back.press('Escape');
  await peer.waitFor();
  assert.equal(await title.innerText(), 'Git');
  await page.waitForFunction(() => window.__companionDesktop.pending() === 0);
  await complete(page, stale.id, comparison('late comparison'));
  assert.equal(await panel.getByText('late comparison').count(), 0);
  await back.click();
  assert.equal(await peer.count(), 0);
  assert.ok(await row.isVisible());

  // The old row still exists when the chat changes between poll ticks.
  await row.evaluate((node) => {
    window.workbenchFixture.git.binding.conversationId = 'third';
    node.click();
  });
  await panel.getByText('commit in third', { exact: true }).click();
  const third = await request(page, 'files', 4);
  assert.equal(third.payload.threadId, 'third');
  // Change hosts in the same task as completion. Record even transient inserts of private data.
  await panel.locator('.page-data').evaluate(
    (node, [id, value]) => {
      const git = window.workbenchFixture.git;
      git.sawStale = false;
      new MutationObserver((mutations) => {
        for (const mutation of mutations) {
          if ([...mutation.addedNodes].some((n) => n.textContent.includes('private-third.js')))
            git.sawStale = true;
        }
      }).observe(node, { subtree: true, childList: true });
      git.binding.hostId = 'other-host';
      window.__companionDesktop.complete(id, value);
    },
    [third.id, fileResult('private-third.js')],
  );
  await panel.getByText('请打开关联 Git 仓库的本机聊天。').waitFor();
  assert.equal(await title.innerText(), 'Git');
  assert.equal(await page.evaluate(() => window.workbenchFixture.git.sawStale), false);
  assert.ok(
    await page.evaluate(() =>
      window.workbenchFixture.git.requests.every((r) => r.payload.hostId === 'local'),
    ),
  );
  await nextListStatus('unavailable');
  await page.evaluate(() => {
    window.workbenchFixture.git.binding.hostId = 'local';
  });
  await panel.getByText('无法读取 Git 历史，请刷新。').waitFor();
  assert.equal(await panel.getByText('commit in third').count(), 0);
  await refresh.click();
  await panel.getByText('commit in third').waitFor();
  await nextListStatus('noChat');
  await refresh.click();
  await panel.getByText('请打开关联 Git 仓库的本机聊天。').waitFor();
  assert.equal(await panel.getByText('commit in third').count(), 0);
  await back.press('Escape');
  assert.equal(await page.locator('[data-git-history-open]').count(), 0);
  assert.ok(await entry.evaluate((n) => n === document.activeElement));
  assert.deepEqual(
    await page.evaluate(
      (start) =>
        window.workbenchFixture.requests
          .slice(start)
          .filter(({ path, payload }) => path === '/features' && payload.op !== 'state'),
      beforeOpen,
    ),
    [],
    'temporary Git navigation leaves feature placement and layouts untouched',
  );
  await entry.selectOption('git-history');
  await panel.waitFor();
  await page.evaluate(() =>
    window.__companionFloatingPanel.syncSettings({ gitHistoryEnabled: false }),
  );
  await panel.waitFor({ state: 'detached' });
  assert.equal(await entry.locator('[value="git-history"]').count(), 0);
  await page.evaluate(() =>
    window.__companionFloatingPanel.syncSettings({ gitHistoryEnabled: true }),
  );
  await entry.locator('[value="git-history"]').waitFor({ state: 'attached' });
  assert.equal(await entry.locator('[value="git-history"]').textContent(), 'Git');
}
