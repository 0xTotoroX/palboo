# ui/shared/ — 共用契约与资源

`contracts.ts` 的 LifecyclePreviewPreferences 为启停提示及独立演示共用契约（保留旧键）；appearance.lifecyclePreview 保存通知方式、材质和进度。启停提示始终在宿主显示器居中，旧位置字段仅用于向后兼容，保存本身不执行应用启停。
> L2 | 父级：[AGENTS.md](../../AGENTS.md)

- `floating-feedback-dom.js` 与 `floating-feedback.tsx`：插件共用右下角悬浮反馈。DOM 入口管理当前宿主的卡片、关闭与语言订阅，React 入口通过 Portal 渲染原有文案及恢复操作。按最近的已打开对话框、定位容器 `data-feedback-host` 或 `.feature-view` 归属，独立页面可使用视口。调用方管理错误身份、重试与业务状态，销毁时移除卡片。

- `locales/en.js`：共享英文产品文案，包含侧聊卡片名称、快照轮次/角色与范围，以及本地备份、恢复和集中反馈；用户聊天和草稿原样保留。
- `use-input-modality.ts`：设置、官网预览和独立看板共用输入方式记录，最后一处卸载时释放键盘与指针监听。

- `demo-state.ts`：设置与网站共用的完整合成投影和带修订校验的内存任务适配器，模拟父子完成、恢复及移动；可显式复制传入的本地任务快照；不传seed时只用示例数据，原快照不变，网站不读取本地数据。术语示例共用sampleTerms，不读取真实聊天、配置凭据或调用模型。未知动作拒绝，不回落到业务服务；示例原文随语言切换，访客编辑保留。

- `features.ts`：按语言读取的功能名称及共享图标映射、默认字号与旧偏移回退、owner、递归分栏与标签组布局（叶子可选 collapsed，缺省展开）、传输与临时阅读状态类型，closing/disable-ready 用于关闭前捕获；贴边快切的 Entry.modelColumns 携带显示偏好修订、普通隐藏列和持续入口开关，Reading.modelPresetDraft 保存预设新增/改名的 ID、名称、原始选择及 creating，仅用于内存交接。
- `contracts.ts`：设置、字体、上下文、投影和受限命令类型。PanelSnapshot 的可选 outlineSourceAvailable 表示当前关联存在已解析的正文根。设置外观快照携带逐页隐藏预览的选择，按页标题、分组、行标签和说明提供可选排版读数。presentationError 区分保存成功后的窗口失败；侧边聊天生命周期、完整带回/独立命令及失败草稿恢复仅暴露同页内存接口，不增加输入框入口。接力采集支持可选的规范化文字历史，供本地分页与云端当前分支的完整/历史截止范围共用。
- `constants.js`：注入实例 DOM 标识、尺寸、时间和开发存储键；轮次选择器兼容本地/云端容器，候选由 codex/context 按角色归属排除重复正文子单元。
- `performance.js`：默认无计时器的同步工作计时；采样建立12秒租约，断开/停用/过期清理长任务观察器。每项记录次数、总耗时、独占耗时、峰值和达到50毫秒的次数；总忙碌时间不重复计入嵌套工作。宿主页 JS 内存与长任务单列，不视为 Palboo 独占。
- `scroll.js`：功能预览与容器共用的滚动读写，保留隐藏标签和尺寸变化时被浏览器夹紧的阅读意图。
- `outline-reading.js`：主聊天、独立 Chat 和设置预览共用的停滚判断与回复可见范围计算。监听限于当前聊天的滚动区，目录定位时暂停选取。PanelSnapshot 的 outlinePinnedTurnKey 为空时自动跟随，手动固定时传递轮次编号。
- `text.js`：错误文案去除 Error 前缀、翻译已知产品提示并保留原始有效原因；文本归一化、数值限制与 HTML/属性转义的纯函数。
- `preview-conversation.ts`：设置、官网与设备画面共用的合成问答、短段落和编号条目，并提供大纲预览用的历史回答样本；无真实聊天或配置。
- `preview-frame.css`：设置与独立介绍页共用的单层预览外框、内容容器及提示词示例输入样式；颜色由消费方注入，包含聊天左右分栏、窄屏堆叠和共享消息输入框；普通功能高度自适应，设置整体场景16:9，介绍页设备场景独立约束比例与外部控件。
- `tokens.css`：功能及设置页共用的基础颜色、间距、圆角和控件尺寸变量；action-icon-size/action-hit-size 统一18px动作图标与28px点击区，旧 icon-size 继续保留16px文字控件语义。
- `brand.tsx`：自有 PALBOO 融合矢量字标，末尾双 O 直接使用图标的直立圆润双眼与淡粉腮红；字母及双眼继承正文颜色，无外部字体、状态或动效。产品图标仍使用 ui/icon.png，品牌规范见根 DESIGN.md。`PalbooLettering` 提供同源PALB路径供官网结尾复用，不改变原静态字标。
- [bridge/AGENTS.md](bridge/AGENTS.md)：受限 CDP 请求生命周期。
- [icons/AGENTS.md](icons/AGENTS.md)：自绘功能 SVG、公开 MIT 控件 SVG 子集及各自许可。

