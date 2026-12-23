/* [INPUT]: Board and task settings with a synthetic task transport.
 * [OUTPUT]: Local writes, read interruptions across hosts, Apple readback and no replay.
 * [POS]: Isolated browser regression. No daily data, EventKit or external network. */
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { build } from 'esbuild';
import { chromium } from 'playwright';

const { outputFiles } = await build({
  stdin: {
    loader: 'tsx',
    resolveDir: process.cwd(),
    contents: `
import React from 'react';
import { createRoot } from 'react-dom/client';
import { Board } from './ui/features/board/app';
import { useTasks } from './ui/features/board/api';
import { TaskSettings } from './ui/settings/task-settings';
import { setLocale } from './ui/shared/i18n.js';
window.setLocale = setLocale;
const task = {
  id: 'a', fields: { title:'合成旧任务', notes:'原备注', due:null, priority:0, column:'todo', completed:false },
  archived:false, deleteRequested:false, remote:null, remoteMissing:false, conflict:null,
};
const main = { id:'base', title:'合成原列表', sourceTitle:'iCloud', group:'Project', writable:true, sections:[] };
const other = { id:'other', title:'合成备用列表', sourceTitle:'iCloud', group:'Personal', writable:true, sections:[] };
const state = { status:'已与 Apple 提醒事项核对', hierarchyEditable:true,
  store: {revision:1, boardEnabled:true, syncEnabled:true, bindings:{calendarId:'base',allLists:true},
    tasks:[task], appleLists:[main,other], inflight:null } };
window.writes = [];
window.mode = '';
window.enableGroupManagement = () => {
  state.groupEditable = state.groupManagement = true;
  state.store.appleCatalogAccounts = [{ listIds:['base','other'], groups:[] }];
  window.mode = 'ok';
  window.dispatchEvent(new Event('focus'));
};
window.recovered = () => {
  task.remote = { id:'apple-a', fields:structuredClone(task.fields), calendarId:'base', recurring:false };
  window.readFails = false;
  window.dispatchEvent(new Event('focus'));
};
window.enableDelete = () => {
  state.checkedDelete = true;
  window.recovered();
};
window.propagateCatalog = (title = '已经更名') => {
  other.title = title;
  state.store.revision++;
  window.dispatchEvent(new Event('focus'));
};
window.changeCatalog = (mode) => {
  state.store.bindings.allLists = false;
  main.writable = mode !== 'readonly';
  state.store.appleLists = mode === 'empty' ? [] : [main,other];
  state.store.revision++;
  window.dispatchEvent(new Event('focus'));
};
window.setInflight = (action, syncEnabled, status = '已与 Apple 提醒事项核对') => {
  state.store.inflight = action ? { action, taskId:task.id } : null;
  state.store.syncEnabled = syncEnabled;
  state.status = status;
  state.store.revision++;
  window.dispatchEvent(new Event('focus'));
};
window.finishDelete = (verified = true) => {
  state.store.inflight = null;
  state.store.revision++;
  if (verified) state.store.tasks = [];
  else task.remoteMissing = true;
  window.dispatchEvent(new Event('focus'));
};
const request = async (path, data) => {
  if (!data) {
    if (window.readFails) throw Error('private path /internal/tasks');
    return structuredClone(state);
  }
  window.writes.push(data);
  if (data.op === 'modules') {
    state.store.syncEnabled = data.syncEnabled;
    state.store.revision++;
    return structuredClone(state);
  }
  if (data.op === 'update') {
    if (window.mode === 'update-fails') throw Error('synthetic task write failure');
    task.fields = data.fields;
    state.store.revision++;
    const receipt = structuredClone(state);
    if (window.mode === 'readback') window.readFails = true;
    return receipt;
  }
  if (data.op === 'deleteBoth') {
    state.store.inflight = { action:'deleteBoth', taskId:task.id };
    state.store.revision++;
    throw Error('Apple 删除未确认，本地任务已保留');
  }
  if (data.op === 'uncertain' && data.confirmChecked && state.store.inflight?.action === 'create') {
    state.store.inflight = null;
    task.archived = true;
    state.store.revision++;
    return structuredClone(state);
  }
  if (data.op === 'refreshHierarchy') {
    if (window.mode === 'failed-read') throw Error('connector internals');
    return { accounts:[{ listIds:['base','other'], groups:[{id:'group',name:'项目'}] }] };
  }
  if (data.op === 'editHierarchy' && window.mode === 'unknown')
    throw Error('未收到目录操作回执，请先刷新目录');
  if (data.op === 'editHierarchy' && window.mode === 'ack')
    return { id:'other', presentationError:'private APFS path' };
  if (data.op === 'editHierarchy' && window.mode === 'ok') {
    const list = state.store.appleLists.find(list => list.id === data.listId);
    if (data.action.endsWith('Group')) {
      const account = state.store.appleCatalogAccounts[0];
      const id = data.groupId ?? 'created-group';
      if (data.action === 'createGroup') account.groups.push({ id, name:data.title });
      if (data.action === 'renameGroup') account.groups.find(group => group.id === id).name = data.title;
      if (data.action === 'deleteGroup') account.groups = account.groups.filter(group => group.id !== id);
      state.store.revision++;
      return { id };
    }
    if (data.action === 'createList')
      state.store.appleLists.push({...main, id:'NEW',title:data.title,sections:[]});
    if (data.action === 'createSection') list.sections.push({id:'sec',title:data.title});
    if (data.action === 'renameSection')
      list.sections.find(section => section.id === data.sectionId).title = data.title;
    if (data.action === 'deleteSection')
      list.sections = list.sections.filter(section => section.id !== data.sectionId);
    state.store.revision++;
    return {id:data.action === 'createList' ? 'NEW' : 'sec'};
  }
  throw Error('Unexpected call');
};
function Settings() {
  const [active, setActive] = React.useState(true);
  window.setBoardActive = setActive;
  const tasks = useTasks(false, request);
  return <div className="settings-app"><main className="settings-content"><div data-settings-page="board" hidden={!active}><TaskSettings active={active} tasks={tasks}/></div></main></div>;
}
const root = createRoot(document.querySelector('#root'));
window.supply = disconnected => root.render(
  <Board request={request} suppliedState={state} connectionError={disconnected ? 'private host error' : undefined}
    refreshSource={async () => { window.hostReads++; window.supply(false); }} />
);
window.hostReads = 0;
if (window.showSettings) root.render(<Settings/>);
else root.render(<Board request={request} poll={false}/>);
`,
  },
  bundle: true,
  jsx: 'automatic',
  write: false,
});

