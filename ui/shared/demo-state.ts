/* [INPUT]: Preview language, synthetic portfolio data or an explicitly supplied task snapshot.
 * [OUTPUT]: Typed example projections/terms and a copy-on-entry, revision-checked task adapter for moves and family completion.
 * [POS]: Shared preview data; never reads files, host state, model endpoints or credentials. Website calls omit task seeds.
 * [PROTOCOL]: Keep shared/AGENTS.md in sync. */
import { tr } from './i18n.js';
import type { PanelSnapshot, PromptItem } from './contracts';
import {
  columns as defaultColumns,
  emptyFields,
  type BoardViewMode,
  type Fields,
  type Task,
  type TaskRequest,
  type TaskState,
} from '../features/board/api';

export const headings = () => [tr('确定作品集内容'), tr('安排页面与布局'), tr('上线前检查')];
export function sampleProjection(explore = false): PanelSnapshot {
  const prompts: PromptItem[] = (
    explore
      ? [
          [
            '比较展示方式',
            '比较长页面与独立项目页。',
            '比较长页面和独立项目页，哪个更适合这三个作品？',
          ],
          [
            '探索呈现角度',
            '让每个作品更突出你的贡献。',
            '这些作品还可以从哪些角度展示我的个人贡献？',
          ],
          ['找出取舍', '先把第一版范围定下来。', '如果只能保留三个重点，我该怎样取舍作品集内容？'],
        ]
      : [
          [
            '拆解第一版',
            '把作品集方案分成两天可完成的步骤。',
            '请把作品集第一版拆解成两天内可完成的具体步骤。',
          ],
          [
            '检查移动端',
            '看看小屏阅读和图片加载还有哪些遗漏。',
            '帮我检查作品集在手机上阅读和加载图片时可能遗漏的问题。',
          ],
          [
            '准备验收',
            '给每一步一个清楚的完成标准。',
            '请把上线前的检查项整理成一份可逐项勾选的清单。',
          ],
        ]
  ).map(([label, summary, prompt]) => ({
    label: tr(label),
    summary: tr(summary),
    prompt: tr(prompt),
  }));
  return {
    instanceId: 'website',
    context: {
      runtimeGeneration: 1,
      paneKey: 'sample',
      sessionId: 'portfolio',
      assistantMessageId: 'answer',
      generation: 1,
    },
    answerHash: 'sample',
    viewToken: 'sample',
    promptToken: explore ? 'explore' : 'advance',
    outlineToken: 'sample',
    readingState: {
      viewToken: 'sample',
      contentToken: 'sample',
      activeTab: 'next',
      scrollTop: 0,
      promptPreviewIndex: 0,
      promptScrollTop: 0,
    },
    prompts,
    outlineItems: headings().flatMap((text, i) => [
      {
        id: String(i),
        text,
        labelText: text,
        displayLevel: 0,
        numberPrefix: '',
      },
      ...(i > 0
        ? [
            {
              id: `${i}:detail`,
              text: tr(i === 1 ? '桌面与手机' : '素材与加载'),
              labelText: tr(i === 1 ? '桌面与手机' : '素材与加载'),
              displayLevel: 1,
              numberPrefix: '',
            },
          ]
        : []),
    ]),
    outlineStatus: 'ready',
    outlineError: '',
    bridgeStatus: 'ok',
    bridgeError: '',
    scanBusy: false,
    scanStatus: 'ready',
    theme: 'light',
    hostTypography: {
      hostFontSize: 16,
      baseItemFontSize: 16,
      chromeFontSize: 14,
      iconFontSize: 18,
      fontFamily: 'inherit',
      source: 'sample',
      fontWeight: 400,
      labelWeight: 500,
    },
    display: { labelOnly: true, promptClickMode: 'fill' },
    sourceLabel: tr('个人作品集'),
    settings: {
      hostRestartPolicy: 'ask',
      enabled: true,
      answerOutlineEnabled: true,
      promptEnhancementEnabled: true,
      chatArchiveEnabled: true,
      gitHistoryEnabled: true,
      quickPromptsEnabled: true,
      quickPromptClickMode: null,
      quickPromptLabelOnly: false,
      grokbotEnabled: true,
      grokbotAutoSync: true,
      generationMode: 'manual',
      maxItems: 3,
      codexModel: '',
      nextCodexModel: '',
      promptCodexModel: '',
      terminologyCodexModel: '',
      directionSource: 'manual',
      directionLibrary: [],
      selectedDirections: [],
      quickPrompts: ['继续', '执行'].map((text) => ({ label: tr(text), prompt: tr(text) })),
      builtInDirections: [],
      directionLibraryLimit: 100,
      popoutSupported: false,
      available: true,
      reason: '',
      configurationRevision: 0,
      generationRevision: 0,
    },
  };
}

