import { readFileSync } from 'node:fs';
import { installModelControlFixture, records } from './model-control-fixture.mjs';
/* [INPUT]: 开发版原生菜单拨盘与合成的已提交模型选择器。
 * [OUTPUT]: 悬停预览、引导线和感应刻度、单击拨盘、原生简版交接、默认推荐、菜单重建、缩放与命中、档位、速度、滚动、目标过期和清理检查。
 * [POS]: Chromium 隔离验收，不访问真实聊天。 [PROTOCOL]: 见 tests/AGENTS.md。 */
import assert from 'node:assert/strict';
import { test, before, after } from 'node:test';
import { build } from 'esbuild';
import { chromium } from 'playwright';
import { buildPanel } from '../scripts/build-panel.mjs';
import { normalizeTestMedia } from './browser-motion.mjs';

let browser, script;
before(async () => {
  browser = await chromium.launch({
    executablePath: process.env.PALBOO_CHROME_BIN || process.env.CHROME_PATH || undefined,
  });
  const result = await build({
    stdin: {
      contents: `
  import {installModelMenuDial} from './ui/codex/model-menu-dial.js';
  import {installComposerPresets} from './ui/codex/model-composer-presets.js';
  window.installComposerPresets = installComposerPresets;
  import {setLocale} from './ui/shared/i18n.js';
  setLocale(document.documentElement.lang);
  window.stopDial=installModelMenuDial(()=>true,()=>({hiddenReasoningLevels: window.hiddenLevels, showPersistent: window.showPersistent}));`,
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
  { left = false, lang = 'en', reducedMotion = 'no-preference', zoom = 1, speed = 'standard' } = {},
) {
  const p = await browser.newPage({
    viewport: zoom === 1 ? { width: 806, height: 515 } : { width: 2110, height: 740 },
    deviceScaleFactor: zoom === 1 ? 1 : 2,
    reducedMotion,
  });
  t.after(() => p.close());
  p.setDefaultTimeout(2500);
  await p.setContent(`<!doctype html><html lang="${lang}"><style>
 #list, #replacement {position:absolute;top:70px;left:${left ? 560 : 366}px;width:222px;height:320px;overflow:auto;border-radius:16px;box-shadow:0 0 0 1px gray;background:light-dark(rgba(250,250,250,.9),rgba(25,25,25,.9));backdrop-filter:blur(6px);color:light-dark(#202020,#ededed);color-scheme:${left ? 'dark' : 'light'};}
 [role=menuitemradio]{height:32px}
 </style><button id="trigger" data-selected-reasoning-effort="high" aria-controls="list">Open</button>
 <div role="menu" aria-labelledby="trigger" id="list" data-state="closed" hidden>
 <div data-model-picker-view="advanced"></div></div></html>`);
  await p.evaluate((speed) => {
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
      powerSelections: levels.map((reasoningEffort) => ({ model: 'id0', reasoningEffort })),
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
        current: { model: 'id0', reasoning: 'high', speed },
      }),
      apply: async (request) => {
        window.calls.push(request);
        return { status: 'success' };
      },
    };
  }, speed);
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
    const x = lane === 0 ? 40 : rect.width + (lane === 1 ? 12 : 52) * zoom;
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
test('both development and release bundles include the native dial', async () => {
  for (const dev of [true, false])
    assert.equal((await buildPanel(undefined, dev)).includes('palbooModelDial'), true);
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
      assert.equal(await dial.locator('header').count(), 0);
      await rows.nth(1).click();
      assert.equal(await p.evaluate(() => clicks), 1);
      await dial.waitFor({ state: 'detached' });
      await p.locator('#trigger').click();
      await dial.waitFor();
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
      await dial.waitFor();
      assert.equal(await dial.count(), 1);
      assert.equal(await p.evaluate(() => clicks), 1);
    },
  );
}
test('unavailable grades, wheel to the end, Escape and stale target never write', async (t) => {
  const { p, board, dial, point, down } = await fixture(t);
  await p.keyboard.press('Escape');
  await p.evaluate(() => {
    picker.reasoningEffort = 'max';
    picker.powerSelections.find((p) => p.reasoningEffort === 'max').isCurrentOnly = true;
  });
  await p.locator('#trigger').click();
  await dial.waitFor();
  await down(0);
  await point(4, 0);
  await p.mouse.up();
  assert.deepEqual(await p.evaluate(() => calls), []);
  assert.equal(await p.evaluate(() => window.getSelection().toString()), '');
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
  const original = await dial.elementHandle();
  await down(0);
  await point(6, 2);
  await menu.evaluate((el) => (el.parentElement.style.zoom = '1'));
  await p.waitForFunction((el) => !el.isConnected, original);
  await p.mouse.up();
  await dial.waitFor();
  await assertAttached(dial, false);
  assert.equal(await dial.count(), 1);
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
      assert.equal(await dial.locator('header').count(), 0);
      assert.equal(await dial.getAttribute('data-speed-rails'), null);
      assert.equal(await dial.locator('.level').nth(2).innerText(), 'High');
      assert.equal(await board.getAttribute('aria-label'), 'Reasoning');
      await down(0);
      await point(2, 2);
      await p.waitForFunction(() =>
        document
          .querySelector('[data-palboo-model-dial]')
          .shadowRoot.querySelector('.pull .stop.active [aria-label="Ultra Fast"]'),
      );
      assert.equal(
        await dial.locator('.pull .stop.active [aria-label="Ultra Fast"] svg').count(),
        2,
      );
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

const astra62 = { name: 'GPT-6.2-Astra', levels: ['high', 'xhigh', 'max', 'ultra'] };
const astra63 = {
  name: 'GPT-6.3-Astra',
  levels: [...astra62.levels, 'persistent'],
  reasoning: 'max',
  speed: 'fast',
  checkbox: true,
};

async function openSpeedDial(t, preset = {}) {
  const p = await browser.newPage();
  t.after(() => p.close());
  p.setDefaultTimeout(2200);
  await p.route('http://dial.model-host.test/**', (route) =>
    route.fulfill({ body: '<!doctype html><body></body>' }),
  );
  await p.goto('http://dial.model-host.test/c/chat-a');
  await p.evaluate(installModelControlFixture, {
    records,
    options: preset.checkbox
      ? {
          modern: true,
          semanticFastCheckbox: true,
          nestedFastMarker: true,
          fastLabel: '快速',
          standardLabel: '快速',
        }
      : { modern: true, ultraSpeed: true, speedFlyout: true },
  });
  await p.addStyleTag({
    content:
      '[data-fixture-menu]{position:absolute;top:80px;width:240px;height:280px;' +
      (preset.left ? 'right:40px;zoom:1.2' : 'left:40px') +
      '}',
  });
  await p.evaluate((preset) => {
    const {
      name = 'GPT-6.2-Sol',
      levels,
      speed = 'standard',
      reasoning = 'low',
      checkbox,
    } = preset;
    const cfg = host.configs['chat-a'];
    const record = host.records[0];
    record.model = cfg.model = name.toLowerCase();
    record.displayName = name;
    if (levels) record.supportedReasoningEfforts = levels;
    cfg.speed = speed;
    cfg.reasoning = reasoning;
    if (!checkbox) record.serviceTiers.push('ultrafast');
    const trigger = document.querySelector('button');
    trigger.textContent = record.displayName + ' ' + cfg.reasoning;
    trigger.dataset.selectedReasoningEffort = cfg.reasoning;
    trigger.id = 'model-trigger';
    function bind(node, key, props) {
      const root = { stateNode: {} };
      root.stateNode.current = root;
      node.__reactFiber$test = root.child = { return: root, key, memoizedProps: props };
    }
    bind(trigger, null, {
      models: host.records,
      model: cfg.model,
      get reasoningEffort() {
        return cfg.reasoning;
      },
      get selectedServiceTier() {
        return { standard: null, fast: 'priority', ultrafast: 'ultrafast' }[cfg.speed];
      },
      serviceTierOptions: [
        { value: null, iconKind: null },
        { value: 'priority', iconKind: 'fast' },
        ...(checkbox ? [] : [{ value: 'ultrafast', iconKind: 'ultrafast' }]),
      ],
      powerSelections: record.supportedReasoningEfforts.map((reasoningEffort) => ({
        model: cfg.model,
        reasoningEffort,
      })),
      onSelectModel() {},
      onCommitPower() {},
    });
    new MutationObserver(() => {
      const menu = document.getElementById('main-chat-a');
      if (!menu) return;
      menu.setAttribute('aria-labelledby', trigger.id);
      const advanced = menu.querySelector('[data-model-picker-view=advanced]:not([inert])');
      if (!advanced) return;
      for (const row of advanced.querySelectorAll('[role=menuitemradio]')) {
        const model = host.records.find((m) => m.displayName === row.textContent);
        if (model) bind(row, model.model, {});
      }
      // The native lightning indicator combines both accelerated tiers.
      const marker = advanced.querySelector('[data-fast-mode-enabled]');
      if (marker) marker.dataset.fastModeEnabled = String(cfg.speed !== 'standard');
      if (marker) marker.setAttribute('aria-checked', marker.dataset.fastModeEnabled);
    }).observe(document.body, { childList: true, subtree: true });
  }, preset);
  await p.addScriptTag({
    content: readFileSync(new URL('../ui/codex/model.js', import.meta.url), 'utf8'),
  });
  await p.evaluate(() => capability());
  // 先于拨盘的捕获监听注册，只从真实松手后的第一帧开始记录。
  await p.evaluate(() => {
    window.addEventListener(
      'pointerup',
      (event) => {
        if (event.isTrusted) window.sampleDialRelease?.();
      },
      true,
    );
  });
  await p.addScriptTag({ content: script });
  const trigger = p.locator('#model-trigger'),
    dial = p.locator('[data-palboo-model-dial]');
  await trigger.click();
  await dial.waitFor();
  const grab = async (offset = 0) => {
    const r = await dial.locator('.thumb circle').boundingBox();
    const x = r.x + r.width / 2 + offset,
      y = r.y + r.height / 2;
    await p.mouse.move(x, y);
    await p.mouse.down();
    return (dx, dy = 0) => p.mouse.move(x + dx, y + dy, { steps: 8 });
  };
  return { p, dial, trigger, grab };
}

test('Astra effort clicks keep the list and dial visible through the native slider round trip', async (t) => {
  const { p, dial, trigger } = await openSpeedDial(t, astra63);
  const menu = p.locator('#main-chat-a');
  const baseline = [await menu.boundingBox(), await dial.boundingBox()];
  for (const effort of ['Max', 'High', 'Xhigh', 'Ultra']) {
    const tick = await dial.getByText(effort, { exact: true }).boundingBox();
    await p.mouse.move(tick.x + tick.width / 2, tick.y + tick.height / 2);
    await p.mouse.down();
    await p.evaluate(() => {
      window.dialFrames = [];
      function sample() {
        const held = document.querySelector('[data-palboo-features-root="model-dial-hold"]');
        const list = held?.firstElementChild ?? document.querySelector('#main-chat-a');
        const arc =
          held?.lastElementChild ?? document.querySelector('[data-palboo-model-dial]:popover-open');
        const geometry = (node) => {
          if (!node || !node.checkVisibility({ opacityProperty: true, visibilityProperty: true }))
            return null;
          const { x, y, width, height } = node.getBoundingClientRect();
          return { x, y, width, height };
        };
        const tick = arc?.shadowRoot.querySelector('.level.active');
        const ball = arc?.shadowRoot.querySelector('.thumb circle');
        const center = (node) => {
          const rect = node?.getBoundingClientRect();
          return rect && rect.y + rect.height / 2;
        };
        window.dialFrames.push({
          boxes: [geometry(list), geometry(arc)],
          advanced: !!list?.querySelector('[data-model-picker-view="advanced"]:not([inert])'),
          grade: tick?.textContent,
          fast:
            arc?.dataset.speedRails === '1' &&
            !!arc.shadowRoot.querySelector('.track:nth-child(2).active'),
          aligned: Math.abs(center(tick) - center(ball)) < 1,
        });
        window.sampleFrame = requestAnimationFrame(sample);
      }
      window.sampleDialRelease = () => (window.sampleFrame = requestAnimationFrame(sample));
    });
    await p.mouse.up();
    await p.waitForFunction(
      (effort) =>
        window.dialFrames.length >= 2 &&
        host.configs['chat-a'].reasoning === effort &&
        document.querySelector('[data-palboo-model-dial]:popover-open'),
      effort.toLowerCase(),
    );
    const frames = await p.evaluate(() => {
      cancelAnimationFrame(window.sampleFrame);
      delete window.sampleDialRelease;
      return window.dialFrames;
    });
    for (const frame of frames)
      assert.deepEqual(frame, {
        boxes: baseline,
        advanced: true,
        grade: effort,
        fast: true,
        aligned: true,
      });
    assert.equal(
      await trigger.getAttribute('data-selected-reasoning-effort'),
      effort.toLowerCase(),
    );
    assert.equal(await p.locator('[data-palboo-features-root="model-dial-hold"]').count(), 0);
    assert.equal(await p.evaluate(() => document.adoptedStyleSheets.length), 1);
  }
});

test('a pending effort keeps the scrolled list in place and shields the underlying controls', async (t) => {
  const { p, rows, dial } = await fixture(t, { zoom: 1.2 });
  const menu = p.locator('#list');
  await rows.last().scrollIntoViewIfNeeded();
  const scroll = await menu.evaluate((node) => node.scrollTop);
  assert.ok(scroll > 0);
  await p.evaluate(() => {
    window.__palbooModelControl.apply = async (request, menu, signal) => {
      calls.push(request);
      window.signal = signal;
      menu.scrollTop = 0;
      await new Promise((resolve) => (window.complete = resolve));
      return { status: 'success' };
    };
  });
  const tick = await dial.getByText('Max', { exact: true }).boundingBox();
  const click = () => p.mouse.click(tick.x + tick.width / 2, tick.y + tick.height / 2);
  await click();
  await p.waitForFunction(() => !!window.complete);
  const held = p.locator('[data-palboo-features-root="model-dial-hold"]');
  assert.equal(await held.evaluate((node) => node.firstElementChild.scrollTop), scroll);
  await click();
  assert.deepEqual(await p.evaluate(() => [signal.aborted, calls.length, clicks]), [false, 1, 0]);
  await p.evaluate(() => window.complete());
  await dial.waitFor();
  assert.equal(await menu.evaluate((node) => node.scrollTop), scroll);
  assert.equal(await held.count(), 0);
});

const speedLabels = { standard: 'Standard', fast: 'Fast', ultrafast: 'Ultra Fast' };

async function railPoint(dial, speed, fraction = 0) {
  const rail = dial.locator('.rail').nth(Object.keys(speedLabels).indexOf(speed));
  return rail.evaluate((el, fraction) => {
    const point = el
      .getPointAtLength(el.getTotalLength() * fraction)
      .matrixTransform(el.getScreenCTM());
    return [point.x, point.y];
  }, fraction);
}

async function checkRails(dial, speed) {
  const active = Object.keys(speedLabels).indexOf(speed);
  const geometry = await dial.evaluate((host) => {
    const root = host.shadowRoot;
    const tracks = [...root.querySelectorAll('.track')];
    const box = host.getBoundingClientRect();
    const ball = root.querySelector('.thumb circle').getBoundingClientRect();
    const center = new DOMPoint(ball.x + ball.width / 2, ball.y + ball.height / 2);
    const target = root.querySelector('.track.active .rail');
    const point = center.matrixTransform(target.getScreenCTM().inverse());
    return {
      shown: tracks.map((node) => getComputedStyle(node).opacity === '1'),
      lane: tracks.findIndex((node) => node.classList.contains('active')),
      aligned: target.isPointInStroke(point),
      inside: ball.left >= box.left && ball.right <= box.right,
      clickable:
        document.elementFromPoint(center.x, center.y) === host &&
        root.elementFromPoint(center.x, center.y) === root.querySelector('section'),
    };
  });
  assert.deepEqual(geometry, {
    shown: [true, active >= 1, active === 2],
    lane: active,
    aligned: true,
    inside: true,
    clickable: true,
  });
  assert.equal(await dial.locator('output .speed-glyph svg').count(), active);
}

async function releaseAstra(p, dial, effort, speed) {
  const label = 'GPT-6.2-Astra ' + effort + ' ' + speedLabels[speed];
  const board = dial.locator('section');
  await dial.locator('section[aria-valuetext="' + label + '"]').waitFor();
  await p.mouse.up();
  await dial.waitFor();
  assert.equal(await board.getAttribute('aria-valuetext'), label, 'reopened dial');
  await checkRails(dial, speed);
  assert.deepEqual(
    await p.evaluate(async () => (await __palbooModelControl.snapshot(false)).current),
    {
      model: 'gpt-6.2-astra',
      reasoning: effort.toLowerCase(),
      speed,
    },
  );
}

for (const speed of Object.keys(speedLabels)) {
  test(
    '6.2 Astra keeps ' + speed + ' on edge clicks, vertical and curved effort drags',
    async (t) => {
      const { p, dial, grab } = await openSpeedDial(t, { ...astra62, speed, reasoning: 'max' });
      const box = await dial.boundingBox();
      const before = await dial.getAttribute('data-speed-rails');
      const high = await dial.getByText('High', { exact: true }).boundingBox();
      const max = await dial.getByText('Max', { exact: true }).boundingBox();
      const y = high.y + high.height / 2;
      await p.mouse.move(box.x + box.width - 8, y);
      await p.mouse.down();
      assert.equal(await dial.getAttribute('data-speed-rails'), before);
      await releaseAstra(p, dial, 'High', speed);

      const down = await grab();
      await down(0, max.y + max.height / 2 - y);
      await releaseAstra(p, dial, 'Max', speed);

      // Stay a little inside the High tick, then follow the actual arc back down.
      await grab();
      const rail = dial.locator('.track.active .rail');
      const path = await rail.evaluate((node) =>
        Array.from({ length: 9 }, (_, i) => {
          const point = node
            .getPointAtLength((node.getTotalLength() * i) / 12)
            .matrixTransform(node.getScreenCTM());
          return [point.x, point.y];
        }),
      );
      await p.mouse.move(path[0][0] - 14, y, { steps: 8 });
      await releaseAstra(p, dial, 'High', speed);
      await grab();
      for (const [x, y] of path) await p.mouse.move(x, y);
      assert.equal(await dial.getAttribute('data-speed-rails'), before);
      await releaseAstra(p, dial, 'Max', speed);
      assert.deepEqual(await p.evaluate(() => [...new Set(host.changes.map((c) => c.speed))]), [
        speed,
      ]);
    },
  );
}

for (const left of [false, true]) {
  test(
    '6.2 Astra High switches in all six directions in one menu ' +
      (left ? 'on the left at 120%' : 'on the right'),
    async (t) => {
      const { p, dial, grab } = await openSpeedDial(t, { ...astra62, reasoning: 'high', left });
      const rails = dial.locator('.rail');
      const gap = (await rails.nth(1).boundingBox()).x - (await rails.first().boundingBox()).x;
      const scale = left ? -1.2 : 1;
      assert.equal(Math.sign(gap), Math.sign(scale));
      const steps = [
        [gap, 'fast'],
        [gap, 'ultrafast'],
        [-2 * gap, 'standard'],
        [2 * gap, 'ultrafast'],
        [-20 * scale, 'fast'],
        [-20 * scale, 'standard'],
      ];
      for (const [dx, speed] of steps) {
        const move = await grab(-15 * scale);
        await move(dx);
        await releaseAstra(p, dial, 'High', speed);
      }
      assert.deepEqual(
        await p.evaluate(() => host.changes.map((c) => c.speed)),
        steps.map(([, speed]) => speed),
      );
    },
  );
}

for (const left of [false, true]) {
  test(
    'clicking a visible arc switches speed without a drag ' + (left ? 'left' : 'right'),
    async (t) => {
      const { p, dial, grab, trigger } = await openSpeedDial(t, {
        ...astra62,
        left,
        reasoning: 'high',
      });
      const base = await dial.locator('section').boundingBox();
      const rails = dial.locator('.rail');
      const gap = (await rails.nth(1).boundingBox()).x - (await rails.first().boundingBox()).x;
      const tap = async (speed) => {
        const [x, y] = await railPoint(dial, speed);
        await p.mouse.move(x, y);
        await p.mouse.down();
        await releaseAstra(p, dial, 'High', speed);
        assert.deepEqual(await dial.locator('section').boundingBox(), base);
      };
      await checkRails(dial, 'standard');
      const accelerate = async (speed) => {
        const move = await grab();
        await move(speed === 'fast' ? gap : 2 * gap);
        await releaseAstra(p, dial, 'High', speed);
      };
      await accelerate('fast');
      await tap('standard');
      await accelerate('ultrafast');
      await tap('standard');
      await accelerate('ultrafast');
      await p.keyboard.press('Escape');
      await trigger.click();
      await dial.waitFor();
      await checkRails(dial, 'ultrafast');
      await tap('fast');
      await tap('standard');
      assert.deepEqual(await p.evaluate(() => host.changes.map((c) => c.speed)), [
        'fast',
        'standard',
        'ultrafast',
        'standard',
        'ultrafast',
        'fast',
        'standard',
      ]);
    },
  );
}

test('dragging from a model row to the Standard arc overrides the current Fast speed', async (t) => {
  const { p, dial, down } = await fixture(t, { speed: 'fast' });
  await down(1);
  const [x, y] = await railPoint(dial, 'standard');
  await p.mouse.move(x, y, { steps: 8 });
  await p.mouse.up();
  await p.waitForFunction(() => calls.length);
  assert.deepEqual(await p.evaluate(() => calls[0].selection), {
    model: 'id1',
    reasoning: 'low',
    speed: 'standard',
  });
});

test('keyboard previews keep the thumb on the visible speed in a mirrored reduced-motion menu', async (t) => {
  const { p, dial, board } = await fixture(t, { left: true, reducedMotion: 'reduce' });
  await board.focus();
  for (const [key, speed] of [
    ['ArrowLeft', 'fast'],
    ['ArrowLeft', 'ultrafast'],
    ['ArrowRight', 'fast'],
    ['ArrowRight', 'standard'],
  ]) {
    await p.keyboard.press(key);
    await checkRails(dial, speed);
  }
  assert.deepEqual(await p.evaluate(() => calls), []);
});

test('a diagonal drag ending on the Standard arc changes both speed and effort', async (t) => {
  const { p, dial, grab } = await openSpeedDial(t, {
    ...astra62,
    reasoning: 'high',
    speed: 'fast',
  });
  await grab();
  const [x, y] = await railPoint(dial, 'standard', 2 / 3);
  await p.mouse.move(x, y, { steps: 8 });
  await releaseAstra(p, dial, 'Max', 'standard');
});

test('speed headers keep Max and a grade label keeps the current speed', async (t) => {
  const { p, dial } = await openSpeedDial(t, { ...astra62, reasoning: 'high', speed: 'ultrafast' });
  const max = await dial.getByText('Max', { exact: true }).boundingBox();
  await p.mouse.move(max.x + max.width / 2, max.y + max.height / 2);
  await p.mouse.down();
  await releaseAstra(p, dial, 'Max', 'ultrafast');
  for (const speed of ['fast', 'standard']) {
    await dial
      .locator('.stop')
      .nth(speed === 'fast' ? 1 : 0)
      .hover();
    await p.mouse.down();
    await releaseAstra(p, dial, 'Max', speed);
  }
});

test('two-tier Fast checkbox switches back on a direct Standard arc click', async (t) => {
  const { p, dial } = await openSpeedDial(t, astra63);
  await checkRails(dial, 'fast');
  const [x, y] = await railPoint(dial, 'standard', 0.5);
  await p.mouse.click(x, y);
  await dial.waitFor();
  await checkRails(dial, 'standard');
  assert.deepEqual(await p.evaluate(() => host.changes), [
    { id: 'chat-a', model: 'gpt-6.3-astra', reasoning: 'max', speed: 'standard' },
  ]);
});

test('one click opens the dial and 6.2 Sol round-trips all speeds via the official flyout', async (t) => {
  const { p, dial, trigger } = await openSpeedDial(t);
  for (const speed of ['fast', 'ultrafast', 'fast', 'standard']) {
    await dial.waitFor();
    const ball = await dial.locator('.thumb circle').boundingBox();
    const box = await dial.boundingBox();
    const x = ball.x + ball.width / 2,
      y = ball.y + ball.height / 2;
    await p.mouse.move(x, y);
    await p.mouse.down();
    const returning = (await dial.getAttribute('data-speed-rails')) === '2' || speed === 'standard';
    const end = returning ? x - 65 : box.x + box.width + (speed === 'fast' ? 10 : 70);
    await p.mouse.move(end, y, { steps: 16 });
    await p.mouse.up();
    await p.waitForFunction(
      (speed) =>
        host.configs['chat-a'].speed === speed &&
        document.querySelector('[data-palboo-model-dial]'),
      speed,
    );
    const actual = await p.evaluate(() => window.__palbooModelControl.snapshot(false));
    assert.equal(actual.current.speed, speed);
    assert.equal(await p.locator('.palboo-feedback-content').count(), 0);
  }
  assert.deepEqual(await p.evaluate(() => host.changes.map((c) => c.speed)), [
    'fast',
    'ultrafast',
    'fast',
    'standard',
  ]);
  await p.keyboard.press('Escape');
  await dial.waitFor({ state: 'detached' });
  await trigger.click({ modifiers: ['Alt'] });
  await p.locator('[data-model-picker-view=simple]').waitFor();
  assert.equal(await dial.count(), 0);
});

for (const [description, dx, generation, offset, dy] of [
  ['short inward pull', -20, false],
  ['grab beside the thumb', -35, false, 14],
  ['release at the bottom of the model list', -245, false, 0, 128],
  ['release over the model list', -245, false],
  ['generation ends while open', -65, true],
]) {
  test('Astra Max Fast to Standard: ' + description, async (t) => {
    const { p, dial, trigger, grab } = await openSpeedDial(t, astra63);
    const board = dial.locator('section');
    assert.equal(await board.getAttribute('aria-valuetext'), 'GPT-6.3-Astra Max Fast');
    if (generation) {
      await trigger.evaluate((n) => n.setAttribute('data-streaming', 'true'));
      assert.equal(
        await p.evaluate(async () => (await __palbooModelControl.snapshot(false)).generating),
        true,
      );
    }
    const move = await grab(offset);
    if (generation) await trigger.evaluate((n) => n.removeAttribute('data-streaming'));
    await move(dx, dy);
    await p.waitForFunction(() =>
      document
        .querySelector('[data-palboo-model-dial]')
        .shadowRoot.querySelector('section')
        .getAttribute('aria-valuetext')
        .endsWith('Standard'),
    );
    await p.mouse.up();
    await p.waitForFunction(
      () => host.changes.length > 0 || document.querySelector('.palboo-feedback-content'),
    );
    await dial.waitFor();
    assert.equal(await p.locator('.palboo-feedback-content').count(), 0);
    assert.equal(await board.getAttribute('aria-valuetext'), 'GPT-6.3-Astra Max Standard');
    assert.deepEqual(await p.evaluate(() => host.changes), [
      { id: 'chat-a', model: 'gpt-6.3-astra', reasoning: 'max', speed: 'standard' },
    ]);
    assert.deepEqual(
      await p.evaluate(async () => (await __palbooModelControl.snapshot(false)).current),
      { model: 'gpt-6.3-astra', reasoning: 'max', speed: 'standard' },
    );
  });
}

test('Astra ignores a small wobble, cancels beyond the menu and never applies to a different selection', async (t) => {
  const { p, dial, grab } = await openSpeedDial(t, astra63);
  const move = await grab();
  await move(-6);
  assert.equal(
    await dial.locator('section').getAttribute('aria-valuetext'),
    'GPT-6.3-Astra Max Fast',
  );
  await move(-64);
  const r = await dial.locator('section').boundingBox();
  await p.mouse.move(2, r.y + r.height / 2);
  await p.mouse.up();
  assert.equal(
    await dial.locator('section').getAttribute('aria-valuetext'),
    'GPT-6.3-Astra Max Fast',
  );
  assert.deepEqual(await p.evaluate(() => host.changes), []);
  const pull = await grab();
  await pull(-65);
  await p.evaluate(() => {
    host.configs['chat-a'].speed = 'standard';
  });
  await p.mouse.up();
  await p.waitForTimeout(150);
  assert.deepEqual(await p.evaluate(() => host.changes), []);
  assert.equal(await p.locator('.palboo-feedback-content').count(), 0);
});

test('external effort change during release never applies a stale gesture', async (t) => {
  const { p, dial, grab } = await openSpeedDial(t, astra63);
  const move = await grab();
  await move(-65);
  await p.evaluate(() => {
    host.configs['chat-a'].reasoning = 'ultra';
  });
  await p.mouse.up();
  await p.locator('.palboo-feedback-content').waitFor();
  await dial.waitFor();
  assert.match(await dial.locator('section').getAttribute('aria-valuetext'), /Ultra Fast/);
  assert.deepEqual(await p.evaluate(() => host.changes), []);
  await p.keyboard.press('Escape');
  assert.equal(await p.locator('.palboo-feedback-content').count(), 0);
});

test('one visible effort stays selectable even below the only tick', async (t) => {
  const { p, dial, rows } = await fixture(t);
  const errors = [];
  p.on('pageerror', (e) => errors.push(e.message));
  await p.keyboard.press('Escape');
  await p.evaluate(() => (picker.models[1].reasoning = ['persistent']));
  await p.locator('#trigger').click();
  await dial.waitFor();
  await rows.nth(1).hover();
  await p.mouse.down();
  const r = await dial.locator('section').boundingBox();
  await p.mouse.move(r.x + 50, r.y + r.height - 12, { steps: 6 });
  await p.mouse.up();
  await p.waitForTimeout(150);
  assert.deepEqual(errors, []);
  assert.deepEqual(await p.evaluate(() => calls.map((c) => c.selection)), [
    { model: 'id1', reasoning: 'persistent', speed: 'standard' },
  ]);
});

test('a missing live step never sends slider keys even when the catalog lists it', async (t) => {
  const { p, trigger } = await openSpeedDial(t, astra63);
  await p.keyboard.press('Escape');
  await trigger.evaluate((el) => {
    const picker = el.__reactFiber$test.memoizedProps;
    picker.powerSelections = picker.powerSelections.filter((p) => p.reasoningEffort !== 'xhigh');
    window.sliderKeys = 0;
    window.addEventListener(
      'keydown',
      (e) => {
        if (e.target.closest('[data-reasoning-slider]')) sliderKeys++;
      },
      true,
    );
  });
  const res = await p.evaluate(async () => {
    const api = window.__palbooModelControl;
    const s = await api.snapshot(false);
    return api.apply({
      target: s.target,
      expectedRevision: s.revision,
      selection: { ...s.current, reasoning: 'xhigh' },
    });
  });
  assert.notEqual(res.status, 'success');
  assert.match(res.message, /官方推理档位不可达|requested reasoning level/i);
  assert.deepEqual(await p.evaluate(() => [sliderKeys, host.changes]), [0, []]);
});

test('unknown speed waits; locked current Fast can be left but never silently reset', async (t) => {
  const { p, dial, board } = await fixture(t);
  await p.keyboard.press('Escape');
  await p.evaluate(() => {
    picker.serviceTierOptions[1].isLocked = true;
    window.waiting = true;
    const api = window.__palbooModelControl,
      read = api.snapshot;
    api.snapshot = async () => {
      const s = await read();
      if (waiting) {
        s.current = null;
        s.status = 'waiting';
      } else {
        s.current.speed = 'fast';
      }
      return s;
    };
  });
  await p.locator('#trigger').click();
  await p.waitForTimeout(220);
  assert.equal(await dial.count(), 0);
  await p.evaluate(() => (window.waiting = false));
  await dial.waitFor();
  assert.match(await board.getAttribute('aria-valuetext'), /High Fast/);
  const b = await dial.locator('.thumb circle').boundingBox();
  await p.mouse.move(b.x + b.width / 2, b.y + b.height / 2);
  await p.mouse.down();
  await p.mouse.move(b.x - 25, b.y + b.height / 2, { steps: 5 });
  await p.mouse.up();
  await p.waitForFunction(() => calls.length);
  assert.deepEqual(await p.evaluate(() => calls.map((c) => c.selection)), [
    { model: 'id0', reasoning: 'high', speed: 'standard' },
  ]);
});

test('return to source row after a drag never leaks a native model click', async (t) => {
  const { p, dial, rows, down, point } = await fixture(t);
  await down(2);
  await point(2, 1);
  const r = await rows.nth(2).boundingBox();
  await p.mouse.move(r.x + 20, r.y + 10, { steps: 10 });
  await p.mouse.up();
  await p.waitForTimeout(100);
  assert.deepEqual(await p.evaluate(() => [calls, clicks]), [[], 0]);
  await rows.nth(2).click();
  assert.equal(await p.evaluate(() => clicks), 1);
  await dial.waitFor({ state: 'detached' });
});

for (const kind of ['radio', 'checkbox'])
  test('native ' + kind + ' committing on pointerup receives no duplicate click', async (t) => {
    const { p, dial, grab } = await openSpeedDial(t, astra63);
    await p.evaluate((kind) => {
      window.fastClicks = 0;
      document.addEventListener(
        'click',
        (event) => {
          if (event.target.matches('[role=menuitemcheckbox]')) fastClicks++;
        },
        true,
      );
      document.addEventListener(
        'pointerup',
        (event) => {
          if (event.target.matches('[role=menuitem' + kind + ']')) event.target.click();
        },
        true,
      );
    }, kind);
    const move = await grab();
    await move(-65);
    await p.mouse.up();
    await p.waitForFunction(
      () => host.changes.length > 0 || document.querySelector('.palboo-feedback-content'),
    );
    assert.equal(await p.locator('.palboo-feedback-content').count(), 0);
    await dial.waitFor();
    assert.deepEqual(await p.evaluate(() => [fastClicks, host.changes.map((c) => c.speed)]), [
      1,
      ['standard'],
    ]);
  });

test('inward pull over the list also commits on the mirrored side', async (t) => {
  const { p, dial } = await fixture(t, { left: true, speed: 'fast' });
  const b = await dial.locator('.thumb circle').boundingBox();
  await p.mouse.move(b.x + b.width / 2, b.y + b.height / 2);
  await p.mouse.down();
  await p.mouse.move(600, b.y + b.height / 2, { steps: 8 });
  await p.mouse.up();
  await p.waitForFunction(() => calls.length);
  assert.deepEqual(await p.evaluate(() => calls.map((c) => c.selection)), [
    { model: 'id0', reasoning: 'high', speed: 'standard' },
  ]);
});

async function previewRow(rows, dial, index, model = index) {
  await rows.nth(index).hover();
  await dial.getByText('Model ' + model, { exact: true }).waitFor();
}

for (const left of [false, true]) {
  test(
    'guide follows only the preview row and the moving thumb ' + (left ? 'left' : 'right'),
    async (t) => {
      const { p, dial, board, rows } = await fixture(t, left ? { left } : { zoom: 1.2 });
      const inspect = () =>
        dial.evaluate((host) => {
          const root = host.shadowRoot;
          const path = root.querySelector('.guide path');
          const tip = path
            .getPointAtLength(path.getTotalLength())
            .matrixTransform(path.getScreenCTM());
          const start = path.getPointAtLength(0).matrixTransform(path.getScreenCTM());
          const ball = root.querySelector('.thumb circle').getBoundingClientRect();
          const label = root.querySelector('.level.active').getBoundingClientRect();
          return {
            start: start.y,
            connected: Math.abs(tip.y - ball.top - ball.height / 2) < 1,
            clear: host.dataset.dialSide === 'left' ? tip.x > label.right : tip.x < label.left,
            inert: getComputedStyle(path).pointerEvents === 'none',
            hot: root.querySelector('.track.active .hot').getAttribute('d'),
          };
        });
      await previewRow(rows, dial, 3);
      await p.mouse.move(10, 10);
      const r = await rows.nth(3).boundingBox();
      const first = await inspect();
      assert.ok(Math.abs(first.start - r.y - r.height / 2) < 1);
      assert.ok(first.connected && first.clear && first.inert);
      await board.focus();
      await p.keyboard.press(left ? 'ArrowLeft' : 'ArrowRight');
      await p.keyboard.press('ArrowDown');
      const second = await inspect();
      assert.ok(second.connected && second.clear && second.inert);
      assert.notEqual(second.hot, first.hot);
      assert.equal(second.start, first.start);
      await p.locator('#list').evaluate((node) => (node.scrollTop = 120));
      await p.waitForFunction(
        () =>
          !document
            .querySelector('[data-palboo-model-dial]')
            .shadowRoot.querySelector('.guide path')
            .hasAttribute('d'),
      );
      await p.locator('#list').evaluate((node) => (node.scrollTop = 32));
      await dial.locator('.guide path[d]').waitFor({ state: 'attached' });
      const moved = await rows.nth(3).boundingBox();
      assert.ok(Math.abs((await inspect()).start - moved.y - moved.height / 2) < 1);
      assert.deepEqual(await p.evaluate(() => calls), []);
    },
  );
}

async function pauseHoverClock(p) {
  const start = new Date();
  await p.clock.install({ time: start });
  await p.clock.pauseAt(new Date(start.getTime() + 1000));
}

test('a steady hover previews after 120 ms even with small mouse movements', async (t) => {
  const { p, rows, dial } = await fixture(t);
  const r = await rows.nth(3).boundingBox();
  const output = dial.locator('output strong');
  await pauseHoverClock(p);
  await p.mouse.move(r.x + 35, r.y + 14);
  await p.clock.runFor(80);
  await p.mouse.move(r.x + 36, r.y + 16);
  await p.clock.runFor(39);
  assert.equal(await output.innerText(), 'Model 0');
  await p.clock.runFor(1);
  assert.equal(await output.innerText(), 'Model 3');
  assert.deepEqual(await p.evaluate(() => [calls, clicks]), [[], 0]);
});

test('moving up through model rows into High keeps the last settled preview', async (t) => {
  const { p, rows, dial } = await fixture(t);
  await previewRow(rows, dial, 1);
  const r = await rows.nth(3).boundingBox();
  const high = await dial.locator('.level').nth(2).boundingBox();
  const output = dial.locator('output strong');
  await p.mouse.move(r.x + r.width - 12, r.y - 1.5 * r.height);
  await pauseHoverClock(p);
  for (const offset of [2, 1, 0]) {
    await p.mouse.move(r.x + r.width - 12, r.y + r.height * (offset + 0.5));
    await p.clock.runFor(55);
    assert.equal(await output.innerText(), 'Model 1');
  }
  await p.mouse.move(high.x + high.width / 2, high.y + high.height / 2);
  await p.clock.runFor(200);
  assert.equal(await output.innerText(), 'Model 1');
  assert.deepEqual(await p.evaluate(() => [calls, clicks]), [[], 0]);
  await p.clock.resume();
  await p.mouse.down();
  await p.mouse.up();
  await p.waitForFunction(() => calls.length);
  assert.deepEqual(await p.evaluate(() => calls.map((c) => c.selection)), [
    { model: 'id1', reasoning: 'high', speed: 'standard' },
  ]);
});

test('hover changes only the preview, preserving matching geometry and the current checkmark', async (t) => {
  const { p, dial, board, rows, down, point } = await fixture(t, { zoom: 1.2 });
  await p.keyboard.press('Escape');
  await p.evaluate(() => {
    picker.models[1].fast = false;
    picker.models[1].ultrafast = false;
    picker.models[2].ultrafast = false;
  });
  await p.locator('#trigger').click();
  await dial.waitFor();
  const bounds = await dial.boundingBox();
  const geometry = () =>
    board.evaluate((el) =>
      [...el.querySelectorAll('.rail,.thumb circle,.level')].map((node) => {
        const r = node.getBoundingClientRect();
        return [r.x, r.y, r.width, r.height];
      }),
    );
  const initial = await geometry();
  for (const i of [1, 2, 0]) {
    await previewRow(rows, dial, i);
    assert.equal(await dial.locator('output strong').innerText(), 'Model ' + i);
    assert.equal(await rows.first().getAttribute('aria-checked'), 'true');
    assert.deepEqual(await geometry(), initial);
    assert.deepEqual(await dial.boundingBox(), bounds);
  }
  assert.deepEqual(await p.evaluate(() => [calls, clicks]), [[], 0]);
  await down(2);
  await point(2, 1);
  await dial.locator('.pull .stop.active').waitFor();
  assert.equal(await dial.locator('.pull .stop').count(), 2);
  await point(2, 0);
  await dial.locator('.pull').waitFor({ state: 'hidden' });
  await p.waitForFunction(
    (width) =>
      document.querySelector('[data-palboo-model-dial]').getBoundingClientRect().width === width,
    bounds.width,
  );
  assert.deepEqual(await dial.boundingBox(), bounds);
  await p.mouse.up();
  await p.waitForFunction(() => calls.length === 1);
  assert.equal(await p.evaluate(() => calls[0].selection.speed), 'standard');
});

for (const left of [false, true]) {
  test(
    'hover, cross neighboring rows diagonally, click one grade on the ' + (left ? 'left' : 'right'),
    async (t) => {
      const { p, rows, dial } = await fixture(t, { left });
      await previewRow(rows, dial, 1);
      const label = dial.locator('.level').nth(5);
      const rect = await label.boundingBox();
      await p.mouse.move(rect.x + rect.width / 2, rect.y + rect.height / 2, { steps: 18 });
      await p.waitForTimeout(190);
      assert.equal(await dial.locator('output strong').innerText(), 'Model 1');
      assert.deepEqual(await p.evaluate(() => [calls, clicks]), [[], 0]);
      await p.mouse.down();
      await p.mouse.up();
      await p.waitForFunction(() => calls.length);
      await dial.waitFor();
      assert.deepEqual(await p.evaluate(() => calls.map((c) => c.selection)), [
        { model: 'id1', reasoning: 'ultra', speed: 'standard' },
      ]);
      assert.equal(await p.evaluate(() => clicks), 0);
    },
  );
}
test('pausing on a crossed row previews it, while a disabled row cannot take over', async (t) => {
  const { p, rows, dial } = await fixture(t);
  await previewRow(rows, dial, 1);
  const r = await rows.nth(2).boundingBox();
  await p.mouse.move(r.x + r.width - 30, r.y + 7);
  await dial.locator('output strong').filter({ hasText: 'Model 2' }).waitFor();
  await rows.nth(3).evaluate((el) => el.setAttribute('aria-disabled', 'true'));
  await rows.nth(3).hover();
  assert.equal(await dial.locator('output strong').innerText(), 'Model 2');
  assert.deepEqual(await p.evaluate(() => [calls, clicks]), [[], 0]);
});
test('switching from Astra offers Sol Ultra Fast even if the open picker only offers Fast', async (t) => {
  const { p, rows, dial, point } = await fixture(t);
  await p.evaluate(() => {
    picker.models[0].ultrafast = false;
    picker.serviceTierOptions.pop();
  });
  await p.locator('#trigger').click();
  await dial.waitFor();
  await rows.first().hover();
  assert.equal(await dial.locator('.pull:visible').count(), 0);
  await previewRow(rows, dial, 2);
  const ball = await dial.locator('.thumb circle').boundingBox();
  await p.mouse.move(ball.x + ball.width / 2, ball.y + ball.height / 2);
  await p.mouse.down();
  await point(2, 2);
  await p.mouse.up();
  await p.waitForFunction(() => calls.length);
  assert.deepEqual(await p.evaluate(() => calls.map((c) => c.selection)), [
    { model: 'id2', reasoning: 'high', speed: 'ultrafast' },
  ]);
});

for (const left of [false, true]) {
  test(
    'the single arc stays fixed while the menu expands and commits beyond the ' +
      (left ? 'left' : 'right') +
      ' edge',
    async (t) => {
      const { p, dial, board } = await fixture(t, left ? { left } : { zoom: 1.2 });
      const ball = dial.locator('.thumb circle');
      const box = await ball.boundingBox();
      const rect = await board.boundingBox();
      const sign = left ? -1 : 1;
      const x = box.x + box.width / 2 - sign * 6,
        y = box.y + box.height / 2 + 5;
      await p.mouse.move(x, y);
      await p.mouse.down();
      await p.mouse.move(x + sign * 6, y);
      const edge = left ? rect.x : rect.x + rect.width;
      await p.mouse.move(edge + sign * 10, y, { steps: 12 });
      await dial.locator('.pull .stop.active [aria-label="Fast"]').waitFor();
      assert.equal(await dial.locator('.pull [aria-label="Ultra Fast"]:visible').count(), 0);
      await p.waitForFunction(() => {
        const host = document.querySelector('[data-palboo-model-dial]');
        return !host.getAnimations().some((animation) => animation.playState === 'running');
      });
      const expanded = await dial.boundingBox();
      assert.ok(expanded.width > rect.width + 40);
      assert.ok(expanded.x >= 0 && expanded.x + expanded.width <= p.viewportSize().width);
      assert.equal(await dial.getAttribute('data-speed-rails'), '1');
      assert.deepEqual(await board.boundingBox(), rect);
      assert.equal((await ball.boundingBox()).y, box.y);
      assert.ok(((await ball.boundingBox()).x - box.x) * sign > 10);
      await assertAttached(dial, left);
      const glyph = await dial.locator('.pull .stop.active').boundingBox();
      assert.ok(glyph.y >= expanded.y);
      await p.mouse.move(edge + sign * (expanded.width - rect.width + 8), y, { steps: 8 });
      await dial.locator('.pull .stop.active [aria-label="Ultra Fast"]').waitFor();
      assert.equal(await dial.getAttribute('data-speed-rails'), '2');
      await p.mouse.up();
      await p.waitForFunction(() => calls.length);
      assert.deepEqual(await p.evaluate(() => calls.map((c) => c.selection)), [
        { model: 'id0', reasoning: 'high', speed: 'ultrafast' },
      ]);
    },
  );
}
test('Esc cancels inside the expansion and a new pull selects Ultra Fast along the same effort', async (t) => {
  const { p, dial, board, down } = await fixture(t);
  const ball = await dial.locator('.thumb circle').boundingBox(),
    rect = await board.boundingBox();
  await p.mouse.move(ball.x + ball.width / 2, ball.y + ball.height / 2);
  await p.mouse.down();
  await p.mouse.move(rect.x + rect.width + 20, ball.y + ball.height / 2, { steps: 8 });
  await p.keyboard.press('Escape');
  await p.mouse.up();
  assert.deepEqual(await p.evaluate(() => calls), []);
  await p.locator('#trigger').click();
  await dial.waitFor();
  await down(2);
  const grade = await dial.locator('.level.active').boundingBox();
  await p.mouse.move(rect.x + rect.width + 55, grade.y + grade.height / 2, { steps: 12 });
  await p.mouse.up();
  await p.waitForFunction(() => calls.length);
  assert.deepEqual(await p.evaluate(() => calls.map((c) => c.selection)), [
    { model: 'id2', reasoning: 'high', speed: 'ultrafast' },
  ]);
});

test('the current host effort is highlighted even when it cannot be chosen again', async (t) => {
  const { p, dial, board } = await fixture(t);
  await p.evaluate(() => {
    picker.reasoningEffort = 'max';
    picker.powerSelections.find((p) => p.reasoningEffort === 'max').isCurrentOnly = true;
  });
  await p.keyboard.press('Escape');
  await p.locator('#trigger').click();
  await dial.waitFor();
  assert.equal(await dial.locator('.level.active').innerText(), 'Max');
  assert.match(await board.getAttribute('aria-valuetext'), /Max/);
  await p.keyboard.press('ArrowRight');
  assert.deepEqual(await p.evaluate(() => calls), []);
});

test('dial preferences remain readable without a composer placement', async (t) => {
  const p = await browser.newPage();
  t.after(() => p.close());
  await p.setContent('<button>Model</button>');
  await p.addScriptTag({ content: script });
  assert.deepEqual(
    await p.evaluate(async () => {
      const c = installComposerPresets({
        isCurrent: () => true,
        request: async () => ({
          preferences: { hiddenReasoningLevels: ['low'], showPersistent: false },
        }),
      });
      c.refresh();
      try {
        return await c.dialPreferences();
      } finally {
        c.destroy();
      }
    }),
    { hiddenReasoningLevels: ['low'], showPersistent: false },
  );
});

async function composerFixture(t) {
  const p = await browser.newPage();
  t.after(() => p.close());
  p.setDefaultTimeout(3000);
  const cdp = await normalizeTestMedia(p);
  await p.route('https://composer.test/', (route) =>
    route.fulfill({ body: '<!doctype html><html><body></body></html>', contentType: 'text/html' }),
  );
  await p.goto('https://composer.test/');
  await p.setContent(
    '<form><textarea>Unsent draft</textarea><button type="button" data-selected-reasoning-effort="high">Sol</button></form>',
  );
  await p.addScriptTag({ content: script });
  await p.evaluate(() => {
    const scope = document.querySelector('form'),
      trigger = scope.querySelector('button');
    let token = 'a';
    const current = { model: 'sol', reasoning: 'high', speed: 'ultrafast' };
    const alternative = { model: 'sol', reasoning: 'ultra', speed: 'standard' };
    const snapshot = {
      target: { id: 'chat' },
      revision: 'native',
      status: 'ready',
      current,
      models: [
        { id: 'sol', label: '6.2 Sol', reasoning: ['high', 'ultra'], fast: true, ultrafast: true },
        { id: 'astra', label: 'GPT-6.3-Astra', reasoning: ['xhigh', 'persistent'], fast: true },
      ],
    };
    const preferences = {
      enabled: true,
      presets: [
        { id: 'old', agent: 'codex', name: 'Review', selection: alternative },
        { id: 'pin', agent: 'codex', name: 'Pinned', catalogPin: true, selection: current },
        { id: 'elsewhere', agent: 'other', name: 'Other', selection: alternative },
      ],
    };
    window.requests = [];
    window.applications = [];
    window.prefs = preferences;
    window.replaceTarget = () => {
      token = 'b';
      window.dispatchEvent(new Event('palboo-chat-context'));
    };
    window.__palbooModelControl = {
      inputTarget: () => ({
        id: 'chat',
        token,
        trigger,
        scope,
        root: document.querySelector('.thread-scroll-container') ?? scope,
        composer: scope.querySelector('textarea'),
      }),
      snapshot: async () => snapshot,
      apply: async (command) => {
        applications.push(command);
        return { status: 'success' };
      },
    };
    const themeRoot = document.createElement('div');
    themeRoot.id = 'host-theme';
    themeRoot.dataset.theme = 'light';
    document.body.append(themeRoot);
    window.controller = installComposerPresets({
      isCurrent: () => true,
      themeRoot,
      request: async (path, data) => {
        requests.push([path, data]);
        return { revision: 8, snapshot, preferences };
      },
    });
    controller.refresh();
  });
  return { p, cdp, strip: p.getByRole('group', { name: 'Model presets' }) };
}
test('rapid composer clicks follow the last preset after confirmation and stop on a target change', async (t) => {
  const { p, strip } = await composerFixture(t);
  await strip.waitFor();
  await p.evaluate(() => {
    prefs.presets.push({
      id: 'daily',
      agent: 'codex',
      name: 'Daily',
      selection: { model: 'sol', reasoning: 'high', speed: 'ultrafast' },
    });
    window.dispatchEvent(new Event('palboo-model-preferences'));
    const api = window.__palbooModelControl;
    api.apply = async (command) => {
      applications.push(command);
      if (command.selection.reasoning === 'ultra')
        await new Promise((resolve) => (window.finishFirst = resolve));
      const snapshot = await api.snapshot();
      snapshot.current = command.selection;
      snapshot.revision += '1';
      return { status: 'success', snapshot };
    };
  });
  const daily = strip.getByRole('button', { name: /Daily/ });
  await daily.waitFor();
  for (const replace of [false, true]) {
    await strip.getByRole('button', { name: /Review/ }).click();
    await p.waitForFunction(() => !!window.finishFirst);
    await strip.evaluate((el) => {
      const buttons = el.querySelectorAll('button');
      for (let i = 0; i < 50; i++) buttons[i % 2].click();
    });
    await p.evaluate((replace) => {
      if (replace) replaceTarget();
      finishFirst();
      window.finishFirst = null;
    }, replace);
    if (!replace) await p.waitForFunction(() => applications.length === 2);
    await p.evaluate(() => new Promise(requestAnimationFrame));
    assert.deepEqual(
      await p.evaluate(() => applications.map((a) => a.selection.reasoning)),
      replace ? ['ultra', 'high', 'ultra'] : ['ultra', 'high'],
    );
  }
});

test('composer favorites mirror edits from model controls, apply only and hide when empty', async (t) => {
  const { p, strip } = await composerFixture(t);
  const input = p.locator('textarea');
  await strip.waitFor();
  assert.ok(
    (await strip.boundingBox()).y + (await strip.boundingBox()).height <=
      (await input.boundingBox()).y,
  );
  assert.equal(await p.getByRole('dialog').count(), 0);
  assert.equal(await strip.getByRole('button').count(), 1);
  await p.evaluate(() => {
    prefs.presets.push({
      id: 'new',
      agent: 'codex',
      name: 'Daily',
      selection: { model: 'sol', reasoning: 'high', speed: 'ultrafast' },
    });
    window.dispatchEvent(new Event('palboo-model-preferences'));
  });
  await strip.getByRole('button', { name: /Daily/ }).waitFor();
  assert.equal(await strip.getByRole('button', { name: /Pinned|Other/ }).count(), 0);
  assert.equal(await strip.locator('.entry[aria-pressed=true]').innerText(), 'Daily');
  assert.equal(await strip.locator('svg:not([data-csw-optics])').count(), 0);
  assert.equal(
    await strip.locator('.entry[aria-pressed=true]').getAttribute('title'),
    'Daily · 6.2 Sol · High · Ultra Fast',
  );
  const chip = strip.getByRole('button', { name: /Review/ });
  assert.equal(await chip.innerText(), 'Review');
  await strip.locator('[data-csw-optics] feImage[href]').nth(1).waitFor({ state: 'attached' });
  assert.equal(await strip.locator('[data-csw-optics]').count(), 2);
  for (const [scheme, surface, expected] of [
    ['light', '#efeff1', 'rgb(32, 32, 32)'],
    ['dark', '#28272c', 'rgb(229, 228, 230)'],
    ['light', '#fafafa', 'rgb(32, 32, 32)'],
  ]) {
    await p.evaluate(
      ({ scheme, surface }) => {
        const style = document.documentElement.style;
        style.colorScheme = scheme === 'light' ? 'dark' : 'light';
        style.setProperty('--color-background-elevated-primary-opaque', surface);
        style.setProperty('--color-token-text-primary', scheme === 'light' ? '#202020' : '#e5e4e6');
        document.querySelector('#host-theme').dataset.theme = scheme;
      },
      { scheme, surface },
    );
    const colors = await strip.locator('.entry').evaluateAll((buttons) =>
      buttons.map((b) => {
        const style = getComputedStyle(b);
        return {
          background: style.backgroundColor,
          foreground: style.color,
          filter: style.backdropFilter,
          shadow: style.boxShadow,
          outline: style.outlineColor,
        };
      }),
    );
    assert.notEqual(colors[0].outline, colors[1].outline);
    for (const { background, foreground, filter, shadow } of colors) {
      assert.equal(foreground, expected);
      assert.equal(
        background,
        scheme === 'light' ? 'rgba(255, 255, 255, 0.06)' : 'rgba(18, 18, 18, 0.06)',
      );
      assert.match(filter, /buddy-bevel-.*blur\(0\.3px\)/);
      assert.match(shadow, /inset/);
    }
  }
  const originalChip = await chip.elementHandle();
  await p.evaluate(() => {
    const read = window.__palbooModelControl.snapshot;
    window.__palbooModelControl.snapshot = async () => ({ ...(await read()), revision: 'latest' });
  });
  await chip.click();
  await p.waitForFunction(() => applications.length === 1);
  assert.deepEqual(await p.evaluate(() => applications[0]), {
    target: { id: 'chat' },
    expectedRevision: 'latest',
    selection: { model: 'sol', reasoning: 'ultra', speed: 'standard' },
  });
  assert.equal(await p.locator('textarea').inputValue(), 'Unsent draft');
  assert.equal(await originalChip.evaluate((el) => el.isConnected), true);
  await p.evaluate(() => {
    const api = window.__palbooModelControl,
      target = api.inputTarget();
    const other = { ...target, scope: document.body };
    api.inputTarget = () => other;
  });
  await chip.click();
  assert.equal(await p.evaluate(() => applications.length), 1);
  await p.evaluate(() => replaceTarget());
  await strip.waitFor();
  assert.equal(await strip.count(), 1);
  await p.evaluate(() => {
    prefs.presets = [];
    window.dispatchEvent(new Event('palboo-model-preferences'));
  });
  await strip.waitFor({ state: 'hidden' });
  assert.equal(await originalChip.evaluate((el) => el.isConnected), false);
  assert.ok(
    await p.evaluate(() =>
      requests.every(([p, b]) => p === '/model-control/presets' && b.op === 'read'),
    ),
  );
  await p.evaluate(() => controller.destroy());
  assert.equal(await strip.count(), 0);
});

test('composer Clear lenses resize with the label and release on reduced transparency or teardown', async (t) => {
  const { p, cdp, strip } = await composerFixture(t);
  const button = strip.locator('.entry').first();
  const map = button.locator('[data-csw-optics] feImage[href]');
  await map.waitFor({ state: 'attached' });
  const lens = await button.locator('filter').getAttribute('id');
  await button.evaluate((node) => (node.style.width = '130px'));
  await button.locator('feImage[width="130"]').waitFor({ state: 'attached' });
  assert.equal(await button.locator('filter').getAttribute('id'), lens);
  assert.equal(await map.getAttribute('height'), '28');
  await p.emulateMedia({ reducedMotion: 'reduce' });
  await strip.evaluate(
    (node) =>
      (node.style.background = 'repeating-linear-gradient(105deg,#fff 0 6px,#628eb8 6px 12px)'),
  );
  const refracted = await button.screenshot();
  const original = await button.evaluate((node) => {
    const filter = node.style.backdropFilter;
    node.style.backdropFilter = 'blur(0.3px) saturate(1)';
    return filter;
  });
  assert.ok(
    !refracted.equals(await button.screenshot()),
    'the SVG lens changes the backdrop beyond the Clear blur alone',
  );
  await button.evaluate((node, filter) => (node.style.backdropFilter = filter), original);
  const transparency = (value) =>
    cdp.send('Emulation.setEmulatedMedia', {
      features: [{ name: 'prefers-reduced-transparency', value }],
    });
  await transparency('reduce');
  await map.waitFor({ state: 'detached' });
  assert.match(await button.evaluate((el) => getComputedStyle(el).backdropFilter), /^blur\(24px\)/);
  await transparency('no-preference');
  await map.waitFor({ state: 'attached' });
  const old = await button.elementHandle();
  await p.evaluate(() => controller.destroy());
  assert.equal(
    await old.evaluate(
      (node) => node.querySelector('[data-csw-optics]') === null && !node.style.backdropFilter,
    ),
    true,
  );
});

test('composer shows names alone after renaming while default labels retain their effort and speed', async (t) => {
  const { p, strip } = await composerFixture(t);
  await strip.waitFor();
  await p.evaluate(() => {
    prefs.presets = [
      {
        id: 'engineering',
        agent: 'codex',
        name: 'GPT-6.3-Astra',
        selection: { model: 'astra', reasoning: 'xhigh', speed: 'standard' },
      },
      {
        id: 'ongoing',
        agent: 'codex',
        name: 'GPT-6.3-Astra 2',
        selection: { model: 'astra', reasoning: 'persistent', speed: 'standard' },
      },
      {
        id: 'fast',
        agent: 'codex',
        name: '6.2 Sol',
        selection: { model: 'sol', reasoning: 'high', speed: 'ultrafast' },
      },
    ];
    window.dispatchEvent(new Event('palboo-model-preferences'));
  });
  const chips = strip.locator('.entry');
  await chips.nth(2).waitFor();
  // SVG 滤镜定义在标签末尾含有不可见的缩进。
  const labels = async () => (await chips.allTextContents()).map((text) => text.trimEnd());
  assert.deepEqual(await labels(), ['6.3 Astra · Xhigh', 'GPT-6.3-Astra 2 · ∞', '6.2 Sol · High']);
  assert.equal(await chips.nth(2).locator('.speed svg').count(), 2);
  await p.evaluate(() => {
    prefs.presets[0].name = '工程';
    prefs.presets[1].name = '持续';
    window.dispatchEvent(new Event('palboo-model-preferences'));
  });
  await strip.getByRole('button', { name: /工程/ }).waitFor();
  assert.deepEqual(await labels(), ['工程', '持续', '6.2 Sol · High']);
  assert.match(await chips.first().getAttribute('title'), /GPT-6.3-Astra · Xhigh/);
  assert.deepEqual(await p.evaluate(() => applications), []);
  await chips.nth(1).click();
  await p.waitForFunction(() => applications.length === 1);
  assert.deepEqual(await p.evaluate(() => applications[0].selection), {
    model: 'astra',
    reasoning: 'persistent',
    speed: 'standard',
  });
  assert.equal(await p.locator('textarea').inputValue(), 'Unsent draft');
});

test('new chat presets precede the computer and project row until the thread opens', async (t) => {
  const { p, strip } = await composerFixture(t);
  await strip.waitFor();
  await p.setViewportSize({ width: 320, height: 400 });
  await p.evaluate(() => {
    const form = document.querySelector('form');
    const group = document.createElement('div');
    group.dataset.codexComposerRoot = '';
    group.dataset.composerPlacement = 'home';
    form.before(group);
    group.innerHTML =
      '<div data-above-composer-portal></div><div id="project">此计算机　palboo</div>';
    group.append(form);
    controller.refresh();
    controller.refresh();
  });
  const project = p.locator('#project');
  const input = p.locator('textarea');
  const above = async (a, b) => {
    const [first, second] = await Promise.all([a.boundingBox(), b.boundingBox()]);
    assert.ok(first.y + first.height <= second.y);
  };
  await above(strip, project);
  await above(project, input);
  await p.evaluate(() => {
    const form = document.querySelector('form');
    form.prepend(document.querySelector('#project'));
    form.setAttribute('data-codex-composer-root', '');
    controller.refresh();
  });
  await above(strip, project);
  await p.evaluate(() => {
    const thread = document.createElement('div');
    thread.className = 'thread-scroll-container';
    document.body.prepend(thread);
    replaceTarget();
    controller.refresh();
  });
  await strip.waitFor();
  await above(project, strip);
  await above(strip, input);
  assert.equal(await input.inputValue(), 'Unsent draft');
  assert.equal(await p.evaluate(() => applications.length), 0);
});

test('presets enter only at the bottom of the active thread and never shift the composer', async (t) => {
  const { p, strip } = await composerFixture(t);
  await strip.waitFor();
  await p.evaluate(() => {
    const root = document.createElement('div');
    root.className = 'thread-scroll-container';
    root.style.cssText = 'height:180px;overflow:auto;overflow-anchor:none;';
    root.innerHTML = '<article style="height:700px">Chat</article>';
    document.querySelector('form').before(root);
    window.scroller = root;
    replaceTarget();
  });
  const host = p.locator('[data-palboo-features-root="composer-model-presets"]');
  await p
    .locator('[data-palboo-features-root="composer-model-presets"][inert]')
    .waitFor({ state: 'attached' });
  await strip.waitFor({ state: 'hidden' });
  assert.equal(await host.evaluate((node) => getComputedStyle(node).pointerEvents), 'none');
  const inputY = async () => (await p.locator('textarea').boundingBox()).y;
  const before = await inputY();
  const reads = await p.evaluate(() => requests.length);
  const end = async () => p.evaluate(() => (scroller.scrollTop = scroller.scrollHeight));
  await end();
  await strip.waitFor();
  assert.equal(
    await strip
      .locator('button')
      .first()
      .evaluate((node) => getComputedStyle(node).animationName),
    'preset-enter',
  );
  assert.equal(await inputY(), before);
  // 外层窗口和别的滚动区不能替这个聊天判断到底。
  await p.evaluate(() => {
    window.dispatchEvent(new Event('scroll'));
    scroller.scrollTop -= 45;
  });
  await strip.waitFor({ state: 'hidden' });
  assert.equal(await inputY(), before);
  await p.evaluate(() => {
    controller.refresh();
    scroller.scrollTop = scroller.scrollHeight;
  });
  await strip.waitFor();
  await p.evaluate(() => {
    scroller.firstChild.style.height = '920px';
  });
  await strip.waitFor({ state: 'hidden' });
  await p.emulateMedia({ reducedMotion: 'reduce' });
  await end();
  await strip.waitFor();
  assert.equal(
    await strip
      .locator('button')
      .first()
      .evaluate((node) => getComputedStyle(node).animationName),
    'none',
  );
  assert.equal(await p.evaluate(() => requests.length), reads);
  await p.evaluate(() => {
    scroller.firstChild.style.height = '50px';
    scroller.scrollTop = 0;
  });
  await strip.waitFor();
  assert.deepEqual(await p.evaluate(() => applications), []);
  await p.evaluate(() => {
    controller.destroy();
    scroller.scrollTop = 15;
  });
  assert.equal(await host.count(), 0);
});

for (const left of [false, true]) {
  test(
    'equal arcs hold a valid grade through a diagonal speed drag and boundary jitter ' +
      (left ? 'left' : 'right'),
    async (t) => {
      const { p, dial, board } = await fixture(
        t,
        left ? { left, reducedMotion: 'reduce' } : { zoom: 1.2 },
      );
      await p.keyboard.press('Escape');
      await p.evaluate(() => {
        picker.powerSelections = picker.powerSelections.filter(
          (entry) => entry.reasoningEffort !== 'medium',
        );
      });
      await p.locator('#trigger').click();
      await dial.waitFor();
      const rails = await dial.locator('.rail').evaluateAll((nodes) =>
        nodes.map((node) => {
          const { x, width, height, y } = node.getBoundingClientRect();
          return { x, width, height, y, shape: node.getAttribute('d') };
        }),
      );
      const [base, fast, ultra] = rails;
      assert.equal(rails.length, 3);
      for (const rail of [fast, ultra]) {
        assert.equal(rail.shape, base.shape);
        assert.equal(rail.y, base.y);
        assert.ok(Math.abs(rail.width - base.width) < 0.1);
      }
      const gap = fast.x - base.x;
      assert.ok(Math.abs(ultra.x - fast.x - gap) < 0.1);
      const ball = dial.locator('.thumb circle');
      const start = await ball.boundingBox(),
        x = start.x + start.width / 2,
        y = start.y + start.height / 2;
      assert.equal(await dial.locator('.level.off').count(), 0);
      const low = await dial.locator('.level').first().boundingBox();
      const drift = (low.y + low.height / 2 + y) / 2 + 4;
      await p.mouse.move(x, y);
      await p.mouse.down();
      // Stop between the first two tracks, close to the disabled Medium mark.
      await p.mouse.move(x + gap * 0.72, drift, { steps: 10 });
      const settled = async (index) => {
        await p.waitForFunction(
          ({ x, y }) => {
            const r = document
              .querySelector('[data-palboo-model-dial]')
              .shadowRoot.querySelector('.thumb circle')
              .getBoundingClientRect();
            return Math.abs(r.x + r.width / 2 - x) < 0.6 && Math.abs(r.y + r.height / 2 - y) < 0.6;
          },
          { x: x + index * gap, y },
        );
        assert.equal(await board.getAttribute('aria-valuenow'), '2');
        assert.equal(await dial.getAttribute('data-unavailable'), null);
      };
      await settled(1);
      const boundary = fast.x + fast.width / 2 + gap / 2;
      for (const delta of [-1, 1, -1, 1]) {
        await p.mouse.move(boundary + delta, drift);
        await p.evaluate(
          () =>
            new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve))),
        );
        assert.equal(await board.getAttribute('aria-valuetext'), 'Model 0 High Fast');
      }
      await p.mouse.move(x + gap * 1.84, drift, { steps: 7 });
      await settled(2);
      await p.mouse.up();
      await p.waitForFunction(() => calls.length);
      assert.deepEqual(await p.evaluate(() => calls.map((c) => c.selection)), [
        { model: 'id0', reasoning: 'high', speed: 'ultrafast' },
      ]);
    },
  );
}
test('a wheel preview is the starting grade when the thumb is grabbed', async (t) => {
  const { p, board, dial } = await fixture(t);
  await board.hover();
  await p.mouse.wheel(0, 90);
  await p.waitForFunction(
    () =>
      document
        .querySelector('[data-palboo-model-dial]')
        .shadowRoot.querySelector('section')
        .getAttribute('aria-valuenow') === '4',
  );
  const rect = await dial.locator('.thumb circle').boundingBox();
  await p.mouse.move(rect.x + rect.width / 2, rect.y + rect.height / 2);
  await p.mouse.down();
  await p.mouse.move(rect.x + rect.width / 2 + 85, rect.y + rect.height / 2, { steps: 8 });
  await p.mouse.up();
  await p.waitForFunction(() => calls.length);
  assert.equal(await p.evaluate(() => calls[0].selection.reasoning), 'xhigh');
});

