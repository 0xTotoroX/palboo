/* [INPUT]: Actual feature shell, Board and an isolated revision-checked task service.
 * [OUTPUT]: Tree drops, clipboard and history, guarded indentation and completion, single-paint branches at host zoom, semantic icon and circle alignment, scoped input, attachments and chat drops.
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
import {surfaceStyle} from './ui/surfaces/theme/appearance';
window.sharedFrost = theme => surfaceStyle({theme,surface:{theme:'frosted',liquidVariant:'regular'}});
import{setLocale}from'./ui/shared/i18n';import{iconSvg}from'./ui/shared/icons';
import { installNextDrop } from './ui/codex/next-drop';
import { previewCompletion,previewRelocate } from './ui/shared/demo-state';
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
    loadTaskImage: ref=>window.loadTaskImage?.(ref),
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
   if(data.action==='createList'){
     const group=state.store.appleCatalogAccounts[0].groups.find(g=>g.id===data.targetGroupId);
     if(!group)throw Error('Unknown destination group');
     const id=crypto.randomUUID().toUpperCase();
     state.store.appleLists.push({...list,id,title:data.title,groupId:group.id,group:group.name,sections:[]});
     state.store.appleCatalogAccounts[0].listIds.push(id);state.store.revision++;
     return {id:id.toLowerCase()};
   }
   if(data.action==='createSection'){
     const id=crypto.randomUUID();
     list.sections.push({id,title:data.title});
     state.store.revision++;
     return {id};
   }
   if(data.action==='renameSection'){
     const sec=list.sections.find(s=>s.id===data.sectionId);
     if(!sec||sec.title!==data.expectedTitle)throw Error('Stale section');
     sec.title=data.title;
   }else if(data.action==='renameGroup'){
     const group=state.store.appleCatalogAccounts[0].groups.find(item=>item.id===data.groupId);
     if(!group||group.name!==data.expectedTitle) throw Error('Stale group');
     group.name=data.title;
     for(const item of state.store.appleLists)if(item.groupId===group.id)item.group=data.title;
   }else if(data.action==='renameList'&&list.title===data.expectedTitle) list.title=data.title;
   else throw Error('Unexpected hierarchy command');
   state.store.revision++;
   return {id:data.groupId??list.id};
 }
 else if(data.op==='relocate'){previewRelocate(state.store,data);}
 else if(data.op==='update'){const t=state.store.tasks.find(t=>t.id===data.id);if(JSON.stringify(t)!==JSON.stringify(data.expectedTask))throw Error('合成任务已更新');const prevCol=t.fields.column;previewCompletion(state.store,t,data.fields.completed,data.recompleteParent);t.fields=structuredClone(data.fields);if(t.fields.column!==prevCol&&!t.fields.parentId){state.store.tasks.forEach(c=>{if(c.fields.parentId===t.id)c.fields.column=t.fields.column;});}if(typeof data.archived==='boolean'){t.archived=data.archived;if(data.archived)state.store.tasks.forEach(c=>{if(c.fields.parentId===t.id)c.fields.parentId=null;});}}
 else if(data.op==='create'){const nextFields=structuredClone(data.fields);const added={...task('new-'+state.store.revision,'new'),fields:nextFields};
 if(data.sectionId){
  const list=state.store.appleLists.find(l=>l.id===data.fields.calendarId);
  if(!list.sections.some(section=>section.id===data.sectionId))throw Error('Unknown section');
  state.store.pendingSections={...state.store.pendingSections,[added.id]:{listId:list.id,sectionId:data.sectionId,review:false}};
 }
 state.store.tasks.push(added);}
 else if(data.op==='remove'){state.store.tasks=state.store.tasks.filter(t=>t.id!==data.id);state.store.tasks.forEach(c=>{if(c.fields.parentId===data.id)c.fields.parentId=null;});}
 else throw Error('Unexpected task command');state.store.revision++;return snapshot();}
window.boardReads=0;const request=async data=>{if(data.op==='read'){boardReads++;if(window.holdBoardRead)await new Promise(r=>window.releaseBoardRead=r);return snapshot();}if(data.op==='action' && data.data?.op==='nativeTasks' && window.nativeCommand)return nativeCommand(data.data);if(data.op==='action')return command(data.data);if(data.op==='save')entry.view=structuredClone(data.view);if(data.op.startsWith('drag-'))return desktopDrag(data);return {};};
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
async function taskAction(page, title, item) {
  const target = page.getByRole('button', { name: title, exact: true });
  if (item === '任务详情') return target.dblclick();
  if (item === '添加子任务') return target.locator('..').locator('.task-list-subtask-add').click();
  assert.equal(item, '上移待办');
  return target.press('Alt+ArrowUp');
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
    await taskAction(page, '整理本周笔记', '任务详情');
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
  await page.getByRole('button', { name: '后台修订', exact: true }).waitFor();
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
  await page.getByRole('button', { name: '等待最新版本', exact: true }).waitFor();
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
  const assertSolidCircle = async (row) => {
    const circle = row.locator('.task-list-circle');
    assert.equal(await circle.locator('svg').count(), 0);
    const style = await circle.evaluate(async (el) => {
      await Promise.all(el.getAnimations().map((animation) => animation.finished));
      const s = getComputedStyle(el);
      return [s.backgroundColor, s.borderRadius];
    });
    assert.notEqual(style[0], 'rgba(0, 0, 0, 0)');
    assert.equal(style[1], '50%');
  };
  await assertSolidCircle(checkedRow);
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
  await assertSolidCircle(page.locator('[data-list-task=b]'));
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
  await input.press('Meta+Enter');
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
  const open = (title) => taskAction(page, title, '任务详情');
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
      .locator('[data-board-list=todo] .board-list-name')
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
  const childAdd = page.getByRole('button', { name: '添加子任务：整理本周笔记' });
  assert.equal(await childAdd.evaluate((n) => getComputedStyle(n).opacity), '1');
  await childAdd.tap();
  await page.getByRole('textbox', { name: '添加子任务', exact: true }).waitFor();
  await childAdd.tap();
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
  await taskAction(page, '整理本周笔记', '任务详情');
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
    return {
      paddingLeft: s.paddingLeft,
      indent: getComputedStyle(el.closest('.board-list-content')).paddingLeft,
      line: getComputedStyle(el, '::before').width,
    };
  });
  assert.equal(subStyle.paddingLeft, subStyle.indent);
  assert.equal(subStyle.line, '1px');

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
  await taskAction(page, '整理本周笔记', '添加子任务');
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
  await taskAction(page, '同组第二个根任务', '任务详情');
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
  const back = page.locator('.board-group-home');
  if (await back.isVisible()) await back.click();
  if (label === '全部') {
    await page.locator('[data-board-overview]').waitFor();
    return;
  }
  await page
    .locator('[data-board-group] > .task-group-toggle')
    .getByText(label, { exact: true })
    .dblclick();
  await page.locator('.board-group-current').getByText(label, { exact: true }).waitFor();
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
  await page.locator('[data-board-overview]').waitFor();
  assert.equal(
    await page.locator('.board-group-current, .board-group-trigger, .board-group-menu').count(),
    0,
  );
  if (!all) await selectGroup(page, 'Project');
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
  assert.ok(await group.locator('[data-list-task]').first().isVisible());
  assert.equal(await group.locator('.board-title-editor').count(), 0);
  await group.locator('.board-group-fold').click();
  assert.ok(!(await group.locator('[data-list-task]').first().isVisible()));
  await group.locator('.board-group-fold').press('ArrowRight');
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
  await group('日常').locator('..').locator(':scope > .board-group-fold').press('ArrowLeft');
  assert.equal(await dir.locator('[data-board-entry=errands]').isVisible(), false);
  assert.equal(await dir.locator('[data-board-entry=default]').isVisible(), true);
  await group('日常').locator('..').locator(':scope > .board-group-fold').press('ArrowRight');
  const bucket = page.getByRole('region', { name: '本周', exact: true });
  const x = async (locator) => (await locator.boundingBox()).x;
  const heading = (id) => page.locator(`[data-board-list=${id}] .board-list-name`);
  for (const width of [240, 380]) {
    await page.locator('.csw-workbench-pane').evaluate((n, w) => (n.style.width = w + 'px'), width);
    const groupText = await x(group('日常').locator('.task-group-title'));
    const listText = await x(heading('errands'));
    const sectionText = await x(bucket.locator('.task-group-title'));
    const taskText = await x(bucket.locator('.task-list-title'));
    assert.equal(await x(heading('shared')), listText);
    const textOffset = await heading('default').evaluate((n) => {
      const range = document.createRange();
      range.selectNodeContents(n);
      return range.getBoundingClientRect().left - n.getBoundingClientRect().left;
    });
    assert.ok(Math.abs(textOffset) < 1);
    assert.equal(await x(heading('default')), listText);
    for (const indent of [listText - groupText, sectionText - listText, taskText - sectionText])
      assert.ok(
        indent >= 16 && indent <= 22 && Math.abs(indent - (listText - groupText)) < 1,
        JSON.stringify({ width, indent }),
      );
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
  await page.getByRole('button', { name: '给采购列表的待办', exact: true }).waitFor();
  assert.equal(await bucket.getByText('给采购列表的待办').count(), 0);
  await taskAction(page, '确认 Palboo 更新', '添加子任务');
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
  const project = list.getByRole('button', { name: /群组：Project$/ });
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
  const daily = page.getByRole('button', { name: /群组：日常$/ });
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
  await page.locator('[data-list-task=c] .task-list-title').dblclick();
  const dialog = page.getByRole('dialog');
  assert.ok(await dialog.getByLabel('标题', { exact: true }).isDisabled());
  assert.ok(await dialog.getByRole('button', { name: '保存', exact: true }).isDisabled());
  await dialog.getByRole('button', { name: '关闭任务详情', exact: true }).click();
  await taskAction(page, '确认 Palboo 更新', '任务详情');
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
  assert.ok(await page.getByRole('button', { name: '日常', exact: true }).isVisible());
  assert.ok(
    await page
      .locator('.board-group-fold')
      .and(page.getByRole('button', { name: /群组：日常$/ }))
      .isDisabled(),
  );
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

test('both group handles keep list boundaries, exact wording and original notes without empty headings', async (t) => {
  const page = await appleFixture(t, { all: false });
  const longTitle =
    '相册  顶部图标、Pin 和返回键，' + '这几点要一起考虑。'.repeat(24) + '先讨论，不修改。';
  const notes = '  保留开头空格\n\n下一行有 **原文** 和 [链接](https://example.org)  ';
  await page.evaluate(
    ({ longTitle, notes }) => {
      const store = state.store;
      const [first, second, empty] = store.appleLists;
      first.title = '相册';
      Object.assign(second, {
        title: '作品集',
        group: first.group,
        groupId: first.groupId,
        sections: [],
      });
      Object.assign(empty, { group: first.group, groupId: first.groupId });
      Object.assign(store.tasks[0].fields, { title: longTitle, notes });
      Object.assign(store.tasks[1].fields, { title: '检查移动端布局', notes: '' });
      enableTaskDrop();
    },
    { longTitle, notes },
  );
  const editor = page.getByRole('textbox', { name: '聊天输入框' });
  const first =
    '## 相册\n\n- ' +
    longTitle +
    '\n  ' +
    notes.replaceAll('\n', '\n  ') +
    '\n  - 补查来源\n    notes-child\n- 校验交付\n  notes-peer';
  const second = '## 作品集\n\n- 检查移动端布局';
  const expected = first + '\n\n' + second;
  const trigger = page.locator('.board-group-current');
  await trigger.dragTo(editor);
  assert.equal(await editor.inputValue(), '请处理「Project」中的待办。\n\n' + expected);
  await editor.fill('只帮我梳理');
  await trigger.dragTo(editor);
  assert.equal(await editor.inputValue(), '只帮我梳理\n\n' + expected);
  await selectGroup(page, '全部');
  await editor.fill('');
  await page
    .locator('[data-board-group] > .task-group-toggle')
    .filter({ hasText: 'Project' })
    .dragTo(editor);
  assert.equal(await editor.inputValue(), '请处理「Project」中的待办。\n\n' + expected);
  assert.deepEqual(await page.evaluate(() => [writes, sent]), [[], []]);
});

test('Markdown scopes retain sections, a child inherits its parent section, cross-list selection follows the display', async (t) => {
  const page = await appleFixture(t, { all: false });
  await page.evaluate(() => {
    const store = state.store;
    const [first, second] = store.appleLists;
    first.sections = [
      { id: 'next', title: '校对' },
      { id: 'empty', title: '没有任务' },
    ];
    Object.assign(second, { group: first.group, groupId: first.groupId });
    const parent = store.tasks[0];
    parent.remote = {
      id: 'remote-a',
      calendarId: first.id,
      fields: structuredClone(parent.fields),
    };
    store.appleSections['remote-a'] = 'next';
    enableTaskDrop();
  });
  const editor = page.getByRole('textbox', { name: '聊天输入框' });
  const list = page.locator('[data-board-list=default]');
  const section = list.locator('.task-group-toggle').filter({ hasText: '校对' });
  const parent = page.getByRole('button', { name: '整理本周笔记', exact: true });
  const child = page.getByRole('button', { name: '补查来源', exact: true });
  const second = page.getByRole('button', { name: '确认 Palboo 更新', exact: true });
  const intro = '请处理以下待办。\n\n';
  const listHeading = '## 任务收件箱\n\n';
  const sectionHeading = '### 校对\n\n';
  const family = '- 整理本周笔记\n  notes-a\n  - 补查来源\n    notes-child';
  const sectionBody = listHeading + sectionHeading + family;
  const firstList = listHeading + '- 校验交付\n  notes-peer\n\n' + sectionHeading + family;
  const otherList = '## 待采购\n\n### 本周\n\n- 确认 Palboo 更新\n  notes-b';
  await page.locator('.board-group-current').dragTo(editor);
  assert.equal(
    await editor.inputValue(),
    '请处理「Project」中的待办。\n\n' + firstList + '\n\n' + otherList,
  );
  for (const [handle, body] of [
    [list.locator('.board-list-name'), firstList],
    [section, sectionBody],
    [parent, sectionBody],
    [child, listHeading + sectionHeading + '- 补查来源\n  notes-child'],
    [second, otherList],
  ]) {
    await editor.fill('');
    await handle.dragTo(editor);
    assert.equal(await editor.inputValue(), intro + body);
  }
  await editor.fill('已有的要求');
  await second.click({ modifiers: ['Meta'] });
  await child.click({ modifiers: ['Meta'] });
  await child.dragTo(editor);
  assert.equal(
    await editor.inputValue(),
    '已有的要求\n\n' + listHeading + sectionHeading + '- 补查来源\n  notes-child\n\n' + otherList,
  );
  assert.deepEqual(await page.evaluate(() => [writes, sent]), [[], []]);
});

test('same-name lists and groups keep separate identities without copying account labels into the draft', async (t) => {
  const page = await appleFixture(t, { all: false });
  await page.evaluate(() => {
    const store = state.store;
    const [first, other] = store.appleLists;
    Object.assign(other, {
      title: first.title,
      group: first.group,
      groupId: first.groupId,
      source: 'account-b',
      sections: [],
    });
    store.appleCatalogAccounts[0].listIds = store.appleCatalogAccounts[0].listIds.filter(
      (id) => id !== other.id,
    );
    store.appleCatalogAccounts.push({
      name: 'iCloud',
      listIds: [other.id],
      groups: [{ id: first.groupId, name: first.group }],
    });
    enableTaskDrop();
  });
  const editor = page.getByRole('textbox', { name: '聊天输入框' });
  const trigger = page.locator('.board-group-current');
  await trigger.dragTo(editor);
  const firstDraft = await editor.inputValue();
  assert.match(firstDraft, /^请处理「Project」中的待办。\n\n## 任务收件箱/);
  assert.doesNotMatch(firstDraft, /account-|确认 Palboo 更新/);
  await selectGroup(page, '全部');
  await editor.fill('');
  await page
    .locator('[data-board-group] > .task-group-toggle')
    .filter({ hasText: 'account-b' })
    .dragTo(editor);
  assert.equal(
    await editor.inputValue(),
    '请处理「Project」中的待办。\n\n## 任务收件箱\n\n- 确认 Palboo 更新\n  notes-b',
  );
  await editor.fill('已有要求');
  const a = page.getByRole('button', { name: '校验交付', exact: true });
  const b = page.getByRole('button', { name: '确认 Palboo 更新', exact: true });
  await b.click({ modifiers: ['Meta'] });
  await a.click({ modifiers: ['Meta'] });
  await a.dragTo(editor);
  assert.equal(
    await editor.inputValue(),
    '已有要求\n\n## 任务收件箱\n\n- 校验交付\n  notes-peer\n\n## 任务收件箱\n\n- 确认 Palboo 更新\n  notes-b',
  );
  assert.deepEqual(await page.evaluate(() => [writes, sent]), [[], []]);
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
    assert.match(message, /^请处理以下待办。\n\n## 待办\n\n- /);
    for (const pattern of included) assert.match(message, pattern);
    for (const pattern of excluded) assert.doesNotMatch(message, pattern);
  }
  await editor.fill(' \n\n');
  await parent.dragTo(editor);
  assert.match(await editor.inputValue(), /^请处理以下待办。\n\n## 待办\n\n- /);
  await editor.fill('原草稿');
  await parent.dragTo(editor);
  assert.equal(
    await editor.inputValue(),
    '原草稿\n\n## 待办\n\n- 整理本周笔记\n  notes-a\n  - 补查来源\n    notes-child',
  );
  await child.dragTo(editor);
  assert.equal((await editor.inputValue()).includes('请处理'), false);
  assert.equal(await page.evaluate(() => sent.length), 0);
  await child.dragTo(page.locator('nav button'));
  assert.equal(await page.evaluate(() => sent.length), 0);
  assert.deepEqual(await page.evaluate(() => writes), []);
});

test('Command-click toggles exact rows, preserving visible order, completion and plain title editing', async (t) => {
  const page = await fixture(t);
  await page.evaluate(() => enableTaskDrop());
  const editor = page.getByRole('textbox', { name: '聊天输入框' });
  const title = (id) => page.locator(`[data-list-task="${id}"] > .task-list-row .task-list-title`);
  const picked = page.locator('.task-list-title[aria-pressed=true]');
  const command = { modifiers: ['Meta'] };
  await title('peer').click(command);
  await title('a').click(command);
  await title('child').click(command);
  await title('child').click(command);
  assert.deepEqual(await picked.allTextContents(), ['整理本周笔记', '校验交付']);
  assert.equal(await page.locator('.board-title-editor:visible').count(), 0);
  assert.equal(await page.locator('[role=checkbox][aria-checked=true]').count(), 0);
  assert.notEqual(
    await title('a').evaluate(
      (node) => getComputedStyle(node.closest('.task-list-row')).backgroundColor,
    ),
    'rgba(0, 0, 0, 0)',
  );
  await title('peer').dragTo(editor);
  assert.equal(
    await editor.inputValue(),
    '请处理以下待办。\n\n## 待办\n\n- 整理本周笔记\n  notes-a\n- 校验交付\n  notes-peer',
  );
  assert.equal(await picked.count(), 0);
  await title('b').click(command);
  await title('a').click(command);
  await page.keyboard.press('Escape');
  assert.equal(await picked.count(), 0);
  await title('b').click(command);
  await editor.focus();
  assert.equal(await picked.count(), 0);
  await title('b').click(command);
  await title('b').click();
  await page.getByRole('textbox', { name: '重命名' }).waitFor();
  assert.equal(await picked.count(), 0);
  await page.keyboard.press('Escape');
  assert.deepEqual(await page.evaluate(() => [writes, sent]), [[], []]);
});

test('Shift ranges follow nested rows in either direction, exclude folded rows and allow Command extension', async (t) => {
  const page = await fixture(t);
  await page.evaluate(() => enableTaskDrop());
  const editor = page.getByRole('textbox', { name: '聊天输入框' });
  const title = (name) => page.getByRole('button', { name, exact: true });
  const parent = title('整理本周笔记');
  const child = title('补查来源');
  const peer = title('校验交付');
  const picked = page.locator('.task-list-title[aria-pressed=true]');
  await peer.click({ modifiers: ['Meta'] });
  await parent.click({ modifiers: ['Shift'] });
  assert.deepEqual(await picked.allTextContents(), [
    '整理本周笔记',
    '补查来源',
    '确认 Palboo 更新',
    '回复设计反馈',
    '校验交付',
  ]);
  await child.click({ modifiers: ['Shift'] });
  assert.equal(await picked.count(), 4);
  await parent.click({ modifiers: ['Meta'] });
  await child.dragTo(editor);
  const text = await editor.inputValue();
  assert.match(
    text,
    /- 整理本周笔记\n  notes-a\n  - 补查来源\n    notes-child\n- 确认 Palboo 更新/,
  );
  assert.equal(text.split('补查来源').length, 2);
  await page.getByRole('button', { name: /收起子任务/ }).click();
  await child.waitFor({ state: 'hidden' });
  await editor.fill('只讨论，先别改代码。\n');
  await parent.click({ modifiers: ['Meta'] });
  await title('确认 Palboo 更新').click({ modifiers: ['Shift'] });
  await parent.dragTo(editor);
  assert.equal(
    await editor.inputValue(),
    '只讨论，先别改代码。\n## 待办\n\n- 整理本周笔记\n  notes-a\n- 确认 Palboo 更新\n  notes-b',
  );
  assert.deepEqual(await page.evaluate(() => [writes.map((w) => w.op), sent]), [['collapse'], []]);
});

test('desktop selection crosses lists without assuming a project, unselected drags stay independent', async (t) => {
  const page = await fixture(t);
  await page.evaluate(() => {
    window.placement = 'desktop';
    state.store.tasks[1].fields.column = 'doing';
    state.store.tasks[1].fields.notes = 'one\n\ntwo';
    enableTaskDrop();
  });
  const editor = page.getByRole('textbox', { name: '聊天输入框' });
  const first = page.getByRole('button', { name: '整理本周笔记', exact: true });
  const last = page.getByRole('button', { name: '确认 Palboo 更新', exact: true });
  const other = page.getByRole('button', { name: '校验交付', exact: true });
  const select = async () => {
    await last.click({ modifiers: ['Meta'] });
    await first.click({ modifiers: ['Meta'] });
  };
  await select();
  await other.dragTo(editor);
  assert.equal(
    await editor.inputValue(),
    '请处理以下待办。\n\n## 待办\n\n- 校验交付\n  notes-peer',
  );
  await editor.fill('');
  await select();
  await first.dragTo(editor);
  const rows = (todo, doing) =>
    `## ${todo}\n\n- 整理本周笔记\n  notes-a\n\n## ${doing}\n\n- 确认 Palboo 更新\n  one\n  \n  two`;
  assert.equal(await editor.inputValue(), '请处理以下待办。\n\n' + rows('待办', '进行中'));
  await page.evaluate(() => window.language('en'));
  await editor.fill('');
  await select();
  await last.dragTo(editor);
  assert.equal(
    await editor.inputValue(),
    'Please handle the following tasks.\n\n' + rows('To do', 'In progress'),
  );
  await editor.fill('先讨论');
  await select();
  await last.dragTo(editor);
  assert.equal(await editor.inputValue(), '先讨论\n\n' + rows('To do', 'In progress'));
  assert.deepEqual(await page.evaluate(() => [writes, sent]), [[], []]);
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
    assert.match(await page.evaluate(() => readTaskDraft()), /^请处理以下待办。\n\n## 待办\n\n- /);
  }

  await editor.evaluate((node) => {
    node.innerHTML =
      '<p><strong>原草稿</strong><span contenteditable="false" data-attachment></span></p>';
    window.sourceAttachment = node.querySelector('[data-attachment]');
  });
  await task.dragTo(editor);
  assert.equal(
    await page.evaluate(() => readTaskDraft().replaceAll('\u00a0', ' ')),
    '原草稿\n\n## 待办\n\n- 整理本周笔记\n  notes-a\n  - 补查来源\n    notes-child',
  );
  assert.equal(await editor.locator('strong').first().textContent(), '原草稿');
  assert.equal(await page.evaluate(() => sourceAttachment.isConnected), true);

  await editor.evaluate((node) => {
    node.innerHTML = '<p><span contenteditable="false" data-attachment></span><br></p>';
    window.sourceAttachment = node.querySelector('[data-attachment]');
  });
  assert.equal(await page.evaluate(() => readTaskDraft()), '');
  await task.dragTo(editor);
  assert.match(await page.evaluate(() => readTaskDraft()), /请处理以下待办。\n\n## 待办/);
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
  assert.equal(await editor.inputValue(), '保留原草稿\n\n## 待办\n\n- 补查来源\n  notes-child');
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

test('tree defaults to all and a group name opens a single path without a picker at any host zoom', async (t) => {
  const page = await appleFixture(t);
  for (const zoom of [1, 1.3]) {
    await page.locator('main.csw-workbench-pane').evaluate((el, z) => {
      el.style.zoom = z;
      el.style.width = '240px';
    }, zoom);
    const title = page.locator('[data-board-overview]');
    assert.equal(await title.getByText('任务清单', { exact: true }).count(), 0);
    assert.ok(await page.locator('[data-board-list=errands]').isVisible());
    const project = page.getByRole('button', { name: 'Project', exact: true });
    await project.press('Meta+Enter');
    await page.locator('.board-group-home').waitFor();
    assert.equal(await page.locator('.board-group-heading').textContent(), './Project');
    assert.equal(await page.locator('.board-group-current').innerText(), 'Project');
    assert.equal(
      await page.locator('[data-board-group], [role=menu], [aria-haspopup=menu]').count(),
      0,
    );
    assert.equal(await page.locator('[data-board-list=errands]').count(), 0);
    assert.ok(await page.locator('[data-board-list=default]').isVisible());
    await page.keyboard.press('Escape');
    await title.waitFor();
    await selectGroup(page, '日常');
    await page.getByRole('button', { name: '返回总览', exact: true }).click();
    await title.waitFor();
  }
  assert.deepEqual(await page.evaluate(() => writes), []);
});

test('direct navigation keeps search, history and both add drafts scoped across handoff', async (t) => {
  const page = await appleFixture(t, { all: false });
  const menu = page.locator('.board-group-current');
  const choose = (label) => selectGroup(page, label);
  const add = page.locator('.board-list-add').first();
  const input = page.getByRole('textbox', { name: '添加待办', exact: true });
  const child = page.getByRole('textbox', { name: '添加子任务', exact: true });
  const bindings = await page.evaluate(() => structuredClone(state.store.bindings));
  const rows = () =>
    page.locator('[data-list-task]').evaluateAll((nodes) => nodes.map((n) => n.dataset.listTask));
  assert.deepEqual(await rows(), ['a']);
  await taskAction(page, '整理本周笔记', '添加子任务');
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
  await search.press('Escape');
  await choose('日常');
  await page.getByRole('button', { name: '搜索任务' }).click();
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
  await taskAction(page, '整理本周笔记', '添加子任务');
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

test('a saved ungrouped filter falls back to All when all lists belong to a group', async (t) => {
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
  await page.locator('[data-board-overview]').waitFor();
  await page.locator('[data-board-list=default] [data-list-task]').first().waitFor();
  assert.equal(await page.getByRole('button', { name: '未分组', exact: true }).count(), 0);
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
  const menu = page.locator('.board-group-current');
  const choose = (label) => selectGroup(page, label);
  const add = page.locator('.board-list-add').first();
  await page.locator('[data-board-overview]').waitFor();
  const labels = await page.locator('[data-board-group] > .task-group-toggle').allTextContents();
  assert.equal(labels.length, new Set(labels).size);
  assert.ok(labels.includes('Project · iCloud · account-a'));
  assert.ok(labels.includes('Project · iCloud · account-b'));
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
  const english = page.locator('.board-group-current');
  await english.waitFor();
  assert.equal(
    await english.locator(':scope > span').first().textContent(),
    'Project · iCloud · account-b',
  );
  await page.getByRole('button', { name: 'Back to overview', exact: true }).click();
  assert.ok(await page.getByRole('button', { name: 'Ungrouped', exact: true }).isVisible());
  await selectGroup(page, 'Project · iCloud · account-b');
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
      document.querySelector('#mount').shadowRoot.querySelector('.board-group-current > span')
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
  assert.ok(await page.locator('[data-board-overview]').isVisible());
  assert.equal(await input.count(), 0);
  assert.deepEqual(await page.evaluate(() => writes), []);
});

test('name-only group migrates to native identity, explicit All survives and single list has no group navigation', async (t) => {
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
  const menu = page.locator('.board-group-current');
  await page.locator('[data-board-overview]').waitFor();
  await selectGroup(page, '工作');
  const legacyKey = await menu.getAttribute('value');
  await page.evaluate(() => {
    state.store.appleLists[0].groupId = 'stable-group';
    ++state.store.revision;
    window.dispatchEvent(new Event('focus'));
  });
  await page.waitForFunction(
    (old) =>
      document.querySelector('#mount').shadowRoot.querySelector('.board-group-current').value !==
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
  await page.locator('[data-board-overview]').waitFor();
  await page.evaluate(() => {
    state.store.bindings.allLists = false;
    ++state.store.revision;
    window.dispatchEvent(new Event('focus'));
  });
  await page.locator('[data-board-overview]').waitFor({ state: 'detached' });
  assert.deepEqual(
    await page
      .locator('[data-list-task]')
      .evaluateAll((nodes) => nodes.map((n) => n.dataset.listTask)),
    ['a'],
  );
  assert.deepEqual(await page.evaluate(() => writes), []);
});

test('the list and task each reveal their own add control without shifting long titles', async (t) => {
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
  assert.equal(await subtaskAdd.count(), 1);
  assert.equal(await opacity(subtaskAdd), '0');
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
  assert.equal(await opacity(subtaskAdd), '1');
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

test('inline group rename and path stay reachable on the right edge at 130% host zoom', async (t) => {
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
  const group = page.locator('.board-group-current');
  await group.click({ button: 'right' });
  assert.equal(await page.getByRole('menuitem').count(), 0);
  const field = page.getByRole('textbox', { name: '重命名' });
  assert.equal(await field.inputValue(), 'Project');
  await field.press('Escape');
  await selectGroup(page, '日常');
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
  const group = page.locator('.board-group-current');
  await group.press('Enter');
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
  await taskAction(page, '新标题', '添加子任务');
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

async function withNativeBoard(page) {
  await page.evaluate(() => {
    const store = state.store;
    store.syncEnabled = true;
    store.bindings.calendarId = 'LIST';
    store.nativeLists = {
      list: {
        parents: { a: '', b: '', c: '' },
        order: ['b', 'a', 'c'],
        version: 'v1',
        canParent: true,
        canMove: true,
        images: { a: ['pic'], b: [], c: [] },
        canAdd: true,
        canRemove: true,
      },
    };
    for (const row of store.tasks)
      row.remote = {
        id: row.id.toUpperCase(),
        calendarId: 'LIST',
        fields: structuredClone(row.fields),
        recurring: false,
      };
    window.imageBody =
      'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+aNNsAAAAASUVORK5CYII=';
    window.nativeCommand = (data) => {
      writes.push(data);
      if (data.action === 'image')
        return { imageId: data.imageId, mime: 'image/png', data: imageBody };
      if (data.action === 'addImage') store.nativeLists.list.images.a.push('new');
      if (data.action === 'removeImage')
        store.nativeLists.list.images.a = store.nativeLists.list.images.a.filter(
          (id) => id !== data.imageId,
        );
      if (data.action === 'move') store.nativeLists.list.order = ['a', 'b', 'c'];
      if (data.action === 'parent')
        store.tasks.find((t) => t.id === data.id).fields.parentId = data.parentId || null;
      return structuredClone(state);
    };
    window.remount();
  });
  await page.getByRole('button', { name: '图片附件 1' }).waitFor();
}

test('detail photo changes stay local across outside clicks and submit once with text', async (t) => {
  const page = await fixture(t);
  await withNativeBoard(page);
  assert.deepEqual(await page.evaluate(() => writes), []);
  await page.getByRole('button', { name: '图片附件 1' }).click();
  const dialog = page.getByRole('dialog');
  const note = dialog.getByRole('textbox', { name: '备注' });
  await note.fill('只改草稿');
  await dialog.locator('.task-picture img').waitFor();
  await note.evaluate((node) => {
    const transfer = new DataTransfer();
    transfer.items.add(
      new File([Uint8Array.from(atob(imageBody), (c) => c.charCodeAt(0))], 'a.png', {
        type: 'image/png',
      }),
    );
    node.dispatchEvent(
      new ClipboardEvent('paste', { bubbles: true, cancelable: true, clipboardData: transfer }),
    );
  });
  await dialog.locator('.task-picture img').nth(1).waitFor();
  assert.equal(await note.inputValue(), '只改草稿');
  const mutations = () => page.evaluate(() => writes.filter((w) => w.action !== 'image'));
  assert.deepEqual(await mutations(), []);
  await dialog.getByRole('button', { name: '移除图片 1' }).click();
  await dialog.getByRole('button', { name: '撤销移除' }).click();
  assert.equal(await dialog.locator('.task-picture').count(), 2);
  await dialog.getByRole('button', { name: '移除图片 1' }).click();
  assert.deepEqual(await mutations(), []);
  await page.mouse.click(525, 42);
  await dialog.waitFor({ state: 'hidden' });
  assert.deepEqual(await mutations(), []);
  await page.getByRole('button', { name: '图片附件 1' }).click();
  await dialog.getByRole('button', { name: '撤销移除' }).waitFor();
  assert.equal(await note.inputValue(), '只改草稿');
  assert.equal(await dialog.locator('.task-picture').count(), 1);
  await dialog.getByRole('button', { name: '保存', exact: true }).click();
  await dialog.waitFor({ state: 'hidden' });
  const saved = await mutations();
  assert.equal(saved.length, 1);
  assert.equal(saved[0].op, 'update');
  assert.equal(saved[0].fields.notes, '只改草稿');
  assert.deepEqual(saved[0].expectedImages, ['pic']);
  assert.deepEqual(saved[0].removedImages, ['pic']);
  assert.deepEqual(saved[0].pastedImages, [await page.evaluate(() => imageBody)]);
});

test('Apple order and parent changes use current IDs and layout version, conflict disables editing only for that item', async (t) => {
  const page = await fixture(t);
  await withNativeBoard(page);
  const titles = page.locator('.task-list-title');
  assert.equal(await titles.first().innerText(), '确认 Palboo 更新');
  await taskAction(page, '整理本周笔记', '上移待办');
  await page.waitForFunction(() => writes.some((w) => w.action === 'move'));
  const move = await page.evaluate(() => writes[0]);
  assert.deepEqual(
    [move.expectedVersion, move.id, move.remoteId, move.anchorId, move.after],
    ['v1', 'a', 'A', 'b', false],
  );
  await page.waitForFunction(() => state.store.nativeLists.list.order[0] === 'a');
  await page.getByRole('button', { name: '确认 Palboo 更新', exact: true }).waitFor();
  await titles.first().getByText('整理本周笔记', { exact: true }).waitFor();
  await page.getByRole('button', { name: '确认 Palboo 更新', exact: true }).press('Tab');
  await page.waitForFunction(() => writes.some((w) => w.action === 'parent'));
  const parent = await page.evaluate(() => writes.find((w) => w.action === 'parent'));
  assert.deepEqual([parent.expectedVersion, parent.id, parent.parentId], ['v1', 'b', 'a']);
  await page.evaluate(() => {
    delete state.store.nativeLists.list.images;
    window.remount();
  });
  await page.getByRole('button', { name: '整理本周笔记', exact: true }).waitFor();
  assert.equal(await page.getByRole('button', { name: /图片附件/ }).count(), 0);
  assert.equal(await titles.first().innerText(), '整理本周笔记');
});

test('selected task attachments follow a valid drop only, and a late image never enters another chat', async (t) => {
  const page = await fixture(t);
  await page.evaluate(() => enableTaskDrop(true));
  await withNativeBoard(page);
  await page.evaluate(() => {
    window.imagesPasted = [];
    window.loadTaskImage = async (ref) => {
      if (window.delayImage) await new Promise((r) => (window.imageReady = r));
      return { mime: 'image/png', data: imageBody, imageId: ref.imageId };
    };
    document.querySelector('[aria-label="聊天输入框"]').addEventListener('paste', (e) => {
      e.preventDefault();
      imagesPasted.push(...Array.from(e.clipboardData.files).map((f) => f.type));
    });
  });
  const source = page.getByRole('button', { name: '整理本周笔记', exact: true });
  const editor = page.getByRole('textbox', { name: '聊天输入框' });
  await source.dragTo(editor);
  await page.waitForFunction(() => imagesPasted.length === 1);
  assert.deepEqual(await page.evaluate(() => [imagesPasted, sent]), [['image/png'], []]);
  await editor.fill('保留');
  await page.evaluate(() => (window.delayImage = true));
  await source.dragTo(editor);
  await page.waitForFunction(() => !!window.imageReady);
  await page.evaluate(() => {
    window.token = 'chat-b';
    window.imageReady();
  });
  assert.deepEqual(await page.evaluate(() => [imagesPasted, sent]), [['image/png'], []]);
});

test('a local sibling drop reorders the Apple row and never writes a chat draft', async (t) => {
  const page = await fixture(t);
  await page.evaluate(() => enableTaskDrop());
  await withNativeBoard(page);
  const editor = page.getByRole('textbox', { name: '聊天输入框' });
  await editor.fill('保留');
  const source = page.getByRole('button', { name: '整理本周笔记', exact: true });
  const anchor = page.getByRole('button', { name: '确认 Palboo 更新', exact: true });
  await source.dragTo(anchor, { targetPosition: { x: 20, y: 3 } });
  await page.waitForFunction(() => writes.some((x) => x.action === 'move'));
  assert.deepEqual(
    await page.evaluate(() => writes.map((x) => [x.id, x.anchorId, x.after, x.expectedVersion])),
    [['a', 'b', false, 'v1']],
  );
  assert.equal(await editor.inputValue(), '保留');
  assert.deepEqual(await page.evaluate(() => sent), []);
  assert.equal(await page.locator('[data-insert]').count(), 0);
});

async function pasteTaskPhoto(input, count = 1) {
  return input.evaluate((node, count) => {
    const data = new DataTransfer();
    const bytes = Uint8Array.from(atob(window.imageBody), (c) => c.charCodeAt(0));
    for (let i = 0; i < count; i++)
      data.items.add(new File([bytes], 'shot' + i + '.png', { type: 'image/png' }));
    return !node.dispatchEvent(
      new ClipboardEvent('paste', { bubbles: true, cancelable: true, clipboardData: data }),
    );
  }, count);
}

test('inline task paste keeps the caret and text, supports removal and saves all remaining images in one create', async (t) => {
  const page = await fixture(t);
  await withNativeBoard(page);
  await page.evaluate(() => {
    state.store.inlineImagesEnabled = true;
    window.remount();
  });
  await page.locator('.board-list-add').first().click();
  const input = page.locator('.task-list-add input');
  await input.fill('界面问题');
  await input.evaluate((node) => node.setSelectionRange(2, 2));
  assert.equal(await pasteTaskPhoto(input, 2), true);
  const photos = page.locator('.task-paste-tray img');
  await photos.nth(1).waitFor();
  assert.deepEqual(
    await input.evaluate((n) => [n.matches(':focus'), n.selectionStart, n.selectionEnd]),
    [true, 2, 2],
  );
  const { top, height } = await input.evaluate((n) => n.getBoundingClientRect().toJSON());
  assert.ok((await photos.first().boundingBox()).y >= top + height - 1);
  await page.keyboard.insertText('对齐');
  await page.getByRole('button', { name: '移除图片 1', exact: true }).click();
  assert.equal(await photos.count(), 1);
  assert.equal(await input.evaluate((n) => n.matches(':focus')), true);
  await page.keyboard.insertText('细节');
  assert.equal(await input.inputValue(), '界面对齐细节问题');
  assert.deepEqual(await page.evaluate(() => writes), []);
  await input.press('Meta+Enter');
  await input.waitFor({ state: 'detached' });
  const writes = await page.evaluate(() => window.writes);
  assert.equal(writes.length, 1);
  assert.equal(writes[0].op, 'create');
  assert.equal(writes[0].fields.title, '界面对齐细节问题');
  assert.deepEqual(writes[0].pastedImages, [await page.evaluate(() => imageBody)]);
  assert.equal(await page.evaluate(() => JSON.stringify(entry.view).includes(imageBody)), false);
});

test('a task title accepts an image without renaming, Escape cancels and text-only paste stays native', async (t) => {
  const page = await fixture(t);
  await withNativeBoard(page);
  const title = page.getByRole('button', { name: '整理本周笔记', exact: true });
  await title.click();
  const field = page.getByRole('textbox', { name: '重命名' });
  assert.equal(
    await field.evaluate((node) => {
      const data = new DataTransfer();
      data.setData('text/plain', 'ordinary');
      return node.dispatchEvent(
        new ClipboardEvent('paste', { bubbles: true, cancelable: true, clipboardData: data }),
      );
    }),
    true,
  );
  await pasteTaskPhoto(field);
  await page.locator('.task-paste-tray img').waitFor();
  await field.press('Escape');
  await title.waitFor();
  assert.equal(await page.locator('.task-paste-tray').count(), 0);
  assert.deepEqual(await page.evaluate(() => writes), []);
  await title.click();
  await pasteTaskPhoto(field);
  await field.press('Enter');
  await title.waitFor();
  const op = await page.evaluate(() => writes[0]);
  assert.equal(op.op, 'update');
  assert.equal(op.fields.title, '整理本周笔记');
  assert.deepEqual(op.expectedImages, ['pic']);
  assert.deepEqual(op.pastedImages, [await page.evaluate(() => imageBody)]);
});

test('new child image paste survives failed save, and Escape clears it for the next child', async (t) => {
  const page = await fixture(t);
  await withNativeBoard(page);
  await page.evaluate(() => {
    state.store.inlineImagesEnabled = true;
    window.remount();
  });
  const child = page.getByRole('textbox', { name: '添加子任务' });
  await taskAction(page, '整理本周笔记', '添加子任务');
  await child.fill('追踪截图');
  await pasteTaskPhoto(child);
  await page.evaluate(() => (window.failSave = true));
  await child.press('Enter');
  await page.waitForFunction(() => window.writes.length === 1);
  await page.locator('.task-paste-tray img').waitFor();
  assert.equal(await child.inputValue(), '追踪截图');
  assert.equal(await page.evaluate(() => writes[0].fields.parentId), 'a');
  await page.getByRole('alert').filter({ hasText: '未能确认保存' }).waitFor();
  await page.locator('.task-list-add input:enabled:not([readonly])').waitFor();
  await page.evaluate(() => (window.failSave = false));
  await child.press('Escape');
  await child.waitFor({ state: 'detached' });
  await taskAction(page, '整理本周笔记', '添加子任务');
  await child.waitFor();
  assert.equal(await page.locator('.task-paste-tray').count(), 0);
  assert.equal(await page.evaluate(() => window.writes.length), 1);
});

test('an unsupported image does not enter a local-only task or interfere with text', async (t) => {
  const page = await fixture(t);
  await page.evaluate(() => (window.imageBody = 'QUJD'));
  await page.locator('.board-list-add').first().click();
  const field = page.locator('.task-list-add input');
  await field.fill('保持原文');
  await pasteTaskPhoto(field);
  await page.getByText('当前待办暂时无法接收图片。').waitFor();
  await field.press('Meta+Enter');
  await field.waitFor({ state: 'detached' });
  assert.deepEqual(
    await page.evaluate(() => writes.map((w) => [w.fields.title, !!w.pastedImages])),
    [['保持原文', false]],
  );
});

test('compact details keep the header in view, grow notes, and collapse on outside clicks only', async (t) => {
  const page = await fixture(t);
  await withNativeBoard(page);
  await page.evaluate(() => {
    const a = state.store.tasks[0];
    a.fields.notes = '';
    a.fields.title = '写简历';
    a.fields.due = null;
    a.fields.priority = 0;
    state.store.bindings.allLists = true;
    state.store.appleLists = [{ id: 'LIST', title: '收件箱', writable: true }];
    state.checkedDelete = true;
    const canvas = document.createElement('canvas');
    canvas.width = 220;
    canvas.height = 130;
    const ctx = canvas.getContext('2d');
    ctx.fillStyle = '#14657b';
    ctx.fillRect(0, 0, 220, 130);
    ctx.fillStyle = '#90d6d1';
    ctx.fillRect(18, 18, 184, 94);
    ctx.fillStyle = '#224b65';
    ctx.fillRect(32, 40, 72, 12);
    ctx.fillRect(32, 68, 130, 6);
    ctx.fillRect(32, 86, 118, 6);
    window.imageBody = canvas.toDataURL().split(',')[1];
    window.remount();
  });
  await page.getByRole('button', { name: '图片附件 1' }).click();
  const dialog = page.getByRole('dialog', { name: '任务详情' });
  const note = dialog.getByRole('textbox', { name: '备注' });
  const save = dialog.getByRole('button', { name: '保存', exact: true });
  const date = dialog.getByRole('button', { name: /截止日期/ });
  await dialog.locator('.task-picture img').waitFor();
  assert.equal(await dialog.getByRole('heading').count(), 0);
  assert.equal(await dialog.getByRole('button', { name: '返回', exact: true }).count(), 0);
  assert.equal(await note.getAttribute('rows'), '1');
  const small = await note.boundingBox();
  assert.ok(small.height < 43);
  const thumb = await dialog.locator('.task-picture').boundingBox();
  const add = await dialog.getByRole('button', { name: '添加图片' }).boundingBox();
  assert.ok(Math.abs(thumb.y - add.y) < 1 && Math.abs(thumb.width - add.width) < 1);
  if (process.env.PALBOO_DETAIL_PREVIEW)
    await dialog.screenshot({ path: process.env.PALBOO_DETAIL_PREVIEW });
  await date.click();
  const input = dialog.getByLabel('截止日期', { exact: true });
  await input.waitFor();
  await input.fill('2027-03-05');
  await note.click();
  await input.waitFor({ state: 'hidden' });
  await note.fill('需要调整的文字\n'.repeat(18));
  assert.ok((await note.boundingBox()).height > small.height * 3);
  await dialog.getByRole('button', { name: '移除待办', exact: true }).click();
  await dialog.getByRole('button', { name: '删除两端' }).waitFor();
  await note.click();
  assert.equal(await dialog.getByRole('button', { name: '删除两端' }).count(), 0);
  for (const zoom of [1, 1.2, 1.5]) {
    await page.setViewportSize({ width: 360, height: 430 });
    await dialog.evaluate((n, z) => (n.closest('.board-app').style.zoom = String(z)), zoom);
    await page.evaluate(() => window.dispatchEvent(new Event('resize')));
    const box = await dialog.boundingBox(),
      action = await save.boundingBox();
    assert.ok(
      box.x >= 0 && box.y >= 0 && box.x + box.width <= 361 && box.y + box.height <= 431,
      JSON.stringify({ box, zoom }),
    );
    assert.ok(action.x + action.width <= 360 && action.y < 100);
    assert.equal(await dialog.evaluate((n) => n.scrollWidth <= n.clientWidth + 1), true);
  }
  await page.mouse.click(4, 4);
  await dialog.waitFor({ state: 'hidden' });
  assert.deepEqual(await page.evaluate(() => writes.filter((w) => w.action !== 'image')), []);
});

test('detail photo save failure and external attachment changes leave the text draft available', async (t) => {
  const page = await fixture(t);
  await withNativeBoard(page);
  const dialog = page.getByRole('dialog');
  const note = dialog.getByRole('textbox', { name: '备注' });
  const save = dialog.getByRole('button', { name: '保存', exact: true });
  await page.getByRole('button', { name: '图片附件 1' }).click();
  await note.fill('留在原处');
  await pasteTaskPhoto(note);
  await dialog.locator('.task-picture img').nth(1).waitFor();
  await page.evaluate(() => (window.failSave = true));
  await save.click();
  await dialog.getByRole('alert').filter({ hasText: '未能确认保存' }).waitFor();
  assert.equal(await note.inputValue(), '留在原处');
  assert.equal(await dialog.locator('.task-picture img').count(), 2);
  await page.evaluate(() => {
    window.failSave = false;
    state.store.nativeLists.list.images.a.push('other');
    window.dispatchEvent(new Event('focus'));
  });
  await dialog.getByText('附件已变化，请核对后再保存。', { exact: false }).waitFor();
  assert.equal(await save.isDisabled(), true);
  await dialog.getByRole('button', { name: '放弃图片修改' }).click();
  assert.equal(await note.inputValue(), '留在原处');
  await page.waitForFunction(() => window.writes.filter((x) => x.op === 'update').length === 1);
  assert.equal(
    await page.evaluate(
      () => writes.filter((w) => ['removeImage', 'addImage'].includes(w.action)).length,
    ),
    0,
  );
});

async function editableAppleBoard(t, all = false) {
  const page = await appleFixture(t, { all });
  await page.evaluate(() => {
    state.store.syncEnabled = true;
    state.groupEditable = state.hierarchyEditable = true;
    window.remount();
  });
  await page.getByRole('button', { name: '新建列表：Project' }).waitFor();
  return page;
}

test('sidebar creates an Apple list, an empty section and its first task without leaving the pane', async (t) => {
  const page = await editableAppleBoard(t);
  await page.locator('main.csw-workbench-pane').evaluate((n) => {
    n.style.width = '262px';
    n.style.height = '485px';
  });
  const add = page.getByRole('button', { name: '新建列表：Project' });
  await add.click();
  const field = page.getByRole('textbox', { name: '新建列表', exact: true });
  await field.fill('计划');
  await field.dispatchEvent('keydown', { key: 'Enter', isComposing: true });
  assert.deepEqual(await page.evaluate(() => writes), []);
  await field.press('Enter');
  const list = page
    .locator('[data-board-list]')
    .filter({ has: page.getByRole('button', { name: '计划', exact: true }) });
  const input = list.getByRole('textbox', { name: '添加待办', exact: true });
  await input.waitFor();
  assert.equal(await input.evaluate((n) => n.matches(':focus')), true);
  const listID = await list.getAttribute('data-board-list');
  await list.getByRole('button', { name: '转为分区' }).click();
  const sectionName = list.getByRole('textbox', { name: '新建分区' });
  await sectionName.fill('第一阶段');
  assert.equal(await list.locator('.board-list-name').isVisible(), true);
  await sectionName.press('Enter');
  const section = list.getByRole('region', { name: '第一阶段', exact: true });
  const target = section.getByRole('textbox', { name: '添加待办', exact: true });
  await target.waitFor();
  assert.equal(await target.evaluate((n) => n.matches(':focus')), true);
  const expected = await page.evaluate(
    (id) => state.store.appleLists.find((l) => l.id === id).sections[0].id,
    listID,
  );
  await target.fill('只加入第一阶段');
  await target.press('Enter');
  await section.getByRole('button', { name: '只加入第一阶段', exact: true }).waitFor();
  const requests = await page.evaluate(() => writes);
  assert.deepEqual(
    requests.map((w) => w.action ?? w.op),
    ['createList', 'createSection', 'create'],
  );
  assert.equal(requests[0].targetGroupId, 'group-Project');
  assert.equal(requests[1].listId, listID);
  assert.equal(requests[2].fields.calendarId, listID);
  assert.equal(requests[2].sectionId, expected);
  assert.notEqual(requests[0].requestId, requests[1].requestId);
  assert.equal(await list.evaluate((el) => el.scrollWidth <= el.clientWidth + 1), true);
  if (process.env.PALBOO_SECTION_PREVIEW) {
    await section.locator('.task-group-toggle').hover();
    await page
      .locator('main.csw-workbench-pane')
      .screenshot({ path: process.env.PALBOO_SECTION_PREVIEW });
  }
  // Next Apple snapshot places the very same task in another section.
  await page.evaluate((id) => {
    const row = state.store.tasks.at(-1);
    const list = state.store.appleLists.find((l) => l.id === id);
    list.sections.push({ id: 'other', title: '手机端添加' });
    row.remote = {
      id: 'mapped',
      calendarId: id,
      fields: structuredClone(row.fields),
      recurring: false,
    };
    state.store.appleSections.mapped = 'other';
    delete state.store.pendingSections[row.id];
    state.store.revision++;
    window.dispatchEvent(new Event('focus'));
  }, listID);
  await list.getByRole('region', { name: '手机端添加' }).getByText('只加入第一阶段').waitFor();
  assert.equal(await section.getByText('只加入第一阶段').count(), 0);
  assert.equal(await page.evaluate(() => writes.length), 3);
});

test('section and unsectioned draft titles are independent and folded sections reopen when adding', async (t) => {
  const page = await editableAppleBoard(t, true);
  const list = page.locator('[data-board-list=errands]');
  const first = list.getByRole('region', { name: '本周', exact: true });
  const second = list.getByRole('region', { name: '空分区', exact: true });
  await first.locator('.task-section-fold').click();
  await first.getByRole('button', { name: '添加待办：本周' }).click();
  await first.getByRole('textbox').fill('保留 A');
  await second.getByRole('button', { name: '添加待办：空分区' }).click();
  await second.getByRole('textbox').fill('保留 B');
  await list.getByRole('button', { name: '添加待办：待采购' }).click();
  const root = list.getByRole('textbox', { name: '添加待办', exact: true });
  await root.fill('无分区');
  await first.getByRole('button', { name: '添加待办：本周' }).click();
  assert.equal(await first.getByRole('textbox').inputValue(), '保留 A');
  await second.getByRole('button', { name: '添加待办：空分区' }).click();
  assert.equal(await second.getByRole('textbox').inputValue(), '保留 B');
  await second.getByRole('textbox').press('Escape');
  await list.getByRole('button', { name: '添加待办：待采购' }).click();
  assert.equal(await root.inputValue(), '无分区');
  await root.press('Enter');
  await list.getByText('无分区', { exact: true }).waitFor();
  assert.deepEqual(
    await page.evaluate(() => writes.map((w) => [w.fields.calendarId, w.sectionId ?? null])),
    [['errands', null]],
  );
  assert.equal(await page.locator('[data-board-list=shared] .board-section-add').count(), 0);
  await page.getByRole('button', { name: '查看已完成' }).click();
  await page.getByRole('button', { name: '返回待办', exact: true }).waitFor();
  assert.equal(
    await page.locator('.board-section-add,.board-catalog-add,.board-list-add').count(),
    0,
  );
});

test('catalog creation can be cancelled or retried in place without duplicating its request ID', async (t) => {
  const page = await editableAppleBoard(t);
  const plus = page.getByRole('button', { name: '新建列表：Project' });
  await plus.click();
  const field = page.getByRole('textbox', { name: '新建列表' });
  await field.fill('不创建');
  await field.press('Escape');
  await field.waitFor({ state: 'hidden' });
  assert.equal(await page.evaluate(() => writes.length), 0);
  await plus.click();
  await field.fill('失败保留');
  await page.evaluate(() => (window.failSave = true));
  await field.press('Enter');
  await page.getByRole('alert').waitFor();
  assert.equal(await field.inputValue(), '失败保留');
  await page.evaluate(() => (window.failSave = false));
  await page.getByRole('button', { name: '已核对，关闭提示' }).click();
  await page.getByRole('alert').waitFor({ state: 'hidden' });
  await field.press('Enter');
  await page.getByRole('button', { name: '失败保留', exact: true }).waitFor();
  const ids = await page.evaluate(() => writes.map((w) => w.requestId));
  assert.equal(ids.length, 2);
  assert.equal(ids[0], ids[1]);
});

test('All groups puts the list input under its own heading and completed or read-only scopes never offer sections', async (t) => {
  const page = await editableAppleBoard(t, true);
  const group = page
    .locator('[data-board-group]')
    .filter({ has: page.locator('[data-board-list=errands]') });
  const button = group.getByRole('button', { name: '新建列表：日常' });
  await button.click();
  const input = group.getByRole('textbox', { name: '新建列表' });
  const heading = await button.boundingBox();
  const edit = await input.boundingBox();
  const first = await group.locator('.board-list-heading').first().boundingBox();
  assert.ok(
    edit.y >= heading.y + heading.height - 1 && first.y > edit.y + edit.height - 1,
    JSON.stringify({ heading, edit, first }),
  );
  await input.press('Escape');
  const shared = page.locator('[data-board-list=shared]');
  const sharedTitle = shared.locator('.board-list-name');
  // A read-only title still opens on double click, without entering edit mode.
  assert.ok(await sharedTitle.isEnabled());
  await sharedTitle.click();
  assert.equal(await page.locator('.board-trail').count(), 0);
  await sharedTitle.dblclick();
  assert.equal(
    await shared.locator('.board-title-editor,.board-list-add,.board-section-add').count(),
    0,
  );
  await page.locator('.board-trail').waitFor();
  await page.keyboard.press('Escape');
  await page.locator('[data-board-overview]').waitFor();
  await sharedTitle.press('Enter');
  await page.locator('.board-trail').waitFor();
  assert.equal(await page.locator('[data-board-list]').count(), 1);
  assert.ok(await sharedTitle.isVisible());
  await sharedTitle.dispatchEvent('contextmenu', { button: 2 });
  assert.equal(await page.getByRole('menuitem', { name: '新建分区' }).count(), 0);
  assert.equal(await page.evaluate(() => writes.length), 0);
});

test('Apple heading reveals one action, add a section and a root task, and add only one level of subtasks', async (t) => {
  const page = await editableAppleBoard(t);
  await page.evaluate(() => {
    const store = state.store;
    const list = store.appleLists[0];
    list.title = 'volair';
    list.sections = [
      { id: 'one', title: '1' },
      { id: 'two', title: '2' },
    ];
    const a = store.tasks[0];
    a.fields.title = '为设置页添加遥控器导航';
    a.remote = {
      id: 'a1',
      calendarId: list.id,
      fields: structuredClone(a.fields),
      recurring: false,
    };
    store.appleSections.a1 = 'two';
    store.nativeLists = { default: { parents: { a1: '' }, canParent: true, version: 'test' } };
    window.remount();
  });
  const list = page.locator('[data-board-list=default]');
  const heading = list.locator('.board-list-heading');
  await heading.waitFor();
  assert.equal(await heading.locator('.task-list-action').count(), 1);
  const addTask = heading.getByRole('button', { name: '添加待办：volair' });
  const section = list.getByRole('region', { name: '2', exact: true });
  const parent = section.locator('[data-list-task=a] > .task-list-row');
  const childAdd = parent.locator('.task-list-subtask-add');
  const opacity = (l) => l.evaluate((n) => getComputedStyle(n).opacity);
  const pane = page.locator('main.csw-workbench-pane');
  const snapshot = async (name) => {
    if (process.env.PALBOO_ACTION_DIR)
      await pane.screenshot({ path: process.env.PALBOO_ACTION_DIR + '/' + name + '.png' });
  };
  await addTask.waitFor();
  await page.mouse.move(860, 630);
  for (const control of [childAdd, addTask]) assert.equal(await opacity(control), '0');
  for (const width of [240, 380]) {
    await pane.evaluate((n, w) => (n.style.width = w + 'px'), width);
    await page.mouse.move(860, 630);
    const before = await heading.locator('.board-list-name').boundingBox();
    await heading.hover();
    assert.deepEqual(await heading.locator('.board-list-name').boundingBox(), before);

    assert.equal(await opacity(addTask), '1');
    const right = await addTask.boundingBox();
    assert.ok(right.width >= 28);
    await snapshot('list-' + width);
    await parent.hover();

    assert.equal(await opacity(addTask), '0');
    assert.equal(await opacity(childAdd), '1');
    assert.equal(await opacity(section.locator('.board-section-add')), '0');
    assert.ok(Math.abs((await childAdd.boundingBox()).x - right.x) < 1);
    await snapshot('parent-' + width);
  }
  await heading.locator('.board-list-name').focus();
  await page.keyboard.press('Tab');
  assert.ok(await addTask.evaluate((n) => n.matches(':focus-visible')));
  assert.equal(await opacity(addTask), '1');
  await addTask.press('Enter');
  await list.getByRole('textbox', { name: '添加待办', exact: true }).fill('## ');
  const field = list.getByRole('textbox', { name: '新建分区' });
  await field.waitFor();
  assert.ok(await field.evaluate((n) => n.matches(':focus')));
  await field.fill('3');
  await field.press('Enter');
  const third = list.getByRole('region', { name: '3', exact: true });
  await third.getByRole('textbox').waitFor();
  await third.getByRole('textbox').press('Escape');
  await addTask.click();
  const top = list.getByRole('textbox', { name: '添加待办', exact: true });
  await top.fill('不指定分区');
  await top.press('Enter');
  await list.getByText('不指定分区', { exact: true }).waitFor();
  assert.equal(
    await list.locator('.task-group').getByText('不指定分区', { exact: true }).count(),
    0,
  );
  await childAdd.click();
  const child = parent
    .locator('xpath=..')
    .getByRole('textbox', { name: '添加子任务', exact: true });
  await child.waitFor();
  assert.equal(await child.evaluate((n) => n.matches(':focus')), true);
  await child.fill('检查方向键');
  await snapshot('adding');
  await child.press('Enter');
  const nested = section
    .locator('.task-list-subtasks')
    .getByRole('button', { name: '检查方向键', exact: true });
  await nested.waitFor();
  assert.equal(await section.locator('.task-list-subtasks .task-list-subtask-add').count(), 0);
  await parent.hover();
  await snapshot('saved');
  assert.deepEqual(
    await page.evaluate(() =>
      writes.map((w) => [
        w.action || w.op,
        w.listId ?? w.fields?.calendarId,
        w.fields?.parentId ?? null,
        w.sectionId ?? null,
        !!w.nativeParent,
      ]),
    ),
    [
      ['createSection', 'default', null, null, false],
      ['create', 'default', null, null, false],
      ['create', 'default', 'a', null, true],
    ],
  );
});

test('subtask add opens a collapsed parent and leaves readonly, child and completed rows unchanged', async (t) => {
  const page = await editableAppleBoard(t, true);
  await page.evaluate(() => {
    const s = state.store;
    const a = s.tasks[0];
    const child = {
      ...a,
      id: 'nested',
      fields: { ...a.fields, title: '原子项', parentId: 'a', calendarId: 'default' },
    };
    s.tasks.push(child);
    s.collapsedTasks = ['a'];
    window.remount();
  });
  const parent = page.locator('[data-list-task=a]');
  const plus = parent.locator('.task-list-subtask-add');
  await plus.click();
  const add = parent.getByRole('textbox', { name: '添加子任务', exact: true });
  await add.waitFor();
  await page.waitForFunction(() => writes.some((w) => w.op === 'collapse'));
  await parent.locator('.task-list-add input:enabled').waitFor();
  assert.ok(await add.evaluate((n) => n.matches(':focus')));
  assert.equal(await parent.locator('.task-list-subtasks .task-list-subtask-add').count(), 0);
  assert.equal(
    await page
      .locator(
        '[data-board-list=shared] .task-list-subtask-add,[data-board-list=shared] .board-list-section-add',
      )
      .count(),
    0,
  );
  await add.fill('分开的草稿');
  await plus.click();
  await add.waitFor({ state: 'hidden' });
  await plus.click();
  assert.equal(await add.inputValue(), '分开的草稿');
  await add.press('Escape');
  await page.getByRole('button', { name: '查看已完成' }).click();
  await page.getByRole('button', { name: '返回待办', exact: true }).waitFor();
  assert.equal(await page.locator('.task-list-subtask-add,.board-list-section-add').count(), 0);
  assert.deepEqual(await page.evaluate(() => writes.map((w) => w.op)), ['collapse']);
});

test('late expansion does not take focus back from another editor', async (t) => {
  const page = await editableAppleBoard(t);
  await page.evaluate(() => {
    state.store.collapsedTasks = ['a'];
    window.waitSave = true;
    document.body.insertAdjacentHTML(
      'beforeend',
      '<input id="user-input" aria-label="另一个输入框"/>',
    );
    window.remount();
  });
  const task = page.locator('[data-list-task=a]');
  await task.locator('.task-list-subtask-add').click();
  await page.waitForFunction(() => !!window.releaseSave);
  await page.locator('#user-input').fill('继续输入');
  await page.evaluate(() => window.releaseSave());
  await task.locator('.task-list-add input:enabled').waitFor();
  assert.equal(await page.locator('#user-input').evaluate((el) => el.matches(':focus')), true);
  assert.deepEqual(await page.evaluate(() => writes.map((w) => w.op)), ['collapse']);
});

test('a narrow section keeps photo, collapse and subtask buttons accessible without moving the long title', async (t) => {
  const page = await editableAppleBoard(t, true);
  await page.evaluate(() => {
    const s = state.store;
    s.nativeLists = { errands: { images: { 'remote-b': ['pic'] } } };
    const item = s.tasks.find((t) => t.id === 'b');
    item.fields.title = '一条带有图片和子任务的较长待办，需要检查加号有没有挡住文字。';
    s.tasks.push({
      ...item,
      id: 'kid',
      fields: { ...item.fields, title: '步骤', parentId: 'b', calendarId: 'errands' },
      remote: null,
    });
    window.remount();
  });
  const pane = page.locator('main.csw-workbench-pane');
  await pane.evaluate((n) => {
    n.style.width = '240px';
    n.style.height = '590px';
  });
  const task = page.locator('[data-list-task=b] > .task-list-row');
  const title = task.locator('.task-list-title');
  await title.waitFor();
  const before = await title.boundingBox();
  await task.hover();
  assert.deepEqual(await title.boundingBox(), before);
  assert.ok(before.width >= 88, 'room for a readable title with both counts and the new action');
  const buttons = task.locator(
    '.task-list-subtasks-toggle,.task-list-subtask-add,.task-photo-indicator',
  );
  assert.equal(await buttons.count(), 3);
  assert.ok(await task.evaluate((n) => n.scrollWidth <= n.clientWidth + 1));
  assert.ok(await page.locator('.task-list').evaluate((n) => n.scrollWidth <= n.clientWidth + 1));
  if (process.env.PALBOO_ACTION_DIR)
    await page
      .locator('main.csw-workbench-pane')
      .screenshot({ path: process.env.PALBOO_ACTION_DIR + '/narrow.png' });
});

async function outlineBoard(t) {
  const page = await editableAppleBoard(t);
  await page.evaluate(() => {
    const s = state.store,
      l = s.appleLists[0];
    l.title = 'volair';
    l.sections = [
      { id: 'look', title: '界面优化' },
      { id: 'feature', title: '功能开发' },
      { id: 'blank', title: '待整理' },
    ];
    const a = s.tasks[0];
    a.fields.title = '优化设置页面';
    a.fields.notes = '';
    a.fields.calendarId = l.id;
    a.remote = { id: 'pa', calendarId: l.id, fields: structuredClone(a.fields), recurring: false };
    for (const [id, title, parent] of [
      ['directions', '支持遥控器', 'a'],
      ['ok', '支持确认键', 'a'],
      ['menu', '优化顶部菜单栏', null],
      ['pin', '固定插件到状态栏', null],
    ]) {
      const t = structuredClone(a);
      t.id = id;
      t.fields.title = title;
      t.fields.parentId = parent;
      t.remote = { ...t.remote, id, fields: structuredClone(t.fields) };
      s.tasks.push(t);
    }
    s.appleSections = { pa: 'look', menu: 'look', pin: 'feature' };
    s.revision++;
    window.remount();
  });
  await page.locator('[data-list-task=pin]').waitFor();
  return page;
}
async function outlinePreview(page, name) {
  if (process.env.PALBOO_ACTION_DIR)
    await page
      .locator('main.csw-workbench-pane')
      .screenshot({ path: process.env.PALBOO_ACTION_DIR + '/' + name + '.png' });
}

test('outline keeps each branch folded independently through parent collapse, focus and handoff', async (t) => {
  const p = await outlineBoard(t);
  const first = p.getByRole('region', { name: '界面优化', exact: true });
  const second = p.getByRole('region', { name: '功能开发', exact: true });
  const fold = first.locator('.task-section-fold');
  const children = first.locator('.task-fold');
  const reset = async () => {
    await p.mouse.move(760, 500);
    await p.evaluate(() => document.body.click());
  };
  await reset();
  const shown = () =>
    p
      .locator('.board-catalog-add,.board-list-add,.board-section-add,.task-list-subtask-add')
      .evaluateAll((ns) => ns.filter((n) => n.checkVisibility({ checkOpacity: true })).length);
  assert.equal(await shown(), 0);
  await outlinePreview(p, 'reading');
  await first.locator('.task-group-title').hover();
  assert.equal(await shown(), 1);
  assert.equal(await fold.locator('.buddy-icon').evaluate((n) => getComputedStyle(n).opacity), '1');
  await children.click();
  await p.locator('[data-list-task=directions]').waitFor({ state: 'detached' });
  await fold.click();
  assert.equal(await first.locator('[data-list-task]').count(), 0);
  assert.ok(await second.locator('[data-list-task=pin]').isVisible());
  await reset();
  assert.equal(await fold.locator('.buddy-icon').evaluate((n) => getComputedStyle(n).opacity), '1');
  await outlinePreview(p, 'folded');
  const list = p.locator('[data-board-list=default]');
  await list.locator('.board-list-toggle').click();
  await list.locator('.board-list-toggle').click();
  await p.evaluate(() => window.remount());
  assert.equal(await fold.getAttribute('aria-expanded'), 'false');
  await fold.click();
  assert.equal(await children.getAttribute('aria-expanded'), 'false');
  await children.click();
  await p.locator('[data-list-task=directions]').waitFor();
  await first.locator('.task-group-title').dblclick();
  await p.locator('.board-trail').waitFor();
  assert.equal(await second.count(), 0);
  assert.ok(await p.getByText('支持遥控器', { exact: true }).isVisible());
  await p.keyboard.press('Escape');
  await p.locator('.board-list-name').first().waitFor();
  await p.keyboard.press('Escape');
  await p.locator('.board-group-current').waitFor();
  await list.locator('.board-list-name').dblclick();
  await p.locator('.board-trail').waitFor();
  await first.locator('.task-group-title').dblclick();
  await first.locator('[data-list-task=a] > .task-list-row .task-list-title').dblclick();
  const detail = p.getByRole('dialog');
  await detail.waitFor();
  assert.equal(await detail.evaluate((n) => n.matches(':modal')), false);
  assert.equal(await detail.locator('.task-list-title').count(), 2);
  await outlinePreview(p, 'focused');
  await detail.getByRole('button', { name: '添加子任务', exact: true }).click();
  const add = detail.getByRole('textbox', { name: '添加子任务', exact: true });
  await add.fill('检查返回键');
  await add.press('Meta+Enter');
  await detail.getByText('检查返回键', { exact: true }).waitFor();
  await detail.getByRole('button', { name: 'volair', exact: true }).click();
  await second.waitFor();
  assert.equal(await p.evaluate(() => writes.filter((w) => w.op === 'create').length), 1);
  assert.equal(await p.evaluate(() => writes.find((w) => w.op === 'create').fields.parentId), 'a');
});

test('outline keeps new lines and Tab in their Apple section without blank saves', async (t) => {
  const p = await outlineBoard(t);
  const region = p.getByRole('region', { name: '功能开发', exact: true });
  await region.locator('.board-section-add').click();
  const row = region.locator('.task-list-add input');
  const ready = async () => {
    await region.locator('.task-list-add input:enabled:not([readonly])').waitFor();
    assert.ok(await row.evaluate((n) => n.matches(':focus')));
  };
  await row.fill('改进菜单');
  await row.press('Enter');
  await region.getByText('改进菜单', { exact: true }).waitFor();
  await ready();
  await row.press('Tab');
  assert.equal(await row.getAttribute('aria-label'), '添加子任务');
  await row.fill('折叠菜单');
  await row.press('Enter');
  await region.getByText('折叠菜单', { exact: true }).waitFor();
  await ready();
  await row.fill('固定图标');
  await row.press('Enter');
  await region.getByText('固定图标', { exact: true }).waitFor();
  await ready();
  await row.fill('调节宽度');
  await row.press('Shift+Tab');
  assert.equal(await row.inputValue(), '调节宽度');
  assert.equal(await row.getAttribute('aria-label'), '添加待办');
  await row.press('Enter');
  await region.getByText('调节宽度', { exact: true }).waitFor();
  await row.press('Enter');
  await row.waitFor({ state: 'hidden' });
  const stored = await p.evaluate(() =>
    writes
      .filter((w) => w.op === 'create')
      .map((w) => [w.fields.title, w.sectionId ?? null, w.fields.parentId ?? null]),
  );
  assert.equal(stored.length, 4);
  const parent = await region
    .getByText('改进菜单', { exact: true })
    .evaluate((n) => n.closest('li').dataset.listTask);
  assert.deepEqual(stored, [
    ['改进菜单', 'feature', null],
    ['折叠菜单', null, parent],
    ['固定图标', null, parent],
    ['调节宽度', 'feature', null],
  ]);
  await region.locator('.task-group-title').click({ button: 'right' });
  await p.getByRole('menuitem', { name: '编辑', exact: true }).click();
  const title = region.getByRole('textbox', { name: '重命名' });
  await title.fill('功能迭代');
  await title.press('Enter');
  await p.getByText('功能迭代', { exact: true }).waitFor();
  assert.equal(await p.evaluate(() => writes.at(-1).sectionId), 'feature');
});

test('outline preserves a pasted image during Tab and does not attach a child paste to the focused parent', async (t) => {
  const page = await outlineBoard(t);
  await page.evaluate(() => {
    state.store.inlineImagesEnabled = true;
    window.imageBody = 'QUJD';
    window.remount();
  });
  const area = page.getByRole('region', { name: '功能开发', exact: true });
  await area.locator('.board-section-add').click();
  const add = area.locator('.task-list-add input');
  await add.fill('检查截图');
  await pasteTaskPhoto(add);
  await area.locator('.task-paste-tray img').waitFor();
  await add.press('Tab');
  assert.equal(await add.getAttribute('aria-label'), '添加子任务');
  await area.locator('.task-paste-tray img').waitFor();
  await add.press('Meta+Enter');
  await area.getByText('检查截图', { exact: true }).waitFor();
  assert.deepEqual(
    await page.evaluate(() => [writes.at(-1).fields.parentId, writes.at(-1).pastedImages]),
    ['pin', ['QUJD']],
  );
  await area.getByText('固定插件到状态栏', { exact: true }).dblclick();
  const root = page.getByRole('dialog');
  await root.getByRole('button', { name: '添加子任务', exact: true }).click();
  const input = root.getByRole('textbox', { name: '添加子任务', exact: true });
  await input.fill('另一个截图');
  await pasteTaskPhoto(input);
  await root.locator('.task-paste-tray img').waitFor();
  assert.equal(await root.locator('.task-picture').count(), 0);
  await input.press('Escape');
  assert.equal(await root.locator('.task-paste-tray img').count(), 0);
  assert.equal(await page.evaluate(() => writes.length), 1);
});

test('outline remembers collapsed siblings outside the session and isolates search folds', async (t) => {
  const page = await outlineBoard(t);
  const first = page.getByRole('region', { name: '界面优化', exact: true });
  const second = page.getByRole('region', { name: '功能开发', exact: true });
  await first.locator('.task-section-fold').click();
  await page.getByRole('button', { name: '搜索任务', exact: true }).click();
  await page.locator('.board-search').fill('volair');
  await first.locator('[data-list-task=a]').waitFor();
  await second.locator('.task-section-fold').click();
  await page.locator('.board-search').press('Escape');
  await second.locator('[data-list-task=pin]').waitFor();
  assert.equal(await first.locator('[data-list-task]').count(), 0);
  await page.evaluate(() => window.remount({}));
  await second.locator('[data-list-task=pin]').waitFor();
  assert.equal(await first.locator('.task-section-fold').getAttribute('aria-expanded'), 'false');
  assert.equal(await page.evaluate(() => JSON.stringify(localStorage).includes('界面优化')), false);
  assert.deepEqual(await page.evaluate(() => writes), []);
});

test('outline can focus the lower lines of a wrapped title without renaming or completing anything', async (t) => {
  const page = await outlineBoard(t);
  await page.evaluate(() => {
    state.store.tasks[0].fields.title =
      '一条很长的待办，在窄侧栏里需要换行显示，双击标题中间也应该聚焦正确的任务，底下的子任务不能被误操作。';
    document.querySelector('main.csw-workbench-pane').style.width = '240px';
    window.remount();
  });
  const title = page.locator('[data-list-task=a] > .task-list-row .task-list-title');
  await title.dblclick();
  await page.getByRole('dialog').waitFor({ timeout: 1800 });
  assert.deepEqual(await page.evaluate(() => writes), []);
});
test('outline keeps an unsaved section type through closing a list and returning', async (t) => {
  const page = await outlineBoard(t);
  const list = page.locator('[data-board-list=default]');
  await list.locator('.board-list-add').click();
  await list.getByRole('button', { name: '转为分区' }).click();
  const field = list.getByRole('textbox', { name: '新建分区' });
  await field.fill('后续');
  await list.locator('.board-list-toggle').click();
  await list.locator('.board-list-add').click();
  await field.waitFor({ timeout: 1500 });
  assert.equal(await field.inputValue(), '后续');
  await field.press('Enter');
  await list.getByRole('region', { name: '后续', exact: true }).waitFor();
  assert.deepEqual(await page.evaluate(() => writes.map((w) => w.action)), ['createSection']);
});

async function verifyAxis(button, children) {
  const icon = button.locator('.buddy-icon,.task-list-circle');
  const center = await icon.evaluate((n) => {
    const b = n.getBoundingClientRect();
    return n.checkVisibility({ checkOpacity: true }) ? b.left + b.width / 2 : NaN;
  });
  const x = await children.evaluate((n) => {
    const s = getComputedStyle(n, '::before');
    // Browser zoom snaps layout to fractions of a CSS pixel (0.989583px at 120%).
    if (s.content === 'none' || Math.abs(parseFloat(s.width) - 1) > 0.02) return NaN;
    return (
      n.getBoundingClientRect().x +
      (parseFloat(s.left) + parseFloat(s.width) / 2) * (n.currentCSSZoom || 1)
    );
  });
  assert.ok(Math.abs(center - x) < 0.6, JSON.stringify({ center, x }));
}
async function outlineAppearance(page, theme, width, scale) {
  await page.evaluate(
    ([theme, width, scale]) => {
      const pane = document.querySelector('main.csw-workbench-pane');
      pane.style.width = width + 'px';
      pane.style.height = '515px';
      pane.style.zoom = scale;
      const light = theme === 'light';
      const paper = light ? '#fff' : '#101010',
        text = light ? '#202124' : '#eee',
        muted = light ? '#8e8e93' : '#aaa';
      pane.style.background = paper;
      pane.style.color = text;
      for (const [key, value] of Object.entries({
        '--csw-text': text,
        '--csw-muted': muted,
        '--csw-surface': paper,
      }))
        pane.style.setProperty(key, value);
      state.appearance.theme = theme;
      state.appearance.colors = {
        ...state.appearance.colors,
        text,
        muted,
        'surface-opaque': paper,
      };
      window.remount();
    },
    [theme, width, scale],
  );
  await page.mouse.move(950, 715);
}
test('tree guides keep a single stroke between bends at fractional host zoom', async (t) => {
  const page = await fixture(t, 'reduce', { deviceScaleFactor: 2 });
  await page.evaluate(() => {
    const store = state.store;
    const parent = store.tasks[0];
    store.tasks = [
      parent,
      ...['first', 'last'].map((id) => ({
        ...structuredClone(parent),
        id,
        fields: { ...parent.fields, title: id, parentId: parent.id },
      })),
    ];
    store.revision++;
    window.remount();
  });
  for (const [theme, width, scale] of [
    ['dark', 380, 1.2],
    ['dark', 380, 1.25],
    ['light', 240, 1],
    ['light', 380, 1.3],
  ]) {
    await outlineAppearance(page, theme, width, scale);
    const first = page.locator('[data-list-task=first]');
    await first.waitFor();
    const axis = await first.evaluate((n) => {
      const box = n.getBoundingClientRect();
      const circle = n
        .closest('.task-list-subtasks')
        .parentElement.querySelector('.task-list-circle')
        .getBoundingClientRect();
      return { x: circle.x + circle.width / 2, y: box.y, next: box.bottom };
    });
    // Compare the top extension, both rows and the continuation on the same pixel grid.
    const x = Math.floor(axis.x) - 3,
      y = Math.floor(axis.y) - Math.ceil(6 * scale);
    const png = await page.screenshot({
      clip: { x, y, width: 16, height: Math.ceil(axis.next - y + 22 * scale) },
    });
    const { strokes, arms } = await page.evaluate(
      async ({ data, left, top, next, scale }) => {
        const image = await createImageBitmap(
          await (await fetch('data:image/png;base64,' + data)).blob(),
        );
        const ctx = document.createElement('canvas').getContext('2d');
        ctx.canvas.width = image.width;
        ctx.canvas.height = image.height;
        ctx.drawImage(image, 0, 0);
        const strokes = [-3, 4, 8, 23, 30, 38].map((offset) => {
          const pixels = ctx.getImageData(
            0,
            Math.round((top + offset * scale) * devicePixelRatio),
            7 * devicePixelRatio,
            1,
          ).data;
          return Array.from({ length: pixels.length / 4 }, (_, i) =>
            Math.abs(pixels[4 * i] - pixels[0]),
          );
        });
        // At full indentation the straight part of each arm runs from the bend to the ring.
        const arms = [top, next].map((row) => {
          const pixels = ctx.getImageData(
            Math.round((left + 7.5 * scale) * devicePixelRatio),
            Math.round((row + 13 * scale) * devicePixelRatio),
            1,
            Math.round(8 * scale * devicePixelRatio),
          ).data;
          return Array.from({ length: pixels.length / 4 }, (_, i) =>
            Math.abs(pixels[4 * i] - pixels[0]),
          ).filter(Boolean);
        });
        return { strokes, arms };
      },
      {
        data: png.toString('base64'),
        left: axis.x - x,
        top: axis.y - y,
        next: axis.next - y,
        scale,
      },
    );
    assert.ok(Math.max(...strokes[0]) > 10);
    if (width > 300) {
      for (const arm of arms)
        assert.deepEqual(arm, strokes[0].filter(Boolean), JSON.stringify({ theme, scale, arms }));
    }
    for (const stroke of strokes.slice(1))
      assert.deepEqual(stroke, strokes[0], JSON.stringify({ theme, width, scale, strokes }));
  }
});

test('outline icons stay visible on their guides while only the hovered row exposes an add action', async (t) => {
  const page = await outlineBoard(t);
  const list = page.locator('[data-board-list=default]');
  const first = list.getByRole('region', { name: '界面优化', exact: true });
  const parent = first.locator('[data-list-task=a] > .task-list-row');
  const countAdds = () =>
    page
      .locator('.board-catalog-add,.board-list-add,.board-section-add,.task-list-subtask-add')
      .evaluateAll(
        (nodes) => nodes.filter((n) => n.checkVisibility({ checkOpacity: true })).length,
      );
  for (const [theme, width, scale] of [
    ['dark', 380, 1],
    ['light', 300, 1.25],
    ['light', 240, 1],
  ]) {
    await outlineAppearance(page, theme, width, scale);
    await parent.waitFor();
    await verifyAxis(list.locator('.board-list-toggle'), list.locator('.board-list-content'));
    await verifyAxis(first.locator('.task-section-fold'), first.locator('.task-section-children'));
    await verifyAxis(parent.locator('.task-list-toggle'), first.locator('.task-list-subtasks'));
    assert.equal(await countAdds(), 0);
    const hit = await parent.locator('.task-list-toggle').boundingBox();
    const fold = await parent.locator('.task-fold').boundingBox();
    const ring = await parent.locator('.task-list-circle').boundingBox();
    assert.ok(
      fold.x >= hit.x + hit.width &&
        fold.width >= 28 * scale - 0.1 &&
        hit.width >= 28 * scale - 0.1 &&
        hit.height >= 28 * scale - 0.1,
      JSON.stringify({ fold, hit }),
    );
    assert.ok(Math.abs(ring.width - 14 * scale) < 0.6 && Math.abs(ring.width - ring.height) < 0.1);
    const sibling = await page.locator('[data-list-task=pin] .task-list-circle').boundingBox();
    assert.ok(Math.abs(sibling.x - ring.x) < 0.6, 'peer circles use one column across sections');
    const firstLine = await parent.locator('.task-list-title').boundingBox();
    assert.ok(Math.abs(ring.y + ring.height / 2 - firstLine.y - firstLine.height / 2) < 1);
    await outlinePreview(page, 'guides-' + theme + '-' + width);
    await first.locator('.task-group-title').hover();
    assert.equal(await countAdds(), 1);
    await outlinePreview(page, 'hover-' + theme + '-' + width);
    await parent.hover();
    assert.equal(await countAdds(), 1);
    await parent.locator('.task-fold').click();
    await first.locator('.task-list-subtasks').waitFor({ state: 'detached' });
    await page.mouse.move(950, 715);
    assert.equal(await countAdds(), 0);
    assert.ok(
      await parent
        .locator('.task-fold .buddy-icon')
        .evaluate((n) => n.checkVisibility({ checkOpacity: true })),
    );
    assert.equal(await parent.locator('.task-list-toggle').getAttribute('aria-checked'), 'false');
    await parent.locator('.task-fold').click();
    await first.locator('.task-list-subtasks').waitFor();
  }
  assert.equal(await page.evaluate(() => writes.some((w) => w.op !== 'collapse')), false);
  await selectGroup(page, '全部');
  await page.mouse.move(950, 715);
  const group = page.locator('[data-board-group]').filter({ has: list });
  await verifyAxis(
    group.locator(':scope > .board-group-fold'),
    group.locator(':scope > .board-list-group-content'),
  );
  await list.locator('.board-list-toggle').click();
  await page.mouse.move(950, 715);
  assert.equal(await countAdds(), 0);
  assert.ok(
    await list
      .locator('.board-list-toggle .buddy-icon')
      .evaluate((n) => n.checkVisibility({ checkOpacity: true })),
  );
  assert.equal(await list.locator('.board-list-content').isVisible(), false);
});

async function branchPane(t, width = 690, theme = 'light', scale = 1.2) {
  const page = await outlineBoard(t);
  await page.evaluate(() => {
    const calendar = state.store.appleLists[0];
    calendar.sections[0].title = '2';
    const menu = state.store.tasks.find((t) => t.id === 'menu');
    menu.fields.title = '优化菜单栏与设置页，在窄栏中确认较长标题换行后仍与同级待办对齐。';
    menu.remote.fields.title = menu.fields.title;
  });
  await outlineAppearance(page, theme, width, scale);
  await page.locator('[data-board-list=default]').getByText('2', { exact: true }).waitFor();
  return page;
}

async function expectDisclosure(page, fold, content) {
  await page.mouse.move(1020, 720);
  assert.ok(await fold.isEnabled(), 'focus root must still be operable');
  assert.equal(await fold.getAttribute('aria-expanded'), 'true');
  await verifyAxis(fold, content);
  const icon = fold.locator('.buddy-icon');
  await icon.click();
  await content.waitFor({ state: 'hidden' });
  await page.mouse.move(1020, 720);
  assert.equal(await fold.getAttribute('aria-expanded'), 'false');
  assert.ok(await icon.evaluate((n) => n.checkVisibility({ checkOpacity: true })));
  assert.equal(await icon.locator('[data-icon^="task-"]').count(), 1);
  await icon.click();
  await content.waitFor();
  assert.equal(await fold.getAttribute('aria-expanded'), 'true');
  await verifyAxis(fold, content);
  await page.mouse.move(1020, 720);
}
test('focused list and section keep clickable icons, keyboard controls, sibling state and drafts', async (t) => {
  const page = await branchPane(t);
  const list = page.locator('[data-board-list=default]');
  const section = list.getByRole('region', { name: '2', exact: true });
  const peer = list.getByRole('region', { name: '功能开发', exact: true });
  const fold = list.locator('.board-list-toggle');
  const sectionFold = section.locator('.task-section-fold');
  await peer.locator('.task-section-fold').click();
  await list.locator('.board-list-name').dblclick();
  await page.locator('.board-trail').waitFor();
  await page.mouse.move(1020, 720);
  await outlinePreview(page, 'list-focus');
  await expectDisclosure(page, fold, list.locator('.board-list-content'));
  assert.equal(await peer.locator('.task-section-fold').getAttribute('aria-expanded'), 'false');
  await section.locator('.task-group-title').dblclick();
  await page.locator('.board-trail').getByText('volair', { exact: true }).waitFor();
  await page.mouse.move(1020, 720);
  await outlinePreview(page, 'section-focus');
  await expectDisclosure(page, sectionFold, section.locator('.task-section-children'));
  assert.equal(await peer.count(), 0);
  await sectionFold.press('Space');
  assert.equal(await sectionFold.getAttribute('aria-expanded'), 'false');
  await section.locator('.board-section-add').click();
  const draft = section.getByRole('textbox', { name: '添加待办', exact: true });
  await draft.fill('保存分区内的草稿');
  await sectionFold.click();
  await draft.waitFor({ state: 'hidden' });
  await sectionFold.click();
  assert.equal(await draft.inputValue(), '保存分区内的草稿');
  await draft.press('Escape');
  await sectionFold.click();
  await page.evaluate(() => window.remount());
  assert.equal(await sectionFold.getAttribute('aria-expanded'), 'false');
  await page.locator('.board-trail .board-crumb button').last().click();
  await peer.waitFor();
  assert.equal(await sectionFold.getAttribute('aria-expanded'), 'false');
  await fold.click();
  await list.locator('.board-list-add').click();
  await list.getByRole('textbox', { name: '添加待办', exact: true }).press('Escape');
  assert.equal(await fold.getAttribute('aria-expanded'), 'true');
  await page.locator('.board-trail .board-crumb button').last().click();
  await page.locator('.board-group-current').waitFor();
  assert.deepEqual(await page.evaluate(() => writes), []);
});

test('focused section reached directly has its own fold icon, independent of list or search', async (t) => {
  const page = await branchPane(t, 260, 'dark', 1);
  const first = page.getByRole('region', { name: '2', exact: true });
  const list = page.locator('[data-board-list=default]');
  await first.locator('.task-group-title').dblclick();
  await page.locator('.board-trail').getByText('volair', { exact: true }).waitFor();
  await page.mouse.move(1020, 720);
  await outlinePreview(page, 'section-narrow');
  await expectDisclosure(
    page,
    first.locator('.task-section-fold'),
    first.locator('.task-section-children'),
  );
  await first.locator('.task-section-fold').click();
  await page.getByRole('button', { name: '搜索任务', exact: true }).click();
  await page.locator('.board-search').fill('volair');
  await first.locator('[data-list-task=a]').waitFor();
  await page.locator('.board-search').press('Escape');
  assert.equal(await first.locator('.task-section-fold').getAttribute('aria-expanded'), 'false');
  await page.locator('.board-trail .board-crumb button').last().click();
  await expectDisclosure(
    page,
    list.locator('.board-list-toggle'),
    list.locator('.board-list-content'),
  );
  assert.equal(await first.locator('.task-section-fold').getAttribute('aria-expanded'), 'false');
});

test('focused parent folds only its children, restores on add and leaves the child view without a false fold control', async (t) => {
  const page = await branchPane(t, 326, 'light', 1.25);
  const host = page.getByRole('dialog');
  await page.getByText('优化设置页面', { exact: true }).dblclick();
  await host.waitFor();
  const fold = host.locator('.task-root-heading .task-fold');
  const children = host.locator('.task-focused-children');
  await page.mouse.move(1020, 720);
  await outlinePreview(page, 'task-focus');
  assert.equal(await fold.count(), 1);
  await expectDisclosure(page, fold, children);
  const notes = host.getByLabel('备注', { exact: true });
  await notes.fill('切换展开状态不提交这段备注');
  await fold.click();
  await children.waitFor({ state: 'hidden' });
  assert.equal(await notes.inputValue(), '切换展开状态不提交这段备注');
  assert.ok(await host.getByLabel('优先级', { exact: true }).isVisible());
  await host.locator('.task-add-inside:enabled').click();
  const input = host.getByRole('textbox', { name: '添加子任务', exact: true });
  await input.waitFor();
  await host.locator('.task-list-add input:enabled').waitFor();
  assert.equal(await input.evaluate((n) => n.matches(':focus')), true);
  await input.fill('保留这条子任务草稿');
  await fold.click();
  await children.waitFor({ state: 'hidden' });
  await host.locator('.task-add-inside:enabled').click();
  await host.locator('.task-list-add input:enabled').waitFor();
  assert.equal(await input.inputValue(), '保留这条子任务草稿');
  await input.press('Escape');
  await notes.fill('');
  await host.getByText('支持遥控器', { exact: true }).dblclick();
  await host.getByRole('button', { name: '优化设置页面', exact: true }).waitFor();
  assert.equal(await fold.count(), 0);
  assert.equal(await host.locator('.task-add-inside').count(), 0);
  assert.ok(await page.evaluate(() => writes.every((w) => w.op === 'collapse' && w.id === 'a')));
});

test('focused group removes the extra folder row and retains its fold state when returning', async (t) => {
  const page = await branchPane(t, 340, 'light', 1);
  await selectGroup(page, '全部');
  const group = page
    .locator('[data-board-group]')
    .filter({ has: page.locator('[data-board-list=default]') });
  const fold = group.locator(':scope > .board-group-fold');
  await expectDisclosure(page, fold, group.locator(':scope > .board-list-group-content'));
  await fold.click();
  await group.locator(':scope > .task-group-toggle').dblclick();
  await page.locator('.board-group-home').waitFor();
  await page.mouse.move(1020, 720);
  await outlinePreview(page, 'group-focus');
  assert.equal(await page.locator('[data-board-group]').count(), 0);
  assert.ok(await page.locator('[data-board-list=default]').isVisible());
  await page.locator('.board-group-home').click();
  assert.equal(await fold.getAttribute('aria-expanded'), 'false');
  assert.ok((await page.locator('[data-board-group]').count()) >= 2);
  assert.deepEqual(await page.evaluate(() => writes), []);
});

test('focused read-only and empty branches do not fake edit or collapse actions', async (t) => {
  const page = await branchPane(t, 300, 'dark', 1);
  const list = page.locator('[data-board-list=default]');
  await list.locator('.board-list-name').dblclick();
  const blank = list.getByRole('region', { name: '待整理', exact: true });
  await blank.locator('.task-group-title').dblclick();
  await page.locator('.board-trail').getByText('volair', { exact: true }).waitFor();
  assert.ok(await blank.locator('.task-section-fold').isDisabled());
  assert.equal(
    await blank
      .locator('.task-section-fold [data-icon="task-section"]')
      .evaluate((n) => n.checkVisibility({ checkOpacity: true })),
    true,
  );
  await blank.locator('.board-section-add').click();
  await blank.getByRole('textbox').press('Escape');
  await page.locator('.board-trail .board-crumb button').last().click();
  await page.locator('.board-trail .board-crumb button').last().click();
  await page.evaluate(() => {
    state.store.appleLists[0].writable = false;
    state.store.revision++;
    window.remount();
  });
  await list.locator('.board-list-name').dblclick();
  await page.locator('.board-trail').waitFor();
  assert.equal(await list.locator('.board-list-add,.board-section-add').count(), 0);
  await expectDisclosure(
    page,
    list.locator('.board-list-toggle'),
    list.locator('.board-list-content'),
  );
  const section = list.getByRole('region', { name: '2', exact: true });
  await section.locator('.task-group-title').dblclick();
  await page.locator('.board-trail').getByText('volair', { exact: true }).waitFor();
  await expectDisclosure(
    page,
    section.locator('.task-section-fold'),
    section.locator('.task-section-children'),
  );
  assert.deepEqual(await page.evaluate(() => writes), []);
});

test('a search result can collapse its own subtasks without overwriting the saved task state', async (t) => {
  const page = await outlineBoard(t);
  await page.getByRole('button', { name: '搜索任务', exact: true }).click();
  await page.locator('.board-search').fill('volair');
  const fold = page.locator('[data-list-task=a] .task-fold');
  await fold.click();
  assert.equal(await fold.getAttribute('aria-expanded'), 'false');
  assert.equal(await page.locator('[data-list-task=directions]').count(), 0);
  await page.locator('.board-search').press('Escape');
  await page.locator('[data-list-task=directions]').waitFor();
  assert.equal(await fold.getAttribute('aria-expanded'), 'true');
  assert.deepEqual(await page.evaluate(() => writes), []);
});

test('continuous tree uses separate semantic icons, double-click focus and scoped bulk disclosure without task edits', async (t) => {
  const page = await outlineBoard(t);
  await selectGroup(page, '全部');
  const list = page.locator('[data-board-list=default]');
  const group = page.locator('[data-board-group]').filter({ has: list });
  const section = list.getByRole('region', { name: '界面优化', exact: true });
  const child = page.locator('[data-list-task=directions]');
  const icon = (host, name) => host.locator('[data-icon="task-' + name + '"]').first();
  await icon(group, 'group-open').waitFor();
  await icon(list, 'list').waitFor();
  await icon(section, 'section').waitFor();
  await icon(section, 'branch').waitFor();
  assert.equal(await page.locator('.board-app [data-icon^="chevron-"]').count(), 0);
  await group.locator(':scope > .board-group-fold').click();
  await icon(group, 'group').waitFor();
  assert.equal(await list.isVisible(), false);
  await group.locator(':scope > .task-group-toggle').dblclick();
  await child.waitFor();
  await list.locator('.board-list-name').dblclick();
  await section.locator('.task-group-title').dblclick();
  assert.equal(await page.locator('.task-group').count(), 1);
  await page.getByRole('button', { name: '全部折叠' }).click();
  assert.equal(await child.isVisible(), false);
  await page.getByRole('button', { name: '全部展开' }).click();
  await child.waitFor();
  const parent = section.locator('[data-list-task=a]');
  const geometry = await parent.evaluate((el) => {
    const first = el.querySelector('.task-list-subtasks > li');
    const last = first.parentElement.lastElementChild;
    const elbow = getComputedStyle(first, '::before');
    const stem = getComputedStyle(first, '::after');
    const marker = el.querySelector('.task-list-circle').getBoundingClientRect();
    return {
      x: first.getBoundingClientRect().left + parseFloat(elbow.left) + 0.5,
      center: marker.x + marker.width / 2,
      radius: parseFloat(elbow.borderBottomLeftRadius),
      line: stem.borderLeftWidth,
      end: getComputedStyle(last, '::after').content,
    };
  });
  assert.ok(Math.abs(geometry.x - geometry.center) < 0.6, JSON.stringify(geometry));
  assert.ok(geometry.radius > 0);
  assert.equal(geometry.line, '1px');
  assert.equal(geometry.end, 'none');
  await page.keyboard.press('Escape');
  await page.keyboard.press('Escape');
  await page.keyboard.press('Escape');
  await page.locator('[data-board-overview]').waitFor();
  assert.equal(
    await group.locator(':scope > .board-group-fold').getAttribute('aria-expanded'),
    'false',
  );
  await group.locator(':scope > .board-group-fold').click();
  assert.deepEqual(await page.evaluate(() => writes), []);
  await section.locator('.task-fold').click();
  await child.waitFor({ state: 'hidden' });
  await page.getByRole('button', { name: '全部折叠' }).click();
  await page.getByRole('button', { name: '全部展开' }).click();
  await child.waitFor();
  assert.deepEqual(await page.evaluate(() => writes.map((w) => w.op)), ['collapse']);
  await page.evaluate(() => window.language('en'));
  await page.getByRole('button', { name: 'Collapse all' }).click();
  await page.getByRole('button', { name: 'Expand all' }).click();
  await child.waitFor();
});

test('a list opened directly from All keeps its true group and current name on one line while scrolling', async (t) => {
  const page = await outlineBoard(t);
  await selectGroup(page, '全部');
  await page.evaluate(() => {
    const s = state.store;
    s.appleLists[0].title = '简历网页';
    s.appleLists[0].sections = [];
    s.appleSections = {};
    const original = s.tasks.find((task) => task.id === 'a');
    for (let n = 0; n < 24; n++) {
      const copy = structuredClone(original);
      copy.id = 'more-' + n;
      copy.remote.id = copy.id;
      copy.fields.title = '简历条目 ' + n;
      s.tasks.push(copy);
    }
    ++s.revision;
    window.remount();
  });
  const pane = page.locator('main.csw-workbench-pane');
  await pane.evaluate((el) => {
    el.style.width = '240px';
    el.style.height = '250px';
  });
  const list = page.locator('[data-board-list=default]');
  const name = list.locator('.board-list-name');
  const trail = list.locator('.board-trail');
  const labels = () => trail.getByRole('button').allTextContents();
  await name.dblclick();
  assert.deepEqual(await labels(), ['./', 'Project', '简历网页']);
  assert.equal(await trail.locator('[aria-current=page]').innerText(), '简历网页');
  const prefix = await trail.locator('.board-group-home').evaluate((el) => {
    const text = document.createRange();
    text.selectNodeContents(el);
    const graphic = el.closest('.board-list-heading').querySelector('.board-list-toggle svg');
    const bounds = text.getBoundingClientRect();
    return {
      inset: bounds.x - el.getBoundingClientRect().x,
      gap: bounds.x - graphic.getBoundingClientRect().right,
    };
  });
  assert.ok(prefix.inset <= 3 && prefix.gap >= 0 && prefix.gap <= 11, JSON.stringify(prefix));
  assert.equal(await trail.innerText().then((s) => s.replace(/\s/g, '')), './Project/简历网页');
  assert.equal(await page.getByText('简历网页', { exact: true }).count(), 1);
  const before = await trail.boundingBox();
  assert.ok(before.height <= 36, JSON.stringify(before));
  assert.ok(await trail.evaluate((el) => el.scrollWidth <= el.clientWidth + 1));
  const scroller = page.locator('.task-list');
  await scroller.evaluate((el) => (el.scrollTop = el.scrollHeight));
  await page.locator('.task-list[data-more-above]').waitFor();
  const after = await trail.boundingBox();
  assert.ok(Math.abs(after.y - before.y) <= 1.1, JSON.stringify({ before, after }));
  await trail.getByText('Project', { exact: true }).click();
  await page.locator('.board-group-current').waitFor();
  assert.equal(await page.locator('[data-board-list=errands]').count(), 0);
  await name.dblclick();
  assert.deepEqual(await labels(), ['./', 'Project', '简历网页']);
  await trail.getByText('./', { exact: true }).click();
  await page.locator('[data-board-overview]').waitFor();
  assert.ok((await page.locator('[data-board-group]').count()) >= 2);
  assert.deepEqual(await page.evaluate(() => writes), []);
});

test('section breadcrumbs distinguish same-name accounts and skip nonexistent local groups', async (t) => {
  const page = await appleFixture(t);
  await page.evaluate(() => {
    const s = state.store;
    const l = s.appleLists[1];
    l.group = 'Project';
    l.source = 'account-b';
    l.groupId = 'group-Project';
    s.appleCatalogAccounts[0].listIds = s.appleCatalogAccounts[0].listIds.filter(
      (id) => id !== l.id,
    );
    s.appleCatalogAccounts.push({
      name: 'iCloud',
      listIds: [l.id],
      groups: [{ id: l.groupId, name: l.group }],
    });
    ++s.revision;
    window.remount();
  });
  const trail = page.locator('.task-list .board-trail');
  await page.locator('[data-board-list=errands] .task-group-title').first().dblclick();
  assert.deepEqual(await trail.getByRole('button').allTextContents(), [
    './',
    'Project · iCloud · account-b',
    '待采购',
    '本周',
  ]);
  await page.locator('.csw-workbench-pane').evaluate((el) => (el.style.width = '240px'));
  const more = trail.locator('.board-crumb-more button');
  await more.waitFor();
  assert.ok(await trail.evaluate((el) => el.scrollWidth <= el.clientWidth + 1));
  assert.equal(await trail.locator('[aria-current=page]').innerText(), '本周');
  await more.click();
  assert.equal(await more.getAttribute('aria-expanded'), 'true');
  await page.evaluate(() => window.language('en'));
  await trail.getByRole('button', { name: 'Back to overview', exact: true }).waitFor();
  await trail.getByText('Project · iCloud · account-b', { exact: true }).click();
  await page.locator('.board-group-current').waitFor();
  assert.equal(await page.locator('[data-board-list=default]').count(), 0);
  assert.ok(await page.locator('[data-board-list=errands]').isVisible());
  await page.evaluate(() => {
    state.store.bindings.allLists = false;
    state.store.revision++;
    window.remount({});
  });
  await page.locator('[data-board-list=todo] .board-list-name').dblclick();
  assert.equal(await trail.getByRole('button').count(), 2);
  assert.equal(await trail.getByRole('button').first().innerText(), './');
  assert.deepEqual(await page.evaluate(() => writes), []);
});

test('editing hints and keyboard actions follow the focused object and never rename a read-only list', async (t) => {
  const page = await editableAppleBoard(t, true);
  const list = page.locator('[data-board-list=errands]');
  const readonly = page.locator('[data-board-list=shared] .board-list-name');
  assert.equal(await readonly.getAttribute('aria-keyshortcuts'), null);
  assert.equal(await readonly.getAttribute('title'), null);
  const section = list.getByRole('button', { name: '本周', exact: true });
  const task = list.getByRole('button', { name: '确认 Palboo 更新', exact: true });
  const editor = page.getByRole('textbox', { name: '重命名', exact: true });
  const group = page.getByRole('button', { name: '日常', exact: true });
  for (const el of [group, list.locator('.board-list-name'), section, task]) {
    assert.equal(await el.getAttribute('aria-keyshortcuts'), null);
    assert.doesNotMatch(await el.getAttribute('title'), /F2/);
    assert.match(await el.getAttribute('title'), /单击编辑/);
    await el.press('F2');
    assert.equal(await editor.count(), 0);
    const label = await el.innerText();
    for (const action of [
      () => el.click(),
      () => el.click({ button: 'right' }),
      () => el.press('Enter'),
    ]) {
      await action();
      const rename = page.getByRole('menuitem', { name: '编辑', exact: true });
      if (await rename.isVisible()) await rename.click();
      await editor.waitFor();
      assert.equal(await editor.inputValue(), label);
      await editor.press('Escape');
      assert.ok(await el.evaluate((e) => e.matches(':focus')));
    }
  }
  assert.deepEqual(await page.evaluate(() => writes), []);
  await task.press('Meta+Enter');
  const detail = page.getByRole('dialog');
  await detail.waitFor();
  const trail = detail.locator('.board-trail');
  assert.equal(await trail.locator('.board-group-home').textContent(), './');
  await page.keyboard.press('Escape');
  await detail.waitFor({ state: 'hidden' });
  await task.press('Enter');
  await editor.fill('更新测试清单');
  await editor.press('Enter');
  const updated = list.getByRole('button', { name: '更新测试清单', exact: true });
  await updated.waitFor();
  assert.deepEqual(await page.evaluate(() => writes.map((w) => [w.op, w.id])), [['update', 'b']]);
  await page.evaluate(() => window.language('en'));
  await page.waitForFunction(() =>
    document
      .querySelector('#mount')
      .shadowRoot.querySelector('[data-list-task=b] .task-list-title')
      ?.title.includes('Double-click'),
  );
});

test('writable path ends and subtasks edit on one click, ancestors navigate, and double clicks never save', async (t) => {
  const page = await outlineBoard(t);
  const field = page.getByRole('textbox', { name: '重命名', exact: true });
  const checkEdit = async (title) => {
    const label = await title.innerText();
    await title.click();
    await field.waitFor();
    assert.equal(await field.inputValue(), label);
    await field.press('Escape');
  };
  await checkEdit(page.locator('.board-group-current'));
  const list = page.locator('[data-board-list=default] .board-list-name');
  await list.dblclick();
  const current = page.locator('.task-list .board-trail [aria-current=page]');
  await checkEdit(current);
  const section = page.getByRole('button', { name: '界面优化', exact: true });
  await section.dblclick();
  await checkEdit(current);
  const sub = page.getByRole('button', { name: '支持遥控器', exact: true });
  await checkEdit(sub);
  await sub.dblclick();
  await page.getByRole('dialog').waitFor();
  await page.keyboard.press('Escape');
  await page.getByRole('dialog').waitFor({ state: 'hidden' });
  await page.locator('.board-trail').getByText('Project', { exact: true }).click();
  await page.locator('.board-group-current').waitFor();
  assert.equal(await field.count(), 0);
  assert.deepEqual(await page.evaluate(() => writes), []);
});

test('tree edit: dragging between tasks nests and undo returns to the original list without a composer', async (t) => {
  const p = await fixture(t);
  const root = p.locator('[data-list-task=a]');
  const first = p.locator('[data-list-task=a] > .task-list-row .task-list-title');
  const b = p.locator('[data-list-task=b] .task-list-title');
  await b.dragTo(first);
  await root.locator('[data-list-task=b]').waitFor();
  assert.deepEqual(await p.evaluate(() => writes.map((w) => [w.op, w.id, w.parentId])), [
    ['relocate', 'b', 'a'],
  ]);
  await b.press('Meta+z');
  await p.locator('[data-list-task=b][data-level="2"]').waitFor();
  await b.press('Meta+Shift+z');
  await root.locator('[data-list-task=b]').waitFor();
  const doing = p.locator('[data-board-list=doing] .board-list-name');
  await b.dragTo(doing);
  await p.locator('[data-board-list=doing] [data-list-task=b]').waitFor();
  await b.dragTo(first);
  await root.locator('[data-list-task=b]').waitFor();
  assert.equal(await p.locator('[data-insert]').count(), 0);
  assert.equal(
    await p.evaluate(() => state.store.tasks.find((t) => t.id === 'b').fields.column),
    'todo',
  );
});

test('tree edit: Apple cross-list drag uses guarded original task placement and never a chat write', async (t) => {
  const p = await editableAppleBoard(t, true);
  const a = p.locator('[data-list-task=a] .task-list-title');
  const b = p.locator('[data-list-task=b] .task-list-title');
  await a.dragTo(b);
  await p.locator('[data-list-task=b] [data-list-task=a]').waitFor();
  const sent = await p.evaluate(() => writes);
  assert.equal(sent.length, 1);
  assert.deepEqual(
    [sent[0].op, sent[0].id, sent[0].parentId, sent[0].expectedTask.id],
    ['relocate', 'a', 'b', 'a'],
  );
  await a.dragTo(p.locator('[data-board-list=shared] .board-list-name'));
  assert.equal(await p.evaluate(() => writes.length), 1);
});

test('tree edit: Tab on edited text moves it once, Shift Tab lifts it, parent completion and undo preserve prior completions', async (t) => {
  const p = await fixture(t);
  const editor = p.getByRole('textbox', { name: '重命名' });
  const b = p.locator('[data-list-task=b] .task-list-title');
  await b.click();
  await editor.fill('编辑后缩进');
  await editor.press('Tab');
  await p.locator('[data-list-task=a] [data-list-task=b]').waitFor();
  assert.equal(await b.innerText(), '编辑后缩进');
  await b.click();
  await editor.press('Shift+Tab');
  await p.locator('[data-list-task=b][data-level="2"]').waitFor();
  await b.press('Tab');
  await p.locator('[data-list-task=a] [data-list-task=b]').waitFor();
  await p.locator('[data-list-task=b] [role=checkbox]').click();
  await b.waitFor({ state: 'hidden' });
  const c = p.locator('[data-list-task=c] .task-list-title');
  await c.press('Tab');
  await p.locator('[data-list-task=a] [data-list-task=c]').waitFor();
  await p.locator('[data-list-task=a] > .task-list-row [role=checkbox]').click();
  await p.locator('[data-list-task=a]').waitFor({ state: 'hidden' });
  assert.equal(await c.count(), 0);
  assert.equal(
    await p.evaluate(() => state.store.tasks.find((t) => t.id === 'c').fields.completed),
    true,
  );
  await p.locator('.task-list').press('Meta+z');
  await p.locator('[data-list-task=a] [data-list-task=c]').waitFor();
  assert.equal(await b.count(), 0);
  assert.equal(
    await p.evaluate(() => state.store.tasks.find((t) => t.id === 'b').fields.completed),
    true,
  );
});

test('tree edit: context copy paste, undo and redo work without reading the real clipboard or hijacking text undo', async (t) => {
  const p = await fixture(t);
  await p.evaluate(() => {
    window.clip = '';
    Object.defineProperty(navigator, 'clipboard', {
      configurable: true,
      value: { writeText: async (text) => (window.clip = text), readText: async () => window.clip },
    });
  });
  const a = p.locator('[data-list-task=a] > .task-list-row .task-list-title');
  const b = p.locator('[data-list-task=b] .task-list-title');
  async function choose(el, name) {
    await el.click({ button: 'right' });
    await p.getByRole('menuitem', { name, exact: true }).click();
  }
  await choose(b, '复制');
  assert.equal(await p.evaluate(() => clip), '确认 Palboo 更新\nnotes-b');
  await choose(a, '粘贴为子任务');
  await p.locator('[data-list-task=a] [data-level="3"]').waitFor();
  assert.equal(await p.evaluate(() => state.store.tasks.at(-1).fields.notes), 'notes-b');
  await choose(a, '撤销');
  await p.locator('[data-level="3"]').waitFor({ state: 'hidden' });
  await choose(a, '重做');
  await p.locator('[data-level="3"]').waitFor();
  await choose(b, '剪切');
  assert.ok(await b.isVisible());
  await choose(a, '粘贴为子任务');
  await p.locator('[data-list-task=a] [data-list-task=b]').waitFor();
  await b.click();
  const editor = p.getByRole('textbox', { name: '重命名' });
  await editor.press('Meta+z');
  assert.equal(await p.evaluate(() => writes.at(-1).op), 'relocate');
  await editor.press('Escape');
  await b.press('Meta+z');
  await p.locator('[data-list-task=b][data-level="2"]').waitFor();
});

test('tree edit: old completed parents never leave false roots and reopening keeps the original identity', async (t) => {
  const p = await fixture(t);
  await p.evaluate(() => {
    state.store.tasks[1].fields.parentId = 'a';
    state.store.tasks[0].fields.completed = true;
    state.store.revision++;
    window.remount();
  });
  await p.locator('[data-list-task=c]').waitFor();
  assert.equal(await p.locator('[data-list-task=b]').count(), 0);
  await p.getByRole('button', { name: '查看已完成' }).click();
  await p.locator('[data-list-task=a] [role=checkbox]').click();
  await p.getByRole('button', { name: '返回待办' }).click();
  await p.locator('[data-list-task=a] [data-list-task=b]').waitFor();
  assert.deepEqual(await p.evaluate(() => writes.map((w) => w.id)), ['a']);
});

test('tree edit: title undo blocks changes from another window and never silently submits a stale edit', async (t) => {
  const p = await fixture(t);
  const a = p.locator('[data-list-task=a] .task-list-title');
  await a.click();
  const editor = p.getByRole('textbox', { name: '重命名' });
  await editor.fill('临时标题');
  await editor.press('Enter');
  await p.getByText('临时标题', { exact: true }).waitFor();
  await p.evaluate(() => {
    state.store.tasks[0].fields.title = '另一端的新标题';
    ++state.store.revision;
    window.dispatchEvent(new Event('focus'));
  });
  await p.getByText('另一端的新标题', { exact: true }).waitFor();
  await a.press('Meta+z');
  await p.getByText('待办已变化，无法安全撤销或重做。').waitFor();
  assert.equal(await p.evaluate(() => writes.length), 1);
  assert.equal(await a.innerText(), '另一端的新标题');
});

test('tree edit: restoring one child then undoing restores the whole completion receipt', async (t) => {
  const p = await fixture(t);
  await p.evaluate(() => {
    for (const item of state.store.tasks.slice(1, 3)) item.fields.parentId = 'a';
    state.store.revision++;
    window.remount();
  });
  await p.locator('[data-list-task=a] [data-list-task=b]').waitFor();
  await p.locator('[data-list-task=a] > .task-list-row [role=checkbox]').click();
  await p.locator('[data-list-task=a]').waitFor({ state: 'hidden' });
  await p.getByRole('button', { name: '查看已完成' }).click();
  await p.locator('[data-list-task=b] [role=checkbox]').click();
  await p.locator('[data-list-task=b]').waitFor({ state: 'hidden' });
  assert.equal(await p.evaluate(() => state.store.tasks[0].fields.completed), false);
  await p.locator('.task-list').press('Meta+z');
  await p.locator('[data-list-task=a]').waitFor();
  assert.deepEqual(await p.evaluate(() => state.store.completedChildren.a), ['b', 'c']);
  assert.ok(await p.evaluate(() => state.store.tasks.slice(0, 3).every((t) => t.fields.completed)));
  await p.locator('.task-list').press('Meta+Shift+z');
  await p.locator('[data-list-task=a]').waitFor({ state: 'hidden' });
  assert.deepEqual(
    await p.evaluate(() => state.store.tasks.slice(0, 3).map((t) => t.fields.completed)),
    [false, false, true],
  );
});

test('tree edit: Tab on an old draft cannot overwrite a concurrent change', async (t) => {
  const p = await fixture(t);
  const editor = p.getByRole('textbox', { name: '重命名' });
  await p.locator('[data-list-task=b] .task-list-title').click();
  await editor.fill('本地草稿');
  await p.evaluate(() => {
    state.store.tasks[1].fields.title = '修改来自另一端';
    state.store.revision++;
    window.dispatchEvent(new Event('focus'));
  });
  await p.getByText('修改来自另一端', { exact: true }).waitFor({ state: 'attached' });
  await editor.press('Tab');
  await p.waitForFunction(() => writes.length === 1);
  assert.equal(await p.evaluate(() => writes[0].expectedTask.fields.title), '确认 Palboo 更新');
  assert.equal(await p.evaluate(() => state.store.tasks[1].fields.title), '修改来自另一端');
  assert.equal(await editor.inputValue(), '本地草稿');
});

test('tree edit: cross-account and non-leaf transfers are refused before writing', async (t) => {
  const p = await editableAppleBoard(t, true);
  await p.evaluate(() => {
    state.store.appleLists.find((l) => l.id === 'errands').source = 'other-account';
    state.store.revision++;
    window.remount();
  });
  const a = p.locator('[data-list-task=a] > .task-list-row .task-list-title');
  const b = p.locator('[data-list-task=b] .task-list-title');
  await a.dragTo(b);
  await a.dragTo(p.locator('[data-board-list=errands] .board-list-name'));
  await p.evaluate(() => {
    state.store.appleLists.find((l) => l.id === 'errands').source = 'account-a';
    const child = structuredClone(state.store.tasks[0]);
    child.id = 'kid';
    child.fields.parentId = 'a';
    state.store.tasks.push(child);
    state.store.revision++;
    window.remount();
  });
  await p.locator('[data-list-task=kid]').waitFor();
  await a.dragTo(p.locator('[data-board-list=errands] .board-list-name'));
  assert.deepEqual(await p.evaluate(() => writes), []);
});

test('tree edit: promotion uses inherited Apple section even without a title edit', async (t) => {
  const p = await outlineBoard(t);
  await p.evaluate(() => {
    state.store.nativeLists = {
      default: { version: 'v', canParent: true, parents: { directions: 'pa', pa: '' } },
    };
    state.store.revision++;
    window.remount();
  });
  const child = p.locator('[data-list-task=directions] .task-list-title');
  await child.press('Shift+Tab');
  await p.waitForFunction(() => writes.length > 0);
  assert.deepEqual(
    await p.evaluate(() => [writes[0].op, writes[0].sectionId, writes[0].parentId]),
    ['relocate', 'look', null],
  );
  await p
    .getByRole('region', { name: '界面优化', exact: true })
    .locator('[data-list-task=directions][data-level="2"]')
    .waitFor();
});

test('tree edit: new Apple photos block undo of creation before the delete confirmation', async (t) => {
  const p = await fixture(t);
  await withNativeBoard(p);
  await p.locator('[data-board-list=todo] .board-list-add').click();
  const input = p.getByRole('textbox', { name: '添加待办', exact: true });
  await input.fill('待核对附件');
  await input.press('Meta+Enter');
  const row = p.getByRole('button', { name: '待核对附件', exact: true });
  await row.waitFor();
  await p.evaluate(() => {
    const item = state.store.tasks.at(-1);
    item.remote = {
      calendarId: 'LIST',
      recurring: false,
      id: 'new-remote',
      marker: 'palboo://task/' + item.id,
      fields: structuredClone(item.fields),
    };
    state.checkedDelete = true;
    state.store.nativeLists.list.images['new-remote'] = ['added-by-phone'];
    ++state.store.revision;
    window.dispatchEvent(new Event('focus'));
  });
  await p.getByRole('button', { name: '图片附件 1' }).last().waitFor();
  let dialogs = 0;
  p.on('dialog', async (d) => {
    dialogs++;
    await d.dismiss();
  });
  await row.press('Meta+z');
  await p.getByText('待办已变化，无法安全撤销或重做。').waitFor();
  assert.equal(dialogs, 0);
  assert.deepEqual(await p.evaluate(() => writes.map((w) => w.op)), ['create']);
});

test('tree drop: only the destination subtree lights up, while sorting stays on the row', async (t) => {
  const page = await outlineBoard(t);
  const list = page.locator('[data-board-list=default]');
  const section = list.locator('[data-section-id=look]');
  const parent = section.locator('[data-list-task=a]');
  const source = list.locator('[data-list-task=pin] .task-list-title');
  const mark = page.locator('[data-insert]');
  async function dragFrom(title) {
    const box = await title.boundingBox();
    await page.mouse.move(box.x + 10, box.y + 8);
    await page.mouse.down();
  }
  async function over(title, edge = false) {
    const box = await title.boundingBox();
    const y = box.y + (edge ? 2 : box.height / 2);
    await page.mouse.move(box.x + 9, y, { steps: 6 });
    await page.mouse.move(box.x + 10, y);
  }
  async function cancel() {
    await page.keyboard.press('Escape');
    await page.mouse.up();
    await mark.waitFor({ state: 'detached' });
    assert.deepEqual(await page.evaluate(() => writes), []);
  }
  for (const [theme, width] of [
    ['light', 340],
    ['dark', 240],
  ]) {
    await outlineAppearance(page, theme, width, 1);
    await source.waitFor();
    await dragFrom(source);
    for (const [target, header] of [
      [parent, '.task-list-title'],
      [section, '.task-group-title'],
      [list, '.board-list-name'],
    ]) {
      const before = await target.boundingBox();
      await over(target.locator(header).first());
      await target.locator(':scope > [data-insert=inside]').waitFor();
      assert.equal(await mark.count(), 1);
      assert.deepEqual(await target.boundingBox(), before);
      const actual = await target.evaluate((el) => {
        const row = el.querySelector(':scope > [data-insert]');
        const frames = Array.from(
          el
            .closest('.task-list')
            .querySelectorAll('[data-board-list],[data-section-id],[data-list-task]'),
        ).filter((n) => getComputedStyle(n).boxShadow !== 'none');
        return {
          covers: frames.length === 1 && frames[0] === el,
          rowShadow: getComputedStyle(row).boxShadow,
          taller: el.getBoundingClientRect().height > row.getBoundingClientRect().height,
          tinted: getComputedStyle(el).backgroundColor !== 'rgba(0, 0, 0, 0)',
        };
      });
      assert.deepEqual(actual, { covers: true, rowShadow: 'none', taller: true, tinted: true });
    }
    await cancel();
    assert.equal(await list.evaluate((el) => getComputedStyle(el).boxShadow), 'none');
  }
  await parent.locator('.task-fold').click();
  await parent.locator('.task-list-subtasks').waitFor({ state: 'detached' });
  await dragFrom(source);
  await over(parent.locator('.task-list-title'));
  await parent.locator(':scope > [data-insert=inside]').waitFor();
  assert.equal((await parent.boundingBox()).height, (await mark.boundingBox()).height);
  await page.keyboard.press('Escape');
  await page.mouse.up();
  await mark.waitFor({ state: 'detached' });
  assert.ok(await page.evaluate(() => writes.every((w) => w.op === 'collapse')));

  const local = await fixture(t);
  const peer = local.locator('[data-list-task=b]');
  await local
    .locator('[data-list-task=a] .task-list-title')
    .dragTo(peer.locator('.task-list-title'), { targetPosition: { x: 10, y: 2 } });
  await local.waitForFunction(() => writes.length === 1);
  assert.deepEqual(
    await local.evaluate(() => writes.map((w) => [w.anchorId, w.after, w.parentId])),
    [['b', false, null]],
  );
  assert.equal(await local.locator('[data-insert]').count(), 0);
});

test('tree drop: the context menu renders the shared Palboo frost and respects reduced transparency', async (t) => {
  const page = await outlineBoard(t);
  const menu = page.getByRole('menu');
  const cdp = await page.context().newCDPSession(page);
  for (const [placement, material, theme, width, reduced] of [
    ['sidebar', 'matte', 'light', 340, false],
    ['overlay', 'native-glass', 'dark', 240, false],
    ['desktop', 'frosted', 'light', 340, false],
    ['edge', 'black', 'light', 240, false],
    ['sidebar', 'frosted', 'light', 240, true],
  ]) {
    await page.evaluate(
      ({ placement, material }) => {
        window.placement = placement;
        state.appearance.surface = { theme: material, liquidVariant: 'regular' };
      },
      { placement, material },
    );
    await cdp.send('Emulation.setEmulatedMedia', {
      features: [
        { name: 'prefers-reduced-transparency', value: reduced ? 'reduce' : 'no-preference' },
      ],
    });
    await outlineAppearance(page, theme, width, 1);
    await page
      .locator('[data-list-task=a] > .task-list-row .task-list-title')
      .click({ button: 'right' });
    await menu.waitFor();
    const visual = await menu.evaluate(
      (el, theme) => {
        const reference = document.createElement('div');
        Object.assign(reference.style, window.sharedFrost(theme));
        document.body.append(reference);
        const read = (node) => {
          const style = getComputedStyle(node);
          return { background: style.backgroundColor, filter: style.backdropFilter };
        };
        const result = { actual: read(el), shared: read(reference) };
        reference.remove();
        return result;
      },
      material === 'black' ? 'dark' : theme,
    );
    if (reduced) {
      assert.equal(visual.actual.filter, 'none');
      assert.equal(visual.actual.background, 'rgb(255, 255, 255)');
    } else {
      assert.notEqual(visual.shared.filter, 'none');
      assert.deepEqual(visual.actual, visual.shared);
    }
    await page.keyboard.press('Escape');
    await menu.waitFor({ state: 'hidden' });
  }
  assert.deepEqual(await page.evaluate(() => writes), []);
});
