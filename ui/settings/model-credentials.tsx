import { useLocale } from '../shared/use-locale';
import { tr } from '../shared/i18n.js';
/* [INPUT]: Shared credential draft, saved-key metadata and revision-checked deletion queue.
 * [OUTPUT]: Shared API/Jev configured/replacement fields and explicitly confirmed, revision-checked deletion.
 * [POS]: Settings presentation; never reads stored secret values or stages deletion in autosave drafts.
 * [PROTOCOL]: Keep settings/AGENTS.md in sync. */
import { useEffect, useRef, useState } from 'react';
import { Button, IconButton } from './components/ui/button';
import { Input } from './components/ui/input';
import { Field } from './settings-controls';
import { Icon } from '../shared/icons/react';
import { ConfirmationButton } from './settings-confirmation';
import type { SettingsEditor } from './use-settings-form';

type KeyProps = { editor: SettingsEditor; busy: boolean; kind?: 'api' | 'jev' };
export function ModelApiKey({ editor, busy, kind = 'api' }: KeyProps) {
  useLocale();
  const { saved } = editor;
  const jev = kind === 'jev';
  const apiKey = jev ? editor.jevApiKey : editor.apiKey;
  const setApiKey = jev ? editor.setJevApiKey : editor.setApiKey;
  const setClearKey = jev ? editor.setClearJevKey : editor.setClearKey;
  const stored = jev ? saved?.storedJevApiKey : saved?.storedApiKey;
  const configured = jev
    ? saved?.jevKeyConfigured
    : saved?.provider === 'api' && saved.apiKeyConfigured;
  const id = jev ? 'jev-key' : 'api-key';
  const [editing, setEditing] = useState(false);
  const [visible, setVisible] = useState(false);
  const input = useRef<HTMLInputElement>(null);
  const savedRevision = useRef(saved?.configurationRevision);
  useEffect(() => {
    if (!apiKey) setVisible(false);
    if (savedRevision.current !== saved?.configurationRevision && stored && !apiKey)
      setEditing(false);
    savedRevision.current = saved?.configurationRevision;
  }, [saved, apiKey, stored]);
  useEffect(() => {
    if (editing) input.current?.focus();
  }, [editing]);
  const showInput = !stored || editing || !!apiKey;
  return (
    <Field
      id={id}
      label={jev ? tr('Jev API 密钥') : tr('API 密钥')}
      hint={
        !stored && configured ? tr('当前使用后台环境变量中的密钥；此处填写仅作为备用。') : undefined
      }
    >
      {!showInput ? (
        <div
          className={
            jev ? 'flex min-h-[38px] items-center justify-between gap-3' : 'settings-credential-row'
          }
        >
          <span role="status">{tr('密钥已配置')}</span>
          <Button
            id={id}
            aria-label={jev ? tr('更换 Jev 密钥') : tr('更换密钥')}
            type="button"
            variant="outline"
            data-settings-navigation
            disabled={busy || editor.saving || editor.remoteChanged}
            onClick={() => setEditing(true)}
          >
            {tr('更换密钥')}
          </Button>
        </div>
      ) : (
        <div className={jev ? 'flex items-center gap-2' : 'settings-credential-edit'}>
          <div
            className={`relative flex min-w-0 items-center ${jev ? 'flex-1' : 'flex-[1_1_180px]'}`}
          >
            <Input
              ref={input}
              id={id}
              type={visible ? 'text' : 'password'}
              value={apiKey}
              className={apiKey ? 'pr-[43px]' : undefined}
              onChange={(event) => {
                setApiKey(event.target.value);
                setClearKey(false, false);
              }}
              placeholder={stored ? tr('输入新密钥，留空保留原密钥') : tr('输入 API 密钥')}
              disabled={busy}
              autoComplete="off"
              spellCheck={false}
            />
            {!!apiKey && (
              <IconButton
                className="absolute right-1"
                data-settings-navigation
                aria-label={visible ? tr('隐藏新密钥') : tr('显示新密钥')}
                onClick={() => setVisible(!visible)}
              >
                <Icon name={visible ? 'eye-off' : 'eye'} />
              </IconButton>
            )}
          </div>
          {stored && (
            <Button
              type="button"
              variant="ghost"
              data-settings-navigation
              disabled={busy || editor.saving}
              onClick={() => {
                setApiKey('');
                setClearKey(false, false);
                setVisible(false);
                setEditing(false);
              }}
            >
              {tr('取消更换')}
            </Button>
          )}
        </div>
      )}
    </Field>
  );
}

export function DeleteModelApiKey({ editor, busy, kind = 'api' }: KeyProps) {
  useLocale();
  const jev = kind === 'jev';
  const stored = jev ? editor.saved?.storedJevApiKey : editor.saved?.storedApiKey;
  const draft = jev ? editor.jevApiKey : editor.apiKey;
  const revision = editor.saved?.configurationRevision;
  if (!stored || revision === undefined) return null;
  const control = (
    <ConfirmationButton
      variant={jev ? 'outline' : 'ghost'}
      disabled={busy || editor.saving || editor.remoteChanged}
      confirmDisabled={!!draft}
      revision={revision}
      title={jev ? tr('删除已保存的 Jev 密钥？') : tr('删除已保存的 API 密钥？')}
      description={
        draft
          ? tr('请先保存或取消新密钥，再删除已保存的密钥。')
          : tr('删除后可能无法{{value1}}，需要重新填写密钥。此操作不会修改环境变量。', {
              value1: jev ? tr('使用智能挑选') : tr('调用模型'),
            })
      }
      confirmLabel={tr('确认删除')}
      onConfirm={() => editor.removeApiKey(revision, kind)}
    >
      {jev ? tr('删除已保存的 Jev 密钥') : tr('删除已保存的密钥')}
    </ConfirmationButton>
  );
  return jev ? (
    control
  ) : (
    <div className="settings-actions settings-credential-delete">{control}</div>
  );
}
