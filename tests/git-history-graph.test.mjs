/* [INPUT]: 合成 Git 有向无环图、真实工作台样式及跨 document 的 Chromium 渲染。
 * [OUTPUT]: 验证父边/页界、工作树对比、二级详情导航、延迟回读、刷新分页、系统校时边界和窄栏几何。
 * [POS]: Git 历史展示模块的独立回归；不启动应用，不读取真实仓库或聊天。
 * [PROTOCOL]: 变更时更新此头部，然后检查 AGENTS.md */
import test, { before, after } from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { build } from 'esbuild';
import { chromium } from 'playwright';
import { layoutGitHistory } from '../ui/features/git-history/graph.js';

const commit = (id, ...parents) => ({
  id,
  parents,
  subject: id,
  author: 'Ada',
  timestamp: 1700000000,
});
const merge = [
  commit('other'),
  commit('merge', 'main', 'side', 'third'),
  commit('side', 'base'),
  commit('third', 'base'),
  commit('main', 'base'),
  commit('base', 'outside'),
];

function checkEdges(rows) {
  const ids = new Set(rows.map((row) => row.commit.id));
  for (const [index, row] of rows.entries()) {
    assert.deepEqual(
      row.outgoing.map((edge) => edge.parent),
      row.commit.parents,
    );
    for (const edge of row.outgoing) {
      assert.equal(edge.boundary, !ids.has(edge.parent));
      if (edge.boundary) continue;
      // 从子提交沿实际轨道追踪，路过的行只能直通，第一处节点必须是指定的父提交。
      let end;
      for (const next of rows.slice(index + 1)) {
        if (next.incoming.some((track) => track.lane === edge.lane && !track.anchor)) {
          end = next.commit.id;
          break;
        }
        assert.ok(next.passing.some((track) => track.lane === edge.lane && !track.anchor));
        assert.notEqual(next.lane, edge.lane);
      }
      assert.equal(end, edge.parent);
    }
  }
}

test('octopus merge, unrelated tip, common ancestor and page boundary follow actual parent IDs', () => {
  for (const input of [merge, [...merge].reverse()]) {
    const { rows } = layoutGitHistory(input, 'merge');
    checkEdges(rows);
    const byId = new Map(rows.map((row) => [row.commit.id, row]));
    assert.equal(byId.get('merge').lane, 0);
    assert.equal(byId.get('main').lane, 0);
    assert.equal(byId.get('base').lane, 0);
    assert.equal(byId.get('base').incoming.length, 3);
    assert.equal(new Set(byId.get('merge').outgoing.map((edge) => edge.lane)).size, 3);
    assert.equal(byId.get('other').incoming.length, 0);
    assert.equal(byId.get('base').outgoing[0].boundary, true);
    assert.equal(rows.length, input.length);
  }
  const { rows } = layoutGitHistory(merge, 'outside');
  assert.ok(rows.every((r) => ![...r.incoming, ...r.passing].some((track) => track.anchor)));
  assert.deepEqual(
    rows.map((r) => r.commit),
    merge,
  );
  checkEdges(layoutGitHistory([...merge, commit('outside')], 'merge').rows);
});

test('successive merges from the same base can keep their tracks without crossing', () => {
  const commits = [
    commit('first', 'second', 'a'),
    commit('a', 'base'),
    commit('second', 'third', 'b'),
    commit('b', 'base'),
    commit('third', 'base', 'c'),
    commit('c', 'base'),
    commit('base'),
  ];
  const { rows, laneCount } = layoutGitHistory(commits, 'first');
  checkEdges(rows);
  assert.equal(laneCount, 4);
  assert.equal(rows.at(-1).incoming.length, 4);
  for (const row of rows) {
    for (const { lane } of [...row.incoming, ...row.outgoing]) {
      assert.ok(
        !row.passing.some(
          (p) => p.lane > Math.min(row.lane, lane) && p.lane < Math.max(row.lane, lane),
        ),
      );
    }
  }
});

let browser, bundle, workspaceCss;
before(async () => {
  const result = await build({
    entryPoints: [fileURLToPath(new URL('../ui/features/git-history/view.js', import.meta.url))],
    bundle: true,
    format: 'iife',
    globalName: 'historyModule',
    write: false,
  });
  bundle = result.outputFiles[0].text;
  workspaceCss = await readFile(
    new URL('../ui/surfaces/workspace/styles.css', import.meta.url),
    'utf8',
  );
  browser = await chromium.launch({
    headless: true,
    executablePath: process.env.PALBOO_CHROME_BIN || process.env.CHROME_PATH || undefined,
  });
});
after(async () => browser?.close());

