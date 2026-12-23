/*
 * [INPUT]: 已核验的本地 ComposerScope、完整匹配的新版或旧版宿主附件接口和侧聊文字快照。
 * [OUTPUT]: 原生粘贴文本卡片；内容哈希去重、写入前后核验、创建文件失败反馈及本次附件回收。
 * [POS]: 侧聊接力的本地附件适配，不改输入正文、不上传云端、不发送或读取原始会话文件。
 * [PROTOCOL]: 变更时更新此头部，然后检查 AGENTS.md。
 */
import { tr } from '../shared/i18n.js';

export const sideChatCardFailed = '未能创建侧聊记录卡片，原草稿已保留。';

export async function sideChatTextHash(text) {
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(text));
  return [...new Uint8Array(digest)].map((byte) => byte.toString(16).padStart(2, '0')).join('');
}

export async function attachLocalSideChatText(
  runtime,
  scope,
  text,
  preview,
  guard,
  onWrite = () => {},
) {
  const current = runtime.c.I1cu?.exports;
  const state = current ?? runtime.c.CiLO?.exports ?? runtime.c.TSib?.exports;
  // 26.1212 与上版共用模块名。只能取同一套附件列表、提交代次、模式、忙碌状态和更新器。
  const { cards, revision, mode, busy, update } =
    current?.V && !current.VH
      ? {
          cards: current.V,
          revision: current.T,
          mode: current.Y,
          busy: current.p,
          update: current.I2,
        }
      : {
          cards: state?.VH,
          revision: state?.kV,
          mode: state?.YH,
          busy: state?.TQ,
          update: state?.Rh,
        };
  if (
    scope?.value.kind !== 'local' ||
    scope.value.placement !== 'main' ||
    !cards ||
    !revision ||
    !mode ||
    !busy ||
    typeof update !== 'function' ||
    !globalThis.crypto?.subtle
  )
    return false;
  const rpc = runtime.c.Dgwo?.exports?.V?.(scope, 'local');
  if (
    typeof rpc?.createPastedTextAttachment !== 'function' ||
    typeof rpc.removePastedTextAttachment !== 'function' ||
    scope.get(mode) !== 'local'
  )
    return false;
  const before = scope.get(cards);
  if (!Array.isArray(before)) return false;
  const generation = scope.get(revision);
  if (generation == null || typeof scope.get(busy) !== 'boolean') return false;
  const changed = () => Error(tr('目标聊天或草稿已变化，已停止写入。'));
  const check = () => {
    guard();
    if (
      scope.get(revision) !== generation ||
      scope.get(mode) !== 'local' ||
      scope.get(busy) !== false
    )
      throw changed();
  };
  check();
  const filename = `palboo-side-chat-${await sideChatTextHash(text)}.md`;
  check();
  if (scope.get(cards) !== before) throw changed();
  if (
    before.some(
      (item) =>
        item.hostId === 'local' &&
        item.characterCount === text.length &&
        item.file?.path?.endsWith(`/${filename}`),
    )
  )
    return true;
  let file;
  try {
    file = await rpc.createPastedTextAttachment(text, `${tr('侧聊记录')}.md`, filename);
  } catch {
    check();
    throw Error(tr(sideChatCardFailed));
  }
  let registrationAttempted = false;
  try {
    check();
    if (!file?.path || scope.get(cards) !== before) throw changed();
    const attachment = { file, hostId: 'local', characterCount: text.length, preview };
    // 原生更新器传入 Immer 草稿代理；列表身份在调用前核验，不与代理比较。
    onWrite();
    registrationAttempted = true;
    update(scope, 'pastedTextAttachments', (items) => [...items, attachment]);
    check();
    const after = scope.get(cards);
    if (
      after.length !== before.length + 1 ||
      after.at(-1)?.file?.path !== file.path ||
      before.some((item, index) => after[index] !== item)
    )
      throw Error(tr('输入框未完整接收结果，请检查当前草稿。'));
    return true;
  } catch (error) {
    if (file?.path) {
      // 仅移除本次创建的路径；原卡片、用户后续添加的附件及正文保持原样。
      if (registrationAttempted) {
        try {
          update(scope, 'pastedTextAttachments', (items) =>
            items.filter((item) => item.file?.path !== file.path),
          );
        } catch {}
      }
      // 若卡片未能解除引用，保留文件，不能留下指向已删除文件的卡片。
      try {
        if (!scope.get(cards).some((item) => item.file?.path === file.path))
          await rpc.removePastedTextAttachment(file.path);
      } catch {}
    }
    throw error;
  }
}
