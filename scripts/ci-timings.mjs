/* [INPUT]: GitHub Actions workflow run JSON via `gh` CLI (or pure run objects passed to exported helpers).
 * [OUTPUT]: Wall-time breakdown (queue/setup/execution), critical path, P50/P95 history summary, and Perfetto trace JSON.
 * [POS]: `npm run ci:timings` observability tool. Zero new dependencies (Node built-ins + `gh` CLI).
 * [PROTOCOL]: Keep scripts/AGENTS.md in sync. */
import { execFileSync } from 'node:child_process';
import { writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';

export const DEFAULT_REPO = '0xTotoroX/palboo';
export const DEFAULT_WORKFLOW = 'ci.yml';

// Matches .github/workflows/ci.yml job dependencies by exact name or matrix prefix.
export const DEFAULT_JOB_DEPENDENCIES = Object.freeze({
  'Check publication contracts': [],
  'Check remote release state': ['Check publication contracts'],
  'Check web and static': ['Check publication contracts'],
  'Check workbench': ['Check publication contracts'],
  'Check browser node tests': ['Check publication contracts'],
  'Build and check App': ['Check publication contracts', 'Check remote release state'],
  'Publish new version': [
    'Check remote release state',
    'Check web and static',
    'Check workbench',
    'Check browser node tests',
    'Build and check App',
  ],
});

const SETUP_STEP_PATTERNS = [
  /^set up job$/i,
  /\bcheckout\b/i,
  /\bsetup-node\b/i,
  /\brust-toolchain\b/i,
  /\bcache\b/i,
  /^install dependencies$/i,
  /^install browser(\s+dependencies)?$/i,
];

function parseMs(value) {
  if (typeof value === 'number' && Number.isFinite(value)) return value;
  if (typeof value !== 'string' || !value) return null;
  const ms = Date.parse(value);
  return Number.isFinite(ms) ? ms : null;
}

function durationBetween(startMs, endMs) {
  if (startMs === null || endMs === null) return 0;
  return Math.max(0, endMs - startMs);
}

function normalizeJobKey(name) {
  return String(name || '')
    .replace(/\s*\([^)]*\)\s*$/, '')
    .trim();
}

export function isSetupStep(name) {
  const text = String(name || '').trim();
  if (!text) return false;
  // Post-job cleanup and cache-save steps run at the end of a job, not during setup.
  if (/^post\s+/i.test(text) || /^save\s+.*cache$/i.test(text) || /^complete job$/i.test(text))
    return false;
  return SETUP_STEP_PATTERNS.some((pattern) => pattern.test(text));
}

function resolveDependencies(jobName, dependencies, jobsByName) {
  if (!dependencies) return [];
  const raw = dependencies[jobName] ?? dependencies[normalizeJobKey(jobName)] ?? null;
  if (!Array.isArray(raw) || !raw.length) return [];
  const matched = [];
  for (const depSpec of raw) {
    for (const [candidateName, candidateJob] of jobsByName) {
      if (
        candidateName !== jobName &&
        (candidateName === depSpec || normalizeJobKey(candidateName) === depSpec)
      ) {
        matched.push(candidateJob);
      }
    }
  }
  return matched;
}

function isSkippedJob(job) {
  return job?.conclusion === 'skipped';
}

function nearestRankPercentile(sorted, percentile) {
  if (!sorted.length) return 0;
  const index = Math.min(
    sorted.length - 1,
    Math.max(0, Math.ceil((percentile / 100) * sorted.length) - 1),
  );
  return sorted[index];
}

export function formatDuration(ms) {
  if (ms === null || ms === undefined || !Number.isFinite(ms)) return '—';
  const totalSeconds = Math.max(0, ms) / 1000;
  if (totalSeconds < 60) return `${totalSeconds.toFixed(1)}s`;
  const minutes = Math.floor(totalSeconds / 60);
  const seconds = totalSeconds - minutes * 60;
  return `${minutes}m ${seconds.toFixed(1).padStart(4, '0')}s`;
}

