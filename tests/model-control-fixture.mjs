/*
 * [INPUT]: Synthetic model records and fixture options, installed in an isolated browser only.
 * [OUTPUT]: Official-style composer/menu DOM with fixture-owned cleanup, optional read-only electronBridge, correlated capability messages and observations that retain unexpected events.
 * [POS]: Shared fixture for host adapter unit scenarios and real-backend/CDP integration tests.
 * [PROTOCOL]: Parent task owns maps; contains no host adapter injection or real chat/model calls.
 */
export const records = [
  {
    model: 'alpha',
    displayName: 'Alpha',
    supportedReasoningEfforts: ['low', 'high'],
    serviceTiers: ['standard', 'priority'],
  },
  {
    model: 'beta',
    displayName: 'Beta',
    supportedReasoningEfforts: [{ reasoningEffort: 'medium' }, { reasoningEffort: 'high' }],
    serviceTiers: ['standard'],
  },
];
export function installModelControlFixture({ records, options = {} }) {
  if (options.persistent) {
    records.find((entry) => entry.model === 'beta').supportedReasoningEfforts = [
      'max',
      'high',
      'persistent',
    ];
  }
  const state = (window.host = {
    records,
    clicks: [],
    changes: [],
    triggerEvents: 0,
    delay: 0,
    block: '',
    configs: {},
    unexpected: [],
    catalogRequests: [],
    catalogAbandoned: [],
    originalDispatch: window.dispatchEvent,
  });
  // The legacy DOM channel is observation-only; modern directory reads use the bridge.
  window.addEventListener('codex-message-from-view', (event) =>
    state.unexpected.push(event.detail),
  );
  window.sendHostEvent = (detail) => {
    const index = state.unexpected.length;
    window.dispatchEvent(new CustomEvent('codex-message-from-view', { detail }));
    if (state.unexpected[index] !== detail) throw Error('Fixture did not receive its host event');
    state.unexpected.splice(index, 1);
  };
  window.capability = (id = 1, data = records) => {
    sendHostEvent({ type: 'mcp-request', request: { id, method: 'model/list' } });
    window.dispatchEvent(
      new MessageEvent('message', {
        data: { type: 'mcp-response', message: { id, result: { data } } },
      }),
    );
  };
  window.catalogResponse = (id, result, hostId = 'local', error = undefined) =>
    window.dispatchEvent(
      new MessageEvent('message', {
        data: { type: 'mcp-response', hostId, message: { id, result, error } },
      }),
    );
  if (options.bridge) {
    window.electronBridge = {
      sendMessageFromView(message) {
        if (message.type === 'mcp-request-abandon') {
          state.catalogAbandoned.push(message.requestId);
          return Promise.resolve();
        }
        if (message.hostId !== 'local' || message.request?.method !== 'model/list') {
          state.unexpected.push(message);
          return Promise.reject(new Error('Unexpected host request'));
        }
        state.catalogRequests.push(message.request);
        if (state.rejectCatalog) return Promise.reject(new Error('Host disconnected'));
        if (!options.manualCatalog)
          queueMicrotask(() =>
            catalogResponse(message.request.id, { data: state.records, nextCursor: null }),
          );
        return Promise.resolve();
      },
    };
  }
  window.clearMenus = () =>
    document.querySelectorAll('[data-fixture-menu]').forEach((node) => {
      if (!options.closingMenuMs) return node.remove();
      if (node.dataset.state === 'closed') return;
      node.dataset.state = 'closed';
      if (options.invisibleClosingMenu) node.style.visibility = 'hidden';
      node
        .animate([{ opacity: 1 }, { opacity: 0 }], { duration: options.closingMenuMs })
        .finished.then(() => {
          if (options.removeMenuOnFrame) requestAnimationFrame(() => node.remove());
          else node.remove();
        });
    });
  window.addChat = (id, dialog = false) => {
    const pane = document.createElement('section');
    pane.dataset.threadId = id;
    if (dialog) {
      pane.setAttribute('role', 'dialog');
      pane.className = 'floatingSurface';
    }
    pane.innerHTML = `<header>${id}</header><div class="thread-scroll-container" style="height:80px">Synthetic task</div><form data-codex-composer-root><div class="ProseMirror" contenteditable="true" style="height:40px">Draft ${id}</div><button type="button" aria-haspopup="menu" data-selected-reasoning-effort="low">Alpha low</button></form>`;
    document.body.append(pane);
    state.configs[id] = { model: 'alpha', reasoning: 'low', speed: 'standard' };
    const trigger = pane.querySelector('button');
    const render = () => {
      const config = state.configs[id];
      trigger.textContent = `${records.find((entry) => entry.model === config.model).displayName} ${config.reasoning}`;
      trigger.dataset.selectedReasoningEffort = config.reasoning;
    };
    const open = () => {
      state.clicks.push({ id, action: 'open' });
      if (
        options.closingMenuMs &&
        document.querySelector('[data-fixture-menu][data-state="closed"]')
      )
        return;
      if (state.onOpen) state.onOpen(pane);
      if (state.block === 'open') return;
      if (document.getElementById(`main-${id}`)) {
        clearMenus();
        return;
      }
      const main = document.createElement('div');
      main.id = `main-${id}`;
      main.setAttribute('role', 'menu');
      main.dataset.fixtureMenu = '';
      main.dataset.state = 'open';
      main.tabIndex = -1;
      if (options.labelledMenu) {
        trigger.id = `trigger-${id}`;
        main.setAttribute('aria-labelledby', trigger.id);
      }
      const config = state.configs[id];
      if (options.openPlaceholder) trigger.textContent = 'Select model';
      if (options.unknownMenu) {
        main.textContent = 'An unsupported future picker';
      } else if (options.modern) {
        const draw = (view = options.advancedOnly ? 'advanced' : 'simple') => {
          if (options.advancedOnly) view = 'advanced';
          const fastLabel =
            config.speed === 'fast'
              ? options.standardLabel ||
                (options.fastLabel === '启用快速模式' ? '启用标准模式' : 'Enable standard mode')
              : options.fastLabel || 'Enable fast mode';
          main.replaceChildren();
          const root = document.createElement('div');
          root.dataset.modelPickerView = view;
          main.append(root);
          const inactive = document.createElement('div');
          inactive.dataset.modelPickerView = view === 'simple' ? 'advanced' : 'simple';
          inactive.setAttribute('aria-hidden', 'true');
          inactive.inert = true;
          inactive.innerHTML =
            '<div role="menuitemradio" data-model-selected="true">Hidden model</div>';
          main.append(inactive);
          if (options.sharedViewRoot !== false && view === 'advanced') {
            inactive.removeAttribute('data-model-picker-view');
            const marker = options.semanticFastCheckbox
              ? `data-max-power-selection="false" aria-label="${fastLabel}"`
              : `data-fast-mode-enabled="${config.speed === 'fast'}"`;
            inactive.innerHTML = options.semanticFastWrapper
              ? `<div data-max-power-selection="false"><div role="menuitemcheckbox" aria-checked="${config.speed === 'fast'}" aria-label="${fastLabel}"></div></div>`
              : `<div role="menuitemcheckbox" aria-checked="${config.speed === 'fast'}" ${marker}></div>`;
            root.append(inactive);
          }
          if (options.openPlaceholder) trigger.textContent = 'Select model';
          if (view === 'advanced') {
            for (const model of records) {
              const choice = document.createElement('div');
              choice.setAttribute('role', 'menuitemradio');
              choice.setAttribute(
                'aria-checked',
                String(
                  (!options.defaultRecommendation || state.explicitModel) &&
                    config.model === model.model,
                ),
              );
              if (config.model === model.model) choice.dataset.modelSelected = 'true';
              if (options.lockedModel === model.model)
                choice.setAttribute('aria-describedby', 'locked-help');
              choice.innerHTML = `<span>${model.displayName}</span>`;
              choice.addEventListener('click', () => {
                if (choice.getAttribute('aria-checked') === 'true') {
                  if (options.checkedModelBehavior === 'stay') return;
                  if (options.checkedModelBehavior === 'close') {
                    clearMenus();
                    render();
                    return;
                  }
                  draw();
                  return;
                }
                state.explicitModel = true;
                config.model = model.model;
                config.reasoning = model.supportedReasoningEfforts.map((effort) =>
                  typeof effort === 'string' ? effort : effort.reasoningEffort,
                )[0];
                config.speed = 'standard';
                state.changes.push({ id, ...config });
                render();
                draw(options.modelViewAfterSelection || 'simple');
              });
              root.append(choice);
            }
          } else {
            const toggle = document.createElement('div');
            toggle.setAttribute('role', 'menuitem');
            toggle.dataset.modelPickerViewToggle = 'true';
            toggle.setAttribute('aria-label', 'Select model');
            toggle.innerHTML = `<span>${records.find((m) => m.model === config.model).displayName}</span><span>${config.reasoning}</span>`;
            toggle.addEventListener('click', () => draw('advanced'));
            root.append(toggle);
            const slider = document.createElement('div');
            slider.setAttribute('role', 'menuitem');
            slider.dataset.reasoningSlider = 'true';
            slider.textContent = 'Power';
            slider.addEventListener('keydown', (e) => {
              if (options.defaultRecommendation && !state.explicitModel) config.model = 'beta';
              const efforts = records
                .find((m) => m.model === config.model)
                .supportedReasoningEfforts.map((effort) =>
                  typeof effort === 'string' ? effort : effort.reasoningEffort,
                );
              if (options.persistent && config.model === 'beta') {
                efforts.splice(0, efforts.length, 'high', 'max');
              }
              const current = efforts.indexOf(config.reasoning);
              const next = current + (e.key === 'ArrowRight' ? 1 : e.key === 'ArrowLeft' ? -1 : 0);
              if (next >= 0 && next < efforts.length && next !== current) {
                config.reasoning = efforts[next];
                state.changes.push({ id, ...config });
                render();
                draw();
              }
            });
            root.append(slider);
            if (options.persistent && config.model === 'beta') {
              // 官方菜单的普通轨道与独立档都标记为 slider。独立档由外层刻度接收 click。
              const tick = document.createElement('div');
              tick.dataset.singleTick = '2';
              const control = document.createElement('div');
              control.dataset.reasoningSlider = 'true';
              control.setAttribute('role', 'menuitemcheckbox');
              control.setAttribute('aria-label', options.persistentLabel || 'Persistent');
              control.setAttribute('aria-checked', String(config.reasoning === 'persistent'));
              control.textContent = '◯';
              tick.append(control);
              tick.addEventListener('click', () => {
                state.clicks.push({ id, action: 'persistent' });
                if (options.persistent === 'ignored') return;
                config.reasoning = config.reasoning === 'persistent' ? 'max' : 'persistent';
                state.changes.push({ id, ...config });
                render();
                if (options.persistent === 'close') clearMenus();
                else draw();
              });
              if (options.persistent === 'delayed') setTimeout(() => root.append(tick), 75);
              else root.append(tick);
              if (options.persistent === 'disabled') control.setAttribute('aria-disabled', 'true');
              if (options.persistent === 'duplicate') root.append(tick.cloneNode(true));
              if (options.persistent === 'mixed') control.setAttribute('aria-checked', 'mixed');
            }
            if (config.model !== 'beta') {
              const fast = document.createElement('div');
              fast.setAttribute('role', 'menuitemcheckbox');
              fast.setAttribute('aria-checked', String(config.speed === 'fast'));
              if (options.semanticFastCheckbox) {
                if (!options.semanticFastWrapper) fast.dataset.maxPowerSelection = 'false';
                fast.setAttribute('aria-label', fastLabel);
              } else fast.dataset.fastModeEnabled = String(config.speed === 'fast');
              fast.textContent = 'Fast';
              if (options.nestedFastMarker) {
                const glyph = document.createElement('span');
                glyph.textContent = '⚡';
                glyph.dataset.fastModeEnabled = String(config.speed === 'fast');
                fast.replaceChildren(glyph);
              }
              if (options.remountFastOnPointerDown)
                fast.addEventListener('pointerdown', () => draw());
              fast.addEventListener('click', () => {
                config.speed = config.speed === 'fast' ? 'standard' : 'fast';
                state.changes.push({ id, ...config });
                render();
                if (options.closeAfterFast) clearMenus();
                else draw();
              });
              if (options.speedFlyout) {
                const names = options.speedLabels || {
                  standard: 'Standard',
                  fast: 'Fast',
                  ultrafast: 'Ultra Fast',
                };
                fast.setAttribute('role', 'menuitem');
                fast.setAttribute('aria-haspopup', 'menu');
                fast.setAttribute(
                  'aria-label',
                  `${options.speedLabels ? '速度' : 'Speed'} ${names[config.speed]}`,
                );
                const flyout = fast.cloneNode(false);
                flyout.textContent = '⚡';
                const openSpeed = () => {
                  const sub = document.createElement('div');
                  sub.id = 'speed-menu';
                  sub.setAttribute('role', 'menu');
                  sub.dataset.fixtureMenu = '';
                  sub.dataset.state = 'open';
                  flyout.setAttribute('aria-controls', sub.id);
                  for (const speed of [
                    'standard',
                    'fast',
                    ...(options.ultraSpeed ? ['ultrafast'] : []),
                  ]) {
                    const item = document.createElement('div');
                    item.setAttribute('role', 'menuitem');
                    item.innerHTML = `<span>${names[speed]}</span><span>Speed option description</span>`;
                    item.addEventListener('click', () => {
                      config.speed = speed;
                      state.changes.push({ id, ...config });
                      sub.remove();
                      render();
                      draw();
                    });
                    sub.append(item);
                  }
                  sub.addEventListener('keydown', (e) => {
                    if (e.key === 'Escape') sub.remove();
                  });
                  document.body.append(sub);
                };
                if (options.ultraSpeed) {
                  flyout.dataset.radixCollectionItem = '';
                  flyout.addEventListener('keydown', (event) => {
                    if (event.key === 'ArrowRight') openSpeed();
                  });
                } else flyout.addEventListener('click', openSpeed);
                root.append(flyout);
              } else if (options.semanticFastWrapper) {
                const wrapper = document.createElement('div');
                wrapper.dataset.maxPowerSelection = 'false';
                wrapper.append(fast);
                root.append(wrapper);
              } else root.append(fast);
            }
          }
        };
        draw();
      } else
        for (const section of ['model', 'reasoning', 'speed']) {
          if (section === 'speed' && config.model === 'beta') continue;
          const row = document.createElement('div');
          row.setAttribute('role', 'menuitem');
          row.setAttribute('aria-haspopup', 'menu');
          row.tabIndex = -1;
          row.textContent = `${section} ${section === 'model' ? records.find((entry) => entry.model === config.model).displayName : config[section]}`;
          if (section === 'model' && options.inlineModel) {
            row.textContent = records.find((entry) => entry.model === config.model).displayName;
            row.dataset.modelPickerModelRow = 'true';
          }
          main.append(row);
          row.addEventListener('click', () => {
            state.clicks.push({ id, action: section });
            if (state.onSubmenu) state.onSubmenu(section, pane);
            if (state.block === section) return;
            const menu = document.createElement('div');
            menu.id = `sub-${id}`;
            const inline =
              (options.inlineModel && section === 'model') ||
              (options.flatReasoning && section === 'reasoning');
            if (!inline) {
              menu.setAttribute('role', 'menu');
              menu.dataset.fixtureMenu = '';
            }
            menu.dataset.state = 'open';
            row.setAttribute('aria-controls', menu.id);
            const choices =
              section === 'model'
                ? records.map((entry) => [entry.model, entry.displayName])
                : section === 'reasoning'
                  ? (config.model === 'alpha' ? ['low', 'high'] : ['medium', 'high']).map((key) => [
                      key,
                      key,
                    ])
                  : [
                      ['standard', 'Standard'],
                      ['fast', 'Fast'],
                    ];
            for (const [key, title] of choices) {
              const item = document.createElement('div');
              item.setAttribute('role', 'menuitem');
              item.textContent = title;
              if (state.disabled === `${section}:${key}`)
                item.setAttribute('aria-disabled', 'true');
              item.addEventListener('click', () => {
                state.clicks.push({ id, action: `select:${section}:${key}` });
                clearMenus();
                const commit = () => {
                  if (state.reject === section) return;
                  config[section] = key;
                  if (section === 'model') {
                    config.reasoning = key === 'beta' ? 'medium' : 'low';
                    config.speed = 'standard';
                  }
                  state.changes.push({ id, ...config });
                  render();
                };
                if (state.holdCommit) state.pendingCommit = commit;
                else if (state.delay) setTimeout(commit, state.delay);
                else commit();
                if (state.onSelect) state.onSelect(section, pane);
              });
              menu.append(item);
            }
            (inline ? main : document.body).append(menu);
          });
          if (options.flatReasoning && section === 'reasoning') {
            row.click();
            row.remove();
          }
        }
      main.addEventListener('keydown', (event) => {
        if (event.key === 'Escape') {
          state.clicks.push({ id, action: 'close' });
          if (options.closeAcrossWaitDeadline) {
            // The caller observes the open menu synchronously, then wakes after its local deadline.
            const now = performance.now.bind(performance);
            queueMicrotask(() => {
              clearMenus();
              render();
              performance.now = () => now() + 550;
            });
            return;
          }
          clearMenus();
          render();
        }
      });
      document.body.append(main);
      trigger.setAttribute('aria-controls', options.labelledMenu ? `${main.id}-content` : main.id);
      main.focus();
      if (options.remountMainAfterOpen)
        queueMicrotask(() => {
          const current = main.cloneNode(false);
          while (main.firstChild) current.append(main.firstChild);
          current.addEventListener('keydown', (event) => {
            if (event.key === 'Escape') {
              clearMenus();
              render();
            }
          });
          main.replaceWith(current);
        });
    };
    trigger.addEventListener('pointerdown', () => {
      state.triggerEvents++;
      if (state.openDelay) setTimeout(open, state.openDelay);
      else open();
    });
    return pane;
  };
  addChat('chat-a');
  if (options.two) addChat('chat-b');
  if (options.inherited)
    window.__codexPlusQuickModelPresets = {
      getModelListCache: () => records,
      destroy: () => {
        throw new Error('must not disable legacy');
      },
    };
}

