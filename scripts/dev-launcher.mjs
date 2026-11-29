/*
 * [INPUT]: 当前源码目录、Node/Rust 工具路径、现有开发进程锁与 dev-dock 的旧固定入口迁移。
 * [OUTPUT]: install:dev 登记源码和 Node、必要时安装统一 App，迁移 Dock 并归档旧 Dev App；保留 settings/open/stop/run 兼容入口，串行启动与宿主/窗口身份回读，固定连接交接失败只清理本次会话。
 * [POS]: 统一 App 的开发来源适配；复用现有监督进程和数据，冷启动沿用宿主准备策略。
 * [PROTOCOL]: 变更时更新此头部，然后检查 AGENTS.md。
 */
import {
  existsSync,
  readFileSync,
  mkdirSync,
  mkdtempSync,
  writeFileSync,
  renameSync,
  rmSync,
  openSync,
  closeSync,
  appendFileSync,
  realpathSync,
} from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { spawnSync, spawn } from 'node:child_process';
import { pathToFileURL } from 'node:url';
import { installIcon } from './launcher.mjs';
import { repairDevelopmentDock } from './dev-dock.mjs';
import {
  readJson,
  requestRuntime,
  readHostProcess,
  sameHostProcess,
  endpointUrl,
} from './dev-host.mjs';
import { claimLease } from './dev-sources.mjs';
import { setTimeout as delay } from 'node:timers/promises';

const root = resolve(import.meta.dirname, '..');
const identifier = 'local.palboo.dev-launcher';
const quote = (value) => `'${value.replaceAll("'", "'\\''")}'`;
const appleQuote = (value) => `"${value.replaceAll('\\', '\\\\').replaceAll('"', '\\"')}"`;
function logLaunch(directory, message) {
  mkdirSync(join(directory, 'target/dev'), { recursive: true, mode: 0o700 });
  appendFileSync(
    join(directory, 'target/dev/launcher.log'),
    `[${new Date().toISOString()}] ${message}\n`,
    { mode: 0o600 },
  );
}
function command(program, args, input) {
  const result = spawnSync(program, args, { encoding: 'utf8', input });
  if (result.error || result.status !== 0)
    throw new Error(result.error?.message || result.stderr?.trim() || `${program} 执行失败`);
  return result.stdout.trim();
}

function requireNativeDesktop(record) {
  if (record?.nativeDesktop !== true)
    throw new Error('旧版 Palboo 开发后台仍在运行，请先正常退出开发版，再打开 Palboo。');
}

export function hasDevelopmentOwner(directory) {
  let owner;
  try {
    owner = JSON.parse(readFileSync(join(directory, 'target/dev/owner.json'), 'utf8'));
  } catch (error) {
    if (error.code === 'ENOENT') return false;
    throw new Error('开发进程记录无法读取，请检查 target/dev/owner.json。', { cause: error });
  }
  if (!Number.isSafeInteger(owner.pid) || owner.pid <= 0)
    throw new Error('开发进程记录无效，请检查 target/dev/owner.json。');
  try {
    process.kill(owner.pid, 0);
    return true;
  } catch (error) {
    if (error.code === 'ESRCH') return false;
    throw error;
  }
}

export async function startBackgroundDevelopment(directory, { connection } = {}) {
  if (hasDevelopmentOwner(directory)) return;
  const pinned = [];
  if (connection) {
    const endpoint = endpointUrl(connection.endpoint);
    if (
      typeof connection.targetId !== 'string' ||
      !/^[A-Za-z0-9_-]{1,256}$/.test(connection.targetId)
    )
      throw new Error('固定窗口身份无效');
    pinned.push('--cdp', endpoint, '--target', connection.targetId);
  }
  const data = join(directory, 'target/dev');
  mkdirSync(data, { recursive: true, mode: 0o700 });
  rmSync(join(data, 'launcher-error.json'), { force: true });
  logLaunch(directory, '启动新的 Dev 后台会话。');
  const log = openSync(join(data, 'launcher.log'), 'a', 0o600);
  let child;
  try {
    child = spawn(
      process.execPath,
      [
        join(directory, 'scripts/dev.mjs'),
        '--no-open',
        '--restart-running',
        '--exit-with-host',
        ...pinned,
      ],
      {
        cwd: directory,
        detached: true,
        stdio: ['ignore', log, log],
      },
    );
  } finally {
    closeSync(log);
  }
  await new Promise((resolve, reject) => {
    child.once('error', reject);
    child.once('spawn', resolve);
  });
  child.once('exit', (code, signal) => {
    if ((code !== 0 || signal) && !existsSync(join(data, 'launcher-error.json')))
      writeFileSync(
        join(data, 'launcher-error.json'),
        JSON.stringify({
          message: '开发进程启动失败，请查看 target/dev/launcher.log。',
          pid: child.pid,
        }),
        { mode: 0o600 },
      );
  });
  child.unref();
  return child.pid;
}

