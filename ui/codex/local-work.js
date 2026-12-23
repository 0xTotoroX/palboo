/*
 * [INPUT]: 当前工作台关联的聊天根、已提交的 local-thread scope 与宿主轮次分页接口。
 * [OUTPUT]: 核对本机路由及本轮完成状态后读取完整问答；只缓存当前来源，拒绝上一轮及迟到结果。
 * [POS]: Work 下一步与最新回答大纲共享的本机只读适配。
 * [PROTOCOL]: 变更时更新此头部，然后检查 AGENTS.md。
 */
import { loadedRuntime, nativeScope } from './side-chat-native.js';

// 单次只读最新一轮。宿主以 full + itemLimit:null 补齐这一轮的分项分页。
function exchangeFromParts(turnKey, input, text) {
  if (
    typeof turnKey !== 'string' ||
    !turnKey ||
    !Array.isArray(input) ||
    typeof text !== 'string' ||
    !text.trim()
  )
    return undefined;
  const parts = input.filter((part) => part.type === 'text');
  if (!parts.length || parts.some((part) => typeof part.text !== 'string')) return undefined;
  const userText = parts.map((part) => part.text).join('\n');
  return userText.trim() ? { turnKey, userText, text, markdown: text } : undefined;
}

async function readExchange(rpc, id, expectedTurnId) {
  if (typeof rpc.getThreadExecutionState === 'function') {
    const execution = await rpc.getThreadExecutionState(id);
    const busy = execution?.inProgress;
    execution?.[Symbol.dispose]?.();
    if (busy === true) return { busy: true };
    if (busy !== false) return undefined;
  }
  if (typeof rpc.getLatestTurnMessages === 'function') {
    const turn = await Promise.resolve()
      .then(() => rpc.getLatestTurnMessages(id))
      .catch(() => null);
    try {
      if (turn?.status === 'inProgress') return { busy: true };
      if (!expectedTurnId || turn?.turnId === expectedTurnId) {
        if (['failed', 'interrupted'].includes(turn?.status)) return null;
        if (turn?.status === 'completed') {
          const exchange = exchangeFromParts(turn.turnId, turn.input, turn.response);
          if (exchange) return exchange;
        }
      }
    } finally {
      turn?.[Symbol.dispose]?.();
    }
  }
  if (!rpc.listThreadTurns || !rpc.getThreadExecutionState) return undefined;
  const page = await rpc.listThreadTurns(id, {
    cursor: null,
    limit: 1,
    sortDirection: 'desc',
    itemsView: 'full',
    itemLimit: null,
    itemSnapshot: 'latest',
    deferOutput: true,
    requestOptions: { timeoutMs: 3500 },
  });
  try {
    const { response } = page;
    if (!Array.isArray(response?.data) || response.data.length > 1) return undefined;
    const [turn] = response.data;
    if (!turn) return !expectedTurnId && response.nextCursor == null ? null : undefined;
    if (typeof turn.id !== 'string' || !turn.id) return undefined;
    if (turn.status === 'inProgress') return { busy: true };
    if (expectedTurnId && turn.id !== expectedTurnId) return undefined;
    if (['failed', 'interrupted'].includes(turn.status) || turn.error) return null;
    if (turn.status !== 'completed' || turn.itemsView !== 'full' || !Array.isArray(turn.items))
      return undefined;
    const lastUser = turn.items.findLastIndex((item) => item.type === 'userMessage');
    const lastAnswer = turn.items.findLastIndex(
      (item) =>
        item.type === 'agentMessage' &&
        (item.phase == null || item.phase === 'final_answer') &&
        item.delivery == null,
    );
    if (lastUser < 0 || lastAnswer <= lastUser) return undefined;
    return exchangeFromParts(turn.id, turn.items[lastUser].content, turn.items[lastAnswer].text);
  } finally {
    page?.[Symbol.dispose]?.();
  }
}

function routeHost(scope, id) {
  const { hostId, routeConversationId, pathname } = scope.value;
  // 新版主聊天的已提交 scope 可省略 hostId。仅采信同一聊天的原生本机路由。
  return (
    hostId ??
    (routeConversationId === id && pathname === '/local/' + encodeURIComponent(id)
      ? 'local'
      : undefined)
  );
}

