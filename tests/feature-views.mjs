/* [INPUT]: Built shared feature page and synthetic owner/model/task transport.
 * [OUTPUT]: Edge tab/collapse draft retention, shared model controls and real keyboard focus with pinned Chromium.
 * [POS]: Browser behavior acceptance; no real chat or reminder changes. [PROTOCOL]: Keep tests/AGENTS.md in sync. */
import assert from 'node:assert/strict';
import { readFileSync, mkdirSync, writeFileSync } from 'node:fs';
import { resolve, join } from 'node:path';
import { chromium } from 'playwright';
import { desktopResizeCases } from './desktop-resize.mjs';
const root = resolve(import.meta.dirname, '..');
const output = join(root, 'target/reports/feature-views');
mkdirSync(output, { recursive: true });
// The full gate may supply the verified web bundle. A standalone run builds the
// same production feature entry without compiling an unused native executable.
const web = process.env.PALBOO_TEST_WEB_DIR || join(output, 'web');
if (!process.env.PALBOO_TEST_WEB_DIR) {
  const { build } = await import('vite');
  await build({
    configFile: join(root, 'ui/settings/vite.config.ts'),
    logLevel: 'error',
    build: { outDir: web, rollupOptions: { input: join(root, 'ui/settings/feature.html') } },
  });
}
const browser = await chromium.launch({
  executablePath: process.env.PALBOO_CHROME_BIN || undefined,
  headless: true,
});
const report = { passed: false, checks: [] };
const record = (name) => {
  report.checks.push(name);
  console.log(`PASS ${name}`);
};
try {
  const page = await browser.newPage({ locale: 'zh-CN', viewport: { width: 500, height: 700 } }),
    errors = [];
  page.on('pageerror', (e) => errors.push(e.message));
  const entries = ['board', 'model'].map((id) => ({
    id,
    owner: id + '-owner',
    placement: 'edge',
    open: true,
    view: {},
    size: [840, 620],
    reveal: 1,
    pending: null,
  }));
  const model = {
    revision: 1,
    preferences: { enabled: true, pinned: [], presets: [] },
    snapshot: {
      target: { id: 'synthetic' },
      revision: 'v1',
      status: 'ready',
      message: '',
      current: { model: 'a', reasoning: 'high', speed: 'fast' },
      models: [
        { id: 'a', label: 'Model A', reasoning: ['low', 'high'], fast: true },
        { id: 'b', label: 'Model B', reasoning: ['high'], fast: false },
      ],
    },
  };
  const task = {
    id: 't',
    fields: {
      title: '隔离任务',
      notes: '',
      due: null,
      priority: 0,
      column: 'todo',
      completed: false,
    },
    archived: false,
    remote: null,
    conflict: null,
  };
  const tasks = {
    store: {
      revision: 1,
      boardEnabled: true,
      syncEnabled: false,
      bindings: { calendarId: '' },
      tasks: [task],
      inflight: null,
    },
    status: '本地看板',
  };
  const projection = {
    settings: {
      enabled: true,
      answerOutlineEnabled: true,
      generationMode: 'manual',
      quickPrompts: [],
    },
    outlineItems: [{ id: 'outline-fixture', text: '用于验证顶部按钮的大纲', displayLevel: 0 }],
    outlineStatus: 'ok',
    prompts: [{ label: '用于验证顶部按钮的建议', prompt: 'SYNTHETIC' }],
    scanBusy: false,
    bridgeStatus: 'ready',
  };
  let fontSizes = { board: 17.4, model: 16.3 };
  const actions = [];
  const settingsRequests = [];
  const layouts = {};
  let edgeTabs = { order: [], selected: '' },
    edgeTabsRevision = 1;
  let pinned = false;
  let surfaceTheme = 'matte';
  let rejectHandoff = true;
  let rejectPresetSave = false;
  let rejectPinnedSave = false;
  let handoffs = 0;
  let stateReads = 0;
  let nextOwner = 0;
  const windowReplies = [];
  const holds = new Map();
  let pendingPlacement = null;
  await page.addInitScript(() => {
    window.prompt = () => {
      throw Error('Native prompt is unavailable');
    };
    window.nativeMessages = [];
    let edgeSize = { width: 480, height: 650 },
      expanded = true;
    window.ipc = {
      postMessage(raw) {
        const m = JSON.parse(raw);
        window.nativeMessages.push(m);
        if (m.kind === 'return' && !window.holdReturnFrame)
          queueMicrotask(() => window.__companionPopout.returned(true));
        if (m.kind === 'cancel-return')
          queueMicrotask(() => {
            window.__companionPopout.returned(false);
            window.__companionPopout.motionFinished();
          });
        if (m.kind === 'show')
          queueMicrotask(() => {
            window.__companionPopout.presented();
            window.__companionPopout.motionFinished();
          });
        if (['ready', 'expand', 'collapse', 'focus', 'content-size'].includes(m.action)) {
          if (m.action === 'content-size')
            edgeSize = { width: Math.min(480, m.width), height: Math.min(650, m.height) };
          else expanded = m.action !== 'collapse';
          window.dispatchEvent(
            new CustomEvent('edge-native', {
              detail: {
                expanded,
                unfold: expanded ? 1 : 0,
                layoutWidth: edgeSize.width,
                layoutHeight: edgeSize.height,
                layoutX: 0,
                layoutY: 0,
                compactWidth: 10,
                compactHeight: 80,
                sceneRevision: 1,
                theme: 'matte',
                liquidVariant: 'regular',
                appearance: { hostTheme: { theme: 'light' } },
              },
            }),
          );
        }
      },
    };
  });
  await page.route('http://127.0.0.1:47991/**', async (route) => {
    const url = new URL(route.request().url());
    if (url.pathname === '/api/features') {
      const p = route.request().postDataJSON();
      let value;
      if (p.op === 'state') stateReads++;
      if (p.op === 'edge-tabs') {
        assert.deepEqual(p.expected, edgeTabs);
        edgeTabs = p.tabs;
        edgeTabsRevision++;
        value = { edgeTabs, edgeTabsRevision };
      } else if (p.op === 'main-window') {
        const reply = windowReplies.shift();
        if (reply === 'error')
          return route.fulfill({ status: 503, json: { error: 'synthetic transport failure' } });
        value = { valid: reply !== 'retired', alwaysOnTop: pinned };
      } else if (p.op === 'settings') {
        settingsRequests.push(p);
        value = { ok: true };
      } else if (p.op === 'main-pin') value = { alwaysOnTop: (pinned = p.value) };
      else if (p.op === 'layout') {
        layouts[p.placement] = p.layout;
        value = { layouts };
      } else if (p.op === 'main-anchor') value = { anchor: null };
      else if (p.op === 'read')
        value = {
          ...(p.id === 'board' ? tasks : p.id === 'model' ? model : { snapshot: projection }),
          appearance: {
            fontSizes,
            theme: 'light',
            colors: { text: 'rgb(30, 35, 40)', 'surface-opaque': 'rgb(245, 239, 230)' },
            surface: { theme: surfaceTheme, liquidVariant: 'regular' },
          },
        };
      else if (p.op === 'action') {
        if (p.id === 'board') {
          assert.equal(p.data.op, 'update');
          Object.assign(task.fields, p.data.fields);
          tasks.store.revision++;
          return route.fulfill({ json: tasks });
        }
        if (['outline', 'next'].includes(p.id)) {
          actions.push(p);
          return route.fulfill({ json: { ok: true } });
        }
        assert.equal(p.id, 'model');
        actions.push(p);
        if (p.action === 'apply') {
          model.snapshot.current = {
            ...p.data.selection,
            speed: p.data.preserveSpeed ? model.snapshot.current.speed : p.data.selection.speed,
          };
          model.snapshot.revision = 'v2';
        }
        if (p.action === 'preferences') {
          if (
            (rejectPinnedSave && p.data.patch.pinned) ||
            (rejectPresetSave && p.data.patch.presets)
          )
            return route.fulfill({
              status: 409,
              json: { ok: false, message: 'model_control_conflict' },
            });
          Object.assign(model.preferences, p.data.patch);
          model.revision++;
        }
        value = structuredClone(model);
      } else {
        const e = entries.find((e) => e.id === p.id);
        if (p.op === 'save') {
          if (!e)
            return route.fulfill({ status: 409, json: { ok: false, message: '旧功能已卸载' } });
          e.view = p.view;
        }
        if (p.op === 'main-placement') {
          pendingPlacement = p.placement;
          for (const item of entries)
            if (item.placement === 'desktop')
              item.pending = {
                owner: item.id + '-next-' + ++nextOwner,
                placement: p.placement,
                ready: false,
              };
        }
        if (p.op === 'move')
          e.pending = { owner: 'next-owner', placement: p.placement, ready: false };
        if (p.op === 'cancel-move') {
          for (const item of entries) item.pending = null;
          pendingPlacement = null;
        }
        if (p.op === 'handoff') {
          handoffs++;
          if (rejectHandoff)
            return route.fulfill({
              status: 409,
              json: { ok: false, code: 'handoff_failed', message: '模拟交接失败' },
            });
          e.pending.ready = true;
        }
        value = {
          layouts,
          edgeTabs,
          edgeTabsRevision,
          features: entries,
          mainPlacement: 'desktop',
          returnPlacement: 'sidebar',
          pendingPlacement,
          activeFeature: 'model',
          mainWindow: { lease: 'main-owner', size: [840, 620] },
          appearance: {
            fontSizes,
            theme: 'light',
            colors: { text: 'rgb(30, 35, 40)', 'surface-opaque': 'rgb(245, 239, 230)' },
            themes: { desktop: { theme: surfaceTheme, liquidVariant: 'regular' } },
          },
        };
      }
      const hold = holds.get(p.op);
      if (hold) {
        holds.delete(p.op);
        value = structuredClone(value);
        await hold.promise;
      }
      return route.fulfill({ json: value });
    }
    const path = join(web, url.pathname);
    await route.fulfill({
      body: readFileSync(path),
      contentType: path.endsWith('.html')
        ? 'text/html'
        : path.endsWith('.css')
          ? 'text/css'
          : 'text/javascript',
    });
  });
  await page.goto('http://127.0.0.1:47991/feature.html#token=fixture&surface=edge');
  const board = page.locator('[data-feature="board"]');
  await board.locator('.task-list-title').first().waitFor();
  assert.equal(
    await board
      .locator('.task-list-title')
      .first()
      .evaluate((n) => getComputedStyle(n).fontSize),
    '17.4px',
  );
  surfaceTheme = 'native-glass';
  await board.evaluate(async (node) => {
    const deadline = performance.now() + 5000;
    while (!getComputedStyle(node).getPropertyValue('--surface').includes('color-mix')) {
      if (performance.now() > deadline)
        throw Error('Liquid content did not receive translucent color');
      await new Promise((resolve) => setTimeout(resolve, 50));
    }
  });
  assert.equal(
    await board.locator('.board-app').evaluate((node) => getComputedStyle(node).backgroundColor),
    'rgba(0, 0, 0, 0)',
  );
  await page.screenshot({ path: join(output, 'board-liquid.png') });
  await board.getByText('隔离任务', { exact: true }).click({ button: 'right' });
  await page.getByRole('menuitem', { name: /详情/ }).click();
  await board
    .getByRole('dialog', { name: '任务详情' })
    .getByLabel('分组', { exact: true })
    .selectOption('doing');
  await board
    .getByRole('dialog', { name: '任务详情' })
    .getByRole('button', { name: '保存', exact: true })
    .click();
  await board
    .locator('[data-board-list="todo"]')
    .getByText('隔离任务', { exact: true })
    .waitFor({ state: 'detached' });
  await board.locator('[data-board-list="doing"]').getByText('隔离任务', { exact: true }).waitFor();
  assert.equal(task.fields.column, 'doing');
  await board.getByText('隔离任务', { exact: true }).click({ button: 'right' });
  await page.getByRole('menuitem', { name: /详情/ }).click();
  await board
    .getByRole('dialog', { name: '任务详情' })
    .getByLabel('分组', { exact: true })
    .selectOption('todo');
  await board
    .getByRole('dialog', { name: '任务详情' })
    .getByRole('button', { name: '保存', exact: true })
    .click();
  await board
    .locator('[data-board-list="doing"]')
    .getByText('隔离任务', { exact: true })
    .waitFor({ state: 'detached' });
  await board.locator('[data-board-list="todo"]').getByText('隔离任务', { exact: true }).waitFor();
  assert.equal(task.fields.column, 'todo');
  record('TaskDetails category selector moves tasks across outline groups inside Shadow DOM');
  surfaceTheme = 'matte';
  if (!(await board.getByRole('textbox', { name: '添加待办', exact: true }).isVisible()))
    await page.locator('.board-list-add').first().click();
  await board.getByRole('textbox', { name: '添加待办', exact: true }).fill('还未保存');
  await page.evaluate(() => window.ipc.postMessage(JSON.stringify({ action: 'collapse' })));
  await page.evaluate(() => window.ipc.postMessage(JSON.stringify({ action: 'expand' })));
  assert.equal(
    await board.getByRole('textbox', { name: '添加待办', exact: true }).inputValue(),
    '还未保存',
  );

  await page
    .getByRole('navigation', { name: '功能' })
    .getByRole('button', { name: '模型切换' })
    .click();
  assert.equal(await page.getByLabel('收起面板').count(), 0);
  assert.equal(await page.getByLabel('展开功能面板').textContent(), '');
  assert.equal(await page.getByRole('button', { name: '设置', exact: true }).count(), 0);
  assert.deepEqual(settingsRequests, []);
  await page.keyboard.press('Escape');
  await page.getByLabel('展开功能面板').click();
  await page
    .getByRole('navigation', { name: '功能' })
    .getByRole('button', { name: '任务清单', exact: true })
    .click();

  assert.equal(
    await board.getByRole('textbox', { name: '添加待办', exact: true }).inputValue(),
    '还未保存',
  );

  assert.equal(task.fields.title, '隔离任务');
  record('edge omits settings; blank handle and Escape preserve tab drafts');
  await page
    .getByRole('navigation', { name: '功能' })
    .getByRole('button', { name: '模型切换' })
    .click();
  const view = page.locator('[data-feature="model"]');
  const modelHeader = page.locator('#edge-panel > header, .csw-feature-pane-head').filter({
    has: page.locator('.model-preset-actions'),
  });
  const picker = () => modelHeader.locator('[data-model-picker]');
  const tile = (id) => view.locator(`[data-model-tile="${id}"]`);
  const showOthers = async () => {
    if ((await picker().getAttribute('aria-expanded')) === 'false') await picker().click();
    await view.getByRole('region', { name: '所有模型' }).waitFor();
  };
  const closeOthers = async () => {
    if ((await picker().getAttribute('aria-expanded')) === 'true')
      await page.getByRole('button', { name: '关闭所有模型' }).click();
  };
  const expandedBefore = structuredClone(model.preferences.expandedGroups);
  await picker().waitFor();
  assert.equal(await picker().innerText(), '');
  assert.equal(await picker().locator('[data-icon="catalog"]').count(), 1);
  assert.equal(await view.locator('[data-model-group], .model-visibility').count(), 0);
  assert.equal(await view.locator('.model-row:visible').count(), 1);
  assert.equal(await view.locator('[data-refresh="model"]').count(), 0);
  assert.equal(await view.locator('hr, .model-section-divider, .model-group-label').count(), 0);
  assert.equal(await view.locator('.model-column-resize.model-fast').count(), 0);
  assert.equal(await modelHeader.locator('.model-preset-actions [data-model-picker]').count(), 1);
  assert.equal(await view.locator('.model-quick-actions').count(), 0);
  assert.equal(await view.locator('.model-add-preset').count(), 0);
  assert.equal(await modelHeader.locator('.model-preset-actions [data-icon="pencil"]').count(), 1);
  await showOthers();
  assert.equal(await view.locator('.model-tile').count(), 2);
  assert.equal(await view.locator('.model-tile svg').count(), 0);
  rejectPinnedSave = true;
  await tile('a').click();
  const saveConflict = view.getByText('未能确认模型设置已保存。', { exact: true });
  await saveConflict.waitFor();
  await view.getByRole('button', { name: '读取已保存设置', exact: true }).waitFor();
  assert.deepEqual(model.preferences.pinned, []);
  assert.equal(await tile('a').getAttribute('aria-pressed'), 'false');
  assert.equal(await picker().getAttribute('aria-expanded'), 'true');
  rejectPinnedSave = false;
  await tile('a').click();
  await view.locator('[data-model-tile="a"][aria-pressed="true"]').waitFor();
  assert.equal(await view.locator('.model-tile').count(), 2, 'all includes pinned models');
  await closeOthers();
  assert.equal(await view.locator('.model-row').count(), 1);
  assert.equal(
    await view
      .locator('.model-name strong')
      .first()
      .evaluate((n) => getComputedStyle(n).fontSize),
    `${fontSizes.model * 0.82}px`,
  );
  const resizeBox = await page.getByRole('button', { name: 'Fast', exact: true }).boundingBox();
  const headerBox = await page.locator('.model-matrix-head:visible').boundingBox();
  assert.ok(
    resizeBox.y + resizeBox.height <= headerBox.y + headerBox.height + 1,
    'grip stays in header',
  );
  record(
    'all-model picker contains pinned and unpinned tiles; failed saves retain state and the point matrix has no pin controls',
  );
  await view.locator('[data-model="a"][data-reasoning="low"]').click();
  await view.locator('[data-reasoning="low"][aria-pressed="true"]').waitFor();
  assert.equal(model.snapshot.current.speed, 'fast');
  assert.equal(actions.find((action) => action.action === 'apply').data.expectedRevision, 'v1');
  assert.equal(await view.evaluate((n) => getComputedStyle(n).color), 'rgb(30, 35, 40)');
  await showOthers();
  await tile('b').click();
  await view.locator('[data-model-tile="b"][aria-pressed="true"]').waitFor();
  await closeOthers();
  await view
    .locator('[data-model-row="b"] strong')
    .dragTo(view.locator('[data-model-row="a"]'), { targetPosition: { x: 40, y: 2 } });
  await page.waitForFunction(() =>
    [...document.querySelectorAll('.edge-view')].some(
      (n) => n.shadowRoot?.querySelector('.model-row')?.dataset.modelRow === 'b',
    ),
  );
  assert.deepEqual(model.preferences.modelOrder, ['b', 'a']);
  const beforeToggle = structuredClone(model.snapshot.current);
  await showOthers();
  await tile('a').click();
  await view.locator('[data-model-tile="a"][aria-pressed="false"]').waitFor();

  assert.deepEqual(
    model.snapshot.current,
    beforeToggle,
    'removing from favorites does not switch the actual model',
  );
  await tile('a').click();
  await view.locator('[data-model-tile="a"][aria-pressed="true"]').waitFor();
  const refresh = page.getByRole('button', { name: '刷新可用模型', exact: true });
  const close = page.getByRole('button', { name: '关闭所有模型', exact: true });
  const refreshBox = await refresh.boundingBox(),
    closeBox = await close.boundingBox();
  assert.ok(refreshBox.x + refreshBox.width <= closeBox.x + 1);
  assert.ok(Math.abs(refreshBox.y - closeBox.y) < 1);
  await page.mouse.move(499, 699);
  assert.equal(await refresh.evaluate((n) => getComputedStyle(n).opacity), '1');
  await refresh.click();
  await refresh.evaluate(async (n) => {
    while (n.disabled) await new Promise(requestAnimationFrame);
  });
  assert.equal(actions.at(-1).action, 'refresh');
  assert.equal(actions.at(-1).id, 'model');
  await page
    .getByRole('navigation', { name: '功能' })
    .getByRole('button', { name: '任务清单', exact: true })
    .click();
  await refresh.waitFor({ state: 'hidden' });
  await page
    .getByRole('navigation', { name: '功能' })
    .getByRole('button', { name: '模型切换', exact: true })
    .click();
  await showOthers();
  await refresh.waitFor();
  await closeOthers();
  assert.equal(await page.locator('#edge-panel > header [data-refresh="model"]').count(), 0);
  assert.equal(
    await modelHeader.getByRole('button', { name: '添加预设', exact: true }).innerText(),
    '',
  );
  // The open panel holds its footprint until collapse, even after closing the picker.
  await page.keyboard.press('Escape');
  await page.waitForFunction(
    () => document.getElementById('edge-panel').getBoundingClientRect().height < 350,
  );
  await page.getByLabel('展开功能面板').click();
  const compactModelHeight = await page
    .locator('#edge-panel')
    .evaluate((n) => n.getBoundingClientRect().height);
  record(
    'refresh lives beside picker close; independent Fast/divider controls and top edit/add/catalog actions',
  );
  const savedSelection = structuredClone(model.snapshot.current);
  const presetButton = modelHeader.getByRole('button', { name: '添加预设', exact: true });
  const defaultName = model.snapshot.models.find((m) => m.id === savedSelection.model).label;
  const savedPreset = (name) =>
    view.locator('.model-presets').getByRole('button', {
      name: [
        name,
        savedSelection.reasoning.charAt(0).toUpperCase() + savedSelection.reasoning.slice(1),
        savedSelection.speed === 'fast' ? 'Fast' : '',
      ]
        .filter(Boolean)
        .join(' · '),
      exact: true,
    });
  rejectPresetSave = true;
  await presetButton.click();
  await saveConflict.waitFor();
  assert.equal(model.preferences.presets.length, 0);
  assert.equal(await view.locator('.model-preset-editor').count(), 0);
  rejectPresetSave = false;
  await presetButton.click();
  await savedPreset(defaultName).waitFor();
  assert.deepEqual(model.preferences.presets[0].selection, savedSelection);
  assert.equal(await view.locator('.model-preset-editor').count(), 0);
  await modelHeader.getByRole('button', { name: '编辑预设', exact: true }).click();
  await savedPreset(defaultName).click();
  const editor = view.getByRole('form', { name: '重命名模型预设' });
  const nameInput = editor.getByRole('textbox', { name: '预设名称' });
  await nameInput.waitFor();
  assert.equal(await nameInput.evaluate((node) => node.getRootNode().activeElement === node), true);
  await nameInput.fill('');
  assert.equal(await editor.getByRole('button', { name: '保存', exact: true }).isDisabled(), true);
  await nameInput.fill('取消的名称');
  await editor.getByRole('button', { name: '取消', exact: true }).click();
  assert.equal(model.preferences.presets[0].name, defaultName);
  await savedPreset(defaultName).click();
  await nameInput.fill('Esc 取消');
  await nameInput.dispatchEvent('keydown', { key: 'Escape', isComposing: true });
  assert.equal(await nameInput.inputValue(), 'Esc 取消', 'IME Escape keeps the draft');
  await nameInput.press('Escape');
  await editor.waitFor({ state: 'hidden' });
  await savedPreset(defaultName).click();
  await nameInput.fill('  日常  ');
  rejectPresetSave = true;
  await nameInput.press('Enter');
  await saveConflict.waitFor();
  assert.equal(await nameInput.inputValue(), '  日常  ', 'failed rename keeps the name');
  assert.equal(model.preferences.presets.length, 1);
  rejectPresetSave = false;
  // A host update while renaming must not replace the saved preset selection.
  model.snapshot.current = { model: 'b', reasoning: 'high', speed: 'standard' };
  await view.getByRole('button', { name: 'Model B · High', exact: true, pressed: true }).waitFor();
  await editor.getByRole('button', { name: '保存', exact: true }).click();
  await savedPreset('日常').waitFor();
  await editor.waitFor({ state: 'hidden' });
  assert.deepEqual(model.preferences.presets[0].selection, savedSelection);
  await modelHeader.getByRole('button', { name: '编辑预设', exact: true }).click();
  await savedPreset('日常').click();
  await savedPreset('日常').and(view.locator('[aria-pressed="true"]')).waitFor();
  assert.deepEqual(model.snapshot.current, savedSelection);
  await modelHeader.getByRole('button', { name: '编辑预设', exact: true }).click();
  assert.equal(await view.locator('.model-preset-delete').count(), 1);
  const applyBeforeRename = actions.filter((item) => item.action === 'apply').length;
  await savedPreset('日常').click();
  assert.equal(
    actions.filter((item) => item.action === 'apply').length,
    applyBeforeRename,
    'editing does not apply the preset',
  );
  const rename = view.getByRole('form', { name: '重命名模型预设' });
  assert.equal(await rename.getByRole('textbox').inputValue(), '日常');
  await rename.getByRole('textbox').fill('工作');
  await rename.getByRole('textbox').press('Enter');
  await savedPreset('工作').waitFor();
  await rename.waitFor({ state: 'hidden' });
  // The renamed preset can render before its editor closes and edge sizing catches up.
  await page.evaluate(
    () => new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve))),
  );
  assert.deepEqual(model.preferences.presets[0].selection, savedSelection);
  await modelHeader.getByRole('button', { name: '编辑预设', exact: true }).click();
  // Leaving edit mode removes the delete-button gutter (10px). Let its
  // ResizeObserver and queued native-size measurement finish before the drag baseline.
  await page.evaluate(
    () => new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve))),
  );
  record(
    'preset add saves immediately; rename/cancel preserve draft and saved model/effort/speed on failure',
  );
  assert.equal(await view.getByRole('searchbox').count(), 0);
  assert.equal(await view.getByRole('slider').count(), 0);
  await closeOthers();
  const columnHandle = view.getByRole('button', { name: '调整模型名称宽度', exact: true });
  await columnHandle.scrollIntoViewIfNeeded();
  const handleBox = await columnHandle.boundingBox();
  const preferenceCount = () => actions.filter((item) => item.action === 'preferences').length;
  const beforeResize = preferenceCount();
  const applyBeforeResize = actions.filter((item) => item.action === 'apply').length;
  const columnFrame = await page.locator('#edge-panel').boundingBox();
  const fixedFast = await page.locator('.model-fast:visible').boundingBox();
  const sizeMessages = () =>
    page.evaluate(() => window.nativeMessages.filter((m) => m.action === 'content-size').length);
  const beforeSizes = await sizeMessages();
  await page.mouse.move(handleBox.x + handleBox.width / 2, handleBox.y + 10);
  await page.mouse.down();
  assert.equal(
    await columnHandle.evaluate((node) => getComputedStyle(node).outlineStyle),
    'none',
    'pointer resize has no focus rectangle',
  );
  await page.mouse.move(handleBox.x + handleBox.width / 2 + 50, handleBox.y + 10, { steps: 5 });
  assert.equal(await columnHandle.getAttribute('data-column-width'), '190');
  assert.equal(preferenceCount(), beforeResize, 'drag previews without writing preferences');
  assert.deepEqual(
    await page.locator('.model-fast:visible').boundingBox(),
    { ...fixedFast, x: fixedFast.x + 50 },
    'Fast remains aligned above the independent divider',
  );
  assert.deepEqual(
    await page.locator('#edge-panel').boundingBox(),
    columnFrame,
    'column gesture keeps outer frame fixed',
  );
  assert.equal(
    await sizeMessages(),
    beforeSizes,
    'column gesture does not resize the native window',
  );
  await page.mouse.up();
  await page.waitForFunction(() => {
    const host = document.querySelector('.edge-view:not([hidden])');
    return (
      host?.shadowRoot?.querySelector('.model-column-resize')?.getAttribute('aria-disabled') ===
      'false'
    );
  });
  assert.equal(model.preferences.modelColumnWidth, 190);
  assert.equal(
    actions.filter((item) => item.action === 'apply').length,
    applyBeforeResize,
    'resizing does not toggle Fast',
  );
  assert.equal(preferenceCount(), beforeResize + 1);
  assert.deepEqual(
    await page.locator('#edge-panel').boundingBox(),
    columnFrame,
    'saving the column keeps outer frame fixed',
  );
  const cancelBox = await columnHandle.boundingBox();
  await page.mouse.move(cancelBox.x + 4, cancelBox.y + 10);
  await page.mouse.down();
  await page.mouse.move(cancelBox.x + 40, cancelBox.y + 10);
  await page.keyboard.press('Escape');
  await page.mouse.up();
  assert.equal(await columnHandle.getAttribute('data-column-width'), '190');
  assert.equal(preferenceCount(), beforeResize + 1, 'Escape cancels without saving');
  await columnHandle.press('ArrowLeft');
  await page.waitForFunction(() => {
    const host = document.querySelector('.edge-view:not([hidden])');
    return (
      host?.shadowRoot?.querySelector('.model-column-resize')?.getAttribute('aria-disabled') ===
      'false'
    );
  });
  assert.equal(model.preferences.modelColumnWidth, 174);
  record(
    'model search and width slider removed; divider previews, saves on release and supports Escape/keyboard',
  );
  const limitBox = await columnHandle.boundingBox();
  const limitFrame = await page.locator('#edge-panel').boundingBox();
  const limitValue = Number(await columnHandle.getAttribute('data-column-max'));
  await page.mouse.move(limitBox.x + 4, limitBox.y + 10);
  await page.mouse.down();
  await page.mouse.move(limitBox.x + 650, limitBox.y + 10, { steps: 10 });
  assert.equal(Number(await columnHandle.getAttribute('data-column-width')), limitValue);
  assert.deepEqual(await page.locator('#edge-panel').boundingBox(), limitFrame);
  const clearColumns = await page.locator('.model-matrix-head:visible').evaluate((node) => {
    const name = node.children[0].getBoundingClientRect();
    const labels = [...node.querySelectorAll('[data-reasoning-label]')];
    return (
      name.right <= labels[0].getBoundingClientRect().left + 1 &&
      labels.every((label) => label.offsetWidth <= label.parentElement.clientWidth)
    );
  });
  assert.equal(clearColumns, true, 'upper bound keeps reasoning headers readable without overlap');
  await page.keyboard.press('Escape');
  await page.mouse.up();
  assert.equal(model.preferences.modelColumnWidth, 174);
  record(
    'column dragging stops before reasoning labels and does not move either edge of the panel',
  );

  await page.waitForFunction(
    (height) => document.getElementById('edge-panel').getBoundingClientRect().height > height,
    compactModelHeight,
  );
  await closeOthers();
  await modelHeader.getByRole('button', { name: '编辑预设', exact: true }).click();
  await view.getByLabel('删除预设 工作').click();
  await savedPreset('工作').waitFor({ state: 'detached' });
  // 删除最后一个预设会退出编辑。交接前重新进入，验证有预设时的编辑状态。
  const editPresets = modelHeader.getByRole('button', { name: '编辑预设', exact: true });
  await editPresets.and(page.locator('[aria-pressed="false"]:disabled')).waitFor();
  await presetButton.click();
  await editPresets.click();
  await view.locator('.model-preset-delete').waitFor();
  record(
    'shared model view uses readback, preserves speed, hides/restores models, persists drag order and saves/removes presets',
  );
  assert.deepEqual(errors, []);
  assert.equal(
    await view.getByRole('button', { name: '模型工具' }).count(),
    0,
    'no separate preset tools button',
  );
  assert.equal(await modelHeader.getByRole('button', { name: '添加预设', exact: true }).count(), 1);
  await page.screenshot({ path: join(output, 'edge-model.png') });
  model.snapshot.models[0].reasoning = ['none', 'minimal', 'low', 'medium', 'high', 'xhigh', 'max'];
  model.snapshot.models.push({
    id: 'c',
    label: 'Gemini-3.1-pro-preview-customtools · 优先级 20 · routing group',
    reasoning: ['high'],
    fast: false,
  });
  model.preferences.modelColumnWidth = 280;
  await showOthers();
  await tile('c').click();
  await tile('c').and(view.locator('[aria-pressed="true"]')).waitFor();
  await closeOthers();
  await view.locator('[data-model="a"][data-reasoning="max"]').waitFor();
  await view.locator('.model-scroll').evaluate((node) => {
    node.scrollLeft = 160;
  });
  await page.waitForFunction(() =>
    [...document.querySelectorAll('.edge-view')].some(
      (node) => node.shadowRoot?.querySelector('.model-scroll')?.scrollLeft > 0,
    ),
  );
  await page.evaluate(() => new Promise(requestAnimationFrame));
  await page.waitForFunction(() => window.__buddyFeatureFlush !== undefined);
  assert.equal(await page.evaluate(() => window.__buddyFeatureFlush()), true);
  const modelReading = entries.find((e) => e.id === 'model').view;
  assert.ok(modelReading.modelLeft > 0);
  assert.equal(modelReading.modelTools, true);
  assert.deepEqual(
    model.preferences.expandedGroups,
    expandedBefore,
    'existing group preferences are not rewritten',
  );
  for (const entry of entries) entry.placement = 'desktop';
  await page.goto(
    'http://127.0.0.1:47991/feature.html?feature=main&lease=main-owner#token=fixture',
  );
  await picker().waitFor();
  assert.equal(
    await view.locator('[data-model-group]').count(),
    0,
    'remount opens fixed items only',
  );
  await closeOthers();
  await view.locator('[data-model-row="a"]').waitFor();
  assert.equal(await view.locator('.model-row').first().getAttribute('data-model-row'), 'b');
  const restoredModelReading = await view.locator('.model-scroll').evaluate(async (node, saved) => {
    const deadline = performance.now() + 4000;
    let state;
    do {
      await new Promise(requestAnimationFrame);
      state = {
        actual: node.scrollLeft,
        expected: Math.min(saved, node.scrollWidth - node.clientWidth),
      };
      if (state.actual === state.expected) return state;
    } while (performance.now() < deadline);
    return state;
  }, modelReading.modelLeft);
  assert.equal(restoredModelReading.actual, restoredModelReading.expected);
  await showOthers();
  assert.equal(await view.locator('[data-model-group="vendor:Google"] .model-tile').count(), 1);
  assert.equal(await tile('c').getAttribute('aria-pressed'), 'true');
  await closeOthers();
  record('model tools, classification preferences and horizontal reading survive remount');
  const longName = view.locator('[data-model-row="c"] .model-name strong');
  const nameGeometry = await longName.evaluate((node) => {
    const style = getComputedStyle(node);
    return {
      width: node.clientWidth,
      scrollWidth: node.scrollWidth,
      height: node.getBoundingClientRect().height,
      lineHeight: parseFloat(style.lineHeight),
    };
  });
  assert.ok(nameGeometry.height > nameGeometry.lineHeight * 1.5, 'long names wrap');
  assert.ok(nameGeometry.scrollWidth <= nameGeometry.width + 1, 'full name fits its column');
  const longRow = view.locator('[data-model-row="c"]');
  const namesBox = await longRow.locator('.model-name').boundingBox();
  const choicesBox = await longRow.locator('.model-choices').boundingBox();
  assert.ok(namesBox.x + namesBox.width <= choicesBox.x, 'name does not overlap reasoning');
  assert.equal(
    model.preferences.modelColumnWidth,
    280,
    'narrow rendering preserves the wider saved preference',
  );
  await page.setViewportSize({ width: 1100, height: 700 });
  await view.locator('.model-column-resize[data-column-width="280"]').waitFor();
  await view.getByRole('button', { name: '调整模型名称宽度', exact: true }).press('ArrowRight');
  await view
    .locator('.model-column-resize[data-column-width="296"][aria-disabled="false"]')
    .waitFor();
  assert.equal(model.preferences.modelColumnWidth, 296);
  record(
    'desktop long model names wrap without clipping; viewport limits preserve saved widths and wide windows can save beyond 280px',
  );
  await page.setViewportSize({ width: 500, height: 700 });
  assert.equal(await page.locator('.csw-workbench-face .csw-fab-eye').count(), 0);
  await page.getByRole('tab', { name: '任务清单', exact: true }).click();
  if (!(await board.getByRole('textbox', { name: '添加待办', exact: true }).isVisible()))
    await page.locator('.board-list-add').first().click();
  await board.getByRole('textbox', { name: '添加待办', exact: true }).fill('还未保存');

  await page.getByRole('tab', { name: '模型切换', exact: true }).click();
  await page.getByRole('tab', { name: '任务清单', exact: true }).click();

  assert.equal(
    await board.getByRole('textbox', { name: '添加待办', exact: true }).inputValue(),
    '还未保存',
  );

  await page.getByRole('tab', { name: '模型切换', exact: true }).click();
  assert.equal(await page.getByLabel('模型切换显示位置').count(), 0);
  entries.find((e) => e.id === 'model').reveal++;
  await page.waitForFunction(() => window.nativeMessages.some((m) => m.kind === 'reveal'));
  await page.screenshot({ path: join(output, 'desktop-model.png') });
  assert.deepEqual(errors, []);
  record('desktop reuses original eyes/header and shows content without a placement selector');
  const tab = page.getByRole('tab', { name: '任务清单', exact: true });
  const tabBox = await tab.boundingBox();
  const paneBox = await page.locator('.csw-feature-panes').boundingBox();
  await page.mouse.move(tabBox.x + tabBox.width / 2, tabBox.y + tabBox.height / 2);
  await page.mouse.down();
  await page.mouse.move(paneBox.x + paneBox.width / 2, paneBox.y + paneBox.height - 20, {
    steps: 12,
  });
  await page.mouse.up();
  await page.getByRole('separator', { name: '调整分栏比例' }).waitFor();
  assert.equal(await page.locator('.csw-feature-panes > section:visible').count(), 2);
  const separator = page.getByRole('separator', { name: '调整分栏比例' });
  const firstPaneBefore = await page.locator('.csw-feature-panes > section').first().boundingBox();
  await separator.focus();
  await separator.press('ArrowDown');
  await page.waitForFunction(
    () => Number(document.querySelector('.csw-workbench-split').getAttribute('aria-valuenow')) > 50,
  );
  const firstPaneAfter = await page.locator('.csw-feature-panes > section').first().boundingBox();
  assert.ok(
    firstPaneAfter.height > firstPaneBefore.height,
    'keyboard resize changes real pane geometry',
  );
  await tab.dblclick();
  assert.equal(await page.locator('.csw-feature-panes > section:visible').count(), 1);
  await page.keyboard.press('Escape');
  assert.equal(await page.locator('.csw-feature-panes > section:visible').count(), 2);
  await page.reload();
  await page.getByRole('separator', { name: '调整分栏比例' }).waitFor();
  assert.equal(layouts.desktop.groups.length, 2);
  const from = await page.getByRole('tab', { name: '任务清单', exact: true }).boundingBox();
  const to = await page.locator('[data-pane="model"]').boundingBox();
  await page.mouse.move(from.x + from.width / 2, from.y + from.height / 2);
  await page.mouse.down();
  await page.mouse.move(to.x + to.width / 2, to.y + to.height / 2, { steps: 12 });
  await page.mouse.up();
  await page.waitForFunction(
    () => document.querySelectorAll('.csw-feature-panes > section').length === 1,
  );
  // Unified 3-level outline renders across desktop widths without header clutter.
  await page.setViewportSize({ width: 1200, height: 700 });
  await page.getByRole('button', { name: '搜索任务' }).waitFor();
  assert.equal(await board.getByRole('button', { name: '新增分组' }).count(), 0);
  assert.equal(
    await page
      .getByRole('tab', { name: '任务清单', exact: true })
      .evaluate((node) => getComputedStyle(node).textDecorationLine),
    'none',
  );
  await board.locator('[data-view-mode="list"]').waitFor();
  await board.locator('[data-board-list="todo"]').getByText('隔离任务', { exact: true }).waitFor();
  const tools = await page.getByRole('button', { name: '搜索任务', exact: true }).boundingBox();
  const boardTab = await page.getByRole('tab', { name: '任务清单', exact: true }).boundingBox();
  assert.ok(
    Math.abs(tools.y + tools.height / 2 - boardTab.y - boardTab.height / 2) < 2,
    'search shares the feature tab row',
  );
  assert.equal(await board.locator('.board-footer').count(), 0, 'closed search reserves no footer');
  const area = await board.locator('.board-app').boundingBox();
  await page.getByRole('button', { name: '搜索任务', exact: true }).click();
  const searchField = page.getByRole('searchbox', { name: '搜索任务', exact: true });
  const searchBox = await searchField.boundingBox();
  assert.ok(
    Math.abs(searchBox.y + searchBox.height / 2 - tools.y - tools.height / 2) < 2,
    'open search stays in the tab header',
  );
  assert.equal((await board.locator('.board-app').boundingBox()).y, area.y);
  await searchField.fill('没有匹配任务');
  assert.equal(await board.getByText('隔离任务', { exact: true }).count(), 0);
  await page.getByRole('button', { name: '搜索任务', exact: true }).click();
  await board.getByText('隔离任务', { exact: true }).waitFor();
  await page.screenshot({ path: join(output, 'desktop-board-aligned.png') });
  await page.getByRole('tab', { name: '模型切换', exact: true }).click();
  await page.getByRole('button', { name: '窗口操作', exact: true }).click();
  await page.getByRole('menuitemcheckbox', { name: '窗口置顶', exact: true }).click();
  await page.waitForFunction(
    () => document.querySelector('[data-menu-pin]').getAttribute('aria-checked') === 'true',
  );
  assert.equal(pinned, true);
  record('shared layout restores drag split/merge, ratio, focus, persistence and header search');
  surfaceTheme = 'black';
  await page.waitForFunction(
    () => getComputedStyle(document.querySelector('.csw-workbench')).color === 'rgb(238, 238, 238)',
  );
  await page.waitForFunction(() => {
    const host = document.querySelector('.csw-feature-content > div:not([hidden])').shadowRoot;
    return (
      getComputedStyle(host.querySelector('[data-feature="model"]')).color === 'rgb(238, 238, 238)'
    );
  });
  assert.equal(
    await page
      .locator('#root')
      .evaluate((node) => getComputedStyle(node).getPropertyValue('--csw-surface-opaque').trim()),
    '#000',
  );
  const desktopGlass = page.locator('#root .csw-popover > .csw-glass');
  assert.deepEqual(
    await desktopGlass.evaluate((node) => {
      const style = getComputedStyle(node);
      return [style.backgroundColor, style.backgroundImage, style.backdropFilter];
    }),
    ['rgb(0, 0, 0)', 'none', 'none'],
  );
  surfaceTheme = 'matte';
  await page.waitForFunction(
    () =>
      getComputedStyle(document.querySelector('#root')).getPropertyValue('--csw-text').trim() ===
      'rgb(30, 35, 40)',
  );
  assert.equal(
    await desktopGlass.evaluate((node) => getComputedStyle(node).backgroundColor),
    'rgb(245, 239, 230)',
  );
  const operation = (message, op) =>
    message.url().endsWith('/api/features') && message.postDataJSON()?.op === op;
  const receipt = (op) => page.waitForResponse((response) => operation(response.request(), op));
  const nativeCount = (kind) =>
    page.evaluate((kind) => window.nativeMessages.filter((m) => m.kind === kind).length, kind);
  const modelEnabled = () =>
    page.waitForFunction(
      () =>
        !!document
          .querySelector('.csw-feature-content > div:not([hidden])')
          ?.shadowRoot.querySelector('[data-model="a"]:enabled'),
    );
  for (const cut of ['awaiting-anchor', 'native-return']) {
    // Deliver an older heartbeat after the placement receipt, then cancel on either
    // side of the native IPC boundary. Both features share this one window motion.
    const heartbeat = Promise.withResolvers();
    const anchor = Promise.withResolvers();
    const oldRead = page.waitForRequest((request) => operation(request, 'state'));
    const before = await nativeCount('return');
    holds.set('state', heartbeat);
    await oldRead;
    await page.evaluate(() => {
      window.holdReturnFrame = true;
    });
    holds.set('main-anchor', anchor);
    const anchorRequest = page.waitForRequest((request) => operation(request, 'main-anchor'));
    try {
      await page.locator('[data-window-menu]').press('Alt+Enter');
      await anchorRequest;
      const oldReply = receipt('state');
      heartbeat.resolve();
      await oldReply;
      // A subsequent read is possible only after the older poll has been consumed.
      await receipt('state');
      if (cut === 'native-return') {
        anchor.resolve();
        await page.waitForFunction(
          (n) => window.nativeMessages.filter((m) => m.kind === 'return').length === n + 1,
          before,
        );
      }
      const cancelled = receipt('cancel-move');
      await page.evaluate(() => window.__companionPopout.dock());
      await cancelled;
      anchor.resolve();
      await modelEnabled();
      await receipt('state');
      assert.equal(await nativeCount('return'), before + (cut === 'native-return' ? 1 : 0));
      assert.equal(handoffs, 0, 'cancelled sources cannot commit a draft to a retired owner');
      assert.equal(
        entries.every((entry) => !entry.pending),
        true,
      );
    } finally {
      heartbeat.resolve();
      anchor.resolve();
      await page.evaluate(() => {
        window.holdReturnFrame = false;
      });
    }
  }
  record('late state and anchor replies cannot undo cancellation or start a retired return');
  const returnsBeforeFailure = await nativeCount('return');
  const failureReceipt = receipt('cancel-move');
  await page.locator('[data-window-menu]').press('Alt+Enter');
  await failureReceipt;
  assert.ok(await nativeCount('cancel-return'));
  await page.waitForFunction(
    () =>
      !!document
        .querySelector('.csw-feature-content > div:not([hidden])')
        ?.shadowRoot.querySelector('[data-model="a"]:enabled'),
  );
  const failedHandoffs = handoffs;
  assert.ok(failedHandoffs >= 1);
  rejectHandoff = false;
  const prepared = page.waitForResponse(
    (response) =>
      response.url().endsWith('/api/features') &&
      response.request().postDataJSON()?.op === 'main-return-prepared',
  );
  await page.locator('[data-window-menu]').press('Alt+Enter');
  await page.waitForFunction(
    (before) => window.nativeMessages.filter((m) => m.kind === 'return').length === before + 2,
    returnsBeforeFailure,
  );
  const returnObserved = performance.now();
  await prepared;
  assert.ok(
    performance.now() - returnObserved <= 500,
    'both sources must prepare within the original 500ms budget',
  );
  assert.equal(handoffs, failedHandoffs + 2);
  assert.equal(entries.find((e) => e.id === 'model').pending.ready, true);
  record(
    'desktop black theme restores host colors; failed return cancels motion and permits retry',
  );
  fontSizes = undefined;
  entries.splice(
    0,
    entries.length,
    ...['outline', 'next'].map((id) => ({
      id,
      owner: id + '-owner',
      placement: 'desktop',
      open: true,
      view: {},
      size: [840, 620],
      reveal: 1,
      pending: null,
    })),
  );
  pendingPlacement = null;
  layouts.desktop = {
    axis: 'horizontal',
    groups: entries.map((e) => ({ ids: [e.id], active: e.id, weight: 1 })),
  };
  await page.goto(
    'http://127.0.0.1:47991/feature.html#token=fixture&feature=main&lease=main-owner',
  );
  for (const [id, name, label, kind] of [
    ['outline', '回答大纲', '刷新大纲', 'outline-refresh'],
    ['next', '下一步建议', '重新生成建议', 'generate'],
  ]) {
    const button = page.getByRole('button', { name: label, exact: true });
    await button.waitFor();
    const box = await button.boundingBox();
    const tab = await page.getByRole('tab', { name, exact: true }).boundingBox();
    assert.ok(Math.abs(box.y + box.height / 2 - tab.y - tab.height / 2) < 2);
    assert.equal(await page.locator(`[data-feature="${id}"] .feature-pane-head`).count(), 0);
    await button.click();
    assert.equal(actions.at(-1).id, id);
    assert.equal(actions.at(-1).data.kind, kind);
  }
  record('desktop split refresh buttons share their own tab row and dispatch the matching action');
  const outlineViewport = page.viewportSize();
  projection.outlineItems = [
    {
      id: 'outline-long',
      text: '检查长标题在换行之后，小圆点能否始终对齐第一行文字，同时验证标题正文保持可读，连续缩放窗口和调整分栏之后也能正确保留原来的标题、层级和编号',
      displayLevel: 0,
    },
    {
      id: 'outline-numbered',
      text: '12. 保留原文编号与层级',
      labelText: '保留原文编号与层级',
      numberPrefix: '12.',
      displayLevel: 0,
    },
    { id: 'outline-child', text: '子级标题沿正文对齐', displayLevel: 1 },
    {
      id: 'outline-han',
      text: '三、怎么把硬盘映射给对方？',
      labelText: '怎么把硬盘映射给对方？',
      numberPrefix: '三、',
      displayLevel: 0,
    },
    { id: 'outline-mac', text: 'Mac 上的办法', displayLevel: 1 },
  ];
  const outlineView = page.locator('[data-feature="outline"]');
  await outlineView.locator('[data-outline-id="outline-child"]').waitFor();
  await desktopResizeCases(page, () => stateReads);
  record(
    'native corner gestures block text selection, preserve content and release all input guards',
  );
  await page.setViewportSize({ width: 1200, height: 900 });
  for (const zoom of [1, 1.2]) {
    await page.locator('#root').evaluate((node, value) => {
      node.style.zoom = String(value);
    }, zoom);
    await outlineView.locator('[data-outline-id="outline-long"]').hover();
    const appearance = await outlineView.evaluate((view) => {
      const rows = [...view.querySelectorAll('.csw-outline-row')];
      const row = rows[0],
        marker = row.querySelector('.csw-outline-heading-marker');
      const dot = getComputedStyle(marker, '::before');
      const first = row.querySelector('.csw-outline-label');
      const dotRect = marker.getBoundingClientRect(),
        textRect = first.getBoundingClientRect();
      return {
        dots: rows.map((r) => {
          const marker = r.querySelector('.csw-outline-heading-marker');
          return marker ? getComputedStyle(marker, '::before').width : null;
        }),
        prefixes: [rows[1], rows[3]].map((r) => {
          const prefix = r.querySelector('.csw-outline-prefix');
          return {
            text: prefix.textContent,
            offset: prefix.getBoundingClientRect().left - r.getBoundingClientRect().left,
          };
        }),
        outline: getComputedStyle(row).outlineStyle,
        background: getComputedStyle(row).backgroundColor,
        layer: getComputedStyle(row, '::before').content,
        weight: getComputedStyle(first).fontWeight,
        round: dot.borderRadius,
        pointBeforeText: dotRect.right < textRect.left,
        numberedLeft: rows[1].querySelector('.csw-outline-label').getBoundingClientRect().left,
        childLeft: rows[2].querySelector('.csw-outline-label').getBoundingClientRect().left,
        hanLeft: rows[3].querySelector('.csw-outline-label').getBoundingClientRect().left,
        macLeft: rows[4].querySelector('.csw-outline-label').getBoundingClientRect().left,
      };
    });
    assert.deepEqual(appearance.dots.map(Boolean), [true, false, true, false, true]);
    assert.ok(appearance.dots.filter(Boolean).every((w) => Math.abs(parseFloat(w) - 4) < 0.02));
    assert.deepEqual(
      appearance.prefixes.map((p) => p.text),
      ['12.', '三、'],
    );
    assert.ok(appearance.prefixes.every((p) => Math.abs(p.offset) < 1));
    assert.ok(Math.abs(appearance.hanLeft - appearance.macLeft) < 1);
    assert.equal(appearance.outline, 'none');
    assert.equal(appearance.background, 'rgba(0, 0, 0, 0)');
    assert.equal(appearance.layer, 'none');
    assert.equal(appearance.weight, '500');
    assert.equal(appearance.round, '50%');
    assert.equal(appearance.pointBeforeText, true);
    assert.ok(
      Math.abs(appearance.numberedLeft - appearance.childLeft) < 1,
      'numbered child alignment uses CSS geometry under zoom',
    );
  }
  const outlineActionDone = page.waitForResponse((response) => {
    if (!response.url().endsWith('/api/features') || response.request().method() !== 'POST')
      return false;
    const body = response.request().postDataJSON();
    return body.op === 'action' && body.id === 'outline' && body.data?.kind === 'outline-jump';
  });
  await outlineView.locator('[data-outline-id="outline-child"]').click();
  await (await outlineActionDone).finished();
  // Focus after the asynchronous action's disabled/readback render has settled.
  await page.evaluate(
    () => new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve))),
  );
  assert.equal(actions.at(-1).data.kind, 'outline-jump');
  assert.equal(actions.at(-1).data.id, 'outline-child');
  await outlineView.locator('[data-outline-id="outline-child"]:enabled').waitFor();
  await page.bringToFront();
  await outlineView.locator('[data-outline-id="outline-child"]').focus();
  // macOS Tab traversal depends on the runner's system keyboard-navigation preference.
  // A real direction key establishes keyboard modality without moving focus to another control.
  await outlineView.locator('[data-outline-id="outline-child"]').press('ArrowRight');
  assert.equal(
    await outlineView.locator('[data-outline-id="outline-child"]').evaluate(async (node) => {
      const deadline = performance.now() + 5000;
      while (!node.matches(':focus-visible') || getComputedStyle(node).outlineStyle !== 'solid') {
        if (performance.now() > deadline)
          throw Error(
            JSON.stringify({
              connected: node.isConnected,
              disabled: node.disabled,
              focused: node.getRootNode().activeElement === node,
              visibleFocus: node.matches(':focus-visible'),
              outline: getComputedStyle(node).outlineStyle,
              textColor: getComputedStyle(node).getPropertyValue('--csw-text'),
            }),
          );
        await new Promise(requestAnimationFrame);
      }
      return getComputedStyle(node).outlineStyle;
    }),
    'solid',
  );
  await page.locator('#root').evaluate((node) => node.style.removeProperty('zoom'));
  await page.setViewportSize({ width: 850, height: 700 });
  await outlineView.locator('[data-outline-id="outline-long"]').evaluate((row) => {
    const label = row.querySelector('.csw-outline-label');
    const marker = row.querySelector('.csw-outline-heading-marker');
    if (label.getBoundingClientRect().height <= parseFloat(getComputedStyle(label).lineHeight))
      throw new Error('Long title must wrap at the narrow verification width');
    if (Math.abs(label.getBoundingClientRect().top - marker.getBoundingClientRect().top) > 1)
      throw new Error('Outline dot must align with the first line');
  });
  await page.screenshot({ path: join(output, 'outline-text-light.png'), animations: 'disabled' });
  surfaceTheme = 'black';
  await page.waitForFunction(
    () => getComputedStyle(document.querySelector('.csw-workbench')).color === 'rgb(238, 238, 238)',
  );
  await page.waitForFunction(() => {
    const hosts = [...document.querySelectorAll('.csw-feature-content > div')];
    return ['outline', 'next'].every((id) =>
      hosts.some((host) => {
        const label = host.shadowRoot?.querySelector(
          id === 'outline' ? '.csw-outline-label' : '.csw-row-label',
        );
        return label && getComputedStyle(label).color === 'rgb(238, 238, 238)';
      }),
    );
  });
  await page.screenshot({ path: join(output, 'outline-text-dark.png'), animations: 'disabled' });
  surfaceTheme = 'matte';
  await page.setViewportSize(outlineViewport);
  record(
    'outline dots share next typography, preserve numbering under zoom and keep navigation accessible',
  );
  const tabFontBeforeContentResize = await page
    .getByRole('tab', { name: '回答大纲', exact: true })
    .evaluate((node) => getComputedStyle(node).fontSize);
  projection.hostTypography = { baseItemFontSize: 13 };
  projection.display = { labelOnly: false, promptClickMode: 'fill', fontSize: 19.4 };
  for (const size of [19.4, 23.1]) {
    projection.display.fontSize = size;
    await page.waitForFunction(
      (size) =>
        ['outline', 'next'].every((id) => {
          const host = [...document.querySelectorAll('.csw-feature-content > div')].find((node) =>
            node.shadowRoot?.querySelector(`[data-feature="${id}"]`),
          );
          const label = host?.shadowRoot.querySelector(
            id === 'outline' ? '.csw-outline-label' : '.csw-row-label',
          );
          return label && Math.abs(parseFloat(getComputedStyle(label).fontSize) - size) < 0.01;
        }),
      size,
    );
  }
  assert.equal(
    await page
      .getByRole('tab', { name: '回答大纲', exact: true })
      .evaluate((node) => getComputedStyle(node).fontSize),
    tabFontBeforeContentResize,
  );
  record('saved content font updates outline and next labels without resizing the tab chrome');
  fontSizes = { outline: 18.2, next: 20.5, board: 17.4, model: 16.3 };
  for (const [id, selector] of [
    ['outline', '.csw-outline-label'],
    ['next', '.csw-row-label'],
  ]) {
    await page.waitForFunction(
      ({ id, selector, size }) => {
        const host = [...document.querySelectorAll('.csw-feature-content > div')].find((n) =>
          n.shadowRoot?.querySelector(`[data-feature="${id}"]`),
        );
        const label = host?.shadowRoot.querySelector(selector);
        return label && Math.abs(parseFloat(getComputedStyle(label).fontSize) - size) < 0.01;
      },
      { id, selector, size: fontSizes[id] },
    );
  }

  // Build the user's T-shaped layout through the same pointer gestures as the UI.
  entries.push({
    id: 'board',
    owner: 'board-owner',
    placement: 'desktop',
    open: true,
    view: {},
    size: [840, 620],
    reveal: 1,
    pending: null,
  });
  projection.outlineItems = Array.from({ length: 50 }, (_, i) => ({
    id: `long-${i}`,
    text: `有实际内容的长大纲条目 ${i + 1}，用于检查分栏后的阅读区域`,
    displayLevel: i % 3,
  }));
  layouts.desktop = {
    axis: 'auto',
    groups: [{ ids: ['outline', 'next', 'board'], active: 'board', weight: 1 }],
  };
  await page.setViewportSize({ width: 1200, height: 900 });
  await page.reload();
  await page.locator('.board-list-add').first().click();
  await board.getByRole('textbox', { name: '添加待办', exact: true }).fill('嵌套分栏中保留的草稿');
  const dragTab = async (name, destination, edge) => {
    const source = await page.getByRole('tab', { name, exact: true }).boundingBox();
    const target = await page.locator(destination).boundingBox();
    await page.mouse.move(source.x + source.width / 2, source.y + source.height / 2);
    await page.mouse.down();
    await page.mouse.move(
      target.x + (edge === 'right' ? target.width - 15 : target.width / 2),
      target.y + (edge === 'bottom' ? target.height - 15 : target.height / 2),
      { steps: 12 },
    );
    await page.locator('.csw-drop-preview:not([hidden])').waitFor();
    await page.mouse.up();
    await page.waitForFunction(() => !document.querySelector('[data-layout-saving="true"]'));
  };
  await dragTab('任务清单', '.csw-feature-panes > section', 'bottom');
  const topBefore = await page.locator('.csw-feature-panes > section').first().boundingBox();
  await dragTab('下一步建议', '[data-pane="board"]', 'right');
  assert.equal(await page.locator('.csw-feature-panes .csw-workbench-pane:visible').count(), 3);
  assert.equal(await page.locator('.csw-feature-split').count(), 1);
  const upper = await page.locator('[data-pane="outline"]').boundingBox();
  const lowerLeft = await page.locator('[data-pane="board"]').boundingBox();
  const lowerRight = await page.locator('[data-pane="next"]').boundingBox();
  assert.ok(
    Math.abs(upper.height - topBefore.height) < 2,
    'splitting the bottom keeps the top allocation',
  );
  assert.ok(Math.abs(upper.height - lowerLeft.height) < 2, 'top and bottom start at half');
  assert.ok(Math.abs(lowerLeft.width - lowerRight.width) < 2, 'bottom children start at half');
  assert.ok(Math.abs(lowerLeft.y - lowerRight.y) < 2 && lowerLeft.y > upper.y + upper.height);
  assert.ok(Math.abs(upper.width - lowerLeft.width - lowerRight.width - 8) < 2);
  const outer = page.locator('.csw-feature-panes > [role="separator"]');
  const inner = page.locator('.csw-feature-split > [role="separator"]');
  assert.equal(await outer.getAttribute('aria-orientation'), 'horizontal');
  assert.equal(await inner.getAttribute('aria-orientation'), 'vertical');
  await inner.focus();
  await inner.press('ArrowRight');
  assert.ok(Number(await inner.getAttribute('aria-valuenow')) > 50);
  assert.equal(await outer.getAttribute('aria-valuenow'), '50');
  await outer.focus();
  await outer.press('ArrowDown');
  assert.ok(Number(await outer.getAttribute('aria-valuenow')) > 50);
  await page.getByRole('tab', { name: '下一步建议', exact: true }).dblclick();
  assert.equal(await page.locator('.csw-feature-panes .csw-workbench-pane:visible').count(), 1);
  assert.equal(await page.getByRole('separator', { name: '调整分栏比例' }).count(), 0);
  await page.keyboard.press('Escape');
  assert.equal(await page.locator('.csw-feature-panes .csw-workbench-pane:visible').count(), 3);
  assert.equal(
    await board.getByRole('textbox', { name: '添加待办', exact: true }).inputValue(),
    '嵌套分栏中保留的草稿',
  );
  await page.screenshot({ path: join(output, 'nested-split-wide.png') });
  const savedNested = structuredClone(layouts.desktop);
  await page.reload();
  await inner.waitFor();
  assert.deepEqual(layouts.desktop, savedNested);
  assert.ok(Number(await inner.getAttribute('aria-valuenow')) > 50);
  await page.setViewportSize({ width: 360, height: 900 });
  await page.waitForFunction(
    () => document.querySelector('.csw-feature-split')?.dataset.axis === 'vertical',
  );
  assert.deepEqual(
    layouts.desktop,
    savedNested,
    'narrow fallback does not rewrite saved directions',
  );
  await page.screenshot({ path: join(output, 'nested-split-narrow.png') });
  await page.setViewportSize({ width: 1200, height: 900 });
  await page.waitForFunction(
    () => document.querySelector('.csw-feature-split')?.dataset.axis === 'horizontal',
  );
  await dragTab('下一步建议', '[data-pane="board"]', 'merge');
  assert.equal(
    await page.locator('.csw-feature-split').count(),
    0,
    'merging removes the empty nested branch',
  );
  assert.equal(await page.locator('.csw-feature-panes > section:visible').count(), 2);
  record(
    'nested half splits preserve parent geometry, independent ratios, draft, focus, reload and narrow fallback',
  );
  entries.pop();
  for (const entry of entries) entry.placement = 'edge';
  await page.setViewportSize({ width: 500, height: 700 });
  await page.goto('http://127.0.0.1:47991/feature.html?surface=edge#token=fixture');
  for (const [id, name, label] of [
    ['outline', '回答大纲', '刷新大纲'],
    ['next', '下一步建议', '重新生成建议'],
  ]) {
    await page
      .locator('#edge-panel > header nav')
      .getByRole('button', { name, exact: true })
      .click();
    const button = page.getByRole('button', { name: label, exact: true });
    await button.waitFor();
    const box = await button.boundingBox();
    assert.equal(await page.getByRole('button', { name: '设置', exact: true }).count(), 0);
    const settingsBox = await page.locator('#edge-panel > header nav').boundingBox();
    assert.ok(Math.abs(box.y + box.height / 2 - settingsBox.y - settingsBox.height / 2) < 2);
    assert.equal(await page.locator('#edge-panel > header [data-refresh]:visible').count(), 1);
    assert.equal(await page.locator(`[data-feature="${id}"] .feature-pane-head`).count(), 0);
  }
  assert.equal(
    await page
      .locator('[data-feature="next"] .csw-row-label')
      .evaluate((node) => getComputedStyle(node).fontSize),
    '20.5px',
  );
  record(
    'edge outline/next refresh follows the active tab in the top row and preserves the content font',
  );
  for (const entry of entries) entry.placement = 'desktop';
  delete layouts.desktop;
  for (const terminal of ['retired', 'error']) {
    await page.goto(
      `http://127.0.0.1:47991/feature.html?feature=main&lease=main-owner&scenario=${terminal}#token=fixture`,
    );
    await page.waitForFunction(() => window.nativeMessages.some((m) => m.kind === 'show'));
    const content = await page.waitForFunction(() =>
      [...document.querySelectorAll('[data-placement="desktop"]')].find((host) => host.shadowRoot),
    );
    for (const reply of ['error', 'error', 'ok', 'error', 'error', terminal]) {
      const read = receipt('main-window');
      windowReplies.push(reply);
      await read;
      assert.equal(windowReplies.length, 0);
    }
    await page.waitForFunction(() => window.nativeMessages.some((m) => m.kind === 'close'));
    assert.equal(await nativeCount('close'), 1);
    assert.equal(await content.evaluate((node) => node.isConnected), false);
    await content.dispose();
  }
  record(
    'a recovered heartbeat resets the failure count; retirement or three consecutive failures unmount content and close once',
  );
  assert.deepEqual(errors, []);
  report.passed = true;
} finally {
  writeFileSync(join(output, 'report.json'), JSON.stringify(report, null, 2));
  await browser.close();
}
