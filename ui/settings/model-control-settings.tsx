import { useLocale } from '../shared/use-locale';
import { tr } from '../shared/i18n.js';
/* [INPUT]: Model state, revision-checked API. [OUTPUT]: Feature switch, visible reasoning levels, serialized organization settings and read-only preview snapshot.
 * [POS]: Business enablement only; all placement and themes belong to shared settings.
 * [PROTOCOL]: Keep settings/AGENTS.md in sync. */
import { useEffect, useRef, useState } from 'react';
import { pageTitles } from './settings-outline';
import { FeatureSwitch, Feedback } from './settings-controls';
import { SettingsDisclosure } from './settings-disclosure';
import { Icon } from '../shared/icons/react';
import { useFeedbackTarget } from './settings-feedback';
import { request } from './api';
import { ModelOrganization } from './model-organization';
import { Button } from './components/ui/button';
import {
  modelLabel,
  reasoningLevels,
  type ModelState,
  type ModelPreferences,
} from '../features/model/catalog';
import { modelNotice } from '../features/model/feedback';
type SwitchState = { preferences: Pick<ModelPreferences, 'enabled'> };
type FeedbackMessage = { text: string; phase: 'read' | 'action' };

function preferenceMessage(error: unknown) {
  const message = error instanceof Error ? error.message : '';
  const editableValidation = [
    '分组名称或标识无效，名称不能重复',
    '模型分类无效，所选分组可能已被删除',
  ];
  return (
    editableValidation.find((text) => message === text || message === tr(text, { lng: 'en' })) ??
    '未能确认模型设置已保存。请先核对当前设置。'
  );
}

