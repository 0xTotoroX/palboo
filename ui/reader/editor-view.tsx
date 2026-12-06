/* [INPUT]: Editor draft, save state and explicit edit callbacks.
 * [OUTPUT]: Shared Markdown editor controls, keyboard save and conflict feedback.
 * [POS]: Transport-free reader view; the website supplies only an in-memory adapter.
 * [PROTOCOL]: 变更时更新此头部，然后检查 AGENTS.md。 */
import { useRef, useState } from 'react';
import { FloatingFeedback } from '../shared/floating-feedback';
import { tr } from '../shared/i18n.js';
export type NoteEditorState = {
  text: string;
  status: string;
  failure: string;
  conflict: boolean;
  composing?: boolean;
  reloading?: boolean;
  change: (text: string) => void;
  compose: (composing: boolean) => void;
  finish: () => Promise<boolean>;
  flush: () => Promise<boolean>;
  reload: () => Promise<void>;
};
export function NoteEditor({ editor }: { editor: NoteEditorState }) {
  const input = useRef<HTMLTextAreaElement>(null);
  const [copyStatus, setCopyStatus] = useState('');
  const copied = copyStatus === '已复制';
  const message = copyStatus && !copied ? copyStatus : editor.failure;
  return (
    <section className="reader-editor">
      <div className="reader-edit-actions">
        <span role="status" aria-live="polite">
          {editor.status}
        </span>
        <button
          disabled={editor.reloading || editor.composing}
          onClick={() => void editor.finish()}
        >
          {tr('完成编辑')}
        </button>
      </div>
      {editor.failure && (
        <FloatingFeedback noticeKey={message} dismissible={false}>
          <div className="reader-save-error">
            <p role="alert">{tr(message)}</p>
            <div>
              {!editor.conflict && (
                <button
                  disabled={editor.composing}
                  onClick={() => {
                    setCopyStatus('');
                    void editor.flush();
                  }}
                >
                  {tr('重试保存')}
                </button>
              )}
              <button
                aria-label={tr('复制草稿')}
                onClick={async () => {
                  try {
                    await navigator.clipboard.writeText(editor.text);
                    setCopyStatus('已复制');
                  } catch {
                    input.current?.focus();
                    input.current?.select();
                    setCopyStatus('请复制已选中的草稿');
                  }
                }}
              >
                <span role="status">{tr(copied ? '已复制' : '复制草稿')}</span>
              </button>
              {editor.conflict && (
                <button
                  disabled={editor.reloading || editor.composing}
                  aria-busy={editor.reloading}
                  onClick={() => {
                    setCopyStatus('');
                    void editor.reload();
                  }}
                >
                  {tr(editor.reloading ? '正在读取…' : '重新读取')}
                </button>
              )}
            </div>
          </div>
        </FloatingFeedback>
      )}
      <textarea
        ref={input}
        aria-label={tr('编辑 Markdown')}
        value={editor.text}
        autoFocus
        spellCheck={false}
        onChange={(event) => {
          setCopyStatus('');
          editor.change(event.target.value);
        }}
        onCompositionStart={() => editor.compose(true)}
        onCompositionEnd={() => editor.compose(false)}
        onKeyDown={(event) => {
          if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === 's') {
            event.preventDefault();
            void editor.flush();
          }
        }}
      />
    </section>
  );
}
