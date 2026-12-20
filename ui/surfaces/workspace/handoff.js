/* [INPUT]: A live workbench, confirmed/pending main placement and native motion ownership.
 * [OUTPUT]: A continuous lift from an open, measurable embedded surface to the native pickup frame, one continuous rim pulse peaking after native and embedded arrival, and accessible status without replacing content.
 * [POS]: Presentation only; leases, drafts and native window movement remain with their existing owners.
 * [PROTOCOL]: 变更时更新此头部，然后检查 AGENTS.md。 */
import { tr } from '../../shared/i18n.js';

// The native cue leads the last frame by up to 70ms. A returned panel can first
// paint around 150ms, so keep the bright part visible across that handoff.
const LANDING_MS = 560;

export function installHandoffMotion(root, { native = false } = {}) {
  let phase = '',
    placement = '',
    animation = null,
    landing = null,
    destroyed = false,
    keyboard = false;
  const reduced = matchMedia('(prefers-reduced-motion: reduce)');
  const events = new AbortController();
  const status = document.createElement('span');
  status.setAttribute('role', 'status');
  status.style.cssText =
    'position:absolute;width:1px;height:1px;padding:0;overflow:hidden;clip-path:inset(50%);white-space:nowrap;pointer-events:none;';
  root.append(status);
  const surface = root.closest('.csw-popover');
  function cancel() {
    animation?.cancel();
    animation = null;
  }
  function visibleRect() {
    if (
      !surface?.isConnected ||
      surface.dataset.open !== 'true' ||
      document.hidden ||
      !surface.checkVisibility({ checkOpacity: true, checkVisibilityCSS: true })
    )
      return;
    const rect = surface.getBoundingClientRect();
    if (rect.width > 0 && rect.height > 0) return rect;
  }
  function animate(frames, duration, easing) {
    if (native || keyboard || reduced.matches || !visibleRect()) return;
    animation = surface.animate(frames, { duration, easing, fill: 'both' });
    if (document.timeline.currentTime !== null) animation.startTime = document.timeline.currentTime;
  }
  function cancelLanding() {
    if (!landing) return;
    landing.animation.cancel();
    landing.rim.remove();
    landing = null;
  }
  function cancelAll() {
    cancel();
    cancelLanding();
  }
  // Both WebViews use the same epoch. A late handoff only gets the time left on the first pulse.
  function land(startedAt = Date.now()) {
    const elapsed = Date.now() - startedAt;
    if (
      destroyed ||
      reduced.matches ||
      !Number.isFinite(startedAt) ||
      elapsed < 0 ||
      elapsed >= LANDING_MS ||
      !visibleRect()
    )
      return;
    const panel = root.closest('.csw-panel');
    if (!panel) return;
    cancelLanding();
    const rim = document.createElement('div');
    rim.className = 'csw-workbench-landing';
    rim.setAttribute('aria-hidden', 'true');
    panel.append(rim);
    const pulse = rim.animate(
      [
        { opacity: 0, easing: 'ease-out' },
        { opacity: 0.88, offset: 0.28, easing: 'ease-in' },
        { opacity: 0.8, offset: 0.44, easing: 'ease-in-out' },
        { opacity: 0 },
      ],
      { duration: LANDING_MS, delay: -elapsed },
    );
    landing = { rim, animation: pulse };
    pulse.onfinish = pulse.oncancel = () => {
      rim.remove();
      if (landing?.animation === pulse) landing = null;
    };
    return startedAt;
  }
  // The native fallback resizes its WebView on the way to the destination.
  window.addEventListener('resize', native ? cancel : cancelAll, { signal: events.signal });
  document.addEventListener(
    'keydown',
    () => {
      keyboard = true;
    },
    { capture: true, signal: events.signal },
  );
  document.addEventListener(
    'pointerdown',
    () => {
      keyboard = false;
    },
    { capture: true, signal: events.signal },
  );
  document.addEventListener('visibilitychange', cancelAll, { signal: events.signal });
  reduced.addEventListener('change', cancelAll, { signal: events.signal });
  return {
    land,
    cancelLanding,
    pickup() {
      if (!animation || phase !== 'out' || !visibleRect()) return;
      // 固定本帧后再交给原生窗口，避免两端按不同尺寸起落。
      const time = animation.currentTime;
      animation.pause();
      if (time !== null) animation.currentTime = time;
      return visibleRect();
    },
    update(current, target) {
      if (destroyed) return;
      const next = target ? (target === current ? 'in' : 'out') : '';
      if (root.parentElement && status.parentElement !== root.parentElement) root.before(status);
      const message = next ? tr('正在切换位置…') : '';
      if (status.textContent !== message) status.textContent = message;
      if (next === phase && placement === current) return;
      if (next || current !== placement) cancelLanding();
      const recovering = !next && phase === 'out' && current === placement;
      const previous = recovering && animation ? getComputedStyle(surface).transform : 'none';
      cancel();
      phase = next;
      placement = current;
      root.inert = !!next;
      root.setAttribute('aria-busy', String(!!next));
      if (next) root.dataset.handoff = next;
      else delete root.dataset.handoff;
      // 整块内容先从边缘抬起。目标就绪即接续，无需等完这段，也不回弹。
      if (next === 'out' && target === 'desktop')
        animate(
          [{ transform: 'none' }, { transform: 'scale(.95)' }],
          900,
          'cubic-bezier(.12,.52,.42,1)',
        );
      else if (previous !== 'none') {
        animate([{ transform: previous }, { transform: 'none' }], 140, 'ease-out');
        if (animation)
          animation.onfinish = (event) => {
            if (event.target === animation) cancel();
          };
      }
    },
    destroy() {
      destroyed = true;
      cancelAll();
      events.abort();
      root.inert = false;
      root.removeAttribute('aria-busy');
      delete root.dataset.handoff;
      status.remove();
    },
  };
}
