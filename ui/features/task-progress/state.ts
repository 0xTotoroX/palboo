/* [INPUT]: Local progress service projection. [OUTPUT]: Run, module and guarded plan edit DTOs.
 * [POS]: Shared by the owner-bound panel and the settings preview. */
export type ProgressModule = {
  id: string;
  title: string;
  status: 'running' | 'pending' | 'blocked' | 'waiting' | 'done' | 'deferred';
  owner: string;
  step: string;
  changes: { reason: string; step: string }[];
  next?: { title: string; deferred: boolean; edited: boolean } | null;
};
export type ProgressRun = {
  goal: string;
  threadId: string;
  runId: string;
  summary: string;
  completed: boolean;
  archived: boolean;
  goalStatus?: 'active' | 'paused' | 'blocked' | 'usage_limited' | 'budget_limited';
  modules: ProgressModule[];
};
export function activeProgressRun(run: ProgressRun) {
  return (
    !run.completed &&
    !run.archived &&
    (Boolean(run.goalStatus) || !run.modules.length || run.modules.some((m) => m.status !== 'done'))
  );
}

export type ProgressState = { revision: number; runs: ProgressRun[]; scope?: string | null };
export type GuidanceCommand = {
  action: 'set-guidance';
  revision: number;
  runId: string;
  moduleId: string;
  guidance: string;
  deferred: boolean;
};

export type ModuleReading = {
  runId: string;
  moduleId: string;
  open: boolean;
  draft?: { original: NonNullable<ProgressModule['next']>; title: string } | null;
};

export type ProgressDisclosure = {
  expandedRuns?: string[];
  firstModuleByRun?: Record<string, string>;
};
