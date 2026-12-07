import { isFeatureSidebarPage, settingsFeatureGroups } from './feature-groups';
import { useLocale } from '../shared/use-locale';
import { tr } from '../shared/i18n.js';
/* [INPUT]: URL anchors/authenticated entry queries, saved page preference (legacy mode ignored), shared icons and the Dev source widget.
 * [OUTPUT]: Shared sidebar with hoverable groups and a compact click-open folder, plus keyboard navigation, legacy/search/invalid-field routing and reading restoration.
 * [POS]: Presentation state only; never changes backend configuration or remounts forms.
 * [PROTOCOL]: 变更时更新此头部，然后检查 AGENTS.md。 */
import { useEffect, useId, useLayoutEffect, useRef, useState } from 'react';
import { Icon } from '../shared/icons/react';
import { titles, toolTitles } from '../shared/features';
import { useSettingsNavFolder } from './settings-nav-folder';
import {
  CONTENT_SWITCH_MS,
  bindMotionInterrupt,
  disclosureEasing,
  prefersInstantMotion,
} from './settings-motion';
import {
  closeSettingsDetails,
  revealSettingsDetail,
  settingsDetailRouteEvent,
  showSettingsDetail,
  type SettingsDetailRoute,
} from './settings-detail';
export const pageTitles = {
  get backup() {
    return tr('备份与恢复');
  },
  get general() {
    return tr('通用');
  },
  get overview() {
    return tr('总览');
  },
  get outline() {
    return titles.outline;
  },
  get 'prompt-enhancement'() {
    return toolTitles.promptEnhancement;
  },
  get 'agent-delegation'() {
    return toolTitles.agentDelegation;
  },
  get 'chat-archive'() {
    return toolTitles.chatArchive;
  },
  get 'git-history'() {
    return titles['git-history'];
  },
  get prompts() {
    return titles.prompts;
  },
  get next() {
    return titles.next;
  },
  get terminology() {
    return titles.terms;
  },
  get 'task-progress'() {
    return titles['task-progress'];
  },
  get board() {
    return titles.board;
  },
  bots: 'Grok Bot',
  get sites() {
    return titles.sites;
  },
  get 'model-control'() {
    return titles.model;
  },
  get model() {
    return tr('模型服务');
  },
  get connection() {
    return tr('Codex 连接');
  },
  get dev() {
    return tr('开发来源');
  },
};
export type SettingsPage = keyof typeof pageTitles;
export const pageGroups: { title: string; pages: SettingsPage[] }[] = [
  {
    get title() {
      return tr('界面');
    },
    pages: ['overview'],
  },
  {
    get title() {
      return tr('功能');
    },
    pages: settingsFeatureGroups.flatMap((group) => group.pages),
  },
  {
    get title() {
      return tr('系统');
    },
    pages: ['general', 'connection', 'model', 'backup', 'dev'],
  },
];
export const pageGroup = (page: SettingsPage) =>
  pageGroups.find((group) => group.pages.includes(page === 'bots' ? 'agent-delegation' : page))!;
