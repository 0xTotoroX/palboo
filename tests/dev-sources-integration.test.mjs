/*
 * [INPUT]: 完整 dev.mjs、临时双 worktree、模拟编译器/CDP/后台及真实 Vite；来源交接另用 Chromium。
 * [OUTPUT]: 首次 Dev 后台进程参数、选中端点与暂停/重连意图；会话记录发布时已打开的旧记录仍完整；固定地址下切换源码、回退、阅读器改动构建并重连、无关文件持续更新时的单次源码编辑、资源更新、前端选择器、失效租约恢复与有界清理的进程级验收及超时阶段诊断。
 * [POS]: 开发调试集成回归；所有端口、进程、配置均为隔离夹具。
 * [PROTOCOL]: 变更时更新此头部，然后检查 AGENTS.md。
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  mkdtempSync,
  mkdirSync,
  copyFileSync,
  cpSync,
  writeFileSync,
  readFileSync,
  existsSync,
  rmSync,
  realpathSync,
  symlinkSync,
  linkSync,
  chmodSync,
  appendFileSync,
  readdirSync,
  renameSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, join, resolve } from 'node:path';
import { execFileSync, spawn } from 'node:child_process';
import { createServer } from 'node:http';
import { once } from 'node:events';
import { wsServer } from 'playwright-core/lib/utilsBundle';
import { chromium } from 'playwright';
import { until, stopChild } from '../scripts/dev-runtime.mjs';
import { readRecord } from '../scripts/dev-sources.mjs';
import { fixtureSettings } from './fixtures.mjs';

async function fixtureHost(ids, focused) {
  const host = createServer((_req, res) =>
    res.end(
      JSON.stringify(
        ids.map((id) => ({
          type: 'page',
          id,
          url: 'app://-/index.html',
          webSocketDebuggerUrl: `ws://127.0.0.1:${host.address().port}/${id}`,
        })),
      ),
    ),
  );
  const sockets = new wsServer({ server: host });
  sockets.on('connection', (socket, request) =>
    socket.on('message', (message) =>
      socket.send(
        JSON.stringify({
          id: JSON.parse(message).id,
          result: {
            result: { value: { occupied: false, focused: request.url === '/' + focused() } },
          },
        }),
      ),
    ),
  );
  host.listen(0, '127.0.0.1');
  await once(host, 'listening');
  return {
    endpoint: `http://127.0.0.1:${host.address().port}`,
    async closeHost() {
      for (const socket of sockets.clients) socket.terminate();
      sockets.close();
      host.closeAllConnections();
      await new Promise((resolve) => host.close(resolve));
    },
  };
}

function prepareFixtureSource(project, main) {
  cpSync(join(project, 'scripts'), join(main, 'scripts'), { recursive: true });
  mkdirSync(join(main, 'src'));
  mkdirSync(join(main, '.cargo'));
  for (const file of ['Cargo.toml', 'Cargo.lock', 'build.rs', 'src/main.rs', '.cargo/config.toml'])
    writeFileSync(join(main, file), '// fixture');
  writeFileSync(join(main, 'package.json'), '{"type":"module"}');
  for (const file of ['package-lock.json', 'tsconfig.json']) writeFileSync(join(main, file), '{}');
  writeFileSync(join(main, '.gitignore'), 'node_modules/\ntarget/\nfail-*\n');
}

function linkFixtureDependencies(project, root) {
  const modules = join(root, 'node_modules');
  mkdirSync(modules);
  // Let Vite create its temporary config beside the fixture's own dependency links.
  for (const name of readdirSync(join(project, 'node_modules')).filter((n) => !n.startsWith('.')))
    symlinkSync(join(project, 'node_modules', name), join(modules, name));
}

function addNestedReactFixture(root) {
  const settings = join(root, 'ui/settings');
  const nested = join(settings, 'fixture-nested');
  const probe =
    "export { default as react } from 'react'; export { default as dom } from 'react-dom';";
  for (const name of ['react', 'react-dom']) {
    const copy = join(nested, 'node_modules', name);
    mkdirSync(copy, { recursive: true });
    writeFileSync(
      join(copy, 'package.json'),
      JSON.stringify({ name, type: 'module', exports: './index.js' }),
    );
    writeFileSync(join(copy, 'index.js'), 'export default { fixtureDuplicate: true };');
  }
  const local = join(root, 'node_modules/palboo-source-fixture');
  mkdirSync(local);
  writeFileSync(join(local, 'package.json'), '{"name":"palboo-source-fixture","main":"index.cjs"}');
  writeFileSync(join(local, 'index.cjs'), 'module.exports = ' + JSON.stringify(basename(root)));
  writeFileSync(
    join(settings, 'fixture-direct.js'),
    probe + " export { default as source } from 'palboo-source-fixture';",
  );
  appendFileSync(
    join(settings, 'index.html'),
    '<script type="module" src="/fixture-direct.js"></script>',
  );

  writeFileSync(join(nested, 'probe.js'), probe);
}

async function assertSourceReact(page, root, cache = join(root, 'target/dev/vite')) {
  const result = await page.evaluate(async () => {
    const direct = await import('/fixture-direct.js');
    const nested = await import('/fixture-nested/probe.js');
    return [
      direct.source,
      typeof direct.react.createElement,
      typeof direct.dom.createPortal,
      nested.react === direct.react,
      nested.dom === direct.dom,
    ];
  });
  assert.deepEqual(
    result,
    [basename(root), 'function', 'function', true, true],
    'nested dependencies use the active source React and renderer',
  );
  return readReactCache(cache);
}

function readReactCache(directory) {
  const cache = join(directory, 'deps');
  const metadata = readRecord(join(cache, '_metadata.json'));
  return ['react', 'react-dom', 'palboo-source-fixture'].map((name) => {
    const file = metadata?.optimized[name]?.file;
    assert.ok(file, `active source owns the optimized ${name} file`);
    return readFileSync(join(cache, file));
  });
}

function installFixtureTools(project, bin) {
  for (const command of ['cargo', 'rustc', 'npm']) {
    copyFileSync(join(project, 'tests/dev-source-fixture.mjs'), join(bin, command));
    chmodSync(join(bin, command), 0o755);
  }
}

test(
  'Dev switches isolated worktrees without restarting its host or losing the settings address',
  { timeout: 180000 },
  async (context) => {
    const base = realpathSync(mkdtempSync(join(tmpdir(), 'buddy-source-flow-')));
    const project = resolve(import.meta.dirname, '..');
    const fetch = (url, options = {}) =>
      globalThis.fetch(url, { ...options, signal: options.signal || AbortSignal.timeout(20000) });
    const main = join(base, 'main'),
      other = join(base, 'Stepwise'),
      bin = join(base, 'bin');
    writeFileSync(join(base, 'settings.json'), JSON.stringify(fixtureSettings));
    mkdirSync(main);
    mkdirSync(bin);
    mkdirSync(join(base, 'home'));
    mkdirSync(join(base, 'install'));
    const git = (...args) => execFileSync('git', ['-C', main, ...args], { stdio: 'pipe' });
    let dev,
      browser,
      browserServer,
      logs = '',
      stage = 'prepare fixture',
      cleanupPromise;
    const errors = [];
    const { endpoint, closeHost } = await fixtureHost(['fixture-window'], () => 'fixture-window');
    const cleanup = () =>
      (cleanupPromise ||= (async () => {
        // Terminate only this fixture's browser process, including pending page evaluations.
        await browserServer?.kill();
        await stopChild(dev);
        await closeHost();
        rmSync(base, { recursive: true, force: true });
      })());
    context.after(async () => {
      if (context.signal.aborted)
        context.diagnostic(`Timed out during ${stage}\nSupervisor log:\n${logs}`);
      await cleanup();
    });
    try {
      prepareFixtureSource(project, main);
      cpSync(join(project, 'ui'), join(main, 'ui'), { recursive: true });
      git('init', '-b', 'main');
      git('config', 'user.name', 'Fixture');
      git('config', 'user.email', 'fixture@example.invalid');
      git('add', '.');
      git('commit', '-m', 'fixture');
      git('worktree', 'add', '-b', 'Stepwise', other);
      for (const root of [main, other]) {
        linkFixtureDependencies(project, root);
        addNestedReactFixture(root);
      }
      installFixtureTools(project, bin);
      const launch = () => {
        dev = spawn(
          process.execPath,
          [
            join(main, 'scripts/dev.mjs'),
            '--no-open',
            '--cdp',
            endpoint,
            '--target',
            'fixture-window',
          ],
          {
            cwd: main,
            env: {
              ...process.env,
              HOME: join(base, 'home'),
              NODE_DEBUG: 'palboo-dev-watch',
              PALBOO_HOME: join(base, 'install'),
              BUDDY_FIXTURE_DIRECTORY: base,
              PATH: `${bin}:${process.env.PATH}`,
            },
            stdio: ['ignore', 'pipe', 'pipe'],
          },
        );
        dev.stdout.on('data', (s) => {
          logs += s;
        });
        dev.stderr.on('data', (s) => {
          logs += s;
        });
      };
      // Leave real leases behind as if a previous supervisor exited without cleanup.
      const leaseModule = new URL('../scripts/dev-sources.mjs', import.meta.url).href;
      execFileSync(process.execPath, [
        '--input-type=module',
        '-e',
        `
        import {claimLease, claimTarget} from ${JSON.stringify(leaseModule)};
        const root = ${JSON.stringify(main)};
        claimLease(root + '/target/dev/owner.json', {root});
        claimTarget({endpoint:${JSON.stringify(endpoint)}, target:{id:'fixture-window'}}, root,
          ${JSON.stringify(join(base, 'home/Library/Caches/palboo/dev-targets'))});
      `,
      ]);
      stage = 'start supervisor';
      launch();
      const session = await until(
        () => {
          if (dev.exitCode !== null) throw new Error(logs);
          return readRecord(join(main, 'target/dev/session.json'));
        },
        'fixture startup timeout',
        30000,
      );
      const send = (path, body) =>
        fetch(session.url + '/api/' + path, {
          method: body ? 'POST' : 'GET',
          signal: AbortSignal.timeout(body && path === 'dev/sources' ? 60000 : 20000),
          headers: { Authorization: `Bearer ${session.token}`, 'Content-Type': 'application/json' },
          body: body ? JSON.stringify(body) : undefined,
        });
      assert.equal((await (await send('dev/sources')).json()).loaded, true);
      assert.equal((await fetch(session.url + '/api/dev/sources')).status, 401);
      assert.equal(
        (
          await fetch(session.url + '/api/dev/sources', {
            headers: { Origin: 'https://example.com', Authorization: `Bearer ${session.token}` },
          })
        ).status,
        403,
      );
      assert.match(await (await fetch(session.url)).text(), /__buddy_dev.js/);
      stage = 'source changes while compiling';
      const replacementPid = (root, previous) => {
        const record = readRecord(join(base, 'injection.json'));
        return record?.root === root && record.pid !== previous && record.pid;
      };
      const beforeChangedBuild = JSON.parse(readFileSync(join(base, 'injection.json'))).pid;
      writeFileSync(join(main, 'pause-build'), '');
      // Editor bookkeeping in the watched root must not postpone a single Rust edit.
      const editorWrites = setInterval(() => writeFileSync(join(main, '.editor-state'), ''), 45);
      try {
        appendFileSync(join(main, 'src/main.rs'), '\n// native change\n');
        await until(() => existsSync(join(main, 'build-started')), 'compiler did not start', 15000);
      } finally {
        clearInterval(editorWrites);
      }
      const whileBuilding = await send('dev/sources', { path: other });
      assert.equal(whileBuilding.status, 409);
      const busyMessage = (await whileBuilding.json()).message;
      assert.match(busyMessage, /正在编译或退出/);
      writeFileSync(
        join(main, 'ui/features/concurrent-fixture.js'),
        'export const fixture = true;',
      );
      rmSync(join(main, 'pause-build'));
      await until(
        () => replacementPid(main, beforeChangedBuild),
        'input change must requeue native build, not only update the panel',
        45000,
      );
      await until(
        async () => (await (await send('dev/sources')).json()).loaded === true,
        'retried native build did not connect',
        15000,
      );
      stage = 'source preparation and rollback';
      // The replacement can be connected while the watcher finishes queued work.
      // Retry only the rejection emitted before any switch or preparation has started.
      const switchAfterBuild = () =>
        until(
          async () => {
            const response = await send('dev/sources', { path: other });
            if (response.status === 409 && (await response.clone().json()).message === busyMessage)
              return false;
            return response;
          },
          'source switch remained blocked by the fixture build',
          15000,
        );
      const originalPID = JSON.parse(readFileSync(join(base, 'injection.json'))).pid;
      writeFileSync(join(other, 'fail-build'), '');
      const failedBuild = await switchAfterBuild();
      assert.equal(failedBuild.status, 409);
      assert.match((await failedBuild.json()).message, /(?:npm|cargo) 失败 \(1\)/);
      assert.equal(
        JSON.parse(readFileSync(join(base, 'injection.json'))).pid,
        originalPID,
        'failed preparation keeps original service',
      );
      assert.equal(existsSync(join(other, 'target/dev/owner.json')), false);
      rmSync(join(other, 'fail-build'));
      writeFileSync(join(other, 'fail-connect'), '');
      assert.equal((await switchAfterBuild()).status, 409);
      assert.equal(existsSync(join(other, 'fail-connect')), false, 'replacement actually started');
      assert.equal(
        JSON.parse(readFileSync(join(base, 'injection.json'))).root,
        main,
        'failed connection restores original',
      );
      // A reader may still hold the previous inode while the supervisor publishes a new source.
      const previousSession = join(base, 'held-session.json');
      linkSync(join(main, 'target/dev/session.json'), previousSession);
      const switched = await switchAfterBuild();
      assert.equal(switched.status, 200, await switched.clone().text());
      assert.equal((await switched.json()).active, other);
      assert.equal(
        readRecord(previousSession).source,
        main,
        'in-flight reads retain the original session',
      );
      const staleSave = await fetch(session.url + '/api/settings', {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${session.token}`,
          'X-Palboo-Source': session.sourceEpoch,
          'Content-Type': 'application/json',
        },
        body: '{}',
      });
      assert.equal(staleSave.status, 409, 'old settings tabs cannot write into the new source');
      assert.equal(readRecord(join(main, 'target/dev/session.json')).url, session.url);
      assert.equal(
        readRecord(join(main, 'target/dev/session.json')).runtime,
        join(other, 'target/dev/real'),
      );
      assert.match(
        await (await fetch(session.url)).text(),
        /__buddy_dev.js/,
        'selector supplied to older source too',
      );
      // Token CSS also queues a native rebuild. Allow that serialized pipeline
      // under the four-worker check run, while still requiring a new revision and readback.
      const revision = readRecord(join(other, 'target/dev/panel.json')).revision;
      const beforeTokenEdit = readRecord(join(base, 'injection.json')).pid;
      appendFileSync(join(other, 'ui/shared/tokens.css'), '\n:root { --fixture-change: 1; }');
      await until(
        () => readRecord(join(other, 'target/dev/panel.json')).revision !== revision,
        'selected worktree hot update',
        45000,
      );
      // The old backend can still report loaded before the replacement starts.
      const readerPid = await until(
        () => replacementPid(other, beforeTokenEdit),
        'shared CSS edit reconnects the backend',
        45000,
      );
      await until(
        async () => (await (await send('dev/sources')).json()).loaded === true,
        'selected worktree hot update applied',
        45000,
      );
      const webBuild = () => readRecord(join(other, 'target/verified-web.json'))?.source;
      const readerBuild = webBuild();
      assert.ok(readerBuild);
      appendFileSync(join(other, 'ui/reader/style.css'), '\n:root { --reader-fixture-change: 1; }');
      await until(
        () => {
          const build = webBuild();
          return build && build !== readerBuild && replacementPid(other, readerPid);
        },
        'reader-only edit builds web assets and reconnects the backend',
        45000,
      );
      await until(
        async () => (await (await send('dev/sources')).json()).loaded === true,
        'reader-only edit applied',
        45000,
      );
      // Render the complete React page together with the injected source selector.
      stage = 'launch pinned browser';
      browserServer = await chromium.launchServer({
        headless: true,
        executablePath: process.env.PALBOO_CHROME_BIN || undefined,
      });
      browser = await chromium.connect(browserServer.wsEndpoint(), { timeout: 20000 });
      const page = await browser.newPage();
      page.setDefaultTimeout(15000);
      page.setDefaultNavigationTimeout(20000);
      const previousEpoch = readRecord(join(main, 'target/dev/session.json')).sourceEpoch;
      let switchingSource = false,
        switchStarted = false,
        rejectSourceForTest = false;
      const responseChecks = [];
      page.on('pageerror', (error) => errors.push(error.message));
      page.on('console', (message) => {
        if (
          message.type() === 'error' &&
          !message.text().startsWith('WebSocket connection to') &&
          !message.text().startsWith('Failed to load resource:')
        )
          errors.push(message.text());
      });
      page.on('response', (response) => {
        if (response.status() < 400) return;
        const duringSwitch = switchingSource;
        responseChecks.push(
          (async () => {
            const path = new URL(response.url()).pathname;
            if (rejectSourceForTest && path === '/api/dev/sources' && response.status() === 409)
              return;
            const oldSource = response.request().headers()['x-palboo-source'] === previousEpoch;
            // Old-document responses can arrive after reload; its body may already be discarded.
            // The earlier staleSave assertion verifies this guard; the current page must save below.
            if (
              switchStarted &&
              oldSource &&
              response.status() === 409 &&
              !['GET', 'HEAD'].includes(response.request().method()) &&
              path.startsWith('/api/')
            )
              return;
            // A switched-away document can keep CDP response.body pending until
            // teardown. The gateway uses 503 only while switching/restarting;
            // inspect its status here and verify body semantics in dev-proxy tests.
            if (duringSwitch && path.startsWith('/api/') && response.status() === 503) return;
            errors.push(
              `HTTP ${response.status()} ${path} (switching=${duringSwitch}, oldSource=${oldSource})`,
            );
          })(),
        );
      });
      stage = 'render complete settings';
      await page.goto(`${session.url}/#token=${session.token}`);
      const navigation = page.getByRole('navigation', { name: '设置分类' });
      await page.getByRole('main', { name: '功能开关', exact: true }).waitFor();
      await navigation.getByRole('link', { name: '功能开关', exact: true }).click();
      const outlineSwitch = page.getByRole('switch', { name: '启用回答大纲', exact: true });
      await outlineSwitch.waitFor();
      await until(() => outlineSwitch.isEnabled(), 'initial settings controls become usable');
      assert.equal(await outlineSwitch.isEnabled(), true, 'settings controls must be usable');
      await navigation.getByRole('link', { name: '开发来源', exact: true }).click();
      await page
        .locator('.source-row[data-active="true"]')
        .filter({ hasText: 'Stepwise' })
        .waitFor();
      await Promise.all(responseChecks);
      assert.deepEqual(errors, [], 'complete settings page must render without React errors');
      const previousCache = await assertSourceReact(page, other);
      // Keep the supervisor's source live while an independent settings Vite uses the same packages.
      const { createServer: createVite } = await import('vite');
      const peerVite = await createVite({
        configFile: join(main, 'ui/settings/vite.config.ts'),
        server: { host: '127.0.0.1', port: 0 },
        optimizeDeps: {
          entries: ['fixture-direct.js'],
          include: ['react', 'react-dom', 'palboo-source-fixture'],
        },
        logLevel: 'silent',
      });
      try {
        await peerVite.listen();
        const peer = await browser.newPage();
        try {
          await peer.route('**/source-cache-fixture', (route) =>
            route.fulfill({ contentType: 'text/html', body: '<!doctype html><body></body>' }),
          );
          await peer.goto(
            `http://127.0.0.1:${peerVite.httpServer.address().port}/source-cache-fixture`,
          );
          assert.equal(peerVite.config.cacheDir, join(main, 'target/vite-settings'));
          const [liveCache, peerCache] = await Promise.all([
            assertSourceReact(page, other),
            assertSourceReact(peer, main, peerVite.config.cacheDir),
          ]);
          assert.deepEqual(liveCache, previousCache);
          assert.notDeepEqual(
            liveCache[2],
            peerCache[2],
            'identically named packages retain source-specific optimized bytes',
          );
        } finally {
          await peer.close();
        }
      } finally {
        await peerVite.close();
      }
      const viewport = page.viewportSize();
      const legacy = await browser.newPage();
      await legacy.route('**/source-layout-fixture', (route) =>
        route.fulfill({
          contentType: 'text/html',
          body: '<!doctype html><script type="module" src="/__buddy_dev.js"></script>',
        }),
      );
      await legacy.goto(session.url + '/source-layout-fixture');
      const legacyContent = legacy.locator('#buddy-dev-sources .source-content');
      await legacyContent.waitFor();
      for (const width of [viewport.width, 851, 850, 651, 650, 375]) {
        await page.setViewportSize({ ...viewport, width });
        const alignment = await page.evaluate(() => ({
          source: document
            .querySelector('#buddy-dev-sources')
            .shadowRoot.querySelector('.source-content')
            .getBoundingClientRect().left,
          settings: document.querySelector('#root main').getBoundingClientRect().left,
        }));
        assert.ok(
          Math.abs(alignment.source - alignment.settings) <= 1,
          `source and settings share the same content edge at ${width}px`,
        );
        await legacy.setViewportSize({ ...viewport, width });
        const inset = await legacyContent.evaluate(
          (form) =>
            form.getBoundingClientRect().left -
            form.getRootNode().host.getBoundingClientRect().left,
        );
        assert.equal(
          inset,
          width <= 650 ? 18 : width <= 850 ? 23 : 40,
          `standalone selector at ${width}px`,
        );
      }
      await legacy.close();
      await page.setViewportSize(viewport);
      const sourceWidget = page.locator('#buddy-dev-sources');
      assert.equal(await sourceWidget.locator('summary').count(), 0);
      assert.equal(await sourceWidget.getByRole('group', { name: '开发来源' }).isVisible(), true);
      stage = 'switch source from settings';
      await sourceWidget.getByRole('radio', { name: `main · ${main}`, exact: true }).check();
      rejectSourceForTest = true;
      await page.route('**/api/dev/sources', async (route) => {
        if (route.request().method() !== 'POST') return route.continue();
        await route.fulfill({
          status: 409,
          contentType: 'application/json',
          body: JSON.stringify({ message: '合成编译失败，原来源保持运行。' }),
        });
      });
      await page.getByRole('button', { name: '切换来源' }).click();
      await sourceWidget.getByRole('status').filter({ hasText: '合成编译失败' }).waitFor();
      assert.equal(await page.getByRole('button', { name: '切换来源' }).isEnabled(), true);
      assert.equal(
        await sourceWidget.locator('[data-state]').getAttribute('data-complete'),
        'false',
      );
      assert.equal(
        await page.evaluate(() => sessionStorage.getItem('palboo-dev-source-switch')),
        null,
        'failed switches must clear their pending target',
      );
      await Promise.all(responseChecks);
      rejectSourceForTest = false;
      await page.unroute('**/api/dev/sources');
      let releaseSwitch;
      const switchGate = new Promise((resolve) => (releaseSwitch = resolve));
      const sourceDocumentOrigin = await page.evaluate(() => performance.timeOrigin);
      const reloadSettingsDocument = async (previousOrigin) => {
        try {
          await page.reload({ waitUntil: 'domcontentloaded' });
        } catch (error) {
          // Vite may replace our navigation with its own reload. Require a new,
          // loaded document below rather than treating the aborted request as success.
          if (
            !/net::ERR_ABORTED|Page\.reload\): Not attached to an active page/.test(String(error))
          )
            throw error;
        }
        await page.waitForFunction(
          (previous) => performance.timeOrigin !== previous && document.readyState !== 'loading',
          previousOrigin,
        );
      };
      let switchedReload;
      const reloadedDuringSwitch = new Promise((resolve, reject) => {
        switchedReload = { resolve, reject };
      });
      await page.route('**/api/dev/sources', async (route) => {
        if (route.request().method() !== 'POST') return route.continue();
        try {
          await switchGate;
          const response = await route.fetch();
          // Vite can replace the document before the switching request resolves.
          // Force that ordering, so completion cannot depend on its old callback.
          await reloadSettingsDocument(sourceDocumentOrigin);
          switchedReload.resolve();
          await route.fulfill({ response });
        } catch (error) {
          switchedReload.reject(error);
        }
      });
      switchingSource = true;
      switchStarted = true;
      await page.getByRole('button', { name: '切换来源' }).click();
      const switchingButton = page.getByRole('button', { name: '切换中…' });
      assert.equal(await switchingButton.isDisabled(), true);
      assert.equal(
        await sourceWidget.getByRole('radio', { name: `main · ${main}`, exact: true }).isDisabled(),
        true,
      );
      assert.equal(
        await switchingButton.evaluate((node) => getComputedStyle(node, '::before').animationName),
        'source-spin',
      );
      await page.emulateMedia({ reducedMotion: 'reduce' });
      assert.equal(
        await switchingButton.evaluate((node) => getComputedStyle(node, '::before').animationName),
        'none',
      );
      await page.emulateMedia({ reducedMotion: 'no-preference' });
      releaseSwitch();
      await reloadedDuringSwitch;
      await page.unroute('**/api/dev/sources');
      stage = 'wait for switched source widget';
      await sourceWidget
        .locator('.source-row[data-active="true"]')
        .filter({ hasText: 'main' })
        .waitFor({ timeout: 30000 });
      stage = 'wait for switched resource confirmation';
      await sourceWidget
        .getByRole('status')
        .filter({ hasText: /已切换至 main/ })
        .waitFor();
      assert.equal(
        await sourceWidget.locator('[data-state]').getAttribute('data-complete'),
        'true',
      );
      assert.equal(await page.getByRole('button', { name: '切换来源' }).isDisabled(), true);
      switchingSource = false;
      assert.notEqual(readRecord(join(main, 'target/dev/session.json')).sourceEpoch, previousEpoch);
      stage = 'retain resource confirmation across an additional Vite reload';
      await reloadSettingsDocument(await page.evaluate(() => performance.timeOrigin));
      await sourceWidget
        .getByRole('status')
        .filter({ hasText: /已切换至 main/ })
        .waitFor();
      assert.equal(
        await sourceWidget.locator('[data-state]').getAttribute('data-complete'),
        'true',
      );
      stage = 'check switched settings usability';
      await navigation.getByRole('link', { name: '功能开关', exact: true }).click();
      await outlineSwitch.waitFor();
      await until(() => outlineSwitch.isEnabled(), 'settings remain usable after switching');
      assert.equal(await outlineSwitch.isEnabled(), true, 'settings remain usable after switching');
      await assertSourceReact(page, main);
      assert.deepEqual(
        readReactCache(join(other, 'target/dev/vite')),
        previousCache,
        'switching preserves the other source cache',
      );
      stage = 'drain switched page responses';
      await Promise.all(responseChecks);
      assert.deepEqual(errors, [], 'settings must still render after switching source');
      stage = 'save through switched source identity';
      assert.equal(
        await page.evaluate(
          async () =>
            (
              await fetch('/api/settings', {
                method: 'POST',
                signal: AbortSignal.timeout(10000),
                headers: {
                  Authorization: `Bearer ${sessionStorage.getItem('companion-token')}`,
                  'Content-Type': 'application/json',
                },
                body: '{}',
              })
            ).status,
        ),
        200,
        'current page automatically includes its source identity',
      );
      await navigation.getByRole('link', { name: '开发来源', exact: true }).click();
      mkdirSync(join(project, 'target/reports'), { recursive: true });
      await page.screenshot({ path: join(project, 'target/reports/dev-source-selector.png') });
      stage = 'check missing and expired credentials';
      const unauthenticated = await browser.newPage();
      await unauthenticated.goto(`${session.url}/#settings-dev`);
      await unauthenticated.locator('#buddy-dev-sources [data-state][data-error="true"]').waitFor();
      await unauthenticated.getByRole('alert').filter({ hasText: '尚未连接 Palboo' }).waitFor();
      assert.equal(await unauthenticated.getByText('等待本地服务…', { exact: true }).count(), 0);
      await unauthenticated.close();
      const expired = await browser.newPage();
      await expired.goto(`${session.url}/#token=expired`);
      await expired
        .getByRole('navigation', { name: '设置分类' })
        .getByRole('link', { name: '开发来源', exact: true })
        .click();
      await expired.locator('#buddy-dev-sources [data-state][data-error="true"]').waitFor();
      await expired.getByRole('alert').filter({ hasText: '设置连接已过期' }).waitFor();
      await expired.close();
      const events = readFileSync(join(base, 'events.jsonl'), 'utf8')
        .trim()
        .split('\n')
        .map(JSON.parse);
      for (const event of events.filter((e) => e.action === 'spawn')) {
        assert.equal(event.target, 'fixture-window');
        assert.equal(event.endpoint, endpoint);
      }
      assert.equal(readRecord(join(base, 'injection.json')).root, main);
      stage = 'stop and restore remembered source';
      await stopChild(dev);
      assert.equal(existsSync(join(base, 'injection.json')), false);
      assert.equal(existsSync(join(main, 'target/dev/owner.json')), false);
      assert.equal(existsSync(join(other, 'target/dev/owner.json')), false);
      // Remember another source across a supervisor restart, not just a page reload.
      writeFileSync(join(main, '.git/buddy-dev-source.json'), JSON.stringify({ path: other }));
      launch();
      const restoredSession = await until(
        () => {
          if (dev.exitCode !== null) throw new Error(logs);
          return readRecord(join(main, 'target/dev/session.json'));
        },
        'restore remembered source',
        30000,
      );
      assert.equal(restoredSession.source, other);
      assert.equal(readRecord(join(base, 'injection.json')).root, other);
      await stopChild(dev);
      assert.equal(existsSync(join(main, 'target/dev/owner.json')), false);
      assert.equal(existsSync(join(other, 'target/dev/owner.json')), false);
    } catch (error) {
      context.diagnostic(`Failed during ${stage}: ${error.message}`);
      const currentPage = browser?.contexts()[0]?.pages()[0];
      if (currentPage && !currentPage.isClosed()) {
        context.diagnostic(
          JSON.stringify(
            await currentPage
              .evaluate(() => ({
                switchTarget: sessionStorage.getItem('palboo-dev-source-switch'),
                state: document
                  .querySelector('#buddy-dev-sources')
                  ?.shadowRoot?.querySelector('[data-state]')?.outerHTML,
              }))
              .catch(() => null),
          ),
        );
      }
      throw new Error(
        `Stage: ${stage}\nBrowser errors: ${errors.join('\n')}\nSupervisor log:\n${logs}`,
        {
          cause: error,
        },
      );
    } finally {
      await cleanup();
    }
  },
);

