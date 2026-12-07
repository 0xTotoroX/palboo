import { SegmentedGroup } from './components/ui/segmented-group';
import { GitHistoryPreview } from './git-history-preview';
import { useLocale } from '../shared/use-locale';
import { tr } from '../shared/i18n.js';
/* [INPUT]: Shared preview frame, existing form/website snapshots, saved surfaces and feature layout.
 * [OUTPUT]: Linked diagrams and actual interactive feature components; connection/sites settings own their inline state and preview without a duplicate overview.
 * [POS]: Settings presentation only; receives current local snapshots, never requests credentials or sends host commands.
 * [PROTOCOL]: Keep settings/AGENTS.md in sync. */
import { LayoutPreview } from './layout-preview';
import { ModelPreview } from './model-preview';
import { FeaturePreviewContent } from './feature-preview';
import { FeatureChatPreview } from './feature-chat-preview';
import { useCallback, useState } from 'react';
import type { BotCatalog } from './bot-settings';
import type { SettingsPage } from './settings-outline';
import type { EditableSettings, View } from './api';
import type { SurfaceState } from './surface-settings';
import { titles, type FeatureState } from '../shared/features';
import type { ModelState } from '../features/model/catalog';
import type { TaskState } from '../features/board/api';
import type { WebLibrary } from '../shared/web-library';
import { PreviewFrame as Frame } from './preview-frame';
import { usePreviewTransition } from './settings-motion';

type PreviewProps = {
  page: SettingsPage;
  advanced: boolean;
  form: EditableSettings | null;
  dirty: boolean;
  features: FeatureState | null;
  surfaces: SurfaceState | null;
  model: ModelState | null;
  tasks: TaskState | null;
  progress?: {
    state: import('../features/task-progress/state').ProgressState | null;
    error: string;
  };
  bots: BotCatalog | null;
  sites?: WebLibrary | null;
  view: View | null;
  live: boolean;
  appearancePlacement?: string;
  onAppearancePlacement?: (placement: string) => void;
};

const scenes = ['outline', 'next', 'prompts', 'board', 'model', 'bots'] as const;
type Scene = (typeof scenes)[number];
const pageScene: Partial<Record<SettingsPage, Scene>> = {
  outline: 'outline',
  next: 'next',
  prompts: 'prompts',
  board: 'board',
  'model-control': 'model',
  bots: 'bots',
  'agent-delegation': 'bots',
};

function FeaturePreview({ form, tasks, model, bots, view, dirty, page }: PreviewProps) {
  useLocale();
  const [tab, setTab] = useState<Scene>('next');
  const activeScene = pageScene[page] ?? tab;
  // Keep only the current scene plus the previous one so returns keep a draft
  // without mounting the whole overview catalog at once. Update during render so
  // the incoming scene exists before usePreviewTransition measures it.
  const [mountedScenes, setMountedScenes] = useState<Scene[]>([activeScene]);
  if (!mountedScenes.includes(activeScene)) {
    const last = mountedScenes[mountedScenes.length - 1];
    setMountedScenes(last && last !== activeScene ? [last, activeScene] : [activeScene]);
  } else if (
    mountedScenes.length > 1 &&
    mountedScenes[mountedScenes.length - 1] !== activeScene
  ) {
    const last = mountedScenes[mountedScenes.length - 1];
    setMountedScenes([last, activeScene]);
  }
  const transition = usePreviewTransition(activeScene);
  return (
    <Frame
      title={tr('功能如何呈现')}
      className="preview-chat-frame"
      status={dirty ? tr('包含未保存的编辑') : undefined}
    >
      <SegmentedGroup
        value={activeScene}
        className="preview-selector"
        role="group"
        aria-label={tr('功能预览')}
        hidden={page !== 'features'}
        data-settings-navigation
      >
        {scenes.map((id) => (
          <button
            key={id}
            type="button"
            aria-pressed={activeScene === id}
            onClick={() => setTab(id)}
          >
            {titles[id]}
          </button>
        ))}
      </SegmentedGroup>
      <div className="preview-scenes" data-single-scene={mountedScenes.length < 2} ref={transition}>
        {mountedScenes.map((scene) => {
          return (
            <div
              key={scene}
              className="preview-scene"
              data-preview-scene={scene}
              data-active={activeScene === scene}
              aria-hidden={activeScene !== scene}
              inert={activeScene !== scene}
            >
              <div className="preview-demo preview-product">
                {scene === 'model' ? (
                  <ModelPreview model={model} mode="current" active={activeScene === scene} />
                ) : (
                  <FeatureChatPreview
                    id={scene}
                    form={form}
                    view={view}
                    tasks={tasks}
                    bots={bots}
                    delegation={page !== 'bots'}
                    mode="current"
                    active={activeScene === scene}
                  />
                )}
              </div>
            </div>
          );
        })}
      </div>
    </Frame>
  );
}