仅放真正跨模块使用的契约与资源；不承担功能呈现、窗口管理或业务保存。

AppearanceSettings.settingsStyle 和 settingsAccent 仅用于旧配置兼容。HostSettingsAppearance 另有页面标题、分组圆角/边框和中性导航选中角色；Typography 可携带字形特性、可变轴、样式/伸缩与光学尺寸，缺省保持兼容。

contracts 的 __buddyNativeChrome 标识原生标题栏能力；__buddyWindowControls 的 minimized/fullscreen 只用于临时几何保护，不写业务配置。

[PROTOCOL]: 结构、职责或接口变化时更新本文；父级描述受影响时同步父级地图。

features.ts 的 mainManaged 是后台主界面归属投影，不持久化为另一份配置；旧快照可省略。

AppearanceSettings 增加可选 settingsTarget（plugin/web），旧后台缺省按 plugin 展示。

AppearanceSettings.launcherAction/launcherDoubleAction/launcherContextAction 分别保存眼睛单击、双击、右键动作；旧配置默认 inside/toggle/settings，双击和右键额外支持 toggle，设置修订与生成设置分离。

AppearanceSettings.startup 保存 mode（restore/closed/open）和 location（inside/outside）；缺省 restore/inside，外观修订独立保存，仅后台冷启动应用，普通读回不改变当前开合与位置。

contracts.ts声明宿主inputTarget只读目标和提示词优化verify/destroy生命周期接口；原文不进入持久化配置或窗口投影。

contracts 声明术语实例 startAnalysis(context)、contextKey()/contextChanged() 与 locate(id, context)/verify/refresh/destroy、受请求身份校验的 progress 与可选 typography 只读字体快照接口与无正文错误状态；正式词库不放入 shared。

`features.ts` 同步功能开关、预览和工作台名称。可编排窗格从 `titles`、`featureIcons` 和 `defaultFontSizes` 读取同一标识，Git 为 `git-history`，开关为 `gitHistoryEnabled`；其他独立工具使用 `toolTitles`。

EditableSettings.promptEnhancementEnabled是提示词优化独立开关，历史配置由后台默认true；不归入四功能FeatureId或布局。
`EditableSettings.sideChatHandoffEnabled` 与 `sideChatIndependentEnabled` 为默认开启的侧聊操作开关，仅同步当前设置，无面板标识。

features.ts 增加 terms、默认14px字号与术语筛选/选择阅读状态，其他功能身份和保存协议不变。

`typography.ts` 定义 TypographyPreferences/字体快照、默认值、有效祖先缩放及跨表面的字号计算；不采集 DOM 文本。跟随按宿主字号×相对比例×宿主缩放/当前容器缩放，自定义用固定逻辑像素并保留字体家族。

AppearanceSettings 增加可选 settingsTheme（codex/light/dark/null），只控制设置页，旧后台缺省兼容浏览器偏好；功能显示名调整不改变 FeatureId。

- `select-picker.css` 为标记的下拉框共用原生选择菜单皮肤，读取承载的表面、文字与边界颜色。较早浏览器沿用原生选择行为。
- `composer-drag.ts` 保存内嵌拖放、原编辑器身份和源按钮，为桌面功能提供受认证的拖放适配。内嵌使用自定义 MIME，跨窗口使用标准 HTML 携带一次性编号，写入前移除清单内部拖动标记。待办正文与可选引导语分开传递，内容和委派资料经本机连接暂存。 图片随任务传递本地任务、远端事项、修订及附件 ID，剪贴板不携带原图。
- `next-drag.js`：推荐复制拖放的 MIME 与纯身份载荷（实例、视图、聊天、建议版本、条目索引）；不包含正文、不持久化。

Reading.quickPromptDraft/quickPromptEditing/quickPromptSaved保存快捷指令编辑与确认结果，quickPromptExpanded按条目身份保存临时全文开合，供窗口交接和内容重绘保留草稿；不写业务配置，提交仍带原configurationRevision。

FeatureState.edgeTabs/edgeTabsRevision 提供贴边标签顺序和选择的确认快照；EdgeTabs 不属于临时业务 Reading，也不影响功能优先级。



EditableSettings.grokbotEnabled 默认关闭，沿现有配置修订保存。features 增加 bots/Grok Bot 与默认字号；__palbooBots 仅提供 read/fill/destroy，fill 接收当前输入目标 token 和聊天身份，不暴露发送能力。

EditableSettings.grokbotAutoSync 默认开启，控制本机资料监听，独立于功能开关与生成版本。

- `bot-catalog.ts`：可选 sidebar v1 类型及纯 botGroups 投影，保留 kind 以区分置顶，主面板与设置共用已验证的分组顺序/隐藏过滤；旧接口保留平铺名单，无 I/O。

