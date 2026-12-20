import { useLocale } from '../../shared/use-locale';
import { tr } from '../../shared/i18n.js';
/* [INPUT]: First-use plugin state, host metadata, guarded composer actions and an explicit read-only reply loader.
 * [OUTPUT]: Display-only roster during placement changes, follow-up actions, message navigation, header controls and a direct app opener for stale profiles.
 * [POS]: Palboo feature content, shared by existing surfaces; no second chat input.
 * [PROTOCOL]: Keep ui/features/AGENTS.md in sync. */
import { useEffect, useId, useState } from 'react';
import { BotMessages, type ReplyLoader } from './messages';
import type { Reading } from '../../shared/features';
import { createPortal } from 'react-dom';
import { Icon } from '../../shared/icons/react';
import { FloatingFeedback } from '../../shared/floating-feedback';
import { BotAvatar, type BotBadge } from './avatar';
import { useComposerDrag } from '../../shared/composer-drag';
import { botGroups, type BotSidebar } from '../../shared/bot-catalog';
export type BotState = {
  previewOnly?: boolean;
  pluginSetup?: 'install' | 'enable' | null;
  autoSync?: boolean;
  snapshot: {
    target: { threadId: string; token: string } | null;
    localEnabled?: boolean;
    localAgents?: { id: string; name: string; available: boolean }[];
    botEnabled?: boolean;
    catalog?: {
      revision: string;
      stale: boolean;
      disconnected?: boolean;
      callUnavailable?: boolean;
      error?: string;
      updatedAt?: number;
      sidebar?: BotSidebar;
      sidebarError?: string;
    };
    bots: {
      id?: string;
      available?: boolean;
      hidden?: boolean;
      avatar?: { shape: string; color: string; photoAvailable?: boolean };
      preview?: string;
      description?: string;
      unread?: boolean;
      name: string;
      occupied: boolean;
      current: { key: string; status: string } | null;
    }[];
  } | null;
};
const status: Record<string, string> = {
  get calling() {
    return tr('正在调用');
  },
  get running() {
    return tr('处理中');
  },
  get finished() {
    return tr('已回复');
  },
  get busy() {
    return tr('Bot 忙碌');
  },
  get interrupted() {
    return tr('已停止');
  },
  get error() {
    return tr('调用失败');
  },
  get unknown() {
    return tr('调用状态待确认');
  },
  get unexpected() {
    return tr('调用状态待确认');
  },
  get disconnected() {
    return tr('调用状态待确认');
  },
};
type BotNotice = { label: string } & (
  { icon: string } | { floating: true; failed?: boolean; source?: string }
);
function catalogNotice(
  snapshot: NonNullable<BotState['snapshot']>,
  showHistory: boolean,
  hasBots: boolean,
): BotNotice | null {
  const { catalog } = snapshot;
  if (catalog?.disconnected && !catalog.error) return null;
  if (
    !catalog?.revision &&
    (catalog?.error === '正在同步 Grok Bot…' ||
      catalog?.error === tr('正在同步 Grok Bot…', { lng: 'en' }))
  )
    return null;
  if (catalog?.error)
    return {
      label: '无法读取 Bot 资料。请在设置中检查「接入 Grok Bot」。',
      floating: true,
      failed: !catalog.disconnected,
      source: catalog.error,
    };
  if (catalog?.stale)
    return { label: '请打开 Grok Bot 更新资料。', floating: true, source: 'stale' };
  if (showHistory) return null;
  if (!hasBots)
    return { label: snapshot.bots.length ? '暂无可见的 Bot' : '暂无 Bot', icon: 'catalog' };
  if (catalog?.callUnavailable)
    return { label: '请先接入当前账号，再在 Codex 中调用 Grok Bot。', floating: true };
  if (catalog?.sidebarError)
    return { label: '请打开 Grok Bot 更新资料。', floating: true, source: catalog.sidebarError };
  return null;
}
function BotStatus(notice: BotNotice) {
  const label = tr(notice.label);
  if ('floating' in notice)
    return (
      <FloatingFeedback noticeKey={notice.source ? `${label}:${notice.source}` : label}>
        <p role={notice.failed ? 'alert' : 'status'}>{label}</p>
      </FloatingFeedback>
    );
  return (
    <p className="palboo-bot-notice" role="status">
      <Icon name={notice.icon} />
      <span>{label}</span>
    </p>
  );
}
export function BotsView({
  state,
  disabled,
  action,
  headerActions,
  openApp,
  openDisabled = false,
  readReply,
  setupPlugin,
  inlineSetup,
  reading,
}: {
  setupPlugin?: (setup: 'install' | 'enable') => Promise<unknown>;
  inlineSetup?: boolean;
  readReply?: ReplyLoader;
  reading?: Reading;
  headerActions?: HTMLElement;
  state: BotState;
  disabled: boolean;
  action: (data: Record<string, unknown>) => void;
  openApp?: () => void;
  openDisabled?: boolean;
}) {
  useLocale();
  const bindDrag = useComposerDrag();
  const [settingUp, setSettingUp] = useState(false);
  const [expanded, setExpanded] = useState(false);
  const [selected, setSelected] = useState<string | null>(null);
  const previewId = useId();
  const snapshot = state.snapshot;
  const catalog = snapshot?.catalog;
  const botEnabled = snapshot?.botEnabled !== false;
  const groups = snapshot && botEnabled ? botGroups(snapshot.bots, catalog?.sidebar) : [];
  const messages = groups.flatMap((group) => group.bots).filter((bot) => bot.preview?.trim());
  const selectedMessage = messages.some((bot) => (bot.id || bot.name) === selected)
    ? selected
    : null;
  useEffect(() => setSelected(null), [catalog?.revision]);
  useEffect(() => {
    if (selected && !selectedMessage) setSelected(null);
  }, [selected, selectedMessage]);
  useEffect(() => {
    if (!botEnabled) setExpanded(false);
  }, [botEnabled]);
  const showProfileOpener =
    !state.previewOnly &&
    botEnabled &&
    !expanded &&
    openApp &&
    catalog?.stale &&
    !catalog.disconnected &&
    !catalog.error;
  const opener =
    openApp && botEnabled && !showProfileOpener ? (
      <button
        type="button"
        className="palboo-bot-open"
        aria-label={tr('打开 Grok Bot')}
        title={tr('打开 Grok Bot')}
        disabled={openDisabled}
        onClick={openApp}
      >
        <Icon name="detach" />
      </button>
    ) : null;
  const setup = state.previewOnly ? null : state.pluginSetup;
  const setupLabel = inlineSetup
    ? setup === 'enable'
      ? '启用插件'
      : '安装插件'
    : setup === 'enable'
      ? '在设置中启用插件'
      : '在设置中安装插件';
  const setupButton = setup && setupPlugin && (
    <button
      type="button"
      className="palboo-bot-setup"
      disabled={disabled || settingUp}
      aria-busy={settingUp}
      onClick={async () => {
        setSettingUp(true);
        try {
          await setupPlugin(setup);
        } finally {
          setSettingUp(false);
        }
      }}
    >
      {tr(settingUp ? (inlineSetup ? '正在配置插件…' : '正在打开设置…') : setupLabel)}
    </button>
  );
  if (!snapshot && setupButton)
    return (
      <section className="palboo-bots" aria-label={tr('Agent 委派')}>
        {setupButton}
      </section>
    );
  if (!snapshot && state.previewOnly)
    return (
      <section className="palboo-bots" aria-label={tr('Agent 委派')} aria-busy="true">
        <BotStatus label="正在读取…" icon="connection" />
      </section>
    );
  if (!snapshot)
    return (
      <section className="palboo-bots" aria-label={tr('Agent 委派')}>
        {headerActions
          ? createPortal(opener, headerActions)
          : opener && <div className="palboo-bot-toolbar">{opener}</div>}
      </section>
    );
  const callUnavailable = snapshot.catalog?.callUnavailable;
  const blocked =
    disabled || !snapshot.target || catalog?.stale || catalog?.disconnected || callUnavailable;
  const sections: { id: string; heading: string; label: string; bots: typeof snapshot.bots }[] = [];
  for (const group of groups) {
    const heading = group.kind === 'pinned' ? '' : group.name;
    if (!heading && !group.bots.length) continue;
    const previous = sections.at(-1);
    if (!heading && previous && !previous.heading) {
      previous.bots.push(...group.bots);
      previous.label = tr('Bot 列表');
    } else {
      sections.push({
        id: group.id,
        heading,
        label: group.name || tr('Bot 列表'),
        bots: [...group.bots],
      });
    }
  }
  const showHistory = expanded && botEnabled;
  const showLocal = snapshot.localEnabled === true && !showHistory;
  const hasBots = groups.some((group) => group.bots.length);
  const notice =
    botEnabled && !state.previewOnly ? catalogNotice(snapshot, showHistory, hasBots) : null;
  const needsComposer =
    !state.previewOnly &&
    !showHistory &&
    !snapshot.target &&
    !(catalog?.disconnected && !catalog.error) &&
    ((!notice && botEnabled && hasBots) ||
      (showLocal && snapshot.localAgents?.some((agent) => agent.available)));
  const refresh =
    botEnabled && state.autoSync === false ? (
      <button
        type="button"
        data-refresh="bots"
        aria-label={tr('刷新 Bot 资料')}
        disabled={disabled}
        onClick={() => action({ action: 'refresh' })}
      >
        <Icon name="refresh" />
      </button>
    ) : null;
  const historyLabel = selectedMessage
    ? tr('返回最近消息')
    : expanded
      ? tr('返回 Bot 列表')
      : tr('最近消息');
  const controls = (
    <>
      {refresh}
      {!state.previewOnly && (hasBots || showHistory) && (
        <button
          type="button"
          className="palboo-bot-history"
          aria-label={historyLabel}
          title={historyLabel}
          aria-expanded={expanded}
          aria-controls={expanded ? previewId : undefined}
          onClick={() => (selectedMessage ? setSelected(null) : setExpanded(!expanded))}
        >
          <Icon name={selectedMessage ? 'back' : expanded ? 'catalog' : 'outline'} />
        </button>
      )}
      {opener}
    </>
  );
  return (
    <section className="palboo-bots" aria-label={tr('Agent 委派')} aria-busy={state.previewOnly}>
      {headerActions
        ? createPortal(controls, headerActions)
        : (hasBots || showHistory || opener || refresh) && (
            <div className="palboo-bot-toolbar">{controls}</div>
          )}
      {!botEnabled && !showLocal && <BotStatus label="已停用" icon="connection" />}
      {needsComposer && <BotStatus label="请先打开可输入的聊天" floating />}
      {showLocal && (
        <section className="palboo-bot-group" aria-label={tr('本机 Agent')}>
          <h3 className="palboo-bot-group-title">{tr('本机 Agent')}</h3>
          {snapshot.localAgents?.map((agent) => {
            const unavailable = disabled || !snapshot.target || !agent.available;
            const selection = {
              ...snapshot.target,
              action: 'select-local',
              agentId: agent.id,
              agent: agent.name,
            };
            const icon =
              agent.id === 'antigravity' || agent.id === 'grok'
                ? `agent-${agent.id}`
                : 'connection';
            return (
              <button
                type="button"
                key={agent.id}
                className="palboo-bot-select palboo-local-agent"
                disabled={unavailable}
                {...bindDrag(unavailable ? undefined : () => ({ agent: selection }))}
                title={
                  !agent.available
                    ? tr('未找到本机命令')
                    : unavailable
                      ? undefined
                      : tr('填入当前聊天的草稿')
                }
                onClick={() => action(selection)}
              >
                <span className="palboo-local-agent-icon">
                  <Icon name={icon} />
                </span>
                <span className="palboo-bot-copy">{agent.name}</span>
                {!agent.available && (
                  <span className="palboo-local-agent-state">{tr('命令不可用')}</span>
                )}
              </button>
            );
          })}
          {!state.previewOnly && !snapshot.localAgents?.length && (
            <BotStatus label="暂无可用的本机 Agent" icon="connection" />
          )}
        </section>
      )}
      {(showProfileOpener || (showLocal && botEnabled)) && (
        <h3 className="palboo-bot-group-title palboo-bot-catalog-title">
          {showProfileOpener ? (
            <button
              type="button"
              className="palboo-bot-profile-opener"
              aria-description={tr('资料已过期')}
              disabled={openDisabled}
              onClick={openApp}
            >
              <span>{tr('打开 Grok Bot')}</span>
              <Icon name="detach" />
            </button>
          ) : (
            'Grok Bot'
          )}
        </h3>
      )}
      {!selectedMessage && notice && <BotStatus {...notice} />}
      {showHistory && (
        <BotMessages
          key={snapshot.catalog?.revision || ''}
          bots={messages}
          selected={selectedMessage}
          select={setSelected}
          revision={snapshot.catalog?.revision || ''}
          stale={Boolean(catalog?.stale)}
          disconnected={catalog?.disconnected}
          showEmpty={!notice}
          readReply={readReply}
          reading={reading}
          id={previewId}
        />
      )}
      {!showHistory &&
        sections.map((group) => (
          <section className="palboo-bot-group" key={group.id} aria-label={group.label}>
            {group.heading && <h3 className="palboo-bot-group-title">{group.heading}</h3>}
            {group.bots.map((bot) => {
              const id = bot.id || bot.name;
              const working =
                bot.occupied || ['calling', 'running'].includes(bot.current?.status || '');
              const callStatus = bot.current?.status;
              const failed =
                bot.available === false || ['error', 'unexpected'].includes(callStatus || '');
              const uncertain = ['unknown', 'disconnected'].includes(callStatus || '');
              const badge: BotBadge | undefined = failed
                ? 'error'
                : uncertain
                  ? 'warning'
                  : bot.occupied
                    ? 'occupied'
                    : bot.unread
                      ? 'unread'
                      : callStatus === 'interrupted'
                        ? 'stopped'
                        : undefined;
              const pending = ['calling', 'running'].includes(bot.current?.status || '');
              const canFollowup = bot.current
                ? ['finished', 'interrupted'].includes(bot.current.status)
                : Boolean(bot.preview?.trim());
              const hasActions = Boolean(bot.current) || canFollowup;
              const followupNotice =
                bot.current && !pending && !canFollowup ? tr('请在主聊天核对调用状态。') : '';
              const label = [
                bot.available === false ? tr('请在 Grok Bot 中为此 Bot 设置唯一名称。') : '',
                callStatus ? status[callStatus] || status.unknown : '',
                followupNotice,
                bot.occupied ? tr('其他聊天正在调用') : '',
                bot.unread ? tr('有未读消息') : '',
              ]
                .filter(Boolean)
                .join(' · ');
              const unavailable = Boolean(blocked || bot.occupied || bot.available === false);
              const descriptionId = `${previewId}-${encodeURIComponent(id)}`;
              const primaryAction = pending ? tr('查看进度') : tr('追问');
              const primaryHint = pending
                ? tr('填入查看进度的请求')
                : bot.current
                  ? tr('填入追问，沿用本聊天的上次调用')
                  : tr('填入对最近回复的追问');
              const selection = (intent: string) => ({
                ...snapshot.target,
                agent: bot.name,
                botId: bot.id,
                revision: snapshot.catalog?.revision,
                action: intent,
                key: bot.current?.key,
              });
              return (
                <div
                  className="palboo-bot"
                  key={id}
                  role="group"
                  aria-label={bot.name}
                  tabIndex={unavailable ? 0 : undefined}
                  aria-describedby={label ? descriptionId : undefined}
                  data-actions={hasActions ? (pending ? 'two' : 'one') : 'none'}
                >
                  <div className="palboo-bot-row">
                    <button
                      type="button"
                      className="palboo-bot-select"
                      aria-label={bot.name}
                      aria-describedby={label ? descriptionId : undefined}
                      title={!label && !unavailable ? tr('填入当前聊天的草稿') : undefined}
                      disabled={unavailable}
                      {...bindDrag(unavailable ? undefined : () => ({ agent: selection('ask') }))}
                      onClick={() => action(selection('ask'))}
                    >
                      <span
                        className="palboo-bot-avatar-status"
                        role={label ? 'status' : undefined}
                        aria-label={label || undefined}
                        aria-live="off"
                      >
                        <BotAvatar
                          avatar={bot.avatar}
                          badge={badge}
                          activity={
                            snapshot.catalog?.stale
                              ? undefined
                              : working
                                ? 'working'
                                : bot.current?.status === 'finished'
                                  ? 'finished'
                                  : undefined
                          }
                        />
                      </span>
                      <span className="palboo-bot-copy">{bot.name}</span>
                    </button>
                    {label && (
                      <span
                        className="palboo-bot-hint-text palboo-bot-state-description"
                        id={descriptionId}
                        aria-hidden="true"
                      >
                        {label}
                      </span>
                    )}
                    {hasActions && (
                      <div className="palboo-bot-actions">
                        <button
                          type="button"
                          className="palboo-bot-hint"
                          aria-label={primaryAction}
                          aria-description={followupNotice || primaryHint}
                          disabled={unavailable || (!pending && !canFollowup)}
                          onClick={() => action(selection(pending ? 'check' : 'followup'))}
                        >
                          <Icon name={pending ? 'eye' : 'feature-bots'} />
                          <span className="palboo-bot-hint-text" aria-hidden="true">
                            {followupNotice || primaryHint}
                          </span>
                        </button>
                        {pending && (
                          <button
                            type="button"
                            className="palboo-bot-hint"
                            aria-label={tr('填入停止请求')}
                            aria-description={tr('发送后才会请求停止')}
                            disabled={unavailable}
                            onClick={() => action(selection('stop'))}
                          >
                            <Icon name="close" />
                            <span className="palboo-bot-hint-text" aria-hidden="true">
                              {tr('发送后才会请求停止')}
                            </span>
                          </button>
                        )}
                      </div>
                    )}
                  </div>
                </div>
              );
            })}
          </section>
        ))}
      {!showHistory && setupButton}
    </section>
  );
}
