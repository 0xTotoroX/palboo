/* [INPUT]: One task notice and its source. [OUTPUT]: Accessible feedback beside the source.
 * [POS]: Board-only feedback presentation. See board/AGENTS.md. */
import { useLayoutEffect, useState, type ReactNode, type RefObject } from 'react';
import { createPortal } from 'react-dom';
import { tr } from '../../shared/i18n.js';
import type { TaskNotice } from './feedback';

export function TaskFeedback({ notice, children }: { notice: TaskNotice; children?: ReactNode }) {
  return (
    <div className={`board-feedback${notice.failed ? ' board-feedback-error' : ''}`}>
      <p role={notice.failed ? 'alert' : 'status'}>{tr(notice.text)}</p>
      {children}
    </div>
  );
}

export function BoardFeedback({
  notice,
  root,
  children,
}: {
  notice: TaskNotice | null;
  root: RefObject<HTMLElement | null>;
  children?: ReactNode;
}) {
  const [anchor, setAnchor] = useState<HTMLElement | null>(null);
  useLayoutEffect(() => {
    const select = (id?: string) =>
      id === undefined
        ? null
        : root.current?.querySelector<HTMLElement>(`[data-board-feedback="${CSS.escape(id)}"]`);
    const visible = (node?: HTMLElement | null) => node && !node.closest('[hidden]');
    const source = select(notice?.at);
    const fallback = select(notice?.fallback);
    setAnchor(visible(source) ? source! : visible(fallback) ? fallback! : null);
  });
  if (!notice) return null;
  const content = <TaskFeedback notice={notice}>{children}</TaskFeedback>;
  return anchor?.isConnected ? createPortal(content, anchor) : content;
}
