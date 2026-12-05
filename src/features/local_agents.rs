// [INPUT]: The Codex plugin registration, delegation policy and the CLI adapter resolver.
// [OUTPUT]: Effective local delegation availability and metadata-only target lists.
// [POS]: Shared by the bots feature and the settings catalog. No vendor process or chat data.
use super::bots;
use crate::{
    agent_cli::{AgentTarget, discover_targets},
    agent_plugin, agent_skill,
    state::App,
};
use anyhow::{Context, Result, ensure};
use serde_json::{Value, json};
use std::{
    os::unix::fs::MetadataExt,
    path::Path,
    time::{Duration, Instant},
};
use tokio::sync::Mutex;

const SKILL: &str = "skills/palboo/SKILL.md";
const PLUGIN_CACHE: &str = "plugins/cache/palboo-local/task-progress";

// The existing lifecycle tick notices installations and setting edits without parsing unchanged
// Codex configuration or running its plugin CLI. Explicit selections always check access afresh.
#[derive(Default, PartialEq)]
pub(super) struct AccessRevision(Vec<Option<(u64, i64, i64)>>);

impl AccessRevision {
    pub(super) fn read() -> Self {
        let Ok((home, codex)) = agent_plugin::homes() else {
            return Self::default();
        };
        let files = [
            codex.join("config.toml"),
            codex.join("palboo/delegation.json"),
            codex.join(PLUGIN_CACHE),
            codex.join(SKILL),
            home.join(".agents").join(SKILL),
        ];
        Self(
            files
                .iter()
                .map(|p| {
                    std::fs::metadata(p)
                        .ok()
                        .map(|m| (m.ino(), m.ctime(), m.ctime_nsec()))
                })
                .collect(),
        )
    }
}

pub(super) fn enabled() -> bool {
    agent_plugin::homes()
        .is_ok_and(|(home, codex)| installed_and_enabled(&home, &codex).unwrap_or(false))
}

fn installed_and_enabled(home: &Path, codex: &Path) -> Result<bool> {
    if !agent_skill::policy(home, codex)? {
        return Ok(false);
    }
    let skill = Path::new(SKILL);
    let cfg = agent_plugin::config(codex)?;
    let registered = cfg
        .get("plugins")
        .and_then(|plugins| plugins.get(agent_plugin::ID));
    let cached = codex.join(PLUGIN_CACHE);
    let aggregate = registered.is_some()
        && std::fs::read_dir(cached).ok().is_some_and(|entries| {
            entries
                .flatten()
                .any(|entry| entry.path().join(skill).is_file())
        });
    if aggregate {
        return Ok(registered
            .and_then(|p| p.get("enabled"))
            .and_then(toml::Value::as_bool)
            == Some(true));
    }
    Ok(codex.join(skill).is_file() || home.join(".agents").join(skill).is_file())
}

#[derive(Default)]
pub(super) struct Catalog(Mutex<Option<(Instant, Vec<AgentTarget>)>>);

impl Catalog {
    pub(super) async fn read(&self, force: bool) -> Result<Vec<AgentTarget>> {
        let mut cache = self.0.lock().await;
        if !force
            && let Some((at, targets)) = cache.as_ref()
            && at.elapsed() < Duration::from_secs(15)
        {
            return Ok(targets.clone());
        }
        *cache = None;
        let targets = discover_targets().await?;
        *cache = Some((Instant::now(), targets.clone()));
        Ok(targets)
    }
}

pub(super) fn selection(input: &Value, targets: &[AgentTarget]) -> Result<Value> {
    let selected = targets
        .iter()
        .find(|row| input["agentId"] == row.id && row.available);
    let row = selected.context("本机 Agent 已变化或不可用")?;
    ensure!(
        input.get("agent").is_none_or(|name| *name == row.name),
        "本机 Agent 名称已变化"
    );
    Ok(
        json!({"action":"select-local","agentId":row.id,"threadId":input["threadId"],"token":input["token"]}),
    )
}

