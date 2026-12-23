/*
 * [INPUT]: 独立 Chromium、设置页宿主标识、已绑定的调试端口、合成 fixture、release/debug 程序与模型 stub。
 * [OUTPUT]: target/reports/e2e 下的 CDP、设置模式切换与侧栏／正文排版刷新与分形式字体双向同步、完整上下文通过伪 Codex CLI 传输、聊天归档、建议、大纲、弹出及旧工作台迁移验收报告；设置页 reload 失败时保留驱动侧阶段记录，导航挂载失败另核对三条应答。
 * [POS]: 端到端测试入口，委托 popout-checks 验证窗口协议；--native-popout 以真实 Wry 窗口验收大纲定位与往返，不截图。
 * [PROTOCOL]: 变更时更新此头部，然后检查 AGENTS.md。
 */
import {
  closeFailedBrowser,
  diagnosticTimeout,
  observeSettingsReload,
  reportFixtureFailure,
  settingsReloadProbes,
} from './e2e-failure.mjs';
import { fixtureDebugArgs, fixtureDebugPort } from './fixture-debug-port.mjs';
import { openSettingsPage } from './settings-navigation.mjs';
import { checkChatArchiveSettings } from './chat-archive-settings.mjs';
import { workspaceAction, showWorkbenchView } from './workbench-actions.mjs';

