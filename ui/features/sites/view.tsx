/* [INPUT]: Saved folders/websites and an owner-guarded open callback.
 * [OUTPUT]: Folder and website entries with scoped search and launch feedback.
 * [POS]: Clicks navigate the host browser; no model invocation or note context injection.
 * [PROTOCOL]: 变更时更新此头部，然后检查 AGENTS.md。 */
import { useRef, useState } from 'react';
import { sitesStyles } from './styles';
import { FloatingFeedback } from '../../shared/floating-feedback';
import { Icon } from '../../shared/icons/react';
import { tr } from '../../shared/i18n.js';
import { useLocale } from '../../shared/use-locale';
import type { Reading } from '../../shared/features';
import type { SiteState } from '../../shared/web-library';

const busyReasons = [
  '功能正在交接，请稍后重试',
  '浏览器正在打开网页，请稍后重试',
  '聊天正在切换，请稍后重试。',
  '网站入口尚未就绪，请稍后重试',
  '本地阅读器尚未就绪',
];
const cancelled = ['已取消打开网页。', '设置打开已取消。', '聊天正在切换，旧操作已取消。'];
const invalidUrl = '网址无效，请在阅读与网页设置中修改。';
const checkTab = '未能确认网页已打开，请查看 ChatGPT 的浏览器标签。';
const returnToChat = '请回到当前聊天重新打开。';
const removed = '入口已移除。请在「阅读与网页」设置中重新添加。';
const recovery = [
  [invalidUrl, invalidUrl],
  ['网站地址无效', invalidUrl],
  ['请输入完整的 HTTP 或 HTTPS 地址', invalidUrl],
  ['网站仅支持无用户名和密码的 HTTP 或 HTTPS 地址', invalidUrl],
  ['网站已被移除，请刷新后重试', removed],
  ['笔记文件夹已移除，请从 Palboo 重新打开', removed],
  ['请从当前聊天重新打开网页。', returnToChat],
  ['当前窗口不可见，请返回后重试。', returnToChat],
  [
    'ChatGPT 尚未连接，无法在应用内打开网页',
    '无法连接 Codex。请在「设置 → 系统 → Codex 连接」查看状态。',
  ],
  ['阅读与网页功能已停用', '请先在设置页开启阅读与网页'],
  ['未找到宿主的新标签页入口，请展开标签栏后重试。', '请展开 ChatGPT 标签栏后重试。'],
  ['未确认地址已提交，请检查浏览器标签。', checkTab],
  [checkTab, checkTab],
];
const matchesMessage = (message: string, key: string) => message === key || message === tr(key);

function siteHost(url: string) {
  try {
    return new URL(url).hostname;
  } catch {
    return '';
  }
}

export function SitesView({
  state,
  disabled = false,
  showFolderHint = true,
  hasNotice = false,
  reading,
  open,
}: {
  state: SiteState | null;
  disabled?: boolean;
  showFolderHint?: boolean;
  hasNotice?: boolean;
  reading?: Reading;
  open: (id: string) => Promise<unknown>;
}) {
  useLocale();
  const [search, setSearch] = useState(reading?.siteSearch || '');
  const [busy, setBusy] = useState('');
  const pending = useRef(false);
  const [feedback, setFeedback] = useState<{ id: string; key: string; blocked: boolean } | null>(
    null,
  );
  const folders = state?.folders ?? (state?.configured ? [{ id: '', name: 'Obsidian' }] : []);
  const entries = [
    ...folders.map((folder) => ({
      id: folder.id ? `folder:${folder.id}` : 'obsidian',
      name: folder.name,
      url: '',
      local: true,
    })),
    ...(state?.sites || []).map((site) => ({ ...site, local: false })),
  ];
  const query = search.trim().toLocaleLowerCase();
  const visible = entries.filter((site) =>
    `${site.name} ${site.url}`.toLocaleLowerCase().includes(query),
  );
  async function launch(id: string) {
    if (disabled || pending.current) return;
    pending.current = true;
    setBusy(id);
    setFeedback(null);
    try {
      await open(id);
    } catch (e) {
      if ((e as Error)?.name === 'AbortError') return;
      const message = (e as Error)?.message || '';
      if (cancelled.some((key) => matchesMessage(message, key))) return;
      const blocked = busyReasons.some((key) => matchesMessage(message, key));
      const key = blocked
        ? '暂时无法打开，请稍后重试。'
        : recovery.find(([reason]) => matchesMessage(message, reason))?.[1] || '未能打开，请重试。';
      setFeedback({ id, key, blocked });
    } finally {
      pending.current = false;
      setBusy('');
    }
  }
  return (
    <div className="sites-view">
      <style>{sitesStyles}</style>
      {(entries.length > 6 || !!search) && (
        <input
          type="search"
          aria-label={tr('搜索笔记与网页')}
          placeholder={tr('搜索笔记与网页')}
          value={search}
          onChange={(e) => {
            setSearch(e.target.value);
            setFeedback(null);
            if (reading) reading.siteSearch = e.target.value;
          }}
        />
      )}
      {visible.length > 0 && (
        <ul>
          {visible.map((site) => (
            <li key={site.id}>
              <button
                aria-disabled={disabled || !!busy}
                onClick={() => void launch(site.id)}
                title={site.local ? tr('本地笔记') : siteHost(site.url)}
                aria-busy={busy === site.id}
              >
                <Icon name={site.local ? 'reader-folder' : 'feature-sites'} />
                <span className="sites-name">{site.name}</span>
              </button>
              {!disabled && !hasNotice && feedback?.id === site.id && (
                <FloatingFeedback noticeKey={feedback.key} onDismiss={() => setFeedback(null)}>
                  <p role={feedback.blocked ? 'status' : 'alert'}>{tr(feedback.key)}</p>
                </FloatingFeedback>
              )}
            </li>
          ))}
        </ul>
      )}
      {!disabled &&
        !hasNotice &&
        !visible.length &&
        (!state ? (
          <p role="status">{tr('正在读取笔记与网页…')}</p>
        ) : query ? (
          <p role="status">{tr('没有匹配项')}</p>
        ) : showFolderHint ? (
          <p role="status">{tr('在阅读与网页设置中添加笔记文件夹或网站')}</p>
        ) : null)}
    </div>
  );
}
