import { tr } from './i18n.js';
/* [INPUT]: Authenticated feature transport and shared business DTOs.
 * [OUTPUT]: Persisted edge navigation, workspace icon mapping and placement, temporary landing time, main ownership, default fonts, recursive split geometry with optional visible membership/row collapse flags and revisioned named layout presets and transient view, preset and quick-prompt draft/disclosure contracts.
 * [POS]: Presentation boundary. [PROTOCOL]: Keep AGENTS.md in this module in sync. */
import type { BoardView } from '../features/board/app';
export const titles = {
  get outline() {
    return tr('回答大纲');
  },
  get board() {
    return tr('任务清单');
  },
  get 'task-progress'() {
    return tr('长任务进度');
  },
  get next() {
    return tr('下一步建议');
  },
  get prompts() {
    return tr('常用提示词');
  },
  get model() {
    return tr('模型切换');
  },
  get terms() {
    return tr('术语释义');
  },
  get bots() {
    return tr('Agent 委派');
  },
  get sites() {
    return tr('阅读与网页');
  },
  'git-history': 'Git',
};
export const toolTitles = {
  get agentDelegation() {
    return tr('Agent 委派');
  },
  get promptEnhancement() {
    return tr('提示词优化');
  },
  get chatArchive() {
    return tr('聊天归档');
  },
};
export type FeatureId = keyof typeof titles;
export const featureIcons: Record<FeatureId, string> = {
  outline: 'feature-outline',
  board: 'feature-board',
  'task-progress': 'feature-progress',
  next: 'feature-next',
  prompts: 'feature-prompts',
  model: 'feature-model',
  terms: 'feature-terms',
  bots: 'feature-bots',
  sites: 'feature-sites',
  'git-history': 'feature-git',
};
export type FontSizes = Partial<Record<FeatureId, number>>;
export const defaultFontSizes: Record<FeatureId, number> = {
  outline: 16,
  next: 16,
  prompts: 16,
  board: 15,
  'task-progress': 15,
  model: 14,
  terms: 14,
  bots: 14,
  sites: 14,
  'git-history': 14,
};
export function featureFontSize(id: FeatureId, sizes?: FontSizes, legacySize?: number) {
  const size =
    sizes?.[id] ??
    (['outline', 'next'].includes(id) ? legacySize : undefined) ??
    defaultFontSizes[id];
  return Math.round(Math.max(10, Math.min(24, size)) * 10) / 10;
}
export type Placement = 'sidebar' | 'overlay' | 'desktop' | 'edge';
export type ModelPresetDraft = {
  agent?: string;
  id: string;
  name: string;
  selection: { model: string; reasoning: string; speed: string };
  creating: boolean;
  replaceSelection?: boolean;
};
export type Reading = {
  git?: {
    threadId: string;
    limit: number;
    tree: string;
    list: { top: number; left: number; id?: string; offset?: number };
    commit?: string;
    comparison?: string;
    directoryOpen: boolean;
    directoryTop: number;
    detailTop: number;
    focused: boolean;
  };
  token?: string;
  top?: number;
  left?: number;
  selected?: number;
  previewTop?: number;
  board?: BoardView;
  progress?: import('../features/task-progress/state').ModuleReading[];
  progressDisclosure?: import('../features/task-progress/state').ProgressDisclosure;
  termsFilter?: 'current' | 'favorites' | 'mastered';
  termsSelected?: string;
  quickPromptEditing?: boolean;
  quickPromptExpanded?: string[];
  quickPromptSaved?: { items: { label: string; prompt: string }[]; revision: number };
  quickPromptDraft?: {
    index: number | null;
    remove: boolean;
    label: string;
    prompt: string;
    revision: number;
    items: { label: string; prompt: string }[];
  };
  modelSearch?: string;
  siteSearch?: string;
  modelTools?: boolean;
  modelOthers?: boolean;
  modelLeft?: number;
  modelPresetDraft?: ModelPresetDraft;
};
export type Entry = {
  id: FeatureId;
  modelColumns?: { revision: number; hiddenReasoningLevels: string[]; showPersistent?: boolean };
  desktopSupported?: boolean;
  placement: Placement;
  returnPlacement?: Placement;
  open: boolean;
  closing?: boolean;
  owner: string;
  size: [number, number];
  reveal: number;
  view: Reading;
  pending: { placement: Placement; owner: string; ready: boolean } | null;
};
export type LayoutGroup = {
  ids: string[];
  active: string;
  weight: number;
  collapsed?: boolean;
  tabPosition?: 'left';
};
export type LayoutNode = LayoutGroup | (FeatureLayout & { weight: number });
export type FeatureLayout = {
  axis: string;
  groups: LayoutNode[];
  visible?: string[];
  tabPosition?: 'left';
};
export type LayoutPresetScope = 'all' | 'sidebar' | 'overlay' | 'desktop';
export type LayoutPreset = {
  id: string;
  name: string;
  scope?: LayoutPresetScope;
  layout: FeatureLayout;
};
export type EdgeTabs = { order: string[]; selected: string };
export type FeatureState = {
  projection?: {
    snapshot: import('./contracts').PanelSnapshot | null;
    placements: ('sidebar' | 'overlay' | null)[];
    appearances: Partial<
      Record<'sidebar' | 'overlay', import('../surfaces/theme/appearance').Appearance>
    >;
  };
  delegationSetupAvailable?: boolean;
  scopeAllowed?: boolean;
  edgeTabs?: EdgeTabs;
  edgeTabsRevision?: number;
  mainManaged?: boolean;
  layouts?: Record<string, FeatureLayout>;
  layoutPresets?: LayoutPreset[];
  layoutPresetsRevision?: number;
  legacyLayouts?: Record<string, import('./contracts').WorkbenchLayout>;
  activeFeature?: string;
  mainPlacement?: Placement;
  returnPlacement?: Placement;
  pendingPlacement?: Placement | null;
  workbenchRevision?: string;
  legacyWindowVisible?: boolean;
  workbenchArrival?: {
    id: string;
    placement: Placement;
    visible?: boolean;
    landingAt?: number;
  } | null;
  mainWindow?: {
    lease: string;
    pid?: number | null;
    size: [number, number];
    visible?: boolean;
    busy?: boolean;
  };
  features: Entry[];
  appearance?: {
    language?: 'system' | 'zh-CN' | 'en';
    systemLanguage?: 'zh-CN' | 'en';
    typography?: import('./typography').Typography | null;
    typographyPreferences?: import('./typography').TypographyPreferences;
    edgeTypographyPreferences?: import('./typography').TypographyPreferences;
    theme?: string | null;
    fontSize?: number;
    colors?: Record<string, string>;
    themes: Record<string, import('../surfaces/theme/appearance').SurfaceTheme>;
  };
};
export type Request = <T = FeatureState>(
  input: Record<string, unknown>,
  signal?: AbortSignal,
) => Promise<T>;
