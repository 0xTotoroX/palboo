/* [INPUT]: Real suggestion view with synthetic projections and commands.
 * [OUTPUT]: Host-accented progress rings, empty success, failed regeneration, and read-only suggestions bound to their source.
 * [POS]: Isolated browser; no host or generation service. */
import test from 'node:test';
import assert from 'node:assert/strict';
import { build } from 'esbuild';
import { readFile } from 'node:fs/promises';
import { chromium } from 'playwright';

test('regeneration preserves readable suggestions for the same answer only', async (t) => {
  const bundle = await build({
    stdin: {
      resolveDir: process.cwd(),
      contents: `import {createNextView} from './ui/features/next/view.js';
        import {outlineHtml} from './ui/features/outline/view.js';
        import {surfaceStyle} from './ui/surfaces/theme/appearance';
        window.applyAccent = (accent) => {
          const colors = surfaceStyle({surface:{theme:'black'},colors:{accent}});
          for(const key of ['--host-accent','--accent','--ink'])
            document.body.style.setProperty(key,colors[key]);
        };
        window.pendingOutline = outlineHtml({outlineStatus:'pending',outlineItems:[]});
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
  await page.setContent(
    '<section class="feature-view" style="position:relative; height:100vh"><div id="root"></div></section>',
  );
  await page.addScriptTag({ content: bundle.outputFiles[0].text });
  const status = page.getByRole('status');
  await status.filter({ hasText: '点「生成建议」获取下一步。' }).waitFor();
  await page.evaluate(() => render({ scanBusy: true }));
  assert.equal(await status.count(), 0);
  await page.evaluate(() => render({ bridgeStatus: 'pending' }));
  const loading = page.getByRole('status', { name: '正在生成建议' });
  await loading.locator('.csw-progress-ring').waitFor({ state: 'attached' });
  assert.equal((await loading.textContent()).trim(), '');
  await page.addStyleTag({ content: await readFile('ui/features/content.css', 'utf8') });
  await page.evaluate(() => {
    document.body.style.setProperty('--csw-accent', 'var(--accent)');
    document.body.style.setProperty('--csw-text', 'var(--ink)');
    document.body.insertAdjacentHTML('beforeend', window.pendingOutline);
  });
  for (const accent of ['rgb(166, 125, 242)', 'rgb(26, 135, 220)']) {
    await page.evaluate((color) => window.applyAccent(color), accent);
    assert.equal(
      await loading
        .locator('.csw-progress-ring')
        .evaluate((node) => getComputedStyle(node).borderTopColor),
      accent,
    );
    assert.equal(
      await page
        .locator('.csw-outline-progress-arc path')
        .evaluate((node) => getComputedStyle(node).stroke),
      accent,
    );
  }
  await page.evaluate(() => document.querySelector('.csw-progress[data-kind=outline]').remove());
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
  assert.equal(await status.count(), 0);
  const old = page.getByRole('button', { name: '旧建议二', exact: true });
  assert.equal(await old.getAttribute('aria-disabled'), 'true');
  await old.focus();
  await page.keyboard.press('Enter');
  assert.equal(await page.locator('.csw-prompt-preview-body').textContent(), '旧建议二完整正文');
  await page.evaluate(() => render({ bridgeStatus: 'failed', bridgeError: 'HTTP 503' }));
  const floating = page.locator('.feature-view > .palboo-feedback-center .palboo-feedback');
  const retry = floating
    .getByRole('status')
    .filter({ hasText: '生成失败，请稍后点「生成建议」重试。' });
  await retry.waitFor();
  assert.equal(await page.locator('#root').getByText('生成失败', { exact: false }).count(), 0);
  await floating.locator('.palboo-feedback-dismiss').click();
  await page.evaluate(() => render());
  assert.equal(await floating.count(), 0);
  await page.evaluate(() => {
    render({ bridgeStatus: 'pending' });
    render({ bridgeStatus: 'failed' });
  });
  await retry.waitFor();
  await page.evaluate(() => render({ bridgeError: 'HTTP 429' }));
  await retry.waitFor();
  assert.equal(await status.count(), 1);
  assert.equal(await old.count(), 1);
  assert.deepEqual(await page.evaluate(() => commands), []);
  await page.evaluate(() => render({ context: { ...snapshot.context, sessionId: 'another' } }));
  assert.equal(await old.count(), 0);
  await page.evaluate(() => render({ bridgeStatus: 'ok', bridgeError: '' }));
  await status.filter({ hasText: '暂无建议' }).waitFor();
  await page.evaluate(() => {
    setLocale('en');
    render({ bridgeStatus: 'manual-ready' });
  });
  await status.filter({ hasText: 'Select Generate Suggestions to get next steps.' }).waitFor();
});
