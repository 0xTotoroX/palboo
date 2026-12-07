/* [INPUT]: Mounted settings controls, category navigation and local search.
 * [OUTPUT]: Search navigation/focus, hidden-details opening and draft/credential isolation.
 * [POS]: Synthetic browser only; no local backend or user data.
 * [PROTOCOL]: Keep tests/AGENTS.md in sync. */
import test from 'node:test';
import assert from 'node:assert/strict';
import { build } from 'esbuild';
import { chromium } from 'playwright';
const script = (
  await build({
    stdin: {
      loader: 'jsx',
      resolveDir: process.cwd(),
      contents: `
import React,{useState}from'react';import{createRoot}from'react-dom/client';import{SettingsSearch}from'./ui/settings/settings-search';import{useSettingsPage}from'./ui/settings/settings-outline';
function App(){const{page,navigate}=useSettingsPage(true);const[draft,setDraft]=useState('未保存的草稿');return <><SettingsSearch navigate={navigate}/><output id="mode">{page}</output><main className="settings-content"><section data-settings-page="overview" hidden={page!=='overview'}><div id="settings-prompt-enhancement"><label htmlFor="prompt">启用提示词优化</label><input id="prompt" type="checkbox"/></div></section><section data-settings-page="overview" hidden={page!=='overview'}><details id="settings-surfaces-more"><summary>更多窗口选项</summary><section id="settings-launcher"><h2 id="launcher-title">菜单栏眼睛</h2><label htmlFor="launcher-click-action">单击</label><select id="launcher-click-action"><option>打开设置</option></select></section></details><details id="appearance"><summary>内容字号</summary><label htmlFor="font:field">大纲字号</label><input id="font:field" value={draft} onChange={e=>setDraft(e.target.value)}/></details></section><section data-settings-page="model" hidden={page!=='model'}><label htmlFor="key">API 密钥</label><input id="key" type="password" defaultValue="private-value-must-not-be-indexed"/></section><section data-settings-page="connection" id="settings-connection" hidden={page!=='connection'}><h2>性能监测</h2><label htmlFor="host">启用 性能监测</label><input id="host" type="checkbox"/></section></main></>};createRoot(document.getElementById('root')).render(<App/>);
`,
    },
    bundle: true,
    write: false,
    jsx: 'automatic',
    define: { 'process.env.NODE_ENV': '"production"' },
  })
).outputFiles[0].text;
test('settings search reaches hidden categories without remounting or indexing private values', async () => {
  const browser = await chromium.launch({ headless: true });
  const page = await browser.newPage();
  try {
    await page.setContent('<div id="root"></div>');
    await page.addScriptTag({ content: script });
    const search = page.getByRole('searchbox', { name: '搜索设置' });
    if (!(await search.isVisible()))
      await page.getByRole('button', { name: '搜索设置', exact: true }).click();
    await search.fill('优化');
    await page.getByRole('button', { name: /启用提示词优化/ }).click();
    assert.equal(await page.locator('#mode').textContent(), 'overview');
    if (!(await search.isVisible()))
      await page.getByRole('button', { name: '搜索设置', exact: true }).click();
    await search.fill('大纲字号');
    await search.press('Enter');
    await page.locator('#font\\:field').waitFor();
    assert.equal(await page.locator('#mode').textContent(), 'overview');
    assert.equal(await page.locator('#appearance').getAttribute('open'), '');
    assert.equal(await page.locator('#font\\:field').inputValue(), '未保存的草稿');
    assert.equal(await page.evaluate(() => document.activeElement.id), 'font:field');
    await page.locator('#font\\:field').fill('新的未保存内容');
    if (!(await search.isVisible()))
      await page.getByRole('button', { name: '搜索设置', exact: true }).click();
    await search.fill('性能监测');
    await page.getByRole('button', { name: /启用 性能监测/ }).click();
    assert.equal(await page.locator('#mode').textContent(), 'connection');
    if (!(await search.isVisible()))
      await page.getByRole('button', { name: '搜索设置', exact: true }).click();
    await search.fill('private-value-must-not-be-indexed');
    await page.getByRole('status').filter({ hasText: '没有找到设置' }).waitFor();
    assert.equal(
      await page.getByRole('button', { name: /private-value-must-not-be-indexed/ }).count(),
      0,
    );
    if (!(await search.isVisible()))
      await page.getByRole('button', { name: '搜索设置', exact: true }).click();
    await search.fill('密钥');
    await search.press('Enter');
    await page.getByLabel('API 密钥').waitFor();
    assert.equal(await page.locator('#mode').textContent(), 'model');
    if (!(await search.isVisible()))
      await page.getByRole('button', { name: '搜索设置', exact: true }).click();
    await search.fill('眼睛');
    await page
      .getByRole('button', { name: /菜单栏眼睛/ })
      .first()
      .click();
    assert.equal(await page.locator('#mode').textContent(), 'overview');
    if (!(await search.isVisible()))
      await page.getByRole('button', { name: '搜索设置', exact: true }).click();
    await search.fill('小组件');
    assert.ok(
      (await page.locator('#settings-search-results button').count()) > 0,
      '小组件 alias reaches menu-bar eyes',
    );
    await page
      .getByRole('button', { name: /菜单栏眼睛|更多窗口选项/ })
      .first()
      .click();
    assert.equal(await page.locator('#mode').textContent(), 'overview');
    if (!(await search.isVisible()))
      await page.getByRole('button', { name: '搜索设置', exact: true }).click();
    await search.fill('菜单栏');
    assert.ok(
      (await page.locator('#settings-search-results button').count()) > 0,
      '菜单栏 alias reaches launcher settings',
    );
    if (!(await search.isVisible()))
      await page.getByRole('button', { name: '搜索设置', exact: true }).click();
    await search.fill('大纲字号');
    await search.press('Enter');
    assert.equal(await page.locator('#font\\:field').inputValue(), '新的未保存内容');
    if (!(await search.isVisible()))
      await page.getByRole('button', { name: '搜索设置', exact: true }).click();
    await search.fill('优化');
    await search.press('Escape');
    assert.equal(await page.locator('.settings-search-dialog input').inputValue(), '');
    assert.equal(await page.getByRole('dialog', { name: '搜索设置' }).isVisible(), false);
    assert.equal(
      await page
        .getByRole('button', { name: '搜索设置', exact: true })
        .evaluate((n) => n === document.activeElement),
      true,
    );
    const trigger = page.getByRole('button', { name: '搜索设置', exact: true });
    const draftField = page.getByLabel('大纲字号', { exact: true });
    for (const origin of [trigger, draftField]) {
      await origin.focus();
      for (const key of ['Control+k', 'Meta+k']) {
        await page.keyboard.press(key);
        assert.equal(await search.isVisible(), false, key);
        assert.equal(await origin.evaluate((n) => n === document.activeElement), true, key);
      }
    }
    assert.equal(await page.locator('.settings-search-trigger kbd').count(), 0);
    await page.getByRole('button', { name: '搜索设置', exact: true }).click();
    await search.press('ArrowDown');
    assert.equal(
      await page
        .locator('#settings-search-results button')
        .first()
        .evaluate((n) => n === document.activeElement),
      true,
    );
    await page.keyboard.press('ArrowUp');
    assert.equal(await search.evaluate((n) => n === document.activeElement), true);
  } finally {
    await browser.close();
  }
});
