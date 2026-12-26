// [INPUT]: Agent CLI arguments, the caller's chat environment and embedded runtime files.
// [OUTPUT]: CLI delegation, history, and the shared read-only target discovery for the bots panel.
// [POS]: Independent of the desktop service. See agent_runtime/AGENTS.md.

use anyhow::{Context, Result, bail};
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use std::{
    ffi::OsString,
    fs,
    os::unix::process::CommandExt,
    path::{Path, PathBuf},
    process::Command,
};

const FILES: &[(&str, &[u8])] = &[
    (
        "scripts/delegate.py",
        include_bytes!("agent_runtime/scripts/delegate.py"),
    ),
    (
        "scripts/acp.py",
        include_bytes!("agent_runtime/scripts/acp.py"),
    ),
    (
        "scripts/codex_turn.py",
        include_bytes!("agent_runtime/scripts/codex_turn.py"),
    ),
    (
        "scripts/jobs.py",
        include_bytes!("agent_runtime/scripts/jobs.py"),
    ),
    (
        "scripts/guard.py",
        include_bytes!("agent_runtime/scripts/guard.py"),
    ),
    (
        "scripts/history.py",
        include_bytes!("agent_runtime/scripts/history.py"),
    ),
    (
        "adapters/antigravity.json",
        include_bytes!("agent_runtime/adapters/antigravity.json"),
    ),
    (
        "adapters/codex.json",
        include_bytes!("agent_runtime/adapters/codex.json"),
    ),
    (
        "adapters/grok.json",
        include_bytes!("agent_runtime/adapters/grok.json"),
    ),
];

fn runtime(root: &Path) -> Result<PathBuf> {
    let mut hash = Sha256::new();
    for (name, bytes) in FILES {
        hash.update(name);
        hash.update(bytes.len().to_le_bytes());
        hash.update(bytes);
    }
    let path = root.join(format!("{:x}", hash.finalize()));
    if path.is_dir() {
        return Ok(path);
    }
    fs::create_dir_all(root)?;
    let staging = tempfile::tempdir_in(root)?;
    for dir in ["scripts", "adapters"] {
        fs::create_dir(staging.path().join(dir))?;
    }
    for (name, bytes) in FILES {
        fs::write(staging.path().join(name), bytes)?;
    }
    // Keep this revision available for jobs that outlive the CLI invocation.
    if let Err(error) = fs::rename(staging.path(), &path)
        && !path.is_dir()
    {
        return Err(error.into());
    }
    Ok(path)
}

fn runtime_dir() -> Result<PathBuf> {
    let cache = dirs::cache_dir().context("无法定位 Palboo 缓存目录")?;
    runtime(&cache.join("palboo/agent-runtime"))
}

#[derive(Clone, Deserialize, Serialize)]
pub(crate) struct AgentTarget {
    pub id: String,
    pub name: String,
    pub available: bool,
}

/// Share the CLI resolver. Only our isolated Python reader runs, never the programs it lists.
pub(crate) async fn discover_targets() -> Result<Vec<AgentTarget>> {
    let root = tokio::task::spawn_blocking(runtime_dir).await??;
    let mut cmd = tokio::process::Command::new("python3");
    cmd.args(["-I", "-B"])
        .arg(root.join("scripts/jobs.py"))
        .kill_on_drop(true);
    let output = tokio::time::timeout(std::time::Duration::from_secs(5), cmd.output())
        .await
        .context("本机 Agent 目录读取超时")??;
    anyhow::ensure!(output.status.success(), "无法读取本机 Agent 目录");
    Ok(serde_json::from_slice(&output.stdout)?)
}

pub(crate) fn run(args: Vec<OsString>) -> Result<()> {
    let mut command = Command::new("python3");
    command.env_remove("PALBOO_LOCAL_AGENT_POLICY");
    if args
        .first()
        .is_some_and(|arg| arg == "start" || arg == "follow")
        && !args.iter().any(|arg| arg == "--help" || arg == "-h")
    {
        let choices = crate::agent_skill::ensure_enabled()?;
        command.env(
            "PALBOO_LOCAL_AGENT_POLICY",
            serde_json::to_string(&choices)?,
        );
    }
    let root = runtime_dir()?;
    let (script, args) = match args.split_first() {
        Some((command, rest)) if command == "history" => ("history.py", rest),
        _ => ("delegate.py", args.as_slice()),
    };
    command
        .args(["-B"])
        .arg(root.join("scripts").join(script))
        .env("PALBOO_AGENT_CLIENT_VERSION", env!("CARGO_PKG_VERSION"));
    if args.is_empty() && script == "delegate.py" {
        command.arg("--help");
    }
    let error = command.args(args).exec();
    bail!("无法启动 Python 3：{error}")
}
