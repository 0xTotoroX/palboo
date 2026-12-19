/* [INPUT]: Original expression resolver/context geometry and the real launcher adapter.
 * [OUTPUT]: Dynamic faces/source dots, composer editing and IME motion pause/resume without replacing the button or its interactions.
 * [POS]: Synthetic host only; never reads real conversations or calls a model.
 * [PROTOCOL]: Keep tests/AGENTS.md in sync. */
import test from 'node:test';
import assert from 'node:assert/strict';
import { build } from 'esbuild';
import { chromium } from 'playwright';
import { mkdir, readFile } from 'node:fs/promises';
const compiled = await build({
  stdin: {
    resolveDir: process.cwd(),
    contents: `
import {syncLauncher,stopLauncher,launcherButton} from './ui/surfaces/embedded/launcher.js';
import {resolveFabExpression,fabExpressionLabel} from './ui/surfaces/embedded/shell/shell.js';
import {activePaneCue} from './ui/codex/context.js';
import {runtimeState,contextState,stepwiseState,shellState} from './ui/codex/runtime/state.js';
Object.assign(runtimeState,{settings:{enabled:true,answerOutlineEnabled:false,baseUrlConfigured:true,model:'fixture',apiKeyConfigured:true,generationMode:'auto'}});
Object.assign(shellState,{activeTab:'next',surpriseUntil:0});Object.assign(contextState,{scanBusy:false,scanStatus:''});
window.clicks=0;window.actions=[];
window.captureEyeFeedback=()=>{if(window.captureFeedback){window.feedback=window.currentEye().querySelector('.csw-fab-face').getAnimations()[0];window.feedback?.pause();if(window.feedback)window.feedback.currentTime=Number(window.feedback.effect.getTiming().duration)*.28;}};
window.refresh=(kind,pane='left',root=null)=>{contextState.activeContext={paneRoot:document.getElementById(pane)};contextState.scanBusy=kind==='answering';stepwiseState.bridgeStatus=kind==='generating'?'pending':kind==='error'?'failed':['ready','empty'].includes(kind)?'ok':'idle';stepwiseState.prompts=kind==='ready'?[{label:'fixture'}]:[];const expression=resolveFabExpression();syncLauncher({open:false,root,expression,expressionLabel:fabExpressionLabel(expression),sourceCue:activePaneCue(),click:()=>{window.clicks++;window.captureEyeFeedback();},pointerDown:()=>{},keyDown:()=>{},settings:()=>{},action:kind=>{window.actions.push(kind);window.captureEyeFeedback();if(window.failAction)throw new Error('fixture action failed');}});};
window.activePaneCue=activePaneCue;window.stopLauncher=stopLauncher;window.refresh('idle');window.originalEye=launcherButton();window.currentEye=launcherButton;
`,
  },
  bundle: true,
  write: false,
  define: { PALBOO_DEVELOPMENT: 'true' },
});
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
  await page.addScriptTag({ content: compiled.outputFiles[0].text });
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
          await page.waitForFunction(
            (rail) => {
              const shell = document.querySelector('[data-companion-stepwise-root]');
              window.refresh('idle', 'left', shell);
              return (
                Boolean(window.currentEye()?.isConnected) === rail &&
                shell.dataset.launcher === (rail ? 'rail' : undefined)
              );
            },
            rail,
            { timeout: 2000 },
          );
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

test('composer input pauses only rail eye motion and resumes after the final edit', async (t) => {
  const browser = await chromium.launch();
  t.after(() => browser.close());
  const page = await browser.newPage();
  await page.clock.install({ time: new Date('2025-01-01T00:00:00Z') });
  await page.clock.pauseAt(new Date('2025-01-01T00:00:01Z'));
  await page.setContent(`
    <nav class="group/sidebar-rail" style="width:52px;height:200px"><div data-footer></div></nav>
    <input type="search"><form><div class="ProseMirror" contenteditable="true"></div></form>
  `);
  await page.addScriptTag({ content: compiled.outputFiles[0].text });
  const editor = page.locator('.ProseMirror');
  const eye = page.locator('[data-palboo-launcher] .csw-fab-eye').first();
  const motion = () => eye.evaluate((node) => getComputedStyle(node).animationPlayState);
  await page.locator('input').focus();
  await page.keyboard.type('search');
  await editor.dispatchEvent('beforeinput');
  assert.equal(await motion(), 'running');
  await editor.focus();
  await page.keyboard.type('a');
  assert.equal(await motion(), 'paused', 'a real composer edit pauses the rail animation');
  await page.clock.runFor(200);
  const session = await page.context().newCDPSession(page);
  await session.send('Input.imeSetComposition', { text: '中', selectionStart: 1, selectionEnd: 1 });
  await session.send('Input.insertText', { text: '中' });
  await page.evaluate(() => window.refresh('ready'));
  await page.clock.runFor(100);
  assert.equal(await motion(), 'paused', 'the last edit extends the pause');
  const button = page.locator('[data-palboo-launcher] .csw-launcher-face');
  assert.equal(await button.getAttribute('data-expression'), 'ready');
  assert.equal(await editor.textContent(), 'a中');
  await page.clock.runFor(150);
  assert.equal(await motion(), 'running');
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await page.keyboard.type('b');
  assert.equal(await button.getAttribute('data-composer-editing'), null);
  await page.emulateMedia({ reducedMotion: 'no-preference' });
  await page.keyboard.type('c');
  assert.equal(await motion(), 'paused');
  await page.evaluate(() => window.stopLauncher());
  assert.equal(
    await page.evaluate(() => window.originalEye.hasAttribute('data-composer-editing')),
    false,
  );
  await page.keyboard.type('d');
  await page.clock.runFor(300);
  assert.equal(await editor.textContent(), 'a中bcd');
  assert.equal(await page.locator('[data-palboo-launcher]').count(), 0);
});

