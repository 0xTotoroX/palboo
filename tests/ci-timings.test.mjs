/* [INPUT]: Synthetic GitHub Actions run/history fixtures and verify gate step arrays.
 * [OUTPUT]: Pure-CPU assertions for analyzeRun, summarizeHistory, buildPerfettoTrace, and verify soft budgets.
 * [POS]: Offline unit tests for CI observability helpers.
 * [PROTOCOL]: Keep tests/AGENTS.md in sync. */
import test from 'node:test';
import assert from 'node:assert/strict';
import {
  analyzeRun,
  buildPerfettoTrace,
  isSetupStep,
  summarizeHistory,
} from '../scripts/ci-timings.mjs';
import { formatStepSummary, gateBudgetsSeconds, summarizeGateTimings } from '../scripts/verify.mjs';

function makeSampleRun() {
  return {
    databaseId: 101,
    workflowName: 'CI / CD',
    displayTitle: 'Sample CI run',
    headBranch: 'main',
    headSha: 'abc123',
    status: 'completed',
    conclusion: 'success',
    createdAt: '2026-12-23T10:00:00Z',
    updatedAt: '2026-12-23T10:06:00Z',
    jobs: [
      {
        databaseId: 1,
        name: 'Check publication contracts',
        status: 'completed',
        conclusion: 'success',
        startedAt: '2026-12-23T10:00:10Z',
        completedAt: '2026-12-23T10:00:30Z',
        steps: [
          {
            number: 1,
            name: 'Set up job',
            conclusion: 'success',
            startedAt: '2026-12-23T10:00:10Z',
            completedAt: '2026-12-23T10:00:12Z',
          },
          {
            number: 2,
            name: 'Run actions/checkout@v7',
            conclusion: 'success',
            startedAt: '2026-12-23T10:00:12Z',
            completedAt: '2026-12-23T10:00:15Z',
          },
          {
            number: 3,
            name: 'Run actions/setup-node@v7',
            conclusion: 'success',
            startedAt: '2026-12-23T10:00:15Z',
            completedAt: '2026-12-23T10:00:20Z',
          },
          {
            number: 4,
            name: 'Check publication and recovery contracts',
            conclusion: 'success',
            startedAt: '2026-12-23T10:00:20Z',
            completedAt: '2026-12-23T10:00:28Z',
          },
          {
            number: 5,
            name: 'Post Run actions/checkout@v7',
            conclusion: 'success',
            startedAt: '2026-12-23T10:00:28Z',
            completedAt: '2026-12-23T10:00:30Z',
          },
        ],
      },
      {
        databaseId: 2,
        name: 'Check browser node tests (1/3)',
        status: 'completed',
        conclusion: 'success',
        startedAt: '2026-12-23T10:00:40Z',
        completedAt: '2026-12-23T10:02:40Z',
        steps: [
          {
            number: 1,
            name: 'Set up job',
            conclusion: 'success',
            startedAt: '2026-12-23T10:00:40Z',
            completedAt: '2026-12-23T10:00:42Z',
          },
          {
            number: 2,
            name: 'Install dependencies',
            conclusion: 'success',
            startedAt: '2026-12-23T10:00:42Z',
            completedAt: '2026-12-23T10:00:50Z',
          },
          {
            number: 3,
            name: 'Cache browser',
            conclusion: 'success',
            startedAt: '2026-12-23T10:00:50Z',
            completedAt: '2026-12-23T10:00:55Z',
          },
          {
            number: 4,
            name: 'Install browser',
            conclusion: 'success',
            startedAt: '2026-12-23T10:00:55Z',
            completedAt: '2026-12-23T10:01:10Z',
          },
          {
            number: 5,
            name: 'Check browser node tests',
            conclusion: 'success',
            startedAt: '2026-12-23T10:01:10Z',
            completedAt: '2026-12-23T10:02:38Z',
          },
          {
            number: 6,
            name: 'Post Cache browser',
            conclusion: 'success',
            startedAt: '2026-12-23T10:02:38Z',
            completedAt: '2026-12-23T10:02:40Z',
          },
        ],
      },
      {
        databaseId: 3,
        name: 'Build and check App',
        status: 'completed',
        conclusion: 'success',
        startedAt: '2026-12-23T10:01:30Z',
        completedAt: '2026-12-23T10:06:00Z',
        steps: [
          {
            number: 1,
            name: 'Run dtolnay/rust-toolchain@stable',
            conclusion: 'success',
            startedAt: '2026-12-23T10:01:30Z',
            completedAt: '2026-12-23T10:01:40Z',
          },
          {
            number: 2,
            name: 'Restore Cargo cache',
            conclusion: 'success',
            startedAt: '2026-12-23T10:01:40Z',
            completedAt: '2026-12-23T10:02:00Z',
          },
          {
            number: 3,
            name: 'Verify',
            conclusion: 'success',
            startedAt: '2026-12-23T10:02:00Z',
            completedAt: '2026-12-23T10:05:30Z',
          },
          {
            number: 4,
            name: 'Save Cargo cache',
            conclusion: 'success',
            startedAt: '2026-12-23T10:05:30Z',
            completedAt: '2026-12-23T10:06:00Z',
          },
        ],
      },
      {
        databaseId: 4,
        name: 'Publish new version',
        status: 'completed',
        conclusion: 'skipped',
        startedAt: '2026-12-23T10:06:05Z',
        completedAt: '2026-12-23T10:06:05Z',
        steps: [],
      },
    ],
  };
}

