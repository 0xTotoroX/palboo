/* [INPUT]: Projected runs, saved reading state and the owner-guarded plan writer.
 * [OUTPUT]: Active task checklists with progress counts and on-demand module details. */
import { useId, useRef, useState } from 'react';
import { activeProgressRun } from './state';
import { tr } from '../../shared/i18n.js';
import { Icon } from '../../shared/icons/react';
import { useLocale } from '../../shared/use-locale';
import { ProgressChecklist, ProgressStatus } from './modules';
import type {
  GuidanceCommand,
  ModuleReading,
  ProgressDisclosure,
  ProgressModule,
  ProgressRun,
  ProgressState,
} from './state';

function currentModule(modules: ProgressModule[]) {
  for (const status of ['blocked', 'running', 'waiting', 'pending', 'deferred'] as const) {
    const index = modules.findIndex((module) => module.status === status);
    if (index >= 0) return index;
  }
  return 0;
}

const goalLabels = {
  paused: '已暂停',
  blocked: '受阻',
  usage_limited: '已达目标限额',
  budget_limited: '已达目标限额',
} as const;

export function ProgressOutline({
  state,
  locked,
  guide,
  reading,
  disclosure,
  hasNotice = false,
}: {
  state: ProgressState | null;
  locked: boolean;
  reading?: ModuleReading[];
  disclosure?: ProgressDisclosure;
  hasNotice?: boolean;
  guide: (command: GuidanceCommand) => Promise<unknown>;
}) {
  useLocale();
  const localReading = useRef<ModuleReading[]>([]);
  const localDisclosure = useRef<ProgressDisclosure>({});
  const modules = reading ?? localReading.current;
  const view = disclosure ?? localDisclosure.current;
  const [expanded, setExpanded] = useState(view.expandedRuns);
  const prefix = useId();
  // Older services can still return finished, archived or not-yet-closed all-done runs.
  const active = state?.runs.filter(activeProgressRun);
  if (!state && hasNotice) return null;
  if (!state || !active?.length)
    return (
      <p className="feature-placeholder" role="status">
        {tr(
          !state
            ? '正在读取进度…'
            : state.scope === null
              ? '打开项目中的 Codex 聊天以查看进度。'
              : '暂无进行中的长任务',
        )}
      </p>
    );

  const single = active.length === 1;
  const openIds = expanded ?? modules.filter((item) => item.open).map((item) => item.runId);
  function toggle(run: ProgressRun) {
    const next = openIds.includes(run.runId)
      ? openIds.filter((id) => id !== run.runId)
      : [...openIds, run.runId];
    view.expandedRuns = next;
    setExpanded(next);
  }
  return (
    <div className="progress-outline" data-intrinsic-width="content">
      {active.map((run) => {
        const open = single || openIds.includes(run.runId);
        const index = currentModule(run.modules);
        const current = run.modules[index];
        const done = run.modules.filter((module) => module.status === 'done').length;
        const total = run.modules.length;
        const goalStatus =
          run.goalStatus && run.goalStatus !== 'active' && goalLabels[run.goalStatus];
        const bodyId = prefix + run.runId;
        const countLabel = tr('已完成 {{done}} / {{total}} 步', { done, total });
        const heading = (
          <>
            <strong>{run.goal}</strong>
            {goalStatus && <span className="progress-count">{tr(goalStatus)}</span>}
            {total > 0 && (
              <span className="progress-count" title={countLabel}>
                <span aria-hidden="true">
                  {done}/{total}
                </span>
                <span className="progress-sr-only">{countLabel}</span>
              </span>
            )}
          </>
        );
        return (
          <section key={run.runId} aria-label={run.goal}>
            <h3>
              {single ? (
                <span className="task-progress-head progress-run-head">{heading}</span>
              ) : (
                <button
                  type="button"
                  className="task-progress-head progress-run-head"
                  aria-controls={bodyId}
                  aria-expanded={open}
                  title={run.goal}
                  onClick={() => toggle(run)}
                >
                  {current && <ProgressStatus status={current.status} />}
                  {heading}
                  <Icon name={open ? 'chevron-down' : 'chevron-right'} />
                </button>
              )}
            </h3>
            <div id={bodyId} hidden={!open}>
              {open &&
                (total ? (
                  <ProgressChecklist
                    runId={run.runId}
                    reading={modules}
                    disclosure={view}
                    currentIndex={index}
                    title={run.goal}
                    modules={run.modules}
                    locked={locked}
                    guide={(moduleId, guidance, deferred) =>
                      guide({
                        action: 'set-guidance',
                        revision: state.revision,
                        runId: run.runId,
                        moduleId,
                        guidance,
                        deferred,
                      })
                    }
                  />
                ) : (
                  <p className="progress-unreported" role="status">
                    {tr('尚未报告步骤')}
                  </p>
                ))}
            </div>
          </section>
        );
      })}
    </div>
  );
}
