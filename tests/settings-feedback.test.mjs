/* [INPUT]: Real settings editor, compact rows, compiled CSS and controlled synthetic requests.
 * [OUTPUT]: Scaled typography, readable rows and central feedback across pending/error/retry states.
 * [POS]: Isolated Chromium; never connects to the user's settings or model service.
 * [PROTOCOL]: Keep tests/AGENTS.md in sync. */
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { build } from 'esbuild';
import { chromium } from 'playwright';
import { fixtureSettings } from './fixtures.mjs';

test(
  'settings feedback uses one fixed region and compact rows scale with typography',
  { timeout: 30000 },
  async () => {
    const initial = {
      ...fixtureSettings,
      quickPrompts: [
        { label: '继续', prompt: '继续' },
        { label: '检查', prompt: '检查这个方案的输入、边界与依赖。'.repeat(12) },
      ],
    };
    const bundle = await build({
      stdin: {
        loader: 'jsx',
        resolveDir: process.cwd(),
        contents: `
      import React,{useEffect,useState} from 'react'; import {createRoot} from 'react-dom/client';
      import {useSettingsForm} from './ui/settings/use-settings-form';
      import {SettingsForm,Field,FeatureSwitch,Toggle} from './ui/settings/settings-controls';
      import {Input} from './ui/settings/components/ui/input';
      import {NextSettings} from './ui/settings/next-settings';import {QuickPromptSettings} from './ui/settings/quick-prompt-settings';
      function App(){const [notice,notify]=useState(''); const editor=useSettingsForm(false,undefined,({configurationRevision,generationRevision,...rest})=>rest,notify);
      useEffect(()=>editor.load(${JSON.stringify(initial)}),[]);
      return <div className="settings-app"><main className="settings-content"><div className="settings-form-column">
      <FeatureSwitch name="下一步" checked={!!editor.form?.enabled} onChange={v=>editor.change('enabled',v)}/>
      <SettingsForm editor={editor} notify={notify} active>
      <Field label="模型名称" id="model"><Input id="model" value={editor.form?.model||''} onChange={e=>editor.change('model',e.target.value)}/></Field>
      <Field label="侧栏宽度（px）" id="dock-width"><Input id="dock-width" type="number" defaultValue="426" /></Field>
      <Toggle label="桌面窗口置顶" checked={false} onChange={()=>{}}/>
      <NextSettings editor={editor} appearance={{revision:1,ui:{labelOnly:false,promptClickMode:'fill'}}}/><QuickPromptSettings editor={editor}/></SettingsForm>
      {notice && notice!==editor.saveError && <p role="alert">{notice}</p>}
      </div></main></div>};createRoot(document.getElementById('root')).render(<App/>);`,
      },
      bundle: true,
      write: false,
      jsx: 'automatic',
      define: { 'process.env.NODE_ENV': '"production"' },
    });
    const html = await readFile('target/web/index.html', 'utf8');
    const css = (
      await Promise.all(
        [...html.matchAll(/<link rel="stylesheet"[^>]*href="([^"]+)"/g)].map(([, href]) =>
          readFile(`target/web${href}`, 'utf8'),
        ),
      )
    ).join('\n');
    const browser = await chromium.launch({ headless: true });
    try {
      const page = await browser.newPage({ reducedMotion: 'reduce' });
      page.setDefaultTimeout(4000);
      const errors = [],
        writes = [];
      page.on('pageerror', (error) => errors.push(error.message));
      let saved = structuredClone(initial),
        reject = false,
        gate;
      const hold = () => {
        let release;
        gate = new Promise((resolve) => (release = resolve));
        return () => {
          gate = null;
          release();
        };
      };
      await page.route('http://feedback.test/**', async (route) => {
        if (new URL(route.request().url()).pathname === '/api/appearance') {
          return route.fulfill({
            status: 500,
            contentType: 'application/json',
            body: JSON.stringify({ message: '合成外观保存失败' }),
          });
        }
        if (new URL(route.request().url()).pathname === '/api/settings') {
          const patch = route.request().postDataJSON();
          writes.push(patch);
          const fails = reject;
          if (gate) await gate;
          if (!fails) {
            const { apiKey, clearApiKey, jevApiKey, clearJevApiKey, expectedRevision, ...fields } =
              patch;
            saved = { ...saved, ...fields, configurationRevision: saved.configurationRevision + 1 };
          }
          return route.fulfill({
            status: fails ? 500 : 200,
            contentType: 'application/json',
            body: JSON.stringify(fails ? { message: '合成保存失败' } : saved),
          });
        }
        await route.fulfill({ contentType: 'text/html', body: '<div id="root"></div>' });
      });
      await page.goto('http://feedback.test/');
      await page.addStyleTag({ content: css });
      await page.addScriptTag({ content: bundle.outputFiles[0].text });
      const prompt = page.getByRole('textbox', { name: '常用提示词 1 内容', exact: true });
      await prompt.waitFor();
      await page.getByRole('button', { name: '常用提示词 1 名称', exact: true }).click();
      for (const width of [360, 740, 1360])
        for (const base of [16, 20, 32])
          for (const theme of ['light', 'dark']) {
            await page.setViewportSize({ width, height: 900 });
            await page.evaluate(
              ({ base, theme }) => {
                document.documentElement.style.setProperty('--buddy-type-size', `${base}px`);
                document.documentElement.style.fontSize = `${base}px`;
                document.documentElement.dataset.settingsTheme = theme;
              },
              { base, theme },
            );
            const geometry = await page.evaluate(() => {
              const size = (selector) =>
                parseFloat(getComputedStyle(document.querySelector(selector)).fontSize);
              const row = document.querySelector('.settings-prompt-entry');
              return {
                label: size('label[for=model]'),
                input: size('#model'),
                select: size('#direction-source'),
                textarea: size('.settings-entry-content'),
                heading: size('#quick-prompts-title'),
                short: row.getBoundingClientRect().height,
                numberRight: document.querySelector('#dock-width').getBoundingClientRect().right,
                switchRight: document
                  .querySelector('[aria-label=桌面窗口置顶]')
                  .getBoundingClientRect().right,
                numberWidth: document.querySelector('#dock-width').getBoundingClientRect().width,
                selectAvailable: document
                  .querySelector('#direction-source')
                  .closest('.settings-native-select')
                  .parentElement.getBoundingClientRect().width,
                numberAvailable: document
                  .querySelector('#dock-width')
                  .parentElement.getBoundingClientRect().width,
                selectWidth: document
                  .querySelector('#direction-source')
                  .closest('.settings-native-select')
                  .getBoundingClientRect().width,
                long: document.querySelectorAll('.settings-prompt-entry')[1].getBoundingClientRect()
                  .height,
                cells: [
                  ...row.querySelectorAll('textarea, input, .settings-prompt-actions > button'),
                ].map((e) => {
                  const r = e.getBoundingClientRect();
                  return {
                    left: r.left,
                    right: r.right,
                    top: r.top,
                    bottom: r.bottom,
                    width: r.width,
                    height: r.height,
                  };
                }),
                overflow: document.documentElement.scrollWidth > innerWidth,
              };
            });
            for (const key of ['label', 'input', 'select', 'textarea'])
              assert.equal(
                geometry[key],
                base * 0.875,
                `${key} scales at ${width}/${base}/${theme}`,
              );
            assert.equal(geometry.heading, base);
            assert.ok(
              geometry.short <= geometry.cells[0].height + geometry.cells[1].height + 40 &&
                geometry.long > geometry.short + 20,
              JSON.stringify(geometry),
            );
            assert.ok(
              geometry.cells[0].bottom < geometry.cells[1].top &&
                geometry.cells[0].left === geometry.cells[1].left &&
                geometry.cells[0].right >= geometry.cells[1].right - 1 &&
                geometry.cells[0].right < geometry.cells[2].left &&
                Math.abs(
                  (geometry.cells[0].top + geometry.cells[0].bottom) / 2 -
                    (geometry.cells[2].top + geometry.cells[2].bottom) / 2,
                ) < 1.5,
              'content stays above the optional name, with actions centered on the first line',
            );
            assert.ok(geometry.cells[1].width > 100);
            assert.equal(geometry.overflow, false);
            assert.ok(
              Math.abs(geometry.numberRight - geometry.switchRight) < 1,
              'numeric fields share the switch right edge',
            );
            const controlWidth = Math.min(geometry.numberAvailable, base * 6);
            assert.ok(
              Math.abs(geometry.numberWidth - controlWidth) < 1,
              'numeric fields follow the shared control width and fit their container',
            );
            assert.ok(
              Math.abs(geometry.selectWidth - Math.min(geometry.selectAvailable, base * 10)) < 1,
              'regular selectors use the shared width within their column',
            );
          }
      assert.equal(writes.length, 0, 'inspection does not save');
      await page.getByRole('textbox', { name: '常用提示词 1 名称', exact: true }).press('Escape');
      await page.setViewportSize({ width: 740, height: 900 });
      await page.evaluate(() => {
        document.documentElement.style.fontSize = '16px';
        document.documentElement.style.setProperty('--buddy-type-size', '16px');
      });
      await prompt.fill('合成提示词草稿');
      const save = page.getByRole('button', { name: '保存设置', exact: true });
      assert.equal(
        await save.evaluate((node) => !!node.closest('#settings-feedback-center')),
        true,
      );
      let release = hold();
      reject = true;
      await save.click();
      await save.locator('[data-action-state=pending]').waitFor();
      await page.getByLabel('模型名称', { exact: true }).fill('newer-unsaved-draft');
      release();
      const error = page.getByRole('alert').filter({ hasText: '合成保存失败' });
      await error.waitFor();
      // Allow delayed blur saves to run before inspecting the final feedback anchor.
      await page.evaluate(() => new Promise((resolve) => setTimeout(resolve, 400)));
      assert.equal(writes.length, 1, 'leaving Save does not resubmit an older snapshot');
      assert.equal(await error.count(), 1);
      assert.equal(
        await error.evaluate((node) => !!node.closest('#settings-feedback-center')),
        true,
        'a late failure stays in the central region without discarding a newer draft',
      );
      assert.equal(await prompt.inputValue(), '合成提示词草稿');
      assert.equal(
        await page.getByLabel('模型名称', { exact: true }).inputValue(),
        'newer-unsaved-draft',
      );
      assert.equal(
        await page.getByText('已保存', { exact: true }).count(),
        0,
        'new draft and failure never report success',
      );
      reject = false;
      await save.click();
      await save.locator('[data-action-state=success]').waitFor();
      assert.equal(saved.model, 'newer-unsaved-draft');
      assert.equal(saved.quickPrompts[0].prompt, '合成提示词草稿');
      release = hold();
      const toggle = page.getByRole('switch', { name: '启用下一步' });
      const started = page.waitForRequest('**/api/settings');
      const finished = page.waitForResponse('**/api/settings');
      await toggle.click();
      await started;
      assert.equal(await page.getByText('正在保存…', { exact: true }).count(), 0);
      release();
      await finished;
      assert.equal(await toggle.isChecked(), saved.enabled);
      assert.equal(await page.getByText('已保存', { exact: true }).count(), 0);
      assert.deepEqual(Object.keys(writes.at(-1)).sort(), ['enabled', 'expectedRevision']);
      await page
        .getByRole('group', { name: '内容显示', exact: true })
        .getByRole('button', { name: '仅标题', exact: true })
        .click();
      const appearanceError = page.getByRole('alert').filter({ hasText: '合成外观保存失败' });
      await appearanceError.waitFor();
      assert.equal(
        await appearanceError.evaluate((node) => !!node.closest('#settings-feedback-center')),
        true,
        'independent appearance saves use the same region',
      );
      assert.deepEqual(errors, []);
    } finally {
      await browser.close();
    }
  },
);

