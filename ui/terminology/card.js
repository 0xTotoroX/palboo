import { tr, subscribeLocale, getLocale } from '../shared/i18n.js';
/* [INPUT]: 术语、主题/材质偏好、收藏与掌握动作。
 * [OUTPUT]: 已定稿贴字浮层的唯一卡片；无变化的文字更新保留选择范围，两个入口和设置预览共用。
 * [POS]: 呈现名称、释义与分类路径；静态共享图标，不插入不受信任 HTML。
 * [PROTOCOL]: 变更时更新此头部，然后检查 AGENTS.md。 */
import { iconSvg } from '../shared/icons/index.js';
import { attachCardAppearance } from './appearance.js';
import { createFloatingFeedback } from '../shared/floating-feedback-dom.js';
export const cardStyles = `
.term-card{box-sizing:border-box;width:348px;max-width:100%;padding:13px 14px 10px;border:0;border-radius:14px;color:var(--term-fg,#202020);background:var(--term-bg,#fafafa);box-shadow:0 0 0 .5px var(--term-border,#dedee3),0 1px 2px #0000000d,0 16px 36px -14px #0000004d;font:var(--term-font-weight,400) var(--term-font-size,16px)/var(--term-line-height,1.6) var(--term-font-family,system-ui,-apple-system,sans-serif);letter-spacing:var(--term-letter-spacing,normal);overflow-wrap:anywhere;text-align:left;position:relative}
.term-card header{display:flex;align-items:baseline;gap:7px;flex-wrap:wrap;min-width:0}.term-card strong{font-family:var(--term-title-family,inherit);font-size:var(--term-title-size,1em);line-height:inherit;font-weight:var(--term-title-weight,600);letter-spacing:inherit}.term-card small{font-family:var(--term-title-family,inherit);font-size:var(--term-title-size,1em);line-height:inherit;font-weight:var(--term-font-weight,400);letter-spacing:inherit;color:var(--term-muted,#72727b)}.term-card p{margin:6px 0 0;font-size:1em;line-height:inherit;text-indent:2em}.term-card footer{display:flex;align-items:flex-end;flex-wrap:nowrap;justify-content:flex-end;gap:8px 12px;margin-top:16px}.term-category{flex:1 1 0;min-width:0;align-self:center;color:var(--term-muted);font-size:max(11px,.75em);line-height:1.5;white-space:normal;overflow-wrap:anywhere}.term-actions{display:flex;flex-shrink:0;gap:2px;margin-left:auto}
.term-action{position:relative;display:inline-flex}.term-action button{display:grid;place-items:center;width:32px;height:32px;padding:0;border:0;border-radius:9px;background:transparent;color:var(--term-muted,#72727b);cursor:pointer;transition:color 150ms,background-color 150ms,transform 120ms}.term-action button svg{width:18px;height:18px}.term-action button:hover{color:var(--term-fg,#202020);background:var(--term-hover,#0000000d)}.term-action button[aria-pressed=true]{color:var(--term-accent,currentColor);background:color-mix(in srgb,var(--term-accent,currentColor) 12%,transparent)}.term-action button:active{transform:scale(.94)}.term-action button:focus-visible{outline:2px solid var(--term-accent,currentColor);outline-offset:2px}.term-action button:disabled{opacity:.5;cursor:wait}.term-tooltip{position:absolute;bottom:calc(100% + 8px);right:0;padding:5px 8px;border-radius:6px;white-space:nowrap;max-width:260px;font:12px/1.5 system-ui;background:var(--term-fg,#202020);color:var(--term-bg,#fafafa);visibility:hidden;opacity:0;pointer-events:none;z-index:3}.term-action:hover .term-tooltip,.term-action:focus-within .term-tooltip{visibility:visible;opacity:1}
.term-card[data-material=native-glass]{box-shadow:inset 0 1px 0 #ffffff25,inset 0 0 0 .5px #ffffff18,0 16px 36px -14px #0000004d}
@media(pointer:coarse){.term-action button{width:44px;height:44px}}
@media(prefers-reduced-motion:reduce){.term-action button{transition:none}}
`;
let sequence = 0;
export function createCard(term, options = {}) {
  let opts = {
    favorite: false,
    mastered: false,
    locked: false,
    preferences: {},
    appearance: {},
    onFavorite: async (_id, _value) => {},
    onMaster: async (_id, _value) => {},
    ...options,
  };
  let alive = true,
    busy = false,
    failedAction = '',
    errorMessage = '',
    activeNotice = '',
    noticeVisible = false,
    feedback;
  const animations = new Set();
  const card = document.createElement('article');
  card.className = 'term-card';
  card.dataset.style = 'attached';
  card.setAttribute('role', 'dialog');
  const header = document.createElement('header'),
    name = document.createElement('strong'),
    english = document.createElement('small');
  header.append(name, english);
  const definition = document.createElement('p'),
    footer = document.createElement('footer'),
    category = document.createElement('div'),
    actions = document.createElement('div'),
    error = document.createElement('div');
  category.className = 'term-category';
  category.setAttribute('aria-label', tr('分类路径'));
  actions.className = 'term-actions';
  footer.append(category, actions);
  error.id = `buddy-term-error-${++sequence}`;
  error.setAttribute('role', 'alert');
  const controls = {};
  for (const action of ['favorite', 'mastered']) {
    const wrapper = document.createElement('span');
    wrapper.className = 'term-action';
    const button = document.createElement('button');
    button.type = 'button';
    button.dataset.action = action;
    const tip = document.createElement('span');
    tip.className = 'term-tooltip';
    tip.id = `buddy-term-tip-${++sequence}`;
    tip.setAttribute('role', 'tooltip');
    button.setAttribute('aria-describedby', tip.id);
    wrapper.append(button, tip);
    actions.append(wrapper);
    controls[action] = { button, tip };
    button.addEventListener('click', async () => {
      if (busy || opts.locked) return;
      const tree = button.getRootNode();
      const hadFocus =
        (tree instanceof Document || tree instanceof ShadowRoot) && tree.activeElement === button;
      busy = true;
      failedAction = '';
      errorMessage = '';
      render();
      const value = !opts[action];
      try {
        await (action === 'favorite' ? opts.onFavorite : opts.onMaster)(term.id, value);
        if (!alive) return;
        opts[action] = value;
        render();
        document.dispatchEvent(new Event('buddy-terminology-change'));
        if (!matchMedia('(prefers-reduced-motion: reduce)').matches) {
          const anim = button.animate(
            [
              { transform: 'scale(.86)' },
              { transform: 'scale(1.07)', offset: 0.55 },
              { transform: 'scale(1)' },
            ],
            { duration: 260, easing: 'cubic-bezier(.3,.9,.3,1)' },
          );
          animations.add(anim);
          anim.finished.finally(() => animations.delete(anim)).catch(() => {});
        }
      } catch (e) {
        failedAction = action;
        const message = e?.message || '';
        const unconfirmed =
          e instanceof TypeError ||
          e instanceof SyntaxError ||
          e?.name === 'AbortError' ||
          message === '桌面连接已断开' ||
          message === tr('桌面连接已断开') ||
          /超时|timed out|timeout/i.test(message);
        errorMessage = unconfirmed
          ? '保存结果未确认，请在「{{filter}}」中核对该术语。'
          : '保存失败，请重试';
      } finally {
        busy = false;
        if (alive) {
          render();
          if (failedAction && hadFocus && document.activeElement === document.body)
            button.focus({ preventScroll: true });
        }
      }
    });
  }
  card.append(header, definition, footer);
  const appearance = attachCardAppearance(card);
  function text(node, value) {
    if (node.textContent !== value) node.textContent = value;
  }
  function syncFeedback(message) {
    if (!message) {
      if (noticeVisible) feedback?.hide();
      activeNotice = '';
      noticeVisible = false;
      return;
    }
    if (!card.isConnected) return;
    if (!feedback) {
      // Anchor beside the scrollable card, in the same shadow root and popover.
      card.closest('.term-popover')?.setAttribute('data-feedback-host', '');
      feedback = createFloatingFeedback(card, {
        onDismiss: () => {
          noticeVisible = false;
          render();
        },
      });
      feedback.content.append(error);
    }
    const surface = feedback.content.parentElement;
    for (const [name, value] of [
      ['--paper', '--term-bg'],
      ['--ink', '--term-fg'],
      ['--danger', '--term-danger'],
    ]) {
      surface.style.setProperty(name, card.style.getPropertyValue(value));
    }
    surface.style.colorScheme = card.style.colorScheme;
    if (activeNotice === message) return;
    activeNotice = message;
    noticeVisible = true;
    text(error, message);
    feedback.show();
  }
  function render() {
    card.lang = getLocale();
    category.setAttribute('aria-label', tr('分类路径'));
    card.setAttribute('aria-label', tr('{{value1}}释义', { value1: term.name }));
    text(name, term.name);
    text(english, term.english === term.name ? '' : term.english || '');
    text(definition, term.definition);
    const path = Array.isArray(term.category)
      ? term.category.filter((part) => typeof part === 'string' && part.trim())
      : [];
    text(category, path.join(' › '));
    category.hidden = !path.length;
    const filter = failedAction === 'favorite' ? tr('收藏') : tr('已掌握');
    syncFeedback(errorMessage ? tr(errorMessage, { filter }) : '');
    for (const action of ['favorite', 'mastered']) {
      const { button, tip } = controls[action];
      const chosen = !!opts[action],
        label =
          action === 'favorite'
            ? chosen
              ? tr('取消收藏')
              : tr('收藏术语')
            : chosen
              ? tr('恢复提示')
              : tr('已掌握，不再提示');
      button.setAttribute('aria-label', label);
      button.setAttribute(
        'aria-describedby',
        `${tip.id}${noticeVisible && failedAction === action ? ` ${error.id}` : ''}`,
      );
      button.setAttribute('aria-pressed', String(chosen));
      text(tip, label);
      button.disabled = busy || opts.locked;
      const icon = action === 'favorite' ? (chosen ? 'bookmark-filled' : 'bookmark') : 'check';
      if (button.dataset.icon !== icon) {
        button.innerHTML = iconSvg(icon);
        button.dataset.icon = icon;
      }
    }
  }
  const unsubscribe = subscribeLocale(render);
  render();
  appearance.update(opts.preferences, opts.appearance);
  return Object.assign(card, {
    update(nextTerm, nextOptions = {}) {
      term = nextTerm;
      opts = { ...opts, ...nextOptions };
      appearance.update(opts.preferences, opts.appearance);
      render();
    },
    dispose() {
      alive = false;
      unsubscribe();
      feedback?.destroy();
      if (feedback) card.closest('.term-popover')?.removeAttribute('data-feedback-host');
      appearance.destroy();
      animations.forEach((a) => a.cancel());
      animations.clear();
    },
  });
}
