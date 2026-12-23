/* [INPUT]: Isolated host with a real backend, open floating workspace, and toolbar menu.
 * [OUTPUT]: Bounded click latency, exact embedded/native pickup, idle WebView wake, warm identity, six trajectories and one continuing return rim with time left for a visible fade.
 * [POS]: features-e2e only. The native probe samples only the isolated background window's PID.
 * [PROTOCOL]: Keep tests/AGENTS.md in sync. */
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { execFileSync, spawn } from 'node:child_process';
import { emulateMedia } from './browser-motion.mjs';

// Use different inbound and outbound placements. A header cue or an in-place
// fade would pass an owner-only test, but not these WindowServer samples.
export async function checkDesktopMotion(page, { state, choose, wait, probe, directory }) {
  const viewport = page.viewportSize();
  const [primary] = JSON.parse(execFileSync(probe, ['screens'], { encoding: 'utf8' }));
  const metrics = [];
  try {
    await page.setViewportSize({
      width: Math.min(viewport.width, primary.width - 32),
      height: Math.min(viewport.height, primary.height - 32),
    });
    await emulateMedia(page, { reducedMotion: 'no-preference' });
    for (const to of ['overlay', 'sidebar']) {
      const from = to === 'sidebar' ? 'overlay' : 'sidebar';
      await page.locator(`.csw-workbench[data-inline-menu="${from}"]`).waitFor();
      const before = await state();
      const host = await page.evaluateHandle(() => window.__companionFloatingPanel);
      await host.evaluate((panel) => {
        // 在宿主交接的同一个调用栈取值，不能依赖下一帧时工作台仍在页面内。
        const original = panel.panelWindowAnchor;
        window.restorePickup = () => {
          panel.panelWindowAnchor = original;
          delete window.restorePickup;
        };
        panel.panelWindowAnchor = function (...args) {
          const anchor = original.apply(this, args);
          const surface = document.querySelector('.csw-popover');
          const sample = window.departureSample;
          if (sample && surface?.querySelector('[data-handoff="out"]')) {
            const rect = surface.getBoundingClientRect();
            sample.pickup = {
              width: rect.width,
              height: rect.height,
              x: rect.left + screenX + (outerWidth - innerWidth) / 2,
              y: rect.top + screenY + outerHeight - innerHeight - (outerWidth - innerWidth) / 2,
              paused: surface.getAnimations().some((a) => a.playState === 'paused'),
            };
          }
          return anchor;
        };
      });
      await host.dispose();
      await page.locator('[data-window-menu]').click();
      // 让隐藏窗口进入空闲，再与打开菜单即选择对照。计时从菜单项收到 click 开始。
      const dwellMs = from === 'sidebar' ? 4100 : 0;
      if (dwellMs) await page.waitForTimeout(dwellMs);
      const prepared = await state();
      assert.equal(prepared.mainWindow.pid, null);
      assert.equal(prepared.workbenchRevision, before.workbenchRevision);
      assert.equal(prepared.pendingPlacement, null);
      const action = page.locator('[data-window-placement=desktop]');
      await action.evaluate((button) => {
        button.addEventListener(
          'click',
          () => {
            const surface = button.closest('.csw-popover');
            const width = surface.getBoundingClientRect().width;
            const start = performance.now();
            const sample = (window.departureSample = {
              at: performance.timeOrigin + start,
              first: null,
              pickup: null,
            });
            function frame() {
              const rect = surface.getBoundingClientRect();
              if (!surface.querySelector('.csw-workbench[data-handoff=out]')) return;
              if (rect.width < width - 0.1 && sample.first === null)
                sample.first = performance.now() - start;
              requestAnimationFrame(frame);
            }
            requestAnimationFrame(frame);
          },
          { capture: true, once: true },
        );
      });
      await action.click();
      const active = await wait(async () => {
        const f = await state();
        return f.mainWindow.pid && f.mainWindow;
      }, 'desktop promotion');
      assert.ok(active.lease.startsWith('warm-'), 'reuse the single preloaded window');
      const pid = active.pid;
      const sampler = spawn(probe, ['motion', String(pid)], {
        stdio: ['ignore', 'pipe', 'inherit'],
      });
      let data = '';
      sampler.stdout.on('data', (bytes) => {
        data += bytes;
      });
      const frames = () =>
        data
          .split('\n')
          .slice(0, -1)
          .map((line) => JSON.parse(line));
      try {
        await wait(async () => {
          const f = await state();
          const last = frames().at(-1);
          return (
            f.mainPlacement === 'desktop' &&
            !f.pendingPlacement &&
            f.mainWindow.visible &&
            !f.mainWindow.busy &&
            last?.alpha === 1 &&
            Date.now() - last.at > 150
          );
        }, 'one stable desktop arrival');
        const visible = JSON.parse(
          execFileSync(probe, ['windows', String(pid), '--background-only'], { encoding: 'utf8' }),
        );
        assert.equal(visible.filter((w) => w.kCGWindowBounds.Width >= 320).length, 1);
        const sample = await page.evaluate(() => {
          window.restorePickup();
          return window.departureSample;
        });
        const first = JSON.parse(readFileSync(join(directory, 'pickup-' + pid + '.json'), 'utf8'));
        assert.equal(first.before, 1, 'idle host must have Accessory identity');
        assert.equal(
          first.after,
          first.bundled ? 0 : 1,
          'only packaged windows promote to Regular',
        );
        assert.ok(
          sample.first !== null && sample.first <= 100,
          'click to first visible change exceeded 100 ms: ' + sample.first,
        );
        assert.ok(sample.pickup?.paused, 'source must be frozen at pickup');
        if (!frames()[0].reduceMotion) {
          const rect = sample.pickup;
          // WebView 内容外每边 12 pt。系统窗口坐标从屏幕左下角开始。
          for (const [key, expected] of Object.entries({
            width: rect.width + 24,
            height: rect.height + 24,
            x: rect.x - 12,
            y: primary.height - rect.y - rect.height - 12,
          })) {
            assert.ok(
              Math.abs(first[key] - expected) <= 1,
              from + ' first ' + key + ': ' + first[key] + ' vs ' + expected,
            );
          }
        }
        const split = frames().length;
        await page.evaluate(() => {
          const panel = document.querySelector('.csw-panel');
          const landings = [];
          const observer = new MutationObserver((records) => {
            for (const record of records)
              for (const node of record.addedNodes) {
                if (!node.classList?.contains('csw-workbench-landing')) continue;
                const timing = node.getAnimations()[0]?.effect.getTiming();
                landings.push({ duration: timing?.duration, offset: -timing?.delay });
              }
          });
          observer.observe(panel, { childList: true });
          window.returnLandings = () => {
            observer.disconnect();
            delete window.returnLandings;
            return landings;
          };
        });
        await choose(to);
        await wait(async () => {
          const f = await state();
          return (
            f.mainPlacement === to &&
            !f.pendingPlacement &&
            !f.mainWindow.pid &&
            frames().at(-1)?.alpha === 0
          );
        }, 'native window hands back the workbench');
        await page.locator(`.csw-workbench[data-inline-menu="${to}"]`).waitFor();
        const rows = frames();
        const landings = await page.evaluate(() => window.returnLandings());
        const arrival = (await state()).workbenchArrival;
        if (rows[0].reduceMotion) {
          assert.equal(arrival?.landingAt, undefined);
          assert.equal(landings.length, 0);
        } else {
          assert.equal(arrival?.placement, to);
          assert.ok(
            Number.isSafeInteger(arrival?.landingAt),
            'live return must carry its start time',
          );
          assert.equal(landings.length, 1, 'one continued pulse for the whole returned workbench');
          const { duration, offset } = landings[0];
          assert.equal(duration, 560);
          assert.ok(
            offset > 0 && duration - offset >= 200,
            'return must leave a visible fade after handoff',
          );
        }
        for (const [route, samples] of [
          [from + '-desktop', rows.slice(0, split)],
          ['desktop-' + to, rows.slice(split)],
        ]) {
          const path = samples.filter((v) => v.bounds.Width > 0);
          const poses = new Set(
            path.map((v) =>
              JSON.stringify([v.bounds.X, v.bounds.Y, v.bounds.Width, v.bounds.Height]),
            ),
          );
          const reduced = rows[0].reduceMotion;
          if (!reduced) {
            assert.ok(poses.size >= 3, route + ' needs intermediate positions');
            assert.ok(
              path.every((v) => v.alpha === 1),
              route + ' must stay opaque',
            );
          }
          const timing = route.endsWith('-desktop')
            ? {
                dwellMs,
                firstEmbeddedMs: Math.round(sample.first),
                firstNativeSampleMs: Math.round(path[0].at - sample.at),
                pickupWidth: sample.pickup.width,
                firstWidth: first.width,
                warp: first.warp,
              }
            : { landingElapsedMs: landings[0]?.offset };
          metrics.push({ route, positions: poses.size, reduced, ...timing });
        }
      } finally {
        sampler.kill('SIGTERM');
      }
    }
  } finally {
    await page.evaluate(() => {
      window.restorePickup?.();
      delete window.departureSample;
      window.returnLandings?.();
    });
    await emulateMedia(page, { reducedMotion: 'reduce' });
    await page.setViewportSize(viewport);
  }
  return metrics;
}

