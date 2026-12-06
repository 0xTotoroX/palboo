/* [INPUT]: Task command receipts and task projections. [OUTPUT]: User-facing task feedback.
 * [POS]: Board and Reminders settings presentation. See board/AGENTS.md. */
import type { Fields, Task, TaskState } from './api';

export type TaskNotice = {
  text: string;
  failed?: boolean;
  review?: 'local' | 'apple';
  at?: string;
  fallback?: string;
};

const storageError = '任务文件损坏，已停止写入以保留原数据';
const authorization = '请打开 Volair 的提醒事项连接器，点击「连接」完成授权';
const alreadyChanged = [
  '任务已在别处更新，请刷新后再试；当前编辑未丢弃',
  '此任务已更新，请核对最新内容后重试',
  '任务不存在',
];
const catalogChanged = [
  '原列表已变化，请刷新目录',
  '原分区已变化，请刷新目录',
  '群组或所属账户已变化，请刷新目录',
  '名称已变化，请刷新目录',
  '所选列表不在同步范围',
];
const knownTaskErrors: Record<string, string> = {
  请先选择新建任务的默认列表: '请先选择提醒事项列表。',
  请先核对此前未确认的同步操作: '请先核对清单中待确认的同步操作。',
  请先核对此前未完成的同步操作: '请先核对清单中待确认的同步操作。',
  请先核对此前未确认的创建操作: '请先核对清单中待确认的同步操作。',
  '此任务的远端操作尚待确认，请先同步核对': '请先核对清单中待确认的同步操作。',
  请先完成提醒事项同步: '请先核对清单中待确认的同步操作。',
  该列表还有未同步的本地待办: '这个列表还有未同步的待办，无法删除。',
  '默认写入列表正在使用，不能删除': '默认列表无法删除。',
  列表不可写或已移出同步范围: '列表已不可写，请核对待办所属列表。',
  提醒事项列表只读: '提醒事项列表只读',
  提醒事项连接器尚未获授权: '请在提醒事项连接器中完成授权。',
  [authorization]: '请在提醒事项连接器中完成授权。',
  [storageError]: storageError,
};

function rawMessage(error: unknown) {
  if (typeof error === 'string') return error;
  if (error && typeof error === 'object') {
    if ('data' in error && error.data && typeof error.data === 'object' && 'message' in error.data)
      return error.data.message;
    if ('message' in error) return error.message;
  }
}

export function taskReadNotice(state: TaskState | null, readFailed: boolean) {
  if (state?.error) return state.error === storageError ? storageError : '暂时无法读取本机待办。';
  if (readFailed)
    return state ? '暂时无法读取本机待办，仍显示上次的清单。' : '暂时无法读取本机待办。';
  return '';
}

export function syncSettingsNotice(state: TaskState) {
  const { status, store } = state;
  if (!store.syncEnabled || store.inflight || !status) return '';
  if (
    ['尚未同步', 'ready', 'demo', '正在核对提醒事项…', '已与 Apple 提醒事项核对'].includes(
      status,
    ) ||
    status.startsWith('同步已暂停') ||
    /^已核对；\d+ 项需要处理$/.test(status)
  )
    return '';
  if (status.includes('新建目标列表不存在或不可写'))
    return '有待办的 Apple 列表不可用，请在清单中核对。';
  if (status.includes('自动清理') && status.includes('连接器'))
    return '请更新提醒事项连接器以使用自动清理。';
  if (status.startsWith('已核对待办；清理暂未完成'))
    return '待办已核对，Apple 列表或分区的清理尚未完成。';
  return Object.hasOwn(knownTaskErrors, status)
    ? knownTaskErrors[status]
    : '暂时无法核对 Apple 提醒事项，仍显示上次的列表。';
}

