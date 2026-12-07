import { SegmentedGroup } from './components/ui/segmented-group';
import { useLocale } from '../shared/use-locale';
import { tr } from '../shared/i18n.js';
/* [INPUT]: 认证术语 API、可唤起状态、共用卡片/动作图标与用户导入/输入。
 * [OUTPUT]: 随主题原位更新的外观预览、词条原位展开与词库检索；管理二级页按新增/导入导出分区，保留草稿与深链接，名称/文件排队交给下次主聊天，个人导出与确认重置。
 * [POS]: 详细设置的功能区，不访问主聊天内容。
 * [PROTOCOL]: 变更时更新此头部，然后检查 AGENTS.md。 */
import { SettingsDetail } from './settings-detail';
import { SettingsDisclosure } from './settings-disclosure';
import { SettingsCollapse, useRevealTransition } from './settings-collapse';
import { PreviewFrame } from './preview-frame';
import {
  PreviewSection,
  usePreviewExpansion,
  Field,
  Toggle,
  FeatureSwitch,
  Feedback,
} from './settings-controls';
import { pageTitles } from './settings-outline';
import { useFeedbackTarget } from './settings-feedback';
import { useEffect, useId, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { flushSync } from 'react-dom';
import { useConfirmation } from './settings-confirmation';
import { request, uploadTerminology } from './api';
import { FeatureChatPreview } from './feature-chat-preview';
import { NativeSelect } from './components/ui/native-select';
import { LiquidVariantToggle } from './liquid-variant-toggle';
import { Button, IconButton } from './components/ui/button';
import { Input, inputStyles } from './components/ui/input';
import { Switch } from './components/ui/switch';
import { Icon } from '../shared/icons/react';
import { cardStyles } from '../terminology/card.js';
import { sampleTerms } from '../shared/demo-state';

type Term = {
  id: string;
  name: string;
  english: string;
  definition: string;
  aliases: string[];
  category: string[];
  example: string;
  source: string;
};
type ImportJob = {
  id: string;
  name: string;
  kind: 'name' | 'file';
  status: string;
  error: string;
  count: number;
};
const jobStatus = (job: ImportJob) =>
  job.status === 'done'
    ? tr('已添加 {{value1}} 条', { value1: job.count })
    : job.status === 'error'
      ? tr('未完成')
      : job.status === 'prepared'
        ? tr('等待聊天处理')
        : tr('下次在主聊天发消息时处理');
type Library = {
  entries: Term[];
  imports?: { revision: number; jobs: ImportJob[] };
  preferences: {
    enabled: boolean;
    semantic: boolean;
    autoExpand: boolean;
    jumpOnClick?: boolean;
    cardStyle: string;
    cardMaterial?: string | null;
    cardLiquidVariant?: string;
    cardCustomColor?: string;
    cardWidth?: number;
    mastered: string[];
    favorites: string[];
    revision: number;
  };
};
const sample: Term = {
  id: 'sample',
  get name() {
    return tr('竞态条件');
  },
  english: 'Race Condition',
  get definition() {
    return tr('多个操作的执行先后不可预测，最终结果随完成顺序变化。');
  },
  aliases: [],
  get category() {
    return [tr('程序基础与执行机制'), tr('管理运行与并发')];
  },
  example: '',
  source: '',
};

function download(text: string, name: string, type = 'text/markdown;charset=utf-8') {
  const url = URL.createObjectURL(new Blob([text], { type }));
  const a = document.createElement('a');
  a.href = url;
  a.download = name;
  a.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}
export function TerminologySettings({
  live = true,
  active,
  detailsVisible = true,
  overviewActive,
  enablementTarget,
  enablementActions,
}: {
  live?: boolean;
  active: boolean;
  detailsVisible?: boolean;
  overviewActive?: boolean;
  enablementTarget?: HTMLElement | null;
  enablementActions?: import('react').ReactNode;
}) {
  useLocale();
  const preview = usePreviewExpansion('terminology');
  const feedback = useFeedbackTarget();
  const [data, setData] = useState<Library | null>(null),
    [error, setError] = useState(''),
    [busy, setBusy] = useState(false);
  const [readFailed, setReadFailed] = useState(false);
  const [showAnalysisHint, setShowAnalysisHint] = useState(false);
  const [query, setQuery] = useState(''),
    [masteredOnly, setMasteredOnly] = useState(false);
  const [favoritesOnly, setFavoritesOnly] = useState(false);
  const [name, setName] = useState('');
  const [management, setManagement] = useState('add');
  const managementRoot = useRef<HTMLDivElement>(null);
  const managementPanelsRef = useRevealTransition(management);
  const [resultLimit, setResultLimit] = useState(80);
  useEffect(() => setResultLimit(80), [query, masteredOnly, favoritesOnly]);
  useLayoutEffect(() => {
    const root = managementRoot.current;
    const reveal = (event: Event) => {
      const panel = (event.target as HTMLElement).closest<HTMLElement>('[data-term-management]');
      if (panel) flushSync(() => setManagement(panel.dataset.termManagement!));
    };
    root?.addEventListener('buddy-settings-detail-reveal', reveal);
    return () => root?.removeEventListener('buddy-settings-detail-reveal', reveal);
  }, [!!data]);
  const [expandedTerm, setExpandedTerm] = useState<string | null>(null);
  const resultsRoot = useRef<HTMLDivElement>(null);
  const detailId = useId();
  useLayoutEffect(() => {
    if (!active || !expandedTerm) return;
    const list = resultsRoot.current;
    const row = list?.querySelector<HTMLElement>('.term-result:has([aria-expanded="true"])');
    if (!list || !row) return;
    // 只调整词库自身的阅读位置，让展开的开头可见，不把整页拉回顶部。
    const bounds = list.getBoundingClientRect();
    const rect = row.getBoundingClientRect();
    const headerHeight = row.querySelector<HTMLElement>('.term-row')?.offsetHeight ?? rect.height;
    const detailHeight = row.querySelector<HTMLElement>('.term-result-detail')?.scrollHeight ?? 0;
    const expandedHeight = Math.max(rect.height, headerHeight + detailHeight);
    const visibleHeight = Math.min(expandedHeight, list.clientHeight);
    if (rect.top < bounds.top) list.scrollTop += rect.top - bounds.top;
    else if (rect.top + visibleHeight > bounds.bottom)
      list.scrollTop += rect.top + visibleHeight - bounds.bottom;
  }, [active, expandedTerm]);
  const load = (signal?: AbortSignal) =>
    request<Library>('terminology', undefined, signal)
      .then((library) => {
        if (signal?.aborted) return;
        setData(library);
        setReadFailed(false);
      })
      .catch(() => {
        if (!signal?.aborted) setReadFailed(true);
      });
  const readingActive = active || (overviewActive ?? !!enablementTarget);
  useEffect(() => {
    // Details page or visible overview switch reads once; leaving aborts any in-flight read.
    if (!live || !readingActive) return;
    const controller = new AbortController();
    void load(controller.signal);
    return () => controller.abort();
  }, [active, live, readingActive]);
  const hasPending = data?.imports?.jobs.some((job) => job.status === 'prepared');
  useEffect(() => {
    if (!live || !active || !hasPending || busy) return;
    const controller = new AbortController();
    let pending = false;
    const timer = setInterval(async () => {
      if (document.hidden || pending) return;
      pending = true;
      try {
        await load(controller.signal);
      } finally {
        pending = false;
      }
    }, 3000);
    return () => {
      clearInterval(timer);
      controller.abort();
    };
  }, [live, active, hasPending, busy]);
  async function command(payload: { action: string; [key: string]: unknown }) {
    feedback.capture();
    setBusy(true);
    setError('');
    setShowAnalysisHint(false);
    try {
      const state = await request<Library>('terminology', payload);
      setData(state);
      if (payload.semantic === true) setShowAnalysisHint(true);
      return true;
    } catch (e) {
      setError((e as Error).message);
      return false;
    } finally {
      setBusy(false);
    }
  }
  async function exportFile() {
    feedback.capture();
    setError('');
    try {
      const value = await request<{ filename: string; markdown: string; entries: Term[] }>(
        'terminology',
        { action: 'export' },
      );
      download(value.markdown, value.filename);
    } catch (e) {
      setError((e as Error).message);
    }
  }
  const prefs = data?.preferences;
  const { confirm, confirmation } = useConfirmation(
    `${prefs?.revision}:${data?.imports?.revision}`,
    busy,
  );
  const needle = query.trim().toLowerCase();
  const pendingJobs = useMemo(
    () =>
      (data?.imports?.jobs ?? []).filter(
        (job) => job.status !== 'done' && job.name.toLowerCase().includes(needle),
      ),
    [data?.imports?.jobs, needle],
  );
  const results = useMemo(() => {
    const entries = data?.entries ?? [];
    if (!needle && !masteredOnly && !favoritesOnly) return entries;
    const mastered = masteredOnly ? new Set(prefs?.mastered) : null;
    const favorites = favoritesOnly ? new Set(prefs?.favorites) : null;
    return entries.filter(
      (term) =>
        (!mastered || mastered.has(term.id)) &&
        (!favorites || favorites.has(term.id)) &&
        (!needle ||
          [term.name, term.english, ...term.aliases, ...term.category].some((value) =>
            value.toLowerCase().includes(needle),
          )),
    );
  }, [data?.entries, prefs?.mastered, prefs?.favorites, needle, masteredOnly, favoritesOnly]);
  return (
    <section
      className="settings-section"
      id="settings-terminology"
      aria-label={tr('术语释义设置')}
      onBlurCapture={feedback.track}
      onChangeCapture={feedback.track}
      onPointerDownCapture={feedback.track}
    >
      {confirmation}
      {showAnalysisHint && !error && (
        <Feedback text={tr('点击「分析」会将最近完成的问答发送给所选模型。')} />
      )}
      <style>{cardStyles}</style>
      <FeatureSwitch
        name={pageTitles.terminology}
        featurePage="terminology"
        portalTarget={enablementTarget}
        actions={enablementTarget ? enablementActions : undefined}
        checked={prefs?.enabled ?? false}
        disabled={busy || !prefs}
        onChange={(enabled) =>
          prefs && void command({ action: 'settings', revision: prefs.revision, enabled })
        }
      />
      <Feedback
        text={error || (!data && readFailed ? tr('请重新打开「术语释义」设置。') : '')}
        failed
        target={
          feedback.target?.closest('dialog')
            ? null
            : feedback.target || (!detailsVisible ? enablementTarget : null)
        }
      />
      {!prefs ? (
        !readFailed && !error && <p>{tr('正在读取术语库…')}</p>
      ) : (
        <>
          <PreviewSection
            id="terminology-preview"
            expanded={preview.expanded}
            onToggle={preview.toggle}
          >
            <div className="settings-local-preview">
              <PreviewFrame title={tr('术语卡片预览')} className="preview-chat-frame">
                <FeatureChatPreview
                  id="terms"
                  form={null}
                  view={null}
                  tasks={null}
                  mode="example"
                  active={active && detailsVisible && preview.expanded}
                  termPreferences={prefs}
                  example={{
                    terms: [sample, ...sampleTerms().filter((term) => term.id !== sample.id)],
                  }}
                />
              </PreviewFrame>
            </div>
          </PreviewSection>
          <SettingsDisclosure
            id="term-behavior"
            className="settings-disclosure settings-subsection"
            initiallyOpen={false}
          >
            <summary>
              <span>
                <span className="settings-disclosure-title">{tr('识别与操作')}</span>
                <span className="settings-disclosure-summary">
                  {tr('分析、联网补充与点击跳转')}
                </span>
              </span>
              <Icon name="chevron-right" />
            </summary>
            <div
              className="settings-disclosure-content term-behavior"
              role="group"
              aria-label={tr('识别与操作')}
            >
              <Toggle
                label={tr('允许点击分析聊天术语')}
                checked={prefs.semantic}
                disabled={busy}
                onChange={(semantic) =>
                  void command({ action: 'settings', revision: prefs.revision, semantic })
                }
              />
              <Toggle
                label={tr('分析时联网补充新词')}
                checked={prefs.autoExpand}
                disabled={busy}
                onChange={(autoExpand) =>
                  void command({ action: 'settings', revision: prefs.revision, autoExpand })
                }
              />
              <div className="settings-row">
                <label htmlFor="terms-jump-on-click">{tr('点击术语时跳转到上下文')}</label>
                <Switch
                  id="terms-jump-on-click"
                  checked={prefs.jumpOnClick ?? false}
                  disabled={busy}
                  onCheckedChange={(jumpOnClick) =>
                    void command({ action: 'settings', revision: prefs.revision, jumpOnClick })
                  }
                />
              </div>
            </div>
          </SettingsDisclosure>
          <SettingsDisclosure
            id="term-appearance"
            className="settings-disclosure settings-subsection term-section"
            initiallyOpen={false}
          >
            <summary>
              <span>
                <span className="settings-disclosure-title" id="term-appearance-title">
                  {tr('卡片外观')}
                </span>
                <span className="settings-disclosure-summary">{tr('背景材质与颜色')}</span>
              </span>
              <Icon name="chevron-right" />
            </summary>
            <div className="settings-disclosure-content">
              <Field id="term-material" label={tr('背景材质')}>
                <NativeSelect
                  id="term-material"
                  controlWidth="short"
                  aria-label={tr('术语卡片背景')}
                  disabled={busy}
                  value={prefs.cardMaterial || (prefs.cardStyle === 'frost' ? 'frosted' : 'matte')}
                  action={
                    prefs.cardMaterial === 'native-glass' && (
                      <LiquidVariantToggle
                        id="term-liquid-variant"
                        label={tr('术语卡片液态变体')}
                        disabled={busy}
                        value={prefs.cardLiquidVariant}
                        onChange={(cardLiquidVariant) =>
                          void command({
                            action: 'settings',
                            revision: prefs.revision,
                            cardLiquidVariant,
                          })
                        }
                      />
                    )
                  }
                  onChange={(e) =>
                    void command({
                      action: 'settings',
                      revision: prefs.revision,
                      cardMaterial: e.target.value,
                    })
                  }
                >
                  <option value="matte">{tr('哑光')}</option>
                  <option value="frosted">{tr('磨砂')}</option>
                  <option value="native-glass">{tr('液态')}</option>
                  <option value="black">{tr('纯黑')}</option>
                  <option value="custom">{tr('自定义')}</option>
                </NativeSelect>
              </Field>
              <SettingsCollapse open={prefs.cardMaterial === 'custom'} unmountOnExit>
                <Field id="term-custom-color" label={tr('背景颜色')}>
                  <Input
                    id="term-custom-color"
                    type="color"
                    aria-label={tr('术语卡片自定义颜色')}
                    disabled={busy}
                    value={prefs.cardCustomColor || '#33333a'}
                    onChange={(e) =>
                      void command({
                        action: 'settings',
                        revision: prefs.revision,
                        cardCustomColor: e.target.value,
                      })
                    }
                  />
                </Field>
              </SettingsCollapse>
            </div>
          </SettingsDisclosure>
          <section className="term-section" aria-labelledby="term-library-title">
            <div className="term-library-heading">
              <h2 id="term-library-title">{tr('术语库')}</h2>
              <span className="term-library-count">
                {tr('{{total}} 条 · 已掌握 {{mastered}} 条', {
                  total: data.entries.length,
                  mastered: prefs.mastered.length,
                })}
              </span>
            </div>
            <div className="term-library-tools">
              <Input
                type="search"
                aria-label={tr('搜索术语')}
                placeholder={tr('搜索名称、别名或分类')}
                value={query}
                onChange={(e) => setQuery(e.target.value)}
              />
              <SettingsDetail id="settings-library" title={tr('词库管理')}>
                <div ref={managementRoot}>
                  <SegmentedGroup
                    value={management}
                    as="nav"
                    className="settings-section-tabs"
                    aria-label={tr('词库管理操作')}
                    data-settings-navigation
                  >
                    <Button
                      type="button"
                      variant="ghost"
                      aria-pressed={management === 'add'}
                      onClick={() => setManagement('add')}
                    >
                      {tr('新增词条')}
                    </Button>
                    <Button
                      type="button"
                      variant="ghost"
                      aria-pressed={management === 'transfer'}
                      onClick={() => setManagement('transfer')}
                    >
                      {tr('导入与导出')}
                    </Button>
                  </SegmentedGroup>
                  <div ref={managementPanelsRef}>
                    <div
                      className="term-entry"
                      data-term-management="add"
                      hidden={management !== 'add'}
                    >
                      <Field id="term-name" label={tr('术语名称')}>
                        <textarea
                          id="term-name"
                          aria-label={tr('术语名称')}
                          className={inputStyles + ' min-h-24 resize-y py-2'}
                          placeholder={tr('每行一个名称')}
                          value={name}
                          onChange={(e) => setName(e.target.value)}
                        />
                      </Field>
                      <div className="settings-actions">
                        <Button
                          type="button"
                          disabled={busy || !name.trim()}
                          onClick={async () => {
                            if (
                              await command({
                                action: 'add-names',
                                names: name
                                  .split(/\r?\n/)
                                  .map((v) => v.trim())
                                  .filter(Boolean),
                              })
                            )
                              setName('');
                          }}
                        >
                          {tr('添加')}
                        </Button>
                      </div>
                    </div>

                    <div
                      className="term-actions"
                      data-settings-feedback-anchor
                      data-term-management="transfer"
                      hidden={management !== 'transfer'}
                    >
                      <label className="grid w-full gap-2">
                        <span className="settings-row-label">{tr('导入文件（最多 8 MB）')}</span>
                        <input
                          type="file"
                          aria-label={tr('导入术语文件')}
                          className={
                            inputStyles +
                            ' h-auto py-2 file:mr-3 file:border-0 file:bg-transparent file:text-foreground'
                          }
                          disabled={busy}
                          onChange={async (e) => {
                            const file = e.target.files?.[0];
                            e.target.value = '';
                            if (!file) return;
                            setError('');
                            setBusy(true);
                            try {
                              if (!file.size || file.size > 8_000_000)
                                throw Error(tr('文件需为 1 字节至 8 MB'));
                              setData(await uploadTerminology<Library>(file));
                            } catch (e) {
                              setError((e as Error).message);
                            } finally {
                              setBusy(false);
                            }
                          }}
                        />
                      </label>

                      <div className="settings-actions">
                        <Button
                          variant="outline"
                          type="button"
                          disabled={busy}
                          onClick={() => void exportFile()}
                        >
                          {tr('导出我的术语')}
                        </Button>
                        <Button
                          variant="ghost"
                          type="button"
                          disabled={busy}
                          onClick={() =>
                            confirm({
                              title: tr('重置词库？'),
                              description: tr(
                                '删除个人添加、导入内容、导入文件及待处理任务，保留基础词库和其中的收藏、掌握记录。',
                              ),
                              confirmLabel: tr('重置词库'),
                              action: () =>
                                command({
                                  action: 'reset-library',
                                  revision: data.imports?.revision ?? 0,
                                }),
                            })
                          }
                        >
                          {tr('重置词库')}
                        </Button>
                      </div>
                    </div>
                  </div>
                  {!!data.imports?.jobs.length && (
                    <section
                      className="term-import-jobs"
                      aria-label={tr('术语处理记录')}
                      data-settings-search-ignore
                    >
                      {data.imports.jobs.map((job) => (
                        <div className="term-import-job" key={job.id}>
                          <div>
                            <strong>{job.name}</strong>
                            {job.error ? (
                              <p role="alert">{tr(job.error)}</p>
                            ) : (
                              <span>{jobStatus(job)}</span>
                            )}
                          </div>
                          <div className="settings-actions">
                            {['prepared', 'error'].includes(job.status) && (
                              <Button
                                type="button"
                                variant="ghost"
                                disabled={busy}
                                onClick={() => void command({ action: 'retry-import', id: job.id })}
                              >
                                {tr('重试')}
                              </Button>
                            )}
                            <IconButton
                              aria-label={tr('移除记录：{{value1}}', { value1: job.name })}
                              disabled={busy}
                              onClick={() => void command({ action: 'remove-import', id: job.id })}
                            >
                              <Icon name="close" />
                            </IconButton>
                          </div>
                        </div>
                      ))}
                    </section>
                  )}
                </div>
              </SettingsDetail>
            </div>
            <div className="term-filters" role="group" aria-label={tr('词库筛选')}>
              <label>
                <input
                  type="checkbox"
                  checked={masteredOnly}
                  onChange={(e) => setMasteredOnly(e.target.checked)}
                />
                {tr('只看已掌握')}
              </label>
              <label>
                <input
                  type="checkbox"
                  checked={favoritesOnly}
                  onChange={(e) => setFavoritesOnly(e.target.checked)}
                />
                {tr('只看收藏')}
              </label>
            </div>
            <div className="term-results" ref={resultsRoot} data-settings-search-ignore>
              {!favoritesOnly &&
                !masteredOnly &&
                pendingJobs.map((job) => (
                  <div className="term-row" key={job.id}>
                    <span className="term-result-name">{job.name}</span>
                    <span className="term-import-status">{jobStatus(job)}</span>
                  </div>
                ))}
              {results.slice(0, resultLimit).map((t) => (
                <div
                  className="term-result"
                  data-settings-feedback-anchor
                  key={t.id}
                  onKeyDown={(event) => {
                    if (event.key !== 'Escape' || expandedTerm !== t.id) return;
                    event.preventDefault();
                    setExpandedTerm(null);
                    event.currentTarget
                      .querySelector<HTMLButtonElement>('.term-result-name')
                      ?.focus({ preventScroll: true });
                  }}
                >
                  <div className="term-row">
                    <button
                      type="button"
                      className="term-result-name"
                      aria-expanded={expandedTerm === t.id}
                      aria-controls={`${detailId}-${t.id}`}
                      onClick={() => setExpandedTerm((current) => (current === t.id ? null : t.id))}
                    >
                      <span>{t.name}</span>
                      {t.english && t.english !== t.name && (
                        <span className="term-result-english">{t.english}</span>
                      )}
                      <Icon name="chevron-down" />
                    </button>
                    <IconButton
                      aria-label={tr('{{value1}}：{{value2}}', {
                        value1: prefs.mastered.includes(t.id) ? tr('恢复提示') : tr('已掌握'),
                        value2: t.name,
                      })}
                      disabled={busy}
                      onClick={() =>
                        void command({
                          action: prefs.mastered.includes(t.id) ? 'restore' : 'master',
                          id: t.id,
                        })
                      }
                    >
                      <Icon name={prefs.mastered.includes(t.id) ? 'return' : 'check'} />
                    </IconButton>
                  </div>
                  <SettingsCollapse
                    open={expandedTerm === t.id}
                    id={`${detailId}-${t.id}`}
                    className="term-result-detail"
                    role="region"
                    aria-label={tr('{{value1}}释义', { value1: t.name })}
                  >
                    <p>{t.definition}</p>
                    {t.category.length > 0 && (
                      <p className="term-result-category">{t.category.join(' › ')}</p>
                    )}
                  </SettingsCollapse>
                </div>
              ))}
              {!results.length && (favoritesOnly || masteredOnly || !pendingJobs.length) && (
                <p className="settings-empty">{tr('没有找到匹配的术语。试试别的关键词。')}</p>
              )}
            </div>
            {results.length > resultLimit && (
              <div className="settings-actions">
                <Button
                  type="button"
                  variant="ghost"
                  onClick={() => setResultLimit((count) => count + 80)}
                >
                  {tr('显示更多')}
                </Button>
              </div>
            )}
          </section>
        </>
      )}
    </section>
  );
}
