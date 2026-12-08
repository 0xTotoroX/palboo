import { SegmentedGroup } from './components/ui/segmented-group';
import { useLocale } from '../shared/use-locale';
import { tr } from '../shared/i18n.js';
/* [INPUT]: 功能归属、版本化布局、命名预设与旧布局兼容读取。
 * [OUTPUT]: 主界面位置/布局/预设的对齐行、标题右侧的预设管理，以及功能放置与只读预览快照。
 * [POS]: 设置页编排；写入 features，不再写旧两功能 dockLayout/popoutLayout。
 * [PROTOCOL]: 变更时同步 settings/AGENTS.md。 */
import { useEffect, useRef, useState, type ReactNode } from 'react';
import { request } from './api';
import { Field, Feedback } from './settings-controls';
import { useFeedbackTarget } from './settings-feedback';
import { NativeSelect } from './components/ui/native-select';
import { titles, type FeatureId, type FeatureState } from '../shared/features';
import { resolveFeatureLayout } from '../surfaces/workspace/layout';
import { layoutGroups } from '../surfaces/workspace/layout-tree';
import { LayoutPresetSettings } from './layout-preset-settings';
const emptyState: FeatureState = { features: [] };

export function useFeaturePlacementSettings(
  live: boolean,
  active: boolean,
  switches: (boolean | undefined | null)[] = [],
) {
  const [snapshot, setState] = useState<FeatureState | null>(null);
  const state = snapshot || emptyState;
  const [ready, setReady] = useState(false),
    [busy, setBusy] = useState(false),
    [error, setError] = useState(''),
    [readError, setReadError] = useState('');
  const feedback = useFeedbackTarget();
  const writing = useRef(false),
    generation = useRef(0);
  const placementPending =
    !!state.pendingPlacement || state.features.some((entry) => !!entry.pending);
  const previous = useRef(switches);
  const [switchRevision, setSwitchRevision] = useState(0);
  useEffect(() => {
    if (busy) return;
    // Initial reads arrive independently. Only a confirmed toggle needs another snapshot.
    const changed = switches.some(
      (value, index) =>
        value != null && previous.current[index] != null && value !== previous.current[index],
    );
    previous.current = switches;
    if (active && changed) setSwitchRevision((revision) => revision + 1);
  }, [switches, active, busy]);
  useEffect(() => {
    if (!live || !active) {
      setReady(false);
      return;
    }
    let reading = false;
    const controller = new AbortController();
    const read = async () => {
      if (controller.signal.aborted || reading || writing.current || document.hidden) return;
      reading = true;
      const version = ++generation.current;
      try {
        const next = await request<FeatureState>('features', { op: 'state' }, controller.signal);
        if (!controller.signal.aborted && version === generation.current) {
          setState(next);
          setReady(true);
          setReadError('');
        }
      } catch (e) {
        if (!controller.signal.aborted && version === generation.current)
          setReadError((e as Error).message);
      } finally {
        reading = false;
      }
    };
    void read();
    // The host acknowledges placement after the save response, often without a focus change.
    const timer = placementPending ? window.setInterval(read, 1000) : undefined;
    window.addEventListener('focus', read);
    document.addEventListener('visibilitychange', read);
    return () => {
      window.clearInterval(timer);
      controller.abort();
      window.removeEventListener('focus', read);
      document.removeEventListener('visibilitychange', read);
    };
  }, [live, active, placementPending, switchRevision]);
  const primary = state.mainPlacement || 'sidebar';
  async function change(input: object) {
    if (writing.current) return false;
    feedback.capture();
    writing.current = true;
    generation.current++;
    setBusy(true);
    setError('');
    try {
      const next = await request<FeatureState>('features', input);
      setState((previous) => ({
        ...next,
        legacyLayouts: next.legacyLayouts ?? previous?.legacyLayouts,
      }));
      return true;
    } catch (e) {
      setError((e as Error).message);
      try {
        setState(await request<FeatureState>('features', { op: 'state' }));
      } catch {}
      return false;
    } finally {
      writing.current = false;
      setBusy(false);
    }
  }
  const moving = !live || !ready || busy || placementPending;
  function placementFor(id: string) {
    const entry = state.features.find((item) => item.id === id);
    if (entry) return entry.pending?.placement || entry.placement;
    if (id === 'git-history') return 'menu';
    return id === 'model' ? 'edge' : primary;
  }
  return {
    state,
    snapshot: live ? snapshot : null,
    primary,
    moving,
    ready,
    error,
    readError,
    feedback,
    change,
    placementFor,
  };
}

type PlacementSettings = ReturnType<typeof useFeaturePlacementSettings>;

const labels = {
  get sidebar() {
    return tr('侧栏');
  },
  get overlay() {
    return tr('页面浮层');
  },
  get desktop() {
    return tr('桌面窗口');
  },
};

