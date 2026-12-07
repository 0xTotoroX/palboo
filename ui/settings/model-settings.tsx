import { NearbyFeedback } from './settings-feedback';
import { useLocale } from '../shared/use-locale';
import { tr } from '../shared/i18n.js';
/* [INPUT]: Shared model editor, serialized save queue, saved-connection model API, credential controls and free-text dropdown.
 * [OUTPUT]: 已保存模型摘要与直接可见的连接表单；保留草稿、高级设置二级页，显式连接测试的结果随被测修订核对。
 * [POS]: Settings presentation only; all enabled API-backed features share the configured model.
 * [PROTOCOL]: 变更时更新此头部，然后检查 AGENTS.md。 */
import { SettingsDetail } from './settings-detail';
import { useProviderFieldsMotion } from './settings-motion';
import { SettingsCollapse } from './settings-collapse';
import { useEffect, useRef, useState } from 'react';
import { Button } from './components/ui/button';
import { Input } from './components/ui/input';
import { Card } from './components/ui/card';
import { NativeSelect } from './components/ui/native-select';
import { SuggestionInput } from './components/ui/suggestion-input';
import { Field } from './settings-controls';
import { request, type EditableSettings } from './api';
import type { SettingsEditor } from './use-settings-form';
import { ActionIcon, ActionLabel } from './components/ui/action-feedback';
import { ModelApiKey, DeleteModelApiKey } from './model-credentials';

function testFailure(error: unknown, provider: string) {
  const message = error instanceof Error ? error.message : '';
  if (/HTTP 429|Codex 配额/.test(message)) return tr('请检查模型额度，稍后再测试。');
  if (provider === 'codex') {
    if (message.includes('未找到 Codex CLI')) return tr('请安装 Codex CLI 后再测试。');
    if (message.includes('登录不支持此模型'))
      return tr('请换用当前账号可用的模型，或选择「指定 API」。');
    return tr('请检查 Codex 登录状态和模型名称，再测试连接。');
  }
  if (/HTTP 40[13]|API 密钥/.test(message))
    return tr('请检查 API 密钥和模型访问权限，再测试连接。');
  return tr('请检查 API 地址和模型名称，再测试连接。');
}

