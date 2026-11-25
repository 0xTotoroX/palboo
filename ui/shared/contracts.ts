/*
 * [INPUT]: 本机设置/受限字形 API（含独立常用语开关/点击模式/默认关闭的仅名称显示及默认关闭的新聊天/Dots 侧栏开关）、宿主上下文和弹出窗口协议。
 * [OUTPUT]: 无正文 HostSettingsAppearance（含导航、页标题、分组、行标签与说明的排版角色）与旧主题字段兼容、三种方向来源、方向库/位置与只读内置目录、Jev 同意及凭据状态、常用提示词配置与 quick-fill 命令、完整上下文哨兵 maxInputChars=0、启动策略 ask/force、独立胶囊/工作台偏好、停靠与浮窗各自的排列/顺序/双轴比例、独立功能字号、含分栏阅读位置的投影、呈现确认及操作身份、工作台聊天关联投影及模式命令的共享类型。
 * [POS]: 界面边界契约；侧聊保留无输入框入口的完整操作命令及临时恢复，AppearanceSettings.startup 保存下次启动显示与内外位置，lifecyclePreview 保存启停提示与设置预览共用的显示偏好。
 * [PROTOCOL]: 变更时更新此头部，然后检查 AGENTS.md。
 */
export interface HostSettingsAppearance {
  // 可选角色变量允许旧宿主回退；不携带页面正文或官方组件实现。
  theme: 'light' | 'dark';
  palettes?: Partial<Record<'light' | 'dark', Omit<HostSettingsAppearance, 'palettes'>>>;
  reducedMotion?: boolean;
  geometry?: Partial<
    Record<
      | 'space'
      | 'controlRadius'
      | 'buttonRadius'
      | 'toolbarRadius'
      | 'menuRadius'
      | 'menuItemRadius'
      | 'dialogRadius'
      | 'controlHeight'
      | 'controlPadding'
      | 'buttonGap'
      | 'menuPadding'
      | 'menuItemPadding'
      | 'menuItemHeight'
      | 'switchWidth'
      | 'switchHeight'
      | 'switchThumbSize'
      | 'switchOffset'
      | 'switchShadow'
      | 'cornerShape'
      | 'menuShadow'
      | 'menuBlur'
      | 'dialogShadow'
      | 'menuFontSize'
      | 'menuLineHeight'
      | 'menuGap'
      | 'buttonWeight'
      | 'navFontSize'
      | 'navLineHeight'
      | 'navRadius'
      | 'navWeight'
      | 'navGroupWeight'
      | 'pageTitleSize'
      | 'pageTitleLineHeight'
      | 'pageTitleWeight'
      | 'pageTitleTracking'
      | 'pageTitleFamily'
      | 'groupRadius'
      | 'headingSize'
      | 'headingLineHeight'
      | 'headingWeight'
      | 'headingTracking'
      | 'headingFamily'
      | 'headingLargeSize'
      | 'headingLargeLineHeight'
      | 'rowLabelSize'
      | 'rowLabelWeight'
      | 'rowLabelLineHeight'
      | 'rowLabelTracking'
      | 'rowLabelFamily'
      | 'descriptionSize'
      | 'descriptionWeight'
      | 'descriptionLineHeight'
      | 'descriptionTracking'
      | 'descriptionFamily'
      | 'transitionDuration'
      | 'transitionEase'
      | 'enterDuration'
      | 'enterEase'
      | 'exitEase'
      | 'tooltipRadius'
      | 'tooltipShape'
      | 'tooltipShadow'
      | 'tooltipSize'
      | 'tooltipWeight'
      | 'tooltipLineHeight'
      | 'tooltipTracking'
      | 'tooltipPaddingBlock'
      | 'tooltipPaddingInline',
      string
    >
  >;
  colors: Partial<
    Record<
      | 'page'
      | 'surface'
      | 'text'
      | 'muted'
      | 'tertiary'
      | 'accent'
      | 'accentText'
      | 'onAccent'
      | 'border'
      | 'hover'
      | 'input'
      | 'inputBorder'
      | 'selected'
      | 'navSelected'
      | 'groupBorder'
      | 'segmented'
      | 'segmentedHover'
      | 'ghostHover'
      | 'ghostActive'
      | 'sliderTrack'
      | 'focus'
      | 'switchTrack'
      | 'switchOn'
      | 'switchThumb'
      | 'danger'
      | 'inputHoverBorder'
      | 'inputFocusBorder'
      | 'placeholder'
      | 'disabledBackground'
      | 'disabledBorder'
      | 'disabledText'
      | 'primary'
      | 'primaryHover'
      | 'primaryActive'
      | 'primaryText'
      | 'menu'
      | 'menuHover'
      | 'backdrop'
      | 'selection'
      | 'scrollbar'
      | 'switchDisabled'
      | 'switchOnDisabled'
      | 'switchThumbDisabled'
      | 'tooltip'
      | 'tooltipText'
      | 'tooltipBorder'
      | 'scrollbarHover',
      string
    >
  >;
  typography: import('./typography').Typography;
}

