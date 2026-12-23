/* [INPUT]: Actual suggestion/model components, save queue, synthetic model API and isolated Chromium.
 * [OUTPUT]: Keyboard/pointer choice, free text, loading/failure, stale-list isolation and draft-preserving behavior.
 * [POS]: Synthetic data only; no model API or real settings writes.
 * [PROTOCOL]: Keep tests/AGENTS.md in sync. */
import test from 'node:test';
import assert from 'node:assert/strict';
import { build } from 'esbuild';
import { fixtureSettings } from './fixtures.mjs';
import { readFile } from 'node:fs/promises';
import { chromium } from 'playwright';

test('suggestion inputs retain free text and only commit explicit choices', async () => {
  const script = (
    await build({
      stdin: {
        loader: 'jsx',
        resolveDir: process.cwd(),
        contents: `
import React,{useState} from 'react';import{createRoot}from'react-dom/client';
import{SuggestionInput}from'./ui/settings/components/ui/suggestion-input';
function App(){const[value,setValue]=useState('');const[blur,setBlur]=useState(0);const[submit,setSubmit]=useState(0);return <form onSubmit={e=>{e.preventDefault();setSubmit(n=>n+1)}} onBlur={()=>setBlur(n=>n+1)}><label htmlFor="model">模型</label><SuggestionInput id="model" value={value} options={['Alpha','Beta','Beta']} onValueChange={setValue}/><button type="button">其他操作</button><output id="state">{JSON.stringify({value,blur,submit})}</output></form>};createRoot(document.getElementById('root')).render(<App/>);`,
      },
      bundle: true,
      write: false,
      jsx: 'automatic',
      define: { 'process.env.NODE_ENV': '"production"' },
    })
  ).outputFiles[0].text;
  const browser = await chromium.launch({ headless: true });
  try {
    const page = await browser.newPage({ viewport: { width: 360, height: 640 } });
    await page.setContent(
      '<div class="settings-app" id="root" style="position:fixed;bottom:24px;width:320px"></div>',
    );
    await page.addStyleTag({
      content: await readFile('ui/settings/settings-controls.css', 'utf8'),
    });
    await page.addScriptTag({ content: script });
    const input = page.getByRole('combobox', { name: '模型', exact: true });
    const state = async () => JSON.parse(await page.locator('#state').textContent());
    await input.click();
    assert.equal(await page.getByRole('option').count(), 2, 'duplicate options are removed');
    assert.equal(
      await page.getByRole('listbox').getAttribute('data-above'),
      'true',
      'near-bottom menus open above the input',
    );
    await input.press('ArrowDown');
    await input.press('Escape');
    assert.deepEqual(await state(), { value: '', blur: 0, submit: 0 });
    await input.press('ArrowDown');
    await input.press('ArrowDown');
    await input.press('Enter');
    assert.deepEqual(
      await state(),
      { value: 'Beta', blur: 0, submit: 0 },
      'Enter chooses without submitting or blurring',
    );
    await input.fill('');
    await page.getByRole('option', { name: 'Alpha', exact: true }).click();
    assert.deepEqual(
      await state(),
      { value: 'Alpha', blur: 0, submit: 0 },
      'pointer selection does not prematurely save a draft',
    );
    await input.fill('my-custom-model');
    assert.equal(await page.getByRole('listbox').count(), 0);
    await input.press('Tab');
    assert.deepEqual(
      await state(),
      { value: 'my-custom-model', blur: 1, submit: 0 },
      'free text survives normal blur',
    );
    await input.fill('a');
    await input.press('ArrowDown');
    await input.dispatchEvent('keydown', { key: 'Enter', isComposing: true });
    assert.equal(await input.inputValue(), 'a', 'IME confirmation never selects a suggestion');
  } finally {
    await browser.close();
  }
});

async function buildModelSettings() {
  return (
    await build({
      stdin: {
        loader: 'jsx',
        resolveDir: process.cwd(),
        contents: `
import React,{StrictMode,useEffect,useState}from'react';import{createRoot}from'react-dom/client';
import{ModelSettings,useModelCatalog}from'./ui/settings/model-settings';
import{SettingsForm}from'./ui/settings/settings-controls';
import{useSettingsForm}from'./ui/settings/use-settings-form';
function App(){
 const [visit,setVisit]=useState('next');
 const catalog=useModelCatalog(visit);
 const editor=useSettingsForm(false,undefined,({nextCodexModel,promptCodexModel,terminologyCodexModel})=>({nextCodexModel,promptCodexModel,terminologyCodexModel}),()=>{});
 useEffect(()=>{window.loadModelSettings=editor.load;editor.load(window.initialSettings)},[]);
 return <><button onClick={()=>setVisit(v=>v==='next'?'prompt-enhancement':'next')}>切页</button><SettingsForm editor={editor} notify={()=>{}} active><ModelSettings key={visit} editor={editor} feature={visit} catalog={catalog}/></SettingsForm></>;
}
createRoot(document.getElementById('root')).render(<StrictMode><App/></StrictMode>);`,
      },
      bundle: true,
      write: false,
      jsx: 'automatic',
    })
  ).outputFiles[0].text;
}