async function installRecommendedPicker(p) {
  await p.evaluate(() => {
    const list = document.querySelector('#list');
    const trigger = document.querySelector('#trigger');
    const view = list.firstElementChild;
    const modelRows = [...view.children];
    const recommendation = document.createElement('div');
    recommendation.role = 'menuitemradio';
    recommendation.textContent = '默认 推荐模型集';
    recommendation.tabIndex = -1;
    view.prepend(recommendation);
    const choices = [recommendation, ...modelRows];
    let revision = 0;
    picker.reasoningEffort = 'high';
    picker.defaultOptionIndex = 0;
    picker.onSelectDefault = () => {};
    const api = window.__palbooModelControl;
    const snapshot = api.snapshot;
    api.snapshot = async () => {
      const state = await snapshot();
      state.current.model = picker.model;
      state.revision = String(revision);
      return state;
    };
    function select(row) {
      const useDefault = row === recommendation;
      picker.selectionMode = useDefault ? 'default' : 'model';
      picker.model = useDefault ? 'id2' : row.__reactFiber$test.key;
      picker.powerSelections = picker.models
        .find((m) => m.id === picker.model)
        .reasoning.map((reasoningEffort) => ({ model: picker.model, reasoningEffort }));
      if (useDefault) picker.powerSelections.push({ model: 'id1', reasoningEffort: 'minimal' });
      for (const item of choices) item.setAttribute('aria-checked', String(item === row));
      revision++;
    }
    window.toggles = 0;
    view.addEventListener('click', (event) => {
      const row = event.target.closest('[role=menuitemradio]');
      if (!row) return;
      select(row);
      const simple = document.createElement('div');
      simple.dataset.modelPickerView = 'simple';
      const toggle = document.createElement('button');
      toggle.dataset.modelPickerViewToggle = '';
      toggle.textContent = 'Choose model';
      toggle.onclick = () => {
        toggles++;
        simple.replaceWith(view);
      };
      simple.append(toggle);
      view.replaceWith(simple);
    });
    select(recommendation);
    trigger.setAttribute('aria-expanded', 'true');
  });
}