test('isSetupStep separates setup from post-job cleanup and cache saving', () => {
  assert.equal(isSetupStep('Set up job'), true);
  assert.equal(isSetupStep('Run actions/checkout@v7'), true);
  assert.equal(isSetupStep('Run actions/setup-node@v7'), true);
  assert.equal(isSetupStep('Run dtolnay/rust-toolchain@stable'), true);
  assert.equal(isSetupStep('Restore Cargo cache'), true);
  assert.equal(isSetupStep('Install dependencies'), true);
  assert.equal(isSetupStep('Install browser dependencies'), true);
  assert.equal(isSetupStep('Install browser'), true);
  assert.equal(isSetupStep('Post Cache browser'), false);
  assert.equal(isSetupStep('Post Run actions/checkout@v7'), false);
  assert.equal(isSetupStep('Save Cargo cache'), false);
  assert.equal(isSetupStep('Complete job'), false);
  assert.equal(isSetupStep('Verify'), false);
});

test('analyzeRun computes wall time, queue/setup/execution breakdown, and critical path', () => {
  const analysis = analyzeRun(makeSampleRun());
  // Skipped Publish job (10:06:05Z) does not extend wall time past last active check (10:06:00Z).
  assert.equal(analysis.totalWallMs, 360_000);

  const prepare = analysis.jobs.find((job) => job.name === 'Check publication contracts');
  assert.equal(prepare.queueMs, 10_000);
  assert.equal(prepare.sinceRunCreatedMs, 10_000);
  assert.equal(prepare.setupMs, 10_000); // 2 + 3 + 5
  assert.equal(prepare.executionMs, 10_000); // 8 + 2 post
  assert.equal(prepare.durationMs, 20_000);

  const shard = analysis.jobs.find((job) => job.name === 'Check browser node tests (1/3)');
  assert.deepEqual(shard.dependencies, ['Check publication contracts']);
  assert.equal(shard.queueMs, 10_000); // 10:00:40 - 10:00:30
  assert.equal(shard.sinceRunCreatedMs, 40_000);
  assert.equal(shard.setupMs, 30_000); // 2 + 8 + 5 + 15
  assert.equal(shard.executionMs, 90_000); // 88 + 2 post

  const build = analysis.jobs.find((job) => job.name === 'Build and check App');
  assert.equal(build.queueMs, 60_000); // 10:01:30 - 10:00:30 (prepare completed)
  assert.equal(build.setupMs, 30_000); // 10 + 20
  assert.equal(build.executionMs, 240_000); // 210 + 30 save cache

  assert.deepEqual(
    analysis.criticalPath.jobs.map((job) => job.name),
    ['Check publication contracts', 'Build and check App'],
  );
  assert.equal(analysis.criticalPath.totalMs, 360_000);
});

test('analyzeRun falls back to run.createdAt when dependencies are omitted', () => {
  const analysis = analyzeRun(makeSampleRun(), { dependencies: {} });
  const build = analysis.jobs.find((job) => job.name === 'Build and check App');
  assert.equal(build.queueMs, 90_000);
  assert.deepEqual(
    analysis.criticalPath.jobs.map((job) => job.name),
    ['Build and check App'],
  );
});

