/* [INPUT]: Task command receipts and task projections. [OUTPUT]: Separate native operation and base editing feedback. Includes local read recovery.
 * [POS]: Board and Reminders settings presentation. See board/AGENTS.md. */
import { tr } from '../../shared/i18n.js';
import type { TaskState } from './api';

export type TaskNotice = {
  text: string;
  failed?: boolean;
  review?: 'local' | 'apple';
  at?: string;
  occurrence?: number;
  checkDelete?: boolean;
};

const storageError = '任务文件损坏，已停止写入以保留原数据';
const authorization = '请打开 Volair 的提醒事项连接器，点击「连接」完成授权';
export const connectReminder = '在提醒事项连接器中点击「连接」，完成后刷新列表。';
export const updateConnector = '请用「连接器下载与更新」安装或更新提醒事项连接器。';
export const reviewSync = '请在任务清单中核对待确认的同步操作。';
export const enableSync = 'Apple 同步结果未确认，请在任务清单设置中开启同步。';
export const readOnlyList = '列表只读，请在 Apple 提醒事项中查看权限。';
const localUnknown = '本机写入结果未确认，请核对清单。';
const appleUnknown = 'Apple 操作结果未确认，请先在 Apple 提醒事项中核对。';
export const readLocal = '无法读取本机待办。请确认 Palboo 正在运行，再打开清单。';
const readApple = '请打开提醒事项连接器，再刷新 Apple 列表。';
const syncListUnavailable = '同步列表不可用，请刷新列表并核对原列表的权限。';
const connectorUnavailable = [
  '找不到或无法读取提醒事项连接器发现文件',
  '登记的连接器进程未在指定回环地址监听',
  '无法读取本机提醒事项连接器',
];
const syncListErrors = ['没有可读取的提醒事项列表', '列表不存在或不可写，请重新授权并检查列表'];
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
  '列表不可写或已移出同步范围',
];
const knownTaskErrors: Record<string, string> = {
  '原分区已移走、已删除或不可写': '原分区已移走、已删除或不可写',
  分区编辑暂不可用: '分区编辑暂不可用',
  请先选择新建任务的默认列表: '请先选择提醒事项列表。',
  请先核对此前未确认的同步操作: reviewSync,
  请先核对此前未完成的同步操作: reviewSync,
  请先核对此前未确认的创建操作: reviewSync,
  '此任务的远端操作尚待确认，请先同步核对': reviewSync,
  请先完成提醒事项同步: reviewSync,
  该列表还有未同步的本地待办: '列表还有未同步的待办，请同步后再删除。',
  '默认写入列表正在使用，不能删除': '请先更换默认列表，再删除此列表。',
  提醒事项列表只读: readOnlyList,
  提醒事项连接器尚未获授权: connectReminder,
  [authorization]: connectReminder,
  '请使用随完整 Palboo.app 提供的提醒事项连接器，或单独安装连接器': updateConnector,
  [storageError]: '无法打开本机待办。请到备份与恢复检查可用备份。',
};

function rawMessage(error: unknown) {
  if (typeof error === 'string') return error;
  if (error && typeof error === 'object') {
    if ('data' in error && error.data && typeof error.data === 'object' && 'message' in error.data)
      return error.data.message;
    if ('message' in error) return error.message;
  }
}

export function taskReadNotice(state: TaskState | null, readFailed: boolean, confirmedAt?: number) {
  if (state?.error) return state.error === storageError ? knownTaskErrors[storageError] : readLocal;
  if (!readFailed) return '';
  if (!state) return readLocal;
  if (!confirmedAt) return '';
  const time = new Date(confirmedAt).toLocaleString(undefined, {
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
    hourCycle: 'h23',
  });
  return state.store.syncEnabled
    ? tr('本机清单未能刷新。上次确认于 {{time}}，Apple 同步状态待核对。', { time })
    : tr('本机清单未能刷新。上次确认于 {{time}}。', { time });
}

export function syncSettingsNotice(state: TaskState) {
  const { status, store } = state;
  if (!store.syncEnabled || store.inflight || !status) return '';
  if (status.includes('新建目标列表不存在或不可写'))
    return '有待办的 Apple 列表不可用，请在清单中核对。';
  if (status.startsWith('已核对待办；请升级提醒事项连接器至 ')) return status;
  if (connectorNeedsUpdate(status)) return updateConnector;
  return Object.hasOwn(knownTaskErrors, status) ? knownTaskErrors[status] : '';
}

