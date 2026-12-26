// [INPUT]: Private mode preferences, bundled release CLI, registered Dev supervisor and app_transition.
// [OUTPUT]: Unified App launch, connection-confirmed mode handover, verified active development data and supervisor session routing and revision-checked preference recovery with Homebrew formula identity.
// [POS]: One-shot mode worker; shares launch/install lock and preference helpers with App updates; keeps release and per-source Dev data in place.
// [PROTOCOL]: 变更时更新此头部，然后检查 AGENTS.md。
use crate::{
    config::{Paths, write_private},
    lifecycle::{self, Runtime},
};
use anyhow::{Context, Result, bail, ensure};
use clap::Subcommand;
use fs2::FileExt;
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use std::{
    collections::BTreeSet,
    path::{Path, PathBuf},
    process::Stdio,
    sync::Arc,
    time::Duration,
};
use tokio::sync::RwLock;

#[derive(Clone, Copy, Default, Debug, PartialEq, Serialize, Deserialize, clap::ValueEnum)]
#[serde(rename_all = "lowercase")]
pub enum Mode {
    #[default]
    Release,
    Development,
}

#[derive(Clone, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Preferences {
    #[serde(default)]
    pub revision: u64,
    #[serde(default)]
    pub release_data: Option<PathBuf>,
    #[serde(default)]
    pub mode: Mode,
    #[serde(default)]
    pub source: Option<PathBuf>,
    #[serde(default)]
    pub node: Option<PathBuf>,
    #[serde(default)]
    pub executable: Option<PathBuf>,
}
#[derive(Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Update {
    pub expected_revision: u64,
    pub mode: Mode,
    pub source: Option<PathBuf>,
    pub node: Option<PathBuf>,
}
#[derive(Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
struct Handover {
    update: Update,
    previous: Mode,
    connection: Option<Value>,
    return_url: String,
    #[serde(default)]
    language: Option<String>,
}
#[derive(Subcommand)]
pub enum Command {
    Launch,
    /// 只退出启动器所绑定的 Palboo，不操作 ChatGPT 或修改运行模式
    #[command(hide = true)]
    Quit {
        #[arg(long)]
        expected_pid: u32,
    },
    Status,
    Bind,
    Recover,
    #[command(hide = true)]
    InstallGuard {
        #[arg(long)]
        executable: PathBuf,
        #[arg(long)]
        data: PathBuf,
    },
    Register {
        #[arg(long)]
        active: bool,
        #[arg(long)]
        source: PathBuf,
        #[arg(long)]
        node: PathBuf,
    },
    #[command(hide = true)]
    Worker {
        #[arg(long)]
        request: PathBuf,
    },
}

fn shared_root() -> Result<PathBuf> {
    if let Some(path) = std::env::var_os("PALBOO_LAUNCHER_HOME") {
        return Ok(path.into());
    }
    Ok(dirs::data_local_dir()
        .context("无法找到数据目录")?
        .join("palboo-launcher"))
}
pub fn shared_paths() -> Result<Paths> {
    Paths::new(Some(shared_root()?))
}
pub(crate) fn read_current() -> Result<Preferences> {
    read_preferences(&shared_root()?)
}
pub(crate) fn read(paths: &Paths) -> Result<Preferences> {
    read_preferences(&paths.root)
}
fn read_preferences(root: &Path) -> Result<Preferences> {
    let bytes = match std::fs::read(root.join("app-mode.json")) {
        Ok(bytes) => bytes,
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => {
            return Ok(Preferences::default());
        }
        Err(error) => return Err(error).context("无法读取 Palboo 运行模式"),
    };
    serde_json::from_slice(&bytes).context("运行模式配置无法读取，原数据已保留")
}
pub(crate) fn save(paths: &Paths, value: &Preferences) -> Result<()> {
    write_private(
        &paths.root.join("app-mode.json"),
        &serde_json::to_vec_pretty(value)?,
    )
}
pub(crate) fn mode_lock(paths: &Paths) -> Result<std::fs::File> {
    let file = std::fs::OpenOptions::new()
        .create(true)
        .truncate(false)
        .read(true)
        .write(true)
        .open(paths.root.join("app-mode.lock"))?;
    file.try_lock_exclusive()
        .context("正在启动或切换运行模式，请稍后再试")?;
    Ok(file)
}
pub(crate) fn release_executable(prefs: &Preferences) -> Result<PathBuf> {
    let current = std::env::current_exe()?;
    let path = if current.ends_with("Contents/MacOS/palboo") {
        current
    } else {
        prefs
            .executable
            .clone()
            .context("请先安装完整 Palboo.app")?
    };
    ensure!(
        path.ends_with("Contents/MacOS/palboo") && path.is_file(),
        "正式 App 不可用，请重新安装完整 Palboo.app"
    );
    Ok(path)
}
// 使用保存的安装位置，移动后的完整 App 则优先使用自身位置。
pub fn window_application() -> Result<Option<PathBuf>> {
    let current = std::env::current_exe()?;
    let executable = if current.ends_with("Contents/MacOS/palboo") {
        Some(current)
    } else {
        read(&shared_paths()?)?.executable
    };
    Ok(executable
        .filter(|path| path.ends_with("Contents/MacOS/palboo"))
        .and_then(|path| path.ancestors().nth(3).map(Path::to_path_buf)))
}

