/* [INPUT]: 提交 ID、直接父提交与当前工作树 HEAD。
 * [OUTPUT]: layoutGitHistory 生成从子到父的行、轨道和可见范围边界。
 * [POS]: 纯数据布局；view 通过每行上下半段绘制可换行的竖图。
 * [PROTOCOL]: 变更时更新此头部，然后检查 AGENTS.md */

function childrenFirst(commits, index) {
  // Git 已按拓扑顺序返回时，保留所有并行分支的原始次序。
  if (commits.every((commit, i) => commit.parents.every((p) => (index.get(p) ?? Infinity) > i))) {
    return commits;
  }
  const childCounts = new Map();
  for (const commit of commits) {
    for (const parent of commit.parents) {
      childCounts.set(parent, (childCounts.get(parent) || 0) + 1);
    }
  }
  const ordered = commits.filter((commit) => !childCounts.has(commit.id));
  for (const commit of ordered) {
    for (const parent of commit.parents) {
      const count = childCounts.get(parent) - 1;
      childCounts.set(parent, count);
      if (!count && index.has(parent)) ordered.push(commits[index.get(parent)]);
    }
  }
  return ordered;
}

export function layoutGitHistory(commits, head) {
  const index = new Map(commits.map((commit, i) => [commit.id, i]));
  // 虚线只连接本页确实存在的当前 HEAD，绝不把列表首项当作 HEAD。
  const lanes = index.has(head) ? [{ id: head, anchor: true }] : [];
  const rows = [];
  let laneCount = 1;
  for (const commit of childrenFirst(commits, index)) {
    const incoming = [];
    const passing = [];
    const occupied = new Set();
    lanes.forEach((track, lane) => {
      if (!track) return;
      occupied.add(lane);
      if (track.id === commit.id) {
        incoming.push({ lane, anchor: !!track.anchor });
        lanes[lane] = null;
      } else {
        passing.push({ lane, anchor: !!track.anchor });
      }
    });

    let free = 0;
    function takeLane() {
      while (occupied.has(free)) free++;
      occupied.add(free);
      return free++;
    }
    const lane = incoming[0]?.lane ?? takeLane();
    // 第一父提交延续当前轨道，其余父边各占一轨，直到它们真实的共同祖先。
    const outgoing = commit.parents.map((parent, i) => {
      const target = i === 0 ? lane : takeLane();
      const boundary = !index.has(parent);
      if (!boundary) lanes[target] = { id: parent, anchor: false };
      return { parent, lane: target, boundary };
    });
    const width = 1 + Math.max(...occupied);
    laneCount = Math.max(laneCount, width);
    rows.push({ commit, lane, width, incoming, passing, outgoing });
  }
  return { rows, laneCount };
}
