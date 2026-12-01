/* [INPUT]: Shipped embedded pointer handlers, synthetic events and a virtual clock.
 * [OUTPUT]: Interrupted drag recovery and single/double-click actions at the rail's timing boundary.
 * [POS]: Headless companion to the rendered workbench pointer checks. */
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import vm from 'node:vm';

const source = readFileSync(
  new URL('../ui/surfaces/embedded/shell/interaction.js', import.meta.url),
  'utf8',
);
// Keep the shipped registration and drag lifecycle, substituting the geometry and storage ports.
const start = source.indexOf('function dragTargetBlocked(');
const end = source.indexOf('function installViewTabReorder(', start);
assert.ok(start >= 0 && end > start);
const registration = new vm.Script(source.slice(start, end) + '\ninstallPanelDrag();');

function pointer(target, name, x) {
  const event = new Event(name, { cancelable: true });
  Object.assign(event, { pointerId: 1, button: 0, clientX: x, clientY: 100 });
  target.dispatchEvent(event);
}

// The rendered Workbench case also checks the delegated hit on an inline feature header.
class Header extends EventTarget {
  dataset = {};
  closest() {
    return null;
  }
}

test('rail launcher counts a timely second press even when its release or delivery is late', (t) => {
  t.mock.timers.enable({ apis: ['Date', 'setTimeout'] });
  const first = source.indexOf('let dockFaceTimer = 0;');
  const last = source.indexOf('export function onLauncherKeyDown(', first);
  assert.ok(first >= 0 && last > first);
  const handlers = new vm.Script(
    source.slice(first, last).replace(/^export /gm, '') +
      '\n({ onLauncherClick, onLauncherPointerDown })',
  );

  // Times are relative to the first click. A busy host can dispatch both second events late.
  function replay(initiallyOpen, second, lag) {
    const shellState = {
      open: initiallyOpen,
      dockOpen: initiallyOpen,
      layoutMode: 'workbench',
      launcherAction: 'inside',
      launcherDoubleAction: 'toggle',
    };
    const { onLauncherClick, onLauncherPointerDown } = handlers.runInNewContext({
      shellState,
      window: Object.assign(new EventTarget(), { setTimeout, clearTimeout }),
      document: new EventTarget(),
      performance: { now: Date.now },
      IS_POPOUT: false,
      runtimeState: { settings: { popoutSupported: true } },
      isCurrentRuntime: () => true,
      emitSignal: (signal) => {
        assert.equal(signal, 'render');
        shellState.open = shellState.dockOpen;
      },
    });
    const launcher = { blur() {} };
    const event = (timeStamp, detail) => ({
      currentTarget: launcher,
      timeStamp,
      detail,
      button: 0,
      clientX: 26,
      clientY: 26,
      isTrusted: true,
      preventDefault() {},
    });
    const actions = [];
    const single = () => {
      shellState.dockOpen = !shellState.dockOpen;
      shellState.open = shellState.dockOpen;
      actions.push(['single', shellState.dockOpen]);
    };
    const double = () => actions.push(['double', shellState.dockOpen]);
    onLauncherPointerDown(event(Date.now(), 0));
    t.mock.timers.tick(10);
    const origin = Date.now();
    onLauncherClick(event(origin, 1), single, double);
    if (second) {
      const [down, up] = second;
      t.mock.timers.tick(down + lag);
      onLauncherPointerDown(event(origin + down, 0));
      t.mock.timers.tick(up - down);
      onLauncherClick(event(origin + up, 2), single, double);
    }
    t.mock.timers.tick(1000);
    return actions;
  }

  const observed = {};
  const expected = {};
  for (const open of [false, true]) {
    const single = ['single', !open];
    const double = ['double', open]; // Window switching must see the state before the first click.
    observed[`open=${open} single`] = replay(open, null, 0);
    expected[`open=${open} single`] = [single];
    for (const [down, up] of [
      [99, 501],
      [499, 499],
      [499, 501],
      [500, 500],
      [500, 501],
      [501, 501],
    ]) {
      for (const lag of [0, 25]) {
        const key = `open=${open} down=${down} up=${up} lag=${lag}`;
        observed[key] = replay(open, [down, up], lag);
        if (down > 500) expected[key] = [single, ['single', open]];
        else if (down + lag < 100) expected[key] = [double];
        else expected[key] = [single, double];
      }
    }
  }
  assert.deepEqual(observed, expected, 'rail click action sequences');
});

test('interrupted overlay drags restore the anchor and never persist a late release', () => {
  for (const reason of ['pointercancel', 'lostpointercapture', 'blur']) {
    const header = new Header();
    const window = new EventTarget();
    window.setTimeout = () => {};
    const origin = { x: 100, y: 100 };
    const shellState = {
      open: true,
      layoutMode: 'capsule',
      layout: { left: 100, top: 100, height: 90, opensDown: true },
      position: origin,
      panel: { querySelector: (s) => (s === '.csw-head' ? header : null) },
    };
    const saves = [];
    const noop = () => {};
    registration.runInNewContext({
      window,
      Element: Header,
      HTMLElement: Header,
      shellState,
      IS_POPOUT: false,
      resetEyePointer: noop,
      syncEyeTracking: noop,
      cancelFaceClick: noop,
      snapRightIfNear: noop,
      panelDragPosition: (drag, dx, dy) => ({ x: drag.originX + dx, y: drag.originY + dy }),
      setPosition: ({ x, y }) => {
        shellState.position = { x, y };
      },
      persistPosition: () => saves.push(shellState.position),
    });
    pointer(header, 'pointerdown', 100);
    pointer(window, 'pointermove', 108);
    assert.deepEqual(shellState.position, { x: 108, y: 100 }, reason);
    pointer(reason === 'lostpointercapture' ? header : window, reason, 108);
    assert.deepEqual(shellState.position, origin, reason);
    assert.equal(shellState.drag, null, reason);
    assert.equal(shellState.dragCleanup, null, reason);
    pointer(window, 'pointermove', 120);
    pointer(window, 'pointerup', 120);
    assert.deepEqual(shellState.position, origin, reason);
    assert.deepEqual(saves, [], reason);
  }
});
