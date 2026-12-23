/*
 * [INPUT]: 当前官方选择器已提交的模型目录、菜单与输入区；旧宿主通过 model/list 读取目录。
 * [OUTPUT]: 原生模型 snapshot/apply/codexCatalog、输入目标、可见状态及操作取消与清理。
 * [POS]: include_str / Page.addScriptToEvaluateOnNewDocument 可独立安装的宿主边界。
 * [PROTOCOL]: 父任务维护集成和地图；本文件不写 React、持久存储或发送模型生成请求。
 * snapshot(false) 不操作 DOM；优先读取当前 Codex 选择器的能力，旧宿主按请求编号与分页游标校验 model/list，缺页时限频补读。refresh=true 显式重试目录并探测菜单、完整回读。target 无法确认时 id/title 为空。
 * apply 返回 {status,message,snapshot,previous,diagnostic}；status 为 success/partial/failed。exitPersistent 仅对已选中的持续模式生效，由官方菜单恢复实际档位。
 * 拨盘可额外传入当前原生菜单节点和本次手势的取消信号，在成功回读后保留该菜单。
 * 显式 snapshot/apply 附有界阶段诊断，不含目标、聊天正文或 DOM；被动读取不产生诊断。
 * 最近交互只跟踪聊天归属；只需输入框的调用可省略官方模型按钮，默认仍同步读取。
 * 速度菜单在写入前消失时，复核同一配置后最多重开一次。
 * restore 是调用方恢复意图标记，无隐式回滚；selection 须通过能力校验。
 * revision 是实例内不透明的乐观并发令牌，包含目标/DOM/能力/可观察配置变化。
 * 未发送的新聊天以当前官方输入区的实例身份作为临时 target；不保存、不继承旧聊天身份。
 * 原生 ChatGPT 通过 source/selectedModelIds 投影当前选择器。apply 只接收该来源的选项 ID。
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
    '[data-companion-stepwise-root],[data-palboo-dock],[data-palboo-features-root],[data-palboo-launcher],[data-codexpp-qmp-root],[data-palboo-prompt]';
  const EDITOR = '.ProseMirror,[contenteditable="true"],textarea';
  const PANE =
    '[role="tabpanel"],[role="dialog"],dialog,.messaging-root.messaging-embedded,.thread-pane,[data-pip-anchor-host="codex-main-thread"],main:not(.thread-scroll-container)';
  const AUXILIARY =
    '[data-question-transcript],[data-codex-composer-request-navigation],[data-codex-composer-request],[data-app-shell-active-page="false"]';
  const MENU =
    '[role="menu"][data-state="open"],[role="listbox"],[data-radix-menu-content][data-state="open"]';
  // 宿主 CSS 模块同时存在旧下划线和新连字符命名；两种命名均用于识别宿主控件。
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
  let incompleteSequence = 0,
    observedCatalog = null,
    catalogRead = null,
    nextCatalogRead = 0;
  const nodeIds = new WeakMap();
  const invalidPickerRecords = new WeakSet();
  const epoch = Array.from(crypto.getRandomValues(new Uint32Array(4))).join('-');
  let disposed = false,
    models = [],
    serverModels = [],
    pickerRecords = null,
    pickerModels = null,
    capabilityVersion = 0,
    requestSequence = 0,
    acceptedSequence = 0;
  let interactionPopup = null,
    lastInteraction = null,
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
    serverModels = next;
    updateCapabilities();
  }
  function updateCapabilities() {
    const next = pickerModels ?? serverModels;
    if (next === models) return;
    if (JSON.stringify(next) !== JSON.stringify(models)) {
      capabilityVersion++;
      cache = null;
    }
    models = next;
  }
  function syncPickerCatalog(picker) {
    const records =
      Array.isArray(picker?.models) && !invalidPickerRecords.has(picker.models)
        ? picker.models
        : null;
    if (records === pickerRecords) return;
    pickerRecords = records;
    pickerModels = records === null ? null : projectModels(records);
    updateCapabilities();
  }
  const needsCatalogRead = () => pickerModels === null && (!models.length || incompleteSequence);
  accept(document[CAPABILITIES]);
  try {
    const inherited = window.__codexPlusQuickModelPresets?.getModelListCache?.();
    if (Array.isArray(inherited)) accept(inherited);
  } catch {}
  function sendCatalogMessage(message) {
    return window.electronBridge?.sendMessageFromView?.(message);
  }
  function publishCatalog(sequence, records) {
    if (disposed || sequence < acceptedSequence) return;
    acceptedSequence = sequence;
    if (sequence >= incompleteSequence) incompleteSequence = 0;
    if (observedCatalog && observedCatalog.sequence <= sequence) observedCatalog = null;
    accept(records);
  }
  // A string requests a continuation, null completes the list, undefined rejects the chain.
  function appendCatalogPage(read, result) {
    const cursor = result.nextCursor;
    if (
      read.records.length + result.data.length > 1000 ||
      (cursor != null && typeof cursor !== 'string') ||
      (cursor && (read.cursors.has(cursor) || read.cursors.size >= 9))
    )
      return undefined;
    read.records.push(...result.data);
    if (!cursor) return null;
    read.cursors.add(cursor);
    return cursor;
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
    if (records) publishCatalog(read.sequence, records);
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
      (!force && performance.now() < nextCatalogRead)
    )
      return Promise.resolve();
    nextCatalogRead = performance.now() + CATALOG_RETRY_MS;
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
    const cursor = appendCatalogPage(read, rpc.result);
    if (cursor) requestCatalogPage(read, cursor);
    else finishCatalog(read, cursor === null ? read.records : null);
    return true;
  }
  function observeCatalogPage(pending, result) {
    if (pending.cursor === null && (result.nextCursor == null || result.nextCursor === '')) {
      publishCatalog(pending.sequence, result.data);
      return;
    }
    incompleteSequence = Math.max(incompleteSequence, pending.parentSequence ?? pending.sequence);
    let read = observedCatalog;
    if (pending.cursor === null) {
      // The same token from two unfinished lists does not identify its parent.
      if (
        read &&
        read.nextCursor === result.nextCursor &&
        read.includeHidden === pending.includeHidden
      ) {
        observedCatalog = null;
        return;
      }
      if (read && read.sequence > pending.sequence) return;
      read = {
        sequence: pending.sequence,
        includeHidden: pending.includeHidden,
        records: [],
        cursors: new Set(),
      };
    } else if (
      !read ||
      pending.parentSequence !== read.sequence ||
      pending.cursor !== read.nextCursor
    ) {
      return;
    }
    const next = appendCatalogPage(read, result);
    if (next) {
      read.at = performance.now();
      read.nextCursor = next;
      observedCatalog = read;
    } else {
      observedCatalog = null;
      if (next === null) publishCatalog(read.sequence, read.records);
    }
  }
  function invalidateCatalog() {
    if (catalogRead) finishCatalog(catalogRead);
    requests.clear();
    observedCatalog = null;
    incompleteSequence = 0;
    acceptedSequence = ++requestSequence;
    nextCatalogRead = 0;
    if (pickerRecords) invalidPickerRecords.add(pickerRecords);
    pickerRecords = pickerModels = null;
    accept([]);
  }
  const originalDispatch = window.dispatchEvent;
  function observeCatalogRequest(detail) {
    if (detail?.hostId != null && detail.hostId !== 'local') return;
    if (detail?.type === 'mcp-request-abandon') {
      requests.delete(detail.requestId);
      return;
    }
    if (detail?.type !== 'mcp-request' || !detail.request) return;
    const { id, method, params } = detail.request;
    if (typeof id !== 'string' && !Number.isFinite(id)) return;
    // Reuse supersedes the previous method and moves this ID to the newest slot.
    requests.delete(id);
    if (method !== 'model/list' || id === catalogRead?.id) return;
    const now = performance.now();
    for (const [key, value] of requests) {
      if (now - value.at <= 60000) break;
      requests.delete(key);
    }
    if (requests.size >= 128) requests.delete(requests.keys().next().value);
    if (observedCatalog && now - observedCatalog.at > 60000) observedCatalog = null;
    const cursor = params?.cursor ?? null;
    const includeHidden = params?.includeHidden === true;
    const parentSequence =
      observedCatalog &&
      cursor === observedCatalog.nextCursor &&
      includeHidden === observedCatalog.includeHidden
        ? observedCatalog.sequence
        : null;
    requests.set(id, {
      sequence: ++requestSequence,
      at: now,
      cursor,
      includeHidden,
      parentSequence,
    });
  }
  function wrappedDispatch(event) {
    if (!disposed && event?.type === 'codex-message-from-view') observeCatalogRequest(event.detail);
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
      const key = rpc?.id,
        pending = requests.get(key);
      if (!pending) return;
      requests.delete(key);
      if (
        performance.now() - pending.at > 60000 ||
        (pending.parentSequence ?? pending.sequence) < acceptedSequence ||
        rpc.error ||
        !Array.isArray(rpc?.result?.data)
      )
        return;
      observeCatalogPage(pending, rpc.result);
    },
    { capture: true, signal: life.signal },
  );
  // 正文滚动区也可能使用 main。只有共同的聊天容器才能把旁边的输入框归给它。
  function chatPane(node) {
    return node.closest(PANE) || node.closest('main.thread-scroll-container');
  }
  function identity(root, scope, roots, draft = false) {
    const pane = chatPane(root);
    const values = new Set();
    const localMarker = (node) =>
      !owned(node) && !node.closest(AUXILIARY) && chatPane(node) === pane;
    // Composer/ancestor identity is authoritative. A referenced answer may expose a
    // response-annotation marker for another conversation inside message content.
    const composerMarkers = all(scope, '[data-above-composer-conversation-id]');
    if (root.hasAttribute('data-above-composer-conversation-id')) composerMarkers.push(root);
    composerMarkers.filter(localMarker).forEach((node) => {
      const id = node.getAttribute('data-above-composer-conversation-id');
      if (id) values.add(id);
    });
    for (let node = root; node && node !== document.body; node = node.parentElement) {
      if (pane && !pane.contains(node)) break;
      if (roots.filter((entry) => node.contains(entry)).length > 1) break;
      IDS.forEach((name) => {
        if (node.getAttribute(name)) values.add(node.getAttribute(name));
      });
    }
    if (!values.size && !draft) {
      const annotations = all(root, '[data-response-annotation-conversation]');
      if (root.hasAttribute('data-response-annotation-conversation')) annotations.push(root);
      annotations
        .filter(localMarker)
        .forEach((node) => values.add(node.getAttribute('data-response-annotation-conversation')));
    }
    // Only the sole main chat may inherit the route; never links in message content or pane/tab indices.
    const tab = root.closest('[role="tabpanel"][data-app-shell-tab-panel-controller="right"]');
    const tabId = tab?.getAttribute('data-tab-id');
    if (tabId?.startsWith('sidechat:') && tabId.slice(9)) values.add(tabId.slice(9));
    if (
      !values.size &&
      !draft &&
      roots.length === 1 &&
      !root.closest('[role="dialog"],aside,[role="tabpanel"],.messaging-root.messaging-embedded')
    ) {
      const match = location.pathname.match(/\/(?:c|conversation|threads)\/([^/?#]+)/i);
      if (match) values.add(match[1]);
    }
    if (!values.size && draft) return `draft:${epoch}:${nodeKey(root)}`;
    const id = one([...values].filter(Boolean));
    return id && id.length <= 256 ? id : '';
  }
  function modelTrigger(scope, composer, editors) {
    const control = composer.closest(
      '[data-codex-composer-root],form,[class*="ComposerLayoutRoot"]',
    );
    const pane = chatPane(composer);
    // 标题栏和工具栏可以是输入框的兄弟；只有同一承载内唯一编辑器可以使用它们。
    const boundary =
      pane && editors.filter((node) => chatPane(node) === pane).length === 1 ? pane : scope;
    function pick(root, fallback) {
      const buttons = all(
        root,
        'button[aria-haspopup="menu"],[role="button"][aria-haspopup="menu"]',
      ).filter(
        (node) =>
          !owned(node) &&
          !node.closest(AUXILIARY) &&
          chatPane(node) === pane &&
          !(node instanceof HTMLButtonElement && node.form && node.type === 'submit') &&
          (root === control ||
            !node.closest('[data-message-author-role],[data-message-id],[data-turn-id]')) &&
          visible(node),
      );
      const marked = buttons.filter(
        (node) =>
          node.hasAttribute('data-selected-reasoning-effort') ||
          node.matches('[data-composer-navigation-target="reasoning"]') ||
          node.querySelector('[data-model-selection-label]') ||
          chatTriggerLabel(node),
      );
      if (marked.length || !fallback) return marked;
      return buttons.filter(
        (node) => modelFromTrigger(node) || /\b(?:gpt[-\s]*)?\d+\.\d+/i.test(text(node)),
      );
    }
    if (control) {
      const local = pick(control, true);
      if (local.length || boundary === control) return one(local);
    }
    return one(pick(boundary, !control));
  }
  function candidates() {
    const roots = all(document, '.thread-scroll-container').filter(
      (root) => visible(root) && !owned(root) && !root.closest(AUXILIARY),
    );
    const editors = all(document, EDITOR).filter(
      (node) =>
        visible(node) &&
        !owned(node) &&
        !node.closest(AUXILIARY) &&
        (node.isContentEditable ||
          (node instanceof HTMLTextAreaElement && !node.readOnly && !node.disabled)),
    );
    const official = (node) =>
      node.closest('[data-codex-composer],[data-codex-composer-root],[data-composer-input]');
    const chats = roots.flatMap((root) => {
      const pane = chatPane(root);
      for (let scope = root; scope && scope !== document.body; scope = scope.parentElement) {
        if (pane && !pane.contains(scope)) break;
        if (roots.filter((entry) => scope.contains(entry)).length !== 1) break;
        const local = editors.filter((node) => scope.contains(node) && chatPane(node) === pane);
        const marked = local.filter(official);
        const usable = marked.length
          ? marked
          : local.filter((node) => !root.contains(node) && node.matches('.ProseMirror,textarea'));
        if (!usable.length) continue;
        const composer = one(usable);
        if (!composer) break;
        const id = identity(root, scope, roots);
        const title = text(scope.querySelector('header')) || `Chat ${id.slice(-8)}`;
        return [
          {
            id,
            title: title.slice(0, 100),
            root,
            scope,
            composer,
          },
        ];
      }
      return [];
    });
    const drafts = editors
      .filter((editor) => official(editor) && !chats.some((chat) => chat.composer === editor))
      .flatMap((composer) => {
        const root =
          composer.closest('[data-codex-composer-root],form,[class*="ComposerLayoutRoot"]') ||
          composer.parentElement;
        if (!root) return [];
        const pane = chatPane(root);
        if (!pane && roots.length) return [];
        if (roots.some((thread) => (pane || root).contains(thread) || thread.contains(root)))
          return [];
        if (editors.filter((node) => root.contains(node) && official(node)).length !== 1) return [];
        const scope =
          pane && editors.filter((node) => pane.contains(node) && official(node)).length === 1
            ? pane
            : root;
        return [
          {
            id: identity(root, scope, [...roots, ...editors.filter(official)], true),
            title: tr('新聊天'),
            root,
            scope,
            composer,
          },
        ];
      });
    return { targets: [...chats, ...drafts], editors };
  }
  /** @param {'required' | 'optional' | 'omit'} [triggerMode] */
  function resolveTarget(triggerMode = 'required', sessionId = null) {
    if (window.__companionFloatingPanel?.hostPageAllowed?.() === false) return null;
    const { targets: allChoices, editors } = candidates();
    let choices = allChoices;
    const dialogs = all(document, '[role="dialog"],dialog[open]').filter(
      (node) => visible(node) && !owned(node),
    );
    if (sessionId === null && dialogs.length) {
      const modals = dialogs.filter(
        (node) => node.getAttribute('aria-modal') === 'true' || node.matches(':modal'),
      );
      const popups = dialogs.filter((node) => node.matches('section[class*="floatingSurface"]'));
      const top = popups.at(-1);
      if (modals.length && (modals.length !== 1 || !popups.includes(modals[0]))) return null;
      if (!modals.length && dialogs.some((node) => !popups.includes(node))) return null;
      const tracked = interactionPopup === top && lastInteraction?.composer.isConnected;
      const foreground =
        modals[0] ||
        (tracked
          ? lastInteraction.composer.closest('[role="dialog"]')
          : one(popups.filter((popup) => popup.contains(document.activeElement))) || one(popups));
      if (!tracked && !foreground) return null;
      if (foreground) choices = choices.filter((entry) => foreground.contains(entry.composer));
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
    const target =
      sessionId === null
        ? tracked || focused || one(choices)
        : one(choices.filter((entry) => entry.id === sessionId));
    if (!target?.id || allChoices.filter((entry) => entry.id === target.id).length !== 1)
      return null;
    if (triggerMode === 'omit') return target;
    const trigger = modelTrigger(target.scope, target.composer, editors);
    return triggerMode === 'required' && !trigger ? null : { ...target, trigger };
  }
  function generating(target) {
    if (!target) return false;
    // 先找停止信号；普通复制、反馈按钮无需触发布局读取或逐个遍历 SVG。
    const stopIcons = all(
      target.scope,
      'svg path[d*="H14.25C14.9404 4.5 15.5 5.05964 15.5 5.75V14.25C15.5 14.9404"]',
    );
    return all(target.scope, 'button,[role="button"],[data-is-streaming],[data-streaming]').some(
      (node) =>
        (node.getAttribute('data-is-streaming') === 'true' ||
          node.getAttribute('data-streaming') === 'true' ||
          /^(stop(?: generating| response)?|停止(?:生成|回答)?)$/i.test(text(node)) ||
          stopIcons.some((path) => node.contains(path))) &&
        !owned(node) &&
        visible(node),
    );
  }
  const triggerStamp = (target, native) =>
    target?.trigger
      ? JSON.stringify([
          // 有完整的已提交配置时，标题、图标和动画可能晚一帧更新，不参与修订。
          // 旧选择器缺少配置时仍需这些线索使菜单缓存失效。
          native ? null : text(target.trigger),
          native ? null : target.trigger.querySelector(PICKER_PART.mode)?.outerHTML || '',
          native ?? null,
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
    if (event.type === 'keydown' && !operation && !event.target.closest(MENU)) return;
    const candidate = one(
      candidates().targets.filter((entry) => entry.scope.contains(event.target)),
    );
    if (candidate) {
      lastInteraction = candidate;
      interactionPopup = all(document, 'section[role="dialog"][class*="floatingSurface"]')
        .filter(visible)
        .at(-1);
    }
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
  function checkLive() {
    if (!operation || operation.aborted) return;
    if (disposed) operation.aborted = tr('适配器已销毁');
    else if (window.__codexPlusQuickModelPresets)
      operation.aborted = tr('独立的模型切换工具正在运行');
    if (operation.aborted) return;
    const target = resolveTarget();
    if (!sameTarget(operation.target, target)) {
      operation.aborted = tr('目标聊天或 DOM 已变化');
      return;
    }
    const path = committedPath(target.trigger);
    const chat = chatPicker(target.trigger, path);
    if (operation.chat) {
      if (chat?.signature !== operation.chat.signature)
        operation.aborted = tr('官方模型能力已变化');
      return;
    }
    if (chat) {
      operation.aborted = tr('目标或修订号已过期，请刷新后重试');
      return;
    }
    syncPickerCatalog(codexPickerProps(path));
    if (capabilityVersion !== operation.capabilityVersion) {
      if (operation.refresh) operation.capabilityVersion = capabilityVersion;
      else operation.aborted = tr('官方模型能力已变化');
    }
  }
  observer = new MutationObserver((records) => {
    if (
      operation &&
      records.some(
        (record) =>
          [...record.removedNodes].some((node) =>
            ['root', 'composer', 'trigger'].some((key) => node.contains(operation.target[key])),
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
  function passive() {
    const target = resolveTarget('optional'),
      busy = generating(target);
    const path = target?.trigger && committedPath(target.trigger);
    const chat = chatPicker(target?.trigger, path);
    const picker = chat ? null : codexPickerProps(path);
    syncPickerCatalog(picker);
    const native = nativePickerSelection(picker);
    const stamp = triggerStamp(target, native);
    const cached =
      cache &&
      sameTarget(cache.target, target) &&
      cache.stamp === stamp &&
      cache.capabilityVersion === capabilityVersion;
    const current = chat ? chat.current : native || (cached ? cache.current : null);
    const stateKey = JSON.stringify([
      target?.id,
      nodeKey(target?.root),
      nodeKey(target?.scope),
      nodeKey(target?.composer),
      nodeKey(target?.trigger),
      stamp,
      chat ? [chat.signature, chat.selectionStamp, chat.power?.id] : capabilityVersion,
      current,
      // 生成状态只用于回显。开始或停止回答不改变输入目标、模型配置和官方控件权限。
      Boolean(window.__codexPlusQuickModelPresets),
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
      message = tr('独立的模型切换工具正在运行，请关闭后重试');
    } else if (!target) {
      status = 'unavailable';
      message = tr('无法唯一确认聊天身份与输入框，请选择目标聊天');
    } else if (!target.trigger) {
      status = 'unavailable';
      message = tr('官方 {{section}} 菜单不可用', { section: tr('模型') });
    } else if (operation) {
      status = 'busy';
    } else if (chat) {
      if (!chat.options.length) {
        status = 'unavailable';
        message = tr('暂无可用模型');
      }
    } else {
      if (needsCatalogRead()) void readCatalog();
      if (!models.length) {
        status = 'waiting';
        message = catalogRead ? '' : tr('暂未读取到模型，请刷新重试');
      } else if (!current) status = 'waiting';
    }
    return clone({
      target: { id: target?.id || '', title: target?.title || '' },
      revision: `${epoch}:${revision}`,
      status,
      message,
      current: disposed || chat ? null : current,
      models: chat
        ? chat.options.map(({ id, label }) => ({ id, label, reasoning: [], fast: false }))
        : target?.trigger
          ? models
          : [],
      ...(chat
        ? {
            source: 'chatgpt',
            selectedModelIds: chat.options.filter((row) => row.selected).map((row) => row.id),
          }
        : {}),
      generating: busy,
    });
  }
  function guard(op, node) {
    checkLive();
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
  async function waitFor(op, read, timeout = 1600, timeoutMessage) {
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
    throw new Error(timeoutMessage || tr('模型配置未能确认，请刷新后重试'));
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
        const event = new EventType(name, { ...options, buttons, detail: 1 });
        if (
          name !== 'pointerup' ||
          !node.matches('[role="menuitemradio"],[role="menuitemcheckbox"],[role="menuitem"]')
        ) {
          node.dispatchEvent(event);
          continue;
        }
        // 部分菜单在 pointerup 内已经发出 click 或切出该视图。交由后续原生回读确认，
        // 避免再点一次造成反向切换，也不把已移除的旧控件当作失败。
        let clicked = false;
        const note = () => {
          clicked = true;
        };
        node.addEventListener('click', note, true);
        try {
          node.dispatchEvent(event);
        } finally {
          node.removeEventListener('click', note, true);
        }
        if (clicked || !visible(node) || disabled(node)) break;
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
  function committedPath(trigger) {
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
    // Saved chats can have hundreds of providers. A repeated node still rejects a broken tree.
    for (let node = first; node; node = node.return) {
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
    return path;
  }
  // 普通 Chat 的目录来自当前编辑器的 ChatGPT picker，版本行与具体档位行都保留官方 ID。
  // 仅观察已提交的配置。实际写入始终通过可见官方菜单项。
  const chatTriggerLabel = (node) =>
    /^(?:Select ChatGPT model|选择\s*ChatGPT\s*模型)$/iu.test(
      node.getAttribute('aria-label') || '',
    );
  function chatPicker(trigger, path = trigger && committedPath(trigger)) {
    if (!trigger) return null;
    const props = (path || []).map((fiber) => fiber.memoizedProps).filter(Boolean);
    const chatOwner = props.some(
      (p) =>
        typeof p.onModelChange === 'function' &&
        Object.hasOwn(p, 'selectedModel') &&
        Object.hasOwn(p, 'models'),
    );
    const sharedPicker = props.some((p) => Array.isArray(p.modelListConfig?.options));
    const codexOwner = props.some(
      (p) => typeof p.onSelectModel === 'function' && typeof p.onCommitPower === 'function',
    );
    if (codexOwner && !chatOwner) return null;
    if ((codexOwner && chatOwner) || (!chatOwner && !chatTriggerLabel(trigger))) {
      if (!sharedPicker && !chatOwner) return null;
      // 共享选择器的所属产品未知，不能把 Codex 的账号目录交给它。
      return { options: [], current: null, signature: 'unknown' };
    }
    const picker = one(
      props.filter(
        (p) =>
          Array.isArray(p.modelListConfig?.options) &&
          typeof p.onCommitPower === 'function' &&
          Array.isArray(p.powerSelections),
      ),
    );
    const rows = picker?.modelListConfig.options || [];
    const ids = new Set(),
      options = [];
    for (const row of rows) {
      if (
        typeof row?.id !== 'string' ||
        !row.id ||
        row.id.length > 240 ||
        typeof row.label !== 'string' ||
        !row.label.trim() ||
        row.label.length > 256
      )
        continue;
      if (ids.has(row.id)) return { options: [], current: null, signature: 'duplicate' };
      ids.add(row.id);
      options.push({
        id: row.id,
        label: row.label.trim(),
        selected: row.selected === true,
        locked: !!(
          picker.disabled ||
          picker.modelSelectionDisabled ||
          row.isLocked ||
          row.isRateLimited ||
          row.disabled
        ),
      });
    }
    const selected = one(options.filter((o) => o.selected));
    return {
      options: options.filter((o) => !o.locked),
      rows: options,
      config: picker?.modelListConfig,
      power: picker?.selectedPowerSelection,
      powers: picker?.powerSelections,
      powerDisabled: picker?.powerSelectionDisabled,
      current: selected ? { model: selected.id } : null,
      signature: JSON.stringify(options.map((o) => [o.id, o.label, o.locked])),
      selectionStamp: JSON.stringify(options.filter((o) => o.selected).map((o) => o.id)),
    };
  }
  async function retainChatPower(op, version) {
    const previous = op.chat.power;
    if (!previous?.id) return;
    const mismatch = tr('模型版本已切换，请核对回答档位');
    function read() {
      guard(op);
      const chat = chatPicker(op.target.trigger);
      if (chat?.current?.model !== version) throw new Error(mismatch);
      const available = chat.powers || [];
      const match =
        one(available.filter((row) => row.id === previous.id)) ||
        one(
          available.filter(
            (row) =>
              row.sliderLabel &&
              row.sliderLabel === previous.sliderLabel &&
              row.reasoningEffort === previous.reasoningEffort &&
              row.isMaximum === previous.isMaximum,
          ),
        );
      if (!match || match.isLocked) throw new Error(mismatch);
      return { chat, match, available };
    }
    function ready() {
      // Model version, catalog and current slider selection can commit on separate renders.
      return waitFor(
        op,
        () => {
          const state = read();
          const power = state.chat.power;
          if (!power?.id) return null;
          const selected = one(state.available.filter((row) => row.id === power.id));
          if (!selected) return null;
          // The applied ID is sufficient for a read-only confirmation on older pickers.
          if (
            power.id === state.match.id &&
            (selected.powerSettingIndex == null || power.powerSettingIndex == null)
          )
            return state;
          return selected.powerSettingIndex === power.powerSettingIndex && state;
        },
        1600,
        mismatch,
      );
    }
    const initial = await ready();
    if (initial.chat.power.id === initial.match.id) return initial.match.id;
    if (initial.chat.powerDisabled) throw new Error(mismatch);
    const main = await openMain(op);
    const { chat, match } = await ready();
    if (chat.power.id === match.id) return match.id;
    if (chat.powerDisabled) throw new Error(mismatch);
    const track = one(all(main, '[data-reasoning-slider]').filter(visible));
    // ChatGPT gives the menuitem keyboard focus and hides its painted thumb from accessibility.
    // Read the thumb's position, but keep all key events on the visible official track.
    const slider =
      track &&
      one(
        all(track, '[role="slider"]').filter(
          (node) =>
            !node.closest('[hidden],[inert]') &&
            node.checkVisibility({ checkVisibilityCSS: true, checkOpacity: true }) &&
            node.getBoundingClientRect().width > 0 &&
            node.getBoundingClientRect().height > 0,
        ),
      );
    if (!slider || disabled(track) || disabled(slider)) throw new Error(mismatch);
    const end = match.powerSettingIndex;
    let position = chat.power.powerSettingIndex;
    const step = Math.sign(end - position);
    if (
      !Number.isSafeInteger(end) ||
      !Number.isSafeInteger(position) ||
      !step ||
      !slider.hasAttribute('aria-valuenow') ||
      Number(slider.getAttribute('aria-valuenow')) !== position ||
      Math.abs(end - position) >= chat.powers.length
    )
      throw new Error(mismatch);
    const route = [];
    for (let i = position + step; step > 0 ? i <= end : i >= end; i += step) {
      const slot = one(chat.powers.filter((row) => row.powerSettingIndex === i));
      if (!slot?.id || slot.isLocked) throw new Error(mismatch);
      route.push(slot);
    }
    for (const expected of route) {
      const current = read();
      if (current.match.id !== match.id || current.chat.powerDisabled) throw new Error(mismatch);
      const next = position + step;
      const slot = one(current.available.filter((p) => p.powerSettingIndex === next));
      if (
        slot?.id !== expected.id ||
        slot.isLocked ||
        !slider.isConnected ||
        Number(slider.getAttribute('aria-valuenow')) !== position
      )
        throw new Error(mismatch);
      const right = getComputedStyle(slider).direction === 'rtl' ? step < 0 : step > 0;
      pressKey(op, track, right ? 'ArrowRight' : 'ArrowLeft', true);
      await waitFor(
        op,
        () =>
          read().chat.power?.id === match.id ||
          (slider.isConnected && Number(slider.getAttribute('aria-valuenow')) === next),
      );
      if (read().chat.power?.id === match.id) return match.id;
      position = next;
    }
    // Some hosts preview slider positions until the user confirms the highlighted choice.
    guard(op, track);
    if (read().match.id !== match.id || Number(slider.getAttribute('aria-valuenow')) !== end)
      throw new Error(mismatch);
    pressKey(op, track, 'Enter', true);
    await waitFor(op, () => read().chat.power?.id === match.id);
    return match.id;
  }
  function codexPickerProps(path) {
    if (!path) return null;
    return one(
      path
        .map((fiber) => fiber.memoizedProps)
        .filter(
          (props) =>
            typeof props?.onSelectModel === 'function' &&
            typeof props.onCommitPower === 'function' &&
            Array.isArray(props.powerSelections),
        ),
    );
  }
  function nativePickerSelection(props) {
    if (!props) return null;
    const model = one(models.filter((model) => model.id === props.model));
    const reasoning = canonical(props.reasoningEffort);
    if (!model?.reasoning.includes(reasoning) || !Object.hasOwn(props, 'selectedServiceTier'))
      return null;
    const option = one(
      (Array.isArray(props.serviceTierOptions) ? props.serviceTierOptions : []).filter(
        (option) => option?.value === props.selectedServiceTier,
      ),
    );
    if (!option) {
      // 自定义提供方只支持标准档时，原生选择器可能没有速度控件。
      return props.selectedServiceTier === null &&
        props.serviceTierOptions?.length === 0 &&
        !props.serviceTierOptionsLoading &&
        !model.fast &&
        !model.ultrafast
        ? { model: model.id, reasoning, speed: 'standard' }
        : null;
    }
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
  // 两档菜单将速度标记放在闪电图标上，读写归属外层复选项。
  // 三档速度菜单的图标只用于回读，不能当作可点击的开关。
  function fastControls(main) {
    const controls = new Set();
    for (const node of all(main, '[data-fast-mode-enabled],[role="menuitemcheckbox"]')) {
      if (node.hasAttribute('data-fast-mode-enabled')) {
        const checkbox = node.closest('[role="menuitemcheckbox"]');
        controls.add(checkbox && main.contains(checkbox) ? checkbox : node);
      } else if (
        /^(?:启用(?:快速|标准)模式|Enable (?:fast|standard) mode|快速|Fast)$/iu.test(
          node.getAttribute('aria-label') || '',
        )
      ) {
        controls.add(node);
      }
    }
    return [...controls];
  }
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
    const native = nativePickerSelection(codexPickerProps(committedPath(op.target.trigger)));
    // 高级菜单中的闪电只表示已加速。三档模型需用同一模型与思考档的已提交值区分快速和超快。
    const committedSpeed =
      native?.model === model?.id && native?.reasoning === reasoning ? native.speed : null;
    const speed = speedRow
      ? speedValue(rowValue(speedRow, 'speed'))
      : checked === 'true'
        ? committedSpeed === 'ultrafast'
          ? 'ultrafast'
          : 'fast'
        : checked === 'false'
          ? 'standard'
          : committedSpeed
            ? committedSpeed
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
    const picker = codexPickerProps(committedPath(op.target.trigger));
    cache = {
      target: op.target,
      current,
      stamp: triggerStamp(op.target, nativePickerSelection(picker)),
      capabilityVersion,
    };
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
      const found = menus().filter((menu) => {
        if (linkedMenu(op.target.trigger, menu)) return true;
        if (!op.chat) return !id;
        const owner = chatPicker(menu)?.config;
        return !!owner && owner === chatPicker(op.target.trigger)?.config;
      });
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
  // 同一简洁视图里，普通轨道和 Persistent 独立刻度都带 data-reasoning-slider。
  const reasoningTrack = (main) =>
    one(all(main, '[data-reasoning-slider]:not([role="menuitemcheckbox"])').filter(visible));
  const persistentControls = (main) =>
    all(main, '[data-reasoning-slider][role="menuitemcheckbox"]').filter(
      (node) => visible(node) && canonical(node.getAttribute('aria-label')) === 'persistent',
    );
  async function togglePersistent(op, main, previous) {
    // 切换模型后刻度可能晚于主菜单挂载。仅等待控件，不重放切换。
    const controls = await waitFor(
      op,
      () => {
        guard(op, main);
        const candidates = persistentControls(main);
        return candidates.length && candidates;
      },
      600,
      tr('官方简洁滑块不提供持续强度，请在官方菜单选择'),
    );
    const current = readMain(op, main);
    const selected = current.reasoning === 'persistent';
    const control = one(controls);
    const tick = control?.closest('[data-single-tick]');
    if (
      !tick ||
      !main.contains(tick) ||
      control.getAttribute('aria-checked') !== String(selected) ||
      current.model !== previous.model ||
      current.reasoning !== previous.reasoning ||
      current.speed !== previous.speed
    )
      throw new Error(tr('官方推理滑块不可用'));
    guard(op, control);
    guard(op, tick);
    phase(op, tr('调整推理滑块'));
    // 官方刻度支持一次独立点击。指针按下会开始拖动，重复点击则会恢复先前档位。
    op.mutated = true;
    cache = null;
    op.triggerModel = null;
    dispatching = true;
    try {
      tick.click();
    } finally {
      dispatching = false;
    }
    await waitFor(op, () => {
      const effort = canonical(op.target.trigger.getAttribute('data-selected-reasoning-effort'));
      return effort && (effort === 'persistent') !== selected;
    });
    const actual = await readOfficial(op);
    if (actual.model !== current.model || (actual.reasoning === 'persistent') === selected)
      throw new Error(tr('官方完整配置与请求不一致'));
    return actual;
  }
  async function chooseReasoningSlider(op, main, wanted) {
    const order = ['none', 'minimal', 'low', 'medium', 'high', 'xhigh', 'max', 'ultra'];
    const initial = readMain(op, main);
    const model = models.find((m) => m.id === initial.model);
    // 目录可能有 Max，而该模型的官方滑杆会从 Xhigh 直接跳到 Ultra。
    // 先核实刚选中模型的实际档位，再发方向键。旧版没有选择器时仍走原轨道。
    const picker = codexPickerProps(committedPath(op.target.trigger));
    if (picker && initial.reasoning !== wanted) {
      const selectable = picker.powerSelections.some(
        (p) =>
          p.model === initial.model &&
          p.reasoningEffort === wanted &&
          !p.disabled &&
          !p.isDisabled &&
          !p.isLocked &&
          !p.isCurrentOnly,
      );
      if (picker.model !== initial.model || !selectable) throw new Error(tr('官方推理档位不可达'));
    }
    const forward = order.indexOf(wanted) > order.indexOf(initial.reasoning);
    let actual = initial;
    for (let i = 0; i < model.reasoning.length + 1 && actual.reasoning !== wanted; i++) {
      const slider = reasoningTrack(main);
      if (!slider || !order.includes(actual.reasoning) || !order.includes(wanted))
        throw new Error(tr('官方推理滑块不可用'));
      // 老版滑杆如果越过目标，不能反向来回试档。
      const needsForward = order.indexOf(wanted) > order.indexOf(actual.reasoning);
      if (forward !== needsForward) throw new Error(tr('官方推理档位不可达'));
      const key = forward ? 'ArrowRight' : 'ArrowLeft';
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
    if (
      section === 'reasoning' &&
      (wanted === 'persistent' || previous.reasoning === 'persistent') &&
      (reasoningTrack(main) || persistentControls(main).length)
    ) {
      const actual = await togglePersistent(op, main, previous);
      if (actual.reasoning === wanted) return actual;
      // 退出持续模式会恢复上一次普通档位，未达到请求档位时再操作普通轨道。
      main = await showSimpleView(op, op.main);
      guard(op, main);
    }
    const speedRow = section === 'speed' && sectionRow(main, 'speed');
    const checkbox = section === 'speed' && !speedRow && fastCheckbox(main);
    if (section === 'reasoning' && reasoningTrack(main)) {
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
  function begin(refresh = false) {
    const target = resolveTarget();
    if (!target) throw new Error(tr('目标不可用'));
    const budget = 11000;
    operation = {
      target,
      chat: chatPicker(target.trigger),
      capabilityVersion,
      refresh,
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
    try {
      if (!op.retainMenu) await closeMenu(op);
    } catch (cause) {
      op.cleanupError = cause.message;
    }
    clearTimeout(op.timer);
    if (
      !op.retainMenu &&
      !op.aborted &&
      !op.controller.signal.aborted &&
      sameTarget(op.target, resolveTarget()) &&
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
    if (before.source === 'chatgpt') return before;
    const op = begin(true);
    let error = '';
    try {
      if (needsCatalogRead()) await readCatalog(true);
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
  async function apply(request = {}, dialMenu = null, signal = null) {
    const before = passive();
    let previous = null,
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
    // An old client may send a model selection intended for a different agent.
    if (request?.agent) return result('invalid', tr('完整配置不受官方能力支持，未做任何修改'));
    if (operation || ['busy', 'unavailable', 'conflict'].includes(before.status))
      return result(before.status, before.message);
    if (request?.target?.id !== before.target.id || request?.expectedRevision !== before.revision)
      return result('conflict', tr('目标或修订号已过期，请刷新后重试'));
    const exitPersistent = request.exitPersistent === true;
    if (
      exitPersistent &&
      (before.source === 'chatgpt' ||
        request.source === 'chatgpt' ||
        request.selection?.reasoning !== 'persistent' ||
        before.current?.reasoning !== 'persistent' ||
        before.current.model !== request.selection.model)
    )
      return result('conflict', tr('官方配置已变化，请刷新后重试'));
    if (before.source === 'chatgpt' || request.source === 'chatgpt') {
      if (
        before.source !== 'chatgpt' ||
        request.source !== 'chatgpt' ||
        !before.models.some((model) => model.id === request.selection?.model)
      )
        return result('invalid', tr('目标或修订号已过期，请刷新后重试'));
      const wanted = request.selection.model;
      op = begin();
      previous = op.chat.current;
      let expectedPower;
      let error = '';
      try {
        if (op.chat.powers?.length && !op.chat.power?.id)
          throw new Error(tr('官方配置已变化，请刷新后重试'));
        const popup = await openMain(op);
        const advanced = one(all(popup, '[data-model-picker-view="advanced"]').filter(visible));
        const main = advanced ? popup : await selectionMenu(op, popup, 'model');
        guard(op, main);
        const chat = chatPicker(op.target.trigger);
        if (chat.selectionStamp !== op.chat.selectionStamp || chat.power?.id !== op.chat.power?.id)
          throw new Error(tr('官方配置已变化，请刷新后重试'));
        const option = chat.options.find((row) => row.id === wanted);
        const row = one(
          items(main).filter((item) => {
            if (!item.matches('[role="menuitemradio"]') || item.hasAttribute('aria-describedby'))
              return false;
            const keys = (committedPath(item) || [])
              .map((f) => f.key)
              .filter((key) => chat.rows.some((o) => o.id === key));
            return keys.length
              ? keys.every((key) => key === wanted)
              : label(item) === option.label &&
                  chat.rows.filter((o) => o.label === option.label).length === 1;
          }),
        );
        if (!row)
          throw new Error(
            tr('官方 {{section}} 选项不存在、重复、锁定或被禁用', { section: tr('模型') }),
          );
        if (!option.selected) activate(op, row, true);
        await waitFor(op, () =>
          chatPicker(op.target.trigger)?.options.some((o) => o.id === wanted && o.selected),
        );
        await closeMenu(op);
        expectedPower = await retainChatPower(op, wanted);
        await closeMenu(op);
        const confirmed = chatPicker(op.target.trigger);
        if (!confirmed?.options.some((o) => o.id === wanted && o.selected))
          throw new Error(tr('官方完整配置与请求不一致'));
      } catch (cause) {
        error = failure(op, cause);
      }
      const cleanup = await finish(op);
      error ||= cleanup;
      const response = result(error ? (op.mutated ? 'partial' : 'failed') : 'applied', error);
      if (
        !error &&
        (response.snapshot.target.id !== op.target.id ||
          !response.snapshot.selectedModelIds?.includes(wanted) ||
          (expectedPower && chatPicker(op.target.trigger)?.power?.id !== expectedPower))
      ) {
        return result(op.mutated ? 'partial' : 'failed', tr('官方完整配置与请求不一致'));
      }
      return response;
    }
    const selection = { ...request?.selection };
    const model = models.find((entry) => entry.id === selection?.model);
    if (!models.length) return result('waiting', before.message);
    if (
      !model ||
      !model.reasoning.includes(selection?.reasoning) ||
      !supportsSpeed(model, selection?.speed)
    )
      return result('invalid', tr('完整配置不受官方能力支持，未做任何修改'));
    op = begin();
    // 只有当前输入区仍打开的拨盘能申请保留菜单。预设、矩阵和跨进程调用照常回收。
    const retain =
      dialMenu instanceof HTMLElement &&
      menuOpen(dialMenu) &&
      linkedMenu(op.target.trigger, dialMenu) &&
      !!dialMenu.querySelector('[data-model-picker-view="advanced"]');
    // 只打断当前手势的请求，不取消别的快切、预设或目录读取。
    const stopDial = () => {
      if (operation === op) {
        op.aborted ||= tr('操作已取消');
        op.controller.abort(op.aborted);
      }
    };
    const cancellable = retain && signal instanceof AbortSignal;
    if (cancellable) {
      if (signal.aborted) stopDial();
      else signal.addEventListener('abort', stopDial, { once: true });
    }
    let status = 'applied',
      message = '';
    try {
      const committed = () =>
        nativePickerSelection(codexPickerProps(committedPath(op.target.trigger)));
      const hadPicker = !!committed();
      previous = await readOfficial(op);
      guard(op);
      if (before.current && JSON.stringify(previous) !== JSON.stringify(before.current))
        throw new Error(tr('官方配置已变化，请刷新后重试'));
      if (exitPersistent || request.preserveSpeed === true)
        selection.speed = supportsSpeed(model, previous.speed) ? previous.speed : 'standard';
      let actual = previous;
      if (exitPersistent) {
        const main = await showSimpleView(op, await openMain(op));
        actual = await togglePersistent(op, main, previous);
        selection.reasoning = actual.reasoning;
      }
      for (const section of ['model', 'reasoning', 'speed']) {
        guard(op);
        if (actual[section] !== selection[section])
          actual = await choose(op, section, selection[section], actual);
        guard(op);
      }
      actual = await readOfficial(op, !retain);
      guard(op);
      const matches = (value) =>
        value && ['model', 'reasoning', 'speed'].every((key) => value[key] === selection[key]);
      if (!matches(actual)) throw new Error(tr('官方完整配置与请求不一致'));
      // 菜单可先于输入框选择器完成切换。仅等待读取，不重复点击持续模式开关。
      const picker = committed();
      // 先前能完整读取的同一模型，在重绘时短暂缺档也不能视为已确认。
      const pending =
        (picker || (hadPicker && previous.model === actual.model)) && !matches(picker);
      if (pending)
        await waitFor(op, () => matches(committed()), 800, tr('官方完整配置与请求不一致'));
      if (pending || retain) remember(op, actual);
      if (retain) op.retainMenu = true;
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
    if (cancellable) signal.removeEventListener('abort', stopDial);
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
    cancel();
    life.abort();
    observer.disconnect();
    requests.clear();
    observedCatalog = null;
    cache = null;
    if (window.dispatchEvent === wrappedDispatch) window.dispatchEvent = originalDispatch;
    if (window[KEY] === api) delete window[KEY];
  }
  const presence = () => ({
    visible: !disposed && document.visibilityState === 'visible',
    focused: !disposed && document.hasFocus(),
  });
  async function currentCodexModel(sessionId = null) {
    if (disposed || operation || window.__codexPlusQuickModelPresets || sessionId === '')
      return null;
    const read = () => {
      const target = resolveTarget('required', sessionId);
      if (!target || chatTriggerLabel(target.trigger)) return null;
      const path = committedPath(target.trigger);
      if (chatPicker(target.trigger, path)) return null;
      const picker = codexPickerProps(path);
      if (picker) {
        syncPickerCatalog(picker);
        return {
          target,
          id: models.some((model) => model.id === picker.model) ? picker.model : null,
        };
      }
      // 旧版 Codex 菜单以推理控件标识，显示名称必须与目录唯一匹配。
      if (
        !target.trigger.matches(
          '[data-selected-reasoning-effort],[data-composer-navigation-target="reasoning"]',
        )
      )
        return null;
      return { target, id: modelFromTrigger(target.trigger)?.id ?? null };
    };
    const before = read();
    if (!before) return null;
    if (before.id) return before.id;
    if (!needsCatalogRead()) return null;
    await readCatalog(true);
    const after = read();
    return !operation && after && sameTarget(before.target, after.target) ? after.id : null;
  }
  async function codexCatalog(allowMenuRefresh = true) {
    if (disposed || window.__codexPlusQuickModelPresets)
      return { models: [], message: tr('宿主模型连接暂不可用，请稍后刷新') };
    passive();
    if (needsCatalogRead()) {
      await readCatalog(true);
      passive();
    }
    if (allowMenuRefresh && !models.length) {
      const snap = await snapshot(true);
      if (!models.length)
        return {
          models: [],
          message:
            snap.source === 'chatgpt'
              ? tr('尚未读取到 Codex 可选模型，请打开宿主模型菜单后重试')
              : snap.message,
        };
    }
    return clone({
      models,
      message: models.length ? '' : tr('尚未读取到 Codex 可选模型，请打开宿主模型菜单后重试'),
    });
  }
  const api = {
    snapshot,
    apply,
    codexCatalog,
    currentCodexModel,
    cancel,
    dispose,
    presence,
    inputTarget: (options) => {
      const target = resolveTarget(options?.includeTrigger === false ? 'omit' : 'optional');
      return target
        ? {
            ...target,
            token: `${target.id}:${nodeKey(target.root)}:${nodeKey(target.composer)}`,
          }
        : null;
    },
  };
  window[KEY] = api;
})();
