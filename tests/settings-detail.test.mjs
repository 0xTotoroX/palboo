/* [INPUT]: Real detail page, navigation, search and form blur handling in synthetic Chromium.
 * [OUTPUT]: Draft/DOM/scroll retention, no navigation saves, nested confirmation, legacy launcher redirects and direct links.
 * [POS]: Isolated browser; no user configuration or credentials.
 * [PROTOCOL]: Keep tests/AGENTS.md in sync. */
import test from 'node:test';
import assert from 'node:assert/strict';
import { build } from 'esbuild';
import { readFile } from 'node:fs/promises';
import { chromium } from 'playwright';
import { emulateMedia } from './browser-motion.mjs';
const script = (
  await build({
    stdin: {
      loader: 'jsx',
      resolveDir: process.cwd(),
      contents: `
import React,{useState}from'react';import{createRoot}from'react-dom/client';import{flushSync}from'react-dom';
import{SettingsDetail}from'./ui/settings/settings-detail';
import{SettingsForm}from'./ui/settings/settings-controls';
import{SettingsOutline,useSettingsPage}from'./ui/settings/settings-outline';
import{SettingsSearch}from'./ui/settings/settings-search';
import{ConfirmationButton}from'./ui/settings/settings-confirmation';
function App(){const{page,navigate}=useSettingsPage(true);const[draft,setDraft]=useState('原始内容');window.counts??={blur:0,submit:0,delete:0};
const editor={dirty:false,saving:false,remoteChanged:false,form:{},schedule:()=>window.counts.blur++,save:()=>{window.counts.submit++;return Promise.resolve(null)}};
return <div className="settings-app"><SettingsSearch navigate={navigate}/><button data-settings-navigation onClick={()=>navigate('overview','#settings-overview')}>功能</button><button data-settings-navigation onClick={()=>navigate('general','#settings-general')}>系统</button><main className="settings-content"><SettingsForm editor={editor} notify={()=>{}} active><section data-settings-page="general" hidden={page!=='general'}><SettingsDetail id="fixture-diagnostics" title="连接诊断示例"><label htmlFor="fixture-draft">诊断草稿</label><input id="fixture-draft" required value={draft} onChange={e=>setDraft(e.target.value)}/><button type="button">普通操作</button><ConfirmationButton title="删除测试内容？" confirmLabel="确认删除" description="合成测试" onConfirm={async()=>{window.counts.delete++;return true}}>删除测试</ConfirmationButton><div style={{height:1200}}>滚动测试区域</div></SettingsDetail></section><section data-settings-page="overview" hidden={page!=='overview'}><SettingsDetail id="library" title="词库管理"><label htmlFor="term">术语草稿</label><input id="term" defaultValue="词条"/></SettingsDetail></section><button type="submit">提交测试</button></SettingsForm></main></div>}
const root=createRoot(document.getElementById('root'));
root.render(<App/>);
function Directory(){
  const state=useSettingsPage(false);
  return <main data-current={state.page}><SettingsOutline {...state}/></main>;
}
let instance=0;
window.openFixtureRoute=(url,saved)=>{
  history.replaceState(null,'',url);
  sessionStorage.setItem('buddy-settings-page',saved);
  flushSync(()=>root.render(<Directory key={++instance}/>));
};`,
    },
    bundle: true,
    write: false,
    jsx: 'automatic',
    define: { 'process.env.NODE_ENV': '"production"' },
  })
).outputFiles[0].text;
const css = await readFile('ui/settings/settings-controls.css', 'utf8');
async function fixture(hash = 'settings-general') {
  const browser = await chromium.launch({ headless: true });
  const page = await browser.newPage({ viewport: { width: 1360, height: 850 } });
  page.setDefaultTimeout(4000);
  await page.route('http://details.test/**', (r) =>
    r.fulfill({ contentType: 'text/html', body: '<div id="root"></div>' }),
  );
  await page.goto('http://details.test/#' + hash);
  await page.addStyleTag({
    content:
      css +
      '\n:root{--buddy-page:#fafafa;--buddy-text:#27272a;--buddy-subtle:#f1f1f2;--settings-ease:ease}body{margin:0}.settings-detail{box-sizing:border-box}',
  });
  await page.addScriptTag({ content: script });
  return { browser, page };
}
test('detail navigation keeps one native form, drafts, history, focus and reading position', async () => {
  const { browser, page } = await fixture();
  try {
    const open = page.getByRole('button', { name: '连接诊断示例', exact: true });
    const back = page.getByRole('button', { name: '返回设置', exact: true });
    const detail = page.getByRole('region', { name: '连接诊断示例', exact: true });
    const input = page.locator('#fixture-draft');
    const counts = () => page.evaluate(() => window.counts);
    await open.click();
    await detail.waitFor();
    assert.equal(new URL(page.url()).hash, '#settings-general/fixture-diagnostics');
    assert.equal(await open.isVisible(), false);
    assert.equal(await page.locator('dialog[open]').count(), 0);
    await input.fill('未完成的输入');
    await input.evaluate((n) => {
      window.originalInput = n;
      window.originalForm = n.form;
    });
    await page.goBack();
    await detail.waitFor({ state: 'hidden' });
    assert.equal(await open.evaluate((n) => document.activeElement === n), true);
    await page.goForward();
    await detail.waitFor();
    assert.equal(await input.inputValue(), '未完成的输入');
    assert.equal(
      await input.evaluate((n) => n === window.originalInput && n.form === window.originalForm),
      true,
    );
    assert.equal((await counts()).blur, 0);
    await input.focus();
    await page.getByRole('button', { name: '普通操作' }).click();
    assert.equal((await counts()).blur, 1, 'ordinary blur still saves');
    await page.getByRole('button', { name: '删除测试', exact: true }).click();
    await page.keyboard.press('Escape');
    assert.equal(await detail.isVisible(), true, 'Esc closes only the nested confirmation');
    assert.equal((await counts()).delete, 0);
    await page.evaluate(() => window.scrollTo(0, 350));
    await page.evaluate(() => document.querySelector('[data-settings-detail-back]').click());
    await open.click();
    await detail.waitFor();
    assert.equal(await page.evaluate(() => window.scrollY), 350);
    await back.click();
    await page.getByRole('button', { name: '功能', exact: true }).click();
    await page.getByRole('button', { name: '词库管理', exact: true }).click();
    await page.getByLabel('术语草稿').fill('未保存词条');
    await page.getByRole('button', { name: '系统', exact: true }).click();
    await open.click();
    await detail.waitFor();
    assert.equal(await input.inputValue(), '未完成的输入');
    assert.equal(await page.locator('[data-settings-detail-open]').count(), 1);
    await page.setViewportSize({ width: 360, height: 800 });
    await emulateMedia(page, { reducedMotion: 'reduce' });
    assert.equal(
      await page.evaluate(() => document.documentElement.scrollWidth > innerWidth),
      false,
    );
    assert.equal(await detail.evaluate((n) => n.getAnimations().length), 0);
  } finally {
    await browser.close();
  }
});
test('Escape returns from the visible detail at first focus or after render and respects a consumed key', async (t) => {
  const { browser, page } = await fixture();
  t.after(() => browser.close());
  for (const [parent, title, id] of [
    ['系统', '连接诊断示例', 'fixture-diagnostics'],
    ['功能', '词库管理', 'library'],
  ]) {
    await page.getByRole('button', { name: parent, exact: true }).click();
    const parentHash = new URL(page.url()).hash;
    const open = page.getByRole('button', { name: title, exact: true });
    const detail = page.getByRole('region', { name: title, exact: true });
    for (const early of [true, false]) {
      for (const consumed of [false, true]) {
        const label = JSON.stringify({ id, early, consumed });
        await page.evaluate(
          ({ id, early, consumed }) => {
            delete window.escapeHandled;
            const dispatch = (heading) => {
              const event = new KeyboardEvent('keydown', {
                key: 'Escape',
                bubbles: true,
                cancelable: true,
              });
              if (consumed) event.preventDefault();
              heading.dispatchEvent(event);
              window.escapeHandled = event.defaultPrevented;
            };
            if (early) {
              const onFocus = (event) => {
                if (!event.target.matches('#' + id + '-detail [data-settings-detail-heading]'))
                  return;
                document.removeEventListener('focusin', onFocus);
                dispatch(event.target);
              };
              document.addEventListener('focusin', onFocus);
            } else window.dispatchFixtureEscape = dispatch;
          },
          { id, early, consumed },
        );
        await open.evaluate((button) => button.click());
        if (!early)
          await detail
            .getByRole('heading')
            .evaluate((heading) => window.dispatchFixtureEscape(heading));
        await page.waitForFunction(() => typeof window.escapeHandled === 'boolean');
        assert.equal(await page.evaluate(() => window.escapeHandled), true, label);
        if (consumed) {
          assert.equal(await detail.isVisible(), true, label);
          await detail.press('Escape');
        }
        await detail.waitFor({ state: 'hidden' });
        assert.equal(await open.evaluate((n) => n === document.activeElement), true, label);
        assert.equal(new URL(page.url()).hash, parentHash, label);
      }
    }
  }
});

