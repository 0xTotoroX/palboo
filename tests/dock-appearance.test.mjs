/*
 * [INPUT]: 共享外观模块、Playwright 与合成停靠容器。
 * [OUTPUT]: 场景默认值、独立持久化、胶囊/原生偏好隔离与星星选中表现回归。
 * [POS]: 外观行为测试；不连接真实聊天或模型。
 * [PROTOCOL]: 变更时检查 tests/AGENTS.md。
 */
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { readFileSync } from 'node:fs';
import { build } from 'esbuild';
import { chromium } from 'playwright';

const bundle = await build({
  stdin: {
    contents: `import * as appearance from './ui/surfaces/embedded/shell/panel-appearance.js';
      import {shellState} from './ui/codex/runtime/state.js';
      window.probe = {...appearance, shellState};`,
    resolveDir: new URL('..', import.meta.url).pathname,
  },
  bundle: true,
  write: false,
  format: 'iife',
});

test('dock appearances remember independent choices and leave shared window preferences intact', async () => {
  const browser = await chromium.launch({
    executablePath: process.env.PALBOO_CHROME_BIN || process.env.CHROME_PATH || undefined,
    headless: true,
  });
  try {
    for (const popout of [false, true]) {
      const page = await browser.newPage();
      await page.route('http://fixture.test/**', (route) =>
        route.fulfill({ body: '<html></html>', contentType: 'text/html' }),
      );
      await page.goto('http://fixture.test');
      const mount = async () => {
        await page.evaluate((popout) => {
          if (popout) window.__companionPopout = {};
          document.body.innerHTML =
            '<div id="main"><aside data-palboo-dock><div id="root" data-workbench="true"><div class="csw-popover"><div class="csw-panel"><button data-action="material"><span data-material-value></span></button><button class="csw-control-button csw-liquid-star" data-action="liquid-variant"></button></div></div></div></aside></div><div id="chat" data-palboo-chat-row="true"></div>';
        }, popout);
        await page.evaluate(bundle.outputFiles[0].text);
        await page.evaluate(() => {
          const p = window.probe;
          Object.assign(p.shellState, {
            root: document.querySelector('#root'),
            panel: document.querySelector('.csw-panel'),
            popover: document.querySelector('.csw-popover'),
            layoutMode: 'workbench',
            material: 'frosted',
            liquidVariant: 'regular',
          });
          document.querySelector('.csw-liquid-star').innerHTML = p.iconSvg('star');
          p.applyMaterial({ animate: false });
        });
      };
      await mount();
      const read = () => page.evaluate(() => window.probe.currentAppearance());
      const move = (id) =>
        page.evaluate((id) => {
          document.getElementById(id).append(document.querySelector('[data-palboo-dock]'));
          window.probe.applyMaterial({ animate: false });
        }, id);
      if (popout) {
        assert.deepEqual(await read(), { material: 'frosted', liquidVariant: 'regular' });
        await move('chat');
        assert.deepEqual(await read(), { material: 'frosted', liquidVariant: 'regular' });
      } else {
        assert.deepEqual(await read(), { material: 'native-glass', liquidVariant: 'clear' });
        await page.addStyleTag({
          content: readFileSync(
            new URL('../ui/surfaces/embedded/shell/styles/controls.css', import.meta.url),
            'utf8',
          ),
        });
        await page.addStyleTag({
          content: ':root{--csw-muted:rgb(140,140,140);--csw-text:white;--csw-accent:blue}',
        });
        const star = () =>
          page.locator('.csw-liquid-star').evaluate((n) => ({
            color: getComputedStyle(n).color,
            background: getComputedStyle(n).backgroundColor,
            fill: getComputedStyle(n.querySelector('path')).fill,
            pressed: n.getAttribute('aria-pressed'),
            path: n.querySelector('path').getAttribute('d'),
          }));
        const selected = await star();
        assert.equal(selected.color, 'rgb(140, 140, 140)');
        assert.equal(selected.background, 'rgba(0, 0, 0, 0)');
        assert.equal(selected.fill, selected.color);
        await page.evaluate(() => window.probe.toggleLiquidVariant());
        assert.notEqual(
          (await star()).path,
          selected.path,
          'Regular and Clear must have distinct outlined and filled geometry',
        );
        assert.equal((await star()).pressed, 'false');
        await move('chat');
        assert.deepEqual(await read(), { material: 'matte', liquidVariant: 'regular' });
        await page.evaluate(() => window.probe.writeMaterial('frosted'));
        await move('main');
        assert.deepEqual(await read(), { material: 'native-glass', liquidVariant: 'regular' });
        await move('chat');
        assert.equal((await read()).material, 'frosted');
        await page.reload();
        await mount();
        assert.deepEqual(await read(), { material: 'native-glass', liquidVariant: 'regular' });
        await move('chat');
        assert.equal((await read()).material, 'frosted');
        await page.evaluate(() => {
          window.probe.shellState.root.dataset.workbench = 'false';
        });
        assert.deepEqual(await read(), { material: 'frosted', liquidVariant: 'regular' });
      }
      await page.close();
    }
  } finally {
    await browser.close();
  }
});

test('host background chooses the panel theme before the system fallback', async () => {
  const browser = await chromium.launch({
    executablePath: process.env.PALBOO_CHROME_BIN || process.env.CHROME_PATH || undefined,
    headless: true,
  });
  try {
    const page = await browser.newPage({ colorScheme: 'light' });
    await page.route('http://fixture.test/**', (route) =>
      route.fulfill({
        body: '<html><body style="background:rgb(0,0,0)"></body></html>',
        contentType: 'text/html',
      }),
    );
    await page.goto('http://fixture.test/');
    await page.addScriptTag({ content: bundle.outputFiles[0].text });
    for (const system of ['light', 'dark']) {
      await page.emulateMedia({ colorScheme: system });
      for (const [background, expected] of [
        ['rgb(0,0,0)', 'dark'],
        ['rgb(5,5,5)', 'dark'],
        ['rgb(127,127,127)', 'dark'],
        ['rgb(129,129,129)', 'light'],
        ['rgb(255,255,255)', 'light'],
        ['rgba(0,0,0,.04)', system],
        ['rgba(0,0,0,.06)', 'dark'],
        ['transparent', system],
      ]) {
        const theme = await page.evaluate((background) => {
          document.body.style.backgroundColor = background;
          return window.probe.panelAppearance().theme;
        }, background);
        assert.equal(theme, expected, JSON.stringify({ background, system }));
      }
    }
  } finally {
    await browser.close();
  }
});
