/* [INPUT]: Actual standalone phrase view, retained reading state and synthetic revision-checked settings.
 * [OUTPUT]: Content disclosure and optional-name display, add/edit/delete confirmation, retained failure drafts and guarded execution through the host editor.
 * [POS]: Isolated browser tests; no real settings or chat writes. [PROTOCOL]: Keep tests/AGENTS.md in sync. */
import test from 'node:test';
import assert from 'node:assert/strict';
import { build } from 'esbuild';
import { chromium } from 'playwright';
import { readFileSync } from 'node:fs';
const script = (
  await build({
    stdin: {
      resolveDir: process.cwd(),
      contents: `import {createQuickPromptsView} from './ui/features/quick-prompts.js';
import {setLocale} from './ui/shared/i18n.js'; window.setLocale=setLocale;
window.reading={};window.calls=[];window.saves=[];window.fail=false;window.pending=false;
window.snapshot={settings:{enabled:false,quickPromptsEnabled:true,quickPromptClickMode:null,quickPromptLabelOnly:false,configurationRevision:1,generationMode:'manual',quickPrompts:[{label:'继续',prompt:'继续'},{label:'执行',prompt:'执行'}]},display:{promptClickMode:'fill'},prompts:[],promptToken:'same',bridgeStatus:'ready'};
let view;window.mount=()=>{view?.clear();view=createQuickPromptsView({read:()=>snapshot,reading,command:(...args)=>calls.push(args),saveQuickPrompts:async(items,revision)=>{saves.push({items,revision});if(pending)await new Promise(resolve=>window.finish=resolve);if(fail)throw Error('保存失败');if(revision!==snapshot.settings.configurationRevision)throw Error('设置已在其他窗口更新');snapshot.settings={...snapshot.settings,quickPrompts:items,configurationRevision:revision+1};return window.loseReceipt ? undefined : snapshot.settings;}});document.querySelector('#root').innerHTML=view.html();view.bind(document.querySelector('#root'));};window.disable=(value)=>view.setDisabled(value);mount();`,
    },
    bundle: true,
    write: false,
    format: 'iife',
  })
).outputFiles[0].text;
async function fixture(t) {
  const browser = await chromium.launch();
  t.after(() => browser.close());
  const page = await browser.newPage({ viewport: { width: 360, height: 760 } });
  await page.setContent(
    `<style>body{font:14px sans-serif;--csw-text:#222;--csw-muted:#777;--csw-surface-opaque:#fafafa;--csw-hover:#eee;--csw-divider:#ddd}*{box-sizing:border-box}${readFileSync('ui/features/content.css', 'utf8')}</style><div id=root></div>`,
  );
  await page.addScriptTag({ content: script });
  return page;
}
test('standalone quick phrases keep click modes and ignore suggestion refreshes', async (t) => {
  const page = await fixture(t);
  assert.equal(await page.locator('.csw-next-layout, .csw-empty, .csw-progress').count(), 0);
  for (const mode of ['fill', 'direct', 'hybrid']) {
    await page.evaluate((value) => {
      snapshot.settings.quickPromptClickMode = value;
      calls.length = 0;
      mount();
    }, mode);
    await page.getByRole('button', { name: '继续', exact: true }).click();
    await page.evaluate(() => {
      snapshot.promptToken = 'another-generation';
      snapshot.bridgeStatus = 'failed';
    });
    await page.waitForFunction(() => calls.length === 1);
    assert.deepEqual(await page.evaluate(() => calls[0]), [
      'quick-fill',
      { index: 0, submit: mode === 'direct' },
    ]);
    await page.evaluate(() => {
      calls.length = 0;
    });
    await page.getByRole('button', { name: '执行', exact: true }).dblclick();
    await page.waitForFunction(() => calls.length === 1);
    assert.deepEqual(await page.evaluate(() => calls[0]), [
      'quick-fill',
      { index: 1, submit: mode !== 'fill' },
    ]);
  }
  await page.evaluate(() => {
    calls.length = 0;
  });
  await page.getByRole('button', { name: '继续', exact: true }).click();
  await page.evaluate(() => {
    snapshot.settings.quickPrompts[0].prompt = 'changed';
  });
  await page.waitForTimeout(350);
  assert.equal(await page.evaluate(() => calls.length), 0);
  await page.evaluate(() => {
    snapshot.association = { available: false };
    mount();
    disable(false);
  });
  await page.getByRole('status').filter({ hasText: '关联聊天暂不可用' }).waitFor();
  assert.equal(await page.getByRole('button', { name: '继续', exact: true }).isDisabled(), true);
  await page.evaluate(() => {
    snapshot.association.available = true;
    mount();
    disable(false);
  });
  assert.equal(await page.getByRole('status').count(), 0);
  assert.equal(await page.getByRole('button', { name: '继续', exact: true }).isEnabled(), true);
});
test('quick prompt editor adds, edits, confirms deletion and keeps unfinished input', async (t) => {
  const page = await fixture(t);
  assert.equal(
    await page
      .getByRole('button', { name: '编辑快捷指令', exact: true })
      .locator('svg')
      .getAttribute('data-icon'),
    'pencil',
  );
  await page.getByRole('button', { name: '添加快捷指令', exact: true }).click();
  await page.getByLabel('快捷指令名称', { exact: true }).fill('解释');
  await page.getByLabel('快捷指令内容', { exact: true }).fill('解释刚才的概念');
  await page.evaluate(() => mount());
  assert.equal(
    await page.getByLabel('快捷指令内容', { exact: true }).inputValue(),
    '解释刚才的概念',
  );
  await page.getByRole('button', { name: '保存', exact: true }).click();
  await page.getByRole('button', { name: '解释', exact: true }).waitFor();
  await page.getByRole('button', { name: '编辑快捷指令', exact: true }).click();
  await page.getByRole('button', { name: '解释', exact: true }).click();
  await page.getByLabel('快捷指令名称', { exact: true }).fill('说明');
  await page.getByRole('button', { name: '保存', exact: true }).click();
  await page.getByRole('button', { name: '说明', exact: true }).waitFor();
  assert.deepEqual(await page.evaluate(() => calls), []);
  await page.getByRole('button', { name: '删除快捷指令 说明', exact: true }).click();
  await page.getByRole('button', { name: '取消', exact: true }).click();
  assert.equal(await page.evaluate(() => saves.length), 2);
  await page.getByRole('button', { name: '删除快捷指令 说明', exact: true }).click();
  await page.getByRole('button', { name: '确认删除', exact: true }).click();
  await page.waitForFunction(() => snapshot.settings.quickPrompts.length === 2);
  await page.getByRole('button', { name: '完成编辑快捷指令', exact: true }).click();
  await page.getByRole('button', { name: '继续', exact: true }).click();
  await page.waitForFunction(() => calls.length === 1);
  assert.deepEqual(await page.evaluate(() => calls[0]), [
    'quick-fill',
    { index: 0, submit: false },
  ]);
});
test('quick prompt save failures keep the same editor and retry against the latest list', async (t) => {
  const page = await fixture(t);
  await page.getByRole('button', { name: '添加快捷指令', exact: true }).click();
  await page.getByLabel('快捷指令名称', { exact: true }).fill('测试');
  await page.getByLabel('快捷指令内容', { exact: true }).fill('保留草稿');
  await page.evaluate(() => {
    pending = true;
    fail = true;
    window.editor = document.querySelector('textarea');
  });
  await page.getByRole('button', { name: '保存', exact: true }).click();
  assert.equal(await page.getByLabel('快捷指令内容', { exact: true }).isDisabled(), true);
  assert.equal(await page.locator('.csw-quick-editor').getAttribute('aria-busy'), 'true');
  assert.equal(await page.getByRole('status').count(), 0);
  await page.evaluate(() => finish());
  const feedback = page.locator('.palboo-feedback').filter({ hasText: '保存失败' });
  await feedback.waitFor();
  assert.equal(await page.getByLabel('快捷指令内容', { exact: true }).inputValue(), '保留草稿');
  assert.equal(
    await page.evaluate(() => window.editor === document.querySelector('textarea')),
    true,
  );
  assert.equal(await page.evaluate(() => saves.length), 1);
  await feedback.locator('.palboo-feedback-dismiss').click();
  assert.equal(await feedback.count(), 0);
  assert.equal(await page.evaluate(() => saves.length), 1);
  await page.evaluate(() => (pending = false));
  await page.getByRole('button', { name: '保存', exact: true }).click();
  await feedback.waitFor();
  await page.evaluate(() => {
    pending = false;
    fail = false;
    snapshot.settings.configurationRevision = 2;
    snapshot.settings.quickPrompts.push({ label: '其他窗口', prompt: '并发新增' });
    mount();
  });
  await page.getByRole('button', { name: '保存', exact: true }).click();
  await page.getByRole('button', { name: '测试', exact: true }).waitFor();
  assert.equal(await page.locator('.csw-quick-editor').count(), 0);
  assert.equal(await page.evaluate(() => saves.length), 3);
  assert.deepEqual(await page.evaluate(() => saves[2]), {
    revision: 2,
    items: [
      { label: '继续', prompt: '继续' },
      { label: '执行', prompt: '执行' },
      { label: '其他窗口', prompt: '并发新增' },
      { label: '测试', prompt: '保留草稿' },
    ],
  });
  await page.evaluate(() => {
    snapshot.settings.quickPrompts = [];
    snapshot.settings.configurationRevision++;
    mount();
  });
  await page.getByText('暂无常用语', { exact: true }).waitFor();
  await page.getByRole('button', { name: '添加快捷指令', exact: true }).click();
  assert.equal(await page.getByText('暂无常用语', { exact: true }).count(), 0);
  assert.equal(await page.getByLabel('快捷指令名称', { exact: true }).inputValue(), '');
});

