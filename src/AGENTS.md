# src/ — Rust 应用源码

- `panel::LifecyclePreviewPreferences`：设置预览和原生启停提示共用的 display/material/progress；旧位置输入丢弃，兼容字段返回固定中心；appearance 修订保护、文件往返和备份验证，启动器通过 notice_cache 读取。
> L2 | 父级：[AGENTS.md](../AGENTS.md)

- [agent_skill.rs](agent_skill.rs) 按适配器保存本机 Agent 委派开关，兼容旧的统一开关。[agent_plugin.rs](agent_plugin.rs) 检查签名包或开发源码的市场，通过 Codex 管理启用插件的安装与升级。[agent_plugin_rpc.rs](agent_plugin_rpc.rs) 处理 Palboo 插件注册及原生设置读写。CLI 每次开始和续问前仅读取委派开关。设置与原生工作台共用认证安装接口，工作台请求另带当前面板归属和预期安装状态。
- [agent_cli.rs](agent_cli.rs) 内嵌并运行 [Agent 委派脚本](agent_runtime/AGENTS.md)，`palboo agent` 沿用聊天身份与原任务数据目录，并提供按需只读历史。
- [backup/AGENTS.md](backup/AGENTS.md)：本地配置归档、选择性恢复、本机来源复制与撤销；认证 `/api/backup` 和 `backup` CLI 共享预览/提交边界。server 保留监听地址与凭据，停止旧活动后执行恢复并重建 App；不重启宿主。
- [chat_archive_tests.rs](chat_archive_tests.rs)：合成桌面忽略开关同步，验证归档事务、快速关开后的旧确认、查询不替换预览及显式单次执行。
- [chat_archive.rs](chat_archive.rs)：设置和 `config archive-local-chats` 共用的认证归档入口。`chatArchiveEnabled` 默认开启，关闭时立即递增归档代数并撤销后台签收的单次预览 ID。旧代数的查询和预览回执丢弃，已投递的确认保留宿主实际结果。再次开启须重新预览。支持单独保留置顶或沿用组合保护。可合并四个来源或按本地 Codex、云端 Codex、普通 ChatGPT 或 ChatGPT Work 范围只对当前桌面投递数量查询、范围预览（按需返回会话资料）或确认；会话枚举、短时确认、原生归档与结果统计由 renderer 负责。

- [chat_project.rs](chat_project.rs) 核验宿主当前聊天，按 Codex 项目标识或规范化的工作目录读取该项目的执行清单。面板和设置预览共用这次核验，修改下一步时复查项目及运行归属。旧活动记录只按来源聊天匹配。
- [chat_git.rs](chat_git.rs)、[chat_git_host.js](chat_git_host.js)：认证 `POST /api/git/history` 与宿主 binding `/git/history` 共用当前本机聊天核验。保留 `threadId`、`hostId`、`limit`（默认 50，上限 500）的既有列表请求，另支持 `op: "files"` 和完整 `commit`，或 `op: "compare"` 和完整 `base`、`other`。在关联的 CDP 实例回读宿主身份，经本机 `thread/read` 精确匹配聊天 ID 取得绝对 cwd，Git 返回前再核对聊天和面板。`gitHistoryEnabled` 缺省为 true，停用时拒绝执行 Git 和返回在途读取结果。身份不符返回 `noChat`，读取失败返回 `unavailable`。递增 limit 可继续读取，到上限仍有提交时返回 `hasMore: true` 和 `limitReached: true`。
- 固定 Git 窗格通过 `/features` 的 `read` 读取。轻读返回 status 和 appearance，ready 时提供宿主前台本机聊天的 chatIdentity，noChat 时为 null，unavailable 时省略。可选 data 接收与上述 Git 接口相同的平铺字段，返回原业务结果。读取前后核对 owner，查询与业务写锁独立。固定、取消及恢复规则见 [features 模块地图](features/AGENTS.md)。
- [git_history.rs](git_history.rs)：从已验证的聊天目录只读采集 Git 仓库、工作树、分支与提交图；分页边界由多读一条提交确定；各工作树按唯一 HEAD 计算相对当前聊天领先和落后的提交数。[git_history/](git_history/AGENTS.md) 复用 Git 环境限时读取文件统计和 HEAD 对比。文件从有界的原始提交头识别第一父提交，本地父对象存在即可统计，真正的根提交相对空树，浅边界缺父对象时返回不可用。最多 500 行并返回 `truncated`，二进制行数为 null。对比前后确认 `base` 仍是当前 HEAD，`other` 仍是同仓库未标记可清理的工作树 HEAD，返回拓扑顺序的 `baseOnly`、`otherOnly` 各最多 50 条及 `baseMore`、`otherMore`。新读取限制 Git 输出和总时长，对比遇浅历史、缺对象或过期 HEAD 返回不可用。

main → lifecycle/server；server → App；App → CDP/模型；panel 管理窗口子进程。业务校验在后台和宿主完成。当前仅实现 macOS arm64 路径，由根 build.rs 拒绝其他目标；不保留未适配的 Windows/Linux 启动、升级和窗口分支。

panel::StartupPreferences 保存 restore/closed/open 与 inside/outside，旧配置默认 restore；save_appearance 仅保存下次启动意愿，不搬动现有窗口或影响生成修订。App::new 统一读取 panel/features/业务开关后应用一次启动状态，初始 View 使用同一有效偏好；重连和页面重载不重复应用。

`performance.rs` 管理 config.performance 的独立偏好修订号与按需采样：默认集成开启、监测关闭；本机进程 CPU/物理内存使用 proc_pid_rusage，CPU 按缓存的系统 Mach 时间基准先换算纳秒，宿主指标通过短期计时租约读取；服务端至少4秒合并一次采样。`lifecycle.rs` 的普通 launch 在暂停时仅复用设置服务，不准备或重开宿主；`state.rs` 串行处理集成启停，连接锁内复核实际目标与活动连接，自动/显式并发连接复用已就绪会话，关闭前保存内嵌草稿并确认脚本/导航注入清理，持久化暂停自动重连；清理或配置保存失败时由 `cdp::restore_desktop` 在原连接恢复模型/额度、binding 与工作台及其后续文档注入，不重复创建请求监听器，恢复失败则释放残缺连接并沿原意愿重连；后台设置、本地任务与独立提醒事项同步保留。`server.rs` 的认证 GET/POST /api/performance 提供读取/保存，GET ?sample=1 仅在监测开启时采样。`assets.rs` 按文件身份与修改时间复用 Arc 开发快照，文件替换后重新解析；release 不读取开发资源。

