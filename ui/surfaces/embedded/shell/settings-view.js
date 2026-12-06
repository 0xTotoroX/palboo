import { tr } from '../../../shared/i18n.js';
/*
 * [INPUT]: 只读设置、窗口偏好与 codex/runtime/settings-sync 操作。
 * [OUTPUT]: 胶囊设置页模板与控件绑定，显式选项菜单、统一图标及内嵌与弹出端的 Clear 星星切换。
 * [POS]: 设置视图边界，不管理后台请求生命周期。
 * [PROTOCOL]: 变更时更新此头部，然后检查 AGENTS.md。
 */

import {
  GENERATION_MODES,
  MAX_FONT,
  MIN_FONT,
  PROMPT_CLICK_MODES,
  PROMPT_CLICK_MODE_KEY,
} from '../../../shared/constants.js';
import {
  bumpFontSize,
  effectiveFontSize,
  fontSizeLabel,
  iconSvg,
  currentAppearance,
  toggleLabelOnly,
  writeMaterial,
  toggleLiquidVariant,
} from './panel-appearance.js';
import {
  escapeAttr,
  escapeHtml,
  normalizeGenerationMode,
  normalizePromptClickMode,
  normalizeText,
  outlineEnabled,
  outlineState,
  runtimeEnabled,
  runtimeState,
  shellState,
  stepwiseEnabled,
  stepwiseGenerationMode,
  stepwiseState,
  storage,
} from '../../../codex/runtime/state.js';
import {
  openSettings,
  setGenerationMode,
  statusLine,
  testSettings,
} from '../../../codex/runtime/settings-sync.js';
import {
  resolveFabExpression,
  stepwiseWaitingForManualRefresh,
  usesOutlineExpression,
} from './shell.js';

function settingsModelLabel(settings) {
  if (settings && !stepwiseEnabled(settings)) {
    return outlineEnabled(settings) ? tr('回答大纲') : tr('未启用');
  }
  const raw = normalizeText(settings?.model);
  if (!raw) return settings ? tr('未配置') : tr('读取中');
  const leaf = raw.split('/').pop() || raw;
  return leaf
    .replace(/^gpt[-_:]?/i, '')
    .split(/[-_\s]+/)
    .filter(Boolean)
    .map((part) => (/^\d/.test(part) ? part : `${part.charAt(0).toUpperCase()}${part.slice(1)}`))
    .join(' ');
}

function settingsRuntimePresentation(settings) {
  if (!settings) return { label: tr('正在读取设置'), tone: 'busy' };
  if (!runtimeEnabled(settings)) return { label: tr('已关闭'), tone: 'idle' };
  if (
    stepwiseEnabled(settings) &&
    (!settings.baseUrlConfigured || !settings.model || !settings.apiKeyConfigured)
  ) {
    return { label: tr('等待配置'), tone: 'error' };
  }
  const expressionNow = Date.now();
  const outlineExpression = usesOutlineExpression(expressionNow);
  const expression = resolveFabExpression(expressionNow);
  const detail =
    (outlineExpression
      ? {
          idle: tr('等待回答'),
          answering: tr('回答中'),
          surprise: tr('正在整理回答'),
          generating: tr('正在整理大纲'),
          ready: tr('{{value1}} 个章节已准备', { value1: outlineState.outlineItems.length }),
          empty: tr('暂无大纲'),
          error: tr('生成失败'),
          hidden: tr('已关闭'),
        }
      : {
          idle: tr('等待回答'),
          answering: tr('回答中'),
          surprise: tr('正在整理回答'),
          generating: tr('正在生成建议'),
          ready: tr('{{value1}} 条建议已准备', { value1: stepwiseState.prompts.length }),
          empty: tr('暂无建议'),
          error: tr('生成失败'),
          hidden: tr('已关闭'),
        })[expression] || tr('等待回答');
  if (!outlineExpression && stepwiseWaitingForManualRefresh(settings)) {
    return { label: tr('当前为手动模式'), tone: 'idle' };
  }
  return { label: detail, tone: statusTone(expression) };
}

function settingsCommandHtml(action, icon, label, title, options = {}) {
  return `
      <button class="csw-command-button" type="button" data-action="${escapeAttr(action)}" aria-label="${escapeAttr(title)}" ${options.disabled ? 'disabled' : ''}>
        <span class="csw-command-icon" data-busy="${options.busy === true}" aria-hidden="true">${iconSvg(icon)}</span>
        <span class="csw-command-label">${escapeHtml(label)}</span>
      </button>
    `;
}

