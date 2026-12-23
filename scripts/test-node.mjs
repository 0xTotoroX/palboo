/* [INPUT]: Discovered Node test files and verified web assets. app-mode also consumes the debug CLI.
 * [OUTPUT]: All Node tests standalone, or exhaustive, disjoint resource groups for full verification.
 * [POS]: npm run test:node and verify scheduler. [PROTOCOL]: Keep scripts/AGENTS.md in sync. */
import { execFileSync } from 'node:child_process';
import { readdirSync } from 'node:fs';
import { availableParallelism } from 'node:os';
import { join, resolve } from 'node:path';
import { isolatedEnvironment, prepareWebBuild } from './verify-artifacts.mjs';

const root = resolve(import.meta.dirname, '..');
const rawArgs = process.argv.slice(2);
let shardSpec = null;
const args = [];
for (const arg of rawArgs) {
  if (arg.startsWith('--shard=')) {
    if (shardSpec !== null) throw Error('Duplicate --shard option');
    shardSpec = arg.slice('--shard='.length);
  } else {
    args.push(arg);
  }
}
let shard = null;
if (shardSpec !== null) {
  const match = /^([1-9]\d*)\/([1-9]\d*)$/.exec(shardSpec);
  if (!match)
    throw Error(`Invalid --shard value: ${shardSpec} (expected <i>/<n> with 1 <= i <= n)`);
  const index = Number(match[1]);
  const total = Number(match[2]);
  if (!Number.isSafeInteger(index) || !Number.isSafeInteger(total) || index < 1 || index > total)
    throw Error(`Invalid --shard value: ${shardSpec} (expected 1 <= i <= n)`);
  shard = { index, total };
}
// Only audited files can run without the browser budget or real web output. Unknown files
// stay in the browser group until their imports, subprocesses and fixture paths are checked.
const cpuFiles = new Set(
  [
    'app-mode-environment',
    'brand',
    'bridge-requests',
    'desktop-size',
    'dev-dock',
    'dev-host',
    'dev-launcher',
    'dev-native',
    'dev-panel',
    'dev-proxy',
    'dev-sources',
    'dev-web',
    'distribution',
    'i18n',
    'install-archive',
    'local-signing',
    'local-work',
    'native-backdrop',
    'panel-modules',
    'popout-preferences',
    'quick-prompts-runtime',
    'release',
    'source-audit',
    'startup-progress',
    'task-progress',
    'verify-build',
    'workbench-layout',
  ].map((name) => name + '.test.mjs'),
);
const groups = ['--web-tests', '--browser-tests', '--cpu-tests', '--debug-tests'];
const group = groups.includes(args[0]) ? args.shift() : null;
const allFiles = readdirSync(join(root, 'tests'))
  .filter((name) => {
    if (!name.endsWith('.test.mjs')) return false;
    const owner = ['app-mode.test.mjs', 'reminders-sync.test.mjs'].includes(name)
      ? '--debug-tests'
      : cpuFiles.has(name)
        ? '--cpu-tests'
        : '--browser-tests';
    return !group || owner === group || (group === '--web-tests' && owner !== '--debug-tests');
  })
  .sort();
const files = shard
  ? allFiles.filter((_, index) => index % shard.total === shard.index - 1)
  : allFiles;
if (!files.length) throw Error(shard ? `Empty shard ${shardSpec}` : 'No matching Node test files');
const workers = Number(process.env.PALBOO_NODE_WORKERS ?? Math.min(4, availableParallelism()));
if (!Number.isInteger(workers) || workers < 1 || workers > 4)
  throw Error('PALBOO_NODE_WORKERS must be an integer from 1 to 4');
// Node silently skips a nested --test run when the parent test runner marker leaks.
const env = isolatedEnvironment();
if (group === '--cpu-tests') {
  delete env.PALBOO_TEST_WEB_DIR;
} else {
  prepareWebBuild();
  env.PALBOO_TEST_WEB_DIR = join(root, 'target/web');
}
delete env.NODE_TEST_CONTEXT;
execFileSync(
  process.execPath,
  [
    '--experimental-strip-types',
    '--test',
    `--test-concurrency=${workers}`,
    ...args,
    ...files.map((f) => 'tests/' + f),
  ],
  {
    cwd: root,
    env,
    stdio: 'inherit',
  },
);
