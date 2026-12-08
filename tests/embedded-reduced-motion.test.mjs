/* [INPUT]: Embedded shell motion CSS via installStyle and Playwright media emulation.
 * [OUTPUT]: prefers-reduced-motion turns off busy/spin infinite animations and shell transitions.
 * [POS]: Browser-only style regression; aligns with launcher-menu / settings reduce policy.
 * [PROTOCOL]: Keep tests/AGENTS.md in sync. */
import test from 'node:test';
import assert from 'node:assert/strict';
import { build } from 'esbuild';
import { chromium } from 'playwright';

test('embedded shell reduces busy spin and shell transitions under prefers-reduced-motion', async () => {
  const script = (
    await build({
      stdin: {
        resolveDir: process.cwd(),
        contents: `
import {installStyle} from './ui/surfaces/embedded/shell/install-styles.js';
installStyle();
document.body.innerHTML = \`
  <div class="csw-popover" data-morphing="false">
    <span class="csw-runtime-dot" data-tone="busy"></span>
    <span class="csw-command-icon" data-busy="true"><svg viewBox="0 0 16 16"><circle cx="8" cy="8" r="6"/></svg></span>
    <div class="csw-glass"></div>
    <div class="csw-head-side"></div>
    <div class="csw-icon"></div>
  </div>\`;
`,
      },
      bundle: true,
      write: false,
      loader: { '.css': 'text' },
      define: { PALBOO_DEVELOPMENT: 'true' },
    })
  ).outputFiles[0].text;

  const browser = await chromium.launch({ headless: true });
  try {
    const page = await browser.newPage();
    page.setDefaultTimeout(4000);
    await page.emulateMedia({ reducedMotion: 'no-preference' });
    await page.setContent('<div id="root"></div>');
    await page.addScriptTag({ content: script });
    const motion = async () =>
      page.evaluate(() => {
        const busy = getComputedStyle(document.querySelector('.csw-runtime-dot'));
        const spin = getComputedStyle(
          document.querySelector('.csw-command-icon[data-busy="true"] svg'),
        );
        const glass = getComputedStyle(document.querySelector('.csw-glass'));
        return {
          busyAnimation: busy.animationName,
          busyDuration: busy.animationDuration,
          spinAnimation: spin.animationName,
          spinDuration: spin.animationDuration,
          glassTransition: glass.transitionProperty,
        };
      });
    const full = await motion();
    assert.ok(
      full.busyAnimation.includes('csw-status-breathe') || full.busyDuration !== '0s',
      'busy animation runs without reduce',
    );
    assert.ok(
      full.spinAnimation.includes('csw-progress-spin') || full.spinDuration !== '0s',
      'spin animation runs without reduce',
    );

    await page.emulateMedia({ reducedMotion: 'reduce' });
    const reduced = await motion();
    assert.equal(reduced.busyAnimation, 'none', 'busy infinite animation disabled');
    assert.equal(reduced.spinAnimation, 'none', 'command spin disabled');
    assert.ok(
      reduced.glassTransition === 'none' ||
        reduced.glassTransition.split(',').every((part) => part.trim() === 'none'),
      'glass transitions disabled under reduce',
    );
  } finally {
    await browser.close();
  }
});
