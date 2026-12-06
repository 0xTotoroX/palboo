/* [INPUT]: Rendered heading identity, current section and explicit scroll adapter.
 * [OUTPUT]: Heading navigation with a current-section indicator.
 * [POS]: Transport-free content for the shared reading information panel.
 * [PROTOCOL]: 变更时更新此头部，然后检查 AGENTS.md。 */
import { tr } from '../shared/i18n.js';
import { useLayoutEffect, useMemo, useRef } from 'react';
export type Heading = { id: string; text: string; level: number };
export function ReadingOutline({
  headings,
  active,
  jump,
}: {
  headings: Heading[];
  active: string;
  jump: (id: string) => void;
}) {
  const list = useRef<HTMLElement>(null);
  const selected = useRef<HTMLAnchorElement | null>(null);
  const rows = useMemo(() => {
    const minLevel = headings.reduce((min, item) => Math.min(min, item.level), 6);
    return headings.map((item) => (
      <a
        key={item.id}
        href={`#${item.id}`}
        style={{ paddingInlineStart: 12 + (item.level - minLevel) * 12 }}
      >
        {item.text}
      </a>
    ));
  }, [headings]);
  useLayoutEffect(() => {
    selected.current?.removeAttribute('aria-current');
    selected.current = active
      ? (list.current?.querySelector<HTMLAnchorElement>(`a[href="#${CSS.escape(active)}"]`) ?? null)
      : null;
    selected.current?.setAttribute('aria-current', 'location');
  }, [active, rows]);
  return headings.length ? (
    <nav
      ref={list}
      className="reader-toc"
      aria-label={tr('文章目录')}
      onClick={(event) => {
        const link = event.target instanceof Element && event.target.closest('a');
        if (!link) return;
        event.preventDefault();
        jump(link.getAttribute('href')!.slice(1));
      }}
    >
      {rows}
    </nav>
  ) : (
    <p className="reader-info-empty">{tr('正文没有可跳转的标题')}</p>
  );
}
