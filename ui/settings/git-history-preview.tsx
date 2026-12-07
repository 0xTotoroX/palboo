import { usePreviewDemo } from './use-preview-demo';
/* [INPUT]: Shared locale and an in-memory portfolio repository with two worktrees.
 * [OUTPUT]: Commit graph, file statistics and worktree comparison for settings and the website.
 * [POS]: Reuses the real history component with local sample data and no desktop bridge.
 * [PROTOCOL]: Keep settings/AGENTS.md in sync. */
import { useEffect, useRef } from 'react';
import { mountGitHistory } from '../features/git-history/view.js';
import { getLocale, subscribeLocale, tr } from '../shared/i18n.js';

type FileChange = { path: string; added: number | null; deleted: number | null };

function exampleCommit(id: string, subject: string, parents: string[], files: FileChange[]) {
  return {
    id,
    parents,
    files,
    get subject() {
      return tr(subject);
    },
  };
}

const start = exampleCommit(
  '874eb3c',
  '建立作品集',
  [],
  [{ path: 'index.html', added: 18, deleted: 0 }],
);
const title = exampleCommit(
  '8be8ead',
  '更新首页标题',
  [start.id],
  [{ path: 'index.html', added: 2, deleted: 1 }],
);
const screenshots = exampleCommit(
  '1aab536',
  '添加作品截图',
  [start.id],
  [
    { path: 'pages/gallery.md', added: 12, deleted: 0 },
    { path: 'images/gallery.webp', added: null, deleted: null },
  ],
);
const main = exampleCommit('f61d420', '合并作品页', [title.id, screenshots.id], screenshots.files);
const gallery = exampleCommit(
  'd3c29ab',
  '整理三个代表作品',
  [screenshots.id],
  [
    { path: 'pages/gallery.md', added: 8, deleted: 2 },
    { path: 'projects.json', added: 9, deleted: 3 },
  ],
);
const commits = [main, gallery, title, screenshots, start];
const baseOnly = [main, title];
const otherOnly = [gallery];
const snapshot = {
  status: 'ready',
  root: '/portfolio',
  branch: 'main',
  head: main.id,
  commits,
  branches: [
    { name: 'main', head: main.id },
    { name: 'feature/gallery', head: gallery.id },
  ],
  worktrees: [
    { path: '/portfolio', branch: 'main', head: main.id, current: true, ahead: 0, behind: 0 },
    {
      path: '/portfolio-gallery',
      branch: 'feature/gallery',
      head: gallery.id,
      current: false,
      ahead: otherOnly.length,
      behind: baseOnly.length,
    },
  ],
};

export function GitHistoryPreview({ demo = false }: { demo?: boolean }) {
  const root = useRef<HTMLDivElement>(null);
  usePreviewDemo(root, 'git-history', demo);
  useEffect(() => {
    if (!root.current) return;
    const view = mountGitHistory(root.current, snapshot, {
      locale: getLocale(),
      onFiles(id: string, signal: AbortSignal) {
        signal.throwIfAborted();
        const commit = commits.find((entry) => entry.id === id);
        return commit ? { status: 'ready', files: commit.files } : { status: 'unavailable' };
      },
      onCompare(base: string, other: string, signal: AbortSignal) {
        signal.throwIfAborted();
        return base === main.id && other === gallery.id
          ? { status: 'ready', baseOnly, otherOnly }
          : { status: 'unavailable' };
      },
    });
    const unsubscribe = subscribeLocale(() => view.setLocale(getLocale()));
    return () => {
      unsubscribe();
      view.destroy();
    };
  }, []);
  return <div ref={root} className="preview-git-history" />;
}
