import { tr } from '../../shared/i18n.js';
/*
 * [INPUT]: 版本化设置、后台请求与独立功能控制器。
 * [OUTPUT]: 设置保存、同步、低频恢复与含常用语、归档在内的独立功能开关协调。打开请求可共享和取消，已选中的设置页在交接完成时请求重读外观。
 * [POS]: 设置协调层；通过通知请求渲染和运行启停。
 * [PROTOCOL]: 变更时更新此头部，然后检查 AGENTS.md。
 */

import { SETTINGS_SYNC_INTERVAL_MS } from '../../shared/constants.js';
import {
  bridgeCall,
  isCurrentInstance,
  isCurrentRuntime,
  normalizeActiveTab,
  normalizeGenerationMode,
  outlineEnabled,
  runtimeEnabled,
  runtimeState,
  settingsFingerprint,
  shellState,
  stepwiseEnabled,
  stepwiseGenerationMode,
} from './state.js';
import { openSettingsBrowser, openWebsiteBrowser, settingsBrowserSource } from '../plugin-tab.js';
import { mainChatSessionId } from '../context.js';
import { emitSignal } from './signals.js';
import { resetStepwiseFeature } from '../next.js';
import { pushDiagnostic } from './diagnostics.js';
import { clearOutlineReplyControls, resetOutlineFeature } from '../outline.js';

function applyRuntimeSettings(nextSettings) {
  const hadStepwise = stepwiseEnabled();
  const hadOutline = outlineEnabled();
  const previousGenerationMode = stepwiseGenerationMode();
  const previousRevision = runtimeState.settings?.generationRevision;
  runtimeState.settings = nextSettings;
  runtimeState.settingsFingerprint = settingsFingerprint(nextSettings);
  emitSignal('tools', undefined);
  if (hadStepwise && !stepwiseEnabled()) resetStepwiseFeature();
  if (hadOutline && !outlineEnabled()) {
    resetOutlineFeature();
    clearOutlineReplyControls();
  }
  if (
    hadStepwise &&
    stepwiseEnabled() &&
    (previousGenerationMode !== stepwiseGenerationMode() ||
      previousRevision !== nextSettings?.generationRevision)
  ) {
    resetStepwiseFeature(stepwiseGenerationMode() === 'manual' ? 'manual-ready' : 'idle');
  }
  shellState.activeTab = normalizeActiveTab();
  return runtimeState.settings;
}

