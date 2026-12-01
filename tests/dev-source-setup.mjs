/* [INPUT]: 项目脚本、本地 Node 依赖、隔离目录与合成窗口清单。
 * [OUTPUT]: 临时 Dev 源码、工具替身、依赖链接及回环 HTTP/WebSocket 宿主。
 * [POS]: Dev 首次启动和跨 worktree 交接共用的进程夹具。
 * [PROTOCOL]: 变更时检查 tests/AGENTS.md。 */
import {
  chmodSync,
  copyFileSync,
  cpSync,
  mkdirSync,
  readdirSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { join } from 'node:path';
import { createServer } from 'node:http';
import { once } from 'node:events';
import { wsServer } from 'playwright-core/lib/utilsBundle';

export async function fixtureHost(ids, focused, onHandshake) {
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
  if (onHandshake) {
    host.on('request', () => onHandshake('list'));
    host.on('upgrade', () => onHandshake('upgrade'));
  }
  const sockets = new wsServer({ server: host });
  sockets.on('connection', (socket, request) => {
    onHandshake?.('accepted');
    socket.on('message', (message) => {
      onHandshake?.('request received');
      socket.send(
        JSON.stringify({
          id: JSON.parse(message).id,
          result: {
            result: { value: { occupied: false, focused: request.url === '/' + focused() } },
          },
        }),
      );
    });
  });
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

export function prepareFixtureSource(project, main) {
  cpSync(join(project, 'scripts'), join(main, 'scripts'), { recursive: true });
  mkdirSync(join(main, 'src'));
  mkdirSync(join(main, '.cargo'));
  for (const file of ['Cargo.toml', 'Cargo.lock', 'build.rs', 'src/main.rs', '.cargo/config.toml'])
    writeFileSync(join(main, file), '// fixture');
  writeFileSync(join(main, 'package.json'), '{"type":"module"}');
  for (const file of ['package-lock.json', 'tsconfig.json']) writeFileSync(join(main, file), '{}');
  writeFileSync(join(main, '.gitignore'), 'node_modules/\ntarget/\nfail-*\n');
}

export function linkFixtureDependencies(project, root) {
  const modules = join(root, 'node_modules');
  mkdirSync(modules);
  // Let Vite create its temporary config beside the fixture's own dependency links.
  for (const name of readdirSync(join(project, 'node_modules')).filter((n) => !n.startsWith('.')))
    symlinkSync(join(project, 'node_modules', name), join(modules, name));
}

export function installFixtureTools(project, bin) {
  for (const command of ['cargo', 'rustc', 'npm']) {
    copyFileSync(join(project, 'tests/dev-source-fixture.mjs'), join(bin, command));
    chmodSync(join(bin, command), 0o755);
  }
}
