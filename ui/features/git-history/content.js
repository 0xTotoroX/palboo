/* [INPUT]: Git 快照、布局轨道、承载 document 与工作台选定的语言。
 * [OUTPUT]: 当前上下文、引用、SVG 提交行及提交详情的 DOM 片段。
 * [POS]: 供 view.js 在所属 document 内渲染；仓库数据始终作为纯文本处理。
 * [PROTOCOL]: 变更时更新此头部，然后检查 AGENTS.md */
import sharedEnglish from '../../shared/locales/en.js';
import { iconSvg } from '../../shared/icons/index.js';

const english = {
  工作树: 'Worktree',
  工作树目录: 'Worktrees',
  同一提交: 'Same commit',
  关系未知: 'Relationship unknown',
  未知: 'Unknown',
  '领先 {{n}}': 'Ahead {{n}}',
  '落后 {{n}}': 'Behind {{n}}',
  定位到提交: 'Locate commit',
  仓库: 'Repository',
  分支: 'Branch',
  '游离 HEAD': 'Detached HEAD',
  加载更多: 'Load more',
  提交列表: 'Commit list',
  无标题提交: 'Untitled commit',
  作者: 'Author',
  提交时间: 'Commit time',
  '提交 ID': 'Commit ID',
  父提交: 'Parents',
  无父提交: 'No parents',
  '已显示最近 {{count}} 条提交': 'Showing the latest {{count}} commits',
  此仓库还没有提交: 'This repository has no commits yet',
  '当前聊天未关联 Git 仓库': 'This chat is not linked to a Git repository',
  找不到当前聊天: 'No current chat',
  '暂时无法读取 Git 历史': 'Git history is unavailable',
  '刷新失败，请重试': 'Refresh failed. Try again.',
  '加载失败，请重试': 'Could not load more commits. Try again.',
};
export const translate = (locale) => (zh) =>
  locale === 'en' ? (sharedEnglish[zh] ?? english[zh] ?? zh) : zh;

export function element(doc, tag, className, text) {
  const node = doc.createElement(tag);
  if (className) node.className = className;
  if (text != null) node.textContent = text;
  return node;
}

export function action(doc, className, actionName, label, icon) {
  const node = element(doc, 'button', className);
  node.type = 'button';
  node.dataset.action = actionName;
  if (icon) node.innerHTML = iconSvg(icon);
  if (className === 'icon') {
    node.title = label;
    node.setAttribute('aria-label', label);
  } else node.append(label);
  return node;
}

const basename = (path) => path.split('/').filter(Boolean).at(-1) || path;

export function contextInfo(data) {
  const tree = data?.worktrees?.find((tree) => tree.current);
  return {
    root: data?.root || '',
    path: tree?.path || data?.root || '',
    branch: tree ? tree.branch : data?.branch,
    head: tree ? tree.head : data?.head,
  };
}

export function contextRow(doc, info, t, expanded) {
  const fragment = doc.createDocumentFragment();
  if (!(info.path || info.branch || info.head)) return fragment;
  const identity = element(doc, 'div', 'identity');
  const headline = element(doc, 'div', 'headline');
  const branch = info.branch || (info.head && t('游离 HEAD') + ' · ' + info.head.slice(0, 7));
  if (branch) {
    const name = element(doc, 'strong', '', branch);
    name.title = branch;
    headline.append(name);
  }
  headline.append(element(doc, 'span', 'current', t('当前聊天')));
  identity.append(headline);
  if (info.path) {
    const location = element(doc, expanded == null ? 'div' : 'button', 'location');
    const distinctPaths = info.root && info.path !== info.root;
    const label = distinctPaths
      ? basename(info.root) + ' / ' + basename(info.path)
      : basename(info.path);
    location.append(element(doc, 'span', '', label));
    location.title = distinctPaths
      ? t('仓库') + ' · ' + info.root + '\n' + t('工作树') + ' · ' + info.path
      : info.path;
    if (expanded != null) {
      location.type = 'button';
      location.dataset.action = 'trees';
      location.setAttribute('aria-expanded', String(expanded));
      location.setAttribute('aria-controls', 'worktrees');
      location.setAttribute('aria-label', t('工作树目录') + ' · ' + label);
      const chevron = element(doc, 'span', 'chevron');
      chevron.innerHTML = iconSvg('chevron-right');
      location.append(chevron);
    }
    identity.append(location);
  }
  fragment.append(element(doc, 'span', 'context-mark'), identity);
  return fragment;
}