export function FeaturePlacement({
  id,
  settings,
  desktopSupported,
  disabled,
}: {
  id: FeatureId;
  settings: PlacementSettings;
  desktopSupported: boolean;
  disabled?: boolean;
}) {
  const { state, primary, moving, change, placementFor, feedback } = settings;
  return (
    <div
      className="settings-feature-placement"
      aria-busy={moving || undefined}
      data-settings-feedback-anchor
      onChangeCapture={feedback.track}
    >
      <label htmlFor={`placement-${id}`} className="sr-only">
        {titles[id]}
      </label>
      <NativeSelect
        id={`placement-${id}`}
        aria-label={tr('{{title}}默认位置', { title: titles[id] })}
        controlWidth="compact"
        disabled={moving || disabled}
        value={placementFor(id)}
        onChange={(event) => {
          const placement = event.target.value;
          void change(
            placement === 'menu'
              ? { op: 'unpin', id, owner: state.features.find((entry) => entry.id === id)?.owner }
              : { op: 'move', id, placement },
          );
        }}
      >
        {id === 'git-history' && <option value="menu">{tr('未固定')}</option>}
        <option value={primary}>{labels[primary as keyof typeof labels]}</option>
        <option value="edge" disabled={!desktopSupported}>
          {tr('贴边')}
        </option>
      </NativeSelect>
    </div>
  );
}

export function FeatureSettings({
  advanced = true,
  desktopSupported,
  progressEnabled,
  settings,
  edgeRow,
}: {
  advanced?: boolean;
  desktopSupported: boolean;
  progressEnabled: boolean;
  settings: PlacementSettings;
  edgeRow?: ReactNode;
}) {
  useLocale();
  const { state, primary, moving, ready, change, error, readError, feedback, placementFor } =
    settings;
  const ids = Object.keys(titles).filter(
    (id) => placementFor(id) === primary && (id !== 'task-progress' || progressEnabled),
  );
  const layout: NonNullable<FeatureState['layouts']>[string] = resolveFeatureLayout(
    state.layouts?.[primary],
    state.legacyLayouts?.[primary],
    ids,
  );
  const mode =
    layout.groups.length === 1
      ? 'tabs'
      : layout.groups.some((g) => 'groups' in g || g.ids.length > 1)
        ? 'custom'
        : layout.axis;
  function arrange(mode: string) {
    const ordered = [...new Set([...layoutGroups(layout).flatMap((g) => g.ids), ...ids])];
    if (!ordered.length) return;
    void change({
      op: 'main-layout',
      placement: primary,
      expectedLayout: state.layouts?.[primary] ?? null,
      layout: {
        axis: mode === 'tabs' ? 'auto' : mode,
        ...(layout.visible ? { visible: layout.visible } : {}),
        groups:
          mode === 'tabs'
            ? [
                {
                  ids: ordered,
                  active: ordered.includes(state.activeFeature || '')
                    ? state.activeFeature
                    : ordered[0],
                  weight: 1,
                },
              ]
            : ordered.map((id) => ({ ids: [id], active: id, weight: 1 })),
      },
    });
  }
  return (
    <section
      className="settings-section"
      onBlurCapture={feedback.track}
      onChangeCapture={feedback.track}
      onPointerDownCapture={feedback.track}
    >
      <LayoutPresetSettings
        state={state}
        layout={layout}
        busy={moving}
        hideManager={!advanced}
        change={change}
        renderControls={({ selector, manager }) => (
          <>
            <div
              className="settings-main-layout-actions"
              data-settings-search-ignore={!advanced || undefined}
            >
              {manager}
            </div>
            <div className="settings-surface-rows settings-main-layout-rows">
              <div className="settings-surface-item">
                <div className="settings-field settings-placement-row">
                  <span>{tr('主界面位置')}</span>
                  <SegmentedGroup
                    value={state.pendingPlacement || primary}
                    id="main-placement"
                    className="settings-choice"
                    role="group"
                    aria-label={tr('主界面形式')}
                  >
                    {(['sidebar', 'overlay', 'desktop'] as const).map((p) => (
                      <button
                        type="button"
                        key={p}
                        aria-pressed={(state.pendingPlacement || primary) === p}
                        disabled={moving || (p === 'desktop' && !desktopSupported)}
                        onClick={() => void change({ op: 'main-placement', placement: p })}
                      >
                        {labels[p]}
                      </button>
                    ))}
                  </SegmentedGroup>
                </div>
              </div>
              <div className="settings-surface-item" hidden={!advanced} data-settings-advanced-only>
                <Field id="main-layout" label={tr('主界面布局')}>
                  <NativeSelect
                    id="main-layout"
                    controlWidth="short"
                    disabled={moving || !ids.length}
                    value={mode}
                    onChange={(e) => arrange(e.target.value)}
                  >
                    <option value="tabs">{tr('标签组')}</option>
                    <option value="vertical">{tr('上下分栏')}</option>
                    <option value="horizontal">{tr('左右分栏')}</option>
                    <option value="auto">{tr('自动分栏')}</option>
                    {mode === 'custom' && (
                      <option value="custom" disabled>
                        {tr('自定义分栏')}
                      </option>
                    )}
                  </NativeSelect>
                </Field>
              </div>
              <div className="settings-surface-item">{selector}</div>
              {edgeRow}
            </div>
          </>
        )}
      />
      <Feedback
        text={error || (!ready && readError ? tr('请重新打开「布局与位置」。') : '')}
        failed
        target={error ? feedback.target : null}
      />
    </section>
  );
}
