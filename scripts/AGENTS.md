# scripts/ — 开发与分发工具

- `lifecycle-notice.swift`：App 启停与独立预览共用原生提示、语义色解析/末次配色缓存读取、原生材质、仅启动时挂载的 StartupBands 背景、逐格能量槽、每步耗时、按宿主显示器可用区域居中及无弹窗模式；重开确认在原面板临时接收键盘，答复后恢复提示偏好。最近观察到的宿主屏幕供退出时使用。可见完成停留两秒后以独立期限收起，隐藏状态立即交接；按实际模式仅显示开发版标记；失败保留未完成步骤。窗口移出后才调用交接/退出回调；新流程或异常取消旧关闭任务。真实流程由调用者推进，不执行模拟播放；认证 startup-progress 接续现有后台事件归属，appearance 只保存原提示偏好。
- `lifecycle-preview.mjs/swift` 与 `lifecycle-preview-checks.swift`：独立驱动和隔离几何/主题/时序检查；不执行真实启停，--report-theme 输出自有绘制颜色，连接信息保存在短期私有目录并在退出清理。
> L2 | 父级：[AGENTS.md](../AGENTS.md)

verify 在同一构建上运行聊天 Git 历史路由的认证、换聊和分页验收。

dev.mjs的原生资源指纹与文件监听同时覆盖ui/codex/model.js，保证所有Rust编译期内嵌脚本修改后先编译再交接后台；不重启ChatGPT。

Dev 后台启动接受 performance.integrationEnabled=false 的暂停状态，不等待宿主注入；重新唤起入口时保留暂停，不自动 connect。日常 App 检测暂停后只打开设置，不请求弹出窗口。暂停的 Dev 只复用现有可调试宿主，缺失时明确停止启动，不委托宿主重开。稳定设置服务继续提供恢复开关，`npm run dev:settings` 可打开。脚本升级后正常重开一次 Dev 会话，保持原 Codex 进程与目标。

npm 命令进入开发、构建、审计、安装和验证编排工具；具体测试实现与辅助文件位于 [tests/](../tests/AGENTS.md)。源码安装和 DMG 共用完整 App 构建器、Swift 入口与包内 CLI；正式模式不依赖 Node，开发模式使用已登记的本地源码和工具。旧 applet 仅保留历史兼容。默认检查与打包只读取仓库及已安装依赖，不安装或启动用户宿主。

成员清单：

- `dev-native-mode.mjs` 接收统一 App 的开发模式交接请求，复用原生桌面连接。
- `package-app.mjs` 用 `copyAgentMarketplace` 按清单打包本机市场和一个 Palboo 插件，聚合 Skill、跨 Agent 记忆查询脚本与 Grok Bot MCP 随 App 签名分发。

- [dev-dock.mjs](dev-dock.mjs)：可选统一目标，将已固定的旧 Dev/Palboo 图标原位指向 Palboo.app，丢弃书签并去重；未固定不新增，其余项目不变。migrateDockItems 在 Foundation 数组上计算替换结果，写入端负责私有备份、并发回读及刷新。

