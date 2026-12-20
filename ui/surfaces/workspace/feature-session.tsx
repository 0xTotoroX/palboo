import { useLocale } from '../../shared/use-locale';
import { setLocale, tr } from '../../shared/i18n.js';
/* [INPUT]: Owner lease, business projection, cancellable request function, optional surface refresh clock and header slot.
 * [OUTPUT]: Shared content, guarded actions, visible Git chat identity reads, last verified board read, context-scoped feedback, deferred live agent reads, surface-owned move failures and a committed first desktop frame before handoff.
 * [POS]: Shared by native windows and host Shadow DOM surfaces; no host parsing.
 * [PROTOCOL]: Keep AGENTS.md in this module in sync. */
import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type CSSProperties,
} from 'react';
import { flushSync } from 'react-dom';
import { typographyStyle, layoutZoom } from '../../shared/typography';
import { readWorkbenchScroll, writeWorkbenchScroll } from './reading.js';
import { errorMessage } from '../../shared/text.js';
import { FloatingFeedback } from '../../shared/floating-feedback';
import {
  FeatureContent,
  contentToken,
  requestModelAction,
  type FeatureData,
} from '../../features/content';
import {
  ModelActionError,
  ModelFeedback,
  modelNotice,
  type ModelNotice,
} from '../../features/model/feedback';
import { activeProgressRun, type ProgressRun } from '../../features/task-progress/state';
import type { GitProjection, GitSession } from '../../features/git-history/feature';
import type { PanelSnapshot } from '../../shared/contracts';
import type { ModelState } from '../../features/model/catalog';
import { surfaceStyle, type Appearance } from '../theme/appearance';
import { featureFontSize, type Entry, type Request, type Reading } from '../../shared/features';
function hasVisibleBox(node: Element | null, header = false) {
  if (!node) return false;
  // The legacy option name also covers engines that predate visibilityProperty.
  if (node.checkVisibility)
    return node.checkVisibility({ visibilityProperty: true, checkVisibilityCSS: true });
  if (!node.getClientRects().length) return false;
  const visibility = getComputedStyle(node).visibility;
  return header ? visibility === 'visible' : visibility !== 'hidden';
}

