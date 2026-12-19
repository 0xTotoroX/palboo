/* [INPUT]: 开发版原生菜单拨盘与合成的已提交模型选择器。
 * [OUTPUT]: 缩放后的贴合与命中、共用外观、英文和速度图标、档位、速度、原生点击、滚动、目标过期和清理检查。
 * [POS]: Chromium 隔离验收，不访问真实聊天。 [PROTOCOL]: 见 tests/AGENTS.md。 */
import assert from 'node:assert/strict';
import { test, before, after } from 'node:test';
import { build } from 'esbuild';
import { chromium } from 'playwright';
import { buildPanel } from '../scripts/build-panel.mjs';

let browser, script;
before(async () => {
  browser = await chromium.launch({
    executablePath: process.env.PALBOO_CHROME_BIN || process.env.CHROME_PATH || undefined,
  });
  const result = await build({
    stdin: {
      contents: `
  import {installModelMenuDial} from './ui/codex/model-menu-dial.js';
  import {setLocale} from './ui/shared/i18n.js';
  setLocale(document.documentElement.lang);
  window.stopDial=installModelMenuDial(()=>true);`,
      resolveDir: process.cwd(),
    },
    bundle: true,
    write: false,
    loader: { '.css': 'text' },
    define: { PALBOO_DEVELOPMENT: 'true' },
  });
  script = result.outputFiles[0].text;
});
after(() => browser?.close());

