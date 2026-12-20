/* [INPUT]: A live workbench, confirmed/pending main placement and native motion ownership.
 * [OUTPUT]: A continuous lift from an open, measurable embedded surface to the native pickup frame, a stationary landing and accessible status without replacing content.
 * [POS]: Presentation only; leases, drafts and native window movement remain with their existing owners.
 * [PROTOCOL]: 变更时更新此头部，然后检查 AGENTS.md。 */
import { tr } from '../../shared/i18n.js';

export function installHandoffMotion(root, { native = false } = {}) {
  let phase = '',
    placement = '',
    animation = null,
    destroyed = false,
    keyboard = false;
  const reduced = matchMedia('(prefers-reduced-motion: reduce)');
  const events = new AbortController();
  const status = document.createElement('span');
  status.setAttribute('role', 'status');
  status.style.cssText =
    'position:absolute;width:1px;height:1px;padding:0;overflow:hidden;clip-path:inset(50%);white-space:nowrap;pointer-events:none;';
  root.append(status);
  const surface = !native && root.closest('.csw-popover');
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
    if (keyboard || reduced.matches || !visibleRect()) return;
    animation = surface.animate(frames, { duration, easing, fill: 'both' });
    if (document.timeline.currentTime !== null) animation.startTime = document.timeline.currentTime;
  }
  window.addEventListener('resize', cancel, { signal: events.signal });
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
  document.addEventListener('visibilitychange', cancel, { signal: events.signal });
  reduced.addEventListener('change', cancel, { signal: events.signal });
  return {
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
      cancel();
      events.abort();
      root.inert = false;
      root.removeAttribute('aria-busy');
      delete root.dataset.handoff;
      status.remove();
    },
  };
}