function treeRelationship(tree, head, t) {
  if (tree.current) return t('当前聊天');
  if (head && tree.head === head) return t('同一提交');
  const known = (n) => Number.isSafeInteger(n) && n >= 0;
  if (!known(tree.ahead) && !known(tree.behind)) return t('关系未知');
  const count = (n) => (known(n) ? String(n) : t('未知'));
  return (
    t('领先 {{n}}').replace('{{n}}', count(tree.ahead)) +
    ' · ' +
    t('落后 {{n}}').replace('{{n}}', count(tree.behind))
  );
}

export function worktreeDirectory(doc, trees, head, commits, t) {
  const fragment = doc.createDocumentFragment();
  // 常见布局是 worktrees/<id>/Palboo；只延长重名路径，直到能区分。
  const suffixCounts = new Map();
  const paths = trees.map((tree) => tree.path.split('/').filter(Boolean));
  for (const parts of paths) {
    for (let i = 0; i < parts.length; i++) {
      const suffix = parts.slice(i).join('/');
      suffixCounts.set(suffix, (suffixCounts.get(suffix) || 0) + 1);
    }
  }
  for (const [i, tree] of trees.entries()) {
    const parts = paths[i];
    let label = tree.path;
    for (let j = parts.length - 1; j >= 0; j--) {
      const suffix = parts.slice(j).join('/');
      if (suffixCounts.get(suffix) === 1) {
        label = suffix;
        break;
      }
    }
    const item = element(doc, 'li');
    const linked = commits.has(tree.head);
    const row = element(doc, linked ? 'button' : 'div', 'tree-row');
    row.title = tree.path;
    if (tree.current) row.setAttribute('aria-current', 'true');
    const content = element(doc, 'span', 'tree-content');
    const identity = element(doc, 'span', 'tree-identity');
    const branch =
      tree.branch || (tree.head ? t('游离 HEAD') + ' · ' + tree.head.slice(0, 7) : t('未知'));
    identity.append(element(doc, 'strong', '', label), element(doc, 'code', '', branch));
    content.append(identity, element(doc, 'span', 'relation', treeRelationship(tree, head, t)));
    row.append(content);
    if (linked) {
      row.type = 'button';
      row.dataset.tree = tree.path;
      row.dataset.head = tree.head;
      const arrow = element(doc, 'span', 'chevron');
      arrow.innerHTML = iconSvg('chevron-right');
      row.append(arrow, element(doc, 'span', 'sr', t('定位到提交')));
    }
    item.append(row);
    fragment.append(item);
  }
  return fragment;
}

export function refsByCommit(data) {
  const byId = new Map();
  function add(head, kind, value) {
    if (!head) return;
    if (!byId.has(head)) byId.set(head, []);
    byId.get(head).push({ kind, value });
  }
  for (const branch of data.branches || []) add(branch.head, 'branch', branch.name);
  for (const tree of data.worktrees || []) add(tree.head, 'tree', tree.path);
  return byId;
}

function refTags(doc, refs, t) {
  const group = element(doc, 'span', 'refs');
  for (const { kind, value } of refs) {
    const isTree = kind === 'tree';
    const tag = element(doc, 'span', 'ref ' + kind);
    const type = isTree ? t('工作树') : t('分支');
    if (isTree) tag.innerHTML = iconSvg('folder');
    tag.append(
      element(doc, 'span', 'sr', type + ' '),
      element(doc, 'span', '', isTree ? basename(value) : value),
    );
    tag.title = type + ' · ' + value;
    group.append(tag);
  }
  return group;
}

const inks = [
  'var(--trunk)',
  'light-dark(#8556ae, #c599e6)',
  'light-dark(#356e9f, #88b6e5)',
  'light-dark(#956521, #dcb473)',
  'light-dark(#a64e65, #e798ad)',
];
const ink = (lane) => inks[lane % inks.length];
const laneX = (lane) => 12 + lane * 18;
export const gutter = (width) => laneX(width - 1) + 14;
const svgNS = 'http://www.w3.org/2000/svg';

