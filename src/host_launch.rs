// [INPUT]: 已核验的宿主程序、调试端口与系统 LaunchServices/进程状态。
// [OUTPUT]: 完整 App 启动与包路径识别；仅对 -600 有限重试，出现新实例即交由调用方核验连接。
// [POS]: lifecycle 的宿主启动边界；不退出宿主、不绕过 App 身份，不重置系统服务。
// [PROTOCOL]: 变更时更新此头部，然后检查 AGENTS.md。
use crate::host::desktop_process;
use anyhow::{Context, Result};
use std::{
    path::{Path, PathBuf},
    process::{Command, Stdio},
    time::Duration,
};

pub(crate) fn bundled_application(executable: &Path) -> Option<PathBuf> {
    let macos = executable.parent()?;
    let contents = macos.parent()?;
    let app = contents.parent()?;
    (macos.file_name()? == "MacOS"
        && contents.file_name()? == "Contents"
        && app.extension()? == "app"
        && contents.join("Info.plist").is_file())
    .then(|| app.to_path_buf())
}

pub(crate) async fn launch_desktop(
    executable: &Path,
    port: u16,
    profile: Option<&Path>,
) -> Result<()> {
    let executable = executable.canonicalize().context("桌面程序路径无效")?;
    let application = bundled_application(&executable);
    let mut command = if let Some(app) = &application {
        // 直接 spawn App 内部程序会继承启动器的 TCC 身份；由系统启动完整 App。
        // 普通启动不使用 -n，避免与用户同时打开应用时创建第二个实例。
        let mut command = Command::new("/usr/bin/open");
        command.arg("-a").arg(app);
        if profile.is_some() {
            command.arg("-n");
        }
        command.arg("--args");
        command
    } else {
        // 保留显式 --app 指定独立可执行文件的既有用法。
        Command::new(&executable)
    };
    for (key, value) in std::env::vars_os() {
        if legacy_routing(&key, &value) {
            command.env_remove(key);
        }
    }
    // 宿主及其终端不属于本次启动确认链。
    command
        .env_remove("PALBOO_STARTUP_LAUNCHER_PID")
        .env_remove("CODEX_BUDDY_STARTUP_LAUNCHER_PID");
    command.args([
        "--remote-debugging-address=127.0.0.1",
        &format!("--remote-debugging-port={port}"),
    ]);
    if let Some(profile) = profile {
        command.arg(format!("--user-data-dir={}", profile.display()));
    }
    command.stdin(Stdio::null()).stdout(Stdio::null());
    if application.is_some() {
        let mut command = tokio::process::Command::from(command);
        command.stderr(Stdio::piped()).kill_on_drop(true);
        open_application(
            &mut command,
            || desktop_process(&executable).map(|pid| pid.is_some()),
            profile.is_none(),
            Duration::from_millis(750),
        )
        .await?;
    } else {
        use std::os::unix::process::CommandExt;
        command.stderr(Stdio::null());
        command.process_group(0);
        command.spawn().context("无法启动桌面 Codex")?;
    }
    Ok(())
}

// 旧桌面启动的子进程可能继承私有 CLI 和 Node 路由。只过滤此次启动的环境。
fn legacy_routing(key: &std::ffi::OsStr, value: &std::ffi::OsStr) -> bool {
    let key = key.to_string_lossy();
    if key.starts_with("CODEXHOST_")
        || matches!(
            key.as_ref(),
            "PALBOO_NATIVE_CLI_CONTEXT"
                | "CODEX_BUDDY_NATIVE_CLI_CONTEXT"
                | "PALBOO_DEV_CODEX_HOST_OWNER"
                | "CODEX_BUDDY_DEV_CODEX_HOST_OWNER"
        )
    {
        return true;
    }
    matches!(
        key.as_ref(),
        "CODEX_CLI_PATH" | "CODEX_APP_RUNTIME_CLI_PATH" | "NODE_OPTIONS" | "NODE_PATH"
    ) && {
        let path = value.to_string_lossy().to_ascii_lowercase();
        path.split(['/', ':', '=', ' ', '\'', '"']).any(|part| {
            matches!(part, "codexhost" | ".codexhost" | "codex-host")
                || part.starts_with("codexhost-")
                || part.starts_with("codex-host-")
        })
    }
}

async fn open_application(
    command: &mut tokio::process::Command,
    mut is_running: impl FnMut() -> Result<bool>,
    retry_missing_process: bool,
    retry_delay: Duration,
) -> Result<()> {
    for attempt in 0..3 {
        let output = tokio::time::timeout(Duration::from_secs(10), command.output())
            .await
            .context("系统启动 Codex 超时；未尝试其他启动方式")??;
        if output.status.success() {
            return Ok(());
        }
        let message = String::from_utf8_lossy(&output.stderr);
        let message = message.trim();
        let process_missing = message.contains("procNotFound")
            || message
                .split(|c: char| c != '-' && !c.is_ascii_digit())
                .any(|code| code == "-600");
        anyhow::ensure!(
            retry_missing_process && process_missing,
            "系统无法打开 Codex：{message}"
        );
        // 主进程先退出，LaunchServices 可能稍后才清理应用记录。
        // 一旦出现新实例就停止 open，由 lifecycle 核验实际调试连接。
        if is_running()? {
            return Ok(());
        }
        anyhow::ensure!(attempt < 2, "系统无法打开 Codex：{message}");
        tokio::time::sleep(retry_delay * (attempt + 1)).await;
        if is_running()? {
            return Ok(());
        }
    }
    unreachable!("the final failed attempt returns its original launch error")
}

