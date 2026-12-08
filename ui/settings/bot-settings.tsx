import { useLocale } from '../shared/use-locale';
import { tr } from '../shared/i18n.js';
/* [INPUT]: Saved sync preference, shared settings queue and read-only local Bot catalog.
 * [OUTPUT]: Grouped sync controls, an on-demand local search and profile entries, and local BDK setup.
 * [POS]: Settings UI for the authenticated setup endpoint and read-only catalog.
 * [PROTOCOL]: Keep ui/settings/AGENTS.md in sync. */
import { useEffect, useId, useRef, useState } from 'react';
import { request } from './api';
import { Toggle, Feedback } from './settings-controls';
import { useRevealTransition } from './settings-collapse';
import { Input } from './components/ui/input';
import { SettingsDetail } from './settings-detail';
import { IconButton } from './components/ui/button';
import type { SettingsEditor } from './use-settings-form';
export { BotSetupSettings } from './bot-settings-setup';
import { ActionIcon } from './components/ui/action-feedback';
import { Icon } from '../shared/icons/react';
import { botGroups, type BotSidebar } from '../shared/bot-catalog';

export type BotCatalog = {
  localEnabled?: boolean;
  botEnabled?: boolean;
  localAgents?: { id: string; name: string; available: boolean }[];
  stale: boolean;
  error?: string;
  disconnected?: boolean;
  callUnavailable?: boolean;
  sidebar?: BotSidebar;
  sidebarError?: string;
  bots: {
    id: string;
    name: string;
    description?: string;
    preview?: string;
    hidden?: boolean;
    available?: boolean;
    avatar?: { shape: string; color: string; photoAvailable?: boolean };
  }[];
};
export function BotSettings({
  active,
  live,
  editor,
  previewActive = false,
  accessRevision,
  onSnapshot,
}: {
  active: boolean;
  live: boolean;
  editor: SettingsEditor;
  previewActive?: boolean;
  accessRevision?: string;
  onSnapshot?: (catalog: BotCatalog | null) => void;
}) {
  useLocale();
  const [query, setQuery] = useState('');
  const [searchOpen, setSearchOpen] = useState(false);
  const searchId = useId();
  const searchInput = useRef<HTMLInputElement>(null);
  const searchReveal = useRevealTransition<HTMLInputElement>(searchOpen ? 'open' : 'closed', {
    enabled: active && searchOpen,
    duration: 180,
    lift: 0,
    fromOpacity: 0,
  });
  const searchButton = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    if (searchOpen && active) searchInput.current?.focus();
  }, [searchOpen, active]);
  const closeSearch = () => {
    setQuery('');
    setSearchOpen(false);
    searchButton.current?.focus();
  };
  const [catalog, setCatalog] = useState<BotCatalog | null>(null);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const sequence = useRef(0);
  useEffect(() => {
    onSnapshot?.(error ? { ...catalog, bots: catalog?.bots ?? [], stale: true, error } : catalog);
  }, [catalog, error, onSnapshot]);
  const auto = editor.form?.grokbotAutoSync ?? true;
  async function load(refresh = false, quiet = false, signal?: AbortSignal) {
    const id = ++sequence.current;
    if (!quiet) {
      setBusy(true);
      setError('');
    }
    try {
      const value = await request<BotCatalog>('features', { op: 'bots-catalog', refresh }, signal);
      if (!signal?.aborted && id === sequence.current) {
        setCatalog((previous) =>
          JSON.stringify(previous) === JSON.stringify(value) ? previous : value,
        );
        setError('');
      }
    } catch (e) {
      if (!signal?.aborted && id === sequence.current) setError((e as Error).message);
    } finally {
      if (id === sequence.current) setBusy(false);
    }
  }
  useEffect(() => {
    if ((!active && !previewActive) || !live) return;
    let reading = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const controller = new AbortController();
    const automatic =
      editor.saved?.grokbotEnabled === true && (editor.saved?.grokbotAutoSync ?? true);
    const read = async (initial = false) => {
      if (controller.signal.aborted || reading || (!initial && document.hidden)) return;
      reading = true;
      try {
        await load(false, !initial, controller.signal);
      } finally {
        reading = false;
        if (!controller.signal.aborted && automatic && !document.hidden)
          timer = setTimeout(() => void read(), 2000);
      }
    };
    const visible = () => {
      clearTimeout(timer);
      if (!document.hidden && automatic) void read();
    };
    void read(true);
    document.addEventListener('visibilitychange', visible);
    return () => {
      clearTimeout(timer);
      controller.abort();
      sequence.current++;
      document.removeEventListener('visibilitychange', visible);
    };
  }, [
    active,
    previewActive,
    live,
    accessRevision,
    editor.saved?.grokbotAutoSync,
    editor.saved?.grokbotEnabled,
  ]);
  const term = query.trim().toLocaleLowerCase();
  const groups = botGroups(catalog?.bots ?? [], catalog?.sidebar)
    .map((group) => ({
      ...group,
      bots: group.bots.filter((bot) =>
        `${bot.name} ${bot.description || ''}`.toLocaleLowerCase().includes(term),
      ),
    }))
    .filter((group) => group.bots.length);
  const catalogError = error || catalog?.error || catalog?.disconnected;
  const connectionNotice = '无法读取 Bot 资料。请在设置中检查「接入 Grok Bot」。';
  const status = catalogError
    ? catalog?.disconnected && !error
      ? connectionNotice
      : ''
    : catalog?.stale || catalog?.sidebarError
      ? '请打开 Grok Bot 更新资料。'
      : catalog && !catalog.bots.length
        ? '还没有可用的 Bot'
        : term && !groups.length
          ? '没有匹配的 Bot'
          : catalog?.callUnavailable
            ? '请先接入当前账号，再在 Codex 中调用 Grok Bot。'
            : '';

  return (
    <section data-settings-page="bots" hidden={!active} className="settings-section bot-settings">
      <Toggle
        label={tr('自动同步 Bot 资料')}
        checked={auto}
        disabled={!live || !editor.form}
        onChange={(value) => editor.change('grokbotAutoSync', value)}
      />
      <div className="bot-settings-catalog" aria-busy={busy}>
        <div className="bot-settings-heading">
          <h2>{tr('Bot 资料')}</h2>
          <div className="bot-settings-actions">
            {!!catalog?.bots.length && (
              <div className="bot-settings-search" data-open={searchOpen}>
                {searchOpen && (
                  <Input
                    ref={(node) => {
                      searchInput.current = node;
                      searchReveal.current = node;
                    }}
                    id={searchId}
                    type="search"
                    aria-label={tr('搜索 Bot')}
                    placeholder={tr('搜索 Bot')}
                    value={query}
                    onChange={(e) => setQuery(e.target.value)}
                    onKeyDown={(e) => {
                      if (e.key === 'Escape') {
                        e.preventDefault();
                        e.stopPropagation();
                        closeSearch();
                      }
                    }}
                  />
                )}
                <IconButton
                  ref={searchButton}
                  aria-label={searchOpen ? tr('关闭 Bot 搜索') : tr('搜索 Bot')}
                  aria-expanded={searchOpen}
                  aria-controls={searchOpen ? searchId : undefined}
                  onClick={() => (searchOpen ? closeSearch() : setSearchOpen(true))}
                >
                  <Icon name={searchOpen ? 'close' : 'search'} />
                </IconButton>
              </div>
            )}
            {!auto && (
              <IconButton
                aria-label={tr('刷新 Bot 资料')}
                disabled={!live || busy}
                onClick={() => void load(true)}
              >
                <ActionIcon name="refresh" state={busy ? 'pending' : 'idle'} />
              </IconButton>
            )}
          </div>
        </div>
        {active && catalogError && !status && <Feedback text={connectionNotice} failed />}
        {status && (
          <p role="status" className="settings-description">
            {tr(status)}
          </p>
        )}
        <div className="bot-settings-profiles" data-settings-search-ignore>
          {groups.map((group) => (
            <section
              key={group.id}
              className="bot-settings-group"
              data-pinned={group.kind === 'pinned' && group.bots.length > 0}
              aria-label={group.name || tr('Bot 列表')}
            >
              {group.kind !== 'pinned' && group.name && <h3>{group.name}</h3>}
              {group.bots.map((bot) => (
                <SettingsDetail
                  key={bot.id}
                  id={`settings-bot-${bot.id}`}
                  title={bot.name}
                  hidden={!active}
                >
                  <p className="bot-settings-description">{bot.description || tr('还没有简介')}</p>
                </SettingsDetail>
              ))}
            </section>
          ))}
        </div>
      </div>
    </section>
  );
}
