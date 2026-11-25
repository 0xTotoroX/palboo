// [INPUT]: 系统进程参数、Codex 安装路径与保存的本机调试地址。
// [OUTPUT]: 原生进程/父进程身份与监听端口归属、宿主识别、动态端口发现和启动/重连候选地址。
// [POS]: 只读宿主发现；不启动、退出或修改 Codex，Dev/显式目标保持绑定。
// [PROTOCOL]: 变更时同步 src/AGENTS.md。
use anyhow::{Context, Result, bail, ensure};
use std::{
    path::{Path, PathBuf},
    process::Command,
};

enum PidPath {
    Path(PathBuf),
    Exited,
    Unreadable(i32),
}

fn started_at_micros(info: &libc::proc_bsdinfo) -> u64 {
    info.pbi_start_tvsec * 1_000_000 + info.pbi_start_tvusec
}

fn read_bsdinfo(pid: u32) -> Result<Option<libc::proc_bsdinfo>> {
    ensure!(pid > 0 && pid <= i32::MAX as u32, "进程编号无效");
    if unsafe { libc::kill(pid as i32, 0) } != 0
        && std::io::Error::last_os_error().raw_os_error() == Some(libc::ESRCH)
    {
        return Ok(None);
    }
    let mut info: libc::proc_bsdinfo = unsafe { std::mem::zeroed() };
    let size = std::mem::size_of_val(&info) as i32;
    let count = unsafe {
        libc::proc_pidinfo(
            pid as i32,
            libc::PROC_PIDTBSDINFO,
            0,
            (&mut info as *mut libc::proc_bsdinfo).cast(),
            size,
        )
    };
    if count != size && std::io::Error::last_os_error().raw_os_error() == Some(libc::ESRCH) {
        return Ok(None);
    }
    ensure!(count == size, "无法核验进程启动身份");
    if info.pbi_status == libc::SZOMB {
        return Ok(None);
    }
    Ok(Some(info))
}

fn read_pidpath_with_exit_retry(pid: u32, info: &mut libc::proc_bsdinfo) -> Result<PidPath> {
    let mut buffer = [0u8; libc::PROC_PIDPATHINFO_MAXSIZE as usize];
    for attempt in 0..=5 {
        let len = unsafe {
            libc::proc_pidpath(pid as i32, buffer.as_mut_ptr().cast(), buffer.len() as u32)
        };
        if len > 0 {
            let executable = std::ffi::CStr::from_bytes_until_nul(&buffer)?
                .to_str()?
                .into();
            return Ok(PidPath::Path(executable));
        }
        let errno = std::io::Error::last_os_error()
            .raw_os_error()
            .unwrap_or_default();
        if errno == libc::ESRCH {
            return Ok(PidPath::Exited);
        }
        // 进程退出收尾期间 proc_pidpath 可能短暂返回 ENOENT/EINVAL；复核进程表确认是否已退出。
        let Some(current) = read_bsdinfo(pid)? else {
            return Ok(PidPath::Exited);
        };
        *info = current;
        if errno == libc::EPERM || attempt == 5 {
            return Ok(PidPath::Unreadable(errno));
        }
        std::thread::sleep(std::time::Duration::from_millis(20));
    }
    unreachable!()
}

pub(crate) fn process_running(pid: u32) -> Result<bool> {
    ensure!(pid > 0 && pid <= i32::MAX as u32, "进程编号无效");
    if unsafe { libc::kill(pid as i32, 0) } != 0 {
        return match std::io::Error::last_os_error().raw_os_error() {
            Some(libc::ESRCH) => Ok(false),
            Some(libc::EPERM) => Ok(true),
            _ => bail!("无法核验进程状态"),
        };
    }
    Ok(read_bsdinfo(pid)?.is_some())
}

#[derive(Clone, Debug, PartialEq, Eq, serde::Serialize, serde::Deserialize)]
pub(crate) struct ProcessIdentity {
    pub pid: u32,
    pub started_at_micros: u64,
    pub executable: PathBuf,
}