// The trigger may update optimistically before the reopened menu confirms the committed key.
export function installWebModelMenu({
  sharedLabel,
  order,
  key,
  initial = 'none',
  evidence = 'requested',
  redraw = 'reopen',
  inspect = false,
}) {
  document.body.innerHTML =
    '<main><textarea id="prompt-textarea">Temporary draft</textarea><button data-testid="model-selector-button" aria-controls="picker">Picker</button></main>';
  const trigger = document.querySelector('button');
  const label = (id) => (sharedLabel || id === 'a' ? 'Thinking' : 'Instant');
  const state = {
    opens: 0,
    current: true,
    writes: [],
    choice: inspect ? null : { key, label: label(key) },
  };
  window.webMenu = state;
  trigger.onclick = () => {
    state.opens++;
    const menu = document.createElement('div');
    menu.id = 'picker';
    menu.setAttribute('role', 'menu');
    trigger.setAttribute('aria-expanded', 'true');
    const close = () => {
      trigger.setAttribute('aria-expanded', 'false');
      menu.remove();
    };
    menu.onkeydown = (event) => {
      if (event.key === 'Escape') close();
    };
    function render(snapshot, ids) {
      menu.replaceChildren();
      for (const id of ids) {
        const row = document.createElement('button');
        row.dataset.testid = snapshot === 'duplicate' ? key : id;
        if (id === key && snapshot === 'rekeyed') row.dataset.testid = 'replacement';
        row.setAttribute('role', 'menuitemradio');
        const selected =
          snapshot === 'both' ||
          (snapshot === 'other' && id !== key) ||
          (['requested', 'requested with stale trigger', 'renamed', 'rekeyed'].includes(snapshot) &&
            id === key);
        row.setAttribute('aria-checked', String(selected));
        row.textContent = snapshot === 'renamed' && id === key ? 'Pro' : label(id);
        row.onclick = () => {
          state.writes.push(id);
          trigger.textContent = label(id);
          if (evidence === 'unknown trigger' || evidence === 'accessible trigger')
            trigger.textContent = 'Picker';
          if (evidence === 'accessible trigger')
            trigger.setAttribute('aria-label', 'Model selector ' + label(id));
          const other = order.find((otherId) => otherId !== id);
          if (evidence === 'conflicting trigger')
            trigger.setAttribute('aria-label', 'Model selector ' + label(other));
          if (evidence === 'requested with stale trigger') trigger.textContent = label(other);
          if (evidence === 'cancelled') state.current = false;
          if (redraw === 'in place') render(evidence, [...order].reverse());
          else close();
        };
        menu.append(row);
      }
    }
    const first = state.opens === 1;
    render(
      first ? initial : evidence,
      !first && redraw === 'reverse' ? [...order].reverse() : order,
    );
    document.body.append(menu);
  };
}
