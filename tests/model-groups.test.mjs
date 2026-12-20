/* [INPUT]: Real model classification/settings/view components and isolated synthetic model API.
 * [OUTPUT]: Classification, persisted groups, level visibility, failure/conflict retention, matrix compatibility and preset speed handling.
 * [POS]: No real model switches, chats or preferences. [PROTOCOL]: Keep tests/AGENTS.md in sync. */
import test from 'node:test';
import assert from 'node:assert/strict';
import { build } from 'esbuild';
import { readFileSync, mkdirSync, readdirSync } from 'node:fs';
import { chromium } from 'playwright';
import { closeOwnedBrowser } from './cdp-ownership-peer.mjs';
const catalog = await build({
  entryPoints: ['ui/features/model/catalog.ts'],
  bundle: true,
  write: false,
  format: 'esm',
});
const { automaticManufacturer, modelGroup, groupedModels, uniquePresetName, uniquePresetNames } =
  await import(
    `data:text/javascript;base64,${Buffer.from(catalog.outputFiles[0].text).toString('base64')}`
  );
const model = (id, label = id) => ({ id, label, reasoning: ['low', 'high'], fast: false });
test('manufacturer ignores routing prefixes, handles conflicts and manual groups without merging routes', () => {
  assert.equal(
    automaticManufacturer(model('workbuddy-plugin/claude-opus-test', 'Claude test')),
    'Anthropic',
  );
  assert.equal(automaticManufacturer(model('google-route/gpt-test', 'GPT test')), 'OpenAI');
  assert.equal(automaticManufacturer(model('group/private-name', 'custom')), '');
  assert.equal(automaticManufacturer(model('gpt-test', 'Claude test')), '');
  assert.equal(automaticManufacturer(model('foo/my-gpt-wrapper')), '');
  const prefs = {
    pinned: [],
    presets: [],
    groups: [{ id: 'coding', name: '编程' }],
    modelOverrides: { a: { manufacturer: '新厂家', groupId: 'coding' } },
  };
  assert.deepEqual(modelGroup(model('a'), prefs), { id: 'custom:coding', name: '编程' });
  delete prefs.modelOverrides.a.groupId;
  assert.equal(modelGroup(model('a'), prefs).name, '新厂家');
  delete prefs.modelOverrides.a;
  assert.equal(modelGroup(model('a'), prefs).name, '未分类');
  const routes = [
    model('route-a/claude-test', 'Claude test'),
    model('route-b/claude-test', 'Claude test'),
  ];
  assert.equal(groupedModels(routes, prefs)[0].models.length, 2);
});

test('unconnected mainstream model families are classified without creating empty groups', () => {
  const examples = [
    ['MiniMaxAI/MiniMax-M2.7-highspeed', 'MiniMax'],
    ['route/minimax-m3', 'MiniMax'],
    ['baidu/ERNIE-4.5-300B-A47B', '百度'],
    ['doubao-seed-2-0-pro', '字节跳动'],
    ['seed-oss-36b-instruct', '字节跳动'],
    ['xiaomi/mimo-v2.5', '小米'],
    ['us.amazon.nova-pro-v1:0', 'Amazon'],
    ['nova-2-lite', 'Amazon'],
    ['cohere.command-r-v1:0', 'Cohere'],
    ['command-a-03-2025', 'Cohere'],
    ['microsoft/Phi-4-mini-instruct', 'Microsoft'],
    ['mai-1-preview', 'Microsoft'],
    ['nvidia/NVIDIA-Nemotron-3-Nano-30B', 'NVIDIA'],
    ['nvidia/Llama-3.1-Nemotron-70B-Instruct', 'NVIDIA'],
    ['meta-llama/Llama-3.1-70B-Instruct', 'Meta'],
    ['route/Qwen3-Coder', '阿里云'],
    ['route/glm-5', '智谱'],
    ['route/kimi-k2', '月之暗面'],
    ['route/hunyuan-turbo', '腾讯'],
    ['route/step-3', '阶跃星辰'],
    ['mistral-large', 'Mistral'],
    ['deepseek-r1', 'DeepSeek'],
    ['gemini-pro', 'Google'],
    ['grok-4', 'xAI'],
    ['gpt-test', 'OpenAI'],
    ['claude-test', 'Anthropic'],
  ];
  for (const [id, maker] of examples) assert.equal(automaticManufacturer(model(id)), maker, id);
  assert.equal(automaticManufacturer(model('minimax-route/private-alias')), '');
  assert.equal(automaticManufacturer(model('proxy/minimax_M2.5')), 'MiniMax');
  assert.equal(automaticManufacturer(model('gpt-test', 'MiniMax M2')), '');
  assert.deepEqual(groupedModels([], { pinned: [], presets: [] }), []);
});

