/* [INPUT]: 当前 owner 的聊天身份投影、可取消的 /features 读取、Reading 和可选标题操作槽。
 * [OUTPUT]: 固定 Git 窗格的提交、文件、工作树比较、标题操作与同聊天阅读位置交接。
 * [POS]: 把功能请求接入 mountGitHistory，宿主聊天识别与仓库解析由后台负责。
 * [PROTOCOL]: 变更时更新此头部，然后检查 AGENTS.md */
import { useLayoutEffect, useRef, useState, type KeyboardEvent } from 'react';
import { createPortal } from 'react-dom';
import { getLocale, subscribeLocale, tr } from '../../shared/i18n.js';
import { Icon } from '../../shared/icons/react';
import type { Reading } from '../../shared/features';
import type { FeatureCall } from '../content';
import { translate } from './content.js';
import { mountGitHistory } from './view.js';

type GitIdentity = { hostId: 'local'; threadId: string };
export type GitProjection = {
  status: 'ready' | 'noChat' | 'unavailable';
  chatIdentity?: GitIdentity | null;
};
export type GitSession = {
  observe?: (projection: GitProjection | null) => void;
  capture?: () => void;
  saveReading?: () => void;
};
type GitResult = { status: string; appearance?: unknown };
type GitQuery =
  | { limit: number }
  | { op: 'files'; commit: string }
  | { op: 'compare'; base: string; other: string };
type Page = 'list' | 'detail' | 'compare';
const PAGE_SIZE = 50;
const REFRESH_MS = 15_000;

export function GitHistoryFeature({
  state,
  connected,
  locked,
  call,
  refreshIdentity,
  session,
  reading,
  headerActions,
}: {
  state: GitProjection | null;
  connected: boolean;
  locked: boolean;
  call: FeatureCall;
  refreshIdentity?: () => Promise<void>;
  session?: GitSession;
  reading: Reading;
  headerActions?: HTMLElement;
}) {
  const root = useRef<HTMLDivElement>(null);
  const view = useRef<ReturnType<typeof mountGitHistory> | null>(null);
  const [page, setPage] = useState<Page>('list');
  const [busy, setBusy] = useState(false);
  const [paused, setPaused] = useState(false);
  const identity = state?.chatIdentity;
  const threadId =
    !locked && connected && state?.status === 'ready' && identity?.hostId === 'local'
      ? identity.threadId
      : '';
  const status = !connected
    ? 'disconnected'
    : locked
      ? 'transitioning'
      : !state || threadId
        ? 'loading'
        : state.status === 'noChat'
          ? 'noChat'
          : 'unavailable';

  useLayoutEffect(() => {
    if (!root.current) return;
    if (reading.git && (status === 'noChat' || (threadId && reading.git.threadId !== threadId))) {
      delete reading.git;
      session?.saveReading?.();
    }
    const previous = threadId && reading.git?.threadId === threadId ? reading.git : undefined;
    let limit = Math.max(PAGE_SIZE, Math.min(500, previous?.limit || PAGE_SIZE));
    let lastListRead = -Infinity;
    let fingerprint = '';
    let hidden = false;
    setPaused(false);
    async function query(options: GitQuery, signal: AbortSignal) {
      signal.throwIfAborted();
      const result = await call<GitResult>(
        'read',
        {
          data: { hostId: 'local', threadId, ...options },
        },
        signal,
      );
      signal.throwIfAborted();
      if (['noChat', 'notRepository', 'empty'].includes(result.status)) delete reading.git;
      // A detail query can discover a chat switch or a removed repository before the next list.
      if ('op' in options && (result.status === 'noChat' || result.status === 'notRepository')) {
        fingerprint = '';
        history.update(result);
      }
      if (result.status === 'noChat') void refreshIdentity?.();
      const { appearance, ...business } = result;
      return business.status ? business : { status: 'unavailable' };
    }
    async function list(nextLimit: number, signal: AbortSignal) {
      if (!threadId) return refreshIdentity?.();
      try {
        const result = await query({ limit: nextLimit }, signal);
        if (result.status === 'unavailable') return result;
        if (result.status === 'ready') limit = nextLimit;
        const key = JSON.stringify(result);
        if (key === fingerprint) return;
        fingerprint = key;
        return result;
      } finally {
        if (!signal.aborted) lastListRead = performance.now();
      }
    }
    const history = mountGitHistory(
      root.current,
      { status },
      {
        locale: getLocale(),
        reading: previous,
        onPageChange: headerActions ? setPage : undefined,
        onReadingChange: () => session?.saveReading?.(),
        onBusyChange: setBusy,
        onRefresh: locked ? undefined : (signal: AbortSignal) => list(limit, signal),
        onLoadMore: (signal: AbortSignal) => list(Math.min(500, limit + PAGE_SIZE), signal),
        onFiles: (commit: string, signal: AbortSignal) => query({ op: 'files', commit }, signal),
        onCompare: (base: string, other: string, signal: AbortSignal) =>
          query({ op: 'compare', base, other }, signal),
      },
    );
    view.current = history;
    const unsubscribe = subscribeLocale(() => history.setLocale(getLocale()));
    const capture = () => {
      const position = history.captureReading();
      if (threadId && position) reading.git = { threadId, limit, ...position };
    };
    if (session) {
      session.capture = capture;
      session.observe = (projection) => {
        if (!projection || (threadId && projection.chatIdentity?.threadId !== threadId)) {
          if (!hidden) {
            hidden = true;
            setPaused(true);
            history.cancelReads();
          }
          return;
        }
        const resumed = hidden;
        hidden = false;
        if (resumed) setPaused(false);
        if (threadId && (resumed || performance.now() - lastListRead >= REFRESH_MS))
          void history.refresh(false);
      };
    }
    if (threadId) void history.refresh();
    return () => {
      capture();
      if (session) {
        delete session.observe;
        delete session.capture;
      }
      unsubscribe();
      view.current = null;
      history.destroy();
    };
  }, [threadId, status, locked, call, refreshIdentity, headerActions, session, reading]);

  function escape(event: KeyboardEvent) {
    if (event.key === 'Escape' && view.current?.back()) {
      event.preventDefault();
      event.stopPropagation();
    }
  }
  const backLabel = translate(getLocale())(page === 'compare' ? '返回工作树目录' : '返回提交列表');
  return (
    <>
      {headerActions &&
        createPortal(
          <>
            {page !== 'list' && (
              <button
                type="button"
                aria-label={backLabel}
                title={backLabel}
                disabled={locked || paused}
                onKeyDown={escape}
                onClick={() => view.current?.back()}
              >
                <Icon name="back" />
              </button>
            )}
            <button
              type="button"
              data-refresh="git-history"
              aria-label={tr('刷新')}
              title={tr('刷新')}
              disabled={locked || paused}
              aria-disabled={locked || paused || busy}
              aria-busy={busy}
              style={busy ? { filter: 'opacity(.5)' } : undefined}
              onKeyDown={escape}
              onClick={() => {
                if (!locked && !busy) void view.current?.refresh();
              }}
            >
              <Icon name="refresh" />
            </button>
          </>,
          headerActions,
        )}
      <div ref={root} style={{ height: '100%', visibility: paused ? 'hidden' : undefined }} />
    </>
  );
}
