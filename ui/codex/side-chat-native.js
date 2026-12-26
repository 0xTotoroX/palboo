/*
 * [INPUT]: 已加载 Rspack 模块、已提交 React 树、两版右侧专用、分区或统一标签控制器和 side-chat-attachment 适配。
 * [OUTPUT]: 已加载的宿主运行时、已提交节点路径、原生 scope、右侧活动标签与本机路由归属 及独立主聊天接力接口。
 * [POS]: ChatGPT 私有接口兼容边界；未知结构拒绝，不修改 App 包。
 * [PROTOCOL]: 变更时更新此头部，然后检查 AGENTS.md。
 */
import {
  cloudConversationState,
  cloudReferenceField,
  cloudReferenceTarget,
  registerCloudReference,
} from './side-chat-cloud-reference.js';
import { tr } from '../shared/i18n.js';
import { localSideHistory, cloudSideHistory } from './side-chat-history.js';
import { attachLocalSideChatText, sideChatTextHash } from './side-chat-attachment.js';

const unsupported = () => Error(tr('当前宿主不支持此侧聊操作。'));
let loader;
export async function loadedRuntime() {
  if (!loader)
    loader = (async () => {
      // 只导入本页已执行的入口，ESM 返回同一个实例；不加载猜测的懒加载块。
      for (const script of [...document.scripts].reverse().slice(0, 8)) {
        if (!/^app:\/\/-\/assets\/[^/]+\.js$/.test(script.src)) continue;
        const module = await import(/* @vite-ignore */ script.src);
        const runtime = module.__webpack_require__;
        if (typeof runtime === 'function' && runtime.c && runtime.m) return runtime;
      }
      throw unsupported();
    })().catch((error) => {
      loader = null;
      throw error;
    });
  return loader;
}

// DOM 指针可能指向 alternate。沿当前发布树验证每条父子边，不使用过期 hook。
export function nativePath(element) {
  // ProseMirror 自己创建 editor DOM；从最近的 React 承载节点开始。
  let first;
  for (let node = element, depth = 0; node && depth < 30; node = node.parentElement, depth++) {
    const key = Object.getOwnPropertyNames(node).find((key) => key.startsWith('__reactFiber$'));
    if (key) {
      first = node[key];
      break;
    }
  }
  const previous = [],
    seen = new Set();
  for (let node = first; node && previous.length < 1024; node = node.return) {
    if (seen.has(node)) return null;
    seen.add(node);
    previous.push(node);
  }
  let current = previous.at(-1)?.stateNode?.current;
  if (!current) return null;
  const path = [current];
  for (const expected of previous.slice(0, -1).reverse()) {
    let child = current.child,
      count = 0;
    while (child && child !== expected && child !== expected.alternate && count++ < 2000)
      child = child.sibling;
    if (!child || (child !== expected && child !== expected.alternate)) return null;
    path.push(child);
    current = child;
  }
  return path.reverse();
}

export function nativeScope(
  element,
  accepts = (value) => !!value.value?.routeKind,
  memoScope = null,
) {
  for (const fiber of nativePath(element) || []) {
    const candidates = [fiber.memoizedProps?.value];
    let hook = fiber.memoizedState;
    for (let i = 0; hook && i < 150; i++, hook = hook.next) {
      const state = hook.memoizedState;
      candidates.push(state?.current);
      // 新版 ComposerScope 来自 useMemo。只采信指定的 scope，避免把侧聊编辑器当作父聊天。
      if (memoScope && Array.isArray(state) && state[0]?.scope === memoScope)
        candidates.push(state[0]);
    }
    for (const value of candidates) {
      if (
        value &&
        Object.hasOwn(value, 'node') &&
        Object.hasOwn(value, 'scope') &&
        typeof value.get === 'function' &&
        typeof value.set === 'function' &&
        accepts(value)
      )
        return value;
    }
  }
  return null;
}

export async function openSideChatAdapter(target) {
  const runtime = await loadedRuntime();
  return sideChatAdapter(target, runtime);
}

