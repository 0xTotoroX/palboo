// [INPUT]: Local Codex plugin registration, previous standalone skill preferences and delegation policy.
// [OUTPUT]: Skill enablement checks by name and path, plugin status and per-agent delegation choices.
use crate::agent_plugin::{self, Installation};
use anyhow::{Result, ensure};
use serde::{Deserialize, Serialize};
use serde_json::json;
use sha2::{Digest, Sha256};
use std::collections::BTreeMap;
use std::path::{Path, PathBuf};

const SKILL: &str = "skills/palboo/SKILL.md";

#[derive(Serialize)]
struct AgentSetting {
    #[serde(flatten)]
    target: crate::agent_cli::AgentTarget,
    enabled: bool,
}

#[derive(Serialize, Deserialize)]
#[serde(untagged)]
pub(super) enum LocalPolicy {
    All(bool),
    Agents(BTreeMap<String, bool>),
}

impl LocalPolicy {
    pub(super) fn permits(&self, id: &str) -> bool {
        match self {
            Self::All(enabled) => *enabled,
            Self::Agents(agents) => agents.get(id).copied().unwrap_or(false),
        }
    }

    fn enabled(&self) -> bool {
        match self {
            Self::All(enabled) => *enabled,
            Self::Agents(agents) => agents.values().any(|enabled| *enabled),
        }
    }
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct Status {
    installed: bool,
    enabled: bool,
    agents: Vec<AgentSetting>,
    revision: String,
    plugin: Installation,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub(crate) struct Update {
    enabled: bool,
    agent_id: Option<String>,
    expected_revision: String,
}

fn skill_paths(home: &Path, codex: &Path) -> [PathBuf; 2] {
    [codex.join(SKILL), home.join(".agents").join(SKILL)]
}

fn matches_path(value: &str, candidates: &[PathBuf]) -> bool {
    let path = Path::new(value);
    let resolved = path.canonicalize().ok();
    candidates.iter().any(|candidate| {
        candidate == path
            || resolved
                .as_ref()
                .is_some_and(|target| candidate.canonicalize().is_ok_and(|file| file == *target))
    })
}

pub(super) fn allowed(config: &toml::Value, name: &str, candidates: &[PathBuf]) -> bool {
    !config
        .get("skills")
        .and_then(|skills| skills.get("config"))
        .and_then(toml::Value::as_array)
        .is_some_and(|rules| {
            rules.iter().any(|rule| {
                rule.get("enabled").and_then(toml::Value::as_bool) == Some(false)
                    && (rule.get("name").and_then(toml::Value::as_str) == Some(name)
                        || rule
                            .get("path")
                            .and_then(toml::Value::as_str)
                            .is_some_and(|path| matches_path(path, candidates)))
            })
        })
}

pub(super) fn policy_path(codex: &Path) -> PathBuf {
    codex.join("palboo/delegation.json")
}

pub(super) fn policy(home: &Path, codex: &Path) -> Result<bool> {
    Ok(local_policy(home, codex)?.enabled())
}

pub(super) fn local_policy(home: &Path, codex: &Path) -> Result<LocalPolicy> {
    match std::fs::read(policy_path(codex)) {
        Ok(bytes) => Ok(serde_json::from_slice(&bytes)?),
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => {
            Ok(LocalPolicy::All(allowed(
                &agent_plugin::config(codex)?,
                "palboo",
                &skill_paths(home, codex),
            )))
        }
        Err(error) => Err(error.into()),
    }
}

pub(super) fn save_policy(codex: &Path, enabled: impl Serialize) -> Result<()> {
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

pub(crate) fn ensure_enabled() -> Result<LocalPolicy> {
    let (home, codex) = agent_plugin::homes()?;
    let choices = local_policy(&home, &codex)?;
    ensure!(
        master_enabled_at(&codex)? && choices.enabled(),
        "Agent 委派已停用。可在 Palboo 功能开关重新启用。"
    );
    Ok(choices)
}

pub(crate) async fn read() -> Result<Status> {
    let (home, codex) = agent_plugin::homes()?;
    let plugin = agent_plugin::installation(&home, &codex).await?;
    let installed = if plugin.aggregate {
        plugin.enabled
    } else {
        skill_paths(&home, &codex).iter().any(|p| p.is_file())
    };
    let choices = local_policy(&home, &codex)?;
    let enabled = installed && choices.enabled();
    let agents: Vec<_> = if installed {
        crate::agent_cli::discover_targets()
            .await?
            .into_iter()
            .map(|target| AgentSetting {
                enabled: choices.permits(&target.id),
                target,
            })
            .collect()
    } else {
        Vec::new()
    };
    let revision = format!(
        "{:x}",
        Sha256::digest(
            json!([
                installed,
                enabled,
                choices,
                agents,
                plugin.version,
                plugin.enabled
            ])
            .to_string()
        )
    );
    Ok(Status {
        installed,
        enabled,
        agents,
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
    if let Some(id) = update.agent_id {
        ensure!(
            status.agents.iter().any(|a| a.target.id == id),
            "本机 Agent 已变化或不可用"
        );
        let (home, _) = agent_plugin::homes()?;
        let mut agents = match local_policy(&home, &codex)? {
            LocalPolicy::Agents(agents) => agents,
            LocalPolicy::All(enabled) => status
                .agents
                .into_iter()
                .map(|a| (a.target.id, enabled))
                .collect(),
        };
        agents.insert(id, update.enabled);
        save_policy(&codex, LocalPolicy::Agents(agents))?;
    } else {
        save_policy(&codex, update.enabled)?;
    }
    read().await
}
#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn local_choices_preserve_legacy_switch_and_filter_targets() {
        let dir = tempfile::tempdir().unwrap();
        let codex = dir.path();
        for enabled in [true, false] {
            save_policy(codex, enabled).unwrap();
            let policy = local_policy(codex, codex).unwrap();
            assert_eq!(policy.permits("antigravity"), enabled);
            assert_eq!(policy.permits("grok"), enabled);
        }
        save_policy(codex, json!({"antigravity":false,"grok":true})).unwrap();
        let choices = local_policy(codex, codex).unwrap();
        assert!(choices.enabled() && choices.permits("grok"));
        assert!(!choices.permits("antigravity"));
        assert!(!choices.permits("other"));
        save_policy(codex, json!({"antigravity":false,"grok":false})).unwrap();
        assert!(!policy(codex, codex).unwrap());
    }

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
                allowed(&toml::from_str(&config).unwrap(), "palboo", &candidates),
                enabled,
                "{rule}"
            );
        }
    }
}
