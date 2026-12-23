/* [INPUT]: Built settings page, synthetic authenticated services and isolated Chromium.
 * [OUTPUT]: External and embedded sizing, shared drafts, language and materials, compact navigation, retired launcher routes, previews and failure evidence for Git preview unpin.
 * [POS]: No real user data, model requests or host restarts.
 * [PROTOCOL]: Keep tests/AGENTS.md in sync. */
import { openSettingsPage } from './settings-navigation.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { readFile, mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { chromium } from 'playwright';
import { emulateMedia, finishAnimations, pausePageClock } from './browser-motion.mjs';
import { fixtureSettings } from './fixtures.mjs';
import { build } from 'esbuild';

test(
  'unified settings retain flat navigation, legacy links, drafts, detail pages and reading without navigation writes',
  { timeout: 300000 },
  async (testContext) => {
    let settings = structuredClone(fixtureSettings),
      rejectNext = false,
      rejectFeature = false,
      rejectSurface = false;
    let delegationEnabled = true;
    let codexUpdatePlanEnabled = false;
    let memoryEnabled = false,
      memoryAvailable = true;
    const writes = [];
    const archiveReads = [];
    const webLibrary = {
      revision: 1,
      enabled: true,
      vault: null,
      attachments: [],
      folders: [],
      sites: [],
    };
    const previewGeometry = [];
    let panelTheme = null;
    let hostLanguage = 'zh-CN';
    let connectionStatus = 'connected';
    const streams = new Set();
    const terminology = {
      entries: [
        {
          id: 'fixture-term',
          name: '合成术语',
          english: 'Fixture',
          definition: '合成释义',
          aliases: [],
          category: ['测试'],
          example: '',
          source: '',
        },
        ...Array.from({ length: 12 }, (_, index) => ({
          id: `reading-${index}`,
          name: `阅读词条 ${index + 1}`,
          english: '',
          definition: '用于验证长释义在词库附近完整阅读，展开不会把页面带回顶部。'.repeat(12),
          aliases: [],
          category: ['阅读测试'],
          example: '',
          source: '',
        })),
      ],
      preferences: {
        enabled: true,
        semantic: false,
        autoExpand: false,
        cardStyle: 'plain',
        mastered: [],
        favorites: [],
        revision: 1,
      },
    };
    let appearance = {
      revision: 1,
      webRevision: 1,
      settingsAdvanced: true,
      hiddenSettingsPreviews: [],
      language: 'zh-CN',
      detached: false,
      alwaysOnTop: true,
      launcherAction: 'inside',
      position: null,
      typography: { mode: 'custom', source: 'body', scale: 100, customSize: 17 },
      ui: {
        width: 500,
        height: 620,
        dockWidth: 688.6875,
        layoutMode: 'workbench',
        open: true,
        dockOpen: true,
        splitRatio: 0.45,
        fontOffset: 0,
        fontSizes: { outline: 17, next: 16, board: 15, model: 14 },
        labelOnly: false,
        promptClickMode: 'fill',
        viewOrder: ['next', 'outline'],
      },
    };
    let surfaces = {
      revision: 1,
      preferences: {
        themes: Object.fromEntries(
          ['sidebar', 'overlay', 'desktop', 'edge'].map((p) => [
            p,
            { theme: 'frosted', liquidVariant: 'regular' },
          ]),
        ),
        edge: { edge: 'right', screen: 'codex', position: 0.64, keepOpen: true },
      },
    };
    const features = {
      mainPlacement: 'sidebar',
      features: ['outline', 'next', 'board', 'model'].map((id) => ({
        id,
        open: true,
        placement: id === 'model' ? 'edge' : 'sidebar',
        owner: id,
        pending: null,
      })),
      layouts: {},
    };
    const tasks = {
      status: '本地看板',
      store: {
        schema: 2,
        revision: 1,
        boardEnabled: true,
        syncEnabled: false,
        bindings: { calendarId: '' },
        columns: [
          { id: 'todo', title: '待办' },
          { id: 'doing', title: '进行中' },
          { id: 'done', title: '完成' },
        ],
        tasks: [],
        inflight: null,
      },
    };
    const view = () => ({
      version: 'fixture',
      configurationRevision: settings.configurationRevision,
      connection: {
        status: connectionStatus,
        targets: [],
        endpoint: 'fixture',
        targetId: 'fixture',
      },
      desktop: { hasAnswer: false, headings: 0 },
      model: { provider: 'api', model: settings.model, available: true },
      panelPreferences: appearance,
      panelTheme,
      panelFontBase: 13,
      settingsAppearance: { theme: panelTheme || 'light', language: hostLanguage },
    });
    const publishTheme = (theme, status = 'connected') => {
      panelTheme = theme;
      connectionStatus = status;
      for (const stream of streams) stream.write('data: ' + JSON.stringify(view()) + '\n\n');
    };
    const server = createServer(async (req, res) => {
      const path = req.url.split('?')[0];
      if (path.startsWith('/api/')) {
        if (req.headers.authorization !== 'Bearer fixture') {
          res
            .writeHead(401, { 'Content-Type': 'application/json' })
            .end('{"message":"unauthorized"}');
          return;
        }
        if (path === '/api/events') {
          res.writeHead(200, { 'Content-Type': 'text/event-stream' });
          res.write('data: ' + JSON.stringify(view()) + '\n\n');
          streams.add(res);
          res.on('close', () => streams.delete(res));
          return;
        }
        let raw = '';
        for await (const chunk of req) raw += chunk;
        const body = raw ? JSON.parse(raw) : null;
        if (path === '/api/settings/preview') {
          const hidden = new Set(appearance.hiddenSettingsPreviews);
          if (body.expanded) hidden.delete(body.page);
          else hidden.add(body.page);
          appearance.hiddenSettingsPreviews = [...hidden];
          res.end(JSON.stringify({ ok: true }));
          return;
        }
        if (
          body &&
          !['state', 'status'].includes(body.op) &&
          !(path === '/api/chat-archive' && body.op === 'list') &&
          !(body.op === 'bots-catalog' && !body.refresh)
        )
          writes.push({ path, body });
        let value;
        if (path === '/api/app-mode') {
          value = {
            mode: 'development',
            preferredMode: 'development',
            revision: 1,
            source: '/tmp/palboo fixture',
            node: '/tmp/node',
            releaseAvailable: true,
          };
        } else if (path === '/api/app-update') {
          value = { currentVersion: '1.3.0', revision: 1, canInstall: false, checked: false };
        } else if (path === '/api/backup') {
          value = {
            targets: [
              { id: 'current', label: '当前运行环境', current: true, path: '/fixture/local' },
            ],
            sections: [],
            canUndo: false,
          };
        } else if (path === '/api/web-library') {
          assert.equal(req.method, 'GET');
          value = webLibrary;
        } else if (path === '/api/chat-archive') {
          archiveReads.push(body.op);
          value = { total: 1, groups: [{ cli: 'codex', count: 1 }], projects: [] };
        } else if (path === '/api/agent-delegation/master') {
          if (body) delegationEnabled = body.enabled;
          value = { enabled: delegationEnabled };
        } else if (path === '/api/codex/cross-agent-memory') {
          if (body) memoryEnabled = body.enabled;
          value = { enabled: memoryEnabled, available: memoryAvailable };
        } else if (path === '/api/codex/update-plan') {
          if (body) codexUpdatePlanEnabled = body.enabled;
          value = { enabled: codexUpdatePlanEnabled };
        } else if (path === '/api/settings') {
          if (body) {
            if (rejectNext) {
              rejectNext = false;
              res
                .writeHead(409, { 'Content-Type': 'application/json' })
                .end('{"message":"合成保存失败"}');
              return;
            }
            settings = {
              ...settings,
              ...body,
              configurationRevision: settings.configurationRevision + 1,
            };
            if (typeof body.enabled === 'boolean') {
              const next = features.features.find((entry) => entry.id === 'next');
              if (next) next.closing = !body.enabled;
            }
          }
          value = settings;
        } else if (path === '/api/features') {
          if (body?.op === 'move' && rejectFeature) {
            rejectFeature = false;
            res
              .writeHead(409, { 'Content-Type': 'application/json' })
              .end('{"message":"合成功能位置保存失败"}');
            return;
          }
          if (body?.id === 'git-history' && body.op === 'move') {
            features.features = features.features.filter((entry) => entry.id !== body.id);
            features.features.push({
              id: body.id,
              open: true,
              placement: body.placement,
              owner: 'git-owner',
              pending: null,
            });
          }
          if (body?.op === 'unpin') {
            const write = writes.at(-1);
            res.once('finish', () => {
              write.replyStatus = res.statusCode;
            });
            const pinned = features.features.find((entry) => entry.id === 'git-history');
            if (!pinned || pinned.id !== body.id || pinned.owner !== body.owner) {
              res
                .writeHead(409, { 'Content-Type': 'application/json' })
                .end('{"message":"功能归属已变化"}');
              return;
            }
            features.features = features.features.filter((entry) => entry !== pinned);
          }
          if (body?.op === 'main-placement') {
            features.mainPlacement = body.placement;
            for (const entry of features.features)
              if (entry.placement !== 'edge') entry.placement = body.placement;
          }
          if (body?.op === 'main-layout') features.layouts[body.placement] = body.layout;
          value =
            body?.op === 'bots-catalog'
              ? {
                  stale: false,
                  bots: [{ id: 'current-review', name: '代码审查', available: true }],
                }
              : features;
        } else if (path === '/api/surfaces') {
          if (body?.op === 'save') {
            if (rejectSurface) {
              rejectSurface = false;
              res
                .writeHead(409, { 'Content-Type': 'application/json' })
                .end('{"message":"合成材质保存失败"}');
              return;
            }
            surfaces = {
              ...surfaces,
              revision: surfaces.revision + 1,
              preferences: {
                ...surfaces.preferences,
                themes: body.theme
                  ? { ...surfaces.preferences.themes, [body.placement]: body.theme }
                  : surfaces.preferences.themes,
                edge: { ...surfaces.preferences.edge, ...body.edge },
              },
            };
          }
          value = { ...surfaces, effectiveThemes: surfaces.preferences.themes };
        } else if (path === '/api/surfaces/displays')
          value = { screens: [], nativeGlassAvailable: true };
        else if (path === '/api/appearance') {
          if (body)
            appearance = {
              ...appearance,
              ...body,
              ui: { ...appearance.ui, ...body.ui },
              revision: appearance.revision + 1,
            };
          value = appearance;
        } else if (path === '/api/terminology') {
          if (body?.action === 'settings') {
            assert.equal(body.revision, terminology.preferences.revision);
            const { action, revision, ...patch } = body;
            assert.equal(
              Object.keys(patch).length,
              1,
              'a term preference saves only its own field',
            );
            Object.assign(terminology.preferences, patch, { revision: revision + 1 });
          }
          if (body?.action === 'master') terminology.preferences.mastered = [body.id];
          if (body?.action === 'restore') terminology.preferences.mastered = [];
          value = terminology;
        } else if (path === '/api/tasks/state') value = tasks;
        else if (path === '/api/performance')
          value = {
            preferences: { integrationEnabled: true, monitoringEnabled: false, revision: 0 },
            connectionStatus: 'connected',
            sample: null,
          };
        else if (path === '/api/dev/sources')
          value = {
            active: '/fixture/main',
            loaded: true,
            connected: true,
            resource: 'fixture',
            sources: [
              { path: '/fixture/main', branch: 'main', commit: '1234567', dirty: false },
              {
                path: '/fixture/a-long-worktree-path-for-menu-width-and-wrapping-checks',
                branch: 'codex/long-source-name',
                commit: '7654321',
                dirty: false,
              },
            ],
          };
        else if (path === '/api/model-control/state')
          value = {
            revision: 1,
            preferences: { enabled: true, pinned: [], presets: [] },
            snapshot: {
              target: null,
              models: [],
              current: null,
              revision: 'fixture',
              status: 'waiting',
              message: '',
            },
          };
        else value = { ok: true };
        res.writeHead(200, { 'Content-Type': 'application/json' }).end(JSON.stringify(value));
        return;
      }
      try {
        const data = await readFile(
          join(process.cwd(), 'target/web', path === '/' ? 'index.html' : path),
        );
        res
          .writeHead(200, {
            'Content-Type': path.endsWith('.js')
              ? 'text/javascript'
              : path.endsWith('.css')
                ? 'text/css'
                : path.endsWith('.svg')
                  ? 'image/svg+xml'
                  : path.endsWith('.png')
                    ? 'image/png'
                    : 'text/html',
          })
          .end(data);
      } catch {
        res.writeHead(404).end();
      }
    });
    await new Promise((r) => server.listen(0, '127.0.0.1', r));
    const origin = `http://127.0.0.1:${server.address().port}`;
    let browserServer, cleanupPromise;
    const cleanup = () =>
      (cleanupPromise ||= (async () => {
        server.closeAllConnections();
        await Promise.all([browserServer?.kill(), new Promise((r) => server.close(r))]);
      })());
    testContext.after(cleanup);
    browserServer = await chromium.launchServer({
      headless: true,
      executablePath: process.env.PALBOO_CHROME_BIN || undefined,
    });
    const browser = await chromium.connect(browserServer.wsEndpoint());
    const context = await browser.newContext({
      viewport: { width: 420, height: 800 },
      reducedMotion: 'reduce',
      colorScheme: 'dark',
    });
    const page = await context.newPage();
    page.setDefaultTimeout(8000);
    const errors = [];
    page.on('pageerror', (e) => errors.push(e.stack ?? e.message));
    const category = (id) => openSettingsPage(page, id);
    const expectGeneralTypography = async (advanced) => {
      const type = (selector) =>
        page.locator(selector).evaluate((node) => {
          const { fontSize, fontWeight, lineHeight } = getComputedStyle(node);
          return [fontSize, fontWeight, lineHeight];
        });
      assert.deepEqual(
        await type(
          ':is(.settings-page-heading > h1.settings-page-title, .settings-nav-trigger):visible',
        ),
        ['24px', '600', '32px'],
      );
      assert.deepEqual(await type('#app-update-title'), ['14px', '400', '21px']);
      for (const selector of [
        '#connection-title',
        ...(advanced ? [] : ['#settings-backup > h2']),
      ]) {
        assert.deepEqual(await type(selector), ['16px', '600', '24px'], selector);
      }
      for (const selector of ['#app-update-version', '#connection-title + [role="status"]']) {
        assert.deepEqual(await type(selector), ['13px', '400', '21.45px'], selector);
      }
    };
    const openModel = async () => {
      await category('next');
      await page.locator('#next-codex-model').waitFor();
    };
    const roundTrip = async () => {
      const current = await page.locator('.settings-app').getAttribute('data-settings-category');
      await category(current === 'overview' ? 'general' : 'overview');
      await category(current);
    };
    const themeButton = (name) =>
      page
        .locator('.settings-theme-menu')
        .getByRole('button', { name, exact: true, includeHidden: true });
    const chooseTheme = async (name, target = page) => {
      await target.locator('.settings-theme-trigger').click();
      await target
        .getByRole('group', { name: '设置页主题' })
        .getByRole('button', { name, exact: true })
        .click();
      await target.waitForFunction(
        () => !document.querySelector('.settings-theme-trigger').disabled,
      );
    };
    const expectTheme = async (theme) => {
      await page.waitForFunction(
        (expected) =>
          document.documentElement.dataset.settingsTheme === expected &&
          getComputedStyle(document.documentElement).colorScheme === expected &&
          getComputedStyle(document.documentElement).backgroundColor ===
            (expected === 'light' ? 'rgb(255, 255, 255)' : 'rgb(0, 0, 0)'),
        theme,
      );
      assert.equal(
        await page.evaluate(() => getComputedStyle(document.documentElement).backgroundColor),
        theme === 'light' ? 'rgb(255, 255, 255)' : 'rgb(0, 0, 0)',
      );
      assert.equal(
        await page.locator('.settings-brand img').count(),
        0,
        'the header uses one integrated wordmark without a separate icon',
      );
      assert.equal(await page.getByRole('link', { name: /^Palboo (设置|开发版)$/ }).count(), 1);
      await page.waitForFunction(
        (expected) => {
          const wordmark = document.querySelector('.settings-wordmark');
          const brand = document.querySelector('.settings-brand');
          const eyes = wordmark.querySelectorAll('[data-brand-eyes] rect');
          return (
            getComputedStyle(wordmark).fill === expected &&
            getComputedStyle(brand).color === expected &&
            eyes.length === 2 &&
            Array.from(eyes).every((eye) => getComputedStyle(eye).fill === expected)
          );
        },
        theme === 'light' ? 'rgb(31, 35, 40)' : 'rgb(236, 236, 236)',
      );
    };
    try {
      await verifySettingsScale(browser, origin);
      await context.addInitScript(() => {
        localStorage.setItem('buddy-settings-mode', 'simple');
        sessionStorage.setItem('palboo-settings-embedded', 'true');
      });
      await page.goto(origin + '/#token=fixture');
      await page.getByRole('switch', { name: '启用回答大纲', exact: true }).waitFor();
      await category('general');
      const language = page.locator('#interface-language');
      const advancedSettings = page.getByRole('switch', { name: '高级设置', exact: true });
      assert.equal(
        await page.locator('.settings-system-trigger, #settings-system-menu').count(),
        0,
      );
      assert.equal(await language.isVisible(), true);
      assert.equal(await advancedSettings.isVisible(), true);
      await page.evaluate(() => (location.hash = '#settings-general/settings-advanced'));
      await page.locator('#settings-advanced:focus').waitFor();
      await advancedSettings.click();
      await page.locator('.settings-app[data-settings-advanced="false"]').waitFor();
      assert.equal(await page.locator('#startup-mode').isVisible(), false);
      assert.equal(await page.locator('#settings-lifecycle-more').isVisible(), false);
      assert.equal(await page.locator('#settings-app-update').isVisible(), true);
      assert.equal(await language.isVisible(), false);
      assert.equal(await page.locator('#app-mode').isVisible(), false);
      assert.equal(await page.locator('#app-mode-source').isVisible(), false);
      assert.equal(await page.locator('.settings-header-tools > a').count(), 2);
      await page.evaluate(() => (location.hash = '#settings-general/interface-language'));
      await page.getByRole('link', { name: '此选项在高级设置中', exact: true }).waitFor();
      await category('general');
      await page.locator('#settings-backup #backup-file').waitFor();
      assert.equal(await page.locator('#next-codex-model').isVisible(), false);
      await expectGeneralTypography(false);
      assert.deepEqual(await page.locator('.settings-nav-group:last-child a').allTextContents(), [
        '通用',
      ]);
      assert.equal(
        await page.locator('#settings-model > summary, #settings-backup > summary').count(),
        0,
      );
      assert.equal(await page.locator('#settings-connection').isVisible(), false);
      assert.equal(await page.locator('#settings-dev').isVisible(), false);
      await page.evaluate(() => (location.hash = '#settings-model'));
      await page.locator('#next-codex-model:focus').waitFor();
      await page.locator('#next-codex-model').waitFor();
      assert.equal(await page.locator('#settings-limits').isVisible(), false);
      await page.evaluate(() => (location.hash = '#settings-backup'));
      await page.locator('#settings-backup:focus').waitFor();
      await page.locator('#backup-file').waitFor();
      assert.equal(await page.locator('#backup-restore').isVisible(), false);
      assert.equal(await page.locator('#backup-export-options').isVisible(), false);
      await page.evaluate(() => (location.hash = '#settings-connection'));
      await page.getByRole('link', { name: '此选项在高级设置中', exact: true }).waitFor();
      assert.equal(await page.locator('#connection-diagnostics').isVisible(), false);
      assert.equal(
        await page.locator('#settings-connection').getByRole('link', { name: '聊天归档' }).count(),
        0,
      );
      hostLanguage = 'en';
      publishTheme(panelTheme, 'unresponsive');
      const connectionAlert = page
        .locator('#settings-feedback-center [role="alert"]')
        .filter({ hasText: '页面暂未响应' });
      await connectionAlert.waitFor();
      assert.equal(
        await page.locator('html').getAttribute('lang'),
        'zh-CN',
        'the saved language also applies in ordinary mode',
      );
      hostLanguage = 'zh-CN';
      assert.equal(await page.locator('#settings-connection').isVisible(), false);
      await connectionAlert.locator('../..').getByRole('button', { name: '关闭提示' }).click();
      await connectionAlert.waitFor({ state: 'hidden' });
      assert.equal(
        await page.locator('#connection-diagnostics').isVisible(),
        false,
        'ordinary mode keeps diagnostics hidden even when unresponsive',
      );
      assert.equal(await page.locator('#cdp-endpoint').isVisible(), false);
      await page.evaluate(() => {
        location.hash = '#settings-performance';
      });
      await page.getByRole('link', { name: '此选项在高级设置中', exact: true }).waitFor();
      publishTheme(panelTheme, 'connected');
      await category('overview');
      assert.equal(await page.locator('#settings-surface-materials').isVisible(), false);
      assert.equal(await page.getByLabel('材质位置', { exact: true }).isVisible(), false);
      assert.equal(await page.locator('.settings-theme-trigger').count(), 0);
      await category('overview');
      assert.equal(
        await page.getByRole('button', { name: '页面浮层', exact: true }).isVisible(),
        true,
      );
      assert.equal(await page.locator('#feature-placements').isVisible(), true);
      assert.equal(await page.locator('#main-layout').isVisible(), false);
      assert.equal(await page.locator('#current-layout-preset').isVisible(), true);
      assert.equal(await page.locator('#settings-surfaces-more').isVisible(), false);
      const edgeSettings = page.locator('#settings-surfaces #edge-position');
      await edgeSettings.waitFor();
      assert.equal(await edgeSettings.locator('summary').count(), 0);
      assert.equal(await edgeSettings.getByRole('combobox').count(), 1);
      const edgeSide = edgeSettings.getByLabel('贴边边缘', { exact: true });
      assert.ok(
        await edgeSide.evaluate((node) =>
          Boolean(
            document.getElementById('current-layout-preset').compareDocumentPosition(node) &
            Node.DOCUMENT_POSITION_FOLLOWING,
          ),
        ),
        'ordinary edge placement follows the layout preset',
      );
      assert.equal(await edgeSide.locator('option[value="top"]').textContent(), '顶部 / 刘海');
      await edgeSide.selectOption('left');
      await page.waitForFunction(() => !document.getElementById('edge-side').disabled);
      assert.deepEqual(surfaces.preferences.edge, {
        edge: 'left',
        screen: 'codex',
        position: 0.64,
        keepOpen: true,
      });
      await edgeSide.selectOption('right');
      await page.waitForFunction(() => !document.getElementById('edge-side').disabled);
      assert.equal(await edgeSettings.getByRole('slider').count(), 0);
      assert.equal(await edgeSettings.getByRole('switch').count(), 0);
      const rows = page.locator('#feature-placements');
      await page.waitForFunction(
        () =>
          document.querySelectorAll('#feature-placements select[id^="placement-"]').length === 9,
      );
      assert.equal(
        await rows
          .locator('#placement-model')
          .locator('xpath=ancestor::div[contains(@class, "settings-row")]')
          .getByRole('switch')
          .count(),
        1,
      );
      const delegation = rows.getByRole('switch', { name: '启用Agent 委派', exact: true });
      const delegationPlacement = rows.locator('#placement-bots');
      await delegation.waitFor();
      const savedDelegationPlacement = await delegationPlacement.inputValue();
      const beforeDelegation = settings.grokbotEnabled;
      await delegation.click();
      await delegationPlacement.waitFor({ state: 'hidden' });
      assert.equal(delegationEnabled, false);
      assert.equal(settings.grokbotEnabled, beforeDelegation);
      await delegation.click();
      await delegationPlacement.waitFor();
      assert.equal(delegationEnabled, true);
      assert.equal(await delegationPlacement.inputValue(), savedDelegationPlacement);
      const nextPlacement = rows.locator('#placement-next');
      const nextSwitch = rows.getByRole('switch', { name: '启用下一步建议', exact: true });
      const savedNextPlacement = await nextPlacement.inputValue();
      assert.equal(await nextPlacement.isVisible(), true);
      const setNextEnabled = async (enabled) => {
        await Promise.all([
          page.waitForResponse(
            (response) =>
              response.url().endsWith('/api/settings') &&
              response.request().postDataJSON()?.enabled === enabled &&
              response.ok(),
          ),
          nextSwitch.click(),
        ]);
      };
      await setNextEnabled(false);
      assert.equal(await nextPlacement.isVisible(), false);
      await setNextEnabled(true);
      await nextPlacement.waitFor();
      assert.equal(await nextPlacement.inputValue(), savedNextPlacement);
      const placementBox = await nextPlacement.boundingBox();
      assert.ok(placementBox && placementBox.width <= 104, 'placement menu uses compact width');
      assert.equal(
        await rows.locator('#placement-model option[value="edge"]').textContent(),
        '贴边',
      );
      if (process.env.PALBOO_TEST_SCREENSHOTS === '1') {
        await mkdir('target/reports', { recursive: true });
        await page.evaluate(() => scrollTo({ top: 0, behavior: 'instant' }));
        await page.screenshot({
          path: 'target/reports/settings-ordinary-compact-placements.png',
          fullPage: true,
        });
      }
      await page.evaluate(() => scrollTo({ top: 0, behavior: 'instant' }));
      await page.getByRole('button', { name: '收起工作台预览', exact: true }).click();
      const showOrdinaryPreview = page.getByRole('button', {
        name: '显示工作台预览',
        exact: true,
      });
      const layoutBox = await page.locator('#settings-surfaces').boundingBox();
      const featureBox = await page.locator('#settings-features').boundingBox();
      const previewButton = await showOrdinaryPreview.boundingBox();
      assert.ok(previewButton.y < layoutBox.y && layoutBox.y < featureBox.y);
      const previewTitle = await page
        .locator('.settings-page-heading > h1:visible, .settings-nav-trigger:visible')
        .boundingBox();
      assert.ok(
        Math.abs(previewButton.x - previewTitle.x - previewTitle.width) < 1,
        'preview action follows the compact directory trigger',
      );
      assert.ok(
        Math.abs(
          previewTitle.y + previewTitle.height / 2 - previewButton.y - previewButton.height / 2,
        ) < 1,
      );
      assert.equal(await showOrdinaryPreview.locator('svg[data-icon="eye-off"]').count(), 1);
      const ordinaryLinks = await context.newPage();
      try {
        await ordinaryLinks.route('**/api/features', async (route) => {
          const response = await route.fetch();
          const snapshot = await response.json();
          for (const entry of snapshot.features || []) {
            if (entry.placement === 'edge') entry.placement = snapshot.mainPlacement;
          }
          await route.fulfill({ response, json: snapshot });
        });
        await ordinaryLinks.goto(origin + '/?open=layout-presets');
        await ordinaryLinks.getByRole('region', { name: '布局预设', exact: true }).waitFor();
        await ordinaryLinks.getByRole('button', { name: '返回设置', exact: true }).click();
        assert.equal(await ordinaryLinks.locator('#edge-position').isVisible(), false);
        assert.equal(
          await ordinaryLinks.getByRole('button', { name: '管理布局预设', exact: true }).count(),
          0,
        );
        await ordinaryLinks.evaluate(() => (location.hash = '#settings-surfaces/dock-width'));
        await ordinaryLinks.getByRole('link', { name: '此选项在高级设置中', exact: true }).click();
        await ordinaryLinks.locator('#settings-advanced:focus').waitFor();
        assert.equal(
          await ordinaryLinks.locator('.settings-app').getAttribute('data-settings-category'),
          'general',
        );
        await ordinaryLinks.evaluate(() => (location.hash = '#settings-surfaces/edge-screen'));
        await ordinaryLinks
          .getByRole('link', { name: '此选项在高级设置中', exact: true })
          .waitFor();
        await ordinaryLinks.evaluate(() => (location.hash = '#settings-surfaces/edge-side'));
        await ordinaryLinks.locator('#edge-side:focus').waitFor();
        await ordinaryLinks.evaluate(() => (location.hash = '#settings-surfaces/edge-position'));
        await ordinaryLinks.waitForFunction(() =>
          document.activeElement?.closest('#settings-surfaces #edge-position'),
        );
        await ordinaryLinks.evaluate(() => (location.hash = '#settings-surfaces/sidebar-dots'));
        await ordinaryLinks.locator('#settings-surfaces:focus').waitFor();
        await ordinaryLinks.evaluate(() => (location.hash = '#settings-surfaces/placement-next'));
        await ordinaryLinks.locator('#placement-next:focus').waitFor();
      } finally {
        await ordinaryLinks.close();
      }
      if (await showOrdinaryPreview.count()) await showOrdinaryPreview.click();
      const ordinaryPreview = page.locator('[data-preview-kind="workspace"]');
      const materials = ordinaryPreview.getByRole('group', { name: '演示材质', exact: true });
      const savedWorkspace = ordinaryPreview.locator(
        '[data-preview-workspace][data-material="frosted"]',
      );
      await savedWorkspace.waitFor();
      assert.equal(await materials.count(), 0);
      const hideOrdinaryPreview = page.getByRole('button', { name: '收起工作台预览', exact: true });
      const openToggle = await hideOrdinaryPreview.boundingBox();
      assert.equal(await hideOrdinaryPreview.locator('svg[data-icon="eye"]').count(), 1);
      const previewBox = await ordinaryPreview.boundingBox();
      assert.ok(openToggle.y < previewBox.y, 'overview preview expands below its toggle');
      for (const name of ['演示页面浮层', '演示侧栏', '重置预览']) {
        await ordinaryPreview.getByRole('button', { name, exact: true }).click();
        await savedWorkspace.waitFor();
        assert.equal(await materials.count(), 0);
      }
      assert.equal(
        await page.locator('#main-placement button[aria-pressed="true"]').textContent(),
        '侧栏',
      );
      await category('general');
      await advancedSettings.click();
      await page.locator('.settings-app[data-settings-advanced="true"]').waitFor();
      assert.equal(await page.locator('#startup-mode').isVisible(), true);
      await category('overview');
      await savedWorkspace.waitFor();
      assert.equal(await materials.count(), 0);
      await page.getByRole('button', { name: '收起工作台预览', exact: true }).click();
      await page.evaluate(() => {
        location.hash = '#settings-appearance/theme-edge';
      });
      await page.getByLabel('贴边 / 刘海主题', { exact: true }).waitFor();
      assert.equal(await page.locator('#settings-surface-materials > summary').count(), 0);
      await page.getByLabel('材质位置', { exact: true }).selectOption('sidebar');
      assert.deepEqual(
        writes.map(({ path, body }) => [path, body.settingsAdvanced ?? body.edge ?? body.enabled]),
        [
          ['/api/appearance', false],
          ['/api/surfaces', { edge: 'left' }],
          ['/api/surfaces', { edge: 'right' }],
          ['/api/agent-delegation/master', false],
          ['/api/agent-delegation/master', true],
          ['/api/settings', false],
          ['/api/settings', true],
          ['/api/appearance', true],
        ],
      );
      writes.length = 0;
      await category('overview');
      const featureGroups = {
        对话与模型: ['常用提示词', '提示词优化', '下一步建议', '模型切换'],
        阅读与理解: ['回答大纲', '术语释义', '阅读与网页'],
        任务与协作: ['任务清单', 'Agent 委派', 'Codex 步骤清单', '跨 Agent 记忆增强'],
        历史记录: ['Git', '聊天归档'],
      };
      const featureNames = Object.values(featureGroups).flat();
      const directoryNames = [
        '总览',
        ...featureNames,
        '启停反馈',
        '通用',
        'Codex 连接',
        '备份与恢复',
      ];
      {
        await page.locator('.settings-nav-trigger').click();
        const directory = page.locator('.settings-nav-children');
        const links = directory.locator('a:visible');
        assert.deepEqual(await links.allTextContents(), directoryNames);
        assert.equal(await directory.locator('button, h2').count(), 0);
        const left = await links.nth(1).boundingBox();
        const right = await links.nth(2).boundingBox();
        assert.equal(left.y, right.y);
        assert.ok(left.x + left.width <= right.x);
        await page.keyboard.press('Escape');

        const compactViewport = page.viewportSize();
        await page.setViewportSize({ width: 827, height: 914 });
        await page.locator('.settings-category-links:not([inert])').waitFor();
        await links.first().waitFor();
        assert.deepEqual(await links.allTextContents(), directoryNames);
        const hierarchy = await links.evaluateAll((items) =>
          items.map((link, index) => ({
            weight: getComputedStyle(link).fontWeight,
            gap: index
              ? link.getBoundingClientRect().top - items[index - 1].getBoundingClientRect().bottom
              : 0,
            active: link.hasAttribute('aria-current'),
          })),
        );
        assert.deepEqual(await directory.locator('.settings-nav-label').allTextContents(), [
          '界面',
          '功能',
          '系统',
        ]);
        assert.equal(hierarchy.find((row) => row.active).weight, '500');
        assert.equal(hierarchy[1].weight, '400');
        assert.equal(hierarchy.at(-1).weight, '400');
        for (const index of [1, directoryNames.indexOf('通用')]) {
          assert.ok(hierarchy[index].gap > hierarchy[2].gap);
        }
        const optimizeLink = directory.getByRole('link', { name: '提示词优化', exact: true });
        await optimizeLink.focus();
        await page.keyboard.press('Enter');
        await page.locator('.settings-app[data-settings-category="prompt-enhancement"]').waitFor();
        assert.equal(await directory.locator('[aria-current="page"]').textContent(), '提示词优化');
        await category('overview');
        await page.setViewportSize(compactViewport);
      }
      const sideChatSwitchNames = ['启用带回原主聊天', '启用创建独立聊天'];
      const overviewSwitchCount = featureNames.length + sideChatSwitchNames.length;
      // 冷打开页面级链接包含预览；随后切页仍保留阅读位置，字段链接仍直接定位。
      const landing = await context.newPage();
      try {
        await landing.setViewportSize({ width: 1360, height: 900 });
        await landing.goto(origin + '/#settings-surfaces/main-placement');
        const mainPlacement = landing.getByRole('button', { name: '侧栏', exact: true });
        await mainPlacement.waitFor();
        await landing.waitForFunction(() => document.activeElement?.id === 'main-placement');
        const firstControl = await mainPlacement.boundingBox();
        assert.ok(
          firstControl.y >= 0 && firstControl.y + firstControl.height <= 900,
          'legacy layout link focuses the position control',
        );
        assert.equal(
          await landing.locator('#settings-preview-shell').evaluate((node) => node.inert),
          true,
        );
        const layout = await landing.locator('.settings-layout').boundingBox();
        const body = await landing.locator('.settings-content').boundingBox();
        const headingSize = await landing
          .locator('.settings-page-heading > h1')
          .evaluate((node) => getComputedStyle(node).fontSize);
        await landing.getByRole('link', { name: '总览', exact: true }).click();
        for (const [locator, previous] of [
          ['.settings-layout', layout],
          ['.settings-content', body],
        ]) {
          const current = await landing.locator(locator).boundingBox();
          assert.equal(current.x, previous.x);
          assert.equal(current.width, previous.width);
        }
        assert.equal(
          await landing
            .locator('.settings-page-heading > h1')
            .evaluate((node) => getComputedStyle(node).fontSize),
          headingSize,
        );
        await landing.getByRole('link', { name: '总览', exact: true }).click();
        const pageName = await landing.locator('.settings-page-heading > h1').boundingBox();
        const eye = await landing.locator('.settings-preview-title:visible').boundingBox();
        assert.ok(
          Math.abs(eye.x - pageName.x - pageName.width - 8) < 1,
          'eye follows the page name by 8px',
        );
        assert.ok(Math.abs(eye.y + eye.height / 2 - pageName.y - pageName.height / 2) < 1);
        await landing.getByRole('button', { name: '显示工作台预览', exact: true }).click();
        await landing.locator('.settings-preview').waitFor();
        await landing.evaluate(() => document.fonts.ready);
        await landing.evaluate(
          () =>
            new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve))),
        );
        const preview = await landing.locator('.settings-preview').boundingBox();
        assert.ok(preview.width > 0 && preview.height > 0, JSON.stringify(preview));
        assert.equal(writes.length, 0, 'opening the layout page does not save settings');
        await landing.evaluate(() => scrollTo({ top: 450, behavior: 'instant' }));
        const reading = await landing.evaluate(() => scrollY);
        assert.ok(reading > 100);
        await landing.getByRole('link', { name: '通用', exact: true }).click();
        await landing.getByRole('link', { name: '总览', exact: true }).click();
        assert.ok(Math.abs((await landing.evaluate(() => scrollY)) - reading) < 3);
        await landing.goto(origin + '/#settings-surfaces/dock-width');
        await landing.waitForFunction(() => document.activeElement?.id === 'dock-width');
        const field = await landing.locator('#dock-width').boundingBox();
        assert.ok(field.y >= 0 && field.y + field.height <= 900, JSON.stringify(field));
        assert.equal(writes.length, 0, 'page and field navigation leave preferences unchanged');
        await landing.setViewportSize({ width: 320, height: 568 });
        await landing.goto(origin + '/#settings-overview');
        await landing.reload();
        await landing.getByRole('button', { name: '侧栏', exact: true }).waitFor();
        await landing.locator('.settings-preview:visible').waitFor();
        await Promise.all([
          landing.waitForResponse(
            (response) => response.url().endsWith('/api/settings/preview') && response.ok(),
          ),
          landing.getByRole('button', { name: '收起工作台预览', exact: true }).click(),
        ]);
        assert.deepEqual(appearance.hiddenSettingsPreviews, ['overview']);
        await landing.evaluate(() => localStorage.removeItem('palboo.settings.preview.overview'));
        await landing.reload();
        await landing.getByRole('button', { name: '显示工作台预览', exact: true }).waitFor();
        assert.equal(await landing.locator('.settings-preview:visible').count(), 0);
        const narrowPlacement = landing.locator('#main-placement');
        await narrowPlacement.waitFor();
        const shortFirst = await narrowPlacement.boundingBox();
        assert.ok(
          shortFirst.y >= 0 && shortFirst.y + shortFirst.height <= 568,
          JSON.stringify(shortFirst),
        );
        await landing.getByRole('button', { name: '显示工作台预览', exact: true }).click();
        await landing.locator('.settings-preview:visible').waitFor();
        await landing.getByRole('button', { name: '收起工作台预览', exact: true }).click();
        assert.equal(await landing.locator('.settings-preview:visible').count(), 0);
      } finally {
        await landing.close();
      }
      assert.equal(await themeButton('自动').getAttribute('aria-pressed'), 'true');
      await expectTheme('dark'); // Before Codex is known, the browser supplies the fallback.
      await emulateMedia(page, { colorScheme: 'light' });
      await expectTheme('light');
      publishTheme('dark');
      await expectTheme('dark'); // The host wins even when the browser prefers light.
      publishTheme(null, 'unresponsive');
      await page
        .locator('#settings-feedback-center')
        .getByRole('link', { name: 'Codex 连接', exact: true })
        .click();
      await page.locator('.settings-app[data-settings-category="connection"]').waitFor();
      await page.locator('#connect-codex-manual').waitFor();
      await page.locator('#settings-connection:focus').waitFor();
      await expectTheme('dark'); // A missing host theme retains the last valid snapshot.
      publishTheme('light');
      await expectTheme('light');
      await emulateMedia(page, { colorScheme: 'dark' });
      await expectTheme('light');
      assert.equal(writes.length, 0, 'theme subscription never writes business preferences');
      await page.setViewportSize({ width: 620, height: 740 });
      await category('general');
      const lifecycle = page.locator('#settings-lifecycle-more');
      assert.equal(await lifecycle.locator('summary').count(), 0);
      assert.equal(
        await page
          .locator('#settings-model, #settings-backup, #settings-connection')
          .filter({ visible: true })
          .count(),
        0,
      );
      await expectGeneralTypography(true);
      assert.equal(await lifecycle.isVisible(), false);
      await category('lifecycle');
      await lifecycle.locator('#lifecycle-display').waitFor();
      assert.equal(await lifecycle.getByRole('heading', { name: '启停反馈' }).count(), 0);
      assert.equal(await lifecycle.getByText(/下方为演示预览/).count(), 0);
      await page.getByRole('button', { name: '收起联动预览', exact: true }).waitFor();
      await lifecycle.getByRole('button', { name: '播放启动', exact: true }).waitFor();
      await category('general');
      const updateButton = page.getByRole('button', { name: '检查更新', exact: true });
      await updateButton.scrollIntoViewIfNeeded();
      const updateBox = await updateButton.boundingBox();
      assert.ok(
        updateBox.y >= 0 && updateBox.y + updateBox.height < 740,
        'update remains reachable in General',
      );
      assert.equal(await page.locator('#app-mode').isVisible(), true);
      await category('connection');
      assert.equal(
        await page.locator('#settings-connection .settings-connection-row').evaluate((node) => {
          const centers = [...node.children].map((child) => {
            const rect = child.getBoundingClientRect();
            return rect.y + rect.height / 2;
          });
          return Math.abs(centers[0] - centers[1]) <= 1;
        }),
        true,
        'connection heading and actions align in desktop mode',
      );
      await page.getByRole('button', { name: '持续暂停', exact: true }).waitFor();
      assert.equal(await page.locator('#connection-diagnostics').isVisible(), true);
      assert.equal(await page.locator('#connection-diagnostics details').count(), 0);
      assert.equal(await page.locator('#cdp-endpoint').isVisible(), true);
      assert.equal(
        await page.locator('#settings-connection').getByRole('link', { name: '聊天归档' }).count(),
        0,
      );
      assert.deepEqual(archiveReads, [], 'the archive page is not read in the background');
      await Promise.all([
        page.waitForResponse(
          (response) => response.url().endsWith('/api/chat-archive') && response.ok(),
        ),
        category('chat-archive'),
      ]);
      await page
        .locator('.settings-form-column')
        .getByRole('combobox', { name: '聊天来源', exact: true })
        .waitFor();
      assert.deepEqual(archiveReads, ['list']);
      await page.locator('.feature-archive-example').waitFor();
      assert.equal(await page.locator('#settings-preview-shell .preview-status').count(), 0);
      assert.equal(
        await page.getByRole('button', { name: '预览归档', exact: true }).isEnabled(),
        false,
      );
      await page.evaluate(() => {
        location.hash = 'settings-performance';
      });
      await page.getByRole('switch', { name: '性能监测' }).waitFor();
      assert.equal(await page.locator('#connection-diagnostics').isVisible(), true);
      assert.equal(await page.getByLabel('本机调试端口', { exact: true }).isVisible(), true);
      await page.evaluate(() => (location.hash = '#settings-backup/backup-file'));
      await page.locator('#backup-file:focus').waitFor();
      const restore = page.locator('#backup-file');
      await restore.waitFor();
      const restoreBox = await restore.boundingBox();
      assert.ok(
        restoreBox.y >= 0 && restoreBox.y + restoreBox.height < 740,
        'restore starts on the first screen',
      );
      assert.equal(await restore.isVisible(), true);
      assert.equal(await page.getByRole('region', { name: '在本机环境间复制' }).count(), 0);
      await page.setViewportSize({ width: 420, height: 800 });
      assert.equal(writes.length, 0, 'the compact System and legacy routes never write');
      await category('overview');
      assert.equal(
        await page.locator('#settings-surfaces summary, #settings-fonts summary').count(),
        0,
      );
      assert.equal(await page.locator('#settings-launcher, #launcher-double-action').count(), 0);
      await page.locator('#typography-surface').waitFor();
      assert.equal(await page.locator('#typography-surface option[value=settings]').count(), 0);
      const hierarchy = await page.evaluate(() => {
        const style = (selector) => getComputedStyle(document.querySelector(selector));
        return {
          pageWeight: style('.settings-page-title').fontWeight,
          sectionWeight: style('#settings-fonts > h2').fontWeight,
          pageSize: parseFloat(style('.settings-page-title').fontSize),
          rootSize: parseFloat(style('html').fontSize),
          sectionLine: style('#settings-fonts').borderTopWidth,
          fieldLines: [
            ...document.querySelectorAll('#settings-fonts .settings-field ~ .settings-field'),
          ].map((n) => getComputedStyle(n).borderTopWidth),
          frame: style('#settings-fonts .settings-control-group').borderTopWidth,
        };
      });
      assert.equal(hierarchy.pageWeight, '600');
      assert.equal(hierarchy.sectionWeight, '600');
      assert.equal(hierarchy.pageSize, hierarchy.rootSize * 1.5);
      assert.equal(hierarchy.sectionLine, '0px');
      assert.ok(hierarchy.fieldLines.length > 0 && hierarchy.fieldLines.every((n) => n === '1px'));
      assert.equal(hierarchy.frame, '1px');
      await page.evaluate(() => {
        location.hash = 'settings-appearance/launcher-double-action';
      });
      await page.waitForFunction(
        () => document.querySelector('.settings-app').dataset.settingsCategory === 'overview',
      );
      await page.locator('#main-placement').waitFor();
      assert.equal(await page.locator('#launcher-double-action').count(), 0);
      await category('overview');
      assert.equal(
        await page
          .locator('.settings-feature-list .settings-row')
          .first()
          .evaluate((n) => getComputedStyle(n).borderBottomWidth),
        '0px',
        'the directory uses whitespace between features',
      );
      assert.equal(
        writes.length,
        0,
        'moving controls and following old links never saves preferences',
      );

      // Exercise the styled native picker through actual keyboard/pointer input, not selectOption.
      await category('next');
      // The page keeps frequent choices; the library is a directory, then one editor.
      assert.equal(await page.locator('.direction-library textarea:visible').count(), 0);
      assert.equal(await page.getByRole('link', { name: '常用提示词', exact: true }).count(), 0);
      assert.equal(
        await page.getByRole('heading', { name: '常用提示词', exact: true }).isVisible(),
        false,
      );
      await category('prompts');
      assert.equal(
        await page.getByRole('heading', { name: '常用提示词', exact: true }).isVisible(),
        true,
      );
      assert.equal(await page.locator('#quick-prompt-click').inputValue(), 'fill');
      assert.equal(await page.locator('#settings-directions').isVisible(), false);
      await category('next');
      assert.equal(await page.getByText('已有草稿时只追加。', { exact: true }).count(), 0);
      const originalInstruction = fixtureSettings.directionLibrary[0].instruction;
      const firstId = fixtureSettings.directionLibrary[0].id;
      const library = page.getByRole('region', { name: '方向库', exact: true });
      await page.getByRole('button', { name: '方向库', exact: true }).click();
      assert.equal(await library.locator('[data-direction-open]:visible').count(), 3);
      assert.equal(await library.locator('textarea:visible').count(), 0);
      const lightText = await library.evaluate((node) => getComputedStyle(node).color);
      publishTheme('dark');
      await expectTheme('dark');
      assert.notEqual(await library.evaluate((node) => getComputedStyle(node).color), lightText);
      if (process.env.PALBOO_TEST_SCREENSHOTS === '1')
        await library.screenshot({ path: 'target/reports/stepwise-library-dark.png' });
      publishTheme('light');
      await expectTheme('light');
      await library.getByRole('button', { name: '整体推进', exact: true }).click();
      const instruction = page.locator(`#direction-${firstId}-instruction`);
      await instruction.evaluate((node) => {
        window.directionInput = node;
      });
      await instruction.fill('尚未完成的方向草稿');
      await library.getByRole('button', { name: '返回内置方向', exact: true }).click();
      assert.equal(
        await page.evaluate(() => document.activeElement.dataset.directionOpen),
        firstId,
      );
      await library.getByRole('button', { name: '我的方向', exact: true }).click();
      assert.equal(await library.locator('[data-direction-open]:visible').count(), 0);
      await library.getByRole('button', { name: '内置方向', exact: true }).click();
      await library.getByRole('button', { name: '整体推进', exact: true }).click();
      assert.equal(await instruction.inputValue(), '尚未完成的方向草稿');
      await library.getByRole('button', { name: '返回设置', exact: true }).click();
      await page.getByRole('button', { name: '方向库', exact: true }).click();
      assert.equal(await instruction.evaluate((node) => node === window.directionInput), true);
      assert.equal(await instruction.inputValue(), '尚未完成的方向草稿');
      assert.equal(
        writes.length,
        0,
        'directory navigation and closing preserve drafts without writes',
      );
      // A hidden invalid detail must be revealed for native validation, not silently skipped.
      await instruction.fill('');
      await library.getByRole('button', { name: '返回内置方向', exact: true }).click();
      await library.getByRole('button', { name: '返回设置', exact: true }).click();
      await page
        .locator('.settings-save')
        .getByRole('button', { name: '保存设置', exact: true })
        .click();
      await instruction.waitFor({ state: 'visible' });
      assert.equal(await instruction.evaluate((node) => node === document.activeElement), true);
      assert.equal(writes.length, 0);
      await instruction.fill(originalInstruction);
      await library.getByRole('button', { name: '返回内置方向', exact: true }).click();
      await page.setViewportSize({ width: 360, height: 600 });
      const libraryBox = await library.boundingBox();
      const mainBox = await page.getByRole('main').boundingBox();
      assert.ok(Math.abs(libraryBox.width - mainBox.width) < 1);
      assert.ok(Math.abs(libraryBox.x - mainBox.x) < 1);
      assert.equal(await library.evaluate((node) => node.scrollWidth <= node.clientWidth), true);
      if (process.env.PALBOO_TEST_SCREENSHOTS === '1')
        await page.screenshot({ path: 'target/reports/stepwise-library-mobile.png' });
      await library.getByRole('button', { name: '返回设置', exact: true }).click();
      await page.goto(origin + '/#settings-next/suggestion-click');
      const display = page.getByRole('region', { name: '显示与操作', exact: true });
      await display.waitFor({ state: 'visible' });
      assert.equal(await page.evaluate(() => document.activeElement.id), 'suggestion-click');
      assert.equal(await page.getByRole('dialog', { name: '显示与操作' }).count(), 0);
      assert.ok(
        (await display.boundingBox()).y <
          (await page.locator('#settings-directions').boundingBox()).y,
      );
      await page.goto(origin + '/#settings-prompts');
      await page.locator('#settings-quick-prompts').waitFor();
      assert.equal(
        await page.locator('.settings-app').getAttribute('data-settings-category'),
        'prompts',
      );
      assert.equal(await page.evaluate(() => document.activeElement.id), 'settings-quick-prompts');
      assert.equal(await page.getByRole('link', { name: '常用提示词', exact: true }).count(), 0);
      const promptRows = page.locator('#settings-quick-prompts .settings-prompt-entry');
      const firstPrompt = promptRows.first();
      const promptBody = firstPrompt.getByRole('textbox', { name: '常用提示词 1 内容' });
      const promptName = firstPrompt.getByRole('textbox', { name: '常用提示词 1 名称' });
      const editPromptName = firstPrompt.getByRole('button', { name: '常用提示词 1 名称' });
      const addPrompt = page.getByRole('button', { name: '添加提示词', exact: true });
      assert.equal(await promptBody.inputValue(), fixtureSettings.quickPrompts[0].prompt);
      assert.equal(await firstPrompt.locator('.settings-prompt-label-tag').count(), 0);
      assert.equal(await promptName.count(), 0);
      for (const width of [360, 827]) {
        await page.setViewportSize({ width, height: 914 });
        const { bodyBox, rowBox, editBox } = await firstPrompt.evaluate((row) => ({
          bodyBox: row.querySelector('textarea').getBoundingClientRect().toJSON(),
          rowBox: row.getBoundingClientRect().toJSON(),
          editBox: row.querySelector('button[aria-expanded]').getBoundingClientRect().toJSON(),
        }));
        const addBox = await addPrompt.boundingBox();
        assert.equal(bodyBox.height, 38);
        assert.ok(rowBox.height <= 51);
        assert.deepEqual([editBox.width, editBox.height], [28, 28]);
        assert.deepEqual([addBox.width, addBox.height], [32, 32]);
        assert.ok(editBox.left > bodyBox.right, `prompt controls sit to the right at ${width}px`);
      }
      await editPromptName.press('Enter');
      assert.equal(await promptName.inputValue(), fixtureSettings.quickPrompts[0].label);
      assert.equal(await promptName.evaluate((node) => node === document.activeElement), true);
      await promptName.press('Escape');
      assert.equal(await promptName.count(), 0);
      assert.equal(await editPromptName.evaluate((node) => node === document.activeElement), true);
      assert.equal(writes.length, 0, 'opening and closing a saved name does not write');
      const originalPromptBody = await promptBody.inputValue();
      await promptBody.fill('第一行\n第二行\n第三行');
      assert.ok((await promptBody.boundingBox()).height > 38);
      await promptBody.fill(originalPromptBody);
      await page.setViewportSize({ width: 360, height: 600 });
      await page.goto(origin + `/#settings-next/direction-${firstId}-instruction`);
      await instruction.waitFor({ state: 'visible' });
      assert.equal(await instruction.evaluate((node) => node === document.activeElement), true);
      assert.equal(
        await instruction.evaluate((node) => getComputedStyle(node).fontSize),
        await page
          .locator(`#direction-${firstId}-name`)
          .evaluate((node) => getComputedStyle(node).fontSize),
      );
      await library.getByRole('button', { name: '返回设置', exact: true }).click();
      await page.setViewportSize({ width: 1360, height: 900 });
      const directionSourceControl = page.getByLabel('方向来源', { exact: true });
      const initialSource = await directionSourceControl.inputValue();
      await directionSourceControl.click();
      await page.locator('#direction-source:open').waitFor();
      await page.keyboard.press('ArrowDown');
      await page.keyboard.press('Escape');
      assert.equal(
        await directionSourceControl.inputValue(),
        initialSource,
        'Escape cancels the pending choice',
      );
      assert.equal(writes.length, 0, 'opening and dismissing a menu never saves');
      await page.evaluate(() => (location.hash = '#settings-next/generation-mode'));
      await page.locator('#generation-mode:focus').waitFor();
      const generation = page.getByRole('group', { name: '生成方式', exact: true });
      const automatic = generation.getByRole('button', { name: '自动生成', exact: true });
      const manual = generation.getByRole('button', { name: '手动刷新', exact: true });
      assert.equal(await manual.getAttribute('aria-pressed'), 'true');
      await page.keyboard.press('Tab');
      await page.keyboard.press('Tab');
      assert.equal(await automatic.evaluate((control) => control === document.activeElement), true);
      const menuSave = page.waitForResponse(
        (response) =>
          response.url().endsWith('/api/settings') && response.request().method() === 'POST',
      );
      await page.keyboard.press('Enter');
      await (await menuSave).finished();
      assert.equal(await automatic.getAttribute('aria-pressed'), 'true');
      assert.equal(
        settings.generationMode,
        'auto',
        'keyboard selection uses the original save queue',
      );
      const restoreSave = page.waitForResponse(
        (response) =>
          response.url().endsWith('/api/settings') && response.request().method() === 'POST',
      );
      await manual.click();
      await (await restoreSave).finished();
      assert.equal(settings.generationMode, 'manual', 'pointer selection uses the same queue');
      writes.length = 0;
      await category('overview');
      assert.equal(await page.locator('.settings-mode').count(), 0);
      assert.equal(await page.getByRole('navigation', { name: '设置分类' }).isVisible(), true);
      const conversationFeatures = page.getByRole('region', { name: '对话与模型', exact: true });
      assert.equal(await conversationFeatures.locator('details').count(), 0);
      assert.equal(
        await page
          .locator('#settings-surfaces, #settings-features')
          .getByRole('heading', {
            level: 2,
            name: /^(布局与位置|主界面|功能与位置)$/,
          })
          .count(),
        0,
      );
      assert.equal(
        await page.locator('#settings-features').getByRole('switch').count(),
        overviewSwitchCount,
      );
      for (const name of sideChatSwitchNames)
        assert.equal(
          await conversationFeatures.getByRole('switch', { name, exact: true }).count(),
          1,
        );
      for (const [name, members] of Object.entries(featureGroups)) {
        const rows = page
          .locator('.settings-feature-overview')
          .getByRole('region', { name, exact: true });
        assert.equal(await rows.locator('h2').textContent(), name);
        assert.deepEqual(
          (await rows.getByRole('link').allTextContents()).map((name) => name.trim()),
          members,
        );
      }
      const featureLinks = page.locator('.settings-feature-list .settings-feature-link');
      assert.deepEqual(
        (await featureLinks.allTextContents()).map((name) => name.trim()),
        featureNames,
      );
      const featureMenu = page.locator('.settings-nav-group[aria-label="功能"] a');
      const destinations = (links) => links.evaluateAll((nodes) => nodes.map((node) => node.hash));
      assert.deepEqual(await destinations(featureMenu), [
        ...featureNames.map((name) => {
          const href = {
            常用提示词: '#settings-prompts',
            提示词优化: '#settings-prompt-enhancement',
            下一步建议: '#settings-next',
            模型切换: '#settings-model-control',
            回答大纲: '#settings-outline',
            术语释义: '#settings-terminology',
            阅读与网页: '#settings-sites',
            任务清单: '#settings-board',
            'Agent 委派': '#settings-agent-delegation',
            'Codex 步骤清单': '#settings-codex-update-plan',
            '跨 Agent 记忆增强': '#settings-cross-agent-memory',
            聊天归档: '#settings-chat-archive',
            Git: '#settings-git-history',
          }[name];
          assert.ok(href, `missing sidebar href for ${name}`);
          return href;
        }),
        '#settings-lifecycle',
      ]);
      const memorySwitch = page.locator('#settings-cross-agent-memory-enabled');
      assert.equal(await page.locator('#placement-cross-agent-memory').count(), 0);
      await memorySwitch.click();
      await page.locator('#settings-cross-agent-memory-enabled[aria-checked=true]').waitFor();
      assert.equal(memoryEnabled, true);
      assert.equal(codexUpdatePlanEnabled, false);
      memoryAvailable = false;
      await page.evaluate(() => window.dispatchEvent(new Event('focus')));
      await page
        .getByText('请在 Codex 安装或更新 Palboo 插件并启用。', { exact: true })
        .first()
        .waitFor();
      await memorySwitch.click();
      await page
        .locator('#settings-cross-agent-memory-enabled[aria-checked=false]:disabled')
        .waitFor();
      assert.equal(memoryEnabled, false);
      memoryAvailable = true;
      await page.evaluate(() => window.dispatchEvent(new Event('focus')));
      await page.locator('#settings-cross-agent-memory-enabled:enabled').waitFor();
      writes.length = 0;
      await featureLinks.getByText('跨 Agent 记忆增强', { exact: true }).click();
      const memoryPreview = page.locator('#cross-agent-memory-preview');
      const memorySource = memoryPreview.locator('button[data-memory-source]');
      await memorySource.waitFor();
      if ((await memorySource.getAttribute('aria-expanded')) === 'true') await memorySource.click();
      await memorySource.click();
      await memoryPreview.getByText('周四测完，周五发布。', { exact: true }).waitFor();
      assert.equal(writes.length, 0);
      await openSettingsPage(page, 'overview');
      const codexUpdatePlan = page.locator('#settings-codex-update-plan-enabled');
      assert.equal(await codexUpdatePlan.isVisible(), true);
      assert.equal(await page.locator('#placement-codex-update-plan').count(), 0);
      assert.equal(await page.locator('#settings-features .settings-help').count(), 0);
      assert.equal(await codexUpdatePlan.getAttribute('aria-checked'), 'false');
      await codexUpdatePlan.click();
      await page.waitForFunction(
        () =>
          document
            .querySelector('#settings-codex-update-plan-enabled')
            ?.getAttribute('aria-checked') === 'true',
      );
      assert.equal(codexUpdatePlanEnabled, true);
      assert.equal(
        writes.some((entry) => entry.path === '/api/codex/update-plan'),
        true,
      );
      await codexUpdatePlan.click();
      await page.waitForFunction(
        () =>
          document
            .querySelector('#settings-codex-update-plan-enabled')
            ?.getAttribute('aria-checked') === 'false',
      );
      assert.equal(codexUpdatePlanEnabled, false);
      writes.length = 0;
      await featureLinks.getByText('Codex 步骤清单', { exact: true }).click();
      await page.getByRole('heading', { level: 1, name: 'Codex 步骤清单', exact: true }).waitFor();
      assert.equal(
        writes.length,
        0,
        'opening Codex step checklist details writes no configuration',
      );
      {
        const planPage = page.locator('[data-settings-page="codex-update-plan"]:not([hidden])');
        await planPage
          .locator('.settings-codex-plan-note')
          .getByText(
            '开启后，Palboo 会在本机 Codex 全局指令中加入多步任务规则，新对话生效。关闭时仅移除这段规则并停用步骤清单。',
            {
              exact: true,
            },
          )
          .waitFor();
        const planPreview = page.locator('#codex-update-plan-preview');
        const planCard = planPreview.locator('[data-codex-plan-card]');
        const planPill = planPreview.locator('[data-codex-plan-pill]');
        await planCard.waitFor();
        assert.match(await planPill.innerText(), /第 2 \/ 3 步/);
        await planPreview.locator('[data-codex-plan-step="2"]').click();
        assert.match(await planPill.innerText(), /第 3 \/ 3 步/);
        await planPreview.locator('[data-codex-plan-step="2"]').click();
        assert.match(await planPill.innerText(), /已完成 3 \/ 3 步/);
        await planPill.click();
        assert.equal(await planCard.count(), 0);
        await planPill.click();
        await planCard.waitFor();
        assert.equal(writes.length, 0, 'codex step checklist preview stays local');
        await Promise.all([
          page.waitForResponse(
            (response) => response.url().endsWith('/api/settings/preview') && response.ok(),
          ),
          page.getByRole('button', { name: '收起联动预览', exact: true }).click(),
        ]);
        assert.equal(appearance.hiddenSettingsPreviews.includes('codex-update-plan'), true);
        await Promise.all([
          page.waitForResponse(
            (response) => response.url().endsWith('/api/settings/preview') && response.ok(),
          ),
          page.getByRole('button', { name: '显示联动预览', exact: true }).click(),
        ]);
        assert.equal(appearance.hiddenSettingsPreviews.includes('codex-update-plan'), false);
      }
      writes.length = 0;
      await category('overview');
      await featureLinks.getByText('回答大纲', { exact: true }).click();
      await page.getByRole('heading', { level: 1, name: '回答大纲', exact: true }).waitFor();
      assert.equal(writes.length, 0, 'feature list links open details without toggling features');
      {
        const outlineScene = page.locator('[data-preview-scene=outline][data-active=true]');
        await outlineScene.locator('[data-preview-turn=historical]').waitFor();
        await outlineScene.locator('[data-preview-turn=latest]').waitFor();
        const historicalOutline = outlineScene.locator('[data-preview-outline-reply=historical]');
        const latestOutline = outlineScene.locator('[data-preview-outline-reply=latest]');
        assert.equal(await historicalOutline.getAttribute('aria-pressed'), 'false');
        assert.equal(await latestOutline.getAttribute('aria-pressed'), 'true');
        await historicalOutline.click();
        await page.waitForFunction(() => {
          const root = document.querySelector('[data-preview-scene=outline][data-active=true]');
          return (
            root
              ?.querySelector('[data-preview-outline-reply=historical]')
              ?.getAttribute('aria-pressed') === 'true'
          );
        });
        const resume = outlineScene.getByRole('button', { name: '恢复自动跟随', exact: true });
        await resume.waitFor();
        const historicalItems = outlineScene.locator('.csw-outline-row[data-outline-id]');
        await historicalItems.first().waitFor();
        assert.equal(await historicalItems.first().getAttribute('aria-label'), '先写简介');
        await historicalItems.first().click();
        assert.equal(
          await outlineScene.locator('[data-section][data-selected=true] h3').innerText(),
          '先写简介',
        );
        const scrollToReply = (atEnd) =>
          outlineScene.locator('.preview-chat-answer').evaluate((root, end) => {
            root.scrollTop = end ? root.scrollHeight : 0;
          }, atEnd);
        await scrollToReply(true);
        await page.waitForTimeout(260);
        assert.equal(await historicalOutline.getAttribute('aria-pressed'), 'true');
        await resume.click();
        await page.waitForFunction(() => {
          const root = document.querySelector('[data-preview-scene=outline][data-active=true]');
          return (
            root
              ?.querySelector('[data-preview-outline-reply=latest]')
              ?.getAttribute('aria-pressed') === 'true' &&
            !root
              ?.querySelector('[data-settings-feature="outline"]')
              ?.shadowRoot?.querySelector('[data-outline-latest]')
          );
        });
        assert.equal(await latestOutline.getAttribute('aria-pressed'), 'true');
        assert.equal(await historicalOutline.getAttribute('aria-pressed'), 'false');
        await scrollToReply(false);
        await outlineScene
          .locator('[data-preview-outline-reply=historical][aria-pressed=true]')
          .waitFor();
        assert.equal(await resume.count(), 0);
        // Host-like action bar can also pin the latest reply directly.
        await historicalOutline.click();
        await resume.waitFor();
        await latestOutline.click();
        await page.waitForFunction(() => {
          const root = document.querySelector('[data-preview-scene=outline][data-active=true]');
          return (
            root
              ?.querySelector('[data-preview-outline-reply=latest]')
              ?.getAttribute('aria-pressed') === 'true'
          );
        });
        assert.equal(await resume.count(), 1);
        await resume.click();
        await resume.waitFor({ state: 'hidden' });
      }
      await category('overview');
      const historyLink = featureLinks.getByText('Git', { exact: true });
      const historySwitch = page.getByRole('switch', { name: '启用Git', exact: true });
      assert.equal(await historySwitch.isChecked(), true);
      for (const enabled of [false, true]) {
        const saved = page.waitForResponse(
          (response) =>
            response.url().endsWith('/api/settings') &&
            response.request().method() === 'POST' &&
            response.request().postDataJSON()?.gitHistoryEnabled === enabled,
        );
        await historySwitch.click();
        await (await saved).finished();
        assert.deepEqual(Object.keys(writes.at(-1).body).sort(), [
          'expectedRevision',
          'gitHistoryEnabled',
        ]);
        assert.equal(settings.gitHistoryEnabled, enabled);
      }
      await historyLink.click();
      await page.getByRole('heading', { level: 1, name: 'Git', exact: true }).waitFor();
      assert.equal(await page.getByRole('switch', { name: '启用Git' }).count(), 0);
      await page.getByRole('button', { name: '合并作品页', exact: true }).click();
      await page.getByRole('heading', { name: '合并作品页', exact: true }).waitFor();
      const gitSettings = page.locator('[data-settings-page="git-history"]');
      assert.doesNotMatch(await gitSettings.innerText(), /工作台菜单/);
      assert.equal(await gitSettings.getByRole('link', { name: '设置 Git 的位置' }).count(), 0);
      await page.getByRole('button', { name: '收起联动预览' }).click();
      await category('prompt-enhancement');
      await page.getByRole('button', { name: '收起联动预览' }).waitFor();
      await category('git-history');
      await page.getByRole('button', { name: '显示联动预览' }).click();
      await page.evaluate(() => {
        location.hash = '#settings-overview/placement-git-history';
      });
      const gitPlacement = page.getByRole('combobox', { name: 'Git默认位置' });
      await gitPlacement.waitFor();
      const selectedPlacement = gitPlacement.locator('option:checked');
      assert.equal(await selectedPlacement.innerText(), '未固定');
      const selectGitPlacement = async (placement, op) => {
        const [response] = await Promise.all([
          page.waitForResponse((response) => {
            if (!response.url().endsWith('/api/features')) return false;
            const input = response.request().postDataJSON();
            return input?.op === op && input.id === 'git-history';
          }),
          gitPlacement.selectOption(placement),
        ]);
        const snapshot = await response.json();
        assert.equal(response.status(), 200, JSON.stringify(snapshot));
        return {
          input: response.request().postDataJSON(),
          git: snapshot.features.find((entry) => entry.id === 'git-history'),
        };
      };
      const pin = await selectGitPlacement('sidebar', 'move');
      assert.equal(pin.git?.placement, 'sidebar');
      assert.equal(pin.git.owner, 'git-owner');
      const placementPreview = page.locator('.layout-demo');
      const revealWorkspace = page.getByRole('button', { name: '显示工作台预览', exact: true });
      if (await revealWorkspace.isVisible()) await revealWorkspace.click();
      const gitTab = placementPreview.locator('[data-pane-tab="git-history"]');
      await gitTab.waitFor();
      await gitTab.click();
      await placementPreview.getByRole('button', { name: '合并作品页', exact: true }).click();
      await placementPreview.getByRole('heading', { name: '合并作品页', exact: true }).waitFor();
      const writeStart = writes.length;
      const marker = 'fixture:settings-preview-git-change';
      const beforeUnpin = await gitPlacement.evaluate((select, marker) => {
        select.addEventListener('change', () => console.debug(marker), {
          once: true,
          capture: true,
        });
        return ['menu', 'sidebar', 'edge'].includes(select.value) ? select.value : 'other';
      }, marker);
      let changeObserved = false;
      const onConsole = (message) => {
        if (message.type() === 'debug' && message.text() === marker) changeObserved = true;
      };
      page.on('console', onConsole);
      try {
        // The selected tab remains mounted while the owner-checked write is pending.
        const unpinDeadline = performance.now() + 8000;
        const unpin = await selectGitPlacement({ label: '未固定' }, 'unpin');
        assert.equal(unpin.input.owner, pin.git.owner);
        assert.equal(unpin.git, undefined);
        await gitTab.waitFor({
          state: 'detached',
          timeout: Math.max(1, unpinDeadline - performance.now()),
        });
        assert.equal(await selectedPlacement.innerText(), '未固定');
        assert.equal(await gitPlacement.isEnabled(), true);
      } catch (error) {
        const write = writes
          .slice(writeStart)
          .find(
            ({ path, body }) =>
              path === '/api/features' && body.op === 'unpin' && body.id === 'git-history',
          );
        console.error(
          'SETTINGS_PREVIEW_GIT_UNPIN',
          JSON.stringify({
            before: beforeUnpin,
            changeObserved,
            serverReceived: !!write,
            serverReplyStatus: write?.replyStatus ?? null,
            ownerMatches: write ? write.body.owner === pin.git.owner : null,
          }),
        );
        throw error;
      } finally {
        page.off('console', onConsole);
      }
      await category('overview');
      const archiveEntry = featureLinks.filter({ hasText: '聊天归档' });
      const archiveSwitch = page.getByRole('switch', { name: '启用聊天归档', exact: true });
      assert.equal(await archiveSwitch.isChecked(), true);
      const switchRight = (control) =>
        control.evaluate((node) => node.getBoundingClientRect().right);
      assert.ok(
        Math.abs(
          (await switchRight(archiveSwitch)) -
            (await switchRight(page.getByRole('switch', { name: '启用Git', exact: true }))),
        ) <= 1,
      );
      const toggleArchive = async (enabled) => {
        const saved = page.waitForResponse(
          (response) =>
            response.url().endsWith('/api/settings') &&
            response.request().method() === 'POST' &&
            response.request().postDataJSON()?.chatArchiveEnabled === enabled,
        );
        await archiveSwitch.click();
        await (await saved).finished();
        assert.deepEqual(Object.keys(writes.at(-1).body).sort(), [
          'chatArchiveEnabled',
          'expectedRevision',
        ]);
        assert.equal(settings.chatArchiveEnabled, enabled);
      };
      await toggleArchive(false);
      await archiveEntry.click();
      await page.getByRole('heading', { level: 1, name: '聊天归档', exact: true }).waitFor();
      assert.equal(
        await page
          .locator('.settings-form-column')
          .getByRole('combobox', { name: '聊天来源', exact: true })
          .count(),
        0,
      );
      assert.deepEqual(archiveReads, ['list']);
      await category('overview');
      await toggleArchive(true);
      assert.deepEqual(archiveReads, ['list'], 'enabling alone does not access any chats');
      writes.length = 0;
      const archiveReloaded = page.waitForResponse(
        (response) => response.url().endsWith('/api/chat-archive') && response.ok(),
      );
      await archiveEntry.focus();
      await archiveEntry.press('Enter');
      await page.getByRole('heading', { level: 1, name: '聊天归档', exact: true }).waitFor();
      await page
        .locator('.settings-form-column')
        .getByRole('combobox', { name: '聊天来源', exact: true })
        .waitFor();
      await archiveReloaded;
      assert.deepEqual(archiveReads, ['list', 'list']);
      assert.equal(writes.length, 0, 'archive navigation does not change settings');
      await category('overview');
      assert.equal(
        await page.getByRole('switch', { name: '启用聊天测速', exact: true }).count(),
        0,
      );
      await category('model-control');
      assert.equal(await page.getByRole('switch', { name: /聊天测速|额度显示/ }).count(), 0);
      writes.length = 0;
      await category('sites');
      const librarySettings = page.locator('#settings-sites');
      const libraryPreview = librarySettings.locator('.preview-frame');
      await librarySettings.getByRole('button', { name: '添加文件夹', exact: true }).waitFor();
      await libraryPreview.waitFor();
      assert.equal(await librarySettings.locator('.preview-status').count(), 0);
      await page.getByRole('button', { name: '收起联动预览' }).click();
      await category('overview');
      webLibrary.sites.push({ id: 'example', name: '示例网站', url: 'https://example.test' });
      await category('sites');
      await libraryPreview.waitFor({ state: 'attached' });
      assert.equal(
        await librarySettings.locator('#sites-preview').evaluate((node) => node.offsetHeight),
        0,
      );
      await page.getByRole('button', { name: '显示联动预览' }).click();
      await libraryPreview.getByRole('button', { name: '示例网站', exact: true }).waitFor();
      assert.equal(
        await libraryPreview
          .getByText('在阅读与网页设置中添加笔记文件夹或网站', { exact: true })
          .count(),
        0,
      );
      webLibrary.sites.length = 0;
      await category('prompt-enhancement');
      const promptPreview = page.getByLabel('提示词优化演示', { exact: true });
      await promptPreview.focus();
      assert.deepEqual(
        await promptPreview.evaluate((input) => [
          getComputedStyle(input).outlineStyle,
          getComputedStyle(input.closest('.preview-composer')).outlineStyle,
        ]),
        ['none', 'solid'],
        'keyboard focus marks the composer outline just once',
      );
      const originalPrompt = await promptPreview.inputValue();
      await page.getByRole('button', { name: '优化提示词', exact: true }).click();
      await page.getByRole('button', { name: '恢复原提示词', exact: true }).waitFor();
      assert.match(await promptPreview.inputValue(), /交付内容与检查方法/);
      await page.getByRole('button', { name: '恢复原提示词', exact: true }).click();
      assert.equal(await promptPreview.inputValue(), originalPrompt);
      await promptPreview.fill('我的预览草稿');
      await page.getByRole('button', { name: '优化提示词', exact: true }).click();
      await page.getByRole('button', { name: '取消优化', exact: true }).click();
      await page.getByRole('button', { name: '优化提示词', exact: true }).waitFor();
      await category('outline');
      const outlineScene = page.locator('[data-preview-scene=outline][data-active=true]');
      await outlineScene.locator('[data-preview-outline-reply=latest]').click();
      const outlineItems = outlineScene.locator('.csw-outline-row[data-outline-id]');
      await outlineItems.first().waitFor();
      const heading = await outlineItems.first().getAttribute('aria-label');
      await outlineItems.first().click();
      assert.equal(
        await outlineScene.locator('[data-section][data-selected=true] h3').innerText(),
        heading,
      );
      assert.equal(
        await outlineScene
          .locator('[data-preview-turn=historical] [data-preview-outline-reply]')
          .count(),
        1,
        'historical reply keeps its outline action in the host-like bar',
      );
      assert.equal(
        await page.evaluate(() => !!window.__palbooPromptEnhancer),
        false,
        'hidden prompt preview releases its controller',
      );
      await category('prompt-enhancement');
      assert.equal(await promptPreview.inputValue(), '我的预览草稿');
      assert.equal(
        writes.length,
        0,
        'preview optimize, cancel, restore and navigation never write to services',
      );
      await category('overview');
      assert.equal(await page.getByRole('button', { name: /^打开/ }).count(), 0);
      {
        const path = '/api/terminology';
        const control = page.getByRole('switch', { name: '启用术语释义', exact: true });
        for (let index = 0; index < 2; index++) {
          const saved = page.waitForResponse(
            (response) => response.url().endsWith(path) && response.request().method() === 'POST',
          );
          await control.click();
          await (await saved).finished();
        }
      }
      assert.deepEqual(
        writes.map((entry) => entry.path),
        ['/api/terminology', '/api/terminology'],
      );
      assert.equal(terminology.preferences.enabled, true);
      writes.length = 0;
      await openModel();
      await page.getByRole('main', { name: '下一步建议', exact: true }).waitFor();
      assert.equal(await page.locator('#settings-model > h2').count(), 0);
      assert.equal(await page.locator('#next-codex-model').isVisible(), true);
      assert.equal(await page.locator('.settings-current-model').count(), 0);
      assert.equal(
        await page.getByRole('button', { name: '测试连接', exact: true }).isVisible(),
        true,
      );
      assert.equal(await page.locator('#provider,#protocol,#api-key').count(), 0);
      const modelViewport = page.viewportSize();
      for (const width of [360, 982]) {
        await page.setViewportSize({ width, height: modelViewport.height });
        await page.waitForFunction((expected) => window.innerWidth === expected, width);
        await page.evaluate(
          () =>
            new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve))),
        );
        const modelBox = await page.locator('#next-codex-model').boundingBox();
        const testButton = await page.locator('.settings-connection-test:visible').boundingBox();
        assert.ok(modelBox.x >= 0 && modelBox.x + modelBox.width <= width + 1);
        assert.ok(testButton.y >= modelBox.y + modelBox.height);
      }
      await page.setViewportSize(modelViewport);
      await category('overview');
      await page.goBack();
      await page.waitForFunction(
        () => document.querySelector('.settings-app').dataset.settingsCategory === 'next',
      );
      assert.equal(await page.locator('#next-codex-model').isVisible(), true);
      assert.equal(writes.length, 0);
      const model = page.locator('#next-codex-model');
      const modelNode = await model.elementHandle();
      const countDraft = page.locator('#max-items');
      await countDraft.fill('5');
      await chooseTheme('深色');
      await expectTheme('dark');
      publishTheme('light');
      await expectTheme('dark');
      await chooseTheme('浅色');
      await expectTheme('light');
      await chooseTheme('自动');
      assert.equal(await countDraft.inputValue(), '5');
      assert.equal(await model.evaluate((n, original) => n === original, modelNode), true);
      assert.equal(writes.length, 3);
      assert.ok(
        writes.every(
          (w) =>
            w.path === '/api/appearance' &&
            Object.keys(w.body).sort().join(',') === 'expectedRevision,settingsTheme',
        ),
      );
      writes.length = 0; // Theme-only saves never submit the focused model/key draft.
      await category('general');
      assert.equal(await model.isVisible(), false);
      await category('next');
      assert.equal(await model.inputValue(), 'model:');
      assert.equal(await countDraft.inputValue(), '5');
      assert.equal(await model.evaluate((n, original) => n === original, modelNode), true);
      await roundTrip();
      assert.equal(await model.isVisible(), true);
      assert.equal(await countDraft.inputValue(), '5');
      assert.equal(writes.length, 0, 'page changes do not save typed drafts');
      // On a short screen the open folder hides fixed save feedback so the last menu row stays clickable.
      const previousViewport = page.viewportSize();
      await page.setViewportSize({ width: 320, height: 568 });
      await category('git-history');
      await page.locator('.settings-save[data-save-state="dirty"]:visible').waitFor();
      await page.locator('.settings-nav-trigger').click();
      await page.waitForFunction(
        () =>
          document.querySelector('.settings-nav')?.getAttribute('data-open') === 'true' &&
          getComputedStyle(document.getElementById('settings-feedback-center')).visibility ===
            'hidden',
      );
      const lastMenuLink = page.locator('.settings-category-links a').last();
      await lastMenuLink.scrollIntoViewIfNeeded();
      const lastBox = await lastMenuLink.boundingBox();
      assert.ok(lastBox, 'last menu destination is laid out');
      assert.equal(
        await lastMenuLink.evaluate((node) => {
          const sampleX = node.getBoundingClientRect().left + Math.min(12, node.clientWidth / 2);
          const sampleY = node.getBoundingClientRect().top + Math.min(12, node.clientHeight / 2);
          return document.elementFromPoint(sampleX, sampleY)?.closest('a') === node;
        }),
        true,
        'save feedback does not cover the last menu destination',
      );
      await page.getByRole('link', { name: '通用', exact: true }).click();
      assert.equal(await countDraft.inputValue(), '5');
      assert.equal(writes.length, 0);
      await page.setViewportSize(previousViewport);
      const splitWrites = writes.length;
      for (const id of [
        'overview',
        'outline',
        'prompt-enhancement',
        'next',
        'board',
        'model-control',
        'overview',
      ]) {
        await category(id);
        assert.equal(await model.isVisible(), id === 'next', `${id}: next-model visibility`);
        assert.equal(await model.inputValue(), 'model:');
        assert.equal(await countDraft.inputValue(), '5');
        assert.equal(await model.evaluate((n, original) => n === original, modelNode), true);
        assert.equal(await page.getByLabel('搜索术语', { exact: true }).isVisible(), false);
        if (['outline', 'next', 'board', 'model-control'].includes(id))
          assert.equal(await page.locator('.preview-scene[data-active="true"]').count(), 1);
        if (id === 'overview') {
          assert.equal(
            await page.locator('#settings-preview-shell').evaluate((node) => node.inert),
            false,
          );
          assert.equal(
            await page.locator('#settings-features').getByRole('switch').count(),
            overviewSwitchCount,
          );
          assert.equal(
            await page.getByRole('button', { name: '整理模型列表', exact: true }).isVisible(),
            false,
          );
        }
        if (id !== 'overview')
          assert.equal(
            await page
              .getByRole('switch', {
                name: /^启用(大纲|下一步|常用语|任务看板|模型切换|Grok Bot|术语释义|提示词优化)$/,
              })
              .count(),
            0,
            'master switches only appear on Feature switches',
          );
      }
      assert.equal(
        writes.length,
        splitWrites,
        'all subpage navigation preserves unsaved fields without writes',
      );
      // A not-yet-loaded library remains searchable and opens its own page and drawer.
      const splitSearch = page.getByRole('searchbox', { name: '搜索设置' });
      await page.getByRole('button', { name: '搜索设置', exact: true }).click();
      await splitSearch.fill('词库管理');
      await splitSearch.press('Enter');
      await page.getByRole('region', { name: '词库管理', exact: true }).waitFor();
      assert.equal(new URL(page.url()).hash, '#settings-terminology/settings-library');
      await page.getByRole('button', { name: '返回设置', exact: true }).click();
      await page.getByLabel('搜索术语', { exact: true }).waitFor();
      const termBehavior = page.locator('#term-behavior');
      assert.equal(await termBehavior.locator('summary').count(), 0);
      assert.equal(await page.getByText('允许点击分析聊天术语', { exact: true }).isVisible(), true);
      await page.getByRole('button', { name: '已掌握：合成术语', exact: true }).click();
      await page.getByRole('button', { name: '恢复提示：合成术语', exact: true }).click();
      await page.getByRole('button', { name: '已掌握：合成术语', exact: true }).waitFor();
      assert.deepEqual(terminology.preferences.mastered, []);
      const termSettings = page.locator('#settings-terminology');
      await page.getByRole('button', { name: '收起联动预览' }).waitFor();
      const termSwitch = page.getByRole('switch', {
        name: '允许点击分析聊天术语',
        exact: true,
      });
      await termSwitch.click();
      await page.waitForFunction(
        () =>
          document
            .querySelector('[aria-label="允许点击分析聊天术语"]')
            .getAttribute('aria-checked') === 'true',
      );
      assert.equal(terminology.preferences.semantic, true);
      const analyze = termSettings.locator('[data-refresh="terms"]');
      await analyze.waitFor();
      await termSettings.locator('.term-brick').first().waitFor({ state: 'hidden' });
      await analyze.click();
      await termSettings.locator('.term-brick').first().waitFor();
      await termSwitch.click();
      await page.waitForFunction(
        () =>
          document
            .querySelector('[aria-label="允许点击分析聊天术语"]')
            .getAttribute('aria-checked') === 'false',
      );
      const termAppearance = page.locator('#term-appearance');
      assert.equal(await termAppearance.locator('summary').count(), 0);
      await page.getByLabel('术语卡片背景', { exact: true }).selectOption('native-glass');
      const termClear = page.getByRole('button', { name: '术语卡片液态变体', exact: true });
      await termClear.click();
      await page.locator('#term-liquid-variant[aria-pressed="true"]').waitFor();
      const starBounds = await termClear.evaluate((star) => {
        const select = star.closest('.settings-native-select').querySelector('select');
        const button = star.getBoundingClientRect();
        return {
          width: button.width,
          height: button.height,
          left: button.left,
          textEnd:
            select.getBoundingClientRect().right -
            parseFloat(getComputedStyle(select).paddingInlineEnd),
        };
      });
      assert.ok(starBounds.width >= 28 && starBounds.height >= 28);
      assert.ok(starBounds.textEnd <= starBounds.left - 4, 'text reserves room for the Clear star');
      assert.equal(terminology.preferences.cardLiquidVariant, 'clear');
      await termClear.press('Space');
      await page.locator('#term-liquid-variant[aria-pressed="false"]').waitFor();
      assert.equal(terminology.preferences.cardLiquidVariant, 'regular');
      await termClear.press('Enter');
      await page.locator('#term-liquid-variant[aria-pressed="true"]').waitFor();
      await page.getByLabel('术语卡片背景', { exact: true }).selectOption('custom');
      await page.getByLabel('术语卡片自定义颜色', { exact: true }).fill('#334455');
      await termSettings.getByRole('button', { name: '响应式布局', exact: true }).click();
      await page
        .locator('.term-popover[data-open=true] .term-card[data-material=custom]')
        .waitFor();
      await page.getByLabel('术语卡片背景', { exact: true }).selectOption('matte');
      await termSettings.getByRole('button', { name: '响应式布局', exact: true }).click();
      await page.locator('.term-popover[data-open=true] .term-card[data-material=matte]').waitFor();
      await page.keyboard.press('Escape');
      const beforeTermNavigation = writes.length;
      await page.getByRole('searchbox', { name: '搜索术语', exact: true }).fill('Fixture');
      await termSettings.locator('.term-result-name').click();
      assert.equal(
        await termSettings.locator('.term-result-name').getAttribute('aria-expanded'),
        'true',
      );
      await termSettings.getByRole('region', { name: '合成术语释义', exact: true }).waitFor();
      assert.equal(
        await termSettings.getByRole('button', { name: '竞态条件', exact: true }).innerText(),
        '竞态条件',
        'reading an entry does not replace the appearance sample',
      );
      await page.keyboard.press('Escape');
      assert.equal(
        await termSettings.locator('.term-result-name').getAttribute('aria-expanded'),
        'false',
      );
      assert.equal(
        await termSettings
          .locator('.term-result-name')
          .evaluate((e) => e === document.activeElement),
        true,
      );
      await page.setViewportSize({ width: 390, height: 900 });
      await page.getByRole('button', { name: '收起联动预览' }).waitFor();
      await page.getByRole('searchbox', { name: '搜索术语', exact: true }).fill('');
      const lastTerm = termSettings.getByRole('button', { name: '阅读词条 12', exact: true });
      await lastTerm.scrollIntoViewIfNeeded();
      const termScroll = await page.evaluate(() => scrollY);
      await lastTerm.click();
      const reading = await termSettings.locator('.term-results').evaluate((list) => {
        const row = list.querySelector('.term-result:has([aria-expanded="true"])');
        const details = row.querySelector('.term-result-detail');
        return {
          list: list.getBoundingClientRect().toJSON(),
          row: row.getBoundingClientRect().toJSON(),
          details: details.getBoundingClientRect().toJSON(),
          scroll: scrollY,
          previewBottom: document
            .querySelector('#settings-terminology .preview-conversation')
            .getBoundingClientRect().bottom,
        };
      });
      assert.ok(
        Math.abs(reading.scroll - termScroll) <= 1,
        'expanding only scrolls inside the list',
      );
      assert.ok(
        reading.previewBottom < 0,
        'appearance sample stays offscreen while reading entries',
      );
      assert.ok(
        reading.row.top >= reading.list.top - 1 && reading.details.top < reading.list.bottom - 40,
      );
      await termSettings.locator('.term-results').evaluate((list) => {
        list.scrollTop = list.scrollHeight;
      });
      const detailsEnd = await termSettings
        .getByRole('region', { name: '阅读词条 12释义', exact: true })
        .boundingBox();
      assert.ok(
        detailsEnd.y + detailsEnd.height <= reading.list.bottom + 1,
        'long definitions remain fully scrollable',
      );
      await lastTerm.click();
      assert.equal(await lastTerm.getAttribute('aria-expanded'), 'false');
      await page.getByRole('searchbox', { name: '搜索术语', exact: true }).fill('Fixture');
      await page.setViewportSize({ width: 1360, height: 900 });
      await page.getByLabel('只看收藏', { exact: true }).check();
      await termSettings.getByText('没有匹配的术语', { exact: true }).waitFor();
      await page.getByLabel('只看收藏', { exact: true }).uncheck();
      await page.getByRole('button', { name: '词库管理', exact: true }).click();
      await page.getByLabel('术语名称', { exact: true }).fill('未保存的术语');
      await page.getByRole('button', { name: '返回设置', exact: true }).click();
      await category('next');
      await category('terminology');
      await page.getByRole('button', { name: '词库管理', exact: true }).click();
      assert.equal(await page.getByLabel('术语名称', { exact: true }).inputValue(), '未保存的术语');
      await page.getByRole('button', { name: '返回设置', exact: true }).click();
      assert.equal(
        await page.getByRole('searchbox', { name: '搜索术语', exact: true }).inputValue(),
        'Fixture',
      );
      assert.equal(
        writes.length,
        beforeTermNavigation,
        'term search, filters, preview and drawer navigation do not save drafts',
      );
      await category('board');
      assert.equal(await page.getByLabel('分组名称：待办', { exact: true }).isVisible(), true);
      const group = page.getByLabel('分组名称：待办', { exact: true });
      await group.fill('未保存分组');
      await roundTrip();
      assert.equal(await group.inputValue(), '未保存分组');
      assert.equal(await group.isVisible(), true);
      await category('next');
      // 前面的普通失焦允许保存；先完成它，再单独验证模式切换不保存新的限额草稿。
      await page.locator('.settings-save[data-save-state="saving"]').waitFor({ state: 'detached' });
      if (await page.locator('.settings-save[data-save-state="dirty"]').count())
        await page.getByRole('button', { name: '保存设置', exact: true }).click();
      await page.locator('.settings-save[data-save-state="saved"]').waitFor({ state: 'attached' });
      const generationGroup = page.locator('#settings-directions');
      await generationGroup.getByRole('heading', { name: '建议生成' }).waitFor();
      await countDraft.fill('3');
      await roundTrip();
      await generationGroup.getByRole('heading', { name: '建议生成' }).waitFor();
      assert.equal(await generationGroup.locator('#next-codex-model').count(), 1);
      assert.equal(await countDraft.inputValue(), '3');
      const before = writes.length;
      await roundTrip();
      assert.equal(
        writes.length,
        before,
        JSON.stringify(
          writes.map(({ path, body }) => ({
            path,
            keys: Object.keys(body),
            maxItems: body.maxItems,
          })),
        ),
      );
      // Compact typography lets this page fit a tall window; constrain height to test restoration.
      await page.setViewportSize({ width: 1360, height: 340 });
      await page.evaluate(() => scrollTo({ top: 160, behavior: 'instant' }));
      const scroll = await page.evaluate(() => scrollY);
      assert.ok(scroll > 100);
      // Do not let the automation scroll the sidebar into view before clicking.
      await page.locator('.settings-nav a[href="#settings-overview"]').evaluate((n) => n.click());
      await page.getByRole('main', { name: '总览', exact: true }).waitFor();
      await page.locator('.settings-nav a[href="#settings-next"]').evaluate((n) => n.click());
      await page.getByRole('main', { name: '下一步建议', exact: true }).waitFor();
      assert.ok(
        Math.abs((await page.evaluate(() => scrollY)) - scroll) < 3,
        `detail reading position restored: before=${scroll}, after=${await page.evaluate(() => scrollY)}`,
      );
      rejectNext = true;
      await countDraft.fill('6');
      await page.locator('label[for="next-codex-model"]').click();
      await page.locator('.settings-feedback').filter({ hasText: '合成保存失败' }).waitFor();
      await roundTrip();
      assert.equal(await countDraft.inputValue(), '6');
      await page.setViewportSize({ width: 1100, height: 850 });
      assert.equal(await page.getByLabel('详细设置分类').isVisible(), false);
      assert.equal(await page.getByRole('link', { name: '总览', exact: true }).isVisible(), true);
      await page.getByRole('link', { name: '总览', exact: true }).click();
      assert.equal(
        await page.getByRole('button', { name: '侧栏', exact: true }).isVisible(),
        true,
        'main placement stays directly visible',
      );
      const edgeOptions = page.locator('#settings-surfaces #edge-position');
      assert.equal(await edgeOptions.locator('summary').count(), 0);
      for (const label of ['侧栏宽度', '回答大纲默认位置', '贴边屏幕'])
        assert.equal(
          await page.getByLabel(label, { exact: true }).isVisible(),
          true,
          `${label} is directly available in advanced settings`,
        );
      assert.equal(await edgeOptions.getByLabel('贴边屏幕').inputValue(), 'codex');
      assert.equal(await edgeOptions.getByRole('slider').inputValue(), '64');
      assert.ok(await edgeOptions.getByRole('switch', { name: '保持展开' }).isChecked());
      const dockWidth = page.getByLabel('侧栏宽度', { exact: true });
      assert.equal(await dockWidth.inputValue(), '689');
      const beforeWidth = writes.length;
      await dockWidth.focus();
      await dockWidth.press('Tab');
      assert.equal(
        writes.length,
        beforeWidth,
        'reading a rounded width does not rewrite saved geometry',
      );
      await dockWidth.fill('700.7');
      await Promise.all([
        page.waitForResponse(
          (response) =>
            response.url().endsWith('/api/appearance') && response.request().method() === 'POST',
        ),
        dockWidth.press('Enter'),
      ]);
      assert.equal(await dockWidth.inputValue(), '701');
      assert.equal(appearance.ui.dockWidth, 701, 'settings edits save integer pixels');
      await category('overview');
      await page.getByLabel('窗口', { exact: true }).selectOption('sidebar');
      const font = page.locator('#typography-sidebar-size');
      await font.waitFor();
      assert.equal(await font.inputValue(), '17');
      const beforeFont = writes.length;
      await font.fill('19.5');
      await roundTrip();
      assert.equal(await font.inputValue(), '19.5');
      assert.equal(appearance.typography.customSize, 17);
      assert.equal(appearance.ui.fontSizes.outline, 17);
      assert.equal(writes.length, beforeFont, 'page navigation keeps unsaved font input');
      const theme = page.locator('#theme-sidebar');
      assert.equal(await theme.locator('summary').count(), 0);
      await roundTrip();
      await page.getByLabel('侧栏主题', { exact: true }).waitFor();
      assert.equal(
        await page.getByLabel('侧栏主题', { exact: true }).isVisible(),
        true,
        'theme controls stay visible after page navigation',
      );

      await page.setViewportSize({ width: 360, height: 800 });
      await category('overview');
      assert.equal(
        await page.evaluate(() => document.documentElement.scrollWidth > innerWidth),
        false,
        'settings controls fit the narrow viewport',
      );
      await mkdir('target/reports', { recursive: true });
      await page.evaluate(() => scrollTo({ top: 0, behavior: 'instant' }));
      if (process.env.PALBOO_TEST_SCREENSHOTS === '1')
        await page.screenshot({
          path: 'target/reports/settings-unified-switches.png',
          fullPage: true,
        });
      await category('overview');
      assert.equal(
        await page.evaluate(() => document.documentElement.scrollWidth > innerWidth),
        false,
        'settings controls fit the narrow viewport',
      );
      await page.evaluate(() => scrollTo({ top: 0, behavior: 'instant' }));
      if (process.env.PALBOO_TEST_SCREENSHOTS === '1')
        await page.screenshot({
          path: 'target/reports/settings-unified-layout.png',
          fullPage: true,
        });
      // Surface preferences pack related controls without remounting or saving on resize.
      const surfaceWrites = writes.length;
      const surfaceStyle = await page.evaluate(() =>
        document.documentElement.getAttribute('style'),
      );
      const surfaceTheme = await page.evaluate(
        () => document.documentElement.dataset.settingsTheme,
      );
      await page.getByLabel('侧栏宽度', { exact: true }).waitFor();
      await page.evaluate(() => {
        window.surfaceWidthInput = document.getElementById('dock-width');
        window.surfaceSelects = [...document.querySelectorAll('#feature-placements select')];
      });
      for (const width of [360, 550, 740, 1360])
        for (const base of [17, 32])
          for (const theme of ['light', 'dark']) {
            await page.setViewportSize({ width, height: 900 });
            await page.evaluate(
              ({ base, theme }) => {
                document.documentElement.style.fontSize = base + 'px';
                document.documentElement.style.setProperty('--buddy-type-size', base + 'px');
                document.documentElement.dataset.settingsTheme = theme;
              },
              { base, theme },
            );
            const layout = await page.evaluate(() => {
              const controls = [...document.querySelectorAll('#feature-placements select')];
              const visible = controls.filter((e) => e.getClientRects().length);
              const boxes = visible.map((e) => e.getBoundingClientRect());
              return {
                columns: new Set(boxes.map((r) => Math.round(r.left))).size,
                overflow: document.documentElement.scrollWidth > innerWidth,
                clipped: visible.some((e) => e.scrollHeight > e.clientHeight + 2),
                aligned: visible.every((e) => {
                  const r = e.getBoundingClientRect();
                  const row = e.closest('.settings-row');
                  const l = row.querySelector('.settings-feature-link').getBoundingClientRect();
                  return r.left >= l.right - 1 && r.right <= row.getBoundingClientRect().right;
                }),
                retained:
                  document.getElementById('dock-width') === window.surfaceWidthInput &&
                  controls.every((e, i) => e === window.surfaceSelects[i]),
                widthRight: document.getElementById('dock-width').getBoundingClientRect().right,
                pinRight: document
                  .querySelector('#window-pinning [role=switch]')
                  .getBoundingClientRect().right,
                mainOrder:
                  document.getElementById('main-placement').getBoundingClientRect().bottom <=
                  document.getElementById('main-layout').getBoundingClientRect().top,
              };
            });
            assert.equal(layout.overflow, false, JSON.stringify({ width, base, theme, layout }));
            assert.equal(layout.clipped, false);
            assert.equal(layout.aligned, true, JSON.stringify({ width, base, theme, layout }));
            assert.equal(layout.retained, true);
            assert.equal(layout.mainOrder, true);
            assert.ok(
              Math.abs(layout.widthRight - layout.pinRight) < 1,
              'width and pinning share the control edge without sharing a row',
            );
            assert.equal(layout.columns, 1, 'all feature placement controls share one column');
          }
      await page.evaluate(
        ({ style, theme }) => {
          if (style === null) document.documentElement.removeAttribute('style');
          else document.documentElement.setAttribute('style', style);
          document.documentElement.dataset.settingsTheme = theme;
        },
        { style: surfaceStyle, theme: surfaceTheme },
      );
      await page.setViewportSize({ width: 360, height: 800 });
      assert.equal(writes.length, surfaceWrites, 'responsive layout never saves preferences');
      const count = writes.length;
      await category('overview');
      await page.reload();
      await page.getByRole('switch', { name: '启用回答大纲', exact: true }).waitFor();
      assert.equal(
        await page.locator('.settings-app').getAttribute('data-settings-category'),
        'overview',
      );
      assert.equal(writes.length, count);
      for (const hash of [
        'settings-simple',
        'settings-features',
        'settings-appearance',
        'settings-overview',
      ]) {
        await page.goto(origin + '/#' + hash);
        await page.getByRole('main', { name: '总览', exact: true }).waitFor();
        assert.equal(await page.getByRole('navigation', { name: '设置分类' }).isVisible(), true);
        assert.equal(await page.locator('.settings-mode').count(), 0);
      }
      assert.equal(writes.length, count, 'legacy mode and hashes never reset configuration');
      await page.goto(origin + '/#settings-limits/timeout');
      await page.getByRole('main', { name: '下一步建议', exact: true }).waitFor();
      await page.locator('#next-codex-model').waitFor();
      assert.equal(await generationGroup.locator('#next-codex-model').count(), 1);
      assert.equal(settings.directionSource, fixtureSettings.directionSource);
      assert.equal(appearance.ui.fontSizes.outline, 17);
      assert.equal(tasks.store.syncEnabled, false);

      assert.equal(await page.locator('#next-codex-model:focus').count(), 1);
      assert.equal(await page.locator('#settings-model .settings-detail-trigger').count(), 0);
      // Previews consume existing saved snapshots; rejected saves never look successful.
      await page.setViewportSize({ width: 1360, height: 900 });
      await page.clock.install();
      await page.getByRole('link', { name: '总览', exact: true }).click();
      const preview = page.getByRole('complementary', { name: '工作台预览' });
      if (await revealWorkspace.isVisible()) await revealWorkspace.click();
      await preview.locator('[data-ready="true"]').waitFor();
      assert.equal(
        await preview.locator('[data-preview-workspace]').getAttribute('data-material'),
        'frosted',
      );
      rejectSurface = true;
      await page.getByLabel('侧栏主题', { exact: true }).selectOption('black');
      await page.getByText('合成材质保存失败', { exact: false }).waitFor();
      assert.equal(
        await preview.locator('[data-preview-workspace]').getAttribute('data-material'),
        'frosted',
      );
      await category('overview');
      await page.getByLabel('侧栏主题', { exact: true }).selectOption('black');
      await preview.locator('[data-preview-workspace][data-material="black"]').waitFor();
      await category('overview');
      const collapsePreview = page.getByRole('button', { name: '收起工作台预览', exact: true });
      if (await collapsePreview.count()) await collapsePreview.click();
      rejectFeature = true;
      const outlineBefore = await page.locator('#placement-outline').boundingBox();
      await page.locator('#placement-outline').selectOption('edge');
      await page
        .locator('#settings-feedback-center')
        .getByRole('alert')
        .filter({ hasText: '合成功能位置保存失败' })
        .waitFor();
      assert.equal(await page.locator('#placement-outline').inputValue(), 'sidebar');
      assert.equal(await page.locator('#feature-placements select[id^="placement-"]').count(), 9);
      const outlineAfter = await page.locator('#placement-outline').boundingBox();
      assert.ok(
        outlineBefore &&
          outlineAfter &&
          Math.abs(outlineAfter.y - outlineBefore.y) < 1 &&
          Math.abs(outlineAfter.x - outlineBefore.x) < 1,
        'central feedback does not displace placement controls',
      );
      const showPreview = page.getByRole('button', { name: '显示工作台预览', exact: true });
      if (await showPreview.count()) await showPreview.click();
      await preview.waitFor();
      await page.getByLabel('主界面布局', { exact: true }).selectOption('horizontal');
      await page.waitForFunction(
        () => document.querySelectorAll('.layout-demo .csw-workbench-pane').length === 3,
      );
      assert.equal(
        await preview.locator('.csw-workbench-pane').count(),
        3,
        'only opened main features appear',
      );
      await category('overview');
      await page.getByRole('button', { name: '页面浮层', exact: true }).click();
      await preview.locator('.layout-demo-canvas[data-demo-placement="overlay"]').waitFor();
      assert.equal(
        await preview.locator('[data-preview-workspace]').getAttribute('data-material'),
        'frosted',
        'each placement keeps its own material',
      );
      const previewWrites = writes.length;
      await preview.getByRole('button', { name: '贴边 / 刘海', exact: true }).click();
      await preview.locator('.layout-demo-canvas[data-demo-placement="edge"]').waitFor();
      await preview.getByRole('button', { name: '重置预览', exact: true }).click();
      assert.equal(writes.length, previewWrites, 'preview navigation never moves real features');

      await page.bringToFront();
      const pollPreview = async (change) => {
        change();
        // FeatureSettings refreshes on focus/visibility (no idle 2s timer).
        await Promise.all([
          page.waitForResponse(
            (response) =>
              response.url() === origin + '/api/features' &&
              response.request().postDataJSON()?.op === 'state' &&
              response.ok(),
          ),
          page.evaluate(() => {
            window.dispatchEvent(new Event('focus'));
            document.dispatchEvent(new Event('visibilitychange'));
          }),
        ]);
      };
      await pollPreview(() => {
        features.layouts.overlay = {
          axis: 'vertical',
          groups: [
            { ids: ['outline'], active: 'outline', weight: 1 },
            {
              axis: 'horizontal',
              weight: 2,
              groups: [
                { ids: ['board'], active: 'board', weight: 1 },
                { ids: ['next'], active: 'next', weight: 2 },
              ],
            },
          ],
        };
      });
      await preview.locator('[data-axis="vertical"] [data-axis="horizontal"]').waitFor();
      assert.equal(
        await preview.locator('.csw-workbench-pane').count(),
        3,
        'nested layout comes from the saved tree',
      );
      await pollPreview(() => {
        features.features.find((entry) => entry.id === 'board').open = false;
      });
      await page.waitForFunction(
        () => document.querySelectorAll('.csw-workbench-pane').length === 2,
      );
      assert.equal(await preview.getByRole('tab', { name: '任务清单', exact: true }).count(), 0);

      await category('next');
      const demoWrites = writes.length;
      await page.getByRole('button', { name: '收起联动预览', exact: true }).click();
      const previewToggle = page.getByRole('button', { name: '显示联动预览', exact: true });
      await previewToggle.waitFor();
      assert.equal(await page.locator('#settings-preview-shell').evaluate((n) => n.inert), true);
      await previewToggle.click();
      const hidePreview = page.getByRole('button', { name: '收起联动预览', exact: true });
      assert.ok((await hidePreview.boundingBox()).y < (await preview.boundingBox()).y);
      await preview.getByRole('button', { name: /拆解第一版/ }).click();
      await page.waitForFunction(
        () => document.querySelector('[data-preview-scene=next] .preview-composer textarea')?.value,
      );
      await category('outline');
      await category('next');
      assert.equal(
        await preview.locator('.preview-composer textarea:visible').inputValue(),
        '请把作品集第一版拆解成两天内可完成的具体步骤。',
      );
      assert.equal(writes.length, demoWrites, 'sample interactions do not write or send');
      await category('next');
      const writesBeforeModelEdit = writes.length;
      await countDraft.fill('2');
      assert.equal(
        writes.length,
        writesBeforeModelEdit,
        'typing alone keeps the model draft local',
      );
      const draftWrites = writes.length;
      await category('general');
      await page.locator('#app-mode').selectOption('release');
      await page.locator('#app-mode').selectOption('development');
      await category('overview');
      await preview.getByRole('button', { name: '贴边 / 刘海', exact: true }).click();
      assert.equal(
        writes.length,
        draftWrites,
        'mode selection never saves an unrelated model draft',
      );
      await category('next');
      assert.equal(await countDraft.inputValue(), '2');
      assert.equal(await preview.isVisible(), true);
      assert.equal((await generationGroup.textContent()).includes('fixture-unsaved-key'), false);

      for (const colorScheme of ['light', 'dark']) {
        await emulateMedia(page, {
          colorScheme: colorScheme === 'light' ? 'dark' : 'light',
          reducedMotion: 'reduce',
        });
        await chooseTheme(colorScheme === 'light' ? '浅色' : '深色');
        await expectTheme(colorScheme);
        // Chromium applies a changed media preference on its next rendering update.
        await page.waitForFunction(
          (expected) => getComputedStyle(document.documentElement).backgroundColor === expected,
          colorScheme === 'light' ? 'rgb(255, 255, 255)' : 'rgb(0, 0, 0)',
          { timeout: 3000 },
        );
        assert.equal(
          await page.evaluate(() => getComputedStyle(document.documentElement).backgroundColor),
          colorScheme === 'light' ? 'rgb(255, 255, 255)' : 'rgb(0, 0, 0)',
          'production CSS chunk ordering must not overwrite the approved settings palette',
        );
        for (const width of [360, 600, 641, 900, 1360]) {
          await page.setViewportSize({ width, height: 900 });
          const header = await page.locator('.settings-header').evaluate((node) => {
            const rect = (selector) => node.querySelector(selector).getBoundingClientRect();
            const search = rect('.settings-search'),
              brand = rect('.settings-brand'),
              actions = rect('.settings-header-actions');
            return {
              search: search.toJSON(),
              brand: brand.toJSON(),
              actions: actions.toJSON(),
              header: node.getBoundingClientRect().toJSON(),
              tools: [
                ...node.querySelectorAll(
                  '.settings-search-trigger,.settings-theme-trigger,.settings-header-link',
                ),
              ].map((entry) => entry.getBoundingClientRect().toJSON()),
            };
          });
          if (width > 1100) {
            assert.ok(
              Math.abs(
                header.search.y +
                  header.search.height / 2 -
                  (header.brand.y + header.brand.height / 2),
              ) < 2,
              'wide search shares the brand row',
            );
            assert.ok(
              header.search.x >= header.brand.right &&
                header.search.x >= header.actions.x &&
                header.search.right <= header.actions.right,
            );
          }
          assert.equal(header.tools.length, 4);
          for (const [index, tool] of header.tools.entries()) {
            assert.deepEqual([tool.width, tool.height], [34, 34]);
            assert.ok(
              Math.abs(
                tool.y + tool.height / 2 - (header.tools[0].y + header.tools[0].height / 2),
              ) < 1,
              'all header icons share one center line',
            );
            if (index)
              assert.ok(tool.x >= header.tools[index - 1].right, 'header actions never overlap');
          }
          assert.ok(header.search.width <= 100, 'compact search remains a button at every width');
          assert.ok(header.actions.right <= header.header.right + 1, 'header controls fit');
          publishTheme(colorScheme, 'unresponsive');
          await connectionAlert.waitFor();
          assert.equal(
            await page.evaluate(() => document.documentElement.scrollWidth > innerWidth),
            false,
            'connection notice fits the viewport',
          );
          publishTheme(colorScheme);
          await connectionAlert.waitFor({ state: 'hidden' });

          // Header breakpoints are checked above; exercise every page at both layout extremes.
          if (width !== 360 && width !== 1360) continue;
          for (const id of [
            'overview',
            'outline',
            'prompt-enhancement',
            'next',
            'board',
            'codex-update-plan',
            'cross-agent-memory',
            'model-control',
            'bots',
            'prompts',
            'terminology',
            'general',
            'connection',
            'backup',
          ]) {
            await category(id);
            assert.equal(
              await page.getByRole('heading', { level: 1 }).count(),
              1,
              `${id}: one host-style page heading`,
            );
            assert.equal(await page.locator('.preview-heading').count(), 0);
            if (id === 'overview') {
              assert.equal(
                await page.locator('#settings-features').getByRole('switch').count(),
                overviewSwitchCount,
              );
              const order = await page.locator('.settings-body').evaluate((node) => {
                const preview = node.querySelector('.settings-overview-preview');
                const controls = node.querySelector('.settings-form-column');
                return {
                  preview: preview.getBoundingClientRect().bottom,
                  controls: controls.getBoundingClientRect().top,
                  collapsed: preview.querySelector('#settings-preview-shell').inert,
                  body: preview.querySelector('#settings-preview-shell').getBoundingClientRect()
                    .height,
                };
              });
              assert.ok(
                order.preview <= order.controls,
                'workspace preview sits before the controls',
              );
              if (order.collapsed) {
                assert.ok(order.body < 1, 'collapsed preview reserves no room for its body');
              }
            }
            if (['general', 'connection', 'backup'].includes(id)) {
              assert.equal(await page.locator('.settings-preview').count(), 0);
              const fields = {
                general: '#settings-advanced',
                connection: '#connection-title',
                backup: '#backup-export-options',
              };
              for (const [owner, selector] of Object.entries(fields)) {
                assert.equal(await page.locator(selector).isVisible(), owner === id, selector);
              }
              if (process.env.PALBOO_TEST_SCREENSHOTS === '1')
                await page.screenshot({
                  path: `target/reports/settings-${id}-${colorScheme}-${width}.png`,
                });
              continue;
            }
            // Reveal opt-in previews before interacting with their contents.
            const showPreview = page.getByRole('button', {
              name: /显示(工作台|联动)预览/,
              exact: true,
            });
            if (id === 'terminology')
              await page.locator('#terminology-preview').waitFor({ state: 'attached' });
            if (await showPreview.count()) {
              await showPreview.click();
              await page
                .locator('.settings-preview:visible, .settings-local-preview:visible')
                .first()
                .waitFor();
            }
            if (id === 'terminology') {
              await page.getByLabel('搜索术语', { exact: true }).waitFor();
              await page
                .locator('#settings-terminology')
                .getByRole('button', { name: '响应式布局', exact: true })
                .click();
              const card = page.locator('.term-popover[data-open=true] .term-card');
              await card.waitFor();
              const cardColors = await card.evaluate((node) => {
                const color = document.createElement('canvas').getContext('2d');
                color.fillStyle = getComputedStyle(document.documentElement)
                  .getPropertyValue('--buddy-surface')
                  .trim();
                const paper = color.fillStyle;
                color.fillStyle = getComputedStyle(node).backgroundColor;
                return { paper, actual: color.fillStyle };
              });
              assert.equal(
                cardColors.actual,
                cardColors.paper,
                'matte term card follows the active theme',
              );
            }
            const prompt = id === 'prompt-enhancement';
            assert.equal(await page.getByText(/^(示例内容|Example content)$/).count(), 0);
            if (prompt) assert.equal(await page.locator('.preview-frame:visible').count(), 0);
            const boundary = page.locator(
              prompt ? '.preview-prompt .preview-composer' : '.preview-frame:visible',
            );
            const stage = await boundary.evaluate((node) => {
              const style = getComputedStyle(node);
              return {
                border: style.borderWidth,
                radius: style.borderRadius,
                background: style.backgroundColor,
                backdrop: style.backdropFilter,
                format: node.dataset.previewFormat,
                width: node.getBoundingClientRect().width,
                height: node.getBoundingClientRect().height,
              };
            });
            assert.equal(stage.border, '1px', `${id}: one content boundary`);
            assert.equal(stage.radius, prompt ? '18px' : '12px', `${id}: content corner radius`);
            assert.notEqual(stage.background, 'rgba(0, 0, 0, 0)');
            if (stage.format === 'feature') assert.equal(stage.backdrop, 'none');

            const previewOrder = await page.evaluate(() => {
              const sample = [
                ...document.querySelectorAll('.settings-preview, .settings-local-preview'),
              ]
                .find((node) => node.checkVisibility())
                ?.getBoundingClientRect();
              const controls = document
                .querySelector(
                  document.querySelector('.settings-app').dataset.settingsCategory === 'terminology'
                    ? '#term-behavior .settings-control-group'
                    : document.querySelector('.settings-app').dataset.settingsCategory ===
                        'overview'
                      ? '#settings-features'
                      : '.settings-form-column',
                )
                .getBoundingClientRect();
              return {
                top: sample?.top,
                bottom: sample?.bottom,
                left: sample?.left,
                width: sample?.width,
                height: sample?.height,
                controls: controls.toJSON(),
              };
            });
            const format = id === 'overview' ? 'interface' : 'feature';
            assert.ok(
              previewOrder.bottom <= previewOrder.controls.top + 1,
              `${id}: preview follows the expected page order (${JSON.stringify(previewOrder)})`,
            );
            const leftGap = previewOrder.left - previewOrder.controls.left;
            const rightGap = previewOrder.controls.right - previewOrder.left - previewOrder.width;
            assert.ok(
              format === 'interface' ? Math.abs(leftGap - rightGap) < 1 : Math.abs(leftGap) < 1,
              `${id}: ${format === 'interface' ? 'equal preview side margins' : 'preview and controls align'}`,
            );
            assert.ok(
              Math.abs(previewOrder.width - previewOrder.controls.width) < 1,
              `${id}: shared preview width`,
            );
            assert.equal(
              stage.format,
              prompt ? undefined : format,
              `${id}: wraps only framed previews`,
            );
            if (format === 'interface')
              assert.ok(
                Math.abs(stage.width / stage.height - 16 / 9) < 0.01,
                `${colorScheme} ${width} ${id}: interface keeps 16:9`,
              );
            else {
              if (
                [
                  'outline',
                  'next',
                  'prompts',
                  'board',
                  'bots',
                  'terminology',
                  'model-control',
                ].includes(id)
              )
                assert.ok(
                  Math.abs(stage.width - previewOrder.width) < 1,
                  'board preview uses the available page width',
                );
              else assert.ok(stage.width <= 480.5, 'other feature previews share a bounded width');
              assert.ok(
                stage.height > 60 && stage.height <= (stage.width <= 422 ? 790 : 550),
                `${id}: usable content with bounded scrolling (${stage.height})`,
              );
            }
            const escapedContent = await preview
              .locator('[data-settings-feature]:visible')
              .evaluateAll((nodes) =>
                nodes
                  .filter((node) => {
                    const frame = node.getBoundingClientRect();
                    const content = node.shadowRoot
                      .querySelector('.feature-view')
                      .getBoundingClientRect();
                    return content.bottom > frame.bottom + 1 || content.right > frame.right + 1;
                  })
                  .map((node) => node.dataset.settingsFeature),
              );
            assert.deepEqual(escapedContent, [], `${id}: real content stays inside the preview`);
            if (['outline', 'next', 'prompts', 'board', 'bots'].includes(id)) {
              const actual = await page
                .locator('.preview-scene[data-active="true"] [data-settings-feature]')
                .evaluate((node) => {
                  const rect = node.shadowRoot
                    .querySelector('.feature-view')
                    .getBoundingClientRect();
                  const pane = node.closest('.preview-palboo');
                  const style = getComputedStyle(pane);
                  return {
                    width: rect.width,
                    height: rect.height,
                    availableWidth:
                      pane.clientWidth -
                      parseFloat(style.paddingLeft) -
                      parseFloat(style.paddingRight),
                    availableHeight:
                      pane.clientHeight -
                      parseFloat(style.paddingTop) -
                      parseFloat(style.paddingBottom),
                  };
                });
              assert.ok(
                Math.abs(actual.width - actual.availableWidth) < 1 &&
                  Math.abs(actual.height - actual.availableHeight) < 1,
                `${id}: Palboo pane fits the actual component with no extra blank area ${JSON.stringify(actual)}`,
              );
            }
            previewGeometry.push({
              theme: colorScheme,
              width,
              page: id,
              height: previewOrder.height,
              frame: stage,
            });
            if (
              process.env.PALBOO_TEST_SCREENSHOTS === '1' &&
              [360, 1360].includes(width) &&
              [
                'overview',
                'next',
                'board',
                'model-control',
                'prompts',
                'bots',
                'terminology',
              ].includes(id)
            ) {
              const readingPosition = await page.evaluate(() => scrollY);
              await page.evaluate(() => scrollTo({ top: 0, behavior: 'instant' }));
              await page.screenshot({
                path: `target/reports/settings-preview-${id}-${colorScheme}-${width}.png`,
              });
              await page.evaluate((top) => scrollTo({ top, behavior: 'instant' }), readingPosition);
            }
            assert.equal(
              await page.evaluate(() => document.documentElement.scrollWidth > innerWidth),
              false,
              `${colorScheme} ${width} ${id} fits`,
            );
            if (id === 'terminology') {
              const geometry = await page.locator('#settings-terminology').evaluate((root) => {
                const rect = (selector) => root.querySelector(selector).getBoundingClientRect();
                return {
                  behavior: rect('#term-behavior').toJSON(),
                  appearance: rect('#term-appearance').toJSON(),
                  library: rect('[aria-labelledby="term-library-title"]').toJSON(),
                  search: rect('[aria-label="搜索术语"]').toJSON(),
                  manage: rect('.settings-detail-trigger').toJSON(),
                  filters: rect('.term-filters').toJSON(),
                  results: rect('.term-results').toJSON(),
                  switches: [...root.querySelectorAll('.term-behavior [role="switch"]')].map(
                    (node) => node.getBoundingClientRect().right,
                  ),
                };
              });
              assert.ok(
                geometry.behavior.bottom <= geometry.appearance.top &&
                  geometry.appearance.bottom <= geometry.library.top,
                'term settings keep behavior, appearance and library in reading order',
              );
              assert.ok(
                geometry.search.bottom <= geometry.filters.top &&
                  geometry.manage.bottom <= geometry.filters.top &&
                  geometry.filters.bottom <= geometry.results.top,
                'term search and management stay beside their filters and results',
              );
              assert.ok(
                Math.max(...geometry.switches) - Math.min(...geometry.switches) < 1,
                'all term switches align',
              );
              assert.ok(
                Math.abs(geometry.search.height - geometry.manage.height) < 1,
                'term search and management use the same control height',
              );
              if (width > 420)
                assert.ok(
                  Math.abs(geometry.search.y - geometry.manage.y) < 1,
                  'term search and management share a row',
                );
            }
          }
          if (width <= 640) await category('overview');
          else await page.getByRole('link', { name: '总览', exact: true }).click();
          if (process.env.PALBOO_TEST_SCREENSHOTS === '1')
            await page.screenshot({
              path: `target/reports/settings-tom-${colorScheme}-${width}.png`,
              fullPage: true,
            });
          await page.getByLabel('主界面布局', { exact: true }).click();
          await page.locator('#main-layout:open').waitFor();
          const menuGeometry = await page.locator('#main-layout option').evaluateAll((options) =>
            options.map((option) => {
              const box = option.getBoundingClientRect();
              return {
                x: box.x,
                right: box.right,
                bottom: box.bottom,
                top: box.top,
                viewport: innerWidth,
                height: innerHeight,
              };
            }),
          );
          assert.ok(
            menuGeometry.every(
              (box) =>
                box.x >= 0 && box.right <= box.viewport && box.top >= 0 && box.bottom <= box.height,
            ),
            'menu stays inside the viewport',
          );
          if (process.env.PALBOO_TEST_SCREENSHOTS === '1')
            await page.screenshot({
              path: `target/reports/settings-menu-${colorScheme}-${width}.png`,
            });
          await page.keyboard.press('Escape');
          await page.locator('#main-layout:open').waitFor({ state: 'detached' });
          assert.equal(
            await page.evaluate(
              () =>
                document.querySelector('.settings-content').getAnimations({ subtree: true }).length,
            ),
            0,
            'reduced motion has no active animations',
          );
        }
      }
      await category('bots');
      await writeFile(
        'target/reports/settings-preview-geometry.json',
        JSON.stringify(previewGeometry, null, 2),
      );
      const botWrites = writes.length;
      const showBotPreview = page.getByRole('button', { name: '显示联动预览' });
      if (await showBotPreview.count()) await showBotPreview.click();
      await preview
        .locator('[data-settings-feature=bots]')
        .getByRole('button', { name: '代码审查', exact: true })
        .click();
      assert.ok(
        (
          await preview
            .locator('.preview-scene[data-active=true] .preview-composer textarea')
            .inputValue()
        ).includes('@代码审查'),
      );
      assert.equal(writes.length, botWrites, 'Bot preview never calls a Bot or saves settings');
      await category('overview');
      if (await revealWorkspace.isVisible()) await revealWorkspace.click();
      await preview.getByRole('region', { name: '你的工作空间', exact: true }).waitFor();
      await preview.getByRole('button', { name: '重置预览', exact: true }).click();
      const sampleStyle = await preview
        .locator('[data-preview-workspace]')
        .evaluate((n) => getComputedStyle(n).fontSize);
      assert.equal(
        sampleStyle,
        `${appearance.typography.customSize * 0.65}px`,
        'appearance preview scales saved typography to 65% without changing the preference',
      );
      await preview.getByRole('button', { name: '演示页面浮层', exact: true }).click();
      await page.getByLabel('材质位置', { exact: true }).selectOption('overlay');
      assert.equal(await page.getByLabel('侧栏主题', { exact: true }).isVisible(), false);
      await page.getByLabel('页面浮层主题', { exact: true }).selectOption('native-glass');
      await preview.locator('[data-preview-workspace][data-material="native-glass"]').waitFor();
      const regularColor = await preview
        .locator('[data-preview-workspace]')
        .evaluate((n) => getComputedStyle(n).backgroundColor);
      await page.getByRole('button', { name: '页面浮层液态变体', exact: true }).click();
      await preview.locator('[data-preview-workspace][data-variant="clear"]').waitFor();
      assert.notEqual(
        await preview
          .locator('[data-preview-workspace]')
          .evaluate((n) => getComputedStyle(n).backgroundColor),
        regularColor,
        'Clear changes the rendered sample material',
      );
      await category('overview');
      const themeWrites = writes.length;
      const peer = await context.newPage();
      await peer.goto(origin);
      await peer.locator('html[data-settings-theme="dark"]').waitFor();
      await chooseTheme('浅色', peer);
      await expectTheme('light');
      assert.equal(await countDraft.inputValue(), '2', 'other tabs do not replace form drafts');
      await page.reload();
      await themeButton('浅色').waitFor({ state: 'attached' });
      assert.equal(await themeButton('浅色').getAttribute('aria-pressed'), 'true');
      await expectTheme('light');
      await peer.evaluate(() => localStorage.setItem('palboo-settings-theme', 'unknown'));
      publishTheme('dark');
      await expectTheme('light'); // Invalid browser storage cannot replace a saved server preference.
      await peer.evaluate(() => localStorage.removeItem('palboo-settings-theme'));
      await chooseTheme('自动');
      await peer.close();
      await page.bringToFront();
      assert.equal(
        writes.length,
        themeWrites + 2,
        'cross-tab theme choices only save the appearance preference',
      );
      await emulateMedia(page, { colorScheme: 'light', reducedMotion: 'no-preference' });
      if (await revealWorkspace.isVisible()) await revealWorkspace.click();
      const desktopPlacement = page.getByRole('button', { name: '桌面窗口', exact: true });
      await desktopPlacement.evaluate((button) => {
        // Start at the gesture, after Playwright has scrolled/waited for the target.
        button.addEventListener(
          'pointerdown',
          () => {
            const node = document.querySelector('.layout-demo-window');
            window.placementFrames = [];
            const sample = () => {
              window.placementFrames.push(node.x.baseVal.value);
              if (window.placementFrames.length < 100) requestAnimationFrame(sample);
            };
            requestAnimationFrame(sample);
          },
          { once: true },
        );
      });
      await desktopPlacement.click();
      await preview.locator('.layout-demo-canvas[data-demo-placement="desktop"]').waitFor();
      await page.waitForFunction(
        () => document.querySelector('.layout-demo-window').x.baseVal.value === 754,
      );
      assert.ok(
        await page.evaluate(() => window.placementFrames.some((x) => x > 470 && x < 730)),
        `placement changes animate only the illustration: ${JSON.stringify(await page.evaluate(() => window.placementFrames))}`,
      );
      const beforeMotion = writes.length;
      await openModel();
      await generationGroup.waitFor();
      assert.equal(await page.getByRole('navigation', { name: '设置分类' }).isVisible(), true);
      const bounds = await generationGroup.boundingBox();
      const main = await page.getByRole('main').boundingBox();
      assert.ok(Math.abs(bounds.x - main.x) < 2);
      assert.ok(Math.abs(bounds.width - main.width) < 2);
      assert.ok(await generationGroup.locator('#next-codex-model').isVisible());
      const nav = page.getByRole('link', { name: '总览', exact: true });
      await nav.press('Enter');
      assert.equal(
        await page.locator('.settings-content').evaluate((n) => n.getAnimations().length),
        0,
        'keyboard navigation has no entry animation',
      );
      await openModel();
      await generationGroup.getByRole('heading', { name: '建议生成' }).waitFor();
      await emulateMedia(page, { reducedMotion: 'reduce' });
      assert.equal(await generationGroup.evaluate((n) => n.getAnimations().length), 0);
      assert.equal(writes.length, beforeMotion, 'detail navigation never saves configuration');
      await category('general');
      const sourceBundle = await build({
        entryPoints: ['ui/settings/dev-sources.js'],
        bundle: true,
        format: 'iife',
        write: false,
      });
      await page.addScriptTag({ content: sourceBundle.outputFiles[0].text });
      const sourceWidget = page.locator('#buddy-dev-sources');
      const advancedMode = page.locator('#settings-advanced');
      await advancedMode.click();
      await page.locator('.settings-app[data-settings-advanced="false"]').waitFor();
      await page.evaluate(() => (location.hash = '#settings-dev'));
      await page.getByRole('link', { name: '此选项在高级设置中', exact: true }).waitFor();
      assert.equal(await sourceWidget.isVisible(), false);
      await advancedMode.click();
      await page.locator('.settings-app[data-settings-advanced="true"]').waitFor();
      assert.equal(await page.locator('.settings-nav a[href="#settings-dev"]').count(), 1);
      await page.evaluate(() => (location.hash = '#settings-general/settings-dev'));
      await page.locator('#settings-dev:visible').waitFor();
      await page.getByRole('main', { name: '开发来源', exact: true }).waitFor();
      await sourceWidget.getByText('main', { exact: true }).waitFor();
      assert.doesNotMatch(
        await sourceWidget.locator('.source-content').innerText(),
        /1234567|7654321|已同步/,
      );
      assert.equal(await sourceWidget.locator('select, summary').count(), 0);
      const source = sourceWidget.getByRole('radio', { name: /codex\/long-source-name/ });
      const sourceWrites = writes.filter((w) => w.path.startsWith('/api/dev/')).length;
      for (const mode of ['浅色', '深色']) {
        await chooseTheme(mode);
        await page.setViewportSize({ width: 360, height: 900 });
        await source.check();
        const bounds = await sourceWidget.locator('.source-row').evaluateAll((nodes) =>
          nodes.map((node) => ({
            left: node.getBoundingClientRect().left,
            right: node.getBoundingClientRect().right,
            width: innerWidth,
            overflow: node.scrollWidth > node.clientWidth,
          })),
        );
        assert.ok(
          bounds.every((box) => box.left >= 0 && box.right <= box.width && !box.overflow),
          'long Dev source labels remain inside a narrow viewport',
        );
        const edges = await sourceWidget.evaluate((host) => {
          const view = host.shadowRoot;
          return [view.querySelector('form'), view.querySelector('button')].map(
            (n) => n.getBoundingClientRect().right,
          );
        });
        assert.ok(Math.abs(edges[0] - edges[1]) < 1, 'switch action aligns to the right edge');
      }
      assert.equal(
        writes.filter((w) => w.path.startsWith('/api/dev/')).length,
        sourceWrites,
        'selecting a source never switches it before confirmation',
      );
      const restricted = await browser.newContext({ colorScheme: 'dark', reducedMotion: 'reduce' });
      await restricted.addInitScript(() => {
        const get = Storage.prototype.getItem,
          set = Storage.prototype.setItem;
        Storage.prototype.getItem = function (key) {
          if (key === 'palboo-settings-theme')
            throw new DOMException('Storage unavailable', 'SecurityError');
          return get.call(this, key);
        };
        Storage.prototype.setItem = function (key, value) {
          if (key === 'palboo-settings-theme')
            throw new DOMException('Storage unavailable', 'SecurityError');
          return set.call(this, key, value);
        };
      });
      const restrictedPage = await restricted.newPage();
      restrictedPage.on('pageerror', (e) => errors.push(e.message));
      await restrictedPage.goto(origin + '/#token=fixture');
      await chooseTheme('浅色', restrictedPage);
      await restrictedPage.locator('html[data-settings-theme="light"]').waitFor();
      await restricted.close();
      await category('general');
      const headerWrites = writes.filter((w) => w.path !== '/api/appearance').length;
      await page.locator('.settings-theme-trigger').click();
      await page.keyboard.press('Home');
      await page.keyboard.press('ArrowDown');
      await page.keyboard.press('ArrowDown');
      assert.equal(await themeButton('深色').evaluate((n) => n === document.activeElement), true);
      await page.keyboard.press('Escape');
      assert.equal(
        await page.locator('.settings-theme-trigger').getAttribute('aria-expanded'),
        'false',
      );
      assert.equal(
        await page.locator('.settings-theme-trigger').evaluate((n) => n === document.activeElement),
        true,
      );
      await page.keyboard.press('Control+k');
      assert.equal(await page.getByRole('dialog', { name: '搜索设置' }).isVisible(), false);
      await page.getByRole('button', { name: '搜索设置', exact: true }).click();
      assert.equal(
        await page
          .getByRole('searchbox', { name: '搜索设置' })
          .evaluate((n) => n === document.activeElement),
        true,
      );
      await page.keyboard.press('Escape');
      for (const color of ['浅色', '深色']) {
        await chooseTheme(color);
        for (const width of [320, 640, 641, 1100, 1440]) {
          await page.setViewportSize({ width, height: 850 });
          await page.evaluate(() => scrollTo(0, 0));
          await page.locator('.settings-theme-trigger').click();
          const box = await page.locator('.settings-theme-menu').boundingBox();
          assert.ok(box.x >= 0 && box.x + box.width <= width);
          await page.keyboard.press('Escape');
          const links = await page.locator('.settings-category-links a').evaluateAll((nodes) =>
            nodes.map((n) => ({
              label: n.textContent.trim(),
              width: n.clientWidth,
              content: n.scrollWidth,
              visible: !!n.getBoundingClientRect().height,
            })),
          );
          assert.deepEqual(
            links.map((link) => link.label),
            [...directoryNames, '开发来源'],
            'the development sidebar keeps every destination at each width',
          );
          assert.ok(links.filter((n) => n.visible).every((n) => n.width >= n.content));
          assert.equal(links.filter((n) => n.visible).length, width <= 640 ? 0 : links.length);
          assert.equal(await page.locator('.settings-nav summary').count(), 0);
          const layout = await page.evaluate(() => {
            const nav = document.querySelector('.settings-nav').getBoundingClientRect();
            const content = document.querySelector('.settings-content').getBoundingClientRect();
            const header = document.querySelector('.settings-header').getBoundingClientRect();
            return {
              navRight: nav.right,
              navBottom: nav.bottom,
              contentLeft: content.left,
              contentTop: content.top,
              headerGap: Math.abs(header.right - content.right),
              overflow: document.documentElement.scrollWidth > innerWidth,
            };
          });
          assert.equal(layout.overflow, false, `no horizontal overflow at ${width}px`);
          assert.ok(layout.headerGap < 1, `header and form share the right edge at ${width}px`);
          if (width <= 640)
            assert.ok(layout.navBottom <= layout.contentTop, 'narrow navigation precedes content');
          else
            assert.ok(layout.navRight < layout.contentLeft, 'wide navigation sits left of content');
          const trigger = page.locator('.settings-nav-trigger');
          assert.equal(await trigger.isVisible(), width <= 640);
          if (width <= 640) {
            assert.ok((await page.locator('.settings-nav').boundingBox()).height <= 45);
            assert.equal(
              await page
                .getByRole('heading', { level: 1, name: '通用' })
                .getByRole('button')
                .count(),
              1,
              'the visible page heading opens the directory',
            );
            assert.equal(await trigger.textContent(), '通用');
            assert.equal(await trigger.locator('svg').count(), 0);
            await trigger.click();
            assert.equal(await trigger.getAttribute('aria-expanded'), 'true');
            assert.equal(
              await page.locator('.settings-category-links a:visible').count(),
              links.length,
            );
            assert.equal(await page.locator('.settings-category-links h2').count(), 0);
            const popup = await page.locator('.settings-category-links').boundingBox();
            assert.ok(popup.x >= 0 && popup.x + popup.width <= width);
            assert.ok(popup.y > 0 && popup.y + popup.height <= 850, 'flat menu fits the viewport');
            assert.equal(
              await page
                .locator('.settings-nav a[aria-current="page"]')
                .evaluate((n) => n === document.activeElement),
              true,
            );
            await page.keyboard.press('End');
            assert.equal(
              await page
                .locator('.settings-category-links a')
                .last()
                .evaluate((n) => n === document.activeElement),
              true,
            );
            await page.keyboard.press('Home');
            await page.keyboard.press('Enter');
            await page.getByRole('main', { name: '总览', exact: true }).waitFor();
            assert.equal(await trigger.getAttribute('aria-expanded'), 'false');
            assert.equal(await trigger.textContent(), '总览');
            await category('general');
            await trigger.press('ArrowDown');
            await page.keyboard.press('Escape');
            assert.equal(await trigger.getAttribute('aria-expanded'), 'false');
            assert.equal(await trigger.evaluate((n) => n === document.activeElement), true);
            await trigger.click();
            await page.mouse.click(width - 3, 300);
            assert.equal(
              await trigger.getAttribute('aria-expanded'),
              'false',
              'outside click closes navigation',
            );
          }
          if (process.env.PALBOO_TEST_SCREENSHOTS === '1')
            await page.screenshot({
              path: `target/reports/settings-header-${color === '浅色' ? 'light' : 'dark'}-${width}.png`,
            });
        }
      }
      await page.setViewportSize({ width: 390, height: 500 });
      await page.locator('.settings-nav-trigger').click();
      const activeLink = await page
        .locator('.settings-category-links a[aria-current="page"]')
        .boundingBox();
      assert.ok(
        activeLink.y >= 0 && activeLink.y + activeLink.height <= 500,
        'opening the short menu scrolls the active destination into view',
      );
      await page.keyboard.press('End');
      const lastLink = await page.locator('.settings-category-links a').last().boundingBox();
      assert.ok(
        lastLink.y >= 0 && lastLink.y + lastLink.height <= 500,
        'short screen scrolls the last destination into view',
      );
      assert.ok(
        lastLink.x >= 0 && lastLink.x + lastLink.width <= 390,
        'short menu scrolls vertically instead of wrapping groups offscreen',
      );
      await page.setViewportSize({ width: 641, height: 850 });
      const sidebar = page.getByRole('navigation', { name: '设置分类' });
      assert.equal(await sidebar.evaluate((nav) => getComputedStyle(nav).scrollbarWidth), 'none');
      assert.equal(await sidebar.evaluate((nav) => getComputedStyle(nav).overflowY), 'auto');
      await page.waitForFunction(
        () =>
          document.querySelector('.settings-nav-trigger').getAttribute('aria-expanded') === 'false',
      );
      assert.equal(
        await page.locator('.settings-nav-trigger').getAttribute('aria-expanded'),
        'false',
      );
      assert.equal(
        await page
          .locator('.settings-nav a[aria-current="page"]')
          .evaluate((n) => n === document.activeElement),
        true,
      );
      await page.setViewportSize({ width: 390, height: 850 });
      await page.waitForFunction(
        () => document.activeElement === document.querySelector('.settings-nav-trigger'),
      );
      assert.equal(
        await page.locator('.settings-nav-trigger').evaluate((n) => n === document.activeElement),
        true,
      );
      await page.locator('.settings-nav-trigger').click();
      await page.keyboard.press('End');
      await page.keyboard.press('Tab');
      assert.equal(
        await page.locator('.settings-nav-trigger').getAttribute('aria-expanded'),
        'false',
        'Tab leaves the menu without trapping focus',
      );
      assert.equal(
        writes.filter((w) => w.path !== '/api/appearance').length,
        headerWrites,
        'header navigation never submits business settings',
      );
      await emulateMedia(page, { reducedMotion: 'no-preference' });
      const menu = page.locator('.settings-category-links');
      const menuTrigger = page.locator('.settings-nav-trigger');
      const folder = page.locator('.settings-nav-folder path');
      const waitForOpenFolder = () =>
        page.waitForFunction(() => {
          const path = document.querySelector('.settings-nav-folder path');
          const box = path.getBoundingClientRect();
          const menu = document.querySelector('.settings-category-links').getBoundingClientRect();
          return menu.height > 0 && Math.abs(box.bottom - menu.bottom) < 0.1;
        });
      const beforeFolder = await menuTrigger.boundingBox();
      await menuTrigger.click();
      await waitForOpenFolder();
      assert.deepEqual(await menuTrigger.boundingBox(), beforeFolder);
      assert.deepEqual(
        await folder.evaluate((path) => {
          const svg = path.ownerSVGElement.getBoundingClientRect();
          const label = path
            .closest('nav')
            .querySelector('.settings-nav-current')
            .getBoundingClientRect();
          const centerX = label.left + label.width / 2 - svg.left;
          const centerY = label.top + label.height / 2 - svg.top;
          const bounds = path.getBBox();
          const tabEdge =
            path.closest('nav').querySelector('.settings-nav-trigger').getBoundingClientRect()
              .right - svg.left;
          const shoulder = 2 * centerY - bounds.y;
          const overMenu = svg.width - 25;
          return [
            [tabEdge - 1, centerY],
            [tabEdge + 1, centerY],
            [overMenu, shoulder - 1],
            [overMenu, shoulder + 1],
          ].map(([x, y]) => path.isPointInFill(new DOMPoint(x, y)));
        }),
        [true, false, false, true],
        'the painted label tab is centered horizontally and vertically on its text',
      );
      assert.deepEqual(
        await folder.evaluate((path) => {
          const width = path.ownerSVGElement.clientWidth;
          return [
            [8, 18],
            [width - 25, 18],
            [width - 25, 48],
          ].map(([x, y]) => path.isPointInFill(new DOMPoint(x, y)));
        }),
        [false, false, true],
        'the centered label has two open shoulders',
      );
      assert.equal(await menu.evaluate((n) => n.inert), false);
      await menuTrigger.click();
      assert.equal(await menu.evaluate((n) => n.inert), true, 'closing menu is immediately inert');
      await menu.waitFor({ state: 'hidden' });
      // Rapidly reopen without remounting the menu or losing its interaction state.
      await menuTrigger.click();
      await menu.evaluate(async (node) => {
        const trigger = document.querySelector('.settings-nav-trigger');
        trigger.click();
        await new Promise(requestAnimationFrame);
        trigger.click();
      });
      await waitForOpenFolder();
      assert.equal(await menuTrigger.getAttribute('aria-expanded'), 'true');
      assert.equal(await menu.evaluate((n) => getComputedStyle(n).opacity), '1');
      assert.equal(await menu.evaluate((n) => n.inert), false);
      await page.keyboard.press('Escape');
      assert.equal(await menu.isVisible(), false, 'keyboard closing skips the exit animation');
      await menuTrigger.press('ArrowDown');
      assert.equal(await menu.evaluate((n) => n.getAnimations().length), 0);
      await page.keyboard.press('Escape');
      await emulateMedia(page, { reducedMotion: 'reduce' });
      await menuTrigger.click();
      assert.equal(await menu.evaluate((n) => n.getAnimations().length), 0);
      await menuTrigger.click();
      assert.equal(await menu.isVisible(), false, 'reduced motion closes immediately');
      assert.equal(writes.filter((w) => w.path !== '/api/appearance').length, headerWrites);
      const userSettings = structuredClone(settings);
      const userTerms = structuredClone(terminology);
      const userLayouts = structuredClone(features.layouts);
      const languageWrites = writes.length;
      await category('overview');
      await page.getByRole('button', { name: '搜索设置', exact: true }).click();
      await page.getByRole('searchbox', { name: '搜索设置', exact: true }).fill('语言');
      await page.locator('#settings-search-results').getByText('语言', { exact: true }).click();
      await page.locator('#interface-language:focus').waitFor();
      assert.equal(
        await page.locator('.settings-app').getAttribute('data-settings-category'),
        'general',
      );
      assert.equal(
        await page
          .locator('.settings-header-tools')
          .getByRole('link', { name: 'Palboo 宣传页' })
          .getAttribute('href'),
        'https://palboo.0xtotoro.com/',
      );
      await language.selectOption('en');
      await page.waitForFunction(() => document.documentElement.lang === 'en');
      await page.getByRole('link', { name: 'Palboo Settings', exact: true }).waitFor();
      assert.equal(appearance.language, 'en');
      await mkdir('target/reports/localization', { recursive: true });
      const viewReports = [];
      for (const width of [390, 742, 809, 1280]) {
        await page.setViewportSize({ width, height: 920 });
        for (const id of [
          'overview',
          'next',
          'terminology',
          'board',
          'model-control',
          'bots',
          'general',
        ]) {
          await category(id);
          await page.evaluate(() => scrollTo(0, 0));
          const result = await page.locator('main.settings-content').evaluate((content) => ({
            width: innerWidth,
            overflow: document.documentElement.scrollWidth > innerWidth,
            text: content.innerText,
          }));
          assert.equal(result.overflow, false, `English ${id} fits ${width}px`);
          viewReports.push({ page: id, ...result });
        }
        await category('overview');
        await page.screenshot({ path: `target/reports/localization/settings-en-${width}.png` });
      }
      assert.deepEqual(settings, userSettings, 'language switches never save translated settings');
      assert.deepEqual(terminology, userTerms, 'user terms stay unchanged');
      assert.deepEqual(features.layouts, userLayouts, 'layout identities stay unchanged');
      assert.ok(
        writes
          .slice(languageWrites)
          .every(
            (write) =>
              write.path === '/api/appearance' ||
              (write.path === '/api/grokbot/setup' && write.body.action === 'status') ||
              (write.path === '/api/features' &&
                write.body.op === 'bots-catalog' &&
                !write.body.refresh),
          ),
        JSON.stringify(writes.slice(languageWrites)),
      );
      await writeFile(
        'target/reports/localization/settings-english.json',
        JSON.stringify(viewReports, null, 2),
      );
      await page.reload();
      await page.waitForFunction(() => document.documentElement.lang === 'en');
      await page.evaluate(() => (location.hash = '#settings-general/interface-language'));
      await page.locator('#interface-language:focus').waitFor();
      await language.selectOption('zh-CN');
      await page.waitForFunction(() => document.documentElement.lang === 'zh-CN');
      await page.getByRole('link', { name: /^Palboo (设置|开发版)$/ }).waitFor();
      await category('prompts');
      await editPromptName.click();
      await promptName.fill('我的短名称');
      const savedPromptName = page.waitForResponse(
        (response) =>
          response.url().endsWith('/api/settings') && response.request().method() === 'POST',
      );
      await promptName.press('Enter');
      assert.equal((await savedPromptName).ok(), true);
      assert.equal(settings.quickPrompts[0].label, '我的短名称');
      assert.equal(settings.quickPrompts[0].prompt, originalPromptBody);
      assert.equal(
        await firstPrompt.locator('.settings-prompt-label-tag').textContent(),
        '我的短名称',
      );
      await firstPrompt.getByRole('button', { name: '删除常用提示词 1' }).click();
      const promptDelete = page.getByRole('dialog', { name: /删除提示词/ });
      await promptDelete.getByRole('button', { name: '取消', exact: true }).click();
      assert.equal(await promptBody.inputValue(), originalPromptBody);
      await verifyModelSearch(browser, origin);
      await verifyMenuEyeBlink(browser, origin);
      settings = { ...structuredClone(fixtureSettings), quickPromptClickMode: 'direct' };
      features.mainPlacement = 'sidebar';
      features.layouts = {};
      features.features = ['bots', 'next', 'outline'].map((id) => ({
        id,
        open: true,
        placement: 'sidebar',
        owner: id,
        pending: null,
      }));
      for (const settingsAdvanced of [false, true]) {
        appearance = {
          ...appearance,
          language: 'zh-CN',
          settingsAdvanced,
          hiddenSettingsPreviews: [],
        };
        await verifyPreviewParity(browser, origin, settingsAdvanced, writes);
      }
      assert.deepEqual(errors, []);
    } catch (error) {
      await page
        .screenshot({ path: 'target/reports/settings-modes-failure.png', timeout: 3000 })
        .catch(() => {});
      await page
        .content()
        .then((html) => writeFile('target/reports/settings-modes-failure.html', html))
        .catch(() => {});
      if (errors.length) throw new AggregateError([error], errors.join('\n'));
      throw error;
    } finally {
      await cleanup();
    }
  },
);

