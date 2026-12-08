/* [INPUT]: Actual feature shell, Board and an isolated revision-checked task service.
 * [OUTPUT]: Inline group disclosure, scoped task operations, accessibility and rendered layout.
 * [POS]: Synthetic browser regression; never reads user tasks or uses EventKit.
 * [PROTOCOL]: Keep tests/AGENTS.md in sync. */
import test from 'node:test';
import assert from 'node:assert/strict';
import { build } from 'esbuild';
import { useFileBrowser } from './file-browser.mjs';
import { readFileSync, mkdirSync } from 'node:fs';
import { dirname, resolve } from 'node:path';

const getBrowser = useFileBrowser();

const bundle = (
  await build({
    stdin: {
      resolveDir: process.cwd(),
      loader: 'tsx',
      contents: `
import{createRoot}from'react-dom/client';
import{BotsView}from'./ui/features/bots/view';
import{installBots}from'./ui/codex/bots';
import{runtimeState}from'./ui/codex/runtime/state';
import{mountFeature}from'./ui/surfaces/workspace/mount';
import{setLocale}from'./ui/shared/i18n';import{iconSvg}from'./ui/shared/icons';
import { installNextDrop } from './ui/codex/next-drop';
import { rawComposerText } from './ui/codex/composer';
import { DesktopComposerDrag } from './ui/shared/composer-drag';
window.desktopDragRequests=[];
const desktopDrag = async (input) => {
  desktopDragRequests.push(input);
  const bridge = window.__palbooDesktopDrag;
  if(input.op === 'drag-prepare') {
    if(!bridge.prepare(input)) throw Error('Missing composer');
  } else if(input.op === 'drag-end') bridge.end(input.ticket);
};
window.enableTaskDrop = (rich = false) => {
  runtimeState.diagnostics = [];
  const form = document.createElement('form');
  form.style.cssText = 'margin:12px';
  form.innerHTML = rich
    ? '<div contenteditable="true" class="ProseMirror" role="textbox" aria-label="聊天输入框"></div>'
    : '<textarea aria-label="聊天输入框"></textarea>';
  form.insertAdjacentHTML('beforeend', '<button type="submit" aria-label="发送消息">发送</button>');
  document.body.append(form);
  const composer = form.firstElementChild;
  window.readTaskDraft = () => rawComposerText(composer);
  window.sent = [];
  form.addEventListener('submit', event => {
    event.preventDefault();
    window.sent.push(rawComposerText(composer));
  });
  window.token = 'chat-a';
  installNextDrop({read: () => null, command: () => null, tasksEnabled: () => true,
    readComposer: () => ({composer, token: window.token}),
    finishDesktopDrop: async input => {
      desktopDragRequests.push(input);
      window.beforeDesktopDrop?.();
      if(input.id === 'bots') {
        if(!window.__palbooDesktopDrag.matches(input.token)) return {ok:false};
        return window.__palbooBots.fill(input.data);
      }
      return {ok:input.owner===entry.owner};
    }});
  state.store.tasks.push(task('child','补查来源','todo',false,false,'a'));
  state.store.tasks.push(task('peer','校验交付','todo'));
  window.remount();
};
window.enableAgentDrop = () => {
  const composer = document.querySelector('form [aria-label="聊天输入框"]');
  const catalog = installBots({
    localEnabled: () => true,
    botEnabled: () => false,
    getTarget: () => ({id:window.token, composer, scope:composer.closest('form')}),
  });
  catalog.setLocalAgents([
    {id:'antigravity',name:'Antigravity',available:true},
    {id:'grok',name:'Grok',available:true},
    {id:'custom',name:'Custom',available:false}
  ]);
  const root = document.createElement('div');
  document.body.append(root);
  const view = <BotsView state={{snapshot:catalog.read()}} disabled={false} action={catalog.fill}/>;
  createRoot(root).render(window.placement === 'desktop'
    ? <DesktopComposerDrag.Provider value={data=>desktopDrag({
        id:'bots',owner:'fixture-agent',op:data.value?'drag-prepare':'drag-end',...data,
      })}>{view}</DesktopComposerDrag.Provider>
    : view);
};
const task=(id,title,column='todo',completed=false,archived=false,parentId=null)=>({id,fields:{title,column,completed,notes:'notes-'+id,priority:3,due:{year:2026,month:12,day:1,hour:9,minute:30,timeZone:'Asia/Shanghai'},parentId},archived,remote:null,remoteMissing:false,conflict:null,deleteRequested:false});
window.state={status:'ready',store:{revision:1,displayMode:'list',viewMode:'expanded',boardEnabled:true,syncEnabled:false,bindings:{calendarId:''},columns:[{id:'todo',title:'待办'},{id:'doing',title:'进行中'},{id:'custom',title:'自定义分组'},{id:'done',title:'完成'}],collapsedColumns:[],collapsedTasks:[],tasks:[task('a','整理本周笔记'),task('b','确认 Palboo 更新'),task('c','回复设计反馈'),task('d','合成完成记录','todo',true),task('e','历史归档记录','todo',false,true)],inflight:null},appearance:{theme:'dark',colors:{text:'#eee',muted:'#aaa',accent:'#a67df2','surface-opaque':'#000'}}};
window.writes=[];window.entry={id:'board',owner:'fixture',open:true,placement:'sidebar',pending:null,reveal:1,view:{},size:[380,460]};
const snapshot=()=>structuredClone(window.state);
async function command(data){window.writes.push(structuredClone(data));if(window.waitSave)await new Promise(r=>window.releaseSave=r);if(window.failSave)throw Error('合成保存失败');if(data.revision!==state.store.revision)throw Error('合成修订冲突');
 if(data.op==='collapse'){const folded=new Set(state.store.collapsedTasks);if(data.collapsed)folded.add(data.id);else folded.delete(data.id);state.store.collapsedTasks=[...folded];}
 else if(data.op==='editHierarchy'){
   const list=state.store.appleLists.find(item=>item.id===data.listId);
   if(!list?.writable) throw Error('Missing writable calendar');
   if(data.action==='renameGroup'){
     const group=state.store.appleCatalogAccounts[0].groups.find(item=>item.id===data.groupId);
     if(!group||group.name!==data.expectedTitle) throw Error('Stale group');
     group.name=data.title;
     for(const item of state.store.appleLists)if(item.groupId===group.id)item.group=data.title;
   }else if(data.action==='renameList'&&list.title===data.expectedTitle) list.title=data.title;
   else throw Error('Unexpected hierarchy command');
   state.store.revision++;
   return {id:data.groupId??list.id};
 }
 else if(data.op==='update'){const t=state.store.tasks.find(t=>t.id===data.id);if(JSON.stringify(t)!==JSON.stringify(data.expectedTask))throw Error('合成任务已更新');const prevCol=t.fields.column;t.fields=structuredClone(data.fields);if(t.fields.column!==prevCol&&!t.fields.parentId){state.store.tasks.forEach(c=>{if(c.fields.parentId===t.id)c.fields.column=t.fields.column;});}if(typeof data.archived==='boolean'){t.archived=data.archived;if(data.archived)state.store.tasks.forEach(c=>{if(c.fields.parentId===t.id)c.fields.parentId=null;});}}
 else if(data.op==='create'){const nextFields=structuredClone(data.fields);state.store.tasks.push({...task('new-'+state.store.revision,'new'),fields:nextFields});}
 else if(data.op==='remove'){state.store.tasks=state.store.tasks.filter(t=>t.id!==data.id);state.store.tasks.forEach(c=>{if(c.fields.parentId===data.id)c.fields.parentId=null;});}
 else throw Error('Unexpected task command');state.store.revision++;return snapshot();}
window.boardReads=0;const request=async data=>{if(data.op==='read'){boardReads++;if(window.holdBoardRead)await new Promise(r=>window.releaseBoardRead=r);return snapshot();}if(data.op==='action')return command(data.data);if(data.op==='save')entry.view=structuredClone(data.view);if(data.op.startsWith('drag-'))return desktopDrag(data);return {};};
document.querySelector('nav button').innerHTML=iconSvg('feature-board');let mounted;window.measure=()=>mounted.measure();window.remount=nextView=>{mounted?.dispose();if(nextView)entry.view=structuredClone(nextView);document.querySelector('.csw-feature-content').innerHTML='<div id="mount" style="height:100%"></div>';mounted=mountFeature(document.getElementById('mount'),entry,'fixture',window.placement||'sidebar',request,()=>{});document.getElementById('actions').replaceChildren(mounted.headerActions);};
window.language=language=>{state.appearance.language=language;setLocale(language);window.dispatchEvent(new Event('focus'));};window.remount();
`,
    },
    bundle: true,
    jsx: 'automatic',
    write: false,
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
  })
).outputFiles[0].text;
async function taskMenu(page, title, item) {
  await page.getByText(title, { exact: true }).click({ button: 'right' });
  await page.getByRole('menuitem', { name: item, exact: true }).click();
}

async function fixture(t, reducedMotion = 'reduce', { controlledClock = false, ...options } = {}) {
  const browser = await getBrowser();
  const page = await browser.newPage({
    viewport: { width: 1100, height: 760 },
    reducedMotion,
    ...options,
  });
  t.after(() => page.context().close());
  page.setDefaultTimeout(7000);
  const errors = [];
  page.on('pageerror', (e) => errors.push(e.message));
  t.after(() => assert.deepEqual(errors, []));
  await page.route('http://localhost/board-list-test', (r) =>
    r.fulfill({
      contentType: 'text/html',
      body: '<meta charset="utf-8"><main class="csw-workbench csw-workbench-pane" style="display:flex;flex-direction:column;width:380px;height:460px;background:#000;color:#eee;--csw-text:#eee;--csw-muted:#aaa;--csw-accent:#a67df2"><header class="csw-feature-pane-head"><nav class="csw-workbench-tabs" data-icon-tabs><button aria-label="任务看板">任务</button></nav><div class="csw-feature-header-actions" id="actions"></div></header><div class="csw-feature-content"><div id="mount" style="height:100%"></div></div></main>',
    }),
  );
  await page.goto('http://localhost/board-list-test');
  await page.addStyleTag({ content: readFileSync('ui/surfaces/workspace/styles.css', 'utf8') });
  if (controlledClock) await page.clock.install();
  await page.addScriptTag({ content: bundle });
  await page.locator('[data-view-mode="list"]').waitFor();
  return page;
}
test('task details use opaque host colors over the translucent sidebar', async (t) => {
  const page = await fixture(t);
  for (const [theme, material, paper] of [
    ['light', 'native-glass', 'rgb(255, 255, 255)'],
    ['dark', 'frosted', 'rgb(36, 36, 36)'],
  ]) {
    await page.evaluate(
      ({ theme, material, paper }) => {
        const appearance = window.state.appearance;
        appearance.theme = theme;
        appearance.surface = { theme: material, liquidVariant: 'clear' };
        appearance.colors['surface-opaque'] = paper;
        window.remount();
      },
      { theme, material, paper },
    );
    await taskMenu(page, '整理本周笔记', '任务详情');
    const dialog = page.getByRole('dialog', { name: '任务详情' });
    for (const element of [dialog, dialog.getByLabel('备注', { exact: true })]) {
      assert.equal(await element.evaluate((node) => getComputedStyle(node).backgroundColor), paper);
    }
    for (const name of ['优先级', '分组']) {
      const field = dialog.getByRole('combobox', { name, exact: true });
      await field.click();
      const popup = await field.evaluate((n) => {
        const picker = getComputedStyle(n, '::picker(select)');
        return {
          open: n.matches(':open'),
          appearance: picker.appearance,
          background: picker.backgroundColor,
          radius: picker.borderRadius,
          focus: getComputedStyle(n).outlineWidth,
        };
      });
      assert.deepEqual(popup, {
        open: true,
        appearance: 'base-select',
        background: paper,
        radius: '10px',
        focus: '1px',
      });
      await page.keyboard.press('Escape');
      await dialog.waitFor();
      assert.equal(await field.evaluate((n) => n.matches(':open')), false);
    }
    await dialog.getByRole('button', { name: '关闭任务详情' }).click();
  }
});
test('local groups show tasks together and a group add keeps its target and draft across handoff', async (t) => {
  const page = await fixture(t);
  const headers = page.locator('[data-board-entry]');
  assert.deepEqual(await headers.evaluateAll((nodes) => nodes.map((n) => n.dataset.boardEntry)), [
    'todo',
    'doing',
    'custom',
  ]);
  assert.equal(await page.locator('[data-list-task]').count(), 3);
  const todo = page.locator('[data-board-entry=todo]');
  await todo.press('Enter');
  assert.equal(await todo.getAttribute('aria-expanded'), 'false');
  assert.equal(await page.locator('[data-list-task=a]').isVisible(), false);
  const add = page.getByRole('button', { name: '添加待办：自定义分组', exact: true });
  await add.click();
  const input = page.getByRole('textbox', { name: '添加待办', exact: true });
  await input.fill('交接前未提交草稿');
  await page.evaluate(() => window.remount());
  assert.equal(await todo.getAttribute('aria-expanded'), 'false');
  assert.equal(await input.inputValue(), '交接前未提交草稿');
  await input.press('Enter');
  await page.locator('[data-board-list="custom"] [data-list-task]').waitFor();
  assert.equal(await page.evaluate(() => writes.at(-1).fields.column), 'custom');
  await todo.press('ArrowRight');
  assert.equal(await todo.getAttribute('aria-expanded'), 'true');
  assert.ok(await page.locator('[data-list-task=a]').isVisible());
  assert.ok(await page.locator('[data-board-list="custom"] [data-list-task]').isVisible());
});
test('a mounted checklist applies the host zoom once after moving into a zoomed sidebar', async (t) => {
  const page = await fixture(t);
  await page.evaluate(() => {
    state.appearance.typography = {
      fontFamily: 'system-ui',
      fontSize: 16,
      fontWeight: '400',
      lineHeight: 24,
      letterSpacing: 'normal',
      titleFamily: 'system-ui',
      titleSize: 16,
      titleWeight: '600',
      zoom: 1.3,
    };
    state.appearance.typographyPreferences = { mode: 'follow', source: 'body', scale: 100 };
    window.remount();
  });
  const waitForFont = (size) =>
    page.waitForFunction(
      (expected) => {
        const feature = document
          .querySelector('#mount')
          ?.shadowRoot?.querySelector('.feature-view');
        if (!feature) return false;
        const style = getComputedStyle(feature.querySelector('.task-list-title') || feature);
        return (
          style.fontSize === expected &&
          style.getPropertyValue('--csw-chrome-font').trim() === expected
        );
      },
      size,
      { timeout: 2000 },
    );
  await waitForFont('20.8px');
  await page.evaluate(() => {
    const pane = document.querySelector('main.csw-workbench-pane');
    const parent = document.createElement('div');
    parent.style.zoom = '1.3';
    pane.before(parent);
    parent.append(pane);
  });
  await waitForFont('16px');
  await page.evaluate(() => {
    const pane = document.querySelector('main.csw-workbench-pane');
    pane.parentElement.style.zoom = '1';
  });
  await waitForFont('20.8px');
});

