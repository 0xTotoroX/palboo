/* [INPUT]: Real credential UI/save queue, synthetic settings API and isolated Chromium.
 * [OUTPUT]: Configured status, replacement/cancel, explicit scoped deletion and retry/conflict protection.
 * [POS]: Fake keys only; never reads or changes the user's stored credentials.
 * [PROTOCOL]: Keep tests/AGENTS.md in sync. */
import test from 'node:test';
import assert from 'node:assert/strict';
import { build } from 'esbuild';
import { readFile } from 'node:fs/promises';
import { chromium } from 'playwright';
import { fixtureSettings } from './fixtures.mjs';

const script = (
  await build({
    stdin: {
      loader: 'jsx',
      resolveDir: process.cwd(),
      contents: `
import React,{useEffect,useState}from'react';import{createRoot}from'react-dom/client';
import{ModelSettings}from'./ui/settings/model-settings';
import{SettingsForm}from'./ui/settings/settings-controls';
import{useSettingsForm}from'./ui/settings/use-settings-form';
import{fixtureSettings}from'./tests/fixtures.mjs';
function App(){const[simple,setSimple]=useState(false);const editor=useSettingsForm(false,undefined,v=>Object.fromEntries(["enabled", "answerOutlineEnabled", "promptEnhancementEnabled", "generationMode", "hostRestartPolicy", "provider", "protocol", "model", "baseUrl", "apiKeyEnv", "maxItems", "directionSource", "directionLibrary", "selectedDirections", "jev", "quickPrompts", "maxInputChars", "maxOutputTokens", "timeoutMs"].map(key=>[key,v[key]])),()=>{});
useEffect(()=>{editor.load({...fixtureSettings,storedApiKey:true,...window.initialSettings});window.receiveSettings=editor.load},[]);
return <div className="settings-app"><SettingsForm editor={editor} notify={()=>{}} active>
<button type="button" data-settings-navigation onClick={()=>setSimple(!simple)}>切换模式</button>
<ModelSettings editor={editor} simple={simple}/></SettingsForm></div>}
createRoot(document.getElementById('root')).render(<App/>);`,
    },
    bundle: true,
    write: false,
    jsx: 'automatic',
    define: { 'process.env.NODE_ENV': '"production"' },
  })
).outputFiles[0].text;

