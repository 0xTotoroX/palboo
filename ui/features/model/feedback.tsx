/* [INPUT]: Model snapshot or action feedback from the existing host and local service.
 * [OUTPUT]: Localized recovery guidance for the model panel and read-only refresh affordances.
 * [POS]: Presentation boundary. Host diagnostics and the model write protocol stay intact.
 * [PROTOCOL]: Keep model/AGENTS.md in sync. */
import { tr } from '../../shared/i18n.js';

export type ModelAction = 'apply' | 'refresh' | 'preferences';
type Recovery = 'refresh' | 'verify' | 'reload';
export type ModelNotice = { message: string; recovery?: Recovery };

const missingChat = '打开要切换模型的聊天，然后再选模型。';
const changedChat = '聊天已变化，请重新选择模型。';
const reconnect = '无法连接 Codex。请在「设置 → 系统 → Codex 连接」查看状态。';
const unavailable = '暂时无法使用当前聊天的模型菜单。';
const reading = '暂时未读到模型列表。';
const changedOptions = '可用选项已变化，请重新选择。';
const verify = '无法确认切换结果。';

const reasons: ReadonlyArray<readonly [ModelNotice, readonly string[]]> = [
  [
    { message: missingChat },
    ['无法唯一确认聊天身份与输入框，请选择目标聊天', '尚未连接可操作的聊天', '目标不可用'],
  ],
  [
    { message: changedChat, recovery: 'refresh' },
    ['聊天来源已过期，请刷新后重试', '目标聊天或 DOM 已变化', '目标身份或 DOM 已替换'],
  ],
  [
    { message: reconnect },
    [
      '尚未连接 Codex',
      '尚未连接 Codex；请先在设置中连接宿主',
      '宿主模型连接暂不可用，请稍后刷新',
      '适配器已销毁',
    ],
  ],
  [
    { message: 'Codex 连接已变化。', recovery: 'refresh' },
    [
      '连接已变化，请重新核对当前聊天',
      '连接已变化，操作已停止',
      '连接已变化，旧操作结果不再适用于当前聊天',
    ],
  ],
  [
    { message: reading, recovery: 'refresh' },
    ['暂未读取到模型，请刷新重试', '未收到官方模型列表，请稍后重新刷新'],
  ],
  [
    { message: unavailable, recovery: 'refresh' },
    ['官方 {{section}} 菜单不可用', '官方控件已失效', '官方模型选择已禁用'],
  ],
  [
    { message: '关闭 Codex 中打开的菜单，再选模型。' },
    ['另一个官方菜单仍然打开，请先关闭该菜单再选择模型'],
  ],
  [
    { message: '独立的 Model Deck 已开启。关闭它后再切换模型。' },
    ['Model Deck 正在运行', 'Model Deck 正在运行，请显式关闭后重试'],
  ],
  [
    { message: changedOptions, recovery: 'refresh' },
    ['官方模型能力已变化', '官方配置已变化，请刷新后重试', '目标或修订号已过期，请刷新后重试'],
  ],
  [
    { message: '这个选项当前不可用。请换一个选项。' },
    [
      '完整配置不受官方能力支持，未做任何修改',
      '官方 {{section}} 选项不存在、重复、锁定或被禁用',
      '官方推理滑块不可用',
      '官方推理档位不可达',
      '官方超快选项不可用',
    ],
  ],
  [
    { message: '请在 Codex 的模型菜单里选择这个思考档位。' },
    ['官方简洁滑块不提供持续强度，请在官方菜单选择'],
  ],
  [
    { message: '等当前操作结束后再选模型。' },
    ['已有功能操作正在进行', '已有模型操作正在进行，请稍后重试', '正在切换模型，请稍后重试'],
  ],
  [
    { message: '当前模型设置暂时无法确认。', recovery: 'verify' },
    ['官方模型显示与选中状态不一致', '官方完整配置无法精确回读', '官方速度状态未知'],
  ],
  [
    { message: verify, recovery: 'verify' },
    [
      '模型配置未能确认，请刷新后重试',
      '模型切换超时，请刷新后重试',
      '连接中断或操作超时，实际配置尚未确认，请刷新核对',
      '官方 {{section}} 切换未生效',
      '官方滑块同时改变了模型，请核对当前配置',
      '官方完整配置与请求不一致',
      '实际配置尚未确认',
      '请刷新核对实际配置',
    ],
  ],
  [
    { message: '模型版本已切换。请在 ChatGPT 的模型菜单中核对回答档位。' },
    ['模型版本已切换，请核对回答档位'],
  ],
  [
    { message: '请在 Palboo 设置中开启模型切换。' },
    ['模型快切已停用', '模型切换已停用，请在设置页开启。', '请先在设置页开启模型快切'],
  ],
];