const subject = 'Merge <img src=x onerror=alert(1)>';
const root = '/tmp/repository';
const treePath = '/worktrees/current-checkout';
const sidePath = '/worktrees/other-checkout';
const sample = {
  status: 'ready',
  root,
  branch: 'main',
  head: 'merge',
  hasMore: true,
  branches: [
    { name: 'main', head: 'merge' },
    { name: 'feature/readability', head: 'side' },
  ],
  worktrees: [
    { path: sidePath, branch: 'feature/readability', head: 'side', current: false },
    { path: treePath, branch: 'main', head: 'merge', current: true },
  ],
  commits: merge.map((c) => (c.id === 'merge' ? { ...c, subject } : c)),
};

test('pinned Git refresh tracks elapsed time across wall clock corrections', async (t) => {
  const page = await browser.newPage();
  t.after(() => page.close());
  const component = await build({
    stdin: {
      contents: `
        import { createElement } from 'react';
        import { createRoot } from 'react-dom/client';
        import { flushSync } from 'react-dom';
        import { GitHistoryFeature } from './ui/features/git-history/feature.tsx';
        window.mountPinnedGit = (state, session, call) => {
          const root = createRoot(document.body.appendChild(document.createElement('div')));
          flushSync(() => root.render(createElement(GitHistoryFeature, {
            state, session, call, connected: true, locked: false, reading: {}
          })));
        };
      `,
      resolveDir: process.cwd(),
    },
    bundle: true,
    write: false,
    jsx: 'automatic',
    define: { 'process.env.NODE_ENV': '"production"' },
  });
  await page.addScriptTag({ content: component.outputFiles[0].text });
  const cases = await page.evaluate(async () => {
    const projection = { status: 'ready', chatIdentity: { hostId: 'local', threadId: 'alpha' } };
    const session = {};
    let elapsed = 100;
    let wall = Date.UTC(2026, 0, 1);
    let calls = 0;
    Object.defineProperty(performance, 'now', { value: () => elapsed });
    Date.now = () => wall;
    window.mountPinnedGit(projection, session, async () => {
      calls++;
      return { status: 'empty' };
    });
    const settle = () => new Promise((done) => setTimeout(done, 0));
    await settle();
    const results = [];
    for (const correction of [-86_400_000, -1, 0, 1, 86_400_000]) {
      for (const gap of [0, 1, 14_999, 15_000, 15_001, 30_000]) {
        // Returning to a visible chat starts a fresh read at this monotonic time.
        const beforeResume = calls;
        session.observe(null);
        session.observe(projection);
        await settle();
        const before = calls;
        elapsed += gap;
        wall += gap + correction;
        session.observe(projection);
        await settle();
        results.push({ correction, gap, resumed: before - beforeResume, reads: calls - before });
      }
    }
    return results;
  });
  for (const entry of cases) {
    assert.equal(entry.resumed, 1, JSON.stringify(entry));
    assert.equal(entry.reads, Number(entry.gap >= 15_000), JSON.stringify(entry));
  }
});

async function mount(t, locale = 'en') {
  const page = await browser.newPage({
    colorScheme: 'dark',
    reducedMotion: 'reduce',
    timezoneId: 'UTC',
  });
  t.after(() => page.close());
  await page.setContent(
    '<!doctype html><iframe title="Workbench" width="320" height="320"></iframe>',
  );
  const frame = page.frames()[1];
  await frame.setContent(`<!doctype html><style>${workspaceCss}
    body{margin:0;color-scheme:dark;font:16px system-ui;color:#eee;background:#171717}
    #box{width:234px;height:202px}.commit{background:lime !important}
    .csw-git-history-content{--csw-text:#eee;--csw-surface-opaque:#171717}
    </style><div id="box"><div class="csw-workbench" data-git-history-open>
    <section class="csw-git-history-panel"><header><button>Back to workbench</button></header>
    <div class="csw-git-history-content"></div></section></div></div><button class="commit">Sibling</button>`);
  await page.addScriptTag({ content: bundle });
  await page.evaluate((locale) => {
    const doc = document.querySelector('iframe').contentDocument;
    window.container = doc.querySelector('.csw-git-history-content');
    window.count = { refresh: 0, more: 0, escape: 0 };
    container.addEventListener('keydown', (e) => {
      if (e.key === 'Escape') count.escape++;
    });
    window.view = historyModule.mountGitHistory(container, {
      locale,
      onRefresh: () => count.refresh++,
      onLoadMore: () => count.more++,
    });
  }, locale);
  return { page, frame };
}

