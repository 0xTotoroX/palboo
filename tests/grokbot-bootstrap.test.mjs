// Offline fixtures. Optional integration uses a separately installed official SDK and a loopback identity server.
import test from 'node:test';
import assert from 'node:assert/strict';
import {
  cpSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { tmpdir } from 'node:os';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { createServer } from 'node:http';
import { randomUUID } from 'node:crypto';
import { setTimeout as delay } from 'node:timers/promises';
import {
  cacheFile,
  hash,
  kblobCacheFile,
  parseKblob,
  readCatalog,
} from '../src/features/grokbot-provider/catalog.mjs';
import { accountMatches, authorize } from '../src/features/grokbot-provider/guard.mjs';

const project = resolve(import.meta.dirname, '../src/features/grokbot-provider');
function put(dir, name, value) {
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, name), JSON.stringify(value), { mode: 0o600 });
}
function roster(dir, slot = 'one', names = ['Example']) {
  const rows = names.map((name, i) => ({
    id: '10000000-0000-4000-8000-' + String(i).padStart(12, '0'),
    name,
    harness: 'temporal',
  }));
  const prefix = 'sand.client.slice.account.' + encodeURIComponent(slot) + '.';
  put(dir, cacheFile('sand.client.slice.client-meta.account-slot'), {
    schemaVersion: 1,
    value: slot,
  });
  put(dir, cacheFile(prefix + 'roster.last-roster'), { schemaVersion: 4, value: { rows } });
  put(dir, cacheFile(prefix + 'sidebar.last-sections'), {
    schemaVersion: 1,
    value: { sections: [] },
  });
  put(dir, cacheFile(prefix + 'ui-agent-refs'), {
    schemaVersion: 1,
    value: { hasJoinedCachedPins: true, pinnedAgentIds: [] },
  });
}
test('account, credential, stale and duplicate-name checks precede every tool', (t) => {
  const root = mkdtempSync(join(tmpdir(), 'palboo-bdk-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  roster(root);
  const catalog = readCatalog({ root, active: true }),
    binding = { account: hash('one'), fingerprint: 'fp' };
  assert.equal(accountMatches(catalog, { authId: 'one' }), true);
  assert.equal(accountMatches(catalog, { authId: 'other', email: 'one' }), false);
  assert.equal(authorize('Example', catalog, binding, 'fp').id, catalog.bots[0].id);
  assert.throws(() => authorize('Missing', catalog, binding, 'fp'));
  assert.throws(() => authorize('Example', catalog, binding, 'changed'));
  assert.throws(() => authorize('Example', readCatalog({ root, active: false }), binding, 'fp'));
  roster(root, 'one', ['Example', 'example']);
  assert.throws(() => authorize('Example', readCatalog({ root, active: true }), binding, 'fp'));
  roster(root, 'other');
  assert.throws(() => authorize('Example', readCatalog({ root, active: true }), binding, 'fp'));
});

test('provider catalog supports .kblob (preferred), legacy .blob fallback, and rejects malformed .kblob', (t) => {
  const root = mkdtempSync(join(tmpdir(), 'palboo-kblob-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const slot = 'grok|user_fixture';
  const slotKey = 'sand.client.slice.client-meta.account-slot';
  const prefix = 'sand.client.slice.account.' + encodeURIComponent(slot) + '.';
  const rosterKey = prefix + 'roster.last-roster';
  const sectionsKey = prefix + 'sidebar.last-sections';
  const refsKey = prefix + 'ui-agent-refs';
  const putKblob = (key, payload) => {
    mkdirSync(root, { recursive: true });
    writeFileSync(
      join(root, kblobCacheFile(key)),
      `${JSON.stringify(key)}\n${JSON.stringify(payload)}`,
      { mode: 0o600 },
    );
  };
  assert.equal(
    kblobCacheFile(
      'sand.client.slice.account.grok%7Cuser_01M8N1PM8CZTZAS0JCQE90AFAV.roster.last-roster',
    ),
    'w4feshy3sjtfgvxfoeljief6oy3xjdxnnkwdjsm2lmvm6c664dua.kblob',
  );
  // Mixed state: account-slot/sidebar in .blob, roster in both (.kblob must win)
  put(root, cacheFile(slotKey), { schemaVersion: 1, value: slot });
  put(root, cacheFile(rosterKey), {
    schemaVersion: 4,
    value: {
      rows: [
        { id: '10000000-0000-4000-8000-000000000001', name: 'LegacyBot', harness: 'temporal' },
      ],
    },
  });
  putKblob(rosterKey, {
    schemaVersion: 4,
    value: {
      rows: [{ id: '10000000-0000-4000-8000-000000000002', name: 'KblobBot', harness: 'temporal' }],
    },
  });
  put(root, cacheFile(sectionsKey), { schemaVersion: 1, value: { sections: [] } });
  put(root, cacheFile(refsKey), {
    schemaVersion: 1,
    value: { hasJoinedCachedPins: true, pinnedAgentIds: [] },
  });
  const mixed = readCatalog({ root, active: true });
  assert.deepEqual(
    mixed.bots.map((b) => b.name),
    ['KblobBot'],
  );
  assert.equal(mixed.sidebarError, undefined);

  // Full .kblob migration
  rmSync(join(root, cacheFile(slotKey)));
  rmSync(join(root, cacheFile(sectionsKey)));
  rmSync(join(root, cacheFile(refsKey)));
  putKblob(slotKey, { schemaVersion: 1, value: slot });
  putKblob(sectionsKey, { schemaVersion: 1, value: { sections: [] } });
  putKblob(refsKey, {
    schemaVersion: 1,
    value: {
      hasJoinedCachedPins: true,
      pinnedAgentIds: ['10000000-0000-4000-8000-000000000002'],
    },
  });
  const full = readCatalog({ root, active: true });
  assert.equal(full.account, mixed.account);
  assert.equal(full.revision, mixed.revision);
  assert.deepEqual(full.sidebar.groups[0].botIds, ['10000000-0000-4000-8000-000000000002']);

  // Malformed .kblob must fail loudly and never fall back to legacy .blob
  assert.throws(() => parseKblob('no-newline', rosterKey));
  assert.throws(() =>
    parseKblob(`${JSON.stringify('wrong.key')}\n{"schemaVersion":4,"value":{}}`, rosterKey),
  );
  assert.throws(() => parseKblob(`${JSON.stringify(rosterKey)}\n{bad`, rosterKey));
  writeFileSync(
    join(root, kblobCacheFile(rosterKey)),
    `${JSON.stringify('wrong.key')}\n${JSON.stringify({ schemaVersion: 4, value: { rows: [] } })}`,
  );
  assert.throws(() => readCatalog({ root, active: true }));
});

test('unavailable npm dependency stops before writing an install marker or initiating login', async (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'palboo-bdk-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const mock = join(dir, 'offline.mjs');
  writeFileSync(
    mock,
    `import cp from 'node:child_process';import {syncBuiltinESMExports} from 'node:module';
    cp.spawnSync=(_node,[file,action])=>{
      if(!file.endsWith('/npm') || !['--version','ci'].includes(action)) throw Error('unexpected subprocess');
      return {status:action==='ci'?1:0};
    };syncBuiltinESMExports();`,
  );
  const child = spawn(
    process.execPath,
    ['--import', mock, join(project, 'manage.mjs'), 'install'],
    { cwd: dir, env: { HOME: dir }, stdio: ['ignore', 'pipe', 'ignore'] },
  );
  const output = await new Response(child.stdout).text();
  assert.equal(output.trim(), 'upstreamUnavailable');
  assert.equal(existsSync(join(dir, 'palboo-provider.json')), false);
});

const modules = process.env.PALBOO_TEST_BDK_MODULES;
test(
  'official SDK serves the guarded project against synthetic identity and roster',
  { skip: !modules, timeout: 120000 },
  async (t) => {
    const dir = mkdtempSync(join(tmpdir(), 'palboo-sdk-'));
    t.after(() => rmSync(dir, { recursive: true, force: true }));
    const runtime = join(dir, 'project'),
      home = join(dir, 'home'),
      auth = join(runtime, 'auth'),
      cache = join(home, 'Library/Application Support/Grok Bot/sand-client-persistence');
    cpSync(project, runtime, { recursive: true });
    symlinkSync(resolve(modules), join(runtime, 'node_modules'), 'dir');
    let identity = 'wrong',
      writes = 0;
    const agentId = '10000000-0000-4000-8000-000000000000';
    let remoteId = agentId,
      busy = false;
    const entries = [];
    const backend = createServer(async (req, res) => {
      res.setHeader('content-type', 'application/json');
      if (req.url === '/auth/exchange_user_api_key')
        res.end(JSON.stringify({ accessToken: 'fixture-session' }));
      else if (req.url.endsWith('/GetMe')) res.end(JSON.stringify({ authId: identity }));
      else if (req.url.endsWith('/ListGrokBotAgents'))
        res.end(
          JSON.stringify({
            agents: [
              { name: 'Example', kind: 'GROK_BOT_AGENT_KIND_AGENT', id: '123', agentId: remoteId },
            ],
          }),
        );
      else if (req.url.endsWith('/ListGrokBotAgentStatuses'))
        res.end(JSON.stringify({ statuses: [{ agentId, isRunning: busy }] }));
      else if (req.url.endsWith('/ListGrokBotTranscriptEntries'))
        res.end(JSON.stringify({ entries }));
      else if (req.url.endsWith('/SendGrokBotUserMessage')) {
        const request = JSON.parse(await new Response(req).text());
        assert.equal(request.agentId, agentId);
        assert.equal(request.text, 'fixture');
        writes++;
        res.end(JSON.stringify({ dispatched: true }));
      } else {
        writes++;
        res.writeHead(403);
        res.end('{}');
      }
    });
    await new Promise((r) => backend.listen(0, '127.0.0.1', r));
    t.after(() => backend.close());
    const local = 'http://127.0.0.1:' + backend.address().port;
    const mock = join(dir, 'desktop.mjs');
    writeFileSync(
      mock,
      `import cp from 'node:child_process';import {syncBuiltinESMExports} from 'node:module';
  const original=cp.execFileSync;cp.execFileSync=(file,...args)=>file==='/usr/bin/pgrep'?Buffer.from(''):original(file,...args);syncBuiltinESMExports();
  const baseFetch=globalThis.fetch;globalThis.fetch=(input,...args)=>{
    if(new URL(input.url??input).hostname!=='127.0.0.1')throw Error('non-fixture request');
    return baseFetch(input,...args);
  };`,
    );
    const env = {
      HOME: home,
      PATH: dirname(process.execPath) + ':/usr/bin:/bin',
      AGENT_SERVE_CONFIG_DIR: auth,
      AGENT_SERVE_NO_UPDATE_CHECK: '1',
      CURSOR_API_KEY_FILE: '/dev/null',
      CURSOR_API_BASE_URL: local,
      AGENT_SERVE_CURSOR_BACKEND_URL: local,
      NODE_OPTIONS: '--import=' + mock,
    };
    const start = (args, extra = {}) =>
      spawn(process.execPath, args, {
        cwd: runtime,
        env: { ...env, ...extra },
        stdio: ['pipe', 'pipe', 'pipe'],
      });
    const step = async (action) => {
      const p = start(['manage.mjs', action]);
      return (await new Response(p.stdout).text()).trim();
    };
    roster(cache);
    const id = randomUUID();
    put(runtime, 'palboo-provider.json', { version: 1, id });
    assert.equal(await step('status'), 'loginRequired');
    put(auth, 'credentials.json', { backendUrl: local, apiKey: 'synthetic-key' });
    assert.equal(await step('connect'), 'accountMismatch');
    assert.equal(existsSync(join(runtime, 'binding.json')), false);
    identity = 'one';
    assert.equal(await step('connect'), 'canConnect');
    assert.equal(JSON.parse(readFileSync(join(runtime, 'binding.json'))).account, hash(identity));
    const reserv = createServer();
    await new Promise((r) => reserv.listen(0, '127.0.0.1', r));
    const port = reserv.address().port;
    await new Promise((r) => reserv.close(r));
    const proc = start(['serve.mjs'], { PALBOO_BDK_PORT: String(port) });
    const exited = once(proc, 'exit');
    t.after(() => proc.kill());
    proc.stdout.resume();
    proc.stderr.resume();
    const call = async (action, input = {}) => {
      const response = await fetch('http://127.0.0.1:' + port + '/v1/tools/grokbot__' + action, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ input }),
        signal: AbortSignal.timeout(4000),
      });
      return response.json();
    };
    let result;
    for (let i = 0; i < 100; i++) {
      assert.equal(proc.exitCode, null, 'BDK exited before responding');
      try {
        result = await call('list');
        break;
      } catch {
        await delay(160);
      }
    }
    assert.equal(result?.toolName, 'grokbot__list', JSON.stringify(result));
    assert.equal(result?.result?.catalog?.installationId, id, JSON.stringify(result));
    assert.equal(result.result.catalog.callUnavailable, false);
    assert.equal(result.result.catalog.bots.length, 1);
    const ask = () => call('ask', { agent: 'Example', message: 'fixture', wait_seconds: 0 });
    remoteId = randomUUID();
    assert.ok((await ask()).isError);
    remoteId = agentId;
    busy = true;
    assert.ok((await ask()).isError);
    busy = false;
    assert.equal(writes, 0);
    const accepted = await ask();
    assert.equal(accepted.result?.status, 'running', JSON.stringify(accepted));
    assert.equal(accepted.result.sessionId, '123');
    assert.equal(writes, 1);
    const reply = { kind: 'send-message', message: { type: 'text', content: 'original reply' } };
    entries.push({
      seq: '401',
      updatedSeq: '402',
      entryKind: 'send-message',
      body: Buffer.from(JSON.stringify(reply)).toString('base64'),
    });
    const check = () => call('check', { agent: 'Example', wait_seconds: 0 });
    assert.equal((await check()).result.reply, 'original reply');
    assert.equal((await check()).result.reply, undefined);
    writes = 0;
    roster(cache, 'other');
    assert.equal((await call('list')).result.catalog.callUnavailable, true);
    const denied = await call('ask', { agent: 'Example', message: 'fixture' });
    assert.ok(denied.isError || denied.ok === false);
    assert.equal(writes, 0, 'no remote Bot or model operation');
    proc.stdin.end();
    await exited;
  },
);

// Opt-in network test of the packaged setup handler. The run ends at the login button.
const binary = process.env.PALBOO_TEST_BDK_BINARY;
test(
  'fresh Palboo API provisions official dependencies once and waits for explicit login',
  { skip: !binary, timeout: 360000 },
  async (t) => {
    const dir = mkdtempSync(join(tmpdir(), 'palboo-first-use-')),
      home = join(dir, 'home'),
      data = join(dir, 'data');
    mkdirSync(home);
    mkdirSync(data);
    const reserver = createServer();
    await new Promise((r) => reserver.listen(0, '127.0.0.1', r));
    const port = reserver.address().port;
    await new Promise((r) => reserver.close(r));
    const proc = spawn(
      resolve(binary),
      ['--data-dir', data, 'serve', '--port', '0', '--allow-fixture'],
      {
        env: {
          HOME: home,
          PATH: dirname(process.execPath) + ':/usr/bin:/bin',
          PALBOO_START_DISCONNECTED: '1',
          PALBOO_TEST_GROKBOT_URL: 'http://127.0.0.1:' + port,
          PALBOO_TEST_GROKBOT_CACHE: join(home, 'missing-cache'),
          PALBOO_LAUNCHER_HOME: join(home, 'launcher'),
          PALBOO_PANEL_TEST: 'headless',
        },
        stdio: 'ignore',
      },
    );
    const exited = once(proc, 'exit');
    t.after(async () => {
      proc.kill();
      await exited;
      rmSync(dir, { recursive: true, force: true });
    });
    const record = join(data, 'runtime.json');
    for (let i = 0; i < 150 && !existsSync(record); i++) {
      assert.equal(proc.exitCode, null);
      await delay(100);
    }
    const runtime = JSON.parse(readFileSync(record));
    const action = async (action) => {
      const response = await fetch('http://127.0.0.1:' + runtime.port + '/api/grokbot/setup', {
        method: 'POST',
        headers: { Authorization: 'Bearer ' + runtime.token, 'Content-Type': 'application/json' },
        body: JSON.stringify({ action }),
      });
      assert.equal(response.status, 200);
      return (await response.json()).state;
    };
    assert.equal(await action('status'), 'absent');
    assert.deepEqual((await Promise.all([action('install'), action('install')])).sort(), [
      'busy',
      'loginRequired',
    ]);
    assert.equal(await action('status'), 'loginRequired');
    const project = join(data, 'grokbot-provider-v1');
    assert.equal(
      JSON.parse(readFileSync(join(project, 'node_modules/@cursor/bdk/package.json'))).version,
      '0.2.27',
    );
    for (const name of ['binding.json', 'enabled', 'auth/credentials.json'])
      assert.equal(existsSync(join(project, name)), false);
  },
);
