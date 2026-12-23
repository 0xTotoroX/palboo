/*
 * [INPUT]: 当前桌面的主窗格、账号及四种聊天来源的原生分页和归档接口。
 * [OUTPUT]: 单来源或四个来源的数量、短时归档预览、按需返回的会话资料及实际结果统计。
 * [POS]: 当前桌面连接内的批量归档，不读聊天正文或直接操作宿主存储。
 * [PROTOCOL]: 变更时更新此头部，然后检查 AGENTS.md。
 */
import { chatGptArchiveHost, isChatGptArchiveSource } from './chatgpt-archive.js';
import { loadedRuntime, nativeScope } from './side-chat-native.js';
import { MAIN_CONTENT, visibleSurface } from './page-context.js';
import {
  archiveProjectGroup,
  archiveTimestamp,
  normalizeArchiveFilters,
  resolveArchiveProject,
  selectArchiveChats,
  NO_PROJECT,
} from './chat-archive-filters.js';

const unsupported = () => Error('当前 ChatGPT 桌面版无法批量归档本地聊天。');
const changed = () => Error('本地聊天或连接已变化，请重新预览。');
const incomplete = () => Error('无法完整读取本地聊天，请重试。');
const missingProjects = () => Error('无法读取本机项目归属，请重试。');
const missingProtection = () => Error('无法确认置顶和运行状态，请重试。');
const planLifetime = 5 * 60_000;
const batchSize = 8;
const pageSize = 100;

