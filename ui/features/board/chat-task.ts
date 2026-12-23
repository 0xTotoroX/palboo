/* [INPUT]: The dragged list scopes and the current reminder section membership.
 * [OUTPUT]: An optional introduction, Markdown tasks and scoped image references, never file bytes.
 * [POS]: Format only on drag start. The receiver omits the introduction for existing drafts.
 * [PROTOCOL]: Keep board/AGENTS.md in sync. */
import { tr } from '../../shared/i18n.js';
import type { composerDrag } from '../../shared/composer-drag';
import { taskGroup, type Task, type TaskState } from './api';
import { listSections, type BoardList } from './apple-lists';
import { imageIds } from './native-tasks';

type ListScope = { list: BoardList; tasks: Task[] };

export function activeTask(task: Task) {
  return taskGroup(task) !== 'done' && !task.remoteMissing && !task.conflict;
}

function bullet({ fields }: Task, indent: string) {
  // Keep the original wording and whitespace, including indentation inside multiline notes.
  return [fields.title, fields.notes]
    .filter(Boolean)
    .flatMap((part) => part.split(/\r\n?|\n/))
    .map((text, index) => indent + (index === 0 ? '- ' : '  ') + text)
    .join('\n');
}

function taskRows(tasks: Task[]) {
  const ids = new Set(tasks.map((task) => task.id));
  const children = new Map<string, Task[]>();
  const roots: Task[] = [];
  for (const task of tasks) {
    const parent = task.fields.parentId;
    if (!parent || !ids.has(parent)) {
      roots.push(task);
      continue;
    }
    if (!children.has(parent)) children.set(parent, []);
    children.get(parent)!.push(task);
  }
  return roots
    .flatMap((task) => [
      bullet(task, ''),
      ...(children.get(task.id) ?? []).map((child) => bullet(child, '  ')),
    ])
    .join('\n');
}

function listMarkdown({ list, tasks }: ListScope, store: TaskState['store']) {
  const active = tasks.filter(activeTask);
  if (!active.length) return '';
  // Look up parents in the full list, even when only a child was selected.
  const { sections, unsectioned } = listSections(list, store, active);
  const blocks = ['## ' + list.title];
  if (unsectioned.length) blocks.push(taskRows(unsectioned));
  for (const section of sections) {
    if (section.tasks.length) blocks.push('### ' + section.title, taskRows(section.tasks));
  }
  return blocks.join('\n\n');
}

export function dragTasks(
  bindDrag: typeof composerDrag,
  store: TaskState['store'],
  enabled: boolean,
  collect: () => ListScope[],
  group?: string,
) {
  if (!enabled) return {};
  return bindDrag(() => {
    const scopes = collect();
    const task = scopes
      .map((scope) => listMarkdown(scope, store))
      .filter(Boolean)
      .join('\n\n');
    if (!task) return null;
    const images = scopes.flatMap((scope) =>
      scope.tasks.filter(activeTask).flatMap((t) =>
        (imageIds(store, t) ?? []).map((imageId) => ({
          imageId,
          id: t.id,
          remoteId: t.remote!.id,
          revision: store.revision,
        })),
      ),
    );
    return {
      ...(images.length && { images }),
      intro: group ? tr('请处理「{{title}}」中的待办。', { title: group }) : tr('请处理以下待办。'),
      task,
    };
  });
}