test('native row clicks stay in the official simple view until the user explicitly expands it again', async (t) => {
  const { p, rows, dial, board, point } = await fixture(t);
  await p.keyboard.press('Escape');
  await installRecommendedPicker(p);
  await p.locator('#trigger').click();
  await dial.waitFor();
  assert.equal(await dial.locator('output strong').innerText(), 'Model 2');
  assert.equal(await rows.first().getAttribute('aria-checked'), 'true');
  const seq = [2, 0, 3, 1, 0, 0, 2, 3, 0];
  for (const [i, index] of seq.entries()) {
    await rows.nth(index).click();
    const toggle = p.locator('[data-model-picker-view=simple] [data-model-picker-view-toggle]');
    await toggle.waitFor();
    await p.evaluate(
      () =>
        new Promise((resolve) =>
          requestAnimationFrame(() => requestAnimationFrame(() => resolve())),
        ),
    );
    assert.equal(await dial.count(), 0);
    assert.equal(await p.evaluate(() => toggles), i);
    assert.equal(await p.evaluate(() => document.adoptedStyleSheets.length), 0);
    await toggle.click();
    await dial.waitFor();
    assert.equal(await dial.count(), 1);
    assert.equal(
      await dial.locator('output strong').innerText(),
      index ? 'Model ' + (index - 1) : 'Model 2',
    );
    assert.equal(await rows.nth(index).getAttribute('aria-checked'), 'true');
    await assertAttached(dial, false);
  }
  assert.equal(await p.evaluate(() => toggles), seq.length);
  assert.deepEqual(await p.evaluate(() => calls), []);
  const ball = await board.locator('.thumb circle').boundingBox();
  await p.mouse.move(ball.x + ball.width / 2, ball.y + ball.height / 2);
  await p.mouse.down();
  await point(3, 0);
  await p.mouse.up();
  await p.waitForFunction(() => calls.length);
  assert.deepEqual(
    await p.evaluate(() => calls.map((c) => [c.selection.model, c.expectedRevision])),
    [['id2', String(seq.length + 1)]],
  );
});