async function fixture(
  t,
  { left = false, lang = 'en', reducedMotion = 'no-preference', zoom = 1 } = {},
) {
  const p = await browser.newPage({
    viewport: zoom === 1 ? { width: 806, height: 515 } : { width: 2110, height: 740 },
    deviceScaleFactor: zoom === 1 ? 1 : 2,
    reducedMotion,
  });
  t.after(() => p.close());
  p.setDefaultTimeout(2500);
  await p.setContent(`<!doctype html><html lang="${lang}"><style>
 #list {position:absolute;top:70px;left:${left ? 560 : 366}px;width:222px;height:320px;overflow:auto;border-radius:16px;box-shadow:0 0 0 1px gray;background:light-dark(rgba(250,250,250,.9),rgba(25,25,25,.9));backdrop-filter:blur(6px);color:light-dark(#202020,#ededed);color-scheme:${left ? 'dark' : 'light'};}
 [role=menuitemradio]{height:32px}
 </style><button id="trigger" data-selected-reasoning-effort="high" aria-controls="list">Open</button>
 <div role="menu" aria-labelledby="trigger" id="list" data-state="closed" hidden>
 <div data-model-picker-view="advanced"></div></div></html>`);
  await p.evaluate(() => {
    const button = document.querySelector('button'),
      menu = document.querySelector('#list');
    const levels = ['low', 'medium', 'high', 'xhigh', 'max', 'ultra', 'persistent'];
    const models = Array.from({ length: 16 }, (_, i) => ({
      id: 'id' + i,
      label: 'Model ' + i,
      reasoning: levels,
      fast: true,
      ultrafast: true,
    }));
    const picker = (window.picker = {
      models,
      model: 'id0',
      powerSelections: levels
        .filter((k) => k !== 'max')
        .map((reasoningEffort) => ({ model: 'id0', reasoningEffort })),
      serviceTierOptions: [{ value: null }, { value: 'priority' }, { value: 'ultrafast' }],
      onSelectModel() {},
      onCommitPower() {},
    });
    const mount = (node, key, memoizedProps) => {
      const parent = { stateNode: {} };
      parent.stateNode.current = parent;
      node.__reactFiber$test = parent.child = { key, memoizedProps, return: parent };
    };
    mount(button, null, picker);
    window.calls = [];
    window.clicks = 0;
    for (const model of models) {
      const row = document.createElement('div');
      row.role = 'menuitemradio';
      row.tabIndex = -1;
      row.setAttribute('aria-checked', String(model.id === picker.model));
      row.textContent = model.label;
      row.onclick = () => window.clicks++;
      menu.firstElementChild.append(row);
      mount(row, model.id, {});
    }
    button.onclick = () => {
      menu.hidden = false;
      menu.dataset.state = 'open';
      button.setAttribute('aria-expanded', 'true');
    };
    window.token = 'first';
    window.__palbooModelControl = {
      inputTarget: () => ({ trigger: button, token: window.token }),
      snapshot: async () => ({
        target: { id: 'chat' },
        revision: 'opened',
        models,
        status: 'ready',
        current: { model: 'id0', reasoning: 'high', speed: 'standard' },
      }),
      apply: async (request) => {
        window.calls.push(request);
        return { status: 'success' };
      },
    };
  });
  if (zoom !== 1)
    await p.locator('#list').evaluate((menu, z) => {
      Object.assign(menu.style, { zoom: String(z), left: '950px', top: '180px', width: '254px' });
    }, zoom);
  await p.addScriptTag({ content: script });
  const dial = p.locator('[data-palboo-model-dial]'),
    rows = p.locator('[role=menuitemradio]');
  await p.locator('#trigger').click();
  await dial.waitFor();
  const board = dial.locator('section');
  const point = async (i, lane) => {
    const label = await dial.locator('.level').nth(i).boundingBox();
    const rect = await board.boundingBox();
    const x = lane === 0 ? 40 : lane === 1 ? rect.width * 0.64 : rect.width - 12;
    await p.mouse.move(rect.x + (left ? rect.width - x : x), label.y + label.height / 2, {
      steps: 7,
    });
  };
  const down = async (i) => {
    await rows.nth(i).hover();
    await p.mouse.down();
  };
  return { p, dial, board, rows, point, down };
}
test('only development bundles include the native dial', async () => {
  for (const dev of [true, false])
    assert.equal((await buildPanel(undefined, dev)).includes('palbooModelDial'), dev);
});
for (const left of [false, true]) {
  test(
    'native scroll and one gesture for model, effort and speed ' + (left ? 'on left' : 'on right'),
    async (t) => {
      const { p, dial, rows, board, point, down } = await fixture(t, {
        left,
        lang: left ? 'zh-CN' : 'en',
        reducedMotion: left ? 'reduce' : 'no-preference',
      });
      assert.equal(await p.locator('#list > [data-palboo-model-dial]').count(), 1);
      assert.equal(await dial.locator('.level').count(), 7);
      const box = await dial.boundingBox();
      assert.ok(box.x >= 0 && box.x + box.width <= 806);
      assert.ok(await dial.locator('header').evaluate((el) => el.scrollWidth <= el.clientWidth));
      await rows.nth(1).click();
      assert.equal(await p.evaluate(() => clicks), 1);
      await rows.last().scrollIntoViewIfNeeded();
      assert.deepEqual(await dial.boundingBox(), box);
      await down(15);
      await point(2, 1);
      await p.waitForFunction(() =>
        document
          .querySelector('[data-palboo-model-dial]')
          .shadowRoot.querySelector('section')
          .getAttribute('aria-valuetext')
          .match(/Fast/),
      );
      if (!left) await point(6, 2);
      await p.mouse.up();
      await p.waitForFunction(() => window.calls.length);
      assert.deepEqual(await p.evaluate(() => calls), [
        {
          target: { id: 'chat' },
          expectedRevision: 'opened',
          selection: {
            model: 'id15',
            reasoning: left ? 'high' : 'persistent',
            speed: left ? 'fast' : 'ultrafast',
          },
        },
      ]);
      assert.equal(await dial.count(), 0);
      assert.equal(await p.evaluate(() => clicks), 1);
    },
  );
}
test('unavailable grades, wheel to the end, Escape and stale target never write', async (t) => {
  const { p, board, dial, point, down } = await fixture(t);
  await down(0);
  await point(4, 0);
  await p.mouse.up();
  await board.hover();
  for (let i = 0; i < 6; i++) await p.mouse.wheel(0, 70);
  await p.waitForFunction(
    () =>
      document
        .querySelector('[data-palboo-model-dial]')
        .shadowRoot.querySelector('section')
        .getAttribute('aria-valuenow') === '7',
  );
  await down(1);
  await point(2, 2);
  await p.keyboard.press('Escape');
  await p.mouse.up();
  assert.equal(await dial.count(), 0);
  await p.locator('#trigger').click();
  await dial.waitFor();
  await down(1);
  await point(2, 2);
  await p.evaluate(() => (window.token = 'replaced'));
  await p.mouse.up();
  await dial.waitFor({ state: 'detached' });
  assert.deepEqual(await p.evaluate(() => calls), []);
});
test('keyboard commits once and teardown removes listeners and the menu child', async (t) => {
  const { p, dial, rows } = await fixture(t);
  await rows.nth(1).focus();
  await p.keyboard.press('ArrowRight');
  await p.keyboard.press('ArrowDown');
  await p.keyboard.press('Enter');
  await p.waitForFunction(() => window.calls.length);
  assert.deepEqual(await p.evaluate(() => calls.map((c) => c.selection)), [
    { model: 'id1', reasoning: 'xhigh', speed: 'standard' },
  ]);
  await p.locator('#trigger').click();
  await dial.waitFor();
  await p.evaluate(() => stopDial());
  assert.equal(await dial.count(), 0);
  await p.locator('#trigger').click();
  await p.waitForTimeout(200);
  assert.equal(await dial.count(), 0);
});