test(
  'credentials keep saved keys, hide empty reveal, and require scoped confirmed deletion',
  { timeout: 30000 },
  async () => {
    const browser = await chromium.launch({ headless: true });
    try {
      const page = await browser.newPage();
      page.setDefaultTimeout(5000);
      let settings = { ...fixtureSettings, storedApiKey: true };
      let storedKey = 'fixture-original';
      let fail = false;
      const writes = [];
      await page.route('http://credentials.test/**', async (route) => {
        if (route.request().url().endsWith('/api/settings')) {
          const body = JSON.parse(route.request().postData());
          writes.push(body);
          if (fail || body.expectedRevision !== settings.configurationRevision) {
            await route.fulfill({
              status: 409,
              contentType: 'application/json',
              body: JSON.stringify({ message: fail ? '合成删除失败' : '设置已在其他窗口更新' }),
            });
            return;
          }
          const { apiKey, clearApiKey, jevApiKey, clearJevApiKey, expectedRevision, ...patch } =
            body;
          if (clearApiKey) storedKey = '';
          else if (apiKey?.trim()) storedKey = apiKey;
          settings = {
            ...settings,
            ...patch,
            storedApiKey: !!storedKey,
            apiKeyConfigured: !!storedKey,
            configurationRevision: settings.configurationRevision + 1,
          };
          await route.fulfill({ contentType: 'application/json', body: JSON.stringify(settings) });
        } else await route.fulfill({ contentType: 'text/html', body: '<div id="root"></div>' });
      });
      await page.goto('http://credentials.test/');
      await page.addStyleTag({
        content: await readFile('ui/settings/settings-controls.css', 'utf8'),
      });
      await page.addScriptTag({ content: script });
      const replace = page.getByRole('button', { name: '更换密钥', exact: true });
      const key = page.locator('input#api-key');
      const advanced = page.getByRole('button', { name: '上下文与连接细节', exact: true });
      const remove = page.getByRole('button', { name: '删除已保存的密钥', exact: true });
      const dialog = page.getByRole('dialog', { name: '删除已保存的 API 密钥？' });
      await page.getByText('密钥已配置', { exact: true }).waitFor();
      assert.equal(await key.count(), 0, 'saved key is never returned or put in a dummy input');
      assert.equal(await page.getByRole('button', { name: /显示.*密钥/ }).count(), 0);
      assert.equal(await remove.isVisible(), false);
      assert.equal(writes.length, 0);
      await replace.click();
      assert.equal(await key.inputValue(), '');
      assert.equal(await page.getByRole('button', { name: '显示新密钥' }).count(), 0);
      await key.fill('fixture-new-draft');
      await page.getByRole('button', { name: '显示新密钥' }).click();
      assert.equal(await key.getAttribute('type'), 'text');
      assert.equal(writes.length, 0, 'reveal does not autosave');
      await page.getByRole('button', { name: '切换模式' }).click();
      assert.equal(await key.inputValue(), 'fixture-new-draft');
      await page.getByRole('button', { name: '切换模式' }).click();
      await page.getByRole('button', { name: '取消更换' }).click();
      await replace.waitFor();
      assert.equal(storedKey, 'fixture-original');
      assert.equal(writes.length, 0, 'cancel and mode navigation do not replace original key');

      await replace.click();
      await key.fill('fixture-replacement');
      const replaced = page.waitForResponse((r) => r.url().endsWith('/api/settings'));
      await page.getByLabel('API 地址', { exact: true }).click();
      await (await replaced).finished();
      await replace.waitFor();
      assert.equal(storedKey, 'fixture-replacement');
      assert.equal(
        await page.getByRole('button', { name: /显示.*密钥/ }).count(),
        0,
        'reveal disappears after successful save',
      );

      await advanced.click();
      const before = writes.length;
      await remove.click();
      await dialog.waitFor();
      assert.equal(
        await dialog
          .getByRole('button', { name: '取消', exact: true })
          .evaluate((n) => n === document.activeElement),
        true,
        'confirmation defaults to cancel',
      );
      await page.keyboard.press('Escape');
      await dialog.waitFor({ state: 'hidden' });
      assert.equal(writes.length, before);
      await remove.click();
      await dialog.getByRole('button', { name: '取消', exact: true }).click();
      assert.equal(storedKey, 'fixture-replacement');
      assert.equal(writes.length, before);

      // Deleting a saved key must not save an unrelated unfinished form draft.
      await page.getByRole('button', { name: '返回设置', exact: true }).click();
      const model = page.getByRole('combobox', { name: '模型名称', exact: true });
      await model.fill('unsaved-model');
      await model.press('Escape');
      await advanced.click();
      await remove.click();
      fail = true;
      await dialog.getByRole('button', { name: '确认删除', exact: true }).click();
      await dialog.getByRole('alert').waitFor();
      assert.equal(storedKey, 'fixture-replacement');
      assert.deepEqual(writes.at(-1), {
        clearApiKey: true,
        expectedRevision: settings.configurationRevision,
      });
      await dialog.getByRole('button', { name: '取消', exact: true }).click();
      fail = false;
      await page.getByRole('button', { name: '返回设置', exact: true }).click();
      await model.focus();
      const nextSave = page.waitForResponse((r) => r.url().endsWith('/api/settings'));
      await page.getByLabel('API 地址', { exact: true }).click();
      await (await nextSave).finished();
      assert.equal(
        writes.at(-1).clearApiKey,
        false,
        'failed deletion is not retried by ordinary autosave',
      );
      assert.equal(storedKey, 'fixture-replacement');
      assert.equal(settings.model, 'unsaved-model');

      await advanced.click();
      await remove.click();
      settings = { ...settings, configurationRevision: settings.configurationRevision + 1 };
      await page.evaluate((settings) => window.receiveSettings(settings), settings);
      const beforeConflict = writes.length;
      await dialog.getByRole('button', { name: '确认删除', exact: true }).click();
      await dialog.getByText('设置已变化，请关闭后重新确认。').waitFor();
      assert.equal(
        writes.length,
        beforeConflict,
        'old confirmation does not delete a newly saved key',
      );
      await dialog.getByRole('button', { name: '取消', exact: true }).click();
      await remove.click();
      const beforeDelete = settings.configurationRevision;
      await dialog.getByRole('button', { name: '确认删除', exact: true }).click();
      await dialog.waitFor({ state: 'hidden' });
      await page.getByRole('button', { name: '返回设置', exact: true }).click();
      await key.waitFor();
      assert.equal(storedKey, '');
      assert.deepEqual(writes.at(-1), { clearApiKey: true, expectedRevision: beforeDelete });
      assert.equal(await page.getByRole('button', { name: /显示.*密钥/ }).count(), 0);
      assert.equal(await page.getByText('密钥已配置', { exact: true }).count(), 0);
    } finally {
      await browser.close();
    }
  },
);

