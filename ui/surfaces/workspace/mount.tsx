/* [INPUT]: Surface element, owner, transport, optional shared refresh clock, header slot and feature intrinsic-size declarations. [OUTPUT]: Shared isolated views, content-based preferred width and bounded detail measurement.
 * [POS]: React adapter shared by host and native pages. [PROTOCOL]: Keep AGENTS.md in this module in sync. */
import { createRoot } from 'react-dom/client';
import { FeatureView } from './feature-session';
import type { GitSession } from '../../features/git-history/feature';
import type { Entry, Request } from '../../shared/features';
import { DesktopComposerDrag, type DesktopDragRequest } from '../../shared/composer-drag';
import styles from './content.css?inline';
import pickerStyles from '../../shared/select-picker.css?inline';
import contentStyles from '../../features/content.css?inline';
import botsStyles from '../../features/bots/style.css?inline';
import sharedTokens from '../../shared/tokens.css?inline';
import modelStyles from '../../features/model/styles.css?inline';
import { Board, type BoardView } from '../../features/board/app';
import type { TaskRequest } from '../../features/board/api';
import progressStyles from '../../features/task-progress/styles.css?inline';
import boardStyles from '../../features/board/styles.css?inline';
const reloaders = new Map<HTMLElement, () => Promise<boolean>>();
Object.assign(window, {
  __buddyFeatureFlush: async () => {
    if (
      document.querySelector(
        '[data-arranging="true"],[data-resizing="true"],[data-layout-saving="true"]',
      )
    )
      return false;
    const nodes = [...reloaders.keys()].flatMap((node) => [
      node,
      ...node.shadowRoot!.querySelectorAll<HTMLDialogElement>('dialog'),
    ]);
    const inert = nodes.map((node) => node.inert);
    document.documentElement.dataset.buddyReloading = 'true';
    nodes.forEach((node) => {
      node.inert = true;
    });
    try {
      for (const flush of reloaders.values()) if (!(await flush())) return false;
      return true;
    } finally {
      nodes.forEach((node, index) => {
        node.inert = inert[index];
      });
      delete document.documentElement.dataset.buddyReloading;
    }
  },
});
export function mountFeature(
  element: HTMLElement,
  initial: Entry,
  owner: string,
  placement: string,
  request: Request,
  onState: () => void,
  motion?: {
    ready: () => Promise<unknown>;
    handoff: () => Promise<unknown>;
    failed?: (pendingOwner: string) => void;
  },
  headerActions: HTMLElement | undefined = [
    'outline',
    'next',
    'board',
    'model',
    'bots',
    'sites',
    'git-history',
    'terms',
  ].includes(initial.id)
    ? document.createElement('span')
    : undefined,
  subscribeRefresh?: (refresh: () => void) => () => void,
) {
  const gitSession: GitSession = {};
  element.dataset.placement = placement;
  const css =
    pickerStyles +
    botsStyles +
    boardStyles.replaceAll(':root', ':host').replace(/\bbody\s*\{/g, '.board-app {') +
    '\n' +
    modelStyles +
    sharedTokens +
    styles +
    contentStyles +
    progressStyles +
    `
.feature-view{--csw-text:var(--ink);--csw-muted:var(--muted);--csw-accent:var(--accent);--csw-hover:var(--hover);--csw-surface-opaque:var(--surface);--csw-item-font:1em;--csw-chrome-font:1em;--csw-label-weight:600;--csw-divider:var(--line);}
.feature-projection button{border:0}.feature-projection svg{width:18px;height:18px}.feature-view:hover .csw-outline-toolbar,.csw-outline-toolbar:focus-within{opacity:1;pointer-events:auto;transform:none}
@media(prefers-reduced-motion:reduce){.csw-prompt-preview{transition:none}}`;
  const root = isolatedRoot(element, css);
  let prepareReload: (() => Promise<boolean>) | undefined;
  const flush = () => prepareReload?.() ?? Promise.resolve(false);
  reloaders.set(element, flush);
  let stopped = false;
  const desktopDrag =
    placement === 'desktop' && ['board', 'bots'].includes(initial.id)
      ? (data: DesktopDragRequest) =>
          request({ op: data.value ? 'drag-prepare' : 'drag-end', id: initial.id, owner, ...data })
      : null;
  let ready = initial.pending?.owner !== owner;
  let readying = false;
  async function confirmReady() {
    if (ready || readying || stopped) return;
    readying = true;
    try {
      await (motion ? motion.ready() : request({ op: 'ready', id: initial.id, owner }));
      ready = true;
      if (!stopped) onState();
    } catch (error) {
      // The shared host bridge can be busy during a group move. The next read retries readiness.
      if (!/请求较多|请求不可用，请稍后重试/.test(String(error)))
        motion?.failed?.(initial.pending!.owner);
      throw error;
    } finally {
      readying = false;
    }
  }
  function render(entry: Entry) {
    root.render(
      <DesktopComposerDrag.Provider value={desktopDrag}>
        <FeatureView
          gitSession={gitSession}
          headerActions={headerActions}
          registerReload={(handler) => {
            prepareReload = handler;
          }}
          subscribeRefresh={subscribeRefresh}
          onReady={confirmReady}
          beforeHandoff={motion?.handoff}
          onHandoffError={motion?.failed}
          entry={entry}
          owner={owner}
          request={request}
          onState={onState}
        />
      </DesktopComposerDrag.Provider>,
    );
  }
  render(initial);
  return {
    update: render,
    captureReading: () => gitSession.capture?.(),
    headerActions,
    measure({ minWidth = 0, maxWidth = Infinity } = {}) {
      const body = element.shadowRoot?.querySelector<HTMLElement>('.feature-body');
      if (!body?.firstElementChild) return null;
      // 列宽拖动期间保持原生外框，松手后再按实际换行适配高度。
      if (body.querySelector('[data-resizing="true"]')) return null;
      const intrinsic = body.querySelector<HTMLElement>('[data-intrinsic-width]');
      const bodyStyle = getComputedStyle(body);
      const padding = parseFloat(bodyStyle.paddingLeft) + parseFloat(bodyStyle.paddingRight);
      const reading = [...body.querySelectorAll<HTMLElement>('*'), body]
        .filter((node) => node.scrollTop || node.scrollLeft)
        .map((node) => ({ node, top: node.scrollTop, left: node.scrollLeft }));
      element.dataset.measuring = 'true';
      try {
        const view = body.closest('.feature-view')!;
        const intrinsicStyle = intrinsic && getComputedStyle(intrinsic);
        let preferredWidth = intrinsicStyle ? parseFloat(intrinsicStyle.minWidth) + padding : 456;
        if (intrinsic?.dataset.intrinsicWidth === 'content') {
          // 临时按不折行宽度测量，同一次调用内恢复到边界内的阅读宽度。
          element.style.setProperty('--feature-measure-width', 'max-content');
          preferredWidth = Math.max(456, view.getBoundingClientRect().width);
        }
        const width = Math.ceil(Math.min(intrinsic ? 976 : 696, Math.max(296, preferredWidth)));
        // Keep the preferred width for the native layout request, but measure wrapping at the assigned width.
        const layoutWidth = Math.min(maxWidth, Math.max(minWidth, width));
        element.style.setProperty('--feature-measure-width', `${layoutWidth}px`);
        const preferredHeight =
          (intrinsicStyle && parseFloat(intrinsicStyle.minHeight)) ||
          view.getBoundingClientRect().height;
        const dialog =
          placement === 'edge' ? body.querySelector<HTMLElement>('.task-details[open]') : null;
        const dialogStyle = dialog && getComputedStyle(dialog);
        const fields = dialog?.querySelector<HTMLElement>('.task-details-fields');
        const editorHeight = dialog
          ? dialog.querySelector('form')!.scrollHeight +
            Math.max(0, (fields?.scrollHeight || 0) - (fields?.clientHeight || 0)) +
            parseFloat(dialogStyle!.paddingTop) +
            parseFloat(dialogStyle!.paddingBottom)
          : 0;
        return {
          width,
          height: Math.ceil(Math.max(preferredHeight, editorHeight)),
        };
      } finally {
        delete element.dataset.measuring;
        for (const { node, top, left } of reading) {
          node.scrollTop = top;
          node.scrollLeft = left;
        }
      }
    },
    dispose() {
      stopped = true;
      reloaders.delete(element);
      root.unmount();
      headerActions?.remove();
      element.remove();
    },
  };
}

function isolatedRoot(element: HTMLElement, css: string) {
  const shadow = element.attachShadow({ mode: 'open' }),
    style = document.createElement('style'),
    content = document.createElement('div');
  style.textContent = css;
  content.style.height = '100%';
  shadow.append(style, content);
  return createRoot(content);
}
// Old panel.json feature=board uses the same mount primitive and Board content.
// Remove this adapter when old panel/window leases no longer need task-only transport.
export function mountBoard(element: HTMLElement, request: TaskRequest, view: BoardView) {
  const root = isolatedRoot(
    element,
    pickerStyles +
      boardStyles.replaceAll(':root', ':host').replace(/\bbody\s*\{/g, '.board-app {') +
      ':host{display:block;height:100%;min-height:0;overflow:auto;container-type:inline-size}.board-app{min-height:100%;}',
  );
  root.render(<Board request={request} embedded view={view} />);
  return () => {
    root.unmount();
    element.remove();
  };
}