fn homebrew_stable_node(path: &Path, original: Option<&Path>) -> Option<PathBuf> {
    if path.file_name()?.to_str()? != "node" || path.parent()?.file_name()?.to_str()? != "bin" {
        return None;
    }
    let formula_dir = path.parent()?.parent()?.parent()?;
    let cellar = formula_dir.parent()?;
    if cellar.file_name()?.to_str()? != "Cellar" {
        return None;
    }
    let formula = formula_dir.file_name()?.to_str()?;
    if formula != "node" && !formula.starts_with("node@") {
        return None;
    }
    let prefix = cellar.parent()?;
    let formula_root = formula_dir.canonicalize().ok()?;
    let public = (formula == "node").then(|| prefix.join("bin/node"));
    let opt = prefix.join("opt").join(formula).join("bin/node");
    public.into_iter().chain([opt]).find(|candidate| {
        let Ok(target) = candidate.canonicalize() else {
            return false;
        };
        if let Some(original) = original {
            return target == original;
        }
        // After an upgrade the original binary may be gone. The public link can
        // now point to a different formula, so verify the surviving Cellar path.
        target.is_file()
            && target.ends_with("bin/node")
            && target.ancestors().nth(3) == Some(formula_root.as_path())
    })
}

fn resolve_node_path(path: &Path) -> Result<PathBuf> {
    let abs = if path.is_absolute() {
        path.to_path_buf()
    } else {
        std::env::current_dir()?.join(path)
    };
    match abs.canonicalize() {
        Ok(resolved) => {
            ensure!(resolved.is_file(), "Node.js 路径不是可执行文件");
            if let Some(stable) = homebrew_stable_node(&abs, Some(&resolved)) {
                return Ok(stable);
            }
            Ok(abs)
        }
        Err(error) => {
            if error.kind() == std::io::ErrorKind::NotFound
                && let Some(stable) = homebrew_stable_node(&abs, None)
            {
                return Ok(stable);
            }
            Err(error).context("Node.js 不可达，请重新选择或使用正式模式")
        }
    }
}

fn validate_development(prefs: &mut Preferences) -> Result<()> {
    crate::startup::phase("source");
    let source = prefs
        .source
        .as_ref()
        .context("请先选择 Palboo 源码目录")?
        .canonicalize()
        .context("开发源码目录不可达，请重新选择或使用正式模式")?;
    let package: Value = serde_json::from_slice(&std::fs::read(source.join("package.json"))?)?;
    ensure!(
        package["name"] == "palboo" && source.join("scripts/app-mode.mjs").is_file(),
        "请选择支持模式切换的 Palboo 源码目录"
    );
    if prefs.node.is_none() {
        prefs.node = find_node();
    }
    let node = resolve_node_path(prefs.node.as_ref().context("请填写 Node.js 程序路径")?)?;
    prefs.source = Some(source);
    prefs.node = Some(node);
    Ok(())
}
pub fn status(development: bool) -> Result<Value> {
    let prefs = read(&shared_paths()?)?;
    Ok(
        json!({"mode":if development { Mode::Development } else { Mode::Release },
        "preferredMode":prefs.mode,"revision":prefs.revision,"source":prefs.source,"node":prefs.node,
        "configured":prefs.source.is_some(),"releaseAvailable":release_executable(&prefs).is_ok()}),
    )
}

