/* [INPUT]: Real shell stylesheet and a synthetic old capsule.
 * [OUTPUT]: No hidden replacement for the retired launcher across host layout changes.
 * [POS]: Synthetic keyboard and geometry coverage only.
 * [PROTOCOL]: Keep tests/AGENTS.md in sync. */
import test from 'node:test';
import assert from 'node:assert/strict';
import { chromium } from 'playwright';
import { readFile } from 'node:fs/promises';
test('the retired embedded capsule never regains a hit target or tab stop when the rail disappears', async (t) => {
  const browser = await chromium.launch({ headless: true });
  t.after(() => browser.close());
  const page = await browser.newPage();
  await page.setContent(`
    <button id="before">Before</button>
    <div data-companion-stepwise-root="true" data-presentation="embedded">
      <div class="csw-popover"><button class="csw-fab">Legacy face</button></div>
    </div>
    <button id="after">After</button>
  `);
  await page.addStyleTag({
    content: await readFile(
      new URL('../ui/surfaces/embedded/shell/styles/layout.css', import.meta.url),
      'utf8',
    ),
  });

  for (const marker of [null, 'capsule', 'rail']) {
    for (const rail of [true, false]) {
      for (const open of [false, true]) {
        for (const morphing of [false, true]) {
          const state = { marker, rail, open, morphing };
          const observed = await page.evaluate(({ marker, rail, open, morphing }) => {
            const shell = document.querySelector('[data-companion-stepwise-root]');
            if (marker) shell.dataset.launcher = marker;
            else delete shell.dataset.launcher;
            document.querySelector('nav')?.remove();
            if (rail) {
              const nav = document.createElement('nav');
              nav.className = 'group/sidebar-rail';
              nav.style.cssText = 'display:flex;flex-direction:column;width:64px;height:180px';
              nav.innerHTML = '<div style="flex:1"></div><button aria-label="Profile"></button>';
              document.body.prepend(nav);
            }
            Object.assign(shell.firstElementChild.dataset, { open, morphing });
            const face = shell.querySelector('.csw-fab');
            document.querySelector('#before').focus();
            return {
              rectangles: face.getClientRects().length,
              pointer: getComputedStyle(face).pointerEvents,
            };
          }, state);
          assert.deepEqual(observed, { rectangles: 0, pointer: 'none' }, JSON.stringify(state));
          assert.equal(await page.locator('[data-palboo-launcher]').count(), 0);
          assert.equal(await page.locator('.csw-popover .csw-fab').isVisible(), false);
          await page.keyboard.press('Tab');
          assert.equal(
            await page.evaluate(() => document.activeElement.id),
            'after',
            JSON.stringify(state),
          );
        }
      }
    }
  }
});
