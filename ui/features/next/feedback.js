/* [INPUT]: A mounted prompt view, feedback text and occurrence identity.
 * [OUTPUT]: A panel-scoped notification that survives synchronous view repaints.
 * [POS]: Presentation only. See next/AGENTS.md. */
import { createFloatingFeedback } from '../../shared/floating-feedback-dom.js';

export function createPromptFeedback() {
  let anchor, feedback, text, activeKey, dismissible;
  let revision = 0;

  function reset() {
    feedback?.destroy();
    feedback = undefined;
    activeKey = undefined;
  }

  return {
    sync(nextAnchor, message, key = message, canDismiss = true) {
      revision++;
      if (anchor !== nextAnchor || dismissible !== canDismiss) {
        reset();
        anchor = nextAnchor;
        dismissible = canDismiss;
      }
      if (!message) {
        if (activeKey !== undefined) feedback?.hide();
        activeKey = undefined;
        return;
      }
      if (!anchor?.isConnected) return;
      if (!feedback) {
        const legacyHost = anchor.closest('.csw-workbench-pane, .csw-panel');
        if (legacyHost && !anchor.closest('dialog[open], [data-feedback-host], .feature-view')) {
          if (getComputedStyle(legacyHost).position === 'static')
            legacyHost.style.position = 'relative';
          legacyHost.setAttribute('data-feedback-host', '');
        }
        feedback = createFloatingFeedback(anchor, { dismissible });
        text = anchor.ownerDocument.createElement('p');
        text.setAttribute('role', 'status');
        feedback.content.append(text);
      }
      if (activeKey === key && text.textContent === message) return;
      activeKey = key;
      text.textContent = message;
      feedback.show();
    },
    clear() {
      const clearing = ++revision;
      // The same anchor is rebound synchronously when the projection repaints.
      queueMicrotask(() => {
        if (clearing !== revision) return;
        reset();
        anchor = undefined;
      });
    },
  };
}