/**
 * Analyze a single GitHub Actions workflow run object.
 * Computes push/createdAt -> last check completedAt wall time,
 * per-job queue / setup / execution breakdown, and the critical path.
 */
export function analyzeRun(run, { dependencies = DEFAULT_JOB_DEPENDENCIES } = {}) {
  const createdAtMs = parseMs(run?.createdAt);
  const rawJobs = Array.isArray(run?.jobs) ? run.jobs : [];
  const parsedJobs = rawJobs.map((job) => {
    const startedAtMs = parseMs(job?.startedAt);
    const completedAtMs = parseMs(job?.completedAt);
    return { raw: job, name: String(job?.name || 'unnamed'), startedAtMs, completedAtMs };
  });

  const jobsByName = new Map(parsedJobs.map((entry) => [entry.name, entry]));
  const nonSkipped = parsedJobs.filter((entry) => !isSkippedJob(entry.raw));
  const wallPool = nonSkipped.length ? nonSkipped : parsedJobs;

  const endTimes = wallPool.map((entry) => entry.completedAtMs).filter((value) => value !== null);
  const fallbackEndMs = parseMs(run?.completedAt) ?? parseMs(run?.updatedAt);
  const lastCompletedAtMs = endTimes.length ? Math.max(...endTimes) : fallbackEndMs;
  const totalWallMs =
    createdAtMs !== null && lastCompletedAtMs !== null
      ? durationBetween(createdAtMs, lastCompletedAtMs)
      : 0;

  const jobs = parsedJobs.map((entry) => {
    const { raw, name, startedAtMs, completedAtMs } = entry;
    const skipped = isSkippedJob(raw);
    const depEntries = skipped ? [] : resolveDependencies(name, dependencies, jobsByName);
    const depEndTimes = depEntries
      .filter((dep) => !isSkippedJob(dep.raw) && dep.completedAtMs !== null)
      .map((dep) => dep.completedAtMs);
    const readyAtMs =
      depEndTimes.length && createdAtMs !== null
        ? Math.max(createdAtMs, ...depEndTimes)
        : depEndTimes.length
          ? Math.max(...depEndTimes)
          : createdAtMs;

    const sinceRunCreatedMs =
      skipped || createdAtMs === null || startedAtMs === null
        ? 0
        : durationBetween(createdAtMs, startedAtMs);
    const queueMs =
      skipped || readyAtMs === null || startedAtMs === null
        ? 0
        : durationBetween(readyAtMs, startedAtMs);
    const durationMs = skipped ? 0 : durationBetween(startedAtMs, completedAtMs);

    const steps = (Array.isArray(raw?.steps) ? raw.steps : []).map((step) => {
      const stepStartMs = parseMs(step?.startedAt);
      const stepEndMs = parseMs(step?.completedAt);
      const stepDurationMs =
        step?.conclusion === 'skipped' ? 0 : durationBetween(stepStartMs, stepEndMs);
      const category = isSetupStep(step?.name) ? 'setup' : 'execution';
      return {
        number: step?.number ?? null,
        name: String(step?.name || 'unnamed'),
        conclusion: step?.conclusion ?? step?.status ?? null,
        category,
        startedAt: step?.startedAt ?? null,
        completedAt: step?.completedAt ?? null,
        startedAtMs: stepStartMs,
        completedAtMs: stepEndMs,
        durationMs: stepDurationMs,
      };
    });

    const setupMs = steps
      .filter((step) => step.category === 'setup')
      .reduce((sum, step) => sum + step.durationMs, 0);
    const executionMs = steps
      .filter((step) => step.category === 'execution')
      .reduce((sum, step) => sum + step.durationMs, 0);

    return {
      id: raw?.databaseId ?? null,
      name,
      status: raw?.status ?? null,
      conclusion: raw?.conclusion ?? null,
      skipped,
      dependencies: depEntries.map((dep) => dep.name),
      readyAt: readyAtMs !== null ? new Date(readyAtMs).toISOString() : null,
      readyAtMs,
      startedAt: raw?.startedAt ?? null,
      completedAt: raw?.completedAt ?? null,
      startedAtMs,
      completedAtMs,
      sinceRunCreatedMs,
      queueMs,
      setupMs,
      executionMs,
      durationMs,
      steps,
    };
  });

  const activeJobs = jobs.filter((job) => !job.skipped);
  const activeByName = new Map(activeJobs.map((job) => [job.name, job]));
  const hasEdges = activeJobs.some((job) =>
    job.dependencies.some((depName) => activeByName.has(depName)),
  );

  let criticalPathJobs = [];
  if (activeJobs.length) {
    if (hasEdges) {
      let current = activeJobs.reduce((latest, job) => {
        const latestEnd = latest.completedAtMs ?? -1;
        const jobEnd = job.completedAtMs ?? -1;
        if (jobEnd !== latestEnd) return jobEnd > latestEnd ? job : latest;
        return job.durationMs > latest.durationMs ? job : latest;
      });
      const visited = new Set();
      while (current && !visited.has(current.name)) {
        visited.add(current.name);
        criticalPathJobs.unshift(current);
        const parents = current.dependencies
          .map((depName) => activeByName.get(depName))
          .filter(Boolean);
        if (!parents.length) break;
        current = parents.reduce((latest, parent) => {
          const latestEnd = latest.completedAtMs ?? -1;
          const parentEnd = parent.completedAtMs ?? -1;
          if (parentEnd !== latestEnd) return parentEnd > latestEnd ? parent : latest;
          return parent.durationMs > latest.durationMs ? parent : latest;
        });
      }
    } else {
      const longest = activeJobs.reduce((best, job) => {
        if (job.durationMs !== best.durationMs)
          return job.durationMs > best.durationMs ? job : best;
        return (job.completedAtMs ?? -1) > (best.completedAtMs ?? -1) ? job : best;
      });
      criticalPathJobs = [longest];
    }
  }

  const criticalPathStartMs = criticalPathJobs.length
    ? (createdAtMs ?? criticalPathJobs[0].startedAtMs)
    : null;
  const criticalPathEndMs = criticalPathJobs.length
    ? criticalPathJobs[criticalPathJobs.length - 1].completedAtMs
    : null;
  const criticalPathMs =
    criticalPathStartMs !== null && criticalPathEndMs !== null
      ? durationBetween(criticalPathStartMs, criticalPathEndMs)
      : criticalPathJobs.reduce((sum, job) => sum + job.queueMs + job.durationMs, 0);

  return {
    id: run?.databaseId ?? null,
    workflowName: run?.workflowName ?? null,
    title: run?.displayTitle ?? null,
    branch: run?.headBranch ?? null,
    sha: run?.headSha ?? null,
    status: run?.status ?? null,
    conclusion: run?.conclusion ?? null,
    createdAt: run?.createdAt ?? null,
    lastCompletedAt: lastCompletedAtMs !== null ? new Date(lastCompletedAtMs).toISOString() : null,
    totalWallMs,
    jobs,
    criticalPath: {
      jobs: criticalPathJobs.map((job) => ({
        name: job.name,
        queueMs: job.queueMs,
        setupMs: job.setupMs,
        executionMs: job.executionMs,
        durationMs: job.durationMs,
        completedAt: job.completedAt,
      })),
      totalMs: criticalPathMs,
    },
  };
}

