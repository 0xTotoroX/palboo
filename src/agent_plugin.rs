// [INPUT]: App-bundled local marketplace, Codex installation and previous Palboo integrations.
// [OUTPUT]: Native plugin install / upgrade, including one-time standalone Skill migration.
use anyhow::{Context, Result, ensure};
use fs2::FileExt;
use semver::Version;
use serde::Serialize;
use serde_json::{Value, json};
use sha2::{Digest, Sha256};
use std::{
    fs,
    path::{Path, PathBuf},
    time::Duration,
};
use tokio::process::Command;

#[derive(clap::Subcommand)]
pub(crate) enum Action {
    /// 查看已安装和随包版本。
    Status,
    /// 安装或启用当前版本。
    Install,
    /// 更新已安装且启用的插件。
    Update,
}

pub(crate) const ID: &str = "task-progress@palboo-local";
const MANIFEST: &str = "plugins/task-progress/.codex-plugin/plugin.json";

pub(super) fn homes() -> Result<(PathBuf, PathBuf)> {
    let home = dirs::home_dir().context("无法定位用户目录")?;
    let codex = std::env::var_os("CODEX_HOME")
        .filter(|p| !p.is_empty())
        .map(PathBuf::from)
        .unwrap_or_else(|| home.join(".codex"));
    Ok((home, codex))
}

pub(super) fn config(codex: &Path) -> Result<toml::Value> {
    match fs::read_to_string(codex.join("config.toml")) {
        Ok(text) => toml::from_str(&text).context("无法读取 Codex 配置"),
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => Ok(toml::Table::new().into()),
        Err(error) => Err(error.into()),
    }
}

pub(super) fn lock(codex: &Path) -> Result<fs::File> {
    let dir = codex.join("palboo");
    fs::create_dir_all(&dir)?;
    let guard = fs::OpenOptions::new()
        .write(true)
        .create(true)
        .truncate(false)
        .open(dir.join("plugin.lock"))?;
    guard
        .try_lock_exclusive()
        .context("Palboo 正在更新 Codex 接入，请稍后重试")?;
    Ok(guard)
}

fn marketplace() -> Result<PathBuf> {
    let exe = std::env::current_exe()?;
    let root = exe.parent().context("无法定位 Palboo")?;
    if root.ends_with("Contents/MacOS") {
        let market = root.join("../Resources/agent-marketplace");
        return market.canonicalize().context("Palboo 安装包缺少插件市场");
    }
    root.ancestors()
        .find(|p| p.join(MANIFEST).is_file() && p.join("Cargo.toml").is_file())
        .map(Path::to_owned)
        .context("未找到 Palboo 插件资源")
}

fn bundled_version(market: &Path) -> Result<Version> {
    let manifest: Value = serde_json::from_slice(&fs::read(market.join(MANIFEST))?)?;
    ensure!(manifest["name"] == "task-progress", "Palboo 插件标识有误");
    Ok(Version::parse(
        manifest["version"].as_str().context("插件缺少版本")?,
    )?)
}