test('advanced model fields track provider changes and preserve the environment-name draft across navigation', async (t) => {
  const browser = await chromium.launch();
  t.after(() => browser.close());
  const page = await browser.newPage({ reducedMotion: 'reduce' });
  const requests = [];
  await page.route('http://credentials.test/**', (route) => {
    if (new URL(route.request().url()).pathname.startsWith('/api/')) {
      requests.push(route.request().url());
      return route.fulfill({ status: 500, json: { message: 'unexpected request' } });
    }
    return route.fulfill({ contentType: 'text/html', body: '<div id="root"></div>' });
  });
  const advanced = page.getByRole('button', { name: '上下文与连接细节', exact: true });
  const back = page.getByRole('button', { name: '返回设置', exact: true });
  const remove = page.getByRole('button', { name: '删除已保存的密钥', exact: true });
  const env = page.locator('#api-key-env');
  const generation = page.locator('#timeout');
  const mode = page.getByRole('button', { name: '切换模式' });
  for (const provider of ['api', 'codex']) {
    for (const storedApiKey of [false, true]) {
      const settings = {
        ...fixtureSettings,
        provider,
        storedApiKey,
        apiKeyEnv: 'FIXTURE_ENV',
        environmentOverrides: ['PALBOO_MODEL'],
      };
      const label = JSON.stringify({ provider, storedApiKey });
      await page.goto('http://credentials.test/');
      await page.evaluate((initial) => {
        window.initialSettings = initial;
      }, settings);
      await page.addScriptTag({ content: script });
      await advanced.waitFor();
      assert.equal(await page.locator('#model').isVisible(), true, label);
      assert.equal(await page.locator('#base-url').isVisible(), provider === 'api', label);
      assert.equal(
        await page.getByText(/当前进程环境变量优先.*PALBOO_MODEL/).isVisible(),
        true,
        label,
      );
      assert.equal(await env.isVisible(), false, label);
      assert.equal(await remove.isVisible(), false, label);
      assert.equal(
        await page.locator('input#api-key').isVisible(),
        provider === 'api' && !storedApiKey,
        label,
      );
      assert.equal(
        await page.getByRole('button', { name: '更换密钥', exact: true }).isVisible(),
        provider === 'api' && storedApiKey,
        label,
      );
      assert.equal(await page.getByRole('button', { name: /显示.*密钥/ }).count(), 0, label);
      await mode.click();
      assert.equal(await advanced.isVisible(), false, label);
      assert.equal(await page.locator('#provider').isVisible(), true, label);
      await mode.click();
      await advanced.click();
      for (const next of [provider, provider === 'api' ? 'codex' : 'api', 'api']) {
        settings.provider = next;
        settings.configurationRevision++;
        await page.evaluate((update) => window.receiveSettings(update), settings);
        await page.waitForFunction(
          (next) => document.querySelector('#provider').value === next,
          next,
        );
        assert.equal(await generation.isVisible(), true, label);
        assert.equal(await env.isVisible(), next === 'api', label);
        assert.equal(await remove.isVisible(), next === 'api' && storedApiKey, label);
      }
      assert.equal(await env.inputValue(), 'FIXTURE_ENV', label);
      const draft = 'DRAFT_' + provider + Number(storedApiKey);
      await env.fill(draft);
      await back.click();
      assert.equal(await env.isVisible(), false, label);
      await advanced.click();
      assert.equal(await env.inputValue(), draft, label);
      assert.deepEqual(requests, [], label);
      if (!storedApiKey) {
        await back.click();
        await page.locator('#api-key').fill('fixture-draft');
        await page.getByText(/当前使用后台环境变量中的密钥/).waitFor({ timeout: 3000 });
      }
    }
  }
});