// Older hosts and the local service provide reasons as text. Match authored variants only.
const locales = ['zh-CN', 'en'];
const variants = (key: string) =>
  locales.flatMap((lng) => {
    const sections = key.includes('{{section}}')
      ? [tr('模型', { lng }), 'model', 'reasoning', 'speed']
      : [''];
    return sections.map((section) => tr(key, { section, lng }));
  });
const byReason = new Map(
  reasons.flatMap(([notice, keys]) =>
    keys.flatMap(variants).map((variant) => [variant, notice] as const),
  ),
);
const cancelled = new Set(['操作已取消', '用户接管官方菜单'].flatMap(variants));
const chatPowerMismatch = variants('模型版本已切换，请核对回答档位');
const empty = variants('暂无可用模型');
const partialPrefixes = locales.map((lng) =>
  tr('切换未完成，请核对当前模型：{{reason}}', { reason: '', lng }),
);

export function modelNotice(
  input: string | undefined,
  action?: ModelAction,
  status?: string,
  source?: string,
): ModelNotice | null {
  const reason = input?.trim().replace(/^Error:\s*/, '') ?? '';
  const prefix = partialPrefixes.find((value) => reason.startsWith(value));
  const detail = prefix ? reason.slice(prefix.length).trim() : reason;
  if (status === 'partial' || prefix) {
    if (source === 'chatgpt') {
      return chatPowerMismatch.includes(detail)
        ? { message: '模型版本已切换。请在 ChatGPT 的模型菜单中核对回答档位。' }
        : { message: '无法确认切换结果。请在 ChatGPT 的模型菜单中核对。' };
    }
    return { message: '切换可能只完成了一部分。', recovery: 'verify' };
  }
  if (action === 'preferences') {
    if (reason === 'model_control_conflict')
      return { message: '模型设置已在其他窗口更新。', recovery: 'reload' };
    return { message: '未能确认模型设置已保存。', recovery: 'reload' };
  }
  if (cancelled.has(reason)) return null;
  const known = byReason.get(reason);
  if (known) {
    if (source !== 'chatgpt') return known;
    return {
      message:
        known.recovery === 'verify'
          ? '无法确认切换结果。请在 ChatGPT 的模型菜单中核对。'
          : known.message,
    };
  }
  if (empty.includes(reason)) return { message: '暂无可用模型' };
  if (action === 'apply') {
    return source === 'chatgpt'
      ? { message: '无法确认切换结果。请在 ChatGPT 的模型菜单中核对。' }
      : { message: verify, recovery: 'verify' };
  }
  if (!reason) return null;
  return { message: reading, recovery: source === 'chatgpt' ? undefined : 'refresh' };
}

export class ModelActionError extends Error {
  constructor(public notice: ModelNotice | null) {
    super(notice?.message ?? '');
  }
}

export function ModelFeedback({
  notice,
  alert = false,
  onRefresh,
}: {
  notice: ModelNotice;
  alert?: boolean;
  onRefresh?: (recovery: Recovery) => void;
}) {
  return (
    <div className="model-feedback">
      <span role={alert ? 'alert' : 'status'}>{tr(notice.message)}</span>
      {notice.recovery && onRefresh && (
        <button type="button" onClick={() => onRefresh(notice.recovery!)}>
          {tr(
            { verify: '核对当前设置', refresh: '刷新模型列表', reload: '读取已保存设置' }[
              notice.recovery
            ],
          )}
        </button>
      )}
    </div>
  );
}