test('a crossing cuts only the passing rail and leaves shared commit endpoints connected', async (t) => {
  const { page, frame } = await mount(t);
  const commits = [
    commit('merge', 'a', 'b'),
    commit('a', 'p', 'q'),
    commit('b', 'p', 'q'),
    commit('p', 'base'),
    commit('q', 'base'),
    commit('base'),
  ];
  await page.evaluate((s) => view.update(s), { ...sample, commits });
  for (const id of ['a', 'b']) {
    const svg = frame.locator(`[data-commit="${id}"] .drawing svg`);
    const mask = svg.locator('mask');
    const maskId = await mask.getAttribute('id');
    assert.equal(await svg.locator('g').getAttribute('mask'), `url(#${maskId})`);
    const curve = await mask.locator('path').getAttribute('d');
    assert.match(curve, /C/);
    assert.equal(await svg.locator(`:scope > path[d="${curve}"]`).count(), 1);
  }
  const base = frame.locator('[data-commit="base"] .drawing');
  assert.equal(await base.locator('mask').count(), 0);
  assert.equal(await base.locator('.point').count(), 1);
  assert.equal(await base.locator('path').count(), 2);
});

test('foreign document, scoped CSS, merge details and native keyboard navigation', async (t) => {
  const { page, frame } = await mount(t);
  await page.evaluate((s) => view.update(s), sample);
  const current = frame.getByRole('button', { name: 'Worktrees · repository · main' });
  assert.ok(await current.isVisible());
  assert.ok((await current.getAttribute('aria-description')).includes(treePath));
  const first = frame.locator('[data-commit="other"]');
  const node = frame.locator('[data-commit="merge"]');
  assert.equal(await node.locator('img').count(), 0);
  assert.equal(await node.locator('.drawing path').count(), 3);
  assert.equal(await frame.locator('[data-commit="other"] .drawing path').count(), 0);
  assert.equal(
    await frame
      .locator('.drawing path')
      .evaluateAll((paths) =>
        paths.every((path) => getComputedStyle(path).strokeDasharray === 'none'),
      ),
    true,
  );
  assert.equal(await frame.locator('[data-commit="base"] .drawing svg > path').count(), 3);
  assert.equal(await node.locator('.point.is-merge.is-head').count(), 1);
  for (const [id, size] of [
    ['merge', 11],
    ['side', 10],
  ]) {
    const graph = frame.locator(`[data-commit="${id}"] .drawing`);
    assert.deepEqual(
      await graph.evaluate((drawing) => {
        const point = drawing.querySelector('.point').getBoundingClientRect();
        const svg = drawing.querySelector('svg');
        return [point.width, point.height, getComputedStyle(svg).maskImage !== 'none'];
      }),
      [size, size, true],
    );
  }
  assert.ok(await frame.getByTitle('Branch · feature/readability').count());
  assert.equal(await frame.locator('[data-commit=side] .ref').count(), 1);
  const starts = await frame
    .locator('.commit .subject')
    .evaluateAll((nodes) => nodes.map((n) => n.getBoundingClientRect().left));
  assert.equal(new Set(starts).size, 1);
  assert.equal(await frame.locator('.point.is-head').count(), 1);
  assert.equal(
    await node.evaluate(
      (n) =>
        n.ownerDocument === document && getComputedStyle(n).backgroundColor !== 'rgb(0, 255, 0)',
    ),
    true,
  );
  assert.equal(
    await frame
      .getByRole('button', { name: 'Sibling' })
      .evaluate((n) => getComputedStyle(n).backgroundColor),
    'rgb(0, 255, 0)',
  );
  await first.focus();
  await first.press('ArrowDown');
  assert.ok(await node.evaluate((n) => n === n.getRootNode().activeElement));
  await node.press('Enter');
  const back = frame.getByRole('button', { name: 'Commit list' });
  assert.ok(await back.evaluate((n) => n === n.getRootNode().activeElement));
  assert.equal(await frame.getByRole('heading').textContent(), subject);
  assert.deepEqual(await frame.locator('dt:has-text("Parents") + dd code').allTextContents(), [
    'main',
    'side',
    'third',
  ]);
  assert.ok(await frame.getByText(treePath, { exact: true }).isVisible());
  assert.ok(await frame.getByText('Ada', { exact: true }).isVisible());
  assert.match(await frame.locator('dt:has-text("Commit time") + dd').textContent(), /2023/);
  await page.evaluate((s) => view.update(s, { locale: 'zh-CN' }), sample);
  const zhBack = frame.getByRole('button', { name: '提交列表' });
  assert.ok(await zhBack.evaluate((n) => n === n.getRootNode().activeElement));
  await zhBack.press('Escape');
  assert.ok(await node.evaluate((n) => n === n.getRootNode().activeElement));
  assert.equal(await page.evaluate(() => count.escape), 0);
  await node.press('Escape');
  assert.equal(await page.evaluate(() => count.escape), 1);
  await node.press('End');
  await frame.locator('[data-commit="base"]').press('Space');
  assert.ok(await frame.getByText('outside', { exact: true }).isVisible());
  await frame.getByRole('button', { name: '提交列表' }).click();
  await page.evaluate(() => view.destroy());
  assert.equal(await frame.getByRole('button', { name: '刷新' }).count(), 0);
  assert.ok(await frame.getByRole('button', { name: 'Sibling' }).isVisible());
});