// 与宿主历史接力读取同一分支。已渲染的轮次优先，缓存转换沿用对应版本的选项。
function cloudRenderedTurns(runtime, scope, id) {
  const rendered = runtime.c.ISgP?.exports;
  const key = rendered?.Op ?? rendered?.O;
  if (!key) throw unsupported();
  const turns = scope.get(key, id);
  if (turns != null) return turns;

  const { c } = runtime;
  const [cache, renderer] = !rendered.Op
    ? [c.lBzi, c.zyJC]
    : c.pio6?.exports?.chatGptConversationQueryById$
      ? [c.pio6, c.hOMU]
      : [c.CKur, c.oUDT];
  const query = cache?.exports?.chatGptConversationQueryById$;
  const convert = renderer?.exports?.hd;
  const orders = runtime.c.zbjM?.exports?.B;
  const data = query && scope.query.getData(query, id);
  if (!data || typeof convert !== 'function' || !orders) throw unsupported();
  const options = { streamingOrders: scope.get(orders, id) };
  if (rendered.Op) {
    const lookup = runtime.c.sQ4r?.exports?.Y;
    if (typeof lookup !== 'function') throw unsupported();
    options.modelLookup = lookup(scope.get, id);
  }
  return convert(data, options);
}

const localPath = (id) => '/local/' + encodeURIComponent(id);
function verifiedLocalRoute(value) {
  return (
    value?.routeKind === 'local-thread' &&
    value.routeTemplate === '/local/:conversationId' &&
    !!value.conversationId &&
    value.routeConversationId === value.conversationId &&
    value.pathname === localPath(value.conversationId)
  );
}

// 新版路由可省略 hostId。已有主机归属优先，不能拿本机路径覆盖远程主机。
export function localThreadHost(runtime, scope) {
  if (!scope?.value.conversationId) return null;
  const { value } = scope;
  if (value.hostId != null) return value.hostId;
  const key = runtime.c.tl5a?.exports?.qX;
  if (key) return scope.get(key, value.conversationId);
  const routes = runtime.c.V3rO?.exports;
  const resolve = compactRightPanel(runtime) ? routes?.z : routes?.zd;
  const host =
    value.clientThreadId && typeof resolve === 'function'
      ? resolve(scope.get, value.conversationId, value.clientThreadId)
      : null;
  return host ?? (verifiedLocalRoute(value) ? 'local' : null);
}

// 26.1212 的右侧专用控制器和编辑器改用短导出名。先核对面板接口，避免误读旧版的同名字段。
function compactRightPanel(runtime) {
  const panels = runtime.c.XXJV?.exports;
  return !panels?.W3 && typeof panels?.W === 'function' && !!runtime.c.ZU27?.exports?.I;
}

export function activeRightTab(target, scope, controller) {
  if (
    controller.panelId !== 'right' ||
    target.panel.dataset.appShellTabPanelController !== 'right' ||
    target.panel.closest('[data-app-shell-focus-area]')?.dataset.appShellFocusArea !== 'right-panel'
  )
    return null;
  const tab = scope.get(controller.tabById$, target.tabId);
  const active = scope.get(controller.activeTab$);
  return tab?.tabId === target.tabId &&
    active?.tabId === target.tabId &&
    active.contentInstance === tab.contentInstance
    ? tab
    : null;
}

function sidePanel(target, scope, runtime, panels, compact) {
  const getController = compact ? null : (panels.getThreadPanelTabController ?? panels.A0);
  if (typeof getController !== 'function') {
    const right = runtime.c.ZU27?.exports;
    const controller = compact ? right?.I : right?.It;
    if (!controller?.tabById$ || !controller.activeTab$) throw unsupported();
    const rightTab = () => activeRightTab(target, scope, controller);
    return { controller, rightTab };
  }
  const controller = getController('right');
  const bottom = getController('bottom');
  if (!controller?.tabById$ || !bottom?.tabById$) throw unsupported();
  // 新宿主对两个位置返回同一控制器，实际归属由标签位置查询确认。
  const rightTab = () => {
    const rightOnly =
      controller === bottom
        ? typeof panels.KE === 'function' && panels.KE(scope, target.tabId) === 'right'
        : !scope.get(bottom.tabById$, target.tabId);
    return rightOnly ? scope.get(controller.tabById$, target.tabId) : null;
  };
  return { controller, rightTab };
}

