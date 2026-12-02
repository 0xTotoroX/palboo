/* [INPUT]: Progress-only projection and injected plan writer.
 * [OUTPUT]: Run goals and the shared module outline; completed runs are read-only.
 * [POS]: Business view for all workbench placements and the settings preview. */
import { tr } from '../../shared/i18n.js';
import { ProgressChecklist } from './modules';
import type { GuidanceCommand, ModuleReading, ProgressState } from './state';

export function ProgressOutline({
  state,
  locked,
  guide,
  reading,
}: {
  state: ProgressState | null;
  locked: boolean;
  reading?: ModuleReading[];
  guide: (command: GuidanceCommand) => Promise<unknown>;
}) {
  if (!state?.runs.length)
    return (
      <p className="feature-placeholder" role="status">
        {tr(state ? '暂无长任务进度' : '正在读取进度…')}
      </p>
    );
  return (
    <div className="progress-outline" data-intrinsic-width="content">
      {state.runs.map((run) => (
        <section key={run.runId} aria-label={run.goal}>
          <h3>
            {run.goal}
            {(run.completed || run.archived) && (
              <small>{tr(run.completed ? '已完成' : '只读')}</small>
            )}
          </h3>
          <ProgressChecklist
            runId={run.runId}
            reading={reading}
            title={run.goal}
            modules={run.modules}
            locked={locked || run.completed || run.archived}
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
        </section>
      ))}
    </div>
  );
}