async function connect(source) {
  const cloud = source === 'cloud';
  const runtime = await loadedRuntime().catch(() => {
    throw unsupported();
  });
  const main = [...document.querySelectorAll(MAIN_CONTENT)].filter(visibleSurface);
  const legacy = [
    '[data-app-action-sidebar-thread-row]',
    'aside.app-shell-left-panel',
    '[data-app-shell-active-page="true"]',
  ].map((selector) => document.querySelector(selector));
  const scope = [...main, ...legacy].reduce(
    (found, element) =>
      found ?? nativeScope(element, (value) => typeof value.query?.fetch === 'function'),
    null,
  );
  const host = runtime.c.Dgwo?.exports;
  const accounts = runtime.c.SPnB?.exports;
  if (!scope || !accounts?.chatGptAuthenticatedAccountId$ || !accounts.chatGptAuthenticatedUserId$)
    throw unsupported();
  const readIdentity = () => [
    scope.get(accounts.chatGptAuthenticatedAccountId$),
    scope.get(accounts.chatGptAuthenticatedUserId$),
  ];
  const identity = readIdentity();
  if (source !== 'local' && identity.some((value) => typeof value !== 'string' || !value))
    throw unsupported();
  const sameAccount = () => {
    const current = readIdentity();
    return identity.every((value, index) => value === current[index]);
  };
  if (isChatGptArchiveSource(source))
    return chatGptArchiveHost(runtime, scope, { identity, sameAccount }, source);
  const runtimeStatus = runtime.c.tl5a?.exports?.F9;
  const automations = runtime.c.qKlE?.exports?.Pu;
  const appServerPins = runtime.c.ay73?.exports?.XF;
  const services = runtime.c.GaA7?.exports?.appServices;
  const readState = runtime.c.Wbxh?.exports?.Ts;
  if (!host?.V || !automations || !appServerPins) throw unsupported();
  const hostId = cloud ? 'durable' : 'local';
  const manager = host.V(scope, hostId);
  if (
    typeof manager?.sendRequest !== 'function' ||
    typeof manager.archiveConversation !== 'function'
  )
    throw unsupported();
  const identityKey = (id) => (cloud ? id.replace(/^(?:durable:)?local:|^durable:/, '') : id);
  // New desktops report runtime status directly on thread/list and thread/read.
  const statusFor = (thread) =>
    (!cloud && runtimeStatus ? scope.get(runtimeStatus, thread.id) : null) ?? thread.status;
  return {
    identity,
    sameAccount,
    list: (cursor, archived = false) =>
      manager.sendRequest(
        'thread/list',
        {
          archived,
          currentAccountOnly: true,
          ...(!cloud && { modelProviders: [] }),
          limit: pageSize,
          cursor,
          sortKey: 'created_at',
        },
        { source: 'thread_list', timeoutMs: 8_000 },
      ),
    async read(id) {
      const result = await manager.sendRequest(
        'thread/read',
        { threadId: id, includeTurns: false },
        { timeoutMs: 8_000 },
      );
      return result?.thread;
    },
    async projectMetadata() {
      if (
        typeof services?.projectCatalog?.readLocalProjects !== 'function' ||
        typeof services?.threadProjectAssignments?.readMemberships !== 'function' ||
        typeof readState !== 'function'
      )
        return null;
      const [local, membership, serverIds] = await Promise.all([
        services.projectCatalog.readLocalProjects(),
        services.threadProjectAssignments.readMemberships(),
        readState('app-server-project-id-by-legacy-project-id-by-host'),
      ]);
      if (
        !local ||
        typeof local !== 'object' ||
        Array.isArray(local) ||
        !membership?.assignments ||
        !Array.isArray(membership.projectlessThreadIds)
      )
        throw missingProjects();
      const projects = new Map();
      for (const project of Object.values(local)) {
        if (
          typeof project?.id !== 'string' ||
          !project.id ||
          project.id === NO_PROJECT ||
          typeof project.name !== 'string' ||
          !Array.isArray(project.rootPaths) ||
          project.rootPaths.some((root) => typeof root !== 'string' || !root.startsWith('/')) ||
          projects.has(project.id)
        )
          throw missingProjects();
        projects.set(project.id, { label: project.name || project.id, roots: project.rootPaths });
      }
      const routes = serverIds?.value ?? {};
      let aliasKey = hostId;
      if (Object.keys(routes).some((key) => key.startsWith(`${hostId}:`))) {
        // Select by this host's actual Codex home, even if the app remembers other homes.
        const home = await services.executionPaths?.readCodexHome?.(hostId);
        if (typeof home !== 'string' || !home) throw missingProjects();
        aliasKey = `${hostId}:${home}`;
      }
      const aliases = new Map();
      for (const [id, server] of Object.entries(routes[aliasKey] ?? {})) {
        if (!projects.has(id) || typeof server !== 'string') continue;
        if (aliases.has(server)) throw missingProjects();
        aliases.set(server, id);
      }
      return {
        projects,
        aliases,
        assignments: cloud
          ? Object.fromEntries(
              Object.entries(membership.assignments).map(([key, value]) => [
                // Only translate identifiers explicitly associated with the durable host.
                key.startsWith('durable:') ? identityKey(key) : key,
                value,
              ]),
            )
          : membership.assignments,
        projectless: new Set(
          cloud
            ? membership.projectlessThreadIds.map((key) =>
                key.startsWith('durable:') ? identityKey(key) : key,
              )
            : membership.projectlessThreadIds,
        ),
      };
    },
    async pinned() {
      if (typeof services?.pinnedThreads?.list !== 'function') throw missingProtection();
      const pins = await services.pinnedThreads.list({
        useAppServerPins: scope.get(appServerPins),
      });
      if (!Array.isArray(pins?.threadIds) || pins.threadIds.some((id) => typeof id !== 'string'))
        throw missingProtection();
      return new Set(pins.threadIds.map(identityKey));
    },
    async scheduled(protect = false) {
      const result = await scope.query.fetch(automations);
      if (!Array.isArray(result?.items)) throw unsupported();
      return new Set(
        result.items.flatMap((item) =>
          (item?.status === 'ACTIVE' || (protect && item?.status === 'PAUSED')) &&
          typeof item.targetThreadId === 'string'
            ? [identityKey(item.targetThreadId)]
            : [],
        ),
      );
    },
    active(thread) {
      return statusFor(thread)?.type === 'active' || thread.status?.type === 'active';
    },
    idle(thread) {
      const status = statusFor(thread);
      return ['idle', 'notLoaded'].includes(status?.type) && !status?.activeFlags?.length;
    },
    archive: (id) =>
      manager.archiveConversation(id, {
        useAppServerPins: scope.get(appServerPins),
        cleanupWorktree: false,
        source: 'project_archive',
      }),
  };
}