export function sideChatAdapter(target, runtime) {
  const panels = runtime.c.XXJV?.exports;
  const manager = runtime.c.Dgwo?.exports;
  const scope = nativeScope(target.panel);
  const compact = compactRightPanel(runtime);
  if (!scope || (!compact && typeof panels?.W3 !== 'function')) throw unsupported();
  const hideRight = (owner) => (compact ? panels.W(owner) : panels.W3(owner, 'right'));
  const { controller, rightTab } = sidePanel(target, scope, runtime, panels, compact);
  const tab = rightTab();
  const content = tab?.props?.content;
  if (!content) throw unsupported();
  const cloud = content.kind === 'work-side-conversation';
  const id = cloud ? content.sideChat?.conversationId : content.conversationId;
  const parent = { ...scope.value };
  const canonical = (value) =>
    runtime.c.aFoA?.exports?.kc((...args) => scope.get(...args), value) ?? value;
  const parentId = cloud ? canonical(parent.conversationId) : parent.conversationId;
  if (
    !id ||
    !parent.conversationId ||
    !tab.contentInstance ||
    (cloud
      ? target.tabId !== `sidechat:work:${content.sideChat.clientThreadId}` ||
        parent.routeKind !== 'chatgpt-thread' ||
        canonical(content.sideChat.parentConversationId) !== parentId
      : content.kind !== 'side-conversation' ||
        target.tabId !== `sidechat:${id}` ||
        content.persistent !== true ||
        content.hostId !== 'local' ||
        parent.routeKind !== 'local-thread' ||
        typeof manager?.V !== 'function')
  )
    throw unsupported();
  const localHost = (candidate) => localThreadHost(runtime, candidate);
  if (!cloud && localHost(scope) !== content.hostId) throw unsupported();
  const instance = tab.contentInstance;
  const account = cloud ? content.sideChat : null;
  const accountModule = runtime.c.SPnB?.exports;
  const currentAccount = () =>
    !cloud ||
    (accountModule &&
      scope.get(accountModule.chatGptAuthenticatedAccountId$) === account.accountId &&
      scope.get(accountModule.o8) === account.userId);
  const sameParent = (candidate) =>
    !!candidate &&
    (cloud ? canonical(candidate.value.conversationId) : candidate.value.conversationId) ===
      parentId &&
    candidate.value.routeKind === parent.routeKind &&
    !candidate.value.workSideChat &&
    (cloud || localHost(candidate) === content.hostId) &&
    currentAccount();
  const current = () =>
    target.panel.isConnected &&
    sameParent(nativeScope(target.panel)) &&
    rightTab()?.contentInstance === instance;
  const rpc = cloud ? null : manager.V(scope, content.hostId);
  if (
    !cloud &&
    ['getConversation', 'getThreadExecutionState', 'listThreadTurns'].some(
      (name) => typeof rpc?.[name] !== 'function',
    )
  )
    throw unsupported();
  const matchesDestination = (editor) =>
    editor?.isConnected &&
    !editor.closest(
      '[role="tabpanel"][data-tab-id^="sidechat:"],[data-app-shell-active-page="false"]',
    ) &&
    sameParent(nativeScope(editor));
  const mainEditors = () =>
    [
      ...document.querySelectorAll(
        '.ProseMirror[contenteditable="true"],[data-codex-composer][contenteditable="true"],textarea',
      ),
    ].filter(
      (editor) =>
        editor.getBoundingClientRect().width > 0 &&
        !editor.closest(
          '[hidden],[inert],[aria-hidden="true"],[data-app-shell-active-page="false"],[data-app-shell-focus-area="right-panel"],[data-app-shell-focus-area="bottom-panel"],[data-palboo-features-root],[data-companion-stepwise-root],section[role="dialog"]',
        ),
    );
  const mainUnchanged = () => {
    const editors = mainEditors();
    return editors.length === 1 && matchesDestination(editors[0]);
  };
  let independentId = null,
    navigated = false;
  const bus = runtime.c.TL6G?.exports?.O1;
  const route = runtime.c.DBCl?.exports?._RT ?? (verifiedLocalRoute(parent) ? localPath : null);
  const cloudState = cloudConversationState(runtime);
  const independentMatches = (editor) => {
    const next = nativeScope(editor);
    return (
      editor?.isConnected &&
      currentAccount() &&
      !next?.value.workSideChat &&
      !editor.closest(
        '[role="tabpanel"][data-tab-id^="sidechat:"],[data-app-shell-active-page="false"]',
      ) &&
      !!next &&
      (cloud
        ? canonical(next.value.conversationId) === canonical(independentId)
        : next.value.conversationId === independentId) &&
      next.value.routeKind === parent.routeKind &&
      (cloud || localHost(next) === content.hostId)
    );
  };
  // thread/start 或 inject_items 的宿主通知可能先于 RPC 返回打开新聊天。
  const independentPosition = () => {
    const editors = mainEditors();
    if (!editors.length || (editors.length === 1 && !nativeScope(editors[0])?.value.conversationId))
      return null;
    return independentId && editors.length === 1 && independentMatches(editors[0])
      ? 'destination'
      : 'other';
  };
  return {
    kind: cloud ? 'cloud' : 'local',
    id,
    title: tab.title || '',
    parentId: parent.conversationId,
    current,
    matchesDestination: (editor) =>
      navigated ? independentMatches(editor) : matchesDestination(editor),
    mainUnchanged,
    independentPosition,
    async attachText(editor, text, preview, guard, onWrite) {
      if (cloud) {
        const destination = nativeScope(editor);
        const destinationId = destination?.value.conversationId;
        if (!destinationId || !cloudReferenceField(runtime) || !globalThis.crypto?.subtle)
          return false;
        const reference = `palboo-side-handoff/${await sideChatTextHash(text)}`;
        guard();
        if (
          nativeScope(editor) !== destination ||
          destination.value.conversationId !== destinationId ||
          !sameParent(destination)
        )
          throw Error(tr('目标聊天或草稿已变化，已停止写入。'));
        registerCloudReference(runtime, destination, destinationId, text, { reference, onWrite });
        return true;
      }
      const scopes = runtime.c.Sd8U?.exports;
      const composerScope = compact ? scopes?.P : scopes?.PR;
      const readComposer = () =>
        nativeScope(editor, (value) => value.value?.kind === 'local', composerScope);
      const composer = readComposer();
      return attachLocalSideChatText(
        runtime,
        composer,
        text,
        preview,
        () => {
          guard();
          if (
            readComposer() !== composer ||
            !(navigated ? independentMatches(editor) : matchesDestination(editor)) ||
            composer?.value.conversationId !== (navigated ? independentId : parentId)
          )
            throw Error(tr('目标聊天或草稿已变化，已停止写入。'));
        },
        onWrite,
      );
    },
    async localState() {
      const conversation = await rpc.getConversation(id);
      let state;
      try {
        state = conversation
          ? {
              id: conversation.id,
              title: conversation.title ?? null,
              ephemeral: conversation.ephemeral,
              requests: conversation.requests?.length || 0,
            }
          : null;
      } finally {
        conversation?.[Symbol.dispose]?.();
      }
      const execution = await rpc.getThreadExecutionState(id);
      try {
        return state && typeof execution?.inProgress === 'boolean'
          ? { ...state, busy: execution.inProgress || state.requests > 0 }
          : null;
      } finally {
        execution?.[Symbol.dispose]?.();
      }
    },
    async history(check = () => {}, cutoff = null) {
      check();
      if (!current()) throw unsupported();
      if (cloud) {
        if (cutoff) {
          const turns = cloudRenderedTurns(runtime, scope, id);
          return cloudSideHistory(turns, runtime.c.kkdx?.exports?.o, cutoff);
        }
        const read = runtime.c.k675?.exports?.I;
        if (typeof read !== 'function') throw unsupported();
        // 空选项取消默认三轮/2000字截断；读取当前分支而不是虚拟滚动 DOM。
        const history = read(scope, id, {});
        if (
          history?.conversationId !== id ||
          !Array.isArray(history.priorConversation?.conversation)
        )
          throw unsupported();
        return history.priorConversation.conversation;
      }
      return localSideHistory(
        rpc,
        id,
        () => {
          check();
          if (!current()) throw unsupported();
        },
        cutoff,
      );
    },
    prepareIndependent() {
      const handlers = bus?.handlers;
      const listeners = handlers?.['navigate-to-route'];
      const canNavigate =
        typeof handlers?.has === 'function'
          ? handlers.has('navigate-to-route')
          : listeners instanceof Set && listeners.size > 0;
      if (
        !current() ||
        typeof bus?.dispatchHostMessage !== 'function' ||
        !canNavigate ||
        typeof controller.closeTab !== 'function'
      )
        throw unsupported();
      // Do not close the side tab while another main editor (for example an
      // in-place message edit) would make navigation/draft ownership ambiguous.
      const editors = mainEditors();
      if (editors.length && (editors.length !== 1 || !matchesDestination(editors[0])))
        throw Error(tr('无法确认原主聊天输入框。'));
      if (cloud) {
        if (
          typeof runtime.c.OOaz?.exports?.co !== 'function' ||
          typeof cloudState?.iF !== 'function' ||
          typeof runtime.c.jAnS?.exports?.mv !== 'function' ||
          !cloudReferenceTarget(runtime, scope, parent.conversationId)
        )
          throw unsupported();
      } else if (
        typeof route !== 'function' ||
        route('palboo-probe') !== '/local/palboo-probe' ||
        typeof rpc.sendRequest !== 'function'
      )
        throw unsupported();
    },
    async createIndependent(title, transcript, check, onStart = () => {}) {
      if (!current()) throw unsupported();
      if (cloud) {
        independentId = runtime.c.OOaz.exports.co();
        if (!independentId || [canonical(id), parentId].includes(canonical(independentId)))
          throw unsupported();
        return cloudReferenceTarget(runtime, scope, independentId);
      }
      const options = { timeoutMs: 15000 };
      const { thread: source } = await rpc.sendRequest(
        'thread/read',
        { threadId: id, includeTurns: false },
        options,
      );
      await check(false);
      if (
        source?.id !== id ||
        source.ephemeral !== false ||
        typeof source.cwd !== 'string' ||
        !source.cwd.startsWith('/')
      )
        throw unsupported();

      // 普通主聊天使用宿主的默认权限和工具。只从侧聊继承项目位置，不继承模型历史。
      onStart();
      const { thread } = await rpc.sendRequest(
        'thread/start',
        {
          cwd: source.cwd,
          ...(source.projectId ? { projectId: source.projectId } : {}),
          ephemeral: false,
          historyMode: 'paginated',
          threadSource: 'user',
        },
        options,
      );
      if (
        typeof thread?.id !== 'string' ||
        !thread.id ||
        thread.id === id ||
        thread.id === parentId ||
        thread.ephemeral !== false ||
        thread.canAcceptDirectInput === false ||
        thread.forkedFromId != null ||
        thread.attachedToThreadId != null ||
        thread.turns?.length !== 0
      )
        throw Error(tr('独立聊天未完整准备，原侧聊已保留。'));
      independentId = thread.id;
      await check(true);
      if (transcript) {
        // 只给新聊天追加一份参考资料。不会生成用户回合、触发模型或继承侧聊指令。
        await rpc.sendRequest(
          'thread/inject_items',
          {
            threadId: thread.id,
            items: [
              {
                type: 'message',
                role: 'user',
                content: [{ type: 'input_text', text: transcript }],
              },
            ],
          },
          options,
        );
        await check(true);
      }
      await rpc.sendRequest('thread/name/set', { threadId: thread.id, name: title }, options);
      await check(true);
      return { kind: 'local', id: independentId };
    },
    prepareCloudDestination(reference) {
      if (!cloud) return;
      if (
        !current() ||
        !independentId ||
        scope.get(runtime.c.aFoA.exports.CL, independentId) ||
        scope.get(cloudState.Jv, independentId) != null
      )
        throw unsupported();
      cloudState.iF(scope, independentId, {
        hideFromHistory: false,
        isDoNotRemember: scope.get(cloudState.Ik, id),
      });
      if (reference) registerCloudReference(runtime, scope, independentId, reference);
    },
    close() {
      if (!current()) throw unsupported();
      controller.closeTab(scope, target.tabId, { recordCloseUndo: false });
    },
    isClosed: () =>
      scope.get(controller.tabById$, target.tabId) == null && !target.panel.isConnected,
    closedParent() {
      hideRight(scope);
      if (!mainUnchanged()) throw Error(tr('目标聊天或草稿已变化，已停止写入。'));
    },
    navigateIndependent() {
      if (!currentAccount() || !independentId) throw unsupported();
      if (!cloud && independentPosition() === 'destination') {
        navigated = true;
        return;
      }
      hideRight(scope);
      if (!mainUnchanged()) throw Error(tr('目标聊天或草稿已变化，已停止写入。'));
      navigated = true;
      bus.dispatchHostMessage({
        type: 'navigate-to-route',
        path: cloud ? runtime.c.jAnS.exports.mv(independentId) : route(independentId),
      });
      const recent = runtime.c.fKdM?.exports?.v;
      if (recent) scope.query.invalidate(recent);
    },
    async promoted(editor) {
      if (!independentMatches(editor)) return false;
      if (cloud) return true;
      const conversation = await manager
        .V(nativeScope(editor), content.hostId)
        .getConversation(independentId);
      try {
        return (
          conversation?.id === independentId &&
          conversation.ephemeral === false &&
          conversation.sideConversation !== true
        );
      } finally {
        conversation?.[Symbol.dispose]?.();
      }
    },
    revealParent() {
      if (!current()) throw unsupported();
      // 原生全宽侧栏可能隐藏父输入框；只收起面板，标签和来源草稿都保留。
      hideRight(scope);
    },
    finish(editor) {
      if (!matchesDestination(editor)) throw unsupported();
      hideRight(nativeScope(editor));
    },
  };
}
