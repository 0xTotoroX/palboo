/* [INPUT]: Shared Palboo surface material, scoped task row or heading and explicit clipboard gestures.
 * [OUTPUT]: Local context menu, copy/cut/paste, duplicate, completion and history shortcuts.
 * [POS]: Board only. Native text editing and the chat composer retain their own shortcuts.
 * [PROTOCOL]: No clipboard reads until paste. A cut never removes an item before a verified move. */
import { useRef, useState, useLayoutEffect, type KeyboardEvent, type MouseEvent } from 'react';
import { tr } from '../../shared/i18n';
import { surfaceStyle } from '../../surfaces/theme/appearance';
import { emptyFields, type Task } from './api';
import {
  canPlace,
  destination,
  editable,
  location,
  relocation,
  type Store,
  type Destination,
  type Write,
} from './move';
import type { useBoardHistory } from './history';

type Entry = { label: string; shortcut?: string; disabled?: boolean; run: () => unknown };
type Context = { anchor: HTMLElement; x: number; y: number; revision: number };
type History = ReturnType<typeof useBoardHistory>;
const textInput = 'textarea,input,select,[contenteditable="true"]';
function taskAt(store: Store, el: Element) {
  const id = el.closest<HTMLElement>('[data-list-task]')?.dataset.listTask;
  return id ? store.tasks.find((t) => t.id === id) : undefined;
}
function clipboardText(task: Task) {
  return [task.fields.title, task.fields.notes].filter(Boolean).join('\n');
}

function Menu({ at, items, close }: { at: Context; items: Entry[]; close: () => void }) {
  const ref = useRef<HTMLDivElement>(null);
  // 只取现有网页磨砂的背景和滤镜，字体及语义色沿用清单。菜单没有独立的原生窗口。
  useLayoutEffect(() => {
    const el = ref.current!;
    const scheme = getComputedStyle(el).colorScheme;
    const material = surfaceStyle({
      theme: scheme === 'dark' || scheme === 'light' ? scheme : undefined,
      surface: { theme: 'frosted', liquidVariant: 'regular' },
    });
    el.style.setProperty(
      '--menu-background',
      typeof material.background === 'string' ? material.background : null,
    );
    el.style.setProperty('--menu-filter', material.backdropFilter ?? null);
  });
  useLayoutEffect(() => {
    const el = ref.current!;
    const doc = el.ownerDocument,
      win = doc.defaultView!;
    el.showPopover();
    const zoom = el.currentCSSZoom || 1;
    const bounds = el.getBoundingClientRect();
    el.style.left = Math.max(4, Math.min(at.x, win.innerWidth - bounds.width - 5) / zoom) + 'px';
    el.style.top = Math.max(4, Math.min(at.y, win.innerHeight - bounds.height - 5) / zoom) + 'px';
    el.querySelector('button:enabled')?.scrollIntoView({ block: 'nearest' });
    el.querySelector<HTMLButtonElement>('button:enabled')?.focus({ preventScroll: true });
    const dismiss = (e: Event) => {
      if (!e.composedPath().includes(el)) close();
    };
    doc.addEventListener('pointerdown', dismiss, true);
    doc.addEventListener('focusin', dismiss, true);
    win.addEventListener('blur', close);
    win.addEventListener('resize', close);
    return () => {
      doc.removeEventListener('pointerdown', dismiss, true);
      doc.removeEventListener('focusin', dismiss, true);
      win.removeEventListener('blur', close);
      win.removeEventListener('resize', close);
      if (el.matches(':popover-open')) el.hidePopover();
    };
  }, [at]);
  function exit() {
    close();
    if (at.anchor.isConnected) at.anchor.focus({ preventScroll: true });
  }
  return (
    <div
      className="task-actions-menu"
      ref={ref}
      role="menu"
      popover="manual"
      aria-label={tr('待办操作')}
      onContextMenu={(e) => e.preventDefault()}
      onKeyDown={(e) => {
        e.stopPropagation();
        if (e.key === 'Escape' || e.key === 'Tab') {
          e.preventDefault();
          exit();
          return;
        }
        if (!['ArrowUp', 'ArrowDown', 'Home', 'End'].includes(e.key)) return;
        e.preventDefault();
        const buttons = [...e.currentTarget.querySelectorAll<HTMLButtonElement>('button:enabled')];
        const i = buttons.indexOf(e.target as HTMLButtonElement);
        buttons[
          e.key === 'Home'
            ? 0
            : e.key === 'End'
              ? buttons.length - 1
              : (i + (e.key === 'ArrowDown' ? 1 : -1) + buttons.length) % buttons.length
        ]?.focus();
      }}
    >
      {items.map((item) => (
        <button
          type="button"
          key={item.label}
          role="menuitem"
          disabled={item.disabled}
          onClick={() => {
            exit();
            void item.run();
          }}
        >
          <span>{tr(item.label)}</span>
          {item.shortcut && <span aria-hidden="true">{item.shortcut}</span>}
        </button>
      ))}
    </div>
  );
}