async function listThreads(host, current, archived = false) {
  const threads = new Map();
  const cursors = new Set();
  const started = Date.now();
  let cursor = null;
  do {
    if (!current()) throw changed();
    if (Date.now() - started > 20_000) throw Error('读取本地聊天超时，请重试。');
    const page = await host.list(cursor, archived);
    if (
      !Array.isArray(page?.data) ||
      (page.nextCursor != null &&
        (typeof page.nextCursor !== 'string' || !page.nextCursor || cursors.has(page.nextCursor)))
    )
      throw incomplete();
    for (const thread of page.data) {
      if (typeof thread?.id !== 'string' || !thread.id || threads.has(thread.id))
        throw incomplete();
      threads.set(thread.id, thread);
    }
    cursor = page.nextCursor ?? null;
    cursors.add(cursor);
  } while (cursor !== null);

  return threads;
}

// Old external sessions can still appear in a native thread/list response.
const isNativeThread = (thread) =>
  thread.modelProvider !== 'codexhost' && thread.cliVersion !== 'codexhost';
const isMainChat = (thread) => thread.ephemeral !== true && thread.attachedToThreadId == null;

const isCloudChat = (thread) =>
  thread.source?.custom === 'codex-cloud-agent' && thread.parentThreadId == null;

function matchesSource(thread, source) {
  if (isChatGptArchiveSource(source)) return true; // 适配器在读取摘要时已核对来源。
  return source === 'cloud' ? isCloudChat(thread) : isNativeThread(thread);
}

function projectOf(thread, metadata, source) {
  return isChatGptArchiveSource(source)
    ? (thread.projectId ?? NO_PROJECT)
    : resolveArchiveProject(thread, metadata);
}

async function catalog(host, current, source) {
  const threads = await listThreads(host, current);
  if (!current()) throw changed();
  return Array.from(threads.values())
    .filter((thread) => isMainChat(thread) && matchesSource(thread, source))
    .map((thread) => ({ cli: isChatGptArchiveSource(source) ? source : 'codex', thread }));
}

export async function archivedSidebarIds(source, isCurrent) {
  const host = await connect(source);
  const current = () => isCurrent() && host.sameAccount();
  const cloud = source === 'cloud';
  const [archived, pinned] = await Promise.all([listThreads(host, current, true), host.pinned()]);
  if (!current()) throw changed();
  return new Set(
    Array.from(archived.values())
      .filter(
        (thread) =>
          (cloud ? isCloudChat(thread) : isNativeThread(thread)) && !pinned.has(thread.id),
      )
      .map(({ id }) => id),
  );
}

function inventory(chats, metadata) {
  const counts = new Map();
  for (const { cli } of chats) counts.set(cli, (counts.get(cli) ?? 0) + 1);
  const projects = new Map();
  let unresolvedProjects = 0;
  for (const { project } of chats) {
    if (project == null) unresolvedProjects += 1;
    const group = archiveProjectGroup(project);
    projects.set(group, (projects.get(group) ?? 0) + 1);
  }
  return {
    total: chats.length,
    groups: Array.from(counts, ([cli, count]) => ({ cli, count })).sort((left, right) =>
      left.cli === 'codex' ? -1 : right.cli === 'codex' ? 1 : left.cli.localeCompare(right.cli),
    ),
    ...(metadata
      ? {
          unresolvedProjects,
          projects: Array.from(projects, ([id, count]) => ({
            id,
            count,
            label: metadata.projects.get(id)?.label ?? (id === NO_PROJECT ? null : id),
          })),
        }
      : {}),
  };
}

