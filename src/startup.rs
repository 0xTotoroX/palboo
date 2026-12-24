// [INPUT]: App 启动器创建的私有事件文件和本次启动阶段。
// [OUTPUT]: best-effort phase；追加固定阶段、时间及受限实际模式，按单次请求核验启动器的重开答复，不记录日志正文、配置或凭据。
// [POS]: Swift / Rust / Dev 共用的短期启动反馈；普通进度丢失不阻塞，已委托的确认失联时不授权重开。
// [PROTOCOL]: 变更时更新此头部，然后检查 AGENTS.md。
use std::{
    fs::OpenOptions,
    io::Write,
    os::unix::fs::{MetadataExt, OpenOptionsExt},
    path::{Path, PathBuf},
    sync::Mutex,
    time::{SystemTime, UNIX_EPOCH},
};
static ATTACHED: Mutex<Option<PathBuf>> = Mutex::new(None);

fn validate_progress(path: &Path) -> anyhow::Result<()> {
    let parent = path
        .parent()
        .ok_or_else(|| anyhow::anyhow!("无效的反馈路径"))?;
    anyhow::ensure!(
        path.file_name().is_some_and(|v| v == "events.jsonl")
            && parent
                .file_name()
                .is_some_and(|v| v.to_string_lossy().starts_with("palboo-startup-"))
            && parent.parent().map(std::fs::canonicalize).transpose()?
                == Some(std::fs::canonicalize(std::env::temp_dir())?),
        "无效的反馈路径"
    );
    let directory = std::fs::symlink_metadata(parent)?;
    anyhow::ensure!(
        directory.is_dir()
            && directory.uid() == unsafe { libc::geteuid() }
            && directory.mode() & 0o077 == 0,
        "反馈目录不可用"
    );
    let metadata = std::fs::symlink_metadata(path)?;
    anyhow::ensure!(
        metadata.is_file()
            && metadata.uid() == unsafe { libc::geteuid() }
            && metadata.mode() & 0o077 == 0
            && metadata.len() < 262_144,
        "反馈文件不可用"
    );
    Ok(())
}

pub(crate) fn attach(path: &Path) -> anyhow::Result<()> {
    validate_progress(path)?;
    *ATTACHED.lock().unwrap() = Some(path.to_owned());
    phase("backend");
    Ok(())
}

pub fn phase(name: &str) {
    report(
        name,
        (name == "backend").then(|| {
            if crate::assets::development().is_some() {
                "development"
            } else {
                "release"
            }
        }),
    );
}

pub(crate) fn mode(development: bool) {
    report(
        "mode",
        Some(if development {
            "development"
        } else {
            "release"
        }),
    );
}

fn report(name: &str, mode: Option<&str>) {
    let attached = ATTACHED.lock().unwrap().clone();
    if let Some(file) =
        attached.or_else(|| std::env::var_os("PALBOO_STARTUP_PROGRESS").map(PathBuf::from))
    {
        let _ = append_event(&file, name, mode, None);
    }
}

#[cfg(test)]
fn append(path: &Path, name: &str) -> std::io::Result<()> {
    append_event(path, name, None, None)
}

fn append_event(
    path: &Path,
    name: &str,
    mode: Option<&str>,
    request: Option<uuid::Uuid>,
) -> std::io::Result<()> {
    if !path.is_absolute() || !valid_phase(name) {
        return Ok(());
    }
    let mut file = OpenOptions::new()
        .append(true)
        .custom_flags(libc::O_NOFOLLOW | libc::O_NONBLOCK)
        .open(path)?;
    let metadata = file.metadata()?;
    if !metadata.is_file()
        || metadata.uid() != unsafe { libc::geteuid() }
        || metadata.mode() & 0o077 != 0
        || metadata.len() >= 262_144
    {
        return Ok(());
    }
    let at = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .unwrap_or_default()
        .as_millis();
    let pid = std::process::id();
    let mode = match mode {
        Some("development") => ",\"mode\":\"development\"",
        Some("release") => ",\"mode\":\"release\"",
        _ => "",
    };
    let request = request
        .map(|id| format!(",\"request\":\"{id}\""))
        .unwrap_or_default();
    let event = format!("{{\"phase\":\"{name}\",\"atMs\":{at},\"pid\":{pid}{mode}{request}}}\n");
    // 单次 O_APPEND 写入，允许 Rust 和 Dev 在同一启动链上依次报告。
    file.write_all(event.as_bytes())
}