export function useBoardActions(
  store: Store | undefined,
  disabled: boolean,
  history: boolean,
  searching: boolean,
  edits: History,
  warn: (text: string) => void,
  view: (t: Task) => void,
  changeLevel: (task: Task, parent: Task | null) => Promise<boolean>,
  expand: (id: string) => void,
) {
  const [menu, setMenu] = useState<Context | null>(null);
  const cut = useRef<{ task: Task; text: string; revision: number } | null>(null);
  const active = useRef(true);
  useLayoutEffect(() => {
    active.current = true;
    return () => {
      active.current = false;
      cut.current = null;
    };
  }, []);
  useLayoutEffect(() => {
    setMenu(null);
  }, [store?.revision, disabled, history, searching]);
  const write: Write = edits.command;
  const close = () => setMenu(null);
  function actions(at: Context) {
    if (!store || !at.anchor.isConnected || at.revision !== store.revision) return [];
    const s = store;
    const task = taskAt(s, at.anchor);
    const free = task && editable(s, task) && !history && !task.fields.completed;
    const dest = task ? location(s, task) : destination(s, at.anchor);
    const writable =
      dest &&
      !history &&
      !searching &&
      (!dest.listId || s.appleLists?.some((l) => l.id === dest.listId && l.writable));
    const items: Entry[] = [];
    const add = (label: string, run: Entry['run'], shortcut?: string, disabled = false) =>
      items.push({ label, run, shortcut, disabled });
    const row = at.anchor.closest('.task-list-row,.board-list-heading,.task-branch-heading');
    const title = row?.querySelector<HTMLButtonElement>(
      '.task-list-title,.board-list-name,.task-group-toggle',
    );
    if (free || (!task && title?.getAttribute('aria-description')))
      add('编辑', () => title?.click(), '↵');
    if (task) add('任务详情', () => view(task), '⌘↵');
    async function copy(task: Task, moving: boolean) {
      const text = clipboardText(task);
      cut.current = null;
      try {
        await navigator.clipboard.writeText(text);
        if (moving && active.current) cut.current = { task, text, revision: s.revision };
      } catch {
        warn('无法访问剪贴板，请在输入框中使用系统复制或粘贴。');
      }
    }
    if (task) {
      add('复制', () => copy(task, false), '⌘C');
      if (free && !searching) add('剪切', () => copy(task, true), '⌘X');
    }
    async function create(text: string, to: Destination, duplicate?: Task) {
      const [first, ...notes] = text.replace(/\r\n?/g, '\n').trim().split('\n');
      if (!first?.trim()) return warn('剪贴板没有可粘贴的文字。');
      const fields = {
        ...(duplicate?.fields ?? emptyFields()),
        title: duplicate?.fields.title ?? first.trim(),
        notes: duplicate?.fields.notes ?? notes.join('\n'),
        completed: false,
        column: to.column ?? 'todo',
        parentId: to.parentId,
        calendarId: to.listId ?? null,
      };
      return write({
        op: 'create',
        revision: s.revision,
        fields,
        ...(to.parentId ? { nativeParent: true } : to.sectionId ? { sectionId: to.sectionId } : {}),
      });
    }
    async function paste(to: Destination) {
      let text: string;
      try {
        text = await navigator.clipboard.readText();
      } catch {
        return warn('无法访问剪贴板，请在输入框中使用系统复制或粘贴。');
      }
      if (!active.current || !at.anchor.isConnected) return;
      const prior = cut.current;
      if (prior && prior.text === text) {
        if (prior.revision !== s.revision) {
          cut.current = null;
          return warn('待办已变化，请重新剪切。');
        }
        if (!canPlace(s, prior.task, to)) return warn('无法移到此处，请核对账户、同步状态和层级。');
        const result = await write(relocation(s, prior.task, to));
        if (result) {
          cut.current = null;
          if (to.parentId) expand(to.parentId);
        }
        return;
      }
      cut.current = null;
      const result = await create(text, to);
      if (result && to.parentId) expand(to.parentId);
    }
    if (dest && writable) {
      add('粘贴', () => paste(dest), '⌘V');
      if (task && free && !task.fields.parentId)
        add('粘贴为子任务', () => paste({ ...dest, parentId: task.id }));
      if (free && task) add('复制为新待办', () => create(clipboardText(task), dest, task));
    }
    if (task && free && !searching) {
      const button = row?.querySelector<HTMLButtonElement>('.task-list-title');
      const parent = s.tasks.find((row) => row.id === button?.dataset.indent);
      if (button?.dataset.outdent) add('提升一级', () => changeLevel(task, null), '⇧Tab');
      else if (parent) add('缩进为子任务', () => changeLevel(task, parent), 'Tab');
    }
    if (task && editable(s, task))
      add(history ? '恢复任务' : '完成任务', () =>
        row?.querySelector<HTMLButtonElement>('.task-list-toggle')?.click(),
      );
    add('撤销', () => edits.replay(), '⌘Z', !edits.canUndo());
    add('重做', () => edits.replay(true), '⇧⌘Z', !edits.canRedo());
    return items;
  }
  function context(anchor: HTMLElement, x = 0, y = 0): Context {
    const node = anchor.closest<HTMLElement>('button') ?? anchor;
    const rect = node.getBoundingClientRect();
    return { anchor: node, x: x || rect.left, y: y || rect.bottom, revision: store!.revision };
  }
  const bindings = {
    onContextMenuCapture: (event: MouseEvent<HTMLElement>) => {
      const el = event.target as HTMLElement;
      if (
        disabled ||
        !store ||
        el.closest(
          textInput +
            ',.task-actions-menu,.task-details,.board-group-heading,.board-trail,.board-list-group > .task-group-toggle',
        )
      )
        return;
      if (!el.closest('.task-list-row,.board-list-heading,.task-branch-heading,.task-list')) return;
      event.preventDefault();
      event.stopPropagation();
      setMenu(context(el, event.clientX, event.clientY));
    },
    onKeyDownCapture: (event: KeyboardEvent<HTMLElement>) => {
      if (!store || disabled || event.nativeEvent.isComposing) return;
      const el = event.target as HTMLElement;
      if (el.closest(textInput + ',.task-actions-menu,.task-details')) return;
      if (event.key === 'Escape' && cut.current) cut.current = null;
      if (!(event.metaKey || event.ctrlKey) || event.altKey) return;
      const key = event.key.toLowerCase();
      if (!['z', 'c', 'v', 'x'].includes(key)) return;
      const code = key === 'z' && event.shiftKey ? '⇧⌘Z' : '⌘' + key.toUpperCase();
      const action = actions(context(el)).find((a) => a.shortcut === code);
      if (!action || action.disabled) return;
      event.preventDefault();
      event.stopPropagation();
      void action.run();
    },
  };
  return {
    bindings,
    menu:
      menu && store && !disabled && menu.revision === store.revision ? (
        <Menu at={menu} items={actions(menu)} close={close} />
      ) : null,
  };
}