async function visit(t, settings = false, readFails = false) {
  const browser = await chromium.launch({ headless: true });
  t.after(() => browser.close());
  const page = await browser.newPage({
    viewport: { width: 340, height: 540 },
    reducedMotion: 'reduce',
  });
  page.setDefaultTimeout(5000);
  await page.route('**/*', (route) =>
    route.request().url() === 'http://localhost/fixture'
      ? route.fulfill({ contentType: 'text/html', body: '<div id="root"></div>' })
      : route.abort(),
  );
  await page.goto('http://localhost/fixture');
  await page.evaluate(
    ({ settings, readFails }) => {
      window.showSettings = settings;
      window.readFails = readFails;
    },
    { settings, readFails },
  );
  await page.addScriptTag({ content: outputFiles[0].text });
  if (!settings)
    await page.addStyleTag({ content: readFileSync('ui/features/board/styles.css', 'utf8') });
  return page;
}

test('a dismissed board error reappears on a separate identical failure without shifting the task row', async (t) => {
  const page = await visit(t);
  const row = page.locator('[data-list-task="a"]');
  const toggle = row.getByRole('checkbox', { name: '完成任务：合成旧任务' });
  await toggle.waitFor();
  const before = await row.boundingBox();
  await page.evaluate(() => (window.mode = 'update-fails'));
  const panel = page.locator('.board-main > .palboo-feedback-center');
  const error = panel.getByRole('alert').filter({ hasText: '本机写入结果未确认，请核对清单。' });
  await toggle.click();
  await error.waitFor();
  assert.deepEqual(await row.boundingBox(), before);
  await panel.getByRole('button', { name: '关闭提示' }).click();
  await error.waitFor({ state: 'detached' });
  assert.equal(await page.evaluate(() => writes.length), 1);
  await toggle.click();
  await error.waitFor();
  assert.equal(await panel.locator('.palboo-feedback').count(), 1);
  assert.equal(await page.evaluate(() => writes.length), 2);
});

