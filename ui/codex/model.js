/*
 * [INPUT]: 官方 DOM 菜单/已提交模型控件状态、CodexHost 兼容适配、稳定聊天标记/新聊天输入区和关联的 model/list 消息；缺失目录时通过本机 electronBridge 只读补取，不依赖工作台锁定。
 * [OUTPUT]: window.__palbooModelControl 的异步 snapshot/apply/codexCatalog 和同步 presence/cancel/dispose/inputTarget/prepareHandoff，dispose同时回收独立额度读取；inputTarget只读当前唯一输入目标及新旧宿主按钮的模型、推理与速度选择，prepareHandoff只读提取跨CLI交接所需的当前会话上下文与草稿。
 * [POS]: include_str / Page.addScriptToEvaluateOnNewDocument 可独立安装的宿主边界。
 * [PROTOCOL]: 父任务维护集成和地图；本文件不写 React、持久存储或发送模型生成请求。
 * snapshot(false) 不操作 DOM；目录缺失时合并、限频读取 model/list。refresh=true 显式重试目录并探测菜单、完整回读。target 无法确认时 id/title 为空。
 * apply 返回 {status,message,snapshot,previous,diagnostic}；status 为 success/partial/failed。
 * 显式 snapshot/apply 附有界阶段诊断，不含目标、聊天正文或 DOM；被动读取不产生诊断。
 * 速度菜单在写入前消失时，复核同一配置后最多重开一次。
 * restore 是调用方恢复意图标记，无隐式回滚；selection 须通过能力校验。外部模型未公布档位时，空档位由宿主决定。
 * revision 是实例内不透明的乐观并发令牌，包含目标/DOM/能力/可观察配置变化。
 * 未发送的新聊天以当前官方输入区的实例身份作为临时 target；不保存、不继承旧聊天身份。
 *
 * Adapted from Model Deck v0.3.9: https://github.com/0xTotoroX/model-deck/blob/main/src/index.js
 * projectModels/tierSupportsFast, canonicalReasoning, accessibleText/isVisible,
 * normalizeModelLabel, sectionRow/menuItems/itemLabel, dispatchPointerActivation,
 * model/list request correlation and official menu probing patterns.
 * MIT License — Copyright (c) 2026 0xTotoroX
 * Permission is hereby granted, free of charge, to any person obtaining a copy
 * of this software and associated documentation files (the "Software"), to deal
 * in the Software without restriction, including without limitation the rights
 * to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
 * copies of the Software, and to permit persons to whom the Software is
 * furnished to do so, subject to the following conditions:
 * The above copyright notice and this permission notice shall be included in all
 * copies or substantial portions of the Software.
 * THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
 * IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
 * FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
 * AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
 * LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
 * OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
 * SOFTWARE.
 */
