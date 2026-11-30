/*
 * [INPUT]: 纯工作台布局模型。
 * [OUTPUT]: 尺寸约束、临界尺寸滞回和旧偏好迁移回归。
 * [POS]: 不启动宿主或模型的布局决策测试。
 * [PROTOCOL]: 变更时更新此头部，然后检查 AGENTS.md。
 */
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { arrangeFeatureLayout } from '../ui/surfaces/workspace/layout-tree.js';
import {
  arrangeWorkbench,
  activeWorkbenchPanels,
  workbenchPanels,
  normalizeWorkbenchLayout,
  resolveWorkbenchLayout,
} from '../ui/surfaces/workspace/legacy-layout.js';

test('legacy ratio migrates without coupling presentation preferences', () => {
  const dock = normalizeWorkbenchLayout(null, 0.6);
  const popout = normalizeWorkbenchLayout(null, 0.6);
  dock.verticalRatio = 0.7;
  assert.equal(popout.verticalRatio, 0.6);
  assert.equal(popout.horizontalRatio, 0.4);
  assert.equal(popout.mode, 'auto');
  assert.deepEqual(
    normalizeWorkbenchLayout({ mode: 'bad', verticalRatio: NaN, horizontalRatio: 9 }),
    {
      group: 'split',
      active: 'outline',
      mode: 'auto',
      first: 'outline',
      verticalRatio: 0.45,
      horizontalRatio: 0.8,
    },
  );
});

test('automatic axis has hysteresis while manual horizontal preference survives a small viewport', () => {
  const preference = normalizeWorkbenchLayout(null);
  let axis = '';
  for (const [width, expected] of [
    [480, 'vertical'],
    [510, 'vertical'],
    [520, 'horizontal'],
    [510, 'horizontal'],
    [487, 'vertical'],
  ]) {
    axis = resolveWorkbenchLayout(preference, width, 500, axis).axis;
    assert.equal(axis, expected);
  }
  preference.mode = 'horizontal';
  assert.equal(resolveWorkbenchLayout(preference, 340, 500).axis, 'vertical');
  assert.equal(preference.mode, 'horizontal');
  assert.equal(resolveWorkbenchLayout(preference, 488, 500).axis, 'horizontal');
});

test('both orders protect each pane minimum without overwriting requested proportions', () => {
  for (const first of ['outline', 'next']) {
    const p = normalizeWorkbenchLayout({ mode: 'horizontal', first, horizontalRatio: 0.2 });
    for (const width of [488, 510, 624]) {
      const split = resolveWorkbenchLayout(p, width, 500);
      const firstMinimum = first === 'outline' ? 220 : 260;
      const secondMinimum = first === 'outline' ? 260 : 220;
      assert.ok(split.available * split.ratio >= firstMinimum - 0.01);
      assert.ok(split.available * (1 - split.ratio) >= secondMinimum - 0.01);
      assert.equal(p.horizontalRatio, 0.2);
    }
  }
});

test('registering another panel does not implicitly open or generate it', () => {
  const registry = [
    ...workbenchPanels,
    { id: 'future', title: '测试', minWidth: 800, minHeight: 800 },
  ];
  assert.deepEqual(
    activeWorkbenchPanels(registry).map(({ id }) => id),
    ['outline', 'next'],
  );
  assert.equal(
    resolveWorkbenchLayout(normalizeWorkbenchLayout(null), 600, 500, '', registry).axis,
    'horizontal',
  );
});