ui/codex 是宿主识别和写入的唯一实现，经受限请求桥请求模型；后台仅保留连接与胶囊状态摘要。HTTP 不再提供独立的建议、导航或草稿写入链。

窗口交接由 panel 管理 ready / presented / docking：server 暴露呈现确认端点，panel_window 在来源位置已可见时回报 presented，随后隐藏内嵌并继续移动；收回须等待内嵌确认恢复。ReadingState 仅供同任务、同内容的阅读接续，不持久化；可选 panes 分别保存 outline/next 的 contentToken 与 scrollTop，全局提示词预览索引和滚动位置保持兼容。Ui 的 layoutMode 默认 capsule，工作台 dockWidth（默认 340，最低 240，不截断大宽度，前端按聊天可用空间限制实际显示）、splitRatio（默认 0.45，截取到 0.2–0.8）和 dockOpen（默认 true）独立持久化；可选 dockLayout/popoutLayout 分别保存分栏/标签分组、激活标签、自动/上下/左右、首个面板和双轴比例（旧配置默认为分栏、大纲标签），旧配置缺失时由前端迁移旧比例，外观 PATCH 保持旧 splitRatio 与停靠上下比例兼容，不覆盖胶囊 width/height。Ui 的 width/height 只校验有限正数与最小尺寸，不再限定浮窗最大宽高；内嵌在渲染时约束实际尺寸，不截断保存的大尺寸。Preferences.alwaysOnTop 默认 true，缺失字段沿用默认，显式 false 持久保留；Preferences.returnOpen 独立持久保存出发形态，弹出 ui.open 恒为 true，投影给内嵌时恢复 returnOpen，收回成功才把该值写回 ui.open；旧配置缺少字段时保持此前展开行为。原生整窗位置、尺寸与共同容器轻缩放驱动 320ms 提起与 160ms 收回移动，内嵌确认交还后即退出；panel/anchor 临时读取内嵌屏幕区域，隐藏时按布局计算，断开的屏幕、无效坐标或无曲面能力的小入口弹出回退为140ms淡入、收回回退为90ms淡出；收回完成后才确认交接，取消仍恢复原尺寸/透明度，减少动态效果时立即完成；原生材质与 WebView 在同一无动画事务内切换，尺寸更新不追赶动画。

桌面主窗口显式使用 NSWindowCollectionBehavior::Managed，参与调度中心并归属可移动的单个桌面；不使用 Transient、Stationary、CanJoinAllSpaces 或 MoveToActiveSpace。置顶只切换窗口层级，保留这一策略；window-state 回读原生 collectionBehavior 供免截图验收。贴边窗口仍沿用独立跨桌面策略。

开发版 `window_warp` 动态解析 CGS 私有网格接口，不截屏；原生内容尺寸在动画中固定，合成后网格按临时坐标收束。入场在窗口显示前预置来源网格，再沿收回曲线反向展开，取消起步停顿与淡入遮挡；来源与目标按 NSScreen 全局逻辑坐标分别校验，可跨屏，不乘 backingScaleFactor；沿窗口中心间距离控制弯曲，落点变化时从当前帧转向新目标。工作台按屏幕范围核验，普通窗口在换位期间允许匹配窄侧栏，交互前恢复原生最小尺寸。失效坐标仍回退。每 16ms 至多更新一次，完成、取消或接管后复位；失败停用，正式构建不加载。临时原生测试可在 debug 程序使用 `PALBOO_DEV_GENIE=1`。

模型快切由 model_control 管理能力、串行切换、实际回读、置顶模型、固定 CLI 与可绑定 CLI 的预设；各返回路径隐藏旧版 Agent 切换选项并拒绝旧页 CLI 切换，保留当前归属、模型与业务配置；与生成建议的 model.rs 分离。模型指令绑定宿主当前唯一输入目标和版本。原生普通 Chat 按官方行 ID 选择并回读该行的选中状态；Work/Codex 经官方菜单执行后核验完整配置；exitPersistent 只转发显式的退出持续模式请求，恢复档位由宿主确认。preserveSpeed 用于模型格在同一事务内保留实际可用速度档位，预设指定完整配置。私有 model-control.json 保存业务开关、置顶、分组、预设、列宽、持续入口（showPersistent，默认开启）和隐藏的思考等级（hiddenReasoningLevels，缺省为空），不保存聊天正文；旧视觉偏好由 surfaces 一次迁移到 surfaces.json。model-control-diagnostic.json 只保留最近一次显式刷新/切换的阶段与失败计数，0600 写入，不含聊天身份、正文或凭据，被动轮询不覆盖。既有 handoff/ 历史快照保留原位。设置功能开关页通过认证的 `GET /api/model-control/state?scope=switch` 仅读本地启用偏好；详情与布局预览仍读取对应宿主状态。

features 的 state 请求可携带内嵌投影项（功能 ID、owner）。后台按本次归属快照分别核验当前打开或已就绪的交接目标，只为有效侧栏／浮层请求导出一次宿主快照，并按位置共享外观。单项 read 与命令继续校验各自归属。

四功能共用 features 的位置、owner 和阅读状态交接；surfaces 管理每种形式的主题以及唯一贴边窗口。edge_window 不依赖模型服务，支持固定显示器或跟随当前连接的 Codex 窗口所在屏幕，并加入所有 Spaces/全屏辅助空间；收起与换标签保留功能挂载，场景修订确认控制首帧与键盘交接，原生根遮罩统一裁切背景与网页。模型关闭只关闭自己的功能条目，最后一个贴边功能关闭后才回收共享窗口。

成员清单：

panel 的 hiddenSettingsPreviews 保存各页隐藏选择，认证 /settings/preview 按单页更新，独立于外观修订。settingsAccent 默认跟随宿主，独立保存来源及自定义 #RRGGBB；外观修订校验拒绝未知来源/非法颜色，不影响模型、布局或字体偏好，旧配置自动取默认值。

- [directions.rs](directions.rs)：三种方向来源、十二个内置方向及库/位置校验，按目录版本补充新增方向且保留旧修改/删除/位置/智能勾选，最近一问一答 Exchange 与完整性标记。
- [jev.rs](jev.rs)：可关闭的 TypeSafe System One 批量适用性判断；显式同意、独立密钥、严格结果校验，无静默降级。
- [stepwise_tests.rs](stepwise_tests.rs)：合成 HTTP 的三路径、相同上下文、失败/取消、方向约束、密钥和迁移集成测试，以及显式选择的真实模型合成质量样例。