async function syncSettings(patch = {}) {
  if (!isCurrentInstance()) return null;
  const normalizedPatch = {};
  if (patch && typeof patch === 'object') {
    Object.entries(patch).forEach(([key, value]) => {
      if (value !== undefined) normalizedPatch[key] = value;
    });
  }
  if (Object.keys(normalizedPatch).length) {
    if (!runtimeState.settingsLoaded) {
      runtimeState.pendingSettingsPatch = {
        ...runtimeState.pendingSettingsPatch,
        ...normalizedPatch,
      };
    }
    applyRuntimeSettings({ ...(runtimeState.settings || {}), ...normalizedPatch });
    if (normalizedPatch.terminologyEnabled === true) void window.__palbooTerminology?.refresh();
  }
  const hasRuntimePatch =
    typeof normalizedPatch.enabled === 'boolean' ||
    typeof normalizedPatch.quickPromptsEnabled === 'boolean' ||
    typeof normalizedPatch.answerOutlineEnabled === 'boolean' ||
    typeof normalizedPatch.promptEnhancementEnabled === 'boolean' ||
    typeof normalizedPatch.grokbotEnabled === 'boolean' ||
    typeof normalizedPatch.agentDelegationEnabled === 'boolean' ||
    typeof normalizedPatch.agentDelegationMasterEnabled === 'boolean' ||
    typeof normalizedPatch.terminologyEnabled === 'boolean' ||
    typeof normalizedPatch.terminologyImportsPending === 'boolean' ||
    Object.prototype.hasOwnProperty.call(normalizedPatch, 'generationMode');
  if (patch?.enabled === true) {
    pushDiagnostic('settings:enabled-sync', {});
  }
  if (patch?.answerOutlineEnabled === true) pushDiagnostic('settings:outline-enabled-sync', {});
  if (Object.prototype.hasOwnProperty.call(normalizedPatch, 'generationMode')) {
    pushDiagnostic('settings:generation-mode-sync', {
      mode: stepwiseGenerationMode(),
    });
  }
  const passiveToolsOnly =
    Object.keys(normalizedPatch).length > 0 &&
    Object.keys(normalizedPatch).every(
      (key) =>
        ['chatArchiveEnabled', 'gitHistoryEnabled', 'taskProgressEnabled'].includes(key) &&
        typeof normalizedPatch[key] === 'boolean',
    );
  if (hasRuntimePatch || passiveToolsOnly) {
    const hasInFlightSettingsRequest = Boolean(runtimeState.settingsPromise);
    runtimeState.settingsSyncEpoch += 1;
    if (!runtimeState.settingsLoaded || hasInFlightSettingsRequest) {
      runtimeState.pendingSettingsPatch = {
        ...runtimeState.pendingSettingsPatch,
        ...normalizedPatch,
      };
      runtimeState.settingsPromise = null;
      void reloadSettings();
    }
    if (passiveToolsOnly) {
      if (typeof normalizedPatch.gitHistoryEnabled === 'boolean') emitSignal('render', undefined);
      return runtimeState.settings;
    }
    if (!runtimeEnabled()) {
      pushDiagnostic('settings:disabled-sync', {});
      if (runtimeState.runtimeActive) emitSignal('runtime', false);
      return runtimeState.settings;
    }
    emitSignal('runtime', true);
    emitSignal('render', undefined);
    emitSignal('scan', 0);
    return runtimeState.settings;
  }

  runtimeState.settingsPromise = null;
  runtimeState.startupPromise = null;
  const settings = await loadSettings();
  if (!isCurrentInstance()) return null;
  if (!runtimeEnabled(settings)) {
    pushDiagnostic('settings:disabled-sync', {});
    if (runtimeState.runtimeActive) emitSignal('runtime', false);
    return settings;
  }
  pushDiagnostic('settings:enabled-sync', {});
  emitSignal('runtime', true);
  emitSignal('render', undefined);
  emitSignal('scan', 0);
  return settings;
}

function statusLine(settings) {
  if (!runtimeEnabled(settings)) return tr('悬浮球已关闭');
  if (!stepwiseEnabled(settings)) return tr('仅显示大纲');
  if (!settings.baseUrlConfigured || !settings.model) return tr('尚未配置服务地址或模型');
  if (!settings.apiKeyConfigured) return tr('尚未配置密钥');
  return tr('连接就绪 · {{model}}', { model: settings.model || '' }).replace(/\s+·\s+$/, '');
}

async function setGenerationMode(value) {
  if (!isCurrentRuntime() || !runtimeState.settingsLoaded || !stepwiseEnabled()) return;
  const runtimeGeneration = runtimeState.runtimeGeneration;
  const previousMode = stepwiseGenerationMode();
  const nextMode = normalizeGenerationMode(value);
  if (nextMode === previousMode) return;
  const previousSettings = runtimeState.settings;
  const cancelAutoRequestImmediately = previousMode === 'auto' && nextMode === 'manual';
  const requestEpoch = ++runtimeState.settingsSyncEpoch;
  runtimeState.settingsRequestId += 1;
  runtimeState.settingsPromise = null;
  if (cancelAutoRequestImmediately) {
    applyRuntimeSettings({ ...(runtimeState.settings || {}), generationMode: nextMode });
    emitSignal('scan', 0);
  }
  emitSignal('generationControl', { mode: nextMode, busy: true });

  const payload = await bridgeCall('/settings/set', {
    generationMode: nextMode,
  });
  if (!isCurrentRuntime(runtimeGeneration) || requestEpoch !== runtimeState.settingsSyncEpoch)
    return;
  if (payload?.error) {
    if (cancelAutoRequestImmediately) {
      applyRuntimeSettings(previousSettings);
      emitSignal('scan', 0);
    }
    runtimeState.settingsStatus = payload.error || tr('模式保存失败');
    emitSignal('render', undefined);
    return;
  }

  runtimeState.pendingSettingsPatch = {
    ...runtimeState.pendingSettingsPatch,
    generationMode: nextMode,
  };
  if (!cancelAutoRequestImmediately) {
    applyRuntimeSettings({ ...(runtimeState.settings || {}), generationMode: nextMode });
  }
  runtimeState.settingsStatus = statusLine(runtimeState.settings);
  emitSignal('generationControl', { mode: nextMode, busy: false });
  emitSignal('scan', 0);

  runtimeState.settingsPromise = null;
  await reloadSettings();
}

