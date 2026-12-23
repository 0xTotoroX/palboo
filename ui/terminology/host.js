import { measureWork } from '../shared/performance.js';
/* [INPUT]: Palboo 已识别的聊天根节点、一问一答与受限后台请求。
 * [OUTPUT]: 点击发起语义分析，增量维护全聊天词条，只为可见匹配绘制标注；重扫保留当前有效范围与同语境待展开悬停，离开缓冲与卡片交互共享生命周期，不改变宿主正文。
 * [POS]: 术语显示旁路；读取聊天身份与采集完整问答分离，异步结果重新核验，不读取草稿或写主聊天。
 * [PROTOCOL]: 变更时更新此头部，然后检查 AGENTS.md。 */
import { readTypography } from '../codex/typography.js';
import { createRangeScanner, normalizeQuote, semanticSpans, scrollToRange } from './text-ranges.js';
import { createMatcher } from './matcher.js';
import { createTermPopover } from './popover.js';
import { inheritedAppearance } from './appearance.js';
let previewSerial = 0;
export function installTerminology({
  request,
  getRoot,
  getSessionId,
  getExchange,
  isBusy,
  isolated = false,
}) {
  // 设置和官网复用真实标注引擎，但不接管宿主单例或读取后台状态。
  const HIGHLIGHT = isolated ? `palboo-preview-terms-${++previewSerial}` : 'palboo-terms';
  if (!isolated) window.__palbooTerminology?.destroy();
  let alive = true,
    root = null,
    observer = null,
    scanTimer = 0,
    hoverTimer = 0,
    closeTimer = 0,
    listening = false,
    frame = 0;
  let state = {
    preferences: { enabled: false, cardStyle: 'plain', mastered: [], semantic: false },
    entries: [],
  };
  let annotations = [],
    locateTimer = 0,
    active = null,
    session = '',
    pending = null,
    loading = false;
  let phase = 'waiting',
    partial = false,
    lastReport = '',
    reportQueue = Promise.resolve();
  const cache = new Map();
  let scanner = null;
  let matching = null;
  const ACTIVE = HIGHLIGHT + '-active';
  const LOCATED = HIGHLIGHT + '-located';
  let point = { x: 0, y: 0 },
    appearanceKey = '',
    activeContext = '';
  /** @type {{ x: number, y: number, context: string, due: number } | null} */
  let pendingHover = null;
  const LEAVE_DELAY = 450;
  function keepOpen() {
    cancelAnimationFrame(frame);
    frame = 0;
    clearTimeout(hoverTimer);
    hoverTimer = 0;
    pendingHover = null;
    clearTimeout(closeTimer);
    closeTimer = 0;
  }
  function hitAt(x, y) {
    const target = document.elementFromPoint(x, y);
    if (!target || !root?.contains(target)) return;
    return annotations.find((a) => {
      const node = a.range.commonAncestorContainer;
      if (!target.contains(node) && !node.contains(target)) return false;
      return (
        [...a.range.getClientRects()].some(
          (r) => x >= r.left - 3 && x <= r.right + 3 && y >= r.top - 4 && y <= r.bottom + 4,
        ) && valid(a)
      );
    });
  }
  function armHover(hit, x, y, context, delay = 60) {
    point = { x, y };
    keepOpen();
    pendingHover = { x, y, context, due: Date.now() + delay };
    hoverTimer = window.setTimeout(() => {
      hoverTimer = 0;
      pendingHover = null;
      if (!alive || context !== contextKey()) return;
      show(hit);
    }, delay);
  }
  function deferClose() {
    if (closeTimer || popup.interacting) return;
    closeTimer = window.setTimeout(() => {
      closeTimer = 0;
      if (!popup.interacting) void hide();
    }, LEAVE_DELAY);
  }
  const popup = createTermPopover({
    followScroll: true,
    onEnter: keepOpen,
    onLeave: deferClose,
    onClose: () => {
      keepOpen();
      active = null;
      activeContext = '';
      CSS.highlights?.delete(ACTIVE);
    },
  });
  const highlightStyle = document.createElement('style');
  highlightStyle.dataset.buddyTerms = 'true';
  document.head.append(highlightStyle);
  function appearance() {
    const panel =
      /** @type {{ __companionFloatingPanel?: { panelAppearance?: () => import('../surfaces/theme/appearance').Appearance } }} */ (
        window
      );
    return panel.__companionFloatingPanel?.panelAppearance?.() || inheritedAppearance();
  }
  const themeObserver = new MutationObserver(() => {
    if (alive && !document.hidden) updateTheme();
  });
  function watchTheme() {
    themeObserver.disconnect();
    for (let node = root; node instanceof Element; node = node.parentElement) {
      themeObserver.observe(node, {
        attributes: true,
        attributeFilter: ['class', 'style', 'data-theme'],
      });
    }
  }
  function updateTheme() {
    const theme = appearance(),
      key = JSON.stringify([theme, active && typography(active)]);
    if (key === appearanceKey) return;
    appearanceKey = key;
    const supplied = theme.colors?.accent;
    const accent = supplied && CSS.supports('color', supplied) ? supplied : 'currentColor';
    const dark =
      theme.theme === 'dark' ||
      (!theme.theme && matchMedia('(prefers-color-scheme: dark)').matches);
    // 暗色下提亮标注并减少下划线透明度，避免深色强调色融入背景；正文颜色保持继承。
    const mark = dark ? `color-mix(in srgb,${accent} 70%,#fff)` : accent;
    // Highlight 不支持 font-weight；同色、无模糊描粗保留原文字节点和排版。
    highlightStyle.textContent = `::highlight(${HIGHLIGHT}),::highlight(${ACTIVE}),::highlight(${LOCATED}){text-shadow:-.45px 0 0 currentColor,.45px 0 0 currentColor}::highlight(${HIGHLIGHT}){background-color:color-mix(in srgb,${mark} ${dark ? 18 : 11}%,transparent);text-decoration:underline;text-decoration-color:color-mix(in srgb,${mark} ${dark ? 86 : 58}%,transparent);text-decoration-thickness:2.5px;text-underline-offset:3px}::highlight(${ACTIVE}),::highlight(${LOCATED}){background-color:color-mix(in srgb,${mark} ${dark ? 28 : 19}%,transparent);text-decoration-color:color-mix(in srgb,${mark} ${dark ? 100 : 88}%,transparent)}`;
    if (active) popup.update(active.term, cardOptions(active));
  }
  const api = async (payload, path = '/terminology') => {
    const value = await request(path, payload);
    if (value.error) throw Error(value.error);
    return value;
  };
  function hide(immediate = false) {
    keepOpen();
    return popup.hide(immediate);
  }
  function clear() {
    void hide(true);
    annotations = [];
    clearTimeout(locateTimer);
    CSS.highlights?.delete(LOCATED);
    CSS.highlights?.delete(HIGHLIGHT);
    CSS.highlights?.delete(ACTIVE);
  }
  function valid(a) {
    return (
      alive &&
      state.preferences.enabled &&
      root?.isConnected &&
      !a.range.collapsed &&
      root.contains(a.range.startContainer) &&
      root.contains(a.range.endContainer) &&
      a.range.toString() === a.text
    );
  }
  function typography(a) {
    if (window.__palbooTypography) return window.__palbooTypography.resolved();
    const source = a?.range.startContainer;
    return readTypography(
      source ? (source.nodeType === Node.ELEMENT_NODE ? source : source.parentElement) : root,
    );
  }
  function cardOptions(a) {
    return {
      preferences: state.preferences,
      appearance: { ...appearance(), typography: typography(a) },
      favorite: state.preferences.favorites?.includes(a.term.id),
      mastered: state.preferences.mastered.includes(a.term.id),
      onFavorite: async (id, value) => {
        const updated = await api({ action: value ? 'favorite' : 'unfavorite', id });
        if (alive) applyState(updated);
      },
      onMaster: async (id, value) => {
        const updated = await api({ action: value ? 'master' : 'restore', id });
        if (!alive) return;
        applyState(updated);
        window.setTimeout(() => {
          if (!alive) return;
          if (popup.termId === id)
            void hide().then((closed) => {
              if (alive && closed) reconcile();
            });
          else reconcile();
        }, 160);
      },
    };
  }
  function show(a, keyboard = false) {
    if (session !== contextKey() || !valid(a)) return void hide(true);
    keepOpen();
    active = a;
    activeContext = contextKey();
    updateTheme();
    if (CSS.highlights && typeof Highlight !== 'undefined') {
      const highlight = new Highlight(a.range);
      highlight.priority = 1;
      CSS.highlights.set(ACTIVE, highlight);
    }
    // 打开时选定当前行和横向落点，随后只跟随文字布局，不追逐鼠标。
    const rects = [...a.range.getClientRects()].filter((r) => r.width && r.height);
    const lineIndex = Math.max(
      0,
      rects.findIndex(
        (r) => point.y >= r.top && point.y <= r.bottom && point.x >= r.left && point.x <= r.right,
      ),
    );
    const offset = rects[lineIndex] ? point.x - rects[lineIndex].left : 0;
    popup.show(
      a.term,
      () => {
        if (!valid(a) || activeContext !== contextKey()) return null;
        const rects = [...a.range.getClientRects()].filter((r) => r.width && r.height);
        const line = rects[lineIndex] || rects[0];
        if (!line || keyboard) return line;
        return new DOMRect(
          line.left + Math.max(0, Math.min(offset, line.width)),
          line.top,
          1,
          line.height,
        );
      },
      { ...cardOptions(a), keyboard },
    );
  }
  function contextKey() {
    return root && root === getRoot() ? String(getSessionId() || '') : '';
  }
  function report(ids = []) {
    const payload = {
      action: 'observe',
      context: session,
      ids: [...new Set(ids)].sort(),
      phase: state.preferences.enabled ? phase : 'disabled',
      contextVerified: !!state.preferences.semantic,
      message: partial ? '部分词义未核对，点击分析重试。' : apiObject.lastError || '',
    };
    const signature = JSON.stringify(payload);
    if (signature === lastReport) return;
    lastReport = signature;
    reportQueue = reportQueue
      .catch(() => {})
      .then(async () => {
        if (!alive || payload.context !== contextKey()) return;
        await api(payload);
      })
      .catch(() => {
        lastReport = '';
      });
  }
  function scan() {
    return measureWork('terms-scan', scanContent);
  }
  function createMatching() {
    const terms = new Map(state.entries.map((term) => [term.id, term]));
    const confirmed = [...cache.values()]
      .filter((entry) => entry.context === session)
      .flatMap((entry) => entry.matches);
    const semantic = state.preferences.semantic;
    const labels = semantic
      ? confirmed.map((hint) => normalizeQuote(hint.quote))
      : state.entries.flatMap((term) => [term.name, term.english, ...(term.aliases || [])]);
    // 段末能接上名称或引文中空格前的完整词时，保留相邻段落共同匹配。
    const endings = new Map();
    for (const label of labels) {
      for (const word of normalizeQuote(label).toLowerCase().split(' ').slice(0, -1)) {
        if (!endings.has(word.at(-1))) endings.set(word.at(-1), new Set());
        endings.get(word.at(-1)).add(word);
      }
    }
    function continues(text) {
      for (const word of endings.get(text.at(-1)) || []) if (text.endsWith(word)) return true;
      return false;
    }
    const literal = semantic ? null : createMatcher(state.entries);
    function match(text) {
      const hits = literal ? literal(text) : [];
      if (semantic)
        for (const hint of confirmed) {
          const term = terms.get(hint.id);
          if (!term) continue;
          for (const span of semanticSpans(text, hint.quote, term)) {
            if (!hits.some((h) => h.start < span.end && h.end > span.start))
              hits.push({ ...span, term, semantic: true });
          }
        }
      return hits.sort((a, b) => a.start - b.start);
    }
    return { match, continues, beforeSpace: (char) => endings.has(char), empty: !labels.length };
  }
  function scanContent() {
    if (!root || root !== getRoot() || !state.preferences.enabled) {
      clear();
      report();
      return;
    }
    if (locateTimer) {
      clearTimeout(locateTimer);
      locateTimer = 0;
      CSS.highlights?.delete(LOCATED);
    }
    matching ||= createMatching();
    scanner.update(matching);
    paintAnnotations();
    report(scanner.ids());
  }
  function paintAnnotations() {
    if (!alive || document.hidden || !scanner) return;
    const next = scanner.annotations(state.preferences.mastered);
    const previous = annotations;
    annotations = next;
    if (previous !== next && CSS.highlights && typeof Highlight !== 'undefined') {
      let highlight = CSS.highlights.get(HIGHLIGHT);
      if (!highlight) {
        highlight = new Highlight();
        CSS.highlights.set(HIGHLIGHT, highlight);
      }
      const retained = new Set(next.map((a) => a.range));
      for (const a of previous) if (!retained.has(a.range)) highlight.delete(a.range);
      for (const a of next) if (!highlight.has(a.range)) highlight.add(a.range);
    }
    const resumeHover = pendingHover;
    if (resumeHover) keepOpen();
    if (active) {
      const retained =
        activeContext === contextKey() &&
        valid(active) &&
        annotations.find(
          (a) =>
            a.term.id === active.term.id &&
            a.range.startContainer === active.range.startContainer &&
            a.range.endContainer === active.range.endContainer &&
            a.range.startOffset === active.range.startOffset &&
            a.range.endOffset === active.range.endOffset,
        );
      if (retained) {
        // 保留对象及浮卡节点，待执行的指针动作、焦点和选择范围仍指向同一词语。
        Object.assign(active, retained);
        annotations[annotations.indexOf(retained)] = active;
        popup.update(active.term, cardOptions(active));
      } else void hide(true);
    }
    if (
      resumeHover &&
      !document.hidden &&
      !popup.interacting &&
      resumeHover.context === contextKey()
    ) {
      const hit = hitAt(resumeHover.x, resumeHover.y);
      if (hit && hit !== active) {
        const delay = resumeHover.due ? Math.max(0, resumeHover.due - Date.now()) : 60;
        armHover(hit, resumeHover.x, resumeHover.y, resumeHover.context, delay);
      } else if (!hit && active && !popup.near(resumeHover.x, resumeHover.y)) {
        deferClose();
      }
    }
  }
  let contentDirty = false;
  function schedule(content = true) {
    contentDirty ||= content;
    if (!alive || !state.preferences.enabled || document.hidden) return;
    if (scanTimer) return;
    scanTimer = window.setTimeout(() => reconcile(false), 500);
  }
  function applyState(value) {
    if (value.preferences.revision < state.preferences.revision) return false;
    const entriesChanged = JSON.stringify(value.entries) !== JSON.stringify(state.entries);
    const changed =
      entriesChanged || JSON.stringify(value.preferences) !== JSON.stringify(state.preferences);
    const modeChanged =
      value.preferences.semantic !== state.preferences.semantic ||
      value.preferences.enabled !== state.preferences.enabled;
    if (modeChanged) {
      cache.clear();
      matching = null;
      resetAnalysis();
    }
    if (entriesChanged) {
      const next = new Map(value.entries.map((term) => [term.id, JSON.stringify(term)]));
      const changedIds = new Set(
        state.entries
          .filter((term) => next.get(term.id) !== JSON.stringify(term))
          .map((term) => term.id),
      );
      for (const entry of cache.values()) {
        entry.matches = entry.matches.filter((hint) => !changedIds.has(hint.id));
        entry.complete = false;
      }
      if (changedIds.size) resetAnalysis();
      matching = null;
    }
    if (value.preferences.autoExpand !== state.preferences.autoExpand) {
      // 再点击时按新偏好重新核对这一轮；已核对的范围仍可阅读。
      for (const entry of cache.values()) entry.complete = false;
      resetAnalysis();
    }
    state = value;
    if (listening !== !!value.preferences.enabled) syncActivity();
    return changed;
  }
  async function refresh() {
    if (loading || !alive) return;
    loading = true;
    try {
      const value = await api({ action: 'state' });
      if (!alive) return;
      const changed = applyState(value);
      if (changed && listening && !document.hidden) reconcile();
    } catch (e) {
      apiObject.lastError = e.message;
    } finally {
      loading = false;
    }
  }
  function identity() {
    const context = contextKey();
    if (!context) return null;
    const exchange = getExchange();
    if (!exchange?.answer || (!exchange.complete && isBusy())) return null;
    return {
      ...exchange,
      context,
      key: JSON.stringify([context, exchange.turnKeys, exchange.question, exchange.answer]),
    };
  }
  function resetAnalysis() {
    pending = null;
    phase = 'waiting';
    partial = false;
    apiObject.lastError = '';
  }
  function verify(id, checkExchange = true) {
    const request = pending;
    return (
      !!request &&
      request.id === id &&
      alive &&
      state.preferences.enabled &&
      state.preferences.semantic &&
      request.root === root &&
      (checkExchange ? identity()?.key === request.key : contextKey() === request.context) &&
      request === pending
    );
  }
  function remember(exchange, matches, complete) {
    if (!complete) {
      const prior = cache.get(exchange.key)?.matches || [];
      matches = [
        ...prior.filter(
          (old) => !matches.some((hit) => hit.id === old.id && hit.quote === old.quote),
        ),
        ...matches,
      ];
    }
    cache.set(exchange.key, { context: exchange.context, matches, complete });
    if (cache.size > 32) cache.delete(cache.keys().next().value);
    matching = null;
  }
  async function runAnalysis(id, exchange) {
    try {
      const result = await api(
        {
          requestId: id,
          sessionId: exchange.context,
          title: exchange.title,
          question: exchange.question,
          answer: exchange.answer,
        },
        '/terminology/analyze',
      );
      if (!verify(id)) return;
      const updated = await api({ action: 'state' });
      if (!verify(id)) return;
      applyState(updated);
      if (pending?.id !== id) return;
      remember(exchange, result.matches || [], !result.warning);
      partial = Boolean(result.warning);
      phase = result.warning ? 'error' : 'ready';
      apiObject.lastError = result.warning || '';
    } catch (e) {
      if (verify(id)) {
        phase = 'error';
        apiObject.lastError = e.message;
      }
    } finally {
      if (pending?.id === id) {
        pending = null;
        if (phase === 'analyzing') resetAnalysis();
        reconcile();
      }
    }
  }
  // 立即返回点击是否有效。模型进度和最终结果通过已有的请求身份回传。
  function startAnalysis(context) {
    if (!alive || isolated || !context || !state.preferences.enabled || !state.preferences.semantic)
      return false;
    if (context !== contextKey()) return false;
    reconcile(false);
    const exchange = identity();
    if (!exchange || exchange.context !== context) return false;
    if (pending?.key === exchange.key && pending.root === root) return true;
    resetAnalysis();
    if (cache.get(exchange.key)?.complete) {
      phase = 'ready';
      reconcile();
      return true;
    }
    const id = `terms-${Date.now()}-${Math.random().toString(36).slice(2)}`;
    pending = { id, key: exchange.key, context, root };
    phase = 'analyzing';
    report(scanner?.ids());
    void runAnalysis(id, exchange);
    return true;
  }
  function reconcile(force = true) {
    if (observer) mutations(observer.takeRecords());
    clearTimeout(scanTimer);
    scanTimer = 0;
    if (!alive || !state.preferences.enabled || document.hidden) return;
    const next = getRoot();
    const nextSession = next ? String(getSessionId() || '') : '';
    if (next !== root || nextSession !== session) {
      force = true;
      root = next;
      watchTheme();
      session = nextSession;
      matching = null;
      scanner?.destroy();
      scanner = root ? createRangeScanner(root, paintAnnotations) : null;
      resetAnalysis();
      lastReport = '';
      clear();
    } else if (pending && (force || contentDirty) && !verify(pending.id)) {
      resetAnalysis();
      force = true;
    }
    if (force || contentDirty) {
      contentDirty = false;
      updateTheme();
      scan();
    }
  }
  const own =
    '[data-companion-stepwise-root],[data-palboo-features-root],[data-palboo-prompt],[data-palboo-dock],[data-buddy-terms]';
  function mutations(records) {
    // 同一批可以先拆掉子树内的段落，再移走父容器。优先撤销登记的旧节点，
    // 即使记录的父节点现在已脱离聊天；未登记的外部子树在入口即跳过。
    if (scanner)
      for (const record of records) {
        for (const node of record.removedNodes) scanner.remove(node);
      }
    let changed = false;
    for (const record of records) {
      const element =
        record.target.nodeType === Node.ELEMENT_NODE ? record.target : record.target.parentElement;
      if (!element || element.closest(own)) continue;
      if (
        record.type === 'childList' &&
        [...record.addedNodes, ...record.removedNodes].every(
          (node) => node.nodeType === Node.ELEMENT_NODE && node.matches(own),
        )
      )
        continue;
      if (!root || root.contains(element)) {
        scanner?.change(record);
        changed = true;
      } else schedule(false);
    }
    if (changed) schedule();
  }
  function move(e) {
    if (!annotations.length || document.hidden) return;
    cancelAnimationFrame(frame);
    frame = 0;
    if (popup.contains(e) || popup.interacting || popup.near(e.clientX, e.clientY)) {
      keepOpen();
      return;
    }
    const x = e.clientX,
      y = e.clientY;
    pendingHover = { x, y, context: session, due: 0 };
    frame = requestAnimationFrame(() => {
      frame = 0;
      if (active && activeContext !== contextKey()) return void hide(true);
      const hit = hitAt(x, y);
      if (hit) point = { x, y };
      if (hit === active) {
        keepOpen();
        return;
      }
      clearTimeout(hoverTimer);
      hoverTimer = 0;
      if (hit) {
        armHover(hit, x, y, contextKey());
      } else {
        pendingHover = null;
        if (active) deferClose();
      }
    });
  }
  function keydown(e) {
    if (e.key === 'Escape' && active) {
      hide();
      return;
    }
    if (e.altKey && e.shiftKey && e.code === 'KeyT') {
      const hit = annotations.find(
        (a) =>
          valid(a) &&
          a.range.getBoundingClientRect().bottom > 0 &&
          a.range.getBoundingClientRect().top < innerHeight,
      );
      if (hit) {
        e.preventDefault();
        show(hit, true);
      }
    }
  }
  function syncActivity() {
    if (state.preferences.enabled && alive) {
      if (listening) return;
      listening = true;
      document.addEventListener('pointermove', move, { passive: true });
      document.addEventListener('keydown', keydown);
      document.addEventListener('visibilitychange', visible);
      window.addEventListener('palboo:appearance', updateTheme);
      observer = new MutationObserver(mutations);
      observer.observe(isolated ? getRoot() : document.body, {
        childList: true,
        subtree: true,
        characterData: true,
        attributes: true,
        attributeFilter: [
          'data-session-id',
          'data-thread-id',
          'data-conversation-id',
          'data-above-composer-conversation-id',
          'data-response-annotation-conversation',
          'aria-hidden',
          'hidden',
          'contenteditable',
        ],
      });
    } else {
      listening = false;
      observer?.disconnect();
      themeObserver.disconnect();
      observer = null;
      clearTimeout(scanTimer);
      scanTimer = 0;
      resetAnalysis();
      root = null;
      session = '';
      matching = null;
      scanner?.destroy();
      scanner = null;
      clear();
      document.removeEventListener('pointermove', move);
      document.removeEventListener('keydown', keydown);
      document.removeEventListener('visibilitychange', visible);
      window.removeEventListener('palboo:appearance', updateTheme);
    }
  }
  function visible() {
    if (document.hidden) {
      clearTimeout(scanTimer);
      scanTimer = 0;
      void hide(true);
    } else {
      reconcile();
      void refresh();
    }
  }
  const changed = () => void refresh();
  document.addEventListener('buddy-terminology-change', changed);
  const poll = isolated
    ? 0
    : setInterval(() => {
        if (!document.hidden) void refresh();
      }, 15000);
  const apiObject = {
    lastError: '',
    contextKey,
    contextChanged() {
      resetAnalysis();
      void hide(true);
      schedule();
    },
    startAnalysis,
    locate(id, context) {
      if (!alive || !context || context !== contextKey() || !state.preferences.enabled)
        return false;
      // 先处理待提交的正文变化，再按索引定位当前聊天最近的有效范围。
      reconcile();
      if (root !== getRoot() || session !== context) return false;
      const hit = scanner?.locate(id);
      if (!hit || !valid(hit) || context !== contextKey() || !scrollToRange(hit.range))
        return false;
      if (CSS.highlights && typeof Highlight !== 'undefined') {
        clearTimeout(locateTimer);
        CSS.highlights.set(LOCATED, new Highlight(hit.range));
        locateTimer = window.setTimeout(() => CSS.highlights.delete(LOCATED), 1800);
      }
      return true;
    },
    typography: () => (root?.isConnected ? typography() : null),
    verify,
    refresh,
    async progress(id, matches) {
      if (!verify(id)) return false;
      const updated = await api({ action: 'state' });
      if (!verify(id) || !updated.preferences.enabled || !updated.preferences.semantic)
        return false;
      applyState(updated);
      if (pending?.id !== id) return false;
      remember({ key: pending.key, context: session }, matches, false);
      reconcile();
      return true;
    },
    destroy() {
      alive = false;
      syncActivity();
      clearInterval(poll);
      document.removeEventListener('buddy-terminology-change', changed);
      popup.destroy();
      highlightStyle.remove();
      if (window.__palbooTerminology === apiObject) delete window.__palbooTerminology;
    },
  };
  if (!isolated) window.__palbooTerminology = apiObject;
  void refresh();
  return apiObject;
}