test('narrow log keeps the chat pinned, retains its reading anchor and ends pagination at the cap', async (t) => {
  const { page, frame } = await mount(t, 'zh-CN');
  const commits = Array.from({ length: 40 }, (_, i) => ({
    ...commit('c' + i, 'c' + (i + 1)),
    subject: '一个很长的提交主题' + 'without-a-break'.repeat(4) + i,
  }));
  const data = {
    ...sample,
    commits,
    head: 'c0',
    branches: [],
    worktrees: [{ path: root, branch: 'main', head: 'c0', current: true }],
  };
  await page.evaluate((s) => view.update(s), data);
  const log = frame.locator('.log');
  assert.ok(await log.evaluate((n) => n.scrollWidth <= n.clientWidth + 1));
  const current = frame.locator('.context .location');
  const headerY = (await current.boundingBox()).y;
  const anchor = frame.locator('[data-commit="c20"]');
  await anchor.evaluate((n) => n.scrollIntoView({ block: 'start' }));
  const anchorY = (await anchor.boundingBox()).y;
  assert.equal((await current.boundingBox()).y, headerY);
  await anchor.click();
  await page.evaluate((s) => view.update(s), {
    ...data,
    commits: [commit('new', 'c0'), ...commits],
  });
  await frame.getByRole('button', { name: '提交列表' }).press('Escape');
  assert.ok(Math.abs((await anchor.boundingBox()).y - anchorY) <= 1);
  const more = frame.getByRole('button', { name: '加载更多' });
  await more.click();
  assert.equal(await page.evaluate(() => count.more), 1);
  await page.evaluate((s) => view.update(s), {
    ...data,
    limitReached: true,
    commits: [...commits, commit('c40')],
  });
  assert.equal(await more.count(), 0);
  assert.ok(await frame.getByText('仅显示最近 41 条提交。用 git log 查看更多。').isVisible());
  assert.ok(
    await frame.locator('[data-commit="c40"]').evaluate((n) => n === n.getRootNode().activeElement),
  );
  await frame.getByRole('button', { name: '刷新' }).click();
  assert.equal(await page.evaluate(() => count.refresh), 1);
  assert.equal((await current.boundingBox()).y, headerY);
});

test('Git waits for the resumed list read before showing its previous load failure', async (t) => {
  const { page, frame } = await mount(t);
  const alert = frame.getByRole('alert');
  await page.evaluate(() => {
    view.update(
      { status: 'unavailable' },
      {
        onRefresh: () => new Promise((resolve) => (window.releaseList = resolve)),
      },
    );
  });
  await alert.waitFor();
  for (const result of [{ status: 'unavailable' }, sample]) {
    await page.evaluate(() => {
      view.cancelReads();
      window.pendingList = view.refresh(false);
    });
    assert.equal(await alert.isVisible(), false);
    await page.evaluate(async (value) => {
      window.releaseList(value);
      await window.pendingList;
    }, result);
    assert.equal(await alert.isVisible(), result.status === 'unavailable');
  }
});

test('pagination and comparison errors share one floating slot and clear on navigation', async (t) => {
  const { page, frame } = await mount(t);
  await page.evaluate((snapshot) => {
    const unavailable = async () => ({ status: 'unavailable' });
    view.update(snapshot, { onLoadMore: unavailable, onCompare: unavailable });
  }, sample);
  const alert = frame.locator('.panel > .palboo-feedback-center').getByRole('alert');
  const more = frame.locator('[data-action=more]');
  await more.press('Enter');
  await alert.filter({ hasText: 'Could not load more commits.' }).waitFor();
  assert.equal(await frame.locator('.log [role=alert]').count(), 0);
  await frame.locator('.palboo-feedback-dismiss').press('Enter');
  await more.press('Enter');
  await alert.waitFor();
  await frame.locator('[data-action=trees]').click();
  await frame.locator('[data-compare]').press('Enter');
  await alert.filter({ hasText: 'Could not compare worktrees.' }).waitFor();
  assert.equal(await frame.getByRole('alert').count(), 1);
  await page.evaluate(() => view.back());
  assert.equal(await frame.locator('.palboo-feedback-center').count(), 0);
});