function noticeTarget(id: Entry['id'], value: FeatureData | null) {
  if (id === 'terms') return String(value?.context ?? '');
  if (id === 'model' || id === 'bots') {
    const snapshot = value?.snapshot as { target?: { id?: string; threadId?: string } } | undefined;
    return (id === 'model' ? snapshot?.target?.id : snapshot?.target?.threadId) || '';
  }
  if (id === 'outline' || id === 'next' || id === 'prompts') {
    const snapshot = value?.snapshot as PanelSnapshot | undefined;
    return snapshot?.context?.sessionId || snapshot?.viewToken || '';
  }
  return null;
}
export function FeatureView({
  gitSession: initialGitSession,
  entry,
  owner,
  request,
  onState,
  onReady,
  registerReload,
  subscribeRefresh,
  beforeHandoff,
  onHandoffError,
  headerActions,
}: {
  headerActions?: HTMLElement;
  entry: Entry;
  owner: string;
  request: Request;
  onState: () => void;
  onReady?: () => Promise<void>;
  subscribeRefresh?: (refresh: () => void) => () => void;
  gitSession?: GitSession;
  registerReload?: (handler: () => Promise<boolean>) => void;
  beforeHandoff?: () => Promise<unknown>;
  onHandoffError?: (pendingOwner: string) => void;
}) {
  useLocale();
  const reading = useRef<Reading>(structuredClone(entry.view || {}));
  const body = useRef<HTMLDivElement>(null);
  const gate = useRef(false);
  const restored = useRef(false);
  const edgeMove = useRef(false);
  const handoffOwner = useRef('');
  const [busy, setBusy] = useState(false),
    [error, setError] = useState<string | ModelNotice>('');
  const [value, setValue] = useState<FeatureData | null>(null);
  const latestValue = useRef<FeatureData | null>(null);
  const operationVersion = useRef(0);
  const errorTarget = useRef<string | null>(null);
  const update = useCallback(
    (next: FeatureData) => {
      if (entry.id === 'task-progress') {
        if (typeof next.scope !== 'string' || !next.scope)
          next = { ...next, scope: null, runs: [] };
        const token = typeof next.scope === 'string' ? next.scope : '';
        const view = reading.current;
        const changedProject = !!view.token && view.token !== token;
        const activeRuns = (next.runs as ProgressRun[]).filter(activeProgressRun);
        const hasRun = (id: string) =>
          !changedProject && activeRuns.some((run) => run.runId === id);
        // Keep mounted module records and active drafts intact when a sibling run finishes.
        if (view.progress?.some((item) => !hasRun(item.runId)))
          view.progress = view.progress.filter((item) => hasRun(item.runId));
        const disclosure = view.progressDisclosure;
        if (disclosure?.expandedRuns?.some((id) => !hasRun(id)))
          disclosure.expandedRuns = disclosure.expandedRuns.filter(hasRun);
        if (disclosure?.firstModuleByRun) {
          for (const id of Object.keys(disclosure.firstModuleByRun))
            if (!hasRun(id)) delete disclosure.firstModuleByRun[id];
        }
        if (view.token !== token) {
          reading.current.token = token;
          reading.current.top = 0;
          if (body.current) writeWorkbenchScroll(body.current, 0);
        }
      }
      latestValue.current = next;
      setValue(next);
    },
    [entry.id],
  );
  const viewActivation = useRef(0);
  const [readActivation, setReadActivation] = useState<number | null>(0);
  const lastBoardRead = useRef<number | undefined>(undefined);
  const [connection, setConnection] = useState<'connected' | 'failed' | 'retrying'>('connected');
  const connected = connection === 'connected';
  const awaitingRead = readActivation !== viewActivation.current;
  const [showConnectionHelp, setShowConnectionHelp] = useState(false);
  useEffect(() => {
    if (connection !== 'failed') {
      setShowConnectionHelp(false);
      return;
    }
    // 给后台轮询留出恢复时间，单次读取失败不打断用户。
    const timer = setTimeout(() => setShowConnectionHelp(true), 2500);
    return () => clearTimeout(timer);
  }, [connection]);
  const [appearance, setAppearance] = useState<Appearance>({});
  const [localZoom, setLocalZoom] = useState(1);
  const hasTypography = !!appearance.typographyPreferences;
  useLayoutEffect(() => {
    const node = body.current;
    if (!node || !hasTypography) return;
    const measure = () => setLocalZoom(layoutZoom(node));
    measure();
    // A reused view can move into a zoomed host without a new appearance snapshot.
    const observation = new ResizeObserver(measure);
    const box =
      'devicePixelContentBoxSize' in ResizeObserverEntry.prototype
        ? 'device-pixel-content-box'
        : 'border-box';
    observation.observe(node, { box });
    window.addEventListener('resize', measure);
    return () => {
      observation.disconnect();
      window.removeEventListener('resize', measure);
    };
  }, [hasTypography]);
  const active = entry.owner === owner && entry.open && !entry.pending;
  const agentTransfer =
    entry.id === 'bots' &&
    !!entry.pending &&
    entry.placement !== 'edge' &&
    entry.pending.placement !== 'edge';
  const locked =
    !active || !!entry.closing || busy || (entry.id === 'bots' && value?.previewOnly === true);
  const progress = entry.id === 'task-progress';
  const git = entry.id === 'git-history';
  const handlesDisconnect = git || entry.id === 'board';
  const pendingFeedback = awaitingRead && !(handlesDisconnect && connection === 'failed');
  const gitHandoff = git && entry.pending?.owner === owner;
  const pauseGit = git && (!!entry.closing || (!active && !gitHandoff));
  const gitSession = useRef<GitSession>(initialGitSession ?? {}).current;
  const readAgain = useRef<() => Promise<void>>(undefined);
  const refreshIdentity = useCallback(async () => {
    await readAgain.current?.();
  }, []);
  const call = useCallback(
    <T,>(op: string, data: Record<string, unknown> = {}, signal?: AbortSignal) =>
      request<T>({ op, id: entry.id, owner, ...data }, signal),
    [request, entry.id, owner],
  );
  const capture = useCallback(() => {
    gitSession.capture?.();
    const board = reading.current.board;
    if (entry.id === 'board' && board) {
      const list = body.current?.querySelector<HTMLElement>('.task-list');
      // A handoff can precede the scroll event dispatched after keyboard navigation.
      if (list?.clientHeight) board.listScrollTop = list.scrollTop;
    }
    if (body.current?.clientHeight && restored.current) {
      reading.current.top = readWorkbenchScroll(body.current);
      reading.current.left = body.current.scrollLeft;
    }
    return reading.current;
  }, [entry.id, gitSession]);
  // Each lease has its own writer. Snapshot mutable Reading at navigation time, and let
  // reload wait for the most recent page even when an earlier save is still in flight.
  const saveGitReading = useMemo(() => {
    let saved = '',
      latest = '';
    let pendingSize: number[] | undefined, writing: Promise<void> | undefined;
    return (size?: number[]) => {
      latest = JSON.stringify(capture());
      if (size) pendingSize = size;
      if (!writing && (latest !== saved || pendingSize)) {
        writing = Promise.resolve().then(async () => {
          try {
            while (latest !== saved || pendingSize) {
              const next = latest,
                size = pendingSize;
              pendingSize = undefined;
              try {
                await call('save', { view: JSON.parse(next), ...(size && { size }) });
                saved = next;
              } catch (error) {
                if (next === latest && !pendingSize) throw error;
              }
            }
          } finally {
            writing = undefined;
          }
        });
      }
      return writing ?? Promise.resolve();
    };
  }, [call, capture]);
  const saveView = useCallback(
    (size?: number[]) =>
      git ? saveGitReading(size) : call('save', { view: capture(), ...(size && { size }) }),
    [git, saveGitReading, call, capture],
  );
  useEffect(() => {
    if (entry.closing && active) {
      void call('disable-ready', { view: capture() })
        .then(onState)
        .catch((e) => setError(errorMessage(e)));
    }
  }, [entry.closing, active, call, capture, onState]);
  useLayoutEffect(
    () => () => {
      // Capture before React removes the DOM; the owner guard rejects stale handoffs.
      void saveView().catch(() => {});
    },
    [saveView],
  );
  useEffect(() => {
    registerReload?.(async () => {
      if (gate.current || entry.pending) return false;
      if (active) await saveView();
      return true;
    });
  }, [registerReload, active, entry.pending, saveView]);
  useEffect(() => {
    // 贴边单项移动不经过工作台整组通知，仍由原功能报告回退。
    if (edgeMove.current && !entry.pending && entry.owner === owner)
      setError(tr('未能切换位置，请重试。'));
    edgeMove.current =
      !!entry.pending &&
      entry.owner === owner &&
      (entry.placement === 'edge' || entry.pending.placement === 'edge');
  }, [entry.pending, entry.owner, entry.placement, owner]);
  useEffect(() => {
    if (!entry.pending) handoffOwner.current = '';
    if (
      entry.owner === owner &&
      entry.pending &&
      !entry.pending.ready &&
      !gate.current &&
      handoffOwner.current !== entry.pending.owner
    ) {
      handoffOwner.current = entry.pending.owner;
      void Promise.resolve()
        .then(() => beforeHandoff?.())
        .then(() => call('handoff', { view: capture(), pendingOwner: entry.pending!.owner }))
        .then(onState)
        .catch((e) => {
          if (/请求较多|请求不可用，请稍后重试/.test(String(e))) {
            if (handoffOwner.current === entry.pending!.owner) handoffOwner.current = '';
            return;
          }
          onHandoffError?.(entry.pending!.owner);
          // 整组失败由工作台统一提示，面板保留各自的业务错误。
          if (entry.pending!.placement === 'edge' || entry.placement === 'edge')
            setError(errorMessage(e));
        });
    }
  }, [entry.pending, entry.owner, owner, call, capture, onState, busy]);
  useEffect(() => {
    // 来源停止查目录。整组提交或回退时重建读取，只有真实名单回来才能操作。
    if (pauseGit || (agentTransfer && entry.owner === owner)) return;
    const host = (body.current?.getRootNode() as ShadowRoot | undefined)?.host;
    const placement = host?.getAttribute('data-placement');
    const edgeModel = entry.id === 'model' && placement === 'edge';
    let pendingRead: AbortController | null = null;
    let intersects = !git;
    let stopped = false,
      ready = false,
      fingerprint = '';
    const projectedHeader =
      placement === 'sidebar' && (entry.id === 'outline' || entry.id === 'next')
        ? headerActions
        : undefined;
    const dockRoot =
      placement === 'sidebar' ? host?.closest<HTMLElement>('[data-companion-stepwise-root]') : null;
    const requireVisibleRead = !!host || progress;
    const visibilityTarget = () => {
      if (document.hidden) return null;
      const slot = dockRoot?.parentElement;
      const revealing = slot?.matches('[data-palboo-dock][data-dock-motion="opening"]');
      if (
        dockRoot &&
        (!slot?.matches('[data-palboo-dock][data-expanded="true"]') ||
          dockRoot.hidden ||
          (dockRoot.inert && !revealing) ||
          host?.matches('[hidden],[inert]') ||
          slot.closest('[hidden],[inert]'))
      )
        return null;
      // A compact sidebar hides the body. Its separate action slot may still be visible.
      if (projectedHeader?.closest('.csw-workbench-pane[data-compact="true"]')) {
        const refresh = projectedHeader.querySelector('[data-refresh]');
        if (!refresh || refresh.closest('[hidden]')) return null;
        const lock = refresh.closest('[inert]');
        return !lock || (revealing && lock === dockRoot) ? refresh : null;
      }
      if ((git && !intersects) || (!dockRoot && host?.closest('[inert],[hidden]'))) return null;
      return body.current;
    };
    const viewVisible = () => {
      const node = visibilityTarget();
      return hasVisibleBox(node, node !== body.current);
    };
    let wasVisible = viewVisible();
    if (requireVisibleRead) setReadActivation(null);
    const refresh = async (initial = false, activation = false, measuredVisible?: boolean) => {
      if (stopped) return;
      const nowVisible = measuredVisible ?? viewVisible();
      if (requireVisibleRead && (activation || nowVisible !== wasVisible)) {
        if (progress) {
          operationVersion.current++;
          latestValue.current = null;
          setValue(null);
          fingerprint = '';
        }
        // 收回时保留节点和草稿，旧轮询不能恢复提示或解锁快切。
        pendingRead?.abort();
        pendingRead = null;
        viewActivation.current++;
        setReadActivation(null);
        setConnection((previous) => (previous === 'failed' ? 'retrying' : previous));
      }
      wasVisible = nowVisible;
      if (!wasVisible) {
        if (git && !gitHandoff) {
          pendingRead?.abort();
          pendingRead = null;
          gitSession.observe?.(null);
          return;
        }
        if (!initial && ready) return;
      }
      if (pendingRead || gate.current) return;
      const controller = new AbortController();
      pendingRead = controller;
      const version = operationVersion.current;
      try {
        const value = await call<FeatureData & { appearance?: Appearance }>(
          'read',
          {},
          controller.signal,
        );
        if (controller.signal.aborted || gate.current || version !== operationVersion.current)
          return;
        if (git && !gitHandoff) {
          if (!viewVisible()) {
            gitSession.observe?.(null);
            return;
          }
          gitSession.observe?.(value as GitProjection);
        }
        if (errorTarget.current !== null && errorTarget.current !== noticeTarget(entry.id, value)) {
          errorTarget.current = null;
          setError('');
        }
        const connected = !['outline', 'next', 'prompts'].includes(entry.id) || !!value.snapshot;
        setConnection(connected ? 'connected' : 'failed');
        if (requireVisibleRead && nowVisible && connected)
          setReadActivation(viewActivation.current);
        // 写入后的首次回读即使与上次轮询相同，也要接续命令结果或清除读取错误。
        // 清单内容相同也算成功读回。只记时间，不为轮询重绘列表。
        if (entry.id === 'board' && value.store && !value.error) lastBoardRead.current = Date.now();
        const nextFingerprint = version + ':' + JSON.stringify(value);
        if (nextFingerprint === fingerprint) {
          if (!ready) {
            await onReady?.();
            ready = true;
          }
          return;
        }
        fingerprint = nextFingerprint;
        if (value.appearance) {
          if (value.appearance.language)
            setLocale(value.appearance.language, value.appearance.systemLanguage);
          setAppearance(value.appearance);
        }
        const token = contentToken(entry.id, value);
        if (token && reading.current.token !== token) {
          reading.current.top = 0;
          reading.current.previewTop = 0;
          reading.current.selected = 0;
          restored.current = true;
          reading.current.token = token;
          if (body.current) writeWorkbenchScroll(body.current, 0);
        }
        if (connected && !gitHandoff) {
          // A hidden WebKit window may not get a frame until after native
          // presentation. Commit only its incoming content before signalling ready.
          if (!ready && entry.pending?.owner === owner && entry.pending.placement === 'desktop')
            flushSync(() => update(value));
          else update(value);
        }
        await onReady?.();
        ready = true;
      } catch {
        if (!controller.signal.aborted && !gate.current && version === operationVersion.current) {
          setConnection('failed');
          if (progress) {
            latestValue.current = null;
            setValue(null);
            fingerprint = '';
          }
        }
      } finally {
        if (pendingRead === controller) pendingRead = null;
      }
    };
    let initialIntersection = wasVisible;
    readAgain.current = () => refresh(true);
    void refresh(true, false, wasVisible);
    const visible = () => void refresh();
    const visibilityChanged = (nowVisible = viewVisible()) => {
      if (nowVisible !== wasVisible) void refresh(false, false, nowVisible);
    };
    const observer = new IntersectionObserver((entries) => {
      intersects = entries.some((item) => item.isIntersecting);
      if (git || requireVisibleRead) visibilityChanged();
      else if (!initialIntersection && intersects) visible();
      initialIntersection = false;
    });
    if (body.current) observer.observe(body.current);
    // Dock mutations precede layout. Invalidate hidden views immediately, and check
    // a possible reveal once after layout, even if the action itself has no CSS box.
    const afterDockLayout = dockRoot
      ? new ResizeObserver((_, delivery) => {
          delivery.disconnect();
          if (!stopped) visibilityChanged();
        })
      : null;
    // A collapsed workbench or edge window can keep its viewport and mark an ancestor inert.
    const visibilityChanges = host
      ? new MutationObserver((records) => {
          if (
            !records.some(
              ({ target, attributeName, oldValue }) =>
                (target as Element).getAttribute(attributeName!) !== oldValue,
            )
          )
            return;
          if (!afterDockLayout) visibilityChanged();
          else if (visibilityTarget()) afterDockLayout.observe(document.documentElement);
          else {
            afterDockLayout.disconnect();
            visibilityChanged(false);
          }
        })
      : null;
    if (
      visibilityChanges &&
      host &&
      (dockRoot || placement === 'edge' || placement === 'desktop')
    ) {
      if (dockRoot)
        visibilityChanges.observe(dockRoot, {
          attributes: true,
          attributeOldValue: true,
          attributeFilter: ['data-dock-mounted', 'inert'],
        });
      visibilityChanges.observe(host, {
        attributes: true,
        attributeOldValue: true,
        attributeFilter: ['hidden', 'inert'],
      });
    } else if (visibilityChanges) {
      for (let node = host; node; node = node.parentElement ?? undefined)
        visibilityChanges.observe(node, {
          attributes: true,
          attributeOldValue: true,
          attributeFilter: ['hidden', 'inert', 'data-open', 'data-hidden'],
        });
    }
    const modelVisibility = () => void refresh(false, true);
    if (edgeModel) host?.addEventListener('edge-model-visibility', modelVisibility);
    const observeVisibility = progress ? () => void refresh(false, true) : visible;
    if (progress) window.addEventListener('palboo-chat-context', observeVisibility);
    document.addEventListener('visibilitychange', observeVisibility);
    if (git || entry.id === 'board' || entry.id === 'task-progress')
      window.addEventListener('focus', observeVisibility);
    const unsubscribe = subscribeRefresh?.(visible);
    const timer = subscribeRefresh ? undefined : setInterval(visible, 1500);
    return () => {
      stopped = true;
      readAgain.current = undefined;
      pendingRead?.abort();
      unsubscribe?.();
      clearInterval(timer);
      observer.disconnect();
      visibilityChanges?.disconnect();
      afterDockLayout?.disconnect();
      if (edgeModel) host?.removeEventListener('edge-model-visibility', modelVisibility);
      if (progress) window.removeEventListener('palboo-chat-context', observeVisibility);
      document.removeEventListener('visibilitychange', observeVisibility);
      if (git || entry.id === 'board' || entry.id === 'task-progress')
        window.removeEventListener('focus', observeVisibility);
    };
  }, [
    call,
    entry.id,
    update,
    subscribeRefresh,
    git,
    gitHandoff,
    agentTransfer,
    pauseGit,
    progress,
    gitSession,
    headerActions,
  ]);
  useEffect(() => {
    const node = body.current;
    if (!node) return;
    const restore = () => {
      if (!node.clientHeight) return;
      const top = reading.current.top || 0;
      writeWorkbenchScroll(node, top);
      node.scrollLeft = reading.current.left || 0;
      if (node.scrollHeight - node.clientHeight >= top) restored.current = true;
    };
    const sizes = new ResizeObserver(restore);
    sizes.observe(node);
    const changes = new MutationObserver(() => {
      // The scroll range can grow inside an unchanged viewport. Rearm its initial
      // size delivery so restore reads the new range after layout.
      sizes.unobserve(node);
      sizes.observe(node);
    });
    changes.observe(node, { childList: true, subtree: true });
    const intention = () => {
      if (node.clientHeight) writeWorkbenchScroll(node, node.scrollTop);
      restored.current = true;
    };
    const scrolled = () => {
      if (restored.current && node.clientHeight) {
        reading.current.top = readWorkbenchScroll(node);
        writeWorkbenchScroll(node, reading.current.top);
        reading.current.left = node.scrollLeft;
      }
    };
    node.addEventListener('wheel', intention, { passive: true });
    node.addEventListener('keydown', intention);
    node.addEventListener('touchstart', intention, { passive: true });
    node.addEventListener('scroll', scrolled);
    restore();
    return () => {
      changes.disconnect();
      sizes.disconnect();
      node.removeEventListener('wheel', intention);
      node.removeEventListener('keydown', intention);
      node.removeEventListener('touchstart', intention);
      node.removeEventListener('scroll', scrolled);
    };
  }, []);
  async function operation<T>(fn: () => Promise<T>, propagate = false) {
    if (gate.current || !active || document.documentElement.dataset.buddyReloading === 'true') {
      if (propagate) throw Error(tr('功能正在交接，请稍后重试'));
      return null;
    }
    gate.current = true;
    operationVersion.current++;
    // A failed action may replace the snapshot. Keep the initiating chat.
    const target = noticeTarget(entry.id, latestValue.current);
    errorTarget.current = null;
    setBusy(true);
    setError('');
    try {
      return await fn();
    } catch (e) {
      errorTarget.current = target;
      // Propagated errors are shown by the editor or action that received them.
      if (e instanceof ModelActionError) setError(e.notice ?? '');
      else if (!propagate) setError(errorMessage(e));
      if (propagate) throw e;
      return null;
    } finally {
      gate.current = false;
      if (progress) await readAgain.current?.();
      setBusy(false);
      onState();
    }
  }
  const close = () => operation(() => call('close', { view: capture() }));
  useEffect(() => {
    const closing = () => void close();
    const resize = (event: Event) => {
      if (active && !gate.current) void saveView((event as CustomEvent).detail).catch(() => {});
    };
    window.addEventListener('feature-close', closing);
    window.addEventListener('feature-size', resize);
    return () => {
      window.removeEventListener('feature-close', closing);
      window.removeEventListener('feature-size', resize);
    };
  }, [active, call, capture, saveView]);
  // Only the active owner periodically saves drafts and reading position.
  useEffect(() => {
    if (!active) return;
    if (git) {
      const save = () => {
        if (!gate.current) void saveGitReading().catch(() => {});
      };
      gitSession.saveReading = save;
      const timer = setInterval(save, 2000);
      return () => {
        delete gitSession.saveReading;
        clearInterval(timer);
      };
    }
    let saved = '',
      saving = false;
    const timer = setInterval(() => {
      if (gate.current || saving) return;
      const view = capture();
      const fingerprint = JSON.stringify(view);
      if (fingerprint === saved) return;
      saving = true;
      void call('save', { view })
        .then(() => {
          saved = fingerprint;
        })
        .catch(() => {})
        .finally(() => {
          saving = false;
        });
    }, 2000);
    return () => clearInterval(timer);
  }, [active, call, capture, git, gitSession, saveGitReading]);
  // Size the collapsed matrix from newer display preferences without advancing its action revision.
  let displayValue = value;
  if (entry.id === 'model' && awaitingRead && value && entry.modelColumns) {
    const model = value as ModelState;
    if (entry.modelColumns.revision > model.revision) {
      displayValue = {
        ...model,
        preferences: {
          ...model.preferences,
          hiddenReasoningLevels: entry.modelColumns.hiddenReasoningLevels,
          showPersistent: entry.modelColumns.showPersistent,
        },
      };
    }
  }
  const projection = value?.snapshot as PanelSnapshot | undefined;
  const style = surfaceStyle({
    ...appearance,
    theme: projection?.theme || appearance.theme,
    colors: projection?.colors || appearance.colors,
    fontSize: featureFontSize(
      entry.id,
      appearance.fontSizes,
      appearance.fontSizes ? appearance.legacyFontSize : projection?.display?.fontSize,
    ),
  });
  const preferences = appearance.typographyPreferences;
  const typeStyle: Partial<ReturnType<typeof typographyStyle>> = preferences
    ? typographyStyle(appearance.typography, preferences, localZoom)
    : {};
  const menuType =
    entry.id === 'model' && preferences
      ? typographyStyle(appearance.typography, { ...preferences, source: 'session' }, localZoom)
      : undefined;
  return (
    <section
      className="feature-view"
      data-feature={entry.id}
      data-feedback-pending={pendingFeedback ? '' : undefined}
      data-busy={busy}
      aria-busy={!!entry.pending}
      style={
        {
          ...style,
          ...typeStyle,
          '--board-font-size': typeStyle.fontSize || style.fontSize,
          '--csw-chrome-font': typeStyle.fontSize,
          '--csw-item-font': typeStyle.fontSize || style.fontSize,
          '--model-menu-family': menuType?.fontFamily,
          '--model-menu-size': menuType?.fontSize,
          '--model-menu-weight': menuType?.fontWeight,
          '--model-menu-line-height': menuType?.lineHeight,
          '--model-menu-letter-spacing': menuType?.letterSpacing,
          '--model-menu-style': menuType?.fontStyle,
          '--model-menu-stretch': menuType?.fontStretch,
          '--model-menu-features': menuType?.fontFeatureSettings,
          '--model-menu-variations': menuType?.fontVariationSettings,
          '--model-menu-optical-sizing': menuType?.fontOpticalSizing,
          background: 'transparent',
          backdropFilter: undefined,
        } as CSSProperties
      }
    >
      {error &&
        (typeof error === 'string' ? (
          <FloatingFeedback noticeKey={error}>
            <p role="alert">{error}</p>
          </FloatingFeedback>
        ) : (
          <ModelFeedback
            alert
            notice={error}
            onRefresh={
              connected && !locked
                ? (recovery) =>
                    void operation(async () => {
                      if (recovery !== 'reload')
                        return requestModelAction(call, update, undefined, {}, 'refresh');
                      try {
                        update(await call<FeatureData>('read'));
                      } catch {
                        throw new ModelActionError(modelNotice('', 'preferences'));
                      }
                    })
                : undefined
            }
          />
        ))}
      {connection === 'failed' &&
        showConnectionHelp &&
        !handlesDisconnect &&
        (!error || awaitingRead) && (
          <FloatingFeedback noticeKey="disconnected">
            <p role="status" data-connection-help>
              {tr('服务暂时没有响应，请检查 Palboo 是否正在运行。')}
            </p>
          </FloatingFeedback>
        )}
      <div
        className="feature-body"
        aria-busy={!connected && !(entry.id === 'board' && connection === 'failed')}
        data-reading-key={reading.current.token || entry.id}
        ref={body}
        inert={!active}
      >
        <FeatureContent
          key={progress ? String(value?.scope ?? '') : entry.id}
          headerActions={headerActions}
          inlinePluginSetup={entry.placement === 'desktop' || entry.placement === 'edge'}
          refreshIdentity={refreshIdentity}
          lastBoardRead={lastBoardRead.current}
          gitSession={gitSession}
          hasNotice={!!error || !connected}
          id={entry.id}
          reading={reading.current}
          value={displayValue}
          locked={
            locked || ((progress || entry.id === 'outline' || entry.id === 'next') && awaitingRead)
          }
          connected={connected}
          call={call}
          operation={operation}
          isModelSnapshotCurrent={() => readActivation === viewActivation.current}
          update={update}
        />
      </div>
    </section>
  );
}