export async function checkPlacementMotion(page, choose) {
  await emulateMedia(page, { reducedMotion: 'no-preference' });
  await page.evaluate(() => {
    const surface = document.querySelector('.csw-popover');
    const workspace = surface.querySelector('.csw-workbench');
    // Pause only our three animations. The transport and all React mounts run normally.
    const probe = { surface, workspace, frames: [], observer: null };
    probe.observer = new MutationObserver(() => {
      if (!surface.dataset.placementMotion) return;
      const slot = document.querySelector('[data-dock-transfer]');
      probe.frames = [surface, workspace, slot].map((node) =>
        node?.getAnimations().find((a) => a.effect.getTiming().fill === 'both'),
      );
      for (const animation of probe.frames)
        if (animation) {
          animation.pause();
          animation.currentTime = 0;
        }
    });
    probe.observer.observe(surface, {
      attributes: true,
      attributeFilter: ['data-placement-motion'],
    });
    window.placementProbe = probe;
  });
  const sample = async (fraction) =>
    page.evaluate(async (t) => {
      const { frames, workspace, surface } = window.placementProbe;
      if (surface.querySelector('.csw-workbench-landing'))
        throw Error('Embedded moves must not play the desktop landing pulse');
      if (t !== null)
        for (const animation of frames) {
          animation.currentTime = t * animation.effect.getTiming().duration;
        }
      await new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)));
      const bounds = surface.getBoundingClientRect();
      const slot = document.querySelector('[data-palboo-dock]');
      const button = workspace.querySelector('[data-window-menu]').getBoundingClientRect();
      const icon = workspace.querySelector('[data-pane-tab] svg').getBoundingClientRect();
      return {
        x: bounds.x,
        y: bounds.y,
        width: bounds.width,
        height: bounds.height,
        radius: parseFloat(
          getComputedStyle(
            surface.dataset.placementMotion ? surface : surface.querySelector('.csw-glass'),
          ).borderTopLeftRadius,
        ),
        reserved: slot?.getBoundingClientRect().width ?? 0,
        chat: slot?.previousElementSibling?.getBoundingClientRect().width,
        opacity: getComputedStyle(workspace).opacity,
        icon: [icon.width, icon.height],
        right: bounds.right - button.right,
        roots: document.querySelectorAll('[data-companion-stepwise-root]').length,
        single: workspace.isConnected && document.querySelectorAll('.csw-workbench').length === 1,
        durations: t === null ? [] : frames.map((a) => a.effect.getTiming().duration),
      };
    }, fraction);
  const near = (a, b, field) => assert.ok(Math.abs(a - b) < 1, `${field}: ${a} vs ${b}`);
  const continuity = (a, b) => {
    for (const field of ['x', 'y', 'width', 'height', 'radius', 'reserved'])
      near(a[field], b[field], field);
  };
  const ready = async (placement) => {
    await page.waitForFunction((placement) => {
      const p = window.placementProbe;
      return (
        p.surface.dataset.placementMotion === placement &&
        p.frames.length === 3 &&
        p.frames.every((a) => a?.playState === 'paused')
      );
    }, placement);
  };
  const settled = async () =>
    page.waitForFunction(
      () => !document.querySelector('[data-placement-motion],[data-dock-transfer]'),
    );
  try {
    const origin = await sample(null);
    await page.locator('[data-window-menu]').click();
    await page.locator('[data-window-placement="sidebar"]').click();
    await ready('sidebar');
    const start = await sample(0);
    continuity(start, origin);
    assert.deepEqual(start.durations, [240, 240, 240]);
    const middle = await sample(0.33);
    const end = await sample(0.99);
    for (const s of [start, middle, end]) {
      assert.equal(s.roots, 1);
      assert.equal(s.single, true);
      assert.equal(s.opacity, '1');
      near(s.right, 16, 'menu right inset');
      for (const size of s.icon) near(size, 18, 'unscaled icon');
      near(s.chat + s.reserved, start.chat, 'reserved width and host width');
    }
    assert.ok(middle.reserved > 0 && middle.reserved < end.reserved);
    assert.ok(middle.radius > 0 && middle.radius < origin.radius);
    assert.ok(
      Math.abs(middle.height - end.height) > 1 && Math.abs(middle.height - start.height) > 1,
    );
    await sample(0.33);
    await choose('overlay');
    await ready('overlay');
    const reverse = await sample(0);
    continuity(reverse, middle);
    assert.ok(reverse.durations.every((ms) => ms > 0 && ms < 240));
    const returnFrame = await sample(0.2);
    await choose('sidebar');
    await ready('sidebar');
    const again = await sample(0);
    continuity(again, returnFrame);
    near(
      again.durations[0],
      240 * (1 - returnFrame.reserved / end.reserved),
      'second reversal distance',
    );
    await page.evaluate(() => window.placementProbe.frames.forEach((a) => a.finish()));
    await settled();
    await choose('overlay');
    await ready('overlay');
    await sample(0.4);
    await page.evaluate(() => window.dispatchEvent(new Event('resize')));
    await settled();
    continuity(await sample(null), origin);
    assert.equal(await page.locator('[data-palboo-dock]').count(), 0);
    await choose('sidebar');
    await ready('sidebar');
    await sample(0.25);
    await page.emulateMedia({ reducedMotion: 'reduce' });
    await settled();
    assert.equal(await page.locator('[data-palboo-dock]').count(), 1);
    assert.equal(await page.locator('[data-window-menu]').isEnabled(), true);
    await choose('overlay');
    await page.locator('.csw-workbench[data-inline-menu="overlay"]').waitFor();
    await checkSplitPlacement(page, choose, { ready, sample, settled });
  } finally {
    await page.evaluate(() => {
      window.placementProbe.observer.disconnect();
      delete window.placementProbe;
    });
    await page.emulateMedia({ reducedMotion: 'reduce' });
  }
}

