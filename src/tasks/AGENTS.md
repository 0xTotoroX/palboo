# tasks/ — 本地任务看板与提醒事项同步

> L2 | 父级：[AGENTS.md](../AGENTS.md)

看板和同步分别启停，与模型快切、Codex 会话和模型请求无业务依赖。支持默认列表或全部实际列表，同步 title/notes/completed；保留远端列表身份并尊重只读属性。默认列表承接未指定列表的新建事项；column 和 archived 属于本地，旧 due/priority 保留但不再同步。tasks.json 原子保存本地 UUID、字段、上次同步快照、冲突和在途意图。归档和删除只影响本地，不提供双端删除；remove 移除任务并持久保存远端身份，后续同步不再导入，删除在途任务需先完成核对。远端消失保留恢复记录，身份不明、读取失败与授权撤销不推断删除。重复任务保留规则，共享字段只读，可本地归档。

- [apple_lists.rs](apple_lists.rs)、[hierarchy.rs](hierarchy.rs)：EventKit 提供可读列表与事项身份。已有本机提醒事项连接器补充群组、分区与顺序，连接失效时保留上次的归属。缓存不参与备份。
- [progress.rs](progress.rs) 按 run UUID 和来源聊天维护活动目标、模块、转向和下一步指引。CLI 与项目面板复用同一本机线程归属解析，优先显式项目 ID，其次是线程元数据的规范目录，支持非 Git 目录。磁盘只保存不透明 `projectKey`，查不到项目时暂存来源线程哈希；后续同一聊天确定项目可补齐，已知项目在该 run 内固定。
- [progress_store.rs](progress_store.rs) 独立锁和原子写入保护 `progress.json`。文件沿用 schema 1，`runs` 保存活动内容，`removedRuns` 保存以往已移除的 UUID；`finishedRuns` 只保存结束 UUID 对应的来源哈希，收尾、冷启动兼容升级和备份恢复均清除已完成／归档正文。成功的 `finish` 和同来源重试返回 `{id,revision,completed:true,modules:[]}`，迟到普通上报被拒绝。结束后的 `status` 只有编号、完成标记和空模块。
- 项目面板由后台验证聊天后调用 `project_state` 与 `project_command`，两者按同一组项目键和旧来源哈希过滤。调整使用 `{action:"set-guidance",revision,runId,moduleId,guidance,deferred}`，成功返回当前项目的 `{revision,runs}`，旧修订和越界写入均拒绝。CLI 直接请求 `/api/progress/command`，支持 `probe`、`report`、`status`，插件通过 `--local-only --active-only` 确认 CLI 版本。在线时探针返回 `{localProgress:true,activeOnly:true}`，带 `--active-only` 的 CLI 要求后台明确声明两项能力后才发业务请求。
- [progress_migration.rs](progress_migration.rs) 在独占数据目录锁下先保存活动进度及结束标识，再移出旧清单根任务并提升普通子事项。Apple 摘要的本机 ID、限定列表的外部 ID、创建标记及在途基线用于普通同步的读取隔离。备份投影与恢复复用这些身份处理，在内存副本清除旧格式根记录中的历史正文。
- [model.rs](model.rs)：纯任务结构、3级大纲 `parentId`（`Fields` 可选父任务 ID，默认 `None`）、`Store.collapsedColumns`/`collapsedTasks` 折叠状态、删除记录的远端身份（不保存正文，旧文件默认空）、可改名的稳定分组 ID（旧文件缺省三组）、BoardViewMode（merged/expanded，旧文件缺省merged）及TaskDisplayMode（board/list，旧文件缺省board）、单列表绑定、日期校验及三个共享字段合并/写入意图判断；远端身份仅使用唯一 ID/外部 ID/本工具创建标记，Reminders 同步忽略 `column` 与 `parentId`。
- [mod.rs](mod.rs)：schema 1→2 自动暂停、原文件恢复副本、任务与在途创建身份保留、旧删除意图停止；任务存储、view命令按同一revision局部保存displayMode/viewMode而不修改任务/模块/同步，非法选择或旧修订不落盘，分组新增/改名/删除（`deleteColumn` 禁止删 `todo`/`done` 或清空活动列，任务迁回默认列并清理折叠状态）、折叠开关（`collapse`）、3级大纲层级校验与子任务列联动（父任务移列联动子任务、删除/归档父任务时提升直接子任务为一级任务）、修订保护、模块与窗口生命周期、持久化待同步变更、15 秒完整核对及冲突恢复；同步启动和重新开启先读后写。
- [native.rs](native.rs)：辅助 App 的单进程 EventKit 执行上下文、显式授权、选定列表读取、原对象局部更新及写前核对；通过公共 API 保留未编辑字段，不跨线程传递原生对象。
- [bridge.rs](bridge.rs)：以 LaunchServices 启动固定身份的私有辅助 App，以原生源码、依赖及构建输入和应用身份校验缓存，使用程序副本、用途声明、本地签名和 0600 文件通信；开发身份按工作目录隔离，正式身份固定；仅主动启用时创建辅助应用。
- [window.rs](window.rs)：可调整大小的独立 Tao/Wry 窗口、单实例唤起与租约退出；关闭窗口不改变同步或模型快切开关。
- [tests.rs](tests.rs)：合成数据的字段合并、身份变化、3级大纲校验/子树移列/父任务移除提升、`deleteColumn`/`collapse`、单列表迁移、归档不删远端、本地阶段与 `parentId` 不参与同步、日期、存储损坏及重启恢复回归；不访问 EventKit。

EventKit 没有跨设备 compare-and-swap：写前回读缩小竞争窗口，但不能承诺系统级事务隔离。创建结果不明时保留意图并对账，不自动重试产生副本。辅助 App 使用本地签名，正式签名、公证及跨版本 TCC 行为需要分发验收。窗口大小与卡片排序仅保留本地；窗口尺寸不推进业务修订。删除和异常处理同时核对任务原快照，防止最新修订掩盖同一任务的外部修改。旧三列表任务需先在 Apple 移入唯一目标，再显式绑定；绑定不搬移、不解绑远端身份、不复制缺失任务，首次绑定允许保留待核对创建。失效单列表只可暂停后在原账户修复；重新启用先对账。原生更新只写共享三字段，只有创建设置目标列表，不写日期/优先级。

Palboo 更名保留提醒事项权限持有者的 bundle ID；显示名和可执行文件使用新名，本地重签名的权限连续性仍需单独验收。新任务使用 palboo://task/ 标记；读取、写前查重和在途恢复同时接受旧 codexbuddy://task/ 标记，保留已有标记原文，不批量改写远端任务。

[PROTOCOL]: 结构或契约变化时同步本文与父级地图。

view_command 是宿主内嵌看板的任务操作白名单，包含 `deleteColumn` 与 `collapse`，拒绝权限、列表映射、模块及原生窗口管理；board_enabled 只投影开关。工作台补登记看板时通过 board_for_restore 同时检查开关和旧窗口；任务锁忙则下次监督时重试。视图位置不会更改同步开关。

close_window 只回收旧独立看板窗口，由新功能 ready 调用；任务存储、同步工作线程与开关保持独立。

提醒事项显示名使用 Palboo；创建默认列表时大小写兼容已有 PALBOO，保留原列表名和身份，同名多份仍拒绝自动选择。