/**
 * Summarize total wall-time durations (P50 / P95) across completed workflow runs.
 */
export function summarizeHistory(runs) {
  const rows = [];
  for (const run of Array.isArray(runs) ? runs : []) {
    if (run?.status && run.status !== 'completed') continue;
    const createdAtMs = parseMs(run?.createdAt);
    if (createdAtMs === null) continue;
    let completedAtMs = null;
    if (Array.isArray(run?.jobs) && run.jobs.length) {
      const nonSkipped = run.jobs.filter((job) => !isSkippedJob(job));
      const pool = nonSkipped.length ? nonSkipped : run.jobs;
      const ends = pool.map((job) => parseMs(job?.completedAt)).filter((value) => value !== null);
      if (ends.length) completedAtMs = Math.max(...ends);
    }
    if (completedAtMs === null) {
      completedAtMs = parseMs(run?.completedAt) ?? parseMs(run?.updatedAt);
    }
    if (completedAtMs === null) continue;
    rows.push({
      id: run?.databaseId ?? null,
      conclusion: run?.conclusion ?? null,
      title: run?.displayTitle ?? null,
      branch: run?.headBranch ?? null,
      createdAt: run?.createdAt ?? null,
      completedAt: new Date(completedAtMs).toISOString(),
      durationMs: durationBetween(createdAtMs, completedAtMs),
    });
  }

  const sortedDurations = rows.map((row) => row.durationMs).sort((a, b) => a - b);
  const count = sortedDurations.length;
  const meanMs = count
    ? Math.round(sortedDurations.reduce((sum, value) => sum + value, 0) / count)
    : 0;

  return {
    count,
    successCount: rows.filter((row) => row.conclusion === 'success').length,
    failureCount: rows.filter((row) => row.conclusion === 'failure').length,
    minMs: count ? sortedDurations[0] : 0,
    maxMs: count ? sortedDurations[count - 1] : 0,
    meanMs,
    p50Ms: nearestRankPercentile(sortedDurations, 50),
    p95Ms: nearestRankPercentile(sortedDurations, 95),
    runs: rows,
  };
}

