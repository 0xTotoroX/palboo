/* [INPUT]: Original title, guarded save command and actions for a checklist heading or task.
 * [OUTPUT]: Inline editing and Tab changes share the opening snapshot. Double click opens a branch or task.
 * [POS]: Shared checklist control. See board/AGENTS.md. */
import { useLayoutEffect, useRef, useState, type ReactNode, type HTMLAttributes } from 'react';
import { tr } from '../../shared/i18n.js';
import { usePastedImages } from './pasted-images';
import { Icon } from '../../shared/icons/react';

type Save = (title: string, pastedImages?: string[]) => Promise<unknown>;
type ChangeLevel = (title: string) => Promise<boolean | undefined>;
type Editor = {
  value: string;
  save: Save;
  label: string;
  indent?: ChangeLevel;
  outdent?: ChangeLevel;
};

export function EditableTitle({
  title,
  branch,
  pasteImages,
  indent,
  outdent,
  rename,
  create,
  focus,
  children,
}: {
  title: string;
  branch?: boolean;
  pasteImages?: boolean;
  indent?: ChangeLevel;
  outdent?: ChangeLevel;
  rename?: Save;
  create?: () => Save;
  focus?: () => void;
  children: (bindings: HTMLAttributes<HTMLButtonElement>, start?: () => void) => ReactNode;
}) {
  const [editor, setEditor] = useState<Editor | null>(null);
  const [creating, setCreating] = useState<Save | null>(null);
  const pictures = usePastedImages('title', pasteImages);
  const input = useRef<HTMLTextAreaElement>(null);
  // The title and write callback stay paired with the snapshot that opened the editor.
  const pending = useRef(false);
  const composing = useRef(false);
  const failedValue = useRef<string | null>(null);
  const restore = useRef(false);
  const trigger = useRef<HTMLButtonElement | null>(null);
  const start = rename
    ? () => setEditor({ value: title, save: rename, label: tr('重命名'), indent, outdent })
    : undefined;
  const editHint = start
    ? !focus
      ? tr('单击编辑')
      : branch
        ? tr('单击编辑，双击进入')
        : tr('单击编辑，双击查看详情')
    : undefined;
  const createLabel = tr('新建列表');
  function beginCreate(origin: HTMLButtonElement) {
    if (!create || pending.current) return;
    trigger.current = origin;
    setCreating(() => create());
  }
  // A second click may land on the editor that replaced the title after the first.
  const click = useRef<{ time: number; x: number; y: number; offset?: number } | null>(null);
  useLayoutEffect(() => {
    if (editor) {
      failedValue.current = null;
      if (input.current && trigger.current?.dataset.originalHeight)
        input.current.style.minHeight = trigger.current.dataset.originalHeight + 'px';
      input.current?.focus();
      const pos = click.current?.offset;
      if (pos == null) input.current?.select();
      else input.current?.setSelectionRange(pos, pos);
    } else if (restore.current) {
      restore.current = false;
      trigger.current?.focus({ preventScroll: true });
    }
  }, [editor]);
  async function commit(returnFocus: boolean) {
    if (!editor || pending.current || composing.current) return;
    const value = input.current?.value.trim();
    if (!returnFocus && value === failedValue.current) return;
    if (!value && pictures.hasImages) return;
    if (!value || (value === editor.value && !pictures.hasImages)) {
      pictures.clear();
      restore.current = returnFocus;
      setEditor(null);
      return;
    }
    pending.current = true;
    const field = input.current!;
    field.readOnly = true;
    const result = await pictures.submit((images) => editor.save(value, images));
    pending.current = false;
    field.readOnly = false;
    if (result) {
      restore.current = returnFocus && field.matches(':focus');
      setEditor(null);
    } else {
      failedValue.current = value;
      if (returnFocus) field.focus();
    }
  }
  return (
    <>
      {children(
        {
          hidden: !!editor,
          title: editHint,
          'aria-description': editHint,
          onContextMenu: start
            ? (event) => {
                event.preventDefault();
                trigger.current = event.currentTarget;
                click.current = null;
                start();
              }
            : undefined,
          onClick: (event) => {
            if (event.shiftKey || event.metaKey || event.ctrlKey || event.detail > 1) return;
            if (start) start();
            else if (!event.detail) focus?.();
          },
          onDoubleClick: focus
            ? (event) => {
                if (!event.shiftKey && !event.metaKey && !event.ctrlKey) focus();
              }
            : undefined,
          onKeyDown: (e) => {
            if (focus && e.key === 'Enter' && (e.metaKey || e.ctrlKey)) {
              e.preventDefault();
              focus();
            }
          },
          onClickCapture: (e) => {
            const button = e.currentTarget;
            trigger.current = button;
            click.current = null;
            if (!e.detail || !start || e.shiftKey || e.metaKey || e.ctrlKey) return;
            button.dataset.originalHeight = String(button.offsetHeight);
            const host = button.getRootNode();
            const caret = button.ownerDocument.caretPositionFromPoint?.(
              e.clientX,
              e.clientY,
              host instanceof ShadowRoot ? { shadowRoots: [host] } : undefined,
            );
            const range = button.ownerDocument.caretRangeFromPoint?.(e.clientX, e.clientY);
            const offset =
              caret &&
              button.contains(caret.offsetNode) &&
              caret.offsetNode.nodeType === Node.TEXT_NODE
                ? caret.offset
                : range &&
                    button.contains(range.startContainer) &&
                    range.startContainer.nodeType === Node.TEXT_NODE
                  ? range.startOffset
                  : title.length;
            click.current = { time: e.timeStamp, x: e.clientX, y: e.clientY, offset };
          },
        },
        start,
      )}
      {editor && (
        <textarea
          rows={1}
          ref={input}
          className="board-title-editor"
          data-editing="true"
          defaultValue={editor.value}
          onMouseDown={(event) => {
            const first = click.current;
            click.current = null;
            if (
              !focus ||
              !first ||
              event.button !== 0 ||
              event.timeStamp - first.time > 400 ||
              Math.hypot(event.clientX - first.x, event.clientY - first.y) > 5 ||
              event.currentTarget.value !== editor.value ||
              pictures.hasImages
            )
              return;
            event.preventDefault();
            setEditor(null);
            focus();
          }}
          onInput={(event) => {
            click.current = null;
            if (/[\r\n]/.test(event.currentTarget.value))
              event.currentTarget.value = event.currentTarget.value.replace(/[\r\n]+/g, ' ');
          }}
          onPaste={pictures.paste}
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
            const move = event.shiftKey ? editor.outdent : editor.indent;
            if (event.key === 'Tab' && move && !event.altKey && !event.metaKey && !event.ctrlKey) {
              event.preventDefault();
              const field = event.currentTarget;
              const title = field.value.trim();
              if (!title || pictures.hasImages || pictures.loading) return;
              pending.current = true;
              field.readOnly = true;
              void move(title).then((ok) => {
                pending.current = false;
                field.readOnly = false;
                if (ok) {
                  restore.current = true;
                  setEditor(null);
                } else if (field.isConnected) field.focus();
              });
              return;
            }
            if (event.key === 'Enter') {
              event.preventDefault();
              void commit(true);
            }
            if (event.key === 'Escape') {
              event.preventDefault();
              restore.current = true;
              pictures.clear();
              setEditor(null);
            }
          }}
        />
      )}
      {editor && pictures.tray}
      {create && !editor && (
        <button
          type="button"
          className="board-catalog-add"
          title={createLabel}
          aria-label={tr('新建列表：{{title}}', { title })}
          aria-expanded={!!creating}
          onMouseDown={(e) => {
            if (creating) e.preventDefault();
          }}
          onClick={(e) => (creating ? setCreating(null) : beginCreate(e.currentTarget))}
        >
          <Icon name="plus" />
        </button>
      )}
      {creating && (
        <CatalogName
          label={createLabel}
          save={creating}
          close={(restore) => {
            setCreating(null);
            if (restore) trigger.current?.focus({ preventScroll: true });
          }}
        />
      )}
    </>
  );
}

