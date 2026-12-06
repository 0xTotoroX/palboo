/* [INPUT]: Real suggestion view with synthetic projections and commands.
 * [OUTPUT]: Waiting, empty success, failed regeneration, and read-only suggestions bound to their source.
 * [POS]: Isolated browser; no host or generation service. */
import test from 'node:test';
import assert from 'node:assert/strict';
import { build } from 'esbuild';
import { chromium } from 'playwright';

test('regeneration preserves readable suggestions for the same answer only', async (t) => {
  const bundle = await build({
    stdin: {
      resolveDir: process.cwd(),
      contents: `import {createNextView} from './ui/features/next/view.js';
        import {setLocale} from './ui/shared/i18n.js';
        window.setLocale = setLocale;
        window.commands = [];
        window.snapshot = {
          instanceId:'fixture', answerHash:'answer-hash', promptToken:'empty',
          context:{sessionId:'one', assistantMessageId:'reply'},
          settings:{generationMode:'manual', generationRevision:1},
          prompts:[], bridgeStatus:'manual-ready', scanStatus:'ready',
        };
        const root = document.querySelector('#root'), reading = {};
        const view = createNextView({
          read:()=>window.snapshot, includeQuickPrompts:false, reading,
          command:(...args)=>window.commands.push(args),
        });
        window.render = (patch={}) => {
          Object.assign(window.snapshot, patch);
          view.clear();
          root.innerHTML = view.html();
          view.bind(root);
        };
        render();`,
    },
    bundle: true,
    write: false,
  });
  const browser = await chromium.launch();
  t.after(() => browser.close());
  const page = await browser.newPage({ viewport: { width: 240, height: 280 } });
  await page.setContent('<div id="root"></div>');
  await page.addScriptTag({ content: bundle.outputFiles[0].text });
  const status = page.getByRole('status');
  await status.filter({ hasText: '点击刷新生成建议' }).waitFor();
  await page.evaluate(() => render({ scanBusy: true }));
  await status.filter({ hasText: '等待回答完成' }).waitFor();
  await page.evaluate(() => {
    render({
      scanBusy: false,
      bridgeStatus: 'ok',
      promptToken: 'suggestions',
      prompts: [
        { label: '旧建议一', prompt: '旧建议一正文' },
        { label: '旧建议二', prompt: '旧建议二完整正文' },
      ],
    });
    render({ bridgeStatus: 'pending', prompts: [], promptToken: 'empty' });
  });
  await status.filter({ hasText: '正在生成建议' }).waitFor();
  const old = page.getByRole('button', { name: '旧建议二', exact: true });
  assert.equal(await old.getAttribute('aria-disabled'), 'true');
  await old.focus();
  await page.keyboard.press('Enter');
  assert.equal(await page.locator('.csw-prompt-preview-body').textContent(), '旧建议二完整正文');
  await page.evaluate(() => render({ bridgeStatus: 'failed', bridgeError: 'HTTP 503' }));
  await status.filter({ hasText: '服务暂时不可用，稍后重试' }).waitFor();
  assert.equal(await status.count(), 1);
  assert.equal(await old.count(), 1);
  assert.deepEqual(await page.evaluate(() => commands), []);
  await page.evaluate(() => render({ context: { ...snapshot.context, sessionId: 'another' } }));
  assert.equal(await old.count(), 0);
  await page.evaluate(() => render({ bridgeStatus: 'ok', bridgeError: '' }));
  await status.filter({ hasText: '本轮没有合适的建议。' }).waitFor();
  await page.evaluate(() => {
    setLocale('en');
    render({ bridgeStatus: 'manual-ready' });
  });
  await status.filter({ hasText: 'Refresh to generate suggestions' }).waitFor();
});
