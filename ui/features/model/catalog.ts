import { tr } from '../../shared/i18n.js';
/* [INPUT]: 原生模型目录和偏好。
 * [OUTPUT]: 模型能力、完整选择比对、思考档排序、两处预设标签的显示规则、顺序与厂家分组。
 * [POS]: 快切与设置共用的纯分类逻辑，不执行切换或保存。
 * [PROTOCOL]: 变更时更新此头部，然后检查 AGENTS.md。 */
export type Selection = { model: string; reasoning: string; speed: string };
export const sameModelSelection = (a?: Selection | null, b?: Selection | null) =>
  !!a && !!b && a.model === b.model && a.reasoning === b.reasoning && a.speed === b.speed;
export type Model = {
  id: string;
  label: string;
  reasoning: string[];
  fast: boolean;
  ultrafast?: boolean;
};
const reasoningOrder = ['off', 'none', 'minimal', 'low', 'medium', 'high', 'xhigh', 'max', 'ultra'];
export function reasoningLevels(models: Model[], showPersistent = false) {
  const levels = models.flatMap((model) => (model.reasoning.length ? model.reasoning : ['']));
  const columns = new Set(levels);
  const persistent = columns.delete('persistent');
  const rank = (level: string) => {
    const i = reasoningOrder.indexOf(level);
    return i < 0 ? reasoningOrder.length : i;
  };
  const sorted = [...columns].sort((a, b) => rank(a) - rank(b));
  if (showPersistent && persistent) sorted.push('persistent');
  return sorted;
}
export const modelLabel = (value: string) => value.charAt(0).toUpperCase() + value.slice(1);
export const modelSpeeds = ['standard', 'fast', 'ultrafast'] as const;
export type ModelSpeed = (typeof modelSpeeds)[number];
export function modelSpeedLabel(speed: ModelSpeed) {
  return speed === 'ultrafast' ? tr('超快') : speed === 'fast' ? tr('快速') : tr('标准');
}
export function supportsModelSpeed(model: Model | undefined, speed: string) {
  return (
    !!model &&
    (speed === 'standard' ||
      (speed === 'fast' && model.fast) ||
      (speed === 'ultrafast' && model.ultrafast === true))
  );
}
export type ModelOverride = { manufacturer?: string; groupId?: string };
export type AgentOrganization = {
  modelColumnWidth?: number;
  pinned: string[];
  modelOrder?: string[] | null;
  groups?: { id: string; name: string }[];
  modelOverrides?: Record<string, ModelOverride>;
  groupOrder?: string[];
  expandedGroups?: string[] | null;
};
export type ModelPreferences = AgentOrganization & {
  enabled: boolean;
  hiddenReasoningLevels?: string[];
  showPersistent?: boolean;
  pinnedAgents?: string[];
  agentOrganizations?: Record<string, AgentOrganization>;
  presets: {
    id: string;
    name: string;
    selection: Selection;
    agent?: string;
    catalogPin?: boolean;
  }[];
};
export type ModelState = {
  revision: number;
  snapshot: {
    source?: 'chatgpt';
    selectedModelIds?: string[];
    target: unknown;
    revision: string;
    status: string;
    message: string;
    current: Selection | null;
    models: Model[];
  };
  preferences: ModelPreferences;
};
// 按速度分别给重名预设编号，保留已保存的名称和选择。
const presetNameKey = (name: string) => name.trim().normalize('NFC').toLowerCase();
const presetSpeedKey = (speed?: string) =>
  speed === 'fast' || speed === 'ultrafast' ? speed : 'standard';