async function checkSplitPlacement(page, choose, { ready, sample, settled }) {
  const sizes = () =>
    page.evaluate(() =>
      [
        ...document.querySelectorAll(
          '.workspace > div > [data-app-shell-main-content-layout], #motion-peer',
        ),
      ].map((element) => element.getBoundingClientRect().width),
    );
  const original = page.viewportSize();
  await page.setViewportSize({ width: 1900, height: original.height });
  await page.evaluate(() => {
    const main = document.querySelector('.workspace').firstElementChild.firstElementChild;
    main.dataset.appShellMainContentLayout = 'thread-edge-scroll';
    const peer = document.createElement('div');
    peer.id = 'motion-peer';
    peer.dataset.appShellFocusArea = 'right-panel';
    peer.style.cssText = 'width:500px;flex:0 0 auto';
    main.after(peer);
  });
  try {
    // A split host reflows two conversations. Neither should rewrap on
    // intermediate frames, and both must receive their real width on landing.
    await emulateMedia(page, { reducedMotion: 'no-preference' });
    // Let the viewport resize arrive before it can cancel the new move.
    await sample(null);
    const wide = await sizes();
    await choose('sidebar');
    await ready('sidebar');
    const start = await sample(0.2);
    assert.deepEqual(await sizes(), wide);
    const end = await sample(0.8);
    assert.ok(end.reserved > start.reserved);
    assert.deepEqual(await sizes(), wide);
    await page.evaluate(() => window.placementProbe.frames.forEach((a) => a.finish()));
    await settled();
    const docked = await sizes();
    assert.ok(docked.every((w, i) => w < wide[i]));
    const reserved = (await sample(null)).reserved;
    assert.ok(Math.abs(wide[0] + wide[1] - docked[0] - docked[1] - reserved) < 1);
    await choose('overlay');
    await ready('overlay');
    await sample(0.4);
    assert.deepEqual(await sizes(), wide);
    assert.equal(
      await page
        .locator('[data-dock-transfer="out"]')
        .evaluate((slot) => getComputedStyle(slot).pointerEvents),
      'none',
    );
    await page.emulateMedia({ reducedMotion: 'reduce' });
    await settled();
    assert.deepEqual(await sizes(), wide);
    assert.equal(await page.locator('[data-palboo-dock]').count(), 0);

    // On a narrow split an explicit move may open the temporary drawer.
    await page.setViewportSize({ width: 1150, height: original.height });
    const before = await sizes();
    assert.equal(before.length, 2);
    await choose('sidebar');
    await page
      .locator('[data-palboo-dock][data-split-drawer][data-expanded="true"] .csw-workbench')
      .waitFor();
    assert.deepEqual(await sizes(), before);
    assert.equal(await page.locator('[data-placement-motion],[data-dock-transfer]').count(), 0);
  } finally {
    await page.evaluate(() => {
      const peer = document.querySelector('#motion-peer');
      delete peer.previousElementSibling.dataset.appShellMainContentLayout;
      peer.remove();
    });
    await page.setViewportSize(original);
  }
  await page.locator('[data-palboo-dock][data-expanded="true"]:not([data-split-drawer])').waitFor();
}