// 仅新 App 声明答复能力。旧启动器及直接 CLI 保留原生对话框。
pub(crate) fn confirm_restart() -> anyhow::Result<Option<bool>> {
    let Some(pid) = std::env::var_os("PALBOO_STARTUP_LAUNCHER_PID") else {
        return Ok(None);
    };
    let file = PathBuf::from(
        std::env::var_os("PALBOO_STARTUP_PROGRESS")
            .ok_or_else(|| anyhow::anyhow!("启动确认通道不可用"))?,
    );
    let launcher = crate::host::ProcessIdentity::read(pid.to_string_lossy().parse()?)?
        .ok_or_else(|| anyhow::anyhow!("启动器已退出"))?;
    ask_launcher(&file, &launcher, std::time::Duration::from_secs(120)).map(Some)
}

fn ask_launcher(
    path: &Path,
    launcher: &crate::host::ProcessIdentity,
    timeout: std::time::Duration,
) -> anyhow::Result<bool> {
    use std::io::{Read, Seek, SeekFrom};
    validate_progress(path)?;
    let mut file = OpenOptions::new()
        .read(true)
        .custom_flags(libc::O_NOFOLLOW | libc::O_NONBLOCK)
        .open(path)?;
    let offset = file.seek(SeekFrom::End(0))?;
    anyhow::ensure!(offset < 262_144 - 1024, "启动确认通道已满");
    let request = uuid::Uuid::new_v4();
    append_event(path, "confirmation", None, Some(request))?;
    let request = request.to_string();
    let deadline = std::time::Instant::now() + timeout;
    // 重试共用事件文件。只接受本次请求之后由原启动器写入的完整答复。
    let mut bytes = Vec::new();
    while std::time::Instant::now() < deadline {
        let meta = file.metadata()?;
        if meta.nlink() == 0 || meta.len() > 262_144 || !launcher.alive()? {
            return Ok(false);
        }
        if meta.len() > offset + bytes.len() as u64 {
            Read::by_ref(&mut file)
                .take(262_144 - offset - bytes.len() as u64)
                .read_to_end(&mut bytes)?;
            for line in bytes
                .split_inclusive(|b| *b == b'\n')
                .filter(|line| line.ends_with(b"\n"))
            {
                let Ok(event) = serde_json::from_slice::<serde_json::Value>(line) else {
                    continue;
                };
                if event["phase"] == "restart-answer"
                    && event["pid"] == launcher.pid
                    && event["request"] == request
                {
                    return Ok(event["approved"] == true);
                }
            }
        }
        std::thread::sleep(std::time::Duration::from_millis(100));
    }
    Ok(false)
}