test('the saved local edit stays visible while Apple sync and passive read recovery are silent', async (t) => {
  const page = await visit(t);
  await page.getByRole('button', { name: '合成旧任务', exact: true }).click();
  const input = page.getByRole('textbox', { name: '重命名' });
  await input.fill('合成本机新标题');
  await page.evaluate(() => (window.mode = 'readback'));
  await input.press('Enter');
  const row = page.locator('[data-list-task="a"]');
  await row.getByRole('button', { name: '合成本机新标题', exact: true }).waitFor();
  assert.equal(await page.locator('.palboo-feedback').count(), 0);
  assert.equal(await page.getByRole('alert').count(), 0);
  assert.equal(await page.getByText(/private path/).count(), 0);
  await page.evaluate(() => window.recovered());
  await row.getByRole('button', { name: '合成本机新标题', exact: true }).waitFor();
  assert.equal(await page.locator('.palboo-feedback').count(), 0);
  assert.equal(await page.evaluate(() => writes.length), 1);
});

test('a persistent read failure keeps the confirmed edit and offers only a read retry', async (t) => {
  const page = await visit(t);
  await page.getByRole('button', { name: '合成旧任务', exact: true }).click();
  const input = page.getByRole('textbox', { name: '重命名' });
  await input.fill('合成保留内容');
  await page.evaluate(() => (window.mode = 'readback'));
  await input.press('Enter');
  const title = page.getByRole('button', { name: '合成保留内容', exact: true });
  await title.waitFor();
  assert.equal(await page.getByRole('alert').count(), 0);
  const alert = page.getByRole('alert').filter({ hasText: '本机清单未能刷新' });
  await alert.waitFor();
  assert.match(await alert.innerText(), /上次确认于 .*\d{2}:\d{2}:\d{2}.*Apple 同步状态待核对/);
  assert.equal(await page.getByText(/private path/).count(), 0);
  const retry = page.getByRole('button', { name: '重新读取', exact: true });
  await retry.click();
  assert(await alert.isVisible());
  await page.evaluate(() => (window.readFails = false));
  await retry.click();
  await alert.waitFor({ state: 'detached' });
  assert(await title.isVisible());
  assert.equal(await page.evaluate(() => writes.length), 1);
});

test('a write attempted during a brief read failure waits for a fresh list without replay', async (t) => {
  const page = await visit(t);
  const toggle = page.getByRole('checkbox', { name: '完成任务：合成旧任务' });
  await toggle.waitFor();
  await page.evaluate(() => {
    window.readFails = true;
    window.dispatchEvent(new Event('focus'));
  });
  assert.equal(await page.getByRole('alert').count(), 0);
  await toggle.click();
  const alert = page.getByRole('alert').filter({ hasText: '本机清单未能刷新' });
  await alert.waitFor({ timeout: 1500 });
  await page.evaluate(() => window.recovered());
  await alert.waitFor({ state: 'detached' });
  assert.deepEqual(await page.evaluate(() => writes), []);
  assert(!(await toggle.isChecked()));
});

test('host recovery uses the owner read and keeps an unchanged projection and draft', async (t) => {
  const page = await visit(t);
  await page.evaluate(() => window.supply(false));
  await page.getByRole('button', { name: '合成旧任务', exact: true }).click();
  const input = page.getByRole('textbox', { name: '重命名' });
  await input.fill('未提交的修改');
  await page.evaluate(() => window.supply(true));
  const alert = page.getByRole('alert').filter({ hasText: '本机清单未能刷新' });
  await alert.waitFor();
  assert.equal(await page.getByText('private host error').count(), 0);
  assert.equal(await input.inputValue(), '未提交的修改');
  await page.getByRole('button', { name: '重新读取', exact: true }).click();
  await alert.waitFor({ state: 'detached' });
  assert.equal(await page.evaluate(() => window.hostReads), 1);
  assert.deepEqual(await page.evaluate(() => writes), []);
  assert.equal(await input.inputValue(), '未提交的修改');
});