async function snapshot(host, current, chats, cli, filters, cloud) {
  const { selected, groups, kept } = selectArchiveChats(chats, cli, filters);
  const [scheduled, pinned] = selected.length
    ? await Promise.all([
        host.scheduled(cloud || filters.protect || filters.keepPinned),
        filters.protect || filters.keepPinned ? host.pinned() : new Set(),
      ])
    : [new Set(), new Set()];
  if (!current()) throw changed();
  const threads = selected
    .map(({ thread, cli, project, updated }) => ({
      id: thread.id,
      cli,
      project,
      updated: updated ?? null,
      active: host.active(thread),
      scheduled: scheduled?.has(thread.id) ?? null,
      protected:
        ((filters.protect || filters.keepPinned) &&
          (pinned.has(thread.id) || thread.isPinned === true)) ||
        (filters.protect && !host.idle(thread)),
    }))
    .filter(
      (thread) => !thread.protected && (!filters.protect || (!thread.active && !thread.scheduled)),
    )
    .sort((left, right) => left.id.localeCompare(right.id));
  const affected = new Set(threads.map(({ project }) => project));
  const retained = Array.from(groups, ([project, rows]) => ({
    project,
    ids: rows
      .filter(({ thread }) => kept.has(thread.id))
      .map(({ thread }) => thread.id)
      .sort(),
  }))
    .filter(({ project }) => affected.has(project))
    .sort((a, b) => a.project.localeCompare(b.project));
  return { threads, retained };
}

function previewSessions(threads, chats, metadata, source) {
  const byId = new Map(chats.map(({ thread }) => [thread.id, thread]));
  return threads
    .map(({ id, cli, project, updated, active, scheduled }) => {
      const thread = byId.get(id);
      const title = [thread.name, thread.title].find(
        (value) => typeof value === 'string' && value.trim(),
      );
      return {
        id,
        cli,
        source,
        title: title?.trim().slice(0, 500) ?? null,
        project: metadata ? archiveProjectGroup(project) : null,
        ...(metadata && project == null && { projectUnresolved: true }),
        projectLabel:
          metadata?.projects.get(project)?.label ?? (project === NO_PROJECT ? null : project),
        created: archiveTimestamp(thread.createdAt),
        updated,
        active,
        scheduled,
      };
    })
    .sort((left, right) => (right.updated ?? 0) - (left.updated ?? 0));
}

async function verifyProtectedArchive(host, current, successful, retained, cli, source) {
  const [active, archived, metadata] = await Promise.all([
    catalog(host, current, source),
    host.archivedFor
      ? host.archivedFor(successful.map(({ id }) => id))
      : listThreads(host, current, true),
    host.projectMetadata(),
  ]);
  if (!metadata || !current()) throw changed();
  const remaining = new Map(
    active
      .filter((chat) => cli === null || cli === chat.cli)
      .map(({ thread }) => [thread.id, archiveProjectGroup(projectOf(thread, metadata, source))]),
  );
  const verified =
    successful.every(
      ({ id }) => !remaining.has(id) && archived.has(id) && matchesSource(archived.get(id), source),
    ) && retained.every(({ project, ids }) => ids.every((id) => remaining.get(id) === project));
  const affected = new Set(successful.map(({ project }) => archiveProjectGroup(project)));
  return {
    verified,
    projects: Array.from(affected, (id) => ({
      id,
      label: metadata.projects.get(id)?.label ?? (id === NO_PROJECT ? null : id),
      remaining: Array.from(remaining.values()).filter((project) => project === id).length,
    })),
  };
}

async function stillEligible(host, current, candidate, filters, source) {
  const protectPins = filters.protect || filters.keepPinned;
  const [thread, pinned, scheduled, projects] = await Promise.all([
    host.read(candidate.id),
    protectPins ? host.pinned() : new Set(),
    host.scheduled(true),
    host.projectMetadata(),
  ]);
  if (
    !current() ||
    thread?.id !== candidate.id ||
    !isMainChat(thread) ||
    !matchesSource(thread, source) ||
    (protectPins && (pinned.has(candidate.id) || thread.isPinned === true)) ||
    (scheduled?.has(candidate.id) ?? null) !== candidate.scheduled ||
    host.active(thread) !== candidate.active ||
    (filters.protect && !host.idle(thread)) ||
    !projects ||
    projectOf(thread, projects, source) !== candidate.project
  )
    return false;
  const { selected } = selectArchiveChats(
    [{ thread, cli: candidate.cli, project: candidate.project }],
    candidate.cli,
    { ...filters, keepRecent: 0 },
  );
  return selected.length === 1 && selected[0].updated === candidate.updated;
}

const archiveSources = ['local', 'cloud', 'chatgpt', 'chatgpt-work'];

