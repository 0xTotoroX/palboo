/* [INPUT]: Embedded workbench fixture, host-local thread identity and delayed bridge responses.
 * [OUTPUT]: Verifies navigation, chat switching, stale read rejection and unavailable hosts.
 * [POS]: Browser acceptance for Git tracking. [PROTOCOL]: See tests/AGENTS.md. */
import assert from 'node:assert/strict';

export async function gitHistoryInWorkbench(page, mode) {
  await mode(page, true);
  await page.evaluate(() => {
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
      if (payload.threadId === 'first') return;
      const head = 'b'.repeat(40);
      const root = '/fixture/current';
      const snapshot = {
        status: 'ready',
        root,
        branch: 'topic',
        head,
        hasMore: false,
        worktrees: [{ path: root, branch: 'topic', head, current: true }],
        branches: [{ name: 'topic', head }],
        commits: [
          {
            id: head,
            parents: [],
            author: 'Fixture',
            subject: 'commit from current chat',
            timestamp: 1700000000,
          },
        ],
      };
      queueMicrotask(() => window.__companionDesktop.complete(id, snapshot));
    };
  });
  const entry = page.getByRole('combobox', { name: '显示功能', exact: true });
  await entry.selectOption('git-history');
  await page.waitForFunction(() => window.workbenchFixture.git.requests.length === 1);
  await page.evaluate(() => {
    window.workbenchFixture.git.binding.conversationId = 'second';
  });
  await page.getByText('commit from current chat', { exact: true }).first().waitFor();
  await page.evaluate(() => {
    const first = window.workbenchFixture.git.requests[0];
    window.__companionDesktop.complete(first.id, { status: 'notRepository' });
  });
  assert.ok(await page.getByText('commit from current chat', { exact: true }).first().isVisible());
  assert.deepEqual(
    await page.evaluate(() => window.workbenchFixture.git.requests.map((r) => r.payload.threadId)),
    ['first', 'second'],
  );
  await page.evaluate(() => {
    window.workbenchFixture.git.binding.hostId = 'other-host';
  });
  await page
    .getByText('commit from current chat', { exact: true })
    .first()
    .waitFor({ state: 'detached' });
  assert.equal(await page.evaluate(() => window.workbenchFixture.git.requests.length), 2);
  await page.getByRole('button', { name: '返回工作台' }).press('Escape');
  assert.equal(await page.locator('[data-git-history-open]').count(), 0);
  assert.ok(await entry.evaluate((n) => n === document.activeElement));
}
