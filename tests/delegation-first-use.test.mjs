/* [INPUT]: A Palboo.app or test binary, real Codex CLI and an empty temporary home.
 * [OUTPUT]: Product workbench installation, retry and gated settings navigation on isolated Chromium.
 * [POS]: No live host, model, vendor process, native window or user configuration. See tests/AGENTS.md. */
import test from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { createServer } from 'node:http';
import {
  copyFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { chromium } from 'playwright';
import { copyAgentMarketplace } from '../scripts/package-app.mjs';
import { fixtureDebugArgs, fixtureDebugPort } from './fixture-debug-port.mjs';

const app = process.env.PALBOO_TEST_APP;
const testBinary = process.env.PALBOO_TEST_PROGRESS_BIN;
const codex = process.env.PALBOO_TEST_CODEX;
for (const standalone of [false, true])
  test(
    `delegation first use, ${standalone ? 'compatible standalone skill' : 'fresh installation'}: settings, failure and retry`,
    {
      skip: !codex || (!app && !testBinary),
      timeout: 100_000,
    },
    async (t) => {
      const directory = mkdtempSync(join(tmpdir(), 'palboo-first-use-'));
      const home = join(directory, 'home'),
        codexHome = join(home, '.codex'),
        data = join(directory, 'data');
      const executable = join(
        app ? resolve(app) : join(directory, 'Palboo.app'),
        'Contents/MacOS/palboo',
      );
      if (!app) {
        mkdirSync(dirname(executable), { recursive: true });
        copyFileSync(testBinary, executable);
        copyAgentMarketplace(join(dirname(executable), '../Resources/agent-marketplace'));
      }
      const adapters = join(home, '.config/palboo/agent-adapters');
      for (const dir of [adapters, codexHome, data]) mkdirSync(dir, { recursive: true });
      writeFileSync(
        join(adapters, 'fixture.json'),
        JSON.stringify({ command: ['/usr/bin/false'] }),
      );
      t.after(() => rmSync(directory, { recursive: true, force: true }));

      const legacy = join(codexHome, 'skills/palboo');
      const skill = '---\nname: palboo\ndescription: Isolated legacy skill.\n---\n';
      if (standalone) {
        mkdirSync(legacy, { recursive: true });
        writeFileSync(join(legacy, 'SKILL.md'), skill);
      }
      const backendCalls = [];
      const fixture = createServer((req, res) => {
        if (req.method !== 'GET') backendCalls.push(req.url);
        if (req.url === '/v1/tools/grokbot__list') {
          res.setHeader('Content-Type', 'application/json');
          res.end(
            JSON.stringify({
              toolName: 'grokbot__list',
              result: {
                catalog: {
                  version: 1,
                  account: 'fixture-account',
                  revision: 'new-list',
                  stale: false,
                  bots: [{ id: 'fixture-bot', name: '隔离 Bot', available: true }],
                },
              },
            }),
          );
          return;
        }
        res.setHeader('Content-Type', 'text/html');
        res.end(readFileSync(new URL('host-fixture.html', import.meta.url)));
      });
      await new Promise((r) => fixture.listen(0, '127.0.0.1', r));
      const hostUrl = 'http://127.0.0.1:' + fixture.address().port;
      const chrome = await chromium.launchServer({ args: fixtureDebugArgs, headless: true });
      const browser = await chromium.connect(chrome.wsEndpoint());
      const context = await browser.newContext({
        locale: 'zh-CN',
        viewport: { width: 1440, height: 960 },
        reducedMotion: 'reduce',
      });
      const host = await context.newPage();
      const editor = host.getByRole('textbox', { name: '测试草稿' });
      await host.goto(hostUrl + '/fixture');
      await editor.fill('隔离测试草稿');
      await host.evaluate(() => {
        // The host owns the address field and creates a distinct browser document on Enter.
        const control = document.createElement('button');
        control.textContent = '新标签页';
        control.style.cssText = 'position:fixed;right:0;top:0;z-index:2147483647';
        control.onclick = () => {
          const field = document.createElement('input');
          field.placeholder = '搜索或输入网址';
          field.style.cssText = 'position:fixed;right:0;top:30px;z-index:2147483647';
          field.onkeydown = (e) => {
            if (e.key === 'Enter') {
              e.preventDefault();
              field.blur();
              window.open(field.value);
            }
          };
          document.body.append(field);
        };
        document.body.append(control);
      });
      const session = await context.newCDPSession(host);
      const { targetInfo } = await session.send('Target.getTargetInfo');
      await session.detach();
      const cdpEndpoint = 'http://127.0.0.1:' + fixtureDebugPort(chrome);
      writeFileSync(
        join(data, 'config.json'),
        JSON.stringify({
          cdpEndpoint,
          targetId: targetInfo.targetId,
          stepwise: { enabled: true, generationMode: 'manual', grokbotEnabled: false },
        }),
      );
      writeFileSync(
        join(data, 'panel.json'),
        JSON.stringify({ language: 'zh-CN', ui: { layoutMode: 'capsule', open: true } }),
      );
      const codexBin = join(directory, 'codex-bin');
      const service = spawn(
        executable,
        ['--data-dir', data, 'serve', '--allow-fixture', '--port', '0'],
        {
          cwd: home,
          stdio: 'ignore',
          env: {
            PATH: process.env.PATH,
            HOME: home,
            CFFIXED_USER_HOME: home,
            CODEX_HOME: codexHome,
            PALBOO_HOME: data,
            PALBOO_LAUNCHER_HOME: join(directory, 'launcher'),
            PALBOO_CODEX_BIN: codexBin,
            PALBOO_PANEL_TEST: 'headless',
            PALBOO_TEST_GROKBOT_URL: hostUrl,
            PALBOO_TEST_GROKBOT_CACHE: directory,
          },
        },
      );
      // Register cleanup as one sequence so files remain available until both processes exit.
      try {
        const runtimeFile = join(data, 'runtime.json');
        for (let i = 0; i < 200 && !existsSync(runtimeFile); i++) await delay(50);
        const { port, token } = JSON.parse(readFileSync(runtimeFile, 'utf8'));
        const base = 'http://127.0.0.1:' + port;
        const api = async (route, value, headers = {}) =>
          fetch(base + '/api/' + route, {
            method: value === undefined ? 'GET' : 'POST',
            headers: {
              Authorization: 'Bearer ' + token,
              'Content-Type': 'application/json',
              ...headers,
            },
            body: JSON.stringify(value),
          });
        const registration = join(codexHome, 'config.toml');
        const pluginRegistered = () =>
          existsSync(registration) &&
          readFileSync(registration, 'utf8').includes('task-progress@palboo-local');
        const installs = [];
        context.on('request', (req) => {
          if (req.url() === base + '/api/agent-delegation/plugin' && req.method() === 'POST')
            installs.push(req.postDataJSON());
        });
        await host.waitForFunction(() => window.__companionFloatingPanel?.state.runtimeActive);
        assert.equal(pluginRegistered(), false);
        const coldState = await (await api('features', { op: 'state' })).json();
        if (!standalone) assert.ok(!coldState.features.some((e) => e.id === 'bots' && e.open));
        const menu = host.getByRole('button', { name: '工作台菜单' });
        const workbench = host.locator('.csw-workbench');
        await workbench.waitFor({ state: 'attached' });
        if (!(await workbench.isVisible()))
          await host.locator('[data-palboo-launcher] .csw-launcher-face').click();
        await workbench.hover();
        if (!standalone) {
          await menu.click();
          await host.getByRole('menuitem', { name: 'Agent 委派', exact: true }).click();
        }
        const tab = host.locator('.csw-feature-panes [data-pane-tab="bots"]');
        await tab.click();
        const prompt = host.getByRole('button', { name: '在设置中安装插件' });
        await prompt.waitFor();
        if (!standalone) {
          const { features } = await (await api('features', { op: 'state' })).json();
          const owner = features.find((e) => e.id === 'bots').owner;
          const view = await (await api('features', { op: 'read', id: 'bots', owner })).json();
          assert.equal(view.pluginSetup, 'install');
          assert.equal(view.snapshot, null);
          assert.deepEqual(backendCalls, []);
        }
        // Existing standalone users can keep delegating before choosing the full plugin.
        if (standalone) {
          const agent = host.getByRole('button', { name: 'fixture', exact: true });
          await agent.click();
          await host.waitForFunction(() =>
            document
              .querySelector('[data-codex-composer]')
              .textContent.includes('让本机 Agent「fixture」'),
          );
          assert.equal(await host.evaluate(() => window.submitCount), 0);
          assert.equal(pluginRegistered(), false);
          assert.equal(readFileSync(join(legacy, 'SKILL.md'), 'utf8'), skill);
          await editor.fill('隔离测试草稿');
        }
        const blocked = await host.evaluate(() =>
          window.__companionDesktopRequest('/agent-delegation/plugin', {}),
        );
        assert.ok(blocked.error);
        assert.equal((await api('agent-delegation/plugin', {}, { Authorization: '' })).status, 401);
        assert.equal((await api('agent-delegation/plugin', {}, { Origin: hostUrl })).status, 403);
        const detailOpened = context.waitForEvent('page');
        await prompt.click();
        const detail = await detailOpened;
        await detail
          .locator('[data-settings-category="agent-delegation"]')
          .getByRole('button', { name: '安装插件', exact: true })
          .waitFor();
        assert.deepEqual(installs, []);
        assert.equal(pluginRegistered(), false);

        // The actual edge document uses authenticated HTTP. Only native geometry is synthetic.
        const edge = await context.newPage();
        await edge.goto(base + '/feature.html?surface=edge#token=' + token);
        await edge.locator('#edge-panel').waitFor({ state: 'attached' });
        await edge.evaluate(() =>
          window.dispatchEvent(
            new CustomEvent('edge-native', { detail: { expanded: true, sceneRevision: 1 } }),
          ),
        );
        // Move the same panel using the product placement control.
        await detail.evaluate(() => (location.hash = '#settings-surfaces/placement-bots'));
        await detail.locator('#placement-bots').selectOption('edge');
        const install = edge.getByRole('button', { name: '安装插件', exact: true });
        const failure = edge.waitForResponse(
          (response) =>
            response.url() === base + '/api/agent-delegation/plugin' &&
            response.request().method() === 'POST',
        );
        await install.click();
        assert.equal((await failure).ok(), false);
        await edge.getByRole('alert').filter({ hasText: /./ }).waitFor();
        assert.equal(pluginRegistered(), false);
        assert.equal(await editor.innerText(), '隔离测试草稿');
        // Restore the CLI only in the disposable backend environment and retry the same button.
        symlinkSync(resolve(codex), codexBin);
        await install.click();
        await edge.locator('.palboo-bot-setup').waitFor({ state: 'detached' });
        await edge.getByRole('button', { name: 'fixture', exact: true }).waitFor();
        const status = await (await api('agent-delegation')).json();
        assert.ok(status.installed && status.enabled && status.plugin.enabled);
        assert.equal((await (await api('settings')).json()).grokbotEnabled, false);
        assert.equal(await install.count(), 0);
        assert.equal(installs.length, 2);
        assert.deepEqual(installs[0], installs[1]);
        assert.deepEqual(Object.keys(installs[1].panel).sort(), ['owner', 'setup']);
        assert.equal(
          (await api('agent-delegation/plugin', installs[0])).ok,
          false,
          'stale install prompt',
        );
        assert.equal(await editor.innerText(), '隔离测试草稿');
        assert.equal(await host.evaluate(() => window.submitCount), 0);
        assert.deepEqual(backendCalls, []);

        // The packaged release always uses the real BDK port. Exercise its Grok-only state in
        // the separate debug run, where the provider URL is isolated by the product itself.
        if (!standalone && !app && resolve(testBinary) === resolve('target/debug/palboo')) {
          assert.ok((await api('settings', { grokbotEnabled: true, grokbotAutoSync: false })).ok);
          assert.ok(
            (await api('agent-delegation', { enabled: false, expectedRevision: status.revision }))
              .ok,
          );
          const config = readFileSync(registration, 'utf8');
          const disabled = config.replace(
            /(\[plugins\.["']task-progress@palboo-local["']\]\s*enabled\s*=\s*)true/,
            '$1false',
          );
          assert.notEqual(disabled, config, 'disable only the fixture plugin');
          writeFileSync(registration, disabled);
          const enable = edge.getByRole('button', { name: '启用插件', exact: true });
          await enable.waitFor();
          assert.equal(await edge.getByRole('button', { name: 'fixture', exact: true }).count(), 0);
          const stale = await api('agent-delegation/plugin', {
            panel: { owner: 'previous-owner', setup: 'enable' },
          });
          assert.equal(stale.ok, false);
          await enable.click();
          await edge.getByRole('button', { name: '隔离 Bot', exact: true }).waitFor();
          assert.equal(await edge.getByRole('button', { name: 'fixture', exact: true }).count(), 0);
          const after = await (await api('agent-delegation')).json();
          assert.ok(after.plugin.enabled && !after.enabled);
          assert.ok((await (await api('settings')).json()).grokbotEnabled);
          assert.equal(installs.length, 3);
          assert.equal(installs[2].panel.setup, 'enable');
          assert.equal(await editor.innerText(), '隔离测试草稿');
          assert.equal(await host.evaluate(() => window.submitCount), 0);
          assert.deepEqual([...new Set(backendCalls)], ['/v1/tools/grokbot__list']);
        }
      } finally {
        if (service.exitCode === null && service.signalCode === null) {
          const exited = once(service, 'exit');
          service.kill();
          await exited;
        }
        await browser.close();
        await chrome.close();
        fixture.closeAllConnections();
        await new Promise((r) => fixture.close(r));
      }
    },
  );
