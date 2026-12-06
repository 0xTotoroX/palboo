/* [INPUT]: Visible Bot metadata, an explicit selection and a guarded read-only reply loader.
 * [OUTPUT]: Message directory and one complete Markdown reply with independent reading positions.
 * [POS]: Bot reading view; never invokes composer actions. [PROTOCOL]: Keep ui/features/AGENTS.md in sync. */
import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import Markdown from 'react-markdown';
import remarkGfm from 'remark-gfm';
import { tr } from '../../shared/i18n.js';
import { errorMessage } from '../../shared/text.js';
import { FloatingFeedback } from '../../shared/floating-feedback';
import { readWorkbenchScroll, writeWorkbenchScroll } from '../../shared/scroll.js';
import type { Reading } from '../../shared/features';

export type BotReply = {
  botId: string;
  agent: string;
  revision: string;
  messageId: string;
  text: string;
  hasAttachments: boolean;
};
export type ReplyLoader = (data: {
  botId: string;
  agent: string;
  revision: string;
}) => Promise<BotReply>;
type MessageBot = { id?: string; name: string; preview?: string; available?: boolean };
const catalogChanged = 'Bot 资料已变化，请返回最近消息后重试。';
const replyFormatChanged = 'Grok Bot 回答格式已变化，请更新接入。';
const replyNeedsSync = '请先在 Grok Bot 中打开此 Bot，同步完整回答后重试。';
const previewCannotRead = '当前预览不读取 Bot 回答。';

function replyError(message: string, key: string) {
  const matches = (source: string) => message === source || message === tr(source, { lng: 'en' });
  if (matches(catalogChanged)) return { key, error: catalogChanged, retryable: false };
  if (matches(replyFormatChanged))
    return {
      key,
      error: '无法读取回答。请在设置中检查「接入 Grok Bot」。',
      retryable: false,
    };
  return {
    key,
    error: matches(replyNeedsSync) ? replyNeedsSync : '无法读取回答。',
    retryable: true,
  };
}