async function readScope(
  resolve,
  permitted,
  operation,
  source,
  combined,
  cli,
  filters,
  includeSessions,
) {
  if (combined && filters.protect && isChatGptArchiveSource(source))
    filters = { ...filters, protect: false, keepPinned: true };
  const host = await resolve(source);
  const current = () => permitted() && host.sameAccount();
  if (!current()) throw changed();
  const guarded = combined || source !== 'local' || filters.protect || filters.keepPinned;
  const [raw, metadata] = await Promise.all([
    catalog(host, current, source),
    host.projectMetadata?.().catch(() => null),
  ]);
  if (!current()) throw changed();
  if (
    (!metadata && (filters.project !== null || filters.keepRecent || guarded)) ||
    (filters.project &&
      filters.project !== NO_PROJECT &&
      !metadata.projects.has(filters.project) &&
      !(
        isChatGptArchiveSource(source) &&
        raw.some(({ thread }) => thread.projectId === filters.project)
      ))
  )
    throw missingProjects();
  const chats = raw.map((chat) => ({
    ...chat,
    project: metadata ? projectOf(chat.thread, metadata, source) : null,
  }));
  if (operation === 'list') return { source, host, current, inventory: inventory(chats, metadata) };
  const { threads, retained } = await snapshot(
    host,
    current,
    chats,
    cli,
    filters,
    source === 'cloud' || combined,
  );
  if (!current()) throw changed();

  return {
    source,
    host,
    current,
    guarded,
    filters,
    threads,
    retained,
    inventory: inventory(chats, metadata),
    ...(includeSessions && { sessions: previewSessions(threads, chats, metadata, source) }),
  };
}

async function writeScope(scope, cli, deadline) {
  const { source, host, current, guarded, filters, threads, retained } = scope;
  let archived = 0;
  let failed = 0;
  const successful = [];
  const size = guarded ? 1 : batchSize;
  const send = async (id) => host.archive(id);
  for (let offset = 0; offset < threads.length; offset += size) {
    if (!current() || Date.now() > deadline) break;
    const batch = threads.slice(offset, offset + size);
    if (
      guarded &&
      !(await stillEligible(host, current, batch[0], filters, source).catch(() => false))
    )
      break;
    const sends = [];
    for (const { id } of batch) {
      if (!current() || Date.now() > deadline) break;
      sends.push(send(id));
    }
    if (!sends.length) break;
    const results = await Promise.allSettled(sends);
    archived += results.filter(({ status }) => status === 'fulfilled').length;
    failed += results.filter(({ status }) => status === 'rejected').length;
    if (guarded) {
      if (failed) break;
      successful.push(batch[0]);
    }
  }
  const result = {
    ...(source !== 'local' && { source }),
    archived,
    failed,
    skipped: threads.length - archived - failed,
  };
  if (!guarded) return result;
  if (!current()) return { ...result, verified: false };
  const verification = await verifyProtectedArchive(
    host,
    current,
    successful,
    retained,
    cli,
    source,
  ).catch(() => ({ verified: false }));
  return { ...result, ...verification };
}

function describeScopes(scopes, combined, preview, includeSessions) {
  const describe = ({ source, inventory, threads }) => ({
    source,
    total: inventory.total,
    ...(preview && {
      count: threads.length,
      running: isChatGptArchiveSource(source) ? null : threads.filter((t) => t.active).length,
      scheduled: isChatGptArchiveSource(source) ? null : threads.filter((t) => t.scheduled).length,
    }),
  });
  const counts = scopes.map(describe);
  const first = scopes[0];
  const single = { ...first.inventory, ...(first.source !== 'local' && { source: first.source }) };
  const sum = (field) => counts.reduce((total, scope) => total + (scope[field] ?? 0), 0);
  return {
    ...(combined ? { source: 'all', total: sum('total'), scopes: counts, groups: [] } : single),
    ...(preview && {
      count: sum('count'),
      running: combined ? sum('running') : counts[0].running,
      scheduled: combined ? sum('scheduled') : counts[0].scheduled,
      ...(includeSessions && {
        sessions: scopes
          .flatMap((scope) => scope.sessions)
          .sort((a, b) => (b.updated ?? 0) - (a.updated ?? 0)),
      }),
    }),
  };
}

