/* [INPUT]: Current debug Palboo, isolated task store and synthetic loopback connector.
 * [OUTPUT]: Both sync directions, scoped deletion, version skew and uncertain receipt checks.
 * [POS]: No access to the user's Reminders database or installed configuration. */
import assert from 'node:assert/strict';
import { execFile, spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { setTimeout as delay } from 'node:timers/promises';
import { promisify } from 'node:util';
import { prepareTestBinary } from '../scripts/verify-artifacts.mjs';

const { binary } = prepareTestBinary('debug');
const exec = promisify(execFile);
const id = () => randomUUID().toUpperCase();
const calendar = {
  id: id(),
  title: 'Fixture',
  source: 'test',
  sourceTitle: 'iCloud',
  writable: true,
};
const otherCalendar = { ...calendar, id: id(), title: 'Other list' };
const fields = (title, notes = '') => ({
  title,
  notes,
  completed: false,
  column: 'todo',
  priority: 0,
});
const reminder = (title) => ({
  id: id(),
  calendarId: calendar.id,
  externalId: id(),
  marker: null,
  recurring: false,
  readOnly: false,
  fields: fields(title),
});

async function until(check) {
  const deadline = Date.now() + 10_000;
  while (Date.now() < deadline) {
    const result = await check();
    if (result) return result;
    await delay(40);
  }
  assert.fail('Timed out waiting for the synchronized state');
}

test(
  'Palboo reads and writes both ways, and never replays an unconfirmed Apple deletion',
  { timeout: 90000 },
  async (t) => {
    const data = await mkdtemp(join(tmpdir(), 'palboo-reminders-sync-'));
    const discovery = join(data, 'connector.json');
    const remote = [reminder('Apple origin'), reminder('Keep separate'), reminder('Moved away')];
    let build = 8,
      lostReceipt = false,
      pauseSnapshots = false,
      deletions = 0;
    const provenRemovals = new Set();
    const sections = [];
    const group = { id: id().toLowerCase(), name: 'Project' };
    const foreign = { id: id().toLowerCase(), name: 'Project' };
    const hierarchyWrites = [];
    const server = createServer(async (req, res) => {
      const send = (code, value) => {
        res.writeHead(code, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify(value));
      };
      if (req.url === '/api/health')
        return send(200, {
          ok: true,
          service: 'reminders-connector',
          protocolVersion: 1,
          connectorBuild: build,
          remindersAuthorized: true,
        });
      if (req.headers.authorization !== 'Bearer synthetic') return send(401, {});
      if (req.url.startsWith('/api/reminders/tree'))
        return send(200, {
          schema_version: 2,
          accounts: [
            {
              groups: [group],
              lists: [{ id: calendar.id, parent_group_id: group.id, sections, items: [] }],
            },
            { groups: [foreign], lists: [{ id: otherCalendar.id, sections: [], items: [] }] },
          ],
        });
      const chunks = [];
      for await (const chunk of req) chunks.push(chunk);
      const body = JSON.parse(Buffer.concat(chunks));
      if (body.op === 'editHierarchy') {
        hierarchyWrites.push(body);
        if (body.action === 'renameGroup') {
          assert.equal(body.groupId, group.id);
          assert.equal(body.expectedTitle, group.name);
          group.name = body.title;
          return send(200, { id: group.id });
        }
        if (body.action === 'createSection') {
          const section = { id: id().toLowerCase(), name: body.title };
          sections.push(section);
          return send(200, { id: section.id });
        }
        assert.equal(body.action, 'renameSection');
        const section = sections.find((s) => s.id === body.sectionId);
        if (section?.name !== body.expectedTitle) return send(409, { error: '名称已变化，请刷新' });
        section.name = body.title;
        return send(200, { id: section.id });
      }
      if (body.op === 'calendars') return send(200, { calendars: [calendar, otherCalendar] });
      if (body.op === 'snapshot') {
        if (pauseSnapshots) return send(503, { message: 'Synthetic snapshot unavailable' });
        const all = body.bindings.allLists;
        return send(200, {
          calendars: all ? [calendar, otherCalendar] : [calendar],
          reminders: remote.filter((row) => all || row.calendarId === calendar.id),
        });
      }
      if (body.op === 'verifiedDeletions') {
        return send(200, {
          pairs: body.pairs.filter((pair) => provenRemovals.has(pair.join('/'))),
        });
      }
      assert.equal(body.op, 'write');
      const { action, expected, desired, taskId } = body.intent;
      const index = remote.findIndex((row) => row.id === expected?.id);
      if (action === 'create') {
        const row = {
          ...reminder(desired.title),
          fields: desired,
          marker: `palboo://task/${taskId}`,
        };
        remote.push(row);
        return send(200, { remote: row });
      }
      if (
        index < 0 ||
        !['id', 'calendarId', 'externalId', 'marker'].every(
          (key) => remote[index][key] === expected[key],
        ) ||
        !['title', 'notes', 'completed'].every(
          (key) => remote[index].fields[key] === expected.fields[key],
        )
      )
        return send(409, {});
      if (action === 'deleteBoth') {
        assert.equal(build, 9);
        deletions++;
        const [row] = remote.splice(index, 1);
        if (lostReceipt) {
          pauseSnapshots = true;
          return res.destroy();
        }
        await delay(2200);
        return send(200, { id: row.id, deleted: true });
      }
      assert.equal(action, 'update');
      remote[index].fields = desired;
      return send(200, { remote: remote[index] });
    });
    await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
    await writeFile(
      discovery,
      JSON.stringify({ port: server.address().port, pid: process.pid, token: 'synthetic' }),
      { mode: 0o600 },
    );
    const start = () =>
      spawn(
        binary,
        [
          '--data-dir',
          data,
          'serve',
          '--port',
          '0',
          '--cdp',
          'http://127.0.0.1:9',
          '--allow-fixture',
        ],
        {
          env: {
            ...process.env,
            PALBOO_REMINDERS_RUNTIME: discovery,
            PALBOO_START_DISCONNECTED: '1',
          },
          stdio: 'ignore',
        },
      );
    let child = start();
    const stop = async () => {
      if (child.exitCode === null && child.signalCode === null) {
        const exit = new Promise((resolve) => child.once('exit', resolve));
        child.kill('SIGTERM');
        await exit;
      }
    };
    t.after(async () => {
      await stop();
      await new Promise((resolve) => server.close(resolve));
      await rm(data, { recursive: true, force: true });
    });
    const cli = async (...args) =>
      JSON.parse((await exec(binary, ['--data-dir', data, ...args], { timeout: 10_000 })).stdout);
    const read = () => cli('config', 'get', 'tasks');
    const set = (patch) =>
      cli('config', 'set', 'tasks', '--json', JSON.stringify(patch), '--confirm');
    const sync = () => cli('tasks', 'sync', '--json');
    const deleteArgs = async (task, confirm = true) => [
      'tasks',
      'delete',
      task.id,
      '--revision',
      String((await read()).store.revision),
      ...(confirm ? ['--confirm'] : []),
      '--json',
    ];
    await until(async () => {
      try {
        return await read();
      } catch {
        return null;
      }
    });
    await set({ op: 'bindings', iCloudConfirmed: true, bindings: { calendarId: calendar.id } });
    await set({ op: 'modules', boardEnabled: true, syncEnabled: true });
    const named = async (title) =>
      (await read()).store.tasks.find((task) => task.fields.title === title);
    const moved = await until(() => named('Moved away'));
    const movedRemote = remote.find((item) => item.id === moved.remote.id);
    movedRemote.calendarId = otherCalendar.id;
    movedRemote.id = id();
    await sync();
    await until(async () => (await named('Moved away'))?.remoteMissing);
    await assert.rejects(() => set({ op: 'restore', id: moved.id }), /Apple 已找到原提醒/);
    assert.equal(remote.filter((item) => item.fields.title === 'Moved away').length, 1);
    assert.equal((await read()).store.inflight, null);
    await set({ op: 'syncScope', allLists: true });
    const first = await until(() => named('Apple origin'));
    assert.equal((await read()).checkedDelete, false);
    await assert.rejects(async () => cli(...(await deleteArgs(first))), /两端删除.*1\.0\.0/);
    assert.equal(deletions, 0);
    assert.equal((await read()).store.inflight, null);
    await cli('tasks', 'add', '--title', 'Palboo origin', '--json');
    await sync();
    const local = await until(async () => {
      const row = await named('Palboo origin');
      return row?.remote ? row : null;
    });
    assert.ok(remote.some((row) => row.id === local.remote.id));
    remote.find((row) => row.id === first.remote.id).fields.notes = 'Apple edited';
    await sync();
    await until(async () => (await named('Apple origin'))?.fields.notes === 'Apple edited');
    await cli('tasks', 'toggle', local.id, '--completed', 'true', '--json');
    await sync();
    await until(() => remote.find((row) => row.id === local.remote.id)?.fields.completed);
    build = 9;
    await sync();
    await until(async () => (await read()).checkedDelete === true);
    await assert.rejects(async () => cli(...(await deleteArgs(first, false))), /--confirm/);
    await assert.rejects(
      () => cli('tasks', 'delete', first.id, '--revision', '1', '--confirm'),
      /修订号/,
    );
    await assert.rejects(() => set({ op: 'deleteBoth', id: first.id }), /revision/);
    await cli(...(await deleteArgs(first)));
    assert.equal(await named('Apple origin'), undefined);
    assert.equal(deletions, 1);
    assert.ok(!remote.some((row) => row.id === first.remote.id));

    lostReceipt = true;
    await assert.rejects(async () => cli(...(await deleteArgs(local))));
    assert.equal((await read()).store.inflight?.action, 'deleteBoth');
    await stop();
    pauseSnapshots = false;
    child = start();
    await until(async () => {
      try {
        return await read();
      } catch {
        return null;
      }
    });
    await until(async () => (await named('Palboo origin'))?.remoteMissing);
    assert.equal(deletions, 2);
    assert.ok(remote.some((row) => row.fields.title === 'Keep separate'));
    await cli('tasks', 'remove', local.id, '--confirm', '--json');
    assert.equal(await named('Palboo origin'), undefined);
    assert.equal(deletions, 2);

    build = 10;
    const keep = await named('Keep separate');
    remote.splice(
      remote.findIndex((row) => row.id === keep.remote.id),
      1,
    );
    provenRemovals.add([keep.remote.id, otherCalendar.id].join('/'));
    await sync();
    await until(async () => (await named('Keep separate'))?.remoteMissing);
    provenRemovals.add([keep.remote.id, calendar.id].join('/'));
    await sync();
    await until(async () => !(await named('Keep separate')));
    assert.equal(deletions, 2);
    build = 11;
    await set({ op: 'refreshHierarchy' });
    const create = {
      op: 'editHierarchy',
      action: 'createSection',
      listId: calendar.id,
      requestId: id(),
      title: 'One',
    };
    const created = await set(create);
    const sectionId = created.result.id;
    const directory = async () => (await read()).store.appleLists.find((l) => l.id === calendar.id);
    assert.equal((await directory()).sections[0].id, sectionId);
    sections[0].name = 'Changed in Apple';
    const rename = {
      op: 'editHierarchy',
      action: 'renameSection',
      listId: calendar.id,
      sectionId,
      expectedTitle: 'One',
      title: 'Two',
    };
    await assert.rejects(() => set(rename), /名称已变化/);
    await set({ op: 'refreshHierarchy' });
    assert.equal((await directory()).sections[0].title, 'Changed in Apple');
    await set({ ...rename, expectedTitle: 'Changed in Apple' });
    assert.equal((await directory()).sections[0].title, 'Two');
    const renameGroup = {
      op: 'editHierarchy',
      action: 'renameGroup',
      listId: calendar.id,
      groupId: group.id,
      expectedTitle: 'Project',
      title: 'Projects',
    };
    assert.equal((await read()).groupEditable, false);
    await assert.rejects(() => set(renameGroup), /重命名 Apple 群组.*1\.0\.0/);
    build = 12;
    await set({ op: 'refreshHierarchy' });
    assert.equal((await read()).groupEditable, true);
    const beforeRename = hierarchyWrites.length;
    await assert.rejects(() => set({ ...renameGroup, groupId: foreign.id }), /所属账户/);
    await assert.rejects(() => set({ ...renameGroup, expectedTitle: 'Stale' }), /名称已变化/);
    assert.equal(hierarchyWrites.length, beforeRename);
    await set(renameGroup);
    assert.equal((await directory()).group, 'Projects');
    assert.equal((await directory()).groupId, group.id);
    assert.equal(foreign.name, 'Project');
    const writes = hierarchyWrites.length;
    await assert.rejects(
      () =>
        set({
          op: 'editHierarchy',
          action: 'deleteList',
          listId: calendar.id,
          expectedTitle: calendar.title,
        }),
      /默认写入列表/,
    );
    assert.equal(hierarchyWrites.length, writes);

    await set({ op: 'modules', pruneEmptyLists: true });
    await sync();
    await until(async () => /1\.1\.0.*空群组/.test((await read()).status));
    build = 14;
    await sync();
    await until(async () => {
      const { status } = await read();
      return /^已(?:核对|与 Apple 提醒事项核对)/.test(status) && !status.includes('1.1.0');
    });

    await set({ op: 'modules', pruneCompletedLists: true });
    await sync();
    await until(async () => /1\.2\.0.*只有完成事项/.test((await read()).status));
    build = 15;
    await sync();
    await until(async () => {
      const { status } = await read();
      return /^已(?:核对|与 Apple 提醒事项核对)/.test(status) && !status.includes('1.2.0');
    });
  },
);
