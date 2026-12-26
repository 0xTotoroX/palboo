// [INPUT]: Current configuration contracts and supported CLI operations.
// [OUTPUT]: Offline settings and task tree operation discovery, nested fields, choices and safe examples.
// [POS]: Configuration CLI documentation and allowlists; backend remains the validator.
// [PROTOCOL]: 变更时更新此头部，然后检查 AGENTS.md。
use super::Scope;
use serde_json::{Value, json};

impl Scope {
    pub(super) fn fields(self) -> &'static [&'static str] {
        match self {
            Self::Settings => &[
                "expectedRevision",
                "hostRestartPolicy",
                "enabled",
                "quickPromptsEnabled",
                "quickPromptClickMode",
                "quickPromptLabelOnly",
                "answerOutlineEnabled",
                "promptEnhancementEnabled",
                "sideChatHandoffEnabled",
                "sideChatIndependentEnabled",
                "tokenMeterEnabled",
                "chatArchiveEnabled",
                "gitHistoryEnabled",
                "grokbotEnabled",
                "grokbotAutoSync",
                "generationMode",
                "codexModel",
                "nextCodexModel",
                "promptCodexModel",
                "terminologyCodexModel",
                "maxItems",
                "directionSource",
                "directionLibrary",
                "selectedDirections",
                "quickPrompts",
            ],
            Self::Appearance => &[
                "expectedRevision",
                "settingsAdvanced",
                "startup",
                "lifecyclePreview",
                "typography",
                "settingsTheme",
                "settingsStyle",
                "settingsAccent",
                "language",
                "alwaysOnTop",
                "launcherAction",
                "launcherDoubleAction",
                "launcherContextAction",
                "settingsTarget",
                "position",
                "ui",
            ],
            Self::Surfaces => &["op", "revision", "placement", "theme", "edge"],
            Self::Layout => &[
                "op",
                "id",
                "owner",
                "name",
                "scope",
                "expectedRevision",
                "placement",
                "layout",
                "expectedLayout",
                "tabs",
                "expected",
            ],
            Self::ModelControl => &["revision", "patch"],
            Self::Tasks => &[
                "op",
                "revision",
                "id",
                "title",
                "fields",
                "before",
                "ids",
                "archived",
                "expectedTask",
                "recompleteParent",
                "anchorId",
                "after",
                "parentId",
                "column",
                "nativeParent",
                "boardEnabled",
                "viewMode",
                "displayMode",
                "syncEnabled",
                "pruneEmptySections",
                "pruneEmptyLists",
                "pruneCompletedLists",
                "listId",
                "sectionId",
                "groupId",
                "targetGroupId",
                "requestId",
                "expectedTitle",
                "action",
                "allLists",
                "bindings",
                "iCloudConfirmed",
                "confirmRepair",
                "confirmBoth",
                "undoCreation",
                "confirmNew",
                "confirmChecked",
                "choice",
                "target",
                "collapsed",
            ],
            Self::Terminology => &[
                "action",
                "revision",
                "enabled",
                "semantic",
                "autoExpand",
                "jumpOnClick",
                "cardStyle",
                "cardMaterial",
                "cardLiquidVariant",
                "cardCustomColor",
                "cardWidth",
                "entries",
                "id",
                "names",
            ],
            Self::CodexUpdatePlan | Self::CrossAgentMemory => &["enabled"],
            Self::AgentDelegation | Self::IcloudBackup => &["expectedRevision", "enabled"],
            Self::WebLibrary => &[
                "expectedRevision",
                "enabled",
                "vault",
                "attachments",
                "folders",
                "sites",
            ],
            Self::Performance => &[
                "expectedRevision",
                "integrationEnabled",
                "monitoringEnabled",
            ],
        }
    }
    pub(super) fn operations(self) -> &'static [&'static str] {
        match self {
            Self::Surfaces => &["save"],
            Self::Layout => &[
                "main-placement",
                "main-layout",
                "move",
                "unpin",
                "edge-tabs",
                "main-preset-save",
                "main-preset-apply",
                "main-preset-rename",
                "main-preset-update",
                "main-preset-delete",
            ],
            Self::Tasks => &[
                "modules",
                "syncScope",
                "editHierarchy",
                "refreshHierarchy",
                "view",
                "bindings",
                "repairBindings",
                "createColumn",
                "renameColumn",
                "deleteColumn",
                "collapse",
                "create",
                "update",
                "remove",
                "deleteBoth",
                "resolve",
                "restore",
                "keepLocal",
                "uncertain",
                "archive",
                "reorder",
                "relocate",
            ],
            Self::Terminology => &[
                "settings",
                "import",
                "manual",
                "master",
                "restore",
                "favorite",
                "unfavorite",
                "add-names",
                "retry-import",
                "remove-import",
                "reset-library",
            ],
            _ => &[],
        }
    }
    pub(super) fn example(self) -> Value {
        match self {
            Self::Settings => json!({"generationMode":"manual"}),
            Self::Appearance => json!({"settingsTheme":"codex"}),
            Self::Surfaces => {
                json!({"placement":"sidebar","theme":{"theme":"matte","liquidVariant":"regular"}})
            }
            Self::Layout => json!({"op":"main-placement","placement":"sidebar"}),
            Self::ModelControl => json!({"patch":{"enabled":true}}),
            Self::Tasks => json!({"op":"createColumn","title":"待确认"}),
            Self::Terminology => json!({"jumpOnClick":false}),
            Self::Performance => json!({"monitoringEnabled":false}),
            Self::WebLibrary
            | Self::AgentDelegation
            | Self::CodexUpdatePlan
            | Self::CrossAgentMemory
            | Self::IcloudBackup => {
                json!({"enabled":true})
            }
        }
    }
}

