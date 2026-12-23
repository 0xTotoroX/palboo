/* [INPUT]: Real settings preview, host styles, isolated revisioned API and Chromium.
 * [OUTPUT]: Persistence, no-popup modes, startup-only bands, centered placement, language, geometry and playback acceptance.
 * [POS]: Synthetic preview only; never connects to the user's apps or takes screenshots. */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { build } from 'esbuild';
import { chromium } from 'playwright';
import { pausePageClock } from './browser-motion.mjs';
import { createServer } from 'node:http';
import { once } from 'node:events';
import { readFile } from 'node:fs/promises';

// Stop the page clock at the actual rendered state so the caller can inspect it.
// Keep the normal Playwright wait (including its 30s deadline) running throughout.
async function drivePlayback(page, observation, reached) {
  let waiting = true;
  async function advance() {
    for (let elapsed = 0; elapsed < 30_000 && waiting; elapsed += 100) {
      if (await reached()) return;
      await page.clock.runFor(100);
    }
  }
  const results = await Promise.allSettled([
    observation.finally(() => {
      waiting = false;
    }),
    advance(),
  ]);
  for (const result of results) if (result.status === 'rejected') throw result.reason;
}

// This component is mounted inside the advanced lifecycle page boundary.
test(
  'lifecycle preview saves choices, centers legacy placements, and never runs real lifecycle actions',
  { timeout: 90000 },
  async (t) => {
    const bundle = await build({
      stdin: {
        contents: `
    import React from 'react'; import {createRoot} from 'react-dom/client';
    import {LifecyclePreviewSettings} from './ui/settings/lifecycle-preview';
    import {setLocale} from './ui/shared/i18n.js';
    const lang = new URLSearchParams(location.search).get('lang') || 'zh-CN'; setLocale(lang);
    document.documentElement.dataset.settingsTheme = matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light';
    fetch('/api/appearance').then(r=>r.json()).then(value => createRoot(document.getElementById('app')).render(<div data-settings-page="lifecycle"><LifecyclePreviewSettings value={value} live={true}/></div>));
  `,
        resolveDir: process.cwd(),
        loader: 'tsx',
      },
      bundle: true,
      format: 'iife',
      write: false,
      outfile: 'app.js',
      jsx: 'automatic',
    });
    const js = bundle.outputFiles.find((f) => f.path.endsWith('.js')).text;
    const builtHtml = await readFile('target/web/index.html', 'utf8');
    const css = (
      await Promise.all(
        [...builtHtml.matchAll(/<link rel="stylesheet"[^>]*href="([^"]+)"/g)].map(([, href]) =>
          readFile(`target/web${href}`, 'utf8'),
        ),
      )
    ).join('\n');

    let prefs = {
      revision: 2,
      webRevision: 2,
      ui: {},
      detached: false,
      alwaysOnTop: true,
      position: null,
    };
    const writes = [];
    let reject = false;
    const server = createServer(async (req, res) => {
      if (req.url === '/api/appearance') {
        if (req.method === 'POST') {
          const chunks = [];
          for await (const chunk of req) chunks.push(chunk);
          const patch = JSON.parse(Buffer.concat(chunks));
          writes.push(patch);
          if (reject || patch.expectedRevision !== prefs.revision) {
            reject = false;
            res.writeHead(409, { 'Content-Type': 'application/json' });
            res.end(JSON.stringify({ ok: false, message: 'fixture conflict' }));
            return;
          }
          assert.deepEqual(Object.keys(patch).sort(), ['expectedRevision', 'lifecyclePreview']);
          prefs = {
            ...prefs,
            lifecyclePreview: patch.lifecyclePreview,
            revision: prefs.revision + 1,
          };
        }
        res.setHeader('Content-Type', 'application/json');
        res.end(JSON.stringify(prefs));
        return;
      }
      if (req.url === '/app.js') {
        res.setHeader('Content-Type', 'text/javascript');
        res.end(js);
        return;
      }
      if (req.url === '/style.css') {
        res.setHeader('Content-Type', 'text/css');
        res.end(css);
        return;
      }
      if (req.url.startsWith('/api/')) {
        assert.fail(`Unexpected product request ${req.url}`);
      }
      res.setHeader('Content-Type', 'text/html');
      res.end(
        '<html><head><link rel="stylesheet" href="/style.css"><style>body{margin:0;font:16px system-ui;background:var(--buddy-page);color:var(--buddy-text)}#app{padding:16px;max-width:660px;margin:auto}button,select{font:inherit}button{cursor:pointer}button svg{width:18px;height:18px}*{box-sizing:border-box}</style></head><body><main id="app"></main><script src="/app.js"></script></body></html>',
      );
    });
    server.listen(0, '127.0.0.1');
    await once(server, 'listening');
    let browser;
    t.after(async () => {
      try {
        await browser?.close();
      } finally {
        const closed = once(server, 'close');
        server.close();
        server.closeAllConnections();
        await closed;
      }
    });
    browser = await chromium.launch({ headless: true });
    const page = await browser.newPage({ viewport: { width: 800, height: 1100 } });
    const errors = [];
    page.on('pageerror', (e) => errors.push(e.message));
    const url = `http://127.0.0.1:${server.address().port}`;
    await page.clock.install();
    await page.goto(url);
    await page.locator('button[aria-controls="lifecycle-demo"][aria-expanded="true"]').waitFor();
    await page.locator('#lifecycle-display').waitFor();
    const choose = async (id, value) => {
      await page.locator(id).selectOption(value);
      await page.waitForFunction(() => !document.querySelector('#lifecycle-display').disabled);
    };
    assert.equal(await page.locator('.lifecycle-notification header time').count(), 0);
    assert.equal(
      await page.locator('.lifecycle-notification li time').count(),
      await page.locator('.lifecycle-notification li').count(),
    );
    assert.equal(await page.locator('.lifecycle-styles').count(), 0);
    assert.equal(await page.locator('#lifecycle-placement').count(), 0);
    const assertCentered = async () => {
      const { dx, dy } = await page.evaluate(() => {
        const n = document.querySelector('.lifecycle-notification').getBoundingClientRect();
        const s = document.querySelector('.lifecycle-scene').getBoundingClientRect();
        const menu = document.querySelector('.lifecycle-menubar').getBoundingClientRect();
        return {
          dx: (n.left + n.right - s.left - s.right) / 2,
          dy: (n.top + n.bottom - menu.bottom - (s.bottom - 1)) / 2,
        };
      });
      assert(Math.abs(dx) <= 1 && Math.abs(dy) <= 1, `center offset: ${dx}, ${dy}`);
    };
    await assertCentered();
    const checkCompletionColors = async (starting) => {
      const colors = await page.locator('.lifecycle-notification').evaluate((notice) => {
        const color = (selector) => getComputedStyle(notice.querySelector(selector)).color;
        return {
          marks: [...notice.querySelectorAll('li[data-done="true"] .lifecycle-mark')].map(
            (mark) => getComputedStyle(mark).color,
          ),
          label: color('li[data-done="true"] .lifecycle-step-label'),
          duration: color('li[data-done="true"] time'),
          accent: color('.lifecycle-bar'),
        };
      });
      assert(colors.marks.length > 0);
      assert.equal(colors.label, colors.duration);
      assert.notEqual(colors.label, colors.accent);
      for (const mark of colors.marks) assert.equal(mark, starting ? colors.accent : colors.label);
    };
    await checkCompletionColors(true);
    const bands = page.locator('.lifecycle-bands');
    const sampleBands = () =>
      bands.evaluate((canvas) => {
        const context = canvas.getContext('2d');
        return Array.from({ length: 7 }, (_, i) => {
          const x = Math.floor(((canvas.width - 1) * (i + 1)) / 8);
          const y = Math.floor(((canvas.height - 1) * (i + 1)) / 8);
          return [...context.getImageData(x, y, 1, 1).data].slice(0, 3);
        });
      });
    await bands.waitFor();
    const first = await sampleBands();
    await page.clock.runFor(500);
    assert.notDeepEqual(await sampleBands(), first);
    await page.evaluate(() => (document.documentElement.dataset.settingsReducedMotion = 'true'));
    const still = await sampleBands();
    await page.clock.runFor(500);
    assert.deepEqual(await sampleBands(), still);
    await page.evaluate(() => delete document.documentElement.dataset.settingsReducedMotion);
    assert.equal(writes.length, 0);
    assert.equal(
      await page.locator('.lifecycle-notification .lifecycle-bar').getAttribute('data-style'),
      'energy',
    );
    await choose('#lifecycle-material', 'matte');
    assert.equal(prefs.lifecyclePreview.progress, 'energy');
    const header = page.locator('.lifecycle-notification header');
    const savedWrites = writes.length;
    for (const placement of ['menu', 'remember']) {
      prefs.lifecyclePreview = {
        ...prefs.lifecyclePreview,
        placement,
        position: { x: 0, y: 1 },
        screen: 42,
      };
      await page.reload();
      await page.locator('button[aria-controls="lifecycle-demo"][aria-expanded="true"]').waitFor();
      await header.waitFor();
      assert.equal(await page.locator('#lifecycle-material').inputValue(), 'matte');
      await assertCentered();
    }
    const before = await header.boundingBox();
    await page.mouse.move(before.x + 100, before.y + 18);
    await page.mouse.down();
    await page.mouse.move(before.x + 30, before.y + 55);
    await page.mouse.up();
    await assertCentered();
    assert.equal(writes.length, savedWrites);
    await page.evaluate(() => {
      window.cellSamples = [];
      window.cellObserver = new MutationObserver(() =>
        window.cellSamples.push(
          document.querySelectorAll('.lifecycle-notification .lifecycle-bar [data-filled="true"]')
            .length,
        ),
      );
      window.cellObserver.observe(
        document.querySelector('.lifecycle-notification .lifecycle-bar'),
        { attributes: true, subtree: true },
      );
    });
    await page.getByRole('button', { name: '播放启动', exact: true }).click();
    await page.waitForFunction(
      () => document.querySelectorAll('.lifecycle-notification li').length === 2,
    );
    await page.waitForFunction(
      () =>
        document.querySelectorAll('.lifecycle-notification .lifecycle-bar [data-filled="true"]')
          .length === 4,
    );
    const cells = await page.evaluate(() => {
      window.cellObserver.disconnect();
      return window.cellSamples;
    });
    for (const count of [1, 2, 3, 4])
      assert(cells.includes(count), `Missing cell ${count}: ${cells}`);
    assert(
      cells.every((n, i) => i === 0 || n - cells[i - 1] <= 1),
      `Progress jumped: ${cells}`,
    );
    await assertCentered();
    await pausePageClock(page);
    try {
      await page.getByRole('button', { name: '播放退出', exact: true }).click();
      await page.getByText('正在退出 Palboo', { exact: true }).waitFor();
      assert.equal(await bands.count(), 0);
      const finished = () =>
        document.querySelector('.lifecycle-notification strong').textContent ===
        'Palboo 已完全退出';
      await drivePlayback(page, page.waitForFunction(finished), () => page.evaluate(finished));
      await checkCompletionColors(false);
      assert.equal(await page.getByRole('progressbar').getAttribute('aria-valuenow'), '4');
      const notice = page.locator('.lifecycle-notification');
      await drivePlayback(page, notice.waitFor({ state: 'hidden' }), () => notice.isHidden());
    } finally {
      await page.clock.resume();
    }
    await choose('#lifecycle-display', 'menu');
    await page.getByRole('button', { name: '播放启动', exact: true }).click();
    assert.equal(await page.locator('.lifecycle-notification').count(), 0);
    await page.getByRole('button', { name: '展开或收起提示', exact: true }).click();
    await header.waitFor();
    await choose('#lifecycle-display', 'hidden');
    await page.getByRole('button', { name: '模拟卡住', exact: true }).click();
    assert.equal(await page.locator('.lifecycle-notification').count(), 0);
    assert.equal(await page.locator('.lifecycle-menubar button').count(), 0);
    await choose('#lifecycle-display', 'popup');
    await page.getByRole('button', { name: '模拟卡住', exact: true }).click();
    assert.equal(await bands.count(), 0);
    assert.equal(await page.getByRole('progressbar').getAttribute('aria-valuenow'), '2');
    await assertCentered();
    await page.getByRole('button', { name: '收起提示', exact: true }).press('Escape');
    assert.equal(await page.locator('.lifecycle-notification').count(), 0);
    reject = true;
    await choose('#lifecycle-material', 'frosted');
    await page.getByRole('button', { name: '重试保存', exact: true }).waitFor();
    assert.equal(await page.locator('#lifecycle-material').inputValue(), 'frosted');
    await page.getByRole('button', { name: '重试保存', exact: true }).click();
    await page.waitForFunction(() => !document.querySelector('#lifecycle-display').disabled);
    assert.equal(prefs.lifecyclePreview.material, 'frosted');
    for (const lang of ['zh-CN', 'en'])
      for (const width of [375, 800])
        for (const colorScheme of ['light', 'dark']) {
          await page.setViewportSize({ width, height: 1050 });
          await page.emulateMedia({ colorScheme, reducedMotion: 'reduce' });
          await page.goto(`${url}/?lang=${lang}`);
          await page
            .locator('button[aria-controls="lifecycle-demo"][aria-expanded="true"]')
            .waitFor();
          await header.waitFor();
          await page.clock.runFor(16);
          const pixels = await sampleBands();
          await checkCompletionColors(true);
          if (colorScheme === 'dark') {
            // 与原生 checkStartupBands 核对同一条对角线。
            assert.deepEqual(pixels, [
              [105, 31, 33],
              [125, 56, 28],
              [109, 80, 26],
              [53, 80, 33],
              [26, 70, 63],
              [29, 53, 84],
              [56, 35, 71],
            ]);
          } else assert(pixels.every((rgb) => rgb.every((value) => value > 120)));
          await page.clock.runFor(200);
          assert.deepEqual(await sampleBands(), pixels);
          const geometry = await page.evaluate(() => {
            const n = document.querySelector('.lifecycle-notification').getBoundingClientRect(),
              s = document.querySelector('.lifecycle-scene').getBoundingClientRect();
            return {
              inside: n.left >= s.left && n.right <= s.right + 1 && n.bottom <= s.bottom + 1,
              overflow: document.documentElement.scrollWidth > innerWidth,
              offenders: [...document.querySelectorAll('body *')]
                .filter((n) => n.getBoundingClientRect().right > innerWidth + 1)
                .map((n) => [
                  n.tagName,
                  n.className,
                  n.getBoundingClientRect().width,
                  n.getBoundingClientRect().right,
                ]),
              animation: getComputedStyle(document.querySelector('.lifecycle-notification li'))
                .animationName,
            };
          });
          assert(geometry.inside, JSON.stringify({ lang, width, colorScheme, geometry }));
          assert(!geometry.overflow, JSON.stringify({ lang, width, geometry }));
          assert.equal(geometry.animation, 'none');
          assert.equal(await page.locator('.lifecycle-notification header time').count(), 0);
          assert.equal(
            await page.locator('.lifecycle-notification li time').count(),
            await page.locator('.lifecycle-notification li').count(),
          );
        }
    assert.equal(
      await page.getByRole('region', { name: 'Startup and exit feedback', exact: true }).count(),
      1,
    );
    assert.equal(errors.length, 0, errors.join('\n'));
    for (const { lifecyclePreview } of writes)
      assert.deepEqual(Object.keys(lifecyclePreview).sort(), ['display', 'material', 'progress']);
  },
);