test('sparse statuses, detached HEAD, async retry and independent mount lifetimes', async (t) => {
  const { page, frame } = await mount(t);
  for (const [snapshot, text] of [
    [null, 'Loading Git history…'],
    [{ status: 'loading' }, 'Loading Git history…'],
    [{ status: 'empty' }, 'This repository has no commits yet'],
    [{ status: 'notRepository' }, 'Open a local chat linked to a Git repository.'],
    [{ status: 'noChat' }, 'Open a local chat linked to a Git repository.'],
    [{ status: 'unavailable' }, 'Could not load Git history. Refresh to try again.'],
  ]) {
    await page.evaluate((s) => view.update(s), snapshot);
    assert.equal(
      await frame.getByRole(snapshot?.status === 'unavailable' ? 'alert' : 'status').textContent(),
      text,
    );
    assert.equal(await frame.locator('[data-commit]').count(), 0);
    assert.equal(
      await frame.locator('.palboo-feedback').count(),
      snapshot?.status === 'unavailable' ? 1 : 0,
    );
  }
  await frame.locator('.palboo-feedback-dismiss').press('Enter');
  await page.evaluate(() => view.update({ status: 'unavailable' }));
  assert.equal(await frame.locator('.palboo-feedback').count(), 0);
  await page.evaluate(
    (s) => {
      view.destroy();
      window.view = historyModule.mountGitHistory(container, s, {
        locale: 'en',
        onRefresh: () =>
          new Promise((_, reject) => {
            count.refresh++;
            window.rejectRefresh = reject;
          }),
      });
    },
    {
      ...sample,
      branch: null,
      worktrees: [{ path: root, head: 'merge', branch: null, current: true }],
    },
  );
  assert.ok(await frame.getByText('Detached HEAD · merge').isVisible());
  assert.equal(await frame.getByRole('button', { name: 'Load more' }).count(), 0);
  const refresh = frame.getByRole('button', { name: 'Refresh' });
  const originalLog = await frame.locator('.log').boundingBox();
  await refresh.press('Enter');
  await refresh.press('Enter');
  assert.equal(await page.evaluate(() => count.refresh), 1);
  await page.evaluate(() => rejectRefresh(new Error('fixture')));
  assert.equal(await frame.getByRole('alert').textContent(), 'Could not refresh the commit list.');
  assert.equal(await frame.locator('.panel > .palboo-feedback-center [role=alert]').count(), 1);
  assert.deepEqual(await frame.locator('.log').boundingBox(), originalLog);
  await frame.locator('.palboo-feedback-dismiss').click();
  assert.equal(await frame.getByRole('alert').count(), 0);
  await refresh.press('Enter');
  await page.evaluate(() => rejectRefresh(new Error('fixture')));
  assert.equal(await frame.locator('.palboo-feedback [role=alert]').count(), 1);
  assert.ok(await refresh.isEnabled());
  await page.evaluate(async () => {
    const poll = view.refresh(false);
    rejectRefresh(new Error('background read'));
    await poll;
  });
  assert.equal(await frame.getByRole('alert').count(), 0);
  assert.ok(await frame.getByText('Detached HEAD · merge').isVisible());
  await page.evaluate((s) => {
    const another = historyModule.mountGitHistory(container, s, { locale: 'zh-CN' });
    view.destroy();
    view.update(s);
    window.view = another;
  }, sample);
  assert.equal(await frame.locator('.context').count(), 1);
  assert.ok(
    await frame.getByRole('button', { name: '工作树目录 · repository · main' }).isVisible(),
  );
});

