/* [INPUT]: Packaged marketplace, optional local Codex and Palboo executables.
 * [OUTPUT]: Plugin discovery, plan hint, scoped reporting and next-step readback checks.
 * [POS]: Isolated distribution acceptance, outside any project and without a reminder list.
 * [PROTOCOL]: Keep tests/AGENTS.md and the progress plugin map in sync. */
import test from 'node:test';
import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { createInterface } from 'node:readline';
import { copyAgentMarketplace } from '../scripts/package-app.mjs';

const pluginId = 'task-progress@palboo-local';
const installedApp = process.env.PALBOO_TEST_APP;
const readJson = (path) => JSON.parse(readFileSync(path, 'utf8'));
function fixture(t) {
  const dir = mkdtempSync(join(tmpdir(), 'palboo progress '));
  t.after(() => rmSync(dir, { force: true, recursive: true }));
  const app = installedApp ? resolve(installedApp) : join(dir, 'Palboo.app');
  const market = join(app, 'Contents/Resources/agent-marketplace');
  if (!installedApp) copyAgentMarketplace(market);
  const cwd = join(dir, 'project');
  const env = {
    PATH: process.env.PATH,
    HOME: join(dir, 'home'),
    CFFIXED_USER_HOME: join(dir, 'home'),
    CODEX_HOME: join(dir, 'codex'),
    PALBOO_HOME: join(dir, 'tasks'),
    PALBOO_LAUNCHER_HOME: join(dir, 'launcher'),
  };
  for (const path of [cwd, env.HOME, env.CODEX_HOME, env.PALBOO_HOME]) mkdirSync(path);
  const run = (exe, args, extra = {}) =>
    spawnSync(exe, args, { cwd, env, encoding: 'utf8', timeout: 15000, ...extra });
  return { dir, cwd, env, market, plugin: join(market, 'plugins/task-progress'), run };
}
function output(result) {
  assert.ifError(result.error);
  assert.equal(result.status, 0, result.stderr);
  return result.stdout;
}

test('packaged plan hook ignores input and the task entry forwards only scoped commands', (t) => {
  const { dir, env, market, plugin, run } = fixture(t);
  const listing = readJson(join(market, '.agents/plugins/marketplace.json'));
  assert.ok(listing.plugins.some((p) => p.source.path === './plugins/task-progress'));
  const manifest = readJson(join(plugin, '.codex-plugin/plugin.json'));
  const { hooks } = readJson(join(plugin, manifest.hooks));
  assert.deepEqual(Object.keys(hooks), ['PostToolUse']);
  const [
    {
      matcher,
      hooks: [hint],
    },
  ] = hooks.PostToolUse;
  const matches = new RegExp(matcher);
  for (const name of [
    'update_plan',
    'create_goal',
    'update_goal',
    'mcp__codex_app__update_running_summary',
  ]) {
    assert.ok(matches.test(name), name);
  }
  for (const name of ['get_goal', 'Bash', 'PostToolUse', 'not_update_plan', 'update_goal_copy']) {
    assert.ok(!matches.test(name), name);
  }
  const hookInput = join(dir, 'hook-input.json');
  writeFileSync(hookInput, JSON.stringify({ input: 'PRIVATE FIXTURE TEXT' }));
  const message = output(
    run('/bin/sh', ['-c', 'exec /bin/sh -c "$1" < "$2"', 'hook', hint.command, hookInput]),
  );
  assert.match(JSON.parse(message).hookSpecificOutput.additionalContext, /short tasks/i);
  assert.ok(!message.includes('PRIVATE'));
  env.PALBOO_BIN = join(dir, 'synthetic cli');
  writeFileSync(env.PALBOO_BIN, '#!/bin/sh\nprintf "%s\\n" "$CODEX_THREAD_ID" "$@"\n', {
    mode: 0o700,
  });
  const script = join(plugin, 'scripts/task.sh');
  const invoke = (...args) => run('/bin/sh', [script, ...args]);
  assert.notEqual(invoke('progress').status, 0);
  env.CODEX_THREAD_ID = randomUUID();
  const id = randomUUID();
  for (const cmd of ['progress', 'progress-status']) {
    const args = [cmd, '--run-id', id];
    if (cmd === 'progress') args.push('--next', 'Check `one` sample $(only)');
    assert.deepEqual(
      output(invoke(...args))
        .trimEnd()
        .split('\n'),
      [env.CODEX_THREAD_ID, 'tasks', ...args, '--local-only', '--active-only'],
    );
  }
  assert.notEqual(invoke('sync-progress').status, 0);
  assert.notEqual(invoke('sync').status, 0);
  assert.notEqual(invoke('list').status, 0);
});

const codex = process.env.PALBOO_TEST_CODEX;
const palboo = installedApp
  ? join(installedApp, 'Contents/MacOS/palboo')
  : process.env.PALBOO_TEST_PROGRESS_BIN;
