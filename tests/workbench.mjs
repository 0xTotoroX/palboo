/*
 * [INPUT]: Playwright Chromium、buildPanel、合成宿主与设置 fixture。
 * [OUTPUT]: 工作台真实布局、内外双向可见动画、新聊天/Dots 范围、入口按能力处理双击等待、键盘与宿主生命周期回归；按 CPU 数有限并行，独立上下文、分阶段限时、可选截图及浏览器清理。
 * [POS]: 独立浏览器验收；只模拟后台桥，不请求模型、不读取真实聊天。
 * [PROTOCOL]: 变更时核对 tests/AGENTS.md；入口与地图由主任务维护。
 */
import assert from 'node:assert/strict';
import { pausePageClock } from './browser-motion.mjs';
import { showRetainedSettings } from './workbench-actions.mjs';
import { independentFeatureCases } from './independent-features.mjs';
import { featureSurfaceCases } from './feature-surfaces.mjs';
import { chatBindingCases } from './workbench-binding.mjs';
import { localWorkCases } from './workbench-local-work.mjs';
import { outlineCases } from './workbench-outline.mjs';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { availableParallelism } from 'node:os';
import { chromium } from 'playwright';
import { buildPanel } from '../scripts/build-panel.mjs';
import { checkMenuWithoutGit, gitHistoryInWorkbench } from './workbench-git-history.mjs';
import { fixtureSettings } from './fixtures.mjs';

const requestedWorkers = process.env.PALBOO_WORKBENCH_WORKERS;
const maxWorkers = 8;
const workers =
  requestedWorkers === undefined
    ? Math.max(2, Math.min(maxWorkers, availableParallelism() - 2))
    : Number(requestedWorkers);
if (
  requestedWorkers !== undefined &&
  (!/^\d+$/.test(requestedWorkers) || workers < 1 || workers > maxWorkers)
) {
  throw new Error(`PALBOO_WORKBENCH_WORKERS must be an integer from 1 to ${maxWorkers}`);
}
const root = resolve(import.meta.dirname, '..');
const output = resolve(root, 'target/reports/workbench');
const fixture = readFileSync(resolve(root, 'tests/host-fixture.html'), 'utf8');
const bundle = await buildPanel(root);
const hostUrl = 'http://127.0.0.1:47839/workbench-fixture';
const slotSelector = '[data-palboo-dock]';
const panelSelector = '[data-companion-stepwise-root] .csw-panel';
const nativeChatTurn =
  '<div data-content-search-turn-key="native-chat-turn"><div class="group"><div><h4 data-conversation-role="user">You said:</h4><p>合成提问</p></div><div data-chatgpt-search-unit-key="native-unit"><h4 data-conversation-role="assistant">ChatGPT said:</h4><div class="markdownContent-native-chat"><h2>原生 Chat 标题</h2><p>合成普通聊天答复。</p></div></div></div></div>';
const wide = { width: 1440, height: 960 };

const browserServer = await chromium.launchServer({
  executablePath: process.env.PALBOO_CHROME_BIN || process.env.CHROME_PATH || undefined,
  headless: true,
});
const results = [];
function deadline(promise, ms, label, stage = () => 'cleanup') {
  let timer;
  return Promise.race([
    promise,
    new Promise((_, reject) => {
      timer = setTimeout(() => reject(new Error(`${label}: timed out during ${stage()}`)), ms);
    }),
  ]).finally(() => clearTimeout(timer));
}
const saveResults = () =>
  writeFileSync(
    resolve(output, process.env.WORKBENCH_CASE ? 'selected-results.json' : 'results.json'),
    `${JSON.stringify(results, null, 2)}\n`,
  );
mkdirSync(output, { recursive: true });

const settle = (page) =>
  page.evaluate(
    () => new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(done))),
  );
const near = (actual, expected, message) =>
  assert.ok(Math.abs(actual - expected) <= 1, `${message}: ${actual} vs ${expected}`);

async function setup(page, { virtualClock = false, advanceInitialOutline = false } = {}) {
  if (virtualClock || advanceInitialOutline) await page.clock.install();
  await page.goto(hostUrl);
  await page.evaluate((settings) => {
    const workspace = document.querySelector('.workspace');
    workspace.classList.add('app-shell-main-content-frame');
    const row = document.createElement('div');
    row.id = 'fixture-dock-row';
    row.style.cssText = 'display:flex;flex-direction:row;height:100%;min-width:0';
    const content = document.createElement('div');
    content.id = 'fixture-host-content';
    content.style.cssText = 'flex:1;min-width:0;display:flex;flex-direction:column;height:100%';
    content.append(...workspace.childNodes);
    content.append(content.querySelector('.composer'));
    row.append(content);
    workspace.append(row);
    const style = document.createElement('style');
    style.textContent = `#fixture-host-content > .app-bar{flex:0 0 61px}
      #fixture-host-content > .thread-scroll-container{flex:1;min-height:0;height:auto}
      #fixture-host-content > .composer{position:relative;flex:none;width:calc(100% - 64px)}`;
    document.head.append(style);

    window.workbenchFixture = {
      settings: structuredClone(settings),
      requests: [],
      unexpected: [],
      hostNodes: [
        workspace,
        row,
        content,
        content.querySelector('main'),
        content.querySelector('form'),
      ],
      styleMutations: [],
    };
    const fixture = window.workbenchFixture;
    fixture.styles = fixture.hostNodes.map((node) => node.getAttribute('style'));
    fixture.parents = fixture.hostNodes.map((node) => node.parentNode);
    fixture.observer = new MutationObserver((records) => {
      fixture.styleMutations.push(
        ...records.map((record) => record.target.id || record.target.className),
      );
    });
    for (const node of fixture.hostNodes) {
      fixture.observer.observe(node, { attributes: true, attributeFilter: ['style'] });
    }
    window.__companionHostRequest = (raw) => {
      const { id, path, payload } = JSON.parse(raw);
      fixture.requests.push({ path, payload });
      let reply;
      if (path === '/features' && payload.op === 'state') reply = { features: [] };
      else if (path === '/terminology' && payload.action === 'state')
        reply = { preferences: { enabled: false, semantic: false, mastered: [] }, entries: [] };
      else if (
        path === '/terminology' &&
        payload.action === 'observe' &&
        ['waiting', 'disabled'].includes(payload.phase) &&
        Array.isArray(payload.ids) &&
        payload.ids.length === 0
      )
        reply = { status: 'ok' };
      else if (path === '/settings/open') reply = { status: 'ok' };
      else if (path === '/stepwise/settings') reply = { settings: fixture.settings };
      else if (path === '/stepwise/generate' && fixture.deferred) {
        fixture.deferred.push({ id, payload });
        return;
      } else if (path === '/settings/set') {
        Object.assign(fixture.settings, payload);
        fixture.settings.configurationRevision += 1;
        reply = { settings: fixture.settings };
      } else {
        fixture.unexpected.push(
          path === '/terminology'
            ? { path, action: payload.action, phase: payload.phase, ids: payload.ids }
            : path,
        );
        reply = { error: `Unexpected fixture request: ${path}` };
      }
      queueMicrotask(() => window.__companionDesktop.complete(id, structuredClone(reply)));
    };
  }, fixtureSettings);
  await page.evaluate(bundle);
  if (virtualClock) {
    await page.waitForFunction(() => window.__companionFloatingPanel?.state.lastAssistantHash);
    await page.clock.runFor(1500);
  }
  const isFixtureReady = () => {
    const state = window.__companionFloatingPanel?.state;
    return state?.settingsLoaded && state.runtimeActive && state.outlineItems.length > 0;
  };
  if (advanceInitialOutline) {
    // Bound fixture advancement by the original six-second real readiness deadline.
    // The outer 60-second case deadline and independent cleanup continue to apply.
    await deadline(
      (async () => {
        const began = performance.now();
        await page.waitForFunction(() => {
          const s = window.__companionFloatingPanel?.state;
          return (
            s?.settingsLoaded && s.runtimeActive && (s.outlineItems.length || s.lastAssistantHash)
          );
        });
        if (!(await page.evaluate(isFixtureReady)) && performance.now() - began < 4500) {
          await pausePageClock(page);
          const pausedAt = performance.now();
          const headStart = Math.min(1500, Math.max(0, Math.floor(6000 - (pausedAt - began))));
          await page.clock.runFor(headStart);
          // A still-pending result must not get 1500 extra ms to beat the original deadline.
          if (!(await page.evaluate(isFixtureReady))) {
            await new Promise((done) =>
              setTimeout(done, Math.max(0, pausedAt + headStart - performance.now())),
            );
          }
          await page.clock.resume();
        }
        await page.waitForFunction(isFixtureReady);
      })(),
      6000,
      'initial fixture',
      () => 'wait for ready',
    );
  } else {
    await page.waitForFunction(isFixtureReady);
  }
  return page.locator('#fixture-host-content').boundingBox();
}

async function mountChatSurface(page, width, emptyKind) {
  await page.evaluate(
    ({ width, emptyKind }) => {
      const dialog = document.createElement('section');
      dialog.id = 'foreground-chat';
      dialog.className = '_floatingSurface_fixture';
      dialog.setAttribute('role', 'dialog');
      dialog.setAttribute('aria-modal', 'false');
      dialog.style.cssText = `position:fixed;left:280px;top:62px;width:${width}px;height:820px;display:flex;flex-direction:column;z-index:50;overflow:hidden;background:white`;
      const column = document.createElement('div');
      column.style.cssText =
        'display:flex;flex-direction:column;flex:1;min-height:0;position:relative';
      const header = document.createElement('header');
      header.style.cssText = 'height:46px;flex:none';
      header.textContent = '合成独立聊天';
      const row = document.createElement('div');
      row.style.cssText =
        'display:flex;flex-direction:column;flex:1;min-height:0;position:relative';
      const content = row.cloneNode();
      if (emptyKind === 'dots') content.classList.add('messaging-root', 'messaging-embedded');
      if (!emptyKind) {
        const thread = document.querySelector('.thread-scroll-container').cloneNode(true);
        thread.querySelector('form')?.remove();
        thread.dataset.sessionId = 'foreground-fixture';
        thread.style.cssText = 'flex:1;min-height:0;height:auto;overflow:auto';
        content.append(thread);
      }
      const composer = document.querySelector('#composer-form').cloneNode(true);
      composer.id = 'foreground-composer';
      if (emptyKind) composer.onsubmit = document.querySelector('#composer-form').onsubmit;
      composer.style.cssText = 'position:relative;flex:none;width:100%;inset:auto;transform:none';
      composer.querySelector('.ProseMirror').textContent = emptyKind ? 'foreground draft' : '';
      content.append(composer);
      row.append(content);
      column.append(header, row);
      dialog.append(column);
      document.body.append(dialog);
      window.__companionFloatingPanel.scan();
      window.__companionFloatingPanel.renderFloat();
    },
    { width, emptyKind },
  );
}

async function openChatSurface(page, width = 1000) {
  await mountChatSurface(page, width);
  await page.waitForFunction(() => document.querySelector('#foreground-chat [data-palboo-dock]'));
  await settle(page);
}

async function mode(page, enabled) {
  await page.evaluate((enabled) => window.__companionFloatingPanel.setWorkbench(enabled), enabled);
  await page.waitForFunction((enabled) => {
    const state = window.__companionFloatingPanel.state;
    return enabled
      ? state.dockStatus === 'open' && document.querySelector('[data-palboo-dock]')
      : state.layoutMode === 'capsule' && !document.querySelector('[data-palboo-dock]');
  }, enabled);
  await settle(page);
}

// Switch the mounted host through every ordered pair. An empty host may own
// layout without owning the previous conversation's commands or draft.
async function checkHostOwnership(page, layout) {
  const kinds = ['work', 'chat', 'new-chat', 'dots'];
  await page.evaluate(
    ({ nativeChatTurn, kinds }) => {
      const content = document.querySelector('#fixture-host-content');
      const work = content.querySelector('.thread-scroll-container');
      const form = content.querySelector('form');
      const chat = work.cloneNode(false);
      chat.removeAttribute('data-thread-id');
      chat.innerHTML = nativeChatTurn;
      const forms = Object.fromEntries(
        kinds.map((kind) => {
          const node = kind === 'work' ? form : form.cloneNode(true);
          const editor = node.querySelector('.ProseMirror');
          node.onsubmit = form.onsubmit;
          editor.textContent = 'draft-' + kind;
          if (kind === 'chat') node.setAttribute('data-above-composer-conversation-id', 'app-chat');
          return [kind, node];
        }),
      );
      const annotation = document.createElement('section');
      annotation.setAttribute('role', 'dialog');
      annotation.setAttribute('aria-modal', 'false');
      annotation.innerHTML = '<textarea>annotation draft</textarea>';
      annotation.style.cssText = 'position:fixed;top:0;right:0';
      const root = window.__companionFloatingPanel.state.root;
      window.workbenchFixture.ownership = {
        content,
        forms,
        work,
        chat,
        annotation,
        root,
        revision: 100,
      };
    },
    { nativeChatTurn, kinds },
  );
  await page.addScriptTag({ path: resolve(root, 'ui/codex/model.js') });

  async function mount(kind, flags, marker, annotationPosition) {
    return page.evaluate(
      ({ kind, flags, marker, annotationPosition }) => {
        const api = window.__companionFloatingPanel;
        const f = window.workbenchFixture.ownership;
        for (const form of Object.values(f.forms)) form.remove();
        f.work.remove();
        f.chat.remove();
        if (kind === 'work' || kind === 'chat') f.content.append(f[kind]);
        f.content.classList.toggle('messaging-root', kind === 'dots');
        f.content.classList.toggle('messaging-embedded', kind === 'dots');
        const form = f.forms[kind];
        const editor = form.querySelector('.ProseMirror');
        if (kind === 'new-chat' || kind === 'dots') {
          editor.toggleAttribute('data-codex-composer', marker === 'editor');
          form.toggleAttribute('data-codex-composer-root', marker === 'wrapper');
        }
        f.content.append(form);
        // Vary document order independently of the editor. A non-modal annotation
        // with its own textarea must neither suspend docking nor become a target.
        if (annotationPosition === 'absent') f.annotation.remove();
        else if (annotationPosition === 'before') document.body.prepend(f.annotation);
        else document.body.append(f.annotation);
        editor.focus();
        api.syncPanelPreferences(
          {
            ...api.panelPreferences(),
            sidebarNewChat: Boolean(flags & 1),
            sidebarDots: Boolean(flags & 2),
          },
          ++f.revision,
          false,
        );
        api.scan();
        return api.exportPanelState();
      },
      { kind, flags, marker, annotationPosition },
    );
  }

  for (const from of kinds) {
    // A command captured from this editor really can write here. The existing
    // draft forces append-only, even when the caller asks for immediate submit.
    const positive = await mount(from, 3, 'editor', 'absent');
    const accepted = await page.evaluate(
      async ({ from, positive }) => {
        const f = window.workbenchFixture.ownership;
        const command = await window.__companionFloatingPanel.panelCommand({
          ...positive,
          kind: 'quick-fill',
          index: 0,
          submit: true,
        });
        const editor = f.forms[from].querySelector('.ProseMirror');
        const drafts = Object.values(f.forms).map(
          (form) => form.querySelector('.ProseMirror').innerText,
        );
        editor.textContent = 'draft-' + from;
        return { ok: command.ok, drafts, submits: window.submitCount };
      },
      { from, positive },
    );
    assert.deepEqual(
      accepted,
      {
        ok: true,
        drafts: kinds.map(
          (kind) =>
            'draft-' +
            kind +
            (kind === from ? '\n' + positive.settings.quickPrompts[0].prompt : ''),
        ),
        submits: 0,
      },
      from,
    );
    for (const to of kinds.filter((kind) => kind !== from)) {
      const empty = to === 'new-chat' || to === 'dots';
      for (const marker of empty ? ['editor', 'wrapper'] : ['editor']) {
        for (const annotationPosition of ['absent', 'before', 'after']) {
          for (const flags of [0, 1, 2, 3]) {
            const source = await mount(from, 3, 'editor', 'absent');
            const current = await mount(to, flags, marker, annotationPosition);
            const trace = JSON.stringify({ layout, from, to, flags, marker, annotationPosition });
            const allowed = !empty || Boolean(flags & (to === 'dots' ? 2 : 1));
            const result = await page.evaluate(
              async ({ source, current, empty, allowed, to }) => {
                const api = window.__companionFloatingPanel;
                const f = window.workbenchFixture.ownership;
                const stale = await api.panelCommand({
                  ...source,
                  kind: 'quick-fill',
                  index: 0,
                  submit: true,
                });
                const generation = empty
                  ? await api.panelCommand({ ...current, kind: 'generate' })
                  : null;
                const disabledWrite = allowed
                  ? null
                  : await api.panelCommand({
                      ...current,
                      kind: 'quick-fill',
                      index: 0,
                      submit: true,
                    });
                const slots = [...document.querySelectorAll('[data-palboo-dock]')];
                const owner = document.querySelector('#fixture-marked-chat') || f.content;
                const slot = slots[0];
                const editor = f.forms[to].getBoundingClientRect();
                const bounds = owner.getBoundingClientRect();
                return {
                  kind: api.desktopStatus().pageKind,
                  session: current.context.sessionId,
                  slots: slots.length,
                  sameRoot:
                    document.querySelectorAll('[data-companion-stepwise-root]').length === 1 &&
                    api.state.root === f.root &&
                    f.root.isConnected,
                  owner: !!slot && slot.previousElementSibling === owner && slot.contains(f.root),
                  fits:
                    !!slot &&
                    editor.left >= bounds.left - 1 &&
                    editor.right <= slot.getBoundingClientRect().left + 1,
                  stale: stale.ok,
                  disabledWrite: disabledWrite?.ok,
                  generation: generation?.ok,
                  drafts: Object.entries(f.forms).map(([key, form]) => [
                    key,
                    form.querySelector('.ProseMirror').textContent,
                  ]),
                  annotation: f.annotation.querySelector('textarea').value,
                  submits: window.submitCount,
                };
              },
              { source, current, empty, allowed, to },
            );
            assert.deepEqual(
              result,
              {
                kind: empty ? to : 'chat',
                session: empty ? '' : to === 'work' ? 'fixture-thread-a' : 'app-chat',
                slots: Number(allowed),
                sameRoot: true,
                owner: allowed,
                fits: allowed,
                stale: false,
                disabledWrite: allowed ? undefined : false,
                generation: empty ? false : undefined,
                drafts: kinds.map((kind) => [kind, 'draft-' + kind]),
                annotation: 'annotation draft',
                submits: 0,
              },
              trace,
            );
          }
        }
      }
    }
  }
}

async function box(page, selector) {
  const target = page.locator(selector);
  assert.equal(await target.count(), 1, `one ${selector}`);
  assert.equal(await target.isVisible(), true, `visible ${selector}`);
  const value = await target.boundingBox();
  assert.ok(value?.width > 0 && value.height > 0, `nonempty ${selector}`);
  return value;
}

async function layout(page) {
  // Read every rectangle in one browser task: ResizeObserver can change grid rows between calls.
  const selectors = [
    '#fixture-host-content',
    slotSelector,
    panelSelector,
    '[data-pane="outline"]',
    '[data-pane="next"]',
    '.thread-scroll-container',
    '#composer-form',
  ];
  const rectangles = await page.evaluate(
    (selectors) =>
      selectors.map((selector) => {
        const nodes = document.querySelectorAll(selector);
        const node = nodes[0];
        if (nodes.length !== 1 || !node)
          throw new Error(`Expected one ${selector}, got ${nodes.length}`);
        const rect = node.getBoundingClientRect();
        if (rect.width <= 0 || rect.height <= 0 || getComputedStyle(node).visibility !== 'visible')
          throw new Error(`Not visible: ${selector}`);
        return rect.toJSON();
      }),
    selectors,
  );
  const [content, slot, panel, outline, next] = rectangles;
  for (const selector of ['.thread-scroll-container', '#composer-form']) {
    const rect = rectangles[selectors.indexOf(selector)];
    assert.ok(rect.x + rect.width <= slot.x + 1, `${selector} must not overlap dock`);
  }
  assert.ok(content.width >= 560, 'chat retains usable width');
  assert.ok(content.x + content.width <= panel.x + 1, 'panel must not cover chat');
  assert.ok(
    panel.x >= slot.x - 1 && panel.x + panel.width <= slot.x + slot.width + 1,
    `panel inside reserved slot: ${JSON.stringify({ slot, panel })}`,
  );
  assert.ok(
    panel.y >= slot.y - 1 && panel.y + panel.height <= slot.y + slot.height + 1,
    'panel fits host vertically',
  );
  assert.ok(slot.x + slot.width <= page.viewportSize().width + 1, 'dock inside viewport');
  assert.ok(
    outline.y + outline.height <= next.y + 1 || outline.x + outline.width <= next.x + 1,
    'panes do not overlap',
  );
  for (const pane of [outline, next]) {
    assert.ok(pane.height >= 180, 'pane has usable height');
    assert.ok(
      pane.x >= panel.x && pane.x + pane.width <= panel.x + panel.width + 1,
      'pane fits panel width',
    );
    assert.ok(
      pane.y >= panel.y && pane.y + pane.height <= panel.y + panel.height + 1,
      'pane fits panel height',
    );
  }
  for (const kind of ['outline', 'next']) {
    assert.equal(await page.locator(`[data-view-body="${kind}"]`).isVisible(), true);
    assert.equal(
      await page.locator(`[data-pane="${kind}"] > header`).evaluate((node) => {
        const rect = node.getBoundingClientRect();
        return node.contains(document.elementFromPoint(rect.left + 20, rect.top + rect.height / 2));
      }),
      true,
      `${kind} header is not occluded`,
    );
  }
  return { content, slot, panel, outline, next };
}

async function hostUnchanged(page, baseline = null) {
  const state = await page.evaluate(() => {
    const f = window.workbenchFixture;
    return {
      styles: f.hostNodes.map((node) => node.getAttribute('style')),
      original: f.styles,
      intact: f.hostNodes.every((node, i) => node.isConnected && node.parentNode === f.parents[i]),
      mutations: f.styleMutations,
    };
  });
  assert.deepEqual(state.styles, state.original, 'host inline styles preserved');
  assert.deepEqual(state.mutations, [], 'no transient host style writes');
  assert.equal(state.intact, true, 'host nodes keep identity and parent');
  if (baseline) {
    const current = await box(page, '#fixture-host-content');
    for (const key of ['x', 'y', 'width', 'height'])
      near(current[key], baseline[key], `restored host ${key}`);
  }
}

async function syncSettings(page, patch) {
  await page.evaluate(async (patch) => {
    Object.assign(window.workbenchFixture.settings, patch);
    await window.__companionFloatingPanel.syncSettings(patch);
  }, patch);
  await settle(page);
}

async function createPopout(host, preserveSnapshot = false) {
  const projection = await host.evaluate(() => ({
    snapshot: window.__companionFloatingPanel.exportPanelState(),
    preferences: {
      ui: {
        ...window.__companionFloatingPanel.panelPreferences(),
        layoutMode: 'workbench',
        width: 476,
        height: 720,
      },
      webRevision: 0,
      alwaysOnTop: true,
    },
  }));
  if (!preserveSnapshot) {
    projection.snapshot.outlineItems = Array.from({ length: 24 }, (_, i) => ({
      id: `fixture-heading-${i}`,
      text: `合成大纲章节 ${i + 1}`,
      labelText: `合成大纲章节 ${i + 1}`,
      displayLevel: 0,
      numberPrefix: '',
    }));
    projection.snapshot.prompts = Array.from({ length: 4 }, (_, i) => ({
      label: `合成建议 ${i + 1}`,
      summary: '检查工作台中的独立阅读与滚动位置。',
      prompt: `建议 ${i + 1}\n${'这是合成建议的完整内容，用于验证阅读位置。\n'.repeat(80)}`.trim(),
    }));
    projection.snapshot.outlineStatus = 'ready';
    projection.snapshot.bridgeStatus = 'ok';
    projection.snapshot.readingState = null;
  }
  const page = await host.context().newPage();
  page.setDefaultTimeout(6000);
  await page.setViewportSize({ width: 500, height: 744 });
  const errors = [];
  page.on('pageerror', (error) => errors.push(error.stack || error.message));
  await page.goto(`${hostUrl}/popout`);
  await page.evaluate((settings) => {
    window.popoutFixture = { saves: [], pins: [], unexpected: [], settingsOpens: 0 };
    window.__companionHostRequest = (raw) => {
      const { id, path } = JSON.parse(raw);
      if (path === '/settings/open') window.popoutFixture.settingsOpens++;
      else if (path !== '/stepwise/settings') window.popoutFixture.unexpected.push(path);
      queueMicrotask(() =>
        window.__companionDesktop.complete(
          id,
          path === '/settings/open' ? { status: 'ok' } : { settings },
        ),
      );
    };
    window.__companionPopout = {
      save: (ui) => window.popoutFixture.saves.push(structuredClone(ui)),
      pin: async (value) => window.popoutFixture.pins.push(value),
      size: async () => {},
      native: () => {},
      request: async (path) => {
        window.popoutFixture.unexpected.push(path);
        return { ok: false };
      },
      notice: (message) => window.popoutFixture.unexpected.push(message),
    };
  }, fixtureSettings);
  await page.exposeFunction('pilotTaskRequest', (path, body) =>
    host.evaluate(({ path, body }) => window.pilotTasks(path, body), { path, body }),
  );
  await page.evaluate(() => {
    window.__companionPopout.taskRequest = (path, body) => window.pilotTaskRequest(path, body);
  });
  await page.evaluate(bundle);
  await page.addStyleTag({
    content: readFileSync(resolve(root, 'ui/surfaces/desktop/legacy/native.css'), 'utf8'),
  });
  await page.waitForFunction(() => window.__companionFloatingPanel?.state.runtimeActive);
  await project(page, projection, true);
  assert.equal(await page.locator(slotSelector).count(), 0, 'popout never installs a host slot');
  for (const kind of ['outline', 'next'])
    await page.locator(`[data-pane="${kind}"]`).waitFor({ state: 'attached' });
  return { page, projection, errors };
}

async function project(page, projection, initial) {
  await page.evaluate(
    ({ projection, initial }) =>
      window.__companionFloatingPanel.receivePanelState(projection, initial),
    { projection, initial },
  );
  await settle(page);
}

async function scrollPanes(page, outline, next, preview = 0) {
  return page.evaluate(
    ({ outline, next, preview }) => {
      const values = {};
      for (const [key, selector, top] of [
        ['outline', '[data-view-body="outline"]', outline],
        ['next', '[data-view-body="next"]', next],
        ['preview', '.csw-prompt-preview-scroll', preview],
      ]) {
        const node = document.querySelector(selector);
        node.scrollTop = top;
        values[key] = node.scrollTop;
      }
      return values;
    },
    { outline, next, preview },
  );
}

async function reading(page) {
  return page.evaluate(() => window.__companionFloatingPanel.panelReadingState());
}

async function splitGeometry(page) {
  return page.locator('.csw-workbench-panes').evaluate((node) => {
    const style = getComputedStyle(node);
    return {
      clientHeight: node.clientHeight,
      height: node.getBoundingClientRect().height,
      rows: style.gridTemplateRows,
      inlineRows: node.style.gridTemplateRows,
      paddingTop: style.paddingTop,
      paddingBottom: style.paddingBottom,
      splitRatio: window.__companionFloatingPanel.panelPreferences().splitRatio,
    };
  });
}

async function chooseLayout(page, action) {
  await page
    .locator(`[data-layout-mode="${action}"], [data-layout-action="${action}"]`)
    .evaluate((button) => button.click());
  await settle(page);
}

