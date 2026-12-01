/*
 * [INPUT]: 实际 boot 脚本与可控制位置/置顶请求顺序的合成 API。
 * [OUTPUT]: 偏好写入串行、修订冲突及旧窗口交接结束后恢复收回/放大按钮。
 * [POS]: 偏好同步时序测试，不操作真实宿主。
 * [PROTOCOL]: 变更时更新 tests/AGENTS.md。
 */
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { readFileSync } from 'node:fs';
import { createContext, runInContext } from 'node:vm';
import { buildSync } from 'esbuild';

function popoutFixture(nativeMotion = false) {
  const timers = new Map();
  let sequence = 0,
    revision = 1,
    releasePosition,
    releaseAnchor;
  const writes = [],
    messages = [];
  const ui = { material: 'solid', width: 600 };
  const notice = { textContent: '' };
  const dockWrites = [];
  const window = {
    __companionNativeMotion: nativeMotion,
    __companionFloatingPanel: {
      state: { runtimeActive: true },
      panelPreferences: () => ui,
      panelReadingState: () => null,
      receivePanelState: async () => {},
      blinkHandoff() {},
    },
    ipc: { postMessage: (value) => messages.push(JSON.parse(value)) },
  };
  const tick = () => new Promise(setImmediate);
  const fire = async (delay) => {
    const entry = [...timers].find(([, timer]) => timer.delay === delay);
    assert.ok(entry, `timer ${delay}`);
    timers.delete(entry[0]);
    const result = entry[1].fn();
    await tick();
    return result;
  };
  const context = createContext({
    AbortController,
    performance,
    window,
    URLSearchParams,
    AbortSignal,
    console,
    location: { hash: '#token=fixture&lease=fixture' },
    sessionStorage: { getItem() {}, setItem() {} },
    history: { replaceState() {} },
    document: {
      documentElement: { dataset: {}, toggleAttribute() {} },
      getElementById: () => notice,
    },
    setTimeout: (fn, delay) => {
      const id = ++sequence;
      timers.set(id, { fn, delay });
      return id;
    },
    clearTimeout: (id) => timers.delete(id),
    fetch: async (url, options) => {
      const body = JSON.parse(options.body);
      if (url.endsWith('/state'))
        return {
          ok: true,
          json: async () => ({ preferences: { revision, webRevision: 0, ui }, ready: true }),
        };
      if (url.endsWith('/anchor')) {
        const ok = await new Promise((resolve) => {
          releaseAnchor = resolve;
        });
        return {
          ok,
          json: async () => (ok ? { anchor: null } : { message: 'anchor unavailable' }),
        };
      }
      if (url.endsWith('/dock')) {
        dockWrites.push(body);
        const conflict = body.expectedRevision !== revision;
        return {
          ok: !conflict,
          json: async () => (conflict ? { message: '外观已在其他窗口更新，请重试' } : {}),
        };
      }
      if (!url.endsWith('/preferences')) return { ok: true, json: async () => ({}) };
      writes.push(body);
      if (body.position)
        await new Promise((resolve) => {
          releasePosition = resolve;
        });
      const conflict = body.expectedRevision !== undefined && body.expectedRevision !== revision;
      if (!conflict) revision++;
      return {
        ok: !conflict,
        json: async () => (conflict ? { message: '外观已在其他窗口更新，请重试' } : { revision }),
      };
    },
  });
  window.setTimeout = context.setTimeout;
  runInContext(readFileSync('ui/surfaces/desktop/legacy/boot.js', 'utf8'), context);
  return {
    api: window.__companionPopout,
    context,
    fire,
    tick,
    messages,
    writes,
    dockWrites,
    ui,
    notice,
    releasePosition: () => releasePosition(),
    releaseAnchor: (ok = true) => releaseAnchor(ok),
    externalEdit: () => revision++,
    get revision() {
      return revision;
    },
  };
}

test('popout serializes position pin and appearance without hiding external conflicts', async () => {
  const fixture = popoutFixture();
  const {
    api,
    fire,
    tick,
    messages,
    writes,
    dockWrites,
    ui,
    notice,
    releasePosition,
    releaseAnchor,
  } = fixture;
  await fire(0);
  api.moved({ x: 10, y: 20 });
  await fire(350);
  const pin = api.pin(true);
  api.save({ ...ui, material: 'frosted' });
  await fire(250);
  assert.equal(writes.length, 1, 'pin and appearance must wait for the position response');
  releasePosition();
  await pin;
  await tick();
  assert.equal(writes.length, 3);
  assert.equal(writes[2].expectedRevision, 3);
  assert.equal(fixture.revision, 4);
  assert.equal(notice.textContent, '');
  assert.equal(messages.filter((m) => m.kind === 'pin' && m.value).length, 1);
  fixture.externalEdit(); // A genuine concurrent external edit remains protected.
  api.save({ ...ui, material: 'native-glass' });
  await fire(250);
  await tick();
  assert.match(notice.textContent, /其他窗口更新/);
  assert.equal(fixture.revision, 5);
  await fire(400); // Read the external edit before starting the return.
  ui.width = 680;
  api.save(ui); // This debounce has not fired; dock must retain the final UI.
  const returning = api.dock();
  await tick();
  fixture.externalEdit(); // Settings change while anchor/return animation is in flight.
  releaseAnchor();
  await returning;
  assert.equal(dockWrites[0].expectedRevision, 5, 'return uses the snapshot revision');
  assert.equal(dockWrites[0].ui.width, 680, 'last debounced edit is not lost');
  assert.equal(messages.at(-1).kind, 'cancel-return');
  assert.equal(
    messages.some((m) => m.kind === 'close'),
    false,
  );
  await fire(400); // A conflict resumes projection polling.
  const retry = api.dock();
  await tick();
  releaseAnchor();
  await retry;
  assert.equal(dockWrites[1].expectedRevision, 6);
  assert.equal(messages.at(-1).kind, 'close');
});