test('fresh Dev serve preserves the selected endpoint, window and pause intent', async (t) => {
  const base = realpathSync(mkdtempSync(join(tmpdir(), 'palboo-dev-serve-')));
  const root = join(base, 'source');
  const install = join(base, 'install');
  const directory = join(root, 'target/dev');
  const data = join(directory, 'real');
  const bin = join(base, 'bin');
  const home = join(base, 'home');
  const project = resolve(import.meta.dirname, '..');
  let focused = 'window-a';
  const { endpoint, closeHost } = await fixtureHost(['window-a', 'window-b'], () => focused);
  t.after(async () => {
    await closeHost();
    rmSync(base, { recursive: true, force: true });
  });
  for (const dir of [root, install, bin, home]) mkdirSync(dir);
  prepareFixtureSource(project, root);
  // The startup handshake needs a published revision. The handoff test above builds the real panel.
  const builder = join(root, 'scripts/dev-panel.mjs');
  renameSync(builder, join(root, 'scripts/full-dev-panel.mjs'));
  writeFileSync(
    builder,
    `
    export * from './full-dev-panel.mjs';
    import { writeFileSync } from 'node:fs';
    export function buildDevPanel(_root, output) { writeFileSync(output, '{"revision":"fixture"}'); }
  `,
  );
  mkdirSync(join(root, 'ui/settings'), { recursive: true });
  writeFileSync(join(root, 'ui/settings/dev-sources.js'), '');
  installFixtureTools(project, bin);
  linkFixtureDependencies(project, root);
  writeFileSync(
    join(root, 'ui/settings/vite.config.ts'),
    'export default { optimizeDeps: { noDiscovery: true } };',
  );
  writeFileSync(join(base, 'settings.json'), '{}');
  for (const pinned of [false, true]) {
    for (focused of ['window-a', 'window-b']) {
      const targetId = pinned ? 'window-b' : focused;
      for (const phase of ['connected', 'disconnected', 'connecting', 'paused']) {
        const label = JSON.stringify({ pinned, focused, phase });
        const enabled = phase !== 'paused';
        const status = enabled ? phase : 'disconnected';
        const config = { performance: { integrationEnabled: enabled } };
        writeFileSync(join(install, 'config.json'), JSON.stringify(config));
        rmSync(data, { recursive: true, force: true });
        const eventsPath = join(base, 'events.jsonl');
        writeFileSync(eventsPath, '');
        const dev = spawn(
          process.execPath,
          [
            join(root, 'scripts/dev.mjs'),
            '--no-open',
            '--cdp',
            endpoint,
            ...(pinned ? ['--target', targetId] : []),
          ],
          {
            cwd: root,
            env: {
              HOME: home,
              TMPDIR: base,
              PALBOO_HOME: install,
              BUDDY_FIXTURE_DIRECTORY: base,
              BUDDY_FIXTURE_CONNECTION: status,
              PATH: [bin, resolve(process.execPath, '..'), '/usr/bin', '/bin'].join(':'),
            },
            stdio: ['ignore', 'pipe', 'pipe'],
          },
        );
        let log = '';
        for (const stream of [dev.stdout, dev.stderr])
          stream.on('data', (chunk) => {
            log += chunk;
          });
        try {
          const session = await until(
            () => {
              if (dev.exitCode !== null || dev.signalCode) throw new Error(label + '\n' + log);
              return readRecord(join(directory, 'session.json'));
            },
            'Dev startup ' + label,
            30000,
          );
          const events = readFileSync(eventsPath, 'utf8').trim().split('\n').map(JSON.parse);
          const [start] = events;
          assert.equal(start.action, 'spawn', label);
          const args = ['--native-desktop', '--data-dir', data, 'serve', '--port', '0'];
          if (!pinned) args.push('--cdp', endpoint);
          assert.deepEqual(start.argv, args, label);
          assert.equal(start.endpoint, endpoint, label);
          assert.equal(start.target, targetId, label);
          assert.equal(start.enabled, enabled, label);
          const leases = join(home, 'Library/Caches/codex-buddy/dev-targets');
          const records = readdirSync(leases).map((name) => readRecord(join(leases, name)));
          assert.deepEqual(
            records.map(({ root, endpoint, target, pid }) => ({ root, endpoint, target, pid })),
            [{ root, endpoint, target: targetId, pid: dev.pid }],
            label,
          );
          assert.equal(session.endpoint, endpoint, label);
          assert.deepEqual(
            session.launchConnection,
            pinned ? { endpoint, targetId } : undefined,
            label,
          );
          assert.deepEqual(
            events.filter((e) => e.action === 'reconnect').map((e) => e.body),
            phase === 'disconnected' ? [{ endpoint, targetId }] : [],
            label,
          );
          const states = events.filter((e) => e.action === 'state').map((e) => e.status);
          assert.equal(states[0], status, label);
          assert.equal(states.at(-1), enabled ? 'connected' : 'disconnected', label);
          assert.equal(
            events.some((e) => e.action === 'development'),
            enabled,
            label,
          );
          assert.deepEqual(readRecord(join(install, 'config.json')), config, label);
        } catch (cause) {
          throw new Error(`Dev startup ${label}\n${log}`, { cause });
        } finally {
          await stopChild(dev);
        }
      }
    }
  }
});

