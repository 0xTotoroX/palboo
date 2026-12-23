/* [INPUT]: The mounted shell, its previous and committed rectangles, and the chat's reserved width.
 * [OUTPUT]: One reversible overlay/sidebar move with a bounded frame step. No copies of the content or the host page.
 * [POS]: Embedded geometry only. Feature ownership and native window motion have their own lifetimes.
 * [PROTOCOL]: Keep shell/AGENTS.md in sync. */
const embedded = (value) => value === 'overlay' || value === 'sidebar';
const duration = 240;
const easing = 'cubic-bezier(.32,0,.18,1)';
// Match the native window. A long chat layout can consume an entire animation
// between paints. Only correct a missed frame, leaving normal playback alone.
const maxFrameStep = 32;

export function installPlacementMotion(shell) {
  const events = new AbortController();
  const reduced = matchMedia('(prefers-reduced-motion: reduce)');
  let placement = null;
  let active = null;
  let keyboard = false;

  function stop() {
    if (!active) return;
    const { animations, surface, reservation } = active;
    cancelAnimationFrame(active.frame);
    active = null;
    for (const animation of animations) animation.cancel();
    delete surface.dataset.placementMotion;
    reservation?.release();
  }
  const options = { signal: events.signal };
  window.addEventListener('resize', stop, options);
  reduced.addEventListener('change', stop, options);
  document.addEventListener('visibilitychange', stop, options);
  document.addEventListener(
    'keydown',
    (e) => {
      keyboard =
        (e.key === 'Enter' || e.key === ' ') &&
        e.target instanceof Element &&
        !!e.target.closest('[data-window-placement]');
      if (keyboard || e.key === 'Escape') stop();
    },
    { ...options, capture: true },
  );
  document.addEventListener(
    'pointerdown',
    (e) => {
      keyboard = false;
      if (
        e.target instanceof Element &&
        e.target.closest('[data-resizing],.csw-workbench-resize,.csw-resize-handle')
      )
        stop();
    },
    { ...options, capture: true },
  );

  return {
    stop,
    destroy() {
      events.abort();
      stop();
    },
    // Read the live frame before a reparent or reversal can change its coordinates.
    capture(next) {
      const previous = placement;
      placement = next;
      if (next === previous) return;
      const surface = shell.popover;
      const workspace = shell.panel?.querySelector('.csw-workbench');
      const skip = keyboard || reduced.matches || document.hidden;
      keyboard = false;
      if (
        !embedded(previous) ||
        !embedded(next) ||
        skip ||
        !surface?.isConnected ||
        !workspace ||
        surface.dataset.open !== 'true' ||
        shell.morphAnimation
      ) {
        stop();
        return;
      }
      const rect = surface.getBoundingClientRect();
      const radius = parseFloat(
        getComputedStyle(active ? surface : shell.glass).borderTopLeftRadius,
      );
      // A second reversal may itself have started halfway. Keep progress in the
      // original overlay (0) to sidebar (1) range, not on the last shortened leg.
      const end = previous === 'sidebar' ? 1 : 0;
      const start = active?.start ?? end;
      const progress = active?.animations[0]?.effect.getComputedTiming().progress ?? 1;
      const docked = start + (end - start) * progress;
      const reserved = active?.reservation?.slot.getBoundingClientRect().width;
      const top = parseFloat(getComputedStyle(workspace).paddingTop);
      stop();
      if (!rect.width || !rect.height) return;
      return { rect, radius, docked, reserved, top };
    },
    play(from, reservation) {
      const surface = shell.popover;
      const workspace = shell.panel?.querySelector('.csw-workbench');
      if (
        !from ||
        !surface?.isConnected ||
        surface.dataset.open !== 'true' ||
        reduced.matches ||
        document.hidden ||
        !workspace ||
        !surface.animate
      ) {
        reservation?.release();
        return;
      }
      const to = surface.getBoundingClientRect();
      if (!to.width || !to.height || !surface.offsetWidth || !surface.offsetHeight) {
        reservation?.release();
        return;
      }
      const unitX = to.width / surface.offsetWidth;
      const unitY = to.height / surface.offsetHeight;
      const dx = (from.rect.left - to.left) / unitX;
      const dy = (from.rect.top - to.top) / unitY;
      const radius = parseFloat(getComputedStyle(shell.glass).borderTopLeftRadius);
      const tabInset = getComputedStyle(workspace).paddingTop;
      const entering = placement === 'sidebar';
      const distance = entering ? 1 - from.docked : from.docked;
      const timing = { duration: Math.max(80, duration * distance), easing, fill: 'both' };
      surface.dataset.placementMotion = placement;
      const animations = [];
      const flight = { surface, reservation, animations, start: from.docked, frame: 0 };
      active = flight;
      const finish = () => {
        if (active === flight) stop();
      };
      try {
        animations.push(
          surface.animate(
            [
              {
                transform: `translate(${dx}px,${dy}px)`,
                width: from.rect.width / unitX + 'px',
                height: from.rect.height / unitY + 'px',
                borderRadius: from.radius + 'px',
              },
              {
                transform: 'translate(0px,0px)',
                width: to.width / unitX + 'px',
                height: to.height / unitY + 'px',
                borderRadius: radius + 'px',
              },
            ],
            timing,
          ),
        );
        animations.push(
          workspace.animate(
            [{ '--palboo-overlay-inset': from.top + 'px' }, { '--palboo-overlay-inset': tabInset }],
            timing,
          ),
        );
        if (reservation) {
          const { slot, width, scale } = reservation;
          const start = from.reserved == null ? (entering ? 0 : width) : from.reserved / scale;
          animations.push(
            slot.animate(
              [{ width: start + 'px' }, { width: (entering ? width : 0) + 'px' }],
              timing,
            ),
          );
        }
        let last = 0;
        const advance = () => {
          if (active !== flight) return;
          if (!surface.isConnected || animations.some((a) => a.playState === 'idle'))
            return finish();
          if (animations.some((a) => a.playState === 'paused')) {
            Promise.all(animations.map((a) => a.finished)).then(finish, finish);
            return;
          }
          const now = animations[0].currentTime ?? 0;
          last = Math.min(now, last + maxFrameStep);
          if (timing.duration - last < 0.01) return finish();
          if (last < now) for (const animation of animations) animation.currentTime = last;
          flight.frame = requestAnimationFrame(advance);
        };
        flight.frame = requestAnimationFrame(advance);
      } catch {
        // A host can unmount between measurement and animation. Never strand its spacer.
        finish();
      }
    },
  };
}
