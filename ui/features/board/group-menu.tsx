/* [INPUT]: Apple group choices and the current view selection.
 * [OUTPUT]: Workbench group switcher with pointer and keyboard navigation.
 * [POS]: Task checklist header. See board/AGENTS.md. */
import { useEffect, useId, useLayoutEffect, useRef, useState, type KeyboardEvent } from 'react';
import { Icon } from '../../shared/icons/react';
import type { composerDrag } from '../../shared/composer-drag';
import { tr } from '../../shared/i18n.js';

// DOM rectangles include the host's CSS zoom. Fixed popover offsets use local CSS pixels.
export function positionBoardMenu(
  popup: HTMLElement,
  anchor: HTMLElement,
  container?: HTMLElement | null,
) {
  const view = anchor.ownerDocument.defaultView!;
  const zoom = popup.currentCSSZoom || popup.getBoundingClientRect().width / popup.offsetWidth || 1;
  const rect = anchor.getBoundingClientRect();
  const gutter = 6;
  const width = view.innerWidth / zoom;
  const height = view.innerHeight / zoom;
  const availableWidth = container ? container.getBoundingClientRect().width / zoom : width;
  popup.style.maxWidth = `${Math.min(availableWidth, width - gutter * 2)}px`;
  const spaceBelow = height - rect.bottom / zoom - gutter * 2;
  const spaceAbove = rect.top / zoom - gutter * 2;
  const above = popup.scrollHeight > spaceBelow && spaceAbove > spaceBelow;
  const availableHeight = above ? spaceAbove : spaceBelow;
  popup.style.maxHeight = `${Math.min(availableHeight, 352)}px`;
  const left = Math.min(rect.left / zoom, width - popup.offsetWidth - gutter);
  popup.style.left = `${Math.max(gutter, left)}px`;
  popup.style.top = `${above ? rect.top / zoom - popup.offsetHeight - gutter : rect.bottom / zoom + gutter}px`;
}

