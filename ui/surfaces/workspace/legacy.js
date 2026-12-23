import { tr } from '../../shared/i18n.js';
/*
 * [INPUT]: 共享功能图标、大纲视图及原位导航可用性同步、Stepwise 视图、当前聊天身份、工作台布局偏好与侧栏调宽预览。
 * [OUTPUT]: 唯一展开外壳、居中共享表情、来源及布局位置菜单、快捷词配置同步、双面板图标编排和表情单击收放/双击窗口往返、桌面置顶及外部网页设置入口；保留停用的旧设置模板和处理器。
 * [POS]: 工作台组合视图；复用业务状态和写入校验，不创建第二套运行时。
 * [PROTOCOL]: 变更时更新此头部，然后检查 AGENTS.md。
 */
import { featureIcons } from '../../shared/features';
import { bindDockResize, DOCK_MIN_WIDTH } from '../embedded/width.js';
import { dockWidthLimit } from '../embedded/dock.js';
import { installWindowControls } from './window-controls.js';
import { workbenchHeadHtml } from './chrome.js';
import { IS_POPOUT } from '../../shared/constants.js';
import {
  clamp,
  shellState,
  outlineEnabled,
  stepwiseEnabled,
  outlineState,
  stepwiseState,
  contextState,
  runtimeState,
} from '../../codex/runtime/state.js';
import { emitSignal } from '../../codex/runtime/signals.js';
import { refreshOutline } from '../../codex/outline.js';
import { outlineHtml, attachOutlineEvents, alignOutlineNestedText } from './legacy-content.js';
import { syncOutlineAvailability } from '../../features/outline/view.js';
import { forceRefreshStepwise } from '../../codex/next.js';
import { settingsHtml, attachSettingsEvents } from '../embedded/shell/settings-view.js';
import { iconSvg, applyMaterial } from '../embedded/shell/panel-appearance.js';
import {
  bindPanelWindowControls,
  panelWindowControls,
  workbenchSource,
  readingContentToken,
} from '../../codex/runtime/presentation.js';
import {
  closeWorkbench,
  setWorkbench,
  saveWorkbench,
  previewWorkbenchResize,
  resizeWorkbench,
} from '../embedded/legacy.js';
import { installPanelDrag, onWorkbenchFaceClick } from '../embedded/shell/interaction.js';
import {
  workbenchReading,
  rememberWorkbenchReading,
  readWorkbenchScroll,
  writeWorkbenchScroll,
} from './reading.js';

import {
  normalizeWorkbenchLayout,
  arrangeWorkbench,
  resolveWorkbenchLayout,
  activeWorkbenchPanels,
} from './legacy-layout.js';

import { resolveFabExpression } from '../embedded/shell/shell.js';
import { setOpen } from '../embedded/shell/geometry.js';

import { installAssociation, updateAssociation } from '../../codex/association.js';
import { installArrangement } from './arrangement.js';
import { bindSeparator as bindSharedSeparator, elementScale } from './separator.js';
const bindSeparator = (handle, axis, read, change) =>
  bindSharedSeparator(handle, axis, read, change, saveWorkbench);

import { installFeatureControls, updateFeatureControls } from './legacy-features.js';

const arrangements = new WeakMap();
const paneContent = new WeakMap();
const layoutKey = IS_POPOUT ? 'popoutLayout' : 'dockLayout';
const layoutPreference = () => shellState[layoutKey];
function layoutMenu() {
  return `<details class="csw-layout-menu" hidden><summary class="csw-icon" role="button" aria-label="${IS_POPOUT ? tr('窗口选项') : tr('显示位置')}">${iconSvg('layout')}</summary><div class="csw-layout-options" role="group" aria-label="${tr('工作台布局')}">
    <div hidden>
    <button data-layout-mode="auto">${tr('自动')}</button><button data-layout-mode="vertical">${tr('上下')}</button><button data-layout-mode="horizontal">${tr('左右')}</button>
    <span class="csw-layout-hint" hidden>${tr('空间不足，暂以上下排列')}</span>
    <button data-layout-action="merge">${tr('合并为标签')}</button><button data-layout-action="split">${tr('拆回分栏')}</button><button data-layout-action="swap">${tr('交换位置')}</button><button data-layout-action="reset">${tr('恢复默认布局')}</button></div>
    ${IS_POPOUT ? '' : `<button data-placement="dock" aria-pressed="${shellState.layoutMode === 'workbench'}">${tr('固定在聊天右侧')}</button><button data-placement="floating" aria-pressed="${shellState.layoutMode !== 'workbench'}">${tr('在聊天内自由移动')}</button>`}
  </div></details>`;
}

