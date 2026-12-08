/* [INPUT]: Real settings coordinator, request wrapper and launcher on a synthetic host.
 * [OUTPUT]: Shared requests, bounded waits, cancellation and visible failure feedback.
 * [POS]: No real host, credentials, models or screenshots.
 * [PROTOCOL]: Keep tests/AGENTS.md in sync. */
import test, { before, after } from 'node:test';
import assert from 'node:assert/strict';
import { build } from 'esbuild';
import { chromium } from 'playwright';
const compiled = await build({
  stdin: {
    resolveDir: process.cwd(),
    contents: `
import {openSettings,cancelSettingsOpening} from './ui/codex/runtime/settings-sync.js';
import {runtimeState,bridgeCall} from './ui/codex/runtime/state.js';
import {INSTANCE_ID} from './ui/shared/constants.js';
import {syncLauncher,stopLauncher} from './ui/surfaces/embedded/launcher.js';
import {onSignal} from './ui/codex/runtime/signals.js';
window.__companionFloatingPanel={instanceId:INSTANCE_ID};
Object.assign(runtimeState,{runtimeActive:true,runtimeGeneration:1,destroyed:false});
Object.assign(window,{openSettings,cancelSettingsOpening,runtimeState,bridgeCall,stopLauncher});
window.requests=[];
window.__companionDesktopRequest=(path,payload,options)=>{window.requests.push({path,payload});return window.reply(options);};
window.reply=async()=>({error:'fixture backend unavailable'});
window.renderLauncher=()=>syncLauncher({open:false,root:null,click:()=>void openSettings(),pointerDown:()=>{},keyDown:()=>{},settings:()=>void openSettings(),settingsBrowser:()=>void openSettings(),settingsStatus:runtimeState.settingsOpenStatus,settingsBusy:runtimeState.settingsOpening,dismissSettingsStatus:()=>{runtimeState.settingsOpenStatus='';window.renderLauncher();},action:async()=>{const r=await openSettings();if(!r.ok&&!r.cancelled)throw Error(r.message);}});
onSignal('render',window.renderLauncher);window.renderLauncher();
`,
  },
  bundle: true,
  write: false,
  define: { PALBOO_DEVELOPMENT: 'true' },
});
let browser;
before(async () => {
  browser = await chromium.launch({ headless: true });
});
after(async () => {
  await browser?.close();
});
async function fixture(t) {
  const page = await browser.newPage({
    viewport: { width: 900, height: 650 },
    reducedMotion: 'reduce',
  });
  t.after(() => page.close());
  await page.setContent(
    '<style>nav{display:flex;flex-direction:column;align-items:center;width:64px;height:500px;overflow:hidden}.thread-scroll-container{position:absolute;left:200px;top:20px;width:300px;height:300px}</style><nav class="group/sidebar-rail"><div style="flex:1"></div><button>Profile</button></nav><div data-conversation-id="fixture-A"><div class="thread-scroll-container">Synthetic chat</div></div>',
  );
  await page.addScriptTag({ content: compiled.outputFiles[0].text });
  return page;
}
test('backend failure is returned and visible for right-click, default click and menu; retry succeeds as a new request', async (t) => {
  const page = await fixture(t);
  const eye = page.getByRole('button', { name: 'Palboo', exact: true });
  await eye.click({ button: 'right' });
  const feedback = page.locator('.settings-feedback');
  await feedback.waitFor({ state: 'visible' });
  assert.match(await feedback.textContent(), /fixture backend unavailable/);
  const box = await feedback.boundingBox();
  assert.ok(box.width > 100 && box.x >= 0 && box.x + box.width <= 900);
  assert.equal(await eye.getAttribute('aria-busy'), 'false');
  await page.getByRole('button', { name: '关闭设置提示' }).click();
  assert.equal(await feedback.isVisible(), false);
  await eye.click();
  await feedback.waitFor({ state: 'visible' });
  await page.getByRole('button', { name: '关闭设置提示' }).click();
  await eye.focus();
  await eye.press('ArrowRight');
  await page.getByRole('menuitem', { name: '打开设置' }).click();
  await feedback.waitFor({ state: 'visible' });
  assert.match(await feedback.textContent(), /fixture backend unavailable/);
  assert.equal(await page.evaluate(() => window.requests.length), 3);
  assert.equal(await page.locator('[data-palboo-launcher-menu] [role="status"]').count(), 0);
  assert.equal(await page.locator('[data-palboo-launcher-menu]').getAttribute('data-open'), '');
  await page.getByRole('button', { name: '关闭设置提示' }).click();
  assert.equal(await feedback.isVisible(), false);
  assert.equal(await page.locator('[data-palboo-launcher] [title]').count(), 0);
});
test('concurrent callers share the same pending promise and receive the same failure', async (t) => {
  const page = await fixture(t);
  const result = await page.evaluate(async () => {
    window.reply = () => new Promise((resolve) => (window.complete = resolve));
    const a = window.openSettings(),
      b = window.openSettings();
    const shared = a === b;
    await Promise.resolve();
    await Promise.resolve();
    window.complete({ error: 'fixture shared failure' });
    return { shared, results: await Promise.all([a, b]), count: window.requests.length };
  });
  assert.equal(result.shared, true);
  assert.equal(result.count, 1);
  assert.deepEqual(result.results, [
    { ok: false, message: 'fixture shared failure' },
    { ok: false, message: 'fixture shared failure' },
  ]);
});
test('outer wrapper expires a legacy nonresponsive bridge and allows retry without waiting for generation timeout', async (t) => {
  const page = await fixture(t);
  await page.clock.install();
  await page.evaluate(() => {
    window.reply = () => new Promise((resolve) => (window.late = resolve));
    window.pending = window.openSettings();
  });
  await page.clock.runFor(10001);
  const result = await page.evaluate(() => window.pending);
  assert.match(result.message, /未收到响应/);
  assert.equal(await page.evaluate(() => window.runtimeState.settingsOpening), false);
  assert.deepEqual(
    await page.evaluate(async () => {
      window.reply = async () => ({ error: 'fixture retry' });
      const r = await window.openSettings();
      window.late({ status: 'ok', target: 'web', url: 'http://127.0.0.1:12345/' });
      return r;
    }),
    { ok: false, message: 'fixture retry' },
  );
  assert.equal(await page.evaluate(() => window.requests.length), 2);
});
test('cancel aborts the underlying bridge, releases shared state and prevents late success', async (t) => {
  const page = await fixture(t);
  const result = await page.evaluate(async () => {
    window.reply = ({ signal }) =>
      new Promise((resolve) => {
        window.complete = resolve;
        signal.addEventListener('abort', () => (window.aborted = true));
      });
    const pending = window.openSettings();
    await Promise.resolve();
    await Promise.resolve();
    window.cancelSettingsOpening();
    window.runtimeState.runtimeGeneration++;
    const cancelled = await pending;
    window.complete({ status: 'ok', target: 'web', url: 'http://127.0.0.1:12345/' });
    await Promise.resolve();
    return { cancelled, aborted: window.aborted, status: window.runtimeState.settingsOpenStatus };
  });
  assert.deepEqual(result, {
    cancelled: { ok: false, cancelled: true },
    aborted: true,
    status: '',
  });
});
test('chat switch while backend responds cannot open browser on the new chat', async (t) => {
  const page = await fixture(t);
  const result = await page.evaluate(async () => {
    window.reply = () => new Promise((resolve) => (window.complete = resolve));
    const pending = window.openSettings();
    await Promise.resolve();
    await Promise.resolve();
    document
      .querySelector('[data-conversation-id]')
      .setAttribute('data-conversation-id', 'fixture-B');
    window.complete({ status: 'ok', target: 'web', url: 'http://127.0.0.1:12345/' });
    return pending;
  });
  assert.equal(result.ok, false);
  assert.match(result.message, /聊天正在切换/);
});

