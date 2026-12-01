/* [INPUT]: Vertical launcher UI in a synthetic browser with no host or native window.
 * [OUTPUT]: Current-location indicator independent of default actions, three-second leave delay/cancellation, action identity, focus and cleanup checks.
 * [POS]: Isolated interaction/render verification; only synthetic screenshots.
 * [PROTOCOL]: Keep tests/AGENTS.md in sync. */
import test from 'node:test';
import assert from 'node:assert/strict';
import { build } from 'esbuild';
import { useFileBrowser } from './file-browser.mjs';
import { mkdir } from 'node:fs/promises';
const getBrowser = useFileBrowser();
const compiled = await build({
  stdin: {
    contents: `import {createLauncherMenu} from './ui/surfaces/embedded/launcher-menu.js';window.options={currentLocation:'inside',defaultAction:'settings',outsideAvailable:true,colors:{text:'#272727','surface-opaque':'#fafafa'},action:async action=>window.actions.push(action)};window.actions=[];window.menu=createLauncherMenu(document.querySelector('#eyes'),()=>window.options);`,
    resolveDir: process.cwd(),
  },
  bundle: true,
  write: false,
});
test('inline expanding menu preserves eyes hit target and has stable hover, keyboard and cleanup', async () => {
  const browser = await getBrowser();
  const page = await browser.newPage({
    viewport: { width: 520, height: 460 },
    reducedMotion: 'reduce',
  });
  try {
    await page.route('http://localhost:12345/**', (route) =>
      route.fulfill({ body: '<html></html>', contentType: 'text/html' }),
    );
    await page.clock.install();
    await page.goto('http://localhost:12345/');
    await page.setContent(
      `<body style="margin:0;background:#f4f4f4;font-family:system-ui"><aside style="width:64px;height:460px;display:flex;flex-direction:column;align-items:center;gap:8px;background:#eee;border-right:1px solid #ddd"><div id="rail-content" style="flex:1;min-height:0"></div><div id="entry" style="display:flex;flex:none;flex-direction:column;align-items:center;gap:8px"><button id="eyes" aria-label="Palboo" style="width:36px;height:36px;flex:none;border:0;border-radius:10px;background:transparent;color:#292929"><svg width="20" height="20" viewBox="0 0 24 24" fill="currentColor"><rect x="5" y="7" width="4" height="10" rx="2"/><rect x="15" y="7" width="4" height="10" rx="2"/></svg></button></div><div style="height:48px;flex:none"></div></aside></body>`,
    );
    await page.addScriptTag({ content: compiled.outputFiles[0].text });
    const eye = page.locator('#eyes'),
      host = page.locator('[data-palboo-launcher-menu]');
    const initialEye = await eye.boundingBox();
    await eye.hover();
    await page.waitForFunction(() =>
      document.querySelector('[data-palboo-launcher-menu]').hasAttribute('data-open'),
    );
    const rect = await eye.boundingBox();
    assert.equal(Math.round(rect.y), Math.round(initialEye.y));
    assert.equal(await host.evaluate((node) => node.parentElement.id), 'entry');
    assert.notEqual(await host.evaluate((node) => getComputedStyle(node).position), 'fixed');
    const menuBox = await host.locator('.menu-shell').boundingBox();
    assert.equal(Math.round(rect.y - menuBox.y - menuBox.height), 4);
    assert.equal(Math.round(menuBox.x + menuBox.width / 2), Math.round(rect.x + rect.width / 2));
    assert.equal(
      await page.evaluate(({ x, y }) => document.elementFromPoint(x, y).closest('button')?.id, {
        x: rect.x + rect.width - 2,
        y: rect.y + rect.height / 2,
      }),
      'eyes',
    );
    await host.getByRole('menuitem', { name: '在桌面打开' }).hover();
    await page.clock.fastForward(220);
    assert.equal(await host.getAttribute('data-open'), '');
    for (const away of [650, 1800, 2600]) {
      await page.mouse.move(300, 100);
      await page.clock.fastForward(away);
      assert.equal(
        await host.getAttribute('data-open'),
        '',
        `menu closed after just ${away} ms away`,
      );
      await host.getByRole('menuitem', { name: '在聊天内打开' }).hover();
      await page.clock.fastForward(3200 - away);
      assert.equal(
        await host.getAttribute('data-open'),
        '',
        'returning cancels that close deadline',
      );
    }
    await page.mouse.move(300, 100);
    await page.clock.fastForward(3100);
    assert.equal(await host.getAttribute('data-open'), null);
    await eye.hover();
    await page.waitForFunction(() =>
      document.querySelector('[data-palboo-launcher-menu]').hasAttribute('data-open'),
    );
    await host.getByRole('menuitem', { name: '在桌面打开' }).hover();
    assert.equal(await host.locator('.glass,.rim,[data-csw-optics]').count(), 0);
    await page.evaluate(() => {
      window.options.switching = true;
      window.menu.update();
    });
    assert.equal(await host.getByRole('menuitem', { name: '在聊天内打开' }).isDisabled(), true);
    assert.equal(await host.getByRole('menuitem', { name: '在桌面打开' }).isDisabled(), true);
    assert.equal(await host.getByRole('menuitem', { name: '打开设置' }).isEnabled(), true);
    await page.evaluate(() => {
      window.options.switching = false;
      window.menu.update();
    });
    assert.equal(await host.getByRole('menuitem', { name: '在桌面打开' }).isEnabled(), true);
    assert.equal(
      await host.evaluate((node) => getComputedStyle(node).backgroundColor),
      'rgba(0, 0, 0, 0)',
    );
    await mkdir('target/reports', { recursive: true });
    await page.screenshot({ path: 'target/reports/launcher-menu-light.png' });
    await page.evaluate(() => {
      window.menu.close();
    });
    await eye.focus();
    await page.keyboard.press('ArrowRight');
    await page.evaluate(() => {
      window.options.appearance = () => ({
        theme: 'dark',
        colors: { text: '#f5f5f5', 'surface-opaque': '#202020', hover: '#ffffff15' },
      });
      document.body.style.background = '#202020';
      document.querySelector('aside').style.background = '#292929';
      window.menu.update();
    });
    assert.equal(await host.getAttribute('data-theme'), 'dark');
    assert.equal(await host.evaluate((node) => getComputedStyle(node).color), 'rgb(245, 245, 245)');
    await page.screenshot({ path: 'target/reports/launcher-menu-dark.png' });

    await host.getByRole('menuitem', { name: '在桌面打开' }).click();
    assert.deepEqual(await page.evaluate(() => window.actions), ['outside']);
    assert.equal(await host.getAttribute('data-open'), null);
    await eye.focus();
    await page.keyboard.press('ArrowRight');
    await page.keyboard.press('ArrowDown');
    await page.keyboard.press('Enter');
    assert.deepEqual(await page.evaluate(() => window.actions), ['outside', 'outside']);
    await eye.focus();
    await page.keyboard.press('ArrowRight');
    await page.keyboard.press('Escape');
    assert.equal(await eye.getAttribute('aria-expanded'), 'false');
    await page.evaluate(() => {
      window.options.outsideAvailable = false;
      window.options.defaultAction = 'settings';
      window.menu.update();
      document.querySelector('aside').style.height = '340px';
    });
    await page.mouse.move(300, 100);
    await eye.hover();
    await page.waitForFunction(() =>
      document.querySelector('[data-palboo-launcher-menu]').hasAttribute('data-open'),
    );
    assert.equal(await host.getAttribute('data-flip-y'), null);
    assert.equal(await host.getByRole('menuitem', { name: '在桌面打开' }).isDisabled(), true);
    for (const item of await host.getByRole('menuitem').all()) {
      const r = await item.boundingBox();
      assert.ok(r.y >= 0 && r.x >= 0 && r.y + r.height <= 460);
    }
    await page.evaluate(() => window.menu.destroy());
    assert.equal(await host.count(), 0);
  } finally {
    await page.close();
  }
});