test('settings recovery preserves the sync switch, retries reads and never toggles it', async (t) => {
  const page = await visit(t, true);
  const sync = page.getByRole('switch', { name: 'Apple 提醒事项同步', exact: true });
  await page.waitForFunction(
    () => document.querySelector('#reminders-enabled')?.getAttribute('aria-checked') === 'true',
  );
  const before = await page.evaluate(() => writes.length);
  await page.evaluate(() => {
    window.readFails = true;
    window.dispatchEvent(new Event('focus'));
  });
  const alert = page.getByRole('alert').filter({ hasText: '本机清单未能刷新' });
  await alert.waitFor();
  assert(await sync.isDisabled());
  assert.equal(await sync.getAttribute('aria-checked'), 'true');
  await page.evaluate(() => (window.readFails = false));
  await page.getByRole('button', { name: '重新读取', exact: true }).click();
  await alert.waitFor({ state: 'detached' });
  assert(await sync.isEnabled());
  assert.equal(await page.evaluate(() => writes.length), before);
});

async function inlineCatalog(page) {
  const catalog = page.locator('#reminders-catalog');
  await catalog.getByRole('button', { name: '刷新目录', disabled: false }).waitFor();
  return catalog;
}

test('Apple catalog is inline and retains separate drafts across list changes and page visits', async (t) => {
  const page = await visit(t, true);
  const catalog = await inlineCatalog(page);
  await page.getByRole('heading', { name: '管理 Apple 群组、列表与分区' }).waitFor();
  assert.equal(
    await page.locator('#settings-tasks [data-settings-detail], #settings-tasks details').count(),
    0,
  );
  assert.equal(await page.getByRole('button', { name: '返回设置' }).count(), 0);
  assert.deepEqual(await page.evaluate(() => writes.map((item) => item.op)), ['refreshHierarchy']);
  const list = catalog.getByRole('combobox', { name: '选择管理的列表' });
  for (const select of [list, page.getByRole('combobox', { name: '默认列表' })]) {
    assert.equal(await select.locator('option:checked').textContent(), '合成原列表');
    assert.equal(await select.getAttribute('title'), 'iCloud / Project / 合成原列表');
    assert.deepEqual(
      await select.locator('optgroup').evaluateAll((groups) => groups.map((g) => g.label)),
      ['iCloud / Project', 'iCloud / Personal'],
    );
  }
  assert.equal(await catalog.getByRole('button', { name: /删除/ }).count(), 0);
  await catalog.getByRole('button', { name: '重命名「合成原列表」' }).click();
  assert.equal(await catalog.getByRole('button', { name: /删除/ }).count(), 0);
  await catalog.getByRole('textbox', { name: '列表名称' }).fill('原列表改名草稿');
  await list.selectOption('other');
  await catalog.getByRole('button', { name: '新建分区' }).click();
  const section = catalog.getByRole('textbox', { name: '分区名称' });
  await section.fill('分区草稿');
  await page.evaluate(() => window.setBoardActive(false));
  await catalog.waitFor({ state: 'hidden' });
  await page.evaluate(() => window.setBoardActive(true));
  await inlineCatalog(page);
  assert.equal(await list.inputValue(), 'other');
  assert.equal(await section.inputValue(), '分区草稿');
  await list.selectOption('base');
  assert.equal(
    await catalog.getByRole('textbox', { name: '列表名称' }).inputValue(),
    '原列表改名草稿',
  );
  assert.deepEqual(await page.evaluate(() => writes.map((item) => item.op)), [
    'refreshHierarchy',
    'refreshHierarchy',
  ]);
});