export async function stopBackgroundDevelopment(directory, { connection, expectedPid } = {}) {
  if (!hasDevelopmentOwner(directory)) return;
  const owner = readJson(join(directory, 'target/dev/owner.json'));
  if (!owner) return;
  if (expectedPid && owner.pid !== expectedPid) return;
  const controller = owner.controller || directory;
  const expected = [
    process.execPath,
    join(controller, 'scripts/dev.mjs'),
    '--no-open',
    '--restart-running',
  ].join(' ');
  let actual;
  try {
    actual = command('/bin/ps', ['-p', String(owner.pid), '-o', 'command=']);
  } catch (error) {
    if (!hasDevelopmentOwner(directory)) return;
    throw error;
  }
  const session = readJson(join(controller, 'target/dev/session.json'));
  const pin = session?.launchConnection || (expectedPid === owner.pid ? connection : undefined);
  const allowed = [expected, `${expected} --exit-with-host`];
  if (pin && /^[A-Za-z0-9_-]{1,256}$/.test(pin.targetId || ''))
    allowed.push(
      `${expected} --exit-with-host --cdp ${endpointUrl(pin.endpoint)} --target ${pin.targetId}`,
    );
  if (!allowed.includes(actual))
    throw new Error('进程不是此入口启动的后台开发会话；未结束其他进程。');
  const current = readJson(join(directory, 'target/dev/owner.json'));
  if (current?.pid !== owner.pid || current?.nonce !== owner.nonce) return;
  logLaunch(directory, `正常退出 Dev 后台 ${owner.pid}，Codex 保持运行。`);
  try {
    process.kill(owner.pid, 'SIGTERM');
  } catch (error) {
    if (error.code === 'ESRCH') return;
    throw error;
  }
  const deadline = Date.now() + 30000;
  while (Date.now() < deadline) {
    const current = readJson(join(directory, 'target/dev/owner.json'));
    if (current?.pid !== owner.pid) return;
    await delay(100);
  }
  throw new Error('开发会话仍在退出，请查看 target/dev/launcher.log；未强制结束进程。');
}

async function hostHasExited(session) {
  if (!session?.exitWithHost || !session.hostProcess) return false;
  return !sameHostProcess(session.hostProcess, await readHostProcess(session.hostProcess.pid));
}

