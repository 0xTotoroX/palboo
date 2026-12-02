// [INPUT]: 当前账号的 ChatGPT 会话摘要、项目目录和原生归档动作。
// [OUTPUT]: 普通 ChatGPT 和 ChatGPT Work 各自的分页、归属、置顶状态及逐条归档回执。
// [POS]: 聊天归档来源适配器，与 Codex 本地及云端 Agent 分开。
// [PROTOCOL]: 变更时同步 ui/codex/AGENTS.md。
const unavailable = () => Error('当前连接不支持 ChatGPT 对话归档。');
const incomplete = () => Error('无法完整读取 ChatGPT 对话，请重试。');

export const isChatGptArchiveSource = (source) => source === 'chatgpt' || source === 'chatgpt-work';

export function chatGptArchiveHost(runtime, scope, account, source) {
  if (!isChatGptArchiveSource(source)) throw unavailable();
  const work = source === 'chatgpt-work';
  const belongs = (row) => (row.conversation_origin === 'tpp') === work;

  const request = runtime.c.Kwur?.exports?.Request;
  const archive = runtime.c.QmkR?.exports?.tx;
  if (
    typeof request?.safeGet !== 'function' ||
    typeof request.safePost !== 'function' ||
    typeof archive !== 'function'
  )
    throw unavailable();
  const [accountId, userId] = account.identity;
  const options = { expectedIdentity: { accountId, userId } };
  async function list(cursor, archived = false) {
    const offset = Number(cursor ?? 0);
    const page = await request.safeGet('/conversations', {
      ...options,
      parameters: {
        query: {
          offset,
          limit: 100,
          order: 'updated',
          is_archived: archived,
          hide_snorlax: false,
          ...(work ? { conversation_origin: 'tpp' } : { exclude_conversation_origin: 'tpp' }),
          expand: false,
        },
      },
    });
    if (
      page?.offset !== offset ||
      !Number.isSafeInteger(page.limit) ||
      page.limit < 1 ||
      !Number.isSafeInteger(page.total) ||
      page.total < offset ||
      !Array.isArray(page.items) ||
      page.items.length !== Math.min(page.limit, page.total - offset)
    )
      throw incomplete();
    const next = offset + page.limit;
    const data = [];
    for (const row of page.items) {
      if (
        !row?.id ||
        typeof row.is_archived !== 'boolean' ||
        typeof row.is_temporary_chat !== 'boolean'
      )
        throw incomplete();
      if (!belongs(row) || row.is_temporary_chat || row.is_archived !== archived) continue;
      data.push({
        id: row.id,
        title: row.title,
        createdAt: Date.parse(row.create_time),
        updatedAt: Date.parse(row.update_time),
        projectId: row.gizmo_id?.startsWith('g-p-') ? row.gizmo_id : null,
        isPinned: row.is_starred === true || row.pinned_time != null,
      });
    }
    return { data, nextCursor: next < page.total ? String(next) : null };
  }

  async function projects() {
    const projects = new Map();
    const seen = new Set();
    let cursor = null;
    do {
      const page = await request.safeGet('/gizmos/snorlax/sidebar', {
        ...options,
        parameters: { query: { cursor, limit: 20, owned_only: false, conversations_per_gizmo: 0 } },
      });
      if (!Array.isArray(page?.items)) throw incomplete();
      for (const item of page.items) {
        const project = item?.gizmo?.gizmo;
        if (!project?.id || projects.has(project.id)) throw incomplete();
        projects.set(project.id, { label: project.display?.name || project.id });
      }
      cursor = page.cursor ?? null;
      if (cursor !== null && (typeof cursor !== 'string' || !cursor || seen.has(cursor)))
        throw incomplete();
      seen.add(cursor);
    } while (cursor !== null);
    return { projects };
  }
  let metadata;
  return {
    ...account,
    list,
    projectMetadata: () => (metadata ??= projects()),
    // 重新使用列表的最近活动时间。单条详情的更新时间与列表使用不同口径。
    async read(id) {
      let cursor = null;
      do {
        if (!account.sameAccount()) throw unavailable();
        const page = await list(cursor);
        const row = page.data.find((item) => item.id === id);
        if (row) return row;
        cursor = page.nextCursor;
      } while (cursor !== null);
      return null;
    },
    async archivedFor(ids) {
      const archived = new Map();
      // 宿主的批量摘要最多十条；只核验本批成功的会话，不下载多年归档历史。
      for (let start = 0; start < ids.length; start += 10) {
        const batch = ids.slice(start, start + 10);
        const rows = await request.safePost('/conversations/batch', {
          ...options,
          requestBody: { conversation_ids: batch, include_full_history: false },
        });
        if (!Array.isArray(rows)) throw incomplete();
        for (const row of rows) {
          if (
            batch.includes(row?.id) &&
            row.is_archived === true &&
            !row.is_temporary_chat &&
            belongs(row)
          )
            archived.set(row.id, row);
        }
      }
      return archived;
    },
    // 置顶已在每条摘要内。Codex 的运行和计划任务保护不适用于这个来源。
    pinned: () => new Set(),
    scheduled: () => null,
    active: () => null,
    async archive(id) {
      if (!account.sameAccount()) throw unavailable();
      const action = archive({ scope, conversationId: id });
      if ((await action?.promise) !== 'archived') throw Error('ChatGPT 对话归档未完成。');
    },
  };
}
