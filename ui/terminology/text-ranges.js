/* [INPUT]: 已确认的聊天根节点、语义原句与对应词条；复用 matcher 的名称/别名和英文边界。
 * [OUTPUT]: 全聊天增量词条索引、可见段落的标注范围与按需历史定位。
 * [POS]: 不改宿主正文、行距或选择区；定位仅滚动文字所属容器。
 * [PROTOCOL]: 变更时更新此头部，然后检查 AGENTS.md。 */
import { createMatcher } from './matcher.js';
import { layoutZoom } from '../codex/typography.js';
export const normalizeQuote = (text) =>
  String(text || '')
    .replace(/[\s\u200b]+/gu, ' ')
    .trim();
const blocked =
  'a,button,input,textarea,select,pre,code,script,style,[hidden],[aria-hidden=true],[contenteditable]:not([contenteditable=false]),[data-companion-stepwise-root],[data-palboo-features-root],[data-palboo-dock],[data-buddy-terms]';
function rangeFor({ first, last, startOffset, endOffset }) {
  const range = document.createRange();
  range.setStart(first, startOffset);
  range.setEnd(last, endOffset);
  return range;
}

export function textIndex(root, nodes = [root]) {
  const chunks = [],
    runs = [];
  let length = 0,
    block = null;
  function push(chunk) {
    chunks.push(chunk);
    length += chunk.length;
  }
  function space() {
    if (length && chunks.at(-1) !== ' ') push(' ');
  }
  function append(node) {
    const parent = node.parentElement;
    if (!parent) return;
    if (parent.closest(blocked)) {
      if (!chunks.at(-1)?.endsWith('\uFFFC')) push('\uFFFC');
      block = null;
      return;
    }
    const next =
      parent.closest('p,li,h1,h2,h3,h4,h5,h6,blockquote,[data-message-author-role]') || root;
    if (block && block !== next) space();
    block = next;
    const value = node.data;
    let end = 0;
    for (const word of value.matchAll(/[^\s\u200b]+/gu)) {
      if (word.index > end) space();
      runs.push({
        node,
        start: length,
        offset: word.index,
        end: length + word[0].length,
      });
      push(word[0]);
      end = word.index + word[0].length;
    }
    if (end < value.length) space();
  }
  for (const part of nodes) {
    if (part.nodeType === Node.TEXT_NODE) append(part);
    else {
      const walker = document.createTreeWalker(part, NodeFilter.SHOW_TEXT);
      if (part.nodeType === Node.ELEMENT_NODE && part.matches(blocked)) {
        // 整块代码、编辑器或隐藏内容只提供一个边界，无需逐个读取子节点。
        const first = walker.nextNode();
        if (first) append(first);
      } else {
        let node;
        while ((node = walker.nextNode())) append(node);
      }
    }
  }
  // 匹配时只登记原文端点和承载文字的元素；滚入视口或显式定位时才创建 Range。
  function anchors(start, end) {
    let lo = 0,
      hi = runs.length;
    while (lo < hi) {
      const mid = (lo + hi) >>> 1;
      if (runs[mid].end <= start) lo = mid + 1;
      else hi = mid;
    }
    const first = runs[lo];
    if (!first || first.start >= end) return null;
    const targets = new Set();
    let last = first;
    for (let i = lo; i < runs.length && runs[i].start < end; i++) {
      last = runs[i];
      const parent = last.node.parentElement;
      targets.add(parent.closest('p,li,h1,h2,h3,h4,h5,h6') || parent);
    }
    return {
      first: first.node,
      startOffset: first.offset + Math.max(0, start - first.start),
      last: last.node,
      endOffset: last.offset + Math.min(end, last.end) - last.start,
      targets,
    };
  }
  return {
    text: chunks.join(''),
    anchors,
    range(start, end) {
      const span = anchors(start, end);
      return span && rangeFor(span);
    },
  };
}
export function semanticSpans(text, quote, term = null) {
  const needle = normalizeQuote(quote);
  if (!needle || !text.includes(needle)) return [];
  // 原句用于限定已核对的语境，术语本身才是标注和悬停的范围。
  const names = term
    ? createMatcher(
        [
          {
            ...term,
            name: normalizeQuote(term.name),
            english: normalizeQuote(term.english),
            aliases: (term.aliases || []).map(normalizeQuote),
          },
        ],
        [],
        { contextVerified: true },
      )(text)
    : [];
  const ranges = [];
  let cursor = 0;
  while (cursor < text.length) {
    const start = text.indexOf(needle, cursor);
    if (start < 0) break;
    const end = start + needle.length;
    const words = names.filter((word) => word.start >= start && word.end <= end);
    ranges.push(
      ...(words.length ? words.map(({ start, end }) => ({ start, end })) : [{ start, end }]),
    );
    cursor = end;
  }
  return ranges;
}