test('a lost save receipt tells users to check the list and keeps the draft', async (t) => {
  const page = await fixture(t);
  await page.evaluate(() => (window.loseReceipt = true));
  await page.getByRole('button', { name: '添加快捷指令', exact: true }).click();
  const editor = page.getByLabel('快捷指令内容', { exact: true });
  await editor.fill('未确认的保存');
  await page.getByRole('button', { name: '保存', exact: true }).click();
  await page
    .getByRole('status')
    .filter({ hasText: '保存结果未确认，请先核对常用语列表。' })
    .waitFor();
  assert.equal(await editor.inputValue(), '未确认的保存');
  assert.equal(await page.evaluate(() => saves.length), 1);
});

test('a changed phrase keeps its remote version and the local edit can be saved as a new phrase', async (t) => {
  const page = await fixture(t);
  await page.getByRole('button', { name: '编辑快捷指令', exact: true }).click();
  await page.getByRole('button', { name: '继续', exact: true }).click();
  await page.getByLabel('快捷指令内容', { exact: true }).fill('我的草稿');
  await page.getByLabel('快捷指令名称', { exact: true }).fill('我的版本');
  await page.evaluate(() => {
    snapshot.settings.quickPrompts[0].prompt = '远端已更新';
    snapshot.settings.configurationRevision++;
    mount();
  });
  const save = page.getByRole('button', { name: '保存', exact: true });
  await save.click();
  const conflict = page.locator('.palboo-feedback').filter({ hasText: '常用语已被修改。' });
  await conflict.waitFor();
  assert.equal(await conflict.locator('.palboo-feedback-dismiss').count(), 0);
  assert.equal(await page.evaluate(() => saves.length), 0);
  assert.equal(await page.getByLabel('快捷指令内容', { exact: true }).inputValue(), '我的草稿');
  await page.locator('form.csw-quick-editor').getByRole('button', { name: '另存为常用语' }).click();
  await page.getByRole('button', { name: '我的版本', exact: true }).waitFor();
  assert.equal(await page.evaluate(() => saves.length), 1);
  assert.deepEqual(await page.evaluate(() => snapshot.settings.quickPrompts), [
    { label: '继续', prompt: '远端已更新' },
    { label: '执行', prompt: '执行' },
    { label: '我的版本', prompt: '我的草稿' },
  ]);
});