test('arrangement commands preserve group order and ratios while rejecting impossible drops', () => {
  const initial = normalizeWorkbenchLayout(null);
  const tabs = arrangeWorkbench(initial, 'next', 'merge', 340, 500);
  assert.equal(tabs.group, 'tabs');
  assert.equal(tabs.active, 'next');
  assert.equal(initial.group, 'split');
  assert.equal(arrangeWorkbench(tabs, 'outline', 'right', 340, 500), null);
  const moved = arrangeWorkbench(tabs, 'next', 'left', 800, 500);
  assert.equal(moved.group, 'split');
  assert.equal(moved.mode, 'horizontal');
  assert.equal(moved.first, 'next');
  assert.equal(moved.horizontalRatio, 0.6);
  assert.equal(arrangeWorkbench(tabs, 'outline', 'bottom', 800, 200), null);
  assert.equal(arrangeWorkbench(tabs, 'unknown', 'merge', 800, 500), null);
  assert.equal(arrangeWorkbench({ ...tabs, mode: 'vertical' }, 'outline', 'split', 800, 200), null);
  assert.equal(arrangeWorkbench(tabs, 'outline', 'split', 800, 200).group, 'split');
});

test('nested split geometry ignores hidden features without deleting their preferences', async () => {
  const { arrangeFeatureLayout, layoutGroups } =
    await import('../ui/surfaces/workspace/layout-tree.js');
  const saved = {
    axis: 'vertical',
    groups: ['outline', 'next', 'board', 'model'].map((id) => ({
      ids: [id],
      active: id,
      weight: 1,
    })),
  };
  const result = arrangeFeatureLayout(saved, 'next', 'right', 500, 500, 'outline', [
    'outline',
    'next',
  ]);
  assert.ok(result);
  assert.deepEqual(
    layoutGroups(result)
      .flatMap((group) => group.ids)
      .sort(),
    ['board', 'model', 'next', 'outline'],
  );
  assert.equal(result.groups[0].axis, 'horizontal');
  assert.equal(
    arrangeFeatureLayout(saved, 'next', 'right', 300, 500, 'outline', ['outline', 'next']),
    null,
  );
});

const featureGroup = (id, weight = 1) => ({ ids: [id], active: id, weight });

test('compaction keeps sibling allocations proportional and persistable without changing feature identity or input', () => {
  const weights = [0.01, 0.02, 1, 30, 50, 60, 100];
  for (const axis of ['vertical', 'horizontal']) {
    const crossAxis = axis === 'vertical' ? 'horizontal' : 'vertical';
    for (const nested of [false, true]) {
      for (const recipient of weights) {
        for (const released of weights) {
          for (const other of weights) {
            const target = featureGroup('outline', nested ? 3 : recipient);
            const receiver = nested
              ? { axis: crossAxis, weight: recipient, groups: [target, featureGroup('terms', 7)] }
              : target;
            const groups = [
              receiver,
              featureGroup('board', released),
              { ...featureGroup('next', other), collapsed: true },
            ];
            if (nested) groups.push(featureGroup('model', 11));
            const split = { axis, groups };
            const before = nested
              ? { axis: crossAxis, groups: [{ ...split, weight: 37 }, featureGroup('sites', 13)] }
              : split;
            const original = structuredClone(before);
            const after = arrangeFeatureLayout(before, 'board', 'merge', 800, 1000, 'outline');
            assert.deepEqual(before, original);
            const siblings = nested ? after.groups[0].groups : after.groups;
            const raw = [recipient + released, other, ...(nested ? [11] : [])];
            const largest = Math.max(...raw);
            const expected = structuredClone(original);
            const expectedGroups = nested ? expected.groups[0].groups : expected.groups;
            expectedGroups.splice(1, 1);
            const merged = nested ? expectedGroups[0].groups[0] : expectedGroups[0];
            merged.ids.push('board');
            merged.active = 'board';
            for (const [index, { weight }] of siblings.entries()) {
              assert.ok(Number.isFinite(weight) && weight >= 0.01 && weight <= 100);
              if (largest <= 100) assert.equal(weight, raw[index]);
              else if (raw[index] * 100 < 0.01 * largest) assert.equal(weight, 0.01);
              else assert.ok(Math.abs(weight * largest - raw[index] * 100) <= 1e-10);
              expectedGroups[index].weight = weight;
            }
            // Check the entire tree, including tab order, active IDs, collapse state and other levels.
            assert.deepEqual(after, expected);
          }
        }
      }
    }
  }
});

