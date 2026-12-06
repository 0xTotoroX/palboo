/* [INPUT]: Apple group choices and the current view selection.
 * [OUTPUT]: Workbench group switcher with pointer and keyboard navigation.
 * [POS]: Task checklist header. See board/AGENTS.md. */
import { useEffect, useId, useLayoutEffect, useRef, useState, type KeyboardEvent } from 'react';
import { Icon } from '../../shared/icons/react';
import type { composerDrag } from '../../shared/composer-drag';
import { tr } from '../../shared/i18n.js';

export function GroupMenu({
  groups,
  drag,
  value,
  disabled,
  change,
}: {
  drag: ReturnType<typeof composerDrag>;
  groups: { key: string; label: string }[];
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
    if (disabled) setOpen(false);
    else if (open)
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
