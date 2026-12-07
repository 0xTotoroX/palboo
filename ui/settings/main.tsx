import type { FeaturePage } from '../shared/feature-order';
import { featureCount, overviewIcons, settingsFeatureGroups } from './feature-groups';
import { Icon } from '../shared/icons/react';
import { tr } from '../shared/i18n.js';
/* [INPUT]: 现有设置表单、认证 API、共用设置控件及 PALBOO 矢量字标。
 * [OUTPUT]: 设置页使用单个可见页名，窄屏标题即目录入口；分组表单保留草稿、保存与错误反馈。
 * [POS]: 设置展示层，不执行后台业务或读取聊天正文。
 * [PROTOCOL]: 变更时同步 settings/AGENTS.md。 */
import { setLocale, getLocale } from '../shared/i18n.js';
import { useLocale } from '../shared/use-locale';
import { StrictMode, Suspense, lazy, useEffect, useLayoutEffect, useRef, useState } from 'react';
import type { BotCatalog } from './bot-settings';
import { createRoot } from 'react-dom/client';
import '../shared/tokens.css';
import './styles.css';
import './settings-layout.css';
import '../features/model/styles.css';
import './settings-preview.css';
import './terminology-settings.css';
import './settings-controls.css';
import './settings-host.css';
import './settings-motion.css';
import '../surfaces/workspace/styles.css';
import './layout-preview.css';
import './lifecycle-preview.css';
import { PalbooWordmark } from '../shared/brand';
import { useCompanion, type Settings, type EditableSettings } from './api';
import { useSettingsForm } from './use-settings-form';
import {
  SettingsOutline,
  useSettingsPage,
  pageTitles,
  type SettingsPage,
} from './settings-outline';
import { SettingsForm, FeatureSwitch, FeatureDetailsContext, Feedback } from './settings-controls';
import { NextSettings } from './next-settings';
import { QuickPromptSettings } from './quick-prompt-settings';
import { ModelSettings } from './model-settings';
import { useTasks } from '../features/board/api';
import { ConnectionSettings } from './connection-settings';
import { useAgentSkill } from './agent-skill-settings';
import { GeneralSettings } from './general-settings';
import { SettingsSearch } from './settings-search';
import { FeaturePlacement, FeatureSettings, useFeaturePlacementSettings } from './feature-settings';
import type { FeatureId } from '../shared/features';
import { SettingsDisclosure } from './settings-disclosure';
import { useProgressPreview } from './progress-preview';
import { PreviewFrame } from './preview-frame';
import { PromptPreview } from './prompt-preview';
import { useBrandEyeBlink, useSettingsMotion } from './settings-motion';
import { SettingsTheme } from './settings-theme';
import type { AppearanceSettings } from '../shared/contracts';
import type { SurfaceState } from './surface-settings';
import type { ModelState } from '../features/model/catalog';
import type { WebLibrary } from '../shared/web-library';

const BackupSettings = lazy(() =>
  import('./backup-settings').then((module) => ({ default: module.BackupSettings })),
);
const BotSettings = lazy(() =>
  import('./bot-settings').then((module) => ({ default: module.BotSettings })),
);
const BotSetupSettings = lazy(() =>
  import('./bot-settings').then((module) => ({ default: module.BotSetupSettings })),
);
const WebLibrarySettings = lazy(() =>
  import('./web-library-settings').then((module) => ({ default: module.WebLibrarySettings })),
);
const TerminologySettings = lazy(() =>
  import('./terminology-settings').then((module) => ({ default: module.TerminologySettings })),
);
const TaskSettings = lazy(() =>
  import('./task-settings').then((module) => ({ default: module.TaskSettings })),
);
const ModelControlSettings = lazy(() =>
  import('./model-control-settings').then((module) => ({ default: module.ModelControlSettings })),
);
const SurfaceSettings = lazy(() =>
  import('./surface-settings').then((module) => ({ default: module.SurfaceSettings })),
);
const AgentSkillSettings = lazy(() =>
  import('./agent-skill-settings').then((module) => ({ default: module.AgentSkillSettings })),
);
const ChatArchiveSettings = lazy(() =>
  import('./chat-archive-settings').then((module) => ({ default: module.ChatArchiveSettings })),
);
const SettingsPreview = lazy(() =>
  import('./settings-preview').then((module) => ({ default: module.SettingsPreview })),
);
const GitHistoryPreview = lazy(() =>
  import('./git-history-preview').then((module) => ({ default: module.GitHistoryPreview })),
);