test('a hidden board pauses passive reads and picks up background changes when reopened', async (t) => {
  const page = await fixture(t, 'reduce', { controlledClock: true });
  const main = page.locator('main.csw-workbench');
  const visibleReads = await page.evaluate(() => window.boardReads);
  await page.clock.runFor(3000);
  assert.ok((await page.evaluate(() => window.boardReads)) > visibleReads);
  await main.evaluate((node) => {
    node.hidden = true;
    node.style.display = 'none';
  });
  const before = await page.evaluate(() => window.boardReads);
  await page.clock.runFor(6000);
  assert.equal(await page.evaluate(() => window.boardReads), before);
  await page.evaluate(() => {
    state.store.tasks[0].fields.title = '后台修订';
    state.store.revision++;
  });
  await main.evaluate((node) => {
    node.hidden = false;
    node.style.display = 'flex';
  });
  await page.getByRole('button', { name: '后台修订' }).waitFor();
});

test('task creation stays locked until the saved revision has returned', async (t) => {
  const page = await fixture(t);
  await page.locator('.board-list-add').first().click();
  const input = page.getByRole('textbox', { name: '添加待办', exact: true });
  await input.fill('等待最新版本');
  for (const signal of ['native', 'legacy', 'composition']) {
    if (signal === 'composition') await input.dispatchEvent('compositionstart', { data: '候选' });
    const prevented = await input.evaluate((node, signal) => {
      const event = new KeyboardEvent('keydown', {
        key: 'Enter',
        bubbles: true,
        cancelable: true,
        isComposing: signal === 'native',
        keyCode: signal === 'legacy' ? 229 : 13,
      });
      node.dispatchEvent(event);
      if (signal === 'composition') node.form.requestSubmit();
      return event.defaultPrevented;
    }, signal);
    assert.equal(prevented, true, signal);
    assert.equal(await page.evaluate(() => writes.length), 0, signal);
    assert.equal(await input.inputValue(), '等待最新版本', signal);
    if (signal === 'composition') await input.dispatchEvent('compositionend', { data: '候选' });
  }
  await page.evaluate(() => {
    window.holdBoardRead = true;
  });
  await input.press('Enter');
  await page.waitForFunction(() => typeof window.releaseBoardRead === 'function');
  assert.ok(await input.isDisabled(), 'a second creation cannot reuse the old revision');
  await page.evaluate(() => {
    window.holdBoardRead = false;
    window.releaseBoardRead();
  });
  await page.getByRole('button', { name: '等待最新版本' }).waitFor();
  assert.equal(await page.evaluate(() => writes.filter((w) => w.op === 'create').length), 1);
});

test('completion waits for saving, hides with motion, and icon recovery preserves the original task', async (t) => {
  const page = await fixture(t, 'no-preference');
  const before = await page.evaluate(() =>
    structuredClone(state.store.tasks.find((t) => t.id === 'b')),
  );
  await page.evaluate(() => (window.waitSave = true));
  await page.getByRole('checkbox', { name: '完成任务：确认 Palboo 更新', exact: true }).click();
  await page.waitForFunction(() => typeof window.releaseSave === 'function');
  const checkedRow = page.locator('[data-list-task="b"][data-completing]');
  await checkedRow.waitFor();
  assert.equal(await checkedRow.getByRole('checkbox').getAttribute('aria-checked'), 'true');
  const strike = checkedRow.locator('.task-list-title span');
  assert.equal(
    await strike.evaluate((span) => getComputedStyle(span).animationName),
    'task-strike',
  );
  await page.waitForFunction(() => {
    const root = document.querySelector('.csw-feature-content > div').shadowRoot;
    const span = root.querySelector('[data-completing] > .task-list-row .task-list-title span');
    return span && getComputedStyle(span).backgroundSize === '100% 1.5px';
  });
  assert.equal(await page.locator('.task-list-delete').count(), 0);
  assert.ok(
    (
      await page
        .locator('.task-list-title')
        .evaluateAll((titles) => titles.map((title) => getComputedStyle(title).opacity))
    ).every((opacity) => opacity === '1'),
  );
  assert.equal(await page.evaluate(() => writes[0].op), 'update');
  assert.equal(
    await page.getByRole('button', { name: '查看已完成', exact: true }).isDisabled(),
    true,
  );
  await page.evaluate(() => {
    window.waitSave = false;
    window.releaseSave();
  });
  await page.locator('[data-list-task="b"]').waitFor({ state: 'detached' });
  await page.getByRole('button', { name: '查看已完成', exact: true }).click();
  await page.getByRole('checkbox', { name: '恢复任务：确认 Palboo 更新', exact: true }).waitFor();
  await page.getByRole('checkbox', { name: '恢复任务：确认 Palboo 更新', exact: true }).click();
  await page.locator('[data-list-task="b"]').waitFor({ state: 'detached' });
  assert.deepEqual(await page.evaluate(() => state.store.tasks.find((t) => t.id === 'b')), before);
  await page.getByRole('checkbox', { name: '恢复任务：历史归档记录', exact: true }).click();
  await page.locator('[data-list-task="e"]').waitFor({ state: 'detached' });
  assert.equal(
    await page.evaluate(() => state.store.tasks.find((t) => t.id === 'e').archived),
    false,
  );
  await page.getByRole('button', { name: '返回待办', exact: true }).click();
  await page.evaluate(() => (window.failSave = true));
  await page.getByRole('checkbox', { name: '完成任务：回复设计反馈', exact: true }).click();
  await page
    .getByRole('alert')
    .filter({ hasText: '本机写入结果未确认，请核对清单。' })
    .first()
    .waitFor();
  assert.equal(
    await page.getByRole('alert').filter({ hasText: '本机写入结果未确认，请核对清单。' }).count(),
    1,
  );
  await page.locator('[data-list-task="c"]:not([data-completing])').waitFor();
  assert.equal(
    await page
      .getByRole('checkbox', { name: '完成任务：回复设计反馈', exact: true })
      .getAttribute('aria-checked'),
    'false',
  );
  assert.equal(await page.evaluate(() => state.store.tasks.length), 5);
  assert.ok(await page.evaluate(() => writes.every((w) => w.op !== 'remove')));
});
test('list stays flat, aligned and keyboard accessible in narrow and short actual shells', async (t) => {
  const page = await fixture(t);
  const measurements = [];
  await page.locator('.board-list-add').first().click();
  for (const language of ['zh-CN', 'en']) {
    await page.evaluate((language) => window.language(language), language);
    for (const width of [240, 380]) {
      await page
        .locator('main.csw-workbench-pane')
        .evaluate((n, width) => (n.style.width = width + 'px'), width);
      const add = page.locator('.task-list-add input');
      await add.focus();
      const layout = await add.evaluate((input) => {
        const root = input.closest('.board-app'),
          title = root.querySelector('.task-list-title');
        const s = getComputedStyle(input),
          form = getComputedStyle(input.parentElement);
        return {
          aligned:
            Math.abs(input.getBoundingClientRect().left - title.getBoundingClientRect().left) < 1,
          focused: input.getRootNode().activeElement === input && input.matches(':focus-visible'),
          outline: s.outlineStyle,
          shadow: s.boxShadow,
          inputLeft: input.getBoundingClientRect().left,
          titleLeft: title.getBoundingClientRect().left,
          formShadow: form.boxShadow,
          background: s.backgroundColor,
          overflow: root.scrollWidth > root.clientWidth,
          hit: root.querySelector('.task-list-toggle').getBoundingClientRect().width,
        };
      });
      assert.equal(layout.aligned, true, JSON.stringify(layout));
      assert.equal(layout.focused, true);
      assert.equal(layout.outline, 'none');
      assert.equal(layout.shadow, 'none');
      assert.equal(layout.formShadow, 'none');
      assert.equal(layout.background, 'rgba(0, 0, 0, 0)');
      assert.equal(layout.overflow, false);
      assert.ok(layout.hit >= 28);
      measurements.push(layout);
    }
  }
  await page.getByRole('checkbox').first().focus();
  await page.keyboard.press('Space');
  await page.locator('[data-list-task="a"]').waitFor({ state: 'detached' });
  assert.equal(
    await page
      .getByRole('checkbox')
      .first()
      .evaluate((n) => n.getRootNode().activeElement === n),
    true,
  );
  const input = page.getByRole('textbox', { name: 'Add a task', exact: true });
  await page.locator('.board-list-add').first().click();
  await input.fill('Keyboard task');
  await input.press('Enter');
  await page.getByRole('button', { name: 'Keyboard task', exact: true }).waitFor();
  assert.equal(await input.count(), 0);
  mkdirSync('target/reports/board-list', { recursive: true });
  await page
    .locator('main.csw-workbench-pane')
    .screenshot({ path: 'target/reports/board-list/list.png' });
});

test('edge outline uses natural content size', async (t) => {
  const page = await fixture(t);
  await page.evaluate(() => {
    window.placement = 'edge';
    window.remount();
  });
  await page.locator('[data-view-mode=list]').waitFor();
  const list = await page.evaluate(() => window.measure());
  assert.ok(list.width < 920 && list.height < 620, JSON.stringify(list));
});

