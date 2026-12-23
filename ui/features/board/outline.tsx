/* [INPUT]: Stable group/list/section identities and current viewport.
 * [OUTPUT]: Scoped disclosure preferences, task branch controls, shared ./ root link and clickable ancestors.
 * [POS]: Board only. Never changes task membership or the Apple catalog. */
import { useLayoutEffect, useRef, useState, type ReactNode, type RefObject } from 'react';
import { tr } from '../../shared/i18n.js';
import { Icon } from '../../shared/icons/react';

export type Branch = { listId: string; sectionId?: string };
export type OutlineView = {
  branch?: Branch;
  foldedSections?: string[];
  outlineScroll?: Record<string, number>;
};

// Only remember opaque disclosure fingerprints in the host. Never store task
// contents, account names, pictures or catalog identifiers in browser storage.
function fingerprint(key: string) {
  let a = 0x811c9dc5,
    b = 5381;
  for (let i = 0; i < key.length; i++) {
    a = Math.imul(a ^ key.charCodeAt(i), 16777619);
    b = Math.imul(b, 33) ^ key.charCodeAt(i);
  }
  return (a >>> 0).toString(36) + '-' + (b >>> 0).toString(36);
}
// Older handoff views held raw list keys. Convert them before writing preferences.
const isToken = (s: string) => /^[0-9a-z]{1,7}-[0-9a-z]{1,7}$/.test(s);
export function useFolds(kind: string, initial?: string[]) {
  const storageKey = 'palboo.outline.v1.' + kind;
  const [saved] = useState(() => {
    try {
      const raw: unknown = JSON.parse(localStorage.getItem(storageKey) || '[]');
      if (Array.isArray(raw))
        return raw.filter((s): s is string => typeof s === 'string' && isToken(s)).slice(-500);
    } catch {
      /* A sandboxed or private view can still use in-memory disclosure. */
    }
    return [];
  });
  const [keys, setKeys] = useState(
    () => initial?.map((k) => (isToken(k) ? k : fingerprint(k))) ?? saved,
  );
  useLayoutEffect(() => {
    try {
      if (keys.length) localStorage.setItem(storageKey, JSON.stringify(keys.slice(-500)));
      else if (localStorage.getItem(storageKey)) localStorage.removeItem(storageKey);
    } catch {
      /* Host storage is optional. */
    }
  }, [keys, storageKey]);
  return {
    keys,
    has: (key: string) => keys.includes(fingerprint(key)),
    set: (key: string | string[], fold: boolean) => {
      const tokens = new Set((typeof key === 'string' ? [key] : key).map(fingerprint));
      setKeys((previous) => {
        const unchanged = previous.filter((k) => !tokens.has(k));
        return fold ? [...unchanged, ...tokens] : unchanged;
      });
    },
  };
}

export function useBranch(
  view: OutlineView | undefined,
  scroll: RefObject<HTMLDivElement | null>,
  group: string,
) {
  const [branch, setBranch] = useState<Branch | undefined>(view?.branch);
  const offsets = useRef(view?.outlineScroll ?? {});
  const next = useRef<number | null>(null);
  const id = (b: Branch | undefined, scope: string) =>
    b ? JSON.stringify([b.listId, b.sectionId]) : JSON.stringify(['group', scope, null]);
  function go(to?: Branch, targetGroup = group) {
    if (scroll.current) offsets.current[id(branch, group)] = scroll.current.scrollTop;
    next.current = offsets.current[id(to, targetGroup)] ?? 0;
    if (view) {
      view.branch = to;
      view.outlineScroll = offsets.current;
    }
    setBranch(to);
  }
  useLayoutEffect(() => {
    if (next.current === null || !scroll.current) return;
    scroll.current.scrollTop = next.current;
    next.current = null;
  });
  return { branch, go };
}

