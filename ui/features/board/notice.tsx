/* [INPUT]: A task notice and its recovery controls. [OUTPUT]: Shared floating feedback.
 * [POS]: Board-only feedback presentation. See board/AGENTS.md. */
import { type ReactNode } from 'react';
import { FloatingFeedback } from '../../shared/floating-feedback';
import { tr } from '../../shared/i18n.js';
import type { TaskNotice } from './feedback';

export function TaskFeedback({
  notice,
  required = false,
  onDismiss,
  children,
}: {
  notice: TaskNotice;
  required?: boolean;
  onDismiss?: () => void;
  children?: ReactNode;
}) {
  const message = tr(notice.text);
  return (
    <FloatingFeedback
      key={notice.occurrence}
      noticeKey={message}
      dismissible={!required && !notice.review && !notice.checkDelete && !children}
      onDismiss={onDismiss}
    >
      <p role={notice.failed ? 'alert' : 'status'}>{message}</p>
      {children}
    </FloatingFeedback>
  );
}
