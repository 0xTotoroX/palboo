/* [INPUT]: 当前输入框关联、已提交的 Work/Codex 模型选择器。
 * [OUTPUT]: 拨盘与收藏共用的当前模型可选思考档、速度限制。
 * [POS]: 只读官方选择器，不打开菜单。 [PROTOCOL]: 见 ui/codex/AGENTS.md。 */
import { nativePath } from './side-chat-native.js';

export function pickerFor(trigger) {
  const matches = (nativePath(trigger) || [])
    .map((f) => f.memoizedProps)
    .filter(
      (p) =>
        typeof p?.onSelectModel === 'function' &&
        typeof p.onCommitPower === 'function' &&
        Array.isArray(p.powerSelections),
    );
  return matches.length === 1 ? matches[0] : null;
}

const available = (o) => !o.disabled && !o.isDisabled && !o.isLocked && !o.isCurrentOnly;
export function pickerPowers(picker) {
  return picker.powerSelections
    .filter((p) => p.model === picker.model && available(p))
    .map((p) => p.reasoningEffort);
}
export function pickerSpeedAvailable(picker, speed) {
  const tiers = picker.serviceTierOptions;
  if (!Array.isArray(tiers) || picker.serviceTierOptionsLoading) return false;
  if (speed === 'standard' && !tiers.some((o) => o.value === null)) return true;
  const value = speed === 'standard' ? null : speed === 'fast' ? 'priority' : 'ultrafast';
  return tiers.some((o) => o.value === value && available(o));
}
