/* [INPUT]: Real SitesView and synthetic saved folders/websites.
 * [OUTPUT]: Independent folder launch IDs, search and errors in the existing feature surface.
 * [POS]: Isolated browser; never opens a real website or reader.
 * [PROTOCOL]: Keep tests/AGENTS.md in sync. */
import test from 'node:test';
import assert from 'node:assert/strict';
import { build } from 'esbuild';
import { chromium } from 'playwright';
const compiled = await build({
  stdin: {
    loader: 'tsx',
    resolveDir: process.cwd(),
    contents: `
import {createRoot} from 'react-dom/client';import {SitesView} from './ui/features/sites/view';import {setLocale} from './ui/shared/i18n';setLocale('zh-CN');
import {FeatureView} from './ui/surfaces/workspace/feature-session';
window.opened=[];window.fail=false;window.state={enabled:true,configured:true,folders:[{id:'notes',name:'Notes'},{id:'projects',name:'Projects'}],sites:[{id:'example',name:'Example',url:'https://example.invalid'}]};
window.setLocale=setLocale;
const root=createRoot(document.querySelector('#root'));window.render=()=>root.render(<SitesView state={window.state} open={async id=>{if(window.fail)throw Error(window.fail);window.opened.push(id)}}/>);
window.renderWorkspace=()=>root.render(<FeatureView entry={{id:'sites',owner:'fixture',open:true,placement:'sidebar',view:{}}} owner="fixture" onState={()=>{}} request={async({op})=>{if(op==='action'&&window.fail)throw Error('Synthetic error');return window.state}}/>);
window.render();`,
  },
  bundle: true,
  write: false,
  jsx: 'automatic',
});
test('existing website surface exposes each folder independently and retains search/error behavior', async () => {
  const browser = await chromium.launch({ headless: true });
  try {
    const page = await browser.newPage({ viewport: { width: 260, height: 450 } });
    await page.setContent('<div id="root"></div>');
    await page.addScriptTag({ content: compiled.outputFiles[0].text });
    await page.getByRole('button', { name: 'Notes', exact: true }).click();
    await page.getByRole('button', { name: 'Projects', exact: true }).click();
    assert.deepEqual(await page.evaluate(() => window.opened), ['folder:notes', 'folder:projects']);
    assert.equal(await page.getByRole('searchbox').count(), 0);
    await page.evaluate(() => (window.fail = true));
    await page.getByRole('button', { name: 'Example', exact: true }).click();
    const example = page.getByRole('button', { name: 'Example', exact: true });
    const standalone = page.locator('body > .palboo-feedback-center .palboo-feedback');
    await standalone.getByRole('alert').filter({ hasText: '未能打开，请重试。' }).waitFor();
    for (const reason of [
      '未确认地址已提交，请检查浏览器标签。',
      '未能确认网页已打开，请查看 ChatGPT 的浏览器标签。',
    ]) {
      await page.evaluate((reason) => (window.fail = reason), reason);
      await example.press('Enter');
      await standalone
        .getByRole('alert')
        .filter({ hasText: '请查看 ChatGPT 的浏览器标签' })
        .waitFor();
      await standalone.locator('.palboo-feedback-dismiss').press('Enter');
      await standalone.waitFor({ state: 'detached' });
    }
    await page.evaluate(() => {
      window.setLocale('en');
      window.fail = 'A page is already opening. Try again shortly.';
    });
    await example.click();
    await page
      .getByRole('status')
      .filter({ hasText: 'Try opening this item again in a moment.' })
      .waitFor();
    assert.equal(await page.getByRole('alert').count(), 0);
    await page.evaluate(() => {
      window.setLocale('zh-CN');
      window.fail = false;
      window.state.sites = Array.from({ length: 8 }, (_, i) => ({
        id: 'site' + i,
        name: 'Site ' + i,
        url: 'https://example.invalid',
      }));
      window.render();
    });
    await page.getByRole('searchbox').fill('Projects');
    assert.equal(await page.locator('li').count(), 1);
    await page.getByRole('button', { name: 'Projects', exact: true }).click();
    assert.deepEqual(await page.evaluate(() => window.opened), [
      'folder:notes',
      'folder:projects',
      'folder:projects',
    ]);
    await page.evaluate(() => {
      window.fail = true;
      window.renderWorkspace();
    });
    const notes = page.getByRole('button', { name: 'Notes', exact: true });
    await notes.click();
    const alert = page.getByRole('alert').filter({ hasText: '未能打开，请重试。' });
    await alert.first().waitFor();
    assert.equal(await alert.count(), 1, 'the workbench and list must not report the same error');
    assert.equal(
      await page.locator('.feature-view > .palboo-feedback-center').getByRole('alert').count(),
      1,
    );
    assert.equal(await page.locator('.sites-view').getByRole('alert').count(), 0);
    await page.evaluate(() => (window.fail = false));
    await notes.click();
    await alert.waitFor({ state: 'detached' });
  } finally {
    await browser.close();
  }
});
