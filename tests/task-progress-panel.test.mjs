/* [INPUT]: Shared workbench mount, synthetic runs and isolated owner transport.
 * [OUTPUT]: Compact activity, history disclosure, draft handoff and guarded edits on every placement. */
import test from 'node:test';
import assert from 'node:assert/strict';
import { build } from 'esbuild';
import { chromium } from 'playwright';
import { readFile } from 'node:fs/promises';
import { resolve } from 'node:path';

test('progress panels edit the same run on each placement with the ordinary checklist closed', async () => {
  const { outputFiles } = await build({
    stdin: {
      resolveDir: process.cwd(),
      contents:
        "import {mountFeature} from './ui/surfaces/workspace/mount';import {setLocale} from './ui/shared/i18n.js';Object.assign(window,{mountFeature,setLocale});",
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
  const browser = await chromium.launch({
    headless: true,
    executablePath: process.env.PALBOO_CHROME_BIN || undefined,
  });
  try {
    const page = await browser.newPage({
      viewport: { width: 320, height: 390 },
      locale: 'zh-CN',
      reducedMotion: 'reduce',
    });
    await page.setContent('<main style="width:295px;height:310px"></main>');
    await page.addScriptTag({ content: outputFiles[0].text });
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
      const head = run.getByRole('button', { name: /发布验收/ });
      await head.waitFor();
      assert.match(await head.innerText(), /3 个模块进行中/);
      assert.equal(await head.getAttribute('aria-expanded'), 'false');
      assert.equal(await page.getByRole('region').count(), 1);
      assert.equal(await page.getByRole('button').count(), 2);
      const historyButton = page.getByRole('button', { name: '历史任务（8）' });
      assert.equal(await historyButton.getAttribute('aria-expanded'), 'false');
      const summaryBox = await head.boundingBox();
      assert.ok(summaryBox.width <= 295 && summaryBox.height < 48);
      await head.press('Enter');
      assert.equal(await run.getByRole('listitem').count(), 3);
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
      await historyButton.click();
      assert.equal(await page.getByRole('region').count(), 9);
      const history = page.getByRole('region', { name: '旧任务 0' });
      await history.getByRole('button', { name: /旧任务 0/ }).click();
      await history.getByRole('button', { name: /核对/ }).click();
      assert.equal(await history.getByRole('button', { name: '修改下一步' }).isDisabled(), true);
    }
    const data = await page.evaluate(() => window.calls);
    assert.equal(data.length, 12);
    assert.deepEqual(
      data.map((x) => x.revision),
      Array.from({ length: 12 }, (_, i) => 8 + i),
    );
    assert.deepEqual(data.at(-1), {
      action: 'set-guidance',
      revision: 19,
      runId: 'r1',
      moduleId: 'check',
      guidance: 'edge',
      deferred: false,
    });
    const run = page.getByRole('region', { name: '发布验收' });
    await run.getByRole('button', { name: '修改下一步' }).click();
    await run.getByRole('textbox').fill('保留草稿');
    // Closing a run or module keeps its edit and focus intention.
    await run.getByRole('button', { name: /核对/ }).click();
    await run.getByRole('button', { name: /发布验收/ }).click();
    await run.getByRole('button', { name: /发布验收/ }).click();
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
    assert.equal(view.progressDisclosure.historyOpen, true);
    await page.evaluate((saved) => window.start('desktop', saved), view);
    await run.getByRole('textbox').waitFor();
    assert.equal(await run.getByRole('textbox').inputValue(), '保留草稿');
    assert.equal(
      await page
        .getByRole('region', { name: '旧任务 0' })
        .getByRole('button', { name: '修改下一步' })
        .isDisabled(),
      true,
    );
    await page.evaluate(() => (window.fail = true));
    await run.getByRole('textbox').press('Enter');
    await page.getByRole('alert', { name: '' }).filter({ hasText: '保存失败' }).waitFor();
    assert.equal(await run.getByRole('textbox').inputValue(), '保留草稿');
    await page.evaluate(() => {
      window.progress.runs[0].modules[0].next.title = '其他窗口已更新';
      window.progress.revision++;
      window.dispatchEvent(new Event('focus'));
    });
    await run.getByText('计划已更新，请取消后重新编辑。').waitFor();
    assert.equal(await run.getByRole('button', { name: '保存', exact: true }).isDisabled(), true);
    await run.getByRole('textbox').press('Escape');
    await run.getByRole('button', { name: '修改下一步' }).waitFor();
    // An old surface has module records but no run/history disclosure fields.
    await page.evaluate((saved) => window.start('overlay', { progress: saved.progress }), view);
    await run.getByRole('textbox').waitFor();
    assert.equal(await run.getByRole('textbox').inputValue(), '保留草稿');
    assert.equal(
      await page.getByRole('button', { name: '历史任务（8）' }).getAttribute('aria-expanded'),
      'false',
    );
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
    assert.match(await blocked.innerText(), /索引/);
    assert.equal(await page.getByRole('region').count(), 2);
    await page.evaluate(() => {
      window.progress.runs[0].modules[0].status = 'blocked';
      window.dispatchEvent(new Event('focus'));
      window.setLocale('en', 'en');
    });
    await run.getByText('2 modules blocked').waitFor();
    await page.getByRole('button', { name: 'Task history (8)' }).waitFor();
    await page.evaluate(() => {
      window.progress.runs = window.progress.runs.filter((r) => r.archived || r.completed);
      window.dispatchEvent(new Event('focus'));
    });
    await blocked.waitFor({ state: 'detached' });
    assert.equal(await page.getByRole('button').count(), 1);
    const allHistory = page.getByRole('button', { name: 'Task history (8)' });
    await allHistory.press('Enter');
    assert.equal(await page.getByRole('region').count(), 8);
    await page
      .getByRole('region', { name: '旧任务 0' })
      .getByRole('img', { name: 'Archived' })
      .waitFor();
    await page
      .getByRole('region', { name: '旧任务 4' })
      .getByRole('img', { name: 'Completed' })
      .waitFor();
    await page.evaluate(() => window.setLocale('zh-CN', 'zh-CN'));
    await page.evaluate(() => {
      window.progress.runs = [];
      window.dispatchEvent(new Event('focus'));
    });
    await page.getByText('暂无长任务进度').waitFor();
  } finally {
    await browser.close();
  }
});