async function verifyPreviewParity(browser, origin, advanced, writes) {
  const page = await browser.newPage({ reducedMotion: 'reduce' });
  page.setDefaultTimeout(6000);
  try {
    await page.goto(origin + '/#token=fixture');
    await page.locator(`.settings-app[data-settings-advanced="${advanced}"]`).waitFor();
    const workspace = page.locator('[data-preview-workspace]');
    const tab = workspace.getByRole('tab', { name: '下一步建议', exact: true });
    const toggle = page.getByRole('switch', { name: '启用下一步建议', exact: true });
    await tab.waitFor();
    await toggle.click();
    await tab.waitFor({ state: 'detached' });
    await toggle.click();
    await tab.waitFor();
    const before = writes.length;
    await workspace.getByRole('tab', { name: 'Agent 委派', exact: true }).click();
    await workspace.getByRole('button', { name: '代码审查', exact: true }).waitFor();
    await openSettingsPage(page, 'prompts');
    const prompts = page.locator('[data-preview-scene=prompts]');
    const editor = prompts.locator('.preview-composer textarea');
    await prompts.locator('[data-quick-prompt="0"]').click();
    await prompts.locator('.preview-sent-message').filter({ hasText: '继续' }).waitFor();
    assert.equal(await editor.inputValue(), '');
    await editor.fill('草稿');
    await prompts.locator('[data-quick-prompt="1"]').click();
    await page.waitForFunction((el) => el.value === '草稿\n执行', await editor.elementHandle());
    assert.equal(await prompts.locator('.preview-sent-message').textContent(), '继续');
    await openSettingsPage(page, 'chat-archive');
    const archive = page.locator('.feature-archive-example');
    await archive.getByText('核对作品集导航', { exact: true }).waitFor();
    await page.locator('#chat-archive-host').selectOption('cloud');
    await archive.getByText('比较项目卡片的布局', { exact: true }).waitFor();
    assert.equal(await archive.locator('select').count(), 0);
    assert.equal(writes.length, before, 'preview commands stay local');
  } finally {
    await page.close();
  }
}

