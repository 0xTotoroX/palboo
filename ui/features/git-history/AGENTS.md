# ui/features/git-history/ — 竖向 Git 历史图

> L2 | 父级：[ui/features/AGENTS.md](../AGENTS.md)

- `feature.tsx` 将固定窗格的 `/features` 读取接入同一视图。普通 `{op:"read",id:"git-history",owner}` 只读身份和外观，ready 携带宿主 `gitChatTarget()` 确认的本机 `chatIdentity`，noChat 为 null，unavailable 缺省。列表在同一请求的 `data` 内平铺 `hostId/threadId/limit`，文件或比较平铺相同身份与 `op/commit` 或 `op/base/other`。首次及切聊天读 50 条，分页按 50 累加至 500。返回使用原 Git 业务快照。
- `view.js` 导出纯 DOM 入口 `mountGitHistory(container, snapshot, options?)`。也支持 `mountGitHistory(container, options?)` 先显示加载态。所有节点由 `container.ownerDocument` 创建，样式与事件属于新增的 Shadow DOM，容器可为元素或 ShadowRoot。文件返回、目标标签显示及工作台重排可按不同顺序到达。每个实例监听自身节点的重接事件并恢复内层位置，同文档热重载可复用已登记的元素。滚动范围不足时随内容回读或视口变更重试，销毁时移除监听和观察。
- `graph.js` 导出 `layoutGitHistory(commits, head)`。按提交 ID 和直接父边排列轨道，第一父边留在原轨，合并与共同祖先在真实节点连接。主轨两侧没有在途支线时可独立排列前后两段，仅在交叉更少时翻转该段侧轨顺序。当前 HEAD 的主轨占位只参与布局。图中只绘制已加载提交之间的父边。
- `content.js` 根据仓库、工作树和引用生成节点、图线、工作树目录、提交详情、文件变更与双向独有提交列表。英文优先复用共享词表，仅在本模块保存 Git 专用译文。提交、作者、路径和引用名均显示原文。首页每行最多显示一个引用，HEAD 行省略顶部已显示的分支和工作树。提交详情保留全部引用。
- `styles.js` 提供可直接注入影子根的 CSS 文本，继承工作台颜色和字体。仓库与分支固定在列表外。提交标题按同一列对齐，中性细线连接真实父边。连线在节点圆内裁空，空心节点透出行背景，当前 HEAD 使用主题强调色。正文独立滚动，极多并行轨道时可横向滚动。详情按像素交接，分栏变窄触发文件行换行时保留已恢复的位置。

固定窗格复用承载的可见刷新时钟。可见时持续核对身份，按单调时钟计算，距上次列表读取完成约 15 秒才重新查 Git，系统日期调整不改变间隔。初始隐藏时只为位置交接按需确认身份，隐藏或贴边收起时撤销在途查询，重新显示先确认聊天并立即检查列表，等本次读取完成再显示列表加载错误。自动检查保留当前详情及阅读位置，手动刷新同时重读已打开的文件或比较。

`options` 可含 `locale`（`zh-CN` / `en`，缺省取承载文档语言，文档未设则中文）、`onRefresh(signal)`、`onLoadMore(signal)`、`onFiles(commit, signal)`、`onCompare(base, other, signal)` 和 `onBusyChange(busy)`。列表回调可返回累计快照，也可沿用原入口由调用方推送更新。等待期间暂停重复读取，首次失败在原内容区反馈。同一目标刷新失败时保留已读列表、文件与比较内容；分页失败在加载按钮旁反馈，刷新失败在正文上方反馈，复用原控件重试。

宿主通过 `onPageChange(list|detail|compare)` 同步共享标题栏，通过实例的 `back()`、`refresh()` 处理返回与刷新。`refresh(false)` 只检查列表，按需接续中断的详情读取。`cancelReads()` 撤销在途请求，保留已显示内容。详情和对比均占用独立二级页，返回恢复列表或工作树目录的位置与入口焦点。

`captureReading()` 抓取列表锚点、目录开合、二级页选择与各自的内层滚动位置。固定窗格随现有 `Reading.git` 在内存中交接，附上本机聊天 ID 与已读条数。主动打开、返回、切换目录及分页后，`onReadingChange()` 触发当前 owner 的去重保存。滚动沿用承载的定期捕获。接收端按聊天和工作树指纹核对，按提交 ID 或对方工作树指纹找回入口，从当前快照重读文件或比较。交接数据仅含标识、数值与开关，不携带路径、提交正文和文件内容。切换聊天丢弃旧位置。

实例提供 `update(snapshot, options?)`、`setLocale(locale)` 和 `destroy()`。更新接收累计的完整快照，第二个参数只覆盖传入的选项。当前工作树刷新保留仍存在的详情、阅读锚点和键盘焦点。更换聊天时固定窗格销毁旧视图，即使两段聊天共用仓库也会回到列表。销毁撤销列表和详情读取，只移除本次挂载。标题栏的刷新、返回及 Esc 复用视图内的导航。

支持 `ready`、`empty`、`notRepository`、`unavailable`、`noChat`、`disconnected`、`transitioning` 和 `loading`（或 `null`）。非就绪状态无需数组。就绪快照读取 `root/branch/head/worktrees/branches/commits/hasMore`；时间戳为 Unix 秒。`limitReached: true` 时显示最近提交数，停止分页。提交行可用 Tab、上下键或 Home/End 定位，Enter/空格打开，Esc 或返回箭头回到提交列表。

工作树多于一棵时，点击顶部仓库与分支展开目录。目录使用快照的完整 `worktrees`，每项按工作树名及分支／游离 HEAD 展示；短名称按需增加末端路径以消除重名，完整路径保留在提示中。`worktrees[].ahead/behind` 是该工作树相对当前聊天工作树的整数提交数，无读数时显示未知，相同 HEAD 单列标记。从目录可定位已加载的提交。不同 HEAD 的工作树可进入比较，即使不在当前页也可读取双向独有提交。按 Esc 先收起目录。当前工作树刷新和切换语言保留展开状态。

[PROTOCOL]: 变更时更新此头部，然后检查 AGENTS.md