- [dev-launcher.mjs](dev-launcher.mjs)：install:dev 登记源码及稳定 Node 路径（`stableNodePath` 将 Homebrew Cellar 还原为对应 `bin/node` 或 `opt/node@*/bin/node`）到统一 App，检查窗口、菜单与启动窗重开确认能力，缺少时更新完整 App，迁移 Dock 后归档旧 Dev App；保留 open/stop/settings/run 兼容及真实宿主策略、进程身份/租约与焦点目标回读。固定连接不重开宿主，失败仅清理本次在 launcher 锁内创建的会话。
- [dev-web.mjs](dev-web.mjs)：启动/原生重建/来源切换前，复用所选工作树 verify-artifacts 的四入口网页产物记录；按实际打包子进程的模式和 Vite 环境计算指纹，避免开发服务器启动后改变同一产物的身份；旧工作树沿用阅读器/共享依赖指纹；失败或构建期间源码变化不登记成功，后台沿用上一版。
- [dev-native.mjs](dev-native.mjs)：App 准备、Dev 冷启动、热更新和来源切换共用原生构建缓存；核对源码/内嵌资源内容、工具链/构建选项和现有程序摘要，无变化不调用 Cargo；失败、编译期间变化或输出被替换时不登记成功，各 worktree 独立保存。
- [local-signing.mjs](local-signing.mjs)：仅本机安装选择可用开发签名身份，优先保留已安装签名者；首次无证书保留临时签名，多证书歧义或原证书缺失则停止。替换前校验新版仍满足原签名要求，不改系统授权数据库；公共打包不自动使用本机证书。
- [dev.mjs](dev.mjs)：真实 Codex 开发入口，会话记录完整写入后再替换，管理独立后台、源码监听和编译失败回退；只有构建输入变化才延后热更新，NODE_DEBUG=palboo-dev-watch 可记录入队路径与开始检查原生重建的时点；独立模型控制资源变化随原生后台重建；持有宿主目标与所选 worktree 租约，先绑定统一设置服务地址再传给开发后台齿轮，每个来源独立 Vite 缓存并去重 React；先编译后交接来源、失败回退，切换 Vite/监听/后台而不重启宿主；启动前先发现可调试宿主；显式 --restart-running 时先按指纹构建网页与当前 CLI，再通过 host-only 模式准备宿主并在首次原生交接时复用同指纹编译结果；启动或交接时，未固定目标且同端点旧页面消失才接受后台已接入的新页面，同步目标租约与配置，显式 --target 通过配置固定后台；仅在接管安装版后启用退出恢复，含占用获取和初始化在内的失败原因与进程 ID 写入私有 launcher-error.json，退出只清理本次会话记录，某个记录不可访问仍释放其他自有租约；初次连接中的后台不再重复 connect；Ctrl+C 清理自身进程并恢复安装版连接。
- [material-preview.mjs](material-preview.mjs)：`dev:materials` 入口，将 Swift 对照工具编译到 target/material-preview 后打开；`--check` 验证同步控制，`--package` 在 dist/material-preview 生成自带程序和 GPL-3.0-only 完整许可包的独立 App，并输出 ZIP；source/ 同时导出源码、独立构建入口和说明，可脱离主仓库二次开发；不修改安装版或产品偏好。
- [material-preview.swift](material-preview.swift)：14 种 NSVisualEffectView 材质的原生并排对照；独立背景窗口提供重复图案，统一切换外观、焦点状态与背景，支持真实桌面采样；标题栏固定不透明底色并跟随预览明暗。
- [dev-host.mjs](dev-host.mjs)：选择真实窗口与宿主启动配置（开发优先、首次继承日常），开发保存的窗口身份绑定其端点，显式端点/目标优先且可绕过无关坏保存地址，安装版恢复记录保持独立；仅无宿主且显式授权自动准备时调用共享启动器，指定目标或歧义不触发重开；首次复制独立开发配置，未固定 `--target` 时在冷启动初始页面替换后重查同一端点的实时主窗口，暂停并恢复安装版连接；新目标已发现且旧目标不可用，或安装版 API 不可达且其原 PID 明确退出时，将旧恢复记录原样保留为带唯一后缀的归档，不启动安装版或将它改连新聊天；API 失败但进程存活、身份缺失或无法确认退出时仍保留并停止，不将断连当成退出；退出清理没有新宿主时不归档；API 错误保留后端原因；不创建浏览器或修改官方应用。
- [dev-panel.mjs](dev-panel.mjs)：按源码、构建器、工具/依赖与产物摘要复用或原子发布开发资源快照（含术语目录指纹与监听、独立 chatOutlineScript/chatOutlineRevision），CSS 更新保留实例，逻辑更新等待草稿保存后重建胶囊并保留连接归属；等待期间实例被替换或关闭则取消，不能接管新实例。页面引导变化重载窗口页面；共享 measurePanel 仅采集两端几何、材质能力和实例计数。
- [dev-sources.mjs](dev-sources.mjs)：Git worktree 清单及启动来源记忆、独占进程/目标租约（可验证记录归属并区分活动 PID）、串行切换和失败回退状态；通过独占恢复记录串行回收已退出监督进程的租约，检查关联 worktree 与上次会话的后台，损坏记录（含 JSON 空值和其他非对象）或状态不明时保留并报错；不自行操作宿主或结束其他进程。 源码归档嵌在其他仓库中时只使用归档自身的偏好。设置刷新分批异步读取各来源的 Git 状态，选择来源时只核对选中项。清理异常保留交接与清理的错误，释放切换锁以便重试。
- [dev-runtime.mjs](dev-runtime.mjs)：受控子进程与稳定鉴权代理，就绪与退出超时按经过时间计算；开发来源 API 在后台切换时仍可用，切换中请求暂停、旧设置页写入按来源标识拒绝；网页热更新以捕获方式运行 `npm run build:web`，失败时把 TypeScript/npm 诊断带回设置页，同时仍把输出写到开发日志；可捕获宿主准备命令的端点及具体失败原因；后台重启后设置页会话保持有效；模型超时由后台控制，客户端断开时取消上游代理请求。
- [ci-timings.mjs](ci-timings.mjs)：`npm run ci:timings` 入口，基于 `gh` 读取 `ci.yml` 运行记录（支持 `[run-id]`、`--history=N`、`--trace=path.json`、`--repo`、`--workflow`，默认最近一次已完成运行）；导出纯函数 `analyzeRun`、`summarizeHistory`、`buildPerfettoTrace`、`isSetupStep`、`formatDuration` 与 `DEFAULT_JOB_DEPENDENCIES`，拆解 Queue/Setup/Execution 耗时、DAG 关键路径、历史 P50/P95 及 Perfetto 可直接打开的 Chrome Trace Event JSON，无新增依赖。
- [verify.mjs](verify.mjs)：统一验证入口。支持可选 `--scope=all|linux-static|macos`（默认 `all`；`linux-static` 禁止叠加 `--native`/`--native-appearance`），并在 `verify-progress.json`、`verify.json` 与分项报告中记录 `scope`。内置 25 项门禁的软耗时预算 `gateBudgetsSeconds`，导出 `summarizeGateTimings` 与 `formatStepSummary`，在报告中记录 `slowestGate`、`budgetExceeded` 并在 `GITHUB_STEP_SUMMARY` 输出总墙钟耗时、最慢门禁与软预算提示（仅告警，不影响通过判定）。每轮取得本工作树独占记录，清理局部工作台筛选条件，给每项检查分配当轮日志；记录公开输入摘要及网页、两个程序的构建身份，结束时回读，变化则整轮失败。失败阻止依赖项，其他检查继续。原生验收显式选择。
- [verify-schedule.mjs](verify-schedule.mjs)：声明每个真实门禁及所需产物，并提供 `all`、`linux-static`（`format`、`audit`、`python`、`web`、`feature-views`、`model-host`）与 `macos`（`rustfmt`、`web`、`release`、`debug`、`clippy`、`rust-tests`、`node-cpu`、`node-debug`、`e2e`、`features`、`lifecycle`、`model`、`board`、`config`、`backup`、`git`、`library` 及可选 `native`）三种范围；配合独立 `workbench` 与分片 `node`，完整覆盖全部 24 项门禁。根据 CPU 和物理内存限制浏览器名额与同时运行的门禁（至多四项），编译作业 `compilerJobs` 与浏览器名额解耦为 `Math.max(1, Math.min(4, cpus))`（3 核 macOS 可用 3 个并发编译作业）。为 Workbench、可能启动浏览器的 Node 测试文件、model-host 及其他浏览器套件预留共享并发额度；全局为四个浏览器名额时给 Workbench 三个，给其他适用的浏览器检查留出首个空位。传入 PALBOO_WORKBENCH_WORKERS 和 PALBOO_NODE_WORKERS，限制子进程 Cargo 编译作业与 Rust 测试线程，Cargo 写入串行，cargo test 的 CDP 重连夹具独占一个浏览器名额，原生窗口验收与 lifecycle 共用桌面互斥；普通 features 使用无头窗口与隔离剪贴板，e2e 在无头页面验证旧弹窗协议，model 使用侧栏夹具，三者各占一个浏览器名额，可与 lifecycle 同时运行，临时 App 安装与调试 CLI 模式测试均不占浏览器名额，后者运行一个 Node 文件进程；启用额外原生启动器用例时原生验收独占。Node 浏览器测试组最多二十分钟，其他各项最多十五分钟，超时清理本项进程组。
- [verify-artifacts.mjs](verify-artifacts.mjs)：为独立测试、整轮验收、安装及打包核对当前网页输入/四个入口和程序摘要。Dev 与 verify 共用 target/verified-web.json，源码、构建环境及输出字节一致时保留文件时间戳；构建写入互斥，Dev 异步等待本工作树的活动构建并重新核验，退出时取消等待。完整验证每次做类型检查；`prepareWebBuild({ checkTypes = false })` 仅在 `!checkTypes && process.env.PALBOO_SKIP_WEB_TYPECHECK === '1'` 时改跑 `npm run build:web:assets`（`checkTypes: true` 与默认本地运行仍严格执行 `npm run build:web`）。release、debug 共用网页，各自核对对应 Cargo 编译配置的环境覆盖。Bot、App 模式夹具使用 debug，正式端到端和生命周期使用 release。
- [test-node.mjs](test-node.mjs)：test:node 显式发现全部 *.test.mjs 并共享构建网页；完整门禁逐文件分三组，支持可选 `--shard=<i>/<n>`（按 `tests/browser-test-timings.json` 执行确定性 LPT 耗时均衡装箱；导出 `browserTestTimingsPath`、`readBrowserTestTimings` 与纯函数 `selectShardFiles`，未知/异常权重取已知中位数，缺文件/空表回退 `10.0s`，校验 `1 <= i <= n` 且各片完备互斥，兼容 `--browser-tests` 等分组参数）与 `--write-timings`（须搭配 `--browser-tests` 且与 `--shard` 互斥，实测并按文件名排序写入 `0.1s` 精度快照到 `tests/browser-test-timings.json`）；CLI 入口带主模块守卫。已审定无需浏览器、构建产物的文件（含 `ci-timings`）以一个 Node 进程并行于构建或 Workbench；可选原生反馈在这一组取得桌面互斥。app-mode 与 reminders-sync 单独等待 debug CLI。其余文件（含新文件）等待网页并按浏览器名额运行。原 --web-tests 保留全部非 debug 文件。独立运行默认至多四个 Node 文件，完整门禁使用分配的 PALBOO_NODE_WORKERS，子运行器清除继承的 node:test 父进程标记。
- [verify-web.mjs](verify-web.mjs)：`npm run verify:web` 执行前端构建、格式/源码检查、Node 测试和合成工作台/液态/模型宿主测试，复用已构建网页及共享 Node 测试入口，逐项记录失败并返回非零；官网另由 test:site 验证；支持两种现有浏览器路径变量，Linux 优先复用系统 Chromium。结果位于 `target/reports/web-pilot/`，明确排除原生与完整发布验收；Node 许可集成测试仍需 Cargo，不因缺失而跳过。