test('search and task entry open only after an explicit icon action and retain their own handoff state', async (t) => {
  const page = await fixture(t);
  const addIcon = page.locator('.board-list-add').first();
  await page.mouse.move(1000, 700);
  assert.equal(await addIcon.evaluate((n) => getComputedStyle(n).opacity), '0');
  await page.locator('.board-list-heading').first().hover();
  assert.equal(await addIcon.evaluate((n) => getComputedStyle(n).opacity), '1');
  await page.mouse.move(1000, 700);
  await page.locator('.board-list-name').first().press('Tab');
  assert.ok(await addIcon.evaluate((n) => n.matches(':focus-visible')));
  assert.equal(await addIcon.evaluate((n) => getComputedStyle(n).opacity), '1');
  assert.equal(await page.locator('.board-search,.task-list-add').count(), 0);
  await page.evaluate(() => {
    window.remount({
      board: {
        search: 'obsolete query',
        quickAdd: { column: 'todo', title: '' },
        stage: 'todo',
        tab: 'board',
      },
    });
  });
  await page.locator('[data-list-task="a"]').waitFor();
  assert.equal(await page.locator('.board-search').count(), 0);
  assert.equal(
    await page.locator('.task-list-add').count(),
    0,
    'an old empty draft is not an explicit add action',
  );
  assert.equal(
    await page.locator('[data-list-task]').count(),
    3,
    'an old hidden query does not filter tasks',
  );
  const firstRow = await page.locator('[data-list-task="a"]').boundingBox();
  await page.getByRole('button', { name: '搜索任务', exact: true }).click();
  const search = page.getByRole('searchbox', { name: '搜索任务', exact: true });
  await search.fill('');
  assert.equal(await page.locator('#actions .board-search-control').count(), 1);
  assert.equal(await page.locator('.board-search-row').count(), 0);
  assert.ok(
    Math.abs((await page.locator('[data-list-task="a"]').boundingBox()).y - firstRow.y) < 1,
  );
  await search.fill('Palboo');
  assert.equal(await page.locator('[data-list-task]').count(), 1);
  const rect = await search.boundingBox();
  assert.ok(rect.height <= 34 && rect.width <= 320, JSON.stringify(rect));
  await page.evaluate(() => window.remount());
  await search.waitFor();
  assert.equal(await search.inputValue(), 'Palboo');
  await search.press('Escape');
  assert.equal(await search.count(), 0);
  assert.equal(await page.locator('[data-list-task]').count(), 3);
  assert.equal(
    await page
      .getByRole('button', { name: '搜索任务', exact: true })
      .evaluate((n) => document.activeElement === n),
    true,
  );
  await page.locator('.board-list-add').first().click();
  const add = page.getByRole('textbox', { name: '添加待办', exact: true });
  await add.fill('仅是待办草稿');
  await page.evaluate(() => window.remount());
  await add.waitFor();
  assert.equal(await add.inputValue(), '仅是待办草稿');
  await add.press('Escape');
  assert.equal(await add.count(), 0);
  assert.equal(await page.evaluate(() => writes.length), 0);
});

test('task icons toggle, exclude each other and preserve hidden drafts on every surface', async (t) => {
  const page = await fixture(t);
  const addButton = page.locator('.board-list-add').first();
  const add = page.getByRole('textbox', { name: '添加待办', exact: true });
  const searchButton = page.getByRole('button', { name: '搜索任务', exact: true });
  const search = page.getByRole('searchbox', { name: '搜索任务', exact: true });
  for (const placement of ['sidebar', 'desktop', 'edge']) {
    await page.evaluate((placement) => {
      window.placement = placement;
      window.remount({});
    }, placement);
    await addButton.click();
    assert.equal(await addButton.getAttribute('aria-expanded'), 'true');
    await addButton.click();
    assert.equal(await add.count(), 0, 'the same mouse click must not reopen an empty add input');
    assert.equal(await addButton.getAttribute('aria-expanded'), 'false');
    await addButton.click();
    await add.fill('保留未提交的待办');
    await searchButton.click();
    assert.equal(await add.count(), 0);
    assert.equal(await search.count(), 1);
    await searchButton.click();
    assert.equal(await search.count(), 0, 'the leading search icon is a working toggle');
    await addButton.click();
    assert.equal(await add.inputValue(), '保留未提交的待办');
    await addButton.click();
    assert.equal(await add.count(), 0);
    await page.evaluate(() => window.remount());
    await addButton.click();
    assert.equal(await add.inputValue(), '保留未提交的待办');
    await add.press('Escape');
    await searchButton.click();
    await page.locator('nav button').focus();
    assert.equal(await search.count(), 0, 'an empty search retracts on external blur');
    assert.equal(
      await page.locator('nav button').evaluate((n) => document.activeElement === n),
      true,
    );
    await addButton.click();
    await page.locator('nav button').focus();
    assert.equal(await add.count(), 0, 'an empty add input retracts without stealing focus');
  }
  await page.evaluate(() => {
    window.remount({
      board: {
        searchOpen: true,
        listAdding: true,
        search: '',
        quickAdd: { column: 'todo', title: '旧交接草稿' },
      },
    });
  });
  await search.waitFor();
  assert.equal(
    await add.count(),
    0,
    'old simultaneous disclosure is normalized without discarding the draft',
  );
  await searchButton.click();
  await addButton.click();
  assert.equal(await add.inputValue(), '旧交接草稿');
  assert.equal(await page.evaluate(() => writes.length), 0);
});

test('empty transient fields mark active IME composition as editing', async (t) => {
  const page = await fixture(t);
  for (const [role, label] of [
    ['searchbox', '搜索任务'],
    ['textbox', '添加待办'],
  ]) {
    await (
      label === '添加待办'
        ? page.locator('.board-list-add').first()
        : page.getByRole('button', { name: label, exact: true })
    ).click();
    const input = page.getByRole(role, { name: label, exact: true });
    assert.equal(await input.getAttribute('data-editing'), 'false');
    await input.dispatchEvent('compositionstart', { data: '' });
    assert.equal(await input.getAttribute('data-editing'), 'true');
    await input.dispatchEvent('compositionend', { data: '' });
    assert.equal(await input.getAttribute('data-editing'), 'false');
    await page.locator('nav button').focus();
    assert.equal(await input.count(), 0);
  }
  assert.equal(await page.evaluate(() => writes.length), 0);
});

test('empty results are distinct and task creation has a reachable icon submit action', async (t) => {
  const page = await fixture(t);
  await page.getByRole('button', { name: '搜索任务', exact: true }).click();
  await page.getByRole('searchbox').fill('不存在的结果');
  await page.getByRole('status').filter({ hasText: '没有匹配的任务' }).waitFor();
  await page.getByRole('button', { name: '关闭搜索', exact: true }).click();
  await page.locator('.board-list-add').first().click();
  const save = page.getByRole('button', { name: '保存待办', exact: true });
  const input = page.getByRole('textbox', { name: '添加待办', exact: true });
  assert.equal(await save.count(), 0);
  assert.equal(await page.locator('.task-list-add svg').count(), 0);
  await input.fill('   ');
  assert.equal(await save.count(), 0);
  await input.fill('点击图标保存');
  assert.equal(await save.isEnabled(), true);
  assert.equal(await save.locator('svg[data-icon="check"]').count(), 1);
  await save.click();
  await page.getByRole('button', { name: '点击图标保存', exact: true }).waitFor();
  assert.equal(await page.locator('.task-list-add').count(), 0);
  await page.evaluate(() => {
    state.store.tasks = [];
    window.remount({});
  });
  await page.getByRole('status').filter({ hasText: '暂无待办' }).waitFor();
  await page.getByRole('button', { name: '查看已完成', exact: true }).click();
  await page.getByRole('status').filter({ hasText: '暂无已完成任务' }).waitFor();
  await page.evaluate(() => window.language('en'));
  await page.getByRole('status').filter({ hasText: 'No completed tasks' }).waitFor();
});

test('Palboo-only removal lives in details and restores focus after a successful save', async (t) => {
  const page = await fixture(t);
  const dialog = page.getByRole('dialog');
  const removal = dialog.getByRole('button', { name: '从 Palboo 移除', exact: true });
  const open = (title) => taskMenu(page, title, '任务详情');
  await page.locator('[data-list-task=a]').hover();
  assert.equal(await page.locator('.task-list-delete').count(), 0);
  await open('整理本周笔记');
  await removal.press('Enter');
  await page.locator('[data-list-task="a"]').waitFor({ state: 'detached' });
  assert.equal(
    await page
      .getByRole('checkbox', { name: '完成任务：确认 Palboo 更新' })
      .evaluate((n) => n.getRootNode().activeElement === n),
    true,
  );
  await open('确认 Palboo 更新');
  await page.evaluate(() => (window.failSave = true));
  await removal.press('Enter');
  await dialog.getByRole('alert').filter({ hasText: '本机写入结果未确认，请核对清单。' }).waitFor();
  assert.equal(
    await dialog.getByRole('textbox', { name: '标题', exact: true }).inputValue(),
    '确认 Palboo 更新',
  );
  assert.equal(await removal.isDisabled(), true);
  await page.evaluate(() => (window.failSave = false));
  await dialog.getByRole('button', { name: '已核对，关闭提示' }).click();
  await dialog.getByRole('alert').waitFor({ state: 'hidden' });
  await removal.press('Enter');
  await page.locator('[data-list-task="b"]').waitFor({ state: 'detached' });
  await open('回复设计反馈');
  await removal.press('Enter');
  await page.getByRole('status').filter({ hasText: '暂无待办' }).waitFor();
  assert.ok(
    await page
      .locator('[data-board-entry=todo]')
      .evaluate((n) => n.getRootNode().activeElement === n),
  );
});

test('touch keeps the icon entry reachable without exposing an idle task input', async (t) => {
  const page = await fixture(t, 'reduce', { hasTouch: true });
  const add = page.locator('.board-list-add').first();
  assert.equal(await add.evaluate((n) => getComputedStyle(n).opacity), '1');
  assert.equal(
    await page
      .locator('.board-list-add')
      .first()
      .evaluate((n) => getComputedStyle(n).opacity),
    '1',
  );
  assert.equal(await page.locator('.task-list-subtask-add').count(), 0);
  assert.equal(await page.locator('.task-list-add').count(), 0);
  await add.tap();
  await page.getByRole('textbox', { name: '添加待办', exact: true }).waitFor();
  await add.tap();
  assert.equal(await page.locator('.task-list-add').count(), 0);
  assert.equal(await page.evaluate(() => writes.length), 0);
});

test('one checklist fills narrow and wide embedded, desktop and edge allocations without forcing overflow', async (t) => {
  const page = await fixture(t);
  const results = [];
  await page.evaluate(() => {
    state.store.tasks[0].fields.title =
      '核对跨项目的清单与浮窗布局适配，以及较长的 MyOncode 项目名称';
  });
  for (const placement of ['sidebar', 'desktop', 'edge']) {
    await page.evaluate((placement) => {
      window.placement = placement;
      window.remount();
    }, placement);
    await page.locator('[data-board-list=todo]').waitFor();
    for (const width of [240, 760]) {
      await page
        .locator('main.csw-workbench-pane')
        .evaluate((node, width) => (node.style.width = width + 'px'), width);
      const layout = await page.locator('[data-list-task="a"]').evaluate((node) => {
        const app = node.closest('.board-app'),
          title = node.querySelector('.task-list-title'),
          span = title.querySelector('span');
        return {
          overflow: app.scrollWidth > app.clientWidth,
          lines: span.getClientRects().length,
          titleWidth: title.getBoundingClientRect().width,
        };
      });
      assert.equal(layout.overflow, false, JSON.stringify({ placement, width, layout }));
      if (width === 760)
        assert.equal(layout.lines, 1, JSON.stringify({ placement, width, layout }));
      const beforeSearchY = (await page.locator('[data-list-task="a"]').boundingBox()).y;
      await page.getByRole('button', { name: '搜索任务', exact: true }).click();
      const search = page.getByRole('searchbox', { name: '搜索任务', exact: true });
      const searchLayout = await search.evaluate((input) => {
        const root = document.querySelector('main.csw-workbench-pane').getBoundingClientRect();
        const form = input.closest('form').getBoundingClientRect(),
          css = getComputedStyle(input);
        return {
          right: form.right,
          limit: root.right,
          outline: css.outlineStyle,
          topBorder: css.borderTopWidth,
          height: input.getBoundingClientRect().height,
        };
      });
      assert.ok(
        searchLayout.right <= searchLayout.limit + 1,
        JSON.stringify({ placement, width, searchLayout }),
      );
      assert.equal(searchLayout.outline, 'none');
      assert.equal(searchLayout.topBorder, '0px');
      assert.ok(
        Math.abs((await page.locator('[data-list-task="a"]').boundingBox()).y - beforeSearchY) < 1,
      );
      if (placement === 'edge') {
        mkdirSync('target/reports/edge-interaction', { recursive: true });
        await page
          .locator('main.csw-workbench-pane')
          .screenshot({ path: `target/reports/edge-interaction/search-${width}.png` });
      }
      await page.getByRole('button', { name: '关闭搜索', exact: true }).click();
      results.push({ placement, allocationWidth: width, ...layout });
    }
  }
  const natural = await page.evaluate(() => window.measure());
  assert.ok(natural.width > 456 && natural.width <= 976, JSON.stringify(natural));
  mkdirSync('target/reports/board-list', { recursive: true });
  await page
    .locator('main.csw-workbench-pane')
    .screenshot({ path: 'target/reports/board-list/wide.png' });
  await page.evaluate(() => {
    state.store.tasks[0].fields.title = '极长标题'.repeat(100);
    window.remount();
  });
  await page.locator('[data-list-task="a"]').waitFor();
  assert.equal((await page.evaluate(() => window.measure())).width, 976);
  mkdirSync('target/reports/board-list', { recursive: true });
  const { writeFileSync } = await import('node:fs');
  writeFileSync(
    'target/reports/board-list/surface-layout.json',
    JSON.stringify({ results, natural }, null, 2),
  );
});

