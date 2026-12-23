/* [INPUT]: Current model catalog/preferences/selection or isolated demo data and the shared model view.
 * [OUTPUT]: Linked model preview with edits and Persistent return levels confined to memory.
 * [POS]: Settings/website presentation adapter; no host commands or persisted preference changes.
 * [PROTOCOL]: Keep settings/AGENTS.md in sync. */
import { useEffect, useMemo, useRef, useState } from 'react';
import { useLocale } from '../shared/use-locale';
import { tr } from '../shared/i18n.js';
import { ModelView } from '../features/model/view';
import {
  supportsModelSpeed,
  type Model,
  type ModelState,
  type Selection,
} from '../features/model/catalog';
import type { Reading } from '../shared/features';

const fallback = (): Model[] =>
  ['A', 'B'].map((id) => ({
    id: `preview-${id}`,
    label: tr('模型 {{id}}', { id }),
    reasoning: ['low', 'medium', 'high'],
    fast: true,
    ultrafast: id === 'A',
  }));

function Sample({
  source,
  demoSelection,
  mode,
  headerActions,
  preserveEdits,
  active,
}: {
  source: ModelState;
  demoSelection?: Selection;
  mode: 'current' | 'example';
  headerActions?: HTMLElement;
  preserveEdits: boolean;
  active: boolean;
}) {
  useLocale();
  const reading = useRef<Reading>({});
  const [state, setState] = useState(source);
  const current = useRef(state);
  const previousSource = useRef(source);
  const returnLevels = useRef(new Map<string, string>());
  useEffect(() => {
    if (!preserveEdits) returnLevels.current.clear();
    // 网站的快照更新只翻译示例名称；用户改过的选择、预设和布局继续保留。
    const next = preserveEdits
      ? {
          ...current.current,
          snapshot: { ...current.current.snapshot, models: source.snapshot.models },
          preferences: {
            ...current.current.preferences,
            presets: current.current.preferences.presets.map((preset) => {
              const before = previousSource.current.preferences.presets.find(
                (item) => item.id === preset.id,
              );
              const after = source.preferences.presets.find((item) => item.id === preset.id);
              return before && after && preset.name === before.name
                ? { ...preset, name: after.name }
                : preset;
            }),
          },
        }
      : source;
    previousSource.current = source;
    current.current = next;
    setState(next);
  }, [source, preserveEdits]);
  useEffect(() => {
    if (!demoSelection) return;
    const next = {
      ...current.current,
      snapshot: { ...current.current.snapshot, current: demoSelection },
    };
    current.current = next;
    setState(next);
  }, [demoSelection]);
  return (
    <div
      className="preview-model-control"
      data-preview-source={mode}
      role="group"
      aria-label={tr('模型切换预览')}
    >
      <ModelView
        state={state}
        headerActions={headerActions}
        reading={reading.current}
        busy={false}
        active={active}
        action={async (data, action) => {
          const payload = data as {
            selection?: Selection;
            preserveSpeed?: boolean;
            exitPersistent?: boolean;
            patch?: Partial<ModelState['preferences']>;
          };
          const next = structuredClone(current.current);
          if (action === 'apply' && payload.selection && next.snapshot.source === 'chatgpt') {
            if (!next.snapshot.models.some((row) => row.id === payload.selection?.model))
              return null;
            next.snapshot.selectedModelIds = [payload.selection.model];
          } else if (action === 'apply' && payload.selection) {
            const { current, models } = next.snapshot;
            const model = models.find((entry) => entry.id === payload.selection?.model);
            if (!model) return null;
            if (current && current.reasoning !== 'persistent')
              returnLevels.current.set(current.model, current.reasoning);
            let reasoning = payload.selection.reasoning;
            if (payload.exitPersistent) {
              if (current?.model !== model.id || current.reasoning !== 'persistent') return null;
              const previous = returnLevels.current.get(model.id);
              const restored =
                previous && model.reasoning.includes(previous)
                  ? previous
                  : [...model.reasoning].reverse().find((level) => level !== 'persistent');
              if (!restored) return null;
              reasoning = restored;
            }
            const preserve =
              payload.preserveSpeed && current && supportsModelSpeed(model, current.speed);
            next.snapshot.current = {
              ...payload.selection,
              reasoning,
              speed: preserve ? current.speed : payload.selection.speed,
            };
          } else if (action === 'preferences' && payload.patch)
            Object.assign(next.preferences, payload.patch);
          else if (action !== 'refresh') return null;
          next.revision++;
          current.current = next;
          setState(next);
          return next;
        }}
      />
    </div>
  );
}

export function ModelPreview({
  model,
  demoSelection,
  mode = 'example',
  headerActions,
  preserveEdits = false,
  active = true,
}: {
  model: ModelState | null;
  demoSelection?: Selection;
  mode?: 'current' | 'example';
  headerActions?: HTMLElement;
  preserveEdits?: boolean;
  active?: boolean;
}) {
  useLocale();
  // Only presentation data crosses this boundary. Never retain the host target or revision.
  const models =
    mode === 'current'
      ? (model?.snapshot?.models ?? [])
      : model?.snapshot?.models.length
        ? [...model.snapshot.models]
            .sort(
              (a, b) =>
                Number(model.preferences.pinned.includes(b.id)) -
                Number(model.preferences.pinned.includes(a.id)),
            )
            .slice(0, 2)
        : fallback();
  const serialized = JSON.stringify({
    revision: 0,
    snapshot: {
      target: mode === 'example' || model?.snapshot?.target ? { id: 'model-preview' } : null,
      source: mode === 'current' ? model?.snapshot?.source : undefined,
      selectedModelIds: mode === 'current' ? model?.snapshot?.selectedModelIds : undefined,
      revision: 'preview',
      status: mode === 'current' ? (model?.snapshot?.status ?? 'waiting') : 'ready',
      message: mode === 'current' ? (model?.snapshot?.message ?? '') : '',
      models: models.map(({ id, label, reasoning, fast, ultrafast }) => ({
        id,
        label,
        reasoning,
        fast,
        ultrafast,
      })),
      current:
        mode === 'current'
          ? (model?.snapshot?.current ?? null)
          : {
              model: models[0].id,
              reasoning: models[0].reasoning[0] || '',
              speed: 'standard',
            },
    },
    preferences:
      mode === 'current' && model
        ? {
            ...model.preferences,
            pinned: model.preferences.pinned ?? [],
            presets: model.preferences.presets ?? [],
          }
        : {
            enabled: true,
            pinned: models.map((m) => m.id),
            presets: [],
          },
  });
  const source = useMemo(() => JSON.parse(serialized) as ModelState, [serialized]);
  return (
    <Sample
      source={source}
      mode={mode}
      demoSelection={demoSelection}
      headerActions={headerActions}
      preserveEdits={preserveEdits}
      active={active}
    />
  );
}
