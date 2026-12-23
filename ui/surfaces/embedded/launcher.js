/* [INPUT]: 宿主的新聊天按钮和显式启用的旧插件适配器。
 * [OUTPUT]: 保留新聊天右键设置。产品不向导航栏、账号行或聊天区域插入入口。
 * [POS]: 宿主动作适配，不创建功能窗口、不修改业务数据。
 * [PROTOCOL]: 变更时同步 embedded/AGENTS.md。 */
import { DEVELOPMENT } from '../../shared/constants.js';
import { visibleSurface } from '../../codex/page-context.js';
import { createPluginTabLink } from '../../codex/plugin-tab.js';
const RAIL = 'nav[class~="group/sidebar-rail"]';
let official = null;
let settingsLink = null;
let observer = null;
let current = null;
let pluginLink = null;
let stopPreview = null;
function isOfficialButton(node) {
  if (
    !(node instanceof HTMLElement) ||
    !node.closest('nav[class~="group/sidebar-rail"]') ||
    node.closest('[data-palboo-launcher]')
  )
    return false;
  const name = (
    node.getAttribute('aria-label') ||
    node.textContent ||
    node.getAttribute('title') ||
    ''
  ).trim();
  return ['Palboo 看板', 'Palboo', 'PALBOO 看板', 'PALBOO'].includes(name) && visibleSurface(node);
}
function canReuseOfficial() {
  return isOfficialButton(official) && current?.canUseOfficial?.() === true;
}
function officialPointer(event) {
  if (!canReuseOfficial() || event.button !== 0 || event.metaKey || event.ctrlKey) return;
  event.stopImmediatePropagation();
  current?.pointerDown(event);
}
function officialClick(event) {
  if (!canReuseOfficial() || event.button !== 0 || event.metaKey || event.ctrlKey) return;
  event.preventDefault();
  event.stopImmediatePropagation();
  current?.click(event);
}
function officialKey(event) {
  if (canReuseOfficial() && event.altKey && event.key === 'Enter') {
    event.stopImmediatePropagation();
    current?.keyDown(event);
  }
}
function officialDouble(event) {
  if (canReuseOfficial()) {
    event.preventDefault();
    event.stopImmediatePropagation();
  }
}
export function openPluginSettings() {
  if (!settingsLink)
    settingsLink = createPluginTabLink({
      follow: false,
      onOpened: () => {},
      onStatus: (message) => {
        if (official) official.dataset.buddySettingsStatus = message;
      },
    });
  void settingsLink.open();
}
// The sidebar can rebuild either new-chat button without replacing its navigation.
function newChatContext(event) {
  if (!current?.settingsBrowser || !(event.target instanceof Element)) return;
  const button = event.target.closest('button, [role="button"]');
  if (
    !button?.closest('aside.app-shell-left-panel nav') ||
    button.matches(':disabled,[aria-disabled="true"]') ||
    button.closest('[data-app-action-sidebar-thread-row], [data-palboo-launcher]')
  )
    return;
  const label = button.getAttribute('aria-label')?.trim();
  const name = label || button.textContent?.trim();
  const newChat = /^(?:new chat|新聊天|新建聊天|新对话|新建对话)$/i.test(name ?? '');
  const projectAction =
    label &&
    button.closest('[data-app-action-sidebar-section]') &&
    /^(?:在.+中(?:开始|开启|新建)新聊天|(?:start (?:a )?)?new chat in .+)$/i.test(label);
  if (!newChat && !projectAction) return;
  if (!label && !button.closest('[data-codex-tab-conversation-drop-target]')) return;
  event.preventDefault();
  event.stopImmediatePropagation();
  current.settingsBrowser();
}
function officialContext(event) {
  if (!event.altKey || !canReuseOfficial() || !current?.settingsBrowser) return;
  event.preventDefault();
  event.stopImmediatePropagation();
  current.settingsBrowser();
}
function bindOfficial(button) {
  if (official === button) return;
  if (official) {
    official.removeEventListener('pointerdown', officialPointer, true);
    official.removeEventListener('click', officialClick, true);
    official.removeEventListener('keydown', officialKey, true);
    official.removeEventListener('dblclick', officialDouble, true);
    official.removeEventListener('contextmenu', officialContext, true);
  }
  official = button;
  if (official) {
    // Remove only status text left by the previous Palboo adapter.
    if (
      [
        '正在打开官方 Palboo 插件页签…',
        '正在打开官方 PALBOO 插件页签…',
        '设置已在官方侧边页签打开。',
      ].includes(official.title)
    )
      official.removeAttribute('title');
    official.addEventListener('pointerdown', officialPointer, true);
    official.addEventListener('click', officialClick, true);
    official.addEventListener('keydown', officialKey, true);
    official.addEventListener('dblclick', officialDouble, true);
    official.addEventListener('contextmenu', officialContext, true);
  }
}
function findOfficial(rail) {
  const buttons = [...rail.querySelectorAll('button,a')].filter(isOfficialButton);
  return buttons.length === 1 ? buttons[0] : null;
}

export function stopLauncher() {
  stopPreview?.();
  stopPreview = null;
  pluginLink?.stop();
  pluginLink = null;
  bindOfficial(null);
  settingsLink?.stop();
  settingsLink = null;
  observer?.disconnect();
  observer = null;
  document.removeEventListener('contextmenu', newChatContext, true);
  current = null;
}
export function launcherButton() {
  return official?.isConnected ? official : null;
}

// 仅显式旧插件试验可绑定已存在的按钮，不创建备用眼睛或菜单。
function refreshOfficial() {
  const rails = [...document.querySelectorAll(RAIL)].filter(visibleSurface);
  bindOfficial(rails.length === 1 ? findOfficial(rails[0]) : null);
}

export function syncLauncher(options) {
  current = options;
  document.addEventListener('contextmenu', newChatContext, true);
  if (options.reuseOfficial === true) {
    if (!observer) {
      observer = new MutationObserver(refreshOfficial);
      observer.observe(document.body, {
        childList: true,
        subtree: true,
        attributes: true,
        attributeFilter: [
          'aria-label',
          'title',
          'hidden',
          'style',
          'class',
          'aria-hidden',
          'data-app-shell-active-page',
        ],
      });
    }
    refreshOfficial();
  } else if (observer) {
    observer.disconnect();
    observer = null;
    bindOfficial(null);
  }
  stopPreview?.();
  stopPreview = null;
  if (DEVELOPMENT && options.previewButton) {
    const button = options.previewButton;
    if (options.pluginTabPreview === true) {
      pluginLink ??= createPluginTabLink({
        onOpened: () => current?.pluginOpened?.(),
        onStatus: (message) => button.setAttribute('aria-description', message),
      });
    } else {
      pluginLink?.stop();
      pluginLink = null;
    }
    const click = (e) => (pluginLink ? void pluginLink.open() : current?.click(e));
    const settings = (e) => {
      e.preventDefault();
      current?.settings();
    };
    button.addEventListener('click', click);
    button.addEventListener('contextmenu', settings);
    stopPreview = () => {
      button.removeEventListener('click', click);
      button.removeEventListener('contextmenu', settings);
    };
  }
}