function changeLayout(action) {
  const arrangement = arrangements.get(shellState.panel.querySelector('.csw-workbench'));
  if (arrangement?.focused) return;
  if (['merge', 'split'].includes(action)) {
    arrangement?.command(layoutPreference().active, action);
    return;
  }
  const preference = layoutPreference();
  if (action === 'reset') shellState[layoutKey] = normalizeWorkbenchLayout(null);
  else if (action === 'swap') {
    preference.first = preference.first === 'outline' ? 'next' : 'outline';
    preference.verticalRatio = 1 - preference.verticalRatio;
    preference.horizontalRatio = 1 - preference.horizontalRatio;
  } else preference.mode = action;
  shellState.splitRatio = shellState.dockLayout.verticalRatio;
  updateSplit();
  saveWorkbench();
}

// 视图注册只组合已有业务入口；排列或挂载不会启用功能或请求生成。
function registeredPanels(nextHtml, attachNextEvents) {
  const views = {
    outline: {
      enabled: outlineEnabled,
      html: outlineHtml,
      bind: attachOutlineEvents,
      refresh: refreshOutline,
    },
    next: {
      enabled: stepwiseEnabled,
      html: nextHtml,
      bind: attachNextEvents,
      refresh: forceRefreshStepwise,
    },
  };
  return activeWorkbenchPanels().map((pane) => ({ ...pane, ...views[pane.id] }));
}

