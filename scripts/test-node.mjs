/* [INPUT]: Discovered Node test files, optional browser timing snapshot, and verified web assets. app-mode also consumes the debug CLI.
 * [OUTPUT]: All Node tests standalone, or exhaustive, disjoint resource groups (LPT-balanced browser shards) and optional timing snapshots.
 * [POS]: npm run test:node and verify scheduler. [PROTOCOL]: Keep scripts/AGENTS.md in sync. */
import { execFileSync } from 'node:child_process';
import { mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { availableParallelism, tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { isolatedEnvironment, prepareWebBuild } from './verify-artifacts.mjs';

const root = resolve(import.meta.dirname, '..');
export const browserTestTimingsPath = join(root, 'tests', 'browser-test-timings.json');

const compareNames = (a, b) => (a < b ? -1 : a > b ? 1 : 0);
const isValidWeight = (value) => typeof value === 'number' && Number.isFinite(value) && value >= 0;

function medianWeight(weights) {
  if (!weights.length) return 10.0;
  const sorted = [...weights].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 === 1 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) / 2;
}

export function readBrowserTestTimings(path = browserTestTimingsPath) {
  try {
    const parsed = JSON.parse(readFileSync(path, 'utf8'));
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed))
      throw Error(`Invalid browser test timings format in ${path}`);
    return parsed;
  } catch (error) {
    if (error.code === 'ENOENT') return null;
    throw error;
  }
}

export function selectShardFiles(files, shard, timings = null) {
  if (!shard) return [...files].sort(compareNames);
  const { index, total } = shard;
  if (!Number.isSafeInteger(index) || !Number.isSafeInteger(total) || index < 1 || index > total)
    throw Error(`Invalid shard specification: ${index}/${total} (expected 1 <= i <= n)`);
  const validTimings =
    timings && typeof timings === 'object' && !Array.isArray(timings) ? timings : null;
  const knownWeights = validTimings ? Object.values(validTimings).filter(isValidWeight) : [];
  const defaultWeight = medianWeight(knownWeights);
  const weighted = files
    .map((file) => ({
      file,
      weight:
        validTimings && Object.hasOwn(validTimings, file) && isValidWeight(validTimings[file])
          ? validTimings[file]
          : defaultWeight,
    }))
    .sort((a, b) => b.weight - a.weight || compareNames(a.file, b.file));
  const loads = Array(total).fill(0);
  const buckets = Array.from({ length: total }, () => []);
  for (const { file, weight } of weighted) {
    let best = 0;
    for (let i = 1; i < total; i++) {
      if (loads[i] < loads[best]) best = i;
    }
    buckets[best].push(file);
    loads[best] += weight;
  }
  return buckets[index - 1].sort(compareNames);
}

// Only audited files can run without the browser budget or real web output. Unknown files
// stay in the browser group until their imports, subprocesses and fixture paths are checked.
const cpuFiles = new Set(
  [
    'app-mode-environment',
    'brand',
    'bridge-requests',
    'ci-timings',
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

function parseShardSpec(shardSpec) {
  const match = /^([1-9]\d*)\/([1-9]\d*)$/.exec(shardSpec);
  if (!match)
    throw Error(`Invalid --shard value: ${shardSpec} (expected <i>/<n> with 1 <= i <= n)`);
  const index = Number(match[1]);
  const total = Number(match[2]);
  if (!Number.isSafeInteger(index) || !Number.isSafeInteger(total) || index < 1 || index > total)
    throw Error(`Invalid --shard value: ${shardSpec} (expected 1 <= i <= n)`);
  return { index, total };
}

function writeSortedTimings(outputPath, rawDurationsMs) {
  const sorted = {};
  for (const file of Object.keys(rawDurationsMs).sort(compareNames)) {
    const ms = rawDurationsMs[file];
    if (!isValidWeight(ms)) continue;
    sorted[file] = Math.round(ms / 100) / 10;
  }
  writeFileSync(outputPath, JSON.stringify(sorted, null, 2) + '\n');
}

function runWithTimings({ files, workers, args, env }) {
  const scratch = mkdtempSync(join(tmpdir(), 'palboo-test-timings-'));
  const reporterFile = join(scratch, 'timings-reporter.mjs');
  const rawOutputFile = join(scratch, 'raw-timings.json');
  writeFileSync(
    reporterFile,
    `import { writeFileSync } from 'node:fs';
import { basename, resolve } from 'node:path';
export default async function* timingsReporter(source) {
  const durations = {};
  for await (const event of source) {
    if (
      event.type !== 'test:complete' &&
      event.type !== 'test:pass' &&
      event.type !== 'test:fail'
    )
      continue;
    const data = event.data;
    if (
      data?.nesting === 0 &&
      data.file &&
      data.name &&
      resolve(data.name) === resolve(data.file) &&
      typeof data.details?.duration_ms === 'number'
    ) {
      durations[basename(data.file)] = data.details.duration_ms;
    }
  }
  writeFileSync(${JSON.stringify(rawOutputFile)}, JSON.stringify(durations));
}
`,
  );
  try {
    execFileSync(
      process.execPath,
      [
        '--experimental-strip-types',
        '--test',
        `--test-concurrency=${workers}`,
        '--test-reporter=spec',
        '--test-reporter-destination=stdout',
        `--test-reporter=${pathToFileURL(reporterFile).href}`,
        '--test-reporter-destination=/dev/null',
        ...args,
        ...files.map((f) => 'tests/' + f),
      ],
      {
        cwd: root,
        env,
        stdio: 'inherit',
      },
    );
    const rawDurations = JSON.parse(readFileSync(rawOutputFile, 'utf8'));
    writeSortedTimings(browserTestTimingsPath, rawDurations);
  } finally {
    rmSync(scratch, { recursive: true, force: true });
  }
}

function main() {
  const rawArgs = process.argv.slice(2);
  let shardSpec = null;
  let writeTimings = false;
  const args = [];
  for (const arg of rawArgs) {
    if (arg.startsWith('--shard=')) {
      if (shardSpec !== null) throw Error('Duplicate --shard option');
      shardSpec = arg.slice('--shard='.length);
    } else if (arg === '--write-timings') {
      writeTimings = true;
    } else {
      args.push(arg);
    }
  }
  const shard = shardSpec !== null ? parseShardSpec(shardSpec) : null;
  const groups = ['--web-tests', '--browser-tests', '--cpu-tests', '--debug-tests'];
  const group = groups.includes(args[0]) ? args.shift() : null;
  if (writeTimings && shard) throw Error('--write-timings cannot be combined with --shard');
  if (writeTimings && group !== '--browser-tests')
    throw Error('--write-timings requires --browser-tests');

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
    .sort(compareNames);
  const timings = shard ? readBrowserTestTimings() : null;
  const files = shard ? selectShardFiles(allFiles, shard, timings) : allFiles;
  if (!files.length)
    throw Error(shard ? `Empty shard ${shardSpec}` : 'No matching Node test files');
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
  if (writeTimings) {
    runWithTimings({ files, workers, args, env });
    return;
  }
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
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) main();
