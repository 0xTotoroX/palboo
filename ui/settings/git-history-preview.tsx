/* [INPUT]: Shared locale and sample commit data.
 * [OUTPUT]: Interactive commit history preview for settings and the website.
 * [POS]: Reuses the real history component with local sample data and no desktop bridge.
 * [PROTOCOL]: Keep settings/AGENTS.md in sync. */
import { useEffect, useRef } from 'react';
import { mountGitHistory } from '../features/git-history/view.js';
import { tr } from '../shared/i18n.js';
import { useLocale } from '../shared/use-locale';

export function GitHistoryPreview() {
  const locale = useLocale();
  const root = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!root.current) return;
    const view = mountGitHistory(root.current);
    view.update(
      {
        status: 'ready',
        root: '/portfolio',
        branch: 'main',
        head: 'f61d420',
        branches: [{ name: 'feature/gallery', head: '1aab536' }],
        commits: [
          { id: 'f61d420', subject: tr('合并作品页'), parents: ['8be8ead', '1aab536'] },
          { id: '1aab536', subject: tr('添加作品截图'), parents: ['874eb3c'] },
          { id: '8be8ead', subject: tr('更新首页标题'), parents: ['874eb3c'] },
          { id: '874eb3c', subject: tr('建立作品集'), parents: [] },
        ],
      },
      { locale },
    );
    return () => view.destroy();
  }, [locale]);
  return <div ref={root} style={{ height: '13rem' }} />;
}
