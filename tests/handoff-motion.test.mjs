/* [INPUT]: Real workbench layout/mounts, synthetic feature snapshots and handoff owners.
 * [OUTPUT]: Bounded first reads, optional agent preview, one rollback notice, native standby wake and standby isolation, hover cancellation and immediate whole-surface pickup preserve drafts and scroll, with a read-only first frame, cold presentation versus hidden reload, visible landing pixels independent from Stepwise, unlock at landing and reduced motion.
 * [POS]: Browser-only acceptance; no host data or native capture.
 * [PROTOCOL]: 变更时更新此头部，然后检查 AGENTS.md。 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { build } from 'esbuild';
import { chromium } from 'playwright';

test('long host frames cannot skip the move or separate the toolbar from chat space', async (t) => {
  const script = await build({
    entryPoints: ['ui/surfaces/embedded/shell/placement-motion.js'],
    bundle: true,
    globalName: 'placement',
    write: false,
  });
  const browser = await chromium.launch();
  t.after(() => browser.close());
  const page = await browser.newPage({ reducedMotion: 'no-preference' });
  await page.setContent(`
    <div id="surface" data-open="true" style="width:640px;height:600px;border-radius:25px">
      <div class="csw-workbench" style="padding-top:12px"></div>
    </div>
    <aside id="slot" style="width:500px"></aside>`);
  await page.addScriptTag({ content: script.outputFiles[0].text });
  const frames = await page.evaluate(async () => {
    // Deliver the new page's initial viewport resize before installing
    // the real resize-to-cancel handler that the motion test exercises.
    await new Promise(requestAnimationFrame);
    const surface = document.querySelector('#surface');
    const workspace = surface.firstElementChild;
    const slot = document.querySelector('#slot');
    const motion = placement.installPlacementMotion({
      popover: surface,
      glass: surface,
      panel: surface,
    });
    motion.capture('overlay');
    const from = motion.capture('sidebar');
    surface.style.width = '500px';
    surface.style.borderRadius = '0';
    workspace.style.paddingTop = '0';
    let released = 0;
    motion.play(from, { slot, width: 500, scale: 1, release: () => released++ });
    const animations = [surface, workspace, slot].map((node) => node.getAnimations()[0]);
    const times = [];
    // Advance the browser timelines without blocking the test machine. Sample
    // after the controller has run, at the point the next frame would paint.
    for (const jump of [205, 320]) {
      for (const animation of animations) animation.currentTime = jump;
      await new Promise(requestAnimationFrame);
      times.push(animations.map((a) => Math.round(a.currentTime)));
    }
    for (let i = 0; i < 90 && !released; ++i) await new Promise(requestAnimationFrame);
    const result = { times, released, remaining: document.getAnimations().length };
    motion.destroy();
    return result;
  });
  assert.deepEqual(frames.times, [
    [32, 32, 32],
    [64, 64, 64],
  ]);
  assert.equal(frames.released, 1);
  assert.equal(frames.remaining, 0);
});

test('workbench moves as one surface without repeated pending text or lost draft nodes', async (t) => {
  const script = (
    await build({
      stdin: {
        resolveDir: process.cwd(),
        contents: `
import {mountFeature} from './ui/surfaces/workspace/mount';
import {installFeatureLayout} from './ui/surfaces/workspace/layout';
import {installHandoffMotion} from './ui/surfaces/workspace/handoff';
import {installStyle} from './ui/surfaces/embedded/shell/install-styles';
import {workbenchHeadHtml} from './ui/surfaces/workspace/chrome';
installStyle();
const root=document.querySelector('#workbench');root.innerHTML=workbenchHeadHtml();
window.motion=installHandoffMotion(root);window.calls=[];
const request=async input=>{
 calls.push(structuredClone(input));
 if(input.op==='read')return {snapshot:{viewToken:'synthetic',quickPromptToken:'phrases',settings:{quickPromptsEnabled:true,quickPrompts:[{label:'继续',prompt:'继续'}],configurationRevision:1},display:{promptClickMode:'fill'},bridgeStatus:'ready',outlineStatus:'ready',outlineItems:[],prompts:[]}};
 return {};
};
const entries=['prompts','outline'].map(id=>({id,owner:id,placement:'sidebar',open:true,view:{},reveal:1}));
window.items=entries.map(entry=>{
 const node=document.createElement('div');node.style.cssText='height:100%;min-height:0';
 return {id:entry.id,node,active:true,mount:mountFeature(node,entry,entry.owner,'sidebar',request,()=>{})};
});

const layout=installFeatureLayout(root,{save:async()=>{},error:e=>{throw e}});
layout.update(items,'sidebar',{axis:'vertical',groups:entries.map(e=>({ids:[e.id],active:e.id,weight:1}))},null,'prompts',1);
motion.update('sidebar',null);
window.move=()=>{entries.forEach((entry,i)=>items[i].mount.update({...entry,pending:{owner:entry.id+'new',placement:'desktop',ready:false}}));motion.update('sidebar','desktop')};
window.cancel=()=>{entries.forEach((entry,i)=>items[i].mount.update(entry));motion.update('sidebar',null)};
window.returnInside=()=>{motion.update('desktop',null);motion.update('desktop','sidebar');motion.update('sidebar',null)};
window.destroy=()=>{motion.destroy();items.forEach(item=>item.mount.dispose());layout.destroy()};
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
  const page = await browser.newPage({ viewport: { width: 580, height: 700 } });
  page.setDefaultTimeout(5000);
  const errors = [];
  page.on('pageerror', (e) => errors.push(e.message));
  await page.setContent(
    '<div data-palboo-dock data-expanded="true"><div data-companion-stepwise-root="true" data-workbench="true" style="position:fixed;inset:12px;pointer-events:auto"><div id="workbench" class="csw-workbench"></div></div></div>',
  );
  await page.addScriptTag({ content: script });
  await page.getByRole('button', { name: '添加快捷指令', exact: true }).click();
  await page.getByLabel('快捷指令内容', { exact: true }).fill('切换期间保留的草稿');
  const before = await page.getByLabel('快捷指令内容', { exact: true }).boundingBox();
  await page.evaluate(() => {
    window.draft = items[0].node.shadowRoot.querySelector('textarea');
    window.originalNode = items[0].node;
  });
  await page.evaluate(() => move());
  await page.waitForFunction(() => calls.some((c) => c.op === 'handoff'));
  assert.equal(await page.locator('#workbench').getAttribute('aria-busy'), 'true');
  assert.equal(await page.locator('#workbench').evaluate((node) => node.inert), true);
  assert.equal(await page.getByText('正在移到新位置…', { exact: true }).count(), 0);
  assert.equal(await page.locator('[role=status]').filter({ hasText: '正在切换位置…' }).count(), 1);
  assert.equal(await page.evaluate(() => items[0].node === originalNode), true);
  const after = await page.getByLabel('快捷指令内容', { exact: true }).boundingBox();
  assert.ok(Math.abs(before.height - after.height) < 5, 'pending state adds no text row');
  await page.waitForFunction(() => !document.querySelector('#workbench').getAnimations().length);
  assert.equal(
    await page.locator('#workbench').evaluate((node) => getComputedStyle(node).transform),
    'none',
  );
  assert.equal(
    await page.locator('#workbench').evaluate((node) => getComputedStyle(node).opacity),
    '1',
    'waiting for the native window must not park content in a dimmed state',
  );
  await page.evaluate(() => cancel());
  await page.waitForFunction(() => {
    const node = document.querySelector('#workbench');
    return !node.inert && getComputedStyle(node).transform === 'none';
  });
  assert.equal(await page.locator('#workbench').evaluate((node) => node.inert), false);
  assert.equal(
    await page.getByLabel('快捷指令内容', { exact: true }).inputValue(),
    '切换期间保留的草稿',
  );
  assert.equal(
    await page.locator('#workbench').evaluate((node) => getComputedStyle(node).transform),
    'none',
  );
  assert.equal(
    await page.getByText('未能切换位置，请重试。', { exact: true }).count(),
    0,
    'individual panes must not report a workspace rollback',
  );
  await page.evaluate(() => returnInside());
  assert.equal(
    await page.locator('#workbench').evaluate((node) => node.getAnimations().length),
    0,
    'native landing does not start a second scale animation',
  );
  await page.evaluate(() => move());
  await page.setViewportSize({ width: 340, height: 620 });
  await page.waitForFunction(
    () => document.querySelector('#workbench').getAnimations().length === 0,
  );
  await page.evaluate(() => cancel());
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await page.evaluate(() => move());
  assert.equal(await page.locator('#workbench').evaluate((node) => node.getAnimations().length), 0);
  await page.evaluate(() => cancel());
  await page.emulateMedia({ reducedMotion: 'no-preference' });
  await page.keyboard.press('Alt+Enter');
  await page.evaluate(() => move());
  assert.equal(await page.locator('#workbench').evaluate((node) => node.getAnimations().length), 0);
  await page.evaluate(() => destroy());
  assert.equal(await page.locator('#workbench').getAttribute('data-handoff'), null);
  assert.equal(await page.locator('#workbench').evaluate((node) => node.inert), false);
  assert.deepEqual(errors, []);
});

test('a standby WebView only mounts after adoption and closes on expiry', async (t) => {
  const { outputFiles } = await build({
    entryPoints: ['ui/surfaces/main.ts'],
    bundle: true,
    write: false,
    loader: { '.css': 'text' },
    define: { 'process.env.NODE_ENV': '"production"', PALBOO_DEVELOPMENT: 'true' },
    jsx: 'automatic',
  });
  const browser = await chromium.launch();
  t.after(() => browser.close());
  for (const adopt of [false, true]) {
    const page = await browser.newPage();
    page.setDefaultTimeout(4000);
    const errors = [];
    page.on('pageerror', (e) => errors.push(e.message));
    await page.setContent('<div id="root"></div>');
    await page.evaluate(() => {
      location.hash = 'feature=main&lease=warm-fixture';
      window.ops = [];
      window.ipc = { postMessage: (raw) => ops.push(JSON.parse(raw).kind) };
      window.fetch = async (path, options) => {
        if (path !== '/api/features') return new Promise(() => {});
        const { op, lease } = JSON.parse(options.body);
        ops.push(op);
        if (op !== 'main-await') return new Promise(() => {});
        if (lease !== 'warm-fixture') throw Error('wrong lease');
        return await new Promise((resolve) => {
          window.finish = (ok) =>
            resolve(new Response(JSON.stringify({ ok }), { status: ok ? 200 : 409 }));
        });
      };
    });
    await page.addScriptTag({ content: outputFiles[0].text });
    assert.deepEqual(await page.evaluate(() => ops), ['main-await']);
    assert.equal(await page.locator('.csw-workbench').count(), 0);
    await page.evaluate((ok) => finish(ok), adopt);
    await page.waitForFunction((ok) => ops.includes(ok ? 'main-window' : 'close'), adopt);
    assert.equal(await page.locator('.csw-workbench').count(), adopt ? 1 : 0);
    if (!adopt) assert.deepEqual(await page.evaluate(() => ops), ['main-await', 'close']);
    assert.deepEqual(errors, []);
    await page.close();
  }
  // A hidden WebView may never run a fetch continuation. Native approval must be sufficient.
  const page = await browser.newPage();
  await page.route('http://127.0.0.1:47990/**', (route) =>
    route.fulfill({ contentType: 'text/html', body: '<div id="root"></div>' }),
  );
  await page.goto('http://127.0.0.1:47990/#feature=main&lease=warm-fixture&token=fixture');
  await page.evaluate(() => {
    window.__palbooNativeStandby = true;
    window.ops = [];
    window.ipc = {
      postMessage(raw) {
        const { kind, page } = JSON.parse(raw);
        ops.push(kind);
        if (kind === 'standby-loaded') window.documentId = page;
      },
    };
    window.fetch = (path, options) => {
      if (path === '/api/features') ops.push(JSON.parse(options.body).op);
      return new Promise(() => {});
    };
  });
  await page.addScriptTag({ content: outputFiles[0].text });
  assert.deepEqual(await page.evaluate(() => ops), ['standby-loaded']);
  assert.equal(await page.evaluate(() => location.hash), '#feature=main&lease=warm-fixture');
  assert.equal(await page.evaluate(() => sessionStorage.getItem('companion-token')), 'fixture');
  assert.equal(await page.locator('.csw-workbench').count(), 0);
  await page.evaluate(() =>
    window.dispatchEvent(new Event(`palboo-standby-approved-${window.documentId + 1}`)),
  );
  assert.equal(await page.locator('.csw-workbench').count(), 0);
  const after = await page.evaluate(() => {
    const current = `palboo-standby-approved-${window.documentId}`;
    window.dispatchEvent(new Event(current));
    window.dispatchEvent(new Event(current));
    return ops;
  });
  assert.equal(after.includes('main-await'), false);
  assert.equal(after.filter((op) => op === 'main-window').length, 1);
  assert.equal(after.includes('ready'), false);
  assert.equal(await page.locator('.csw-workbench').count(), 1);
});

test('the landing rim stays visible after handoff while Stepwise keeps its own sweep', async (t) => {
  const bundle = await build({
    stdin: {
      resolveDir: process.cwd(),
      contents: `
import { installStyle } from './ui/surfaces/embedded/shell/install-styles';
import { triggerCompletionBeam } from './ui/surfaces/embedded/shell/shell';
import { shellState } from './ui/codex/runtime/state';
import { installHandoffMotion } from './ui/surfaces/workspace/handoff';
installStyle();
shellState.popover = document.querySelector('.csw-popover');
window.beam = triggerCompletionBeam;
window.motion = installHandoffMotion(document.querySelector('.csw-workbench'));
`,
    },
    write: false,
    loader: { '.css': 'text' },
    bundle: true,
    define: { PALBOO_DEVELOPMENT: 'true' },
  });
  const browser = await chromium.launch();
  t.after(() => browser.close());
  const page = await browser.newPage({ reducedMotion: 'no-preference' });
  await page.setContent(`
    <div data-companion-stepwise-root="true" data-workbench="true">
      <div class="csw-popover" data-morphing="false" data-open="true" style="width:320px;height:540px">
        <div class="csw-material-layer"><div class="csw-completion-beam"></div></div>
        <section class="csw-panel"><div class="csw-workbench"><button>Test</button></div></section>
      </div>
    </div>`);
  await page.addScriptTag({ content: bundle.outputFiles[0].text });
  const results = await page.evaluate(() => {
    const surface = document.querySelector('.csw-popover');
    const panel = surface.querySelector('.csw-panel');
    const root = surface.parentElement;
    const rim = () => panel.querySelector('.csw-workbench-landing');
    const sweep = () =>
      document.getAnimations().find((a) => a.animationName === 'csw-completion-beam-sweep');
    beam(0);
    const empty = !sweep();
    beam(2);
    const original = sweep();
    original.pause();
    const samples = [];
    for (const placement of ['sidebar', 'overlay']) {
      root.dataset.dockMounted = String(placement === 'sidebar');
      root.style.setProperty('--csw-text', placement === 'sidebar' ? '#242424' : '#eeeeee');
      motion.update(placement, null);
      motion.land();
      const line = rim();
      const style = getComputedStyle(line);
      const anim = line.getAnimations()[0];
      const timing = anim.effect.getTiming();
      anim.pause();
      const opacity = [0, 70, 150, 245, 345, 490, 560].map((ms) => {
        anim.currentTime = ms - timing.delay;
        return Number(style.opacity);
      });
      const bounds = (node) => JSON.stringify(node.getBoundingClientRect());
      samples.push({
        duration: timing.duration,
        opacity,
        radius: style.borderRadius,
        border: style.borderTopWidth,
        pointer: style.pointerEvents,
        inset: bounds(panel) === bounds(line),
        transforms: [
          style.transform,
          getComputedStyle(panel).transform,
          getComputedStyle(surface).transform,
        ],
        interactive: !panel.querySelector('.csw-workbench').inert,
      });
      motion.update(placement, placement === 'overlay' ? 'sidebar' : 'overlay');
      if (rim()) throw Error('new placement did not cancel the old pulse');
    }
    motion.update('overlay', null);
    motion.land(Date.now() - 560);
    motion.land(Date.now() + 500);
    surface.dataset.open = 'false';
    motion.land();
    const skipped = !rim();
    surface.dataset.open = 'true';
    motion.land(Date.now() - 150);
    const continued = rim().getAnimations()[0];
    const delay = continued.effect.getTiming().delay;
    continued.pause();
    continued.currentTime = 0;
    const continuedOpacity = Number(getComputedStyle(rim()).opacity);
    return {
      empty,
      samples,
      skipped,
      delay,
      continuedOpacity,
      original: original === sweep(),
      sweepMs: original.effect.getTiming().duration,
    };
  });
  assert.ok(results.empty && results.original && results.skipped);
  assert.equal(results.sweepMs, 900);
  assert.ok(results.delay <= -150 && results.continuedOpacity >= 0.8);
  for (const [index, { opacity, ...properties }] of results.samples.entries()) {
    assert.deepEqual(properties, {
      duration: 560,
      radius: index ? '25px' : '0px',
      border: '2px',
      pointer: 'none',
      inset: true,
      transforms: ['none', 'none', 'none'],
      interactive: true,
    });
    const [start, moving, arrival, hold, visible, fade, end] = opacity;
    assert.equal(start, 0);
    assert.ok(moving > 0 && moving < arrival && arrival >= 0.85);
    assert.ok(arrival >= hold && hold >= 0.8 && visible >= 0.5);
    assert.ok(hold > visible && visible > fade && fade > 0);
    assert.equal(end, 0);
  }
  // Read the composited pixels, including clipping and stacking. Computed opacity
  // alone can't tell whether the returning workbench has a visible rim.
  for (const dark of [false, true]) {
    const clip = await page.evaluate((dark) => {
      beam(0);
      motion.cancelLanding();
      const panel = document.querySelector('.csw-panel');
      const root = panel.closest('[data-companion-stepwise-root]');
      root.dataset.dockMounted = String(!dark);
      root.style.setProperty('--csw-text', dark ? '#eee' : '#1a1c1f');
      root.style.setProperty('--csw-accent', dark ? '#b89cfb' : '#a67df2');
      panel.style.background = dark ? '#28292f' : '#fff';
      motion.land();
      const pulse = panel.querySelector('.csw-workbench-landing').getAnimations()[0];
      pulse.pause();
      window.seekLanding = (ms) => {
        pulse.currentTime = ms - pulse.effect.getTiming().delay;
      };
      const { x, y, height } = panel.getBoundingClientRect();
      return { x, y: y + height / 2, width: 32, height: 1 };
    }, dark);
    const pixels = async (ms) => {
      await page.evaluate((ms) => window.seekLanding(ms), ms);
      const bytes = await page.screenshot({ clip, scale: 'css' });
      return page.evaluate(
        async (bytes) => {
          const bitmap = await createImageBitmap(
            new Blob([new Uint8Array(bytes)], { type: 'image/png' }),
          );
          const ctx = document.createElement('canvas').getContext('2d');
          ctx.drawImage(bitmap, 0, 0);
          bitmap.close();
          return [...ctx.getImageData(0, 0, 32, 1).data];
        },
        [...bytes],
      );
    };
    const plain = await pixels(0);
    for (const ms of [150, 345]) {
      const lit = await pixels(ms);
      const delta = (x) =>
        Math.max(...[0, 1, 2].map((c) => Math.abs(lit[4 * x + c] - plain[4 * x + c])));
      assert.ok(delta(0) > 60 && delta(1) > 60, 'both edge pixels stay visible after the handoff');
      assert.ok(delta(5) > 9 && delta(24) < 4, 'soft inner light stays outside the reading area');
    }
    assert.deepEqual(await pixels(560), plain);
  }
  const rim = page.locator('.csw-workbench-landing');
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await rim.waitFor({ state: 'detached' });
  await page.evaluate(() => {
    beam(2);
    motion.land();
  });
  assert.equal(await rim.count(), 0);
  assert.equal(await page.locator('[data-completion-beam=true]').count(), 0);
  await page.emulateMedia({ reducedMotion: 'no-preference' });
  assert.ok(await page.evaluate(() => motion.land()));
  await rim.waitFor({ state: 'detached' });
  await page.evaluate(() => {
    motion.land();
    motion.destroy();
    motion.land();
  });
  assert.equal(await rim.count(), 0);
});

test('a closed, hidden or empty surface cannot supply the desktop pickup frame', async (t) => {
  const { outputFiles } = await build({
    entryPoints: ['ui/surfaces/workspace/handoff.js'],
    bundle: true,
    write: false,
    globalName: 'handoff',
  });
  const browser = await chromium.launch();
  t.after(() => browser.close());
  const page = await browser.newPage({ reducedMotion: 'no-preference' });
  await page.setContent(
    '<div class="csw-popover" style="width:320px;height:540px"><div id="surface"></div></div>',
  );
  await page.addScriptTag({ content: outputFiles[0].text });
  const results = await page.evaluate(() => {
    const root = document.querySelector('#surface'),
      outer = root.parentElement;
    const motion = handoff.installHandoffMotion(root);
    const frames = [];
    for (const [open, css] of [
      ['false', ''],
      ['true', 'display:none'],
      ['true', 'visibility:hidden'],
      ['true', 'width:0'],
    ]) {
      outer.dataset.open = open;
      outer.style.cssText = 'width:320px;height:540px;' + css;
      motion.update('sidebar', 'desktop');
      frames.push([outer.getAnimations().length, !!motion.pickup()]);
      motion.update('sidebar', null);
    }
    outer.style.width = '320px';
    motion.update('sidebar', 'desktop');
    outer.dataset.open = 'false';
    frames.push([outer.getAnimations().length, !!motion.pickup()]);
    motion.destroy();
    return frames;
  });
  assert.deepEqual(results, [
    [0, false],
    [0, false],
    [0, false],
    [0, false],
    [1, false],
  ]);
});

test('embedded switching coalesces repeated clicks and clears only its previous error', async (t) => {
  const script = (
    await build({
      stdin: {
        resolveDir: process.cwd(),
        contents: `
import {startFeatureHost,stopFeatureHost,renderFeatureShell,popoutSelectedFeature,featureTransitioning,featurePlacement,independentFeatures,desktopPickup,controlWorkbench} from './ui/surfaces/embedded/features';
import {shellState,runtimeState} from './ui/codex/runtime/state';
import {onSignal} from './ui/codex/runtime/signals';
import {installStyle} from './ui/surfaces/embedded/shell/install-styles';
installStyle();shellState.panel=document.querySelector('#panel');
window.fixture={mainManaged:true,mainPlacement:'overlay',returnPlacement:'overlay',pendingPlacement:null,features:[{id:'prompts',desktopSupported:true,owner:'source',placement:'overlay',open:true,size:[840,620],view:{},reveal:1,pending:null}],appearance:{themes:{}}};
fixture.features.push({...fixture.features[0],id:'outline',owner:'source-outline'});
fixture.layouts = {overlay:{axis:'vertical',groups:fixture.features.map(e=>({ids:[e.id],active:e.id,weight:1}))}};
window.snapshot={viewToken:'synthetic',quickPromptToken:'phrases',settings:{answerOutlineEnabled:true, quickPromptsEnabled:true,quickPrompts:[],configurationRevision:1},display:{promptClickMode:'fill'},outlineItems:[],bridgeStatus:'ready',prompts:[]};
window.readCalls=[];window.batches=[];window.moves=[];window.failNext=false;window.handoffs=0;
window.prepares=0;
window.__companionDesktopRequest=async(path,input)=>{
 if(input.op==='main-prepare'){prepares++;return {};}
 if(input.op==='main-placement'){
  moves.push(input.placement);
  if(failNext){failNext=false;return new Promise(resolve=>{window.failMove=()=>resolve({error:'测试：窗口启动失败'})})};
  if(window.moveReply)return {error:'功能正在交接，请稍后重试'};
  return new Promise(resolve=>{window.moveReply=()=>{
   fixture.pendingPlacement=input.placement;
   for(const entry of fixture.features)entry.pending={
     owner:entry.id+'-'+moves.length,placement:input.placement,ready:entry.id!=='prompts'||handoffs>0
   };
   window.moveReply=null;resolve(structuredClone(fixture));
  }});
 }
 if(input.op==='handoff'){
   if(++handoffs===1)return {error:'请求较多，请稍后再试'};
   const pending=fixture.features.find(entry=>entry.id===input.id).pending;
   if(pending.owner!==input.pendingOwner)return {error:'交接已变化'};
   pending.ready=true;
   return {};
 }
 if(input.op==='state'){
   const state=structuredClone(fixture);
   if(input.projections){
     batches.push(input.projections);
     state.projection={placements:input.projections.map(({id,owner})=>{
       const entry=state.features.find(e=>e.id===id);
       return entry.owner===owner ? entry.placement : entry.pending?.owner===owner ? entry.pending.placement : null;
     }),appearances:{overlay:{}},snapshot:window.disconnected?null:structuredClone(snapshot)};
   }
   return state;
 }
 if(input.op==='read'){readCalls.push(input.id);return {snapshot:structuredClone(snapshot)}}
 return {};
};
window.finishMove=()=>{fixture.mainPlacement=fixture.pendingPlacement;fixture.pendingPlacement=null;for(const entry of fixture.features)Object.assign(entry,{owner:entry.pending.owner,placement:entry.pending.placement,pending:null})};
Object.assign(window,{desktopPickup,controlWorkbench,move:popoutSelectedFeature,moving:featureTransitioning,placement:featurePlacement,independent:independentFeatures,stop:stopFeatureHost,runtime:runtimeState});
onSignal('render',()=>renderFeatureShell(()=>{}));startFeatureHost();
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
  const page = await browser.newPage();
  page.setDefaultTimeout(5000);
  const errors = [];
  page.on('pageerror', (error) => errors.push(error.message));
  await page.setContent(
    '<div data-companion-stepwise-root="true"><div class="csw-popover" data-open="true" style="position:fixed;inset:12px;width:auto;height:auto"><section id="panel" style="position:absolute;inset:0"></section></div></div>',
  );
  await page.addScriptTag({ content: script });
  await page.waitForFunction(() => independent());
  await page.waitForFunction(() => batches.some((reads) => reads.length === 2));
  const firstReads = await page.evaluate(() => readCalls.length);
  const count = await page.evaluate(() => batches.length);
  await page.evaluate(() => (window.disconnected = true));
  const offline = page.locator('.feature-body[aria-busy="true"]');
  await offline.first().waitFor({ state: 'attached' });
  assert.equal(await page.getByText(/服务暂时没有响应/).count(), 0);
  await page.waitForFunction((count) => batches.length >= count + 2, count);
  assert.equal(
    await offline.count(),
    2,
    'both projected views stay disconnected across identical null reads',
  );
  await page.evaluate(() => {
    window.disconnected = false;
    snapshot.settings.quickPrompts = [{ label: '后台更新', prompt: '后台更新' }];
  });
  await page.getByText('后台更新', { exact: true }).first().waitFor({ state: 'attached' });
  assert.equal(await offline.count(), 0);
  assert.equal(
    await page.evaluate(() => readCalls.length),
    firstReads,
    'steady projected reads share the ownership request',
  );
  assert.deepEqual(
    await page.evaluate(() =>
      batches
        .at(-1)
        .map((e) => e.id)
        .sort(),
    ),
    ['outline', 'prompts'],
  );
  const feedback = page.locator('[data-feature-error]');
  const counts = await page.evaluate(async () => {
    const dots = document.querySelector('[data-window-menu]');
    const enter = () => dots.dispatchEvent(new PointerEvent('pointerenter'));
    const leave = () => dots.dispatchEvent(new PointerEvent('pointerleave'));
    const delay = () => new Promise((r) => setTimeout(r, 130));
    enter();
    leave();
    await delay();
    const counts = [prepares];
    enter();
    await delay();
    leave();
    counts.push(prepares);
    dots.click();
    await Promise.resolve(); // bridgeCall 在微任务中投递
    counts.push(prepares);
    dots.click();
    await Promise.resolve();
    counts.push(prepares);
    return counts;
  });
  assert.deepEqual(counts, [0, 1, 2, 2]);
  await page.evaluate(async () => {
    failNext = true;
    window.rejectedMove = move();
  });
  await page.waitForFunction(() => !!window.failMove);
  const recovery = await page.evaluate(async () => {
    const surface = document.querySelector('.csw-popover');
    const workbench = surface.querySelector('.csw-workbench');
    const lift = surface.getAnimations()[0];
    lift.pause();
    lift.currentTime = 160;
    const width = surface.getBoundingClientRect().width;
    failMove();
    await rejectedMove;
    const back = surface.getAnimations()[0];
    const start = surface.getBoundingClientRect().width;
    await back.finished;
    return { width, start, end: surface.getBoundingClientRect().width, inert: workbench.inert };
  });
  assert.ok(Math.abs(recovery.width - recovery.start) < 1 && recovery.end > recovery.width);
  assert.equal(recovery.inert, false);
  assert.equal(await feedback.textContent(), '测试：窗口启动失败');
  for (const target of ['desktop', 'overlay']) {
    const before = await page.evaluate(() => moves.length);
    await page.evaluate(() => {
      window.inFlight = Promise.all([move(), move(), move()]);
    });
    await page.waitForFunction(() => !!window.moveReply);
    assert.equal(await page.evaluate(() => moves.length), before + 1);
    assert.equal(await page.evaluate(() => moving()), true);
    if (target === 'desktop') {
      const lift = await page.evaluate(() => {
        const surface = document.querySelector('.csw-popover');
        const animation = surface.getAnimations()[0];
        animation.pause();
        return [0, 48, 180, 480].map((ms) => {
          animation.currentTime = ms;
          return surface.getBoundingClientRect().width;
        });
      });
      assert.ok(
        lift.every((w, i) => !i || w < lift[i - 1]),
        'lift begins before the placement reply and never rebounds',
      );
    }
    assert.equal(await feedback.count(), 0);
    assert.equal(await feedback.isHidden(), true);
    await page.evaluate(async () => {
      moveReply();
      await inFlight;
      await move();
    });
    assert.equal(await page.evaluate(() => moves.length), before + 1);
    assert.equal(await page.evaluate(() => moving()), true);
    assert.equal(await page.getByText('功能正在交接，请稍后重试', { exact: true }).count(), 0);
    if (target === 'desktop') {
      await page.waitForFunction(() => handoffs === 2);
      const widths = await page.evaluate(async () => {
        const surface = document.querySelector('.csw-popover');
        const animation = surface.getAnimations()[0];
        animation.play();
        const width = desktopPickup('overlay').width;
        await new Promise(requestAnimationFrame);
        return [width, surface.getBoundingClientRect().width, animation.playState];
      });
      assert.equal(widths[0], widths[1]);
      assert.equal(widths[2], 'paused');
    }
    await page.evaluate(() => finishMove());
    await page.waitForFunction((target) => placement() === target && !moving(), target);
  }
  const parallel = await page.evaluate(async () => {
    fixture.workbenchRevision = 'same';
    const menu = () => controlWorkbench({ op: 'state' });
    const [a, b] = await Promise.all([menu(), menu()]);
    try {
      await controlWorkbench({
        op: 'choose',
        kind: 'placement',
        id: 'desktop',
        expectedRevision: 'old',
      });
    } catch (e) {
      return [a.revision, b.revision, e.message];
    }
  });
  assert.deepEqual(parallel, ['same', 'same', '工作台状态已变化，请重新打开菜单。']);
  await page.evaluate(() => {
    window.inFlight = move();
  });
  await page.waitForFunction(() => !!window.moveReply);
  await page.evaluate(async () => {
    moveReply();
    await inFlight;
    fixture.pendingPlacement = null;
    for (const entry of fixture.features) entry.pending = null;
    await controlWorkbench({ op: 'state' });
    await controlWorkbench({ op: 'state' });
  });
  const notice = page.getByText('未能切换位置，请重试。', { exact: true });
  await notice.first().waitFor();
  assert.equal(await notice.count(), 1, 'one rollback for two source panes');
  assert.equal(await page.evaluate(() => moving()), false);
  await page.evaluate(() => {
    runtime.settingsOpenStatus = '其他设置提示';
    window.inFlight = move();
  });
  await page.waitForFunction(() => !!window.moveReply);
  await page.evaluate(async () => {
    stop();
    moveReply();
    await inFlight;
  });
  assert.equal(await page.evaluate(() => independent() || moving()), false);
  assert.equal(await page.evaluate(() => runtime.settingsOpenStatus), '其他设置提示');
  assert.equal(await feedback.count(), 0);
  assert.deepEqual(errors, []);
});

test('an invisible cold window presents once but a hidden desktop stays hidden on reload', async (t) => {
  const bundle = await build({
    entryPoints: ['ui/surfaces/desktop/main.js'],
    globalName: 'desktop',
    bundle: true,
    write: false,
    loader: { '.css': 'text' },
    define: { PALBOO_DEVELOPMENT: 'true' },
  });
  const browser = await chromium.launch();
  t.after(() => browser.close());
  const page = await browser.newPage();
  page.setDefaultTimeout(4000);
  await page.route('http://127.0.0.1:47990/**', (route) =>
    route.fulfill({ contentType: 'text/html', body: '<div id="root"></div>' }),
  );
  await page.goto('http://127.0.0.1:47990/');
  for (const reload of [false, true]) {
    if (reload) await page.reload();
    await page.addScriptTag({ content: bundle.outputFiles[0].text });
    await page.evaluate(() => {
      window.signals = [];
      window.ipc = { postMessage: (raw) => signals.push(JSON.parse(raw).kind) };
      window.desktop.startDesktop(async ({ op }) => {
        if (op === 'main-window') return { valid: true, startHidden: false };
        if (op === 'state')
          return {
            mainPlacement: 'desktop',
            mainWindow: { lease: 'same', visible: false },
            features: [
              {
                id: 'prompts',
                owner: 'source',
                placement: 'desktop',
                open: true,
                view: {},
                reveal: 1,
              },
            ],
          };
        if (op === 'read') return new Promise(() => {});
        return {};
      }, 'same');
    });
    await page.waitForFunction(() =>
      signals.some((op) => op === 'prepare-hidden' || op === 'show'),
    );
    const calls = await page.evaluate(() =>
      signals.filter((op) => ['prepare-hidden', 'show', 'reveal'].includes(op)),
    );
    assert.deepEqual(calls, [reload ? 'prepare-hidden' : 'show']);
    assert.equal(await page.locator('.csw-workbench-landing').count(), 0);
  }
});

test('a slow second pane cannot expose a partial desktop or take ownership before presentation', async (t) => {
  const bundle = await build({
    entryPoints: ['ui/surfaces/desktop/main.js'],
    globalName: 'desktop',
    bundle: true,
    write: false,
    loader: { '.css': 'text' },
    define: { PALBOO_DEVELOPMENT: 'true' },
  });
  const browser = await chromium.launch({ headless: true });
  t.after(() => browser.close());
  const page = await browser.newPage();
  await page.setContent('<div id="root"></div>');
  await page.addScriptTag({ content: bundle.outputFiles[0].text });
  await page.evaluate(() => {
    const ids = ['prompts', 'outline'];
    const state = {
      mainPlacement: 'sidebar',
      pendingPlacement: 'desktop',
      activeFeature: 'prompts',
      layouts: {
        desktop: {
          axis: 'vertical',
          groups: ids.map((id) => ({ ids: [id], active: id, weight: 1 })),
        },
      },
      features: ids.map((id) => ({
        id,
        owner: 'old-' + id,
        placement: 'sidebar',
        open: true,
        view: {},
        reveal: 1,
        pending: { placement: 'desktop', owner: 'new-' + id, ready: true },
      })),
    };
    const slow = new Promise((resolve) => {
      window.releaseRead = resolve;
    });
    window.signals = [];
    window.ipc = {
      postMessage(raw) {
        window.signals.push(JSON.parse(raw).kind);
      },
    };
    const request = async (p) => {
      if (p.op === 'state') return structuredClone(state);
      if (p.op === 'main-window') return { valid: true };
      if (p.op === 'main-anchor') return { anchor: { x: 980, y: 48, width: 240, height: 1100 } };
      if (p.op === 'read') {
        window.signals.push('read-' + p.id);
        if (p.id === 'outline') await slow;
        return {
          snapshot: {
            viewToken: 'view',
            quickPromptToken: 'prompts',
            settings: {
              answerOutlineEnabled: true,
              quickPromptsEnabled: true,
              quickPrompts: [],
              configurationRevision: 1,
            },
            outlineItems: [],
            outlineStatus: 'ready',
            prompts: [],
            bridgeStatus: 'ready',
          },
        };
      }
      if (p.op === 'ready') {
        window.signals.push('ready-' + p.id);
        if (ids.every((id) => window.signals.includes('ready-' + id))) {
          for (const entry of state.features)
            Object.assign(entry, {
              owner: entry.pending.owner,
              placement: 'desktop',
              pending: null,
            });
          state.mainPlacement = 'desktop';
          state.pendingPlacement = null;
        }
        return structuredClone(state);
      }
      if (p.op === 'main-placement') {
        state.pendingPlacement = p.placement;
        for (const entry of state.features)
          entry.pending = { owner: 'return-' + entry.id, placement: p.placement, ready: false };
        return structuredClone(state);
      }
      if (p.op === 'handoff') {
        (window.stamps ??= []).push(p.landingAt);
        state.features.find((entry) => entry.id === p.id).pending.ready = true;
        return structuredClone(state);
      }
      if (p.op === 'main-presented') window.signals.push(p.op);
      return {};
    };
    window.desktop.startDesktop(request, 'fixture');
  });
  await page.waitForFunction(
    () => signals.includes('read-outline') && signals.includes('read-prompts'),
  );
  await page
    .getByRole('button', { name: '添加快捷指令', exact: true, includeHidden: true })
    .waitFor({ state: 'attached' });
  assert.equal(await page.evaluate(() => signals.includes('show')), false);
  await page.evaluate(() => releaseRead());
  await page.waitForFunction(() => signals.includes('show'));
  assert.equal(
    await page.locator('.csw-feature-content [data-placement=desktop]:visible').count(),
    2,
  );
  assert.equal(await page.evaluate(() => signals.some((s) => s.startsWith('ready-'))), false);
  await page.evaluate(() => window.__companionPopout.presented());
  await page.waitForFunction(() => signals.includes('main-presented'));
  const delivery = await page.evaluate(() =>
    signals.filter((s) => s === 'show' || s.startsWith('ready-') || s === 'main-presented'),
  );
  assert.equal(delivery[0], 'show');
  assert.deepEqual(delivery.slice(1, 3).sort(), ['ready-outline', 'ready-prompts']);
  assert.deepEqual(delivery.slice(3), ['main-presented']);
  await page.waitForFunction(() => !document.querySelector('.csw-workbench').inert);
  const enabled = await page.evaluate(() => {
    const trigger = document.querySelector('[data-window-menu]');
    const count = () => document.querySelectorAll('.csw-workbench-landing').length;
    const during = !trigger.disabled;
    const before = count();
    window.__companionPopout.landing('enter');
    // Native fallback can resize at each frame. The rim is independent of that geometry.
    window.dispatchEvent(new Event('resize'));
    const rim = document.querySelector('.csw-workbench-landing');
    window.__companionPopout.motionFinished();
    window.__companionPopout.landing('enter');
    return {
      during,
      after: !trigger.disabled,
      before,
      count: count(),
      same: rim.isConnected,
      radius: getComputedStyle(rim).borderRadius,
    };
  });
  assert.deepEqual(
    enabled,
    { during: false, after: true, before: 0, count: 1, same: true, radius: '24px' },
    'one rim, no replay after landing and no delay unlocking the menu',
  );
  await page.evaluate(() => window.__companionPopout.dock('overlay'));
  await page.waitForFunction(() => signals.includes('return'));
  const range = await page.evaluate(() => {
    const before = Date.now();
    window.__companionPopout.landing('return');
    const after = Date.now();
    window.__companionPopout.returned(true);
    return [before, after, document.querySelectorAll('.csw-workbench-landing').length];
  });
  assert.equal(range[2], 1);
  await page.waitForFunction(() => window.stamps?.length === 2);
  const stamps = await page.evaluate(() => window.stamps);
  assert.equal(stamps[0], stamps[1]);
  assert.ok(stamps[0] >= range[0] && stamps[0] <= range[1]);
  assert.equal(await page.evaluate(() => signals.filter((s) => s === 'return').length), 1);
});

test('desktop retries only an interrupted preview and cancels one group on persistent failure', async (t) => {
  const script = await build({
    entryPoints: ['ui/surfaces/desktop/main.js'],
    globalName: 'desktop',
    bundle: true,
    write: false,
    loader: { '.css': 'text' },
    define: { PALBOO_DEVELOPMENT: 'true' },
  });
  const browser = await chromium.launch();
  t.after(() => browser.close());
  for (const persistent of [false, true]) {
    const page = await browser.newPage();
    await page.setContent('<div id="root"></div>');
    await page.addScriptTag({ content: script.outputFiles[0].text });
    await page.evaluate((persistent) => {
      const features = ['next', 'outline'].map((id) => ({
        id,
        open: true,
        owner: 'from-' + id,
        view: {},
        placement: 'sidebar',
        reveal: 1,
        pending: { owner: 'to-' + id, placement: 'desktop', ready: true },
      }));
      const state = { features, mainPlacement: 'sidebar', pendingPlacement: 'desktop' };
      window.events = [];
      window.ipc = {
        postMessage(raw) {
          events.push(JSON.parse(raw).kind);
        },
      };
      window.desktop.startDesktop(async (p, signal) => {
        if (p.op === 'state') {
          events.push('state');
          return structuredClone(state);
        }
        if (p.op === 'main-window') return { valid: true };
        if (p.op === 'main-anchor') return {};
        if (p.op === 'read') {
          events.push('read-' + p.id);
          if (persistent || (p.id === 'next' && !events.includes('abort-next')))
            return new Promise((_, reject) =>
              signal.addEventListener(
                'abort',
                () => {
                  events.push('abort-' + p.id);
                  // 首次读取永远不回调，重试不能等它拒绝。
                  if (p.id === 'outline') reject(signal.reason);
                },
                { once: true },
              ),
            );
          return {
            snapshot: { settings: {}, outlineItems: [], prompts: [], bridgeStatus: 'ready' },
          };
        }
        if (p.op === 'cancel-move') events.push([p.op, p.id, p.owner, p.pendingOwner].join('/'));
        if (p.op === 'ready') events.push('ready');
        return {};
      }, 'lease');
    }, persistent);
    await page.waitForFunction(
      (failed) => events.some((e) => (failed ? e.startsWith('cancel-move/') : e === 'show')),
      persistent,
      { timeout: 7000 },
    );
    await page.waitForTimeout(100);
    const log = await page.evaluate(() => events);
    assert.equal(log.filter((e) => e === 'state').length, 1);
    assert.equal(log.filter((e) => e === 'read-next').length, 2);
    assert.equal(log.filter((e) => e === 'read-outline').length, persistent ? 2 : 1);
    assert.equal(log.includes('ready'), false);
    assert.equal(log.includes('show'), !persistent);
    const cancels = log.filter((e) => e.startsWith('cancel-move/'));
    assert.equal(cancels.length, persistent ? 1 : 0);
    if (persistent) assert.match(cancels[0], /^cancel-move\/(next|outline)\/to-\1\/to-\1$/);
    await page.close();
  }
});

test('a lost roster preview cannot block desktop pickup or replace the live list after commit', async (t) => {
  const script = await build({
    entryPoints: ['ui/surfaces/desktop/main.js'],
    globalName: 'desktop',
    bundle: true,
    write: false,
    loader: { '.css': 'text' },
    define: { PALBOO_DEVELOPMENT: 'true' },
  });
  const browser = await chromium.launch();
  t.after(() => browser.close());
  for (const denied of [false, true]) {
    const page = await browser.newPage();
    await page.setContent('<div id="root"></div>');
    await page.addScriptTag({ content: script.outputFiles[0].text });
    await page.evaluate((denied) => {
      const entry = {
        id: 'bots',
        open: true,
        owner: 'old',
        placement: 'sidebar',
        view: {},
        reveal: 1,
        pending: { owner: 'new', placement: 'desktop', ready: true },
      };
      const state = { features: [entry], mainPlacement: 'sidebar', pendingPlacement: 'desktop' };
      window.events = [];
      window.ipc = { postMessage: (raw) => events.push(JSON.parse(raw).kind) };
      window.desktop.startDesktop(async (p, signal) => {
        if (p.op === 'state') return structuredClone(state);
        if (p.op === 'main-window') return { valid: true };
        if (p.op === 'read' && p.desktopPreview) {
          events.push('preview');
          if (denied) throw Error('功能归属已变化');
          signal.addEventListener('abort', () => events.push('abort'), { once: true });
          return new Promise((resolve) => {
            window.late = () => resolve({ previewOnly: true, snapshot: null });
          });
        }
        if (p.op === 'read') {
          events.push(entry.pending ? 'early' : 'live');
          return {
            snapshot: {
              target: { threadId: 'fixture', token: 'fixture' },
              localEnabled: true,
              botEnabled: false,
              localAgents: [{ id: 'antigravity', name: 'Antigravity', available: true }],
              bots: [],
            },
          };
        }
        events.push(p.op);
        if (p.op === 'ready') {
          Object.assign(entry, { owner: p.owner, placement: 'desktop', pending: null });
          Object.assign(state, { mainPlacement: 'desktop', pendingPlacement: null });
          return structuredClone(state);
        }
        return {};
      }, 'fixture');
    }, denied);
    await page.waitForFunction(() => events.includes('show') || events.includes('cancel-move'));
    const log = await page.evaluate(() => events);
    assert.equal(log.includes('ready'), false);
    assert.equal(log.includes('show'), !denied);
    assert.equal(log.includes('cancel-move'), denied);
    assert.equal(log.filter((e) => e === 'preview').length, denied ? 2 : 1);
    if (!denied) {
      assert.ok(log.includes('abort'));
      assert.equal(await page.locator('.palboo-bots[aria-busy=true]').count(), 1);
      await page.evaluate(() => window.__companionPopout.presented());
      const agent = page.getByRole('button', { name: 'Antigravity' });
      await agent.waitFor({ state: 'visible' });
      await page.evaluate(() => late());
      assert.equal(await agent.isEnabled(), true);
      assert.equal(await page.locator('.palboo-bots[aria-busy=true]').count(), 0);
      assert.deepEqual(
        await page.evaluate(() =>
          events.filter((e) => ['early', 'ready', 'live', 'cancel-move'].includes(e)).slice(0, 2),
        ),
        ['ready', 'live'],
      );
    }
    await page.close();
  }
});

test('desktop handoff waits for presentation and restores the source model scroll within the new viewport', async (t) => {
  const script = (
    await build({
      stdin: {
        resolveDir: process.cwd(),
        contents: `
      import { mountFeature } from './ui/surfaces/workspace/mount';
      import { startDesktop } from './ui/surfaces/desktop/main';
      Object.assign(window, {mountFeature, startDesktop});`,
      },
      bundle: true,
      write: false,
      loader: { '.css': 'text' },
      define: { PALBOO_DEVELOPMENT: 'true' },
    })
  ).outputFiles[0].text;
  const browser = await chromium.launch({ headless: true });
  t.after(() => browser.close());
  for (const source of ['sidebar', 'overlay']) {
    for (const width of [344, 1000]) {
      for (const requested of [0, 160]) {
        const page = await browser.newPage({
          viewport: { width, height: 620 },
          reducedMotion: 'reduce',
        });
        try {
          await page.setContent(
            '<div id="source" style="width:240px;height:480px"></div><div id="root"></div>',
          );
          await page.addScriptTag({ content: script });
          await page.evaluate((source) => {
            window.events = [];
            window.entry = {
              id: 'model',
              owner: 'from',
              placement: source,
              open: true,
              reveal: 1,
              view: {},
            };
            const model = {
              revision: 1,
              preferences: { enabled: true, pinned: ['a'], modelColumnWidth: 280, presets: [] },
              snapshot: {
                target: { id: 'fixture' },
                revision: 'model-read',
                status: 'ready',
                current: { model: 'a', reasoning: 'high', speed: 'fast' },
                models: [
                  {
                    id: 'a',
                    label: 'A long synthetic model name',
                    fast: true,
                    reasoning: ['none', 'minimal', 'low', 'medium', 'high', 'xhigh', 'max'],
                  },
                ],
              },
            };
            window.request = async (p) => {
              events.push([p.op, p.owner]);
              if (p.op === 'read') return structuredClone(model);
              if (p.op === 'save') entry.view = structuredClone(p.view);
              if (p.op === 'main-window') return { valid: true };
              if (p.op === 'main-anchor')
                return { anchor: { x: -800, y: 104, width: 36, height: 28 } };
              if (p.op === 'ready')
                Object.assign(entry, { owner: p.owner, placement: 'desktop', pending: null });
              if (p.op === 'state')
                return {
                  mainPlacement: entry.pending ? source : 'desktop',
                  pendingPlacement: entry.pending ? 'desktop' : null,
                  activeFeature: 'model',
                  features: [structuredClone(entry)],
                };
              return {};
            };
            window.fromMount = mountFeature(
              document.querySelector('#source'),
              entry,
              'from',
              source,
              request,
              () => {},
            );
          }, source);
          const matrix = page.locator('.model-scroll');
          await matrix.waitFor();
          const saved = await matrix.evaluate(async (node, requested) => {
            // Let the source model view take over its scroll offset before the flush.
            node.dispatchEvent(new WheelEvent('wheel', { bubbles: true }));
            node.scrollLeft = requested;
            await new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(done)));
            return node.scrollLeft;
          }, requested);
          if (requested) assert.ok(saved > 0, 'source is horizontally scrollable');
          assert.equal(await page.evaluate(() => window.__buddyFeatureFlush()), true);
          await page.evaluate(() => {
            fromMount.dispose();
            entry.pending = { owner: 'to', placement: 'desktop', ready: true };
            window.ipc = {
              postMessage(raw) {
                const m = JSON.parse(raw);
                if (m.kind === 'show') {
                  const node = document.querySelector('#root [data-placement=desktop]');
                  window.firstFrame = {
                    source: m.placement,
                    shown: !!node?.shadowRoot?.querySelector('.model-scroll')?.clientWidth,
                    locked: !!node?.closest('[inert]'),
                    tabs: document.querySelectorAll('#root [data-pane-tab]').length,
                  };
                }
                events.push([m.kind, m.anchor]);
              },
            };
            startDesktop(request, 'fixture-lease');
          });
          await page.waitForFunction(() => events.some(([op]) => op === 'show'));
          assert.deepEqual(await page.evaluate(() => window.firstFrame), {
            source,
            shown: true,
            locked: true,
            tabs: 1,
          });
          const pre = await page.evaluate(() => ({ saved: entry.view.modelLeft || 0, events }));
          assert.equal(pre.saved, saved);
          assert.deepEqual(
            pre.events.filter(([op]) => op === 'show'),
            [['show', { x: -800, y: 104, width: 36, height: 28 }]],
          );
          assert.deepEqual(
            pre.events.filter(([op]) => op === 'ready'),
            [],
          );
          const read = pre.events.findIndex(([op, owner]) => op === 'read' && owner === 'to');
          assert.ok(read >= 0 && read < pre.events.findIndex(([op]) => op === 'show'));
          await page.evaluate(() => window.__companionPopout.presented());
          await page.waitForFunction(() => entry.owner === 'to');
          await matrix.waitFor();
          await page.waitForFunction(
            ({ node, saved }) =>
              node.clientWidth > 0 &&
              node.scrollLeft === Math.min(saved, node.scrollWidth - node.clientWidth),
            { node: await matrix.elementHandle(), saved },
            { timeout: 4000 },
          );
          const geometry = await matrix.evaluate(async (node) => {
            await new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(done)));
            return { offset: node.scrollLeft, limit: node.scrollWidth - node.clientWidth };
          });
          if (requested) assert.equal(geometry.offset > 0, width === 344);
          const action = page.locator('[data-model="a"][data-reasoning="high"]').first();
          const separator = page.locator('.model-column-resize');
          assert.equal(await action.evaluate((n) => getComputedStyle(n).cursor), 'default');
          assert.equal(await separator.evaluate((n) => getComputedStyle(n).cursor), 'col-resize');
          assert.equal(geometry.offset, Math.min(saved, geometry.limit));
          assert.deepEqual(await page.evaluate(() => events.filter(([op]) => op === 'ready')), [
            ['ready', 'to'],
          ]);
        } finally {
          await page.context().close();
        }
      }
    }
  }
});