impl App {
    pub(super) async fn local_targets(
        &self,
        enabled: bool,
        force: bool,
    ) -> Result<Vec<AgentTarget>> {
        if !enabled {
            return Ok(Vec::new());
        }
        let catalog = self.features.lock().await.local_catalog.clone();
        catalog.read(force).await
    }
    pub(super) async fn bot_view(&self, action: Option<Value>) -> Result<Value> {
        let kind = action.as_ref().and_then(|a| a["action"].as_str());
        let local = kind == Some("select-local");
        let (bot_enabled, auto_sync) = {
            let model = self.model.read().await;
            (
                model.options.grokbot_enabled,
                model.options.grokbot_auto_sync,
            )
        };
        let local_enabled = if action.is_some() {
            enabled()
        } else {
            self.features.lock().await.local_enabled
        };
        ensure!(
            local_enabled || bot_enabled,
            "Agent 委派与 Grok Bot 均已关闭"
        );
        if action.is_some() {
            ensure!(
                matches!(
                    kind,
                    Some(
                        "select-local"
                            | "ask"
                            | "followup"
                            | "check"
                            | "stop"
                            | "open-app"
                            | "latest-reply"
                            | "refresh"
                    )
                ),
                "未知 Agent 面板操作"
            );
            ensure!(
                if local { local_enabled } else { bot_enabled },
                "该功能已停用"
            );
        }
        if kind == Some("open-app") {
            bots::open_app().await?;
            return Ok(json!({"opened":true}));
        }
        if kind == Some("latest-reply") {
            return bots::latest_reply(action.unwrap(), auto_sync).await;
        }
        let targets = self.local_targets(local_enabled, local).await?;
        let mut snapshot =
            json!({"target":null,"bots":[],"catalog":{"stale":true,"disconnected":true}});
        if let Some(client) = self.desktop_client().await {
            let catalog = if bot_enabled && !local {
                Some(bots::catalog(action.is_some(), auto_sync).await)
            } else {
                None
            };
            let input = if local {
                Some(selection(action.as_ref().unwrap(), &targets)?)
            } else {
                action.filter(|a| a["action"] != "refresh")
            };
            // Recheck access and the live client after asynchronous directory reads.
            if input.is_some() {
                ensure!(
                    if local {
                        enabled()
                    } else {
                        self.model.read().await.options.grokbot_enabled
                    },
                    "该功能已停用"
                );
                ensure!(
                    self.desktop_client()
                        .await
                        .is_some_and(|now| std::sync::Arc::ptr_eq(&now, &client)),
                    "Codex 连接已变化"
                );
            }
            let result = client
                .evaluate(format!(
                    r#"(() => {{
                    const bridge = window.__palbooBots;
                    if (!bridge) return null;
                    bridge.setLocalAgents({targets});
                    const catalog = {catalog};
                    if (catalog) bridge.setCatalog(catalog);
                    const input = {input};
                    return {{fill: input ? bridge.fill(input) : null, snapshot: bridge.read()}};
                }})()"#,
                    targets = serde_json::to_string(&targets)?,
                    catalog = json!(catalog),
                    input = json!(input)
                ))
                .await?;
            if input.is_some() {
                ensure!(
                    result["fill"]["ok"] == true,
                    "{}",
                    result["fill"]["message"]
                        .as_str()
                        .unwrap_or("无法填入 Codex")
                );
            }
            ensure!(
                self.desktop_client()
                    .await
                    .is_some_and(|now| std::sync::Arc::ptr_eq(&now, &client)),
                "Codex 连接已变化"
            );
            if result["snapshot"].is_object() {
                snapshot = result["snapshot"].clone();
            }
        } else {
            ensure!(action.is_none(), "Codex 已断开");
        }
        if !bot_enabled {
            snapshot["bots"] = json!([]);
            snapshot["catalog"] = json!({"stale":false});
        }
        snapshot["localAgents"] = json!(targets);
        snapshot["localEnabled"] = json!(local_enabled);
        snapshot["botEnabled"] = json!(bot_enabled);
        Ok(json!({"snapshot":snapshot,"autoSync":auto_sync}))
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::fs;

    #[test]
    fn delegation_requires_an_enabled_installation_and_policy() {
        let dir = tempfile::tempdir().unwrap();
        let home = dir.path();
        let codex = home.join(".codex");
        let check = || installed_and_enabled(home, &codex).unwrap();
        assert!(!check());
        let legacy = codex.join("skills/palboo");
        fs::create_dir_all(&legacy).unwrap();
        fs::write(legacy.join("SKILL.md"), "fixture").unwrap();
        assert!(check());
        let plugin = codex.join("plugins/cache/palboo-local/task-progress/0.4.0/skills/palboo");
        fs::create_dir_all(&plugin).unwrap();
        fs::write(plugin.join("SKILL.md"), "fixture").unwrap();
        for (active, policy, expected) in [
            (true, false, false),
            (false, true, false),
            (true, true, true),
        ] {
            fs::write(
                codex.join("config.toml"),
                format!("[plugins.\"{}\"]\nenabled = {active}", agent_plugin::ID),
            )
            .unwrap();
            agent_skill::save_policy(&codex, policy).unwrap();
            assert_eq!(check(), expected);
        }
    }
}
