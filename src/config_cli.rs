// [INPUT]: CLI JSON patches, existing authenticated Runtime and backend revision snapshots.
// [OUTPUT]: Offline page index, explicit settings actions, catalogs, glossary transfer, guarded task relocation and writes and authenticated configuration of the current App mode.
// [POS]: Thin local service client; no direct config-file edits, host launch or MCP server.
// [PROTOCOL]: 变更时更新此头部，然后检查 AGENTS.md。
mod actions;
pub(crate) mod ipc;
mod schema;
mod transfer;
use crate::{app_mode, config::Paths};
use anyhow::{Context, Result, ensure};
use clap::{Subcommand, ValueEnum};
use schema::schema;
use serde_json::{Value, json};
use std::{
    io::{self, Read},
    path::PathBuf,
};
use transfer::{Catalog, ExportFormat, LibraryScope};

#[derive(Clone, Copy, Debug, ValueEnum)]
pub enum Scope {
    Settings,
    Appearance,
    Surfaces,
    Layout,
    ModelControl,
    Tasks,
    Terminology,
    Performance,
    WebLibrary,
    AgentDelegation,
    CodexUpdatePlan,
    CrossAgentMemory,
    IcloudBackup,
}
const SCOPES: [Scope; 13] = [
    Scope::Settings,
    Scope::Appearance,
    Scope::Surfaces,
    Scope::Layout,
    Scope::ModelControl,
    Scope::Tasks,
    Scope::Terminology,
    Scope::Performance,
    Scope::WebLibrary,
    Scope::AgentDelegation,
    Scope::CodexUpdatePlan,
    Scope::CrossAgentMemory,
    Scope::IcloudBackup,
];
#[derive(Clone, Copy, Debug, ValueEnum)]
pub enum RemindersAction {
    Status,
    Calendars,
    Authorize,
    CreateList,
}
#[derive(Subcommand)]
pub enum Command {
    /// 核对 Apple 提醒事项状态和列表，或显式申请授权和创建列表
    Reminders {
        action: RemindersAction,
        #[arg(long, value_name = "SOURCE_ID")]
        source: Option<String>,
        #[arg(long)]
        confirm: bool,
    },
    /// 显示配置域、写入字段和JSON示例；无需启动后台
    Schema { scope: Option<Scope> },
    /// 列出设置页 ID 与对应的终端命令（离线可查）
    Pages,
    /// 连接、模型测试、运行模式、应用更新和开发来源
    Action {
        #[command(subcommand)]
        action: actions::Action,
    },
    /// 读取配置和修订号；不回读密钥原文
    Get { scope: Option<Scope> },
    /// 在 ChatGPT 内打开已保存的网站；obsidian 表示本地阅读器
    OpenWebsite { id: String },
    /// 读取工作台菜单、显隐，或选择位置和预设
    Workbench {
        #[arg(value_parser = ["state", "show", "hide", "placement", "builtin", "custom"], default_value = "state")]
        action: String,
        /// 位置或预设编号，取自 state 返回的菜单
        id: Option<String>,
        /// 限定菜单修订号，过期时拒绝操作
        #[arg(long)]
        expected_revision: Option<String>,
    },
    /// 查询、预览或确认本地 Codex、云端 Codex、普通 ChatGPT 及 ChatGPT Work 对话归档（默认跟随 Palboo 运行模式）
    ArchiveLocalChats {
        #[arg(long, conflicts_with_all = ["cli", "confirm"])]
        list: bool,
        /// 合并四个来源，按来源分别清点后一次预览和确认
        #[arg(long, conflicts_with_all = ["cloud", "chatgpt", "chatgpt_work", "cli", "project", "confirm"])]
        all: bool,
        /// 选择 Codex 云端 Agent 会话
        #[arg(long, conflicts_with = "confirm")]
        cloud: bool,
        /// 选择普通 ChatGPT 对话
        #[arg(long, conflicts_with_all = ["cloud", "confirm", "cli", "protect"])]
        chatgpt: bool,
        /// 选择 ChatGPT Work 对话
        #[arg(long, conflicts_with_all = ["cloud", "chatgpt", "confirm", "cli", "protect"])]
        chatgpt_work: bool,
        #[arg(long, value_name = "CLI_ID", conflicts_with = "confirm")]
        cli: Option<String>,
        #[arg(long, value_name = "PREVIEW_ID")]
        confirm: Option<uuid::Uuid>,
        /// 在预览中显示匹配的本机会话及其资料
        #[arg(long, conflicts_with_all = ["list", "confirm"])]
        sessions: bool,
        #[command(flatten)]
        filters: crate::chat_archive::Filters,
    },
    /// 查询可用模型、显示器、笔记库或 Bot 资料；不修改外部配置
    Catalog {
        #[command(subcommand)]
        catalog: Catalog,
    },
    /// 原样提交术语文件，下一次主聊天由当前 Agent 解析；最多 8 MB
    Import {
        scope: LibraryScope,
        #[arg(long)]
        file: PathBuf,
        #[arg(long, help = "只检查文件大小，不上传或创建任务")]
        dry_run: bool,
    },
    /// 导出个人添加、收藏和已掌握的术语
    Export {
        scope: LibraryScope,
        #[arg(long, value_enum, default_value = "json")]
        format: ExportFormat,
        #[arg(long, help = "保存到新文件；省略则输出到标准输出，不覆盖已有文件")]
        output: Option<PathBuf>,
    },
    /// 通过运行中的后台保存局部JSON；数组为完整替换，失败不会自动重试
    Set {
        scope: Scope,
        #[arg(
            long,
            conflicts_with = "file",
            required_unless_present = "file",
            help = "JSON对象；凭据请使用 --file - 从标准输入传入"
        )]
        json: Option<String>,
        #[arg(
            long,
            conflicts_with = "json",
            help = "JSON文件，- 表示标准输入；输入上限64KiB"
        )]
        file: Option<PathBuf>,
        #[arg(
            long,
            help = "只读取并展示脱敏差异及并发保护值，不写入；非完整后台校验"
        )]
        dry_run: bool,
        #[arg(long, help = "明确确认删除、覆盖列表、授权或重启等操作")]
        confirm: bool,
    },
}
impl Scope {
    fn name(self) -> &'static str {
        match self {
            Self::Settings => "settings",
            Self::Appearance => "appearance",
            Self::Surfaces => "surfaces",
            Self::Layout => "layout",
            Self::ModelControl => "model-control",
            Self::Tasks => "tasks",
            Self::Terminology => "terminology",
            Self::Performance => "performance",
            Self::WebLibrary => "web-library",
            Self::AgentDelegation => "agent-delegation",
            Self::CodexUpdatePlan => "codex-update-plan",
            Self::CrossAgentMemory => "cross-agent-memory",
            Self::IcloudBackup => "icloud-backup",
        }
    }
    fn read(self) -> (&'static str, Option<Value>) {
        match self {
            Self::Settings => ("settings", None),
            Self::Appearance => ("appearance", None),
            Self::Surfaces => ("surfaces", Some(json!({"op":"state"}))),
            Self::Layout => ("features", Some(json!({"op":"state"}))),
            Self::ModelControl => ("model-control/state", None),
            Self::Tasks => ("tasks/state", None),
            Self::Terminology => ("terminology", None),
            Self::Performance => ("performance", None),
            Self::WebLibrary => ("web-library", None),
            Self::AgentDelegation => ("agent-delegation", None),
            Self::CodexUpdatePlan => ("codex/update-plan", None),
            Self::CrossAgentMemory => ("codex/cross-agent-memory", None),
            Self::IcloudBackup => ("backup", Some(json!({"op":"icloudStatus"}))),
        }
    }
    fn write(self) -> &'static str {
        match self {
            Self::IcloudBackup => "backup",
            Self::CodexUpdatePlan => "codex/update-plan",
            Self::CrossAgentMemory => "codex/cross-agent-memory",
            Self::Layout => "features",
            Self::ModelControl => "model-control/preferences",
            Self::Tasks => "tasks/command",
            _ => self.name(),
        }
    }
}
fn redacted(value: &Value) -> Value {
    match value {
        Value::Object(map) => Value::Object(
            map.iter()
                .map(|(k, v)| {
                    (
                        k.clone(),
                        if ["apiKey", "token", "runtimeToken"].contains(&k.as_str()) {
                            json!("[redacted]")
                        } else {
                            redacted(v)
                        },
                    )
                })
                .collect(),
        ),
        Value::Array(a) => Value::Array(a.iter().map(redacted).collect()),
        _ => value.clone(),
    }
}
fn read_patch(text: Option<String>, file: Option<PathBuf>) -> Result<Value> {
    let bytes = if let Some(text) = text {
        text.into_bytes()
    } else {
        let file = file.context("缺少JSON输入")?;
        let mut bytes = Vec::new();
        if file.as_os_str() == "-" {
            std::io::stdin().take(65537).read_to_end(&mut bytes)?;
        } else {
            std::fs::File::open(file)?
                .take(65537)
                .read_to_end(&mut bytes)?;
        }
        bytes
    };
    ensure!(bytes.len() <= 65536, "JSON输入超过64KiB");
    let value: Value = serde_json::from_slice(&bytes).context("JSON输入无效")?;
    ensure!(
        value.is_object() && !value.as_object().unwrap().is_empty(),
        "请输入非空JSON对象"
    );
    Ok(value)
}
fn guard(patch: &mut Value, key: &str, value: Value) -> Result<()> {
    ensure!(!value.is_null(), "后台没有返回必要的并发保护值");
    if let Some(expected) = patch.get(key) {
        ensure!(expected == &value, "修订已变化；请重新读取并核对修改");
    } else {
        patch[key] = value;
    }
    Ok(())
}
// These backend objects are replacements. Expand partial CLI input under the same revision
// guard, so changing one option cannot reset its siblings. Arrays and maps stay explicit replacements.
fn merge_object(patch: &mut Value, key: &str, previous: &Value) -> Result<()> {
    let Some(value) = patch.get(key) else {
        return Ok(());
    };
    let fields = value
        .as_object()
        .with_context(|| format!("{key} 必须为对象"))?;
    let mut merged = previous
        .as_object()
        .context("后台未返回完整设置对象")?
        .clone();
    for (name, value) in fields {
        ensure!(merged.contains_key(name), "未知 {key} 配置字段：{name}");
        merged.insert(name.clone(), value.clone());
    }
    patch[key] = Value::Object(merged);
    Ok(())
}
fn prepare(scope: Scope, mut patch: Value, before: &Value) -> Result<Value> {
    for key in patch.as_object().context("请输入JSON对象")?.keys() {
        ensure!(
            scope.fields().contains(&key.as_str()),
            "未知 {} 配置字段：{}",
            scope.name(),
            key
        );
    }
    let operation_key = if matches!(scope, Scope::Terminology) {
        "action"
    } else {
        "op"
    };
    let default = match scope {
        Scope::Surfaces => Some("save"),
        Scope::Terminology => Some("settings"),
        _ => None,
    };
    if patch.get(operation_key).is_none()
        && let Some(value) = default
    {
        patch[operation_key] = json!(value);
    }
    if !scope.operations().is_empty() {
        ensure!(
            scope
                .operations()
                .contains(&patch[operation_key].as_str().unwrap_or("")),
            "不支持的操作；请运行 config schema {}",
            scope.name()
        );
    }
    if let Some(fields) =
        schema::operation_fields(scope, patch[operation_key].as_str().unwrap_or(""))
    {
        for key in patch.as_object().unwrap().keys() {
            ensure!(
                fields.contains(&key.as_str()),
                "此操作不接受配置字段：{key}"
            );
        }
    }
    match scope {
        Scope::Settings => {
            serde_json::from_value::<crate::settings::Update>(patch.clone())
                .context("设置字段类型无效")?;
            guard(
                &mut patch,
                "expectedRevision",
                before["configurationRevision"].clone(),
            )?;
        }
        Scope::Appearance => {
            guard(&mut patch, "expectedRevision", before["revision"].clone())?;
            merge_object(&mut patch, "typography", &before["typography"])?;
            merge_object(&mut patch, "settingsAccent", &before["settingsAccent"])?;
            merge_object(&mut patch, "startup", &before["startup"])?;
            merge_object(&mut patch, "lifecyclePreview", &before["lifecyclePreview"])?;
        }
        Scope::CodexUpdatePlan | Scope::CrossAgentMemory => {
            ensure!(patch["enabled"].is_boolean(), "enabled 应为布尔值")
        }
        Scope::AgentDelegation | Scope::IcloudBackup => {
            if matches!(scope, Scope::IcloudBackup) {
                patch["op"] = "icloudConfigure".into();
            }
            ensure!(patch["enabled"].is_boolean(), "enabled 应为布尔值");
            guard(&mut patch, "expectedRevision", before["revision"].clone())?;
        }
        Scope::WebLibrary => guard(&mut patch, "expectedRevision", before["revision"].clone())?,
        Scope::Surfaces => {
            guard(&mut patch, "revision", before["revision"].clone())?;
            if patch.get("theme").is_some() {
                let placement = patch["placement"]
                    .as_str()
                    .context("修改材质需要 placement")?
                    .to_owned();
                merge_object(
                    &mut patch,
                    "theme",
                    &before["preferences"]["themes"][&placement],
                )?;
            }
        }
        Scope::ModelControl => guard(&mut patch, "revision", before["revision"].clone())?,
        Scope::Performance => guard(
            &mut patch,
            "expectedRevision",
            before["preferences"]["revision"].clone(),
        )?,
        Scope::Terminology => {
            let library =
                crate::terminology::uses_library_revision(patch["action"].as_str().unwrap_or(""));
            guard(
                &mut patch,
                "revision",
                before[if library { "imports" } else { "preferences" }]["revision"].clone(),
            )?;
        }
        Scope::Tasks => {
            guard(&mut patch, "revision", before["store"]["revision"].clone())?;
            if patch["op"] == "create" {
                let mut fields = json!({"title":"", "notes":"", "due":null, "priority":0, "column":"todo", "completed":false, "parentId":null, "calendarId":null});
                for (key, value) in patch["fields"].as_object().context("缺少任务 fields")? {
                    ensure!(fields.get(key).is_some(), "未知任务字段：{key}");
                    fields[key] = value.clone();
                }
                patch["fields"] = fields;
            }
            if [
                "update",
                "relocate",
                "remove",
                "deleteBoth",
                "resolve",
                "restore",
                "keepLocal",
                "archive",
            ]
            .contains(&patch["op"].as_str().unwrap_or(""))
            {
                let task = before["store"]["tasks"]
                    .as_array()
                    .and_then(|a| a.iter().find(|t| t["id"] == patch["id"]))
                    .context("任务不存在")?;
                guard(&mut patch, "expectedTask", task.clone())?;
                // Task edits are partial at the CLI boundary; preserve every unmentioned field.
                if patch["op"] == "update" {
                    const ALLOWED_TASK_FIELDS: &[&str] = &[
                        "title",
                        "notes",
                        "due",
                        "priority",
                        "column",
                        "completed",
                        "parentId",
                    ];
                    let mut fields = task["fields"].clone();
                    if let Some(patch_fields) = patch.get("fields") {
                        for (k, v) in patch_fields.as_object().context("缺少任务 fields 补丁")?
                        {
                            ensure!(
                                ALLOWED_TASK_FIELDS.contains(&k.as_str()),
                                "未知任务字段：{k}"
                            );
                            fields[k] = v.clone();
                        }
                    } else {
                        ensure!(
                            patch.get("archived").is_some() || patch.get("before").is_some(),
                            "缺少任务 fields 补丁"
                        );
                    }
                    patch["fields"] = fields;
                }
            }
        }
        Scope::Layout => {
            if patch["op"] == "unpin" {
                ensure!(
                    patch["id"] == crate::features::GIT_HISTORY,
                    "该操作不属于此功能"
                );
                let entry = before["features"]
                    .as_array()
                    .and_then(|entries| entries.iter().find(|entry| entry["id"] == patch["id"]))
                    .context("功能尚未打开")?;
                guard(&mut patch, "owner", entry["owner"].clone())?;
            }
            if patch["op"]
                .as_str()
                .is_some_and(|op| op.starts_with("main-preset-"))
            {
                guard(
                    &mut patch,
                    "expectedRevision",
                    before["layoutPresetsRevision"].clone(),
                )?;
            }
            if patch["op"] == "edge-tabs" {
                guard(&mut patch, "expected", before["edgeTabs"].clone())?;
                ensure!(patch.get("tabs").is_some(), "缺少 tabs");
                merge_object(&mut patch, "tabs", &before["edgeTabs"])?;
            }
            if matches!(
                patch["op"].as_str(),
                Some("main-layout" | "main-preset-save" | "main-preset-apply")
            ) {
                let placement = patch["placement"].as_str().context("缺少placement")?;
                let old = before["layouts"][placement].clone();
                if let Some(expected) = patch.get("expectedLayout") {
                    ensure!(
                        crate::features::same_layout_snapshot(expected, &old)?,
                        "布局已变化，请重新读取"
                    );
                } else {
                    patch["expectedLayout"] = old;
                }
            }
        }
    }
    Ok(patch)
}
fn dangerous(scope: Scope, patch: &Value, before: &Value) -> bool {
    let op = patch["op"].as_str().unwrap_or("");
    (matches!(scope, Scope::WebLibrary)
        && (["vault", "attachments", "folders"]
            .iter()
            .any(|key| patch.get(*key).is_some_and(|v| v != &before[*key]))
            || patch["sites"].as_array().is_some_and(|next| {
                before["sites"].as_array().is_some_and(|old| {
                    old.iter()
                        .any(|site| !next.iter().any(|new| new["id"] == site["id"]))
                })
            })))
        || op == "main-preset-delete"
        || (op == "main-preset-save" && patch.get("id").is_some())
        || patch["hostRestartPolicy"] == "force"
        || patch["syncEnabled"] == true
        || (op == "editHierarchy"
            && matches!(
                patch["action"].as_str(),
                Some("deleteGroup" | "deleteList" | "deleteSection")
            ))
        || patch["pruneEmptySections"] == true
        || patch["pruneEmptyLists"] == true
        || patch["pruneCompletedLists"] == true
        || (op == "syncScope" && patch["allLists"] == true)
        || ["import", "reset-library", "remove-import"]
            .contains(&patch["action"].as_str().unwrap_or(""))
        || [
            "remove",
            "deleteColumn",
            "deleteBoth",
            "keepLocal",
            "uncertain",
            "restore",
            "bindings",
            "repairBindings",
        ]
        .contains(&op)
        || ["quickPrompts", "directionLibrary", "selectedDirections"]
            .iter()
            .any(|key| {
                patch[*key].as_array().is_some_and(|p| {
                    before[*key].as_array().is_some_and(|b| {
                        b.iter().any(|old| {
                            !p.iter().any(|new| {
                                old.get("id")
                                    .map_or(old == new, |id| new.get("id") == Some(id))
                            })
                        })
                    })
                })
            })
        || matches!(scope, Scope::ModelControl)
            && ({
                let prefs = &before["preferences"];
                let updates = &patch["patch"];
                let removes_items = |old: &Value, new: &Value| {
                    old.as_array().is_some_and(|items| {
                        items.iter().any(|item| {
                            !new.as_array().is_some_and(|next| {
                                next.iter().any(|replacement| {
                                    item.get("id").map_or(item == replacement, |id| {
                                        replacement.get("id") == Some(id)
                                    })
                                })
                            })
                        })
                    })
                };
                ["groups", "presets", "pinned", "pinnedAgents"]
                    .iter()
                    .any(|key| {
                        updates[*key].is_array() && removes_items(&prefs[*key], &updates[*key])
                    })
                    || updates["agentOrganizations"]
                        .as_object()
                        .is_some_and(|updated| {
                            prefs["agentOrganizations"]
                                .as_object()
                                .is_some_and(|previous| {
                                    previous.iter().any(|(id, org)| {
                                        updated.get(id).is_none_or(|next| {
                                            ["groups", "pinned"]
                                                .iter()
                                                .any(|key| removes_items(&org[*key], &next[*key]))
                                        })
                                    })
                                })
                        })
            })
}
/// An installed CLI can predate the active worktree's subcommands and options.
/// Dispatch before clap parses them. Explicit instance selection uses this CLI.
pub(crate) fn dispatch_development() -> Result<()> {
    use std::os::unix::process::CommandExt;
    let args: Vec<_> = std::env::args_os().skip(1).collect();
    if args
        .first()
        .is_none_or(|arg| arg != "config" && arg != "plugin")
        || crate::brand::env_os("PALBOO_HOME").is_some()
        || args
            .iter()
            .any(|arg| arg == "--data-dir" || arg.as_encoded_bytes().starts_with(b"--data-dir="))
    {
        return Ok(());
    }
    // Offline schema/help remain available when the launcher or backend is absent.
    let Ok(prefs) = app_mode::read_current() else {
        return Ok(());
    };
    if prefs.mode != app_mode::Mode::Development {
        return Ok(());
    }
    let Some(source) = prefs.source else {
        return Ok(());
    };
    let Ok(Some(data)) = app_mode::active_development_data(&source) else {
        return Ok(());
    };
    let paths = Paths { root: data };
    let Ok(record) = crate::lifecycle::Runtime::read(&paths) else {
        return Ok(());
    };
    let binary = paths.root.with_file_name("bin").join("palboo");
    // Only execute the supervisor's fixed binary at the verified worktree path.
    // The runtime's executable field alone is never an executable selection.
    if !record.native_desktop
        || std::env::current_exe()? == binary
        || record.executable != binary
        || binary.canonicalize().ok().as_ref() != Some(&binary)
        || crate::host::ProcessIdentity::read(record.pid)
            .ok()
            .flatten()
            .is_none_or(|identity| identity.executable != binary)
    {
        return Ok(());
    }
    Err(std::process::Command::new(binary)
        .arg("--native-desktop")
        .arg("--data-dir")
        .arg(paths.root)
        .args(args)
        .exec())
    .context("无法调用当前开发版本的 Palboo 配置命令")
}

