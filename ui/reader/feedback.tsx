/* [INPUT]: Reader operation and known, user-facing failure reasons.
 * [OUTPUT]: A localized notice with optional recovery actions.
 * [POS]: Reader UI only; never displays response bodies or transport diagnostics.
 * [PROTOCOL]: 变更时更新此头部，然后检查 AGENTS.md。 */
import { tr } from '../shared/i18n.js';
import { Icon } from '../shared/icons/react';

const expiredCredentials = '阅读凭据已过期，请从 Palboo 重新打开阅读器';
const reopenReasons = new Set([
  '笔记文件夹已移除，请从 Palboo 重新打开',
  '授权目录已更新，请重新打开阅读器',
  expiredCredentials,
]);

const publicReasons = new Set([
  ...reopenReasons,
  '无法读取授权目录',
  '目录文件过多，请选择更小的笔记目录',
  '笔记正文超过 128 MB 索引上限，请选择较小的目录',
  '无法保存笔记，请检查文件夹权限',
  '文件过大',
  '表格过大，请在原应用中打开',
  '表格无法打开，可能已加密或格式不受支持',
  'CSV 或 TSV 文件需要 UTF-8 编码',
  '文本文件需要 UTF-8 编码',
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
  return (error instanceof ReaderError && error.reason) || fallback;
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
      {notice.retry && !reopenReasons.has(notice.message) && (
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