for (const kind of ['new chat', 'Dots']) {
  test(`launcher right-click opens settings from ${kind} before the first message`, async (t) => {
    const page = await fixture(t);
    await page.evaluate((kind) => {
      const source = document.querySelector('[data-conversation-id]');
      source.removeAttribute('data-conversation-id');
      source.innerHTML =
        kind === 'Dots'
          ? '<div class="messaging-root messaging-embedded"><form data-codex-composer-root><div class="ProseMirror" contenteditable="true">Draft</div></form></div>'
          : '<div data-codex-composer contenteditable="true">Draft</div>';
      const editor = source.querySelector('[contenteditable]');
      window.reply = async () => ({
        status: 'ok',
        target: 'web',
        url: 'http://127.0.0.1:12345/',
        opening: 'test-settings',
      });
      const controls = document.createElement('div');
      controls.innerHTML =
        kind === 'Dots'
          ? '<button role="tab" aria-selected="true" aria-controls="panel" data-tab-id="blank">New tab</button><div role="tabpanel" id="panel" aria-label="New tab" data-tab-id="blank"><input role="combobox" data-browser-sidebar-address-input></div>'
          : '<button>New tab</button><div id="panel"></div>';
      document.body.append(controls);
      const mountAddress = () => {
        const input = controls.querySelector('input');
        input.onkeydown = (event) => {
          if (event.key !== 'Enter') return;
          event.preventDefault();
          window.submitted = input.value;
          input.blur();
        };
      };
      if (kind === 'Dots') {
        const search = controls.querySelector('input');
        search.onkeydown = (event) => {
          if (event.key !== 'Enter') return;
          event.preventDefault();
          window.sourceEditor = editor.cloneNode(true);
          editor.replaceWith(window.sourceEditor);
          controls.innerHTML =
            '<button role="tab" aria-selected="true" aria-controls="browser" data-tab-id="browser-tab">Browser</button><div role="tabpanel" id="browser" data-tab-id="browser-tab"><input data-browser-sidebar-address-input></div>';
          controls.querySelector('input').value = search.value;
          mountAddress();
        };
      } else
        controls.querySelector('button').onclick = () => {
          controls.querySelector('#panel').innerHTML = '<input data-browser-sidebar-address-input>';
          mountAddress();
        };
      window.sourceEditor = editor;
    }, kind);
    const eye = page.getByRole('button', { name: 'Palboo', exact: true });
    await eye.click({ button: 'right' });
    await page.waitForFunction(() => window.requests.length === 2);
    await page.waitForFunction(() => !runtimeState.settingsOpening);
    assert.equal(
      await page.evaluate(() => submitted),
      'http://127.0.0.1:12345/?settings-tab=test-settings',
    );
    assert.deepEqual(await page.evaluate(() => requests[1].payload), {
      completed: 'test-settings',
      tabKey: 'test-settings',
    });
    assert.equal(
      await page.evaluate(() => sourceEditor.isConnected && sourceEditor.textContent),
      'Draft',
    );
    assert.equal(await page.locator('.settings-feedback').isVisible(), false);

    await page.evaluate(() => {
      window.reply = () => new Promise((resolve) => (window.complete = resolve));
      window.submitted = '';
      window.pending = openSettings();
    });
    await page.waitForFunction(() => window.requests.length === 3);
    const switched = await page.evaluate((kind) => {
      const source = kind === 'Dots' ? sourceEditor.closest('.messaging-embedded') : sourceEditor;
      source.replaceWith(source.cloneNode(true));
      window.complete({ status: 'ok', target: 'web', url: 'http://127.0.0.1:12345/' });
      return window.pending;
    }, kind);
    assert.equal(switched.ok, false);
    assert.match(switched.message, /聊天正在切换/);
    assert.equal(await page.evaluate(() => submitted), '');
  });
}

