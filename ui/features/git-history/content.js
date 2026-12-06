/* [INPUT]: Git 快照、布局轨道、文件变更或比较结果、承载 document 与工作台语言。
 * [OUTPUT]: 工作树面包屑与目录、提交图行、提交详情、fileChanges 与 comparisonContent 片段。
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
  比较: 'Compare',
  比较工作树: 'Compare worktrees',
  工作树比较: 'Worktree comparison',
  '仅 {{name}} 包含': 'Only in {{name}}',
  无独有提交: 'No unique commits',
  仅显示部分提交: 'Showing a limited number of commits',
  暂时无法比较工作树: 'Worktree comparison is unavailable',
  '正在比较工作树…': 'Comparing worktrees…',
  文件变更: 'File changes',
  无文件变更: 'No changed files',
  二进制文件: 'Binary file',
  新增行数: 'Lines added',
  删除行数: 'Lines deleted',
  仅显示部分文件: 'Showing a limited number of files',
  暂时无法读取文件变更: 'File changes are unavailable',
  '正在读取文件变更…': 'Loading file changes…',
  提交信息: 'Commit metadata',
  仓库: 'Repository',
  分支: 'Branch',
  '游离 HEAD': 'Detached HEAD',
  加载更多: 'Load more',
  提交列表: 'Commit list',
  返回提交列表: 'Back to commit list',
  返回工作树目录: 'Back to worktrees',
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
  '正在读取 Git 历史…': 'Loading Git history…',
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
  const repository = basename(info.root || info.path || '');
  const branch = info.branch || (info.head && t('游离 HEAD') + ' · ' + info.head.slice(0, 7));
  const location = element(doc, expanded == null ? 'div' : 'button', 'location');
  const context = [t('当前聊天'), info.root, info.path !== info.root && info.path, branch]
    .filter(Boolean)
    .join(' · ');
  location.title = context;
  if (repository) location.append(element(doc, 'span', 'repo-name', repository));
  if (repository && branch) location.append(element(doc, 'span', 'separator', '/'));
  if (branch) location.append(element(doc, 'code', 'branch-name', branch));
  if (expanded != null) {
    location.type = 'button';
    location.dataset.action = 'trees';
    location.setAttribute('aria-expanded', String(expanded));
    location.setAttribute('aria-controls', 'worktrees');
    location.setAttribute(
      'aria-label',
      [t('工作树目录'), repository, branch].filter(Boolean).join(' · '),
    );
    location.setAttribute('aria-description', context);
    const chevron = element(doc, 'span', 'chevron');
    chevron.innerHTML = iconSvg('chevron-down');
    location.append(chevron);
  } else {
    location.setAttribute('role', 'group');
    location.setAttribute('aria-label', context);
  }
  fragment.append(location);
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

function treePathLabels(trees) {
  // 常见布局是 worktrees/<id>/Palboo；只延长重名路径，直到能区分。
  const suffixCounts = new Map();
  const paths = trees.map((tree) => tree.path.split('/').filter(Boolean));
  for (const parts of paths) {
    for (let i = 0; i < parts.length; i++) {
      const suffix = parts.slice(i).join('/');
      suffixCounts.set(suffix, (suffixCounts.get(suffix) || 0) + 1);
    }
  }
  return paths.map((parts, i) => {
    for (let j = parts.length - 1; j >= 0; j--) {
      const suffix = parts.slice(j).join('/');
      if (suffixCounts.get(suffix) === 1) return suffix;
    }
    return trees[i].path;
  });
}

export function worktreeDirectory(doc, trees, head, commits, t, canCompare = false) {
  const fragment = doc.createDocumentFragment();
  const labels = treePathLabels(trees);
  for (const [i, tree] of trees.entries()) {
    const label = labels[i];
    const item = element(doc, 'li', 'tree-item');
    const linked = !!tree.head && commits.has(tree.head);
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
    if (canCompare && !tree.current && head && tree.head && tree.head !== head) {
      const compare = element(doc, 'button', 'tree-compare', t('比较'));
      compare.type = 'button';
      compare.dataset.compare = tree.path;
      compare.setAttribute('aria-label', t('比较工作树') + ' · ' + label + ' · ' + branch);
      item.append(compare);
    }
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

function refTag(doc, { kind, value }, t) {
  const isTree = kind === 'tree';
  const tag = element(doc, 'span', 'ref ' + kind);
  const type = isTree ? t('工作树') : t('分支');
  if (isTree) tag.innerHTML = iconSvg('folder');
  tag.append(
    element(doc, 'span', 'sr', type + ' '),
    element(doc, 'span', '', isTree ? basename(value) : value),
  );
  tag.title = type + ' · ' + value;
  return tag;
}

const laneX = (lane) => 10 + lane * 12;
export const gutter = (width) => laneX(width - 1) + 12;
const svgNS = 'http://www.w3.org/2000/svg';
let nextCrossingMask = 0;

function crossingMask(doc, width) {
  const mask = doc.createElementNS(svgNS, 'mask');
  mask.id = 'git-crossing-' + ++nextCrossingMask;
  mask.setAttribute('maskUnits', 'userSpaceOnUse');
  const field = doc.createElementNS(svgNS, 'rect');
  for (const node of [mask, field]) {
    node.setAttribute('x', '0');
    node.setAttribute('y', '0');
    node.setAttribute('width', String(width));
    node.setAttribute('height', '40');
  }
  field.setAttribute('fill', 'white');
  field.setAttribute('stroke', 'none');
  mask.append(field);
  return mask;
}

function drawing(doc, row, head) {
  const box = element(doc, 'span', 'drawing');
  box.setAttribute('aria-hidden', 'true');
  const svg = doc.createElementNS(svgNS, 'svg');
  // SVG 使用本行的实际像素宽度，剩余图列留白由列表统一分配。
  const width = gutter(row.width);
  svg.setAttribute('width', String(width));
  svg.setAttribute('viewBox', '0 0 ' + width + ' 40');
  svg.setAttribute('preserveAspectRatio', 'none');
  svg.setAttribute('fill', 'none');
  svg.setAttribute('stroke', 'currentColor');
  svg.setAttribute('stroke-width', '1.3');
  const through = doc.createElementNS(svgNS, 'g');
  if (row.passing.length) svg.append(through);
  let mask;
  function edge(from, to, y1, y2, dotted) {
    const path = doc.createElementNS(svgNS, 'path');
    const x1 = laneX(from),
      x2 = laneX(to),
      middle = (y1 + y2) / 2;
    const segment = from === to ? 'V' + y2 : `C${x1} ${middle} ${x2} ${middle} ${x2} ${y2}`;
    path.setAttribute('d', `M${x1} ${y1}${segment}`);
    path.setAttribute('vector-effect', 'non-scaling-stroke');
    if (
      from !== to &&
      row.passing.some(({ lane }) => lane > Math.min(from, to) && lane < Math.max(from, to))
    ) {
      // 仅擦除经过本行的直轨。透明材质与悬停底色会自然透出，共同端点也不会断开。
      if (!mask) {
        mask = crossingMask(doc, width);
        svg.prepend(mask);
        through.setAttribute('mask', `url(#${mask.id})`);
      }
      const gap = path.cloneNode(false);
      gap.setAttribute('stroke', 'black');
      gap.setAttribute('stroke-width', '4.5');
      mask.append(gap);
    }
    if (dotted) path.setAttribute('stroke-dasharray', '2.5 3');
    return path;
  }
  for (const { lane, anchor } of row.passing) through.append(edge(lane, lane, 0, 40, anchor));
  for (const { lane, anchor } of row.incoming) svg.append(edge(lane, row.lane, 0, 20, anchor));
  for (const { lane, boundary } of row.outgoing) {
    svg.append(edge(row.lane, lane, 20, boundary ? 36 : 40, boundary));
  }
  const point = element(doc, 'span', 'point');
  if (row.commit.id === head) point.classList.add('is-head');
  if (!row.outgoing.length) point.classList.add('is-root');
  if (row.outgoing.length > 1) point.classList.add('is-merge');
  point.style.setProperty('--node-x', laneX(row.lane) + 'px');
  box.append(svg, point);
  return box;
}

export function commitRow(doc, row, refs, head, t) {
  const button = element(doc, 'button', 'commit');
  button.type = 'button';
  button.dataset.commit = row.commit.id;
  if (row.commit.id === head) button.setAttribute('aria-current', 'true');
  const copy = element(doc, 'span', 'copy');
  copy.append(element(doc, 'span', 'subject', row.commit.subject || t('无标题提交')));
  if (refs?.length) copy.append(refTag(doc, refs[0], t));
  button.append(drawing(doc, row, head), copy);
  return button;
}

export function commitDetails(doc, commit, refs, locale, t, { embeddedBack = false } = {}) {
  const fragment = doc.createDocumentFragment();
  if (!embeddedBack) fragment.append(action(doc, 'back', 'back', t('提交列表'), 'back'));
  const title = element(doc, 'h3', '', commit.subject || t('无标题提交'));
  title.tabIndex = -1;
  fragment.append(title);
  const fields = element(doc, 'dl', 'metadata');
  fields.setAttribute('aria-label', t('提交信息'));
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

function statusLine(doc, text, failed = false) {
  const line = element(doc, 'p', 'detail-status', text);
  line.setAttribute('role', failed ? 'alert' : 'status');
  return line;
}

export function fileChanges(doc, response, t, showStatus = true) {
  const fragment = doc.createDocumentFragment();
  const section = element(doc, 'section', 'file-changes');
  section.append(element(doc, 'h4', '', t('文件变更')));
  fragment.append(section);
  if (response?.status !== 'ready') {
    if (showStatus)
      section.append(
        statusLine(
          doc,
          t(response == null ? '正在读取文件变更…' : '暂时无法读取文件变更'),
          response != null,
        ),
      );
    return fragment;
  }

  const list = element(doc, 'ul', 'file-list');
  for (const { path, added, deleted } of response.files) {
    const row = element(doc, 'li', 'file-row');
    const counts = element(doc, 'span', 'file-stats');
    if (added == null || deleted == null) {
      counts.textContent = t('二进制文件');
    } else {
      const numbers = element(doc, 'span', '', '+' + added + '  −' + deleted);
      numbers.setAttribute('aria-hidden', 'true');
      counts.append(
        numbers,
        element(
          doc,
          'span',
          'sr',
          t('新增行数') + ' ' + added + ' · ' + t('删除行数') + ' ' + deleted,
        ),
      );
    }
    row.append(element(doc, 'code', 'file-path', path), counts);
    list.append(row);
  }
  if (list.childElementCount) section.append(list);
  else if (!response.truncated && showStatus) section.append(statusLine(doc, t('无文件变更')));
  if (response.truncated && showStatus) section.append(statusLine(doc, t('仅显示部分文件')));
  return fragment;
}

export function comparisonContent(doc, currentTree, otherTree, response, t, showStatus = true) {
  const fragment = doc.createDocumentFragment();
  if (response?.status !== 'ready') {
    if (showStatus)
      fragment.append(
        statusLine(
          doc,
          t(response == null ? '正在比较工作树…' : '暂时无法比较工作树'),
          response != null,
        ),
      );
    return fragment;
  }

  const trees = [currentTree, otherTree];
  const paths = treePathLabels(trees);
  const names = trees.map((tree, i) => tree.branch || paths[i]);
  function side(i, commits, more) {
    const section = element(doc, 'section', 'compare-side');
    const name = names[0] === names[1] ? paths[i] : names[i];
    const heading = t('仅 {{name}} 包含').replace('{{name}}', () => name);
    section.append(element(doc, 'h4', '', heading));
    const list = element(doc, 'ul', 'compare-list');
    for (const commit of commits) {
      const row = element(doc, 'li', 'compare-row');
      const id = element(doc, 'code', 'compare-id', commit.id.slice(0, 7));
      id.title = commit.id;
      row.append(element(doc, 'span', 'subject', commit.subject || t('无标题提交')), id);
      list.append(row);
    }
    if (list.childElementCount) section.append(list);
    else if (!more && showStatus) section.append(statusLine(doc, t('无独有提交')));
    if (more && showStatus) section.append(statusLine(doc, t('仅显示部分提交')));
    fragment.append(section);
  }
  side(0, response.baseOnly, response.baseMore);
  side(1, response.otherOnly, response.otherMore);
  return fragment;
}
