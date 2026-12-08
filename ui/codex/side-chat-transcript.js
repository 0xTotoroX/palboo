/* [INPUT]: 已核对的本地或账号隔离的 Work 独立会话 ID、选定范围内的可见问答、宿主正文滚动区。
 * [OUTPUT]: 按会话保存并恢复的只读历史消息，挂在原生新消息之前。
 * [POS]: Palboo 正文投影；不伪造原生轮次、编辑草稿或处理发送。
 * [PROTOCOL]: 变更时核对 ui/codex/AGENTS.md。 */
import React from 'react';
import { createRoot } from 'react-dom/client';
import Markdown from 'react-markdown';
import remarkGfm from 'remark-gfm';
import { nativeScope, loadedRuntime } from './side-chat-native.js';
import {
  cloudReferenceField,
  cloudReferenceTarget,
  transcriptKey,
  registerCloudReference,
  quoteTile,
  referenceId,
  updateReferenceTiles,
} from './side-chat-cloud-reference.js';
import { tr } from '../shared/i18n.js';

const database = 'palboo-side-transcripts-' + (PALBOO_DEVELOPMENT ? 'dev' : 'app');
const scroll = '.thread-scroll-container';
const body = '[data-thread-user-message-navigation-content]';
const sidePanels =
  '[role="tabpanel"][data-tab-id^="sidechat:"],[data-app-shell-focus-area="right-panel"],[data-app-shell-focus-area="bottom-panel"]';
const inactive = '[data-app-shell-active-page="false"],[inert],[hidden],[aria-hidden="true"]';

function openDatabase() {
  return new Promise((resolve, reject) => {
    const request = indexedDB.open(database, 1);
    request.onupgradeneeded = () => request.result.createObjectStore('threads');
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });
}

function access(db, mode, run) {
  return new Promise((resolve, reject) => {
    const tx = db.transaction('threads', mode);
    const request = run(tx.objectStore('threads'));
    tx.oncomplete = () => resolve(request.result);
    tx.onabort = () => reject(tx.error || Error(tr('无法保存侧聊记录。')));
  });
}

const h = React.createElement;
// 历史图片只保留名称；展示问答本身不会向第三方请求资源。
const components = {
  img: ({ alt }) => alt || tr('图片'),
  a: ({ href, children }) =>
    /^(?:https?:\/\/|mailto:)/i.test(href ?? '')
      ? h('a', { href, target: '_blank', rel: 'noopener noreferrer' }, children)
      : h('span', null, children),
};
// 先在脱离宿主的节点中完成 Markdown 布局树，再一次挂入正文。
function Transcript({ turns, onReady }) {
  React.useLayoutEffect(onReady, [onReady]);
  return turns.flatMap(({ user, assistant }, index) => [
    user &&
      h(
        'div',
        { key: 'q' + index, 'data-speaker': 'user', role: 'group', 'aria-label': tr('用户') },
        user,
      ),
    assistant &&
      h(
        'div',
        { key: 'a' + index, 'data-speaker': 'assistant', role: 'group', 'aria-label': tr('助手') },
        h(Markdown, { remarkPlugins: [remarkGfm], components, skipHtml: true }, assistant),
      ),
  ]);
}

function readingPosition(root) {
  const top = root.scrollTop;
  return { top, bottom: root.scrollHeight - root.clientHeight - top <= 2 };
}
function restorePosition(root, position) {
  if (!position || !root.clientHeight) return;
  const top = position.bottom ? root.scrollHeight - root.clientHeight : position.top;
  if (Math.abs(root.scrollTop - top) > 1) root.scrollTo({ top, behavior: 'instant' });
}