test('hover uses verified slider steps across equivalent catalog copies, scoped to the input', async (t) => {
  const { p, rows, dial } = await fixture(t);
  await p.keyboard.press('Escape');
  await installRecommendedPicker(p);
  await p.locator('#trigger').click();
  await dial.waitFor();
  const reopen = p.locator('[data-model-picker-view-toggle]');
  await rows.nth(1).click();
  await p.evaluate(() => {
    picker.powerSelections = picker.powerSelections.filter((p) => p.reasoningEffort !== 'max');
  });
  await reopen.click();
  await dial.waitFor();
  const labels = () => dial.locator('.level').allTextContents();
  assert.ok(!(await labels()).includes('Max'));
  await rows.nth(2).click();
  await p.evaluate(() => {
    picker.models = structuredClone(picker.models);
  });
  await reopen.click();
  await dial.waitFor();
  assert.ok((await labels()).includes('Max'));
  await previewRow(rows, dial, 1, 0);
  assert.equal(await dial.locator('output strong').innerText(), 'Model 0');
  assert.ok(!(await labels()).includes('Max'));
  await p.keyboard.press('Escape');
  await p.evaluate(() => {
    window.token = 'second-composer';
  });
  await p.locator('#trigger').click();
  await dial.waitFor();
  await previewRow(rows, dial, 1, 0);
  assert.ok((await labels()).includes('Max'));
  assert.deepEqual(await p.evaluate(() => calls), []);
});