fn valid_phase(name: &str) -> bool {
    matches!(
        name,
        "mode"
            | "backend"
            | "supervisor"
            | "exit-start"
            | "exit-tasks"
            | "exit-connection"
            | "exit-backend"
            | "exit-failed"
            | "exit-cancelled"
            | "preparing"
            | "source"
            | "development"
            | "tools"
            | "checking"
            | "web"
            | "build"
            | "confirmation"
            | "closing"
            | "opening"
            | "host"
            | "connecting"
            | "workspace"
            | "presenting"
    )
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::{
        fs,
        os::unix::fs::{PermissionsExt, symlink},
    };

    #[test]
    fn attaching_a_live_launcher_rejects_other_files_and_symlinks() {
        let root = tempfile::Builder::new()
            .prefix("palboo-startup-")
            .tempdir()
            .unwrap();
        fs::set_permissions(root.path(), fs::Permissions::from_mode(0o700)).unwrap();
        let file = root.path().join("events.jsonl");
        fs::write(&file, b"").unwrap();
        fs::set_permissions(&file, fs::Permissions::from_mode(0o600)).unwrap();
        attach(&file).unwrap();
        let event: serde_json::Value =
            serde_json::from_str(fs::read_to_string(&file).unwrap().trim()).unwrap();
        assert_eq!(event["phase"], "backend");
        assert_eq!(event["pid"], std::process::id());
        assert_eq!(event["mode"], "release");
        assert!(attach(&root.path().join("other.json")).is_err());
        fs::remove_file(&file).unwrap();
        let target = root.path().join("target");
        fs::write(&target, b"").unwrap();
        symlink(&target, &file).unwrap();
        assert!(attach(&file).is_err());
        *ATTACHED.lock().unwrap() = None;
    }

    #[test]
    fn restart_requires_an_explicit_answer_from_the_current_launcher() {
        use std::time::Duration;
        let root = tempfile::Builder::new()
            .prefix("palboo-startup-")
            .tempdir()
            .unwrap();
        fs::set_permissions(root.path(), fs::Permissions::from_mode(0o700)).unwrap();
        let file = root.path().join("events.jsonl");
        let launcher = crate::host::ProcessIdentity::read(std::process::id())
            .unwrap()
            .unwrap();
        for approve in [false, true] {
            fs::write(&file, b"").unwrap();
            fs::set_permissions(&file, fs::Permissions::from_mode(0o600)).unwrap();
            std::thread::scope(|scope| {
                let waiting =
                    scope.spawn(|| ask_launcher(&file, &launcher, Duration::from_secs(3)));
                let event = (0..100)
                    .find_map(|_| {
                        std::thread::sleep(Duration::from_millis(10));
                        serde_json::from_slice::<serde_json::Value>(&fs::read(&file).unwrap()).ok()
                    })
                    .expect("missing request");
                assert_eq!(event["phase"], "confirmation");
                let id = event["request"].as_str().unwrap();
                let mut reply = OpenOptions::new().append(true).open(&file).unwrap();
                for (pid, request, approved) in [
                    (launcher.pid, "old", !approve),
                    (0, id, !approve),
                    (launcher.pid, id, approve),
                ] {
                    writeln!(reply, "{}", serde_json::json!({"phase":"restart-answer", "pid":pid, "request":request, "approved":approved})).unwrap();
                }
                assert_eq!(waiting.join().unwrap().unwrap(), approve);
            });
        }
        assert!(!ask_launcher(&file, &launcher, Duration::from_millis(20)).unwrap());
        let mut other = launcher.clone();
        other.started_at_micros += 1;
        assert!(!ask_launcher(&file, &other, Duration::from_secs(1)).unwrap());
        fs::remove_file(&file).unwrap();
        assert!(ask_launcher(&file, &launcher, Duration::from_secs(1)).is_err());
    }

    #[test]
    fn progress_is_private_bounded_and_does_not_recreate_finished_requests() {
        let root = tempfile::tempdir().unwrap();
        let file = root.path().join("events");
        fs::write(&file, b"").unwrap();
        fs::set_permissions(&file, fs::Permissions::from_mode(0o600)).unwrap();
        append(&file, "build").unwrap();
        append(&file, "secret or arbitrary log").unwrap();
        let saved = fs::read_to_string(&file).unwrap();
        assert_eq!(saved.lines().count(), 1);
        assert_eq!(
            serde_json::from_str::<serde_json::Value>(&saved).unwrap()["phase"],
            "build"
        );
        let link = root.path().join("link");
        symlink(&file, &link).unwrap();
        assert!(append(&link, "opening").is_err());
        fs::set_permissions(&file, fs::Permissions::from_mode(0o644)).unwrap();
        append(&file, "opening").unwrap();
        assert_eq!(fs::read_to_string(&file).unwrap(), saved);
        fs::remove_file(&file).unwrap();
        assert!(append(&file, "opening").is_err());
        assert!(!file.exists());
    }
}
