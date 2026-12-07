import { ArchiveExample } from './archive-example';
import { activeProgressRun } from '../features/task-progress/state';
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
};

type Scene = 'outline' | 'next' | 'prompts' | 'board' | 'model' | 'bots';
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
  const activeScene = pageScene[page] ?? 'next';
  const examples: Partial<Record<Scene, boolean>> = {
    model: !model?.snapshot?.models.length,
    board: !!tasks && !tasks.store.tasks.length,
    prompts: !form?.quickPrompts.length,
    bots:
      !bots?.bots.some((bot) => !bot.hidden && bot.available !== false) &&
      !(
        page !== 'bots' &&
        bots?.localEnabled &&
        bots.localAgents?.some((agent) => agent.available)
      ),
  };
  // Keep only the current scene plus the previous one so returns keep a draft
  // without mounting the whole overview catalog at once. Update during render so
  // the incoming scene exists before usePreviewTransition measures it.
  const [mountedScenes, setMountedScenes] = useState<Scene[]>([activeScene]);
  if (!mountedScenes.includes(activeScene)) {
    const last = mountedScenes[mountedScenes.length - 1];
    setMountedScenes(last && last !== activeScene ? [last, activeScene] : [activeScene]);
  } else if (mountedScenes.length > 1 && mountedScenes[mountedScenes.length - 1] !== activeScene) {
    const last = mountedScenes[mountedScenes.length - 1];
    setMountedScenes([last, activeScene]);
  }
  const transition = usePreviewTransition(activeScene);
  return (
    <Frame
      title={tr('功能如何呈现')}
      className="preview-chat-frame"
      status={examples[activeScene] ? tr('示例内容') : dirty ? tr('包含未保存的编辑') : undefined}
    >
      <div className="preview-scenes" data-single-scene={mountedScenes.length < 2} ref={transition}>
        {mountedScenes.map((scene) => {
          const mode = examples[scene] ? 'example' : 'current';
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
                  <ModelPreview model={model} mode={mode} active={activeScene === scene} />
                ) : (
                  <FeatureChatPreview
                    id={scene}
                    form={form}
                    view={view}
                    tasks={tasks}
                    bots={bots}
                    delegation={page !== 'bots'}
                    mode={mode}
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
      'git-history',
      'backup',
      'model',
      'prompt-enhancement',
      'sites',
    ].includes(props.page)
  )
    return null;
  if (props.page === 'chat-archive')
    return (
      <div>
        <Frame title={tr('预览归档')} status={tr('示例内容')}>
          <ArchiveExample />
        </Frame>
      </div>
    );
  if (props.page === 'task-progress') {
    const example = !!progress?.state && !progress.state.runs.some(activeProgressRun);
    return (
      <section className="settings-local-preview" data-settings-page="task-progress">
        {progress?.error && <p role="alert">{progress.error}</p>}
        {(!progress?.error || progress.state) && (
          <Frame title={titles['task-progress']} status={example ? tr('示例内容') : undefined}>
            <FeaturePreviewContent
              id="task-progress"
              mode={example ? 'example' : 'current'}
              form={form}
              view={view}
              tasks={null}
              progress={progress?.state}
            />
          </Frame>
        )}
        <p className="settings-preview-location">
          <a href="#settings-overview/placement-task-progress">{tr('各功能位置')}</a>
        </p>
      </section>
    );
  }
  const workspace = props.page === 'overview';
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
          advanced={props.advanced}
          typography={props.view?.panelTypography}
          typographyPreferences={props.view?.panelPreferences.typography}
          surfaceTypography={props.view?.panelPreferences.surfaceTypography}
          renderFeature={renderFeature}
        />
      ) : pageScene[props.page] ? (
        <FeaturePreview {...props} />
      ) : null}
    </aside>
  );
}
