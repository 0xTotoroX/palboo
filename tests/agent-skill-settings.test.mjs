/* [INPUT]: Delegation settings and synthetic plugin and BDK setup responses.
 * [OUTPUT]: Plugin status and the accessible pre-connection warning. */
import test from 'node:test';
import assert from 'node:assert/strict';
import { build } from 'esbuild';
import { useFileBrowser } from './file-browser.mjs';

const browser = useFileBrowser({ executablePath: process.env.PALBOO_CHROME_BIN || undefined });

test('delegation settings keep local switches independent and hide a healthy plugin', async (t) => {
  const page = await (await browser()).newPage({ viewport: { width: 340, height: 550 } });
  t.after(() => page.context().close());
  const bundle = await build({
    stdin: {
      resolveDir: process.cwd(),
      loader: 'tsx',
      contents: `import React from 'react';
        import {createRoot} from 'react-dom/client';
        import {useAgentSkill, AgentSkillSettings} from './ui/settings/agent-skill-settings';
        function App() {
          const skill = useAgentSkill(true);
          return <AgentSkillSettings skill={skill} live/>;
        }
        createRoot(document.getElementById('root')).render(<App/>);`,
    },
    bundle: true,
    write: false,
  });
  let pluginEnabled = true;
  let antigravity = true;
  const requests = [];
  await page.route('https://settings.test/**', (route) => {
    const { pathname } = new URL(route.request().url());
    if (pathname.startsWith('/api/')) requests.push(pathname);
    if (pathname === '/api/agent-delegation' && route.request().method() === 'POST') {
      assert.deepEqual(route.request().postDataJSON(), {
        agentId: 'antigravity',
        expectedRevision: 'r1',
        enabled: false,
      });
      antigravity = false;
    }
    if (pathname === '/api/agent-delegation')
      return route.fulfill({
        json: {
          installed: true,
          revision: 'r1',
          agents: [
            { id: 'antigravity', name: 'Antigravity', available: true, enabled: antigravity },
            { id: 'grok', name: 'Grok', available: true, enabled: true },
          ],
          enabled: true,
          plugin: { version: '0.5.0', enabled: pluginEnabled },
        },
      });
    return route.fulfill({ contentType: 'text/html', body: '<div id="root"></div>' });
  });
  await page.goto('https://settings.test/');
  await page.addScriptTag({ content: bundle.outputFiles[0].text });
  const first = page.getByRole('switch', { name: 'Antigravity' });
  await first.waitFor();
  assert.equal(await page.getByText('Palboo 插件').count(), 0);
  await first.click();
  await page.locator('[role=switch][aria-checked=false]').waitFor();
  assert.equal(await first.isChecked(), false);
  assert.equal(await page.getByRole('switch', { name: 'Grok' }).isChecked(), true);
  pluginEnabled = false;
  await page.evaluate(() => window.dispatchEvent(new Event('focus')));
  await page.getByRole('button', { name: '启用插件' }).waitFor();
  assert.deepEqual(requests, Array(3).fill('/api/agent-delegation'));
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