async function readModelState(
  switchOnly: boolean,
  signal?: AbortSignal,
): Promise<{ enabled: boolean; catalog?: ModelState }> {
  if (switchOnly) {
    const { preferences } = await request<SwitchState>(
      'model-control/state?scope=switch',
      undefined,
      signal,
    );
    return { enabled: preferences.enabled };
  }
  const catalog = await request<ModelState>('model-control/state', undefined, signal);
  return { enabled: catalog.preferences.enabled, catalog };
}
export function ModelControlSettings({
  live,
  active = true,
  detailed = true,
  switchOnly = false,
  enablementTarget,
  enablementActions,
  onSnapshot,
}: {
  live: boolean;
  active?: boolean;
  detailed?: boolean;
  switchOnly?: boolean;
  enablementTarget?: HTMLElement | null;
  enablementActions?: import('react').ReactNode;
  onSnapshot?: (state: ModelState | null) => void;
}) {
  useLocale();
  const [state, setState] = useState<ModelState | null>(null);
  const [enabled, setEnabled] = useState<boolean | null>(null),
    [pending, setPending] = useState<'save' | 'refresh' | null>(null),
    [message, setMessage] = useState<FeedbackMessage | null>(null);
  const busy = pending !== null;
  const writing = useRef(false);
  const feedback = useFeedbackTarget();
  const generation = useRef(0);
  useEffect(() => onSnapshot?.(state), [state, onSnapshot]);
  useEffect(() => {
    if (!live || !active) return;
    let reading = false;
    const controller = new AbortController();
    const load = async (initial = false) => {
      if (controller.signal.aborted || writing.current || reading || (!initial && document.hidden))
        return;
      reading = true;
      const version = ++generation.current;
      try {
        const value = await readModelState(switchOnly, controller.signal);
        if (!controller.signal.aborted && version === generation.current) {
          setEnabled(value.enabled);
          if (value.catalog) setState(value.catalog);
          setMessage((current) => (current?.phase === 'read' ? null : current));
        }
      } catch {
        if (!controller.signal.aborted && version === generation.current)
          setMessage((current) => current ?? { text: '请重新打开模型切换设置。', phase: 'read' });
      } finally {
        reading = false;
      }
    };
    const refresh = () => void load();
    void load(true);
    // Idle pages rely on focus/visibility; full catalog refresh is explicit.
    window.addEventListener('focus', refresh);
    document.addEventListener('visibilitychange', refresh);
    return () => {
      controller.abort();
      window.removeEventListener('focus', refresh);
      document.removeEventListener('visibilitychange', refresh);
    };
  }, [live, active, switchOnly]);
  async function change(open: boolean) {
    if (writing.current) return;
    feedback.capture();
    writing.current = true;
    generation.current++;
    setPending('save');
    setMessage(null);
    try {
      await request(`model-control/${open ? 'open' : 'close'}`, {});
      const value = await readModelState(switchOnly);
      if (value.catalog) setState(value.catalog);
      setEnabled(value.enabled);
    } catch {
      setMessage({ text: '未能确认模型设置已保存。请先核对当前设置。', phase: 'action' });
    } finally {
      writing.current = false;
      setPending(null);
    }
  }
  async function operate(patch?: Partial<ModelPreferences>) {
    if (writing.current || !state) return false;
    feedback.capture();
    writing.current = true;
    generation.current++;
    setPending(patch ? 'save' : 'refresh');
    setMessage(null);
    try {
      const value = await request<ModelState>(
        patch ? 'model-control/preferences' : 'model-control/refresh',
        patch ? { revision: state.revision, patch } : {},
      );
      setState(value);
      setEnabled(value.preferences.enabled);
      if (!patch && ['unavailable', 'conflict'].includes(value.snapshot.status)) {
        const notice = modelNotice(value.snapshot.message, 'refresh');
        if (notice) {
          setMessage({ text: notice.message, phase: 'action' });
          return false;
        }
      }
      return true;
    } catch (error) {
      setMessage({
        text: patch ? preferenceMessage(error) : '未能刷新模型列表。请检查 Codex 连接。',
        phase: 'action',
      });
      try {
        const value = await request<ModelState>('model-control/state');
        setState(value);
        setEnabled(value.preferences.enabled);
      } catch {
        /* 保留旧状态和失败草稿。 */
      }
      return false;
    } finally {
      writing.current = false;
      setPending(null);
    }
  }

  const feedbackText =
    message && (message.phase === 'action' || enabled === null) ? tr(message.text) : '';
  const levels = reasoningLevels(state?.snapshot?.models ?? []).filter(Boolean);
  const hidden = state?.preferences.hiddenReasoningLevels ?? [];
  const shown = levels.filter((level) => !hidden.includes(level));
  return (
    <section
      id="settings-model-control"
      tabIndex={-1}
      aria-label={tr('模型切换设置')}
      className="settings-section"
      onChangeCapture={feedback.track}
    >
      <FeatureSwitch
        name={pageTitles['model-control']}
        featurePage="model-control"
        portalTarget={enablementTarget}
        actions={enablementTarget ? enablementActions : undefined}
        checked={enabled ?? false}
        disabled={!live || busy || enabled === null}
        onChange={(value) => void change(value)}
      />
      {!feedback.target?.closest('dialog') && (
        <Feedback
          text={feedbackText}
          failed
          target={feedback.target || (!detailed ? enablementTarget : null)}
        />
      )}
      <div hidden={!detailed}>
        {detailed && enabled === false && (
          <p className="settings-help mb-4">{tr('开启后，可在贴边／刘海快速切换模型和思考档。')}</p>
        )}
        {detailed && enabled && state && !levels.length && !state.snapshot?.models?.length && (
          <p className="settings-help mb-4" role="status">
            {tr('尚未读到可用模型。确认 ChatGPT 已连接后，打开「整理模型列表」再刷新。')}
          </p>
        )}
        {levels.length > 0 && (
          <SettingsDisclosure
            id="model-levels"
            className="settings-disclosure settings-subsection mb-5"
            initiallyOpen={false}
            data-settings-feedback-anchor
          >
            <summary>
              <span>
                <span className="settings-disclosure-title" id="model-levels-title">
                  {tr('快切里显示的思考档')}
                </span>
                <span className="settings-disclosure-summary">
                  {tr('已显示 {{count}} / {{total}}', {
                    count: shown.length,
                    total: levels.length,
                  })}
                </span>
              </span>
              <Icon name="chevron-right" />
            </summary>
            <div className="settings-disclosure-content">
              <p className="settings-help mb-3">
                {tr('至少保留一档。隐藏的档位不会出现在快速切换矩阵里。')}
              </p>
              <div className="mb-2 flex justify-end">
                <Button
                  type="button"
                  variant="ghost"
                  size="sm"
                  disabled={busy || !live || !hidden.length}
                  onClick={() => void operate({ hiddenReasoningLevels: [] })}
                >
                  {tr('恢复全部')}
                </Button>
              </div>
              <div
                className="model-level-chip-row"
                role="group"
                aria-labelledby="model-levels-title"
                data-settings-focus-target
                data-settings-search-ignore
              >
                {levels.map((level) => {
                  const active = shown.includes(level);
                  const only = shown.length === 1 && active;
                  return (
                    <button
                      key={level}
                      type="button"
                      className="model-level-chip"
                      aria-pressed={active}
                      disabled={busy || !live || only}
                      onClick={() =>
                        void operate({
                          hiddenReasoningLevels: active
                            ? [...hidden, level]
                            : hidden.filter((item) => item !== level),
                        })
                      }
                    >
                      {modelLabel(level)}
                    </button>
                  );
                })}
              </div>
            </div>
          </SettingsDisclosure>
        )}
        {state?.snapshot?.models && (
          <ModelOrganization
            feedback={feedbackText}
            state={{
              ...state,
              preferences: {
                ...state.preferences,
                presets: state.preferences.presets.filter((preset) => preset.agent === 'codex'),
              },
            }}
            busy={busy || !live}
            save={operate}
            refresh={() => operate()}
          />
        )}
      </div>
    </section>
  );
}