test('summarizeHistory computes P50 and P95 across completed runs only', () => {
  const durationsSeconds = [60, 120, 180, 240, 300, 360, 420, 480, 540, 1200];
  const runs = durationsSeconds.map((sec, idx) => ({
    databaseId: idx + 1,
    status: 'completed',
    conclusion: idx === 9 ? 'failure' : 'success',
    createdAt: '2026-12-23T10:00:00Z',
    updatedAt: new Date(Date.parse('2026-12-23T10:00:00Z') + sec * 1000).toISOString(),
  }));
  runs.push({
    databaseId: 99,
    status: 'in_progress',
    conclusion: null,
    createdAt: '2026-12-23T11:00:00Z',
    updatedAt: '2026-12-23T12:00:00Z',
  });

  const summary = summarizeHistory(runs);
  assert.equal(summary.count, 10);
  assert.equal(summary.successCount, 9);
  assert.equal(summary.failureCount, 1);
  assert.equal(summary.minMs, 60_000);
  assert.equal(summary.maxMs, 1_200_000);
  assert.equal(summary.p50Ms, 300_000);
  assert.equal(summary.p95Ms, 1_200_000);
});

test('buildPerfettoTrace emits valid Chrome Trace Event JSON with queue/setup/execution/step spans', () => {
  const trace = buildPerfettoTrace(makeSampleRun());
  assert.equal(trace.displayTimeUnit, 'ms');
  assert.ok(Array.isArray(trace.traceEvents));
  assert.equal(trace.metadata.runId, 101);

  const cats = new Set(trace.traceEvents.map((ev) => ev.cat).filter(Boolean));
  assert.ok(cats.has('queue'));
  assert.ok(cats.has('setup'));
  assert.ok(cats.has('execution'));
  assert.ok(cats.has('step,setup'));
  assert.ok(cats.has('step,execution'));
  assert.ok(cats.has('critical-path'));

  const threadNames = trace.traceEvents
    .filter((ev) => ev.ph === 'M' && ev.name === 'thread_name')
    .map((ev) => ev.args.name);
  assert.ok(threadNames.includes('Critical Path'));
  assert.ok(threadNames.includes('Build and check App'));
  assert.ok(!threadNames.includes('Publish new version'));

  for (const ev of trace.traceEvents) {
    if (ev.ph === 'X') {
      assert.ok(ev.ts >= 0, `expected non-negative ts for ${ev.name}`);
      assert.ok(ev.dur >= 0, `expected non-negative dur for ${ev.name}`);
    }
  }
});

test('summarizeGateTimings and formatStepSummary flag soft budget overruns without failing', () => {
  const steps = [
    { id: 'format', name: 'npm run format:check', status: 'passed', durationMs: 4_200 },
    {
      id: 'web',
      name: 'node scripts/verify-artifacts.mjs web',
      status: 'passed',
      durationMs: 105_500,
    },
    {
      id: 'release',
      name: 'node scripts/verify-artifacts.mjs release',
      status: 'passed',
      durationMs: 210_000,
    },
    { id: 'audit', name: 'npm run audit:source', status: 'pending' },
  ];
  assert.equal(gateBudgetsSeconds.web, 90);
  const summary = summarizeGateTimings(steps, gateBudgetsSeconds);
  assert.equal(summary.slowestGate.id, 'release');
  assert.equal(summary.slowestGate.durationMs, 210_000);
  assert.equal(summary.budgetExceeded.length, 1);
  assert.equal(summary.budgetExceeded[0].id, 'web');
  assert.ok(Math.abs(summary.budgetExceeded[0].overSeconds - 15.5) < 0.001);

  const md = formatStepSummary(steps, gateBudgetsSeconds, 230_400);
  assert.match(md, /\*\*Total wall time:\*\* 230\.4s/);
  assert.match(md, /\*\*Critical path \(slowest gate\):\*\* `release` \(210\.0s\)/);
  assert.match(md, /\| Check \| Seconds \| Budget \| Result \|/);
  assert.match(md, /90s ⚠️ \(\+15\.5s\)/);
  assert.match(md, /exceeded soft time budget/);
  assert.match(md, /\| npm run audit:source \| — \| 30s \| pending \|/);
});