pub(super) fn operation_fields(scope: Scope, op: &str) -> Option<&'static [&'static str]> {
    match (scope, op) {
        (Scope::Layout, "main-placement") => Some(&["op", "placement"]),
        (Scope::Layout, "main-layout") => Some(&["op", "placement", "layout", "expectedLayout"]),
        (Scope::Layout, "main-preset-save") => Some(&[
            "scope",
            "op",
            "id",
            "name",
            "placement",
            "layout",
            "expectedLayout",
            "expectedRevision",
        ]),
        (Scope::Layout, "main-preset-apply") => Some(&[
            "op",
            "id",
            "placement",
            "expectedLayout",
            "expectedRevision",
        ]),
        (Scope::Layout, "main-preset-update") => {
            Some(&["op", "id", "name", "scope", "expectedRevision"])
        }
        (Scope::Layout, "main-preset-rename") => Some(&["op", "id", "name", "expectedRevision"]),
        (Scope::Layout, "main-preset-delete") => Some(&["op", "id", "expectedRevision"]),
        (Scope::Layout, "move") => Some(&["op", "id", "placement"]),
        (Scope::Layout, "unpin") => Some(&["op", "id", "owner"]),
        (Scope::Layout, "edge-tabs") => Some(&["op", "tabs", "expected"]),
        (Scope::Tasks, "editHierarchy") => Some(&[
            "op",
            "revision",
            "action",
            "listId",
            "sectionId",
            "groupId",
            "targetGroupId",
            "title",
            "expectedTitle",
            "requestId",
        ]),
        (Scope::Tasks, "relocate") => Some(&[
            "op",
            "revision",
            "id",
            "expectedTask",
            "column",
            "parentId",
            "listId",
            "sectionId",
            "anchorId",
            "after",
            "title",
        ]),
        (Scope::Tasks, "refreshHierarchy") => Some(&["op", "revision"]),
        (Scope::Tasks, "deleteColumn") => Some(&["op", "revision", "id"]),
        (Scope::Tasks, "collapse") => Some(&["op", "revision", "target", "id", "collapsed"]),
        (Scope::Terminology, "settings") => Some(&[
            "action",
            "revision",
            "enabled",
            "semantic",
            "autoExpand",
            "jumpOnClick",
            "cardStyle",
            "cardMaterial",
            "cardLiquidVariant",
            "cardCustomColor",
            "cardWidth",
        ]),
        (Scope::Terminology, "add-names") => Some(&["action", "revision", "names"]),
        (Scope::Terminology, "manual" | "import") => Some(&["action", "revision", "entries"]),
        (Scope::Terminology, "reset-library") => Some(&["action", "revision"]),
        (
            Scope::Terminology,
            "retry-import" | "remove-import" | "master" | "restore" | "favorite" | "unfavorite",
        ) => Some(&["action", "revision", "id"]),
        _ => None,
    }
}

