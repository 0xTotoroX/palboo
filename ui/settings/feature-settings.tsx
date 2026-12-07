import { SegmentedGroup } from './components/ui/segmented-group';
import { useLocale } from '../shared/use-locale';
import { tr } from '../shared/i18n.js';
/* [INPUT]: 功能归属、版本化布局、命名预设与旧布局兼容读取。
 * [OUTPUT]: 主界面位置/布局/预设的对齐行、标题右侧的预设管理，以及功能放置与只读预览快照。
 * [POS]: 设置页编排；写入 features，不再写旧两功能 dockLayout/popoutLayout。
 * [PROTOCOL]: 变更时同步 settings/AGENTS.md。 */
import { useEffect, useRef, useState } from 'react';
import { request } from './api';
import { Field, Feedback } from './settings-controls';
import { useFeedbackTarget } from './settings-feedback';
import { NativeSelect } from './components/ui/native-select';
import { titles, type FeatureState } from '../shared/features';
import { resolveFeatureLayout } from '../surfaces/workspace/layout';
import { layoutGroups } from '../surfaces/workspace/layout-tree';
import { LayoutPresetSettings } from './layout-preset-settings';
import { SettingsDisclosure } from './settings-disclosure';
import { Icon } from '../shared/icons/react';
export function FeatureSettings({
  live,
  active = true,
  desktopSupported,
  gitEnabled,
  progressEnabled,
  onPlacement,
  onSnapshot,
  simple = false,
}: {
  simple?: boolean;
  live: boolean;
  active?: boolean;
  desktopSupported: boolean;
  gitEnabled: boolean;
  progressEnabled: boolean;
  onPlacement: (placement: string) => void;
  onSnapshot?: (state: FeatureState | null) => void;
}) {
  useLocale();
  const [state, setState] = useState<FeatureState>({ features: [] }),
    [ready, setReady] = useState(false),
    [busy, setBusy] = useState(false),
    [error, setError] = useState(''),
    [readError, setReadError] = useState('');
  const writing = useRef(false),
    generation = useRef(0);
  const placementPending =
    !!state.pendingPlacement || state.features.some((entry) => !!entry.pending);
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
  }, [live, active, placementPending]);
  const primary = state.mainPlacement || 'sidebar';
  useEffect(() => onPlacement(primary), [primary, onPlacement]);
  // Other pages can show the last snapshot while placement controls wait for a fresh owner.
  useEffect(() => {
    if (!live) onSnapshot?.(null);
    else if (ready) onSnapshot?.(state);
  }, [live, state, ready, onSnapshot]);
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
        legacyLayouts: next.legacyLayouts ?? previous.legacyLayouts,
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
  const labels = {
    sidebar: tr('侧栏'),
    overlay: tr('页面浮层'),
    desktop: tr('桌面窗口'),
    edge: tr('贴边 / 刘海'),
  };
  const moving = !live || !ready || busy || placementPending;
  function placementFor(id: string) {
    const entry = state.features.find((item) => item.id === id);
    if (entry) return entry.pending?.placement || entry.placement;
    if (id === 'git-history') return 'menu';
    return id === 'model' ? 'edge' : primary;
  }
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
  const feedback = useFeedbackTarget();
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
        change={change}
        renderControls={({ selector, manager }) => (
          <>
            <div className="settings-section-heading settings-main-layout-heading" hidden={simple}>
              <h2>{tr('主界面')}</h2>
              {manager}
            </div>
            <div className={simple ? undefined : 'settings-surface-rows settings-main-layout-rows'}>
              <div className="settings-surface-item">
                <div
                  className={
                    simple ? 'settings-placement-row' : 'settings-field settings-placement-row'
                  }
                >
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
                        {simple
                          ? { sidebar: tr('侧栏'), overlay: tr('浮层'), desktop: tr('桌面') }[p]
                          : labels[p]}
                      </button>
                    ))}
                  </SegmentedGroup>
                </div>
              </div>
              <div className="settings-surface-item" hidden={simple}>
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
              <div className="settings-surface-item" hidden={simple}>
                {selector}
              </div>
            </div>
          </>
        )}
      />
      <div hidden={simple}>
        <SettingsDisclosure
          id="feature-placements"
          className="settings-disclosure settings-subsection"
          initiallyOpen={false}
        >
          <summary>
            <span>
              <span className="settings-disclosure-title">{tr('各功能位置')}</span>
              <span className="settings-disclosure-summary">
                {tr('{{count}} 项可改', { count: Object.keys(titles).length })}
              </span>
            </span>
            <Icon name="chevron-right" />
          </summary>
          <div className="settings-disclosure-content">
            <div className="settings-feature-grid">
              {Object.entries(titles).map(([id, title]) => (
                <div key={id} className="settings-feature-cell">
                  <Field id={`placement-${id}`} label={title}>
                    <NativeSelect
                      id={`placement-${id}`}
                      aria-label={tr('{{title}}默认位置', { title: title })}
                      disabled={
                        moving ||
                        (id === 'git-history' && !gitEnabled) ||
                        (id === 'task-progress' && !progressEnabled)
                      }
                      value={placementFor(id)}
                      onChange={(e) => {
                        const placement = e.target.value;
                        void change(
                          placement === 'menu'
                            ? {
                                op: 'unpin',
                                id,
                                owner: state.features.find((entry) => entry.id === id)?.owner,
                              }
                            : { op: 'move', id, placement },
                        );
                      }}
                    >
                      {id === 'git-history' && <option value="menu">{tr('未固定')}</option>}
                      <option value={primary}>{labels[primary]}</option>
                      <option value="edge" disabled={!desktopSupported}>
                        {tr('贴边 / 刘海')}
                      </option>
                    </NativeSelect>
                  </Field>
                </div>
              ))}
            </div>
          </div>
        </SettingsDisclosure>
      </div>
      <Feedback
        text={error || (!ready && readError ? tr('请重新打开「布局与位置」。') : '')}
        failed
        target={error ? feedback.target : null}
      />
    </section>
  );
}
