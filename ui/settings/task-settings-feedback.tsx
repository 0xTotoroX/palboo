/* [INPUT]: Task reads and actions in the feature switch and task settings.
 * [OUTPUT]: Inline read recovery and one operation notice.
 * [POS]: Task settings feedback. [PROTOCOL]: Keep settings/AGENTS.md in sync. */
import type { useTasks } from '../features/board/api';
import { tr } from '../shared/i18n.js';
import { type TaskNotice } from '../features/board/feedback';
import { Button } from './components/ui/button';
import { NearbyFeedback } from './settings-feedback';

export function TaskReadFeedback({
  tasks,
}: {
  tasks: Pick<ReturnType<typeof useTasks>, 'readError' | 'busy' | 'reload'>;
}) {
  if (!tasks.readError) return null;
  return (
    <p className="settings-description" role="alert">
      {tr(tasks.readError)}
      <Button
        type="button"
        variant="ghost"
        size="sm"
        disabled={tasks.busy}
        onClick={() => void tasks.reload()}
      >
        {tr('重新读取')}
      </Button>
    </p>
  );
}

export function TaskSettingsFeedback({
  notice,
  target,
  busy,
  review,
}: {
  notice: TaskNotice | null;
  target?: HTMLElement | null;
  busy: boolean;
  review: () => Promise<unknown>;
}) {
  if (!notice) return null;
  const content = (
    <div
      className={notice.failed ? 'settings-feedback settings-error' : 'settings-feedback'}
      role={notice.failed ? 'alert' : 'status'}
    >
      {tr(notice.text)}
      {notice.review && (
        <Button
          type="button"
          variant="ghost"
          size="sm"
          disabled={busy}
          onClick={() => void review()}
        >
          {tr('已核对，关闭提示')}
        </Button>
      )}
    </div>
  );
  return notice.review ? content : <NearbyFeedback target={target}>{content}</NearbyFeedback>;
}