function installFallbackHeader(header, context, api) {
  const buttons = ['dock', 'maximize'].map((action) => ({
    disabled: false,
    dataset: { windowControl: action },
    setAttribute() {},
    removeAttribute() {},
    closest(selector) {
      return selector === '[data-window-control]' ? this : null;
    },
  }));
  const [dock, maximize] = buttons;
  let click;
  const root = {
    querySelectorAll: (selector) => (selector === '[data-window-control]' ? buttons : []),
    querySelector: (selector) =>
      ({
        '[data-window-control=dock]': dock,
        '[data-window-control="maximize"]': maximize,
      })[selector] ?? null,
    toggleAttribute() {},
    addEventListener(type, listener) {
      assert.equal(type, 'click');
      click = listener;
    },
  };
  const { installWindowControls } = runInContext(header + '\nheader', context);
  const controls = installWindowControls(root, {
    dock: () => api.dock({ expand: true }),
    post: api.native,
    isBusy: api.motionActive,
    error: assert.fail,
  });
  return {
    controls,
    disabled: () => buttons.map((button) => button.disabled),
    press: (button) => click({ target: button, stopPropagation() {} }),
    dock,
    maximize,
  };
}

test('fallback header unlocks after handoff and accepts another action', async (t) => {
  const header = buildSync({
    entryPoints: ['ui/surfaces/workspace/window-controls.js'],
    bundle: true,
    write: false,
    format: 'iife',
    globalName: 'header',
  }).outputFiles[0].text;

  for (const scenario of ['entry finished', 'anchor rejected', 'return interrupted']) {
    await t.test(scenario, async (t) => {
      const { api, context, fire, tick, messages, dockWrites, releaseAnchor, notice } =
        popoutFixture(true);
      const { controls, disabled, press, dock, maximize } = installFallbackHeader(
        header,
        context,
        api,
      );
      t.after(() => controls.destroy());
      await fire(0);
      assert.equal(messages.at(-1).kind, 'show');
      // Wry publishes window state on show before it reports motion completion.
      controls.update({ maximized: false, hidden: false, normalFrame: null });
      assert.deepEqual(disabled(), [true, true]);
      await api.presented();

      if (scenario === 'entry finished') {
        api.motionFinished();
      } else {
        // CloseRequested calls dock directly, even while the entry is in motion.
        const returning = api.dock();
        await tick();
        if (scenario === 'anchor rejected') {
          api.motionFinished();
          assert.deepEqual(disabled(), [true, true], 'still waiting for the anchor');
          releaseAnchor(false);
          await returning;
          assert.equal(notice.textContent, 'anchor unavailable');
          assert.equal(messages.at(-1).kind, 'cancel-return');
        } else {
          releaseAnchor();
          await tick();
          assert.equal(messages.at(-1).kind, 'return');
          // Drag takeover reports both callbacks before the pending dock promise resumes.
          api.returned(false);
          api.motionFinished();
          assert.deepEqual(disabled(), [true, true], 'still finishing the interrupted dock');
          await returning;
        }
        assert.equal(dockWrites.length, 0);
        assert.ok(!messages.some((message) => message.kind === 'close'));
      }
      assert.equal(api.motionActive(), false);
      assert.deepEqual(disabled(), [false, false], 'dock and maximize usable after handoff');

      await press(maximize);
      assert.equal(messages.at(-1).kind, 'toggle-maximize');
      assert.deepEqual(disabled(), [true, true], 'maximize awaits its native receipt');
      controls.update({ maximized: true });
      assert.deepEqual(disabled(), [false, false]);

      const retry = press(dock);
      await tick();
      releaseAnchor();
      await tick();
      assert.equal(messages.at(-1).kind, 'return');
      api.returned(true);
      await retry;
      assert.equal(dockWrites.length, 1);
      assert.equal(dockWrites[0].expand, true);
      assert.equal(messages.filter((message) => message.kind === 'close').length, 1);
    });
  }
});
