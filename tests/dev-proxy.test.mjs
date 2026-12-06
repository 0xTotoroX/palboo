/*
 * [INPUT]: 实际 Vite 配置与临时 loopback API。
 * [OUTPUT]: 开发保存、来源隔离和令牌保留的回归检查。
 * [POS]: 开发代理的 HTTP 行为契约。
 * [PROTOCOL]: 变更时更新此头部，然后检查 AGENTS.md。
 */
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createServer as createHttpServer } from 'node:http';
import { createServer } from 'vite';
import { once } from 'node:events';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

test(
  'Vite translates its own origin and closes after a cold module request',
  { timeout: 20000 },
  async () => {
    const cacheDir = mkdtempSync(join(tmpdir(), 'buddy-vite-proxy-'));
    const api = createHttpServer((req, res) => {
      const origin = `http://127.0.0.1:${api.address().port}`;
      res.statusCode =
        req.headers.origin !== origin
          ? 403
          : req.headers.authorization !== 'Bearer fixture-token'
            ? 401
            : 200;
      res.end(JSON.stringify({ host: req.headers.host, origin: req.headers.origin }));
    });
    api.listen(0, '127.0.0.1');
    await once(api, 'listening');
    const target = `http://127.0.0.1:${api.address().port}`;
    const previous = process.env.PALBOO_DEV_API;
    process.env.PALBOO_DEV_API = target;
    let vite;
    try {
      vite = await createServer({
        configFile: new URL('../ui/settings/vite.config.ts', import.meta.url).pathname,
        server: { port: 0 },
        cacheDir,
        logLevel: 'silent',
      });
      await vite.listen();
      const origin = `http://127.0.0.1:${vite.httpServer.address().port}`;
      const moduleResponse = await fetch(`${origin}/api.ts`);
      assert.equal(moduleResponse.status, 200, 'frontend api.ts must not enter the backend proxy');
      assert.match(moduleResponse.headers.get('content-type'), /javascript/);
      await moduleResponse.text();
      const send = (source, token = 'fixture-token') =>
        fetch(`${origin}/api/settings`, {
          method: 'POST',
          headers: {
            Origin: source,
            Authorization: `Bearer ${token}`,
            'Content-Type': 'application/json',
          },
          body: '{}',
        });
      const saved = await send(origin);
      assert.equal(saved.status, 200);
      assert.deepEqual(await saved.json(), { host: new URL(target).host, origin: target });
      assert.equal((await send('https://example.com')).status, 403);
      assert.equal((await send('http://127.0.0.1:1')).status, 403);
      assert.equal((await send(origin, 'invalid-token')).status, 401);
    } finally {
      if (previous === undefined) delete process.env.PALBOO_DEV_API;
      else process.env.PALBOO_DEV_API = previous;
      await vite?.close();
      api.closeAllConnections();
      await new Promise((resolve) => api.close(resolve));
      rmSync(cacheDir, { recursive: true, force: true });
    }
  },
);

test('development gateway retains its session token across backend restarts', async () => {
  const { startGateway } = await import('../scripts/dev-runtime.mjs');
  let expected = 'backend-one';
  const api = createHttpServer((req, res) => {
    const origin = `http://127.0.0.1:${api.address().port}`;
    res.writeHead(
      req.headers.authorization === `Bearer ${expected}` && req.headers.origin === origin
        ? 200
        : 403,
      { 'Content-Type': 'application/json' },
    );
    res.end(JSON.stringify({ generation: expected }));
  });
  api.listen(0, '127.0.0.1');
  await once(api, 'listening');
  let runtime = { port: api.address().port, token: expected };
  const gateway = await startGateway('dev-session', () => runtime);
  try {
    const send = (token = 'dev-session', origin = gateway.origin) =>
      fetch(gateway.origin + '/api/settings', {
        headers: { Authorization: `Bearer ${token}`, Origin: origin },
      });
    assert.equal((await fetch(gateway.origin + '/fixture')).status, 404);
    assert.equal((await fetch(gateway.origin + '/v1/responses', { method: 'POST' })).status, 404);
    assert.equal((await send()).status, 200);
    assert.equal((await send('invalid')).status, 401);
    assert.equal((await send('dev-session', 'https://example.com')).status, 403);
    runtime = undefined;
    assert.equal((await send()).status, 503);
    expected = 'backend-two';
    runtime = { port: api.address().port, token: expected };
    assert.deepEqual(await (await send()).json(), { generation: 'backend-two' });
  } finally {
    await gateway.close();
    await new Promise((resolve) => api.close(resolve));
  }
});

test(
  'gateway permits slow model operations and cancels upstream when the client leaves',
  { timeout: 25000 },
  async (t) => {
    const { startGateway } = await import('../scripts/dev-runtime.mjs');
    const api = createHttpServer();
    await new Promise((resolve) => api.listen(0, '127.0.0.1', resolve));
    const gateway = await startGateway('fixture', () => ({
      port: api.address().port,
      token: 'upstream',
    }));
    try {
      t.mock.timers.enable({ apis: ['setTimeout'] });
      // Native AbortSignal.timeout uses an internal clock. Put that deadline on the
      // same clock as ordinary timers, while keeping both HTTP connections real.
      t.mock.method(AbortSignal, 'timeout', (ms) => {
        const timer = new AbortController();
        setTimeout(() => timer.abort(new DOMException('Timed out', 'TimeoutError')), ms);
        return timer.signal;
      });
      for (const [method, path] of [
        ['POST', '/api/settings/test'],
        ['GET', '/api/settings/models'],
      ]) {
        for (const cancel of [false, true]) {
          const arrived = once(api, 'request', { signal: t.signal });
          const client = new AbortController();
          const result = fetch(gateway.origin + path, {
            method,
            headers: { Authorization: 'Bearer fixture' },
            signal: client.signal,
          }).then(async (response) => ({ status: response.status, body: await response.json() }));
          const [request, upstream] = await arrived;
          assert.equal(request.method, method);
          assert.equal(request.url, path);
          const closed = once(upstream, 'close', { signal: t.signal });
          t.mock.timers.tick(16_000);
          if (cancel) {
            const rejected = assert.rejects(result, { name: 'AbortError' });
            client.abort();
            await rejected;
          } else {
            upstream.end('{"ok":true}');
            assert.deepEqual(await result, { status: 200, body: { ok: true } });
          }
          await closed;
        }
      }
    } finally {
      await gateway.close();
      api.closeAllConnections();
      await new Promise((resolve) => api.close(resolve));
    }
  },
);

test('captured development commands return endpoints and preserve cancellation errors', async () => {
  const { command } = await import('../scripts/dev-runtime.mjs');
  const children = new Set();
  assert.equal(
    await command(
      process.execPath,
      ['-e', 'console.log("http://127.0.0.1:12345")'],
      {},
      children,
      true,
    ),
    'http://127.0.0.1:12345\n',
  );
  await assert.rejects(
    command(
      process.execPath,
      ['-e', 'console.error("已取消重开，ChatGPT 保持运行。"); process.exit(1)'],
      {},
      children,
      true,
    ),
    /已取消重开/,
  );
  await assert.rejects(
    command(
      process.execPath,
      [
        '-e',
        'console.error("ui/settings/feature-chat-preview.tsx(91,41): error TS2339: Property level does not exist"); process.exit(2)',
      ],
      {},
      children,
      true,
    ),
    /失败 \(2\).+error TS2339/,
  );
  assert.equal(children.size, 0);
});
