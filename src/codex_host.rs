// [INPUT]: CodexHost 官方安装、runtime descriptor、共享 Host 身份、Palboo 配置、控制器兼容缓存和宿主发现。
// [OUTPUT]: 安装/运行身份、只读预览、启停及冷启动；冷启动只读核验，宿主退出后按归属正常关闭共享后台，不删除上游记录或终止未知进程；更新/回退先验证控制器再选择版本。
// [POS]: 独立后台功能适配；开关不退出当前会话，显式重启由独立协调进程接续；不复制上游业务或进入面板布局。
// [PROTOCOL]: 变更时同步 codex_host/AGENTS.md。
mod controller;
pub(crate) mod direct;
mod direct_session;
pub(crate) mod native_cli;
mod native_host;
pub(crate) mod readiness;
pub(crate) mod restart;
pub(crate) mod shared_host;
mod title_compat;
mod update;
use crate::{
    config::{Paths, write_private},
    state::App,
};
use anyhow::{Context, Result, bail, ensure};
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use std::{
    path::{Path, PathBuf},
    process::Stdio,
    time::Duration,
};
use tokio::process::Command;

#[derive(Clone, Copy, Debug, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum StartupUpdate {
    Off,
    #[default]
    Notify,
    Automatic,
}

#[derive(Clone, Debug, Default, Serialize, Deserialize)]
#[serde(default, rename_all = "camelCase")]
pub struct Options {
    pub enabled: bool,
    pub executable: Option<PathBuf>,
    pub revision: u64,
    pub previous_executable: Option<PathBuf>,
    pub startup_update: StartupUpdate,
}
#[derive(Deserialize)]
struct Descriptor {
    schema_version: u32,
    launcher_pid: u32,
    control_port: u16,
    nonce: String,
}
#[derive(Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Running {
    pub pid: u32,
    pub executable: PathBuf,
}

impl Running {
    pub(crate) fn matches_installation(&self, executable: &Path) -> bool {
        std::fs::canonicalize(executable)
            .ok()
            .is_some_and(|selected| {
                std::fs::canonicalize(&self.executable).is_ok_and(|actual| selected == actual)
            })
    }

    pub(crate) fn managed_by(&self, paths: &Paths) -> bool {
        let mut records = vec![paths.root.join("codex-host-owned.json")];
        if crate::assets::development().is_some() {
            records.extend(std::env::var_os("PALBOO_DEV_CODEX_HOST_OWNER").map(PathBuf::from));
        }
        records.into_iter().any(|path| {
            std::fs::read(path)
                .ok()
                .and_then(|bytes| serde_json::from_slice::<Self>(&bytes).ok())
                .as_ref()
                == Some(self)
        })
    }
}

pub fn executable(options: &Options) -> Option<PathBuf> {
    options.executable.clone().or_else(|| {
        let path = PathBuf::from("/Applications/codexhost.app/Contents/MacOS/codexhost");
        path.is_file().then_some(path)
    })
}
pub async fn output(program: &Path, args: &[&str], timeout: Duration) -> Result<String> {
    let mut cmd = Command::new(program);
    cmd.args(args).stdin(Stdio::null()).kill_on_drop(true);
    let out = tokio::time::timeout(timeout, cmd.output())
        .await
        .context("CodexHost 操作超时")??;
    ensure!(
        out.status.success(),
        "CodexHost 操作失败：{}",
        String::from_utf8_lossy(&out.stderr).trim()
    );
    Ok(String::from_utf8_lossy(&out.stdout).trim().to_owned())
}
fn resource_root(path: &Path) -> Result<PathBuf> {
    let path = std::fs::canonicalize(path).context("CodexHost 安装路径无效")?;
    let directory = path.parent().context("CodexHost 安装路径无效")?;
    let root = directory.parent().context("CodexHost 安装路径无效")?;
    Ok(if directory.file_name().is_some_and(|v| v == "MacOS") {
        root.join("Resources")
    } else {
        root.to_path_buf()
    })
}
pub async fn version(path: &Path) -> Result<String> {
    ensure!(path.is_file(), "CodexHost 程序不存在");
    let metadata: Value = serde_json::from_slice(&std::fs::read(
        resource_root(path)?.join("app/codexhost-distribution.json"),
    )?)
    .context("无法读取 CodexHost 版本")?;
    ensure!(
        metadata["schemaVersion"] == 1,
        "CodexHost 安装元数据版本不支持"
    );
    let version = metadata["version"]
        .as_str()
        .context("CodexHost 版本信息无效")?;
    update::version_tuple(version)?;
    Ok(version.into())
}
pub async fn running() -> Result<Option<Running>> {
    if let Some(running) = direct::running().await? {
        return Ok(Some(running));
    }
    upstream_running().await
}