const cases = [
  [
    'Git tracking follows the current chat and discards stale reads',
    (page) => gitHistoryInWorkbench(page, mode),
    { advanceInitialOutline: true },
  ],
  [
    'embedded presets use the shared menu and host settings through the full shell; only overlay headers move the panel',
    async (page) => {
      await mode(page, true);
      await page.evaluate(() => {
        const fixture = window.workbenchFixture;
        const original = window.__companionHostRequest;
        const layout = {
          axis: 'vertical',
          groups: [{ ids: ['prompts'], active: 'prompts', weight: 1 }],
          visible: ['prompts'],
        };
        fixture.presets = {
          mainManaged: true,
          mainPlacement: 'sidebar',
          pendingPlacement: null,
          layoutPresetsRevision: 1,
          layoutPresets: [
            { id: 'reading', name: '阅读', scope: 'sidebar', layout },
            { id: 'reading-overlay', name: '阅读', scope: 'overlay', layout },
          ],
          layouts: { sidebar: layout, overlay: layout },
          features: [
            {
              id: 'prompts',
              owner: 'inside',
              placement: 'sidebar',
              open: true,
              view: {},
              reveal: 1,
            },
          ],
          appearance: { themes: {}, language: 'system', systemLanguage: 'zh-CN' },
        };
        window.__companionHostRequest = (raw) => {
          const { id, path, payload } = JSON.parse(raw);
          if (path !== '/features' && path !== '/settings/open') return original(raw);
          fixture.requests.push({ path, payload });
          const state = fixture.presets;
          let reply = state;
          if (path === '/settings/open') reply = { error: '测试设置入口暂不可用' };
          else if (payload.op === 'read')
            reply = {
              snapshot: {
                viewToken: 'synthetic',
                quickPromptToken: 'phrases',
                settings: fixture.settings,
                display: { promptClickMode: 'fill' },
                bridgeStatus: 'ready',
                prompts: [],
              },
            };
          else if (payload.op === 'main-preset-apply')
            state.layouts[payload.placement] = structuredClone(
              state.layoutPresets.find((p) => p.id === payload.id).layout,
            );
          else if (payload.op === 'main-preset-save') {
            state.layoutPresets.push({
              id: payload.name,
              name: payload.name,
              scope: payload.placement,
              layout: payload.layout,
            });
            state.layoutPresetsRevision++;
          }
          queueMicrotask(() => window.__companionDesktop.complete(id, structuredClone(reply)));
        };
      });
      await page.getByRole('button', { name: '添加快捷指令', exact: true }).waitFor();
      const trigger = page.getByRole('button', { name: '工作台菜单', exact: true });
      const gitTab = page.getByRole('tab', { name: 'Git', exact: true });
      await page.evaluate(() =>
        window.__companionFloatingPanel.syncSettings({ gitHistoryEnabled: false }),
      );
      await checkMenuWithoutGit(page);
      await page.evaluate(() =>
        window.__companionFloatingPanel.syncSettings({ gitHistoryEnabled: true }),
      );
      assert.equal(await gitTab.count(), 0);
      await checkMenuWithoutGit(page);
      await page.evaluate(() => {
        const state = window.workbenchFixture.presets;
        const git = 'git-history';
        state.features.push({
          id: git,
          owner: 'pinned-git',
          placement: 'sidebar',
          open: true,
          view: {},
          reveal: 1,
        });
        state.layouts.sidebar = {
          axis: 'vertical',
          groups: [{ ids: ['prompts', git], active: 'prompts', weight: 1 }],
          visible: ['prompts', git],
        };
      });
      await gitTab.waitFor();
      await checkMenuWithoutGit(page);
      await page.evaluate(() => {
        const state = window.workbenchFixture.presets;
        state.features = state.features.filter((entry) => entry.id !== 'git-history');
        state.layouts.sidebar = structuredClone(state.layoutPresets[0].layout);
      });
      await gitTab.waitFor({ state: 'detached' });
      for (const placement of ['sidebar', 'overlay']) {
        await page.evaluate((placement) => {
          const state = window.workbenchFixture.presets;
          state.mainPlacement = state.features[0].placement = placement;
          state.features[0].reveal++;
        }, placement);
        await page.waitForTimeout(850);
        await trigger.click();
        assert.equal(await page.getByRole('menuitemcheckbox').count(), 0);
        const buttonBox = await trigger.boundingBox();
        assert.deepEqual([buttonBox.width, buttonBox.height], [28, 28]);
        const titleRow = await page
          .locator('.csw-feature-pane-head[data-menu-anchor]')
          .boundingBox();
        assert.ok(
          Math.abs(buttonBox.y + buttonBox.height / 2 - (titleRow.y + titleRow.height / 2)) < 1,
        );
        assert.equal(
          await page
            .locator('.csw-workbench-head[data-window="embedded"]')
            .evaluate((node) => node.getBoundingClientRect().height),
          0,
        );
        if (placement === 'sidebar') {
          const { lineTop, inset, handleTop } = await trigger.evaluate((button) => {
            const workbench = button.closest('.csw-workbench');
            const dock = workbench.closest('[data-palboo-dock]');
            return {
              lineTop: parseFloat(getComputedStyle(dock, '::after').top),
              inset: parseFloat(getComputedStyle(dock).getPropertyValue('--csw-dock-inset')),
              handleTop: getComputedStyle(workbench.querySelector('.csw-workbench-resize')).top,
            };
          });
          assert.ok(Math.abs(lineTop - inset - 4) < 1);
          assert.equal(handleTop, '0px');
        }
        const menuBox = await page.getByRole('menu', { name: '工作台菜单' }).boundingBox();
        assert.ok(menuBox.x >= 0 && menuBox.x + menuBox.width <= wide.width);
        await page.getByRole('menuitemradio', { name: '阅读', exact: true }).click();
        await page.waitForFunction(
          () =>
            document.querySelector('[data-window-menu]')?.getAttribute('aria-expanded') === 'false',
        );
        const applied = await page.evaluate(
          () =>
            window.workbenchFixture.requests
              .filter((r) => r.payload?.op === 'main-preset-apply')
              .at(-1).payload,
        );
        assert.equal(applied.placement, placement);
        assert.equal('lease' in applied, false);
        await trigger.click();
        await page.getByRole('menuitem', { name: '保存布局…', exact: true }).click();
        await page.getByLabel('预设名称', { exact: true }).fill(`阅读-${placement}`);
        await page.getByRole('button', { name: '保存', exact: true }).click();
        await page.waitForFunction(
          () =>
            document.querySelector('[data-window-menu]')?.getAttribute('aria-expanded') === 'false',
        );
        const tabs = page.locator('.csw-feature-pane-head[data-menu-anchor] .csw-workbench-tabs');
        const panel = page.locator('.csw-popover:visible');
        const origin = await panel.boundingBox();
        const strip = await tabs.boundingBox();
        const x = strip.x + strip.width - 4;
        const y = strip.y + strip.height / 2;
        await page.mouse.move(x, y);
        await page.mouse.down();
        await page.mouse.move(x - 64, y, { steps: 4 });
        const moved = await panel.boundingBox();
        near(moved.x, origin.x - (placement === 'overlay' ? 64 : 0), 'dragging header space');
        if (placement === 'overlay') {
          await page.keyboard.press('Escape');
          near((await panel.boundingBox()).x, origin.x, 'cancel restores the overlay');
          await page.mouse.up();
          await page.mouse.move(x, y);
          await page.mouse.down();
          await page.mouse.move(x - 64, y, { steps: 4 });
        }
        await page.mouse.up();
        near((await panel.boundingBox()).x, moved.x, 'release preserves the panel position');
      }
      await trigger.click();
      await page.getByRole('menuitem', { name: '管理预设…', exact: true }).click();
      await page
        .getByRole('menu', { name: '工作台菜单' })
        .getByRole('alert')
        .filter({ hasText: '测试设置入口暂不可用' })
        .waitFor();
      const request = await page.evaluate(() =>
        window.workbenchFixture.requests.filter((r) => r.path === '/settings/open').at(-1),
      );
      assert.deepEqual(request.payload, {
        inHostBrowser: true,
        singleton: true,
        section: 'layout-presets',
      });
      await page.evaluate(() => window.__companionFloatingPanel.destroy());
      assert.equal(await page.locator('[data-window-menu]').count(), 0);
    },
  ],
  [
    'bidirectional feature handoff stays visible through the full host shell',
    async (page) => {
      await mode(page, true);
      await page.emulateMedia({ reducedMotion: 'no-preference' });
      await page.evaluate(() => {
        const fixture = window.workbenchFixture;
        const original = window.__companionHostRequest;
        fixture.handoff = {
          mainManaged: true,
          mainPlacement: 'sidebar',
          pendingPlacement: null,
          features: [
            {
              id: 'prompts',
              owner: 'inside',
              placement: 'sidebar',
              open: true,
              view: {},
              reveal: 1,
            },
          ],
          appearance: { themes: {} },
        };
        window.__companionHostRequest = (raw) => {
          const { id, path, payload } = JSON.parse(raw);
          if (path !== '/features') return original(raw);
          let reply = {};
          if (payload.op === 'state') reply = fixture.handoff;
          if (payload.op === 'read')
            reply = {
              snapshot: {
                viewToken: 'synthetic',
                quickPromptToken: 'phrases',
                settings: fixture.settings,
                display: { promptClickMode: 'fill' },
                bridgeStatus: 'ready',
                prompts: [],
              },
            };
          queueMicrotask(() => window.__companionDesktop.complete(id, structuredClone(reply)));
        };
        fixture.frames = [];
        fixture.sampleHandoff = (sampleReturn = false) => {
          fixture.frames = [];
          let sampledReturn = false;
          const sample = () => {
            const root = document.querySelector('.csw-workbench');
            if (root) {
              const rect = root.getBoundingClientRect();
              const visible =
                root.checkVisibility({ checkOpacity: true, checkVisibilityCSS: true }) &&
                rect.width > 0 &&
                rect.height > 0;
              // A slow runner can skip the short initial part of the easing.
              // Sample its real animation on the visible shell at a known time.
              const returning =
                sampleReturn && !sampledReturn && visible && !root.dataset.handoff
                  ? root.getAnimations().find((animation) => {
                      const frames = animation.effect?.getKeyframes();
                      return frames?.[0]?.opacity === '0.55' && frames.at(-1)?.opacity === '1';
                    })
                  : null;
              if (returning) {
                sampledReturn = true;
                returning.pause();
                returning.currentTime = 32;
              }
              const style = getComputedStyle(root);
              fixture.frames.push({
                visible,
                opacity: Number(style.opacity),
                x: new DOMMatrixReadOnly(style.transform).m41,
                scale: new DOMMatrixReadOnly(style.transform).m11,
              });
              returning?.play();
            }
            fixture.sampleFrame = requestAnimationFrame(sample);
          };
          sample();
        };
      });
      const workbench = page.locator('.csw-workbench');
      await page.getByRole('button', { name: '添加快捷指令', exact: true }).waitFor();
      const samples = async () =>
        page.evaluate(() => {
          cancelAnimationFrame(window.workbenchFixture.sampleFrame);
          return window.workbenchFixture.frames.filter((frame) => frame.visible);
        });
      for (const inside of ['sidebar', 'overlay']) {
        await page.evaluate((inside) => {
          const state = window.workbenchFixture.handoff;
          state.mainPlacement = state.features[0].placement = inside;
          state.features[0].reveal++;
        }, inside);
        await page.waitForTimeout(850);
        await page.evaluate(() => window.__companionFloatingPanel.setOpen(true));
        await page.waitForTimeout(300);
        assert.equal(await workbench.isVisible(), true);
        await page.evaluate(() => {
          const fixture = window.workbenchFixture;
          fixture.sampleHandoff();
          fixture.handoff.pendingPlacement = 'desktop';
          fixture.handoff.features[0].pending = {
            owner: 'outside',
            placement: 'desktop',
            ready: false,
          };
        });
        await page.waitForFunction(
          () => document.querySelector('.csw-workbench')?.dataset.handoff === 'out',
        );
        await page.waitForTimeout(240);
        const leaving = await samples();
        assert.ok(
          leaving.some(
            (frame) =>
              frame.opacity < 0.95 && frame.opacity > 0.55 && frame.x > 0 && frame.scale < 1,
          ),
          `${inside}: visible departure frames`,
        );
        await page.evaluate(() => {
          const state = window.workbenchFixture.handoff;
          state.mainPlacement = state.features[0].placement = 'desktop';
          state.features[0].owner = 'outside';
          state.pendingPlacement = state.features[0].pending = null;
        });
        await page.waitForFunction(
          () => document.querySelector('[data-companion-stepwise-root]')?.style.display === 'none',
        );
        await page.evaluate((inside) => {
          const state = window.workbenchFixture.handoff;
          state.pendingPlacement = inside;
          state.features[0].pending = { owner: 'inside', placement: inside, ready: true };
        }, inside);
        await page.waitForFunction(
          () => document.querySelector('.csw-workbench')?.dataset.handoff === 'out',
        );
        await page.evaluate((inside) => {
          const fixture = window.workbenchFixture;
          fixture.sampleHandoff(true);
          const state = fixture.handoff;
          state.mainPlacement = state.features[0].placement = inside;
          state.features[0].owner = 'inside';
          state.pendingPlacement = state.features[0].pending = null;
        }, inside);
        await page.waitForFunction(() => {
          const root = document.querySelector('.csw-workbench');
          return (
            root?.checkVisibility() &&
            root.getBoundingClientRect().height > 0 &&
            root.getAttribute('aria-busy') === 'false'
          );
        });
        await page.waitForFunction(() => {
          const { frames } = window.workbenchFixture;
          const last = frames.at(-1);
          return (
            last?.visible &&
            last.opacity === 1 &&
            last.x === 0 &&
            frames.some((frame) => frame.visible && frame.opacity < 0.95 && frame.x > 0)
          );
        });
        const returning = await samples();
        assert.ok(
          returning.some(
            (frame) =>
              frame.opacity < 0.95 && frame.opacity > 0.55 && frame.x > 0 && frame.scale < 1,
          ),
          `${inside}: visible return frames follow the departure path in reverse`,
        );
        assert.equal(returning.at(-1).opacity, 1);
        assert.equal(returning.at(-1).x, 0);
        assert.equal(await page.getByText('正在移到新位置…', { exact: true }).count(), 0);
        assert.equal(await page.getByText('功能正在交接，请稍后重试', { exact: true }).count(), 0);
      }
    },
  ],
  [
    'closed independent views release sidebar space and disabled tools stay closed on click',
    async (page) => {
      await mode(page, true);
      await page.evaluate(() => {
        const original = window.__companionHostRequest;
        const fixture = window.workbenchFixture;
        const state = {
          mainManaged: true,
          mainPlacement: 'sidebar',
          pendingPlacement: null,
          features: ['outline', 'next', 'board', 'model'].map((id) => ({
            id,
            placement: id === 'model' ? 'edge' : 'sidebar',
            open: false,
            pending: null,
            owner: id,
            reveal: 0,
          })),
          appearance: { themes: { sidebar: { theme: 'matte' } } },
        };
        fixture.reopened = [];
        window.__companionHostRequest = (raw) => {
          const { id, path, payload } = JSON.parse(raw);
          if (
            path === '/features' &&
            payload.op === 'read' &&
            ['outline', 'next'].includes(payload.id)
          ) {
            queueMicrotask(() =>
              window.__companionDesktop.complete(id, {
                snapshot: window.__companionFloatingPanel.exportPanelState(),
              }),
            );
            return;
          }
          if (path !== '/features' || !['state', 'reveal'].includes(payload.op))
            return original(raw);
          if (payload.op === 'reveal') {
            fixture.reopened.push(payload.id);
            const feature = state.features.find((f) => f.id === payload.id);
            feature.open = true;
            feature.reveal++;
          }
          queueMicrotask(() => window.__companionDesktop.complete(id, structuredClone(state)));
        };
      });
      await page.waitForFunction(
        () =>
          ![...document.querySelectorAll('[data-palboo-dock]')].some(
            (n) => n.getBoundingClientRect().width > 0,
          ),
      );
      assert.equal(await page.locator('[data-palboo-features-root]').count(), 0);
      await syncSettings(page, {
        enabled: false,
        answerOutlineEnabled: false,
        taskBoardEnabled: false,
        modelControlEnabled: true,
      });
      await page.getByRole('button', { name: 'Palboo', exact: true }).press('Enter');
      await settle(page);
      assert.equal(await page.locator('[data-palboo-features-root]').count(), 0);
      assert.ok(
        await page.evaluate(
          () =>
            ![...document.querySelectorAll('[data-palboo-dock]')].some(
              (n) => n.getBoundingClientRect().width > 0,
            ),
        ),
      );
      assert.deepEqual(await page.evaluate(() => window.workbenchFixture.reopened), []);
      await syncSettings(page, { enabled: true, answerOutlineEnabled: true });
      const launcher = page.getByRole('button', { name: 'Palboo', exact: true });
      await launcher.press('Enter');
      await page.waitForFunction(() => window.workbenchFixture.reopened.length >= 2);
      for (const id of ['outline', 'next']) await page.locator(`[data-pane-tab="${id}"]`).waitFor();
      // Once the group is open, the same gesture just toggles its visibility.
      await launcher.press('Enter');
      await settle(page);
      assert.deepEqual(await page.evaluate(() => window.workbenchFixture.reopened), [
        'outline',
        'next',
      ]);
    },
    { advanceInitialOutline: true },
  ],

  [
    '大纲保留编号后单字与空格开头的混排标题',
    async (page) => {
      const headings = [
        '1．先核对现有资料，再准备本轮需要的输入。',
        '2．旧资料保留，并清楚标注适用范围。',
        '3．给 Example 的第一份输入应是需求材料，不需要先写好完整设计系统。',
        '四、用 API 完成本轮需要的内容处理。',
        '(5) 用 CLI 核对实际生成的结果。',
        '6. A guide for the next stage.',
        ...['七、', '八．', '（9）', '(10)', '11)', '12.'].flatMap((prefix) =>
          ['用 API 验证', 'A B guide', '检查中英混排'].map((title) => prefix + ' ' + title),
        ),
      ];
      await page.evaluate((headings) => {
        const answer = document.querySelector('#answer');
        answer.replaceChildren();
        const titles = [
          ...headings,
          '7．',
          '(10)',
          '七、',
          '只有一段加粗的解释文字，并不是章节标题。',
        ];
        for (const [index, title] of titles.entries()) {
          const paragraph = document.createElement('p');
          const plain = index >= 6 && index < headings.length && index % 2 === 1;
          const label = plain ? paragraph : paragraph.appendChild(document.createElement('strong'));
          const span = label.appendChild(document.createElement('span'));
          span.textContent = title;
          const body = document.createElement('p');
          body.textContent = '这是一段用于验证大纲解析和定位的合成正文。'.repeat(8);
          answer.append(paragraph, body);
        }
        window.__companionFloatingPanel.scan();
      }, headings);
      await page.waitForFunction(() =>
        window.__companionFloatingPanel.state.outlineItems.some((item) =>
          item.text.startsWith('1．先'),
        ),
      );
      assert.deepEqual(
        await page.evaluate(() =>
          window.__companionFloatingPanel.state.outlineItems.map((item) => item.text),
        ),
        headings,
      );
      await mode(page, true);
      await page.locator('[data-view-body="outline"] [data-outline-id]').nth(2).click();
      assert.equal(
        await page.locator('#answer .companion-stepwise-outline-target-flash').textContent(),
        headings[2],
      );
    },
    { advanceInitialOutline: true },
  ],
  [
    'feature layout clears stale split handles during surface handoff',
    async (page) => {
      const { build } = await import('esbuild');
      const result = await build({
        stdin: {
          contents:
            "import { installFeatureLayout } from './ui/surfaces/workspace/layout.js'; window.installLayoutFixture = installFeatureLayout;",
          resolveDir: root,
        },
        bundle: true,
        write: false,
        format: 'iife',
      });
      await page.addScriptTag({ content: result.outputFiles[0].text });
      await page.evaluate(() => {
        const root = document.createElement('div');
        document.body.append(root);
        const layout = window.installLayoutFixture(root, {
          save: async () => {},
          error: (error) => {
            throw error;
          },
        });
        const items = ['outline', 'board'].map((id) => ({
          id,
          active: true,
          node: document.createElement('div'),
        }));
        items[0].node.innerHTML =
          '<section><div role="separator" data-inner-separator></div></section>';
        const saved = {
          axis: 'vertical',
          groups: items.map(({ id }) => ({ ids: [id], active: id, weight: 1 })),
        };
        layout.update(items, 'sidebar', saved);
        if (root.querySelectorAll('.csw-feature-panes > [role="separator"]').length !== 1)
          throw Error('split missing');
        if (root.querySelector('[data-inner-separator]').hasAttribute('aria-valuenow'))
          throw Error('nested feature separator modified');
        layout.update([], 'desktop', saved);
        if (root.querySelector('.csw-feature-panes').children.length)
          throw Error('stale split remains');
        layout.update(items, 'sidebar', saved);
        if (root.querySelectorAll('.csw-feature-panes > section').length !== 2)
          throw Error('split not restored');
        layout.destroy();
        root.remove();
      });
    },
    { advanceInitialOutline: true },
  ],
  [
    'scaled feature arrangement preserves preview, allocations and CSS resize limits',
    async (page) => {
      const { build } = await import('esbuild');
      const result = await build({
        stdin: {
          contents:
            "import { installFeatureLayout } from './ui/surfaces/workspace/layout.js'; window.installScaledLayout = installFeatureLayout;",
          resolveDir: root,
        },
        bundle: true,
        write: false,
        format: 'iife',
      });
      await page.addScriptTag({ content: result.outputFiles[0].text });
      await page.setViewportSize({ width: 1500, height: 1000 });
      const scope = page.locator('#scaled-feature-fixture');
      const startDrag = async (name, destination, right = false) => {
        const source = await scope.getByRole('tab', { name, exact: true }).boundingBox();
        const target = await scope.locator(destination).boundingBox();
        await page.mouse.move(source.x + source.width / 2, source.y + source.height / 2);
        await page.mouse.down();
        await page.mouse.move(
          target.x + (right ? target.width - 12 : target.width / 2),
          target.y + target.height / 2,
          { steps: 10 },
        );
        return target;
      };
      for (const zoom of [0.8, 1, 1.2]) {
        await page.evaluate((zoom) => {
          const root = document.createElement('div');
          root.id = 'scaled-feature-fixture';
          root.className = 'csw-workbench';
          root.style.cssText =
            'position:fixed;left:12px;top:12px;width:1000px;height:700px;z-index:999999;display:flex;flex-direction:column;border:2px solid transparent;box-sizing:border-box;background:#fff;';
          root.style.zoom = String(zoom);
          document.body.append(root);
          const layout = window.installScaledLayout(root, {
            save: async (_surface, value) => {
              window.scaledSaved = structuredClone(value);
            },
            error: (error) => {
              throw error;
            },
          });
          const panes = root.querySelector('.csw-feature-panes');
          panes.style.padding = '0';
          const items = ['outline', 'board', 'next'].map((id) => ({
            id,
            active: true,
            node: document.createElement('div'),
          }));
          window.scaledLayout = layout;
          window.scaledItems = items;
          window.scaledSaved = null;
          layout.update(items, 'desktop', {
            axis: 'vertical',
            groups: items.map(({ id }) => ({ ids: [id], active: id, weight: 1 })),
          });
        }, zoom);
        await settle(page);
        const before = await scope.locator('[data-pane="next"]').boundingBox();
        const target = await startDrag('任务清单', '[data-pane="outline"]');
        const preview = await scope.locator('.csw-drop-preview:not([hidden])').boundingBox();
        for (const key of ['x', 'y', 'width', 'height'])
          near(preview[key], target[key], `zoom ${zoom}: preview ${key}`);
        await page.mouse.up();
        await page.waitForFunction(() => window.scaledSaved?.groups.length === 2);
        assert.deepEqual(
          await page.evaluate(() => window.scaledSaved.groups.map((g) => g.weight)),
          [2, 1],
        );
        const after = await scope.locator('[data-pane="next"]').boundingBox();
        near(
          (after.height - before.height) / zoom,
          8 / 3,
          'unrelated allocation only recovers its share of the removed separator',
        );
        const divider = scope.locator('.csw-feature-panes > [role="separator"]');
        await divider.focus();
        const first = await scope.locator('[data-pane="board"]').boundingBox();
        await divider.press('ArrowDown');
        const grown = await scope.locator('[data-pane="board"]').boundingBox();
        near((grown.height - first.height) / zoom, 16, 'keyboard resize uses CSS pixels');
        await divider.press('ArrowUp');
        const handle = await divider.boundingBox();
        await page.mouse.move(handle.x + handle.width / 2, handle.y + handle.height / 2);
        await page.mouse.down();
        await divider.dispatchEvent('pointermove', { pointerId: 97, clientY: handle.y + 80 });
        await divider.dispatchEvent('pointerup', { pointerId: 97 });
        assert.equal(await divider.getAttribute('data-resizing'), 'true');
        near(
          (await scope.locator('[data-pane="board"]').boundingBox()).height,
          first.height,
          'a second pointer does not resize the divider',
        );
        for (const distance of [48, -48]) {
          await page.mouse.move(
            handle.x + handle.width / 2,
            handle.y + handle.height / 2 + distance,
          );
          const resized = await scope.locator('[data-pane="board"]').boundingBox();
          near(
            (resized.height - first.height) / zoom,
            distance / zoom,
            `zoom ${zoom}: pointer travel ${distance} converts to layout pixels`,
          );
        }
        await page.evaluate(() => window.dispatchEvent(new Event('blur')));
        await page.mouse.up();
        near(
          (await scope.locator('[data-pane="board"]').boundingBox()).height,
          first.height,
          'interrupted drag restores the original split',
        );
        const donor = await scope.locator('[data-pane="next"]').boundingBox();
        // Cross the reading minimum while leaving room above the merge gesture.
        const foldDistance = donor.height - 76 * zoom;
        await page.mouse.move(handle.x + handle.width / 2, handle.y + handle.height / 2);
        await page.mouse.down();
        await page.mouse.move(
          handle.x + handle.width / 2,
          handle.y + handle.height / 2 + foldDistance,
          { steps: 10 },
        );
        await page.mouse.up();
        const minimum = await scope.locator('[data-pane="next"]').boundingBox();
        near(minimum.height / zoom, 36, 'pointer resize preserves the complete folded row');
        assert.equal(
          await scope.locator('[data-pane="next"] .csw-feature-content').evaluate((e) => e.inert),
          true,
          'folded content cannot receive interactions',
        );
        await scope.getByRole('tab', { name: '下一步建议', exact: true }).press('Enter');
        const reopened = await scope.locator('[data-pane="next"]').boundingBox();
        assert.ok(reopened.height / zoom >= 120, 'opening restores readable content');
        assert.equal(
          await scope.locator('[data-pane="next"] .csw-feature-content').evaluate((e) => e.inert),
          false,
        );
        await page.evaluate(() => {
          window.scaledLayout.destroy();
          const root = document.getElementById('scaled-feature-fixture');
          const layout = window.installScaledLayout(root, {
            save: async (_surface, value) => {
              window.scaledSaved = structuredClone(value);
            },
            error: (error) => {
              throw error;
            },
          });
          root.querySelector('.csw-feature-panes').style.padding = '0';
          window.scaledSaved = null;
          window.scaledLayout = layout;
          layout.update(window.scaledItems, 'desktop', {
            axis: 'horizontal',
            groups: [
              { ids: ['outline'], active: 'outline', weight: 1 },
              { ids: ['board', 'next'], active: 'board', weight: 4 },
            ],
          });
        });
        await settle(page);
        await startDrag('下一步建议', '[data-pane="outline"]', true);
        assert.equal(
          await scope.locator('.csw-drop-preview').isVisible(),
          false,
          'a too-small target cannot squeeze unrelated panes',
        );
        await page.mouse.up();
        assert.equal(await page.evaluate(() => window.scaledSaved), null);
        await page.evaluate(() => {
          window.scaledLayout.destroy();
          document.getElementById('scaled-feature-fixture').remove();
        });
      }
    },
    { advanceInitialOutline: true },
  ],
  [
    'launcher location follows committed surfaces instead of the default click action',
    async (page) => {
      const menu = page.locator('[data-palboo-launcher-menu]');
      const assertLocation = async (location) => {
        await page.waitForFunction((location) => {
          const launcher = document.querySelector('[data-palboo-launcher]')?.shadowRoot;
          const menu = launcher?.querySelector('[data-palboo-launcher-menu]')?.shadowRoot;
          return menu?.querySelector('[aria-current="true"]')?.dataset.action === location;
        }, location);
        assert.equal(await menu.locator('[aria-current="true"]').count(), 1);
        assert.equal(
          await menu.locator('[data-action=settings]').getAttribute('aria-current'),
          'false',
        );
      };
      await page.evaluate(() => {
        const api = window.__companionFloatingPanel;
        api.syncPanelPreferences(api.panelPreferences(), 81, false, { action: 'settings' });
      });
      await assertLocation('inside');
      // Legacy window round trips must also update the mark without rewriting the gesture.
      for (const detached of [true, false]) {
        await page.evaluate(
          (detached) => window.__companionFloatingPanel.setDetached(detached),
          detached,
        );
        await assertLocation(detached ? 'outside' : 'inside');
      }
      await pausePageClock(page);
      await page.evaluate(() => {
        const original = window.__companionHostRequest;
        window.workbenchFixture.location = { mainPlacement: 'sidebar', pendingPlacement: null };
        window.__companionHostRequest = (raw) => {
          const { id, path, payload } = JSON.parse(raw);
          if (path !== '/features' || payload.op !== 'state') return original(raw);
          const fixture = window.workbenchFixture;
          const location = fixture.location;
          fixture.polledLocation = location;
          queueMicrotask(() =>
            window.__companionDesktop.complete(id, {
              mainManaged: true,
              ...location,
              features: [
                {
                  id: 'outline',
                  placement: location.mainPlacement,
                  open: false,
                  owner: 'fixture',
                  pending: null,
                },
              ],
              appearance: { themes: {} },
            }),
          );
        };
      });
      for (const [mainPlacement, pendingPlacement] of [
        ['sidebar', 'desktop'],
        ['sidebar', null], // failed/cancelled move retains the source
        ['desktop', null],
        ['desktop', 'sidebar'],
        ['overlay', null],
        ['sidebar', null],
      ]) {
        const location = { mainPlacement, pendingPlacement };
        await page.evaluate((next) => {
          window.workbenchFixture.location = next;
          window.workbenchFixture.polledLocation = null;
        }, location);
        // Let the no-heartbeat fallback read this state even when the visible mark stays put.
        await page.clock.runFor(3750);
        assert.deepEqual(
          await page.evaluate(() => window.workbenchFixture.polledLocation),
          location,
        );
        await assertLocation(mainPlacement === 'desktop' ? 'outside' : 'inside');
      }
      assert.equal(
        await page.evaluate(() => window.__companionFloatingPanel.state.launcherAction),
        'settings',
      );
    },
    { advanceInitialOutline: true },
  ],
  [
    'rail launcher waits only for available double-click actions',
    async (page) => {
      await mode(page, false);
      await pausePageClock(page);
      let revision = 50;
      for (const supported of [false, null, true]) {
        for (const doubleAction of ['toggle', 'outside', 'settings', 'inside']) {
          await page.evaluate(
            ({ supported, doubleAction, revision }) => {
              const p = window.__companionFloatingPanel;
              if (supported === null) delete p.state.settings.popoutSupported;
              else p.state.settings.popoutSupported = supported;
              p.syncPanelPreferences(p.panelPreferences(), revision, false, {
                action: 'inside',
                doubleAction,
              });
              p.setOpen(false);
            },
            { supported, doubleAction, revision: revision++ },
          );
          await page.clock.runFor(600);
          const immediate = await page.evaluate(() => {
            document
              .querySelector('[data-palboo-launcher]')
              .shadowRoot.querySelector('button')
              .dispatchEvent(new MouseEvent('click', { detail: 1 }));
            return window.__companionFloatingPanel.state.open;
          });
          const delayed = supported === true || ['settings', 'inside'].includes(doubleAction);
          const label = `${supported}/${doubleAction}`;
          assert.equal(immediate, !delayed, `first click: ${label}`);
          await page.clock.runFor(99);
          assert.equal(
            await page.evaluate(() => window.__companionFloatingPanel.state.open),
            !delayed,
            `before double-click delay: ${label}`,
          );
          await page.clock.runFor(1);
          assert.equal(await page.evaluate(() => window.__companionFloatingPanel.state.open), true);
        }
      }
      await page.evaluate(() => {
        const p = window.__companionFloatingPanel;
        p.state.settings.popoutSupported = false;
        p.syncPanelPreferences(p.panelPreferences(), 100, false, {
          action: 'inside',
          doubleAction: 'settings',
        });
        p.setOpen(false);
      });
      await page.clock.runFor(600);
      const click = (detail) =>
        page.evaluate((detail) => {
          document
            .querySelector('[data-palboo-launcher]')
            .shadowRoot.querySelector('button')
            .dispatchEvent(new MouseEvent('click', { detail }));
        }, detail);
      await click(1);
      await page.clock.runFor(40);
      await click(2);
      await page.clock.runFor(600);
      assert.equal(await page.evaluate(() => window.__companionFloatingPanel.state.open), false);
      assert.equal(
        await page.evaluate(
          () => window.workbenchFixture.requests.filter((r) => r.path === '/settings/open').length,
        ),
        1,
        'custom double click remains available without native window support',
      );
    },
    { virtualClock: true },
  ],
  [
    'rail launcher replaces capsule and survives navigation without duplicating the workspace',
    async (page) => {
      await mode(page, true);
      const icon = page.getByRole('button', { name: 'Palboo', exact: true });
      await icon.waitFor();
      assert.equal(await page.evaluate(() => window.__companionFloatingPanel.state.open), true);
      assert.equal(await icon.getAttribute('aria-pressed'), null);
      await page.mouse.move(200, 0);
      assert.equal(
        await icon.evaluate((node) => getComputedStyle(node).backgroundColor),
        'rgba(0, 0, 0, 0)',
      );
      await icon.press('Enter');
      await page.waitForFunction(() => !window.__companionFloatingPanel.state.open);
      assert.equal(await page.locator('.csw-fab:not(.csw-launcher-face)').isVisible(), false);
      assert.equal(await page.evaluate(() => window.__companionFloatingPanel.state.open), false);
      await icon.press('Enter');
      await page.waitForFunction(() => window.__companionFloatingPanel.state.dockStatus === 'open');
      assert.equal(await page.locator('[data-companion-stepwise-root]').count(), 1);
      await settle(page);
      const work = await page.evaluate(async () => {
        const panel = window.__companionFloatingPanel;
        const thread = document.querySelector('.thread-scroll-container');
        panel.samplePerformance();
        for (let i = 0; i < 20; i++) {
          thread.append(...Array.from({ length: 10 }, () => document.createElement('span')));
          await new Promise(requestAnimationFrame);
        }
        return panel.samplePerformance().work;
      });
      assert.equal(
        work['dock-layout']?.count ?? 0,
        0,
        'changing reply nodes does not move the dock',
      );
      assert.equal(
        work['launcher-rail']?.count ?? 0,
        0,
        'changing reply nodes does not rescan the rail',
      );
      await page.evaluate(() => {
        const rail = document.querySelector('nav');
        rail.querySelector('[data-palboo-launcher]').remove();
        rail.replaceWith(rail.cloneNode(true));
      });
      await icon.waitFor();
      assert.equal(await icon.count(), 1);
      await mode(page, false);
      await icon.press('Enter');
      await page.waitForFunction(() => window.__companionFloatingPanel.state.open);
      assert.equal(await page.locator(slotSelector).count(), 0);
      await icon.press('Space');
      await page.locator('.csw-workbench-face').waitFor({ state: 'hidden' });
      await page.evaluate(() => {
        const original = window.__companionHostRequest;
        window.workbenchFixture.detaches = [];
        window.__companionHostRequest = (raw) => {
          const input = JSON.parse(raw);
          if (input.path !== '/panel/detach') return original(raw);
          window.workbenchFixture.detaches.push(input.payload.ui);
          queueMicrotask(() => window.__companionDesktop.complete(input.id, { ok: true }));
        };
      });
      await mode(page, true);
      // Replay trusted Chromium input with its original timestamps. Scheduling the
      // driver late must not turn a timely second press into two separate clicks.
      const input = await page.context().newCDPSession(page);
      let gestureStart = Date.now() / 1000 - 2;
      for (const expanded of [false, true]) {
        await page.evaluate((open) => window.__companionFloatingPanel.setOpen(open), expanded);
        const count = await page.evaluate(() => window.workbenchFixture.detaches.length);
        await icon.hover();
        const rect = await icon.boundingBox();
        const click = (type, offsetMs, clickCount) =>
          input.send('Input.dispatchMouseEvent', {
            type,
            x: rect.x + rect.width / 2,
            y: rect.y + rect.height / 2,
            button: 'left',
            buttons: type === 'mousePressed' ? 1 : 0,
            clickCount,
            timestamp: gestureStart + offsetMs / 1000,
          });
        // Check the actual open state on the next timer turn after this late release.
        await icon.evaluate((button) => {
          window.workbenchFixture.afterQueuedClick = new Promise((resolve) => {
            button.addEventListener(
              'click',
              (event) => {
                const age = performance.now() - event.timeStamp;
                setTimeout(
                  () => resolve({ age, open: window.__companionFloatingPanel.state.dockOpen }),
                  0,
                );
              },
              { once: true },
            );
          });
        });
        await click('mousePressed', 0, 1);
        await click('mouseReleased', 10, 1);
        const delivered = await page.evaluate(() => window.workbenchFixture.afterQueuedClick);
        assert.ok(
          delivered.age >= 100,
          'release was already queued for a full single-click window',
        );
        assert.equal(delivered.open, !expanded, 'late delivery must not start another 100ms wait');
        await click('mousePressed', 190, 2);
        await click('mouseReleased', expanded ? 580 : 370, 2);
        await page.waitForFunction(
          (previous) => window.workbenchFixture.detaches.length === previous + 1,
          count,
        );
        assert.equal(await page.evaluate(() => window.workbenchFixture.detaches.length), count + 1);
        assert.equal(
          await page.evaluate(() => window.workbenchFixture.detaches.at(-1).dockOpen),
          expanded,
        );
        gestureStart += 1;
      }
      await input.detach();
      await icon.press('Alt+Enter');
      await page.waitForFunction(() => window.workbenchFixture.detaches.length === 3);
      assert.equal(await page.evaluate(() => window.workbenchFixture.detaches.length), 3);
      const settingsCount = await page.evaluate(
        () => window.workbenchFixture.requests.filter((r) => r.path === '/settings/open').length,
      );
      await icon.click({ button: 'right' });
      await page.waitForFunction(
        (count) =>
          window.workbenchFixture.requests.filter((r) => r.path === '/settings/open').length ===
          count + 1,
        settingsCount,
      );
      await page.evaluate(() => {
        const api = window.__companionFloatingPanel;
        api.syncPanelPreferences(api.panelPreferences(), 42, false, {
          action: 'inside',
          doubleAction: 'settings',
          contextAction: 'inside',
          language: 'zh-CN',
        });
      });
      await icon.dblclick({ delay: 40 });
      await page.waitForFunction(
        (count) =>
          window.workbenchFixture.requests.filter((r) => r.path === '/settings/open').length ===
          count + 2,
        settingsCount,
      );
      assert.equal(
        await page.evaluate(() => window.workbenchFixture.detaches.length),
        3,
        'custom double click does not also detach',
      );
      await icon.click({ button: 'right' });
      assert.equal(
        await page.evaluate(
          () => window.workbenchFixture.requests.filter((r) => r.path === '/settings/open').length,
        ),
        settingsCount + 2,
        'custom right click does not open settings',
      );
      for (const action of ['settings', 'outside']) {
        await page.evaluate((action) => {
          const api = window.__companionFloatingPanel;
          api.syncPanelPreferences(api.panelPreferences(), 43, false, {
            action,
            doubleAction: 'inside',
            contextAction: 'settings',
            language: 'zh-CN',
          });
        }, action);
        await icon.dblclick({ delay: 180 });
        await page.waitForTimeout(550);
        assert.equal(
          await page.evaluate(() => window.workbenchFixture.detaches.length),
          3,
          'slow custom double does not commit single outside',
        );
        assert.equal(
          await page.evaluate(
            () =>
              window.workbenchFixture.requests.filter((r) => r.path === '/settings/open').length,
          ),
          settingsCount + 2,
          'slow custom double does not commit single settings',
        );
      }
      await page.evaluate(() => {
        const api = window.__companionFloatingPanel;
        api.syncPanelPreferences(api.panelPreferences(), 44, false, { action: 'inside' });
      });
      await page.evaluate(() => window.__companionFloatingPanel.setOpen(false));
      await page.evaluate(() => {
        window.workbenchFixture.rail = document.querySelector('nav');
        window.workbenchFixture.rail.remove();
      });
      await icon.waitFor({ state: 'hidden' });
      assert.equal(
        await page.locator('.csw-fab:not(.csw-launcher-face)').isVisible(),
        false,
        'missing navigation never restores capsule',
      );
      assert.equal(await page.locator('.csw-popover').isVisible(), false);
      await page.evaluate(() => document.body.append(window.workbenchFixture.rail));
      await icon.press('Enter');
      await page.waitForFunction(() => window.__companionFloatingPanel.state.open);
      await page.evaluate(() => window.__companionFloatingPanel.destroy());
      assert.equal(await page.locator('[data-palboo-launcher]').count(), 0);
    },
  ],
  [
    'native App Chat sidebar and popout follow the active page over a retained Work editor',
    async (page) => {
      await mode(page, true);
      const slot = page.locator(slotSelector);
      for (const marker of [
        'data-question-transcript',
        'data-codex-composer-request-navigation',
        'data-codex-composer-request',
      ]) {
        // Start each recovery with two indistinguishable editors. Replacing the second with a
        // marked request card restores the same chat without moving or writing to its editor.
        await page.evaluate(() => {
          document.getElementById('fixture-extra-editor')?.remove();
          const editor = document.querySelector('#composer-form .ProseMirror');
          const extra = document.createElement('div');
          extra.id = 'fixture-extra-editor';
          extra.append(editor.cloneNode(false));
          editor.after(extra);
          window.workbenchFixture.primaryEditor = editor;
        });
        await slot.waitFor({ state: 'detached' });
        if (marker === 'data-question-transcript') {
          const refused = await page.evaluate(async () => {
            const api = window.__companionFloatingPanel;
            const editors = [...document.querySelectorAll('#composer-form .ProseMirror')];
            const drafts = editors.map((editor) => editor.textContent);
            const reply = await api.panelCommand({
              ...api.exportPanelState(),
              kind: 'quick-fill',
              index: 0,
              submit: true,
            });
            return (
              !reply.ok &&
              editors.length === 2 &&
              editors.every((editor, index) => editor.textContent === drafts[index]) &&
              window.submitCount === 0
            );
          });
          assert.ok(refused, 'two genuine editors must reject even a current quick prompt');
        }
        await page.evaluate((marker) => {
          const extra = document.getElementById('fixture-extra-editor');
          const card = extra.cloneNode(true);
          card.setAttribute(marker, '');
          extra.replaceWith(card);
        }, marker);
        await slot.waitFor({ state: 'visible' });
        assert.equal(await slot.count(), 1, marker);
        assert.equal(
          await page.evaluate(
            () =>
              window.workbenchFixture.primaryEditor ===
              document.querySelector('#composer-form .ProseMirror'),
          ),
          true,
          marker,
        );
      }
      await page.locator('#fixture-extra-editor').evaluate((node) => node.remove());
      const stale = await page.evaluate(() => window.__companionFloatingPanel.exportPanelState());
      await page.evaluate((nativeChatTurn) => {
        const work = document.querySelector('#fixture-host-content');
        work.dataset.appShellActivePage = 'false';
        work.querySelector('.ProseMirror').textContent = 'Work draft';
        // App Chat 与 Work 同一 document，可在切换时同时留有具备几何尺寸的内容。
        const row = work.parentElement;
        const page = document.createElement('section');
        page.style.cssText = work.style.cssText;
        page.id = 'ordinary-app-chat';
        const thread = document.createElement('div');
        thread.className = 'thread-scroll-container';
        thread.style.cssText = 'flex:1;min-height:0;height:auto';
        thread.innerHTML = nativeChatTurn;
        const form = work.querySelector('form').cloneNode(true);
        thread.querySelector('.markdownContent-native-chat p').textContent =
          '这是一段用来量测原生聊天目录和浮窗投影的合成答复。'.repeat(20);
        const answer = thread.querySelector('.markdownContent-native-chat');
        for (const editable of ['false', 'true']) {
          const block = document.createElement('div');
          block.setAttribute('data-markdown-copy-content', '');
          const mirror = document.createElement('div');
          mirror.className = 'ProseMirror';
          mirror.contentEditable = editable;
          mirror.textContent = '合成 Markdown 表格';
          block.append(mirror);
          answer.append(block);
        }
        form.id = 'native-chat-form';
        form.querySelector('.ProseMirror').textContent = 'Chat draft';
        form.setAttribute('data-above-composer-conversation-id', 'native-chat-owner');
        page.append(thread, form);
        row.append(page);
        // 原生 Chat 的回复标记和共同横排足以定位；这个承载没有旧 Work frame。
        document.querySelector('.workspace').classList.remove('app-shell-main-content-frame');
      }, nativeChatTurn);
      await page.waitForSelector('#ordinary-app-chat + [data-palboo-dock][data-expanded="true"]');
      const markdownBlock = page.locator('#ordinary-app-chat [data-markdown-copy-content]').last();
      const block = await markdownBlock.elementHandle();
      const beforeDrop = await block.evaluate((node) => {
        node.removeAttribute('data-markdown-copy-content');
        return window.__companionFloatingPanel.state.scans;
      });
      await slot.waitFor({ state: 'detached' });
      // Let the already mounted, ambiguous reply be observed before publishing its marker.
      await page.waitForFunction((previous) => {
        const s = window.__companionFloatingPanel.state;
        return (
          s.scans > previous &&
          s.activeContext.paneRoot ===
            document.querySelector('#ordinary-app-chat .thread-scroll-container') &&
          !s.timer &&
          !s.outlineRefreshPromise
        );
      }, beforeDrop);
      await block.evaluate((node) => node.setAttribute('data-markdown-copy-content', ''));
      await page.waitForSelector('#ordinary-app-chat + [data-palboo-dock][data-expanded="true"]');
      try {
        await page.waitForFunction(() => {
          const s = window.__companionFloatingPanel.state;
          return (
            s.activeContext.sessionId === 'native-chat-owner' &&
            s.outlineContext?.sessionId === s.activeContext.sessionId &&
            s.outlineContext.generation === s.activeContext.generation &&
            s.outlineItems.some((item) => item.text === '原生 Chat 标题')
          );
        });
      } catch (error) {
        const diagnostic = await page
          .evaluate(() => {
            const state = window.__companionFloatingPanel.state;
            const chat = document.querySelector('#ordinary-app-chat .thread-scroll-container');
            const owners = new Map([
              ['native-chat-owner', 'chat'],
              ['fixture-thread-a', 'work'],
              ['pane:anchor:main', 'pane'],
              ['', 'none'],
            ]);
            const owner = (id) => owners.get(id || '') || 'other';
            return {
              chatRoot: state.activeContext.paneRoot === chat,
              owner: owner(state.activeContext.sessionId),
              generation: state.activeContext.generation,
              outlineOwner: owner(state.outlineContext?.sessionId),
              outline: state.outlineStatus,
              items: state.outlineItems.length,
              pendingOutline: Boolean(state.outlineRefreshPromise),
              scan: state.scanStatus,
              busy: state.scanBusy,
              scheduled: Boolean(state.timer),
              scans: state.scans,
              request: state.bridgeStatus,
              pendingRequests: window.__companionDesktop.pending(),
              unexpectedRequests: window.workbenchFixture.unexpected.length,
              recent: state.diagnostics
                .filter(({ event }) => event === 'context:changed' || event.startsWith('scan:'))
                .slice(-8)
                .map(({ event, details }) =>
                  event === 'context:changed' ? owner(details.sessionId) : event,
                ),
            };
          })
          .catch(() => null);
        console.error('Native Chat outline at timeout', diagnostic);
        throw error;
      }
      const { current, outlineContext } = await page.evaluate(() => {
        const api = window.__companionFloatingPanel;
        return { current: api.exportPanelState(), outlineContext: api.state.outlineContext };
      });
      assert.equal(current.context.sessionId, 'native-chat-owner');
      assert.deepEqual(outlineContext, current.context);
      assert.equal(current.outlineItems[0]?.text, '原生 Chat 标题');
      const pop = await createPopout(page, true);
      try {
        const projected = await pop.page.locator('[data-view-body="outline"]').innerText();
        assert.match(projected, /原生 Chat 标题/);
        assert.equal(
          await page
            .evaluate(
              (old) =>
                window.__companionFloatingPanel.panelCommand({
                  ...old,
                  kind: 'outline-jump',
                  id: old.outlineItems[0]?.id,
                }),
              stale,
            )
            .then((reply) => reply.ok),
          false,
        );
        assert.equal(await page.locator('[data-palboo-dock]').count(), 1);
        assert.equal(await page.locator('#composer-form .ProseMirror').innerText(), 'Work draft');
        assert.equal(
          await page.locator('#native-chat-form .ProseMirror').innerText(),
          'Chat draft',
        );
        assert.equal(await page.evaluate(() => window.submitCount), 0);
      } finally {
        await pop.page.close();
      }
    },
    { advanceInitialOutline: true },
  ],
  [
    'first sidebar opening in an already empty floating chat stays separate from retained Work',
    async (page) => {
      await mode(page, true);
      let revision = 10;
      const prefer = (kind, enabled) =>
        page.evaluate(
          ({ kind, enabled, revision }) => {
            const api = window.__companionFloatingPanel;
            api.syncPanelPreferences(
              {
                ...api.panelPreferences(),
                sidebarNewChat: kind === 'new-chat' ? enabled : !enabled,
                sidebarDots: kind === 'dots' ? enabled : !enabled,
              },
              revision,
              false,
            );
          },
          { kind, enabled, revision: ++revision },
        );
      for (const kind of ['new-chat', 'dots']) {
        for (const enabledBeforeMount of [false, true]) {
          const label = JSON.stringify({ kind, enabledBeforeMount });
          await prefer(kind, enabledBeforeMount);
          const work = await page.evaluate(() => {
            document.querySelector('#composer-form .ProseMirror').textContent =
              'retained Work draft';
            return window.__companionFloatingPanel.exportPanelState();
          });
          assert.equal(work.context.sessionId, 'fixture-thread-a', label);
          await mountChatSurface(page, 1000, kind);
          await settle(page);
          assert.deepEqual(
            await page.evaluate(() => {
              const api = window.__companionFloatingPanel;
              return [api.desktopStatus().pageKind, api.exportPanelState().context.sessionId];
            }),
            [kind, ''],
            label,
          );
          if (!enabledBeforeMount) {
            assert.equal(await page.locator('[data-palboo-dock]').count(), 0, label);
            await prefer(kind, true);
          }
          await page.waitForSelector('#foreground-chat [data-palboo-dock][data-expanded="true"]');
          assert.equal(await page.locator('[data-palboo-dock]').count(), 1, label);
          const result = await page.evaluate(async (work) => {
            const api = window.__companionFloatingPanel;
            const reply = await api.panelCommand({
              ...work,
              kind: 'quick-fill',
              index: 0,
              submit: true,
            });
            return {
              accepted: reply.ok,
              background: document.querySelector('#composer-form .ProseMirror').innerText,
              foreground: document.querySelector('#foreground-composer .ProseMirror').innerText,
              sends: window.submitCount,
            };
          }, work);
          assert.deepEqual(
            result,
            {
              accepted: false,
              background: 'retained Work draft',
              foreground: 'foreground draft',
              sends: 0,
            },
            label,
          );
          await page.evaluate(() => {
            document.querySelector('#foreground-chat').remove();
            window.__companionFloatingPanel.scan();
          });
          await page.waitForFunction(
            () =>
              window.__companionFloatingPanel.exportPanelState().context.sessionId ===
                'fixture-thread-a' && window.__companionFloatingPanel.state.dockStatus === 'open',
          );
        }
      }
    },
    { advanceInitialOutline: true },
  ],
  ...['new-chat', 'dots'].map((kind) => [
    `sidebar follows the independent ${kind} floating editor without inheriting the Work thread`,
    async (page) => {
      await mode(page, true);
      await openChatSurface(page);
      const key = kind === 'dots' ? 'sidebarDots' : 'sidebarNewChat';
      const other = kind === 'dots' ? 'sidebarNewChat' : 'sidebarDots';
      await page.evaluate(
        ({ kind, other }) => {
          const api = window.__companionFloatingPanel;
          const content = document.querySelector('#foreground-chat [data-palboo-chat-content]');
          content.querySelector('.thread-scroll-container').remove();
          if (kind === 'dots') content.classList.add('messaging-root', 'messaging-embedded');
          content.querySelector('.ProseMirror').textContent = 'foreground draft';
          api.syncPanelPreferences({ ...api.panelPreferences(), [other]: true }, 5, false);
          api.scan();
        },
        { kind, other },
      );
      await page.waitForFunction(
        () => document.querySelectorAll('[data-palboo-dock]').length === 0,
      );
      assert.equal(
        await page.evaluate(() => window.__companionFloatingPanel.desktopStatus().pageKind),
        kind,
      );
      assert.equal(
        await page.evaluate(
          () => window.__companionFloatingPanel.exportPanelState().context.sessionId,
        ),
        '',
      );
      await page.evaluate((key) => {
        const api = window.__companionFloatingPanel;
        api.syncPanelPreferences({ ...api.panelPreferences(), [key]: true }, 6, false);
      }, key);
      await page.waitForSelector('#foreground-chat [data-palboo-dock][data-expanded="true"]');
      assert.equal(await page.locator('[data-palboo-dock]').count(), 1);
      assert.equal(
        await page.locator('#foreground-composer .ProseMirror').innerText(),
        'foreground draft',
      );
      assert.equal(await page.locator('#composer-form .ProseMirror').innerText(), '');
      // 模态输入框和外部浏览器面板都不能接管聊天。
      const originalRoot = await page.locator('[data-companion-stepwise-root]').elementHandle();
      await page.evaluate(async () => {
        // The host may replace its layout during a frame, before resize observers run.
        await new Promise(requestAnimationFrame);
        const dialog = document.querySelector('#foreground-chat');
        dialog.className = '';
        dialog.setAttribute('aria-modal', 'true');
        dialog.innerHTML =
          '<iframe title="external" srcdoc="<textarea>private draft</textarea>"></iframe><textarea>unrelated</textarea>';
        window.__companionFloatingPanel.scan();
      });
      await page.waitForFunction(
        () => document.querySelectorAll('[data-palboo-dock]').length === 0,
      );
      assert.equal(
        await page.evaluate(() => window.__companionFloatingPanel.desktopStatus().pageKind),
        null,
      );
      await settle(page);
      assert.equal(await page.locator('[data-companion-stepwise-root]').count(), 1);
      assert.equal(
        await originalRoot.evaluate(
          (root) => root.isConnected && root === window.__companionFloatingPanel.state.root,
        ),
        true,
        'removing the host slot preserves the mounted shell and its observers',
      );
      assert.equal(
        await page.frameLocator('iframe').locator('textarea').inputValue(),
        'private draft',
      );
      assert.equal(await page.evaluate(() => window.submitCount), 0);
    },
    { advanceInitialOutline: true },
  ]),
  [
    'sidebar launcher belongs only to the active native rail when both windows keep their DOM',
    async (page) => {
      await page.evaluate(() => {
        const old = document.querySelector('nav[class~="group/sidebar-rail"]');
        const next = old.cloneNode(false);
        next.id = 'next-rail';
        old.before(next);
        old.dataset.appShellActivePage = 'false';
      });
      await page.waitForSelector('#next-rail > [data-palboo-launcher]');
      await page.evaluate(() =>
        document
          .querySelector('nav[data-app-shell-active-page]')
          .removeAttribute('data-app-shell-active-page'),
      );
      await page.waitForFunction(
        () => document.querySelectorAll('[data-palboo-launcher]').length === 0,
      );
      await page.evaluate(() => document.querySelector('#next-rail').setAttribute('inert', ''));
      await page.waitForSelector('nav:not(#next-rail) > [data-palboo-launcher]');
      assert.equal(await page.locator('[data-palboo-launcher]').count(), 1);
    },
    { advanceInitialOutline: true },
  ],
  ...['tabbed chat', 'thread-edge-scroll main chat', 'marked split chat'].map((layout) => [
    `sidebar recognizes the current ${layout} container`,
    async (page) => {
      await page.evaluate((layout) => {
        const frame = document.querySelector('.app-shell-main-content-frame');
        frame.classList.remove('app-shell-main-content-frame');
        if (layout === 'tabbed chat') {
          frame.setAttribute('data-app-shell-tabs', 'true');
          document
            .querySelector('#fixture-host-content')
            .setAttribute('data-app-shell-tab-panel-controller', 'right');
        } else if (layout === 'marked split chat') {
          const content = document.querySelector('#fixture-host-content');
          const clip = document.createElement('main');
          clip.id = 'fixture-marked-chat';
          clip.dataset.appShellMainContentLayout = 'thread-edge-scroll';
          clip.style.cssText =
            'flex:1;min-width:0;overflow:hidden;display:flex;flex-direction:column';
          content.before(clip);
          clip.append(content);
          const files = document.createElement('aside');
          files.style.cssText = 'flex:0 0 120px';
          clip.after(files);
          content.classList.add('@container/app-shell-main-content');
          content.style.cssText +=
            ';align-self:flex-end;min-width:100%;width:' + clip.clientWidth + 'px';
        } else {
          const viewport = document.createElement('div');
          viewport.setAttribute('data-app-shell-main-content-layout', 'thread-edge-scroll');
          frame.parentElement.insertBefore(viewport, frame);
          viewport.append(frame);
          frame.setAttribute('data-app-shell-thread-edge-divider', 'false');
          viewport.style.cssText =
            'flex:1;height:100%;min-width:0;display:flex;flex-direction:column';
        }
      }, layout);
      await mode(page, true);
      await page.waitForFunction(() => window.__companionFloatingPanel.state.dockStatus === 'open');
      const content = await box(page, '#fixture-host-content');
      const slot = await box(page, slotSelector);
      assert.ok(content.x + content.width <= slot.x + 1);
      await page.getByRole('button', { name: 'Palboo', exact: true }).press('Enter');
      await page.getByRole('button', { name: 'Palboo', exact: true }).waitFor({ state: 'visible' });
      await page.getByRole('button', { name: 'Palboo', exact: true }).press('Enter');
      await page.waitForFunction(() => window.__companionFloatingPanel.state.dockStatus === 'open');
      assert.equal(await page.locator(slotSelector).count(), 1);
      await checkHostOwnership(page, layout);
    },
    { virtualClock: true },
  ]),
  [
    'sidebar recognizes the current split main chat and nested chat tab',
    async (page) => {
      await page.setViewportSize({ width: 1800, height: 960 });
      await page.evaluate(() => {
        const frame = document.querySelector('.app-shell-main-content-frame');
        const row = document.querySelector('#fixture-dock-row');
        const main = document.querySelector('#fixture-host-content');
        frame.classList.remove('app-shell-main-content-frame');
        const clip = document.createElement('div');
        clip.id = 'fixture-main-chat-clip';
        clip.dataset.appShellMainContentLayout = 'thread-edge-scroll';
        clip.style.cssText =
          'flex:1;min-width:0;display:flex;flex-direction:column;overflow:hidden';
        main.before(clip);
        clip.append(main);
        main.classList.add('@container/app-shell-main-content');
        main.style.minWidth = '100%';
        main.style.alignSelf = 'flex-end';

        const tabs = document.createElement('aside');
        tabs.id = 'fixture-chat-tabs';
        tabs.dataset.appShellFocusArea = 'right-panel';
        tabs.style.cssText =
          'width:500px;flex:0 0 auto;display:flex;flex-direction:column;padding:0;border:0';
        const chrome = document.createElement('div');
        chrome.style.cssText = 'flex:1;display:flex;flex-direction:column;min-height:0';
        const tabRow = document.createElement('div');
        tabRow.id = 'fixture-chat-tab-row';
        tabRow.style.cssText = 'flex:1;display:flex;min-width:0';
        const tab = document.createElement('div');
        tab.dataset.appShellTabPanelController = 'right';
        tab.setAttribute('role', 'tabpanel');
        tab.style.cssText = 'flex:1;min-width:0;display:flex;flex-direction:column';
        tab.innerHTML =
          '<div class="thread-scroll-container" style="flex:1">合成侧聊</div>' +
          '<div class="ProseMirror" data-codex-composer contenteditable="true">合成草稿</div>';
        tabRow.append(tab);
        chrome.append(tabRow);
        tabs.append(chrome);
        row.append(tabs);
        main.style.width = `${clip.clientWidth}px`;
      });
      const tab = page.locator('[data-app-shell-tab-panel-controller="right"]');
      const editor = tab.locator('.ProseMirror');
      const icon = page.getByRole('button', { name: 'Palboo', exact: true });
      const slot = page.locator('#fixture-dock-row > [data-palboo-dock]');
      const main = page.locator('#fixture-main-chat-clip');
      const tabs = page.locator('#fixture-chat-tabs');
      const leftEditor = main.locator('#composer-form .ProseMirror');
      const mainBefore = await main.boundingBox(),
        tabsBefore = await tabs.boundingBox();
      let share = tabsBefore.width / (tabsBefore.width + mainBefore.width);
      async function assertOuterDock() {
        const left = await main.boundingBox(),
          right = await tabs.boundingBox(),
          dock = await slot.boundingBox();
        near(left.x + left.width, right.x, 'two chat panes remain adjacent');
        near(right.x + right.width, dock.x, 'dock starts after both chats');
        near(dock.x + dock.width, tabsBefore.x + tabsBefore.width, 'dock ends at the window edge');
        near(right.width, (right.width + left.width) * share, 'native split ratio is preserved');
        const body = await box(page, '#fixture-host-content .thread-scroll-container');
        near(body.x, left.x, 'main chat content starts at its pane edge');
        near(body.width, left.width, 'main chat fits its pane');
        return dock.width;
      }
      await mode(page, true);
      const startWidth = await assertOuterDock();
      const handle = await page.getByRole('separator', { name: '调整工作台宽度' }).boundingBox();
      const x = handle.x + handle.width / 2,
        y = handle.y + handle.height / 2;
      await page.mouse.move(x, y);
      await page.mouse.down();
      await page.mouse.move(x - 48, y, { steps: 8 });
      await page.mouse.up();
      await settle(page);
      near(
        await assertOuterDock(),
        startWidth + 48,
        'only dock width changes the total chat space',
      );
      await tabs.evaluate((node) => {
        node.style.width = '590px';
      });
      share = 590 / (tabsBefore.width + mainBefore.width);
      await settle(page);
      near(await assertOuterDock(), startWidth + 48, 'host divider leaves dock width alone');
      await page.evaluate(() => {
        const scroll = document.querySelector('#fixture-host-content .thread-scroll-container');
        scroll.scrollTop = 160;
        window.beforeSplitSlot = document.querySelector('[data-palboo-dock]');
        window.beforeSplitRoot = document.querySelector('[data-companion-stepwise-root]');
        window.readingLine = document.querySelector('#answer p');
      });
      const reading = () =>
        page.evaluate(() => {
          const p = window.readingLine,
            range = document.createRange();
          range.selectNodeContents(p);
          const rect = range.getClientRects()[0];
          return [rect.x, rect.y, rect.width, p.closest('.thread-scroll-container').scrollTop];
        });
      const before = await reading();
      const leftBox = await main.boundingBox(),
        rightBox = await tabs.boundingBox();
      for (const target of [editor, leftEditor, editor]) {
        await target.dispatchEvent('pointerdown');
        await settle(page);
        assert.deepEqual(await main.boundingBox(), leftBox);
        assert.deepEqual(await tabs.boundingBox(), rightBox);
        assert.deepEqual(await reading(), before, 'same line stays at the same viewport position');
        assert.ok(
          await page.evaluate(
            () =>
              window.beforeSplitSlot === document.querySelector('[data-palboo-dock]') &&
              window.beforeSplitRoot === window.beforeSplitSlot.firstElementChild,
          ),
        );
      }
      const saved = await page.evaluate(() => window.__companionFloatingPanel.panelPreferences());
      await page.setViewportSize({ width: 1150, height: 960 });
      await page.waitForSelector('[data-palboo-dock][data-split-drawer][data-expanded="false"]', {
        state: 'attached',
      });
      const narrowLeft = await main.boundingBox(),
        narrowRight = await tabs.boundingBox();
      for (const expanded of [true, false]) {
        await icon.press('Enter');
        await page.waitForFunction(
          (v) => document.querySelector('[data-split-drawer]')?.dataset.expanded === String(v),
          expanded,
        );
        assert.deepEqual(await main.boundingBox(), narrowLeft);
        assert.deepEqual(await tabs.boundingBox(), narrowRight);
        assert.equal(
          await page.evaluate(() => window.__companionFloatingPanel.panelPreferences().dockOpen),
          saved.dockOpen,
        );
      }
      await page.setViewportSize({ width: 1800, height: 960 });
      await page.waitForSelector(
        '[data-palboo-dock][data-expanded="true"]:not([data-split-drawer])',
      );
      near(await assertOuterDock(), startWidth + 48, 'room restores saved dock width');
      assert.equal(await editor.innerText(), '合成草稿');
      assert.equal(await page.locator(slotSelector).count(), 1);

      await icon.press('Enter');
      await page.waitForFunction(
        () => !window.__companionFloatingPanel.panelPreferences().dockOpen,
      );
      await page.setViewportSize({ width: 1150, height: 960 });
      await page.locator('[data-palboo-dock][data-split-drawer]').waitFor({ state: 'attached' });
      await icon.press('Enter');
      await page.waitForSelector('[data-split-drawer][data-expanded="true"]');
      await page.setViewportSize({ width: 1800, height: 960 });
      await page.waitForSelector(
        '[data-palboo-dock][data-expanded="false"]:not([data-split-drawer])',
        { state: 'attached' },
      );
      assert.equal(
        await page.evaluate(() => window.__companionFloatingPanel.panelPreferences().dockOpen),
        false,
      );
      await icon.press('Enter');
      await page.waitForSelector('[data-palboo-dock][data-expanded="true"]');

      // 新侧聊标签只给 sidechat 标识，退出时仍占有几何尺寸。
      await tab.evaluate((node) => {
        node.dataset.tabId = 'sidechat:fixture-side';
        node.removeAttribute('data-app-shell-tab-panel-controller');
        node
          .querySelector('.ProseMirror')
          .dispatchEvent(new PointerEvent('pointerdown', { bubbles: true }));
        window.__companionFloatingPanel.scan();
      });
      const nativeTab = page.locator('[data-tab-id="sidechat:fixture-side"]');
      await page.waitForFunction(
        () =>
          window.__companionFloatingPanel.exportPanelState().context.sessionId ===
          'sidechat:fixture-side',
      );
      assert.equal(await slot.count(), 1);
      const lineBeforeSwitch = await reading();
      const dockNode = await slot.elementHandle();
      const webContent =
        '<input data-browser-sidebar-address-input><iframe title="webpage" srcdoc="<textarea>web draft</textarea>"></iframe>';
      for (const [id, html] of [
        ['workspace-new-tab:fixture', webContent],
        ['de6935f1-31eb-416b-9210-f1f467e99bf3', webContent],
        ['text-editor:fixture.json', '<textarea>file draft</textarea><aside><input></aside>'],
        ['file:image', '<button>Image preview</button>'],
        ['opaque-future-id', '<div role="tabpanel" data-tab-id="nested"><input></div>'],
      ]) {
        // Expose an empty shell and overlapping panels across separate layout passes.
        await nativeTab.evaluate((chat) => {
          chat.dataset.appShellActivePage = 'false';
          chat.style.display = 'none';
        });
        await settle(page);
        assert.deepEqual(await reading(), lineBeforeSwitch, 'loading an empty right pane');
        await assertOuterDock();
        await nativeTab.evaluate(
          (chat, [id, html]) => {
            const panel = document.createElement('div');
            panel.dataset.tabId = id;
            panel.setAttribute('role', 'tabpanel');
            panel.style.cssText = 'flex:1;min-width:0';
            panel.innerHTML = html;
            chat.after(panel);
            panel.querySelector('input,button,textarea').focus();
          },
          [id, html],
        );
        await page.waitForFunction(
          () =>
            window.__companionFloatingPanel.hostPageAllowed() &&
            window.__companionFloatingPanel.exportPanelState().context.sessionId ===
              'fixture-thread-a',
        );
        await settle(page);
        assert.deepEqual(
          await reading(),
          lineBeforeSwitch,
          id + ' keeps the same line breaks and scroll offset',
        );
        assert.ok(
          await dockNode.evaluate(
            (n) => n.isConnected && n.previousElementSibling?.id === 'fixture-chat-tabs',
          ),
        );
        await assertOuterDock();
        if (html === webContent)
          assert.equal(
            await page.frameLocator('[role="tabpanel"] iframe').locator('textarea').inputValue(),
            'web draft',
          );
        if (id === 'text-editor:fixture.json')
          assert.equal(
            await page.locator('[data-tab-id="text-editor:fixture.json"] textarea').inputValue(),
            'file draft',
          );
        await nativeTab.evaluate((chat) => {
          chat.style.display = 'flex';
          delete chat.dataset.appShellActivePage;
          chat.querySelector('.ProseMirror').focus();
        });
        await settle(page);
        assert.deepEqual(
          await reading(),
          lineBeforeSwitch,
          'overlapping panels share the same dock',
        );
        await assertOuterDock();
        await nativeTab.evaluate((chat) => chat.nextElementSibling.remove());
        await page.waitForFunction(
          () =>
            window.__companionFloatingPanel.exportPanelState().context.sessionId ===
            'sidechat:fixture-side',
        );
        assert.deepEqual(
          await reading(),
          lineBeforeSwitch,
          'returning to the side chat preserves the reading line',
        );
        assert.ok(await dockNode.evaluate((n) => n.isConnected));
      }
      assert.equal(await leftEditor.innerText(), '');
      assert.equal(await page.evaluate(() => window.submitCount), 0);
      await nativeTab.evaluate((node) => (node.dataset.appShellActivePage = 'false'));
      await page.waitForSelector('#fixture-dock-row > [data-palboo-dock][data-expanded="true"]');
      await page.waitForFunction(
        () =>
          window.__companionFloatingPanel.exportPanelState().context.sessionId ===
          'fixture-thread-a',
      );
      assert.equal(await nativeTab.locator('.ProseMirror').innerText(), '合成草稿');
      assert.equal(await page.locator(slotSelector).count(), 1);
      await assertOuterDock();
      await tabs.evaluate((node) => node.remove());
      await page.waitForSelector('[data-palboo-split-row]', { state: 'detached' });
      const hostClassRule = await page.locator('#fixture-host-content').evaluate((node) => {
        const rules = document.getElementById('companion-stepwise-panel-style').sheet.cssRules;
        const target = '.' + CSS.escape('@container/app-shell-main-content');
        return [...rules].some(
          (r) =>
            r.style?.maxWidth === '100%' &&
            r.selectorText?.endsWith(target) &&
            node.matches(r.selectorText),
        );
      });
      assert.ok(hostClassRule, 'the active host width rule targets the specific container class');

      // ChatGPT can keep browser panes in per-page wrappers without a layout box.
      await page.evaluate((html) => {
        const row = document.querySelector('#fixture-dock-row');
        const active = document.createElement('div');
        active.dataset.appShellActivePage = 'true';
        active.style.display = 'contents';
        const pane = document.createElement('aside');
        pane.id = 'fixture-chat-tabs';
        pane.dataset.appShellFocusArea = 'right-panel';
        pane.style.cssText = 'position:relative;width:590px;flex:0 0 auto;padding:0;border:0';
        pane.innerHTML =
          '<div class="absolute" style="position:absolute;inset:0;width:590px">' +
          '<div data-app-shell-tabs><div role="tabpanel" data-tab-id="browser">' +
          html +
          '</div></div></div>';
        active.append(pane);
        const inactive = active.cloneNode(true);
        inactive.dataset.appShellActivePage = 'false';
        inactive.hidden = true;
        inactive.style.display = 'none';
        inactive.firstElementChild.removeAttribute('id');
        row.append(active, inactive);
      }, webContent);
      await settle(page);
      await assertOuterDock();
      const browser = tabs.locator('.absolute');
      near(
        (await browser.boundingBox()).width,
        (await tabs.boundingBox()).width,
        'browser fits pane',
      );
      await browser.locator('input').focus();
      await settle(page);
      await assertOuterDock();
      assert.equal(await page.locator(slotSelector).count(), 1);
      assert.equal(
        await page.evaluate(
          () => window.__companionFloatingPanel.exportPanelState().context.sessionId,
        ),
        'fixture-thread-a',
      );
    },
    { advanceInitialOutline: true },
  ],
  [
    'sidebar recognizes the desktop ChatGPT home composer only in the active main chat',
    async (page) => {
      await mode(page, true);
      await page.evaluate(() => {
        const p = window.__companionFloatingPanel;
        p.syncPanelPreferences({ ...p.panelPreferences(), sidebarNewChat: true }, 1, false);
        const content = document.querySelector('#fixture-host-content');
        content.setAttribute('data-app-shell-main-content-layout', 'default');
        content.querySelector('.thread-scroll-container').remove();
        const form = content.querySelector('form');
        const editor = form.querySelector('.ProseMirror');
        form.removeAttribute('data-codex-composer-root');
        editor.removeAttribute('data-codex-composer');
        form.setAttribute('data-composer-placement', 'home');
        editor.setAttribute('data-composer-markdown', '');
        const home = document.createElement('div');
        home.setAttribute('data-home-feed-composer', '');
        home.style.display = 'contents';
        form.replaceWith(home);
        home.append(form);
        p.renderFloat();
      });
      const slot = page.locator('#fixture-dock-row > [data-palboo-dock]');
      const home = page.locator('[data-home-feed-composer]');
      await page.waitForFunction(
        () => window.__companionFloatingPanel.desktopStatus().pageKind === 'new-chat',
        undefined,
        { timeout: 2500 },
      );
      await slot.waitFor({ state: 'attached' });
      await home.evaluate((node) => node.removeAttribute('data-home-feed-composer'));
      await slot.waitFor({ state: 'detached' });
      await page
        .locator('#fixture-host-content form')
        .evaluate((form) => form.parentElement.setAttribute('data-home-feed-composer', ''));
      await slot.waitFor({ state: 'attached' });
      const editor = home.locator('[contenteditable="true"]');
      await editor.evaluate((node) => node.after(node.cloneNode(true)));
      await slot.waitFor({ state: 'detached' });
      await editor.last().evaluate((node) => node.remove());
      await slot.waitFor({ state: 'attached' });
      await page
        .locator('#fixture-host-content')
        .evaluate((node) => node.setAttribute('data-app-shell-active-page', 'false'));
      await slot.waitFor({ state: 'detached' });
      await page
        .locator('#fixture-host-content')
        .evaluate((node) => node.setAttribute('data-app-shell-active-page', 'true'));
      await slot.waitFor({ state: 'attached' });
      await page.evaluate(() => {
        const p = window.__companionFloatingPanel;
        p.syncPanelPreferences({ ...p.panelPreferences(), sidebarNewChat: false }, 2, false);
      });
      await slot.waitFor({ state: 'detached' });
      assert.equal(
        await page.evaluate(() => window.__companionFloatingPanel.hostPageAllowed()),
        false,
      );
    },
    { advanceInitialOutline: true },
  ],
  [
    'plugin management temporarily hides the open workbench and restores it in chat',
    async (page) => {
      const root = page.locator('[data-companion-stepwise-root]');
      await page.getByRole('button', { name: 'Palboo', exact: true }).press('Enter');
      await page.locator('[data-companion-stepwise-root] .csw-popover[data-open="true"]').waitFor();
      const composer = page.locator('#composer-form .ProseMirror');
      await composer.fill('未发送的草稿');
      await page.evaluate(() => {
        const chat = document.querySelector('#fixture-host-content');
        const management = document.createElement('main');
        management.dataset.appShellActivePage = 'true';
        management.dataset.railHomeSurface = 'other';
        management.textContent = '插件详情';
        chat.hidden = true;
        chat.after(management);
        window.__companionFloatingPanel.renderFloat();
      });
      await root.waitFor({ state: 'hidden' });
      assert.equal(
        await page.evaluate(() => window.__companionFloatingPanel.hostPageAllowed()),
        false,
      );
      await page.evaluate(() => {
        document.querySelector('[data-rail-home-surface="other"]').remove();
        document.querySelector('#fixture-host-content').hidden = false;
        window.__companionFloatingPanel.renderFloat();
      });
      await root.waitFor({ state: 'visible' });
      await page.locator('[data-companion-stepwise-root] .csw-popover[data-open="true"]').waitFor();
      assert.equal(await composer.innerText(), '未发送的草稿');
    },
  ],
  ...['new chat', 'Dots'].map((kind) => [
    `sidebar opts into ${kind} independently with one official composer marker and no message list`,
    async (page, baseline) => {
      await mode(page, true);
      const entry = page.getByRole('button', { name: 'Palboo', exact: true });
      const composer = page.locator('#composer-form .ProseMirror');
      await composer.fill('尚未发送的合成草稿');
      await entry.press('Enter');
      await page.waitForFunction(
        () => window.__companionFloatingPanel.state.dockStatus === 'closed',
      );
      const saved = await page.evaluate(() => window.__companionFloatingPanel.panelPreferences());
      await page.evaluate((kind) => {
        const form = document.querySelector('#composer-form');
        const editor = form.querySelector('.ProseMirror');
        window.workbenchFixture.messageList = document.querySelector('.thread-scroll-container');
        window.workbenchFixture.messageList.remove();
        window.workbenchFixture.composer = editor;
        editor.removeAttribute('data-codex-composer');
        form.removeAttribute('data-codex-composer-root');
        editor.setAttribute('data-composer-markdown', '');
        if (kind === 'new chat') editor.setAttribute('data-codex-composer', '');
        else {
          form.setAttribute('data-codex-composer-root', '');
          document
            .querySelector('#fixture-host-content')
            .classList.add('messaging-root', 'messaging-embedded');
        }
        window.__companionFloatingPanel.scan();
        window.__companionFloatingPanel.renderFloat();
      }, kind);
      await page.waitForFunction(
        () => window.__companionFloatingPanel.state.dockStatus === 'unsupported',
      );
      assert.equal(await page.locator(slotSelector).count(), 0, 'default is disabled');
      await entry.press('Enter');
      assert.equal(await page.locator(slotSelector).count(), 0, 'entry cannot bypass the setting');
      const key = kind === 'new chat' ? 'sidebarNewChat' : 'sidebarDots';
      const other = kind === 'new chat' ? 'sidebarDots' : 'sidebarNewChat';
      await page.evaluate(
        ({ saved, other }) => {
          window.__companionFloatingPanel.syncPanelPreferences(
            { ...saved, [other]: true },
            1,
            false,
          );
        },
        { saved, other },
      );
      assert.equal(
        await page.locator(slotSelector).count(),
        0,
        'other page setting cannot enable this page',
      );
      await page.evaluate(
        ({ saved, key }) => {
          window.__companionFloatingPanel.syncPanelPreferences({ ...saved, [key]: true }, 2, false);
        },
        { saved, key },
      );
      await page.waitForFunction(
        () => window.__companionFloatingPanel.state.dockStatus === 'closed',
      );
      await entry.press('Enter');
      await page.waitForFunction(() => window.__companionFloatingPanel.state.dockStatus === 'open');
      const content = await box(page, '#fixture-host-content');
      const slot = await box(page, slotSelector);
      assert.ok(content.x + content.width <= slot.x + 1, 'content yields real sidebar space');
      near(content.width + slot.width, baseline.width, 'no leftover or duplicate space');
      assert.equal(await page.locator(slotSelector).count(), 1);
      assert.equal(await composer.innerText(), '尚未发送的合成草稿');
      assert.equal(
        await composer.evaluate((node) => node === window.workbenchFixture.composer),
        true,
        'opening keeps the host editor node',
      );
      await page.addScriptTag({ path: resolve(root, 'ui/codex/model.js') });
      assert.equal(
        await page.evaluate(() => window.__companionFloatingPanel.hostPageAllowed()),
        true,
      );
      const quick = await page.evaluate(() => {
        const api = window.__companionFloatingPanel,
          snapshot = api.exportPanelState();
        return api.panelCommand({
          kind: 'quick-fill',
          instanceId: snapshot.instanceId,
          viewToken: snapshot.viewToken,
          context: snapshot.context,
          promptToken: snapshot.promptToken,
          index: 0,
          submit: true,
        });
      });
      assert.equal(quick.ok, true);
      assert.ok((await composer.innerText()).startsWith('尚未发送的合成草稿\n'));
      const stale = await page.evaluate(() => {
        const api = window.__companionFloatingPanel,
          snapshot = api.exportPanelState();
        const editor = document.querySelector('#composer-form .ProseMirror');
        editor.replaceWith(editor.cloneNode(true));
        return api.panelCommand({
          kind: 'quick-fill',
          instanceId: snapshot.instanceId,
          viewToken: snapshot.viewToken,
          context: snapshot.context,
          promptToken: snapshot.promptToken,
          index: 0,
          submit: false,
        });
      });
      assert.equal(stale.ok, false, 'replaced editor rejects the old quick prompt');
      await page.evaluate(() => {
        const current = document.querySelector('#composer-form .ProseMirror');
        current.replaceWith(window.workbenchFixture.composer);
        window.workbenchFixture.composer.textContent = '尚未发送的合成草稿';
      });
      const actual = await page.evaluate(() => window.__companionFloatingPanel.panelPreferences());
      assert.equal(actual.layoutMode, saved.layoutMode);
      assert.equal(actual.dockWidth, saved.dockWidth);
      await page.evaluate((key) => {
        const api = window.__companionFloatingPanel;
        api.syncPanelPreferences({ ...api.panelPreferences(), [key]: false }, 3, false);
      }, key);
      await page.waitForFunction(
        () => window.__companionFloatingPanel.state.dockStatus === 'unsupported',
      );
      assert.equal(
        await page.locator(slotSelector).count(),
        0,
        'disabling releases the existing slot',
      );
      near(
        (await box(page, '#fixture-host-content')).width,
        baseline.width,
        'disabled restores host width',
      );
      assert.equal(
        await page.evaluate(() => window.__companionFloatingPanel.state.dockOpen),
        true,
        'disabled preserves open intent',
      );
      await page.evaluate((key) => {
        const api = window.__companionFloatingPanel;
        api.syncPanelPreferences({ ...api.panelPreferences(), [key]: true }, 4, false);
      }, key);
      await page.waitForFunction(() => window.__companionFloatingPanel.state.dockStatus === 'open');
      await entry.press('Enter');
      await page.waitForFunction(
        () => window.__companionFloatingPanel.state.dockStatus === 'closed',
      );
      near((await box(page, '#fixture-host-content')).width, baseline.width, 'close frees width');
      await page.evaluate(() => {
        const form = document.querySelector('#composer-form');
        document
          .querySelector('#fixture-host-content')
          .classList.remove('messaging-root', 'messaging-embedded');
        form.before(window.workbenchFixture.messageList);
        window.__companionFloatingPanel.scan();
        window.__companionFloatingPanel.renderFloat();
      });
      await page.waitForFunction(
        () => window.__companionFloatingPanel.state.dockStatus === 'closed',
      );
      assert.equal(await composer.innerText(), '尚未发送的合成草稿');
      await entry.press('Enter');
      await page.waitForFunction(() => window.__companionFloatingPanel.state.dockStatus === 'open');
      await hostUnchanged(page);
    },
    { advanceInitialOutline: true },
  ]),
  [
    'sidebar rejects unmarked editors and hidden or self-owned composer markers',
    async (page) => {
      await mode(page, true);
      await page.evaluate(() => {
        document.querySelector('.thread-scroll-container').remove();
        document
          .querySelector('#composer-form .ProseMirror')
          .removeAttribute('data-codex-composer');
        const hidden = document.createElement('div');
        hidden.hidden = true;
        hidden.innerHTML =
          '<div data-codex-composer-root><div class="ProseMirror" contenteditable="true"></div></div>';
        document.querySelector('#fixture-host-content').append(hidden);
        const own = document.createElement('div');
        own.setAttribute('data-palboo-features-root', 'true');
        own.innerHTML =
          '<div data-codex-composer-root><div class="ProseMirror" contenteditable="true">合成自有编辑框</div></div>';
        document.querySelector('#fixture-host-content').append(own);
        window.__companionFloatingPanel.scan();
        window.__companionFloatingPanel.renderFloat();
      });
      await page.waitForFunction(
        () => window.__companionFloatingPanel.state.dockStatus === 'unsupported',
      );
      await page.getByRole('button', { name: 'Palboo', exact: true }).press('Enter');
      assert.equal(await page.locator(slotSelector).count(), 0);
      assert.equal(await page.locator('.csw-workbench').count(), 0);
    },
    { advanceInitialOutline: true },
  ],
  [
    'sidebar follows the last interacted chat while another floating chat stays open',
    async (page) => {
      await page.setViewportSize({ width: 1900, height: 1000 });
      await mode(page, true);
      await openChatSurface(page);
      await page.locator('#fixture-host-content .ProseMirror').focus();
      await page.waitForFunction(() =>
        document.querySelector('#fixture-dock-row > [data-palboo-dock]'),
      );
      await page.getByRole('button', { name: 'Palboo', exact: true }).press('Enter');
      await page.getByRole('button', { name: 'Palboo', exact: true }).waitFor({ state: 'visible' });
      await page.getByRole('button', { name: 'Palboo', exact: true }).press('Enter');
      await page.waitForFunction(() =>
        document.querySelector('#fixture-dock-row > [data-palboo-dock][data-expanded="true"]'),
      );
      await page.locator('#foreground-composer .ProseMirror').focus();
      await page.waitForFunction(() =>
        document.querySelector('#foreground-chat [data-palboo-dock][data-expanded="true"]'),
      );
      assert.equal(await page.locator('[data-palboo-dock]').count(), 1);
    },
    { advanceInitialOutline: true },
  ],
  ...featureSurfaceCases({ mode, createPopout, settle, output, bundle }),
  ...independentFeatureCases({ mode, syncSettings }),
  [
    'rail entry restores either saved in-chat placement with neutral keyboard focus',
    async (page) => {
      for (const [index, placement] of ['capsule', 'workbench'].entries()) {
        await page.evaluate(
          ({ placement, revision }) => {
            const api = window.__companionFloatingPanel;
            api.syncPanelPreferences(
              {
                ...api.panelPreferences(),
                layoutMode: placement,
                open: false,
                dockOpen: false,
                material: 'matte',
              },
              revision,
              false,
            );
          },
          { placement, revision: 100 + index },
        );
        await settle(page);
        const chip = await page.getByRole('button', { name: 'Palboo', exact: true }).boundingBox();
        near(chip.width, 36, 'rail button width');
        near(chip.height, 28, 'rail button height');
        await page.getByRole('button', { name: 'Palboo', exact: true }).press('Enter');
        await page.locator('.csw-workbench').waitFor({ state: 'visible' });
        await page.waitForFunction(() => !window.__companionFloatingPanel.state.morphAnimation);
        assert.equal(await page.locator(slotSelector).count(), placement === 'workbench' ? 1 : 0);
        assert.equal(
          await page.evaluate(() => window.__companionFloatingPanel.state.detached),
          false,
        );
        assert.equal(await page.locator('.csw-workbench-face').isVisible(), false);
        const face = page.getByRole('button', { name: 'Palboo', exact: true });
        near((await face.boundingBox()).height, 28, 'expanded expression shares slim geometry');
        await face.hover();
        await page.mouse.down();
        assert.equal(await face.evaluate((n) => getComputedStyle(n).outlineStyle), 'none');
        await page.mouse.up();
        await page.waitForFunction(
          () =>
            !window.__companionFloatingPanel.state.open &&
            !window.__companionFloatingPanel.state.morphAnimation,
        );
        await page.getByRole('button', { name: 'Palboo', exact: true }).press('Enter');
        await page.locator('.csw-workbench').waitFor({ state: 'visible' });
        await page.waitForFunction(() => !window.__companionFloatingPanel.state.morphAnimation);
        await face.focus();
        const focus = await face.evaluate((n) => ({
          keyboard: n.matches(':focus-visible'),
          decoration: getComputedStyle(n, '::after').content,
          eyes: getComputedStyle(n.querySelector('.csw-status-stage')).transform,
          background: getComputedStyle(n).backgroundColor,
          outline: getComputedStyle(n).outlineStyle,
        }));
        assert.equal(focus.keyboard, true);
        assert.notEqual(focus.outline, 'none');
        if (process.env.PALBOO_TEST_SCREENSHOTS === '1')
          await page.screenshot({ path: resolve(output, `slim-${placement}.png`) });
      }
      assert.equal(
        await page.evaluate(
          () =>
            window.workbenchFixture.requests.filter(
              (r) => r.path === '/stepwise/generate' || r.path === '/panel/detach',
            ).length,
        ),
        0,
      );
    },
  ],
  [
    'controls reveal across the workbench and hide on pointer exit without moving content',
    async (page) => {
      await mode(page, true);
      const controls = page.locator('.csw-workbench-controls');
      const refresh = page.locator('[data-refresh="next"]');
      const opacity = (locator) => locator.evaluate((n) => Number(getComputedStyle(n).opacity));
      const face = await box(page, '.csw-workbench-head');
      await page.mouse.move(10, 10);
      await page.waitForFunction(
        () => getComputedStyle(document.querySelector('.csw-workbench-controls')).opacity === '0',
      );
      assert.equal(await opacity(refresh), 0);
      for (const hovered of [
        '[data-view-body="next"]',
        '[data-view-body="outline"]',
        '.csw-workbench-head',
      ]) {
        await page.locator(hovered).hover();
        await page.waitForFunction(() =>
          [...document.querySelectorAll('.csw-workbench-controls, [data-refresh]')].every(
            (node) => getComputedStyle(node).opacity === '1',
          ),
        );
        if (hovered === '[data-view-body="next"]')
          await page.locator('[data-refresh="outline"]').click();
        const current = await box(page, '.csw-workbench-head');
        for (const axis of ['x', 'y', 'width', 'height'])
          near(current[axis], face[axis], hovered + ' ' + axis);
        await page.mouse.move(10, 10);
        await page.waitForFunction(() =>
          [...document.querySelectorAll('.csw-workbench-controls, [data-refresh]')].every(
            (node) => getComputedStyle(node).opacity === '0',
          ),
        );
      }
      await page.keyboard.press('Tab');
      await refresh.focus();
      await page.waitForFunction(
        () => getComputedStyle(document.querySelector('[data-refresh="next"]')).opacity === '1',
      );
      await page.locator('#fixture-host-content .app-bar').click();
      await page.emulateMedia({ reducedMotion: 'reduce' });
      assert.equal(await controls.evaluate((n) => getComputedStyle(n).transitionDuration), '0s');
      await page.mouse.move(10, 10);
      if (process.env.PALBOO_TEST_SCREENSHOTS === '1')
        await page.screenshot({ path: resolve(output, 'workbench-quiet.png') });
      await page.locator('.csw-workbench-head').hover();
      if (process.env.PALBOO_TEST_SCREENSHOTS === '1')
        await page.screenshot({ path: resolve(output, 'workbench-hover.png') });
    },
    { virtualClock: true },
  ],

  [
    'capsule stays hidden in both morph directions and slow dock double click restores origin',
    async (page) => {
      await mode(page, false);
      await page.emulateMedia({ reducedMotion: 'no-preference' });
      await page.evaluate(() => {
        const popover = document.querySelector('.csw-popover');
        window.workbenchFixture.morphSamples = [];
        window.workbenchFixture.morphObserver = new MutationObserver(() => {
          if (popover.dataset.morphing !== 'true') return;
          window.workbenchFixture.morphSamples.push({
            open: window.__companionFloatingPanel.state.open,
            hidden: !document.querySelector('.csw-fab:not(.csw-launcher-face)').checkVisibility(),
          });
        });
        window.workbenchFixture.morphObserver.observe(popover, {
          attributes: true,
          attributeFilter: ['data-morphing'],
        });
      });
      for (const open of [true, false]) {
        await page.getByRole('button', { name: 'Palboo', exact: true }).press('Enter');
        await page.waitForFunction(
          (open) =>
            window.workbenchFixture.morphSamples.some((sample) => sample.open === open) &&
            document.querySelector('.csw-popover').dataset.morphing === 'false',
          open,
        );
      }
      assert.ok(
        await page.evaluate(() =>
          window.workbenchFixture.morphSamples.every((sample) => sample.hidden),
        ),
        'capsule stays hidden throughout opening and closing',
      );
      await page.evaluate(() => window.workbenchFixture.morphObserver.disconnect());
      await mode(page, true);
      await page.evaluate(() => {
        const original = window.__companionHostRequest;
        window.workbenchFixture.detaches = [];
        window.__companionHostRequest = (raw) => {
          const input = JSON.parse(raw);
          if (input.path !== '/panel/detach') return original(raw);
          window.workbenchFixture.detaches.push(input.payload.ui);
          queueMicrotask(() => window.__companionDesktop.complete(input.id, { ok: true }));
        };
      });
      await page.getByRole('button', { name: 'Palboo', exact: true }).dblclick({ delay: 180 });
      await page.waitForFunction(() => window.workbenchFixture.detaches.length === 1);
      assert.equal(await page.evaluate(() => window.workbenchFixture.detaches.length), 1);
      assert.equal(await page.evaluate(() => window.workbenchFixture.detaches[0].dockOpen), true);
      assert.equal(
        await page.evaluate(() => window.__companionFloatingPanel.panelPreferences().dockOpen),
        true,
      );
    },
  ],

  [
    'header spacing settings choices and placement keep their geometry and business state',
    async (page) => {
      await mode(page, true);
      const requestCount = () =>
        page.evaluate(
          () =>
            window.workbenchFixture.requests.filter((r) => r.path === '/stepwise/generate').length,
        );
      const before = await requestCount();
      assert.equal(await page.locator('.csw-layout-menu').isVisible(), false);
      assert.equal(await page.locator('.csw-pane-menu:visible').count(), 0);
      assert.equal(await page.locator('.csw-workbench-pane > header > button:visible').count(), 2);
      assert.equal(await page.locator('.csw-workbench-controls > button:visible').count(), 0);
      assert.equal(
        await page.locator('[data-action=detach]').getAttribute('aria-label'),
        '移到独立窗口',
      );
      const title = page.locator('[data-pane-focus="next"]');
      await title.click();
      assert.equal(await page.locator('.csw-workbench').getAttribute('data-composition'), 'split');
      await title.dblclick();
      assert.equal(await page.locator('.csw-workbench').getAttribute('data-composition'), 'focus');
      await title.dblclick();
      assert.equal(await page.locator('.csw-workbench').getAttribute('data-composition'), 'split');
      await title.press('Enter');
      assert.equal(await page.locator('.csw-workbench').getAttribute('data-composition'), 'focus');
      await page.keyboard.press('Escape');
      assert.equal(await page.locator('.csw-workbench').getAttribute('data-composition'), 'split');
      const widthHandle = page.getByRole('separator', { name: '调整工作台宽度' });
      for (const key of ['ArrowRight', 'ArrowLeft']) {
        for (let i = 0; i < 16; i++) await widthHandle.press(key);
        await settle(page);
        const head = await box(page, '.csw-workbench-head');
        near(head.height, 16, 'embedded header retains breathing room');
        assert.equal(await page.locator('.csw-workbench-face').isVisible(), false);
        for (const icon of await page
          .locator(
            '.csw-workbench-controls > .csw-icon svg, .csw-workbench-pane > header > button svg',
          )
          .all()) {
          const rect = await icon.boundingBox();
          near(rect.width, 18, 'shared icon width');
          near(rect.height, 18, 'shared icon height');
        }
      }
      await showRetainedSettings(
        page,
        !(await page.locator('.csw-workbench-settings').isVisible()),
      );
      for (const material of ['matte', 'frosted', 'native-glass']) {
        await page.locator('[data-action=material]').selectOption(material);
        assert.equal(
          await page.locator('[data-companion-stepwise-root]').getAttribute('data-material'),
          material,
        );
      }
      const values = ['[data-action=material]', '.csw-step-value', '[data-action=label-only]'];
      const centers = [];
      for (const selector of values) {
        const b = await box(page, selector);
        centers.push(b.x + b.width / 2);
      }
      centers.forEach((center) =>
        near(center, centers[0], 'settings values share a vertical axis'),
      );
      if (process.env.PALBOO_TEST_SCREENSHOTS === '1')
        await page.screenshot({ path: resolve(output, 'unified-icons-settings.png') });
      await showRetainedSettings(
        page,
        !(await page.locator('.csw-workbench-settings').isVisible()),
      );
      await page.locator('.csw-layout-menu summary').evaluate((node) => node.click());
      await page.locator('[data-placement=floating]').evaluate((node) => node.click());
      assert.equal(await page.locator(slotSelector).count(), 0);
      await page.getByRole('button', { name: 'Palboo', exact: true }).press('Enter');
      await page.waitForFunction(
        () =>
          !window.__companionFloatingPanel.state.open &&
          !window.__companionFloatingPanel.state.morphAnimation,
      );
      await page.getByRole('button', { name: 'Palboo', exact: true }).press('Enter');
      await page.getByRole('button', { name: 'Palboo', exact: true }).waitFor({ state: 'visible' });
      assert.equal(await page.locator('.csw-workbench-face').isVisible(), false);
      await page.locator('.csw-layout-menu summary').evaluate((node) => node.click());
      await page.locator('[data-placement=dock]').evaluate((node) => node.click());
      await page.getByRole('button', { name: 'Palboo', exact: true }).press('Enter');
      await page.waitForFunction(
        () => window.__companionFloatingPanel.state.dockStatus === 'closed',
      );
      await page.getByRole('button', { name: 'Palboo', exact: true }).press('Enter');
      assert.equal(await requestCount(), before, 'UI changes must not generate suggestions');
      if (process.env.PALBOO_TEST_SCREENSHOTS === '1')
        await page.screenshot({ path: resolve(output, 'unified-icons-dock.png') });
    },
    { advanceInitialOutline: true },
  ],

  [
    'unified expanded shell retains window controls across capsule popout arrangements and materials',
    async (host) => {
      await mode(host, true);
      await host.evaluate(() => {
        const original = window.__companionHostRequest;
        window.workbenchFixture.detaches = [];
        window.__companionHostRequest = (raw) => {
          const input = JSON.parse(raw);
          if (input.path !== '/panel/detach') return original(raw);
          window.workbenchFixture.detaches.push(input.payload.ui);
          queueMicrotask(() => window.__companionDesktop.complete(input.id, { ok: true }));
        };
      });
      await host.getByRole('button', { name: 'Palboo', exact: true }).dblclick();
      assert.equal(await host.evaluate(() => window.workbenchFixture.detaches.length), 1);
      assert.equal(
        await host.evaluate(() => window.__companionFloatingPanel.panelPreferences().dockOpen),
        true,
      );
      await host.locator('.csw-layout-menu summary').evaluate((node) => node.click());
      await host.locator('[data-placement=floating]').evaluate((node) => node.click());
      await host.getByRole('button', { name: 'Palboo', exact: true }).press('Enter');
      await host.getByRole('button', { name: 'Palboo', exact: true }).waitFor({ state: 'visible' });
      await host.waitForFunction(() => !window.__companionFloatingPanel.state.open);
      await host.getByRole('button', { name: 'Palboo', exact: true }).dblclick();
      assert.equal(await host.evaluate(() => window.workbenchFixture.detaches.at(-1).open), false);
      await host.evaluate(() => window.__companionFloatingPanel.setOpen(true));
      await host.getByRole('button', { name: 'Palboo', exact: true }).waitFor({ state: 'visible' });
      assert.equal(await host.locator('.csw-view-tabs').count(), 0);
      const { page, projection, errors } = await createPopout(host);
      projection.preferences.ui.layoutMode = 'capsule';
      projection.preferences.ui.open = false;
      projection.preferences.webRevision++;
      await project(page, projection, false);
      await page.evaluate(() => {
        window.popoutFixture.docks = 0;
        window.__companionPopout.dock = async () => {
          window.popoutFixture.docks++;
        };
      });
      for (const action of ['merge', 'split', 'focus']) {
        if (action === 'focus') await page.locator('[data-pane-focus="outline"]').dblclick();
        else
          await page.locator('[data-pane-arrange="outline"]').selectOption(action, { force: true });
        for (const material of ['matte', 'frosted', 'native-glass']) {
          await page.evaluate(
            (material) => window.__companionFloatingPanel.setMaterial(material),
            material,
          );
          assert.equal(await page.locator('.csw-workbench-face').isVisible(), false);
          const dock = page.getByRole('button', { name: '收回聊天', exact: true });
          assert.equal(await dock.isVisible(), true);
          assert.equal(await dock.locator('svg').getAttribute('data-icon'), 'minus');
          for (const button of await page.locator('.csw-window-controls button').all()) {
            const rect = await button.boundingBox();
            near(rect.width, 28, 'window control width');
            near(rect.height, 28, 'window control height');
          }
          await dock.click();
          assert.equal(
            await page.evaluate(() => window.__companionFloatingPanel.state.open),
            true,
            'window remains expanded during return callback',
          );
          assert.equal(await page.locator('.csw-workbench').count(), 1);
        }
      }
      assert.equal(await page.locator('.csw-workbench-controls > button:visible').count(), 1);
      assert.equal(
        await page.locator('[data-action=detach]').getAttribute('aria-label'),
        '放回聊天',
      );
      assert.equal(await page.locator('[data-workbench-close]').count(), 0);
      assert.equal(await page.evaluate(() => window.popoutFixture.docks), 9);
      const pin = page.locator('[data-action="pin"]');
      assert.equal(await pin.count(), 1);
      assert.equal(await pin.getAttribute('aria-pressed'), 'true');
      await pin.click();
      assert.equal(await pin.getAttribute('aria-pressed'), 'false');
      await pin.click();
      assert.equal(await pin.getAttribute('aria-pressed'), 'true');
      assert.deepEqual(await page.evaluate(() => window.popoutFixture.pins), [false, true]);
      assert.equal(await page.locator('[data-workbench-settings]').count(), 0);
      const gear = pin;
      await gear.hover();
      assert.deepEqual(
        await gear.evaluate((node) => ({
          background: getComputedStyle(node).backgroundColor,
          shadow: getComputedStyle(node).boxShadow,
        })),
        { background: 'rgba(0, 0, 0, 0)', shadow: 'none' },
      );
      await page.keyboard.press('Tab');
      await gear.focus();
      assert.deepEqual(
        await gear.evaluate((node) => {
          const style = getComputedStyle(node);
          return {
            keyboard: node.matches(':focus-visible'),
            neutral: style.outlineColor === style.color,
            width: style.outlineWidth,
          };
        }),
        { keyboard: true, neutral: true, width: '1px' },
        'tool icons retain the shared neutral keyboard outline',
      );
      const nav = page.locator('.csw-outline-nav-button').first();
      const toolbar = page.locator('.csw-outline-toolbar');
      await nav.click();
      await page.mouse.move(0, 0);
      await settle(page);
      assert.deepEqual(
        await toolbar.evaluate((node) => ({
          hovered: node.closest('.csw-popover').matches(':hover'),
          opacity: getComputedStyle(node).opacity,
          pointerEvents: getComputedStyle(node).pointerEvents,
          keyboard: document.activeElement.matches(':focus-visible'),
        })),
        { hovered: false, opacity: '0', pointerEvents: 'none', keyboard: false },
        'mouse focus does not leave outline navigation visible after exiting',
      );
      await page.keyboard.press('Tab');
      await nav.focus();
      assert.equal(await toolbar.evaluate((node) => getComputedStyle(node).opacity), '1');
      await page.keyboard.press('Tab');
      assert.equal(
        await page
          .locator('.csw-outline-nav-button')
          .last()
          .evaluate((node) => node === document.activeElement),
        true,
        'hidden navigation remains reachable and visible using the keyboard',
      );
      await gear.focus();
      assert.equal(
        await toolbar.evaluate((node) => getComputedStyle(node).opacity),
        '0',
        'keyboard focus elsewhere does not expose outline navigation',
      );
      if (process.env.PALBOO_TEST_SCREENSHOTS === '1')
        await page.screenshot({ path: resolve(output, 'unified-shell-focus.png') });
      await page.locator('[data-window-control="dock"]').press('Alt+Enter');
      assert.equal(await page.evaluate(() => window.popoutFixture.docks), 10);
      assert.deepEqual(errors, []);
      await page.close();
    },
    { advanceInitialOutline: true },
  ],

  ...chatBindingCases({ mode, settle, chooseLayout, createPopout, project, bundle, output }),
  ...localWorkCases({ mode }),
  ...outlineCases({ mode, createPopout, project }),
  [
    'arrangement menus tabs focus and hidden reading retain the same business nodes',
    async (host) => {
      await mode(host, true);
      const { page, projection, errors } = await createPopout(host);
      await page.setViewportSize({ width: 924, height: 824 });
      await settle(page);
      await page.evaluate(() => {
        window.originalPanes = [...document.querySelectorAll('[data-pane]')];
      });
      const before = await scrollPanes(page, 100, 30, 80);
      for (const label of ['回答大纲', '下一步建议']) {
        const title = page.getByRole('button', { name: label + '：放大查看', exact: true });
        assert.equal(await title.textContent().then((text) => text.trim()), '');
        assert.equal(await title.locator('svg').count(), 1);
      }

      const arrange = (pane, action) =>
        page.locator(`[data-pane-arrange="${pane}"]`).selectOption(action, { force: true });
      await arrange('outline', 'merge');
      assert.equal(await page.locator('[data-pane="next"]').isVisible(), false);
      assert.equal((await reading(page)).promptScrollTop, before.preview);
      await page.getByRole('tab', { name: '下一步建议', exact: true }).click();
      assert.equal(await page.locator('[data-pane="next"]').isVisible(), true);
      await page.getByRole('tab', { name: '回答大纲', exact: true }).click();
      assert.equal(await page.locator('[data-pane="outline"]').isVisible(), true);
      await page.setViewportSize({ width: 1200, height: 824 });
      await settle(page);
      assert.equal(await page.locator('.csw-workbench-tabs').isVisible(), true);
      const outlineTab = page.getByRole('tab', { name: '回答大纲', exact: true });
      await outlineTab.focus();
      await outlineTab.press('ArrowRight');
      assert.equal(
        await page
          .getByRole('tab', { name: '下一步建议', exact: true })
          .evaluate((n) => n === document.activeElement),
        true,
      );
      assert.equal(
        await outlineTab.getAttribute('aria-selected'),
        'true',
        'arrow only moves focus',
      );
      await page.keyboard.press('Enter');
      assert.equal(await page.locator('[data-pane="outline"]').isVisible(), false);
      assert.equal(await page.locator('[data-pane="outline"]').evaluate((n) => n.inert), true);
      near(
        await page.locator('.csw-prompt-preview-scroll').evaluate((n) => n.scrollTop),
        before.preview,
        'preview survives hidden tab',
      );
      await arrange('next', 'reorder');
      assert.equal(
        await page.locator('[role="tab"]').first().getAttribute('data-pane-tab'),
        'next',
      );
      const prefs = await page.evaluate(() => window.__companionFloatingPanel.panelPreferences());
      await page.getByRole('tab', { name: '下一步建议', exact: true }).dblclick();
      assert.equal(await page.locator('.csw-workbench').getAttribute('data-composition'), 'focus');
      assert.deepEqual(
        await page.evaluate(() => window.__companionFloatingPanel.panelPreferences()),
        prefs,
      );
      assert.equal(await page.locator('[data-pane-arrange="next"]').isDisabled(), true);
      await page.keyboard.press('Escape');
      assert.equal(await page.locator('.csw-workbench').getAttribute('data-composition'), 'tabs');
      await arrange('next', 'left');
      assert.equal(
        await page.locator('.csw-workbench-panes').getAttribute('data-axis'),
        'horizontal',
      );
      assert.equal(await page.locator('[data-pane="outline"]').isVisible(), true);
      const restoredOutline = await page
        .locator('[data-view-body="outline"]')
        .evaluate((n) => ({ top: n.scrollTop, max: n.scrollHeight - n.clientHeight }));
      near(
        restoredOutline.top,
        Math.min(before.outline, restoredOutline.max),
        'outline restores as far as current viewport allows',
      );
      near(
        (await reading(page)).panes.outline.scrollTop,
        before.outline,
        'requested reading survives a larger viewport',
      );
      assert.equal(
        await page.evaluate(() => window.originalPanes.every((n) => n.isConnected)),
        true,
      );
      assert.deepEqual(errors, []);
      assert.deepEqual(await page.evaluate(() => window.popoutFixture.unexpected), []);
      if (process.env.PALBOO_TEST_SCREENSHOTS === '1')
        await page.screenshot({ path: resolve(output, 'arrangement-split.png') });
      await arrange('outline', 'merge');
      if (process.env.PALBOO_TEST_SCREENSHOTS === '1')
        await page.screenshot({ path: resolve(output, 'arrangement-tabs.png') });
      await page.getByRole('tab', { name: '下一步建议', exact: true }).click();
      const away = structuredClone(projection);
      away.snapshot.viewToken = 'fixture-other-chat';
      away.snapshot.context.sessionId = 'fixture-other-chat';
      await project(page, away, false);
      near((await reading(page)).panes.outline.scrollTop, 0, 'new chat has its own reading');
      await project(page, projection, false);
      near(
        (await reading(page)).panes.outline.scrollTop,
        before.outline,
        'hidden reading returns with original chat',
      );
      await page.getByRole('tab', { name: '回答大纲', exact: true }).click();
      const savedTabs = await page.evaluate(() =>
        window.__companionFloatingPanel.panelPreferences(),
      );
      await host.evaluate(
        (ui) => window.__companionFloatingPanel.syncPanelPreferences(ui, 8, false),
        savedTabs,
      );
      await page.close();
      const reopened = await createPopout(host);
      assert.equal(
        await reopened.page.locator('.csw-workbench').getAttribute('data-composition'),
        'tabs',
      );
      assert.equal(
        await reopened.page
          .getByRole('tab', { name: '回答大纲', exact: true })
          .getAttribute('aria-selected'),
        'true',
      );
      assert.deepEqual(
        await reopened.page.evaluate(
          () => window.__companionFloatingPanel.panelPreferences().popoutLayout,
        ),
        savedTabs.popoutLayout,
      );
      await reopened.page.close();
    },
    { advanceInitialOutline: true },
  ],
  [
    'arrangement drag previews commits only on drop and cancels without reverting new content',
    async (host) => {
      await mode(host, true);
      const { page, projection, errors } = await createPopout(host);
      await page.setViewportSize({ width: 924, height: 824 });
      await settle(page);
      const pref = () =>
        page.evaluate(() => window.__companionFloatingPanel.panelPreferences().popoutLayout);
      const original = await pref();
      async function dragOver() {
        const header = await box(page, '[data-pane="outline"] > header strong');
        const target = await box(page, '[data-pane="next"]');
        await page.mouse.move(header.x + 20, header.y + header.height / 2);
        await page.mouse.down();
        await page.mouse.move(target.x + target.width / 2, target.y + target.height / 2, {
          steps: 8,
        });
        assert.equal(await page.locator('.csw-drop-preview').isVisible(), true);
      }
      await dragOver();
      assert.deepEqual(await pref(), original);
      projection.snapshot.outlineItems[0].text = '拖动期间完成的新内容';
      projection.snapshot.outlineItems[0].labelText = '拖动期间完成的新内容';
      await project(page, projection, false);
      await page.keyboard.press('Escape');
      await page.mouse.up();
      assert.deepEqual(await pref(), original);
      assert.equal(await page.locator('.csw-drop-preview').isVisible(), false);
      assert.match(
        await page.locator('[data-view-body="outline"]').innerText(),
        /拖动期间完成的新内容/,
      );
      await dragOver();
      await page.evaluate(() => window.dispatchEvent(new Event('blur')));
      await page.mouse.up();
      assert.deepEqual(await pref(), original);
      await dragOver();
      await page.setViewportSize({ width: 880, height: 780 });
      await settle(page);
      await page.mouse.up();
      assert.deepEqual(await pref(), original);
      await page.evaluate(() => {
        window.addEventListener(
          'pointerdown',
          (event) => (window.arrangementPointerId = event.pointerId),
          { capture: true, once: true },
        );
      });
      await dragOver();
      const resized = await page.evaluate(() => {
        const panes = document.querySelector('.csw-workbench-panes');
        const previousWidth = panes.style.width;
        const before = panes.clientWidth;
        panes.style.width = `${before - 32}px`;
        const after = panes.clientWidth;
        const target = panes.querySelector('[data-pane="next"]').getBoundingClientRect();
        // ResizeObserver cannot deliver this change before the release in this task.
        window.dispatchEvent(
          new PointerEvent('pointerup', {
            pointerId: window.arrangementPointerId,
            clientX: target.x + target.width / 2,
            clientY: target.y + target.height / 2,
          }),
        );
        panes.style.width = previousWidth;
        return before !== after;
      });
      assert.equal(resized, true, 'drop probe changes pane geometry');
      await page.mouse.up();
      assert.deepEqual(await pref(), original, 'resize cancels drop before observer delivery');
      await dragOver();
      await page.mouse.up();
      assert.equal((await pref()).group, 'tabs');
      assert.equal((await pref()).active, 'outline');
      const tab = await box(page, '[data-pane-tab="outline"]');
      const panes = await box(page, '.csw-workbench-panes');
      await page.mouse.move(tab.x + tab.width / 2, tab.y + tab.height / 2);
      await page.mouse.down();
      await page.mouse.move(panes.x + panes.width - 12, panes.y + panes.height / 2, { steps: 8 });
      assert.equal((await pref()).group, 'tabs', 'tab drag only previews before drop');
      await page.mouse.up();
      assert.equal((await pref()).group, 'split');
      assert.equal((await pref()).mode, 'horizontal');
      assert.equal((await pref()).first, 'next', 'outline dropped on the right');
      const split = await pref();
      await dragOver();
      await page.mouse.move(1, 1);
      await page.mouse.up();
      assert.deepEqual(await pref(), split, 'outside drop retains layout');
      assert.equal(await page.locator('.csw-drop-preview').isVisible(), false);
      assert.deepEqual(errors, []);
      assert.deepEqual(await page.evaluate(() => window.popoutFixture.unexpected), []);
      await page.close();
    },
    { advanceInitialOutline: true },
  ],

  [
    'layout enhancement keeps panes alive, remembers each surface and adapts without overwriting intent',
    async (host) => {
      await mode(host, true);
      await chooseLayout(host, 'horizontal');
      assert.equal(
        await host.locator('.csw-workbench-panes').getAttribute('data-axis'),
        'vertical',
      );
      const dockPrefs = await host.evaluate(() =>
        window.__companionFloatingPanel.panelPreferences(),
      );
      assert.equal(dockPrefs.dockLayout.mode, 'horizontal');
      await layout(host);
      const { page, projection, errors } = await createPopout(host);
      await page.setViewportSize({ width: 664, height: 564 });
      await page.waitForFunction(
        () => document.querySelector('.csw-workbench-panes').dataset.axis === 'horizontal',
      );
      const before = await scrollPanes(page, 43, 37, 31);
      await page.evaluate(() => {
        window.layoutBodies = [...document.querySelectorAll('.csw-workbench-pane')].map((node) => [
          node,
          node.querySelector('.csw-body').firstElementChild,
        ]);
      });
      const pref = () => page.evaluate(() => window.__companionFloatingPanel.panelPreferences());
      const horizontal = (await pref()).popoutLayout.horizontalRatio;
      // 布局入口在设置覆盖页打开时也应立即显示选中状态。
      await showRetainedSettings(
        page,
        !(await page.locator('.csw-workbench-settings').isVisible()),
      );
      await chooseLayout(page, 'vertical');
      assert.equal(
        await page.locator('[data-layout-mode="vertical"]').getAttribute('aria-pressed'),
        'true',
      );
      await showRetainedSettings(
        page,
        !(await page.locator('.csw-workbench-settings').isVisible()),
      );

      await chooseLayout(page, 'vertical');
      await page.getByRole('separator', { name: '调整大纲与下一步比例' }).press('ArrowDown');
      const vertical = (await pref()).popoutLayout.verticalRatio;
      await chooseLayout(page, 'horizontal');
      const handle = page.getByRole('separator', { name: '调整大纲与下一步比例' });
      assert.equal(await handle.getAttribute('aria-orientation'), 'vertical');
      await handle.press('ArrowRight');
      assert.ok((await pref()).popoutLayout.horizontalRatio > horizontal);
      const startRatio = (await pref()).popoutLayout.horizontalRatio;
      const rect = await handle.boundingBox();
      await page.mouse.move(rect.x + rect.width / 2, rect.y + rect.height / 2);
      await page.mouse.down();
      await page.mouse.move(rect.x + rect.width / 2 + 12, rect.y + rect.height / 2, { steps: 4 });
      await page.mouse.up();
      assert.ok(
        (await pref()).popoutLayout.horizontalRatio > startRatio,
        'pointer follows the horizontal divider',
      );

      assert.equal((await pref()).popoutLayout.verticalRatio, vertical);
      await chooseLayout(page, 'swap');
      assert.equal(
        await page.locator('.csw-workbench-panes > [data-pane]').first().getAttribute('data-pane'),
        'next',
      );
      assert.equal(
        await page.evaluate(() =>
          window.layoutBodies.every(
            ([node, child]) =>
              node.isConnected && node.querySelector('.csw-body').firstElementChild === child,
          ),
        ),
        true,
      );
      const now = await reading(page);
      near(now.panes.outline.scrollTop, before.outline, 'layout keeps outline reading');
      near(now.panes.next.scrollTop, before.next, 'layout keeps next reading');
      near(now.promptScrollTop, before.preview, 'layout keeps preview reading');
      assert.deepEqual((await pref()).dockLayout, dockPrefs.dockLayout);
      await page.setViewportSize({ width: 424, height: 564 });
      await page.waitForFunction(
        () => document.querySelector('.csw-workbench-panes').dataset.axis === 'vertical',
      );
      assert.equal((await pref()).popoutLayout.mode, 'horizontal');
      await page.setViewportSize({ width: 664, height: 564 });
      await page.waitForFunction(
        () => document.querySelector('.csw-workbench-panes').dataset.axis === 'horizontal',
      );
      await chooseLayout(page, 'auto');
      // 16px pane padding + 24px native inset: exit below 528, enter at 560.
      for (const [width, axis] of [
        [527, 'vertical'],
        [540, 'vertical'],
        [561, 'horizontal'],
        [540, 'horizontal'],
      ]) {
        await page.setViewportSize({ width, height: 564 });
        await page.waitForFunction(
          (expected) => document.querySelector('.csw-workbench-panes')?.dataset.axis === expected,
          axis,
        );
        await settle(page);
        assert.equal(await page.locator('.csw-workbench-panes').getAttribute('data-axis'), axis);
      }
      await page.setViewportSize({ width: 664, height: 564 });
      await settle(page);
      if (process.env.PALBOO_TEST_SCREENSHOTS === '1')
        await page.screenshot({ path: resolve(output, 'layout-horizontal.png') });
      projection.preferences.ui = await pref();
      const saved = projection.preferences.ui;
      await host.evaluate(
        (ui) => window.__companionFloatingPanel.syncPanelPreferences(ui, 4, false),
        saved,
      );
      await settle(host);
      assert.deepEqual(
        await host.evaluate(() => window.__companionFloatingPanel.panelPreferences().popoutLayout),
        saved.popoutLayout,
      );
      assert.equal(
        await host.locator('.csw-workbench-panes').getAttribute('data-axis'),
        'vertical',
      );
      await page.close();
      const reopened = await createPopout(host);
      assert.deepEqual(
        await reopened.page.evaluate(
          () => window.__companionFloatingPanel.panelPreferences().popoutLayout,
        ),
        saved.popoutLayout,
      );
      await chooseLayout(reopened.page, 'reset');
      const reset = await reopened.page.evaluate(() =>
        window.__companionFloatingPanel.panelPreferences(),
      );
      assert.deepEqual(reset.popoutLayout, {
        group: 'split',
        active: 'outline',
        mode: 'auto',
        first: 'outline',
        verticalRatio: 0.45,
        horizontalRatio: 0.4,
      });
      assert.deepEqual(reset.dockLayout, saved.dockLayout);
      await chooseLayout(host, 'vertical');
      await host.locator('.csw-layout-menu summary').evaluate((node) => node.click());
      if (process.env.PALBOO_TEST_SCREENSHOTS === '1')
        await host.screenshot({ path: resolve(output, 'layout-docked-menu.png') });
      assert.deepEqual(errors, []);
      assert.deepEqual(await reopened.page.evaluate(() => window.popoutFixture.unexpected), []);
    },
    { advanceInitialOutline: true },
  ],
  [
    '回答生成期间大纲统一等待，完成后恢复，弹出使用同一状态',
    async (page) => {
      await mode(page, true);
      await page.evaluate(() => {
        const stop = document.createElement('button');
        stop.id = 'fixture-stop';
        stop.setAttribute('aria-label', '停止');
        stop.textContent = '停止';
        document.querySelector('#answer').prepend(stop);
        document.querySelector('#answer h2').textContent = '新的回答正在生成';
        window.__companionFloatingPanel.scan();
      });
      const body = page.locator('[data-view-body="outline"]');
      await page.waitForFunction(() =>
        document
          .querySelector('[data-view-body="outline"]')
          ?.textContent.includes('回答完成后显示大纲'),
      );
      assert.equal(await body.locator('.csw-progress-ring').count(), 1);
      assert.equal(
        await body.locator('[data-outline-id]').count(),
        0,
        'new answer clears old outline',
      );
      const popout = await createPopout(page, true);
      try {
        assert.match(
          await popout.page.locator('[data-view-body="outline"]').innerText(),
          /回答完成后显示大纲/,
        );
        assert.equal(
          await popout.page.locator('[data-view-body="outline"] .csw-progress-ring').count(),
          1,
        );
        if (process.env.PALBOO_TEST_SCREENSHOTS === '1')
          await page.screenshot({ path: resolve(output, 'outline-waiting.png') });
        await page.evaluate(() => {
          document.querySelector('#fixture-stop').remove();
          window.__companionFloatingPanel.scan();
        });
        await page.waitForFunction(() =>
          document.querySelector('[data-view-body="outline"] [data-outline-id]'),
        );
        popout.projection.snapshot = await page.evaluate(() =>
          window.__companionFloatingPanel.exportPanelState(),
        );
        await project(popout.page, popout.projection, false);
        assert.ok(
          await popout.page.locator('[data-view-body="outline"] [data-outline-id]').count(),
        );
        assert.deepEqual(popout.errors, []);
      } finally {
        await popout.page.close();
      }
    },
    { advanceInitialOutline: true },
  ],
  [
    'complete workbench flow isolates late results and preserves layout and reading',
    async (page, baseline) => {
      await page.evaluate(() => {
        window.workbenchFixture.deferred = [];
        const answer = document.querySelector('#answer');
        for (let i = 0; i < 30; i++) {
          const heading = document.createElement('h2');
          heading.textContent = `流程章节 ${i + 1}`;
          answer.append(heading);
        }
        window.__companionFloatingPanel.scan();
      });
      await page.waitForFunction(
        () => window.__companionFloatingPanel.state.outlineItems.length === 24,
      );
      await mode(page, true);
      await layout(page);
      await page.locator('[data-view-body="outline"]').evaluate((node) => {
        node.scrollTop = 120;
        window.workbenchFixture.outlineBody = node;
      });
      await page.getByRole('button', { name: 'Palboo', exact: true }).press('Enter');
      await page.getByRole('button', { name: 'Palboo', exact: true }).press('Enter');
      await page.waitForFunction(() => window.__companionFloatingPanel.state.dockStatus === 'open');
      await settle(page);
      near((await reading(page)).panes.outline.scrollTop, 120, 'capsule reopen retains reading');
      await page.locator('[data-view-body="outline"]').evaluate((node) => {
        window.workbenchFixture.outlineBody = node;
      });
      await page.locator('[data-refresh="next"]').click();
      await page.waitForFunction(() => window.workbenchFixture.deferred.length === 1);
      for (const action of ['horizontal', 'swap', 'vertical', 'auto', 'swap', 'merge', 'split'])
        await chooseLayout(page, action);
      assert.equal(
        await page.evaluate(
          () =>
            window.workbenchFixture.requests.filter(({ path }) => path === '/stepwise/generate')
              .length,
        ),
        1,
        'layout during generation does not request again',
      );

      assert.equal(
        await page.evaluate(
          () =>
            document.querySelector('[data-view-body="outline"]') ===
            window.workbenchFixture.outlineBody,
        ),
        true,
        'generating next does not rebuild outline',
      );
      near(
        (await reading(page)).panes.outline.scrollTop,
        120,
        'generation preserves outline reading',
      );
      const original = await page.evaluate(() =>
        window.__companionFloatingPanel.exportPanelState(),
      );
      const jump = await page.evaluate(
        (source) =>
          window.__companionFloatingPanel.panelCommand({
            ...source,
            kind: 'outline-jump',
            id: source.outlineItems[10].id,
          }),
        original,
      );
      assert.equal(jump.ok, true, 'outline remains operable during generation');

      await page.evaluate(() => {
        document.body.dataset.companionThreadId = 'fixture-thread-b';
        for (const attribute of ['data-thread-id', 'data-response-annotation-conversation'])
          for (const node of document.querySelectorAll(`[${attribute}]`))
            node.setAttribute(attribute, 'fixture-thread-b');
        document.querySelector('#answer h2').textContent = '聊天 B 新章节';
        window.__companionFloatingPanel.scan();
      });
      await page.waitForFunction(
        () =>
          window.__companionFloatingPanel.exportPanelState().context.sessionId ===
            'fixture-thread-b' && window.__companionFloatingPanel.state.scanStatus === 'ready',
      );
      await page.locator('[data-refresh="next"]').click();
      await page.waitForFunction(() => window.workbenchFixture.deferred.length === 2);
      await page.evaluate(() =>
        window.__companionDesktop.complete(window.workbenchFixture.deferred[0].id, {
          items: [{ label: '过期 A', prompt: '过期 A 不得出现在 B' }],
        }),
      );
      await settle(page);
      assert.equal(
        await page.evaluate(() => window.__companionFloatingPanel.state.bridgeStatus),
        'pending',
        'late A does not complete B request',
      );
      assert.equal(
        await page.evaluate(() => window.__companionFloatingPanel.state.prompts.length),
        0,
        'late A is discarded',
      );
      const staleFill = await page.evaluate(
        (source) =>
          window.__companionFloatingPanel.panelCommand({
            ...source,
            kind: 'fill',
            index: 0,
            submit: false,
          }),
        original,
      );
      assert.equal(staleFill.ok, false, 'old A command cannot write into B');
      assert.equal(await page.locator('#composer-form .ProseMirror').innerText(), '');
      await page.evaluate(() =>
        window.__companionDesktop.complete(window.workbenchFixture.deferred[1].id, {
          items: Array.from({ length: 4 }, (_, i) => ({
            label: `B 建议 ${i + 1}`,
            summary: '连续流程验证',
            prompt: `B 建议 ${i + 1}\n${'这是合成预览内容，用于确认阅读位置。\n'.repeat(80)}`,
          })),
        }),
      );
      await page.waitForFunction(() => window.__companionFloatingPanel.state.prompts.length === 4);
      assert.equal(
        await page
          .locator('[data-view-body="next"]')
          .innerText()
          .then((t) => t.includes('过期 A')),
        false,
      );
      await page.getByRole('separator', { name: '调整工作台宽度' }).press('ArrowLeft');
      await page.getByRole('separator', { name: '调整大纲与下一步比例' }).press('ArrowDown');
      const preferences = await page.evaluate(() =>
        window.__companionFloatingPanel.panelPreferences(),
      );
      await page.setViewportSize({ width: 880, height: 960 });
      await page.waitForFunction(() => window.__companionFloatingPanel.state.dockStatus === 'open');
      await page.setViewportSize({ width: 440, height: 960 });
      await page.waitForFunction(
        () => window.__companionFloatingPanel.state.dockStatus === 'space',
      );
      near(
        (await page.locator(slotSelector).boundingBox()).width,
        0,
        'collapse releases the chat width',
      );
      await page.setViewportSize(wide);
      await page.waitForFunction(() => window.__companionFloatingPanel.state.dockStatus === 'open');
      const collapsed = await page.evaluate(() =>
        window.__companionFloatingPanel.panelPreferences(),
      );
      for (const key of ['dockOpen', 'dockWidth', 'splitRatio'])
        assert.equal(collapsed[key], preferences[key], `${key} retains user intent`);
      await settle(page);
      await layout(page);
      const before = await scrollPanes(page, 90, 20, 25);
      assert.equal(before.outline, 90);
      const hostReading = await reading(page);
      const { page: popout, projection, errors } = await createPopout(page, true);
      const arrived = await reading(popout);
      near(
        arrived.panes.outline.scrollTop,
        hostReading.panes.outline.scrollTop,
        'outbound outline reading',
      );
      near(arrived.promptScrollTop, hostReading.promptScrollTop, 'outbound preview reading');
      await page.evaluate(() => window.__companionFloatingPanel.setDetached(true));
      near(
        (await page.locator(slotSelector).boundingBox()).width,
        0,
        'popout releases the entire dock width',
      );
      assert.equal(await page.locator('.csw-dock-entry').count(), 0, 'no orphan sidebar entry');
      assert.equal(
        await page.locator('.csw-workbench').isVisible(),
        false,
        'source relinquishes interaction after target ready',
      );
      await popout.locator('.csw-list [data-index="2"]').hover();
      await popout.waitForFunction(
        () => window.__companionFloatingPanel.panelReadingState().promptPreviewIndex === 2,
      );
      await scrollPanes(popout, 65, 30, 40);
      const returned = await reading(popout);
      await page.evaluate(
        (reading) => window.__companionFloatingPanel.setDetached(false, null, reading),
        returned,
      );
      await popout.close();
      await settle(page);
      assert.ok((await box(page, slotSelector)).width >= 300, 'return restores expanded dock');
      const restored = await reading(page);
      near(
        restored.panes.outline.scrollTop,
        returned.panes.outline.scrollTop,
        'return outline reading',
      );
      near(restored.promptScrollTop, returned.promptScrollTop, 'return preview reading');
      assert.equal(restored.promptPreviewIndex, 2, 'return selected preview');
      assert.equal(
        restored.viewToken,
        projection.snapshot.viewToken,
        'same B context through handoff',
      );
      assert.deepEqual(errors, []);
      await page.locator('.csw-layout-menu summary').evaluate((node) => node.click());
      await page.getByRole('button', { name: 'Palboo', exact: true }).press('Enter');
      const closed = await page.evaluate(() => window.__companionFloatingPanel.panelPreferences());
      assert.equal(closed.dockOpen, false, 'explicit close updates intent');
      await page.setViewportSize({ width: 1500, height: 960 });
      await settle(page);
      assert.equal(
        await page.locator('.csw-workbench').isVisible(),
        false,
        'explicit close stays closed',
      );
      await page.setViewportSize(wide);
      await mode(page, false);
      await hostUnchanged(page, baseline);
      assert.equal(
        await page.evaluate(
          () =>
            window.workbenchFixture.requests.filter((r) => r.path === '/stepwise/generate').length,
        ),
        2,
        'only the two explicit clicks generate',
      );
    },
    { advanceInitialOutline: true },
  ],
  [
    'chat content replacement keeps the workbench on the right and rebinds its layout',
    async (page) => {
      await mode(page, true);
      await openChatSurface(page);
      for (let i = 0; i < 3; i++) {
        const immediate = await page.evaluate(() => {
          const old = document.querySelector('[data-palboo-chat-content]');
          const row = old.parentElement;
          const next = old.cloneNode(true);
          next.removeAttribute('data-palboo-chat-content');
          window.workbenchFixture.replacedContent = old;
          old.remove();
          // 宿主切换空聊天/已有对话时，会把新内容追加到仍存在的占位后面。
          row.append(next);
          const slot = row.querySelector('[data-palboo-dock]');
          return next.getBoundingClientRect().right <= slot.getBoundingClientRect().left + 1;
        });
        assert.equal(immediate, true, 'replacement must not produce a left-docked frame');
        await page.waitForFunction(() => {
          const content = document.querySelector('#foreground-chat [data-palboo-chat-content]');
          return content && window.__companionFloatingPanel.state.dockStatus === 'open';
        });
        await settle(page);
        const content = await box(page, '#foreground-chat [data-palboo-chat-content]');
        const slot = await box(page, '#foreground-chat [data-palboo-dock]');
        const composer = await box(page, '#foreground-composer');
        const panel = await box(page, panelSelector);
        assert.ok(content.x + content.width <= slot.x + 1, 'chat stays left');
        assert.ok(composer.x + composer.width <= slot.x + 1, 'composer stays left');
        near(panel.x, slot.x, 'panel follows the right slot');
        assert.equal(await page.locator(slotSelector).count(), 1);
        assert.equal(await page.locator('[data-companion-stepwise-root]').count(), 1);
        assert.equal(
          await page.evaluate(() =>
            window.workbenchFixture.replacedContent.hasAttribute('data-palboo-chat-content'),
          ),
          false,
          'old content released',
        );
      }
      await page.evaluate(() => window.__companionFloatingPanel.setWorkbench(false));
      await settle(page);
      assert.equal(
        await page.locator('[data-palboo-chat-row],[data-palboo-chat-content]').count(),
        0,
      );
      assert.equal(await page.locator(slotSelector).count(), 0);
    },
    { virtualClock: true },
  ],
  [
    'main reading position returns after foreground chat closes',
    async (page) => {
      await page.evaluate(() => {
        const answer = document.querySelector('#answer');
        for (let i = 0; i < 35; i++) {
          const h = document.createElement('h2');
          h.textContent = `章节 ${i}`;
          answer.append(h);
        }
        window.__companionFloatingPanel.scan();
      });
      await page.waitForFunction(
        () => window.__companionFloatingPanel.state.outlineItems.length >= 24,
      );
      await mode(page, true);
      await page.locator('[data-pane="outline"] .csw-body').evaluate((n) => (n.scrollTop = 120));
      const top = await page
        .locator('[data-pane="outline"] .csw-body')
        .evaluate((n) => n.scrollTop);
      assert.ok(top > 0);
      await openChatSurface(page);
      await page.waitForFunction(
        () => window.__companionFloatingPanel.state.scanStatus === 'ready',
      );
      await page.locator('#foreground-chat').evaluate((n) => n.remove());
      await page.waitForFunction(
        () =>
          window.__companionFloatingPanel.state.dockStatus === 'open' &&
          !document.querySelector('#foreground-chat'),
      );
      await page.waitForFunction(
        () =>
          !window.__companionFloatingPanel
            .exportPanelState()
            .context.paneKey.startsWith('pane:dialog:') &&
          window.__companionFloatingPanel.state.outlineItems.length >= 24,
      );
      await settle(page);
      near(
        await page.locator('[data-pane="outline"] .csw-body').evaluate((n) => n.scrollTop),
        top,
        'main reading restored',
      );
    },
    { advanceInitialOutline: true },
  ],

  [
    'foreground chat owns the workbench and its composer; closing restores main layout',
    async (page, baseline) => {
      await mode(page, true);
      const before = await layout(page);
      await openChatSurface(page);
      await page.waitForFunction(() =>
        window.__companionFloatingPanel
          .exportPanelState()
          .context.paneKey.startsWith('pane:dialog:'),
      );
      const chat = await box(page, '[data-palboo-chat-content]');
      const slot = await box(page, '#foreground-chat [data-palboo-dock]');
      const composer = await box(page, '#foreground-composer');
      const panel = await box(page, panelSelector);
      assert.ok(chat.x + chat.width <= slot.x + 1);
      assert.ok(composer.x + composer.width <= slot.x + 1);
      near(panel.x, slot.x, 'actual panel inside slot');
      assert.equal(await page.locator(slotSelector).count(), 1);
      near(
        (await box(page, '#fixture-host-content')).width,
        baseline.width,
        'background workspace fully released',
      );
      await page.waitForFunction(() => {
        const p = window.__companionFloatingPanel;
        return p.state.scanStatus === 'ready' && !!p.state.lastAssistantHash;
      });
      const result = await page.evaluate(() => {
        const p = window.__companionFloatingPanel;
        p.scan();
        p.state.prompts.push({ label: '合成填入', summary: '验证目标', prompt: 'FOREGROUND_ONLY' });
        p.renderFloat();
        const state = p.exportPanelState();
        return p.panelCommand({
          kind: 'fill',
          instanceId: state.instanceId,
          context: state.context,
          viewToken: state.viewToken,
          promptToken: state.promptToken,
          index: 0,
          submit: false,
        });
      });
      assert.equal(result.ok, true, JSON.stringify(result));
      assert.equal(
        await page.locator('#foreground-composer .ProseMirror').innerText(),
        'FOREGROUND_ONLY',
      );
      assert.equal(await page.locator('#fixture-host-content .ProseMirror').innerText(), '');
      await page.locator('#foreground-chat').evaluate((node) => node.remove());
      await page.waitForFunction(
        () =>
          !document.querySelector('[data-palboo-chat-row]') &&
          window.__companionFloatingPanel.state.dockStatus === 'open',
      );
      await settle(page);
      near((await layout(page)).slot.width, before.slot.width, 'main width restored');
      await hostUnchanged(page);
    },
    { advanceInitialOutline: true },
  ],
  [
    'narrow foreground chat preserves saved open state and width',
    async (page) => {
      await mode(page, true);
      const preferences = await page.evaluate(() =>
        window.__companionFloatingPanel.panelPreferences(),
      );
      await openChatSurface(page, 720);
      assert.equal(await page.locator('.csw-workbench').isVisible(), true);
      near(
        (await page.locator('#foreground-chat [data-palboo-dock]').boundingBox()).width,
        240,
        'narrow foreground chat keeps the minimum sidebar visible',
      );
      const current = await page.evaluate(() => window.__companionFloatingPanel.panelPreferences());
      assert.equal(current.dockOpen, preferences.dockOpen);
      assert.equal(current.dockWidth, preferences.dockWidth);
      await page.locator('#foreground-chat').evaluate((node) => node.remove());
      await page.waitForFunction(() => window.__companionFloatingPanel.state.dockStatus === 'open');
      await settle(page);
      await layout(page);
    },
    { virtualClock: true },
  ],
  [
    'workbench surfaces omit settings buttons without replacing content',
    async (host) => {
      await mode(host, true);
      const { page: popout, projection, errors } = await createPopout(host);
      await scrollPanes(popout, 43, 37, 31);
      for (const surface of ['dock', 'floating', 'popout']) {
        const page = surface === 'popout' ? popout : host;
        if (surface === 'floating') {
          await page.locator('[data-placement=floating]').evaluate((node) => node.click());
        }
        await settle(page);
        const before = await page.evaluate(() => {
          window.settingsTestPanes = [...document.querySelectorAll('.csw-workbench-pane')];
          return window.__companionFloatingPanel.panelPreferences();
        });
        const readingBefore = await reading(page);
        for (const action of ['click', 'dispatch']) {
          await page.locator('[data-legacy-settings]').evaluate((button, action) => {
            if (action === 'click') button.click();
            else button.dispatchEvent(new MouseEvent('click', { bubbles: true }));
          }, action);
          await settle(page);
          assert.equal(
            await page.locator('.csw-workbench-settings').isVisible(),
            false,
            surface + ' reopened retired settings via ' + action,
          );
        }
        assert.equal(
          await page.getByRole('button', { name: '旧版内置设置', exact: true }).count(),
          0,
        );
        assert.equal(await page.getByRole('button', { name: '设置', exact: true }).count(), 0);
        assert.equal(await page.locator('.csw-workbench-settings').isVisible(), false);
        assert.equal(await page.locator('.csw-workbench-panes').isVisible(), true);
        assert.equal(
          await page.evaluate(() => window.settingsTestPanes.every((node) => node.isConnected)),
          true,
        );
        assert.deepEqual(
          await page.evaluate(() => window.__companionFloatingPanel.panelPreferences()),
          before,
        );
        assert.equal(await page.locator('.csw-settings:visible').count(), 0);
        assert.deepEqual(await reading(page), readingBefore);
      }
      assert.equal(
        await host.evaluate(
          () => window.workbenchFixture.requests.filter((r) => r.path === '/settings/open').length,
        ),
        0,
      );
      // Old saved tabs and Web Settings updates reach the same native window projection.
      for (const material of ['matte', 'frosted', 'native-glass']) {
        for (const liquidVariant of ['regular', 'clear']) {
          Object.assign(projection.preferences.ui, {
            material,
            liquidVariant,
            activeTab: 'settings',
          });
          projection.preferences.webRevision++;
          await project(popout, projection, false);
          const prefs = await popout.evaluate(() =>
            window.__companionFloatingPanel.panelPreferences(),
          );
          assert.deepEqual([prefs.material, prefs.liquidVariant], [material, liquidVariant]);
          assert.equal(await popout.locator('.csw-workbench-panes').isVisible(), true);
          assert.equal(await popout.locator('.csw-workbench-settings').isVisible(), false);
        }
      }
      assert.equal(await popout.evaluate(() => window.popoutFixture.settingsOpens), 0);
      assert.deepEqual(errors, []);
    },
    { advanceInitialOutline: true },
  ],
  ...[false, true].map((foreground) => [
    `annotation editor keeps ${foreground ? 'foreground chat' : 'main chat'} docking stable`,
    async (page) => {
      await mode(page, true);
      if (foreground) await openChatSurface(page);
      await settle(page);
      const before = await page.evaluate(() => {
        const slot = document.querySelector('[data-palboo-dock]');
        window.workbenchFixture.annotationSlot = slot;
        return {
          width: slot.getBoundingClientRect().width,
          prefs: window.__companionFloatingPanel.panelPreferences(),
        };
      });
      for (const explicitNonModal of [false, true]) {
        await page.evaluate(
          ({ foreground, explicitNonModal }) => {
            const composer = document.querySelector(
              foreground ? '#foreground-composer' : '#composer-form',
            );
            const chip = document.createElement('button');
            chip.id = 'annotation-chip';
            chip.type = 'button';
            chip.textContent = '已添加的注释';
            composer.prepend(chip);
            const editor = document.createElement('div');
            editor.id = 'annotation-editor';
            editor.setAttribute('role', 'dialog');
            if (explicitNonModal) editor.setAttribute('aria-modal', 'false');
            editor.style.cssText =
              'position:fixed;left:320px;top:420px;width:300px;height:130px;background:white;z-index:100';
            editor.innerHTML =
              '<textarea aria-label="修改注释" style="width:260px;height:60px">合成注释</textarea><button type="button">删除注释</button>';
            editor.querySelector('button').onclick = () => {
              chip.remove();
              editor.remove();
            };
            chip.onclick = () => document.body.append(editor);
          },
          { foreground, explicitNonModal },
        );
        await page.locator('#annotation-chip').click();
        await settle(page);
        assert.equal(
          await page.evaluate(() => window.__companionFloatingPanel.state.dockStatus),
          'open',
          'annotation popover must not suspend docking',
        );
        await page.getByRole('textbox', { name: '修改注释' }).fill('修改后的合成注释');
        // Cross the editor/workbench boundary repeatedly; focus must not pick a different surface.
        for (let i = 0; i < 3; i++) {
          await page.locator('.csw-workbench').hover();
          await page.getByRole('textbox', { name: '修改注释' }).click();
          const stable = await page.evaluate(async () => {
            const original = window.workbenchFixture.annotationSlot;
            const samples = [];
            for (let frame = 0; frame < 6; frame++) {
              await new Promise(requestAnimationFrame);
              samples.push(
                original.isConnected &&
                  document.querySelector('[data-palboo-dock]') === original &&
                  window.__companionFloatingPanel.state.dockStatus === 'open',
              );
            }
            return {
              stable: samples.every(Boolean),
              width: original.getBoundingClientRect().width,
            };
          });
          assert.equal(stable.stable, true, 'same dock stays mounted across frames');
          near(stable.width, before.width, 'annotation does not shift chat width');
        }
        assert.equal(
          await page.getByRole('textbox', { name: '修改注释' }).inputValue(),
          '修改后的合成注释',
        );
        await page.getByRole('button', { name: '删除注释', exact: true }).click();
        await settle(page);
        assert.equal(await page.locator('#annotation-chip,#annotation-editor').count(), 0);
      }
      assert.deepEqual(
        await page.evaluate(() => window.__companionFloatingPanel.panelPreferences()),
        before.prefs,
      );
      assert.equal(await page.locator(slotSelector).count(), 1);
      assert.equal(
        await page.evaluate(
          () =>
            window.workbenchFixture.requests.filter((r) => r.path === '/stepwise/generate').length,
        ),
        0,
      );
    },
    { advanceInitialOutline: true },
  ]),
  [
    'modal suspends docking and restores foreground chat without changing preferences',
    async (page) => {
      await mode(page, true);
      await openChatSurface(page);
      await page.locator('#foreground-chat #answer').evaluate((answer) => {
        answer.innerHTML = Array.from(
          { length: 24 },
          (_, i) => `<h2>前景目录 ${i + 1}</h2><p>这是需要保留阅读位置的前景聊天合成回答。</p>`,
        ).join('');
      });
      await page.waitForFunction(() => {
        const s = window.__companionFloatingPanel.state;
        return s.scanStatus === 'ready' && s.outlineItems.at(-1)?.text === '前景目录 24';
      });
      const outline = page.locator('#foreground-chat [data-pane="outline"] .csw-body');
      const lastHeading = outline.getByText('前景目录 24', { exact: true });
      await lastHeading.waitFor();
      const readingKey = await outline.getAttribute('data-reading-key');
      assert.ok(readingKey);
      const readingBefore = await outline.evaluate((node) => {
        node.scrollTop = 60;
        return node.scrollTop;
      });
      assert.equal(readingBefore, 60);
      const prefs = await page.evaluate(() => window.__companionFloatingPanel.panelPreferences());
      await page.evaluate(() => {
        const modal = document.createElement('div');
        modal.id = 'settings-dialog';
        modal.setAttribute('role', 'dialog');
        modal.setAttribute('aria-modal', 'true');
        modal.style.cssText = 'position:fixed;inset:100px;z-index:100;background:white';
        document.body.append(modal);
        // The host can rescan before the dock receives its next layout frame.
        window.__companionFloatingPanel.scan();
      });
      await page.waitForFunction(
        () => window.__companionFloatingPanel.state.dockStatus === 'suspended',
      );
      assert.equal(await page.locator(slotSelector).count(), 0);
      assert.equal(await page.locator('.csw-workbench').isVisible(), false);
      assert.equal(await page.locator('[data-palboo-chat-row]').count(), 0);
      await page.locator('#settings-dialog').evaluate((node) => node.remove());
      await page.waitForFunction(() => window.__companionFloatingPanel.state.dockStatus === 'open');
      await settle(page);
      assert.equal(
        await page.locator('#foreground-chat [data-companion-stepwise-root]').count(),
        1,
      );
      await lastHeading.waitFor();
      assert.equal(await outline.getAttribute('data-reading-key'), readingKey);
      near(
        await outline.evaluate((node) => node.scrollTop),
        readingBefore,
        'modal preserves reading',
      );
      const after = await page.evaluate(() => window.__companionFloatingPanel.panelPreferences());
      assert.equal(after.dockWidth, prefs.dockWidth);
      assert.equal(after.dockOpen, prefs.dockOpen);
      await page.evaluate(() => window.__companionFloatingPanel.destroy());
      assert.equal(
        await page.locator('[data-palboo-chat-row],[data-palboo-chat-content]').count(),
        0,
      );
    },
    { virtualClock: true },
  ],

  [
    'popout restores independent pane reading and ordinary projections preserve it',
    async (host) => {
      await mode(host, true);
      const { page, projection, errors } = await createPopout(host);
      const tops = await scrollPanes(page, 43, 67, 31);
      assert.deepEqual(
        tops,
        { outline: 43, next: 67, preview: 31 },
        'fixture really scrolls all reading surfaces',
      );
      projection.snapshot.readingState = { ...(await reading(page)), promptPreviewIndex: 2 };
      await scrollPanes(page, 0, 0);
      await project(page, projection, true);
      const restored = await reading(page);
      near(restored.panes.outline.scrollTop, 43, 'outline scroll restored');
      near(restored.panes.next.scrollTop, 67, 'Stepwise scroll restored');
      near(restored.promptScrollTop, 31, 'preview scroll restored');
      assert.equal(
        await page.locator('.csw-prompt-preview').getAttribute('data-preview-index'),
        '2',
        `DOM preview must follow restored selection; runtime index=${restored.promptPreviewIndex}`,
      );
      await scrollPanes(page, 89, 103, 47);
      const before = await reading(page);
      projection.snapshot.accentColor = 'rgb(48, 164, 108)';
      await project(page, projection, false);
      assert.deepEqual(
        await reading(page),
        before,
        'ordinary projection does not overwrite local reading',
      );
      const separator = page.getByRole('separator', { name: '调整大纲与下一步比例' });
      await separator.press('ArrowDown');
      const saved = await page.evaluate(() => window.popoutFixture.saves.at(-1));
      assert.equal(saved.layoutMode, 'workbench');
      assert.equal(
        saved.splitRatio,
        await page.evaluate(() => window.__companionFloatingPanel.panelPreferences().splitRatio),
      );
      assert.deepEqual(await page.evaluate(() => window.popoutFixture.unexpected), []);
      assert.deepEqual(errors, []);
    },
    { advanceInitialOutline: true },
  ],
  [
    'popout rejects stale reading per pane and for a different task',
    async (host) => {
      await mode(host, true);
      const { page, projection, errors } = await createPopout(host);
      const valid = await reading(page);
      for (const stalePane of ['outline', 'next']) {
        await scrollPanes(page, 0, 0);
        const incoming = structuredClone(valid);
        incoming.panes.outline.scrollTop = 53;
        incoming.panes.next.scrollTop = 71;
        incoming.panes[stalePane].contentToken = 'stale-content';
        incoming.promptPreviewIndex = 2;
        incoming.promptScrollTop = 29;
        projection.snapshot.readingState = incoming;
        await project(page, projection, true);
        const actual = await reading(page);
        near(actual.panes[stalePane].scrollTop, 0, `${stalePane} stale scroll ignored`);
        const other = stalePane === 'outline' ? 'next' : 'outline';
        near(
          actual.panes[other].scrollTop,
          incoming.panes[other].scrollTop,
          `${other} valid scroll restored independently`,
        );
        assert.equal(
          await page.locator('.csw-prompt-preview').getAttribute('data-preview-index'),
          stalePane === 'next' ? '0' : '2',
          `${stalePane} stale token; runtime preview index=${actual.promptPreviewIndex}`,
        );
        if (stalePane === 'next') near(actual.promptScrollTop, 0, 'stale preview scroll ignored');
      }
      await scrollPanes(page, 0, 0);
      projection.snapshot.readingState = structuredClone(valid);
      projection.snapshot.readingState.viewToken = 'different-task';
      projection.snapshot.readingState.panes.outline.scrollTop = 53;
      projection.snapshot.readingState.panes.next.scrollTop = 71;
      await project(page, projection, true);
      const rejected = await reading(page);
      near(rejected.panes.outline.scrollTop, 0, 'different task outline scroll ignored');
      near(rejected.panes.next.scrollTop, 0, 'different task Stepwise scroll ignored');
      assert.deepEqual(await page.evaluate(() => window.popoutFixture.unexpected), []);
      assert.deepEqual(errors, []);
    },
    { advanceInitialOutline: true },
  ],
  [
    'collapsed capsule frees the sidebar without prompts when space is insufficient',
    async (page, baseline) => {
      await mode(page, true);
      await page.getByRole('button', { name: 'Palboo', exact: true }).press('Enter');
      await page.waitForFunction(
        () => window.__companionFloatingPanel.state.dockStatus === 'closed',
      );
      const rail = page.locator(slotSelector);
      const entry = page.getByRole('button', { name: 'Palboo', exact: true });
      assert.equal(await rail.locator(':scope > button:visible').count(), 0);
      near((await rail.boundingBox()).width, 0, 'no empty sidebar');
      assert.equal(await entry.isVisible(), true);
      assert.equal(
        await page
          .locator('[data-companion-stepwise-root]')
          .evaluate((n) => n.parentNode === document.body),
        true,
      );
      assert.equal(await rail.locator('summary:visible').count(), 0);
      if (process.env.PALBOO_TEST_SCREENSHOTS === '1')
        await page.screenshot({ path: resolve(output, 'collapsed-capsule.png') });
      await entry.press('Enter');
      await page.waitForFunction(() => window.__companionFloatingPanel.state.dockStatus === 'open');
      await page.setViewportSize({ width: 880, height: 960 });
      await page.waitForFunction(() => window.__companionFloatingPanel.state.dockStatus === 'open');
      await page.setViewportSize({ width: 440, height: 960 });
      await page.waitForFunction(
        () => window.__companionFloatingPanel.state.dockStatus === 'space',
      );
      await entry.press('Enter');
      for (let i = 0; i < 3; i++) {
        await entry.press('Enter');
        assert.equal(await page.locator('.csw-dock-menu,.csw-dock-warning').count(), 0);
        assert.equal(await page.locator('.csw-workbench').isVisible(), false);
        assert.equal(
          await page.evaluate(() => window.__companionFloatingPanel.state.layoutMode),
          'workbench',
        );
      }
      assert.equal(
        await page.evaluate(() => window.workbenchFixture.unexpected.includes('/panel/detach')),
        false,
      );
      if (process.env.PALBOO_TEST_SCREENSHOTS === '1')
        await page.screenshot({ path: resolve(output, 'space-collapsed.png') });
      await page.setViewportSize(wide);
      await page.waitForFunction(() => window.__companionFloatingPanel.state.dockStatus === 'open');
      assert.equal(await page.locator('.csw-workbench').isVisible(), true);
      await entry.press('Enter');
      await page.waitForFunction(
        () => window.__companionFloatingPanel.state.dockStatus === 'closed',
      );
      await hostUnchanged(page, baseline);
    },
    { virtualClock: true },
  ],
  [
    'dock fits available chat width without counting the file panel or overwriting saved width',
    async (page) => {
      await mode(page, true);
      // The host resize notification can arrive after the dock reports open.
      const waitForDockWidth = (width) =>
        page.waitForFunction(
          ({ selector, width }) => {
            const slot = document.querySelector(selector);
            return slot && Math.abs(slot.getBoundingClientRect().width - width) <= 1;
          },
          { selector: slotSelector, width },
        );
      for (let i = 0; i < 8; i++)
        await page.getByRole('separator', { name: '调整工作台宽度' }).press('ArrowLeft');
      await settle(page);
      const savedWidth = await page.evaluate(
        () => window.__companionFloatingPanel.panelPreferences().dockWidth,
      );
      await page.evaluate(() => {
        const panel = document.createElement('section');
        panel.id = 'fixture-file-panel';
        panel.style.cssText = 'flex:0 0 550px;order:2;height:100%;background:#333';
        panel.textContent = '文件预览';
        document.querySelector('#fixture-dock-row').append(panel);
      });
      await waitForDockWidth(240);
      assert.equal(
        await page.evaluate(() => window.__companionFloatingPanel.state.dockStatus),
        'open',
      );
      near(
        (await box(page, slotSelector)).width,
        240,
        'narrow chat retains the sidebar instead of hiding it',
      );
      assert.equal(await page.locator('.csw-dock-menu,.csw-dock-warning').count(), 0);
      await page
        .locator('#fixture-file-panel')
        .evaluate((node) => (node.style.flexBasis = '325px'));
      await page.waitForFunction(() => window.__companionFloatingPanel.state.dockStatus === 'open');
      await waitForDockWidth(340);
      assert.equal(await page.locator('.csw-dock-menu,.csw-dock-warning').count(), 0);
      near(
        (await box(page, '#fixture-host-content')).width,
        560,
        'chat retains minimum readable width',
      );
      near((await box(page, slotSelector)).width, 340, 'dock uses actual remaining width');
      assert.equal(
        await page.evaluate(() => window.__companionFloatingPanel.panelPreferences().dockWidth),
        savedWidth,
      );
      assert.equal(await page.locator('.csw-workbench-source').isVisible(), false);
      await page.locator('#fixture-file-panel').evaluate((node) => node.remove());
      await waitForDockWidth(savedWidth);
      near(
        (await box(page, slotSelector)).width,
        savedWidth,
        'saved width returns when file panel closes',
      );
    },
    { virtualClock: true },
  ],
  [
    'unsupported host stays compact without prompts on click or keyboard activation',
    async (page, baseline) => {
      await page
        .locator('.workspace')
        .evaluate((node) => node.classList.remove('app-shell-main-content-frame'));
      await page.evaluate(() => window.__companionFloatingPanel.setWorkbench(true));
      await page.waitForFunction(
        () => window.__companionFloatingPanel.state.dockStatus === 'unsupported',
      );
      await settle(page);
      assert.equal(await page.locator(slotSelector).count(), 0);
      assert.equal(await page.locator('.csw-workbench').count(), 0);
      const launcher = page.getByRole('button', { name: 'Palboo', exact: true });
      for (const first of ['pointer', 'keyboard']) {
        for (const gesture of [first, first === 'pointer' ? 'keyboard' : 'pointer']) {
          if (gesture === 'pointer') await launcher.click();
          else await launcher.press('Enter');
          await page.clock.runFor(450);
          assert.equal(await launcher.isVisible(), true);
          assert.equal(
            await page.locator('.csw-dock-menu,.csw-dock-warning,.csw-workbench').count(),
            0,
          );
          assert.equal(await page.locator(slotSelector).count(), 0);
          assert.equal(
            await page.evaluate(
              () => window.__companionFloatingPanel.panelPreferences().layoutMode,
            ),
            'workbench',
          );
          await hostUnchanged(page, baseline);
        }
        await page.keyboard.press('Escape');
      }
    },
    { virtualClock: true },
  ],
  [
    'sidebar preference survives unsupported host recovery and runtime reload',
    async (page) => {
      await mode(page, true);
      await page
        .locator('.workspace')
        .evaluate((node) => node.classList.remove('app-shell-main-content-frame'));
      await page.waitForFunction(
        () => window.__companionFloatingPanel.state.dockStatus === 'unsupported',
      );
      for (let i = 0; i < 3; i++) {
        await page.getByRole('button', { name: 'Palboo', exact: true }).press('Enter');
        assert.equal(await page.locator('.csw-workbench').count(), 0);
        assert.equal(
          await page.evaluate(() => window.__companionFloatingPanel.state.layoutMode),
          'workbench',
        );
      }
      const saved = await page.evaluate(() => window.__companionFloatingPanel.panelPreferences());
      assert.equal(saved.dockOpen, true);
      await page.evaluate(() => window.__companionFloatingPanel.destroy());
      assert.equal(await page.locator('.csw-dock-menu').count(), 0);
      await page.evaluate(bundle);
      await page.waitForFunction(() => window.__companionFloatingPanel.state.runtimeActive);
      await page.evaluate(
        (ui) => window.__companionFloatingPanel.syncPanelPreferences(ui, 1, false),
        saved,
      );
      await page.waitForFunction(
        () => window.__companionFloatingPanel.state.dockStatus === 'unsupported',
      );
      assert.equal(await page.locator('.csw-workbench').count(), 0);
      await page
        .locator('.workspace')
        .evaluate((node) => node.classList.add('app-shell-main-content-frame'));
      await page.waitForFunction(() => window.__companionFloatingPanel.state.dockStatus === 'open');
      await layout(page);
      assert.equal(await page.locator('.csw-dock-menu').count(), 0);
      assert.equal(
        await page.evaluate(() => window.__companionFloatingPanel.panelPreferences().layoutMode),
        'workbench',
      );
    },
    { advanceInitialOutline: true },
  ],
  [
    'host that refuses to shrink releases the slot without repeated mounting',
    async (page) => {
      await page.evaluate(() => {
        const content = document.querySelector('#fixture-host-content');
        content.style.minWidth = `${content.getBoundingClientRect().width}px`;
        window.workbenchFixture.mounts = 0;
        new MutationObserver((records) => {
          for (const record of records)
            for (const node of record.addedNodes)
              if (node instanceof Element && node.hasAttribute('data-palboo-dock'))
                window.workbenchFixture.mounts += 1;
        }).observe(document.querySelector('#fixture-dock-row'), { childList: true });
        window.__companionFloatingPanel.setWorkbench(true);
      });
      await settle(page);
      assert.equal(
        await page.evaluate(() => window.__companionFloatingPanel.state.dockStatus),
        'unsupported',
      );
      assert.equal(await page.locator(slotSelector).count(), 0);
      await page.getByRole('button', { name: 'Palboo', exact: true }).boundingBox();
      const mounts = await page.evaluate(() => window.workbenchFixture.mounts);
      for (let i = 0; i < 10; i += 1) await settle(page);
      assert.equal(await page.evaluate(() => window.workbenchFixture.mounts), mounts);
    },
    { advanceInitialOutline: true },
  ],
  [
    'large popout dimensions survive embedded rendering and preference handoff',
    async (page) => {
      const saved = await page.evaluate(() => ({
        ...window.__companionFloatingPanel.panelPreferences(),
        width: 1200,
        height: 900,
        open: true,
        layoutMode: 'capsule',
        activeTab: 'outline',
      }));
      await page.evaluate(
        (ui) => window.__companionFloatingPanel.syncPanelPreferences(ui, 1, false),
        saved,
      );
      await settle(page);
      const embedded = await box(page, '[data-companion-stepwise-root] .csw-glass');
      assert.ok(embedded.width <= 640 && embedded.height <= 720, 'embedded stays bounded');
      const retained = await page.evaluate(() =>
        window.__companionFloatingPanel.panelPreferences(),
      );
      assert.equal(retained.width, 1200);
      assert.equal(retained.height, 900);
      const popout = await createPopout(page);
      await popout.page.setViewportSize({ width: 1224, height: 924 });
      await settle(popout.page);
      const enlarged = await box(popout.page, '[data-companion-stepwise-root] .csw-glass');
      near(enlarged.width, 1200, 'native content expands past old width cap');
      near(enlarged.height, 900, 'native content expands past old height cap');
      const updated = await popout.page.evaluate(() =>
        window.__companionFloatingPanel.panelPreferences(),
      );
      await page.evaluate(
        (ui) => window.__companionFloatingPanel.syncPanelPreferences(ui, 2, false),
        updated,
      );
      const returned = await page.evaluate(() =>
        window.__companionFloatingPanel.panelPreferences(),
      );
      assert.equal(returned.width, 1200);
      assert.equal(returned.height, 900);
      await popout.page.close();
    },
    { advanceInitialOutline: true },
  ],
  [
    'saved open overlay survives preferences arriving before runtime startup',
    async (page) => {
      for (const order of ['before', 'after']) {
        for (const open of [true, false]) {
          await page.evaluate(() => {
            window.__companionFloatingPanel.destroy();
            const fixture = window.workbenchFixture;
            const original = window.__companionHostRequest;
            fixture.heldStartupSettings = [];
            window.__companionHostRequest = (raw) => {
              if (JSON.parse(raw).path === '/stepwise/settings')
                fixture.heldStartupSettings.push(raw);
              else original(raw);
            };
            fixture.releaseStartupSettings = () => {
              window.__companionHostRequest = original;
              for (const raw of fixture.heldStartupSettings.splice(0)) original(raw);
            };
          });
          await page.evaluate(bundle);
          await page.waitForFunction(() => window.workbenchFixture.heldStartupSettings.length > 0);
          if (order === 'after') {
            await page.evaluate(() => window.workbenchFixture.releaseStartupSettings());
            await page.waitForFunction(() => window.__companionFloatingPanel?.state.runtimeActive);
          }
          const before = await page.evaluate(
            ({ open, order }) => {
              const panel = window.__companionFloatingPanel;
              panel.syncPanelPreferences(
                {
                  ...panel.panelPreferences(),
                  layoutMode: 'capsule',
                  open,
                  width: 620,
                  height: 520,
                },
                order === 'before' ? 0 : 1,
                false,
                { restoreSavedUi: true },
              );
              const restored = { active: panel.state.runtimeActive, open: panel.state.open };
              if (order === 'before') window.workbenchFixture.releaseStartupSettings();
              return restored;
            },
            { open, order },
          );
          assert.deepEqual(
            before,
            { active: order === 'after', open },
            JSON.stringify({ order, open }),
          );
          await page.waitForFunction(() => window.__companionFloatingPanel?.state.runtimeActive);
          const restored = await page.evaluate(() =>
            window.__companionFloatingPanel.panelPreferences(),
          );
          assert.equal(
            restored.open,
            open,
            'installing the shell must not discard the restored state',
          );
          assert.equal(await page.locator('.csw-workbench:visible').count(), Number(open));
          if (!open) continue;
          const panel = await box(page, panelSelector);
          near(panel.width, 620, 'saved overlay width');
          near(panel.height, 520, 'saved overlay height');
        }
      }
    },
  ],
  [
    'initial webRevision zero restores workbench layout and exported preferences',
    async (page) => {
      const saved = await page.evaluate(() => ({
        ...window.__companionFloatingPanel.panelPreferences(),
        layoutMode: 'workbench',
        dockWidth: 380,
        splitRatio: 0.6,
        dockLayout: null,
        popoutLayout: null,
        dockOpen: true,
      }));
      await page.evaluate(
        (ui) => window.__companionFloatingPanel.syncPanelPreferences(ui, 0, false),
        saved,
      );
      await page.waitForFunction(() => window.__companionFloatingPanel.state.dockStatus === 'open');
      await settle(page);
      near((await layout(page)).slot.width, 380, 'initial saved width applied');
      const restored = await page.evaluate(() =>
        window.__companionFloatingPanel.panelPreferences(),
      );
      for (const key of ['layoutMode', 'dockWidth', 'splitRatio', 'dockOpen'])
        assert.equal(restored[key], saved[key], key);
    },
    { advanceInitialOutline: true },
  ],
  [
    'real layout reserves host space and shows both panes',
    async (page) => {
      await mode(page, true);
      await layout(page);
      assert.match(await page.locator('[data-view-body="outline"]').innerText(), /架构与边界/);
      assert.ok(
        (await page.locator('[data-view-body="next"]').innerText()).trim(),
        'Stepwise has content',
      );
      await hostUnchanged(page);
    },
    { virtualClock: true },
  ],
  [
    'three close/open cycles restore host geometry without host style writes',
    async (page, baseline) => {
      await mode(page, true);
      for (let cycle = 0; cycle < 3; cycle += 1) {
        await mode(page, false);
        await hostUnchanged(page, baseline);
        await mode(page, true);
        await layout(page);
        await hostUnchanged(page);
      }
      await mode(page, false);
      await hostUnchanged(page, baseline);
    },
    { virtualClock: true },
  ],
  [
    'width keyboard resizing exports bounded preferences independently of capsule size',
    async (page) => {
      const capsule = await page.evaluate(() => window.__companionFloatingPanel.panelPreferences());
      await mode(page, true);
      const handle = page.getByRole('separator', { name: '调整工作台宽度' });
      const before = await layout(page);
      await handle.press('ArrowLeft');
      await settle(page);
      const larger = await layout(page);
      near(larger.slot.width, before.slot.width + 16, 'ArrowLeft widens dock');
      near(larger.content.width, before.content.width - 16, 'host yields matching space');
      await handle.press('ArrowRight');
      await settle(page);
      near((await layout(page)).slot.width, before.slot.width, 'ArrowRight restores width');
      const maximum = Number(await handle.getAttribute('aria-valuemax'));
      assert.ok(maximum > 460, 'wide chat permits a wider sidebar');
      for (let i = 0; i < 50; i += 1) await handle.press('ArrowLeft');
      await settle(page);
      near((await layout(page)).slot.width, maximum, 'maximum follows available chat space');
      for (let i = 0; i < 50; i += 1) await handle.press('ArrowRight');
      await settle(page);
      near((await layout(page)).slot.width, 240, 'minimum width');
      if (process.env.PALBOO_TEST_SCREENSHOTS === '1')
        await page.screenshot({ path: resolve(output, 'sidebar-240.png') });
      const saved = await page.evaluate(() => window.__companionFloatingPanel.panelPreferences());
      assert.equal(saved.dockWidth, 240);
      assert.equal(saved.layoutMode, 'workbench');
      assert.equal(saved.width, capsule.width, 'capsule width stays independent');
      assert.equal(saved.height, capsule.height, 'capsule height stays independent');
      await mode(page, false);
      await mode(page, true);
      near((await layout(page)).slot.width, 240, 'width survives mode switch');
      const box = await handle.boundingBox();
      await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
      await page.mouse.down();
      await page.mouse.move(box.x + box.width / 2 + 65, box.y + box.height / 2, { steps: 10 });
      await page.mouse.up();
      await settle(page);
      assert.equal(await page.evaluate(() => window.__companionFloatingPanel.state.dockOpen), true);
      near((await layout(page)).slot.width, 240, 'drag stops at the minimum without hiding');
      await hostUnchanged(page);
    },
    { virtualClock: true },
  ],
  [
    'host and dock dividers stay independent across page zoom and narrow chat widths',
    async (page) => {
      await page.setViewportSize({ width: 2000, height: 1100 });
      await page.evaluate(() => {
        const workspace = document.querySelector('.workspace');
        workspace.style.cssText = 'flex:0 0 1100px;min-width:0;position:relative';
        const splitter = document.createElement('div');
        splitter.id = 'fixture-chat-split';
        splitter.setAttribute('role', 'separator');
        splitter.setAttribute('aria-label', '调整左右聊天');
        splitter.style.cssText =
          'position:absolute;right:-4px;top:0;height:100%;width:8px;z-index:999999;cursor:col-resize';
        workspace.append(splitter);
        splitter.onpointerdown = (event) => {
          splitter.setPointerCapture(event.pointerId);
          const origin = event.clientX;
          const width = parseFloat(workspace.style.flexBasis);
          const zoom = Number(document.documentElement.style.zoom) || 1;
          splitter.onpointermove = (move) => {
            workspace.style.flexBasis = `${Math.max(480, width + (move.clientX - origin) / zoom)}px`;
          };
          splitter.onpointerup = splitter.onpointercancel = () => {
            splitter.onpointermove = null;
          };
        };
      });
      await mode(page, true);
      for (const [index, zoom] of [0.8, 1, 1.2].entries()) {
        await page.evaluate(
          ({ zoom, revision }) => {
            document.documentElement.style.zoom = String(zoom);
            document.documentElement.classList.toggle('dark', zoom === 1.2);
            document.querySelector('.workspace').style.flexBasis = '1100px';
            window.__companionFloatingPanel.syncPanelPreferences(
              {
                ...window.__companionFloatingPanel.panelPreferences(),
                dockWidth: 440,
                dockOpen: true,
              },
              revision,
              false,
            );
          },
          { zoom, revision: index + 100 },
        );
        await settle(page);
        const initial = await box(page, slotSelector);
        const hostDivider = page.locator('#fixture-chat-split');
        const split = await hostDivider.boundingBox();
        const x = split.x + split.width / 2,
          y = split.y + 120;
        await page.mouse.move(x, y);
        await page.mouse.down();
        await page.mouse.move(x - 100 * zoom, y, { steps: 8 });
        await settle(page);
        near((await box(page, slotSelector)).x, initial.x, 'host drag keeps Palboo boundary fixed');
        await page.evaluate(() => window.dispatchEvent(new Event('blur')));
        await page.mouse.move(x + 80 * zoom, y, { steps: 8 });
        await settle(page);
        near(
          (await box(page, slotSelector)).x,
          initial.x,
          'reversing host drag keeps the same boundary',
        );
        await page.mouse.up();
        await settle(page);
        near((await box(page, slotSelector)).x, initial.x, 'host release does not snap back');
        const hostX = (await hostDivider.boundingBox()).x;
        const handle = page.getByRole('separator', { name: '调整工作台宽度' });
        const before = await box(page, slotSelector);
        const grip = await handle.boundingBox();
        const gx = grip.x + grip.width / 2,
          gy = grip.y + grip.height / 2;
        await page.mouse.move(gx, gy);
        await page.mouse.down();
        await page.mouse.move(gx + 80 * zoom, gy, { steps: 8 });
        await page.mouse.up();
        await settle(page);
        near(
          (await box(page, slotSelector)).x - before.x,
          80 * zoom,
          'dock pointer follows screen position at zoom',
        );
        near(
          (await hostDivider.boundingBox()).x,
          hostX,
          'dock drag never moves the official divider',
        );
        const keyBefore = await box(page, slotSelector);
        await handle.press('ArrowRight');
        await settle(page);
        near(
          keyBefore.width - (await box(page, slotSelector)).width,
          16 * zoom,
          'keyboard stays in CSS pixels',
        );
        const narrow = await hostDivider.boundingBox();
        await page.mouse.move(narrow.x + narrow.width / 2, y);
        await page.mouse.down();
        await page.mouse.move(narrow.x + narrow.width / 2 - 500 * zoom, y, { steps: 16 });
        await page.mouse.up();
        await settle(page);
        assert.equal(
          await page.evaluate(() => window.__companionFloatingPanel.state.dockStatus),
          'open',
        );
        near(
          (await box(page, slotSelector)).width / zoom,
          240,
          'minimum sidebar stays available in a narrow chat',
        );
        const minimumGrip = await handle.boundingBox();
        await page.mouse.move(minimumGrip.x + minimumGrip.width / 2, gy);
        await page.mouse.down();
        await page.mouse.move(minimumGrip.x + 160 * zoom, gy, { steps: 8 });
        await page.mouse.up();
        await settle(page);
        assert.equal(
          await page.evaluate(() => window.__companionFloatingPanel.state.dockOpen),
          true,
        );
        near(
          (await box(page, slotSelector)).width / zoom,
          240,
          'dragging past the minimum never closes the sidebar',
        );
      }
    },
    { virtualClock: true },
  ],
  [
    'ratio keyboard resizing adjusts both panes and exports bounded ratio',
    async (page) => {
      await mode(page, true);
      const handle = page.getByRole('separator', { name: '调整大纲与下一步比例' });
      const before = await layout(page);
      const geometryBefore = await splitGeometry(page);
      await handle.press('ArrowDown');
      await settle(page);
      const changed = await layout(page);
      near(
        changed.outline.height,
        before.outline.height + 16,
        `outline grows ${JSON.stringify({ before: geometryBefore, after: await splitGeometry(page) })}`,
      );
      near(changed.next.height, before.next.height - 16, 'Stepwise shrinks');
      const ratio = await page.evaluate(
        () => window.__companionFloatingPanel.panelPreferences().splitRatio,
      );
      assert.ok(ratio > 0.45 && ratio <= 0.8, 'changed ratio saved');
      await handle.press('ArrowUp');
      await settle(page);
      near(
        (await layout(page)).outline.height,
        before.outline.height,
        'opposite key restores ratio',
      );
      for (const key of ['ArrowDown', 'ArrowUp']) {
        for (let i = 0; i < 40; i += 1) await handle.press(key);
        await settle(page);
        await layout(page);
        const value = await page.evaluate(
          () => window.__companionFloatingPanel.panelPreferences().splitRatio,
        );
        assert.ok(value >= 0.2 && value <= 0.8, 'saved ratio remains bounded');
        near(
          Number(await handle.getAttribute('aria-valuenow')),
          Math.round(value * 100),
          'accessible ratio reflects layout',
        );
      }
    },
    { virtualClock: true },
  ],
  [
    'insufficient width/height temporarily hides the sidebar without changing open intent',
    async (page) => {
      await mode(page, true);
      const preferences = await page.evaluate(() =>
        window.__companionFloatingPanel.panelPreferences(),
      );
      for (const viewport of [
        { width: 440, height: 960 },
        { width: 1440, height: 420 },
      ]) {
        await page.setViewportSize(viewport);
        await page.waitForFunction(
          () => window.__companionFloatingPanel.state.dockStatus === 'space',
        );
        await settle(page);
        assert.equal(await page.locator('.csw-workbench').isVisible(), false);
        near(
          (await page.locator(slotSelector).boundingBox()).width,
          0,
          'collapsed slot has zero width',
        );
        const entry = page.getByRole('button', { name: 'Palboo', exact: true });
        assert.equal(await entry.getAttribute('title'), null);
        const anchor = await page.evaluate(() =>
          window.__companionFloatingPanel.panelWindowAnchor(),
        );
        assert.ok(anchor, 'collapsed rail has a window anchor');
        near(anchor.width, 36, 'space collapse returns to the rail');
        near(anchor.height, 28, 'rail button height');
        await page.evaluate(() => window.__companionFloatingPanel.setDetached(true));
        const detachedAnchor = await page.evaluate(() =>
          window.__companionFloatingPanel.panelWindowAnchor(),
        );
        assert.deepEqual(
          detachedAnchor,
          anchor,
          'detached return still targets the collapsed entry',
        );
        await page.evaluate(() => window.__companionFloatingPanel.setDetached(false));
        await page.setViewportSize(wide);
        await page.waitForFunction(
          () => window.__companionFloatingPanel.state.dockStatus === 'open',
        );
        await settle(page);
        assert.equal(
          await page.locator('.csw-workbench').isVisible(),
          true,
          'restored space honors the existing open intent',
        );
        assert.equal(await entry.isVisible(), true);
        const after = await page.evaluate(() => window.__companionFloatingPanel.panelPreferences());
        for (const key of ['dockOpen', 'dockWidth', 'splitRatio'])
          assert.equal(after[key], preferences[key], `${key} survives space collapse`);
        await settle(page);
        await layout(page);
      }
      await hostUnchanged(page);
    },
    { virtualClock: true },
  ],
  [
    'disabled features stay disabled through workbench toggles',
    async (page, baseline) => {
      await mode(page, true);
      for (const disabled of ['next', 'outline']) {
        await syncSettings(page, {
          enabled: disabled !== 'next',
          answerOutlineEnabled: disabled !== 'outline',
        });
        await mode(page, false);
        await mode(page, true);
        await layout(page);
        const pane = page.locator(`[data-pane="${disabled}"]`);
        assert.equal(await pane.locator('[data-refresh]').isDisabled(), true);
        assert.match(await pane.locator('.csw-body').innerText(), /功能已关闭/);
        const other = disabled === 'next' ? 'outline' : 'next';
        assert.equal(await page.locator(`[data-refresh="${other}"]`).isDisabled(), false);
      }
      // Quick phrases now keep the runtime alive independently of Stepwise.
      await syncSettings(page, {
        enabled: false,
        quickPromptsEnabled: false,
        answerOutlineEnabled: false,
      });
      assert.equal(await page.locator(slotSelector).count(), 0, 'disabled runtime releases slot');
      await page.evaluate(() => window.__companionFloatingPanel.setWorkbench(true));
      await settle(page);
      assert.equal(
        await page.locator(slotSelector).count(),
        0,
        'mode change cannot reenable features',
      );
      await hostUnchanged(page, baseline);
      await syncSettings(page, {
        enabled: true,
        quickPromptsEnabled: true,
        answerOutlineEnabled: true,
      });
      await mode(page, true);
      await layout(page);
    },
    { virtualClock: true },
  ],
  [
    'new and remounted chats preserve open closed and detached sidebar state',
    async (page) => {
      await mode(page, true);
      await page.evaluate(() => {
        const api = window.__companionFloatingPanel;
        api.syncPanelPreferences({ ...api.panelPreferences(), sidebarNewChat: true }, 1, false);
      });
      for (const desired of ['open', 'closed', 'detached']) {
        if (desired === 'closed') {
          await page.getByRole('button', { name: 'Palboo', exact: true }).press('Enter');
          await page.waitForFunction(
            () => window.__companionFloatingPanel.state.dockOpen === false,
          );
        }
        if (desired === 'detached') {
          await page.getByRole('button', { name: 'Palboo', exact: true }).press('Enter');
          await page.evaluate(() => window.__companionFloatingPanel.setDetached(true));
        }
        const before = await page.evaluate(() => ({
          open: window.__companionFloatingPanel.state.dockOpen,
          detached: window.__companionFloatingPanel.state.detached,
        }));
        await page.evaluate(() => {
          const content = document.querySelector('#fixture-host-content');
          const thread = content.querySelector('.thread-scroll-container');
          if (thread) thread.remove();
          content.querySelector('.composer').setAttribute('data-codex-composer-root', '');
          content.querySelector('.ProseMirror').setAttribute('data-codex-composer', '');
        });
        await page.waitForFunction(
          (desired) => window.__companionFloatingPanel.state.dockStatus === desired,
          desired,
        );
        await page.evaluate(() => {
          const row = document.querySelector('#fixture-dock-row');
          const replacement = row.cloneNode(true);
          replacement.querySelector('[data-palboo-dock]')?.remove();
          row.replaceWith(replacement);
        });
        await page.waitForFunction(() =>
          document.querySelector('#fixture-dock-row > [data-palboo-dock]'),
        );
        await page.waitForFunction(
          (desired) => window.__companionFloatingPanel.state.dockStatus === desired,
          desired,
        );
        assert.deepEqual(
          await page.evaluate(() => ({
            open: window.__companionFloatingPanel.state.dockOpen,
            detached: window.__companionFloatingPanel.state.detached,
          })),
          before,
        );
        assert.equal(await page.locator('[data-palboo-dock]').count(), 1);
        assert.equal(await page.locator('[data-palboo-launcher]').count(), 1);
      }
    },
    { advanceInitialOutline: true },
  ],
  [
    'host remount reattaches exactly one slot without moving chat nodes',
    async (page) => {
      await mode(page, true);
      await page.evaluate(() => {
        const oldRow = document.querySelector('#fixture-dock-row');
        const replacement = oldRow.cloneNode(true);
        replacement.querySelector('[data-palboo-dock]').remove();
        window.workbenchFixture.oldSlot = oldRow.querySelector('[data-palboo-dock]');
        window.workbenchFixture.remountedContent =
          replacement.querySelector('#fixture-host-content');
        oldRow.replaceWith(replacement);
      });
      await page.waitForFunction(() =>
        document.querySelector('#fixture-dock-row > [data-palboo-dock]'),
      );
      await settle(page);
      await layout(page);
      assert.equal(
        await page.evaluate(() => window.workbenchFixture.oldSlot.parentNode === null),
        true,
        'detached old slot removed',
      );
      assert.equal(
        await page.evaluate(
          () =>
            document.querySelector('#fixture-host-content') ===
            window.workbenchFixture.remountedContent,
        ),
        true,
      );
      await mode(page, false);
      assert.equal(await page.locator(slotSelector).count(), 0);
      await mode(page, true);
      await layout(page);
    },
    { virtualClock: true },
  ],
  [
    'sidebar reload removes orphan slots and restores the full chat width',
    async (page, baseline) => {
      await mode(page, true);
      const fixtures = [];
      for (let total = 0; total <= 3; total++)
        for (let legacy = 0; legacy <= total; legacy++)
          fixtures.push({ current: total - legacy, legacy });
      fixtures.push(...Array.from({ length: 3 }, () => ({ current: 3, legacy: 0 })));
      for (const counts of fixtures) {
        await page.waitForFunction(() => window.__companionFloatingPanel.state.settingsLoaded);
        await page.evaluate(({ current, legacy }) => {
          const row = document.querySelector('#fixture-dock-row');
          for (const [marker, count] of [
            ['palbooDock', current],
            ['codexBuddyDock', legacy],
          ]) {
            for (let i = 0; i < count; i++) {
              const stale = document.createElement('aside');
              stale.dataset[marker] = 'true';
              stale.style.cssText = 'width:100px;flex:none;padding:0;border:0';
              row.append(stale);
            }
          }
        }, counts);
        await page.evaluate(bundle);
        await page.waitForFunction(() => window.__companionFloatingPanel?.state.runtimeActive);
        await mode(page, true);
        await settle(page);
        assert.equal(await page.locator(slotSelector).count(), 1);
        assert.equal(await page.locator('[data-companion-stepwise-root]').count(), 1);
        assert.equal(
          await page.locator('[data-codex-buddy-dock]').count(),
          0,
          JSON.stringify(counts),
        );
        const slot = await page.locator(slotSelector).boundingBox();
        const chat = await page.locator('#fixture-host-content').boundingBox();
        near(chat.width + slot.width, baseline.width, 'no empty slot consumes chat width');
        assert.equal(await page.locator('.csw-fab:not(.csw-launcher-face)').isVisible(), false);
      }
    },
    { advanceInitialOutline: true },
  ],
  [
    'destroy removes slot and resize/mutations cannot resurrect it',
    async (page, baseline) => {
      await mode(page, true);
      await page.evaluate(() => window.__companionFloatingPanel.destroy());
      await settle(page);
      assert.equal(await page.locator(slotSelector).count(), 0);
      assert.equal(await page.locator('[data-companion-stepwise-root]').count(), 0);
      await hostUnchanged(page, baseline);
      const { build } = await import('esbuild');
      const result = await build({
        stdin: {
          contents: "export { createDock } from './ui/surfaces/embedded/dock.js';",
          resolveDir: root,
        },
        bundle: true,
        write: false,
        format: 'iife',
        globalName: 'dockFixture',
      });
      await page.addScriptTag({ content: result.outputFiles[0].text });
      const traces = await page.evaluate(async () => {
        const options = { width: 340, open: true, detached: false };
        const actions = ['update', 'attachRoot', 'reopen', 'destroy'];
        const words = actions.flatMap((a) => actions.map((b) => [a, b]));
        words.push(actions); // Preserve the full late-callback order seen on reload.
        for (const replace of [false, true]) {
          for (const word of words) {
            const dock = window.dockFixture.createDock(() => {});
            const root = document.createElement('div');
            dock.attachRoot(root);
            dock.update(options);
            const slots = () => [...document.querySelectorAll('[data-palboo-dock]')];
            if (slots().length !== 1) throw Error('missing initial slot: ' + word.join(','));
            window.dispatchEvent(new Event('resize'));
            dock.destroy();
            root.remove();
            const successor = replace ? window.dockFixture.createDock(() => {}) : null;
            successor?.update(options);
            const slot = slots()[0];
            const check = (step) => {
              const current = slots();
              if (root.isConnected || current.length !== Number(replace) || current[0] !== slot)
                throw Error(
                  JSON.stringify({
                    replace,
                    word,
                    step,
                    slots: current.length,
                    revived: root.isConnected,
                  }),
                );
            };
            check('before callbacks');
            for (const action of word) {
              if (action === 'update') dock.update(options);
              else if (action === 'attachRoot') dock.attachRoot(root);
              else dock[action]();
              check(action);
            }
            await new Promise(requestAnimationFrame);
            check('next frame');
            successor?.destroy();
          }
        }
        return 2 * words.length;
      });
      assert.equal(traces, 34);
      await settle(page);
      assert.equal(
        await page.locator(slotSelector).count(),
        0,
        'late calls cannot revive destroyed dock',
      );
      const requests = await page.evaluate(() => window.workbenchFixture.requests.length);
      await page.setViewportSize({ width: 1500, height: 1000 });
      await page.evaluate(() => {
        const frame = document.querySelector('.app-shell-main-content-frame');
        const marker = document.createElement('span');
        frame.append(marker);
        marker.remove();
      });
      await settle(page);
      assert.equal(await page.locator(slotSelector).count(), 0, 'no slot after observer triggers');
      assert.equal(await page.evaluate(() => window.workbenchFixture.requests.length), requests);
      await page.evaluate(bundle);
      await page.waitForFunction(() => window.__companionFloatingPanel?.state.runtimeActive);
      await mode(page, true);
      await layout(page);
    },
    { advanceInitialOutline: true },
  ],
];