function coalesceStepSpans(steps, category) {
  const spans = [];
  for (const step of steps) {
    if (step.category !== category || step.startedAtMs === null || step.completedAtMs === null)
      continue;
    if (step.completedAtMs <= step.startedAtMs) continue;
    const prev = spans[spans.length - 1];
    if (prev && step.startedAtMs <= prev.endMs + 1000) {
      prev.endMs = Math.max(prev.endMs, step.completedAtMs);
    } else {
      spans.push({ startMs: step.startedAtMs, endMs: step.completedAtMs });
    }
  }
  return spans;
}

/**
 * Export a workflow run as Chrome Trace Event JSON ({ traceEvents: [...] })
 * compatible with ui.perfetto.dev.
 */
export function buildPerfettoTrace(run, options = {}) {
  const analysis = analyzeRun(run, options);
  const originMs = parseMs(run?.createdAt) ?? 0;
  const pid = 1;
  const traceEvents = [
    {
      name: 'process_name',
      ph: 'M',
      pid,
      tid: 0,
      args: { name: analysis.workflowName || 'CI / CD' },
    },
    {
      name: 'thread_name',
      ph: 'M',
      pid,
      tid: 0,
      args: { name: 'Critical Path' },
    },
  ];

  const toUs = (ms) => Math.max(0, Math.round(ms * 1000));
  const criticalNames = new Set(analysis.criticalPath.jobs.map((job) => job.name));

  const sortedJobs = [...analysis.jobs].sort((a, b) => {
    const startA = a.startedAtMs ?? Number.MAX_SAFE_INTEGER;
    const startB = b.startedAtMs ?? Number.MAX_SAFE_INTEGER;
    return startA - startB;
  });

  sortedJobs.forEach((job, index) => {
    if (job.skipped) return;
    const tid = index + 1;
    traceEvents.push({
      name: 'thread_name',
      ph: 'M',
      pid,
      tid,
      args: { name: job.name },
    });

    if (job.queueMs > 0 && job.readyAtMs !== null) {
      const queueEvent = {
        name: 'Queue',
        cat: 'queue',
        ph: 'X',
        pid,
        tid,
        ts: toUs(job.readyAtMs - originMs),
        dur: toUs(job.queueMs),
        args: {
          job: job.name,
          dependencies: job.dependencies,
          sinceRunCreatedMs: job.sinceRunCreatedMs,
        },
      };
      traceEvents.push(queueEvent);
      if (criticalNames.has(job.name)) {
        traceEvents.push({
          ...queueEvent,
          tid: 0,
          name: `${job.name} (Queue)`,
          cat: 'critical-path,queue',
        });
      }
    }

    const setupSpans = coalesceStepSpans(job.steps, 'setup');
    for (const span of setupSpans) {
      traceEvents.push({
        name: 'Setup',
        cat: 'setup',
        ph: 'X',
        pid,
        tid,
        ts: toUs(span.startMs - originMs),
        dur: toUs(span.endMs - span.startMs),
        args: { job: job.name },
      });
    }

    const execSpans = coalesceStepSpans(job.steps, 'execution');
    for (const span of execSpans) {
      traceEvents.push({
        name: 'Execution',
        cat: 'execution',
        ph: 'X',
        pid,
        tid,
        ts: toUs(span.startMs - originMs),
        dur: toUs(span.endMs - span.startMs),
        args: { job: job.name },
      });
    }

    if (criticalNames.has(job.name) && job.startedAtMs !== null && job.completedAtMs !== null) {
      traceEvents.push({
        name: job.name,
        cat: 'critical-path',
        ph: 'X',
        pid,
        tid: 0,
        ts: toUs(job.startedAtMs - originMs),
        dur: toUs(job.completedAtMs - job.startedAtMs),
        args: {
          queueMs: job.queueMs,
          setupMs: job.setupMs,
          executionMs: job.executionMs,
          conclusion: job.conclusion,
        },
      });
    }

    for (const step of job.steps) {
      if (step.startedAtMs === null || step.completedAtMs === null) continue;
      traceEvents.push({
        name: step.name,
        cat: `step,${step.category}`,
        ph: 'X',
        pid,
        tid,
        ts: toUs(step.startedAtMs - originMs),
        dur: toUs(Math.max(0, step.completedAtMs - step.startedAtMs)),
        args: {
          number: step.number,
          conclusion: step.conclusion,
          category: step.category,
          job: job.name,
        },
      });
    }
  });

  return {
    displayTimeUnit: 'ms',
    metadata: {
      repo: run?.repository ?? null,
      runId: analysis.id,
      title: analysis.title,
      branch: analysis.branch,
      totalWallMs: analysis.totalWallMs,
      criticalPathMs: analysis.criticalPath.totalMs,
    },
    traceEvents,
  };
}

