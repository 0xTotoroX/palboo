/* [INPUT]: 唯一原生模型按钮、本地模型预设与当前宿主配置。
 * [OUTPUT]: 输入框收藏入口、添加当前组合和应用已存预设。
 * [POS]: 开发版 Work/Codex 输入框。 [PROTOCOL]: 见 ui/codex/AGENTS.md。 */
import { iconSvg } from '../shared/icons/index.js';
import { supportsModelSpeed, uniquePresetName } from '../features/model/catalog';
import { createFloatingFeedback } from '../shared/floating-feedback-dom.js';
import css from './model-composer-presets.css';

const route = '/model-control/presets';
const sameSelection = (a, b) =>
  a && b && a.model === b.model && a.reasoning === b.reasoning && a.speed === b.speed;
const usable = (snapshot) =>
  snapshot &&
  snapshot.source !== 'chatgpt' &&
  !!snapshot.target?.id &&
  ['ready', 'waiting'].includes(snapshot.status);
function label(selection) {
  const effort =
    { persistent: '∞', xhigh: 'Xhigh' }[selection.reasoning] ??
    selection.reasoning.replace(/^./, (c) => c.toUpperCase());
  const speed = { standard: 'Standard', fast: 'Fast', ultrafast: 'Ultra Fast' }[selection.speed];
  return [effort, speed].filter(Boolean).join(' · ');
}

