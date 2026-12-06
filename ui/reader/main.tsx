/* [INPUT]: Reader-only API, safe Markdown with authenticated image rendering, note tree and browser navigation.
 * [OUTPUT]: Unified file navigation, Markdown editing and link previews, and read-only spreadsheet and literal text previews.
 * [POS]: Standalone document opened in ChatGPT; no settings token, composer access or AI calls.
 * [PROTOCOL]: 变更时更新此头部，然后检查 AGENTS.md。 */
import { createRoot } from 'react-dom/client';
import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import {
  read,
  write,
  folderId,
  type Catalog,
  type Note,
  type TextFile,
  type Summary,
  type LinkPreview,
} from './api';
import { NoteEditor, useNoteEditor } from './editor';
import { readWorkbook, Spreadsheet } from './spreadsheet';
import { NoteMarkdown, anchorKey, decodeLink } from './markdown';
import { ReaderPicture } from './picture';
import { Breadcrumbs, SidebarResize, useSidebarWidth } from './navigation';
import type { Heading } from './outline';
import { ReadingInfo, useReadingInfo } from './information';
import { HistoryButtons, useReaderHistory } from './history';
import { PreviewableMarkdown } from './link-preview';
import { SearchText } from './search';
import { useReaderSearch } from './search-state';
import { useReaderSidebar } from './sidebar';
import { ReaderHome, useRecentNotes } from './home';
import { LibraryNavigation, type LibraryTab } from './library-navigation';
import { NoteTree, useTreeExpansion } from './tree';
import { Icon } from '../shared/icons/react';
import { tr, setLocale } from '../shared/i18n.js';
import { useLocale } from '../shared/use-locale';
import { useHostAppearance } from '../settings/use-host-appearance';
import '../shared/tokens.css';
import '../shared/select-picker.css';
import './style.css';
import { ReaderFeedback, readerMessage, type ReaderNotice } from './feedback';
import type { Workbook } from './spreadsheet-view';

setLocale('system');
const positionKey = `palboo-reader-positions:${folderId || 'obsidian'}`;
const shortcutLabel = /Mac|iPhone|iPad/.test(navigator.platform || navigator.userAgent)
  ? '⌘O'
  : 'Ctrl O';
type LocatedNotice = ReaderNotice & { place: 'sidebar' | 'choices' | 'document' };
type PreparedDocument = {
  id: string;
  revision: number;
  file?: Note | TextFile;
  workbook?: Workbook;
};