impl ProcessIdentity {
    pub(crate) fn read(pid: u32) -> Result<Option<Self>> {
        let Some(mut info) = read_bsdinfo(pid)? else {
            return Ok(None);
        };
        match read_pidpath_with_exit_retry(pid, &mut info)? {
            PidPath::Exited => Ok(None),
            PidPath::Path(executable) => Ok(Some(Self {
                pid,
                started_at_micros: started_at_micros(&info),
                executable,
            })),
            PidPath::Unreadable(errno) => {
                bail!("无法核验进程路径（PID {pid}，错误码 {errno}）")
            }
        }
    }

    pub(crate) fn read_verified_owner(
        pid: u32,
        expected_started_at_micros: u64,
    ) -> Result<Option<Self>> {
        ensure!(pid > 0 && pid <= i32::MAX as u32, "进程编号无效");
        if unsafe { libc::kill(pid as i32, 0) } != 0
            && matches!(
                std::io::Error::last_os_error().raw_os_error(),
                Some(libc::ESRCH | libc::EPERM)
            )
        {
            return Ok(None);
        }
        let Some(mut info) = read_bsdinfo(pid)? else {
            return Ok(None);
        };
        if info.pbi_uid != unsafe { libc::geteuid() }
            || started_at_micros(&info) != expected_started_at_micros
        {
            return Ok(None);
        }
        match read_pidpath_with_exit_retry(pid, &mut info)? {
            PidPath::Path(executable) if started_at_micros(&info) == expected_started_at_micros => {
                Ok(Some(Self {
                    pid,
                    started_at_micros: expected_started_at_micros,
                    executable,
                }))
            }
            PidPath::Path(_) | PidPath::Exited | PidPath::Unreadable(_) => Ok(None),
        }
    }

    pub(crate) fn alive(&self) -> Result<bool> {
        let Some(mut info) = read_bsdinfo(self.pid)? else {
            return Ok(false);
        };
        if started_at_micros(&info) != self.started_at_micros {
            return Ok(false);
        }
        match read_pidpath_with_exit_retry(self.pid, &mut info)? {
            PidPath::Exited => Ok(false),
            PidPath::Path(executable) => Ok(started_at_micros(&info) == self.started_at_micros
                && executable == self.executable),
            PidPath::Unreadable(errno) => {
                bail!("无法核验进程路径（PID {}，错误码 {errno}）", self.pid)
            }
        }
    }

    pub(crate) fn parent(&self) -> Result<Option<Self>> {
        let mut info: libc::proc_bsdinfo = unsafe { std::mem::zeroed() };
        let size = std::mem::size_of_val(&info) as i32;
        ensure!(
            unsafe {
                libc::proc_pidinfo(
                    self.pid as i32,
                    libc::PROC_PIDTBSDINFO,
                    0,
                    (&mut info as *mut libc::proc_bsdinfo).cast(),
                    size,
                )
            } == size
                && started_at_micros(&info) == self.started_at_micros,
            "进程身份已变化"
        );
        if info.pbi_ppid <= 1 {
            return Ok(None);
        }
        Self::read(info.pbi_ppid)
    }
}

pub(crate) async fn process_for_endpoint(endpoint: &str) -> Result<ProcessIdentity> {
    let endpoint = reqwest::Url::parse(&crate::config::local_endpoint(endpoint)?)?;
    let pids = listening_pids(endpoint.port().context("缺少调试端口")?).await?;
    let mut allowed = vec![
        PathBuf::from("/Applications/ChatGPT.app/Contents/MacOS/ChatGPT"),
        PathBuf::from("/Applications/Codex.app/Contents/MacOS/Codex"),
    ];
    allowed.extend(find_desktop());
    let allowed: Vec<_> = allowed
        .into_iter()
        .filter_map(|p| p.canonicalize().ok())
        .collect();
    let mut matches = Vec::new();
    for pid in pids {
        if let Some(identity) = ProcessIdentity::read(pid)?
            && allowed
                .iter()
                .any(|p| identity.executable.canonicalize().as_ref().ok() == Some(p))
            && !matches.contains(&identity)
        {
            matches.push(identity);
        }
    }
    ensure!(matches.len() == 1, "无法核验调试端口的唯一宿主身份");
    Ok(matches.remove(0))
}

