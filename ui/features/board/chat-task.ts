/* [INPUT]: An active checklist item or titled collection.
 * [OUTPUT]: Ordered task instructions with notes and linked subtasks.
 * [POS]: Formatted only when a user starts dragging. */
import { tr } from '../../shared/i18n.js';
import type { composerDrag } from '../../shared/composer-drag';
import { taskGroup, type Task } from './api';

export function activeTask(task: Task) {
  return taskGroup(task) !== 'done' && !task.remoteMissing && !task.conflict;
}

export function dragTasks(
  bindDrag: typeof composerDrag,
  title: string,
  tasks: Task[] | (() => Task[]),
  enabled: boolean,
) {
  if (!enabled) return {};
  return bindDrag(() => {
    const active = (typeof tasks === 'function' ? tasks() : tasks).filter(activeTask);
    if (!active.length) return null;
    const children = new Map<string, Task[]>();
    for (const task of active) {
      const parent = task.fields.parentId;
      if (parent) {
        if (!children.has(parent)) children.set(parent, []);
        children.get(parent)!.push(task);
      }
    }
    const ids = new Set(active.map((task) => task.id));
    function line(task: Task, indentation: string) {
      return [task.fields.title, task.fields.notes.trim()]
        .filter(Boolean)
        .flatMap((part) => part.split(/\r?\n/))
        .map((text, index) => `${indentation}${index === 0 ? '- ' : '  '}${text}`)
        .join('\n');
    }
    const rows = active
      .filter((task) => !task.fields.parentId || !ids.has(task.fields.parentId))
      .flatMap((task) => [
        line(task, ''),
        ...(children.get(task.id) ?? []).map((child) => line(child, '  ')),
      ]);
    return { task: tr('请处理「{{title}}」中的待办。', { title }) + '\n\n' + rows.join('\n') };
  });
}
