/* [INPUT]: One run's ordered modules from the progress service.
 * [OUTPUT]: Module status, route history and revision-checked next-step edits.
 * [POS]: Independent progress panel content. Status glyphs represent module and plan states.
 * [PROTOCOL]: Keep task-progress/AGENTS.md in sync. */
import { useId, useRef, useState } from 'react';
import { tr } from '../../shared/i18n.js';
import { Icon } from '../../shared/icons/react';
import type { ModuleReading, ProgressModule } from './state';

const labels = {
  running: '运行中',
  pending: '待开始',
  blocked: '受阻',
  waiting: '等待中',
  done: '已完成',
  deferred: '已暂缓',
  archived: '已归档',
};

export function ProgressStatus({ status }: { status: keyof typeof labels }) {
  const label = tr(labels[status]);
  return (
    <svg
      width="16"
      height="16"
      viewBox="0 0 16 16"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.5"
      strokeLinecap="round"
      strokeLinejoin="round"
      role="img"
      aria-label={label}
      data-progress-status={status}
    >
      <title>{label}</title>
      {status !== 'done' && status !== 'archived' && (
        <circle cx="8" cy="8" r="6" strokeDasharray={status === 'waiting' ? '2.6 2' : undefined} />
      )}
      {status === 'running' && <circle cx="8" cy="8" r="2.4" fill="currentColor" stroke="none" />}
      {status === 'waiting' && <path d="M8 4.7V8l2.1 1.5" />}
      {status === 'blocked' && <path d="m6 6 4 4m0-4-4 4" />}
      {status === 'deferred' && <path d="M6.5 5.6v4.8m3-4.8v4.8" />}
      {status === 'archived' && <path d="M2 3h12v3H2zM3 6v7h10V6M6 8h4" />}
      {status === 'done' && <path d="m2.7 8.2 3.5 3.4 7-7.3" />}
    </svg>
  );
}

function TurnArrow({ label }: { label?: string }) {
  return (
    <svg
      width="16"
      height="16"
      viewBox="0 0 16 16"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.5"
      strokeLinecap="round"
      strokeLinejoin="round"
      role={label ? 'img' : undefined}
      aria-hidden={label ? undefined : true}
      aria-label={label}
    >
      <path d="M3.5 2v6a2 2 0 0 0 2 2h7m-3-3 3 3-3 3" />
    </svg>
  );
}

function RouteChange({ reason, step }: ProgressModule['changes'][number]) {
  return (
    <div className="task-progress-change">
      {reason && <div>{reason}</div>}
      {step && (
        <div className="task-progress-turn">
          <TurnArrow label={tr('转到')} />
          <span>{step}</span>
        </div>
      )}
    </div>
  );
}

type Guidance = {
  locked: boolean;
  reading?: ModuleReading[];
  runId: string;
  guide: (module: string, title: string, deferred: boolean) => Promise<unknown>;
};
type Next = NonNullable<ProgressModule['next']>;
function NextPlan({
  next,
  moduleId,
  locked,
  guide,
  reading,
  runId,
}: Guidance & { next: Next; moduleId: string }) {
  const record = reading?.find((item) => item.runId === runId && item.moduleId === moduleId);
  const [draft, updateDraft] = useState(record?.draft ?? null);
  function setDraft(value: typeof draft) {
    if (record) record.draft = value;
    updateDraft(value);
  }
  const focusEditor = useRef(false);
  const editButton = useRef<HTMLButtonElement>(null);
  const editor = useRef<HTMLFormElement>(null);
  const stale =
    draft &&
    (draft.original.title !== next.title ||
      draft.original.deferred !== next.deferred ||
      draft.original.edited !== next.edited);
  function closeEditor() {
    const focused = (editor.current?.getRootNode() as ShadowRoot | Document)?.activeElement;
    const refocus = !focused || editor.current?.contains(focused);
    setDraft(null);
    if (refocus) requestAnimationFrame(() => editButton.current?.focus({ preventScroll: true }));
  }
  return (
    <div className="task-progress-plan">
      <div className="task-progress-turn">
        <TurnArrow />
        <ProgressStatus status={next.deferred ? 'deferred' : 'pending'} />
        <span>
          <span className="task-progress-plan-label">{tr('下一步计划')}</span>
          {next.title}
        </span>
      </div>
      {draft ? (
        <form
          ref={editor}
          className="task-progress-editor"
          onSubmit={async (event) => {
            event.preventDefault();
            const title = draft.title.trim();
            if (!title || locked || stale) return;
            if (await guide(moduleId, title, next.deferred)) closeEditor();
          }}
        >
          <input
            aria-label={tr('下一步计划')}
            value={draft.title}
            ref={(input) => {
              if (input && focusEditor.current) {
                input.focus({ preventScroll: true });
                focusEditor.current = false;
              }
            }}
            readOnly={locked}
            onChange={(event) => setDraft({ ...draft, title: event.target.value })}
            onKeyDown={(event) => {
              if (event.nativeEvent.isComposing || event.nativeEvent.keyCode === 229) {
                if (event.key === 'Enter') event.preventDefault();
                return;
              }
              if (event.key === 'Escape') {
                event.preventDefault();
                event.stopPropagation();
                closeEditor();
              }
            }}
          />
          {stale && (
            <p className="error" role="alert">
              {tr('计划已更新，请取消后重新编辑。')}
            </p>
          )}
          <div className="task-progress-actions">
            <button type="submit" disabled={locked || !draft.title.trim() || !!stale}>
              {tr('保存')}
            </button>
            <button type="button" disabled={locked} onClick={closeEditor}>
              {tr('取消')}
            </button>
          </div>
        </form>
      ) : (
        <div className="task-progress-actions">
          <button
            type="button"
            disabled={locked}
            onClick={() => void guide(moduleId, next.title, !next.deferred)}
          >
            {tr(next.deferred ? '恢复计划' : '暂缓计划')}
          </button>
          <button
            ref={editButton}
            type="button"
            disabled={locked}
            onClick={() => {
              focusEditor.current = true;
              setDraft({ original: next, title: next.title });
            }}
          >
            {tr('修改下一步')}
          </button>
        </div>
      )}
    </div>
  );
}