export function installSideTranscripts(getRuntime = loadedRuntime) {
  const ids = new Set();
  const views = new Map();
  const positions = new Map();
  let db,
    runtime,
    timer,
    closed = false;
  const ready = openDatabase().then(async (opened) => {
    db = opened;
    if (closed) return db.close();
    for (const id of await access(db, 'readonly', (s) => s.getAllKeys())) ids.add(id);
    if (ids.size) activate();
  });
  // 没有独立聊天时，存储不可用不影响普通侧聊。显式保存再向用户报告失败。
  ready.catch(() => {});

  const armed = new Set(),
    watching = new Map();
  let stopAccount;
  function targetAt(root, retained = false) {
    if (!root.isConnected || root.closest(sidePanels) || (!retained && root.closest(inactive)))
      return null;
    const scope = nativeScope(root);
    const value = scope?.value;
    if (!value?.conversationId || value.workSideChat || value.placement === 'side') return null;
    const id = value.conversationId;
    if (value.routeKind === 'chatgpt-thread') return cloudReferenceTarget(runtime, scope, id);
    const key = runtime.c.tl5a?.exports?.qX;
    return value.routeKind === 'local-thread' &&
      (value.hostId ?? (key && scope.get(key, id))) === 'local'
      ? { kind: 'local', id }
      : null;
  }
  function keyAt(root, retained = false) {
    const target = targetAt(root, retained);
    if (!target) return null;
    const key = transcriptKey(target);
    if (ids.has(key)) return key;
    if (target.kind === 'cloud') {
      const client = nativeScope(root).get(runtime.c.aFoA.exports.Dg, target.id);
      if (client) {
        const original = transcriptKey({ ...target, id: client });
        if (ids.has(original)) return original;
      }
    }
    return null;
  }

  // 首次发送后 Work 会换成服务器 ID。保存同账号的指针，重开应用也能找回记录。
  function watchAlias(scope, target, sourceKey) {
    if (watching.has(sourceKey)) return;
    const account = runtime.c.SPnB.exports;
    const settledKey = 'sent/' + sourceKey;
    if (ids.has(settledKey)) return;
    let writing = false;
    const stop = scope.watch(({ get }) => {
      const matches =
        get(account.chatGptAuthenticatedAccountId$) === target.accountId &&
        get(account.o8) === target.userId;
      if (!matches) {
        // Work 的草稿按聊天 ID 寻址；切换账号时立即移除仅属于旧账号的引用。
        const field = cloudReferenceField(runtime);
        const items = field && scope.get(field, target.id);
        if (items?.some((item) => item.id === referenceId(target.id)))
          scope.set(
            field,
            target.id,
            items.filter((item) => item.id !== referenceId(target.id)),
          );
        armed.delete(sourceKey);
      }
      const server = get(runtime.c.aFoA.exports.CL, target.id);
      if (matches && server && server !== target.id && !writing) {
        const alias = transcriptKey({ ...target, id: server });
        writing = true;
        void access(db, 'readwrite', (store) => {
          store.put(server, settledKey);
          return store.put({ sourceKey }, alias);
        })
          .then(() => {
            if (closed) return;
            announce(settledKey);
            announce(alias);
            watching.get(sourceKey)?.();
            watching.delete(sourceKey);
          })
          .catch(() => {
            writing = false;
          });
      }
      schedule();
    });
    watching.set(sourceKey, stop);
  }

  function slot(root) {
    return root.matches(scroll) ? root.querySelector(body) || root : root.parentElement;
  }
  function remove(root, view) {
    views.delete(root);
    if (view.onScroll) root.removeEventListener('scroll', view.onScroll);
    view.react?.unmount();
    view.section?.remove();
  }
  function prependTranscript(root, view, sourceKey, section) {
    const native = readingPosition(root);
    const before = root.scrollHeight;
    view.parent.prepend(section);
    // 宿主可能先按不含侧聊的高度恢复了位置。只补偿这次插入，之后仍由宿主管理滚动。
    native.top += root.scrollHeight - before;
    restorePosition(root, positions.get(sourceKey) ?? native);
    view.sourceKey = sourceKey;
    view.onScroll = () => {
      if (
        view.inactive ||
        !root.clientHeight ||
        root.closest(inactive) ||
        section.parentNode !== view.parent ||
        keyAt(root) !== view.key
      )
        return;
      positions.set(sourceKey, readingPosition(root));
    };
    root.addEventListener('scroll', view.onScroll, { passive: true });
    view.onScroll();
  }
  async function mount(root, key, parent) {
    const view = { key, parent, react: null, section: null, owned: null };
    views.set(root, view);
    try {
      let record = await access(db, 'readonly', (s) => s.get(key));
      if (record?.sourceKey) record = await access(db, 'readonly', (s) => s.get(record.sourceKey));
      if (closed || !record?.turns.length || views.get(root) !== view) return;
      if (keyAt(root) !== key || slot(root) !== parent) {
        view.stale = true;
        schedule();
        return;
      }
      const { target, turns, reference } = record;
      if (target.kind === 'cloud') {
        const scope = nativeScope(root);
        const sourceKey = transcriptKey(target);
        const account = runtime.c.SPnB.exports;
        stopAccount ??= scope.watch(({ get }) => {
          get(account.chatGptAuthenticatedAccountId$);
          get(account.o8);
          schedule();
        });
        watchAlias(scope, target, sourceKey);
        const server = scope.get(runtime.c.aFoA.exports.CL, target.id);
        if (
          !server &&
          !ids.has('sent/' + sourceKey) &&
          targetAt(root)?.id === target.id &&
          !armed.has(sourceKey)
        ) {
          const mapping = scope.get(runtime.c.MrGp.exports.Jv, target.id);
          if (!Object.values(mapping ?? {}).some((n) => n.message?.author?.role === 'user'))
            registerCloudReference(runtime, scope, target.id, reference);
          armed.add(sourceKey);
        }
        view.owned = referenceId(target.id);
      }
      const section = document.createElement('section');
      section.dataset.palbooSideChat = 'transcript';
      section.setAttribute('aria-label', tr('侧聊记录'));
      const onReady = () => {
        if (closed || views.get(root) !== view) return;
        if (keyAt(root) !== key || slot(root) !== parent) {
          view.stale = true;
          schedule();
          return;
        }
        if (root.matches(scroll)) prependTranscript(root, view, transcriptKey(target), section);
        else {
          section.dataset.beforeComposer = '';
          root.before(section);
        }
        view.section = section;
        schedule();
      };
      view.react = createRoot(section);
      view.react.render(h(Transcript, { turns, onReady }));
    } catch (error) {
      if (views.get(root) === view) {
        remove(root, view);
        failures.set(key, error);
      }
    }
  }
  const failures = new Map();
  const composer = '[data-codex-composer-root],form:has(.ProseMirror),form:has(textarea)';
  function refresh() {
    if (closed || !runtime) return;
    const roots = new Map();
    for (const root of document.querySelectorAll(scroll)) {
      const key = keyAt(root);
      if (key) roots.set(root, key);
    }
    const scrollKeys = new Set(roots.values());
    for (const candidate of document.querySelectorAll(composer)) {
      if (candidate.parentElement?.closest(composer)) continue;
      const key = keyAt(candidate);
      if (key && !scrollKeys.has(key)) roots.set(candidate, key);
    }
    for (const [root, view] of views) {
      // 宿主缓存后台聊天。保留已挂载且归属相同的正文，避免回到前台时撑高滚动区。
      const retained =
        view.section?.isConnected && root.closest(inactive) && keyAt(root, true) === view.key;
      if (
        view.stale ||
        (!retained && roots.get(root) !== view.key) ||
        slot(root) !== view.parent ||
        (view.section && view.section.parentNode !== view.parent)
      ) {
        remove(root, view);
      } else if (retained) {
        view.inactive = true;
      } else if (view.inactive && root.clientHeight) {
        view.inactive = false;
        restorePosition(root, positions.get(view.sourceKey));
      }
    }
    for (const [root, key] of roots)
      if (!views.has(root) && !failures.has(key)) void mount(root, key, slot(root));
    const owners = new Map(
      [...views.values()].filter((v) => v.owned && v.section).map((v) => [v.owned, v.key]),
    );
    updateReferenceTiles(
      (tile, id) =>
        owners.has(id) &&
        tile.closest(composer) &&
        owners.get(id) === keyAt(tile.closest(composer)),
    );
  }
  function schedule() {
    if (closed || timer) return;
    timer = window.setTimeout(() => {
      timer = 0;
      refresh();
    }, 0);
  }
  const structure = [
    scroll,
    body,
    quoteTile,
    '[data-codex-composer-root]',
    '.ProseMirror',
    '[data-rail-chat-transcript]',
    '[data-app-shell-active-page]',
  ].join(',');
  const observer = new MutationObserver((changes) => {
    for (const change of changes) {
      if (
        change.type === 'attributes' ||
        [...change.addedNodes, ...change.removedNodes].some(
          (n) =>
            n instanceof Element &&
            (n.matches(structure + ',[data-palboo-side-chat="transcript"],[data-turn-key]') ||
              n.querySelector(structure)),
        )
      ) {
        schedule();
        return;
      }
    }
  });
  let starting, retryTimer;
  let retries = 0;
  function activate() {
    if (closed) return;
    if (!starting)
      starting = getRuntime()
        .then((r) => {
          if (closed) return;
          runtime = r;
          retries = 0;
          observer.observe(document.body, {
            childList: true,
            subtree: true,
            attributes: true,
            attributeFilter: [
              'data-app-shell-active-page',
              'data-tab-id',
              'data-thread-id',
              'hidden',
              'inert',
              'aria-hidden',
            ],
          });
          refresh();
        })
        .catch(() => {
          starting = null;
          if (!closed && retries < 4)
            retryTimer = window.setTimeout(activate, 250 * 2 ** retries++);
        });
    else schedule();
  }
  // 其他宿主窗口只接收新增会话 ID，展示时仍核验本窗口的原生归属。
  let channel;
  try {
    channel = new BroadcastChannel(database);
  } catch {
    /* 单窗口和受限来源仍可本地操作。 */
  }
  if (channel)
    channel.onmessage = ({ data }) => {
      if (typeof data === 'string' && data) {
        ids.add(data);
        activate();
      }
    };
  function announce(key) {
    ids.add(key);
    channel?.postMessage(key);
    activate();
  }
  return {
    async save(target, turns, text) {
      const key = transcriptKey(target);
      try {
        await ready;
        if (closed || !target.id) throw Error();
        await access(db, 'readwrite', (s) =>
          s.add({ target, turns, reference: target.kind === 'cloud' ? text : undefined }, key),
        );
      } catch {
        throw Error(tr('无法保存侧聊记录。'));
      }
      announce(key);
    },
    presented(editor, target) {
      if (!runtime) {
        activate();
        return false;
      }
      const key = transcriptKey(target);
      if (failures.has(key)) throw failures.get(key);
      refresh();
      return (
        keyAt(editor) === key &&
        [...views.values()].some((v) => v.key === key && v.section?.childElementCount)
      );
    },
    destroy() {
      closed = true;
      observer.disconnect();
      for (const stop of watching.values()) stop();
      watching.clear();
      stopAccount?.();
      updateReferenceTiles(() => false);
      channel?.close();
      clearTimeout(timer);
      clearTimeout(retryTimer);
      for (const [root, view] of views) remove(root, view);
      db?.close();
    },
  };
}
