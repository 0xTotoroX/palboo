/*
 * [INPUT]: 功能启停、页面/连接可用状态、设置导航与认证归档接口。
 * [OUTPUT]: 停用提示与开关导航；启用后手选聊天来源和保护范围，预览并确认当前批次。
 * [POS]: 功能 → 聊天归档，不保存配置。
 * [PROTOCOL]: 变更时更新此头部，然后检查 AGENTS.md。
 */
import {
  useContext,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type Dispatch,
  type RefObject,
  type SetStateAction,
} from 'react';
import { tr } from '../shared/i18n.js';
import { Icon } from '../shared/icons/react';
import { request } from './api';
import { Button } from './components/ui/button';
import { Card } from './components/ui/card';
import { Input } from './components/ui/input';
import { NativeSelect } from './components/ui/native-select';
import { useConfirmation } from './settings-confirmation';
import {
  ArchiveSessions,
  ArchiveSourceOptions,
  archiveSourceLabel,
  archiveCliLabel,
  type ArchiveSource,
  type ArchiveSession,
} from './chat-archive-sessions';
import { FeatureDetailsContext, Field } from './settings-controls';
import { SettingsCollapse } from './settings-collapse';
import { SettingsDisclosure } from './settings-disclosure';

const archiveConfirm = {
  all: '归档所有范围内的 {{count}} 个聊天？',
  local: '归档 {{count}} 个本地聊天？',
  cloud: '归档 {{count}} 个 Codex 云端聊天？',
  chatgpt: '归档 {{count}} 个普通 ChatGPT 对话？',
  'chatgpt-work': '归档 {{count}} 个 ChatGPT Work 对话？',
} satisfies Record<ArchiveSource, string>;
type ArchiveInventory = {
  source?: Exclude<ArchiveSource, 'local'>;
  total: number;
  scopes?: { source: Exclude<ArchiveSource, 'all'>; total: number; count?: number }[];
  groups: { cli: string; count: number }[];
  projects?: { id: string; label: string | null; count: number }[];
};
type ArchivePreview = ArchiveInventory & {
  id: string;
  cli: string | null;
  filters?: Record<string, unknown>;
  count: number;
  running: number | null;
  scheduled: number | null;
  sessions?: ArchiveSession[];
};
type ArchiveResult = { archived: number; failed: number; skipped: number; verified?: boolean };
const initialRule = {
  project: '',
  time: 'all',
  dateField: 'updated',
  from: '',
  through: '',
  inactiveDays: '7',
  keepRecent: '0',
  protection: 'none',
};
type RuleDraft = typeof initialRule;

type ArchivePageProps = {
  disabled: boolean;
  targetId: string | null;
  notify: (text: string, failed?: boolean) => void;
};

export function ChatArchiveSettings({
  enabled = true,
  ...props
}: ArchivePageProps & { enabled?: boolean }) {
  const navigate = useContext(FeatureDetailsContext);
  // 草稿跨切页保留。正在宿主执行的请求也跨启停排队，避免重新开启时碰到忙锁。
  const pendingRequest = useRef<Promise<unknown> | null>(null);
  const [source, setSource] = useState<ArchiveSource>('local');
  const scope = useState<string>();
  const rules = useState(initialRule);
  const cloudRules = useState(initialRule);
  const chatGptRules = useState(initialRule);
  const allRules = useState(initialRule);
  const workRules = useState(initialRule);
  if (!enabled) {
    return (
      <Card id="chat-archive">
        <p role="status">{tr('聊天归档已停用。')}</p>
        <div className="settings-actions" data-settings-navigation>
          <Button asChild variant="outline">
            <a
              href="#settings-features"
              onClick={(event) => {
                if (!navigate || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey)
                  return;
                event.preventDefault();
                navigate('features');
              }}
            >
              {tr('功能开关')}
            </a>
          </Button>
        </div>
      </Card>
    );
  }
  return (
    <ArchiveSessionForm
      key={JSON.stringify([props.targetId, props.disabled, source])}
      {...props}
      pendingRequest={pendingRequest}
      scope={scope}
      rules={
        {
          all: allRules,
          local: rules,
          cloud: cloudRules,
          chatgpt: chatGptRules,
          'chatgpt-work': workRules,
        }[source]
      }
      source={source}
      setSource={setSource}
    />
  );
}

