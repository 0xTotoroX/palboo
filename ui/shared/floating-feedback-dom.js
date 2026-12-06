/* [INPUT]: An error source inside a panel, dialog or independent document.
 * [OUTPUT]: One shared floating stack per host, plus a removable slot for each source.
 * [POS]: DOM presentation only. The caller owns the error and its recovery action.
 * [PROTOCOL]: See ui/shared/AGENTS.md. */
import { subscribeLocale, tr } from './i18n.js';
import { iconSvg } from './icons/index.js';

// The same element can live in an isolated feature shadow root or the host page.
const styles = `
.palboo-feedback-center {
  position: absolute;
  z-index: 1000;
  right: min(14px, 4%);
  bottom: min(14px, 4%);
  display: flex;
  flex-direction: column;
  align-items: flex-end;
  gap: 8px;
  width: min(460px, 92%);
  max-height: min(360px, 92%, max(100px, 48%));
  overflow: auto;
  overscroll-behavior: contain;
  pointer-events: none;
  scrollbar-width: thin;
  -webkit-app-region: no-drag;
}
.palboo-feedback-center[data-fixed] {
  position: fixed;
  z-index: 2147483646;
  right: min(24px, 4vw);
  bottom: min(24px, 4vh);
}
.palboo-feedback-center .palboo-feedback {
  --feedback-ink: var(--ink, var(--reader-ink, var(--buddy-text, var(--csw-text, light-dark(#202020, #ededed)))));
  --feedback-danger: var(--danger, var(--error-foreground, var(--csw-danger, light-dark(#ac3b38, #f69a91))));
  --feedback-paper: var(--paper, var(--reader-paper, var(--buddy-surface, var(--csw-surface-opaque, light-dark(white, #242424)))));
  box-sizing: border-box;
  display: flex;
  align-items: center;
  gap: 10px;
  flex: none;
  width: fit-content;
  max-width: 100%;
  padding: 10px 12px;
  color: var(--feedback-ink);
  background: color-mix(in srgb, var(--feedback-paper) 94%, var(--feedback-ink));
  border: 1px solid color-mix(in srgb, var(--feedback-ink) 21%, transparent);
  border-radius: var(--buddy-radius-small, 12px);
  font-size: var(--feature-status-font, 14px);
  line-height: 1.5;
  font-weight: 400;
  text-align: start;
  overflow-wrap: anywhere;
  white-space: normal;
  pointer-events: auto;
}
.palboo-feedback-center .palboo-feedback[hidden] { display: none; }
.palboo-feedback-content { flex: 1; min-width: 0; }
.palboo-feedback-content > :is(p, div, span) { margin: 0; }
.palboo-feedback-content > p + button { margin-top: 6px; }
.palboo-feedback-center .palboo-feedback-content [role="alert"] {
  color: var(--feedback-danger);
}
.palboo-feedback-center .palboo-feedback-dismiss {
  display: grid;
  place-items: center;
  width: 28px;
  height: 28px;
  flex: 0 0 28px;
  margin: 0;
  padding: 0;
  border: 0;
  border-radius: 6px;
  background: transparent;
  color: inherit;
  cursor: pointer;
}
.palboo-feedback-center .palboo-feedback-dismiss svg { width: 18px; height: 18px; }
.palboo-feedback-center .palboo-feedback-dismiss:hover {
  background: color-mix(in srgb, currentColor 9%, transparent);
}
.palboo-feedback-center .palboo-feedback-dismiss:focus-visible {
  outline: 2px solid currentColor;
  outline-offset: 1px;
}
`;

/**
 * @param {Element} anchor
 * @param {{ fixed?: boolean, dismissible?: boolean, onDismiss?: () => void }} options
 */
export function createFloatingFeedback(
  anchor,
  { fixed = false, dismissible = true, onDismiss } = {},
) {
  const doc = anchor.ownerDocument;
  const host = fixed ? null : anchor.closest('dialog[open], [data-feedback-host], .feature-view');
  const parent = host || doc.body;
  const card = doc.createElement('div');
  card.className = 'palboo-feedback';
  const content = doc.createElement('div');
  content.className = 'palboo-feedback-content';
  card.append(content);
  let unsubscribe;
  function hide() {
    unsubscribe?.();
    unsubscribe = undefined;
    const stack = card.parentElement;
    card.remove();
    if (stack && !stack.querySelector('.palboo-feedback')) stack.remove();
  }
  const close = doc.createElement('button');
  if (dismissible) {
    close.type = 'button';
    close.className = 'palboo-feedback-dismiss';
    close.innerHTML = iconSvg('close');
    close.addEventListener('click', (event) => {
      event.stopPropagation();
      hide();
      onDismiss?.();
    });
    card.append(close);
  }
  const label = () => close.setAttribute('aria-label', tr('关闭提示'));
  function show() {
    if (dismissible && !unsubscribe) {
      label();
      unsubscribe = subscribeLocale(label);
    }
    let stack = parent.querySelector(':scope > .palboo-feedback-center');
    if (!stack) {
      stack = doc.createElement('div');
      stack.className = 'palboo-feedback-center';
      stack.toggleAttribute('data-fixed', !host);
      const style = doc.createElement('style');
      style.textContent = styles;
      stack.append(style);
      parent.append(stack);
    }
    if (card.parentElement !== stack) stack.prepend(card);
  }
  return { content, show, hide, destroy: hide };
}