test('new menu rows, portal replacements and an interrupted drag recover with one live dial', async (t) => {
  const { p, dial, down, point } = await fixture(t);
  const original = await dial.elementHandle();
  await down(2);
  await point(1, 1);
  await p.evaluate(() => {
    const oldView = document.querySelector('[data-model-picker-view]');
    const fresh = oldView.cloneNode(false);
    fresh.append(...oldView.children);
    oldView.replaceWith(fresh);
  });
  await p.mouse.up();
  await p.waitForFunction((el) => !el.isConnected, original);
  await dial.waitFor();
  assert.deepEqual(await p.evaluate(() => calls), []);
  await p.evaluate(() => {
    const oldMenu = document.querySelector('#list');
    const menu = oldMenu.cloneNode(false);
    menu.id = 'replacement';
    menu.append(oldMenu.firstElementChild);
    oldMenu.replaceWith(menu);
    document.querySelector('#trigger').setAttribute('aria-controls', menu.id);
  });
  await p.locator('#replacement > [data-palboo-model-dial]').waitFor();
  assert.equal(await dial.count(), 1);
  await down(3);
  await point(3, 0);
  await p.mouse.up();
  await p.waitForFunction(() => calls.length === 1);
  assert.equal(await p.evaluate(() => calls[0].selection.model), 'id3');
});

