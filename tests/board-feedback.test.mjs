/* [INPUT]: Board and task settings with a synthetic task transport.
 * [OUTPUT]: Confirmed local writes, Apple readback, and no replay after an unknown result.
 * [POS]: Isolated browser regression. No daily data, EventKit or external network. */
import test from 'node:test';
import assert from 'node:assert/strict';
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
const task = {
  id: 'a', fields: { title:'合成旧任务', notes:'原备注', due:null, priority:0, column:'todo', completed:false },
  archived:false, deleteRequested:false, remote:null, remoteMissing:false, conflict:null,
};
const main = { id:'base', title:'合成原列表', sourceTitle:'iCloud', writable:true, sections:[] };
const other = { id:'other', title:'合成备用列表', sourceTitle:'iCloud', writable:true, sections:[] };
const state = { status:'已与 Apple 提醒事项核对', hierarchyEditable:true,
  store: {revision:1, boardEnabled:true, syncEnabled:true, bindings:{calendarId:'base',allLists:true},
    tasks:[task], appleLists:[main,other], inflight:null } };
window.writes = [];
window.mode = '';
window.recovered = () => {
  task.remote = { id:'apple-a', fields:structuredClone(task.fields), calendarId:'base', recurring:false };
  window.readFails = false;
  window.dispatchEvent(new Event('focus'));
};
window.enableDelete = () => {
  state.checkedDelete = true;
  window.recovered();
};
window.propagateCatalog = () => {
  other.title = '已经更名';
  state.store.revision++;
  window.dispatchEvent(new Event('focus'));
};
window.finishDelete = () => {
  state.store.inflight = null;
  state.store.revision++;
  state.store.tasks = [];
  window.dispatchEvent(new Event('focus'));
};
const request = async (path, data) => {
  if (!data) {
    if (window.readFails) throw Error('private path /internal/tasks');
    return structuredClone(state);
  }
  window.writes.push(data);
  if (data.op === 'update') {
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
  if (data.op === 'refreshHierarchy') {
    if (window.mode === 'failed-read') throw Error('connector internals');
    return { accounts:[] };
  }
  if (data.op === 'editHierarchy' && window.mode === 'unknown')
    throw Error('未收到目录操作回执，请先刷新目录');
  if (data.op === 'editHierarchy' && window.mode === 'ack')
    return { id:'other', presentationError:'private APFS path' };
  throw Error('Unexpected call');
};
function Settings() {
  const tasks = useTasks(false, request);
  return <div className="settings-app"><TaskSettings tasks={tasks}/></div>;
}
const root = createRoot(document.querySelector('#root'));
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
  const page = await browser.newPage({ viewport: { width: 340, height: 540 } });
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
  return page;
}

test('a confirmed local edit survives a failed follow-up read and clears once Apple agrees', async (t) => {
  const page = await visit(t);
  await page.getByRole('button', { name: '合成旧任务' }).click();
  const input = page.getByRole('textbox', { name: '重命名' });
  await input.fill('合成本机新标题');
  await page.evaluate(() => (window.mode = 'readback'));
  await input.press('Enter');
  const row = page.locator('[data-list-task="a"]');
  await row.getByRole('button', { name: '合成本机新标题' }).waitFor();
  const pending = '已保存在 Palboo，尚未同步到 Apple 提醒事项。';
  await row.getByText(pending, { exact: true }).waitFor();
  assert.equal(await page.getByText(pending, { exact: true }).count(), 1);
  assert.equal(await page.getByRole('alert').count(), 0);
  assert.equal(await page.getByText(/private path/).count(), 0);
  await page.evaluate(() => window.recovered());
  await page.getByText(pending, { exact: true }).waitFor({ state: 'detached' });
  assert.equal(await page.evaluate(() => writes.length), 1);
});

