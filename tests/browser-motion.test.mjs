/* [INPUT]: Isolated Chromium page with a Playwright clock.
 * [OUTPUT]: Pause and elapsed-time properties with a delayed driver.
 * [POS]: Regression for the timing fixtures shared by workbench, Chat and website tests.
 * [PROTOCOL]: Keep tests/AGENTS.md in sync. */
import assert from 'node:assert/strict';
import test from 'node:test';
import { chromium } from 'playwright';
import { pausePageClock } from './browser-motion.mjs';

test('pausing a page clock tolerates driver delay and preserves elapsed time', async (t) => {
  const browser = await chromium.launch();
  t.after(() => browser.close());
  const page = await browser.newPage();
  await page.clock.install();
  const pauseAt = page.clock.pauseAt.bind(page.clock);
  let commandDelay;
  t.mock.method(page.clock, 'pauseAt', async (time) => {
    await page.clock.fastForward(commandDelay);
    return pauseAt(time);
  });
  for (commandDelay of [0, 1, 100, 150, 5001]) {
    await pausePageClock(page);
    const start = await page.evaluate(() => {
      setTimeout(() => (window.firedAt = Date.now()), 100);
      window.firedAt = null;
      return Date.now();
    });
    await page.clock.runFor(99);
    assert.equal(await page.evaluate(() => window.firedAt), null);
    await page.clock.runFor(1);
    assert.equal(await page.evaluate(() => window.firedAt), start + 100);
    await page.clock.resume();
  }
});
