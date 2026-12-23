/*
 * [INPUT]: 当前聊天滚动区和已核实归属的回答节点。
 * [OUTPUT]: 停滚后选出可见篇幅最大的回复，底部优先末轮。只量取位置，不读取正文。
 * [POS]: 主聊天、独立 Chat 和设置预览共用的阅读位置判断。
 * [PROTOCOL]: 变更时更新此头部，然后检查 AGENTS.md。
 */

const READING_IDLE_MS = 180;

export function visibleReplyKey(root, replies, latest, bounds = null, scroller = root) {
  const area = root.getBoundingClientRect();
  const clip = scroller === root ? area : scroller.getBoundingClientRect();
  const top = Math.max(area.top, clip.top, bounds?.top ?? 0, 0);
  const bottom = Math.min(area.bottom, clip.bottom, bounds?.bottom ?? innerHeight, innerHeight);
  if (bottom <= top) return '';
  if (
    root === scroller &&
    scroller.scrollHeight <= scroller.clientHeight + 2 &&
    area.top >= 0 &&
    area.bottom <= innerHeight
  )
    return latest;
  const reverse = getComputedStyle(scroller).flexDirection === 'column-reverse';
  const end = reverse ? 0 : scroller.scrollHeight - scroller.clientHeight;
  const atEnd = scroller.scrollTop >= end - 2;
  const middle = (top + bottom) / 2;
  const seen = new Set();
  let best = '';
  let most = 0;
  for (const { key, reply } of replies) {
    if (!key || !reply || !root.contains(reply) || !scroller.contains(reply)) continue;
    if (seen.has(key)) return ''; // 重复身份不能靠屏幕位置猜归属。
    seen.add(key);
    let rect = reply.getBoundingClientRect();
    if (!rect.height && getComputedStyle(reply).display === 'contents') {
      const range = document.createRange();
      range.selectNodeContents(reply);
      rect = range.getBoundingClientRect();
    }
    const height = Math.min(bottom, rect.bottom) - Math.max(top, rect.top);
    if (height <= 0 || !rect.width || rect.right <= area.left || rect.left >= area.right) continue;
    if (getComputedStyle(reply).visibility !== 'visible') continue;
    if (atEnd && key === latest) {
      best = key;
      most = Infinity;
    } else if (height > most || (height === most && rect.top <= middle && rect.bottom >= middle)) {
      best = key;
      most = height;
    }
  }
  return best;
}

// 连续滚动只推迟同一个计时器。目录定位引发的平滑滚动不能选中沿途的回答。
export function watchOutlineReading(root, onSettled) {
  let timer = 0;
  let navigating = false;
  function cancel() {
    clearTimeout(timer);
    timer = 0;
    navigating = false;
  }
  function schedule(scroller = root) {
    clearTimeout(timer);
    timer = window.setTimeout(() => {
      const skip = navigating;
      cancel();
      if (!skip && root.isConnected && scroller.isConnected) onSettled(scroller);
    }, READING_IDLE_MS);
  }
  const scroll = (event) => {
    const target = event.target === document ? document.scrollingElement : event.target;
    if (!(target instanceof Element)) return;
    if (target === root || target.contains(root)) schedule(target);
    else if (
      root.contains(target) &&
      !target.closest('[data-content-search-turn-key]') &&
      target.querySelector('[data-content-search-turn-key]')
    )
      schedule(target);
  };
  const interrupt = () => {
    navigating = false;
  };
  document.addEventListener('scroll', scroll, true);
  const inputs = ['wheel', 'touchstart', 'pointerdown', 'keydown'];
  for (const type of inputs)
    root.addEventListener(type, interrupt, { capture: true, passive: true });
  return {
    schedule,
    cancel,
    navigate() {
      navigating = true;
      schedule();
    },
    destroy() {
      cancel();
      document.removeEventListener('scroll', scroll, true);
      for (const type of inputs) root.removeEventListener(type, interrupt, true);
    },
  };
}
