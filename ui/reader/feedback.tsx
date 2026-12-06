/* [INPUT]: Reader operation and known, user-facing failure reasons.
 * [OUTPUT]: A localized notice with optional recovery actions.
 * [POS]: Reader UI only; never displays response bodies or transport diagnostics.
 * [PROTOCOL]: 变更时更新此头部，然后检查 AGENTS.md。 */
import { tr } from '../shared/i18n.js';
import { Icon } from '../shared/icons/react';

const reopen = '请从 Palboo 重新打开阅读器。';
const expiredCredentials = '阅读凭据已过期，请从 Palboo 重新打开阅读器';
const removed = '笔记文件夹已移除。请在「阅读与网页」设置中重新添加。';
const refresh = '找不到文件，请刷新笔记目录。';
const smallerFolder = '目录过大，请在「阅读与网页」设置中选择较小的文件夹。';
const largeFile = '文件过大，请用原应用打开。';
const openElsewhere = '表格无法打开，请用原应用查看。';
const permissions = '无法保存笔记，请检查文件和文件夹的写入权限。';
const needsDifferentAction = new Set([
  reopen,
  removed,
  refresh,
  smallerFolder,
  largeFile,
  openElsewhere,
]);
const publicReasons = new Map([
  ['笔记文件夹已移除，请从 Palboo 重新打开', removed],
  ['授权目录已更新，请重新打开阅读器', reopen],
  [expiredCredentials, reopen],
  ['无法读取授权目录', '请检查笔记文件夹的路径和读取权限。'],
  ['目录文件过多，请选择更小的笔记目录', smallerFolder],
  ['笔记正文超过 128 MB 索引上限，请选择较小的目录', smallerFolder],
  ['来源笔记已不存在，请刷新', refresh],
  ['来源笔记不存在', refresh],
  ['笔记不存在，请刷新目录', refresh],
  ['表格不存在，请刷新目录', refresh],
  ['文本文件不存在，请刷新目录', refresh],
  ['无法保存笔记，请检查文件夹权限', permissions],
  ['无法保留文件权限', permissions],
  ['文件不可写或存在硬链接', '无法写入原文件，请复制草稿另存。'],
  ['文件过大', largeFile],
  ['表格过大，请在原应用中打开', openElsewhere],
  ['表格无法打开，可能已加密或格式不受支持', openElsewhere],
  ['表格内容无法解析', openElsewhere],
  ['CSV 或 TSV 文件需要 UTF-8 编码', '请将 CSV 或 TSV 文件另存为 UTF-8 编码。'],
  ['文本文件需要 UTF-8 编码', '文本文件需要 UTF-8 编码，请转换后重试。'],
]);

export class ReaderError extends Error {
  readonly reason: string;

  constructor(
    public status: number,
    message = '',
  ) {
    super();
    this.reason = publicReasons.has(message)
      ? message
      : status === 401 || status === 403
        ? expiredCredentials
        : '';
  }
}

export function readerMessage(error: unknown, fallback: string) {
  return error instanceof ReaderError ? (publicReasons.get(error.reason) ?? fallback) : fallback;
}

export function saveMessage(error: unknown) {
  if (!(error instanceof ReaderError) || !error.status || error.status >= 500)
    return '保存结果未确认，请先核对原文件。';
  const message = readerMessage(error, '保存失败，草稿已保留');
  if (message === reopen) return '笔记未保存。请先复制草稿，再从 Palboo 重新打开阅读器。';
  if (message === removed || message === refresh) return '找不到原文件，请复制草稿另存。';
  if (message === largeFile || message === smallerFolder)
    return '内容过大，无法保存。请复制草稿另存。';
  return message;
}

export type ReaderNotice = {
  message: string;
  retry?: () => void;
  neutral?: boolean;
};

export function ReaderFeedback({
  notice,
  dismiss,
}: {
  notice: ReaderNotice;
  dismiss?: () => void;
}) {
  return (
    <div className="reader-error">
      <span role={notice.neutral ? 'status' : 'alert'}>{tr(notice.message)}</span>
      {notice.retry && !needsDifferentAction.has(notice.message) && (
        <button onClick={notice.retry}>{tr('重试')}</button>
      )}
      {dismiss && (
        <button aria-label={tr('关闭')} onClick={dismiss}>
          <Icon name="close" />
        </button>
      )}
    </div>
  );
}
