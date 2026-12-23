/* [INPUT]: 当前 Apple 群组身份、名称、原有操作和返回入口。
 * [OUTPUT]: ./ 当前群组路径，单击改名、新建列表和拖入聊天。
 * [POS]: 清单聚焦页标题行，见 board/AGENTS.md。
 * [PROTOCOL]: 群组选择由任务树处理，标题不创建菜单。 */
import type { ComponentProps } from 'react';
import type { composerDrag } from '../../shared/composer-drag';
import { tr } from '../../shared/i18n';
import { BoardHome } from './outline';
import { EditableTitle } from './editable-title';

type Props = Pick<ComponentProps<typeof EditableTitle>, 'title' | 'create' | 'rename'> & {
  label: string;
  groupKey: string;
  back: () => void;
  drag: ReturnType<typeof composerDrag>;
};

export function GroupPath({ label, groupKey, back, drag, title, create, rename }: Props) {
  return (
    <nav className="board-group-heading" aria-label={tr('大纲路径')}>
      <BoardHome back={back} />
      <EditableTitle branch title={title} rename={rename} create={create}>
        {(bindings) => (
          <button
            type="button"
            className="board-group-current"
            value={groupKey}
            aria-current="page"
            {...bindings}
            title={[label, bindings.title].filter(Boolean).join('\n')}
            {...drag}
          >
            <span>{label}</span>
          </button>
        )}
      </EditableTitle>
    </nav>
  );
}
