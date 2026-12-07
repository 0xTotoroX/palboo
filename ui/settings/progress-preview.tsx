/* [INPUT]: Authenticated progress snapshot from the local service.
 * [OUTPUT]: A live settings preview whose edits exist only in the current preview.
 * [POS]: Settings owns HTTP access. The workbench uses its owner-checked feature transport. */
import { useLocale } from '../shared/use-locale';
import { tr } from '../shared/i18n.js';
import { useLayoutEffect, useState, useMemo } from 'react';
import { request } from './api';
import { ProgressOutline } from '../features/task-progress/view';
import type { ProgressState } from '../features/task-progress/state';
import { errorMessage } from '../shared/text.js';

type ScopedProgress = ProgressState & { scope?: string | null };

export function useProgressPreview(active: boolean) {
  const [state, setState] = useState<ScopedProgress | null>(null);
  const [error, setError] = useState('');
  useLayoutEffect(() => {
    setState(null);
    setError('');
    if (!active) return;
    let pending: AbortController | null = null;
    async function read() {
      if (pending || document.hidden) return;
      const controller = new AbortController();
      pending = controller;
      try {
        const next = await request<ScopedProgress>('progress/state', undefined, controller.signal);
        if (controller.signal.aborted) return;
        const visible = next.scope ? next : { revision: 0, scope: null, runs: [] };
        setState((old) =>
          old &&
          old.scope === visible.scope &&
          old.revision === visible.revision &&
          old.runs.length === visible.runs.length &&
          old.runs.every((run, i) => run.runId === visible.runs[i].runId)
            ? old
            : visible,
        );
        setError('');
      } catch (cause) {
        if (!controller.signal.aborted) {
          setState(null);
          setError(errorMessage(cause));
        }
      } finally {
        if (pending === controller) pending = null;
      }
    }
    function revalidate() {
      pending?.abort();
      pending = null;
      setState(null);
      void read();
    }
    void read();
    const timer = setInterval(read, 2000);
    window.addEventListener('focus', revalidate);
    document.addEventListener('visibilitychange', revalidate);
    return () => {
      pending?.abort();
      clearInterval(timer);
      window.removeEventListener('focus', revalidate);
      document.removeEventListener('visibilitychange', revalidate);
    };
  }, [active]);
  return { state: active ? state : null, error };
}

function exampleProgress(): ProgressState {
  return {
    revision: 1,
    runs: [
      {
        runId: 'portfolio',
        threadId: 'preview',
        goal: tr('作品集方案'),
        summary: '',
        completed: false,
        archived: false,
        modules: [
          {
            id: 'navigation',
            title: tr('核对作品集导航'),
            status: 'done',
            owner: '',
            step: '',
            changes: [],
          },
          {
            id: 'layout',
            title: tr('比较项目卡片的布局'),
            status: 'running',
            owner: '',
            step: tr('核对移动端卡片间距'),
            changes: [],
          },
          {
            id: 'review',
            title: tr('检查移动端'),
            status: 'blocked',
            owner: '',
            step: tr('等待窄屏截图'),
            changes: [{ reason: tr('导航在窄屏换行'), step: tr('先检查导航换行位置') }],
            next: { title: tr('整理移动端交互细节'), deferred: false, edited: false },
          },
        ],
      },
    ],
  };
}

export function ProgressPreview({
  state,
  example = false,
}: {
  state: ScopedProgress | null;
  example?: boolean;
}) {
  const locale = useLocale();
  const demo = useMemo(() => (example ? exampleProgress() : null), [example, locale]);
  if (demo) return <Preview key="portfolio-example" state={demo} />;
  return <Preview key={state?.scope ?? ''} state={state} />;
}

function Preview({ state }: { state: ScopedProgress | null }) {
  const [edited, setEdited] = useState<{ source: ScopedProgress; value: ScopedProgress } | null>(
    null,
  );
  const preview = edited && edited.source === state ? edited.value : state;
  return (
    <ProgressOutline
      state={preview}
      locked={false}
      guide={async ({ runId, moduleId, guidance, deferred }) => {
        if (!preview || !state) return false;
        setEdited({
          source: state,
          value: {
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
          },
        });
        return true;
      }}
    />
  );
}
