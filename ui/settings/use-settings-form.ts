import { tr } from '../shared/i18n.js';
/*
 * [INPUT]: 版本化设置 API、连接状态与服务端修订。
 * [OUTPUT]: 设置草稿、串行保存、修订保护及在途编辑合并。功能开关与方向／提示词删除独立保存。
 * [POS]: 设置表单事务；不执行模型生成、宿主重启或窗口操作。
 * [PROTOCOL]: 变更时更新此头部，然后检查 AGENTS.md。
 */
import { useEffect, useRef, useState } from 'react';
import { ApiError, request, type EditableSettings, type Settings } from './api';
import { feedbackTarget } from './settings-feedback';
import { pulseSaveSuccess } from './settings-motion';

const modelFields = ['nextCodexModel', 'promptCodexModel', 'terminologyCodexModel'] as const;

type ControlPatch = {
  directionSource?: EditableSettings['directionSource'];
  enabled?: boolean;
  quickPromptsEnabled?: boolean;
  quickPromptLabelOnly?: boolean;
  answerOutlineEnabled?: boolean;
  promptEnhancementEnabled?: boolean;
  sideChatHandoffEnabled?: boolean;
  sideChatIndependentEnabled?: boolean;
  chatArchiveEnabled?: boolean;
  gitHistoryEnabled?: boolean;
  grokbotEnabled?: boolean;
  grokbotAutoSync?: boolean;
  directionLibrary?: EditableSettings['directionLibrary'];
  selectedDirections?: string[];
  quickPrompts?: EditableSettings['quickPrompts'];
};
const equal = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);
type Draft = {
  form: EditableSettings | null;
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
    !equal(current.current.form, baseline.current && editable(baseline.current));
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
  const dirty = !!draft.form && !equal(draft.form, saved && editable(saved));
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
            (!control && equal(submitted.form, editable(baseline.current)))
          )
            continue;
          setFeedbackAt(editedAt.current);
          const patch = control || { ...submitted.form };
          if (!control) {
            const previous = editable(baseline.current);
            for (const key of modelFields) {
              if (equal(submitted.form[key], previous[key]))
                delete (patch as Partial<EditableSettings>)[key];
            }
          }
          const value = await request<Settings>('settings', {
            ...patch,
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
            for (const key of ['directionLibrary', 'selectedDirections', 'quickPrompts'] as const) {
              if (control[key] !== undefined && equal(form[key], submitted.form[key]))
                Object.assign(form, { [key]: value[key] });
            }
          }
          update({ form });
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
  function cancelSchedule() {
    clearTimeout(timer.current);
  }
  function schedule(formElement?: HTMLFormElement) {
    clearTimeout(timer.current);
    const snapshot = current.current;
    timer.current = setTimeout(() => {
      if (formElement?.querySelector('dialog[open]')) return;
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
      key === 'grokbotEnabled' ||
      key === 'grokbotAutoSync'
        ? { [key]: value }
        : key === 'directionSource'
          ? { directionSource: value as EditableSettings['directionSource'] }
          : null;
    if (control) {
      void saveRef
        .current(current.current, control)
        .catch((error) => notifyRef.current(error.message, true));
      return;
    }
    if (
      typeof value === 'boolean' ||
      [...modelFields, 'generationMode', 'hostRestartPolicy'].includes(key)
    )
      schedule();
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
  return {
    saved,
    form: draft.form,
    dirty,
    remoteChanged,
    saving,
    saveError,
    feedbackAt,
    trackFeedback,
    load,
    change,
    save,
    schedule,
    cancelSchedule,
    removeEntry,
  };
}

export type SettingsEditor = ReturnType<typeof useSettingsForm>;