async fn command(home: &Path, args: &[&str]) -> Result<Value> {
    let binary = crate::config::find_codex().context("未找到本机 Codex")?;
    let mut cmd = Command::new(binary);
    cmd.current_dir(home)
        .arg("plugin")
        .args(args)
        .arg("--json")
        .kill_on_drop(true);
    let output = tokio::time::timeout(Duration::from_secs(20), cmd.output())
        .await
        .context("Codex 插件管理响应超时")??;
    ensure!(
        output.status.success(),
        "Codex 插件管理失败：{}",
        String::from_utf8_lossy(&output.stderr).trim()
    );
    Ok(serde_json::from_slice(&output.stdout)?)
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub(super) struct Installation {
    pub(super) version: Option<String>,
    pub(super) enabled: bool,
    pub(super) aggregate: bool,
    available_version: String,
    update_available: bool,
}

pub(super) async fn installation(home: &Path, codex: &Path) -> Result<Installation> {
    let available = bundled_version(&marketplace()?)?;
    let cfg = config(codex)?;
    let registered = cfg.get("plugins").and_then(|p| p.get(ID)).is_some();
    let info = if registered {
        let result = command(home, &["list", "--marketplace", "palboo-local"]).await?;
        result["installed"]
            .as_array()
            .and_then(|items| items.iter().find(|i| i["pluginId"] == ID))
            .cloned()
    } else {
        None
    };
    let version = info
        .as_ref()
        .and_then(|i| i["version"].as_str())
        .map(Version::parse)
        .transpose()?;
    Ok(Installation {
        update_available: version.as_ref().is_some_and(|v| v < &available),
        aggregate: version
            .as_ref()
            .is_some_and(|v| *v >= Version::new(0, 4, 0)),
        version: version.map(|v| v.to_string()),
        enabled: info.is_some_and(|i| i["enabled"] == true),
        available_version: available.to_string(),
    })
}

fn legacy_skills(home: &Path, codex: &Path) -> Vec<PathBuf> {
    let mut known = vec![];
    for base in [codex.to_owned(), home.join(".agents")] {
        for name in ["palboo", "grokbot-bdk"] {
            let path = base.join("skills").join(name).join("SKILL.md");
            if let Ok(bytes) = fs::read(&path) {
                let hash = format!("{:x}", Sha256::digest(bytes));
                // Only retire exact previously shipped copies. Preserve customized skills.
                if matches!(
                    hash.as_str(),
                    "73959f1da5b7e13c617db2fcef21c6e6d19e3895c20db3f99cdd4d62f3f256f8"
                        | "4d80ffc2925a9211047ba8e13ac73383039d66cb198b9e6df69d0a34aab55926"
                        | "b67292c44fe5a69252c5347de9c5f5bbd57732d09d803cc41f24056384305fe6"
                ) {
                    known.push(path);
                }
            }
        }
    }
    known
}

fn verify_install(receipt: &Value, version: &Version) -> Result<()> {
    ensure!(
        receipt["pluginId"] == ID && receipt["version"] == version.to_string(),
        "Codex 返回的插件与安装包不一致"
    );
    let root = Path::new(
        receipt["installedPath"]
            .as_str()
            .context("Codex 缺少安装回执")?,
    );
    for file in [
        "skills/palboo/SKILL.md",
        "skills/palboo/references/cross-agent-memory.md",
        "skills/palboo/scripts/antigravity.py",
        ".mcp.json",
        "scripts/grokbot.py",
    ] {
        ensure!(root.join(file).is_file(), "插件安装不完整：{file}");
    }
    ensure!(
        !root.join("hooks/hooks.json").try_exists()?,
        "安装后仍存在旧版 Palboo 钩子"
    );
    ensure!(
        !root.join("scripts/task.sh").try_exists()?,
        "安装后仍存在旧版进度脚本"
    );
    Ok(())
}

async fn install(explicit: bool) -> Result<()> {
    let (home, codex) = homes()?;
    // A fresh install or a disabled plugin always waits for the user's button.
    let cfg = config(&codex)?;
    if !explicit
        && cfg
            .get("plugins")
            .and_then(|p| p.get(ID))
            .and_then(|p| p.get("enabled"))
            .and_then(toml::Value::as_bool)
            != Some(true)
    {
        return Ok(());
    }
    let _lock = lock(&codex)?;
    let state = installation(&home, &codex).await?;
    if !explicit && !state.enabled {
        return Ok(());
    }
    let market = marketplace()?;
    let available = bundled_version(&market)?;
    if let Some(version) = &state.version
        && Version::parse(version)? > available
    {
        ensure!(!explicit, "Codex 已安装更新版本的 Palboo 插件");
        return Ok(());
    }
    let cfg = config(&codex)?;
    let old = cfg.get("marketplaces").and_then(|m| m.get("palboo-local"));
    let source = old
        .and_then(|m| m.get("source"))
        .and_then(toml::Value::as_str)
        .map(Path::new);
    let needs_source = source.and_then(|p| p.canonicalize().ok()).as_ref() != Some(&market);
    let migration = codex.join("palboo/legacy-skills-v1.json");
    let needs_install =
        explicit || !state.enabled || state.update_available || !state.aggregate || needs_source;
    if !needs_install && migration.is_file() {
        return Ok(());
    }
    let mut rpc = crate::agent_plugin_rpc::connect(&home).await?;
    if needs_source && old.is_some() {
        ensure!(
            old.and_then(|m| m.get("source_type"))
                .and_then(toml::Value::as_str)
                == Some("local"),
            "palboo-local 已用于其他插件市场"
        );
        if let Some(old_market) = source.filter(|p| p.exists()) {
            let old_manifest: Value = serde_json::from_slice(
                &fs::read(old_market.join(MANIFEST))
                    .context("原市场缺少 Palboo 插件，请检查 palboo-local 的来源")?,
            )?;
            ensure!(
                old_manifest["name"] == "task-progress"
                    && old_manifest["author"]["name"] == "Palboo",
                "palboo-local 已用于其他插件市场"
            );
        }
        // Install from this bundle before changing the user's registered marketplace.
        let override_source = format!(
            "marketplaces.palboo-local.source={}",
            toml::Value::String(market.to_string_lossy().into_owned())
        );
        let receipt = command(&home, &["-c", &override_source, "add", ID]).await?;
        verify_install(&receipt, &available)?;
        let current = rpc.request("config/read", json!({})).await?;
        ensure!(
            current["config"]["marketplaces"]["palboo-local"]["source"]
                .as_str()
                .map(Path::new)
                == source,
            "插件市场设置已变化，请重试"
        );
        let version = current["origins"]["marketplaces.palboo-local.source"]["version"]
            .as_str()
            .context("无法确认插件市场配置修订")?;
        rpc.request(
            "config/value/write",
            json!({
                "keyPath": "marketplaces.palboo-local.source", "value": market,
                "mergeStrategy": "replace", "expectedVersion": version
            }),
        )
        .await?;
    } else if needs_install {
        if needs_source {
            command(
                &home,
                &[
                    "marketplace",
                    "add",
                    market.to_str().context("无效的市场路径")?,
                ],
            )
            .await?;
        }
        verify_install(&command(&home, &["add", ID]).await?, &available)?;
    }
    if !migration.is_file() {
        let legacy = legacy_skills(&home, &codex);
        // Freeze the previous delegation choice before disabling its standalone entry.
        let policy = crate::agent_skill::local_policy(&home, &codex)?;
        crate::agent_skill::save_policy(&codex, policy)?;
        for path in &legacy {
            let reply = rpc
                .request("skills/config/write", json!({"path":path,"enabled":false}))
                .await?;
            ensure!(reply["effectiveEnabled"] == false, "未能停用旧版 Skill");
        }
        crate::config::write_private(&migration, &serde_json::to_vec(&legacy)?)?;
    }
    Ok(())
}

pub(crate) async fn manage(explicit: bool) -> Result<()> {
    tokio::time::timeout(Duration::from_secs(60), install(explicit))
        .await
        .context("Palboo 插件安装超时")?
}
