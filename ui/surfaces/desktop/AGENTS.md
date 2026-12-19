# ui/surfaces/desktop/ — 桌面窗口

> L2 | 父级：[AGENTS.md](../AGENTS.md)

- `main.js` / `main.d.ts`：一个 main lease 对应一个共用工作台窗口；复用 workspace 头部和布局，适配原生左右下角缩放、置顶回读/保存及往返动效。收回期间再次操作可取消。全部来源交出草稿后通知原聊天核验，整组目标 ready 后提交 owner，失败恢复原位置。
- 整组交接状态由 workspace/handoff 提供统一交互锁和读屏反馈，不在每个功能内重复提示；桌面位移仍完全交给原生窗口，不叠加网页位移动画。
- `resize.js`：左右下角手势只接受主键，阻止默认拖选并捕获指针；缩放期间标记外壳及功能 Shadow DOM 禁选文字，松手、原生完成、取消、失焦和销毁清理；取消通知原生结束手势，正常正文选字不受影响。
- `legacy-board.tsx`：board.html 的任务专用入口，注入认证客户端并挂载同一个 Board；保留既有 CLI/旧窗口调用。
- [legacy/AGENTS.md](legacy/AGENTS.md)：旧 panel 租约的页面、HTTP/IPC 和原生外观适配。

原生窗口行为由 src/panel_window.rs 等既有窗口模块执行。兼容入口目前仍被旧配置、租约和 CLI 调用；仅在调用方迁至通用 main lease、旧租约失效且配置已可安全恢复后删除。兼容层不另做看板、大纲或下一步内容。

主工作台不因后台显示抢焦点，首次点击或拖动仍立即交给原生 WebView。

布局保存将 workspace 持有的 expectedLayout 交给后台，避免覆盖设置页刚保存的编排；失败后由共用布局模块重新接收远端布局，功能草稿不卸载。

[PROTOCOL]: 结构、职责或接口变化时更新本文；父级描述受影响时同步父级地图。

桌面工作台不显示胶囊眼睛；顶部左侧为 AppKit 原生红黄绿按钮，右上角三点菜单提供位置、预设、置顶和设置，点击区避开原生标题栏；标题栏、标签和按钮使用系统箭头，输入/缩放保留原光标，拖动行为不变。Alt+Enter 仍可收回。workspace/window-controls 读取 __buddyNativeChrome 后省略重复网页按钮；旧窗口运行时保留原控件。绿色按钮在当前桌面原生最大化/恢复，放大后仍可最小化，保持所选材质；最小化/放大/旧全屏不保存临时尺寸，恢复复用同一窗口和功能节点；Dock/应用切换身份由同一个 Palboo.app 提供，图标使用产品源图。

main 的公共标签/标题与 FeatureView 正文读取同一全局字体快照，原生窗口几何/交接不改动。

main 将 feature state 的 scopeAllowed 经 scope-visible IPC 投影给原生窗口，范围切换只临时隐藏/恢复，不销毁内容或改变手动隐藏偏好。

main 通过 workspace/window-menu 提供置顶与布局预设，传递 lease、预设修订和原布局；布局保存/窗口交接中暂禁菜单动作。菜单和命名输入区不触发原生拖动，关闭窗口清理菜单监听；管理动作通过原设置 URL 的 open=layout-presets 定位现有抽屉。

legacy-board 在两种设置模式下均使用 desktop 独立字体及共享字号计算，旧看板 CSS 通过 --board-font-size 接收同一基准，不改看板布局。

main 按 desktop 正文与菜单的有效字体族驱动 shared/host-fonts，沿用字体/字号偏好；轮询不重载不变的字形，失效租约、连续断线和页面退出清理。legacy-board 同样按解析后的 desktop 字体接入共享加载器，缺少新快照时字形和样式一起保留末次有效读数。

`main.js` 向服务报告交接与正在编辑布局的状态。隐藏时保留窗口租约，原生窗口直接等待、执行并确认显隐命令。隐藏时由原生换位通知唤醒页面读取，若存在在途读取则只追加一次刷新。交接仍按每个功能确认，跳过可见的入场和返回动画。