function promptClickModeLabel(value = shellState.promptClickMode) {
  return {
    direct: tr('直接发送'),
    hybrid: tr('单击填入 · 双击发送'),
    fill: tr('仅填入'),
  }[normalizePromptClickMode(value)];
}

function generationModeLabel(value = stepwiseGenerationMode()) {
  return normalizeGenerationMode(value) === 'manual' ? tr('手动刷新') : tr('自动生成');
}

function appearanceSettingsHtml() {
  const appearance = currentAppearance();
  return `
      <div class="csw-control-deck" aria-label="${tr('外观、字号与显示')}">
        <div class="csw-control-group">
          <span class="csw-control-label">${tr('外观')}</span>
          <span class="csw-control-row">
            <select data-slot="native-select" class="csw-control-button" data-action="material" aria-label="${tr('外观')}">${[
              ['matte', tr('哑光')],
              ['frosted', tr('磨砂')],
              ['native-glass', tr('液态')],
            ]
              .map(
                ([value, label]) =>
                  `<option value="${value}" ${appearance.material === value ? 'selected' : ''}>${label}</option>`,
              )
              .join('')}</select>
            <button class="csw-control-button csw-liquid-star" type="button" data-action="liquid-variant" aria-label="${tr('通透液态（Clear）')}" aria-pressed="${appearance.liquidVariant === 'clear'}" ${appearance.material === 'native-glass' ? '' : 'hidden'}>${iconSvg(appearance.liquidVariant === 'clear' ? 'star-filled' : 'star')}</button>
          </span>
        </div>
        <div class="csw-control-group">
          <span class="csw-control-label">${tr('字号')}</span>
          <span class="csw-stepper" aria-label="${tr('下一步与大纲内容字号')}">
            <button class="csw-step-button" type="button" data-action="font-dec" aria-label="${tr('减小字体')}" ${effectiveFontSize() <= MIN_FONT ? 'disabled' : ''}>${iconSvg('minus')}</button>
            <span class="csw-step-value" aria-live="polite">${fontSizeLabel()}</span>
            <button class="csw-step-button" type="button" data-action="font-inc" aria-label="${tr('增大字体')}" ${effectiveFontSize() >= MAX_FONT ? 'disabled' : ''}>${iconSvg('plus')}</button>
          </span>
        </div>
        <div class="csw-control-group">
          <span class="csw-control-label">${tr('显示')}</span>
          <span class="csw-control-row">
            <select data-slot="native-select" class="csw-control-button" data-action="label-only" aria-label="${tr('显示方式')}"><option value="false" ${!shellState.labelOnly ? 'selected' : ''}>${tr('标题 + 摘要')}</option><option value="true" ${shellState.labelOnly ? 'selected' : ''}>${tr('仅标题')}</option></select>
          </span>
        </div>
      </div>
    `;
}

function settingsHtml() {
  const settings = runtimeState.settingsLoaded ? runtimeState.settings : null;
  const runtime = settingsRuntimePresentation(settings);
  const model = settingsModelLabel(settings);
  const notice = settings ? settingsNotice(settings) : '';
  const noticeTone = /失败|错误|未配置|关闭|不可用|需要/i.test(notice) ? 'warn' : 'plain';
  const testing = runtimeState.settingsStatus === '正在检查连接';
  return `
      <div class="csw-settings">
        <section class="csw-settings-surface" data-loading="${!settings}" aria-label="${tr('悬浮球设置')}" aria-busy="${!settings}">
          <div class="csw-settings-hero">
            <div class="csw-model-pane">
              <strong class="csw-model-value">${escapeHtml(model)}</strong>
              <span class="csw-runtime-line">
                <span class="csw-runtime-dot" data-tone="${escapeAttr(runtime.tone)}" aria-hidden="true"></span>
                <span class="csw-runtime-copy">${escapeHtml(runtime.label)}</span>
              </span>
            </div>
            ${appearanceSettingsHtml()}
          </div>
          <div class="csw-settings-footer" aria-label="${tr('配置摘要与设置操作')}">
            <div class="csw-runtime-grid" aria-label="${tr('配置摘要')}">
              <div class="csw-generation-mode" data-generation-mode-control>
                <span class="csw-metric-label">${tr('模式')}</span>
                <select data-slot="native-select" class="csw-metric-action" data-action="generation-mode" aria-label="${tr('生成模式')}">${GENERATION_MODES.map((mode) => `<option value="${mode}" ${stepwiseGenerationMode() === mode ? 'selected' : ''}>${generationModeLabel(mode)}</option>`).join('')}</select>
              </div>
              <div class="csw-click-mode" data-prompt-click-control>
                <span class="csw-metric-label">${tr('点击')}</span>
                <select data-slot="native-select" class="csw-metric-action" data-action="prompt-click-mode" aria-label="${tr('建议点击行为')}">${PROMPT_CLICK_MODES.map((mode) => `<option value="${mode}" ${shellState.promptClickMode === mode ? 'selected' : ''}>${promptClickModeLabel(mode)}</option>`).join('')}</select>
              </div>
            </div>
            <div class="csw-command-deck" aria-label="${tr('设置操作')}">
              ${settingsCommandHtml('open-settings', 'open-config', tr('配置'), tr('在浏览器中配置'))}
              ${settingsCommandHtml('test-settings', testing ? 'refresh' : 'connection', tr('检查'), tr('检查连接'), { disabled: settings?.enabled !== true, busy: testing })}
            </div>
            ${notice ? `<div class="csw-settings-notice" data-tone="${noticeTone}" aria-live="polite">${escapeHtml(notice)}</div>` : ''}
          </div>
        </section>
      </div>
    `;
}

