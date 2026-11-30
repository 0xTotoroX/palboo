# ui/surfaces/desktop/legacy/ — 旧窗口协议适配

> L2 | 父级：[AGENTS.md](../AGENTS.md)

index → boot → 共享胶囊；通过 HTTP/IPC 连接本机服务和 Wry。业务操作由宿主重新校验；明暗与语义色通过共享 presentation 从宿主投影同步；backdrop IPC 将主题传到自有原生窗口，与内嵌一致。原生背景独立合成，样式覆盖按顺序置于共享 CSS 之后。

boot 先 ready，再请求原生 show；AppKit 在来源位置已可见时调用 presented，确认交接并继续提起。dock 先读取 panel/anchor、等待原生返回，再附带移动前的临时阅读位置和偏好恢复宿主，确认后才发 close；失败回到原位置。moving/docking 抑制中间尺寸与位置保存，return/cancel-return 支持中途取消。几何观察仅响应 root/popover/glass 的变化，以微任务合并同批通知；正文局部变化不触发背景测量。native.css 取消网页表面的材质渐变，让前景与原生背景同时切换；旧窗口置顶继续右对齐，共享桌面窗口改用 workspace/window-menu，桌面操作/拖动区域使用箭头，输入和缩放仍用原光标。

成员清单：

- [index.html](index.html)：Rust 内嵌的透明系统窗口页面与连接提示容器。
- [boot.js](boot.js)：启动凭据、窗口租约、投影及 Web 偏好更新和原生背景通知（material 决定渲染路线，liquidVariant 决定原生液态分支）；几何消息携带视口尺寸以拒绝过期更新，窗口始终展开，使用 liquidVariant 选择 Regular/Clear；外观/可见性变更即时发布，只有动画几何采样依赖帧；主题随背景消息设置自有窗口外观，不控制系统明暗。
- [transport.js](transport.js)：强制展开的偏好/尺寸投影（保留分功能字号；工作台保留双面板且高度至少 440，停靠宽度与停靠/浮窗排列、双轴比例独立保存）、受限远端命令与尺寸/拖动通信；已有草稿由宿主直接追加、不弹确认且不发送；原生 resize 未完成时保留最新尺寸，调用方等待尺寸同步。
- [native.css](native.css)：原生材质覆盖与确认弹窗（颜色跟随宿主）；不另设胶囊布局；缩放手柄内缩到原生圆角可命中的区域。磨砂与液态均使用透明网页前景，玻璃效果交给系统；共享 materials.css 为弹出哑光与原生磨砂保留一层受窗口留白约束的圆角阴影，原生液态不叠加网页阴影。

原生外壳在 data-resizing 手势期间禁选文字；通用 main 窗口的指针捕获与清理由 desktop/resize.js 管理，隔离正文的同类规则位于 workspace/content.css。

boot 将位置、置顶及外观写入串行化，每个响应同步本地 revision；外观及携带 ui 的收回请求均携带 expectedRevision；收回使用动画前与偏好一起捕获的版本，冲突取消返回并恢复投影轮询，真正外部冲突不会静默覆盖或无限重试。所有弹出均显示工作台，仍保留出发时的布局偏好和 returnOpen。

[PROTOCOL]: 变更时更新本文，然后检查父级 AGENTS.md。

boot 的 taskRequest 仅提供 tasks/state 与 tasks/command 的自有认证 HTTP，使桌面任务操作不依赖宿主聊天连接；不向宿主注入 bearer。dock 可携带 expand 意图，显式选择返回位置时展开，旧双击仍恢复出发状态；transport 同步活动 feature。

boot与共用窗口控件同步临时放大状态；放大及几何交接不保存位置/尺寸，收回时沿用放大前普通尺寸。

原生动画结束及收回请求结束时刷新窗口控件可用状态，避免进入动画时的禁用状态滞留；收回移动中再次操作可取消，宿主开始确认后等待结果；取消和失败恢复同样重新计算 moving/docking。

transport 的完整偏好投影包含 sidebarNewChat/sidebarDots；窗口往返保持这两个 Web 设置，不因旧窗口整份 Ui 回传而清除。

boot 将 panel/state 的 scopeAllowed 经 scope-visible IPC 同步原生窗口；新聊天/Dots 范围切换只临时隐藏，保留租约、草稿与窗口开合偏好。

boot 提供可选 hostFonts.list/read，凭据留在本地闭包，仅访问认证字体目录和固定 ID 文件；二进制检查类型及大小，配合取消信号。共享 panel-appearance 按 desktop 快照加载，字体不随业务命令转发给宿主。