function ModuleRow({
  module,
  locked,
  guide,
  reading,
  runId,
}: Guidance & { module: ProgressModule }) {
  const isModule = (item: ModuleReading) => item.runId === runId && item.moduleId === module.id;
  const [open, setOpen] = useState(() => reading?.find(isModule)?.open ?? false);
  function toggle() {
    if (reading) {
      const index = reading.findIndex(isModule);
      if (index < 0) reading.push({ runId, moduleId: module.id, open: true });
      else if (open && !reading[index].draft) reading.splice(index, 1);
      else reading[index].open = !open;
    }
    setOpen(!open);
  }
  const detailsId = useId();
  const latest = module.changes.at(-1);
  const historyLabel = tr('之前的转向：{{value1}}', { value1: module.title });
  const hasHistory = module.changes.length > 1;
  const hasDetails = !!(module.owner || module.step || latest || module.next);
  const heading = (
    <>
      <ProgressStatus status={module.status} />
      <strong>{module.title}</strong>
    </>
  );
  return (
    <li className="task-progress-module">
      {hasDetails ? (
        <button
          type="button"
          className="task-progress-head"
          aria-expanded={open}
          aria-controls={detailsId}
          title={tr('模块详情：{{value1}}', { value1: module.title })}
          onClick={toggle}
        >
          {heading}
          <Icon name={open ? 'chevron-down' : 'chevron-right'} />
        </button>
      ) : (
        <div className="task-progress-head">{heading}</div>
      )}
      {hasDetails && (
        <div id={detailsId} hidden={!open} className="task-progress-details">
          {open && (
            <>
              {module.owner && <div className="task-progress-owner">{module.owner}</div>}
              {module.step && module.step !== latest?.step && (
                <div className="task-progress-step">{module.step}</div>
              )}
              {latest && <RouteChange {...latest} />}
              {module.next && (
                <NextPlan
                  runId={runId}
                  moduleId={module.id}
                  reading={reading}
                  next={module.next}
                  locked={locked}
                  guide={guide}
                />
              )}
              {hasHistory && (
                <ol aria-label={historyLabel} className="task-progress-history">
                  {module.changes.slice(0, -1).map((change, index) => (
                    <li key={index}>
                      <RouteChange {...change} />
                    </li>
                  ))}
                </ol>
              )}
            </>
          )}
        </div>
      )}
    </li>
  );
}

export function ProgressChecklist({
  title,
  modules,
  runId,
  reading,
  locked,
  guide,
}: Guidance & { title: string; modules: ProgressModule[] }) {
  return (
    <ul className="task-progress" aria-label={tr('模块清单：{{value1}}', { value1: title })}>
      {modules.map((module) => (
        <ModuleRow
          key={module.id}
          runId={runId}
          reading={reading}
          module={module}
          locked={locked}
          guide={guide}
        />
      ))}
    </ul>
  );
}
