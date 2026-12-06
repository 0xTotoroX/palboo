/* [INPUT]: Delegation settings and synthetic hook discovery and BDK setup responses.
 * [OUTPUT]: Detail-only reads, review guidance and the accessible pre-connection warning. */
import test from 'node:test';
import assert from 'node:assert/strict';
import { build } from 'esbuild';
import { useFileBrowser } from './file-browser.mjs';

const browser = useFileBrowser({ executablePath: process.env.PALBOO_CHROME_BIN || undefined });

test('progress hook review follows native status only on the active detail page', async (t) => {
  const page = await (await browser()).newPage({ viewport: { width: 340, height: 550 } });
  t.after(() => page.context().close());
  const bundle = await build({
    stdin: {
      resolveDir: process.cwd(),
      loader: 'tsx',
      contents: `import React, {useState} from 'react';
        import {createRoot} from 'react-dom/client';
        import {useAgentSkill, AgentSkillSettings} from './ui/settings/agent-skill-settings';
        function App() {
          const [active, setActive] = useState(false);
          const skill = useAgentSkill(true);
          return <><button onClick={() => setActive(!active)}>Details</button>
            <AgentSkillSettings skill={skill} live active={active}/></>;
        }
        createRoot(document.getElementById('root')).render(<App/>);`,
    },
    bundle: true,
    write: false,
  });
  let pluginEnabled = true;
  let reads = 0;
  let hook = { state: 'registered', trustStatus: 'untrusted', enabled: true };
  await page.route('https://settings.test/**', (route) => {
    const { pathname } = new URL(route.request().url());
    assert.equal(route.request().method(), 'GET');
    if (pathname === '/api/agent-delegation/hook') {
      reads++;
      return route.fulfill({ json: hook });
    }
    if (pathname === '/api/agent-delegation')
      return route.fulfill({
        json: {
          installed: true,
          enabled: false,
          plugin: { version: '0.4.0', enabled: pluginEnabled },
        },
      });
    return route.fulfill({ contentType: 'text/html', body: '<div id="root"></div>' });
  });
  await page.goto('https://settings.test/');
  await page.addScriptTag({ content: bundle.outputFiles[0].text });
  await page.getByRole('switch', { name: '本机 Agent 委派' }).waitFor();
  assert.equal(reads, 0);
  await page.getByText('Details').click();
  const link = page.getByRole('link', { name: '打开 Codex 设置' });
  const reload = page.getByRole('button', { name: '重新读取' });
  await page.getByText('待审阅', { exact: true }).waitFor();
  assert.equal(await link.getAttribute('href'), 'codex://settings');
  hook = { ...hook, trustStatus: 'modified' };
  await reload.click();
  await page.getByText('待审阅', { exact: true }).waitFor();
  assert.ok(await link.isVisible());
  hook = { ...hook, trustStatus: 'trusted', enabled: false };
  await page.evaluate(() => window.dispatchEvent(new Event('focus')));
  await page.getByText('已信任 · 已停用').waitFor();
  assert.equal(await link.count(), 0);
  for (const state of ['notRegistered', 'unavailable']) {
    hook = { state };
    await reload.click();
    await page.getByText('无法确认钩子状态').waitFor();
    assert.equal(await link.count(), 0);
  }
  const before = reads;
  pluginEnabled = false;
  await page.evaluate(() => window.dispatchEvent(new Event('focus')));
  await page.getByRole('button', { name: '启用插件' }).waitFor();
  assert.equal(await page.getByText('长任务进度钩子').count(), 0);
  assert.equal(reads, before);
});

test('BDK setup describes the old-name creation risk before connecting', async (t) => {
  const page = await (await browser()).newPage({ viewport: { width: 340, height: 550 } });
  t.after(() => page.context().close());
  const bundle = await build({
    stdin: {
      resolveDir: process.cwd(),
      loader: 'tsx',
      contents: `import React from 'react';
        import {createRoot} from 'react-dom/client';
        import {BotSetupSettings} from './ui/settings/bot-settings-setup';
        import {setLocale} from './ui/shared/i18n.js';
        window.setSettingsLocale = setLocale;
        createRoot(document.getElementById('root')).render(<BotSetupSettings hidden={false} live/>);`,
    },
    bundle: true,
    write: false,
  });
  const actions = [];
  await page.route('https://settings.test/**', (route) => {
    if (new URL(route.request().url()).pathname !== '/api/grokbot/setup')
      return route.fulfill({ contentType: 'text/html', body: '<div id="root"></div>' });
    const { action } = route.request().postDataJSON();
    actions.push(action);
    return route.fulfill({ json: { state: action === 'connect' ? 'ready' : 'canConnect' } });
  });
  await page.goto('https://settings.test/');
  await page.addScriptTag({ content: bundle.outputFiles[0].text });
  await page.getByRole('button', { name: '接入 Grok Bot', exact: true }).click();
  const description = (button) =>
    button.evaluate(
      (node) => document.getElementById(node.getAttribute('aria-describedby'))?.textContent,
    );
  const connect = page.getByRole('button', { name: '连接 BDK', exact: true });
  await page.getByText(/改名或被删除.*旧名称新建 Bot/).waitFor();
  assert.match(await description(connect), /改名或被删除.*旧名称新建 Bot/);
  assert.deepEqual(actions, ['status']);
  await page.evaluate(() => window.setSettingsLocale('en'));
  const connectEn = page.getByRole('button', { name: 'Connect BDK', exact: true });
  assert.match(await description(connectEn), /renamed or deleted.*create a bot under the old name/);
  await connectEn.press('Enter');
  await page.getByRole('status').filter({ hasText: 'Connected' }).waitFor();
  assert.deepEqual(actions, ['status', 'connect']);
  assert.equal(await page.getByText(/under the old name/).count(), 0);
});
