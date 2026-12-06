/* [INPUT]: Catalog title/path matches and folder-scoped full-text search responses.
 * [OUTPUT]: Deduplicated title-first results with stable keyboard selection and paged full-text results.
 * [POS]: Reader search state; shared search.tsx remains transport-free for Markdown and site previews.
 * [PROTOCOL]: 变更时更新此头部，然后检查 AGENTS.md。 */
import { useEffect, useMemo, useState } from 'react';
import { read, type Catalog, type Search, type Summary } from './api';
import { readerMessage } from './feedback';

export function useReaderSearch(catalog: Catalog | null) {
  const [query, setQuery] = useState('');
  const [requestedOffset, setOffset] = useState(0);
  const [retry, setRetry] = useState(0);
  const [response, setResponse] = useState<{ query: string; offset: number; value: Search } | null>(
    null,
  );
  const [failure, setFailure] = useState<{ query: string; offset: number; message: string } | null>(
    null,
  );
  const [activeId, setActiveId] = useState('');
  const search = response?.query === query ? response.value : null;
  const offset = search?.offset ?? 0;
  const error =
    failure?.query === query && failure.offset === requestedOffset ? failure.message : '';
  const pending = !!catalog && !!query.trim() && !error && (!search || offset !== requestedOffset);
  const quick = useMemo(() => {
    const trimmed = query.trim().toLocaleLowerCase();
    if (!trimmed || !catalog || offset) return [];
    const words = trimmed.split(/\s+/);
    const prefix: Summary[] = [],
      other: Summary[] = [];
    for (const note of catalog.notes) {
      const text = `${note.title} ${note.id}`.toLocaleLowerCase();
      if (!words.every((word) => text.includes(word))) continue;
      if (note.title.toLocaleLowerCase().startsWith(trimmed)) {
        prefix.push(note);
        if (prefix.length === 50) break;
      } else if (other.length < 50) other.push(note);
    }
    return prefix
      .concat(other.slice(0, 50 - prefix.length))
      .map((note) => ({ ...note, snippet: '' }));
  }, [query, offset, catalog]);
  const results = useMemo(() => {
    const merged = new Map(quick.map((note) => [note.id, note]));
    for (const note of search?.results || []) merged.set(note.id, note);
    return [...merged.values()];
  }, [quick, search]);
  const active = Math.max(
    0,
    results.findIndex((note) => note.id === activeId),
  );
  useEffect(() => {
    if (!query.trim() || !catalog) {
      setResponse(null);
      setFailure(null);
      return;
    }
    const controller = new AbortController();
    setFailure(null);
    const timer = setTimeout(() => {
      void read<Search>('search', { q: query, offset: requestedOffset }, controller.signal)
        .then((value) => {
          if (!Array.isArray(value?.results)) throw new Error('invalid-reader-search');
          if (!controller.signal.aborted) setResponse({ query, offset: requestedOffset, value });
        })
        .catch((error) => {
          if (!controller.signal.aborted)
            setFailure({
              query,
              offset: requestedOffset,
              message: readerMessage(error, '无法搜索笔记正文'),
            });
        });
    }, 120);
    return () => {
      clearTimeout(timer);
      controller.abort();
    };
  }, [query, requestedOffset, catalog?.revision, retry]);
  return {
    query,
    offset,
    search,
    error,
    pending,
    retry: () => setRetry((value) => value + 1),
    results,
    active,
    setActive: (index: number) => setActiveId(results[index]?.id || ''),
    change: (value: string) => {
      if (value === query && !requestedOffset) return;
      setQuery(value);
      setOffset(0);
      setActiveId('');
      setResponse(null);
      setFailure(null);
    },
    page: (value: number) => {
      setOffset(value);
      setFailure(null);
    },
  };
}
