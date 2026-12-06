/* [INPUT]: settings-motion bindMotionInterrupt helper and Playwright page events.
 * [OUTPUT]: Navigation keys cancel WAAPI; ordinary typing does not; reduced-motion still interrupts.
 * [POS]: Browser-only unit of the shared interrupt binder; no configuration I/O.
 * [PROTOCOL]: Keep tests/AGENTS.md in sync. */
import test from 'node:test';
import assert from 'node:assert/strict';
import { build } from 'esbuild';
import { chromium } from 'playwright';

test('bindMotionInterrupt cancels on navigation keys only', async () => {
  const script = (
    await build({
      stdin: {
        resolveDir: process.cwd(),
        contents: `
import {bindMotionInterrupt, isMotionNavigationKey} from './ui/settings/settings-motion.ts';
window.isMotionNavigationKey = isMotionNavigationKey;
const box = document.createElement('div');
box.id = 'target';
document.body.append(box);
window.start = () => {
  window.interrupted = false;
  box.getAnimations().forEach((a) => a.cancel());
  const animation = box.animate(
    [{ opacity: 1 }, { opacity: 0.4 }],
    { duration: 4000, easing: 'linear', fill: 'both' },
  );
  window.stop = bindMotionInterrupt({
    animations: [animation],
    onInterrupt: () => {
      window.interrupted = true;
    },
  });
  return animation.playState;
};
`,
        loader: 'ts',
      },
      bundle: true,
      write: false,
      jsx: 'automatic',
      define: { 'process.env.NODE_ENV': '"production"' },
    })
  ).outputFiles[0].text;

  const browser = await chromium.launch({ headless: true });
  try {
    const page = await browser.newPage();
    page.setDefaultTimeout(4000);
    await page.emulateMedia({ reducedMotion: 'no-preference' });
    await page.setContent('<div id="root"></div>');
    await page.addScriptTag({ content: script });
    assert.equal(await page.evaluate(() => window.isMotionNavigationKey('Tab')), true);
    assert.equal(await page.evaluate(() => window.isMotionNavigationKey('a')), false);

    assert.equal(await page.evaluate(() => window.start()), 'running');
    await page.keyboard.press('a');
    assert.equal(await page.evaluate(() => window.interrupted), false);
    assert.equal(
      await page.evaluate(() => document.getElementById('target').getAnimations().length > 0),
      true,
      'typing leaves page-enter style motion running',
    );

    await page.keyboard.press('ArrowDown');
    assert.equal(await page.evaluate(() => window.interrupted), true);
    assert.equal(
      await page.evaluate(() => document.getElementById('target').getAnimations().length),
      0,
    );

    assert.equal(await page.evaluate(() => window.start()), 'running');
    await page.keyboard.type('hello');
    assert.equal(await page.evaluate(() => window.interrupted), false);
    await page.keyboard.press('Escape');
    assert.equal(await page.evaluate(() => window.interrupted), true);
  } finally {
    await browser.close();
  }
});
