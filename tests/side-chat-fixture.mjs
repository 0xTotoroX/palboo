/* [INPUT]: Real Palboo browser modules and synthetic native chat state.
 * [OUTPUT]: Isolated split, unified and dedicated right-panel hosts, editors/history/routing, text cards and async mutation hooks.
 * [POS]: Shared browser fixture for side-chat append, promotion and history-range regressions.
 * [PROTOCOL]: Keep tests/AGENTS.md in sync. */
import { build } from 'esbuild';
const bundle = (
  await build({
    stdin: {
      resolveDir: process.cwd(),
      contents: `
import * as side from './ui/codex/side-chat.js';
import * as native from './ui/codex/side-chat-native.js';
import {rawComposerText} from './ui/codex/composer.js';
import {setLocale} from './ui/shared/i18n.js';
import {composerActionBusy} from './ui/codex/composer-actions.js';
import {installPromptEnhancer} from './ui/codex/prompt-enhancement.js';
import {runtimeState} from './ui/codex/runtime/state.js';
window.setSideChatSettings = (patch) => {
  runtimeState.settings = {...runtimeState.settings,...patch};
  window.__palbooSideChat.refresh();
};
Object.assign(window,{side,native,rawComposerText,setLocale,composerActionBusy,installPromptEnhancer});`,
    },
    bundle: true,
    write: false,
    define: { PALBOO_DEVELOPMENT: 'true' },
  })
).outputFiles[0].text;
export async function sideChatFixture(browser, { pastedCards = true, ...options } = {}) {
  const page = await browser.newPage();
  await page.route('http://127.0.0.1/palboo-side-chat-fixture', (route) =>
    route.fulfill({ contentType: 'text/html', body: '<!doctype html>' }),
  );
  await page.goto('http://127.0.0.1/palboo-side-chat-fixture');
  await page.setContent(`<style>
body{display:flex;gap:20px}main,aside{width:420px}form{padding:8px}.ProseMirror{min-height:60px;white-space:break-spaces}
.footer{display:flex;align-items:center;justify-content:flex-end}.native{display:flex}
button{width:32px;height:32px}
</style><main data-app-shell-main-content-layout><div class="thread-scroll-container"><div data-thread-user-message-navigation-content></div></div><form data-codex-composer-root><div class="ProseMirror" contenteditable="true">parent draft</div></form></main>
<aside data-app-shell-focus-area="right-panel"><section role="tabpanel" data-tab-id="sidechat:side-a">
<form data-codex-composer-root><div class="ProseMirror" contenteditable="true"></div><div class="footer"><div class="models"></div><div class="native"><button aria-label="Dictate"></button></div></div></form>
</section></aside>`);
  await page.addStyleTag({ path: 'ui/codex/side-chat-transcript.css' });
  await page.addScriptTag({ content: bundle });
  await page.evaluate(
    (options) => {
      const panel = document.querySelector('[role=tabpanel]');
      const editor = panel.querySelector('.ProseMirror');
      const main = document.querySelector('main .ProseMirror');
      editor.textContent = options.draft ?? '  unsent\n\nkeep $1 & <text>\n';
      window.log = [];
      window.enabled = true;
      window.parentScope = {
        routeKind: options.cloud ? 'chatgpt-thread' : 'local-thread',
        conversationId: 'parent',
        hostId: 'local',
      };
      const localRoute = (id) => ({
        pathname: '/local/' + id,
        routeTemplate: '/local/:conversationId',
        routeConversationId: id,
        clientThreadId: 'client-' + id,
      });
      if (options.dedicatedPanel && !options.cloud)
        Object.assign(window.parentScope, localRoute('parent'), { hostId: null });
      window.parentDraft = main.textContent;
      window.meta = {
        id: 'side-a',
        title: null,
        ephemeral: false,
        sideConversation: true,
        requests: [],
        ...options.meta,
      };
      window.newMeta = null;
      window.quotes = new Map();
      window.cloudAliases = new Map();
      window.cloudMapping = {};
      window.watchers = new Set();
      window.account = 'account';
      window.outstandingReads = 0;
      function readResult(value) {
        window.outstandingReads++;
        return { ...value, [Symbol.dispose]: () => window.outstandingReads-- };
      }
      window.execution = { inProgress: !!options.busy };
      window.forkSource = { parentId: 'parent', turnId: 'turn-1' };
      window.hooks = {};
      window.cardFiles = {};
      window.cards = [];
      window.cardGeneration = 0;
      window.cardMode = 'local';
      window.cardSubmitting = false;
      window.pages = options.pages || [
        {
          data: [
            {
              id: 'turn-1',
              itemsView: 'full',
              items: [
                { type: 'userMessage', content: [{ type: 'text', text: 'first local question' }] },
                { type: 'agentMessage', text: 'first local answer' },
              ],
            },
          ],
          nextCursor: null,
        },
      ];
      window.installOptimizer = () => {
        window.prompt = window.installPromptEnhancer({
          getTarget: () => ({
            id: 'side-a',
            composer: editor,
            root: panel,
            scope: editor.closest('form'),
          }),
          request: async () => {
            window.log.push(['optimize']);
            return new Promise((resolve) => (window.resolvePrompt = resolve));
          },
        });
        window.promptButton = document
          .querySelector('span[data-palboo-prompt]')
          .shadowRoot.querySelector('button');
      };
      document.addEventListener('submit', (e) => {
        e.preventDefault();
        window.log.push(['send']);
      });
      window.historyInput = options.history || [
        { role: 'user', content: [{ content_type: 'text', text: 'first cloud question' }] },
        { role: 'assistant', content: [{ content_type: 'text', text: 'first cloud answer' }] },
      ];
      const stores = { right: new Map(), bottom: new Map() };
      const controllers = Object.fromEntries(
        Object.entries(stores).map(([name, store]) => [
          name,
          {
            tabById$: name,
            closeTab(_scope, id, opts) {
              window.log.push(['close', id, opts]);
              if (window.hooks.close) return window.hooks.close();
              store.delete(id);
              panel.remove();
            },
          },
        ]),
      );
      if (options.dedicatedPanel) {
        panel.dataset.appShellTabPanelController = 'right';
        Object.assign(controllers.right, { panelId: 'right', activeTab$: 'active-tab' });
      }
      const composerScope = {};
      window.attachScope = (element, value) => {
        const scope = {
          node: {},
          scope: {},
          value,
          get(key, id) {
            if (stores[key]) return stores[key].get(id);
            if (key === 'active-tab') return window.activeTab;
            if (key === 'account') return window.account;
            if (key === 'user') return 'user';
            if (key === 'quotes') return window.quotes.get(id) ?? [];
            if (key === 'server-id') return window.cloudAliases.get(id);
            if (key === 'client-id')
              return [...window.cloudAliases].find(([, server]) => server === id)?.[0];
            if (key === 'mapping') return window.cloudMapping[id];
            if (key === 'temporary') return false;
            if (key === 'thread-host') return options.destinationHost ?? 'local';
            if (key === 'cloud-turns') return window.cloudTurns;
          },
          set(key, id, value) {
            if (key === 'quotes') window.quotes.set(id, value);
          },
          watch(fn) {
            const update = () => fn({ get: scope.get });
            window.watchers.add(update);
            update();
            return () => window.watchers.delete(update);
          },
          query: { invalidate: (key) => window.log.push(['invalidate', key]) },
        };
        const fiber = { memoizedState: { memoizedState: { current: scope } } };
        if (options.pastedCards && element.matches('main .ProseMirror')) {
          const composer = {
            ...scope,
            value: { kind: 'local', placement: 'main', conversationId: value.conversationId },
            get(key) {
              if (key === 'pasted-cards') return window.cards;
              if (key === 'card-generation') return window.cardGeneration;
              if (key === 'card-mode') return window.cardMode;
              if (key === 'card-submitting') return window.cardSubmitting;
            },
          };
          if (options.dedicatedPanel) composer.scope = composerScope;
          fiber.memoizedState.next = {
            memoizedState: options.dedicatedPanel
              ? [composer, [value, composerScope]]
              : { current: composer },
          };
        }
        const root = { child: fiber };
        root.stateNode = { current: root };
        fiber.return = root;
        (element.matches('.ProseMirror') ? element.parentElement : element).__reactFiber$test =
          fiber;
        return scope;
      };
      window.attachScope(panel, window.parentScope);
      const scroll = document.querySelector('main .thread-scroll-container');
      window.attachScope(scroll, window.parentScope);
      window.attachScope(main, window.parentScope);
      window.attachScope(editor, {
        routeKind: options.cloud ? 'chatgpt-thread' : 'local-thread',
        conversationId: 'side-a',
        hostId: 'local',
        workSideChat: !!options.cloud,
      });
      if (options.cloud) panel.dataset.tabId = 'sidechat:work:client-a';
      window.tab = {
        title: options.title ?? 'Side chat',
        contentInstance: Symbol(),
        props: {
          content: options.cloud
            ? {
                kind: 'work-side-conversation',
                sideChat: {
                  conversationId: 'side-a',
                  clientThreadId: 'client-a',
                  parentConversationId: 'parent',
                  accountId: 'account',
                  userId: 'user',
                },
              }
            : {
                kind: 'side-conversation',
                conversationId: 'side-a',
                hostId: 'local',
                persistent: true,
              },
        },
      };
      window.tab.tabId = panel.dataset.tabId;
      window.activeTab = window.tab;
      stores.right.set(panel.dataset.tabId, window.tab);
      const rpc = {
        async createPastedTextAttachment(text, label, filename) {
          await window.hooks.createAttachment?.();
          const path = `/fixture/attachments/${window.log.length}/${filename}`;
          window.cardFiles[path] = text;
          window.log.push(['create-card-file', path]);
          return { path, fsPath: path, label };
        },
        async removePastedTextAttachment(path) {
          window.log.push(['remove-card-file', path]);
          delete window.cardFiles[path];
        },
        async getConversation(id) {
          return {
            ...(id === 'independent-a' ? window.newMeta : window.meta),
            [Symbol.dispose]: () => window.log.push(['dispose', id]),
          };
        },
        async getThreadExecutionState() {
          return readResult(window.execution);
        },
        async listThreadTurns(id, opts) {
          window.log.push(['turns', opts]);
          await window.hooks.history?.();
          return readResult({
            response: window.pages[opts.cursor ? Number(opts.cursor) : 0],
          });
        },
        async getConversationTitleInput() {
          return {
            input: [
              {
                type: 'text',
                text: options.question ?? 'A meaningful first question\nsecond line',
              },
            ],
          };
        },
        async sendRequest(method, params) {
          window.log.push([method, params]);
          if (method === 'thread/read' && params.threadId === 'side-a')
            return { thread: { ...window.meta, cwd: '/fixture/project', projectId: 'project-a' } };
          if (method === 'thread/start') {
            await window.hooks.start?.();
            window.newMeta = {
              id: 'independent-a',
              title: null,
              ephemeral: false,
              sideConversation: false,
              canAcceptDirectInput: true,
              turns: [],
              ...window.startOverrides,
            };
            return { thread: window.newMeta };
          }
          if (method === 'thread/inject_items' && params.threadId === window.newMeta?.id) {
            await window.hooks.inject?.();
            return {};
          }
          if (method === 'thread/name/set' && params.threadId === window.newMeta?.id) {
            await window.hooks.rename?.();
            window.newMeta.title = params.name;
            return {};
          }
          throw Error(`Unexpected request: ${method}`);
        },
      };
      window.runtime = {
        c: Object.fromEntries(
          Object.entries({
            ...(options.pastedCards
              ? {
                  [options.dedicatedPanel ? 'I1cu' : options.currentAttachment ? 'CiLO' : 'TSib']: {
                    VH: 'pasted-cards',
                    kV: 'card-generation',
                    YH: 'card-mode',
                    TQ: 'card-submitting',
                    Rh(_scope, name, update) {
                      if (name !== 'pastedTextAttachments') throw Error('Unexpected native field');
                      window.hooks.attachCard?.();
                      // 原生更新器提供 Immer 代理，并保留未改动项的最终引用。
                      window.cards = update(new Proxy(window.cards, {}));
                    },
                  },
                }
              : {}),
            ...(options.dedicatedPanel
              ? { ZU27: { It: controllers.right }, Sd8U: { PR: composerScope } }
              : {}),
            XXJV: {
              ...(options.dedicatedPanel
                ? {}
                : options.unifiedPanels
                  ? {
                      A0: () => controllers.right,
                      KE: (scope, id) =>
                        scope.get(controllers.right.tabById$, id) ? 'right' : null,
                    }
                  : { getThreadPanelTabController: (name) => controllers[name] }),
              W3: (_scope, name) => {
                window.log.push(['hide', name]);
                document.querySelector('aside').hidden = true;
                document.querySelector('main').hidden = false;
              },
            },
            Dgwo: {
              V: (scope) =>
                options.staleSource && scope.value.conversationId === 'parent'
                  ? {
                      ...rpc,
                      getConversation(id) {
                        if (window.navigated) throw Error('Disposed source scope');
                        return rpc.getConversation(id);
                      },
                    }
                  : rpc,
            },
            TL6G: {
              O1: {
                handlers: options.dedicatedPanel
                  ? { 'navigate-to-route': new Set([() => {}]) }
                  : new Set(['navigate-to-route']),
                dispatchHostMessage(message) {
                  window.log.push(['navigate', message.path]);
                  window.navigated = true;
                  if (window.hooks.navigate) return window.hooks.navigate();
                  main.textContent = options.destinationDraft || '';
                  const id = message.path.split('/').at(-1);
                  const nextScope = {
                    routeKind: options.cloud ? 'chatgpt-thread' : 'local-thread',
                    conversationId: id,
                    ...(options.dedicatedPanel && !options.cloud ? localRoute(id) : {}),
                    hostId: options.explicitDestinationHost ? 'local' : null,
                  };
                  window.attachScope(main, nextScope);
                  window.attachScope(scroll, nextScope);
                },
              },
            },
            ...(options.dedicatedPanel
              ? {
                  V3rO: { zd: () => options.destinationHost },
                }
              : {
                  DBCl: { _RT: (id) => `/local/${id}` },
                  tl5a: { qX: 'thread-host' },
                }),
            fKdM: { v: 'recents' },
            SPnB: { chatGptAuthenticatedAccountId$: 'account', o8: 'user' },
            LVH0: { [options.dedicatedPanel ? 'Qc' : 'BR']: 'quotes' },
            aFoA: { CL: 'server-id', Dg: 'client-id', kc: (get, id) => get('server-id', id) ?? id },
            OOaz: { co: () => 'new-cloud-id' },
            [options.dedicatedPanel ? 'Kktf' : 'MrGp']: {
              Ik: 'temporary',
              Jv: 'mapping',
              iF: (_scope, id, opts) => window.log.push(['new-cloud', id, opts]),
            },
            jAnS: { mv: (id) => `/c/${id}` },
            k675: {
              I: (_scope, id, opts) => {
                window.log.push(['history', opts]);
                return {
                  conversationId: id,
                  priorConversation: { conversation: window.historyInput },
                };
              },
            },
            ISgP: { [options.unifiedPanels || options.dedicatedPanel ? 'Op' : 'O']: 'cloud-turns' },
            kkdx: { o: ({ message }) => message },
          }).map(([id, exports]) => [id, { exports }]),
        ),
      };
      window.setup = () =>
        window.side.installSideChatSwitcher({
          isEnabled: () => window.enabled,
          getRuntime: async () => window.runtime,
          adapter: (target) => window.native.sideChatAdapter(target, window.runtime),
        });
      window.setLocale(options.locale || 'zh-CN');
      window.setup();
    },
    { ...options, pastedCards },
  );
  return page;
}

export async function showSideReply(page) {
  await page.evaluate(() => {
    const panel = document.querySelector('[role=tabpanel]');
    panel.insertAdjacentHTML(
      'afterbegin',
      '<div class="contents" data-content-search-turn-key="turn-1"><div class="group"><h4 class="sr-only" data-conversation-role="assistant">Assistant</h4><p>first local answer</p><div class="answer-actions" style="display:flex;gap:4px"><button aria-label="Copy"></button><button aria-label="Read aloud"></button><button aria-label="Like"></button><button data-palboo-outline-reply="outline" aria-label="Outline"></button></div></div></div>',
    );
    window.__palbooSideChat.refresh();
  });
}