#[cfg(test)]
mod tests {
    use super::*;

    fn open_fixture(directory: &Path, failures: u32, message: &str) -> tokio::process::Command {
        let mut command = tokio::process::Command::new("/bin/sh");
        command
            .args([
                "-c",
                r#"
count=0
if [ -f "$1" ]; then read -r count < "$1"; fi
count=$((count + 1))
printf '%s\n' "$count" > "$1"
if [ "$count" -le "$2" ]; then printf '%s\n' "$3" >&2; exit 1; fi
"#,
                "launch-fixture",
            ])
            .arg(directory.join("attempts"))
            .arg(failures.to_string())
            .arg(message)
            .stdin(Stdio::null())
            .stdout(Stdio::null())
            .stderr(Stdio::piped())
            .kill_on_drop(true);
        command
    }

    #[test]
    fn inherited_legacy_routes_are_discarded_but_native_overrides_survive() {
        for (key, value, expected) in [
            ("PALBOO_NATIVE_CLI_CONTEXT", "/tmp/fixture/context", true),
            (
                "CODEX_BUDDY_NATIVE_CLI_CONTEXT",
                "/tmp/fixture/context",
                true,
            ),
            ("CODEXHOST_CONTROL_PORT", "1234", true),
            (
                "CODEX_CLI_PATH",
                "/tmp/codex-host-native-cli/lease/palboo",
                true,
            ),
            (
                "CODEX_APP_RUNTIME_CLI_PATH",
                "/tmp/libexec/codexhost-shim",
                true,
            ),
            ("NODE_OPTIONS", "--require=/tmp/.codexhost/preload.js", true),
            ("CODEX_CLI_PATH", "/tmp/custom-cli", false),
            ("CODEX_APP_RUNTIME_CLI_PATH", "/tmp/codex", false),
            ("NODE_OPTIONS", "--max-old-space-size=2048", false),
            ("CODEX_HOME", "/tmp/.codexhost", false),
        ] {
            assert_eq!(
                legacy_routing(key.as_ref(), value.as_ref()),
                expected,
                "{key}"
            );
        }
    }

    #[test]
    fn native_launch_environment_classification_preserves_unrelated_keys_and_path_components() {
        for (key, is_router) in [
            ("NODE_OPTIONS", true),
            ("NODE_PATH", true),
            ("CODEX_CLI_PATH", true),
            ("CODEX_APP_RUNTIME_CLI_PATH", true),
            ("CODEX_HOME", false),
            ("PATH", false),
            ("PALBOO_HOME", false),
            ("MY_CODEX_CLI_PATH", false),
        ] {
            for (component, is_legacy) in [
                (".codexhost", true),
                ("CodexHost-SHIM", true),
                ("codex-host-native-cli", true),
                ("codex-host", true),
                ("some-codexhost", false),
                ("codexhosted", false),
                ("CodeX", false),
            ] {
                for value in [
                    format!("/tmp/{component}/bin"),
                    format!("--require='/path with spaces/{component}/preload.js'"),
                    format!("/first:/second/{component}:/third"),
                ] {
                    assert_eq!(
                        legacy_routing(key.as_ref(), value.as_ref()),
                        is_router && is_legacy,
                        "{key}={value}"
                    );
                }
            }
        }
    }

    fn attempts(directory: &Path) -> u32 {
        std::fs::read_to_string(directory.join("attempts"))
            .unwrap()
            .trim()
            .parse()
            .unwrap()
    }

    const MISSING: &str = "_LSOpenURLsWithCompletionHandler() failed for the application /Fixture.app with error -600.";

    #[tokio::test]
    async fn launch_retry_stops_at_the_first_identity_decision() {
        for (message, retry, failures, probes, launches) in [
            (MISSING, true, 0, 0, 1),
            (MISSING, true, 1, 2, 2),
            ("procNotFound", true, 2, 4, 3),
            (MISSING, true, 3, 5, 3),
            ("permission denied (-54)", true, 3, 0, 1),
            ("error -6000.", true, 3, 0, 1),
            (MISSING, false, 3, 0, 1),
        ] {
            // Enumerate every reachable inspection before/after a retry, plus no interruption.
            for cut in 0u32..=probes {
                for ambiguous in [false, true] {
                    if cut == 0 && ambiguous {
                        continue;
                    }
                    let directory = tempfile::tempdir().unwrap();
                    let mut command = open_fixture(directory.path(), failures, message);
                    let mut checks = 0;
                    let result = open_application(
                        &mut command,
                        || {
                            checks += 1;
                            if checks == cut && ambiguous {
                                anyhow::bail!("ambiguous host identity");
                            }
                            Ok(checks == cut)
                        },
                        retry,
                        Duration::ZERO,
                    )
                    .await;
                    assert_eq!(checks, if cut == 0 { probes } else { cut });
                    assert_eq!(
                        attempts(directory.path()),
                        if cut == 0 { launches } else { cut.div_ceil(2) }
                    );
                    if ambiguous {
                        assert_eq!(result.unwrap_err().to_string(), "ambiguous host identity");
                    } else if cut == 0 && launches <= failures {
                        assert_eq!(
                            result.unwrap_err().to_string(),
                            format!("系统无法打开 Codex：{message}")
                        );
                    } else {
                        result.unwrap();
                    }
                }
            }
        }
    }
}