export function BotMessages({
  bots,
  selected,
  select,
  revision,
  stale,
  disconnected,
  showEmpty,
  readReply,
  reading,
  id,
}: {
  bots: MessageBot[];
  selected: string | null;
  select: (id: string | null) => void;
  revision: string;
  stale: boolean;
  disconnected?: boolean;
  showEmpty: boolean;
  readReply?: ReplyLoader;
  reading?: Reading;
  id: string;
}) {
  const root = useRef<HTMLElement>(null);
  const positions = useRef(new Map<string, number>());
  const previous = useRef('directory');
  const returnFocus = useRef<string | null>(null);
  const [result, setResult] = useState<
    { key: string; reply: BotReply } | { key: string; error: string; retryable: boolean } | null
  >(null);
  const [retry, setRetry] = useState(0);
  const bot = bots.find((bot) => (bot.id || bot.name) === selected);
  const key = bot ? `${revision}:${bot.id || bot.name}` : 'directory';
  const loader = useRef(readReply);
  loader.current = readReply;
  const unavailable = disconnected
    ? '无法读取 Bot 资料。请在设置中检查「接入 Grok Bot」。'
    : stale
      ? '请打开 Grok Bot 更新资料。'
      : bot?.available === false
        ? '请在 Grok Bot 中为此 Bot 设置唯一名称。'
        : bot && !bot.id
          ? catalogChanged
          : !readReply
            ? previewCannotRead
            : '';
  const active = !unavailable && result?.key === key ? result : null;
  const reply = active && 'reply' in active ? active.reply : null;

  const scrollNode = () =>
    root.current?.closest<HTMLElement>('.feature-body') ||
    (document.scrollingElement as HTMLElement | null);
  useLayoutEffect(() => {
    const savedTop = reading?.top;
    return () => {
      if (reading && savedTop !== undefined) reading.top = savedTop;
    };
  }, [reading]);
  useLayoutEffect(() => {
    const node = scrollNode();
    const save = () => {
      if (node?.clientHeight && (key === 'directory' || reply))
        positions.current.set(key, readWorkbenchScroll(node));
    };
    const top = positions.current.get(key) || 0;
    if (reading) reading.top = top;
    writeWorkbenchScroll(node, top);
    if (previous.current !== key) {
      if (key === 'directory')
        Array.from(root.current?.querySelectorAll<HTMLButtonElement>('[data-bot-id]') || [])
          .find((button) => button.dataset.botId === returnFocus.current)
          ?.focus({ preventScroll: true });
      else root.current?.querySelector<HTMLElement>('h3')?.focus({ preventScroll: true });
    }
    previous.current = key;
    node?.addEventListener('scroll', save);
    return () => node?.removeEventListener('scroll', save);
  }, [key, Boolean(reply), reading]);

  useEffect(() => {
    setResult(null);
    if (!bot?.id || unavailable) return;
    const botId = bot.id;
    let cancelled = false;
    void (async () => {
      try {
        const read = loader.current;
        if (!read) return;
        const reply = await read({ botId, agent: bot.name, revision });
        if (cancelled) return;
        if (
          reply.botId !== botId ||
          reply.agent !== bot.name ||
          reply.revision !== revision ||
          typeof reply.text !== 'string'
        )
          setResult({ key, error: catalogChanged, retryable: false });
        else setResult({ key, reply });
      } catch (error) {
        if (!cancelled) {
          setResult(replyError(errorMessage(error), key));
        }
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [key, retry, unavailable]);

  if (bot)
    return (
      <article
        ref={root}
        className="palboo-bot-reader"
        id={id}
        aria-label={bot.name}
        aria-busy={!active && !unavailable}
      >
        <h3 tabIndex={-1}>{bot.name}</h3>
        {unavailable === previewCannotRead ? (
          <p role="status">{tr(unavailable)}</p>
        ) : unavailable ? (
          <FloatingFeedback noticeKey={`${key}:${tr(unavailable)}`}>
            <p role="status">{tr(unavailable)}</p>
          </FloatingFeedback>
        ) : null}
        {active && 'error' in active && (
          <FloatingFeedback noticeKey={`${key}:${retry}:${tr(active.error)}`}>
            <p role="alert">{tr(active.error)}</p>
            {active.retryable && (
              <button
                type="button"
                onClick={() => {
                  setResult(null);
                  setRetry(retry + 1);
                }}
              >
                {tr('重试')}
              </button>
            )}
          </FloatingFeedback>
        )}
        {reply && (
          <>
            {reply.text ? (
              <div className="palboo-bot-markdown">
                <Markdown
                  remarkPlugins={[remarkGfm]}
                  urlTransform={(url) => (/^(https?:\/\/|mailto:|#)/i.test(url) ? url : '')}
                  components={{
                    a: ({ children, href }) =>
                      href ? (
                        <a href={href} target="_blank" rel="noreferrer noopener">
                          {children}
                        </a>
                      ) : (
                        <span>{children}</span>
                      ),
                    img: ({ alt, src }) =>
                      src ? (
                        <a href={src} target="_blank" rel="noreferrer noopener">
                          {alt || tr('图片')}
                        </a>
                      ) : (
                        <span>{alt || tr('图片')}</span>
                      ),
                  }}
                >
                  {reply.text}
                </Markdown>
              </div>
            ) : (
              !reply.hasAttachments && <p role="status">{tr('暂无完整回答')}</p>
            )}
            {reply.hasAttachments && (
              <p role="status">{tr('此回答包含附件，请在 Grok Bot 中查看。')}</p>
            )}
          </>
        )}
      </article>
    );
  return (
    <section ref={root} className="palboo-bot-messages" id={id} aria-label={tr('最近消息')}>
      {bots.length ? (
        bots.map((bot) => (
          <button
            type="button"
            className="palboo-bot-message"
            data-bot-id={bot.id || bot.name}
            key={bot.id || bot.name}
            aria-label={tr('查看「{{agent}}」的完整回答', { agent: bot.name })}
            onClick={() => {
              returnFocus.current = bot.id || bot.name;
              positions.current.set('directory', scrollNode()?.scrollTop || 0);
              select(bot.id || bot.name);
            }}
          >
            <span className="palboo-bot-message-name">{bot.name}</span>
            <span className="palboo-bot-preview">{bot.preview}</span>
          </button>
        ))
      ) : showEmpty ? (
        <p role="status" aria-label={tr('暂无最近消息')}>
          {tr('暂无最近消息')}
        </p>
      ) : null}
    </section>
  );
}
