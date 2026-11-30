/* [INPUT]: Actual desktop resize callback and native minimum geometry declarations.
 * [OUTPUT]: The resize listener persists the last ordinary viewport only when all debounce-time guards permit it.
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