- [build-panel.mjs](build-panel.mjs)：从 ui/codex/runtime/lifecycle.js 入口解析 ES modules，输出可重复注入的脚本，供 Cargo 内嵌；buildChatOutline 单独构建普通 Chat 的只读大纲脚本，不包含 Work 入口或请求桥。
- [install.mjs](install.mjs)：先构建/签名/验收完整 App，再取得统一模式锁、重新核验后台、迁移独立旧数据及替换 App/兼容 CLI；保留配置与旧程序，启动失败回滚并读回身份。不覆盖未知后台，不更新被活动 Dev 接管的安装版；旧 App 只通过同卷改名归档，保留活动程序 inode 与系统权限身份；跨卷等归档失败保留原恢复路径。
- [install-archive.mjs](install-archive.mjs)：仅改名保留安装前 App 原件，失败不复制后删除，不清理仍在运行的旧程序。
- [launcher.mjs](launcher.mjs)：从 ui/icon.png 生成多尺寸 ICNS，供完整 App 构建器和隔离原生测试使用。
- [reminders-connector-release.py](reminders-connector-release.py)：与 Volair 使用相同的发布前检查，读取独立仓库的最新稳定版，验证记录、ZIP、签名和原生架构后在构建目录生成新版本锁。
- [package.mjs](package.mjs)：每个版本先确认连接器最新稳定版，再打包完整 App DMG，复用已验证 release 程序，收集许可和安装帮助，检查签名、包身份与可运行性后写入 dist；target/reports/package.json 记录提交、版本和摘要。只打包，不安装、不发布、不清理历史发行包。
- [release-plan.mjs](release-plan.mjs)：严格解析 SemVer，统一 DMG 名称及预发布状态，核对 Cargo/npm 及锁文件版本、发行说明，不接触远端。
- [release.mjs](release.mjs)：官方 main 的只读预检查与发布入口；复核候选连接器仍为最新稳定版，从已验证 DMG 生成稳定版 `update.json`，与 DMG 一起上传草稿，复用已校验附件并回读公开状态，不删除 Release；仅清理自身草稿的空 starter 附件。发布前后核对标签、说明、附件摘要及 Latest，逐阶段保存 publication.json。
- [release-api.mjs](release-api.mjs)：固定官方 GitHub REST 边界；GET 有界退避与分页，写请求只执行一次，由上层回读处理不确定响应。
- [release-candidate.mjs](release-candidate.mjs)：校验官方 main 构建 run、完整门禁、不可变 artifact 的 ID、非空大小与来源（返回的 run ID、分支须与已核验构建一致）、Git 祖先与实际 DMG；仅发布工具/测试/文档变化允许复用，产品、构建、版本说明与 workflow 变化须完整重建。
- [artifact-audit.mjs](artifact-audit.mjs)：release 编译路径映射及成品字节扫描，包含二进制、常见凭据/个人目录、UTF-16主目录与禁止文件；错误只输出文件和问题类型。它是有限检查，不证明不存在所有敏感内容或漏洞。
- [package-app.mjs](package-app.mjs)：编译最低 macOS 14 arm64 Swift 入口、登记 PalbooRestartPromptVersion、复制包内 CLI/资源、清理扩展属性与调用方显式签名（默认临时签名）；校验系统动态库、最低版本和程序摘要，以普通用户权限创建 HFS+ DMG，避免 tar 的属主名称字段和设置 root 引发的授权；挂载读回并复制到新位置验证，成功后卸载镜像。
- [startup-progress.mjs](startup-progress.mjs)：向 App 的私有会话事件文件追加固定阶段、时间和自身 PID。开发 App 冷启动按本次监督进程读取宿主重开确认时段，从工作台就绪期限扣除这段等待；宿主实际退出、打开与连接仍计时。不写正文或凭据，文件删除后不重建。
- [app-launcher.swift](app-launcher.swift)：Bundle CLI 正式/开发启动及原 LaunchServices 窗口身份交接；通过私有事件文件接收和答复单次重开请求，使用共用提示显示真实阶段，成功后保留 accessory 菜单栏以观察关联退出；已就绪时重新唤起先静默，按构建、宿主重开阶段或失败恢复反馈，重试重置计时但保留会话事件通道。正常关联退出等待后台与已登记监督进程消失后完成，异常保留；后台热更通过认证 startup-progress 重新绑定，不重启宿主。逐条消费阶段、记录实际模式；失败后重开重新启动校验。每步报告写入 startup-last/exit-last.json，进程退出清理私有事件文件；--check 只检查包内版本，--open-window/--palboo-window 沿用原身份与回执。
- [project-licenses.mjs](project-licenses.mjs)：验证完整 GPL 原文、历史 MIT 原文及授权范围，并为主程序与独立材质工具复制统一许可包。
- [source-audit.mjs](source-audit.mjs)：Git 与无 Git 源码目录共用文件清单，供审计、打包和测试复用；无 Git 时排除构建目录，拒绝私有文件与符号链接。核对包名、固定 GPL-3.0-only 元数据、完整许可与历史原文，并拒绝历史排除的上游诊断标记、私有文档、运行配置、凭据和个人绝对路径。
- [license-texts.json](license-texts.json)：依赖包未附带的公开许可、署名原文与固定来源 URL，供许可生成器离线使用。
- [third-party-notices.mjs](third-party-notices.mjs)：collectLicenseFiles 递归收集包内许可与署名；packageLicenses供App与网站共用，仅以精确名称/版本的固定上游许可补齐缺失元数据，不覆盖声明；generateNotices 合入固定补充与本地 shadcn/ui、OpenAI apps-sdk-ui 图标及 Model Deck 宿主适配许可并生成 THIRD_PARTY_NOTICES.md 和 dependencies.json，保留相对路径，只合并相同原文。

