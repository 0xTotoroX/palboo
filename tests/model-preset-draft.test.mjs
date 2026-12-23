/* [INPUT]: Real FeatureView/ModelView with synthetic owner handoff and model preferences.
 * [OUTPUT]: Presets inherit surface colors, show custom names or automatic names with details, apply saved configurations, and preserve drafts across remounts, failures and model changes.
 * [POS]: Isolated browser regression; no native windows, real host or model requests.
 * [PROTOCOL]: 变更时更新此头部，然后检查 AGENTS.md。 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { build } from 'esbuild';
import { useFileBrowser } from './file-browser.mjs';

const getBrowser = useFileBrowser();

const bundle = (
  await build({
    stdin: {
      resolveDir: process.cwd(),
      loader: 'tsx',
      contents: `
import React from 'react';
import {surfaceStyle} from './ui/surfaces/theme/appearance';
window.surfaceStyle=surfaceStyle;
import {createRoot} from 'react-dom/client';
import {FeatureView} from './ui/surfaces/workspace/feature-session';
import {modelNotice} from './ui/features/model/feedback';
import {setLocale} from './ui/shared/i18n';
window.modelNotice=modelNotice;
window.setModelLocale=setLocale;
window.calls=[]; window.failSave=false; window.sequence=1;
window.alpha={model:'alpha',reasoning:'high',speed:'fast'};
window.beta={model:'beta',reasoning:'low',speed:'standard'};
window.model={revision:1,preferences:{enabled:true,pinned:['alpha','beta'],presets:[{id:'existing',name:'原名称',agent:'codex',selection:window.alpha}]},snapshot:{target:{id:'chat'},revision:'r1',status:'ready',message:'',current:window.alpha,models:[{id:'alpha',label:'Alpha',reasoning:['high'],fast:true},{id:'beta',label:'Beta',reasoning:['low'],fast:false}]}};
const modelList=structuredClone(window.model.snapshot.models);
window.entry={id:'model',owner:'owner-1',placement:'sidebar',open:true,pending:null,view:{},size:[500,400],reveal:0};
if(window.legacyDraft) window.entry.view.modelPresetDraft={id:'legacy-create',name:'',selection:window.alpha,creating:true};
const notify=()=>{};
const request=async(input)=>{
  window.calls.push(structuredClone(input));
  if(input.owner!==window.entry.owner) throw Error('stale owner');
  if(input.op==='read') {
    const captured=structuredClone(window.model);
    const fail=window.failNextRead;
    window.failNextRead=false;
    if(window.delayRead) {
      window.delayRead=false;
      await new Promise(resolve=>window.releaseRead=resolve);
      window.readReleased=true;
    }
    if(fail) {
      window.readFailed=true;
      throw Error('connection lost');
    }
    return captured;
  }
  if(input.op==='action') {
    if(input.action==='refresh') {
      window.model.snapshot.message='';
      window.model.snapshot.status='ready';
      window.model.snapshot.models=structuredClone(modelList);
      if(window.checkedChoice) window.model.snapshot.current=window.checkedChoice;
      return structuredClone(window.model);
    }
    if(input.action==='apply') {
      if(window.holdApply) {
        window.holdApply=false;
        await new Promise(resolve=>window.releaseApply=resolve);
      }
      if(input.data.expectedRevision!==window.model.snapshot.revision) throw Error('stale model revision');
      if(window.failApply) {
        window.model.snapshot.message=window.failApply;
        if(!window.keepList) window.model.snapshot.models=[];
        return {...structuredClone(window.model),result:{status:window.failApplyStatus||'failed',message:window.failApply}};
      }
      window.model.snapshot.current=structuredClone(input.data.selection);
      window.model.snapshot.revision+='-applied';
      return structuredClone(window.model);
    }
    if(input.action!=='preferences') throw Error('unexpected model action');
    if(window.failSave) throw Error('模拟保存失败');
    if(input.data.revision!==window.model.revision) throw Error('stale revision');
    Object.assign(window.model.preferences,structuredClone(input.data.patch));
    window.model.revision++;
    return structuredClone(window.model);
  }
  return {};
};
window.render=()=>window.root.render(<FeatureView entry={window.entry} owner={window.featureOwner ?? window.entry.owner} request={request} onState={notify}/>);
window.mount=()=>{window.root=createRoot(document.getElementById('root'));window.render()};
window.beginMove=()=>{window.entry={...window.entry,pending:{owner:'owner-'+(++window.sequence),placement:window.entry.placement==='sidebar'?'desktop':'sidebar',ready:false}};window.render()};
window.finishMove=()=>{
  const capture=window.calls.findLast(c=>c.op==='handoff'&&c.pendingOwner===window.entry.pending.owner);
  if(!capture) throw Error('missing source handoff');
  window.root.unmount();
  window.entry={...window.entry,owner:window.entry.pending.owner,placement:window.entry.pending.placement,pending:null,view:structuredClone(capture.view)};
  window.model.snapshot.current=window.beta;
  window.mount();
};
window.editAndRemount=(name)=>{
  const input=document.querySelector('input[aria-label="预设名称"]');
  Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,'value').set.call(input,name);
  input.dispatchEvent(new Event('input',{bubbles:true}));
  window.root.unmount();
  const capture=window.calls.findLast(c=>c.op==='save');
  window.entry={...window.entry,view:structuredClone(capture.view)};
  window.mount();
  return capture.view;
};
window.mount();`,
    },
    bundle: true,
    write: false,
    format: 'iife',
    loader: { '.css': 'text' },
  })
).outputFiles[0].text;

async function fixture(context, legacyDraft = false) {
  const page = await context.newPage();
  await page.route('http://localhost:19991/**', (route) =>
    route.fulfill({
      contentType: 'text/html',
      body: '<div id="root" style="width:500px;height:400px"></div>',
    }),
  );
  await page.goto('http://localhost:19991/');
  if (legacyDraft) await page.evaluate(() => (window.legacyDraft = true));
  await page.addScriptTag({ content: bundle });
  await page.getByRole('button', { name: '添加预设', exact: true }).waitFor();
  return page;
}
async function move(page) {
  await page.evaluate(() => window.beginMove());
  await page.waitForFunction(() =>
    window.calls.some((c) => c.op === 'handoff' && c.pendingOwner === window.entry.pending.owner),
  );
  const captured = await page.evaluate(() => window.calls.findLast((c) => c.op === 'handoff'));
  await page.evaluate(() => window.finishMove());
  await page.getByRole('button', { name: '添加预设', exact: true }).waitFor();
  return captured.view;
}

test('feature body restores clamped reading after content changes at fixed viewport size', async (t) => {
  const context = await (await getBrowser()).newContext();
  t.after(() => context.close());
  const page = await fixture(context);
  await page.addStyleTag({
    content: `
    .feature-body { width: 120px; height: 80px; overflow: auto; overflow-anchor: none }
    .feature-body > :not(.reading-page) { display: none }
  `,
  });
  await page.evaluate(() => {
    window.root.unmount();
    window.entry.view = { top: 180, left: 90 };
    window.mount();
  });
  const body = page.locator('.feature-body');
  await body.waitFor();
  // Each replacement invalidates the layout but leaves the scrollport the same size.
  // Let mutation observers run before releasing the task, without forcing layout in the probe.
  const replaceContent = (height) =>
    body.evaluate(async (node, height) => {
      const getter = Object.getOwnPropertyDescriptor(Element.prototype, 'clientHeight').get;
      let reads = 0;
      Object.defineProperty(node, 'clientHeight', {
        configurable: true,
        get() {
          reads++;
          return getter.call(this);
        },
      });
      try {
        const content = document.createElement('div');
        content.className = 'reading-page';
        content.style.cssText = 'width:360px;height:' + height + 'px';
        const old = node.querySelector('.reading-page');
        if (old) old.replaceWith(content);
        else node.append(content);
        await Promise.resolve();
        return reads;
      } finally {
        delete node.clientHeight;
      }
    }, height);
  const expectPosition = (top, left) =>
    page.waitForFunction(
      ([top, left]) => {
        const body = document.querySelector('.feature-body');
        return body.scrollTop === top && body.scrollLeft === left;
      },
      [top, left],
      { timeout: 3000 },
    );
  const reads = [await replaceContent(110)];
  await expectPosition(30, 90);
  reads.push(await replaceContent(400));
  await expectPosition(180, 90);
  reads.push(await replaceContent(110));
  await expectPosition(30, 90);
  await body.evaluate((node) => {
    node.parentElement.hidden = true;
  });
  await body.waitFor({ state: 'hidden' });
  reads.push(await replaceContent(420));
  await body.evaluate((node) => {
    node.parentElement.hidden = false;
  });
  await expectPosition(180, 90);
  // After a deliberate scroll the new position takes precedence over the saved one.
  await body.evaluate((node) => {
    node.dispatchEvent(new WheelEvent('wheel'));
    node.scrollTo(42, 70);
  });
  await page.evaluate(
    () => new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve))),
  );
  reads.push(await replaceContent(360));
  await expectPosition(70, 42);
  const saved = await page.evaluate(() => {
    window.root.unmount();
    const { top, left } = window.calls.findLast((call) => call.op === 'save').view;
    return { top, left };
  });
  assert.deepEqual(saved, { top: 70, left: 42 });
  assert.deepEqual(
    reads,
    [0, 0, 0, 0, 0],
    'no synchronous reading-restore measurement on a content mutation',
  );
});

test('only the active owner keeps a periodic reading save while a view is mounted', async () => {
  const context = await (await getBrowser()).newContext();
  try {
    await context.addInitScript(() => {
      const timers = new Set();
      const start = window.setInterval.bind(window);
      const stop = window.clearInterval.bind(window);
      window.setInterval = (callback, delay, ...args) => {
        const id = start(callback, delay, ...args);
        if (delay === 2000) timers.add(id);
        return id;
      };
      window.clearInterval = (id) => {
        timers.delete(id);
        stop(id);
      };
      window.readingTimerCount = () => timers.size;
    });
    const page = await fixture(context);
    for (const open of [true, false]) {
      for (const current of [true, false]) {
        for (const moving of [false, true]) {
          const active = open && current && !moving;
          await page.evaluate(
            ({ open, current, moving }) => {
              window.featureOwner = current ? window.entry.owner : 'other';
              window.entry = {
                ...window.entry,
                open,
                pending: moving ? { owner: 'destination', ready: false } : null,
              };
              window.render();
            },
            { open, current, moving },
          );
          await page.waitForFunction(
            (expected) => document.querySelector('.feature-body')?.inert === !expected,
            active,
          );
          await page.evaluate(
            () => new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(done))),
          );
          assert.equal(
            await page.evaluate(() => window.readingTimerCount()),
            Number(active),
            JSON.stringify({ open, current, moving }),
          );
        }
      }
    }
    await page.evaluate(() => {
      window.featureOwner = window.entry.owner;
      window.entry = { ...window.entry, open: true, pending: null };
      window.render();
    });
    await page.waitForFunction(() => window.readingTimerCount() === 1);
    await page.evaluate(() => window.root.unmount());
    assert.equal(await page.evaluate(() => window.readingTimerCount()), 0);
  } finally {
    await context.close();
  }
});

test('model feedback groups equivalent actions and stays quiet on busy or cancelled operations', async (t) => {
  const context = await (await getBrowser()).newContext();
  t.after(() => context.close());
  const page = await fixture(context);
  const feedback = await page.evaluate(() => {
    const reasons = [
      '目标聊天或 DOM 已变化',
      '连接已变化，操作已停止',
      '未收到官方模型列表，请稍后重新刷新',
      '官方控件已失效',
      'The target or revision is out of date. Refresh and retry.',
    ];
    return {
      refresh: reasons.map((reason) => window.modelNotice(reason, 'apply')),
      quiet: [
        '操作已取消',
        '用户接管官方菜单',
        '已有功能操作正在进行',
        'Another model operation is in progress. Try again shortly.',
      ].map((reason) => window.modelNotice(reason, 'apply')),
      cached: ['实际配置尚未确认', '切换未完成，请核对当前模型：官方 speed 切换未生效'].map(
        (reason) => window.modelNotice(reason),
      ),
      partial: window.modelNotice('操作已取消', 'apply', 'partial'),
      chat: window.modelNotice('官方控件已失效', 'apply', 'failed', 'chatgpt'),
    };
  });
  assert.deepEqual(
    feedback.refresh,
    Array(5).fill({ message: '请刷新列表后重新选择。', recovery: 'refresh' }),
  );
  assert.deepEqual(feedback.quiet, Array(4).fill(null));
  assert.deepEqual(feedback.cached, [null, null]);
  assert.equal(feedback.partial.recovery, 'verify');
  assert.deepEqual(feedback.chat, { message: '请在 ChatGPT 的模型菜单中重新选择。' });
});

test('model notices show one blocking reason without duplicate empty or footer messages', async () => {
  const context = await (await getBrowser()).newContext();
  try {
    const page = await fixture(context);
    await page.evaluate(() => {
      window.failApply = '模型配置未能确认，请刷新后重试';
    });
    await page.locator('.model-preset-choice').click();
    await page.getByRole('alert').waitFor();
    assert.equal(await page.getByRole('alert').textContent(), '模型设置可能未完全生效。');
    assert.equal(await page.getByText('模型设置可能未完全生效。', { exact: true }).count(), 1);
    assert.equal(await page.locator('.model-feedback').count(), 1);
    assert.equal(await page.getByText('暂无可用模型', { exact: true }).count(), 0);
    await page.evaluate(() => {
      window.failNextRead = true;
    });
    await page.waitForFunction(() => window.readFailed);
    await page.evaluate(() => new Promise((resolve) => requestAnimationFrame(resolve)));
    assert.equal(await page.getByText(/服务暂时没有响应/).count(), 0);
    await page.evaluate(() => {
      window.model.snapshot.target = { id: 'other-chat' };
      window.model.snapshot.message = '';
    });
    await page.getByRole('alert').waitFor({ state: 'detached' });
  } finally {
    await context.close();
  }
});

test('floating feedback stays inside the panel without moving the matrix and reopens on a new attempt', async (t) => {
  const context = await (await getBrowser()).newContext();
  t.after(() => context.close());
  const page = await fixture(context);
  for (const path of ['ui/features/model/styles.css', 'ui/surfaces/workspace/content.css'])
    await page.addStyleTag({ path });
  await page.evaluate(() => {
    window.keepList = true;
    window.failApply = '模型配置未能确认，请刷新后重试';
    window.model.snapshot.theme = 'dark';
    window.model.snapshot.colors = { text: '#eeeeee', accent: '#3a83f7' };
    document.getElementById('root').style.cssText = 'width:260px;height:230px';
  });
  const panel = page.locator('.feature-view');
  const heading = panel.locator('.model-matrix-head');
  const preset = panel.locator('.model-preset-choice');
  await heading.evaluate(async () => {
    await document.fonts.ready;
    await new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)));
  });
  const original = await heading.boundingBox();
  await preset.click();
  const card = panel.locator('.palboo-feedback');
  await card.waitFor();
  const review = card.getByRole('button', { name: '核对当前设置' });
  assert.equal(
    await review.evaluate((button) => getComputedStyle(button).color),
    'rgb(58, 131, 247)',
  );
  assert.equal(
    await card.getByRole('alert').evaluate((alert) => getComputedStyle(alert).color),
    'rgb(238, 238, 238)',
  );
  assert.deepEqual(await heading.boundingBox(), original);
  const bounds = await panel.boundingBox();
  const box = await card.boundingBox();
  assert.ok(box.x >= bounds.x && box.x + box.width < bounds.x + bounds.width);
  assert.ok(box.y > bounds.y && box.y + box.height < bounds.y + bounds.height);
  await card.getByRole('button', { name: '关闭提示' }).click();
  await card.waitFor({ state: 'detached' });
  assert.deepEqual(await heading.boundingBox(), original);
  assert.equal(await page.evaluate(() => window.calls.filter((c) => c.op === 'action').length), 1);
  await preset.click();
  await review.waitFor();
  assert.equal(await panel.locator('.palboo-feedback-center').count(), 1);
});

test('a partial model switch exposes a read-only check without repeating the model write', async () => {
  const context = await (await getBrowser()).newContext();
  try {
    const page = await fixture(context);
    await page.evaluate(() => {
      window.failApply = '切换未完成，请核对当前模型：官方 speed 切换未生效';
      window.failApplyStatus = 'partial';
      window.checkedChoice = window.beta;
      document.getElementById('root').style.width = '240px';
    });
    await page.locator('.model-preset-choice').click();
    const alert = page.getByRole('alert');
    await alert.waitFor();
    assert.equal(await alert.textContent(), '模型设置可能未完全生效。');
    assert.equal(await page.getByText('官方 speed', { exact: false }).count(), 0);
    await page.evaluate(() => window.setModelLocale('en'));
    await page.getByRole('button', { name: 'Dismiss notification' }).waitFor();
    await page
      .getByText('Some model settings may not have taken effect.', { exact: true })
      .waitFor();
    const check = page.getByRole('button', { name: 'Check Current Settings' });
    await check.focus();
    await page.keyboard.press('Enter');
    await alert.waitFor({ state: 'detached' });
    await page.locator('[data-model="beta"][data-reasoning="low"][aria-pressed="true"]').waitFor();
    assert.deepEqual(
      await page.evaluate(() =>
        window.calls.filter((call) => call.op === 'action').map((call) => call.action),
      ),
      ['apply', 'refresh'],
    );
  } finally {
    await context.close();
  }
});

for (const fails of [false, true]) {
  test(`a passive read ${fails ? 'failure' : 'result'} started before a model action cannot overwrite its newer result`, async () => {
    const context = await (await getBrowser()).newContext();
    try {
      const page = await fixture(context);
      await page.evaluate((fails) => {
        window.delayRead = true;
        window.failNextRead = fails;
      }, fails);
      await page.waitForFunction(() => typeof window.releaseRead === 'function');
      await page
        .locator('[data-model-row="beta"] .model-choices button[data-reasoning="low"]')
        .click();
      await page
        .locator('[data-model-row="beta"] .model-choices button[aria-pressed="true"]')
        .waitFor();
      await page.evaluate(() => window.releaseRead());
      await page.waitForFunction(() => window.readReleased);
      await page.evaluate(() => new Promise((resolve) => requestAnimationFrame(resolve)));
      assert.equal(
        await page
          .locator('[data-model-row="beta"] .model-choices button[aria-pressed="true"]')
          .count(),
        1,
      );
      assert.equal(await page.getByText(/服务暂时没有响应/).count(), 0);
    } finally {
      await context.close();
    }
  });
}

test('rapid matrix and preset clicks retain only the latest pending choice and use confirmed revisions', async (t) => {
  const context = await (await getBrowser()).newContext();
  t.after(() => context.close());
  const page = await fixture(context);
  const burst = (changeTarget = false) =>
    page.evaluate(async (changeTarget) => {
      window.holdApply = true;
      document.querySelector('[data-model=beta][data-reasoning=low]').click();
      await new Promise(requestAnimationFrame);
      for (let i = 0; i < 49; i++) {
        document
          .querySelector(i % 2 ? '[data-model=alpha][data-reasoning=high]' : '.model-preset-choice')
          .click();
      }
      if (changeTarget) window.model.snapshot.target = { id: 'other' };
      window.releaseApply();
    }, changeTarget);
  const writes = () =>
    page.evaluate(() =>
      window.calls
        .filter((c) => c.action === 'apply')
        .map((c) => [c.data.expectedRevision, c.data.selection.model]),
    );
  await burst();
  await page.locator('.feature-model[aria-busy=false]').waitFor();
  assert.deepEqual(await writes(), [
    ['r1', 'beta'],
    ['r1-applied', 'alpha'],
  ]);
  await page.evaluate(() => {
    window.failApply = '目标或修订号已过期，请刷新后重试';
    window.keepList = true;
  });
  await burst();
  await page.getByText('请刷新列表后重新选择。').waitFor();
  assert.equal((await writes()).length, 3, 'never replay after an unconfirmed change');
  await page.evaluate(() => {
    window.failApply = '';
  });
  await burst(true);
  await page.locator('.feature-model[aria-busy=false]').waitFor();
  assert.equal((await writes()).length, 4, 'never replay on a different input target');
});

test('busy model operations use busy state and initial loading stays a single neutral notice', async () => {
  const context = await (await getBrowser()).newContext();
  try {
    const page = await fixture(context);
    await page.evaluate(() => {
      window.model.snapshot.status = 'busy';
      window.model.snapshot.message = '正在核对并切换模型…';
    });
    await page.locator('.feature-model[aria-busy="true"]').waitFor();
    assert.equal(await page.getByText('正在核对并切换模型…', { exact: true }).count(), 0);
    await page.evaluate(() => {
      window.model.snapshot.status = 'waiting';
      window.model.snapshot.models = [];
      window.model.snapshot.message = '';
    });
    await page.getByText('正在读取模型…', { exact: true }).waitFor();
    assert.equal(await page.getByRole('status').count(), 1);
    assert.equal(await page.getByText('暂无可用模型', { exact: true }).count(), 0);
  } finally {
    await context.close();
  }
});

test('legacy preset creation draft survives owner handoff, failure, model changes and immediate unmount', async () => {
  const context = await (await getBrowser()).newContext();
  try {
    const page = await fixture(context, true);
    const input = page.getByRole('textbox', { name: '预设名称' });
    await input.fill('新增草稿');
    const first = (await move(page)).modelPresetDraft;
    assert.equal(first.name, '新增草稿');
    assert.equal(first.creating, true);
    assert.ok(first.id);
    assert.deepEqual(first.selection, { model: 'alpha', reasoning: 'high', speed: 'fast' });
    assert.equal(await input.inputValue(), first.name);
    assert.equal(await page.evaluate(() => window.model.snapshot.current.model), 'beta');
    await page.evaluate(() => (window.failSave = true));
    await page.getByRole('button', { name: '保存', exact: true }).click();
    await page.getByRole('alert').filter({ hasText: '未能确认模型设置已保存。' }).waitFor();
    assert.equal(await input.inputValue(), first.name);
    assert.deepEqual((await move(page)).modelPresetDraft, first);
    assert.equal(await input.inputValue(), first.name);
    // 同一浏览器任务内输入后立即卸载，不能等待被动 effect 才把文字交给 capture。
    const captured = await page.evaluate(() => window.editAndRemount('卸载前最后一次编辑'));
    assert.deepEqual(captured.modelPresetDraft, { ...first, name: '卸载前最后一次编辑' });
    await input.waitFor();
    assert.equal(await input.inputValue(), '卸载前最后一次编辑');
    await page.evaluate(() => (window.failSave = false));
    await page.getByRole('button', { name: '保存', exact: true }).click();
    await input.waitFor({ state: 'detached' });
    const saved = await page.evaluate(() => window.model.preferences.presets.at(-1));
    assert.deepEqual(saved, {
      id: first.id,
      name: '卸载前最后一次编辑',
      selection: first.selection,
    });
    assert.equal((await move(page)).modelPresetDraft, undefined);
    assert.equal(await input.count(), 0);
  } finally {
    await context.close();
  }
});

test('rename draft retains identity and captured selection; cancel and Escape clear handoff state', async () => {
  const context = await (await getBrowser()).newContext();
  try {
    const page = await fixture(context);
    const dialogs = [];
    page.on('dialog', async (dialog) => {
      dialogs.push(dialog.type());
      await dialog.dismiss();
    });
    const input = page.getByRole('textbox', { name: '预设名称' });
    await page.getByRole('button', { name: '编辑预设', exact: true }).click();
    await page.getByRole('button', { name: '原名称 · High · Fast', exact: true }).click();
    await input.fill('改名草稿');
    const draft = (await move(page)).modelPresetDraft;
    assert.deepEqual(draft, {
      id: 'existing',
      name: '改名草稿',
      agent: 'codex',
      selection: { model: 'alpha', reasoning: 'high', speed: 'fast' },
      creating: false,
    });
    assert.equal(await input.inputValue(), draft.name);
    assert.equal(
      await page.locator('.model-preset-editor .model-preset-reasoning').innerText(),
      'High',
    );
    assert.equal(await page.locator('.model-preset-editor [data-icon="bolt-filled"]').count(), 1);
    await page.evaluate(() => (window.failSave = true));
    await page.getByRole('button', { name: '保存', exact: true }).click();
    await page.getByRole('alert').filter({ hasText: '未能确认模型设置已保存。' }).waitFor();
    assert.deepEqual((await move(page)).modelPresetDraft, draft);
    await page.getByRole('button', { name: '取消', exact: true }).click();
    assert.equal((await move(page)).modelPresetDraft, undefined);
    assert.equal(await input.count(), 0);
    assert.equal(await page.evaluate(() => window.model.preferences.presets[0].name), '原名称');
    await page.getByRole('button', { name: '原名称 · High · Fast', exact: true }).click();
    await input.fill('取消改名');
    await input.dispatchEvent('keydown', { key: 'Escape', isComposing: true, bubbles: true });
    assert.equal(await input.inputValue(), '取消改名');
    await input.press('Escape');
    assert.equal((await move(page)).modelPresetDraft, undefined);
    assert.equal(await input.count(), 0);
    await page.getByRole('button', { name: '原名称 · High · Fast', exact: true }).click();
    await input.fill('保存改名');
    await move(page);
    await page.evaluate(() => (window.failSave = false));
    await page.getByRole('button', { name: '保存', exact: true }).click();
    await input.waitFor({ state: 'detached' });
    assert.deepEqual(await page.evaluate(() => window.model.preferences.presets), [
      { id: 'existing', name: '保存改名', agent: 'codex', selection: draft.selection },
    ]);
    assert.equal((await move(page)).modelPresetDraft, undefined);
    assert.deepEqual(dialogs, []);
  } finally {
    await context.close();
  }
});

test('replacing a favorite stages the current configuration until saved, retaining identity', async () => {
  const context = await (await getBrowser()).newContext();
  try {
    const page = await fixture(context);
    await page.evaluate(() => {
      window.model.snapshot.current = window.beta;
    });
    await move(page);
    await page.getByRole('button', { name: '编辑预设', exact: true }).click();
    for (const save of [false, true]) {
      await page.locator('.model-preset-choice').click();
      await page.getByRole('button', { name: /使用当前配置/ }).click();
      assert.equal(await page.locator('.model-preset-target').innerText(), 'Beta');
      assert.equal(
        await page.evaluate(() => model.preferences.presets[0].selection.model),
        'alpha',
      );
      await page.getByRole('button', { name: save ? '保存' : '取消', exact: true }).click();
      await page.locator('.model-preset-choice').waitFor();
    }
    assert.deepEqual(await page.evaluate(() => model.preferences.presets), [
      {
        id: 'existing',
        name: '原名称',
        agent: 'codex',
        selection: { model: 'beta', reasoning: 'low', speed: 'standard' },
      },
    ]);
  } finally {
    await context.close();
  }
});

test('deleting the last saved model preset leaves editing mode', async () => {
  const context = await (await getBrowser()).newContext();
  try {
    const page = await fixture(context);
    const edit = page.locator('.model-preset-edit');
    await edit.click();
    await page.locator('.model-preset-delete').click();
    await page.locator('.model-preset-choice').waitFor({ state: 'detached' });
    assert.equal(await edit.getAttribute('aria-pressed'), 'false');
    assert.equal((await move(page)).modelTools, false);
  } finally {
    await context.close();
  }
});

test('add preset captures the current selection immediately and failed saves do not add a tag', async () => {
  const context = await (await getBrowser()).newContext();
  try {
    const page = await fixture(context);
    await page.evaluate(() => (window.failSave = true));
    await page.getByRole('button', { name: '添加预设', exact: true }).click();
    await page.getByRole('alert').filter({ hasText: '未能确认模型设置已保存。' }).waitFor();
    assert.equal(await page.evaluate(() => window.model.preferences.presets.length), 1);
    assert.equal(await page.getByRole('textbox', { name: '预设名称' }).count(), 0);
    await page.evaluate(() => (window.failSave = false));
    await page.getByRole('button', { name: '添加预设', exact: true }).click();
    await page.getByRole('button', { name: 'Alpha · High · Fast', exact: true }).waitFor();
    const saved = await page.evaluate(() => window.model.preferences.presets.at(-1));
    assert.ok(saved.id);
    assert.deepEqual(saved.selection, { model: 'alpha', reasoning: 'high', speed: 'fast' });
    assert.equal((await move(page)).modelPresetDraft, undefined);
    assert.deepEqual(await page.evaluate(() => window.model.preferences.presets.at(-1)), saved);
  } finally {
    await context.close();
  }
});

test('preset rename and add distinguish the Fast marker from a standard preset', async () => {
  const context = await (await getBrowser()).newContext();
  try {
    const page = await fixture(context);
    await page.evaluate(() => {
      window.model.preferences.presets.push({
        id: 'standard',
        agent: 'codex',
        name: 'Alpha',
        selection: { ...window.alpha, speed: 'standard' },
      });
    });
    await page
      .locator('.model-presets')
      .getByRole('button', { name: 'Alpha · High', exact: true })
      .waitFor();
    await page.getByRole('button', { name: '编辑预设', exact: true }).click();
    await page.getByRole('button', { name: '原名称 · High · Fast', exact: true }).click();
    await page.getByRole('textbox', { name: '预设名称' }).fill('Alpha');
    await page.getByRole('button', { name: '保存', exact: true }).click();
    await page.getByRole('textbox', { name: '预设名称' }).waitFor({ state: 'detached' });
    assert.deepEqual(
      await page.evaluate(() => window.model.preferences.presets.map((p) => p.name)),
      ['Alpha', 'Alpha'],
    );
    await page.getByRole('button', { name: '编辑预设', exact: true }).click();
    await page.getByRole('button', { name: '添加预设', exact: true }).click();
    const numbered = page.getByRole('button', { name: 'Alpha 2 · High · Fast', exact: true });
    assert.equal(await numbered.innerText(), 'Alpha 2 · High');
    assert.equal(await numbered.locator('[data-icon="bolt-filled"]').count(), 1);
    assert.equal(
      await page.evaluate(() => window.model.preferences.presets.at(-1).selection.speed),
      'fast',
    );
    await page.getByRole('button', { name: '编辑预设', exact: true }).click();
    await numbered.click();
    await page.getByRole('textbox', { name: '预设名称' }).fill('工程');
    await page.getByRole('button', { name: '保存', exact: true }).click();
    const renamed = page.getByRole('button', { name: '工程 · High · Fast', exact: true });
    assert.equal(await renamed.innerText(), '工程');
    assert.equal(await renamed.locator('svg').count(), 0);
    assert.equal(await renamed.getAttribute('title'), 'Alpha · High · Fast');
  } finally {
    await context.close();
  }
});

test('custom presets apply their saved effort and speed with a name-only label', async () => {
  const context = await (await getBrowser()).newContext();
  try {
    const page = await fixture(context);
    const initial = await page.evaluate(() => {
      window.model.snapshot.models[0].reasoning.push('low', 'none', 'persistent');
      window.model.snapshot.models.push({
        id: 'basic',
        agent: 'codex',
        label: 'Basic',
        reasoning: [],
        fast: false,
      });
      window.model.preferences.presets.push(
        {
          id: 'high',
          agent: 'codex',
          name: 'Alpha',
          selection: { ...window.alpha, speed: 'standard' },
        },
        {
          id: 'low',
          agent: 'codex',
          name: 'Alpha',
          selection: { ...window.alpha, reasoning: 'low', speed: 'standard' },
        },
        {
          id: 'none',
          agent: 'codex',
          name: 'Alpha',
          selection: { ...window.alpha, reasoning: 'none', speed: 'standard' },
        },
        {
          id: 'basic',
          agent: 'codex',
          name: 'Basic',
          selection: { model: 'basic', reasoning: '', speed: 'standard' },
        },
        {
          id: 'persistent',
          agent: 'codex',
          name: '持续',
          selection: { ...window.alpha, reasoning: 'persistent' },
        },
        {
          id: 'missing',
          agent: 'codex',
          name: '旧模型',
          selection: { model: 'missing', reasoning: 'ultra', speed: 'fast' },
        },
      );
      window.model.snapshot.current = window.beta;
      return structuredClone(window.model.preferences.presets);
    });
    const presets = page.locator('.model-presets');
    const low = presets.getByRole('button', { name: 'Alpha · Low', exact: true });
    const high = presets.getByRole('button', { name: 'Alpha · High', exact: true });
    const fast = presets.getByRole('button', { name: '原名称 · High · Fast', exact: true });
    const unavailable = presets.getByRole('button', { name: '旧模型 · Ultra · Fast', exact: true });
    await low.waitFor();
    assert.equal(await low.innerText(), 'Alpha · Low');
    assert.equal(await high.innerText(), 'Alpha · High');
    assert.equal(await fast.innerText(), '原名称');
    assert.equal(await fast.locator('svg').count(), 0);
    assert.equal(await fast.getAttribute('title'), 'Alpha · High · Fast');
    const persistent = presets.getByRole('button', {
      name: '持续 · Persistent · Fast',
      exact: true,
    });
    assert.equal(await persistent.innerText(), '持续');
    assert.equal(await persistent.locator('svg').count(), 0);
    assert.equal(await persistent.getAttribute('title'), 'Alpha · Persistent · Fast');
    assert.equal(await unavailable.innerText(), '旧模型');
    assert.equal(
      await presets.getByRole('button', { name: 'Alpha · None', exact: true }).innerText(),
      'Alpha · None',
    );
    assert.equal(
      await presets
        .getByRole('button', { name: 'Basic', exact: true })
        .locator('.model-preset-reasoning')
        .count(),
      0,
    );
    assert.equal(await unavailable.getAttribute('aria-disabled'), 'true');
    await unavailable.click({ force: true });
    assert.equal(
      await page.evaluate(() => window.calls.filter((c) => c.op === 'action').length),
      0,
    );
    assert.deepEqual(await page.evaluate(() => window.model.preferences.presets), initial);

    await low.focus();
    await page.keyboard.press('Enter');
    await page.waitForFunction(
      () =>
        window.model.snapshot.current.reasoning === 'low' &&
        window.model.snapshot.current.model === 'alpha',
    );
    assert.equal(await low.getAttribute('aria-pressed'), 'true');
    assert.equal(await high.getAttribute('aria-pressed'), 'false');
    await fast.click();
    await page.waitForFunction(() => window.model.snapshot.current.speed === 'fast');
    const applied = await page.evaluate(() =>
      window.calls.filter((c) => c.action === 'apply').map((c) => c.data),
    );
    assert.deepEqual(
      applied.map((c) => c.selection),
      [
        { model: 'alpha', reasoning: 'low', speed: 'standard' },
        { model: 'alpha', reasoning: 'high', speed: 'fast' },
      ],
    );
    assert.ok(
      applied.every(
        (c) => c.target.id === 'chat' && c.expectedRevision && c.preserveSpeed === false,
      ),
    );
    assert.equal(await fast.getAttribute('aria-pressed'), 'true');
    assert.equal(await low.getAttribute('aria-pressed'), 'false');
    await persistent.click();
    await page.waitForFunction(() => window.model.snapshot.current.reasoning === 'persistent');
    assert.deepEqual(await page.evaluate(() => window.model.snapshot.current), {
      model: 'alpha',
      reasoning: 'persistent',
      speed: 'fast',
    });
    assert.deepEqual(await page.evaluate(() => window.model.preferences.presets), initial);
  } finally {
    await context.close();
  }
});

test('Persistent follows Ultra in aligned columns at narrow and wide sizes without changing presets', async (t) => {
  const context = await (await getBrowser()).newContext({ reducedMotion: 'reduce' });
  t.after(() => context.close());
  const page = await fixture(context);
  for (const path of ['ui/surfaces/workspace/content.css', 'ui/features/model/styles.css'])
    await page.addStyleTag({ path });
  await page.evaluate(() => {
    window.root.unmount();
    const { snapshot, preferences } = window.model;
    snapshot.models[0].label = 'DeepSeek V4.1 Flash · WorkBuddy';
    snapshot.models[0].reasoning.push('persistent', 'ultra');
    snapshot.models.push({
      id: 'gamma',
      label: 'GPT-6.3-Astra',
      reasoning: ['high', 'persistent'],
      fast: true,
    });
    preferences.pinned.push('gamma');
    preferences.hiddenReasoningLevels = ['persistent'];
    snapshot.current = { ...window.alpha, reasoning: 'persistent' };
    preferences.presets[0].name = snapshot.models[0].label;
    preferences.presets[0].selection = { ...snapshot.current };
    window.mount();
  });
  const view = page.locator('.feature-model');
  const toggle = view.locator('.model-choices [data-model=alpha][data-reasoning=persistent]');
  await toggle.waitFor();
  assert.equal(await toggle.getAttribute('title'), '持续模式');
  assert.equal(await toggle.getAttribute('aria-pressed'), 'true');
  assert.equal(await view.locator('.model-name button').count(), 0);
  assert.equal(await view.locator('.model-choices [data-reasoning=persistent]').count(), 3);
  assert.equal(await view.locator('.model-choices [aria-pressed=true]').count(), 1);
  assert.equal(await toggle.innerText(), '●');
  assert.equal(await view.locator('[data-model=beta][data-reasoning=persistent]').innerText(), '—');
  assert.ok(await view.locator('[data-model=beta][data-reasoning=persistent]').isDisabled());
  assert.equal(await view.locator('.model-persistent-heading svg').count(), 1);
  assert.equal(
    await view.locator('[data-reasoning=ultra] + [data-reasoning=persistent]:last-child').count(),
    3,
  );
  assert.doesNotMatch(await view.innerText(), /Persistent/i);
  const preset = view.locator('.model-preset-choice');
  assert.equal(await preset.locator('svg').count(), 2);
  assert.match(await preset.getAttribute('aria-label'), /Persistent · Fast/);
  for (const [width, paper, ink] of [
    [240, '#000', '#fff'],
    [480, '#fafafa', '#222'],
  ]) {
    await view.evaluate(
      async (node, { width, paper, ink }) => {
        document.getElementById('root').style.width = width + 'px';
        node.style.setProperty('--paper', paper);
        node.style.setProperty('--ink', ink);
        await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));
      },
      { width, paper, ink },
    );
    const centers = await view.evaluate((node) => {
      const center = (item) => {
        const rect = item.getBoundingClientRect();
        return rect.x + rect.width / 2;
      };
      return {
        heading: center(node.querySelector('.model-persistent-heading')),
        rows: [...node.querySelectorAll('.model-row')].map((row) => {
          const choice = row.querySelector('[data-reasoning=persistent]');
          const rect = choice.getBoundingClientRect();
          const ultra = row.querySelector('[data-reasoning=ultra]').getBoundingClientRect();
          return {
            x: center(choice),
            width: rect.width,
            height: rect.height,
            gap: rect.left - ultra.right,
          };
        }),
      };
    });
    for (const row of centers.rows) {
      assert.ok(row.width >= 28 && row.height >= 28 && row.gap >= 0, JSON.stringify(row));
      assert.ok(Math.abs(row.x - centers.heading) < 1, JSON.stringify(centers));
    }
  }
  await page.evaluate(() => window.setModelLocale('en'));
  await view.locator('[title="Persistent mode"]').first().waitFor();
  await preset.click();
  const lastApply = () =>
    page.evaluate(() => window.calls.findLast((c) => c.action === 'apply').data);
  assert.equal((await lastApply()).exitPersistent, undefined);
  await toggle.press('Space');
  assert.equal((await lastApply()).exitPersistent, true);
  await view.locator('.model-choices [data-model=gamma][data-reasoning=persistent]').click();
  const change = await lastApply();
  assert.equal(change.preserveSpeed, true);
  assert.equal(change.selection.model, 'gamma');
  assert.equal(change.selection.reasoning, 'persistent');
  assert.equal(change.exitPersistent, undefined);
  const writes = await page.evaluate(() => {
    window.root.unmount();
    window.model.preferences.showPersistent = false;
    window.mount();
    return window.calls.filter((c) => c.action === 'apply').length;
  });
  await view.locator('.model-current-level').waitFor();
  assert.equal(
    await view.locator('[data-reasoning=persistent], .model-persistent-heading').count(),
    0,
  );
  assert.equal(await view.locator('.model-choices [aria-pressed=true]').count(), 0);
  assert.equal(await preset.locator('svg').count(), 2);
  assert.equal(
    await page.evaluate(() => window.calls.filter((c) => c.action === 'apply').length),
    writes,
  );
});

test('workbench preset labels keep composer spacing under large panel type and wrap in a narrow slot', async (t) => {
  const context = await (await getBrowser()).newContext();
  t.after(() => context.close());
  const page = await fixture(context);
  await page.addStyleTag({
    content:
      readFileSync('ui/surfaces/workspace/content.css', 'utf8') +
      readFileSync('ui/features/model/styles.css', 'utf8'),
  });
  await page.evaluate(() => {
    window.root.unmount();
    window.model.preferences.presets[0].name = '工程';
    window.model.preferences.presets.unshift({
      id: 'ongoing',
      name: '持续',
      agent: 'codex',
      selection: window.beta,
    });
    window.mount();
  });
  const presets = page.locator('.model-presets');
  await presets.locator('button').nth(1).waitFor();
  const measure = (width) =>
    presets.evaluate((row, width) => {
      row.style.cssText = 'width:' + width + 'px;font:600 16px/1.5 sans-serif;letter-spacing:1px';
      return [...row.querySelectorAll('button')].map((button) => {
        const style = getComputedStyle(button),
          rect = button.getBoundingClientRect();
        const name = button.querySelector('.model-preset-name').getBoundingClientRect();
        return {
          left: rect.left,
          top: rect.top,
          right: rect.right,
          bottom: rect.bottom,
          height: rect.height,
          space: [name.left - rect.left, rect.right - name.right],
          size: style.fontSize,
          weight: style.fontWeight,
        };
      });
    }, width);
  for (const width of [160, 80]) {
    const pair = await measure(width);
    for (const chip of pair) {
      assert.equal(chip.size, '12px');
      assert.equal(chip.weight, '400');
      assert.equal(chip.height, 28);
      assert.deepEqual(chip.space, [12, 12]);
    }
    assert.equal(width === 160 ? pair[1].left - pair[0].right : pair[1].top - pair[0].bottom, 6);
  }
});

test('selected presets and pins have clear contrast in each theme and reasoning uses solid or hollow dots', async () => {
  const context = await (await getBrowser()).newContext();
  try {
    const page = await fixture(context);
    await page.addStyleTag({
      content:
        readFileSync('ui/surfaces/workspace/content.css', 'utf8') +
        readFileSync('ui/features/model/styles.css', 'utf8'),
    });
    await page.evaluate(() => {
      window.root.unmount();
      window.model.snapshot.models.push({
        id: 'gamma',
        label: 'Gamma',
        reasoning: ['low'],
        fast: false,
      });
      window.model.preferences.presets.push({
        id: 'second',
        name: '备用',
        agent: 'codex',
        selection: window.beta,
      });
      window.mount();
    });
    const view = page.locator('.feature-model');
    await page.getByRole('button', { name: '编辑预设', exact: true }).click();
    assert.equal(
      await view.locator('.model-preset-choice').first().getAttribute('aria-pressed'),
      'true',
      'editing keeps the current configuration visibly selected',
    );
    await page.getByRole('button', { name: '编辑预设', exact: true }).click();
    const toolbarAboveMatrix = await view.evaluate((node) => {
      const toolbar = node.querySelector('.model-toolbar').getBoundingClientRect();
      return toolbar.bottom <= node.querySelector('.model-matrix').getBoundingClientRect().top;
    });
    assert.ok(toolbarAboveMatrix, 'presets and actions are above the model matrix');
    const contrast = (a, b) => {
      const luminance = (rgb) =>
        rgb
          .slice(0, 3)
          .map((v) => v / 255)
          .map((v) => (v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4))
          .reduce((sum, v, i) => sum + v * [0.2126, 0.7152, 0.0722][i], 0);
      const values = [luminance(a), luminance(b)].sort((a, b) => b - a);
      return (values[0] + 0.05) / (values[1] + 0.05);
    };
    const colors = async (kind) =>
      view.evaluate((node, kind) => {
        const canvas = document.createElement('canvas');
        canvas.width = canvas.height = 1;
        const context = canvas.getContext('2d');
        const rgb = (value) => {
          context.clearRect(0, 0, 1, 1);
          context.fillStyle = value;
          context.fillRect(0, 0, 1, 1);
          return [...context.getImageData(0, 0, 1, 1).data];
        };
        return ['true', 'false'].map((pressed) => {
          const button = node.querySelector(kind + '[aria-pressed="' + pressed + '"]');
          const style = getComputedStyle(button);
          return {
            bg: rgb(style.backgroundColor),
            fg: rgb(style.color),
            outline: rgb(style.outlineColor),
            shadow: style.boxShadow,
            reason: button.querySelector('.model-preset-reasoning')
              ? rgb(getComputedStyle(button.querySelector('.model-preset-reasoning')).color)
              : null,
          };
        });
      }, kind);
    const assertReadable = (pair) => {
      assert.ok(contrast(pair[0].fg, pair[0].bg) >= 4.5, 'selected text remains readable');
      if (pair[0].reason)
        assert.ok(
          contrast(pair[0].reason, pair[0].bg) >= 4.5,
          'selected reasoning remains readable',
        );
    };
    const assertDistinct = (pair) => {
      assert.ok(contrast(pair[0].bg, pair[1].bg) >= 3, 'fixed models use contrasting fills');
      assertReadable(pair);
    };
    for (const [theme, scheme, fill, native, liquidVariant = 'clear'] of [
      ['matte', 'light', [250, 250, 250], false],
      ['frosted', 'dark', [45, 45, 45], false],
      ['native-glass', 'light', [185, 174, 162], true],
      ['native-glass', 'dark', [50, 50, 50], false],
      ['native-glass', 'light', [185, 174, 162], false, 'regular'],
      ['black', 'light', [0, 0, 0], true],
    ]) {
      const muted = await view.evaluate(
        (node, { theme, scheme, native, liquidVariant }) => {
          window.__buddyNativeGlass = native;
          const style = window.surfaceStyle(
            { theme: scheme, surface: { theme, liquidVariant } },
            native,
          );
          for (const [key, value] of Object.entries(style)) {
            if (key.startsWith('--')) node.style.setProperty(key, value);
            else node.style[key] = value;
          }
          const swatch = document.createElement('span');
          swatch.style.color = 'var(--muted)';
          node.appendChild(swatch);
          const color = getComputedStyle(swatch).color;
          swatch.remove();
          return color;
        },
        { theme, scheme, native, liquidVariant },
      );
      const assertSurfacePresets = async () => {
        const pair = await colors('.model-preset-choice');
        const over = (fg, bg) =>
          fg.slice(0, 3).map((channel, i) => Math.round(bg[i] + ((channel - bg[i]) * fg[3]) / 255));
        for (const chip of pair) {
          assert.ok(
            chip.bg[3] > 0 && chip.bg[3] < 100,
            'preset lets the workbench material show through',
          );
          if (theme === 'frosted' || (theme === 'native-glass' && liquidVariant === 'regular'))
            assert.ok(chip.bg[3] > 60, 'frosted and regular retain a translucent wash');
          if (theme === 'native-glass' && liquidVariant === 'clear')
            assert.ok(chip.bg[3] < 36, 'Clear keeps the surface visible');
          assert.equal(chip.shadow, 'none');
          chip.bg = over(chip.bg, fill);
          chip.outline = over(chip.outline, chip.bg);
        }
        assert.ok(contrast(pair[0].outline, pair[0].bg) >= 3, 'selection outline is legible');
        assert.notDeepEqual(pair[0].outline, pair[1].outline);
        assertReadable(pair);
      };
      const unselected = view.locator('.model-preset-choice[aria-pressed="false"]');
      assert.equal(
        await unselected.evaluate((node) => getComputedStyle(node).textDecorationLine),
        'none',
      );
      const edit = view.getByRole('button', { name: '编辑预设', exact: true });
      for (const editing of [true, false]) {
        await edit.press('Space');
        assert.equal(await edit.getAttribute('aria-pressed'), String(editing));
        const actions = view.locator('.model-preset-actions button');
        const tones = await actions.evaluateAll((nodes) =>
          nodes.map((node) => {
            const style = getComputedStyle(node);
            return [style.color, style.opacity];
          }),
        );
        assert.equal(tones.length, 3);
        assert.deepEqual(tones, Array(3).fill([muted, '1']));
      }
      const current = view.locator('.model-preset-choice[aria-pressed="true"]');
      await assertSurfacePresets();
      await current.evaluate((node) => {
        node.disabled = true;
        node.setAttribute('aria-disabled', 'true');
      });
      assert.equal(await current.evaluate((node) => getComputedStyle(node).opacity), '1');
      await current.evaluate((node) => {
        node.disabled = false;
        node.setAttribute('aria-disabled', 'false');
      });
      await current.hover();
      await assertSurfacePresets();
      await unselected.hover();
      await assertSurfacePresets();
      assert.equal(
        await view.locator('.model-choices button[aria-pressed="true"]').innerText(),
        '●',
      );
      assert.ok(
        (
          await view.locator('.model-choices button[aria-pressed="false"]').allTextContents()
        ).includes('○'),
      );
      await page.getByRole('button', { name: '所有模型', exact: true }).click();
      assertDistinct(await colors('.model-tile'));
      const pinned = view.locator('.model-tile[aria-pressed="true"]').first();
      await pinned.evaluate((node) => (node.disabled = true));
      assert.equal(
        await pinned.evaluate((node) => getComputedStyle(node).opacity),
        '1',
        'shared disabled styling must not dim the selected model',
      );
      await pinned.evaluate((node) => (node.disabled = false));
      await view.locator('.model-tile[aria-pressed="true"]').first().hover();
      assertDistinct(await colors('.model-tile'));
      await page.getByRole('button', { name: '关闭所有模型', exact: true }).click();
    }
    assert.equal(
      await page.evaluate(() => window.calls.filter((call) => call.op === 'action').length),
      0,
      'checking and hovering selections never changes saved configuration',
    );
  } finally {
    await context.close();
  }
});

test('catalog pins stay in the matrix and only the bookmark creates visible presets', async () => {
  const context = await (await getBrowser()).newContext();
  try {
    const page = await fixture(context);
    await page.evaluate(() => {
      window.root.unmount();
      window.model.preferences.pinned = [];
      window.model.preferences.presets = [
        { id: 'external', name: '历史预设', agent: 'antigravity', selection: window.beta },
        { id: 'old-pin', name: 'Alpha', agent: 'codex', catalogPin: true, selection: window.alpha },
      ];
      window.mount();
    });
    assert.equal(await page.locator('.model-preset-choice').count(), 0);
    const before = await page.evaluate(() => window.model.preferences.presets);
    const pinned = page.locator('[data-model="alpha"][data-reasoning="high"]');
    assert.equal(await pinned.isVisible(), true);
    assert.equal(await page.locator('[data-model-row="beta"]:visible').count(), 0);
    await page.getByRole('button', { name: '所有模型', exact: true }).click();
    await page.locator('[data-model-tile="beta"]').click();
    await page.locator('[data-model-tile="beta"][aria-pressed="true"]').waitFor();
    assert.deepEqual(await page.evaluate(() => window.model.preferences.presets), before);
    const pins = await page.evaluate(() => window.model.preferences.pinned);
    assert.deepEqual(pins, ['beta']);
    await page.getByRole('button', { name: '关闭所有模型', exact: true }).click();
    assert.deepEqual(
      await page
        .locator('.model-row')
        .evaluateAll((rows) => rows.map((row) => row.dataset.modelRow).sort()),
      ['alpha', 'beta'],
    );
    assert.equal(await page.locator('.model-preset-choice').count(), 0);
    await pinned.press('Space');
    const applies = await page.evaluate(() =>
      window.calls.filter((call) => call.action === 'apply'),
    );
    assert.equal(applies.length, 1);
    assert.deepEqual(applies[0].data.selection, {
      model: 'alpha',
      reasoning: 'high',
      speed: 'standard',
    });
    assert.equal(applies[0].data.preserveSpeed, true);
    assert.deepEqual(await page.evaluate(() => window.model.preferences.presets), before);
    await page.getByRole('button', { name: '添加预设', exact: true }).click();
    await page
      .locator('.model-presets')
      .getByRole('button', { name: 'Alpha · High', exact: true })
      .waitFor();
    const saved = await page.evaluate(() => window.model.preferences.presets);
    assert.deepEqual(saved.slice(0, 2), before, 'legacy and catalog records stay unchanged');
    assert.equal(saved[2].agent, 'codex');
    assert.equal(saved[2].catalogPin, undefined);
    assert.equal(saved[2].name, 'Alpha', 'hidden catalog pins do not number saved preset names');
    await page.getByRole('button', { name: '所有模型', exact: true }).click();
    await page.locator('[data-model-tile="alpha"]').click();
    await page.locator('[data-model-tile="alpha"][aria-pressed="false"]').waitFor();
    assert.deepEqual(
      await page.evaluate(() => window.model.preferences.presets.map((p) => p.id)),
      ['external', saved[2].id],
      'unpinning an old catalog entry preserves the explicitly saved preset',
    );
    await page.close();
  } finally {
    await context.close();
  }
});

test('model motion acknowledges confirmed pointer actions and cancels for keyboard, reduced motion and teardown', async () => {
  const context = await (await getBrowser()).newContext();
  try {
    const page = await fixture(context);
    await page.emulateMedia({ reducedMotion: 'no-preference' });
    await page.addStyleTag({
      content:
        readFileSync('ui/surfaces/workspace/content.css', 'utf8') +
        readFileSync('ui/features/model/styles.css', 'utf8'),
    });
    await page.evaluate(() => {
      window.root.unmount();
      window.motionCalls = [];
      const animate = Element.prototype.animate;
      Element.prototype.animate = function (frames, options) {
        if (this.closest('.feature-model'))
          window.motionCalls.push({
            className: this.className,
            model: this.dataset.model,
            options,
          });
        const animation = animate.call(this, frames, options);
        animation.playbackRate = 0.1;
        return animation;
      };
      window.mount();
    });
    const calls = () => page.evaluate(() => window.motionCalls);
    assert.deepEqual(await calls(), [], 'mounting and passive state do not animate');
    await page.evaluate(() => window.render());
    assert.deepEqual(await calls(), []);
    const catalog = page.getByRole('button', { name: '所有模型', exact: true });
    await catalog.click();
    assert.equal((await calls()).at(-1).className, 'model-picker');
    await page.locator('[data-model-tile="beta"]').click();
    await page.locator('[data-model-tile="beta"][aria-pressed="false"]').waitFor();
    assert.equal((await calls()).at(-1).className, 'model-tile');
    const confirmed = (await calls()).length;
    await page.evaluate(() => (window.failSave = true));
    await page.locator('[data-model-tile="beta"]').click();
    await page.getByRole('alert').filter({ hasText: '未能确认模型设置已保存。' }).waitFor();
    assert.equal((await calls()).length, confirmed, 'failed saves have no success animation');
    await page.evaluate(() => (window.failSave = false));
    await page.keyboard.press('Escape');
    assert.equal((await calls()).length, confirmed, 'keyboard close is immediate');
    await catalog.focus();
    await page.keyboard.press('Enter');
    assert.equal((await calls()).length, confirmed, 'keyboard open is immediate');
    await page.keyboard.press('Escape');
    const selection = page.locator('[data-model="alpha"][data-reasoning="high"]');
    await selection.focus();
    await page.keyboard.press('Enter');
    assert.equal((await calls()).length, confirmed, 'keyboard model selection is immediate');
    await selection.click();
    await page.waitForFunction(() => window.motionCalls.at(-1).model === 'alpha');
    assert.ok((await calls()).every((call) => call.options.duration <= 160));
    await page.emulateMedia({ reducedMotion: 'reduce' });
    await page.waitForFunction(() => document.getAnimations().length === 0);
    const reducedCount = (await calls()).length;
    await catalog.click();
    await page.getByRole('button', { name: '关闭所有模型', exact: true }).click();
    assert.equal((await calls()).length, reducedCount, 'reduced motion keeps immediate state');
    await page.emulateMedia({ reducedMotion: 'no-preference' });
    await catalog.click();
    await page.evaluate(() => window.root.unmount());
    assert.equal(await page.evaluate(() => document.getAnimations().length), 0);
  } finally {
    await context.close();
  }
});