function settingsNotice(settings) {
  const status = runtimeState.settingsStatus || '';
  const line = statusLine(settings);
  if (!status || status === line) {
    if (
      stepwiseEnabled(settings) &&
      settings.baseUrlConfigured &&
      settings.model &&
      settings.apiKeyConfigured
    )
      return '';
    if (outlineEnabled(settings) && !stepwiseEnabled(settings)) return '';
    return line;
  }
  return status;
}

function attachSettingsEvents() {
  shellState.panel
    .querySelector('[data-action=liquid-variant]')
    ?.addEventListener('click', toggleLiquidVariant);
  shellState.panel
    .querySelector("[data-action='material']")
    ?.addEventListener('change', (event) => {
      writeMaterial(event.target.value);
    });
  shellState.panel
    .querySelector("[data-action='label-only']")
    ?.addEventListener('change', (event) => {
      if ((event.target.value === 'true') !== shellState.labelOnly) toggleLabelOnly(event);
    });
  shellState.panel
    .querySelector("[data-action='font-dec']")
    ?.addEventListener('click', () => bumpFontSize(-1));
  shellState.panel
    .querySelector("[data-action='font-inc']")
    ?.addEventListener('click', () => bumpFontSize(1));
  shellState.panel
    .querySelector("[data-action='open-settings']")
    ?.addEventListener('click', () => void openSettings());
  shellState.panel
    .querySelector("[data-action='test-settings']")
    ?.addEventListener('click', () => void testSettings());
  shellState.panel
    .querySelector("[data-action='generation-mode']")
    ?.addEventListener('change', (event) => {
      void setGenerationMode(event.target.value);
    });
  shellState.panel
    .querySelector("[data-action='prompt-click-mode']")
    ?.addEventListener('change', (event) => writePromptClickMode(event.target.value));
}

function writePromptClickMode(value) {
  shellState.promptClickMode = normalizePromptClickMode(value);
  storage.set(PROMPT_CLICK_MODE_KEY, shellState.promptClickMode);
  const trigger = shellState.panel?.querySelector("[data-action='prompt-click-mode']");
  const label = tr('建议点击行为');
  if (trigger) {
    trigger.value = shellState.promptClickMode;
    trigger.removeAttribute('title');
    trigger.setAttribute('aria-label', label);
  }
  return shellState.promptClickMode;
}

function updateGenerationModeControl(value = stepwiseGenerationMode(), busy = false) {
  const mode = normalizeGenerationMode(value);
  const trigger = shellState.panel?.querySelector("[data-action='generation-mode']");
  const label = tr('生成模式');
  if (trigger) {
    trigger.value = mode;
    trigger.removeAttribute('title');
    trigger.setAttribute('aria-label', label);
    trigger.setAttribute('aria-busy', String(busy));
    trigger.disabled = busy;
  }
}

function statusTone(expression) {
  if (expression === 'error') return 'error';
  if (expression === 'answering' || expression === 'generating') return 'busy';
  if (expression === 'ready' || expression === 'surprise') return 'ready';
  return 'idle';
}

export { attachSettingsEvents, settingsHtml, statusTone, updateGenerationModeControl };
