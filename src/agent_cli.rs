// [INPUT]: Agent CLI arguments, the caller's chat environment and embedded runtime files.
// [OUTPUT]: The delegation or read-only history command with inherited standard streams.
// [POS]: Independent of the desktop service. See agent_runtime/AGENTS.md.

use anyhow::{Context, Result, bail};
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

pub(crate) fn run(args: Vec<OsString>) -> Result<()> {
    if args
        .first()
        .is_some_and(|arg| arg == "start" || arg == "follow")
        && !args.iter().any(|arg| arg == "--help" || arg == "-h")
    {
        crate::agent_skill::ensure_enabled()?;
    }
    let cache = dirs::cache_dir().context("无法定位 Palboo 缓存目录")?;
    let root = runtime(&cache.join("palboo/agent-runtime"))?;
    let (script, args) = match args.split_first() {
        Some((command, rest)) if command == "history" => ("history.py", rest),
        _ => ("delegate.py", args.as_slice()),
    };
    let mut command = Command::new("python3");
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
