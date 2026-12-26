/* [INPUT]: Actual workspace composition/CSS and synthetic mounted content.
 * [OUTPUT]: Sidebar-only compaction, reversible drag/click motion and retained nodes/readings.
 * [POS]: Isolated browser verification; no real owner, host, configuration or model requests.
 * [PROTOCOL]: Keep tests/AGENTS.md in sync. */
import test from 'node:test';
import assert from 'node:assert/strict';
import { build } from 'esbuild';
import { readFile } from 'node:fs/promises';
import { chromium } from 'playwright';
import { compactRows, transferRows } from '../ui/surfaces/workspace/compact-rows.js';
import { flattenVerticalLayout } from '../ui/surfaces/workspace/layout-tree.js';

test('compact rows never crush a title, including very short containers', () => {
  for (let count = 2; count < 25; count++)
    for (const height of [80, 240, 600, 1800]) {
      const result = compactRows(Array(count).fill(1), height);
      assert.equal(result.length, count);
      assert.ok(
        result.every((row) => (row.collapsed ? row.height === 36 : row.height >= 120 - 1e-8)),
      );
      assert.ok(result.some((row) => !row.collapsed));
    }
  // Enumerate the two neighbors separately from their surroundings. A divider
  // must never borrow from a third pane, even when its own donor is exhausted.
  for (const boundary of [1, 2, 3]) {
    for (const left of [36, 120, 150, 216]) {
      for (const right of [36, 120, 150, 216]) {
        const heights = [150, 150, 150, 150];
        heights.splice(boundary - 1, 2, left, right);
        for (const branch of [-1, boundary - 1, boundary]) {
          if (branch >= 0 && heights[branch] < 180) continue;
          const floors = heights.map((_, i) => (i === branch ? 180 : 0));
          for (const delta of [-342, -84, -32, -1, 0, 1, 32, 84, 342]) {
            for (const snap of [false, true]) {
              const donor = delta < 0 ? boundary - 1 : boundary;
              const recipient = 2 * boundary - 1 - donor;
              const floor = floors[donor] || 36;
              const distance =
                snap && delta && recipient !== branch
                  ? Math.max(Math.abs(delta), 120 - heights[recipient])
                  : Math.abs(delta);
              const proposed = Math.max(floor, heights[donor] - distance);
              const target = snap && donor !== branch && proposed < 120 ? floor : proposed;
              const available = heights[donor] - target;
              const expected = [...heights];
              if (!snap || recipient === branch || heights[recipient] + available >= 120) {
                expected[donor] -= available;
                expected[recipient] += available;
              }
              const input = [...heights];
              const result = transferRows(input, boundary, delta, 36, floors, snap);
              const trace = JSON.stringify({ heights, boundary, branch, delta, snap });
              assert.deepEqual(result, expected, trace);
              assert.deepEqual(input, heights, trace);
            }
          }
        }
      }
    }
  }
  assert.deepEqual(transferRows([200, 160], 1, -100, 36, [180]), [180, 180]);
  assert.deepEqual(compactRows([90, 10], 608), [
    { height: 480, collapsed: false },
    { height: 120, collapsed: false },
  ]);
  assert.deepEqual(compactRows([90, 10], 210, 36, 8, [], [], 0, 1), [
    { height: 36, collapsed: true },
    { height: 166, collapsed: false },
  ]);
  assert.deepEqual(
    compactRows([1, 1, 1, 1, 1, 1], 900, 36, 8, Array(6).fill(true)),
    Array(6).fill({ height: 36, collapsed: true }),
  );
  for (const count of [2, 3, 4, 6]) {
    for (let mask = 0; mask < 2 ** count; mask++) {
      const closed = Array.from({ length: count }, (_, i) => Boolean(mask & (1 << i)));
      for (const branch of [-1, 0, count - 1]) {
        const floors = closed.map((_, i) => (i === branch ? 180 : 0));
        const weights = closed.map((_, i) => i + 1);
        const height = 180 * weights.reduce((sum, weight) => sum + weight, 0) + 8 * (count - 1);
        const rows = compactRows(weights, height, 36, 8, closed, floors);
        for (const [i, row] of rows.entries()) {
          const folded = i !== branch && closed[i];
          const trace = JSON.stringify({ count, mask, branch, i });
          assert.equal(row.collapsed, folded, trace);
          assert.ok(folded ? row.height === 36 : row.height >= (floors[i] || 120), trace);
        }
      }
    }
  }
});