test('launcher reuses original expressions and source geometry while retaining its menu', async () => {
  const browser = await chromium.launch({ headless: true });
  const page = await browser.newPage({ viewport: { width: 900, height: 700 } });
  try {
    await page.setContent(
      '<style>body{background:#fafafa;color:#252525}nav{display:flex;flex-direction:column;width:64px;height:500px;align-items:center;gap:8px;padding-bottom:4px}#profile{display:grid;place-items:center;width:36px;height:36px;flex:none;border:0;padding:0;background:none}#avatar{width:24px;height:24px;border-radius:50%;background:#87947a}.thread-scroll-container{position:absolute;top:30px;left:110px;width:300px;height:280px}#right{left:450px}</style><nav class="group/sidebar-rail"><div style="flex:1"></div><button id="profile" aria-label="Profile"><span id="avatar"></span></button></nav><div id="left" class="thread-scroll-container"></div><div id="right" class="thread-scroll-container"></div>',
    );
    const avatarBefore = await page.locator('#avatar').boundingBox();
    await page.addScriptTag({ content: compiled.outputFiles[0].text });
    const eye = page
      .locator('[data-palboo-launcher]')
      .getByRole('button', { name: 'Palboo', exact: true });
    assert.equal(await eye.locator('.csw-fab-eye').count(), 2);
    assert.equal(await eye.getAttribute('data-source-direction'), 'left');
    assert.equal(await page.locator('[data-palboo-launcher] .divider').count(), 0);
    assert.deepEqual(await page.locator('#avatar').boundingBox(), avatarBefore);
    const eyeBox = await eye.boundingBox();
    const nav = page.locator('nav');
    for (const gap of [0, 16, 8]) {
      await nav.evaluate((node, gap) => {
        node.style.rowGap = gap + 'px';
      }, gap);
      await eye.hover();
      await page.waitForFunction(
        (y) => Math.abs(window.currentEye().getBoundingClientRect().y - y) < 0.5,
        eyeBox.y,
      );
      const button = await eye.boundingBox();
      const profile = await page.locator('#profile').boundingBox();
      assert.deepEqual(await page.locator('#avatar').boundingBox(), avatarBefore);
      assert.ok(button.y + button.height <= profile.y + 0.5, `gap ${gap}: overlapping targets`);
      const shape = await eye.locator('.csw-fab-eye').first().boundingBox();
      const faceGap = avatarBefore.y - shape.y - shape.height;
      assert.ok(faceGap >= 12 && faceGap <= 17, `rail gap ${gap}: face gap ${faceGap}`);
      const stage = await eye.locator('.csw-status-stage').boundingBox();
      for (const [axis, size] of [
        ['x', 'width'],
        ['y', 'height'],
      ]) {
        assert.ok(
          Math.abs(stage[axis] + stage[size] / 2 - button[axis] - button[size] / 2) < 0.5,
          `gap ${gap}: face center on ${axis}`,
        );
      }
      assert.deepEqual(button, eyeBox, `gap ${gap}: hit rectangle`);
      assert.deepEqual([button.width, button.height], [36, 28]);
    }
    const waitForSource = async (direction, dx, dy) => {
      await page.waitForFunction(
        ({ direction, dx, dy }) => {
          const button = window.currentEye();
          const hit = button.getBoundingClientRect();
          const dot = button.querySelector('.csw-launcher-source').getBoundingClientRect();
          // The dot center lies two pixels inside the edge of each principal axis.
          return (
            button.dataset.sourceDirection === direction &&
            Math.abs(dot.x + dot.width / 2 - hit.x - hit.width / 2 - dx * (hit.width / 2 - 2)) <
              0.5 &&
            Math.abs(dot.y + dot.height / 2 - hit.y - hit.height / 2 - dy * (hit.height / 2 - 2)) <
              0.5
          );
        },
        { direction, dx, dy },
      );
    };
    await waitForSource('left', -1, 0);
    for (const [kind, animation] of [
      ['idle', 'csw-face-blink'],
      ['generating', 'csw-face-generate-bob'],
      ['ready', 'csw-face-happy-lift'],
      ['empty', 'csw-face-calm-breathe'],
      ['error', 'csw-face-error-breathe'],
    ]) {
      await page.evaluate((kind) => window.refresh(kind), kind);
      assert.equal(await eye.getAttribute('data-expression'), kind);
      assert.equal(
        await eye
          .locator('.csw-fab-eye')
          .first()
          .evaluate((n) => getComputedStyle(n).animationName),
        animation,
      );
      assert.equal(await page.evaluate(() => window.originalEye === window.currentEye()), true);
    }
    await page.evaluate(() => window.refresh('ready', 'right'));
    await waitForSource('right', 1, 0);
    assert.equal(
      await eye.locator('.csw-launcher-source').evaluate((n) => getComputedStyle(n).display),
      'block',
    );
    assert.ok(parseFloat(await eye.evaluate((n) => n.style.getPropertyValue('--source-x'))) > 33);
    assert.equal(
      await eye
        .locator('.csw-fab-happy-arc')
        .first()
        .evaluate((n) => getComputedStyle(n).display),
      'block',
    );
    await mkdir('target/reports', { recursive: true });
    await page.screenshot({ path: 'target/reports/launcher-face-ready.png' });
    await eye.click();
    assert.equal(await page.evaluate(() => window.clicks), 1);
    await eye.focus();
    await page.keyboard.press('ArrowRight');
    const menu = page.locator('[data-palboo-launcher-menu]');
    assert.deepEqual(await eye.boundingBox(), eyeBox, 'menu opens upward without moving eyes');
    assert.deepEqual(await page.locator('#avatar').boundingBox(), avatarBefore);
    await menu.getByRole('menuitem', { name: '打开设置' }).click();
    assert.deepEqual(await page.evaluate(() => window.actions), ['settings']);
    await page.evaluate(() => {
      document.getElementById('right').style.left = '110px';
      document.getElementById('right').style.top = '350px';
      window.refresh('answering', 'right');
    });
    await waitForSource('bottom', 0, 1);
    await page.evaluate(() => window.refresh('answering', 'left'));
    await waitForSource('top', 0, -1);
    await page.mouse.move(850, 650);
    await page.waitForTimeout(40);
    assert.notEqual(await eye.evaluate((n) => n.style.getPropertyValue('--csw-eye-x')), '0px');
    await page.evaluate(() => {
      document.getElementById('right').remove();
      window.refresh('idle');
    });
    assert.equal(await eye.locator('.csw-launcher-source').isHidden(), true);
    const single = await page.evaluate(() => {
      const background = document.createElement('div');
      background.setAttribute('data-app-shell-active-page', 'false');
      background.innerHTML = '<div class="thread-scroll-container"></div>';
      document.body.append(background);
      const root = document.getElementById('left');
      const measure = root.getBoundingClientRect;
      let reads = 0;
      root.getBoundingClientRect = function () {
        reads++;
        return measure.call(this);
      };
      try {
        return { direction: window.activePaneCue().direction, reads };
      } finally {
        delete root.getBoundingClientRect;
        background.remove();
      }
    });
    assert.deepEqual(single, { direction: 'single', reads: 0 });
    await page.emulateMedia({ reducedMotion: 'reduce' });
    await page.evaluate(
      () => new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve))),
    );
    assert.equal(
      await eye
        .locator('.csw-fab-eye')
        .first()
        .evaluate((n) => getComputedStyle(n).animationName),
      'none',
    );
    await page.emulateMedia({ reducedMotion: 'no-preference' });
    await page.evaluate(
      () => new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve))),
    );
    await page.evaluate(() => {
      window.captureFeedback = true;
      window.actions = [];
      window.refresh('generating');
    });
    for (const motion of ['no-preference', 'reduce']) {
      await page.emulateMedia({ reducedMotion: motion });
      await page.evaluate(
        () => new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve))),
      );
      const clicksBefore = await page.evaluate(() => window.clicks);
      for (const activate of [
        () => eye.click(),
        () => eye.press('Enter'),
        () => eye.press('Space'),
        () => eye.dblclick(),
      ]) {
        await page.evaluate(() => {
          window.previousFeedback = window.feedback;
        });
        await activate();
        const face = eye.locator('.csw-fab-face');
        const animations = await face.evaluate((node) =>
          node.getAnimations().map((a) => a.effect.getTiming().duration),
        );
        assert.deepEqual(
          animations,
          [motion === 'reduce' ? 140 : 280],
          'one direct activation feedback',
        );
        if (motion === 'reduce') {
          assert.deepEqual(
            await face.evaluate((node) => [
              getComputedStyle(node).transform,
              getComputedStyle(node).opacity,
            ]),
            ['none', '0.65'],
          );
        } else {
          assert.ok((await eye.locator('.csw-fab-eye').first().boundingBox()).height < 3);
        }
        assert.deepEqual(await eye.boundingBox(), eyeBox);
        assert.equal(await eye.getAttribute('data-expression'), 'generating');
        assert.equal(
          await page.evaluate(
            () => !window.previousFeedback || window.previousFeedback.playState === 'idle',
          ),
          true,
          'repeated eye activation cancels previous feedback',
        );
      }
      assert.equal(await page.evaluate(() => window.clicks), clicksBefore + 5);
      assert.deepEqual(await page.evaluate(() => window.actions), []);
    }
    await page.emulateMedia({ reducedMotion: 'no-preference' });
    await page.evaluate(
      () => new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve))),
    );
    for (const [action, name] of [
      ['inside', '在聊天内打开'],
      ['outside', '在桌面打开'],
      ['settings', '打开设置'],
    ]) {
      await eye.focus();
      await page.keyboard.press('ArrowRight');
      await menu.getByRole('menuitem', { name }).click();
      const feedback = await eye.locator('.csw-fab-face').evaluate((node) => {
        const animation = node.getAnimations()[0];
        return {
          scaleY: new DOMMatrix(getComputedStyle(node).transform).m22,
          duration: animation?.effect.getTiming().duration,
        };
      });
      assert.equal(feedback.duration, 280);
      assert.ok(feedback.scaleY < 0.3, `${action} visibly blinks`);
      assert.ok((await eye.locator('.csw-fab-eye').first().boundingBox()).height < 3);
      assert.equal(
        await eye.getAttribute('data-expression'),
        'generating',
        'acknowledgement does not claim business success',
      );
      assert.deepEqual(await eye.boundingBox(), eyeBox, 'feedback never moves the hit target');
      await page.evaluate(() => window.refresh('answering'));
      assert.equal(
        await eye.locator('.csw-fab-face').evaluate((node) => node.getAnimations().length),
        1,
        'runtime refresh preserves feedback',
      );
      await page.evaluate(() => window.feedback.finish());
      await page.waitForFunction(
        () => window.currentEye().querySelector('.csw-fab-face').getAnimations().length === 0,
      );
      assert.equal(await eye.getAttribute('data-expression'), 'answering');
      await page.evaluate(() => window.refresh('generating'));
    }
    assert.deepEqual(await page.evaluate(() => window.actions), ['inside', 'outside', 'settings']);
    await page.emulateMedia({ reducedMotion: 'reduce' });
    await page.evaluate(
      () => new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve))),
    );
    await eye.focus();
    await page.keyboard.press('ArrowRight');
    await page.keyboard.press('Enter');
    assert.equal(
      await eye.locator('.csw-fab-face').evaluate((node) => getComputedStyle(node).transform),
      'none',
    );
    assert.equal(
      await eye.locator('.csw-fab-face').evaluate((node) => getComputedStyle(node).opacity),
      '0.65',
    );
    await page.evaluate(() => window.feedback.finish());
    await page.waitForFunction(
      () => window.currentEye().querySelector('.csw-fab-face').getAnimations().length === 0,
    );
    await page.emulateMedia({ reducedMotion: 'no-preference' });
    await page.evaluate(
      () => new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve))),
    );
    await page.evaluate(() => {
      window.failAction = true;
    });
    await eye.focus();
    await page.keyboard.press('ArrowRight');
    await menu.getByRole('menuitem', { name: '打开设置' }).click();
    const feedback = page.locator('.settings-feedback');
    await feedback.waitFor({ state: 'visible' });
    assert.equal(await feedback.getByRole('status').textContent(), 'fixture action failed');
    assert.equal(await menu.getByRole('status').count(), 0);
    assert.equal(await eye.getAttribute('data-expression'), 'generating');
    await page.evaluate(() => {
      window.previousFeedback = window.feedback;
    });
    await menu.getByRole('menuitem', { name: '在聊天内打开' }).click();
    assert.equal(await page.evaluate(() => window.previousFeedback.playState), 'idle');
    assert.equal(
      await eye.locator('.csw-fab-face').evaluate((node) => node.getAnimations().length),
      1,
    );
    await page.evaluate(() => {
      window.feedbackNode = window.currentEye().querySelector('.csw-fab-face');
    });
    await page.evaluate(() => window.stopLauncher());
    assert.equal(await page.locator('[data-palboo-launcher]').count(), 0);
    assert.equal(await menu.count(), 0);
    assert.equal(
      await page.evaluate(() => window.feedbackNode.getAnimations().length),
      0,
      'destroy cancels pending feedback',
    );
  } finally {
    await browser.close();
  }
});