export function installComposerPresets({ isCurrent, request }) {
  const life = new AbortController();
  const host = document.createElement('span');
  host.dataset.palbooFeaturesRoot = 'composer-model-presets';
  host.lang = 'en';
  const shadow = host.attachShadow({ mode: 'open' });
  const sheet = new CSSStyleSheet();
  sheet.replaceSync(css);
  shadow.adoptedStyleSheets = [sheet];
  shadow.innerHTML = `<button class="launcher" type="button" aria-label="Model presets"
    title="Model presets" aria-expanded="false" aria-haspopup="dialog">${iconSvg('bookmark')}</button>
    <div class="menu" popover="auto" role="dialog" aria-label="Model presets">
      <div class="entries"></div><div class="status" role="status"></div>
      <button type="button" class="save">${iconSvg('bookmark')}<span>Save current setup</span></button>
    </div>`;
  const launcher = shadow.querySelector('.launcher'),
    menu = shadow.querySelector('.menu');
  const entries = shadow.querySelector('.entries'),
    status = shadow.querySelector('.status');
  const save = shadow.querySelector('.save');
  let open,
    busy = false,
    frame = 0,
    feedback;
  const api = () => window.__palbooModelControl;
  const target = () => (isCurrent() ? api()?.inputTarget() : null);
  const valid = (session) => {
    const now = target();
    return (
      open === session &&
      !session.abort.signal.aborted &&
      api() === session.api &&
      now?.trigger === session.trigger &&
      now?.token === session.token &&
      menu.matches(':popover-open')
    );
  };
  function close() {
    const session = open;
    open = null;
    session?.abort.abort();
    launcher.setAttribute('aria-expanded', 'false');
    if (menu.matches(':popover-open')) menu.hidePopover();
  }
  function position() {
    const box = launcher.getBoundingClientRect();
    const scale = host.currentCSSZoom || 1;
    const width = Math.min(260, (innerWidth - 16) / scale);
    const left =
      Math.max(8, Math.min(box.right - width * scale, innerWidth - width * scale - 8)) / scale;
    menu.style.setProperty('--presets-left', left + 'px');
    menu.style.setProperty('--presets-width', width + 'px');
    const above = box.top - 12,
      below = innerHeight - box.bottom - 12;
    const openBelow = above < 200 * scale && below > above;
    menu.style.setProperty('--presets-top', openBelow ? (box.bottom + 5) / scale + 'px' : 'auto');
    menu.style.setProperty(
      '--presets-bottom',
      openBelow ? 'auto' : (innerHeight - box.top + 5) / scale + 'px',
    );
    menu.style.setProperty(
      '--presets-height',
      Math.max(56, Math.min(300, (openBelow ? below : above) / scale - 46)) + 'px',
    );
  }
  function refresh() {
    frame = 0;
    const now = target(),
      trigger = now?.trigger;
    if (open && !valid(open)) close();
    if (
      !trigger?.isConnected ||
      !trigger.hasAttribute('data-selected-reasoning-effort') ||
      !trigger.getClientRects().length ||
      !now.scope?.contains(trigger)
    ) {
      close();
      host.remove();
      return;
    }
    if (trigger.nextElementSibling !== host) trigger.after(host);
    if (menu.matches(':popover-open')) position();
  }
  function schedule() {
    if (!frame) frame = requestAnimationFrame(refresh);
  }
  function paint(session, state, message = '') {
    session.state = state;
    entries.replaceChildren();
    const { snapshot, preferences } = state;
    const presets = preferences.presets.filter((p) => p.agent === 'codex' && !p.catalogPin);
    for (const preset of presets) {
      const { selection } = preset;
      const model = snapshot.models.find((m) => m.id === selection.model);
      const button = document.createElement('button');
      button.type = 'button';
      button.className = 'entry';
      button.disabled =
        !usable(snapshot) ||
        !model?.reasoning.includes(selection.reasoning) ||
        !supportsModelSpeed(model, selection.speed);
      button.dataset.current = String(!!sameSelection(snapshot.current, selection));
      const title = document.createElement('span'),
        detail = document.createElement('small');
      title.textContent = preset.name;
      detail.textContent = label(selection);
      button.append(title, detail);
      button.addEventListener('click', () => void apply(session, selection));
      entries.append(button);
    }
    const saved = presets.some((p) => sameSelection(p.selection, snapshot.current));
    save.hidden = false;
    save.disabled = !usable(snapshot) || !snapshot.current || saved;
    save.lastElementChild.textContent = saved ? 'Current setup saved' : 'Save current setup';
    status.textContent =
      message ||
      (!snapshot.current && usable(snapshot) ? 'Current setup could not be confirmed.' : '');
  }
  async function load() {
    const now = target();
    if (!now || !host.isConnected || busy) return;
    const session = {
      trigger: now.trigger,
      token: now.token,
      api: api(),
      abort: new AbortController(),
    };
    open = session;
    entries.replaceChildren();
    status.textContent = 'Loading…';
    save.hidden = true;
    menu.style.colorScheme = getComputedStyle(now.trigger).colorScheme;
    position();
    menu.showPopover();
    launcher.setAttribute('aria-expanded', 'true');
    try {
      const state = await request(route, { op: 'read' }, { signal: session.abort.signal });
      if (!valid(session)) return;
      if (!state?.preferences?.enabled || !usable(state.snapshot)) {
        status.textContent = 'Model presets are unavailable here.';
        return;
      }
      paint(session, state);
      menu.querySelector('button:not([disabled],[hidden])')?.focus({ preventScroll: true });
    } catch {
      if (valid(session)) status.textContent = 'Could not load model presets.';
    }
  }
  async function apply(session, selection) {
    if (busy || !valid(session)) return;
    busy = true;
    try {
      const snapshot = await session.api.snapshot(false);
      if (
        !valid(session) ||
        !usable(snapshot) ||
        snapshot.target.id !== session.state.snapshot.target.id
      )
        return;
      if (sameSelection(selection, snapshot.current)) {
        close();
        return;
      }
      close();
      feedback?.hide();
      const result = await session.api.apply({
        target: snapshot.target,
        expectedRevision: snapshot.revision,
        selection,
      });
      if (result.status !== 'success') reportApplyError(session);
    } catch {
      reportApplyError(session);
    } finally {
      busy = false;
    }
  }
  function reportApplyError(session) {
    if (life.signal.aborted || target()?.token !== session.token || api() !== session.api) return;
    feedback ??= createFloatingFeedback(document.body, { fixed: true });
    feedback.content.textContent = 'Model settings could not be confirmed.';
    feedback.show();
  }
  save.addEventListener(
    'click',
    async () => {
      const session = open;
      if (!session?.state || busy || !valid(session)) return;
      const { snapshot, preferences, revision } = session.state;
      if (!snapshot.current) return;
      busy = true;
      save.disabled = true;
      const model = snapshot.models.find((m) => m.id === snapshot.current.model);
      try {
        const name = uniquePresetName(
          model?.label || snapshot.current.model,
          preferences.presets,
          snapshot.current.speed,
          'codex',
        );
        const result = await request(
          route,
          {
            op: 'save',
            revision,
            target: snapshot.target.id,
            expectedRevision: snapshot.revision,
            name,
          },
          { signal: session.abort.signal },
        );
        if (!valid(session)) return;
        if (result?.preferences) paint(session, result);
        else {
          status.textContent = 'Could not save. Reopen Model presets to refresh.';
          // Keep the old selection locked until the next explicit load.
        }
      } catch {
        if (valid(session)) status.textContent = 'Could not save model preset.';
      } finally {
        busy = false;
      }
    },
    { signal: life.signal },
  );
  launcher.addEventListener(
    'click',
    () => {
      if (open) close();
      else void load();
    },
    { signal: life.signal },
  );
  menu.addEventListener(
    'toggle',
    () => {
      if (!menu.matches(':popover-open')) close();
    },
    { signal: life.signal },
  );
  window.addEventListener(
    'palboo-chat-context',
    () => {
      close();
      schedule();
    },
    { signal: life.signal },
  );
  window.addEventListener('resize', schedule, { signal: life.signal });
  window.addEventListener(
    'keydown',
    (event) => {
      if (event.key !== 'Escape' || !open || !menu.matches(':popover-open')) return;
      event.preventDefault();
      event.stopImmediatePropagation();
      close();
      launcher.focus({ preventScroll: true });
    },
    { capture: true, signal: life.signal },
  );

  return {
    refresh,
    destroy() {
      life.abort();
      cancelAnimationFrame(frame);
      feedback?.destroy();
      close();
      host.remove();
    },
  };
}