test('search focus survives last-result removal and user movement during a delayed save', async (t) => {
  const page = await fixture(t);
  await page.getByRole('button', { name: '搜索任务', exact: true }).click();
  const search = page.getByRole('searchbox');
  await search.fill('Palboo');
  const toggle = page.getByRole('checkbox').first();
  await toggle.focus();
  await toggle.press('Space');
  await page.locator('[data-list-task="b"]').waitFor({ state: 'detached' });
  assert.equal(await search.evaluate((n) => document.activeElement === n), true);
  await search.press('Escape');
  await page.evaluate(() => (window.waitSave = true));
  await page.getByRole('checkbox').first().focus();
  await page.keyboard.press('Space');
  await page.waitForFunction(() => typeof window.releaseSave === 'function');
  await page.getByRole('button', { name: '搜索任务', exact: true }).click();
  await search.fill('回复');
  await page.evaluate(() => {
    window.waitSave = false;
    window.releaseSave();
  });
  await page.locator('[data-list-task="a"]').waitFor({ state: 'detached' });
  assert.equal(await search.evaluate((n) => document.activeElement === n), true);
  assert.equal(await search.inputValue(), '回复');
});

test('history empty state remains visible while an add draft is retained', async (t) => {
  const page = await fixture(t);
  await page.evaluate(() => {
    state.store.tasks = state.store.tasks.filter((t) => !t.fields.completed && !t.archived);
    window.remount({});
  });
  await page.locator('.board-list-add').first().click();
  await page.getByRole('textbox', { name: '添加待办', exact: true }).fill('保留草稿');
  await page.getByRole('button', { name: '查看已完成', exact: true }).click();
  await page.getByRole('status').filter({ hasText: '暂无已完成任务' }).waitFor();
  await page.getByRole('button', { name: '返回待办', exact: true }).click();
  assert.equal(
    await page.getByRole('textbox', { name: '添加待办', exact: true }).inputValue(),
    '保留草稿',
  );
});

test('short surface panes scroll the checklist to its last task without scrolling the host', async (t) => {
  const page = await fixture(t);
  for (const placement of ['sidebar', 'desktop', 'edge']) {
    for (const count of [1, 40]) {
      await page.evaluate(
        ({ placement, count }) => {
          const template = state.store.tasks[0];
          state.store.tasks = Array.from({ length: count }, (_, i) => ({
            ...template,
            id: 'row-' + i,
            fields: { ...template.fields, title: '行 ' + i, column: 'todo' },
          }));
          state.store.columns = [{ id: 'todo', title: '待办' }];
          window.placement = placement;
          window.remount();
        },
        { placement, count },
      );
      const last = page.locator(`[data-list-task="row-${count - 1}"] .task-list-title`);
      await last.waitFor();
      const list = page.locator('.task-list');
      for (const height of [180, 320]) {
        const pane = page.locator('main.csw-workbench-pane');
        await pane.evaluate((n, h) => {
          n.style.height = h + 'px';
        }, height);
        await list.evaluate((n) => {
          n.scrollTop = 0;
        });
        const scrollable = await list.evaluate((n) => n.scrollHeight > n.clientHeight);
        const input = JSON.stringify({ placement, count, height });
        assert.equal(scrollable, count > 1, input);
        await page.waitForFunction(
          ({ n, scrollable }) => n.hasAttribute('data-more-below') === scrollable,
          { n: await list.elementHandle(), scrollable },
        );
        const hostY = await page.evaluate(() => scrollY);
        if (scrollable) {
          const box = await list.boundingBox();
          await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
          await page.mouse.wheel(0, 8000);
          await page.waitForFunction(
            (n) => n.scrollTop + n.clientHeight >= n.scrollHeight - 1,
            await list.elementHandle(),
            { timeout: 5000 },
          );
        }
        await page.waitForFunction(
          ({ n, scrollable }) =>
            !n.hasAttribute('data-more-below') && n.hasAttribute('data-more-above') === scrollable,
          { n: await list.elementHandle(), scrollable },
        );
        const inside = await last.evaluate((n) => {
          const r = n.getBoundingClientRect(),
            x = r.left + r.width / 2,
            y = r.top + r.height / 2;
          return (
            n.contains(n.getRootNode().elementFromPoint(x, y)) &&
            document.elementFromPoint(x, y) === n.getRootNode().host
          );
        });
        assert.ok(inside, input);
        assert.equal(await page.evaluate(() => scrollY), hostY, input);
      }
    }
  }
});

test('task detail actions stay visible while the short drawer body scrolls', async (t) => {
  const page = await fixture(t);
  await page.setViewportSize({ width: 380, height: 350 });
  await taskMenu(page, '整理本周笔记', '任务详情');
  const dialog = page.getByRole('dialog');
  const save = dialog.getByRole('button', { name: '保存', exact: true });
  for (const [width, height] of [
    [380, 350],
    [320, 300],
  ]) {
    await page.setViewportSize({ width, height });
    const positions = [];
    for (const fraction of [0, 0.5, 1]) {
      const offset = await dialog.locator('.task-details-fields').evaluate((n, fraction) => {
        n.scrollTop = (n.scrollHeight - n.clientHeight) * fraction;
        return n.scrollTop;
      }, fraction);
      positions.push(offset);
      const rect = await save.boundingBox();
      assert.ok(
        rect.y >= 0 && rect.y + rect.height <= height,
        JSON.stringify({ width, height, rect }),
      );
      assert.equal(await save.isVisible(), true);
    }
    assert.ok(
      positions[0] < positions[1] && positions[1] < positions[2],
      JSON.stringify(positions),
    );
  }
  assert.equal(await page.evaluate(() => writes.length), 0);
});

test('subtask collapse waits for the saved state and survives failure and remount', async (t) => {
  const page = await fixture(t);
  await page.evaluate(() => {
    const child = structuredClone(state.store.tasks[0]);
    child.id = 'child';
    child.fields.parentId = 'a';
    state.store.tasks.push(child);
    window.remount();
    window.waitSave = true;
  });
  const toggle = page.locator('[data-list-task="a"] .task-list-subtasks-toggle');
  const child = page.locator('[data-list-task="child"]');
  await toggle.click();
  await page.waitForFunction(() => typeof window.releaseSave === 'function');
  assert.ok(await toggle.isDisabled());
  assert.equal(await toggle.getAttribute('aria-expanded'), 'true');
  assert.ok(await child.isVisible());
  await page.evaluate(() => {
    window.waitSave = false;
    window.releaseSave();
  });
  await child.waitFor({ state: 'detached' });
  await page.evaluate(() => {
    window.failSave = true;
    window.remount();
  });
  await toggle.click();
  await page.getByRole('alert').filter({ hasText: '本机写入结果未确认，请核对清单。' }).waitFor();
  assert.equal(await toggle.getAttribute('aria-expanded'), 'false');
  assert.deepEqual(await page.evaluate(() => state.store.collapsedTasks), ['a']);
  await page.evaluate(() => {
    window.failSave = false;
    delete state.store.collapsedTasks;
    window.remount();
  });
  await child.waitFor();
  await toggle.click();
  await child.waitFor({ state: 'detached' });
  assert.equal(await page.evaluate(() => writes.length), 2);
});
test('inline lists support subtask creation, Tab/Shift+Tab and moving a task between categories', async (t) => {
  const page = await fixture(t);
  // The new root follows the previous root on Tab.
  await page.evaluate(() => {
    state.store.tasks = state.store.tasks.filter((task) => !['b', 'c'].includes(task.id));
    window.remount();
  });
  await page.locator('.board-list-add').first().click();
  const catInput = page.getByRole('textbox', { name: '添加待办', exact: true });
  await catInput.fill('同组第二个根任务');
  await catInput.press('Enter');
  const secondRootBtn = page.getByRole('button', {
    name: '同组第二个根任务',
    exact: true,
  });
  await secondRootBtn.waitFor();

  // Tab on second root task indents it into Level 3 under `整理本周笔记` and preserves focus.
  await secondRootBtn.focus();
  await page.keyboard.press('Tab');
  await page.locator('[data-list-task="a"] .task-list-subtasks [data-level="3"]').waitFor();
  assert.equal(
    await page
      .locator('[data-list-task="a"] .task-list-subtasks [data-level="3"] .task-list-title')
      .evaluate((n) => n.getRootNode().activeElement === n),
    true,
  );

  // Verify subtask indentation geometry and left 1px guide line.
  const subStyle = await page.locator('[data-list-task="a"] .task-list-subtasks').evaluate((el) => {
    const s = getComputedStyle(el);
    return { paddingLeft: s.paddingLeft, borderLeftWidth: s.borderLeftWidth };
  });
  assert.equal(subStyle.paddingLeft, '22px');
  assert.equal(subStyle.borderLeftWidth, '1px');

  // Trying to indent `整理本周笔记` (which has children) under nothing/sibling cannot exceed 3 levels.
  const firstRootBtn = page.getByRole('button', { name: '整理本周笔记', exact: true });
  await firstRootBtn.focus();
  await page.keyboard.press('Tab');
  assert.equal(await page.locator('[data-list-task="a"]').getAttribute('data-level'), '2');

  // Collapse Level 2 task's subtasks and re-expand them.
  const subToggle = page.getByRole('button', { name: '收起子任务：整理本周笔记', exact: true });
  await subToggle.click();
  await page.locator('[data-list-task="a"] .task-list-subtasks').waitFor({ state: 'detached' });
  await page.getByRole('button', { name: '展开子任务：整理本周笔记', exact: true }).click();
  await page.locator('[data-list-task="a"] .task-list-subtasks').waitFor();

  // Add a child from the parent task menu.
  await taskMenu(page, '整理本周笔记', '添加子任务');
  const subInput = page.getByRole('textbox', { name: '添加子任务', exact: true });
  await subInput.fill('直接添加的子任务');
  await subInput.press('Enter');
  await page.getByRole('button', { name: '直接添加的子任务', exact: true }).waitFor();
  assert.equal(
    await page.locator('[data-list-task="a"] .task-list-subtasks [data-level="3"]').count(),
    2,
  );

  // Shift+Tab outdents a Level 3 subtask back to Level 2.
  const directSubBtn = page.getByRole('button', {
    name: '直接添加的子任务',
    exact: true,
  });
  await directSubBtn.focus();
  await page.keyboard.press('Shift+Tab');
  await page.waitForFunction(() => {
    const root = document.querySelector('.csw-feature-content > div').shadowRoot;
    return (
      root.querySelectorAll('[data-list-task="a"] .task-list-subtasks [data-level="3"]').length ===
      1
    );
  });
  assert.equal(await directSubBtn.evaluate((n) => n.getRootNode().activeElement === n), true);

  // Moving a remaining subtask to another category in TaskDetails clears parentId and places it in target category.
  await taskMenu(page, '同组第二个根任务', '任务详情');
  const dialog = page.getByRole('dialog');
  await dialog.getByLabel('分组', { exact: true }).selectOption('doing');
  await dialog.getByRole('button', { name: '保存', exact: true }).click();
  await dialog.waitFor({ state: 'hidden' });
  assert.equal(await page.locator('[data-list-task="a"] .task-list-subtasks').count(), 0);
  await page.getByRole('button', { name: '同组第二个根任务', exact: true }).waitFor();
  const ops = await page.evaluate(() => writes.map((w) => w.op));
  assert.ok(ops.includes('collapse'));
});

