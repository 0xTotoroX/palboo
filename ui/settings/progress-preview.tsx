/* [INPUT]: Authenticated progress snapshot from the local service.
 * [OUTPUT]: A live settings preview whose edits exist only in the current preview.
 * [POS]: Settings owns HTTP access. The workbench uses its owner-checked feature transport. */
import { useEffect, useState } from 'react';
import { request } from './api';
import { ProgressOutline } from '../features/task-progress/view';
import type { ProgressState } from '../features/task-progress/state';
import { errorMessage } from '../shared/text.js';

export function useProgressPreview(active: boolean) {
  const [state, setState] = useState<ProgressState | null>(null);
  const [error, setError] = useState('');
  useEffect(() => {
    if (!active) return;
    const controller = new AbortController();
    let pending = false;
    async function read() {
      if (pending || document.hidden) return;
      pending = true;
      try {
        const next = await request<ProgressState>('progress/state', undefined, controller.signal);
        if (!controller.signal.aborted) {
          setState((old) => (old?.revision === next.revision ? old : next));
          setError('');
        }
      } catch (cause) {
        if (!controller.signal.aborted) setError(errorMessage(cause));
      } finally {
        pending = false;
      }
    }
    void read();
    const timer = setInterval(read, 2000);
    window.addEventListener('focus', read);
    document.addEventListener('visibilitychange', read);
    return () => {
      controller.abort();
      clearInterval(timer);
      window.removeEventListener('focus', read);
      document.removeEventListener('visibilitychange', read);
    };
  }, [active]);
  return { state, error };
}

export function ProgressPreview({ state }: { state: ProgressState | null }) {
  const [edited, setEdited] = useState<ProgressState | null>(null);
  const preview = edited && edited.revision === state?.revision ? edited : state;
  return (
    <ProgressOutline
      state={preview}
      locked={false}
      guide={async ({ runId, moduleId, guidance, deferred }) => {
        if (!preview) return false;
        setEdited({
          ...preview,
          runs: preview.runs.map((run) =>
            run.runId !== runId
              ? run
              : {
                  ...run,
                  modules: run.modules.map((module) =>
                    module.id !== moduleId
                      ? module
                      : {
                          ...module,
                          next: { title: guidance, deferred, edited: true },
                        },
                  ),
                },
          ),
        });
        return true;
      }}
    />
  );
}
