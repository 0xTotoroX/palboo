# ui/features/git-history/ — 竖向 Git 历史图

> L2 | 父级：[ui/features/AGENTS.md](../AGENTS.md)

- `view.js` 导出纯 DOM 入口 `mountGitHistory(container, snapshot, options?)`。也支持 `mountGitHistory(container, options?)` 先显示加载态。所有节点由 `container.ownerDocument` 创建，样式与事件属于新增的 Shadow DOM，容器可为元素或 ShadowRoot。
- `graph.js` 导出 `layoutGitHistory(commits, head)`。按提交 ID 和直接父边排列轨道，第一父边留在原轨，合并与共同祖先在真实节点连接。页外父边为短虚线，当前 HEAD 的定位虚线只在该提交已加载时出现。
- `content.js` 根据仓库、工作树和引用生成节点、图线、工作树目录、提交详情、文件变更与双向独有提交列表。英文优先复用共享词表，仅在本模块保存 Git 专用译文。提交、作者、路径和引用名均显示原文。首页每行最多显示一个引用，HEAD 行省略顶部已显示的分支和工作树。提交详情保留全部引用。
- `styles.js` 提供可直接注入影子根的 CSS 文本，继承工作台颜色和字体。仓库与分支固定在列表外。提交标题按同一列对齐，中性细线连接真实父边，当前 HEAD 使用主题强调色。正文独立滚动，极多并行轨道时可横向滚动。

`options` 可含 `locale`（`zh-CN` / `en`，缺省取承载文档语言，文档未设则中文）、`onRefresh()`、`onLoadMore()`、`onFiles(commit, signal)` 和 `onCompare(base, other, signal)`。缺少回调时隐藏对应操作。回调可返回 Promise，等待期间暂停重复请求，失败后保留当前视图并允许重试。

宿主通过 `onPageChange(list|detail|compare)` 同步共享标题栏，通过实例的 `back()`、`refresh()` 处理返回与刷新。详情和对比均占用独立二级页，返回恢复列表位置与入口焦点。离开页面或切换聊天撤销待回读的请求。

实例提供 `update(snapshot, options?)` 和 `destroy()`。更新接收累计的完整快照，第二个参数只覆盖传入的选项。当前工作树刷新保留仍存在的详情、阅读锚点和键盘焦点；切换工作树重置。销毁只移除本次挂载。上层负责识别聊天、请求、更新语言和返回工作台。

支持 `ready`、`empty`、`notRepository`、`unavailable`、`noChat` 和 `loading`（或 `null`）。非就绪状态无需数组。就绪快照读取 `root/branch/head/worktrees/branches/commits/hasMore`；时间戳为 Unix 秒。`limitReached: true` 时显示最近提交数，停止分页。提交行可用 Tab、上下键或 Home/End 定位，Enter/空格打开，Esc 或“提交列表”返回。

工作树多于一棵时，点击顶部仓库与分支展开目录。目录使用快照的完整 `worktrees`，每项按工作树名及分支／游离 HEAD 展示；短名称按需增加末端路径以消除重名，完整路径保留在提示中。`worktrees[].ahead/behind` 是该工作树相对当前聊天工作树的整数提交数，无读数时显示未知，相同 HEAD 单列标记。从目录可定位已加载的提交。不同 HEAD 的工作树可进入比较，即使不在当前页也可读取双向独有提交。按 Esc 先收起目录。当前工作树刷新和切换语言保留展开状态。

[PROTOCOL]: 变更时更新此头部，然后检查 AGENTS.md