// Hold one request lease through cleanup/start/reveal, so repeated clicks share the session.
export async function openDevelopment(
  directory,
  { timeout = 120000, interval = 100, connection, cleanupOnFailure = false } = {},
) {
  const lock = join(directory, 'target/dev/launcher-owner.json');
  const deadline = Date.now() + timeout;
  let release;
  while (!release) {
    try {
      release = claimLease(lock);
    } catch (error) {
      const owner = readJson(lock);
      if (!Number.isSafeInteger(owner?.pid) || owner.pid <= 0 || Date.now() >= deadline)
        throw error;
      try {
        process.kill(owner.pid, 0);
      } catch {
        throw error;
      }
      await delay(interval);
    }
  }
  try {
    let running = hasDevelopmentOwner(directory);
    const session = readJson(join(directory, 'target/dev/session.json'));
    if (
      running &&
      session?.supervisorPid === readJson(join(directory, 'target/dev/owner.json'))?.pid
    )
      requireNativeDesktop(session);
    if (running && (await hostHasExited(session))) {
      logLaunch(directory, '原 Codex 主进程已退出，完成旧 Dev 会话清理后重新启动。');
      await stopBackgroundDevelopment(directory);
      running = false;
    }
    const startedPid = !running
      ? await startBackgroundDevelopment(directory, { connection })
      : undefined;
    if (running) logLaunch(directory, '复用已有 Dev 会话并唤起原工作台。');
    try {
      const result = await revealDevelopment(directory, {
        timeout: running ? 20000 : timeout,
        checkStartupError: !running,
        expectedSession: running ? session : undefined,
        supervisorPid: startedPid,
        requireOwner: running,
      });
      if (connection && !result.paused) {
        const active = readJson(join(directory, 'target/dev/session.json'));
        const state = await requestRuntime(readJson(join(active.runtime, 'runtime.json')), 'state');
        if (
          state.connection.endpoint !== connection.endpoint ||
          state.connection.targetId !== connection.targetId
        )
          throw new Error('开发模式连接目标不一致。');
      }
      logLaunch(
        directory,
        result.paused ? 'Codex 集成已暂停，开发设置仍可用。' : '开发工作台已就绪。',
      );
      return result;
    } catch (error) {
      if (
        cleanupOnFailure &&
        startedPid &&
        readJson(join(directory, 'target/dev/owner.json'))?.pid === startedPid
      ) {
        try {
          await stopBackgroundDevelopment(directory, { connection, expectedPid: startedPid });
        } catch (cleanup) {
          throw new Error(`${error.message}；清理开发会话失败：${cleanup.message}`, {
            cause: error,
          });
        }
      }
      if (connection) throw error;
      // The old host may exit between the initial identity check and reveal.
      if (!running || !['HOST_EXITED', 'SESSION_ENDED'].includes(error.code)) throw error;
      await stopBackgroundDevelopment(directory);
      const pid = await startBackgroundDevelopment(directory);
      return await revealDevelopment(directory, {
        timeout,
        checkStartupError: true,
        supervisorPid: pid,
      });
    }
  } catch (error) {
    logLaunch(directory, `启动或唤起失败：${error.message}`);
    throw error;
  } finally {
    release();
  }
}

export function terminalScript(directory, node, path) {
  return `#!/bin/sh\nexport PATH=${quote(path)}\ncd ${quote(directory)} || exit 1\nexec ${quote(node)} ${quote(join(directory, 'scripts/dev-launcher.mjs'))} --run\n`;
}

export function launcherSource(launch) {
  return `use framework "AppKit"
use scripting additions
on run
  my openWorkbench()
end run
on reopen
  my openWorkbench()
end reopen
on openWorkbench()
  try
    activate
    set outcome to do shell script ${appleQuote(launch)}
  on error messageText
    activate
    display alert "Palboo Dev" message messageText buttons {"好"} default button "好"
    return
  end try
  set workbenchLocation to "ChatGPT"
  if outcome is not "host" then set workbenchLocation to "Palboo 工作台"
  try
    repeat 40 times
      if outcome is "host" then
        set targets to current application's NSRunningApplication's runningApplicationsWithBundleIdentifier:"com.openai.codex"
        if (targets's |count|()) is not 1 then error "找不到唯一的 Codex 应用，未切换到其他程序。"
        set targetApp to targets's firstObject()
      else
        set targetApp to current application's NSRunningApplication's runningApplicationWithProcessIdentifier:(outcome as integer)
      end if
      if targetApp is not missing value then exit repeat
      delay 0.05
    end repeat
    if targetApp is missing value then error "前台目标尚未可用。"
    set launcherApp to current application's NSRunningApplication's currentApplication()
    set nativeApp to current application's NSApplication's sharedApplication()
    targetApp's unhide()
    if (targetApp's isActive()) as boolean then return
    nativeApp's yieldActivationToApplication:targetApp
    set accepted to targetApp's activateFromApplication:launcherApp options:1
    if accepted then
      repeat 40 times
        if (targetApp's isActive()) as boolean then return
        delay 0.05
      end repeat
    end if
  end try
  try
    display notification ("工作台已就绪，请手动切换到 " & workbenchLocation & " 继续使用。") with title "Palboo Dev"
  end try
end openWorkbench`;
}