test('Apple catalog keeps drafts on failed refresh and only offers review after an unknown deletion', async (t) => {
  const page = await visit(t, true);
  const catalog = page.locator('details').filter({ hasText: '管理 Apple 列表与分区' });
  await catalog.locator('summary').click();
  const list = page.getByRole('combobox', { name: '选择管理的列表' });
  await list.selectOption('other');
  await catalog.getByRole('button', { name: '重命名「合成备用列表」' }).click();
  const draft = catalog.getByRole('textbox', { name: '列表名称' });
  await draft.fill('保留目录草稿');
  await page.evaluate(() => (window.mode = 'failed-read'));
  await catalog.getByRole('button', { name: '刷新目录' }).click();
  await page
    .getByRole('alert')
    .filter({ hasText: '暂时无法读取 Apple 列表，仍保留上次的列表。' })
    .waitFor();
  assert.equal(await list.inputValue(), 'other');
  assert.equal(await draft.inputValue(), '保留目录草稿');
  assert.equal(await page.getByText(/connector internals/).count(), 0);
  await catalog.getByRole('button', { name: '取消', exact: true }).click();
  await catalog.getByRole('button', { name: '删除「合成备用列表」' }).click();
  const confirmDelete = catalog.getByRole('button', { name: '确认删除' });
  await page.evaluate(() => (window.mode = 'unknown'));
  await confirmDelete.click();
  const unknown = 'Apple 操作结果未确认，请先在 Apple 提醒事项中核对。';
  await page.getByText(unknown, { exact: false }).waitFor();
  assert.equal(await page.getByRole('alert').count(), 1);
  assert.equal(await confirmDelete.isDisabled(), true);
  await page.getByRole('button', { name: '已核对，关闭提示' }).click();
  await page.getByText(unknown, { exact: false }).waitFor({ state: 'detached' });
  await confirmDelete.waitFor({ state: 'detached' });
  assert.equal(
    await page.evaluate(() => writes.filter((item) => item.op === 'editHierarchy').length),
    1,
  );
});

test('an Apple receipt with failed catalog readback closes the editor without losing the last list', async (t) => {
  const page = await visit(t, true);
  const catalog = page.locator('details').filter({ hasText: '管理 Apple 列表与分区' });
  await catalog.locator('summary').click();
  const list = page.getByRole('combobox', { name: '选择管理的列表' });
  await list.selectOption('other');
  await catalog.getByRole('button', { name: '重命名「合成备用列表」' }).click();
  const draft = catalog.getByRole('textbox', { name: '列表名称' });
  await draft.fill('已经更名');
  await page.evaluate(() => (window.mode = 'ack'));
  await catalog.getByRole('button', { name: '保存', exact: true }).click();
  const warning = page.getByText('Apple 已确认操作，目录暂未更新。', { exact: true });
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
  await page.getByRole('button', { name: '合成旧任务' }).waitFor();
  await page.evaluate(() => window.enableDelete());
  await page.getByRole('button', { name: '合成旧任务' }).click({ button: 'right' });
  await page.getByRole('menuitem', { name: '任务详情' }).click();
  const details = page.getByRole('dialog');
  const remove = details.getByRole('button', { name: '删除两端' });
  await remove.waitFor();
  await details.getByRole('textbox', { name: '备注' }).fill('保留中的详情草稿');
  page.once('dialog', (dialog) => dialog.accept());
  await remove.click();
  const pending = details.getByText('Apple 删除结果待确认。同步开启后会自动核对。', {
    exact: true,
  });
  await pending.waitFor();
  assert.equal(await page.locator('.board-feedback').count(), 1);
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
    .filter({ hasText: '任务已被移除，未保存内容仍保留。' })
    .waitFor();
  assert.equal(
    await details.getByRole('textbox', { name: '备注' }).inputValue(),
    '保留中的详情草稿',
  );
  assert.equal(await page.evaluate(() => writes.length), 1);
});

test('initial read failure recovers quietly without exposing diagnostic text', async (t) => {
  const page = await visit(t, false, true);
  const failed = page.getByRole('alert').filter({ hasText: '暂时无法读取本机待办。' });
  await failed.waitFor();
  assert.equal(await page.getByText(/private path/).count(), 0);
  await page.evaluate(() => window.recovered());
  await failed.waitFor({ state: 'detached' });
  await page.getByRole('button', { name: '合成旧任务' }).waitFor();
  assert.equal(await page.getByRole('status').count(), 0);
  assert.deepEqual(await page.evaluate(() => writes), []);
});
