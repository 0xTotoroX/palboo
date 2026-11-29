/* [INPUT]: Work 主聊天的原生账号、用户、聊天 ID 和已选择的文字参考资料。
 * [OUTPUT]: 绑定到新聊天的原生引用；首次发送、失败恢复由宿主负责。
 * [POS]: Side Chat 转独立 Work 聊天的账号隔离和首条消息接力。
 * [PROTOCOL]: 变更时核对 ui/codex/AGENTS.md。 */
import { tr } from '../shared/i18n.js';

export function cloudReferenceTarget(runtime, scope, id) {
  const account = runtime.c.SPnB?.exports;
  if (
    !id ||
    !account?.chatGptAuthenticatedAccountId$ ||
    !account.o8 ||
    !runtime.c.Ow2S?.exports?.Qc ||
    !runtime.c.aFoA?.exports?.CL ||
    !runtime.c.aFoA?.exports?.Dg ||
    !runtime.c.MrGp?.exports?.Jv ||
    typeof scope.watch !== 'function'
  )
    return null;
  const accountId = scope.get(account.chatGptAuthenticatedAccountId$);
  const userId = scope.get(account.o8);
  return accountId && userId ? { kind: 'cloud', accountId, userId, id } : null;
}

export function transcriptKey(target) {
  return JSON.stringify(
    target.kind === 'cloud'
      ? ['cloud', target.accountId, target.userId, target.id]
      : ['local', target.id],
  );
}

export const referenceId = (id) => 'palboo-side-transcript/' + id;

export function registerCloudReference(runtime, scope, id, text) {
  const key = runtime.c.Ow2S.exports.Qc;
  const items = scope.get(key, id);
  const owned = referenceId(id);
  if (!Array.isArray(items) || items.some((item) => item.id === owned && item.text !== text))
    throw Error(tr('当前宿主不支持此侧聊操作。'));
  if (!items.some((item) => item.id === owned)) scope.set(key, id, [...items, { id: owned, text }]);
  if (!scope.get(key, id)?.some((item) => item.id === owned && item.text === text))
    throw Error(tr('当前宿主不支持此侧聊操作。'));
}

// 宿主按引用 ID 设置 React key。保留用户的其他引用、文件及其移除控件。
export const quoteTile = '[class~="group/composer-attachment"]';
export function updateReferenceTiles(isOwned) {
  for (const tile of document.querySelectorAll(quoteTile)) {
    const prop = Object.getOwnPropertyNames(tile).find((k) => k.startsWith('__reactFiber$'));
    let hide = false;
    for (let node = prop && tile[prop], depth = 0; node && depth++ < 14; node = node.return) {
      if (node.key != null && isOwned(tile, node.key)) {
        hide = true;
        break;
      }
    }
    tile.toggleAttribute('data-palboo-transcript-quote', hide);
  }
}