async fn upstream_running() -> Result<Option<Running>> {
    let root = dirs::data_local_dir()
        .context("无法找到应用数据目录")?
        .join("codexhost");
    let bytes = match std::fs::read(root.join("desktop-runtime-v1.json")) {
        Ok(bytes) => bytes,
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => return Ok(None),
        Err(e) => return Err(e.into()),
    };
    let record: Descriptor = serde_json::from_slice(&bytes).context("CodexHost 运行记录无效")?;
    ensure!(
        record.schema_version == 1
            && record.launcher_pid > 0
            && record.control_port > 0
            && record.nonce.len() == 32
            && record.nonce.bytes().all(|b| b.is_ascii_hexdigit()),
        "CodexHost 运行身份无法确认"
    );
    let out = Command::new("/bin/ps")
        .args(["-p", &record.launcher_pid.to_string(), "-o", "comm="])
        .output()
        .await?;
    if !out.status.success() {
        return Ok(None);
    }
    let path = PathBuf::from(String::from_utf8_lossy(&out.stdout).trim());
    ensure!(
        path.file_name().and_then(|v| v.to_str()) == Some("codexhost") && path.is_file(),
        "CodexHost 进程身份无法确认"
    );
    version(&path).await?;
    let listening = Command::new("/usr/sbin/lsof")
        .args([
            "-nP",
            &format!("-iTCP:{}", record.control_port),
            "-sTCP:LISTEN",
            "-t",
        ])
        .output()
        .await?;
    let controller = resource_root(&path)?.join("app/desktop-controller.mjs");
    let mut verified = false;
    for pid in String::from_utf8_lossy(&listening.stdout).lines() {
        if pid.parse::<u32>().is_err() {
            continue;
        }
        let details = output(
            Path::new("/bin/ps"),
            &["-p", pid, "-o", "ppid=,args="],
            Duration::from_secs(3),
        )
        .await?;
        if let Some((parent, args)) = details.split_once(char::is_whitespace)
            && parent.parse::<u32>().ok() == Some(record.launcher_pid)
            && (args.contains(controller.to_string_lossy().as_ref())
                || controller::matches_running(&controller, args))
        {
            verified = true;
        }
    }
    ensure!(verified, "CodexHost 控制端口未就绪或身份不符");
    Ok(Some(Running {
        pid: record.launcher_pid,
        executable: path,
    }))
}
pub async fn status(paths: &Paths, options: &Options) -> Result<Value> {
    status_with_running(paths, options, running().await).await
}
async fn status_with_running(
    paths: &Paths,
    options: &Options,
    running: Result<Option<Running>>,
) -> Result<Value> {
    let executable = executable(options);
    let mut error = if options.enabled {
        direct::native_fallback(paths)?
            .map(|(_, reason)| format!("Codex 已以官方模式打开；CodexHost 未接入：{reason}"))
    } else {
        None
    };
    let installed = if let Some(path) = &executable {
        match version(path).await {
            Ok(v) => Some(v),
            Err(e) => {
                error = Some(e.to_string());
                None
            }
        }
    } else {
        None
    };
    let running = match running {
        Ok(v) => v,
        Err(e) => {
            error = Some(e.to_string());
            None
        }
    };
    let running_version = if let Some(record) = &running {
        match version(&record.executable).await {
            Ok(v) => Some(v),
            Err(e) => {
                error = Some(e.to_string());
                None
            }
        }
    } else {
        None
    };
    let owned = running
        .as_ref()
        .is_some_and(|record| record.managed_by(paths));
    let same_installation = running.as_ref().is_some_and(|record| {
        executable
            .as_ref()
            .is_some_and(|selected| record.matches_installation(selected))
    });
    let state = if error.is_some() {
        "error"
    } else if running.is_some() {
        if !options.enabled {
            "pendingDisable"
        } else if running_version != installed || !same_installation {
            "pendingUpdate"
        } else {
            "running"
        }
    } else if !options.enabled {
        "disabled"
    } else if executable.is_none() {
        "notInstalled"
    } else {
        "pendingEnable"
    };
    let can_restore = if let Some(previous) = &options.previous_executable {
        version(previous)
            .await
            .and_then(|v| update::version_tuple(&v))
            .is_ok_and(|v| v >= update::version_tuple(update::BASELINE).unwrap())
    } else {
        false
    };
    Ok(
        json!({"enabled":options.enabled,"revision":options.revision,"startupUpdate":options.startup_update,"state":state,"executable":executable,
        "version":installed,"runningVersion":running_version,"runningExecutable":running.map(|v|v.executable),"managed":owned,"error":error,"baseline":update::BASELINE,"canRestore":can_restore,"restart":restart::status(paths)}),
    )
}

// This function never asks the upstream launcher to take over a live ordinary Desktop.
// lifecycle performs any explicitly requested restart using Palboo's existing policy first.
pub async fn prepare(
    options: &Options,
    app: Option<&Path>,
) -> Result<(PathBuf, PathBuf, Option<PathBuf>, Option<PathBuf>)> {
    let executable = executable(options).context("未安装 CodexHost，请在设置中安装")?;
    let installed = update::version_tuple(&version(&executable).await?)?;
    ensure!(
        installed >= update::version_tuple(update::BASELINE)?,
        "请先将 CodexHost 更新到 {} 或更新版本",
        update::BASELINE
    );
    let inspected = output(&executable, &["inspect"], Duration::from_secs(10)).await?;
    let desktop = inspected
        .lines()
        .find_map(|line| line.strip_prefix("desktop_executable="))
        .map(PathBuf::from)
        .context("无法识别 CodexHost 目标程序")?;
    if let Some(app) = app {
        ensure!(
            std::fs::canonicalize(app)? == std::fs::canonicalize(&desktop)?,
            "CodexHost 不支持此自定义 Codex 路径"
        );
    }
    let node = if installed >= (0, 17, 0)
        && desktop
            .parent()
            .is_some_and(|directory| directory.join("../Resources/cua_node/bin/node").is_file())
    {
        // Let the upstream launcher select Desktop's signed runtime.
        None
    } else {
        let node = find_node().context("CodexHost 需要 Node.js 22 或更新版本")?;
        let node_version = output(&node, &["--version"], Duration::from_secs(5)).await?;
        ensure!(
            update::version_tuple(node_version.trim_start_matches('v'))?.0 >= 22,
            "需要 Node.js 22 或更新版本"
        );
        Some(node)
    };
    let controller = controller::prepare(&executable, installed, &desktop, node.as_deref()).await?;
    Ok((executable, desktop, node, controller))
}

fn process_alive(pid: u32) -> Result<bool> {
    ensure!(
        pid > 0 && pid <= i32::MAX as u32,
        "CodexHost 进程编号无效，记录已保留"
    );
    crate::host::process_running(pid).context("无法确认 CodexHost 进程状态，记录已保留")
}