test('board group save failures use the central region and retain the draft for retry', async () => {
  const bundle = await build({
    stdin: {
      loader: 'jsx',
      resolveDir: process.cwd(),
      contents: `import React from 'react';import {createRoot} from 'react-dom/client';import {TaskSettings} from './ui/settings/task-settings';import {useTasks} from './ui/features/board/api';window.reject=true;window.writes=[];let state={store:{revision:1,columns:[{id:'todo',title:'待办'},{id:'done',title:'完成'}],tasks:[],bindings:{calendarId:''}}};const request=async(path,body)=>{if(body){window.writes.push(body);await new Promise(r=>window.release=r);if(window.reject)throw Error('合成分组保存失败');state={...state,store:{...state.store,revision:state.store.revision+1,columns:state.store.columns.map(c=>c.id===body.id?{...c,title:body.title}:c)}}}return state};function App(){const tasks=useTasks(false,request);return <div className="settings-app"><TaskSettings tasks={tasks}/></div>}createRoot(document.getElementById('root')).render(<App/>);`,
    },
    bundle: true,
    write: false,
    jsx: 'automatic',
  });
  const browser = await chromium.launch({ headless: true });
  try {
    const page = await browser.newPage();
    await page.setContent('<div id="root"></div>');
    await page.addScriptTag({ content: bundle.outputFiles[0].text });
    const input = page.getByRole('textbox', { name: '分组名称：待办' });
    await input.fill('测试草稿');
    await page.getByRole('button', { name: '保存分组：待办' }).click();
    await page.waitForFunction(() => window.writes.length === 1);
    assert.equal(await page.getByText('正在保存…', { exact: true }).count(), 0);
    await page.evaluate(() => window.release());
    const error = page.getByRole('alert');
    await error.waitFor();
    assert.equal(await error.evaluate((e) => !!e.closest('#settings-feedback-center')), true);
    assert.equal(await input.inputValue(), '测试草稿');
    await page.evaluate(() => (window.reject = false));
    await page.getByRole('button', { name: '保存分组：待办' }).click();
    await page.waitForFunction(() => window.writes.length === 2);
    await page.evaluate(() => window.release());
    await page.getByRole('textbox', { name: '分组名称：测试草稿' }).waitFor();
    assert.equal(await page.getByRole('alert').count(), 0);
    assert.equal(await page.evaluate(() => window.writes.length), 2);
  } finally {
    await browser.close();
  }
});

