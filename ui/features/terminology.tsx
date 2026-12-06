import { useLocale } from '../shared/use-locale';
import { tr } from '../shared/i18n.js';
/* [INPUT]: 术语状态、当前聊天涉及编号、窗口阅读状态、受限操作、可选卡片滚动跟随与可见状态。
 * [OUTPUT]: 术语积木、标题栏显式语义分析和筛选、详情、收藏及已掌握；可选的点击定位通过受限操作回到宿主执行。
 * [POS]: 仅消费后台投影，不采集或改写宿主聊天。
 * [PROTOCOL]: 变更时更新此头部，然后检查 AGENTS.md。 */
import { useState, useRef, useLayoutEffect } from 'react';
import { createPortal } from 'react-dom';
import { Icon } from '../shared/icons/react';
import { createTermPopover } from '../terminology/popover.js';
import { resolveTypography } from '../shared/typography';
import { sessionTypography } from '../codex/typography.js';
import { inheritedAppearance } from '../terminology/appearance.js';
import { FRIENDLY_BRIDGE_ERRORS } from '../shared/constants.js';
import { FloatingFeedback } from '../shared/floating-feedback';
import type { Appearance } from '../surfaces/theme/appearance';
import type { Reading } from '../shared/features';
export type Term = {
  id: string;
  name: string;
  english: string;
  definition: string;
  category: string[];
};
export type TermData = {
  entries: Term[];
  preferences: {
    favorites: string[];
    mastered: string[];
    enabled?: boolean;
    semantic?: boolean;
    jumpOnClick?: boolean;
    cardMaterial?: string | null;
    cardStyle?: string;
    cardLiquidVariant?: string;
    cardCustomColor?: string;
    cardWidth?: number;
  };
  appearance?: Appearance;
  involved: string[];
  context: string;
  phase: string;
  message: string;
};