pub(crate) async fn listening_pids(port: u16) -> Result<Vec<u32>> {
    let output = tokio::time::timeout(
        std::time::Duration::from_secs(3),
        tokio::process::Command::new("/usr/sbin/lsof")
            .args(["-nP", "-a", &format!("-iTCP:{port}"), "-sTCP:LISTEN", "-t"])
            .kill_on_drop(true)
            .output(),
    )
    .await??;
    ensure!(output.status.success(), "无法核验调试端口所属进程");
    String::from_utf8_lossy(&output.stdout)
        .lines()
        .map(|pid| pid.parse().map_err(Into::into))
        .collect()
}

pub fn find_desktop() -> Option<PathBuf> {
    if let Some(path) = crate::brand::env_os("PALBOO_DESKTOP_BIN") {
        return Some(PathBuf::from(path));
    }
    for app in [
        "/Applications/ChatGPT.app/Contents/MacOS/ChatGPT",
        "/Applications/Codex.app/Contents/MacOS/Codex",
    ] {
        if Path::new(app).is_file() {
            return Some(app.into());
        }
    }
    None
}

pub fn desktop_process(executable: &Path) -> Result<Option<i32>> {
    let executable = std::fs::canonicalize(executable).context("桌面程序路径无效")?;
    let output = Command::new("/bin/ps")
        .args(["-axo", "pid=,comm="])
        .output()?;
    if !output.status.success() {
        bail!("无法检查已打开的桌面程序；未启动新的实例")
    }
    let mut matches = Vec::new();
    for line in String::from_utf8_lossy(&output.stdout).lines() {
        let Some((pid, path)) = line.trim().split_once(char::is_whitespace) else {
            continue;
        };
        if Path::new(path.trim())
            .canonicalize()
            .is_ok_and(|path| path == executable)
        {
            matches.push(pid.parse::<i32>()?);
        }
    }
    if matches.len() > 1 {
        bail!("发现多个同路径宿主实例，无法确定需要重开的应用；未退出任何实例。")
    }
    Ok(matches.first().copied())
}

pub fn process_debug_endpoint(pid: i32) -> Result<Option<String>> {
    let output = Command::new("/bin/ps")
        .args(["-p", &pid.to_string(), "-o", "args="])
        .output()?;
    if !output.status.success() {
        bail!("读取宿主进程失败，请重试；未退出应用。")
    }
    let args = String::from_utf8_lossy(&output.stdout);
    if args
        .split_whitespace()
        .any(|arg| arg.starts_with("--user-data-dir"))
    {
        bail!("检测到独立 profile 的宿主，请使用其调试连接；不会自动重开独立实例。")
    }
    Ok(debug_endpoint_from_args(&args))
}

pub(crate) fn debug_endpoint_from_args(args: &str) -> Option<String> {
    let mut args = args.split_whitespace();
    while let Some(arg) = args.next() {
        let value = if arg == "--remote-debugging-port" {
            args.next()
        } else {
            arg.strip_prefix("--remote-debugging-port=")
        };
        if let Some(port) = value
            .and_then(|value| value.parse::<u16>().ok())
            .filter(|port| *port > 0)
        {
            return Some(format!("http://127.0.0.1:{port}"));
        }
    }
    None
}

