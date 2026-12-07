// [INPUT]: CLI task subcommands, launcher app-mode.json, optional runtime.json and local tasks::Service.
// [OUTPUT]: Live/offline task commands and source-bound local progress reports and status.
// [POS]: Standalone task CLI entry wired into main.rs; never launches host or touches real user data unless resolved as active data-dir.
// [PROTOCOL]: 变更时更新此头部，然后检查 AGENTS.md。

use crate::{
    config::Paths,
    lifecycle::Runtime,
    tasks::{Service, model::Fields, progress_store},
};
use anyhow::{Context, Result, bail};
use clap::{Subcommand, ValueEnum};
use fs2::FileExt;
use serde_json::{Value, json};
use std::{
    fs::{File, OpenOptions},
    io::ErrorKind,
    path::{Path, PathBuf},
    sync::Arc,
    time::Duration,
};

#[derive(Clone, Copy, Debug, PartialEq, Eq, ValueEnum)]
pub enum CollapseTarget {
    Column,
    Task,
}

impl CollapseTarget {
    fn as_str(self) -> &'static str {
        match self {
            Self::Column => "column",
            Self::Task => "task",
        }
    }
}

#[derive(Subcommand, Debug)]
pub enum Command {
    /// 读取完整任务状态（TaskState JSON）
    List,
    /// 添加任务（看板未开启时自动开启）
    Add {
        #[arg(long)]
        title: String,
        #[arg(long)]
        column: Option<String>,
        #[arg(long)]
        parent: Option<String>,
    },
    /// 切换任务完成状态，也可以显式指定目标状态
    Toggle {
        id: String,
        #[arg(long, action = clap::ArgAction::Set)]
        completed: Option<bool>,
    },
    /// 仅从 Palboo 移除，保留 Apple 提醒
    Remove {
        id: String,
        #[arg(long)]
        confirm: bool,
    },
    /// 用当前同步快照删除 Apple 提醒，并在收到回执后移除本地任务
    Delete {
        id: String,
        /// 来自已核对的任务清单修订号
        #[arg(long)]
        revision: u64,
        #[arg(long)]
        confirm: bool,
    },
    /// 折叠或展开分组／父任务
    Collapse {
        #[arg(long, value_enum)]
        target: CollapseTarget,
        #[arg(long)]
        id: String,
        #[arg(long, action = clap::ArgAction::Set)]
        collapsed: Option<bool>,
    },
    /// 从当前 Codex 聊天报告一个长任务模块（仅保存在本机）
    Progress {
        /// 要求支持独立本地进度的 CLI
        #[arg(long)]
        local_only: bool,
        /// 要求完成后清除进度正文的版本
        #[arg(long)]
        active_only: bool,
        #[arg(long)]
        run_id: uuid::Uuid,
        #[arg(long)]
        module: String,
        #[arg(long)]
        title: String,
        #[arg(long)]
        goal: String,
        #[arg(long, value_enum)]
        status: crate::tasks::progress::Status,
        #[arg(long)]
        step: String,
        #[arg(long, default_value = "")]
        reason: String,
        #[arg(long, default_value = "")]
        owner: String,
        #[arg(long)]
        next: Option<String>,
        #[arg(long)]
        finish: bool,
    },
    /// 回读本聊天一个长任务的计划与用户调整
    ProgressStatus {
        /// 要求支持独立本地进度的 CLI
        #[arg(long)]
        local_only: bool,
        /// 要求完成后清除进度正文的版本
        #[arg(long)]
        active_only: bool,
        #[arg(long)]
        run_id: uuid::Uuid,
    },
    /// 已停用的旧版摘要同步入口
    #[command(hide = true)]
    SyncProgress {
        #[arg(long)]
        run_id: uuid::Uuid,
    },
    /// 若已启用同步且绑定列表，触发 Apple 提醒事项同步
    Sync,
}

fn app_mode_file() -> Option<PathBuf> {
    if let Some(home) = std::env::var_os("PALBOO_LAUNCHER_HOME") {
        return Some(PathBuf::from(home).join("app-mode.json"));
    }
    dirs::data_local_dir().map(|dir| dir.join("palboo-launcher").join("app-mode.json"))
}