export function renderWorkbench(nextHtml, attachNextEvents, clearPromptTimers) {
  const panel = shellState.panel;
  const registry = registeredPanels(nextHtml, attachNextEvents);
  const moved = shellState.root.dataset.dockMoved === 'true';
  delete shellState.root.dataset.dockMoved;
  if (IS_POPOUT || !moved) rememberWorkbenchReading(panel);
  const source = IS_POPOUT ? shellState.remoteSource : workbenchSource();
  const token = source?.viewToken || '';
  if (!panel.querySelector('.csw-workbench')) {
    shellState.workbenchLayoutCleanup?.();
    panel.innerHTML = `<div class="csw-workbench">
      ${workbenchHeadHtml(IS_POPOUT)}
      <div class="csw-workbench-panes">
        <div class="csw-workbench-tabs" role="tablist" aria-label="${tr('工作台面板')}" data-icon-tabs hidden>${registry.map((pane) => `<button type="button" role="tab" id="csw-tab-${pane.id}" data-pane-tab="${pane.id}" aria-controls="csw-pane-${pane.id}" aria-label="${pane.title}" title="${pane.title}">${iconSvg(featureIcons[pane.id])}</button>`).join('')}</div>
        ${registry.map((pane, index) => `${index ? `<div class="csw-workbench-split" role="separator" tabindex="0" aria-label="${tr('调整大纲与下一步比例')}" aria-orientation="horizontal" aria-valuemin="20" aria-valuemax="80"></div>` : ''}<section class="csw-workbench-pane" id="csw-pane-${pane.id}" data-pane="${pane.id}" aria-label="${pane.title}"><header><strong data-pane-focus="${pane.id}" role="button" tabindex="0" title="${pane.title}">${iconSvg(featureIcons[pane.id])}</strong><button class="csw-icon" data-refresh="${pane.id}" aria-label="${pane.id === 'outline' ? tr('刷新大纲（本地）') : tr('重新生成建议')}">${iconSvg('refresh')}</button><span class="csw-pane-menu" hidden>${iconSvg('more')}<select class="csw-pane-arrange" data-pane-arrange="${pane.id}" aria-label="${tr('编排{{name}}', { name: pane.title })}"><option value="">${tr('编排')}</option><option value="left">${tr('移到左侧')}</option><option value="right">${tr('移到右侧')}</option><option value="top">${tr('移到上方')}</option><option value="bottom">${tr('移到下方')}</option><option value="merge">${tr('合并为标签')}</option><option value="split">${tr('拆回分栏')}</option><option value="reorder">${tr('调整标签顺序')}</option></select></span></header><div class="csw-body" data-view-body="${pane.id}" tabindex="0"></div></section>`).join('')}
      </div>
      <section class="csw-workbench-settings" aria-label="${tr('工作台设置')}" hidden></section><button hidden disabled data-legacy-settings aria-label="${tr('旧版内置设置')}"></button>
      <div class="csw-workbench-resize" role="separator" tabindex="0" aria-label="${tr('调整工作台宽度')}" aria-orientation="vertical"></div>
    </div>`;
    if (IS_POPOUT)
      installWindowControls(panel.querySelector('.csw-workbench'), {
        dock: () => window.__companionPopout.dock({ expand: true }),
        post: (message) => window.__companionPopout.native(message),
        isBusy: () => window.__companionPopout.motionActive?.(),
        error: (e) => window.__companionPopout.notice(e.message),
      });
    // A legacy script may dispatch a click even when the button is disabled.
    panel.querySelector('[data-legacy-settings]').onclick = (event) => {
      if (event.currentTarget.hidden) return;
      shellState.workbenchSettings = !shellState.workbenchSettings;
      emitSignal('render', undefined);
    };
    installFeatureControls(panel.querySelector('.csw-workbench'));
    installAssociation(panel.querySelector('.csw-workbench-head'));
    panel.querySelector('.csw-workbench-face').addEventListener('click', onWorkbenchFaceClick);
    for (const pane of registry) {
      panel.querySelector(`[data-refresh="${pane.id}"]`).addEventListener('click', () => {
        if (pane.enabled()) void pane.refresh();
      });
    }
    const panes = panel.querySelector('.csw-workbench-panes');
    const observer = new ResizeObserver(() => {
      if (shellState.panel === panel && panel.contains(panes) && panes.clientHeight) updateSplit();
    });
    observer.observe(panes);
    const events = new AbortController();
    document.addEventListener(
      'pointerdown',
      (event) => {
        for (const menu of panel.querySelectorAll('.csw-layout-menu,.csw-association-menu'))
          if (!menu.contains(event.target)) menu.removeAttribute('open');
      },
      { signal: events.signal },
    );
    panel.addEventListener(
      'keydown',
      (event) => {
        const menu = panel.querySelector('.csw-layout-menu[open]');
        if (event.key === 'Escape' && menu) {
          event.stopPropagation();
          menu.removeAttribute('open');
          menu.querySelector('summary').focus();
        }
      },
      { signal: events.signal },
    );
    const arrangement = installArrangement(panel.querySelector('.csw-workbench'), {
      read: layoutPreference,
      write: (next) => {
        shellState[layoutKey] = next;
        shellState.splitRatio = shellState.dockLayout.verticalRatio;
        updateSplit();
        saveWorkbench();
      },
      update: updateSplit,
      enabled: (id) => registry.find((pane) => pane.id === id)?.enabled() === true,
    });
    arrangements.set(panel.querySelector('.csw-workbench'), arrangement);
    shellState.workbenchLayoutCleanup = () => {
      arrangement.destroy();
      observer.disconnect();
      events.abort();
    };
    bindDockResize(
      panel.querySelector('.csw-workbench-resize'),
      () => ({
        width:
          shellState.dockRect?.width / (shellState.dockRect?.scale || 1) || shellState.dockWidth,
        scale: shellState.dockRect?.scale || 1,
        saved: shellState.dockWidth,
        maximum: dockWidthLimit(),
        preview: previewWorkbenchResize,
      }),
      (width, open) => {
        resizeWorkbench(width);
        shellState.dockOpen = open;
        emitSignal('render', undefined);
      },
      saveWorkbench,
    );
    bindSeparator(
      panel.querySelector('.csw-workbench-split'),
      () => (panel.querySelector('.csw-workbench-panes').dataset.axis === 'horizontal' ? 'x' : 'y'),
      () => {
        const split = currentSplit();
        return {
          axis: split.axis,
          ratio: split.ratio,
          available: split.available,
          scale: elementScale(panel.querySelector('.csw-workbench-panes'))[
            split.axis === 'horizontal' ? 'x' : 'y'
          ],
        };
      },
      (start, delta) => {
        const split = currentSplit();
        if (start.axis !== split.axis) return;
        layoutPreference()[`${split.axis}Ratio`] = clamp(
          start.ratio + delta / start.available,
          Math.max(0.2, split.minimum),
          Math.min(0.8, split.maximum),
        );
        shellState.splitRatio = shellState.dockLayout.verticalRatio;
        updateSplit();
      },
    );
  }
  const root = panel.querySelector('.csw-workbench');
  if (root.dataset.contextToken !== token) arrangements.get(root)?.cancel();
  root.dataset.contextToken = token;
  updateAssociation(panel.querySelector('.csw-workbench-head'), source);
  const face = panel.querySelector('.csw-workbench-face');
  face.dataset.expression = resolveFabExpression();
  const windowGesture = IS_POPOUT || runtimeState.settings?.popoutSupported === true;
  face.removeAttribute('title');
  if (windowGesture) face.setAttribute('aria-keyshortcuts', 'Alt+Enter');
  else face.removeAttribute('aria-keyshortcuts');
  const controls = panel.querySelector('.csw-workbench-controls');
  const controlsHtml = `${layoutMenu()}${panelWindowControls({ includeToggle: false })}<span hidden>${panelWindowControls({ includePin: false })}${IS_POPOUT ? '' : `<button class="csw-icon" data-workbench-close aria-label="${tr('收起工作台')}">${iconSvg('minus')}</button>`}</span>`;
  if (paneContent.get(controls) !== controlsHtml) {
    controls.innerHTML = controlsHtml;
    paneContent.set(controls, controlsHtml);
    bindPanelWindowControls();
    controls.onclick = (event) => {
      if (event.target.closest('button'))
        controls.querySelector('details')?.removeAttribute('open');
    };
    controls.querySelectorAll('[data-layout-mode], [data-layout-action]').forEach((button) => {
      button.addEventListener('click', () =>
        changeLayout(button.dataset.layoutMode || button.dataset.layoutAction),
      );
    });
    controls.querySelector('[data-workbench-close]')?.addEventListener('click', () => {
      if (shellState.layoutMode === 'workbench') closeWorkbench();
      else setOpen(false, 'chip');
    });
    controls.querySelectorAll('[data-placement]').forEach((button) => {
      button.addEventListener('click', () => {
        const docked = button.dataset.placement === 'dock';
        if (docked === (shellState.layoutMode === 'workbench')) return;
        setWorkbench(docked, { expanded: true });
      });
    });
    if (IS_POPOUT || shellState.layoutMode !== 'workbench') installPanelDrag();
  }
  // 产品齿轮直接打开网页，不再进入此视图。
  root.querySelector('.csw-workbench-panes').hidden = shellState.workbenchSettings;
  const settings = root.querySelector('.csw-workbench-settings');
  settings.hidden = !shellState.workbenchSettings;
  if (shellState.workbenchSettings) {
    const html = `<div class="csw-body" data-view-body="settings">${settingsHtml()}</div>`;
    if (paneContent.get(settings) !== html) {
      settings.innerHTML = html;
      paneContent.set(settings, html);
      attachSettingsEvents();
    }
  }
  for (const entry of registry) {
    const { id: kind, html, bind } = entry;
    const enabled = entry.enabled();
    const pane = root.querySelector(`[data-pane="${kind}"]`);
    const body = pane.querySelector('.csw-body');
    if (kind === 'next')
      pane
        .querySelector('[data-refresh]')
        .setAttribute(
          'aria-label',
          stepwiseState.prompts.length ? tr('重新生成建议') : tr('生成建议'),
        );
    pane.querySelector('[data-refresh]').disabled =
      !enabled ||
      source?.association?.available === false ||
      (kind === 'outline'
        ? outlineState.outlineStatus === 'pending'
        : stepwiseState.bridgeStatus === 'pending');
    const identity = `${token}:${readingContentToken(kind)}`;
    const changed = body.dataset.identity !== identity;
    const context = source?.context;
    const readingKey = JSON.stringify([
      kind,
      context?.paneKey,
      context?.sessionId,
      context?.assistantMessageId,
      source?.answerHash,
      readingContentToken(kind),
    ]);
    const restored = changed || moved ? workbenchReading(readingKey) : null;
    if (changed && kind === 'next' && !shellState.restoringWorkbench)
      shellState.promptPreviewIndex = restored?.previewIndex || 0;
    const content = enabled ? html() : `<div class="csw-empty">${tr('功能已关闭')}</div>`;
    const contentKey =
      kind === 'next'
        ? JSON.stringify([
            enabled,
            identity,
            shellState.labelOnly,
            stepwiseState.bridgeStatus,
            stepwiseState.bridgeError,
            contextState.scanStatus,
            contextState.scanBusy,
            runtimeState.settings?.generationMode,
            runtimeState.settings?.quickPrompts,
          ])
        : content;
    const restorePreview =
      kind === 'next' &&
      shellState.restoringWorkbench &&
      body.querySelector('.csw-prompt-preview')?.dataset.previewIndex !==
        String(shellState.promptPreviewIndex);
    if (changed || restorePreview || paneContent.get(body) !== contentKey) {
      const top = changed ? restored?.top || 0 : readWorkbenchScroll(body);
      const preview = body.querySelector('.csw-prompt-preview-scroll');
      const previewTop = changed ? restored?.previewTop || 0 : readWorkbenchScroll(preview);
      if (kind === 'next') clearPromptTimers();
      body.innerHTML = content;
      body.dataset.identity = identity;
      body.dataset.readingKey = readingKey;
      paneContent.set(body, contentKey);
      writeWorkbenchScroll(body, top);
      if (enabled) bind(body);
      const nextPreview = body.querySelector('.csw-prompt-preview-scroll');
      writeWorkbenchScroll(nextPreview, previewTop);
    }
    if (kind === 'outline')
      syncOutlineAvailability(pane, outlineState, source?.association?.available === false);
    if (moved && restored) {
      writeWorkbenchScroll(body, restored.top);
      const preview = body.querySelector('.csw-prompt-preview-scroll');
      writeWorkbenchScroll(preview, restored.previewTop);
    }
  }
  updateFeatureControls(root);
  alignOutlineNestedText();
  updateSplit();
  applyMaterial({ animate: false });
  root
    .querySelector('.csw-workbench-resize')
    .setAttribute(
      'aria-valuenow',
      String(
        Math.round(
          shellState.dockRect?.width / (shellState.dockRect?.scale || 1) || shellState.dockWidth,
        ),
      ),
    );
  root
    .querySelector('.csw-workbench-resize')
    .setAttribute('aria-valuemax', String(shellState.dockRect?.maxWidth ?? DOCK_MIN_WIDTH));
}

