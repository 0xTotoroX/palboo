/* [INPUT]: 已挂载真实功能视图的合成浮层与 Playwright 页面。
 * [OUTPUT]: 悬浮台开合时长、transform/opacity 中间帧、反向、草稿、减少动态效果和销毁回归；可选位移滤镜门控。
 * [POS]: independent-features 的浮层动效验收；不读取真实聊天。
 * [PROTOCOL]: 变更时更新此头部，然后检查 AGENTS.md。 */
import { workspaceAction } from './workbench-actions.mjs';
import assert from 'node:assert/strict';

function sampleFrame(page, target, fraction) {
  return page.evaluate(
    async ({ target, fraction }) => {
      const runtime = window.__companionFloatingPanel;
      runtime.setOpen(target);
      const state = runtime.state;
      const animation = state.morphAnimation;
      window.clearTimeout(state.morphTransition.fallbackTimer);
      animation.pause();
      animation.currentTime = Number(animation.effect.getTiming().duration) * fraction;
      await new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(done)));
      const rect = state.popover.getBoundingClientRect();
      const glass = getComputedStyle(state.glass);
      const panel = getComputedStyle(state.panel);
      return {
        left: rect.left,
        top: rect.top,
        width: rect.width,
        height: rect.height,
        glassWidth: parseFloat(glass.width),
        glassHeight: parseFloat(glass.height),
        fullWidth: state.layout.width,
        fullHeight: state.layout.height,
        panelVisible: panel.visibility === 'visible' && panel.opacity === '1',
        inert: state.panel.inert,
        capsule: getComputedStyle(state.fab).display,
        filter: getComputedStyle(state.popover).filter,
        warp: Number(
          document
            .querySelector('[id^="csw-overlay-warp-"] feDisplacementMap')
            ?.getAttribute('scale') ?? 0,
        ),
        transform: getComputedStyle(state.popover).transform,
        duration: Number(animation.effect.getTiming().duration),
        playState: animation.playState,
      };
    },
    { target, fraction },
  );
}

export async function checkOverlayDestinations(page, mode) {
  await mode(page, false);
  await page.evaluate(() => window.__companionFloatingPanel.setOpen(true));
  const panel = page.locator('.csw-popover');
  assert.equal(await page.locator('[data-palboo-launcher]').count(), 0);
  await page.emulateMedia({ reducedMotion: 'no-preference' });
  for (const [x, y] of [
    [0, 0],
    [120, -160],
    [260, -300],
  ]) {
    await page.locator('nav').evaluate(
      (nav, [x, y]) => {
        nav.style.transform = `translate(${x}px,${y}px)`;
      },
      [x, y],
    );
    const start = await panel.boundingBox();
    const collapsed = {
      x: start.x + start.width * 0.03,
      y: start.y + start.height * 0.03,
      width: start.width * 0.94,
      height: start.height * 0.94,
    };
    for (const fraction of [0.25, 0.5, 0.99]) {
      const closing = await sampleFrame(page, false, fraction);
      assert.equal(closing.inert, true);
      assert.equal(closing.panelVisible, true);
      assert.equal(closing.glassWidth, closing.fullWidth);
      assert.equal(closing.glassHeight, closing.fullHeight);
      const reverse = await sampleFrame(page, true, 0);
      for (const [frameKey, rectKey] of [
        ['left', 'x'],
        ['top', 'y'],
        ['width', 'width'],
        ['height', 'height'],
      ]) {
        const origin = start[rectKey],
          end = collapsed[rectKey];
        const coordinate = closing[frameKey];
        assert.ok(
          coordinate >= Math.min(origin, end) - 1 && coordinate <= Math.max(origin, end) + 1,
        );
        if (fraction === 0.99)
          assert.ok(Math.abs(coordinate - end) < 1, `closing ${frameKey} around center`);
        assert.ok(Math.abs(reverse[frameKey] - coordinate) < 1, `reverse preserves ${frameKey}`);
      }
      await page.evaluate(() => window.__companionFloatingPanel.state.morphAnimation.finish());
      await page.waitForFunction(() => !window.__companionFloatingPanel.state.morphAnimation);
      assert.deepEqual(await panel.boundingBox(), start);
    }
  }
}

