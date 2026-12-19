/* [INPUT]: 共享 Clear 透镜、唯一原生输入区、当前模型与模型快切共享的预设及隐藏档位。
 * [OUTPUT]: 输入框上方的只读同步收藏条、一键应用、供拨盘读取的档位偏好。
 * [POS]: 开发版 Work/Codex 输入框。 [PROTOCOL]: 见 ui/codex/AGENTS.md。 */
import { iconSvg } from '../shared/icons/index.js';
import { sameModelSelection, supportsModelSpeed } from '../features/model/catalog';
import { createFloatingFeedback } from '../shared/floating-feedback-dom.js';
import { createSvgGlass } from '../surfaces/theme/glass/svg.js';
import { pickerFor, pickerPowers, pickerSpeedAvailable } from './model-picker-options.js';
import css from './model-composer-presets.css';

const route = '/model-control/presets';
const usable = (s) =>
  s && s.source !== 'chatgpt' && !!s.target?.id && ['ready', 'waiting'].includes(s.status);
function placement({ composer, trigger }) {
  const root = composer?.closest('[data-codex-composer-root],form') ?? trigger.closest('form');
  if (!root?.contains(trigger)) return;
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
function presetButton(preset, model) {
  const { selection } = preset;
  const button = document.createElement('button');
  button.type = 'button';
  button.className = 'entry';
  const name = document.createElement('span');
  const title = model?.label ?? selection.model;
  name.textContent =
    preset.name === title
      ? title.replace(/^GPT[- ]/i, '').replace(/-(Astra|Sol|Terra|Luna)$/i, ' $1')
      : preset.name;
  const effort =
    selection.reasoning === 'persistent'
      ? '∞'
      : selection.reasoning.replace(/^./, (c) => c.toUpperCase());
  button.append(name);
  if (effort) button.append(document.createTextNode(' · ' + effort));
  if (selection.speed !== 'standard') {
    const icon = document.createElement('span');
    icon.className = 'speed';
    icon.innerHTML = iconSvg('bolt-filled').repeat(selection.speed === 'ultrafast' ? 2 : 1);
    button.append(icon);
  }
  const tier = { standard: 'Standard', fast: 'Fast', ultrafast: 'Ultra Fast' }[selection.speed];
  button.title = [...new Set([preset.name, title, effort, tier].filter(Boolean))].join(' · ');
  button.setAttribute('aria-label', button.title);
  return button;
}
export function installComposerPresets({ isCurrent, request }) {
  const life = new AbortController();
  const host = document.createElement('div');
  host.dataset.palbooFeaturesRoot = 'composer-model-presets';
  host.lang = 'en';
  const shadow = host.attachShadow({ mode: 'open' });
  const sheet = new CSSStyleSheet();
  sheet.replaceSync(css);
  shadow.adoptedStyleSheets = [sheet];
  const entries = document.createElement('div');
  entries.setAttribute('role', 'group');
  entries.setAttribute('aria-label', 'Model presets');
  shadow.append(entries);
  // 一颗标签一张透镜。只对滚动区内的可见预设建图，标签尺寸稳定时复用。
  const reduce = matchMedia('(prefers-reduced-transparency: reduce)');
  const lenses = new Map();
  const resize = new ResizeObserver((items) => {
    for (const { target: button } of items) lenses.get(button)?.refresh('clear');
  });
  function release(button) {
    resize.unobserve(button);
    lenses.get(button)?.destroy();
    lenses.delete(button);
  }
  const visibility = new IntersectionObserver(
    (items) => {
      for (const { target: button, isIntersecting } of items) {
        if (
          !isIntersecting ||
          reduce.matches ||
          !button.isConnected ||
          button.parentElement !== entries
        ) {
          release(button);
          continue;
        }
        if (lenses.has(button)) continue;
        try {
          const lens = createSvgGlass(button);
          lenses.set(button, lens);
          lens.refresh('clear');
          resize.observe(button);
        } catch {
          release(button);
        }
      }
    },
    { root: entries },
  );
  function clearGlass() {
    visibility.disconnect();
    resize.disconnect();
    for (const button of lenses.keys()) release(button);
  }
  function observeGlass() {
    if (!reduce.matches) for (const button of entries.children) visibility.observe(button);
  }
  reduce.addEventListener(
    'change',
    () => {
      clearGlass();
      observeGlass();
    },
    { signal: life.signal },
  );
  const api = () => window.__palbooModelControl;
  const target = () => (isCurrent() && !life.signal.aborted ? api()?.inputTarget() : null);
  let hiddenLevels,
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
    clearGlass();
    host.remove();
    entries.replaceChildren();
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
        const model = snapshot.models.find((m) => m.id === preset.selection.model);
        const button = presetButton(preset, model);
        button.addEventListener('click', () => void act(session, preset));
        fragment.append(button);
      }
      clearGlass();
      entries.replaceChildren(fragment);
      observeGlass();
      session.signature = signature;
    }

    const picker = pickerFor(session.trigger);
    presets.forEach((preset, index) => {
      const active = sameModelSelection(snapshot.current, preset.selection);
      entries.children[index].disabled = !selectable(snapshot, picker, preset.selection);
      entries.children[index].setAttribute('aria-pressed', String(active));
    });
    host.hidden = !presets.length;
  }
  async function read(session) {
    const state = await request(route, { op: 'read' }, { signal: session.abort.signal });
    if (!valid(session)) return;
    if (state?.preferences?.enabled === false || state?.snapshot?.source === 'chatgpt') {
      detach();
      return;
    }
    if (state?.preferences) hiddenLevels = state.preferences.hiddenReasoningLevels ?? [];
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
    if (!session || session.busy || !valid(session)) return;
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
    } catch {
      if (valid(session)) warn('Model settings could not be confirmed.');
    } finally {
      session.busy = false;
      if (valid(session)) {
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
      placement(now);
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
      hiddenLevels = undefined;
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
    hiddenLevels: async () => {
      // 隐藏档位是共享偏好，不依赖输入框上方是否有位置挂载收藏条。
      if (hiddenLevels) return hiddenLevels;
      const session = current;
      if (session) await update(session);
      if (!hiddenLevels && !life.signal.aborted) {
        const state = await request(route, { op: 'read' }, { signal: life.signal }).catch(
          () => null,
        );
        hiddenLevels ??= state?.preferences?.hiddenReasoningLevels;
      }
      return hiddenLevels ?? [];
    },
    destroy() {
      life.abort();
      cancelAnimationFrame(frame);
      detach();
      feedback?.destroy();
    },
  };
}
