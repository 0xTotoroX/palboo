/* [INPUT]: 已确认的聊天根节点、语义原句与对应词条；复用 matcher 的名称/别名和英文边界。
 * [OUTPUT]: 增量段落匹配、跨段文字范围与滚动定位。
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
export function textIndex(root, nodes = [root]) {
  const characters = [],
    positions = [];
  let block = null;
  const pushSpace = () => {
    if (characters.length && characters.at(-1) !== ' ') {
      characters.push(' ');
      positions.push(null);
    }
  };
  function append(node) {
    const parent = node.parentElement;
    if (!parent) return;
    if (parent.closest(blocked)) {
      if (characters.at(-1) !== '\uFFFC') {
        characters.push('\uFFFC');
        positions.push(null);
      }
      block = null;
      return;
    }
    const next =
      parent.closest('p,li,h1,h2,h3,h4,h5,h6,blockquote,[data-message-author-role]') || root;
    if (block && block !== next) pushSpace();
    block = next;
    const textNode = /** @type {Text} */ (node);
    for (let offset = 0; offset < textNode.length; offset++) {
      const char = textNode.data[offset];
      if (/[\s\u200b]/u.test(char)) {
        pushSpace();
        continue;
      }
      characters.push(char);
      positions.push({ node, offset });
    }
  }
  for (const part of nodes) {
    if (part.nodeType === Node.TEXT_NODE) append(part);
    else {
      const walker = document.createTreeWalker(part, NodeFilter.SHOW_TEXT);
      let node;
      while ((node = walker.nextNode())) append(node);
    }
  }
  const text = characters.join('');
  return {
    text,
    range(start, end) {
      while (start < end && !positions[start]) start++;
      while (end > start && !positions[end - 1]) end--;
      const first = positions[start],
        last = positions[end - 1];
      if (!first || !last) return null;
      const range = document.createRange();
      range.setStart(first.node, first.offset);
      range.setEnd(last.node, last.offset + 1);
      return range;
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

// 段落之间的空格也可能位于英文名称或已核对的引文内。只在确定不会切开匹配处
// 分组；跨段的组仍使用原来的单个文字索引，保留原文位置。
export function createRangeScanner() {
  const blocks = 'p,li,h1,h2,h3,h4,h5,h6,blockquote';
  const indexes = new WeakMap();
  let groups = new WeakMap();
  function invalidate(node) {
    for (let n = node; n; n = n.parentNode) indexes.delete(n);
  }
  function search(root, match, beforeSpace) {
    const result = [];
    let parts = [];
    const fresh = new WeakMap();
    const nextGroups = new WeakMap();
    function flush() {
      if (!parts.length) return;
      let group = groups.get(parts[0].node);
      if (
        !group ||
        group.match !== match ||
        group.parts.length !== parts.length ||
        parts.some((part, i) => part !== group.parts[i])
      ) {
        const index =
          (parts.length === 1 && fresh.get(parts[0].node)) ||
          textIndex(
            root,
            parts.map((p) => p.node),
          );
        group = { match, parts, hits: match(index) };
      }
      nextGroups.set(parts[0].node, group);
      for (const hit of group.hits) result.push(hit);
      parts = [];
    }
    function visit(node) {
      const element = node.nodeType === Node.ELEMENT_NODE;
      if (element && node.matches(blocked)) {
        // 被排除内容是原索引中的硬边界。空节点没有文字，不能切断相邻文本。
        if (
          node.hasChildNodes() &&
          document.createTreeWalker(node, NodeFilter.SHOW_TEXT).nextNode()
        )
          flush();
        return;
      }
      const block = element && node.matches(blocks);
      if (!block && node.nodeType !== Node.TEXT_NODE) {
        for (const child of node.childNodes) visit(child);
        return;
      }
      let part = indexes.get(node);
      if (!part) {
        const index = block && textIndex(root, [node]);
        if (index) fresh.set(node, index);
        part = { node, end: index && index.text.trimEnd().at(-1)?.toLowerCase() };
        indexes.set(node, part);
      }
      parts.push(part);
      if (part.end && !beforeSpace.has(part.end)) flush();
    }
    visit(root);
    flush();
    groups = nextGroups;
    return result;
  }
  function removed(node) {
    // DOM Range 会在节点移除时折叠；同一节点重新挂载也必须重新建立锚点。
    indexes.delete(node);
    groups.delete(node);
    for (const child of node.childNodes) removed(child);
  }
  return { search, invalidate, removed };
}