[PROTOCOL]: 变更时更新本文，然后检查父级 AGENTS.md。

内嵌液态：build-panel 在正式与开发构建中追加 ui/surfaces/theme/glass/lab.js，且只在非弹出页面启动；dev-panel 的只读测量记录实际渲染路径和阶段，不记录画面或错误文本。SVG 无第三方渲染依赖；third-party-notices 继续收集现用依赖及 shadcn/ui、OpenAI apps-sdk-ui 图标的许可。

任务看板由现有 Vite 多入口和 RustEmbed 随程序分发。verify 运行 board.mjs；提醒事项原生辅助 App 按需由程序在自身数据目录创建，不要求安装额外 CLI 或模型服务。

胶囊 bundle 包含共用功能内容；build-panel 使用现有 React JSX 转换和隔离样式。dev-panel 将 ui/features 的内容 CSS 与 ui/surfaces/workspace 的隔离挂载计入逻辑指纹，dev 监听 ui/codex、ui/features、ui/surfaces、ui/shared；外壳 CSS 可原位更新。

build/dev 追踪功能内容、容器和 Codex 适配的实际依赖；verify 纳入独立功能的真实 HTTP/CDP 验收，原生窗口另选 features-e2e --native。

Dev 控制器使用所选源码的 dev-panel 构建器，监听看板和通用功能视图；不能以控制器自身较旧的资源指纹确认新分支。构建脚本自身更新后须正常重启 Dev 监督进程。