test('late capabilities recover but conflicting checks and stale input targets fail closed', async (t) => {
  const { p, dial, rows } = await fixture(t);
  await p.keyboard.press('Escape');
  await installRecommendedPicker(p);
  await p.evaluate(() => {
    picker.serviceTierOptionsLoading = true;
  });
  await p.locator('#trigger').click();
  await p.waitForTimeout(130);
  assert.equal(await dial.count(), 0);
  await p.evaluate(() => {
    picker.serviceTierOptionsLoading = false;
  });
  await dial.waitFor();
  await rows.nth(1).evaluate((r) => r.setAttribute('aria-checked', 'true'));
  await dial.waitFor({ state: 'detached' });
  await p.waitForTimeout(150);
  assert.equal(await dial.count(), 0);
  await p.evaluate(() => {
    window.token = 'new-input';
  });
  await rows.nth(1).evaluate((r) => r.setAttribute('aria-checked', 'false'));
  await p.waitForTimeout(200);
  assert.equal(await dial.count(), 0);
  await p.keyboard.press('Escape');
  await p.evaluate(() => {
    picker.defaultOptionIndex = 1;
  });
  await p.locator('#trigger').click();
  await p.waitForTimeout(180);
  assert.equal(await dial.count(), 0);
  await p.evaluate(() => stopDial());
  assert.equal(await p.evaluate(() => document.adoptedStyleSheets.length), 0);
  assert.deepEqual(await p.evaluate(() => calls), []);
});