export interface Direction {
  id: string;
  name: string;
  instruction: string;
  enabled: boolean;
}
export interface EditableSettings {
  hostRestartPolicy: 'ask' | 'force';
  quickPromptsEnabled: boolean;
  quickPromptClickMode: 'fill' | 'direct' | 'hybrid' | null;
  quickPromptLabelOnly: boolean;
  enabled: boolean;
  answerOutlineEnabled: boolean;
  promptEnhancementEnabled: boolean;
  chatArchiveEnabled: boolean;
  gitHistoryEnabled: boolean;
  grokbotEnabled: boolean;
  grokbotAutoSync: boolean;
  generationMode: 'auto' | 'manual';
  provider: 'codex' | 'api';
  protocol: 'responses' | 'chat_completions' | 'anthropic_messages' | 'auto';
  model: string;
  baseUrl: string;
  apiKeyEnv: string;
  maxItems: number;
  directionSource: 'auto' | 'manual' | 'smart';
  directionLibrary: Direction[];
  selectedDirections: string[];
  jev: { consent: boolean; endpoint: string; model: string };
  quickPrompts: { label: string; prompt: string }[];
  /** 0 preserves the complete latest question and answer; positive values limit input. */
  maxInputChars: number;
  maxOutputTokens: number;
  timeoutMs: number;
}
export interface Settings extends EditableSettings {
  builtInDirections: Direction[];
  directionLibraryLimit: number;
  terminologyEnabled?: boolean;
  terminologyImportsPending?: boolean;
  presentationError?: string;
  taskBoardEnabled?: boolean;
  modelControlEnabled?: boolean;
  webLibraryEnabled?: boolean;
  popoutSupported: boolean;
  apiKeyConfigured: boolean;
  storedApiKey: boolean;
  jevKeyConfigured: boolean;
  storedJevApiKey: boolean;
  baseUrlConfigured: boolean;
  available: boolean;
  reason: string;
  configurationRevision: number;
  generationRevision: number;
  environmentOverrides: string[];
}
export interface ContextSnapshot {
  runtimeGeneration: number;
  paneKey: string;
  sessionId: string;
  assistantMessageId: string;
  generation: number;
}
export interface HostTypography {
  hostFontSize: number;
  baseItemFontSize: number;
  chromeFontSize: number;
  iconFontSize: number;
  fontFamily: string;
  source: string;
  fontWeight: number;
  labelWeight: number;
}
export interface PromptItem {
  label: string;
  summary: string;
  prompt: string;
}
export interface OutlineItem {
  id: string;
  text: string;
  displayLevel: number;
  numberPrefix: string;
  labelText: string;
}
export interface ChatAssociation {
  mode: string;
  sessionId: string;
  label: string;
  available: boolean;
  canLock: boolean;
  canRetarget: boolean;
  selectedSessionId: string;
}
export interface PanelSnapshot {
  typography?: import('./typography').Typography | null;
  display?: { labelOnly: boolean; promptClickMode: string; fontSize?: number };
  instanceId: string;
  context: ContextSnapshot;
  answerHash: string;
  viewToken: string;
  promptToken: string;
  quickPromptToken?: string;
  outlineToken: string;
  readingState: PanelReadingState;
  prompts: PromptItem[];
  outlineItems: OutlineItem[];
  outlineStatus: string;
  outlineHistorical?: boolean;
  outlineError: string;
  bridgeStatus: string;
  bridgeError: string;
  scanBusy: boolean;
  scanStatus: string;
  theme: string;
  accentColor?: string;
  colors?: Record<string, string>;
  hostTypography: HostTypography;
  settings: Settings;
  sourceLabel: string;
  association?: ChatAssociation;
}
export interface PanelReadingState {
  taskView?: { search: string; stage: string; tab: string };
  viewToken: string;
  contentToken: string;
  activeTab: string;
  scrollTop: number;
  promptPreviewIndex: number;
  promptScrollTop: number;
  panes?: Partial<Record<'outline' | 'next', PanelPaneReadingState>>;
}
export interface PanelPaneReadingState {
  contentToken: string;
  scrollTop: number;
}
export interface PanelCommand {
  kind:
    | 'association'
    | 'fill'
    | 'quick-fill'
    | 'generate'
    | 'outline-refresh'
    | 'outline-jump'
    | 'outline-anchor'
    | 'outline-latest';
  instanceId: string;
  viewToken: string;
  context: ContextSnapshot;
  promptToken: string;
  quickPromptToken?: string;
  outlineToken: string;
  action?: string;
  sessionId?: string;
  index?: number;
  id?: string;
  anchor?: string;
  submit?: boolean;
  append?: boolean;
  draftFingerprint?: string;
}
export interface CommandResult {
  ok: boolean;
  message?: string;
  needsConfirmation?: boolean;
  draftFingerprint?: string;
}