fn resolve_paths(data_dir: Option<PathBuf>) -> Result<Paths> {
    if data_dir.is_some() || crate::brand::env_os("PALBOO_HOME").is_some() {
        return Paths::new(data_dir);
    }
    Paths::new(mode_directory(app_mode::read_current()?)?)
}

fn mode_directory(prefs: app_mode::Preferences) -> Result<Option<PathBuf>> {
    if prefs.mode == app_mode::Mode::Development {
        let source = prefs.source.context("未登记 Palboo 开发来源")?;
        let active = app_mode::active_development_data(&source)?
            .context("Palboo 开发后台未运行；请先打开 Palboo 开发模式")?;
        return Ok(Some(active));
    }
    Ok(prefs
        .release_data
        .filter(|path| !path.as_os_str().is_empty()))
}

pub(crate) fn connection_error(error: anyhow::Error) -> anyhow::Error {
    if error.chain().any(|cause| {
        cause
            .downcast_ref::<io::Error>()
            .is_some_and(|io| io.kind() == io::ErrorKind::PermissionDenied)
    }) {
        return error.context("当前命令环境没有权限连接 Palboo 本机后台");
    }
    error
}

pub async fn run(data_dir: Option<PathBuf>, command: Command) -> Result<()> {
    let output = match command {
        Command::Pages => actions::pages(),
        Command::Action { action } if action.is_development() => {
            let requested =
                data_dir.or_else(|| crate::brand::env_os("PALBOO_HOME").map(PathBuf::from));
            action.development(requested.as_deref()).await?
        }
        Command::Schema { scope } => scope
            .map(schema)
            .unwrap_or_else(|| Value::Array(SCOPES.into_iter().map(schema).collect())),
        command => {
            let paths = resolve_paths(data_dir)?;
            crate::i18n::set_language(&crate::panel::Preferences::read(&paths).language);
            let endpoint = ipc::Endpoint::read(&paths)?;
            let runtime = endpoint.runtime.api(endpoint.client()?);
            match command {
                Command::Action { action } => action.run(&runtime).await?,
                Command::Reminders {
                    action,
                    source,
                    confirm,
                } => {
                    let op = match action {
                        RemindersAction::Status => "remindersStatus",
                        RemindersAction::Calendars => "calendars",
                        RemindersAction::Authorize => {
                            ensure!(confirm, "系统授权需要添加 --confirm");
                            "authorize"
                        }
                        RemindersAction::CreateList => {
                            ensure!(
                                confirm && source.as_deref().is_some_and(|s| !s.trim().is_empty()),
                                "请先核对 iCloud 账户并传入 --source 和 --confirm"
                            );
                            "createLists"
                        }
                    };
                    let mut body = json!({"op":op});
                    if op == "createLists" {
                        body["source"] = json!(source);
                        body["iCloudConfirmed"] = json!(true);
                    } else {
                        ensure!(source.is_none(), "--source 仅适用于 create-list");
                    }
                    runtime
                        .request_with_timeout(
                            "tasks/command",
                            Some(body),
                            Some(crate::tasks::CLI_TIMEOUT),
                        )
                        .await?
                }
                Command::Get { scope } => {
                    if let Some(scope) = scope {
                        let (path, body) = scope.read();
                        let timeout =
                            matches!(scope, Scope::Tasks).then_some(crate::tasks::CLI_TIMEOUT);
                        runtime.request_with_timeout(path, body, timeout).await?
                    } else {
                        let mut all = json!({});
                        for scope in SCOPES {
                            let (path, body) = scope.read();
                            let timeout =
                                matches!(scope, Scope::Tasks).then_some(crate::tasks::CLI_TIMEOUT);
                            let result = runtime.request_with_timeout(path, body, timeout).await;
                            all[scope.name()] =
                                if matches!(scope, Scope::Performance | Scope::IcloudBackup) {
                                    result.unwrap_or_else(
                                    |error| json!({"available":false,"message":error.to_string()}),
                                )
                                } else {
                                    result?
                                };
                        }
                        all
                    }
                }
                Command::Workbench {
                    action,
                    id,
                    expected_revision,
                } => {
                    let body = match action.as_str() {
                        "state" | "show" | "hide" => {
                            ensure!(
                                id.is_none() && expected_revision.is_none(),
                                "此操作不接受菜单项"
                            );
                            json!({"op":action})
                        }
                        _ => {
                            let id = id.context("请指定位置或预设编号")?;
                            let menu = runtime
                                .request("workbench", Some(json!({"op":"state"})))
                                .await?;
                            let revision = menu["revision"].as_str().context("工作台尚未就绪")?;
                            ensure!(
                                expected_revision.as_deref().is_none_or(|v| v == revision),
                                "工作台菜单已变化，请重新读取"
                            );
                            json!({"op":"choose","kind":action,"id":id,"expectedRevision":revision})
                        }
                    };
                    runtime
                        .request_with_timeout(
                            "workbench",
                            Some(body),
                            Some(std::time::Duration::from_secs(9)),
                        )
                        .await?
                }
                Command::OpenWebsite { id } => {
                    runtime
                        .request("web-library/open", Some(json!({"id":id})))
                        .await?
                }
                Command::ArchiveLocalChats {
                    all,
                    list,
                    cloud,
                    chatgpt,
                    chatgpt_work,
                    cli,
                    confirm,
                    sessions,
                    filters,
                } => {
                    let mut request = match (list, confirm) {
                        (_, Some(id)) => json!({"op":"apply","id":id.to_string()}),
                        (true, None) => json!({"op":"list"}),
                        (false, None) => {
                            json!({"op":"preview","cli":cli,"filters":filters,"includeSessions":sessions})
                        }
                    };
                    let source = if all {
                        Some("all")
                    } else if chatgpt_work {
                        Some("chatgpt-work")
                    } else if chatgpt {
                        Some("chatgpt")
                    } else if cloud {
                        Some("cloud")
                    } else {
                        None
                    };
                    if let Some(source) = source {
                        request["source"] = json!(source);
                    }
                    let result = runtime
                        .request_with_timeout(
                            crate::chat_archive::PATH,
                            Some(request),
                            Some(crate::chat_archive::TIMEOUT + std::time::Duration::from_secs(5)),
                        )
                        .await?;
                    if confirm.is_none() {
                        crate::chat_archive::verify_source(source, &result)?;
                    }
                    if !list && confirm.is_none() {
                        filters.verify_preview(&result)?;
                        if sessions {
                            crate::chat_archive::verify_sessions(&result)?;
                        }
                    }
                    result
                }
                Command::Catalog { catalog } => {
                    let (path, body) = catalog.read();
                    runtime.request(path, body).await?
                }
                Command::Import {
                    scope: LibraryScope::Terminology,
                    file,
                    dry_run,
                } => transfer::import(&runtime, &file, dry_run).await?,
                Command::Export {
                    scope: LibraryScope::Terminology,
                    format,
                    output,
                } => {
                    transfer::export(&runtime, format, output.as_deref()).await?;
                    return Ok(());
                }
                Command::Set {
                    scope,
                    json: text,
                    file,
                    dry_run,
                    confirm,
                } => {
                    let patch = read_patch(text, file)?;
                    ensure!(
                        dry_run
                            || !matches!(scope, Scope::Tasks)
                            || patch["op"] != "deleteBoth"
                            || patch["revision"].is_u64(),
                        "请用 --dry-run 核对任务内容，并提交预览的 revision"
                    );
                    let (path, body) = scope.read();
                    // The task state is serialized with Apple synchronization on the server.
                    let timeout =
                        matches!(scope, Scope::Tasks).then_some(crate::tasks::CLI_TIMEOUT);
                    let before = runtime.request_with_timeout(path, body, timeout).await?;
                    let patch = prepare(scope, patch, &before)?;
                    let confirmation = dangerous(scope, &patch, &before);
                    if dry_run {
                        json!({"dryRun":true,"scope":scope.name(),"validation":"仅客户端字段/修订检查；完整校验由保存时后台执行","confirmationRequired":confirmation,"before":before,"patch":patch})
                    } else {
                        ensure!(
                            !confirmation || confirm,
                            "此操作需要明确确认；先用 --dry-run 核对，再添加 --confirm"
                        );
                        let mut patch = patch;
                        if matches!(scope, Scope::Tasks) && confirm {
                            match patch["op"].as_str() {
                                Some("deleteBoth") => patch["confirmBoth"] = json!(true),
                                Some("restore" | "keepLocal") => patch["confirmNew"] = json!(true),
                                Some("uncertain") => patch["confirmChecked"] = json!(true),
                                _ => {}
                            }
                        }
                        let result = runtime
                            .request_with_timeout(scope.write(), Some(patch), timeout)
                            .await?;
                        let (path, body) = scope.read();
                        json!({"saved":true,"scope":scope.name(),"result":result,"current":runtime.request_with_timeout(path,body,timeout).await?})
                    }
                }
                _ => unreachable!(),
            }
        }
    };
    println!("{}", serde_json::to_string_pretty(&redacted(&output))?);
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn config_cli_resolves_the_current_mode_and_worktree() {
        use app_mode::{Mode, Preferences};
        use std::fs;

        let dir = tempfile::tempdir().unwrap();
        let root = dir.path().canonicalize().unwrap();
        let release = root.join("release-data");
        assert_eq!(mode_directory(Preferences::default()).unwrap(), None);
        assert_eq!(
            mode_directory(Preferences {
                release_data: Some(release.clone()),
                ..Preferences::default()
            })
            .unwrap(),
            Some(release.clone())
        );

        let source = root.join("registered-source");
        let active = root.join("selected-worktree");
        let registered_dev = source.join("target/dev");
        let active_dev = active.join("target/dev");
        let runtime = active_dev.join("real");
        fs::create_dir_all(registered_dev.join("real")).unwrap();
        fs::create_dir_all(&runtime).unwrap();
        let prefs = Preferences {
            mode: Mode::Development,
            source: Some(source.clone()),
            release_data: Some(release),
            ..Preferences::default()
        };
        let error = mode_directory(prefs.clone()).unwrap_err();
        assert!(error.to_string().contains("开发后台未运行"));

        let pid = std::process::id();
        fs::write(
            registered_dev.join("owner.json"),
            json!({"pid":pid,"root":source}).to_string(),
        )
        .unwrap();
        fs::write(
            active_dev.join("owner.json"),
            json!({"pid":pid,"root":active,"controller":source}).to_string(),
        )
        .unwrap();
        let session_path = registered_dev.join("session.json");
        let mut session =
            json!({"supervisorPid":pid,"source":active,"controller":source,"runtime":runtime});
        fs::write(&session_path, session.to_string()).unwrap();
        assert_eq!(mode_directory(prefs.clone()).unwrap(), Some(runtime));

        session["runtime"] = json!(registered_dev.join("real"));
        fs::write(&session_path, session.to_string()).unwrap();
        assert!(mode_directory(prefs).is_err());
    }

    #[test]
    fn config_cli_distinguishes_permission_denial_from_connection_refusal() {
        let denied = connection_error(
            anyhow::Error::new(io::Error::from_raw_os_error(libc::EPERM))
                .context("tcp connect error"),
        );
        assert_eq!(
            denied.to_string(),
            "当前命令环境没有权限连接 Palboo 本机后台"
        );
        assert!(
            denied
                .chain()
                .any(|cause| cause.downcast_ref::<io::Error>().is_some())
        );
        let refused = connection_error(
            anyhow::Error::new(io::Error::from_raw_os_error(libc::ECONNREFUSED))
                .context("tcp connect error"),
        );
        assert_eq!(refused.to_string(), "tcp connect error");
    }

    #[test]
    fn git_history_layout_schema_and_unpin_use_the_current_owner() {
        let spec = schema(Scope::Layout);
        let git = crate::features::GIT_HISTORY;
        assert!(
            spec["choices"]["move.id"]
                .as_array()
                .unwrap()
                .contains(&json!(git))
        );
        assert_eq!(spec["choices"]["unpin.id"], json!([git]));
        let state = json!({"features":[{"id":git,"owner":"current"}]});
        let unpin = json!({"op":"unpin","id":git});
        let mut prepared = prepare(Scope::Layout, unpin.clone(), &state).unwrap();
        assert_eq!(prepared["owner"], "current");
        prepared["owner"] = json!("expired");
        assert!(prepare(Scope::Layout, prepared, &state).is_err());
        assert!(prepare(Scope::Layout, unpin, &json!({"features":[]})).is_err());
    }
    #[tokio::test]
    async fn layout_cli_and_backend_agree_on_preset_and_layout_guards() {
        let dir = tempfile::tempdir().unwrap();
        std::fs::write(dir.path().join("features.json"), json!({"main":{"placement":"sidebar"},"features":{"outline":{"open":true,"placement":"sidebar"}}}).to_string()).unwrap();
        let app = crate::state::App::new(
            Paths::new(Some(dir.path().into())).unwrap(),
            Default::default(),
            None,
            false,
        );
        let layout = json!({"axis":"vertical","groups":[{"ids":["outline"],"active":"outline","weight":1.0}],"visible":["outline"]});
        app.feature_request(
            json!({"op":"main-layout","placement":"sidebar","expectedLayout":null,"layout":layout}),
        )
        .await
        .unwrap();
        let state = app.feature_request(json!({"op":"main-preset-save","name":"fixture","placement":"sidebar","expectedRevision":0,"expectedLayout":layout,"layout":layout})).await.unwrap();
        let id = &state["layoutPresets"][0]["id"];
        let mut revision = 1;
        for op in ["main-layout", "main-preset-save", "main-preset-apply"] {
            for weight in [json!(1), json!(1.0), json!(0.5)] {
                for collapsed in [None, Some(false), Some(true)] {
                    let mut original = layout.clone();
                    original["groups"][0]["weight"] = weight.clone();
                    if let Some(collapsed) = collapsed {
                        original["groups"][0]["collapsed"] = json!(collapsed);
                    }
                    let layout_matches = weight.as_f64() == Some(1.) && collapsed != Some(true);
                    let revisions: &[&str] = if op == "main-layout" {
                        &["omitted"]
                    } else {
                        &["omitted", "current", "stale"]
                    };
                    for &version in revisions {
                        let before = app.feature_state().await;
                        assert_eq!(before["layoutPresetsRevision"], revision);
                        let mut request =
                            json!({"op":op,"placement":"sidebar","expectedLayout":original});
                        if op != "main-preset-apply" {
                            request["layout"] = layout.clone();
                        }
                        if op != "main-layout" {
                            request["id"] = id.clone();
                        }
                        if op == "main-preset-save" {
                            request["name"] = json!("fixture");
                        }
                        match version {
                            "current" => request["expectedRevision"] = json!(revision),
                            "stale" => request["expectedRevision"] = json!(revision - 1),
                            _ => (),
                        }
                        let prepared = prepare(Scope::Layout, request.clone(), &before);
                        let accept = layout_matches && version != "stale";

                        // Submit the same explicit guard to the owner even when CLI preflight refuses it.
                        if op != "main-layout" && version == "omitted" {
                            request["expectedRevision"] = json!(revision);
                        }
                        let result = app.feature_request(request.clone()).await;
                        assert_eq!(result.is_ok(), accept, "{request}: {result:?}");
                        assert_eq!(
                            prepared.is_ok(),
                            accept,
                            "{request}; backend accepted = {}, CLI: {prepared:?}",
                            result.is_ok()
                        );
                        if let Ok(prepared) = prepared {
                            assert_eq!(
                                dangerous(Scope::Layout, &prepared, &before),
                                op == "main-preset-save"
                            );
                            assert_eq!(prepared, request);
                        }
                        if accept && op == "main-preset-save" {
                            revision += 1;
                        }
                        let after = app.feature_state().await;
                        assert_eq!(after["layoutPresetsRevision"], revision);
                        assert_eq!(after["layoutPresets"], before["layoutPresets"]);
                        assert_eq!(after["layouts"], before["layouts"]);
                    }
                }
            }
        }
    }

    #[test]
    fn partial_objects_preserve_siblings_and_guards() {
        let original = json!({"revision":4,"typography":{"mode":"custom","customSize":21,"source":"composer","scale":120}});
        let patch = prepare(
            Scope::Appearance,
            json!({"typography":{"scale":110}}),
            &original,
        )
        .unwrap();
        assert_eq!(patch["typography"]["customSize"], 21);
        assert_eq!(patch["typography"]["source"], "composer");
        assert_eq!(patch["expectedRevision"], 4);
        assert!(
            prepare(
                Scope::Appearance,
                json!({"typography":{"scle":110}}),
                &original
            )
            .is_err()
        );

        let edge = json!({"edgeTabs":{"order":["model","board"],"selected":"model"}});
        let patch = prepare(
            Scope::Layout,
            json!({"op":"edge-tabs","tabs":{"selected":"board"}}),
            &edge,
        )
        .unwrap();
        assert_eq!(patch["tabs"]["order"], edge["edgeTabs"]["order"]);
        assert_eq!(patch["expected"], edge["edgeTabs"]);
        assert!(prepare(Scope::Layout,json!({"op":"edge-tabs","tabs":{"selected":"board"},"expected":{"order":[],"selected":""}}),&edge).is_err());

        let terms = json!({"preferences":{"revision":3},"imports":{"revision":7}});
        for action in [
            "reset-library",
            "add-names",
            "retry-import",
            "remove-import",
            "manual",
            "import",
        ] {
            let patch = prepare(Scope::Terminology, json!({"action":action}), &terms).unwrap();
            assert_eq!(patch["revision"], 7, "{action}");
        }
        assert_eq!(
            prepare(Scope::Terminology, json!({"enabled":false}), &terms).unwrap()["revision"],
            3
        );
        assert!(prepare(Scope::Terminology, json!({"names":["ignored"]}), &terms).is_err());
    }
    #[test]
    fn schema_covers_serialized_setting_fields_and_operations() {
        // New backend preference fields must be discoverable to an Agent, even before a service is running.
        let settings = serde_json::to_value(crate::settings::Options::default()).unwrap();
        for field in settings.as_object().unwrap().keys() {
            if ["directionCatalogVersion", "maxInputChars", "timeoutMs"].contains(&field.as_str()) {
                continue;
            }
            assert!(
                Scope::Settings.fields().contains(&field.as_str()),
                "undocumented setting: {field}"
            );
        }
        for scope in SCOPES {
            let spec = schema(scope);
            assert_eq!(spec["fields"], json!(scope.fields()));
            for op in scope.operations() {
                if let Some(fields) = schema::operation_fields(scope, op) {
                    assert!(
                        fields.iter().all(|key| scope.fields().contains(key)),
                        "{op}"
                    );
                }
            }
        }
        assert!(
            schema(Scope::ModelControl)["nestedFields"]["patch"]
                .as_array()
                .unwrap()
                .contains(&json!("showUsage"))
        );
    }
    #[test]
    fn patches_keep_revisions_and_task_fields() {
        let before = json!({"store":{"revision":7,"tasks":[{"id":"a","fields":{"title":"original","notes":"retain","due":null,"priority":3,"column":"todo","completed":false}}]}});
        let p = prepare(
            Scope::Tasks,
            json!({"op":"update","id":"a","fields":{"priority":9}}),
            &before,
        )
        .unwrap();
        assert_eq!(p["fields"]["notes"], "retain");
        assert_eq!(p["fields"]["priority"], 9);
        assert_eq!(p["revision"], 7);
        assert_eq!(p["expectedTask"], before["store"]["tasks"][0]);
        assert!(
            prepare(
                Scope::Tasks,
                json!({"op":"update","id":"a","fields":{"parentId":"p1"}}),
                &before
            )
            .unwrap()["fields"]["parentId"]
                == "p1"
        );
        assert!(
            prepare(
                Scope::Tasks,
                json!({"op":"create","fields":{"title":"sub","parentId":"p1"}}),
                &before
            )
            .unwrap()["fields"]["parentId"]
                == "p1"
        );
        assert!(dangerous(
            Scope::Tasks,
            &json!({"op":"deleteColumn","id":"custom"}),
            &before
        ));
        assert!(!dangerous(
            Scope::Tasks,
            &json!({"op":"collapse","target":"column","id":"todo","collapsed":true}),
            &before
        ));
        assert!(
            prepare(
                Scope::Tasks,
                json!({"op":"update","id":"a","revision":6,"fields":{"priority":9}}),
                &before
            )
            .is_err()
        );
        assert!(
            prepare(
                Scope::Appearance,
                json!({"typo":true}),
                &json!({"revision":1})
            )
            .is_err()
        );
    }
    #[test]
    fn secrets_and_dangerous_operations() {
        let v = redacted(&json!({"patch":{"apiKey":"secret"},"apiKeyConfigured":true}));
        assert!(!v.to_string().contains("secret"));
        assert_eq!(v["apiKeyConfigured"], true);
        assert!(prepare(Scope::Settings, json!({"clearApiKey":true}), &json!({})).is_err());
        assert!(dangerous(
            Scope::Settings,
            &json!({"quickPrompts":[]}),
            &json!({"quickPrompts":[{"label":"keep"}]})
        ));
        assert!(!dangerous(
            Scope::Settings,
            &json!({"generationMode":"manual"}),
            &json!({})
        ));
        assert!(dangerous(
            Scope::Terminology,
            &json!({"action":"reset-library"}),
            &json!({})
        ));
        assert!(dangerous(
            Scope::Terminology,
            &json!({"action":"remove-import"}),
            &json!({})
        ));
    }
}
