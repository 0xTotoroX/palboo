/* [INPUT]: Clipboard or picker files in one task editor, scoped by list and parent or by task ID.
 * [OUTPUT]: Removable previews before saving, and recovery for a failed Apple upload.
 * [POS]: No image bytes in the saved workbench view. See board/AGENTS.md. */
import { useState, useRef, type ClipboardEvent } from 'react';
import { tr } from '../../shared/i18n.js';
import { Icon } from '../../shared/icons/react';
import type { Task, TaskState } from './api';
import { imageIds } from './native-tasks';

type Photo = { id: string; size: number; url: Promise<string>; preview?: string };
type Draft = { photos: Photo[]; error?: string };
const empty: Draft = { photos: [] };
function read(file: File) {
  return new Promise<string>((resolve) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result));
    reader.onerror = reader.onabort = () => resolve('');
    reader.readAsDataURL(file);
  });
}

export function usePastedImages(key: string, enabled: boolean | undefined) {
  const [drafts, setDrafts] = useState<Record<string, Draft>>({});
  const current = drafts[key] ?? empty;
  const saving = useRef(false);
  const [loading, setLoading] = useState(false);
  function update(change: (d: Draft) => Draft) {
    setDrafts((old) => ({ ...old, [key]: change(old[key] ?? empty) }));
  }
  function clear() {
    update(() => empty);
  }
  function paste(event: ClipboardEvent<HTMLInputElement | HTMLTextAreaElement>) {
    if (enabled === undefined) return;
    const files = Array.from(event.clipboardData.files).filter((f) => f.type.startsWith('image/'));
    if (!files.length) return;
    event.preventDefault();
    event.stopPropagation();
    add(files);
  }
  function add(files: File[]) {
    if (saving.current || !files.length) return;
    if (!enabled) {
      update((d) => ({ ...d, error: tr('当前待办暂时无法接收图片。') }));
      return;
    }
    if (
      files.some((f) => !f.size || !f.type.startsWith('image/')) ||
      files.length + current.photos.length > 16 ||
      [...current.photos, ...files].reduce((n, file) => n + file.size, 0) > 8 * 1024 * 1024
    ) {
      update((d) => ({ ...d, error: tr('每次最多粘贴 16 张图片，合计不超过 8 MB。') }));
      return;
    }
    const added = files.map((file) => ({
      id: crypto.randomUUID(),
      size: file.size,
      url: read(file),
    }));
    update((d) => ({ photos: [...d.photos, ...added] }));
    for (const photo of added)
      void photo.url.then((preview) => {
        update((d) =>
          d.photos.some((p) => p.id === photo.id)
            ? {
                photos: d.photos.map((p) => (p.id === photo.id ? { ...p, preview } : p)),
                error: preview ? d.error : tr('无法读取图片。'),
              }
            : d,
        );
      });
  }
  async function submit(save: (images: string[]) => Promise<unknown>) {
    if (saving.current) return false;
    if (!current.photos.length) return !!(await save([]));
    saving.current = true;
    setLoading(true);
    try {
      const urls = await Promise.all(current.photos.map((p) => p.url));
      if (urls.some((u) => !u)) return false;
      const saved = await save(urls.map((url) => url.split(',')[1]));
      if (saved) clear();
      return !!saved;
    } finally {
      saving.current = false;
      setLoading(false);
    }
  }
  function remove(id: string) {
    update((d) => ({ photos: d.photos.filter((p) => p.id !== id) }));
  }
  const tray =
    current.photos.length || current.error ? (
      <div className="task-paste-tray">
        {current.photos.map((p, i) => (
          <button
            key={p.id}
            type="button"
            disabled={loading}
            aria-label={tr('移除图片') + ' ' + (i + 1)}
            title={tr('移除图片')}
            onMouseDown={(e) => e.preventDefault()}
            onClick={() => remove(p.id)}
          >
            {p.preview ? (
              <img src={p.preview} alt={tr('图片附件') + ' ' + (i + 1)} />
            ) : (
              <span>…</span>
            )}
            <Icon name="close" />
          </button>
        ))}
        {current.error && <span role="alert">{current.error}</span>}
      </div>
    ) : null;
  return {
    paste,
    add,
    remove,
    ...current,
    submit,
    clear,
    tray,
    loading,
    hasImages: current.photos.length > 0,
  };
}

export function ImageProgress({
  task,
  store,
  command,
  busy,
}: {
  task: Task;
  store: TaskState['store'];
  command: (data: Record<string, unknown>) => Promise<unknown>;
  busy: boolean;
}) {
  const job = store.pendingImages?.[task.id];
  if (!job) return null;
  const ids = imageIds(store, task);
  const review = job.review || !store.inlineImagesEnabled || task.fields.completed;
  function act(action: 'retry' | 'discard') {
    if (!job) return;
    if (
      !confirm(
        tr(
          action === 'retry'
            ? '核对当前图片后，继续同步剩余的图片修改？'
            : '放弃尚未同步的图片修改？已同步的内容会保留。',
        ),
      )
    )
      return;
    void command({ op: 'reviewImages', action, id: task.id, batch: job.file, expectedImages: ids });
  }
  return (
    <div className="task-paste-progress" role="status">
      <span>
        {tr(review ? '图片待核对' : '图片待同步')} · {job.count - job.index}
      </span>
      {review && (
        <>
          {job.review && ids && !task.fields.completed && (
            <button type="button" disabled={busy} onClick={() => act('retry')}>
              {tr('重试')}
            </button>
          )}
          <button type="button" disabled={busy} onClick={() => act('discard')}>
            {tr('放弃图片修改')}
          </button>
        </>
      )}
    </div>
  );
}