async function verifySettingsScale(browser, origin) {
  const page = await browser.newPage({ reducedMotion: 'reduce', deviceScaleFactor: 2 });
  page.setDefaultTimeout(5000);
  try {
    await page.goto(origin + '/?settings-tab=shared#token=fixture');
    const preview = page.locator('.settings-overview-preview');
    await preview.locator('.settings-segment-indicator:visible').first().waitFor();
    for (const [width, height, scale] of [
      [990, 914, 1],
      [1280, 900, 1.1],
      [1440, 900, 1.2],
      [2340, 1230, 1.5],
      [1920, 750, 1.25],
      [1120, 900, 1],
    ]) {
      await page.setViewportSize({ width, height });
      await page.waitForFunction(
        (expected) => Math.abs(document.body.currentCSSZoom - expected) < 0.001,
        scale,
      );
      const geometry = await preview.evaluate((node) => {
        const rect = (selector) => document.querySelector(selector).getBoundingClientRect();
        const group = node.querySelector('[data-settings-segmented]');
        const button = group.querySelector('[aria-pressed=true]').getBoundingClientRect();
        const indicator = group
          .querySelector('.settings-segment-indicator')
          .getBoundingClientRect();
        return {
          width: rect('.settings-app').width,
          tool: rect('.settings-search-trigger').width,
          bottom: rect('.settings-nav').bottom,
          overflow: document.documentElement.scrollWidth - innerWidth,
          indicatorError: Math.max(
            Math.abs(button.x - indicator.x),
            Math.abs(button.width - indicator.width),
          ),
        };
      });
      assert.equal(geometry.overflow, 0);
      assert.ok(geometry.bottom <= height, JSON.stringify(geometry));
      assert.ok(Math.abs(geometry.width - Math.min(width, 1064 * scale)) < 1);
      assert.ok(Math.abs(geometry.tool - 34 * scale) < 1);
      assert.ok(geometry.indicatorError < 1);
    }
    await page.evaluate(() => sessionStorage.setItem('palboo-settings-embedded', 'true'));
    await page.setViewportSize({ width: 2340, height: 1230 });
    await page.reload();
    assert.equal((await page.locator('.settings-app').boundingBox()).width, 1064);
  } finally {
    await page.close();
  }
}