export function stableNodePath(execPath = process.execPath) {
  const match = execPath.match(/^(.+)\/Cellar\/(node(?:@[^/]+)?)\/[^/]+\/bin\/node$/);
  if (!match) return execPath;
  const [, prefix, formula] = match;
  const candidates =
    formula === 'node'
      ? [join(prefix, 'bin/node'), join(prefix, 'opt/node/bin/node')]
      : [join(prefix, 'opt', formula, 'bin/node')];
  try {
    const actual = realpathSync(execPath);
    return (
      candidates.find((candidate) => existsSync(candidate) && realpathSync(candidate) === actual) ||
      execPath
    );
  } catch {
    return execPath;
  }
}

async function install() {
  const destination = '/Applications/Palboo.app';
  const cli = join(destination, 'Contents/MacOS/palboo');
  const supported =
    existsSync(cli) &&
    spawnSync(cli, ['--native-desktop', 'app-mode', '--help'], { encoding: 'utf8' }).status === 0 &&
    spawnSync(
      '/usr/libexec/PlistBuddy',
      ['-c', 'Print :PalbooWindowHostVersion', join(destination, 'Contents/Info.plist')],
      { encoding: 'utf8' },
    ).stdout?.trim() === '1';
  if (!supported) command(process.execPath, [join(root, 'scripts/install.mjs')]);
  const active = hasDevelopmentOwner(root);
  const preferences = JSON.parse(command(cli, ['app-mode', 'status']));
  command(cli, [
    ...(preferences.releaseData ? ['--data-dir', preferences.releaseData] : []),
    'app-mode',
    'register',
    '--source',
    root,
    '--node',
    stableNodePath(process.execPath),
    ...(active ? ['--active'] : []),
  ]);
  const dock = repairDevelopmentDock({ unified: true, destination });
  if (dock.changed) console.log(`Dock 入口已统一；恢复副本：${dock.backup}`);
  const legacy = '/Applications/Palboo Dev.app';
  if (
    existsSync(legacy) &&
    command('/usr/libexec/PlistBuddy', [
      '-c',
      'Print :CFBundleIdentifier',
      join(legacy, 'Contents/Info.plist'),
    ]) === identifier
  ) {
    const { homedir } = await import('node:os');
    const archive = join(
      homedir(),
      'Library/Application Support/palboo-launcher/installation-backups',
    );
    mkdirSync(archive, { recursive: true, mode: 0o700 });
    renameSync(legacy, join(archive, `Palboo Dev-${Date.now()}.app`));
  }
  console.log('开发环境已登记。打开 Palboo.app，在设置 → 系统 → 通用 → 运行模式中切换。');
}

export async function revealDevelopment(
  directory,
  {
    timeout = 120000,
    interval = 350,
    checkStartupError = false,
    expectedSession,
    supervisorPid,
    requireOwner = false,
  } = {},
) {
  const deadline = Date.now() + timeout;
  let reconnected = false;
  let lastError;
  while (Date.now() < deadline) {
    const failure =
      checkStartupError && readJson(join(directory, 'target/dev/launcher-error.json'));
    // A losing concurrent launcher must not report its error to the winning session.
    let otherOwner = false;
    if (failure?.pid) {
      try {
        const owner = readJson(join(directory, 'target/dev/owner.json'));
        otherOwner = owner && owner.pid !== failure.pid && hasDevelopmentOwner(directory);
      } catch {
        // Preserve the original startup error if its owner record is unreadable.
      }
    }
    if (failure && !otherOwner)
      throw new Error(failure.message || '开发模式启动失败，请查看 target/dev/launcher.log。');
    if (requireOwner && !hasDevelopmentOwner(directory))
      throw Object.assign(new Error('原开发会话已退出'), { code: 'SESSION_ENDED' });
    const session = readJson(join(directory, 'target/dev/session.json'));
    if (supervisorPid && session?.supervisorPid !== supervisorPid) {
      await delay(interval);
      continue;
    }
    if (session?.hostProcess) expectedSession = session;
    if (await hostHasExited(expectedSession))
      throw Object.assign(new Error('原 Codex 主进程已退出'), { code: 'HOST_EXITED' });
    const data = session?.runtime || join(directory, 'target/dev/real');
    const runtime = readJson(join(data, 'runtime.json'));
    if (runtime) {
      requireNativeDesktop(runtime);
      try {
        const state = await requestRuntime(runtime, 'state');
        if (state.connection.status === 'disconnected' && !reconnected) {
          // Reuse the pinned development target; never discover a different window or restart it.
          reconnected = true;
          const config = readJson(join(data, 'config.json'), {});
          if (config.performance?.integrationEnabled === false) return { paused: true };
          await requestRuntime(runtime, 'connect', {
            endpoint: config.cdpEndpoint,
            targetId: config.targetId,
          });
        } else if (state.connection.status === 'connected') {
          const result = await requestRuntime(runtime, 'development/reveal', {});
          if (result.pid != null) {
            if (!Number.isSafeInteger(result.pid) || result.pid <= 0)
              throw new Error('开发浮窗进程记录无效');
            // A native rebuild can replace the window after the reveal response was sent.
            try {
              process.kill(result.pid, 0);
            } catch (error) {
              if (error.code !== 'ESRCH') throw error;
              throw new Error('开发浮窗进程已退出，正在重新确认工作台');
            }
          }
          return result;
        }
      } catch (error) {
        lastError = error;
      }
    }
    await delay(interval);
  }
  throw new Error(
    `开发工作台尚未就绪，请查看 target/dev/launcher.log。${lastError ? ` ${lastError.message}` : ''}`,
  );
}

