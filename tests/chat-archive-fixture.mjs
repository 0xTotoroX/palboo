/* [INPUT]: Browser DOM and synthetic native archive records.
 * [OUTPUT]: Committed scope and loaded-module fixture for the real archive adapter.
 * [POS]: Isolated test browsers. [PROTOCOL]: See tests/AGENTS.md. */
export function installArchiveHost(fixture) {
  const state = (window.archiveFixture = {
    threads: [],
    projects: {},
    assignments: {},
    projectless: [],
    aliases: {},
    archived: { local: [], durable: [] },
    pins: [],
    reads: [],
    pending: [],
    hold: false,
    writes: [],
    ...fixture,
  });
  const scope = {
    node: {},
    scope: {},
    get: (key) => (key === 'identity' ? 'fixture' : undefined),
    set() {},
    query: { fetch: async () => ({ items: state.automations ?? [] }) },
  };
  const fiber = { memoizedProps: { value: scope } };
  fiber.stateNode = { current: fiber };
  let anchor = document.querySelector('aside');
  if (state.modern) {
    const main = document.createElement('div');
    main.dataset.appShellMainPane = 'true';
    main.textContent = 'Configured chat';
    const page = document.createElement('div');
    page.dataset.appShellActivePage = 'true';
    for (const node of [page, main]) node.dataset.archiveHostFixture = '';
    document.body.append(page, main);
    anchor = main;
  }
  anchor.__reactFiber$archive = fiber;
  const runtime = () => {};
  runtime.m = {};
  runtime.c = {
    Dgwo: {
      exports: {
        V: (_, host) => {
          const threads =
            host === 'durable' ? (state.cloudThreads ?? state.threads) : state.threads;
          return {
            async sendRequest(method, query) {
              if (state.modern && method === 'thread/read' && query.includeTurns === false)
                return { thread: threads.find((row) => row.id === query.threadId) };
              if (method !== 'thread/list') throw Error('unexpected host request: ' + method);
              if (query.modelProviders?.includes('codexhost')) return { data: [] };
              if (!query.currentAccountOnly) throw Error('missing account filter');
              if (!query.archived) return { data: threads };
              state.reads.push(host);
              const data = structuredClone(state.archived[host]);
              if (state.hold) await new Promise((resolve) => state.pending.push({ host, resolve }));
              return { data };
            },
            async archiveConversation(id, options) {
              state.writes.push(id);
              if (!state.modern) throw Error('preview is read-only');
              if (options.cleanupWorktree !== false) throw Error('worktree cleanup is forbidden');
              const index = threads.findIndex((row) => row.id === id);
              if (index < 0) throw Error('unknown thread');
              state.archived[host].push(...threads.splice(index, 1));
            },
          };
        },
      },
    },
    SPnB: {
      exports: {
        chatGptAuthenticatedAccountId$: 'identity',
        chatGptAuthenticatedUserId$: 'identity',
      },
    },
    ...(!state.modern && { tl5a: { exports: { F9: 'status' } } }),
    qKlE: { exports: { Pu: 'automations' } },
    ay73: { exports: { XF: 'pins' } },
    GaA7: {
      exports: {
        appServices: {
          projectCatalog: { readLocalProjects: async () => state.projects },
          executionPaths: {
            readCodexHome: async (host) => {
              if (!state.modern || host !== 'local') throw Error('unexpected host directory read');
              return '/fixture/codex-home';
            },
          },
          threadProjectAssignments: {
            readMemberships: async () => ({
              assignments: state.assignments,
              projectlessThreadIds: state.projectless,
            }),
          },
          pinnedThreads: { list: async () => ({ threadIds: state.pins }) },
        },
      },
    },
    Wbxh: {
      exports: { Ts: async () => ({ value: state.aliasesByHost ?? { local: state.aliases } }) },
    },
  };
  if (state.chatGptThreads) {
    runtime.c.Kwur = {
      exports: {
        Request: {
          async safeGet(path, { parameters: { query }, expectedIdentity }) {
            if (expectedIdentity.accountId !== 'fixture' || expectedIdentity.userId !== 'fixture')
              throw Error('missing account binding');
            if (path === '/gizmos/snorlax/sidebar') return { items: [], cursor: null };
            if (path !== '/conversations') throw Error('unexpected history request: ' + path);
            if (query.expand !== false) throw Error('unexpected conversation read');
            const work = query.conversation_origin === 'tpp';
            if (
              work
                ? query.exclude_conversation_origin != null
                : query.exclude_conversation_origin !== 'tpp'
            )
              throw Error('missing ChatGPT history scope');
            if (work && state.workUnavailable) throw Error('Fixture Work history unavailable');
            const rows = state.chatGptThreads.filter(
              (row) =>
                (row.conversation_origin === 'tpp') === work &&
                row.is_archived === query.is_archived,
            );
            return {
              offset: query.offset,
              limit: 1,
              total: rows.length,
              items: rows.slice(query.offset, query.offset + 1),
            };
          },
          async safePost() {
            throw Error('preview must not request archive verification');
          },
        },
      },
    };
    runtime.c.QmkR = {
      exports: {
        tx({ conversationId }) {
          state.writes.push(conversationId);
          throw Error('preview must not archive a conversation');
        },
      },
    };
  }
  window.archiveRuntime = runtime;
  const src = 'app://-/assets/fixture-archive.js';
  const map = document.createElement('script');
  map.type = 'importmap';
  map.textContent = JSON.stringify({
    imports: {
      [src]: 'data:text/javascript,export const __webpack_require__=window.archiveRuntime',
    },
  });
  map.dataset.archiveHostFixture = '';
  document.head.append(map);
  const script = document.createElement('script');
  script.type = 'application/json';
  script.src = src;
  script.dataset.archiveHostFixture = '';
  document.head.append(script);
}
