/*
 * [INPUT]: 已提交 scope 与宿主分页的内存夹具。
 * [OUTPUT]: 本机身份、错误/忙碌回退、长问答及迟到读取回归。
 * [POS]: Work 问答适配单测，页面接入由 workbench-local-work 覆盖。
 * [PROTOCOL]: 变更时更新此头部，然后检查 AGENTS.md。
 */
import assert from 'node:assert/strict';
import test from 'node:test';
import { createLocalWorkReader } from '../ui/codex/local-work.js';

function fixture(manager) {
  const root = { isConnected: true, closest: () => null };
  const scope = { value: { routeKind: 'local-thread', conversationId: 'A', hostId: 'local' } };
  const reader = createLocalWorkReader(
    async () => ({ c: { Dgwo: { exports: { V: () => manager } } } }),
    () => scope,
  );
  return {
    root,
    scope,
    reader,
    read: async (fresh) => {
      await reader.prepare(root, 'A', fresh);
      return reader.peek(root, 'A');
    },
  };
}

test('one descending full turn in a long conversation, raw roles and Markdown, cached until invalidated', async () => {
  const text = '# answer\n\n    code\n'.repeat(4000);
  let reads = 0,
    disposed = 0;
  const f = fixture({
    getThreadExecutionState: () => ({ inProgress: false }),
    listThreadTurns: (id, opts) => {
      reads++;
      assert.equal(id, 'A');
      assert.equal(opts.limit, 1);
      assert.equal(opts.itemsView, 'full');
      assert.equal(opts.itemLimit, null);
      assert.equal(opts.sortDirection, 'desc');
      return {
        response: {
          nextCursor: 'older',
          data: [
            {
              id: 'z',
              status: 'completed',
              itemsView: 'full',
              items: [
                { type: 'userMessage', content: [{ type: 'text', text: 'Older question' }] },
                { type: 'agentMessage', text: 'Earlier reply' },
                { type: 'userMessage', content: [{ type: 'text', text: 'Q' }] },
                { type: 'reasoning', text: 'private' },
                { type: 'agentMessage', phase: 'final_answer', text },
                { type: 'agentMessage', phase: 'commentary', text: 'ignore' },
              ],
            },
          ],
        },
        [Symbol.dispose]: () => disposed++,
      };
    },
  });
  assert.deepEqual(await f.read(), { turnKey: 'z', markdown: text, text, userText: 'Q' });
  await f.read();
  assert.equal(reads, 1);
  assert.equal(
    f.reader.changed({
      data: {
        type: 'mcp-notification',
        hostId: 'local',
        method: 'turn/completed',
        params: { threadId: 'B' },
      },
    }),
    false,
  );
  assert.equal(
    f.reader.changed({
      data: {
        type: 'mcp-notification',
        hostId: 'local',
        method: 'turn/completed',
        params: { threadId: 'A' },
      },
    }),
    true,
  );
  await f.read();
  assert.equal(reads, 2);
  assert.equal(disposed, 2);
});

test('failed, unfinished, unknown and remote scopes never supply a completed local answer', async () => {
  let status = 'inProgress';
  const f = fixture({
    getLatestTurnMessages: () => ({
      turnId: 't',
      status,
      input: [{ type: 'text', text: 'Q' }],
      response: 'partial',
    }),
  });
  assert.deepEqual(await f.read(), { busy: true });
  status = 'failed';
  assert.equal(await f.read(true), null);
  status = 'invalid';
  assert.equal(await f.read(true), undefined);
  status = 'completed';
  assert.equal((await f.read(true)).text, 'partial');
  f.scope.value.hostId = 'remote';
  assert.equal(await f.read(), undefined);
  f.scope.value.hostId = 'local';
  f.scope.value.routeKind = 'chatgpt-thread';
  assert.equal(await f.read(), undefined);
});

test('late native results cannot restore a previous chat, RPC failure permits page fallback', async () => {
  let release;
  const f = fixture({
    getLatestTurnMessages: (id) =>
      id !== 'A'
        ? null
        : new Promise((resolve) => {
            release = resolve;
          }),
  });
  const first = f.read();
  while (!release) await Promise.resolve();
  f.scope.value.conversationId = 'B';
  f.reader.prepare(f.root, 'B');
  release({
    turnId: 'old',
    status: 'completed',
    input: [{ type: 'text', text: 'Q' }],
    response: 'old',
  });
  assert.equal(await first, undefined);
  f.reader.clear();
  const failed = fixture({
    getThreadExecutionState: () => ({ inProgress: false }),
    listThreadTurns: () => {
      throw Error('offline');
    },
  });
  assert.equal(await failed.read(), undefined);
});
