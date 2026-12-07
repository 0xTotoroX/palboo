// [INPUT]: Local Codex plugin registration, previous standalone skill preferences and delegation policy.
// [OUTPUT]: Plugin installation status and the independent delegation switch.
use crate::agent_plugin::{self, Installation};
use anyhow::{Result, ensure};
use serde::{Deserialize, Serialize};
use serde_json::json;
use sha2::{Digest, Sha256};
use std::path::{Path, PathBuf};

const SKILL: &str = "skills/palboo/SKILL.md";

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct Status {
    installed: bool,
    enabled: bool,
    revision: String,
    plugin: Installation,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub(crate) struct Update {
    enabled: bool,
    expected_revision: String,
}

fn skill_paths(home: &Path, codex: &Path) -> [PathBuf; 2] {
    [codex.join(SKILL), home.join(".agents").join(SKILL)]
}

fn matches_path(value: &str, candidates: &[PathBuf]) -> bool {
    let path = Path::new(value);
    candidates.iter().any(|candidate| {
        candidate == path || candidate.canonicalize().ok().as_deref() == Some(path)
    })
}

fn allowed(config: &toml::Value, candidates: &[PathBuf]) -> bool {
    !config
        .get("skills")
        .and_then(|skills| skills.get("config"))
        .and_then(toml::Value::as_array)
        .is_some_and(|rules| {
            rules.iter().any(|rule| {
                rule.get("enabled").and_then(toml::Value::as_bool) == Some(false)
                    && (rule.get("name").and_then(toml::Value::as_str) == Some("palboo")
                        || rule
                            .get("path")
                            .and_then(toml::Value::as_str)
                            .is_some_and(|path| matches_path(path, candidates)))
            })
        })
}

fn policy_path(codex: &Path) -> PathBuf {
    codex.join("palboo/delegation.json")
}

pub(super) fn policy(home: &Path, codex: &Path) -> Result<bool> {
    match std::fs::read(policy_path(codex)) {
        Ok(bytes) => Ok(serde_json::from_slice(&bytes)?),
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => Ok(allowed(
            &agent_plugin::config(codex)?,
            &skill_paths(home, codex),
        )),
        Err(error) => Err(error.into()),
    }
}

pub(super) fn save_policy(codex: &Path, enabled: bool) -> Result<()> {
    let path = policy_path(codex);
    std::fs::create_dir_all(path.parent().unwrap())?;
    crate::config::write_private(&path, &serde_json::to_vec(&enabled)?)
}

pub(super) fn master_path(codex: &Path) -> PathBuf {
    codex.join("palboo/delegation-master.json")
}

pub(super) fn master_enabled_at(codex: &Path) -> Result<bool> {
    match std::fs::read(master_path(codex)) {
        Ok(bytes) => Ok(serde_json::from_slice(&bytes)?),
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => Ok(true),
        Err(error) => Err(error.into()),
    }
}

pub(crate) fn master_enabled() -> Result<bool> {
    let (_, codex) = agent_plugin::homes()?;
    master_enabled_at(&codex)
}

pub(crate) fn save_master(enabled: bool) -> Result<()> {
    let (_, codex) = agent_plugin::homes()?;
    let _lock = agent_plugin::lock(&codex)?;
    crate::config::write_private(&master_path(&codex), &serde_json::to_vec(&enabled)?)
}

pub(crate) fn ensure_enabled() -> Result<()> {
    let (home, codex) = agent_plugin::homes()?;
    ensure!(
        master_enabled_at(&codex)? && policy(&home, &codex)?,
        "Agent 委派已停用。可在 Palboo 功能开关重新启用。"
    );
    Ok(())
}

pub(crate) async fn read() -> Result<Status> {
    let (home, codex) = agent_plugin::homes()?;
    let plugin = agent_plugin::installation(&home, &codex).await?;
    let installed = if plugin.aggregate {
        plugin.enabled
    } else {
        skill_paths(&home, &codex).iter().any(|p| p.is_file())
    };
    let enabled = installed && policy(&home, &codex)?;
    let revision = format!(
        "{:x}",
        Sha256::digest(json!([installed, enabled, plugin.version, plugin.enabled]).to_string())
    );
    Ok(Status {
        installed,
        enabled,
        revision,
        plugin,
    })
}

pub(crate) async fn save(update: Update) -> Result<Status> {
    let (_, codex) = agent_plugin::homes()?;
    let _lock = agent_plugin::lock(&codex)?;
    let status = read().await?;
    ensure!(status.installed, "请先安装并启用 Palboo 插件");
    ensure!(
        status.revision == update.expected_revision,
        "委派状态已变化，请刷新后再试"
    );
    save_policy(&codex, update.enabled)?;
    read().await
}
#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn cli_applies_only_a_disable_for_the_standalone_skill() {
        let home = Path::new("/test-home");
        let codex = home.join(".codex");
        let candidates = skill_paths(home, &codex);
        for (rule, enabled) in [
            ("", true),
            (
                "path = '/test-home/.codex/skills/palboo/SKILL.md'\nenabled = false",
                false,
            ),
            (
                "path = '/test-home/.agents/skills/palboo/SKILL.md'\nenabled = false",
                false,
            ),
            (
                "path = '/another-skill/palboo/SKILL.md'\nenabled = false",
                true,
            ),
            ("name = 'palboo'\nenabled = false", false),
            ("name = 'palboo'\nenabled = true", true),
        ] {
            let config = if rule.is_empty() {
                String::new()
            } else {
                format!("[[skills.config]]\n{rule}")
            };
            assert_eq!(
                allowed(&toml::from_str(&config).unwrap(), &candidates),
                enabled,
                "{rule}"
            );
        }
    }
}