- [native_backdrop.rs](native_backdrop.rs)：NSWindow/NSPanel 共用的原生磨砂、液态 Regular/Clear、圆角/可选贴边凹角及刘海两翼裁切与网页承载；控制条单独在根视图同步裁切背景与网页；根据宿主 theme 设置自有窗口 NSAppearance，不写系统偏好，不持有业务或窗口生命周期。

自定义角落缩放通过 native_backdrop::LiveResize 为 WebKit 配对发送 viewWillStartLiveResize / viewDidEndLiveResize；由 panel_window::Gesture 持有，松手、cancel-gesture、关闭或新手势接管时释放，纯移动不进入连续缩放状态。接管时显式取出并释放旧手势，不能等新手势构造后再结束旧的 live-resize。系统拖边已有 live resize 时不重复通知。

- [model_control.rs](model_control.rs)：模型能力、串行切换、实际回读、开关/常用/模型排序/预设及末次私有诊断；开发版在预设或档位显示偏好变化后通知输入区和拨盘重读；用户操作可短暂等待被动回读释放，不把正常轮询误报为重复操作；写入期限覆盖跨聊天交接和外部 CLI 的模型、档位两步回读；旧打开入口转到 features，不管理窗口。
- [edge_window.rs](edge_window.rs)：非激活 NSPanel/WebView，显式键盘焦点、原生鼠标精确点击边界、稳定悬停区域、回传 Ultra 表头和提示的原生命中状态、原生50ms悬停触发展开及8pt退出容错与冻结区域、按活动内容调整宽高，保留收放期间稳定视口、整点承载包围盒与原生轮廓、scene-ready 首帧/键盘交接、边缘/刘海几何、屏幕恢复、线程安全显示器枚举、独立材质、统一原生开合进度（0.42s响应、掉帧按实际时间推进、减少动态效果时立即完成；16ms更新间隔与屏幕检查解耦）、快捷键和租约退出。
- [edge_window_tests.rs](edge_window_tests.rs)：以实际 Core Graphics 根遮罩逐点对照非激活窗口的点击判定，枚举开合进度、屏幕位置、刘海两翼及原生尺寸更新、选屏轮询边界。
- [edge_geometry.rs](edge_geometry.rs)：当前显示器的展开尺寸上限、逻辑点布局、精确凹角点击与稳定悬停区域（右侧悬停 10×220 逻辑点，可见及点击把手 10×80）、安全区、固定屏幕选择与 CDP 顶部坐标转换后的宿主最大相交屏幕选择及可反向连续阻尼开合的纯计算及测试。edge_window 将展开宽度上限随几何事件发给网页，用于测量折行高度。

- [assets.rs](assets.rs)：正式内嵌与开发快照的资源边界；额外提供独立 Chat 大纲脚本及修订；只有 debug 程序接受显式 PALBOO_DEV_ASSETS，release 始终使用内嵌资源；debug 通过 PALBOO_DEV_SETTINGS 接收经验证的本机统一设置地址。

