/* [INPUT]: Agent delegation settings and synthetic hook discovery responses.
 * [OUTPUT]: Detail-only reads, review guidance and independent delegation state. */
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
  await page.getByText('已更改，需重新审阅').waitFor();
  assert.ok(await link.isVisible());
  hook = { ...hook, trustStatus: 'trusted', enabled: false };
  await page.evaluate(() => window.dispatchEvent(new Event('focus')));
  await page.getByText('已信任 · 已停用').waitFor();
  assert.equal(await link.count(), 0);
  for (const [state, label] of [
    ['notRegistered', '未发现进度钩子'],
    ['unavailable', '无法读取钩子状态'],
  ]) {
    hook = { state };
    await reload.click();
    await page.getByText(label).waitFor();
    assert.equal(await link.count(), 0);
  }
  const before = reads;
  pluginEnabled = false;
  await page.evaluate(() => window.dispatchEvent(new Event('focus')));
  await page.getByRole('button', { name: '启用插件' }).waitFor();
  assert.equal(await page.getByText('长任务进度钩子').count(), 0);
  assert.equal(reads, before);
});