test('launcher location follows each confirmed handoff independently of the default click action', async () => {
  const browser = await getBrowser();
  const page = await browser.newPage({ reducedMotion: 'reduce' });
  try {
    await page.setContent('<button id="eyes">Palboo</button>');
    await page.addScriptTag({ content: compiled.outputFiles[0].text });
    await page.locator('#eyes').press('ArrowRight');
    const menu = page.locator('[data-palboo-launcher-menu]');
    assert.equal(await menu.getAttribute('data-open'), '');
    await menu.locator('[data-action=outside]').hover();

    const buttons = menu.getByRole('menuitem');
    for (const defaultAction of ['inside', 'outside', 'settings']) {
      for (const location of ['inside', 'outside', 'inside']) {
        const indicators = await buttons.evaluateAll(
          (items, options) => {
            Object.assign(window.options, options);
            window.menu.update();
            return {
              marked: items
                .filter((b) => b.getAttribute('aria-current') === 'true')
                .map((b) => b.dataset.action),
              dots: items
                .filter((b) => getComputedStyle(b, '::after').content !== 'none')
                .map((b) => b.dataset.action),
              settings: items
                .find((b) => b.dataset.action === 'settings')
                .getAttribute('aria-current'),
            };
          },
          { defaultAction, currentLocation: location },
        );
        assert.deepEqual(
          indicators,
          { marked: [location], dots: [location], settings: 'false' },
          `default=${defaultAction}, confirmed=${location}`,
        );
      }
    }
    assert.deepEqual(await page.evaluate(() => window.actions), []);
  } finally {
    await page.close();
  }
});
