/* [INPUT]: Host color scheme and opaque surface/foreground colors.
 * [OUTPUT]: Matte preset surface and interaction states for both preset rows.
 * [POS]: Shared by the model quick switch and developer composer preset strip.
 * [PROTOCOL]: Keep model/AGENTS.md in sync. */
export const presetMaterial = `
:host .model-preset-matte,
.feature-model .model-preset-matte {
  --model-preset-fill: light-dark(#fff, var(--paper));
  color: var(--ink);
  background: var(--model-preset-fill);
  box-shadow: 0 1px 3px light-dark(#0000001a, #00000040);
  outline: 1px solid light-dark(transparent, color-mix(in srgb, var(--ink) 16%, transparent));
  outline-offset: -1px;
  opacity: 1;
}
.model-preset-matte:where(button:not(:disabled, [aria-disabled='true'])):hover {
  outline-color: color-mix(in srgb, var(--ink) 28%, var(--model-preset-fill));
}
.model-preset-matte[aria-pressed='true'] {
  outline-color: color-mix(in srgb, var(--ink) 66%, var(--model-preset-fill));
}
.model-preset-matte:is(:disabled, [aria-disabled='true']):not([aria-pressed='true']) {
  color: color-mix(in srgb, var(--ink) 52%, var(--model-preset-fill));
}
.model-preset-matte:focus-visible {
  outline: 2px solid var(--ink);
  outline-offset: -2px;
}
`;
