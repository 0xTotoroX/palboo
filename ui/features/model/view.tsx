import { useLocale } from '../../shared/use-locale';
import { tr } from '../../shared/i18n.js';
/* [INPUT]: Model snapshots and confirmed results of serialized actions.
 * [OUTPUT]: Reasoning matrix, speed, catalog, pinned models and editable presets and the latest pending model choice.
 * [POS]: Reusable business view; surfaces own placement and theme; saved column widths override estimated defaults.
 * [PROTOCOL]: Keep AGENTS.md in this module in sync. */
import { useEffect, useLayoutEffect, useRef, useState, type CSSProperties } from 'react';
import { createPortal } from 'react-dom';
import { ModelHeading, UltraHeading } from './heading';
import { ModelFeedback, modelNotice, type ModelAction } from './feedback';
import { SpeedDischarge, useSpeedMotion } from './speed-motion';
import { ModelSpeedControl, ModelSpeedIcon } from './speed-control';
import { useModelMotion } from './interaction-motion';
import { presetMaterial } from './preset-material.js';
import { iconSvg } from '../../shared/icons/index.js';
import type { ModelPresetDraft, Reading } from '../../shared/features';
import {
  groupedModels,
  modelLabel as label,
  modelPresetTag,
  sameModelSelection,
  reasoningLevels,
  orderedModelIds,
  uniquePresetName,
  modelSpeedLabel,
  supportsModelSpeed,
  type ModelState,
  type ModelSpeed,
  type Selection,
} from './catalog';
export type { ModelState } from './catalog';
// 只估算自然宽度预算；实际名称仍由网格宽度和换行布局决定。
function estimateTextWidth(text: string) {
  let width = 16;
  for (const character of text) width += character.charCodeAt(0) > 0x2e7f ? 14 : 7.5;
  return Math.ceil(width);
}
const presetLabel = (name: string, selection: Selection) =>
  [
    name,
    label(selection.reasoning),
    selection.speed === 'ultrafast'
      ? modelSpeedLabel('ultrafast')
      : selection.speed === 'fast'
        ? 'Fast'
        : '',
  ]
    .filter(Boolean)
    .join(' · ');