enum PreflightState {
    Ready,
    Busy(&'static str),
}

fn inspect_controller_records(
    descriptor_path: &Path,
    store_lock: &Path,
    installation: Option<&Path>,
) -> Result<PreflightState> {
    let read = |path: &Path| -> Result<Option<Vec<u8>>> {
        match std::fs::read(path) {
            Ok(bytes) => Ok(Some(bytes)),
            Err(error) if error.kind() == std::io::ErrorKind::NotFound => Ok(None),
            Err(error) => Err(error.into()),
        }
    };
    let descriptor_bytes = read(descriptor_path)?;
    let lock_bytes = read(store_lock)?;
    let descriptor = descriptor_bytes
        .as_deref()
        .map(serde_json::from_slice::<Descriptor>)
        .transpose()
        .context("CodexHost 运行记录损坏，未清理")?;
    if let Some(record) = &descriptor {
        ensure!(
            record.schema_version == 1
                && record.control_port > 0
                && record.nonce.len() == 32
                && record.nonce.bytes().all(|b| b.is_ascii_hexdigit()),
            "CodexHost 运行身份无法确认，未清理"
        );
        if process_alive(record.launcher_pid)? {
            return Ok(PreflightState::Busy(
                "CodexHost 启动器仍在运行，请等待正常退出后重试",
            ));
        }
    }
    if let Some(busy) = lock_bytes
        .as_deref()
        .map(|bytes| -> Result<Option<&'static str>> {
            let value: Value =
                serde_json::from_slice(bytes).context("CodexHost 存储锁损坏，未清理")?;
            let pid = value["pid"]
                .as_u64()
                .and_then(|pid| u32::try_from(pid).ok())
                .context("CodexHost 存储锁身份无法确认，未清理")?;
            if process_alive(pid)? {
                let owned = installation
                    .map(|executable| shared_host::owns_store_lock(executable, store_lock, pid))
                    .transpose()?
                    .unwrap_or(false);
                if !owned && process_alive(pid)? {
                    return Ok(Some(
                        "CodexHost 存储锁仍由活动进程持有，请等待正常退出后重试",
                    ));
                }
            }
            Ok(None)
        })
        .transpose()?
        .flatten()
    {
        return Ok(PreflightState::Busy(busy));
    }
    // 无法从旧记录证明仍监听的进程归属，不接管或终止它。
    // 只检查端口，不清理外部记录或终止进程。
    if let Some(record) = &descriptor {
        match std::net::TcpListener::bind(("127.0.0.1", record.control_port)) {
            Ok(_port) => {}
            Err(error) if error.kind() == std::io::ErrorKind::AddrInUse => {
                return Ok(PreflightState::Busy(
                    "CodexHost 控制端口仍被占用，运行记录已保留",
                ));
            }
            Err(error) => {
                return Err(error).context("CodexHost 控制端口仍被占用，运行记录已保留");
            }
        }
    }
    // 记录由上游写入，Palboo 没有其互斥锁。即使 PID 已退出，按路径删除也
    // 可能撞上另一启动器刚写入的新记录；旧记录的恢复留给记录所属的启动器。
    Ok(PreflightState::Ready)
}

fn check_controller_records(
    descriptor_path: &Path,
    store_lock: &Path,
    installation: Option<&Path>,
) -> Result<()> {
    match inspect_controller_records(descriptor_path, store_lock, installation)? {
        PreflightState::Ready => Ok(()),
        PreflightState::Busy(message) => bail!("{message}"),
    }
}

async fn wait_for_controller_records(
    descriptor_path: &Path,
    store_lock: &Path,
    installation: Option<&Path>,
    timeout: Duration,
) -> Result<()> {
    let deadline = tokio::time::Instant::now() + timeout;
    loop {
        match inspect_controller_records(descriptor_path, store_lock, installation)? {
            PreflightState::Ready => return Ok(()),
            PreflightState::Busy(message) => {
                if tokio::time::Instant::now() >= deadline {
                    bail!("{message}");
                }
                tokio::time::sleep(Duration::from_millis(200)).await;
            }
        }
    }
}

fn controller_record_paths() -> Result<(PathBuf, PathBuf)> {
    let descriptor = dirs::data_local_dir()
        .context("无法找到应用数据目录")?
        .join("codexhost/desktop-runtime-v1.json");
    let store_lock = dirs::home_dir()
        .context("无法找到用户目录")?
        .join(".codexhost/mapping-store/store.lock");
    Ok((descriptor, store_lock))
}

#[allow(dead_code)]
fn check_controller_state(executable: &Path) -> Result<()> {
    let (descriptor, store_lock) = controller_record_paths()?;
    check_controller_records(&descriptor, &store_lock, Some(executable))
}

async fn wait_for_controller_state(executable: &Path, timeout: Duration) -> Result<()> {
    let (descriptor, store_lock) = controller_record_paths()?;
    wait_for_controller_records(&descriptor, &store_lock, Some(executable), timeout).await
}

fn uses_direct_launch(version: (u64, u64, u64)) -> bool {
    matches!(version, (0, 18..=20, _))
}