- [chat_outline.rs](chat_outline.rs)：在已连接宿主端点独立监督官方 ChatGPT webview 的大纲与页内模型选择器；仅接入 HTTPS 官方页面，跳过认证与 API 文档，按功能和新聊天范围传递偏好，维护导航脚本、租约及开发修订，暂停/失联/退出清理，不替换 Work 连接或安装请求绑定。
- [cdp.rs](cdp.rs)：discover_all 供独立 Chat 筛选和超时后核验页面是否仍在，主连接发现仍排除 Chat webview；宿主连接基础层，被 state.rs 和 requests.rs 使用；目标发现与 Client 请求/事件/注入生命周期，内嵌共享胶囊，开发时以本进程随机标记核对实际注入对象，断线重连仅接续本进程残留，其他实例拒绝覆盖；正式模式保留旧接管语义，关闭/暂停只清理自有对象并取消等待 DOM 就绪的本实例注入；确认页面消失时只关闭传输；导航脚本按修订登记，当前开发页按实际应用的修订核验，草稿暂缓后重试，在途更新保持单次执行，将存活、显示同步和不含正文的状态摘要合并读取。
- [config.rs](config.rs)：Rust 配置基础层，以 PALBOO_HOME 或 palboo 默认目录管理独立数据；Config、HostRestartPolicy（旧配置默认 ask）、Paths、默认参数及私有文件读写；Codex CLI 发现兼容新版包内 CodexCLI.app 与旧版资源路径，Finder 启动不依赖终端 PATH，显式配置仍优先。
- [requests.rs](requests.rs)：renderer 与独立后台的受限操作边界，开发版输入框收藏复核客户端、宿主快照和模型偏好修订后复用预设写入。下一步按请求与桌面实例等待一个可取消的 CDP Promise，Jev、生成阶段和交付时复核来源及配置；按 maxInputChars=0 传递完整最近一问一答，正数预算由 Exchange 优先保留用户问题并标记截断，生成请求豁免普通设置请求的字节上限；桌面请求分发、建议 items 转换及结果回送。
- [host_lifetime.rs](host_lifetime.rs)：正式/开发后台以宿主原生 PID、微秒级启动时间和路径跟随退出；断连/暂停不等于退出，同端点新进程重新核验；跨配置恢复保留绑定，热更与来源交接沿用原宿主。宿主退出只结束 Palboo 自身任务和连接。反馈只在原生宿主确已退出且无替代时开启，完成前再次核对宿主是否已重开，供原生提示核对后台退出。
- [host_launch.rs](host_launch.rs)：完整宿主 App 的 LaunchServices 启动与包路径识别；退出后应用记录尚未清理的 -600 最多尝试3次，间隔750/1500ms，等待前后核对唯一主进程；出现新实例即交由 lifecycle 核验连接，其他错误、身份不明和独立 profile 不重试，不退出新实例或绕过 App 启动。
- [lifecycle.rs](lifecycle.rs)：CLI 进程管理层，负责复用服务和本地更新回滚；start/stop/status/doctor/launch/update 与 Runtime；完整 App 启动只复用支持原生桌面且路径及版本匹配的后台，移动/升级时正常停止同数据目录的旧后台，拒绝单文件 update 破坏 App 签名；Dev 齿轮与启动入口优先使用监督进程的稳定设置地址；launch 优先复用现有进程的调试连接，缺少调试连接且显式 --restart-running 时遵循 ask/force 策略；退出方式由同一策略决定；等待退出后委托 host_launch 经 macOS LaunchServices 打开完整宿主 App，普通启动不新建第二实例，系统启动失败不回退直接执行内部程序，显式独立可执行文件仍按原方式启动；取消/超时不升级或循环重启；--host-only 只输出就绪端点，不启动后台或改写配置，供 Dev 共享启动策略。权限归属测试需图形登录会话，单独运行忽略的原生 fixture 用例，不访问受保护目录。
- [startup.rs](startup.rs)：启动/关联退出固定阶段、时间和本进程 PID 的私有追加；认证启动器可绑定临时私有事件文件以跨后台复用/热更接续，校验目录归属、权限及符号链接；删除后失效，不把日志正文转入界面。 启动选择及后台绑定追加可选 release/development 模式，供原生提示和报告区分实际环境。
- [notice_cache.rs](notice_cache.rs)：监听实际宿主外观与提示偏好，仅有变化时原子写入共享启动器的0600配色缓存；断开保留最后颜色，其他未连接环境不接管，不含聊天/令牌/业务配置。
- [main.rs](main.rs)：独立可执行文件入口，区分后台、任务 CLI 和窗口子进程；palboo 命令分发与进程入口。
- [model.rs](model.rs)：模型适配层，统一 CLI 与 API 请求和结构化结果、三种方向来源的共享生成、总超时及有序方向 ID 校验；完整写入 Codex CLI 请求时并发消费标准输出的单条 JSON 事件与错误输出的小块诊断，按原优先级归类，无需累计所有日志；隔离无关 Agent 配置时保留 Codex 的 openai_base_url 和已选供应商路由，仅在本次 CLI 参数中关闭主机 Skill 发现、终端快照、Hook、插件及 App 初始化，不修改外部配置或 CODEX_HOME；智谱官方端点按文本/视觉模型适配 JSON 模式、输出上限与思考参数，只解析完整的最终回答包装，其他服务商保留严格 schema；Model、ModelInfo、Suggestion 与生成/测试/模型查询。
- [panel.rs](panel.rs)：后台系统浮窗管理层，从准备租约起忽略迟到的宿主外观回传，避免改写窗口快照；窗口呈现确认后才隐藏内嵌胶囊，宿主恢复失败时保留浮窗；携带 ui 的收回请求必须匹配 expectedRevision，有效偏好先按修订号保存，过期请求不覆盖 Web 新选择；Panel、Preferences、临时 ReadingState 及弹出/收回/受限命令协调，普通建议与快捷词填入成功后唤起宿主；reveal_panel 保留现有呈现方式和实例，提供开发入口的唤起目标；按进程检测并缓存 macOS 15+ arm64 弹出能力，限制手动/自动恢复及窗口子进程入口；旧玻璃偏好迁移为磨砂，弹出偏好始终展开且忽略宿主收起同步，外观 PATCH（含 liquidVariant 和四功能 fontSizes）验证与版本控制，旧整份 ui 写回保留独立字号，Web 修改和宿主回传分开同步，不提供 Codex 主题写入 API。
- [window_warp.rs](window_warp.rs)：panel_window 的开发版整窗形变后端；私有 ABI 动态加载、独立曲面网格、错误回退和复位，网格身份/四方向顺序测试同文件维护。
- [panel_window.rs](panel_window.rs)：窗口子进程实现，被 main.rs 调用；预加载阶段使用辅助应用身份，不主动激活或处理 Dock 重开。收到页面就绪信号后由原生线程异步等待接管，核准回执只唤醒对应文档。主工作台往返按实际移动帧向网页发出一次落位通知，恢复和关闭路径不触发。完整 App 在呈现或确认隐藏时才恢复常规身份，系统窗口事件循环、只允许展开尺寸的 WebView IPC、位置恢复、原生 resize 同事务更新玻璃与 WebView、拒绝过期网页尺寸、只读宿主主题对应的窗口外观及 macOS 原生手势；通过共享 native_backdrop 按材质实时切换传统磨砂 NSVisualEffectView HUDWindow/BehindWindow/Active 与系统液态 NSGlassEffectView（始终展开，由 liquidVariant 选择 Regular/Clear），回读实际状态；应用侧圆角父视图限制外溢绘制，液态通过 contentView 承载 WebView，磨砂位于透明 WebView 下方；哑光关闭原生背景，macOS 15–25 的弹出液态回退哑光；弹出进程禁止后台任务暂停以维持浮窗投影和租约。
- [server.rs](server.rs)：本机 loopback 和实例私有配置套接字共享路由及鉴权，公开状态剔除聊天正文；serve、HTTP/SSE API，内嵌 target/web 设置页与 ui/surfaces/desktop/legacy 页面；仅在认证 HTTP/SSE 状态附带 Dev 设置地址，供普通入口跳转，不注入宿主状态；开发模式按快照替换胶囊及独立功能页面资源，受鉴权保护的 development API 报告内嵌/原生实例、材质能力及限定的数值几何，桌面/贴边各自回报真实功能 bundle 修订号；development/reveal 仅开发快照启用时开放，展开并定位原宿主或返回已有浮窗 PID，由前台启动器交接焦点，不另建窗口。
- [settings.rs](settings.rs)：分开维护保存版本与生成版本，大纲切换不取消生成；开关保存后衔接对应窗口，窗口失败单独返回 presentationError，保留已保存修订；外部读取只返回密钥配置状态；Options、QuickPrompt、方向库/位置/来源与 Jev 同意和独立凭据、Update 及设置读取、校验和保存（maxInputChars 默认 0 表示完整最近一问一答，兼容旧正数上限）；快捷词持久化但不改变生成版本；返回后台检测的只读 popoutSupported。
- [state.rs](state.rs)：后台业务状态层，为 server、requests 与 panel 提供一致状态；App、View、连接与胶囊状态摘要（包含宿主语义色）。设置首次订阅、恢复可见和原页重开可唤醒同一宿主同步循环，一次采样经原状态流交付。until_shutdown 统一取消退出中的生成、测试及模型列表请求；开发页尚未提供面板摘要时保留连接及上次状态，开发资源启用时固定启动端点及窗口，避免调试中切换到其他窗口。

