/* [INPUT]: Desktop resize listener, native minimum dimensions and the host handoff anchor.
 * [OUTPUT]: The resize listener persists the last ordinary viewport and the host rejects invalid lifted frames and validates explicit and legacy handoff destinations.
 * [POS]: Pure synthetic resize events, paired with the Rust main-size persistence regression; no native window.
 * [PROTOCOL]: Keep tests/AGENTS.md in sync. */
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';

const source = readFileSync(new URL('../ui/surfaces/desktop/main.js', import.meta.url), 'utf8');
const native = readFileSync(new URL('../src/panel_window.rs', import.meta.url), 'utf8');
function nativeDimension(value) {
  const expression = /^[\d. +]+$/.test(value)
    ? value
    : native.match(new RegExp(`const ${value}: f64 = ([\\d. +]+);`))?.[1];
  assert.ok(expression, `missing native dimension ${value}`);
  return vm.runInNewContext(expression);
}
const minimum = native
  .match(/\.with_min_inner_size\(LogicalSize::new\(([^)]+)\)\)/)[1]
  .split(',')
  .map((value) => nativeDimension(value.trim()));

// Register the shipped listener, including its real debounce and guard ordering.
const start = source.indexOf('  function scheduleResize()');
const registration = "  window.addEventListener('resize', scheduleResize);";
const end = source.indexOf(registration, start);
assert.ok(start >= 0 && end > start);
const listener = new vm.Script(source.slice(start, end + registration.length));

function fixture() {
  const calls = [];
  const timers = new Map();
  let callback,
    sequence = 0;
  const context = vm.createContext({
    resizeTimer: 0,
    window: {
      addEventListener(type, fn) {
        assert.equal(type, 'resize');
        callback = fn;
      },
      setTimeout(fn, delay) {
        timers.set(++sequence, { fn, delay });
        return sequence;
      },
    },
    clearTimeout: (id) => timers.delete(id),
    call: (op, data) => {
      calls.push(structuredClone({ op, ...data }));
      return Promise.resolve();
    },
    poll: () => {},
    error: assert.fail,
  });
  listener.runInContext(context);
  return {
    resize([innerWidth, innerHeight]) {
      Object.assign(context, { innerWidth, innerHeight });
      callback();
    },
    guards(attached, moving, pendingPlacement, geometryTransient) {
      Object.assign(context, {
        state: attached ? { pendingPlacement } : null,
        moving,
        windowControls: { geometryTransient: () => geometryTransient },
      });
    },
    flush() {
      assert.equal(timers.size, 1, 'resize saves coalesce into one timer');
      const [{ fn, delay }] = timers.values();
      timers.clear();
      assert.equal(delay, 350);
      fn();
      return calls.splice(0);
    },
  };
}

test('native resize persists the last compatible content size iff ordinary at debounce completion', () => {
  const ui = fixture();
  for (const [size, content] of [
    [minimum, [320, 340]],
    [
      [minimum[0] + 1, minimum[1]],
      [321, 340],
    ],
    [
      [1920, 1200],
      [1896, 1176],
    ],
    [
      [20024, 20024],
      [20000, 20000],
    ],
  ]) {
    for (const attached of [true, false])
      for (const moving of [false, true])
        for (const pending of [null, 'sidebar', 'overlay'])
          for (const transient of [false, true]) {
            ui.guards(true, false, null, false);
            ui.resize([1920, 1200]);
            ui.resize(size);
            ui.guards(attached, moving, pending, transient);
            const expected =
              attached && !moving && !pending && !transient ? [{ op: 'size', size: content }] : [];
            assert.deepEqual(
              ui.flush(),
              expected,
              JSON.stringify({ size, attached, moving, pending, transient }),
            );
          }
  }
});