async function selectGroup(page, label) {
  await page.locator('.board-group-trigger').click();
  await page.getByRole('menuitemradio', { name: label, exact: true }).click();
}
async function appleFixture(t, { all = true } = {}) {
  const page = await fixture(t);
  await page.evaluate(() => {
    const store = state.store;
    store.bindings = { calendarId: 'default', allLists: true };
    const list = (id, title, group, writable = true, sections = []) => ({
      id,
      title,
      group,
      writable,
      source: 'account-a',
      sourceTitle: 'iCloud',
      groupId: group && 'group-' + group,
      sections,
    });
    store.appleLists = [
      list('default', '任务收件箱', 'Project'),
      list('errands', '待采购', '日常', true, [
        { id: 'next', title: '本周' },
        { id: 'empty-section', title: '空分区' },
      ]),
      list('empty', '空列表', '日常', true, [{ id: 'next', title: '同名分区 ID' }]),
      list('shared', '共享只读', null, false),
      list('elsewhere', '其他列表', null),
    ];
    store.appleCatalogAccounts = [
      {
        name: 'iCloud',
        listIds: store.appleLists.map((calendar) => calendar.id),
        groups: [
          { id: 'group-Project', name: 'Project' },
          { id: 'group-日常', name: '日常' },
        ],
      },
    ];
    const attach = (task, calendarId, readOnly = false) => {
      task.remote = {
        id: 'remote-' + task.id,
        calendarId,
        readOnly,
        fields: structuredClone(task.fields),
        recurring: false,
      };
    };
    const [, b, c, d, e] = store.tasks;
    attach(b, 'errands');
    attach(c, 'shared');
    attach(d, 'errands');
    attach(e, 'default', true);
    store.appleSections = { 'remote-b': 'next', 'remote-c': 'next', 'remote-d': 'next' };
    store.appleSectionsFresh = true;
    ++store.revision;
    window.remount();
    window.dispatchEvent(new Event('focus'));
  });
  const selector = page.getByRole('button', { name: /^切换群组 · / });
  await selector.waitFor();
  assert.equal(await selector.locator(':scope > span').first().textContent(), 'Project');
  if (all) await selectGroup(page, '全部');
  return page;
}

test('unavailable Apple lists share one visible heading and retain each task’s recovery identity', async (t) => {
  const page = await appleFixture(t);
  await page.evaluate(() => {
    const store = state.store;
    const template = store.tasks.find((task) => task.id === 'b');
    store.tasks = ['x', 'x', 'y', 'y', 'z'].map((list, index) => {
      const task = structuredClone(template);
      task.id = 'retained-' + index;
      task.fields.title = '合成记录 ' + index;
      task.fields.completed = index > 0;
      task.remoteMissing = true;
      task.remote.id = 'remote-' + task.id;
      task.remote.calendarId = list;
      return task;
    });
    ++store.revision;
    window.remount();
  });
  const heading = page.getByRole('button', { name: '原列表暂缺的任务', exact: true });
  const group = page.getByRole('region', { name: '原列表暂缺的任务', exact: true });
  const members = () =>
    group
      .locator('[data-list-task]')
      .evaluateAll((nodes) =>
        nodes.map((node) => [
          node.dataset.listTask,
          node.closest('[data-board-list]').dataset.boardList,
        ]),
      );
  await heading.waitFor();
  assert.equal(await heading.count(), 1);
  assert.deepEqual(await members(), [['retained-0', 'x']]);
  assert.equal(await group.locator('[data-board-list]').count(), 1);
  assert.equal(await group.locator('.board-list-add').count(), 0);
  await group.locator('summary').click();
  const restore = group.getByRole('button', { name: '创建新提醒并恢复同步' });
  page.once('dialog', (dialog) => dialog.dismiss());
  await restore.click();
  assert.deepEqual(await page.evaluate(() => writes), []);
  // Capture the real recovery command on the isolated failing transport, preserving all five rows.
  await page.evaluate(() => (window.failSave = true));
  page.once('dialog', (dialog) => dialog.accept());
  await restore.click();
  await page
    .getByRole('alert')
    .filter({ hasText: 'Apple 操作结果未确认，请先在 Apple 提醒事项中核对。' })
    .waitFor();
  const { sent, original } = await page.evaluate(() => ({
    sent: writes.at(-1),
    original: state.store.tasks[0],
  }));
  assert.equal(sent.op, 'restore');
  assert.equal(sent.confirmNew, true);
  assert.equal(sent.id, original.id);
  assert.deepEqual(sent.expectedTask, original);

  await page.getByRole('button', { name: '查看已完成' }).click();
  assert.equal(await heading.count(), 1);
  assert.deepEqual(await members(), [
    ['retained-1', 'x'],
    ['retained-2', 'y'],
    ['retained-3', 'y'],
    ['retained-4', 'z'],
  ]);
  await heading.click();
  assert.ok(!(await group.locator('[data-list-task]').first().isVisible()));
  await heading.press('ArrowRight');
  assert.ok(await group.locator('[data-list-task]').first().isVisible());
  await page.getByRole('button', { name: '返回待办' }).click();
  await page.evaluate(() => {
    state.store.appleLists.push({ id: 'x', title: '找回的列表', writable: true });
    ++state.store.revision;
    window.dispatchEvent(new Event('focus'));
  });
  await page.getByRole('button', { name: '找回的列表', exact: true }).waitFor();
  assert.equal(await heading.count(), 0);
  assert.ok(await page.locator('[data-board-list=x] [data-list-task=retained-0]').isVisible());
});

test('an empty Apple catalog keeps the writable default separate from unavailable calendars', async (t) => {
  const page = await appleFixture(t);
  await page.evaluate(() => {
    state.store.appleLists = [];
    state.store.tasks.find((task) => task.id === 'c').remote.readOnly = false;
    ++state.store.revision;
    window.remount();
  });
  await page.getByRole('button', { name: '默认列表', exact: true }).waitFor();
  const group = page.getByRole('region', { name: '原列表暂缺的任务', exact: true });
  assert.ok(await group.locator('[data-board-list=errands] [data-list-task=b]').isVisible());
  assert.equal(await group.locator('.board-list-add').count(), 0);
  // Tab on the next calendar's first task must not indent it under a different calendar.
  await group.locator('[data-list-task=c] .task-list-title').press('Tab');
  assert.deepEqual(await page.evaluate(() => writes), []);
  await page.getByRole('button', { name: '添加待办：默认列表' }).click();
  const input = page.getByRole('textbox', { name: '添加待办', exact: true });
  await input.fill('合成默认任务');
  await input.press('Enter');
  await page
    .locator('[data-board-list=default]')
    .getByText('合成默认任务', { exact: true })
    .waitFor();
  assert.equal(await page.evaluate(() => writes.at(-1).fields.calendarId), 'default');
});

test('Apple lists indent each level and keep peers aligned in one scroll area', async (t) => {
  const page = await appleFixture(t);
  const group = (title) => page.getByRole('button', { name: title, exact: true });
  const dir = page.locator('.task-list');
  assert.deepEqual(
    await dir
      .locator('[data-board-entry]')
      .evaluateAll((ns) => ns.map((n) => n.dataset.boardEntry)),
    ['default', 'errands', 'shared'],
  );
  assert.equal(await page.locator('[data-list-task]:visible').count(), 3);
  mkdirSync('target/reports/board-list', { recursive: true });
  await group('日常').press('ArrowLeft');
  assert.equal(await dir.locator('[data-board-entry=errands]').isVisible(), false);
  assert.equal(await dir.locator('[data-board-entry=default]').isVisible(), true);
  await group('日常').press('ArrowRight');
  const bucket = page.getByRole('region', { name: '本周', exact: true });
  const x = async (locator) => (await locator.boundingBox()).x;
  const heading = (id) => page.locator(`[data-board-list=${id}] .board-list-name`);
  for (const width of [240, 380]) {
    await page.locator('.csw-workbench-pane').evaluate((n, w) => (n.style.width = w + 'px'), width);
    const groupText = await x(group('日常').locator('.task-group-title'));
    const listText = await x(heading('errands'));
    const sectionText = await x(bucket.locator('.task-group-title'));
    const taskText = await x(bucket.locator('.task-list-title'));
    assert.equal(await x(heading('shared')), groupText);
    const textOffset = await heading('default').evaluate((n) => {
      const range = document.createRange();
      range.selectNodeContents(n);
      return range.getBoundingClientRect().left - n.getBoundingClientRect().left;
    });
    assert.ok(Math.abs(textOffset) < 1);
    assert.equal(await x(heading('default')), listText);
    for (const indent of [listText - groupText, sectionText - listText, taskText - sectionText])
      assert.ok(indent >= 10 && indent <= 16, JSON.stringify({ width, indent }));
    assert.ok(await dir.evaluate((n) => n.scrollWidth <= n.clientWidth));
    await page.locator('main.csw-workbench-pane').screenshot({
      path: `target/reports/board-list/inline-apple-${width}.png`,
    });
  }
  const errands = page.locator('[data-board-entry=errands]');
  await errands.click();
  assert.equal(await dir.locator('[data-board-entry=empty]').count(), 0);
  await page.locator('main.csw-workbench-pane').screenshot({
    path: 'target/reports/board-list/inline-apple-folded.png',
  });
  await errands.click();
  await bucket.locator('[data-list-task=b]').waitFor();
  assert.equal(await page.locator('[data-board-list=errands] [data-list-task]').count(), 1);
  const addButton = page.locator('.board-list-add').first();
  await page.getByRole('button', { name: '添加待办：待采购', exact: true }).click();
  const input = page.getByRole('textbox', { name: '添加待办', exact: true });
  assert.equal(await x(input), await x(bucket.locator('.task-group-title')));
  await input.fill('给采购列表的待办');
  await input.press('Enter');
  await page.getByRole('button', { name: '给采购列表的待办' }).waitFor();
  assert.equal(await bucket.getByText('给采购列表的待办').count(), 0);
  await taskMenu(page, '确认 Palboo 更新', '添加子任务');
  const sub = page.getByRole('textbox', { name: '添加子任务', exact: true });
  await sub.fill('采购子任务');
  await sub.press('Enter');
  await bucket.locator('[data-level="3"]').getByText('采购子任务', { exact: true }).waitFor();
  assert.deepEqual(
    await page.evaluate(() =>
      writes.filter((w) => w.op === 'create').map((w) => [w.fields.calendarId, w.fields.parentId]),
    ),
    [
      ['errands', null],
      ['errands', 'b'],
    ],
  );
  await addButton.click();
  await input.fill('默认列表任务');
  await input.press('Enter');
  await page
    .locator('[data-board-list=default]')
    .getByText('默认列表任务', { exact: true })
    .waitFor();
  assert.equal(await page.evaluate(() => writes.at(-1).fields.calendarId), 'default');
});

test('inline group keyboard disclosure and reading position survive handoff', async (t) => {
  const page = await appleFixture(t);
  await page.evaluate(() => {
    const list = state.store.appleLists[1];
    const extra = Array.from({ length: 36 }, (_, i) => ({
      ...list,
      id: 'more-' + i,
      title: '测试项目 ' + i,
    }));
    state.store.appleLists.push(...extra);
    for (const calendar of [...extra, { id: 'elsewhere', title: '其他列表' }]) {
      const item = structuredClone(state.store.tasks[0]);
      item.id = 'item-' + calendar.id;
      item.fields.title = calendar.title;
      item.fields.calendarId = calendar.id;
      state.store.tasks.push(item);
    }
    window.remount({});
  });
  await selectGroup(page, '全部');
  const list = page.locator('.task-list');
  const project = list.getByRole('button', { name: 'Project', exact: true });
  await project.press('ArrowLeft');
  await project.press('End');
  const entry = list.locator('[data-board-entry="elsewhere"]');
  assert.ok(await entry.evaluate((n) => n === n.getRootNode().activeElement));
  await entry.press('Enter');
  assert.equal(await entry.getAttribute('aria-expanded'), 'false');
  const scroll = await list.evaluate((n) => {
    if (n.scrollTop <= 0) return 0;
    n.scrollTop -= 24;
    const position = n.scrollTop;
    window.remount();
    return position;
  });
  assert.ok(scroll > 0);
  await page.waitForFunction(
    (position) =>
      document.querySelector('#mount')?.shadowRoot?.querySelector('.task-list')?.scrollTop ===
      position,
    scroll,
  );
  assert.equal(await list.evaluate((n) => n.scrollTop), scroll);
  assert.equal(await project.getAttribute('aria-expanded'), 'false');
  assert.equal(await entry.getAttribute('aria-expanded'), 'false');
  await entry.press('Home');
  assert.ok(await project.evaluate((n) => n === n.getRootNode().activeElement));
  assert.equal(await page.evaluate(() => writes.length), 0);
});