test('task settings show the cleanup opt-in and required connector version in both languages', async () => {
  const { outputFiles } = await build({
    stdin: {
      loader: 'jsx',
      resolveDir: process.cwd(),
      contents: `
import React, {useState} from 'react';
import {createRoot} from 'react-dom/client';
import {TaskSettings} from './ui/settings/task-settings';
import {setLocale} from './ui/shared/i18n.js';
function App() {
  const [store, setStore] = useState({
    columns: [], tasks: [], bindings: {allLists: true}, syncEnabled: true, pruneEmptyLists: true,
  });
  const status = store.pruneCompletedLists
    ? '已核对待办；请升级提醒事项连接器至 1.2.0 或更新版本以清理只有完成事项的列表'
    : '已核对待办；请升级提醒事项连接器至 1.1.0 或更新版本以自动清理空群组';
  const command = async ({op, ...patch}) => {
    if (op !== 'modules') throw Error('Unexpected settings command');
    window.saved = patch;
    setStore(prior => ({...prior, ...patch}));
    return true;
  };
  return <TaskSettings tasks={{state: {status, store}, command}} />;
}
window.setLocale = setLocale;
createRoot(document.getElementById('root')).render(<App />);`,
    },
    bundle: true,
    write: false,
    jsx: 'automatic',
  });
  const browser = await chromium.launch({ headless: true });
  try {
    const page = await browser.newPage({ viewport: { width: 390, height: 750 } });
    await page.setContent('<div id="root"></div>');
    await page.addScriptTag({ content: outputFiles[0].text });
    const status = page.locator('#settings-tasks').getByRole('status');
    await status.filter({ hasText: '1.1.0 或更新版本以自动清理空群组' }).waitFor();
    const optIn = page.getByRole('switch', { name: '也删除只有已完成事项的 Apple 列表' });
    assert.equal(await optIn.isChecked(), false);
    await optIn.focus();
    await optIn.press('Space');
    await status.filter({ hasText: '1.2.0 或更新版本以清理只有完成事项的列表' }).waitFor();
    assert.equal(await optIn.isChecked(), true);
    assert.deepEqual(await page.evaluate(() => window.saved), { pruneCompletedLists: true });
    await page.evaluate(() => window.setLocale('en'));
    await status.filter({ hasText: 'Reminders Connector to 1.2.0 or later' }).waitFor();
    const english = page.getByRole('switch', {
      name: 'Also delete Apple lists containing only completed reminders',
    });
    assert.equal(await english.isVisible(), true);
    assert.equal(await status.filter({ hasText: 'Reminders Connector' }).count(), 1);
  } finally {
    await browser.close();
  }
});