test('content-first phrases separate reading from execution and retain disclosure across updates', async (t) => {
  const page = await fixture(t);
  const prompt =
    '检查方案：\n第一步，检查布局。\n第二步，核对内容。\n第三步，给出修改建议。\n保留已确认的主题。';
  await page.evaluate((prompt) => {
    snapshot.settings.quickPrompts = [
      { label: '审查', prompt },
      { label: '继续', prompt: '继续' },
      { label: '执行', prompt: '执行' },
    ];
    mount();
  }, prompt);
  const phrase = page.getByRole('button', { name: '审查', exact: true });
  const body = phrase.locator('.csw-quick-text');
  assert.equal(await body.textContent(), prompt);
  assert.equal(await phrase.evaluate((node) => getComputedStyle(node).textDecorationLine), 'none');
  assert.equal(
    await page
      .getByRole('button', { name: '继续', exact: true })
      .locator('.csw-quick-caption')
      .count(),
    0,
  );
  assert.ok(
    (await page.getByRole('button', { name: '继续', exact: true }).boundingBox()).height < 60,
  );
  const first = await page.getByRole('button', { name: '继续', exact: true }).boundingBox();
  const second = await page.getByRole('button', { name: '执行', exact: true }).boundingBox();
  assert.equal(first.y, second.y);
  assert.ok(second.x >= first.x + first.width);
  const before = (await body.boundingBox()).height;
  await page.evaluate(() => disable(true));
  assert.equal(await phrase.isDisabled(), true);
  await page.getByRole('button', { name: '展开全文', exact: true }).focus();
  await page.keyboard.press('Enter');
  assert.ok((await body.boundingBox()).height > before);
  await page.waitForTimeout(350);
  assert.deepEqual(await page.evaluate(() => calls), []);
  await page.evaluate(() => mount());
  assert.equal(
    await page.getByRole('button', { name: '收起内容' }).getAttribute('aria-expanded'),
    'true',
  );
  await page.getByRole('button', { name: '收起内容' }).click();
  assert.equal((await body.boundingBox()).height, before);
  await page.evaluate(() => disable(false));
  await phrase.click();
  await page.waitForFunction(() => calls.length === 1);
  assert.deepEqual(await page.evaluate(() => calls[0]), [
    'quick-fill',
    { index: 0, submit: false },
  ]);
});