test('a delayed picker stops polling, wakes on a local change and cannot reattach after Escape', async (t) => {
  const { p, dial, rows } = await fixture(t);
  await p.keyboard.press('Escape');
  await p.evaluate(() => {
    const api = window.__palbooModelControl;
    const read = api.snapshot;
    picker.serviceTierOptionsLoading = true;
    window.reads = 0;
    api.snapshot = () => {
      reads++;
      return read();
    };
  });
  await p.locator('#trigger').click();
  await p.waitForTimeout(1550);
  const reads = await p.evaluate(() => window.reads);
  assert.ok(reads > 0 && reads < 16);
  await p.waitForTimeout(270);
  assert.equal(await p.evaluate(() => window.reads), reads);
  assert.equal(await dial.count(), 0);
  await p.evaluate(() => {
    picker.serviceTierOptionsLoading = false;
  });
  await rows.nth(1).hover();
  await dial.waitFor();
  assert.equal(await dial.count(), 1);
  await p.keyboard.press('Escape');
  await p.evaluate(() => {
    window.hold = true;
    const api = window.__palbooModelControl;
    const read = api.snapshot;
    api.snapshot = async () => {
      const snapshot = await read();
      if (hold) await new Promise((resolve) => (window.resume = resolve));
      return snapshot;
    };
  });
  await p.locator('#trigger').click();
  await p.waitForFunction(() => typeof window.resume === 'function');
  await p.keyboard.press('Escape');
  await p.evaluate(() => {
    hold = false;
    resume();
  });
  await p.waitForTimeout(160);
  assert.equal(await dial.count(), 0);
  assert.equal(await p.evaluate(() => document.adoptedStyleSheets.length), 0);
  await p.locator('#trigger').click();
  await dial.waitFor();
  assert.equal(await dial.count(), 1);
});