export function scrollToRange(range) {
  const rect = [...range.getClientRects()].find((r) => r.width && r.height);
  if (!rect) return false;
  let container = range.startContainer.parentElement;
  while (container && container !== document.documentElement) {
    if (
      /(auto|scroll|overlay)/.test(getComputedStyle(container).overflowY) &&
      container.scrollHeight > container.clientHeight + 4
    )
      break;
    container = container.parentElement;
  }
  container =
    container === document.documentElement || !container ? document.scrollingElement : container;
  if (!container) return false;
  const documentScroll = container === document.scrollingElement;
  const bounds = container.getBoundingClientRect();
  const scale = documentScroll ? layoutZoom(container) : bounds.height / container.clientHeight;
  const center = documentScroll ? innerHeight / 2 : bounds.top + bounds.height / 2;
  container.scrollBy({
    top: (rect.top + rect.height / 2 - center) / (scale || 1),
    behavior: matchMedia('(prefers-reduced-motion: reduce)').matches ? 'instant' : 'smooth',
  });
  return true;
}

// 块内的格式节点共同组成一个段落。块外的行内文字和可能跨段的引文继续共用索引。
// 列表项、引文及消息可以包含整组段落，不能把外层容器作为单个更新单位。
const containers = 'li,blockquote,[data-message-author-role]';
const units = 'p,h1,h2,h3,h4,h5,h6,' + blocked;
function isUnit(node) {
  return (
    node.nodeType === Node.TEXT_NODE || (node.nodeType === Node.ELEMENT_NODE && node.matches(units))
  );
}
// 沿 DOM 文档顺序寻找相邻段落，不枚举共同父节点的所有子项。
function neighbor(node, root, forward) {
  const sibling = forward ? 'nextSibling' : 'previousSibling';
  const child = forward ? 'firstChild' : 'lastChild';
  while (node !== root) {
    if (!node[sibling]) {
      node = node.parentNode;
      continue;
    }
    node = node[sibling];
    while (!isUnit(node) && node[child]) node = node[child];
    if (isUnit(node)) return node;
  }
  return null;
}
function latestFirst(a, b) {
  if (a.group === b.group) return b.start - a.start;
  return a.group.nodes[0].compareDocumentPosition(b.group.nodes[0]) &
    Node.DOCUMENT_POSITION_FOLLOWING
    ? 1
    : -1;
}
export function createRangeScanner(root, repaint) {
  const groups = new Map(); // 段落节点 → 可能跨段的匹配组
  const branches = new WeakSet(); // 已索引的容器，用于清理同批删除或移走的子树。
  const dirty = new Set();
  const breaks = new WeakMap();
  const byTerm = new Map();
  const byTarget = new Map();
  const visible = new Set();
  const retired = new Set();
  let options = null;
  let painted = new WeakMap();
  let paintDirty = true,
    lastMastered = null,
    lastAnnotations = [];
  const viewport = new IntersectionObserver(
    (entries) => {
      let changed = false;
      for (const entry of entries) {
        if (!byTarget.has(entry.target)) continue;
        const inside =
          entry.isIntersecting &&
          entry.intersectionRect.width > 0 &&
          entry.intersectionRect.height > 0;
        if (inside === visible.has(entry.target)) continue;
        if (inside) visible.add(entry.target);
        else visible.delete(entry.target);
        changed = true;
      }
      if (changed) {
        paintDirty = true;
        repaint();
      }
    },
    { threshold: [0, 1e-7] },
  );
  function forget(group) {
    if (!group) return;
    for (const node of group.nodes) {
      groups.delete(node);
      dirty.add(node);
    }
    for (const hit of group.hits) {
      const terms = byTerm.get(hit.term.id);
      terms.delete(hit);
      if (!terms.size) byTerm.delete(hit.term.id);
      for (const target of hit.targets) {
        const hits = byTarget.get(target);
        if (visible.has(target)) paintDirty = true;
        hits.delete(hit);
        if (!hits.size) retired.add(target);
      }
    }
  }
  function touch(node) {
    breaks.delete(node);
    forget(groups.get(node));
    dirty.add(node);
  }
  function add(node) {
    if (isUnit(node)) touch(node);
    else {
      branches.add(node);
      for (const child of node.childNodes) add(child);
    }
  }
  // 移除或排除整段时旧 Range 会折叠。按登记的旧边界撤销，重新挂载后重新建锚。
  function remove(node) {
    const group = groups.get(node);
    if (group) forget(group);
    if (dirty.delete(node)) breaks.delete(node);
    if (branches.delete(node)) for (const child of node.childNodes) remove(child);
  }
  function enclosing(node) {
    let part = null;
    for (; node; node = node.parentNode) {
      if (isUnit(node)) part = node;
      if (node === root) break;
    }
    return part;
  }
  function change(record) {
    if (!options || options.empty) return;
    if (
      record.type === 'attributes' &&
      !['aria-hidden', 'hidden', 'contenteditable'].includes(record.attributeName)
    )
      return;
    const target = record.target;
    const unit = enclosing(target);
    if (record.type === 'attributes') {
      if (unit && unit !== target) touch(unit);
      else {
        remove(target);
        add(target);
      }
    } else if (unit) touch(unit);
    else {
      for (const node of record.addedNodes) {
        if (root.contains(node)) add(node);
      }
    }
  }
  function cutsAfter(node, fresh) {
    if (node.nodeType === Node.TEXT_NODE) {
      // 无段落标签的行内文字可跨相邻格式节点成词，只在空白或所属块末尾截断。
      const value = node.data;
      const end = value.replace(/[\s\u200b]+$/u, '');
      if (!end || options.beforeSpace(end.at(-1).toLowerCase())) return false;
      if (end.length !== value.length) return true;
      const block = node.parentElement.closest(containers);
      if (!block) return false;
      for (let part = node; part !== block; part = part.parentNode)
        if (part.nextSibling) return false;
      return true;
    }
    if (!breaks.has(node)) {
      const index = textIndex(root, [node]);
      fresh.set(node, index);
      const end = index.text.trimEnd().toLowerCase();
      breaks.set(node, !!end && !options.continues(end));
    }
    return breaks.get(node);
  }
  function register(nodes, fresh) {
    const group = { nodes, hits: [] };
    const index = (nodes.length === 1 && fresh.get(nodes[0])) || textIndex(root, nodes);
    for (const span of options.match(index.text)) {
      const anchors = index.anchors(span.start, span.end);
      if (!anchors) continue;
      const hit = { ...span, group, ...anchors };
      group.hits.push(hit);
      if (!byTerm.has(hit.term.id)) byTerm.set(hit.term.id, new Set());
      byTerm.get(hit.term.id).add(hit);
      for (const target of hit.targets) {
        if (visible.has(target)) paintDirty = true;
        if (!byTarget.has(target)) {
          byTarget.set(target, new Set());
          viewport.observe(target);
        }
        byTarget.get(target).add(hit);
      }
    }
    for (const node of nodes) {
      groups.set(node, group);
      dirty.delete(node);
    }
  }
  function update(next) {
    if (options !== next) {
      if (options) for (const group of new Set(groups.values())) forget(group);
      dirty.clear();
      options = next;
      if (!next.empty) add(root);
    }
    const fresh = new WeakMap();
    while (dirty.size) {
      let node = dirty.values().next().value;
      if (!root.contains(node) || enclosing(node) !== node) {
        dirty.delete(node);
        continue;
      }
      for (
        let prev = neighbor(node, root, false);
        prev && !cutsAfter(prev, fresh);
        prev = neighbor(node, root, false)
      )
        node = prev;
      const nodes = [];
      while (node) {
        forget(groups.get(node));
        nodes.push(node);
        if (cutsAfter(node, fresh)) break;
        node = neighbor(node, root, true);
      }
      register(nodes, fresh);
      for (const part of nodes) fresh.delete(part);
    }
    for (const target of retired) {
      if (byTarget.get(target)?.size) continue;
      byTarget.delete(target);
      visible.delete(target);
      viewport.unobserve(target);
    }
    retired.clear();
  }
  function annotation(hit) {
    if (painted.has(hit)) return painted.get(hit);
    const range = rangeFor(hit);
    return { term: hit.term, range, text: range.toString() };
  }
  function annotations(mastered) {
    if (!paintDirty && mastered === lastMastered) return lastAnnotations;
    paintDirty = false;
    lastMastered = mastered;
    const candidates = new Set();
    for (const target of visible)
      for (const hit of byTarget.get(target))
        if (!mastered.includes(hit.term.id)) candidates.add(hit);
    const next = new WeakMap(),
      result = [];
    for (const hit of [...candidates].sort(latestFirst).slice(0, 400)) {
      const value = annotation(hit);
      next.set(hit, value);
      result.push(value);
    }
    painted = next;
    lastAnnotations = result;
    return result;
  }
  function locate(id) {
    let latest = null;
    for (const hit of byTerm.get(id) || []) {
      if (!latest || latestFirst(hit, latest) < 0) latest = hit;
    }
    return latest && annotation(latest);
  }
  return {
    remove,
    change,
    update,
    annotations,
    locate,
    ids: () => byTerm.keys(),
    destroy: () => viewport.disconnect(),
  };
}