- `brand-storage.js`：仅首次复制旧 codex-buddy 前缀偏好至 palboo 前缀，值原样保留、新键优先、旧键不删除；分别处理 localStorage/sessionStorage，受限存储不阻塞启动。constants 与设置主题在读取偏好前复用。

PanelPreferences.sidebarNewChat/sidebarDots 保留旧键名供兼容；新聊天与 Dots 直接可用。FeatureState.scopeAllowed 保留旧窗口协议字段，开合偏好独立保存。

Settings 的 builtInDirections/directionLibraryLimit 是后台只读目录及上限，EditableSettings 仍只提交本机方向库和位置；前端按内置 ID 区分来源，不能用显示名称判断系统方向。

Settings.terminologyImportsPending 为只读待处理状态；__palbooTerminologyImports 仅暴露当前发送意图的 verify 与 destroy，不暴露任意发送接口。

- `i18n.js` / `locales/en.js`：本地 i18next 单实例、中文源文案与英文目录，支持 system/zh-CN/en、同步订阅；无联网翻译。只在显示层处理产品文案，不改变数据标识或用户内容。`use-locale.ts` 为 React 外部订阅，切换不重挂载表单；网站注册自己的文案，网站内容不进入 App 包。
- AppearanceSettings/FeatureState.appearance.language 为可选共享外观偏好，旧快照兼容；默认值由后台提供。内置方向只有稳定ID及字段均与原始目录一致时才翻译，模型厂家分类的保存ID始终使用原值。

- `quick-prompts.js`：独立常用语内容身份和可选名称的纯函数；quickPromptName 在短名称为空时取正文首行前20字，仅用于显示，不改写指令；宿主投影与保存成功后的设置合并共用，避免新条目立即点击时带旧版本。text.js 提供共享 hashText，runtime 保留原导出。

EditableSettings.quickPromptsEnabled/quickPromptClickMode/quickPromptLabelOnly 声明独立开关、可空点击模式与默认关闭的仅名称显示；显示偏好不进入 quickPromptToken。PanelSnapshot/PanelCommand.quickPromptToken 独立于建议生成版本，旧命令仍兼容 promptToken。features.ts 的 prompts 与 feature-prompts 使用同一位置、字号和草稿交接协议。

`features.ts` 的 FeatureLayout.visible 是可选的主界面显示组合，缺省保留全部已打开功能；可选 tabPosition 为 left 时将合并后的标签置于左侧，缺省为顶部。分栏中的 LayoutGroup 也可用该字段保存本组方向，整组布局继续兼容原顶层字段。LayoutPreset 与 layoutPresetsRevision 描述命名布局和并发版本，独立于模型预设及业务配置。

contracts.ts 的 HostSettingsAppearance 仅传递宿主界面语义色、字体、可选中英文界面语言、可选 geometry 尺寸/状态表现变量、reducedMotion 及可选双色 palettes；可选导航/标题字号行高、toolbarRadius、菜单尺寸和 inputBorder/segmented/ghost/slider 颜色按控件角色补充，旧快照保持回退，不含正文；AppearanceSettings.settingsStyle 为 chatgpt/palboo/null，仅用于兼容，设置页统一采用 ChatGPT 配色，settingsTheme 控制明暗。

typography 增加 SurfaceTypography（五类窗口）及快照 sources；surfaceTypography 保留旧全局偏好继承，fontFamily 空值跟随，指定本机字体后以宿主字体链回退。contracts/FeatureState 传递独立字体设置与贴边头部有效偏好，不改变业务布局。

i18n.setLocale 接收只读 systemLanguage 并缓存后台解析的系统首选语言；显式 en/zh-CN 优先，system 使用同一来源。旧后台和独立网站无此字段时才回退 navigator；不改用户语言偏好或内容。

LayoutPreset.scope 为可选，缺省及旧 all 归入侧栏，overlay 与 desktop 共用悬浮预设。设置和工作台使用同一个布局归属过滤与匹配规则。

`host-fonts.ts`：不含 React 或认证凭据的文档字体加载器，消费有效字体族与 HostFontSource；本机 PostScript 别名走 local()，可确认的 App 字形按需读取。按字体族保留加载状态，普通轮询/未变备用字体不重复请求；替换或销毁取消请求、删除自有 FontFace，迟到结果不注册。PopoutBridge 只新增可选的受限 hostFonts 读取契约。

- `web-library.ts`：网站条目、多个文件夹摘要/授权与独立修订 DTO，保留旧单目录字段兼容，不含访问凭证和笔记正文。features 的 sites 显示名为“阅读与网页 / Notes & Web”，设置导航、功能开关及预览共用；保留 feature-sites 图标和临时 siteSearch；contracts 的 webLibraryEnabled 允许独立启停。

`features.ts` 描述工作台位置交接、窗口显隐与菜单状态的临时回执。workbenchArrival 中 visible 缺省时保留开合意愿，landingAt 是独立窗口收回时可选的动效起始时间（Unix 毫秒）。模型预设草稿用 replaceSelection 区分主动替换与单独改名。位置和预设选项使用共享语言，启动器读取同一份标题和勾选状态。
