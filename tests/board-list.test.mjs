/* [INPUT]: Actual feature shell, Board/TaskSettings and an isolated revision-checked task service.
 * [OUTPUT]: Checklist behavior, long-task progress, guidance edits, Reminders summaries and rendered layout.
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
import React from 'react';import{createRoot}from'react-dom/client';
import{mountFeature}from'./ui/surfaces/workspace/mount';
import{TaskSettings}from'./ui/settings/task-settings';import{useTasks}from'./ui/features/board/api';
import{setLocale}from'./ui/shared/i18n';import{iconSvg}from'./ui/shared/icons';
const task=(id,title,column='todo',completed=false,archived=false,parentId=null)=>({id,fields:{title,column,completed,notes:'notes-'+id,priority:3,due:{year:2026,month:12,day:1,hour:9,minute:30,timeZone:'Asia/Shanghai'},parentId},archived,remote:null,remoteMissing:false,conflict:null,deleteRequested:false});
window.state={status:'ready',store:{revision:1,displayMode:'list',viewMode:'expanded',boardEnabled:true,syncEnabled:false,bindings:{calendarId:''},columns:[{id:'todo',title:'待办'},{id:'doing',title:'进行中'},{id:'custom',title:'自定义分组'},{id:'done',title:'完成'}],collapsedColumns:[],collapsedTasks:[],tasks:[task('a','整理本周笔记'),task('b','确认 Palboo 更新','doing'),task('c','回复设计反馈','custom'),task('d','合成完成记录','todo',true),task('e','历史归档记录','doing',false,true)],inflight:null},appearance:{theme:'dark',colors:{text:'#eee',muted:'#aaa',accent:'#a67df2','surface-opaque':'#000'}}};
window.writes=[];window.entry={id:'board',owner:'fixture',open:true,placement:'sidebar',pending:null,reveal:1,view:{},size:[380,460]};
const snapshot=()=>structuredClone(window.state);
async function command(data){window.writes.push(structuredClone(data));if(window.waitSave)await new Promise(r=>window.releaseSave=r);if(window.failSave)throw Error('合成保存失败');if(data.revision!==state.store.revision)throw Error('合成修订冲突');
 if(data.op==='view'){if(data.displayMode)state.store.displayMode=data.displayMode;if(data.viewMode)state.store.viewMode=data.viewMode;}
 else if(data.op==='collapse'){const key=data.target==='task'?'collapsedTasks':'collapsedColumns';const s=new Set(state.store[key]||[]);if(data.collapsed)s.add(data.id);else s.delete(data.id);state.store[key]=[...s];}
 else if(data.op==='createColumn'&&data.title?.trim()){const idx=state.store.columns.findIndex(c=>c.id==='done');const col={id:'col-'+state.store.revision,title:data.title.trim()};state.store.columns.splice(idx<0?state.store.columns.length:idx,0,col);}
 else if(data.op==='renameColumn'&&data.title?.trim()){const col=state.store.columns.find(c=>c.id===data.id);if(!col)throw Error('缺失分组');col.title=data.title.trim();}
 else if(data.op==='deleteColumn'){if(data.id==='todo'||data.id==='done')throw Error('不能删除内置分组');state.store.columns=state.store.columns.filter(c=>c.id!==data.id);state.store.tasks.forEach(t=>{if(t.fields.column===data.id)t.fields.column='todo';});state.store.collapsedColumns=state.store.collapsedColumns.filter(id=>id!==data.id);}
 else if(data.op==='update'){const t=state.store.tasks.find(t=>t.id===data.id);if(JSON.stringify(t)!==JSON.stringify(data.expectedTask))throw Error('合成任务已更新');const prevCol=t.fields.column;t.fields=structuredClone(data.fields);if(t.fields.column!==prevCol&&!t.fields.parentId){state.store.tasks.forEach(c=>{if(c.fields.parentId===t.id)c.fields.column=t.fields.column;});}if(typeof data.archived==='boolean'){t.archived=data.archived;if(data.archived)state.store.tasks.forEach(c=>{if(c.fields.parentId===t.id)c.fields.parentId=null;});}}
 else if(data.op==='progressGuidance'){
   const root=state.store.tasks.find(t=>t.id===data.id);
   const module=state.store.progress[data.id]?.modules.find(m=>m.id===data.module);
   if(!module?.next||!data.title.trim()||root.fields.completed)throw Error('无法修改计划');
   module.next={title:data.title,deferred:data.deferred,edited:true};
   root.fields.notes='摘要 · '+data.title;
 }
 else if(data.op==='syncScope'){state.store.bindings.allLists=data.allLists;}
 else if(data.op==='modules'){
   for(const key of ['syncEnabled','progressSyncEnabled']){
     if(typeof data[key]==='boolean')state.store[key]=data[key];
   }
 }
 else if(data.op==='calendars')return {calendars:[{id:'bound',title:'合成列表',sourceTitle:'iCloud',writable:true}]};
 else if(data.op==='create'){const nextFields=structuredClone(data.fields);state.store.tasks.push({...task('new-'+state.store.revision,'new'),fields:nextFields});}
 else if(data.op==='remove'){state.store.tasks=state.store.tasks.filter(t=>t.id!==data.id);state.store.tasks.forEach(c=>{if(c.fields.parentId===data.id)c.fields.parentId=null;});}
 else throw Error('Unexpected task command');state.store.revision++;return snapshot();}
const taskRequest=async(path,data)=>data?command(data):snapshot();
function Settings(){const tasks=useTasks(true,taskRequest);return <TaskSettings tasks={tasks}/>;}createRoot(document.getElementById('settings')).render(<Settings/>);
window.boardReads=0;const request=async data=>{if(data.op==='read'){boardReads++;if(window.holdBoardRead)await new Promise(r=>window.releaseBoardRead=r);return snapshot();}if(data.op==='action')return command(data.data);if(data.op==='save')entry.view=structuredClone(data.view);return {};};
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
  await page.route('http://board-list.test/', (r) =>
    r.fulfill({
      contentType: 'text/html',
      body: '<meta charset="utf-8"><main class="csw-workbench csw-workbench-pane" style="display:flex;flex-direction:column;width:380px;height:460px;background:#000;color:#eee;--csw-text:#eee;--csw-muted:#aaa;--csw-accent:#a67df2"><header class="csw-feature-pane-head"><nav class="csw-workbench-tabs" data-icon-tabs><button aria-label="任务看板">任务</button></nav><div class="csw-feature-header-actions" id="actions"></div></header><div class="csw-feature-content"><div id="mount" style="height:100%"></div></div></main><aside id="settings" style="margin-top:40px"></aside>',
    }),
  );
  await page.goto('http://board-list.test/');
  await page.addStyleTag({ content: readFileSync('ui/surfaces/workspace/styles.css', 'utf8') });
  if (controlledClock) await page.clock.install();
  await page.addScriptTag({ content: bundle });
  await page.locator('[data-view-mode="list"]').waitFor();
  return page;
}
test('unified outline renders categories without kanban switching and settings expose group delete and reminders', async (t) => {
  const page = await fixture(t);
  const before = await page.evaluate(() => structuredClone(state.store.tasks));
  assert.deepEqual(
    await page.locator('[data-list-task]').evaluateAll((ns) => ns.map((n) => n.dataset.listTask)),
    ['a', 'b', 'c'],
  );
  assert.deepEqual(
    await page.locator('[data-task-group]').evaluateAll((ns) => ns.map((n) => n.dataset.taskGroup)),
    ['todo', 'doing', 'custom'],
  );
  assert.equal(
    await page
      .locator('.stage-tabs,.board-grid,.board-column,#task-display-mode,#board-view-mode')
      .count(),
    0,
  );
  assert.equal(await page.locator('#board-groups').isVisible(), true);
  assert.equal(await page.locator('#reminders-enabled').isVisible(), true);
  assert.equal(
    await page.getByRole('button', { name: '授权并选择列表', exact: true }).isVisible(),
    true,
  );
  assert.equal(await page.getByRole('button', { name: '删除分组：待办', exact: true }).count(), 0);
  await page.getByRole('button', { name: '删除分组：自定义分组', exact: true }).click();
  await page.locator('[data-task-group="custom"]').waitFor({ state: 'detached' });
  assert.equal(
    await page.evaluate(() => state.store.tasks.find((t) => t.id === 'c').fields.column),
    'todo',
  );
  await page.evaluate((prev) => {
    state.store.columns.splice(2, 0, { id: 'custom', title: '自定义分组' });
    state.store.tasks = prev;
    window.remount();
  }, before);
  await page.locator('[data-task-group="custom"]').waitFor();
  await page.getByRole('button', { name: '添加待办', exact: true }).click();
  await page.getByRole('textbox', { name: '添加待办', exact: true }).fill('交接前未提交草稿');
  await page.waitForTimeout(600);
  await page.evaluate(() => window.remount());
  await page.getByRole('textbox', { name: '添加待办', exact: true }).waitFor();
  assert.equal(
    await page.getByRole('textbox', { name: '添加待办', exact: true }).inputValue(),
    '交接前未提交草稿',
  );
  assert.deepEqual(await page.evaluate(() => writes.map((w) => w.op)), ['deleteColumn']);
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
  await page.getByRole('button', { name: '任务详情：后台修订' }).waitFor();
});

test('task creation stays locked until the saved revision has returned', async (t) => {
  const page = await fixture(t);
  await page.getByRole('button', { name: '添加待办', exact: true }).click();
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
  await page.getByRole('button', { name: '任务详情：等待最新版本' }).waitFor();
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
  await page.waitForTimeout(300);
  const steadyRows = await page.locator('.task-list-row').evaluateAll((rows) =>
    rows.map((row) => ({
      id: row.closest('[data-list-task]').dataset.listTask,
      titleOpacity: getComputedStyle(row.querySelector('.task-list-title')).opacity,
      deleteOpacity: getComputedStyle(row.querySelector('.task-list-delete')).opacity,
    })),
  );
  assert.ok(steadyRows.every((row) => row.titleOpacity === '1'));
  assert.ok(
    steadyRows.filter((row) => row.id !== 'b').every((row) => row.deleteOpacity === '0'),
    JSON.stringify(steadyRows),
  );
  await page.mouse.move(600, 300);
  await page.waitForFunction(() => {
    const root = document.querySelector('.csw-feature-content > div').shadowRoot;
    return [...root.querySelectorAll('.task-list-delete')].every(
      (button) => getComputedStyle(button).opacity === '0',
    );
  });
  assert.equal(await page.locator('[data-list-task="b"][data-completing]').isVisible(), true);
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
  await page.getByRole('alert').filter({ hasText: '合成保存失败' }).first().waitFor();
  assert.equal(await page.getByRole('alert').filter({ hasText: '合成保存失败' }).count(), 1);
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
  await page.getByRole('button', { name: '添加待办', exact: true }).click();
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
  await page.getByRole('button', { name: 'Add a task', exact: true }).click();
  await input.fill('Keyboard task');
  await input.press('Enter');
  await page.getByRole('button', { name: 'Task details: Keyboard task', exact: true }).waitFor();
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
  const addIcon = page.getByRole('button', { name: '添加待办', exact: true });
  await page.mouse.move(1000, 700);
  assert.equal(await addIcon.evaluate((n) => getComputedStyle(n).opacity), '0');
  await page.mouse.move(150, 120);
  assert.equal(await addIcon.evaluate((n) => getComputedStyle(n).opacity), '1');
  await page.mouse.move(1000, 700);
  await addIcon.focus();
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
  await page.getByRole('button', { name: '添加待办', exact: true }).click();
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
  const addButton = page.getByRole('button', { name: '添加待办', exact: true });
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
    await page.getByRole('button', { name: label, exact: true }).click();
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
  await page.getByRole('button', { name: '添加待办', exact: true }).click();
  const save = page.getByRole('button', { name: '保存待办', exact: true });
  assert.equal(await save.isDisabled(), true);
  await page.getByRole('textbox', { name: '添加待办', exact: true }).fill('点击图标保存');
  await save.click();
  await page.getByRole('button', { name: '任务详情：点击图标保存', exact: true }).waitFor();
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

test('keyboard deletion continues at the next task or toolbar and failures retain focus', async (t) => {
  const page = await fixture(t);
  const deletion = page.getByRole('button', { name: '删除任务：整理本周笔记', exact: true });
  await deletion.focus();
  await deletion.press('Enter');
  await page.locator('[data-list-task="a"]').waitFor({ state: 'detached' });
  assert.equal(
    await page
      .getByRole('checkbox')
      .first()
      .evaluate((n) => n.getRootNode().activeElement === n),
    true,
  );
  await page.evaluate(() => (window.failSave = true));
  const fail = page.getByRole('button', { name: '删除任务：确认 Palboo 更新', exact: true });
  await fail.focus();
  await fail.press('Enter');
  await page.getByRole('alert').filter({ hasText: '合成保存失败' }).first().waitFor();
  assert.equal(await fail.evaluate((n) => n.getRootNode().activeElement === n), true);
  await page.evaluate(() => (window.failSave = false));
  await fail.press('Enter');
  await page.locator('[data-list-task="b"]').waitFor({ state: 'detached' });
  const last = page.getByRole('button', { name: '删除任务：回复设计反馈', exact: true });
  await last.focus();
  await last.press('Enter');
  await page.getByRole('status').filter({ hasText: '暂无待办' }).waitFor();
  assert.equal(
    await page
      .getByRole('button', { name: '添加待办', exact: true })
      .evaluate((n) => document.activeElement === n),
    true,
  );
});

test('touch keeps the icon entry reachable without exposing an idle task input', async (t) => {
  const page = await fixture(t, 'reduce', { hasTouch: true });
  const add = page.getByRole('button', { name: '添加待办', exact: true });
  assert.equal(await add.evaluate((n) => getComputedStyle(n).opacity), '1');
  assert.equal(
    await page
      .locator('.task-list-delete')
      .first()
      .evaluate((n) => getComputedStyle(n).opacity),
    '1',
  );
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
    entry.view = {};
  });
  for (const placement of ['sidebar', 'desktop', 'edge']) {
    await page.evaluate((placement) => {
      window.placement = placement;
      window.remount();
    }, placement);
    await page.locator('[data-view-mode="list"]').waitFor();
    for (const width of [240, 760]) {
      await page
        .locator('main.csw-workbench-pane')
        .evaluate((node, width) => (node.style.width = width + 'px'), width);
      const addGroup = { name: '新增分组', exact: true };
      assert.equal(await page.locator('main').getByRole('button', addGroup).count(), 0);
      assert.equal(await page.locator('#settings').getByRole('button', addGroup).isVisible(), true);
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
  await page.getByRole('button', { name: '添加待办', exact: true }).click();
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
  await page.getByRole('button', { name: '任务详情：整理本周笔记', exact: true }).click();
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

test('collapse shows only saved task and group state across overlapping clicks, rejection and remount', async (t) => {
  const page = await fixture(t);
  await page.evaluate(() => {
    const child = structuredClone(state.store.tasks[0]);
    child.id = 'child';
    child.fields.parentId = 'a';
    state.store.tasks.push(child);
    window.remount();
    window.waitSave = true;
  });
  const task = page.locator('[data-list-task="a"] .task-list-subtasks-toggle');
  const group = page.locator('[data-task-group="todo"] .task-group-toggle');
  const child = page.locator('[data-list-task="child"]');
  await task.click();
  await page.waitForFunction(() => typeof window.releaseSave === 'function');
  // Deliver a second physical click during the outstanding task write.
  const box = await group.boundingBox();
  await page.mouse.click(box.x + box.width / 2, box.y + box.height / 2);
  const overlap = await group.evaluate((node) => ({
    taskExpanded:
      node
        .closest('section')
        .querySelector('.task-list-subtasks-toggle')
        ?.getAttribute('aria-expanded') ?? null,
    groupExpanded: node.getAttribute('aria-expanded'),
    groupDisabled: node.disabled,
    writes: window.writes.map(({ target, id }) => [target, id]),
  }));
  assert.deepEqual(overlap, {
    taskExpanded: 'true',
    groupExpanded: 'true',
    groupDisabled: true,
    writes: [['task', 'a']],
  });
  await page.evaluate(() => {
    window.waitSave = false;
    window.releaseSave();
  });
  await child.waitFor({ state: 'detached' });
  assert.deepEqual(await page.evaluate(() => state.store.collapsedTasks), ['a']);
  await page.evaluate(() => {
    window.failSave = true;
  });
  await group.click();
  await page.getByRole('alert').filter({ hasText: '合成保存失败' }).first().waitFor();
  assert.equal(await group.getAttribute('aria-expanded'), 'true');
  assert.deepEqual(await page.evaluate(() => state.store.collapsedColumns), []);
  await page.evaluate(() => {
    window.failSave = false;
  });
  await group.click();
  await task.waitFor({ state: 'detached' });
  assert.deepEqual(await page.evaluate(() => state.store.collapsedColumns), ['todo']);
  await page.evaluate(() => window.remount());
  assert.equal(await group.getAttribute('aria-expanded'), 'false');
  await group.click();
  assert.equal(await task.getAttribute('aria-expanded'), 'false');

  // An adapter with no persisted group disclosure still supports local reading.
  const previousWrites = await page.evaluate(() => {
    delete state.store.collapsedColumns;
    window.remount();
    return writes.length;
  });
  await group.click();
  assert.equal(await group.getAttribute('aria-expanded'), 'false');
  assert.equal(await page.evaluate(() => writes.length), previousWrites);
});

test('three-level outline supports category/task collapse, subtask creation, Tab/Shift+Tab, and category move', async (t) => {
  const page = await fixture(t);
  // Category collapse hides and restores group tasks via collapse op.
  const todoToggle = page.getByRole('button', { name: '待办（1）', exact: true });
  await todoToggle.click();
  await page.locator('[data-list-task="a"]').waitFor({ state: 'detached' });
  assert.equal(await todoToggle.getAttribute('aria-expanded'), 'false');
  await todoToggle.click();
  await page.locator('[data-list-task="a"]').waitFor();
  assert.equal(await todoToggle.getAttribute('aria-expanded'), 'true');

  // Add a second Level 2 root task inside `todo` using category header hover `+`.
  await page.getByRole('button', { name: '在待办中添加待办', exact: true }).click();
  const catInput = page.getByRole('textbox', { name: '添加待办', exact: true });
  await catInput.fill('同组第二个根任务');
  await catInput.press('Enter');
  const secondRootBtn = page.getByRole('button', {
    name: '任务详情：同组第二个根任务',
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
  const firstRootBtn = page.getByRole('button', { name: '任务详情：整理本周笔记', exact: true });
  await firstRootBtn.focus();
  await page.keyboard.press('Tab');
  assert.equal(await page.locator('[data-list-task="a"]').getAttribute('data-level'), '2');

  // Collapse Level 2 task's subtasks and re-expand them.
  const subToggle = page.getByRole('button', { name: '收起子任务：整理本周笔记', exact: true });
  await subToggle.click();
  await page.locator('[data-list-task="a"] .task-list-subtasks').waitFor({ state: 'detached' });
  await page.getByRole('button', { name: '展开子任务：整理本周笔记', exact: true }).click();
  await page.locator('[data-list-task="a"] .task-list-subtasks').waitFor();

  // Add another Level 3 subtask directly via Level 2 row `+` button.
  await page.getByRole('button', { name: '添加子任务：整理本周笔记', exact: true }).click();
  const subInput = page.getByRole('textbox', { name: '添加子任务', exact: true });
  await subInput.fill('直接添加的子任务');
  await subInput.press('Enter');
  await page.getByRole('button', { name: '任务详情：直接添加的子任务', exact: true }).waitFor();
  assert.equal(
    await page.locator('[data-list-task="a"] .task-list-subtasks [data-level="3"]').count(),
    2,
  );

  // Shift+Tab outdents a Level 3 subtask back to Level 2.
  const directSubBtn = page.getByRole('button', {
    name: '任务详情：直接添加的子任务',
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
  await page.getByRole('button', { name: '任务详情：同组第二个根任务', exact: true }).click();
  const dialog = page.getByRole('dialog');
  await dialog.getByLabel('分组', { exact: true }).selectOption('doing');
  await dialog.getByRole('button', { name: '保存', exact: true }).click();
  await page
    .locator('[data-task-group="doing"]')
    .getByRole('button', { name: '任务详情：同组第二个根任务', exact: true })
    .waitFor();
  assert.equal(await page.locator('[data-list-task="a"] .task-list-subtasks').count(), 0);
  const ops = await page.evaluate(() => writes.map((w) => w.op));
  assert.ok(ops.includes('collapse'));
});

async function loadProgress(page) {
  await page.evaluate(() => {
    const [first, second, child] = state.store.tasks;
    first.fields.notes = '正在抽查旧回答\n无需介入';
    child.fields.parentId = second.id;
    child.fields.column = second.fields.column;
    const modules = ['running', 'pending', 'blocked', 'waiting', 'done', 'deferred'].map(
      (status, i) => ({
        id: 'm' + i,
        title: ['核验正文', '对照编号', '取样', '回执', '整理记录', '全量核对'][i],
        status,
        owner: i === 0 ? 'Agent A' : '',
        step: i === 0 ? '改查回执' : '动作 ' + i,
        changes:
          i === 0
            ? [
                { reason: '缺少编号', step: '查本地缓存' },
                { reason: '缓存截断', step: '改查回执' },
              ]
            : [],
      }),
    );
    modules[0].next = { title: '全量重扫', deferred: false, edited: false };
    state.store.progress = {
      a: { threadId: 'thread', runId: 'run', modules },
      c: { threadId: 'thread', runId: 'child', modules },
      missing: { threadId: 'thread', runId: 'missing', modules },
    };
    state.store.revision++;
    window.remount();
    window.dispatchEvent(new Event('focus'));
  });
  await page.getByRole('list', { name: '模块清单：整理本周笔记', exact: true }).waitFor();
}

test('progress belongs only to its root, with status glyphs, module-local turns and one Reminders summary', async (t) => {
  const page = await fixture(t);
  const settingsPage = readFileSync('target/web/index.html', 'utf8');
  for (const [, href] of settingsPage.matchAll(/<link rel="stylesheet"[^>]*href="([^"]+)"/g)) {
    await page.addStyleTag({ content: readFileSync(`target/web${href}`, 'utf8') });
  }
  assert.equal(await page.locator('.task-progress').count(), 0);
  assert.equal(
    await page.getByRole('region', { name: '长任务摘要' }).getByRole('listitem').count(),
    0,
  );
  await loadProgress(page);
  const root = page.locator('[data-list-task="a"]');
  const modules = root.locator('.task-progress-module');
  const module = modules.first();
  const summary = page.getByRole('region', { name: '长任务摘要' });
  await summary.getByRole('img', { name: '未完成' }).waitFor();
  assert.equal(await summary.locator('[data-progress-status], [data-icon="check"]').count(), 0);
  assert.equal(await summary.getByRole('listitem').count(), 1);
  assert.equal(await summary.getByText('正在抽查旧回答\n无需介入').count(), 1);
  assert.equal(await page.locator('.task-progress').count(), 1);
  assert.equal(await modules.count(), 6);
  assert.deepEqual(
    await modules
      .locator('.task-progress-head > svg')
      .evaluateAll((nodes) => nodes.map((n) => n.getAttribute('aria-label'))),
    ['运行中', '待开始', '受阻', '等待中', '已完成', '已暂缓'],
  );
  assert.doesNotMatch(
    await root.locator('.task-progress').innerText(),
    /运行中|待开始|受阻|等待中|已完成|已暂缓/,
  );
  assert.equal(await module.getByText('改查回执', { exact: true }).count(), 1);
  assert.ok(await module.getByText('缓存截断').isVisible());
  assert.equal(await module.getByText('缺少编号').isVisible(), false);
  const heading = module.getByRole('button', { name: /核验正文/ });
  await heading.press('Enter');
  assert.ok(await module.getByText('缺少编号').isVisible());
  assert.ok(await module.getByRole('list', { name: '之前的转向：核验正文' }).isVisible());
  assert.equal(await summary.getByText('缓存截断').count(), 0);
  for (const width of [240, 320, 736]) {
    await page
      .locator('main.csw-workbench-pane')
      .evaluate((n, width) => (n.style.width = width + 'px'), width);
    const geometry = await module.evaluate((n) => {
      const status = n.querySelector('.task-progress-head > svg').getBoundingClientRect();
      const title = n.querySelector('strong').getBoundingClientRect();
      const reason = n.querySelector('.task-progress-change').getBoundingClientRect();
      const arrow = n.querySelector('.task-progress-turn svg').getBoundingClientRect();
      return {
        before: status.right <= title.left,
        aligned: Math.abs(reason.left - title.left) < 1,
        below: arrow.top > title.top,
        fits: n.scrollWidth <= n.clientWidth,
      };
    });
    assert.deepEqual(
      geometry,
      { before: true, aligned: true, below: true, fits: true },
      String(width),
    );
  }
  await page.evaluate(() => window.language('en'));
  await module.getByRole('img', { name: 'Running' }).waitFor();
  const englishSummary = page.getByRole('region', { name: 'Long task summaries' });
  await englishSummary.getByRole('heading', { name: 'Long task summaries' }).waitFor();
  assert.equal(await englishSummary.getByText('正在抽查旧回答\n无需介入').count(), 1);
  assert.equal(await page.evaluate(() => writes.length), 0);
  await page.getByRole('button', { name: 'Collapse task contents: 整理本周笔记' }).click();
  await root.locator('.task-progress').waitFor({ state: 'detached' });
  await page.getByRole('button', { name: 'Expand task contents: 整理本周笔记' }).click();
  await root.locator('.task-progress').waitFor();
});

test('module next step saves scoped guidance, preserves failed or stale drafts, and follows the root into history', async (t) => {
  const page = await fixture(t);
  await loadProgress(page);
  const module = page.locator('[data-list-task="a"] .task-progress-module').first();
  await module.getByRole('button', { name: /核验正文/ }).click();
  const btn = (name) => module.getByRole('button', { name, exact: true });
  await btn('暂缓计划').click();
  await btn('恢复计划').waitFor();
  assert.equal(
    await module.locator('.task-progress-plan').getByRole('img', { name: '已暂缓' }).count(),
    1,
  );
  await btn('恢复计划').click();
  await btn('修改下一步').click();
  const input = module.getByRole('textbox', { name: '下一步计划' });
  await input.fill('   ');
  assert.equal(await btn('保存').isDisabled(), true);
  await input.fill('先核验五条');
  await page.evaluate(() => (window.failSave = true));
  await input.press('Enter');
  await page.getByRole('alert').filter({ hasText: '合成保存失败' }).first().waitFor();
  assert.equal(await input.inputValue(), '先核验五条');
  await page.evaluate(() => (window.failSave = false));
  await btn('保存').click();
  await input.waitFor({ state: 'detached' });
  await page
    .getByRole('region', { name: '长任务摘要' })
    .getByText('摘要 · 先核验五条', { exact: true })
    .waitFor();
  assert.deepEqual(
    await page.evaluate(() =>
      writes.map(({ op, id, module, title, deferred, revision }) => [
        op,
        id,
        module,
        title,
        deferred,
        revision,
      ]),
    ),
    [
      ['progressGuidance', 'a', 'm0', '全量重扫', true, 2],
      ['progressGuidance', 'a', 'm0', '全量重扫', false, 3],
      ['progressGuidance', 'a', 'm0', '先核验五条', false, 4],
      ['progressGuidance', 'a', 'm0', '先核验五条', false, 4],
    ],
  );
  await btn('修改下一步').click();
  await input.fill('尚未提交');
  await page.evaluate(() => {
    state.store.progress.a.modules[0].next.title = '其他窗口的计划';
    state.store.revision++;
    window.dispatchEvent(new Event('focus'));
  });
  await module.getByRole('alert').filter({ hasText: '计划已更新' }).waitFor();
  assert.equal(await btn('保存').isDisabled(), true);
  assert.equal(await input.inputValue(), '尚未提交');
  await input.press('Escape');
  await module.getByText('其他窗口的计划', { exact: false }).first().waitFor();
  await page.getByRole('checkbox', { name: '完成任务：整理本周笔记' }).click();
  await page.getByRole('button', { name: '查看已完成' }).click();
  await module.getByRole('button', { name: /核验正文/ }).click();
  await page
    .getByRole('region', { name: '长任务摘要' })
    .getByRole('img', { name: '已完成' })
    .waitFor();
  const completedSummary = page.getByRole('region', { name: '长任务摘要' });
  assert.equal(await completedSummary.locator('[data-progress-status]').count(), 0);
  assert.equal(
    await completedSummary.getByRole('img', { name: '已完成' }).locator('svg').count(),
    1,
  );
  assert.ok(await btn('修改下一步').isDisabled());
  assert.ok(await page.getByRole('checkbox', { name: '恢复任务：整理本周笔记' }).isVisible());
});

test('summary-only Reminders sync works with no tasks and locks the same list as full sync', async (t) => {
  const page = await fixture(t);
  await page.evaluate(() => {
    state.store.tasks = [];
    state.store.bindings.calendarId = 'bound';
    window.dispatchEvent(new Event('focus'));
  });
  const settings = page.locator('#settings');
  const summaries = settings.locator('#progress-sync-enabled');
  const all = settings.locator('#reminders-enabled');
  const list = settings.getByRole('combobox', { name: '同步列表' });
  await settings.getByRole('button', { name: '刷新列表' }).click();
  await list.waitFor();
  assert.equal(await list.isEnabled(), true);
  assert.equal(await summaries.getAttribute('aria-checked'), 'false');
  await summaries.click();
  await settings.getByText('仅同步长任务摘要，每个长任务对应一条提醒。').waitFor();
  assert.equal(await all.getAttribute('aria-checked'), 'false');
  assert.equal(await list.isDisabled(), true);
  assert.deepEqual(await page.evaluate(() => writes.filter((w) => w.op === 'modules')), [
    { op: 'modules', revision: 1, progressSyncEnabled: true },
  ]);
  await all.click();
  await settings.getByText('长任务摘要随全部任务同步。').waitFor();
  assert.equal(await summaries.isDisabled(), true);
  assert.equal(await summaries.getAttribute('aria-checked'), 'true');
  await all.click();
  await settings.getByText('仅同步长任务摘要，每个长任务对应一条提醒。').waitFor();
  assert.equal(await summaries.isEnabled(), true);
  await summaries.click();
  await settings.getByText('打开后只同步长任务摘要，普通待办保留在本地。').waitFor();
  assert.equal(await list.isEnabled(), true);
  await all.click();
  await settings.getByText('长任务摘要随全部任务同步。').waitFor();
  assert.equal(await summaries.getAttribute('aria-checked'), 'true');
  assert.equal(await page.evaluate(() => state.store.progressSyncEnabled), false);
  await all.click();
  await settings.getByText('打开后只同步长任务摘要，普通待办保留在本地。').waitFor();
  assert.equal(await summaries.getAttribute('aria-checked'), 'false');
  await page.evaluate(() => (window.failSave = true));
  await summaries.click();
  await page.getByRole('alert').filter({ hasText: '合成保存失败' }).waitFor();
  assert.equal(await summaries.getAttribute('aria-checked'), 'false');
  assert.equal(await all.getAttribute('aria-checked'), 'false');
});

async function appleFixture(t) {
  const page = await fixture(t);
  await loadProgress(page);
  await page.evaluate(() => {
    const store = state.store;
    store.bindings = { calendarId: 'default', allLists: false };
    const list = (id, title, group, writable = true, sections = []) => ({
      id,
      title,
      group,
      writable,
      sourceTitle: 'iCloud',
      sections,
    });
    store.appleLists = [
      list('default', '任务收件箱', 'Project'),
      list('errands', '待采购', '日常', true, [{ id: 'next', title: '本周' }]),
      list('empty', '空列表', '日常', true, [{ id: 'next', title: '同名分区 ID' }]),
      list('shared', '共享只读', null, false),
      list('elsewhere', '其他列表', null),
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
    // The root summary has no remote yet. Its destination is the bound list.
    const [, b, c, d, e] = store.tasks;
    c.fields.parentId = null;
    delete store.progress.c;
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
  const scope = page.getByRole('switch', { name: '全部提醒事项列表' });
  await scope.click();
  await page.getByRole('region', { name: 'Project', exact: true }).waitFor();
  return { page, scope };
}

test('all Apple lists follow the stored scope, preserve real sections and keep creation list-scoped', async (t) => {
  const { page, scope } = await appleFixture(t);
  const region = (name) => page.getByRole('region', { name, exact: true });
  const list = region('待采购');
  const bucket = list.getByRole('region', { name: '本周' });
  const root = region('Project')
    .getByRole('region', { name: '任务收件箱' })
    .locator('[data-list-task="a"]');
  await root.getByRole('list', { name: '模块清单：整理本周笔记' }).waitFor();
  assert.equal(await page.locator('#board-groups').isVisible(), false);
  assert.equal(await page.getByRole('combobox', { name: '默认列表' }).inputValue(), 'default');
  assert.equal(await region('日常').getByRole('region', { name: '空列表' }).isVisible(), true);
  assert.equal(await region('其他列表').isVisible(), true);
  assert.equal(await bucket.locator('[data-list-task="b"]').count(), 1);
  assert.equal(await bucket.locator('.task-group-add').count(), 0);
  assert.equal(
    await region('共享只读').locator('[data-apple-level=section], .task-group-add').count(),
    0,
  );
  await region('日常').getByRole('button', { name: '日常', exact: true }).click();
  assert.equal(await list.isVisible(), false);
  await region('日常').getByRole('button', { name: '日常', exact: true }).click();

  const add = page.getByRole('textbox', { name: '添加待办', exact: true });
  await list.getByRole('button', { name: '在待采购中添加待办' }).click();
  await add.fill('给采购列表的待办');
  await add.press('Enter');
  await list.getByRole('button', { name: '任务详情：给采购列表的待办' }).waitFor();
  assert.equal(await bucket.getByText('给采购列表的待办').count(), 0);
  await page.getByRole('button', { name: '添加待办', exact: true }).click();
  await add.fill('默认待办');
  await add.press('Enter');
  await region('任务收件箱').getByRole('button', { name: '任务详情：默认待办' }).waitFor();
  assert.deepEqual(
    await page.evaluate(() =>
      writes.filter((w) => w.op === 'create').map((w) => w.fields.calendarId),
    ),
    ['errands', 'default'],
  );
  assert.deepEqual(await page.evaluate(() => writes.filter((w) => w.op === 'syncScope')), [
    { revision: 3, op: 'syncScope', allLists: true },
  ]);

  await page.evaluate(() => window.remount({}));
  await bucket.locator('[data-list-task="b"]').waitFor();
  assert.equal(await scope.getAttribute('aria-checked'), 'true');
  for (const width of [240, 320]) {
    const pane = page.locator('main.csw-workbench-pane');
    await pane.evaluate((n, width) => (n.style.width = width + 'px'), width);
    assert.equal(await root.evaluate((n) => n.scrollWidth <= n.clientWidth), true);
    assert.equal(
      await page.locator('.task-list').evaluate((n) => n.scrollWidth <= n.clientWidth),
      true,
    );
  }
  await root.getByRole('checkbox').click();
  await page.getByRole('button', { name: '查看已完成' }).click();
  await root.getByRole('list', { name: '模块清单：整理本周笔记' }).waitFor();
  assert.equal(await bucket.locator('[data-list-task="d"]').count(), 1);
  assert.equal(
    await region('任务收件箱').locator('[data-list-task="e"]').getByRole('checkbox').isDisabled(),
    true,
  );
  await root.getByRole('checkbox', { name: '恢复任务：整理本周笔记' }).click();
  await root.waitFor({ state: 'detached' });
  await page.evaluate(() => window.dispatchEvent(new Event('focus')));
  await page
    .getByRole('region', { name: '长任务摘要' })
    .getByRole('img', { name: '未完成' })
    .waitFor({ state: 'attached' });
  await scope.click();
  await page.locator('[data-apple-level]').first().waitFor({ state: 'detached' });
  assert.equal(await page.locator('[data-list-task="d"]').count(), 0);
  await page.getByRole('button', { name: '返回待办' }).click();
  await page.locator('[data-task-group=todo] [data-list-task=a]').waitFor();
  assert.equal(await page.locator('[data-list-task=b],[data-list-task=c]').count(), 0);
  assert.equal(await page.getByText('给采购列表的待办', { exact: true }).count(), 0);
  assert.equal(await page.locator('#board-groups').isVisible(), true);
  await scope.click();
  await bucket.locator('[data-list-task="b"]').waitFor();
  assert.equal(await region('共享只读').locator('[data-list-task=c]').count(), 1);
});

test('Apple list edits keep the native identity, respect read-only lists and retain matching cached sections', async (t) => {
  const { page } = await appleFixture(t);
  const row = (id) => page.locator('[data-list-task="' + id + '"]');
  await row('b')
    .getByRole('button', { name: /任务详情/ })
    .click();
  const dialog = page.getByRole('dialog');
  assert.equal(await dialog.getByLabel('分组', { exact: true }).count(), 0);
  await dialog.getByLabel('备注').fill('采购备注');
  await dialog.getByRole('button', { name: '保存', exact: true }).click();
  await dialog.waitFor({ state: 'hidden' });
  assert.equal(await page.evaluate(() => writes.at(-1).expectedTask.remote.calendarId), 'errands');
  assert.equal(await page.evaluate(() => writes.at(-1).fields.notes), '采购备注');
  assert.equal(await row('c').getByRole('checkbox').isDisabled(), true);
  await row('c')
    .getByRole('button', { name: /任务详情/ })
    .click();
  assert.equal(await dialog.getByLabel('标题').isDisabled(), true);
  assert.equal(await dialog.getByRole('button', { name: '保存', exact: true }).isDisabled(), true);
  await dialog.getByRole('button', { name: '返回' }).click();
  await page.evaluate(() => {
    state.store.appleSectionsFresh = false;
    state.store.revision++;
    window.remount({});
  });
  const list = page.getByRole('region', { name: '待采购', exact: true });
  await list.locator('[data-list-task=b]').waitFor();
  const cached = list.getByRole('region', { name: '本周' });
  assert.equal(await cached.locator('[data-list-task=b]').count(), 1);
  assert.equal(
    await cached.getByRole('button', { name: '本周' }).getAttribute('title'),
    '上次读取的分区归属',
  );
  assert.equal(await page.locator('[data-apple-level=list]').count(), 5);
  await page.getByRole('button', { name: '搜索任务' }).click();
  await page.locator('.board-search').fill('采购备注');
  await row('a').waitFor({ state: 'detached' });
  assert.equal(await page.locator('[data-apple-level=list]').count(), 1);
  await page.evaluate(() => window.language('en'));
  await page.getByRole('switch', { name: 'All Reminders lists' }).waitFor();
  assert.equal(await list.isVisible(), true);
});