test('global form actions survive navigation and field errors follow their visible owner', async () => {
  const { outputFiles } = await build({
    stdin: {
      loader: 'jsx',
      resolveDir: process.cwd(),
      contents: `
        import React from 'react';
        import {flushSync} from 'react-dom';
        import {createRoot} from 'react-dom/client';
        import {Feedback, SettingsForm} from './ui/settings/settings-controls';
        const root = createRoot(document.querySelector('#root'));
        const row = document.querySelector('#switches');
        window.submissions = 0;
        window.showCase = ({status, ownerHidden, publisherHidden}) => {
          row.hidden = ownerHidden;
          const editor = {
            form: {}, dirty: true, feedbackAt: row, saving: status === 'saving',
            save: async () => { window.submissions++; },
            saveError: status === 'failed' ? 'Form failed' : '', remoteChanged: status === 'conflict',
          };
          flushSync(() => root.render(<>
            <SettingsForm active={!ownerHidden} editor={editor} notify={() => {}} />
            <section hidden={publisherHidden}><Feedback target={row} failed text="Switch failed" /></section>
          </>));
        };
      `,
    },
    bundle: true,
    write: false,
    jsx: 'automatic',
    define: { 'process.env.NODE_ENV': '"production"' },
  });
  const browser = await chromium.launch();
  try {
    const page = await browser.newPage();
    await page.setContent(
      '<main class="settings-app"><section id="switches"><button>Switch</button></section><div id="root"></div></main>',
    );
    await page.addScriptTag({ content: outputFiles[0].text });
    const center = page.locator('#settings-feedback-center');
    const save = center.getByRole('button', { name: '保存设置', exact: true });
    const switchError = center.getByRole('alert').filter({ hasText: 'Switch failed' });
    for (const status of ['dirty', 'saving', 'failed', 'conflict']) {
      for (const ownerHidden of [false, true]) {
        for (const publisherHidden of [false, true]) {
          const input = { status, ownerHidden, publisherHidden };
          await page.evaluate((input) => window.showCase(input), input);
          const context = JSON.stringify(input);
          assert.equal(await save.isVisible(), true, context);
          assert.equal(
            await save.isDisabled(),
            status === 'saving' || status === 'conflict',
            context,
          );
          assert.equal(
            (await save.getAttribute('aria-busy')) === 'true',
            status === 'saving',
            context,
          );
          assert.equal(
            await center.getByText('Form failed', { exact: true }).isVisible(),
            status === 'failed',
            context,
          );
          assert.equal(
            await center.getByRole('button', { name: '重新载入设置' }).isVisible(),
            status === 'conflict',
            context,
          );
          assert.equal(await switchError.isVisible(), !ownerHidden, context);
          if (status === 'dirty' || status === 'failed') {
            const count = await page.evaluate(() => window.submissions);
            await save.click();
            assert.equal(await page.evaluate(() => window.submissions), count + 1, context);
          }
        }
      }
    }
  } finally {
    await browser.close();
  }
});

