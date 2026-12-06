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
): Promise<{ enabled: boolean; catalog?: ModelState }> {
  if (switchOnly) {
    const { preferences } = await request<SwitchState>('model-control/state?scope=switch');
    return { enabled: preferences.enabled };
  }
  const catalog = await request<ModelState>('model-control/state');
  return { enabled: catalog.preferences.enabled, catalog };
}
export function ModelControlSettings({
  live,
  active = true,
  detailed = true,
  switchOnly = false,
  enablementTarget,
  onSnapshot,
}: {
  live: boolean;
  active?: boolean;
  detailed?: boolean;
  switchOnly?: boolean;
  enablementTarget?: HTMLElement | null;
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
    let disposed = false;
    let reading = false;
    const load = async (initial = false) => {
      if (writing.current || reading || (!initial && document.hidden)) return;
      reading = true;
      const version = ++generation.current;
      try {
        const value = await readModelState(switchOnly);
        if (!disposed && version === generation.current) {
          setEnabled(value.enabled);
          if (value.catalog) setState(value.catalog);
          setMessage((current) => (current?.phase === 'read' ? null : current));
        }
      } catch {
        if (!disposed && version === generation.current)
          setMessage((current) => current ?? { text: '请重新打开模型切换设置。', phase: 'read' });
      } finally {
        reading = false;
      }
    };
    const refresh = () => void load();
    void load(true);
    window.addEventListener('focus', refresh);
    document.addEventListener('visibilitychange', refresh);
    const timer = setInterval(refresh, 2000);
    return () => {
      disposed = true;
      clearInterval(timer);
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
                  {tr('显示的思考等级')}
                </span>
                <span className="settings-disclosure-summary">{tr('选择快速切换里出现的等级')}</span>
              </span>
              <Icon name="chevron-right" />
            </summary>
            <div className="settings-disclosure-content">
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
              <div className="flex flex-wrap gap-x-5 gap-y-1">
                {levels.map((level) => (
                  <label key={level} className="settings-row-label flex min-h-8 items-center gap-2">
                    <input
                      type="checkbox"
                      checked={shown.includes(level)}
                      disabled={busy || !live || (shown.length === 1 && shown[0] === level)}
                      onChange={(event) =>
                        void operate({
                          hiddenReasoningLevels: event.target.checked
                            ? hidden.filter((item) => item !== level)
                            : [...hidden, level],
                        })
                      }
                    />
                    {modelLabel(level)}
                  </label>
                ))}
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
