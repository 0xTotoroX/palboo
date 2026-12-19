import { tr } from '../../shared/i18n.js';
/* [INPUT]: 主界面开合状态及共用表情手势。
 * [OUTPUT]: 默认使用独立眼睛入口；官方按钮适配代码仅供显式试验；单击保留旧手势、普通右键保留官方菜单、Option+右键打开内置浏览器设置；官方插件页签联动仅供显式启用的 Dev 试验；导航重建后恢复，不回退胶囊；设置处理中与失败在入口旁可见。
 * [POS]: 嵌入式入口适配，不创建功能窗口、不修改业务数据。
 * [PROTOCOL]: 变更时同步 embedded/AGENTS.md。 */
import { createLauncherFace, launcherFaceHtml, launcherFaceStyles } from './launcher-face.js';
import { createLauncherMenu } from './launcher-menu.js';
import { DEVELOPMENT } from '../../shared/constants.js';
import { visibleSurface } from '../../codex/page-context.js';
import { createPluginTabLink } from '../../codex/plugin-tab.js';
import { measureWork } from '../../shared/performance.js';
const RAIL = 'nav[class~="group/sidebar-rail"]';
const FOOTER = 'aside.app-shell-left-panel .h-toolbar';
const MOUNTS = `${RAIL},${FOOTER}`;
const ACCOUNT = ':scope > :has(.sidebar-item button[aria-haspopup="menu"])';
function findLauncherMount() {
  const rails = [...document.querySelectorAll(RAIL)].filter(visibleSurface);
  if (rails.length) return rails.length === 1 ? rails[0] : null;
  const footers = [...document.querySelectorAll(FOOTER)].filter(
    (row) => row.querySelector(ACCOUNT) && visibleSurface(row),
  );
  return footers.length === 1 ? footers[0] : null;
}
let pluginLink = null;
let pluginStatus = '';
let entry = null;
let radial = null;
let face = null;
let official = null;
let settingsLink = null;
let observer = null;
let mount = null;
let accountBlock = null;
let mountDirty = true;
let railGap = 0;
let frame = 0;
let current = null;
let actionStatus = '';
const previewEnabled = () => DEVELOPMENT && current?.pluginTabPreview === true;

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

function schedule() {
  if (!frame)
    frame = requestAnimationFrame(() => {
      frame = 0;
      if (current) syncLauncher(current);
    });
}

function invalidateMount() {
  mountDirty = true;
  schedule();
}

export function stopLauncher() {
  face?.destroy();
  face = null;
  radial?.destroy();
  radial = null;
  bindOfficial(null);
  pluginLink?.stop();
  pluginLink = null;
  settingsLink?.stop();
  settingsLink = null;
  pluginStatus = '';
  actionStatus = '';
  observer?.disconnect();
  observer = null;
  mount = null;
  accountBlock = null;
  mountDirty = true;
  cancelAnimationFrame(frame);
  frame = 0;
  document.removeEventListener('contextmenu', newChatContext, true);
  window.removeEventListener('resize', invalidateMount);
  entry?.remove();
  entry = null;
  if (current?.root) delete current.root.dataset.launcher;
  current = null;
}

export function launcherButton() {
  if (official?.isConnected) return official;
  return entry?.isConnected ? entry.shadowRoot.querySelector('button') : null;
}