function CatalogName({
  label,
  save,
  close,
}: {
  label: string;
  save: Save;
  close: (restore: boolean) => void;
}) {
  const [value, setValue] = useState('');
  const [saving, setSaving] = useState(false);
  const composing = useRef(false);
  const input = useRef<HTMLInputElement>(null);
  return (
    <form
      className="board-catalog-editor"
      onSubmit={async (event) => {
        event.preventDefault();
        const title = value.trim();
        if (!title || saving || composing.current) return;
        setSaving(true);
        const ok = await save(title);
        if (ok) close(false);
        else {
          setSaving(false);
          input.current?.focus();
        }
      }}
    >
      <input
        ref={input}
        autoFocus
        maxLength={100}
        value={value}
        readOnly={saving}
        data-editing="true"
        placeholder={label}
        aria-label={label}
        onChange={(event) => setValue(event.target.value)}
        onCompositionStart={() => (composing.current = true)}
        onCompositionEnd={() => (composing.current = false)}
        onKeyDown={(event) => {
          event.stopPropagation();
          if (
            composing.current ||
            event.nativeEvent.isComposing ||
            event.nativeEvent.keyCode === 229
          ) {
            if (event.key === 'Enter') event.preventDefault();
            return;
          }
          if (event.key === 'Escape' && !saving) {
            event.preventDefault();
            close(true);
          }
        }}
        onBlur={(event) => {
          if (
            !value.trim() &&
            !composing.current &&
            !event.currentTarget.form?.contains(event.relatedTarget)
          )
            close(false);
        }}
      />
      <button
        type="submit"
        disabled={saving || !value.trim()}
        aria-label={tr('保存')}
        title={tr('保存')}
      >
        <Icon name="check" />
      </button>
      <button
        type="button"
        disabled={saving}
        aria-label={tr('取消')}
        title={tr('取消')}
        onClick={() => close(true)}
      >
        <Icon name="close" />
      </button>
    </form>
  );
}
