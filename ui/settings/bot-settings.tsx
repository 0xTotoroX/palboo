import { useLocale } from '../shared/use-locale';
import { tr } from '../shared/i18n.js';
/* [INPUT]: Saved sync preference, shared settings queue and read-only local Bot catalog.
 * [OUTPUT]: Grouped sync controls, an on-demand local search and profile entries, and Agent setup instructions.
 * [POS]: Settings only; no Bot conversations or dependency installation.
 * [PROTOCOL]: Keep ui/settings/AGENTS.md in sync. */
import { useEffect, useId, useRef, useState } from 'react';
import { request } from './api';
import { Toggle, Feedback } from './settings-controls';
import { useRevealTransition } from './settings-collapse';
import { Input } from './components/ui/input';
import { SettingsDetail } from './settings-detail';
import { Button, IconButton } from './components/ui/button';
import type { SettingsEditor } from './use-settings-form';
import { localizedBotSetupPrompt } from './bot-setup-prompt';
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
  onSnapshot,
}: {
  active: boolean;
  live: boolean;
  editor: SettingsEditor;
  previewActive?: boolean;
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
  const [refreshed, setRefreshed] = useState(false);
  const sequence = useRef(0);
  useEffect(() => {
    onSnapshot?.(error ? { ...catalog, bots: catalog?.bots ?? [], stale: true, error } : catalog);
  }, [catalog, error, onSnapshot]);
  const auto = editor.form?.grokbotAutoSync ?? true;
  async function load(refresh = false, quiet = false) {
    const id = ++sequence.current;
    if (!quiet) {
      setBusy(true);
      setError('');
      setRefreshed(false);
    }
    try {
      const value = await request<BotCatalog>('features', { op: 'bots-catalog', refresh });
      if (id === sequence.current) {
        setCatalog((previous) =>
          JSON.stringify(previous) === JSON.stringify(value) ? previous : value,
        );
        setError('');
        setRefreshed(refresh && !value.stale && !value.error);
      }
    } catch (e) {
      if (id === sequence.current) setError((e as Error).message);
    } finally {
      if (id === sequence.current) setBusy(false);
    }
  }
  useEffect(() => {
    if ((!active && !previewActive) || !live) return;
    let stopped = false,
      reading = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const automatic =
      editor.saved?.grokbotEnabled === true && (editor.saved?.grokbotAutoSync ?? true);
    const read = async (initial = false) => {
      if (stopped || reading || (!initial && document.hidden)) return;
      reading = true;
      try {
        await load(false, !initial);
      } finally {
        reading = false;
        if (!stopped && automatic && !document.hidden) timer = setTimeout(() => void read(), 2000);
      }
    };
    const visible = () => {
      clearTimeout(timer);
      if (!document.hidden && automatic) void read();
    };
    void read(true);
    document.addEventListener('visibilitychange', visible);
    return () => {
      stopped = true;
      clearTimeout(timer);
      sequence.current++;
      document.removeEventListener('visibilitychange', visible);
    };
  }, [active, previewActive, live, editor.saved?.grokbotAutoSync, editor.saved?.grokbotEnabled]);
  const term = query.trim().toLocaleLowerCase();
  const groups = botGroups(catalog?.bots ?? [], catalog?.sidebar)
    .map((group) => ({
      ...group,
      bots: group.bots.filter((bot) =>
        `${bot.name} ${bot.description || ''}`.toLocaleLowerCase().includes(term),
      ),
    }))
    .filter((group) => group.bots.length);
  const disconnected = !error && catalog?.disconnected === true;
  const catalogError = error || catalog?.error || catalog?.sidebarError;
  const status = disconnected
    ? catalog?.error
    : catalogError
      ? ''
      : catalog?.stale
        ? '请打开 Grok Bot 更新资料。'
        : !catalog && busy
          ? '正在读取 Bot 资料…'
          : catalog && !catalog.bots.length
            ? '暂无 Bot'
            : term && !groups.length
              ? '没有匹配的 Bot'
              : catalog?.callUnavailable
                ? 'Bot 名单已同步。要从 Codex 调用，请接入当前账号。'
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
                <ActionIcon
                  name="refresh"
                  state={busy ? 'pending' : refreshed ? 'success' : 'idle'}
                />
              </IconButton>
            )}
          </div>
        </div>
        {!disconnected && <Feedback text={catalogError} failed />}
        {status && (
          <p role="status" className="settings-description">
            {tr(status)}
          </p>
        )}
        <div className="bot-settings-profiles">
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
                  <p className="bot-settings-description">{bot.description || tr('暂无简介')}</p>
                </SettingsDetail>
              ))}
            </section>
          ))}
        </div>
      </div>
    </section>
  );
}

export function BotSetupInstructions({ hidden }: { hidden: boolean }) {
  useLocale();
  const [copied, setCopied] = useState('');
  return (
    <div className="bot-settings-setup" hidden={hidden}>
      <SettingsDetail id="settings-bot-setup" title={tr('接入 Grok Bot')} hidden={hidden}>
        <p>{tr('在「Agent 委派」安装 Palboo 插件后，用这段提示连接本机 BDK 和 Grok Bot 账号。')}</p>
        <textarea
          aria-label={tr('Grok Bot 接入 Prompt')}
          className="mt-4 min-h-80 w-full resize-y rounded border bg-transparent p-3 text-sm"
          readOnly
          value={localizedBotSetupPrompt()}
        />
        <div className="settings-actions">
          <Button
            type="button"
            onClick={() =>
              void navigator.clipboard.writeText(localizedBotSetupPrompt()).then(
                () => setCopied(tr('已复制')),
                () => setCopied(tr('无法自动复制，请选中上方文本复制。')),
              )
            }
          >
            {tr('复制接入 Prompt')}
          </Button>
        </div>
        <Feedback text={copied} />
      </SettingsDetail>
    </div>
  );
}
