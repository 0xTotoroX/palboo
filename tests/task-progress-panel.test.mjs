/* [INPUT]: Shared workbench mount, synthetic runs and isolated owner transport.
 * [OUTPUT]: Seven-step activity window, legacy response filtering, draft handoff and guarded edits on every placement. */
import test from 'node:test';
import assert from 'node:assert/strict';
import { build } from 'esbuild';
import { chromium } from 'playwright';
import { readFile } from 'node:fs/promises';
import { resolve } from 'node:path';

let bundle;
let browser;
test.before(async () => {
  const { outputFiles } = await build({
    stdin: {
      resolveDir: process.cwd(),
      loader: 'jsx',
      contents: `
        import {createRoot} from 'react-dom/client';
        import {mountFeature} from './ui/surfaces/workspace/mount';
        import {setLocale, registerMessages} from './ui/shared/i18n.js';
        import {FeatureContentExample} from './ui/website/feature-context';
        import en from './ui/website/locales/en.js';
        registerMessages(en);
        window.mountExample = () => createRoot(document.querySelector('main')).render(
          <FeatureContentExample id="task-progress" form={null} active />
        );
        Object.assign(window,{mountFeature,setLocale});
      `,
    },
    bundle: true,
    write: false,
    jsx: 'automatic',
    define: { 'process.env.NODE_ENV': '"production"', PALBOO_DEVELOPMENT: 'false' },
    plugins: [
      {
        name: 'surface-styles',
        setup(builder) {
          builder.onResolve({ filter: /\.css\?inline$/ }, (a) => ({
            namespace: 'inline',
            path: resolve(a.resolveDir, a.path.split('?')[0]),
          }));
          builder.onLoad({ filter: /.*/, namespace: 'inline' }, async (a) => ({
            contents: await readFile(a.path, 'utf8'),
            loader: 'text',
          }));
        },
      },
    ],
  });
  bundle = outputFiles[0].text;
  browser = await chromium.launch({
    headless: true,
    executablePath: process.env.PALBOO_CHROME_BIN || undefined,
  });
});
test.after(() => browser?.close());

