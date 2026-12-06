import { tr } from '../shared/i18n.js';
/*
 * [INPUT]: 版本化设置 API、连接状态与服务端修订。
 * [OUTPUT]: 生成/Jev 独立密钥及表单的失焦/选择自动保存与手动保存共用队列，功能与常用语显示开关及确认后的密钥/方向/提示词删除单独保存，保留在途编辑和失败草稿，并在请求期间固定反馈来源。
 * [POS]: 设置表单事务；不执行模型生成、宿主重启或窗口操作。
 * [PROTOCOL]: 变更时更新此头部，然后检查 AGENTS.md。
 */
import { useEffect, useRef, useState } from 'react';
import { ApiError, request, type EditableSettings, type Settings } from './api';
import { feedbackTarget } from './settings-feedback';
import { pulseSaveSuccess } from './settings-motion';

type ControlPatch = {
  directionSource?: EditableSettings['directionSource'];
  jevConsent?: boolean;
  enabled?: boolean;
  quickPromptsEnabled?: boolean;
  quickPromptLabelOnly?: boolean;
  answerOutlineEnabled?: boolean;
  promptEnhancementEnabled?: boolean;
  sideChatHandoffEnabled?: boolean;
  sideChatIndependentEnabled?: boolean;
  chatArchiveEnabled?: boolean;
  gitHistoryEnabled?: boolean;
  taskProgressEnabled?: boolean;
  grokbotEnabled?: boolean;
  grokbotAutoSync?: boolean;
  directionLibrary?: EditableSettings['directionLibrary'];
  selectedDirections?: string[];
  quickPrompts?: EditableSettings['quickPrompts'];
  clearApiKey?: true;
  clearJevApiKey?: true;
};
const equal = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);
type Draft = {
  form: EditableSettings | null;
  apiKey: string;
  clearKey: boolean;
  jevApiKey: string;
  clearJevKey: boolean;
};
export function useSettingsForm(
  live: boolean,
  revision: number | undefined,
  editable: (value: Settings) => EditableSettings,
  notify: (text: string, failed?: boolean) => void,
) {
  const [saved, setSaved] = useState<Settings | null>(null);
  const [draft, setDraft] = useState<Draft>({
    form: null,
    apiKey: '',
    clearKey: false,
    jevApiKey: '',
    clearJevKey: false,
  });
  const [saving, setSaving] = useState(false);
  const [saveError, setSaveError] = useState('');
  const [feedbackAt, setFeedbackAt] = useState<HTMLElement | null>(null);
  const editedAt = useRef<HTMLElement | null>(null);
  const editSource = useRef<Element | null>(null);
  const [remoteChanged, setRemoteChanged] = useState(false);
  const current = useRef(draft);
  const baseline = useRef(saved);
  const conflict = useRef(false);
  const flight = useRef<Promise<Settings | null> | null>(null);
  const queued = useRef<Draft | null>(null);
  const controls = useRef<ControlPatch | null>(null);
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const notifyRef = useRef(notify);
  notifyRef.current = notify;
  const changed = () =>
    !!current.current.form &&
    (!equal(current.current.form, baseline.current && editable(baseline.current)) ||
      !!current.current.apiKey ||
      current.current.clearKey ||
      !!current.current.jevApiKey ||
      current.current.clearJevKey);
  function update(value: Draft) {
    current.current = value;
    setDraft(value);
  }
  function locateEdit() {
    const target = feedbackTarget(editSource.current || document.activeElement);
    if (target) editedAt.current = target;
    if (!flight.current) setFeedbackAt(editedAt.current);
  }
  function trackFeedback(element: Element) {
    editSource.current = element;
    queueMicrotask(() => {
      if (editSource.current === element) editSource.current = null;
    });
  }
  function load(value: Settings) {
    setSaveError('');
    clearTimeout(timer.current);
    queued.current = null;
    controls.current = null;
    baseline.current = value;
    setSaved(value);
    update({
      form: editable(value),
      apiKey: '',
      clearKey: false,
      jevApiKey: '',
      clearJevKey: false,
    });
    conflict.current = false;
    setRemoteChanged(false);
  }
  useEffect(() => {
    if (!live) return;
    let disposed = false;
    void request<Settings>('settings')
      .then((value) => {
        if (
          disposed ||
          flight.current ||
          value.configurationRevision < (baseline.current?.configurationRevision || 0)
        )
          return;
        if (!changed()) load(value);
        else if (value.configurationRevision !== baseline.current?.configurationRevision) {
          conflict.current = true;
          setRemoteChanged(true);
        }
      })
      .catch((error) => {
        if (!disposed) notifyRef.current(error.message, true);
      });
    return () => {
      disposed = true;
    };
  }, [live, revision]);
  useEffect(() => () => clearTimeout(timer.current), []);
  const dirty =
    !!draft.form &&
    (!equal(draft.form, saved && editable(saved)) ||
      !!draft.apiKey ||
      draft.clearKey ||
      !!draft.jevApiKey ||
      draft.clearJevKey);
  useEffect(() => {
    if (!dirty) return;
    const warn = (event: BeforeUnloadEvent) => event.preventDefault();
    window.addEventListener('beforeunload', warn);
    return () => window.removeEventListener('beforeunload', warn);
  }, [dirty]);

  function save(snapshot = current.current, control?: ControlPatch): Promise<Settings | null> {
    clearTimeout(timer.current);
    if (control) {
      controls.current = { ...controls.current, ...control };
      queued.current = null;
    } else queued.current = snapshot;
    if (flight.current) return flight.current;
    if (conflict.current)
      return Promise.reject(new Error(tr('设置已在其他窗口更新，请重新载入后再保存')));
    setSaveError('');
    setSaving(true);
    const operation = async () => {
      try {
        while (queued.current || controls.current) {
          const control = controls.current;
          const submitted = control ? current.current : queued.current!;
          if (control) controls.current = null;
          else queued.current = null;
          if (
            !submitted.form ||
            !baseline.current ||
            (!control &&
              equal(submitted.form, editable(baseline.current)) &&
              !submitted.apiKey &&
              !submitted.clearKey &&
              !submitted.jevApiKey &&
              !submitted.clearJevKey)
          )
            continue;
          setFeedbackAt(editedAt.current);
          const value = await request<Settings>('settings', {
            ...(control || {
              ...submitted.form,
              apiKey: submitted.apiKey,
              clearApiKey: submitted.clearKey,
              jevApiKey: submitted.jevApiKey,
              clearJevApiKey: submitted.clearJevKey,
            }),
            expectedRevision: baseline.current.configurationRevision,
          });
          baseline.current = value;
          setSaved(value);
          pulseSaveSuccess(editedAt.current);
          // Normalize only fields that were not edited while this save was in flight.
          const latest = current.current;
          const form = { ...latest.form! };
          const normalized = editable(value);
          if (!control) {
            for (const key of Object.keys(form) as (keyof EditableSettings)[]) {
              if (equal(form[key], submitted.form[key]))
                Object.assign(form, { [key]: normalized[key] });
            }
          } else {
            for (const key of [
              'enabled',
              'quickPromptsEnabled',
              'quickPromptLabelOnly',
              'answerOutlineEnabled',
              'promptEnhancementEnabled',
              'sideChatHandoffEnabled',
              'sideChatIndependentEnabled',
              'chatArchiveEnabled',
              'gitHistoryEnabled',
              'taskProgressEnabled',
              'grokbotEnabled',
              'grokbotAutoSync',
            ] as const) {
              if (control[key] !== undefined && form[key] === control[key])
                Object.assign(form, { [key]: normalized[key] });
            }
            if (
              control.directionSource !== undefined &&
              form.directionSource === control.directionSource
            )
              form.directionSource = value.directionSource;
            if (control.jevConsent !== undefined && form.jev.consent === control.jevConsent)
              form.jev = { ...form.jev, consent: value.jev.consent };
            for (const key of ['directionLibrary', 'selectedDirections', 'quickPrompts'] as const) {
              if (control[key] !== undefined && equal(form[key], submitted.form[key]))
                Object.assign(form, { [key]: value[key] });
            }
          }
          update({
            form,
            apiKey: !control && latest.apiKey === submitted.apiKey ? '' : latest.apiKey,
            clearKey: !control && latest.clearKey === submitted.clearKey ? false : latest.clearKey,
            jevApiKey: !control && latest.jevApiKey === submitted.jevApiKey ? '' : latest.jevApiKey,
            clearJevKey:
              !control && latest.clearJevKey === submitted.clearJevKey ? false : latest.clearJevKey,
          });
          setSaveError(value.presentationError || '');
          notifyRef.current(value.presentationError || '', !!value.presentationError);
        }
        return baseline.current;
      } catch (error) {
        setSaveError((error as Error).message);
        queued.current = null;
        if (
          (error instanceof ApiError ? error.data.message : (error as Error).message).includes(
            '其他窗口',
          )
        ) {
          controls.current = null;
          conflict.current = true;
          setRemoteChanged(true);
        }
        throw error;
      } finally {
        flight.current = null;
        setSaving(false);
        // A failed older draft must not swallow a later explicit disable/revocation.
        const pendingControl = controls.current;
        controls.current = null;
        if (pendingControl && !conflict.current)
          queueMicrotask(() => {
            void saveRef
              .current(current.current, pendingControl)
              .catch((error) => notifyRef.current(error.message, true));
          });
      }
    };
    // Defer execution until flight is assigned, including the no-op path.
    flight.current = Promise.resolve().then(operation);
    return flight.current;
  }
  const saveRef = useRef(save);
  saveRef.current = save;
  function schedule(formElement?: HTMLFormElement) {
    clearTimeout(timer.current);
    const snapshot = current.current;
    timer.current = setTimeout(() => {
      if (formElement && !formElement.checkValidity()) {
        setSaveError(tr('有未完成或无效的输入，请修正后保存。'));
        setFeedbackAt(feedbackTarget(formElement.querySelector(':invalid')));
        notifyRef.current(tr('有未完成或无效的输入，请修正后保存。'), true);
        return;
      }
      void saveRef.current(snapshot).catch((error) => notifyRef.current(error.message, true));
    }, 180);
  }
  function change<K extends keyof EditableSettings>(key: K, value: EditableSettings[K]) {
    if (!current.current.form) return;
    locateEdit();
    const previous = current.current.form;
    update({ ...current.current, form: { ...previous, [key]: value } });
    setSaveError('');
    notifyRef.current('');
    const control: ControlPatch | null =
      key === 'enabled' ||
      key === 'quickPromptsEnabled' ||
      key === 'quickPromptLabelOnly' ||
      key === 'answerOutlineEnabled' ||
      key === 'promptEnhancementEnabled' ||
      key === 'sideChatHandoffEnabled' ||
      key === 'sideChatIndependentEnabled' ||
      key === 'chatArchiveEnabled' ||
      key === 'gitHistoryEnabled' ||
      key === 'taskProgressEnabled' ||
      key === 'grokbotEnabled' ||
      key === 'grokbotAutoSync'
        ? { [key]: value }
        : key === 'directionSource' && value !== 'smart'
          ? { directionSource: value as EditableSettings['directionSource'] }
          : key === 'jev' && previous.jev.consent && !(value as EditableSettings['jev']).consent
            ? { jevConsent: false }
            : null;
    if (control) {
      void saveRef
        .current(current.current, control)
        .catch((error) => notifyRef.current(error.message, true));
      return;
    }
    if (
      typeof value === 'boolean' ||
      ['provider', 'protocol', 'generationMode', 'hostRestartPolicy', 'directionSource'].includes(
        key,
      )
    )
      schedule();
  }
  function setApiKey(value: string) {
    locateEdit();
    update({ ...current.current, apiKey: value });
  }
  function removeApiKey(expectedRevision: number, kind: 'api' | 'jev' = 'api') {
    if (flight.current) return Promise.reject(new Error(tr('正在保存配置，请稍后重试。')));
    if (baseline.current?.configurationRevision !== expectedRevision)
      return Promise.reject(new Error(tr('设置已变化，请关闭后重新确认删除。')));
    if (kind === 'jev' ? current.current.jevApiKey : current.current.apiKey)
      return Promise.reject(new Error(tr('请先保存或取消新密钥，再删除已保存的密钥。')));
    return save(current.current, kind === 'jev' ? { clearJevApiKey: true } : { clearApiKey: true });
  }
  function removeEntry(
    kind: 'direction' | 'prompt',
    id: string | number,
    expectedRevision: number,
  ) {
    if (flight.current) return Promise.reject(new Error(tr('正在保存配置，请稍后重试。')));
    if (baseline.current?.configurationRevision !== expectedRevision || !current.current.form)
      return Promise.reject(new Error(tr('设置已变化，请关闭后重新确认。')));
    const form = current.current.form;
    return save(
      current.current,
      kind === 'direction'
        ? {
            directionLibrary: form.directionLibrary.filter((item) => item.id !== id),
            selectedDirections: form.selectedDirections.filter((selected) => selected !== id),
          }
        : { quickPrompts: form.quickPrompts.filter((_, index) => index !== id) },
    );
  }
  function setClearKey(value: boolean, autoSave = true) {
    locateEdit();
    update({ ...current.current, clearKey: value });
    if (autoSave) schedule();
  }
  function setJevApiKey(value: string) {
    locateEdit();
    update({ ...current.current, jevApiKey: value, clearJevKey: false });
  }
  function setClearJevKey(value: boolean, autoSave = true) {
    locateEdit();
    update({ ...current.current, clearJevKey: value });
    if (autoSave) schedule();
  }
  return {
    jevApiKey: draft.jevApiKey,
    clearJevKey: draft.clearJevKey,
    setJevApiKey,
    setClearJevKey,
    saved,
    form: draft.form,
    dirty,
    apiKey: draft.apiKey,
    clearKey: draft.clearKey,
    remoteChanged,
    saving,
    saveError,
    feedbackAt,
    trackFeedback,
    load,
    change,
    save,
    schedule,
    setApiKey,
    removeApiKey,
    removeEntry,
    setClearKey,
  };
}

export type SettingsEditor = ReturnType<typeof useSettingsForm>;