async function verifyModelSearch(browser, origin) {
  const page = await browser.newPage({
    viewport: { width: 420, height: 640 },
    reducedMotion: 'reduce',
  });
  page.setDefaultTimeout(5000);
  try {
    await page.route('**/api/model-control/state', async (route) => {
      const response = await route.fetch();
      const state = await response.json();
      state.preferences.groups = [{ id: 'private', name: 'private-group-name' }];
      state.preferences.modelOverrides = { fixture: { groupId: 'private' } };
      state.snapshot.models = [
        {
          id: 'fixture',
          label: 'Fixture',
          reasoning: ['none', 'low', 'medium', 'high', 'xhigh', 'max', 'ultra'],
          fast: false,
        },
      ];
      await route.fulfill({ json: state });
    });
    await page.goto(origin + '/#token=fixture');
    await page.getByRole('switch', { name: '启用回答大纲', exact: true }).waitFor();
    const levels = page.locator('#model-levels');
    assert.equal(await levels.count(), 0);
    await page.getByRole('switch', { name: '启用模型切换', exact: true }).waitFor();
    await page.locator('#settings-side-chat-handoff-enabled').waitFor();
    const trigger = page.getByRole('button', { name: '搜索设置', exact: true });
    const search = page.getByRole('searchbox', { name: '搜索设置' });
    const results = page.locator('#settings-search-results button');
    await trigger.click();
    for (const query of ['模型快切', 'Deck', '思考等级', '思考深度']) {
      await search.fill(query);
      assert.equal(await results.count(), 1, query);
    }
    await search.press('Enter');
    await levels.locator('.model-level-chip:focus').waitFor();
    assert.equal(await levels.locator('.model-level-chip').count(), 7);
    assert.equal(await page.locator('#settings-preview-shell').evaluate((n) => n.inert), false);
    await page.evaluate(() => scrollTo({ top: 0, behavior: 'instant' }));
    const eye = await page.locator('.settings-preview-title:visible').boundingBox();
    const title = await page
      .locator('.settings-page-heading > h1:visible, .settings-nav-trigger:visible')
      .boundingBox();
    assert.ok(
      Math.abs(eye.y + eye.height / 2 - title.y - title.height / 2) < 1,
      'the preview eye aligns with the page title',
    );
    assert.ok(
      Math.abs(eye.x - title.x - title.width) < 1,
      'preview follows the compact directory trigger',
    );
    assert.equal(await levels.locator('summary').count(), 0);
    await page
      .locator('#model-organization h3')
      .filter({ hasText: 'private-group-name' })
      .waitFor({ state: 'attached' });
    await trigger.click();
    await search.fill('private-group-name');
    assert.equal(await results.count(), 0);
    await search.fill('思考等级');
    assert.equal(await results.count(), 1);
    await search.press('Enter');
    await levels.locator('.model-level-chip:focus').waitFor();
    const preview = page.locator('#settings-preview-shell');
    await page.setViewportSize({ width: 1280, height: 900 });
    assert.equal(await preview.evaluate((n) => n.inert), false);
    await page.setViewportSize({ width: 640, height: 700 });
    await page.getByRole('button', { name: '收起联动预览', exact: true }).click();
    await page.setViewportSize({ width: 1280, height: 900 });
    assert.equal(await preview.getAttribute('aria-hidden'), 'true');
    assert.equal(await levels.locator('.model-level-chip').first().isVisible(), true);
  } finally {
    await page.close();
  }
}

