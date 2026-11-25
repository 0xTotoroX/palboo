// [INPUT]: 本机聊天目录、只读 Git 参数和整次查询共用的截止时间。
// [OUTPUT]: 限量的进程输出及仓库根路径，超时终止并回收子进程。
// [POS]: 提交列表、文件与工作树比较共用的 Git 执行边界。
// [PROTOCOL]: 变更时更新此头部，然后检查 AGENTS.md。
use std::{
    ffi::OsStr,
    os::unix::ffi::OsStrExt,
    path::{Path, PathBuf},
    process::{Command, Stdio},
    time::Duration,
};
use tokio::{
    io::{AsyncRead, AsyncReadExt, AsyncWriteExt},
    time::{Instant, timeout_at},
};

pub(super) const GIT_TIMEOUT: Duration = Duration::from_secs(5);

pub(super) fn git(cwd: &Path) -> Command {
    let mut cmd = Command::new("/usr/bin/git");
    cmd.current_dir(cwd)
        .env_clear()
        .env("PATH", "/usr/bin:/bin")
        .env("LC_ALL", "C")
        .env("GIT_CONFIG_NOSYSTEM", "1")
        .env("GIT_CONFIG_GLOBAL", "/dev/null")
        .env("GIT_ALLOW_PROTOCOL", "")
        .env("GIT_NO_LAZY_FETCH", "1")
        .args(["--no-pager", "--no-optional-locks", "--no-replace-objects"]);
    cmd
}

pub(super) struct Captured {
    pub stdout: Vec<u8>,
    pub stderr: Vec<u8>,
    pub success: bool,
    pub truncated: bool,
}

impl Captured {
    pub(super) fn complete(&self) -> Option<&[u8]> {
        (self.success && !self.truncated).then_some(&self.stdout)
    }
}

async fn prefix(reader: impl AsyncRead + Unpin, max: usize) -> std::io::Result<Vec<u8>> {
    let mut bytes = Vec::new();
    reader.take(max as u64).read_to_end(&mut bytes).await?;
    Ok(bytes)
}

pub(super) async fn capture(
    cwd: &Path,
    args: &[&str],
    max: usize,
    deadline: Instant,
) -> Option<Captured> {
    let mut cmd = git(cwd);
    cmd.args(args);
    run(cmd, None, max, deadline).await
}

pub(super) async fn run(
    cmd: Command,
    input: Option<&[u8]>,
    max: usize,
    deadline: Instant,
) -> Option<Captured> {
    if Instant::now() >= deadline {
        return None;
    }
    let mut child = tokio::process::Command::from(cmd)
        .stdin(if input.is_some() {
            Stdio::piped()
        } else {
            Stdio::null()
        })
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .kill_on_drop(true)
        .spawn()
        .ok()?;
    let stdin = child.stdin.take();
    let stdout = child.stdout.take()?;
    let stderr = child.stderr.take()?;
    let collect = async {
        // 同时发送分支头并读取输出，任一管道填满时仍受同一超时约束。
        let write = async move {
            if let (Some(mut stdin), Some(input)) = (stdin, input) {
                stdin.write_all(input).await?;
            }
            Ok::<_, std::io::Error>(())
        };
        let read = async {
            let mut stdout = prefix(stdout, max + 1).await?;
            let truncated = stdout.len() > max;
            if truncated {
                stdout.truncate(max);
                let _ = child.start_kill();
            }
            Ok::<_, std::io::Error>((stdout, truncated))
        };
        let ((stdout, truncated), stderr, ()) =
            tokio::try_join!(read, prefix(stderr, 4096), write)?;
        let success = child.wait().await?.success();
        Ok::<_, std::io::Error>(Captured {
            stdout,
            stderr,
            success,
            truncated,
        })
    };
    match timeout_at(deadline, collect).await {
        Ok(Ok(result)) => Some(result),
        _ => {
            let _ = child.kill().await;
            None
        }
    }
}

pub(super) async fn repository_root(
    cwd: &Path,
    deadline: Instant,
) -> Result<PathBuf, &'static str> {
    let result = capture(cwd, &["rev-parse", "--show-toplevel"], 65_536, deadline)
        .await
        .ok_or("unavailable")?;
    if !result.success && result.stderr.starts_with(b"fatal: not a git repository (") {
        return Err("notRepository");
    }
    // 仅移除 Git 追加的换行，保留目录名末尾的空格和换行。
    let path = result
        .complete()
        .and_then(|raw| raw.strip_suffix(b"\n"))
        .ok_or("unavailable")?;
    let root = PathBuf::from(OsStr::from_bytes(path));
    root.is_absolute().then_some(root).ok_or("unavailable")
}

#[cfg(test)]
mod tests {
    use super::*;

    #[tokio::test]
    async fn deadline_kills_and_reaps_a_child_even_with_blocked_stdin() {
        let dir = tempfile::tempdir().unwrap();
        let mut cmd = Command::new("/bin/sh");
        cmd.current_dir(dir.path())
            .args(["-c", "echo $$ > child.pid; exec /bin/sleep 30"]);
        let deadline = Instant::now() + Duration::from_millis(500);
        let input = vec![b'x'; 2 * 1024 * 1024];
        let result = tokio::time::timeout(
            Duration::from_secs(3),
            run(cmd, Some(&input), 512, deadline),
        )
        .await
        .expect("blocked writer exceeded cleanup deadline");
        assert!(result.is_none());
        let pid = std::fs::read_to_string(dir.path().join("child.pid")).unwrap();
        let pid: libc::pid_t = pid.trim().parse().unwrap();
        // 信号 0 仅查询本测试的进程是否存在；僵尸仍会被视为存在。
        assert_eq!(unsafe { libc::kill(pid, 0) }, -1);
        assert_eq!(
            std::io::Error::last_os_error().raw_os_error(),
            Some(libc::ESRCH)
        );
    }
}