test('optional names save blank and name-only mode falls back without changing content', async (t) => {
  const page = await fixture(t);
  const prompt = '请用更直白的语言解释，并举一个具体例子。\n保留所有关键条件。';
  await page.getByRole('button', { name: '添加快捷指令', exact: true }).click();
  assert.equal(
    await page
      .getByLabel('快捷指令内容', { exact: true })
      .evaluate((node) => document.activeElement === node),
    true,
  );
  assert.equal(
    await page.getByLabel('快捷指令名称', { exact: true }).getAttribute('required'),
    null,
  );
  await page.getByLabel('快捷指令内容', { exact: true }).fill(prompt);
  await page.getByRole('button', { name: '保存', exact: true }).click();
  await page.waitForFunction(() => snapshot.settings.quickPrompts.length === 3);
  assert.deepEqual(await page.evaluate(() => snapshot.settings.quickPrompts[2]), {
    label: '',
    prompt,
  });
  await page.evaluate(() => {
    snapshot.settings.quickPromptLabelOnly = true;
    mount();
  });
  const firstLine = Array.from(prompt.split('\n')[0]);
  const fallback = firstLine.slice(0, 20).join('') + (firstLine.length > 20 ? '…' : '');
  assert.equal(
    await page.getByRole('button', { name: fallback, exact: true }).textContent(),
    fallback,
  );
  assert.equal(await page.locator('[data-quick-expand]').count(), 0);
  await page.getByRole('button', { name: fallback, exact: true }).click();
  await page.waitForFunction(() => calls.length === 1);
  assert.deepEqual(await page.evaluate(() => calls[0]), [
    'quick-fill',
    { index: 2, submit: false },
  ]);
  assert.deepEqual(await page.evaluate(() => snapshot.settings.quickPrompts[2]), {
    label: '',
    prompt,
  });
});

test('disclosure follows actual wrapping and responds to resizing, language and hidden mounts', async (t) => {
  const page = await fixture(t);
  await page.evaluate(() => {
    snapshot.settings.quickPrompts = [
      {
        label: 'Review',
        prompt:
          'Please check the plan and list concrete changes, keeping the visual style we agreed on. '.repeat(
            3,
          ),
      },
    ];
    setLocale('en');
    document.querySelector('#root').hidden = true;
    mount();
  });
  await page.evaluate(() => (document.querySelector('#root').hidden = false));
  await page.getByRole('button', { name: 'Show full text' }).waitFor();
  for (const [width, visible] of [
    [360, true],
    [1200, false],
    [240, true],
  ]) {
    await page.setViewportSize({ width, height: 760 });
    await page
      .getByRole('button', { name: 'Show full text' })
      .waitFor({ state: visible ? 'visible' : 'hidden' });
    const text = page.locator('.csw-quick-text');
    assert.equal(await text.isVisible(), true);
    assert.equal(
      await text.textContent(),
      await page.evaluate(() => snapshot.settings.quickPrompts[0].prompt),
    );
  }
  assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true);
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await page.getByRole('button', { name: 'Show full text' }).click();
  assert.equal(
    await page.getByRole('button', { name: 'Collapse text' }).getAttribute('aria-expanded'),
    'true',
  );
  assert.deepEqual(await page.evaluate(() => calls), []);
});