test('source confirmation survives reload before or after the switch reply and requires fresh target resources', async (t) => {
  const { build } = await import('esbuild');
  const widget = (
    await build({
      entryPoints: ['ui/settings/dev-sources.js'],
      bundle: true,
      format: 'iife',
      write: false,
    })
  ).outputFiles[0].text;
  const browser = await chromium.launch({ headless: true });
  t.after(() => browser.close());
  for (const phase of ['reply', 'early-reload', 'rejected']) {
    const page = await browser.newPage();
    try {
      await page.route('**/*', (route) => {
        const path = new URL(route.request().url()).pathname;
        if (path === '/')
          return route.fulfill({
            contentType: 'text/html',
            body: '<!doctype html><body><script defer src="/widget.js"></script>',
          });
        if (path === '/widget.js')
          return route.fulfill({ contentType: 'text/javascript', body: widget });
        return route.abort();
      });
      await page.addInitScript((phase) => {
        const sources = ['A', 'B'].map((path) => ({ path, branch: path }));
        window.fixtureReply = { active: 'A', sources, loaded: true, busy: false };
        window.setInterval = (fn) => {
          window.fixtureRefresh = fn;
          return 1;
        };
        window.fetch = async (url, init) => {
          if (url !== '/api/dev/sources') throw Error('unexpected fixture URL');
          if (init.method === 'GET') return Response.json(window.fixtureReply);
          if (init.method !== 'POST' || JSON.parse(init.body).path !== 'B')
            throw Error('unexpected fixture request');
          sessionStorage.fixturePosts = String(Number(sessionStorage.fixturePosts || 0) + 1);
          if (phase === 'early-reload') return new Promise(() => {});
          if (phase === 'rejected')
            return Response.json({ message: 'fixture rejected' }, { status: 409 });
          return Response.json({});
        };
      }, phase);
      await page.goto('http://127.0.0.1/#token=fixture');
      const host = page.locator('#buddy-dev-sources');
      await host.locator('input[value="B"]').check();
      const button = host.locator('button[type="submit"]');
      if (phase === 'reply') {
        await Promise.all([page.waitForEvent('domcontentloaded'), button.click()]);
      } else {
        await button.click();
        await page.waitForFunction(() => sessionStorage.fixturePosts === '1');
        if (phase === 'rejected') await host.locator('[data-state][data-error="true"]').waitFor();
        await page.reload();
      }
      // Simulate status reads in each new document, without waiting for a five-second polling timer.
      for (let documentIndex = 0; documentIndex < 2; documentIndex++) {
        if (documentIndex) await page.reload();
        await host.locator('input[value="A"]').waitFor();
        for (const active of ['A', 'B'])
          for (const loaded of [false, true]) {
            for (const busy of [false, true])
              for (const error of ['', 'fixture build error']) {
                const status = { active, loaded, busy, error };
                const observed = await page.evaluate(async (status) => {
                  Object.assign(window.fixtureReply, status);
                  await window.fixtureRefresh();
                  const view = document.querySelector('#buddy-dev-sources').shadowRoot;
                  const state = view.querySelector('[data-state]');
                  return [
                    state.dataset.complete,
                    state.dataset.error,
                    view.querySelector('[data-active="true"] input').value,
                    sessionStorage.fixturePosts,
                  ];
                }, status);
                const complete =
                  phase !== 'rejected' && active === 'B' && loaded && !busy && !error;
                assert.deepEqual(
                  observed,
                  [String(complete), String(Boolean(error)), active, '1'],
                  JSON.stringify({ phase, documentIndex, ...status }),
                );
              }
          }
      }
    } finally {
      await page.close();
    }
  }
});