function editable(value: Settings): EditableSettings {
  const {
    enabled,
    answerOutlineEnabled,
    promptEnhancementEnabled,
    sideChatHandoffEnabled = true,
    sideChatIndependentEnabled = true,
    chatArchiveEnabled = true,
    gitHistoryEnabled = true,
    taskProgressEnabled = false,
    quickPromptsEnabled,
    quickPromptClickMode,
    quickPromptLabelOnly,
    grokbotEnabled,
    grokbotAutoSync,
    generationMode,
    hostRestartPolicy,
    provider,
    protocol,
    model,
    baseUrl,
    apiKeyEnv,
    maxItems,
    directionSource,
    directionLibrary,
    selectedDirections,
    jev,
    quickPrompts,
    maxInputChars,
    maxOutputTokens,
    timeoutMs,
  } = value;
  return {
    enabled,
    answerOutlineEnabled,
    promptEnhancementEnabled,
    sideChatHandoffEnabled,
    sideChatIndependentEnabled,
    chatArchiveEnabled,
    gitHistoryEnabled,
    taskProgressEnabled,
    quickPromptsEnabled,
    quickPromptClickMode,
    quickPromptLabelOnly,
    grokbotEnabled,
    grokbotAutoSync,
    generationMode,
    hostRestartPolicy,
    provider,
    protocol,
    model,
    baseUrl,
    apiKeyEnv,
    maxItems,
    directionSource,
    directionLibrary,
    selectedDirections,
    jev,
    quickPrompts,
    maxInputChars,
    maxOutputTokens,
    timeoutMs,
  };
}

