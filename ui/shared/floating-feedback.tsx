/* [INPUT]: Source identity, error content and optional recovery controls.
 * [OUTPUT]: React content in the same panel-local stack as DOM features.
 * [POS]: Presentation only. See ui/shared/AGENTS.md. */
import { useLayoutEffect, useRef, useState, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import { createFloatingFeedback } from './floating-feedback-dom.js';

export function FloatingFeedback({
  noticeKey,
  children,
  fixed = false,
  dismissible = true,
  onDismiss,
}: {
  noticeKey: string;
  children: ReactNode;
  fixed?: boolean;
  dismissible?: boolean;
  onDismiss?: () => void;
}) {
  const marker = useRef<HTMLSpanElement>(null);
  const dismiss = useRef(onDismiss);
  dismiss.current = onDismiss;
  const [content, setContent] = useState<HTMLElement | null>(null);
  useLayoutEffect(() => {
    const feedback = createFloatingFeedback(marker.current!, {
      fixed,
      dismissible,
      onDismiss: () => dismiss.current?.(),
    });
    setContent(feedback.content);
    feedback.show();
    return feedback.destroy;
  }, [noticeKey, fixed, dismissible]);
  return (
    <>
      <span hidden ref={marker} />
      {content && createPortal(children, content)}
    </>
  );
}