fn keys(value: impl serde::Serialize) -> Vec<String> {
    serde_json::to_value(value)
        .expect("configuration contract")
        .as_object()
        .expect("configuration object")
        .keys()
        .cloned()
        .collect()
}

pub(super) fn schema(scope: Scope) -> Value {
    let mut value = json!({
        "scope":scope.name(),
        "optionalBackend":matches!(scope, Scope::Performance | Scope::IcloudBackup),
        "fields":scope.fields(),
        "operations":scope.operations(),
        "example":scope.example(),
        "patchSemantics":"未指定的字段保留；数组、字典和 layout 整体替换，先 get 并保留其他条目",
        "arrays":"完整替换；请先读取现有值并保留不修改的条目",
        "revision":"涉及修订/快照的操作会自动读取保护值；显式值不覆盖；保存时后台再次校验，冲突不重试",
        "secrets":"读取及预览脱敏；凭据使用 --file -，不放入命令行参数",
        "dryRun":"仅检查客户端字段/修订及合并后的补丁，非完整后台校验，不执行保存",
        "operationFields":scope.operations().iter().filter_map(|op| operation_fields(scope,op).map(|fields|((*op).to_owned(),json!(fields)))).collect::<serde_json::Map<String, Value>>(),
    });
    let detail = match scope {
        Scope::Settings => json!({
            "nestedFields":{
                "directionLibrary[]":["id","name","instruction","enabled"],
                "quickPrompts[]":["label","prompt"]
            },
            "choices":{
                "hostRestartPolicy":["ask","force"], "generationMode":["auto","manual"],
                "quickPromptClickMode":["fill","direct","hybrid"],
                "directionSource":["auto","manual"]
            },
            "readCommands":["config catalog models","config get settings","config pages","config action mode","config action update-status","config action dev-sources"],
            "commands":["config action test-model --feature next","config action test-model --feature prompt-enhancement","config action test-model --feature terminology","config action switch-mode <release|development> --confirm","config action switch-dev-source <path> --confirm","config action check-update","config action install-update <version> --sha256 <digest> --confirm"],
            "notes":{
                "directions":"get 返回 builtInDirections 和 directionLibrary；内置与个人条目通过 id 区分，selectedDirections 数组即顺序",
                "nextCodexModel":"下一步建议：空字符串跟随当前 Codex 会话，固定 ID 来自 config catalog models",
                "promptCodexModel":"提示词增强：同上，独立保存",
                "terminologyCodexModel":"术语库：同上，独立保存",
                "codexModel":"旧版下一步建议字段，等同于 nextCodexModel",
                "generation":"只修改生成配置，不触发生成或发送聊天",
                "gitHistoryEnabled":"默认 true。Git 面板初始未固定。关闭后停用 Git 读取，保留已固定的位置。",
                "chatArchiveEnabled":"默认 true。关闭后禁止查询、预览和确认并撤销旧预览；重新开启后须重新预览并确认。",
                "sideChatHandoffEnabled":"默认 true。关闭后隐藏侧聊的带回入口并阻止发起新的带回操作。",
                "sideChatIndependentEnabled":"默认 true。关闭后隐藏侧聊的独立聊天入口并阻止新建操作。",
                "quickPrompts":"独立开关、点击模式与仅名称显示；短名称选填，默认展示内容；模式未设置时沿用原 ui.promptClickMode，编辑不取消建议生成"
            },
            "examples":[{"chatArchiveEnabled":false},{"sideChatHandoffEnabled":false,"sideChatIndependentEnabled":true},{"grokbotAutoSync":false},{"directionSource":"manual","selectedDirections":["advance","explore"]}],
        }),
        Scope::Appearance => json!({
            "nestedFields":{
                "startup":keys(crate::panel::StartupPreferences::default()),
                "lifecyclePreview":["display","material","progress"],
                "ui":keys(crate::panel::Ui::default()),
                "typography":keys(crate::panel::TypographyPreferences::default()),
                "settingsAccent":keys(crate::panel::SettingsAccent::default()),
                "position":["x","y"],
                "ui.dockLayout / ui.popoutLayout":keys(crate::panel::WorkbenchLayout::default())
            },
            "choices":{
                "lifecyclePreview.display":["popup","menu","hidden"],"lifecyclePreview.material":["auto","glass","frosted","matte"],
                "lifecyclePreview.progress":["line","segments","pixels","energy"],
                "startup.mode":["restore","closed","open"],"startup.location":["inside","outside"],
                "language":["system","en","zh-CN"],"settingsTheme":["codex","light","dark"],"settingsStyle":["chatgpt","palboo"],
                "settingsAccent.source":["chatgpt","palboo","custom"],
                "typography.mode":["follow","custom"],"typography.source":["body","session","composer"],
                "ui.promptClickMode":["fill","direct","hybrid"],"launcherAction":["inside","outside","settings"],"launcherDoubleAction":["inside","outside","settings","toggle"],"launcherContextAction":["inside","outside","settings","toggle"],
                "settingsTarget":["plugin","web"]
            },
            "notes":{
                "lifecyclePreview":"原生启停提示在宿主显示器的可用区域居中，设置预览共用提示方式和材质",
                "startup":"下次启动生效；mode 为 open 时使用 location，inside 沿用侧栏或浮层；只影响主界面，不改变贴边或业务开关",
                "typography":"支持局部更新；scale 为 75–150%，customSize 为 10–32px",
                "settingsAccent":"兼容旧配置；source/color不参与当前设置页样式，强调色只读跟随宿主并用于选中、开关与主要操作",
                "ui":"下一步显示/操作：labelOnly、promptClickMode；侧栏宽度：dockWidth",
                "legacy":"ui.dockLayout/popoutLayout 为旧两功能布局；新布局使用 config set layout，分形式材质使用 surfaces。sidebarNewChat/sidebarDots 仅供旧版本兼容"
            },
            "examples":[{"language":"en","ui":{"labelOnly":true,"promptClickMode":"hybrid"}},{"typography":{"scale":110}},{"ui":{"dockWidth":360}}],
        }),
        Scope::Surfaces => json!({
            "nestedFields":{"theme":keys(crate::surfaces::Theme::default()),"edge":keys(crate::surfaces::Edge::default())},
            "choices":{"placement":crate::surfaces::PLACEMENTS,"theme.theme":["black","matte","frosted","native-glass"],"theme.liquidVariant":["regular","clear"],"edge.edge":["left","right","top"]},
            "readCommands":["config catalog displays"],
            "notes":{"theme":"需要 placement；支持局部更新，未指定 liquidVariant 时保留当前变体","edge.screen":"codex 表示跟随 Codex；空字符串为默认屏幕；固定屏幕使用 catalog displays 返回的 id","edge.position":"0–1，沿所选边缘的位置","edge.keepOpen":"保持展开"},
            "examples":[{"placement":"sidebar","theme":{"liquidVariant":"clear"}},{"edge":{"edge":"top","screen":"codex","position":0.5,"keepOpen":true}}],
        }),
        Scope::Layout => json!({
            "workbench":["config workbench state","config workbench show","config workbench hide",
                "config workbench placement sidebar","config workbench placement overlay","config workbench placement desktop",
                "config workbench builtin tabs-top","config workbench builtin tabs-left","config workbench builtin two-column",
                "config workbench custom <id> --expected-revision <revision>"],
            "nestedFields":{"layout":["axis","groups","visible"],"layout.groups[]":["ids","active","weight","collapsed"],"layout.groups[] split":["axis","groups","weight"],"tabs":keys(crate::surfaces::EdgeTabs::default())},
            "choices":{"scope":["all","sidebar","overlay","desktop"],"move.id":crate::features::IDS,"unpin.id":[crate::features::GIT_HISTORY],"placement":crate::surfaces::PLACEMENTS,"layout.axis":["auto","vertical","horizontal"]},
            "notes":{"scope":"按保存时的主界面位置确定归属；overlay与desktop共用悬浮预设，sidebar独立，旧all归入侧栏。可省略scope，指定时须与归属一致", "main-preset-update":"按id修改name，保留布局及归属；复用预设修订", "main-preset-save":"保存命名布局；带id覆盖已有预设需--confirm。name为1–40字，layout为完整布局及visible功能组合", "main-preset-apply":"按当前placement应用id指定的预设，不移动功能或更改业务开关；保存/应用均校验expectedLayout", "main-preset-rename":"按get layout返回的layoutPresets[].id修改name", "main-preset-delete":"按id删除需--confirm，保留当前布局", "expectedRevision":"预设操作使用get layout的layoutPresetsRevision；省略时读取当前版本，显式旧版本拒绝", "unpin":"取消固定 git-history，保留布局及命名预设。用 move 指定 placement 可重新固定。","main-placement":"主界面仅 sidebar / overlay / desktop；move 将单个功能移到 edge 或主界面","main-layout":"完整替换所选形式的布局；嵌套分栏、合并标签及 collapsed 折叠行均可保存；整组布局及叶子分组均可用 tabPosition=left 保存左侧标签，缺省为顶部；expectedLayout 为 get 返回的原布局或 null","edge-tabs":"tabs.order 为图标顺序；tabs.selected 为选中功能；未提供的字段保留；expected 对比 get 返回的 edgeTabs"},
            "examples":[{"op":"main-preset-save","placement":"sidebar","name":"阅读","scope":"sidebar","layout":{"axis":"vertical","groups":[{"ids":["outline"],"active":"outline","weight":1}],"visible":["outline"]}},{"op":"main-preset-apply","placement":"sidebar","id":"<preset-id>"},{"op":"main-preset-update","id":"<preset-id>","name":"新名称"},{"op":"main-preset-rename","id":"<preset-id>","name":"新名称"},{"op":"main-preset-delete","id":"<preset-id>"},{"op":"edge-tabs","tabs":{"order":["model","board"],"selected":"board"}},{"op":"main-layout","placement":"sidebar","layout":{"axis":"vertical","groups":[{"ids":["outline","next"],"active":"next","weight":1,"collapsed":true},{"ids":["terms"],"active":"terms","weight":1}]}}],
        }),
        Scope::ModelControl => json!({
            "commands":["config action refresh-models"],
            "nestedFields":{"patch":keys(crate::model_control::Preferences::default()),"patch.presets[]":["id","name","selection","agent","catalogPin"],"patch.agentOrganizations.<agent>":["modelColumnWidth","pinned","modelOrder","groups","modelOverrides","groupOrder","expandedGroups"],"patch.presets[].selection":["model","reasoning","speed"],"patch.groups[]":["id","name"],"patch.modelOverrides.<model-id>":["manufacturer","groupId"]},
            "choices":{"patch.presets[].selection.speed":crate::model_control::Selection::SPEEDS},
            "notes":{"models":"实际模型/推理档来自 config get model-control 的 snapshot；未连接时可能为空，不使用示例名称代替真实模型 id","showPersistent":"默认显示持续模式入口，仅对支持的模型生效。关闭后隐藏快切末列和开发版拨盘的 ∞，保留当前选择和预设。","showUsage":"旧版额度显示字段，仅用于配置兼容","collections":"pinned/pinnedAgents/modelOrder/groups/groupOrder/presets/expandedGroups 为完整列表；modelOverrides 与 agentOrganizations 为完整字典，非 Codex 的分组按 CLI 标识独立保存；删除常用、分组、预设需 --confirm"},
            "examples":[{"patch":{"modelColumnWidth":240}},{"patch":{"showPersistent":false}}],
        }),
        Scope::Tasks => json!({
            "readCommands":["config reminders status","config reminders calendars"],
            "commands":["config reminders authorize --confirm","config reminders create-list --source <SOURCE_ID> --confirm"],
            "choices":{"viewMode":["merged","expanded"],"displayMode":["board","list"],"target":["column","task"]},
            "nestedFields":{"fields":["title","notes","priority","due","column","completed","parentId","calendarId"],"fields.due":["year","month","day","hour","minute","timeZone"]},
            "notes":{"undoCreation":"deleteBoth 的可选附加保护，仅限已核实本机创建、没有附件与子项的提醒。","recompleteParent":"仅用于撤销单个子项的恢复。update 需带原父项 id 和原先随父完成的子项编号 children，且其他子项必须仍已完成。","relocate":"id 指定待办。parentId 为目标主任务，或 null 提升为根任务。可指定 listId 与 sectionId，或本地 column、同级 anchorId 和 after。已同步事项原地移动并核对同一账户。","editHierarchy":"createList/createSection 提供 listId、title、requestId。createList 可选 targetGroupId：缺省跟随列表，null 在账户顶层。群组操作需全部列表和同账户可写参考列表 listId。createGroup 需 title、requestId、可写 iCloud 账户和连接器 1.3.0 或更新版本。renameGroup 支持连接器 1.0.0 起。deleteGroup 需 1.3.0 或更新版本且仅删除空群组。已有群组需 groupId。改名需 expectedTitle/title，deleteGroup/deleteList/deleteSection 需 expectedTitle 和 --confirm。已有分区需 sectionId。refreshHierarchy 回读 Apple 目录。","fields":"create/update 支持局部字段；due 可为 null；parentId 可为 null 或一级任务 ID（子任务不能再嵌套）；priority 0/1/5/9 对应无/高/中/低，保留旧 0–9","collapse":"target 为 column 或 task，collapsed 为布尔值","deleteColumn":"删除自定义分组并保留 todo/done，原有任务移回默认分组，需 --confirm","guards":"update/remove/archive 自动携带 expectedTask，避免覆盖并发任务修改","syncScope":"allLists=true 包含全部实际列表，默认列表用于未指定列表的新建任务。新任务可用 fields.calendarId 指定原生列表；已关联事项在所属列表更新。普通读取不申请 Apple 权限"},
            "examples":[{"op":"relocate","id":"<task-id>","parentId":"<parent-id>"},{"op":"relocate","id":"<task-id>","listId":"<calendar-id>","parentId":null},{"op":"modules","boardEnabled":true},{"op":"syncScope","allLists":true},{"op":"view","viewMode":"expanded"},{"op":"create","fields":{"title":"Review draft","notes":"Check the outline","priority":5,"parentId":null}},{"op":"collapse","target":"column","id":"todo","collapsed":true},{"op":"deleteColumn","id":"<column-id>"}],
        }),
        Scope::Terminology => json!({
            "nestedFields":{"entries[]":["id","name","english","definition","aliases","category","example","source"]},
            "choices":{"cardStyle":["plain","frost"],"cardMaterial":["matte","frosted","native-glass","black","custom"],"cardLiquidVariant":["regular","clear"]},
            "notes":{
                "revision":"settings/favorite/unfavorite/master/restore 使用 preferences.revision；名称/导入/重试/移除/重置使用 imports.revision，CLI 自动读取正确值",
                "semantic":"开启后可在术语面板点击分析最近已完成的问答；仅点击会调用模型，失败可再次点击",
                "autoExpand":"显式语义分析时允许联网核对并补充缺失词条",
                "add-names":"names 为 1–50 个名称；立即进入待处理列表，下次用户主动发送主聊天时由当前 Agent 补全，不由 CLI 发起聊天",
                "import":"config import terminology --file FILE 原样上传任意格式，最大 8 MB；解析范围由当前聊天 Agent 的文件能力决定",
                "structured":"set 的 action:manual/import 接受完整 entries，manual 一次一条；category 为空时旧 manual 操作可能调用分类模型，名称补全使用 add-names",
                "reset-library":"需 --confirm；删除个人添加、导入内容、文件和任务，保留基础词库及其中收藏/掌握记录",
                "remove-import":"删除对应任务和原件，需 --confirm；id 来自 imports.jobs",
                "export":"仅个人添加、收藏、已掌握；JSON 包含 entries 与 markdown；不导出完整基础词库"
            },
            "commands":["config import terminology --file terms.pdf --dry-run","config import terminology --file terms.pdf","config export terminology --format markdown --output my-terms.md"],
            "examples":[{"action":"add-names","names":["Retrieval-augmented generation"]},{"action":"reset-library"},{"cardMaterial":"frosted","cardWidth":360}],
        }),
        Scope::IcloudBackup => json!({
            "choices":{"enabled":[true,false]},
            "notes":{"enabled":"当前环境开启时首次备份，随后最多每24小时导出变化的便携设置。个人内容、密钥和自由文本不会写入 iCloud。恢复须手动选择文件、预览并确认。"},
            "readOnly":["folder","lastSuccess","lastFile","error"]
        }),
        Scope::CrossAgentMemory => json!({
            "choices":{"enabled":[true,false]},
            "notes":{"enabled":"新对话查阅 Antigravity 历史时优先使用 Palboo 插件。关闭只移除 Palboo 规则。","available":"本机存在技能入口且未被禁用，开启时由 Codex 再次核实。"},
            "readOnly":["available"]
        }),
        Scope::CodexUpdatePlan => json!({
            "notes":{"enabled":"同步本机 Codex 步骤清单开关与新对话规则，关闭时保留其他指令。"}
        }),
        Scope::AgentDelegation => json!({
            "notes":{"enabled":"控制 Palboo 新派活与续问，Grok Bot 和长任务进度有各自的入口","expectedRevision":"以最近的 config get agent-delegation 为准"},
        }),
        Scope::WebLibrary => json!({
            "nestedFields":{"sites":["id","name","url"],"folders[]":["id","name","path","attachments"]},
            "readCommands":["config get web-library","config catalog vaults"],
            "commands":["config open-website obsidian","config open-website folder:<folder-id>"],
            "notes":{"vault":"兼容首个笔记文件夹；空字符串移除首个授权，其他文件夹保留。更换目录需 --confirm。","attachments":"兼容首个文件夹的附件目录，数组整体替换；授权改变需 --confirm。","folders":"完整文件夹列表，最多16个；id稳定且唯一，path为绝对路径。保留get返回的已有条目后增删；改变列表需 --confirm。移除不删除文件，每个文件夹独立授权和阅读状态。不能与vault/attachments同时提交。","sites":"已保存网站按数组顺序显示，仅无凭据 HTTP(S) 地址；移除条目需 --confirm。","picker":"系统选择器只填写界面草稿；CLI 通过 folders 完成等价保存。"},
            "examples":[{"folders":[{"id":"notes","name":"Notes","path":"/absolute/path/to/notes","attachments":[]},{"id":"projects","name":"Projects","path":"/absolute/path/to/projects","attachments":[]}]},{"sites":[{"id":"cubox","name":"Cubox","url":"https://cubox.pro/web/unread"}]}]
        }),
        Scope::Performance => {
            json!({
                "commands":["config action connection","config action connect","config action disconnect","config archive-local-chats", "config archive-local-chats --list", "config archive-local-chats --all --list", "config archive-local-chats --all --keep-pinned --sessions", "config archive-local-chats --cloud --list", "config archive-local-chats --chatgpt --list", "config archive-local-chats --chatgpt-work --list", "config archive-local-chats --chatgpt-work --keep-pinned --sessions", "config archive-local-chats --chatgpt --keep-pinned --sessions", "config archive-local-chats --cloud --project projectless --keep-pinned --sessions", "config archive-local-chats --project projectless --keep-pinned", "config archive-local-chats --cli antigravity", "config archive-local-chats --cli antigravity --sessions", "config archive-local-chats --project <id> --date-field created --from 2026-01-01 --through 2026-03-31", "config archive-local-chats --cli codex --inactive-days 7 --keep-recent 3 --protect", "config archive-local-chats --confirm <preview-id>"],
                "notes":{
                    "integrationEnabled":"暂停/恢复连接，保留配置与本地任务，不重启 Codex",
                    "monitoringEnabled":"启用可见性能页的低频采样",
                    "archiveLocalChats":"默认跟随 Palboo 运行模式和活动开发来源，--data-dir 可显式选择实例。--all 合并四个来源，一次预览并确认，支持时间筛选、按来源逐项目保留最近聊天及保留置顶。--all --protect 保留各来源置顶及 Codex 进行中或关联计划任务的聊天。--list 查看未归档数量、CLI 和项目 ID。--chatgpt 选择普通 ChatGPT 对话，--chatgpt-work 选择 ChatGPT Work 对话。两者均可按项目、日期、保留最近条数或置顶筛选。--cloud 查询或预览 Codex 云端 Agent 会话，默认范围为本地。确认沿用预览来源。projectless 包含归属不明的聊天。可叠加 CLI、项目、日期区间或未活动天数。--keep-recent 在截止时间筛选前保留所选 CLI 内每个项目的最近聊天。--keep-pinned 只保留置顶聊天。--protect 保护置顶、运行中和关联任务，遇失败停止并复核。确认绑定预览范围，聊天从宿主归档页恢复。"
                }
            })
        }
    };
    value
        .as_object_mut()
        .unwrap()
        .extend(detail.as_object().unwrap().clone());
    value
}