// A connected Playwright client owns only its case's contexts, including popouts.
// Disconnecting it also cancels pending protocol work if individual cleanup times out.
const selected = [...cases.entries()].filter(
  ([, [name]]) => !process.env.WORKBENCH_CASE || name.includes(process.env.WORKBENCH_CASE),
);
const remaining = selected.values();
async function worker() {
  for (const [index, [name, run, options]] of remaining) {
    let browser, context, result;
    const errors = [],
      network = [];
    const began = Date.now();
    let stage = 'browser connection';
    console.log(`RUN ${name}`);
    try {
      browser = await chromium.connect(browserServer.wsEndpoint(), { timeout: 6000 });
      stage = 'context creation';
      await deadline(
        (async () => {
          context = await browser.newContext({
            locale: 'zh-CN',
            viewport: wide,
            reducedMotion: 'reduce',
          });
          stage = 'host: newPage';
          const page = await context.newPage();
          page.setDefaultTimeout(6000);
          page.on('pageerror', (error) => errors.push(error.stack || error.message));
          await context.route('**/*', (route) => {
            if (route.request().url() === `${hostUrl}/popout`)
              return route.fulfill({
                contentType: 'text/html',
                body: '<!doctype html><html><head><title>Synthetic popout</title></head><body></body></html>',
              });
            if (route.request().url() === hostUrl)
              return route.fulfill({ contentType: 'text/html', body: fixture });
            network.push(route.request().url());
            return route.abort();
          });
          stage = 'host: setup';
          const baseline = await setup(page, options);
          stage = 'case assertions';
          await run(page, baseline);
          assert.deepEqual(errors, [], 'no uncaught browser errors');
          assert.deepEqual(network, [], 'no external network requests');
          assert.deepEqual(
            await page.evaluate(() => window.workbenchFixture.unexpected),
            [],
            'no model or unsupported bridge calls',
          );
          assert.equal(
            await page.evaluate(() => window.__companionDesktop.pending()),
            0,
            'bridge requests completed',
          );
        })(),
        Math.max(1, 60000 - (Date.now() - began)),
        name,
        () => stage,
      );
      result = { name, status: 'passed', elapsedMs: Date.now() - began };
    } catch (error) {
      result = {
        name,
        status: 'failed',
        error: error.message,
        stage,
        errors,
        network,
        screenshots: [],
        elapsedMs: Date.now() - began,
      };
      console.error(`FAIL ${name}: ${error.stack}`);
      if (
        process.env.PALBOO_TEST_SCREENSHOTS === '1' &&
        !error.message.includes('timed out during')
      ) {
        for (const [pageIndex, target] of (context?.pages() ?? []).entries()) {
          const file = `failure-${index + 1}-${pageIndex === 0 ? 'host' : 'popout'}.png`;
          await target
            .screenshot({ path: resolve(output, file), timeout: 2000 })
            .then(() => result.screenshots.push(file))
            .catch((e) => {
              result.diagnosticError = e.message;
            });
        }
      }
    } finally {
      for (const [resource, label] of [
        [context, 'context'],
        [browser, 'client'],
      ]) {
        if (!resource) continue;
        try {
          await deadline(resource.close(), 5000, label);
        } catch (error) {
          result.status = 'failed';
          (result.cleanupErrors ??= []).push(`${label}: ${error.message}`);
          console.error(`FAIL ${name} ${label} cleanup: ${error.message}`);
        }
      }
      results.push(result);
      saveResults();
      if (result.status === 'passed') console.log(`PASS ${name}`);
    }
  }
}
try {
  console.log(`Workbench workers: ${Math.min(workers, selected.length)} (budget ${workers})`);
  await Promise.all(Array.from({ length: Math.min(workers, selected.length) }, worker));
} finally {
  saveResults();
  // This server owns only the isolated fixture browser, never a user application.
  await browserServer.kill();
}
assert.ok(selected.length, 'at least one case matched');
assert.equal(results.length, selected.length, 'every selected case reported a result');
const failed = results.filter((result) => result.status === 'failed').length;
console.log(`Workbench: ${results.length - failed}/${results.length} passed`);
if (failed) process.exitCode = 1;