function fileRequest(kind?: Summary['kind']) {
  if (kind === 'spreadsheet') return { operation: 'workbook', failure: '无法读取表格' };
  if (kind === 'text') return { operation: 'text', failure: '无法读取文本' };
  return { operation: 'note', failure: '无法读取笔记' };
}
async function readFile(id: string, kind?: Summary['kind'], signal?: AbortSignal) {
  const file = await read<Note | TextFile>(fileRequest(kind).operation, { id }, signal);
  if (
    file?.id !== id ||
    (kind === 'text'
      ? !('text' in file) || typeof file.text !== 'string'
      : !('markdown' in file) || typeof file.markdown !== 'string')
  ) {
    throw new Error('invalid-reader-file');
  }
  return file;
}
function savedPositions(): Record<string, number> {
  try {
    const value = JSON.parse(sessionStorage.getItem(positionKey) || '{}');
    if (value && typeof value === 'object' && !Array.isArray(value))
      return Object.fromEntries(
        Object.entries(value).filter(([, offset]) => typeof offset === 'number'),
      ) as Record<string, number>;
    return {};
  } catch {
    return {};
  }
}
function Reader() {
  const locale = useLocale();
  const sidebar = useSidebarWidth('palboo-reader-sidebar-width');
  const [destination, setDestination] = useState({ id: '', query: '', backlink: '', revision: 0 });
  const handledDestination = useRef(-1);
  const [activeHeading, setActiveHeading] = useState('');
  const searchInput = useRef<HTMLInputElement>(null);
  const resultsList = useRef<HTMLUListElement>(null);
  const [catalog, setCatalog] = useState<Catalog | null>(null);
  const [systemDark, setSystemDark] = useState(matchMedia('(prefers-color-scheme: dark)').matches);
  useEffect(() => {
    const media = matchMedia('(prefers-color-scheme: dark)');
    const changed = () => setSystemDark(media.matches);
    media.addEventListener('change', changed);
    return () => media.removeEventListener('change', changed);
  }, []);
  const theme = catalog?.appearance?.theme || (systemDark ? 'dark' : 'light');
  useHostAppearance(catalog?.appearance, theme);
  useEffect(() => {
    document.documentElement.style.colorScheme = theme;
    setLocale(catalog?.language || 'system', catalog?.systemLanguage);
  }, [theme, catalog?.language, catalog?.systemLanguage]);
  const [selected, setSelected] = useState(new URLSearchParams(location.search).get('note') || '');
  const tree = useTreeExpansion(selected);
  const [libraryTab, setLibraryTab] = useState<LibraryTab>('files');
  const [loaded, setLoaded] = useState<Note | TextFile | null>(null);
  const searching = useReaderSearch(catalog);
  const {
    query,
    offset,
    search,
    results: displayedResults,
    active: activeResult,
    error: searchError,
  } = searching;
  const setQuery = searching.change;
  const setOffset = searching.page;
  const setActiveResult = searching.setActive;
  const nav = useReaderSidebar(searchInput);
  const menu = nav.visible;
  const recent = useRecentNotes(folderId);
  const [catalogNotice, setCatalogNotice] = useState<
    (ReaderNotice & { background: boolean }) | null
  >(null);
  const [documentNotice, setDocumentNotice] = useState<ReaderNotice | null>(null);
  const [actionNotice, setActionNotice] = useState<LocatedNotice | null>(null);
  const [fileRetry, setFileRetry] = useState(0);
  const [preparedWorkbook, setPreparedWorkbook] = useState<PreparedDocument | null>(null);
  const historyDocument = useRef<PreparedDocument | null>(null);
  const [busy, setBusy] = useState(false);
  const editor = useNoteEditor(setLoaded);
  const navigation = useRef(false);
  const selectedDocument = catalog?.notes.find((item) => item.id === selected);
  const selectedKind = selectedDocument?.kind;
  const selectedFile = loaded?.id === selected ? loaded : null;
  const note = selectedFile && 'markdown' in selectedFile ? selectedFile : null;
  const source =
    selectedKind === 'text' && selectedFile && 'text' in selectedFile ? selectedFile : null;
  const readable = note || source;
  const [toc, setToc] = useState<Heading[]>([]);
  const [choices, setChoices] = useState<{ notes: Summary[]; anchor: string } | null>(null);
  const app = useRef<HTMLDivElement>(null);
  const information = useReadingInfo(app, nav.docked, Boolean(note) && !editor.active);
  const article = useRef<HTMLElement>(null);
  const content = useRef<HTMLDivElement>(null);
  const chooser = useRef<HTMLDialogElement>(null);
  const [positions] = useState(savedPositions);
  const visibleHeadings = useRef<HTMLElement[] | null>(null);
  const selectedRef = useRef(selected);
  selectedRef.current = selected;
  const pendingAnchor = useRef(decodeLink(location.hash.slice(1)));
  const readingReady = useRef(false);
  const tocSettled = useRef(false);
  const loadedRevision = useRef<{ id: string; revision: number }>({ id: '', revision: -1 });
  const catalogRequest = useRef<AbortController | null>(null);
  const linkRequest = useRef<AbortController | null>(null);
  useLayoutEffect(() => {
    resultsList.current
      ?.querySelector('[data-active="true"]')
      ?.scrollIntoView({ block: 'nearest' });
  }, [activeResult, query, displayedResults.length]);
  const remember = useCallback(() => {
    if (
      readingReady.current &&
      !editor.activeRef.current &&
      readable &&
      article.current &&
      readable.id === selectedRef.current
    ) {
      positions[readable.id] = article.current.scrollTop;
      try {
        sessionStorage.setItem(
          positionKey,
          JSON.stringify(Object.fromEntries(Object.entries(positions).slice(-100))),
        );
      } catch {
        /* Session persistence is optional. */
      }
    }
  }, [readable, editor.activeRef]);
  const refresh = useCallback(async (rescan = true, background = false) => {
    catalogRequest.current?.abort();
    const controller = new AbortController();
    catalogRequest.current = controller;
    setBusy(true);
    setCatalogNotice(null);
    try {
      const result = await read<Catalog>('catalog', { refresh: rescan }, controller.signal);
      if (!Array.isArray(result?.notes)) throw new Error('invalid-reader-catalog');
      if (!controller.signal.aborted) setCatalog(result);
    } catch (e) {
      if (!controller.signal.aborted)
        setCatalogNotice({
          background,
          message: readerMessage(e, '无法读取笔记目录'),
          retry: () => void refresh(rescan),
        });
    } finally {
      if (!controller.signal.aborted) setBusy(false);
    }
  }, []);
  useEffect(() => {
    void refresh();
    const focus = () => void refresh(true, true);
    window.addEventListener('focus', focus);
    return () => {
      window.removeEventListener('focus', focus);
      catalogRequest.current?.abort();
      linkRequest.current?.abort();
    };
  }, [refresh]);
  const travel = useReaderHistory(
    folderId,
    async (retry) => {
      if (navigation.current) return false;
      const url = location.href;
      const id = new URL(url).searchParams.get('note') || '';
      historyDocument.current = null;
      setActionNotice(null);
      if (!(await allowNavigation()) || location.href !== url) return false;
      try {
        const prepared = await prepareDocument(id);
        if (location.href !== url || !(await allowNavigation(true))) return false;
        historyDocument.current = prepared;
        return true;
      } catch (cause) {
        if (location.href === url)
          setActionNotice({
            message: readerMessage(cause, fileRequest(kindFor(id)).failure),
            place: 'document',
            retry,
          });
        return false;
      }
    },
    () => {
      remember();
      setDestination((value) => ({
        id: '',
        query: '',
        backlink: '',
        revision: value.revision + 1,
      }));
      pendingAnchor.current = decodeLink(location.hash.slice(1));
      const id = new URLSearchParams(location.search).get('note') || '';
      setActionNotice(null);
      if (id === selectedRef.current && pendingAnchor.current) {
        scrollAnchor(pendingAnchor.current);
        pendingAnchor.current = '';
      }
      selectPrepared(id, historyDocument.current);
      historyDocument.current = null;
      setChoices(null);
      linkRequest.current?.abort();
      nav.dismiss();
      information.dismiss();
    },
  );
  useEffect(() => {
    window.addEventListener('pagehide', remember);
    return () => window.removeEventListener('pagehide', remember);
  }, [remember]);
  useEffect(() => {
    if (editor.active || editor.activeRef.current) return;
    if (!selected || !catalog || selectedKind === 'spreadsheet') {
      loadedRevision.current = { id: '', revision: -1 };
      setLoaded(null);
      return;
    }
    if (
      readable?.id === selected &&
      loadedRevision.current.id === selected &&
      loadedRevision.current.revision === catalog.revision
    )
      return;
    const controller = new AbortController();
    if (!readable) readingReady.current = false;
    setDocumentNotice(null);
    setLoaded((current) => (current?.id === selected ? current : null));
    const request = fileRequest(selectedKind);
    void readFile(selected, selectedKind, controller.signal)
      .then((value) => {
        if (!controller.signal.aborted && selectedRef.current === selected) {
          loadedRevision.current = { id: selected, revision: catalog.revision };
          setLoaded(value);
        }
      })
      .catch((e) => {
        if (!controller.signal.aborted && selectedRef.current === selected) {
          setDocumentNotice({
            message: readerMessage(e, request.failure),
            retry: () => setFileRetry((value) => value + 1),
          });
        }
      });
    return () => controller.abort();
  }, [selected, selectedKind, catalog?.revision, editor.active, fileRetry]);
  function scrollAnchor(anchor: string) {
    const key = anchorKey(anchor);
    const target = [
      ...(content.current?.querySelectorAll<HTMLElement>('[data-note-anchor]') || []),
    ].find(
      (node) =>
        node.dataset.noteAnchor === key ||
        node.id === anchor ||
        node.dataset.noteAnchor?.replace(/[^\p{L}\p{N}\s-]/gu, '').replace(/\s+/g, '-') === key,
    );
    if (target) {
      revealTarget(target, 'start');
      target.tabIndex = -1;
      target.focus({ preventScroll: true });
    } else if (anchor)
      setActionNotice({
        message: '未找到标题或段落，请检查链接。',
        place: 'document',
        neutral: true,
      });
  }
  function revealTarget(target: HTMLElement, block: ScrollLogicalPosition = 'center') {
    let parent = target.parentElement;
    while (parent && parent !== content.current) {
      if (parent instanceof HTMLDetailsElement && !parent.open) {
        parent.open = true;
        visibleHeadings.current = null;
      }
      parent = parent.parentElement;
    }
    target.scrollIntoView({ block });
  }
  function updateHeading() {
    if (!article.current || !content.current) return;
    const top = article.current.getBoundingClientRect().top + 64;
    const headings = (visibleHeadings.current ??= [
      ...content.current.querySelectorAll<HTMLElement>('h1,h2,h3,h4,h5,h6'),
    ].filter((node) => !node.closest('details:not([open])') && node.getClientRects().length));
    const atEnd =
      article.current.scrollTop + article.current.clientHeight >= article.current.scrollHeight - 2;
    let lo = 0,
      hi = headings.length;
    if (!atEnd) {
      while (lo < hi) {
        const mid = Math.floor((lo + hi) / 2);
        if (headings[mid].getBoundingClientRect().top <= top) lo = mid + 1;
        else hi = mid;
      }
    }
    const current = headings[atEnd ? headings.length - 1 : Math.max(0, lo - 1)];
    setActiveHeading(current?.id || '');
  }
  useLayoutEffect(() => {
    visibleHeadings.current = null;
  }, [readable, editor.active, destination, locale]);
  useEffect(() => {
    const root = article.current;
    if (!root) return;
    function handleToggle(event: Event) {
      if (event.target instanceof Node && content.current?.contains(event.target)) {
        visibleHeadings.current = null;
        updateHeading();
      }
    }
    root.addEventListener('toggle', handleToggle, true);
    return () => root.removeEventListener('toggle', handleToggle, true);
  }, []);
  useLayoutEffect(() => {
    readingReady.current = false;
    if (editor.active || !note || !content.current || !article.current) return;
    const nextToc = [...content.current.querySelectorAll('h1,h2,h3,h4,h5,h6')].map((node) => ({
      id: node.id,
      text: node.textContent || '',
      level: Number(node.tagName.slice(1)),
    }));
    if (JSON.stringify(nextToc) !== JSON.stringify(toc)) {
      tocSettled.current = false;
      setToc(nextToc);
      return;
    }
    tocSettled.current = true;
  }, [readable, editor.active]);
  // Restore before paint, once Markdown's heading-derived header has settled.
  useLayoutEffect(() => {
    if (editor.active || !readable || !article.current) return;
    if (note && !tocSettled.current) {
      tocSettled.current = true;
      return;
    }
    const anchor = pendingAnchor.current;
    pendingAnchor.current = '';
    if (anchor && note) scrollAnchor(anchor);
    else article.current.scrollTop = positions[readable.id] || 0;
    updateHeading();
    readingReady.current = true;
    document.title = `${readable.title} · Palboo`;
    recent.visit(readable.id);
  }, [readable, toc, editor.active]);
  useLayoutEffect(() => {
    if (
      note?.id !== destination.id ||
      !readingReady.current ||
      editor.active ||
      handledDestination.current === destination.revision
    )
      return;
    handledDestination.current = destination.revision;
    const target =
      content.current?.querySelector<HTMLElement>('[data-search-hit], [data-backlink-hit]') ||
      article.current?.querySelector<HTMLElement>('.reader-breadcrumbs [data-search-hit]');
    if (target) revealTarget(target);
    updateHeading();
  }, [note, toc, destination, editor.active]);
  useEffect(() => {
    if (choices) chooser.current?.showModal();
    else chooser.current?.close();
  }, [choices]);
  function kindFor(id: string) {
    return catalog?.notes.find((item) => item.id === id)?.kind;
  }
  async function prepareDocument(id: string): Promise<PreparedDocument | null> {
    if (!id || id === selectedRef.current || !catalog) return null;
    const kind = kindFor(id);
    const prepared = { id, revision: catalog.revision };
    if (kind === 'spreadsheet') {
      const workbook = await readWorkbook(id);
      return { ...prepared, workbook };
    }
    return { ...prepared, file: await readFile(id, kind) };
  }
  function selectPrepared(id: string, prepared: PreparedDocument | null) {
    if (id === selectedRef.current) return;
    setPreparedWorkbook(prepared?.workbook ? prepared : null);
    if (prepared?.file) {
      loadedRevision.current = { id, revision: prepared.revision };
      setLoaded(prepared.file);
    } else {
      setLoaded(null);
    }
    setDocumentNotice(null);
    setSelected(id);
  }
  async function allowNavigation(finish = false) {
    const allowed = await (finish ? editor.finish() : editor.flush());
    if (!allowed && editor.activeRef.current?.failure) nav.dismiss();
    return allowed;
  }
  async function open(id: string, anchor = '', searchQuery = '', backlink = '') {
    if (navigation.current || travel.busy()) return;
    navigation.current = true;
    setActionNotice(null);
    let prepared: PreparedDocument | null;
    try {
      if (!(await allowNavigation())) return;
      prepared = await prepareDocument(id);
      if (id !== selectedRef.current && !(await allowNavigation(true))) return;
    } catch (cause) {
      setActionNotice({
        message: readerMessage(cause, fileRequest(kindFor(id)).failure),
        place: choices ? 'choices' : menu && (searchQuery || nav.overlay) ? 'sidebar' : 'document',
        retry: () => void open(id, anchor, searchQuery, backlink),
      });
      return;
    } finally {
      navigation.current = false;
    }
    remember();
    setDestination((value) => ({ id, query: searchQuery, backlink, revision: value.revision + 1 }));
    linkRequest.current?.abort();
    setChoices(null);
    nav.dismiss();
    information.dismiss();
    travel.push(
      `?${folderId ? `folder=${encodeURIComponent(folderId)}&` : ''}note=${encodeURIComponent(id)}${anchor ? `#${encodeURIComponent(anchor)}` : ''}`,
    );
    if (selected === id) {
      if (anchor) {
        if (content.current) scrollAnchor(anchor);
        else pendingAnchor.current = anchor;
      }
      return;
    }
    pendingAnchor.current = anchor;
    selectPrepared(id, prepared);
  }
  async function switchFolder(id: string) {
    if (navigation.current || travel.busy() || id === catalog?.folder) return;
    navigation.current = true;
    setActionNotice(null);
    try {
      if (!(await allowNavigation())) return;
      remember();
      const result = await write<{ url: string }>('folder-open', { id });
      if (!(await allowNavigation())) return;
      location.assign(result.url);
    } catch (error) {
      setActionNotice({
        message: readerMessage(error, '无法切换笔记文件夹'),
        place: 'sidebar',
        retry: () => void switchFolder(id),
      });
    } finally {
      navigation.current = false;
    }
  }
  async function follow(target: string) {
    if (!note) return;
    linkRequest.current?.abort();
    const controller = new AbortController();
    linkRequest.current = controller;
    setActionNotice(null);
    try {
      const result = await read<{ candidates: Summary[]; anchor: string }>(
        'resolve',
        { id: note.id, target },
        controller.signal,
      );
      if (controller.signal.aborted || selectedRef.current !== note.id) return;
      if (result.candidates.length === 1) open(result.candidates[0].id, result.anchor);
      else if (result.candidates.length)
        setChoices({ notes: result.candidates, anchor: result.anchor });
      else
        setActionNotice({
          message: '找不到目标笔记，请检查链接。',
          place: 'document',
          neutral: true,
        });
    } catch (e) {
      if (!controller.signal.aborted)
        setActionNotice({
          message: readerMessage(e, '无法读取笔记'),
          place: 'document',
          retry: () => void follow(target),
        });
    }
  }
  async function openSettings() {
    if (navigation.current || travel.busy()) return;
    navigation.current = true;
    setActionNotice(null);
    try {
      if (await allowNavigation()) await write('settings-open', {});
    } catch (error) {
      setActionNotice({
        message: readerMessage(error, '无法打开笔记文件夹设置'),
        place: 'sidebar',
        retry: () => void openSettings(),
      });
    } finally {
      navigation.current = false;
    }
  }
  const quietRefresh =
    catalog && catalogNotice?.background && catalogNotice.message === '无法读取笔记目录';
  const notice = editor.failure
    ? null
    : actionNotice || documentNotice || (quietRefresh ? null : catalogNotice);
  const inChoices =
    notice && notice === actionNotice && actionNotice?.place === 'choices' && choices;
  const inSidebar =
    notice &&
    !inChoices &&
    menu &&
    (nav.overlay || (notice === actionNotice && actionNotice?.place === 'sidebar'));
  const inDocument = notice && !inChoices && !inSidebar;
  const dismissNotice = notice === actionNotice ? () => setActionNotice(null) : undefined;
  const selectFolderFromBreadcrumb = (folderPath: string) => {
    setQuery('');
    nav.show('tree');
    setLibraryTab('files');
    tree.revealFolder(folderPath);
  };
  return (
    <div
      ref={app}
      className="reader-app"
      data-information={information.rail}
      data-menu={menu}
      data-docked={nav.docked}
      data-drawer={nav.overlay}
      style={sidebar.style}
    >
      {nav.overlay && (
        <div className="reader-sidebar-scrim" onClick={nav.close} aria-hidden="true" />
      )}
      <aside
        ref={nav.panel}
        id="reader-navigation"
        className="reader-sidebar"
        data-feedback-host=""
        hidden={!menu}
        role={nav.overlay ? 'dialog' : undefined}
        aria-modal={nav.overlay || undefined}
        aria-label={tr('目录与搜索')}
      >
        <div className="reader-library-row">
          {menu &&
            ((catalog?.folders?.length || 0) > 1 ? (
              <div className="reader-folder-select">
                <select
                  data-slot="native-select"
                  aria-label={tr('切换笔记文件夹')}
                  value={catalog?.folder || ''}
                  onChange={(e) => void switchFolder(e.target.value)}
                >
                  {catalog?.folders?.map((folder) => (
                    <option key={folder.id} value={folder.id}>
                      {folder.name}
                    </option>
                  ))}
                </select>
                <Icon name="chevron-down" />
              </div>
            ) : (
              <strong title={catalog?.name}>{catalog?.name || 'Obsidian'}</strong>
            ))}
          <div className="reader-library-tools">
            {menu && !query.trim() && (
              <>
                <button
                  type="button"
                  className="reader-tool-btn"
                  title={tr('定位当前笔记')}
                  aria-label={tr('定位当前笔记')}
                  disabled={!selected || !catalog?.notes.some((item) => item.id === selected)}
                  onClick={() => {
                    setLibraryTab('files');
                    tree.revealCurrent();
                  }}
                >
                  <Icon name="reader-locate" />
                </button>
                <button
                  type="button"
                  className="reader-tool-btn"
                  title={tr('全部折叠')}
                  aria-label={tr('全部折叠')}
                  disabled={libraryTab !== 'files'}
                  onClick={() => tree.collapseAll()}
                >
                  <Icon name="reader-collapse" />
                </button>
              </>
            )}
            {nav.overlay && !nav.narrow && (
              <button
                type="button"
                className="reader-tool-btn"
                onClick={nav.pin}
                title={tr('固定侧栏')}
                aria-label={tr('固定侧栏')}
              >
                <Icon name="pin" />
              </button>
            )}
            <button
              type="button"
              className="reader-nav-toggle"
              title={tr(nav.docked ? '收起侧栏' : '关闭目录')}
              aria-label={tr(nav.docked ? '收起侧栏' : '关闭目录')}
              aria-expanded={menu}
              onClick={nav.close}
            >
              <Icon name="reader-sidebar" />
            </button>
          </div>
        </div>
        {nav.docked && (
          <SidebarResize
            width={sidebar.width}
            defaultWidth={sidebar.defaultWidth}
            setWidth={sidebar.setWidth}
          />
        )}
        <div className="reader-sidebar-body" hidden={!menu}>
          <label className="reader-search">
            <Icon name="search" />
            <input
              ref={searchInput}
              type="search"
              aria-label={tr('搜索笔记')}
              placeholder={tr('搜索笔记')}
              title={tr('搜索标题、路径和正文')}
              value={query}
              onChange={(e) => {
                setQuery(e.target.value);
              }}
              onKeyDown={(event) => {
                if (event.nativeEvent.isComposing) return;
                if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
                  if (!displayedResults.length) return;
                  event.preventDefault();
                  setActiveResult(
                    Math.max(
                      0,
                      Math.min(
                        displayedResults.length - 1,
                        activeResult + (event.key === 'ArrowDown' ? 1 : -1),
                      ),
                    ),
                  );
                } else if (event.key === 'Enter' && query.trim() && displayedResults.length) {
                  event.preventDefault();
                  const picked =
                    displayedResults[Math.min(activeResult, displayedResults.length - 1)];
                  void open(picked.id, '', query);
                } else if (event.key === 'Escape') {
                  if (query) {
                    event.preventDefault();
                    event.stopPropagation();
                    setQuery('');
                  } else {
                    event.currentTarget.blur();
                    if (nav.overlay) {
                      event.preventDefault();
                      nav.close();
                    }
                  }
                }
              }}
            />
            {query ? (
              <button
                type="button"
                className="reader-search-clear"
                aria-label={tr('清除搜索')}
                title={tr('清除搜索')}
                onClick={() => {
                  setQuery('');
                  searchInput.current?.focus();
                }}
              >
                <Icon name="close" />
              </button>
            ) : (
              <kbd className="reader-search-kbd" aria-hidden="true">
                {shortcutLabel}
              </kbd>
            )}
          </label>
          {inSidebar && (
            <ReaderFeedback
              notice={notice}
              dismiss={dismissNotice}
              dismissible={!!dismissNotice || !!catalog}
            />
          )}
          <nav aria-label={tr('搜索结果')} hidden={!query.trim()} aria-busy={searching.pending}>
            {query.trim() && (
              <>
                {searchError && !notice && (
                  <ReaderFeedback notice={{ message: searchError, retry: searching.retry }} />
                )}
                {searching.pending && !notice && !displayedResults.length && (
                  <p className="reader-status" role="status">
                    {tr('正在搜索…')}
                  </p>
                )}
                {search &&
                  !searchError &&
                  !searching.pending &&
                  !notice &&
                  !displayedResults.length && (
                    <p className="reader-status" role="status">
                      {tr('没有匹配的笔记')}
                    </p>
                  )}
                {displayedResults.length > 0 && (
                  <>
                    {search && search.total > 50 && (
                      <p className="reader-count">
                        {tr('{{count}} 个结果', { count: search.total })}
                      </p>
                    )}
                    <ul ref={resultsList} className="reader-results">
                      {displayedResults.map((item, index) => (
                        <li key={item.id}>
                          <button
                            data-active={
                              index === Math.min(activeResult, displayedResults.length - 1) ||
                              undefined
                            }
                            onMouseEnter={() => setActiveResult(index)}
                            onClick={() => void open(item.id, '', query)}
                            aria-current={item.id === selected ? 'page' : undefined}
                          >
                            <div className="reader-result-head">
                              <Icon
                                name={item.kind === 'spreadsheet' ? 'reader-sheet' : 'reader-note'}
                              />
                              <strong>
                                <SearchText text={item.title} query={query} />
                              </strong>
                            </div>
                            <small>
                              <SearchText text={item.id} query={query} />
                            </small>
                            {item.snippet && (
                              <span>
                                <SearchText text={item.snippet} query={query} />
                              </span>
                            )}
                          </button>
                        </li>
                      ))}
                    </ul>
                    {search && search.total > 50 && (
                      <div className="reader-pagination">
                        <button
                          disabled={searching.pending || offset === 0}
                          onClick={() => {
                            setOffset(Math.max(0, offset - 50));
                          }}
                        >
                          {tr('上一页')}
                        </button>
                        <button
                          disabled={searching.pending || offset + 50 >= search.total}
                          onClick={() => {
                            setOffset(offset + 50);
                          }}
                        >
                          {tr('下一页')}
                        </button>
                      </div>
                    )}
                  </>
                )}
              </>
            )}
          </nav>
          {catalog && (
            <LibraryNavigation
              tab={libraryTab}
              setTab={setLibraryTab}
              searching={!!query.trim()}
              notes={catalog.notes}
              recent={recent.ids}
              selected={selected}
              open={open}
            >
              <NoteTree notes={catalog.notes} selected={selected} open={open} expansion={tree} />
            </LibraryNavigation>
          )}
        </div>
        {menu && (
          <div className="reader-sidebar-actions">
            <button
              title={tr('笔记文件夹设置')}
              aria-label={tr('笔记文件夹设置')}
              onClick={() => void openSettings()}
            >
              <Icon name="settings" />
            </button>
            <button
              title={tr('刷新')}
              aria-label={tr('刷新')}
              disabled={busy}
              onClick={async () => {
                if (!(await allowNavigation())) return;
                remember();
                void refresh();
              }}
            >
              <Icon name="refresh" />
            </button>
          </div>
        )}
      </aside>
      <main
        ref={article}
        className="reader-main"
        inert={nav.overlay}
        onScroll={() => {
          if (
            readingReady.current &&
            !editor.activeRef.current &&
            readable &&
            readable.id === selectedRef.current &&
            article.current
          )
            positions[readable.id] = article.current.scrollTop;
          updateHeading();
        }}
      >
        <div className="reader-main-chrome">
          <div className="reader-topbar">
            <HistoryButtons back={travel.back} forward={travel.forward} go={travel.go} />
            {!nav.docked && (
              <div className="reader-navigation-actions">
                <button
                  className="reader-tool-btn reader-open-directory"
                  aria-label={tr('展开侧栏')}
                  title={tr('展开侧栏')}
                  aria-controls="reader-navigation"
                  aria-expanded={menu}
                  onClick={() => {
                    setQuery('');
                    nav.show('tree');
                  }}
                >
                  <Icon name="reader-sidebar" />
                </button>
                <button
                  className="reader-tool-btn"
                  aria-label={tr('搜索笔记')}
                  title={tr('搜索笔记')}
                  onClick={() => nav.show('search')}
                >
                  <Icon name="search" />
                </button>
              </div>
            )}
            {selected ? (
              <>
                <button
                  className="reader-tool-btn"
                  aria-label={tr('阅读首页')}
                  title={tr('阅读首页')}
                  onClick={() => void open('')}
                >
                  <Icon name="home" />
                </button>
                <Breadcrumbs
                  id={selected}
                  title={selectedDocument?.title}
                  query={destination.id === selected ? destination.query : ''}
                  onSelectFolder={editor.active ? undefined : selectFolderFromBreadcrumb}
                />
              </>
            ) : (
              <span className="reader-library-name">{catalog?.name || 'Palboo'}</span>
            )}
            {note && !editor.active && (
              <button
                ref={information.trigger}
                className="reader-tool-btn"
                aria-label={tr('阅读信息')}
                title={tr('阅读信息')}
                aria-controls="reader-information"
                aria-expanded={information.visible}
                onClick={information.toggle}
              >
                <Icon name="dock" />
              </button>
            )}
            {note && !editor.active && (
              <button
                type="button"
                className="reader-edit-btn"
                aria-label={tr('编辑笔记')}
                title={tr('编辑 Markdown，自动保存到原文件')}
                onClick={() => {
                  remember();
                  readingReady.current = false;
                  editor.begin(note);
                }}
              >
                <Icon name="pencil" />
              </button>
            )}
          </div>
          {inDocument && (
            <ReaderFeedback
              notice={notice}
              dismissible={!!(dismissNotice || readable || (catalog && !selected))}
              dismiss={
                dismissNotice ||
                (readable || (catalog && !selected)
                  ? () =>
                      notice === catalogNotice ? setCatalogNotice(null) : setDocumentNotice(null)
                  : undefined)
              }
            />
          )}
        </div>
        {!selected && !notice && catalog && catalog.skipped > 0 && (
          <ReaderFeedback
            notice={{
              message: tr('{{count}} 篇笔记未索引。请检查读取权限和单篇大小（上限 8 MB）。', {
                count: catalog.skipped,
              }),
              neutral: true,
            }}
          />
        )}
        {!selected && catalog && (
          <ReaderHome
            catalog={catalog}
            recent={recent.ids}
            open={open}
            showEmpty={!notice && !catalog.skipped}
          />
        )}
        {!readable && selectedKind !== 'spreadsheet' && (selected || !catalog) && !notice && (
          <p className="reader-empty" role="status">
            {tr('正在读取…')}
          </p>
        )}
        {selectedKind === 'spreadsheet' && (
          <div className="reader-sheet-shell">
            <Spreadsheet
              key={selected}
              id={selected}
              revision={catalog?.revision || 0}
              initial={preparedWorkbook?.id === selected ? preparedWorkbook : undefined}
              showFeedback={!notice}
              onRead={recent.visit}
            />
          </div>
        )}
        {source && (
          <article>
            {source.text ? (
              <pre className="reader-source">{source.text}</pre>
            ) : !notice ? (
              <p className="reader-empty" role="status">
                {tr('文件为空')}
              </p>
            ) : null}
          </article>
        )}
        {note && (
          <article>
            {editor.active ? (
              <>
                <NoteEditor editor={editor} />
              </>
            ) : (
              <>
                {!toc.some((item) => item.level === 1) && (
                  <header className="reader-note-header">
                    <h1>{note.title}</h1>
                  </header>
                )}
                {!note.markdown && !notice && (
                  <p className="reader-empty" role="status">
                    {tr('文件为空')}
                  </p>
                )}
                <PreviewableMarkdown
                  source={selected}
                  revision={catalog?.revision || 0}
                  contentRef={content}
                  load={(target, signal) =>
                    read<LinkPreview>('preview', { id: note.id, target }, signal)
                  }
                  open={(id, anchor) => void open(id, anchor)}
                  follow={(target) => void follow(target)}
                >
                  <NoteMarkdown
                    tone={theme}
                    key={note.id}
                    highlight={destination.id === note.id ? destination.query : ''}
                    backlink={destination.id === note.id ? destination.backlink : ''}
                    onTag={(tag) => {
                      setQuery(tag);
                      nav.show('search');
                    }}
                    image={ReaderPicture}
                    id={note.id}
                    text={note.markdown}
                    follow={(target) => void follow(target)}
                  />
                </PreviewableMarkdown>
              </>
            )}
          </article>
        )}
      </main>
      <ReadingInfo
        state={information}
        headings={toc}
        active={activeHeading}
        backlinks={note?.backlinks || []}
        inert={nav.overlay}
        jump={(id) => {
          const target = content.current?.querySelector<HTMLElement>(`#${id}`);
          if (target) {
            revealTarget(target, 'start');
            updateHeading();
          }
        }}
        open={(id) => void open(id, '', '', note?.id || '')}
      />
      <dialog
        className="reader-choices"
        ref={chooser}
        onClose={() => {
          setChoices(null);
          setActionNotice((current) => (current?.place === 'choices' ? null : current));
        }}
      >
        <h2>{tr('选择链接目标')}</h2>
        {inChoices && <ReaderFeedback notice={notice} dismiss={dismissNotice} />}
        <ul>
          {choices?.notes.map((item) => (
            <li key={item.id}>
              <button onClick={() => open(item.id, choices.anchor)}>
                {item.title}
                <small>{item.id}</small>
              </button>
            </li>
          ))}
        </ul>
        <button onClick={() => setChoices(null)}>{tr('取消')}</button>
      </dialog>
    </div>
  );
}
createRoot(document.getElementById('root')!).render(<Reader />);
