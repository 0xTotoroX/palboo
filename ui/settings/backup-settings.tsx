/* [INPUT]: Authenticated local backup API, current settings draft state and native file input.
 * [OUTPUT]: 页内备份操作、iCloud 状态、紧凑文件选择与按文件展开的恢复表单。
 * [POS]: Settings-only transfer controls; manual restore and optional daily iCloud Drive exports.
 * [PROTOCOL]: 变更时更新此头部，然后检查 AGENTS.md。 */
import { useEffect, useRef, useState } from 'react';
import { tr } from '../shared/i18n.js';
import { useLocale } from '../shared/use-locale';
import { request } from './api';
import { Button } from './components/ui/button';
import { Card, ControlGroup } from './components/ui/card';
import { Input } from './components/ui/input';
import { NativeSelect } from './components/ui/native-select';
import { Field, Feedback, Toggle } from './settings-controls';
import { SettingsCollapse } from './settings-collapse';
import { SettingsDisclosure } from './settings-disclosure';
import { Icon } from '../shared/icons/react';
import { SettingsDetail, showSettingsDetail, closeSettingsDetails } from './settings-detail';

type Target = { id: string; label: string; path: string; version: string | null; current: boolean };
type CloudStatus = {
  enabled?: boolean;
  revision?: number;
  folder?: string;
  lastSuccess?: number | null;
  error?: string | null;
};
type Status = {
  icloud?: CloudStatus;
  targets: Target[];
  sections: { id: string; label: string; default: boolean }[];
  canUndo: boolean;
  last?: { previewId: string; ok: boolean; id?: string; message?: string };
};
type Preview = {
  previewId: string;
  sections: string[];
  target: Target;
  restart: boolean;
  changes: { file: string; fields: string[]; secret: boolean; removed: boolean }[];
  available?: string[];
};
const fileLabels: Record<string, string> = {
  'config.json': '功能与模型服务',
  'panel.json': '外观与字体',
  'features.json': '布局与预设',
  'surfaces.json': '贴边与材质',
  'model-control.json': '模型分组与预设',
  'web-library.json': '阅读与网页',
  'tasks.json': '任务清单',
  'terminology-settings.json': '术语设置',
  'terminology-store.json': '术语与导入记录',
  'terminology-library.json': '基础术语',
  'terminology-manual.json': '个人术语',
  'secrets.json': 'API 密钥',
  'reader-preferences.json': '阅读器布局',
};
function targetLabel(label: string) {
  return label.startsWith('开发版 · ')
    ? tr('开发版 · {{name}}', { name: label.slice(6) })
    : tr(label);
}
function toBase64(bytes: Uint8Array) {
  let text = '';
  for (let i = 0; i < bytes.length; i += 32768)
    text += String.fromCharCode(...bytes.subarray(i, i + 32768));
  return btoa(text);
}
export function BackupSettings({
  advanced = true,
  active,
  live,
  dirty,
}: {
  advanced?: boolean;
  active: boolean;
  live: boolean;
  dirty: boolean;
}) {
  const locale = useLocale();
  const local = (zh: string, en: string) => (locale === 'en' ? en : zh);
  const [status, setStatus] = useState<Status | null>(null);
  const [busy, setBusy] = useState('');
  const [message, setMessage] = useState('');
  const [error, setError] = useState('');
  const [data, setData] = useState(false);
  const [secrets, setSecrets] = useState(false);
  const [encrypt, setEncrypt] = useState(false);
  const [password, setPassword] = useState('');
  const [importPassword, setImportPassword] = useState('');
  const [file, setFile] = useState<File | null>(null);
  const [encryptedFile, setEncryptedFile] = useState(false);
  const [readingFile, setReadingFile] = useState(false);
  useEffect(() => {
    if (!file) return;
    let canceled = false;
    void file
      .slice(0, 19)
      .text()
      .then((prefix) => {
        if (!canceled) setEncryptedFile(prefix.startsWith('age-encryption.org/'));
      })
      .catch(() => {
        if (!canceled) setEncryptedFile(file.name.toLowerCase().endsWith('.age'));
      })
      .finally(() => {
        if (!canceled) setReadingFile(false);
      });
    return () => {
      canceled = true;
    };
  }, [file]);
  const [source, setSource] = useState('current');
  const [restoreTarget, setRestoreTarget] = useState('current');
  const [copyTarget, setCopyTarget] = useState('current');
  const [restoreSelection, setRestoreSelection] = useState<string[] | null>(null);
  const [copySelection, setCopySelection] = useState<string[] | null>(null);
  const restoreSections = advanced
    ? restoreSelection || []
    : (status?.sections || []).filter(({ default: included }) => included).map(({ id }) => id);
  const copySections = copySelection || [];
  const reviewOpener = useRef('backup-preview-restore');
  const targets = status?.targets || [];
  const multipleTargets = targets.length > 1;
  const [preview, setPreview] = useState<Preview | null>(null);
  const previewMode = useRef(advanced);
  previewMode.current = advanced;
  useEffect(() => {
    setPreview(null);
  }, [advanced]);
  useEffect(() => {
    if (!active) {
      if (preview) setPreview(null);
      return;
    }
    const element = document.getElementById('backup-review');
    if (preview && element) showSettingsDetail(element);
  }, [active, preview]);
  const mounted = useRef(true);
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);
  useEffect(() => {
    if (!active || !live) return;
    const controller = new AbortController();
    void request<Status>('backup', { op: 'status' }, controller.signal)
      .then((next) => {
        if (controller.signal.aborted) return;
        setStatus(next);
        const defaults = next.sections.filter((item) => item.default).map((item) => item.id);
        setRestoreSelection((current) => current ?? defaults);
        setCopySelection((current) => current ?? defaults);
        const validTarget = (id: string) =>
          next.targets.some((item) => item.id === id) ? id : 'current';
        setRestoreTarget(validTarget);
        setCopyTarget(validTarget);
        setSource(validTarget);
      })
      .catch((e) => {
        if (!controller.signal.aborted) setError(e.message);
      });
    return () => {
      controller.abort();
    };
  }, [active, live]);
  const cloud = status?.icloud;
  const cloudFolder = cloud?.folder;
  const cloudFolderName = cloudFolder?.split('/').filter(Boolean).at(-1);
  const chooseFile = local('选择文件', 'Choose file');
  const pendingCloud = cloud?.enabled && !cloud.lastSuccess && !cloud.error;
  useEffect(() => {
    if (!active || !live || !cloud?.enabled) return;
    let canceled = false;
    let timer: number;
    async function refresh() {
      if (!document.hidden) {
        try {
          const next = await request<CloudStatus>('backup', { op: 'icloudStatus' });
          if (!canceled)
            setStatus((s) =>
              s && (next.revision ?? 0) >= (s.icloud?.revision ?? 0) ? { ...s, icloud: next } : s,
            );
        } catch {
          // The service can be briefly unavailable during an explicitly confirmed restore.
        }
      }
      if (!canceled) timer = window.setTimeout(refresh, pendingCloud ? 1500 : 30000);
    }
    timer = window.setTimeout(refresh, pendingCloud ? 500 : 30000);
    return () => {
      canceled = true;
      window.clearTimeout(timer);
    };
  }, [active, live, cloud?.enabled, pendingCloud]);
  async function configureCloud(enabled: boolean) {
    try {
      const next = await request<CloudStatus>('backup', {
        op: 'icloudConfigure',
        enabled,
        expectedRevision: cloud?.revision,
      });
      setStatus((s) => s && { ...s, icloud: next });
    } catch (e) {
      const next = await request<CloudStatus>('backup', { op: 'icloudStatus' }).catch(() => null);
      if (next) setStatus((s) => s && { ...s, icloud: next });
      throw e;
    }
  }
  const cloudErrors: Record<string, string> = {
    folderUnavailable: local(
      'iCloud 云盘目录不可用。请在访达中检查 iCloud 云盘，Palboo 会自动重试。',
      'iCloud Drive is unavailable. Check iCloud Drive in Finder. Palboo will retry.',
    ),
    snapshotFailed: local(
      '暂时无法读取设置，稍后会自动重试。',
      'Settings could not be read. Palboo will retry.',
    ),
    checkpointFailed: local(
      '无法读取或保存本机备份记录。',
      'The local backup record could not be read or saved.',
    ),
    writeFailed: local(
      '文件未能保存到 iCloud 云盘，请检查空间和写入权限。',
      'Could not save the file to iCloud Drive. Check storage and write access.',
    ),
  };
  const blocked = !live || !!busy || dirty;
  function invalidate() {
    setPreview(null);
    setError('');
    setMessage('');
  }
  async function run(op: string, action: () => Promise<void>) {
    if (blocked) return;
    setBusy(op);
    setError('');
    setMessage('');
    try {
      await action();
    } catch (e) {
      if (mounted.current) setError((e as Error).message);
    } finally {
      if (mounted.current) setBusy('');
    }
  }
  async function exportFile() {
    const result = await request<{ data: string; filename: string }>('backup', {
      op: 'export',
      includeData: advanced && data,
      includeSecrets: advanced && secrets,
      password: advanced && (encrypt || secrets) ? password : '',
    });
    const blob = new Blob([Uint8Array.from(atob(result.data), (c) => c.charCodeAt(0))], {
      type: 'application/octet-stream',
    });
    const url = URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.href = url;
    link.download = result.filename;
    document.body.append(link);
    link.click();
    link.remove();
    window.setTimeout(() => URL.revokeObjectURL(url), 30000);
    setPassword('');
    setMessage(tr('备份已生成，请保存下载文件。'));
  }
  async function inspect(copy = false) {
    const selected = copy ? copySections : restoreSections;
    let encoded: string | undefined;
    if (!copy) {
      if (!file) throw Error(tr('请选择备份文件'));
      if (file.size > 128 * 1024 * 1024) throw Error(tr('备份超过 128 MB'));
      encoded = toBase64(new Uint8Array(await file.arrayBuffer()));
    }
    const next = await request<Preview>('backup', {
      op: copy ? 'copy' : 'preview',
      data: encoded,
      password: copy || !encryptedFile ? undefined : importPassword,
      source: copy ? source : undefined,
      target: advanced && multipleTargets ? (copy ? copyTarget : restoreTarget) : 'current',
      sections: selected,
      includeData: selected.includes('data'),
      includeSecrets: selected.includes('secrets'),
    });
    if (previewMode.current !== advanced) return;
    reviewOpener.current = copy ? 'backup-preview-copy' : 'backup-preview-restore';
    setPreview(next);
    setImportPassword('');
  }
  async function apply() {
    if (!preview || dirty) return;
    const result = await request<{ restarting: boolean; remotePending?: boolean }>('backup', {
      op: 'apply',
      previewId: preview.previewId,
      confirm: true,
    });
    setPreview(null);
    closeSettingsDetails();
    if (result.restarting || result.remotePending) {
      setMessage(tr('正在重新载入 Palboo…'));
      const until = Date.now() + 30000;
      while (Date.now() < until && mounted.current) {
        await new Promise((resolve) => window.setTimeout(resolve, 500));
        try {
          const next = await request<Status>('backup', { op: 'status' });
          if (next.last?.previewId === preview.previewId && next.last.ok === false)
            throw Error(next.last.message);
          if (next.last?.previewId === preview.previewId && next.last.ok) {
            setStatus(next);
            setMessage(
              tr(
                result.restarting
                  ? '配置已恢复，Palboo 已重新就绪。'
                  : '配置已复制，目标环境已重新就绪。',
              ),
            );
            return;
          }
        } catch (e) {
          if (
            (e as Error).message &&
            !(e as Error).message.includes('恢复配置') &&
            !(e as Error).message.includes('fetch')
          ) {
            const next = await request<Status>('backup', { op: 'status' }).catch(() => null);
            if (next?.last?.previewId === preview.previewId && next.last.ok === false)
              throw Error(next.last.message);
          }
        }
      }
      throw Error(tr('恢复结果尚未确认，请重新打开设置页查看。'));
    }
    setMessage(tr('配置已应用；目标下次启动时生效。'));
    setStatus(await request<Status>('backup', { op: 'status' }));
  }
  const passwordVisible = advanced && (encrypt || secrets);
  const scopeFields = (selected: string[], setSelection: typeof setRestoreSelection) => (
    <div className="settings-backup-sections" role="group" aria-label={tr('恢复范围')}>
      {status?.sections.map((item) => (
        <label key={item.id}>
          <input
            type="checkbox"
            checked={selected.includes(item.id)}
            disabled={blocked}
            onChange={(event) => {
              const checked = event.target.checked;
              setSelection((items) =>
                checked
                  ? [...(items || []), item.id]
                  : (items || []).filter((id) => id !== item.id),
              );
              invalidate();
            }}
          />
          <span>{targetLabel(item.label)}</span>
        </label>
      ))}
    </div>
  );
  const targetField = (id: string, target: string, setTarget: (id: string) => void) =>
    multipleTargets && (
      <Field id={id} label={tr('目标环境')}>
        <NativeSelect
          id={id}
          value={target}
          disabled={blocked}
          onChange={(event) => {
            setTarget(event.target.value);
            invalidate();
          }}
        >
          {targets.map((item) => (
            <option key={item.id} value={item.id}>
              {targetLabel(item.label)}
            </option>
          ))}
        </NativeSelect>
      </Field>
    );
  const undo = (opener: string, environment: string) =>
    void run('undo', async () => {
      const value = await request<Preview>('backup', { op: 'undo', target: environment });
      reviewOpener.current = opener;
      setPreview(value);
    });
  return (
    <Card
      id="settings-backup"
      aria-labelledby="settings-backup-title"
      data-settings-page="general"
      tabIndex={-1}
      hidden={!active}
    >
      <h2 id="settings-backup-title">{tr('备份与恢复')}</h2>
      <Feedback text={error} failed />
      {!error &&
        (dirty ? (
          <p className="settings-description" role="status">
            {tr('请先保存或还原当前设置，再备份或恢复。')}
          </p>
        ) : (
          <Feedback text={message} />
        ))}
      <ControlGroup>
        <Card
          id="backup-export"
          className="settings-backup-entry"
          aria-labelledby="backup-export-title"
        >
          <div className="settings-row">
            <span className="settings-row-label" id="backup-export-title">
              {local('本地备份', 'Local backup')}
            </span>
            <div className="settings-actions">
              <Button
                type="button"
                variant="outline"
                aria-label={tr('导出备份')}
                disabled={blocked || (passwordVisible && password.length < 10)}
                onClick={() => void run('export', exportFile)}
              >
                {busy === 'export' ? tr('正在导出…') : local('导出', 'Export')}
              </Button>
              <div className="settings-backup-file-button">
                <input
                  id="backup-file"
                  type="file"
                  aria-label={chooseFile}
                  accept=".palboo,.age"
                  disabled={blocked}
                  onChange={(event) => {
                    const next = event.target.files?.[0] || null;
                    setFile(next);
                    setReadingFile(!!next);
                    setEncryptedFile(false);
                    setImportPassword('');
                    invalidate();
                  }}
                />
                <Button asChild variant="outline">
                  <span aria-hidden="true">{local('恢复', 'Restore')}</span>
                </Button>
              </div>
            </div>
          </div>
          <SettingsDisclosure
            id="backup-export-options"
            hidden={!advanced}
            data-settings-advanced-only
            className="settings-disclosure"
            initiallyOpen={false}
          >
            <summary>
              <span>
                <span className="settings-disclosure-title">{tr('备份内容选项')}</span>
                <span className="settings-disclosure-summary">{tr('任务数据、密钥与加密')}</span>
              </span>
              <Icon name="chevron-right" />
            </summary>
            <div className="settings-disclosure-content">
              <Toggle
                label={tr('包含任务与术语数据')}
                checked={data}
                disabled={blocked}
                onChange={setData}
              />
              <Toggle
                label={tr('包含 API 密钥')}
                checked={secrets}
                disabled={blocked}
                onChange={setSecrets}
              />
              <SettingsCollapse open={!secrets} unmountOnExit>
                <Toggle
                  label={tr('加密备份')}
                  checked={encrypt}
                  disabled={blocked}
                  onChange={setEncrypt}
                />
              </SettingsCollapse>
              <SettingsCollapse open={passwordVisible}>
                <Field id="backup-password" label={tr('备份密码')}>
                  <Input
                    id="backup-password"
                    type="password"
                    autoComplete="new-password"
                    placeholder={tr('密码至少 10 个字符')}
                    value={password}
                    disabled={blocked || !passwordVisible}
                    onChange={(event) => setPassword(event.target.value)}
                  />
                </Field>
              </SettingsCollapse>
            </div>
          </SettingsDisclosure>
        </Card>
        <Card
          id="backup-restore"
          hidden={!file && !status?.canUndo}
          className="settings-backup-entry"
          aria-label={tr('从文件恢复')}
          tabIndex={-1}
        >
          <SettingsCollapse open={!!file} unmountOnExit>
            {advanced && targetField('backup-target', restoreTarget, setRestoreTarget)}
            <SettingsCollapse open={encryptedFile} unmountOnExit>
              <Field id="backup-import-password" label={tr('备份密码')}>
                <Input
                  id="backup-import-password"
                  type="password"
                  autoComplete="off"
                  value={importPassword}
                  disabled={blocked}
                  onChange={(event) => {
                    setImportPassword(event.target.value);
                    invalidate();
                  }}
                />
              </Field>
            </SettingsCollapse>
            {advanced && scopeFields(restoreSections, setRestoreSelection)}
          </SettingsCollapse>
          {(!!file || status?.canUndo) && (
            <div className="settings-actions">
              {file && (
                <span className="settings-backup-file-name" title={file.name} dir="auto">
                  {file.name}
                </span>
              )}
              {status?.canUndo && (
                <Button
                  id="backup-undo"
                  variant="ghost"
                  disabled={blocked}
                  onClick={() => undo('backup-undo', 'current')}
                >
                  {tr('撤销上次恢复')}
                </Button>
              )}
              {file && (
                <Button
                  id="backup-preview-restore"
                  variant="outline"
                  disabled={
                    blocked ||
                    readingFile ||
                    !restoreSections.length ||
                    (encryptedFile && !importPassword)
                  }
                  onClick={() => void run('preview', () => inspect())}
                >
                  {tr('预览恢复')}
                </Button>
              )}
            </div>
          )}
        </Card>
        <div className="settings-backup-entry">
          <Toggle
            id="backup-icloud"
            label={local('iCloud 自动备份', 'iCloud automatic backup')}
            checked={cloud?.enabled === true}
            disabled={blocked || cloud?.revision === undefined}
            onChange={(value) => void run('icloud', () => configureCloud(value))}
          />
          {cloud?.error && (
            <p role="alert" className="settings-error">
              {cloudErrors[cloud.error] ||
                local('无法完成自动备份。', 'Automatic backup could not finish.')}
            </p>
          )}
          {advanced && cloud?.enabled && (
            <p className="settings-description">
              {local(
                '开启时首次备份，以后每天最多保存一次有变化的设置。仅包含开关、布局等偏好，排除个人内容、网址和密钥。',
                'Saves preferences such as switches and layouts on first use, then at most once a day when they change. Personal content, URLs and keys are excluded.',
              )}
            </p>
          )}
          {(cloud?.enabled || cloud?.lastSuccess) && (
            <dl className="settings-backup-cloud-status">
              <dt>{local('上次成功备份', 'Last successful backup')}</dt>
              <dd>
                {cloud.lastSuccess
                  ? new Date(cloud.lastSuccess * 1000).toLocaleString(locale)
                  : local('尚无成功备份', 'No successful backup yet')}
              </dd>
              {cloudFolder && (
                <>
                  <dt>{local('保存位置', 'Location')}</dt>
                  <dd className="select-text">
                    {advanced
                      ? cloudFolder
                      : [tr('iCloud 云盘'), cloudFolderName].filter(Boolean).join(' / ')}
                  </dd>
                </>
              )}
            </dl>
          )}
        </div>
      </ControlGroup>
      {advanced && multipleTargets && (
        <Card id="backup-copy" aria-labelledby="backup-copy-title" tabIndex={-1}>
          <h3 id="backup-copy-title">{tr('在本机环境间复制')}</h3>
          <div className="settings-control-group">
            <Field id="backup-source" label={tr('复制来源')}>
              <NativeSelect
                id="backup-source"
                value={source}
                disabled={blocked}
                onChange={(event) => {
                  setSource(event.target.value);
                  invalidate();
                }}
              >
                {targets.map((item) => (
                  <option key={item.id} value={item.id}>
                    {targetLabel(item.label)}
                  </option>
                ))}
              </NativeSelect>
            </Field>
            {targetField('backup-copy-target', copyTarget, setCopyTarget)}
            {scopeFields(copySections, setCopySelection)}
            <div className="settings-actions">
              {copyTarget !== 'current' && (
                <Button
                  id="backup-copy-undo"
                  variant="ghost"
                  disabled={blocked}
                  onClick={() => undo('backup-copy-undo', copyTarget)}
                >
                  {tr('撤销上次恢复')}
                </Button>
              )}
              <Button
                id="backup-preview-copy"
                disabled={blocked || source === copyTarget || !copySections.length}
                onClick={() => void run('copy', () => inspect(true))}
              >
                {tr('预览复制')}
              </Button>
            </div>
          </div>
        </Card>
      )}
      <SettingsDetail
        id="backup-review"
        title={tr('确认恢复范围')}
        hidden={!preview}
        hideTrigger
        onClose={() => {
          setPreview(null);
          const opener = document.getElementById(reviewOpener.current);
          const section = opener?.closest<HTMLElement>('.settings-section');
          const focus = opener?.matches(':enabled')
            ? opener
            : section?.querySelector<HTMLElement>('input[type="password"]:enabled') || section;
          focus?.focus({ preventScroll: true });
        }}
      >
        {preview && (
          <>
            <dl>
              <dt>{tr('目标环境')}</dt>
              <dd>{targetLabel(preview.target.label)}</dd>
              <dt>{tr('数据目录')}</dt>
              <dd className="break-all">{preview.target.path}</dd>
            </dl>
            <ul className="settings-backup-changes">
              {preview.changes.map((change) => (
                <li key={change.file}>
                  <span>{tr(fileLabels[change.file] || '导入原件')}</span>
                  <span>
                    {change.secret
                      ? tr('替换密钥')
                      : tr('{{count}} 项变化', { count: Math.max(1, change.fields.length) })}
                  </span>
                </li>
              ))}
            </ul>
            <p>{tr('所选模块将替换目标配置，应用前自动保存恢复点。')}</p>
            {preview.sections?.includes('machine') && (
              <p>{tr('将恢复本机目录与设备设置，包括所选阅读目录的访问范围。')}</p>
            )}
            {preview.sections?.includes('data') && (
              <p>{tr('任务与术语将被替换；提醒事项同步保持暂停，未完成的术语任务需手动重试。')}</p>
            )}
            {preview.restart && (
              <p>{tr('功能窗口将重新载入，请先保存其中的编辑；Codex 保持运行。')}</p>
            )}
            <div className="settings-actions">
              <Button
                disabled={blocked || !preview.changes.length}
                onClick={() => void run('apply', apply)}
              >
                {tr('应用配置')}
              </Button>
            </div>
          </>
        )}
      </SettingsDetail>
    </Card>
  );
}
