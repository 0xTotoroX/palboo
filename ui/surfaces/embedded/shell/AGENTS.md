# ui/surfaces/embedded/shell/ — 胶囊外壳与交互

> L2 | 父级：[AGENTS.md](../AGENTS.md)

views 组合功能视图，settings-view 负责设置控件；几何、交互、外观和效果使用明确的下层依赖。需要重新渲染或刷新业务时发送 signals，由入口协调，不反向调用 views。

成员清单：

- [panel-appearance.js](panel-appearance.js)：三材质、liquidVariant（Regular/Clear）、字号与尺寸偏好；大纲/下一步支持独立内容字号，保留一位小数；旧偏移不随宿主字号变化回写截断；保存尺寸不截断浮窗大尺寸，最大尺寸仅约束内嵌渲染与拖拽；停靠主侧栏默认液态 Clear，独立前景聊天默认哑光，两类选择按宿主场景单独存于本地，不覆盖胶囊与原生窗口共享偏好，panelAppearance 只读导出宿主明暗及语义色；弹出明暗和颜色来自宿主投影；内嵌液态发出 appearance 事件，由 glass 模块接管背景，弹出磨砂映射 native-frosted，液态按能力映射 native-glass 或哑光。
- [install-styles.js](install-styles.js)：将共享变量、主题、功能及工作台样式装入同一个样式节点，开发时可原位替换。
- [styles/AGENTS.md](styles/AGENTS.md)：外壳布局、控件与动画；材质和业务内容分别在 theme 与 features。
- [effects.js](effects.js)：高光和视线跟踪；不读取业务正文。
- [geometry.js](geometry.js)：位置、内嵌收放、吸边、尺寸与滚动位置；页面浮层保持展开几何，由 overlay-motion（默认仅 transform/opacity；data-overlay-warp / __palbooOverlayWarp 才开位移滤镜，结束即卸） 管理完整表面曲面缩放，复用取消、超时与延后渲染生命周期，尺寸变化时结束当前形变；弹出强制保持展开，停靠开合通过 workbenchToggle 通知布局层，不改写位置偏好。
- [overlay-motion.js](overlay-motion.js)：完整实时浮层向左栏入口缩放，SVG 数学位移场复用原生前缘收窄曲线，不采集或复制内容；反向从当前进度接续并沿用起始锚点，入口缺失时短缩放淡出，取消移除滤镜及帧回调。
- [shell.js](shell.js)：表情派生、完成光效与视图过渡；不负责识别宿主。
- [interaction.js](interaction.js)：左栏图标与表情共用单/双击识别，左栏 Alt+Enter 受弹出能力约束；表情鼠标接管时清除旧键盘焦点，单击等待 100ms 收放、稳定外层识别双击窗口切换、Alt+Enter 提供键盘替代，记录首击前 open 并取消首击触发的收放后直接弹出，页面浮层从功能标题区域的空白处拖动，释放保存，取消恢复原位；固定对角 1:1 缩放、排序和快捷键；原生手势交给 desktop/legacy/transport；连续缩放仅更新几何，结束时保存尺寸；窗口交接缩放不保存中间尺寸。
- [settings-view.js](settings-view.js)：保留但不再提供可见入口的胶囊设置模板、外观/显示/生成/点击行为的显式选择器和内嵌与弹出“外观”框内液态旁中性色星星（空心 Regular、实心 Clear）等控件绑定；网络操作交给 codex/runtime/settings-sync。
- [views.js](views.js)：创建胶囊 DOM，同步独立功能的侧栏位置，读取当轮外壳尺寸后再更新功能内容；首次挂载沿用已收到的开合状态；建议和大纲内容委托 workspace/legacy-content，侧栏收起时清理编排监听，胶囊 DOM 保留但由嵌入样式停用显示，未知前景界面仅隐藏保留节点；展开时委托双面板渲染；表情提示单/双击及拖动，弹出眼睛单击不收起、双击收回；内嵌不提供宿主主题切换，弹出同样不提供主题控制。

展开后由 views 统一委托 workspace，不再显示旧的大号胶囊外壳；shell 提供唯一表情模板。嵌入入口使用左栏图标，紧凑胶囊只保留实现；左栏单击展开/双击弹出，展开表情在内嵌单击收起、双击弹出，桌面仅双击收回；展开态仅显示眼睛与设置齿轮，收放与窗口往返图标隐藏；键盘可用 Enter 收放、Alt+Enter 往返。geometry 在形变完成后刷新对应外壳。

[PROTOCOL]: 变更时更新本文，然后检查父级 AGENTS.md。

看板的 Shadow DOM 键盘由任务组件处理，外壳快捷键通过 composedPath 避让；仅看板开启时仍保留空闲表情入口。收起/销毁工作台必须卸载功能 root 与轮询。

views 复用唯一原壳和 geometry 动效，只由 embedded/features 替换内容；主界面提交到桌面后隐藏宿主根并释放 dock。currentAppearance 接收当前形式的材质覆盖，不改写历史本地偏好。interaction 保留原单击/双击识别，通过 composedPath 避让功能输入；展开外壳不重新打开已关闭功能。

独立眼睛单击、双击和右键分别按已保存动作执行，缺省为聊天内、窗口往返、设置。双击动作可执行时，聊天内单击从可信点击的输入时间起等满100ms，已在宿主排队的时间计入等待；打开设置或桌面仍从收到事件起等待完整500ms双击窗口；未支持或未确认弹出能力时，默认窗口双击不延迟单击，自定义聊天内/设置双击仍有效。第二击按下在 500ms 内、同一入口收到原生第二次点击时，延迟松手仍恢复首击前开合意愿，再执行双击动作；Alt+Enter 始终沿用原切换能力。菜单显式动作取消旧表情点击计时器。views 按共享页面范围临时隐藏宿主工作台，保留草稿和原开合意愿。

- `face-styles.js`：从原 layout/motion 提取的唯一表情形状、关键帧与减少动态效果样式，install-styles 与独立入口 Shadow DOM 共用，旧胶囊/工作台不另维护一份。effects.eyeOffset 导出原视线计算供入口复用。

顶部胶囊眼睛在侧栏和桌面工作台均隐藏，旧绑定节点保留兼容；旧桌面页面 Alt+Enter 可从现有非业务输入控件触发收回，不再要求焦点位于已隐藏的表情。独立眼睛入口的动态表情和菜单保持。

panel-appearance 将全局有效字体应用到旧工作台正文和标题变量；弹出兼容模式读 presentation 的 sharedTypography。旧 fontSizes/fontOffset 仅在没有新字体协议时回退。

panel-appearance 按 workbench/capsule/native 选择 sidebar/overlay/desktop 字体偏好；正文和头部字号保持同一缩放补偿，旧浮窗接收预先解析的 desktop 快照。

旧弹出模式的 panel-appearance 经 PopoutBridge.hostFonts 注册本机字体，正文和标题沿用同一有效字体链；仅 IS_POPOUT 启用，内嵌直接使用宿主文档已有字体。disposePopoutFonts 由 runtime 停用/销毁回收，重新启用可重新创建。