test('settings create, display, rename and confirm deletion of an Apple group by ID', async (t) => {
  const page = await visit(t, true);
  const catalog = await inlineCatalog(page);
  await page.evaluate(() => window.enableGroupManagement());
  await catalog.getByRole('button', { name: '新建群组' }).click();
  await catalog.getByRole('textbox', { name: '群组名称' }).fill('新群组');
  await catalog.getByRole('button', { name: '保存', exact: true }).click();
  await catalog.getByRole('button', { name: '重命名「新群组」' }).click();
  await catalog.getByRole('textbox', { name: '群组名称' }).fill('改名群组');
  await catalog.getByRole('button', { name: '保存', exact: true }).click();
  await catalog.getByRole('button', { name: '重命名「改名群组」' }).click();
  await catalog.getByRole('button', { name: '删除「改名群组」' }).click();
  await page.getByRole('button', { name: '确认删除', exact: true }).click();
  await catalog.getByRole('button', { name: '新建群组' }).waitFor();
  assert.equal(await catalog.getByText('改名群组', { exact: true }).count(), 0);
  assert.deepEqual(
    await page.evaluate(() =>
      writes
        .filter(({ op }) => op === 'editHierarchy')
        .map(({ action, listId, groupId, expectedTitle }) => [
          action,
          listId,
          groupId,
          expectedTitle,
        ]),
    ),
    [
      ['createGroup', 'base', undefined, undefined],
      ['renameGroup', 'base', 'created-group', '新群组'],
      ['deleteGroup', 'base', 'created-group', '改名群组'],
    ],
  );
});

test('long Apple list names stay on one line while the picker keeps the full name', async (t) => {
  const page = await visit(t, true);
  for (const path of [
    'ui/settings/components/ui/metrics.css',
    'ui/settings/components/ui/native-select.css',
    'ui/shared/select-picker.css',
    'ui/settings/settings-controls.css',
  ]) {
    await page.addStyleTag({ content: readFileSync(path, 'utf8') });
  }
  const catalog = await inlineCatalog(page);
  const list = catalog.getByRole('combobox', { name: '选择管理的列表' });
  const before = await list.boundingBox();
  const title = 'Palboo 项目跨设备体验核对与设计规范更新';
  await page.evaluate((title) => window.propagateCatalog(title), title);
  await list.getByRole('option', { name: title }).waitFor({ state: 'attached' });
  await list.selectOption('other');
  assert.equal(await list.getAttribute('title'), 'iCloud / Personal / ' + title);
  const after = await list.boundingBox();
  assert.equal(after.height, before.height);
  assert.equal(after.width, before.width);
  assert.equal(await list.evaluate((el) => getComputedStyle(el).whiteSpace), 'nowrap');
});

test('single-list scope, read-only lists and an empty catalog keep only available actions', async (t) => {
  const page = await visit(t, true);
  const catalog = await inlineCatalog(page);
  await page.evaluate(() => window.changeCatalog('single'));
  await catalog.getByRole('combobox').waitFor({ state: 'detached' });
  assert.equal(await catalog.getByRole('button', { name: '新建列表' }).count(), 0);
  await catalog.getByRole('button', { name: '新建分区' }).waitFor();
  await page.evaluate(() => window.changeCatalog('readonly'));
  await catalog.getByText('只读', { exact: true }).waitFor();
  assert.equal(await catalog.getByRole('button', { name: /重命名|新建|删除/ }).count(), 0);
  await page.evaluate(() => {
    window.setLocale('en');
    window.changeCatalog('empty');
  });
  await catalog.getByText('No Reminders lists found.').waitFor();
  await catalog.getByRole('button', { name: 'Refresh directory' }).click();
  assert.deepEqual(await page.evaluate(() => writes.map((item) => item.op)), [
    'refreshHierarchy',
    'refreshHierarchy',
  ]);
});