export interface WorkbenchLayout {
  group: 'split' | 'tabs';
  active: 'outline' | 'next';
  mode: 'auto' | 'vertical' | 'horizontal';
  first: 'outline' | 'next';
  verticalRatio: number;
  horizontalRatio: number;
}

export interface PanelPreferences {
  open: boolean;
  activeTab: string;
  width: number;
  height: number;
  layoutMode: 'capsule' | 'workbench';
  feature?: 'workbench' | 'outline' | 'board';
  dockWidth: number;
  splitRatio: number; // Legacy dock vertical ratio.
  dockLayout: WorkbenchLayout | null;
  popoutLayout: WorkbenchLayout | null;
  dockOpen: boolean;
  sidebarNewChat?: boolean;
  sidebarDots?: boolean;
  material: string;
  liquidVariant: 'regular' | 'clear';
  fontOffset: number;
  fontSizes?: import('./features').FontSizes;
  labelOnly: boolean;
  promptClickMode: string;
  viewOrder: string[];
}
export interface PopoutBridge {
  hostFonts?: import('./host-fonts').HostFontSource;
  taskRequest(path: string, body?: unknown): Promise<unknown>;
  request(path: string, input?: unknown): Promise<CommandResult>;
  size(width: number, height: number): Promise<void>;
  save(ui: PanelPreferences): void;
  dock(options?: { expand?: boolean }): Promise<void>;
  cancelDock?(): void;
  motionActive?(): boolean;
  presented(): Promise<void>;
  pin(value: boolean): Promise<void>;
  native(message: Record<string, unknown>): void;
  notice(message: string): void;
}
declare global {
  const PALBOO_DEVELOPMENT: boolean;
  interface Window {
    __codexhostRendererBindingProbeV1?: {
      status(): {
        version: number;
        enabledAgents?: string[];
        availability?: Record<string, string>;
        selections?: { composerId: string; agent: string; phase?: string }[];
      };
    };
    __palbooHostCompatibility?: {
      capability(composer?: Element | null): {
        officialModel: boolean;
        externalModel?: boolean;
        message: string;
        composerId?: string;
        agent?: {
          current: string;
          label: string;
          locked: boolean;
          options: { id: string; label: string; available: boolean }[];
        } | null;
      };
      readExternal?(composer?: Element | null): {
        status: string;
        message: string;
        models: { id: string; label: string; reasoning: string[]; fast: boolean }[];
        current: { model: string; reasoning: string; speed: string } | null;
        stamp: string;
      };
      selectExternal?(
        composer: Element | null | undefined,
        selection: { model: string; reasoning: string; speed: string },
        signal?: AbortSignal,
      ): Promise<unknown>;
      selectAgent?(
        composer: Element | null | undefined,
        targetAgent: string,
        signal?: AbortSignal,
        options?: { handoffPrompt?: string; sourceDraft?: string },
      ): Promise<unknown>;
      collectHandoffContext?(
        composer: Element | null | undefined,
        scroll?: Element | null,
        target?: { id?: string; title?: string } | null,
        history?:
          | { role: 'user' | 'assistant'; content: { content_type: 'text'; text: string }[] }[]
          | null,
      ): {
        locked: boolean;
        sourceAgent: string;
        title: string;
        targetId: string;
        turns: { user: string; assistant: string }[];
        draft: string;
      } | null;
    };
    __palbooModelControl?: {
      prepareHandoff?(request?: {
        target?: { id?: string };
        expectedRevision?: string;
        agent?: string;
      }): unknown;
      inputTarget(): {
        id: string;
        token?: string;
        selection?: { model: string; reasoning: string; speed: string } | null;
        root: HTMLElement;
        scope: HTMLElement;
        composer: HTMLElement;
        trigger?: HTMLElement;
      } | null;
    };
    __palbooTypography?: ReturnType<
      typeof import('../codex/typography.js').createTypographyTracker
    >;
    __palbooTerminologyImports?: {
      verify(token: string, target: string): boolean;
      destroy(): void;
    };
    __palbooTerminology?: {
      startAnalysis(context: string): boolean;
      contextChanged(): void;
      contextKey(): string;
      locate(id: string, context: string): boolean;
      typography?(): {
        fontFamily: string;
        fontSize: number;
        fontWeight: string;
        lineHeight: number;
        letterSpacing: string;
        titleFamily: string;
        titleSize: number;
        titleWeight: string;
        zoom: number;
      } | null;
      verify(requestId: string, checkExchange?: boolean): boolean;
      progress(requestId: string, matches: Array<{ id: string; quote: string }>): Promise<boolean>;
      refresh(): Promise<void>;
      destroy(): void;
      lastError: string;
    };
    __palbooPromptEnhancer?: { verify(requestId: string): boolean; destroy(): void };
    __palbooSideChat?: {
      refresh(): void;
      bringToParent(): Promise<void>;
      makeIndependent(): Promise<void>;
      recovery(): { text: string } | null;
      destroy(): void;
    };
    __palbooSideChatRecovery?: { text: string };
    __palbooBots?: {
      read(): import('../features/bots/view').BotState['snapshot'];
      fill(input: any): { ok: boolean; message?: string };
      destroy(): void;
    };
    __buddyNativeChrome?: boolean;
    __buddyWindowControls?: {
      destroy?(): void;
      refresh(): void;
      geometryTransient(): boolean;
      normalSize(): number[] | null;
      update(state: {
        maximized?: boolean;
        minimized?: boolean;
        fullscreen?: boolean;
        hidden?: boolean;
        normalFrame?: { width: number; height: number } | null;
      }): void;
    };
    __companionNativeGlass?: boolean;
    __companionPopout?: PopoutBridge;
  }
}