export function inflightSyncNotice(state: TaskState) {
  const { status, store } = state;
  if (!store.inflight) return '';
  if (!store.syncEnabled) return enableSync;
  if (!status) return '';
  if (connectorUnavailable.includes(status)) return readApple;
  if (syncListErrors.includes(status)) return syncListUnavailable;
  if (connectorNeedsUpdate(status)) return updateConnector;
  const action = knownTaskErrors[status];
  return action === connectReminder || action === updateConnector ? action : '';
}

function connectorNeedsUpdate(message: string) {
  return message.includes('连接器') && /build|构建号|升级提醒事项连接器/.test(message);
}

export function taskCommandFailure(
  data: Record<string, unknown>,
  error: unknown,
  state: TaskState | null,
): TaskNotice {
  const message = rawMessage(error);
  const failed = true;
  if (message === '待办已变化，无法安全撤销或重做。') return { text: message, failed };
  if (data.op === 'reviewImages' || data.pastedImages || data.removedImages)
    return { text: '未能确认保存，请保留草稿并核对待办。', failed };
  if (data.op === 'relocate') return { text: '移动未确认，请刷新核对原列表和目标列表。', failed };
  if (
    typeof message === 'string' &&
    (message === '子任务暂不可修改，请先核对' || message === '父任务暂不可修改，请先核对')
  )
    return { text: message, failed };
  if (data.op === 'nativeTasks')
    return { text: '图片或层级操作未确认，请刷新核对后重试。', failed };
  if (typeof message === 'string') {
    if (Object.hasOwn(knownTaskErrors, message)) {
      const text = knownTaskErrors[message];
      if (text === reviewSync && state?.store.inflight?.action === 'deleteBoth')
        return {
          text: state.store.syncEnabled ? appleUnknown : enableSync,
          failed,
          checkDelete: true,
        };
      return { text, failed };
    }
    if (alreadyChanged.includes(message))
      return { text: '待办已在别处更新，请核对最新清单。', failed };
    if (connectorNeedsUpdate(message)) return { text: updateConnector, failed };
    if (catalogChanged.includes(message))
      return { text: 'Apple 目录已变化，请在任务清单设置中刷新目录。', failed };
    if (
      message.startsWith('功能正在交接') ||
      message === 'This feature is moving between surfaces. Try again shortly.'
    )
      return { text: '清单正在切换，请稍后操作。', failed };
  }
  if (data.op === 'editHierarchy' || data.op === 'deleteBoth' || data.op === 'restore') {
    if (data.op === 'deleteBoth' && state?.store.inflight?.action === 'deleteBoth')
      return {
        text: state.store.syncEnabled ? appleUnknown : enableSync,
        failed,
        checkDelete: true,
      };
    return { text: appleUnknown, failed, review: 'apple' };
  }
  if (['authorize', 'calendars', 'refreshHierarchy'].includes(String(data.op)))
    return { text: readApple, failed };
  const needsReview = ['remove', 'deleteColumn', 'uncertain', 'create', 'createColumn'];
  return {
    text: localUnknown,
    failed,
    review: needsReview.includes(String(data.op)) ? 'local' : undefined,
  };
}

export const createPending = '创建结果未确认，请在 Apple 提醒事项中核对。';
export const appleSaved = 'Apple 已保存，请在任务清单设置中刷新目录。';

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
  if (['createGroup', 'renameGroup', 'deleteGroup'].includes(String(data.action))) {
    const account = store.appleCatalogAccounts?.find(
      ({ listIds }) => typeof data.listId === 'string' && listIds.includes(data.listId),
    );
    if (!account) return false;
    const target = data.action === 'createGroup' ? resultId : data.groupId;
    if (typeof target !== 'string') return false;
    const group = account.groups.find(({ id }) => id.toLowerCase() === target.toLowerCase());
    return data.action === 'deleteGroup' ? !group : group?.name === data.title;
  }
  if (data.action === 'renameList') return list?.title === data.title;
  if (!list?.sections) return false;
  const section = list.sections.find(({ id }) => {
    const target = data.action === 'createSection' ? resultId : data.sectionId;
    return typeof target === 'string' && id.toUpperCase() === target.toUpperCase();
  });
  if (data.action === 'deleteSection') return !section;
  return section?.title === data.title;
}