const icon = (name: string) => <span dangerouslySetInnerHTML={{ __html: iconSvg(name) }} />;
function presetReasoning(reasoning: string, separator = false) {
  if (!reasoning) return null;
  if (reasoning === 'persistent') return icon('model-persistent');
  return (
    <span className="model-preset-reasoning">
      {separator && ' · '}
      {label(reasoning)}
    </span>
  );
}
type ModelViewProps = {
  hasNotice?: boolean;
  active?: boolean;
  isSnapshotCurrent?: () => boolean;
  headerActions?: HTMLElement;
  reading: Reading;
  state: ModelState;
  action: (data: unknown, action: ModelAction) => Promise<unknown>;
  busy: boolean;
};
export function ModelView(props: ModelViewProps) {
  return props.state.snapshot.source === 'chatgpt' ? (
    <ChatModelView {...props} />
  ) : (
    <CodexModelView {...props} />
  );
}
function ChatModelView(props: ModelViewProps) {
  useLocale();
  const { snapshot } = props.state;
  const notice =
    !props.hasNotice &&
    !props.busy &&
    snapshot.status !== 'busy' &&
    snapshot.status !== 'ready' &&
    modelNotice(snapshot.message, undefined, undefined, 'chatgpt');
  const canSelect = () =>
    !props.busy &&
    props.active !== false &&
    props.state.preferences.enabled &&
    snapshot.status === 'ready' &&
    props.isSnapshotCurrent?.() !== false;
  return (
    <div className="feature-model">
      <div className="model-tiles" aria-label="ChatGPT">
        {snapshot.models.map((model) => (
          <button
            type="button"
            key={model.id}
            className="model-tile"
            data-chatgpt-model={model.id}
            aria-pressed={snapshot.selectedModelIds?.includes(model.id) === true}
            disabled={!canSelect()}
            onClick={() => {
              if (!canSelect()) return;
              void props.action(
                {
                  source: 'chatgpt',
                  target: snapshot.target,
                  expectedRevision: snapshot.revision,
                  selection: { model: model.id },
                },
                'apply',
              );
            }}
          >
            {model.label}
          </button>
        ))}
        {notice && <ModelFeedback notice={notice} />}
      </div>
    </div>
  );
}
function modelTarget({ target }: ModelState['snapshot']) {
  return target && typeof target === 'object' && 'id' in target ? target.id : null;
}
function CodexModelView({
  state,
  action,
  busy,
  reading,
  headerActions,
  hasNotice = false,
  active = true,
  isSnapshotCurrent = () => true,
}: ModelViewProps) {
  useLocale();
  const [tools, setTools] = useState(reading.modelTools || false),
    [others, setOthers] = useState(false),
    [browserHeight, setBrowserHeight] = useState(0),
    [drop, setDrop] = useState(''),
    [dragging, setDragging] = useState(false),
    [columnWidth, setColumnWidth] = useState<number | null>(null),
    [metrics, setMetrics] = useState({ available: 0, widths: [] as number[] }),
    [presetDraft, renderPresetDraft] = useState<ModelPresetDraft | null>(() =>
      structuredClone(reading.modelPresetDraft || null),
    );
  function setPresetDraft(draft: ModelPresetDraft | null) {
    // 输入事件内同步交接副本，确保紧接着卸载或移动时 capture 不依赖 effect 时机。
    if (draft) reading.modelPresetDraft = structuredClone(draft);
    else delete reading.modelPresetDraft;
    renderPresetDraft(draft);
  }
  function closeTools() {
    setTools((reading.modelTools = false));
  }
  function renamePreset(p: ModelState['preferences']['presets'][number]) {
    setPresetDraft({ ...p, selection: { ...p.selection }, creating: false });
  }
  const matrix = useRef<HTMLDivElement>(null);
  const main = useRef<HTMLDivElement>(null);
  const root = useRef<HTMLElement>(null);
  const picker = useRef<HTMLDivElement>(null);
  const favorites = useRef<HTMLDivElement>(null);
  const feedback = useModelMotion({ root, favorites, picker, catalog: others });
  const pickerActions = useRef<HTMLDivElement>(null);
  const pickerToggle = useRef<HTMLButtonElement>(null);
  const restorePickerFocus = useRef(false);
  useLayoutEffect(() => {
    if (!others && restorePickerFocus.current) {
      restorePickerFocus.current = false;
      pickerToggle.current?.focus({ preventScroll: true });
    }
  }, [others]);
  const headings = useRef<HTMLDivElement>(null);
  const s = state.snapshot;
  const targetId = modelTarget(s);
  const motion = useSpeedMotion(
    JSON.stringify([
      targetId,
      !!s.target,
      s.current?.model,
      s.current?.reasoning,
      state.preferences.enabled,
      others,
    ]),
  );
  const stopDischarge = motion.stop;
  useEffect(() => {
    if (!others) return;
    const document = root.current!.ownerDocument;
    const outside = (event: MouseEvent) => {
      const path = event.composedPath();
      if (
        !path.includes(picker.current!) &&
        !path.includes(pickerToggle.current!) &&
        !path.includes(pickerActions.current!)
      )
        setOthers(false);
    };
    const escape = (event: KeyboardEvent) => {
      if (event.key !== 'Escape' || event.isComposing || resize.current) return;
      event.stopPropagation();
      feedback.keyboard();
      restorePickerFocus.current = true;
      setOthers(false);
    };
    // Wait for the click: closing on pointerdown can move a wrapping header tab before release.
    document.addEventListener('click', outside, true);
    document.addEventListener('keydown', escape, true);
    picker.current?.querySelector<HTMLButtonElement>('.model-tile')?.focus({ preventScroll: true });
    return () => {
      document.removeEventListener('click', outside, true);
      document.removeEventListener('keydown', escape, true);
    };
  }, [others]);
  const resize = useRef<{
    pointer: number;
    x: number;
    y: number;
    moved: boolean;
    width: number;
    value: number;
    scale: number;
  } | null>(null);
  const restoredReading = useRef(false);
  const prefs = state.preferences;
  const statusNotice =
    hasNotice || busy
      ? null
      : !prefs.enabled
        ? modelNotice('模型切换已停用，请在设置页开启。')
        : s.status === 'busy' || s.status === 'ready' || (s.status === 'waiting' && s.models.length)
          ? null
          : modelNotice(s.message);
  const emptyMessage =
    hasNotice || statusNotice || s.status === 'busy'
      ? ''
      : tr(s.status === 'waiting' ? '正在读取模型…' : '暂无可用模型');
  const scopedPresets = prefs.presets.filter(
    (preset) => preset.agent === 'codex' && !preset.catalogPin,
  );
  const presetTags = scopedPresets.map((preset) => modelPresetTag(preset, s.models));
  const currentModel = s.models.find((model) => model.id === s.current?.model);
  const snapshotReady = isSnapshotCurrent();
  const allowed =
    snapshotReady && !!targetId && ['ready', 'waiting'].includes(s.status) && prefs.enabled;
  const apply = async (
    selection: Selection,
    options: { preserveSpeed?: boolean; exitPersistent?: boolean } = {},
    snapshot = s,
  ) => {
    if (!isSnapshotCurrent()) return null;
    return action(
      {
        target: snapshot.target,
        expectedRevision: snapshot.revision,
        selection,
        preserveSpeed: options.preserveSpeed ?? false,
        ...(options.exitPersistent && { exitPersistent: true }),
      },
      'apply',
    );
  };
  // 一次只发一笔写入。忙时把最后一次点选留在当前视图，成功回读后才可接续。
  type Choice = {
    selection: Selection;
    preserveSpeed?: boolean;
    exitPersistent?: boolean;
    button: HTMLButtonElement;
    pointer: boolean;
  };
  const switching = useRef<{ next?: Choice } | null>(null);
  useLayoutEffect(
    () => () => {
      switching.current = null;
    },
    [targetId, active, snapshotReady, prefs.enabled],
  );
  const choiceLocked = busy && !switching.current;
  const choose = async (first: Choice) => {
    if (!allowed || !active || !isSnapshotCurrent()) return;
    if (switching.current) {
      switching.current.next = first;
      return;
    }
    const run: { next?: Choice } = {};
    switching.current = run;
    try {
      let choice = first;
      let snapshot = s;
      while (true) {
        const { selection, preserveSpeed, exitPersistent, button, pointer } = choice;
        const result = (await apply(
          selection,
          { preserveSpeed, exitPersistent },
          snapshot,
        )) as ModelState | null;
        if (!result || switching.current !== run || !isSnapshotCurrent()) break;
        snapshot = result.snapshot;
        const next = run.next;
        if (!next) {
          feedback.confirm(result, button, pointer);
          break;
        }
        run.next = undefined;
        const current = snapshot.current;
        if (
          !current ||
          snapshot.status !== 'ready' ||
          snapshot.source !== s.source ||
          modelTarget(snapshot) !== targetId ||
          !snapshot.revision ||
          result.revision !== state.revision ||
          !result.preferences.enabled ||
          !next.button.isConnected ||
          next.button.closest('[inert]')
        )
          break;
        // 重复点击不重放，尤其不能把持续模式的选择反转成退出。
        const sameGrade =
          current.model === next.selection.model && current.reasoning === next.selection.reasoning;
        if (next.exitPersistent && !sameGrade) break;
        if (
          !next.exitPersistent &&
          (next.preserveSpeed ? sameGrade : sameModelSelection(current, next.selection))
        )
          break;
        choice = next;
      }
    } finally {
      if (switching.current === run) switching.current = null;
    }
  };
  const selectSpeed = async (speed: ModelSpeed, doubleClick = false) => {
    if (
      !allowed ||
      busy ||
      !s.current ||
      speed === s.current.speed ||
      !supportsModelSpeed(currentModel, speed)
    )
      return;
    const discharge =
      (speed === 'fast' && s.current.speed === 'standard') || (speed === 'ultrafast' && doubleClick)
        ? speed
        : null;
    if (!discharge) stopDischarge();
    const selection = { ...s.current, speed };
    const request = apply(selection);
    if (discharge)
      await motion.start(
        discharge,
        request.then((result) => {
          const actual = (result as ModelState | null)?.snapshot?.current;
          return (
            actual?.speed === speed &&
            actual.model === selection.model &&
            actual.reasoning === selection.reasoning
          );
        }),
      );
    else await request;
  };
  const save = (patch: object) => action({ revision: state.revision, patch }, 'preferences');
  const addPreset = async () => {
    if (busy || !allowed || !s.current || !isSnapshotCurrent()) return;
    closeTools();
    setOthers(false);
    const preset = {
      id: crypto.randomUUID(),
      name: uniquePresetName(
        s.models.find((m) => m.id === s.current?.model)?.label || s.current.model,
        scopedPresets,
        s.current.speed,
        'codex',
      ),
      selection: { ...s.current },
      agent: 'codex',
    };
    const result = await save({ presets: [...prefs.presets, preset] });
    if (result !== null) setPresetDraft(null);
  };
  const saveWidth = async (width: number) => {
    try {
      await save({ modelColumnWidth: width });
    } finally {
      setColumnWidth(null);
    }
  };
  const valid = (selection: Selection) =>
    s.models.some(
      (m) =>
        m.id === selection.model &&
        (m.reasoning.includes(selection.reasoning) ||
          (!m.reasoning.length && !selection.reasoning)) &&
        supportsModelSpeed(m, selection.speed),
    );
  const modelOrder = orderedModelIds(s.models, prefs);
  const models = modelOrder.flatMap((id) => {
    const model = s.models.find((m) => m.id === id);
    return model ? [model] : [];
  });
  const fixedModels = models.filter(
    (model) =>
      prefs.pinned.includes(model.id) ||
      prefs.presets.some(
        (preset) =>
          preset.catalogPin && preset.agent === 'codex' && preset.selection.model === model.id,
      ),
  );
  const hiddenLevels = prefs.hiddenReasoningLevels ?? [];
  const showPersistent = prefs.showPersistent !== false;
  const persistent = s.current?.reasoning === 'persistent';
  const hiddenCurrent =
    s.current && (persistent ? !showPersistent : hiddenLevels.includes(s.current.reasoning))
      ? s.current
      : null;
  const visible = fixedModels.length
    ? [...fixedModels]
    : s.current
      ? models.filter((m) => m.id === s.current?.model)
      : models;
  // A preset can activate an unpinned model. Show its hidden level without changing favorites.
  if ((hiddenCurrent || persistent) && currentModel && !visible.includes(currentModel))
    visible.unshift(currentModel);
  const boundPreset = (model: ModelState['snapshot']['models'][number]) =>
    prefs.presets.find(
      (p) => p.catalogPin && p.agent === 'codex' && p.selection.model === model.id,
    );
  const toggleModel = async (model: ModelState['snapshot']['models'][number]) => {
    if (!isSnapshotCurrent()) return null;
    const preset = boundPreset(model);
    const wasPinned = prefs.pinned.includes(model.id) || !!preset;
    return save({
      pinned: wasPinned
        ? prefs.pinned.filter((id) => id !== model.id)
        : [...prefs.pinned, model.id],
      ...(preset
        ? {
            presets: prefs.presets.filter(
              (p) => !(p.catalogPin && p.agent === 'codex' && p.selection.model === model.id),
            ),
          }
        : {}),
    });
  };
  const groups = groupedModels(models, prefs);
  const dragType = 'application/x-palboo-model';
  const columns = reasoningLevels(visible, showPersistent).filter(
    (level) => level === 'persistent' || !hiddenLevels.includes(level),
  );
  // 按实际表头文字保留思考列的可读宽度，不用最长标题把每一列都撑宽。
  useLayoutEffect(() => {
    const node = matrix.current;
    if (!node) return;
    const labels = [
      ...(headings.current?.querySelectorAll<HTMLElement>('[data-reasoning-label]') || []),
    ];
    const measure = () => {
      if (!node.clientWidth || (columns.length && !headings.current?.offsetWidth)) return;
      const widths = labels.map((label) => Math.max(28, label.offsetWidth + 12));
      const available = node.clientWidth;
      setMetrics((previous) =>
        previous.available === available &&
        previous.widths.length === widths.length &&
        widths.every((w, i) => w === previous.widths[i])
          ? previous
          : { available, widths },
      );
    };
    const observer = new ResizeObserver(measure);
    observer.observe(node);
    labels.forEach((label) => observer.observe(label));
    measure();
    return () => observer.disconnect();
  }, [columns.join('|'), others]);
  const widths = columns.length ? columns.map((_, i) => metrics.widths[i] || 52) : [28];
  const reasoningWidth = widths.reduce((sum, width) => sum + width, 0) + (widths.length - 1) * 4;
  const naturalNameWidth = Math.max(
    140,
    ...visible.map((m) => {
      const full = label(m.label);
      const [primary = '', ...rest] = full.split(' · ');
      const route = rest.join(' · ');
      const duplicate = models.some((other) => other.id !== m.id && other.label === m.label)
        ? m.id
        : '';
      return Math.max(
        estimateTextWidth(primary),
        route ? estimateTextWidth(route) : 0,
        duplicate ? estimateTextWidth(duplicate) : 0,
      );
    }),
  );
  const defaultNameWidth = Math.min(224, naturalNameWidth);
  const intrinsicNameWidth = Math.max(196, Math.min(340, naturalNameWidth + 36));
  const maxNameWidth = metrics.available
    ? Math.max(100, Math.min(560, Math.floor(metrics.available - 16 - reasoningWidth)))
    : 560;
  const clampWidth = (width: number) => Math.max(100, Math.min(maxNameWidth, Math.round(width)));
  const savedNameWidth = prefs.modelColumnWidth;
  const nameWidth = clampWidth(columnWidth ?? savedNameWidth ?? defaultNameWidth);
  useLayoutEffect(() => {
    const node = matrix.current;
    // Initial fallback column widths are replaced after measuring the heading.
    // Restoring sooner clamps the saved offset and the resulting scroll event
    // overwrites it before the final matrix width is available.
    if (!node || others || !metrics.available || restoredReading.current) return;
    node.scrollLeft = reading.modelLeft || 0;
    restoredReading.current = node.scrollWidth - node.clientWidth >= (reading.modelLeft || 0);
  }, [metrics.available, nameWidth, widths.join('|'), reading, others]);
  useLayoutEffect(() => {
    const node = matrix.current;
    if (!node) return;
    const takeOver = () => {
      restoredReading.current = true;
      reading.modelLeft = node.scrollLeft;
    };
    for (const event of ['wheel', 'pointerdown', 'keydown', 'touchstart'])
      node.addEventListener(event, takeOver, { passive: true });
    return () => {
      for (const event of ['wheel', 'pointerdown', 'keydown', 'touchstart'])
        node.removeEventListener(event, takeOver);
    };
  }, [reading, others]);
  const rows = (items: typeof models) =>
    items.map((m) => (
      <div
        className="model-row"
        data-model-row={m.id}
        data-drop={drop.startsWith(`${m.id}:`) ? drop.split(':').at(-1) : undefined}
        key={m.id}
        onDragOver={(event) => {
          if (busy || !prefs.enabled || !event.dataTransfer.types.includes(dragType)) return;
          event.preventDefault();
          event.stopPropagation();
          event.dataTransfer.dropEffect = 'move';
          const rect = event.currentTarget.getBoundingClientRect();
          setDrop(`${m.id}:${event.clientY < rect.y + rect.height / 2 ? 'before' : 'after'}`);
        }}
        onDragLeave={(event) => {
          if (!event.currentTarget.contains(event.relatedTarget as Node | null)) setDrop('');
        }}
        onDrop={(event) => {
          setDrop('');
          if (
            busy ||
            !prefs.enabled ||
            !isSnapshotCurrent() ||
            !event.dataTransfer.types.includes(dragType)
          )
            return;
          event.preventDefault();
          event.stopPropagation();
          const id = event.dataTransfer.getData(dragType);
          if (
            id === m.id ||
            !models.some((model) => model.id === id) ||
            !fixedModels.some((item) => item.id === id)
          )
            return;
          const next = modelOrder.filter((item) => item !== id);
          const rect = event.currentTarget.getBoundingClientRect();
          next.splice(
            next.indexOf(m.id) + (event.clientY >= rect.y + rect.height / 2 ? 1 : 0),
            0,
            id,
          );
          void save({ modelOrder: next });
        }}
      >
        <div className="model-name">
          <strong
            draggable={!busy && prefs.enabled && snapshotReady && fixedModels.includes(m)}
            onDragStart={(event) => {
              event.stopPropagation();
              event.dataTransfer.setData(dragType, m.id);
              event.dataTransfer.effectAllowed = 'move';
            }}
            onDragEnd={() => setDrop('')}
          >
            <span>{label(m.label).split(' · ')[0]}</span>
            {hiddenCurrent?.model === m.id && (
              <small className="model-current-level">
                {' '}
                ·{' '}
                {hiddenCurrent.reasoning === 'persistent'
                  ? tr('持续模式')
                  : label(hiddenCurrent.reasoning)}
              </small>
            )}
            {m.label.includes(' · ') && (
              <span className="model-route">{m.label.split(' · ').slice(1).join(' · ')}</span>
            )}
            {models.some((other) => other.id !== m.id && other.label === m.label) && (
              <small className="model-route">{m.id}</small>
            )}
          </strong>
        </div>
        <div className="model-choices">
          {columns.map((reasoning) => {
            const isPersistent = reasoning === 'persistent';
            const choice = isPersistent ? tr('持续模式') : label(reasoning) || tr('选择');
            const supported =
              m.reasoning.includes(reasoning) || (!m.reasoning.length && !reasoning);
            const selected =
              supported && s.current?.model === m.id && s.current.reasoning === reasoning;
            const resetsSpeed = supported && s.current && !supportsModelSpeed(m, s.current.speed);
            return (
              <button
                key={reasoning}
                type="button"
                disabled={choiceLocked || !allowed || !active || !supported}
                aria-label={tr('{{value1}} · {{value2}}', {
                  value1: label(m.label),
                  value2: choice,
                })}
                data-model={m.id}
                data-reasoning={reasoning}
                data-choice-label={choice}
                aria-pressed={selected}
                aria-description={resetsSpeed ? tr('切换后使用标准速度') : undefined}
                title={isPersistent ? choice : resetsSpeed ? tr('切换后使用标准速度') : undefined}
                onClick={async (event) => {
                  const button = event.currentTarget;
                  const pointer = event.detail > 0;
                  await choose({
                    selection: { model: m.id, reasoning, speed: 'standard' },
                    preserveSpeed: true,
                    exitPersistent: isPersistent && selected,
                    button,
                    pointer,
                  });
                }}
              >
                {supported ? (selected ? '●' : '○') : '—'}
              </button>
            );
          })}
        </div>
      </div>
    ));
  const replaceWith =
    presetDraft &&
    !presetDraft.creating &&
    allowed &&
    s.current &&
    s.status === 'ready' &&
    valid(s.current) &&
    (s.current.model !== presetDraft.selection.model ||
      s.current.reasoning !== presetDraft.selection.reasoning ||
      s.current.speed !== presetDraft.selection.speed)
      ? s.current
      : null;
  const presetEditor = presetDraft && (
    <form
      key={presetDraft.id}
      className="model-preset-editor model-preset-surface"
      aria-label={presetDraft.creating ? tr('保存模型预设') : tr('重命名模型预设')}
      onSubmit={async (event) => {
        event.preventDefault();
        const requestedName = presetDraft.name.trim();
        if (busy || !prefs.enabled || !requestedName) return;
        const name = uniquePresetName(
          requestedName,
          prefs.presets.filter((p) => !p.catalogPin && p.id !== presetDraft.id),
          presetDraft.selection.speed,
          presetDraft.agent,
        );
        const preset = {
          id: presetDraft.id,
          name,
          selection: presetDraft.selection,
          ...(presetDraft.agent ? { agent: presetDraft.agent } : {}),
        };
        const result = await save({
          presets: presetDraft.creating
            ? [...prefs.presets, preset]
            : prefs.presets.map((item) =>
                item.id === preset.id
                  ? {
                      ...item,
                      name,
                      selection: presetDraft.replaceSelection ? preset.selection : item.selection,
                    }
                  : item,
              ),
        });
        if (result !== null) setPresetDraft(null);
      }}
      onKeyDown={(event) => {
        if (event.key === 'Escape') {
          event.stopPropagation();
          if (event.nativeEvent.isComposing) return;
          event.preventDefault();
          if (!busy) setPresetDraft(null);
        }
      }}
    >
      {prefs.presets.some(
        (p) => p.id === presetDraft.id && p.selection.model !== presetDraft.selection.model,
      ) && (
        <span className="model-preset-target">
          {s.models.find((m) => m.id === presetDraft.selection.model)?.label ||
            presetDraft.selection.model}
        </span>
      )}
      {['fast', 'ultrafast'].includes(presetDraft.selection.speed) && (
        <ModelSpeedIcon speed={presetDraft.selection.speed} />
      )}
      <input
        aria-label={tr('预设名称')}
        placeholder={tr('预设名称')}
        autoFocus
        maxLength={256}
        value={presetDraft.name}
        disabled={busy || !prefs.enabled}
        onChange={(event) => setPresetDraft({ ...presetDraft, name: event.target.value })}
      />
      {presetReasoning(presetDraft.selection.reasoning)}
      <button
        type="submit"
        aria-label={tr('保存')}
        disabled={busy || !prefs.enabled || !presetDraft.name.trim()}
      >
        {icon('check')}
      </button>
      <button
        type="button"
        aria-label={tr('取消')}
        disabled={busy}
        onClick={() => setPresetDraft(null)}
      >
        {icon('close')}
      </button>
      {replaceWith && (
        <button
          type="button"
          className="model-preset-replace"
          disabled={busy}
          onClick={() => {
            if (isSnapshotCurrent())
              setPresetDraft({
                ...presetDraft,
                replaceSelection: true,
                selection: { ...replaceWith },
              });
          }}
        >
          <span>
            {tr('使用当前配置')} ·{' '}
            {presetLabel(currentModel?.label || replaceWith.model, replaceWith)}
          </span>
        </button>
      )}
    </form>
  );
  const allButton = (
    <button
      ref={pickerToggle}
      className="model-icon-button model-picker-toggle"
      data-model-picker
      aria-label={tr('所有模型')}
      title={tr('所有模型')}
      aria-expanded={others}
      onClick={() => {
        if (!others) {
          setBrowserHeight(Math.max(300, main.current?.offsetHeight || 0));
          restoredReading.current = false;
        }
        setPresetDraft(null);
        setOthers(!others);
      }}
    >
      {icon('catalog')}
    </button>
  );
  const presetControls = (
    <div
      className="model-preset-actions"
      data-in-header={headerActions ? '' : undefined}
      hidden={others}
    >
      <button
        className="model-icon-button model-preset-edit"
        aria-label={tr('编辑预设')}
        title={tr('编辑预设')}
        aria-pressed={tools}
        style={
          headerActions && tools
            ? { background: 'color-mix(in srgb, currentColor 8%, transparent)' }
            : undefined
        }
        disabled={busy || !scopedPresets.length}
        onClick={() => {
          setTools((reading.modelTools = !tools));
          if (tools) setPresetDraft(null);
        }}
      >
        {icon('pencil')}
      </button>
      <button
        className="model-icon-button model-preset-add"
        aria-label={tr('添加预设')}
        title={tr('添加预设')}
        disabled={busy || !allowed || !s.current}
        onClick={addPreset}
      >
        {icon('bookmark')}
      </button>
      {allButton}
    </div>
  );
  const catalogControls = (
    <div className="model-picker-actions" ref={pickerActions} data-model-catalog-actions>
      {headerActions && (
        <style>{`
          [data-model-catalog-actions] { display: inline-flex; align-items: center; gap: 4px; margin: 0; }
          [data-model-catalog-actions] > button { display: grid; place-items: center; flex: none; width: 28px; height: 28px; min-width: 28px; min-height: 28px; padding: 5px; border: 0; border-radius: 6px; color: inherit; background: transparent; cursor: pointer; }
          [data-model-catalog-actions] > button:hover:not(:disabled) { background: color-mix(in srgb, currentColor 8%, transparent); }
          [data-model-catalog-actions] > button:disabled { opacity: .45; cursor: default; }
          [data-model-catalog-actions] svg { display: block; width: 18px; height: 18px; }
        `}</style>
      )}
      <button
        className="model-icon-button"
        data-refresh="model"
        style={{ '--feature-refresh-opacity': 1 } as CSSProperties}
        aria-label={tr('刷新可用模型')}
        disabled={busy || !prefs.enabled}
        onClick={() => void action({}, 'refresh')}
      >
        {icon('refresh')}
      </button>
      <button
        className="model-icon-button"
        aria-label={tr('关闭所有模型')}
        onClick={() => {
          restorePickerFocus.current = true;
          setOthers(false);
        }}
      >
        {icon('close')}
      </button>
    </div>
  );
  return (
    <section
      ref={root}
      className="feature-model"
      data-source="codex"
      aria-busy={busy || s.status === 'busy'}
      onPointerDownCapture={feedback.pointer}
      onKeyDown={(event) => {
        feedback.keyboard();
        if (event.key === 'Escape' && !event.nativeEvent.isComposing && tools) {
          event.stopPropagation();
          closeTools();
        }
      }}
      style={
        {
          '--name-width': `${nameWidth}px`,
          '--intrinsic-name-width': `${intrinsicNameWidth}px`,
          '--model-browser-height': `${browserHeight}px`,
          '--columns': Math.max(1, columns.length),
          '--reasoning-min-width': `${reasoningWidth}px`,
          '--reasoning-columns': widths.map((width) => `minmax(${width}px, 1fr)`).join(' '),
        } as CSSProperties
      }
    >
      <style>{presetMaterial}</style>
      {statusNotice && (
        <ModelFeedback
          notice={statusNotice}
          onRefresh={busy || !prefs.enabled ? undefined : () => void action({}, 'refresh')}
        />
      )}
      {headerActions &&
        createPortal(
          <>
            <style>{`
              .model-preset-actions[data-in-header] { display: flex; flex: none; }
              .model-preset-actions[data-in-header][hidden] { display: none; }
              .model-preset-actions[data-in-header] > button { display: grid; place-items: center; flex: none; width: 32px; height: 32px; padding: 7px; border: 0; background: transparent; }
              .model-preset-actions[data-in-header] > button:enabled { cursor: pointer; }
              .model-preset-actions[data-in-header] svg { display: block; width: 18px; height: 18px; }
            `}</style>
            {presetControls}
            {others && catalogControls}
          </>,
          headerActions,
        )}
      <div className="model-main" ref={main} data-view={others ? 'all' : 'favorites'}>
        <div className="model-home" ref={favorites} aria-hidden={others} inert={others}>
          <div className="model-toolbar">
            <section className="model-collections" aria-label={tr('收藏')}>
              <div className="model-presets" data-editing={tools}>
                {presetTags.map(({ preset: p, modelName, showDetails }) => (
                  <div className="model-preset-tag" key={p.id}>
                    {presetDraft?.id === p.id && !presetDraft.creating ? (
                      presetEditor
                    ) : (
                      <button
                        className="model-preset-choice model-preset-surface"
                        disabled={tools ? busy : choiceLocked}
                        aria-disabled={!tools && (!allowed || !valid(p.selection))}
                        aria-label={presetLabel(p.name, p.selection)}
                        aria-description={tools ? tr('点击重命名') : undefined}
                        title={presetLabel(modelName, p.selection)}
                        aria-pressed={
                          s.current?.model === p.selection.model &&
                          s.current.reasoning === p.selection.reasoning &&
                          s.current.speed === p.selection.speed
                        }
                        onClick={async (event) => {
                          if (tools) renamePreset(p);
                          else if (allowed && valid(p.selection)) {
                            const button = event.currentTarget;
                            const pointer = event.detail > 0;
                            await choose({ selection: p.selection, button, pointer });
                          }
                        }}
                      >
                        {showDetails && ['fast', 'ultrafast'].includes(p.selection.speed) && (
                          <ModelSpeedIcon speed={p.selection.speed} />
                        )}
                        <span className="model-preset-name">
                          {p.name}
                          {showDetails &&
                            p.selection.reasoning !== 'persistent' &&
                            presetReasoning(p.selection.reasoning, true)}
                        </span>
                        {showDetails &&
                          p.selection.reasoning === 'persistent' &&
                          icon('model-persistent')}
                      </button>
                    )}
                    {tools && (
                      <button
                        className="model-preset-delete"
                        aria-label={tr('删除预设 {{value1}}', { value1: p.name })}
                        disabled={busy}
                        onClick={async () => {
                          const result = await save({
                            presets: prefs.presets.filter((item) => item.id !== p.id),
                          });
                          if (result !== null) {
                            if (presetDraft?.id === p.id) setPresetDraft(null);
                            if (scopedPresets.length === 1) closeTools();
                          }
                        }}
                      >
                        {icon('close')}
                      </button>
                    )}
                  </div>
                ))}
                {presetDraft?.creating && presetEditor}
              </div>
            </section>
            {!headerActions && presetControls}
          </div>
          <div
            className="model-scroll model-favorites"
            ref={matrix}
            onScroll={(event) => {
              const node = event.currentTarget;
              node.toggleAttribute('data-scrolled', node.scrollTop > 0);
              if (restoredReading.current && node.clientWidth) reading.modelLeft = node.scrollLeft;
            }}
          >
            <div className="model-matrix">
              <div className="model-intrinsic-width" data-intrinsic-width hidden />
              <ModelHeading
                matrix={matrix}
                headings={headings}
                nameWidth={nameWidth}
                widths={widths}
                hidden={others}
              >
                <ModelSpeedControl
                  model={currentModel}
                  active={s.current?.speed}
                  revision={s.revision}
                  nameWidth={nameWidth}
                  disabled={
                    busy || motion.phase !== 'idle' || !allowed || !s.current || others || dragging
                  }
                  surfaceActive={active && !others}
                  motion={motion}
                  select={selectSpeed}
                />
                <div
                  className="model-choices"
                  style={{
                    gridTemplateColumns: widths.map((width) => `minmax(${width}px, 1fr)`).join(' '),
                  }}
                >
                  {columns.map((c) =>
                    c === 'ultra' ? (
                      <UltraHeading key={c} active={active && !others} />
                    ) : c === 'persistent' ? (
                      <span key={c} title={tr('持续模式')} aria-label={tr('持续模式')} role="img">
                        <span data-reasoning-label className="model-persistent-heading">
                          {icon('model-persistent')}
                        </span>
                      </span>
                    ) : (
                      <span key={c}>
                        <span data-reasoning-label>{label(c) || tr('选择')}</span>
                      </span>
                    ),
                  )}
                </div>
              </ModelHeading>
              <div className="model-primary">
                <button
                  type="button"
                  className="model-column-resize"
                  aria-label={tr('调整模型名称宽度')}
                  aria-description={tr('左右拖动或方向键调整，当前 {{nameWidth}}px', {
                    nameWidth: nameWidth,
                  })}
                  data-column-min={100}
                  data-column-max={maxNameWidth}
                  data-column-width={nameWidth}
                  aria-disabled={busy}
                  tabIndex={busy ? -1 : 0}
                  data-resizing={!!resize.current}
                  data-dragging={dragging}
                  onPointerDown={(event) => {
                    if (event.button !== 0 || busy || resize.current) return;
                    event.preventDefault();
                    event.stopPropagation();
                    event.currentTarget.focus({ preventScroll: true });
                    stopDischarge();
                    setDragging(false);
                    resize.current = {
                      pointer: event.pointerId,
                      x: event.clientX,
                      y: event.clientY,
                      moved: false,
                      scale:
                        matrix.current!.getBoundingClientRect().width /
                          matrix.current!.offsetWidth || 1,
                      width: nameWidth,
                      value: nameWidth,
                    };
                    event.currentTarget.setPointerCapture(event.pointerId);
                    setColumnWidth(nameWidth);
                  }}
                  onPointerMove={(event) => {
                    const drag = resize.current;
                    if (!drag || drag.pointer !== event.pointerId) return;
                    const dx = event.clientX - drag.x;
                    const dy = event.clientY - drag.y;
                    if (!drag.moved && (Math.abs(dx) < 2 || Math.abs(dx) < Math.abs(dy))) return;
                    if (!drag.moved) setDragging(true);
                    drag.moved = true;
                    drag.value = clampWidth(drag.width + (event.clientX - drag.x) / drag.scale);
                    setColumnWidth(drag.value);
                  }}
                  onPointerUp={(event) => {
                    const drag = resize.current;
                    if (!drag || drag.pointer !== event.pointerId) return;
                    setDragging(false);
                    resize.current = null;
                    event.currentTarget.releasePointerCapture(event.pointerId);
                    if (drag.value !== drag.width) void saveWidth(drag.value);
                    else setColumnWidth(null);
                  }}
                  onLostPointerCapture={() => {
                    if (!resize.current) return;
                    setDragging(false);
                    resize.current = null;
                    setColumnWidth(null);
                  }}
                  onKeyDown={(event) => {
                    if (event.key === 'Escape' && resize.current) {
                      event.stopPropagation();
                      setDragging(false);
                      event.currentTarget.releasePointerCapture(resize.current.pointer);
                      resize.current = null;
                      setColumnWidth(null);
                      return;
                    }
                    if (busy || resize.current || !['ArrowLeft', 'ArrowRight'].includes(event.key))
                      return;
                    event.preventDefault();
                    event.stopPropagation();
                    const width = clampWidth(nameWidth + (event.key === 'ArrowLeft' ? -16 : 16));
                    if (width === nameWidth) return;
                    setColumnWidth(width);
                    void saveWidth(width);
                  }}
                >
                  <span className="model-divider-line" />
                </button>
                <SpeedDischarge motion={motion} />

                {rows(visible)}
                {!hasNotice &&
                  !statusNotice &&
                  visible.length > 0 &&
                  !columns.length &&
                  visible.some((m) => m.reasoning.some((level) => level !== 'persistent')) && (
                    <p className="model-empty-favorites" role="status">
                      {tr('请在「模型切换」设置中勾选这些模型支持的思考等级。')}
                    </p>
                  )}
                {!hasNotice && !statusNotice && !!models.length && !visible.length && (
                  <p className="model-empty-favorites">{tr('在目录中固定常用模型')}</p>
                )}
                {!models.length && emptyMessage && <p role="status">{emptyMessage}</p>}
              </div>
            </div>
          </div>
        </div>
        {others && (
          <div className="model-picker" ref={picker} role="region" aria-label={tr('所有模型')}>
            {!headerActions && catalogControls}
            <div className="model-other-list">
              {groups.map((group) => (
                <section
                  className="model-group"
                  data-model-group={group.id}
                  key={group.id}
                  aria-label={group.name}
                >
                  <h3>{group.name}</h3>
                  <div className="model-tiles">
                    {group.models.map((m) => (
                      <button
                        className="model-tile"
                        key={m.id}
                        data-model-tile={m.id}
                        aria-label={m.label}
                        aria-pressed={!!boundPreset(m) || prefs.pinned.includes(m.id)}
                        disabled={busy || !prefs.enabled || !snapshotReady}
                        onClick={async (event) => {
                          const button = event.currentTarget;
                          const pointer = event.detail > 0;
                          const result = await toggleModel(m);
                          feedback.confirm(result, button, pointer);
                          if (button.isConnected) button.focus({ preventScroll: true });
                        }}
                      >
                        <span>{m.label}</span>
                        {models.some((other) => other.id !== m.id && other.label === m.label) && (
                          <small className="model-route">{m.id}</small>
                        )}
                      </button>
                    ))}
                  </div>
                </section>
              ))}
              {!models.length && emptyMessage && <p role="status">{emptyMessage}</p>}
            </div>
          </div>
        )}
      </div>
    </section>
  );
}