function ArchiveSessionForm({
  disabled,
  targetId,
  notify,
  pendingRequest,
  source,
  setSource,
  scope: [localCli, setCli],
  rules: [rule, setRule],
}: ArchivePageProps & {
  pendingRequest: RefObject<Promise<unknown> | null>;
  source: ArchiveSource;
  setSource: (source: ArchiveSource) => void;
  scope: [string | undefined, Dispatch<SetStateAction<string | undefined>>];
  rules: [RuleDraft, Dispatch<SetStateAction<RuleDraft>>];
}) {
  const cloud = source === 'cloud';
  const local = source === 'local';
  const cli = local ? localCli : '';
  const [listing, setListing] = useState(false);
  const [previewing, setPreviewing] = useState(false);
  const [refresh, setRefresh] = useState(0);
  const [inventory, setInventory] = useState<ArchiveInventory>();
  const mounted = useRef(false);
  useLayoutEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);
  const loading = listing || previewing;
  const { confirm, confirmation } = useConfirmation(targetId ?? undefined, disabled || listing);
  const project = inventory?.projects?.find(({ id }) => id === rule.project);
  const projectMissing = Boolean(rule.project && !project);
  const changeRule = (patch: Partial<RuleDraft>) =>
    setRule((current) => ({ ...current, ...patch }));
  const latestNotify = useRef(notify);
  const keepWriteNotice = useRef(false);
  const noticeOrigin = useRef<'list' | 'action' | null>(null);
  latestNotify.current = notify;
  function reportAction(text: string, failed = false) {
    noticeOrigin.current = 'action';
    latestNotify.current(text, failed);
  }

  useEffect(() => {
    if (disabled) return;
    let active = true;
    const reportListError = !keepWriteNotice.current;
    keepWriteNotice.current = false;
    setListing(true);
    // Let an earlier request settle so a quick return does not hit the host's busy lock.
    const task = Promise.resolve(pendingRequest.current)
      .catch(() => {})
      .then(async () => {
        if (!active || !mounted.current) return;
        try {
          const inventory = await request<ArchiveInventory>('chat-archive', {
            op: 'list',
            ...(source !== 'local' ? { source } : {}),
          });
          if ((inventory.source ?? 'local') !== source)
            throw Error(
              tr(
                source === 'all'
                  ? '当前连接不支持所有范围归档。'
                  : source === 'cloud'
                    ? '当前连接不支持 Codex 云端聊天归档。'
                    : '当前连接不支持 ChatGPT 对话归档。',
              ),
            );
          if (!active || !mounted.current) return;
          if (noticeOrigin.current === 'list') {
            noticeOrigin.current = null;
            latestNotify.current('');
          }
          setInventory(inventory);
          if (source === 'local')
            setCli((value) =>
              value && !inventory.groups.some((group) => group.cli === value) ? undefined : value,
            );
        } catch (error) {
          if (reportListError && active && mounted.current) {
            noticeOrigin.current = 'list';
            latestNotify.current(archiveReadMessage(error, 'list'), true);
          }
        }
      });
    pendingRequest.current = task;
    void task.finally(() => {
      if (pendingRequest.current === task) pendingRequest.current = null;
      if (active && mounted.current) setListing(false);
    });
    return () => {
      active = false;
    };
  }, [disabled, refresh, pendingRequest, setCli, source]);

  function read(action: () => Promise<void>) {
    if (!mounted.current || disabled || pendingRequest.current) return;
    if (noticeOrigin.current) {
      noticeOrigin.current = null;
      latestNotify.current('');
    }
    setPreviewing(true);
    const task = action()
      .catch((error: unknown) => {
        if (mounted.current) reportAction(archiveReadMessage(error, 'preview'), true);
      })
      .finally(() => {
        if (pendingRequest.current === task) pendingRequest.current = null;
        if (mounted.current) setPreviewing(false);
      });
    pendingRequest.current = task;
    return task;
  }

  function preview() {
    if (cli === undefined || projectMissing) return;
    const filters = {
      ...(rule.project ? { project: rule.project } : {}),
      ...(rule.time === 'inactive' ? { inactiveDays: Number(rule.inactiveDays) } : {}),
      ...(rule.time === 'range'
        ? {
            dateField: rule.dateField,
            ...(rule.from ? { from: rule.from } : {}),
            ...(rule.through ? { through: rule.through } : {}),
          }
        : {}),
      ...(Number(rule.keepRecent) ? { keepRecent: Number(rule.keepRecent) } : {}),
      ...(rule.protection === 'all' ? { protect: true } : {}),
      ...(rule.protection === 'pinned' ? { keepPinned: true } : {}),
    };
    const appliedRules = Object.entries(filters);
    return read(async () => {
      const { sessions, ...plan } = await request<ArchivePreview>('chat-archive', {
        op: 'preview',
        cli: cli || null,
        ...(!local ? { source } : {}),
        includeSessions: true,
        ...(appliedRules.length ? { filters } : {}),
      });
      if (!mounted.current) return;
      if (
        (plan.source ?? 'local') !== source ||
        plan.cli !== (cli || null) ||
        appliedRules.some(([key, value]) => plan.filters?.[key] !== value) ||
        !Array.isArray(sessions) ||
        sessions.length !== plan.count
      ) {
        reportAction(tr(archivePreviewNotice), true);
        return;
      }
      setInventory(plan);
      if (!plan.count) {
        reportAction(tr('没有符合条件的聊天。请调整筛选条件。'));
        return;
      }
      const cliCounts = new Map<string, number>();
      for (const session of sessions)
        cliCounts.set(session.cli, (cliCounts.get(session.cli) ?? 0) + 1);
      const cliSummary =
        !plan.cli && cliCounts.size
          ? [...cliCounts.entries()].map(([id, count]) =>
              cliCounts.size > 1 ? `${archiveCliLabel(id)} ${count}` : archiveCliLabel(id),
            )
          : [];
      const uniqueProjects = new Set(sessions.map((session) => session.projectLabel ?? ''));
      const singleProject =
        !project && uniqueProjects.size === 1 ? sessions[0]?.projectLabel : null;
      const dateSummary = filters.inactiveDays
        ? tr('超过 {{days}} 天未活动', { days: filters.inactiveDays })
        : filters.from && filters.through
          ? tr(
              filters.dateField === 'created'
                ? '创建日期 {{from}} 至 {{through}}'
                : '最近活动 {{from}} 至 {{through}}',
              { from: filters.from, through: filters.through },
            )
          : filters.from
            ? tr(filters.dateField === 'created' ? '创建日期自 {{date}}' : '最近活动自 {{date}}', {
                date: filters.from,
              })
            : filters.through
              ? tr(
                  filters.dateField === 'created' ? '创建日期至 {{date}}' : '最近活动至 {{date}}',
                  { date: filters.through },
                )
              : tr('不限时间');
      const scopeSummary = [
        ...(source === 'all'
          ? (plan.scopes ?? []).map((s) =>
              tr('{{label}}（{{count}}）', {
                label: archiveSourceLabel(s.source),
                count: s.count,
              }),
            )
          : cliSummary),
        project
          ? tr('项目：{{project}}', { project: project.label ?? tr('项目外') })
          : singleProject
            ? tr('项目：{{project}}', { project: singleProject })
            : plan.projects
              ? tr('全部项目')
              : '',
        dateSummary,
        filters.keepRecent ? tr('每项目保留最近 {{count}} 条', { count: filters.keepRecent }) : '',
        filters.protect
          ? tr(
              source === 'all'
                ? '保留置顶聊天及进行中或关联计划任务的 Codex 聊天'
                : '保护置顶、进行中与计划任务',
            )
          : '',
        filters.keepPinned ? tr('保留置顶聊天') : '',
      ]
        .filter(Boolean)
        .join(' · ');
      const impact = [
        plan.running ? tr('将停止 {{running}} 个进行中的聊天。', plan) : '',
        plan.scheduled ? tr('将移除 {{scheduled}} 个聊天关联的计划任务。', plan) : '',
      ]
        .filter(Boolean)
        .join(' ');
      confirm({
        title:
          local && plan.cli
            ? tr('归档 {{label}} 的 {{count}} 个本地聊天？', {
                label: archiveCliLabel(plan.cli),
                count: plan.count,
              })
            : tr(archiveConfirm[source], { count: plan.count }),
        description: scopeSummary,
        notice: impact ? (
          <div className="archive-confirm-impact" role="note">
            <Icon name="warning" className="archive-confirm-impact-icon" />
            <span>{impact}</span>
          </div>
        ) : undefined,
        details: (
          <ArchiveSessions
            sessions={sessions.map((session) => ({
              ...session,
              source: session.source ?? (source === 'all' ? undefined : source),
            }))}
            dateField={filters.dateField === 'created' ? 'created' : 'updated'}
          />
        ),
        footerNote: tr('可在 ChatGPT 的「设置 → 已归档的聊天」中恢复。'),
        confirmLabel: tr(plan.cli || appliedRules.length ? '确认归档' : '全部归档'),
        action: async () => {
          if (!mounted.current || disabled || pendingRequest.current) return;
          const write = request<ArchiveResult>('chat-archive', { op: 'apply', id: plan.id });
          pendingRequest.current = write;
          let result: ArchiveResult;
          try {
            result = await write;
          } catch (error) {
            if (!mounted.current) return;
            const expired = matchesArchiveError(error, '归档预览已失效，请重新预览。');
            reportAction(tr(expired ? archivePreviewNotice : archiveUnknownNotice), true);
            keepWriteNotice.current = true;
            setRefresh((value) => value + 1);
            return;
          } finally {
            if (pendingRequest.current === write) pendingRequest.current = null;
          }
          if (!mounted.current) return;
          const incomplete = result.failed > 0 || result.skipped > 0;
          keepWriteNotice.current = result.verified === false || incomplete;
          setInventory(undefined);
          setRefresh((value) => value + 1);
          if (result.verified === false) {
            reportAction(tr(archiveUnknownNotice), true);
          } else if (incomplete) {
            reportAction(
              tr(
                '已归档 {{archived}} 个聊天，失败 {{failed}} 个，未处理 {{skipped}} 个。请重新预览剩余聊天。',
                result,
              ),
              true,
            );
          }
        },
      });
    });
  }

  return (
    <Card id="chat-archive">
      <h2>{archiveSourceLabel(source)}</h2>
      <Field id="chat-archive-host" label={tr('归档范围')}>
        <NativeSelect
          id="chat-archive-host"
          value={source}
          disabled={disabled || loading}
          onChange={(event) => setSource(event.target.value as ArchiveSource)}
        >
          <ArchiveSourceOptions />
        </NativeSelect>
      </Field>
      {source === 'all' && inventory?.scopes && (
        <p className="settings-help">
          {inventory.scopes
            .map((s) =>
              tr('{{label}}（{{count}}）', {
                label: archiveSourceLabel(s.source),
                count: s.total,
              }),
            )
            .join(' · ')}
        </p>
      )}
      {inventory && (
        <div
          className="settings-control-group"
          data-settings-navigation
          onChange={(event) => event.stopPropagation()}
          onKeyDown={(event) => {
            if (event.key === 'Enter' && event.target instanceof HTMLInputElement)
              event.preventDefault();
          }}
        >
          {local && (
            <Field id="chat-archive-scope" label={tr('聊天来源')}>
              <NativeSelect
                id="chat-archive-scope"
                value={cli === undefined ? '' : cli ? `cli:${cli}` : 'all'}
                disabled={disabled || loading}
                onChange={(event) => {
                  const value = event.target.value;
                  setCli(value === 'all' ? '' : value.slice('cli:'.length));
                }}
              >
                <option value="" disabled>
                  {tr('请选择')}
                </option>
                <option value="all">
                  {tr('全部本地聊天（{{count}}）', { count: inventory.total })}
                </option>
                {inventory.groups.map(({ cli, count }) => (
                  <option key={cli} value={`cli:${cli}`}>
                    {tr('{{label}}（{{count}}）', { label: archiveCliLabel(cli), count })}
                  </option>
                ))}
              </NativeSelect>
            </Field>
          )}
          {inventory.projects && (
            <Field id="chat-archive-project" label={tr('项目')}>
              <NativeSelect
                id="chat-archive-project"
                value={rule.project}
                disabled={disabled || loading}
                onChange={(event) => changeRule({ project: event.target.value })}
              >
                <option value="">{tr('全部项目')}</option>
                {projectMissing && (
                  <option value={rule.project} disabled>
                    {tr('所选项目暂无可归档聊天')}
                  </option>
                )}
                {inventory.projects.map(({ id, label, count }) => (
                  <option key={id} value={id}>
                    {tr('{{label}}（{{count}}）', { label: label ?? tr('项目外'), count })}
                  </option>
                ))}
              </NativeSelect>
            </Field>
          )}
          <SettingsDisclosure
            id="chat-archive-filters"
            className="settings-disclosure settings-subsection"
            initiallyOpen={false}
          >
            <summary>
              <span>
                <span className="settings-disclosure-title">{tr('筛选与保护')}</span>
                <span className="settings-disclosure-summary">{tr('时间、保留条数与归档保护')}</span>
              </span>
              <Icon name="chevron-right" />
            </summary>
            <div className="settings-disclosure-content">
          <Field id="chat-archive-time" label={tr('时间条件')}>
            <NativeSelect
              id="chat-archive-time"
              value={rule.time}
              disabled={disabled || loading}
              onChange={(event) => changeRule({ time: event.target.value })}
            >
              <option value="all">{tr('不限时间')}</option>
              <option value="inactive">{tr('按未活动天数')}</option>
              <option value="range">{tr('按日期区间')}</option>
            </NativeSelect>
          </Field>
          <SettingsCollapse open={rule.time === 'inactive'} unmountOnExit>
            <Field id="chat-archive-days" label={tr('未活动超过（天）')}>
              <Input
                id="chat-archive-days"
                type="number"
                min={1}
                step={1}
                value={rule.inactiveDays}
                disabled={disabled || loading}
                onChange={(event) => changeRule({ inactiveDays: event.target.value })}
              />
            </Field>
          </SettingsCollapse>
          <SettingsCollapse open={rule.time === 'range'} unmountOnExit>
            <Field id="chat-archive-date-field" label={tr('日期依据')}>
              <NativeSelect
                id="chat-archive-date-field"
                value={rule.dateField}
                disabled={disabled || loading}
                onChange={(event) => changeRule({ dateField: event.target.value })}
              >
                <option value="updated">{tr('最近活动日期')}</option>
                <option value="created">{tr('创建日期')}</option>
              </NativeSelect>
            </Field>
            <Field id="chat-archive-from" label={tr('起始日期')}>
              <Input
                id="chat-archive-from"
                type="date"
                value={rule.from}
                max={rule.through || undefined}
                disabled={disabled || loading}
                onChange={(event) => changeRule({ from: event.target.value })}
              />
            </Field>
            <Field id="chat-archive-through" label={tr('结束日期')}>
              <Input
                id="chat-archive-through"
                type="date"
                value={rule.through}
                min={rule.from || undefined}
                disabled={disabled || loading}
                onChange={(event) => changeRule({ through: event.target.value })}
              />
            </Field>
          </SettingsCollapse>
          {(inventory.projects || source === 'all') && (
            <>
              <Field id="chat-archive-keep" label={tr('每个项目保留最近（条）')}>
                <Input
                  id="chat-archive-keep"
                  type="number"
                  min={0}
                  step={1}
                  value={rule.keepRecent}
                  disabled={disabled || loading}
                  onChange={(event) => changeRule({ keepRecent: event.target.value })}
                />
              </Field>
              <Field id="chat-archive-protect" label={tr('归档保护')}>
                <NativeSelect
                  id="chat-archive-protect"
                  value={rule.protection}
                  disabled={disabled || loading}
                  onChange={(event) => changeRule({ protection: event.target.value })}
                >
                  <option value="none">{tr('无')}</option>
                  <option value="pinned">{tr('保留置顶聊天')}</option>
                  {source === 'all' && (
                    <option value="all">
                      {tr('保留置顶聊天及进行中或关联计划任务的 Codex 聊天')}
                    </option>
                  )}
                  {(local || cloud) && (
                    <option value="all">{tr('保留置顶、进行中和有计划任务的聊天')}</option>
                  )}
                </NativeSelect>
              </Field>
            </>
          )}
            </div>
          </SettingsDisclosure>
        </div>
      )}
      {!disabled && inventory?.total === 0 && (
        <p className="settings-help" role="status">
          {tr('所选范围没有可归档的聊天。')}
        </p>
      )}
      <div className="settings-actions" data-settings-navigation>
        <Button
          type="button"
          variant="ghost"
          disabled={disabled || loading}
          aria-busy={listing}
          onClick={() => setRefresh((value) => value + 1)}
        >
          {tr('刷新')}
        </Button>
        <Button
          type="button"
          variant="outline"
          disabled={
            disabled ||
            loading ||
            !inventory?.total ||
            cli === undefined ||
            projectMissing ||
            (rule.time === 'inactive' && Number(rule.inactiveDays) < 1) ||
            (rule.time === 'range' && !rule.from && !rule.through)
          }
          aria-busy={previewing}
          onClick={() => void preview()}
        >
          {tr('预览归档')}
        </Button>
      </div>
      {confirmation}
    </Card>
  );
}

const archivePreviewNotice = '未能确认归档预览。请重新预览。';
const archiveUnknownNotice = '无法确认归档结果。请先在 ChatGPT 设置中查看「已归档的聊天」。';

function matchesArchiveError(error: unknown, source: string) {
  return (
    error instanceof Error &&
    (error.message === source || error.message === tr(source, { lng: 'en' }))
  );
}

function archiveReadMessage(error: unknown, phase: 'list' | 'preview') {
  if (matchesArchiveError(error, '尚未连接 Codex'))
    return tr('连接 Codex 后可预览归档。请查看「设置 → Codex 连接」。');
  if (phase === 'list') {
    const unsupported = [
      '当前连接不支持所有范围归档。',
      '当前连接不支持 Codex 云端聊天归档。',
      '当前连接不支持 ChatGPT 对话归档。',
    ];
    if (unsupported.some((copy) => matchesArchiveError(error, copy)))
      return tr('当前无法读取此归档范围。请选择其他范围。');
    return tr('暂时未读到聊天列表。请点「刷新」。');
  }
  const invalidRule = '归档规则无效，请检查项目、日期和保留数量。';
  return tr(matchesArchiveError(error, invalidRule) ? invalidRule : archivePreviewNotice);
}