test('Apple list creation uses the selected group, and section edits keep the original identity', async (t) => {
  const page = await visit(t, true);
  const catalog = await inlineCatalog(page);
  await page.evaluate(() => (window.mode = 'ok'));
  await catalog.getByRole('button', { name: '新建列表' }).click();
  await catalog.getByRole('textbox', { name: '列表名称' }).fill('合成新列表');
  await catalog.getByRole('combobox', { name: '所属群组' }).selectOption('group');
  await catalog.getByRole('button', { name: '保存', exact: true }).click();
  await catalog.getByRole('button', { name: '重命名「合成新列表」' }).waitFor();
  await catalog.getByRole('button', { name: '新建分区' }).click();
  const section = catalog.getByRole('textbox', { name: '分区名称' });
  await section.fill('本周');
  await section.press('Enter');
  await catalog.getByRole('button', { name: '重命名「本周」' }).click();
  await section.fill('下周');
  await section.press('Enter');
  await catalog.getByRole('button', { name: '重命名「下周」' }).click();
  const remove = catalog.getByRole('button', { name: '删除「下周」' });
  await remove.click();
  const dialog = page.getByRole('dialog');
  await dialog.getByRole('button', { name: '取消' }).click();
  assert.equal(await section.inputValue(), '下周');
  await remove.click();
  await dialog.getByRole('button', { name: '确认删除' }).click();
  await catalog.getByRole('button', { name: '新建分区' }).waitFor();
  const edits = await page.evaluate(() => writes.filter((item) => item.op === 'editHierarchy'));
  assert.equal(edits[0].targetGroupId, 'group');
  assert.ok(edits[0].requestId && edits[1].requestId);
  assert.deepEqual(
    edits.map(({ action, listId, sectionId, expectedTitle, title }) => [
      action,
      listId,
      sectionId,
      expectedTitle,
      title,
    ]),
    [
      ['createList', 'base', undefined, undefined, '合成新列表'],
      ['createSection', 'NEW', undefined, undefined, '本周'],
      ['renameSection', 'NEW', 'sec', '本周', '下周'],
      ['deleteSection', 'NEW', 'sec', '下周', undefined],
    ],
  );
});

test('Apple catalog keeps drafts on failed refresh and only offers review after an unknown deletion', async (t) => {
  const page = await visit(t, true);
  const catalog = await inlineCatalog(page);
  const list = page.getByRole('combobox', { name: '选择管理的列表' });
  await list.selectOption('other');
  await catalog.getByRole('button', { name: '重命名「合成备用列表」' }).click();
  const draft = catalog.getByRole('textbox', { name: '列表名称' });
  await draft.fill('保留目录草稿');
  await page.evaluate(() => (window.mode = 'failed-read'));
  await catalog.getByRole('button', { name: '刷新目录' }).click();
  await page
    .getByRole('alert')
    .filter({ hasText: '请打开提醒事项连接器，再刷新 Apple 列表。' })
    .waitFor();
  assert.equal(await list.inputValue(), 'other');
  assert.equal(await draft.inputValue(), '保留目录草稿');
  assert.equal(await page.getByText(/connector internals/).count(), 0);
  await catalog.getByRole('button', { name: '删除「合成备用列表」' }).click();
  const confirmDelete = catalog.getByRole('button', { name: '确认删除' });
  await page.evaluate(() => (window.mode = 'unknown'));
  await confirmDelete.click();
  const unknown = 'Apple 操作结果未确认，请先在 Apple 提醒事项中核对。';
  await page.getByText(unknown, { exact: false }).waitFor();
  assert.equal(await page.getByRole('alert').count(), 1);
  await page.getByRole('dialog').waitFor({ state: 'hidden' });
  assert.equal(
    await catalog.getByRole('button', { name: '删除「合成备用列表」' }).isDisabled(),
    true,
  );
  await page.evaluate(() => window.setBoardActive(false));
  await catalog.waitFor({ state: 'hidden' });
  await page.evaluate(() => window.setBoardActive(true));
  await page.getByText(unknown, { exact: false }).waitFor();
  await page.getByRole('button', { name: '已核对，关闭提示' }).click();
  await page.getByText(unknown, { exact: false }).waitFor({ state: 'detached' });
  await inlineCatalog(page);
  assert.equal(await draft.inputValue(), '保留目录草稿');
  assert.equal(
    await page.evaluate(() => writes.filter((item) => item.op === 'editHierarchy').length),
    1,
  );
});