export function SettingsPreview(props: PreviewProps) {
  useLocale();
  const { form, view, tasks, bots, model, sites, progress } = props;
  const renderFeature = useCallback(
    (id: string, headerActions: HTMLElement) =>
      id === 'model' ? (
        <ModelPreview model={model} mode="current" headerActions={headerActions} />
      ) : id === 'git-history' ? (
        <GitHistoryPreview />
      ) : [
          'outline',
          'next',
          'prompts',
          'board',
          'task-progress',
          'bots',
          'terms',
          'sites',
        ].includes(id) ? (
        <FeaturePreviewContent
          id={
            id as
              | 'outline'
              | 'next'
              | 'prompts'
              | 'board'
              | 'task-progress'
              | 'bots'
              | 'terms'
              | 'sites'
          }
          form={form}
          view={view}
          tasks={tasks}
          bots={bots}
          progress={progress?.state}
          sites={sites}
          mode="current"
          headerActions={headerActions}
        />
      ) : null,
    [form, view, tasks, bots, model, sites, progress?.state],
  );
  if (
    [
      'general',
      'connection',
      'chat-archive',
      'git-history',
      'backup',
      'model',
      'prompt-enhancement',
      'sites',
    ].includes(props.page)
  )
    return null;
  if (props.page === 'task-progress')
    return (
      <section className="settings-local-preview" data-settings-page="task-progress">
        {progress?.error && <p role="alert">{progress.error}</p>}
        {(!progress?.error || progress.state) && (
          <Frame title={titles['task-progress']}>
            <FeaturePreviewContent
              id="task-progress"
              mode="current"
              form={form}
              view={view}
              tasks={null}
              progress={progress?.state}
            />
          </Frame>
        )}
        <a href="#settings-surfaces/placement-task-progress">{tr('各功能位置')}</a>
      </section>
    );
  const workspace = props.page === 'surfaces' || props.page === 'appearance';
  return (
    <aside
      className="settings-preview"
      aria-label={tr('工作台预览')}
      hidden={['terminology', 'dev'].includes(props.page)}
      data-preview-kind={workspace ? 'workspace' : props.page}
    >
      {workspace ? (
        <LayoutPreview
          features={props.features}
          surfaces={props.surfaces}
          live={props.live}
          sceneZoom={1}
          appearance={props.page === 'appearance'}
          previewMaterials={!props.advanced && props.page === 'surfaces'}
          appearancePlacement={props.appearancePlacement}
          onAppearancePlacement={props.onAppearancePlacement}
          typography={props.view?.panelTypography}
          typographyPreferences={props.view?.panelPreferences.typography}
          surfaceTypography={props.view?.panelPreferences.surfaceTypography}
          renderFeature={renderFeature}
        />
      ) : props.page === 'features' || pageScene[props.page] ? (
        <FeaturePreview {...props} />
      ) : null}
    </aside>
  );
}
