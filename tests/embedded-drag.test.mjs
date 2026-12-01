/* [INPUT]: Shipped overlay pointer listener, synthetic handle and window events.
 * [OUTPUT]: Interrupting a drag restores the previous anchor and discards late releases.
 * [POS]: Headless companion to the rendered workbench header drag check. */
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