[PROTOCOL]: 变更时更新本文，然后检查父级 AGENTS.md。

- [tasks/AGENTS.md](tasks/AGENTS.md)：独立本地任务服务、3级大纲 `parentId` 与 `collapsedColumns`/`collapsedTasks` 持久化、`deleteColumn`/`collapse`、全部或单列表的标题、备注、完成状态双向合并与旧数据安全升级、原生 EventKit 辅助 App 与可调整大小的看板窗口；App 持有服务但不绑定 Codex 会话或模型调用。server 的 tasks API 共用认证，后台退出回收独立工作线程与窗口。
- [tasks_cli.rs](tasks_cli.rs)：`palboo tasks` CLI（`list`/`add`/`toggle`/`collapse`/`sync`，以及按当前 Codex 聊天校验的 `progress`、`progress-status`）；`toggle --completed <true|false>` 支持指定完成状态，重复请求复用已达成的状态。默认按 `app-mode.json` 解析数据目录，有活动开发会话时按监督进程的 `session.json` 和 worktree 归属确认当前后台，交接中等待重试。后台持有 `service.lock` 时经其 `/api/tasks/*` 认证接口执行，离线命令持有同一锁后读取并原子写入 `0600` 任务文件，避免覆盖其他进程已保存的任务。

工作台 Ui.feature 选择兼容组合/大纲/看板；ReadingState.taskView 不使用聊天 token，接续自定义分组、快速新建草稿与横向位置；editor 字段接续详情快照和编辑草稿。panel 的 expand 交接意图只来自显式位置选择。requests 对宿主任务操作限制为视图命令；桌面本机 HTTP 仍使用既有 bearer 认证。

独立功能呈现：
- [features.rs](features.rs)：state 给已打开的贴边快切附带 modelColumns（偏好修订、隐藏档位及持续入口），供收起时预量宽度。工作台换位仅为已交出快照的目标提供只读委派名单。desktopPreview 标记只记录当前窗口的预览读取进度，不参与归属校验。ownership_token 汇总菜单相关偏好与在途/已生效的归属字段，独立窗口尺寸单独持久化且不改变菜单版本；state.rs 在既有桌面状态同步中附上此标记及外观修订，宿主按变化回读，不传阅读草稿或展开完整投影。与 config CLI 共用布局快照的类型语义。固定功能的位置偏好、命名布局预设、来源快照/目标 ready 交接、owner 校验、返回位置、只读锚点、内存阅读状态与主窗口监督；业务开关变更复用关闭/按原位置唤起，关闭先等待当前 owner 回传草稿再回收窗口，5 秒无响应时保留最近快照退出；快速重新启用会取消关闭并恢复持久化状态；仅当前 owner 可补存关闭视图，不复制业务服务。
- [features/AGENTS.md](features/AGENTS.md)：唯一主界面的偏好迁移、共享桌面窗口租约与整组原子交接。
- [feature_window.rs](feature_window.rs)：共享 main lease 的轻量入口，复用 panel_window::run_surface 的原生材质、几何与首尾减速的可逆动效；唤起复用窗口而不重播入场。

App 持有 Features、Surfaces 和业务操作门；/features 支持认证 HTTP 与 CDP 白名单，/surfaces 只管理呈现偏好/贴边租约。所有功能写入验 owner；旧模型窗口租约写入拒绝。

- [surfaces.rs](surfaces.rs)：四种承载初始纯黑，按位置共用已保存的主题、旧面板/模型显式视觉偏好一次迁移、宿主语义色及最新独立字号投影、版本保护与共享贴边窗口租约/监督。后台同时选择 --allow-fixture 和 PALBOO_PANEL_TEST=headless 时保留贴边业务归属，阻止创建贴边和主桌面窗口。

设置页通过 features 的 main-layout 更新各主形式布局，校验 expectedLayout 并拒绝过期写入，不改变功能开关；工作台 layout 也带同一快照校验。旧窗口缺少该字段时暂保留兼容，全部旧资源退出后才移除此分支。

旧 panel::Ui.launcher 选择字段按未知字段兼容读取，不再写出；左栏手势不再用于运行时，其他偏好与数据保留。

原生窗口交接沿用已有坐标检查和空间动画。工作台可见性由原生窗口确认，最小化、隐藏与位置变更分别处理。

功能状态的 mainManaged 区分主界面接管与独立贴边：仅恢复模型贴边时保留旧大纲/下一步工作台及窗口往返；已登记的内容即使关闭或全部移到贴边，也不恢复重复旧界面。

panel::Preferences.settings_target 默认 plugin，兼容旧配置缺省；appearance 设置接口仅接收 plugin/web，并按修订号保存。/settings/open 的 configuredTarget=true 请求遵循该选择：plugin 返回路由，web 返回本机地址交给宿主内置浏览器侧边页签；未传参数的旧客户端行为不变。

/settings/open 支持 inHostBrowser=true 强制返回本机设置 URL，绕过保存的插件默认且不调用外部浏览器；响应仅通过受限 CDP binding 返回。

panel::Preferences.launcher_action 保留历史默认值 inside 和旧选项 outside/settings；旧配置缺省兼容，appearance 显式校验并保存。state/cdp 在现有只读宿主同步中传递该默认动作，不混入 Ui 全量回写；/panel/return 验证当前宿主后复用原 dock 流程，以展开态返回旧浮窗。