const presetNameLimit = (name: string, suffix = '') => {
  const chars = [...name.trim()];
  const encoder = new TextEncoder();
  while (encoder.encode(chars.join('') + suffix).length > 256) chars.pop();
  return chars.join('').trimEnd() + suffix;
};
export function modelPresetTag(preset: ModelPreferences['presets'][number], models: Model[]) {
  const { name, selection } = preset;
  const modelName = models.find((m) => m.id === selection.model)?.label || selection.model;
  // 旧预设只存名称。沿用添加时的截断和编号规则，其他名称直接作标签。
  const suffix = name.match(/ (?:[2-9]|[1-9]\d+)$/)?.[0] ?? '';
  const showDetails = name === modelName || name === presetNameLimit(modelName, suffix);
  return { preset, modelName, showDetails };
}
export function uniquePresetName(
  name: string,
  existing: readonly { name: string; selection?: Pick<Selection, 'speed'>; agent?: string }[],
  speed = 'standard',
  agent?: string,
): string {
  const used = new Set(
    existing
      .filter(
        (p) => p.agent === agent && presetSpeedKey(p.selection?.speed) === presetSpeedKey(speed),
      )
      .map((p) => presetNameKey(p.name)),
  );
  const base = presetNameLimit(name);
  let candidate = base;
  for (let n = 2; used.has(presetNameKey(candidate)); n++)
    candidate = presetNameLimit(base, ` ${n}`);
  return candidate;
}
export function uniquePresetNames(
  presets: ModelPreferences['presets'],
): ModelPreferences['presets'] {
  const seen = new Set<string>();
  const result: ModelPreferences['presets'] = [];
  for (const preset of presets) {
    const key = (name: string) =>
      `${preset.agent || ''}:${presetSpeedKey(preset.selection.speed)}:${presetNameKey(name)}`;
    const name = seen.has(key(preset.name))
      ? uniquePresetName(preset.name, [...presets, ...result], preset.selection.speed, preset.agent)
      : preset.name;
    seen.add(key(name));
    result.push(name === preset.name ? preset : { ...preset, name });
  }
  return result;
}
const manufacturers = [
  ['OpenAI', /^(?:gpt(?:[-\s]|\d)|chatgpt(?:[-\s]|$)|o[134](?:[-\s]|$))/i],
  ['Anthropic', /^claude(?:[-\s]|$)/i],
  ['Google', /^(?:gemini|gemma)(?:[-\s]|$)/i],
  ['DeepSeek', /^deepseek(?:[-\s]|$)/i],
  ['阿里云', /^qwen(?:[-\s]|\d|$)/i],
  ['智谱', /^glm(?:[-\s]|\d|$)/i],
  ['月之暗面', /^(?:kimi|moonshot)(?:[-\s]|$)/i],
  ['xAI', /^grok(?:[-\s]|$)/i],
  ['MiniMax', /^minimax(?:[-\s]|$)/i],
  ['阶跃星辰', /^step(?:[-\s]|\d|$)/i],
  ['腾讯', /^(?:hunyuan|hy[234])(?:[-\s]|$)/i],
  ['Meta', /^llama(?!.*nemotron)(?:[-\s]|\d|$)/i],
  ['Mistral', /^(?:mistral|mixtral|codestral|devstral|magistral)(?:[-\s]|$)/i],
  ['百度', /^ernie(?:[-\s]|\d|$)/i],
  ['字节跳动', /^(?:doubao|seed)(?:[-\s]|\d|$)/i],
  ['小米', /^mimo(?:[-\s]|$)/i],
  ['Amazon', /^(?:(?:(?:us|eu|apac|global)\.)?amazon[.\s-])?nova(?:[-\s]|$)/i],
  ['Cohere', /^(?:cohere[.\s-])?command(?:[-\s]|$)/i],
  ['Microsoft', /^(?:phi|mai)(?:[-\s]|\d|$)/i],
  ['NVIDIA', /^(?:(?:nvidia[-\s])?nemotron|llama[-\d.]*[-\s]nemotron)(?:[-\s]|$)/i],
] as const;
export const manufacturerNames = manufacturers.map(([name]) => name);
export function manufacturerLabel(name: string): string {
  return manufacturerNames.includes(name as (typeof manufacturerNames)[number]) ? tr(name) : name;
}
export function manufacturerValue(label: string): string {
  return manufacturerNames.find((name) => tr(name) === label) || label;
}
export function automaticManufacturer(model: Model): string {
  // 渠道前缀不代表厂家。只识别末段模型系列，名称冲突时保留未分类。
  const names = [model.id, model.label].map((value) =>
    (value.split('/').at(-1) || '').trim().replaceAll('_', '-'),
  );
  const matches = manufacturers.filter(([, pattern]) => names.some((name) => pattern.test(name)));
  return matches.length === 1 ? matches[0][0] : '';
}
export function manufacturer(model: Model, prefs: ModelPreferences): string {
  return prefs.modelOverrides?.[model.id]?.manufacturer || automaticManufacturer(model);
}
export function modelGroup(model: Model, prefs: ModelPreferences) {
  const custom = prefs.groups?.find((g) => g.id === prefs.modelOverrides?.[model.id]?.groupId);
  const maker = manufacturer(model, prefs);
  return custom
    ? { id: `custom:${custom.id}`, name: custom.name }
    : {
        id: maker ? `vendor:${maker}` : 'unknown',
        name: maker ? manufacturerLabel(maker) : tr('未分类'),
      };
}
export function orderedModelIds(models: Model[], prefs: ModelPreferences) {
  return [...new Set([...(prefs.modelOrder || prefs.pinned), ...models.map((m) => m.id)])];
}
export function groupedModels(models: Model[], prefs: ModelPreferences, includeEmpty = false) {
  const groups = new Map<string, { id: string; name: string; models: Model[] }>();
  if (includeEmpty)
    for (const group of prefs.groups || [])
      groups.set(`custom:${group.id}`, { id: `custom:${group.id}`, name: group.name, models: [] });
  const byId = new Map(models.map((model) => [model.id, model]));
  for (const id of orderedModelIds(models, prefs)) {
    const model = byId.get(id);
    if (!model) continue;
    const group = modelGroup(model, prefs);
    if (!groups.has(group.id)) groups.set(group.id, { ...group, models: [] });
    groups.get(group.id)!.models.push(model);
  }
  const fallback = [...groups.keys()].sort((a, b) =>
    a === 'unknown' ? 1 : b === 'unknown' ? -1 : a.localeCompare(b, 'en'),
  );
  return [...new Set([...(prefs.groupOrder || []), ...fallback])].flatMap((id) => {
    const group = groups.get(id);
    return group ? [group] : [];
  });
}