pub async fn launch(paths: &Paths, options: &Options, app: Option<&Path>) -> Result<String> {
    ensure!(options.enabled, "CodexHost 尚未启用");
    let (executable, desktop, node, controller) = prepare(options, app).await?;
    let lock_root = dirs::data_local_dir()
        .context("无法找到应用数据目录")?
        .join("palboo");
    std::fs::create_dir_all(&lock_root)?;
    let lock = std::fs::OpenOptions::new()
        .create(true)
        .truncate(false)
        .read(true)
        .write(true)
        .open(lock_root.join("codex-host-launch.lock"))?;
    fs2::FileExt::try_lock_exclusive(&lock)
        .context("另一个 Palboo 正在启动 CodexHost，请稍后重试")?;
    if crate::host::desktop_process(&desktop)?.is_some() {
        ensure!(
            running().await?.is_some(),
            "启用 CodexHost 需要重开 Codex；开关已保存，请结束当前任务后重新打开 Palboo"
        );
        return ready_endpoint(&desktop).await;
    }
    let preflight_deadline = tokio::time::Instant::now() + Duration::from_secs(5);
    loop {
        let remaining = preflight_deadline.saturating_duration_since(tokio::time::Instant::now());
        wait_for_controller_state(&executable, remaining).await?;
        // Refuse to start a second controller if a previous one is still shutting down.
        if running().await?.is_none() {
            break;
        }
        ensure!(
            tokio::time::Instant::now() < preflight_deadline,
            "CodexHost 控制器仍在退出，请稍后重试"
        );
        tokio::time::sleep(Duration::from_millis(200)).await;
    }
    if uses_direct_launch(update::version_tuple(&version(&executable).await?)?) {
        return direct::launch(paths, options, &desktop).await;
    }
    let log_path = paths.root.join("codex-host.log");
    if !log_path.exists() {
        write_private(&log_path, b"")?;
    }
    let log = std::fs::OpenOptions::new().append(true).open(&log_path)?;
    let mut trace = crate::startup::Trace::new(&log_path);
    let mut command = std::process::Command::new(&executable);
    // 此入口只打开桌面，避免上游顺带启动或替换其他安装的活动 Web 服务。
    command.arg("launch").env("CODEXHOST_WEB_SERVICE", "0");
    if std::env::var_os("PALBOO_STARTUP_PROGRESS").is_some() {
        command.env("CODEXHOST_STARTUP_TRACE", "1");
    }
    if let Some(controller) = controller {
        command.arg("--desktop-controller").arg(controller);
    }
    if let Some(node) = node {
        command.arg("--node").arg(node);
    }
    command
        .stdin(Stdio::null())
        .stdout(log.try_clone()?)
        .stderr(log);
    use std::os::unix::process::CommandExt;
    command.process_group(0);
    crate::startup::phase("opening");
    let mut child = command.spawn().context("无法启动 CodexHost")?;
    for _ in 0..120 {
        tokio::time::sleep(Duration::from_millis(250)).await;
        trace.poll(&log_path);
        if let Some(code) = child.try_wait()? {
            bail!("CodexHost 启动失败（{code}），请查看 codex-host.log");
        }
        if let Ok(Some(record)) = running().await
            && record.pid == child.id()
            && let Ok(endpoint) = ready_endpoint(&desktop).await
        {
            write_private(
                &paths.root.join("codex-host-owned.json"),
                &serde_json::to_vec(&record)?,
            )?;
            return Ok(endpoint);
        }
    }
    bail!("CodexHost 尚未就绪，请检查 codex-host.log；未结束正在启动的会话")
}
pub async fn ready_endpoint(desktop: &Path) -> Result<String> {
    let pid = crate::host::desktop_process(desktop)?.context("Codex 尚未启动")?;
    let endpoint = crate::host::process_debug_endpoint(pid)?.context("Codex 调试端口尚未就绪")?;
    ensure!(
        !crate::cdp::discover(&endpoint, false).await?.is_empty(),
        "Codex 页面尚未就绪"
    );
    Ok(endpoint)
}
pub fn find_node() -> Option<PathBuf> {
    find_tool("node")
}
pub fn find_tool(name: &str) -> Option<PathBuf> {
    let mut paths: Vec<PathBuf> =
        std::env::split_paths(&std::env::var_os("PATH").unwrap_or_default()).collect();
    paths.extend([
        PathBuf::from("/opt/homebrew/bin"),
        PathBuf::from("/usr/local/bin"),
    ]);
    paths
        .into_iter()
        .map(|p| p.join(name))
        .find(|p| p.is_file())
}
impl App {
    pub(crate) async fn check_codex_host_on_startup(&self) -> Result<()> {
        {
            let _guard = self.codex_host_operation.lock().await;
            self.cleanup_codex_host_versions().await;
        }
        let options = self.config.lock().await.codex_host.clone();
        if !options.enabled || options.startup_update == StartupUpdate::Off {
            return Ok(());
        }
        let Some(path) = executable(&options) else {
            return Ok(());
        };
        let current = version(&path).await?;
        let release = update::check().await?;
        let latest = release["version"].as_str().context("官方版本信息无效")?;
        self.apply_startup_update(&options, &current, latest).await
    }

    async fn apply_startup_update(
        &self,
        options: &Options,
        current: &str,
        latest: &str,
    ) -> Result<()> {
        if update::version_tuple(latest)? <= update::version_tuple(current)? {
            return Ok(());
        }
        let _guard = self.codex_host_operation.lock().await;
        if self.config.lock().await.codex_host.revision != options.revision
            || restart::busy(&self.paths)
            || *self.closing.borrow()
        {
            return Ok(());
        }
        match options.startup_update {
            StartupUpdate::Off => Ok(()),
            StartupUpdate::Notify => update::notify(latest).await,
            StartupUpdate::Automatic => {
                let candidate = update::version_tuple(latest)?;
                ensure!(
                    candidate < (0, 18, 0) || uses_direct_launch(candidate),
                    "CodexHost {latest} 尚未验证原生工具兼容，已保留当前版本"
                );
                self.install_codex_host(options.revision, latest).await
            }
        }
    }

    pub(crate) async fn codex_host_agents(&self) -> Result<Value> {
        let client = self.desktop_client().await.context("尚未连接 Codex")?;
        let snapshot = client
            .evaluate_with_timeout(
                include_str!("../ui/codex/codex-host-preview.js").into(),
                Duration::from_secs(3),
            )
            .await?;
        ensure!(
            self.desktop_client()
                .await
                .is_some_and(|active| std::sync::Arc::ptr_eq(&client, &active)),
            "Codex 连接已变化，请重试"
        );
        Ok(snapshot)
    }

    pub(crate) async fn codex_host_status(&self) -> Result<Value> {
        let options = self.config.lock().await.codex_host.clone();
        status(&self.paths, &options).await
    }