test(
  'settings manage groups while matrix keeps favorites, presets, identity and remembered expansion',
  { timeout: 60000 },
  async () => {
    const bundle = await build({
      stdin: {
        contents: `
    import React from 'react'; import {createRoot} from 'react-dom/client';
    import {ModelControlSettings} from './ui/settings/model-control-settings';
    import {ModelView} from './ui/features/model/view';
    window.render = state => {
      window.viewRoot ||= createRoot(document.getElementById('view-content'));
      window.viewRoot.render(<ModelView state={state} busy={false} reading={{}} action={async (data, action) => {
        if(action === 'apply') { window.applied = data; return; }
        const res = await fetch('/api/model-control/' + action, {method:'POST', body:JSON.stringify(data)});
        const next = await res.json(); window.render(next); return next;
      }}/>);
    };
    createRoot(document.getElementById('settings')).render(<ModelControlSettings live={true}/>);
  `,
        resolveDir: process.cwd(),
        loader: 'tsx',
      },
      bundle: true,
      write: false,
    });
    let state = {
      revision: 1,
      preferences: {
        enabled: true,
        pinned: ['gpt-test'],
        modelOrder: ['gpt-test', 'route-a/claude-test', 'route-b/claude-test', 'custom'],
        presets: [
          {
            id: 'p',
            agent: 'codex',
            name: '旧预设',
            selection: { model: 'gpt-test', reasoning: 'high', speed: 'standard' },
          },
        ],
      },
      snapshot: {
        target: { id: 'fixture' },
        revision: 'host-v1',
        status: 'ready',
        message: '',
        current: { model: 'gpt-test', reasoning: 'high', speed: 'standard' },
        models: [
          { ...model('gpt-test', 'GPT test'), reasoning: ['low', 'high', 'persistent'] },
          model('route-a/claude-test', 'Claude test'),
          model('route-b/claude-test', 'Claude test'),
          model('custom', '私有别名'),
        ],
      },
    };
    const originalPresets = structuredClone(state.preferences.presets);
    let rejectNext = false,
      conflictNext = false,
      writes = 0;
    const errors = [];
    const browser = await chromium.launch({ headless: true });
    const page = await browser.newPage({ viewport: { width: 1000, height: 1000 } });
    page.on('pageerror', (error) => errors.push(error.message));
    try {
      await page.route('http://127.0.0.1:48002/**', async (route) => {
        const path = new URL(route.request().url()).pathname;
        if (!path.startsWith('/api/'))
          return route.fulfill({
            contentType: 'text/html',
            body: '<div id="settings"></div><hr><div id="view"><div id="view-content" class="feature-body"></div></div>',
          });
        if (route.request().method() === 'POST') {
          writes++;
          const body = route.request().postDataJSON();
          if (conflictNext) {
            conflictNext = false;
            state.revision++;
            return route.fulfill({ status: 409, json: { message: 'model_control_conflict' } });
          }
          if (rejectNext) {
            rejectNext = false;
            return route.fulfill({ status: 500, json: { message: '模拟保存失败' } });
          }
          if (path.endsWith('/preferences')) {
            assert.equal(body.revision, state.revision);
            Object.assign(state.preferences, body.patch);
            state.revision++;
          }
        }
        await route.fulfill({ json: state });
      });
      await page.goto('http://127.0.0.1:48002');
      const assetDir = 'target/web/assets';
      const css = readdirSync(assetDir)
        .filter((name) => /^(index|tokens)-.*\.css$/.test(name))
        .map((name) => readFileSync(`${assetDir}/${name}`, 'utf8'))
        .join('\n');
      await page.addStyleTag({
        content:
          css +
          '\n' +
          readFileSync('ui/features/model/styles.css', 'utf8') +
          '\nbody{padding:16px;}#settings,#view{max-width:740px;margin:20px auto;}#view{--fg:#222;--muted:#666;--accent:#999;--line:#ddd;--hover:#eee;--model-column-width:180px;--model-font-size:14px;}',
      });
      await page.addScriptTag({ content: bundle.outputFiles[0].text });
      await page.evaluate((state) => window.render(state), state);
      const settings = page.locator('#settings'),
        view = page.locator('#view');
      await view.getByRole('button', { name: '编辑预设', exact: true }).waitFor();
      const editBox = await view
        .getByRole('button', { name: '编辑预设', exact: true })
        .boundingBox();
      const iconBox = await view.locator('.model-preset-edit svg').boundingBox();
      assert.equal(editBox.width, 32);
      assert.equal(editBox.height, 32);
      assert.equal(iconBox.width, 18);
      assert.equal(iconBox.height, 18);
      assert.equal(await view.locator('.model-row:visible').count(), 1);
      assert.equal(await view.locator('[data-model-group]').count(), 0);
      assert.equal(await settings.locator('#model-levels > summary').count(), 0);
      const levels = settings.locator('#model-levels');
      const high = levels.getByRole('button', { name: 'High', exact: true });
      const restore = levels.getByRole('button', { name: '恢复全部' });
      const columnsWidth = () =>
        view
          .locator('.feature-model')
          .evaluate((node) =>
            parseFloat(getComputedStyle(node).getPropertyValue('--reasoning-min-width')),
          );
      const persistent = settings.getByRole('switch', { name: '显示持续模式入口 ∞' });
      const lastColumn = view.locator('[data-reasoning=persistent]');
      await lastColumn.waitFor();
      assert.ok(await persistent.isChecked());
      await persistent.click();
      await settings.locator('#model-show-persistent[aria-checked=false]').waitFor();
      assert.equal(state.preferences.showPersistent, false);
      await page.evaluate((data) => window.render(data), state);
      await lastColumn.waitFor({ state: 'detached' });
      const originalWidth = await columnsWidth();
      assert.equal(await high.getAttribute('aria-pressed'), 'true');
      await high.click();
      await levels.getByRole('button', { name: 'High', exact: true, pressed: false }).waitFor();
      await page.evaluate((data) => window.render(data), state);
      await view.locator('.model-current-level').waitFor();
      assert.deepEqual(state.preferences.hiddenReasoningLevels, ['high']);
      assert.equal(
        await levels.getByRole('button', { name: 'Low', exact: true }).isDisabled(),
        true,
      );
      assert.equal(await view.locator('[data-reasoning="high"]').count(), 0);
      assert.match(await view.locator('.model-current-level').textContent(), /High/);
      assert.ok((await columnsWidth()) < originalWidth);
      assert.deepEqual(state.preferences.presets, originalPresets);
      assert.equal(await page.evaluate(() => window.applied), undefined);
      await view.locator('.model-preset-choice').click();
      assert.deepEqual(
        (await page.evaluate(() => window.applied)).selection,
        originalPresets[0].selection,
      );
      await restore.click();
      await levels.getByRole('button', { name: 'High', exact: true, pressed: true }).waitFor();
      assert.deepEqual(state.preferences.hiddenReasoningLevels, []);
      assert.equal(state.preferences.showPersistent, false);
      await persistent.click();
      await settings.locator('#model-show-persistent[aria-checked=true]').waitFor();
      assert.equal(state.preferences.showPersistent, true);
      assert.deepEqual(state.preferences.presets, originalPresets);
      await page.evaluate((data) => window.render(data), state);
      await lastColumn.waitFor();
      await view.locator('[data-reasoning="high"][aria-pressed="true"]').waitFor();
      assert.equal(await view.locator('.model-current-level').count(), 0);
      await view.getByRole('button', { name: '所有模型', exact: true }).click();
      assert.equal(await view.locator('.model-tile').count(), 4);
      assert.equal(
        await view.locator('[data-model-tile="gpt-test"]').getAttribute('aria-pressed'),
        'true',
      );
      assert.equal(await view.locator('.model-tile .model-route').count(), 2);
      await view.locator('[data-model-tile="route-b/claude-test"]').click();
      await view.getByRole('button', { name: '关闭所有模型' }).click();
      await view.locator('[data-model="route-b/claude-test"][data-reasoning="high"]').click();
      assert.equal(
        (await page.evaluate(() => window.applied)).selection.model,
        'route-b/claude-test',
      );
      await view.getByRole('button', { name: '所有模型', exact: true }).click();
      await view.locator('[data-model-tile="route-b/claude-test"]').click();
      await page.evaluate(() => window.dispatchEvent(new Event('focus')));
      await settings.getByRole('region', { name: '整理模型列表', exact: true }).waitFor();
      assert.equal(await settings.getByLabel('批量指定厂家').isVisible(), false);
      const writesBeforeSearch = writes;
      await settings.getByRole('searchbox', { name: '搜索模型' }).fill('route-b/');
      assert.equal(await settings.locator('[data-model-id]').count(), 1);
      assert.equal(
        await settings.locator('[data-model-id]').getAttribute('data-model-id'),
        'route-b/claude-test',
      );
      assert.equal(await settings.locator('[data-model-id]').getAttribute('draggable'), 'false');
      await settings.getByRole('searchbox', { name: '搜索模型' }).fill('');
      await settings.getByLabel('筛选模型分组').selectOption('vendor:Anthropic');
      assert.equal(await settings.locator('[data-model-id]').count(), 2);
      await settings.getByLabel('筛选模型分组').selectOption('all');
      assert.equal(writes, writesBeforeSearch);
      const claudeRows = settings
        .getByRole('region', { name: '分组：Anthropic' })
        .locator('[data-model-id]');
      const orderBeforeDrag = [...state.preferences.modelOrder];
      const source = claudeRows.first();
      const target = claudeRows.last();
      await source.hover({ position: { x: 48, y: 12 } });
      const dragSourceBounds = await source.boundingBox();
      await page.mouse.down();
      await page.mouse.move(dragSourceBounds.x + 56, dragSourceBounds.y + 20, { steps: 4 });
      await source.and(page.locator('[data-dragging="true"]')).waitFor();
      const position = { x: 90, y: await target.evaluate((row) => row.offsetHeight * 0.8) };
      await target.hover({ position });
      // Native dragging may only enter the row on the first move; the second sends dragover.
      await target.hover({ position });
      await target.and(page.locator('[data-drop-edge="after"]')).waitFor();
      await page.mouse.up();
      await page.waitForFunction(
        () =>
          document.querySelector('#settings [aria-label="分组：Anthropic"] [data-model-id]')
            ?.dataset.modelId === 'route-b/claude-test',
      );
      assert.deepEqual(state.preferences.pinned, ['gpt-test']);
      assert.deepEqual(state.preferences.presets, originalPresets);
      await claudeRows.first().press('Alt+ArrowDown');
      await page.waitForFunction(
        () =>
          document.querySelector('#settings [aria-label="分组：Anthropic"] [data-model-id]')
            ?.dataset.modelId === 'route-a/claude-test',
      );
      assert.deepEqual(state.preferences.modelOrder, orderBeforeDrag);
      await settings.getByLabel('新模型分组名称').fill('编程');
      rejectNext = true;
      await settings.getByRole('button', { name: '新增分组' }).click();
      await page
        .getByRole('alert')
        .filter({ hasText: /未能确认模型设置已保存/ })
        .waitFor();
      assert.equal(await settings.getByLabel('新模型分组名称').inputValue(), '编程');
      await settings.getByRole('button', { name: '新增分组' }).click();
      await settings.getByRole('region', { name: '分组：编程' }).waitFor();
      const groupId = state.preferences.groups[0].id;
      const groupOrderBefore = await settings
        .locator('[aria-label^="分组："]')
        .evaluateAll((nodes) => nodes.map((node) => node.getAttribute('aria-label')));
      await settings
        .getByRole('group', { name: '排序分组 Anthropic', exact: true })
        .press('Alt+ArrowDown');
      await page.waitForFunction(
        (before) =>
          JSON.stringify(
            [...document.querySelectorAll('#settings [aria-label^="分组："]')].map((node) =>
              node.getAttribute('aria-label'),
            ),
          ) !== JSON.stringify(before),
        groupOrderBefore,
      );
      await settings
        .getByRole('group', { name: '排序分组 Anthropic', exact: true })
        .press('Alt+ArrowUp');
      await page.waitForFunction(
        (before) =>
          JSON.stringify(
            [...document.querySelectorAll('#settings [aria-label^="分组："]')].map((node) =>
              node.getAttribute('aria-label'),
            ),
          ) === JSON.stringify(before),
        groupOrderBefore,
      );
      await settings.getByLabel('选择 私有别名', { exact: true }).check();
      await settings.getByLabel('批量操作', { exact: true }).selectOption('maker');
      await settings.getByLabel('批量指定厂家').fill('私人厂家');
      const [manufacturerSaved] = await Promise.all([
        page.waitForResponse((response) => {
          const request = response.request();
          return (
            response.url().endsWith('/api/model-control/preferences') &&
            request.method() === 'POST' &&
            request.postDataJSON().patch?.modelOverrides?.custom?.manufacturer === '私人厂家'
          );
        }),
        settings.getByRole('button', { name: '指定厂家', exact: true }).click(),
      ]);
      assert.equal(manufacturerSaved.status(), 200);
      assert.equal(
        (await manufacturerSaved.json()).preferences.modelOverrides.custom.manufacturer,
        '私人厂家',
      );
      await settings
        .getByRole('region', { name: '分组：私人厂家' })
        .getByText('手动', { exact: true })
        .waitFor();
      await settings.getByLabel('批量操作', { exact: true }).selectOption('group');
      await settings.getByLabel('批量移动分组').selectOption(groupId);
      await settings.getByRole('button', { name: '移动模型' }).click();
      await settings
        .getByRole('region', { name: '分组：编程' })
        .getByLabel('选择 私有别名')
        .waitFor();
      assert.deepEqual(state.preferences.modelOverrides.custom, {
        manufacturer: '私人厂家',
        groupId,
      });
      await settings.getByLabel('分组名称 编程', { exact: true }).fill('工作');
      conflictNext = true;
      await settings.getByRole('button', { name: /^保存分组名称 / }).click();
      await page
        .getByRole('alert')
        .filter({ hasText: '未能确认模型设置已保存。请先核对当前设置。' })
        .waitFor();
      assert.equal(
        await settings.getByLabel('分组名称 编程', { exact: true }).inputValue(),
        '工作',
      );
      await settings.getByRole('button', { name: /^保存分组名称 / }).click();
      await settings.getByRole('region', { name: '分组：工作' }).waitFor();
      const beforeDelete = writes;
      await settings.getByRole('button', { name: '删除分组' }).click();
      await settings
        .locator('.settings-key-dialog[open]')
        .getByRole('button', { name: '取消', exact: true })
        .click();
      assert.equal(writes, beforeDelete, 'cancelled deletion does not write preferences');
      await settings.getByRole('button', { name: '删除分组' }).click();
      await settings
        .locator('.settings-key-dialog[open]')
        .getByRole('button', { name: '确认删除', exact: true })
        .click();
      await settings.getByRole('region', { name: '分组：私人厂家' }).waitFor();
      assert.equal(writes, beforeDelete + 1, 'deleting does not submit the rename form');
      assert.equal(state.preferences.modelOverrides.custom.groupId, undefined);
      await settings.getByLabel('批量操作', { exact: true }).selectOption('reset');
      await settings.getByRole('button', { name: '恢复自动分类' }).click();
      await settings
        .locator('.settings-key-dialog[open]')
        .getByRole('button', { name: '确认恢复', exact: true })
        .click();
      await settings
        .getByRole('region', { name: '分组：未分类' })
        .getByLabel('选择 私有别名')
        .waitFor();
      assert.deepEqual(state.preferences.presets, originalPresets);
      assert.deepEqual(state.preferences.pinned, ['gpt-test']);
      assert.deepEqual(state.preferences.modelOrder, [
        'gpt-test',
        'route-a/claude-test',
        'route-b/claude-test',
        'custom',
      ]);
      await page.evaluate((state) => window.render(state), state);
      await view.getByRole('button', { name: '所有模型', exact: true }).click();
      await view.locator('[data-model-group="vendor:Anthropic"]').waitFor();
      assert.equal(
        await view.locator('[data-model-group="vendor:Anthropic"] .model-tile').count(),
        2,
      );
      state.snapshot.models = state.snapshot.models.filter((m) => m.id !== 'custom');
      state.preferences.modelOverrides.custom = { manufacturer: '保留厂家' };
      await page.evaluate(() => window.dispatchEvent(new Event('focus')));
      await settings.getByRole('region', { name: '整理模型列表', exact: true }).waitFor();
      await settings
        .getByRole('region', { name: '分组：保留厂家' })
        .getByText('手动 · 暂不可用')
        .waitFor();
      state.snapshot.models.push(
        model('custom', '私有别名'),
        model('route-new/gemini-test', 'Gemini test'),
      );
      await settings.getByRole('button', { name: '刷新可用模型', exact: true }).click();
      await settings.getByRole('region', { name: '分组：Google' }).waitFor();
      await settings
        .getByRole('region', { name: '分组：保留厂家' })
        .getByText('手动', { exact: true })
        .waitFor();
      assert.equal(state.preferences.modelOverrides.custom.manufacturer, '保留厂家');

      if (process.env.PALBOO_TEST_SCREENSHOTS === '1')
        mkdirSync('target/reports/model-groups', { recursive: true });
      if (process.env.PALBOO_TEST_SCREENSHOTS === '1')
        await page.screenshot({
          path: 'target/reports/model-groups/settings-wide.png',
          fullPage: true,
        });
      await page.setViewportSize({ width: 360, height: 800 });
      if (process.env.PALBOO_TEST_SCREENSHOTS === '1')
        await page.screenshot({
          path: 'target/reports/model-groups/settings-narrow.png',
          fullPage: true,
        });
      assert.ok(
        await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth),
        'narrow layout must not overflow',
      );
      if (process.env.PALBOO_TEST_SCREENSHOTS === '1')
        await page.screenshot({
          path: 'target/reports/model-groups/settings-narrow.png',
          fullPage: true,
        });
      // Render the real component with a representative dense catalog, not a hand-drawn mockup.
      const favoriteLabels = [
        'GPT-6-Astra',
        'GPT-6.1-Sol',
        'Claude-opus-5-5-kiro',
        'Claude-opus-5-5',
        'Deepseek-V4.1-Flash · WorkBuddy',
      ];
      const catalogIds = [
        'claude-preview',
        'deepseek-preview',
        'gemini-preview',
        'gpt-preview',
        'grok-preview',
        'glm-preview',
        'kimi-preview',
        'hy3-preview',
        'step-preview',
        'minimax-preview',
        'private-preview',
      ];
      state.snapshot.models = [
        ...favoriteLabels.map((label, index) => model(`favorite-${index}`, label)),
        ...catalogIds.map((id) => model(`catalog/${id}`, id)),
      ].map((item) => ({ ...item, reasoning: ['low', 'medium', 'high', 'xhigh', 'max', 'ultra'] }));
      state.preferences.pinned = favoriteLabels.map((_, i) => `favorite-${i}`);
      state.preferences.modelColumnWidth = 245;
      state.preferences.modelOrder = state.snapshot.models.map((m) => m.id);
      state.preferences.modelOverrides = {};
      state.preferences.groups = [];
      state.preferences.expandedGroups = ['vendor:OpenAI', 'unknown'];
      state.preferences.groupOrder = [];
      state.preferences.presets = [
        {
          id: 'design',
          name: 'sol',
          selection: { model: 'favorite-1', reasoning: 'high', speed: 'standard' },
        },
      ];
      state.snapshot.current = state.preferences.presets[0].selection;
      await page.setViewportSize({ width: 860, height: 960 });
      await page.addStyleTag({
        content:
          readFileSync('ui/surfaces/workspace/content.css', 'utf8') +
          '\n#settings{display:none}#view{height:auto;overflow:hidden;padding:0;border-radius:18px;--paper:#000;--ink:#eee;--fg:#eee;--muted:#999;--accent:#eee;--line:#222;--hover:#171717;font:14px -apple-system,sans-serif;}#view-content{padding:18px;}',
      });
      await view.evaluate((node) => {
        node.classList.add('feature-view');
        node.dataset.feature = 'model';
      });
      await page.evaluate((state) => window.render(state), state);
      const chooser = view.locator('.model-picker-toggle');
      if ((await chooser.getAttribute('aria-expanded')) === 'true')
        await view.getByRole('button', { name: '关闭所有模型' }).click();
      await view.locator('[data-model-row="favorite-4"] .model-route').waitFor();
      const homeRows = () =>
        view
          .locator('[data-model-row]:visible')
          .evaluateAll((rows) => rows.map((row) => row.dataset.modelRow));
      assert.deepEqual(await homeRows(), state.preferences.pinned);
      // Native width survives reopening, including snapshots with retired external metadata.
      for (const agent of ['codex', 'synthetic-external']) {
        const saved = structuredClone(state);
        saved.snapshot.agent = { current: agent, label: agent, locked: false, options: [] };
        saved.preferences.modelColumnWidth = 140;
        if (agent !== 'codex')
          saved.preferences.agentOrganizations = {
            [agent]: { pinned: [...state.preferences.pinned], modelColumnWidth: 220 },
          };
        await page.evaluate((saved) => {
          window.viewRoot.unmount();
          window.viewRoot = null;
          window.render(saved);
        }, saved);
        await page.waitForFunction(
          () => document.querySelector('#view .model-name')?.getBoundingClientRect().width === 140,
          undefined,
          { timeout: 1500 },
        );
        assert.equal((await view.locator('.model-name').first().boundingBox()).width, 140);
      }
      // Without a saved width, the column follows visible model names. Saving 140 takes precedence.
      for (const length of [4, 45]) {
        const snapshot = structuredClone(state);
        for (const model of snapshot.snapshot.models)
          model.label = model.id.slice(-1) + 'M'.repeat(length);
        snapshot.preferences.pinned = [snapshot.snapshot.models[0].id];
        delete snapshot.preferences.modelColumnWidth;
        await page.evaluate((snapshot) => {
          window.viewRoot.unmount();
          window.viewRoot = null;
          window.render(snapshot);
        }, snapshot);
        const width = (await view.locator('.model-name').first().boundingBox()).width;
        if (length === 4) assert.equal(width, 140);
        else assert.ok(width > 140, 'long names use more space when width is not set');
      }
      await page.evaluate((state) => window.render(state), state);
      await view.locator('[data-model-row="favorite-4"] .model-route').waitFor();
      await page.mouse.move(850, 950);
      assert.equal(await view.locator('.model-visibility, hr, .model-group-label').count(), 0);
      assert.equal(await view.locator('.model-inline-heading > .model-fast').count(), 1);
      const line = await view.locator('.model-column-resize').boundingBox();
      const head = await view.locator('.model-matrix-head').boundingBox();
      assert.ok(line.y >= head.y + head.height, 'divider starts below the Fast button');
      if (process.env.PALBOO_TEST_SCREENSHOTS === '1')
        await view.screenshot({ path: 'target/reports/model-groups/model-compact.png' });
      const beforeBrowse = writes;
      await chooser.click();
      assert.equal(await view.getByRole('region', { name: '所有模型' }).isVisible(), true);
      assert.deepEqual(await homeRows(), []);
      const list = view.locator('.model-other-list');
      assert.ok(
        await list.evaluate((node) => node.scrollHeight > node.clientHeight),
        'dense catalogs scroll within the chooser',
      );
      assert.equal(await view.locator('.model-tile').count(), state.snapshot.models.length);
      assert.equal(await view.locator('.model-tile[aria-pressed="true"]').count(), 5);
      assert.equal(await view.locator('.model-tile svg').count(), 0);
      const colors = await view.locator('.model-tile').evaluateAll((nodes) =>
        nodes.map((n) => ({
          pressed: n.getAttribute('aria-pressed'),
          bg: getComputedStyle(n).backgroundColor,
          fg: getComputedStyle(n).color,
        })),
      );
      assert.notEqual(
        colors.find((n) => n.pressed === 'true').bg,
        colors.find((n) => n.pressed === 'false').bg,
      );
      assert.notEqual(
        colors.find((n) => n.pressed === 'true').fg,
        colors.find((n) => n.pressed === 'false').fg,
      );
      const refresh = await view
        .getByRole('button', { name: '刷新可用模型', exact: true })
        .boundingBox();
      const close = await view
        .getByRole('button', { name: '关闭所有模型', exact: true })
        .boundingBox();
      assert.ok(refresh.x + refresh.width <= close.x + 1 && Math.abs(refresh.y - close.y) < 1);
      await page.mouse.move(850, 950);
      if (process.env.PALBOO_TEST_SCREENSHOTS === '1')
        await view.screenshot({ path: 'target/reports/model-groups/model-expanded.png' });

      await view.getByRole('button', { name: '关闭所有模型' }).click();
      assert.deepEqual(await homeRows(), state.preferences.pinned);
      assert.deepEqual(state.preferences.expandedGroups, ['vendor:OpenAI', 'unknown']);
      assert.equal(writes, beforeBrowse, 'browsing preserves saved expansion and favorites');
      const fixedFrame = await view.boundingBox();
      await view.evaluate((node, height) => (node.style.height = `${height}px`), fixedFrame.height);
      const separator = view.getByRole('button', { name: '调整模型名称宽度' });
      await separator.evaluate((n) => {
        const list = n.closest('.model-favorites');
        list.scrollTop += n.getBoundingClientRect().top - list.getBoundingClientRect().top - 36;
      });
      const fixedFast = await view.locator('.model-fast').boundingBox();
      const start = await separator.boundingBox();
      await page.mouse.move(start.x + start.width / 2, start.y + 12);
      await page.mouse.down();
      await page.mouse.move(start.x - 180, start.y + 12, { steps: 12 });
      assert.equal(await separator.getAttribute('data-column-width'), '100');
      assert.deepEqual(
        await view.locator('.model-fast').boundingBox(),
        { ...fixedFast, x: fixedFast.x - 145 },
        'Fast stays aligned above the divider',
      );
      const scroller = view.locator('.model-favorites');
      assert.ok(
        await scroller.evaluate((n) => n.scrollHeight > n.clientHeight),
        'wrapped names scroll inside the fixed table',
      );
      assert.deepEqual(
        await view.boundingBox(),
        fixedFrame,
        'column drag keeps the outer frame fixed',
      );
      await page.mouse.up();
      await page.waitForFunction(
        () =>
          document.querySelector('.model-column-resize').getAttribute('data-column-width') ===
          '100',
      );
      const lastChoice = view.locator('[data-model="favorite-4"][data-reasoning="high"]');
      await lastChoice.scrollIntoViewIfNeeded();
      const lastBox = await lastChoice.boundingBox(),
        scrollBox = await scroller.boundingBox();
      assert.ok(
        lastBox.y >= scrollBox.y - 1 &&
          lastBox.y + lastBox.height <= scrollBox.y + scrollBox.height + 1,
        `last favorite remains reachable within the viewport: ${JSON.stringify({ lastBox, scrollBox })}`,
      );
      await lastChoice.click();
      assert.equal((await page.evaluate(() => window.applied)).selection.model, 'favorite-4');
      await page.mouse.move(850, 950);
      if (process.env.PALBOO_TEST_SCREENSHOTS === '1')
        await view.screenshot({ path: 'target/reports/model-groups/model-narrow-column.png' });
      await chooser.click();
      assert.equal(
        await chooser.getAttribute('aria-expanded'),
        'true',
        'compact chooser still opens after resizing',
      );
      await view.getByRole('button', { name: '关闭所有模型' }).click();
      state.preferences.presets = Array.from({ length: 24 }, (_, index) => ({
        id: `wrapping-${index}`,
        agent: 'codex',
        name: `收藏快捷组合 ${index + 1}`,
        selection: { ...state.snapshot.current },
      }));
      await page.evaluate((state) => window.render(state), state);
      await view
        .getByRole('button', { name: '收藏快捷组合 24 · High', exact: true })
        .waitFor({ state: 'attached' });
      const wrapped = await view.locator('.model-presets').evaluate((node) => {
        const buttons = [...node.querySelectorAll('button')];
        return {
          rows: new Set(buttons.map((button) => button.getBoundingClientRect().top)).size,
          height: node.clientHeight,
          scroll: node.scrollHeight,
        };
      });
      assert.ok(wrapped.rows > 3, 'presets continue wrapping in the collection');
      const collection = view.locator('.model-collections');
      assert.ok(
        await collection.evaluate((node) => node.scrollHeight > node.clientHeight),
        'many presets scroll independently above the matrix',
      );

      const lastPreset = view.getByRole('button', { name: '收藏快捷组合 24 · High', exact: true });
      await lastPreset.scrollIntoViewIfNeeded();
      const presetBox = await lastPreset.boundingBox(),
        presetViewport = await collection.boundingBox();
      // Scroll offsets round to CSS pixels while flex heights retain fractional pixels.
      assert.ok(
        presetBox.y >= presetViewport.y - 1 &&
          presetBox.y + presetBox.height <= presetViewport.y + presetViewport.height + 1,
        `last wrapped preset remains reachable at the top: ${JSON.stringify({ presetBox, presetViewport })}`,
      );
      assert.deepEqual(errors, []);
    } finally {
      await browser.close();
    }
  },
);