async fn cli(path: &Path, arguments: &[&str], defer: bool) -> Result<()> {
    let mut command = tokio::process::Command::new(path);
    command
        .arg("--native-desktop")
        .args(arguments)
        .env_remove("PALBOO_START_DISCONNECTED")
        .stdin(Stdio::null())
        .stdout(Stdio::null())
        .stderr(Stdio::piped());
    if defer {
        command.env("PALBOO_START_DISCONNECTED", "1");
    }
    command.kill_on_drop(true);
    let output = tokio::time::timeout(Duration::from_secs(150), command.output())
        .await
        .context("程序响应超时")??;
    ensure!(
        output.status.success(),
        "{}",
        String::from_utf8_lossy(&output.stderr).trim()
    );
    Ok(())
}
async fn dev(
    paths: &Paths,
    prefs: &Preferences,
    action: &str,
    connection: Option<&Value>,
) -> Result<Value> {
    let source = prefs.source.as_ref().context("开发源码未配置")?;
    // 原安装仍可正常退出旧 Dev；准备、唤起及注册活动来源须由新版入口处理。
    let adapter = if action == "stop" {
        source.join("scripts/app-mode.mjs")
    } else {
        let adapter = source.join("scripts/dev-native-mode.mjs");
        ensure!(
            adapter.is_file(),
            "开发来源仍是旧版本，请更新 Palboo 源码或切回正式模式。"
        );
        adapter
    };
    let input = paths
        .root
        .join(format!(".app-mode-{}.json", uuid::Uuid::new_v4()));
    write_private(
        &input,
        &serde_json::to_vec(&json!({"action":action,"connection":connection}))?,
    )?;
    let result_path = PathBuf::from(format!("{}.result", input.display()));
    let log_path = paths.root.join("app-mode.log");
    if !log_path.exists() {
        write_private(&log_path, b"")?;
    }
    let log = std::fs::OpenOptions::new().append(true).open(log_path)?;
    let mut command = tokio::process::Command::new(prefs.node.as_ref().context("Node.js 未配置")?);
    crate::startup::phase("development");
    command
        .arg(adapter)
        .arg(&input)
        .current_dir(source)
        .env_remove("PALBOO_START_DISCONNECTED")
        .env("PALBOO_HOME", release_paths(prefs)?.root)
        .stdin(Stdio::null())
        .stdout(log.try_clone()?)
        .stderr(log)
        .kill_on_drop(true);
    let output = tokio::time::timeout(Duration::from_secs(960), command.status())
        .await
        .context("开发环境准备超时")?;
    let result = std::fs::read(&result_path)
        .ok()
        .and_then(|bytes| serde_json::from_slice::<Value>(&bytes).ok());
    let _ = std::fs::remove_file(&input);
    let _ = std::fs::remove_file(result_path);
    let output = output.context("无法启动开发环境，请检查 Node.js 路径")?;
    let result = result.context("开发模式没有返回结果，请查看 app-mode.log")?;
    ensure!(
        output.success() && result.get("error").is_none(),
        "{}",
        result["error"].as_str().unwrap_or("开发模式操作失败")
    );
    Ok(result)
}
pub(crate) fn release_paths(prefs: &Preferences) -> Result<Paths> {
    match &prefs.release_data {
        Some(path) => Paths::new(Some(path.clone())),
        None => Paths::new(None),
    }
}
pub(crate) fn find_node() -> Option<PathBuf> {
    let mut candidates: Vec<PathBuf> =
        std::env::split_paths(&std::env::var_os("PATH").unwrap_or_default())
            .map(|p| p.join("node"))
            .collect();
    candidates.extend([
        PathBuf::from("/opt/homebrew/bin/node"),
        PathBuf::from("/usr/local/bin/node"),
    ]);
    candidates.into_iter().find(|path| path.is_file())
}
async fn release(
    paths: &Paths,
    executable: &Path,
    connection: Option<&Value>,
    cold: bool,
) -> Result<Value> {
    let data = release_paths(&read(paths)?)?;
    let paths = &data;
    let data_dir = paths.root.to_str().context("数据目录不是有效文本")?;
    if cold {
        cli(
            executable,
            &[
                "--data-dir",
                data_dir,
                "launch",
                "--no-open",
                "--restart-running",
            ],
            false,
        )
        .await?;
    } else {
        // Start disconnected so an old saved target cannot briefly take over another chat.
        cli(
            executable,
            &["--data-dir", data_dir, "start", "--port", "0", "--no-open"],
            true,
        )
        .await?;
        let runtime = Runtime::read(paths)?;
        if paths.load()?.performance.integration_enabled {
            if let Some(connection) = connection {
                runtime.request("connect", Some(connection.clone())).await?;
            } else {
                cli(
                    executable,
                    &["--data-dir", data_dir, "launch", "--no-open"],
                    false,
                )
                .await?;
            }
        }
    }
    let runtime = Runtime::read(paths)?;
    if paths.load()?.performance.integration_enabled {
        crate::startup::phase("workspace");
        wait_for_release(&runtime, connection, Duration::from_secs(20)).await?;
    }
    let presentation = if paths.load()?.performance.integration_enabled {
        runtime
            .request("features", Some(json!({"op":"state"})))
            .await?
    } else {
        Value::Null
    };
    Ok(
        json!({"url":format!("http://127.0.0.1:{}/#token={}", runtime.port,runtime.token), "paused":!paths.load()?.performance.integration_enabled,
            "mainManaged":presentation["mainManaged"] == true,"pid":presentation["mainWindow"]["pid"]}),
    )
}

