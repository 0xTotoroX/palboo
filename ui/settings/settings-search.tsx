import { useLocale } from '../shared/use-locale';
import { tr } from '../shared/i18n.js';
/* [INPUT]: Mounted settings labels, explicit page catalog and lazy detail entries.
 * [OUTPUT]: Click-open local label search and original-control navigation; no global shortcut, library editors opt out of indexing private names.
 * [POS]: Presentation only; never indexes input values, credentials or chat content.
 * [PROTOCOL]: 变更时更新此头部，然后检查 AGENTS.md。 */
import { useEffect, useRef, useState, useId } from 'react';
import {
  pageTitles,
  pageGroups,
  pageGroup,
  targetPage,
  visiblePage,
  type SettingsPage,
} from './settings-outline';
import { Icon } from '../shared/icons/react';

type Entry = {
  id: string;
  label: string;
  category: SettingsPage;
  context: string;
  keywords: string;
  directKeywords: string;
  isPage?: boolean;
};
const normalize = (text: string) => text.toLocaleLowerCase().replace(/\s+/g, ' ').trim();
const pageOrder = new Map<SettingsPage, number>(
  pageGroups.flatMap((group) => group.pages).map((page, index) => [page, index]),
);
// Search both languages regardless of the interface language. These aliases are never displayed.
const pageAliases: Partial<Record<SettingsPage, string>> = {
  'model-control': '模型快切 快切 模型列表 deck model deck quick switch model switcher',
  overview:
    '布局与位置 功能开关 外观与字体 主界面 预设 侧栏 页面浮层 桌面窗口 贴边 刘海 工作台位置 总开关 启用 停用 layout placement features switches appearance typography',
  outline: '大纲 目录 outline toc',
  next: '下一步 建议 方向 stepwise jev suggestions directions',
  prompts: '提示词 快捷指令 常用语 quick prompts phrases',
  'prompt-enhancement': 'prompt 优化 改写 增强 开关 prompt enhance rewrite',
  terminology: '术语 词库 高亮 terminology glossary dictionary',
  sites: '阅读 笔记 网页 网站 文件夹 obsidian notes web reader vault folder',
  board: '待办 清单 看板 提醒事项 tasks todo checklist board reminders',
  'task-progress': '进度 任务进度 task progress',
  'agent-delegation':
    'Antigravity palboo Skill Grok Bot 派活 委派 插件 钩子 delegation plugin hook',
  bots: 'Grok Bot BDK 机器人 名单 同步 接入 bot roster sync',
  'chat-archive': '归档 历史 清理 archive history cleanup',
  'git-history': 'Git 提交 分支 工作树 commit branch worktree diff',
  lifecycle: '启动与退出提示 菜单栏 自动弹出 提示方式 提示材质 lifecycle startup quit notice',
  general:
    '语言 高级设置 启动 运行模式 开发模式 更新 版本 language advanced startup mode update version',
};
// Direct aliases bound only to an element's own ID (never propagated to unrelated descendants).
const directAliases: Record<string, string> = {
  'model-show-persistent': '持续模式 ∞ persistent mode',
  'model-levels':
    '思考深度 思考等级 思考档 推理深度 推理等级 推理 快切 reasoning depth level effort thinking',
  'model-organization':
    '整理模型列表 模型分组 模型列表 厂家 分类 分组 排序 常用 手动 自动 organize model list group manufacturer',
  'settings-grokbot': 'Grok Bot BDK 机器人 名单 同步 接入',
  'settings-bot-setup': 'Grok Bot BDK 接入 安装 登录 连接 setup connect',
  'settings-prompt-enhancement': 'prompt 优化 改写 增强 开关',
  'api-key': 'API key secret token 密钥',
  'base-url': 'URL API base url endpoint 地址 接口',
  'settings-limits':
    '高级设置 协议 环境变量 超时 最大输入 输出 advanced protocol env timeout limits',
  'host-restart-policy': '启动 重启 强制 询问 自动重开 restart force ask',
  'settings-app-update': '检查更新 版本 更新应用 check update version',
  'connection-diagnostics':
    '高级连接选项 自动重开 强制重开 排查连接问题 advanced connection restart',
  'connection-troubleshooting':
    '排查连接问题 调试端口 窗口 性能监测 卡顿 troubleshoot debug port performance lag',
  'settings-performance': '性能监测 CPU 内存 卡顿 排查 performance monitor cpu memory lag',
  'connection-pause': '连接到 Codex 暂停 恢复连接 pause resume connection',
  'cdp-endpoint': 'CDP 9229 调试端口 端口 地址 debug port endpoint',
  'main-placement':
    '工作台位置 状态栏 菜单栏 内部悬浮 聊天侧栏 独立窗口 workspace position menu bar',
  'settings-window': '更多窗口选项 窗口大小 置顶 more window options',
  'feature-placements': '各功能位置 固定 取消固定 贴边 刘海 feature placements pin edge notch',
  'layout-presets': '布局预设 管理布局预设 预设 layout presets',
  'edge-position': '贴边 刘海 屏幕 边缘 位置 保持展开 edge notch screen position keep open',
  'settings-fonts': '字体 字号 字体族 比例 缩放 font size typography scale',
  'settings-library': '词库管理 导入 导出 新增词条 重置词库 glossary management import export',
  'board-reminders-sync': 'Apple 提醒事项 苹果提醒 同步 授权 列表 分区 apple reminders sync',
  'backup-icloud': 'iCloud 云盘 自动备份 icloud drive automatic backup',
  'backup-export-options': '备份内容选项 加密 密钥 任务数据 export encrypt key task data',
  'app-mode': '运行模式 正式模式 开发模式 源码目录 Node.js run mode release development',
  'interface-language': '语言 界面语言 简体中文 跟随系统 language english',
  'settings-advanced': '高级设置 高级模式 advanced settings mode',
  'startup-mode': '启动状态 启动 沿用上次 默认收起 默认打开 startup restore open closed',
};
function pageEntries(advanced: boolean): Entry[] {
  const dev = !!document.getElementById('buddy-dev-sources');
  return pageGroups
    .flatMap((group) => group.pages)
    .filter((id) => visiblePage(id, advanced, dev) === id)
    .map((category) => {
      const label = pageTitles[category];
      const direct = normalize(`${label} ${pageAliases[category] || ''}`);
      return {
        id: '',
        label,
        category,
        context: '',
        keywords: direct,
        directKeywords: direct,
        isPage: true,
      };
    });
}
const advancedStaticIds = new Set([
  'settings-surface-materials',
  'main-layout',
  'layout-presets',
  'settings-window',
  'dock-width',
  'window-pinning',
  'settings-fonts',
  'interface-language',
  'startup-mode',
  'lifecycle-display',
  'lifecycle-material',
  'app-mode',
  'settings-connection',
  'connection-pause',
  'connection-diagnostics',
  'host-restart-policy',
  'connection-troubleshooting',
  'cdp-endpoint',
  'settings-performance',
  'settings-limits',
  'backup-export-options',
  'settings-dev',
]);