fn resolve_root_from_app_mode(app_mode_path: &Path) -> Result<Option<(PathBuf, bool)>> {
    let bytes = match std::fs::read(app_mode_path) {
        Ok(bytes) => bytes,
        Err(error) if error.kind() == ErrorKind::NotFound => return Ok(None),
        Err(error) => return Err(error).context("无法读取待办运行模式"),
    };
    let prefs: crate::app_mode::Preferences =
        serde_json::from_slice(&bytes).context("待办运行模式记录无效")?;
    if prefs.mode == crate::app_mode::Mode::Development
        && let Some(source) = &prefs.source
        && source.exists()
    {
        if let Some(active) = crate::app_mode::active_development_data(source)? {
            return Ok(Some((active, true)));
        }
        let dev_real = source.join("target/dev/real");
        if dev_real.is_dir() {
            return Ok(Some((dev_real, false)));
        }
    }
    Ok(prefs
        .release_data
        .filter(|path| !path.as_os_str().is_empty())
        .map(|root| (root, false)))
}

pub fn resolve_paths(data_dir: Option<PathBuf>) -> Result<(Paths, bool)> {
    if data_dir.is_some() || crate::brand::env_os("PALBOO_HOME").is_some() {
        return Ok((Paths::new(data_dir)?, false));
    }
    if let Some(app_mode_path) = app_mode_file()
        && let Some((root, require_live)) = resolve_root_from_app_mode(&app_mode_path)?
    {
        return Ok((Paths::new(Some(root))?, require_live));
    }
    Ok((Paths::new(None)?, false))
}

#[derive(Clone, Copy)]
enum Domain {
    Tasks,
    Progress { active_only: bool, writes: bool },
}
impl Domain {
    fn state_path(self) -> &'static str {
        match self {
            Self::Tasks => "tasks/state",
            Self::Progress { .. } => "progress/state",
        }
    }
    fn command_path(self) -> &'static str {
        match self {
            Self::Tasks => "tasks/command",
            Self::Progress { .. } => "progress/command",
        }
    }
}
enum Backend {
    Live(Runtime, Domain),
    Offline {
        service: Arc<Service>,
        _guard: File,
    },
    OfflineProgress {
        service: Arc<progress_store::Service>,
        _guard: File,
    },
}

impl Backend {
    async fn connect(paths: &Paths, require_live: bool, domain: Domain) -> Result<Self> {
        // Share the server's lifetime lock with every offline writer.
        let guard = open_service_lock(paths)?;
        let deadline = tokio::time::Instant::now() + Duration::from_secs(3);
        loop {
            match guard.try_lock_exclusive() {
                Ok(()) if require_live => bail!("开发会话后台尚未就绪，请稍后重试待办操作"),
                Ok(()) => {
                    let offline = match domain {
                        Domain::Tasks => Self::Offline {
                            service: Service::load(paths),
                            _guard: guard,
                        },
                        Domain::Progress { .. } => {
                            let service = if paths.root.join(progress_store::FILE).try_exists()? {
                                Arc::new(progress_store::Service::new(&paths.root, None))
                            } else {
                                // First use can encounter pre-split data before the server has ever run.
                                Service::load(paths).progress.clone()
                            };
                            Self::OfflineProgress {
                                service,
                                _guard: guard,
                            }
                        }
                    };
                    return Ok(offline);
                }
                Err(error) if error.kind() == ErrorKind::WouldBlock => {}
                Err(error) => return Err(error).context("无法锁定任务数据目录"),
            }
            if let Ok(runtime) = Runtime::read(paths)
                && let Ok(Ok(state)) = tokio::time::timeout_at(deadline, async {
                    match domain {
                        Domain::Tasks => runtime.request("state", None).await,
                        Domain::Progress { .. } => {
                            runtime
                                .request(domain.command_path(), Some(json!({"action":"probe"})))
                                .await
                        }
                    }
                })
                .await
                && match domain {
                    Domain::Tasks => state.get("connection").is_some_and(Value::is_object),
                    Domain::Progress { .. } => state["localProgress"] == true,
                }
            {
                if matches!(
                    domain,
                    Domain::Progress {
                        active_only: true,
                        ..
                    }
                ) {
                    anyhow::ensure!(
                        state["activeOnly"] == true,
                        "当前后台未确认完成后清除进度正文，请更新并重新打开 Palboo"
                    );
                }
                if matches!(domain, Domain::Progress { writes: true, .. }) {
                    anyhow::ensure!(
                        state["goalOnly"] == true,
                        "当前后台未确认按 Codex 目标校验进度，请更新并重新打开 Palboo"
                    );
                }
                return Ok(Self::Live(runtime, domain));
            }
            if tokio::time::Instant::now() >= deadline {
                bail!("Palboo 后台未响应所需接口或其他命令正在占用数据目录，请确认版本后重试");
            }
            tokio::time::sleep(Duration::from_millis(40)).await;
        }
    }
    async fn state(&self) -> Result<Value> {
        match self {
            Self::Live(runtime, Domain::Tasks) => {
                runtime
                    .api(crate::config::local_client())
                    .request_with_timeout("tasks/state", None, Some(crate::tasks::CLI_TIMEOUT))
                    .await
            }
            Self::Live(runtime, domain) => runtime.request(domain.state_path(), None).await,
            Self::Offline { service, .. } => Ok(service.state().await),
            Self::OfflineProgress { service, .. } => service.state().await,
        }
    }
    async fn command(&self, cmd: Value) -> Result<Value> {
        match self {
            Self::Live(runtime, Domain::Tasks) => {
                runtime
                    .api(crate::config::local_client())
                    .request_with_timeout(
                        "tasks/command",
                        Some(cmd),
                        Some(crate::tasks::CLI_TIMEOUT),
                    )
                    .await
            }
            Self::Live(runtime, domain) => runtime.request(domain.command_path(), Some(cmd)).await,
            Self::Offline { service, .. } => service.command(cmd).await,
            Self::OfflineProgress { service, .. } => service.command(cmd).await,
        }
    }
}

