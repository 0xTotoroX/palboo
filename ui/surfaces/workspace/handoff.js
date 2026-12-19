/* [INPUT]: A live workbench, confirmed/pending main placement and native motion ownership.
 * [OUTPUT]: A short press on departure, a stationary landing and accessible status without replacing content.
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
  function cancel() {
    animation?.cancel();
    animation = null;
  }
  function animate(frames) {
    if (native || keyboard || reduced.matches || document.hidden) return;
    animation = root.animate(frames, {
      duration: 180,
      easing: 'cubic-bezier(.32,0,.18,1)',
    });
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
    update(current, target) {
      if (destroyed) return;
      const next = target ? (target === current ? 'in' : 'out') : '';
      if (root.parentElement && status.parentElement !== root.parentElement) root.before(status);
      const message = next ? tr('正在切换位置…') : '';
      if (status.textContent !== message) status.textContent = message;
      if (next === phase && placement === current) return;
      const recovering = !next && phase === 'out' && current === placement;
      const previous = recovering && animation ? getComputedStyle(root).transform : 'none';
      cancel();
      phase = next;
      placement = current;
      root.inert = !!next;
      root.setAttribute('aria-busy', String(!!next));
      if (next) root.dataset.handoff = next;
      else delete root.dataset.handoff;
      // A cold window can take longer than the cue. Leave a full-sized source
      // for it to pick up. The native return already ends at the exact bounds.
      if (next === 'out' && target === 'desktop')
        animate([
          { transform: 'none' },
          { transform: 'scale(.99)', offset: 0.5 },
          { transform: 'none' },
        ]);
      else if (previous !== 'none') animate([{ transform: previous }, { transform: 'none' }]);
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