开发快照从 ui/surfaces/main.ts 构建 feature.html/feature-dev.js；独立桌面和贴边以独立功能修订号检测更新，保存全部视图草稿后重载，忙碌/交接/分栏拖动时延期。development 几何回读区分宿主与桌面/贴边，不读取卡片标题或聊天正文。

Dev 来源识别和原生资源输入兼容新旧源码布局；旧路径仅作为历史 worktree 回退。升级目录布局时使用新版监督脚本正常重开，分别核对嵌入与实际存在的原生窗口资源修订号；没有活动窗口的旧遥测不代表当前已加载。


Dev生命周期修复：App入口串行openDevelopment、校验监督进程就绪，确认旧宿主退出后才清理旧Dev并启动一个替代；日志追加保留故障。dev-host按PID/启动时间/路径观察退出，连续缺失才清理，读取异常保留；dev.mjs在exit-with-host下调用统一且幂等的cleanup，回收后台、监听器和归属，终端默认不启用。脚本升级须正常停止现有Dev后台后重新打开入口，新会话生效。

宿主关联退出时 Dev 冻结编译与来源交接并等待自有后台正常退出，保留其他服务。dev-runtime.stopChild 接受调用方退出预算，其他子进程默认10秒。

startBackgroundDevelopment可显式传入现有connection(endpoint/targetId)进行无宿主重启的接续；参数通过本机端点/窗口ID校验，以--cdp/--target固定目标。session.launchConnection用于stop校验完整进程参数，仍核对owner PID/nonce。