fn open_service_lock(paths: &Paths) -> Result<File> {
    OpenOptions::new()
        .create(true)
        .truncate(false)
        .read(true)
        .write(true)
        .open(paths.root.join("service.lock"))
        .context("无法打开任务数据目录锁")
}

fn task_in_store<'a>(state: &'a Value, id: &str) -> Option<&'a Value> {
    state["store"]["tasks"]
        .as_array()?
        .iter()
        .find(|task| task["id"].as_str() == Some(id))
}

fn current_thread() -> Result<String> {
    Ok(uuid::Uuid::parse_str(
        &std::env::var("CODEX_THREAD_ID").context("需要在来源 Codex 聊天中运行")?,
    )?
    .to_string())
}

async fn execute(paths: &Paths, command: Command, require_live: bool) -> Result<Value> {
    let domain = match command {
        Command::Progress { active_only, .. } => Domain::Progress {
            active_only,
            writes: true,
        },
        Command::ProgressStatus { active_only, .. } => Domain::Progress {
            active_only,
            writes: false,
        },
        Command::SyncProgress { .. } => bail!(progress_store::SYNC_REMOVED),
        _ => Domain::Tasks,
    };
    let backend = Backend::connect(paths, require_live, domain).await?;
    let state = match domain {
        Domain::Progress { .. } => Value::Null,
        Domain::Tasks => backend.state().await?,
    };
    match command {
        Command::List => Ok(state),
        Command::Add {
            title,
            column,
            parent,
        } => {
            let fields = Fields {
                title,
                column: column.unwrap_or_else(|| "todo".into()),
                parent_id: parent,
                ..Fields::default()
            };
            fields.validate()?;
            let mut revision = state["store"]["revision"]
                .as_u64()
                .context("任务状态缺少 revision")?;
            if state["store"]["boardEnabled"] != true {
                let updated = backend
                    .command(json!({
                        "op": "modules",
                        "revision": revision,
                        "boardEnabled": true
                    }))
                    .await?;
                revision = match updated["store"]["revision"].as_u64() {
                    Some(next) => next,
                    None => backend.state().await?["store"]["revision"]
                        .as_u64()
                        .context("启用看板后缺少 revision")?,
                };
            }
            backend
                .command(json!({
                    "op": "create",
                    "revision": revision,
                    "fields": fields,
                }))
                .await?;
            backend.state().await
        }
        Command::Toggle { id, completed } => {
            let task = task_in_store(&state, &id).context("任务不存在")?;
            let was_completed = task["fields"]["completed"].as_bool().unwrap_or(false);
            let next_completed = completed.unwrap_or(!was_completed);
            if was_completed == next_completed {
                return Ok(state);
            }
            let mut next_fields = task["fields"].clone();
            next_fields["completed"] = json!(next_completed);
            let mut cmd = json!({
                "op": "update",
                "revision": state["store"]["revision"],
                "id": id,
                "expectedTask": task,
                "fields": next_fields,
            });
            if !next_completed {
                cmd["archived"] = json!(false);
            }
            if let Err(error) = backend.command(cmd).await {
                // Another client may already have applied the same explicit intent.
                if completed.is_some()
                    && let Ok(latest) = backend.state().await
                    && task_in_store(&latest, &id)
                        .and_then(|task| task["fields"]["completed"].as_bool())
                        == Some(next_completed)
                {
                    return Ok(latest);
                }
                return Err(error);
            }
            backend.state().await
        }
        Command::Remove { ref id, confirm }
        | Command::Delete {
            ref id, confirm, ..
        } => {
            anyhow::ensure!(confirm, "请先核对任务 ID 并添加 --confirm");
            let task = task_in_store(&state, id).context("任务不存在")?;
            let both = matches!(command, Command::Delete { .. });
            anyhow::ensure!(
                !both || matches!(backend, Backend::Live(..)),
                "两端删除需要正在运行的 Palboo"
            );
            if let Command::Delete { revision, .. } = command {
                anyhow::ensure!(
                    state["store"]["revision"] == revision,
                    "任务清单已更新，请核对最新任务和修订号后重试"
                );
            }
            backend
                .command(json!({
                    "op": if both { "deleteBoth" } else { "remove" },
                    "revision": state["store"]["revision"], "id": id,
                    "expectedTask": task, "confirmBoth": both,
                }))
                .await?;
            backend.state().await
        }
        Command::Collapse {
            target,
            id,
            collapsed,
        } => {
            let next_collapsed = match collapsed {
                Some(value) => value,
                None => {
                    let key = match target {
                        CollapseTarget::Column => "collapsedColumns",
                        CollapseTarget::Task => "collapsedTasks",
                    };
                    let currently = state["store"][key].as_array().is_some_and(|items| {
                        items.iter().any(|item| item.as_str() == Some(id.as_str()))
                    });
                    !currently
                }
            };
            backend
                .command(json!({
                    "op": "collapse",
                    "revision": state["store"]["revision"],
                    "target": target.as_str(),
                    "id": id,
                    "collapsed": next_collapsed,
                }))
                .await?;
            backend.state().await
        }
        Command::Progress {
            run_id,
            module,
            title,
            goal,
            status,
            step,
            reason,
            owner,
            next,
            finish,
            ..
        } => {
            let thread = current_thread()?;
            let project_key = crate::chat_project::thread_project_key(&thread)
                .unwrap_or_else(|| crate::tasks::progress::thread_key(&thread));
            backend
                .command(
                    json!({"action":"report","report":{"threadId":thread,"projectKey":project_key, "runId":run_id.to_string(),
                "module":module,"title":title,"goal":goal,"status":status,"step":step,
                "reason":reason,"owner":owner,"next":next,"finish":finish}}),
                )
                .await
        }
        Command::ProgressStatus { run_id, .. } => backend
            .command(
                json!({"action":"status","runId":run_id.to_string(),"threadId":current_thread()?}),
            )
            .await,
        Command::SyncProgress { .. } => bail!(progress_store::SYNC_REMOVED),
        Command::Sync => {
            let sync_enabled = state["store"]["syncEnabled"] == true;
            let has_calendar = !state["store"]["bindings"]["calendarId"]
                .as_str()
                .unwrap_or("")
                .trim()
                .is_empty();
            if sync_enabled && has_calendar {
                match &backend {
                    Backend::Live(..) => {
                        backend.command(json!({"op": "sync"})).await?;
                        return backend.state().await;
                    }
                    Backend::Offline { .. } | Backend::OfflineProgress { .. } => {
                        bail!("后台服务未运行，无法同步 Apple 提醒事项；请先启动 Palboo");
                    }
                }
            }
            Ok(state)
        }
    }
}

