/* [INPUT]: Actual feature mounts, shared shell styles and synthetic state.
 * [OUTPUT]: Compact header controls, custom names and automatic preset details across short/narrow panes.
 * [POS]: Isolated Chromium; no host, model calls or persisted settings.
 * [PROTOCOL]: 变更时更新此头部，然后检查 AGENTS.md。 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { build } from 'esbuild';
import { chromium } from 'playwright';
import { readFileSync, mkdirSync, writeFileSync } from 'node:fs';
import { resolve, dirname } from 'node:path';

test('full feature shells keep term filters in the header and model actions outside scrolling', async () => {
  const bundle = await build({
    stdin: {
      resolveDir: process.cwd(),
      loader: 'tsx',
      contents: `
import {mountFeature} from './ui/surfaces/workspace/mount';
import {setLocale} from './ui/shared/i18n';
import {iconSvg} from './ui/shared/icons';
let mounts=[];
window.show=async(width,height,language,font=16,theme='dark',presetNames)=>{
 mounts.forEach(m=>m.dispose());mounts=[];document.querySelector('main').replaceChildren();setLocale(language);
 for(const id of ['terms','model']){
  const pane=document.createElement('section');pane.className='csw-workbench-pane';pane.dataset.test=id;pane.style.cssText='display:flex;flex-direction:column;width:'+width+'px;height:'+height+'px';
  pane.style.background=theme==='light'?'#fafafa':theme==='black'?'#000':'#2b2b2b';
  pane.style.color=theme==='light'?'#202020':'#eee';
  pane.style.setProperty('--csw-text',theme==='light'?'#202020':'#eee');
  pane.style.setProperty('--csw-muted',theme==='light'?'#6f6f6f':'#aaa');
  pane.innerHTML='<header class="csw-feature-pane-head"><nav class="csw-workbench-tabs" data-icon-tabs><button aria-label="'+id+'">'+iconSvg('feature-'+id)+'</button></nav><div class="csw-feature-header-actions"></div></header><div class="csw-feature-content"><div class="feature-mount" style="height:100%"></div></div>';document.querySelector('main').append(pane);
  const selection={model:'model-0',reasoning:'high',speed:'standard'};
  const state=id==='terms'?{entries:[{id:'a',name:'布局',english:'Layout',definition:'合成词义',category:[]},{id:'b',name:'Viewport',english:'Viewport',definition:'合成词义',category:[]}],preferences:{enabled:true,semantic:true,favorites:['b'],mastered:['a']},involved:['a','b'],context:'synthetic',phase:'ready',message:''}:{revision:1,preferences:{enabled:true,pinned:Array.from({length:8},(_,i)=>'model-'+i),presets:Array.from({length:5},(_,i)=>({id:'p'+i,agent:'codex',name:i===0?'用于复杂任务的长预设名称 VeryLongModelPresetNameWithoutSpaces':'Model '+i,selection:{...selection,model:'model-'+i,reasoning:['high','ultra','low','medium','xhigh'][i],speed:i===0?'fast':'standard'}}))},snapshot:{target:{id:'synthetic'},revision:'one',status:'ready',current:selection,models:Array.from({length:8},(_,i)=>({id:'model-'+i,label:'Model '+i,reasoning:['low','medium','high','xhigh','max','ultra'],fast:true}))}};
  if (id==='model' && presetNames) {
    state.preferences.presets = presetNames.map(([name, reasoning, speed], index) => ({
      id: 'compact-' + index,
      agent: 'codex',
      name,
      selection: {model: 'model-' + index, reasoning, speed},
    }));
    presetNames.forEach(([name], index) => {state.snapshot.models[index].label = name;});
  }
  state.appearance={theme,fontSizes:{terms:font,model:font},...(theme==='black'?{surface:{theme:'black'}}:{})};
  const m=mountFeature(pane.querySelector('.feature-mount'),{id,owner:'test',open:true,placement:'sidebar',view:{},size:[width,height],reveal:1,pending:null},'test','sidebar',async()=>state,()=>{});mounts.push(m);pane.querySelector('.csw-feature-header-actions').append(m.headerActions);
 }
};`,
    },
    bundle: true,
    write: false,
    jsx: 'automatic',
    plugins: [
      {
        name: 'inline-css',
        setup(b) {
          b.onResolve({ filter: /\.css\?inline$/ }, (a) => ({
            path: resolve(dirname(a.importer), a.path.split('?')[0]),
            namespace: 'css-text',
          }));
          b.onLoad({ filter: /.*/, namespace: 'css-text' }, (a) => ({
            contents: readFileSync(a.path, 'utf8'),
            loader: 'text',
          }));
        },
      },
    ],
  });
  const browser = await chromium.launch({ headless: true });
  const geometry = [];
  try {
    const page = await browser.newPage({
      viewport: { width: 1400, height: 850 },
      reducedMotion: 'reduce',
    });
    const errors = [];
    page.on('pageerror', (e) => errors.push(e.message));
    await page.setContent(
      '<style>body{background:#181818;color:#eee;--csw-text:#eee;--csw-muted:#aaa;--csw-accent:#aaa;--feature-refresh-opacity:1;--csw-chrome-font:16px}main{display:flex;gap:24px}</style><main></main>',
    );
    await page.addStyleTag({ content: readFileSync('ui/surfaces/workspace/styles.css', 'utf8') });
    await page.addScriptTag({ content: bundle.outputFiles[0].text });
    for (const [width, height, language, font = 16, theme = 'dark'] of [
      [240, 280, 'zh-CN'],
      [240, 280, 'en'],
      [240, 650, 'zh-CN'],
      [520, 420, 'en'],
      [240, 320, 'en', 20],
      [240, 420, 'zh-CN', 32],
      [240, 650, 'en', 16, 'light'],
      [520, 420, 'zh-CN', 16, 'black'],
    ]) {
      await page.evaluate((args) => window.show(...args), [width, height, language, font, theme]);
      const terms = page.locator('[data-test=terms]'),
        model = page.locator('[data-test=model]');
      await terms.locator('.term-brick').first().waitFor();
      const filters = terms.locator('header .palboo-term-filters button');
      assert.equal(await filters.count(), 4);
      assert.deepEqual(
        (await filters.allTextContents()).map((text) => text.trim()),
        ['', '', '', ''],
      );
      assert.equal(await terms.locator('.term-module nav').count(), 0);
      const boxes = await terms.evaluate((n) => {
        const s = n.querySelector('.feature-mount').shadowRoot,
          b = s.querySelector('.feature-body').getBoundingClientRect(),
          t = s.querySelector('.term-brick').getBoundingClientRect();
        return {
          left: t.left - b.left,
          top: t.top - b.top,
          buttons: [...n.querySelectorAll('.palboo-term-filters button')].map((b) => ({
            w: b.getBoundingClientRect().width,
            h: b.getBoundingClientRect().height,
          })),
        };
      });
      assert.equal(boxes.left, 12);
      assert.equal(boxes.top, 12);
      assert.ok(boxes.buttons.every((b) => b.w >= 28 && b.h >= 28));
      await filters.nth(2).focus();
      await page.keyboard.press('Enter');
      assert.deepEqual(await terms.locator('.term-brick').allTextContents(), ['Viewport']);
      const buttons = model.locator('header .model-preset-actions button');
      assert.equal(await buttons.count(), 3);
      const toolbar = () =>
        model.evaluate((n) => {
          const s = n.querySelector('.feature-mount').shadowRoot,
            header = n.querySelector('header').getBoundingClientRect(),
            actions = n.querySelector('.model-preset-actions').getBoundingClientRect();
          return {
            top: actions.top,
            inside: actions.top >= header.top && actions.bottom <= header.bottom,
            bodyWidth: s.querySelector('.feature-body').clientWidth,
            scrollWidth: s.querySelector('.feature-body').scrollWidth,
          };
        });
      const before = await toolbar();
      assert.equal(before.inside, true, JSON.stringify({ width, height, before }));
      assert.ok(before.scrollWidth <= before.bodyWidth + 1);
      for (const selector of ['.model-collections', '.model-favorites']) {
        const scroll = model.locator(selector);
        const overflow = await scroll.evaluate((node) => {
          const style = getComputedStyle(node);
          return {
            canScroll: node.scrollHeight > node.clientHeight,
            scrollbar: style.scrollbarWidth,
            overflow: style.overflowY,
          };
        });
        assert.equal(overflow.scrollbar, 'none');
        assert.equal(overflow.overflow, 'auto');
        if (width === 240 && height === 280) {
          assert.equal(overflow.canScroll, true, selector);
          await scroll.hover();
          await page.mouse.wheel(0, 70);
          await page.waitForFunction(
            (selector) =>
              document
                .querySelector('[data-test=model] .feature-mount')
                .shadowRoot.querySelector(selector).scrollTop > 0,
            selector,
          );
        }
      }
      const after = await toolbar();
      assert.ok(
        Math.abs(before.top - after.top) < 1,
        'scrolling models keeps the toolbar at the top',
      );
      const custom = model.locator('.model-preset-choice').first();
      assert.equal(
        await custom.textContent(),
        '用于复杂任务的长预设名称 VeryLongModelPresetNameWithoutSpaces',
      );
      assert.equal(await custom.locator('svg, .model-preset-reasoning').count(), 0);
      assert.ok(await custom.evaluate((node) => node.scrollWidth <= node.clientWidth + 1));
      const presetGeometry = await model
        .locator('.model-preset-choice:has(.model-preset-reasoning)')
        .evaluateAll((buttons) =>
          buttons.map((button) => {
            const b = button.getBoundingClientRect(),
              reason = button.querySelector('.model-preset-reasoning'),
              r = reason.getBoundingClientRect();
            return {
              label: reason.textContent.trim(),
              inside:
                r.left >= b.left &&
                r.right <= b.right + 1 &&
                r.top >= b.top &&
                r.bottom <= b.bottom,
              fits: button.scrollWidth <= button.clientWidth + 1,
            };
          }),
        );
      assert.ok(
        presetGeometry.every((p) => p.inside && p.fits),
        JSON.stringify({ width, font, presetGeometry }),
      );
      assert.deepEqual(
        presetGeometry.map((p) => p.label),
        ['· Ultra', '· Low', '· Medium', '· Xhigh'],
      );
      await model
        .getByRole('button', { name: language === 'en' ? 'Edit preset' : '编辑预设', exact: true })
        .click();
      await model.locator('.model-preset-tag .model-preset-choice').first().click();
      const editor = model.locator('.model-preset-editor');
      assert.equal(await editor.locator('.model-preset-reasoning').innerText(), 'High');
      assert.ok(await editor.evaluate((node) => node.scrollWidth <= node.clientWidth + 1));
      await page.keyboard.press('Escape');
      assert.equal(await editor.count(), 0);
      await model.locator('.model-preset-edit').focus();
      await page.keyboard.press('Escape');
      assert.equal(await model.locator('.model-preset-edit').getAttribute('aria-pressed'), 'false');
      await page.mouse.move(1300, 800);
      if (process.env.PALBOO_TEST_SCREENSHOTS === '1' && (height === 650 || width === 520)) {
        mkdirSync('target/reports/compact-feature-layout', { recursive: true });
        await model.screenshot({
          path: `target/reports/compact-feature-layout/presets-${width}-${theme}.png`,
        });
      }
      geometry.push({
        width,
        height,
        language,
        font,
        theme,
        terms: boxes,
        meter: before,
        presets: presetGeometry,
      });
    }
    const densePresets = [
      ['GPT-6.2-Sol', 'xhigh', 'ultrafast'],
      ['GPT-6.2-Astra', 'xhigh', 'standard'],
      ['GPT-6.2-Astra', 'xhigh', 'fast'],
      ['GPT-6.2-Sol', 'xhigh', 'standard'],
      ['DeepSeek-V4.1-Flash · WorkBuddy', 'max', 'standard'],
    ];
    await page.evaluate(
      (presets) => window.show(505, 420, 'zh-CN', 20.8, 'black', presets),
      densePresets,
    );
    const chips = page.locator('[data-test=model] .model-preset-choice');
    await chips.first().waitFor();
    const packed = await chips.evaluateAll((buttons) =>
      buttons.map((button) => ({
        label: button.getAttribute('aria-label'),
        top: button.getBoundingClientRect().top,
        height: button.getBoundingClientRect().height,
        fits: button.scrollWidth <= button.clientWidth + 1,
      })),
    );
    assert.equal(packed.length, densePresets.length);
    assert.equal(new Set(packed.map((chip) => chip.top)).size, 2, JSON.stringify(packed));
    assert.ok(
      packed.every(
        (chip, index) =>
          chip.label.startsWith(densePresets[index][0] + ' · ') && chip.height >= 28 && chip.fits,
      ),
    );
    assert.deepEqual(errors, []);
    mkdirSync('target/reports/compact-feature-layout', { recursive: true });
    writeFileSync(
      'target/reports/compact-feature-layout/geometry.json',
      JSON.stringify(geometry, null, 2),
    );
  } finally {
    await browser.close();
  }
});