import { setTimeout as delay } from 'node:timers/promises';
import assert from 'node:assert/strict';
import { prepareTestBinary } from '../scripts/verify.mjs';
import { createServer, request as httpRequest } from 'node:http';
import { spawn, spawnSync } from 'node:child_process';
import {
  readFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  writeFileSync,
  rmSync,
  statSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { resolve, join } from 'node:path';
import { chromium } from 'playwright';
import { checkPopout } from './popout-checks.mjs';
import { checkNativePopout } from './native-popout-checks.mjs';

const root = resolve(import.meta.dirname, '..');
const artifact = prepareTestBinary();
const binary = artifact.binary;
const featureModelsOnly = process.argv.includes('--feature-models-only');
const popoutOnly = process.argv.includes('--popout-only');
const nativePopout = process.argv.includes('--native-popout');
const sideChatSettingsOnly = process.argv.includes('--side-chat-settings-only');
const settingsOnly = sideChatSettingsOnly || process.argv.includes('--settings-only');
const output = join(
  root,
  'target/reports',
  featureModelsOnly
    ? 'feature-models'
    : sideChatSettingsOnly
      ? 'side-chat-settings'
      : nativePopout
        ? 'native-popout'
        : settingsOnly
          ? 'settings'
          : popoutOnly
            ? 'popout'
            : 'e2e',
);
mkdirSync(output, { recursive: true });
rmSync(join(output, 'e2e-report.json'), { force: true });
const dataDir = mkdtempSync(join(tmpdir(), 'companion-desktop-e2e-'));
const reports = [];
const record = (name) => {
  reports.push(name);
  console.log(`PASS ${name}`);
};
async function waitFor(check, message, timeout = 12000) {
  const until = Date.now() + timeout;
  while (Date.now() < until) {
    const result = await check();
    if (result) return result;
    await delay(80);
  }
  throw new Error(message);
}
const selectSettingsCategory = openSettingsPage;
async function checkSettingsHandoff(desktop, context, base, token, api) {
  // Change real source styles through CSSOM without notifying DOM observers.
  const host = await desktop.evaluateHandle(() => {
    const sidebar = document.querySelector('aside');
    const row = document.createElement('div');
    row.setAttribute('data-app-action-sidebar-thread-row', '');
    row.innerHTML = '<span data-marquee-text><span data-marquee-content>测试会话</span></span>';
    sidebar.classList.add('app-shell-left-panel');
    sidebar.append(row);
    const sheet = document.querySelector('head > style').sheet;
    const start = sheet.cssRules.length;
    const addRule = (rule) => sheet.cssRules[sheet.insertRule(rule, sheet.cssRules.length)].style;
    const fixture = {
      session: addRule(
        'aside.app-shell-left-panel [data-marquee-content] { display: none; font-family: monospace; }',
      ),
      body: addRule(
        'main [data-message-author-role="assistant"] .markdown p { font-family: serif; }',
      ),
      palette: addRule(':root {}'),
      forcedReads: 0,
    };
    const panel = window.__companionFloatingPanel;
    const sample = panel.typography;
    panel.typography = (force) => {
      if (force === true) fixture.forcedReads++;
      return sample.call(panel, force);
    };
    fixture.restore = () => {
      panel.typography = sample;
      while (sheet.cssRules.length > start) sheet.deleteRule(start);
      row.remove();
      sidebar.classList.remove('app-shell-left-panel');
    };
    return fixture;
  });
  const setHostTypography = (session, body, paletteTitle = 38) =>
    host.evaluate(
      (fixture, expected) => {
        const { session, body, paletteTitle } = expected;
        fixture.session.display = session == null ? 'none' : 'inline';
        fixture.session.fontSize = session == null ? '' : `${session}px`;
        fixture.body.fontSize = `${body}px`;
        if (paletteTitle != null) {
          fixture.palette.setProperty(
            '--app-color-background-surface',
            'var(--color-background-surface-primary)',
          );
          fixture.palette.setProperty('--app-color-text-foreground', 'var(--color-text-primary)');
          fixture.palette.setProperty('--text-heading-lg', `${paletteTitle}px`);
        }
        return expected;
      },
      { session, body, paletteTitle },
    );
  const expectRenderedSize = (tab, selector, size) =>
    tab.waitForFunction(
      ({ selector, size }) => {
        const element = document.querySelector(selector);
        return (
          element?.getClientRects().length &&
          parseFloat(getComputedStyle(element).fontSize) === size
        );
      },
      { selector, size },
      { timeout: 8000 },
    );
  let expectedReads = 0;
  const expectSample = async (tab, expected, view) => {
    const { session, body, paletteTitle } = expected;
    const { panelTypography, settingsAppearance } = view ?? (await api('state')).body;
    assert.equal(panelTypography.sources.session?.fontSize ?? null, session);
    assert.equal(panelTypography.sources.body.fontSize, body);
    assert.equal(
      settingsAppearance?.geometry?.pageTitleSize ?? null,
      paletteTitle == null ? null : `${paletteTitle}px`,
    );
    expectedReads++;
    assert.equal(
      await host.evaluate((fixture) => fixture.forcedReads),
      expectedReads,
      'each settings refresh should force one host typography read',
    );
    await expectRenderedSize(tab, '.settings-page-heading > h1.settings-page-title', 24);
    await expectRenderedSize(tab, '.settings-nav-children a[aria-current="page"]', 14);
  };
  const open = (data) =>
    desktop.evaluate(
      (payload) => window.__companionDesktopRequest('/settings/open', payload),
      data,
    );
  const begin = () => open({ singleton: true, inHostBrowser: true });
  const visibleSettings = async (key) => {
    const tab = await context.newPage();
    const requests = [];
    tab.on('request', (request) => {
      const url = new URL(request.url());
      if (url.pathname === '/api/events' || url.pathname === '/api/state')
        requests.push(`${request.method()} ${url.pathname}${url.search}`);
    });
    const address = new URL(base);
    if (key) address.searchParams.set('settings-tab', key);
    address.hash = new URLSearchParams({ token }).toString();
    await tab.goto(address.href);
    await tab.waitForSelector('html[data-palboo-settings-ready="true"] .settings-nav');
    return { tab, requests };
  };
  const initialTypography = await setHostTypography(null, 17, null);
  // Direct authenticated entry also works before the sidebar or settings palette is available.
  const { tab: old, requests: directRequests } = await visibleSettings();
  await expectSample(old, initialTypography);
  await expectRenderedSize(old, '#settings-outline-enabled .settings-feature-link', 14);
  assert.deepEqual(directRequests, ['GET /api/events']);
  const { opening: first } = await begin();
  await old.locator('.settings-brand').click();
  await old.evaluate(() =>
    window.addEventListener('beforeunload', (event) => event.preventDefault()),
  );
  const other = await context.newPage();
  await other.route(`${base}/`, (route) =>
    route.fulfill({
      contentType: 'text/html',
      body: '<title>Palboo Settings</title><input value="ordinary tab">',
    }),
  );
  await other.goto(`${base}/`);
  const failed = await begin();
  assert.ok((await open({ completed: failed.opening, tabKey: failed.opening })).error);
  assert.equal(old.isClosed(), false);
  const { opening: latest } = await begin();
  assert.deepEqual(await open({ completed: first, tabKey: first }), { cancelled: true });
  assert.equal(old.isClosed(), false);
  const nextTypography = await setHostTypography(18, 21);
  const { tab: next, requests } = await visibleSettings(latest);
  await expectSample(next, nextTypography);
  await expectRenderedSize(next, '#settings-outline-enabled .settings-feature-link', 14);
  assert.deepEqual(
    requests,
    ['GET /api/events'],
    'opening a document uses its authenticated stream',
  );
  const closed = old.waitForEvent('close');
  assert.equal((await open({ completed: latest, tabKey: latest })).status, 'ok');
  await closed;
  assert.equal(
    await next.evaluate(() => document.documentElement.dataset.settingsEmbedded),
    'true',
  );
  assert.equal(
    await next.evaluate(() => sessionStorage.getItem('palboo-settings-embedded')),
    'true',
  );
  await selectSettingsCategory(next, 'git-history');
  await next.locator('[data-settings-page="git-history"] .preview-git-history').waitFor();
  assert.equal(await next.locator('.settings-preview-location').count(), 0);
  await selectSettingsCategory(next, 'prompt-enhancement');
  const draft = next.getByLabel('提示词优化演示', { exact: true });
  const draftText = '保留输入中的草稿';
  await draft.fill(draftText);
  const draftUrl = next.url();
  const expectDraft = async () => {
    assert.equal(next.url(), draftUrl);
    assert.equal(await draft.inputValue(), draftText);
  };

  // Supply just the selected host tab and its address; the real opener and Rust bridge do the handoff.
  const tabBar = await desktop.evaluateHandle((url) => {
    const bar = document.createElement('div');
    bar.style.cssText = 'position:fixed;right:0;top:0;z-index:2147483647;background:white';
    bar.innerHTML = `<button role="tab" aria-selected="true" data-tab-id="settings" aria-controls="fixture-settings-panel">Palboo 设置</button>
      <div role="tabpanel" id="fixture-settings-panel" data-tab-id="settings"><input data-browser-sidebar-address-input></div>`;
    bar.querySelector('input').value = url;
    document.body.append(bar);
    return bar;
  }, draftUrl);
  const reopenedTypography = await setHostTypography(16, 19);
  const reopened = await desktop.evaluate(async () => {
    const send = window.__companionDesktopRequest;
    let refreshAppearance;
    window.__companionDesktopRequest = (path, payload, options) => {
      if (path === '/settings/open' && payload.completed)
        refreshAppearance = payload.refreshAppearance;
      return send(path, payload, options);
    };
    try {
      return { result: await window.__companionFloatingPanel.openSettings(), refreshAppearance };
    } finally {
      window.__companionDesktopRequest = send;
    }
  });
  assert.deepEqual(reopened, { result: { ok: true, status: 'reused' }, refreshAppearance: true });
  await expectSample(next, reopenedTypography);
  await expectDraft();
  await tabBar.evaluate((bar) => bar.remove());

  // Headless tabs can all be visible. Drive the document lifecycle without reloading the editor.
  const visibility = (hidden) =>
    next.evaluate((hidden) => {
      Object.defineProperties(document, {
        hidden: { configurable: true, value: hidden },
        visibilityState: { configurable: true, value: hidden ? 'hidden' : 'visible' },
      });
      document.dispatchEvent(new Event('visibilitychange'));
    }, hidden);
  const refreshPath = '/api/state?refresh=settings-appearance';
  const checkReturn = async (session, body, show) => {
    const typography = await setHostTypography(session, body);
    const [response] = await Promise.all([
      next.waitForResponse(base + refreshPath, { timeout: 8000 }),
      show(),
    ]);
    assert.equal(response.status(), 200);
    await expectSample(next, typography, await response.json());
    await expectDraft();
  };
  await visibility(true);
  await checkReturn(20, 15, () => visibility(false));
  await checkReturn(14, 18, () =>
    next.evaluate(() =>
      window.dispatchEvent(new PageTransitionEvent('pageshow', { persisted: true })),
    ),
  );
  const refresh = 'GET ' + refreshPath;
  assert.deepEqual(
    requests,
    ['GET /api/events', refresh, refresh],
    'restores reuse the original stream',
  );
  await next.evaluate(() => {
    delete document.hidden;
    delete document.visibilityState;
  });
  await host.evaluate((fixture) => fixture.restore());
  assert.equal(next.isClosed(), false);
  assert.equal(await other.locator('input').inputValue(), 'ordinary tab');
  await other.close();
  return next;
}

async function checkSettingsNavigation(page, context, base, runtime) {
  const writes = [];
  const recordWrite = (req) => {
    if (req.method() !== 'POST') return;
    const path = new URL(req.url()).pathname;
    if (path === '/api/backup' && ['status', 'icloudStatus'].includes(req.postDataJSON().op))
      return;
    const command = ['/api/features', '/api/surfaces'].includes(path) ? req.postDataJSON() : null;
    if (command?.op === 'state') return;
    if (path === '/api/features' && command?.op === 'bots-catalog' && command.refresh === false)
      return;
    writes.push({ path, op: command?.op });
  };
  page.on('request', recordWrite);
  await page.emulateMedia({ reducedMotion: 'reduce' });
  const schema = spawnSync(binary, ['--data-dir', dataDir, 'config', 'schema', 'layout'], {
    encoding: 'utf8',
  });
  assert.equal(schema.status, 0, schema.stderr);
  const layoutIds = JSON.parse(schema.stdout).choices['move.id'].sort();
  const systemPages = {
    general: '通用',
    connection: 'Codex 连接',
    backup: '备份与恢复',
  };
  if (await page.locator('#buddy-dev-sources').count()) systemPages.dev = '开发来源';
  for (const width of [1280, 780, 390]) {
    await page.setViewportSize({ width, height: 900 });
    await selectSettingsCategory(page, 'overview');
    await page.getByRole('switch', { name: '启用回答大纲', exact: true }).waitFor();
    let switches;
    if (width === 1280) {
      // Read the complete directory before leaving the page that owns the lazy switches.
      for (const href of ['#settings-model-control', '#settings-terminology'])
        await page.locator(`.settings-feature-list a[href="${href}"]`).waitFor();
      switches = await page
        .locator('.settings-feature-list .settings-feature-link')
        .evaluateAll((links) =>
          links.map((link) => ({ page: link.hash, title: link.textContent.trim() })),
        );
      const featurePages = await page
        .locator('nav.settings-nav section[aria-label="功能"] a')
        .evaluateAll((links) => links.map((link) => link.hash));
      assert.deepEqual(
        featurePages,
        [...switches.map(({ page }) => page), '#settings-lifecycle'],
        'advanced navigation appends lifecycle feedback after the switchable features',
      );
    }
    assert.equal(
      await page.evaluate(() => document.documentElement.scrollWidth > innerWidth),
      false,
    );
    assert.deepEqual(
      await page
        .locator('nav.settings-nav section[aria-label="系统"] a')
        .evaluateAll((links) => links.map((link) => link.hash)),
      Object.keys(systemPages).map((id) => `#settings-${id}`),
    );
    for (const [id, name] of Object.entries({
      overview: '总览',
      lifecycle: '启停反馈',
      ...systemPages,
      'agent-delegation': 'Agent 委派',
    })) {
      await selectSettingsCategory(page, id);
      await page.getByRole('main', { name, exact: true }).waitFor();
      if (id === 'lifecycle') {
        await page.locator('#settings-lifecycle-preview').waitFor();
      } else if (id === 'general') {
        for (const selector of ['#startup-mode', '#settings-app-update'])
          await page.locator(selector).waitFor();
        assert.equal(await page.locator('#settings-lifecycle-preview').isVisible(), false);
        assert.equal(await page.locator('#settings-model').isVisible(), false);
      } else if (id in systemPages) {
        await page.locator(`#settings-${id}`).waitFor();
        await page.getByRole('heading', { name, level: 1, exact: true }).waitFor();
      }
      if (id === 'overview' && switches) {
        const rows = await page.locator('#feature-placements select').evaluateAll((selects) =>
          selects.map((select) => ({
            id: select.id.replace('placement-', ''),
            title: select.labels[0].textContent.trim(),
          })),
        );
        // Contextual actions and Codex rules have no workbench placement.
        const toolPages = new Set([
          '#settings-prompt-enhancement',
          '#settings-chat-archive',
          '#settings-codex-update-plan',
          '#settings-cross-agent-memory',
        ]);
        assert.deepEqual(
          rows.map((row) => row.id).sort(),
          layoutIds,
          'placement controls match the backend registry',
        );
        assert.deepEqual(
          rows.map((row) => row.title).sort(),
          switches
            .filter((item) => !toolPages.has(item.page))
            .map((item) => item.title)
            .sort(),
          'every feature with a workbench surface must appear in workbench placement settings',
        );
      }
      assert.equal(
        await page.evaluate(() => document.documentElement.scrollWidth > innerWidth),
        false,
        `${id} overflow at ${width}`,
      );
    }
  }
  page.off('request', recordWrite);
  assert.deepEqual(writes, [], 'presentation-only navigation never writes configuration');
  await page.setViewportSize({ width: 1280, height: 900 });
  await selectSettingsCategory(page, 'board');
  await page.getByText('清单分组', { exact: true }).click();
  const group = page.getByLabel('分组名称：待办', { exact: true });
  await group.fill('尚未保存的分组名称');
  await selectSettingsCategory(page, 'overview');
  await selectSettingsCategory(page, 'board');
  assert.equal(await group.inputValue(), '尚未保存的分组名称');
  await page.evaluate(() => (location.hash = 'settings-limits'));
  await page.locator('#next-codex-model:focus').waitFor();
  const gated = await context.newPage();
  await gated.route('**/api/settings', async (route) => {
    const response = await route.fetch();
    await route.fulfill({ response, json: { ...(await response.json()), popoutSupported: false } });
  });
  await gated.goto(`${base}/#token=${runtime.token}`);
  await selectSettingsCategory(gated, 'overview');
  await gated.locator('#main-placement button').last().waitFor();
  assert.equal(await gated.locator('#main-placement button').last().isDisabled(), true);
  await gated.close();
  record('统一设置保留配置、宽窄分类、草稿与旧链接、平台限制');
}

async function checkSideChatSwitches(page, desktop, settings, api) {
  await selectSettingsCategory(page, 'overview');
  const actions = page.locator('#settings-side-chat-actions');
  const entries = [
    ['sideChatHandoffEnabled', '带回原主聊天', 'parent'],
    ['sideChatIndependentEnabled', '创建独立聊天', 'independent'],
  ];
  await desktop.evaluate(() => {
    const fixture = document.createElement('aside');
    fixture.id = 'side-reply-settings-fixture';
    fixture.dataset.appShellFocusArea = 'right-panel';
    fixture.innerHTML = `
      <section role="tabpanel" data-tab-id="sidechat:settings-fixture">
        <div class="contents" data-content-search-turn-key="settings-turn">
          <div class="group">
            <h4 class="sr-only" data-conversation-role="assistant">Assistant</h4>
            <p>Fixture side reply</p>
            <div style="display:flex"><button aria-label="Copy">Copy</button><button aria-label="Read aloud"></button><button aria-label="Like"></button></div>
          </div>
        </div>
        <form data-codex-composer-root><div class="ProseMirror" contenteditable="true">Side draft</div></form>
      </section>`;
    document.body.append(fixture);
  });
  const fixture = desktop.locator('#side-reply-settings-fixture');
  const action = (mode) =>
    fixture.locator(`[data-palboo-side-chat="reply"][data-side-action="${mode}"]`);
  const before = await settings();
  try {
    for (const [field, name, mode] of entries) {
      const [otherField, , otherMode] = entries.find(([key]) => key !== field);
      const control = actions.getByRole('switch', { name: `启用${name}`, exact: true });
      await control.waitFor({ state: 'visible' });
      await action(mode).waitFor();
      assert.equal(await control.isChecked(), true);
      assert.equal(before[field], true);
      await control.click();
      await action(mode).waitFor({ state: 'detached', timeout: 5000 });
      assert.equal(await action(otherMode).count(), 1);
      assert.equal(await fixture.getByRole('button', { name: 'Copy' }).count(), 1);
      const saved = await settings();
      assert.equal(saved[field], false);
      assert.equal(saved[otherField], true);
      assert.equal(saved.generationRevision, before.generationRevision);
      await control.focus();
      await control.press('Space');
      await action(mode).waitFor({ timeout: 5000 });
      assert.deepEqual(
        await fixture
          .locator('[data-side-action]')
          .evaluateAll((buttons) => buttons.map((button) => button.dataset.sideAction)),
        ['parent', 'independent'],
      );
      assert.equal((await settings())[field], true);
    }
  } finally {
    await fixture.evaluate((node) => node.remove());
  }
  await page.getByRole('button', { name: '搜索设置' }).click();
  const search = page.getByRole('searchbox', { name: '搜索设置' });
  await search.fill('创建独立聊天');
  await search.press('Enter');
  await page.waitForFunction(
    () => document.activeElement?.id === 'settings-side-chat-independent-enabled',
  );
  const setLanguage = async (language) => {
    const { body } = await api('appearance');
    const response = await api('appearance', { language, expectedRevision: body.revision });
    assert.equal(response.status, 200);
  };
  await setLanguage('en');
  try {
    for (const name of ['Enable Bring to original chat', 'Enable Create independent chat']) {
      await page.getByRole('switch', { name, exact: true }).waitFor();
    }
  } finally {
    await setLanguage('zh-CN');
  }
  await page.getByRole('switch', { name: '启用带回原主聊天', exact: true }).waitFor();
  record('功能开关独立启停两项侧聊操作，即时更新同一回答行并保留原生操作，支持中英文');
}

const suggestions = [
  {
    title: '拆解开发步骤',
    detail: '将桌面显示、配置和模型请求排成可验证的工作顺序。',
    prompt: '请把这个方案拆成按依赖顺序排列的开发任务，并为每项任务给出可观察的验收标准。',
  },
  {
    title: '核对边界与数据',
    detail: '检查任务切换与模型响应之间的上下文一致性。',
    prompt: '请设计一组会话隔离测试，覆盖切换任务、断线重连和过期结果，说明每个测试如何判断通过。',
  },
  {
    title: '完善草稿保护',
    detail: '保留已有文字，让每次输入变化都可以检查。',
    prompt:
      '请具体设计建议填入 Codex 草稿的交互，确保保留已有内容，并覆盖追加前草稿再次变化的情况。',
  },
  {
    title: '检查浮窗交互',
    detail: '逐项验证材质、收放、拖拽、缩放和面板切换。',
    prompt: '请列出浮窗交互的验收步骤，覆盖三种材质、明暗模式、收放动画、拖拽缩放和面板排序。',
  },
];
let apiMode = 'ok';
let modelDelay = 80;
let modelGate;
let lastBody;
const calls = [];
const fixture = createServer(async (req, res) => {
  if (req.url === '/fixture') {
    res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
    res.end(
      readFileSync(join(root, 'tests/host-fixture.html'), 'utf8').replace(
        '</body>',
        `<script>
      window.electronBridge = {
        sendMessageFromView(message) {
          if (message.request?.method !== 'model/list') return;
          queueMicrotask(() => window.dispatchEvent(new MessageEvent('message', {
            data: {type:'mcp-response',hostId:'local',message:{id:message.request.id,result:{data:
              ['fixture-model','second-model','terms-model'].map(model=>({model,displayName:model,supportedReasoningEfforts:['low']}))
            }}}
          })));
        }
      };
    </script></body>`,
      ),
    );
    return;
  }
  if (req.url === '/fake-codex' && req.method === 'POST') {
    const chunks = [];
    for await (const chunk of req) chunks.push(chunk);
    const body = Object.fromEntries(new URLSearchParams(Buffer.concat(chunks).toString()));
    lastBody = body;
    const mode = apiMode;
    const schema = JSON.parse(body.schema);
    calls.push({ model: body.model, mode, input: body.input });
    await modelGate;
    await delay(modelDelay);
    if (mode === 'http') {
      res.writeHead(503);
      res.end('fixture unavailable');
      return;
    }
    const text =
      mode === 'bad'
        ? 'not JSON'
        : mode === 'truncated'
          ? '{"ok":'
          : JSON.stringify(
              schema.properties.ok
                ? { ok: true }
                : schema.properties.prompt
                  ? { prompt: '已优化合成草稿' }
                  : schema.properties.candidates
                    ? { candidates: [] }
                    : { suggestions: suggestions.slice(0, schema.properties.suggestions.maxItems) },
            );
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(text);
    return;
  }
  res.writeHead(404);
  res.end();
});
await new Promise((resolve) => fixture.listen(0, '127.0.0.1', resolve));
const fixturePort = fixture.address().port;
const executablePath = process.env.PALBOO_CHROME_BIN || undefined;
let chromeServer, browser;
let failed = false;
let service;
let serviceLog = '';
let runtime;
let desktop;
let page;
let settingsReload;
let reloadNavProbes;
const errors = [];
try {
  chromeServer = await chromium.launchServer({
    host: '127.0.0.1',
    executablePath,
    headless: true,
    args: fixtureDebugArgs,
  });
  browser = await chromium.connect(chromeServer.wsEndpoint());
  const context = await browser.newContext({
    locale: 'zh-CN',
    viewport: { width: 1320, height: 1000 },
    colorScheme: 'light',
    permissions: ['clipboard-read', 'clipboard-write'],
  });
  desktop = await context.newPage();
  desktop.on('pageerror', (error) => errors.push(`desktop: ${error.message}`));
  await desktop.goto(`http://127.0.0.1:${fixturePort}/fixture`);
  const debugPort = fixtureDebugPort(chromeServer);
  writeFileSync(join(dataDir, 'panel.json'), JSON.stringify({ language: 'zh-CN' }));
  const fakeCodex = join(dataDir, 'fake-codex');
  writeFileSync(
    fakeCodex,
    `#!/bin/sh
[ "$1" = exec ] || exit 50
while [ "$#" -gt 0 ]; do
  case "$1" in
    --model) shift; model="$1" ;;
    --output-schema) shift; schema="$1" ;;
    --output-last-message) shift; output="$1" ;;
  esac
  shift
done
[ -n "$model" ] && [ -n "$output" ] && [ -f "$schema" ] || exit 51
exec /usr/bin/curl --noproxy '*' --fail --silent --data-urlencode 'input@-' \
  --data-urlencode "schema@$schema" --data-urlencode "model=$model" -o "$output" \
  'http://127.0.0.1:${fixturePort}/fake-codex'
`,
    { mode: 0o700 },
  );
  writeFileSync(
    join(dataDir, 'config.json'),
    JSON.stringify({
      ...(featureModelsOnly ? { provider: 'api' } : { codexModel: 'fixture-model' }),
      stepwise: { maxInputChars: 12000 },
      codexBin: fakeCodex,
      unrelatedOption: { keep: true },
    }),
  );
  // 此夹具只模拟建议生成；术语语义识别由独立用例覆盖，不混入模型请求计数。
  writeFileSync(
    join(dataDir, 'terminology-settings.json'),
    JSON.stringify({ enabled: false, semantic: false }),
  );
  writeFileSync(join(dataDir, 'secrets.json'), JSON.stringify({ apiKey: 'fixture-key' }), {
    mode: 0o600,
  });
  if (settingsOnly) {
    writeFileSync(
      join(dataDir, 'features.json'),
      JSON.stringify({
        main: { placement: 'sidebar' },
        features: { model: { placement: 'sidebar', open: false } },
      }),
    );
  }
  const codexHome = join(dataDir, 'codex-home');
  mkdirSync(join(codexHome, 'palboo'), { recursive: true });
  writeFileSync(join(codexHome, 'palboo/delegation.json'), 'false');
  const env = {
    ...process.env,
    CODEX_HOME: codexHome,
    PALBOO_LAUNCHER_HOME: join(dataDir, 'launcher'),
    PALBOO_PANEL_TEST: settingsOnly ? '1' : 'legacy',
  };
  for (const key of ['PALBOO_PROVIDER', 'PALBOO_MODEL', 'PALBOO_BASE_URL', 'PALBOO_API_KEY'])
    delete env[key];
  service = spawn(
    binary,
    ['--data-dir', dataDir, 'serve', '--port', '0', '--cdp', String(debugPort), '--allow-fixture'],
    { cwd: tmpdir(), env, stdio: ['ignore', 'pipe', 'pipe'] },
  );
  for (const stream of [service.stdout, service.stderr])
    stream.on('data', (chunk) => {
      serviceLog = (serviceLog + chunk).slice(-8000);
    });
  await waitFor(
    () => existsSync(join(dataDir, 'runtime.json')),
    'Service did not create runtime file',
  );
  runtime = JSON.parse(readFileSync(join(dataDir, 'runtime.json')));
  const base = `http://127.0.0.1:${runtime.port}`;
  const api = async (path, body) => {
    const response = await fetch(`${base}/api/${path}`, {
      method: body === undefined ? 'GET' : 'POST',
      headers: { Authorization: `Bearer ${runtime.token}`, 'Content-Type': 'application/json' },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    return { status: response.status, body: await response.json() };
  };
  const settings = async () => (await api('settings')).body;
  const patch = async (body) => {
    const result = await api('settings', body);
    assert.equal(result.status, 200, JSON.stringify(result.body));
    return result.body;
  };
  const panelState = () =>
    desktop.evaluate(() => {
      const p = window.__companionFloatingPanel;
      return p
        ? {
            active: p.state.runtimeActive,
            open: p.state.open,
            transitioning:
              !!p.state.morphAnimation || !!p.state.viewTransitioning || !!p.state.faceClickTimer,
            tab: p.state.workbenchSettings
              ? 'settings'
              : document
                  .querySelector('.csw-workbench[data-composition=focus] [data-pane]:not([hidden])')
                  ?.getAttribute('data-pane') || p.state.activeTab,
            outline: p.state.outlineItems.map((item) => ({ text: item.text, id: item.id })),
            count: p.state.prompts.length,
            status: p.state.bridgeStatus,
            error: p.state.bridgeError,
            mode: p.state.settings?.generationMode,
            material: p.state.material,
            theme: p.state.theme,
            order: p.state.viewOrder,
            clickMode: p.state.promptClickMode,
          }
        : null;
    });
  const settle = () =>
    waitFor(async () => {
      const p = await panelState();
      return p && !p.transitioning;
    }, 'Floating panel transition did not settle');
  const switchView = async (tab) => {
    await showWorkbenchView(desktop, tab);
    await settle();
  };
  const generate = async () => {
    // Feature toggles can select another workbench tab without changing the legacy activeTab.
    await switchView('next');
    await desktop.locator('.csw-workbench').hover();
    await desktop.locator('[data-companion-stepwise-root] [data-refresh="next"]').click();
    await waitFor(
      async () => (await panelState()).status === 'ok',
      'Desktop generation did not complete',
    );
    await settle();
  };

  await waitFor(async () => (await panelState())?.active, 'Desktop floating runtime did not start');
  if (!featureModelsOnly && !sideChatSettingsOnly && !popoutOnly && !nativePopout) {
    const archiveSettings = await context.newPage();
    archiveSettings.on('pageerror', (error) => errors.push(`archive settings: ${error.message}`));
    try {
      await archiveSettings.goto(`${base}/#token=${runtime.token}`);
      await checkChatArchiveSettings(desktop, archiveSettings);
      record('聊天归档从设置读取四个来源，缺失任一来源时停止，恢复后可保护预览并取消');
    } finally {
      await archiveSettings.close();
    }
  }
  if (featureModelsOnly) {
    const choices = [
      ['next', 'nextCodexModel', 'fixture-model'],
      ['prompt-enhancement', 'promptCodexModel', 'second-model'],
      ['terminology', 'terminologyCodexModel', 'terms-model'],
    ];
    const selected = [null, null, null];
    page = await context.newPage();
    page.on('pageerror', (error) => errors.push(error.message));
    let reads = 0;
    page.on('request', (request) => {
      if (new URL(request.url()).pathname === '/api/settings/models') reads++;
    });
    await page.goto(`${base}/#token=${runtime.token}`);
    const selections = async () => {
      const value = await settings();
      return choices.map(([, field]) => value[field]);
    };
    assert.deepEqual(await selections(), selected);
    assert.equal(reads, 0);
    for (const [index, [feature, , id]] of choices.entries()) {
      await page.setViewportSize({ width: index === 1 ? 360 : 1280, height: 900 });
      await selectSettingsCategory(page, feature);
      const model = page.locator(`#${feature}-codex-model`);
      const button = page.locator('main .settings-connection-test:visible');
      await model.locator(`option[value="model:${id}"]`).waitFor({ state: 'attached' });
      assert.equal(reads, index + 1);
      assert.equal(await model.inputValue(), 'pending');
      assert.ok(await button.isDisabled());
      await model.selectOption('model:' + id);
      selected[index] = id;
      await waitFor(async () => (await selections())[index] === id, `${feature} did not save`);
      assert.deepEqual(await selections(), selected);
      for (const [pending] of choices.filter((_, other) => selected[other] === null)) {
        const before = calls.length;
        assert.match(
          (await api('settings/test', { feature: pending })).body.message,
          /旧自定义 API/,
        );
        assert.equal(calls.length, before);
      }
      const before = calls.length;
      await button.click();
      await page
        .locator(`#${feature}-codex-model-feedback`)
        .filter({ hasText: /^连接成功 · [\d.]+ 秒$/ })
        .waitFor();
      assert.equal(calls.length, before + 1);
      assert.equal(calls.at(-1).model, id);
      assert.equal(calls.at(-1).input, 'Return the JSON object {"ok":true}.');
      const viewport = page.viewportSize();
      const selectBox = await model.boundingBox();
      const testBox = await button.boundingBox();
      assert.ok(selectBox.x >= 0 && selectBox.x + selectBox.width <= viewport.width + 1);
      assert.ok(testBox.x >= 0 && testBox.x + testBox.width <= viewport.width + 1);
      assert.ok(testBox.y >= selectBox.y + selectBox.height);
      assert.equal(reads, index + 1);
    }
    await page.evaluate(() => (location.hash = 'settings-limits/%74imeout'));
    await page.locator('#next-codex-model:focus').waitFor();
    assert.equal(
      await page.locator('#settings-model,#context-scope,#max-input,#timeout').count(),
      0,
    );
    assert.equal(await page.getByRole('button', { name: '读取 Codex 模型目录' }).count(), 0);
    assert.equal(JSON.parse(readFileSync(join(dataDir, 'secrets.json'))).apiKey, 'fixture-key');
    assert.equal(statSync(join(dataDir, 'secrets.json')).mode & 0o777, 0o600);
    record('三功能自动取目录、独立保存与连接测试；旧 API 逐项授权；360px 和 1280px 布局与旧链接');
    await page.reload();
    await page.locator('#next-codex-model').waitFor();
    assert.deepEqual(await selections(), selected);

    const draft = '合成草稿：只发送这一段';
    const reply = await desktop.evaluate(async (text) => {
      // Simulate a verified composer target. The request still crosses the real host bridge.
      window.__palbooPromptEnhancer ??= {};
      window.__palbooPromptEnhancer.verify = (id) => id === 'fixture-enhance';
      return window.__companionDesktopRequest('/prompt/enhance', {
        requestId: 'fixture-enhance',
        text,
      });
    }, draft);
    assert.equal(reply.prompt, '已优化合成草稿', JSON.stringify(reply));
    assert.equal(calls.at(-1).model, 'second-model');
    assert.deepEqual(JSON.parse(calls.at(-1).input), { draft });

    writeFileSync(
      join(dataDir, 'terminology-settings.json'),
      JSON.stringify({ enabled: true, semantic: true }),
    );
    const terms = await desktop.evaluate(async () => {
      window.__palbooTerminology ??= {};
      window.__palbooTerminology.verify = (id) => id === 'fixture-terms';
      return window.__companionDesktopRequest('/terminology/analyze', {
        requestId: 'fixture-terms',
        question: '合成术语问题',
        answer: '合成术语解释',
        title: '合成对话',
      });
    });
    assert.deepEqual(terms.matches, [], JSON.stringify(terms));
    assert.equal(calls.at(-1).model, 'terms-model');
    assert.deepEqual(JSON.parse(calls.at(-1).input), {
      question: '合成术语问题',
      answer: '合成术语解释',
      title: '合成对话',
    });
    record('真实后台提示增强只发送草稿；术语按需使用自己的模型，合成结果为空且不访问外部资料');

    const fullQuestion = '问题开头' + '问🦀'.repeat(35000) + '问题结尾';
    const fullAnswer = '回答开头' + '答🦀'.repeat(45000) + '回答结尾';
    await desktop.evaluate(
      ({ question, answer }) => {
        document.querySelector('.user-bubble').textContent = question;
        document.querySelector('#answer').textContent = answer;
      },
      { question: fullQuestion, answer: fullAnswer },
    );
    assert.equal((await settings()).maxInputChars, 12000);
    await workspaceAction(desktop, 'show');
    await settle();
    await generate();
    assert.equal(calls.at(-1).model, 'fixture-model');
    const exchange = JSON.parse(calls.at(-1).input).exchange;
    assert.equal(exchange.userQuestion, fullQuestion);
    assert.equal(exchange.assistantAnswer, fullAnswer);
    assert.equal(exchange.truncated, false);
    record('旧 12000 字配置下，超过 16 万码点的最近一问一答仍完整交给下一步建议的模型');

    assert.deepEqual(errors, []);
    writeFileSync(
      join(output, 'e2e-report.json'),
      JSON.stringify({ artifact, reports, pageErrors: errors }, null, 2),
    );
  } else if (sideChatSettingsOnly) {
    page = await context.newPage();
    page.on('pageerror', (error) => errors.push(`settings: ${error.message}`));
    await page.goto(`${base}/#token=${runtime.token}`);
    await checkSideChatSwitches(page, desktop, settings, api);
    assert.deepEqual(errors, []);
    writeFileSync(
      join(output, 'e2e-report.json'),
      JSON.stringify(
        { artifact, scope: 'side-chat-settings', reports, pageErrors: errors },
        null,
        2,
      ),
    );
  } else if (settingsOnly) {
    page = await checkSettingsHandoff(desktop, context, base, runtime.token, api);
    record('设置页首次打开、原地重开与返回时按需读取侧栏和正文排版，保留当前子页和草稿');
    page.on('pageerror', (error) => errors.push(`settings: ${error.message}`));
    await selectSettingsCategory(page, 'general');
    const mode = page.getByRole('switch', { name: '高级设置', exact: true });
    await mode.waitFor();
    assert.equal(await mode.isChecked(), false);
    const ordinaryAppearance = (await api('state')).body;
    assert.equal(ordinaryAppearance.effectiveLifecyclePreview.material, 'frosted');
    assert.equal(ordinaryAppearance.effectiveLifecyclePreview.display, 'popup');
    const surfaces = (await api('surfaces', { op: 'state' })).body;
    for (const placement of ['sidebar', 'overlay', 'desktop', 'edge']) {
      assert.deepEqual(surfaces.effectiveThemes[placement], {
        theme: 'black',
        liquidVariant: 'regular',
      });
    }
    await mode.click();
    await page.locator('.settings-app[data-settings-advanced="true"]').waitFor();
    await page.locator('#startup-mode').waitFor();
    assert.deepEqual(
      (await api('surfaces', { op: 'state' })).body.effectiveThemes,
      surfaces.preferences.themes,
    );
    assert.deepEqual(
      (await api('state')).body.effectiveLifecyclePreview,
      ordinaryAppearance.effectiveLifecyclePreview,
    );
    record('首次使用四种窗口默认纯黑，启停提示默认磨砂，切换设置模式沿用同一份偏好');
    await checkSettingsNavigation(page, context, base, runtime);
    await checkSideChatSwitches(page, desktop, settings, api);
    const nav = page.getByRole('navigation', { name: '设置分类' });
    const featureFlags = async () => {
      const value = await settings();
      return {
        outline: value.answerOutlineEnabled,
        next: value.enabled,
        board: value.taskBoardEnabled,
        model: value.modelControlEnabled,
      };
    };
    for (const [id, name] of [
      ['outline', '回答大纲'],
      ['next', '下一步建议'],
      ['board', '任务清单'],
      ['model', '模型切换'],
    ]) {
      await nav.getByRole('link', { name: '总览', exact: true }).click();
      const control = page.getByRole('switch', { name: `启用${name}`, exact: true });
      await waitFor(() => control.isEnabled(), `${name} switch unavailable`);
      if (!(await featureFlags())[id]) {
        await control.click();
        await waitFor(async () => (await featureFlags())[id], `${name} did not enable`);
      }
      // Enabling a feature can begin its handoff between the state read and reveal.
      await waitFor(async () => {
        const entry = (await api('features', { op: 'state' })).body.features.find(
          (e) => e.id === id,
        );
        if (entry?.pending) return true;
        const result = await api('features', { op: 'reveal', id });
        if (result.body.message === '功能正在交接') return false;
        assert.equal(result.status, 200, `${name}: ${JSON.stringify(result.body)}`);
        return true;
      }, `${name} reveal did not settle`);
      await waitFor(
        async () =>
          (await api('features', { op: 'state' })).body.features.some(
            (e) => e.id === id && e.open && !e.pending,
          ),
        `${name} did not appear`,
      );
      const before = await featureFlags();
      const tasks = (await api('tasks/state')).body.store;
      await control.click();
      await waitFor(async () => !(await featureFlags())[id], `${name} did not disable`);
      assert.deepEqual(
        await featureFlags(),
        { ...before, [id]: false },
        `${name} must not change other switches`,
      );
      await waitFor(
        async () =>
          (await api('features', { op: 'state' })).body.features.every(
            (e) => e.id !== id || (!e.open && !e.pending),
          ),
        `${name} left an open entry`,
      );
      const afterTasks = (await api('tasks/state')).body.store;
      assert.deepEqual(afterTasks.tasks, tasks.tasks);
      assert.equal(afterTasks.syncEnabled, tasks.syncEnabled);
      await control.click();
      await waitFor(async () => (await featureFlags())[id], `${name} did not re-enable`);
      await waitFor(
        async () =>
          (await api('features', { op: 'state' })).body.features.some(
            (e) => e.id === id && e.open && !e.pending,
          ),
        `${name} did not return`,
      );
    }
    const limit = page.getByLabel('请求超时（秒）', { exact: true });
    const openLimit = async () => {
      await page.evaluate(() => (location.hash = '#settings-next/max-output'));
      await limit.waitFor();
    };
    await openLimit();
    await limit.fill('0');
    await nav.getByRole('link', { name: '总览', exact: true }).click();
    await limit.waitFor({ state: 'hidden' });
    await page.getByRole('switch', { name: '启用回答大纲', exact: true }).click();
    await waitFor(
      async () => !(await settings()).answerOutlineEnabled,
      'outline disable blocked by unrelated draft',
    );
    await openLimit();
    assert.equal(
      await limit.inputValue(),
      '0',
      'invalid draft must survive the independent toggle',
    );
    await limit.fill(String((await settings()).timeoutMs / 1000));
    await limit.blur();
    await nav.getByRole('link', { name: '总览', exact: true }).click();
    await limit.waitFor({ state: 'hidden' });
    await page.getByRole('switch', { name: '启用回答大纲', exact: true }).click();
    await waitFor(async () => (await settings()).answerOutlineEnabled, 'outline did not restore');
    await waitFor(async () => {
      const { features } = (await api('features', { op: 'state' })).body;
      return (
        features.every((e) => !e.pending) && features.some((e) => e.id === 'outline' && e.open)
      );
    }, 'outline reopen did not settle');
    record('四功能独立启停、原位置恢复、看板数据与同步保留、开关不提交无效草稿');
    await page.getByRole('link', { name: '总览', exact: true }).click();
    const before = (await api('features', { op: 'state' })).body;
    for (const axis of ['vertical', 'horizontal', 'tabs']) {
      await page.getByLabel('主界面布局', { exact: true }).selectOption(axis);
      await waitFor(async () => {
        const layout = (await api('features', { op: 'state' })).body.layouts.sidebar;
        return axis === 'tabs' ? layout?.groups.length === 1 : layout?.axis === axis;
      }, `layout ${axis} did not save`);
    }
    const membership = (features) =>
      features.map(({ id, placement, returnPlacement, open, size }) => ({
        id,
        placement,
        returnPlacement,
        open,
        size,
      }));
    assert.deepEqual(
      membership((await api('features', { op: 'state' })).body.features),
      membership(before.features),
    );
    for (const [href, target] of [
      ['#settings-fonts', 'typography-surface'],
      ['#settings-appearance', 'appearance-placement'],
      ['#settings-launcher', 'main-placement'],
      ['#settings-surfaces/main-layout', 'main-layout'],
      ['#settings-surfaces/theme-edge', 'theme-edge'],
      ['#settings-surfaces/edge-keep-open', 'edge-keep-open'],
      ['#settings-next/suggestion-click', 'suggestion-click'],
      ['#settings-board/board-groups', 'board-groups'],
    ]) {
      await page.evaluate((hash) => (location.hash = hash), href);
      await page.waitForFunction((id) => document.activeElement?.id === id, target);
      assert.equal(await page.locator(`#${target}`).isVisible(), true);
    }
    await page.emulateMedia({ colorScheme: 'dark' });
    await page.setViewportSize({ width: 390, height: 900 });
    await selectSettingsCategory(page, 'overview');
    assert.equal(
      await page.evaluate(() => document.documentElement.scrollWidth > innerWidth),
      false,
    );
    await page.screenshot({ path: join(output, 'settings-detail-dark.png'), fullPage: true });
    assert.deepEqual(errors, []);
    record('跨页草稿保留、旧深链接；真实 Rust 服务布局保存与深色设置页面');
    writeFileSync(
      join(output, 'e2e-report.json'),
      JSON.stringify({ artifact, scope: 'settings', reports, pageErrors: errors }, null, 2),
    );
  } else if (nativePopout) {
    await desktop.evaluate(() => window.__companionFloatingPanel.setOpen(true));
    await settle();
    await checkNativePopout({
      desktop,
      api,
      base,
      runtime,
      binary,
      dataDir,
      output,
      record,
      waitFor,
    });
    assert.deepEqual(errors, []);
    writeFileSync(
      join(output, 'e2e-report.json'),
      JSON.stringify({ artifact, scope: 'native-popout', reports, pageErrors: errors }, null, 2),
    );
  } else if (popoutOnly) {
    await desktop.evaluate(() => window.__companionFloatingPanel.setOpen(true));
    await settle();
    await checkPopout({
      browser,
      desktop,
      api,
      base,
      runtime,
      dataDir,
      output,
      errors,
      record,
      waitFor,
      delay,
      generate,
      suggestions,
    });
    assert.deepEqual(errors, []);
    writeFileSync(
      join(output, 'e2e-report.json'),
      JSON.stringify(
        { artifact, scope: 'popout', passed: reports.length, reports, pageErrors: errors },
        null,
        2,
      ),
    );
    console.log(`All ${reports.length} popout checks passed`);
  } else {
    await waitFor(
      async () => (await panelState())?.outline.length > 2,
      'Desktop outline did not populate',
    );
    assert.equal(await desktop.locator('[data-companion-stepwise-root]').count(), 1);
    assert.equal(await desktop.evaluate(() => typeof window.__codexStepwisePanel), 'undefined');
    assert.equal(calls.length, 0);
    await waitFor(
      async () =>
        (await api('state')).body.desktop.headings === (await panelState()).outline.length,
      'Backend summary did not follow capsule outline',
    );
    const publicState = (await api('state')).body;
    assert.equal(publicState.connection.status, 'connected');
    const panelIdentity = await desktop.evaluate(() => window.__companionFloatingPanel.instanceId);
    await Promise.all(
      [1, 2].map(() =>
        api('connect', {
          endpoint: publicState.connection.endpoint,
          targetId: publicState.connection.targetId,
        }),
      ),
    );
    assert.equal(
      await desktop.evaluate(() => window.__companionFloatingPanel.instanceId),
      panelIdentity,
      'concurrent connects to the live target must reuse its existing panel',
    );
    assert.equal(publicState.snapshot, undefined);
    assert.equal(publicState.desktop.hasAnswer, true);
    assert.equal(publicState.desktop.headings, (await panelState()).outline.length);
    assert.ok(!JSON.stringify(publicState).includes('把想法变成'));
    record('独立桌面注入、无重复实例、配置网页不接收聊天正文');

    const systemMajor = Number(
      spawnSync('sw_vers', ['-productVersion'], { encoding: 'utf8' }).stdout.trim().split('.')[0],
    );
    assert.equal((await settings()).popoutSupported, systemMajor >= 15);
    const gated = await desktop.evaluate(() => {
      const panel = window.__companionFloatingPanel;
      const settings = panel.state.settings;
      const results = [];
      for (const supported of [false, undefined, true]) {
        settings.popoutSupported = supported;
        panel.renderFloat();
        const button = document.querySelector('[data-action="detach"]');
        results.push({ disabled: button.disabled, label: button.getAttribute('aria-label') });
        if (!supported) {
          // Even a synthetic click cannot bypass the capability check.
          button.dispatchEvent(new MouseEvent('click'));
          const face = document.querySelector('.csw-head-face');
          face.dispatchEvent(new MouseEvent('click', { detail: 1 }));
          face.dispatchEvent(new MouseEvent('click', { detail: 2 }));
          if (panel.state.detachPending) throw new Error('Unsupported detach was dispatched');
        }
      }
      return results;
    });
    assert.deepEqual(
      gated.map((item) => item.disabled),
      [true, true, false],
    );
    assert.match(gated[0].label, /macOS 15/);
    record('内嵌弹出入口按后台能力禁用，缺失能力默认禁用且点击不能绕过');

    // Replacing the bundle must invalidate the old instance, pending callbacks and DOM together.
    const priorInstance = await desktop.evaluate(() => {
      window.__testPriorPanel = window.__companionFloatingPanel;
      return window.__testPriorPanel.instanceId;
    });
    const reinjectedScript = await (await fetch(`${base}/panel.js`)).text();
    await desktop.evaluate((script) => (0, eval)(script), reinjectedScript);
    await waitFor(async () => (await panelState())?.active, 'Reinjected runtime did not start');
    assert.notEqual(
      await desktop.evaluate(() => window.__companionFloatingPanel.instanceId),
      priorInstance,
    );
    assert.equal(await desktop.evaluate(() => window.__testPriorPanel.state.destroyed), true);
    assert.equal(await desktop.locator('[data-companion-stepwise-root]').count(), 1);
    assert.equal(await desktop.evaluate(() => typeof window.__codexCompanion_v1), 'undefined');
    const answerMarkup = await desktop.locator('#answer').innerHTML();
    await desktop.locator('#answer').evaluate((node) => {
      node.textContent = '';
    });
    await waitFor(
      async () => !(await api('state')).body.desktop.hasAnswer,
      'Empty answer left stale backend status',
    );
    await desktop.locator('#answer').evaluate((node, html) => {
      node.innerHTML = html;
    }, answerMarkup);
    await waitFor(
      async () => (await api('state')).body.desktop.hasAnswer,
      'Restored answer status did not recover',
    );
    record('模块重新注入销毁旧实例，后台只复用胶囊的回答识别与计数');

    assert.equal(await desktop.locator('[data-palboo-launcher]').count(), 0);
    await workspaceAction(desktop, 'show');
    await settle();
    assert.equal((await panelState()).open, true);
    assert.equal(await desktop.locator('.csw-panel').getAttribute('aria-hidden'), 'false');
    await generate();
    assert.equal((await panelState()).count, 4);
    assert.equal(calls.length, 1);
    const requestTrace = await desktop.evaluate(
      () =>
        window.__companionFloatingPanel
          .diagnostics()
          .find((item) => item.event === 'request:started')?.details,
    );
    assert.deepEqual(Object.keys(requestTrace).sort(), ['epoch', 'id', 'runtime', 'trigger']);
    for (const key of ['id', 'epoch', 'runtime'])
      assert.ok(Number.isInteger(requestTrace[key]) && requestTrace[key] >= 0);
    assert.equal(requestTrace.trigger, 'user');
    assert.ok(
      !(await desktop.evaluate(() =>
        JSON.stringify(window.__companionFloatingPanel.state.settings).includes('fixture-key'),
      )),
    );
    record('桌面按钮经 CDP binding 调用独立模型，密钥不进入 renderer');

    await desktop.locator('.csw-row[data-index="1"]').hover();
    await waitFor(
      async () =>
        (await desktop.locator('.csw-prompt-preview').getAttribute('data-preview-index')) === '1',
      'Hovered suggestion preview did not update',
    );
    await desktop.locator('.csw-row[data-index="0"]').click();
    const composer = desktop.getByRole('textbox', { name: '测试草稿' });
    await waitFor(
      async () => (await composer.textContent()) === suggestions[0].prompt,
      'Suggestion did not fill editor',
    );
    assert.equal(await desktop.evaluate(() => window.submitCount), 0);
    record('建议完整预览与默认仅填入');

    // Both feature switches preserve the other controller's state and pending work.
    const stableSuggestions = await desktop.evaluate(() => {
      const p = window.__companionFloatingPanel;
      return {
        prompts: p.state.prompts,
        epoch: p.state.stepwiseEpoch,
        token: p.exportPanelState().promptToken,
      };
    });
    const initialGenerationRevision = (await settings()).generationRevision;
    await patch({ answerOutlineEnabled: false });
    await waitFor(
      async () =>
        !(await desktop.evaluate(
          () => window.__companionFloatingPanel.state.settings.answerOutlineEnabled,
        )),
      'Outline setting did not reach host',
    );
    assert.deepEqual(
      await desktop.evaluate(() => {
        const p = window.__companionFloatingPanel;
        return {
          prompts: p.state.prompts,
          epoch: p.state.stepwiseEpoch,
          token: p.exportPanelState().promptToken,
        };
      }),
      stableSuggestions,
    );
    assert.equal((await settings()).generationRevision, initialGenerationRevision);
    await patch({ answerOutlineEnabled: true });
    await waitFor(
      async () => (await panelState()).outline.length > 2,
      'Outline did not recover independently',
    );
    await switchView('next');
    await desktop.evaluate(() => {
      const panel = window.__companionFloatingPanel;
      const verify = panel.verifyRequest;
      window.stageChecks = 0;
      panel.verifyRequest = (...args) => {
        window.stageChecks++;
        return verify(...args);
      };
    });
    const delayedModel = Promise.withResolvers();
    modelGate = delayedModel.promise;
    const independentRequest = calls.length;
    try {
      await desktop.locator('[data-refresh="next"]').click();
      await waitFor(
        () => calls.length > independentRequest,
        'Independent delayed request did not start',
      );
      const stageChecks = await desktop.evaluate(() => window.stageChecks);
      assert.ok(stageChecks > 0, 'the model stage verifies its source');
      await delay(10_000);
      assert.equal(
        await desktop.evaluate(() => window.stageChecks),
        stageChecks,
        'no periodic verification during ten seconds of generation',
      );
      await patch({ answerOutlineEnabled: false });
    } finally {
      modelGate = undefined;
      delayedModel.resolve();
    }
    await waitFor(
      async () => (await panelState()).status === 'ok',
      'Outline toggle cancelled Stepwise generation',
    );
    assert.equal((await panelState()).count, 4);
    assert.equal(calls.length, independentRequest + 1);
    await patch({ answerOutlineEnabled: true });
    await waitFor(async () => (await panelState()).outline.length > 2, 'Outline did not restore');
    const changedToken = await desktop.evaluate(
      () => window.__companionFloatingPanel.exportPanelState().promptToken,
    );
    await patch({ maxItems: 3 });
    await waitFor(
      async () =>
        (await desktop.evaluate(
          () => window.__companionFloatingPanel.exportPanelState().promptToken,
        )) !== changedToken,
      'Projection generation token stayed stale',
    );
    await patch({ maxItems: 4 });
    await generate();
    record('大纲开关保留建议和生成中请求；生成参数更新投影身份');
    const idleScans = await desktop.evaluate(() => {
      const p = window.__companionFloatingPanel;
      const before = p.state.scans;
      for (let i = 0; i < 30; i++) {
        p.exportPanelState();
        p.desktopStatus();
      }
      return p.state.scans - before;
    });
    assert.equal(idleScans, 0, 'Reading projections must not rescan the host');
    record('连续读取 30 次投影和状态没有触发正文重扫');

    await composer.fill('保留现有草稿');
    let appendDialogs = 0;
    const unexpectedDialog = (dialog) => {
      appendDialogs++;
      void dialog.dismiss();
    };
    desktop.on('dialog', unexpectedDialog);
    await desktop.locator('.csw-row[data-index="1"]').click();
    await waitFor(
      async () => (await composer.innerText()) === '保留现有草稿\n' + suggestions[1].prompt,
      'Draft was not appended directly',
    );
    await desktop.evaluate(() => {
      const e = document.querySelector('[data-codex-composer]');
      e.innerHTML = '<p>第一行</p><p>第二行</p>';
      e.dispatchEvent(new InputEvent('input', { bubbles: true }));
    });
    const existingParagraphs = await composer.innerText();
    await desktop.locator('.csw-row[data-index="1"]').click();
    await waitFor(
      async () => (await composer.innerText()).includes(suggestions[1].prompt),
      'Append did not complete',
    );
    assert.ok((await composer.innerText()).startsWith(existingParagraphs));
    assert.equal(await composer.locator('p').first().textContent(), '第一行');
    assert.equal(await desktop.evaluate(() => window.submitCount), 0);
    assert.equal(appendDialogs, 0);
    desktop.off('dialog', unexpectedDialog);
    record('已有草稿直接追加、不发送且保留多段文本');
    await composer.fill('');

    await switchView('outline');
    const outlineButtons = desktop.locator('.csw-outline-row');
    if ((await outlineButtons.count()) === 0) throw new Error('Outline buttons missing');
    // Observe the real transient highlight before clicking: a delayed CDP reply
    // must not make an already completed flash look like a missing highlight.
    await desktop.evaluate(() => {
      window.outlineFlashObserved = false;
      window.outlineFlashObserver = new MutationObserver(() => {
        const target = document.querySelector('.companion-stepwise-outline-target-flash');
        if (target?.getBoundingClientRect().height) window.outlineFlashObserved = true;
      });
      window.outlineFlashObserver.observe(document.body, { attributes: true, subtree: true });
    });
    await outlineButtons.nth(1).click();
    await desktop.waitForFunction(() => window.outlineFlashObserved);
    await desktop.evaluate(() => window.outlineFlashObserver.disconnect());
    assert.ok(!(await panelState()).outline.some((item) => item.text.includes('代码中的')));
    record('原有大纲解析、去重、定位与原文高亮');

    await switchView('settings');
    const fontBefore = await desktop.evaluate(
      () => window.__companionFloatingPanel.state.fontOffset,
    );
    await desktop.getByRole('button', { name: '增大字体', exact: true }).click();
    assert.notEqual(
      await desktop.evaluate(() => window.__companionFloatingPanel.state.fontOffset),
      fontBefore,
    );
    await desktop.locator('[data-action="label-only"]').selectOption('true');
    assert.equal(
      await desktop.evaluate(() => window.__companionFloatingPanel.state.labelOnly),
      true,
    );
    await desktop.getByRole('button', { name: '减小字体', exact: true }).click();
    await desktop.locator('[data-action="label-only"]').selectOption('false');
    const materials = [];
    for (let i = 0; i < 3; i++) {
      materials.push((await panelState()).material);
      assert.equal(
        await desktop.locator('.csw-rim').evaluate((el) => getComputedStyle(el).display),
        'block',
        'Embedded materials keep a soft depth cue',
      );
      await desktop
        .locator('[data-action="material"]')
        .selectOption(['matte', 'native-glass', 'frosted'][i]);
    }
    assert.deepEqual(new Set(materials), new Set(['frosted', 'matte', 'native-glass']));
    record('三种材质轮换、字号及标题摘要切换');
    await desktop.evaluate(() => window.__companionFloatingPanel.setMaterial('native-glass'));
    assert.equal(
      await desktop.locator('.csw-popover').getAttribute('data-effective-material'),
      'frosted',
    );
    const embeddedGlass = await waitFor(
      () =>
        desktop.evaluate(() => {
          const status = window.__palbooGlassLab?.status?.();
          if (!status) return null;
          const reduced = matchMedia('(prefers-reduced-transparency: reduce)').matches;
          if (!reduced && !['ready', 'error'].includes(status.phase)) return null;
          return {
            phase: status.phase,
            reduced,
            supported:
              /Chrome|Chromium|Edg/.test(navigator.userAgent) &&
              CSS.supports('backdrop-filter', 'url(#x)'),
          };
        }),
      'Embedded liquid capability did not settle in the release build',
    );
    if (embeddedGlass.reduced) {
      assert.equal(embeddedGlass.phase, 'idle');
      assert.equal(await desktop.locator('feDisplacementMap').count(), 0);
    } else if (embeddedGlass.supported) {
      assert.equal(embeddedGlass.phase, 'ready');
      assert.equal(await desktop.locator('feDisplacementMap').count(), 1);
      assert.equal(
        await desktop.locator('[data-companion-stepwise-root]').getAttribute('data-glass-backend'),
        'svg',
      );
    } else {
      assert.equal(embeddedGlass.phase, 'error');
      assert.equal(await desktop.locator('feDisplacementMap').count(), 0);
    }
    assert.equal(
      await desktop.locator('[data-action=material] option:checked').textContent(),
      '液态',
    );
    assert.equal(
      await desktop.getByRole('button', { name: '通透液态（Clear）', exact: true }).count(),
      1,
    );
    assert.equal(await desktop.locator('[data-action=glass-style]').count(), 0);
    await desktop.evaluate(() => window.__companionFloatingPanel.setMaterial('frosted'));
    await waitFor(
      async () => (await desktop.locator('feDisplacementMap').count()) === 0,
      'Embedded SVG liquid did not clean up after switching material',
    );
    record(
      '正式版内嵌液态启用自有 SVG，浏览器不支持或系统要求减少透明度时回退，切换材质后清理光学节点',
    );

    await desktop.locator('[data-action="prompt-click-mode"]').selectOption('direct');
    assert.equal((await panelState()).clickMode, 'direct');
    await switchView('next');
    await desktop.locator('.csw-row[data-index="0"]').click();
    await waitFor(
      async () => (await desktop.evaluate(() => window.submitCount)) === 1,
      'Explicit direct send failed',
    );
    await composer.fill('');
    await switchView('settings');
    await desktop.locator('[data-action="prompt-click-mode"]').selectOption('hybrid');
    assert.equal((await panelState()).clickMode, 'hybrid');
    await switchView('next');
    await desktop.locator('.csw-row[data-index="0"]').click();
    await delay(350);
    assert.equal(await desktop.evaluate(() => window.submitCount), 1);
    await composer.fill('');
    await desktop.locator('.csw-row[data-index="1"]').dblclick();
    await waitFor(
      async () => (await desktop.evaluate(() => window.submitCount)) === 2,
      'Explicit double-click send failed',
    );
    await composer.fill('');
    await switchView('settings');
    await desktop.locator('[data-action="prompt-click-mode"]').selectOption('fill');
    assert.equal((await panelState()).clickMode, 'fill');
    record('显式直接发送／单击填入双击发送模式，仅在测试页面计数');

    await switchView('next');
    for (const theme of ['light', 'dark']) {
      await desktop.evaluate(
        (theme) => document.documentElement.classList.toggle('dark', theme === 'dark'),
        theme,
      );
      await waitFor(async () => (await panelState()).theme === theme, 'Theme did not follow host');
      for (const material of materials) {
        await desktop.evaluate(
          (material) => window.__companionFloatingPanel.setMaterial(material),
          material,
        );
        await settle();
        await delay(150);
        await desktop.screenshot({ path: join(output, `floating-${theme}-${material}.png`) });
      }
    }
    await desktop.evaluate(() => {
      document.documentElement.classList.remove('dark');
      window.__companionFloatingPanel.setMaterial('frosted');
    });
    await waitFor(async () => {
      const state = await panelState();
      return state.theme === 'light' && state.material === 'frosted';
    }, 'Theme and material did not restore before dragging');
    await settle();
    await desktop.locator('.csw-workbench-head').waitFor({ state: 'visible' });
    record('三材质 × 明暗模式的桌面视觉产物');

    const panelBox = await desktop.locator('.csw-panel').boundingBox();
    const dragFace = await desktop.locator('.csw-workbench-head').boundingBox();
    await desktop.mouse.move(dragFace.x + dragFace.width / 2, dragFace.y + dragFace.height / 2);
    await desktop.mouse.down();
    await desktop.mouse.move(
      dragFace.x + dragFace.width / 2 - 150,
      dragFace.y + dragFace.height / 2 + 90,
      { steps: 8 },
    );
    await desktop.mouse.up();
    await delay(200);
    const movedBox = await desktop.locator('.csw-panel').boundingBox();
    assert.ok(Math.abs(movedBox.x - panelBox.x) > 80);
    const handle = await desktop.locator('.csw-resize-handle[data-corner="br"]').boundingBox();
    await desktop.mouse.move(handle.x + handle.width / 2, handle.y + handle.height / 2);
    await desktop.mouse.down();
    await desktop.mouse.move(handle.x + 65, handle.y + 65, { steps: 8 });
    await desktop.mouse.up();
    await delay(200);
    let resizedBox = await desktop.locator('.csw-panel').boundingBox();
    assert.ok(resizedBox.width > movedBox.width + 20);
    assert.ok(resizedBox.height > movedBox.height + 20);
    assert.ok(
      Math.abs(resizedBox.x - movedBox.x) < 2,
      'Right resize must keep the left edge fixed',
    );
    assert.ok(Math.abs(resizedBox.y - movedBox.y) < 2, 'Right resize must keep the top fixed');
    assert.ok(
      Math.abs(resizedBox.width - movedBox.width - (65 - handle.width / 2)) < 2,
      'Right edge must track the pointer one to one',
    );
    const rightEdge = resizedBox.x + resizedBox.width;
    const leftHandle = await desktop.locator('.csw-resize-handle[data-corner="bl"]').boundingBox();
    await desktop.mouse.move(
      leftHandle.x + leftHandle.width / 2,
      leftHandle.y + leftHandle.height / 2,
    );
    await desktop.mouse.down();
    await desktop.mouse.move(
      leftHandle.x + leftHandle.width / 2 - 30,
      leftHandle.y + leftHandle.height / 2,
      { steps: 6 },
    );
    await desktop.mouse.up();
    const leftResizedBox = await desktop.locator('.csw-panel').boundingBox();
    assert.ok(
      Math.abs(leftResizedBox.x + leftResizedBox.width - rightEdge) < 2,
      'Left resize must keep the right edge fixed',
    );
    assert.ok(Math.abs(leftResizedBox.y - resizedBox.y) < 2, 'Left resize must keep the top fixed');
    assert.ok(Math.abs(leftResizedBox.width - resizedBox.width - 30) < 2);
    resizedBox = leftResizedBox;
    await desktop.keyboard.press('Escape');
    await desktop.locator('[data-pane-arrange="next"]').selectOption('top', { force: true });
    assert.equal(
      await desktop.evaluate(
        () => window.__companionFloatingPanel.panelPreferences().dockLayout.first,
      ),
      'next',
    );
    record('浮窗拖拽、固定对角的 1:1 双向缩放和面板拖动排序');

    const pendingFace = await desktop.locator('.csw-workbench-head').boundingBox();
    await desktop.mouse.move(
      pendingFace.x + pendingFace.width / 2,
      pendingFace.y + pendingFace.height / 2,
    );
    await desktop.mouse.down();
    await desktop.mouse.move(
      pendingFace.x + pendingFace.width / 2 - 12,
      pendingFace.y + pendingFace.height / 2,
      { steps: 3 },
    );
    await desktop.mouse.up();
    await delay(400);
    assert.equal((await panelState()).open, true, 'Dragging must not collapse the panel');
    assert.equal(
      await desktop.evaluate(() => window.__companionFloatingPanel.state.detachPending),
      false,
    );
    record('表情拖动不误收起或弹出');

    await workspaceAction(desktop);
    await settle();
    assert.equal((await panelState()).open, false);
    await workspaceAction(desktop);
    await delay(100);
    await desktop.keyboard.press('Escape');
    await settle();
    assert.equal((await panelState()).open, false);
    await workspaceAction(desktop);
    await settle();
    await workspaceAction(desktop);
    assert.equal(
      (await panelState()).open,
      false,
      'Keyboard collapse must not wait for double click',
    );
    await settle();
    await workspaceAction(desktop);
    assert.equal((await panelState()).open, true, 'Keyboard expand must respond immediately');
    await settle();
    record('工作台通过外部入口收放，Escape 中断动画');

    page = await context.newPage();
    page.on('pageerror', (error) => errors.push(`settings: ${error.message}`));
    await page.goto(`${base}/#token=${runtime.token}`);
    await page.locator('nav[aria-label="设置分类"]').waitFor({ state: 'attached' });
    assert.equal(page.url(), `${base}/`);
    assert.equal(await page.getByLabel('Codex 明暗', { exact: true }).count(), 0);
    assert.equal(await desktop.locator('[data-action="theme"]').count(), 0);
    assert.equal(
      await desktop.evaluate(() => typeof window.__companionFloatingPanel.setThemeMode),
      'undefined',
    );
    await selectSettingsCategory(page, 'general');
    const advanced = page.getByRole('switch', { name: '高级设置', exact: true });
    if (!(await advanced.isChecked())) await advanced.click();
    await page.locator('.settings-app[data-settings-advanced="true"]').waitFor();
    await checkSettingsNavigation(page, context, base, runtime);
    await checkSideChatSwitches(page, desktop, settings, api);
    assert.equal(await page.locator('#api-key,#provider,#protocol').count(), 0);
    await selectSettingsCategory(page, 'next');
    await page.getByLabel('最多建议数量').fill('3');
    await page.getByRole('button', { name: '保存设置', exact: true }).click();
    await waitFor(async () => (await settings()).maxItems === 3, 'Web settings were not saved');
    assert.equal(JSON.parse(readFileSync(join(dataDir, 'secrets.json'))).apiKey, 'fixture-key');
    assert.equal(JSON.parse(readFileSync(join(dataDir, 'config.json'))).unrelatedOption.keep, true);
    assert.equal(statSync(join(dataDir, 'secrets.json')).mode & 0o777, 0o600);
    const model = page.locator('#next-codex-model');
    await model.locator('option[value="model:second-model"]').waitFor({ state: 'attached' });
    await model.selectOption('model:second-model');
    await waitFor(
      async () => (await settings()).codexModel === 'second-model',
      'Model choice was not saved',
    );
    await page.getByRole('button', { name: '测试连接', exact: true }).click();
    await page.getByText(/^连接成功 · [\d.]+ 秒$/).waitFor();
    record('网页保存、模型列表、连接测试、密钥保留与私有权限');
    const appearanceBefore = (await api('appearance')).body;
    // Themes belong to surfaces; legacy panel appearance remains compatible but is not edited here.
    await page.getByRole('link', { name: '总览', exact: true }).click();
    await page.getByLabel('材质位置', { exact: true }).selectOption('sidebar');
    const surfaceBefore = (await api('surfaces', { op: 'state' })).body;
    const theme = page.getByLabel('侧栏主题', { exact: true });
    await theme.selectOption('native-glass');
    await waitFor(
      async () =>
        (await api('surfaces', { op: 'state' })).body.preferences.themes.sidebar.theme ===
        'native-glass',
      'Surface theme did not save',
    );
    const sidebarClear = page.getByRole('button', { name: '侧栏液态变体', exact: true });
    if ((await sidebarClear.getAttribute('aria-pressed')) === 'true') await sidebarClear.click();
    await waitFor(
      async () =>
        (await api('surfaces', { op: 'state' })).body.preferences.themes.sidebar.liquidVariant ===
        'regular',
      'Sidebar Regular variant did not save',
    );
    await sidebarClear.click();
    await waitFor(
      async () =>
        (await api('surfaces', { op: 'state' })).body.preferences.themes.sidebar.liquidVariant ===
        'clear',
      'Surface variant did not save',
    );
    const surfaceCurrent = (await api('surfaces', { op: 'state' })).body;
    assert.deepEqual(surfaceCurrent.preferences.themes.edge, surfaceBefore.preferences.themes.edge);
    await api('surfaces', {
      op: 'save',
      revision: surfaceCurrent.revision,
      placement: 'sidebar',
      theme: surfaceBefore.preferences.themes.sidebar,
    });
    await page.screenshot({ path: join(output, 'settings-single-liquid.png') });
    await selectSettingsCategory(page, 'next');
    await page.locator('#suggestion-click').selectOption('hybrid');
    await waitFor(
      async () => (await panelState()).clickMode === 'hybrid',
      'Web click mode did not reach embedded panel',
    );
    await page
      .getByLabel('内容显示', { exact: true })
      .getByRole('button', { name: '仅标题' })
      .click();
    await waitFor(
      async () =>
        (await desktop.evaluate(() => window.__companionFloatingPanel.panelPreferences()))
          .labelOnly,
      'Web label display did not reach embedded panel',
    );
    const staleAppearance = await api('appearance', {
      expectedRevision: appearanceBefore.revision,
      ui: { material: 'frosted' },
    });
    assert.notEqual(staleAppearance.status, 200);
    await page.getByRole('link', { name: '总览', exact: true }).click();
    await page.locator('#typography-surface').selectOption('overlay');
    await page.locator('#typography-overlay-mode').selectOption('custom');
    await page.locator('#typography-overlay-size').fill('18');
    await page.locator('#typography-overlay-size').blur();
    await waitFor(async () => {
      const saved = (await api('appearance')).body;
      const fontSize = await desktop.evaluate(
        () => window.__palbooTypography?.resolved('overlay').fontSize,
      );
      return (
        saved.surfaceTypography.overlay?.mode === 'custom' &&
        saved.surfaceTypography.overlay?.customSize === 18 &&
        fontSize === 18
      );
    }, 'Web overlay font size did not save and reach the host');
    assert.deepEqual((await api('appearance')).body.typography, appearanceBefore.typography);
    assert.deepEqual((await api('appearance')).body.ui.fontSizes, appearanceBefore.ui.fontSizes);
    const currentAppearance = (await api('appearance')).body;
    await api('appearance', {
      expectedRevision: currentAppearance.revision,
      ui: appearanceBefore.ui,
      typography: appearanceBefore.typography,
      surfaceTypography: {
        overlay: appearanceBefore.surfaceTypography?.overlay || appearanceBefore.typography,
      },
    });
    await waitFor(
      async () => (await panelState()).material === appearanceBefore.ui.material,
      'Appearance restore failed',
    );
    record('各形式主题独立保存；点击、摘要和字号同步，旧版本保存被拒绝');

    await switchView('settings');
    await desktop.locator('[data-action="generation-mode"]').selectOption('auto');
    await waitFor(
      async () => (await settings()).generationMode === 'auto',
      'Desktop mode did not persist',
    );
    await selectSettingsCategory(page, 'next');
    await page
      .getByRole('group', { name: '生成方式', exact: true })
      .getByRole('button', { name: '自动生成', exact: true, pressed: true })
      .waitFor();
    await patch({ generationMode: 'manual' });
    await waitFor(
      async () => (await panelState()).mode === 'manual',
      'Desktop did not sync web mode',
    );
    await patch({ answerOutlineEnabled: false });
    await waitFor(
      async () => await desktop.locator('[data-refresh="outline"]').isDisabled(),
      'Independent outline disable did not apply',
    );
    await patch({ answerOutlineEnabled: true });
    record('桌面／网页设置双向同步与大纲独立开关');

    const beforeTest = calls.length;
    const modelTest = await api('settings/test', {});
    assert.equal(modelTest.status, 200, JSON.stringify(modelTest.body));
    assert.deepEqual(modelTest.body.items, []);
    assert.equal(calls.length, beforeTest + 1);
    assert.equal(calls.at(-1).model, (await settings()).codexModel);
    assert.equal(lastBody.input, 'Return the JSON object {"ok":true}.');
    record('连接测试以保存的 Codex 模型单次调用合成数据');

    for (const mode of ['http', 'bad', 'truncated']) {
      apiMode = mode;
      const result = await api('settings/test', {});
      assert.equal(result.status, 400);
      assert.ok(result.body.message);
    }
    apiMode = 'ok';
    modelDelay = 1500;
    await patch({ timeoutMs: 1000 });
    const timeoutResult = await api('settings/test', {});
    assert.equal(timeoutResult.status, 200, 'legacy saved timeout has no runtime effect');
    modelDelay = 80;
    await patch({ timeoutMs: 120000 });
    record('CLI 错误、无效 JSON、截断正确反馈，旧超时设置无运行影响');

    if ((await panelState()).tab !== 'next') await switchView('next');
    modelDelay = 2500;
    const priorCalls = calls.length;
    await desktop.locator('.csw-head').hover();
    await desktop.locator('[data-refresh="next"]').click();
    await waitFor(() => calls.length > priorCalls, 'Delayed model request did not start');
    await desktop.evaluate(() => {
      document.body.dataset.companionThreadId = 'fixture-thread-b';
      const root = document.querySelector('.thread-scroll-container');
      root.dataset.threadId = 'fixture-thread-b';
      document
        .querySelector('[data-response-annotation-conversation]')
        .setAttribute('data-response-annotation-conversation', 'fixture-thread-b');
      document
        .querySelector('[data-content-search-turn-key]')
        .setAttribute('data-content-search-turn-key', 'turn-0002');
      document.querySelector('#answer').appendChild(
        Object.assign(document.createElement('p'), {
          textContent: '任务已经切换，新回答内容应使旧建议失效。',
        }),
      );
    });
    await delay(2900);
    assert.equal((await panelState()).count, 0);
    assert.notEqual((await panelState()).status, 'ok');
    modelDelay = 80;
    await generate();
    assert.equal((await panelState()).count, 3);
    record('生成中切换任务取消旧结果，当前任务重新生成成功');

    const savedRevision = (await settings()).configurationRevision;
    await patch({ maxItems: 4 });
    const stale = await api('settings', { expectedRevision: savedRevision, maxItems: 1 });
    assert.equal(stale.status, 400);
    assert.equal((await settings()).maxItems, 4);
    const invalid = await api('settings', { maxItems: 99, apiKey: 'must-not-save' });
    assert.equal(invalid.status, 400);
    assert.equal(JSON.parse(readFileSync(join(dataDir, 'secrets.json'))).apiKey, 'fixture-key');
    assert.ok(!JSON.stringify((await api('settings')).body).includes('fixture-key'));
    record('配置并发冲突、非法配置拒绝及密钥不回传');

    await patch({ maxInputChars: 32000 });
    await desktop.evaluate(() => {
      document.querySelector('#answer').textContent =
        '长回答开头' + '中'.repeat(32500) + '末尾验证标记';
    });
    await waitFor(
      async () =>
        await desktop.evaluate(() => window.__companionFloatingPanel.state.scanStatus === 'ready'),
      'Long answer did not settle',
    );
    await generate();
    const longInput = JSON.parse(lastBody.input).exchange;
    assert.equal(longInput.assistantAnswer.length, 32500 + '长回答开头末尾验证标记'.length);
    assert.equal(longInput.truncated, false);
    assert.ok(longInput.assistantAnswer.startsWith('长回答开头'));
    assert.ok(longInput.userQuestion.length > 0);
    assert.equal((await panelState()).count, 4);
    await desktop.evaluate(() =>
      document.querySelector('#answer').append(document.createTextNode('在截取范围外新增内容')),
    );
    await waitFor(
      async () => (await panelState()).count === 0,
      'Changes outside the model excerpt kept stale suggestions',
    );
    await patch({ maxInputChars: 12000 });
    record('完整长中文回答送入 CLI，末尾更新使旧建议失效');

    const originalQuestion = await desktop.locator('.user-bubble').textContent();
    const fullQuestion = '问题开头' + '问🦀'.repeat(35000) + '问题结尾';
    const fullAnswer =
      '待办1：实现导出；待办2：验证回归；待办3：更新说明。' + '答🦀'.repeat(45000) + '回答结尾';
    await desktop.evaluate(
      ({ user, answer }) => {
        document.querySelector('.user-bubble').textContent = user;
        document.querySelector('#answer').textContent = answer;
      },
      { user: fullQuestion, answer: fullAnswer },
    );
    await generate();
    const sent = JSON.parse(lastBody.input).exchange;
    assert.equal(sent.userQuestion, fullQuestion);
    assert.equal(sent.assistantAnswer, fullAnswer);
    assert.equal(sent.truncated, false);
    await desktop
      .locator('.user-bubble')
      .evaluate((node, text) => (node.textContent = text), originalQuestion);
    await patch({ maxInputChars: 12000 });
    record('完整最近一问一答跨越原字符上限，原样传入 Codex CLI');

    const layoutBeforeReload = (await api('appearance')).body.ui.dockLayout;
    await desktop.reload();
    await waitFor(
      async () => (await panelState())?.active,
      'Reload did not restore floating panel',
    );
    assert.equal(await desktop.locator('[data-companion-stepwise-root]').count(), 1);
    await waitFor(
      async () =>
        (await desktop.evaluate(
          () => window.__companionFloatingPanel.panelPreferences().dockLayout.first,
        )) === layoutBeforeReload.first,
      'Backend workbench preference hydration did not finish after reload',
    );
    // Preference hydration may already have restored an expanded panel.
    // Set the required state explicitly instead of toggling a possibly hidden button.
    await desktop.evaluate(() => window.__companionFloatingPanel.setOpen(true));
    await settle();
    const restoredBox = await desktop.locator('.csw-panel').boundingBox();
    assert.ok(Math.abs(restoredBox.width - resizedBox.width) < 2);
    record('renderer 重载自动恢复，保留尺寸与面板顺序');

    if (systemMajor >= 15) {
      await checkPopout({
        browser,
        desktop,
        api,
        base,
        runtime,
        dataDir,
        output,
        errors,
        record,
        waitFor,
        delay,
        generate,
        suggestions,
      });
    } else {
      assert.equal((await settings()).popoutSupported, false);
      assert.equal(await desktop.locator('[data-action="detach"]').isDisabled(), true);
      record('macOS 14 保持内嵌并跳过不可用的桌面浮窗用例');
    }

    // 弹出回归最终恢复胶囊态；后续正文生成用例先显式展开。
    await desktop.evaluate(() => window.__companionFloatingPanel.setOpen(true));
    await settle();
    await desktop.evaluate(() => {
      const example = document.createElement('pre');
      example.id = 'legacy-payload-example';
      example.textContent = JSON.stringify({
        codex_stepwise: true,
        items: [{ prompt: 'LEGACY_PAYLOAD_SENTINEL' }],
      });
      document.querySelector('#answer').append(example);
      window.__companionFloatingPanel.scan();
    });
    await generate();
    assert.equal(
      await desktop.locator('#legacy-payload-example').isVisible(),
      true,
      'Chat JSON examples must remain visible',
    );
    assert.ok(
      JSON.stringify(lastBody).includes('LEGACY_PAYLOAD_SENTINEL'),
      'Model context must retain chat JSON examples',
    );
    assert.deepEqual(
      await desktop.evaluate(() =>
        window.__companionFloatingPanel.state.prompts.map((item) => item.prompt),
      ),
      suggestions.map((item) => item.prompt),
    );
    await desktop.evaluate(() => {
      document.querySelector('#legacy-payload-example').remove();
      window.__companionFloatingPanel.scan();
    });
    await generate();
    record('旧格式 JSON 作为普通正文保留，建议只来自独立模型');
    // Match the built entry exactly: an index-*.js modulepreload can have the same prefix.
    let entryPath;
    try {
      entryPath = readFileSync(join(root, 'target/web/index.html'), 'utf8').match(
        /<script\b[^>]*\bsrc="(\/assets\/[\w.-]+\.js)"/,
      )?.[1];
    } catch {
      // The other observations still work if the local build metadata is unavailable.
    }
    const finishReload = observeSettingsReload(page, base, entryPath);
    try {
      await page.reload();
      await page
        .locator('nav[aria-label="设置分类"]')
        .waitFor({ state: 'attached' })
        .catch((error) => {
          reloadNavProbes = settingsReloadProbes(page, chromeServer, base);
          throw error;
        });
    } finally {
      settingsReload = finishReload();
    }
    await delay(300);
    await page.evaluate(() => window.scrollTo(0, 0));
    await page.screenshot({ path: join(output, 'settings-desktop.png'), fullPage: true });
    await page.emulateMedia({ colorScheme: 'dark' });
    await page.screenshot({ path: join(output, 'settings-dark.png'), fullPage: true });
    await page.setViewportSize({ width: 390, height: 844 });
    await page.emulateMedia({ colorScheme: 'light' });
    await page.evaluate(() => window.scrollTo(0, 0));
    assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1));
    await page.screenshot({ path: join(output, 'settings-mobile.png'), fullPage: true });
    assert.equal(errors.length, 0, errors.join('\n'));
    record('配置网页明暗／窄屏渲染，无溢出与脚本错误');

    assert.equal((await fetch(`${base}/api/settings`)).status, 401);
    assert.equal(
      (
        await fetch(`${base}/api/settings`, {
          headers: { Authorization: `Bearer ${runtime.token}`, Origin: 'https://example.test' },
        })
      ).status,
      403,
    );
    const hostStatus = await new Promise((resolve, reject) => {
      const req = httpRequest(
        {
          hostname: '127.0.0.1',
          port: runtime.port,
          path: '/api/state',
          headers: { Host: 'attacker.test', Authorization: `Bearer ${runtime.token}` },
        },
        (res) => {
          res.resume();
          resolve(res.statusCode);
        },
      );
      req.on('error', reject);
      req.end();
    });
    assert.equal(hostStatus, 403);
    record('本机 HTTP 的 token、Origin 和 Host 校验');

    // 从靠近底边的胶囊向上展开，再缩短高度；松手不能翻转锚点导致跳位。
    const resizePreferences = (await api('appearance')).body;
    const resizeSaved = await api('appearance', {
      expectedRevision: resizePreferences.revision,
      ui: { ...resizePreferences.ui, activeTab: 'next', width: 400, height: 650 },
    });
    assert.equal(resizeSaved.status, 200);
    await waitFor(
      async () =>
        desktop.evaluate(() => {
          const panel = window.__companionFloatingPanel;
          return panel.state.width === 400 && panel.state.height === 650;
        }),
      'Resize fixture preferences did not reach the host',
    );
    await desktop.evaluate(async () => {
      const p = window.__companionFloatingPanel;
      await p.setDetached(false);
      const { bounds, chip } = p.state.layout;
      p.state.position.x = bounds.left + (bounds.width - chip.width) / 2;
      p.state.position.y = bounds.bottom - chip.height;
      p.setOpen(true);
      p.renderFloat();
    });
    await settle();
    assert.equal(
      await desktop.evaluate(() => window.__companionFloatingPanel.state.layout.opensDown),
      false,
    );
    const upwardStart = await desktop.locator('.csw-panel').boundingBox();
    const upwardHandle = await desktop
      .locator('.csw-resize-handle[data-corner="br"]')
      .boundingBox();
    await desktop.mouse.move(
      upwardHandle.x + upwardHandle.width / 2,
      upwardHandle.y + upwardHandle.height / 2,
    );
    await desktop.mouse.down();
    await desktop.mouse.move(
      upwardHandle.x + upwardHandle.width / 2,
      upwardHandle.y + upwardHandle.height / 2 - 400,
      { steps: 10 },
    );
    const upwardDuring = await desktop.locator('.csw-panel').boundingBox();
    await desktop.mouse.up();
    const upwardEnd = await desktop.locator('.csw-panel').boundingBox();
    assert.ok(
      Math.abs(upwardDuring.y - upwardStart.y) < 2,
      'Upward panel resize must fix the top: ' +
        JSON.stringify({ upwardStart, upwardDuring, upwardEnd }),
    );
    assert.ok(
      Math.abs(upwardEnd.y - upwardStart.y) < 2,
      'Releasing resize must not flip the anchor',
    );
    assert.ok(Math.abs(upwardEnd.height - 340) < 2, 'Minimum height must stop at the dragged edge');
    record('向上展开的面板缩到最小高度后，松手不跳位');

    // The preceding fixture explicitly exercises the retained legacy window protocol.
    // Switch to the shared workbench for the remaining feature lifecycle checks.
    const outlineBeforeDisable = (await panelState()).outline;
    await patch({ enabled: false });
    await waitFor(
      async () =>
        !(await desktop.evaluate(() => window.__companionFloatingPanel.state.settings.enabled)),
      'Stepwise setting did not reach host',
    );
    assert.deepEqual((await panelState()).outline, outlineBeforeDisable);
    const revealPrompts = await api('features', {
      op: 'move',
      id: 'prompts',
      placement: 'overlay',
    });
    assert.equal(revealPrompts.status, 200, JSON.stringify(revealPrompts.body));
    await waitFor(async () => {
      const state = (await api('features', { op: 'state' })).body;
      return (
        state.mainManaged && state.features.some((entry) => entry.id === 'prompts' && entry.open)
      );
    }, 'Enabled quick phrases did not migrate independently of Stepwise');
    record('关闭 Stepwise 保留大纲，常用语仍可独立打开');

    await patch({
      enabled: false,
      answerOutlineEnabled: false,
      quickPromptsEnabled: false,
      grokbotEnabled: false,
    });
    await waitFor(
      async () => (await desktop.locator('[data-companion-stepwise-root]').count()) === 0,
      'Disabled runtime still mounted',
    );
    await patch({ enabled: true, answerOutlineEnabled: true, quickPromptsEnabled: true });
    await waitFor(
      async () => (await desktop.locator('[data-companion-stepwise-root]').count()) === 1,
      'Runtime did not reactivate',
    );
    await desktop.evaluate(() => window.__companionFloatingPanel.setOpen(true));
    await settle();
    record('关闭全部独立功能清理运行态，重新启用后恢复唯一工作台');

    await api('disconnect', {});
    await waitFor(
      async () => (await desktop.locator('[data-companion-stepwise-root]').count()) === 0,
      'Disconnect did not remove panel',
    );
    await desktop.reload();
    await delay(600);
    assert.equal(await desktop.locator('[data-companion-stepwise-root]').count(), 0);
    const connectedAgain = await api('connect', { endpoint: String(debugPort) });
    assert.equal(connectedAgain.status, 200);
    await waitFor(async () => (await panelState())?.active, 'Reconnect failed');
    const stopping = new Promise((resolve) => service.once('exit', resolve));
    await api('shutdown', {});
    await Promise.race([
      stopping,
      delay(10_000, undefined, { ref: false }).then(() => {
        throw new Error('Shutdown did not exit');
      }),
    ]);
    assert.equal(await desktop.locator('[data-companion-stepwise-root]').count(), 0);
    assert.equal(
      await desktop.evaluate(() => typeof window.__companionDesktopRequest),
      'undefined',
    );
    assert.equal(await desktop.title(), 'Palboo 浮窗验收示例');
    record('断开／重新连接／停止移除浮窗和重载脚本，保留宿主');
    writeFileSync(
      join(output, 'e2e-report.json'),
      JSON.stringify(
        {
          artifact,
          version: JSON.parse(readFileSync(join(root, 'package.json'), 'utf8')).version,
          passed: reports.length,
          reports,
          pageErrors: errors,
          checkedAt: new Date().toISOString(),
        },
        null,
        2,
      ),
    );
    console.log(`All ${reports.length} desktop/settings checks passed`);
  }
} catch (error) {
  failed = true;
  process.exitCode = 1;
  const hasPage = page && !page.isClosed();
  const hasDesktop = desktop && !desktop.isClosed();
  const probes = {
    SETTINGS_NAV:
      hasPage &&
      (() =>
        page.evaluate(() => ({
          scrollY,
          height: innerHeight,
          total: document.documentElement.scrollHeight,
          hash: location.hash,
          current: document.querySelector('[aria-current="location"]')?.getAttribute('href'),
          sections: [...document.querySelectorAll('main section[id]')].map((n) => ({
            id: n.id,
            top: n.getBoundingClientRect().top,
          })),
        }))),
    PANEL_STATE:
      hasDesktop &&
      (async () =>
        JSON.stringify(
          await desktop.evaluate(() => {
            const p = window.__companionFloatingPanel;
            return (
              p && {
                status: p.state.bridgeStatus,
                error: p.state.bridgeError,
                scan: p.state.scanStatus,
                settingsStatus: p.state.settingsStatus,
                open: p.state.open,
                tab: p.state.workbenchSettings
                  ? 'settings'
                  : document
                      .querySelector(
                        '.csw-workbench[data-composition=focus] [data-pane]:not([hidden])',
                      )
                      ?.getAttribute('data-pane') || p.state.activeTab,
                diagnostics: p.diagnostics().slice(-8),
              }
            );
          }),
        )),
    DESKTOP_SCREENSHOT:
      hasDesktop &&
      !nativePopout &&
      (async () => {
        await desktop.screenshot({
          path: join(output, 'desktop-failure.png'),
          timeout: diagnosticTimeout,
        });
      }),
  };
  await reportFixtureFailure(error, {
    PAGE_ERRORS: () => JSON.stringify(errors),
    SERVICE_LOG: () => serviceLog.slice(-3000),
    SETTINGS_RELOAD: settingsReload && (() => JSON.stringify(settingsReload)),
    ...(reloadNavProbes ?? probes),
  });
} finally {
  service?.kill('SIGTERM');
  if (failed) await closeFailedBrowser(chromeServer);
  else await chromeServer?.close();
  await new Promise((resolve) => {
    fixture.close(resolve);
    if (failed) fixture.closeAllConnections();
  });
  rmSync(dataDir, { recursive: true, force: true });
}