test('settings entry routes resolve fields, legacy pages and saved pages independently of the feature directory', async (t) => {
  const { browser, page } = await fixture();
  t.after(() => browser.close());
  const expectedPages = [
    'prompts',
    'prompt-enhancement',
    'next',
    'model-control',
    'outline',
    'terminology',
    'sites',
    'board',
    'agent-delegation',
    'codex-update-plan',
    'cross-agent-memory',
    'git-history',
    'chat-archive',
  ];
  const cases = [
    ['#settings-model/timeout', 'next'],
    ['#settings-model/%74imeout', 'next'],
    ['#settings-features/api-key-env', 'next'],
    ['#settings-model/quick-prompt-label', 'prompts'],
    ['#settings-limits', 'next'],
    ['?open=model', 'next'],
    ['#settings-app-mode', 'general'],
    ['#settings-app-update', 'general'],
    ['#settings-app-development', 'general'],
    ['#settings-features/app-mode-release', 'general'],
    ['#settings-performance', 'general'],
    ['#settings-grokbot', 'bots'],
    ['#settings-bots', 'bots'],
    ['#settings-simple', 'overview'],
    ['#settings-features', 'overview'],
    ['#settings-surfaces', 'overview'],
    ['#settings-appearance', 'overview'],
    ['#settings-launcher', 'overview'],
    ['#settings-appearance/launcher-click-action', 'overview'],
    ['#settings-overview', 'overview'],
    ['?open=sites', 'sites'],
    ['?open=layout-presets', 'overview'],
    ['?open=sites#settings-backup', 'general'],
    ['?open=layout-presets#settings-fonts', 'overview'],
    ['#unknown', null],
    ['', null],
  ];
  for (const saved of ['board', 'appearance']) {
    for (const [entry, target] of cases) {
      const result = await page.evaluate(
        ({ entry, saved }) => {
          window.openFixtureRoute('/' + entry, saved);
          const nav = document.querySelector('.settings-nav-children');
          return {
            page: document.querySelector('main').dataset.current,
            remembered: sessionStorage.getItem('buddy-settings-page'),
            destinations: [...nav.querySelectorAll('a')].map((a) =>
              a.hash.slice('#settings-'.length),
            ),
          };
        },
        { entry, saved },
      );
      const label = JSON.stringify({ entry, saved });
      assert.equal(result.page, target ?? (saved === 'appearance' ? 'overview' : saved), label);
      assert.equal(result.remembered, result.page, label);
      assert.deepEqual(result.destinations, ['overview', ...expectedPages, 'general'], label);
    }
  }
});
test('initial links and search open the right detail page and retain its fields', async () => {
  const { browser, page } = await fixture('settings-general/fixture-draft');
  try {
    await page.getByRole('region', { name: '连接诊断示例', exact: true }).waitFor();
    assert.equal(await page.evaluate(() => document.activeElement.id), 'fixture-draft');
    await page.getByRole('button', { name: '返回设置', exact: true }).click();
    const search = page.getByRole('searchbox', { name: '搜索设置' });
    await page.getByRole('button', { name: '搜索设置', exact: true }).click();
    await search.fill('术语草稿');
    await search.press('Enter');
    await page.getByRole('region', { name: '词库管理', exact: true }).waitFor();
    assert.equal(await page.evaluate(() => document.activeElement.id), 'term');
    await page.getByLabel('术语草稿').fill('保留词条');
    await page.getByRole('button', { name: '返回设置', exact: true }).click();
    await page.getByRole('button', { name: '搜索设置', exact: true }).click();
    await search.fill('诊断草稿');
    await search.press('Enter');
    await page.getByRole('region', { name: '连接诊断示例', exact: true }).waitFor();
    assert.equal(await page.evaluate(() => document.activeElement.id), 'fixture-draft');
    assert.equal(await page.evaluate(() => window.counts.submit), 0);
  } finally {
    await browser.close();
  }
});