(() => {
  'use strict';
  // Remains a standalone CDP script; the mounted workspace supplies UI localization.
  const tr = (source, values = {}) =>
    window.__companionFloatingPanel?.translate?.(source, values) ??
    source.replace(/\{\{(\w+)\}\}/g, (match, key) => String(values[key] ?? match));

  const KEY = '__palbooModelControl';
  const CAPABILITIES = Symbol.for('palboo.modelCapabilities.v2');
  window[KEY]?.dispose?.();
  const OWN =
    '[data-companion-stepwise-root],[data-palboo-dock],[data-codexpp-qmp-root],[data-palboo-prompt]';
  const EDITOR = '.ProseMirror,[contenteditable="true"],textarea';
  const MENU =
    '[role="menu"][data-state="open"],[role="listbox"],[data-radix-menu-content][data-state="open"]';
  // 宿主 CSS 模块同时存在旧下划线和新连字符命名；测速与配置失效使用同一边界。
  const PICKER_PART = {
    group: '[class*="_ModelPickerTriggerModelGroup_"],[class*="ModelPickerTriggerModelGroup-"]',
    model: '[class*="_ModelPickerTriggerModelText_"],[class*="ModelPickerTriggerModelText-"]',
    mode: '[class*="_ModelPickerTriggerInlineModeIcon_"],[class*="ModelPickerTriggerInlineModeIcon-"]',
  };
  const IDS = ['data-conversation-id', 'data-thread-id', 'data-session-id'];
  const MARKERS = ['data-above-composer-conversation-id', 'data-response-annotation-conversation'];
  const PREFIX = {
    model: /^(?:model|模型)\s*/iu,
    reasoning: /^(?:reasoning(?: effort| level)?|推理强度)\s*/iu,
    speed: /^(?:speed|速度)\s*/iu,
  };
  const aliases = {
    无: 'none',
    极低: 'minimal',
    light: 'low',
    轻度: 'low',
    中: 'medium',
    高: 'high',
    'extra high': 'xhigh',
    极高: 'xhigh',
    maximum: 'max',
    最大: 'max',
    最高: 'max',
    超高: 'ultra',
    持续: 'persistent',
  };
  const life = new AbortController();
  const requests = new Map();
  const CATALOG_TIMEOUT_MS = 3500;
  const CATALOG_RETRY_MS = 30000;
  let catalogRead = null,
    nextCatalogRead = 0;
  const nodeIds = new WeakMap();
  const epoch = Array.from(crypto.getRandomValues(new Uint32Array(4))).join('-');
  let disposed = false,
    models = [],
    capabilityVersion = 0,
    requestSequence = 0,
    acceptedSequence = 0;
  let lastInteraction = null,
    cache = null,
    operation = null,
    dispatching = false;
  let nodeSequence = 0,
    revision = 0,
    fingerprint = '',
    observer;
  const clone = (value) => JSON.parse(JSON.stringify(value));
  const text = (node) =>
    String(
      node?.getAttribute('aria-label') || node?.getAttribute('title') || node?.textContent || '',
    )
      .replace(/\s+/g, ' ')
      .trim();
  const canonical = (value) => {
    const key = String(value ?? '')
      .trim()
      .toLowerCase();
    return aliases[key] || key;
  };
  const normalized = (value) =>
    String(value || '')
      .trim()
      .toLowerCase()
      .replace(/^gpt[-\s]*/i, '')
      .replace(/[_-]+/g, ' ')
      .replace(/\s+/g, ' ');
  const one = (values) => (values.length === 1 ? values[0] : null);
  const all = (root, selector) => [...root.querySelectorAll(selector)];
  const visible = (node) =>
    node instanceof HTMLElement &&
    node.isConnected &&
    !node.closest('[hidden],[inert],[aria-hidden="true"]') &&
    getComputedStyle(node).visibility === 'visible' &&
    node.getBoundingClientRect().width > 0 &&
    node.getBoundingClientRect().height > 0;
  const owned = (node) => Boolean(node?.closest(OWN));
  const disabled = (node) =>
    !node ||
    node.disabled ||
    node.getAttribute('aria-disabled') === 'true' ||
    node.hasAttribute('data-disabled');
  const supportsSpeed = (model, speed) =>
    speed === 'standard' ||
    (speed === 'fast' && model.fast) ||
    (speed === 'ultrafast' && model.ultrafast === true);
  function nodeKey(node) {
    if (!node) return 0;
    if (!nodeIds.has(node)) nodeIds.set(node, ++nodeSequence);
    return nodeIds.get(node);
  }
  function projectModels(records) {
    if (!Array.isArray(records)) return [];
    const result = [],
      seen = new Set();
    for (const item of records) {
      const id = typeof item?.model === 'string' ? item.model.trim() : '';
      const label = typeof item?.displayName === 'string' ? item.displayName.trim() : '';
      const reasoning = [
        ...new Set(
          (Array.isArray(item?.supportedReasoningEfforts) ? item.supportedReasoningEfforts : [])
            .map((v) => canonical(typeof v === 'string' ? v : v?.reasoningEffort))
            .filter(Boolean),
        ),
      ];
      if (!id || !label || !reasoning.length || seen.has(id)) continue;
      seen.add(id);
      const tiers = Array.isArray(item.serviceTiers) ? item.serviceTiers : [];
      const key = (tier) =>
        typeof tier === 'string'
          ? tier
          : (tier?.id ?? tier?.key ?? tier?.value ?? tier?.tier ?? '');
      const fast = tiers.some(
        (tier) =>
          /^(priority|fast)$/i.test(key(tier)) ||
          /^fast$/i.test(tier?.name ?? tier?.displayName ?? tier?.label ?? ''),
      );
      const ultrafast = tiers.some((tier) => /^ultrafast$/i.test(key(tier)));
      result.push({ id, label, reasoning, fast, ...(ultrafast ? { ultrafast } : {}) });
    }
    return result;
  }
  function accept(records) {
    const next = projectModels(records);
    // Keep only validated capabilities across adapter reloads in this document.
    // Current selection, request correlation and revisions belong to each instance.
    document[CAPABILITIES] = next.map(({ id, label, reasoning, fast, ultrafast }) => ({
      model: id,
      displayName: label,
      supportedReasoningEfforts: [...reasoning],
      serviceTiers: [...(fast ? ['priority'] : []), ...(ultrafast ? ['ultrafast'] : [])],
    }));
    if (JSON.stringify(next) !== JSON.stringify(models)) {
      models = next;
      capabilityVersion++;
      cache = null;
    }
  }
  accept(document[CAPABILITIES]);
  try {
    const inherited = window.__codexPlusQuickModelPresets?.getModelListCache?.();
    if (Array.isArray(inherited)) accept(inherited);
  } catch {}
  function sendCatalogMessage(message) {
    return window.electronBridge?.sendMessageFromView?.(message);
  }
  function finishCatalog(read, records = null) {
    if (catalogRead !== read) return false;
    clearTimeout(read.timer);
    catalogRead = null;
    if (read.id) {
      try {
        Promise.resolve(
          sendCatalogMessage({ type: 'mcp-request-abandon', hostId: 'local', requestId: read.id }),
        ).catch(() => {});
      } catch {}
    }
    if (records && read.sequence >= acceptedSequence && !disposed) {
      acceptedSequence = read.sequence;
      accept(records);
    }
    read.resolve();
    return true;
  }
  function requestCatalogPage(read, cursor = null) {
    const id = `palboo-models:${epoch}:${read.sequence}:${read.cursors.size}`;
    read.id = id;
    try {
      Promise.resolve(
        sendCatalogMessage({
          type: 'mcp-request',
          hostId: 'local',
          request: { id, method: 'model/list', params: { cursor, limit: 100 } },
        }),
      ).catch(() => {
        if (read.id === id) finishCatalog(read);
      });
    } catch {
      finishCatalog(read);
    }
  }
  function readCatalog(force = false) {
    if (catalogRead) return catalogRead.promise;
    if (
      disposed ||
      typeof window.electronBridge?.sendMessageFromView !== 'function' ||
      (!force && Date.now() < nextCatalogRead)
    )
      return Promise.resolve();
    nextCatalogRead = Date.now() + CATALOG_RETRY_MS;
    const read = {
      sequence: ++requestSequence,
      records: [],
      cursors: new Set(),
      id: null,
      resolve: null,
    };
    read.promise = new Promise((resolve) => (read.resolve = resolve));
    catalogRead = read;
    read.timer = setTimeout(() => finishCatalog(read), CATALOG_TIMEOUT_MS);
    requestCatalogPage(read);
    return read.promise;
  }
  function receiveCatalog(data, rpc) {
    const read = catalogRead;
    if (!read || rpc?.id !== read.id || data.hostId !== 'local') return false;
    read.id = null;
    if (rpc.error || !Array.isArray(rpc.result?.data)) {
      finishCatalog(read);
      return true;
    }
    const cursor = rpc.result.nextCursor;
    if (
      read.records.length + rpc.result.data.length > 1000 ||
      (cursor != null && typeof cursor !== 'string')
    ) {
      finishCatalog(read);
      return true;
    }
    read.records.push(...rpc.result.data);
    if (cursor) {
      if (read.cursors.has(cursor) || read.cursors.size >= 9) finishCatalog(read);
      else {
        read.cursors.add(cursor);
        requestCatalogPage(read, cursor);
      }
    } else finishCatalog(read, read.records);
    return true;
  }
  function invalidateCatalog() {
    if (catalogRead) finishCatalog(catalogRead);
    requests.clear();
    acceptedSequence = ++requestSequence;
    nextCatalogRead = 0;
    accept([]);
  }
  const originalDispatch = window.dispatchEvent;
  function wrappedDispatch(event) {
    const detail = event?.detail,
      request = detail?.request;
    if (
      !disposed &&
      event?.type === 'codex-message-from-view' &&
      detail?.type === 'mcp-request' &&
      (detail.hostId == null || detail.hostId === 'local') &&
      request?.method === 'model/list' &&
      request.id != null
    ) {
      for (const [key, value] of requests) if (Date.now() - value.at > 60000) requests.delete(key);
      if (requests.size >= 128) requests.delete(requests.keys().next().value);
      requests.set(JSON.stringify(request.id), { sequence: ++requestSequence, at: Date.now() });
    }
    return originalDispatch.call(this, event);
  }
  window.dispatchEvent = wrappedDispatch;
  window.addEventListener(
    'message',
    (event) => {
      if (disposed || (event.source && event.source !== window)) return;
      const data = event.data;
      if (data?.hostId != null && data.hostId !== 'local') return;
      const notification = data?.method ? data : data?.notification;
      if (
        data?.type === 'codex-app-server-connection-changed' ||
        (data?.type === 'mcp-notification' && notification?.method === 'account/updated')
      ) {
        invalidateCatalog();
        return;
      }
      if (data?.type !== 'mcp-response') return;
      const rpc = data.message ?? data.response;
      if (receiveCatalog(data, rpc)) return;
      const key = JSON.stringify(rpc?.id),
        pending = requests.get(key);
      if (!pending) return;
      requests.delete(key);
      if (
        Date.now() - pending.at > 60000 ||
        pending.sequence < acceptedSequence ||
        rpc.error ||
        !Array.isArray(rpc?.result?.data)
      )
        return;
      acceptedSequence = pending.sequence;
      accept(rpc.result.data);
    },
    { capture: true, signal: life.signal },
  );
  function identity(root, scope, roots, draft = false) {
    const values = new Set();
    // Composer/ancestor identity is authoritative. A referenced answer may expose a
    // response-annotation marker for another conversation inside message content.
    const composerMarkers = all(scope, '[data-above-composer-conversation-id]');
    if (root.hasAttribute('data-above-composer-conversation-id')) composerMarkers.push(root);
    composerMarkers
      .filter((node) => !owned(node))
      .forEach((node) => {
        const id = node.getAttribute('data-above-composer-conversation-id');
        if (id) values.add(id);
      });
    for (let node = root; node && node !== document.body; node = node.parentElement) {
      if (roots.filter((entry) => node.contains(entry)).length > 1) break;
      IDS.forEach((name) => {
        if (node.getAttribute(name)) values.add(node.getAttribute(name));
      });
    }
    if (!values.size && !draft) {
      const annotations = all(root, '[data-response-annotation-conversation]');
      if (root.hasAttribute('data-response-annotation-conversation')) annotations.push(root);
      annotations
        .filter((node) => !owned(node))
        .forEach((node) => values.add(node.getAttribute('data-response-annotation-conversation')));
    }
    // Only the sole main chat may inherit the route; never links in message content or pane/tab indices.
    if (!values.size && !draft && roots.length === 1 && !root.closest('[role="dialog"],aside')) {
      const match = location.pathname.match(/\/(?:c|conversation|threads)\/([^/?#]+)/i);
      if (match) values.add(match[1]);
    }
    if (!values.size && draft) return `draft:${epoch}:${nodeKey(root)}`;
    const id = one([...values].filter(Boolean));
    return id && id.length <= 256 ? id : '';
  }
  const CODEXHOST_CONTROLS =
    '[data-codexhost-agent-control],[data-codexhost-model-control],[data-codexhost-permission-mode-control],[data-codexhost-harness-command-control]';
  function modelTrigger(scope) {
    const official = one(
      all(scope, 'button[aria-haspopup="menu"],[role="button"][aria-haspopup="menu"]').filter(
        (node) =>
          visible(node) &&
          !owned(node) &&
          !node.closest(CODEXHOST_CONTROLS) &&
          (node.hasAttribute('data-selected-reasoning-effort') ||
            models.some((model) =>
              normalized(`${text(node)} ${node.textContent || ''}`).includes(
                normalized(model.label),
              ),
            ) ||
            /\b(?:gpt[-\s]*)?\d+\.\d+/i.test(text(node))),
      ),
    );
    if (official) return official;
    return one(
      all(
        scope,
        '[data-codexhost-model-control] button[aria-haspopup="menu"],[data-codexhost-model-control] [role="button"][aria-haspopup="menu"]',
      ).filter((node) => visible(node) && !owned(node)),
    );
  }
  function candidates() {
    const roots = all(document, '.thread-scroll-container').filter(
      (root) => visible(root) && !owned(root),
    );
    const chats = roots
      .map((root) => {
        let scope = root;
        while (scope && scope !== document.body) {
          if (roots.filter((entry) => scope.contains(entry)).length !== 1) return null;
          if (all(scope, EDITOR).some((node) => visible(node) && !owned(node))) break;
          scope = scope.parentElement;
        }
        if (!scope || scope === document.body) return null;
        const composer = one(all(scope, EDITOR).filter((node) => visible(node) && !owned(node)));
        if (!composer) return null;
        const id = identity(root, scope, roots);
        const trigger = modelTrigger(scope);
        const title = text(scope.querySelector('header')) || `Chat ${id.slice(-8)}`;
        return { id, title: title.slice(0, 100), root, scope, composer, trigger };
      })
      .filter(Boolean);
    const draftRoots = [
      ...new Set(
        all(document, EDITOR)
          .filter(
            (editor) =>
              visible(editor) &&
              !owned(editor) &&
              (editor.hasAttribute('data-codex-composer') ||
                editor.closest('[data-codex-composer-root]')),
          )
          .map(
            (editor) =>
              editor.closest('[data-codex-composer-root]') ||
              editor.closest('form') ||
              editor.parentElement,
          ),
      ),
    ].filter((root) => {
      if (!root || !visible(root) || owned(root) || chats.some((chat) => chat.scope.contains(root)))
        return false;
      const pane = root.closest('.thread-pane,main,[role="dialog"],dialog');
      return !roots.some((thread) => (pane || root).contains(thread));
    });
    const drafts = draftRoots
      .map((root) => {
        const composer = one(all(root, EDITOR).filter((node) => visible(node) && !owned(node)));
        if (
          !composer ||
          (!composer.hasAttribute('data-codex-composer') &&
            !composer.closest('[data-codex-composer-root]'))
        )
          return null;
        return {
          id: identity(root, root, [...roots, ...draftRoots], true),
          title: tr('新聊天'),
          root,
          scope: root,
          composer,
          trigger: modelTrigger(root),
        };
      })
      .filter(Boolean);
    return [...chats, ...drafts];
  }
  function resolveTarget(requireTrigger = true) {
    if (window.__companionFloatingPanel?.hostPageAllowed?.() === false) return null;
    let choices = candidates();
    const dialogs = all(document, '[role="dialog"],dialog[open]').filter(
      (node) => visible(node) && !owned(node),
    );
    if (dialogs.length) {
      const modal = one(
        dialogs.filter(
          (node) => node.getAttribute('aria-modal') === 'true' || node.matches(':modal'),
        ),
      );
      const foreground =
        modal ||
        one(dialogs.filter((node) => node.contains(document.activeElement))) ||
        one(dialogs);
      if (!foreground?.matches('section[class*="floatingSurface"]')) return null;
      choices = choices.filter((entry) => foreground.contains(entry.root));
    }
    const focused = one(
      choices.filter(
        (entry) => entry.scope.contains(document.activeElement) && !owned(document.activeElement),
      ),
    );
    const tracked =
      lastInteraction &&
      one(
        choices.filter(
          (entry) =>
            entry.id === lastInteraction.id &&
            entry.root === lastInteraction.root &&
            entry.composer === lastInteraction.composer,
        ),
      );
    const target = tracked || focused || one(choices);
    if (
      !target?.id ||
      (requireTrigger && !target.trigger) ||
      candidates().filter((entry) => entry.id === target.id).length !== 1
    )
      return null;
    return target;
  }
  function generating(target) {
    if (!target) return false;
    return all(target.scope, 'button,[role="button"],[data-is-streaming],[data-streaming]').some(
      (node) =>
        !owned(node) &&
        visible(node) &&
        (/^(stop(?: generating| response)?|停止(?:生成|回答)?)$/i.test(text(node)) ||
          node.getAttribute('data-is-streaming') === 'true' ||
          node.getAttribute('data-streaming') === 'true' ||
          all(node, 'svg path').some((path) =>
            /H14\.25C14\.9404 4\.5 15\.5 5\.05964 15\.5 5\.75V14\.25C15\.5 14\.9404/.test(
              path.getAttribute('d') || '',
            ),
          )),
    );
  }
  const triggerStamp = (target) =>
    target
      ? JSON.stringify([
          text(target.trigger),
          target.trigger.querySelector(PICKER_PART.mode)?.outerHTML || '',
          nativePickerSelection(target.trigger) ?? null,
          ...[...target.trigger.attributes]
            .map((a) => [a.name, a.value])
            .filter(([name]) => name.startsWith('data-selected-')),
        ])
      : '';
  const sameTarget = (a, b) =>
    Boolean(
      a && b && ['id', 'root', 'scope', 'composer', 'trigger'].every((key) => a[key] === b[key]),
    );
  function track(event) {
    if (dispatching || disposed || !(event.target instanceof Element) || owned(event.target))
      return;
    const candidate = one(candidates().filter((entry) => entry.scope.contains(event.target)));
    if (candidate) lastInteraction = candidate;
    if (
      event.isTrusted &&
      event.type !== 'focusin' &&
      operation &&
      (event.target.closest(MENU) ||
        event.target === operation.target.trigger ||
        (operation.main &&
          menuOpen(operation.main) &&
          (event.type === 'pointerdown' || event.key === 'Escape')))
    )
      operation.aborted = tr('用户接管官方菜单');
    if (event.isTrusted && !operation && event.target.closest(MENU)) cache = null;
    checkLive();
  }
  document.addEventListener('pointerdown', track, { capture: true, signal: life.signal });
  document.addEventListener('focusin', track, { capture: true, signal: life.signal });
  document.addEventListener('keydown', track, { capture: true, signal: life.signal });
  const sameComposerTarget = (a, b) =>
    Boolean(a && b && ['id', 'root', 'scope', 'composer'].every((key) => a[key] === b[key]));
  function checkLive() {
    if (!operation || operation.aborted) return;
    if (disposed) operation.aborted = tr('适配器已销毁');
    else if (window.__codexPlusQuickModelPresets) operation.aborted = tr('Model Deck 正在运行');
    else if (
      operation.handoff
        ? false
        : operation.agentSwitch
          ? !sameComposerTarget(operation.target, resolveTarget(false))
          : !sameTarget(operation.target, resolveTarget())
    )
      operation.aborted = tr('目标聊天或 DOM 已变化');
    else if (
      !operation.agentSwitch &&
      !operation.external &&
      capabilityVersion !== operation.capabilityVersion
    ) {
      if (operation.refresh) operation.capabilityVersion = capabilityVersion;
      else operation.aborted = tr('官方模型能力已变化');
    }
  }
  observer = new MutationObserver((records) => {
    if (
      operation &&
      !operation.handoff &&
      records.some(
        (record) =>
          [...record.removedNodes].some((node) =>
            (operation.agentSwitch ? ['root', 'composer'] : ['root', 'composer', 'trigger']).some(
              (key) => node.contains(operation.target[key]),
            ),
          ) ||
          (record.type === 'attributes' &&
            [...IDS, ...MARKERS].includes(record.attributeName) &&
            operation.target.scope.contains(record.target) &&
            record.oldValue !== record.target.getAttribute(record.attributeName)),
      )
    )
      operation.aborted = tr('目标身份或 DOM 已替换');
    checkLive();
  });
  function observeOperation() {
    observer.observe(document, {
      childList: true,
      subtree: true,
      attributes: true,
      attributeOldValue: true,
      characterData: true,
    });
  }
  function currentSelection(target) {
    const native = target?.trigger && nativePickerSelection(target.trigger);
    if (native) return native;
    return cache &&
      sameTarget(cache.target, target) &&
      cache.stamp === triggerStamp(target) &&
      cache.capabilityVersion === capabilityVersion
      ? cache.current
      : null;
  }
  function passive() {
    const target = resolveTarget(),
      busy = generating(target);
    const compatibility = window.__palbooHostCompatibility?.capability(target?.composer);
    const isExternal = Boolean(compatibility?.externalModel);
    const external = isExternal
      ? window.__palbooHostCompatibility?.readExternal?.(target?.composer)
      : null;
    const official = compatibility?.officialModel !== false;
    const current = isExternal
      ? external?.current || null
      : official
        ? currentSelection(target)
        : null;
    const activeModels = isExternal ? external?.models || [] : official ? models : [];
    const agent = compatibility?.agent || null;
    const stateKey = JSON.stringify([
      target?.id,
      nodeKey(target?.root),
      nodeKey(target?.scope),
      nodeKey(target?.composer),
      nodeKey(target?.trigger),
      triggerStamp(target),
      capabilityVersion,
      current,
      busy,
      Boolean(window.__codexPlusQuickModelPresets),
      compatibility?.officialModel,
      isExternal,
      external?.stamp || '',
      agent,
      compatibility?.message,
      disposed,
    ]);
    if (stateKey !== fingerprint) {
      fingerprint = stateKey;
      revision++;
    }
    let status = 'ready',
      message = '';
    if (disposed) {
      status = 'unavailable';
      message = tr('适配器已销毁');
    } else if (window.__codexPlusQuickModelPresets) {
      status = 'conflict';
      message = tr('Model Deck 正在运行，请显式关闭后重试');
    } else if (!target) {
      status = 'unavailable';
      message = tr('无法唯一确认聊天身份与输入框，请选择目标聊天');
    } else if (compatibility?.officialModel === false && !isExternal) {
      status = 'unavailable';
      message = compatibility.message;
    } else if (operation) {
      status = 'busy';
    } else if (isExternal) {
      status = external?.status || 'unavailable';
      message = external?.message || '';
    } else if (!models.length) {
      void readCatalog();
      status = 'waiting';
      message = catalogRead ? '' : tr('暂未读取到模型，请刷新重试');
    } else if (!current) {
      status = 'waiting';
    }
    return clone({
      target: { id: target?.id || '', title: target?.title || '' },
      revision: `${epoch}:${revision}`,
      status,
      message,
      current: disposed ? null : current,
      models: activeModels,
      generating: busy,
      ...(agent ? { agent } : {}),
    });
  }
  function guard(op, node) {
    checkLive();
    const compatibility = window.__palbooHostCompatibility?.capability(op.target?.composer);
    if (op.handoff) {
      if (!window.__palbooHostCompatibility) op.aborted ||= tr('无法确认当前 CodexHost Agent');
    } else if (op.agentSwitch) {
      if (!compatibility?.agent)
        op.aborted ||= compatibility?.message || tr('无法确认当前 CodexHost Agent');
    } else if (op.external) {
      if (!compatibility?.externalModel)
        op.aborted ||= compatibility?.message || tr('当前 CLI 模型切换不可用');
    } else if (compatibility?.officialModel === false) {
      op.aborted ||= compatibility.message;
    }
    if (op.controller.signal.aborted || performance.now() >= op.deadline)
      op.aborted ||= String(op.controller.signal.reason || tr('模型切换超时，请刷新后重试'));
    if (op.aborted) {
      op.controller.abort(op.aborted);
      throw new Error(op.aborted);
    }
    if (node && (!visible(node) || disabled(node))) throw new Error(tr('官方控件已失效'));
  }
  function pause(op, delay) {
    guard(op);
    return new Promise((resolve, reject) => {
      const signal = op.controller.signal;
      const done = () => {
        signal.removeEventListener('abort', abort);
        resolve();
      };
      const timer = setTimeout(done, delay);
      const abort = () => {
        clearTimeout(timer);
        reject(new Error(String(signal.reason)));
      };
      signal.addEventListener('abort', abort, { once: true });
    });
  }
  function phase(op, name) {
    op.phase = name;
    if (op.steps.at(-1) !== name && op.steps.length < 32) op.steps.push(name);
  }
  function failure(op, cause) {
    op.failure ||= {
      phase: op.phase,
      message: cause.message,
      openMenus: menus().length,
      ownedMenus: [...op.menus].filter(menuOpen).length,
      mainConnected: op.main?.isConnected === true,
      mainVisible: visible(op.main),
      mainDisabled: op.main ? disabled(op.main) : false,
      triggerExpanded: op.target.trigger.getAttribute('aria-expanded'),
      triggerControls: !!op.target.trigger.getAttribute('aria-controls'),
      pickerViews: op.main
        ? all(op.main, '[data-model-picker-view]')
            .filter(visible)
            .map((n) => n.getAttribute('data-model-picker-view'))
        : [],
    };
    // 阶段只留在本机诊断，界面仅展示操作失败的原因。
    return cause.message;
  }
  const diagnostic = (op) =>
    op
      ? {
          version: 2,
          steps: op.steps,
          failure: op.failure || null,
          mutated: op.mutated,
          cleanupError: op.cleanupError || null,
        }
      : null;
  async function waitFor(op, read, timeout = 1600) {
    const deadline = performance.now() + timeout;
    do {
      guard(op);
      const value = read();
      if (value) return value;
      await pause(op, 25);
      guard(op);
    } while (performance.now() < deadline);
    // 主线程繁忙时，唤醒可能跨过局部截止；先读取已完成的状态，总事务截止仍由guard约束。
    const value = read();
    if (value) return value;
    throw new Error(tr('模型配置未能确认，请刷新后重试'));
  }
  function activate(op, node, mutation = false, readNode = null) {
    guard(op, node);
    if (mutation) {
      op.mutated = true;
      cache = null;
      op.triggerModel = null;
    }
    const options = {
      bubbles: true,
      cancelable: true,
      composed: true,
      button: 0,
      pointerType: 'mouse',
      isPrimary: true,
    };
    dispatching = true;
    try {
      for (const [name, EventType, buttons] of [
        ['pointerdown', PointerEvent, 1],
        ['pointerup', PointerEvent, 0],
        ['click', MouseEvent, 0],
      ]) {
        if (readNode) {
          const current = readNode();
          if (!current) break;
          node = current;
        }
        guard(op, node);
        node.dispatchEvent(new EventType(name, { ...options, buttons, detail: 1 }));
      }
    } finally {
      dispatching = false;
    }
    guard(op);
  }
  const references = (node, attribute, id) =>
    !!id && (node.getAttribute(attribute) || '').split(/\s+/).includes(id);
  const linkedMenu = (trigger, menu) =>
    references(trigger, 'aria-controls', menu.id) ||
    references(menu, 'aria-labelledby', trigger.id);
  function menuOpen(node) {
    if (!visible(node) || owned(node) || node.getAttribute('data-state') === 'closed') return false;
    // A permanent listbox (for example a task list) is not a popup menu.
    return (
      node.getAttribute('role') !== 'listbox' ||
      node.getAttribute('data-state') === 'open' ||
      all(document, '[aria-haspopup][aria-expanded="true"]').some((trigger) =>
        linkedMenu(trigger, node),
      )
    );
  }
  const menus = () => all(document, MENU).filter(menuOpen);
  const liveMenuRow = (menu, row) => menuOpen(menu) && menu.contains(row) && visible(row);
  function menuFamily(main) {
    const family = [main];
    const active = menus();
    for (let i = 0; i < family.length; i++) {
      const triggers = all(family[i], '[aria-haspopup="menu"]');
      for (const menu of active) {
        if (!family.includes(menu) && triggers.some((trigger) => linkedMenu(trigger, menu)))
          family.push(menu);
      }
    }
    return family;
  }
  const sectionRow = (menu, section) => {
    const marked =
      section === 'model' ? one(all(menu, '[data-model-picker-model-row]').filter(visible)) : null;
    if (marked) return marked.closest('[role="menuitem"],button') || marked;
    return one(
      all(menu, '[role="menuitem"][aria-haspopup="menu"]').filter(
        (item) =>
          visible(item) &&
          PREFIX[section].test(
            section === 'speed' ? item.getAttribute('aria-label') || text(item) : text(item),
          ),
      ),
    );
  };
  const rowValue = (row, section) =>
    (section === 'speed' ? row?.getAttribute('aria-label') || text(row) : text(row))
      .replace(PREFIX[section], '')
      .trim();
  const items = (menu) =>
    all(menu, '[role="menuitem"],[role="option"],[role="menuitemradio"]').filter(
      (node) => visible(node) && !disabled(node) && node.getAttribute('aria-haspopup') !== 'menu',
    );
  const label = (node) =>
    node.getAttribute('aria-label') ||
    all(node, 'span')
      .filter((span) => !span.querySelector('span') && text(span))[0]
      ?.textContent.trim() ||
    text(node);
  const matchModel = (value) =>
    one(
      models.filter((model) =>
        [model.id, model.label].some((name) => normalized(name) === normalized(value)),
      ),
    );
  const speedValue = (value) => {
    if (/^(?:ultra[ -]?fast(?:\s|$)|超快)/i.test(value)) return 'ultrafast';
    if (/^(?:fast(?:\s|$)|快速)/i.test(value)) return 'fast';
    if (/^(?:standard(?:\s|$)|标准)/i.test(value)) return 'standard';
    return null;
  };
  function modelFromTrigger(trigger) {
    if (!trigger) return null;
    const candidates = [trigger, ...all(trigger, 'span')].filter(visible);
    const matches = new Set();
    for (const node of candidates) {
      // Hidden measuring copies must not become model evidence.
      const content = [...node.childNodes]
        .filter((child) => child.nodeType === Node.TEXT_NODE)
        .map((child) => child.textContent)
        .join(' ')
        .trim();
      const direct = matchModel(content);
      if (direct) matches.add(direct);
      for (const model of models)
        for (const name of [model.id, model.label]) {
          const value = normalized(content),
            prefix = normalized(name);
          if (
            value.startsWith(prefix + ' ') &&
            model.reasoning.includes(canonical(value.slice(prefix.length).trim()))
          )
            matches.add(model);
        }
    }
    return matches.size === 1 ? [...matches][0] : null;
  }
  // DOM 指针可能指向 alternate；沿已发布根逐条核对父子边，避免读取旧 render 的选择。
  function committedPickerProps(trigger) {
    let first;
    for (let node = trigger, depth = 0; node && depth < 30; node = node.parentElement, depth++) {
      const key = Object.getOwnPropertyNames(node).find((key) => key.startsWith('__reactFiber$'));
      if (key) {
        first = node[key];
        break;
      }
    }
    if (!first) return undefined;
    const previous = [],
      seen = new Set();
    for (let node = first; node && previous.length < 512; node = node.return) {
      if (seen.has(node)) return null;
      seen.add(node);
      previous.push(node);
    }
    let current = previous.at(-1)?.stateNode?.current;
    if (!current) return null;
    const path = [current];
    for (const expected of previous.slice(0, -1).reverse()) {
      let child = current.child,
        count = 0;
      while (child && child !== expected && child !== expected.alternate && count++ < 2000)
        child = child.sibling;
      if (!child || (child !== expected && child !== expected.alternate)) return null;
      path.push(child);
      current = child;
    }
    const candidates = path
      .map((fiber) => fiber.memoizedProps)
      .filter(
        (props) =>
          typeof props?.onSelectModel === 'function' &&
          typeof props.onCommitPower === 'function' &&
          Array.isArray(props.powerSelections),
      );
    return candidates.length ? one(candidates) : undefined;
  }
  function nativePickerSelection(trigger) {
    const props = committedPickerProps(trigger);
    if (props == null) return props;
    const model = one(models.filter((model) => model.id === props.model));
    const reasoning = canonical(props.reasoningEffort);
    if (!model?.reasoning.includes(reasoning) || !Object.hasOwn(props, 'selectedServiceTier'))
      return null;
    const option = one(
      (Array.isArray(props.serviceTierOptions) ? props.serviceTierOptions : []).filter(
        (option) => option?.value === props.selectedServiceTier,
      ),
    );
    if (!option) return null;
    const speed =
      props.selectedServiceTier === null && option.iconKind === null
        ? 'standard'
        : props.selectedServiceTier === 'priority' && option.iconKind === 'fast'
          ? 'fast'
          : props.selectedServiceTier === 'ultrafast' && option.iconKind === 'ultrafast'
            ? 'ultrafast'
            : null;
    return speed && supportsSpeed(model, speed) ? { model: model.id, reasoning, speed } : null;
  }
  // 测速兼容纯图标按钮与旧 DOM。写入仍由官方菜单确认。
  function meterSelection(target) {
    const compatibility = window.__palbooHostCompatibility?.capability(target?.composer);
    if (compatibility?.externalModel) {
      return window.__palbooHostCompatibility?.readExternal?.(target?.composer)?.current || null;
    }
    if (compatibility?.officialModel === false) return null;
    const native = nativePickerSelection(target?.trigger);
    if (native !== undefined) return native;
    const cached = currentSelection(target);
    if (cached) return cached;
    const trigger = target?.trigger;
    const group = trigger && one(all(trigger, PICKER_PART.group).filter(visible));
    const label = group && one(all(group, PICKER_PART.model).filter(visible));
    if (!label) return null;
    const model = matchModel(text(label));
    if (!model) return null;
    const icons = all(group, PICKER_PART.mode);
    let speed = 'standard';
    if (icons.length) {
      // 当前宿主的 Fast 闪电；其他模式图标不猜成 Fast 或普通。
      if (
        icons.length !== 1 ||
        !icons[0].matches('svg') ||
        !icons[0].querySelector('path')?.getAttribute('d')?.startsWith('M11.9125 21.4125')
      )
        return null;
      speed = 'fast';
    }
    if (speed === 'fast' && !model.fast) return null;
    return {
      model: model.id,
      speed,
      reasoning: canonical(trigger.getAttribute('data-selected-reasoning-effort')),
    };
  }
  // 新版把 max-power 标记移到外层；控件身份以同一菜单内的角色和可访问名称核验。
  const fastControls = (main) =>
    all(main, '[data-fast-mode-enabled],[role="menuitemcheckbox"]').filter(
      (node) =>
        node.hasAttribute('data-fast-mode-enabled') ||
        /^(?:启用(?:快速|标准)模式|Enable (?:fast|standard) mode)$/iu.test(
          node.getAttribute('aria-label') || '',
        ),
    );
  const fastCheckbox = (main) =>
    one(
      fastControls(main).filter(
        (node) => node.matches('[role="menuitemcheckbox"]') && visible(node),
      ),
    );
  function readFastMode(main) {
    const checkbox = fastCheckbox(main);
    if (checkbox) return checkbox.getAttribute('aria-checked');
    // 当前宿主在同一组件内保留两套视图；高级目录的隐藏控制区仍携带实时 Fast 状态。
    // 只读该活动组件唯一的语义标记，不匹配另一隐藏视图或点击隐藏控件。
    const view = one(all(main, '[data-model-picker-view="advanced"]').filter(visible));
    const state = view && one(fastControls(view));
    if (!state) return null;
    const value = state.hasAttribute('data-fast-mode-enabled')
      ? state.getAttribute('data-fast-mode-enabled')
      : state.getAttribute('aria-checked');
    const checked = state.getAttribute('aria-checked');
    return ['true', 'false'].includes(value) && (!checked || checked === value) ? value : null;
  }
  function inspectMain(op, main) {
    guard(op, main);
    phase(op, tr('读取当前配置'));
    const modelRow = sectionRow(main, 'model');
    const rowModel = modelRow ? matchModel(rowValue(modelRow, 'model')) : null;
    const toggleModel = modelFromTrigger(
      one(all(main, '[data-model-picker-view-toggle]').filter(visible)),
    );
    const selected = one(all(main, '[data-model-selected="true"]').filter(visible));
    const selectedModel = selected ? matchModel(label(selected)) : null;
    const triggerModel = modelFromTrigger(op.target.trigger);
    const menuModel = rowModel || toggleModel || selectedModel;
    const model = modelRow
      ? rowModel
      : triggerModel || toggleModel || selectedModel || op.triggerModel;
    const rowReasoning = canonical(rowValue(sectionRow(main, 'reasoning'), 'reasoning'));
    const triggerEffort = op.target.trigger.getAttribute('data-selected-reasoning-effort');
    const reasoning = canonical(triggerEffort ?? rowReasoning);
    if (
      (selected && model && selectedModel?.id !== model.id) ||
      (menuModel && triggerModel && menuModel.id !== triggerModel.id)
    ) {
      return {
        ok: false,
        stale: Boolean(menuModel && triggerModel && menuModel.id !== triggerModel.id),
        error: tr('官方模型显示与选中状态不一致'),
      };
    }
    const speedRow = sectionRow(main, 'speed');
    const checked = readFastMode(main);
    const native = nativePickerSelection(op.target.trigger);
    const speed = speedRow
      ? speedValue(rowValue(speedRow, 'speed'))
      : checked === 'true'
        ? 'fast'
        : checked === 'false'
          ? 'standard'
          : native?.model === model?.id && native?.reasoning === reasoning
            ? native.speed
            : model && !model.fast && !model.ultrafast
              ? 'standard'
              : null;
    if (!model || !model.reasoning.includes(reasoning) || !speed || !supportsSpeed(model, speed)) {
      // 同目标菜单与触发器出现明确的模型/档位/速度错配时属于混合态，未知菜单或缺失标记仍直接拒绝。
      const stale = Boolean(
        model &&
        menuModel &&
        ((!model.reasoning.includes(reasoning) &&
          triggerEffort != null &&
          (rowReasoning
            ? model.reasoning.includes(rowReasoning)
            : models.some((entry) => entry.reasoning.includes(reasoning)))) ||
          (speed && !supportsSpeed(model, speed) && Boolean(speedRow || checked))),
      );
      return { ok: false, stale, error: tr('官方完整配置无法精确回读') };
    }
    return { ok: true, current: { model: model.id, reasoning, speed } };
  }
  function readMain(op, main) {
    const check = inspectMain(op, main);
    if (!check.ok) throw new Error(check.error);
    return check.current;
  }
  async function readConsistentMain(op, main) {
    let currentMain = main;
    const deadline = Math.min(op.deadline, performance.now() + 1200);
    for (let reopens = 0; ;) {
      let check = inspectMain(op, currentMain);
      if (check.ok) return check.current;
      if (!check.stale || performance.now() >= deadline) throw new Error(check.error);
      if (all(currentMain, '[data-model-picker-view]').length) {
        const settleUntil = Math.min(deadline, performance.now() + 150);
        while (menuOpen(currentMain) && performance.now() < settleUntil) {
          await pause(op, 25);
          guard(op);
          if (!menuOpen(currentMain)) break;
          check = inspectMain(op, currentMain);
          if (check.ok) return check.current;
          if (!check.stale) throw new Error(check.error);
        }
      }
      if (reopens >= 2 || performance.now() >= deadline) throw new Error(check.error);
      reopens++;
      await closeMenu(op);
      guard(op);
      currentMain = await openMain(op);
      guard(op, currentMain);
    }
  }
  function remember(op, current) {
    guard(op);
    cache = { target: op.target, current, stamp: triggerStamp(op.target), capabilityVersion };
    return current;
  }
  async function settleClosingMenus(op) {
    const closing = [...op.menus].filter(
      (menu) => visible(menu) && !menuOpen(menu) && Number(getComputedStyle(menu).opacity) > 0,
    );
    // Once a visible exit starts, a nearly transparent frame still belongs to the old menu.
    const pending = () =>
      closing.some(
        (menu) =>
          visible(menu) &&
          !menuOpen(menu) &&
          (menu.getAnimations?.() || []).some(
            (animation) => animation.pending || animation.playState === 'running',
          ),
      );
    if (pending()) await waitFor(op, () => !pending(), 800);
    // A finished animation can disappear from getAnimations() one render step
    // before the host's finish callback removes the menu that blocks reopening.
    if (closing.some(visible) && !document.hidden) {
      let rendered = false;
      const frame = requestAnimationFrame(() => (rendered = true));
      try {
        await waitFor(op, () => rendered || document.hidden || !closing.some(visible), 800);
      } finally {
        cancelAnimationFrame(frame);
      }
    }
  }
  async function openMain(op) {
    guard(op);
    await settleClosingMenus(op);
    phase(op, tr('打开主菜单'));
    const active = menus();
    const existing = one(active.filter((menu) => linkedMenu(op.target.trigger, menu)));
    if (active.length) {
      if (!existing || active.some((menu) => !menuFamily(existing).includes(menu)))
        throw new Error(tr('另一个官方菜单仍然打开，请先关闭该菜单再选择模型'));
      // Clicking our control explicitly authorizes this target's already-open menu.
      // Do not toggle its trigger: that would close the very menu we need to read.
      op.main = existing;
      menuFamily(existing).forEach((menu) => op.menus.add(menu));
      return existing;
    }
    op.main = null;
    op.triggerModel = modelFromTrigger(op.target.trigger);
    activate(op, op.target.trigger);
    let candidate = null;
    const main = await waitFor(op, () => {
      const id = op.target.trigger.getAttribute('aria-controls');
      const found = menus().filter((menu) => !id || linkedMenu(op.target.trigger, menu));
      const menu = one(found);
      if (menu) {
        op.main = menu;
        op.menus.add(menu);
      }
      // 原生菜单首次挂载可被当前提交替换；连续两次确认同一关联菜单再读取。
      if (candidate !== menu) {
        candidate = menu;
        return null;
      }
      return menu;
    });
    guard(op, main);
    return main;
  }
  function escapeMenu(op, menu) {
    guard(op, menu);
    dispatching = true;
    try {
      menu.dispatchEvent(
        new KeyboardEvent('keydown', {
          key: 'Escape',
          code: 'Escape',
          bubbles: true,
          cancelable: true,
        }),
      );
    } finally {
      dispatching = false;
    }
  }
  async function closeMenu(op) {
    guard(op);
    phase(op, tr('关闭自有菜单'));
    if (op.main) menuFamily(op.main).forEach((menu) => op.menus.add(menu));
    // Escape usually closes the deepest menu first. Some hosts listen only on
    // the parent; fall back to that same owned parent, never body or another menu.
    for (const menu of [...op.menus].reverse()) {
      guard(op);
      if (!menuOpen(menu)) continue;
      escapeMenu(op, menu);
      try {
        await waitFor(op, () => !menuOpen(menu), 500);
      } catch (error) {
        guard(op);
        if (menu === op.main || !menuOpen(op.main)) throw error;
        escapeMenu(op, op.main);
        await waitFor(op, () => !menuOpen(menu), 500);
      }
    }
    await settleClosingMenus(op);
    guard(op);
    op.menus.clear();
    op.main = null;
  }
  async function submenu(op, main, section) {
    phase(op, tr('打开 {{section}} 选项', { section }));
    const row = sectionRow(main, section);
    if (!row) throw new Error(tr('官方 {{section}} 菜单不可用', { section }));
    const before = new Set(menus());
    const previousItems = new Set(items(main));
    const read = () => {
      if (section === 'speed' && !liveMenuRow(main, row)) throw new Error(tr('官方控件已失效'));
      const id = row.getAttribute('aria-controls');
      const popup = one(
        menus().filter(
          (entry) =>
            entry !== main && items(entry).length && (id ? entry.id === id : !before.has(entry)),
        ),
      );
      if (popup) return popup;
      // Inline submenus insert options into the same owned root.
      return items(main).some(
        (item) =>
          !previousItems.has(item) &&
          (section === 'model'
            ? matchModel(label(item))
            : section === 'reasoning'
              ? models.some((model) => model.reasoning.includes(canonical(label(item))))
              : speedValue(label(item))),
      )
        ? main
        : null;
    };
    if (section === 'speed' && row.hasAttribute('data-radix-collection-item')) {
      // Radix 原生用方向键展开。只有宿主没处理按键、也没开始展开时才补一次点击。
      const key = getComputedStyle(row).direction === 'rtl' ? 'ArrowLeft' : 'ArrowRight';
      if (!pressKey(op, row, key) && !read()) {
        await pause(op, 25);
        if (!read() && row.getAttribute('aria-expanded') !== 'true' && row.dataset.state !== 'open')
          activate(op, row);
      }
    } else activate(op, row);
    const menu = await waitFor(op, read);
    op.menus.add(menu);
    guard(op, main);
    guard(op, row);
    guard(op, menu);
    return menu;
  }
  async function showSimpleView(op, main) {
    guard(op, main);
    if (one(all(main, '[data-model-picker-view="advanced"]').filter(visible))) {
      const selected = one(
        all(main, '[role="menuitemradio"][aria-checked="true"]').filter(visible),
      );
      if (selected && !disabled(selected) && !selected.getAttribute('aria-describedby')) {
        // 仅在确实需要强度/速度控件时尝试官方返回动作；读取配置及切模型不依赖它。
        activate(op, selected);
        try {
          await waitFor(
            op,
            () =>
              !menuOpen(main) ||
              !one(all(main, '[data-model-picker-view="advanced"]').filter(visible)),
            450,
          );
        } catch {
          guard(op);
        }
        if (
          menuOpen(main) &&
          !one(all(main, '[data-model-picker-view="advanced"]').filter(visible))
        )
          return main;
      }
      await closeMenu(op);
      return openMain(op);
    }
    return main;
  }
  function pressKey(op, node, key, mutation = false) {
    guard(op, node);
    if (mutation) {
      op.mutated = true;
      cache = null;
      op.triggerModel = null;
    }
    const event = new KeyboardEvent('keydown', { key, code: key, bubbles: true, cancelable: true });
    dispatching = true;
    try {
      node.dispatchEvent(event);
    } finally {
      dispatching = false;
    }
    guard(op);
    return event.defaultPrevented;
  }
  async function chooseReasoningSlider(op, main, wanted) {
    const order = [
      'none',
      'minimal',
      'low',
      'medium',
      'high',
      'xhigh',
      'max',
      'ultra',
      'persistent',
    ];
    const initial = readMain(op, main);
    const model = models.find((m) => m.id === initial.model);
    if (wanted === 'persistent')
      throw new Error(tr('官方简洁滑块不提供持续强度，请在官方菜单选择'));
    let actual = initial;
    for (let i = 0; i < model.reasoning.length + 1 && actual.reasoning !== wanted; i++) {
      const slider = one(all(main, '[data-reasoning-slider]').filter(visible));
      if (!slider || !order.includes(actual.reasoning) || !order.includes(wanted))
        throw new Error(tr('官方推理滑块不可用'));
      const key =
        order.indexOf(wanted) > order.indexOf(actual.reasoning) ? 'ArrowRight' : 'ArrowLeft';
      const before = actual.reasoning;
      phase(op, tr('调整推理滑块'));
      pressKey(op, slider, key, true);
      actual = await waitFor(op, () => {
        const current = readMain(op, main);
        return current.reasoning !== before || current.model !== initial.model ? current : null;
      });
      if (actual.model !== initial.model)
        throw new Error(tr('官方滑块同时改变了模型，请核对当前配置'));
    }
    if (actual.reasoning !== wanted) throw new Error(tr('官方推理档位不可达'));
  }
  async function selectionMenu(op, main, section) {
    if (section === 'model') {
      const toggle = one(all(main, '[data-model-picker-view-toggle]').filter(visible));
      if (toggle) {
        if (disabled(toggle) || toggle.getAttribute('data-interactive') === 'false')
          throw new Error(tr('官方模型选择已禁用'));
        phase(op, tr('打开高级模型视图'));
        activate(op, toggle);
        await waitFor(op, () =>
          one(all(main, '[data-model-picker-view="advanced"]').filter(visible)),
        );
        return main;
      }
    }
    if (sectionRow(main, section)) return submenu(op, main, section);
    return main; // Current host can render reasoning choices directly in the main popup.
  }
  async function readOfficial(op, close = false) {
    const main = await openMain(op);
    guard(op, main);
    const current = await readConsistentMain(op, main);
    if (close) {
      await closeMenu(op);
      guard(op);
      return remember(op, current);
    }
    return current;
  }
  async function choose(op, section, wanted, previous) {
    let main = await openMain(op);
    if (section !== 'model') main = await showSimpleView(op, main);
    guard(op, main);
    const speedRow = section === 'speed' && sectionRow(main, 'speed');
    const checkbox = section === 'speed' && !speedRow && fastCheckbox(main);
    if (section === 'reasoning' && one(all(main, '[data-reasoning-slider]').filter(visible))) {
      // Default recommendation mode can couple slider steps to model changes.
      // Explicitly select this same model first, then use its supported effort range.
      if (!op.explicitModel && one(all(main, '[data-model-picker-view-toggle]').filter(visible))) {
        const current = readMain(op, main);
        await choose(op, 'model', current.model, current);
        main = await showSimpleView(op, await openMain(op));
      }
      await chooseReasoningSlider(op, main, wanted);
    } else if (checkbox) {
      if (wanted === 'ultrafast') throw new Error(tr('官方超快选项不可用'));
      const current = checkbox.getAttribute('aria-checked');
      if (!['true', 'false'].includes(current)) throw new Error(tr('官方速度状态未知'));
      if ((current === 'true') !== (wanted === 'fast')) {
        const before = readMain(op, main);
        activate(op, checkbox, true, () => {
          // Fast 子项可在按下后重绘；只在同一自有菜单及完整配置不变时重取。
          const actual = readMain(op, main);
          if (actual.model !== before.model || actual.reasoning !== before.reasoning)
            throw new Error(tr('目标或修订号已过期，请刷新后重试'));
          if (actual.speed === wanted) return null;
          const live = fastCheckbox(main);
          if (!live) throw new Error(tr('官方控件已失效'));
          return live;
        });
      }
    } else {
      let menu;
      try {
        menu = await selectionMenu(op, main, section);
        guard(op, main);
        guard(op, menu);
      } catch (cause) {
        guard(op);
        if (!speedRow || liveMenuRow(main, speedRow)) throw cause;
        // 切模型后的提交可能收走刚打开的速度菜单。只重开导航，不重放配置写入。
        const live = await readOfficial(op);
        main = op.main;
        if (
          live.model !== previous.model ||
          live.reasoning !== previous.reasoning ||
          (live.speed !== previous.speed && live.speed !== wanted)
        )
          throw new Error(tr('官方配置已变化，请刷新后重试'));
        if (live.speed === wanted) return live;
        main = await showSimpleView(op, main);
        menu = await submenu(op, main, 'speed');
      }
      guard(op, main);
      guard(op, menu);
      const item = one(
        items(menu).filter((entry) =>
          section === 'model'
            ? matchModel(label(entry))?.id === wanted
            : section === 'reasoning'
              ? canonical(label(entry)) === wanted
              : speedValue(label(entry)) === wanted,
        ),
      );
      if (!item || (section === 'model' && item.getAttribute('aria-describedby')))
        throw new Error(tr('官方 {{section}} 选项不存在、重复、锁定或被禁用', { section }));
      phase(op, tr('选择 {{section}} 选项', { section }));
      activate(op, item, true);
      if (section === 'model') op.explicitModel = true;
    }
    // 选择同一模型可以关闭菜单但不改变触发器文字，直接以完整配置回读确认。
    // Reuse the live menu. Reopen only if the official selection itself closed it.
    // Close an owned child popup without dismissing the parent.
    for (const menu of [...op.menus].reverse()) {
      if (menu !== op.main && menuOpen(menu)) {
        escapeMenu(op, menu);
        await waitFor(op, () => !menuOpen(menu));
      }
    }
    guard(op);
    const deadline = performance.now() + 1800;
    do {
      const actual = await readOfficial(op);
      guard(op);
      if (actual[section] === wanted) return actual;
      // Legacy popups are snapshots; modern same-root views update in place.
      if (!all(op.main, '[data-model-picker-view]').length) await closeMenu(op);
      await pause(op, 40);
      guard(op);
    } while (performance.now() < deadline);
    throw new Error(tr('官方 {{section}} 切换未生效', { section }));
  }
  function begin(refresh = false, options = {}) {
    const target = resolveTarget(!options.agentSwitch);
    if (!target) throw new Error(tr('目标不可用'));
    const budget = options.handoff ? 19000 : 11000;
    operation = {
      target,
      capabilityVersion,
      refresh,
      external: Boolean(options.external),
      agentSwitch: Boolean(options.agentSwitch),
      handoff: Boolean(options.handoff),
      phase: tr('准备'),
      steps: [],
      mutated: false,
      aborted: '',
      main: null,
      menus: new Set(),
      focus: document.activeElement,
      controller: new AbortController(),
      deadline: performance.now() + budget,
    };
    observeOperation();
    const active = operation;
    active.timer = setTimeout(
      () => active.controller.abort(tr('模型切换超时，请刷新后重试')),
      budget,
    );
    try {
      guard(operation);
    } catch (error) {
      clearTimeout(active.timer);
      observer.disconnect();
      operation = null;
      throw error;
    }
    return operation;
  }
  async function finish(op) {
    if (!op.external && !op.agentSwitch) {
      try {
        await closeMenu(op);
      } catch (cause) {
        op.cleanupError = cause.message;
      }
    }
    clearTimeout(op.timer);
    if (
      !op.handoff &&
      !op.aborted &&
      !op.controller.signal.aborted &&
      (op.agentSwitch
        ? sameComposerTarget(op.target, resolveTarget(false))
        : sameTarget(op.target, resolveTarget())) &&
      visible(op.focus) &&
      op.target.scope.contains(op.focus) &&
      !generating(op.target) &&
      (document.activeElement === document.body ||
        document.activeElement === op.target.trigger ||
        document.activeElement?.closest(MENU))
    ) {
      dispatching = true;
      try {
        op.focus.focus({ preventScroll: true });
      } finally {
        dispatching = false;
      }
    }
    checkLive();
    if (operation === op) {
      operation = null;
      observer.disconnect();
    }
    return op.aborted || op.cleanupError || '';
  }
  async function snapshot(refresh = false) {
    const before = passive();
    if (!refresh || operation || ['unavailable', 'busy', 'conflict'].includes(before.status))
      return before;
    const liveTarget = resolveTarget();
    const compatibility = window.__palbooHostCompatibility?.capability(liveTarget?.composer);
    if (compatibility?.externalModel) {
      const op = begin(true, { external: true });
      let error = '';
      try {
        phase(op, tr('等待可用模型'));
        await waitFor(
          op,
          () =>
            window.__palbooHostCompatibility?.readExternal?.(op.target.composer)?.models?.length >
            0,
          3500,
        );
      } catch (cause) {
        error = failure(op, cause);
      }
      const cleanupError = await finish(op);
      error ||= cleanupError;
      const result = passive();
      result.diagnostic = diagnostic(op);
      if (error && !result.models?.length) {
        result.message = error;
      }
      return result;
    }
    const op = begin(true);
    let error = '';
    try {
      // Modern hosts can bypass the old DOM request event, or cache the menu's fetch.
      if (!models.length) await readCatalog(true);
      guard(op);
      const main = await openMain(op);
      guard(op, main);
      if (!models.length) {
        phase(op, tr('等待可用模型'));
        try {
          await waitFor(op, () => models.length > 0, 3500);
        } catch {
          guard(op);
          throw new Error(tr('未收到官方模型列表，请稍后重新刷新'));
        }
      }
      guard(op, main);
      const current = await readConsistentMain(op, main);
      await closeMenu(op);
      if (current) remember(op, current);
    } catch (cause) {
      error = failure(op, cause);
      cache = null;
    }
    const cleanupError = await finish(op);
    error ||= cleanupError;
    const result = passive();
    result.diagnostic = diagnostic(op);
    if (error) {
      result.message = error;
      if (['ready', 'waiting'].includes(result.status)) result.status = 'unavailable';
    }
    return result;
  }
  async function apply(request = {}) {
    let before = passive(),
      previous = null,
      op = null;
    const result = (status, message) => ({
      status: status === 'applied' ? 'success' : status === 'partial' ? 'partial' : 'failed',
      message:
        status === 'partial'
          ? tr('切换未完成，请核对当前模型：{{reason}}', { reason: message })
          : message,
      snapshot: passive(),
      previous,
      diagnostic: diagnostic(op),
    });
    if (typeof request?.agent === 'string' && request.agent.trim()) {
      if (operation || ['busy', 'conflict'].includes(before.status) || !before.target?.id)
        return result(
          before.status === 'ready' ? 'unavailable' : before.status,
          before.message || tr('目标不可用'),
        );
      if (request?.target?.id !== before.target.id || request?.expectedRevision !== before.revision)
        return result('conflict', tr('目标或修订号已过期，请刷新后重试'));
      const handoffPrompt = typeof request?.handoffPrompt === 'string' ? request.handoffPrompt : '';
      try {
        op = begin(false, { agentSwitch: true, handoff: Boolean(handoffPrompt) });
      } catch (cause) {
        return result('unavailable', cause.message);
      }
      let status = 'applied',
        message = '',
        switchedComposer = null;
      try {
        phase(op, handoffPrompt ? tr('新建聊天并切换 CLI') : tr('切换 CLI'));
        op.mutated = true;
        cache = null;
        const switched = await window.__palbooHostCompatibility.selectAgent(
          op.target.composer,
          request.agent.trim(),
          op.controller.signal,
          handoffPrompt
            ? { handoffPrompt, sourceDraft: request.sourceDraft, sourceTargetId: op.target.id }
            : {},
        );
        if (switched?.composer) {
          switchedComposer = switched.composer;
          const nextCandidate = one(
            candidates().filter((entry) => entry.composer === switched.composer),
          );
          if (nextCandidate) lastInteraction = nextCandidate;
          if (request.selection && nextCandidate) {
            const until = Math.min(op.deadline, performance.now() + 3000);
            while (!passive().models.length && performance.now() + 80 < until) {
              if (resolveTarget(false)?.composer !== switchedComposer) break;
              await pause(op, 80);
            }
          }
        }
      } catch (cause) {
        status = op.aborted ? 'conflict' : 'unavailable';
        message = failure(op, cause);
        cache = null;
      }
      const cleanupError = await finish(op);
      if (cleanupError && status === 'applied') {
        status = 'unavailable';
        message = cleanupError;
      }
      if (status === 'applied' && request.selection) {
        const after = passive();
        if (
          !switchedComposer ||
          resolveTarget(false)?.composer !== switchedComposer ||
          after.agent?.current !== request.agent ||
          !after.target?.id
        )
          return result('partial', tr('CLI 已切换，但无法确认模型操作的目标聊天'));
        const selected = await apply({
          target: after.target,
          expectedRevision: after.revision,
          selection: request.selection,
        });
        return selected.status === 'success'
          ? selected
          : {
              ...selected,
              status: 'partial',
              message: [tr('CLI 已切换，但模型配置未完成'), selected.message]
                .filter(Boolean)
                .join(' · '),
            };
      }
      return result(status, message);
    }
    if (operation || ['busy', 'unavailable', 'conflict'].includes(before.status))
      return result(before.status, before.message);
    if (request?.target?.id !== before.target.id || request?.expectedRevision !== before.revision)
      return result('conflict', tr('目标或修订号已过期，请刷新后重试'));
    const liveTarget = resolveTarget();
    const compatibility = window.__palbooHostCompatibility?.capability(liveTarget?.composer);
    const selection = { ...request?.selection };
    if (compatibility?.externalModel) {
      const extModels = Array.isArray(before.models) ? before.models : [];
      if (!extModels.length) return result('waiting', before.message);
      const extModel = extModels.find((entry) => entry.id === selection?.model);
      const validReasoning = extModel
        ? extModel.reasoning.length
          ? extModel.reasoning.includes(selection?.reasoning)
          : !selection?.reasoning
        : false;
      if (!extModel || !validReasoning || selection?.speed !== 'standard')
        return result('invalid', tr('完整配置不受当前 CLI 支持，未做任何修改'));
      previous = before.current;
      op = begin(false, { external: true });
      let status = 'applied',
        message = '';
      try {
        phase(op, tr('切换 CLI 模型'));
        op.mutated = true;
        const after = await window.__palbooHostCompatibility.selectExternal(
          op.target.composer,
          selection,
          op.controller.signal,
        );
        guard(op);
        // 已锁定的外部会话可能在选中模型后才上报该模型的档位。
        if (
          after?.current?.model !== selection.model ||
          (selection.reasoning && after.current.reasoning !== selection.reasoning)
        ) {
          throw new Error(tr('CLI 模型配置与请求不一致'));
        }
      } catch (cause) {
        status = op.mutated ? 'partial' : op.aborted ? 'conflict' : 'unavailable';
        message = failure(op, cause);
      }
      const cleanupError = await finish(op);
      if (cleanupError && status === 'applied') {
        status = 'unavailable';
        message = cleanupError;
      }
      return result(status, message);
    }
    const model = models.find((entry) => entry.id === selection?.model);
    if (!models.length) return result('waiting', before.message);
    if (
      !model ||
      !model.reasoning.includes(selection?.reasoning) ||
      !supportsSpeed(model, selection?.speed)
    )
      return result('invalid', tr('完整配置不受官方能力支持，未做任何修改'));
    op = begin();
    let status = 'applied',
      message = '';
    try {
      previous = await readOfficial(op);
      guard(op);
      if (before.current && JSON.stringify(previous) !== JSON.stringify(before.current))
        throw new Error(tr('官方配置已变化，请刷新后重试'));
      if (request.preserveSpeed === true)
        selection.speed = supportsSpeed(model, previous.speed) ? previous.speed : 'standard';
      let actual = previous;
      for (const section of ['model', 'reasoning', 'speed']) {
        guard(op);
        if (actual[section] !== selection[section])
          actual = await choose(op, section, selection[section], actual);
        guard(op);
      }
      actual = await readOfficial(op, true);
      guard(op);
      if (['model', 'reasoning', 'speed'].some((key) => actual[key] !== selection[key]))
        throw new Error(tr('官方完整配置与请求不一致'));
    } catch (cause) {
      status = op.mutated ? 'partial' : op.aborted ? 'conflict' : 'unavailable';
      message = failure(op, cause);
      cache = null;
      if (!op.aborted && op.mutated) {
        try {
          await closeMenu(op);
          guard(op);
          await readOfficial(op, true);
          guard(op);
        } catch {
          cache = null;
        }
      }
    }
    const cleanupError = await finish(op);
    if (cleanupError && status === 'applied') {
      status = op.mutated ? 'partial' : 'unavailable';
      message = cleanupError;
      cache = null;
    }
    return result(status, message);
  }
  function cancel() {
    const cancelledRead = catalogRead ? finishCatalog(catalogRead) : false;
    if (cancelledRead) nextCatalogRead = 0;
    if (!operation) return cancelledRead;
    operation.aborted = tr('操作已取消');
    operation.controller.abort(operation.aborted);
    return true;
  }
  function dispose() {
    if (disposed) return;
    disposed = true;
    window.__palbooUsage?.dispose();
    cancel();
    life.abort();
    observer.disconnect();
    requests.clear();
    cache = null;
    if (window.dispatchEvent === wrappedDispatch) window.dispatchEvent = originalDispatch;
    if (window[KEY] === api) delete window[KEY];
  }
  const presence = () => ({
    visible: !disposed && document.visibilityState === 'visible',
    focused: !disposed && document.hasFocus(),
  });
  async function codexCatalog() {
    if (!models.length) await readCatalog(true);
    if (!models.length) {
      const compatibility = window.__palbooHostCompatibility?.capability(
        resolveTarget(false)?.composer,
      );
      if (compatibility?.officialModel !== false) {
        const snap = await snapshot(true);
        if (!models.length) return snap;
      }
    }
    return clone({
      models,
      message: models.length ? '' : tr('尚未读取到 Codex 可选模型，请打开宿主模型菜单后重试'),
    });
  }
  function prepareHandoff(request = {}) {
    if (disposed || operation) return null;
    const before = passive();
    const target = resolveTarget(false);
    if (
      !target ||
      !before.target?.id ||
      target.id !== before.target.id ||
      request?.target?.id !== before.target.id ||
      request?.expectedRevision !== before.revision ||
      ['busy', 'conflict'].includes(before.status)
    )
      return null;
    const agent = before.agent;
    if (
      !agent?.locked ||
      agent.current === request.agent ||
      !agent.options?.some((option) => option.id === request.agent && option.available)
    )
      return null;
    const context = window.__palbooHostCompatibility?.collectHandoffContext?.(
      target.composer,
      target.root,
      { id: target.id, title: target.title },
    );
    return context ? clone(context) : null;
  }
  const api = {
    snapshot,
    apply,
    codexCatalog,
    prepareHandoff,
    cancel,
    dispose,
    presence,
    inputTarget: () => {
      const target = resolveTarget(false);
      return target
        ? {
            ...target,
            token: `${target.id}:${nodeKey(target.root)}:${nodeKey(target.composer)}`,
            selection: operation ? null : clone(meterSelection(target)),
          }
        : null;
    },
  };
  window[KEY] = api;
})();