async function loadSettings() {
  const requestId = ++runtimeState.settingsRequestId;
  const requestEpoch = runtimeState.settingsSyncEpoch;
  const payload = await bridgeCall('/stepwise/settings', {});
  if (
    !isCurrentInstance() ||
    requestId !== runtimeState.settingsRequestId ||
    requestEpoch !== runtimeState.settingsSyncEpoch
  )
    return null;
  let shouldRender = false;
  if (payload?.settings) {
    const nextSettings = {
      ...payload.settings,
      agentDelegationEnabled: payload.agentDelegationEnabled === true,
      agentDelegationMasterEnabled: payload.agentDelegationMasterEnabled !== false,
      ...runtimeState.pendingSettingsPatch,
    };
    if (!Object.prototype.hasOwnProperty.call(nextSettings, 'generationMode')) {
      nextSettings.generationMode = stepwiseGenerationMode();
    }
    runtimeState.pendingSettingsPatch = {};
    const settingsChanged =
      !runtimeState.settingsLoaded ||
      settingsFingerprint(nextSettings) !== runtimeState.settingsFingerprint;
    runtimeState.settingsLoaded = true;
    if (settingsChanged) applyRuntimeSettings(nextSettings);
    if (runtimeEnabled(nextSettings)) {
      if (!runtimeState.runtimeActive) emitSignal('runtime', true);
      if (settingsChanged) {
        runtimeState.settingsStatus = statusLine(nextSettings);
        shouldRender = true;
        emitSignal('scan', 0);
      }
    } else if (runtimeState.runtimeActive) {
      emitSignal('runtime', false);
    }
  } else {
    const nextStatus = payload?.error || tr('Bridge 未就绪');
    shouldRender = nextStatus !== runtimeState.settingsStatus;
    runtimeState.settingsStatus = nextStatus;
  }
  if (shouldRender && isCurrentRuntime()) emitSignal('render', undefined);
  return runtimeState.settings;
}

function reloadSettings() {
  if (!runtimeState.settingsPromise) {
    const request = loadSettings();
    const tracked = request.finally(() => {
      if (runtimeState.settingsPromise === tracked) runtimeState.settingsPromise = null;
    });
    runtimeState.settingsPromise = tracked;
  }
  return runtimeState.settingsPromise;
}

function scheduleSettingsSync(delay = SETTINGS_SYNC_INTERVAL_MS) {
  if (!isCurrentInstance()) return;
  if (runtimeState.settingsSyncTimer) window.clearTimeout(runtimeState.settingsSyncTimer);
  runtimeState.settingsSyncTimer = window.setTimeout(async () => {
    runtimeState.settingsSyncTimer = 0;
    try {
      await reloadSettings();
    } catch (error) {
      pushDiagnostic('settings:sync-error', {
        message: String(error?.message || error || 'settings sync failed'),
      });
    } finally {
      scheduleSettingsSync();
    }
  }, delay);
}

async function ensureSettings() {
  if (runtimeState.settingsLoaded) return runtimeState.settings;
  return reloadSettings();
}

async function testSettings() {
  if (!isCurrentRuntime()) return;
  const generation = runtimeState.runtimeGeneration;
  runtimeState.settingsStatus = '正在检查连接';
  emitSignal('render', undefined);
  const payload = await bridgeCall('/stepwise/test', {});
  if (!isCurrentRuntime(generation)) return;
  const count = Array.isArray(payload?.items) ? payload.items.length : 0;
  runtimeState.settingsStatus =
    payload?.error ||
    (payload?.disabled ? tr('功能已关闭') : tr('连接正常 · {{count}} 条', { count }));
  emitSignal('render', undefined);
}