test('cross-parent merge preserves the enclosing allocation and compacts its remaining sibling', () => {
  const before = {
    axis: 'vertical',
    groups: [
      {
        axis: 'horizontal',
        weight: 3,
        groups: [featureGroup('outline'), featureGroup('board', 2)],
      },
      featureGroup('next', 2),
    ],
  };
  const after = arrangeFeatureLayout(before, 'board', 'merge', 1000, 1200, 'next');
  assert.deepEqual(after.groups, [
    featureGroup('outline', 3),
    { ids: ['next', 'board'], active: 'board', weight: 2 },
  ]);
});

test('an emptied nested branch transfers its parent allocation to the nearest surviving sibling', () => {
  const before = {
    axis: 'vertical',
    groups: [
      { axis: 'horizontal', weight: 2, groups: [featureGroup('outline')] },
      featureGroup('board'),
      featureGroup('next', 2),
    ],
  };
  const after = arrangeFeatureLayout(before, 'outline', 'merge', 1000, 1200, 'next');
  assert.deepEqual(
    after.groups.map((g) => g.weight),
    [3, 2],
  );
  assert.deepEqual(after.groups[0].ids, ['board']);
});

test('hidden neighboring features keep their preferences but do not absorb visible released space', () => {
  const before = {
    axis: 'vertical',
    groups: ['outline', 'board', 'next', 'model'].map((id) => featureGroup(id)),
  };
  const after = arrangeFeatureLayout(before, 'outline', 'merge', 1000, 1200, 'model', [
    'outline',
    'next',
    'model',
  ]);
  assert.deepEqual(
    after.groups.map((g) => g.weight),
    [1, 2, 1],
  );
  assert.deepEqual(after.groups[0], featureGroup('board'));
  assert.deepEqual(after.groups[2].ids, ['model', 'outline']);
});

test('same-group tab moves keep allocation and splitting still creates two equal children', () => {
  const before = {
    axis: 'vertical',
    groups: [{ ids: ['outline', 'board'], active: 'outline', weight: 7 }],
  };
  const merged = arrangeFeatureLayout(before, 'board', 'merge', 800, 1000, 'outline');
  assert.equal(merged.groups[0].weight, 7);
  assert.equal(merged.groups[0].active, 'board');
  const split = arrangeFeatureLayout(before, 'board', 'right', 800, 1000, 'outline');
  assert.equal(split.axis, 'horizontal');
  assert.deepEqual(
    split.groups.map((g) => g.weight),
    [1, 1],
  );
  assert.deepEqual(
    split.groups.map((g) => g.ids),
    [['outline'], ['board']],
  );
});

test('moving the last visible tab releases its budget while preserving a closed tab slot', () => {
  const before = {
    axis: 'vertical',
    groups: [
      { ids: ['outline', 'board'], active: 'outline', weight: 1 },
      featureGroup('next'),
      featureGroup('model'),
    ],
  };
  const after = arrangeFeatureLayout(before, 'outline', 'merge', 1000, 1200, 'next', [
    'outline',
    'next',
    'model',
  ]);
  assert.deepEqual(after.groups[0], featureGroup('board'));
  assert.deepEqual(
    after.groups.map((g) => g.weight),
    [1, 2, 1],
  );
  assert.deepEqual(after.groups[1].ids, ['next', 'outline']);
  assert.equal(after.groups[2].weight, 1);
});

test('a branch becoming hidden releases only its parent budget to visible siblings', () => {
  const before = {
    axis: 'vertical',
    groups: [
      { axis: 'horizontal', weight: 3, groups: [featureGroup('outline'), featureGroup('board')] },
      featureGroup('next', 2),
      featureGroup('model'),
    ],
  };
  const after = arrangeFeatureLayout(before, 'outline', 'merge', 1000, 1200, 'next', [
    'outline',
    'next',
    'model',
  ]);
  assert.deepEqual(after.groups[0], featureGroup('board', 3));
  assert.deepEqual(
    after.groups.map((g) => g.weight),
    [3, 5, 1],
  );
});
