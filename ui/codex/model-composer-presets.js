/* [INPUT]: 当前聊天滚动区、原生输入区、宿主主题以及模型快切共享的预设与档位偏好。
 * [OUTPUT]: 聊天底部的液态 Clear 收藏条、自定义名标签、串行应用最后一次点选、供拨盘读取的档位偏好。
 * [POS]: Work/Codex 输入框预设收藏条。 [PROTOCOL]: 见 ui/codex/AGENTS.md。 */
import { iconSvg } from '../shared/icons/index.js';
import { modelPresetTag, sameModelSelection, supportsModelSpeed } from '../features/model/catalog';
import { presetMaterial } from '../features/model/preset-material.js';
import { createSvgGlass } from '../surfaces/theme/glass/svg.js';
import { createFloatingFeedback } from '../shared/floating-feedback-dom.js';
import { pickerFor, pickerPowers, pickerSpeedAvailable } from './model-picker-options.js';
import css from './model-composer-presets.css';

const route = '/model-control/presets';
const usable = (s) =>
  s && s.source !== 'chatgpt' && !!s.target?.id && ['ready', 'waiting'].includes(s.status);
function placement({ composer, trigger, root: targetRoot }) {
  const root = composer?.closest('[data-codex-composer-root],form') ?? trigger.closest('form');
  if (!root?.contains(trigger)) return;
  // 新聊天的目标是输入区本身，项目栏可能在内层 form 外。整组之前放置预设。
  if (targetRoot?.contains(composer) && !targetRoot.matches('.thread-scroll-container')) {
    const group = composer.closest('[data-codex-composer-root]') ?? root;
    return group.querySelector(':scope > :not([data-palboo-features-root])');
  }
  let before =
    composer?.closest('[data-codex-composer-reference-drop-target]') ??
    composer ??
    root.querySelector('textarea,[contenteditable=true]');
  if (!before || before === root || !root.contains(before)) return;
  while (before.parentElement !== root) before = before.parentElement;
  return before;
}
function selectable(snapshot, picker, selection) {
  const model = snapshot.models.find((m) => m.id === selection.model);
  if (
    !model ||
    !supportsModelSpeed(model, selection.speed) ||
    !(
      model.reasoning.includes(selection.reasoning) ||
      (!model.reasoning.length && !selection.reasoning)
    )
  )
    return false;
  if (!picker || picker.model !== model.id) return true;
  return (
    !picker.disabled &&
    !picker.modelOptionsDisabled &&
    !picker.reasoningEffortDisabled &&
    !picker.isSelectionPreview &&
    pickerPowers(picker).includes(selection.reasoning) &&
    pickerSpeedAvailable(picker, selection.speed)
  );
}
function presetButton({ preset, modelName, showDetails }) {
  const { selection } = preset;
  const button = document.createElement('button');
  button.type = 'button';
  button.className = 'entry model-preset-surface';
  const name = document.createElement('span');
  name.textContent =
    preset.name === modelName
      ? modelName.replace(/^GPT[- ]/i, '').replace(/-(Astra|Sol|Terra|Luna)$/i, ' $1')
      : preset.name;
  const effort =
    selection.reasoning === 'persistent'
      ? '∞'
      : selection.reasoning.replace(/^./, (c) => c.toUpperCase());
  button.append(name);
  if (showDetails && effort) button.append(document.createTextNode(' · ' + effort));
  if (showDetails && selection.speed !== 'standard') {
    const icon = document.createElement('span');
    icon.className = 'speed';
    icon.innerHTML = iconSvg('bolt-filled').repeat(selection.speed === 'ultrafast' ? 2 : 1);
    button.append(icon);
  }
  const tier = { standard: 'Standard', fast: 'Fast', ultrafast: 'Ultra Fast' }[selection.speed];
  button.title = [...new Set([preset.name, modelName, effort, tier].filter(Boolean))].join(' · ');
  button.setAttribute('aria-label', button.title);
  return button;
}
// 每个标签独立折射背景，共用尺寸监听。仅在标签或透明度偏好变化时重新挂载。
function presetGlass(entries, signal) {
  const reduced = matchMedia('(prefers-reduced-transparency: reduce)');
  const lenses = new Map();
  const size = new ResizeObserver((changes) => {
    for (const { target, contentRect } of changes) {
      if (!(target instanceof HTMLElement) || !contentRect.height || !entries.contains(target))
        continue;
      try {
        if (!lenses.has(target)) lenses.set(target, createSvgGlass(target));
        lenses.get(target).refresh('clear');
      } catch {
        lenses.get(target)?.destroy();
        lenses.delete(target);
        size.unobserve(target);
      }
    }
  });
  function clear() {
    size.disconnect();
    for (const lens of lenses.values()) lens.destroy();
    lenses.clear();
  }
  function sync() {
    clear();
    if (!reduced.matches)
      for (const button of entries.children) size.observe(button, { box: 'border-box' });
  }
  reduced.addEventListener('change', sync, { signal });
  signal.addEventListener('abort', clear, { once: true });
  return sync;
}
// 输入框会盖在滚动区上方。滚动时只切换可见性，避免改变可视高度让底部判断来回跳变。
function followTranscriptEnd(host, root, signal) {
  if (!root?.matches('.thread-scroll-container')) {
    host.inert = false;
    return () => {};
  }
  function sync() {
    if (signal.aborted) return;
    const away = root.scrollHeight - root.clientHeight - root.scrollTop > 2;
    if (host.inert !== away) host.inert = away;
  }
  // 流式回复、图片加载和窗口缩放都可能改变剩余距离，不一定触发 scroll。
  const size = new ResizeObserver(sync);
  function watchContent() {
    size.disconnect();
    size.observe(root);
    if (root.firstElementChild) size.observe(root.firstElementChild);
    if (root.lastElementChild && root.lastElementChild !== root.firstElementChild)
      size.observe(root.lastElementChild);
    sync();
  }
  const content = new MutationObserver(watchContent);
  content.observe(root, { childList: true });
  root.addEventListener('scroll', sync, { passive: true, signal });
  signal.addEventListener(
    'abort',
    () => {
      content.disconnect();
      size.disconnect();
    },
    { once: true },
  );
  watchContent();
  return sync;
}
export function installComposerPresets({ isCurrent, request, themeRoot = null }) {
  const life = new AbortController();
  const host = document.createElement('div');
  host.dataset.palbooFeaturesRoot = 'composer-model-presets';
  host.lang = 'en';
  const shadow = host.attachShadow({ mode: 'open' });
  const sheet = new CSSStyleSheet();
  sheet.replaceSync(css + presetMaterial);
  shadow.adoptedStyleSheets = [sheet];
  if (themeRoot) {
    const syncTheme = () => {
      const theme = themeRoot.getAttribute('data-theme');
      host.style.colorScheme = theme === 'dark' || theme === 'light' ? theme : '';
    };
    const themeObserver = new MutationObserver(syncTheme);
    themeObserver.observe(themeRoot, { attributes: true, attributeFilter: ['data-theme'] });
    life.signal.addEventListener('abort', () => themeObserver.disconnect(), { once: true });
    syncTheme();
  }
  const entries = document.createElement('div');
  entries.setAttribute('role', 'group');
  entries.setAttribute('aria-label', 'Model presets');
  shadow.append(entries);
  const syncGlass = presetGlass(entries, life.signal);
  const api = () => window.__palbooModelControl;
  const target = () => (isCurrent() && !life.signal.aborted ? api()?.inputTarget() : null);
  let displayPreferences,
    preferenceEpoch = 0,
    current,
    feedback,
    frame = 0;
  function valid(session) {
    if (current !== session || session.abort.signal.aborted || !host.isConnected) return false;
    const now = target();
    return (
      now?.trigger === session.trigger &&
      now.token === session.token &&
      now.scope === session.scope &&
      session.api === api()
    );
  }
  function detach() {
    current?.abort.abort();
    current = null;
    host.remove();
    entries.replaceChildren();
    syncGlass();
    feedback?.hide();
  }
  function warn(message) {
    feedback ??= createFloatingFeedback(document.body, { fixed: true });
    feedback.content.textContent = message;
    feedback.show();
  }
  function paint(session, state) {
    const { preferences, snapshot } = state;
    const presets = preferences.presets.filter((p) => p.agent === 'codex' && !p.catalogPin);
    const signature = JSON.stringify([presets, snapshot.models]);
    if (session.signature !== signature) {
      const fragment = document.createDocumentFragment();
      for (const preset of presets) {
        const button = presetButton(modelPresetTag(preset, snapshot.models));
        button.addEventListener('click', () => void act(session, preset));
        fragment.append(button);
      }
      entries.replaceChildren(fragment);
      syncGlass();
      session.signature = signature;
    }

    const picker = pickerFor(session.trigger);
    presets.forEach((preset, index) => {
      const button = entries.children[index];
      if (!(button instanceof HTMLButtonElement)) return;
      const active = sameModelSelection(snapshot.current, preset.selection);
      button.disabled = !selectable(snapshot, picker, preset.selection);
      button.setAttribute('aria-pressed', String(active));
    });
    session.syncEnd();
    host.hidden = !presets.length;
  }
  function cacheDisplay(preferences, epoch) {
    if (!preferences || epoch !== preferenceEpoch) return;
    displayPreferences = {
      hiddenReasoningLevels: preferences.hiddenReasoningLevels ?? [],
      showPersistent: preferences.showPersistent !== false,
    };
  }
  async function read(session) {
    const epoch = preferenceEpoch;
    const state = await request(route, { op: 'read' }, { signal: session.abort.signal });
    if (!valid(session)) return;
    if (state?.preferences?.enabled === false || state?.snapshot?.source === 'chatgpt') {
      detach();
      return;
    }
    cacheDisplay(state?.preferences, epoch);
    if (state?.snapshot?.status === 'busy' && (session.retries ?? 0) < 4) {
      session.retries = (session.retries ?? 0) + 1;
      session.queueUpdate(120 * session.retries);
    }
    if (!usable(state?.snapshot) || state.snapshot.target.id !== session.id) return;
    return state;
  }
  async function update(session) {
    if (!session || session.busy || !valid(session)) return;
    if (session.loading) return session.loading;
    session.loading = read(session)
      .then((state) => {
        if (!state || session.busy || !valid(session)) return;
        session.retries = 0;
        session.state = state;
        paint(session, state);
      })
      .catch(() => {
        if (valid(session) && !session.state) host.hidden = true;
      })
      .finally(() => {
        session.loading = null;
      });
    return session.loading;
  }
  async function act(session, preset) {
    if (!session || host.inert || host.hidden || !valid(session)) return;
    if (session.busy) {
      session.pendingPreset = preset;
      return;
    }
    let confirmed = false;
    session.busy = true;
    feedback?.hide();
    host.setAttribute('aria-busy', 'true');
    try {
      await session.loading;
      if (!valid(session)) return;
      const state = await read(session);
      if (!valid(session)) return;
      if (!state)
        return warn(
          session.retries
            ? 'The model picker is busy. Try again.'
            : 'Model settings could not be confirmed.',
        );
      const { preferences } = state;
      const live = preferences.presets.find(
        (p) => p.id === preset.id && p.agent === 'codex' && !p.catalogPin,
      );
      if (!sameModelSelection(live?.selection, preset.selection)) throw Error();
      // 跨进程只确认预设身份，页面操作前重新验证选择器及其最新修订。
      const snapshot = await session.api.snapshot(false);
      if (!valid(session)) return;
      if (snapshot.status === 'busy') return warn('The model picker is busy. Try again.');
      if (!usable(snapshot) || snapshot.target.id !== session.id) throw Error();
      if (!sameModelSelection(snapshot.current, live.selection)) {
        if (
          !selectable(snapshot, pickerFor(session.trigger), live.selection) ||
          (snapshot.revision !== state.snapshot.revision &&
            !sameModelSelection(snapshot.current, state.snapshot.current))
        )
          return warn('The model picker changed. Try again.');
        const result = await session.api.apply({
          target: snapshot.target,
          expectedRevision: snapshot.revision,
          selection: live.selection,
        });
        if (result.status !== 'success') throw Error();
      }
      confirmed = true;
    } catch {
      if (valid(session)) warn('Model settings could not be confirmed.');
    } finally {
      session.busy = false;
      const next = session.pendingPreset;
      session.pendingPreset = null;
      if (valid(session)) {
        if (confirmed && next && !host.inert && !host.hidden) return act(session, next);
        host.removeAttribute('aria-busy');
        void update(session);
      }
    }
  }
  function refresh() {
    if (frame) cancelAnimationFrame(frame);
    frame = 0;
    const now = target();
    const before =
      now?.trigger?.matches('button[data-selected-reasoning-effort]') &&
      now.trigger.getClientRects().length &&
      placement({ composer: now.composer, trigger: now.trigger, root: now.root });
    if (!before) {
      detach();
      return;
    }
    if (
      current?.trigger === now.trigger &&
      current.token === now.token &&
      current.scope === now.scope &&
      current.api === api()
    ) {
      if (host.nextElementSibling !== before) before.before(host);
      current.syncEnd();
      return;
    }
    detach();
    const session = {
      id: now.id,
      token: now.token,
      scope: now.scope,
      trigger: now.trigger,
      api: api(),
      abort: new AbortController(),
    };
    current = session;
    host.hidden = true;
    host.removeAttribute('aria-busy');
    before.before(host);
    session.syncEnd = followTranscriptEnd(host, now.root, session.abort.signal);
    let timer;
    session.queueUpdate = (delay = 90) => {
      clearTimeout(timer);
      timer = setTimeout(() => void update(session), delay);
    };
    const observer = new MutationObserver(() => session.queueUpdate());
    observer.observe(now.trigger, {
      attributes: true,
      childList: true,
      subtree: true,
      characterData: true,
      attributeFilter: [
        'aria-expanded',
        'data-selected-reasoning-effort',
        'aria-label',
        'data-selected-model',
      ],
    });
    session.abort.signal.addEventListener(
      'abort',
      () => {
        observer.disconnect();
        clearTimeout(timer);
      },
      { once: true },
    );
    void update(session).then(() => {
      if (valid(session) && !session.state) session.queueUpdate();
    });
  }
  function schedule() {
    if (!frame) frame = requestAnimationFrame(refresh);
  }
  window.addEventListener(
    'palboo-model-preferences',
    async () => {
      preferenceEpoch++;
      displayPreferences = undefined;
      const session = current;
      if (!session) return;
      await session.loading;
      if (valid(session)) void update(session);
    },
    { signal: life.signal },
  );
  window.addEventListener(
    'palboo-chat-context',
    () => {
      if (current && !valid(current)) detach();
      schedule();
    },
    { signal: life.signal },
  );
  window.addEventListener('focus', () => void update(current), { signal: life.signal });
  window.addEventListener('resize', schedule, { signal: life.signal });
  host.addEventListener('pointerenter', () => void update(current), { signal: life.signal });
  return {
    refresh,
    dialPreferences: async () => {
      // 没有收藏、上翻阅读或输入框无法挂载标签时，拨盘仍要遵守显示偏好。
      if (displayPreferences) return displayPreferences;
      const session = current;
      if (session) await update(session);
      if (!displayPreferences && !life.signal.aborted) {
        const epoch = preferenceEpoch;
        const state = await request(route, { op: 'read' }, { signal: life.signal }).catch(
          () => null,
        );
        cacheDisplay(state?.preferences, epoch);
      }
      return displayPreferences;
    },
    destroy() {
      life.abort();
      cancelAnimationFrame(frame);
      detach();
      feedback?.destroy();
    },
  };
}
