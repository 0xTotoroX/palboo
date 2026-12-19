import type { FeaturePage } from '../shared/feature-order';
import { settingsFeatureGroups } from './feature-groups';
import { Icon } from '../shared/icons/react';
import { tr } from '../shared/i18n.js';
/* [INPUT]: 现有设置表单、认证 API、共用设置控件及 PALBOO 矢量字标。
 * [OUTPUT]: 普通模式通用页与高级系统分页面共用语言偏好和表单，窄屏标题即目录入口；分组表单保留草稿、保存与错误反馈，清单开关可重新读取。
 * [POS]: 设置展示层，不执行后台业务或读取聊天正文。
 * [PROTOCOL]: 变更时同步 settings/AGENTS.md。 */
import { setLocale, getLocale } from '../shared/i18n.js';
import { useLocale } from '../shared/use-locale';
import { StrictMode, Suspense, lazy, useEffect, useLayoutEffect, useRef, useState } from 'react';
import type { BotCatalog } from './bot-settings';
import type { ArchiveSource } from './chat-archive-sessions';
import type { TermData } from '../features/terminology';
import { createRoot } from 'react-dom/client';
import { installSettingsScale } from './settings-scale';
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
import { Card } from './components/ui/card';
import { useSettingsForm } from './use-settings-form';
import {
  SettingsOutline,
  useSettingsPage,
  pageTitles,
  type SettingsPage,
} from './settings-outline';
import {
  SettingsForm,
  PreviewSection,
  PreviewPreferencesContext,
  usePreviewExpansion,
  FeatureSwitch,
  FeatureDetailsContext,
  Feedback,
  Notice,
} from './settings-controls';
import { NextSettings } from './next-settings';
import { QuickPromptSettings } from './quick-prompt-settings';
import { ModelSettings } from './model-settings';
import { useTasks } from '../features/board/api';
import { TaskReadFeedback, TaskSettingsFeedback } from './task-settings-feedback';
import { ConnectionSettings } from './connection-settings';
import { useAgentDelegationMaster, useAgentSkill } from './agent-skill-settings';
import { LifecyclePreviewSettings } from './lifecycle-preview';
import { GeneralSettings } from './general-settings';
import { SettingsSearch } from './settings-search';
import { FeaturePlacement, FeatureSettings, useFeaturePlacementSettings } from './feature-settings';
import type { FeatureId } from '../shared/features';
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
  const [savedSystemPreferences, setSavedSystemPreferences] = useState<AppearanceSettings>();
  const appearance = view?.panelPreferences;
  const localPreferences =
    savedSystemPreferences && savedSystemPreferences.revision >= (appearance?.revision ?? 0)
      ? savedSystemPreferences
      : undefined;
  const advanced =
    (localPreferences?.settingsAdvanced ??
      view?.settingsAdvanced ??
      appearance?.settingsAdvanced) === true;
  const systemPreferences = localPreferences ?? appearance;
  const language =
    systemPreferences &&
    (systemPreferences.language || view?.settingsAppearance?.language || 'zh-CN');
  useEffect(() => {
    if (language) setLocale(language, view?.systemLanguage);
  }, [language, view?.systemLanguage]);
  useEffect(() => {
    document.documentElement.lang = getLocale();
    document.title = locale === 'en' ? 'Palboo Settings' : tr('Palboo 设置');
  }, [locale]);
  const [notice, setNotice] = useState({ text: '', failed: false });
  const notify = (text: string, failed = false) => setNotice({ text, failed });
  const editor = useSettingsForm(live, view?.configurationRevision, editable, notify);
  const { page, dev, navigate, advancedLink } = useSettingsPage(!!editor.form, advanced);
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
  const [surfaces, setSurfaces] = useState<SurfaceState | null>(null);
  const [selectedAppearance, selectAppearance] = useState<string | null>(null);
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
      'chat-archive',
    ].includes(page);
  const previewPreferences = { hidden: appearance?.hiddenSettingsPreviews, notify };
  const preview = usePreviewExpansion(page, previewPreferences);
  const previewCollapsed = !preview.expanded;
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
  const [modelEnabled, setModelEnabled] = useState<boolean>();
  const [termPreferences, setTermPreferences] = useState<TermData['preferences']>();
  const [archiveSource, setArchiveSource] = useState<ArchiveSource>('local');
  const [bots, setBots] = useState<BotCatalog | null>(null);
  const [sites, setSites] = useState<WebLibrary | null>(null);
  const [modelEnablement, setModelEnablement] = useState<HTMLDivElement | null>(null);
  const [termEnablement, setTermEnablement] = useState<HTMLDivElement | null>(null);
  const [siteEnablement, setSiteEnablement] = useState<HTMLDivElement | null>(null);
  const contentRef = useSettingsMotion(page);
  const { brandRef, blink: blinkBrandEyes } = useBrandEyeBlink();
  function togglePreview() {
    blinkBrandEyes();
    preview.toggle();
  }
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
  const modelPage = advanced ? 'model' : 'general';
  const backupPage = advanced ? 'backup' : 'general';
  const agentMaster = useAgentDelegationMaster(live && common);
  const agentSkill = useAgentSkill(live && page === 'agent-delegation');
  // Poll only on the board page; read once (and on focus) while the features overview is open.
  const tasks = useTasks(
    live && page === 'board',
    undefined,
    undefined,
    undefined,
    live && (page === 'board' || common),
  );
  // Switches save through separate services. Re-read actual ownership after a change.
  const layoutSettings = useFeaturePlacementSettings(live, workspacePreview, [
    editor.saved?.quickPromptsEnabled,
    editor.saved?.enabled,
    editor.saved?.answerOutlineEnabled,
    editor.saved?.taskProgressEnabled,
    editor.saved?.gitHistoryEnabled,
    editor.saved?.grokbotEnabled,
    agentMaster.enabled,
    tasks.state?.store.boardEnabled,
    sites?.enabled,
    termPreferences?.enabled,
    modelEnabled,
  ]);
  const features = layoutSettings.snapshot;
  const appearancePlacement = selectedAppearance || features?.mainPlacement || 'sidebar';
  const inWorkspace = (id: FeatureId) =>
    common && !!features?.features.some((entry) => entry.id === id && entry.open && !entry.closing);
  const previewBots = !previewCollapsed && (page === 'agent-delegation' || inWorkspace('bots'));
  const progress = useProgressPreview(
    live && !previewCollapsed && (page === 'task-progress' || inWorkspace('task-progress')),
  );
  useEffect(() => {
    setNotice((current) => (current.failed ? current : { text: '', failed: false }));
  }, [page]);
  const connected = live && view?.connection.status === 'connected';
  const connectionIssue =
    live && !error && view && !connected && view.connection.status !== 'connecting';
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
          disabled={tasks.busy || !tasks.state || !!tasks.readError || !!tasks.notice?.review}
          onChange={(boardEnabled) =>
            void tasks.command({ op: 'modules', boardEnabled }, { at: 'switch' })
          }
        />
        {tasks.notice?.review || (tasks.notice?.at === 'switch' && !tasks.readError) ? (
          <TaskSettingsFeedback notice={tasks.notice} busy={tasks.busy} review={tasks.review} />
        ) : (
          <TaskReadFeedback tasks={tasks} />
        )}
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
      <div ref={agentMaster.anchor}>
        <FeatureSwitch
          controlId="settings-agent-delegation-enabled"
          name={pageTitles['agent-delegation']}
          featurePage="agent-delegation"
          actions={placement('bots', agentMaster.busy)}
          checked={agentMaster.enabled ?? true}
          disabled={!live || agentMaster.enabled === null || agentMaster.busy}
          onChange={agentMaster.change}
        />
        <Feedback text={agentMaster.error} failed target={agentMaster.anchor.current} />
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
  const renderLayout = (edgeRow?: React.ReactNode) => (
    <FeatureSettings
      advanced={advanced}
      desktopSupported={desktopSupported}
      progressEnabled={editor.saved?.taskProgressEnabled === true}
      settings={layoutSettings}
      edgeRow={edgeRow}
    />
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
              <SettingsSearch advanced={advanced} navigate={navigate} />
              <SettingsTheme
                advanced={advanced}
                codexTheme={view?.panelTheme}
                hostAppearance={view?.settingsAppearance}
                appearance={view?.panelPreferences}
                notify={notify}
              />
              <a
                className="settings-header-link"
                href="https://palboo.0xtotoro.com/"
                target="_blank"
                rel="noopener noreferrer"
                title={tr('Palboo 宣传页')}
                aria-label={tr('Palboo 宣传页')}
                data-settings-navigation
              >
                <Icon name="website" />
              </a>
              <a
                className="settings-header-link"
                href="https://github.com/0xTotoroX/palboo"
                target="_blank"
                rel="noopener noreferrer"
                title={tr('GitHub 仓库')}
                aria-label={tr('GitHub 仓库')}
                data-settings-navigation
              >
                <Icon name="github" />
              </a>
            </div>
          </div>
        </div>
      </header>
      <div className="settings-layout">
        <SettingsOutline
          page={page}
          advanced={advanced}
          dev={dev}
          navigate={navigate}
          onMenuSelect={blinkBrandEyes}
        />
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
          <div className="settings-page-heading">
            <h1 className="settings-page-title" ref={pageHeading} tabIndex={-1}>
              {pageTitles[page]}
            </h1>
            <span className="settings-preview-slot" />
          </div>
          {!advanced && advancedLink && (
            <p className="settings-help">
              <a href="#settings-general/settings-advanced" data-settings-navigation>
                {tr('此选项在高级设置中')}
              </a>
            </p>
          )}
          <Feedback text={error} failed />
          {connectionIssue && (
            <Notice failed>
              <a href="#settings-general/settings-connection" data-settings-navigation>
                {tr('Codex 连接')}
              </a>{' '}
              {tr(view.connection.status === 'unresponsive' ? '页面暂未响应' : '未连接')}
            </Notice>
          )}
          {!editor.form && !error && <p role="status">{tr('正在读取设置…')}</p>}
          <Feedback
            text={notice.text === editor.saveError ? '' : notice.text}
            failed={notice.failed}
          />
          <div className="settings-body">
            {hasSettingsPreview && (
              <PreviewSection
                id="settings-preview-shell"
                demo={page}
                workspace={workspacePreview}
                expanded={!previewCollapsed}
                onToggle={togglePreview}
              >
                <Suspense fallback={null}>
                  <SettingsPreview
                    page={page}
                    form={editor.form}
                    dirty={editor.dirty}
                    features={features}
                    surfaces={surfaces}
                    model={model}
                    bots={bots}
                    termPreferences={termPreferences}
                    archiveSource={archiveSource}
                    sites={sites}
                    progress={progress}
                    tasks={tasks.state}
                    view={view}
                    live={live}
                  />
                </Suspense>
              </PreviewSection>
            )}
            {(['prompt-enhancement', 'git-history'] as const).map((feature) => {
              if (!kept(feature)) return null;
              const active = page === feature;
              const visible = active && preview.expanded;
              return (
                <section
                  key={feature}
                  data-settings-page={feature}
                  hidden={!active}
                  data-settings-search-ignore
                >
                  <PreviewSection
                    id={feature + '-preview'}
                    expanded={visible}
                    onToggle={active ? togglePreview : undefined}
                  >
                    {feature === 'prompt-enhancement' ? (
                      <div
                        className="settings-local-preview preview-prompt"
                        aria-label={pageTitles[feature]}
                      >
                        <PromptPreview demo active={visible} />
                      </div>
                    ) : (
                      <div className="settings-local-preview">
                        <PreviewFrame title={pageTitles[feature]}>
                          <Suspense fallback={null}>
                            <GitHistoryPreview demo={visible} />
                          </Suspense>
                        </PreviewFrame>
                      </div>
                    )}
                  </PreviewSection>
                </section>
              );
            })}
            <div className="settings-form-column">
              {(kept('overview') || common) && (
                <section
                  id="settings-surfaces"
                  data-settings-page="overview"
                  hidden={!common}
                  className="settings-section"
                  aria-label={tr('布局与位置')}
                >
                  <Suspense fallback={renderLayout()}>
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
                      renderLayout={renderLayout}
                    />
                  </Suspense>
                </section>
              )}
              {(kept('overview') || common) && (
                <section
                  hidden={!common}
                  id="settings-features"
                  data-settings-page="overview"
                  className="settings-section settings-overview-features"
                  aria-label={tr('功能与位置')}
                >
                  <div className="settings-feature-overview" id="feature-placements">
                    {settingsFeatureGroups.map((group) => (
                      <section
                        key={group.pages[0]}
                        aria-label={group.title}
                        className="settings-feature-group"
                      >
                        <h2>{group.title}</h2>
                        <div className="settings-feature-list">
                          {group.pages.map((id) => (
                            <div key={id}>{featureSwitches[id]}</div>
                          ))}
                          {group.switches && (
                            <div id="settings-side-chat-actions">
                              {group.switches.map(({ field, id, title, icon }) => (
                                <FeatureSwitch
                                  key={id}
                                  controlId={id}
                                  name={title}
                                  icon={icon}
                                  checked={editor.form?.[field] ?? true}
                                  disabled={!live || !editor.form}
                                  onChange={(value) => editor.change(field, value)}
                                />
                              ))}
                            </div>
                          )}
                        </div>
                      </section>
                    ))}
                  </div>
                </section>
              )}
              {(kept('agent-delegation') || page === 'agent-delegation') && (
                <div hidden={page !== 'agent-delegation'}>
                  <Suspense fallback={null}>
                    <AgentSkillSettings skill={agentSkill} live={live}>
                      <FeatureSwitch
                        name="Grok Bot"
                        featurePage="bots"
                        checked={editor.form?.grokbotEnabled ?? false}
                        disabled={!live || !editor.form}
                        onChange={(value) => editor.change('grokbotEnabled', value)}
                      />
                    </AgentSkillSettings>
                  </Suspense>
                </div>
              )}
              {kept('chat-archive') && (
                <div data-settings-page="chat-archive" hidden={page !== 'chat-archive'}>
                  <Suspense fallback={null}>
                    <ChatArchiveSettings
                      onSourceChange={setArchiveSource}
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
                      switchOnly={common && (previewCollapsed || !inWorkspace('model'))}
                      onEnabledChange={setModelEnabled}
                      enablementTarget={modelEnablement}
                      enablementActions={common ? placement('model') : undefined}
                      onSnapshot={setModel}
                    />
                  </Suspense>
                </div>
              )}
              {(kept('bots') || previewBots) && (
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
                      previewActive={previewBots}
                      accessRevision={
                        page === 'agent-delegation' ? agentSkill.status?.revision : undefined
                      }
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
              {(kept('terminology') || common) && (
                <div data-settings-page="terminology" hidden={page !== 'terminology'}>
                  <Suspense fallback={null}>
                    <TerminologySettings
                      onPreferences={setTermPreferences}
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
              {advanced && kept('lifecycle') && (
                <div
                  id="settings-lifecycle-more"
                  data-settings-page="lifecycle"
                  hidden={page !== 'lifecycle'}
                  tabIndex={-1}
                >
                  <LifecyclePreviewSettings
                    value={systemPreferences}
                    live={live}
                    active={page === 'lifecycle'}
                  />
                </div>
              )}
              {kept('general') && (
                <div
                  className="settings-system-group"
                  data-settings-page="general"
                  hidden={page !== 'general'}
                >
                  <GeneralSettings
                    live={live}
                    view={view}
                    appearance={systemPreferences}
                    editor={editor}
                    advanced={advanced}
                    onAppearanceSaved={setSavedSystemPreferences}
                  />
                </div>
              )}
              <SettingsForm
                editor={editor}
                notify={notify}
                active={['general', 'model', 'connection', 'next', 'prompts', 'overview'].includes(
                  page,
                )}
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
                {(kept('connection') || kept('general')) && (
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
                {(kept('model') || kept('general')) && (
                  <Card
                    id="settings-model"
                    data-settings-page={modelPage}
                    hidden={page !== modelPage}
                    aria-label={pageTitles.model}
                    tabIndex={-1}
                  >
                    {!advanced && <h2 id="settings-model-title">{pageTitles.model}</h2>}
                    <ModelSettings editor={editor} advanced={advanced} />
                  </Card>
                )}
              </SettingsForm>
              {kept('board') && (
                <div data-settings-page="board" hidden={page !== 'board'}>
                  <Suspense fallback={null}>
                    <TaskSettings tasks={tasks} active={live && page === 'board'} />
                  </Suspense>
                </div>
              )}
              {(kept('general') || kept('backup')) && (
                <Suspense fallback={null}>
                  <BackupSettings
                    advanced={advanced}
                    active={page === backupPage}
                    live={live}
                    dirty={editor.dirty || editor.saving || editor.remoteChanged}
                  />
                </Suspense>
              )}
              {/* Keep the injected widget in the same slot through navigation and mode changes. */}
              <section
                id="settings-dev"
                data-settings-page="dev"
                aria-label={pageTitles.dev}
                tabIndex={-1}
                data-settings-advanced-only
                hidden={page !== 'dev'}
              >
                <div id="settings-dev-content" data-settings-advanced={advanced} />
              </section>
            </div>
          </div>
        </main>
      </div>
    </div>
  );
  return (
    <PreviewPreferencesContext.Provider value={previewPreferences}>
      <FeatureDetailsContext.Provider value={openFeature}>{content}</FeatureDetailsContext.Provider>
    </PreviewPreferencesContext.Provider>
  );
}
// A Vite dependency update can re-evaluate this entry without replacing its container.
const releaseScale = installSettingsScale();
import.meta.hot?.dispose(releaseScale);
const root: ReturnType<typeof createRoot> =
  import.meta.hot?.data.root || createRoot(document.getElementById('root')!);
if (import.meta.hot) import.meta.hot.data.root = root;
root.render(
  <StrictMode>
    <App />
  </StrictMode>,
);