const aliases: Record<string, SettingsPage> = {
  'settings-backup': 'backup',
  'settings-simple': 'overview',
  'settings-features': 'overview',
  'settings-surfaces': 'overview',
  'settings-appearance': 'overview',
  'settings-outline': 'outline',
  'settings-prompt-enhancement': 'prompt-enhancement',
  'settings-token-meter': 'model-control',
  'settings-model-control': 'model-control',
  'model-organization': 'model-control',
  'settings-next': 'next',
  'settings-grokbot': 'bots',
  'settings-sites': 'sites',
  'settings-board': 'board',
  'settings-task-progress': 'task-progress',
  'settings-tasks': 'board',
  'settings-directions': 'next',
  'settings-direction-library': 'next',
  'settings-next-display': 'next',
  'settings-prompts': 'prompts',
  'settings-quick-prompts': 'prompts',
  'settings-terminology': 'terminology',
  'settings-library': 'terminology',
  'settings-jev-advanced': 'next',
  'settings-model': 'model',
  'settings-limits': 'model',
  'settings-capsule': 'overview',
  'settings-fonts': 'overview',
  'settings-launcher': 'overview',
  'settings-startup': 'general',
  'settings-lifecycle-preview': 'general',
  'settings-app-mode': 'general',
  'settings-app-update': 'general',
  'settings-app-development': 'general',
  'settings-performance': 'connection',
  'chat-archive': 'chat-archive',
  'settings-git-history': 'git-history',
  'settings-dev': 'dev',
};
function targetPage(field: string): SettingsPage | undefined {
  if (aliases[field]) return aliases[field];
  if (
    /^(provider|protocol|base-url|api-key(?:-env)?|model|max-input|max-output|context-scope|timeout)$/.test(
      field,
    )
  )
    return 'model';
  if (/^(font-|theme-|appearance-placement$)/.test(field)) return 'overview';
  if (/^launcher-(click|double|context)-action$/.test(field)) return 'overview';
  if (field === 'model-levels') return 'model-control';
  if (
    /^(edge-|placement-|main-|dock-width|sidebar-|window-pinning|settings-window|settings-sidebar|settings-surfaces-more|feature-placements|layout-presets)/.test(
      field,
    )
  )
    return 'overview';
  if (/^quick-prompt/.test(field)) return 'prompts';
  if (/^app-mode(?:-|$)|^app-update-|^startup-|^settings-lifecycle-more$/.test(field))
    return 'general';
  if (
    /^(cdp-endpoint|target|host-restart-policy|performance-monitoring|connection-diagnostics|connection-troubleshooting|connection-pause)$/.test(
      field,
    )
  )
    return 'connection';
  if (/^(board-groups|board-reminders-sync|reminders-)/.test(field)) return 'board';
  if (
    /^(term-behavior|term-appearance|term-material|term-custom-color|terms-jump-on-click)$/.test(
      field,
    )
  )
    return 'terminology';
  if (/^backup-/.test(field)) return 'backup';
  if (/^chat-archive-/.test(field)) return 'chat-archive';
  if (/^settings-side-chat-/.test(field)) return 'overview';
  if (/^settings-bot-setup$/.test(field)) return 'bots';
  if (/^(generation-mode|direction-|jev-|suggestion-)/.test(field)) return 'next';
  return undefined;
}
const legacyTargets: Record<string, string> = {
  'settings-appearance': 'settings-surface-materials',
  'settings-prompts': 'settings-quick-prompts',
  'settings-board': 'settings-tasks',
  'settings-dev': 'settings-dev-content',
};
const storage = (kind: 'localStorage' | 'sessionStorage', key: string) => {
  try {
    return window[kind].getItem(key) || '';
  } catch {
    return '';
  }
};
function remember(kind: 'localStorage' | 'sessionStorage', key: string, value: string) {
  try {
    window[kind].setItem(key, value);
  } catch {}
}
function savedPage(): SettingsPage {
  const value =
    storage('sessionStorage', 'buddy-settings-page') ||
    storage('sessionStorage', 'buddy-settings-detail-page');
  return value in pageTitles ? (value as SettingsPage) : aliases['settings-' + value] || 'overview';
}
function settingsHash() {
  if (location.hash.startsWith('#settings-')) return location.hash;
  switch (new URLSearchParams(location.search).get('open')) {
    case 'sites':
      return '#settings-sites';
    case 'agent-delegation':
      return '#settings-agent-delegation';
    case 'layout-presets':
      return '#settings-overview/layout-presets';
    default:
      return location.hash;
  }
}
function fromHash() {
  const [section, field = ''] = settingsHash().slice(1).split('/');
  let decoded = field;
  try {
    decoded = decodeURIComponent(field);
  } catch {}
  const fieldPage = targetPage(decoded);
  if (fieldPage) return { page: fieldPage };
  const page =
    aliases[section] ||
    (section.replace(/^settings-/, '') in pageTitles
      ? (section.replace(/^settings-/, '') as SettingsPage)
      : null);
  return page ? { page } : null;
}
let revealedField = 0;
export function isSystemSetting(id: string) {
  return id === 'interface-language' || id === 'settings-advanced';
}
export function revealSettingsField(target: HTMLElement) {
  revealSettingsDetail(target);
  if (!target.id) target.id = `buddy-settings-invalid-${++revealedField}`;
  const owner = target.closest<HTMLElement>('[data-settings-page]')?.dataset.settingsPage;
  if (owner && owner in pageTitles && !target.getClientRects().length) {
    document.dispatchEvent(
      new CustomEvent('buddy-settings-reveal', { detail: { page: owner, id: target.id } }),
    );
  } else {
    const concealed = !!target.closest('[data-settings-detail-panel][hidden]');
    showSettingsDetail(target, false).focus({ preventScroll: true });
    if (concealed) requestAnimationFrame(() => reportInvalidField(target));
  }
}
function reportInvalidField(target: HTMLElement) {
  if (
    (target instanceof HTMLInputElement ||
      target instanceof HTMLSelectElement ||
      target instanceof HTMLTextAreaElement) &&
    target.matches(':invalid')
  )
    target.reportValidity();
}
export function useSettingsPage(ready: boolean) {
  const [selection, setSelection] = useState(() => ({
    ...(fromHash() || { page: savedPage() }),
    hash: settingsHash(),
  }));
  const { page, hash } = selection;
  const [dev, setDev] = useState(false);
  const [advancedLink, setAdvancedLink] = useState('');
  const positions = useRef(new Map<string, number>());
  const current = useRef(selection);
  function select(next: { page: SettingsPage }, hash: string, forceFocus = false) {
    const previous = current.current;
    if (previous.page === next.page && previous.hash === hash) {
      if (!forceFocus || !hash.includes('/')) return;
      current.current = { ...previous };
      setSelection(current.current);
      return;
    }
    if (!document.querySelector('[data-settings-detail-open]'))
      positions.current.set(previous.page, window.scrollY);
    closeSettingsDetails({ focus: next.page === previous.page, navigate: false });
    current.current = { page: next.page, hash };
    setSelection(current.current);
  }
  function navigate(next: SettingsPage, hash: string) {
    if (location.hash !== hash) history.pushState({ buddySettings: { page: next } }, '', hash);
    select({ page: next }, hash, true);
  }
  useEffect(() => {
    const scrollRestoration = history.scrollRestoration;
    history.scrollRestoration = 'manual';
    const change = () => {
      const next = fromHash() || history.state?.buddySettings;
      if (next) select(next, settingsHash());
    };
    const reveal = (event: Event) => {
      const { page, id } = (event as CustomEvent<{ page: SettingsPage; id: string }>).detail;
      navigate(page, `#settings-${page}/${encodeURIComponent(id)}`);
    };
    const detailRoute = (event: Event) => {
      const { action, entry, target } = (event as CustomEvent<SettingsDetailRoute>).detail;
      const owner = entry.closest<HTMLElement>('[data-settings-page]')?.dataset.settingsPage;
      const page = owner && owner in pageTitles ? (owner as SettingsPage) : current.current.page;
      if (!entry.closest('.settings-content') || !entry.id) return;
      event.preventDefault();
      if (action === 'back') {
        if (history.state?.buddySettings?.detailEntry === entry.id) {
          history.back();
        } else {
          const hash = `#settings-${page}`;
          history.replaceState({ buddySettings: { page } }, '', hash);
          select({ page }, hash);
        }
        return;
      }
      const hash = `#settings-${page}/${encodeURIComponent(target.id || entry.id)}`;
      if (location.hash !== hash) {
        history.pushState({ buddySettings: { page, detailEntry: entry.id } }, '', hash);
        select({ page }, hash);
      } else {
        showSettingsDetail(target, false).focus({ preventScroll: true });
      }
    };
    document.addEventListener('buddy-settings-reveal', reveal);
    document.addEventListener(settingsDetailRouteEvent, detailRoute);
    window.addEventListener('hashchange', change);
    window.addEventListener('popstate', change);
    return () => {
      history.scrollRestoration = scrollRestoration;
      document.removeEventListener('buddy-settings-reveal', reveal);
      document.removeEventListener(settingsDetailRouteEvent, detailRoute);
      window.removeEventListener('hashchange', change);
      window.removeEventListener('popstate', change);
    };
  }, []);
  useLayoutEffect(() => {
    current.current = selection;
    // An existing tab is reusable for this deep link only while it still shows delegation.
    const url = new URL(location.href);
    if (page !== 'agent-delegation' && url.searchParams.get('open') === 'agent-delegation') {
      url.searchParams.delete('open');
      history.replaceState(history.state, '', url);
    }
    if (history.state?.buddySettings?.page !== page)
      history.replaceState({ ...history.state, buddySettings: { page } }, '', location.href);
    remember('sessionStorage', 'buddy-settings-page', page);
    if (!document.querySelector('[data-settings-detail-open]'))
      window.scrollTo({ top: positions.current.get(page) || 0, behavior: 'instant' });
    const [section, encodedField] = hash.slice(1).split('/');
    let field = encodedField;
    try {
      field = decodeURIComponent(encodedField || '');
    } catch {
      /* Preserve malformed legacy fragments. */
    }
    if (field?.startsWith('typography-settings-')) field = 'settings-fonts';
    const requested =
      field ||
      legacyTargets[section] ||
      (aliases[section] === page && !(section.replace(/^settings-/, '') in pageTitles)
        ? section
        : '');
    const target = ['settings-sidebar-pages', 'sidebar-new-chat', 'sidebar-dots'].includes(
      requested,
    )
      ? 'settings-surfaces'
      : requested;
    if (!target || (!ready && !isSystemSetting(target))) return;
    const focusTarget = () => {
      let node = document.getElementById(target);
      if (!node) return false;
      if (node.closest('[data-settings-advanced-only][hidden]')) {
        if (node.closest('.settings-app[data-settings-advanced="false"]')) {
          setAdvancedLink(hash);
          return true;
        }
        return false;
      }
      setAdvancedLink((link) => (link === hash ? '' : link));
      const owner = node.closest<HTMLElement>('[data-settings-page]')?.dataset.settingsPage;
      if (owner && owner in pageTitles && owner !== page) {
        navigate(owner as SettingsPage, `#settings-${owner}/${encodeURIComponent(target)}`);
        return true;
      }
      const entry = node.closest<HTMLElement>('[data-settings-detail]');
      const entryTarget = entry === node;
      node = showSettingsDetail(node, false);
      if (node.matches('select[id^="placement-"]')) {
        const collapsedAction = node.closest('.settings-feature-switch-actions[hidden]');
        if (collapsedAction || node.matches(':disabled')) {
          if (!collapsedAction && node.closest('[aria-busy="true"]')) return false;
          const row = node.closest('.settings-row');
          node =
            row?.querySelector<HTMLElement>('[role="switch"]:not(:disabled)') ||
            row?.querySelector<HTMLElement>('.settings-feature-link') ||
            node;
        }
      }
      if (node.closest('[hidden]')) return false;
      for (let parent: HTMLElement | null = node; parent; parent = parent.parentElement)
        if (parent instanceof HTMLDetailsElement) parent.open = true;
      let focusEl = node;
      if (node instanceof HTMLDetailsElement) {
        const interactive =
          'button:not(:disabled), input:not(:disabled), select:not(:disabled), textarea:not(:disabled), a[href]';
        focusEl =
          node.querySelector<HTMLElement>(`[data-settings-focus-target] :is(${interactive})`) ||
          node.querySelector<HTMLElement>(`.settings-disclosure-content :is(${interactive})`) ||
          node.querySelector<HTMLElement>(':scope > summary') ||
          node;
      }
      if (!focusEl.hasAttribute('tabindex') && !focusEl.matches('input,select,button,a,summary'))
        focusEl.tabIndex = -1;
      focusEl.focus({ preventScroll: true });
      if (!entryTarget && !focusEl.closest('.settings-header'))
        focusEl.scrollIntoView({ behavior: 'instant', block: 'center' });
      reportInvalidField(focusEl);
      return true;
    };
    // Detail navigation may synchronously reveal a mounted React field. Run after
    // this commit so its state can settle before focus, including initial deep links.
    let disposed = false;
    const attempt = () => {
      if (!disposed && focusTarget()) observer.disconnect();
    };
    const observer = new MutationObserver(attempt);
    observer.observe(document.body, {
      childList: true,
      subtree: true,
      attributes: true,
      attributeFilter: ['hidden', 'disabled', 'aria-busy'],
    });
    queueMicrotask(attempt);
    const timer = setTimeout(() => observer.disconnect(), 5000);
    return () => {
      disposed = true;
      observer.disconnect();
      clearTimeout(timer);
    };
  }, [selection, ready]);
  useLayoutEffect(() => {
    let attachedHost: HTMLElement | null = null;
    const attach = () => {
      const host = document.getElementById('buddy-dev-sources'),
        slot = document.getElementById('settings-dev-content');
      if (host && slot) {
        attachedHost = host;
        if (host.parentNode !== slot) {
          slot.append(host);
          const details = host.shadowRoot?.querySelector('details');
          if (details) details.open = true;
        }
        setDev(true);
      }
    };
    attach();
    const observer = new MutationObserver(attach);
    observer.observe(document.body, { childList: true, subtree: true });
    return () => {
      observer.disconnect();
      // React may already have detached the slot during a hot reload. Keep the actual node.
      if (attachedHost) document.body.prepend(attachedHost);
    };
  }, []);

  return { page, dev, navigate, advancedLink: advancedLink === hash && !!hash };
}