function currentSplit() {
  const panes = shellState.panel.querySelector('.csw-workbench-panes');
  const style = getComputedStyle(panes);
  return resolveWorkbenchLayout(
    layoutPreference(),
    panes.clientWidth - parseFloat(style.paddingLeft) - parseFloat(style.paddingRight),
    panes.clientHeight - parseFloat(style.paddingTop) - parseFloat(style.paddingBottom),
    panes.dataset.axis,
  );
}

function updateSplit() {
  const workbench = shellState.panel.querySelector('.csw-workbench');
  workbench.style.setProperty(
    '--csw-menu-max-height',
    `${Math.max(120, workbench.clientHeight - 70)}px`,
  );
  const panes = shellState.panel.querySelector('.csw-workbench-panes');
  const preference = layoutPreference();
  const root = shellState.panel.querySelector('.csw-workbench');
  const arrangement = arrangements.get(root);
  arrangement?.sync();
  root.querySelectorAll('[data-layout-mode], [data-layout-action]').forEach((button) => {
    const style = getComputedStyle(panes);
    const width =
      panes.clientWidth - parseFloat(style.paddingLeft) - parseFloat(style.paddingRight);
    const height =
      panes.clientHeight - parseFloat(style.paddingTop) - parseFloat(style.paddingBottom);
    button.disabled =
      Boolean(arrangement?.focused) ||
      (button.dataset.layoutAction === 'split' &&
        !arrangeWorkbench(preference, preference.active, 'split', width, height));
  });
  shellState.panel.querySelectorAll('[data-layout-mode]').forEach((button) => {
    button.setAttribute('aria-pressed', String(button.dataset.layoutMode === preference.mode));
  });
  if (!panes?.clientHeight) return;
  const split = currentSplit();
  const { axis, ratio } = split;
  const bodies = [...panes.querySelectorAll('.csw-body, .csw-prompt-preview-scroll')].map(
    (node) => [node, readWorkbenchScroll(node)],
  );
  const handle = panes.querySelector('[role="separator"]');
  const first = panes.querySelector(`[data-pane="${split.children[0].id}"]`);
  const tabbar = panes.querySelector('.csw-workbench-tabs');
  if (tabbar.nextElementSibling !== first) {
    const focused = document.activeElement;
    panes.insertBefore(first, handle);
    panes.append(panes.querySelector(`[data-pane="${split.children[1].id}"]`));
    if (focused instanceof HTMLElement && panes.contains(focused))
      focused.focus({ preventScroll: true });
  }
  const focused = shellState.feature === 'outline' ? 'outline' : arrangement?.focused;
  const tabs = preference.group === 'tabs' && !focused;
  const single = Boolean(focused) || tabs;
  tabbar.hidden = !tabs;
  handle.hidden = single;
  root.dataset.composition = focused ? 'focus' : preference.group;
  for (const id of [preference.first, preference.first === 'outline' ? 'next' : 'outline']) {
    const tab = tabbar.querySelector(`[data-pane-tab="${id}"]`);
    if (id === preference.first && tabbar.firstElementChild !== tab) tabbar.prepend(tab);
    tab.tabIndex = id === preference.active ? 0 : -1;
    tab.setAttribute('aria-selected', String(id === preference.active));
    const pane = panes.querySelector(`[data-pane="${id}"]`);
    const hide = single && id !== (focused || preference.active);
    if (hide && pane.contains(document.activeElement)) {
      (tabs
        ? tabbar.querySelector(`[data-pane-tab="${preference.active}"]`)
        : panes.querySelector(`[data-pane="${focused}"] [data-pane-focus]`)
      ).focus({ preventScroll: true });
    }
    pane.hidden = hide;
    pane.inert = hide;
    pane.setAttribute('role', tabs ? 'tabpanel' : 'region');
    if (tabs) pane.setAttribute('aria-labelledby', `csw-tab-${id}`);
    else pane.removeAttribute('aria-labelledby');
  }
  panes.dataset.axis = axis;
  const tracks = `minmax(${split.minSizes[0]}px,${ratio}fr) 8px minmax(${split.minSizes[1]}px,${1 - ratio}fr)`;
  panes.style.gridTemplateRows = single
    ? tabs
      ? '32px minmax(0,1fr)'
      : 'minmax(0,1fr)'
    : axis === 'vertical'
      ? tracks
      : 'minmax(0,1fr)';
  panes.style.gridTemplateColumns = !single && axis === 'horizontal' ? tracks : 'minmax(0,1fr)';
  for (const [node, top] of bodies) writeWorkbenchScroll(node, top);
  handle.setAttribute('aria-orientation', axis === 'horizontal' ? 'vertical' : 'horizontal');
  handle.setAttribute('aria-valuenow', String(Math.round(ratio * 100)));
  handle.setAttribute('aria-valuemin', String(Math.ceil(Math.max(0.2, split.minimum) * 100)));
  handle.setAttribute('aria-valuemax', String(Math.floor(Math.min(0.8, split.maximum) * 100)));
  handle.setAttribute(
    'aria-valuetext',
    `${first.getAttribute('aria-label')} ${Math.round(ratio * 100)}%`,
  );
  const hint = shellState.panel.querySelector('.csw-layout-hint');
  if (hint) hint.hidden = single || preference.mode !== 'horizontal' || axis === 'horizontal';
}