export function createLocalWorkReader(getRuntime = loadedRuntime, getScope = nativeScope) {
  let entry;
  let expectedTurn;
  function invalidateExchange() {
    // Preserve the last reply identity for historical navigation while the latest read refreshes.
    if (entry) entry = { ...entry, expires: 0, pending: null };
  }
  function scopeFor(root, id) {
    if (!root?.isConnected || !id || root.closest('[data-tab-id^="sidechat:"]')) return null;
    const scope = getScope(root);
    return scope?.value?.routeKind === 'local-thread' &&
      scope.value.conversationId === id &&
      !scope.value.workSideChat &&
      (!scope.value.hostId || scope.value.hostId === 'local')
      ? scope
      : null;
  }
  function prepare(root, id, fresh = false) {
    const scope = scopeFor(root, id);
    if (!scope) {
      entry = null;
      return null;
    }
    if (entry?.root !== root || entry.scope !== scope || entry.id !== id)
      entry = { root, id, scope, expires: 0 };
    if (entry.pending) return entry.pending;
    if (!fresh && entry.expires > Date.now()) return null;
    const target = entry;
    let timer;
    const deadline = new Promise((done) => {
      timer = setTimeout(done, 3800);
    });
    target.pending = Promise.race([
      deadline,
      (async () => {
        const runtime = await getRuntime();
        const hostKey = runtime.c.tl5a?.exports?.qX;
        const host = () =>
          scope.value.hostId ?? (hostKey && scope.get(hostKey, id)) ?? routeHost(scope, id);
        if (entry !== target || scopeFor(root, id) !== scope || host() !== 'local') return;
        const manager = runtime.c.Dgwo?.exports?.V?.(scope, 'local');
        if (!manager) return;
        target.host = host;
        target.manager = manager;
        const turnId = expectedTurn?.threadId === id ? expectedTurn.turnId : undefined;
        const exchange = await readExchange(manager, id, turnId);
        if (entry === target && scopeFor(root, id) === scope && host() === 'local') return exchange;
      })(),
    ])
      .finally(() => clearTimeout(timer))
      .catch(() => undefined)
      .then((exchange) => {
        if (entry !== target) return false;
        if (
          expectedTurn?.threadId === id &&
          (exchange === null || exchange?.turnKey === expectedTurn.turnId)
        )
          expectedTurn = undefined;
        // 重挂载或阶段回读同一份问答时保留 Markdown 标题缓存的弱引用身份。
        if (
          !exchange?.turnKey ||
          target.value?.turnKey !== exchange.turnKey ||
          target.value.text !== exchange.text ||
          target.value.userText !== exchange.userText
        )
          target.value = exchange;
        target.expires = Date.now() + (exchange && !exchange.busy ? 15000 : 1300);
        target.pending = null;
        return true;
      });
    return target.pending;
  }
  return {
    prepare,
    isLocal(root, id) {
      const scope = scopeFor(root, id);
      if (!scope) return false;
      const resolved = entry?.scope === scope ? entry.host?.() : undefined;
      return (resolved ?? routeHost(scope, id)) === 'local';
    },
    peek(root, id) {
      return entry?.root === root &&
        entry.id === id &&
        scopeFor(root, id) === entry.scope &&
        entry.host?.() === 'local'
        ? entry.value
        : undefined;
    },
    // 显式选择历史回复才查它的身份页与正文；到达宿主自己的十页上限即用页面。
    async historical(root, id, key, current) {
      const target = entry;
      const rpc = target?.manager;
      const deadline = Date.now() + 3800;
      const matches = () =>
        Date.now() <= deadline &&
        entry === target &&
        root === target.root &&
        id === target.id &&
        scopeFor(root, id) === target.scope &&
        target.host() === 'local' &&
        current();
      if (!rpc?.listThreadItems || !rpc.listThreadTurns || !matches()) return undefined;
      const options = { priority: 'background', timeoutMs: 3500 };
      let cursor = null;
      const seen = new Set();
      for (let i = 0; i < 10 && matches(); i++) {
        const page = await rpc.listThreadTurns(id, {
          cursor,
          limit: 100,
          sortDirection: 'desc',
          itemsView: 'notLoaded',
          requestOptions: options,
        });
        try {
          if (!matches()) return undefined;
          const turns = page.response.data.filter((t) => t.id === key);
          if (turns.length) {
            if (turns.length !== 1 || turns[0].status !== 'completed' || turns[0].error)
              return null;
            break;
          }
          cursor = page.response.nextCursor;
          if (!cursor || seen.has(cursor) || i === 9) return undefined;
          seen.add(cursor);
        } finally {
          page?.[Symbol.dispose]?.();
        }
      }
      cursor = null;
      seen.clear();
      while (matches()) {
        const page = await rpc.listThreadItems(id, key, {
          cursor,
          limit: 16,
          sortDirection: 'desc',
          requestOptions: options,
        });
        try {
          if (!matches()) return undefined;
          // 此接口将每个倒序分页按时间正序返回。
          const answer = page.items.findLast(
            (item) =>
              item.type === 'agentMessage' &&
              (item.phase == null || item.phase === 'final_answer') &&
              item.delivery == null,
          );
          if (answer?.text?.trim()) return answer.text;
          cursor = page.nextCursor;
          if (!cursor || seen.has(cursor)) return undefined;
          seen.add(cursor);
        } finally {
          page?.[Symbol.dispose]?.();
        }
      }
    },
    clear({ preserveTurn = false } = {}) {
      entry = null;
      if (!preserveTurn) expectedTurn = undefined;
    },
    pageChanged(mutations) {
      if (!entry?.value?.turnKey) return;
      const turn = '[data-content-search-turn-key]';
      const newest = entry.value.turnKey;
      const belongs = (node) =>
        node instanceof Element &&
        !node.closest(
          '[data-palboo-outline-reply],[data-palboo-side-chat],[data-companion-stepwise-root],[data-palboo-features-root]',
        );
      const affected = mutations.some((m) => {
        const target = m.target.nodeType === Node.ELEMENT_NODE ? m.target : m.target.parentElement;
        if (!entry.root.contains(target) || !belongs(target)) return false;
        if (m.type === 'characterData')
          return target.closest(turn)?.getAttribute('data-content-search-turn-key') === newest;
        return [...m.addedNodes, ...m.removedNodes].some(
          (node) =>
            (node.nodeType === Node.TEXT_NODE || belongs(node)) &&
            (target.closest(turn)?.getAttribute('data-content-search-turn-key') === newest ||
              (node instanceof Element && (node.matches(turn) || node.querySelector(turn)))),
        );
      });
      if (!affected) return;
      if (entry.pending) invalidateExchange();
      else entry.expires = 0;
    },
    changed(event, threadId = entry?.id) {
      if (!threadId || (event.source && event.source !== window) || event.data?.hostId !== 'local')
        return false;
      const data = event.data;
      const notice = data.method ? data : data.notification;
      if (
        data.type !== 'codex-app-server-connection-changed' &&
        !(
          data.type === 'mcp-notification' &&
          (notice?.method === 'account/updated' ||
            (notice?.params?.threadId === threadId &&
              [
                'turn/started',
                'turn/completed',
                'thread/rollback',
                'thread/status/changed',
                'thread/compacted',
                'thread/closed',
              ].includes(notice.method)))
        )
      )
        return false;
      const method = notice?.method || data.type;
      if (
        [
          'account/updated',
          'thread/closed',
          'thread/rollback',
          'codex-app-server-connection-changed',
        ].includes(method)
      ) {
        if (!entry && !expectedTurn) return false;
        expectedTurn = undefined;
        entry = null;
      } else {
        // 宿主通知可能先于只读快照，期间只接受通知对应的轮次。
        const turnId = notice?.params?.turn?.id;
        if (method === 'turn/started' && typeof turnId === 'string' && turnId)
          expectedTurn = { threadId, turnId };
        invalidateExchange();
      }
      return true;
    },
  };
}

export const localWork = createLocalWorkReader();
