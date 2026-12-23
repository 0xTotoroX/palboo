/* [INPUT]: 当前功能、共享的已认证 Codex 目录和设置保存队列。
 * [OUTPUT]: 各功能独立的模型选择与连接反馈。
 * [POS]: 下一步建议、提示词增强、术语库共用的设置行。
 * [PROTOCOL]: 变更时更新此头部，然后检查 AGENTS.md。 */
import { useEffect, useRef, useState } from 'react';
import { tr } from '../shared/i18n.js';
import { useLocale } from '../shared/use-locale';
import { ActionIcon, ActionLabel } from './components/ui/action-feedback';
import { Button } from './components/ui/button';
import { NativeSelect } from './components/ui/native-select';
import { Field } from './settings-controls';
import { NearbyFeedback } from './settings-feedback';
import { request } from './api';
import type { SettingsEditor } from './use-settings-form';

export const featureModelFields = {
  next: 'nextCodexModel',
  'prompt-enhancement': 'promptCodexModel',
  terminology: 'terminologyCodexModel',
} as const;

export type ModelFeature = keyof typeof featureModelFields;
type Catalog = { models?: string[]; error?: string };
type Feedback = { text: string; failed?: boolean; success?: boolean };

export function useModelCatalog(visit: string | null) {
  const [result, setResult] = useState<{ visit: string; catalog: Catalog }>();
  const pending = useRef<{ visit: string; response: Promise<Catalog> }>(null);
  useEffect(() => {
    if (visit === null) {
      pending.current = null;
      setResult(undefined);
      return;
    }
    let current = true;
    if (pending.current?.visit !== visit) {
      const response = request<{ models: string[] }>('settings/models').catch((error) => ({
        error: error instanceof Error ? error.message : tr('暂未读取到 Codex 模型目录。'),
      }));
      pending.current = { visit, response };
    }
    void pending.current.response.then((catalog) => {
      if (current) setResult({ visit, catalog });
    });
    return () => {
      current = false;
    };
  }, [visit]);
  return visit === result?.visit ? result.catalog : undefined;
}

export function ModelSettings({
  editor,
  feature,
  catalog,
}: {
  editor: SettingsEditor;
  feature: ModelFeature;
  catalog?: Catalog;
}) {
  useLocale();
  const { form, saved, change, save, remoteChanged } = editor;
  const field = featureModelFields[feature];
  const selection = form?.[field];
  const selectionChanged = selection !== saved?.[field];
  const [busy, setBusy] = useState<'saving' | 'test' | null>(null);
  const [feedback, setFeedback] = useState<Feedback | null>(null);
  const inFlight = useRef(false);
  const latest = useRef(editor);
  latest.current = editor;
  useEffect(() => {
    setFeedback(null);
  }, [selection, remoteChanged]);
  if (!form || !saved) return null;

  const fieldId = feature + '-codex-model';
  const feedbackId = fieldId + '-feedback';
  async function test() {
    if (inFlight.current || !saved || remoteChanged || selection == null) return;
    inFlight.current = true;
    setFeedback(null);
    let phase: 'saving' | 'test' = selectionChanged || editor.saving ? 'saving' : 'test';
    setBusy(phase);
    const start = performance.now();
    let result: Feedback | null = null;
    try {
      const tested = phase === 'saving' ? await save() : saved;
      if (tested?.[field] !== selection || latest.current.form?.[field] !== selection) {
        result = { text: tr('配置已更改，请重新测试。') };
        return;
      }
      phase = 'test';
      setBusy(phase);
      const response = await request<{ generationAttempted: boolean }>('settings/test', {
        feature,
        expectedRevision: tested.configurationRevision,
      });
      result =
        response.generationAttempted === true
          ? {
              success: true,
              text: tr('连接成功 · {{duration}} 秒', {
                duration: ((performance.now() - start) / 1000).toFixed(1),
              }),
            }
          : { failed: true, text: tr('测试未完成，请重新验证模型连接。') };
    } catch (error) {
      if (phase === 'test')
        result = {
          failed: true,
          text: error instanceof Error ? error.message : tr('测试未完成，请重新验证模型连接。'),
        };
    } finally {
      inFlight.current = false;
      setBusy(null);
      setFeedback(
        latest.current.remoteChanged || latest.current.form?.[field] !== selection
          ? { text: tr('配置已更改，请重新测试。') }
          : result,
      );
    }
  }
  const message =
    feedback?.text ||
    (selection === null ? tr('旧自定义 API 已停用。请在此功能的设置中明确选择 Codex 模型。') : '');
  const buttonText =
    busy === 'saving'
      ? tr('正在保存…')
      : busy
        ? tr('正在测试…')
        : selectionChanged
          ? tr('保存并测试')
          : feedback?.success
            ? tr('连接成功')
            : feedback?.failed
              ? tr('重新测试')
              : tr('测试连接');
  return (
    <>
      <Field id={fieldId} label={tr('模型')}>
        <NativeSelect
          id={fieldId}
          controlWidth="medium"
          value={selection == null ? 'pending' : 'model:' + selection}
          disabled={remoteChanged}
          aria-busy={!catalog}
          onChange={(event) => change(field, event.target.value.slice('model:'.length))}
        >
          {selection == null && (
            <option value="pending" disabled>
              {tr('请选择 Codex 模型')}
            </option>
          )}
          <option value="model:">{tr('跟随当前 Codex 会话')}</option>
          {selection && !catalog?.models?.includes(selection) && (
            <option value={'model:' + selection} disabled>
              {selection}
            </option>
          )}
          {catalog?.models?.map((id) => (
            <option key={id} value={'model:' + id}>
              {id}
            </option>
          ))}
        </NativeSelect>
      </Field>
      <div className="settings-actions settings-model-actions">
        <Button
          type="button"
          variant="outline"
          disabled={!!busy || remoteChanged || selection == null}
          onClick={() => void test()}
          className="settings-connection-test"
          data-connection-state={
            busy ? 'pending' : feedback?.success ? 'success' : feedback?.failed ? 'error' : 'idle'
          }
          aria-busy={!!busy}
          aria-describedby={message && !busy ? feedbackId : undefined}
        >
          <ActionIcon
            name="connection"
            retainSuccess
            state={busy ? 'pending' : feedback?.success ? 'success' : 'idle'}
          />
          <ActionLabel
            labels={[
              tr('正在保存…'),
              tr('正在测试…'),
              tr('保存并测试'),
              tr('测试连接'),
              tr('连接成功'),
              tr('重新测试'),
            ]}
            text={buttonText}
          />
        </Button>
      </div>
      {catalog?.error && (
        <p className="settings-feedback settings-error" role="alert">
          {catalog.error}
        </p>
      )}
      {message && !busy && (
        <NearbyFeedback>
          <p
            id={feedbackId}
            className={'settings-feedback text-right' + (feedback?.failed ? ' settings-error' : '')}
            role={feedback?.failed ? 'alert' : 'status'}
          >
            {message}
          </p>
        </NearbyFeedback>
      )}
    </>
  );
}
