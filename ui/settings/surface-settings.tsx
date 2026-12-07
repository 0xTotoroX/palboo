import { useLocale } from '../shared/use-locale';
import { tr } from '../shared/i18n.js';
/* [INPUT]: Independent surface preferences and display inventory. [OUTPUT]: 布局、菜单栏眼睛与宿主样式的外观分组，保留单份控件、草稿和共用预览快照。
 * [POS]: Presentation settings, no feature enable/disable or business state.
 * [PROTOCOL]: Keep settings/AGENTS.md in sync. */
import { useEffect, useRef, useState } from 'react';
import { useFeedbackTarget } from './settings-feedback';
import { Feedback, Field, Toggle } from './settings-controls';
import { useRevealTransition } from './settings-collapse';
import { SettingsDisclosure } from './settings-disclosure';
import { Icon } from '../shared/icons/react';
import { FeatureSettings } from './feature-settings';
import { request } from './api';
import { NativeSelect } from './components/ui/native-select';
import { LiquidVariantToggle } from './liquid-variant-toggle';
import { PanelSettings } from './panel-settings';
import type { AppearanceSettings } from '../shared/contracts';
import type { SurfaceTheme } from '../surfaces/theme/appearance';
import type { FeatureState } from '../shared/features';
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
  get edge() {
    return tr('贴边 / 刘海');
  },
};
type Edge = { edge: string; screen: string; position: number; keepOpen: boolean };
export type SurfaceState = {
  revision: number;
  preferences: { themes: Record<string, SurfaceTheme>; edge: Edge };
  effectiveThemes?: Record<string, SurfaceTheme>;
  error?: string;
};
type Displays = { screens: { id: string; label: string }[]; nativeGlassAvailable: boolean };
export function SurfaceSettings({
  advanced = true,
  live,
  active = true,
  desktopSupported,
  gitEnabled,
  progressEnabled,
  appearance,
  simple = false,
  page,
  appearancePlacement,
  onAppearancePlacement,
  onFeatures,
  onSnapshot,
}: {
  advanced?: boolean;
  simple?: boolean;
  page?: 'surfaces' | 'appearance';
  appearancePlacement?: string;
  onAppearancePlacement?: (placement: string) => void;
  live: boolean;
  active?: boolean;
  desktopSupported: boolean;
  gitEnabled: boolean;
  progressEnabled: boolean;
  appearance?: AppearanceSettings;
  onFeatures?: (state: FeatureState | null) => void;
  onSnapshot?: (state: SurfaceState | null) => void;
}) {
  useLocale();
  const [state, setState] = useState<SurfaceState | null>(null),
    [displays, setDisplays] = useState<Displays>({ screens: [], nativeGlassAvailable: false }),
    [busy, setBusy] = useState(false),
    [message, setMessage] = useState(''),
    [position, setPosition] = useState(50),
    [primary, setPrimary] = useState('sidebar'),
    [featureState, setFeatureState] = useState<FeatureState | null>(null),
    [edgeRevealed, setEdgeRevealed] = useState(false);
  const writing = useRef(false),
    generation = useRef(0);
  useEffect(() => onSnapshot?.(state), [state, onSnapshot]);
  useEffect(() => {
    const fromHash = () => {
      const hash = location.hash;
      if (/edge-position|edge-keep-open|edge-screen|edge-/.test(hash)) setEdgeRevealed(true);
    };
    fromHash();
    const onReveal = (event: Event) => {
      const target = event.target;
      if (target instanceof Element && target.closest('#edge-position')) setEdgeRevealed(true);
    };
    window.addEventListener('hashchange', fromHash);
    document.addEventListener('buddy-settings-detail-reveal', onReveal);
    return () => {
      window.removeEventListener('hashchange', fromHash);
      document.removeEventListener('buddy-settings-detail-reveal', onReveal);
    };
  }, []);
  useEffect(() => {
    if (!live || !active) return;
    let reading = false;
    const controller = new AbortController();
    const load = async (initial = false) => {
      if (controller.signal.aborted || reading || writing.current || (!initial && document.hidden))
        return;
      reading = true;
      const current = ++generation.current;
      try {
        const [value, screens] = await Promise.all([
          request<SurfaceState>('surfaces', { op: 'state' }, controller.signal),
          request<Displays>('surfaces/displays', undefined, controller.signal),
        ]);
        if (!controller.signal.aborted && current === generation.current) {
          setState(value);
          setDisplays(screens);
          setPosition(value.preferences.edge.position * 100);
        }
      } catch (error) {
        if (!controller.signal.aborted && current === generation.current) setMessage(String(error));
      } finally {
        reading = false;
      }
    };
    const refresh = () => void load(false);
    void load(true);
    window.addEventListener('focus', refresh);
    document.addEventListener('visibilitychange', refresh);
    return () => {
      controller.abort();
      window.removeEventListener('focus', refresh);
      document.removeEventListener('visibilitychange', refresh);
    };
  }, [live, active, advanced]);
  async function save(patch: object) {
    if (!state || writing.current) return;
    feedback.capture();
    writing.current = true;
    generation.current++;
    setBusy(true);
    setMessage('');
    try {
      const next = await request<SurfaceState>('surfaces', {
        op: 'save',
        revision: state.revision,
        ...patch,
      });
      setState(next);
      setPosition(next.preferences.edge.position * 100);
    } catch (error) {
      setMessage(String(error));
      try {
        const next = await request<SurfaceState>('surfaces', { op: 'state' });
        setState(next);
        setPosition(next.preferences.edge.position * 100);
      } catch {
        /* Keep the last known preferences. */
      }
    } finally {
      writing.current = false;
      setBusy(false);
    }
  }
  const disabled = !live || !state || busy || !!state.error,
    edge = state?.preferences.edge;
  const usesEdge = (() => {
    if (!featureState) return false;
    for (const entry of featureState.features) {
      if ((entry.pending?.placement || entry.placement) === 'edge') return true;
    }
    // FeatureSettings defaults the model switcher to edge until a snapshot lists it.
    return !featureState.features.some((entry) => entry.id === 'model');
  })();
  const showEdge = usesEdge || edgeRevealed;
  const feedback = useFeedbackTarget();
  const appearanceReveal = useRevealTransition(simple ? primary : appearancePlacement || 'all', {
    enabled: page === 'appearance' || simple,
  });
  return (
    <section
      tabIndex={-1}
      aria-label={tr('呈现形式设置')}
      className="settings-section"
      onBlurCapture={feedback.track}
      onChangeCapture={feedback.track}
      onPointerDownCapture={feedback.track}
    >
      <div hidden={page === 'appearance'} data-settings-page="surfaces">
        <FeatureSettings
          live={live}
          active={active}
          desktopSupported={desktopSupported}
          gitEnabled={gitEnabled}
          progressEnabled={progressEnabled}
          onPlacement={setPrimary}
          onSnapshot={(next) => {
            setFeatureState(next);
            onFeatures?.(next);
          }}
          simple={simple}
        />
      </div>
      <section
        className="settings-section"
        data-settings-page="appearance"
        hidden={!advanced || (!simple && page === 'surfaces')}
        data-settings-advanced-only
      >
        <h2 hidden={simple}>{tr('各形式外观')}</h2>
        <div className={simple ? 'space-y-3' : 'settings-control-group'}>
          {!simple && onAppearancePlacement && (
            <Field id="appearance-placement" label={tr('材质位置')}>
              <NativeSelect
                id="appearance-placement"
                controlWidth="short"
                value={appearancePlacement || primary}
                onChange={(event) => onAppearancePlacement(event.target.value)}
              >
                {Object.entries(labels).map(([placement, label]) => (
                  <option key={placement} value={placement}>
                    {label}
                  </option>
                ))}
              </NativeSelect>
            </Field>
          )}
          <div ref={appearanceReveal}>
            {Object.entries(labels).map(([placement, label]) => {
              const theme = state?.preferences.themes[placement] || {
                theme: 'matte',
                liquidVariant: 'regular',
              };
              return (
                <div
                  key={placement}
                  id={`theme-${placement}`}
                  data-appearance-placement={placement}
                  hidden={placement !== (simple ? primary : appearancePlacement || placement)}
                >
                  <div className="settings-field">
                    <span className="text-sm">{simple ? tr('主界面材质') : label}</span>
                    <div className="settings-control-pair">
                      <NativeSelect
                        controlWidth="short"
                        aria-label={tr('{{label}}主题', { label: label })}
                        disabled={disabled}
                        value={theme.theme}
                        action={
                          theme.theme === 'native-glass' && (
                            <LiquidVariantToggle
                              label={tr('{{label}}液态变体', { label })}
                              disabled={disabled}
                              value={theme.liquidVariant}
                              onChange={(liquidVariant) =>
                                void save({ placement, theme: { ...theme, liquidVariant } })
                              }
                            />
                          )
                        }
                        onChange={(event) =>
                          void save({ placement, theme: { ...theme, theme: event.target.value } })
                        }
                      >
                        <option value="black">{tr('纯黑')}</option>
                        <option value="matte">{tr('哑光')}</option>
                        <option value="frosted">{tr('磨砂')}</option>
                        <option value="native-glass">{tr('液态')}</option>
                      </NativeSelect>
                    </div>
                  </div>
                </div>
              );
            })}
          </div>
        </div>
      </section>
      {!advanced && page === 'appearance' && (
        <section
          className="settings-section settings-surface-group"
          data-settings-page="appearance"
        >
          <h2>{tr('各形式外观')}</h2>
          <dl className="settings-control-group">
            {Object.entries(labels).map(([placement, label]) => (
              <div key={placement} className="settings-field">
                <dt>{label}</dt>
                <dd>
                  {tr(
                    placement === 'sidebar'
                      ? '通透液态（Clear）'
                      : placement === 'edge'
                        ? '纯黑'
                        : '哑光',
                  )}
                </dd>
              </div>
            ))}
            <div className="settings-field">
              <dt>{tr('窗口字体')}</dt>
              <dd>{tr('跟随 ChatGPT')}</dd>
            </div>
          </dl>
        </section>
      )}
      <div hidden={simple}>
        <PanelSettings
          value={appearance}
          page={page}
          outsideAvailable={desktopSupported}
          advanced={advanced}
        />
      </div>
      <SettingsDisclosure
        id="edge-position"
        data-settings-page="surfaces"
        className="settings-disclosure settings-section settings-surface-group"
        hidden={simple || page === 'appearance' || !showEdge}
        forceOpen={showEdge || undefined}
        initiallyOpen={showEdge}
      >
        <summary>
          <span className="settings-disclosure-title">{tr('贴边 / 刘海位置')}</span>
          <Icon name="chevron-right" />
        </summary>
        <div className="settings-disclosure-content settings-surface-rows">
          <div className="settings-surface-item">
            <label className="settings-field text-sm">
              <span className="whitespace-nowrap">{tr('屏幕')}</span>
              <NativeSelect
                aria-label={tr('贴边屏幕')}
                disabled={disabled}
                value={edge?.screen || ''}
                onChange={(event) => void save({ edge: { screen: event.target.value } })}
              >
                <option value="">{tr('自动选择')}</option>
                <option value="codex">{tr('跟随 Codex')}</option>
                {displays.screens.map((screen) => (
                  <option key={screen.id} value={screen.id}>
                    {screen.label}
                  </option>
                ))}
                {edge?.screen &&
                  edge.screen !== 'codex' &&
                  !displays.screens.some((screen) => screen.id === edge.screen) && (
                    <option value={edge.screen}>{tr('已断开的屏幕（保留选择）')}</option>
                  )}
              </NativeSelect>
            </label>
          </div>
          <div className="settings-surface-item">
            <label className="settings-field text-sm">
              <span className="whitespace-nowrap">{tr('边缘')}</span>
              <NativeSelect
                controlWidth="short"
                aria-label={tr('贴边边缘')}
                disabled={disabled}
                value={edge?.edge || 'right'}
                onChange={(event) => void save({ edge: { edge: event.target.value } })}
              >
                <option value="right">{tr('右侧')}</option>
                <option value="left">{tr('左侧')}</option>
                <option value="top">{tr('顶部 / 刘海')}</option>
              </NativeSelect>
            </label>
          </div>
          <div className="settings-surface-item">
            <label className="settings-field text-sm">
              <span className="whitespace-nowrap">
                {tr('位置 ')}
                {Math.round(position)}%
              </span>
              <input
                aria-label={tr('贴边位置')}
                type="range"
                min="0"
                max="100"
                disabled={disabled}
                value={position}
                onChange={(event) => setPosition(Number(event.target.value))}
                onPointerUp={() => void save({ edge: { position: position / 100 } })}
                onKeyUp={() => void save({ edge: { position: position / 100 } })}
              />
            </label>
          </div>
          <div className="settings-surface-item">
            <Toggle
              id="edge-keep-open"
              label={tr('保持展开')}
              disabled={disabled}
              checked={edge?.keepOpen || false}
              onChange={(keepOpen) => void save({ edge: { keepOpen } })}
            />
          </div>
        </div>
      </SettingsDisclosure>
      <Feedback
        text={message || state?.error}
        failed={!!(message || state?.error)}
        target={feedback.target}
      />
    </section>
  );
}