export function GroupMenu({
  groups,
  bindings,
  drag,
  value,
  disabled,
  change,
}: {
  drag: ReturnType<typeof composerDrag>;
  groups: { key: string; label: string }[];
  bindings: React.HTMLAttributes<HTMLButtonElement>;
  value: string;
  disabled: boolean;
  change: (key: string) => void;
}) {
  const id = useId();
  const root = useRef<HTMLDivElement>(null);
  const trigger = useRef<HTMLButtonElement>(null);
  const menu = useRef<HTMLDivElement>(null);
  const closingEscape = useRef(false);
  const [open, setOpen] = useState(false);
  const label = groups.find((group) => group.key === value)?.label;
  function close() {
    setOpen(false);
    trigger.current?.focus({ preventScroll: true });
  }

  useLayoutEffect(() => {
    if (disabled) {
      setOpen(false);
      return;
    }
    const popup = menu.current;
    const anchor = trigger.current;
    const view = anchor?.ownerDocument.defaultView;
    if (!open || !popup || !anchor || !view) return;
    const position = () => positionBoardMenu(popup, anchor, root.current);
    popup.showPopover();
    position();
    const observer = new IntersectionObserver(([entry]) => {
      if (!entry.isIntersecting) setOpen(false);
    });
    observer.observe(anchor);
    const scope = anchor.getRootNode();
    view.addEventListener('resize', position);
    view.addEventListener('scroll', position, true);
    if (scope instanceof ShadowRoot) scope.addEventListener('scroll', position, true);
    return () => {
      observer.disconnect();
      view.removeEventListener('resize', position);
      view.removeEventListener('scroll', position, true);
      if (scope instanceof ShadowRoot) scope.removeEventListener('scroll', position, true);
      if (popup.matches(':popover-open')) popup.hidePopover();
    };
  }, [open, disabled]);

  useLayoutEffect(() => {
    if (open && !disabled)
      menu.current
        ?.querySelector<HTMLButtonElement>('[aria-checked="true"]')
        ?.focus({ preventScroll: true });
  }, [open, disabled, value]);

  useEffect(() => {
    const control = root.current;
    if (!open || !control) return;
    const outside = (e: PointerEvent) => {
      if (!e.composedPath().includes(control)) setOpen(false);
    };
    const doc = control.ownerDocument;
    doc.addEventListener('pointerdown', outside, true);
    return () => doc.removeEventListener('pointerdown', outside, true);
  }, [open]);

  useEffect(() => {
    const control = root.current;
    const view = control?.ownerDocument.defaultView;
    if (!view || !control) return;
    // Keep both halves of a menu dismissal local, even when the host moves focus between them.
    let returnFrame = 0;
    const release = () => {
      if (returnFrame) view.cancelAnimationFrame(returnFrame);
      returnFrame = 0;
      closingEscape.current = false;
    };
    const escape = (event: globalThis.KeyboardEvent) => {
      if (!menu.current && !closingEscape.current && !returnFrame) return;
      if (event.key !== 'Escape') {
        release();
        return;
      }
      const finishing = event.type === 'keyup' && closingEscape.current;
      if (!finishing && !(menu.current && event.composedPath().includes(control))) return;
      event.preventDefault();
      event.stopImmediatePropagation();
      closingEscape.current = event.type === 'keydown';
      close();
      if (!closingEscape.current) {
        // ChatGPT can focus its editor from ResizeObserver after the closing layout.
        returnFrame = view.requestAnimationFrame(() => {
          returnFrame = view.requestAnimationFrame(() => {
            returnFrame = 0;
            if (control.ownerDocument.activeElement?.matches('[contenteditable="true"]'))
              trigger.current?.focus({ preventScroll: true });
          });
        });
      }
    };
    view.addEventListener('keydown', escape, true);
    view.addEventListener('keyup', escape, true);
    view.addEventListener('pointerdown', release, true);
    view.addEventListener('blur', release);
    return () => {
      release();
      view.removeEventListener('keydown', escape, true);
      view.removeEventListener('keyup', escape, true);
      view.removeEventListener('pointerdown', release, true);
      view.removeEventListener('blur', release);
    };
  }, []);

  function navigate(e: KeyboardEvent<HTMLDivElement>) {
    if (e.key === 'Tab') {
      close();
      return;
    }
    const items = Array.from(e.currentTarget.querySelectorAll('button'));
    const index = items.indexOf(e.target as HTMLButtonElement);
    let next: HTMLButtonElement | undefined;
    switch (e.key) {
      case 'ArrowDown':
        next = items[(index + 1) % items.length];
        break;
      case 'ArrowUp':
        next = items[(index - 1 + items.length) % items.length];
        break;
      case 'Home':
        next = items[0];
        break;
      case 'End':
        next = items.at(-1);
        break;
      default:
        if (e.key.length !== 1 || e.key === ' ' || e.altKey || e.ctrlKey || e.metaKey) return;
        next = [...items.slice(index + 1), ...items.slice(0, index + 1)].find((item) =>
          item.textContent?.toLocaleLowerCase().startsWith(e.key.toLocaleLowerCase()),
        );
        if (!next) return;
    }
    next?.focus();
    e.preventDefault();
    e.stopPropagation();
  }

  return (
    <div
      className="board-group-control"
      ref={root}
      onBlur={(e) => {
        if (!e.currentTarget.contains(e.relatedTarget)) setOpen(false);
      }}
    >
      <button
        type="button"
        className="board-group-trigger"
        {...drag}
        {...bindings}
        ref={trigger}
        value={value}
        title={tr('切换群组')}
        aria-label={tr('切换群组') + ' · ' + label}
        aria-haspopup="menu"
        aria-controls={open ? id : undefined}
        aria-expanded={open}
        disabled={disabled}
        onClick={() => setOpen(!open)}
        onKeyDown={(e) => {
          closingEscape.current = false;
          bindings.onKeyDown?.(e);
          if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
            e.preventDefault();
            e.stopPropagation();
            setOpen(true);
          }
        }}
      >
        <span>{label}</span>
        <Icon name="chevron-down" />
      </button>
      {open && (
        <div
          className="board-group-menu"
          id={id}
          ref={menu}
          role="menu"
          popover="manual"
          aria-label={tr('切换群组')}
          onKeyDown={navigate}
        >
          {groups.map((group) => (
            <button
              key={group.key}
              type="button"
              role="menuitemradio"
              tabIndex={-1}
              aria-checked={value === group.key}
              onClick={() => {
                close();
                change(group.key);
              }}
            >
              <span>{group.label}</span>
              {value === group.key && <Icon name="check" />}
            </button>
          ))}
        </div>
      )}
    </div>
  );
}