export async function checkOverlayMotion(page, configureFeature) {
  const sample = (target, fraction) => sampleFrame(page, target, fraction);
  await page.emulateMedia({ reducedMotion: 'no-preference' });
  // Ensure default path has warp gated off.
  await page.evaluate(() => {
    delete document.documentElement.dataset.overlayWarp;
    delete window.__palbooOverlayWarp;
  });
  const start = await page.locator('.csw-popover').boundingBox();
  const halfway = await sample(false, 0.2);
  assert.equal(halfway.panelVisible, true, 'content stays visible while closing');
  assert.equal(halfway.inert, true, 'moving content cannot receive edits');
  assert.equal(halfway.capsule, 'none');
  assert.equal(halfway.glassWidth, halfway.fullWidth, 'surface never becomes capsule geometry');
  assert.equal(halfway.glassHeight, halfway.fullHeight);
  assert.ok(halfway.width < start.width && halfway.width > 36);
  assert.ok(
    Math.abs(halfway.left + halfway.width / 2 - start.x - start.width / 2) < 1,
    'no horizontal drift without a launcher',
  );
  // Default: transform/opacity only — no SVG displacement filter.
  assert.equal(halfway.filter, 'none', 'default overlay motion uses no displacement filter');
  assert.equal(await page.locator('[id^="csw-overlay-warp-"]').count(), 0);
  assert.ok(
    halfway.transform !== 'none' && halfway.transform.includes('matrix'),
    'default path still scales/translates via transform',
  );
  assert.equal(halfway.duration, 220, 'closing is shorter than opening');
  await page.screenshot({ path: 'target/reports/workbench/overlay-genie-midpoint.png' });
  await page.evaluate(() => {
    document.querySelector('nav').style.transform = 'translateY(-80px)';
  });

  const reverse = await sample(true, 0);
  assert.ok(Math.abs(reverse.width - halfway.width) < 2, 'reverse starts at current visible size');
  assert.ok(
    Math.abs(reverse.left - halfway.left) < 2,
    'reverse starts at current visible position',
  );
  assert.ok(
    Math.abs(reverse.top - halfway.top) < 2,
    'changing host navigation does not jump a reversed flight',
  );
  assert.equal(reverse.filter, 'none', 'interruptible reverse also stays filter-free by default');
  assert.ok(
    reverse.duration > 0 && reverse.duration < 240,
    'a reversal travels only the remaining distance',
  );
  await page.evaluate(() => document.querySelector('nav').style.removeProperty('transform'));
  await page.evaluate(() => window.__companionFloatingPanel.state.morphAnimation.finish());
  await page.waitForFunction(
    () => window.__companionFloatingPanel.state.popover.dataset.morphing === 'false',
  );
  assert.equal(await page.locator('[id^="csw-overlay-warp-"]').count(), 0);
  assert.equal(await page.locator('.csw-popover').evaluate((node) => node.style.filter), '');
  assert.equal(
    await page.getByRole('textbox', { name: '添加待办', exact: true }).inputValue(),
    '尚未保存的标题',
  );

  // Even the legacy warp opt-in cannot create a destination after the launcher is removed.
  await page.evaluate(() => {
    document.documentElement.dataset.overlayWarp = 'true';
  });
  const gated = await sample(false, 0.2);
  assert.equal(gated.filter, 'none');
  assert.equal(gated.warp, 0);
  await page.evaluate(() => window.__companionFloatingPanel.state.morphAnimation.finish());
  await page.waitForFunction(
    () => window.__companionFloatingPanel.state.popover.dataset.morphing === 'false',
  );
  assert.equal(await page.locator('[id^="csw-overlay-warp-"]').count(), 0);
  assert.equal(await page.locator('.csw-popover').evaluate((node) => node.style.filter), '');
  await page.evaluate(() => {
    delete document.documentElement.dataset.overlayWarp;
  });

  await page.evaluate(() => window.__companionFloatingPanel.setOpen(false));
  await page.waitForFunction(
    () => window.__companionFloatingPanel.state.popover.dataset.morphing === 'false',
  );
  assert.equal(await page.locator('.csw-popover').isVisible(), false);
  const opening = await sample(true, 0.2);
  assert.equal(opening.panelVisible, true);
  assert.ok(opening.width > 36 && opening.width < start.width);
  assert.equal(opening.filter, 'none');
  await page.evaluate(() => window.__companionFloatingPanel.state.morphAnimation.finish());
  await page.waitForFunction(
    () => window.__companionFloatingPanel.state.popover.dataset.morphing === 'false',
  );

  await page.emulateMedia({ reducedMotion: 'reduce' });
  await page.evaluate(() => {
    const runtime = window.__companionFloatingPanel;
    runtime.setOpen(false);
    window.workbenchFixture.reducedOverlayAnimated = !!runtime.state.morphAnimation;
    runtime.setOpen(true);
  });
  assert.equal(await page.evaluate(() => window.workbenchFixture.reducedOverlayAnimated), false);
  assert.equal(await page.locator('[id^="csw-overlay-warp-"]').count(), 0);
  await page.emulateMedia({ reducedMotion: 'no-preference' });
  await sample(false, 0.2);
  await configureFeature('board', 'sidebar');
  await page.waitForFunction(() => window.__companionFloatingPanel.state.dockStatus === 'open');
  assert.equal(await page.locator('[id^="csw-overlay-warp-"]').count(), 0);
  assert.equal(
    await page.locator('.csw-popover').evaluate((node) => getComputedStyle(node).transform),
    'none',
  );
  await configureFeature('board', 'overlay');
  await page.waitForFunction(
    () =>
      window.__companionFloatingPanel.state.layoutMode === 'capsule' &&
      !window.workbenchFixture.features.get('board').pending,
  );
  await page.getByRole('textbox', { name: '添加待办', exact: true }).waitFor();

  await sample(false, 0.2);
  const viewport = page.viewportSize();
  await page.setViewportSize({ width: viewport.width - 20, height: viewport.height });
  await page.waitForFunction(() => !window.__companionFloatingPanel.state.morphAnimation);
  assert.equal(await page.locator('[id^="csw-overlay-warp-"]').count(), 0);
  await page.setViewportSize(viewport);
  await page.evaluate(() => window.__companionFloatingPanel.setOpen(true));
  await page.waitForFunction(() => !window.__companionFloatingPanel.state.morphAnimation);

  // 导航暂时消失时只短缩放/淡出，不恢复旧胶囊。
  await page.evaluate(() => {
    window.workbenchFixture.hiddenRail = document.querySelector('nav');
    window.workbenchFixture.hiddenRail.remove();
  });
  await page.waitForFunction(() => !document.querySelector('[data-palboo-launcher]'));
  const missing = await sample(false, 0.2);
  assert.equal(missing.capsule, 'none');
  assert.equal(missing.filter, 'none');
  await page.evaluate(() => {
    window.__companionFloatingPanel.state.morphAnimation.finish();
    document.body.append(window.workbenchFixture.hiddenRail);
  });
  await page.waitForFunction(() => !window.__companionFloatingPanel.state.morphAnimation);
  await workspaceAction(page);
  await page.waitForFunction(() => !window.__companionFloatingPanel.state.morphAnimation);
}