test('preset names stay unique without merging repeated model selections', () => {
  const selection = { model: 'gpt', reasoning: 'high', speed: 'standard' };
  const presets = ['GPT', 'GPT', 'GPT 2', 'gpt'].map((name, id) => ({
    id: String(id),
    name,
    selection,
  }));
  const normalized = uniquePresetNames(presets);
  assert.deepEqual(
    normalized.map((p) => p.name),
    ['GPT', 'GPT 3', 'GPT 2', 'gpt 4'],
  );
  assert.deepEqual(
    normalized.map((p) => [p.id, p.selection]),
    presets.map((p) => [p.id, p.selection]),
  );
  assert.deepEqual(uniquePresetNames(normalized), normalized);
  assert.equal(uniquePresetName(' GPT ', normalized), 'GPT 5');
  assert.equal(
    uniquePresetName(
      'GPT 2',
      normalized.filter((p) => p.id !== '2'),
    ),
    'GPT 2',
  );
  const longName = '模型'.repeat(42);
  const suffixed = uniquePresetName(longName, [{ name: longName }]);
  assert.ok(new TextEncoder().encode(suffixed).length <= 256);
  assert.ok(suffixed.endsWith(' 2'));
});

test('speed tiers are numbered independently without rewriting saved preset suffixes', () => {
  const presets = ['standard', 'fast', 'ultrafast', 'standard', 'fast', 'ultrafast'].map(
    (speed, i) => ({
      id: String(i),
      name: 'GPT',
      selection: { model: 'gpt', reasoning: 'high', speed },
    }),
  );
  const normalized = uniquePresetNames(presets);
  assert.deepEqual(
    normalized.map((p) => p.name),
    ['GPT', 'GPT', 'GPT', 'GPT 2', 'GPT 2', 'GPT 2'],
  );
  assert.deepEqual(uniquePresetNames(normalized), normalized);
  assert.equal(uniquePresetName('GPT', normalized, 'fast'), 'GPT 3');
  assert.equal(uniquePresetName('GPT', normalized, 'ultrafast'), 'GPT 3');
  assert.equal(uniquePresetName('GPT', presets.slice(0, 1), 'fast'), 'GPT');
  assert.deepEqual(
    normalized.map((p) => p.selection),
    presets.map((p) => p.selection),
  );
  assert.equal(uniquePresetNames([{ ...presets[1], name: 'GPT 2' }])[0].name, 'GPT 2');
  // Any ordering of three bookmarks gives each speed its own sequence.
  const tiers = ['standard', 'fast', 'ultrafast'];
  for (const first of tiers) {
    for (const second of tiers) {
      for (const third of tiers) {
        const input = [first, second, third].map((speed, index) => ({
          ...presets[index],
          selection: { ...presets[index].selection, speed },
        }));
        const seen = new Map();
        const expected = input.map(({ selection: { speed } }) => {
          const n = (seen.get(speed) ?? 0) + 1;
          seen.set(speed, n);
          return n === 1 ? 'GPT' : `GPT ${n}`;
        });
        const saved = uniquePresetNames(input);
        assert.deepEqual(
          saved,
          input.map((preset, index) => ({ ...preset, name: expected[index] })),
        );
        assert.deepEqual(uniquePresetNames(saved), saved);
      }
    }
  }
});

