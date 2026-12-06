/* [INPUT]: Authorized document identity and paginated local workbook API.
 * [OUTPUT]: Workbook request state, sheet/page selection and successful-read callback for recent navigation.
 * [POS]: Reader attachment view; does not evaluate formulas or change spreadsheet files.
 * [PROTOCOL]: 变更时更新此头部，然后检查 AGENTS.md。 */
import { useEffect, useRef, useState } from 'react';
import { read } from './api';
import { readerMessage } from './feedback';
import { WorkbookView, type Workbook } from './spreadsheet-view';
export async function readWorkbook(id: string, sheet = '', offset = 0, signal?: AbortSignal) {
  const workbook = await read<Workbook>('workbook', { id, sheet, offset }, signal);
  if (!Array.isArray(workbook?.sheets) || !Array.isArray(workbook.rows))
    throw new Error('invalid-reader-workbook');
  return workbook;
}
export function Spreadsheet({
  id,
  revision,
  initial,
  showFeedback = true,
  onRead,
}: {
  id: string;
  revision: number;
  initial?: { revision: number; workbook?: Workbook };
  showFeedback?: boolean;
  onRead?: (id: string) => void;
}) {
  const [sheet, setSheet] = useState('');
  const [offset, setOffset] = useState(0);
  const [workbook, setWorkbook] = useState<Workbook | null>(initial?.workbook || null);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(!initial?.workbook);
  const [retry, setRetry] = useState(0);
  const firstRequest = useRef(true);
  useEffect(() => {
    const seeded = firstRequest.current && initial?.workbook && initial.revision === revision;
    firstRequest.current = false;
    if (seeded) {
      onRead?.(id);
      return;
    }
    const controller = new AbortController();
    setBusy(true);
    setError('');
    void readWorkbook(id, sheet, offset, controller.signal)
      .then((value) => {
        if (!controller.signal.aborted) {
          setWorkbook(value);
          onRead?.(id);
        }
      })
      .catch((e) => {
        if (!controller.signal.aborted) setError(readerMessage(e, '无法读取表格'));
      })
      .finally(() => {
        if (!controller.signal.aborted) setBusy(false);
      });
    return () => controller.abort();
  }, [id, sheet, offset, revision, retry, onRead, initial]);
  return (
    <WorkbookView
      id={id}
      sheet={workbook?.sheet || sheet}
      offset={workbook?.offset ?? offset}
      workbook={workbook}
      error={showFeedback ? error : ''}
      busy={busy}
      showFeedback={showFeedback}
      retry={() => setRetry(retry + 1)}
      selectSheet={(value) => {
        setSheet(value);
        setOffset(0);
      }}
      selectOffset={setOffset}
    />
  );
}