async function verifyMenuEyeBlink(browser, origin) {
  const page = await browser.newPage({ viewport: { width: 1200, height: 860 } });
  const errors = [];
  page.on('pageerror', (e) => errors.push(e.stack ?? e.message));

  try {
    await page.addInitScript(() => {
      window.brandBlinks = [];
      window.wordmarkOtherAnims = [];
      const orig = Element.prototype.animate;
      Element.prototype.animate = function (frames, options) {
        if (this.hasAttribute?.('data-brand-eyes')) {
          window.brandBlinks.push({
            frames,
            duration: typeof options === 'number' ? options : options?.duration,
          });
        } else if (this.closest?.('.settings-brand')) {
          window.wordmarkOtherAnims.push(this.tagName);
        }
        return orig.call(this, frames, options);
      };
    });

    await page.goto(`${origin}/#token=fixture`);
    await page.locator('.settings-wordmark [data-brand-eyes]').waitFor();
    await page.locator('.settings-nav-children a').first().waitFor();

    // Initial load never blinks.
    assert.equal(await page.evaluate(() => window.brandBlinks.length), 0, 'no initial load blink');

    // URL hash navigation & history.back -> no blink.
    await page.evaluate(() => {
      location.hash = '#settings-appearance';
    });
    await page.locator('.settings-nav a[href="#settings-overview"][aria-current="page"]').waitFor();
    await page.goBack();
    assert.equal(
      await page.evaluate(() => window.brandBlinks.length),
      0,
      'URL/history navigation does not blink',
    );

    // Clicking a menu item blinks once on [data-brand-eyes] only.
    const appearanceLink = page.locator('.settings-nav a[href="#settings-overview"]');
    await appearanceLink.click();
    assert.equal(await page.evaluate(() => window.brandBlinks.length), 1, 'menu click blinks once');
    assert.equal(await page.evaluate(() => window.brandBlinks[0].duration), 220);
    assert.deepEqual(
      await page.evaluate(() => window.wordmarkOtherAnims),
      [],
      'PALB letters and brand container never animate',
    );
    await finishAnimations(page.locator('.settings-wordmark'));

    // Repeat-clicking the currently active item blinks once again.
    await appearanceLink.click();
    assert.equal(
      await page.evaluate(() => window.brandBlinks.length),
      2,
      'repeat click on active item blinks',
    );

    // Rapid consecutive clicks never queue multiple animations on the eyes.
    await page.locator('.settings-nav a[href="#settings-overview"]').click();
    await page.locator('.settings-nav a[href="#settings-overview"]').click();
    await openSettingsPage(page, 'board');
    const activeEyeAnims = await page
      .locator('.settings-wordmark [data-brand-eyes]')
      .evaluate((el) => el.getAnimations().length);
    assert.ok(
      activeEyeAnims <= 1,
      `expected at most 1 active eye animation, got ${activeEyeAnims}`,
    );
    await finishAnimations(page.locator('.settings-wordmark'));

    // Enter activation stays immediate (no decorative blink).
    await page.evaluate(() => (window.brandBlinks = []));
    await appearanceLink.focus();
    await page.keyboard.press('Enter');
    assert.equal(
      await page.evaluate(() => window.brandBlinks.length),
      0,
      'Enter activation does not blink',
    );

    // Reduced motion prevents blinking and cancels in-flight blink.
    await emulateMedia(page, { reducedMotion: 'reduce' });
    await page.locator('.settings-nav a[href="#settings-overview"]').click();
    assert.equal(
      await page.evaluate(() => window.brandBlinks.length),
      0,
      'reduced motion skips blink',
    );
    await emulateMedia(page, { reducedMotion: 'no-preference' });

    // Mobile narrow dropdown directory (<= 640px): trigger does not blink, item click blinks once.
    await page.setViewportSize({ width: 390, height: 844 });
    await page.evaluate(() => (window.brandBlinks = []));
    await page.locator('.settings-nav-trigger').click();
    assert.equal(
      await page.evaluate(() => window.brandBlinks.length),
      0,
      'nav trigger does not blink',
    );
    await openSettingsPage(page, 'board');
    assert.equal(
      await page.evaluate(() => window.brandBlinks.length),
      1,
      'mobile menu item click blinks once',
    );
    assert.deepEqual(errors, []);
  } finally {
    await page.close();
  }
}