function analysisErrorMessage(message: string) {
  const reason = FRIENDLY_BRIDGE_ERRORS.find((item) => item.pattern.test(message))?.title;
  if (reason === '模型访问失败，请检查配置') return tr('模型访问失败，请在设置中检查模型配置。');
  if (message === '部分词义未核对，点击分析重试。') return tr(message);
  if (message.includes('上下文过长')) return tr('这轮问答太长。可在较短的问答完成后再分析。');
  return tr('词义核对失败，点击分析重试。');
}
export function TerminologyView({
  state,
  reading,
  locked,
  action,
  followScroll = false,
  headerActions,
  active = true,
}: {
  active?: boolean;
  headerActions?: HTMLElement;
  state: TermData;
  reading: Reading;
  locked: boolean;
  action: (value: Record<string, unknown>) => Promise<unknown>;
  followScroll?: boolean;
}) {
  useLocale();
  const [filter, setFilter] = useState(reading.termsFilter || 'current');
  const [selected, setSelected] = useState(reading.termsSelected || '');
  const [reveal, setReveal] = useState(0);
  const favorites = state.preferences.favorites || [],
    mastered = state.preferences.mastered || [];
  const ids =
    filter === 'current' ? state.involved || [] : filter === 'favorites' ? favorites : mastered;
  const terms = state.entries.filter((t) => ids.includes(t.id));
  const term = terms.find((t) => t.id === selected);
  const analyzing = state.phase === 'analyzing';
  const awaitingAnalysis =
    state.phase === 'waiting' && state.preferences.semantic && state.preferences.enabled;
  const status =
    filter === 'current'
      ? !state.context
        ? tr('请先打开聊天')
        : !terms.length && !analyzing && !awaitingAnalysis
          ? tr('当前聊天暂无术语')
          : ''
      : !terms.length
        ? tr(filter === 'favorites' ? '暂无收藏' : '暂无已掌握术语')
        : '';
  const analysisError =
    state.context && state.phase === 'error' ? analysisErrorMessage(state.message || '') : '';
  const noticeKey = analysisError ? JSON.stringify([state.context, analysisError]) : '';
  const dismissed = useRef('');
  useLayoutEffect(() => {
    if (dismissed.current !== noticeKey) dismissed.current = '';
  }, [noticeKey]);
  const module = useRef<HTMLDivElement>(null),
    anchor = useRef<HTMLButtonElement | null>(null);
  const popup = useRef<ReturnType<typeof createTermPopover> | null>(null);
  const lastOpened = useRef(-1);
  const latest = useRef({ action });
  latest.current = { action };
  useLayoutEffect(() => {
    popup.current = createTermPopover({ followScroll });
    return () => popup.current?.destroy();
  }, [followScroll]);
  useLayoutEffect(() => {
    const view = popup.current;
    if (!view) return;
    if (!active || !term || !anchor.current?.isConnected) {
      void view.hide();
      return;
    }
    const perform = async (action: string, id: string) => {
      const result = await latest.current.action({ action, id });
      if (result === null) throw Error(tr('操作未完成，请重试'));
    };
    const options = {
      preferences: state.preferences,
      appearance: {
        ...(state.appearance || inheritedAppearance(module.current!)),
        typography: state.appearance?.typographyPreferences
          ? resolveTypography(state.appearance.typography, state.appearance.typographyPreferences)
          : sessionTypography(module.current!),
      },
      locked,
      favorite: favorites.includes(term.id),
      mastered: mastered.includes(term.id),
      returnFocus: anchor.current,
      onFavorite: (id: string, value: boolean) => perform(value ? 'favorite' : 'unfavorite', id),
      onMaster: (id: string, value: boolean) => perform(value ? 'master' : 'restore', id),
    };
    if (view.termId === term.id && view.open) view.update(term, options);
    else if (lastOpened.current !== reveal) {
      lastOpened.current = reveal;
      view.show(
        term,
        () => (anchor.current?.isConnected ? anchor.current.getBoundingClientRect() : null),
        options,
      );
    }
  }, [active, term, state.preferences, state.appearance, state.context, locked, reveal]);

  const filters = (
    <nav className="palboo-term-filters" aria-label={tr('术语范围')}>
      <style>{`
        .palboo-term-filters{display:flex;align-items:center;gap:4px}
        .palboo-term-filters button{display:grid;place-items:center;flex:none;width:28px;height:28px;min-height:28px;padding:5px;border:0;border-radius:5px;background:transparent;color:inherit;opacity:.6;cursor:pointer}
        .palboo-term-filters button[aria-pressed=true]{opacity:1;background:transparent}
        .palboo-term-filters button:hover{background:color-mix(in srgb,currentColor 8%,transparent)}
        .palboo-term-filters button:focus-visible{outline:1px solid currentColor;outline-offset:1px;opacity:1}
        .palboo-term-filters svg{display:block;width:18px;height:18px}
      `}</style>
      {state.preferences.semantic && state.preferences.enabled && (
        <button
          type="button"
          data-refresh="terms"
          title={tr('分析当前聊天术语')}
          aria-label={tr('分析当前聊天术语')}
          aria-busy={analyzing}
          disabled={locked || !state.context || analyzing}
          onClick={() => {
            void action({ action: 'analyze', context: state.context }).catch(() => {});
          }}
        >
          <Icon name="refresh" />
        </button>
      )}
      {[
        ['current', tr('当前聊天'), 'connection'],
        ['favorites', tr('收藏'), 'bookmark'],
        ['mastered', tr('已掌握'), 'check'],
      ].map(([id, label, icon]) => (
        <button
          type="button"
          key={id}
          title={label}
          aria-label={label}
          aria-pressed={filter === id}
          onClick={() => {
            const f = id as typeof filter;
            setFilter(f);
            reading.termsFilter = f;
            setSelected('');
            reading.termsSelected = '';
          }}
        >
          <Icon name={icon} />
        </button>
      ))}
    </nav>
  );
  return (
    <div className="term-module" ref={module}>
      <style>{`.term-module{padding:12px 14px;min-width:0;color:var(--ink);font-size:inherit;line-height:inherit}.term-bricks{display:flex;flex-wrap:wrap;gap:8px;align-content:flex-start}.term-brick{border:1px solid var(--line);border-radius:8px;padding:6px 10px;color:var(--ink);background:var(--surface);font:inherit;line-height:1.4;cursor:pointer;max-width:100%;overflow-wrap:anywhere;transition:background 120ms,transform 120ms}.term-brick:active{transform:scale(.97)}.term-brick[aria-pressed=true]{background:var(--hover);border-color:var(--muted)}.term-brick[data-mastered=true]{color:var(--muted)}.term-module .term-status{font-size:var(--feature-status-font,.875em);line-height:1.5;color:var(--feature-status-color,var(--muted));margin:12px 0;overflow-wrap:anywhere}.term-module button:focus-visible{outline:2px solid currentColor;outline-offset:3px}@media(prefers-reduced-motion:reduce){.term-brick{transition:none}}`}</style>
      <style>{`.feature-body > .term-module{padding:0}.term-module > .palboo-term-filters{margin-bottom:12px}`}</style>
      {headerActions ? createPortal(filters, headerActions) : filters}
      {filter === 'current' && analysisError
        ? active &&
          noticeKey !== dismissed.current && (
            <FloatingFeedback
              noticeKey={noticeKey}
              onDismiss={() => {
                dismissed.current = noticeKey;
              }}
            >
              <p role="alert">{analysisError}</p>
            </FloatingFeedback>
          )
        : status && (
            <p className="term-status" role="status">
              {status}
            </p>
          )}
      <div className="term-bricks">
        {terms.map((t) => (
          <button
            className="term-brick"
            type="button"
            key={t.id}
            aria-pressed={selected === t.id}
            data-mastered={mastered.includes(t.id)}
            onClick={(event) => {
              anchor.current = event.currentTarget;
              setReveal((n) => n + 1);
              setSelected(t.id);
              reading.termsSelected = t.id;
              if (state.preferences.jumpOnClick && !locked) {
                // 复用容器的错误反馈及 owner 校验，始终携带点击时的聊天身份。
                void action({ action: 'locate', id: t.id, context: state.context }).catch(() => {});
              }
            }}
          >
            {t.name}
          </button>
        ))}
      </div>
    </div>
  );
}