test(
  'Ultra Fast double-click confirms one discharge and preserves keyboard and preset behavior',
  { timeout: 15000 },
  async () => {
    const bundle = await build({
      stdin: {
        contents: `import React from 'react'; import {createRoot} from 'react-dom/client'; import {ModelView} from './ui/features/model/view';
      const root = createRoot(document.getElementById('view')); const reading = {};
      const state = {revision: 1, preferences: {enabled: true, pinned: ['sol'], presets: []}, snapshot: {target:{id:'chat'},revision:'v1',status:'ready',models:[{id:'sol',label:'Sol',reasoning:['low','high'],fast:true,ultrafast:true}],current:{model:'sol',reasoning:'high',speed:'standard'}}};
      window.changeTarget = () => { const id = String(++state.revision); state.snapshot.target = {id}; state.snapshot.revision = id; render(); };
      window.calls = [];
      function render() { root.render(<ModelView state={state} reading={reading} busy={false} action={async(data,kind)=>{
        window.calls.push({data,kind});
        if (kind === 'apply') {
          if (window.deferApply) {
            const accepted = await new Promise((resolve) => { window.finishApply = (value) => { delete window.finishApply; resolve(value); }; });
            if (!accepted || data.target.id !== state.snapshot.target.id) return null;
          }
          state.snapshot.current={...data.selection};
        } else Object.assign(state.preferences,data.patch);
        render(); return state;
      }}/>); } render();`,
        resolveDir: process.cwd(),
        loader: 'tsx',
      },
      bundle: true,
      write: false,
    });
    const server = await chromium.launchServer({ headless: true, host: '127.0.0.1' });
    let browser;
    try {
      browser = await chromium.connect(server.wsEndpoint());
      const page = await browser.newPage({
        viewport: { width: 320, height: 235 },
        reducedMotion: 'reduce',
        locale: 'zh-CN',
      });
      page.setDefaultTimeout(3500);
      const errors = [];
      page.on('pageerror', (error) => errors.push(error.message));
      const fixtureUrl = 'http://127.0.0.1:8421/';
      await page.route(fixtureUrl, (route) =>
        route.fulfill({
          contentType: 'text/html',
          body: '<div id="view" style="--paper:#191919;--ink:#eee;--muted:#aaa;--hover:#303030;--line:#444"></div>',
        }),
      );
      await page.goto(fixtureUrl);
      await page.addStyleTag({ content: readFileSync('ui/features/model/styles.css', 'utf8') });
      await page.addScriptTag({ content: bundle.outputFiles[0].text });
      const trigger = page.locator('.model-fast');
      const speeds = () =>
        page.evaluate(() =>
          window.calls
            .filter((call) => call.kind === 'apply')
            .map((call) => call.data.selection.speed),
        );
      await trigger.dblclick();
      await page.waitForFunction(
        () => document.querySelector('.model-fast').dataset.tier === 'ultrafast',
      );
      assert.deepEqual(await speeds(), ['ultrafast']);
      assert.equal(await trigger.locator('[data-icon="bolt-ultrafast"]').count(), 1);
      const discharge = page.locator('.model-discharge');
      assert.equal(await trigger.getAttribute('data-phase'), 'idle');
      assert.equal(
        await discharge.evaluate((node) => node.getAnimations({ subtree: true }).length),
        0,
      );

      const rowBefore = await page.locator('.model-row').boundingBox();
      await trigger.click({ button: 'right' });
      const menu = page.getByRole('menu');
      assert.deepEqual(errors, []);
      const { x, y, width, height } = await menu.boundingBox();
      assert.ok(x >= 0 && y >= 0 && x + width <= 320 && y + height <= 235);
      assert.deepEqual(await page.locator('.model-row').boundingBox(), rowBefore);
      assert.equal(
        await menu
          .getByRole('menuitemradio', { checked: true })
          .locator('[data-icon="check"]')
          .count(),
        1,
      );
      await page.keyboard.press('Escape');
      await menu.waitFor({ state: 'hidden' });
      assert.deepEqual(await speeds(), ['ultrafast']);

      await trigger.click();
      await page.waitForFunction(
        () => document.querySelector('.model-fast').dataset.tier === 'standard',
      );
      await trigger.press('ArrowDown');
      await menu.waitFor();
      await page.keyboard.press('ArrowDown');
      await page.keyboard.press('Enter');
      await menu.waitFor({ state: 'hidden' });
      assert.deepEqual(await speeds(), ['ultrafast', 'standard', 'fast']);
      assert.equal(await trigger.getAttribute('data-tier'), 'fast');
      await trigger.click();
      await page.evaluate(() => window.changeTarget());
      await page.waitForTimeout(360);
      assert.deepEqual(await speeds(), ['ultrafast', 'standard', 'fast']);
      await trigger.click({ button: 'right' });
      await menu.getByRole('menuitemradio').last().click();
      assert.deepEqual(await speeds(), ['ultrafast', 'standard', 'fast', 'ultrafast']);
      await page.locator('.model-preset-add').click();
      assert.equal(
        await page.locator('.model-preset-choice [data-icon="bolt-ultrafast"]').count(),
        1,
      );

      await page.emulateMedia({ reducedMotion: 'no-preference' });
      await trigger.press('Enter');
      await page.waitForFunction(
        () => document.querySelector('.model-fast').dataset.tier === 'standard',
      );
      await page.evaluate(() => {
        window.deferApply = true;
      });
      const matrixRow = page.locator('.model-row');
      const rowBeforeMotion = await matrixRow.boundingBox();
      const firstClick = await trigger.evaluate((node) => {
        const count = window.calls.length;
        node.dispatchEvent(new MouseEvent('click', { bubbles: true, detail: 1 }));
        const first = { phase: node.dataset.phase, requests: window.calls.length - count };
        node.dispatchEvent(new MouseEvent('click', { bubbles: true, detail: 2 }));
        return first;
      });
      assert.deepEqual(firstClick, { phase: 'idle', requests: 0 });
      await page.waitForFunction(
        () => document.querySelector('.model-fast').dataset.phase === 'charged',
      );
      assert.equal(await trigger.getAttribute('data-tier'), 'standard');
      assert.equal(
        await discharge.evaluate((node) => node.getAnimations({ subtree: true }).length),
        0,
      );
      assert.equal(await discharge.evaluate((node) => getComputedStyle(node).opacity), '0');
      assert.deepEqual((await speeds()).slice(-2), ['standard', 'ultrafast']);

      await page.evaluate(() => window.finishApply(true));
      await page.waitForFunction(
        () => document.querySelector('.model-discharge').dataset.discharge === 'ultrafast',
      );
      const playback = await discharge.evaluate((node) => {
        const lead = node.querySelector('[data-pulse="lead"]');
        const chase = node.querySelector('[data-pulse="chase"]');
        const burst = node.querySelector('.model-discharge-burst');
        const animations = [lead, chase, burst].map((part) => part.getAnimations()[0]);
        animations.forEach((animation) => animation.pause());
        const tip = (part) => {
          const insets = getComputedStyle(part).clipPath.slice(6, -1).split(' ');
          return 100 - parseFloat(insets[2] ?? insets[0]);
        };
        const samples = [59, 85, 165, 177, 265, 299].map((ms) => {
          animations.forEach((animation) => {
            animation.currentTime = ms;
          });
          return {
            lead: tip(lead),
            chase: tip(chase),
            burst: +getComputedStyle(burst).opacity,
            secondOpacity: +getComputedStyle(chase).opacity,
          };
        });
        const duration = animations.map((animation) => animation.effect.getTiming().duration);
        animations.forEach((animation) => animation.finish());
        return { duration, samples, branches: burst.querySelectorAll('path[pathLength]').length };
      });
      assert.deepEqual(playback.duration, [300, 300, 300]);
      const [beforeSecond, chasing, collision, flare, merged, end] = playback.samples;
      assert.ok(
        beforeSecond.lead > 15 && beforeSecond.chase === 0 && beforeSecond.secondOpacity === 0,
      );
      assert.ok(chasing.lead > chasing.chase && chasing.chase > 0 && chasing.burst === 0);
      assert.ok(
        Math.abs(collision.lead - 200 / 3) < 0.1 &&
          Math.abs(collision.lead - collision.chase) < 0.1,
      );
      assert.ok(flare.burst > 0.9 && playback.branches === 2);
      assert.ok(
        merged.lead > 90 && merged.secondOpacity === 0 && merged.burst === 0 && end.lead === 100,
      );
      await page.waitForFunction(
        () => document.querySelector('.model-fast').dataset.phase === 'idle',
      );
      assert.equal(await trigger.getAttribute('data-tier'), 'ultrafast');
      assert.equal(await discharge.evaluate((node) => getComputedStyle(node).opacity), '0');
      assert.deepEqual(await matrixRow.boundingBox(), rowBeforeMotion);

      await page.evaluate(() => {
        window.deferApply = false;
      });
      await trigger.press('Enter');
      await page.waitForFunction(
        () => document.querySelector('.model-fast').dataset.tier === 'standard',
      );
      await page.evaluate(() => {
        window.deferApply = true;
      });
      await trigger.dblclick();
      await page.waitForFunction(() => !!window.finishApply);
      await page.evaluate(() => window.finishApply(false));
      await page.waitForFunction(
        () => document.querySelector('.model-fast').dataset.phase === 'idle',
      );
      assert.equal(await trigger.getAttribute('data-tier'), 'standard');
      assert.equal(
        await discharge.evaluate((node) => node.getAnimations({ subtree: true }).length),
        0,
      );

      await trigger.dblclick();
      await page.waitForFunction(
        () => document.querySelector('.model-fast').dataset.phase === 'charged',
      );
      await page.evaluate(() => window.changeTarget());
      await page.waitForFunction(
        () => document.querySelector('.model-fast').dataset.phase === 'idle',
      );
      await page.evaluate(() => window.finishApply(true));
      assert.equal(await trigger.getAttribute('data-tier'), 'standard');
      assert.equal(
        await discharge.evaluate((node) => node.getAnimations({ subtree: true }).length),
        0,
      );
      assert.deepEqual(errors, []);
    } finally {
      await closeOwnedBrowser(browser, server);
    }
  },
);