test(
  'installed Codex discovers the packaged skill and hook and its entry updates an isolated run',
  {
    skip: !codex || !palboo,
    timeout: 60000,
  },
  async (t) => {
    const { cwd, env, market, run } = fixture(t);
    const codexBin = resolve(codex);
    env.PALBOO_BIN = resolve(palboo);
    output(run(codexBin, ['plugin', 'marketplace', 'add', market]));
    const receipt = JSON.parse(output(run(codexBin, ['plugin', 'add', pluginId, '--json'])));
    const server = spawn(codexBin, ['app-server', '--listen', 'stdio://'], {
      cwd,
      env,
      stdio: ['pipe', 'pipe', 'ignore'],
      timeout: 20000,
    });
    const lines = createInterface({ input: server.stdout })[Symbol.asyncIterator]();
    let sequence = 0;
    async function request(method, params) {
      const id = ++sequence;
      server.stdin.write(JSON.stringify({ method, id, params }) + '\n');
      for (;;) {
        const { value, done } = await lines.next();
        assert.ok(!done, 'Codex app-server closed before responding');
        const reply = JSON.parse(value);
        if (reply.id === id) {
          assert.ok(!reply.error, JSON.stringify(reply.error));
          return reply.result;
        }
      }
    }
    let script;
    try {
      await request('initialize', {
        clientInfo: { name: 'palboo-acceptance', version: '1' },
        capabilities: { experimentalApi: true },
      });
      server.stdin.write('{"method":"initialized"}\n');
      const [entry] = (await request('skills/list', { cwds: [cwd], forceReload: true })).data;
      const skill = entry.skills.find((s) => s.pluginId === pluginId && s.enabled);
      assert.ok(skill, 'installed progress skill missing');
      assert.equal(skill.path, join(receipt.installedPath, 'skills/task-progress/SKILL.md'));
      script = resolve(dirname(skill.path), '../../scripts/task.sh');
      const [registered] = (await request('hooks/list', { cwds: [cwd] })).data;
      const hooks = registered.hooks.filter((h) => h.pluginId === pluginId);
      const packaged = readJson(join(receipt.installedPath, 'hooks/hooks.json'));
      assert.deepEqual(
        hooks.map((h) => [h.eventName, h.matcher, h.trustStatus]),
        [['postToolUse', packaged.hooks.PostToolUse[0].matcher, 'untrusted']],
      );
    } finally {
      server.stdin.end();
      server.kill();
    }

    env.CODEX_THREAD_ID = randomUUID();
    const id = randomUUID();
    const scope = ['--run-id', id];
    const call = (...args) => run('/bin/sh', [script, ...args]);
    const report = (...args) =>
      call(
        'progress',
        ...scope,
        '--module',
        'check',
        '--goal',
        'Verify samples',
        '--title',
        'Readback',
        ...args,
      );
    const read = () => JSON.parse(output(call('progress-status', ...scope)));
    output(run(env.PALBOO_BIN, ['tasks', 'add', '--title', 'unrelated fixture']));
    const first = output(
      report('--status', 'running', '--step', 'Loaded samples', '--next', 'Check two'),
    );
    assert.equal(JSON.parse(first).id, id);
    assert.ok(!first.includes('unrelated fixture'));
    assert.equal(read().modules[0].next.title, 'Check two');
    const storePath = join(env.PALBOO_HOME, 'tasks.json');
    const store = readJson(storePath);
    assert.equal(store.syncEnabled, false);
    // Simulate a user edit in this offline fixture; neither the App nor Reminders is running here.
    const next = { title: 'Check one', edited: true, deferred: true };
    const progressPath = join(env.PALBOO_HOME, 'progress.json');
    const progress = readJson(progressPath);
    const savedRun = progress.runs.find((item) => item.runId === id);
    assert.ok(savedRun);
    savedRun.modules[0].next = next;
    writeFileSync(progressPath, JSON.stringify(progress));
    assert.deepEqual(read().modules[0].next, next);
    output(
      report(
        '--status',
        'deferred',
        '--step',
        'Sample check paused',
        '--reason',
        'User deferred the check',
      ),
    );
    assert.deepEqual(read().modules[0].next, next);
    const otherChat = { ...env, CODEX_THREAD_ID: randomUUID() };
    assert.notEqual(
      run('/bin/sh', [script, 'progress-status', ...scope], { env: otherChat }).status,
      0,
    );
    assert.notEqual(
      call('sync-progress', ...scope).status,
      0,
      'progress does not support Apple Reminders sync',
    );
    assert.equal(readJson(storePath).syncEnabled, false);
    const finished = JSON.parse(
      output(report('--status', 'deferred', '--step', 'Closed with check deferred', '--finish')),
    );
    assert.equal(finished.id, id);
    assert.equal(finished.completed, true);
    assert.deepEqual(read().modules, []);
    assert.deepEqual(readJson(progressPath).runs, []);
    assert.notEqual(report('--status', 'running', '--step', 'late').status, 0);
    assert.deepEqual(readJson(storePath), store);
  },
);