export function taskCommandFailure(
  data: Record<string, unknown>,
  error: unknown,
  state: TaskState | null,
): TaskNotice {
  const message = rawMessage(error);
  const failed = true;
  if (typeof message === 'string') {
    if (Object.hasOwn(knownTaskErrors, message)) return { text: knownTaskErrors[message], failed };
    if (alreadyChanged.includes(message))
      return { text: '待办已在别处更新，请核对最新清单。', failed };
    if (message.includes('连接器') && (message.includes('build') || message.includes('请升级')))
      return { text: '请更新提醒事项连接器后再操作。', failed };
    if (catalogChanged.includes(message))
      return { text: 'Apple 目录已变化，请刷新后核对。', failed };
    if (
      message.startsWith('功能正在交接') ||
      message === 'This feature is moving between surfaces. Try again shortly.'
    )
      return { text: '清单正在切换，请稍后操作。', failed };
  }
  if (data.op === 'editHierarchy' || data.op === 'deleteBoth') {
    if (data.op === 'deleteBoth' && state?.store.inflight?.action === 'deleteBoth')
      return { text: deletePending, failed };
    return { text: 'Apple 操作结果未确认，请先在 Apple 提醒事项中核对。', failed, review: 'apple' };
  }
  if (['authorize', 'calendars', 'refreshHierarchy'].includes(String(data.op)))
    return { text: '暂时无法读取 Apple 列表，仍保留上次的列表。', failed };
  if (data.op === 'restore')
    return { text: '恢复结果待确认，请在清单和 Apple 提醒事项中核对。', failed, review: 'apple' };
  if (['remove', 'deleteColumn', 'uncertain'].includes(String(data.op))) {
    return { text: '本机操作结果未确认，请先核对清单。', failed, review: 'local' };
  }
  if (data.op === 'create' || data.op === 'createColumn')
    return { text: '创建结果未确认，请先核对清单。', failed, review: 'local' };
  return { text: '未确认本机保存，请核对清单后再试。', failed };
}

export const deletePending = 'Apple 删除结果待确认。同步开启后会自动核对。';
export const createPending = 'Apple 创建结果待确认，请先在提醒事项中核对。';
export const updatePending = '已保存在 Palboo，Apple 同步结果待确认。';
export const applePending = '已保存在 Palboo，尚未同步到 Apple 提醒事项。';
export const appleSaved = 'Apple 已确认操作，目录暂未更新。';

export function sameReminderFields(left: Fields | undefined, right: Fields) {
  return (
    left?.title === right.title && left.notes === right.notes && left.completed === right.completed
  );
}

export function shouldCheckApple(data: Record<string, unknown>, state: TaskState | null) {
  if (!state || (!state.store.syncEnabled && !state.store.bindings.calendarId)) return false;
  if (data.op === 'create' || data.op === 'restore') return true;
  if (data.op === 'resolve') return data.choice === 'local';
  const original = data.expectedTask as Task | undefined;
  return (
    data.op === 'update' &&
    !!original &&
    !sameReminderFields(data.fields as Fields, original.fields)
  );
}

export function catalogEditObserved(
  store: TaskState['store'] | undefined,
  data: Record<string, unknown>,
  resultId: unknown,
) {
  if (!store?.appleLists) return false;
  const list = store.appleLists.find(({ id }) => id === data.listId);
  if (data.action === 'deleteList') return !list;
  if (data.action === 'createList')
    return (
      typeof resultId === 'string' &&
      store.appleLists.some(({ id }) => id.toUpperCase() === resultId.toUpperCase())
    );
  if (data.action === 'renameGroup')
    return store.appleCatalogAccounts?.some(
      ({ listIds, groups }) =>
        typeof data.listId === 'string' &&
        listIds.includes(data.listId) &&
        groups.some(({ id, name }) => id === data.groupId && name === data.title),
    );
  if (data.action === 'renameList') return list?.title === data.title;
  if (!list?.sections) return false;
  const section = list.sections.find(({ id }) => {
    const target = data.action === 'createSection' ? resultId : data.sectionId;
    return typeof target === 'string' && id.toUpperCase() === target.toUpperCase();
  });
  if (data.action === 'deleteSection') return !section;
  return section?.title === data.title;
}
