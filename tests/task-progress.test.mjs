/* [INPUT]: Packaged marketplace, optional local Codex and Palboo executables.
 * [OUTPUT]: Plugin discovery, plan hint, scoped reporting and next-step readback checks.
 * [POS]: Isolated distribution acceptance, outside any project and without a reminder list.
 * [PROTOCOL]: Keep tests/AGENTS.md and the progress plugin map in sync. */
import test from 'node:test';
import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import {
  copyFileSync,
  cpSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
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
  assert.deepEqual(readdirSync(join(plugin, 'skills')), ['palboo']);
  assert.equal(manifest.interface.logo, manifest.interface.composerIcon);
  assert.equal(readFileSync(join(plugin, manifest.interface.logo)).readUInt32BE(16), 128);
  const { mcpServers } = readJson(join(plugin, manifest.mcpServers));
  assert.deepEqual(Object.keys(mcpServers), ['palboo_grokbot']);
  const mcp = mcpServers.palboo_grokbot;
  const rpc = (method, params) => JSON.stringify({ jsonrpc: '2.0', id: 1, method, params });
  assert.equal(mcp.args.at(-1), manifest.version);
  const replies = output(
    run('/usr/bin/python3', ['-I', join(plugin, 'scripts/grokbot.py')], {
      input:
        [
          rpc('initialize', { protocolVersion: '2025-06-18' }),
          rpc('tools/list', {}),
          rpc('tools/call', { name: 'call_tool', arguments: { toolName: 'invalid', input: {} } }),
        ].join('\n') + '\n',
    }),
  )
    .trim()
    .split('\n')
    .map((line) => JSON.parse(line).result);
  assert.equal(replies[0].protocolVersion, '2025-06-18');
  assert.deepEqual(replies[0].capabilities.extensions['openai/mentions'], {
    searchTool: 'search_targets',
  });
  assert.deepEqual(
    replies[1].tools.map((tool) => tool.name),
    ['call_tool', 'search_targets'],
  );
  assert.deepEqual(replies[1].tools[1]._meta.ui.visibility, ['app']);
  assert.equal(replies[1].tools[1].annotations.readOnlyHint, true);
  assert.equal(replies[2].isError, true);
  const { hooks } = readJson(join(plugin, manifest.hooks));
  assert.deepEqual(Object.keys(hooks).sort(), ['PostToolUse', 'UserPromptSubmit']);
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

test('submit hook supplies only verified delegation context and never echoes the draft', (t) => {
  const { dir, env, plugin, run } = fixture(t);
  const { hooks } = readJson(join(plugin, 'hooks/hooks.json'));
  const [{ command }] = hooks.UserPromptSubmit[0].hooks;
  env.PLUGIN_ROOT = plugin;
  env.PALBOO_BIN = join(dir, 'fixture cli');
  const catalog = {
    botEnabled: true,
    localEnabled: true,
    account: 'private-account',
    stale: false,
    bots: [{ id: 'x', name: 'X', available: true }],
    localAgents: [{ id: 'antigravity', name: 'Antigravity', available: true }],
  };
  writeFileSync(
    env.PALBOO_BIN,
    '#!/bin/sh\n[ "$*" = "config catalog bots" ] || exit 1\ncat "$PALBOO_BIN.json"\n',
    { mode: 0o700 },
  );
  function submit(prompt) {
    writeFileSync(env.PALBOO_BIN + '.json', JSON.stringify(catalog));
    const input = JSON.stringify({ hook_event_name: 'UserPromptSubmit', prompt });
    const result = output(run('/bin/sh', ['-c', command], { input }));
    if (!result) return '';
    const hook = JSON.parse(result).hookSpecificOutput;
    assert.equal(hook.hookEventName, 'UserPromptSubmit');
    assert.doesNotMatch(result, /private-account|PRIVATE/);
    return hook.additionalContext;
  }
  const scope = (prompt) =>
    submit(prompt)
      .split('\n')
      .filter((line) => line.startsWith('第 '));
  const x = /第 1 行："X".*grokbot__ask/;
  assert.match(scope('@X 整理 PRIVATE\n主聊天做第二件事')[0], x);
  assert.deepEqual(scope('先请@Antigravity 复核 PRIVATE\n再请 @X'), [
    '第 1 行："Antigravity"，本机 Agent（palboo agent）。',
    '第 2 行："X"，Grok Bot（palboo_grokbot.call_tool，先 grokbot__list 再 grokbot__ask）。',
  ]);
  assert.match(scope('整理 PRIVATE @X')[0], x);
  catalog.bots.push({ id: 'multi', name: 'X 资讯', available: true });
  assert.match(scope('@X 资讯\nPRIVATE\n\n主聊天处理')[0], /第 1–2 行："X 资讯"/);
  assert.match(scope('@X\nPRIVATE\n@Unavailable 另一件事')[1], /第 3 行：目标不可用/);
  assert.match(scope('@X 和 @Antigravity PRIVATE')[0], /目标不可用或有歧义/);
  assert.match(scope('@Xtreme 不是 X')[0], /目标不可用/);
  assert.equal(submit('邮箱 x@X.example 和链接 https://example.org/@X'), '');
  assert.equal(submit('这是 `@X` 示例\n~~~\n@Antigravity PRIVATE\n~~~\n> @X PRIVATE'), '');
  assert.match(scope('「X」本机收藏的 PRIVATE 有哪些\n我们 cubox 里呢')[0], x);
  assert.equal(scope('「X」本机收藏的 PRIVATE 有哪些\n我们 cubox 里呢').length, 1);
  const suffix = scope('整理 PRIVATE「X」\n主聊天做第二件事');
  assert.equal(suffix.length, 1);
  assert.match(suffix[0], x);
  assert.match(scope('请「X」整理 PRIVATE')[0], x);
  assert.match(submit('讨论「X」怎么用'), /先确认用户确实在委派/);
  assert.match(scope('PRIVATE\n「Antigravity」')[0], /第 2 行："Antigravity".*palboo agent/);
  assert.match(submit('PRIVATE\n「Antigravity」'), /空任务先询问，不向前绑定/);
  const multi = scope('「X」\r\nPRIVATE\r\n排序\r\n\u200b \r\n我来查文件夹');
  assert.equal(multi.length, 1);
  assert.match(multi[0], /第 1–3 行："X".*grokbot__ask/);
  assert.match(
    scope(
      ['「X」', 'PRIVATE', '~~~text', '「Antigravity」', '', '~~~', '', '查本机'].join('\n'),
    )[0],
    /第 1–6 行："X"/,
  );
  const split = scope('「X」\nPRIVATE\n「Antigravity」review\n本机查 Cubox');
  assert.equal(split.length, 2);
  assert.match(split[0], /第 1–2 行："X"/);
  assert.match(split[1], /第 3 行："Antigravity"/);
  const inlineSplit = scope('「X」\nPRIVATE\n复核 PRIVATE「Antigravity」\n本机查 Cubox');
  assert.equal(inlineSplit.length, 2);
  assert.match(inlineSplit[0], /第 1–2 行："X"/);
  assert.match(inlineSplit[1], /第 3 行："Antigravity"/);
  assert.match(scope('「X」和「Antigravity」PRIVATE')[0], /第 1 行：目标不可用或有歧义/);
  assert.match(scope('请「X」整理，复核交给「Antigravity」')[0], /第 1 行：目标不可用或有歧义/);
  assert.match(scope('「X」\nPRIVATE\n「x」查其他内容')[1], /第 3 行：目标不可用或有歧义/);
  for (const prompt of [
    '普通对话',
    '讨论 `「X」` 怎么用',
    '讨论 ``示例 `「X」` `` 怎么用',
    '普通的「引用」',
    '~~~\n「X」PRIVATE\n~~~',
    '    「X」PRIVATE',
    '\t「X」PRIVATE',
    '> 「X」PRIVATE',
  ]) {
    assert.equal(submit(prompt), '');
  }
  catalog.localAgents.push({ id: 'local-x', name: 'X', available: true });
  assert.match(scope('「X」PRIVATE')[0], /有歧义/);
  catalog.localEnabled = false;
  assert.match(scope('「X」查书签\n「Antigravity」PRIVATE')[0], x);
  assert.match(scope('「X」查书签\n「Antigravity」PRIVATE')[1], /第 2 行：目标不可用/);
  assert.match(scope('「X」\n查书签\n复核「Antigravity」')[1], /第 3 行：目标不可用/);
  catalog.stale = true;
  assert.match(scope('「X」PRIVATE')[0], /第 1 行：目标不可用/);
});

test('composer mentions search only current, available delegation targets', (t) => {
  const { plugin, run } = fixture(t);
  output(
    run('/usr/bin/python3', [
      '-I',
      '-B',
      '-c',
      String.raw`
import runpy, sys
from unittest.mock import patch

functions = runpy.run_path(sys.argv[1])
search, read = functions['search_mentions'], functions['read_mention']
catalog = {
    'botEnabled': True, 'localEnabled': True, 'stale': False, 'account': 'fixture',
    'localAgents': [{'id': 'antigravity', 'name': 'Antigravity', 'available': True},
                    {'id': 'offline', 'name': 'Offline', 'available': False}],
    'bots': [{'id': 'x', 'name': 'X', 'available': True},
             {'id': 'hidden', 'name': 'Hidden', 'available': True, 'hidden': True},
             {'id': 'a', 'name': 'Ambiguous', 'available': True},
             {'id': 'b', 'name': 'Ambiguous', 'available': True}],
}
with patch.dict(search.__globals__, {'mention_catalog': lambda: catalog}):
    def items(query):
        return search(query)['structuredContent']['items']
    anti, = items('aNtI')
    x, = items('X')
    assert anti['name'] == 'Antigravity' and anti['description'] == 'Local Agent'
    assert x['name'] == 'X' and x['description'] == 'Grok Bot'
    assert {row['name'] for row in items('')} == {'X', 'Antigravity'}
    assert 'fixture' not in x['uri']
    assert read(x['uri'])['contents'][0]['uri'] == x['uri']
    catalog['account'] = 'changed'
    assert read(x['uri']) is None
    catalog['stale'] = True
    assert not items('X') and items('Antigravity')
    catalog['localEnabled'] = False
    assert not items('') and read(anti['uri']) is None
`,
      join(plugin, 'scripts/grokbot.py'),
    ]),
  );
});

const codex = process.env.PALBOO_TEST_CODEX;
const palboo = installedApp
  ? join(installedApp, 'Contents/MacOS/palboo')
  : process.env.PALBOO_TEST_PROGRESS_BIN;

async function withCodexServer(binary, cwd, env, inspect) {
  const server = spawn(binary, ['app-server', '--listen', 'stdio://'], {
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
  try {
    await request('initialize', {
      clientInfo: { name: 'palboo-acceptance', version: '1' },
      capabilities: { experimentalApi: true },
    });
    server.stdin.write('{"method":"initialized"}\n');
    return await inspect(request);
  } finally {
    server.stdin.end();
    server.kill();
  }
}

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
    const script = await withCodexServer(codexBin, cwd, env, async (request) => {
      const [entry] = (await request('skills/list', { cwds: [cwd], forceReload: true })).data;
      const skills = entry.skills.filter((s) => s.pluginId === pluginId);
      assert.equal(skills.length, 1);
      const skill = skills[0];
      assert.ok(skill.enabled);
      const { thread } = await request('thread/start', {
        cwd,
        ephemeral: true,
        approvalPolicy: 'never',
        sandbox: 'read-only',
      });
      const { data } = await request('mcpServerStatus/list', { threadId: thread.id });
      const mcp = data.find(
        (server) => server.pluginId === pluginId && server.name === 'palboo_grokbot',
      );
      assert.equal(mcp?.runtimeStatus, 'connected', mcp?.toolsError);
      assert.deepEqual(Object.keys(mcp.tools).sort(), ['call_tool', 'search_targets']);
      assert.equal(skill.path, join(receipt.installedPath, 'skills/palboo/SKILL.md'));
      const [registered] = (await request('hooks/list', { cwds: [cwd] })).data;
      const hooks = registered.hooks.filter((h) => h.pluginId === pluginId);
      const packaged = readJson(join(receipt.installedPath, 'hooks/hooks.json'));
      assert.deepEqual(hooks.map((h) => [h.eventName, h.matcher ?? null, h.trustStatus]).sort(), [
        ['postToolUse', packaged.hooks.PostToolUse[0].matcher, 'untrusted'],
        ['userPromptSubmit', null, 'untrusted'],
      ]);
      return resolve(dirname(skill.path), '../../scripts/task.sh');
    });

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

test(
  'Palboo manages installation, upgrades the old market and preserves feature choices',
  {
    skip: !codex || !palboo,
    timeout: 60000,
  },
  async (t) => {
    const { dir, cwd, env, market, run } = fixture(t);
    env.PALBOO_CODEX_BIN = resolve(codex);
    // The executable resolves the marketplace from its own bundle, including paths with spaces.
    const bundle = join(dir, 'Managed Palboo.app/Contents');
    mkdirSync(join(bundle, 'MacOS'), { recursive: true });
    const binary = join(bundle, 'MacOS/palboo');
    copyFileSync(resolve(palboo), binary);
    cpSync(market, join(bundle, 'Resources/agent-marketplace'), { recursive: true });
    const manage = (action) => JSON.parse(output(run(binary, ['plugin', action])));
    assert.equal(manage('update').plugin.version, null);
    const service = spawn(
      binary,
      [
        '--data-dir',
        env.PALBOO_HOME,
        'serve',
        '--port',
        '0',
        '--cdp',
        'http://127.0.0.1:9',
        '--allow-fixture',
      ],
      { cwd, env, stdio: 'ignore' },
    );
    t.after(() => service.kill());
    let runtime;
    for (let i = 0; i < 100 && !runtime; i++) {
      try {
        runtime = readJson(join(env.PALBOO_HOME, 'runtime.json'));
      } catch {
        await new Promise((done) => setTimeout(done, 50));
      }
    }
    assert.ok(runtime, 'isolated Palboo failed to start');
    const api = async (route, data) => {
      const response = await fetch(`http://127.0.0.1:${runtime.port}/api/${route}`, {
        method: data === undefined ? 'GET' : 'POST',
        headers: { Authorization: `Bearer ${runtime.token}`, 'Content-Type': 'application/json' },
        body: JSON.stringify(data),
      });
      const result = await response.json();
      assert.ok(response.ok, JSON.stringify(result));
      return result;
    };
    const fresh = await api('agent-delegation/plugin', {});
    assert.equal(fresh.plugin.version, fresh.plugin.availableVersion);
    assert.equal(fresh.enabled, true);
    const untrusted = { state: 'registered', trustStatus: 'untrusted', enabled: true };
    assert.deepEqual(await api('agent-delegation/hook'), untrusted);
    assert.deepEqual(manage('status').progressHook, untrusted);
    assert.ok(!('progressHook' in (await api('agent-delegation'))));
    const disabled = await api('agent-delegation', {
      enabled: false,
      expectedRevision: fresh.revision,
    });
    assert.equal(disabled.enabled, false);
    assert.equal(disabled.plugin.enabled, true);
    assert.deepEqual(await api('agent-delegation/hook'), untrusted);
    env.CODEX_THREAD_ID = randomUUID();
    const rejected = run(
      binary,
      ['agent', 'start', 'palboo-test-unavailable', '--request-id', randomUUID()],
      {
        input: 'isolated guard check',
      },
    );
    assert.notEqual(rejected.status, 0);
    assert.match(rejected.stderr, /委派已停用/);

    // The old progress-only marketplace may have been registered from another folder.
    for (const legacyEnabled of [true, false]) {
      const oldHome = join(dir, `older codex ${legacyEnabled}`);
      mkdirSync(oldHome);
      env.CODEX_HOME = oldHome;
      const oldMarket = join(dir, `old market ${legacyEnabled}`);
      cpSync(market, oldMarket, { recursive: true });
      const oldPlugin = join(oldMarket, 'plugins/task-progress');
      rmSync(join(oldPlugin, 'skills/palboo'), { recursive: true });
      mkdirSync(join(oldPlugin, 'skills/task-progress'));
      writeFileSync(
        join(oldPlugin, 'skills/task-progress/SKILL.md'),
        '---\nname: task-progress\ndescription: Report task progress.\n---\nReport progress.\n',
      );
      rmSync(join(oldPlugin, '.mcp.json'));
      const manifestPath = join(oldPlugin, '.codex-plugin/plugin.json');
      const manifest = readJson(manifestPath);
      manifest.version = '0.3.0';
      delete manifest.mcpServers;
      writeFileSync(manifestPath, JSON.stringify(manifest));
      output(run(env.PALBOO_CODEX_BIN, ['plugin', 'marketplace', 'add', oldMarket]));
      output(run(env.PALBOO_CODEX_BIN, ['plugin', 'add', pluginId]));
      const configPath = join(oldHome, 'config.toml');
      const legacy = join(oldHome, 'skills/palboo/SKILL.md');
      mkdirSync(dirname(legacy), { recursive: true });
      const instructions = readFileSync(
        join(market, 'plugins/task-progress/skills/palboo/references/cli.md'),
        'utf8',
      );
      writeFileSync(
        legacy,
        '---\nname: palboo\ndescription: 用 Palboo CLI 管理 Palboo 设置页对应的配置、待办与 Apple 提醒事项同步，或从当前 Codex 聊天委派 Antigravity 等本机 Agent。\n---\n\n' +
          instructions,
      );
      const config = readFileSync(configPath, 'utf8');
      writeFileSync(configPath, config.replace('enabled = true', 'enabled = false'));
      assert.equal(manage('update').plugin.enabled, false);
      assert.equal(
        readFileSync(configPath, 'utf8'),
        config.replace('enabled = true', 'enabled = false'),
      );
      const rule = legacyEnabled
        ? ''
        : `\n[[skills.config]]\npath = ${JSON.stringify(legacy)}\nenabled = false\n`;
      writeFileSync(configPath, config + rule + '\n[features]\n');
      const upgraded = manage('update');
      assert.equal(upgraded.plugin.version, fresh.plugin.version);
      assert.equal(
        upgraded.enabled,
        legacyEnabled,
        'keep the previous standalone delegation choice',
      );
      assert.deepEqual(upgraded.progressHook, untrusted);
      await withCodexServer(env.PALBOO_CODEX_BIN, cwd, env, async (request) => {
        const [entry] = (await request('skills/list', { cwds: [cwd], forceReload: true })).data;
        const owned = entry.skills.filter((s) => s.pluginId === pluginId);
        assert.equal(owned.length, 1);
        assert.ok(owned[0].enabled && owned[0].path.endsWith('/skills/palboo/SKILL.md'));
        assert.ok(!entry.skills.some((s) => !s.pluginId && s.name === 'palboo' && s.enabled));
      });
      const saved = readFileSync(configPath, 'utf8');
      assert.ok(saved.includes('Managed Palboo.app'));
      assert.ok(saved.includes(legacy));
      assert.ok(saved.includes('[features]'));
      assert.equal(manage('update').plugin.version, upgraded.plugin.version);
      assert.equal(readFileSync(configPath, 'utf8'), saved);
      writeFileSync(
        configPath,
        saved.replace(
          '[plugins."task-progress@palboo-local"]\nenabled = true',
          '[plugins."task-progress@palboo-local"]\nenabled = false',
        ),
      );
      const reenabled = manage('install');
      assert.equal(reenabled.plugin.enabled, true);
      assert.equal(reenabled.enabled, legacyEnabled);
      assert.deepEqual(reenabled.progressHook, untrusted);
    }
  },
);