export type SettingsAccent = { source: 'chatgpt' | 'palboo' | 'custom'; color: string };
export interface LifecyclePreviewPreferences {
  display: 'popup' | 'menu' | 'hidden';
  material: 'auto' | 'glass' | 'frosted' | 'matte';
  progress: 'line' | 'segments' | 'pixels' | 'energy';
}
export interface AppearanceSettings {
  lifecyclePreview?: LifecyclePreviewPreferences;
  startup?: { mode: 'restore' | 'closed' | 'open'; location: 'inside' | 'outside' };
  language?: 'system' | 'zh-CN' | 'en';
  settingsTheme?: 'codex' | 'light' | 'dark' | null;
  settingsStyle?: 'chatgpt' | 'palboo' | null;
  settingsAccent?: SettingsAccent;
  typography?: import('./typography').TypographyPreferences;
  surfaceTypography?: import('./typography').SurfaceTypography;
  launcherAction?: 'inside' | 'outside' | 'settings';
  launcherDoubleAction?: 'inside' | 'outside' | 'settings' | 'toggle';
  launcherContextAction?: 'inside' | 'outside' | 'settings' | 'toggle';
  settingsTarget?: 'plugin' | 'web';
  revision: number;
  webRevision: number;
  detached: boolean;
  returnOpen?: boolean | null;
  alwaysOnTop: boolean;
  position: { x: number; y: number } | null;
  ui: PanelPreferences;
}