test('account footer keeps a single eyes button across navigation rebuilds and opens its menu above the list', async (t) => {
  const browser = await chromium.launch();
  t.after(() => browser.close());
  const page = await browser.newPage({ reducedMotion: 'reduce' });
  const footer =
    '<div class="h-toolbar"><div class="account"><div class="sidebar-item"><button aria-haspopup="menu">Account</button></div></div><div><button id="usage">Usage</button></div></div>';
  await page.setContent(`<style>
    aside {display:flex;flex-direction:column;width:240px;height:350px;overflow:hidden}
    nav {flex:1;overflow:auto} .h-toolbar {display:flex;align-items:center;gap:8px;height:48px;position:relative}
    .account {min-width:0;flex:1} .account button {width:100%}
    [hidden] {display:none!important}
  </style><aside class="app-shell-left-panel"><nav><div style="height:700px"></div></nav>${footer}</aside>`);
  const eyes = page.getByRole('button', { name: 'Palboo', exact: true });
  const account = page.getByRole('button', { name: 'Account' }),
    usage = page.locator('#usage');
  const list = page.locator('aside nav');
  const geometry = () => Promise.all([eyes, account, usage, list].map((el) => el.boundingBox()));
  await page.addScriptTag({ content: compiled.outputFiles[0].text });
  const before = await geometry();
  const [eyeBox, accountBox, usageBox] = before;
  assert.ok(accountBox.x + accountBox.width <= eyeBox.x && eyeBox.x + eyeBox.width <= usageBox.x);
  await eyes.click();
  assert.equal(await page.evaluate(() => window.clicks), 1);
  await eyes.press('ArrowUp');
  const menu = page.locator('[data-palboo-launcher-menu]');
  const menuBox = await menu.boundingBox();
  assert.ok(menuBox.width >= 50 && menuBox.y + menuBox.height <= eyeBox.y + 1);
  const surface = await menu
    .locator('.menu-shell')
    .evaluate((node) => [
      getComputedStyle(node).backgroundColor,
      getComputedStyle(node, '::before').content,
      getComputedStyle(node.querySelector('button')).backgroundColor,
    ]);
  assert.deepEqual(surface.slice(0, 2), ['rgba(0, 0, 0, 0)', 'none']);
  assert.notEqual(surface[2], 'rgba(0, 0, 0, 0)');
  assert.equal(await menu.locator('.hint').textContent(), '在聊天内打开');
  assert.deepEqual(await geometry(), before);
  for (const item of await menu.getByRole('menuitem').all()) await item.click({ trial: true });
  await menu.locator('[data-action=settings]').click();
  assert.deepEqual(await page.evaluate(() => window.actions), ['settings']);
  await account.click({ trial: true });
  await usage.click({ trial: true });
  await page.locator('aside').evaluate((n) => {
    n.hidden = true;
  });
  await eyes.waitFor({ state: 'detached' });
  await page.locator('aside').evaluate((n, html) => {
    n.querySelector('.h-toolbar').remove();
    n.insertAdjacentHTML('beforeend', html);
    n.hidden = false;
  }, footer);
  await eyes.waitFor();
  await page.evaluate(() => {
    const rail = document.createElement('nav');
    rail.className = 'group/sidebar-rail';
    rail.innerHTML = '<button>Profile</button>';
    document.body.append(rail);
  });
  const legacy = page.locator('nav [data-palboo-launcher]');
  await legacy.waitFor();
  assert.equal(await eyes.count(), 1);
  await legacy.evaluate((n) => n.parentElement.remove());
  await page.locator('.h-toolbar [data-palboo-launcher]').waitFor();
  assert.equal(await eyes.count(), 1);
  await page.evaluate(() => window.stopLauncher());
  assert.equal(await eyes.count(), 0);
});