function staticCatalogEntries(advanced: boolean): Entry[] {
  const item = (
    category: SettingsPage,
    id: string,
    label: string,
    context = '',
    extra = '',
  ): Entry => {
    if (advanced && category === 'general') {
      category = targetPage(id) ?? category;
      if (category !== 'general' && context === pageTitles.general) context = '';
    }
    const alias = directAliases[id] || '';
    const direct = normalize(`${label} ${alias} ${extra}`);
    return {
      id,
      label,
      category,
      context,
      directKeywords: direct,
      keywords: normalize(`${direct} ${context} ${pageTitles[category]}`),
    };
  };
  const entries: Entry[] = [
    // Model switcher (async catalog & keep-alive)
    item('model-control', 'model-levels', tr('快切里显示的思考档'), pageTitles['model-control']),
    item(
      'model-control',
      'model-show-persistent',
      tr('显示持续模式入口 ∞'),
      pageTitles['model-control'],
    ),
    item('model-control', 'model-organization', tr('整理模型列表'), pageTitles['model-control']),
    // Overview sections
    item(
      'overview',
      'settings-features',
      tr('功能与位置'),
      pageTitles.overview,
      '功能开关 各功能位置 固定 取消固定 feature switches feature placements',
    ),
    item('overview', 'settings-surfaces', tr('布局与位置'), pageTitles.overview),
    item(
      'overview',
      'main-placement',
      tr('主界面位置'),
      tr('主界面'),
      '侧栏 页面浮层 桌面窗口 sidebar overlay desktop window',
    ),
    item(
      'overview',
      'main-layout',
      tr('主界面布局'),
      tr('主界面'),
      '标签组 上下分栏 左右分栏 自动分栏 tabs vertical horizontal automatic split',
    ),
    item('overview', 'layout-presets', tr('管理布局预设'), tr('主界面')),
    item('overview', 'settings-window', tr('窗口'), pageTitles.overview),
    item(
      'overview',
      'dock-width',
      tr('侧栏宽度'),
      tr('窗口'),
      '宽度 尺寸 width size' + ' sidebar width',
    ),
    item(
      'overview',
      'window-pinning',
      tr('桌面窗口置顶'),
      tr('窗口'),
      '置顶 总在最前 always on top' + ' always on top',
    ),
    item('overview', 'edge-position', tr('贴边 / 刘海位置'), tr('布局与位置')),
    // Appearance & fonts
    item(
      'overview',
      'settings-surface-materials',
      tr('窗口材质'),
      pageTitles.overview,
      `${'材质 哑光 磨砂 液态 纯黑 material matte frosted liquid black'} clear regular material`,
    ),
    item('overview', 'settings-fonts', tr('窗口字体'), pageTitles.overview),
    // Side-chat switches in the Overview feature list
    item(
      'overview',
      'settings-side-chat-handoff-enabled',
      tr('带回原主聊天'),
      tr('对话与模型'),
      `${'侧聊 带回 对话操作 side chat return'} side chat handoff`,
    ),
    item(
      'overview',
      'settings-side-chat-independent-enabled',
      tr('创建独立聊天'),
      tr('对话与模型'),
      `${'侧聊 独立聊天 对话操作 standalone conversation'} side chat independent`,
    ),
    // Next suggestions & quick prompts
    item(
      'next',
      'generation-mode',
      tr('生成方式'),
      tr('建议生成'),
      '自动生成 手动刷新 auto generate manual refresh',
    ),
    item(
      'next',
      'direction-source',
      tr('方向来源'),
      tr('建议生成'),
      `${'自动探索 我来选择 智能挑选 automatic manual smart selection'} Jev`,
    ),
    item(
      'next',
      'settings-direction-library',
      tr('方向库'),
      tr('建议生成'),
      `${'内置方向 我的方向 built-in my directions'} direction library`,
    ),
    item(
      'prompts',
      'quick-prompt-display',
      tr('显示与操作'),
      pageTitles.prompts,
      '仅显示名称 指令执行模式 label only click behavior',
    ),
    item('prompts', 'settings-quick-prompts', tr('提示词列表'), pageTitles.prompts),
    // Terminology
    item(
      'terminology',
      'term-behavior',
      tr('识别与操作'),
      pageTitles.terminology,
      '允许点击分析聊天术语 联网补充 点击术语时跳转到上下文 click analysis web lookup context',
    ),
    item(
      'terminology',
      'term-appearance',
      tr('卡片外观'),
      pageTitles.terminology,
      '术语卡片 背景材质 颜色 card background color',
    ),
    item('terminology', 'settings-library', tr('词库管理'), pageTitles.terminology),
    // Tasks & Bots & Archive
    item(
      'board',
      'board-groups',
      tr('清单分组'),
      pageTitles.board,
      '任务分组 分类 task group category',
    ),
    item('board', 'board-reminders-sync', tr('Apple 提醒事项同步'), pageTitles.board),
    {
      id: '',
      label: pageTitles.bots,
      category: 'bots',
      context: pageTitles['agent-delegation'],
      directKeywords: normalize(`Grok Bot BDK ${directAliases['settings-grokbot']}`),
      keywords: normalize(
        `Grok Bot BDK ${pageTitles['agent-delegation']} ${directAliases['settings-grokbot']}`,
      ),
      isPage: true,
    },
    item('bots', 'settings-bot-setup', tr('接入 Grok Bot'), pageTitles.bots),
    item(
      'chat-archive',
      'chat-archive-filters',
      tr('筛选与保护'),
      pageTitles['chat-archive'],
      '时间 保留条数 归档保护 time retain protection',
    ),
    // System groups are indexed even before General is mounted.
    item('general', 'interface-language', tr('语言'), pageTitles.general),
    item('general', 'settings-advanced', tr('高级设置'), pageTitles.general),
    item('general', 'startup-mode', tr('Palboo 启动时'), tr('启动')),
    item('lifecycle', 'lifecycle-display', tr('提示方式'), pageTitles.lifecycle),
    item('lifecycle', 'lifecycle-material', tr('提示材质'), pageTitles.lifecycle),
    item('general', 'app-mode', tr('运行模式'), pageTitles.general),
    item(
      'general',
      'settings-app-update',
      tr('应用更新'),
      pageTitles.general,
      '当前版本 current version',
    ),
    item(
      'general',
      'settings-connection',
      tr('Codex 连接'),
      pageTitles.general,
      '桌面连接 connection',
    ),
    item('general', 'connection-pause', tr('持续暂停'), tr('Codex 连接')),
    item('general', 'connection-diagnostics', tr('高级连接选项'), tr('Codex 连接')),
    item(
      'general',
      'host-restart-policy',
      tr('ChatGPT 已打开却无法自动连接时'),
      tr('高级连接选项'),
    ),
    item('general', 'connection-troubleshooting', tr('排查连接问题'), tr('高级连接选项')),
    item('general', 'cdp-endpoint', tr('本机调试端口'), tr('排查连接问题')),
    item('general', 'settings-performance', tr('性能监测'), tr('排查连接问题')),
    item('general', 'settings-model', tr('模型服务'), pageTitles.general, 'model service'),
    item('general', 'provider', tr('模型来源'), tr('模型服务'), `Codex API ${tr('指定 API')}`),
    item('general', 'model', tr('模型名称'), tr('模型服务'), 'model id'),
    item('general', 'base-url', tr('API 地址'), tr('模型服务')),
    item('general', 'api-key', tr('API 密钥'), tr('模型服务')),
    item('general', 'settings-limits', tr('上下文与连接细节'), tr('模型服务')),
    item('general', 'settings-backup', tr('备份与恢复'), pageTitles.general, 'backup restore'),
    item('general', 'backup-export', tr('备份到文件'), tr('备份与恢复'), '导出 export'),
    item('general', 'backup-export-options', tr('备份内容选项'), tr('备份与恢复')),
    item('general', 'backup-icloud', tr('iCloud 云盘'), tr('备份与恢复')),
    item(
      'general',
      'backup-file',
      tr('从文件恢复'),
      tr('备份与恢复'),
      '导入 恢复 备份文件 import restore backup file',
    ),
  ];
  if (document.getElementById('buddy-dev-sources')) {
    entries.push(
      item(
        'general',
        'settings-dev',
        tr('开发来源'),
        pageTitles.general,
        'development sources worktree',
      ),
    );
  }
  return entries.filter((entry) => advanced || !advancedStaticIds.has(entry.id));
}
function indexSettings(advanced: boolean): Entry[] {
  const content = document.querySelector('.settings-content');
  if (!content) return [];
  const seen = new Set<string>();
  const sections = new Map<HTMLElement, string>();
  const fields = Array.from(
    content.querySelectorAll(
      'label,h2,summary,button[role="switch"][aria-label],button.settings-detail-trigger[aria-label],button[id][aria-label],.settings-choice-field [role="group"][id][aria-label]',
    ),
  ).flatMap((node, i) => {
    if (
      node.matches('[data-settings-detail-back]') ||
      node.closest('[data-settings-search-ignore], [data-settings-advanced-only][hidden]')
    )
      return [];
    const category = node.closest<HTMLElement>('[data-settings-page]')?.dataset
      .settingsPage as SettingsPage;
    if (!category || !(category in pageTitles)) return [];
    const disclosureTitle =
      node.tagName === 'SUMMARY'
        ? node.querySelector('.settings-disclosure-title')?.textContent?.trim()
        : '';
    const disclosureSummary =
      node.tagName === 'SUMMARY'
        ? node.querySelector('.settings-disclosure-summary')?.textContent?.trim() || ''
        : '';
    const label = (
      disclosureTitle ||
      node.getAttribute('aria-label') ||
      node.textContent ||
      ''
    ).trim();
    if (!label || label.length > 90) return [];
    // Keep a group's stable deep link before and after its editor mounts.
    const group = node.closest<HTMLElement>('section[id]');
    const target =
      node.tagName === 'H2' && group?.querySelector(':scope > [data-settings-focus-target]')
        ? group
        : node instanceof HTMLLabelElement
          ? (node.htmlFor && document.getElementById(node.htmlFor)) ||
            node.querySelector<HTMLElement>('input,button,select') ||
            node
          : node.tagName === 'SUMMARY'
            ? node.closest<HTMLElement>('details[id]') || node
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
      sections.set(
        section,
        section
          .querySelector(':scope > h2:not([data-settings-search-ignore])')
          ?.firstChild?.textContent?.trim() || '',
      );
    const context = (section && sections.get(section)) || '';
    const ownKeys = new Set<string>();
    const targetWords = directAliases[id];
    if (targetWords) ownKeys.add(targetWords);
    // Only inherit an alias from an immediate single-field wrapper (e.g. #settings-prompt-enhancement),
    // never from multi-field containers like #settings-surfaces-more or #model-organization.
    const wrapper = node.parentElement;
    if (
      wrapper &&
      wrapper !== content &&
      wrapper.id &&
      !wrapper.matches(
        'details, .settings-disclosure-content, .settings-section, [data-settings-detail]',
      )
    ) {
      const wrapperWords = directAliases[wrapper.id];
      if (wrapperWords) ownKeys.add(wrapperWords);
    }
    const direct = normalize(`${label} ${disclosureSummary} ${[...ownKeys].join(' ')}`);
    return [
      {
        id,
        label,
        category,
        context,
        directKeywords: direct,
        keywords: normalize(`${direct} ${context} ${pageTitles[category]}`),
      },
    ];
  });
  const merged = new Map<string, Entry>();
  const byId = new Map<string, Entry>();
  const addEntry = (entry: Entry) => {
    const labelKey = `${entry.category}:${normalize(entry.label)}`;
    const idKey = entry.id ? `${entry.category}#${entry.id}` : '';
    const existing = (idKey && byId.get(idKey)) || merged.get(labelKey);
    if (existing) {
      existing.directKeywords = normalize(`${existing.directKeywords} ${entry.directKeywords}`);
      existing.keywords = normalize(`${existing.keywords} ${entry.keywords}`);
      if (!existing.id && entry.id) {
        existing.id = entry.id;
        byId.set(`${existing.category}#${existing.id}`, existing);
      }
      if (entry.isPage) existing.isPage = true;
      return;
    }
    const copy = { ...entry };
    merged.set(labelKey, copy);
    if (idKey) byId.set(idKey, copy);
  };
  for (const entry of pageEntries(advanced)) addEntry(entry);
  for (const entry of fields) addEntry(entry);
  for (const entry of staticCatalogEntries(advanced)) addEntry(entry);
  return [...merged.values()];
}
function matchRank(entry: Entry, normalized: string, terms: string[]) {
  const label = normalize(entry.label);
  const pageBias = entry.isPage ? 0 : 1;
  if (label === normalized) return pageBias;
  if (label.startsWith(normalized)) return 2 + pageBias;
  if (label.includes(normalized)) return 4 + pageBias;
  if (terms.every((term) => entry.directKeywords.includes(term))) return 6 + pageBias;
  return 8 + pageBias;
}
function searchEntries(entries: Entry[], query: string) {
  const normalized = normalize(query);
  if (!normalized) return [];
  const terms = normalized.split(' ').filter(Boolean);
  return entries
    .filter((entry) => terms.every((term) => entry.keywords.includes(term)))
    .sort((a, b) => {
      const rankDiff = matchRank(a, normalized, terms) - matchRank(b, normalized, terms);
      if (rankDiff !== 0) return rankDiff;
      return (pageOrder.get(a.category) ?? 99) - (pageOrder.get(b.category) ?? 99);
    })
    .slice(0, 8);
}
export function SettingsSearch({
  navigate,
  advanced = true,
}: {
  navigate: (page: SettingsPage, hash: string) => void;
  advanced?: boolean;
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
    const refresh = () => setEntries(indexSettings(advanced));
    refresh();
    const content = document.querySelector('.settings-content');
    const observer = new MutationObserver(refresh);
    if (content)
      observer.observe(content, {
        childList: true,
        characterData: true,
        subtree: true,
        attributeFilter: ['hidden'],
      });
    return () => observer.disconnect();
  }, [open, locale, advanced]);
  const results = query.trim() ? searchEntries(entries, query) : pageEntries(advanced);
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