export function ModelSettings({
  editor,
  simple,
  advanced = true,
}: {
  editor: SettingsEditor;
  simple?: boolean;
  advanced?: boolean;
}) {
  useLocale();
  const { form, saved, change, dirty, save, remoteChanged, apiKey, clearKey } = editor;
  const fieldsRef = useProviderFieldsMotion(form?.provider);
  const [busy, setBusy] = useState('');
  const [testFeedback, setTestFeedback] = useState<{
    text: string;
    failed?: boolean;
    success?: boolean;
  } | null>(null);
  const [elapsed, setElapsed] = useState(0);
  const testing = useRef(false);
  const latestEditor = useRef(editor);
  latestEditor.current = editor;
  useEffect(() => {
    if (!testing.current) setTestFeedback(null);
  }, [
    form,
    apiKey,
    clearKey,
    editor.jevApiKey,
    editor.clearJevKey,
    remoteChanged,
    saved?.configurationRevision,
  ]);
  useEffect(() => {
    if (!busy) return;
    const start = Date.now();
    setElapsed(0);
    const timer = setInterval(() => setElapsed(Math.floor((Date.now() - start) / 1000)), 1000);
    return () => clearInterval(timer);
  }, [busy]);
  const [catalog, setCatalog] = useState<{
    revision: number;
    models: string[];
    loading: boolean;
    message?: string;
    success?: boolean;
  } | null>(null);
  const modelRequest = useRef(0);
  const connectionDirty =
    !!form &&
    !!saved &&
    (!!apiKey ||
      clearKey ||
      remoteChanged ||
      editor.saving ||
      (['provider', 'protocol', 'baseUrl', 'apiKeyEnv'] as const).some(
        (key) => form[key] !== saved[key],
      ));
  const currentCatalog = catalog?.revision === saved?.configurationRevision ? catalog : null;
  async function readModels() {
    if (!saved || connectionDirty || currentCatalog?.loading) return;
    const requestId = ++modelRequest.current;
    const revision = saved.configurationRevision;
    setCatalog({ revision, models: [], loading: true });
    try {
      const result = await request<{ models: string[] }>('settings/models');
      if (modelRequest.current !== requestId) return;
      setCatalog({
        revision,
        models: result.models,
        success: true,
        loading: false,
        message:
          result.models.length > 0
            ? undefined
            : saved.provider === 'codex'
              ? tr('当前登录未返回候选，可留空沿用当前模型，或直接输入模型 ID。')
              : tr('服务未返回模型列表，可直接输入模型 ID。'),
      });
    } catch {
      if (modelRequest.current !== requestId) return;
      setCatalog({
        revision,
        models: [],
        loading: false,
        message: tr('模型列表暂不可用，请直接输入模型 ID。'),
      });
    }
  }
  async function test() {
    if (testing.current || !saved || remoteChanged) return;
    testing.current = true;
    setTestFeedback(null);
    setElapsed(0);
    let phase = dirty || editor.saving ? 'saving' : 'test';
    setBusy(phase);
    const start = performance.now();
    let revision = saved.configurationRevision;
    let provider = saved.provider;
    let feedback: NonNullable<typeof testFeedback>;
    try {
      const testedSettings = phase === 'saving' ? await save() : saved;
      revision = testedSettings?.configurationRevision ?? revision;
      provider = testedSettings?.provider ?? provider;
      phase = 'test';
      setBusy(phase);
      const result = await request<{ items: unknown[]; generationAttempted: boolean }>(
        'settings/test',
        {},
      );
      const duration = ((performance.now() - start) / 1000).toFixed(1);
      feedback = {
        success: result.generationAttempted !== false,
        text:
          result.generationAttempted === false
            ? tr('测试未完成，请重新验证模型连接。')
            : tr('连接成功 · {{duration}} 秒', { duration }),
      };
    } catch (error) {
      feedback = {
        failed: true,
        // 保存失败由同一表单的保存入口提示。
        text: phase === 'saving' ? '' : testFailure(error, provider),
      };
    } finally {
      testing.current = false;
      setBusy('');
    }
    const current = latestEditor.current;
    if (
      phase === 'test' &&
      (current.dirty || current.saved?.configurationRevision !== revision || current.remoteChanged)
    ) {
      feedback = { text: tr('配置已更改，请重新测试。') };
    }
    setTestFeedback(feedback);
  }
  if (!form || !saved) return null;
  return (
    <>
      <Card tabIndex={-1} id="settings-model" aria-labelledby="model-title">
        <h2 id="model-title">{tr('当前模型')}</h2>
        <div className="settings-model-summary">
          <div className="min-w-0 flex-1">
            <p className="settings-current-model">
              {saved.model || tr(saved.provider === 'codex' ? '沿用当前模型' : '尚未配置模型')}
              <span>{tr(saved.provider === 'codex' ? '现有 Codex 登录' : '指定 API')}</span>
            </p>
            <p className="settings-help">{tr('用于下一步建议和提示词优化等功能。')}</p>
            {!saved.available && (
              <p className="settings-error settings-help">{saved.reason || tr('等待配置')}</p>
            )}
          </div>
          <div className="settings-actions">
            <Button
              type="button"
              variant="outline"
              disabled={!!busy || remoteChanged}
              onClick={() => void test()}
              className="settings-connection-test"
              data-connection-state={
                busy
                  ? 'pending'
                  : testFeedback?.success
                    ? 'success'
                    : testFeedback?.failed
                      ? 'error'
                      : 'idle'
              }
              aria-busy={!!busy}
              aria-describedby={busy || testFeedback?.text ? 'model-test-feedback' : undefined}
            >
              <ActionIcon
                name="connection"
                retainSuccess
                state={busy ? 'pending' : testFeedback?.success ? 'success' : 'idle'}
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
                text={
                  busy === 'saving'
                    ? tr('正在保存…')
                    : busy
                      ? tr('正在测试…')
                      : dirty
                        ? tr('保存并测试')
                        : testFeedback?.success
                          ? tr('连接成功')
                          : testFeedback?.failed
                            ? tr('重新测试')
                            : tr('测试连接')
                }
              />
            </Button>
          </div>
        </div>
        {(busy || testFeedback?.text) && (
          <NearbyFeedback>
            <p
              id="model-test-feedback"
              className={
                testFeedback?.failed
                  ? 'settings-feedback settings-error text-right'
                  : 'settings-feedback text-right'
              }
              role={testFeedback?.failed ? 'alert' : 'status'}
            >
              {busy === 'saving'
                ? tr('正在保存配置，随后测试连接。')
                : busy
                  ? tr('正在测试模型连接…')
                  : testFeedback?.text}
              {busy && (
                <span aria-hidden="true">
                  {tr(' 已等待 ')}
                  {elapsed}
                  {tr(' 秒')}
                </span>
              )}
            </p>
          </NearbyFeedback>
        )}
        <div id="model-edit">
          <div ref={fieldsRef} className="settings-model-editor settings-control-group">
            <div>
              {saved.environmentOverrides.length > 0 && (
                <div className="settings-description mb-4 rounded-[9px] border border-notice-border bg-notice px-[13px] py-[11px] text-notice-foreground [overflow-wrap:anywhere]">
                  {tr('当前进程环境变量优先：')}
                  {saved.environmentOverrides.join('、')}
                  {tr('。修改对应字段后需去掉环境覆盖并重启。')}
                </div>
              )}
              <Field id="provider" label={tr('模型来源')}>
                <NativeSelect
                  id="provider"
                  controlWidth="medium"
                  value={form.provider}
                  onChange={(e) => change('provider', e.target.value as 'codex' | 'api')}
                >
                  <option value="codex">{tr('现有 Codex 登录')}</option>
                  <option value="api">{tr('指定 API')}</option>
                </NativeSelect>
              </Field>
              <SettingsCollapse open={form.provider === 'api'} unmountOnExit lift={0}>
                <Field id="base-url" label={tr('API 地址')}>
                  <Input
                    id="base-url"
                    type="url"
                    value={form.baseUrl}
                    onChange={(e) => change('baseUrl', e.target.value)}
                    placeholder="https://api.openai.com/v1"
                    spellCheck={false}
                  />
                </Field>
                <ModelApiKey editor={editor} busy={!!busy} />
                <DeleteModelApiKey editor={editor} busy={!!busy} />
                <Field id="protocol" label={tr('API 协议')}>
                  <NativeSelect
                    id="protocol"
                    controlWidth="medium"
                    value={form.protocol}
                    onChange={(e) =>
                      change('protocol', e.target.value as EditableSettings['protocol'])
                    }
                  >
                    <option value="responses">OpenAI Responses</option>
                    <option value="chat_completions">Chat Completions</option>
                    <option value="anthropic_messages">Anthropic Messages</option>
                    <option value="auto">{tr('自动识别')}</option>
                  </NativeSelect>
                </Field>
              </SettingsCollapse>
              <Field id="model" label={tr('模型名称')}>
                <SuggestionInput
                  id="model"
                  value={form.model}
                  options={connectionDirty ? [] : currentCatalog?.models || []}
                  onValueChange={(value) => change('model', value)}
                  placeholder={form.provider === 'codex' ? tr('沿用当前模型') : tr('模型 ID')}
                  spellCheck={false}
                  dropdown={{
                    label: tr('选择模型'),
                    onOpen: () => void readModels(),
                    loading: !connectionDirty && currentCatalog?.loading,
                    success: !connectionDirty && currentCatalog?.success,
                    message: connectionDirty
                      ? tr('请先保存连接配置，再读取模型列表；也可直接输入模型 ID。')
                      : currentCatalog?.message,
                  }}
                />
              </Field>
            </div>
          </div>
          <div hidden={!advanced} data-settings-advanced-only>
            <SettingsDetail
              id="settings-limits"
              title={tr('上下文与连接细节')}
              hidden={simple || !advanced}
            >
              <section hidden={form.provider !== 'api'}>
                <h2 className="settings-detail-subtitle">{tr('连接与密钥')}</h2>
                <Field
                  id="api-key-env"
                  label={tr('密钥环境变量名（可选）')}
                  hint={tr(
                    '填变量名，不是密钥。后台读到非空值时优先使用；直接填写 API 密钥可留空。',
                  )}
                >
                  <Input
                    id="api-key-env"
                    value={form.apiKeyEnv}
                    onChange={(e) => change('apiKeyEnv', e.target.value)}
                    placeholder="PALBOO_API_KEY"
                    spellCheck={false}
                  />
                </Field>
              </section>
              <div className="space-y-5">
                <Field id="context-scope" label={tr('输入上下文')}>
                  <NativeSelect
                    id="context-scope"
                    controlWidth="medium"
                    value={form.maxInputChars === 0 ? 'latest' : 'limited'}
                    onChange={(e) =>
                      change('maxInputChars', e.target.value === 'latest' ? 0 : 12000)
                    }
                  >
                    <option value="latest">{tr('最近一次聊天（完整）')}</option>
                    <option value="limited">{tr('自定义字符上限')}</option>
                  </NativeSelect>
                </Field>
                <SettingsCollapse open={form.maxInputChars !== 0} unmountOnExit>
                  <Field id="max-input" label={tr('输入字符上限')}>
                    <Input
                      id="max-input"
                      type="number"
                      min="500"
                      max="32000"
                      step="100"
                      value={form.maxInputChars}
                      onChange={(e) => change('maxInputChars', Number(e.target.value))}
                    />
                  </Field>
                </SettingsCollapse>
                <SettingsCollapse open={form.provider === 'api'} unmountOnExit>
                  <Field id="max-output" label={tr('输出 token 上限')}>
                    <Input
                      id="max-output"
                      type="number"
                      min="128"
                      max="16000"
                      step="1"
                      value={form.maxOutputTokens}
                      onChange={(e) => change('maxOutputTokens', Number(e.target.value))}
                    />
                  </Field>
                </SettingsCollapse>
                <Field id="timeout" label={tr('请求超时（秒）')}>
                  <Input
                    id="timeout"
                    type="number"
                    min="1"
                    max="300"
                    value={form.timeoutMs / 1000}
                    onChange={(e) => change('timeoutMs', Number(e.target.value) * 1000)}
                  />
                </Field>
              </div>
            </SettingsDetail>
          </div>
        </div>
      </Card>
    </>
  );
}
