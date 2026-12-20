# ui/surfaces/ — 承载界面

> L2 | 父级：[AGENTS.md](../../AGENTS.md)

侧栏、页面浮层、桌面窗口共用唯一主界面；贴边窗口可独立共存。功能内容由 ui/features 提供，容器只管理挂载、布局、主题、窗口交接与动作反馈，不直接修改任务或模型业务数据。

- `main.ts`：带认证的通用窗口入口，根据 surface 路由桌面或贴边，预加载时先接收入口凭据，通知原生窗口等待 main-await 核实归属和快照。只接收当前页面的一次核准，旧程序仍可由网页自行等待。仅本机页面将委派面板的 setup-plugin 转给现有认证安装接口。
- [workspace/AGENTS.md](workspace/AGENTS.md)：公共头部、标签、分栏、比例、临时放大、阅读与草稿交接。
- [embedded/AGENTS.md](embedded/AGENTS.md)：Codex 内侧栏占位、页面浮层曲面收放和调宽，保留原胶囊兼容实现。
- [desktop/AGENTS.md](desktop/AGENTS.md)：独立桌面窗口与原生尺寸、置顶、往返适配。
- [edge/AGENTS.md](edge/AGENTS.md)：贴边图标导航、悬停收放与原生首帧/轮廓适配；业务或编辑保护解除后复用状态轮询恢复延迟收起，进入和退出取消。
- [theme/AGENTS.md](theme/AGENTS.md)：各形式主题语义色、材质和内嵌 SVG 液态。

ui/codex/runtime/lifecycle.js 仍是浏览器注入的集成入口。Rust src/features.rs 管理功能 owner 和业务分发，src/surfaces.rs 管理承载配置及窗口生命周期。原生操作只在各形式适配层实现，功能视图不决定窗口位置。

带 legacy 名称的模块仅接续尚可到达的旧配置、窗口租约与 CLI 入口。它们复用当前功能内容；退出条件见 workspace 与 desktop 地图。

[PROTOCOL]: 结构、职责或接口变化时更新本文；父级描述受影响时同步父级地图。

贴边标签的顺序和最后选中项独立保存到 surfaces.json，不使用主界面布局或业务优先级；主界面原布局不变。贴边可见内容边界提供给任务详情定位与尺寸测量。

侧栏、页面浮层和桌面窗口的纵向功能栏可随分隔线拖动或单击选中图标收成标题栏，再次单击展开，允许全部折叠；workspace 展平冗余纵向嵌套并保留原节点阅读，collapsed 按承载布局保存。贴边及旧双面板不变。

各承载入口从只读 appearance.language 同步共享语言，并更新自身 lang/可访问名称；不改宿主页面语言。共同头部、标签和布局使用共享名称目录，不因切换语言重建功能节点。桌面旧 boot 保持经典脚本，借用既有工作台只读 translate 接口。

各承载按实际或交接目标消费 surfaceTypography 有效偏好；侧栏/浮层外壳、桌面与贴边头部、功能正文共享对应字体。贴边头部使用独立 edgeTypographyPreferences，不跟随主窗口目标；旧独立看板入口采用 desktop 字体。改变字体不移动功能或清空阅读/草稿。

main 入口把同源认证 HostFontSource 传给桌面和贴边容器。各文档按对应有效字体族加载本机宿主字形，FontFace 对同文档内的功能 Shadow DOM 生效；不另改功能布局或偏好。
