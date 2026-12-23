/* [INPUT]: Surface header slot, matrix geometry, reasoning columns and catalog group/controls.
 * [OUTPUT]: Title-aligned Fast/reasoning and Persistent headings, Ultra tooltip, or current catalog group/controls.
 * [POS]: Model-only presentation adapter for the existing surface header slot.
 * [PROTOCOL]: Keep model/AGENTS.md in sync. */
import { useCallback, useId, useLayoutEffect, useRef, type ReactNode, type RefObject } from 'react';
import { createPortal } from 'react-dom';
import { tr } from '../../shared/i18n.js';

const styles = `
.model-heading-host { position: relative; }
.model-heading-host:has([data-model-heading-slot]:not([hidden])) { box-sizing: content-box; padding-top: 12px; }
.model-heading-host:has([data-model-heading-slot]:not([hidden]) .model-catalog-heading) > nav:not([data-icon-tabs]) > button:is([aria-pressed='true'], [data-pane-tab='model']) { visibility: hidden; pointer-events: none; }
.model-heading-host:has([data-model-heading-slot]:not([hidden]) .model-inline-heading:not([hidden])) > nav, .model-heading-host:has([data-model-heading-slot]:not([hidden]) .model-inline-heading:not([hidden])) > .csw-workbench-tabs {
  max-width: var(--model-title-space); min-width: 0; overflow: auto; scrollbar-width: none;
}
.model-heading-host > nav button { white-space: nowrap; }
.model-heading-host > nav[data-icon-tabs] { min-width: 28px; overflow: visible; }
.model-heading-host:has([data-model-heading-slot]:not([hidden]) .model-catalog-heading) > nav[data-icon-tabs] { max-width: calc(100% - 72px); }
.model-inline-heading { position: relative; display: grid; align-items: center; min-height: 28px; pointer-events: none; }
.model-inline-heading[hidden] { display: none; }
.model-heading-portal { position: absolute; inset: 12px 0 0; overflow: hidden; pointer-events: none; }
.model-heading-portal .model-inline-heading { position: absolute; top: 0; height: 100%; }
.model-inline-heading .model-choices { display: grid; gap: 4px; align-items: center; text-align: center; grid-column: 2; opacity: .65; }
.model-inline-heading [data-reasoning-label] { white-space: nowrap; }
.model-inline-heading .model-persistent-heading { display: inline-block; vertical-align: middle; }
.model-inline-heading .model-persistent-heading svg { display: block; width: 18px; height: 18px; }
.model-ultra-heading { display: grid; place-items: center; min-height: 28px; pointer-events: auto; }
.model-ultra-heading:focus-visible { outline: 1px solid currentColor; outline-offset: -1px; border-radius: 6px; }
.model-ultra-tooltip {
  position: fixed;
  inset: auto;
  margin: 0;
  box-sizing: border-box;
  width: max-content;
  max-width: min(240px, calc(100vw - 12px));
  padding: 6px 8px;
  border: 1px solid var(--line);
  border-radius: 8px;
  background: var(--paper);
  color: var(--ink);
  font: inherit;
  font-size: .9em;
  line-height: 1.4;
  text-align: start;
  white-space: normal;
  pointer-events: auto;
}
.model-inline-heading .model-fast { position: absolute; top: 50%; transform: translateY(-50%); pointer-events: auto; display: grid; place-items: center; width: 28px; height: 28px; min-width: 28px; min-height: 28px; padding: 5px; border: 0; border-radius: 6px; background: transparent; color: inherit; opacity: 1; cursor: pointer; }
.model-inline-heading .model-fast:disabled { opacity: .45; cursor: default; }
.model-inline-heading .model-fast[data-phase='charging'], .model-inline-heading .model-fast[data-phase='charged'], .model-inline-heading .model-fast[data-phase='striking'] { opacity: 1; }
.model-inline-heading .model-fast:hover:not(:disabled) { background: color-mix(in srgb, currentColor 8%, transparent); }
.model-inline-heading .model-fast:focus-visible { outline: 1px solid currentColor; outline-offset: 1px; }
.model-inline-heading .model-fast > span { grid-area: 1 / 1; display: block; width: 18px; height: 18px; }
.model-inline-heading .model-fast svg { display: block; width: 18px; height: 18px; }
.model-catalog-heading { position: absolute; top: 0; height: 100%; display: flex; align-items: center; pointer-events: none; }
.model-catalog-heading .model-picker-actions { display: flex; align-items: center; gap: 4px; margin: 0; width: 100%; }
.model-catalog-title { pointer-events: auto; flex: 1; min-width: 0; margin: 0 auto 0 var(--model-catalog-label-left, 0px); max-width: var(--model-catalog-label-width, none); font: inherit; opacity: .65; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.model-catalog-heading .model-icon-button { display: grid; place-items: center; width: 28px; height: 28px; flex-shrink: 0; padding: 5px; border: 0; border-radius: 6px; color: inherit; opacity: 1; background: transparent; cursor: pointer; pointer-events: auto; }
.model-catalog-heading .model-icon-button svg { display: block; width: 18px; height: 18px; }
.model-catalog-heading .model-icon-button:hover { background: color-mix(in srgb, currentColor 8%, transparent); }
.model-catalog-heading .model-icon-button:disabled { opacity: .45; cursor: default; }
.model-fast-fill { clip-path: inset(100% 0 0); }
.model-fast[data-filled='true'] .model-fast-fill { clip-path: inset(0); }
`;
export function ModelHeading({
  actions,
  matrix,
  headings,
  nameWidth,
  widths,
  hidden,
  children,
  catalogActions,
}: {
  actions?: HTMLElement;
  matrix: RefObject<HTMLDivElement | null>;
  headings: RefObject<HTMLDivElement | null>;
  nameWidth: number;
  widths: number[];
  hidden: boolean;
  children: ReactNode;
  catalogActions?: ReactNode;
}) {
  const catalog = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    if (!actions) return;
    actions.dataset.modelHeadingSlot = '';
    const node = matrix.current;
    const row = headings.current;
    if (!node || !row) return;
    let host: HTMLElement | null = null;
    const cleanHost = () => {
      host?.classList.remove('model-heading-host');
      host?.style.removeProperty('--model-title-space');
    };
    const measure = () => {
      const nextHost = actions.closest<HTMLElement>('header, .csw-feature-pane-head');
      if (nextHost !== host) {
        cleanHost();
        host = nextHost;
      }
      if (!host || !node.offsetWidth) return;
      host.classList.add('model-heading-host');
      const rect = node.getBoundingClientRect(),
        head = host.getBoundingClientRect();
      const scale = rect.width / node.offsetWidth || 1;
      const left = (rect.left - head.left) / scale - node.scrollLeft;
      const width = Math.max(
        node.clientWidth,
        nameWidth + 16 + widths.reduce((a, b) => a + b, 0) + (widths.length - 1) * 4,
      );
      row.style.left = `${left}px`;
      row.style.width = `${width}px`;
      const computed = getComputedStyle(node);
      row.style.font = computed.font;
      row.style.color = computed.color;
      if (catalog.current) {
        catalog.current.style.left = `${(rect.left - head.left) / scale}px`;
        catalog.current.style.right = `${Math.max(0, (head.right - rect.right) / scale)}px`;
        catalog.current.style.font = computed.font;
        catalog.current.style.color = computed.color;
        const tabs = host.querySelectorAll<HTMLElement>('nav > button');
        const modelTab = host.querySelector<HTMLElement>(
          'nav > button:is([aria-pressed="true"], [data-pane-tab="model"])',
        );
        const iconTabs = host.querySelector('nav[data-icon-tabs]');
        const iconsRight = iconTabs
          ? Math.max(rect.left, ...Array.from(tabs, (tab) => tab.getBoundingClientRect().right))
          : null;
        const tab = tabs.length > 1 ? modelTab?.getBoundingClientRect() : null;
        catalog.current.style.setProperty(
          '--model-catalog-label-left',
          `${iconsRight !== null ? (iconsRight - rect.left) / scale + 8 : tab ? Math.max(0, (tab.left - rect.left) / scale) : 0}px`,
        );
        catalog.current.style.setProperty(
          '--model-catalog-label-width',
          !iconTabs && tab ? `${tab.width / scale}px` : 'none',
        );
      }
      host.style.setProperty('--model-title-space', `${Math.max(0, left + nameWidth - 20)}px`);
    };
    const observer = new ResizeObserver(measure);
    observer.observe(node);
    observer.observe(actions);
    const theme = new MutationObserver(measure);
    const view = node.closest('.feature-view');
    if (view) theme.observe(view, { attributes: true, attributeFilter: ['style'] });
    node.addEventListener('scroll', measure);
    const raf = requestAnimationFrame(measure);
    measure();
    const nav = actions.closest('header, .csw-feature-pane-head')?.querySelector('nav');
    if (nav) observer.observe(nav);
    return () => {
      cancelAnimationFrame(raf);
      observer.disconnect();
      theme.disconnect();
      node.removeEventListener('scroll', measure);
      cleanHost();
      delete actions.dataset.modelHeadingSlot;
    };
  }, [actions, matrix, headings, nameWidth, widths.join('|'), hidden]);
  const row = (
    <>
      <style>{styles}</style>
      <div
        ref={headings}
        className="model-inline-heading model-matrix-head"
        hidden={hidden}
        style={{ gridTemplateColumns: `${nameWidth}px minmax(0, 1fr)`, columnGap: 16 }}
      >
        {children}
      </div>
    </>
  );
  return actions
    ? createPortal(
        <div className="model-heading-portal">
          {row}
          {catalogActions && (
            <div className="model-catalog-heading" ref={catalog}>
              {catalogActions}
            </div>
          )}
        </div>,
        actions,
      )
    : row;
}

