/* [INPUT]: Current dock geometry, saved width, transient preview and shared separator gestures.
 * [OUTPUT]: Bounded keyboard resizing and reversible pointer collapse with release-only persistence.
 * [POS]: Shared by embedded adapters and settings; does not modify business state.
 * [PROTOCOL]: Keep embedded/AGENTS.md in sync. */
import { bindSeparator } from '../workspace/separator.js';
export const DOCK_MIN_WIDTH = 240;
export const CHAT_PREFERRED_WIDTH = 560;

function clearDrag(slot) {
  if (!slot) return;
  delete slot.dataset.dockDragging;
  slot.style.removeProperty('--csw-dock-pull');
}

export function bindDockResize(handle, read, change, save = () => {}) {
  handle.setAttribute('aria-valuemin', String(DOCK_MIN_WIDTH));
  bindSeparator(
    handle,
    'x',
    () => ({
      ...read(),
      captureTarget: handle.closest('[data-palboo-dock]'),
    }),
    (start, dx, pointer) => {
      const width = start.width - dx;
      const bounded = Math.max(DOCK_MIN_WIDTH, Math.min(start.maximum, width));
      if (!pointer) return change(bounded, true);
      const slot = start.captureTarget;
      if (!slot?.isConnected || slot.hasAttribute('data-split-drawer')) return;
      // Cross half the minimum to close, then return all the way to the grip to reopen.
      const previous = start.pending;
      const open = previous?.open === false ? width >= DOCK_MIN_WIDTH : width > DOCK_MIN_WIDTH / 2;
      const contentWidth = open ? bounded : (previous?.width ?? start.width);
      if (!previous) slot.dataset.dockDragging = '';
      if (open && width < DOCK_MIN_WIDTH)
        slot.style.setProperty('--csw-dock-pull', `${DOCK_MIN_WIDTH - width}px`);
      else slot.style.removeProperty('--csw-dock-pull');
      if (previous?.open === open && previous.width === contentWidth) return;
      start.pending = { width: contentWidth, open };
      start.preview(start.pending);
    },
    (start, dropped) => {
      if (dropped) {
        const { captureTarget: slot, pending } = start;
        clearDrag(slot);
        if (!pending || !slot?.isConnected || slot.hasAttribute('data-split-drawer')) return;
        change(pending.open ? pending.width : start.saved, pending.open);
      }
      save();
    },
    (start) => {
      clearDrag(start.captureTarget);
      if (start.pending && start.captureTarget?.isConnected) start.preview(null);
    },
  );
}