test('preset management carries the deep link through the host browser without an external window', async (t) => {
  const page = await fixture(t);
  await page.evaluate(() => {
    window.externalCalls = 0;
    window.open = () => {
      externalCalls++;
    };
    window.reply = async () => ({
      status: 'ok',
      target: 'web',
      url: 'http://127.0.0.1:12345/?open=layout-presets#token=synthetic',
    });
    const next = document.createElement('button');
    next.setAttribute('aria-label', '新标签页');
    next.textContent = 'New';
    document.body.append(next);
    next.onclick = () => {
      const input = document.createElement('input');
      input.setAttribute('data-browser-sidebar-address-input', '');
      document.body.append(input);
      input.onkeydown = (e) => {
        if (e.key === 'Enter') {
          e.preventDefault();
          window.submitted = input.value;
          input.blur();
        }
      };
    };
  });
  const result = await page.evaluate(() => openSettings({ section: 'layout-presets' }));
  assert.deepEqual(result, { ok: true, status: 'submitted' });
  assert.equal(
    await page.evaluate(() => submitted),
    'http://127.0.0.1:12345/?open=layout-presets#token=synthetic',
  );
  assert.deepEqual((await page.evaluate(() => requests))[0].payload, {
    inHostBrowser: true,
    singleton: true,
    section: 'layout-presets',
  });
  assert.equal(await page.evaluate(() => externalCalls), 0);
});
