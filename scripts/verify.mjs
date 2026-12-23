/* [INPUT]: Full verification graph, current worktree sources and isolated build/test processes.
 * [OUTPUT]: Per-run gate logs, progress, final status and artifact identity for the full selected gate.
 * [POS]: npm run verify. Standalone test helpers remain available from this module.
 * [PROTOCOL]: Keep scripts/AGENTS.md in sync. */
import './brand.mjs';
import { publicSourceFiles } from './source-audit.mjs';
import { digestFiles, webOutput, isolatedEnvironment } from './verify-artifacts.mjs';
import {
  runPlan,
  runCommand,
  gateEnvironment,
  verificationBudget,
  verificationPlan,
  verificationScopes,
} from './verify-schedule.mjs';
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
import { randomUUID, createHash } from 'node:crypto';
import { resolve, join } from 'node:path';
import { pathToFileURL } from 'node:url';
export { isolatedEnvironment, prepareTestBinary } from './verify-artifacts.mjs';

const root = resolve(import.meta.dirname, '..');
const reports = join(root, 'target/reports');

// Soft per-gate time budgets in seconds. Exceeding a budget prints a warning only; it never fails verification.
export const gateBudgetsSeconds = Object.freeze({
  web: 90,
  workbench: 240,
  release: 300,
  debug: 240,
  clippy: 180,
  'rust-tests': 300,
  'model-host': 180,
  'node-cpu': 90,
  node: 480,
  'node-debug': 120,
  native: 300,
  e2e: 180,
  features: 180,
  lifecycle: 180,
  format: 30,
  rustfmt: 30,
  audit: 30,
  python: 60,
  'feature-views': 180,
  model: 180,
  board: 180,
  config: 90,
  backup: 90,
  git: 90,
  library: 90,
});

export function summarizeGateTimings(steps, budgets = gateBudgetsSeconds) {
  const list = Array.isArray(steps) ? steps : [];
  let slowestGate = null;
  let totalStepDurationMs = 0;
  const budgetExceeded = [];
  const rows = list.map((step) => {
    const durationMs =
      typeof step?.durationMs === 'number' && Number.isFinite(step.durationMs)
        ? Math.max(0, step.durationMs)
        : null;
    const budgetSeconds =
      step?.id &&
      budgets &&
      typeof budgets[step.id] === 'number' &&
      Number.isFinite(budgets[step.id])
        ? budgets[step.id]
        : null;
    const seconds = durationMs === null ? null : durationMs / 1000;
    const exceeded =
      durationMs !== null && budgetSeconds !== null && durationMs > budgetSeconds * 1000;
    const overSeconds = exceeded ? seconds - budgetSeconds : 0;
    if (durationMs !== null) {
      totalStepDurationMs += durationMs;
      if (!slowestGate || durationMs > slowestGate.durationMs) {
        slowestGate = {
          id: step.id,
          name: step.name,
          durationMs,
          seconds,
          budgetSeconds,
          exceeded,
        };
      }
    }
    if (exceeded) {
      budgetExceeded.push({
        id: step.id,
        name: step.name,
        durationMs,
        seconds,
        budgetSeconds,
        overSeconds,
      });
    }
    return {
      id: step?.id ?? null,
      name: step?.name ?? '',
      durationMs,
      seconds,
      budgetSeconds,
      exceeded,
      overSeconds,
      status: step?.status ?? 'pending',
    };
  });
  return { slowestGate, budgetExceeded, totalStepDurationMs, rows };
}

export function formatStepSummary(steps, budgets = gateBudgetsSeconds, totalWallMs) {
  const { slowestGate, budgetExceeded, rows } = summarizeGateTimings(steps, budgets);
  const lines = ['### Verification timings', ''];
  if (typeof totalWallMs === 'number' && Number.isFinite(totalWallMs)) {
    lines.push(`**Total wall time:** ${(Math.max(0, totalWallMs) / 1000).toFixed(1)}s`);
  }
  if (slowestGate) {
    lines.push(
      `**Critical path (slowest gate):** \`${slowestGate.id}\` (${slowestGate.seconds.toFixed(1)}s)`,
    );
  }
  if (budgetExceeded.length) {
    const details = budgetExceeded
      .map((item) => `\`${item.id}\` (${item.seconds.toFixed(1)}s > ${item.budgetSeconds}s)`)
      .join(', ');
    lines.push(
      `> **Warning:** ${budgetExceeded.length} gate${budgetExceeded.length === 1 ? '' : 's'} exceeded soft time budget: ${details}`,
    );
  }
  lines.push(
    '',
    '| Check | Seconds | Budget | Result |',
    '| --- | ---: | ---: | --- |',
    ...rows.map((row) => {
      const secondsText = row.seconds === null ? '—' : row.seconds.toFixed(1);
      const budgetText =
        row.budgetSeconds === null
          ? '—'
          : row.exceeded
            ? `${row.budgetSeconds}s ⚠️ (+${row.overSeconds.toFixed(1)}s)`
            : `${row.budgetSeconds}s`;
      return `| ${row.name} | ${secondsText} | ${budgetText} | ${row.status} |`;
    }),
  );
  return lines.join('\n') + '\n';
}