test('form blur schedules only an editable source leaving for an ordinary destination', async (t) => {
  const { browser, page } = await fixture();
  t.after(() => browser.close());
  const rows = await page.evaluate(() => {
    const form = document.querySelector('form');
    const rows = [];
    for (const tag of ['input', 'textarea', 'select', 'editable', 'button', 'link']) {
      const source = document.createElement(
        tag === 'editable' ? 'div' : tag === 'link' ? 'a' : tag,
      );
      if (tag === 'editable') source.contentEditable = 'true';
      if (tag === 'link') source.href = '#';
      form.append(source);
      for (const navigation of [false, true]) {
        source.toggleAttribute('data-settings-navigation', navigation);
        for (const to of ['ordinary', 'navigation', 'submit', 'none']) {
          const target = document.createElement('button');
          target.type = to === 'submit' ? 'submit' : 'button';
          target.toggleAttribute('data-settings-navigation', to === 'navigation');
          form.append(target);
          source.focus();
          if (document.activeElement !== source) throw Error('fixture cannot focus ' + tag);
          const before = window.counts.blur;
          if (to === 'none') source.blur();
          else target.focus();
          rows.push({ tag, navigation, to, scheduled: window.counts.blur - before });
          target.remove();
        }
      }
      source.remove();
    }
    return rows;
  });
  for (const row of rows) {
    const expected =
      ['input', 'textarea', 'select', 'editable'].includes(row.tag) &&
      !row.navigation &&
      ['ordinary', 'none'].includes(row.to);
    assert.equal(row.scheduled, Number(expected), JSON.stringify(row));
  }
});
test('manual submit reveals invalid hidden detail fields without discarding their draft', async () => {
  const { browser, page } = await fixture();
  try {
    await page.getByRole('button', { name: '连接诊断示例', exact: true }).click();
    await page.getByLabel('诊断草稿').fill('');
    await page.getByRole('button', { name: '返回设置', exact: true }).click();
    await page.getByRole('button', { name: '功能', exact: true }).click();
    await page.getByRole('button', { name: '提交测试', exact: true }).click();
    await page.getByRole('region', { name: '连接诊断示例', exact: true }).waitFor();
    assert.equal(new URL(page.url()).hash, '#settings-general/fixture-draft');
    assert.equal(await page.getByLabel('诊断草稿').inputValue(), '');
    assert.equal(await page.evaluate(() => document.activeElement.id), 'fixture-draft');
    assert.equal(await page.evaluate(() => window.counts.submit), 0);
    await page.getByLabel('诊断草稿').fill('有效草稿');
    await page.getByRole('button', { name: '返回设置', exact: true }).click();
    await page.getByRole('button', { name: '提交测试', exact: true }).click();
    assert.equal(await page.evaluate(() => window.counts.submit), 1);
  } finally {
    await browser.close();
  }
});
