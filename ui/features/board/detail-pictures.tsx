/* [INPUT]: A reminder's current attachment IDs, previews and the local edit session.
 * [OUTPUT]: A single staged set of additions and removals submitted with the task fields.
 * [POS]: Only handle pastes for the focused task, leaving child fields independent. No bytes in BoardView. */
import { useState, useEffect, useRef } from 'react';
import type { Task, TaskState, TaskRequest } from './api';
import { nativeCommand, nativeList, imageIds } from './native-tasks';
import { usePastedImages } from './pasted-images';
import { tr } from '../../shared/i18n.js';
import { Icon } from '../../shared/icons/react';

export function useDetailPictures() {
  const files = usePastedImages('detail', true);
  const [original, setOriginal] = useState<string[]>([]);
  const [removed, setRemoved] = useState<string[]>([]);
  const dirty = files.hasImages || removed.length > 0;
  function clear() {
    files.clear();
    setRemoved([]);
    setOriginal([]);
  }
  function add(ids: string[], images: File[]) {
    if (!dirty) setOriginal(ids);
    files.add(images);
  }
  function omit(ids: string[], id: string) {
    if (!dirty) setOriginal(ids);
    setRemoved((a) => [...a, id]);
  }
  async function submit(save: (patch: Record<string, unknown>) => Promise<unknown>) {
    if (!dirty) return !!(await save({}));
    return files.submit((pasted) =>
      save({
        expectedImages: original,
        ...(pasted.length ? { pastedImages: pasted } : {}),
        ...(removed.length ? { removedImages: removed } : {}),
      }),
    );
  }
  return { files, dirty, clear, original, removed, add, omit, undo: () => setRemoved([]), submit };
}

export function TaskPictures({
  task,
  store,
  request,
  disabled,
  readonly,
  changes,
  conflict,
}: {
  task: Task;
  store: TaskState['store'];
  request: TaskRequest;
  disabled: boolean;
  readonly: boolean;
  changes: ReturnType<typeof useDetailPictures>;
  conflict: boolean;
}) {
  const root = useRef<HTMLDivElement>(null);
  const pick = useRef<HTMLInputElement>(null);
  const [previews, setPreviews] = useState<Record<string, string>>({});
  const [error, setError] = useState('');
  const [retry, setRetry] = useState(0);
  const ids = imageIds(store, task);
  const list = nativeList(store, task);
  const key = JSON.stringify(ids);
  const read = useRef(request);
  read.current = request;
  useEffect(() => {
    let live = true;
    setPreviews({});
    setError('');
    async function load() {
      for (const imageId of ids ?? []) {
        if (!live) return;
        try {
          const result = await read.current<{ data: string; mime: string; imageId: string }>(
            'tasks/command',
            {
              ...nativeCommand(task, 'image', { imageId }),
              revision: store.revision,
            },
          );
          if (!live) return;
          if (result.mime !== 'image/png' || result.imageId !== imageId || !result.data)
            throw Error();
          setPreviews((before) => ({
            ...before,
            [imageId]: 'data:image/png;base64,' + result.data,
          }));
        } catch {
          if (live) setError(tr('部分图片尚不可用，请稍后重试。'));
        }
      }
    }
    void load();
    return () => {
      live = false;
    };
  }, [task.id, task.remote?.id, key, retry]);
  const { files, removed } = changes;
  const enabled = !readonly && !disabled && !conflict && !!ids && list?.canAdd === true;
  useEffect(() => {
    const form = root.current?.closest<HTMLElement>('.task-detail-layout');
    if (!enabled || !form || !ids) return;
    const paste = (event: ClipboardEvent) => {
      if (event.target instanceof Element && event.target.closest('.task-focused-children')) return;
      const pasted = Array.from(event.clipboardData?.files ?? []).filter((f) =>
        f.type.startsWith('image/'),
      );
      if (!pasted.length) return;
      event.preventDefault();
      event.stopPropagation();
      changes.add(ids, pasted);
    };
    form.addEventListener('paste', paste);
    return () => form.removeEventListener('paste', paste);
  });
  if (!changes.dirty && (!ids || (!ids.length && (!list?.canAdd || readonly)))) return null;
  const visible = (ids ?? []).filter((id) => !removed.includes(id));
  function tile(id: string, index: number, url: string | undefined, onRemove?: () => void) {
    return (
      <div className="task-picture" key={id}>
        {url ? (
          <img src={url} alt={tr('图片附件') + ' ' + (index + 1)} />
        ) : (
          <span>
            {tr('图片附件')} {index + 1}
          </span>
        )}
        {onRemove && (
          <button
            className="task-picture-remove"
            type="button"
            title={tr('移除图片')}
            aria-label={tr('移除图片') + ' ' + (index + 1)}
            disabled={disabled}
            onClick={onRemove}
          >
            <Icon name="close" />
          </button>
        )}
      </div>
    );
  }
  return (
    <div className="task-picture-area" ref={root}>
      <div className="task-pictures">
        {visible.map((id, i) =>
          tile(
            id,
            i,
            previews[id],
            ids && previews[id] && list?.canRemove && !readonly && !conflict
              ? () => changes.omit(ids, id)
              : undefined,
          ),
        )}
        {files.photos.map((photo, i) =>
          tile(photo.id, i + visible.length, photo.preview, () => files.remove(photo.id)),
        )}
        {list?.canAdd && !readonly && ids && (
          <>
            <input
              hidden
              type="file"
              multiple
              accept="image/png,image/jpeg,image/heic,image/gif,image/webp,image/tiff"
              ref={pick}
              onChange={(event) => {
                const images = Array.from(event.currentTarget.files ?? []);
                event.currentTarget.value = '';
                if (enabled) changes.add(ids, images);
              }}
            />
            <button
              className="task-picture-add"
              type="button"
              aria-label={tr('添加图片')}
              title={tr('添加图片')}
              disabled={!enabled}
              onClick={() => pick.current?.click()}
            >
              <Icon name="plus" />
            </button>
          </>
        )}
      </div>
      {removed.length > 0 && !conflict && (
        <div className="task-picture-hint" role="status">
          <span>{tr('保存时移除 {{count}} 张图片', { count: removed.length })}</span>
          <button type="button" disabled={disabled} onClick={changes.undo}>
            {tr('撤销移除')}
          </button>
        </div>
      )}
      {conflict && (
        <div className="task-picture-hint" role="alert">
          {tr('附件已变化，请核对后再保存。')}
          <button type="button" disabled={disabled} onClick={changes.clear}>
            {tr('放弃图片修改')}
          </button>
        </div>
      )}
      {files.error && (
        <div className="task-picture-hint" role="alert">
          {files.error}
        </div>
      )}
      {error && !conflict && (
        <div className="task-picture-hint" role="alert">
          {error}
          <button type="button" onClick={() => setRetry((n) => n + 1)}>
            {tr('重试')}
          </button>
        </div>
      )}
    </div>
  );
}
