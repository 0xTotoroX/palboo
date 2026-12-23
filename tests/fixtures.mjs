/*
 * [INPUT]: ui/shared/contracts.ts 共享类型。
 * [OUTPUT]: 无聊天和凭据的标准设置、字体投影 fixture。
 * [POS]: 验收共用数据；形状由完整类型检查约束。
 * [PROTOCOL]: 变更时更新此头部，然后检查 AGENTS.md。
 */
/** @satisfies {import('../ui/shared/contracts').Settings} */
export const fixtureSettings = {
  hostRestartPolicy: 'ask',
  popoutSupported: true,
  enabled: true,
  quickPromptsEnabled: true,
  quickPromptClickMode: null,
  quickPromptLabelOnly: false,
  answerOutlineEnabled: true,
  promptEnhancementEnabled: true,
  chatArchiveEnabled: true,
  gitHistoryEnabled: true,
  grokbotEnabled: false,
  grokbotAutoSync: true,
  generationMode: 'manual',
  codexModel: '',
  nextCodexModel: '',
  promptCodexModel: '',
  terminologyCodexModel: '',
  maxItems: 4,
  directionSource: 'auto',
  directionLibrary: [
    { id: 'advance', name: '整体推进', instruction: '推进完整目标', enabled: true },
    { id: 'gaps', name: '检查遗漏', instruction: '检查真实遗漏', enabled: true },
    { id: 'understand', name: '理解解释', instruction: '解释必要概念', enabled: true },
  ],
  builtInDirections: [
    { id: 'advance', name: '整体推进', instruction: '推进完整目标', enabled: true },
    { id: 'gaps', name: '检查遗漏', instruction: '检查真实遗漏', enabled: true },
    { id: 'understand', name: '理解解释', instruction: '解释必要概念', enabled: true },
  ],
  directionLibraryLimit: 36,
  selectedDirections: [],
  quickPrompts: [
    { label: '继续', prompt: '继续' },
    { label: '执行', prompt: '执行' },
  ],
  available: true,
  reason: '',
  configurationRevision: 1,
  generationRevision: 1,
};
/** @satisfies {import('../ui/shared/contracts').HostTypography} */
export const fixtureTypography = {
  source: 'fixture',
  fontFamily: '-apple-system',
  fontWeight: 400,
  labelWeight: 500,
  hostFontSize: 15,
  baseItemFontSize: 13,
  chromeFontSize: 12,
  iconFontSize: 16,
};
