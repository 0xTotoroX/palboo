/* [INPUT]: The isolated chat-git-route host, authenticated settings service and real commit IDs.
 * [OUTPUT]: Saved Git placement, first-pin failure diagnostics, owner-scoped reads, navigation, named splits and explicit unpinning.
 * [POS]: Browser acceptance called by chat-git-route.mjs. See tests/AGENTS.md. */
import { openSettingsPage } from './settings-navigation.mjs';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { isDeepStrictEqual } from 'node:util';
import { expect } from 'playwright/test';
import { checkMenuWithoutGit } from './workbench-git-history.mjs';

export async function pinnedGitWorkbench({
  page,
  cdp,
  runtime,
  data,
  commit,
  head,
  previous,
  appendCommit,
}) {
  const id = 'git-history';
  const identity = { hostId: 'local', threadId: 'alpha' };
  const workbench = page.locator('[data-palboo-dock] .csw-workbench');
  const gitTab = workbench.getByRole('tab', { name: 'Git', exact: true });
  const prompts = workbench.locator('[data-pane-tab="prompts"]');
  const pinned = workbench.locator('[data-feature="git-history"]');
  const temporary = workbench.locator('.csw-git-history-panel');
  const row = pinned.locator(`[data-commit="${commit}"]`);
  const split = workbench.getByRole('separator', { name: '调整分栏比例', exact: true });
  const saved = () => JSON.parse(readFileSync(join(data, 'features.json'), 'utf8'));
  const focused = (locator) =>
    locator.evaluate((node) => node === node.getRootNode().activeElement);
  const tabGroups = () =>
    workbench
      .getByRole('tablist')
      .evaluateAll((lists) =>
        lists.map((list) => Array.from(list.children, (tab) => tab.dataset.paneTab)),
      );
  async function choose(role, name, scope = workbench) {
    await scope.getByRole('button', { name: '工作台菜单', exact: true }).click();
    await scope.getByRole(role, { name, exact: true }).click();
    await scope.getByRole('menu').waitFor({ state: 'hidden' });
  }

  await prompts.waitFor();
  const requests = [];
  // Subscribe alongside the service to the real Chrome binding. Only the service answers calls.
  await cdp.send('Runtime.enable');
  cdp.on('Runtime.bindingCalled', ({ name, payload }) => {
    if (name !== '__companionHostRequest') return;
    const call = JSON.parse(payload);
    if (call.path === '/git/history' || (call.path === '/features' && call.payload.id === id))
      requests.push(call);
  });
  await cdp.send('Runtime.addBinding', { name: '__companionHostRequest' });

  const settings = await page.context().newPage();
  await settings.goto(`http://127.0.0.1:${runtime.port}/#token=${runtime.token}`);
  const navigate = async (section) => {
    await settings.bringToFront();
    await openSettingsPage(settings, section);
  };
  async function toggle(enabled) {
    await settings.bringToFront();
    const [response] = await Promise.all([
      settings.waitForResponse(
        (r) =>
          r.url().endsWith('/api/settings') &&
          r.request().method() === 'POST' &&
          r.request().postDataJSON()?.gitHistoryEnabled === enabled,
      ),
      settings.getByRole('switch', { name: '启用Git', exact: true, checked: !enabled }).click(),
    ]);
    assert.ok(response.ok(), 'service accepted the Git switch');
    await page.bringToFront();
  }
  await navigate('surfaces');
  await settings.locator('#feature-placements').evaluate((node) => {
    if (node instanceof HTMLDetailsElement) node.open = true;
  });
  const placement = settings.locator('#feature-placements:visible #placement-git-history:enabled');
  await placement.waitFor();
  assert.equal(await placement.locator('option:checked').innerText(), '未固定');
  assert.equal(await gitTab.count(), 0);
  await page.bringToFront();
  await checkMenuWithoutGit(workbench);
  await settings.bringToFront();
  const firstPinStart = requests.length;
  const featureUrl = new URL('/api/features', settings.url()).href;
  let moveHttp = null,
    pendingInMove = null;
  const onMove = async (response) => {
    const request = response.request();
    if (response.url() !== featureUrl || request.method() !== 'POST') return;
    try {
      const input = request.postDataJSON();
      if (input?.op !== 'move' || input.id !== id || input.placement !== 'sidebar') return;
      moveHttp = response.status();
      const reply = await response.json();
      pendingInMove = !!reply.features?.some((entry) => entry.id === id && entry.pending);
    } catch {
      // A missing response body leaves pendingInMove unknown.
    }
  };
  // A settings re-render can replace the select between the initial check and the gesture.
  const changeMarker = 'fixture: first Git placement changed to sidebar';
  let change = false;
  const onConsole = (message) => {
    if (message.type() === 'debug' && message.text() === changeMarker) change = true;
  };
  await settings.evaluate((marker) => {
    const observe = ({ target }) => {
      if (target.id !== 'placement-git-history' || target.value !== 'sidebar') return;
      document.removeEventListener('change', observe, true);
      console.debug(marker);
    };
    document.addEventListener('change', observe, true);
  }, changeMarker);
  settings.on('console', onConsole);
  settings.on('response', onMove);
  let stage = 'selectOption';
  try {
    await placement.selectOption('sidebar');
    stage = 'bringToFront';
    await page.bringToFront();
    stage = 'click';
    await gitTab.click();
  } catch (error) {
    const hostOps = requests
      .slice(firstPinStart)
      .filter(({ path, payload }) => path === '/features' && payload.id === id)
      .map(({ payload }) => payload.op);
    // Rust first saves this initially absent pin when it accepts the target's ready.
    let savedOpenInSidebar = null;
    try {
      const entry = saved().features[id];
      savedOpenInSidebar = entry?.open === true && entry.placement === 'sidebar';
    } catch {
      // Keep the original action error even if the fixture file is unreadable.
    }
    console.error(
      'First Git pin:',
      JSON.stringify({
        stage,
        change,
        moveHttp,
        pendingInMove,
        hostRead: hostOps.includes('read'),
        hostReady: hostOps.includes('ready'),
        savedOpenInSidebar,
      }),
    );
    throw error;
  } finally {
    settings.off('console', onConsole);
    settings.off('response', onMove);
  }
  const rows = pinned.locator('button[data-commit]');
  await rows.nth(49).waitFor({ state: 'attached' });
  assert.equal(await rows.count(), 50);
  await pinned.getByRole('button', { name: '加载更多' }).click();
  await rows.nth(99).waitFor({ state: 'attached' });
  assert.equal(await rows.count(), 100);

  await row.scrollIntoViewIfNeeded();
  const log = pinned.locator('.log');
  const readTop = () => log.evaluate((node) => node.scrollTop);
  const originalTop = await readTop();
  assert.ok(originalTop > 0, 'detail starts with a scrolled commit list');
  await row.getByText('Workspace change 425', { exact: true }).click();
  const detail = pinned.getByRole('region', { name: '提交详情' });
  await detail.getByText('workbench.txt', { exact: true }).waitFor();
  const detailTop = await detail.evaluate((node) => {
    node.scrollTop = 180;
    return node.scrollTop;
  });
  assert.equal(detailTop, 180, 'the detail has its own scrollable file list');
  for (const [surface, label] of [
    ['overlay', '页面浮层'],
    ['sidebar', '侧栏'],
  ]) {
    const start = requests.length;
    await navigate('surfaces');
    await settings
      .getByRole('group', { name: '主界面形式' })
      .getByRole('button', { name: label, exact: true })
      .click();
    await page.bringToFront();
    const moved = page.locator(
      `[data-palboo-features-root][data-placement="${surface}"]:not([inert]) [data-feature="git-history"]`,
    );
    await moved.waitFor({ state: 'attached' });
    await page.getByRole('tab', { name: 'Git', exact: true }).click();
    const restored = moved.getByRole('region', { name: '提交详情' });
    await restored.getByText(commit, { exact: true }).waitFor();
    await restored.getByText('notes/file-47.txt', { exact: true }).waitFor();
    const handoff = requests.slice(start).map(({ payload }) => payload);
    const source = handoff.find((call) => call.op === 'handoff');
    assert.equal(
      source?.view?.git?.detailTop,
      detailTop,
      `${surface} receives the source reading position`,
    );
    await expect(restored).toHaveJSProperty('scrollTop', detailTop);
    const owner = handoff.find((call) => call.op === 'ready')?.owner;
    assert.ok(owner && owner === source.pendingOwner && owner !== source.owner);
    if (surface === 'overlay') {
      // Applying a preset moves the already populated detail to a new pane.
      const overlay = page.locator('.csw-workbench').filter({ has: moved });
      await choose('menuitemradio', '双栏', overlay);
      await overlay.getByRole('separator', { name: '调整分栏比例', exact: true }).waitFor();
      await expect(restored).toHaveJSProperty('scrollTop', detailTop);
    }
    const queries = handoff.filter(
      (call) => call.op === 'read' && call.owner === owner && call.data,
    );
    assert.deepEqual(
      queries[0]?.data,
      { ...identity, limit: 100 },
      `${surface} restores the second page on its first read`,
    );
    assert.ok(
      queries.some(({ data }) => data.op === 'files' && data.commit === commit),
      `${surface} re-read the selected commit`,
    );
  }
  await workbench.getByRole('button', { name: '返回提交列表', exact: true }).click();
  assert.ok(await focused(row), 'back focuses the original commit');
  assert.ok(Math.abs((await readTop()) - originalTop) <= 1, 'back restores the list offset');
  await pinned.getByRole('button', { name: /工作树目录/ }).click();
  const compare = pinned.getByRole('button', { name: /比较工作树.*previous/ });
  await compare.click();
  const comparison = pinned.getByRole('region', { name: '工作树对比' });
  await comparison.getByText('Workspace change 500', { exact: true }).waitFor();
  await comparison.press('Escape');
  assert.ok(await focused(compare), 'Escape focuses the original worktree comparison');
  await compare.press('Escape');

  await choose('menuitemradio', '顶部标签');
  await prompts.click();
  assert.equal(await gitTab.getAttribute('aria-selected'), 'false');
  const beforeMenu = requests.length;
  await checkMenuWithoutGit(workbench);
  assert.equal(await gitTab.getAttribute('aria-selected'), 'false');
  assert.ok(requests.slice(beforeMenu).every((call) => call.payload.op !== 'reveal'));
  await gitTab.click();
  await row.waitFor();
  assert.equal(await gitTab.getAttribute('aria-selected'), 'true');
  assert.equal(await temporary.count(), 0);
  const calls = requests.map((call) => call.payload);
  const owners = new Set();
  for (const call of calls) {
    if (call.op === 'ready') owners.add(call.owner);
    if (call.data) assert.ok(owners.has(call.owner), 'business reads follow the owner handshake');
  }
  assert.equal(owners.size, 3, 'pin and both moves acquired distinct owners');
  assert.ok(requests.every((call) => call.path === '/features' && call.payload.op !== 'action'));
  const reads = calls.filter((call) => call.op === 'read');
  assert.ok(reads.every((call) => owners.has(call.owner)));
  for (const expected of [
    undefined,
    { ...identity, limit: 50 },
    { ...identity, limit: 100 },
    { ...identity, op: 'files', commit },
    { ...identity, op: 'compare', base: head, other: previous },
  ]) {
    assert.ok(
      reads.some((call) => isDeepStrictEqual(call.data, expected)),
      `missing owner read ${JSON.stringify(expected)}`,
    );
  }
  console.log(
    'PASS fixed Git tab, owner-routed paging, real file and worktree details, back/Escape and direct tab selection',
  );

  const preset = 'Git 与提示词';
  await choose('menuitemradio', '双栏');
  await split.waitFor();
  const groups = await tabGroups();
  assert.equal(groups.length, 2);
  assert.ok(groups[0].includes(id) && groups[1].includes('prompts'));
  await choose('menuitem', '保存布局…');
  const name = workbench.getByRole('textbox', { name: '预设名称' });
  await name.fill(preset);
  await workbench.getByRole('button', { name: '保存', exact: true }).click();
  await name.waitFor({ state: 'hidden' });
  await choose('menuitemradio', '顶部标签');
  await split.waitFor({ state: 'detached' });
  await choose('menuitemradio', preset);
  await split.waitFor();
  const initialHead = pinned.locator(`li:first-child [data-commit="${head}"]`);
  assert.ok(
    await initialHead.isVisible(),
    'the active Git pane shows the commit list before reload',
  );
  // Install before reload so all timers on the new host share the browser clock.
  await page.clock.install();
  await page.reload();
  await split.waitFor();
  assert.deepEqual(await tabGroups(), groups);
  assert.ok(
    saved().main.layoutPresets.some(
      (item) => item.name === preset && item.layout.visible.includes(id),
    ),
  );
  await expect(gitTab).toHaveAttribute('aria-selected', 'true');
  await expect(initialHead, 'immediate reload preserves the current list page').toBeVisible({
    timeout: 30_000,
  });
  const newHead = appendCommit();
  const latest = pinned.locator(`li:first-child [data-commit="${newHead}"]`);
  // Keep the real host projection, Git read and DOM update; advance only the idle interval.
  await page.clock.fastForward(15_000);
  await latest.waitFor({ timeout: 20_000 });
  console.log('PASS new HEAD appears in the visible pinned pane without a click or a chat change');
  await latest.click();
  await detail.getByText('workbench.txt', { exact: true }).waitFor();
  const beforeSwitch = requests.length;
  await page.evaluate(() => {
    window.fixture.scope.value.conversationId = 'beta';
    window.fixture.metadata.id = 'beta';
  });
  await latest.waitFor();
  assert.ok(await detail.isHidden(), 'another chat using the same repo starts on its own list');
  await expect
    .poll(
      () =>
        requests
          .slice(beforeSwitch)
          .find(({ payload }) => payload.op === 'read' && payload.data?.threadId === 'beta')
          ?.payload.data,
    )
    .toEqual({ hostId: 'local', threadId: 'beta', limit: 50 });

  await navigate('features');
  await toggle(false);
  const tabNode = workbench.locator('[data-pane-tab="git-history"]');
  await tabNode.waitFor({ state: 'detached' });
  assert.equal(saved().features[id].open, false, 'disabling retains the pin');
  await toggle(true);
  await gitTab.waitFor();
  assert.deepEqual(await tabGroups(), groups);
  // Disabling and re-enabling Git gives it a new owner while this page is away.
  // Hold the re-entry read so the previous owner's controls cannot win a timing race.
  const pendingReads = [];
  let holdingReads = true;
  const holdState = (route) => {
    const request = route.request();
    if (holdingReads && request.method() === 'POST' && request.postDataJSON()?.op === 'state') {
      pendingReads.push(route);
      return;
    }
    return route.continue();
  };
  await settings.route('**/api/features', holdState);
  try {
    await navigate('surfaces');
    await settings.locator('#feature-placements').evaluate((node) => {
      if (node instanceof HTMLDetailsElement) node.open = true;
    });
    await expect.poll(() => pendingReads.length).toBeGreaterThan(0);
    assert.ok(
      await settings.locator('#feature-placements:visible #placement-git-history').isDisabled(),
      'a returning page waits for the current owner before accepting a placement change',
    );
  } finally {
    holdingReads = false;
    await Promise.all(pendingReads.map((route) => route.continue()));
    await settings.unroute('**/api/features', holdState);
  }
  await placement.selectOption({ label: '未固定' });
  await page.bringToFront();
  await tabNode.waitFor({ state: 'detached' });
  await choose('menuitemradio', '仅提示词');
  await navigate('features');
  await toggle(false);
  await toggle(true);
  const unpinned = saved();
  assert.equal(unpinned.features[id], undefined);
  const before = requests.length;
  await checkMenuWithoutGit(workbench);
  assert.equal(await temporary.count(), 0);
  assert.equal(await gitTab.count(), 0);
  assert.ok(requests.slice(before).every((call) => call.path !== '/git/history'));
  assert.deepEqual(saved(), unpinned, 'opening the menu preserves placement and named layouts');
  console.log('PASS named split saved, reapplied and reloaded; unpinned Git stays out of the menu');
}
