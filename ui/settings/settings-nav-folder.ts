/* [INPUT]: Compact settings disclosure, measured page title and grouped link list.
 * [OUTPUT]: One reversible folder outline centered on the title button and a matching content reveal.
 * [POS]: Presentation only; SettingsOutline owns navigation, focus and form lifetime.
 * [PROTOCOL]: Keep settings/AGENTS.md in sync. */
import { useLayoutEffect, useRef, type RefObject } from 'react';
import { prefersInstantMotion } from './settings-motion';

const clamp = (value: number) => Math.max(0, Math.min(1, value));
const blend = (from: number, to: number, t: number) => from + (to - from) * t;
const easeOut = (value: number) => 1 - (1 - clamp(value)) ** 3;
const arc = (radius: number, sweep: number, x: number, y: number) =>
  `A ${radius} ${radius} 0 0 ${sweep} ${x} ${y}`;

interface FolderGeometry {
  titleWidth: number;
  titleHeight: number;
  width: number;
  menuTop: number;
  height: number;
}

function drawFolder(
  path: SVGPathElement,
  menu: HTMLElement,
  size: FolderGeometry,
  progress: number,
) {
  const { titleWidth, titleHeight, width, menuTop, height } = size;
  const spread = easeOut((progress - 0.025) / 0.595);
  const unfold = easeOut((progress - 0.24) / 0.76);
  const tabStart = (width - titleWidth) / 2;
  const left = blend(tabStart, 0, spread);
  const top = 2;
  const titleBottom = titleHeight - top;
  const bottom = blend(titleBottom, menuTop + height, unfold);
  const shoulder = blend(titleHeight / 2, titleBottom, spread * spread * (3 - 2 * spread));
  const tabEdge = tabStart + titleWidth;
  const right = blend(tabEdge, width, spread);
  const crown = Math.min(11, (shoulder - top) / 2);
  const notch = Math.min(13 * spread, (right - tabEdge) / 2, shoulder - top - crown);
  const rim = Math.min(12, (right - tabEdge) / 2, (bottom - shoulder) / 2);
  const base = Math.min(13, (bottom - shoulder) / 2);

  // The reverse sweep joins the label to the menu without a seam or a painted-over cutout.
  path.setAttribute(
    'd',
    [
      `M ${tabStart + crown} ${top} H ${tabEdge - crown}`,
      arc(crown, 1, tabEdge, top + crown),
      `V ${shoulder - notch}`,
      arc(notch, 0, tabEdge + notch, shoulder),
      `H ${right - rim}`,
      arc(rim, 1, right, shoulder + rim),
      `V ${bottom - base}`,
      arc(base, 1, right - base, bottom),
      `H ${left + base}`,
      arc(base, 1, left, bottom - base),
      `V ${shoulder + rim}`,
      arc(rim, 1, left + rim, shoulder),
      `H ${tabStart - notch}`,
      arc(notch, 0, tabStart, shoulder - notch),
      `V ${top + crown}`,
      arc(crown, 1, tabStart + crown, top),
      'Z',
    ].join(' '),
  );
  path.style.opacity = String(clamp(progress / 0.14));
  const bottomCut = Math.min(height, Math.max(0, menuTop + height - bottom));
  menu.style.setProperty(
    '--settings-folder-clip',
    `inset(0 ${width - right}px ${bottomCut}px ${left}px round 0 0 ${base}px ${base}px)`,
  );
}

export function useSettingsNavFolder(
  open: boolean,
  trigger: RefObject<HTMLButtonElement | null>,
  links: RefObject<HTMLDivElement | null>,
) {
  const path = useRef<SVGPathElement>(null);
  const progress = useRef(0);
  useLayoutEffect(() => {
    const button = trigger.current,
      menu = links.current,
      outline = path.current;
    const nav = menu?.parentElement,
      svg = outline?.ownerSVGElement;
    if (!button || !menu || !outline || !nav || !svg) return;
    const compact = matchMedia('(max-width: 640px)');
    if (!compact.matches) {
      progress.current = 0;
      return;
    }
    if (!open && progress.current === 0) return;

    const reduced = matchMedia('(prefers-reduced-motion: reduce)');
    const target = open ? 1 : 0;
    const duration = open ? 240 : 190;
    let frame = 0;
    let previous = performance.now();
    let geometry: FolderGeometry | undefined;
    nav.dataset.folderPainted = '';
    const measure = () => {
      const { width: titleWidth, height: titleHeight } = button.getBoundingClientRect();
      const { width, height } = menu.getBoundingClientRect();
      if (!titleHeight || !width || !height) {
        geometry = undefined;
        return;
      }
      geometry = { titleWidth, titleHeight, width, height, menuTop: menu.offsetTop };
      svg.setAttribute('height', String(geometry.menuTop + height + 1));
      drawFolder(outline, menu, geometry, progress.current);
    };
    const observer = new ResizeObserver(() => {
      if (compact.matches) measure();
      else {
        progress.current = 0;
        cleanup();
      }
    });
    const cleanup = () => {
      cancelAnimationFrame(frame);
      observer.disconnect();
      delete nav.dataset.folderPainted;
      menu.style.removeProperty('--settings-folder-clip');
    };
    const advance = (now: number) => {
      const elapsed = Math.max(0, now - previous) / duration;
      previous = now;
      progress.current = prefersInstantMotion(reduced)
        ? target
        : clamp(progress.current + (open ? elapsed : -elapsed));
      if (geometry) drawFolder(outline, menu, geometry, progress.current);
      if (progress.current !== target) frame = requestAnimationFrame(advance);
      else if (!open) cleanup();
    };
    measure();
    observer.observe(button);
    observer.observe(menu);
    advance(previous);
    return cleanup;
  }, [open, trigger, links]);
  return path;
}