function trackEdgeUltraHover(
  label: HTMLSpanElement,
  tooltip: HTMLSpanElement,
  enter: () => void,
  leave: () => void,
  signal: AbortSignal,
) {
  const scroll = label.closest('.model-scroll');
  if (!scroll || !label.ownerDocument.getElementById('edge-panel') || !window.ipc) return;
  let lastReport = '';
  function report(regions: (number[] | null)[]) {
    const message = JSON.stringify({ action: 'ultra-hover-regions', regions });
    if (message === lastReport) return;
    lastReport = message;
    window.ipc?.postMessage(message);
  }
  const measure = () => {
    const header = label.getBoundingClientRect();
    const clip = scroll.getBoundingClientRect();
    const x = Math.max(header.left, clip.left);
    const y = Math.max(header.top, clip.top);
    const width = Math.min(header.right, clip.right) - x;
    const height = Math.min(header.bottom, clip.bottom) - y;
    const note = tooltip.getBoundingClientRect();
    report([
      width > 0 && height > 0 ? [x, y, width, height] : null,
      note.width && note.height ? [note.x, note.y, note.width, note.height] : null,
    ]);
  };
  let hovering = false;
  window.addEventListener(
    'edge-pointer',
    (event) => {
      const over = (event as CustomEvent).detail?.ultraHover === true;
      if (hovering === over) return;
      hovering = over;
      if (over) enter();
      else leave();
    },
    { signal },
  );
  scroll.addEventListener('scroll', measure, { signal });
  window.addEventListener('edge-native', measure, { signal });
  const resize = new ResizeObserver(measure);
  resize.observe(label);
  resize.observe(scroll);
  resize.observe(tooltip);
  measure();
  return () => {
    resize.disconnect();
    report([]);
  };
}

