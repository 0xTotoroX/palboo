/* [INPUT]: Built local service and synthetic tasks in a temporary data directory.
 * [OUTPUT]: Board/API behavior assertions and light/dark screenshots.
 * [POS]: Isolated regression; never authorizes or writes Apple reminders.
 * [PROTOCOL]: Keep tests/AGENTS.md in sync. */
import { openSettingsPage } from './settings-navigation.mjs';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, mkdirSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { spawn } from 'node:child_process';
import { chromium } from 'playwright';
import { prepareTestBinary } from '../scripts/verify.mjs';
const root = resolve(import.meta.dirname, '..');
const data = mkdtempSync(join(tmpdir(), 'buddy-board-'));
writeFileSync(join(data, 'panel.json'), JSON.stringify({ language: 'zh-CN' }));
const report = join(root, 'target/reports/board');
mkdirSync(report, { recursive: true });
const artifact = prepareTestBinary();
let child, browser;
async function start() {
  child = spawn(
    artifact.binary,
    ['--data-dir', data, 'serve', '--port', '0', '--cdp', 'http://127.0.0.1:9'],
    { stdio: 'ignore' },
  );
  for (let i = 0; i < 100; i++) {
    try {
      const runtime = JSON.parse(readFileSync(join(data, 'runtime.json')));
      const alive = await fetch(`http://127.0.0.1:${runtime.port}/api/state`, {
        headers: { Authorization: `Bearer ${runtime.token}` },
      });
      if (alive.ok) return runtime;
    } catch {}
    await new Promise((r) => setTimeout(r, 100));
  }
  throw Error('service did not start');
}
async function stop() {
  if (!child || child.exitCode !== null) return;
  const done = new Promise((r) => child.once('exit', r));
  child.kill('SIGTERM');
  await done;
}
let runtime = await start();
async function api(path, body) {
  const response = await fetch(`http://127.0.0.1:${runtime.port}/api/${path}`, {
    method: body ? 'POST' : 'GET',
    headers: { Authorization: `Bearer ${runtime.token}`, 'Content-Type': 'application/json' },
    body: body ? JSON.stringify(body) : undefined,
  });
  const value = await response.json();
  if (!response.ok) throw Error(value.message);
  return value;
}
async function command(body) {
  const { store } = await api('tasks/state');
  return api('tasks/command', { revision: store.revision, ...body });
}
const fields = (title) => ({
  title,
  notes: '',
  due: null,
  priority: 0,
  column: 'todo',
  completed: false,
  parentId: null,
});
try {
  for (const [path, method] of [
    ['state', 'GET'],
    ['command', 'POST'],
  ]) {
    const r = await fetch(`http://127.0.0.1:${runtime.port}/api/tasks/${path}`, {
      method,
      headers: { 'Content-Type': 'application/json' },
      body: method === 'POST' ? '{}' : undefined,
    });
    assert.equal(r.status, 401);
  }
  await command({ op: 'modules', boardEnabled: true });
  browser = await chromium.launch({
    ...(process.env.PALBOO_CHROME_BIN
      ? { executablePath: process.env.PALBOO_CHROME_BIN }
      : { channel: 'chrome' }),
    headless: true,
  });
  const page = await browser.newPage({ locale: 'zh-CN', viewport: { width: 1200, height: 820 } });
  const failures = [];
  page.on('pageerror', (e) => {
    failures.push(e.message);
    console.error(e);
  });
  await page.goto(`http://127.0.0.1:${runtime.port}/board.html#token=${runtime.token}`);
  await page.locator('[data-view-mode="list"]').waitFor();
  const entry = (id) => page.locator(`[data-board-entry="${id}"]`);
  const list = (id) => page.locator(`[data-board-list="${id}"]`);
  const back = page.locator('[data-board-back]');
  await entry('todo').click();
  const addBtn = page.getByRole('button', { name: '添加待办', exact: true });
  await addBtn.click();
  const titleField = page.getByRole('textbox', { name: '添加待办', exact: true });
  await titleField.fill('整理下一次发布');
  await titleField.dispatchEvent('keydown', { key: 'Escape', isComposing: true });
  assert.equal(await titleField.inputValue(), '整理下一次发布');
  await titleField.press('Escape');
  assert.ok(await addBtn.evaluate((button) => button === document.activeElement));
  await addBtn.press('Enter');
  await titleField.fill('整理下一次发布');
  await command({ op: 'windowSize', size: [980, 680] });
  await page.getByRole('button', { name: '保存待办', exact: true }).click();
  await page.getByRole('button', { name: '任务详情：整理下一次发布', exact: true }).waitFor();

  // Edit task category, notes, priority, and due date in TaskDetails.
  await page.getByRole('button', { name: '任务详情：整理下一次发布', exact: true }).click();
  const details = page.getByRole('dialog', { name: '任务详情' });
  await details.waitFor();
  await details.getByLabel('分组', { exact: true }).selectOption('doing');
  await details.getByLabel('备注', { exact: true }).fill('保留任务说明');
  await details.getByLabel('优先级', { exact: true }).selectOption('1');
  await details.getByLabel('截止日期', { exact: true }).fill('2026-10-20');
  await details.getByRole('button', { name: '保存', exact: true }).click();
  await details.waitFor({ state: 'hidden' });
  await list('todo').getByText('整理下一次发布', { exact: true }).waitFor({ state: 'detached' });
  await back.click();
  await entry('doing').click();
  await list('doing').getByText('整理下一次发布', { exact: true }).waitFor();
  let state = await api('tasks/state');
  assert.equal(state.store.tasks[0].fields.priority, 1);
  assert.equal(state.store.tasks[0].fields.notes, '保留任务说明');
  assert.equal(state.store.tasks[0].fields.column, 'doing');
  assert.equal(state.store.tasks[0].fields.due.day, 20);

  const remove = page.getByRole('button', { name: '删除任务：整理下一次发布', exact: true });
  await page.mouse.move(0, 0);
  await remove.evaluate(async (node) => {
    while (getComputedStyle(node).opacity !== '0') await new Promise((r) => setTimeout(r, 20));
  });
  await page.getByText('整理下一次发布', { exact: true }).hover();
  await remove.evaluate(async (node) => {
    while (getComputedStyle(node).opacity !== '1') await new Promise((r) => setTimeout(r, 20));
  });
  assert.equal(await remove.evaluate((node) => getComputedStyle(node).pointerEvents), 'auto');
  await page.mouse.move(0, 0);
  await remove.focus();
  await remove.evaluate(async (node) => {
    while (getComputedStyle(node).opacity !== '1') await new Promise((r) => setTimeout(r, 20));
  });

  await command({
    op: 'create',
    fields: { ...fields('完善大纲交互'), notes: '三级大纲。', priority: 1 },
  });
  await command({
    op: 'create',
    fields: { ...fields('拆分子任务步骤') },
  });
  await command({
    op: 'create',
    fields: {
      ...fields('等待设计反馈'),
      column: 'waiting',
      due: { year: 2026, month: 10, day: 1, hour: null, minute: null, timeZone: null },
    },
  });
  await command({ op: 'create', fields: { ...fields('完成本地数据持久化'), completed: true } });
  await page.reload();
  await entry('todo').click();
  await page.getByText('完善大纲交互', { exact: true }).waitFor();
  assert.equal(await list('todo').getByText('等待设计反馈', { exact: true }).count(), 1);

  // Tab indents sibling root task under `完善大纲交互` (Level 3) and persists via backend.
  const subTitleBtn = page.getByRole('button', { name: '任务详情：拆分子任务步骤', exact: true });
  await subTitleBtn.focus();
  await page.keyboard.press('Tab');
  await page.locator('[data-level="3"]').getByText('拆分子任务步骤', { exact: true }).waitFor();
  state = await api('tasks/state');
  const parentTask = state.store.tasks.find((t) => t.fields.title === '完善大纲交互');
  const childTask = state.store.tasks.find((t) => t.fields.title === '拆分子任务步骤');
  assert.equal(childTask.fields.parentId, parentTask.id);

  await page.screenshot({ path: join(report, 'light.png'), fullPage: true });
  await page.emulateMedia({ colorScheme: 'dark' });
  await page.screenshot({ path: join(report, 'dark.png'), fullPage: true });
  await page.setViewportSize({ width: 360, height: 600 });
  await page.screenshot({ path: join(report, 'narrow.png'), fullPage: true });
  assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true);

  // Existing column-collapse preferences survive directory navigation and reload.
  assert.equal(await list('todo').locator('[data-list-task]').count(), 3);
  await page.getByRole('button', { name: '收起子任务：完善大纲交互', exact: true }).click();
  await page.locator('[data-level="3"]').waitFor({ state: 'detached' });
  await command({ op: 'collapse', target: 'column', id: 'todo', collapsed: true });
  await back.click();
  await entry('todo').waitFor();
  assert.equal(await page.locator('[data-list-task]').count(), 0);
  await page.reload();
  await entry('todo').click();
  assert.equal(await list('todo').locator('[data-list-task]').count(), 2);
  assert.equal(await list('todo').locator('[data-level="3"]').count(), 0);
  state = await api('tasks/state');
  assert.ok(state.store.collapsedTasks.includes(parentTask.id));
  assert.ok(state.store.collapsedColumns.includes('todo'));
  await page.getByRole('button', { name: '展开子任务：完善大纲交互', exact: true }).click();
  await page.locator('[data-level="3"]').getByText('拆分子任务步骤', { exact: true }).waitFor();

  await command({
    op: 'archive',
    id: (await api('tasks/state')).store.tasks.find((t) => t.fields.title === '等待设计反馈').id,
    archived: true,
  });
  await page.reload();
  await entry('todo').click();
  await page.getByRole('button', { name: '查看已完成', exact: true }).click();
  await list('todo').getByText('等待设计反馈', { exact: true }).waitFor();
  await stop();
  runtime = await start();
  state = await api('tasks/state');
  assert.equal(state.store.tasks.length, 5);
  assert.equal(state.store.tasks.find((t) => t.fields.title === '等待设计反馈').archived, true);
  const stale = state.store.revision;
  await command({ op: 'modules', boardEnabled: false });
  await assert.rejects(
    () => api('tasks/command', { op: 'create', revision: stale, fields: fields('late') }),
    /刷新/,
  );
  assert.equal((await api('tasks/state')).store.syncEnabled, false);
  await command({ op: 'modules', boardEnabled: true });
  await page.goto(`http://127.0.0.1:${runtime.port}/board.html#token=${runtime.token}`);
  await entry('todo').click();
  await page.getByRole('button', { name: '查看已完成', exact: true }).click();
  await list('todo').getByText('完成本地数据持久化', { exact: true }).waitFor();
  await page.getByRole('checkbox', { name: '恢复任务：等待设计反馈', exact: true }).click();
  await page.getByText('等待设计反馈', { exact: true }).waitFor({ state: 'detached' });
  await page.getByRole('button', { name: '返回待办', exact: true }).click();
  await list('todo').getByText('等待设计反馈', { exact: true }).waitFor();
  state = await api('tasks/state');
  assert.equal(state.store.tasks.length, 5);
  const legacy = state.store.tasks.find((t) => t.fields.title === '等待设计反馈');
  assert.equal(legacy.fields.column, 'waiting');
  assert.equal(legacy.fields.due.day, 1);
  assert.equal(legacy.archived, false);

  // Group personalization & Reminders settings belong to Settings; board keeps stable IDs.
  assert.equal(await page.getByRole('button', { name: '新增分组', exact: true }).count(), 0);
  const settings = await browser.newPage({
    locale: 'zh-CN',
    viewport: { width: 980, height: 900 },
  });
  await settings.goto(`http://127.0.0.1:${runtime.port}/#token=${runtime.token}`);
  await openSettingsPage(settings, 'board');
  assert.equal(await settings.locator('#task-display-mode,#board-view-mode').count(), 0);
  assert.equal(await settings.locator('#reminders-enabled').isVisible(), true);
  await settings.getByLabel('分组名称：待办', { exact: true }).fill('准备做');
  await settings.getByRole('button', { name: '保存分组：待办', exact: true }).click();
  await settings.getByLabel('分组名称：准备做', { exact: true }).waitFor();
  await settings.getByLabel('新分组名称', { exact: true }).fill('等待确认');
  await settings
    .locator('#settings-tasks')
    .getByRole('button', { name: '新增分组', exact: true })
    .click();
  await settings.getByLabel('分组名称：等待确认', { exact: true }).waitFor();
  await settings
    .locator('#settings-tasks')
    .screenshot({ path: join(report, 'group-settings.png') });

  // Move task into custom group via TaskDetails and complete/remove it.
  await page.reload();
  state = await api('tasks/state');
  const custom = state.store.columns.find((c) => c.title === '等待确认');
  assert.equal(await entry(custom.id).innerText(), '等待确认');
  assert.equal(await entry('todo').innerText(), '准备做');
  await entry('todo').click();
  await page.getByRole('button', { name: '任务详情：等待设计反馈', exact: true }).click();
  const moveDialog = page.getByRole('dialog', { name: '任务详情' });
  await moveDialog.getByLabel('分组', { exact: true }).selectOption(custom.id);
  await moveDialog.getByRole('button', { name: '保存', exact: true }).click();
  await list('todo').getByText('等待设计反馈', { exact: true }).waitFor({ state: 'detached' });
  await back.click();
  await entry(custom.id).click();
  await list(custom.id).getByText('等待设计反馈', { exact: true }).waitFor();
  state = await api('tasks/state');
  assert.equal(state.store.tasks.find((t) => t.id === legacy.id).fields.column, custom.id);
  assert.equal(state.store.tasks.find((t) => t.id === legacy.id).fields.completed, false);

  // Reload Settings with current server revision and delete custom group -> moves tasks back to todo.
  await settings.reload();
  await openSettingsPage(settings, 'board');
  await settings.getByRole('button', { name: '删除分组：等待确认', exact: true }).click();
  await settings.getByLabel('分组名称：等待确认', { exact: true }).waitFor({ state: 'detached' });
  await settings.close();
  await page.reload();
  await entry('todo').waitFor();
  assert.equal(await entry(custom.id).count(), 0);
  await entry('todo').click();
  await list('todo').getByText('等待设计反馈', { exact: true }).waitFor();

  await page.getByRole('checkbox', { name: '完成任务：等待设计反馈', exact: true }).click();
  await page.getByText('等待设计反馈', { exact: true }).waitFor({ state: 'detached' });
  assert.equal(
    (await api('tasks/state')).store.tasks.find((t) => t.id === legacy.id).fields.completed,
    true,
  );
  await page.getByRole('button', { name: '查看已完成', exact: true }).click();
  await page.getByRole('checkbox', { name: '恢复任务：等待设计反馈', exact: true }).click();
  await page.getByRole('button', { name: '返回待办', exact: true }).click();
  const removedId = legacy.id;
  await page.getByText('等待设计反馈', { exact: true }).hover();
  await page.getByRole('button', { name: '删除任务：等待设计反馈', exact: true }).click();
  await page.getByText('等待设计反馈', { exact: true }).waitFor({ state: 'detached' });
  assert.equal(
    (await api('tasks/state')).store.tasks.some((task) => task.id === removedId),
    false,
  );
  assert.equal(await page.locator('dialog').count(), 0);
  await page.screenshot({ path: join(report, 'custom-narrow.png'), fullPage: true });
  await stop();
  runtime = await start();
  state = await api('tasks/state');
  assert.equal(state.store.columns.find((c) => c.id === 'todo').title, '准备做');
  assert.equal(
    state.store.columns.some((c) => c.id === custom.id),
    false,
  );
  assert.equal(state.store.tasks.length, 4);
  await assert.rejects(() => command({ op: 'delete', id: legacy.id, confirmBoth: true }), /未知/);
  assert.deepEqual(failures, []);
  writeFileSync(
    join(report, 'result.json'),
    JSON.stringify(
      {
        passed: true,
        checks: [
          'authentication',
          'unified 3-level outline creation, Tab indent, collapse, and category move',
          'custom group rename/create/delete and reminders mount in settings',
          'archive and icon recovery',
          'restart persistence',
          'stale revision',
          'module independence',
          'hover/focus removal and dual deletion rejected',
          'legacy waiting and metadata preservation',
          'light/dark',
          'narrow viewport',
        ],
      },
      null,
      2,
    ),
  );
  console.log('Board API and browser acceptance passed.');
} finally {
  await browser?.close();
  await stop();
  rmSync(data, { recursive: true, force: true });
}
