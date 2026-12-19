/* [INPUT]: 当前工作台快照、实际布局与已有的功能消息。
 * [OUTPUT]: 三点菜单和 macOS 状态栏共用的位置、预设、选中状态和经过核对的写入。
 * [POS]: 只描述一份工作台的呈现，不移动贴边功能，不向原生菜单返回用户文稿。
 * [PROTOCOL]: 变更时检查 workspace/AGENTS.md。 */
import { tr } from '../../shared/i18n.js';
import {
  builtinLayout,
  builtinLayoutAvailable,
  builtinLayoutPresets,
  layoutPresetsForPlacement,
  mainFeatureIds,
  matchesLayoutPreset,
  matchingBuiltinLayout,
} from './layout-presets.js';

export function workbenchChoices(state, layout) {
  const placement = state.mainPlacement;
  const ids = mainFeatureIds(state);
  const saved = layoutPresetsForPlacement(state.layoutPresets || [], placement);
  const selected =
    layout && ids.length ? saved.find((p) => matchesLayoutPreset(p, layout, ids)) : null;
  const builtin = !selected && layout && ids.length ? matchingBuiltinLayout(layout, ids) : '';
  const desktop = placement === 'desktop' || state.features.some((entry) => entry.desktopSupported);
  return [
    {
      kind: 'placement',
      label: tr('工作台位置'),
      options: [
        { id: 'overlay', label: tr('内部悬浮'), icon: 'window-restore' },
        { id: 'sidebar', label: tr('聊天侧栏'), icon: 'dock' },
        { id: 'desktop', label: tr('独立窗口'), icon: 'detach' },
      ].map((item) => ({
        ...item,
        checked: item.id === placement,
        disabled: item.id === 'desktop' && !desktop,
      })),
    },
    {
      kind: 'builtin',
      label: tr('系统预设'),
      options: builtinLayoutPresets().map(({ id, menuLabel, icon }) => ({
        id,
        label: menuLabel,
        icon,
        checked: id === builtin,
        disabled: !layout || !builtinLayoutAvailable(id, ids),
      })),
    },
    {
      kind: 'custom',
      label: tr('自定义预设'),
      options: saved.map(({ id, name }) => ({
        id,
        label: name,
        icon: 'bookmark',
        checked: id === selected?.id,
        disabled: !ids.length,
      })),
    },
  ].filter((group) => group.options.length);
}

export function layoutContext(state, lease) {
  return {
    placement: state.mainPlacement,
    ...(lease ? { lease } : {}),
    expectedRevision: state.layoutPresetsRevision || 0,
    expectedLayout: structuredClone(state.layouts?.[state.mainPlacement] ?? null),
  };
}

export function applyWorkbenchChoice({ state, layout, lease, request, move }, kind, id) {
  const option = workbenchChoices(state, layout)
    .find((group) => group.kind === kind)
    ?.options.find((item) => item.id === id);
  if (!option || option.disabled) throw Error(tr('工作台状态已变化，请重新打开菜单。'));
  if (kind === 'placement') return option.checked ? undefined : move(id);
  const context = layoutContext(state, lease);
  if (kind === 'custom') return request({ op: 'main-preset-apply', ...context, id });
  const ids = mainFeatureIds(state);
  const entry = state.features.find((entry) => ids.includes(entry.id));
  return request({
    op: 'layout',
    id: entry.id,
    owner: entry.owner,
    placement: context.placement,
    expectedLayout: context.expectedLayout,
    layout: builtinLayout(id, layout, ids, state.activeFeature),
  });
}