panel_window 使用透明原生标题栏与标准红黄绿按钮，由统一 Palboo.app 登记 Regular 应用身份，复用现有 Dock 位置和 App 图标；标题栏仅在左侧按钮区域接收点击，右上角网页菜单仍可达。私有 [window_chrome.rs](window_chrome.rs) 绑定原始 NSWindow，仅处理仍归属该窗口的 AppKit 几何通知，在无动画事务内定位系统按钮；原标题栏迁入系统全屏辅助窗口后的通知必须忽略，通知回调不调用 layoutSubtreeIfNeeded；不从 Tao/Wry drawRect 或普通事件轮询反向修改布局。桌面 WebView 与材质使用原生 autoresizing，在 AppKit 改变窗口 frame 时立即跟随，不等 Tao 事件或 JS/IPC 回报；启用后不再手动重复补宽高，材质重新挂载时先同步自有 carrier 再设网页尺寸；手势同一事务提交，相同视口不重复布局。贴边的稳定视口策略不变。Managed 与 FullScreenNone 使绿色按钮在当前桌面最大化/恢复：标准绿键经事件通道复用窗口命令，保存放大前矩形，以 AppKit 动画铺满 NSScreen.visibleFrame，再按原矩形恢复；减少动态效果时直接切换。保持原生三键可用与所选材质。AppKit 进出全屏时暂停标题栏重新定位与网页几何回报，仍同步原生内容视口。保留旧全屏恢复路径：全屏稳定后显示原生红黄绿，红色先退出再收回，黄色先退出再最小化，绿色退出全屏。进入全屏统一切至普通层级，退出恢复最新置顶选择；全屏切换材质后保持按钮位于内容上方。红色 CloseRequested 沿用 dock，最小化由 AppKit 管理；全屏先退出再收回。window-state 回读实际最小化/放大/全屏、普通 frame、按钮几何和应用图标，普通几何在稳定后更新；旧 hide/reveal/toggle-maximize 继续兼容。放大/全屏期间拒绝网页 position/size 及自定义拖动/缩放；debug 原生点击仅向本窗口的 AppKit 事件队列发送按下/松开；隐藏辅助窗口验证跨窗口标题栏通知不会改动其他窗口；其余测试动作仅操作本窗口，连续 frame 探针在 Tao 事件派发前和绘制事务提交后分别回读内容层，并核对按钮，不请求屏幕或鼠标权限。

- `prompt_enhancement.rs`：受限/prompt/enhance请求；验证当前CDP连接及前端请求身份、配置版本，以单次结构化模型调用改写草稿，轮询取消并在返回前再校验，不写宿主、不经Stepwise方向/Jev。模型调用共用model.complete_json及原CLI/三协议实现；完整输入超过200KB报错，不截断。

- host.rs：启动与重连共用只读宿主发现/动态端口，Dev及显式窗口保持绑定；lifecycle复用发现与现有退出策略。

旧 config.json 的 codexHost 组作为本机历史字段保留。旧备份可以读取，新备份略过该组；恢复时保留当前安装的原值。

features.task_command承接原server看板命令协调：主界面已接管时，未登记看板的打开/启用进入共享容器；旧窗口草稿仍按原规则保护。restore_unregistered_main_features在feature_operation内只补缺失条目。模型preferences白名单加入modelOrder，继续校验owner、唯一ID及revision。state.handle_refresh_failure遇到刷新超时会核验当前调试端点的页面列表；页面仍在或列表读取失败时保留会话并标记unresponsive，正常刷新后恢复connected；确认旧页面消失时释放旧连接，沿原目标选择策略重连。

- `terminology.rs`：本机私有基础/个人词库、背景材质/液态变体/自定义色/宽度、默认关闭的 jumpOnClick 偏好及已掌握状态（兼容旧样式字段），认证命令、中文文档与个人范围导出；通过独立操作锁串行保存，损坏文件拒绝覆盖。
- `terminology_lookup.rs`：处理术语面板点击后发起的 /terminology/analyze，取消检查只读宿主请求身份，识别阶段和写入锁内分别核验完整问答；独立模型识别原句、含义与领域，并批量核对同名词条的定义；术语请求独立保留至少8192 token输出预算，字段约束同时写入提示词及标准schema，缺失结果列表报错而非当作无术语；未命中时仅向固定公共百科发送带领域消歧的短检索词，摘录遵守1200字符限制、HTTP 200内的API错误不当作空结果；先核对原文证据，再生成释义与分类，异义词独立编号保存；已确认词条先通过受身份校验的 progress 送达，联网补充完成后继续追加，不等待整批结束；检索/词义核对/释义生成失败分阶段回传安全提示，单条非法释义不丢弃已确认结果；切换上下文或关闭功能拒绝迟到结果。

settings.Options/Update支持promptEnhancementEnabled，默认true并沿原修订保存；model.same_generation_config忽略这一工具开关。prompt_enhancement在开始和取消校验中检查开关，关闭后拒绝请求并终止在途操作。

模型分类扩展 model_control::Preferences：Codex 继续使用原有组织字段，其他 CLI 各自在 agentOrganizations 保存常用、模型排序、列宽、自定义组、厂家/分组覆盖、组序与展开状态。无 agent 的旧预设原样保留。保存统一校验非空名称、重复组名、归属引用与修订号，不裁剪暂不可用模型，不改变常用、预设或宿主模型身份。

模型功能视图的受限 preferences 白名单允许 expandedGroups 和 agentOrganizations 的显示偏好，与常用/顺序/预设一样校验 owner 和 revision；后者只允许改变各 CLI 的常用、模型顺序、列宽及展开状态，厂家、自定义组和组序必须与已保存值一致，不能通过替换整份字典删除这些管理数据。视图不能写 enabled 或根级 groups/modelOverrides。

terminology 的 seen 文件只保存聊天身份、术语编号和分析状态；verifiedSessions 单独保留经语境确认的编号，旧字面 sessions 保留但不作为语义模式当前聊天结果；收藏与已掌握独立保存。features 增加 terms 业务分发与已有主界面缺失成员补登记，不覆盖关闭状态和布局。

panel.Preferences 保留旧 typography，新增 surfaceTypography 按 settings/sidebar/overlay/desktop/edge 保存字体族、follow/custom、body/session/composer、75–150%及10–32px；沿用外观修订，单窗口补丁合并并拒绝未知目标/非法字体值。缺省业务窗口继承旧 typography，新配置默认跟随；设置页缺省读取宿主界面。state.panel_typography 保存按三种来源稳定缓存的无正文快照，CDP缺失/断连不清除；server 的认证状态/SSE 投递快照与偏好，surfaces/features 按实际/交接目标投影有效偏好，贴边头部独立于主窗口偏好，不含聊天文本，不写入模型配置。

贴边 screen="codex" 显式跟随当前 CDP 连接窗口，surfaces/window 仅此模式读取临时 hostBounds（500ms 超时），edge_geometry 将顶部逻辑坐标转换为 AppKit 后取最大相交屏幕；缺失或无交集时沿原回退保留屏幕。拖动贴边位置不取消跟随，轮询不写回显示器偏好。原空值自动选择与固定 UUID 保留。

开发回读新增 model（最多六行四个数字：常用行数/滚动高度/可用高度/末行底部、常用区矩形、Fast 矩形、加号矩形、预设数/行数/滚动宽度/可用宽度、预设区矩形）和 displayGeometry（三个矩形：AppKit 屏幕、CDP 宿主、AppKit 面板），不记录模型名称、预设内容或聊天。

