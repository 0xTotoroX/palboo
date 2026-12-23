/* [INPUT]: Isolated Playwright pages and actual browser animation/media events.
 * [OUTPUT]: Bounded waits for delivered media changes and completed finite animations, CDP test-media normalization, and deterministic control of an installed page clock.
 * [POS]: Synthetic browser test support; never changes system preferences.
 * [PROTOCOL]: Keep tests/AGENTS.md in sync. */
// Fix the wall clock before pausing timers. A slow driver can take arbitrarily long
// between commands without the requested pause falling into the browser's past.
export async function pausePageClock(page) {
  const wallTime = await page.evaluate(() => Date.now());
  await page.clock.setFixedTime(wallTime);
  await page.clock.pauseAt(wallTime);
  // Date.now() must track every subsequent runFor/fastForward again.
  await page.clock.setSystemTime(wallTime);
}

export async function normalizeTestMedia(
  page,
  { reducedTransparency = 'no-preference', reducedMotion } = {},
) {
  const features = [];
  if (reducedTransparency) {
    features.push({ name: 'prefers-reduced-transparency', value: reducedTransparency });
  }
  if (reducedMotion) {
    features.push({ name: 'prefers-reduced-motion', value: reducedMotion });
  }
  const cdp = await page.context().newCDPSession(page);
  if (features.length > 0) {
    await cdp.send('Emulation.setEmulatedMedia', { features });
  }
  return cdp;
}

export async function emulateMedia(page, options) {
  if (options.reducedMotion) {
    await page.evaluate((value) => {
      const query = matchMedia('(prefers-reduced-motion: reduce)');
      const expected = value === 'reduce';
      window.motionMediaDelivered = query.matches === expected;
      if (!window.motionMediaDelivered)
        query.addEventListener(
          'change',
          () => (window.motionMediaDelivered = query.matches === expected),
          { once: true },
        );
    }, options.reducedMotion);
  }
  await page.emulateMedia(options);
  if (options.reducedMotion)
    await page.waitForFunction(() => window.motionMediaDelivered, null, { timeout: 4000 });
}

export async function finishAnimations(locator) {
  await locator.evaluate(async (node) => {
    let timer;
    try {
      await Promise.race([
        Promise.allSettled(
          node
            .getAnimations({ subtree: true })
            .filter((animation) => Number.isFinite(animation.effect?.getComputedTiming().endTime))
            .map((animation) => animation.finished),
        ),
        new Promise((_, reject) => {
          timer = setTimeout(() => reject(new Error('Animations did not finish')), 4000);
        }),
      ]);
    } finally {
      clearTimeout(timer);
    }
  });
}