npm run check 将 Node 测试并发固定为 4；verify 沿用该入口，所有用例与后续工作台、Rust、端到端和生命周期检查保持。

Dev 租约先在同目录写完整私有临时文件，再通过独占硬链接原子发布；正常领取与失效恢复共用该方式，冲突不覆盖既有记录。并发读取只会看到完整 JSON 或记录不存在；损坏、活动及无法确认退出的旧记录仍保留并拒绝接管。

开发原生功能回读在现有 800ms 周期记录模型行数/滚动范围、底部按钮/预设矩形和原生显示器几何；仅传递有界数字，不读取正文或预设文字。

独立功能资源修订同时覆盖业务 bundle 和开发回读客户端；仅回读脚本改变也触发保存草稿后的页面更新，避免运行旧诊断代码。

verify 追加 config-cli.mjs，以隔离真实后台验证配置命令与数据保留；不访问用户后台或提醒事项。

- `brand.mjs`：当前/旧环境变量兼容，新变量优先；按所选源码包名选择旧或新可执行文件，兼容未迁移 worktree。install 在已核验的旧程序正常停止后调用新程序的本地 schema 路径执行数据迁移；新 CLI 与启动器成功后归档旧启动器和程序，并建立旧命令别名。

开发目标独占记录保留原 codex-buddy 缓存命名空间，确保旧源码 worktree 和 Palboo 共享同一把锁；它不属于产品显示名。