pub fn endpoints(saved: Option<&str>, pinned: bool) -> Result<Vec<String>> {
    let mut endpoints: Vec<String> = saved.map(str::to_owned).into_iter().collect();
    if pinned {
        return Ok(endpoints);
    }
    let discovered = (|| -> Result<Option<String>> {
        if let Some(executable) = find_desktop()
            && let Some(pid) = desktop_process(&executable)?
        {
            return process_debug_endpoint(pid);
        }
        Ok(None)
    })();
    match discovered {
        Ok(Some(endpoint)) if !endpoints.contains(&endpoint) => endpoints.push(endpoint),
        // Process discovery must not invalidate an explicit working endpoint, including
        // an isolated profile whose identity cannot be inferred from the process list.
        Err(error) if saved.is_none() => return Err(error),
        _ => {}
    }
    if saved.is_none() {
        for port in [9229, 9231, 9329] {
            let endpoint = format!("http://127.0.0.1:{port}");
            if !endpoints.contains(&endpoint) {
                endpoints.push(endpoint);
            }
        }
    }
    Ok(endpoints)
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn discovers_changed_debug_ports_from_process_arguments() {
        assert_eq!(
            debug_endpoint_from_args(
                "/Applications/ChatGPT.app/Contents/MacOS/ChatGPT --remote-debugging-port=51952"
            ),
            Some("http://127.0.0.1:51952".into())
        );
        assert_eq!(
            debug_endpoint_from_args("a path with spaces --remote-debugging-port 9229"),
            Some("http://127.0.0.1:9229".into())
        );
        for args in [
            "--remote-debugging-port=0",
            "--remote-debugging-port=70000",
            "--remote-debugging-port=bad",
            "--fake-remote-debugging-port=9229",
        ] {
            assert!(debug_endpoint_from_args(args).is_none());
        }
    }
}

#[cfg(test)]
mod binding_tests {
    use super::*;

    #[test]
    fn explicit_bindings_never_probe_another_host() {
        assert_eq!(
            super::endpoints(Some("http://127.0.0.1:12345"), true).unwrap(),
            vec!["http://127.0.0.1:12345"]
        );
        assert!(super::endpoints(None, true).unwrap().is_empty());
    }

    #[test]
    fn zombie_process_reports_not_running_and_identity_none() {
        let mut child = Command::new("/usr/bin/true").spawn().unwrap();
        let pid = child.id();
        let deadline = std::time::Instant::now() + std::time::Duration::from_secs(2);
        let mut zombie = false;
        while std::time::Instant::now() < deadline {
            let output = Command::new("/bin/ps")
                .args(["-p", &pid.to_string(), "-o", "stat="])
                .output()
                .unwrap();
            if output.status.success() && String::from_utf8_lossy(&output.stdout).trim().starts_with('Z')
            {
                zombie = true;
                break;
            }
            std::thread::sleep(std::time::Duration::from_millis(10));
        }
        assert!(zombie, "child did not reach zombie state before timeout");
        assert_eq!(unsafe { libc::kill(pid as i32, 0) }, 0);
        assert!(!process_running(pid).unwrap());
        assert!(ProcessIdentity::read(pid).unwrap().is_none());
        let _ = child.wait();
    }

    #[test]
    fn mismatched_start_time_reports_not_alive_and_rejected_by_verified_owner() {
        let identity = ProcessIdentity::read(std::process::id()).unwrap().unwrap();
        let stale = ProcessIdentity {
            started_at_micros: identity.started_at_micros + 1,
            ..identity.clone()
        };
        assert!(!stale.alive().unwrap());
        assert!(
            ProcessIdentity::read_verified_owner(identity.pid, identity.started_at_micros + 1)
                .unwrap()
                .is_none()
        );
        assert_eq!(
            ProcessIdentity::read_verified_owner(identity.pid, identity.started_at_micros).unwrap(),
            Some(identity)
        );
    }

    #[test]
    fn unlinked_executable_does_not_error_in_verified_owner() {
        let dir = tempfile::tempdir().unwrap();
        let copy = dir.path().join("sleep-copy");
        std::fs::copy("/bin/sleep", &copy).unwrap();
        let mut child = Command::new(&copy).arg("5").spawn().unwrap();
        let pid = child.id();
        let identity = ProcessIdentity::read(pid).unwrap().unwrap();
        std::fs::remove_file(&copy).unwrap();
        let verified =
            ProcessIdentity::read_verified_owner(pid, identity.started_at_micros).unwrap();
        assert!(verified.is_none() || verified.as_ref().is_some_and(|v| v.pid == pid));
        let _ = child.kill();
        let _ = child.wait();
    }
}