export function createLocalChatArchive({ isCurrent, resolve = connect, enabled = true }) {
  let pending = null;
  let busy = false;
  let generation = 0;
  async function run(operation, id, cli = null, input, includeSessions = false, source = 'local') {
    if (!enabled) throw Error('批量归档已关闭。');
    if (
      !['list', 'preview', 'apply'].includes(operation) ||
      (source !== 'all' && !archiveSources.includes(source))
    )
      throw unsupported();
    if (busy) throw Error('正在处理本地聊天归档，请稍候。');
    busy = true;
    const started = generation;
    const permitted = () => started === generation && isCurrent();
    const deadline = Date.now() + 120_000;
    try {
      if (!permitted()) throw changed();
      const previous = pending;
      if (operation === 'apply') {
        if (!previous || previous.id !== id || Date.now() > previous.expires)
          throw Error('归档预览已失效，请重新预览。');
        source = previous.source;
        cli = previous.cli;
      }
      if (operation !== 'list') pending = null;
      const combined = source === 'all';
      const filters = operation === 'apply' ? previous.filters : normalizeArchiveFilters(input);
      if (combined && (filters.project !== null || cli !== null))
        throw Error('所有范围不支持限定单个项目或 CLI。');
      if (isChatGptArchiveSource(source) && (filters.protect || cli !== null))
        throw Error('ChatGPT 对话支持置顶保护，不支持 CLI 或 Codex 任务保护。');
      // Finish reading every source before publishing a plan or sending the first write.
      const scopes = await Promise.all(
        (combined ? archiveSources : [source]).map((scope) =>
          readScope(resolve, permitted, operation, scope, combined, cli, filters, includeSessions),
        ),
      );
      if (!permitted()) throw changed();
      if (
        scopes.some(
          ({ host, current }) =>
            !current() ||
            (combined && JSON.stringify(host.identity) !== JSON.stringify(scopes[0].host.identity)),
        )
      )
        throw changed();
      if (operation === 'list') return describeScopes(scopes, combined, false, false);
      const candidates = scopes.map((scope) => {
        if (!('threads' in scope)) throw incomplete();
        return scope;
      });
      const snapshots = candidates.map(({ host, threads, retained }) => ({
        identity: host.identity,
        threads,
        retained,
      }));
      if (operation === 'preview') {
        const id = crypto.randomUUID();
        pending = { id, expires: Date.now() + planLifetime, snapshots, source, filters, cli };
        const { project, dateField, from, through, inactiveDays, keepRecent, protect, keepPinned } =
          filters;
        return {
          id,
          cli,
          ...(input && {
            filters: {
              project,
              dateField,
              from,
              through,
              inactiveDays,
              keepRecent,
              protect,
              ...(keepPinned && { keepPinned }),
            },
          }),
          ...describeScopes(candidates, combined, true, includeSessions),
        };
      }
      if (
        JSON.stringify(previous.snapshots) !== JSON.stringify(snapshots) ||
        Date.now() > previous.expires
      )
        throw changed();
      if (!combined) return await writeScope(candidates[0], cli, deadline);
      const results = [];
      let stopped = false;
      for (const scope of candidates) {
        const empty = {
          source: scope.source,
          archived: 0,
          failed: 0,
          skipped: scope.threads.length,
        };
        if (stopped || !scope.threads.length) {
          results.push(empty);
          continue;
        }
        const result = await writeScope(scope, cli, deadline);
        results.push({ ...result, source: scope.source });
        stopped = !!(result.failed || result.skipped || !('verified' in result && result.verified));
      }
      return {
        source,
        scopes: results,
        archived: results.reduce((sum, result) => sum + result.archived, 0),
        failed: results.reduce((sum, result) => sum + result.failed, 0),
        skipped: results.reduce((sum, result) => sum + result.skipped, 0),
        verified: !stopped,
      };
    } finally {
      busy = false;
    }
  }
  run.setEnabled = (next) => {
    if (enabled && !next) {
      generation += 1;
      pending = null;
    }
    enabled = next;
  };
  return run;
}