术语 locate 命令校验已保存的 jumpOnClick、标注开关、词条编号及聊天身份，再经当前 CDP 调用宿主 locate；features 的术语操作继续先验 owner。设置缺省与旧配置均不自动跳转。

- `config_cli.rs` 及 [config_cli/](config_cli/AGENTS.md)：schema/get/set、catalog/import/export 与聊天归档命令；JSON/file/stdin 输入、脱敏预览、局部对象保留、修订/任务快照保护及危险操作确认。在线配置命令按保存模式和活动开发来源选择认证 Runtime，显式数据目录优先。后台与 CLI 共享实例私有 Unix 套接字，旧后台保留 TCP 接口。Runtime 认证请求和原始文件上传复用后台，不直接写配置或启动宿主。术语区分 imports/preferences 修订；旧 reminders 命令隐藏兼容保留。

panel::Preferences.settings_theme 为可空设置页主题偏好，旧配置默认为 None；appearance 校验 codex/light/dark，保持其他外观字段。模型 preferences 修改 enabled 时同步现有功能视图，呈现失败单独回传 presentationError。ReadingState.taskView.editor 继续复用旧 JSON 字段，现承载任务详情草稿与原任务快照，不写入持久化配置。

- `model_requests.rs`：内存中的 Shared/Stepwise/Prompt/Terminology/Expansion 请求租约；保存配置按影响范围失效，watch 取消在途任务，发送启动与失效串行化，阻止协议回退及重开后的旧请求。模型列表与单次连接测试也绑定共享租约。

快捷指令面板编辑：features action=quick-prompts先校验功能owner与启停；requests的/settings/set仅在有quickPrompts时进入save_quick_prompts。该入口拒绝列表及expectedRevision之外的字段，复用settings事务、长度校验和冲突保护，不改生成版本或密钥。

model_control::Preferences 保留旧 show_usage 偏好以兼容旧配置；模型状态只投影模型控件，关闭快切取消在途模型目录补读。

surfaces.rs 的 Preferences.edgeTabs 保存贴边标签 order/selected，旧文件缺省空偏好；features 的 edge-tabs 操作按 expected 原值比较并仅更新该字段，feature state 返回 edgeTabs/edgeTabsRevision。普通主题和位置写入保留标签偏好，不修改任务、模型或主界面布局。

settings.Options/Update 保留旧 tokenMeterEnabled 字段以兼容已存配置与 CLI；前端不采集测速，该字段不参与生成修订。

settings 的 grokbotEnabled 默认关闭，不影响 generationRevision。features 在 Grok Bot 或本机委派任一启用时登记共享的 bots，后端按各自开关校验操作；bot_view 在当前 CDP 客户端读取元数据投影，动作经过 feature owner 与宿主 composer token 双重校验；后台只读 BDK 名单；显式 latest-reply 动作经 owner 校验读取对应 Bot 的本机完整回答，不消费回复游标或持久化聊天内容。

- `features/bots.rs`：本机 BDK 名单缓存、自动文件监听与手动刷新；手动模式释放 watcher 并停止健康请求，首次读取/显式刷新/操作前校验保留。关闭/断连释放缓存；错误清空名单并提示接入 Prompt。`settings.grokbotAutoSync` 独立保存，不改变生成版本。features 的 bots-catalog 提供设置只读资料，refresh 动作复用功能 owner 校验，不填入输入框。

- `brand.rs`：Palboo 环境变量优先与旧名称回退；默认数据目录迁移持有迁移锁与旧服务锁，拒绝活动服务/独立目录冲突，原子移动并保留旧路径别名。显式 --data-dir 不触发自动迁移，业务文件原样保留。

panel::Ui.sidebar_new_chat/sidebar_dots 按旧格式读写，仅用于版本兼容；完整 Ui 写回保留已存值。运行时在新聊天和 Dots 自动可用。

settings 的 directionCatalogVersion 仅由后台维护并随常规保存持久化；config.load 在内存补齐新增系统方向，不在读取时改写配置。settings 回读 builtInDirections 与 directionLibraryLimit，前端不提交目录元数据。系统方向通过稳定内置 ID 识别，修改名称和说明仍保留其系统来源，其余 ID 属于用户自定义。

- `terminology_import.rs`：一次状态或面板读取复用同一份词库快照生成词条和任务摘要。私有版本化词库保存基础、个人和自动补词，旧普通内容保守保留为基础；名称及任意格式文件形成有身份的主聊天任务，原文件仅在私有目录保存。Agent 结果按任务/尝试身份、大小和词条 schema 校验，后台仅在待处理时检查预期结果文件；重试与重置使旧结果失效。server 的认证 /terminology/file 仅对上传开放 8 MB 限制，其他接口维持原限制。

- `i18n.rs`：只读系统首选语言并结合保存的 language，为原生提示和标题选择中英文。panel Preferences 默认 system，通过 appearance 修订校验与保存；只刷新显示，不改变模型或生成配置。features/surfaces 和宿主 syncPanelPreferences 投影共享语言；旧字符串 launcherAction 仍兼容。

DesktopStatus.pageKind 接收共享宿主分类；features、panel 与 surfaces/window 保留 scopeAllowed 兼容投影，新聊天和 Dots 均为可用。窗口开合沿用原偏好。appearance 新增 launcherDoubleAction/launcherContextAction，默认 toggle/settings，沿原修订校验保存并与 launcherAction 一同投影宿主；config CLI 暴露同一白名单。

- [app_mode.rs](app_mode.rs)：正式/开发模式私有记录、修订及跨安装/启动/切换互斥；临时 loopback 进度页在浏览器确认后交接，编译/启动失败回滚，保留两套业务数据；注册来源、完整 App 绑定与无活动 Dev 时的正式恢复；保留 Node.js 稳定符号链接并自动将失效 Homebrew Cellar 路径恢复到对应 `bin/node` 或 `opt/node@*/bin/node`；替换来源前核对旧监督进程、owner PID、控制器及当前/会话/关联 worktree 后台；活动或损坏记录拒绝覆盖及恢复正式模式。正式后台 HTTP 可用后仍等待 Codex connected（最多20秒），固定交接同时核对端点和窗口；成功才保存模式；回传已恢复共享主界面的归属和窗口 PID，避免前台再调用旧胶囊弹出。实际模式和保存偏好不一致时允许按当前修订纠正，失败提示不预先声称已恢复。 Homebrew 升级后按保存的 formula 核验 Node 的稳定链接，避免接到其他主版本。