pub async fn run(
    paths: &Paths,
    command: Command,
    _json_output: bool,
    require_live: bool,
) -> Result<()> {
    let state = execute(paths, command, require_live).await?;
    println!("{}", serde_json::to_string_pretty(&state)?);
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use axum::{
        Json, Router,
        extract::State,
        http::{HeaderMap, StatusCode, Uri},
        routing::{get, post},
    };
    use std::sync::Arc;
    use tokio::sync::{Barrier, Mutex};

    async fn execute(paths: &Paths, command: Command) -> Result<Value> {
        super::execute(paths, command, false).await
    }

    #[test]
    fn resolves_dev_release_and_fallback_from_app_mode() {
        let dir = tempfile::tempdir().unwrap();
        let source = dir.path().join("palboo-src");
        let dev_real = source.join("target/dev/real");
        std::fs::create_dir_all(&dev_real).unwrap();
        let release = dir.path().join("release-data");
        std::fs::create_dir_all(&release).unwrap();
        let app_mode = dir.path().join("app-mode.json");

        std::fs::write(
            &app_mode,
            serde_json::to_vec(&json!({
                "mode": "development",
                "source": source,
                "releaseData": release,
            }))
            .unwrap(),
        )
        .unwrap();
        assert_eq!(
            resolve_root_from_app_mode(&app_mode).unwrap(),
            Some((dev_real, false))
        );

        std::fs::write(
            &app_mode,
            serde_json::to_vec(&json!({
                "mode": "development",
                "source": dir.path().join("missing-src"),
                "releaseData": release,
            }))
            .unwrap(),
        )
        .unwrap();
        assert_eq!(
            resolve_root_from_app_mode(&app_mode).unwrap(),
            Some((release, false))
        );

        std::fs::write(
            &app_mode,
            serde_json::to_vec(&json!({
                "mode": "release",
            }))
            .unwrap(),
        )
        .unwrap();
        assert_eq!(resolve_root_from_app_mode(&app_mode).unwrap(), None);
    }

    #[tokio::test]
    async fn resolves_switched_development_session_without_offline_writes() {
        let dir = tempfile::tempdir().unwrap();
        let root = dir.path().canonicalize().unwrap();
        let source = root.join("registered-source");
        let active = root.join("selected-worktree");
        let former_data = source.join("target/dev/real");
        let active_data = active.join("target/dev/real");
        std::fs::create_dir_all(&former_data).unwrap();
        std::fs::create_dir_all(&active_data).unwrap();
        let app_mode = root.join("app-mode.json");
        let write =
            |path: &Path, value| std::fs::write(path, serde_json::to_vec(&value).unwrap()).unwrap();
        write(&app_mode, json!({"mode":"development", "source":source}));
        let pid = std::process::id();
        write(
            &source.join("target/dev/owner.json"),
            json!({"pid":pid, "root":source}),
        );
        assert!(resolve_root_from_app_mode(&app_mode).is_err());
        write(
            &active.join("target/dev/owner.json"),
            json!({"pid":pid, "root":active, "controller":source}),
        );
        let session_path = source.join("target/dev/session.json");
        let valid_session = json!({"supervisorPid":pid, "source":active, "controller":source, "runtime":active_data});
        write(&session_path, valid_session.clone());
        let (data, require_live) = resolve_root_from_app_mode(&app_mode).unwrap().unwrap();
        assert_eq!(data, active_data);
        assert!(require_live);

        let paths = Paths::new(Some(data)).unwrap();
        let result = super::execute(
            &paths,
            Command::Add {
                title: "During handoff".into(),
                column: None,
                parent: None,
            },
            require_live,
        )
        .await;
        assert!(result.unwrap_err().to_string().contains("后台尚未就绪"));
        assert!(!former_data.join("tasks.json").exists());
        assert!(!active_data.join("tasks.json").exists());

        let mut mismatched_session = valid_session;
        mismatched_session["runtime"] = json!(former_data);
        write(&session_path, mismatched_session);
        assert!(resolve_root_from_app_mode(&app_mode).is_err());
    }

    #[tokio::test]
    async fn offline_execution_enables_board_toggles_collapses_and_syncs() {
        let dir = tempfile::tempdir().unwrap();
        let paths = Paths::new(Some(dir.path().to_path_buf())).unwrap();

        let initial = execute(&paths, Command::List).await.unwrap();
        assert_eq!(initial["store"]["boardEnabled"], false);
        assert!(!paths.root.join("tasks.json").exists());

        let added = execute(
            &paths,
            Command::Add {
                title: "Parent task".into(),
                column: Some("doing".into()),
                parent: None,
            },
        )
        .await
        .unwrap();
        assert_eq!(added["store"]["boardEnabled"], true);
        let parent_id = added["store"]["tasks"][0]["id"]
            .as_str()
            .unwrap()
            .to_owned();
        assert_eq!(added["store"]["tasks"][0]["fields"]["column"], "doing");

        // Verify 0600 permissions on tasks.json.
        {
            use std::os::unix::fs::PermissionsExt;
            let mode = std::fs::metadata(paths.root.join("tasks.json"))
                .unwrap()
                .permissions()
                .mode()
                & 0o777;
            assert_eq!(mode, 0o600);
        }

        let sub = execute(
            &paths,
            Command::Add {
                title: "Child task".into(),
                column: None,
                parent: Some(parent_id.clone()),
            },
        )
        .await
        .unwrap();
        assert_eq!(sub["store"]["tasks"].as_array().unwrap().len(), 2);
        assert_eq!(sub["store"]["tasks"][1]["fields"]["parentId"], parent_id);
        assert_eq!(sub["store"]["tasks"][1]["fields"]["column"], "doing");

        // Toggle completes and then uncompletes (clearing archived).
        let completed = execute(
            &paths,
            Command::Toggle {
                id: parent_id.clone(),
                completed: None,
            },
        )
        .await
        .unwrap();
        assert_eq!(completed["store"]["tasks"][0]["fields"]["completed"], true);

        let repeated = execute(
            &paths,
            Command::Toggle {
                id: parent_id.clone(),
                completed: Some(true),
            },
        )
        .await
        .unwrap();
        assert_eq!(repeated["store"], completed["store"]);

        let service = Service::load(&paths);
        service
            .command(json!({
                "op": "archive",
                "revision": completed["store"]["revision"],
                "id": parent_id,
                "archived": true
            }))
            .await
            .unwrap();

        let uncompleted = execute(
            &paths,
            Command::Toggle {
                id: parent_id.clone(),
                completed: None,
            },
        )
        .await
        .unwrap();
        assert_eq!(
            uncompleted["store"]["tasks"][0]["fields"]["completed"],
            false
        );
        assert_eq!(uncompleted["store"]["tasks"][0]["archived"], false);

        // Collapse toggles when --collapsed is omitted and sets explicitly when provided.
        let collapsed_col = execute(
            &paths,
            Command::Collapse {
                target: CollapseTarget::Column,
                id: "doing".into(),
                collapsed: None,
            },
        )
        .await
        .unwrap();
        assert_eq!(collapsed_col["store"]["collapsedColumns"], json!(["doing"]));

        let expanded_col = execute(
            &paths,
            Command::Collapse {
                target: CollapseTarget::Column,
                id: "doing".into(),
                collapsed: None,
            },
        )
        .await
        .unwrap();
        assert_eq!(expanded_col["store"]["collapsedColumns"], json!([]));

        let collapsed_task = execute(
            &paths,
            Command::Collapse {
                target: CollapseTarget::Task,
                id: parent_id.clone(),
                collapsed: Some(true),
            },
        )
        .await
        .unwrap();
        assert_eq!(
            collapsed_task["store"]["collapsedTasks"],
            json!([parent_id])
        );

        // Sync is a clean no-op when syncEnabled is false.
        let synced = execute(&paths, Command::Sync).await.unwrap();
        assert_eq!(synced["store"]["syncEnabled"], false);
    }

    #[tokio::test]
    async fn offline_add_waits_to_read_until_prior_writer_releases_store() {
        let dir = tempfile::tempdir().unwrap();
        let paths = Paths::new(Some(dir.path().to_path_buf())).unwrap();
        let first = open_service_lock(&paths).unwrap();
        first.try_lock_exclusive().unwrap();

        let second_paths = paths.clone();
        let second = tokio::spawn(async move {
            execute(
                &second_paths,
                Command::Add {
                    title: "Second writer".into(),
                    column: None,
                    parent: None,
                },
            )
            .await
            .unwrap()
        });
        tokio::time::sleep(Duration::from_millis(75)).await;
        assert!(!second.is_finished());
        let service = Service::load(&paths);
        let current = service.state().await;
        let enabled = service
            .command(json!({
                "op":"modules", "revision":current["store"]["revision"], "boardEnabled":true
            }))
            .await
            .unwrap();
        service.command(json!({
            "op":"create", "revision":enabled["store"]["revision"],
            "fields": Fields { title: "First writer".into(), column: "todo".into(), ..Fields::default() }
        })).await.unwrap();
        drop(first);

        let state = second.await.unwrap();
        let tasks = state["store"]["tasks"].as_array().unwrap();
        assert_eq!(tasks.len(), 2);
        assert_eq!(tasks[0]["fields"]["title"], "First writer");
        assert_eq!(tasks[1]["fields"]["title"], "Second writer");
    }

    #[tokio::test]
    async fn active_only_refuses_an_older_live_backend_before_disclosing_the_report() {
        let dir = tempfile::tempdir().unwrap();
        let paths = Paths::new(Some(dir.path().into())).unwrap();
        let guard = open_service_lock(&paths).unwrap();
        guard.try_lock_exclusive().unwrap();
        let received = Arc::new(Mutex::new(Vec::<Value>::new()));
        let record = received.clone();
        let app = Router::new().route(
            "/api/progress/command",
            post(move |Json(cmd): Json<Value>| {
                let record = record.clone();
                async move {
                    record.lock().await.push(cmd);
                    Json(json!({"localProgress":true}))
                }
            }),
        );
        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let port = listener.local_addr().unwrap().port();
        let server = tokio::spawn(async move { axum::serve(listener, app).await.unwrap() });
        std::fs::write(
            paths.runtime(),
            json!({"pid":std::process::id(),"port":port,
            "token":"fixture","version":"1.9.0","executable":"/tmp/palboo"})
            .to_string(),
        )
        .unwrap();
        let run = uuid::Uuid::new_v4();
        for cmd in [
            Command::Progress {
                active_only: true,
                local_only: true,
                run_id: run,
                module: "m".into(),
                title: "title".into(),
                goal: "goal".into(),
                step: "step".into(),
                status: crate::tasks::progress::Status::Done,
                reason: String::new(),
                owner: String::new(),
                next: None,
                finish: true,
            },
            Command::ProgressStatus {
                active_only: true,
                local_only: true,
                run_id: run,
            },
        ] {
            assert!(
                execute(&paths, cmd)
                    .await
                    .unwrap_err()
                    .to_string()
                    .contains("当前后台未确认")
            );
        }
        assert_eq!(*received.lock().await, vec![json!({"action":"probe"}); 2]);
        // A caller without the flag only requires the independent local progress protocol.
        let compatible = Backend::connect(
            &paths,
            false,
            Domain::Progress {
                active_only: false,
                writes: false,
            },
        )
        .await
        .unwrap();
        compatible
            .command(json!({"action":"status","runId":run.to_string()}))
            .await
            .unwrap();
        assert_eq!(received.lock().await.last().unwrap()["action"], "status");
        server.abort();
    }

    #[tokio::test]
    async fn live_runtime_routes_commands_over_http_with_bearer_auth() {
        let dir = tempfile::tempdir().unwrap();
        let paths = Paths::new(Some(dir.path().to_path_buf())).unwrap();
        let server_guard = open_service_lock(&paths).unwrap();
        server_guard.try_lock_exclusive().unwrap();
        let service = Service::load(&paths);
        let calls: Arc<Mutex<Vec<String>>> = Arc::new(Mutex::new(Vec::new()));
        let token = "live-test-token".to_owned();

        #[derive(Clone)]
        struct TestState {
            service: Arc<Service>,
            calls: Arc<Mutex<Vec<String>>>,
            token: String,
            completion_writers: Arc<Barrier>,
        }

        async fn handle_state(
            State(st): State<TestState>,
            uri: Uri,
            headers: HeaderMap,
        ) -> std::result::Result<Json<Value>, StatusCode> {
            let auth = headers
                .get(axum::http::header::AUTHORIZATION)
                .and_then(|v| v.to_str().ok());
            if auth != Some(format!("Bearer {}", st.token).as_str()) {
                return Err(StatusCode::UNAUTHORIZED);
            }
            st.calls.lock().await.push(format!("GET {}", uri.path()));
            if uri.path() == "/api/state" {
                Ok(Json(json!({"connection":{"status":"disconnected"}})))
            } else {
                Ok(Json(st.service.state().await))
            }
        }

        async fn handle_command(
            State(st): State<TestState>,
            headers: HeaderMap,
            Json(cmd): Json<Value>,
        ) -> std::result::Result<Json<Value>, (StatusCode, Json<Value>)> {
            let auth = headers
                .get(axum::http::header::AUTHORIZATION)
                .and_then(|v| v.to_str().ok());
            if auth != Some(format!("Bearer {}", st.token).as_str()) {
                return Err((StatusCode::UNAUTHORIZED, Json(json!({"message":"unauth"}))));
            }
            st.calls.lock().await.push(format!(
                "POST /api/tasks/command:{}",
                cmd["op"].as_str().unwrap_or("")
            ));
            if cmd["op"] == "update" && cmd["fields"]["completed"] == true {
                st.completion_writers.wait().await;
            }
            let res = st.service.command(cmd).await.map_err(|e| {
                (
                    StatusCode::BAD_REQUEST,
                    Json(json!({"message": e.to_string()})),
                )
            })?;
            Ok(Json(res))
        }

        let app = Router::new()
            .route("/api/state", get(handle_state))
            .route("/api/tasks/state", get(handle_state))
            .route("/api/tasks/command", post(handle_command))
            .with_state(TestState {
                service: service.clone(),
                calls: calls.clone(),
                token: token.clone(),
                completion_writers: Arc::new(Barrier::new(2)),
            });

        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let port = listener.local_addr().unwrap().port();
        let server = tokio::spawn(async move {
            axum::serve(listener, app).await.unwrap();
        });

        crate::config::write_private(
            &paths.runtime(),
            &serde_json::to_vec(&json!({
                "pid": std::process::id(),
                "port": port,
                "token": token,
                "version": "1.9.0",
                "executable": "/tmp/palboo"
            }))
            .unwrap(),
        )
        .unwrap();

        let state = execute(
            &paths,
            Command::Add {
                title: "Live task".into(),
                column: None,
                parent: None,
            },
        )
        .await
        .unwrap();
        assert_eq!(state["store"]["boardEnabled"], true);
        assert_eq!(state["store"]["tasks"][0]["fields"]["title"], "Live task");

        let task_id = state["store"]["tasks"][0]["id"].as_str().unwrap();
        let mark_complete = || Command::Toggle {
            id: task_id.to_owned(),
            completed: Some(true),
        };
        let (first, second) = tokio::time::timeout(Duration::from_secs(3), async {
            tokio::join!(
                execute(&paths, mark_complete()),
                execute(&paths, mark_complete())
            )
        })
        .await
        .unwrap();
        let first = first.unwrap();
        let second = second.unwrap();
        assert_eq!(first["store"], second["store"]);
        assert_eq!(second["store"]["tasks"][0]["fields"]["completed"], true);
        assert_eq!(
            second["store"]["revision"].as_u64(),
            Some(state["store"]["revision"].as_u64().unwrap() + 1)
        );

        // Enable sync and test live sync route.
        {
            let mut inner = service.inner.lock().await;
            inner.store.sync_enabled = true;
            inner.store.bindings.calendar_id = "cal-1".into();
        }
        let synced = execute(&paths, Command::Sync).await.unwrap();
        assert_eq!(synced["store"]["syncEnabled"], true);

        let recorded = calls.lock().await.clone();
        assert!(recorded.contains(&"POST /api/tasks/command:modules".to_owned()));
        assert!(recorded.contains(&"POST /api/tasks/command:create".to_owned()));
        assert!(recorded.contains(&"POST /api/tasks/command:sync".to_owned()));

        // Stale runtime.json falls back cleanly to offline Service::load.
        server.abort();
        let _ = server.await;
        assert!(
            tokio::time::timeout(Duration::from_millis(120), execute(&paths, Command::List))
                .await
                .is_err()
        );
        drop(server_guard);
        let list_offline = execute(&paths, Command::List).await.unwrap();
        assert_eq!(
            list_offline["store"]["tasks"][0]["fields"]["title"],
            "Live task"
        );
    }
}
