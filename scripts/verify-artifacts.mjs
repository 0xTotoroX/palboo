/* [INPUT]: Worktree sources, installed toolchains and built web assets.
 * [OUTPUT]: Verified web bytes and profile-specific native binaries shared across acceptance workers.
 * [POS]: Shared packaged-web receipt for Dev and verify; synchronous binary prerequisite for tests and distribution.
 * [PROTOCOL]: Keep scripts/AGENTS.md in sync. */
import './brand.mjs';
import { claimLease } from './dev-sources.mjs';
import { distributionEnvironment } from './artifact-audit.mjs';
import { execFileSync } from 'node:child_process';
import {
  readFileSync,
  writeFileSync,
  readdirSync,
  existsSync,
  renameSync,
  statSync,
} from 'node:fs';
import { createHash, randomUUID } from 'node:crypto';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { setTimeout as delay } from 'node:timers/promises';

const root = resolve(import.meta.dirname, '..');
const hash = (bytes) => createHash('sha256').update(bytes).digest('hex');
// 隔离活动 Dev/运行期会话注入的环境，避免测试误认开发态或写入真实启动进度文件。
export function isolatedEnvironment(base = process.env) {
  const env = { ...base };
  for (const key of [
    'PALBOO_DEV_ASSETS',
    'CODEX_BUDDY_DEV_ASSETS',
    'PALBOO_DEV_SETTINGS',
    'CODEX_BUDDY_DEV_SETTINGS',
    'PALBOO_DEV_CODEX_HOST_OWNER',
    'PALBOO_HOME',
    'CODEX_BUDDY_HOME',
    'PALBOO_LAUNCHER_HOME',
    'CODEX_BUDDY_LAUNCHER_HOME',
    'PALBOO_STARTUP_LAUNCHER_PID',
    'CODEX_BUDDY_STARTUP_LAUNCHER_PID',
    'PALBOO_STARTUP_PROGRESS',
    'CODEX_BUDDY_STARTUP_PROGRESS',
    'PALBOO_START_DISCONNECTED',
  ])
    delete env[key];
  return env;
}