test('search shows matching tasks across folded groups and completed history restores them inline', async (t) => {
  const page = await appleFixture(t);
  const searchButton = page.getByRole('button', { name: '搜索任务', exact: true });
  const search = page.getByRole('searchbox');
  const daily = page.getByRole('button', { name: '日常', exact: true });
  await daily.click();
  await searchButton.click();
  await search.fill('notes-b');
  assert.deepEqual(
    await page
      .locator('[data-board-entry]')
      .evaluateAll((ns) => ns.map((n) => n.dataset.boardEntry)),
    ['errands'],
  );
  assert.ok(await page.locator('[data-list-task=b]').isVisible());
  await search.fill('Project');
  assert.ok(await page.locator('[data-list-task=a]').isVisible());
  await search.fill('空列表');
  assert.equal(await search.inputValue(), '空列表');
  assert.equal(await page.locator('[data-board-entry=empty]').count(), 1);
  await search.press('Escape');
  assert.equal(await daily.getAttribute('aria-expanded'), 'false');
  await daily.click();
  await page.getByRole('button', { name: '查看已完成', exact: true }).click();
  assert.deepEqual(
    await page
      .locator('[data-board-entry]')
      .evaluateAll((ns) => ns.map((n) => n.dataset.boardEntry)),
    ['default', 'errands'],
  );
  await page.getByRole('checkbox', { name: '恢复任务：合成完成记录' }).click();
  await page.locator('[data-board-entry=errands]').waitFor({ state: 'detached' });
  assert.ok(await page.getByRole('checkbox', { name: '恢复任务：历史归档记录' }).isDisabled());
  await page.getByRole('button', { name: '返回待办', exact: true }).click();
  assert.ok(await page.locator('[data-list-task=d]').isVisible());
});

test('Apple list details keep identity and read-only state; changes of sync scope remove out-of-scope groups', async (t) => {
  const page = await appleFixture(t);
  const shared = page.locator('[data-board-list=shared]');
  assert.ok(await shared.getByRole('checkbox').isDisabled());
  assert.equal(await shared.getByRole('button', { name: '添加待办：共享只读' }).count(), 0);
  await page.locator('[data-list-task=c] .task-list-title').click();
  const dialog = page.getByRole('dialog');
  assert.ok(await dialog.getByLabel('标题', { exact: true }).isDisabled());
  assert.ok(await dialog.getByRole('button', { name: '保存', exact: true }).isDisabled());
  await dialog.getByRole('button', { name: '返回', exact: true }).click();
  await taskMenu(page, '确认 Palboo 更新', '任务详情');
  assert.equal(await dialog.getByLabel('分组', { exact: true }).count(), 0);
  await dialog.getByLabel('备注', { exact: true }).fill('采购备注');
  await dialog.getByRole('button', { name: '保存', exact: true }).click();
  await dialog.waitFor({ state: 'hidden' });
  assert.equal(await page.evaluate(() => writes.at(-1).expectedTask.remote.calendarId), 'errands');
  assert.equal(await page.evaluate(() => writes.at(-1).fields.notes), '采购备注');
  await page.evaluate(() => {
    state.store.appleSectionsFresh = false;
    state.store.revision++;
    window.dispatchEvent(new Event('focus'));
  });
  await page
    .getByRole('button', { name: '本周', exact: true })
    .and(page.locator('[title="上次读取的分区归属"]'))
    .waitFor();
  await page.evaluate(() => {
    state.store.bindings.allLists = false;
    state.store.revision++;
    window.dispatchEvent(new Event('focus'));
  });
  await page.locator('[data-board-list=shared]').waitFor({ state: 'detached' });
  assert.deepEqual(
    await page.locator('[data-list-task]').evaluateAll((ns) => ns.map((n) => n.dataset.listTask)),
    ['a'],
  );
  await page.getByRole('button', { name: '查看已完成', exact: true }).click();
  assert.deepEqual(
    await page.locator('[data-list-task]').evaluateAll((ns) => ns.map((n) => n.dataset.listTask)),
    ['e'],
  );
});

test('Apple lists hide after the last task and remain searchable for adding the first task', async (t) => {
  const page = await appleFixture(t);
  assert.equal(await page.getByRole('button', { name: '空分区', exact: true }).count(), 0);
  const last = page.getByRole('checkbox', { name: '完成任务：确认 Palboo 更新' });
  await last.focus();
  await last.press('Space');
  await last.waitFor({ state: 'detached' });
  await page.locator('[data-board-list=errands]').waitFor({ state: 'detached' });
  assert.ok(await page.evaluate(() => document.activeElement !== document.body));
  assert.equal(await page.getByRole('button', { name: '日常', exact: true }).count(), 0);
  await page.getByRole('button', { name: '查看已完成' }).click();
  await page
    .getByRole('region', { name: '本周', exact: true })
    .getByText('确认 Palboo 更新')
    .waitFor();
  await page.getByRole('button', { name: '返回待办' }).click();
  await page.getByRole('button', { name: '搜索任务', exact: true }).click();
  await page.getByRole('searchbox').fill('空列表');
  await page.getByRole('button', { name: '添加待办：空列表', exact: true }).click();
  const input = page.getByRole('textbox', { name: '添加待办', exact: true });
  await input.fill('空列表的第一项');
  await input.press('Enter');
  await page.locator('[data-board-list=empty]').getByText('空列表的第一项').waitFor();
  assert.deepEqual(await page.evaluate(() => writes.map((w) => [w.op, w.fields.calendarId])), [
    ['update', undefined],
    ['create', 'empty'],
  ]);
});

test('the Apple default can receive a new task before the first list sync', async (t) => {
  const page = await appleFixture(t);
  await page.evaluate(() => {
    state.store.appleLists = [];
    state.store.revision++;
    window.dispatchEvent(new Event('focus'));
  });
  const fallback = page.getByRole('region', { name: '默认列表', exact: true });
  await fallback.getByText('整理本周笔记').waitFor();
  await page.locator('.board-list-add').first().click();
  const input = page.getByRole('textbox', { name: '添加待办', exact: true });
  await input.fill('同步目录载入前新增');
  await input.press('Enter');
  await fallback.getByText('同步目录载入前新增').waitFor();
  assert.equal(await page.evaluate(() => writes.at(-1).fields.calendarId), 'default');
});

test('unavailable Apple lists share one recovery heading and completed records stay in history', async (t) => {
  const page = await appleFixture(t);
  await page.evaluate(() => {
    const setMissing = (item, id) => {
      item.remote = {
        id: 'remote-' + item.id,
        calendarId: id,
        fields: structuredClone(item.fields),
      };
      item.remoteMissing = true;
    };
    const [a, b, , d] = state.store.tasks;
    setMissing(a, 'missing-a');
    setMissing(b, 'missing-b');
    setMissing(d, 'missing-c');
    state.store.revision++;
    window.dispatchEvent(new Event('focus'));
  });
  const recovery = page.getByRole('region', { name: '原列表暂缺的任务', exact: true });
  await recovery.getByText('整理本周笔记').waitFor();
  assert.equal(await recovery.locator('[data-list-task]').count(), 2);
  assert.equal(await recovery.getByRole('button', { name: /添加待办/ }).count(), 0);
  await page.getByRole('button', { name: '查看已完成' }).click();
  await recovery.getByText('合成完成记录').waitFor();
  assert.equal(await recovery.locator('[data-list-task]').count(), 1);
  assert.equal(await page.evaluate(() => writes.length), 0);
});

test('dragging a category, parent or child fills only its own active checklist scope without sending', async (t) => {
  const page = await fixture(t);
  await page.evaluate(() => enableTaskDrop());
  const editor = page.getByRole('textbox', { name: '聊天输入框' });
  const category = page.locator('[data-board-list=todo] .board-list-name');
  const parent = page.getByRole('button', { name: '整理本周笔记', exact: true });
  const child = page.getByRole('button', { name: '补查来源', exact: true });
  for (const [source, included, excluded] of [
    [category, [/整理本周笔记/, /补查来源/, /校验交付/], [/合成完成记录/]],
    [parent, [/整理本周笔记/, /  - 补查来源/], [/校验交付/]],
    [child, [/补查来源/], [/整理本周笔记/, /校验交付/]],
  ]) {
    await editor.fill('');
    await source.dragTo(editor);
    const message = await editor.inputValue();
    assert.match(message, /^请处理「/);
    for (const pattern of included) assert.match(message, pattern);
    for (const pattern of excluded) assert.doesNotMatch(message, pattern);
  }
  await editor.fill(' \n\n');
  await parent.dragTo(editor);
  assert.match(await editor.inputValue(), /^请处理「/);
  await editor.fill('原草稿');
  await parent.dragTo(editor);
  assert.match(await editor.inputValue(), /^原草稿\n\n.*整理本周笔记/s);
  assert.equal(await page.evaluate(() => sent.length), 0);
  await child.dragTo(page.locator('nav button'));
  assert.equal(await page.evaluate(() => sent.length), 0);
  assert.deepEqual(await page.evaluate(() => writes), []);
});

test('dragging a task into a visually empty rich composer starts on the first line', async (t) => {
  const page = await fixture(t);
  await page.evaluate(() => enableTaskDrop(true));
  const editor = page.getByRole('textbox', { name: '聊天输入框' });
  const task = page.getByRole('button', { name: '整理本周笔记', exact: true });
  for (const [html, text] of [
    ['<p><br class="ProseMirror-trailingBreak"></p>'.repeat(3), '\n\n'],
    ['<p>\u200b</p>', '\u200b'],
  ]) {
    await editor.evaluate((node, markup) => {
      node.innerHTML = markup;
    }, html);
    assert.equal(await page.evaluate(() => readTaskDraft()), text);
    await task.dragTo(editor);
    assert.match(await page.evaluate(() => readTaskDraft()), /^请处理「.*」中的待办。\n\n- /);
  }

  await editor.evaluate((node) => {
    node.innerHTML =
      '<p><strong>原草稿</strong><span contenteditable="false" data-attachment></span></p>';
    window.sourceAttachment = node.querySelector('[data-attachment]');
  });
  await task.dragTo(editor);
  assert.match(await page.evaluate(() => readTaskDraft()), /^原草稿\n\n请处理「/);
  assert.equal(await editor.locator('strong').first().textContent(), '原草稿');
  assert.equal(await page.evaluate(() => sourceAttachment.isConnected), true);

  await editor.evaluate((node) => {
    node.innerHTML = '<p><span contenteditable="false" data-attachment></span><br></p>';
    window.sourceAttachment = node.querySelector('[data-attachment]');
  });
  assert.equal(await page.evaluate(() => readTaskDraft()), '');
  await task.dragTo(editor);
  assert.match(await page.evaluate(() => readTaskDraft()), /请处理「/);
  assert.equal(await page.evaluate(() => sourceAttachment.isConnected), true);
  assert.deepEqual(await page.evaluate(() => sent), []);
});

test('dragging a local Agent icon routes through the same guarded draft operation as clicking', async (t) => {
  const page = await fixture(t);
  await page.evaluate(() => {
    enableTaskDrop();
    enableAgentDrop();
  });
  const editor = page.getByRole('textbox', { name: '聊天输入框' });
  const icon = page
    .getByRole('button', { name: 'Antigravity', exact: true })
    .locator('[data-icon="agent-antigravity"]');
  await icon.dragTo(editor);
  assert.equal(await editor.inputValue(), '@Antigravity ');
  assert.equal(await page.evaluate(() => sent.length), 0);
  const grok = page.getByRole('button', { name: 'Grok', exact: true });
  assert.ok(await grok.locator('[data-icon="agent-grok"]').isVisible());
  await editor.fill('请处理这件事');
  await editor.evaluate((node) => node.setSelectionRange(1, 1));
  await grok.click();
  assert.equal(await editor.inputValue(), '请@Grok 处理这件事');
  assert.equal(await editor.evaluate((node) => node.selectionStart), '请@Grok '.length);
  await grok.click();
  assert.equal(await editor.inputValue(), '请@Grok 处理这件事');
  await editor.fill('');
  await page.evaluate(() => {
    window.token = 'new-chat';
  });
  await icon.dragTo(editor);
  assert.equal(await editor.inputValue(), '');
  assert.equal(await page.getByRole('button', { name: /Custom/ }).getAttribute('draggable'), null);
});

