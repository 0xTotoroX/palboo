/* [INPUT]: Full verification graph, current worktree sources and isolated build/test processes.
 * [OUTPUT]: Per-run gate logs, progress, final status and artifact identity for the full selected gate.
 * [POS]: npm run verify. Standalone test helpers remain available from this module.
 * [PROTOCOL]: Keep scripts/AGENTS.md in sync. */
import './brand.mjs';
import { isolatedEnvironment } from './verify-artifacts.mjs';
import { runPlan, runCommand, verificationPlan } from './verify-schedule.mjs';
import { claimLease } from './dev-sources.mjs';
import {
  mkdirSync,
  readFileSync,
  writeFileSync,
  appendFileSync,
  renameSync,
  rmSync,
  openSync,
  closeSync,
} from 'node:fs';
import { availableParallelism } from 'node:os';
import { randomUUID } from 'node:crypto';
import { resolve, join } from 'node:path';
import { pathToFileURL } from 'node:url';
export { isolatedEnvironment, prepareTestBinary } from './verify-artifacts.mjs';

const root = resolve(import.meta.dirname, '..');
const reports = join(root, 'target/reports');
function save(file, obj) {
  const path = join(reports, file);
  writeFileSync(path + '.next', JSON.stringify(obj, null, 2) + '\n');
  renameSync(path + '.next', path);
}
async function verify() {
  const native = process.argv.includes('--native')
    ? 'full'
    : process.argv.includes('--native-appearance')
      ? 'appearance'
      : 'not-run';
  const plan = verificationPlan(native);
  const limit = Math.min(4, Math.max(1, Math.floor(availableParallelism() / 2)));
  const runId = randomUUID();
  const logs = join('verify', runId);
  const release = claimLease(join(reports, 'verify.lock'));
  const stop = new AbortController();
  const cancel = () => stop.abort();
  const env = isolatedEnvironment();
  // Whole-gate runs must never inherit a single-workbench-case selection or an external report.
  delete env.WORKBENCH_CASE;
  delete env.PALBOO_MODEL_REPORT;
  delete env.PALBOO_TEST_BINARY;
  const startedAt = Date.now();
  let steps = [],
    artifact,
    passed = false;
  try {
    mkdirSync(join(reports, logs), { recursive: true });
    rmSync(join(reports, 'verify.json'), { force: true });
    process.once('SIGINT', cancel);
    process.once('SIGTERM', cancel);
    steps = await runPlan(plan, {
      limit,
      signal: stop.signal,
      changed: (current) => {
        steps = current;
        save('verify-progress.json', { runId, startedAt, steps });
      },
      execute: async (gate) => {
        const log = join(logs, gate.id + '.log');
        const fd = openSync(join(reports, log), 'w');
        const base = { ...env, PALBOO_TEST_WEB_DIR: join(root, 'target/web') };
        if (gate.needs?.includes('release'))
          base.PALBOO_TEST_BINARY = join(root, 'target/release/palboo');
        console.log(`RUN ${gate.id} → target/reports/${log}`);
        try {
          const result = await runCommand(gate, {
            cwd: root,
            env: base,
            stdio: ['ignore', fd, fd],
            signal: stop.signal,
          });
          if (gate.id === 'release')
            artifact = JSON.parse(readFileSync(join(root, 'target/verified-release.json'), 'utf8'));
          console.log(`PASS ${gate.id}`);
          return { ...result, log };
        } catch (error) {
          console.error(`FAIL ${gate.id}: ${error.message} → target/reports/${log}`);
          throw error;
        } finally {
          closeSync(fd);
        }
      },
    });
    passed = steps.length === plan.length && steps.every((step) => step.passed);
    if (!passed) process.exitCode = 1;
  } finally {
    try {
      const report = {
        runId,
        startedAt,
        limit,
        passed,
        durationMs: Date.now() - startedAt,
        steps: steps.map((s) => (s.startedAt ? { ...s, log: join(logs, s.id + '.log') } : s)),
        artifact,
        native: steps.some((s) => s.id === 'native' && s.passed) ? native : 'not-run',
        requestedNative: native,
      };
      save('verify.json', report);
      save(join(logs, 'report.json'), report);
      if (process.env.GITHUB_STEP_SUMMARY)
        appendFileSync(
          process.env.GITHUB_STEP_SUMMARY,
          '### Verification timings\n\n| Check | Seconds | Result |\n| --- | ---: | --- |\n' +
            steps
              .map(
                (s) =>
                  `| ${s.name} | ${s.durationMs === undefined ? '—' : (s.durationMs / 1000).toFixed(1)} | ${s.status} |`,
              )
              .join('\n') +
            '\n',
        );
    } finally {
      process.removeListener('SIGTERM', cancel);
      process.removeListener('SIGINT', cancel);
      release();
    }
  }
}
if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href)
  await verify();