const taskNotes = '每个作品保留背景、个人贡献、最终结果和两张关键截图。';
const taskNames = [
  '整理三个代表作品',
  '完成首页布局',
  '确定第一版范围',
  '准备封面与截图',
  '检查移动端阅读',
  '补全联系方式',
];
function task(id: string, fields: Fields): Task {
  return {
    id,
    fields,
    archived: false,
    deleteRequested: false,
    remote: null,
    remoteMissing: false,
    conflict: null,
  };
}
// Only synthetic/in-memory task copies use these two actions. The running board writes through Rust.
export function previewCompletion(
  store: TaskState['store'],
  row: Task,
  done: boolean,
  receipt?: { id: string; children: string[] },
) {
  if (row.fields.completed === done) return;
  const links = (store.completedChildren ??= {});
  if (done && receipt) {
    const parent = store.tasks.find((t) => t.id === row.fields.parentId && t.id === receipt.id);
    if (!parent) throw Error('Stale task family');
    parent.fields.completed = true;
    if (receipt.children.length) links[parent.id] = receipt.children;
  }
  if (done) {
    const children = store.tasks.filter(
      (c) => c.fields.parentId === row.id && !c.fields.completed && !c.archived,
    );
    if (children.length) links[row.id] = children.map((c) => c.id);
    for (const c of children) c.fields.completed = true;
  } else {
    for (const c of store.tasks) {
      if (c.fields.parentId === row.id && links[row.id]?.includes(c.id)) c.fields.completed = false;
      if (row.fields.parentId === c.id && c.fields.completed) {
        c.fields.completed = false;
        delete links[c.id];
      }
    }
    delete links[row.id];
  }
}

export function previewRelocate(
  store: TaskState['store'],
  data: {
    id?: string;
    column?: string;
    title?: string;
    parentId?: string | null;
    anchorId?: string;
    after?: boolean;
    listId?: string;
    sectionId?: string | null;
  },
) {
  const row = store.tasks.find((t) => t.id === data.id);
  const parent = store.tasks.find((t) => t.id === data.parentId);
  if (
    !row ||
    (data.parentId &&
      (!parent ||
        parent === row ||
        parent.fields.parentId ||
        store.tasks.some((t) => t.fields.parentId === row.id)))
  )
    throw Error('Invalid demo move');
  row.fields.column = parent?.fields.column ?? data.column ?? row.fields.column;
  row.fields.parentId = parent?.id ?? null;
  row.fields.title = data.title ?? row.fields.title;
  const dest = parent?.remote?.calendarId ?? parent?.fields.calendarId ?? data.listId;
  if (dest) {
    row.fields.calendarId = dest;
    if (row.remote) {
      row.remote.calendarId = dest;
      const map = (store.appleSections ??= {});
      if (data.sectionId) map[row.remote.id] = data.sectionId;
      else delete map[row.remote.id];
    }
  }
  if (data.anchorId) {
    const rows = store.tasks.filter((t) => t !== row);
    const index = rows.findIndex((t) => t.id === data.anchorId);
    if (index < 0) throw Error('Invalid demo anchor');
    rows.splice(index + Number(!!data.after), 0, row);
    store.tasks = rows;
  }
}

