/* [INPUT]: Packaged marketplace, optional local Codex and Palboo executables.
 * [OUTPUT]: Plugin discovery, hook/progress-script removal, native update_plan guidance, cross-agent memory rules and delegation checks.
 * [POS]: Isolated distribution acceptance, outside any project and without a reminder list.
 * [PROTOCOL]: Keep tests/AGENTS.md and the progress plugin map in sync. */
import test from 'node:test';
import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import {
  copyFileSync,
  cpSync,
  existsSync,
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

test('packaged plugin supplies no hooks or legacy progress scripts and respects the native checklist setting', (t) => {
  const { env, market, plugin, run } = fixture(t);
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
  mkdirSync(join(env.CODEX_HOME, 'palboo'));
  writeFileSync(join(env.CODEX_HOME, 'palboo/delegation-master.json'), 'false');
  const paused = JSON.parse(
    output(
      run('/usr/bin/python3', ['-I', join(plugin, 'scripts/grokbot.py')], {
        input:
          rpc('tools/call', {
            name: 'call_tool',
            arguments: { toolName: 'grokbot__ask', input: { agent: 'Fixture', message: 'Test' } },
          }) + '\n',
      }),
    ),
  ).result;
  assert.equal(paused.isError, true);
  assert.match(paused.content[0].text, /delegation is paused/);

  assert.ok(!('hooks' in manifest));
  assert.ok(!readdirSync(plugin).includes('hooks'));
  assert.ok(!existsSync(join(plugin, 'scripts/task.sh')));
  assert.ok(!existsSync(join(plugin, 'skills/palboo/references/progress.md')));
  const skill = readFileSync(join(plugin, 'skills/palboo/SKILL.md'), 'utf8');
  assert.match(skill, /仅加载本技能不会启用 `update_plan`/);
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
    assert.ok(!('progressHook' in (await api('agent-delegation'))));
    assert.equal((await api('codex/update-plan')).enabled, false);
    const agents = join(env.CODEX_HOME, 'AGENTS.md');
    const initial = '<!-- magpie:begin -->\n私人指令\n<!-- magpie:end -->\n';
    writeFileSync(agents, initial);
    assert.equal((await api('codex/update-plan', { enabled: true })).enabled, true);
    const enabledRules = readFileSync(agents, 'utf8');
    assert.ok(enabledRules.endsWith(initial));
    assert.match(enabledRules, /update_plan/);
    const planCli = (...args) =>
      JSON.parse(output(run(binary, ['--data-dir', env.PALBOO_HOME, 'config', ...args])));
    assert.equal(planCli('get', 'codex-update-plan').enabled, true);
    assert.equal(
      planCli('set', 'codex-update-plan', '--json', '{"enabled":true}').current.enabled,
      true,
    );
    assert.equal(readFileSync(agents, 'utf8'), enabledRules);
    const memory = 'codex/cross-agent-memory';
    const lookup = join(
      env.CODEX_HOME,
      'plugins/cache/palboo-local/task-progress',
      fresh.plugin.version,
      'skills/palboo/scripts/antigravity.py',
    );
    assert.match(output(run('/usr/bin/python3', [lookup, '--help'])), /--body/);
    assert.deepEqual(await api(memory), { enabled: false, available: true });
    assert.deepEqual(await api(memory, { enabled: true }), { enabled: true, available: true });
    assert.ok(readFileSync(agents, 'utf8').includes('$task-progress:palboo'));
    assert.equal((await api(memory, { enabled: false })).enabled, false);
    const script = readFileSync(lookup);
    rmSync(lookup);
    assert.deepEqual(await api(memory), { enabled: false, available: false });
    await assert.rejects(api(memory, { enabled: true }), /cross-agent-memory/);
    assert.equal(readFileSync(agents, 'utf8'), enabledRules);
    const skill = join(env.CODEX_HOME, 'skills/cross-agent-memory/SKILL.md');
    mkdirSync(dirname(skill), { recursive: true });
    writeFileSync(
      skill,
      '---\nname: cross-agent-memory\ndescription: Read local history\n---\nRead only.\n',
    );
    assert.deepEqual(await api(memory, { enabled: true }), { enabled: true, available: true });
    const combined = readFileSync(agents, 'utf8');
    assert.match(combined, /cross-agent-memory:begin/);
    assert.ok(combined.endsWith(initial));
    assert.equal(planCli('get', 'codex-update-plan').enabled, true);
    assert.equal(planCli('get', 'cross-agent-memory').enabled, true);
    assert.equal(
      planCli('set', 'cross-agent-memory', '--json', '{"enabled":true}').current.enabled,
      true,
    );
    assert.equal(readFileSync(agents, 'utf8'), combined);
    rmSync(skill);
    assert.deepEqual(await api(memory), { enabled: true, available: false });
    assert.equal((await api(memory, { enabled: false })).enabled, false);
    assert.equal(readFileSync(agents, 'utf8'), enabledRules);
    writeFileSync(lookup, script);
    assert.equal((await api('codex/update-plan', { enabled: false })).enabled, false);
    assert.equal(readFileSync(agents, 'utf8'), initial);
    assert.equal(planCli('get', 'codex-update-plan').enabled, false);
    const disabled = await api('agent-delegation', {
      enabled: false,
      expectedRevision: fresh.revision,
    });
    assert.equal(disabled.enabled, false);
    assert.equal(disabled.plugin.enabled, true);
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
      manifest.hooks = './hooks/hooks.json';
      mkdirSync(join(oldPlugin, 'hooks'));
      writeFileSync(
        join(oldPlugin, 'hooks/hooks.json'),
        JSON.stringify({
          hooks: Object.fromEntries(
            ['PostToolUse', 'UserPromptSubmit'].map((event) => [
              event,
              [{ hooks: [{ type: 'command', command: '/usr/bin/true' }] }],
            ]),
          ),
        }),
      );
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
      await withCodexServer(env.PALBOO_CODEX_BIN, cwd, env, async (request) => {
        const [entry] = (await request('hooks/list', { cwds: [cwd] })).data;
        assert.equal(entry.hooks.filter((hook) => hook.pluginId === pluginId).length, 2);
      });
      const upgraded = manage('update');
      assert.equal(upgraded.plugin.version, fresh.plugin.version);
      assert.equal(
        upgraded.enabled,
        legacyEnabled,
        'keep the previous standalone delegation choice',
      );
      await withCodexServer(env.PALBOO_CODEX_BIN, cwd, env, async (request) => {
        const [entry] = (await request('skills/list', { cwds: [cwd], forceReload: true })).data;
        const owned = entry.skills.filter((s) => s.pluginId === pluginId);
        assert.equal(owned.length, 1);
        assert.ok(owned[0].enabled && owned[0].path.endsWith('/skills/palboo/SKILL.md'));
        assert.ok(!entry.skills.some((s) => !s.pluginId && s.name === 'palboo' && s.enabled));
        const [registered] = (await request('hooks/list', { cwds: [cwd] })).data;
        assert.deepEqual(
          registered.hooks.filter((hook) => hook.pluginId === pluginId),
          [],
        );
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
    }
  },
);