function ghJson(args) {
  const output = execFileSync('gh', args, {
    encoding: 'utf8',
    maxBuffer: 32 * 1024 * 1024,
  });
  return JSON.parse(output);
}

function fetchRun(runId, repo) {
  return ghJson([
    'run',
    'view',
    String(runId),
    '--repo',
    repo,
    '--json',
    'databaseId,workflowName,displayTitle,status,conclusion,createdAt,updatedAt,headBranch,headSha,jobs',
  ]);
}

function fetchRecentRuns(repo, workflow, limit) {
  return ghJson([
    'run',
    'list',
    '--repo',
    repo,
    '--workflow',
    workflow,
    '--status',
    'completed',
    '--limit',
    String(limit),
    '--json',
    'databaseId,workflowName,displayTitle,status,conclusion,createdAt,updatedAt,headBranch,headSha',
  ]);
}

function parseCliArgs(argv) {
  let runId = null;
  let history = null;
  let tracePath = null;
  let repo = DEFAULT_REPO;
  let workflow = DEFAULT_WORKFLOW;

  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg.startsWith('--history=')) {
      history = Number(arg.slice('--history='.length));
    } else if (arg === '--history') {
      history = Number(argv[++i]);
    } else if (arg.startsWith('--trace=')) {
      tracePath = arg.slice('--trace='.length);
    } else if (arg === '--trace') {
      tracePath = argv[++i];
    } else if (arg.startsWith('--repo=')) {
      repo = arg.slice('--repo='.length);
    } else if (arg === '--repo') {
      repo = argv[++i];
    } else if (arg.startsWith('--workflow=')) {
      workflow = arg.slice('--workflow='.length);
    } else if (arg === '--workflow') {
      workflow = argv[++i];
    } else if (arg === '--help' || arg === '-h') {
      return { help: true };
    } else if (!arg.startsWith('-') && !runId) {
      runId = arg;
    } else {
      throw new Error(`Unknown argument: ${arg}`);
    }
  }

  if (history !== null && (!Number.isInteger(history) || history < 1)) {
    throw new Error('--history must be a positive integer');
  }
  return { help: false, runId, history, tracePath, repo, workflow };
}