function focusDirectoryLink(menu: HTMLElement, link: HTMLElement) {
  link.focus({ preventScroll: true });
  const row = link.getBoundingClientRect();
  const bounds = menu.getBoundingClientRect();
  if (row.top < bounds.top) menu.scrollTop += row.top - bounds.top;
  else if (row.bottom > bounds.bottom) menu.scrollTop += row.bottom - bounds.bottom;
}

export function SettingsOutline({
  page,
  dev = false,
  navigate,
  onMenuSelect,
}: {
  page: SettingsPage;
  dev?: boolean;
  navigate: (page: SettingsPage, hash: string) => void;
  onMenuSelect?: () => void;
}) {
  useLocale();
  const group = pageGroup(page);
  const activePage = page === 'bots' ? 'agent-delegation' : page;
  const currentGroup = settingsFeatureGroups.find((group) =>
    group.pages.some((id) => id === activePage),
  )?.pages[0];
  const [directory, setDirectory] = useState({ page, expanded: currentGroup });
  if (directory.page !== page) setDirectory({ page, expanded: currentGroup });
  const groupHover = useRef<number | undefined>(undefined);
  function cancelGroupHover() {
    window.clearTimeout(groupHover.current);
    groupHover.current = undefined;
  }
  useEffect(() => cancelGroupHover, [page]);
  const [open, setOpen] = useState(false);
  const [detailOpen, setDetailOpen] = useState(false);
  const menuId = useId();
  const root = useRef<HTMLElement>(null);
  const trigger = useRef<HTMLButtonElement>(null);
  const links = useRef<HTMLDivElement>(null);
  const folderPath = useSettingsNavFolder(open, trigger, links);
  useLayoutEffect(() => {
    // A detail owns its own h1. Its parent title stays available as a directory button.
    const content = root.current?.parentElement?.querySelector('.settings-content');
    if (!content) return;
    const sync = () => setDetailOpen(!!content.querySelector('[data-settings-detail-open]'));
    const observer = new MutationObserver(sync);
    observer.observe(content, {
      subtree: true,
      attributes: true,
      attributeFilter: ['data-settings-detail-open'],
    });
    sync();
    return () => observer.disconnect();
  }, [page]);
  const indicator = useRef<HTMLSpanElement>(null);
  const indicatorBox = useRef<{
    left: number;
    top: number;
    width: number;
    height: number;
    parentWidth: number;
  } | null>(null);
  const indicatorActive = useRef<{ cancel: () => void; animation: Animation } | null>(null);
  const previousPage = useRef(page);
  const focusedLink = useRef<HTMLElement | null>(null);
  const close = () => {
    setOpen(false);
    trigger.current?.focus({ preventScroll: true });
  };
  useEffect(
    () => () => {
      indicatorActive.current?.cancel();
      indicatorActive.current = null;
    },
    [],
  );
  useLayoutEffect(() => {
    const container = links.current;
    const pill = indicator.current;
    const beforePage = previousPage.current;
    previousPage.current = page;
    if (!container || !pill) return;

    const finishGlide = () => {
      indicatorActive.current?.cancel();
      indicatorActive.current = null;
      pill.hidden = true;
      delete container.dataset.navGliding;
    };

    const readLinkBox = (target: HTMLElement) => {
      const box = target.getBoundingClientRect();
      const parent = container.getBoundingClientRect();
      return {
        left: box.left - parent.left - container.clientLeft + container.scrollLeft,
        top: box.top - parent.top - container.clientTop + container.scrollTop,
        width: box.width,
        height: box.height,
        parentWidth: parent.width,
      };
    };

    const narrow = matchMedia('(max-width: 640px)');
    const current = container.querySelector<HTMLElement>(
      '[data-current-branch], [aria-current="page"]',
    );
    if (!current || narrow.matches || !container.getClientRects().length) {
      finishGlide();
      indicatorBox.current = null;
      return;
    }

    const from = indicatorActive.current ? readLinkBox(pill) : indicatorBox.current;
    finishGlide();
    const to = readLinkBox(current);
    indicatorBox.current = to;

    const media = matchMedia('(prefers-reduced-motion: reduce)');
    if (
      beforePage === page ||
      !from ||
      !from.width ||
      !to.width ||
      Math.abs(from.parentWidth - to.parentWidth) >= 1 ||
      (Math.abs(from.top - to.top) < 1 && Math.abs(from.left - to.left) < 1) ||
      prefersInstantMotion(media)
    )
      return;

    Object.assign(pill.style, {
      left: `${to.left}px`,
      top: `${to.top}px`,
      width: `${to.width}px`,
      height: `${to.height}px`,
      borderRadius: getComputedStyle(current).borderRadius,
    });
    container.dataset.navGliding = 'true';
    pill.hidden = false;

    const animation = pill.animate(
      [
        {
          transform: `translate(${from.left - to.left}px, ${from.top - to.top}px) scale(${from.width / to.width}, ${from.height / to.height})`,
        },
        { transform: 'none' },
      ],
      { duration: CONTENT_SWITCH_MS, easing: disclosureEasing(container) },
    );
    const hidePill = () => {
      pill.hidden = true;
      delete container.dataset.navGliding;
    };
    const cancel = bindMotionInterrupt({
      animations: [animation],
      media,
      extraMedia: narrow,
      resize: true,
      onInterrupt: () => {
        indicatorActive.current = null;
        hidePill();
      },
      onFinish: () => {
        if (indicatorActive.current?.animation !== animation) return;
        indicatorActive.current = null;
        hidePill();
      },
    });
    indicatorActive.current = { cancel, animation };
  }, [page, directory.expanded]);
  useLayoutEffect(() => {
    // The closing folder finishes drawing after its links stop accepting input.
    const menu = links.current;
    if (menu) {
      menu.inert = !open && matchMedia('(max-width: 640px)').matches;
      const current =
        open && menu.querySelector<HTMLElement>('[data-current-branch], [aria-current="page"]');
      if (current) focusDirectoryLink(menu, current);
    }
  }, [open]);
  useEffect(() => setOpen(false), [page]);
  useEffect(() => {
    // Keep this threshold aligned with settings-layout.css.
    const narrow = matchMedia('(max-width: 640px)');
    const resize = () => {
      // CSS can hide the focused link before the media-query event reaches React.
      const hiddenFocus =
        document.activeElement === document.body &&
        focusedLink.current &&
        !focusedLink.current.getClientRects().length;
      if (links.current) links.current.inert = narrow.matches;
      if (root.current?.contains(document.activeElement) || hiddenFocus) {
        const target = narrow.matches
          ? trigger.current
          : links.current?.querySelector<HTMLElement>(
              '[data-current-branch], [aria-current="page"]',
            );
        target?.focus({ preventScroll: true });
      }
      setOpen(false);
    };
    narrow.addEventListener('change', resize);
    return () => narrow.removeEventListener('change', resize);
  }, []);
  useEffect(() => {
    if (!open) return;
    const outside = (event: Event) => {
      if (
        event.target instanceof Node &&
        (!root.current?.contains(event.target) ||
          (event.type === 'pointerdown' && event.target === root.current))
      )
        setOpen(false);
    };
    const escape = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        event.preventDefault();
        close();
      }
    };
    document.addEventListener('pointerdown', outside, true);
    document.addEventListener('focusin', outside);
    document.addEventListener('keydown', escape);
    return () => {
      document.removeEventListener('pointerdown', outside, true);
      document.removeEventListener('focusin', outside);
      document.removeEventListener('keydown', escape);
    };
  }, [open]);
  const renderLink = (id: SettingsPage) => (
    <a
      key={id}
      href={`#settings-${id}`}
      aria-current={activePage === id ? 'page' : undefined}
      onClick={(event) => {
        if (event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
        event.preventDefault();
        if (open) close();
        onMenuSelect?.();
        navigate(id, event.currentTarget.hash);
      }}
    >
      <span>{pageTitles[id]}</span>
    </a>
  );
  return (
    <nav
      ref={root}
      aria-label={tr('设置分类')}
      className="settings-nav"
      data-open={open}
      data-settings-navigation
      onKeyDownCapture={cancelGroupHover}
      onFocusCapture={(event) => (focusedLink.current = event.target)}
      onBlurCapture={(event) => {
        if (event.relatedTarget || event.target.getClientRects().length) focusedLink.current = null;
      }}
    >
      <h1 className="settings-nav-heading" role={detailOpen ? 'presentation' : undefined}>
        <button
          ref={trigger}
          type="button"
          className="settings-nav-trigger"
          aria-expanded={open}
          aria-controls={menuId}
          onClick={() => setOpen(!open)}
          onKeyDown={(event) => {
            if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
              event.preventDefault();
              setOpen(true);
            }
          }}
        >
          <span className="settings-nav-current">{pageTitles[page]}</span>
        </button>
      </h1>
      <svg className="settings-nav-folder" aria-hidden="true" focusable="false">
        <path ref={folderPath} vectorEffect="non-scaling-stroke" />
      </svg>
      <div
        id={menuId}
        ref={links}
        className="settings-category-links"
        onKeyDown={(event) => {
          if (!open || !['ArrowDown', 'ArrowUp', 'Home', 'End'].includes(event.key)) return;
          event.preventDefault();
          const items = Array.from(
            event.currentTarget.querySelectorAll<HTMLElement>('a, button'),
          ).filter((item) => item.getClientRects().length);
          const index = items.indexOf(document.activeElement as HTMLAnchorElement);
          const next =
            event.key === 'Home'
              ? 0
              : event.key === 'End'
                ? items.length - 1
                : (index + (event.key === 'ArrowDown' ? 1 : -1) + items.length) % items.length;
          if (items[next]) focusDirectoryLink(event.currentTarget, items[next]);
        }}
      >
        <span ref={indicator} className="settings-nav-indicator" aria-hidden="true" hidden />
        {pageGroups.map((item) => (
          <section
            key={item.title}
            className="settings-nav-group"
            data-active={item === group}
            aria-label={item.title}
          >
            <h2>{item.title}</h2>
            <div className="settings-nav-children">
              {item.pages.some(isFeatureSidebarPage)
                ? settingsFeatureGroups.map((group) => {
                    const sidebarPages = group.pages.filter(isFeatureSidebarPage);
                    if (!sidebarPages.length) return null;
                    const key = group.pages[0];
                    const expanded = directory.expanded === key;
                    const listId = `${menuId}-${key}`;
                    return (
                      <div className="settings-nav-feature-group" key={key}>
                        <button
                          type="button"
                          className="settings-nav-disclosure"
                          aria-expanded={expanded}
                          aria-controls={listId}
                          data-current-branch={currentGroup === key && !expanded ? '' : undefined}
                          onPointerMove={(event) => {
                            if (
                              event.pointerType !== 'mouse' ||
                              event.buttons ||
                              expanded ||
                              groupHover.current !== undefined ||
                              !matchMedia('(width > 640px)').matches
                            )
                              return;
                            // Wait through pass-through movement. Layout shifts alone don't reopen a group.
                            groupHover.current = window.setTimeout(() => {
                              groupHover.current = undefined;
                              if (
                                matchMedia('(width > 640px)').matches &&
                                !links.current?.querySelector(
                                  '.settings-nav-subpages :focus-visible',
                                )
                              )
                                setDirectory({ page, expanded: key });
                            }, 150);
                          }}
                          onPointerLeave={cancelGroupHover}
                          onClick={() => {
                            cancelGroupHover();
                            setDirectory({ page, expanded: expanded ? undefined : key });
                          }}
                        >
                          {group.title}
                        </button>
                        <div id={listId} className="settings-nav-subpages" hidden={!expanded}>
                          {sidebarPages.map(renderLink)}
                        </div>
                      </div>
                    );
                  })
                : item.pages.filter((id) => id !== 'dev' || dev || page === 'dev').map(renderLink)}
            </div>
          </section>
        ))}
      </div>
    </nav>
  );
}