test('a feature name navigates independently of its switch as the row moves between hosts', async (t) => {
  const { outputFiles } = await build({
    stdin: {
      loader: 'jsx',
      resolveDir: process.cwd(),
      contents: `
        import React from 'react';
        import { flushSync } from 'react-dom';
        import { createRoot } from 'react-dom/client';
        import { FeatureDetailsContext, FeatureSwitch } from './ui/settings/settings-controls';
        import { settingsFeatureSidebarPages } from './ui/settings/feature-groups';
        import { pageTitles } from './ui/settings/settings-outline';
        const root = createRoot(document.querySelector('#inline'));
        window.pages = settingsFeatureSidebarPages;
        window.renderSwitch = ({page, host, checked, disabled}) => {
          const calls = [];
          const portal = host === 'pending' ? null : host === 'inline' ? undefined : document.getElementById(host);
          flushSync(() => root.render(<FeatureDetailsContext.Provider value={id => calls.push(['open', id])}>
            <FeatureSwitch name={pageTitles[page]} featurePage={page} checked={checked} disabled={disabled}
              portalTarget={portal} onChange={value => calls.push(['change', value])} />
          </FeatureDetailsContext.Provider>));
          return {calls, name: pageTitles[page]};
        };`,
    },
    bundle: true,
    write: false,
    jsx: 'automatic',
    define: { 'process.env.NODE_ENV': '"production"' },
  });
  const browser = await chromium.launch();
  t.after(() => browser.close());
  const page = await browser.newPage();
  await page.setContent('<div id="inline"></div><div id="first"></div><div id="second"></div>');
  await page.addScriptTag({ content: outputFiles[0].text });
  const rows = await page.evaluate(() => {
    const rows = [];
    for (const page of window.pages) {
      for (const checked of [false, true]) {
        for (const disabled of [false, true]) {
          for (const host of ['inline', 'pending', 'first', 'second', 'inline']) {
            const { calls, name } = window.renderSwitch({ page, host, checked, disabled });
            const switches = document.querySelectorAll('[role=switch]');
            const link = document.querySelector('a');
            const toggle = switches[0];
            const row = {
              page,
              host,
              checked,
              disabled,
              name,
              count: switches.length,
              location: toggle?.parentElement.closest('[id]')?.id,
              title: link?.querySelector(':scope > span:not([aria-hidden])')?.textContent,
              href: link?.getAttribute('href'),
              featureIcon: !!link?.querySelector('.feature-glyph'),
              detailIcon: !!link?.querySelector('[data-icon="chevron-right"]'),
              value: toggle?.getAttribute('aria-checked'),
              locked: toggle?.disabled,
              calls,
            };
            link?.click();
            toggle?.click();
            rows.push(row);
          }
        }
      }
    }
    return rows;
  });
  assert.ok(rows.length > 0);
  for (const row of rows) {
    const label = JSON.stringify(row);
    if (row.host === 'pending') {
      assert.equal(row.count, 0, label);
      assert.equal(row.href, undefined, label);
      assert.deepEqual(row.calls, [], label);
      continue;
    }
    assert.equal(row.count, 1, label);
    assert.equal(row.location, row.host, label);
    assert.equal(row.title, row.name, label);
    assert.equal(row.href, '#settings-' + row.page, label);
    assert.equal(row.featureIcon, row.page !== 'bots', label);
    assert.equal(row.detailIcon, false, label);
    assert.equal(row.value, String(row.checked), label);
    assert.equal(row.locked, row.disabled, label);
    const expected = [['open', row.page]];
    if (!row.disabled) expected.push(['change', !row.checked]);
    assert.deepEqual(row.calls, expected, label);
  }
});
