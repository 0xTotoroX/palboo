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

// 主轨固定在 0。翻转同一段的侧轨顺序，只会改变连到主轨的弯线的交叉数。
function orderSideLanes(rows, start, end) {
  let lastLane = 0;
  let savedCrossings = 0;
  for (let i = start; i < end; i++) {
    const row = rows[i];
    lastLane = Math.max(lastLane, row.width - 1);
    if (row.width < 3 || !row.passing.length) continue;
    for (const track of [...row.incoming, ...row.outgoing]) {
      if (track.lane === row.lane || Math.min(track.lane, row.lane) !== 0) continue;
      const side = Math.max(track.lane, row.lane);
      for (const through of row.passing) {
        savedCrossings += through.lane < side ? 1 : -1;
      }
    }
  }
  if (savedCrossings <= 0) return;
  const flip = (lane) => (lane === 0 ? 0 : lastLane + 1 - lane);
  for (let i = start; i < end; i++) {
    const row = rows[i];
    row.lane = flip(row.lane);
    row.width = row.lane + 1;
    for (const track of [...row.passing, ...row.incoming, ...row.outgoing]) {
      track.lane = flip(track.lane);
      row.width = Math.max(row.width, track.lane + 1);
    }
  }
}

export function layoutGitHistory(commits, head) {
  const index = new Map(commits.map((commit, i) => [commit.id, i]));
  // 虚线只连接本页确实存在的当前 HEAD，绝不把列表首项当作 HEAD。
  const lanes = index.has(head) ? [{ id: head, anchor: true }] : [];
  const rows = [];
  let laneCount = 1;
  let sideLaneStart = 0;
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
    // 行间只剩主轨时，前后两段可以独立排布。
    if (!passing.some((track) => track.lane > 0) && !incoming.some((track) => track.lane > 0)) {
      orderSideLanes(rows, sideLaneStart, rows.length);
      sideLaneStart = rows.length;
    }
    rows.push({ commit, lane, width, incoming, passing, outgoing });
  }
  orderSideLanes(rows, sideLaneStart, rows.length);
  return { rows, laneCount };
}
