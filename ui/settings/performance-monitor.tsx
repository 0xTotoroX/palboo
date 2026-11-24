import { useLocale } from '../shared/use-locale';
import { getLocale, tr } from '../shared/i18n.js';
/* [INPUT]: 性能设置传入的样本、采样与连接状态，performance-history 的有界历史。
 * [OUTPUT]: CPU/内存走势、宿主工作明细和整页长任务轨迹；关闭时清空历史并移除仪表。
 * [POS]: 设置页内的纯展示监视窗，无独立计时器、请求或动画循环。
 * [PROTOCOL]: 变更时更新此头部，然后检查 AGENTS.md。 */
import { useEffect, useId, useState } from 'react';
import {
  appendPerformancePoint,
  chartGeometry,
  numberOrNull,
  type PerformanceSample,
  type PerformancePoint,
} from './performance-history';
import './performance-monitor.css';

const labels: Record<string, string> = {
  get scan() {
    return tr('聊天检查');
  },
  get render() {
    return tr('工作台绘制');
  },
  get features() {
    return tr('功能状态');
  },
  get composer() {
    return tr('提示词入口');
  },
  get 'dock-observer'() {
    return tr('侧栏变化检查');
  },
  get 'dock-layout'() {
    return tr('侧栏布局');
  },
  get launcher() {
    return tr('左侧入口');
  },
  get 'launcher-rail'() {
    return tr('导航栏定位');
  },
  get 'desktop-status'() {
    return tr('桌面状态');
  },
  get 'desktop-typography'() {
    return tr('宿主字体');
  },
  get 'settings-appearance'() {
    return tr('设置配色');
  },
  get 'panel-state'() {
    return tr('面板状态投影');
  },
  get 'terms-check'() {
    return tr('术语检查');
  },
  get 'terms-scan'() {
    return tr('术语扫描');
  },
};
const memory = (bytes: number | null | undefined) =>
  bytes == null ? '—' : (bytes / 1024 / 1024).toFixed(1);
const clock = (at: number) => new Date(at).toLocaleTimeString(getLocale(), { hour12: false });

function Trend({
  history,
  metric,
  ceiling,
  unit,
}: {
  history: PerformancePoint[];
  metric: 'cpu' | 'memory';
  ceiling: number;
  unit: string;
}) {
  useLocale();
  const id = useId();
  const { segments, minutes } = chartGeometry(history, metric, ceiling);
  const end = segments.at(-1)?.at(-1);
  return (
    <div className="performance-trend">
      <span className="performance-axis">
        {metric === 'memory' ? memory(ceiling) : ceiling}
        {unit}
      </span>
      <svg
        viewBox="0 0 304 92"
        preserveAspectRatio="none"
        role="img"
        aria-label={tr('{{value1}}最近{{minutes}}分钟走势，{{value3}}个采样点', {
          value1: metric === 'cpu' ? tr('Palboo 后台 CPU') : tr('Palboo 后台物理内存'),
          minutes: minutes,
          value3: history.filter((p) => p[metric] !== null).length,
        })}
      >
        <defs>
          <linearGradient id={id} x1="0" y1="0" x2="0" y2="1">
            <stop stopColor="currentColor" stopOpacity=".22" />
            <stop offset="1" stopColor="currentColor" stopOpacity="0" />
          </linearGradient>
        </defs>
        <path
          className="performance-grid"
          d="M0 8H304 M0 46H304 M0 84H304 M76 8V84 M152 8V84 M228 8V84"
        />
        {segments.map((segment, index) => {
          const line = segment.map(({ x, y }, i) => `${i ? 'L' : 'M'}${x + 2},${y}`).join(' ');
          return (
            <g key={index}>
              {segment.length > 1 && (
                <path
                  d={`${line} L${segment.at(-1)!.x + 2},84 L${segment[0].x + 2},84 Z`}
                  fill={`url(#${id})`}
                />
              )}
              <path className="performance-line" d={line} />
            </g>
          );
        })}
        {end && (
          <g>
            <circle cx={end.x + 2} cy={end.y} r="7" fill="currentColor" opacity=".12" />
            <circle cx={end.x + 2} cy={end.y} r="2.8" fill="currentColor">
              <title>
                {clock(end.point.at)} ·{' '}
                {metric === 'memory' ? memory(end.point.memory) : end.point.cpu?.toFixed(1)}
                {unit}
              </title>
            </circle>
          </g>
        )}
      </svg>
      <div className="performance-chart-foot">
        {tr('最近 ')}
        {minutes}
        {tr(' 分钟')}
      </div>
    </div>
  );
}