test('worktree directory includes off-page checkouts, distinguishes equal basenames and locates loaded HEADs', async (t) => {
  const { page, frame } = await mount(t, 'zh-CN');
  const current = { path: '/work/current/Palboo', branch: 'main', head: 'merge', current: true };
  const peer = { path: '/work/review/Palboo', branch: 'release', head: 'merge', current: false };
  const old = {
    path: '/archived/old',
    branch: 'legacy',
    head: 'unloaded',
    current: false,
    ahead: 7,
    behind: 13,
  };
  const linked = {
    path: '/work/side',
    branch: null,
    head: 'side',
    current: false,
    ahead: 2,
    behind: 1,
  };
  const data = {
    ...sample,
    root: current.path,
    worktrees: [
      old,
      peer,
      linked,
      current,
      { ...old, path: '/unknown', head: 'none', ahead: null, behind: null },
      { ...old, path: '/partial', ahead: 0, behind: null },
    ],
    branches: [...sample.branches, { name: peer.branch, head: peer.head }],
  };
  await page.evaluate((s) => view.update(s), data);
  const toggle = frame.getByRole('button', { name: '工作树目录 · Palboo · main' });
  const directory = frame.getByRole('list', { name: '工作树目录' });
  const head = frame.locator('[data-commit="merge"]');
  assert.equal(await toggle.getAttribute('aria-expanded'), 'false');
  assert.equal(await directory.count(), 0);
  assert.equal(await head.getByTitle('分支 · main').count(), 0);
  assert.equal(await head.getByTitle('工作树 · ' + current.path).count(), 0);
  assert.ok(await head.getByTitle('分支 · release').isVisible());
  assert.equal(await head.locator('.ref').count(), 1);
  await head.click();
  assert.deepEqual(await frame.locator('dt:text-is("工作树") + dd code').allTextContents(), [
    peer.path,
    current.path,
  ]);
  assert.deepEqual(await frame.locator('dt:text-is("分支") + dd code').allTextContents(), [
    'main',
    'release',
  ]);
  await toggle.press('Space');
  assert.equal(await toggle.getAttribute('aria-expanded'), 'true');
  const row = (path) => directory.getByTitle(path, { exact: true });
  assert.ok(await row(current.path).getByText('current/Palboo', { exact: true }).isVisible());
  assert.ok(await row(peer.path).getByText('review/Palboo', { exact: true }).isVisible());
  assert.ok(await row(peer.path).getByText('同一提交').isVisible());
  assert.ok(await row(old.path).getByText('领先 7 · 落后 13').isVisible());
  assert.equal(await row(old.path).evaluate((n) => n.closest('button')), null);
  assert.ok(await row('/unknown').getByText('关系未知').isVisible());
  assert.ok(await row('/partial').getByText('领先 0 · 落后 未知').isVisible());
  assert.ok(await row(linked.path).getByText('游离 HEAD · side').isVisible());
  assert.equal(await directory.locator('li').count(), 6);
  assert.ok(
    await directory.evaluate((n) => n.clientHeight >= 36 && n.scrollHeight > n.clientHeight),
  );
  await row(linked.path).focus();
  await page.evaluate((s) => view.update(s, { locale: 'en' }), data);
  const englishDirectory = frame.getByRole('list', { name: 'Worktrees' });
  const englishRow = englishDirectory.getByTitle(linked.path, { exact: true });
  assert.ok(await englishRow.evaluate((n) => n === n.getRootNode().activeElement));
  assert.ok(await englishRow.getByText('Ahead 2 · Behind 1').isVisible());
  await englishRow.press('Enter');
  assert.equal(await englishDirectory.count(), 0);
  const side = frame.locator('[data-commit="side"]');
  assert.ok(
    await side.evaluate((n) => {
      const log = n.closest('.log').getBoundingClientRect(),
        row = n.getBoundingClientRect();
      return (
        n === n.getRootNode().activeElement &&
        row.top >= log.top - 1 &&
        row.bottom <= log.bottom + 1
      );
    }),
  );
  const englishToggle = frame.getByRole('button', { name: 'Worktrees · Palboo · main' });
  await englishToggle.press('Space');
  await englishDirectory.getByTitle(peer.path).press('Escape');
  assert.ok(await englishToggle.evaluate((n) => n === n.getRootNode().activeElement));
  assert.equal(await page.evaluate(() => count.escape), 0);
  await englishToggle.click();
  await page.evaluate((s) => view.update(s), { ...data, worktrees: [current] });
  assert.equal(await englishToggle.count(), 0);
  assert.equal(await englishDirectory.count(), 0);
});