test('nested vertical rows flatten proportionally without merging feature tabs or horizontal splits', () => {
  const row = (id, weight = 1) => ({ ids: [id], active: id, weight });
  const horizontal = { axis: 'horizontal', weight: 1, groups: [row('model'), row('board')] };
  const layout = {
    axis: 'vertical',
    groups: [
      row('outline', 2),
      {
        axis: 'vertical',
        weight: 2,
        groups: [
          row('next'),
          {
            axis: 'vertical',
            weight: 1,
            groups: [row('bots'), { ...row('terms'), collapsed: true }],
          },
        ],
      },
      horizontal,
    ],
  };
  const result = flattenVerticalLayout(layout);
  assert.deepEqual(
    result.groups.map((g) => g.weight),
    [2, 1, 0.5, 0.5, 1],
  );
  assert.equal(result.groups[3].collapsed, true);
  assert.equal(result.groups[4], horizontal);
});

test(
  'nested rows can all fold and reopen across main surfaces without losing reading or double-click focus',
  { timeout: 45000 },
  async () => {
    const script = (
      await build({
        stdin: {
          resolveDir: process.cwd(),
          contents: `
 import {installFeatureLayout} from './ui/surfaces/workspace/layout.js';
 const root=document.querySelector('#workbench');window.saves=[];
 const ids=['outline','next','board','terms'];
 window.items=ids.map(id=>{const node=document.createElement('div');node.style.cssText='height:100%;overflow:auto';node.dataset.readingKey=id;node.innerHTML='<input aria-label="'+id+'草稿" value="保留草稿"><div style="height:1800px">合成正文</div>';return {id,node,active:true}});
 const host=window.items[2].node;host.innerHTML='';const shadow=host.attachShadow({mode:'open'});shadow.innerHTML='<div data-reading-key="board" style="height:100%;overflow:auto"><input value="shadow draft"><div style="height:1800px">shadow content</div></div>';window.shadow=shadow.firstElementChild;
 window.layout={axis:'vertical',groups:ids.map(id=>({ids:[id],active:id,weight:1}))};
 const mount=()=>installFeatureLayout(root,{save:async(surface,value)=>{window.layout=value;window.saves.push(surface)},error:e=>{throw e}});
 window.controller=mount();
 window.show=(surface='sidebar')=>window.controller.update(window.items,surface,window.layout,null,'outline',1);
 window.remount=surface=>{window.controller.destroy();window.controller=mount();window.show(surface)};
 window.show();window.original=window.items[1].node;
 `,
        },
        bundle: true,
        write: false,
      })
    ).outputFiles[0].text;
    const browser = await chromium.launch({ headless: true });
    try {
      const page = await browser.newPage({ viewport: { width: 1000, height: 900 } }),
        errors = [];
      page.on('pageerror', (e) => errors.push(e.message));
      await page.setContent(
        '<div id="workbench" class="csw-workbench" style="width:420px;height:680px;--csw-text:#222;--csw-muted:#777;--csw-accent:#555;--csw-chrome-font:16px"></div>',
      );
      await page.addStyleTag({
        content: await readFile('ui/surfaces/workspace/styles.css', 'utf8'),
      });
      await page.addStyleTag({ content: '*{box-sizing:border-box}input{width:160px}' });
      await page.addScriptTag({ content: script });
      await page.waitForFunction(
        () => document.querySelectorAll('[data-compact="false"]').length === 4,
      );
      await page.evaluate(() => {
        window.original.scrollTop = 240;
        window.shadow.scrollTop = 180;
        window.original.querySelector('input').value = '未保存草稿';
      });
      const handle = page.getByRole('separator').first(),
        b = await handle.boundingBox();
      const panes = page.locator('.csw-workbench-pane');
      const heights = () =>
        panes.evaluateAll((els) => els.map((el) => el.getBoundingClientRect().height));
      const before = await heights();
      const header = await handle.evaluate((el) => Number(el.parentElement.dataset.compactHeader));
      const foldDistance = before[1] - header;
      const assertLocalFold = async () => {
        const [receiver, donor, ...others] = await heights();
        assert.ok(Math.abs(receiver - before[0] - foldDistance) < 0.1);
        assert.equal(donor, header);
        assert.deepEqual(others, before.slice(2));
      };
      const bottom = await page.getByRole('separator').last().boundingBox();
      const bottomX = bottom.x + bottom.width / 2;
      const bottomY = bottom.y + bottom.height / 2;
      await page.mouse.move(bottomX, bottomY);
      await page.mouse.down();
      await page.mouse.move(bottomX, bottomY - (before[2] - header) - 64, { steps: 12 });
      assert.deepEqual((await heights()).slice(0, 2), before.slice(0, 2));
      assert.equal(await panes.nth(2).getAttribute('data-compact'), 'true');
      await page.keyboard.press('Escape');
      await page.mouse.up();
      assert.deepEqual(await heights(), before);
      const x = b.x + b.width / 2;
      const y = b.y + b.height / 2;
      await page.mouse.move(x, y);
      await page.mouse.down();
      await page.mouse.move(x, y + 60, { steps: 8 });
      await assertLocalFold();
      await page.mouse.move(x, y + foldDistance + 64, { steps: 12 });
      assert.equal(await handle.getAttribute('data-merge-side'), 'next');
      assert.deepEqual((await heights()).slice(2), before.slice(2));
      await page.mouse.move(x, y + foldDistance, { steps: 6 });
      await page.mouse.up();
      await assertLocalFold();
      assert.deepEqual(
        await page
          .locator('[data-compact="true"]')
          .evaluateAll((els) => els.map((el) => el.dataset.pane)),
        ['next'],
      );
      for (const id of ['board', 'terms'])
        await page.locator(`[data-pane-tab="${id}"]`).press('Enter');
      assert.equal(
        await page.evaluate(
          () => window.original.isConnected && window.original === window.items[1].node,
        ),
        true,
      );
      assert.equal(await page.evaluate(() => window.original.scrollTop), 240);
      await page.evaluate(() => {
        const old = Element.prototype.animate;
        window.transitions = [];
        Element.prototype.animate = function (...args) {
          const a = old.apply(this, args);
          window.transitions.push(a.effect.getTiming().duration);
          return a;
        };
      });
      await page.getByRole('tab', { name: '下一步建议', exact: true }).click();
      await page.waitForFunction(
        () => document.querySelector('[data-pane="next"]').dataset.compact === 'false',
      );
      await page.evaluate(async () => {
        await Promise.all(
          document
            .querySelector('#workbench')
            .getAnimations({ subtree: true })
            .map((a) => a.finished.catch(() => {})),
        );
      });
      assert.equal(
        await page.evaluate(() => window.original.querySelector('input').value),
        '未保存草稿',
      );
      assert.equal(await page.evaluate(() => window.original.scrollTop), 240);
      assert.ok(await page.evaluate(() => window.transitions.includes(95)));
      // Interrupt the real grid animation before it completes, then select another row.
      await page.evaluate(() => {
        document.querySelector('[data-pane-tab="outline"]').click();
        for (const animation of document
          .querySelector('#workbench')
          .getAnimations({ subtree: true })) {
          animation.pause();
          animation.currentTime = 70;
        }
      });
      const intermediate = await page
        .locator('[data-pane="outline"]')
        .evaluate((el) => el.getBoundingClientRect().height);
      assert.ok(intermediate > 36 && intermediate < 500, 'expansion has an intermediate height');
      await page.evaluate(() => document.querySelector('[data-pane-tab="next"]').click());
      await page.waitForFunction(
        () => document.querySelector('#workbench').getAnimations({ subtree: true }).length === 0,
      );
      assert.equal(await page.evaluate(() => window.original.scrollTop), 240);
      const transitions = await page.evaluate(() => window.transitions);
      assert.ok(transitions.includes(200));
      assert.ok(transitions.includes(42), 'closing text fades before the grid contracts');
      const board = page.getByRole('tab', { name: '任务清单', exact: true });
      await board.focus();
      await board.press('Enter');
      assert.equal(await page.locator('[data-pane="board"]').getAttribute('data-compact'), 'false');
      assert.equal(await page.evaluate(() => window.shadow.scrollTop), 180);
      assert.equal(
        await page.evaluate(() => window.shadow.querySelector('input').value),
        'shadow draft',
      );
      assert.equal(
        await page.evaluate(
          () => document.querySelector('#workbench').getAnimations({ subtree: true }).length,
        ),
        0,
        'keyboard expansion is immediate',
      );
      for (const surface of ['sidebar', 'overlay', 'desktop']) {
        await page.evaluate((surface) => {
          const row = (id) => ({ ids: [id], active: id, weight: 1 });
          window.layout = {
            axis: 'vertical',
            groups: [
              row('outline'),
              {
                axis: 'vertical',
                weight: 3,
                groups: [
                  row('next'),
                  { axis: 'vertical', weight: 2, groups: [row('board'), row('terms')] },
                ],
              },
            ],
          };
          window.show(surface);
        }, surface);
        await page.waitForFunction(
          () => document.querySelectorAll('[data-compact="false"]').length === 4,
        );
        assert.equal(
          await page.locator('.csw-feature-split').count(),
          0,
          'redundant nested rows flatten',
        );
        // Each selected title folds independently, including the final open row.
        for (const id of ['outline', 'next', 'board', 'terms']) {
          await page.locator(`[data-pane-tab="${id}"]`).click();
          await page.waitForFunction(
            // The next pointer target can still move after the compact flag changes.
            (id) =>
              document.querySelector(`[data-pane="${id}"]`).dataset.compact === 'true' &&
              !document.querySelector('#workbench').getAnimations({ subtree: true }).length,
            id,
          );
        }
        assert.equal(await page.locator('[data-compact="true"]').count(), 4);
        assert.equal(
          await page.evaluate(() => window.layout.groups.every((g) => g.collapsed)),
          true,
        );
        const from = await page.locator('[data-pane-tab="terms"]').boundingBox();
        const to = await page.locator('[data-pane="outline"]').boundingBox();
        await page.mouse.move(from.x + from.width / 2, from.y + from.height / 2);
        await page.mouse.down();
        await page.mouse.move(to.x + to.width / 2, to.y + 2, { steps: 12 });
        await page.mouse.up();
        await page.waitForFunction(() => window.layout.groups[0].active === 'terms');
        assert.equal(
          await page.locator('[data-compact="true"]').count(),
          4,
          'folded rows reorder without opening',
        );
        await page.evaluate((surface) => window.remount(surface), surface);
        await page.waitForFunction(
          () => document.querySelectorAll('[data-compact="true"]').length === 4,
        );
        const heights = await page
          .locator('.csw-workbench-pane')
          .evaluateAll((els) => els.map((el) => el.getBoundingClientRect().height));
        assert.ok(
          heights.every((h) => h === 36),
          'all rows pack to complete title bars',
        );
        await page.getByRole('tab', { name: '下一步建议', exact: true }).click();
        await page.waitForFunction(
          () => document.querySelector('[data-pane="next"]').dataset.compact === 'false',
        );
        await page.waitForFunction(
          () => !document.querySelector('#workbench').getAnimations({ subtree: true }).length,
        );
        assert.equal(
          await page.evaluate(() => window.original.querySelector('input').value),
          '未保存草稿',
        );
        const saved = await page.evaluate(() => JSON.stringify(window.layout));
        await page.getByRole('tab', { name: '下一步建议', exact: true }).dblclick();
        assert.equal(await page.locator('#workbench').getAttribute('data-composition'), 'focus');
        await page.keyboard.press('Escape');
        assert.equal(
          await page.evaluate(() => JSON.stringify(window.layout)),
          saved,
          'double click never folds or persists the focused row',
        );
      }
      await page.emulateMedia({ reducedMotion: 'reduce' });
      await page.evaluate(() => window.show('sidebar'));
      await page.getByRole('tab', { name: '回答大纲', exact: true }).click();
      await page.waitForFunction(
        () => document.querySelector('[data-pane="outline"]').dataset.compact === 'false',
      );
      assert.equal(
        await page.evaluate(
          () => document.querySelector('#workbench').getAnimations({ subtree: true }).length,
        ),
        0,
      );
      await page.evaluate(() => {
        window.layout = {
          axis: 'vertical',
          visible: ['outline', 'next'],
          groups: [
            { ids: ['outline'], active: 'outline', weight: 3 },
            { ids: ['next'], active: 'next', weight: 2 },
          ],
        };
        window.remount('sidebar');
        window.saves.length = 0;
      });
      const topTab = page.locator('[data-pane-tab="outline"]');
      const lowerTab = page.locator('[data-pane-tab="next"]');
      const topPane = page.locator('[data-pane="outline"]');
      const lowerPane = page.locator('[data-pane="next"]');
      const workbench = page.locator('#workbench');
      const beforeClick = await heights();
      await topTab.click();
      await page.waitForFunction(
        () => document.querySelector('[data-pane="outline"]').dataset.compact === 'true',
      );
      assert.ok((await heights())[1] > beforeClick[1], 'the lower pane uses the freed space');
      const savedCount = await page.evaluate(() => window.saves.length);
      await topTab.dblclick();
      assert.equal(await workbench.getAttribute('data-composition'), 'focus');
      assert.equal(await lowerPane.isVisible(), false);
      assert.equal(await page.evaluate(() => window.saves.length), savedCount);
      await page.keyboard.press('Escape');
      assert.equal(await topPane.getAttribute('data-compact'), 'true');
      await topTab.click();
      await page.waitForFunction(
        () => document.querySelector('[data-pane="outline"]').dataset.compact === 'false',
      );
      assert.deepEqual(await heights(), beforeClick, 'single click restores the exact split');
      await topTab.click();
      await page.waitForFunction(
        () => document.querySelector('[data-pane="outline"]').dataset.compact === 'true',
      );
      await topTab.evaluate((tab) => {
        tab.dispatchEvent(new MouseEvent('click', { bubbles: true, detail: 2 }));
        tab.dispatchEvent(new MouseEvent('dblclick', { bubbles: true, detail: 2 }));
      });
      await page.waitForFunction(
        () => document.querySelector('[data-pane="outline"]').dataset.compact === 'false',
      );
      assert.equal(await workbench.getAttribute('data-composition'), 'split');
      assert.deepEqual(await heights(), beforeClick, 'a late second click restores the split');
      await topTab.dblclick();
      assert.equal(await workbench.getAttribute('data-composition'), 'focus');
      await topTab.press('Shift+Enter');
      assert.equal(await workbench.getAttribute('data-composition'), 'split');
      assert.deepEqual(await heights(), beforeClick, 'leaving focus restores the split');

      await topTab.press('Enter');
      await lowerTab.press('Enter');
      const folded = await heights();
      assert.deepEqual(folded, [header, header]);
      const bothFoldedHandle = await handle.boundingBox();
      const foldedX = bothFoldedHandle.x + bothFoldedHandle.width / 2;
      const foldedY = bothFoldedHandle.y + bothFoldedHandle.height / 2;
      await page.mouse.move(foldedX, foldedY);
      await page.mouse.down();
      await page.mouse.move(foldedX, foldedY + 16);
      assert.equal(await topPane.getAttribute('data-compact'), 'false');
      assert.equal(await lowerPane.getAttribute('data-compact'), 'true');
      await page.keyboard.press('Escape');
      await page.mouse.up();
      assert.deepEqual(await heights(), folded, 'cancelling the drag restores both folded rows');
      await handle.press('ArrowUp');
      assert.equal(await lowerPane.getAttribute('data-compact'), 'false');
      await topTab.press('Enter');
      assert.deepEqual(await heights(), beforeClick, 'reopening keeps the saved ratio');
      await page.evaluate(() => window.controller.destroy());
      assert.equal(await page.locator('.csw-feature-panes').count(), 0);
      assert.deepEqual(errors, []);
    } finally {
      await browser.close();
    }
  },
);