- [app_transition.rs](app_transition.rs)：模式切换与 App 更新共用的短期 loopback 进度页；浏览器 POST 接手后才执行动作，保留旧模式 worker 的请求格式，失败可返回已恢复后台的设置地址。
- [app_update.rs](app_update.rs) 及 [app_update/](app_update/AGENTS.md)：认证 GET `/api/app-update` 只读本地状态，POST `/api/app-update/check` 显式读取官方 Release 清单，POST `/api/app-update` 按模式修订和所选版本/DMG 摘要启动独立 worker。正式模式完整 App 同卷替换、就绪/原连接确认及失败回滚；自建后台子进程按真实 PID 回收，不停止其他实例或重开宿主。清单与摘要验证见子模块，源码 CLI/Dev/不可写安装只读。

常用语登记为 prompts，独立开关、点击模式与 quickPromptLabelOnly 显示偏好不使生成请求失效；显示偏好默认关闭，旧配置无需迁移，短名称允许留空或省略、最多20字，内容仍必填且最多4000字；旧配置继承原 Stepwise 开关，已有 prompts 位置优先，否则继承 next 开合与位置。旧工作台停用 next 而保留常用语时，按原侧栏/浮层及开合意愿登记；旧桌面窗口交接前不抢占。settings::list_models 选择 Codex 时委托 model_control 的共用目录读取，API 来源沿用原 /models；快切 preferences HTTP 路由不重复获取下层呈现操作锁。

- `window_process.rs`：panel/features 共用的桌面进程句柄；经已登记完整 App 的 `--open-window`/LaunchServices 进入当前模式程序，在 AppKit 登记后回执真实 PID，以 kqueue 追踪退出并按应用实例回收。未安装 App 的源码窗口保持 accessory；旧入口缺少能力时明确要求更新，不回退 exec Dock 身份。

设置模式由 panel::Preferences.settings_advanced 逐环境保存，缺省读取非默认老偏好。模式只控制设置页展示。窗口、启停缓存、冷启动和设置预览共用同一份运行偏好。

设置页统一采用 ChatGPT 配色。cdp::desktop_status 读取无正文 settingsAppearance，state::View 保留末次有效快照，server 的认证 state/SSE 对设置页投影；panel::Preferences.settings_style（chatgpt/palboo）仅保留兼容，settings_theme 控制明暗，appearance 修订保存不改布局或业务配置。

- `settings_navigation.rs`：设置目的地白名单及宿主内打开协调。认证 `/api/settings/open`、桌面/贴边设置及 CLI 启动入口均经当前连接的宿主调用公开 `openSettings`；点击设置时 `settings_navigation/tabs.rs` 记录打开前的候选页，为核验过的宿主设置页设置当前文档与标签会话的内置标识，待当前聊天的带标识设置页收到认证状态，再在同一宿主浏览器上下文回收原设置页和未保存编辑。并发交接只接受当前请求，网站入口独立，空闲无巡检。预设目的地保持 token 并追加 `open=layout-presets`，失败不调用系统浏览器。`i18n::system_locale` 统一投影只读 `systemLanguage` 到设置 HTTP/SSE、宿主及各功能承载，不保存新偏好。

panel_window::WindowPath 以0=聊天来源、1=桌面终点定义唯一空间路径；WindowTransition 仅管理方向和时间。正式空间移动和Dev网格形变共用路径，取消收回/打断弹出从最后实际呈现的参数反向，不另建弧线。收回完成保留路径直到确认或失败恢复；初次网格不可用且来源小于原生最小尺寸时使用短淡入，不让系统夹紧造成突跳。同一窗口加载新页面的 show 重新确认 presented，并清理旧页面的返回、延迟返回和形变状态；普通桌面终点从保存的返回起点或活动路径恢复，不采用收回途中的临时尺寸。

- `host_fonts.rs`：只读已安装 ChatGPT/Codex App 的受支持 OpenAI Sans/Serif 字形。核验 App 标识、资源在包内、ASAR 索引/成员边界、CSS 本地引用与 SHA-256；限制大小并按包文件身份缓存，不接受 HTTP 路径、不联网、不安装字体。server 的认证 GET /api/host-fonts 和 /api/host-fonts/{id} 仅暴露白名单元数据与 WOFF2，不支持的包安全回退。包内字体不属于 Palboo 分发产物。

- `web_library.rs`：可选阅读与网页功能、独立 web-library.json 修订、多个文件夹授权和宿主打开动作；vault/attachments 兼容首个目录，folders 为完整列表。每个目录独立凭证和索引锁。重命名、排序和增删其他目录保留凭证。更换授权路径或移除目录时，在同一偏好锁内轮换凭证并移除旧索引；同路径重新授权也使用新凭证。记录均位于 Palboo 数据目录；reader-runtime.json 在同一授权下复用本机端口和各凭证，Obsidian 登记路径只供选择。
- `reader.rs` / [reader/AGENTS.md](reader/AGENTS.md)：独立端口与凭证的 Obsidian 阅读、Markdown版本保护保存与表格/文本预览服务；目录描述符拒绝符号链接、隐藏文件与越界。每个目录的正文上限为 128 MiB，首次非空搜索才构建小写正文缓存。阅读器使用独立于设置页的 origin 和凭证。

web_library::choose_directory 使用单飞/超时的系统文件夹选择器，只返回候选路径、不写授权；鉴权 API 的 choose-directory 和 vaults 供设置与CLI使用。settings_navigation 允许 sites 目的地。

- `directory_picker.rs`：复用 window_process 从完整 Palboo.app 启动主线程 NSOpenPanel，未安装时 accessory；单选现有目录、不新建或下载云文件，取消返回空值。私有临时回执只保存候选路径并及时清理，辅助进程超时退出；保存授权仍由 web_library 的独立修订控制。

本机认证的 `POST /api/workbench` 由 [features/workbench.rs](features/workbench.rs) 接入当前工作台。启动器和 CLI 共享接口。窗口进程身份来自受管子进程。调试程序的合成工作台验收使用不可聚焦、鼠标穿透的后台窗口。退出命令校验当前运行模式、后台 PID 与开发监督进程，只退出该 Palboo 会话。
