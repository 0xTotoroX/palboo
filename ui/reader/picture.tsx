/* [INPUT]: Reader note/image identity and authenticated image transport.
 * [OUTPUT]: Opt-in external images, authenticated local images and lightbox.
 * [POS]: Live reader only; the website imports the transport-free Markdown view.
 * [PROTOCOL]: 变更时更新此头部，然后检查 AGENTS.md。 */
import { useEffect, useRef, useState } from 'react';
import { raw } from './api';
import { ContentFallback, ReaderFeedback } from './feedback';
import { tr } from '../shared/i18n.js';
import { webUrl } from './markdown';
export function ReaderPicture({
  from,
  source,
  alt,
  width,
  height,
}: {
  from: string;
  source: string;
  alt: string;
  width?: string | number;
  height?: string | number;
}) {
  const external = webUrl(source);
  const [allowed, setAllowed] = useState(false);
  const [url, setUrl] = useState('');
  const [failed, setFailed] = useState(false);
  const dialog = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    setUrl('');
    setFailed(false);
    setAllowed(false);
    if (!source || external) return;
    const controller = new AbortController();
    let blob = '';
    void raw('image', { id: from, target: source }, controller.signal)
      .then((r) => r.blob())
      .then((value) => {
        if (controller.signal.aborted) return;
        blob = URL.createObjectURL(value);
        setUrl(blob);
      })
      .catch(() => {
        if (!controller.signal.aborted) setFailed(true);
      });
    return () => {
      controller.abort();
      if (blob) URL.revokeObjectURL(blob);
    };
  }, [from, source, external]);
  const displayed = external ? (allowed ? external : '') : url;
  if (external && !allowed)
    return (
      <button className="reader-remote-image" onClick={() => setAllowed(true)} title={external}>
        {tr('加载外部图片')} · {alt || new URL(external).hostname}
      </button>
    );
  if (failed || !source)
    return (
      <span className="reader-image-error">
        {alt}
        {external ? (
          <ReaderFeedback notice={{ message: '图片无法显示，请检查链接。' }} />
        ) : (
          <ContentFallback message="图片无法显示，请检查文件路径。" />
        )}
      </span>
    );
  if (!displayed) return <span aria-busy="true">{alt}</span>;
  return (
    <span className="reader-picture">
      <button type="button" aria-label={tr('放大图片')} onClick={() => dialog.current?.showModal()}>
        <img
          src={displayed}
          alt={alt}
          width={width}
          height={height}
          referrerPolicy="no-referrer"
          onError={() => setFailed(true)}
        />
      </button>
      <dialog ref={dialog} className="reader-lightbox" onClick={() => dialog.current?.close()}>
        <button type="button" aria-label={tr('关闭')} onClick={() => dialog.current?.close()}>
          ×
        </button>
        <img src={displayed} alt={alt} referrerPolicy="no-referrer" />
      </dialog>
    </span>
  );
}