test('rich direct phrases preserve line breaks and yield to edits during the initial send delay', async (t) => {
  const browser = await chromium.launch({ headless: true });
  t.after(() => browser.close());
  const page = await browser.newPage();
  const pageErrors = [];
  page.on('pageerror', (error) => pageErrors.push(error.message));
  await page.clock.install({ time: new Date('2025-01-01T00:00:00Z') });
  await page.clock.pauseAt(new Date('2025-01-01T00:00:01Z'));
  await page.route('**/*', (route) =>
    route.fulfill({
      contentType: 'text/html',
      body: '<main><div contenteditable="true" style="white-space:pre-wrap"></div><button aria-label="Send" style="height:32px;width:64px">Send</button></main>',
    }),
  );
  await page.goto('http://fixture.invalid/');
  const { outputFiles } = await build({
    stdin: {
      resolveDir: process.cwd(),
      contents: `
        import { fillComposer } from './ui/codex/next.js';
        import { rawComposerText } from './ui/codex/composer.js';
        import { initializeState, runtimeState } from './ui/codex/runtime/state.js';
        import { API_KEY, INSTANCE_ID } from './ui/shared/constants.js';
        initializeState({ diagnostics: [] });
        runtimeState.runtimeActive = true;
        runtimeState.settings = { quickPromptsEnabled: true, quickPrompts: [] };
        window[API_KEY] = { instanceId: INSTANCE_ID };
        const scope = document.querySelector('main'), composer = scope.firstElementChild;
        window.__palbooModelControl = {inputTarget: () => ({scope, composer, token: 'fixture'})};
        window.fill = text => fillComposer(text, true, { quick: true });
        window.draft = () => rawComposerText(composer);
        window.sends = 0;
        scope.lastElementChild.onclick = () => window.sends++;
      `,
    },
    bundle: true,
    write: false,
  });
  await page.addScriptTag({ content: outputFiles[0].text });
  assert.deepEqual(pageErrors, []);
  const editor = page.locator('[contenteditable]');
  const multiline = 'first\n\nsecond\n\nthird';
  const results = {};
  for (const action of [
    'host render',
    'paragraph spacing',
    'hidden edit',
    'Shift+Enter',
    'type and undo',
  ]) {
    await editor.evaluate((node) => {
      node.innerHTML = '<p><br></p>';
      window.sends = 0;
    });
    const phrase = ['Shift+Enter', 'type and undo'].includes(action) ? 'second' : multiline;
    let expectedDraft = phrase;
    assert.equal(await page.evaluate((text) => window.fill(text), phrase), true);
    assert.deepEqual(await page.evaluate(() => [window.draft(), window.sends]), [phrase, 0]);
    if (action === 'host render') {
      // The host represents the same draft with blocks, inline markup and a caret placeholder.
      await editor.evaluate((node) => {
        node.innerHTML =
          '<p>first</p><p><br></p><p><strong>second</strong><br></p><p><br></p><p>third</p>';
        node.dispatchEvent(new InputEvent('input', { bubbles: true }));
      });
    } else if (action === 'paragraph spacing' || action === 'hidden edit') {
      // Paragraph spacing still displays the exact phrase, even if a hidden edit changed its text.
      const hidden = action === 'hidden edit';
      expectedDraft = hidden ? 'first\nsecondx\nthird' : 'first\nsecond\nthird';
      await editor.evaluate((node, hidden) => {
        node.innerHTML = '<p>first</p><p>second</p><p>third</p>';
        if (hidden) node.children[1].insertAdjacentHTML('beforeend', '<span hidden>x</span>');
      }, hidden);
      assert.equal(await editor.innerText(), phrase);
    } else if (action === 'Shift+Enter') {
      await page.keyboard.press('Shift+Enter');
    } else {
      await page.keyboard.type('x');
      await page.keyboard.press('Backspace');
    }
    const edited = await page.evaluate(() => window.draft());
    if (action === 'Shift+Enter') assert.match(edited, /^second\n+$/);
    else assert.equal(edited, expectedDraft);
    await page.clock.fastForward(5000);
    assert.equal(await page.evaluate(() => window.draft()), edited);
    results[action] = await page.evaluate(() => window.sends);
  }
  // Both encodings below contain a real empty line in addition to the caret placeholder.
  for (const html of ['<p><br></p><p><br></p>', '<br><br>']) {
    await editor.evaluate((node, html) => {
      node.innerHTML = html;
      window.sends = 0;
    }, html);
    assert.equal(await page.evaluate(() => window.draft()), '\n');
    assert.equal(await page.evaluate(() => window.fill('second')), true);
    await page.clock.fastForward(5000);
    results[html] = await page.evaluate(() => [window.draft(), window.sends]);
  }
  assert.deepEqual(results, {
    'host render': 1,
    'paragraph spacing': 1,
    'hidden edit': 0,
    'Shift+Enter': 0,
    'type and undo': 0,
    '<p><br></p><p><br></p>': ['\nsecond', 0],
    '<br><br>': ['\nsecond', 0],
  });
  assert.deepEqual(pageErrors, []);
});
