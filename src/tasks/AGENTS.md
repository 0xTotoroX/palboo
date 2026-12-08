# tasks/ — 本地任务看板与提醒事项同步

> L2 | 父级：[AGENTS.md](../AGENTS.md)

看板和同步分别启停，与模型快切、Codex 会话和模型请求无业务依赖。支持默认列表或全部实际列表，同步 title/notes/completed；保留远端列表身份并尊重只读属性。默认列表承接未指定列表的新建事项；column 和 archived 属于本地，旧 due/priority 保留但不再同步。tasks.json 原子保存本地 UUID、字段、上次同步快照、冲突和在途意图。归档和 remove 仅影响本地。remove 保存远端身份以防再导入；deleteBoth 要求当前修订、原条目快照和 Apple 删除回执。远端消失时核对 Apple 的删除标记，有未同步的修改、冲突或身份不明时保留恢复记录。重复任务保留规则，共享字段只读，可本地归档。

- [apple_lists.rs](apple_lists.rs)、[hierarchy.rs](hierarchy.rs)：通过独立项目 Reminders Connector（基础同步 build 6 起）验证权限、读写、回读以及获取群组、分区和顺序。全部列表按原账户投影含空群组的目录和列表的原生群组 ID；读取失败保留上次目录与归属；缓存不参与备份。兼容性检查使用实际运行构建号，升级提示使用正式版本号；首次授权或显式升级优先打开经签名核验的最新本机或包内连接器。停止 Palboo 或停用同步只影响 Palboo 的请求。
- [cleanup.rs](cleanup.rs) 通过连接器 build 10 核实 Apple 删除标记。启用真实空分区清理后，两次新鲜层级均为空才请求删除；连接器再次检查成员（含已完成及子事项）和原列表。空列表及群组清理共用开关，按完整快照观察连续五分钟为空，连接中断重新计时。列表使用 build 11 的目录删除回执，保护默认列表和待写任务。另行开启 `pruneCompletedLists` 并检测到 build 15 时，只计未完成事项，原生写前重验已完成事项身份与状态，确认列表消失后按原事项身份同步移除本地完成记录。群组使用 build 14 的实时原生空群组标识和删除回执，连接器写前核对列表及子群组，回执确认后刷新本地目录。
- [catalog.rs](catalog.rs) 按同步范围与原名称校验目录编辑，创建使用稳定请求编号。清单开放新建列表、列表改名及群组改名。设置和 CLI 另支持新建 iCloud 群组与删除空群组（全部列表、同账户可写参考列表、连接器 build 16）。群组改名仍支持 build 12。写入后回读 Apple 目录，忽略编辑前发出的迟到层级结果。
- [goal.rs](goal.rs) 按 UUID 只读核对本机 Codex 的目标身份与状态。`palboo config progress-goal` 返回当前聊天的目标编号和状态。
- [progress.rs](progress.rs) 按 Codex 目标 UUID 和来源聊天维护活动目标、模块、转向和下一步指引。CLI 与项目面板复用同一本机线程归属解析，优先显式项目 ID，其次是线程元数据的规范目录，支持非 Git 目录。磁盘只保存不透明 `projectKey`，查不到项目时暂存来源线程哈希；后续同一聊天确定项目可补齐，已知项目在该 run 内固定。
- [progress_store.rs](progress_store.rs) 独立锁和原子写入保护 `progress.json`。文件沿用 schema 1，`runs` 保存活动内容，`removedRuns` 保存以往已移除的 UUID；`finishedRuns` 只保存结束 UUID 对应的来源哈希，收尾、冷启动兼容升级和备份恢复均清除已完成／归档正文。新上报须与当前活动 Codex 目标一致。暂停保留同一条记录，清除、替换或完成目标后在项目读回时删除该目标已核对的进度正文，旧的无目标关联记录保留且不投影。成功的 `finish` 和同来源重试返回 `{id,revision,completed:true,modules:[]}`，迟到普通上报被拒绝。结束后的 `status` 只有编号、完成标记和空模块。
- 项目面板由后台验证聊天后调用 `project_state` 与 `project_command`，两者按同一组项目键和旧来源哈希过滤。调整使用 `{action:"set-guidance",revision,runId,moduleId,guidance,deferred}`，成功返回当前项目的 `{revision,runs}`，旧修订和越界写入均拒绝。CLI 直接请求 `/api/progress/command`，支持 `probe`、`report`、`status`，插件通过 `--local-only --active-only` 确认 CLI 版本。在线时探针返回 `{localProgress:true,activeOnly:true,goalOnly:true}`，带 `--active-only` 的 CLI 要求后台明确声明两项能力后才发业务请求。
- [progress_migration.rs](progress_migration.rs) 在独占数据目录锁下先保存活动进度及结束标识，再移出旧清单根任务并提升普通子事项。Apple 摘要的本机 ID、限定列表的外部 ID、创建标记及在途基线用于普通同步的读取隔离。备份投影与恢复复用这些身份处理，在内存副本清除旧格式根记录中的历史正文。
- [model.rs](model.rs)：纯任务结构、派生目录缓存 `appleCatalogAccounts`（旧文件缺省为空）、3级大纲 `parentId`（`Fields` 可选父任务 ID，默认 `None`）、`Store.collapsedColumns`/`collapsedTasks` 折叠状态、删除记录的远端身份（不保存正文，旧文件默认空）、可改名的稳定分组 ID（旧文件缺省三组）、BoardViewMode（merged/expanded，旧文件缺省merged）及TaskDisplayMode（board/list，旧文件缺省board）、单列表绑定、日期校验及三个共享字段合并/写入意图判断；远端身份仅使用唯一 ID/外部 ID/本工具创建标记，Reminders 同步忽略 `column` 与 `parentId`。
- [mod.rs](mod.rs)：schema 1→2 自动暂停、原文件恢复副本、任务与在途创建身份保留、旧删除意图停止；任务存储、view命令按同一revision局部保存displayMode/viewMode而不修改任务/模块/同步，非法选择或旧修订不落盘，分组新增/改名/删除（`deleteColumn` 禁止删 `todo`/`done` 或清空活动列，任务迁回默认列并清理折叠状态）、折叠开关（`collapse`）、3级大纲层级校验与子任务列联动（父任务移列联动子任务、删除/归档父任务时提升直接子任务为一级任务）、修订保护、模块与窗口生命周期、持久化待同步变更、15 秒完整核对及冲突恢复；同步启动和重新开启先读后写。
- [window.rs](window.rs)：可调整大小的独立 Tao/Wry 窗口、单实例唤起与租约退出；关闭窗口不改变同步或模型快切开关。
- [tests.rs](tests.rs)：合成数据的字段合并、身份变化、3级大纲校验/子树移列/父任务移除提升、`deleteColumn`/`collapse`、单列表迁移、归档不删远端、本地阶段与 `parentId` 不参与同步、日期、存储损坏及重启恢复回归；不访问 EventKit。