test('automatically loads the catalog once per visit, surfaces errors, and saves only the chosen feature', async (t) => {
  const browser = await chromium.launch();
  t.after(() => browser.close());
  const page = await browser.newPage({ reducedMotion: 'reduce' });
  let saved = {
    ...fixtureSettings,
    nextCodexModel: null,
    promptCodexModel: null,
    terminologyCodexModel: null,
  };
  const patches = [];
  let reads = 0;
  await page.route('http://settings.test/**', async (route) => {
    const path = new URL(route.request().url()).pathname;
    if (path === '/')
      return route.fulfill({ contentType: 'text/html', body: '<div id="root"></div>' });
    if (path.endsWith('/models')) {
      reads++;
      return reads === 1
        ? route.fulfill({ status: 503, json: { message: '合成目录不可用' } })
        : route.fulfill({ json: { models: ['Alpha', 'Beta'] } });
    }
    const patch = route.request().postDataJSON();
    patches.push(patch);
    saved = { ...saved, ...patch, configurationRevision: saved.configurationRevision + 1 };
    return route.fulfill({ json: saved });
  });
  await page.goto('http://settings.test/');
  await page.evaluate((value) => {
    window.initialSettings = value;
  }, saved);
  await page.addScriptTag({ content: await buildModelSettings() });
  await page.getByRole('alert').getByText('合成目录不可用').waitFor();
  const model = page.getByLabel('模型', { exact: true });
  const testButton = page.locator('.settings-connection-test');
  assert.equal(await model.inputValue(), 'pending');
  assert.ok(await testButton.isDisabled());
  assert.equal(reads, 1);
  await page.getByRole('button', { name: '切页' }).click();
  await model.locator('option[value="model:Beta"]').waitFor({ state: 'attached' });
  assert.equal(reads, 2);
  assert.ok(await testButton.isDisabled());
  await assert.rejects(model.selectOption('model:arbitrary', { timeout: 150 }));
  await Promise.all([
    page.waitForResponse((r) => r.url().endsWith('/api/settings')),
    model.selectOption('model:Beta'),
  ]);
  assert.deepEqual(patches, [
    { expectedRevision: fixtureSettings.configurationRevision, promptCodexModel: 'Beta' },
  ]);
  await page.getByRole('button', { name: '测试连接', exact: true }).waitFor();
  assert.equal(reads, 2);
  assert.equal(saved.nextCodexModel, null);
  assert.equal(saved.terminologyCodexModel, null);
});

test('connection test waits for a successful save, uses the feature and revision, and rejects stale feedback', async (t) => {
  const browser = await chromium.launch();
  t.after(() => browser.close());
  const page = await browser.newPage({ reducedMotion: 'reduce' });
  let saved = { ...fixtureSettings, nextCodexModel: 'Alpha' };
  let rejectSave = true;
  const tests = [];
  let release;
  let hold;
  await page.route('http://settings.test/**', async (route) => {
    const path = new URL(route.request().url()).pathname;
    if (path === '/')
      return route.fulfill({ contentType: 'text/html', body: '<div id="root"></div>' });
    if (path.endsWith('/models')) return route.fulfill({ json: { models: ['Alpha', 'Beta'] } });
    if (path.endsWith('/test')) {
      tests.push(route.request().postDataJSON());
      if (hold) await hold;
      return route.fulfill({ json: { generationAttempted: true } });
    }
    if (rejectSave) return route.fulfill({ status: 400, json: { message: '合成保存失败' } });
    saved = {
      ...saved,
      ...route.request().postDataJSON(),
      configurationRevision: saved.configurationRevision + 1,
    };
    return route.fulfill({ json: saved });
  });
  await page.goto('http://settings.test/');
  await page.evaluate((value) => {
    window.initialSettings = value;
  }, saved);
  await page.addScriptTag({ content: await buildModelSettings() });
  const model = page.getByLabel('模型', { exact: true });
  const button = page.locator('.settings-connection-test');
  const feedback = page.locator('#next-codex-model-feedback');
  await model.selectOption('model:');
  await button.click();
  await page.getByText('合成保存失败', { exact: true }).waitFor();
  assert.deepEqual(tests, []);
  rejectSave = false;
  await button.click();
  await feedback.filter({ hasText: /连接成功/ }).waitFor();
  assert.equal(saved.nextCodexModel, '');
  assert.deepEqual(tests, [{ expectedRevision: saved.configurationRevision, feature: 'next' }]);

  hold = new Promise((resolve) => {
    release = resolve;
  });
  const started = page.waitForRequest((request) => request.url().endsWith('/api/settings/test'));
  await button.click();
  await started;
  await model.selectOption('model:Beta');
  release();
  await feedback.filter({ hasText: '配置已更改，请重新测试。' }).waitFor();
});
