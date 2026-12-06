/* [INPUT]: 真实宿主外观采样器、设置主题菜单与控件、合成样式/修订 API。
 * [OUTPUT]: 新旧宿主设置角色与字形、双配色强制重采和缓存、导航/控件、旧主题兼容及草稿/保存回归。
 * [POS]: 隔离浏览器，不读取真实聊天或修改用户设置。
 * [PROTOCOL]: 变更时更新此头部，然后检查 AGENTS.md。 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { build } from 'esbuild';
import { readFile, mkdir } from 'node:fs/promises';
import { chromium } from 'playwright';

test('host settings typography follows the loaded role in both palettes, including CSSOM refreshes', async () => {
  const bundle = await build({
    stdin: {
      resolveDir: process.cwd(),
      contents: "export { readSettingsAppearance } from './ui/codex/appearance.js'",
    },
    globalName: 'hostSampler',
    bundle: true,
    write: false,
  });
  const browser = await chromium.launch();
  try {
    const page = await browser.newPage();
    await page.setContent(`<html data-theme="light"><head><style data-codex-app-themes>
      :root, [data-theme="light"], [data-theme="dark"] {
        --app-color-background-surface: #fff; --app-color-text-foreground: #222;
        --text-heading-lg: 24px; --text-heading-app: 28px;
        --text-form-title: 22px; --text-base: 14px; --text-lg: 16px; --text-sm: 13px;
        --font-weight-normal: 400; --font-weight-medium: 500;
      }
      [data-theme="dark"] { --app-color-background-surface: #222; --text-heading-app: 32px }
      body { font: 15px/20px sans-serif }
      .heading-lg { font-family: serif; font-size: var(--text-heading-lg); line-height: 1.2 }
      .font-normal { font-weight: var(--font-weight-normal) }
      .font-medium { font-weight: var(--font-weight-medium) }
      .text-base { font-size: var(--text-base); line-height: 1.5 }
      .text-lg { font-size: var(--text-lg); line-height: 1.5 }
      .text-sm { font-size: var(--text-sm); line-height: 19px }
      section .font-medium.text-base { font-family: monospace; letter-spacing: .25px }
      .text-sm > .break-words { font-family: cursive; letter-spacing: .5px }
      [data-theme="dark"] .text-sm > .break-words { font-family: serif }
      .font-normal.text-secondary { font-family: fantasy; letter-spacing: .75px }
      [class~="leading-[18px]"] { line-height: 18px }
    </style></head><body><main><h1 class="heading-lg" style="font-size:99px"></h1>
    <textarea></textarea></main></body></html>`);
    await page.addScriptTag({ content: bundle.outputFiles[0].text });
    await page.evaluate(() => {
      const main = document.querySelector('main');
      const draft = main.querySelector('textarea');
      draft.focus();
      const forbidden = () => {
        throw new Error('private content read');
      };
      Object.defineProperty(main, 'innerText', { get: forbidden });
      Object.defineProperty(main, 'textContent', { get: forbidden });
      Object.defineProperty(draft, 'value', { get: forbidden });
    });
    const read = (force = false) =>
      page.evaluate((refresh) => window.hostSampler.readSettingsAppearance(refresh), force);
    const font = (geometry, role) =>
      ['Size', 'Weight', 'LineHeight', 'Tracking', 'Family'].map((key) => geometry[role + key]);
    const legacy = await read();
    assert.deepEqual(font(legacy.geometry, 'pageTitle'), [
      '24px',
      '400',
      '28.8px',
      'normal',
      'serif',
    ]);
    assert.equal(legacy.palettes.dark.geometry.pageTitleSize, '24px');

    const modernRule = '.settings-dialog-panel-header h1';
    await page.addStyleTag({
      content:
        modernRule +
        ' { font: 400 var(--text-heading-app)/1.25 monospace; letter-spacing: -0.5px }',
    });
    const modern = await read();
    assert.deepEqual(font(modern.geometry, 'pageTitle'), [
      '28px',
      '400',
      '35px',
      '-0.5px',
      'monospace',
    ]);
    assert.deepEqual(font(modern.geometry, 'heading'), [
      '14px',
      '500',
      '21px',
      '0.25px',
      'monospace',
    ]);
    assert.deepEqual(font(modern.geometry, 'rowLabel'), [
      '13px',
      '500',
      '19px',
      '0.5px',
      'cursive',
    ]);
    assert.deepEqual(font(modern.geometry, 'description'), [
      '13px',
      '400',
      '18px',
      '0.75px',
      'fantasy',
    ]);
    assert.equal(modern.geometry.headingLargeSize, '16px');
    assert.equal(modern.geometry.headingLargeLineHeight, '24px');
    assert.equal(modern.palettes.dark.geometry.pageTitleLineHeight, '40px');
    assert.equal(modern.palettes.dark.geometry.rowLabelFamily, 'serif');

    const cached = await page.evaluate(() => {
      const style = document.head.lastElementChild.sheet.cssRules[0].style;
      style.setProperty('font-size', 'calc(var(--text-heading-app) + 2px)');
      style.fontFamily = 'cursive';
      const rules = document.querySelector('style[data-codex-app-themes]').sheet.cssRules;
      const dark = [...rules].find((rule) => rule.selectorText === '[data-theme="dark"]');
      dark.style.setProperty('--app-color-background-surface', '#303030');
      const observer = new MutationObserver(() => {});
      observer.observe(document.body, { subtree: true, childList: true });
      const snapshot = window.hostSampler.readSettingsAppearance();
      const remounts = observer.takeRecords().length;
      observer.disconnect();
      return {
        size: snapshot.geometry.pageTitleSize,
        dark: snapshot.palettes.dark.colors.page,
        remounts,
      };
    });
    assert.deepEqual(cached, { size: '28px', dark: '#222', remounts: 0 });
    const refreshed = await read(true);
    assert.deepEqual(font(refreshed.geometry, 'pageTitle'), [
      '30px',
      '400',
      '37.5px',
      '-0.5px',
      'cursive',
    ]);
    assert.equal(refreshed.palettes.light.geometry.pageTitleSize, '30px');
    assert.equal(refreshed.palettes.dark.geometry.pageTitleSize, '34px');
    assert.equal(refreshed.palettes.dark.colors.page, '#303030');

    await page.evaluate(() => {
      const panel = document.createElement('div');
      panel.className = 'settings-dialog-content';
      panel.innerHTML =
        '<div class="settings-dialog-panel-header"><h1 style="font-family:fantasy"></h1></div>' +
        '<section data-density="compact"><div class="text-base font-medium text-default" style="font-size:55px"></div></section>' +
        '<section><div class="text-base font-medium text-default" style="font-size:17px"></div></section>';
      document.body.append(panel);
    });
    const visible = await read();
    assert.equal(visible.geometry.pageTitleFamily, 'fantasy');
    assert.equal(visible.geometry.headingSize, '17px');
    assert.equal(visible.palettes.dark.geometry.pageTitleFamily, 'cursive');
    await page.evaluate(() => document.querySelector('.settings-dialog-content').remove());
    assert.equal((await read()).geometry.headingSize, '14px');
    assert.deepEqual(
      await page.evaluate(() => [
        document.documentElement.dataset.theme,
        document.activeElement.tagName,
        document.querySelectorAll('[data-palboo-appearance-probe]').length,
        document.body.children.length,
      ]),
      ['light', 'TEXTAREA', 0, 1],
    );

    // Older token-only snapshots retain their values when no settings classes are loaded.
    await page.setContent(
      '<style>:root{--app-color-background-surface:white;--app-color-text-foreground:black;--text-heading-lg:1.55rem;--text-heading-app:3rem;--text-form-title:1.1rem}</style>',
    );
    const sparse = await read(true);
    assert.equal(sparse.geometry.pageTitleSize, '1.55rem');
    assert.equal(sparse.geometry.headingSize, '1.1rem');
    assert.equal(sparse.geometry.pageTitleFamily, undefined);
    assert.equal(sparse.palettes, undefined);
  } finally {
    await browser.close();
  }
});

test('settings use only host appearance while preserving modes and drafts', async () => {
  const bundle = await build({
    stdin: {
      resolveDir: process.cwd(),
      loader: 'tsx',
      contents: `
import React from 'react';import {createRoot} from 'react-dom/client';
import {SettingsTheme} from './ui/settings/settings-theme';
import {PanelSettings} from './ui/settings/panel-settings';
import {Input} from './ui/settings/components/ui/input';
import {Button} from './ui/settings/components/ui/button';
import {Switch} from './ui/settings/components/ui/switch';
import {NativeSelect} from './ui/settings/components/ui/native-select';
import {LiquidVariantToggle} from './ui/settings/liquid-variant-toggle';
import {Field} from './ui/settings/settings-controls';
import {IconButton} from './ui/settings/components/ui/button';
import {Icon} from './ui/shared/icons/react';
import {readSettingsAppearance} from './ui/codex/appearance';
import {SettingsSearch} from './ui/settings/settings-search';
import {SettingsDetail} from './ui/settings/settings-detail';
import {DirectionPicker} from './ui/settings/direction-picker';
import {useSettingsMotion} from './ui/settings/settings-motion';
function MotionProbe({identity}) { const ref = useSettingsMotion(identity); return <div ref={ref} id="motion-probe">动效</div>; }
window.readHost=readSettingsAppearance;
window.mount=createRoot(document.getElementById('root'));
const body = { source:'body', fontFamily:'Georgia, serif', fontSize:14, fontWeight:'430', lineHeight:21, letterSpacing:'normal', zoom:1.5, fontFeatureSettings:'"liga" 0', fontVariationSettings:'"wght" 430' };
const session = { source:'session', fontFamily:'Georgia, serif', fontSize:17, fontWeight:'430', lineHeight:24, letterSpacing:'normal', zoom:1.5 };
window.render=(host,appearance,fontFamily)=>window.mount.render(<div className="settings-app">
<SettingsTheme codexTheme={host?.theme} hostAppearance={host} appearance={appearance}
  typography={{...body,sources:{body:fontFamily ? {...body,fontFamily} : body,session}}} />
<SettingsSearch/>
<MotionProbe identity={host?.theme}/>
<nav className="settings-nav" aria-label="测试分类"><section className="settings-nav-group"><h2>界面</h2><div className="settings-nav-children"><a href="#sample" aria-current="page">外观与字体</a><a href="#other">启动与连接</a></div></section></nav>
<main className="settings-content"><div className="settings-form-column">
<section className="settings-section"><h2 id="section-heading">显示与操作</h2></section>
<Field label="服务地址" id="draft"><Input id="draft" defaultValue="保留草稿"/></Field>
<Field label="显示方式" id="select"><NativeSelect id="select" controlWidth="short" defaultValue="a"><option value="a">跟随当前窗口 / Follow the current window</option><option value="b">固定显示器 / Fixed display</option></NativeSelect></Field>
<NativeSelect aria-label="液态材质" action={<LiquidVariantToggle id="clear-star" label="Clear 变体" value="clear" onChange={()=>{}}/>}><option>液态</option></NativeSelect>
<Input id="padded-input" className="pr-[43px]" defaultValue="example"/>
<IconButton id="icon" aria-label="刷新"><Icon name="refresh"/></IconButton>
<Button id="action">保存</Button><Button disabled id="disabled">不可用</Button>
<Button id="outline" variant="outline">检查连接</Button>
<div className="settings-choice"><button id="selected-choice" aria-pressed="true">当前布局</button><button aria-pressed="false">另一布局</button></div>
<div className="settings-entry" id="compound"><Input className="settings-entry-name" aria-label="组合名称" defaultValue="我的名称"/><textarea className="settings-entry-content" aria-label="组合正文" defaultValue="草稿正文"/></div>
<Input id="invalid" aria-label="无效输入" aria-invalid="true" defaultValue="example"/>
<input id="slider" type="range" aria-label="位置" defaultValue="50"/>
<Switch aria-label="功能开关" checked onCheckedChange={()=>{}}/>
<SettingsDetail id="sample" title="上下文与连接细节"><Input aria-label="抽屉草稿" defaultValue="保留抽屉草稿"/><button type="button" title="抽屉提示">提示测试</button></SettingsDetail>
<DirectionPicker library={[{id:'demo',name:'示例方向',instruction:'说明',enabled:true}]} builtIns={[{id:'demo'}]} selected={[]} onSelect={()=>{}}/>
<PanelSettings value={appearance} section="surfaces" page="appearance"/>
</div></main></div>);`,
    },
    bundle: true,
    write: false,
    jsx: 'automatic',
  });
  const html = await readFile('target/web/index.html', 'utf8');
  let css = '';
  for (const [, href] of html.matchAll(/<link rel="stylesheet"[^>]*href="([^"]+)"/g))
    css += await readFile(`target/web${href}`, 'utf8');
  const browser = await chromium.launch({ headless: true });
  try {
    const page = await browser.newPage({
      viewport: { width: 900, height: 720 },
      reducedMotion: 'reduce',
    });
    let pref = {
      revision: 1,
      settingsTheme: 'codex',
      ui: { dockWidth: 360 },
      typography: { mode: 'custom', customSize: 24, scale: 150, source: 'body' },
    };
    const writes = [];
    let reject = false;
    await page.route('http://fixture.test/**', async (route) => {
      if (route.request().url().includes('/api/appearance')) {
        const body = route.request().postDataJSON();
        if (body) {
          writes.push(body);
          if (reject) {
            reject = false;
            return route.fulfill({ status: 409, json: { ok: false, message: 'conflict' } });
          }
          pref = { ...pref, ...body, revision: pref.revision + 1 };
        }
        return route.fulfill({ json: pref });
      }
      return route.fulfill({ contentType: 'text/html', body: '<div id="root"></div>' });
    });
    await page.goto('http://fixture.test');
    await page.addStyleTag({ content: css });
    await page.addScriptTag({ content: bundle.outputFiles[0].text });
    const hostPage = await browser.newPage();
    await hostPage.setContent('<div id="root"></div>');
    await hostPage.addScriptTag({ content: bundle.outputFiles[0].text });
    const sample = async (dark = false, size = 20) =>
      hostPage.evaluate(
        ({ dark, size }) => {
          const r = document.documentElement;
          r.className = dark ? 'theme-dark' : 'theme-light';
          r.style.fontSize = size + 'px';
          r.style.lineHeight = '1.5';
          r.style.fontFeatureSettings = '"liga" 0';
          r.style.fontVariationSettings = '"wght" 430';
          const tokens = {
            '--app-color-background-surface': dark ? '#101010' : '#ffffff',
            '--app-color-text-foreground': dark ? '#ededed' : '#1f2328',
            '--codex-theme-accent-color': '#a67df2',
            '--app-color-background-button-secondary-hover': dark ? '#292929' : '#eeeeee',
            '--app-color-text-accent': '#7849d1',
            '--color-token-input-border': dark ? '#444444' : '#dddddd',
            '--color-token-focus-border': '#a67df2',
            '--color-token-list-hover-background': dark ? '#303030' : '#f0f0f0',
            '--app-color-background-accent-hover': dark ? '#3d284f' : '#ede5fc',
            '--font-ui-family': 'Georgia, serif',
            '--font-ui-weight': '430',
            '--text-sm': '17px',
            '--text-sm--line-height': '24px',
            '--font-weight-medium': '500',
            '--text-form-title': '1rem',
            '--text-form-title--line-height': '1.625',
            '--color-text-tertiary': dark ? '#aaaaaa' : '#777777',
            '--app-color-text-on-accent': '#000000',
            '--spacing': '.25rem',
            '--control-radius-md': 'calc(.5rem * 1.25)',
            '--radius-button-action': 'calc(.625rem * 1.25)',
            '--radius-button-toolbar': '9999px',
            '--menu-radius': 'calc(1rem * 1.25)',
            '--menu-item-radius': 'calc(.75rem * 1.25)',
            '--control-size-lg': '2.25rem',
            '--control-gutter-md': '.75rem',
            '--menu-item-padding': 'calc(.25rem * 1.25) calc(.25rem * 2)',
            '--app-menu-gutter': '10px',
            '--app-menu-item-padding': '6px 10px',
            '--app-menu-item-height': '36px',
            '--switch-track-width': '32px',
            '--switch-track-height': '19px',
            '--switch-thumb-size': 'calc(19px - 2 * 3px)',
            '--switch-thumb-offset': '3px',
            '--codex-corner-shape': 'superellipse(1.5)',
            '--input-outline-border-color-hover': '#888888',
            '--input-outline-border-color': '#bbbbbb',
            '--input-outline-border-color-focus': '#666666',
            '--color-background-primary-ghost-hover': dark ? '#353535' : '#f5f5f5',
            '--color-background-primary-ghost-active': dark ? '#454545' : '#e5e5e5',
            '--color-background-segmented-selected': dark ? '#383838' : '#e8e8e8',
            '--color-background-segmented-selected-hover': dark ? '#484848' : '#d8d8d8',
            '--slider-track-color': dark ? '#555555' : '#dddddd',
            '--input-placeholder-text-color': '#777777',
            '--color-background-primary-solid': dark ? '#eeeeee' : '#222222',
            '--color-background-primary-solid-hover': dark ? '#dddddd' : '#333333',
            '--color-background-primary-solid-active': dark ? '#cccccc' : '#444444',
            '--color-text-primary-solid': dark ? '#111111' : '#ffffff',
            '--color-background-disabled': '#eeeeee',
            '--color-border-disabled': '#dddddd',
            '--color-text-disabled': '#888888',
            '--color-background-text-selection': '#e6d6ff',
            '--menu-background-color': dark ? '#222222' : '#fafafa',
            '--menu-box-shadow': dark ? '0 4px 12px #0009' : '0 4px 12px #0003',
            '--menu-font-size': '.875rem',
            '--menu-line-height': '1.5',
            '--menu-backdrop-filter': 'blur(8px)',
            '--dialog-backdrop-dim-background': '#0000004d',
            '--modal-backdrop-dim-shadow': '0 12px 32px #0003',
            '--transition-duration-basic': '120ms',
            '--transition-duration-moderate': '180ms',
            '--transition-ease-basic': 'ease-in-out',
            '--ease-enter': 'cubic-bezier(.2,.8,.2,1)',
            '--cubic-exit': 'cubic-bezier(.8,0,.4,1)',
            '--tooltip-background-color': '#252525',
            '--tooltip-text-color': '#fefefe',
            '--tooltip-border-radius': '13px',
            '--tooltip-font-size': '15px',
            '--tooltip-padding-inline': '12px',
          };
          for (const [k, v] of Object.entries(tokens)) r.style.setProperty(k, v);
          return window.readHost();
        },
        { dark, size },
      );
    const render = (host, fontFamily) =>
      page.evaluate(({ host, pref, fontFamily }) => window.render(host, pref, fontFamily), {
        host,
        pref,
        fontFamily,
      });
    const color = (selector) =>
      page.locator(selector).evaluate((n) => getComputedStyle(n).backgroundColor);
    const waitColor = (expected) =>
      page.waitForFunction(
        (v) => getComputedStyle(document.documentElement).backgroundColor === v,
        expected,
      );
    let light = await sample();
    await render(light);
    await waitColor('rgb(255, 255, 255)');
    const geometry = () =>
      page.evaluate(() => {
        const style = (id) => getComputedStyle(document.querySelector(id));
        return {
          radius: style('#draft').borderRadius,
          buttonRadius: style('#action').borderRadius,
          height: style('#draft').height,
          fieldMargin: style('.settings-field').marginBottom,
          switchWidth: style('[role=switch]').width,
          switchHeight: style('[role=switch]').height,
          thumbSize: style('[data-slot=switch-thumb]').width,
          thumbOffset: style('[data-slot=switch-thumb]').translate,
          reservedPadding: style('#padded-input').paddingRight,
          iconPadding: style('#icon').paddingLeft,
          menuRadius: style('.settings-theme-menu').borderRadius,
        };
      });
    assert.deepEqual(await geometry(), {
      radius: '10px',
      buttonRadius: '12.5px',
      height: '36px',
      fieldMargin: '16px',
      switchWidth: '32px',
      switchHeight: '19px',
      thumbSize: '13px',
      thumbOffset: '16px',
      reservedPadding: '43px',
      iconPadding: '0px',
      menuRadius: '20px',
    });
    assert.equal(await page.locator('html').getAttribute('data-settings-style'), 'chatgpt');
    assert.equal(
      await page.locator('#clear-star').evaluate((n) => getComputedStyle(n).color),
      'rgb(166, 125, 242)',
      'selected Clear star follows the host accent',
    );
    const navigationStyle = () =>
      page.locator('.settings-nav-children a[aria-current]').evaluate((n) => {
        const s = getComputedStyle(n);
        return {
          size: s.fontSize,
          weight: s.fontWeight,
          line: s.lineHeight,
          font: s.fontFamily,
          marker: getComputedStyle(n, '::before').content,
        };
      });
    assert.deepEqual(await navigationStyle(), {
      size: '17px',
      weight: '430',
      line: '24px',
      font: 'Georgia, serif',
      marker: 'none',
    });
    assert.equal(await color('.settings-nav-children a[aria-current]'), 'rgb(238, 238, 238)');
    assert.equal(
      await page
        .locator('.settings-nav-children a[aria-current]')
        .evaluate((n) => getComputedStyle(n).color),
      'rgb(31, 35, 40)',
    );
    assert.equal(
      await page.locator('.settings-nav-group h2').evaluate((n) => getComputedStyle(n).fontSize),
      '17px',
    );
    const groupDot = await page.locator('.settings-nav-group h2').evaluate((n) => {
      const dot = getComputedStyle(n, '::after');
      return { content: dot.content, width: dot.width, color: dot.backgroundColor };
    });
    assert.equal(groupDot.content, '\"\"');
    assert.equal(groupDot.width, '4px', 'only category headings keep the requested small accent');
    assert.equal(
      groupDot.color,
      await page.locator('.settings-nav-group h2').evaluate((n) => {
        const probe = document.createElement('span');
        probe.style.color = 'var(--buddy-accent)';
        n.append(probe);
        const color = getComputedStyle(probe).color;
        probe.remove();
        return color;
      }),
    );
    assert.equal(
      await page
        .locator('#section-heading')
        .evaluate((n) => getComputedStyle(n, '::after').content),
      'none',
    );
    const hostNavigation = await navigationStyle();
    for (const width of [360, 640, 641, 900]) {
      await page.setViewportSize({ width, height: 720 });
      assert.deepEqual(await navigationStyle(), hostNavigation, width + 'px host navigation');
      assert.equal(
        await page.locator('#select').evaluate((n) => getComputedStyle(n).borderRadius),
        '9999px',
        width + 'px toolbar select radius',
      );
    }
    assert.equal(
      await page.locator('#draft').evaluate((n) => getComputedStyle(n).fontSize),
      '14px',
      'chat body size ignores workbench and native settings typography',
    );
    assert.match(
      await page.locator('#draft').evaluate((n) => getComputedStyle(n).fontFamily),
      /Georgia/,
    );
    assert.equal(
      await page.locator('html').evaluate((n) => getComputedStyle(n).fontFeatureSettings),
      '"liga" 0',
    );
    assert.equal(
      await page.locator('html').evaluate((n) => getComputedStyle(n).fontVariationSettings),
      '"wght" 430',
    );
    await page.locator('#draft').fill('未保存的新草稿');
    await page.locator('#draft').evaluate((n) => (window.draftNode = n));
    assert.equal(await color('[role=switch][aria-label="功能开关"]'), 'rgb(166, 125, 242)');
    await page.locator('#draft').focus();
    assert.equal(
      await page.locator('#draft').evaluate((n) => getComputedStyle(n).borderColor),
      'rgb(102, 102, 102)',
    );
    assert.equal(await page.locator('#disabled').evaluate((n) => getComputedStyle(n).opacity), '1');
    assert.equal(await color('#disabled'), 'rgb(238, 238, 238)');
    assert.equal(await page.locator('#disabled').isEnabled(), false);
    const before = await color('#action');
    await page.locator('#action').hover();
    assert.notEqual(await color('#action'), before);
    assert.equal(before, 'rgb(34, 34, 34)', 'primary button follows its own semantic role');
    assert.equal(await color('#action'), 'rgb(51, 51, 51)');
    assert.equal(
      await page.locator('#select').evaluate((n) => getComputedStyle(n).borderRadius),
      '9999px',
      'dropdown uses toolbar radius independently of text inputs and action buttons',
    );
    assert.equal(await color('#selected-choice'), 'rgb(232, 232, 232)');
    const selectedBefore = await color('#selected-choice');
    await page.locator('#selected-choice').hover();
    assert.equal(await color('#selected-choice'), 'rgb(216, 216, 216)');
    assert.notEqual(await color('#selected-choice'), selectedBefore);
    const outlineBorder = await page
      .locator('#outline')
      .evaluate((n) => getComputedStyle(n).borderColor);
    await page.locator('#outline').hover();
    assert.equal(await color('#outline'), 'rgb(245, 245, 245)');
    assert.equal(
      await page.locator('#outline').evaluate((n) => getComputedStyle(n).borderColor),
      outlineBorder,
    );
    await page.getByRole('textbox', { name: '组合正文' }).fill('保留组合草稿');
    assert.equal(
      await page.locator('#compound').evaluate((n) => getComputedStyle(n).borderColor),
      'rgb(102, 102, 102)',
    );
    assert.equal(await color('.settings-entry-content'), 'rgba(0, 0, 0, 0)');
    assert.equal(
      await page
        .locator('.settings-entry-content')
        .evaluate((n) => getComputedStyle(n).borderColor),
      'rgba(0, 0, 0, 0)',
    );
    await page.locator('#invalid').focus();
    assert.equal(
      await page.locator('#invalid').evaluate((n) => getComputedStyle(n).borderColor),
      'rgb(180, 35, 24)',
      'error state survives focus',
    );
    await page.locator('#slider').focus();
    await page.keyboard.press('ArrowRight');
    assert.equal(
      await page.locator('#slider').inputValue(),
      '51',
      'styled slider retains native keyboard operation',
    );
    await page.locator('.settings-theme-trigger').click();
    await page.locator('#draft').focus();
    const menuStyles = await page.locator('.settings-theme-menu').evaluate((n) => ({
      padding: getComputedStyle(n).padding,
      itemPadding: getComputedStyle(n.querySelector('button')).padding,
      checkedBackground: getComputedStyle(n.querySelector('[aria-pressed=true]')).backgroundColor,
    }));
    assert.deepEqual(menuStyles, {
      padding: '10px',
      itemPadding: '6px 10px',
      checkedBackground: 'rgba(0, 0, 0, 0)',
    });
    await page.locator('.settings-theme-trigger').click();
    const corners = await page.locator('#draft').evaluate((n) => ({
      supported: CSS.supports('corner-shape', 'superellipse(1.5)'),
      value: getComputedStyle(n).cornerShape,
    }));
    if (corners.supported) assert.equal(corners.value, 'superellipse(1.5)');
    await page.getByRole('button', { name: '搜索设置', exact: true }).click();
    assert.equal(
      await page.locator('.settings-search-dialog').evaluate((n) => getComputedStyle(n).boxShadow),
      'rgba(0, 0, 0, 0.2) 0px 12px 32px 0px',
    );
    await page.keyboard.press('Escape');
    await page.locator('.direction-picker-trigger').click();
    assert.equal(
      await page
        .locator('.direction-picker-panel')
        .evaluate((n) => getComputedStyle(n).borderRadius),
      '20px',
    );
    const searchGeometry = await page.locator('.direction-picker-search').evaluate((n) => {
      const input = n.querySelector('input'),
        icon = n.querySelector('.buddy-icon');
      return {
        textStart:
          input.getBoundingClientRect().left + parseFloat(getComputedStyle(input).paddingLeft),
        iconEnd: icon.getBoundingClientRect().right,
      };
    });
    assert.ok(
      searchGeometry.textStart > searchGeometry.iconEnd,
      'search text clears its leading icon',
    );
    await page.keyboard.press('Escape');
    await page.getByRole('button', { name: '上下文与连接细节', exact: true }).click();
    await page.getByRole('textbox', { name: '抽屉草稿' }).fill('新抽屉草稿');
    assert.deepEqual(
      await page.locator('.settings-detail').evaluate((n) => ({
        inline: getComputedStyle(n).position !== 'fixed',
        modal: n.matches(':modal'),
      })),
      { inline: true, modal: false },
    );
    await page.keyboard.press('Escape');
    assert.equal(writes.length, 0);
    const dark = await sample(true, 22);
    await render(dark);
    await waitColor('rgb(16, 16, 16)');
    assert.equal(
      await page
        .locator('.settings-nav-children a[aria-current]')
        .evaluate((n) => getComputedStyle(n).color),
      'rgb(237, 237, 237)',
      'dark navigation follows host foreground rather than the accent role',
    );
    await render(null);
    await waitColor('rgb(16, 16, 16)');
    const choose = async (name) => {
      const trigger = page.locator('.settings-theme-trigger');
      if ((await trigger.getAttribute('aria-expanded')) !== 'true') await trigger.click();
      await page.locator('.settings-theme-menu').getByRole('button', { name, exact: true }).click();
      await page.waitForFunction(() => !document.querySelector('.settings-theme-trigger').disabled);
    };
    await choose('浅色');
    await waitColor('rgb(255, 255, 255)');
    await render(dark);
    await waitColor('rgb(255, 255, 255)');
    assert.equal(await page.locator('#draft').evaluate((n) => n === window.draftNode), true);
    assert.equal(await page.locator('#draft').inputValue(), '未保存的新草稿');
    assert.equal(await page.getByRole('button', { name: 'Palboo 原有', exact: true }).count(), 0);
    pref = {
      ...pref,
      settingsStyle: 'palboo',
      settingsAccent: { source: 'custom', color: '#ff5a00' },
    };
    await render(light);
    await waitColor('rgb(255, 255, 255)');
    assert.equal((await geometry()).radius, '10px', 'legacy style no longer overrides the host');
    assert.equal(await page.locator('#settings-accent-source').count(), 0);
    reject = true;
    await choose('深色');
    await waitColor('rgb(255, 255, 255)');
    await choose('深色');
    await waitColor('rgb(16, 16, 16)');
    await choose('自动');
    light = await sample(false, 32);
    await render(light);
    await waitColor('rgb(255, 255, 255)');
    assert.equal(
      (await geometry()).radius,
      '10px',
      'native settings text size leaves control geometry stable',
    );
    assert.equal(
      await page.locator('#draft').evaluate((n) => getComputedStyle(n).fontSize),
      '14px',
    );
    for (const width of [360, 740, 1360]) {
      await page.setViewportSize({ width, height: 800 });
      assert.equal(
        await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth),
        true,
      );
      await page.locator('#select').selectOption('b');
      assert.equal(await page.locator('#select').inputValue(), 'b');
      const arrowClear = await page
        .locator('#select')
        .evaluate((n) => parseFloat(getComputedStyle(n).paddingRight) >= 30);
      assert.equal(arrowClear, true);
    }
    await page.locator('.settings-theme-trigger').click();
    await page
      .locator('.settings-theme-menu')
      .getByRole('button', { name: '自动', exact: true })
      .press('ArrowDown');
    assert.equal(await page.evaluate(() => document.activeElement.textContent.trim()), '浅色');
    await page.keyboard.press('Escape');
    assert.equal(
      await page.locator('.settings-theme-trigger').getAttribute('aria-expanded'),
      'false',
    );
    await mkdir('target/reports/settings-theme', { recursive: true });
    await page.screenshot({ path: 'target/reports/settings-theme/follow-light.png' });
    await render(dark);
    await waitColor('rgb(16, 16, 16)');
    await page.screenshot({ path: 'target/reports/settings-theme/follow-dark.png' });
    await page.emulateMedia({ reducedMotion: 'no-preference' });
    await page.mouse.click(890, 700);
    await render(light);
    await page.waitForFunction(() =>
      document
        .querySelector('#motion-probe')
        .getAnimations()
        .some((a) => a.playState === 'running'),
    );
    const reduced = await hostPage.evaluate(() => {
      document.documentElement.dataset.reducedMotion = 'true';
      return window.readHost();
    });
    assert.equal(reduced.reducedMotion, true);
    await render(reduced);
    await page.waitForFunction(
      () => document.documentElement.dataset.settingsReducedMotion === 'true',
    );
    assert.equal(
      await page.locator('#motion-probe').evaluate((n) => n.getAnimations().length),
      0,
      'host preference cancels in-flight motion',
    );
    assert.equal(
      await page.locator('#action').evaluate((n) => getComputedStyle(n).transitionDuration),
      '0s',
    );
    await page.getByRole('button', { name: '上下文与连接细节', exact: true }).click();
    assert.equal(await page.getByRole('textbox', { name: '抽屉草稿' }).inputValue(), '新抽屉草稿');
    await page.keyboard.press('Escape');
    const motionEnabled = await hostPage.evaluate(() => {
      document.documentElement.dataset.reducedMotion = 'false';
      return window.readHost();
    });
    await render(motionEnabled);
    await page.waitForFunction(
      () => document.documentElement.dataset.settingsReducedMotion !== 'true',
    );
    await page.mouse.click(890, 700);
    assert.equal(
      await page
        .locator('#action')
        .evaluate((n) => getComputedStyle(n).transitionDuration.split(',')[0].trim()),
      '0.12s',
    );
    await page.emulateMedia({ reducedMotion: 'reduce' });
    assert.ok(
      await page
        .locator('#action')
        .evaluate((n) => parseFloat(getComputedStyle(n).transitionDuration) <= 0.00001),
      'local accessibility preference still wins',
    );
    assert.ok(
      writes.every((w) =>
        Object.keys(w).every((k) => ['expectedRevision', 'settingsTheme'].includes(k)),
      ),
    );
    // Existing native title content follows host tooltip tokens on detail pages.
    await page.getByRole('button', { name: '上下文与连接细节', exact: true }).click();
    await page.getByRole('button', { name: '提示测试', exact: true }).focus();
    await page.getByRole('tooltip').waitFor({ state: 'visible' });
    assert.equal(
      await page.getByRole('tooltip').evaluate((n) => !!n.closest('dialog[open]')),
      false,
    );
    await page.keyboard.press('Escape');
    await page.getByRole('button', { name: '搜索设置', exact: true }).focus();
    await page.getByRole('tooltip').waitFor({ state: 'visible' });
    assert.equal(await page.getByRole('tooltip').innerText(), '搜索设置');
    assert.equal(
      await page.getByRole('tooltip').evaluate((n) => getComputedStyle(n).backgroundColor),
      'rgb(37, 37, 37)',
    );
    assert.equal(
      await page.getByRole('tooltip').evaluate((n) => getComputedStyle(n).borderRadius),
      '13px',
    );
    await page.keyboard.press('Escape');
    assert.equal(await page.getByRole('tooltip').count(), 0);
    assert.equal(
      await page.getByRole('button', { name: '搜索设置', exact: true }).getAttribute('title'),
      '搜索设置',
    );
    await page.mouse.move(0, 0);
    await page.getByRole('button', { name: '搜索设置', exact: true }).hover();
    await page.getByRole('tooltip').waitFor({ state: 'visible' });
    await page.getByRole('tooltip').hover();
    assert.equal(await page.getByRole('tooltip').isVisible(), true, 'tooltip remains hoverable');
    await page.screenshot({ path: 'target/reports/settings-theme/follow-tooltip.png' });
    await page.keyboard.press('Escape');
    // Both palettes are sampled without changing the host root, focus, or visible theme.
    const pair = await hostPage.evaluate(() => {
      const root = document.documentElement;
      root.removeAttribute('style');
      root.className = '';
      root.dataset.theme = 'light';
      const theme = document.createElement('style');
      theme.dataset.codexAppThemes = '';
      theme.textContent = `:root, [data-theme] { --spacing: 4px; --font-ui-family: Georgia, serif; --color-token-scrollbar-slider-background: var(--app-color-border); }
        :root[data-theme="light"], :root [data-theme="light"] { --app-color-background-surface: #fafafa; --app-color-text-foreground: #121212; --menu-background-color: #f1f1f1; --app-color-border: #cccccc; }
        :root[data-theme="dark"], :root [data-theme="dark"] { --app-color-background-surface: #17191b; --app-color-text-foreground: #f4f4f4; --menu-background-color: #282a2c; --app-color-border: #555555; --font-ui-family: monospace; }`;
      document.head.append(theme);
      const input = document.createElement('input');
      document.body.append(input);
      input.focus();
      const before = root.outerHTML.slice(0, root.outerHTML.indexOf('>') + 1);
      const result = window.readHost();
      const observer = new MutationObserver(() => {});
      observer.observe(document.body, { childList: true, subtree: true });
      window.readHost();
      const repeatedMutations = observer.takeRecords().length;
      observer.disconnect();
      return {
        result,
        unchanged: before === root.outerHTML.slice(0, root.outerHTML.indexOf('>') + 1),
        focused: document.activeElement === input,
        probes: document.querySelectorAll('[data-palboo-appearance-probe]').length,
        repeatedMutations,
      };
    });
    assert.equal(pair.result.palettes.dark.colors.page, '#17191b');
    assert.equal(pair.result.palettes.dark.colors.menu, '#282a2c');
    assert.equal(pair.result.palettes.dark.colors.scrollbar, '#555555');
    assert.equal(pair.result.palettes.dark.typography.fontFamily, 'monospace');
    assert.equal(pair.unchanged && pair.focused, true);
    assert.equal(pair.probes, 0);
    assert.equal(pair.repeatedMutations, 0, 'unchanged snapshots do not remount probes');
    await render(pair.result);
    await choose('深色');
    await waitColor('rgb(23, 25, 27)');
    assert.equal(await page.locator('#draft').inputValue(), '未保存的新草稿');
    assert.equal(await hostPage.locator('html').getAttribute('data-theme'), 'light');
    const updatedPair = await hostPage.evaluate(() => {
      const style = document.querySelector('[data-codex-app-themes]');
      style.textContent = style.textContent.replace('#17191b', '#202224');
      return window.readHost();
    });
    await render(updatedPair);
    await waitColor('rgb(32, 34, 36)');

    // Use an available test-machine font to verify the alias resolves to a real local face.
    const localFont = await page.evaluate(async () => {
      for (const name of ['ArialMT', 'Arial', 'DejaVu Sans', 'Liberation Sans']) {
        try {
          await new FontFace('font-availability-probe', `local(${JSON.stringify(name)})`).load();
          return name;
        } catch {}
      }
      return null;
    });
    assert.ok(localFont, 'test browser supplies a standard local font');
    const alias = `Codex selected ${localFont}`;
    const fontHost = {
      ...pair.result,
      palettes: undefined,
      typography: { ...pair.result.typography, fontFamily: `"${alias}", monospace` },
    };
    await choose('自动');
    await render(fontHost, fontHost.typography.fontFamily);
    await page.waitForFunction(
      (name) =>
        [...document.fonts].some(
          (f) => f.family.replace(/^"|"$/g, '') === name && f.status === 'loaded',
        ),
      alias,
    );
    const fontWidths = await page.evaluate(
      async ({ name, alias }) => {
        const reference = new FontFace('font-reference', `local(${JSON.stringify(name)})`);
        await reference.load();
        document.fonts.add(reference);
        const context = document.createElement('canvas').getContext('2d');
        const width = (family) => {
          context.font = `16px "${family}"`;
          return context.measureText('Hello Palboo 123').width;
        };
        const widths = [width(alias), width('font-reference')];
        document.fonts.delete(reference);
        return widths;
      },
      { name: localFont, alias },
    );
    assert.equal(fontWidths[0], fontWidths[1]);
    await render(pair.result);
    await page.waitForFunction(
      (name) => ![...document.fonts].some((f) => f.family.replace(/^"|"$/g, '') === name),
      alias,
    );
    await hostPage.evaluate(() => document.querySelector('[data-codex-app-themes]').remove());
    assert.equal(
      await hostPage.evaluate(() => {
        document.documentElement.style.removeProperty('--app-color-background-surface');
        return window.readHost();
      }),
      null,
    );

    assert.equal(await page.locator('#draft').inputValue(), '未保存的新草稿');
  } finally {
    await browser.close();
  }
});
