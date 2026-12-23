/* [INPUT]: Drag handles in the mounted workbench and the host's current composer.
 * [OUTPUT]: A one-use drag identity independent of the internal board drag. Task rows, optional introduction and scoped image IDs travel separately.
 * [POS]: Shared by the checklist, delegation panel and Codex drop receiver. */
import { createContext, useContext, type DragEvent } from 'react';

export const COMPOSER_DRAG_TYPE = 'application/x-palboo-composer';
export type TaskImageRef = { id: string; remoteId: string; revision: number; imageId: string };
export type ComposerDrag =
  { task: string; intro?: string; images?: TaskImageRef[] } | { agent: Record<string, unknown> };
export type DesktopDragRequest = {
  ticket: string;
  value?: ComposerDrag;
};
export const DesktopComposerDrag = createContext<
  ((data: DesktopDragRequest) => Promise<unknown>) | null
>(null);
const htmlType = 'text/html';
const finishDesktop = new WeakMap<HTMLButtonElement, () => void>();

export function desktopDragTicket(transfer: DataTransfer | null) {
  return transfer?.getData(htmlType).match(/data-palboo-composer="([\da-f-]{36})"/)?.[1];
}

export function hasDesktopDragType(transfer: DataTransfer | null) {
  return transfer?.types.includes(htmlType) === true;
}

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

export function useComposerDrag(): typeof composerDrag {
  const desktop = useContext(DesktopComposerDrag);
  return (grab) => composerDrag(grab, desktop);
}

export function composerDrag(
  grab?: () => ComposerDrag | null,
  desktop?: React.ContextType<typeof DesktopComposerDrag>,
) {
  if (!grab || (!resolveTarget && !desktop)) return {};
  return {
    draggable: true,
    'data-composer-drag': '',
    onDragStart(event: DragEvent<HTMLButtonElement>) {
      const target = desktop ? null : resolveTarget?.();
      const value = (target || desktop) && event.isTrusted && grab();
      if (!value || !event.dataTransfer) {
        // A local board drag has its own scoped payload even without a chat target.
        if (!target && !desktop && event.dataTransfer?.types.includes('application/x-palboo-board'))
          return;
        event.preventDefault();
        return;
      }
      event.dataTransfer.clearData('application/x-palboo-board');
      const id = crypto.randomUUID();
      event.stopPropagation();
      event.dataTransfer.effectAllowed = 'copy';
      if (target) {
        active = { id, target, source: event.currentTarget, value };
        event.dataTransfer.setData(COMPOSER_DRAG_TYPE, id);
      } else if (desktop) {
        // WebKit and Chromium use different macOS pasteboard types for custom MIME data.
        event.dataTransfer.setData(htmlType, `<span data-palboo-composer="${id}">&#8203;</span>`);
        const prepared = desktop({ ticket: id, value });
        void prepared.catch(() => {});
        finishDesktop.set(event.currentTarget, () => {
          void prepared.then(() => desktop({ ticket: id })).catch(() => {});
        });
      }
    },
    onDragEnd(event: DragEvent<HTMLButtonElement>) {
      if (active?.source === event.currentTarget) active = null;
      finishDesktop.get(event.currentTarget)?.();
      finishDesktop.delete(event.currentTarget);
    },
  };
}
