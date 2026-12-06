/* [INPUT]: Drag handles in the mounted workbench and the host's current composer.
 * [OUTPUT]: An in-page drag session. DataTransfer contains only a one-use identity.
 * [POS]: Shared by the checklist, delegation panel and Codex drop receiver. */
import type { DragEvent } from 'react';

export const COMPOSER_DRAG_TYPE = 'application/x-palboo-composer';
export type ComposerDrag = { task: string } | { agent: Record<string, unknown> };
type Target = { token: string; composer: HTMLElement };
let resolveTarget: (() => Target | null) | undefined;
let active: { id: string; target: Target; source: HTMLButtonElement; value: ComposerDrag } | null =
  null;

export function connectComposerDrag(resolve: () => Target | null) {
  resolveTarget = resolve;
  return () => {
    if (resolveTarget !== resolve) return;
    resolveTarget = undefined;
    active = null;
  };
}

export function activeComposerDrag() {
  const next = resolveTarget?.();
  if (
    active?.source.isConnected &&
    active.source.draggable &&
    active.source.checkVisibility() &&
    !active.source.disabled &&
    active.target.composer === next?.composer &&
    active.target.token === next.token
  )
    return active;
  return null;
}

export function takeComposerDrag(event: globalThis.DragEvent) {
  const drag = activeComposerDrag();
  active = null;
  return event.isTrusted && drag?.id === event.dataTransfer?.getData(COMPOSER_DRAG_TYPE)
    ? drag
    : null;
}

export function composerDrag(grab?: () => ComposerDrag | null) {
  if (!grab || !resolveTarget) return {};
  return {
    draggable: true,
    'data-composer-drag': '',
    onDragStart(event: DragEvent<HTMLButtonElement>) {
      const target = resolveTarget?.();
      const value = target && event.isTrusted && grab();
      if (!target || !value || !event.dataTransfer) {
        event.preventDefault();
        return;
      }
      const id = crypto.getRandomValues(new Uint32Array(4)).join('-');
      active = { id, target, source: event.currentTarget, value };
      event.stopPropagation();
      event.dataTransfer.effectAllowed = 'copy';
      event.dataTransfer.setData(COMPOSER_DRAG_TYPE, id);
    },
    onDragEnd(event: DragEvent<HTMLButtonElement>) {
      if (active?.source === event.currentTarget) active = null;
    },
  };
}