test('progress panels edit the same run on each placement with the ordinary checklist closed', async (t) => {
  const page = await browser.newPage({
    viewport: { width: 320, height: 390 },
    locale: 'zh-CN',
    reducedMotion: 'reduce',
  });
  t.after(() => page.close());
  await page.setContent('<main style="width:295px;height:310px"></main>');
  await page.addScriptTag({ content: bundle });
  await page.evaluate(() => {
    const module = {
      id: 'check',
      title: '核对',
      status: 'running',
      owner: '审阅员',
      step: '复核',
      changes: [
        { reason: '初次抽样', step: '抽查两份' },
        { reason: '范围变化', step: '复核' },
      ],
      next: { title: '再读一份', deferred: false, edited: false },
    };
    const run = {
      runId: 'r1',
      threadId: 't',
      goal: '发布验收',
      summary: '',
      completed: false,
      archived: false,
      modules: [
        module,
        { ...module, id: 'index', title: '索引', changes: [], next: null },
        { ...module, id: 'sample', title: '抽样', changes: [], next: null },
      ],
    };
    window.progress = {
      scope: 'fixture-project',
      revision: 8,
      runs: [
        run,
        ...Array.from({ length: 8 }, (_, i) => ({
          ...structuredClone(run),
          runId: 'past-' + i,
          goal: '旧任务 ' + i,
          archived: i < 4,
          completed: i >= 4,
        })),
      ],
    };
    window.calls = [];
    window.start = (placement, view = {}) => {
      window.surface?.dispose();
      const node = document.createElement('div');
      document.querySelector('main').replaceChildren(node);
      const entry = {
        id: 'task-progress',
        placement,
        owner: placement,
        open: true,
        size: [320, 310],
        view,
        reveal: 1,
        pending: null,
      };
      window.surface = window.mountFeature(
        node,
        entry,
        entry.owner,
        placement,
        async (input) => {
          if (input.id !== entry.id || input.owner !== entry.owner) throw Error('Wrong owner');
          if (input.op === 'read') return structuredClone(window.progress);
          if (input.op === 'save') {
            window.savedView = structuredClone(input.view);
            return {};
          }
          if (input.op !== 'action') throw Error('Unexpected operation');
          window.calls.push(input.data);
          const { revision, runId, moduleId, action, guidance, deferred } = input.data;
          if (
            action !== 'set-guidance' ||
            input.data.scope !== window.progress.scope ||
            runId !== run.runId ||
            moduleId !== module.id ||
            revision !== window.progress.revision
          )
            throw Error('Unexpected command');
          if (window.fail) throw Error('保存失败');
          module.next = { title: guidance, edited: true, deferred };
          window.progress.revision++;
          return structuredClone(window.progress);
        },
        () => {},
      );
    };
  });
  for (const placement of ['sidebar', 'overlay', 'desktop', 'edge']) {
    await page.evaluate((p) => window.start(p), placement);
    const run = page.getByRole('region', { name: '发布验收' });
    await run.getByRole('heading', { name: /发布验收.*已完成 0 \/ 3 步/ }).waitFor();
    assert.equal(await run.getByRole('listitem').count(), 3);
    assert.equal(await run.getByRole('img', { name: '运行中' }).count(), 3);
    assert.equal(await page.getByRole('region').count(), 1);
    assert.equal(await page.getByRole('button').count(), 3);
    assert.equal(await page.getByText(/旧任务/).count(), 0);
    for (const item of await run.getByRole('listitem').all()) {
      const box = await item.boundingBox();
      assert.ok(box.width <= 295 && box.height <= 32);
    }
    assert.equal(await run.getByText('审阅员').count(), 0);
    assert.equal(await run.getByText('范围变化').count(), 0);
    assert.equal(await run.getByText('下一步计划').count(), 0);
    await run.getByRole('button', { name: /核对/ }).press('Space');
    await run.getByText('审阅员').waitFor();
    await run.getByText('初次抽样').waitFor();
    await run.getByRole('button', { name: '暂缓计划' }).click();
    await run.getByRole('button', { name: '恢复计划' }).click();
    await run.getByRole('button', { name: '修改下一步' }).click();
    await run.getByRole('textbox').fill(placement);
    await run.getByRole('textbox').press('Enter');
    await run.getByRole('button', { name: '修改下一步' }).waitFor();
  }
  const data = await page.evaluate(() => window.calls);
  assert.equal(data.length, 12);
  assert.deepEqual(
    data.map((x) => x.revision),
    Array.from({ length: 12 }, (_, i) => 8 + i),
  );
  assert.deepEqual(data.at(-1), {
    action: 'set-guidance',
    scope: 'fixture-project',
    revision: 19,
    runId: 'r1',
    moduleId: 'check',
    guidance: 'edge',
    deferred: false,
  });
  const run = page.getByRole('region', { name: '发布验收' });
  await run.getByRole('button', { name: '修改下一步' }).click();
  await run.getByRole('textbox').fill('保留草稿');
  // Closing a module retains its draft without moving focus into the restored input.
  await run.getByRole('button', { name: /核对/ }).click();
  await run.getByRole('button', { name: /核对/ }).click();
  assert.equal(await run.getByRole('textbox').inputValue(), '保留草稿');
  assert.equal(
    await run
      .getByRole('button', { name: /核对/ })
      .evaluate((el) => el.getRootNode().activeElement === el),
    true,
  );
  const view = await page.evaluate(async () => {
    await window.__buddyFeatureFlush();
    return window.savedView;
  });
  await page.evaluate((saved) => window.start('desktop', saved), view);
  await run.getByRole('textbox').waitFor();
  assert.equal(await run.getByRole('textbox').inputValue(), '保留草稿');
  await page.evaluate(() => (window.fail = true));
  const feedback = page.locator(
    '.feature-view[data-feature="task-progress"] > .palboo-feedback-center',
  );
  const saveFailure = feedback.locator('.palboo-feedback').filter({
    has: page.getByRole('alert').filter({ hasText: '无法确认保存结果。请先核对当前计划。' }),
  });
  await run.getByRole('textbox').press('Enter');
  await saveFailure.waitFor();
  await saveFailure.locator('.palboo-feedback-dismiss').click();
  await saveFailure.waitFor({ state: 'detached' });
  assert.equal(await page.evaluate(() => window.calls.length), 13);
  assert.equal(await run.getByRole('textbox').inputValue(), '保留草稿');
  await run.getByRole('textbox').press('Enter');
  await saveFailure.waitFor();
  assert.equal(await run.getByRole('textbox').inputValue(), '保留草稿');
  await page.evaluate(() => {
    window.progress.runs[0].modules[0].next.title = '其他窗口已更新';
    window.progress.revision++;
    window.dispatchEvent(new Event('focus'));
  });
  const conflict = feedback
    .locator('.palboo-feedback')
    .filter({ hasText: '计划已更新。请先核对上方计划。' });
  await conflict.getByRole('alert').waitFor();
  assert.equal(await conflict.locator('.palboo-feedback-dismiss').count(), 0);
  assert.equal(await run.getByRole('button', { name: '保存', exact: true }).isDisabled(), true);
  await conflict.getByRole('button', { name: '继续编辑草稿' }).click();
  await conflict.waitFor({ state: 'detached' });
  assert.equal(await run.getByRole('textbox').inputValue(), '保留草稿');
  assert.equal(await run.getByRole('button', { name: '保存', exact: true }).isEnabled(), true);
  await run.getByRole('textbox').press('Escape');
  await run.getByRole('button', { name: '修改下一步' }).waitFor();
  // An old surface has module records but no run/history disclosure fields.
  await page.evaluate((saved) => window.start('overlay', { progress: saved.progress }), view);
  await run.getByRole('textbox').waitFor();
  assert.equal(await run.getByRole('textbox').inputValue(), '保留草稿');
  assert.equal(await page.getByText(/旧任务/).count(), 0);
  await page.evaluate(() => {
    const first = window.progress.runs[0];
    first.modules[1].status = 'blocked';
    window.progress.runs.push({
      ...structuredClone(first),
      runId: 'r-other',
      goal: '另一个活动目标',
    });
    window.start('sidebar');
  });
  const blocked = run.getByRole('button', { name: /发布验收/ });
  await blocked.getByRole('img', { name: '受阻' }).waitFor();
  assert.equal(await blocked.getAttribute('aria-expanded'), 'false');
  assert.equal(await page.getByRole('list').count(), 0);
  assert.equal(await page.getByRole('region').count(), 2);
  await blocked.press('Enter');
  await run.getByRole('listitem').nth(1).getByRole('img', { name: '受阻' }).waitFor();
  const other = page.getByRole('region', { name: '另一个活动目标' });
  assert.equal(await other.getByRole('list').count(), 0);
  await run.getByRole('button', { name: /核对/ }).click();
  await run.getByRole('button', { name: '修改下一步' }).click();
  await run.getByRole('textbox').fill('多任务草稿');
  await blocked.click();
  await blocked.click();
  assert.equal(await run.getByRole('textbox').inputValue(), '多任务草稿');

  await other.getByRole('button', { name: /另一个活动目标/ }).click();
  await other.getByRole('button', { name: /核对/ }).click();
  await other.getByRole('button', { name: '修改下一步' }).click();
  await other.getByRole('textbox').fill('收尾后移除的草稿');
  const flush = () =>
    page.evaluate(async () => {
      await window.__buddyFeatureFlush();
      return window.savedView;
    });
  assert.ok((await flush()).progress.some((item) => item.draft?.title === '收尾后移除的草稿'));
  await page.evaluate(() => {
    window.progress.runs = window.progress.runs.filter((item) => item.runId !== 'r-other');
    window.progress.revision++;
  });
  await other.waitFor({ state: 'detached' });
  const afterFinish = await flush();
  assert.ok(!afterFinish.progress.some((item) => item.runId === 'r-other'));
  assert.ok(!JSON.stringify(afterFinish).includes('收尾后移除的草稿'));
  assert.ok(afterFinish.progress.some((item) => item.draft?.title === '多任务草稿'));
  await page.evaluate((saved) => window.start('desktop', saved), afterFinish);
  assert.equal(await run.getByRole('textbox').inputValue(), '多任务草稿');

  // A blocked step has priority even when an earlier module is still running.
  await page.evaluate(() => {
    const active = window.progress.runs[0];
    window.progress.runs = [active];
    active.modules = Array.from({ length: 15 }, (_, i) => ({
      ...active.modules[0],
      id: 'step-' + i,
      title: '步骤 ' + (i + 1),
      status: i === 8 ? 'blocked' : i === 1 || i === 7 ? 'running' : i < 7 ? 'done' : 'pending',
      step: '当前说明',
      changes: [],
      next: null,
    }));
    window.setLocale('en', 'en');
    window.dispatchEvent(new Event('focus'));
  });
  await run.getByRole('heading', { name: /6 of 15 steps completed/ }).waitFor();
  const rows = run.getByRole('listitem');
  assert.equal(await rows.count(), 7);
  await rows.nth(0).getByText('步骤 6', { exact: true }).waitFor();
  await rows.nth(3).getByRole('img', { name: 'Blocked' }).waitFor();
  await rows.nth(2).getByRole('img', { name: 'Running' }).waitFor();
  await run.getByRole('button', { name: 'Earlier steps (5)' }).press('Space');
  await rows.nth(0).getByText('步骤 1', { exact: true }).waitFor();
  await rows.nth(0).getByRole('img', { name: 'Completed' }).waitFor();
  const stepList = run.getByRole('list');
  assert.equal(await stepList.evaluate((el) => el.getRootNode().activeElement === el), true);
  const leftView = await page.evaluate(async () => {
    await window.__buddyFeatureFlush();
    return window.savedView;
  });
  await page.evaluate((saved) => window.start('overlay', saved), leftView);
  await rows.nth(0).getByText('步骤 1', { exact: true }).waitFor();
  await run.getByRole('button', { name: 'More steps (8)' }).click();
  await rows.nth(0).getByText('步骤 8', { exact: true }).waitFor();
  await run.getByRole('button', { name: 'More steps (1)' }).click();
  await rows.nth(6).getByText('步骤 15', { exact: true }).waitFor();
  assert.equal(await rows.count(), 7);
  await page.evaluate(() => {
    // All modules may finish before the run-level flag is observed.
    window.progress.runs[0].modules.forEach((m) => (m.status = 'done'));
    window.dispatchEvent(new Event('focus'));
  });
  await page.getByText('No active long tasks').waitFor();
  assert.equal(await page.getByRole('button').count(), 0);
  await page.evaluate(() => {
    const run = window.progress.runs[0];
    run.modules[0].status = 'running';
    run.archived = true;
    window.progress.runs.push({
      ...structuredClone(run),
      runId: 'completed',
      archived: false,
      completed: true,
    });
    window.start('sidebar', {
      progressDisclosure: { historyOpen: true, expandedRuns: ['r1', 'completed'] },
    });
  });
  await page.getByText('No active long tasks').waitFor();
  assert.equal(await page.getByRole('region').count(), 0);
  await page.evaluate(() => {
    window.progress.runs = [];
    window.setLocale('zh-CN', 'zh-CN');
    window.dispatchEvent(new Event('focus'));
  });
  await page.getByText('暂无进行中的长任务').waitFor();
  assert.equal(
    await page.evaluate(() => window.calls.length),
    14,
    'browsing and completion never write to the progress service',
  );
});

