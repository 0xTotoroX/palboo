/* [INPUT]: Independent progress projection, reading state and guarded plan writer.
 * [OUTPUT]: Active run summaries and a collapsed history, with module details on demand. */
import { useId, useRef, useState } from 'react';
import { tr } from '../../shared/i18n.js';
import { Icon } from '../../shared/icons/react';
import { ProgressChecklist, ProgressStatus } from './modules';
import type {
  GuidanceCommand,
  ModuleReading,
  ProgressDisclosure,
  ProgressRun,
  ProgressState,
} from './state';

function runSummary(run: ProgressRun) {
  if (run.archived || run.completed)
    return { status: run.completed ? ('done' as const) : ('archived' as const), label: '' };
  for (const status of ['blocked', 'running'] as const) {
    const matches = run.modules.filter((module) => module.status === status);
    if (matches.length === 1) return { status, label: matches[0].title };
    if (matches.length > 1)
      return {
        status,
        label: tr(status === 'blocked' ? '{{count}} 个模块受阻' : '{{count}} 个模块进行中', {
          count: matches.length,
        }),
      };
  }
  const current =
    run.modules.find((module) => module.status === 'waiting') ??
    run.modules.find((module) => module.status === 'pending') ??
    run.modules.at(-1);
  return { status: current?.status ?? 'pending', label: current?.title ?? '' };
}

export function ProgressOutline({
  state,
  locked,
  guide,
  reading,
  disclosure,
}: {
  state: ProgressState | null;
  locked: boolean;
  reading?: ModuleReading[];
  disclosure?: ProgressDisclosure;
  guide: (command: GuidanceCommand) => Promise<unknown>;
}) {
  const localReading = useRef<ModuleReading[]>([]);
  const modules = reading ?? localReading.current;
  const [expanded, setExpanded] = useState(
    () =>
      disclosure?.expandedRuns ?? [
        ...new Set(modules.filter((item) => item.open).map((item) => item.runId)),
      ],
  );
  const [historyOpen, setHistoryOpen] = useState(disclosure?.historyOpen ?? false);
  const prefix = useId();

  if (!state?.runs.length)
    return (
      <p className="feature-placeholder" role="status">
        {tr(state ? '暂无长任务进度' : '正在读取进度…')}
      </p>
    );

  const { revision } = state;
  function runRow(run: ProgressRun) {
    const open = expanded.includes(run.runId);
    const summary = runSummary(run);
    const detailsId = prefix + run.runId;
    const label = !open && summary.label !== run.goal ? summary.label : '';
    return (
      <section key={run.runId} aria-label={run.goal}>
        <h3>
          <button
            type="button"
            className="task-progress-head progress-run-head"
            aria-controls={detailsId}
            aria-expanded={open}
            title={label ? [run.goal, label].join(' · ') : run.goal}
            onClick={() => {
              const next = open
                ? expanded.filter((id) => id !== run.runId)
                : [...expanded, run.runId];
              if (disclosure) disclosure.expandedRuns = next;
              setExpanded(next);
            }}
          >
            <ProgressStatus status={summary.status} />
            <strong>{run.goal}</strong>
            {label && <span className="progress-run-summary">{label}</span>}
            <Icon name={open ? 'chevron-down' : 'chevron-right'} />
          </button>
        </h3>
        <div id={detailsId} hidden={!open}>
          {open && (
            <ProgressChecklist
              runId={run.runId}
              reading={modules}
              title={run.goal}
              modules={run.modules}
              locked={locked || run.completed || run.archived}
              guide={(moduleId, guidance, deferred) =>
                guide({
                  action: 'set-guidance',
                  revision,
                  runId: run.runId,
                  moduleId,
                  guidance,
                  deferred,
                })
              }
            />
          )}
        </div>
      </section>
    );
  }

  const history = state.runs.filter((run) => run.completed || run.archived);
  return (
    <div className="progress-outline" data-intrinsic-width="content">
      {state.runs.filter((run) => !run.completed && !run.archived).map(runRow)}
      {history.length > 0 && (
        <>
          <button
            type="button"
            className="task-progress-head progress-history-head"
            aria-expanded={historyOpen}
            aria-controls={prefix + '-history'}
            onClick={() => {
              if (disclosure) disclosure.historyOpen = !historyOpen;
              setHistoryOpen(!historyOpen);
            }}
          >
            <Icon name="history" />
            <span>{tr('历史任务（{{count}}）', { count: history.length })}</span>
            <Icon name={historyOpen ? 'chevron-down' : 'chevron-right'} />
          </button>
          <div id={prefix + '-history'} hidden={!historyOpen}>
            {historyOpen && history.map(runRow)}
          </div>
        </>
      )}
    </div>
  );
}