test('an Apple receipt with failed catalog readback closes the editor without losing the last list', async (t) => {
  const page = await visit(t, true);
  const catalog = await inlineCatalog(page);
  const list = page.getByRole('combobox', { name: '选择管理的列表' });
  await list.selectOption('other');
  await catalog.getByRole('button', { name: '重命名「合成备用列表」' }).click();
  const draft = catalog.getByRole('textbox', { name: '列表名称' });
  await draft.fill('已经更名');
  await page.evaluate(() => (window.mode = 'ack'));
  await catalog.getByRole('button', { name: '保存', exact: true }).click();
  const warning = page.getByText('Apple 已保存，请在任务清单设置中刷新目录。', { exact: true });
  await warning.waitFor();
  await draft.waitFor({ state: 'detached' });
  assert.equal(await list.inputValue(), 'other');
  assert.equal(await catalog.getByText('合成备用列表', { exact: true }).last().isVisible(), true);
  await page.evaluate(() => window.propagateCatalog());
  await catalog.getByText('已经更名', { exact: true }).last().waitFor();
  await warning.waitFor({ state: 'detached' });
  assert.equal(
    await page.evaluate(() => writes.filter((item) => item.op === 'editHierarchy').length),
    1,
  );
});

test('an unconfirmed two-sided deletion stays locked until sync verifies the result', async (t) => {
  const page = await visit(t);
  await page.getByRole('button', { name: '合成旧任务', exact: true }).waitFor();
  await page.evaluate(() => window.enableDelete());
  await page.getByRole('button', { name: '合成旧任务', exact: true }).dblclick();
  const details = page.getByRole('dialog');
  const remove = details.getByRole('button', { name: '删除两端' });
  await details.getByRole('textbox', { name: '备注' }).fill('保留中的详情草稿');
  await details.getByRole('button', { name: '移除待办' }).click();
  await remove.waitFor();
  page.once('dialog', (dialog) => dialog.accept());
  await remove.click();
  const pending = details.getByText('Apple 操作结果未确认，请先在 Apple 提醒事项中核对。', {
    exact: true,
  });
  await pending.waitFor();
  const card = details.locator(
    '.task-details-content > .palboo-feedback-center > .palboo-feedback',
  );
  assert.equal(await card.count(), 1);
  assert.equal(await card.locator('.palboo-feedback-dismiss').count(), 0);
  const cardBounds = await card.boundingBox();
  const footerBounds = await details.locator('footer').boundingBox();
  assert.ok(cardBounds.y + cardBounds.height <= footerBounds.y);
  assert.equal(await remove.isDisabled(), true);
  assert.equal(
    await details.getByRole('textbox', { name: '备注' }).inputValue(),
    '保留中的详情草稿',
  );
  assert.equal(await page.getByRole('button', { name: '已核对，关闭提示' }).count(), 0);
  await page.evaluate(() => window.finishDelete());
  await pending.waitFor({ state: 'detached' });
  await details
    .getByRole('alert')
    .filter({ hasText: '任务已被移除，请返回清单。草稿已保留。' })
    .waitFor();
  assert.equal(
    await details.getByRole('textbox', { name: '备注' }).inputValue(),
    '保留中的详情草稿',
  );
  assert.equal(await page.evaluate(() => writes.length), 1);
});

test('automatic update and delete checks stay silent until the user has a blocker to fix', async (t) => {
  const page = await visit(t);
  const toggle = page.getByRole('checkbox', { name: '完成任务：合成旧任务' });
  await toggle.waitFor();
  await page.evaluate(() => window.setInflight('update', false));
  const paused = page.getByText('Apple 同步结果未确认，请在任务清单设置中开启同步。', {
    exact: true,
  });
  await paused.waitFor();
  assert.equal(await toggle.isDisabled(), true);
  await page.evaluate(() => window.setInflight('deleteBoth', true));
  await paused.waitFor({ state: 'detached' });
  assert.equal(await page.locator('.palboo-feedback').count(), 0);
  assert.equal(await toggle.isDisabled(), true);
  await page.evaluate(() => window.setInflight('update', true, '无法读取本机提醒事项连接器'));
  const blocked = page.getByText('请打开提醒事项连接器，再刷新 Apple 列表。', { exact: true });
  await blocked.waitFor();
  assert.equal(await page.locator('.palboo-feedback').count(), 1);
  await page.evaluate(() => window.setInflight(null, true));
  await blocked.waitFor({ state: 'detached' });
  assert.equal(await toggle.isDisabled(), false);
  assert.deepEqual(await page.evaluate(() => writes), []);
});