let settingsOpening = null;
function cancelSettingsOpening() {
  settingsOpening?.controller.abort();
  settingsOpening = null;
  runtimeState.settingsOpening = false;
  runtimeState.settingsOpenStatus = '';
}

/** @param {string} url */
function openWebsite(url) {
  if (settingsOpening)
    return Promise.resolve({ ok: false, message: tr('浏览器正在打开网页，请稍后重试') });
  return openSettings({ website: url });
}
/** @param {{ section?: string, website?: string }} [options] */
function openSettings({ section, website } = {}) {
  // 工作台功能可全部关闭，状态栏仍需能打开设置以重新启用。网站操作继续要求活动工作台。
  const available = () =>
    isCurrentRuntime() || (!website && isCurrentInstance() && runtimeState.settingsLoaded);
  if (!available()) return Promise.resolve({ ok: false, cancelled: true });
  if (settingsOpening) return settingsOpening.promise;
  const generation = runtimeState.runtimeGeneration;
  const operation = { controller: new AbortController(), promise: null };
  const expectedSource = website ? mainChatSessionId() : settingsBrowserSource();
  const current = () =>
    settingsOpening === operation && runtimeState.runtimeGeneration === generation && available();
  settingsOpening = operation;
  if (!website) {
    runtimeState.settingsOpening = true;
    runtimeState.settingsOpenStatus = tr('正在打开设置…');
  }
  // 先发布共享 Promise，重入和连续点击都等待同一次操作。
  operation.promise = Promise.resolve().then(async () => {
    try {
      const payload = website
        ? { status: 'ok', target: 'web', url: website }
        : await bridgeCall(
            '/settings/open',
            { inHostBrowser: true, singleton: true, ...(section ? { section } : {}) },
            { signal: operation.controller.signal },
          );
      if (!current() || operation.controller.signal.aborted || payload?.cancelled)
        return { ok: false, cancelled: true };
      if (payload?.error) throw Error(payload.error);
      if (payload?.status !== 'ok' || payload.target !== 'web' || !payload.url)
        throw Error(payload?.message || tr('当前后台尚未提供内置浏览器设置入口。'));
      const result = await (website ? openWebsiteBrowser : openSettingsBrowser)(payload.url, {
        signal: operation.controller.signal,
        expectedSource,
        tabKey: payload.opening,
        isCurrent: current,
      });
      if (!current() || operation.controller.signal.aborted) return { ok: false, cancelled: true };
      if (!website && payload.opening) {
        const settled = await bridgeCall(
          '/settings/open',
          {
            completed: payload.opening,
            tabKey: result.tabKey,
            ...(result.alreadySelected ? { refreshAppearance: true } : {}),
          },
          { signal: operation.controller.signal },
        );
        if (!current() || settled?.cancelled) return { ok: false, cancelled: true };
        if (settled?.status !== 'ok')
          throw Error(tr(settled?.error || '设置页交接未完成，请重试。'));
      }
      if (!website) runtimeState.settingsOpenStatus = '';
      return { ok: true, status: result.status };
    } catch (error) {
      if (!current() || operation.controller.signal.aborted) return { ok: false, cancelled: true };
      const message = String(error?.message || error).replace(
        /([#?&]token=)[^\s&#]+/gi,
        '$1[已隐藏]',
      );
      if (!website) {
        runtimeState.settingsStatus = message;
        runtimeState.settingsOpenStatus = message;
      }
      return { ok: false, message };
    } finally {
      if (settingsOpening === operation) {
        settingsOpening = null;
        if (!website) {
          runtimeState.settingsOpening = false;
          if (isCurrentRuntime(generation)) emitSignal('render', undefined);
        }
      }
    }
  });
  if (!website) emitSignal('render', undefined);
  return operation.promise;
}

export {
  openWebsite,
  cancelSettingsOpening,
  ensureSettings,
  loadSettings,
  openSettings,
  reloadSettings,
  scheduleSettingsSync,
  setGenerationMode,
  statusLine,
  syncSettings,
  testSettings,
};