连接器写前回读并核对系统身份，EventKit 的跨设备写入仍存在竞争窗口。创建结果不明时保留意图并对账。窗口大小与卡片排序仅保留本地；窗口尺寸不推进业务修订。删除和异常处理同时核对任务原快照，防止最新修订掩盖同一任务的外部修改。旧三列表任务需先在 Apple 移入唯一目标，再显式绑定；首次绑定允许保留待核对创建。失效单列表只可暂停后在原账户修复；重新启用先对账。写入只修改标题、备注和完成状态；创建选择目标列表。

提醒事项授权由独立连接器持有。升级后按设置页提示打开连接器，保留原绑定、事项身份和在途意图。新任务使用 palboo://task/ 标记；读取、写前查重和在途恢复同时接受旧 codexbuddy://task/ 标记，保留已有标记原文。

[PROTOCOL]: 结构或契约变化时同步本文与父级地图。

view_command 是宿主内嵌看板的任务操作白名单，包含 `deleteColumn` 与 `collapse`，拒绝权限、列表映射、模块及原生窗口管理；board_enabled 只投影开关。工作台补登记看板时通过 board_for_restore 同时检查开关和旧窗口；任务锁忙则下次监督时重试。视图位置不会更改同步开关。

close_window 只回收旧独立看板窗口，由新功能 ready 调用；任务存储、同步工作线程与开关保持独立。

提醒事项显示名使用 Palboo；创建默认列表时大小写兼容已有 PALBOO，保留原列表名和身份，同名多份仍拒绝自动选择。