test('the unknown creation retains the explicit check-and-archive action', async (t) => {
  const page = await visit(t);
  await page.getByRole('button', { name: '合成旧任务', exact: true }).waitFor();
  await page.evaluate(() => window.setInflight('create', true));
  await page.getByText('创建结果未确认，请在 Apple 提醒事项中核对。').waitFor();
  const archive = page.getByRole('button', { name: '已核对，归档本地记录' });
  assert.equal(await page.locator('.palboo-feedback-dismiss').count(), 0);
  page.once('dialog', (dialog) => dialog.dismiss());
  await archive.click();
  assert.deepEqual(await page.evaluate(() => writes), []);
  page.once('dialog', (dialog) => dialog.accept());
  await archive.click();
  await archive.waitFor({ state: 'detached' });
  assert.deepEqual(
    await page.evaluate(() => writes.map(({ op, confirmChecked }) => [op, confirmChecked])),
    [['uncertain', true]],
  );
});

test('a deletion without proof keeps the task and its original-reminder recovery action', async (t) => {
  const page = await visit(t);
  await page.getByRole('button', { name: '合成旧任务', exact: true }).waitFor();
  await page.evaluate(() => window.enableDelete());
  await page.evaluate(() => window.setInflight('deleteBoth', true));
  await page.evaluate(() => window.finishDelete(false));
  const recovery = page.locator('[data-list-task="a"] .task-recovery');
  await recovery.getByText('需要处理', { exact: true }).click();
  const restore = recovery.getByRole('button', { name: '创建新提醒并恢复同步' });
  await restore.waitFor();
  page.once('dialog', (dialog) => dialog.dismiss());
  await restore.click();
  assert.deepEqual(await page.evaluate(() => writes), []);
});

test('initial read failure recovers quietly without exposing diagnostic text', async (t) => {
  const page = await visit(t, false, true);
  const failed = page
    .getByRole('alert')
    .filter({ hasText: '无法读取本机待办。请确认 Palboo 正在运行，再打开清单。' });
  await failed.waitFor();
  assert.equal(await page.locator('body > .palboo-feedback-center[data-fixed]').count(), 1);
  assert.equal(await page.locator('.palboo-feedback-dismiss').count(), 0);
  assert.equal(await page.getByText(/private path/).count(), 0);
  await page.evaluate(() => window.recovered());
  await failed.waitFor({ state: 'detached' });
  await page.getByRole('button', { name: '合成旧任务', exact: true }).waitFor();
  assert.equal(await page.getByRole('status').count(), 0);
  assert.deepEqual(await page.evaluate(() => writes), []);
});

test('a saved sync switch uses its checked state without an extra notice', async (t) => {
  const page = await visit(t, true);
  assert.equal(await page.locator('#board-reminders-sync > summary').count(), 0);
  const sync = page.getByRole('switch', { name: 'Apple 提醒事项同步', exact: true });
  await page.waitForFunction(
    () => document.querySelector('#reminders-enabled')?.getAttribute('aria-checked') === 'true',
  );
  await sync.click();
  await page.waitForFunction(
    () => document.querySelector('#reminders-enabled')?.getAttribute('aria-checked') === 'false',
  );
  assert.equal(await page.locator('#settings-feedback-center [data-feedback-content]').count(), 0);
  assert.equal(await page.locator('#settings-tasks [role="status"]').count(), 0);
  assert.deepEqual(
    await page.evaluate(() => writes.map(({ op, syncEnabled }) => [op, syncEnabled])),
    [
      ['refreshHierarchy', undefined],
      ['modules', false],
    ],
  );
});