function developmentSettingsSession(directory) {
  const session = readJson(join(directory, 'target/dev/session.json'));
  if (!session?.url || !session.token || !hasDevelopmentOwner(directory))
    throw new Error('开发会话尚未运行，请先打开 Palboo.app 并切换到开发模式。');
  requireNativeDesktop(session);
  const url = new URL(session.url);
  if (
    url.protocol !== 'http:' ||
    url.hostname !== '127.0.0.1' ||
    !url.port ||
    url.username ||
    url.password
  )
    throw new Error('开发设置地址无效。');
  url.hash = new URLSearchParams({ token: session.token }).toString();
  return { url, token: session.token, sourceEpoch: session.sourceEpoch };
}

export function developmentSettingsUrl(directory) {
  return developmentSettingsSession(directory).url.href;
}

export async function openDevelopmentSettings(directory) {
  const { url, token, sourceEpoch } = developmentSettingsSession(directory);
  const headers = { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' };
  if (sourceEpoch) headers['X-Palboo-Source'] = sourceEpoch;
  const response = await fetch(new URL('/api/settings/open', url), {
    method: 'POST',
    headers,
    body: '{}',
    signal: AbortSignal.timeout(23000),
  });
  const result = await response.json();
  if (!response.ok || !result.ok) throw new Error(result.message || '无法在 ChatGPT 内打开设置');
  return result;
}

async function main() {
  if (process.platform !== 'darwin') throw new Error('开发 App 入口仅适用于 macOS。');
  const mode = process.argv[2];
  if (!mode) return install();
  if (!['--open', '--run', '--stop', '--settings'].includes(mode))
    throw new Error('用法：npm run install:dev');
  if (mode === '--settings') return openDevelopmentSettings(root);
  if (mode === '--stop') {
    await stopBackgroundDevelopment(root);
    console.log('后台开发会话已退出。');
    return;
  }
  if (mode === '--run' && hasDevelopmentOwner(root)) {
    console.log('开发模式已在运行，无需重复启动。');
    return;
  }
  if (!existsSync(join(root, 'node_modules/vite/package.json')))
    throw new Error('缺少开发依赖，请在源码目录运行 npm ci。');
  if (mode === '--open') {
    const result = await openDevelopment(root);
    console.log(result.pid || 'host');
    return;
  }
  rmSync(join(root, 'target/dev/launcher-error.json'), { force: true });
  const result = spawnSync(
    process.execPath,
    [join(root, 'scripts/dev.mjs'), '--no-open', '--restart-running'],
    {
      cwd: root,
      stdio: 'inherit',
    },
  );
  if (
    (result.error || result.status !== 0) &&
    !existsSync(join(root, 'target/dev/launcher-error.json'))
  )
    writeFileSync(join(root, 'target/dev/launcher-error.json'), JSON.stringify({ failed: true }), {
      mode: 0o600,
    });
  if (result.error) throw result.error;
  process.exitCode = result.status ?? 1;
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  try {
    await main();
  } catch (error) {
    console.error(error.message);
    process.exitCode = 1;
  }
}
