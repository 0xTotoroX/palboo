import { useLocale } from '../../shared/use-locale';
import { tr } from '../../shared/i18n.js';
/* [INPUT]: First-use plugin state, host metadata, guarded composer actions and an explicit read-only reply loader.
 * [OUTPUT]: Follow-up actions, message navigation, header controls and a direct app opener for stale profiles.
 * [POS]: Palboo feature content, shared by existing surfaces; no second chat input.
 * [PROTOCOL]: Keep ui/features/AGENTS.md in sync. */
import { useEffect, useId, useState } from 'react';
import { BotMessages, type ReplyLoader } from './messages';
import type { Reading } from '../../shared/features';
import { createPortal } from 'react-dom';
import { Icon } from '../../shared/icons/react';
import { BotAvatar, type BotBadge } from './avatar';
import { composerDrag } from '../../shared/composer-drag';
import { botGroups, type BotSidebar } from '../../shared/bot-catalog';
export type BotState = {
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
    return tr('忙碌');
  },
  get interrupted() {
    return tr('已停止');
  },
  get error() {
    return tr('调用失败');
  },
  get unknown() {
    return tr('状态待确认');
  },
  get unexpected() {
    return tr('Bot 身份异常，请在主聊天核查');
  },
  get disconnected() {
    return tr('连接已变化，请在主聊天核查');
  },
};
function BotStatus({
  label,
  icon,
  failed = false,
}: {
  label: string;
  icon: string;
  failed?: boolean;
}) {
  return (
    <p className="palboo-bot-notice" role={failed ? 'alert' : 'status'}>
      <Icon name={icon} />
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
  const [settingUp, setSettingUp] = useState(false);
  const [expanded, setExpanded] = useState(false);
  const [selected, setSelected] = useState<string | null>(null);
  const previewId = useId();
  const snapshot = state.snapshot;
  useEffect(() => setSelected(null), [snapshot?.catalog?.revision]);
  const botEnabled = snapshot?.botEnabled !== false;
  useEffect(() => {
    if (!botEnabled) setExpanded(false);
  }, [botEnabled]);
  const catalog = snapshot?.catalog;
  const catalogError = catalog?.error || catalog?.sidebarError;
  const showProfileOpener = botEnabled && openApp && catalog?.stale && !catalogError;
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
  const setup = state.pluginSetup;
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
        <BotStatus
          label={tr(setup === 'install' ? '委派需要安装 Palboo 插件。' : 'Palboo 插件已停用。')}
          icon="connection"
        />
        {setupButton}
      </section>
    );
  if (!snapshot)
    return (
      <section className="palboo-bots">
        {headerActions
          ? createPortal(opener, headerActions)
          : opener && <div className="palboo-bot-toolbar">{opener}</div>}
        <BotStatus label={tr('等待 Codex 连接…')} icon="connection" />
      </section>
    );
  const callUnavailable = snapshot.catalog?.callUnavailable;
  const blocked = disabled || !snapshot.target || snapshot.catalog?.stale || callUnavailable;
  const groups = botEnabled ? botGroups(snapshot.bots, snapshot.catalog?.sidebar) : [];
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
  const messages = groups.flatMap((group) => group.bots).filter((bot) => bot.preview);
  const notice =
    catalogError ||
    (catalog?.stale
      ? tr('请打开 Grok Bot 更新资料。')
      : !hasBots
        ? tr('暂无 Bot')
        : callUnavailable
          ? tr('请先接入当前账号，再在 Codex 中调用 Grok Bot。')
          : !snapshot.target
            ? tr('请先打开可输入的聊天')
            : '');
  const noticeIcon = catalog?.disconnected
    ? 'connection'
    : catalogError || catalog?.stale
      ? 'warning'
      : !hasBots
        ? 'catalog'
        : 'connection';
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
  const historyLabel = selected
    ? tr('返回最近消息')
    : expanded
      ? tr('返回 Bot 列表')
      : tr('最近消息');
  const controls = (
    <>
      {refresh}
      {hasBots && (
        <button
          type="button"
          className="palboo-bot-history"
          aria-label={historyLabel}
          title={historyLabel}
          aria-expanded={expanded}
          aria-controls={expanded ? previewId : undefined}
          onClick={() => (selected ? setSelected(null) : setExpanded(!expanded))}
        >
          <Icon name={selected ? 'back' : expanded ? 'catalog' : 'outline'} />
        </button>
      )}
      {opener}
    </>
  );
  return (
    <section className="palboo-bots" aria-label={tr('Agent 委派')}>
      {headerActions
        ? createPortal(controls, headerActions)
        : (hasBots || opener || refresh) && <div className="palboo-bot-toolbar">{controls}</div>}
      {!botEnabled && !showLocal && <BotStatus label={tr('已停用')} icon="connection" />}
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
                {...composerDrag(unavailable ? undefined : () => ({ agent: selection }))}
                title={!agent.available ? tr('未找到本机命令') : undefined}
                onClick={() => action(selection)}
              >
                <span className="palboo-local-agent-icon">
                  <Icon name={icon} />
                </span>
                <span className="palboo-bot-copy">{agent.name}</span>
                {!agent.available && (
                  <span className="palboo-local-agent-state">{tr('未安装')}</span>
                )}
              </button>
            );
          })}
          {!snapshot.localAgents?.length && (
            <BotStatus label={tr('暂无可用的本机 Agent')} icon="connection" />
          )}
          {!botEnabled && !snapshot.target && (
            <BotStatus label={tr('请先打开可输入的聊天')} icon="connection" />
          )}
        </section>
      )}
      {(showProfileOpener || (showLocal && botEnabled)) && (
        <h3 className="palboo-bot-group-title">
          {showProfileOpener ? (
            <button
              type="button"
              className="palboo-bot-profile-opener"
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
      {!showProfileOpener && botEnabled && notice && (
        <BotStatus
          label={tr(notice)}
          icon={noticeIcon}
          failed={!!catalogError && !catalog?.disconnected}
        />
      )}
      {showHistory && (
        <BotMessages
          key={snapshot.catalog?.revision || ''}
          bots={messages}
          selected={selected}
          select={setSelected}
          revision={snapshot.catalog?.revision || ''}
          stale={Boolean(snapshot.catalog?.stale)}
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
              const abnormal =
                bot.available === false ||
                ['error', 'unknown', 'unexpected', 'disconnected'].includes(
                  bot.current?.status || '',
                );
              const badge: BotBadge | undefined = abnormal
                ? 'error'
                : bot.occupied
                  ? 'occupied'
                  : bot.unread
                    ? 'unread'
                    : bot.current?.status === 'interrupted'
                      ? 'stopped'
                      : undefined;
              const pending = ['calling', 'running'].includes(bot.current?.status || '');
              const canFollowup = bot.current
                ? ['finished', 'interrupted'].includes(bot.current.status)
                : Boolean(bot.preview?.trim());
              const hasActions = Boolean(bot.current) || canFollowup;
              const followupNotice =
                bot.current && !pending && !canFollowup
                  ? tr('此调用暂时无法追问，请先在主聊天确认状态。')
                  : '';
              const label = [
                bot.available === false ? tr('Bot 重名，请在 Grok Bot 中改名。') : '',
                bot.current ? status[bot.current.status] || tr('状态待确认') : '',
                bot.occupied ? tr('其他聊天正在调用') : '',
                bot.unread ? tr('有未读消息') : '',
                followupNotice,
              ]
                .filter(Boolean)
                .join(' · ');
              const unavailable = Boolean(blocked || bot.occupied || bot.available === false);
              const descriptionId = `${previewId}-${encodeURIComponent(id)}`;
              const primaryAction = pending ? tr('查看进度') : tr('追问');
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
                      disabled={unavailable}
                      {...composerDrag(
                        unavailable ? undefined : () => ({ agent: selection('ask') }),
                      )}
                      onClick={() => action(selection('ask'))}
                    >
                      <span
                        className="palboo-bot-avatar-status"
                        role={label ? 'status' : undefined}
                        aria-label={label || undefined}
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
                          aria-description={followupNotice || undefined}
                          disabled={unavailable || (!pending && !canFollowup)}
                          onClick={() => action(selection(pending ? 'check' : 'followup'))}
                        >
                          <Icon name={pending ? 'eye' : 'feature-bots'} />
                          <span className="palboo-bot-hint-text" aria-hidden="true">
                            {primaryAction}
                          </span>
                        </button>
                        {pending && (
                          <button
                            type="button"
                            className="palboo-bot-hint"
                            aria-label={tr('填入停止请求')}
                            disabled={unavailable}
                            onClick={() => action(selection('stop'))}
                          >
                            <Icon name="close" />
                            <span className="palboo-bot-hint-text" aria-hidden="true">
                              {tr('填入停止请求')}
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
