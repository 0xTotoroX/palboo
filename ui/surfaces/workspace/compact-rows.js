/* [INPUT]: Visible pane weights, available space and measured compact size.
 * [OUTPUT]: Compact panes, readable expanded panes and separator transfers.
 * [POS]: Pure vertical-row geometry, also used by the settings demonstration.
 * [PROTOCOL]: Keep workspace/AGENTS.md in sync. */
const rowContentMinimum = 84;

export function compactRows(
  weights,
  height,
  header = 36,
  gap = 8,
  collapsed = [],
  branchMinimums = [],
  columnMinimum = 0,
  preferred = -1,
) {
  if (!weights.length) return [];
  const indices = weights.map((_, i) => i);
  const closed = new Set(indices.filter((i) => !branchMinimums[i] && collapsed[i]));
  if (closed.size === weights.length)
    return weights.map(() => ({ height: header, collapsed: true }));
  const minimum = header + rowContentMinimum;
  const fixed = new Map([...closed].map((i) => [i, header]));
  const floors = indices.map(
    (i) => branchMinimums[i] || (closed.has(i) ? header : columnMinimum || minimum),
  );
  const firstBranch = branchMinimums.findIndex(Boolean);
  const base = indices.reduce((sum, i) => sum + (branchMinimums[i] || header), 0);
  const keepOpen = !columnMinimum && (firstBranch === -1 || preferred !== -1);
  const available = Math.max(
    height - gap * (weights.length - 1),
    columnMinimum
      ? floors.reduce((sum, floor) => sum + floor, 0)
      : base + (keepOpen ? rowContentMinimum : 0),
  );
  let required = floors.reduce((sum, floor) => sum + floor, 0);
  if (!columnMinimum && required > available) {
    const candidates = indices
      .filter((i) => !closed.has(i) && !branchMinimums[i] && i !== preferred)
      .sort((a, b) => weights[a] - weights[b]);
    // Only fold an open row when the titles and minimum reading heights cannot all fit.
    for (const i of candidates) {
      closed.add(i);
      fixed.set(i, header);
      required -= rowContentMinimum;
      if (required <= available) break;
    }
  }
  let sizes;
  for (;;) {
    const open = indices.filter((i) => !fixed.has(i));
    const total = open.reduce((sum, i) => sum + weights[i], 0);
    const remaining = available - [...fixed.values()].reduce((sum, size) => sum + size, 0);
    if (!open.length) {
      sizes = indices.map(
        (i) => fixed.get(i) + (i === (firstBranch < 0 ? 0 : firstBranch) ? remaining : 0),
      );
      break;
    }
    sizes = weights.map((weight, i) => fixed.get(i) ?? (remaining * weight) / total);
    // Reserve the tightest track first so larger tracks can keep their saved proportions.
    const tightest = open.reduce((a, b) => (sizes[a] / floors[a] <= sizes[b] / floors[b] ? a : b));
    if (sizes[tightest] >= floors[tightest] - 1e-8) break;
    fixed.set(tightest, floors[tightest]);
  }
  return sizes.map((height, i) => ({ height, collapsed: closed.has(i) }));
}

export function transferRows(
  heights,
  boundary,
  delta,
  header = 36,
  branchMinimums = [],
  foldAtReadingMinimum = false,
) {
  const result = [...heights];
  const receiver = delta >= 0 ? boundary - 1 : boundary;
  const donor = delta >= 0 ? boundary : boundary - 1;
  const floor = branchMinimums[donor] || header;
  const room = Math.max(0, heights[donor] - floor);
  let amount = Math.min(Math.abs(delta), room);
  if (!amount) return result;
  if (foldAtReadingMinimum) {
    const minimum = header + rowContentMinimum;
    if (!branchMinimums[receiver])
      amount = Math.min(room, Math.max(amount, minimum - heights[receiver]));
    // Snap within the pair so the grid does not redistribute a folded row's space.
    if (!branchMinimums[donor] && heights[donor] - amount < minimum) amount = room;
    if (!branchMinimums[receiver] && heights[receiver] + amount < minimum) return result;
  }
  result[donor] -= amount;
  result[receiver] += amount;
  return result;
}