/** @param {{open:boolean,root:HTMLElement|null,click:(event:MouseEvent)=>void,pointerDown:(event:PointerEvent)=>void,keyDown:(event:KeyboardEvent)=>void,settings:()=>void,settingsStatus?:string,settingsBusy?:boolean,dismissSettingsStatus?:()=>void,currentLocation?:'inside'|'outside',outsideAvailable?:boolean,switching?:boolean,theme?:string,colors?:Record<string,string>,appearance?:()=>{theme:string,colors:Record<string,string>},expression?:string,expressionLabel?:string,sourceCue?:{direction:string,angle:number|null},action?:(action:string)=>Promise<void>|void,settingsBrowser?:()=>void,reuseOfficial?:boolean,pluginOpened?:()=>void,pluginTabPreview?:boolean,canUseOfficial?:()=>boolean}} options */
export function syncLauncher(options) {
  return measureWork('launcher', () => renderLauncher(options));
}
function renderLauncher(options) {
  current = options;
  if (!previewEnabled()) {
    pluginLink?.stop();
    pluginLink = null;
    pluginStatus = '';
  }
  if (previewEnabled() && !pluginLink)
    pluginLink = createPluginTabLink({
      onOpened: () => current?.pluginOpened?.(),
      onStatus: (message) => {
        pluginStatus = message;
        const button = launcherButton();
        if (button) button.setAttribute('aria-description', message);
      },
    });
  if (!observer) {
    observer = new MutationObserver((records) => {
      if (
        (mount && (!mount.isConnected || (entry && entry.parentElement !== mount))) ||
        records.some((record) => {
          const target = record.target;
          if (!(target instanceof Element) || entry?.contains(target)) return false;
          if (record.type === 'attributes') {
            return (
              (mount && target.contains(mount)) ||
              target.matches(MOUNTS) ||
              !!target.closest(FOOTER) ||
              ((!mount || record.attributeName === 'data-app-shell-active-page') &&
                !!target.querySelector(MOUNTS)) ||
              (current?.reuseOfficial === true && !!mount?.contains(target))
            );
          }
          return [...record.addedNodes, ...record.removedNodes].some(
            (node) =>
              node instanceof Element &&
              node !== entry &&
              (target === mount ||
                target.closest(FOOTER) ||
                node.matches(MOUNTS) ||
                !!node.querySelector(MOUNTS) ||
                (current?.reuseOfficial === true && !!mount?.contains(target))),
          );
        })
      )
        invalidateMount();
    });
    observer.observe(document.body, {
      childList: true,
      subtree: true,
      attributes: true,
      attributeFilter: [
        'aria-label',
        'title',
        'class',
        'style',
        'hidden',
        'aria-hidden',
        'aria-haspopup',
        'inert',
        'data-app-shell-active-page',
      ],
    });
    document.addEventListener('contextmenu', newChatContext, true);
    window.addEventListener('resize', invalidateMount);
  }
  if (mountDirty || (mount && !mount.isConnected)) {
    mountDirty = false;
    mount = measureWork('launcher-rail', findLauncherMount);
    accountBlock = mount?.matches(FOOTER) ? mount.querySelector(ACCOUNT) : null;
    railGap = mount && !accountBlock ? parseFloat(getComputedStyle(mount).rowGap) || 0 : 0;
  }
  if (!mount) {
    face?.destroy();
    face = null;
    radial?.destroy();
    radial = null;
    bindOfficial(null);
    entry?.remove();
    if (options.root) delete options.root.dataset.launcher;
    return;
  }
  const footer = Boolean(accountBlock);
  bindOfficial(!footer && options.reuseOfficial === true ? findOfficial(mount) : null);
  if (official && !previewEnabled()) {
    face?.destroy();
    face = null;
    radial?.destroy();
    radial = null;
    entry?.remove();
    entry = null;
    if (options.root) options.root.dataset.launcher = 'rail';
    return;
  }
  if (!entry) {
    entry = document.createElement('div');
    entry.setAttribute('data-palboo-launcher', 'true');
    const shadow = entry.attachShadow({ mode: 'open' });
    shadow.innerHTML = `<style>
      :host { color:inherit;flex:none;align-self:stretch;min-width:0; }
      :host([data-footer]) {align-self:center;position:relative;}
      :host([data-footer]) [data-palboo-launcher-menu] {position:absolute;bottom:100%;left:50%;transform:translateX(-50%);max-width:none;margin:0;--menu-panel:var(--menu-bg,Canvas);}
      @media (prefers-reduced-motion:no-preference) {
        [data-palboo-launcher-menu][data-open]:not([data-keyboard]) + button:not([data-composer-editing]) .csw-status-stage {
          animation:launcher-pop 370ms ease-out;
        }
        @keyframes launcher-pop {
          22% {scale:1.08 .92} 54% {scale:.94 1.09} 78% {scale:1.03 .98}
        }
      }
      .entry { display:flex;flex-direction:column;align-items:center;gap:8px;padding:0; }
      button { appearance:none;display:grid;place-items:center;width:36px;height:28px;
        border:0;border-radius:10px;padding:0;background:transparent;color:inherit;cursor:pointer; }
      button:hover { background:color-mix(in srgb,currentColor 10%,transparent); }
      button:focus-visible { outline:2px solid currentColor;outline-offset:2px; }
      svg { width:20px;height:20px; }
      .settings-feedback {position:fixed;inset:auto;margin:0;box-sizing:border-box;width:max-content;max-width:min(300px,calc(100vw - 16px));padding:10px 12px;border:1px solid var(--feedback-border,#8884);border-radius:8px;background:var(--feedback-bg,#fff);color:var(--feedback-fg,#222);font:13px/1.5 system-ui;box-shadow:0 4px 16px #0002;overflow-wrap:anywhere;}
      .settings-feedback:popover-open {display:flex;align-items:center;gap:12px;}
      .settings-feedback button {flex:none;width:auto;height:28px;padding:0 6px;font:inherit;}
      ${launcherFaceStyles}
    </style><div class="entry">
      <button type="button" class="csw-launcher-face csw-fab" aria-label="Palboo" aria-keyshortcuts="Alt+Enter">
        ${launcherFaceHtml()}
      </button></div><div class="settings-feedback" popover="manual"><span role="status"></span><button type="button" aria-label="${tr('关闭设置提示')}">${tr('关闭')}</button></div>`;
    shadow.querySelector('.settings-feedback button').addEventListener('click', (event) => {
      event.stopPropagation();
      actionStatus = '';
      current?.dismissSettingsStatus?.();
      /** @type {HTMLElement} */ (shadow.querySelector('.settings-feedback')).hidePopover();
    });
    const button = shadow.querySelector('button');
    button.addEventListener('pointerdown', (event) => {
      if (!previewEnabled()) current?.pointerDown(event);
    });
    button.addEventListener('click', (event) => {
      face?.acknowledge();
      radial?.close();
      event.stopPropagation();
      if (previewEnabled()) {
        if (event.detail < 2) void pluginLink?.open();
      } else current?.click(event);
    });
    button.addEventListener('keydown', (event) => {
      if (!previewEnabled()) current?.keyDown(event);
      else if (event.altKey && event.key === 'Enter') {
        event.preventDefault();
        void pluginLink?.open();
      }
    });
    button.addEventListener('contextmenu', (event) => {
      radial?.close();
      event.preventDefault();
      event.stopPropagation();
      if (event.altKey && current?.settingsBrowser) current.settingsBrowser();
      else current?.settings();
    });
  }
  entry.toggleAttribute('data-footer', footer);
  if (accountBlock) {
    if (accountBlock.nextElementSibling !== entry) accountBlock.after(entry);
  } else if (entry.parentElement !== mount) mount.insertBefore(entry, mount.lastElementChild);
  const footerMargin = footer ? '' : `${-railGap}px`;
  if (entry.style.marginBottom !== footerMargin) entry.style.marginBottom = footerMargin;
  if (!previewEnabled() && options.action && !radial)
    radial = createLauncherMenu(entry.shadowRoot.querySelector('button'), () => ({
      ...current,
      action: (action) => {
        actionStatus = '';
        schedule();
        face?.acknowledge();
        return current?.action?.(action);
      },
      onError: (message) => {
        // 设置错误已由运行层发布，其他动作共用同一个不受侧栏裁切的反馈。
        if (!current?.settingsStatus) actionStatus = message;
        schedule();
      },
    }));
  if (!face) face = createLauncherFace(entry.shadowRoot.querySelector('button'));
  face.update(options);
  const feedback = entry.shadowRoot.querySelector('.settings-feedback');
  const message = tr(options.settingsStatus || actionStatus);
  const status = feedback.querySelector('[role="status"]');
  if (status.textContent !== message) status.textContent = message;
  entry.shadowRoot
    .querySelector('button')
    .setAttribute('aria-busy', String(options.settingsBusy === true));
  if (message) {
    const { colors, theme } = options.appearance?.() || options;
    feedback.style.setProperty(
      '--feedback-bg',
      colors?.['surface-opaque'] || (theme === 'dark' ? '#252525' : '#fff'),
    );
    feedback.style.setProperty(
      '--feedback-fg',
      colors?.text || (theme === 'dark' ? '#eee' : '#222'),
    );
    feedback.style.setProperty('--feedback-border', colors?.divider || '#8884');
    if (!feedback.matches(':popover-open')) feedback.showPopover();
    const anchor = launcherButton().getBoundingClientRect();
    const box = feedback.getBoundingClientRect();
    feedback.style.left = `${Math.max(8, Math.min(anchor.right + 8, innerWidth - box.width - 8))}px`;
    feedback.style.top = `${Math.max(8, Math.min(anchor.top, innerHeight - box.height - 8))}px`;
  } else if (feedback.matches(':popover-open')) feedback.hidePopover();
  radial?.update();
  entry.shadowRoot.querySelector('button').removeAttribute('title');
  entry.shadowRoot
    .querySelector('button')
    .setAttribute('aria-description', previewEnabled() ? pluginStatus : '');
  if (!radial)
    entry.shadowRoot.querySelector('button').setAttribute('aria-expanded', String(options.open));
  if (options.root) options.root.dataset.launcher = footer ? 'footer' : 'rail';
}
