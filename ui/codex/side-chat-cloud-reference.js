/* [INPUT]: Work 主聊天的原生账号、用户、聊天状态和已选择的文字参考资料。
 * [OUTPUT]: 绑定目标聊天的原生引用；提交和失败恢复由宿主负责。
 * [POS]: Side Chat 带回和转独立 Work 聊天的原生引用适配。
 * [PROTOCOL]: 变更时核对 ui/codex/AGENTS.md。 */
import { tr } from '../shared/i18n.js';

export const cloudConversationState = (runtime) =>
  runtime.c.Kktf?.exports ?? runtime.c.MrGp?.exports;

export const cloudReferenceField = (runtime) =>
  runtime.c.LVH0?.exports?.BR ?? runtime.c.LVH0?.exports?.Qc ?? runtime.c.Ow2S?.exports?.Qc;

export function cloudReferenceTarget(runtime, scope, id) {
  const account = runtime.c.SPnB?.exports;
  if (
    !id ||
    !account?.chatGptAuthenticatedAccountId$ ||
    !account.o8 ||
    !cloudReferenceField(runtime) ||
    !runtime.c.aFoA?.exports?.CL ||
    !runtime.c.aFoA?.exports?.Dg ||
    !cloudConversationState(runtime)?.Jv ||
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

export function registerCloudReference(
  runtime,
  scope,
  id,
  text,
  { reference = referenceId(id), onWrite = () => {} } = {},
) {
  const key = cloudReferenceField(runtime);
  if (!key) throw Error(tr('当前宿主不支持此侧聊操作。'));
  const items = scope.get(key, id);
  if (!Array.isArray(items) || items.some((item) => item.id === reference && item.text !== text))
    throw Error(tr('当前宿主不支持此侧聊操作。'));
  if (!items.some((item) => item.id === reference)) {
    onWrite();
    scope.set(key, id, [...items, { id: reference, text }]);
  }
  if (!scope.get(key, id)?.some((item) => item.id === reference && item.text === text))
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