pub(crate) async fn wait_for_release(
    runtime: &Runtime,
    connection: Option<&Value>,
    timeout: Duration,
) -> Result<()> {
    let connected = async {
        loop {
            let state = runtime.request("state", None).await?;
            if state["connection"]["status"] == "connected" {
                if let Some(expected) = connection {
                    ensure!(
                        state["connection"]["targetId"] == expected["targetId"]
                            && state["connection"]["endpoint"] == expected["endpoint"],
                        "正式模式连接目标不一致"
                    );
                }
                return Ok(());
            }
            tokio::time::sleep(Duration::from_millis(200)).await;
        }
    };
    tokio::time::timeout(timeout, connected)
        .await
        .context("正式模式连接超时，请检查 Codex 是否就绪；运行模式设置未更改")?
}

fn development_record(path: &Path) -> Result<Option<Value>> {
    let bytes = match std::fs::read(path) {
        Ok(bytes) => bytes,
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => return Ok(None),
        Err(error) => {
            return Err(error).with_context(|| {
                format!("开发运行记录无法读取，未更改运行模式：{}", path.display())
            });
        }
    };
    let value: Value = serde_json::from_slice(&bytes)
        .with_context(|| format!("开发运行记录无法读取，未更改运行模式：{}", path.display()))?;
    ensure!(
        value.is_object(),
        "开发运行记录无效，未更改运行模式：{}",
        path.display()
    );
    Ok(Some(value))
}

fn development_pid(record: &Value, path: &Path) -> Result<u64> {
    record["pid"]
        .as_u64()
        .filter(|pid| *pid > 0 && *pid <= i32::MAX as u64)
        .with_context(|| format!("开发进程记录无效，未更改运行模式：{}", path.display()))
}

fn development_path(record: &Value, key: &str, path: &Path) -> Result<Option<PathBuf>> {
    record
        .get(key)
        .map(|value| {
            value
                .as_str()
                .map(PathBuf::from)
                .filter(|path| path.is_absolute())
                .with_context(|| {
                    format!(
                        "开发路径记录无效，未更改运行模式：{} ({key})",
                        path.display()
                    )
                })
        })
        .transpose()
}

pub(crate) fn active_development_data(source: &Path) -> Result<Option<PathBuf>> {
    Ok(active_development_session(source)?.map(|(data, _)| data))
}

pub(crate) fn development_settings_session(source: &Path) -> Result<(PathBuf, Value)> {
    active_development_session(source)?.context("Palboo 开发后台未运行")
}

fn active_development_session(source: &Path) -> Result<Option<(PathBuf, Value)>> {
    let source = source.canonicalize().context("无法确认开发源码目录")?;
    let owner_path = source.join("target/dev/owner.json");
    let Some(owner) = development_record(&owner_path)? else {
        ensure!(
            development_record(&source.join("target/dev/session.json"))?.is_none(),
            "开发会话缺少归属，无法确认当前后台数据目录"
        );
        return Ok(None);
    };
    let pid = development_pid(&owner, &owner_path)?;
    let controller = development_path(&owner, "controller", &owner_path)?.unwrap_or(source);
    let session_path = controller.join("target/dev/session.json");
    let session = development_record(&session_path)?.context("开发会话尚未就绪，请稍后重试")?;
    ensure!(
        session["supervisorPid"].as_u64() == Some(pid)
            && development_path(&session, "controller", &session_path)?.as_deref()
                == Some(controller.as_path()),
        "开发会话已经变更，请稍后重试"
    );
    let active_source =
        development_path(&session, "source", &session_path)?.context("开发会话缺少当前源码目录")?;
    let runtime_data = development_path(&session, "runtime", &session_path)?
        .context("开发会话缺少后台数据目录")?;
    let active_owner_path = active_source.join("target/dev/owner.json");
    let active_owner =
        development_record(&active_owner_path)?.context("开发来源正在切换，请稍后重试")?;
    ensure!(
        development_pid(&active_owner, &active_owner_path)? == pid
            && development_path(&active_owner, "root", &active_owner_path)?.as_deref()
                == Some(active_source.as_path())
            && runtime_data == active_source.join("target/dev/real")
            && runtime_data.is_dir(),
        "无法确认当前开发后台数据目录，请稍后重试"
    );
    Ok(Some((runtime_data, session)))
}

