#!/usr/bin/env node
/*
 * [INPUT]: 隔离测试目录与开发编排传入的环境/命令参数。
 * [OUTPUT]: 可控构建失败、设置/阅读入口产物及记录实际 argv、首次连接状态和请求的单实例合成后台。
 * [POS]: dev-sources-integration.test 的进程夹具；不连接或注入任何宿主。
 * [PROTOCOL]: 变更时更新此头部，然后检查 AGENTS.md。
 */
import { basename, join } from 'node:path';
import {
  existsSync,
  readFileSync,
  writeFileSync,
  mkdirSync,
  copyFileSync,
  rmSync,
  appendFileSync,
} from 'node:fs';
import { createServer } from 'node:http';
const root = process.cwd();
if (
  ['cargo', 'rustc', 'npm'].includes(basename(process.argv[1])) &&
  process.argv[2] === '--version'
) {
  console.log('fixture-1');
  process.exit(0);
}
if (
  basename(process.argv[1]) === 'palboo' &&
  process.argv.slice(2).join(' ') === '--native-desktop --version'
) {
  console.log('palboo fixture');
  process.exit(0);
}
if (['cargo', 'npm'].includes(basename(process.argv[1]))) {
  if (existsSync(join(root, 'fail-build'))) process.exit(1);
  if (basename(process.argv[1]) === 'cargo') {
    if (existsSync(join(root, 'pause-build'))) {
      writeFileSync(join(root, 'build-started'), '');
      while (existsSync(join(root, 'pause-build')))
        await new Promise((resolve) => setTimeout(resolve, 20));
    }
    mkdirSync(join(root, 'target/debug'), { recursive: true });
    copyFileSync(process.argv[1], join(root, 'target/debug/palboo'));
  } else {
    mkdirSync(join(root, 'target/web'), { recursive: true });
    for (const entry of ['index', 'board', 'feature', 'reader'])
      writeFileSync(join(root, 'target/web', entry + '.html'), '<p>fixture</p>');
  }
} else {
  if (!process.argv.includes('--native-desktop')) throw new Error('missing native startup guard');
  if (existsSync(join(root, 'fail-connect'))) {
    rmSync(join(root, 'fail-connect'));
    process.exit(1);
  }
  const data = process.env.PALBOO_HOME;
  const config = JSON.parse(readFileSync(join(data, 'config.json')));
  const injection = join(process.env.BUDDY_FIXTURE_DIRECTORY, 'injection.json');
  const events = join(process.env.BUDDY_FIXTURE_DIRECTORY, 'events.jsonl');
  const initialStatus = process.env.BUDDY_FIXTURE_CONNECTION || 'connected';
  let status = initialStatus;
  const record = (event) => appendFileSync(events, JSON.stringify(event) + '\n');
  writeFileSync(injection, JSON.stringify({ pid: process.pid, root }), { flag: 'wx' });
  record({
    action: 'spawn',
    argv: process.argv.slice(2),
    root,
    target: config.targetId,
    endpoint: config.cdpEndpoint,
    enabled: config.performance?.integrationEnabled !== false,
  });
  const settings = JSON.parse(
    readFileSync(join(process.env.BUDDY_FIXTURE_DIRECTORY, 'settings.json')),
  );
  const view = {
    settingsUrl: process.env.PALBOO_DEV_SETTINGS,
    version: 'fixture',
    configurationRevision: 1,
    panelFontBase: 13,
    panelTheme: null,
    panelPreferences: {
      settingsAdvanced: true,
      revision: 1,
      webRevision: 1,
      detached: false,
      alwaysOnTop: true,
      position: null,
      ui: {
        open: true,
        activeTab: 'outline',
        width: 400,
        height: 600,
        layoutMode: 'workbench',
        dockWidth: 460,
        splitRatio: 0.5,
        dockLayout: null,
        popoutLayout: null,
        dockOpen: true,
        material: 'matte',
        liquidVariant: 'regular',
        fontOffset: 0,
        labelOnly: true,
        promptClickMode: 'fill',
        viewOrder: ['outline', 'next'],
      },
    },
    connection: {
      status: 'connected',
      endpoint: config.cdpEndpoint,
      targetId: config.targetId,
      targets: [],
    },
    desktop: { hasAnswer: false, headings: 0 },
    model: { provider: 'api', model: 'fixture', label: 'fixture', available: true, reason: '' },
  };
  const server = createServer(async (req, res) => {
    if (req.url === '/api/state') {
      const connection = { ...view.connection, status };
      if (process.env.BUDDY_FIXTURE_CONNECTION) record({ action: 'state', status });
      if (status === 'connecting') status = 'connected';
      res.end(JSON.stringify({ connection }));
      return;
    }
    if (req.url === '/api/performance') {
      res.end(
        JSON.stringify({
          preferences: { integrationEnabled: config.performance?.integrationEnabled !== false },
        }),
      );
      return;
    }
    if (req.url === '/api/connect' && req.method === 'POST') {
      let body = '';
      for await (const chunk of req) body += chunk;
      record({ action: 'reconnect', body: JSON.parse(body) });
      status = 'connected';
      res.end('{}');
      return;
    }
    res.setHeader('Content-Type', 'application/json');
    if (req.url === '/api/events') {
      res.writeHead(200, { 'Content-Type': 'text/event-stream' });
      res.write(`event: state\ndata: ${JSON.stringify(view)}\n\n`);
      return;
    }
    if (req.url === '/api/tasks/state') {
      res.end(
        JSON.stringify({
          store: {
            revision: 0,
            boardEnabled: false,
            syncEnabled: false,
            bindings: { todo: '', doing: '', waiting: '' },
            tasks: [],
            inflight: null,
          },
          status: 'fixture',
        }),
      );
      return;
    }
    if (req.url === '/api/surfaces') {
      res.end(
        JSON.stringify({
          revision: 1,
          preferences: {
            themes: Object.fromEntries(
              ['sidebar', 'overlay', 'desktop', 'edge'].map((p) => [
                p,
                { theme: 'matte', liquidVariant: 'regular' },
              ]),
            ),
            edge: { edge: 'right', position: 0.5, screen: '', keepOpen: false },
          },
        }),
      );
      return;
    }
    if (req.url === '/api/features') {
      res.end(JSON.stringify({ features: [] }));
      return;
    }
    if (req.url === '/api/settings') {
      res.end(JSON.stringify(settings));
      return;
    }
    if (req.url === '/api/model-control/state') {
      res.end(
        JSON.stringify({
          revision: 1,
          preferences: { enabled: false, pinned: [], presets: [] },
          snapshot: {
            target: null,
            revision: 'fixture',
            status: 'waiting',
            message: '',
            current: null,
            models: [],
          },
        }),
      );
      return;
    }
    if (['/api/model-control/displays', '/api/surfaces/displays'].includes(req.url)) {
      res.end(JSON.stringify({ screens: [], nativeGlassAvailable: false }));
      return;
    }
    if (req.url === '/api/development') {
      if (process.env.BUDDY_FIXTURE_CONNECTION) record({ action: 'development' });
      const snapshot = JSON.parse(readFileSync(process.env.PALBOO_DEV_ASSETS));
      res.end(JSON.stringify({ development: true, roots: 1, revision: snapshot.revision }));
    } else
      res.end(
        JSON.stringify({
          connection: {
            status: 'connected',
            endpoint: config.cdpEndpoint,
            targetId: config.targetId,
          },
        }),
      );
  });
  server.listen(0, '127.0.0.1', () =>
    writeFileSync(
      join(data, 'runtime.json'),
      JSON.stringify({
        nativeDesktop: true,
        pid: process.pid,
        port: server.address().port,
        token: 'synthetic-token',
      }),
    ),
  );
  process.on('SIGTERM', () => {
    appendFileSync(events, JSON.stringify({ action: 'disconnect', root }) + '\n');
    rmSync(injection);
    rmSync(join(data, 'runtime.json'));
    server.closeAllConnections();
    server.close(() => process.exit(0));
  });
}