export function UltraHeading({ active }: { active: boolean }) {
  const id = useId();
  const anchor = useRef<HTMLSpanElement>(null);
  const tooltip = useRef<HTMLSpanElement>(null);
  const timer = useRef(0);
  const lastClosed = useRef(-Infinity);
  const close = useCallback(() => {
    window.clearTimeout(timer.current);
    timer.current = 0;
    const note = tooltip.current;
    if (note?.matches(':popover-open')) {
      note.hidePopover();
      lastClosed.current = performance.now();
    }
  }, []);

  const show = useCallback(() => {
    const label = anchor.current;
    const note = tooltip.current;
    if (!active || !label?.getClientRects().length || !note || note.matches(':popover-open'))
      return;
    note.showPopover();
    const rect = label.getBoundingClientRect();
    const { width, height } = note.getBoundingClientRect();
    const margin = 6;
    const center = rect.left + (rect.width - width) / 2;
    const below = rect.bottom + height <= window.innerHeight - margin;
    note.style.left = `${Math.max(margin, Math.min(center, window.innerWidth - width - margin))}px`;
    note.style.top = `${Math.max(margin, below ? rect.bottom : rect.top - height)}px`;
  }, [active]);

  const hover = useCallback(() => {
    if (!active || timer.current || tooltip.current?.matches(':popover-open')) return;
    if (performance.now() - lastClosed.current < 300) show();
    else
      timer.current = window.setTimeout(() => {
        timer.current = 0;
        show();
      }, 150);
  }, [active, show]);

  useLayoutEffect(() => {
    const label = anchor.current;
    const note = tooltip.current;
    if (!active || !label || !note) return;
    const listeners = new AbortController();
    const { signal } = listeners;
    const doc = label.ownerDocument;
    doc.addEventListener(
      'keydown',
      (event) => {
        if (event.key !== 'Escape' || !tooltip.current?.matches(':popover-open')) return;
        event.preventDefault();
        event.stopPropagation();
        close();
      },
      { capture: true, signal },
    );
    const scrollOptions = { capture: true, signal };
    label.getRootNode().addEventListener('scroll', close, scrollOptions);
    doc.addEventListener('scroll', close, scrollOptions);
    window.addEventListener('resize', close, { signal });
    window.addEventListener('blur', close, { signal });
    const stopEdgeHover = trackEdgeUltraHover(
      label,
      note,
      hover,
      () => {
        if (!label.matches(':focus-visible')) close();
      },
      signal,
    );
    return () => {
      listeners.abort();
      close();
      stopEdgeHover?.();
    };
  }, [active, close, hover]);

  return (
    <span
      className="model-ultra-heading"
      ref={anchor}
      tabIndex={active ? 0 : -1}
      aria-describedby={id}
      onPointerEnter={(event) => {
        if (event.pointerType !== 'touch') hover();
      }}
      onPointerLeave={(event) => {
        if (!event.currentTarget.matches(':focus-visible')) close();
      }}
      onFocus={show}
      onBlur={close}
    >
      <span data-reasoning-label>Ultra</span>
      <span className="model-ultra-tooltip" ref={tooltip} id={id} role="tooltip" popover="manual">
        {tr('在支持的聊天中，Codex 可按需将部分任务交给子 Agent。实际思考深度由模型配置决定。')}
      </span>
    </span>
  );
}