function drawing(doc, row, head) {
  const box = element(doc, 'span', 'drawing');
  box.setAttribute('aria-hidden', 'true');
  const svg = doc.createElementNS(svgNS, 'svg');
  svg.setAttribute('viewBox', '0 0 ' + gutter(row.width) + ' 40');
  svg.setAttribute('preserveAspectRatio', 'none');
  svg.setAttribute('fill', 'none');
  svg.setAttribute('stroke-width', '2.4');
  function edge(from, to, y1, y2, colorLane, dotted) {
    const path = doc.createElementNS(svgNS, 'path');
    const x1 = laneX(from),
      x2 = laneX(to),
      middle = (y1 + y2) / 2;
    const segment = from === to ? 'V' + y2 : `C${x1} ${middle} ${x2} ${middle} ${x2} ${y2}`;
    path.setAttribute('d', `M${x1} ${y1}${segment}`);
    path.setAttribute('stroke', ink(colorLane));
    path.setAttribute('vector-effect', 'non-scaling-stroke');
    if (dotted) path.setAttribute('stroke-dasharray', '2.5 3');
    svg.append(path);
  }
  for (const { lane, anchor } of row.passing) edge(lane, lane, 0, 40, lane, anchor);
  for (const { lane, anchor } of row.incoming) edge(lane, row.lane, 0, 20, lane, anchor);
  for (const { lane, boundary } of row.outgoing) {
    edge(row.lane, lane, 20, boundary ? 36 : 40, lane, boundary);
  }
  const point = element(doc, 'span', 'point');
  if (row.commit.id === head) point.classList.add('is-head');
  if (!row.outgoing.length) point.classList.add('is-root');
  if (row.outgoing.length > 1) {
    point.classList.add('is-merge');
    point.style.setProperty('--core', ink(row.outgoing[1].lane));
  }
  point.style.setProperty('--node-x', laneX(row.lane) + 'px');
  box.append(svg, point);
  return box;
}

export function commitRow(doc, row, refs, head, t) {
  const button = element(doc, 'button', 'commit');
  button.type = 'button';
  button.dataset.commit = row.commit.id;
  button.style.setProperty('--gutter', gutter(row.width) + 'px');
  button.style.setProperty('--ink', ink(row.lane));
  const copy = element(doc, 'span', 'copy');
  copy.append(element(doc, 'span', 'subject', row.commit.subject || t('无标题提交')));
  if (refs?.length) copy.append(refTags(doc, refs, t));
  button.append(drawing(doc, row, head), copy);
  return button;
}

export function commitDetails(doc, commit, refs, locale, t) {
  const fragment = doc.createDocumentFragment();
  fragment.append(
    action(doc, 'back', 'back', t('提交列表'), 'back'),
    element(doc, 'h3', '', commit.subject || t('无标题提交')),
  );
  const fields = element(doc, 'dl');
  function field(label, values, tag = 'span') {
    const value = element(doc, 'dd');
    for (const text of values) value.append(element(doc, tag, '', text));
    fields.append(element(doc, 'dt', '', t(label)), value);
  }
  field('提交 ID', [commit.id], 'code');
  if (commit.author) field('作者', [commit.author]);
  const date = new Date(commit.timestamp * 1000);
  if (Number.isFinite(date.getTime())) {
    field('提交时间', [
      new Intl.DateTimeFormat(locale, { dateStyle: 'medium', timeStyle: 'medium' }).format(date),
    ]);
  }
  field(
    '父提交',
    commit.parents.length ? commit.parents : [t('无父提交')],
    commit.parents.length ? 'code' : 'span',
  );
  for (const [kind, label] of [
    ['branch', '分支'],
    ['tree', '工作树'],
  ]) {
    const values = refs.filter((ref) => ref.kind === kind).map((ref) => ref.value);
    if (values.length) field(label, values, 'code');
  }
  fragment.append(fields);
  return fragment;
}