test('desktop task and Agent drops use the authenticated path and recheck the original composer', async (t) => {
  const page = await fixture(t);
  await page.evaluate(() => {
    window.placement = 'desktop';
    window.desktopClipboard = [];
    window.addEventListener(
      'drop',
      (event) => {
        desktopClipboard.push(
          [...event.dataTransfer.types].map((type) => [type, event.dataTransfer.getData(type)]),
        );
      },
      true,
    );
    enableTaskDrop();
    enableAgentDrop();
  });
  const editor = page.getByRole('textbox', { name: '聊天输入框' });
  const child = page.getByRole('button', { name: '补查来源', exact: true });
  const agent = page.getByRole('button', { name: 'Antigravity', exact: true });
  await editor.fill('保留原草稿');
  await child.dragTo(editor);
  assert.match(await editor.inputValue(), /^保留原草稿\n\n.*补查来源/s);
  await editor.fill('');
  await agent.dragTo(editor);
  assert.equal(await editor.inputValue(), '@Antigravity ');
  const { requests, formats } = await page.evaluate(() => ({
    requests: desktopDragRequests,
    formats: desktopClipboard,
  }));
  assert.deepEqual(
    requests.filter(({ op }) => op === 'drag-drop').map(({ id }) => id),
    ['board', 'bots'],
  );
  for (const drag of formats) {
    assert.equal(drag.length, 1);
    assert.equal(drag[0][0], 'text/html');
    assert.match(drag[0][1], /data-palboo-composer="[\da-f-]{36}"/);
    assert.doesNotMatch(drag[0][1], /补查来源|Antigravity/);
  }
  await editor.fill('');
  await page.evaluate(() => {
    window.beforeDesktopDrop = () => (window.token = 'chat-after-drop');
  });
  await child.dragTo(editor);
  assert.equal(await editor.inputValue(), '');
  assert.deepEqual(await page.evaluate(() => [sent, writes]), [[], []]);
});

test('clicking an Agent keeps the rich draft, attachment and original caret', async (t) => {
  const page = await fixture(t);
  await page.evaluate(() => {
    enableTaskDrop(true);
    enableAgentDrop();
  });
  const editor = page.getByRole('textbox', { name: '聊天输入框' });
  await editor.evaluate((node) => {
    node.innerHTML =
      '<p><strong>复核这个布局</strong><span contenteditable="false" data-attachment>附件</span></p><p>第二行</p>';
    window.sourceAttachment = node.querySelector('[data-attachment]');
    node.focus();
    // Inserting at the end of a text selection keeps the selected draft.
    getSelection().setBaseAndExtent(
      node.querySelector('strong').firstChild,
      0,
      node.querySelector('strong').firstChild,
      2,
    );
  });
  const grok = page.getByRole('button', { name: 'Grok', exact: true });
  await grok.click();
  await grok.click();
  assert.equal(await editor.locator('strong').textContent(), '复核@Grok 这个布局');
  assert.equal(await editor.locator('p').last().textContent(), '第二行');
  assert.ok(await editor.evaluate((node) => node.contains(window.sourceAttachment)));
  assert.equal(await page.evaluate(() => document.activeElement.getAttribute('role')), 'textbox');
  assert.equal(await page.evaluate(() => sent.length), 0);
});

test('group picker uses the opaque host menu and supports cancel, keyboard selection and outside dismissal', async (t) => {
  const page = await appleFixture(t, { all: false });
  // The desktop host can re-focus its editor during layout after a menu closes.
  await page.evaluate(() => {
    const editor = document.createElement('div');
    editor.contentEditable = 'true';
    document.body.append(editor);
    window.addEventListener(
      'keyup',
      (e) => {
        if (e.key === 'Escape') requestAnimationFrame(() => editor.focus());
      },
      true,
    );
  });
  const trigger = page.locator('.board-group-trigger');
  const menu = page.getByRole('menu', { name: '切换群组' });
  for (const [theme, paper, ink] of [
    ['light', 'rgb(255, 255, 255)', '#202020'],
    ['dark', 'rgb(30, 30, 30)', '#eeeeee'],
  ]) {
    await page.evaluate(
      ({ theme, paper, ink }) => {
        Object.assign(window.state.appearance, {
          theme,
          surface: { theme: 'native-glass', liquidVariant: 'clear' },
        });
        const pane = document.querySelector('.csw-workbench-pane');
        pane.style.backgroundColor = paper;
        pane.style.setProperty('--csw-text', ink);
        Object.assign(window.state.appearance.colors, { 'surface-opaque': paper, text: ink });
        window.remount();
      },
      { theme, paper, ink },
    );
    await trigger.click();
    assert.equal(await trigger.evaluate((n) => getComputedStyle(n).outlineStyle), 'none');
    assert.equal(await menu.evaluate((n) => getComputedStyle(n).backgroundColor), paper);
    const selected = menu.getByRole('menuitemradio', { checked: true });
    assert.equal(await selected.locator(':scope > span').first().textContent(), 'Project');
    assert.ok(await selected.locator('svg[data-icon="check"]').isVisible());
    assert.equal(await menu.locator('svg[data-icon="check"]').count(), 1);
    const [anchor, box] = await Promise.all([trigger.boundingBox(), menu.boundingBox()]);
    assert.ok(Math.abs(anchor.x - box.x) <= 1 && box.y >= anchor.y + anchor.height);
    await page.mouse.move(620, 300);
    mkdirSync('target/reports/board-list', { recursive: true });
    await page.screenshot({
      path: `target/reports/board-list/group-menu-${theme}.png`,
      clip: {
        x: Math.floor(anchor.x - 3),
        y: Math.floor(anchor.y - 3),
        width: Math.ceil(Math.max(box.width, anchor.width)) + 3,
        height: Math.ceil(box.y + box.height - anchor.y) + 8,
      },
    });
    await page.keyboard.press('ArrowDown');
    await page.keyboard.press('Escape');
    assert.equal(await trigger.locator(':scope > span').first().textContent(), 'Project');
    assert.ok(
      await trigger.evaluate(async (n) => {
        await new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)));
        return n === n.getRootNode().activeElement;
      }),
    );
    assert.equal(await trigger.evaluate((n) => getComputedStyle(n).outlineWidth), '1px');
    await trigger.press('ArrowDown');
    await page.keyboard.press('ArrowDown');
    await page.keyboard.press('Enter');
    assert.equal(await trigger.locator(':scope > span').first().textContent(), '日常');
    await selectGroup(page, 'Project');
    await trigger.click();
    await page.mouse.click(620, 300);
    assert.equal(await menu.count(), 0);
  }
  await page.locator('main.csw-workbench-pane').evaluate((n) => {
    n.style.height = '112px';
  });
  await trigger.click();
  const pane = await page.locator('main.csw-workbench-pane').boundingBox();
  const box = await menu.boundingBox();
  assert.ok(box.y + box.height > pane.y + pane.height);
  await menu.getByRole('menuitemradio', { name: '日常', exact: true }).click();
  assert.match(await trigger.innerText(), /日常/);
  assert.deepEqual(await page.evaluate(() => writes), []);
});

test('group menu starts on Project and keeps search, history and both add drafts scoped across handoff', async (t) => {
  const page = await appleFixture(t, { all: false });
  const menu = page.getByRole('button', { name: /^切换群组 · / });
  const choose = (label) => selectGroup(page, label);
  const add = page.locator('.board-list-add').first();
  const input = page.getByRole('textbox', { name: '添加待办', exact: true });
  const child = page.getByRole('textbox', { name: '添加子任务', exact: true });
  const bindings = await page.evaluate(() => structuredClone(state.store.bindings));
  const rows = () =>
    page.locator('[data-list-task]').evaluateAll((nodes) => nodes.map((n) => n.dataset.listTask));
  assert.deepEqual(await rows(), ['a']);
  await taskMenu(page, '整理本周笔记', '添加子任务');
  await child.fill('Project 子任务草稿');
  await choose('日常');
  assert.deepEqual(await rows(), ['b']);
  assert.equal(await child.count(), 0);
  await add.click();
  await input.fill('日常待办草稿');
  assert.equal(
    await input.evaluate((n) => n.closest('[data-board-list]').dataset.boardList),
    'errands',
  );
  await page.getByRole('button', { name: '搜索任务' }).click();
  const search = page.getByRole('searchbox');
  await search.fill('notes-a');
  await page.getByText('没有匹配的任务', { exact: true }).waitFor();
  await page.evaluate(() => window.remount());
  await menu.waitFor();
  assert.equal(await menu.locator(':scope > span').first().textContent(), '日常');
  assert.equal(await search.inputValue(), 'notes-a');
  await choose('全部');
  assert.deepEqual(await rows(), ['a']);
  await choose('日常');
  await search.fill('空列表');
  await page.getByRole('button', { name: '添加待办：空列表' }).click();
  await input.fill('添加到空列表');
  await input.press('Enter');
  await page.locator('[data-board-list=empty]').getByText('添加到空列表').waitFor();
  await page.getByRole('button', { name: '查看已完成' }).click();
  assert.deepEqual(await rows(), ['d']);
  await choose('Project');
  assert.deepEqual(await rows(), ['e']);
  await page.evaluate(() => window.remount());
  await page.getByRole('button', { name: '返回待办' }).click();
  await taskMenu(page, '整理本周笔记', '添加子任务');
  assert.equal(await child.inputValue(), 'Project 子任务草稿');
  await child.press('Enter');
  await page.locator('[data-board-list=default]').getByText('Project 子任务草稿').waitFor();
  await choose('日常');
  await add.click();
  assert.equal(await input.inputValue(), '日常待办草稿');
  await input.press('Enter');
  await page.locator('[data-board-list=errands]').getByText('日常待办草稿').waitFor();
  assert.deepEqual(
    await page.evaluate(() => writes.map((w) => [w.op, w.fields.calendarId, w.fields.parentId])),
    [
      ['create', 'empty', null],
      ['create', 'default', 'a'],
      ['create', 'errands', null],
    ],
  );
  assert.deepEqual(await page.evaluate(() => state.store.bindings), bindings);
});

test('a saved ungrouped filter falls back to Project when all lists belong to a group', async (t) => {
  const page = await appleFixture(t, { all: false });
  await selectGroup(page, '未分组');
  await page.evaluate(() => {
    const store = state.store;
    store.appleLists = store.appleLists.filter((list) => list.id === 'default');
    store.appleCatalogAccounts[0].listIds = ['default'];
    store.tasks = store.tasks.filter((task) => task.id === 'a');
    ++store.revision;
    window.remount({ appleGroup: 'ungrouped' });
  });
  const selector = page.getByRole('button', { name: '切换群组 · Project' });
  await selector.waitFor();
  await page.locator('[data-board-list=default] [data-list-task]').first().waitFor();
  await selector.click();
  assert.equal(await page.getByRole('menuitemradio', { name: '未分组', exact: true }).count(), 0);
});

