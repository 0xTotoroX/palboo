/* [INPUT]: Synthetic sessions and the shared archive list.
 * [OUTPUT]: Source filtering and expandable details with no archive operations.
 * [POS]: Isolated example for settings and the website. */
import { useState } from 'react';
import { tr } from '../shared/i18n.js';
import {
  ArchiveSessions,
  ArchiveSourceOptions,
  type ArchiveSession,
  type ArchiveSource,
} from './chat-archive-sessions';
import { NativeSelect } from './components/ui/native-select';

function archiveExample(): ArchiveSession[] {
  const rows = [
    ['cloud', '整理移动端交互细节', 18],
    ['local', '核对作品集导航', 14],
    ['cloud', '比较项目卡片的布局', 9],
    ['chatgpt', '作品集', 8],
    ['chatgpt-work', '核对作品集导航', 7],
  ] as const;
  return rows.map(([source, title, day], index) => ({
    id: `example-session-${index + 1}`,
    cli: source === 'local' || source === 'cloud' ? 'codex' : source,
    source,
    title: tr(title),
    project: 'portfolio',
    projectLabel: tr('个人作品集'),
    created: Date.UTC(2026, 5, day, 12),
    updated: Date.UTC(2026, 5, day, 12),
    active: false,
    scheduled: false,
  }));
}

export function ArchiveExample({ source: scope }: { source?: ArchiveSource }) {
  const [selection, setSource] = useState('local');
  const source = scope ?? selection;
  const sessions = archiveExample().filter(
    (session) => source === 'all' || session.source === source,
  );
  return (
    <div className="feature-archive-example">
      {!scope && (
        <div className="feature-archive-controls">
          <h3>{tr('预览归档')}</h3>
          <NativeSelect
            aria-label={tr('聊天来源')}
            value={source}
            onChange={(e) => setSource(e.target.value)}
          >
            <ArchiveSourceOptions />
          </NativeSelect>
        </div>
      )}
      <ArchiveSessions sessions={sessions} />
    </div>
  );
}
