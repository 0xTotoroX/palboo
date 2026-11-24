/*
 * [INPUT]: 已确认的本机回答 Markdown 和同轮当前挂载的页面目录。
 * [OUTPUT]: Markdown 标题及页面补充条目，仅匹配到原文的条目带定位锚点。
 * [POS]: Work 大纲解析，沿用页面解析器的编号、层级、数量限制。
 * [PROTOCOL]: 变更时更新此头部，然后检查 AGENTS.md。
 */
import { fromMarkdown } from 'mdast-util-from-markdown';
import { toString } from 'mdast-util-to-string';
import { MAX_OUTLINE_ITEMS } from '../shared/constants.js';
import { normalizeText } from '../shared/text.js';
import {
  outlineCollectItems,
  outlineDisplayHeadingTitle,
  outlineHeadingNumbering,
  outlineNormalizeDisplayLevels,
} from './outline-parser.js';

function markdownHeadings(markdown) {
  const items = [],
    seen = new Set();
  function visit(node) {
    if (items.length >= MAX_OUTLINE_ITEMS) return;
    if (node.type !== 'heading') {
      node.children?.forEach(visit);
      return;
    }
    const anchorText = normalizeText(toString(node, { includeHtml: false }));
    const text = outlineDisplayHeadingTitle(anchorText);
    const key = node.depth + '|' + text;
    if (!text || seen.has(key)) return;
    seen.add(key);
    const { pattern, prefix, title } = outlineHeadingNumbering(text);
    items.push({
      kind: 'semantic',
      text,
      anchorText,
      level: node.depth,
      numberingPattern: pattern,
      numberPrefix: prefix,
      labelText: title,
      anchorIndex: -1,
      el: null,
    });
  }
  visit(fromMarkdown(markdown));
  return items;
}

const headingCache = new WeakMap();
export function workOutlineItems(message) {
  const source = message.outlineSource || message;
  let headings = headingCache.get(source);
  if (!headings) {
    headings = markdownHeadings(message.markdown);
    headingCache.set(source, headings);
  }
  if (!headings.length) return outlineCollectItems(message.node);
  const page = outlineCollectItems(message.node, true);
  let cursor = 0;
  const items = [];
  for (const item of page) {
    const index = headings.findIndex(
      (heading, i) => i >= cursor && heading.anchorText === item.anchorText,
    );
    if (index >= 0) {
      items.push(...headings.slice(cursor, index), {
        ...headings[index],
        el: item.el,
        kind: item.kind,
        anchorIndex: item.anchorIndex,
      });
      cursor = index + 1;
    } else if (item.kind !== 'paragraph') items.push(item);
  }
  items.push(...headings.slice(cursor));
  return outlineNormalizeDisplayLevels(
    items.slice(0, MAX_OUTLINE_ITEMS).map((item) => ({ ...item, supplement: true })),
  );
}
