/* [INPUT]: Workbench control tint and edge, with composer foreground fallback.
 * [OUTPUT]: Shared preset label typography, spacing, tint and interaction states.
 * [POS]: Shared by the model quick switch and developer composer preset strip.
 * [PROTOCOL]: Keep model/AGENTS.md in sync. */
export const presetMaterial = `
:host([data-palboo-features-root='composer-model-presets']) [role='group'],
.feature-model .model-presets {
  gap: 6px;
}
:host button.model-preset-surface,
.feature-model button.model-preset-choice {
  box-sizing: border-box;
  min-height: 28px;
  padding: 3px 12px;
  border-radius: 14px;
  font: 400 12px/1.25 -apple-system, BlinkMacSystemFont, sans-serif;
  letter-spacing: normal;
}
:host .model-preset-surface,
.feature-model .model-preset-surface {
  color: var(--ink);
  --preset-fill: var(--control-fill, color-mix(in srgb, var(--ink) 7%, transparent));
  background: var(--preset-fill);
  box-shadow: none;
  outline: 1px solid var(--control-edge, color-mix(in srgb, var(--ink) 10%, transparent));
  outline-offset: -1px;
  opacity: 1;
}
.model-preset-surface:where(button:not(:disabled, [aria-disabled='true'])):hover {
  background: color-mix(in srgb, var(--ink) 6%, var(--preset-fill));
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