export function PerformanceMonitor({
  sample,
  enabled,
  active,
  connected,
  failed,
}: {
  sample: PerformanceSample | null;
  enabled: boolean;
  active: boolean;
  connected: boolean;
  failed: boolean;
}) {
  useLocale();
  const [history, setHistory] = useState<PerformancePoint[]>([]);
  useEffect(() => {
    if (!enabled) {
      setHistory([]);
      return;
    }
    if (sample) setHistory((previous) => appendPerformancePoint(previous, sample));
  }, [enabled, sample]);
  if (!enabled) return null;
  // 保存失败或断连时不把上次成功读数伪装成当前数据；历史只留作参考。
  const current = enabled && !failed ? sample : null;
  const cpu = numberOrNull(current?.backend.cpuPercent);
  const bytes = numberOrNull(current?.backend.memoryBytes);
  const host = connected && current?.host && current.host.intervalMs > 0 ? current.host : null;
  const points = enabled ? history : [];
  const cpuCeiling = Math.max(5, Math.ceil(Math.max(0, ...points.map((p) => p.cpu ?? 0)) / 5) * 5);
  const memoryCeiling =
    Math.max(
      32,
      Math.ceil(Math.max(0, ...points.map((p) => (p.memory ?? 0) / 1048576)) / 32) * 32,
    ) * 1048576;
  const work = Object.entries(labels).map(([name, label]) => ({ label, ...host?.work[name] }));
  const maximumWork = Math.max(1, ...work.map((item) => item.totalMs ?? 0));
  const status = !enabled
    ? tr('监测已暂停')
    : failed
      ? tr('采样暂不可用')
      : !active
        ? tr('采样已暂停')
        : !current
          ? tr('等待首个样本')
          : tr('正在采样');
  const ticks = points.slice(-36);
  const maxTasks = Math.max(1, ...ticks.map((point) => point.longTasks ?? 0));
  return (
    <div className="performance-dashboard" data-paused={!enabled} aria-label={tr('运行监视器')}>
      {(!enabled || failed || !active || !current) && (
        <p className="performance-status" role="status">
          {status}
        </p>
      )}
      <div className="performance-primary" aria-label={tr('性能读数')}>
        <section
          className="performance-instrument"
          data-metric="cpu"
          aria-label={tr('Palboo 后台 CPU')}
        >
          <div className="performance-instrument-title">
            <h3 title={tr('Palboo 后台进程；100% 表示占用一个核心')}>Palboo CPU</h3>
          </div>
          <div className="performance-value-row">
            <p className="performance-value">
              {cpu == null ? (
                '—'
              ) : (
                <>
                  {cpu.toFixed(1)}
                  <small>%</small>
                </>
              )}
            </p>
            <svg className="performance-dial" viewBox="0 0 64 64" aria-hidden="true">
              <circle className="performance-dial-track" cx="32" cy="32" r="26" />
              <circle
                className="performance-dial-value"
                cx="32"
                cy="32"
                r="26"
                pathLength="100"
                strokeDasharray={`${Math.min(cpu ?? 0, 100)} 100`}
              />
            </svg>
          </div>
          <Trend history={points} metric="cpu" ceiling={cpuCeiling} unit="%" />
        </section>
        <section
          className="performance-instrument"
          data-metric="memory"
          aria-label={tr('Palboo 后台物理内存')}
        >
          <div className="performance-instrument-title">
            <h3 title={tr('Palboo 后台物理内存，不含独立窗口')}>{tr('Palboo 内存')}</h3>
          </div>
          <div className="performance-value-row">
            <p className="performance-value">
              {memory(bytes)}
              <small> MB</small>
            </p>
          </div>
          <Trend history={points} metric="memory" ceiling={memoryCeiling} unit=" MB" />
        </section>
      </div>
      <div className="performance-host-work">
        <div>
          <h3 title={tr('仅统计 Palboo 在 Codex 页面内已计时的同步工作')}>
            {tr('Palboo 页面耗时')}
          </h3>
        </div>
        <p className="performance-work-value">
          {host ? host.busyMs.toFixed(1) : '—'}
          <span>
            {' '}
            ms{host ? tr(' / {{value1}} 秒', { value1: (host.intervalMs / 1000).toFixed(1) }) : ''}
          </span>
        </p>
        <div className="performance-work-track" aria-hidden="true">
          <div
            style={{
              transform: `scaleX(${host ? Math.min(1, host.busyMs / host.intervalMs) : 0})`,
            }}
          />
        </div>
      </div>
      <section className="performance-host" aria-label={tr('Codex 整页指标')}>
        <div className="performance-host-heading">
          <h3 title={tr('包含 Codex 自身，不能视为 Palboo 独占')}>{tr('Codex 整页')}</h3>
        </div>
        <div className="performance-host-metrics">
          <div>
            <span>{tr('JS 内存')}</span>
            <strong>
              {memory(host?.hostJsHeapBytes)}
              <small> MB</small>
            </strong>
          </div>
          <div>
            <span title={tr('执行超过 50 ms 的页面任务')}>{tr('长任务')}</span>
            <strong data-alert={!!host?.hostLongTasks}>
              {host ? host.hostLongTasks : '—'}
              <small>{tr(' 次')}</small>
            </strong>
          </div>
          <div>
            <span>{tr('最长任务')}</span>
            <strong>
              {host ? host.hostLongestTaskMs.toFixed(0) : '—'}
              <small> ms</small>
            </strong>
          </div>
        </div>
        <div className="performance-events" aria-label={tr('最近采样中的整页长任务次数')}>
          {Array.from({ length: 36 }, (_, index) => {
            const point = ticks[index - (36 - ticks.length)];
            const count = point?.longTasks;
            return (
              <span
                key={index}
                data-event={count != null && count > 0}
                data-known={count != null}
                style={{
                  height:
                    count == null || count === 0
                      ? '3px'
                      : `${Math.max(20, (count / maxTasks) * 100)}%`,
                }}
                title={
                  point
                    ? tr('{{value1}} · {{value2}}', {
                        value1: clock(point.at),
                        value2:
                          count == null
                            ? tr('未采到宿主数据')
                            : tr('{{count}} 次长任务', { count }),
                      })
                    : tr('尚无样本')
                }
              />
            );
          })}
        </div>
      </section>

      {host && (
        <section className="performance-details">
          <h3>{tr('工作明细')}</h3>
          <div className="performance-work-list">
            {work.map((item) => (
              <div className="performance-work-item" key={item.label}>
                <div>
                  <span>{item.label}</span>
                  <span>
                    {(item.totalMs ?? 0).toFixed(1)} ms{' '}
                    <small>
                      · {item.count ?? 0}
                      {tr(' 次')}
                    </small>
                  </span>
                </div>
                <div className="performance-mini-track">
                  <span style={{ transform: `scaleX(${(item.totalMs ?? 0) / maximumWork})` }} />
                </div>
              </div>
            ))}
          </div>
        </section>
      )}
    </div>
  );
}