test('built-in example uses the 18px checklist icon and edits its own sample without a service', async (t) => {
  const page = await browser.newPage({ locale: 'en', viewport: { width: 640, height: 520 } });
  t.after(() => page.close());
  const requests = [];
  page.on('request', (req) => requests.push(req.url()));
  await page.setContent('<main></main>');
  await page.addScriptTag({ content: bundle });
  await page.evaluate(() => {
    window.setLocale('en', 'en');
    window.mountExample();
  });
  const run = page.getByRole('region', { name: 'Portfolio plan', exact: true });
  await run.getByRole('heading', { name: /1 of 3 steps completed/ }).waitFor();
  assert.equal(await run.getByRole('listitem').count(), 3);
  for (const name of ['Completed', 'Running', 'Blocked'])
    await run.getByRole('img', { name, exact: true }).waitFor();
  const icon = page.locator('.preview-feature-icon svg[data-icon="feature-progress"]');
  assert.equal(await icon.locator('rect').count(), 2);
  assert.equal(await icon.locator('circle').count(), 0);
  const box = await icon.boundingBox();
  assert.deepEqual([box.width, box.height], [18, 18]);
  await run.getByRole('button', { name: /Check mobile/ }).press('Enter');
  await run.getByText('The navigation wraps on narrow screens').waitFor();
  await run.getByRole('button', { name: 'Defer plan' }).click();
  await run.getByRole('button', { name: 'Resume plan' }).waitFor();
  assert.equal(requests.length, 0);
});
