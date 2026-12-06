/* [INPUT]: Actual settings connection hook, synthetic authenticated SSE service and multiple tabs.
 * [OUTPUT]: Snapshot-gated connection, credential sharing/recovery without draft loss, cross-origin sharing or repeated writes.
 * [POS]: Isolated browser/storage and loopback server; no real keys or host changes.
 * [PROTOCOL]: Keep tests/AGENTS.md in sync. */
import test from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { Script, createContext } from 'node:vm';
import { build } from 'esbuild';
import { chromium } from 'playwright';

test('settings tabs recover shared credentials and token rotation without replaying writes', async () => {
  const js = (
    await build({
      stdin: {
        resolveDir: process.cwd(),
        loader: 'tsx',
        contents: `
    import React from 'react';import {createRoot} from 'react-dom/client';import {useCompanion,request} from './ui/settings/api';
    window.testRequest=request;
    function App(){const {live,error}=useCompanion();return <><output data-live={String(live)}>{error}</output><textarea aria-label="未保存草稿" /></>}
    createRoot(document.getElementById('root')).render(<App/>);
  `,
      },
      bundle: true,
      write: false,
      format: 'iife',
      jsx: 'automatic',
    })
  ).outputFiles[0].text;
  let expected = 'fixture-one',
    writes = 0;
  let holdSnapshot = true;
  const snapshot = 'data: {"version":"fixture","connection":{"status":"connected"}}\n\n';
  const streams = new Set();
  const server = createServer((req, res) => {
    if (req.url.startsWith('/api/')) {
      if (req.method === 'POST') writes++;
      if (req.headers.authorization !== `Bearer ${expected}` || req.url === '/api/reject') {
        res
          .writeHead(401, { 'Content-Type': 'application/json' })
          .end('{"ok":false,"message":"fixture unauthorized"}');
        return;
      }
      if (req.url === '/api/events') {
        res.writeHead(200, { 'Content-Type': 'text/event-stream' });
        res.flushHeaders();
        if (!holdSnapshot) res.write(snapshot);
        streams.add(res);
        res.on('close', () => streams.delete(res));
        return;
      }
      res.writeHead(200, { 'Content-Type': 'application/json' }).end('{"ok":true}');
      return;
    }
    res
      .writeHead(200, { 'Content-Type': 'text/html' })
      .end('<div id="root"></div><script>' + js.replaceAll('</script', '<\\/script') + '</script>');
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const origin = `http://127.0.0.1:${server.address().port}`;
  const browser = await chromium.launch({ headless: true });
  const context = await browser.newContext();
  const connected = (page) =>
    page.locator('output[data-live="true"]').waitFor({ state: 'attached' });
  try {
    const a = await context.newPage();
    await a.goto(origin + '/#settings-surfaces');
    await a.getByText(/尚未连接 Palboo/).waitFor();
    const b = await context.newPage();
    const headers = b.waitForResponse('**/api/events');
    await b.goto(origin + '/#token=fixture-one');
    await headers;
    await b.evaluate(
      () => new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve))),
    );
    assert.equal(
      await b.locator('output').getAttribute('data-live'),
      'false',
      'headers alone must not reactivate cached state',
    );
    holdSnapshot = false;
    for (const stream of streams) stream.write(snapshot);
    await connected(b);
    await connected(a);
    assert.ok(!b.url().includes('token='));
    const c = await context.newPage();
    await c.goto(origin + '/#settings-overview');
    await connected(c);
    await c.getByLabel('未保存草稿').fill('不要丢弃这段编辑');
    expected = 'fixture-two';
    for (const stream of streams) stream.end();
    await c.getByText(/尚未连接 Palboo/).waitFor();
    await b.goto(origin + '/#token=fixture-two');
    await connected(a);
    await connected(c);
    assert.equal(await c.getByLabel('未保存草稿').inputValue(), '不要丢弃这段编辑');
    assert.equal(await c.evaluate(() => sessionStorage.getItem('companion-token')), 'fixture-two');
    assert.equal(writes, 0);
    await c.evaluate(() => window.testRequest('reject', {}).catch(() => {}));
    assert.equal(writes, 1);
    await Promise.all([a.close(), b.close(), c.close()]);
    const restored = await context.newPage();
    await restored.goto(origin + '/#settings-surfaces');
    await connected(restored);
    const other = await browser.newContext();
    const isolated = await other.newPage();
    await isolated.goto(origin);
    await isolated.getByText(/尚未连接 Palboo/).waitFor();
    await other.close();
    const legacy = await browser.newContext();
    await legacy.addInitScript(() => sessionStorage.setItem('companion-token', 'fixture-two'));
    const old = await legacy.newPage();
    await old.goto(origin);
    await connected(old);
    assert.equal(await old.evaluate(() => localStorage.getItem('companion-token')), 'fixture-two');
    await legacy.close();
  } finally {
    await browser.close();
    for (const stream of streams) stream.end();
    await new Promise((r) => server.close(r));
  }
});

test('settings requests recover the highest-priority available credential without replaying a write', async () => {
  const { outputFiles } = await build({
    stdin: { contents: "export {request} from './ui/settings/api'", resolveDir: process.cwd() },
    bundle: true,
    format: 'iife',
    globalName: 'api',
    write: false,
    define: { 'process.env.NODE_ENV': '"production"' },
  });
  const script = new Script(outputFiles[0].text);
  for (const incoming of ['', 'entry']) {
    for (const shared of ['', 'shared', 'blocked']) {
      for (const session of ['', 'session', 'blocked']) {
        const initial = { incoming, shared, session };
        const storage = (value) => ({
          getItem() {
            if (value === 'blocked') throw Error('storage unavailable');
            return value;
          },
          setItem(key, next) {
            if (value === 'blocked') throw Error('storage unavailable');
            value = next;
          },
        });
        const localStorage = storage(shared);
        const sessionStorage = storage(session);
        const url = new URL(
          'http://fixture.test/?open=sites#' + (incoming ? 'token=entry&' : '') + 'view=fixture',
        );
        const calls = [];
        const sandbox = createContext({
          URLSearchParams,
          location: url,
          localStorage,
          sessionStorage,
          window: { localStorage, sessionStorage },
          history: {
            replaceState(_, unused, href) {
              url.href = new URL(href, url).href;
            },
          },
          async fetch(path, { headers, method }) {
            calls.push([path, method, headers.Authorization]);
            return {
              ok: method === 'GET',
              json: async () =>
                method === 'GET' ? {} : { ok: false, message: 'fixture rejection' },
            };
          },
        });
        script.runInContext(sandbox);
        const token =
          incoming ||
          (shared === 'blocked' ? '' : shared) ||
          (session === 'blocked' ? '' : session);
        await sandbox.api.request('state');
        // The next request belongs to the newly shared session; blocked storage leaves the in-memory credential usable.
        if (shared !== 'blocked') localStorage.setItem('companion-token', 'rotated');
        await assert.rejects(sandbox.api.request('settings', {}), /fixture rejection/);
        assert.deepEqual(
          calls,
          [
            ['/api/state', 'GET', 'Bearer ' + token],
            ['/api/settings', 'POST', 'Bearer ' + (shared === 'blocked' ? token : 'rotated')],
          ],
          JSON.stringify(initial),
        );
        assert.equal(url.hash, '#view=fixture');
        assert.equal(url.search, '?open=sites');
        if (session !== 'blocked')
          assert.equal(
            sessionStorage.getItem('companion-token'),
            shared === 'blocked' ? token : 'rotated',
          );
      }
    }
  }
});