async function assertAttached(dial, left) {
  const { gap, base, inside, reachable } = await dial.evaluate((el, onLeft) => {
    const m = el.parentElement.getBoundingClientRect(),
      b = el.getBoundingClientRect();
    const last = el.shadowRoot.querySelector('.level:last-of-type').getBoundingClientRect();
    return {
      gap: onLeft ? m.left - b.right : b.left - m.right,
      base: b.bottom - m.bottom,
      inside: b.top >= 0 && b.left >= 0 && b.right <= innerWidth && b.bottom <= innerHeight,
      reachable:
        document.elementFromPoint(last.x + last.width / 2, last.y + last.height / 2) === el,
    };
  }, left);
  assert.ok(gap >= -2 && gap <= 0, 'unexpected seam ' + gap);
  assert.ok(Math.abs(base) < 1, 'bottom drift ' + base);
  assert.ok(inside && reachable, 'the last level must be visible and hit-testable');
}

for (const zoom of [0.8, 1.2, 1.3]) {
  test(
    'zoomed native menu stays attached and hits the displayed grade and speed at ' + zoom,
    async (t) => {
      const { p, dial, down, point } = await fixture(t, { zoom });
      await assertAttached(dial, false);
      await down(2);
      await point(3, 1);
      await p.mouse.up();
      await p.waitForFunction(() => calls.length);
      assert.deepEqual(await p.evaluate(() => calls.map((entry) => entry.selection)), [
        { model: 'id2', reasoning: 'xhigh', speed: 'fast' },
      ]);
    },
  );
}
test('an open dial follows its zoomed portal and cancels an obsolete drag', async (t) => {
  const { p, dial, down, point } = await fixture(t);
  const menu = p.locator('#list');
  await menu.evaluate((el) => {
    el.parentElement.style.zoom = '1.2';
    el.style.transform = 'translate(-4px, 3px)';
  });
  await assertAttached(dial, true);
  await menu.evaluate((el) => (el.style.transform = 'translate(-150px, -15px)'));
  await assertAttached(dial, false);
  await down(0);
  await point(6, 2);
  await menu.evaluate((el) => (el.parentElement.style.zoom = '1'));
  await dial.waitFor({ state: 'detached' });
  await p.mouse.up();
  assert.deepEqual(await p.evaluate(() => calls), []);
});

for (const left of [false, true]) {
  test(
    'joined menu surface with English dial and speed icons ' + (left ? 'on left' : 'on right'),
    async (t) => {
      const { p, dial, point, down, board } = await fixture(t, { left, lang: 'zh-CN' });
      const appearance = await dial.evaluate((host, leftSide) => {
        const menu = host.parentElement,
          d = getComputedStyle(host),
          m = getComputedStyle(menu);
        const out = getComputedStyle(host.shadowRoot.querySelector('output'));
        return {
          sameColors: d.backgroundColor === m.backgroundColor && d.color === m.color,
          join: leftSide
            ? [
                m.borderTopLeftRadius,
                m.borderBottomLeftRadius,
                d.borderTopRightRadius,
                d.borderBottomRightRadius,
              ]
            : [
                m.borderTopRightRadius,
                m.borderBottomRightRadius,
                d.borderTopLeftRadius,
                d.borderBottomLeftRadius,
              ],
          outer: leftSide ? d.borderTopLeftRadius : d.borderTopRightRadius,
          shadows: [m.boxShadow, d.boxShadow],
          footer: out.borderTopWidth,
          top: host.getBoundingClientRect().top - menu.getBoundingClientRect().top,
        };
      }, left);
      assert.deepEqual(appearance, {
        sameColors: true,
        join: Array(4).fill('0px'),
        outer: '16px',
        shadows: ['none', 'none'],
        footer: '0px',
        top: 0,
      });
      assert.equal(await dial.locator('header').innerText(), 'Standard');
      assert.equal(await dial.locator('header [aria-label="Fast"] svg').count(), 1);
      assert.equal(await dial.locator('header [aria-label="Ultra Fast"] svg').count(), 2);
      assert.equal(await dial.locator('.level').nth(2).innerText(), 'High');
      assert.equal(await board.getAttribute('aria-label'), 'Reasoning');
      await down(0);
      await point(2, 2);
      await p.waitForFunction(() =>
        document
          .querySelector('[data-palboo-model-dial]')
          .shadowRoot.querySelector('output [aria-label="Ultra Fast"]'),
      );
      assert.equal(await dial.locator('output [aria-label="Ultra Fast"] svg').count(), 2);
      await p.keyboard.press('Escape');
      await p.mouse.up();
      assert.equal(await dial.count(), 0);
      assert.deepEqual(
        await p.locator('#list').evaluate((el) => {
          const s = getComputedStyle(el);
          return [s.borderRadius, s.backdropFilter];
        }),
        ['16px', 'blur(6px)'],
      );
    },
  );
}
