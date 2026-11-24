/* [INPUT]: CodexHost 0.10.2 的版本化只读探针、输入框附近的 Agent 控件、外部模型菜单、已校验的来源聊天ID与当前聊天上下文。
 * [OUTPUT]: window.__palbooHostCompatibility，按输入框判断官方/外部模型与 Agent 切换能力，仅列出 Codex、就绪 CLI 与当前选择。外部模型与完整档位分别回读，支持模型快切、新会话直接切换 CLI，以及已锁定会话新建聊天并携带上下文交接切换 CLI。
 * [POS]: 上游适配边界；接力采集可接收已核验的云端文字历史，缺失或未知协议拒绝写入。
 * [PROTOCOL]: 变更时同步 codex/AGENTS.md。 */
(() => {
  // Remains a standalone CDP script; the mounted workspace supplies UI localization.
  const tr = (source, values = {}) =>
    window['__companionFloatingPanel']?.translate?.(source, values) ??
    source.replace(/\{\{(\w+)\}\}/g, (match, key) => String(values[key] ?? match));

  const OWN_UI =
    '[data-companion-stepwise-root],[data-palboo-dock],[data-codexpp-qmp-root],[data-palboo-prompt],[data-palboo-features-root],[data-palboo-launcher]';

  /** @param {Element | null | undefined} node */
  const clean = (node) =>
    String(node?.getAttribute?.('aria-label') || node?.textContent || '')
      .replace(/\s+/g, ' ')
      .trim();

  /** @param {Element | null | undefined} node */
  const isVisible = (node) =>
    node instanceof HTMLElement &&
    node.isConnected &&
    !node.closest('[hidden],[inert],[aria-hidden="true"]') &&
    getComputedStyle(node).visibility === 'visible' &&
    node.getBoundingClientRect().width > 0 &&
    node.getBoundingClientRect().height > 0;

  /** @param {Element | null | undefined} node */
  const isButtonEnabled = (node) =>
    node instanceof HTMLButtonElement &&
    !node.disabled &&
    node.getAttribute('aria-disabled') !== 'true';

  /**
   * @param {Element | null | undefined} node
   * @returns {node is HTMLElement}
   */
  const isActionable = (node) =>
    node instanceof HTMLElement &&
    isVisible(node) &&
    !node.closest(OWN_UI) &&
    !(node instanceof HTMLButtonElement && node.disabled) &&
    node.getAttribute('aria-disabled') !== 'true' &&
    !node.hasAttribute('data-disabled');

  const esc = (value) =>
    typeof CSS !== 'undefined' && typeof CSS.escape === 'function'
      ? CSS.escape(String(value))
      : String(value).replace(/["\\]/g, '\\$&');

  const canonicalThinking = (value) =>
    String(value ?? '')
      .trim()
      .toLowerCase();

  function normalizeExternalReasoning(list) {
    if (!Array.isArray(list)) return [];
    const items = [...new Set(list.map(canonicalThinking).filter(Boolean))];
    return items.length === 0 || (items.length === 1 && items[0] === 'off') ? [] : items;
  }

  function findAgentScope(composer) {
    const boundary = composer?.closest?.('[data-codex-composer-root],[data-chatgpt-composer]');
    let scope = composer?.parentElement;
    while (scope && scope !== document.body) {
      // Stop before another input area can lend us its retained Agent controls.
      if (scope.querySelectorAll('.ProseMirror,textarea,[contenteditable="true"]').length > 1)
        break;
      const controls = scope.querySelectorAll('[data-codexhost-agent-control]');
      if (controls.length) return { scope, controls };
      if (scope === boundary) break;
      scope = scope.parentElement;
    }
    return { scope: null, controls: [] };
  }

  function externalModelDom(scope, composerId) {
    if (!composerId) return null;
    const selector = `[data-codexhost-model-control="${esc(composerId)}"]`;
    const control = scope?.querySelector(selector) || document.querySelector(selector);
    const trigger = control?.querySelector(
      'button[aria-haspopup="menu"],[role="button"][aria-haspopup="menu"]',
    );
    const menu = ownedMenu(control, `${composerId}-model-menu`);
    const submenu = ownedMenu(control, `${composerId}-model-submenu`);
    return control && trigger && (menu || submenu) ? { control, trigger, menu, submenu } : null;
  }

  // 旧输入区可能保留同名菜单；只认当前控件内的菜单，旧版外置菜单须全页唯一。
  function ownedMenu(control, id) {
    const selector = `[id="${esc(id)}"]`;
    const local = control ? [...control.querySelectorAll(selector)] : [];
    const matches = local.length ? local : [...document.querySelectorAll(selector)];
    return matches.length === 1 ? matches[0] : null;
  }

  function readAgentInfo(composerId, status, selection, control) {
    const menu = ownedMenu(control, `${composerId}-agent-menu`);
    const buttons = menu
      ? [...menu.querySelectorAll('button[data-agent][role="menuitemradio"]')]
      : [];
    const options = [];
    const seen = new Set();
    const locked = selection?.phase === 'locked';
    const current = String(selection?.agent || '').trim();
    // 上游菜单包含尚未安装的候选；快切只列出已就绪项，并保留当前选择。
    const listed = (id) =>
      id === 'codex' || id === current || status?.availability?.[id] === 'ready';
    const enabled = Array.isArray(status?.enabledAgents) ? status.enabledAgents : [];
    // 宿主会禁用已锁定输入框的全部菜单项；接力的目标是另一个输入框。
    const canHandoff = (id) =>
      enabled.includes(id) && (id === 'codex' || status?.availability?.[id] === 'ready');
    for (const button of buttons) {
      const id = String(button.getAttribute('data-agent') || '').trim();
      if (!id || seen.has(id) || !listed(id)) continue;
      seen.add(id);
      const labelNode = button.querySelector('.codexhost-agent-picker__item-label');
      const label = clean(labelNode) || clean(button) || id;
      const available = locked ? canHandoff(id) : isButtonEnabled(button);
      options.push({ id, label, available });
    }
    if (!options.length) {
      for (const raw of enabled) {
        const id = String(raw || '').trim();
        if (!id || seen.has(id) || !listed(id)) continue;
        seen.add(id);
        const availability = status?.availability?.[id];
        options.push({
          id,
          label: id === 'codex' ? 'Codex' : id,
          available: locked
            ? canHandoff(id)
            : id === 'codex' || !availability || availability === 'ready',
        });
      }
    }
    const triggerLabel = clean(control?.querySelector('.codexhost-agent-picker__label'));
    const matched = options.find((item) => item.id === current);
    return {
      current,
      label: matched?.label || triggerLabel || (current === 'codex' ? 'Codex' : current),
      locked,
      options,
    };
  }

  /** @param {Element | null | undefined} composer */
  function capability(composer) {
    if (
      composer?.closest?.('[data-chatgpt-composer]') &&
      !composer.closest('[data-codex-composer-root]')
    ) {
      return {
        officialModel: false,
        externalModel: false,
        message: tr('当前是 ChatGPT 聊天，请切回 Codex 聊天后再切换 CLI'),
        agent: null,
      };
    }
    const probe = window.__codexhostRendererBindingProbeV1;
    const { scope, controls } = findAgentScope(composer);
    if (controls.length) {
      if (controls.length !== 1)
        return {
          officialModel: false,
          externalModel: false,
          message: tr('无法确认当前 CodexHost Agent'),
          agent: null,
        };
      const control = controls[0];
      const id = control.getAttribute('data-codexhost-agent-control');
      if (!probe)
        return {
          officialModel: false,
          externalModel: false,
          message: tr('CodexHost 状态接口尚未就绪'),
          agent: null,
        };
      let selection, agentInfo;
      try {
        const status = probe.status();
        if (status?.version !== 2)
          return {
            officialModel: false,
            externalModel: false,
            message: tr('当前 CodexHost 版本尚未适配模型切换'),
            agent: null,
          };
        const selections = Array.isArray(status.selections)
          ? status.selections.filter((item) => item.composerId === id)
          : null;
        // 重绑可能保留同 ID 的旧记录；只有 Agent 与锁定状态全部一致才视为同一选择。
        if (
          !id ||
          !selections?.length ||
          typeof selections[0]?.agent !== 'string' ||
          !selections[0]?.agent ||
          !['draft', 'locked'].includes(selections[0].phase) ||
          selections.some(
            (item) => item.agent !== selections[0].agent || item.phase !== selections[0].phase,
          )
        )
          return {
            officialModel: false,
            externalModel: false,
            message: tr('无法确认当前 CodexHost Agent'),
            agent: null,
          };
        selection = selections[0];
        agentInfo = readAgentInfo(id, status, selection, control);
      } catch {
        return {
          officialModel: false,
          externalModel: false,
          message: tr('无法读取 CodexHost Agent 状态'),
          agent: null,
        };
      }
      if (selection.agent === 'codex') {
        return {
          officialModel: true,
          externalModel: false,
          message: '',
          composerId: id,
          agent: agentInfo,
        };
      }
      const ext = externalModelDom(scope, id);
      if (ext) {
        return {
          officialModel: false,
          externalModel: true,
          message: '',
          composerId: id,
          agent: agentInfo,
        };
      }
      return {
        officialModel: false,
        externalModel: false,
        message: tr('当前使用 {{agent}}，请通过 CodexHost 切换模型', { agent: selection.agent }),
        composerId: id,
        agent: agentInfo,
      };
    }
    return probe || document.querySelector('[data-codexhost-agent-control]')
      ? {
          officialModel: false,
          externalModel: false,
          message: tr('CodexHost 输入框尚未就绪'),
          agent: null,
        }
      : { officialModel: true, externalModel: false, message: '', agent: null };
  }

  /** @param {Element | null | undefined} composer */
  function readExternal(composer) {
    const cap = capability(composer);
    if (!cap.externalModel || !cap.composerId) {
      return {
        status: 'unavailable',
        message:
          cap.message ||
          tr('当前使用 {{agent}}，请通过 CodexHost 切换模型', {
            agent: cap.agent?.current || 'Agent',
          }),
        models: [],
        current: null,
        stamp: '',
        agent: cap.agent || null,
      };
    }
    const { scope } = findAgentScope(composer);
    const ext = externalModelDom(scope, cap.composerId);
    if (!ext) {
      return {
        status: 'unavailable',
        message: tr('CodexHost 模型菜单尚未就绪'),
        models: [],
        current: null,
        stamp: '',
        agent: cap.agent,
      };
    }
    const rawSig = ext.control.getAttribute('data-catalog-signature') || '';
    let parsed = null;
    if (rawSig) {
      try {
        parsed = JSON.parse(rawSig);
      } catch {}
    }
    const models = [];
    const seen = new Set();
    if (Array.isArray(parsed?.models)) {
      for (const item of parsed.models) {
        const id = String(item?.ref?.id ?? item?.id ?? '').trim();
        const baseLabel = String(item?.label || id).trim();
        const resolved = String(item?.resolvedModelLabel || '').trim();
        if (!id || !baseLabel || seen.has(id)) continue;
        seen.add(id);
        const label =
          resolved && resolved.toLowerCase() !== baseLabel.toLowerCase()
            ? `${baseLabel} · ${resolved}`
            : baseLabel;
        models.push({
          id,
          label,
          reasoning: normalizeExternalReasoning(item?.supportedThinkingOptionIds),
          fast: false,
        });
      }
    }
    const modelButtons = ext.submenu
      ? [...ext.submenu.querySelectorAll('button[data-model-id][role="menuitemradio"]')]
      : [];
    if (!models.length && modelButtons.length) {
      const fallbackThinking = ext.menu
        ? [
            ...ext.menu.querySelectorAll('button[data-thinking-option-id][role="menuitemradio"]'),
          ].map((btn) => btn.getAttribute('data-thinking-option-id'))
        : [];
      const reasoning = normalizeExternalReasoning(fallbackThinking);
      for (const button of modelButtons) {
        const id = String(button.getAttribute('data-model-id') || '').trim();
        if (!id || seen.has(id)) continue;
        seen.add(id);
        const mainText =
          clean(button.querySelector('.codexhost-model-picker__item-main')) || clean(button) || id;
        const subText = clean(button.querySelector('.codexhost-model-picker__item-sub'));
        const label =
          subText && subText.toLowerCase() !== mainText.toLowerCase()
            ? `${mainText} · ${subText}`
            : mainText;
        models.push({ id, label, reasoning, fast: false });
      }
    }
    const checkedModelBtn = modelButtons.find((btn) => btn.getAttribute('aria-checked') === 'true');
    const checkedModelId = String(checkedModelBtn?.getAttribute('data-model-id') || '').trim();
    const selectedModel =
      models.find((m) => m.id === checkedModelId) ||
      (parsed?.modelLabel
        ? models.find(
            (m) =>
              m.label === parsed.modelLabel ||
              m.label.split(' · ')[0] === parsed.modelLabel ||
              m.id === parsed.modelLabel,
          )
        : null) ||
      null;
    const thinkingButtons = ext.menu
      ? [...ext.menu.querySelectorAll('button[data-thinking-option-id][role="menuitemradio"]')]
      : [];
    const checkedThinkingButtons = thinkingButtons.filter(
      (btn) => btn.getAttribute('aria-checked') === 'true',
    );
    const checkedThinkingId =
      checkedThinkingButtons.length === 1
        ? canonicalThinking(checkedThinkingButtons[0].getAttribute('data-thinking-option-id'))
        : '';
    let current = null;
    if (
      selectedModel &&
      (!selectedModel.reasoning.length || selectedModel.reasoning.includes(checkedThinkingId))
    ) {
      const reasoning = selectedModel.reasoning.length ? checkedThinkingId : '';
      current = { model: selectedModel.id, reasoning, speed: 'standard' };
    }
    const busy = ext.trigger.getAttribute('aria-busy') === 'true';
    const agentLabel = cap.agent?.label || cap.agent?.current || 'Agent';
    let status = 'ready';
    let message = '';
    if (!models.length) {
      status = 'waiting';
      message = busy
        ? tr('正在读取 {{agent}} 可用模型…', { agent: agentLabel })
        : tr('当前 {{agent}} 暂无可切换的模型', { agent: agentLabel });
    } else if (!current) {
      status = 'waiting';
    }
    const stamp = JSON.stringify([
      cap.composerId,
      cap.agent?.current,
      cap.agent?.locked,
      cap.agent?.options,
      rawSig,
      current,
      busy,
    ]);
    return {
      status,
      message,
      models,
      current,
      selectedModelId: selectedModel?.id,
      stamp,
      agent: cap.agent,
    };
  }

  async function waitCondition(
    fn,
    signal,
    timeoutMs = 4500,
    timeoutMessage = '等待 CodexHost 响应超时',
    pollIntervalMs = 25,
  ) {
    const deadline = performance.now() + timeoutMs;
    while (performance.now() < deadline) {
      if (signal?.aborted) throw new Error(String(signal.reason || tr('操作已取消')));
      const value = fn();
      if (value) return value;
      await new Promise((resolve, reject) => {
        const timer = setTimeout(() => {
          signal?.removeEventListener('abort', onAbort);
          resolve();
        }, pollIntervalMs);
        const onAbort = () => {
          clearTimeout(timer);
          reject(new Error(String(signal.reason || tr('操作已取消'))));
        };
        signal?.addEventListener('abort', onAbort, { once: true });
      });
    }
    throw new Error(tr(timeoutMessage));
  }

  async function selectExternal(composer, selection, signal) {
    const state = await waitCondition(
      () => {
        const current = readExternal(composer);
        return current.models.length ? current : null;
      },
      signal,
      4500,
      '等待 CLI 模型列表超时',
    );
    const cap = capability(composer);
    const { scope } = findAgentScope(composer);
    const ext = externalModelDom(scope, cap.composerId);
    if (!ext) throw new Error(tr('CodexHost 模型菜单尚未就绪'));
    const targetModel = state.models.find((m) => m.id === selection?.model);
    const validReasoning = targetModel
      ? targetModel.reasoning.length
        ? targetModel.reasoning.includes(selection?.reasoning)
        : !selection?.reasoning
      : false;
    if (!targetModel || !validReasoning || selection?.speed !== 'standard') {
      throw new Error(tr('完整配置不受当前 CLI 支持，未做任何修改'));
    }
    const checkTarget = () => {
      if (signal?.aborted) throw new Error(String(signal.reason || tr('操作已取消')));
      if (!composer.isConnected || !scope?.contains(composer))
        throw new Error(tr('目标聊天或 DOM 已变化'));
    };
    // A click can cold-resume the host session before the configuration write.
    const waitForSelection = (matches) =>
      waitCondition(
        () => {
          checkTarget();
          const menu = externalModelDom(scope, cap.composerId);
          if (!menu || menu.trigger.getAttribute('aria-busy') === 'true') return null;
          const next = readExternal(composer);
          if (next.agent && next.agent.current !== cap.agent?.current)
            throw new Error(tr('无法确认当前 CodexHost Agent'));
          return matches(next) ? next : null;
        },
        signal,
        35_000,
        '等待 CodexHost 响应超时',
        125,
      );
    checkTarget();
    if (state.selectedModelId !== selection.model) {
      const btn = ext.submenu?.querySelector(
        `button[data-model-id="${esc(selection.model)}"][role="menuitemradio"]`,
      );
      if (!(btn instanceof HTMLButtonElement) || !isButtonEnabled(btn)) {
        throw new Error(tr('当前 CLI 模型选项不可用'));
      }
      btn.click();
      await waitForSelection(
        (next) => next.selectedModelId === selection.model && (selection.reasoning || next.current),
      );
    }
    checkTarget();
    const afterModel = readExternal(composer);
    const refreshedModel = afterModel.models.find((m) => m.id === selection.model);
    if (
      refreshedModel?.reasoning.length &&
      selection.reasoning &&
      afterModel.current?.reasoning !== selection.reasoning
    ) {
      const liveExt = externalModelDom(scope, cap.composerId);
      const tBtn = liveExt?.menu?.querySelector(
        `button[data-thinking-option-id="${esc(selection.reasoning)}"][role="menuitemradio"]`,
      );
      if (!(tBtn instanceof HTMLButtonElement) || !isButtonEnabled(tBtn)) {
        throw new Error(tr('当前 CLI 思考强度选项不可用'));
      }
      tBtn.click();
      await waitForSelection(
        (next) =>
          next.current?.model === selection.model && next.current.reasoning === selection.reasoning,
      );
    }
    checkTarget();
    return readExternal(composer);
  }

  /** @param {Element | null | undefined} target */
  function readDraftText(target) {
    if (target instanceof HTMLTextAreaElement || target instanceof HTMLInputElement) {
      return target.value;
    }
    const isBlock = (node) =>
      node instanceof Element && /^(P|DIV|LI|UL|OL|PRE|BLOCKQUOTE|H[1-6])$/.test(node.tagName);
    const readNode = (node, trailingBreak = null) => {
      if (node.nodeType === Node.TEXT_NODE) return node.nodeValue || '';
      if (!(node instanceof Element)) return '';
      if (node.tagName === 'BR') return node === trailingBreak ? '' : '\n';
      if (node === target || isBlock(node)) {
        let tail = node.lastChild;
        while (tail instanceof Element && !isBlock(tail) && tail.lastChild) tail = tail.lastChild;
        trailingBreak = tail instanceof Element && tail.tagName === 'BR' ? tail : null;
      }
      let value = '';
      let previousBlock = false;
      let seen = false;
      for (const child of node.childNodes) {
        const block = isBlock(child);
        const text = readNode(child, trailingBreak);
        if (!block && !text) continue;
        if (seen && (previousBlock || (block && !value.endsWith('\n')))) value += '\n';
        value += text;
        previousBlock = block;
        seen = true;
      }
      return value;
    };
    return target ? readNode(target) : '';
  }

  /** @param {Element | null | undefined} node */
  function extractReadableText(node) {
    if (!(node instanceof Element)) return '';
    const clone = /** @type {Element} */ (node.cloneNode(true));
    clone
      .querySelectorAll(`h4.sr-only,button,[role="button"],svg,[aria-hidden="true"],${OWN_UI}`)
      .forEach((item) => item.remove());
    clone.querySelectorAll('br').forEach((br) => br.replaceWith('\n'));
    clone
      .querySelectorAll('p,li,pre,h1,h2,h3,h4,h5,h6,blockquote,tr')
      .forEach((block) => block.append('\n\n'));
    return String(clone.textContent || '')
      .replace(/\r\n?/g, '\n')
      .replace(/[ \t]+\n/g, '\n')
      .replace(/\n{3,}/g, '\n\n')
      .trim();
  }

  /**
   * @param {Element | null | undefined} composer
   * @param {Element | null | undefined} [scroll]
   * @param {{ id?: string, title?: string } | null} [target]
   */
  function collectHandoffContext(composer, scroll, target = null, history = null) {
    const cap = capability(composer);
    const cloud = Array.isArray(history);
    if (
      !cloud &&
      (!cap.agent?.locked || !scroll?.matches('.thread-scroll-container') || !isVisible(scroll))
    )
      return null;
    const turns = [];
    if (cloud) {
      for (const message of history) {
        if (!['user', 'assistant'].includes(message.role) || !Array.isArray(message.content))
          return null;
        if (
          message.content.some(
            (item) => item.content_type !== 'text' || typeof item.text !== 'string',
          )
        )
          return null;
        const text = message.content
          .filter((item) => item.content_type === 'text')
          .map((item) => item.text)
          .join('\n');
        if (message.role === 'user') turns.push({ user: text, assistant: '' });
        else if (turns.length && !turns.at(-1).assistant) turns.at(-1).assistant = text;
        else turns.push({ user: '', assistant: text });
      }
    } else if (scroll) {
      const turnNodes = [...scroll.querySelectorAll('[data-content-search-turn-key]')];
      for (const turn of turnNodes) {
        const readRole = (role) => {
          const labels = [...turn.querySelectorAll('h4.sr-only')];
          const label = labels.find((item) => {
            const explicit = String(item.getAttribute('data-conversation-role') || '')
              .trim()
              .toLowerCase();
            if (explicit) return explicit === role;
            const txt = String(item.textContent || '').trim();
            return role === 'user'
              ? /^(你说|you said|user)/i.test(txt)
              : /^(chatgpt|assistant|codex)/i.test(txt);
          });
          let text = extractReadableText(label?.parentElement);
          if (role === 'user') text = text.replace(/\s*\b\d{1,2}:\d{2}$/, '').trim();
          return text;
        };
        const user = readRole('user');
        const assistant = readRole('assistant');
        if (user || assistant) turns.push({ user, assistant });
      }
      if (!turns.length) {
        const roleNodes = [...scroll.querySelectorAll('[data-message-author-role]')];
        let pendingUser = '';
        for (const item of roleNodes) {
          const role = String(item.getAttribute('data-message-author-role') || '')
            .trim()
            .toLowerCase();
          const content = extractReadableText(item);
          if (!content) continue;
          if (role === 'user') {
            if (pendingUser) turns.push({ user: pendingUser, assistant: '' });
            pendingUser = content.replace(/\s*\b\d{1,2}:\d{2}$/, '').trim();
          } else if (role === 'assistant') {
            turns.push({ user: pendingUser, assistant: content });
            pendingUser = '';
          }
        }
        if (pendingUser) turns.push({ user: pendingUser, assistant: '' });
      }
    }
    const draft = readDraftText(composer);
    return {
      locked: !cloud,
      sourceAgent: cloud ? 'ChatGPT' : cap?.agent?.label || cap?.agent?.current || 'CLI',
      title: String(target?.title || '').trim(),
      targetId: String(target?.id || '').trim(),
      turns,
      draft,
    };
  }

  function visibleComposers() {
    return [...document.querySelectorAll('.ProseMirror,[contenteditable="true"],textarea')].filter(
      (node) =>
        isVisible(node) &&
        !node.closest(OWN_UI) &&
        (node.hasAttribute('data-codex-composer') ||
          !!node.closest('[data-codex-composer-root]') ||
          !node.closest('.messaging-root.messaging-embedded')),
    );
  }

  /** @param {Element | null | undefined} composer @param {Element | null | undefined} scope */
  function findNewChatButton(composer, scope, sourceTargetId = '') {
    const explicit = [
      ...document.querySelectorAll(
        '[data-codexhost-new-thread],[data-testid*="new-chat" i],[data-testid*="new-thread" i]',
      ),
    ].filter(isActionable);

    const leftPanel = document.querySelector('aside.app-shell-left-panel');
    if (leftPanel) {
      const convId =
        sourceTargetId ||
        scope
          ?.querySelector?.('[data-above-composer-conversation-id]')
          ?.getAttribute('data-above-composer-conversation-id') ||
        composer
          ?.closest?.('[data-conversation-id],[data-thread-id],[data-session-id]')
          ?.getAttribute('data-conversation-id') ||
        '';
      const rows = [...leftPanel.querySelectorAll('[data-app-action-sidebar-thread-row]')].filter(
        isVisible,
      );
      const matchingRows = rows.filter((row) => {
        const id = row.getAttribute('data-app-action-sidebar-thread-id') || '';
        return convId
          ? id === convId ||
              id ===
                `${row.getAttribute('data-app-action-sidebar-thread-host-id') || 'local'}:${convId}`
          : row.getAttribute('data-app-action-sidebar-thread-selected') === 'true' ||
              row.getAttribute('aria-current') === 'page';
      });
      const activeRow = matchingRows.length === 1 ? matchingRows[0] : null;
      if (activeRow) {
        let cur = activeRow.parentElement;
        while (cur && cur !== leftPanel && cur !== document.body) {
          const btns = [...cur.querySelectorAll('button')].filter(
            (b) =>
              isActionable(b) &&
              /开始新聊天|创建新聊天|new chat in|start a new chat/i.test(
                b.getAttribute('aria-label') || b.getAttribute('title') || '',
              ),
          );
          if (btns.length === 1) return btns[0];
          if (cur.matches('[data-app-action-sidebar-section]')) break;
          cur = cur.parentElement;
        }
      }
    }

    const combinedSidebar = !!leftPanel?.querySelector('[data-app-action-sidebar-section]');
    const codexExplicit = explicit.filter(
      (node) =>
        !combinedSidebar ||
        node.hasAttribute('data-codexhost-new-thread') ||
        node.closest('[data-app-action-sidebar-section]'),
    );
    if (codexExplicit.length) return codexExplicit.length === 1 ? codexExplicit[0] : null;
    const candidates = [
      ...document.querySelectorAll('aside.app-shell-left-panel button, nav button'),
    ];
    const actions = candidates.filter((node) => {
      if (!isActionable(node)) return false;
      const label = String(
        node.getAttribute('aria-label') || node.textContent || node.getAttribute('title') || '',
      )
        .replace(/\s+/g, ' ')
        .trim();
      return /^(?:新聊天|新建聊天|新线程|新建线程|new chat|new thread|start new chat)$/i.test(
        label,
      );
    });
    // Combined hosts expose an explicit task-creation action for custom
    // Codex sections, including tasks outside projects. Recents may be inert.
    const taskActions = [
      ...document.querySelectorAll(
        'aside.app-shell-left-panel [data-app-action-sidebar-section] button',
      ),
    ].filter(
      (node) =>
        isActionable(node) &&
        /^(?:在 .+ 中创建新聊天|create (?:a )?new (?:chat|thread) in .+)$/i.test(
          node.getAttribute('aria-label') || node.getAttribute('title') || '',
        ),
    );
    if (taskActions.length) return taskActions.length === 1 ? taskActions[0] : null;
    // The top “New chat” opens ChatGPT in the combined app. Recents belongs
    // to Codex tasks; never substitute the ChatGPT entry for CLI handoff.
    const codexSections = [
      ...document.querySelectorAll(
        'aside.app-shell-left-panel [data-app-action-sidebar-section-heading="Recents"]',
      ),
    ].filter(isVisible);
    if (codexSections.length) {
      const codexActions = actions.filter((node) =>
        codexSections.some((section) => section.contains(node)),
      );
      return codexActions.length === 1 ? codexActions[0] : null;
    }
    // Legacy Codex-only hosts have a single generic navigation action.
    if (combinedSidebar) return null;
    return actions.length === 1 ? actions[0] : null;
  }

  /** @param {Element} target @param {string} prompt */
  function fillComposerPrompt(target, prompt) {
    if (!(target instanceof HTMLElement)) return;
    target.focus();
    if (target instanceof HTMLTextAreaElement || target instanceof HTMLInputElement) {
      const proto = Object.getPrototypeOf(target);
      const desc = Object.getOwnPropertyDescriptor(proto, 'value');
      if (desc && typeof desc.set === 'function') desc.set.call(target, prompt);
      else target.value = prompt;
      target.dispatchEvent(
        new InputEvent('input', { bubbles: true, inputType: 'insertText', data: prompt }),
      );
      target.dispatchEvent(new Event('change', { bubbles: true }));
      return;
    }
    const selection = window.getSelection?.();
    if (selection) {
      const range = document.createRange();
      range.selectNodeContents(target);
      selection.removeAllRanges();
      selection.addRange(range);
    }
    let inserted = false;
    try {
      inserted = document.execCommand?.('insertText', false, prompt) === true;
    } catch {
      inserted = false;
    }
    if (!inserted || !readDraftText(target).trim()) {
      if (target.classList.contains('ProseMirror')) {
        target.innerHTML = '';
        for (const line of String(prompt).split('\n')) {
          const p = document.createElement('p');
          if (line) p.textContent = line;
          else p.appendChild(document.createElement('br'));
          target.appendChild(p);
        }
      } else {
        target.textContent = prompt;
      }
    }
    target.dispatchEvent(
      new InputEvent('input', { bubbles: true, inputType: 'insertText', data: prompt }),
    );
    target.dispatchEvent(new Event('change', { bubbles: true }));
  }

  async function switchDraftAgent(composer, desired, signal) {
    const cap = capability(composer);
    if (!cap.agent || !cap.composerId) {
      throw new Error(cap.message || tr('无法确认当前 CodexHost Agent'));
    }
    if (cap.agent.locked) {
      throw new Error(tr('当前会话已锁定 CLI，请新建聊天后再切换'));
    }
    const option = cap.agent.options?.find((item) => item.id === desired);
    if (!option || !option.available) {
      throw new Error(tr('目标 CLI 当前不可用'));
    }
    if (cap.agent.current === desired) return cap;
    const { controls } = findAgentScope(composer);
    const control = controls.length === 1 ? controls[0] : null;
    const menu = control && ownedMenu(control, `${cap.composerId}-agent-menu`);
    const btn = menu?.querySelector(`button[data-agent="${esc(desired)}"][role="menuitemradio"]`);
    if (!(btn instanceof HTMLButtonElement) || !isButtonEnabled(btn)) {
      throw new Error(tr('目标 CLI 切换入口不可用'));
    }
    if (signal?.aborted) throw new Error(String(signal.reason || tr('操作已取消')));
    btn.click();
    await waitCondition(
      () => {
        const next = capability(composer);
        if (next.agent?.current !== desired) return null;
        if (desired === 'codex') return next.officialModel ? next : null;
        return next.externalModel || next.agent?.current === desired ? next : null;
      },
      signal,
      5000,
      'CLI 切换未生效',
    );
    if (desired !== 'codex') {
      try {
        await waitCondition(
          () => {
            const ext = readExternal(composer);
            return ext.models.length ? ext : null;
          },
          signal,
          1200,
        );
      } catch {}
    }
    return capability(composer);
  }

  async function selectAgent(composer, targetAgent, signal, options = {}) {
    const cap = capability(composer);
    if (!cap.agent || !cap.composerId) {
      throw new Error(cap.message || tr('无法确认当前 CodexHost Agent'));
    }
    const desired = String(targetAgent || '').trim();
    const option = cap.agent.options?.find((item) => item.id === desired);
    if (!option || !option.available) {
      throw new Error(tr('目标 CLI 当前不可用'));
    }
    const handoffPrompt = typeof options?.handoffPrompt === 'string' ? options.handoffPrompt : '';
    if (!cap.agent.locked) {
      if (handoffPrompt) throw new Error(tr('目标聊天或 DOM 已变化'));
      return { ...(await switchDraftAgent(composer, desired, signal)), composer };
    }
    if (!handoffPrompt) {
      throw new Error(tr('当前会话已锁定 CLI，请新建聊天后再切换'));
    }
    if (desired === cap.agent.current || readDraftText(composer) !== options.sourceDraft)
      throw new Error(tr('来源草稿已变化，请刷新后重试'));
    if (signal?.aborted) throw new Error(String(signal.reason || tr('操作已取消')));
    const { scope } = findAgentScope(composer);
    // A hidden draft can be mounted before navigation; only already visible drafts
    // are ineligible. The locked source itself may be reused as a fresh composer.
    const priorDrafts = new Set();
    const priorDraftBindings = new Set();
    for (const node of visibleComposers()) {
      const before = capability(node);
      if (!before.agent || !before.composerId || (node === composer && before.agent.locked))
        continue;
      priorDrafts.add(node);
      priorDraftBindings.add(before.composerId);
    }
    const newChatBtn = findNewChatButton(composer, scope, options.sourceTargetId);
    if (!(newChatBtn instanceof HTMLElement)) {
      throw new Error(tr('未找到宿主新聊天入口，请手动新建聊天后切换 CLI'));
    }
    const newDrafts = () =>
      visibleComposers().filter((node) => {
        const current = capability(node);
        return (
          current.composerId &&
          !priorDrafts.has(node) &&
          !priorDraftBindings.has(current.composerId) &&
          current.agent &&
          !current.agent.locked
        );
      });
    newChatBtn.click();
    const newComposer = await waitCondition(
      () => {
        const drafts = newDrafts();
        return drafts.length === 1 ? drafts[0] : null;
      },
      signal,
      10000,
      '等待新聊天输入框就绪超时',
    );
    const binding = capability(newComposer).composerId;
    const originalDraft = readDraftText(newComposer);
    const assertDraft = () => {
      if (signal?.aborted) throw new Error(String(signal.reason || tr('操作已取消')));
      const drafts = newDrafts();
      if (
        drafts.length !== 1 ||
        drafts[0] !== newComposer ||
        capability(newComposer).composerId !== binding ||
        readDraftText(newComposer) !== originalDraft
      )
        throw new Error(tr('新聊天草稿或输入目标已变化，已停止交接'));
    };
    assertDraft();
    // The host may reopen an unsent draft for the project. Only reuse occupied
    // drafts already bound to the requested CLI; never change their CLI or replace their content.
    if (originalDraft && capability(newComposer).agent?.current !== desired)
      throw new Error(tr('新聊天有其他 CLI 的未发送草稿，已保留原内容'));
    const nextCap = await switchDraftAgent(newComposer, desired, signal);
    assertDraft();
    if (nextCap.agent?.current !== desired) throw new Error(tr('CLI 切换未生效'));
    newComposer.focus();
    assertDraft();
    if (originalDraft === handoffPrompt || originalDraft.endsWith(`\n\n${handoffPrompt}`))
      return { ...nextCap, composer: newComposer };
    if (originalDraft) {
      const suffix = `${originalDraft.endsWith('\n\n') ? '' : originalDraft.endsWith('\n') ? '\n' : '\n\n'}${handoffPrompt}`;
      if (newComposer instanceof HTMLTextAreaElement || newComposer instanceof HTMLInputElement) {
        fillComposerPrompt(newComposer, originalDraft + suffix);
      } else {
        const selection = window.getSelection();
        const range = document.createRange();
        range.selectNodeContents(newComposer);
        range.collapse(false);
        selection?.removeAllRanges();
        selection?.addRange(range);
        if (!selection || !document.execCommand?.('insertText', false, suffix))
          throw new Error(tr('CLI 已切换，但无法追加交接草稿'));
      }
      if (readDraftText(newComposer) !== originalDraft + suffix)
        throw new Error(tr('无法确认交接内容已填入，请核对新聊天'));
    } else {
      fillComposerPrompt(newComposer, handoffPrompt);
      if (readDraftText(newComposer) !== handoffPrompt)
        throw new Error(tr('无法确认交接内容已填入，请核对新聊天'));
    }
    return { ...nextCap, composer: newComposer };
  }

  window.__palbooHostCompatibility = {
    capability,
    readExternal,
    selectExternal,
    selectAgent,
    collectHandoffContext,
  };
})();
