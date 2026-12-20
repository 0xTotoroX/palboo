# features/ — 共享主界面

> L2 | 父级：[AGENTS.md](../AGENTS.md)

main_surface::apply_startup 仅由 App::new 调用：沿用上次为旧配置默认；显式收起/打开应用到非贴边主功能，缺失的已启用成员在启动时补登记，关闭业务不重启。打开时选择宿主内或桌面，内沿用原侧栏/浮层，桌面能力不足回到内且保留启动选择。主内容已接管时禁用旧 panel detached，避免两套桌面窗口；保留布局、尺寸和贴边条目。

- `main_surface.rs`：由 features.rs 调用，读取并迁移主界面偏好，按实际内嵌位置向宿主读取弹出起点及收回终点，通过 window_process 管理归属统一 Palboo.app 的唯一桌面进程与 main lease。[standby.rs](standby.rs) 在锁内为 main-prepare 预留唯一位置，锁外启动隐藏进程，启动期间可直接接管。重复触发将空闲期限延至六秒后。main-await 自行计时并复核续期，等接管和全部来源快照，过期、取消或退出时拒绝。监督任务也清理过期预备，先唤醒空壳自行关闭，锁外等待至多 500ms 后兜底回收。预备失败仍可按需启动。弹出整组交接超过六秒，由监督任务恢复来源，保留全部已收草稿。弹出撤回只记录当时阶段、耗时和等待中的内置功能标识。收到当前租约的网页握手后才判定预览进度。首读标记只用于诊断。独立窗口尺寸回执不改变菜单版本。全部非贴边功能统一位置，弹出整组提交后 main-presented 唤醒原宿主回读，桌面收回时 main-return-prepared 在来源快照全部就绪后唤醒原宿主核验，全部目标 ready 后整组提交，失败恢复原归属并保留关闭状态；最后一个桌面成员交出后同步回收旧窗口/租约，避免快速重开复用正在退出的进程。按主形式保存经过校验的递归分栏布局，读取兼容旧单轴分组；各功能可独立成行及设置 collapsed（缺省false且不写出），跨层拒绝重复功能、无效比例和过深布局，布局类型提供语义相等比较用于并发校验，兼容 JSON 整数与浮点比例；提供共享尺寸（内容宽度至少320，原生最小内容320×340且另含24外框；保留旧高度校验）、置顶持久化、统一 Dev 设置入口和锚点请求，不管理任务或模型业务。无头 panel 验收夹具在创建桌面子进程之前拒绝开窗，关闭条目的位置仍可保存和恢复。

[PROTOCOL]: 职责或接口变化时更新本文，并检查父级地图。

features.rs 在监督时按旧面板的侧栏／浮层位置与开合接续尚未登记的内嵌主界面。「下一步」和「常用语」分别按各自开关登记，原分栏作为共享布局的读取回退；不重写旧面板偏好。启动仅在常用语仍开启且无独立偏好时继承旧下一步的位置与开合。共享主界面已登记时只补已启用的缺失成员，保留已有 owner、开合、贴边和布局。旧桌面租约未交回、整组交接或桌面能力不满足时暂缓；旧独立看板仍打开时跳过看板；不可读取的共享偏好不自动覆盖。task_command 复用原任务服务，打开看板与功能开关接入共享界面。

长任务进度使用独立的 task-progress 身份和 taskProgressEnabled 开关。读取前后验证当前 owner 或已就绪的交接目标，操作须有当前 owner 且只接收 set-guidance。后台沿用独立进度服务的修订校验。

terms 使用同一主窗口与功能owner，业务读取/操作转 terminology，locate 与显式 analyze 沿用 owner 与交接互斥校验。analyze 将点击时的聊天身份交给宿主 startAnalysis，立即返回受理状态，原语义请求通道处理进度与结果；监督循环仅在缺少 terms 登记时读取私有词库，已有登记保留其开合状态。

bots 使用现有主界面与 owner，本机委派与 grokbotEnabled 共用 bots 身份；总开关闭合时同时暂停两者，开启时按各自配置恢复；已有设置可恢复缺失成员但不重开已关闭条目。元数据读取和填入由 local_agents.rs::bot_view 委托当前 CDP 的 __palbooBots，连接变化拒绝投影；咨询动作保持主聊天输入，latest-reply 为独立只读动作，不要求 composer。

- `composer_drag.rs` 将已认证的桌面待办和委派拖动交给当前 Codex 保存。释放时只接受当前宿主绑定，重新核对功能 owner 和交接状态。委派沿相同目录检查，填入前再核对拖动开始时的编辑器身份。

- `local_agents.rs` 区分缺插件、插件停用和已就绪的委派策略，旧独立 Skill 继续返回可用本机目标，同时标记可安装完整插件；缓存适配器名单，展示与点选时按各 Agent 的开关过滤。整组换位的目标接到草稿后，只向现有宿主读取只读名单，限 200 毫秒，超时或无缓存时返回空预览。归属提交后再发现本机目标和同步远端目录。仅在已打开或接手中的面板读取委派状态，关闭后拒绝旧 owner；显式打开未接入的面板只返回 pluginSetup，不读取目标或调用宿主；原生安装前核对当前 owner、承载和安装状态。工作台 snapshot 与设置的 bots-catalog 均提供 localEnabled、botEnabled 和 localAgents（id、name、available）。select-local 带 agentId、可选 agent 名称及原输入目标，操作时重新枚举；仅开启委派时跳过 BDK 名单、同步和全部 Bot 专属操作。