export function createDemoTasks(seed?: TaskState, exampleViewMode: BoardViewMode = 'merged') {
  let serial = 6;
  let colSerial = 1;
  const state: TaskState = seed
    ? structuredClone(seed)
    : {
        status: 'ready',
        store: {
          revision: 0,
          boardEnabled: true,
          viewMode: exampleViewMode,
          syncEnabled: false,
          bindings: { calendarId: '' },
          columns: structuredClone(defaultColumns),
          collapsedColumns: [],
          collapsedTasks: [],
          inflight: null,
          tasks: taskNames.map((title, i) =>
            task(`sample-${i}`, {
              ...emptyFields(),
              title,
              column: i === 1 || i === 4 ? 'doing' : 'todo',
              completed: i === 2 || i === 5,
              priority: i === 0 ? 1 : i === 4 ? 5 : 0,
              notes: i === 0 ? taskNotes : '',
              parentId: i === 3 ? 'sample-0' : i === 4 ? 'sample-1' : null,
            }),
          ),
        },
      };
  const snapshot = () => {
    const result = structuredClone(state);
    if (!seed)
      result.store.tasks.forEach((item) => {
        const index = Number(item.id.replace('sample-', ''));
        if (item.fields.title === taskNames[index]) item.fields.title = tr(item.fields.title);
        if (item.id === 'sample-0' && item.fields.notes === taskNotes)
          item.fields.notes = tr(taskNotes);
      });
    return result;
  };
  const request: TaskRequest = async <T>(path: string, body?: unknown) => {
    if (path === 'tasks/state') return snapshot() as T;
    if (path !== 'tasks/command' || !body || typeof body !== 'object')
      throw Error('Unknown demo command');
    const data = body as {
      op: string;
      revision: number;
      id?: string;
      title?: string;
      action?: string;
      listId?: string;
      groupId?: string;
      sectionId?: string;
      targetGroupId?: string | null;
      expectedTitle?: string;
      target?: 'column' | 'task';
      collapsed?: boolean;
      fields?: Fields;
      before?: string;
      recompleteParent?: { id: string; children: string[] };
      archived?: boolean;
      viewMode?: BoardViewMode;
      displayMode?: 'board' | 'list';
    };
    if (data.revision !== state.store.revision) throw Error(tr('内容已更新，请重试'));
    if (data.op === 'editHierarchy') {
      const lists = state.store.appleLists ?? [];
      const list = lists.find((item) => item.id === data.listId);
      const account = state.store.appleCatalogAccounts?.find((item) =>
        item.listIds.includes(data.listId ?? ''),
      );
      const title = data.title?.trim();
      if (!list?.writable || !title) throw Error(tr('内容已更新，请重试'));
      let id = list.id;
      if (data.action === 'renameList' && list.title === data.expectedTitle) {
        list.title = title;
      } else if (data.action === 'renameSection') {
        const section = list.sections?.find((s) => s.id === data.sectionId);
        if (!section || section.title !== data.expectedTitle) throw Error(tr('内容已更新，请重试'));
        section.title = title;
        id = section.id;
      } else if (data.action === 'createSection') {
        id = crypto.randomUUID();
        (list.sections ??= []).push({ id, title });
      } else if (data.action === 'renameGroup' && account) {
        const group = account.groups.find((item) => item.id === data.groupId);
        if (!group || group.name !== data.expectedTitle) throw Error(tr('内容已更新，请重试'));
        id = group.id;
        group.name = title;
        for (const item of lists) {
          if (account.listIds.includes(item.id) && item.groupId === id) item.group = title;
        }
      } else if (data.action === 'createList' && account) {
        const groupId = data.targetGroupId === undefined ? list.groupId : data.targetGroupId;
        const group = account.groups.find((item) => item.id === groupId);
        if (groupId && !group) throw Error(tr('内容已更新，请重试'));
        id = crypto.randomUUID().toUpperCase();
        lists.push({ ...list, id, title, groupId, group: group?.name, sections: [] });
        account.listIds.push(id);
      } else throw Error(tr('内容已更新，请重试'));
      state.store.revision++;
      return { id } as T;
    }
    if (data.op === 'relocate') previewRelocate(state.store, data);
    else if (data.op === 'create' && data.fields?.title.trim()) {
      const nextFields = structuredClone(data.fields);
      if (nextFields.parentId) {
        const parent = state.store.tasks.find((t) => t.id === nextFields.parentId && !t.archived);
        if (parent && !parent.fields.parentId) nextFields.column = parent.fields.column;
        else nextFields.parentId = null;
      }
      const item = task(`visitor-${serial++}`, nextFields);
      if (data.sectionId && nextFields.calendarId) {
        const list = state.store.appleLists?.find((l) => l.id === nextFields.calendarId);
        if (!list?.sections?.some((s) => s.id === data.sectionId))
          throw Error(tr('内容已更新，请重试'));
        (state.store.pendingSections ??= {})[item.id] = {
          listId: list.id,
          sectionId: data.sectionId,
          review: false,
        };
      }
      state.store.tasks.push(item);
    } else if (data.op === 'update' && data.fields) {
      const item = state.store.tasks.find((item) => item.id === data.id);
      if (!item) throw Error('Unknown demo task');
      const nextFields = structuredClone(data.fields);
      if (nextFields.parentId) {
        const parent = state.store.tasks.find(
          (t) => t.id === nextFields.parentId && t.id !== item.id && !t.archived,
        );
        const hasChildren = state.store.tasks.some(
          (t) => t.fields.parentId === item.id && !t.archived,
        );
        if (!parent || parent.fields.parentId || hasChildren) throw Error('Invalid demo parent');
        nextFields.column = parent.fields.column;
      }
      previewCompletion(state.store, item, nextFields.completed, data.recompleteParent);
      const prevCol = item.fields.column;
      item.fields = nextFields;
      if (nextFields.column !== prevCol && !nextFields.parentId) {
        for (const child of state.store.tasks) {
          if (child.fields.parentId === item.id) child.fields.column = nextFields.column;
        }
      }
      if (typeof data.archived === 'boolean') {
        item.archived = data.archived;
        if (data.archived) {
          for (const child of state.store.tasks) {
            if (child.fields.parentId === item.id) child.fields.parentId = null;
          }
        }
      }
      if (data.before) {
        state.store.tasks = state.store.tasks.filter((t) => t !== item);
        const index = state.store.tasks.findIndex((t) => t.id === data.before);
        state.store.tasks.splice(index < 0 ? state.store.tasks.length : index, 0, item);
      }
    } else if (data.op === 'remove') {
      state.store.tasks = state.store.tasks.filter((item) => item.id !== data.id);
      for (const child of state.store.tasks) {
        if (child.fields.parentId === data.id) child.fields.parentId = null;
      }
    } else if (data.op === 'collapse' && data.id) {
      const key = data.target === 'task' ? 'collapsedTasks' : 'collapsedColumns';
      const current = new Set(state.store[key] ?? []);
      if (data.collapsed) current.add(data.id);
      else current.delete(data.id);
      state.store[key] = [...current];
    } else if (data.op === 'createColumn' && data.title?.trim()) {
      const cols = (state.store.columns ??= structuredClone(defaultColumns));
      const doneIdx = cols.findIndex((c) => c.id === 'done');
      cols.splice(doneIdx < 0 ? cols.length : doneIdx, 0, {
        id: `demo-col-${colSerial++}`,
        title: data.title.trim(),
      });
    } else if (data.op === 'renameColumn' && data.id && data.title?.trim()) {
      const col = state.store.columns?.find((c) => c.id === data.id);
      if (col) col.title = data.title.trim();
    } else if (data.op === 'deleteColumn' && data.id && data.id !== 'todo' && data.id !== 'done') {
      state.store.columns = (state.store.columns ?? structuredClone(defaultColumns)).filter(
        (c) => c.id !== data.id,
      );
      const fallback = state.store.columns.find((c) => c.id !== 'done')?.id || 'todo';
      for (const item of state.store.tasks) {
        if (item.fields.column === data.id) item.fields.column = fallback;
      }
      state.store.collapsedColumns = (state.store.collapsedColumns ?? []).filter(
        (id) => id !== data.id,
      );
    } else if (data.op === 'view') {
      if (data.viewMode) state.store.viewMode = data.viewMode;
      if (data.displayMode) state.store.displayMode = data.displayMode;
    } else throw Error('Unsupported demo command');
    state.store.revision++;
    return snapshot() as T;
  };
  return {
    request,
    tour(status: number) {
      const item = state.store.tasks.find((item) => item.id === 'sample-0');
      if (!item) return;
      item.fields.column = status === 1 ? 'doing' : 'todo';
      item.fields.completed = status === 2;
      for (const child of state.store.tasks) {
        if (child.fields.parentId === item.id) child.fields.column = item.fields.column;
      }
      state.store.revision++;
    },
  };
}

export function sampleTerms(): import('../features/terminology').Term[] {
  return [
    {
      id: 'responsive',
      name: tr('响应式布局'),
      english: 'Responsive layout',
      definition: tr('让页面随屏幕宽度调整排列。例如电脑上并排展示作品，手机上改为纵向阅读。'),
      category: [tr('页面与布局')],
    },
    {
      id: 'breakpoint',
      name: tr('断点'),
      english: 'Breakpoint',
      category: [tr('页面与布局')],
      definition: tr(
        '布局切换的宽度条件。比如空间不足时，两列作品变成一列，文字保持原本的可读大小。',
      ),
    },
    {
      id: 'loading',
      name: tr('首屏加载'),
      english: 'Initial load',
      category: [tr('性能')],
      definition: tr(
        '访客第一次看到页面内容所需的加载过程。先呈现标题和核心作品，其余图片按需要加载。',
      ),
    },
    {
      id: 'accessibility',
      name: tr('可访问性'),
      english: 'Accessibility',
      category: [tr('交互')],
      definition: tr(
        '让不同操作方式都能完成任务。键盘可到达按钮，焦点清楚，减少动态效果时仍能阅读和操作。',
      ),
    },
  ];
}