    pub(crate) async fn codex_host_command(
        self: &std::sync::Arc<Self>,
        input: Value,
    ) -> Result<Value> {
        let _guard = self.codex_host_operation.lock().await;
        let options = self.config.lock().await.codex_host.clone();
        ensure!(!restart::busy(&self.paths), "Codex 正在重启，请稍后再操作");
        match input["op"].as_str() {
            Some("restart" | "restart-disabled") => {
                restart::schedule(self, &input).await?;
            }
            Some("check-update") => return update::check().await,
            Some("set-enabled") => {
                let enabled = input["enabled"].as_bool().context("缺少开关状态")?;
                self.save_codex_host(&input, |o| {
                    o.enabled = enabled;
                })
                .await?;
            }
            Some("set-startup-update") => {
                let mode = serde_json::from_value(input["startupUpdate"].clone())
                    .context("CodexHost 启动更新选项无效")?;
                self.save_codex_host(&input, |o| o.startup_update = mode)
                    .await?;
            }
            Some("install") => {
                ensure!(
                    input["expectedRevision"].as_u64() == Some(options.revision),
                    "CodexHost 设置已更新，请刷新后重试"
                );
                let version = input["version"].as_str().context("缺少安装版本")?;
                self.install_codex_host(options.revision, version).await?;
            }
            Some("restore") => {
                let previous = options
                    .previous_executable
                    .clone()
                    .context("没有可恢复的版本")?;
                let mut restored = options.clone();
                restored.executable = Some(previous.clone());
                prepare(&restored, None).await?;
                self.save_codex_host(&input, |o| {
                    o.previous_executable = o.executable.clone();
                    o.executable = Some(previous);
                })
                .await?;
                self.cleanup_codex_host_versions().await;
            }
            Some("start") => {
                ensure!(
                    input["expectedRevision"].as_u64() == Some(options.revision),
                    "CodexHost 设置已更新，请刷新后重试"
                );
                ensure!(
                    crate::assets::development().is_none(),
                    "Dev 已绑定当前 Codex；请结束任务后通过 Dev 启动入口应用更改"
                );
                let endpoint = launch(&self.paths, &options, None).await?;
                self.connect(Some(endpoint), None).await?;
            }
            _ => bail!("未知 CodexHost 操作"),
        }
        if !matches!(input["op"].as_str(), Some("restart" | "restart-disabled")) {
            restart::clear(&self.paths)?;
        }
        let options = self.config.lock().await.codex_host.clone();
        status(&self.paths, &options).await
    }
    async fn install_codex_host(&self, revision: u64, version: &str) -> Result<()> {
        let result = async {
            let path = update::install(&self.paths, version).await?;
            let mut candidate = self.config.lock().await.codex_host.clone();
            candidate.executable = Some(path.clone());
            prepare(&candidate, None).await?;
            self.save_codex_host(&json!({"expectedRevision": revision}), |o| {
                let current = executable(o);
                let same = current.as_ref().is_some_and(|current| {
                    current == &path
                        || std::fs::canonicalize(current).is_ok_and(|current| {
                            std::fs::canonicalize(&path).is_ok_and(|next| current == next)
                        })
                });
                let original = self
                    .paths
                    .root
                    .join("codex-host-versions")
                    .join(version)
                    .join("node_modules/@codexhost/cli-darwin-arm64/bin/codexhost");
                let same_release =
                    current.as_ref() == Some(&original) && o.previous_executable.is_some();
                if !same && !same_release {
                    o.previous_executable = current;
                }
                o.executable = Some(path);
            })
            .await
        }
        .await;
        self.cleanup_codex_host_versions().await;
        result
    }
    async fn cleanup_codex_host_versions(&self) {
        let options = self.config.lock().await.codex_host.clone();
        if let Err(error) = update::cleanup(&self.paths, &options).await {
            tracing::warn!(%error, "CodexHost 版本清理未完成，将在下次启动或更新时重试");
        }
    }
    async fn save_codex_host(
        &self,
        input: &Value,
        change: impl FnOnce(&mut Options),
    ) -> Result<()> {
        let mut config = self.config.lock().await;
        ensure!(
            input["expectedRevision"].as_u64() == Some(config.codex_host.revision),
            "CodexHost 设置已更新，请刷新后重试"
        );
        let mut next = config.clone();
        change(&mut next.codex_host);
        next.codex_host.revision += 1;
        self.paths.save(&next)?;
        *config = next;
        Ok(())
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn direct_launch_covers_verified_host_series() {
        for version in [
            (0, 18, 0),
            (0, 18, 3),
            (0, 19, 0),
            (0, 19, 1),
            (0, 20, 0),
            (0, 20, 1),
        ] {
            assert!(uses_direct_launch(version), "{version:?}");
        }
        for version in [(0, 17, 2), (0, 21, 0), (1, 18, 0)] {
            assert!(!uses_direct_launch(version), "{version:?}");
        }
    }

    #[test]
    fn controller_preflight_preserves_all_external_records() {
        let dir = tempfile::tempdir().unwrap();
        let descriptor = dir.path().join("runtime.json");
        let lock = dir.path().join("store.lock");
        let mut child = std::process::Command::new("/usr/bin/true").spawn().unwrap();
        let dead = child.id();
        child.wait().unwrap();
        assert!(!process_alive(dead).unwrap());
        let listener = std::net::TcpListener::bind(("127.0.0.1", 0)).unwrap();
        let port = listener.local_addr().unwrap().port();
        drop(listener);
        let record = |pid| {
            json!({"schema_version":1,"launcher_pid":pid,
            "control_port":port,"nonce":"00000000000000000000000000000000"})
            .to_string()
        };
        let assert_preserved = |runtime: &str, owner: &str| {
            std::fs::write(&descriptor, runtime).unwrap();
            std::fs::write(&lock, owner).unwrap();
            assert!(check_controller_records(&descriptor, &lock, None).is_err());
            assert_eq!(std::fs::read_to_string(&descriptor).unwrap(), runtime);
            assert_eq!(std::fs::read_to_string(&lock).unwrap(), owner);
        };
        let stale_lock = json!({"pid":dead}).to_string();
        let active_lock = json!({"pid":std::process::id()}).to_string();
        assert_preserved(&record(std::process::id()), &stale_lock);
        assert_preserved(&record(dead), &active_lock);
        assert_preserved("{incomplete", &stale_lock);
        assert_preserved(&record(dead), "{incomplete");
        assert_preserved(&record(dead), "{\"pid\":-1}");
        assert_preserved(&record(dead), "{\"pid\":0}");
        // Keep the port free above so it cannot mask the process/record checks.
        let listener = std::net::TcpListener::bind(("127.0.0.1", port)).unwrap();
        assert_preserved(&record(dead), &stale_lock);
        drop(listener);
        check_controller_records(&descriptor, &lock, None).unwrap();
        assert_eq!(std::fs::read_to_string(&descriptor).unwrap(), record(dead));
        assert_eq!(std::fs::read_to_string(&lock).unwrap(), stale_lock);
        std::fs::remove_file(&descriptor).unwrap();
        // A missing descriptor cannot make an active storage lock stale.
        std::fs::write(&lock, &active_lock).unwrap();
        assert!(check_controller_records(&descriptor, &lock, None).is_err());
        assert_eq!(std::fs::read_to_string(&lock).unwrap(), active_lock);
        std::fs::write(&lock, &stale_lock).unwrap();
        check_controller_records(&descriptor, &lock, None).unwrap();
        assert_eq!(std::fs::read_to_string(&lock).unwrap(), stale_lock);
    }

    #[tokio::test]
    async fn wait_for_controller_records_waits_for_exiting_lock_holder_and_fails_fast_on_corruption()
    {
        let dir = tempfile::tempdir().unwrap();
        let descriptor = dir.path().join("runtime.json");
        let lock = dir.path().join("store.lock");

        std::fs::write(&lock, "{incomplete").unwrap();
        let started = std::time::Instant::now();
        assert!(
            wait_for_controller_records(&descriptor, &lock, None, Duration::from_secs(5))
                .await
                .is_err()
        );
        assert!(started.elapsed() < Duration::from_secs(1));

        let mut child = std::process::Command::new("/bin/sleep")
            .arg("0.3")
            .spawn()
            .unwrap();
        let lock_body = json!({"pid": child.id()}).to_string();
        std::fs::write(&lock, &lock_body).unwrap();
        wait_for_controller_records(&descriptor, &lock, None, Duration::from_secs(3))
            .await
            .unwrap();
        assert_eq!(std::fs::read_to_string(&lock).unwrap(), lock_body);
        let _ = child.wait();

        let mut zombie = std::process::Command::new("/usr/bin/true").spawn().unwrap();
        let zpid = zombie.id();
        let deadline = std::time::Instant::now() + Duration::from_secs(2);
        while std::time::Instant::now() < deadline {
            if !process_alive(zpid).unwrap() {
                break;
            }
            std::thread::sleep(Duration::from_millis(10));
        }
        assert!(!process_alive(zpid).unwrap());
        std::fs::write(&lock, json!({"pid": zpid}).to_string()).unwrap();
        check_controller_records(&descriptor, &lock, None).unwrap();
        let _ = zombie.wait();
    }
    use std::os::unix::fs::PermissionsExt;

    pub(super) fn fixture_install(root: &Path, version: &str, desktop: &Path) -> PathBuf {
        std::fs::create_dir_all(root.join("bin")).unwrap();
        std::fs::create_dir_all(root.join("app")).unwrap();
        let executable = root.join("bin/codexhost");
        std::fs::write(
            &executable,
            format!("#!/bin/sh\n[ \"$1\" = inspect ] || exit 1\nprintf '%s\\n' 'desktop_executable={}'\n", desktop.display()),
        )
        .unwrap();
        std::fs::set_permissions(&executable, std::fs::Permissions::from_mode(0o700)).unwrap();
        std::fs::write(
            root.join("app/codexhost-distribution.json"),
            json!({"schemaVersion": 1, "version": version}).to_string(),
        )
        .unwrap();
        executable
    }

    #[tokio::test]
    async fn automatic_update_selects_validated_version_for_next_launch_and_preserves_rollback() {
        let dir = tempfile::tempdir().unwrap();
        let paths = Paths::new(Some(dir.path().into())).unwrap();
        let desktop = paths.root.join("Desktop.app/Contents/MacOS/Codex");
        let node = desktop
            .parent()
            .unwrap()
            .join("../Resources/cua_node/bin/node");
        std::fs::create_dir_all(desktop.parent().unwrap()).unwrap();
        std::fs::create_dir_all(node.parent().unwrap()).unwrap();
        std::fs::write(&node, []).unwrap();
        let previous = fixture_install(&paths.root.join("previous"), "0.16.1", &desktop);
        let obsolete = paths.root.join("codex-host-versions/0.10.2");
        std::fs::create_dir_all(&obsolete).unwrap();
        let root = paths
            .root
            .join("codex-host-versions/0.17.0/node_modules/@codexhost/cli-darwin-arm64");
        let updated = fixture_install(&root, "0.17.0", &desktop);
        let config = crate::config::Config {
            codex_host: Options {
                enabled: true,
                executable: Some(previous.clone()),
                startup_update: StartupUpdate::Automatic,
                ..Options::default()
            },
            ..Default::default()
        };
        let options = config.codex_host.clone();
        let app = App::new(paths.clone(), config, None, true);
        std::fs::write(root.join("app/codexhost-distribution.json"), b"invalid").unwrap();
        assert!(
            app.apply_startup_update(&options, "0.16.1", "0.17.0")
                .await
                .is_err()
        );
        assert_eq!(
            app.config.lock().await.codex_host.executable.as_ref(),
            Some(&previous)
        );
        fixture_install(&root, "0.17.0", &desktop);
        app.apply_startup_update(&options, "0.16.1", "0.17.0")
            .await
            .unwrap();
        let saved = paths.load().unwrap().codex_host;
        assert_eq!(saved.executable.as_ref(), Some(&updated));
        assert_eq!(saved.previous_executable, Some(previous));
        assert_eq!(saved.revision, 1);
        assert!(!obsolete.exists());
        app.install_codex_host(1, "0.17.0").await.unwrap();
        assert_eq!(
            paths.load().unwrap().codex_host.previous_executable,
            saved.previous_executable
        );
        assert_eq!(
            prepare(&saved, None).await.unwrap(),
            (updated, desktop, None, None)
        );
        assert!(!paths.root.join("codex-host.log").exists());
        app.apply_startup_update(&options, "0.16.1", "0.18.0")
            .await
            .unwrap();
        assert_eq!(paths.load().unwrap().codex_host.revision, 2);
    }

    #[tokio::test]
    async fn automatic_update_does_not_select_an_unverified_native_launch_series() {
        let dir = tempfile::tempdir().unwrap();
        let paths = Paths::new(Some(dir.path().into())).unwrap();
        let config = crate::config::Config {
            codex_host: Options {
                enabled: true,
                executable: Some(paths.root.join("selected/codexhost")),
                previous_executable: Some(paths.root.join("rollback/codexhost")),
                startup_update: StartupUpdate::Automatic,
                revision: 7,
                ..Options::default()
            },
            ..Default::default()
        };
        paths.save(&config).unwrap();
        let before = serde_json::to_value(&config.codex_host).unwrap();
        let options = config.codex_host.clone();
        let app = App::new(paths.clone(), config, None, true);
        for candidate in ["0.21.0", "1.0.0"] {
            let error = app
                .apply_startup_update(&options, "0.20.0", candidate)
                .await
                .unwrap_err();
            assert!(error.to_string().contains("尚未验证原生工具兼容"));
            assert_eq!(
                serde_json::to_value(&app.config.lock().await.codex_host).unwrap(),
                before
            );
            assert_eq!(
                serde_json::to_value(paths.load().unwrap().codex_host).unwrap(),
                before
            );
            assert!(!paths.root.join("codex-host-versions").exists());
        }
    }

    #[tokio::test]
    async fn incompatible_controller_update_keeps_selected_version_and_rollback() {
        let dir = tempfile::tempdir().unwrap();
        let paths = Paths::new(Some(dir.path().into())).unwrap();
        let desktop = paths.root.join("Desktop.app/Contents/MacOS/Codex");
        let node = desktop
            .parent()
            .unwrap()
            .join("../Resources/cua_node/bin/node");
        std::fs::create_dir_all(node.parent().unwrap()).unwrap();
        std::fs::write(&node, []).unwrap();
        let previous = fixture_install(&paths.root.join("previous"), "0.17.1", &desktop);
        let target = paths
            .root
            .join("codex-host-versions/0.17.2/node_modules/@codexhost/cli-darwin-arm64");
        fixture_install(&target, "0.17.2", &desktop);
        std::fs::write(
            target.join("app/desktop-controller.mjs"),
            "// changed upstream structure",
        )
        .unwrap();
        let config = crate::config::Config {
            codex_host: Options {
                enabled: true,
                executable: Some(previous.clone()),
                previous_executable: Some(paths.root.join("older/bin/codexhost")),
                startup_update: StartupUpdate::Automatic,
                revision: 7,
            },
            ..Default::default()
        };
        let options = config.codex_host.clone();
        let app = App::new(paths.clone(), config, None, true);
        assert!(
            app.apply_startup_update(&options, "0.17.1", "0.17.2")
                .await
                .is_err()
        );
        let current = app.config.lock().await.codex_host.clone();
        assert_eq!(current.executable, options.executable);
        assert_eq!(current.previous_executable, options.previous_executable);
        assert_eq!(current.revision, 7);
        assert_eq!(version(&previous).await.unwrap(), "0.17.1");
        assert!(!target.exists());
        assert!(!paths.root.join("codex-host.log").exists());
    }

    #[tokio::test]
    async fn updates_rotate_one_rollback_and_startup_cleans_even_when_disabled() {
        let dir = tempfile::tempdir().unwrap();
        let paths = Paths::new(Some(dir.path().into())).unwrap();
        let desktop = paths.root.join("Desktop.app/Contents/MacOS/Codex");
        let node = desktop
            .parent()
            .unwrap()
            .join("../Resources/cua_node/bin/node");
        std::fs::create_dir_all(node.parent().unwrap()).unwrap();
        std::fs::write(&node, []).unwrap();
        let installations: Vec<_> = ["0.17.0", "0.16.2", "0.16.1"]
            .iter()
            .map(|version| {
                fixture_install(
                    &paths.root.join(format!(
                        "codex-host-versions/{version}/node_modules/@codexhost/cli-darwin-arm64"
                    )),
                    version,
                    &desktop,
                )
            })
            .collect();
        let app = App::new(
            paths.clone(),
            crate::config::Config {
                codex_host: Options {
                    executable: Some(installations[2].clone()),
                    startup_update: StartupUpdate::Off,
                    ..Default::default()
                },
                ..Default::default()
            },
            None,
            true,
        );
        app.install_codex_host(0, "0.16.2").await.unwrap();
        assert!(installations[1].exists());
        assert!(installations[2].exists());
        // 下一版本是在上次清理后下载的。
        let updated = fixture_install(
            &paths
                .root
                .join("codex-host-versions/0.17.0/node_modules/@codexhost/cli-darwin-arm64"),
            "0.17.0",
            &desktop,
        );
        app.install_codex_host(1, "0.17.0").await.unwrap();
        assert!(!installations[2].exists());
        assert!(installations[1].exists());
        assert!(updated.exists());
        app.codex_host_command(json!({"op":"restore","expectedRevision":2}))
            .await
            .unwrap();
        let restored = paths.load().unwrap().codex_host;
        assert_eq!(restored.executable, Some(installations[1].clone()));
        assert_eq!(restored.previous_executable, Some(updated.clone()));
        let stale = paths.root.join("codex-host-versions/0.10.2");
        std::fs::create_dir_all(&stale).unwrap();
        app.check_codex_host_on_startup().await.unwrap();
        assert!(!stale.exists());
        assert!(installations[1].exists());
        assert!(updated.exists());
        assert!(!paths.root.join("codex-host.log").exists());
    }

    #[tokio::test]
    async fn switches_preserve_legacy_config_and_do_not_launch_or_change_other_features() {
        let temp = tempfile::tempdir().unwrap();
        let paths = Paths::new(Some(temp.path().into())).unwrap();
        std::fs::write(paths.config(), br#"{"codexHost":{"enabled":false,"revision":7,"executable":"/tmp/retained-codexhost"},"stepwise":{"enabled":true,"maxItems":2},"customRetained":{"value":42}}"#).unwrap();
        let config = paths.load().unwrap();
        assert_eq!(config.codex_host.revision, 7);
        assert_eq!(config.codex_host.startup_update, StartupUpdate::Notify);
        let app = App::new(paths.clone(), config, None, true);
        let before = app.settings().await;
        app.codex_host_command(json!({"op":"set-enabled","enabled":true,"expectedRevision":7}))
            .await
            .unwrap();
        let saved = paths.load().unwrap();
        assert!(saved.codex_host.enabled);
        assert_eq!(saved.codex_host.revision, 8);
        assert_eq!(
            saved.codex_host.executable.unwrap(),
            PathBuf::from("/tmp/retained-codexhost")
        );
        assert_eq!(saved.extra["customRetained"]["value"], 42);
        assert_eq!(app.settings().await, before);
        assert!(!paths.root.join("codex-host.log").exists());
        assert!(!paths.root.join("codex-host-restart.json").exists());
        assert!(
            app.codex_host_command(
                json!({"op":"set-enabled","enabled":false,"expectedRevision":7})
            )
            .await
            .is_err()
        );
        app.codex_host_command(json!({"op":"set-enabled","enabled":false,"expectedRevision":8}))
            .await
            .unwrap();
        assert!(!paths.load().unwrap().codex_host.enabled);
        let status = app
            .codex_host_command(json!({
                "op":"set-startup-update","startupUpdate":"automatic","expectedRevision":9
            }))
            .await
            .unwrap();
        assert_eq!(status["startupUpdate"], "automatic");
        assert_eq!(
            paths.load().unwrap().codex_host.startup_update,
            StartupUpdate::Automatic
        );
        assert!(!paths.load().unwrap().codex_host.enabled);
        assert!(!paths.root.join("codex-host-versions").exists());
    }

    #[tokio::test]
    async fn status_distinguishes_selected_installation_from_running_process() {
        let dir = tempfile::tempdir().unwrap();
        let paths = Paths::new(Some(dir.path().join("buddy"))).unwrap();
        let mut installs = Vec::new();
        for name in ["original", "selected"] {
            let root = dir.path().join(name);
            std::fs::create_dir_all(root.join("bin")).unwrap();
            std::fs::create_dir_all(root.join("app")).unwrap();
            let executable = root.join("bin/codexhost");
            std::fs::write(&executable, b"not executable").unwrap();
            std::fs::write(
                root.join("app/codexhost-distribution.json"),
                br#"{"schemaVersion":1,"version":"0.10.2"}"#,
            )
            .unwrap();
            installs.push(executable);
        }
        let running = Running {
            pid: 1,
            executable: installs[0].clone(),
        };
        assert!(!running.managed_by(&paths));
        write_private(
            &paths.root.join("codex-host-owned.json"),
            &serde_json::to_vec(&running).unwrap(),
        )
        .unwrap();
        assert!(running.managed_by(&paths));
        assert!(!running.matches_installation(&installs[1]));
        let mut options = Options {
            enabled: true,
            executable: Some(installs[1].clone()),
            ..Options::default()
        };
        let snapshot = status_with_running(&paths, &options, Ok(Some(running.clone())))
            .await
            .unwrap();
        assert_eq!(snapshot["version"], snapshot["runningVersion"]);
        assert_eq!(snapshot["state"], "pendingUpdate");
        assert_eq!(snapshot["managed"], true);
        assert_ne!(snapshot["executable"], snapshot["runningExecutable"]);

        let alias = dir.path().join("codexhost-link");
        std::os::unix::fs::symlink(&installs[0], &alias).unwrap();
        options.executable = Some(alias);
        let snapshot = status_with_running(&paths, &options, Ok(Some(running.clone())))
            .await
            .unwrap();
        assert_eq!(snapshot["state"], "running");
        assert_eq!(snapshot["version"], "0.10.2");

        options.enabled = false;
        assert_eq!(
            status_with_running(&paths, &options, Ok(Some(running.clone())))
                .await
                .unwrap()["state"],
            "pendingDisable"
        );
        assert_eq!(
            status_with_running(&paths, &options, Ok(None))
                .await
                .unwrap()["state"],
            "disabled"
        );
        let unknown =
            status_with_running(&paths, &options, Err(anyhow::anyhow!("unknown protocol")))
                .await
                .unwrap();
        assert_eq!(unknown["state"], "error");
        assert_eq!(unknown["error"], "unknown protocol");

        // A process can outlive its installation; a failed metadata read is not a disabled state.
        options.executable = Some(installs[1].clone());
        std::fs::remove_file(dir.path().join("original/app/codexhost-distribution.json")).unwrap();
        let missing = status_with_running(&paths, &options, Ok(Some(running)))
            .await
            .unwrap();
        assert_eq!(missing["state"], "error");
        assert!(!missing["error"].is_null());
    }

    #[tokio::test]
    async fn reads_native_distribution_without_executing_the_launcher() {
        let dir = tempfile::tempdir().unwrap();
        for layout in ["npm", "codexhost.app/Contents"] {
            let root = dir.path().join(layout);
            let bin = root.join(if layout == "npm" { "bin" } else { "MacOS" });
            let resources = if layout == "npm" {
                root.clone()
            } else {
                root.join("Resources")
            };
            std::fs::create_dir_all(&bin).unwrap();
            std::fs::create_dir_all(resources.join("app")).unwrap();
            // Deliberately not executable: version reads cannot start or restart the host.
            let executable = bin.join("codexhost");
            std::fs::write(&executable, b"not executable").unwrap();
            let metadata = resources.join("app/codexhost-distribution.json");
            std::fs::write(&metadata, br#"{"schemaVersion":1,"version":"0.10.2"}"#).unwrap();
            assert_eq!(version(&executable).await.unwrap(), "0.10.2");
            std::fs::write(&metadata, br#"{"schemaVersion":2,"version":"0.10.2"}"#).unwrap();
            assert!(version(&executable).await.is_err());
        }
    }
}
