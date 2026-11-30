/* [INPUT]: Worktree sources, installed toolchains and built web assets.
 * [OUTPUT]: Verified web bytes and debug/release binaries shared across acceptance workers.
 * [POS]: Synchronous prerequisite for standalone tests, packaging and verify build workers.
 * [PROTOCOL]: Keep scripts/AGENTS.md in sync. */
import './brand.mjs';
import { distributionEnvironment } from './artifact-audit.mjs';
import { execFileSync } from 'node:child_process';
import { readFileSync, writeFileSync, readdirSync, existsSync, renameSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';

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
function digestFiles(paths) {
  const digest = createHash('sha256');
  for (const path of paths.sort()) {
    const bytes = readFileSync(join(root, path));
    digest.update(JSON.stringify([path, bytes.length])).update(bytes);
  }
  return digest.digest('hex');
}
function webSource() {
  return hash(
    process.version +
      digestFiles([
        ...files('ui').filter((path) => !path.endsWith('.md')),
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
function webOutput() {
  const entries = ['index', 'board', 'feature', 'reader'];
  if (entries.some((entry) => !existsSync(join(root, 'target/web', entry + '.html')))) return null;
  return digestFiles(files('target/web'));
}
export function prepareWebBuild({ checkTypes = false } = {}) {
  const path = join(root, 'target/verified-web.json'),
    before = webSource();
  const previous = readRecord(path);
  if (checkTypes) run('npm', ['run', 'typecheck']);
  if (previous?.source === before && previous.output && webOutput() === previous.output) {
    if (checkTypes && webSource() !== before) throw Error('网页检查期间源码发生变化');
    return previous;
  }
  run('npm', ['run', checkTypes ? 'build:web:assets' : 'build:web']);
  const output = webOutput();
  if (!output) throw Error('网页构建缺少完整入口');
  if (webSource() !== before) throw Error('网页构建期间源码发生变化');
  const record = { source: before, output };
  publish(path, record);
  return record;
}
function nativeSource(env, web) {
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
  return hash(
    JSON.stringify([
      web,
      execFileSync('rustc', ['-Vv'], { env, encoding: 'utf8' }),
      flags,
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
  const binary = join(root, 'target', profile, 'palboo');
  const manifestPath = join(root, 'target', `verified-${profile}.json`);
  const env =
    profile === 'release'
      ? distributionEnvironment(root, isolatedEnvironment())
      : isolatedEnvironment();

  const web = prepareWebBuild();
  const source = nativeSource(env, web);
  let previous = readRecord(manifestPath);
  if (
    !existsSync(binary) ||
    previous?.source !== source ||
    previous.sha256 !== hash(readFileSync(binary))
  ) {
    run('cargo', ['build', '--locked', ...(profile === 'release' ? ['--release'] : [])], env);
    if (
      nativeSource(env, web) !== source ||
      web.source !== webSource() ||
      web.output !== webOutput()
    )
      throw Error('构建期间输入发生变化，请重新运行验证。');
    previous = {
      binary,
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
  const [operation, ...extra] = process.argv.slice(2);
  if (operation === 'node-tests') {
    prepareWebBuild();
    const cases = readdirSync(join(root, 'tests'))
      .filter((f) => f.endsWith('.test.mjs'))
      .sort();
    if (!cases.length) throw Error('没有找到 Node 测试');
    run(
      process.execPath,
      ['--test', '--test-concurrency=4', ...extra, ...cases.map((f) => 'tests/' + f)],
      { ...isolatedEnvironment(), PALBOO_TEST_WEB_DIR: join(root, 'target/web') },
    );
  } else if (operation === 'web') prepareWebBuild({ checkTypes: true });
  else if (['debug', 'release'].includes(operation)) prepareTestBinary(operation);
  else throw Error('Unknown verification build operation');
}