test('window handoff uses the requested surface on return and keeps the legacy rail fallback', () => {
  const source = readFileSync(
    new URL('../ui/codex/runtime/presentation.js', import.meta.url),
    'utf8',
  );
  const entry = source.match(/^function panelWindowAnchor\(destination = null\) \{[^]*?^\}/m)?.[0];
  assert.ok(entry, 'host geometry entry is present');
  const rect = (left, top, width, height) => ({
    left,
    top,
    width,
    height,
    right: left + width,
    bottom: top + height,
  });
  const glass = rect(112, 56, 480, 540);
  const layout = rect(100, 70, 450, 500);
  const dock = rect(640, 50, 320, 600);
  const chip = rect(720, 68, 84, 36);
  const rail = rect(8, 32, 36, 28);
  const shellState = {
    glass: { isConnected: true, getBoundingClientRect: () => glass },
    dockRect: { anchor: dock },
  };
  let launcher;
  const viewport = { innerWidth: 1024, innerHeight: 768 };
  const environment = {
    ...viewport,
    window: { ...viewport },
    document: {},
    shellState,
    IS_POPOUT: false,
    screenX: 0,
    screenY: 0,
    shellLayout: () => ({ ...layout, anchor: { x: chip.left, y: chip.top }, chip }),
    launcherButton: () => launcher && { getBoundingClientRect: () => launcher },
    dockReturnRect: () => dock,
    desktopPickup: () => undefined,
  };
  const anchor = vm.runInNewContext(entry + '\npanelWindowAnchor', environment);
  Object.assign(shellState, { layoutMode: 'capsule', open: false });
  Object.assign(environment.window, { outerWidth: 1024, outerHeight: 768 });
  assert.deepEqual(structuredClone(anchor('overlay')), { x: 100, y: 70, width: 450, height: 500 });
  assert.deepEqual(structuredClone(anchor('sidebar')), { x: 640, y: 50, width: 320, height: 600 });
  environment.desktopPickup = () => rect(649, 62, 302, 576);
  assert.deepEqual(structuredClone(anchor('sidebar')), { x: 649, y: 62, width: 302, height: 576 });
  environment.document.hidden = true;
  assert.deepEqual(structuredClone(anchor('sidebar')), { x: 640, y: 50, width: 320, height: 600 });
  environment.document.hidden = false;
  for (const invalid of [rect(0, 0, 0, 0), rect(-2, 12, 330, 501), rect(870, 100, 400, 610)]) {
    environment.desktopPickup = () => invalid;
    assert.deepEqual(structuredClone(anchor('sidebar')), {
      x: 640,
      y: 50,
      width: 320,
      height: 600,
    });
    assert.deepEqual(structuredClone(anchor('overlay')), {
      x: 100,
      y: 70,
      width: 450,
      height: 500,
    });
  }
  environment.desktopPickup = () => undefined;
  environment.dockReturnRect = () => null;
  assert.equal(anchor('sidebar'), null, 'a missing target uses the safe short transition');

  for (const [border, titlebar] of [
    [0, 0],
    [6, 38],
    [20, 140],
    [21, 38],
    [6, 141],
  ]) {
    environment.window.outerWidth = viewport.innerWidth + border * 2;
    environment.window.outerHeight = viewport.innerHeight + titlebar + border;
    for (const [x, y] of [
      [0, 0],
      [-1280, 120],
      [180, -900],
    ]) {
      Object.assign(environment, { screenX: x, screenY: y });
      for (const mode of ['workbench', 'capsule']) {
        for (const open of [false, true]) {
          for (const [detached, hidden] of [
            [false, false],
            [false, true],
            [true, false],
            [true, true],
          ]) {
            Object.assign(shellState, { layoutMode: mode, open, detached });
            environment.document.hidden = hidden;
            const fallback =
              mode === 'workbench' ? dock : !open ? chip : detached || hidden ? layout : glass;
            for (const [button, expected] of [
              [null, fallback],
              [rail, rail],
              [rect(1000, 748, 24, 20), rect(1000, 748, 24, 20)],
              [rect(1001, 748, 24, 20), null],
              [rect(1000, 749, 24, 20), null],
              [rect(-1, 32, 36, 28), null],
              [rect(8, -1, 36, 28), null],
              [rect(8, 32, 23, 20), null],
              [rect(8, 32, 24, 19), null],
            ]) {
              launcher = button;
              const valid = expected && border <= 20 && titlebar <= 140;
              assert.deepEqual(
                structuredClone(anchor()),
                valid
                  ? {
                      x: x + border + expected.left,
                      y: y + titlebar + expected.top,
                      width: expected.width,
                      height: expected.height,
                    }
                  : null,
                JSON.stringify({ mode, open, detached, hidden, button, border, titlebar, x, y }),
              );
            }
          }
        }
      }
    }
  }
});