function save(file, obj) {
  const path = join(reports, file);
  writeFileSync(path + '.next', JSON.stringify(obj, null, 2) + '\n');
  renameSync(path + '.next', path);
}
async function verify() {
  let native = 'not-run';
  let scope = 'all';
  let hasScope = false;
  for (const arg of process.argv.slice(2)) {
    if (arg === '--native') native = 'full';
    else if (arg === '--native-appearance') {
      if (native !== 'full') native = 'appearance';
    } else if (arg.startsWith('--scope=')) {
      if (hasScope) throw Error('Duplicate verification scope option');
      hasScope = true;
      scope = arg.slice('--scope='.length);
      if (!verificationScopes.includes(scope)) throw Error('Unknown verification scope: ' + scope);
    } else throw Error('Unknown verification option');
  }
  if (scope === 'linux-static' && native !== 'not-run')
    throw Error('Native verification cannot run in linux-static scope');
  const budget = verificationBudget();
  const plan = verificationPlan(native, budget, scope);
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
  const outputs = {};
  let input, validationError;
  const inputDigest = () => digestFiles(publicSourceFiles(root));
  let steps = [],
    artifact,
    passed = false;
  try {
    mkdirSync(join(reports, logs), { recursive: true });
    rmSync(join(reports, 'verify.json'), { force: true });
    try {
      input = inputDigest();
    } catch (error) {
      // Source-audit failures must not suppress unrelated executable gates.
      validationError = 'Cannot attest verification inputs: ' + error.message;
      console.error(validationError);
    }
    process.once('SIGINT', cancel);
    process.once('SIGTERM', cancel);
    steps = await runPlan(plan, {
      ...budget,
      signal: stop.signal,
      changed: (current) => {
        steps = current;
        save('verify-progress.json', { runId, startedAt, scope, budget, steps });
      },
      execute: async (gate) => {
        const log = join(logs, gate.id + '.log');
        const fd = openSync(join(reports, log), 'w');
        const base = gateEnvironment(gate, budget, env);
        base.PALBOO_TEST_WEB_DIR = join(root, 'target/web');
        if (gate.command === 'cargo') base.CARGO_TARGET_DIR = join(root, 'target');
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
          if (['web', 'debug', 'release'].includes(gate.id))
            outputs[gate.id] = JSON.parse(
              readFileSync(join(root, `target/verified-${gate.id}.json`), 'utf8'),
            );
          if (gate.id === 'release') artifact = outputs.release;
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
    passed = !!input && steps.length === plan.length && steps.every((step) => step.passed);
    if (input && input !== inputDigest()) throw Error('Verification inputs changed during the run');
    for (const [name, record] of Object.entries(outputs)) {
      const latest = JSON.parse(readFileSync(join(root, `target/verified-${name}.json`), 'utf8'));
      if (!record.generation || record.generation !== latest.generation)
        throw Error(`Verified ${name} build was replaced during the run`);
    }
    if (outputs.web && outputs.web.output !== webOutput())
      throw Error('Verified web output changed during the run');
    for (const profile of ['debug', 'release']) {
      const bin = outputs[profile];
      if (bin && createHash('sha256').update(readFileSync(bin.binary)).digest('hex') !== bin.sha256)
        throw Error(`Verified ${profile} binary changed during the run`);
    }
  } catch (error) {
    passed = false;
    validationError = error.message;
    console.error(validationError);
  } finally {
    if (!passed) process.exitCode = 1;
    try {
      const durationMs = Date.now() - startedAt;
      const { slowestGate, budgetExceeded } = summarizeGateTimings(steps, gateBudgetsSeconds);
      const report = {
        runId,
        startedAt,
        scope,
        limit: budget.limit,
        budget,
        passed,
        durationMs,
        slowestGate,
        budgetExceeded,
        steps: steps.map((s) => (s.startedAt ? { ...s, log: join(logs, s.id + '.log') } : s)),
        artifact,
        native: steps.some((s) => s.id === 'native' && s.passed) ? native : 'not-run',
        requestedNative: native,
        input,
        validationError,
      };
      save('verify.json', report);
      save(join(logs, 'report.json'), report);
      if (process.env.GITHUB_STEP_SUMMARY)
        appendFileSync(
          process.env.GITHUB_STEP_SUMMARY,
          formatStepSummary(steps, gateBudgetsSeconds, durationMs),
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
