/* [INPUT]: Saved folders/websites and an owner-guarded open callback.
 * [OUTPUT]: Folder and website entries with a workspace setup hint that previews can omit.
 * [POS]: Clicks navigate the host browser; no model invocation or note context injection.
 * [PROTOCOL]: 变更时更新此头部，然后检查 AGENTS.md。 */
import { useState } from 'react';
import { sitesStyles } from './styles';
import { Icon } from '../../shared/icons/react';
import { tr } from '../../shared/i18n.js';
import { useLocale } from '../../shared/use-locale';
import type { Reading } from '../../shared/features';
import type { SiteState } from '../../shared/web-library';
export function SitesView({
  state,
  disabled = false,
  showFolderHint = true,
  reading,
  open,
}: {
  state: SiteState | null;
  disabled?: boolean;
  showFolderHint?: boolean;
  reading?: Reading;
  open: (id: string) => Promise<unknown>;
}) {
  useLocale();
  const [search, setSearch] = useState(reading?.siteSearch || '');
  const [busy, setBusy] = useState('');
  const [error, setError] = useState('');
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
  async function launch(id: string) {
    if (busy) return;
    setBusy(id);
    setError('');
    try {
      await open(id);
    } catch (e) {
      setError((e as Error).message);
    } finally {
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
            if (reading) reading.siteSearch = e.target.value;
          }}
        />
      )}
      {!state && <p role="status">{tr('正在读取笔记与网页…')}</p>}
      {error && <p role="alert">{tr(error)}</p>}
      <ul>
        {entries
          .filter((site) =>
            `${site.name} ${site.url}`.toLocaleLowerCase().includes(search.toLocaleLowerCase()),
          )
          .map((site) => (
            <li key={site.id}>
              <button
                disabled={disabled || !!busy}
                onClick={() => void launch(site.id)}
                title={site.url || tr('本地笔记')}
                aria-busy={busy === site.id}
              >
                <Icon name={site.local ? 'reader-folder' : 'feature-sites'} />
                <span className="sites-name">{site.name}</span>
              </button>
            </li>
          ))}
      </ul>
      {state && !entries.length && showFolderHint && !error && (
        <p role="status">{tr('在阅读与网页设置中添加笔记文件夹')}</p>
      )}
    </div>
  );
}