pub(crate) async fn development_running(prefs: &Preferences) -> Result<bool> {
    let Some(source) = prefs.source.as_ref() else {
        return Ok(false);
    };
    let owner_path = source.join("target/dev/owner.json");
    let owner = development_record(&owner_path)?;
    let controller = owner
        .as_ref()
        .map(|owner| development_path(owner, "controller", &owner_path))
        .transpose()?
        .flatten()
        .unwrap_or_else(|| source.clone());
    let mut sources = BTreeSet::from([source.clone(), controller.clone()]);
    let mut pids = BTreeSet::new();
    for root in &sources {
        let path = root.join("target/dev/owner.json");
        if let Some(owner) = development_record(&path)? {
            pids.insert(development_pid(&owner, &path)?);
        }
    }
    // 交接期间 session 尚未发布；同一监督进程持有的 worktree 也可能已有后台。
    // 源码归档没有 .git 时只检查已记录来源；存在 Git 身份却无法枚举时不猜测退出。
    if controller
        .join(".git")
        .try_exists()
        .context("无法核对开发来源，未更改运行模式")?
    {
        let output = tokio::process::Command::new("git")
            .arg("-C")
            .arg(&controller)
            .args(["worktree", "list", "--porcelain", "-z"])
            .output()
            .await
            .context("无法核对开发 worktree，未更改运行模式")?;
        ensure!(
            output.status.success(),
            "无法核对开发 worktree，未更改运行模式"
        );
        let listing = std::str::from_utf8(&output.stdout)
            .context("开发 worktree 路径无法读取，未更改运行模式")?;
        for field in listing.split('\0') {
            let Some(root) = field.strip_prefix("worktree ") else {
                continue;
            };
            let root = PathBuf::from(root);
            ensure!(root.is_absolute(), "开发 worktree 路径无效，未更改运行模式");
            let path = root.join("target/dev/owner.json");
            if let Some(owner) = development_record(&path)?
                && pids.contains(&development_pid(&owner, &path)?)
            {
                development_path(&owner, "controller", &path)?;
                sources.insert(root);
            }
        }
    }
    let scripts: Vec<_> = sources
        .iter()
        .map(|root| root.join("scripts/dev.mjs"))
        .collect();
    let mut data_directories = BTreeSet::new();
    for root in &sources {
        data_directories.insert(root.join("target/dev/real"));
        let path = root.join("target/dev/session.json");
        if let Some(session) = development_record(&path)? {
            let data = development_path(&session, "runtime", &path)?.with_context(|| {
                format!(
                    "开发会话记录缺少后台身份，未更改运行模式：{}",
                    path.display()
                )
            })?;
            data_directories.insert(data);
        }
    }
    for data in data_directories {
        let path = data.join("runtime.json");
        if let Some(runtime) = development_record(&path)? {
            pids.insert(development_pid(&runtime, &path)?);
        }
    }
    let output = tokio::process::Command::new("/bin/ps")
        .args(["-axo", "pid=,command="])
        .output()
        .await?;
    ensure!(output.status.success(), "无法核对开发进程，未切换模式");
    Ok(String::from_utf8_lossy(&output.stdout).lines().any(|line| {
        let pid = line
            .split_whitespace()
            .next()
            .and_then(|pid| pid.parse::<u64>().ok());
        // 监督进程和关联后台均须退出；身份不明的存活 PID 也不能覆盖。
        pid.is_some_and(|pid| pids.contains(&pid))
            || scripts
                .iter()
                .any(|script| line.contains(script.to_string_lossy().as_ref()))
    }))
}
async fn switch(paths: &Paths, request: &Handover, progress: &Arc<RwLock<Value>>) -> Result<Value> {
    let old = read(paths)?;
    // The request records the actual serving mode. A failed cold recovery can leave
    // the saved preference different; revision remains the concurrent-write guard.
    ensure!(
        old.revision == request.update.expected_revision,
        "运行模式已被其他操作更改，请重新打开设置"
    );
    let mut next = old.clone();
    next.mode = request.update.mode;
    next.revision += 1;
    if request.update.source.is_some() {
        next.source = request.update.source.clone();
    }
    if request.update.node.is_some() {
        next.node = request.update.node.clone();
    }
    ensure!(
        request.previous != Mode::Development || old.source == next.source,
        "请先切回正式模式，再更换开发目录；worktree 可在开发来源页切换"
    );
    let executable = release_executable(&next)?;
    // Resolve every dependency before touching the currently running mode.
    cli(&executable, &["--version"], false).await?;
    if next.mode == Mode::Development {
        validate_development(&mut next)?;
        *progress.write().await = json!({"phase":"preparing","message":crate::i18n::text("正在编译开发源码，当前模式继续运行…", "Building development sources. The current mode stays active…")});
        dev(paths, &next, "prepare", None).await?;
    } else if request.previous == Mode::Development && development_running(&old).await? {
        let mut check = old.clone();
        validate_development(&mut check)?;
    }
    *progress.write().await = json!({"phase":"switching","message":crate::i18n::text("正在切换运行模式…", "Switching modes…")});
    let outcome = async {
        let value = if next.mode == Mode::Development {
            dev(paths, &next, "open", request.connection.as_ref()).await?
        } else {
            if request.previous == Mode::Development && development_running(&old).await? {
                dev(paths, &old, "stop", None).await?;
            }
            release(paths, &executable, request.connection.as_ref(), false).await?
        };
        next.executable = Some(executable.clone());
        save(paths, &next)?;
        Ok::<Value, anyhow::Error>(value)
    }
    .await;
    match outcome {
        Ok(value) => Ok(value),
        Err(error) => {
            let rollback = if request.previous == Mode::Development {
                if let Ok(runtime) = Runtime::read(&release_paths(&old)?) {
                    let _ = runtime.request("disconnect", Some(json!({}))).await;
                }
                dev(paths, &old, "open", request.connection.as_ref()).await
            } else {
                if next.mode == Mode::Development {
                    let _ = dev(paths, &next, "stop", None).await;
                }
                release(paths, &executable, request.connection.as_ref(), false).await
            };
            match rollback {
                Ok(value) => {
                    let message = format!("{error}；已恢复原模式。");
                    *progress.write().await =
                        json!({"phase":"failed","message":message,"url":value["url"]});
                    bail!("{message}")
                }
                Err(restore) => bail!("{error}；原模式恢复失败：{restore}。配置和数据已保留。"),
            }
        }
    }
}