export function TaskFold({
  title,
  collapsed,
  disabled,
  toggle,
}: {
  title: string;
  collapsed: boolean;
  disabled: boolean;
  toggle: () => void;
}) {
  return (
    <button
      type="button"
      className="task-list-subtasks-toggle task-fold"
      disabled={disabled}
      aria-expanded={!collapsed}
      aria-label={tr(collapsed ? '展开子任务：{{value1}}' : '收起子任务：{{value1}}', {
        value1: title,
      })}
      title={tr(collapsed ? '展开子任务' : '收起子任务')}
      onClick={toggle}
    >
      <Icon name="task-branch" />
    </button>
  );
}

export const boardRoot = './';
export function BoardHome({ back }: { back: () => void }) {
  return (
    <button
      type="button"
      className="board-group-home"
      aria-label={tr('返回总览')}
      title={tr('返回总览')}
      onClick={back}
    >
      {boardRoot}
    </button>
  );
}

export type Crumb = { label: string; jump: () => void };
type TrailProps = { items: Crumb[]; current?: string; children?: ReactNode };
export function Trail({
  items,
  current,
  children,
}: Omit<TrailProps, 'items'> & { items?: Crumb[] }) {
  if (!items?.length) return <>{children}</>;
  return (
    <BranchPath items={items} current={current}>
      {children}
    </BranchPath>
  );
}

function BranchPath({ items, current, children }: TrailProps) {
  const nav = useRef<HTMLElement>(null);
  const [expanded, setExpanded] = useState(false);
  const labels =
    boardRoot + [...items.slice(1).map((item) => item.label), current].filter(Boolean).join('/');
  // 实测当前字体下的完整路径。先收中间层，再按需收起更远的祖先。
  useLayoutEffect(() => {
    const el = nav.current;
    if (!el || expanded) return;
    let width = -1;
    const fit = () => {
      if (!el.clientWidth || el.clientWidth === width) return;
      width = el.clientWidth;
      delete el.dataset.compact;
      if (el.scrollWidth <= width + 1) return;
      if (items.length > 2) el.dataset.compact = 'middle';
      if (el.scrollWidth > width + 1 && items.length > 1) el.dataset.compact = 'parents';
    };
    fit();
    const resize = new ResizeObserver(fit);
    resize.observe(el);
    return () => resize.disconnect();
  }, [labels, expanded, items.length]);
  const crumb = ({ label, jump }: Crumb, index: number) => (
    <span className="board-crumb" key={index}>
      <button type="button" aria-label={label} title={label} onClick={jump}>
        {label}
      </button>
      {(children || index < items.length - 1) && <span aria-hidden="true">/</span>}
    </span>
  );
  return (
    <nav
      ref={nav}
      className="board-trail"
      aria-label={tr('大纲路径')}
      data-open={expanded || undefined}
      data-branch={!!children || undefined}
    >
      <span className="board-crumb">
        <BoardHome back={items[0].jump} />
      </span>
      {items.length > 1 && (
        <span className="board-crumb-more">
          <button
            type="button"
            title={labels}
            aria-label={tr('大纲路径')}
            aria-expanded={expanded}
            onClick={() => setExpanded(!expanded)}
          >
            {expanded ? <Icon name="close" /> : '…'}
          </button>
          {!expanded && <span aria-hidden="true">/</span>}
        </span>
      )}
      {items.slice(1).map((item, i) => crumb(item, i + 1))}
      {children}
    </nav>
  );
}

// Some native panes expose Web Crypto without randomUUID. The connector expects a UUID.
export function catalogRequestId() {
  if (crypto.randomUUID) return crypto.randomUUID();
  const bytes = crypto.getRandomValues(new Uint8Array(16));
  bytes[6] = (bytes[6] & 15) | 64;
  bytes[8] = (bytes[8] & 63) | 128;
  return Array.from(
    bytes,
    (b, i) => ([4, 6, 8, 10].includes(i) ? '-' : '') + b.toString(16).padStart(2, '0'),
  ).join('');
}