test('secondary pages restore their entry point and ignore superseded file reads', async (t) => {
  const { page, frame } = await mount(t);
  await page.evaluate((snapshot) => {
    view.destroy();
    window.pages = [];
    window.reads = [];
    window.view = historyModule.mountGitHistory(container, snapshot, {
      locale: 'en',
      onPageChange: (page) => pages.push(page),
      onRefresh: () => {},
      onFiles: (id, signal) => new Promise((resolve) => reads.push({ id, signal, resolve })),
      onCompare: async (base, other) => ({
        status: 'ready',
        baseOnly: [{ id: base, subject: 'Merged into main' }],
        otherOnly: [{ id: other, subject: 'Only on the feature branch' }],
        baseMore: false,
        otherMore: true,
      }),
    });
  }, sample);
  const current = frame.locator('[data-commit=merge]');
  const side = frame.locator('[data-commit=side]');
  await current.click();
  assert.ok(await frame.locator('.log').isHidden());
  assert.ok(await frame.locator('.context').isHidden());
  assert.equal(await frame.locator('.detail [data-action=back]').count(), 0);
  assert.ok(await frame.getByRole('heading', { name: subject }).isVisible());
  await page.evaluate(() => view.back());
  assert.ok(await current.evaluate((n) => n.getRootNode().activeElement === n));
  assert.equal(await page.evaluate(() => reads[0].signal.aborted), true);
  await side.press('Enter');
  await page.evaluate((s) => view.update(s), sample);
  assert.deepEqual(await page.evaluate(() => reads.map((r) => r.id)), ['merge', 'side']);
  await page.evaluate(() => {
    reads[1].resolve({
      status: 'ready',
      files: [{ path: 'assets/image.bin', added: null, deleted: null }],
      truncated: false,
    });
    reads[0].resolve({
      status: 'ready',
      files: [{ path: 'stale.md', added: 1, deleted: 0 }],
      truncated: false,
    });
  });
  await frame.getByText('Binary file', { exact: true }).waitFor();
  assert.equal(await frame.getByText('stale.md', { exact: true }).count(), 0);
  await page.evaluate(() => {
    void view.refresh();
  });
  await page.evaluate(() =>
    reads[2].resolve({
      status: 'ready',
      files: [{ path: 'src/sidebar.js', added: 4, deleted: 1 }],
      truncated: false,
    }),
  );
  await frame.getByText('src/sidebar.js', { exact: true }).waitFor();
  assert.match(await frame.locator('.file-stats').textContent(), /\+4\s+−1/);
  await frame.locator('.detail').press('Escape');
  assert.ok(await side.evaluate((n) => n.getRootNode().activeElement === n));
  await frame.locator('[data-action=trees]').click();
  const compare = frame.locator('[data-compare]');
  await compare.press('Enter');
  await frame.getByText('Only on the feature branch', { exact: true }).waitFor();
  assert.ok(await frame.getByRole('heading', { name: 'Only in main' }).isVisible());
  assert.ok(await frame.getByText('Run git log --left-right').isVisible());
  assert.ok(await frame.locator('.log').isHidden());
  await page.evaluate(() => view.back());
  assert.ok(await compare.evaluate((n) => n.getRootNode().activeElement === n));
  assert.deepEqual(await page.evaluate(() => pages), [
    'list',
    'detail',
    'list',
    'detail',
    'list',
    'compare',
    'list',
  ]);
});

async function checkPendingScrollDuringLayout(page) {
  const { outputFiles } = await build({
    stdin: {
      resolveDir: process.cwd(),
      contents: [
        "export { mountFeature } from './ui/surfaces/workspace/mount.tsx';",
        "export { installFeatureLayout } from './ui/surfaces/workspace/layout.js';",
      ].join('\n'),
    },
    bundle: true,
    format: 'iife',
    globalName: 'gitLayout',
    loader: { '.css': 'text' },
    write: false,
  });
  await page.setContent(
    '<div id="layout" class="csw-workbench" style="width:600px;height:260px"></div>',
  );
  await page.addScriptTag({ content: outputFiles[0].text });
  await page.evaluate((snapshot) => {
    const root = document.querySelector('#layout');
    const layout = gitLayout.installFeatureLayout(root, {
      save: async () => {},
      error: (e) => {
        throw e;
      },
    });
    const git = { id: 'git-history', open: true, placement: 'sidebar', owner: 'source' };
    const node = document.createElement('div');
    node.style.height = '220px';
    const files = Array.from({ length: 60 }, (_, i) => ({
      path: 'fixture-' + i,
      added: 1,
      deleted: 0,
    }));
    const request = async ({ op, data }) => {
      if (op !== 'read') return {};
      if (data?.op === 'files') return { status: 'ready', files };
      if (data) return snapshot;
      return { status: 'ready', chatIdentity: { hostId: 'local', threadId: 'fixture' } };
    };
    const mount = gitLayout.mountFeature(node, git, git.owner, git.placement, request, () => {});
    const items = [
      { ...git, node, mount, active: true },
      { id: 'prompts', node: document.createElement('div'), active: true },
    ];
    const groups = items.map(({ id }) => ({ ids: [id], active: id, weight: 1 }));
    window.showGit = (shown) =>
      layout.update(items, 'sidebar', {
        axis: 'vertical',
        groups,
        visible: shown ? items.map((i) => i.id) : ['prompts'],
      });
    showGit(true);
  }, sample);
  await page.locator('[data-commit="merge"]').click();
  const region = page.locator('.detail');
  await region.getByText('fixture-59', { exact: true }).waitFor();
  for (const [prior, intended] of [
    [0, 180],
    [180, 0],
  ]) {
    const observed = await region.evaluate(
      async (node, [prior, intended]) => {
        // Deliver the old position's event. The user's next scroll and the real layout
        // change then happen in a single task, before Chromium can dispatch another event.
        node.scrollTop = prior;
        await new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)));
        node.scrollTop = intended;
        const source = node.scrollTop;
        showGit(false);
        const parkedHeight = node.clientHeight;
        showGit(true);
        await new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)));
        return { source, parkedHeight, restored: node.scrollTop, connected: node.isConnected };
      },
      [prior, intended],
    );
    assert.deepEqual(observed, {
      source: intended,
      parkedHeight: 0,
      restored: intended,
      connected: true,
    });
  }
}