pub async fn begin(
    update: Update,
    previous: Mode,
    connection: Option<Value>,
    return_url: String,
) -> Result<Value> {
    let paths = shared_paths()?;
    let prefs = read(&paths)?;
    let executable = release_executable(&prefs)?;
    let request = paths
        .root
        .join(format!(".app-switch-{}.json", uuid::Uuid::new_v4()));
    write_private(
        &request,
        &serde_json::to_vec(&Handover {
            update,
            previous,
            connection,
            return_url,
            language: Some(crate::i18n::text("zh-CN", "en").into()),
        })?,
    )?;
    let mut command = std::process::Command::new(executable);
    command
        .env_remove("PALBOO_START_DISCONNECTED")
        .arg("--data-dir")
        .arg(&paths.root)
        .args(["app-mode", "worker", "--request"])
        .arg(&request)
        .stdin(Stdio::null())
        .stdout(Stdio::null())
        .stderr(Stdio::null());
    lifecycle::detach(&mut command);
    let mut child = command.spawn()?;
    let ready = PathBuf::from(format!("{}.ready", request.display()));
    for _ in 0..100 {
        if let Ok(bytes) = std::fs::read(&ready) {
            let _ = std::fs::remove_file(&ready);
            let value: Value = serde_json::from_slice(&bytes)?;
            ensure!(value.get("error").is_none(), "{}", value["error"]);
            return Ok(value);
        }
        if child.try_wait()?.is_some() {
            bail!("切换进程未能启动，当前模式保持不变");
        }
        tokio::time::sleep(Duration::from_millis(50)).await;
    }
    bail!("切换进程准备超时，请稍后重试")
}

async fn worker(paths: &Paths, file: &Path) -> Result<()> {
    let ready = PathBuf::from(format!("{}.ready", file.display()));
    let guard = match mode_lock(paths) {
        Ok(guard) => guard,
        Err(error) => {
            write_private(
                &ready,
                &serde_json::to_vec(&json!({"error":error.to_string()}))?,
            )?;
            return Err(error);
        }
    };
    let request: Handover = serde_json::from_slice(&std::fs::read(file)?)?;
    if let Some(language) = &request.language {
        crate::i18n::set_language(language);
    }
    let _ = std::fs::remove_file(file);
    crate::app_transition::run(
        &ready,
        &request.return_url,
        request.language.as_deref(),
        "正在切换运行模式…",
        "Switching modes…",
        guard,
        |progress| {
            let request = &request;
            async move { switch(paths, request, &progress).await }
        },
    )
    .await
}

