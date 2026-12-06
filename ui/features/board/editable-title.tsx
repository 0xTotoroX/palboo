/* [INPUT]: Original title, guarded save command and actions for a checklist heading or task.
 * [OUTPUT]: Inline editing and a keyboard-accessible context menu above scrolled lists.
 * [POS]: Shared checklist control. See board/AGENTS.md. */
import { useLayoutEffect, useRef, useState, type ReactNode, type HTMLAttributes } from 'react';
import { tr } from '../../shared/i18n.js';

type Save = (title: string) => Promise<unknown>;
type MenuAction = { label: string; run: (origin: HTMLButtonElement) => void };
type Editor = { value: string; save: Save; label: string };

export function EditableTitle({
  title,
  rename,
  create,
  actions = [],
  children,
}: {
  title: string;
  rename?: Save;
  create?: () => Save;
  actions?: MenuAction[];
  children: (bindings: HTMLAttributes<HTMLButtonElement>, start?: () => void) => ReactNode;
}) {
  const [editor, setEditor] = useState<Editor | null>(null);
  const [origin, setOrigin] = useState<HTMLButtonElement | null>(null);
  const popup = useRef<HTMLDivElement>(null);
  const input = useRef<HTMLInputElement>(null);
  // The title and write callback stay paired with the snapshot that opened the editor.
  const pending = useRef(false);
  const composing = useRef(false);
  const restore = useRef(false);
  const trigger = useRef<HTMLButtonElement | null>(null);
  const start = rename
    ? () => setEditor({ value: title, save: rename, label: tr('重命名') })
    : undefined;
  const choices: MenuAction[] = [];
  if (start) choices.push({ label: tr('重命名'), run: start });
  if (create)
    choices.push({
      label: tr('新建列表'),
      run: () => setEditor({ value: '', save: create(), label: tr('新建列表') }),
    });
  choices.push(...actions);
  useLayoutEffect(() => {
    if (editor) {
      input.current?.focus();
      input.current?.select();
    } else if (restore.current) {
      restore.current = false;
      trigger.current?.focus({ preventScroll: true });
    }
  }, [editor]);
  useLayoutEffect(() => {
    const menu = popup.current;
    if (!menu || !origin) return;
    const view = origin.ownerDocument.defaultView!;
    const close = () => setOrigin(null);
    menu.showPopover();
    const rect = origin.getBoundingClientRect();
    const fits = rect.bottom + menu.offsetHeight + 6 <= view.innerHeight;
    menu.style.left =
      Math.max(4, Math.min(rect.left, view.innerWidth - menu.offsetWidth - 4)) + 'px';
    menu.style.top = Math.max(4, fits ? rect.bottom : rect.top - menu.offsetHeight) + 'px';
    menu.querySelector('button')?.focus({ preventScroll: true });
    view.addEventListener('resize', close);
    const root = origin.getRootNode();
    const scroll = (e: Event) => {
      if (e.target !== menu && !menu.contains(e.target as Node)) close();
    };
    const outside = (event: PointerEvent) => {
      if (!event.composedPath().includes(menu)) close();
    };
    view.addEventListener('pointerdown', outside, true);
    root.addEventListener('scroll', scroll, true);
    return () => {
      view.removeEventListener('resize', close);
      view.removeEventListener('pointerdown', outside, true);
      root.removeEventListener('scroll', scroll, true);
      if (menu.matches(':popover-open')) menu.hidePopover();
    };
  }, [origin]);
  async function commit(returnFocus: boolean) {
    if (!editor || pending.current || composing.current) return;
    const value = input.current?.value.trim();
    if (!value || value === editor.value) {
      restore.current = returnFocus;
      setEditor(null);
      return;
    }
    pending.current = true;
    const field = input.current!;
    field.readOnly = true;
    const result = await editor.save(value);
    pending.current = false;
    field.readOnly = false;
    if (result) {
      restore.current = returnFocus && field.matches(':focus');
      setEditor(null);
    } else if (returnFocus) field.focus();
  }
  function open(event: React.SyntheticEvent<HTMLButtonElement>) {
    if (!choices.length) return;
    event.preventDefault();
    event.stopPropagation();
    setOrigin(event.currentTarget);
  }
  return (
    <>
      {children(
        {
          hidden: !!editor,
          onContextMenu: open,
          onKeyDown: (e) => {
            if (e.key === 'ContextMenu' || (e.shiftKey && e.key === 'F10')) open(e);
          },
          onClickCapture: (e) => {
            trigger.current = e.currentTarget;
          },
        },
        start,
      )}
      {editor && (
        <input
          ref={input}
          className="board-title-editor"
          data-editing="true"
          defaultValue={editor.value}
          aria-label={editor.label}
          placeholder={editor.label}
          onCompositionStart={() => {
            composing.current = true;
          }}
          onCompositionEnd={() => {
            composing.current = false;
            if (!input.current?.matches(':focus')) void commit(false);
          }}
          onBlur={() => void commit(false)}
          onKeyDown={(event) => {
            event.stopPropagation();
            if (event.nativeEvent.isComposing || composing.current || pending.current) return;
            if (event.key === 'Enter') {
              event.preventDefault();
              void commit(true);
            }
            if (event.key === 'Escape') {
              event.preventDefault();
              restore.current = true;
              setEditor(null);
            }
          }}
        />
      )}
      {origin && (
        <div
          className="board-group-menu board-context-menu"
          role="menu"
          popover="manual"
          ref={popup}
          onKeyDown={(e) => {
            e.stopPropagation();
            if (e.key === 'Escape') {
              e.preventDefault();
              setOrigin(null);
              origin.focus();
              return;
            }
            if (e.key === 'Tab') {
              setOrigin(null);
              return;
            }
            if (e.key === 'ArrowUp' || e.key === 'ArrowDown') {
              e.preventDefault();
              const buttons = Array.from(e.currentTarget.querySelectorAll('button'));
              const i = buttons.indexOf(e.target as HTMLButtonElement);
              buttons[
                (i + (e.key === 'ArrowUp' ? -1 : 1) + buttons.length) % buttons.length
              ]?.focus();
            }
          }}
        >
          {choices.map((item) => (
            <button
              key={item.label}
              type="button"
              role="menuitem"
              onClick={() => {
                setOrigin(null);
                origin.focus({ preventScroll: true });
                trigger.current = origin;
                item.run(origin);
              }}
            >
              {item.label}
            </button>
          ))}
        </div>
      )}
    </>
  );
}