test('a moved Git detail keeps the source reading across visibility, file delivery and layout changes', async (t) => {
  const { page } = await mount(t);
  // A development reload evaluates the bundle again in an already registered document.
  await page.addScriptTag({ content: bundle });
  const results = await page.evaluate(async (snapshot) => {
    const files = Array.from({ length: 60 }, (_, i) => ({
      path: 'file-' + i,
      added: 1,
      deleted: 0,
    }));
    const response = { status: 'ready', files };
    const frames = () =>
      new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(done)));
    const doc = container.ownerDocument;
    const box = doc.getElementById('box');
    const detail = () => container.firstElementChild.shadowRoot.querySelector('.detail');
    const results = [];
    for (const offset of [180, 0]) {
      view.destroy();
      view = historyModule.mountGitHistory(container, snapshot, {
        onPageChange() {},
        onFiles: async () => response,
      });
      container.firstElementChild.shadowRoot.querySelector('[data-commit="merge"]').click();
      await frames();
      detail().scrollTop = offset;
      const reading = view.captureReading();
      for (const dataFirst of [false, true]) {
        for (const layout of ['unchanged', 'reparent', 'park', 'resize', 'reflow']) {
          view.destroy();
          container.style.display = 'none';
          if (layout === 'resize') box.style.height = '2300px';
          if (layout === 'reflow') box.style.width = '410px';
          let deliver;
          view = historyModule.mountGitHistory(container, snapshot, {
            reading,
            onPageChange() {},
            onFiles: () =>
              new Promise((resolve) => {
                deliver = resolve;
              }),
          });
          if (dataFirst) deliver(response);
          else container.style.removeProperty('display');
          await frames();
          if (dataFirst) container.style.removeProperty('display');
          else deliver(response);
          await frames();

          const parent = container.parentElement;
          const before = {
            height: detail().clientHeight,
            width: detail().clientWidth,
            maximum: detail().scrollHeight - detail().clientHeight,
          };
          let parkedHeight;
          if (layout === 'reparent' || layout === 'reflow') parent.append(container);
          if (layout === 'reflow') box.style.width = '122px';
          if (layout === 'park') {
            const parking = doc.createElement('div');
            parking.hidden = true;
            parent.append(parking);
            parking.append(container);
            await frames();
            parkedHeight = detail().clientHeight;
            parent.append(container);
            parking.remove();
          }
          if (layout === 'resize') box.style.removeProperty('height');
          await frames();
          const restored = detail().scrollTop;
          const captured = view.captureReading().detailTop;
          const maximum = detail().scrollHeight - detail().clientHeight;
          const height = detail().clientHeight;
          const manual = offset === 0 ? 60 : 0;
          detail().scrollTop = manual;
          await frames();
          parent.append(container);
          await frames();
          results.push({
            offset,
            dataFirst,
            layout,
            source: reading.detailTop,
            commit: view.captureReading().commit,
            before,
            parkedHeight,
            restored,
            captured,
            height,
            width: detail().clientWidth,
            maximum,
            manual,
            final: detail().scrollTop,
            finalReading: view.captureReading().detailTop,
          });
          if (layout === 'reflow') box.style.removeProperty('width');
        }
      }
    }
    return results;
  }, sample);
  for (const row of results) {
    const label = JSON.stringify(row);
    assert.equal(row.commit, 'merge', label);
    assert.equal(row.source, row.offset, label);
    assert.ok(row.maximum >= 180, label);
    if (row.layout === 'reparent') assert.equal(row.before.height, row.height, label);
    if (row.layout === 'reflow') {
      assert.ok(row.width < row.before.width && row.maximum > row.before.maximum, label);
    }
    if (row.layout === 'park') assert.equal(row.parkedHeight, 0, label);
    if (row.layout === 'resize') assert.equal(row.before.maximum, 0, label);
    assert.equal(row.restored, row.offset, label);
    assert.equal(row.captured, row.offset, label);
    assert.equal(row.final, row.manual, label);
    assert.equal(row.finalReading, row.manual, label);
  }
  await checkPendingScrollDuringLayout(page);
});