function run(program, args, env = isolatedEnvironment()) {
  execFileSync(program, args, { cwd: root, env, timeout: 15 * 60_000, stdio: 'inherit' });
}
function files(dir) {
  return readdirSync(join(root, dir), { recursive: true, withFileTypes: true })
    .filter((f) => f.isFile() && f.name !== '.DS_Store')
    .map((f) => join(f.parentPath, f.name).slice(root.length + 1));
}
export function digestFiles(paths) {
  const digest = createHash('sha256');
  for (const path of paths.sort()) {
    const bytes = readFileSync(join(root, path));
    digest.update(JSON.stringify([path, bytes.length])).update(bytes);
  }
  return digest.digest('hex');
}
function webSource(env = process.env) {
  return hash(
    JSON.stringify([
      process.version,
      env.NODE_ENV || 'production',
      Object.entries(env)
        .filter(([key]) => key.startsWith('VITE_'))
        .sort(),
    ]) +
      digestFiles([
        // Tailwind scans the settings directory for class names, including documentation.
        ...files('ui').filter((path) => path.startsWith('ui/settings/') || !path.endsWith('.md')),
        'package.json',
        'package-lock.json',
        'tsconfig.json',
        'scripts/third-party-notices.mjs',
        'scripts/license-texts.json',
        'scripts/verify-artifacts.mjs',
      ]),
  );
}
function readRecord(path) {
  try {
    return JSON.parse(readFileSync(path, 'utf8'));
  } catch (error) {
    if (error.code !== 'ENOENT' && !(error instanceof SyntaxError)) throw error;
    return null;
  }
}
function publish(path, value) {
  const temporary = path + '.' + process.pid + '.next';
  writeFileSync(temporary, JSON.stringify(value, null, 2) + '\n');
  renameSync(temporary, path);
}
export function webOutput() {
  const entries = ['index', 'board', 'feature', 'reader'];
  for (const entry of entries) {
    const file = statSync(join(root, 'target/web', entry + '.html'), { throwIfNoEntry: false });
    if (!file?.isFile() || !file.size) return null;
  }
  return digestFiles(files('target/web'));
}
// The lock lives outside Cargo's watched target/web. Validate its worktree before stale recovery.
const webLock = join(root, 'target/web-build.lock');
function validateWebOwner(owner) {
  if (
    owner.kind !== 'web-build' ||
    owner.worktree !== root ||
    owner.root !== undefined ||
    !/^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/i.test(owner.nonce)
  )
    throw Error(`无法确认网页构建记录的归属，保留锁：${webLock}`);
}
function packagedWebBuild(checkedSource, env) {
  let release;
  try {
    release = claimLease(webLock, { kind: 'web-build', worktree: root }, validateWebOwner);
  } catch (error) {
    if (error.code === 'EBUSY' && error.ownerPid) return { ownerPid: error.ownerPid };
    throw error;
  }
  try {
    const path = join(root, 'target/verified-web.json');
    const source = webSource(env);
    if (checkedSource && source !== checkedSource) throw Error('网页检查期间源码发生变化');
    const saved = readRecord(path);
    if (
      saved?.generation &&
      saved.source === source &&
      saved.output &&
      webOutput() === saved.output
    ) {
      release();
      return { record: saved };
    }
    return {
      release,
      publish() {
        const output = webOutput();
        if (!output) throw Error('网页构建缺少完整入口');
        if (webSource(env) !== source) {
          throw Object.assign(new Error('网页源码在构建中变化，等待下一次更新'), {
            code: 'PALBOO_BUILD_INPUT_CHANGED',
          });
        }
        const record = { source, output, generation: randomUUID() };
        publish(path, record);
        return record;
      },
    };
  } catch (error) {
    release();
    throw error;
  }
}
export async function prepareDevWebBuild(buildAssets, signal, env) {
  signal?.throwIfAborted();
  let build = packagedWebBuild(undefined, env);
  while (build.ownerPid) {
    await delay(200, undefined, { signal });
    build = packagedWebBuild(undefined, env);
  }
  if (build.record) return;
  try {
    await buildAssets();
    signal?.throwIfAborted();
    build.publish();
  } finally {
    build.release();
  }
}
export function prepareWebBuild({ checkTypes = false } = {}) {
  const checkedSource = checkTypes && webSource();
  if (checkTypes) run('npm', ['run', 'typecheck']);
  let build = packagedWebBuild(checkedSource);
  while (build.ownerPid) {
    if (build.ownerPid === process.pid) throw Error('不能同步等待本进程的异步网页构建');
    // The verification API is synchronous. Its other owner is a separate process.
    Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 200);
    build = packagedWebBuild(checkedSource);
  }
  if (build.record) return build.record;
  try {
    const skipTypecheck = !checkTypes && process.env.PALBOO_SKIP_WEB_TYPECHECK === '1';
    run('npm', ['run', checkTypes || skipTypecheck ? 'build:web:assets' : 'build:web']);
    return build.publish();
  } finally {
    build.release();
  }
}
function nativeSource(profile, env, web) {
  const paths = [
    'Cargo.toml',
    'Cargo.lock',
    'build.rs',
    'scripts/build-panel.mjs',
    'scripts/artifact-audit.mjs',
    ...files('src'),
    ...files('.cargo'),
  ];
  const flags = [
    'RUSTFLAGS',
    'CARGO_ENCODED_RUSTFLAGS',
    'CARGO_BUILD_TARGET',
    'MACOSX_DEPLOYMENT_TARGET',
  ].map((k) => env[k] || '');
  // Cargo uses the dev profile for the debug binary and release for the shipped binary.
  const profilePrefix = profile === 'debug' ? 'CARGO_PROFILE_DEV_' : 'CARGO_PROFILE_RELEASE_';
  const overrides = Object.entries(env)
    .filter(([key]) => key.startsWith(profilePrefix))
    .sort();
  return hash(
    JSON.stringify([
      web.source,
      web.output,
      execFileSync('rustc', ['-Vv'], { env, encoding: 'utf8' }),
      flags,
      overrides,
      digestFiles(paths.filter((p) => !p.endsWith('.md'))),
    ]),
  );
}
export function prepareTestBinary(profile) {
  const explicit = process.env.PALBOO_TEST_BINARY;
  if (!profile && explicit) {
    const match = ['debug', 'release'].find(
      (p) => resolve(explicit) === join(root, 'target', p, 'palboo'),
    );
    if (!match)
      throw new Error(
        'PALBOO_TEST_BINARY 请指向本仓库 target/debug 或 target/release 的程序，以核验源码一致性。',
      );
    profile = match;
  }
  profile ||= 'debug';
  if (!['debug', 'release'].includes(profile)) throw Error('Unknown verification profile');
  const binary = join(root, 'target', profile, 'palboo');
  const manifestPath = join(root, 'target', `verified-${profile}.json`);
  const env =
    profile === 'release'
      ? distributionEnvironment(root, isolatedEnvironment())
      : isolatedEnvironment();

  // The manifest describes this worktree's native target, even if called from another Cargo build.
  env.CARGO_TARGET_DIR = join(root, 'target');
  if (env.CARGO_BUILD_TARGET) {
    const host = execFileSync('rustc', ['-vV'], { env, encoding: 'utf8' }).match(
      /^host: (.+)$/m,
    )?.[1];
    if (env.CARGO_BUILD_TARGET !== host) throw Error('Verification requires a native Cargo target');
    delete env.CARGO_BUILD_TARGET;
  }
  const web = prepareWebBuild();
  const source = nativeSource(profile, env, web);
  let previous = readRecord(manifestPath);
  if (
    !existsSync(binary) ||
    previous?.source !== source ||
    previous.sha256 !== hash(readFileSync(binary))
  ) {
    run('cargo', ['build', '--locked', ...(profile === 'release' ? ['--release'] : [])], env);
    if (
      nativeSource(profile, env, web) !== source ||
      web.source !== webSource() ||
      web.output !== webOutput()
    )
      throw Error('构建期间输入发生变化，请重新运行验证。');
    previous = {
      binary,
      generation: randomUUID(),
      source,
      sha256: hash(readFileSync(binary)),
      version: execFileSync(binary, ['--version'], { encoding: 'utf8' }).trim(),
    };
    publish(manifestPath, previous);
  } else if (previous.binary !== binary) {
    previous = { ...previous, binary };
    publish(manifestPath, previous);
  }
  return previous;
}
if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  const [operation] = process.argv.slice(2);
  if (operation === 'web') prepareWebBuild({ checkTypes: true });
  else if (['debug', 'release'].includes(operation)) prepareTestBinary(operation);
  else throw Error('Unknown verification build operation');
}