test('only a user dismissal cancels a pending dial refresh', async (t) => {
  const { p, dial, down, point } = await fixture(t);
  await p.evaluate(() => {
    window.__palbooModelControl.apply = async (command, menu, signal) => {
      window.dialSignal = signal;
      calls.push(command);
      menu.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
      await new Promise((resolve) => (window.done = resolve));
      return { status: 'success' };
    };
  });
  for (const outside of [false, true]) {
    await down(2);
    await point(2, 1);
    await p.mouse.up();
    await p.waitForFunction(() => typeof window.done === 'function');
    if (outside) await p.mouse.click(4, 4);
    assert.equal(await p.evaluate(() => window.dialSignal.aborted), outside);
    if (outside) {
      assert.equal(await p.locator('[data-palboo-features-root="model-dial-hold"]').count(), 0);
      assert.equal(await p.evaluate(() => document.adoptedStyleSheets.length), 0);
    }
    await p.evaluate(() => {
      window.done();
      delete window.done;
    });
    if (!outside) await dial.waitFor();
  }
  await p.waitForTimeout(150);
  assert.equal(await dial.count(), 0);
  assert.equal(await p.evaluate(() => window.calls.length), 2);
  assert.equal(await p.evaluate(() => document.adoptedStyleSheets.length), 0);
});

test('a partial effort change reports the verified selection, not the preview', async (t) => {
  const { p, rows, dial } = await fixture(t);
  await p.addStyleTag({ content: '#trigger{position:fixed;right:50px;bottom:24px}' });
  await p.evaluate(() => {
    window.__palbooModelControl.apply = async (command) => {
      calls.push(command);
      return {
        status: 'partial',
        snapshot: { target: command.target, current: { ...command.selection, reasoning: 'high' } },
      };
    };
  });
  await previewRow(rows, dial, 2);
  const r = await dial.locator('.level').nth(4).boundingBox();
  await p.mouse.click(r.x + r.width / 2, r.y + r.height / 2);
  assert.equal(
    await p.locator('.palboo-feedback-content').innerText(),
    'Max wasn’t applied. Model 2 is set to High.',
  );
  const popup = await p.locator('.palboo-feedback').boundingBox();
  const trigger = await p.locator('#trigger').boundingBox();
  assert.ok(popup.y + popup.height <= trigger.y);
  await p.locator('#trigger').click({ trial: true });
  assert.equal(await p.evaluate(() => calls.length), 1);
});

test('a failed gesture keeps a still-open menu usable and never replays the write', async (t) => {
  const { p, dial, point, down } = await fixture(t);
  await p.evaluate(() => {
    window.__palbooModelControl.apply = async (command) => {
      calls.push(command);
      return { status: 'failed' };
    };
  });
  const original = await dial.elementHandle();
  await down(3);
  await point(3, 0);
  await p.mouse.up();
  await p.waitForFunction((node) => !node.isConnected, original);
  await dial.waitFor();
  assert.equal(await p.evaluate(() => calls.length), 1);
  assert.equal(await dial.count(), 1);
  assert.equal(await p.locator('.palboo-feedback-content').count(), 1);
  await p.keyboard.press('Escape');
  assert.equal(await p.locator('.palboo-feedback-content').count(), 0);
  assert.equal(await p.evaluate(() => document.adoptedStyleSheets.length), 0);
});

test('returning focus restores only an open advanced picker belonging to the same trigger', async (t) => {
  const { p, dial } = await fixture(t);
  await p.evaluate(() => window.dispatchEvent(new Event('blur')));
  assert.equal(await dial.count(), 0);
  await p.evaluate(() => window.dispatchEvent(new Event('focus')));
  await dial.waitFor();
  assert.equal(await dial.count(), 1);
  await p.keyboard.press('Escape');
  assert.equal(await dial.count(), 0);
  await p.evaluate(() => window.dispatchEvent(new Event('focus')));
  await p.waitForTimeout(95);
  assert.equal(await dial.count(), 0);
  await p.locator('#trigger').click();
  await dial.waitFor();
  await p.evaluate(() => {
    window.dispatchEvent(new Event('blur'));
    document.querySelector('#list').setAttribute('aria-labelledby', 'someone-else');
    window.dispatchEvent(new Event('focus'));
  });
  await p.waitForTimeout(95);
  assert.equal(await dial.count(), 0);
  assert.equal(await p.evaluate(() => document.adoptedStyleSheets.length), 0);
});

test('saved effort layout is applied per model; a hidden current grade stays readable', async (t) => {
  const { p, dial, rows, down } = await fixture(t);
  await p.keyboard.press('Escape');
  await p.evaluate(() => {
    window.hiddenLevels = ['none', 'low', 'medium'];
    picker.models[0].reasoning.unshift('none');
    picker.powerSelections.push({ model: 'id0', reasoningEffort: 'none' });
    picker.models[1].reasoning = ['low', 'medium', 'high', 'max', 'persistent'];
  });
  await p.locator('#trigger').click();
  await dial.waitFor();
  const labels = () => dial.locator('.level').allTextContents();
  assert.deepEqual(await labels(), ['High', 'Xhigh', 'Max', 'Ultra', '']);
  const initial = await dial.boundingBox();
  await previewRow(rows, dial, 1);
  assert.deepEqual(await labels(), ['High', 'Max', '']);
  assert.deepEqual(await dial.boundingBox(), initial);
  assert.deepEqual(await p.evaluate(() => [calls, clicks]), [[], 0]);
  await down(1);
  await p.keyboard.press('Escape');
  await p.mouse.up();
  await p.evaluate(() => {
    picker.reasoningEffort = 'medium';
    document.querySelector('#trigger').dataset.selectedReasoningEffort = 'medium';
  });
  await p.locator('#trigger').click();
  await dial.waitFor();
  assert.equal(await dial.locator('.level.active').innerText(), 'Medium');
  assert.deepEqual(await labels(), ['Medium', 'High', 'Xhigh', 'Max', 'Ultra', '']);
  assert.deepEqual(await p.evaluate(() => calls), []);
});

test('the Persistent switch updates the open dial and stays off across models and fallback levels', async (t) => {
  const { p, dial, rows } = await fixture(t);
  const labels = () => dial.locator('.level').allTextContents();
  assert.equal((await labels()).at(-1), '');
  await p.evaluate(() => {
    window.showPersistent = false;
    window.hiddenLevels = ['low', 'medium'];
    picker.models[1].reasoning = ['low', 'persistent'];
    picker.models[2].reasoning = ['high', 'max'];
    picker.reasoningEffort = 'persistent';
    window.dispatchEvent(new Event('palboo-model-preferences'));
  });
  await dial.waitFor();
  assert.deepEqual(await labels(), ['High', 'Xhigh', 'Max', 'Ultra']);
  await previewRow(rows, dial, 1);
  assert.deepEqual(await labels(), ['Low']);
  await previewRow(rows, dial, 2);
  assert.deepEqual(await labels(), ['High', 'Max']);
  await p.evaluate(() => {
    window.showPersistent = true;
    window.dispatchEvent(new Event('palboo-model-preferences'));
  });
  await dial.waitFor();
  assert.deepEqual(await labels(), ['High', 'Xhigh', 'Max', 'Ultra', '']);
  await previewRow(rows, dial, 2);
  assert.deepEqual(await labels(), ['High', 'Max']);
  assert.deepEqual(await p.evaluate(() => [calls, clicks]), [[], 0]);
});

test('twelve native efforts scroll in a window of eight with persistent pinned last', async (t) => {
  const { p, dial, board, rows } = await fixture(t);
  await p.keyboard.press('Escape');
  await p.evaluate(() => {
    const efforts = [
      'off',
      'none',
      'minimal',
      'low',
      'medium',
      'high',
      'xhigh',
      'max',
      'ultra',
      'extra1',
      'extra2',
      'persistent',
    ];
    picker.models[0].reasoning = efforts;
    picker.powerSelections = efforts.map((reasoningEffort) => ({ model: 'id0', reasoningEffort }));
  });
  await p.locator('#trigger').click();
  await dial.waitFor();
  assert.equal(await dial.locator('.level').count(), 8);
  assert.equal(await board.getAttribute('aria-valuemax'), '12');
  assert.equal(await dial.locator('.level').first().innerText(), 'Off');
  await rows.first().focus();
  await p.keyboard.press('ArrowRight');
  for (let i = 0; i < 13; i++) await p.keyboard.press('ArrowDown');
  assert.equal(await board.getAttribute('aria-valuenow'), '12');
  assert.equal(await dial.locator('.level').nth(6).innerText(), 'Extra2');
  assert.equal(await dial.locator('.level').last().locator('svg').count(), 1);
  for (let i = 0; i < 13; i++) await p.keyboard.press('ArrowUp');
  assert.equal(await board.getAttribute('aria-valuenow'), '1');
  assert.equal(await dial.locator('.level').last().locator('svg').count(), 1);
  assert.deepEqual(await p.evaluate(() => calls), []);
});

test('auxiliary model follows the identified Codex chat and rejects ordinary ChatGPT', async (t) => {
  const p = await browser.newPage();
  t.after(() => p.close());
  await p.route('http://dial.model-host.test/**', (route) =>
    route.fulfill({ body: '<!doctype html><body></body>' }),
  );
  await p.goto('http://dial.model-host.test/c/chat-a');
  await p.evaluate(installModelControlFixture, { records, options: { two: true, bridge: true } });
  await p.addScriptTag({ content: readFileSync('ui/codex/model.js', 'utf8') });
  const result = await p.evaluate(async () => {
    const control = window.__palbooModelControl;
    const panes = [...document.querySelectorAll('form[data-codex-composer-root]')];
    const [left, right] = panes.map((pane) => pane.querySelector('button'));
    const first = await control.currentCodexModel('chat-a');
    left.textContent = 'Beta medium';
    assertFixture(right, 'Alpha low');
    const switched = await control.currentCodexModel('chat-a');
    const other = await control.currentCodexModel('chat-b');
    const unknown = await control.currentCodexModel('absent');
    left.setAttribute('aria-label', 'Select ChatGPT model');
    const ordinary = await control.currentCodexModel('chat-a');
    const catalog = await control.codexCatalog(false);
    return {
      first,
      switched,
      other,
      unknown,
      ordinary,
      models: catalog.models.map((model) => model.id),
      opens: host.triggerEvents,
    };

    function assertFixture(node, expected) {
      if (node.textContent !== expected) throw Error('Unexpected second chat model');
    }
  });
  assert.deepEqual(result, {
    first: 'alpha',
    switched: 'beta',
    other: 'alpha',
    unknown: null,
    ordinary: null,
    models: ['alpha', 'beta'],
    opens: 0,
  });
});
