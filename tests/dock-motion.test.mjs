/* [INPUT]: Actual dock adapter/styles and a synthetic chat row.
 * [OUTPUT]: Reversible sidebar occupancy, stable live content, host-only input remeasurement, current-frame Dots and home opening, immediate keyboard/reduced motion and cleanup checks.
 * [POS]: Browser-only acceptance; no real chat or native capture.
 * [PROTOCOL]: Keep tests/AGENTS.md in sync. */
import test from 'node:test';
import assert from 'node:assert/strict';
import { build } from 'esbuild';
import { chromium } from 'playwright';
import { emulateMedia } from './browser-motion.mjs';

test('sidebar reveal keeps live content stable while chat gives way and reverses cleanly', async (t) => {
  const script = (
    await build({
      stdin: {
        resolveDir: process.cwd(),
        contents: `
import {createDock} from './ui/surfaces/embedded/dock';
import {installStyle} from './ui/surfaces/embedded/shell/install-styles';
installStyle();
const root=document.createElement('div');root.dataset.companionStepwiseRoot='true';
root.innerHTML='<textarea aria-label="面板草稿" style="width:100%;height:180px">保留草稿</textarea>';
window.original=root.firstChild;window.panel=root;
window.last=null;window.opened=false;
window.dock=createDock(value=>{window.last=value;root.style.display=value.status==='open'?'':'none'});
dock.attachRoot(root);
window.update=()=>dock.update({width:340,open:opened,detached:false,sidebarDots:true,sidebarNewChat:true});
window.toggle=()=>{opened=!opened;update()};
document.querySelector('#toggle').onclick=toggle;
update();
`,
      },
      bundle: true,
      write: false,
      loader: { '.css': 'text' },
      define: { PALBOO_DEVELOPMENT: 'true' },
    })
  ).outputFiles[0].text;
  const browser = await chromium.launch();
  t.after(() => browser.close());
  const page = await browser.newPage({ viewport: { width: 1100, height: 800 } });
  page.setDefaultTimeout(5000);
  const errors = [];
  page.on('pageerror', (e) => errors.push(e.message));
  await page.setContent(
    '<button id="toggle">切换</button><div class="app-shell-main-content-frame" style="height:700px"><div id="row" style="display:flex;height:100%"><main id="chat" style="flex:1;min-width:0"><div class="thread-scroll-container" style="height:450px">合成聊天</div><div class="ProseMirror" contenteditable="true">宿主草稿</div></main></div></div>',
  );
  await page.addScriptTag({ content: script });
  // A fixed right edge can leave the slot rectangle intact as the available chat width changes.
  const limitMatchesRow = () =>
    last.rect.maxWidth === Math.max(240, document.querySelector('#row').offsetWidth - 560);
  assert.equal(await page.evaluate(limitMatchesRow), true);
  await page.locator('#row').evaluate((row) => (row.style.marginLeft = '200px'));
  await page.waitForFunction(limitMatchesRow);
  await page.locator('#row').evaluate((row) => row.style.removeProperty('margin-left'));
  await page.waitForFunction(limitMatchesRow);
  const interactionReads = await page.evaluate(async () => {
    const row = document.querySelector('#row');
    const launcher = document.createElement('div');
    launcher.dataset.palbooLauncher = 'true';
    document.body.append(launcher);
    const shadow = launcher.attachShadow({ mode: 'open' });
    const entry = document.createElement('button');
    shadow.append(entry);
    const settle = async () => {
      await new Promise(requestAnimationFrame);
      await new Promise(requestAnimationFrame);
    };
    await settle();
    const measure = row.getBoundingClientRect;
    let reads = 0;
    row.getBoundingClientRect = function () {
      reads++;
      return measure.call(this);
    };
    async function count(target, type) {
      reads = 0;
      const EventType = type === 'focusin' ? FocusEvent : PointerEvent;
      target.dispatchEvent(new EventType(type, { bubbles: true, composed: true }));
      await settle();
      return reads;
    }
    try {
      const panelEditor = document.querySelector('[data-companion-stepwise-root] textarea');
      const chatEditor = document.querySelector('#chat .ProseMirror');
      const own = [],
        host = [];
      for (const type of ['focusin', 'pointerdown']) {
        own.push(await count(entry, type), await count(panelEditor, type));
        host.push(await count(chatEditor, type));
      }
      return { own, host };
    } finally {
      delete row.getBoundingClientRect;
      launcher.remove();
    }
  });
  assert.ok(
    interactionReads.host.every((n) => n > 0),
    'native chat interactions recheck the layout',
  );
  assert.deepEqual(interactionReads.own, [0, 0, 0, 0], 'Palboo controls keep the same host');
  const queuedUpdate = await page.evaluate(async () => {
    const thread = document.querySelector('#chat .thread-scroll-container');
    const added = document.createElement('div');
    const query = added.querySelector;
    let reads = 0;
    added.querySelector = function (selector) {
      reads++;
      return query.call(this, selector);
    };
    thread.append(added);
    await Promise.resolve();
    const idleReads = reads;
    added.remove();
    await new Promise(requestAnimationFrame);
    await new Promise(requestAnimationFrame);

    reads = 0;
    thread.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true }));
    thread.append(added);
    await Promise.resolve();
    const pendingReads = reads;
    const previous = document.querySelector('[data-palboo-dock]');
    previous.remove();
    await new Promise(requestAnimationFrame);
    const slots = [...document.querySelectorAll('[data-palboo-dock]')];
    added.remove();
    return { idleReads, pendingReads, recovered: slots.length === 1 && slots[0] !== previous };
  });
  assert.ok(queuedUpdate.idleReads > 0, 'idle mutations still check for a new host');
  assert.equal(queuedUpdate.pendingReads, 0, 'mutations do not repeat a queued host check');
  assert.ok(queuedUpdate.recovered, 'the queued check restores the removed slot');
  const samples = await page.evaluate(async () => {
    toggle();
    const samples = [];
    while (document.querySelector('[data-dock-motion]')) {
      const slot = document.querySelector('[data-palboo-dock]').getBoundingClientRect();
      samples.push({
        slot: slot.width,
        chat: document.querySelector('#chat').getBoundingClientRect().width,
        row: document.querySelector('#row').getBoundingClientRect().width,
        body: panel.getBoundingClientRect().width,
        inert: panel.inert,
      });
      await new Promise(requestAnimationFrame);
    }
    return samples;
  });
  assert.ok(
    samples.some((s) => s.slot > 1 && s.slot < 339),
    'opening has visible intermediate frames',
  );
  for (const s of samples) {
    assert.ok(Math.abs(s.chat + s.slot - s.row) < 1);
    assert.equal(s.body, 340);
    assert.equal(s.inert, true);
  }
  assert.equal(await page.getByLabel('面板草稿').inputValue(), '保留草稿');
  await page.evaluate(() => {
    toggle();
    document.querySelector('[data-palboo-dock]').getAnimations()[0].finish();
  });
  await page.waitForFunction(() => last.status === 'closed');
  const inside = await page.evaluate(() => {
    const workbench = document.createElement('div');
    workbench.className = 'csw-workbench';
    workbench.innerHTML =
      '<div class="csw-feature-header-actions"><button data-refresh="outline">Refresh</button></div>';
    panel.append(workbench);
    toggle();
    const slot = document.querySelector('[data-palboo-dock]');
    const motion = slot.getAnimations()[0];
    motion.pause();
    motion.currentTime = 120;
    const rect = slot.getBoundingClientRect();
    return { x: rect.right - 10, y: rect.top + 90 };
  });
  await page.mouse.move(inside.x, inside.y);
  // While the row's allocation is constant, the slot and chat trade exactly
  // the same width. A native sibling can also animate without DOM mutations.
  const geometry = await page.evaluate(async () => {
    const row = document.querySelector('#row');
    const slot = document.querySelector('[data-palboo-dock]');
    const motion = slot.getAnimations()[0];
    const frames = async () => {
      for (let i = 0; i < 4; i++) await new Promise(requestAnimationFrame);
    };
    const sibling = document.createElement('aside');
    sibling.style.cssText = 'order:-1;flex:0 0 auto;width:0';
    row.prepend(sibling);
    await frames();
    const limit = last.rect.maxWidth;
    const measure = row.getBoundingClientRect;
    let rowReads = 0;
    row.getBoundingClientRect = function () {
      rowReads++;
      return measure.call(this);
    };
    let nativeMotion;
    try {
      motion.currentTime = 70;
      await frames();
      const selfResizeReads = rowReads;
      nativeMotion = sibling.animate([{ width: '0px' }, { width: '100px' }], 200);
      nativeMotion.pause();
      nativeMotion.currentTime = 100;
      await frames();
      return { selfResizeReads, nativeWidthChange: limit - last.rect.maxWidth };
    } finally {
      delete row.getBoundingClientRect;
      nativeMotion?.cancel();
      sibling.remove();
      motion.currentTime = 120;
      await frames();
    }
  });
  assert.equal(geometry.nativeWidthChange, 50, 'native sibling resize updates the width limit');
  assert.equal(geometry.selfResizeReads, 0, 'the sliding slot does not remeasure its host row');
  const refresh = page.locator('[data-refresh="outline"]');
  assert.deepEqual(
    await refresh.evaluate(
      (button, { x, y }) => ({
        exposed: document.elementFromPoint(x, y) === button.closest('[data-palboo-dock]'),
        inert: !!button.closest('[inert]'),
        reveal: getComputedStyle(button).getPropertyValue('--feature-refresh-opacity').trim(),
      }),
      inside,
    ),
    { exposed: true, inert: true, reveal: '1' },
    'the hovered slot starts revealing controls while motion still blocks input',
  );
  await page.waitForFunction(() => {
    const button = document.querySelector('[data-refresh="outline"]');
    return panel.inert && Number(getComputedStyle(button).opacity) >= 0.5;
  });
  await page.mouse.move(8, 8);
  assert.equal(
    await refresh.evaluate((button) =>
      getComputedStyle(button).getPropertyValue('--feature-refresh-opacity').trim(),
    ),
    '0',
  );
  await page.mouse.move(inside.x, inside.y);
  await page.waitForFunction(() => {
    const button = document.querySelector('[data-refresh="outline"]');
    return (
      panel.inert &&
      getComputedStyle(button).getPropertyValue('--feature-refresh-opacity').trim() === '1'
    );
  });
  const afterReveal = await refresh.evaluate(async (button) => {
    const slot = button.closest('[data-palboo-dock]');
    const animation = slot.getAnimations()[0];
    animation.finish();
    await animation.finished;
    return {
      interactive: !button.closest('[inert]'),
      opacityTarget: getComputedStyle(button).getPropertyValue('--feature-refresh-opacity').trim(),
    };
  });
  assert.deepEqual(
    afterReveal,
    { interactive: true, opacityTarget: '1' },
    'a stationary pointer keeps controls visible as the opening animation releases input',
  );
  await page.mouse.move(8, 8);
  await page.waitForFunction(() => {
    const button = document.querySelector('[data-refresh="outline"]');
    return (
      !button.closest('[data-dock-hover-handoff]') &&
      getComputedStyle(button).getPropertyValue('--feature-refresh-opacity').trim() === '0'
    );
  });
  const clearedOnReverse = await page.evaluate(async () => {
    const slot = document.querySelector('[data-palboo-dock]');
    const finish = async () => {
      const motion = slot.getAnimations()[0];
      motion.finish();
      await motion.finished;
    };
    toggle();
    await finish();
    toggle();
    await finish();
    const handingOff = slot.hasAttribute('data-dock-hover-handoff');
    toggle();
    const cleared = !slot.hasAttribute('data-dock-hover-handoff');
    window.setTimeout(toggle, 65);
    return handingOff && cleared;
  });
  assert.equal(clearedOnReverse, true, 'closing during hover handoff clears it immediately');
  await page.waitForFunction(
    () => opened && !document.querySelector('[data-dock-motion]') && last.status === 'open',
  );
  assert.equal(await page.evaluate(() => panel.firstChild === original && !panel.inert), true);
  await page.locator('#toggle').focus();
  await page.keyboard.press('Enter');
  assert.equal(
    await page.evaluate(
      () => last.status === 'closed' && !document.querySelector('[data-dock-motion]'),
    ),
    true,
  );
  await emulateMedia(page, { reducedMotion: 'reduce' });
  await page.locator('#toggle').click();
  assert.equal(
    await page.evaluate(
      () => last.status === 'open' && !document.querySelector('[data-dock-motion]'),
    ),
    true,
  );
  await emulateMedia(page, { reducedMotion: 'no-preference' });
  await page.locator('#toggle').click();
  await page.setViewportSize({ width: 1000, height: 760 });
  await page.waitForFunction(
    () => last.status === 'closed' && !document.querySelector('[data-dock-motion]'),
  );
  // Reflow the visible chat throughout the reveal, but keep distant Palboo history in place.
  const history = await page.evaluate(() => {
    const scroll = document.querySelector('.thread-scroll-container');
    scroll.style.cssText = 'height:400px;overflow:auto';
    const section = document.createElement('section');
    section.dataset.palbooSideChat = 'transcript';
    for (let i = 0; i < 28; i++) {
      const message = document.createElement('p');
      message.textContent = 'Reading archived messages. '.repeat(30);
      section.append(message);
    }
    const native = document.createElement('div');
    native.style.height = '6000px';
    scroll.replaceChildren(section, native);
    scroll.scrollTop = scroll.scrollHeight;
    const height = section.offsetHeight;
    const beforeStart = document.timeline.currentTime;
    toggle();
    const animation = document.querySelector('[data-palboo-dock]').getAnimations()[0];
    const startsThisFrame =
      animation.startTime !== null &&
      animation.startTime >= beforeStart - 0.01 &&
      animation.startTime <= document.timeline.currentTime + 0.01;
    animation.pause();
    animation.currentTime = 120;
    return { height, count: section.childElementCount, startsThisFrame };
  });
  assert.equal(
    history.startsThisFrame,
    true,
    'first visible frame uses the current animation timeline',
  );
  const transcript = page.locator('section[data-palboo-side-chat="transcript"]');
  await page.waitForFunction(
    () => {
      const section = document.querySelector('section[data-palboo-side-chat="transcript"]');
      return !section.firstChild.checkVisibility({ contentVisibilityAuto: true });
    },
    null,
    { timeout: 1500 },
  );
  assert.equal(await transcript.evaluate((e) => e.offsetHeight), history.height);
  assert.equal(await transcript.locator('p').count(), history.count);
  await page.locator('.thread-scroll-container').evaluate((e) => {
    e.scrollTop = 0;
  });
  await page.waitForFunction(() => {
    const section = document.querySelector('section[data-palboo-side-chat="transcript"]');
    const first = section.firstElementChild;
    const r = first.getBoundingClientRect();
    return (
      first.checkVisibility({ contentVisibilityAuto: true }) &&
      first.contains(document.elementFromPoint(r.left + 4, r.top + 4))
    );
  });
  await page.evaluate(() =>
    document.querySelector('[data-palboo-dock]').getAnimations()[0].finish(),
  );
  await page.waitForFunction(() => !panel.inert);
  assert.equal(await transcript.evaluate((e) => getComputedStyle(e).contentVisibility), 'visible');
  assert.ok((await transcript.evaluate((e) => e.offsetHeight)) > history.height);
  await page.locator('.thread-scroll-container').evaluate((e) => {
    e.scrollTop = e.scrollHeight;
  });
  const originalTranscript = await transcript.elementHandle();
  const changedChat = await page.evaluate(() => {
    const old = document.querySelector('#chat');
    const section = old.querySelector('[data-palboo-side-chat="transcript"]');
    const animation = () => document.querySelector('[data-palboo-dock]').getAnimations()[0];
    toggle();
    animation().pause();
    animation().currentTime = 90;
    const reversing = getComputedStyle(section).contentVisibility === 'auto';
    toggle();
    const reopening = getComputedStyle(section).contentVisibility === 'auto';
    const next = document.createElement('main');
    next.style.cssText = old.style.cssText;
    next.innerHTML =
      '<div class="thread-scroll-container" style="height:400px">Next chat</div><textarea class="ProseMirror"></textarea>';
    old.replaceWith(next);
    return { reversing, reopening };
  });
  assert.deepEqual(changedChat, { reversing: true, reopening: true });
  await page.waitForFunction(() => !panel.inert && last.status === 'open');
  assert.equal(
    await originalTranscript.evaluate((e) => e.hasAttribute('data-palboo-dock-reflow')),
    false,
  );
  assert.equal(
    await originalTranscript.evaluate((e) =>
      e.style.getPropertyValue('--palboo-history-block-size'),
    ),
    '',
  );
  assert.equal(await originalTranscript.evaluate((e) => e.childElementCount), history.count);
  assert.equal(await page.locator('[data-palboo-dock-reflow]').count(), 0);
  await page.evaluate(() => dock.destroy());
  await page.setViewportSize({ width: 1080, height: 780 });
  assert.equal(await page.locator('[data-palboo-dock]').count(), 0);
  assert.equal(await page.evaluate(() => panel.inert), false);
  for (const [scene, attributes] of [
    ['Dots', 'class="messaging-root messaging-embedded" data-codex-composer-root'],
    ['Home', 'data-home-feed-composer data-codex-composer-root'],
  ]) {
    await page.goto('about:blank');
    await page.setContent(
      `<button id="toggle">切换</button><div class="app-shell-main-content-frame" style="height:700px"><div style="display:flex;height:100%"><main style="flex:1;min-width:0"><div ${attributes}><div class="ProseMirror" contenteditable="true">${scene} 草稿</div></div></main></div></div>`,
    );
    await page.addScriptTag({ content: script });
    const reveal = await page.evaluate(() => {
      const slot = document.querySelector('[data-palboo-dock]');
      const before = document.timeline.currentTime;
      toggle();
      const opening = slot.getAnimations()[0];
      return {
        startsThisFrame:
          opening.startTime !== null &&
          // The two Web Animations clocks can round the same frame differently.
          opening.startTime >= before - 0.01 &&
          opening.startTime <= document.timeline.currentTime + 0.01,
        duration: opening.effect.getTiming().duration,
        inert: panel.inert,
      };
    });
    assert.deepEqual(
      reveal,
      { startsThisFrame: true, duration: 220, inert: true },
      `${scene} opens on the current timeline and protects controls throughout its reveal`,
    );
    await page.waitForFunction(() => !panel.inert && last.status === 'open');
    assert.equal(await page.locator('[contenteditable=true]').innerText(), `${scene} 草稿`);
    await page.evaluate(() => dock.destroy());
  }
  assert.deepEqual(errors, []);
});