function printAnalysis(analysis, repo) {
  console.log(`Run ${analysis.id} (${repo}) — ${analysis.title || analysis.workflowName}`);
  console.log(
    `Branch: ${analysis.branch || '—'} | Conclusion: ${analysis.conclusion || analysis.status || '—'}`,
  );
  console.log(
    `Wall time: ${formatDuration(analysis.totalWallMs)} (${analysis.createdAt || '—'} -> ${analysis.lastCompletedAt || '—'})`,
  );
  console.log('');
  console.log('Job | Queue | Setup | Execution | Total | Status');
  console.log('--- | ---: | ---: | ---: | ---: | ---');
  for (const job of analysis.jobs) {
    if (job.skipped) continue;
    const queueLabel =
      job.dependencies.length && job.sinceRunCreatedMs > job.queueMs
        ? `${formatDuration(job.queueMs)} (${formatDuration(job.sinceRunCreatedMs)} from push)`
        : formatDuration(job.queueMs);
    console.log(
      `${job.name} | ${queueLabel} | ${formatDuration(job.setupMs)} | ${formatDuration(job.executionMs)} | ${formatDuration(job.durationMs)} | ${job.conclusion || job.status || '—'}`,
    );
  }
  console.log('');
  if (analysis.criticalPath.jobs.length) {
    console.log(
      `Critical path (${formatDuration(analysis.criticalPath.totalMs)}): ${analysis.criticalPath.jobs
        .map(
          (job) =>
            `${job.name} [${formatDuration(job.queueMs)}q+${formatDuration(job.durationMs)}r]`,
        )
        .join(' -> ')}`,
    );
  }
}

function printHistory(summary, repo, workflow) {
  console.log(`History for ${repo} / ${workflow} (${summary.count} completed runs)`);
  console.log(
    `Success: ${summary.successCount} | Failure: ${summary.failureCount} | Min: ${formatDuration(summary.minMs)} | P50: ${formatDuration(summary.p50Ms)} | P95: ${formatDuration(summary.p95Ms)} | Max: ${formatDuration(summary.maxMs)} | Mean: ${formatDuration(summary.meanMs)}`,
  );
  console.log('');
  console.log('Run ID | Duration | Conclusion | Branch | Created At');
  console.log('--- | ---: | --- | --- | ---');
  for (const row of summary.runs) {
    console.log(
      `${row.id} | ${formatDuration(row.durationMs)} | ${row.conclusion || '—'} | ${row.branch || '—'} | ${row.createdAt}`,
    );
  }
}

function main() {
  const args = parseCliArgs(process.argv.slice(2));
  if (args.help) {
    console.log(
      'Usage: node scripts/ci-timings.mjs [run-id] [--history=N] [--trace=path.json] [--repo=0xTotoroX/palboo] [--workflow=ci.yml]',
    );
    return;
  }

  if (args.history !== null) {
    const runs = fetchRecentRuns(args.repo, args.workflow, args.history);
    const summary = summarizeHistory(runs);
    printHistory(summary, args.repo, args.workflow);
    if (!args.runId && !args.tracePath) return;
  }

  let runId = args.runId;
  if (!runId) {
    const latest = fetchRecentRuns(args.repo, args.workflow, 1);
    if (!latest.length) {
      throw new Error(`No completed runs found for ${args.workflow} in ${args.repo}`);
    }
    runId = latest[0].databaseId;
  }

  const run = fetchRun(runId, args.repo);
  const analysis = analyzeRun(run);
  printAnalysis(analysis, args.repo);

  if (args.tracePath) {
    const trace = buildPerfettoTrace({ ...run, repository: args.repo });
    writeFileSync(args.tracePath, JSON.stringify(trace, null, 2) + '\n');
    console.log(`\nWrote Perfetto trace (${trace.traceEvents.length} events) to ${args.tracePath}`);
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  main();
}
