# config_cli/ — Agent 配置命令

`plugin` 命令与 `config` 同样跟随活动开发实例。`agent-delegation` 读取本机插件版本、启用与委派状态，通过后台按修订保存独立委派开关。`codex-update-plan` 通过 `/api/codex/update-plan` 查询及保存 `enabled`，与设置页共用全局指令校验。`cross-agent-memory` 通过 `/api/codex/cross-agent-memory` 读写规则开关 `enabled`，只读 `available` 表示本机有可用的 Palboo 插件记忆功能或旧独立技能。

appearance.lifecyclePreview 支持提示偏好局部补丁，沿用 appearance 修订，供原生启停和设置演示共用；保存本身不执行应用启停。
> L2 | 父级：[src/AGENTS.md](../AGENTS.md)

- `../config_cli.rs`：仅向支持原生桌面的开发后台转交配置命令；命令路由、局部补丁展开、并发保护、确认和脱敏输出；显式 expectedLayout 按后台布局类型核对，兼容客户端的整数量值与缺省折叠状态；业务验证由原后台执行。
- `actions.rs`：离线列出设置页和命令。连接、分功能模型测试、运行模式和更新沿用现有服务。模式和更新由命令行接收一次性交接并等到终态，不输出进度地址。开发来源复核监督进程及数据目录后使用本机认证接口。
- `schema.rs`：离线配置域、字段/操作白名单、嵌套结构、枚举与实例；优先从后端序列化类型提取字段。model-control 的 patch.showPersistent 控制快切和开发版拨盘的持续入口。
- `ipc.rs`：发布实例专用配置套接字并读取私有运行记录；新 CLI 走同用户 Unix 套接字，旧后台沿用 TCP，认证与设置页共用。
- `transfer.rs`：只读目录查询、最多 8 MB 的原样术语文件上传、个人术语 JSON/Markdown 导出；输出文件不覆盖，CLI 不调用聊天 Agent。

不创建第二套设置服务，不修改外部环境。新设置同时核对 schema 和隔离 `tests/config-cli.mjs`；字号、材质、贴边标签局部修改保留同组字段，数组/字典/布局树整体替换。术语 schema 说明 semantic 允许面板点击分析、autoExpand 控制该次分析的联网补词；术语写入按操作采用词库或偏好修订，删除/重置需确认。

[PROTOCOL]: 变更时更新此头部，然后检查 AGENTS.md

settings schema 包含 quickPromptsEnabled 与 quickPromptClickMode；常用语列表、开关、模式沿原设置修订保存。codexModel 空字符串跟随来源会话，固定 ID 须来自 config catalog models。

appearance schema 的 settingsStyle（chatgpt/palboo）仅保留旧配置兼容，设置页统一采用宿主配色。settingsTheme（codex/light/dark）独立控制明暗。

settingsAccent.source（chatgpt/palboo/custom）与 color（#RRGGBB）仅作旧配置兼容，当前界面不消费；主按钮、开关与选中状态取宿主强调色。

appearance.startup 的 mode（restore/closed/open）与 location（inside/outside）支持局部更新并保留另一字段；仅下次启动应用，保存不搬动当前窗口。

layout 暴露 main-preset-save/apply/update/rename/delete；读取返回 layoutPresets/layoutPresetsRevision，操作携带 expectedRevision，保存/应用同时核对 expectedLayout 与 placement。visible 描述完整布局中的显示组合；预设 id 来自读取结果，move.id 才是功能目录。覆盖和删除需 --confirm，dry-run 不写入，与界面共享同一后台。

Git 面板默认未固定。`config schema layout` 的 move.id 复用 features::IDS，通过 `move` 为 `git-history` 指定 placement 即可固定面板。`config set layout` 的 `unpin` 仅用于 Git，按 get layout 中当前条目的 owner 校验，省略时 CLI 自动补入。取消固定保留布局及命名预设。

layout.scope=all/sidebar/overlay/desktop 是共享预设的推荐标签；save 未传时新建默认 all、覆盖保留旧值，update 支持 name/scope 局部保存。应用允许跨标签，只写当前形式布局；schema 同时暴露枚举、操作字段和示例，config-cli 集成验证旧命令、标记更新、非法标记和覆盖保留。

任务 `relocate` 复用清单移动接口，自动附上原任务和修订，支持父项、目标列表、分区、本地分类和同级落点。任务配置同步支持 `{"op":"view","viewMode":"merged|expanded"}`、`deleteColumn`（需 `--confirm`）、`collapse`（`target: "column" | "task"`）以及 `create`/`update` 局部 `fields.parentId`，复用任务修订与预期任务快照保护。

web-library 支持多个文件夹授权、网站增删/排序及开关，与设置共用 expectedRevision；folders 为完整列表，旧 vault/attachments 仍控制首个目录。catalog vaults 仅读 Obsidian 登记路径；open-website folder:<id> 独立打开文件夹，obsidian 保留首个目录别名。改变目录授权/文件夹列表及删除网站需 --confirm，schema 离线可查，移除入口不删除文件。

`config set settings --json '{"chatArchiveEnabled":false}'` 关闭归档并撤销旧预览。缺少该字段的配置默认开启。改为 true 后需重新预览并显式确认。

同一命令可分别设置 `sideChatHandoffEnabled` 和 `sideChatIndependentEnabled`。两者默认开启，关闭只阻止相应新操作。

`config archive-local-chats` 通过 `--list` 发现本地 CLI 和项目 ID，不替换现有预览。查询和预览可加 `--cloud` 选择 Codex 云端 Agent，也可用 `--chatgpt` 选择普通 ChatGPT 对话、`--chatgpt-work` 选择 Work 对话，两者均支持项目、日期、保留最近条数和置顶。`--all` 合并上述四个范围，各自清点、保留项目最近聊天及置顶，共用一次确认；项目和 CLI 标识限于单来源。确认沿用预览来源。projectless 包含归属不明的会话；unresolvedProjects 是该组的子计数。可叠加 `--cli`、`--project`、`--from` / `--through` / `--date-field` 或 `--inactive-days`，以及 `--keep-recent` 与 `--protect`（组合保护）或 `--keep-pinned`（单独保留置顶）。`--sessions` 为只读预览附上候选会话资料。`--confirm <preview-id>` 执行已绑定的范围。保护模式逐条复核、失败停止并报告实际归档和必留状态。

在线配置命令按保存的运行模式选择正式数据目录或经监督进程核验的活动 worktree；App 包内的默认 config 入口在参数解析前识别活动开发 CLI 的固定路径和进程身份。显式 `--data-dir` 或 `PALBOO_HOME` 优先。开发会话缺失或交接不一致时报告错误。schema 和 pages 可离线查询。reminders 提供状态、列表、授权和按账户创建列表，授权和创建均需确认。已声明套接字的请求失败时不切换传输重放。

`config workbench state` 读取运行中的工作台位置、显隐状态、预设和选项。用 `show`、`hide`、`placement <id>`、`builtin <id>` 或 `custom <id>` 操作。选择时默认读取当前修订，可显式提供 `--expected-revision` 拒绝过时选择。

`config set settings` 通过三个功能各自的模型键独立保存。固定 ID 来自 `config catalog models`，空字符串跟随当前 Codex 会话。`codexModel` 保留为下一步建议的旧键。