function App() {
  const locale = useLocale();
  const { view, live, error } = useCompanion();
  const [savedMode, setSavedMode] = useState<AppearanceSettings>();
  const appearance = view?.panelPreferences;
  const advanced =
    (savedMode && savedMode.revision >= (appearance?.revision ?? 0)
      ? savedMode.settingsAdvanced
      : (view?.settingsAdvanced ?? appearance?.settingsAdvanced)) === true;
  useEffect(() => {
    if (view?.panelPreferences)
      setLocale(view.panelPreferences.language || 'zh-CN', view.systemLanguage);
  }, [view?.panelPreferences.language, view?.systemLanguage]);
  useEffect(() => {
    document.documentElement.lang = getLocale();
    document.title = locale === 'en' ? 'Palboo Settings' : tr('Palboo 设置');
  }, [locale]);
  const [notice, setNotice] = useState({ text: '', failed: false });
  const notify = (text: string, failed = false) => setNotice({ text, failed });
  const editor = useSettingsForm(live, view?.configurationRevision, editable, notify);
  const { page, dev, navigate, advancedLink } = useSettingsPage(!!editor.form);
  const pageHeading = useRef<HTMLHeadingElement>(null);
  const requestedFeature = useRef<typeof page | null>(null);
  const openFeature = (feature: typeof page) => {
    requestedFeature.current = feature;
    navigate(feature, `#settings-${feature}`);
  };
  useLayoutEffect(() => {
    if (requestedFeature.current !== page) return;
    requestedFeature.current = null;
    const heading = pageHeading.current;
    const destination = heading?.getClientRects().length
      ? heading
      : document.querySelector<HTMLButtonElement>('.settings-nav-trigger');
    destination?.focus({ preventScroll: true });
  }, [page]);
  const workspacePreview = page === 'overview';
  const layoutSettings = useFeaturePlacementSettings(live, workspacePreview);
  const features = layoutSettings.snapshot;
  const [surfaces, setSurfaces] = useState<SurfaceState | null>(null);
  const [selectedAppearance, selectAppearance] = useState<string | null>(null);
  const appearancePlacement = selectedAppearance || features?.mainPlacement || 'sidebar';
  const hasSettingsPreview =
    workspacePreview ||
    [
      'outline',
      'next',
      'prompts',
      'board',
      'model-control',
      'bots',
      'agent-delegation',
      'task-progress',
    ].includes(page);
  // Only pages that pair a linked preview with a settings form collapse on short/narrow screens;
  // preview-only pages (outline, prompt-enhancement, git-history, task-progress) stay visible.
  const previewable =
    workspacePreview ||
    ['next', 'prompts', 'board', 'model-control', 'bots', 'agent-delegation'].includes(page);
  const compactPreviewQuery = '(max-height: 700px), (max-width: 640px)';
  const [featurePreviewCollapsed, setFeaturePreviewCollapsed] = useState(() => {
    if (typeof window === 'undefined') return false;
    return window.matchMedia(compactPreviewQuery).matches;
  });
  const [workspaceExpanded, setWorkspaceExpanded] = useState(false);
  const previewCollapsed = workspacePreview ? !workspaceExpanded : featurePreviewCollapsed;
  useEffect(() => {
    const compact = window.matchMedia(compactPreviewQuery);
    if (previewable && !workspacePreview) setFeaturePreviewCollapsed(compact.matches);
    const collapsePreview = (event: MediaQueryListEvent) => {
      if (!event.matches) return;
      setFeaturePreviewCollapsed(true);
      setWorkspaceExpanded(false);
    };
    compact.addEventListener('change', collapsePreview);
    return () => compact.removeEventListener('change', collapsePreview);
  }, [previewable, page, workspacePreview]);
  useEffect(() => {
    const reveal = (event: Event) => {
      const row =
        event.target instanceof Element
          ? event.target.closest<HTMLElement>('[data-appearance-placement]')
          : null;
      if (row?.dataset.appearancePlacement) selectAppearance(row.dataset.appearancePlacement);
    };
    document.addEventListener('buddy-settings-detail-reveal', reveal);
    return () => document.removeEventListener('buddy-settings-detail-reveal', reveal);
  }, []);
  const [model, setModel] = useState<ModelState | null>(null);
  const [bots, setBots] = useState<BotCatalog | null>(null);
  const [sites, setSites] = useState<WebLibrary | null>(null);
  const [modelEnablement, setModelEnablement] = useState<HTMLDivElement | null>(null);
  const [termEnablement, setTermEnablement] = useState<HTMLDivElement | null>(null);
  const [siteEnablement, setSiteEnablement] = useState<HTMLDivElement | null>(null);
  const contentRef = useSettingsMotion(page);
  const { brandRef, blink: blinkBrandEyes } = useBrandEyeBlink();
  const common = workspacePreview;
  // Keep-alive: mount a page after first visit so drafts/scroll survive; never-visited stay out.
  const [visitedPages, setVisitedPages] = useState(() => new Set<SettingsPage>([page]));
  useEffect(() => {
    setVisitedPages((prev) => {
      if (prev.has(page)) return prev;
      const next = new Set(prev);
      next.add(page);
      return next;
    });
  }, [page]);
  const kept = (id: SettingsPage) => visitedPages.has(id);
  const [featureQuery, setFeatureQuery] = useState('');
  useEffect(() => {
    const clearFeatureFilter = (event: Event) => {
      if (event.target instanceof Element && event.target.closest('#settings-features'))
        setFeatureQuery('');
    };
    document.addEventListener('buddy-settings-detail-reveal', clearFeatureFilter);
    return () => document.removeEventListener('buddy-settings-detail-reveal', clearFeatureFilter);
  }, []);
  const query = featureQuery.trim().toLocaleLowerCase();
  const featureAliases: Partial<Record<FeaturePage, string>> = {
    'model-control': '模型快切 Deck 思考深度 思考等级 quick switch reasoning',
    'agent-delegation': 'Grok Bot',
    sites: 'Obsidian 笔记 网站 notes',
    board: '待办 提醒事项 todo reminders',
    terminology: '词库 glossary',
    prompts: '快捷指令',
  };
  const groups = settingsFeatureGroups.map((group) => {
    const matchesQuery = (...labels: string[]) =>
      [group.title, ...labels].some((label) => label.toLocaleLowerCase().includes(query));
    const switches = group.switches ?? [];
    const matches = [
      ...group.pages.filter((id) => matchesQuery(pageTitles[id], featureAliases[id] || '')),
      ...switches.filter(({ title }) => matchesQuery(title, tr('对话操作'))).map(({ id }) => id),
    ];
    return { ...group, switches, matches };
  });
  const agentSkill = useAgentSkill(live && page === 'agent-delegation');
  const progress = useProgressPreview(
    live &&
      (page === 'task-progress' ||
        (common &&
          !previewCollapsed &&
          !!features?.features.some((entry) => entry.id === 'task-progress' && entry.open))),
  );
  // Poll only on the board page; read once (and on focus) while the features overview is open.
  const tasks = useTasks(
    live && page === 'board',
    undefined,
    undefined,
    undefined,
    live && (page === 'board' || common),
  );
  useEffect(() => {
    setNotice((current) => (current.failed ? current : { text: '', failed: false }));
  }, [page]);
  const connected = live && view?.connection.status === 'connected';
  const desktopSupported = editor.saved?.popoutSupported === true;
  const placement = (id: FeatureId, disabled?: boolean) => (
    <FeaturePlacement
      id={id}
      settings={layoutSettings}
      desktopSupported={desktopSupported}
      disabled={disabled}
    />
  );
  const featureSwitches = {
    outline: (
      <div id="settings-outline-enabled">
        <FeatureSwitch
          name={pageTitles.outline}
          featurePage="outline"
          actions={placement('outline', editor.saved?.answerOutlineEnabled !== true)}
          checked={editor.form?.answerOutlineEnabled ?? false}
          disabled={!live || !editor.form}
          onChange={(v) => editor.change('answerOutlineEnabled', v)}
        />
      </div>
    ),
    terminology: <div ref={setTermEnablement} />,
    next: (
      <div>
        <FeatureSwitch
          name={pageTitles.next}
          featurePage="next"
          actions={placement('next', editor.saved?.enabled !== true)}
          checked={editor.form?.enabled ?? false}
          disabled={!live || !editor.form}
          onChange={(v) => editor.change('enabled', v)}
        />
      </div>
    ),
    prompts: (
      <div>
        <FeatureSwitch
          name={pageTitles.prompts}
          featurePage="prompts"
          actions={placement('prompts', editor.saved?.quickPromptsEnabled !== true)}
          checked={editor.form?.quickPromptsEnabled ?? false}
          disabled={!live || !editor.form}
          onChange={(v) => editor.change('quickPromptsEnabled', v)}
        />
      </div>
    ),
    'prompt-enhancement': (
      <div id="settings-prompt-enhancement-enabled">
        <FeatureSwitch
          name={pageTitles['prompt-enhancement']}
          featurePage="prompt-enhancement"
          checked={editor.form?.promptEnhancementEnabled ?? true}
          disabled={!live || !editor.form}
          onChange={(value) => editor.change('promptEnhancementEnabled', value)}
        />
      </div>
    ),
    'model-control': <div ref={setModelEnablement} />,
    board: (
      <div>
        <FeatureSwitch
          name={pageTitles.board}
          featurePage="board"
          actions={placement('board')}
          checked={tasks.state?.store.boardEnabled ?? false}
          disabled={tasks.busy || !tasks.state || !!tasks.state.error}
          onChange={(boardEnabled) => void tasks.command({ op: 'modules', boardEnabled })}
        />
      </div>
    ),
    'task-progress': (
      <div>
        <FeatureSwitch
          name={pageTitles['task-progress']}
          featurePage="task-progress"
          actions={placement('task-progress', editor.saved?.taskProgressEnabled !== true)}
          checked={editor.form?.taskProgressEnabled ?? false}
          disabled={!live || !editor.form}
          onChange={(value) => editor.change('taskProgressEnabled', value)}
        />
      </div>
    ),
    'git-history': (
      <div>
        <FeatureSwitch
          name={pageTitles['git-history']}
          featurePage="git-history"
          actions={placement('git-history', editor.saved?.gitHistoryEnabled === false)}
          checked={editor.form?.gitHistoryEnabled ?? true}
          disabled={!live || !editor.form}
          onChange={(value) => editor.change('gitHistoryEnabled', value)}
        />
      </div>
    ),
    sites: <div ref={setSiteEnablement} />,
    'agent-delegation': (
      <div className="settings-row settings-feature-config-only">
        <a
          className="settings-feature-link settings-directory-link"
          data-settings-navigation
          href="#settings-agent-delegation"
          aria-description={tr('仅配置，无总开关')}
        >
          <Icon name={overviewIcons['agent-delegation']} className="feature-glyph" />
          <span>{pageTitles['agent-delegation']}</span>
          <Icon name="chevron-right" />
        </a>
        {placement('bots')}
      </div>
    ),
    'chat-archive': (
      <div>
        <FeatureSwitch
          name={pageTitles['chat-archive']}
          featurePage="chat-archive"
          checked={editor.form?.chatArchiveEnabled ?? true}
          disabled={!live || !editor.form}
          onChange={(value) => editor.change('chatArchiveEnabled', value)}
        />
      </div>
    ),
  } satisfies Record<Exclude<FeaturePage, 'bots'>, React.ReactNode>;
  const linkedPreview = (
    <>
      {hasSettingsPreview && (
        <div
          id="settings-preview-shell"
          className="settings-preview-shell"
          aria-hidden={previewable && previewCollapsed ? true : undefined}
          inert={previewable && previewCollapsed ? true : undefined}
          data-workspace-preview={workspacePreview ? '' : undefined}
          data-settings-search-ignore
        >
          <Suspense fallback={null}>
            <SettingsPreview
              page={page}
              advanced={advanced}
              form={editor.form}
              dirty={editor.dirty}
              features={features}
              surfaces={surfaces}
              model={model}
              bots={bots}
              sites={sites}
              progress={progress}
              tasks={tasks.state}
              view={view}
              live={live}
            />
          </Suspense>
        </div>
      )}
      {previewable && (
        <div className="settings-preview-toggle-row">
          <button
            type="button"
            className="settings-preview-toggle"
            aria-expanded={!previewCollapsed}
            aria-controls="settings-preview-shell"
            onClick={() => {
              blinkBrandEyes();
              if (workspacePreview) setWorkspaceExpanded((current) => !current);
              else setFeaturePreviewCollapsed((value) => !value);
            }}
          >
            <Icon name="chevron-down" />
            {previewCollapsed
              ? workspacePreview
                ? tr('显示工作台预览')
                : tr('显示联动预览')
              : workspacePreview
                ? tr('收起工作台预览')
                : tr('收起联动预览')}
          </button>
        </div>
      )}
    </>
  );
  const content = (
    <div className="settings-app" data-settings-category={page} data-settings-advanced={advanced}>
      <header className="settings-header">
        <div className="settings-topline">
          <a
            ref={brandRef}
            href="#settings-overview"
            className="settings-brand"
            aria-label={tr('Palboo {{value1}}', {
              value1: import.meta.env.DEV ? tr('开发版') : tr('设置'),
            })}
            data-settings-navigation
          >
            <PalbooWordmark className="settings-wordmark" />
            <span className="settings-edition">
              {import.meta.env.DEV ? tr('开发版') : tr('设置')}
            </span>
          </a>
          <div className="settings-header-actions">
            <div className="settings-header-tools">
              <SettingsSearch
                advanced={advanced}
                navigate={(target, hash) => {
                  if (target === 'overview' && hash.startsWith('#settings-overview/'))
                    setFeatureQuery('');
                  navigate(target, hash);
                }}
              />
              <SettingsTheme
                advanced={advanced}
                codexTheme={view?.panelTheme}
                hostAppearance={view?.settingsAppearance}
                appearance={view?.panelPreferences}
                notify={notify}
              />
              <nav className="settings-external-links" aria-label={tr('Palboo 链接')}>
                <a
                  href="https://palboo.0xtotoro.com/"
                  target="_blank"
                  rel="noopener noreferrer"
                  title={tr('Palboo 宣传页')}
                  aria-label={tr('Palboo 宣传页')}
                >
                  <Icon name="website" />
                </a>
                <a
                  href="https://github.com/0xTotoroX/palboo"
                  target="_blank"
                  rel="noopener noreferrer"
                  title={tr('GitHub 仓库')}
                  aria-label={tr('GitHub 仓库')}
                >
                  <Icon name="github" />
                </a>
              </nav>
            </div>
            {page !== 'connection' && (
              <span
                className="settings-connection-status"
                data-connected={connected}
                role="status"
                aria-label={connected ? tr('已连接') : undefined}
              >
                {!connected &&
                  (!live
                    ? tr('未连接')
                    : view?.connection.status === 'unresponsive'
                      ? tr('页面暂未响应')
                      : tr('等待连接'))}
              </span>
            )}
          </div>
        </div>
      </header>
      <div className="settings-layout">
        <SettingsOutline page={page} dev={dev} navigate={navigate} onMenuSelect={blinkBrandEyes} />
        <main className="settings-content min-w-0" aria-label={pageTitles[page]} ref={contentRef}>
          {page === 'bots' && (
            <a
              className="settings-parent-link"
              data-settings-navigation
              href="#settings-agent-delegation"
            >
              <Icon name="chevron-right" />
              {pageTitles['agent-delegation']}
            </a>
          )}
          <h1 className="settings-page-title" ref={pageHeading} tabIndex={-1}>
            {pageTitles[page]}
          </h1>
          {common && !advanced && advancedLink && (
            <p className="settings-help">
              <a href="#settings-general/settings-advanced" data-settings-navigation>
                {tr('此选项在高级设置中')}
              </a>
            </p>
          )}
          <Feedback text={error} failed />
          {!editor.form && !error && <p role="status">{tr('正在读取设置…')}</p>}
          <Feedback
            text={notice.text === editor.saveError ? '' : notice.text}
            failed={notice.failed}
          />
          <div
            className="settings-body"
            data-preview-layout={previewable && previewCollapsed ? 'collapsed' : undefined}
          >
            {!common && linkedPreview}
            {kept('prompt-enhancement') && (
              <section
                data-settings-page="prompt-enhancement"
                hidden={page !== 'prompt-enhancement'}
                className="settings-local-preview preview-prompt"
                aria-label={pageTitles['prompt-enhancement']}
                data-settings-search-ignore
              >
                <PromptPreview active={page === 'prompt-enhancement'} />
              </section>
            )}
            {kept('git-history') && (
              <section
                className="settings-local-preview"
                data-settings-page="git-history"
                hidden={page !== 'git-history'}
                data-settings-search-ignore
              >
                <PreviewFrame title={pageTitles['git-history']}>
                  <Suspense fallback={null}>
                    <GitHistoryPreview />
                  </Suspense>
                </PreviewFrame>
                <p className="settings-help">
                  <a href="#settings-overview/placement-git-history">{tr('设置 Git 的位置')}</a>
                </p>
              </section>
            )}
            <div className="settings-form-column">
              {kept('backup') && (
                <Suspense fallback={null}>
                  <BackupSettings
                    advanced={advanced}
                    active={page === 'backup'}
                    live={live}
                    dirty={editor.dirty || editor.saving || editor.remoteChanged}
                  />
                </Suspense>
              )}

              {(kept('overview') || common) && (
                <section
                  id="settings-surfaces"
                  data-settings-page="overview"
                  hidden={!common}
                  className="settings-section settings-common-surface"
                  aria-labelledby="overview-layout-heading"
                >
                  <h2 id="overview-layout-heading">{tr('布局与位置')}</h2>
                  <FeatureSettings
                    advanced={advanced}
                    desktopSupported={desktopSupported}
                    progressEnabled={editor.saved?.taskProgressEnabled === true}
                    settings={layoutSettings}
                  />
                  {common && linkedPreview}
                </section>
              )}
              {(kept('overview') || common) && (
                <section
                  hidden={!common}
                  id="settings-features"
                  data-settings-page="overview"
                  className="settings-section settings-overview-features"
                  aria-labelledby="overview-features-heading"
                >
                  <div className="settings-section-heading settings-overview-heading">
                    <h2 id="overview-features-heading">{tr('功能与位置')}</h2>
                    <label className="feature-filter">
                      <Icon name="search" />
                      <input
                        type="search"
                        aria-label={tr('查找功能')}
                        value={featureQuery}
                        placeholder={tr('查找 {{count}} 项功能', { count: featureCount })}
                        onChange={(event) => setFeatureQuery(event.target.value)}
                        onKeyDown={(event) => {
                          if (event.key === 'Escape' && featureQuery) {
                            event.preventDefault();
                            setFeatureQuery('');
                          }
                        }}
                      />
                    </label>
                  </div>
                  <div className="settings-feature-overview" id="feature-placements">
                    {groups.map((group) => (
                      <section
                        key={group.pages[0]}
                        aria-label={group.title}
                        className="settings-feature-group"
                        hidden={!group.matches.length}
                      >
                        <h3>
                          {group.title}
                          <span className="feature-group-count">{group.matches.length}</span>
                        </h3>
                        <div className="settings-feature-list">
                          {group.pages.map((id) => (
                            <div key={id} hidden={!group.matches.includes(id)}>
                              {featureSwitches[id]}
                            </div>
                          ))}
                          {!!group.switches.length && (
                            <SettingsDisclosure
                              id="settings-side-chat-actions"
                              className="settings-disclosure settings-subsection"
                              initiallyOpen={false}
                              forceOpen={
                                query && group.switches.some(({ id }) => group.matches.includes(id))
                                  ? true
                                  : undefined
                              }
                              hidden={!group.switches.some(({ id }) => group.matches.includes(id))}
                            >
                              <summary>
                                <span>
                                  <span className="settings-disclosure-title">
                                    {tr('对话操作')}
                                  </span>
                                  <span className="settings-disclosure-summary">
                                    {tr('带回原主聊天与独立聊天')}
                                  </span>
                                </span>
                                <Icon name="chevron-right" />
                              </summary>
                              <div className="settings-disclosure-content settings-feature-list">
                                {group.switches.map(({ field, id, title }) => (
                                  <div key={id} hidden={!group.matches.includes(id)}>
                                    <FeatureSwitch
                                      controlId={id}
                                      name={title}
                                      checked={editor.form?.[field] ?? true}
                                      disabled={!live || !editor.form}
                                      onChange={(value) => editor.change(field, value)}
                                    />
                                  </div>
                                ))}
                              </div>
                            </SettingsDisclosure>
                          )}
                        </div>
                      </section>
                    ))}
                    {groups.every((group) => !group.matches.length) && (
                      <p className="feature-no-results" role="status">
                        {tr('没有匹配的功能')}
                      </p>
                    )}
                  </div>
                </section>
              )}
              {(kept('agent-delegation') || page === 'agent-delegation') && (
                <div hidden={page !== 'agent-delegation'}>
                  <Suspense fallback={null}>
                    <AgentSkillSettings
                      skill={agentSkill}
                      live={live}
                      active={page === 'agent-delegation'}
                    >
                      <FeatureSwitch
                        name="Grok Bot"
                        featurePage="bots"
                        checked={editor.form?.grokbotEnabled ?? false}
                        disabled={!live || !editor.form}
                        onChange={(value) => editor.change('grokbotEnabled', value)}
                        showDetailIcon
                      />
                    </AgentSkillSettings>
                  </Suspense>
                </div>
              )}
              {kept('chat-archive') && (
                <div data-settings-page="chat-archive" hidden={page !== 'chat-archive'}>
                  <Suspense fallback={null}>
                    <ChatArchiveSettings
                      enabled={
                        editor.saved?.chatArchiveEnabled !== false &&
                        editor.form?.chatArchiveEnabled !== false
                      }
                      disabled={!connected || !editor.saved || page !== 'chat-archive'}
                      targetId={view?.connection.targetId ?? null}
                      notify={notify}
                    />
                  </Suspense>
                </div>
              )}
              {(kept('model-control') || common) && (
                <div data-settings-page="model-control" hidden={page !== 'model-control'}>
                  <Suspense fallback={null}>
                    <ModelControlSettings
                      live={live}
                      active={common || page === 'model-control'}
                      detailed={page === 'model-control'}
                      switchOnly={
                        common &&
                        (previewCollapsed ||
                          !features?.features.some((entry) => entry.id === 'model' && entry.open))
                      }
                      enablementTarget={modelEnablement}
                      enablementActions={common ? placement('model') : undefined}
                      onSnapshot={setModel}
                    />
                  </Suspense>
                </div>
              )}
              {(kept('bots') || page === 'agent-delegation') && (
                <>
                  <div
                    id="settings-grokbot"
                    data-settings-page="bots"
                    hidden={page !== 'bots'}
                    className="settings-actions"
                  >
                    <Suspense fallback={null}>
                      <BotSetupSettings hidden={page !== 'bots'} live={live} />
                    </Suspense>
                  </div>
                  <Suspense fallback={null}>
                    <BotSettings
                      active={page === 'bots'}
                      previewActive={page === 'agent-delegation'}
                      onSnapshot={setBots}
                      live={live}
                      editor={editor}
                    />
                  </Suspense>
                </>
              )}
              {(kept('sites') || !!siteEnablement) && (
                <Suspense fallback={null}>
                  <WebLibrarySettings
                    live={live}
                    active={page === 'sites'}
                    previewActive={false}
                    overviewActive={common}
                    onSnapshot={setSites}
                    enablementTarget={siteEnablement}
                    enablementActions={common ? placement('sites') : undefined}
                  />
                </Suspense>
              )}
              {(kept('overview') || common) && (
                <section data-settings-page="overview" hidden={!common}>
                  <Suspense fallback={null}>
                    <SurfaceSettings
                      advanced={advanced}
                      live={live}
                      active={common}
                      desktopSupported={desktopSupported}
                      primary={layoutSettings.primary}
                      featureState={features}
                      appearance={view?.panelPreferences}
                      appearancePlacement={appearancePlacement}
                      onAppearancePlacement={selectAppearance}
                      onSnapshot={setSurfaces}
                    />
                  </Suspense>
                </section>
              )}
              {(kept('terminology') || common) && (
                <div data-settings-page="terminology" hidden={page !== 'terminology'}>
                  <Suspense fallback={null}>
                    <TerminologySettings
                      live={live}
                      active={page === 'terminology'}
                      detailsVisible={page === 'terminology'}
                      overviewActive={common}
                      enablementTarget={termEnablement}
                      enablementActions={common ? placement('terms') : undefined}
                    />
                  </Suspense>
                </div>
              )}
              <SettingsForm
                editor={editor}
                notify={notify}
                active={['model', 'next', 'prompts', 'overview', 'connection'].includes(page)}
              >
                {kept('next') && (
                  <div hidden={page !== 'next'}>
                    <NextSettings editor={editor} appearance={view?.panelPreferences} />
                  </div>
                )}
                {kept('prompts') && (
                  <div hidden={page !== 'prompts'}>
                    <QuickPromptSettings editor={editor} appearance={view?.panelPreferences} />
                  </div>
                )}
                {kept('model') && (
                  <div data-settings-page="model" hidden={page !== 'model'}>
                    <ModelSettings editor={editor} advanced={advanced} />
                  </div>
                )}
                {kept('connection') && (
                  <div data-settings-page="connection" hidden={page !== 'connection'}>
                    <ConnectionSettings
                      advanced={advanced}
                      editor={editor}
                      view={view}
                      live={live}
                      active={page === 'connection'}
                      notify={notify}
                    />
                  </div>
                )}
              </SettingsForm>
              {kept('board') && (
                <div data-settings-page="board" hidden={page !== 'board'}>
                  <Suspense fallback={null}>
                    <TaskSettings tasks={tasks} />
                  </Suspense>
                </div>
              )}
              {kept('general') && (
                <div data-settings-page="general" hidden={page !== 'general'}>
                  <GeneralSettings
                    live={live}
                    view={view}
                    editor={editor}
                    advanced={advanced}
                    onMode={setSavedMode}
                  />
                </div>
              )}
              {/* Slot stays mounted so an injected Dev widget can enable the nav entry. */}
              <section
                data-settings-page="dev"
                hidden={page !== 'dev' || !dev}
                className="settings-section"
              >
                <div id="settings-dev-content" data-settings-advanced={advanced} />
              </section>
            </div>
          </div>
        </main>
      </div>
      {page !== 'general' && (
        <footer className="settings-footer">
          <span>{live && view?.version ? `v${view.version}` : '—'}</span>
        </footer>
      )}
    </div>
  );
  return (
    <FeatureDetailsContext.Provider value={openFeature}>{content}</FeatureDetailsContext.Provider>
  );
}
// A Vite dependency update can re-evaluate this entry without replacing its container.
const root: ReturnType<typeof createRoot> =
  import.meta.hot?.data.root || createRoot(document.getElementById('root')!);
if (import.meta.hot) import.meta.hot.data.root = root;
root.render(
  <StrictMode>
    <App />
  </StrictMode>,
);
