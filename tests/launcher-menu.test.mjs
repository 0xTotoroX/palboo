/* [INPUT]: Shared workspace actions and three synthetic placements.
 * [OUTPUT]: Matching status bar and window menu choices, guards and no view or lease disclosure.
 * [POS]: Pure menu contract. Browser and HTTP/CDP tests cover the mounted workbench.
 * [PROTOCOL]: Keep tests/AGENTS.md in sync. */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  workbenchChoices,
  applyWorkbenchChoice,
} from '../ui/surfaces/workspace/workbench-actions.js';
import { setLocale } from '../ui/shared/i18n.js';

test('each location can move directly to either other location without copying a feature or a layout', async () => {
  for (const placement of ['sidebar', 'overlay', 'desktop']) {
    const layout = {
      axis: 'auto',
      groups: [{ ids: ['outline', 'board'], active: 'outline', weight: 1 }],
    };
    const state = {
      mainPlacement: placement,
      layoutPresetsRevision: 6,
      layouts: { [placement]: layout },
      layoutPresets: [
        { id: 'reader', name: '阅读', scope: 'overlay', layout },
        { id: 'notes', name: '笔记', scope: 'sidebar', layout },
      ],
      mainWindow: { lease: 'private lease' },
      features: ['board', 'outline'].map((id) => ({
        id,
        open: true,
        owner: 'private owner',
        desktopSupported: true,
        placement,
        view: { draft: 'private draft' },
      })),
    };
    const requests = [],
      moves = [];
    const context = {
      state,
      layout,
      lease: placement === 'desktop' ? 'private lease' : undefined,
      request: (v) => requests.push(v),
      move: (v) => moves.push(v),
    };
    const groups = workbenchChoices(state, layout);
    assert.deepEqual(
      groups.map((group) => group.kind),
      ['placement', 'builtin', 'custom'],
    );
    assert.deepEqual(
      groups[0].options.filter((o) => o.checked).map((o) => o.id),
      [placement],
    );
    assert.deepEqual(
      groups[1].options.map((o) => o.id),
      ['tabs-top', 'tabs-left', 'two-column'],
    );
    assert.equal(groups[2].options[0].id, placement === 'sidebar' ? 'notes' : 'reader');
    assert.doesNotMatch(JSON.stringify(groups), /private/);
    for (const option of groups[0].options)
      await applyWorkbenchChoice(context, 'placement', option.id);
    assert.deepEqual(
      moves,
      ['overlay', 'sidebar', 'desktop'].filter((p) => p !== placement),
    );
    assert.deepEqual(requests, []);
    await applyWorkbenchChoice(context, 'builtin', 'two-column');
    assert.equal(requests[0].op, 'layout');
    assert.equal(requests[0].layout.groups.length, 2);
    assert.deepEqual(requests[0].expectedLayout, layout);
    await applyWorkbenchChoice(context, 'custom', groups[2].options[0].id);
    assert.equal(requests[1].expectedRevision, 6);
    assert.equal(requests[1].lease, context.lease);
    assert.throws(() => applyWorkbenchChoice(context, 'placement', 'edge'));
    assert.throws(() =>
      applyWorkbenchChoice(context, 'custom', placement === 'sidebar' ? 'reader' : 'notes'),
    );
    state.features.pop();
    assert.throws(() => applyWorkbenchChoice(context, 'builtin', 'two-column'));
    assert.equal(requests.length, 2);
  }
});
test('unavailable desktop stays disabled and empty presets do not add an empty submenu', () => {
  setLocale('en');
  const groups = workbenchChoices({ mainPlacement: 'overlay', features: [] }, null);
  assert.deepEqual(
    groups.map((g) => g.label),
    ['Workspace position', 'System presets'],
  );
  assert.ok(groups[0].options.find((o) => o.id === 'desktop').disabled);
  assert.ok(groups[1].options.every((o) => o.disabled));
});