- `bot_setup.rs` 与 `grokbot-provider/`：设置专用 `POST /api/grokbot/setup` 接受 `status/install/login/connect`。先核验已有回环服务，再按需暂存安装锁定官方 npm 依赖，官方登录使用独立目录。身份、名单和启动回读通过后，保存本地启用记录；自管进程随 Palboo 退出，下次启动按原绑定恢复。内嵌文件逐项许可，不含 SDK、账号或消息。
- `bots.rs`：本机 BDK 名单传输与 OS 文件监听；过滤账号槽/roster/侧栏分组/ui-agent-refs 事件，以原有可见读取节奏消费变化，60秒健康兜底；手动模式回收 watcher，首次/显式刷新/动作时读取；停止时回收缓存；校验账号、修订、stale布尔值及 Bot 身份字段，保留有效的过期目录供展示，过期资料仍禁止填入操作，异常目录显示同步失败；可选 sidebar 校验版本、组 ID、置顶位置与可见身份的唯一完整覆盖，兼容旧目录；不消费回复游标。

Bot 的 open-app 动作沿用功能 owner 和开关校验，通过 LaunchServices 按固定 bundle ID 打开 Grok Bot，不接受任意路径或 URL；不依赖 Codex 连接或有效目录，不调用咨询、不改变 stale 状态、不消费回复。

Bot 名单的本机连接不可用、超时和返回错误分别传递，不透传服务端正文。`disconnected` 只表示无法连接本机服务，设置页以内联状态引导接入，保留原有账号校验和停用行为。

目录可带 `callUnavailable` 表示当前桌面账号的名单已通过只读校验，但 BDK 调用绑定未验证。资料及最近消息继续按当前账号校验，工作台禁用填入调用。

- `layout_presets.rs`：命名主布局预设的保存、覆盖、改名、删除和应用；独立 layoutPresetsRevision 拒绝过期管理请求，应用同时校验 expectedLayout、当前位置、桌面 lease 与功能交接状态。仅修改主布局可见组合和分栏，不改变业务开关/owner/视图或其他形式偏好；主布局及命名预设共用可选 tabPosition，缺省为顶部，left 表示合并后左侧显示；叶子组也可单独保存 left，随递归布局和命名预设回读。文件保存失败回滚内存，旧配置默认空列表。

main-placement 对相同目标的在途整组交接返回原快照，不新建 owner、不重置超时或草稿；不同目标及其他业务操作继续按原交接互斥和归属校验拒绝。

功能操作与窗口交接继续串行。模型面板动作及直接模型应用可在本次请求内短暂等待后台巡检释放窗口状态锁，已有前台命令时立即拒绝，取得锁后仍核对原归属与模型目标。

主窗口 `main-settings` 与独立功能 `settings` 经共享 `settings_navigation` 在 ChatGPT 内打开完整设置及预设目的地，原 lease/owner 校验保留。预设保存/应用/改名/删除同时提供 `config layout` 写入，复用上述事务；CLI 删除及覆盖需确认。

LayoutPreset.scope 兼容旧 all/sidebar/overlay/desktop。新建按主界面位置写入 sidebar 或 overlay；旧 all 缺省视为侧栏，旧 desktop 视为悬浮。应用和覆盖校验归属，名称在组内唯一，改名保留归属。应用只替换当前 placement 对应布局。

- `bot_reply.rs`：显式阅读时从本机当前账号的 transcript.replicas 读取所选 Bot，使用已验证目录的账号摘要、稳定 ID、名称和修订核对身份；校验 schema、roster 最新 entry 标记、消息顺序、回答分段边界和文件一致性。同次 request 的 send-message 正文完整拼接，附件单独标记；缓存缺失、过期或不完整时返回同步提示，不用摘要降级冒充全文。目录轮询不读取聊天，正文不写盘、不记录日志、不访问凭据或调用 BDK check。

sites 是默认关闭的第八个固定功能，开关与目录/网站配置由 web_library 独立保存。读取仅投影网站名称/URL与是否配置库；动作沿 owner 校验交给宿主浏览器，不投影笔记正文。支持已有四种承载与启动/关闭状态恢复。

`git-history` 默认未固定。显式 `move` 沿用工作台的归属交接，首次固定在目标 `ready` 后写入 features.json。已固定的 `reveal` 唤起原位置，`unpin` 校验当前 owner 后移除登记，保留各形式布局及命名预设。关停 `gitHistoryEnabled` 保留已有登记，启用时仅恢复已固定的 Git。旧预设缺少 visible 时从自己的分栏和标签取成员。

[git_history_tests.rs](git_history_tests.rs) 覆盖旧预设、固定与取消、开关恢复、失败回滚及带 owner 的只读查询。

- [workbench.rs](workbench.rs) 校验状态栏请求并对接已连接的工作台。窗口显隐与切换状态不写入业务数据。桌面显隐按当前租约派发，原生窗口回读后确认。无论显隐，收到换位请求时都通过同一通道通知 WebKit 刷新，按修订号去重，保留实际内容交接。主工作台交接通过 [main_surface.rs](main_surface.rs) 保留原显隐并与贴边分开。
