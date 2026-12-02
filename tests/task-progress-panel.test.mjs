/* [INPUT]: Shared workbench mount and isolated owner transport.
 * [OUTPUT]: Progress-only editing, stale drafts and read-only history on every placement. */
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
        "import {mountFeature} from './ui/surfaces/workspace/mount';window.mountFeature=mountFeature;",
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
        owner: '',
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
        modules: [module],
      };
      window.progress = {
        revision: 8,
        runs: [run, { ...structuredClone(run), runId: 'r2', goal: '历史记录', archived: true }],
      };
      window.calls = [];
      window.start = (placement) => {
        window.surface?.dispose();
        const node = document.createElement('div');
        document.querySelector('main').replaceChildren(node);
        const entry = {
          id: 'task-progress',
          placement,
          owner: placement,
          open: true,
          size: [320, 310],
          view: {},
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
            if (input.op === 'save') return {};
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
      await run.getByRole('button', { name: /核对/ }).click();
      await run.getByText('初次抽样').waitFor();
      await run.getByRole('button', { name: '暂缓计划' }).click();
      await run.getByRole('button', { name: '恢复计划' }).click();
      await run.getByRole('button', { name: '修改下一步' }).click();
      await run.getByRole('textbox').fill(placement);
      await run.getByRole('textbox').press('Enter');
      await run.getByRole('button', { name: '修改下一步' }).waitFor();
      const history = page.getByRole('region', { name: '历史记录' });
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
    await page.evaluate(() => {
      window.progress.runs = [];
      window.dispatchEvent(new Event('focus'));
    });
    await page.getByText('暂无长任务进度').waitFor();
  } finally {
    await browser.close();
  }
});