pub async fn run(data_paths: &Paths, command: Command) -> Result<()> {
    let control = shared_paths()?;
    let paths = &control;
    match command {
        Command::Worker { request } => worker(paths, &request).await,
        Command::Status => {
            println!("{}", serde_json::to_string(&read(paths)?)?);
            Ok(())
        }
        Command::InstallGuard { executable, data } => {
            use std::io::{BufRead, Write};
            let _guard = mode_lock(paths)?;
            println!("ready");
            std::io::stdout().flush()?;
            for line in std::io::stdin().lock().lines() {
                match line?.as_str() {
                    "commit" => {
                        let mut prefs = read(paths)?;
                        ensure!(
                            executable.ends_with("Contents/MacOS/palboo") && executable.is_file(),
                            "安装程序未就绪"
                        );
                        prefs.executable = Some(executable.clone());
                        prefs.release_data = Some(data.clone());
                        prefs.revision += 1;
                        save(paths, &prefs)?;
                        println!("committed");
                        std::io::stdout().flush()?;
                    }
                    "quit" => break,
                    _ => bail!("未知安装操作"),
                }
            }
            Ok(())
        }
        Command::Quit { expected_pid } => {
            let _guard = mode_lock(paths)?;
            let mut prefs = read(paths)?;
            let data = match prefs.mode {
                Mode::Release => release_paths(&prefs)?,
                Mode::Development => {
                    validate_development(&mut prefs)?;
                    let source = prefs.source.as_ref().context("未登记开发来源")?;
                    Paths::new(Some(
                        active_development_data(source)?.context("开发会话已结束")?,
                    ))?
                }
            };
            let runtime = Runtime::read(&data)?;
            ensure!(
                expected_pid > 0 && runtime.pid == expected_pid && runtime.alive().await,
                "Palboo 后台已变化，未退出其他实例"
            );
            if prefs.mode == Mode::Development {
                dev(
                    paths,
                    &prefs,
                    "stop",
                    Some(&json!({"expectedBackendPid":expected_pid})),
                )
                .await?;
            } else {
                lifecycle::stop_runtime(&data, &runtime).await?;
            }
            Ok(())
        }
        Command::Recover => {
            let _guard = mode_lock(paths)?;
            let mut prefs = read(paths)?;
            ensure!(
                !development_running(&prefs).await?,
                "开发进程仍在运行，请恢复源码或 Node.js 后从设置切换；未强制停止进程"
            );
            let executable = release_executable(&prefs)?;
            let value = release(paths, &executable, None, true).await?;
            prefs.mode = Mode::Release;
            prefs.revision += 1;
            prefs.executable = Some(executable);
            save(paths, &prefs)?;
            println!("{value}");
            Ok(())
        }
        Command::Bind => {
            let _guard = mode_lock(paths)?;
            let mut prefs = read(paths)?;
            prefs.release_data = Some(data_paths.root.clone());
            prefs.executable = Some(release_executable(&prefs)?);
            prefs.revision += 1;
            save(paths, &prefs)
        }
        Command::Register {
            source,
            node,
            active,
        } => {
            let _guard = mode_lock(paths)?;
            let old = read(paths)?;
            let mut prefs = old.clone();
            prefs.release_data = Some(data_paths.root.clone());
            prefs.revision += 1;
            prefs.source = Some(source);
            prefs.node = Some(node);
            validate_development(&mut prefs)?;
            let old_source = old
                .source
                .as_ref()
                .map(|path| path.canonicalize().unwrap_or_else(|_| path.clone()));
            if old_source != prefs.source {
                ensure!(
                    !development_running(&old).await?,
                    "原开发会话仍在运行，请先正常退出；worktree 请在开发来源页切换，未更改登记来源"
                );
            }
            prefs.executable = Some(release_executable(&prefs)?);
            if active {
                dev(paths, &prefs, "status", None).await?;
                prefs.mode = Mode::Development;
            }
            save(paths, &prefs)
        }
        Command::Launch => {
            crate::startup::phase("preparing");
            let _guard = mode_lock(paths)?;
            let mut prefs = read(paths)?;
            crate::startup::mode(prefs.mode == Mode::Development);
            let executable = release_executable(&prefs)?;
            let mut value = if prefs.mode == Mode::Development {
                validate_development(&mut prefs)?;
                dev(paths, &prefs, "open", None).await?
            } else {
                release(paths, &executable, None, true).await?
            };
            prefs.executable = Some(executable);
            save(paths, &prefs)?;
            value["mode"] = json!(prefs.mode);
            println!("{value}");
            Ok(())
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use axum::{Json, Router, routing::get};
    use tokio::sync::Notify;

    #[tokio::test]
    async fn release_waits_for_connection_and_rejects_other_targets_and_timeout() {
        let state = Arc::new(RwLock::new(json!({"connection":{"status":"connecting"}})));
        let observed = Arc::new(Notify::new());
        let view = state.clone();
        let signal = observed.clone();
        let listener = tokio::net::TcpListener::bind(("127.0.0.1", 0))
            .await
            .unwrap();
        let port = listener.local_addr().unwrap().port();
        let router = Router::new().route(
            "/api/state",
            get(move || {
                let view = view.clone();
                let signal = signal.clone();
                async move {
                    let result = view.read().await.clone();
                    signal.notify_one();
                    Json(result)
                }
            }),
        );
        let server = tokio::spawn(async move { axum::serve(listener, router).await.unwrap() });
        let runtime = Arc::new(Runtime {
            native_desktop: true,
            pid: 0,
            port,
            token: "test".into(),
            version: "test".into(),
            executable: PathBuf::new(),
        });
        let waiting = {
            let runtime = runtime.clone();
            tokio::spawn(
                async move { wait_for_release(&runtime, None, Duration::from_secs(3)).await },
            )
        };
        observed.notified().await;
        assert!(
            !waiting.is_finished(),
            "HTTP availability must not finish the connection handoff"
        );
        *state.write().await = json!({"connection":{"status":"connected","endpoint":"http://127.0.0.1:1","targetId":"expected"}});
        waiting.await.unwrap().unwrap();
        for endpoint in ["http://127.0.0.1:1", "http://127.0.0.1:2"] {
            for target in ["expected", "other"] {
                let expected = json!({"endpoint": endpoint, "targetId": target});
                let result =
                    wait_for_release(&runtime, Some(&expected), Duration::from_secs(1)).await;
                if endpoint.ends_with(":1") && target == "expected" {
                    result.unwrap();
                } else {
                    assert!(result.unwrap_err().to_string().contains("目标不一致"));
                }
            }
        }
        *state.write().await = json!({"connection":{"status":"connecting"}});
        let error = wait_for_release(&runtime, None, Duration::from_millis(80))
            .await
            .unwrap_err()
            .to_string();
        assert!(error.contains("连接超时"));
        assert!(!error.contains("恢复"));
        server.abort();
    }

    #[test]
    fn node_recovery_selects_only_a_matching_homebrew_formula() {
        use std::os::unix::fs::symlink;
        let dir = tempfile::tempdir().unwrap();
        let brew = dir.path();
        let selected = brew.join("Cellar/node/2/bin/node");
        let foreign = brew.join("Cellar/node@22/1/bin/node");
        let removed = brew.join("Cellar/node/1/bin/node");
        let public = brew.join("bin/node");
        let opt = brew.join("opt/node/bin/node");
        for executable in [&selected, &foreign] {
            std::fs::create_dir_all(executable.parent().unwrap()).unwrap();
            std::fs::write(executable, b"fixture").unwrap();
        }
        for link in [&public, &opt] {
            std::fs::create_dir_all(link.parent().unwrap()).unwrap();
        }
        for public_target in [None, Some(&selected), Some(&foreign)] {
            for opt_target in [None, Some(&selected), Some(&foreign)] {
                for (link, target) in [(&public, public_target), (&opt, opt_target)] {
                    if link.is_symlink() {
                        std::fs::remove_file(link).unwrap();
                    }
                    if let Some(target) = target {
                        symlink(target, link).unwrap();
                    }
                }
                let stable = if public_target == Some(&selected) {
                    Some(&public)
                } else if opt_target == Some(&selected) {
                    Some(&opt)
                } else {
                    None
                };
                assert_eq!(
                    resolve_node_path(&selected).unwrap(),
                    *stable.unwrap_or(&selected)
                );
                assert_eq!(resolve_node_path(&removed).ok().as_ref(), stable);
            }
        }
    }

    #[test]
    fn node_path_resolution_preserves_symlinks_and_recovers_stale_homebrew_cellar() {
        use std::os::unix::fs::symlink;

        let dir = tempfile::tempdir().unwrap();
        let brew = dir.path().join("brew");
        let cellar_current = brew.join("Cellar/node/26.13.1/bin");
        let cellar_other = brew.join("Cellar/node/26.12.0/bin");
        let cellar_v22 = brew.join("Cellar/node@22/22.16.0/bin");
        let bin_dir = brew.join("bin");
        let opt_dir = brew.join("opt");
        for path in [
            &cellar_current,
            &cellar_other,
            &cellar_v22,
            &bin_dir,
            &opt_dir,
        ] {
            std::fs::create_dir_all(path).unwrap();
        }
        let current_node = cellar_current.join("node");
        let other_node = cellar_other.join("node");
        let v22_node = cellar_v22.join("node");
        for file in [&current_node, &other_node, &v22_node] {
            std::fs::write(file, b"#!/bin/sh\n").unwrap();
        }
        let bin_node = bin_dir.join("node");
        symlink("../Cellar/node/26.13.1/bin/node", &bin_node).unwrap();
        symlink("../Cellar/node@22/22.16.0", opt_dir.join("node@22")).unwrap();

        assert_eq!(resolve_node_path(&bin_node).unwrap(), bin_node);
        assert_eq!(resolve_node_path(&current_node).unwrap(), bin_node);
        assert_eq!(resolve_node_path(&other_node).unwrap(), other_node);

        let stale_cellar = brew.join("Cellar/node/26.7.0/bin/node");
        assert_eq!(resolve_node_path(&stale_cellar).unwrap(), bin_node);

        let stale_v22 = brew.join("Cellar/node@22/22.14.0/bin/node");
        assert_eq!(
            resolve_node_path(&stale_v22).unwrap(),
            opt_dir.join("node@22/bin/node")
        );

        let missing = dir.path().join("missing/bin/node");
        assert!(
            resolve_node_path(&missing)
                .unwrap_err()
                .to_string()
                .contains("Node.js 不可达")
        );
        let dangling = dir.path().join("dangling-node");
        symlink(dir.path().join("gone"), &dangling).unwrap();
        assert!(
            resolve_node_path(&dangling)
                .unwrap_err()
                .to_string()
                .contains("Node.js 不可达")
        );
        assert!(
            resolve_node_path(&bin_dir)
                .unwrap_err()
                .to_string()
                .contains("Node.js 路径不是可执行文件")
        );
    }
}
