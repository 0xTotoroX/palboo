/* [INPUT]: Foreground color inherited from the active surface or composer.
 * [OUTPUT]: Translucent preset tint and interaction states for both preset rows.
 * [POS]: Shared by the model quick switch and developer composer preset strip.
 * [PROTOCOL]: Keep model/AGENTS.md in sync. */
export const presetMaterial = `
:host .model-preset-surface,
.feature-model .model-preset-surface {
  color: var(--ink);
  background: color-mix(in srgb, var(--ink) 7%, transparent);
  box-shadow: none;
  outline: 1px solid color-mix(in srgb, var(--ink) 10%, transparent);
  outline-offset: -1px;
  opacity: 1;
}
.model-preset-surface:where(button:not(:disabled, [aria-disabled='true'])):hover {
  background: color-mix(in srgb, var(--ink) 12%, transparent);
}
.model-preset-surface[aria-pressed='true'] {
  outline-color: color-mix(in srgb, var(--ink) 66%, transparent);
}
.model-preset-surface:is(:disabled, [aria-disabled='true']):not([aria-pressed='true']) {
  color: color-mix(in srgb, var(--ink) 52%, transparent);
}
.model-preset-surface:focus-visible {
  outline: 2px solid var(--ink);
  outline-offset: -2px;
}
`;