test(
  'Fast click animates independently of divider drag and preserves model preferences',
  { timeout: 30000 },
  async () => {
    const bundle = await build({
      stdin: {
        contents: `import React from 'react'; import {createRoot} from 'react-dom/client'; import {ModelView} from './ui/features/model/view';
      const root = createRoot(document.getElementById('view')); const reading = {};
      window.calls = []; window.state = {revision: 1, preferences: {enabled: true, pinned: ['gpt-test'], modelColumnWidth: 220, presets: [{id:'kept',agent:'codex',name:'旧预设',selection:{model:'gpt-test',reasoning:'high',speed:'standard'}},{id:'fast-kept',agent:'codex',name:'快速预设',selection:{model:'gpt-test',reasoning:'high',speed:'fast'}}]}, snapshot: {target:{id:'fixture'},revision:'v1',status:'ready',models:[{id:'gpt-test',label:'GPT test',reasoning:['low','high'],fast:true}],current:{model:'gpt-test',reasoning:'high',speed:'standard'}}};
      window.render = () => root.render(<ModelView headerActions={document.getElementById("model-header")} state={window.state} reading={reading} busy={false} action={async(data,action)=>{window.calls.push({data,action}); if(action==='apply' && window.delay) await new Promise(resolve=>setTimeout(resolve,window.delay)); if(window.fail) return null; if(action==='apply')window.state.snapshot.current={...data.selection};else Object.assign(window.state.preferences,data.patch);window.render();return window.state;}}/>); window.render();`,
        resolveDir: process.cwd(),
        loader: 'tsx',
      },
      bundle: true,
      write: false,
    });
    const browser = await chromium.launch({ headless: true });
    try {
      const page = await browser.newPage({ viewport: { width: 760, height: 650 } });
      page.setDefaultTimeout(5000);
      const errors = [];
      page.on('pageerror', (e) => errors.push(e.message));
      await page.setContent(
        '<header style="width:700px;height:34px;display:flex;align-items:center"><nav><button aria-pressed="true">模型快切</button></nav><span id="model-header"></span></header><div id="view" style="width:700px;--paper:#000;--ink:#eee;--muted:#999;--hover:#222"></div>',
      );
      await page.addStyleTag({
        content:
          readFileSync('ui/surfaces/workspace/content.css', 'utf8') +
          readFileSync('ui/features/model/styles.css', 'utf8'),
      });
      await page.addScriptTag({ content: bundle.outputFiles[0].text });
      const fast = page.getByRole('button', { name: 'Fast', exact: true });
      const line = page.getByRole('button', { name: '调整模型名称宽度' });
      const savedFast = page.getByRole('button', { name: '快速预设 · High · Fast', exact: true });
      assert.equal(await savedFast.innerText(), '快速预设');
      assert.equal(await savedFast.locator('svg').count(), 0);
      assert.equal(await savedFast.getAttribute('title'), 'GPT test · High · Fast');
      await fast.waitFor();
      const fillClip = () =>
        fast.locator('.model-fast-fill').evaluate((n) => getComputedStyle(n).clipPath);
      assert.match(await fillClip(), /^inset\(100%/, 'standard mode has no visible filled layer');
      assert.equal(
        await page
          .getByRole('button', { name: '旧预设 · High', exact: true })
          .locator('svg')
          .count(),
        0,
      );
      assert.equal(
        await page.locator('.model-preset-add [data-icon="bookmark"]').count(),
        1,
        'preset creation uses the shared bookmark icon',
      );
      assert.deepEqual(
        await page
          .locator('.model-preset-actions button')
          .evaluateAll((nodes) => nodes.map((n) => n.getAttribute('aria-label'))),
        ['编辑预设', '添加预设', '所有模型'],
      );
      assert.equal(
        await page.locator('.model-icon-button:visible').evaluateAll((nodes) =>
          nodes.every((n) => {
            const b = n.getBoundingClientRect(),
              s = n.querySelector('svg').getBoundingClientRect();
            const presetAction = Boolean(n.closest('.model-preset-actions'));
            return presetAction
              ? b.width === 32 && b.height === 32 && s.width === 18 && s.height === 18
              : b.width === 28 && b.height === 28 && s.width === 18 && s.height === 18;
          }),
        ),
        true,
      );
      const heading = await page.locator('.model-matrix-head').boundingBox();
      const initialFast = await fast.boundingBox();
      assert.ok(Math.abs(initialFast.y + 14 - heading.y - heading.height / 2) < 1);
      const firstRow = await page.locator('.model-row').boundingBox();
      assert.ok(firstRow.y >= heading.y + heading.height - 1);
      const alignment = () =>
        page.evaluate(() => {
          const heads = [
            ...document.querySelectorAll('.model-inline-heading .model-choices > span'),
          ];
          const cells = [...document.querySelectorAll('.model-row .model-choices button')];
          return heads.every((head, i) => {
            const a = head.getBoundingClientRect(),
              b = cells[i].getBoundingClientRect();
            return Math.abs(a.x + a.width / 2 - b.x - b.width / 2) < 1;
          });
        });
      assert.equal(await alignment(), true);
      await page.evaluate(() => {
        window.delay = 1100;
        window.motionFrames = [];
        let started = false;
        function sample() {
          const fast = document.querySelector('.model-fast');
          const phase = fast.dataset.phase;
          started ||= phase !== 'idle';
          if (started)
            window.motionFrames.push({
              phase,
              filled: fast.dataset.filled,
              pressed: fast.getAttribute('aria-pressed'),
              animations: document.querySelector('.model-discharge').getAnimations().length,
              clip: getComputedStyle(fast.querySelector('.model-fast-fill')).clipPath,
            });
          if (!started || phase !== 'idle') requestAnimationFrame(sample);
        }
        requestAnimationFrame(sample);
      });
      await fast.click();
      // Short-lived phases and their animations must be observed in the same render frame.
      await page.waitForFunction(() => window.motionFrames.at(-1)?.phase === 'idle');
      assert.equal(await fast.getAttribute('data-filled'), 'true');
      const motionFrames = await page.evaluate(() => {
        window.delay = 0;
        return window.motionFrames;
      });
      const phases = motionFrames.map((frame) => frame.phase);
      assert.deepEqual(
        phases.filter((phase, i) => phase !== phases[i - 1]),
        ['charging', 'charged', 'striking', 'idle'],
      );
      assert.ok(
        motionFrames
          .filter((frame) => frame.phase === 'charging')
          .every((frame) => frame.animations === 0 && frame.filled === 'false'),
        'readback cannot skip charging or start the discharge early',
      );
      assert.ok(
        motionFrames.some(
          (frame) =>
            frame.phase === 'charged' && frame.pressed === 'false' && frame.clip === 'inset(0px)',
        ),
        'charge holds while the backend is pending',
      );
      assert.ok(
        motionFrames.some((frame) => frame.phase === 'striking' && frame.animations === 1),
        'a strike frame must contain one divider animation',
      );
      const completedCharge = phases.indexOf('charged');
      assert.ok(
        motionFrames.slice(completedCharge).every((frame) => parseFloat(frame.clip.slice(6)) === 0),
        'charged -> strike -> confirmed state never shows an empty frame',
      );
      assert.equal(
        await fast.locator('.model-fast-fill').evaluate((n) => getComputedStyle(n).clipPath),
        'inset(0px)',
      );
      assert.equal(await fast.getAttribute('aria-pressed'), 'true');
      assert.equal(
        await page.locator('.model-discharge').evaluate((n) => getComputedStyle(n).opacity),
        '0',
      );
      const before = await fast.boundingBox(),
        box = await line.boundingBox();
      await page.mouse.move(box.x + 8, box.y + 10);
      await page.mouse.down();
      await page.mouse.move(box.x + 48, box.y + 10, { steps: 4 });
      await page.mouse.up();
      assert.equal(await line.getAttribute('data-column-width'), '260');
      assert.equal(await fast.getAttribute('aria-pressed'), 'true');
      assert.equal(
        await page.evaluate(() => window.calls.filter((c) => c.action === 'apply').length),
        1,
      );
      const after = await fast.boundingBox();
      assert.equal(after.x - before.x, 40);
      assert.equal(await alignment(), true);
      await line.press('ArrowLeft');
      assert.equal(await line.getAttribute('data-column-width'), '244');
      await fast.press('ArrowRight');
      assert.equal(await line.getAttribute('data-column-width'), '244');
      const cancel = await line.boundingBox();
      await page.mouse.move(cancel.x + 8, cancel.y + 10);
      await page.mouse.down();
      await page.mouse.move(cancel.x + 48, cancel.y + 10);
      await page.keyboard.press('Escape');
      await page.mouse.up();
      assert.equal(await line.getAttribute('data-column-width'), '244');
      // A wide panel can save a name wider than 280px. A narrower host only
      // clamps its presentation, so growing it back restores that preference.
      for (const width of [260, 276, 292]) {
        await line.press('ArrowRight');
        assert.equal(await line.getAttribute('data-column-width'), String(width));
      }
      const saved = await page.evaluate(() => ({
        preferences: structuredClone(window.state.preferences),
        calls: window.calls.length,
      }));
      assert.equal(saved.preferences.modelColumnWidth, 292);
      await page.locator('#view').evaluate((node) => (node.style.width = '260px'));
      await page.waitForFunction(() => {
        const line = document.querySelector('.model-column-resize');
        return (
          Number(line.dataset.columnWidth) < 260 &&
          line.dataset.columnWidth === line.dataset.columnMax
        );
      });
      const narrow = await page.locator('#view').boundingBox();
      await line.press('ArrowRight');
      assert.deepEqual(await page.locator('#view').boundingBox(), narrow);
      await page.locator('#view').evaluate((node) => (node.style.width = '700px'));
      await page.waitForFunction(
        () => document.querySelector('.model-column-resize').dataset.columnWidth === '292',
      );
      assert.deepEqual(
        await page.evaluate(() => ({
          preferences: window.state.preferences,
          calls: window.calls.length,
        })),
        saved,
      );
      await page.emulateMedia({ reducedMotion: 'reduce' });
      assert.equal(
        await fast.evaluate((n) => {
          n.click();
          return document.querySelector('.model-discharge').getAnimations().length;
        }),
        0,
      );
      assert.equal(await fast.getAttribute('data-filled'), 'false');
      assert.match(await fillClip(), /^inset\(100%/, 'turning Fast off removes the actual fill');
      await fast.click();
      assert.equal(await fast.getAttribute('data-filled'), 'true');
      assert.equal(await fast.getAttribute('data-phase'), 'idle');
      await fast.click();
      await page.emulateMedia({ reducedMotion: 'no-preference' });
      await page.evaluate(() => {
        window.fail = true;
      });
      await fast.click();
      await page.waitForFunction(
        () => document.querySelector('.model-discharge').getAnimations().length === 0,
      );
      assert.equal(
        await fast.getAttribute('aria-pressed'),
        'false',
        'failed apply preserves actual state',
      );
      assert.match(await fillClip(), /^inset\(100%/, 'failure leaves the actual icon hollow');
      assert.equal(await fast.isVisible(), true);
      await page.getByRole('button', { name: '所有模型', exact: true }).click();
      assert.equal(
        await fast.isVisible(),
        false,
        'the matrix is hidden while the directory is open',
      );
      assert.equal(
        await page.getByRole('button', { name: '模型快切', exact: true }).isVisible(),
        true,
      );
      assert.equal(
        await page.locator('header').getByRole('button', { name: '关闭所有模型' }).isVisible(),
        true,
      );
      assert.equal(await page.locator('.model-group h3').first().isVisible(), true);
      await page.evaluate(() => {
        window.state.snapshot.models.push(
          ...Array.from({ length: 30 }, (_, i) => ({
            id: `claude-scroll-${i}`,
            label: `Claude scrolling model ${i}`,
            reasoning: ['high'],
            fast: false,
          })),
          ...Array.from({ length: 30 }, (_, i) => ({
            id: `gpt-scroll-${i}`,
            label: `GPT scrolling model ${i}`,
            reasoning: ['high'],
            fast: false,
          })),
        );
        window.render();
      });
      await page.locator('[data-model-tile="gpt-scroll-29"]').waitFor({ state: 'attached' });
      assert.ok(
        await page.locator('.model-other-list').evaluate((n) => n.scrollHeight > n.clientHeight),
      );
      await page.evaluate(() => {
        window.state.snapshot.models.splice(1);
        const board = document.createElement('button');
        board.textContent = '看板';
        board.onclick = () => {
          window.boardClicked = true;
        };
        document.querySelector('header nav').append(board);
        window.render();
      });
      await page.getByRole('button', { name: '关闭所有模型' }).click();
      await page.getByRole('button', { name: '所有模型', exact: true }).click();
      await page.getByRole('button', { name: '看板', exact: true }).click();
      assert.equal(
        await page.evaluate(() => window.boardClicked),
        true,
        'catalog header does not cover other tabs',
      );
      await page.getByRole('button', { name: '所有模型', exact: true }).click();
      await page.getByRole('button', { name: '关闭所有模型' }).click();
      assert.equal(await fast.isVisible(), true);
      assert.equal(
        await page.getByRole('button', { name: '模型快切', exact: true }).isVisible(),
        true,
      );
      assert.equal(
        await page
          .getByRole('button', { name: '所有模型', exact: true })
          .evaluate((n) => n === document.activeElement),
        true,
      );
      assert.equal(
        await page.getByRole('button', { name: '旧预设 · High', exact: true }).count(),
        1,
      );
      assert.equal(await page.evaluate(() => window.state.preferences.presets[0].id), 'kept');
      await page.evaluate(() => {
        window.state.snapshot.models[0].fast = false;
        window.state.snapshot.current.speed = 'fast';
        window.render();
      });
      await page.waitForFunction(() => document.querySelector('.model-fast')?.disabled);
      assert.equal(await fast.getAttribute('aria-pressed'), 'false');
      assert.match(
        await fillClip(),
        /^inset\(100%/,
        'unsupported Fast remains hollow even with stale speed data',
      );
      assert.deepEqual(errors, []);
    } finally {
      await browser.close();
    }
  },
);

test(
  'long model catalogs keep search and selected actions visible at large type and narrow widths',
  { timeout: 30000 },
  async () => {
    const state = {
      revision: 1,
      preferences: { enabled: true, pinned: [], presets: [] },
      snapshot: {
        models: Array.from({ length: 64 }, (_, i) => model(`gpt-fixture-${i}`, `GPT fixture ${i}`)),
      },
    };
    const bundle = await build({
      stdin: {
        contents: `import React from 'react'; import {createRoot} from 'react-dom/client'; import {ModelOrganization} from './ui/settings/model-organization';window.writes=0;createRoot(document.getElementById('root')).render(<div className="settings-app"><ModelOrganization state={${JSON.stringify(state)}} busy={false} save={async()=>{window.writes++;return true}} refresh={async()=>true}/></div>);`,
        resolveDir: process.cwd(),
        loader: 'tsx',
      },
      bundle: true,
      write: false,
    });
    const browser = await chromium.launch({ headless: true });
    try {
      const page = await browser.newPage({
        viewport: { width: 360, height: 800 },
        reducedMotion: 'reduce',
      });
      page.setDefaultTimeout(6000);
      await page.setContent('<div id="root"></div>');
      const html = readFileSync('target/web/index.html', 'utf8');
      for (const [, href] of html.matchAll(/<link rel="stylesheet"[^>]*href="([^"]+)"/g))
        await page.addStyleTag({ content: readFileSync(`target/web${href}`, 'utf8') });
      await page.addScriptTag({ content: bundle.outputFiles[0].text });
      await page.getByRole('region', { name: '整理模型列表', exact: true }).waitFor();
      const drawer = page.getByRole('region', { name: '整理模型列表', exact: true });
      await drawer.getByRole('button', { name: '全选当前列表' }).click();
      for (const width of [360, 740, 1360])
        for (const base of [16, 32]) {
          await page.setViewportSize({ width, height: 800 });
          await page.evaluate((base) => {
            document.documentElement.style.fontSize = base + 'px';
            document.documentElement.style.setProperty('--buddy-type-size', base + 'px');
          }, base);
          await drawer
            .locator('.settings-detail-content')
            .evaluate((e) => (e.scrollTop = e.scrollHeight));
          const bounds = await drawer.evaluate((e) => {
            const rect = (s) => {
              const r = e.querySelector(s).getBoundingClientRect();
              return {
                top: r.top,
                bottom: r.bottom,
                left: r.left,
                right: r.right,
                height: r.height,
              };
            };
            return {
              search: rect('.settings-detail-toolbar'),
              list: rect('.settings-detail-content'),
              actions: rect('.settings-detail-footer'),
              overflow: document.documentElement.scrollWidth > innerWidth,
              height: innerHeight,
            };
          });
          assert.ok(
            bounds.search.top >= 0 && bounds.search.bottom <= bounds.list.top + 1,
            JSON.stringify(bounds),
          );
          assert.ok(bounds.list.height >= 100, JSON.stringify(bounds));
          assert.ok(
            bounds.actions.top >= bounds.list.bottom - 1 && bounds.actions.bottom <= bounds.height,
            JSON.stringify(bounds),
          );
          assert.equal(
            bounds.overflow,
            false,
            JSON.stringify({
              width,
              base,
              bounds,
              overflow: await page.evaluate(() =>
                [...document.querySelectorAll('body *')]
                  .filter(
                    (e) =>
                      e.checkVisibility() && e.getBoundingClientRect().right > innerWidth + 0.5,
                  )
                  .map((e) => ({
                    tag: e.tagName,
                    c: typeof e.className === 'string' ? e.className : 'svg',
                    right: e.getBoundingClientRect().right,
                    text: e.textContent.slice(0, 25),
                  }))
                  .slice(0, 10),
              ),
            }),
          );
          await drawer.getByRole('searchbox', { name: '搜索模型' }).fill('fixture 63');
          assert.equal(await drawer.getByRole('checkbox').count(), 1);
          await drawer.getByRole('searchbox', { name: '搜索模型' }).fill('');
        }
      await drawer.getByRole('combobox', { name: '批量操作', exact: true }).selectOption('maker');
      await drawer.getByRole('combobox', { name: '批量指定厂家', exact: true }).fill('未保存厂家');
      await drawer.getByRole('combobox', { name: '批量操作', exact: true }).selectOption('group');
      await drawer.getByRole('combobox', { name: '批量操作', exact: true }).selectOption('maker');
      assert.equal(
        await drawer.getByRole('combobox', { name: '批量指定厂家', exact: true }).inputValue(),
        '未保存厂家',
      );
      await drawer.getByRole('button', { name: '取消选择' }).click();
      assert.equal(await drawer.locator('.settings-detail-footer').isVisible(), false);
      assert.equal(
        await page.evaluate(() => window.writes),
        0,
        'selection, search and action-mode changes never save preferences',
      );
      await page.keyboard.press('Escape');
      assert.equal(await drawer.isVisible(), true);
    } finally {
      await browser.close();
    }
  },
);

test(
  'model settings finish slow initial reads and preserve saved enablement across reloads',
  { timeout: 60000 },
  async () => {
    const bundle = await build({
      stdin: {
        contents: `import React from 'react';import {createRoot} from 'react-dom/client';
        import {ModelControlSettings} from './ui/settings/model-control-settings';
        createRoot(document.getElementById('root')).render(<ModelControlSettings live active detailed={false}/>);`,
        resolveDir: process.cwd(),
        loader: 'tsx',
      },
      bundle: true,
      write: false,
      jsx: 'automatic',
      define: { 'process.env.NODE_ENV': '"production"' },
    });
    const browser = await chromium.launch({ headless: true });
    let release;
    const gate = new Promise((resolve) => {
      release = resolve;
    });
    try {
      const page = await browser.newPage();
      page.setDefaultTimeout(4000);
      await page.clock.install();
      await page.addInitScript(() => {
        window.fixtureHidden = true;
        Object.defineProperty(document, 'hidden', { get: () => window.fixtureHidden });
      });
      let enabled = true,
        reads = 0;
      const writes = [],
        errors = [];
      page.on('pageerror', (e) => errors.push(e.message));
      await page.route('http://model-loading.test/**', async (route) => {
        const path = new URL(route.request().url()).pathname;
        if (path === '/')
          return route.fulfill({ contentType: 'text/html', body: '<div id="root"></div>' });
        if (path === '/api/model-control/state') {
          reads++;
          if (reads === 1) await gate;
          return route.fulfill({
            json: {
              revision: 1,
              preferences: { enabled, pinned: [], presets: [] },
              snapshot: null,
            },
          });
        }
        assert.ok(['/api/model-control/open', '/api/model-control/close'].includes(path), path);
        assert.equal(route.request().method(), 'POST');
        writes.push(path);
        enabled = path.endsWith('/open');
        return route.fulfill({ json: { ok: true } });
      });
      const mount = async () => {
        await page.goto('http://model-loading.test/');
        await page.addScriptTag({ content: bundle.outputFiles[0].text });
      };
      const firstRead = page.waitForRequest('**/api/model-control/state');
      await mount();
      await firstRead;
      const control = page.getByRole('switch', { name: '启用模型切换', exact: true });
      await control.waitFor();
      assert.equal(await control.isEnabled(), false);
      // A background tab must still load once. Focus and two poll intervals may
      // arrive while that first response is pending; they must not supersede it.
      await page.evaluate(() => {
        window.fixtureHidden = false;
        document.dispatchEvent(new Event('visibilitychange'));
        window.dispatchEvent(new Event('focus'));
      });
      await page.clock.fastForward(2000);
      await page.clock.fastForward(2000);
      assert.equal(reads, 1, 'slow requests are not overlapped or invalidated by polling');
      release();
      await page.waitForFunction(
        () =>
          document.querySelector('[aria-label="启用模型切换"]')?.getAttribute('aria-checked') ===
          'true',
      );
      assert.equal(await control.isEnabled(), true);
      await control.click();
      await page.waitForFunction(
        () =>
          document.querySelector('[aria-label="启用模型切换"]')?.getAttribute('aria-checked') ===
            'false' && !document.querySelector('[aria-label="启用模型切换"]').disabled,
      );
      assert.equal(enabled, false);
      await mount();
      await page.waitForFunction(() => {
        const control = document.querySelector('[aria-label="启用模型切换"]');
        return control && !control.disabled;
      });
      assert.equal(
        await control.getAttribute('aria-checked'),
        'false',
        'background initial read restores the saved off state',
      );
      await control.click();
      await page.waitForFunction(
        () =>
          document.querySelector('[aria-label="启用模型切换"]').getAttribute('aria-checked') ===
          'true',
      );
      assert.equal(enabled, true);
      // Focusing a visible settings page picks up external changes without saving them back.
      await page.evaluate(() => {
        window.fixtureHidden = false;
      });
      for (const value of [false, true]) {
        enabled = value;
        const refreshed = page.waitForResponse('**/api/model-control/state');
        await page.evaluate(() => window.dispatchEvent(new Event('focus')));
        await refreshed;
        await page.waitForFunction(
          (checked) =>
            document.querySelector('[aria-label="启用模型切换"]').getAttribute('aria-checked') ===
            String(checked),
          value,
        );
      }
      assert.deepEqual(writes, ['/api/model-control/close', '/api/model-control/open']);
      assert.deepEqual(errors, []);
    } finally {
      release();
      await browser.close();
    }
  },
);