test('native directory includes genuinely empty groups, distinguishes same-name accounts and follows group IDs on rename', async (t) => {
  const page = await appleFixture(t, { all: false });
  await page.evaluate(() => {
    const store = state.store;
    const [first] = store.appleCatalogAccounts;
    first.groups[1].name = '采购';
    for (const list of store.appleLists.filter((list) => list.group === '日常'))
      list.group = '采购';
    first.groups.push({ id: 'empty-a', name: '日常' }, { id: 'named-all', name: '全部' });
    const other = store.appleLists.find((list) => list.id === 'elsewhere');
    Object.assign(other, { source: 'account-b', group: 'Project', groupId: 'group-Project' });
    first.listIds = first.listIds.filter((id) => id !== other.id);
    store.appleCatalogAccounts.push(
      {
        name: 'iCloud',
        listIds: [other.id],
        groups: [
          { id: 'group-Project', name: 'Project' },
          { id: 'empty-b', name: '日常' },
        ],
      },
      { name: 'Work', listIds: [], groups: [{ id: 'no-calendar', name: '无列表账户' }] },
    );
    ++store.revision;
    window.remount({});
  });
  const menu = page.getByRole('button', { name: /^切换群组 · / });
  const choose = (label) => selectGroup(page, label);
  const add = page.locator('.board-list-add').first();
  await menu.waitFor();
  await menu.click();
  const labels = await page
    .getByRole('menuitemradio')
    .locator('span:first-child')
    .allTextContents();
  await page.keyboard.press('Escape');
  assert.equal(labels.length, new Set(labels).size);
  assert.equal(
    await menu.locator(':scope > span').first().textContent(),
    'Project · iCloud · account-a',
  );
  for (const label of [
    '日常 · iCloud · account-a',
    '日常 · iCloud · account-b',
    '无列表账户',
    '全部 · iCloud',
  ]) {
    await choose(label);
    await page.getByText('暂无待办', { exact: true }).waitFor();
    assert.equal(await add.count(), 0);
    assert.equal(await page.locator('[data-board-list]').count(), 0);
  }
  await choose('未分组');
  assert.deepEqual(
    await page
      .locator('[data-list-task]')
      .evaluateAll((nodes) => nodes.map((n) => n.dataset.listTask)),
    ['c'],
  );
  assert.equal(await add.count(), 0);
  await choose('Project · iCloud · account-b');
  await page.locator('.csw-workbench-pane').evaluate((node) => {
    node.style.width = '240px';
  });
  await page.evaluate(() => window.language('en'));
  const english = page.getByRole('button', { name: /^Switch group · / });
  await english.waitFor();
  assert.equal(
    await english.locator(':scope > span').first().textContent(),
    'Project · iCloud · account-b',
  );
  await english.click();
  assert.ok(await page.getByRole('menuitemradio', { name: 'Ungrouped' }).isVisible());
  await page.keyboard.press('Escape');
  assert.ok(
    await english.evaluate(
      (node) =>
        node.getBoundingClientRect().right <=
        node.closest('.board-main').getBoundingClientRect().right,
    ),
  );
  await page.evaluate(() => window.language('zh-CN'));
  assert.equal(await add.count(), 0);
  await page.getByRole('button', { name: '搜索任务', exact: true }).click();
  await page.getByRole('searchbox').fill('其他列表');
  assert.ok(await add.isEnabled());
  await add.click();
  const input = page.getByRole('textbox', { name: '添加待办', exact: true });
  assert.equal(
    await input.evaluate((n) => n.closest('[data-board-list]').dataset.boardList),
    'elsewhere',
  );
  await input.fill('只属于另一个账号');
  await page.evaluate(() => {
    state.store.appleCatalogAccounts[1].groups[0].name = '改名后';
    state.store.appleLists.find((list) => list.id === 'elsewhere').group = '改名后';
    ++state.store.revision;
    window.dispatchEvent(new Event('focus'));
  });
  await page.waitForFunction(
    () =>
      document.querySelector('#mount').shadowRoot.querySelector('.board-group-trigger > span')
        ?.textContent === '改名后',
  );
  assert.equal(await input.inputValue(), '只属于另一个账号');
  await page.evaluate(() => {
    state.store.appleCatalogAccounts.splice(1, 1);
    state.store.appleLists = state.store.appleLists.filter((l) => l.id !== 'elsewhere');
    ++state.store.revision;
    window.dispatchEvent(new Event('focus'));
  });
  await page.getByText('整理本周笔记', { exact: true }).waitFor();
  assert.equal(await menu.locator(':scope > span').first().textContent(), 'Project');
  assert.equal(await input.count(), 0);
  assert.deepEqual(await page.evaluate(() => writes), []);
});

test('without Project the menu falls back to All, honors explicit All, and disappears in a single list', async (t) => {
  const page = await appleFixture(t, { all: false });
  await page.evaluate(() => {
    // Older persisted state has only calendar source and group names.
    delete state.store.appleCatalogAccounts;
    for (const calendar of state.store.appleLists) {
      delete calendar.groupId;
      if (calendar.group === 'Project') calendar.group = '工作';
    }
    ++state.store.revision;
    window.remount({});
  });
  const menu = page.getByRole('button', { name: /^切换群组 · / });
  await menu.waitFor();
  assert.equal(await menu.locator(':scope > span').first().textContent(), '全部');
  await selectGroup(page, '工作');
  const legacyKey = await menu.getAttribute('value');
  await page.evaluate(() => {
    state.store.appleLists[0].groupId = 'stable-group';
    ++state.store.revision;
    window.dispatchEvent(new Event('focus'));
  });
  await page.waitForFunction(
    (old) =>
      document.querySelector('#mount').shadowRoot.querySelector('.board-group-trigger').value !==
      old,
    legacyKey,
  );
  assert.equal(await menu.locator(':scope > span').first().textContent(), '工作');
  await selectGroup(page, '全部');
  await page.evaluate(() => {
    state.store.appleLists[0].group = 'Project';
    ++state.store.revision;
    window.remount();
  });
  assert.equal(await menu.locator(':scope > span').first().textContent(), '全部');
  await page.evaluate(() => {
    state.store.bindings.allLists = false;
    ++state.store.revision;
    window.dispatchEvent(new Event('focus'));
  });
  await menu.waitFor({ state: 'detached' });
  assert.deepEqual(
    await page
      .locator('[data-list-task]')
      .evaluateAll((nodes) => nodes.map((n) => n.dataset.listTask)),
    ['a'],
  );
  assert.deepEqual(await page.evaluate(() => writes), []);
});

test('the list add button appears on demand without shifting long titles or duplicating the plus icon', async (t) => {
  const page = await appleFixture(t, { all: false });
  await page.evaluate(() => {
    const store = state.store;
    store.appleLists[0].title = '非常长的项目列表名称用于检查窄栏换行与右侧加号对齐';
    store.tasks[0].fields.title =
      '非常长的根任务标题用于检查悬停或键盘焦点露出次级入口时不挤动换行';
    ++store.revision;
    window.remount();
  });
  const listHeading = page.locator('[data-board-list="default"] .board-list-heading');
  const listToggle = page.locator('[data-board-list="default"] .board-list-toggle');
  const listAdd = page.locator('[data-board-list="default"] .board-list-add');
  const taskRow = page.locator('[data-list-task="a"] > .task-list-row');
  const taskTitle = taskRow.locator('.task-list-title');
  const subtaskAdd = taskRow.locator('.task-list-subtask-add');
  const opacity = (locator) => locator.evaluate((n) => getComputedStyle(n).opacity);

  await listAdd.waitFor();
  await page.mouse.move(1000, 700);
  // The only plus belongs to the list.
  assert.equal(await subtaskAdd.count(), 0);
  assert.equal(await opacity(listAdd), '0');

  // Narrow width (240px): right-aligned and zero layout shift for long titles on hover.
  await page.locator('main.csw-workbench-pane').evaluate((n) => (n.style.width = '240px'));
  const beforeHeading = await listToggle.boundingBox();
  const beforeTask = await taskTitle.boundingBox();
  assert.equal(await page.locator('#actions button[aria-label="添加待办"]').count(), 0);
  assert.ok((await listAdd.boundingBox()).width >= 28);
  assert.ok(
    await page.locator('.board-app').evaluate((n) => n.scrollWidth <= n.clientWidth),
    'no horizontal overflow in 240px pane',
  );

  // Hovering a list heading reveals its button without shifting the title.
  await listHeading.hover();
  assert.equal(await opacity(listAdd), '1');
  assert.deepEqual(await listToggle.boundingBox(), beforeHeading);

  await taskRow.hover();
  assert.equal(await opacity(listAdd), '0');
  assert.deepEqual(await taskTitle.boundingBox(), beforeTask);

  // Mouse click on list toggle leaves residual focus, NOT :focus-visible; moving away hides `+`.
  await listToggle.click();
  await listToggle.click();
  await page.mouse.move(1000, 700);
  assert.equal(await opacity(listAdd), '0');

  // Mouse click on list `+` opens empty add row: no gray `+`, aligned input, and expanded list `+` stays hidden when mouse leaves.
  await listAdd.click();
  await page.mouse.move(1000, 700);
  assert.equal(await listAdd.getAttribute('aria-expanded'), 'true');
  assert.equal(await opacity(listAdd), '0');
  const input = page.getByRole('textbox', { name: '添加待办', exact: true });
  const save = page.getByRole('button', { name: '保存待办', exact: true });
  assert.equal(await save.count(), 0);
  assert.equal(await page.locator('.task-list-add svg').count(), 0);
  const emptyInputX = (await input.boundingBox()).x;
  assert.ok(Math.abs(emptyInputX - beforeTask.x) <= 1);

  // Typing valid text reveals clickable check in the same icon slot without shifting the input.
  await input.fill('新待办');
  assert.equal(await save.count(), 1);
  assert.equal(await save.locator('svg[data-icon="check"]').count(), 1);
  assert.ok(Math.abs((await input.boundingBox()).x - emptyInputX) <= 1);

  // Toggling closed by mouse click does not keep `+` stuck visible once the mouse leaves.
  await listAdd.click();
  await page.mouse.move(1000, 700);
  assert.equal(await input.count(), 0);
  assert.equal(await opacity(listAdd), '0');

  // Keyboard focus reveals the list add control.
  await listHeading.locator('.board-list-name').focus();
  await page.keyboard.press('Tab');
  assert.ok(await listAdd.evaluate((n) => n.matches(':focus-visible')));
  assert.equal(await opacity(listAdd), '1');

  await page.keyboard.press('Tab');
  assert.equal(await opacity(listAdd), '0');
});

test('right-click and group menus stay reachable on the right edge at 130% host zoom', async (t) => {
  const page = await appleFixture(t, { all: false });
  await page.evaluate(() => {
    state.groupEditable = state.hierarchyEditable = true;
    window.remount();
  });
  await page.locator('main.csw-workbench-pane').evaluate((pane) => {
    Object.assign(pane.style, {
      zoom: '1.3',
      width: '240px',
      position: 'fixed',
      right: '0',
      top: '100px',
    });
  });
  const group = page.locator('.board-group-trigger');
  await group.click({ button: 'right' });
  const rename = page.getByRole('menuitem', { name: '重命名' });
  const anchor = await group.boundingBox();
  const item = await rename.boundingBox();
  assert.ok(Math.abs(item.x - anchor.x) < 16 && Math.abs(item.y - anchor.y - anchor.height) < 24);
  await rename.click();
  const field = page.getByRole('textbox', { name: '重命名' });
  assert.equal(await field.inputValue(), 'Project');
  await field.press('Escape');
  await group.click();
  await page.getByRole('menuitemradio', { name: '日常' }).click();
  await group.getByText('日常').waitFor();
  assert.deepEqual(await page.evaluate(() => writes), []);
});

test('four titles edit in place with keyboard, composition, failed writes and correct Apple IDs', async (t) => {
  const page = await appleFixture(t, { all: false });
  await page.evaluate(() => {
    state.store.syncEnabled = true;
    state.groupEditable = state.hierarchyEditable = true;
    window.remount();
  });
  await page.locator('main.csw-workbench-pane').evaluate((n) => {
    n.style.width = '240px';
    n.style.height = '220px';
  });
  const group = page.locator('.board-group-trigger');
  await group.press('Shift+F10');
  await page.getByRole('menuitem', { name: '重命名' }).click();
  const field = page.getByRole('textbox', { name: '重命名' });
  await field.fill('项目');
  await field.press('Enter');
  await group.getByText('项目', { exact: true }).waitFor();
  await page.getByText('任务收件箱', { exact: true }).click();
  await field.fill('项目清单');
  await field.blur();
  await page.getByText('项目清单', { exact: true }).waitFor();
  const parent = page.getByText('整理本周笔记', { exact: true });
  await parent.click();
  await field.fill('取消');
  await field.press('Escape');
  assert.equal(await page.evaluate(() => writes.length), 2);
  await parent.click();
  await field.fill('新标题');
  await field.dispatchEvent('keydown', { key: 'Enter', isComposing: true });
  assert.equal(await page.evaluate(() => writes.length), 2);
  await page.evaluate(() => (window.failSave = true));
  await field.press('Enter');
  await page.getByRole('alert').waitFor();
  assert.equal(await field.inputValue(), '新标题');
  await page.evaluate(() => (window.failSave = false));
  await field.press('Enter');
  await taskMenu(page, '新标题', '添加子任务');
  const child = page.getByRole('textbox', { name: '添加子任务' });
  await child.fill('子项');
  await child.press('Enter');
  await page.getByText('子项', { exact: true }).click();
  await field.fill('改名的子项');
  await field.press('Enter');
  await page.getByText('改名的子项', { exact: true }).waitFor();
  assert.deepEqual(
    await page.evaluate(() =>
      writes.slice(0, 2).map((w) => [w.action, w.listId, w.groupId, w.expectedTitle]),
    ),
    [
      ['renameGroup', 'default', 'group-Project', 'Project'],
      ['renameList', 'default', undefined, '任务收件箱'],
    ],
  );
  assert.equal(await page.evaluate(() => writes.at(-1).fields.parentId), 'a');
  assert.equal(await page.evaluate(() => writes.at(-1).fields.calendarId), 'default');
});