发布版本与说明在提交前确认；main 检查及云端打包通过后自动发布，不停在人工草稿阶段；历史发行包与标签保持。Dev 监督进程将 dev-sources.js 打包为独立 IIFE，再注入跨来源的稳定设置页面；先完成运行中后台与宿主发现检查，保持原有失败边界。原生 App 启动器读取已保存界面语言，缺省按系统语言显示错误与按钮。

dev-host 暂停安装版前将原先打开的 edge 功能 ID 写入恢复记录，以 owner 校验关闭；停止 Dev 后仅在原连接 reveal 原功能，保留关闭/位置/业务偏好，不把已关闭功能一起打开。涉及 edge 的在途交接阻止接管；恢复须等功能 ready 后才删除记录，失败或异常中断保留恢复记录。

- [app-mode.mjs](app-mode.mjs)：统一模式的一次性开发适配，切换准备与无活动监督进程的冷启动均按保存 worktree 复用网页及原生构建记录，有变化才编译 Rust（15 分钟构建预算），再进入 Dev 监督进程唤起；冷启动时网页或原生构建输入变化只重试一次，编译报错正常返回；固定宿主目标、受限准备时间、私有请求/结果，不维护新常驻服务。Finder 启动补齐 Homebrew keg-only Rust 与 CARGO_HOME 工具路径，保留继承工具链优先级；准备或新建 Dev 前检查 npm/Cargo/rustc，不读取 shell 启动文件。

开发设置入口保持宿主内：dev.mjs 初次打开和 dev-launcher --settings 都 POST 认证 `/api/settings/open`，等待宿主提交后返回，不调用系统 open；宿主不可用明确失败。命令入口从同一份开发会话记录读取地址、凭据和来源标识，代理继续拒绝已过期的来源。

app-launcher 在正式/开发模式的暂停状态只报告恢复入口，不打开系统浏览器、不调用 start/reconnect，也不提供无关的回正式模式按钮；原连接及模式不变。

verify 的网页产物检查包含 reader.html，完整验收执行 tests/web-library.mjs，报告在 target/reports/web-library；只使用合成库和独立浏览器配置。

- 完整 DMG 要求独立 Reminders Connector 的签名双架构 ZIP。开发及本机安装可从同级仓库 `reminders-connector/dist/RemindersConnector.zip` 读取，或用 `REMINDERS_CONNECTOR_ARCHIVE` 显式指定。发行构建先查询独立项目的 GitHub Latest 稳定版并写入本次版本锁，放入签名应用及打包报告。提交内的版本锁提供开发默认值和发行下限，构建保持标签源码不变。CI 在发布前复查候选的连接器版本，期间上游更新则要求重新打包。两个应用使用同一版本、构建号与 SHA-256 发布记录；Palboo 在签名前验签并内置，安装应用本身不启动或安装连接器。

- [workbench-menu.swift](workbench-menu.swift) 接管运行中 App 的状态栏按钮。点击时读取当前实例的菜单状态，按修订和运行实例提交位置、预设与显隐选择。Dock 重新唤起时检查点击前的前台进程，排除先收到激活事件的启动器。侧栏和浮层判断 ChatGPT，桌面模式判断独立窗口。多个 ChatGPT 进程同时运行时按开发会话目录、监督进程、可执行路径及启动时间核对目标。设置留在当前 ChatGPT，退出只请求绑定的后台。启停提示按原偏好独立显示。完整 App 的 `PalbooWorkbenchMenuVersion` 供开发安装检查。
