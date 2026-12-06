/* [INPUT]: A task settings action and its source. [OUTPUT]: One feedback in the shared settings region. */
import { tr } from '../shared/i18n.js';
import { type TaskNotice } from '../features/board/feedback';
import { Button } from './components/ui/button';
import { NearbyFeedback } from './settings-feedback';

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
