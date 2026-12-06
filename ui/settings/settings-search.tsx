import { useLocale } from '../shared/use-locale';
import { tr } from '../shared/i18n.js';
/* [INPUT]: Mounted settings labels, explicit page catalog and lazy detail entries.
 * [OUTPUT]: Click-open local label search and original-control navigation; no global shortcut, library editors opt out of indexing private names.
 * [POS]: Presentation only; never indexes input values, credentials or chat content.
 * [PROTOCOL]: 变更时更新此头部，然后检查 AGENTS.md。 */
import { useEffect, useRef, useState, useId } from 'react';
import { pageTitles, pageGroups, pageGroup, type SettingsPage } from './settings-outline';
import { Icon } from '../shared/icons/react';

type Entry = {
  id: string;
  label: string;
  category: SettingsPage;
  context: string;
  keywords: string;
};
const normalize = (text: string) => text.toLocaleLowerCase().replace(/\s+/g, ' ').trim();
const aliases: Record<string, string> = {
  get 'model-organization'() {
    return tr('模型 厂家 分类 分组 常用 手动 自动');
  },
  get 'settings-grokbot'() {
    return tr('Grok Bot BDK 机器人 名单 同步');
  },
  get 'settings-prompt-enhancement'() {
    return tr('prompt 优化 改写 增强 开关');
  },
  get 'api-key'() {
    return tr('API key 密钥');
  },
  get 'base-url'() {
    return tr('URL API 地址 接口');
  },
  get 'host-restart-policy'() {
    return tr('启动 重启 强制 询问');
  },
  get 'settings-app-update'() {
    return tr('检查更新 版本 更新应用');
  },
  get 'settings-performance'() {
    return tr('高级连接选项 排查连接问题 性能监测 调试端口 卡顿');
  },
  get 'connection-pause'() {
    return tr('连接到 Codex 暂停 恢复连接');
  },
  get 'settings-launcher'() {
    return tr('眼睛 菜单栏 小组件 菜单栏眼睛');
  },
  get 'launcher-title'() {
    return tr('眼睛 菜单栏 小组件');
  },
  get 'settings-surfaces-more'() {
    return tr('眼睛 菜单栏 小组件 更多窗口选项');
  },
};
function pageEntries(): Entry[] {
  return pageGroups
    .flatMap((group) => group.pages)
    .filter((category) => category !== 'dev' || document.getElementById('buddy-dev-sources'))
    .map((category) => ({
      id: '',
      label: pageTitles[category],
      category,
      context: '',
      keywords: normalize(
        category === 'agent-delegation'
          ? `${pageTitles[category]} Antigravity palboo Skill ${tr('派活')}`
          : category === 'surfaces'
            ? `${pageTitles[category]} ${tr('眼睛 菜单栏 小组件 菜单栏眼睛 更多窗口选项')}`
            : pageTitles[category],
      ),
    }));
}
function indexSettings(): Entry[] {
  const content = document.querySelector('.settings-content');
  if (!content) return [];
  const seen = new Set<string>();
  const aliasWords = new Map(Object.entries(aliases));
  const sections = new Map<HTMLElement, string>();
  const fields = Array.from(
    content.querySelectorAll('label,h2,summary,button[aria-label]'),
  ).flatMap((node, i) => {
    if (
      node.matches('[data-settings-detail-back]') ||
      node.closest('[data-settings-search-ignore]')
    )
      return [];
    const category = node.closest<HTMLElement>('[data-settings-page]')?.dataset
      .settingsPage as SettingsPage;
    if (!category || !(category in pageTitles)) return [];
    const label = (node.getAttribute('aria-label') || node.textContent || '').trim();
    if (!label || label.length > 90) return [];
    const target =
      node instanceof HTMLLabelElement
        ? (node.htmlFor && document.getElementById(node.htmlFor)) ||
          node.querySelector<HTMLElement>('input,button,select') ||
          node
        : node.matches('.settings-detail-trigger')
          ? node.closest<HTMLElement>('[data-settings-detail][id]') || node
          : node;
    if (!(target instanceof HTMLElement)) return [];
    if (!target.id) {
      let candidate = `buddy-settings-search-${i}`;
      while (document.getElementById(candidate)) candidate += '-field';
      target.id = candidate;
    }
    const id = target.id;
    if (seen.has(id)) return [];
    seen.add(id);
    const section = node.closest('section');
    if (section && !sections.has(section))
      sections.set(section, section.querySelector('h2')?.textContent?.trim() || '');
    const context = (section && sections.get(section)) || '';
    const parentKeys = new Set<string>();
    for (let parent: Element | null = node; parent; parent = parent.parentElement) {
      const words = aliasWords.get(parent.id);
      if (words) parentKeys.add(words);
      if (parent === content) break;
    }
    const targetWords = aliasWords.get(id);
    if (targetWords) parentKeys.add(targetWords);
    return [
      {
        id,
        label,
        category,
        context,
        keywords: normalize(
          `${label} ${context} ${pageTitles[category]} ${[...parentKeys].join(' ')}`,
        ),
      },
    ];
  });
  const details: Entry[] = [
    {
      id: '',
      label: pageTitles.bots,
      category: 'bots',
      context: pageTitles['agent-delegation'],
      keywords: normalize(
        `Grok Bot BDK ${pageTitles['agent-delegation']} ${aliases['settings-grokbot']}`,
      ),
    },
    {
      id: 'settings-library',
      label: tr('词库管理'),
      category: 'terminology',
      context: tr('术语释义'),
      keywords: tr('词库管理 导入 导出'),
    },
    {
      id: 'model-organization',
      label: tr('模型分组'),
      category: 'model-control',
      context: tr('模型切换'),
      keywords: tr('模型分组 厂家 分类'),
    },
  ];
  const labels = new Set<string>();
  return [...fields, ...pageEntries(), ...details].filter((entry) => {
    const key = `${entry.category}:${entry.label}`;
    if (labels.has(key)) return false;
    labels.add(key);
    return true;
  });
}
function searchEntries(entries: Entry[], query: string) {
  const normalized = normalize(query);
  if (!normalized) return [];
  const terms = normalized.split(' ').filter(Boolean);
  return entries
    .filter((entry) => terms.every((term) => entry.keywords.includes(term)))
    .sort(
      (a, b) =>
        Number(!normalize(a.label).includes(normalized)) -
        Number(!normalize(b.label).includes(normalized)),
    )
    .slice(0, 8);
}
export function SettingsSearch({
  navigate,
}: {
  navigate: (page: SettingsPage, hash: string) => void;
}) {
  const locale = useLocale();
  const [query, setQuery] = useState('');
  const [entries, setEntries] = useState<Entry[]>([]);
  const [open, setOpen] = useState(false);
  const dialogRef = useRef<HTMLDialogElement>(null);
  const triggerRef = useRef<HTMLButtonElement>(null);
  const dialogId = useId();
  function show() {
    if (document.querySelector('dialog[open]')) return;
    setQuery('');
    if (dialogRef.current) dialogRef.current.inert = false;
    dialogRef.current?.showModal();
    setOpen(true);
    inputRef.current?.focus();
  }
  function close() {
    dialogRef.current?.close();
    if (dialogRef.current) dialogRef.current.inert = true;
    setOpen(false);
    if (
      !dialogRef.current ||
      getComputedStyle(dialogRef.current)
        .transitionDuration.split(',')
        .every((value) => parseFloat(value) === 0)
    )
      setQuery('');
    triggerRef.current?.focus({ preventScroll: true });
  }
  const inputRef = useRef<HTMLInputElement>(null);
  const resultsRef = useRef<HTMLUListElement>(null);
  useEffect(() => {
    if (!open) return;
    const refresh = () => setEntries(indexSettings());
    refresh();
    const content = document.querySelector('.settings-content');
    const observer = new MutationObserver(refresh);
    if (content) observer.observe(content, { childList: true, characterData: true, subtree: true });
    return () => observer.disconnect();
  }, [open, locale]);
  const results = query.trim() ? searchEntries(entries, query) : pageEntries();
  function select(entry: Entry) {
    close();
    navigate(
      entry.category,
      `#settings-${entry.category}${entry.id ? '/' + encodeURIComponent(entry.id) : ''}`,
    );
  }
  return (
    <div className="settings-search" data-settings-navigation>
      <button
        ref={triggerRef}
        type="button"
        className="settings-search-trigger"
        aria-label={tr('搜索设置')}
        title={tr('搜索设置')}
        aria-haspopup="dialog"
        aria-expanded={open}
        aria-controls={dialogId}
        onClick={show}
      >
        <Icon name="search" />
      </button>
      <dialog
        ref={dialogRef}
        id={dialogId}
        className="settings-search-dialog"
        aria-label={tr('搜索设置')}
        onTransitionEnd={(event) => {
          if (
            event.target === event.currentTarget &&
            event.propertyName === 'opacity' &&
            !event.currentTarget.open
          )
            setQuery('');
        }}
        onCancel={(event) => {
          event.preventDefault();
          close();
        }}
        onClick={(event) => {
          if (event.target === event.currentTarget) {
            const r = event.currentTarget.getBoundingClientRect();
            if (
              event.clientX < r.left ||
              event.clientX > r.right ||
              event.clientY < r.top ||
              event.clientY > r.bottom
            )
              close();
          }
        }}
      >
        <div className="settings-search-input">
          <Icon name="search" />
          <input
            ref={inputRef}
            type="search"
            aria-label={tr('搜索设置')}
            placeholder={tr('搜索设置')}
            value={query}
            aria-controls="settings-search-results"
            onChange={(event) => setQuery(event.target.value)}
            onKeyDown={(event) => {
              if (event.nativeEvent.isComposing || event.nativeEvent.keyCode === 229) return;
              if (event.key === 'Escape') {
                close();
                event.preventDefault();
              }
              if (event.key === 'ArrowDown') {
                resultsRef.current?.querySelector<HTMLButtonElement>('button')?.focus();
                event.preventDefault();
              }
              if (event.key === 'Enter' && results[0]) {
                event.preventDefault();
                select(results[0]);
              }
            }}
          />
          <button type="button" aria-label={tr('关闭搜索')} onClick={close}>
            <Icon name="close" />
          </button>
        </div>
        <ul
          id="settings-search-results"
          aria-label={tr('设置搜索结果')}
          ref={resultsRef}
          onKeyDown={(event) => {
            if (!['ArrowDown', 'ArrowUp', 'Home', 'End'].includes(event.key)) return;
            const buttons = Array.from(event.currentTarget.querySelectorAll('button'));
            const i = buttons.indexOf(document.activeElement as HTMLButtonElement);
            const next =
              event.key === 'Home'
                ? 0
                : event.key === 'End'
                  ? buttons.length - 1
                  : event.key === 'ArrowDown'
                    ? (i + 1) % buttons.length
                    : i - 1;
            if (next < 0) inputRef.current?.focus();
            else buttons[next]?.focus();
            event.preventDefault();
          }}
        >
          {results.map((entry) => (
            <li key={`${entry.category}:${entry.id}`}>
              <button type="button" onClick={() => select(entry)}>
                <span>{entry.label}</span>
                <small>
                  {entry.label === pageTitles[entry.category]
                    ? pageGroup(entry.category).title
                    : [...new Set([pageTitles[entry.category], entry.context])]
                        .filter((text) => text && text !== entry.label)
                        .join(' · ')}
                </small>
              </button>
            </li>
          ))}
          {!results.length && (
            <li className="settings-search-empty" role="status">
              {tr('没有找到设置')}
            </li>
          )}
        </ul>
      </dialog>
    </div>
  );
}
