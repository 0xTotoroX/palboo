// [INPUT]: The Codex plugin registration, delegation policy and the CLI adapter resolver.
// [OUTPUT]: Plugin first-use state, independent local delegation availability, metadata-only targets and read-only handoff previews.
// [POS]: Shared by the bots feature and the settings catalog. No vendor process or chat data.
// [PROTOCOL]: Keep features/AGENTS.md in sync.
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
            agent_skill::policy_path(&codex),
            agent_skill::master_path(&codex),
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

#[derive(Clone, Copy, Debug, PartialEq)]
pub(super) enum Access {
    Paused,
    Missing,
    Disabled,
    Legacy { local: bool },
    Ready { local: bool },
    Unreadable,
}

impl Access {
    pub(super) fn read() -> Self {
        agent_plugin::homes()
            .and_then(|(home, codex)| access(&home, &codex))
            .unwrap_or(Self::Unreadable)
    }

    pub(super) fn master_enabled(self) -> bool {
        !matches!(self, Self::Paused | Self::Unreadable)
    }

    pub(super) fn local(self) -> bool {
        matches!(
            self,
            Self::Ready { local: true } | Self::Legacy { local: true }
        )
    }

    pub(super) fn setup(self) -> Option<&'static str> {
        match self {
            Self::Missing | Self::Legacy { .. } => Some("install"),
            Self::Disabled => Some("enable"),
            _ => None,
        }
    }
}

fn access(home: &Path, codex: &Path) -> Result<Access> {
    if !agent_skill::master_enabled_at(codex)? {
        return Ok(Access::Paused);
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
        if registered
            .and_then(|p| p.get("enabled"))
            .and_then(toml::Value::as_bool)
            != Some(true)
        {
            return Ok(Access::Disabled);
        }
        return Ok(Access::Ready {
            local: agent_skill::policy(home, codex).unwrap_or(false),
        });
    }
    if codex.join(skill).is_file() || home.join(".agents").join(skill).is_file() {
        return Ok(Access::Legacy {
            local: agent_skill::policy(home, codex).unwrap_or(false),
        });
    }
    Ok(Access::Missing)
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
    // Called only by the authenticated installer, never by the host feature bridge.
    pub(crate) async fn validate_plugin_setup(&self, owner: &str, setup: &str) -> Result<()> {
        let features = self.features.lock().await;
        features.validate("bots", owner)?;
        let entry = &features.entries["bots"];
        ensure!(
            entry.closing.is_none() && matches!(entry.pref.placement.as_str(), "desktop" | "edge"),
            "功能正在交接"
        );
        ensure!(
            Access::read().setup() == Some(setup),
            "委派状态已变化，请刷新后再试"
        );
        Ok(())
    }

    pub(super) async fn local_targets(
        &self,
        enabled: bool,
        force: bool,
    ) -> Result<Vec<AgentTarget>> {
        if !enabled {
            return Ok(Vec::new());
        }
        let catalog = self.features.lock().await.local_catalog.clone();
        let mut targets = catalog.read(force).await?;
        let (home, codex) = agent_plugin::homes()?;
        let choices = agent_skill::local_policy(&home, &codex)?;
        targets.retain(|agent| choices.permits(&agent.id));
        Ok(targets)
    }
    // 新窗只取宿主已有的显示名单。目录发现与 Grok Bot 请求留到归属提交后的首次刷新。
    pub(super) async fn bot_preview(&self, access: Access) -> Value {
        let local = access.local();
        let remote = matches!(access, Access::Ready { .. } | Access::Legacy { .. })
            && self.model.read().await.options.grokbot_enabled;
        let mut snapshot = Value::Null;
        if (local || remote)
            && let Some(client) = self.desktop_client().await
            && let Ok(value) = client
                .evaluate_with_timeout(
                    format!("window.__palbooBots?.preview?.({local},{remote}) ?? null"),
                    Duration::from_millis(200),
                )
                .await
            && self
                .desktop_client()
                .await
                .is_some_and(|c| std::sync::Arc::ptr_eq(&c, &client))
        {
            snapshot = value;
        }
        json!({"previewOnly":true, "snapshot":snapshot, "pluginSetup":access.setup()})
    }

    pub(super) async fn bot_view(&self, action: Option<Value>) -> Result<Value> {
        self.bot_view_for_target(action, None).await
    }

    pub(super) async fn bot_view_for_target(
        &self,
        action: Option<Value>,
        composer_token: Option<&str>,
    ) -> Result<Value> {
        let kind = action.as_ref().and_then(|a| a["action"].as_str());
        let local = kind == Some("select-local");
        let (bot_enabled, auto_sync) = {
            let model = self.model.read().await;
            (
                model.options.grokbot_enabled,
                model.options.grokbot_auto_sync,
            )
        };
        let access = if action.is_some() {
            Access::read()
        } else {
            self.features.lock().await.local_access
        };
        ensure!(access != Access::Unreadable, "无法读取 Codex 配置");
        ensure!(access.master_enabled(), "Agent 委派已停用");
        let local_enabled = access.local();
        if matches!(access, Access::Missing | Access::Disabled) || !(local_enabled || bot_enabled) {
            let setup = access.setup().context("Agent 委派与 Grok Bot 均已关闭")?;
            ensure!(action.is_none(), "请先安装并启用 Palboo 插件");
            return Ok(json!({"pluginSetup":setup,"snapshot":null}));
        }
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
                        Access::read().local()
                    } else {
                        self.model.read().await.options.grokbot_enabled
                            && matches!(
                                Access::read(),
                                Access::Ready { .. } | Access::Legacy { .. }
                            )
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
                    const token = {composer_token};
                    if (token !== null && !window.__palbooDesktopDrag?.matches(token)) return null;
                    bridge.setLocalAgents({targets});
                    const catalog = {catalog};
                    if (catalog) bridge.setCatalog(catalog);
                    const input = {input};
                    return {{fill: input ? bridge.fill(input) : null, snapshot: bridge.read()}};
                }})()"#,
                    targets = serde_json::to_string(&targets)?,
                    catalog = json!(catalog),
                    input = json!(input),
                    composer_token = json!(composer_token)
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
        Ok(json!({"snapshot":snapshot,"autoSync":auto_sync,"pluginSetup":access.setup()}))
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::fs;

    #[tokio::test]
    async fn group_preview_does_not_wait_for_agent_discovery_or_authorize_actions() {
        use crate::features::{Entry, Preference};
        let (_dir, app) = crate::features::tests::app().await;
        let (source, target, catalog) = {
            let mut f = app.features.lock().await;
            f.local_access = Access::Ready { local: true };
            let entry = Entry::restored(Preference {
                open: true,
                placement: "sidebar".into(),
                ..Default::default()
            });
            let source = entry.owner.clone();
            f.entries.insert("bots".into(), entry);
            f.begin_main(&app.paths, "overlay", None, Some(true))
                .unwrap();
            let target = f.entries["bots"].pending.as_ref().unwrap().owner.clone();
            (source, target, f.local_catalog.clone())
        };
        // 模拟另一轮名单发现仍持有目录锁。
        let _busy = catalog.0.lock().await;
        let read = json!({"op":"read","id":"bots","owner":target});
        assert!(app.feature_request(read.clone()).await.is_err());
        app.feature_request(json!({"op":"handoff","id":"bots","owner":source,
            "pendingOwner":target,"view":{}}))
            .await
            .unwrap();
        let preview =
            tokio::time::timeout(Duration::from_secs(1), app.feature_request(read.clone()))
                .await
                .unwrap()
                .unwrap();
        assert_eq!(preview["previewOnly"], true);
        assert!(preview["snapshot"].is_null());
        assert!(
            app.feature_request(json!({"op":"action","id":"bots","owner":target,
            "data":{"action":"refresh"}}))
                .await
                .is_err()
        );
        app.features.lock().await.cancel_group();
        assert!(app.feature_request(read).await.is_err());
    }

    #[test]
    fn delegation_master_restores_the_existing_local_choice() {
        let dir = tempfile::tempdir().unwrap();
        let home = dir.path();
        let codex = home.join(".codex");
        let legacy = codex.join(SKILL);
        fs::create_dir_all(legacy.parent().unwrap()).unwrap();
        fs::write(legacy, "fixture").unwrap();
        for local in [true, false] {
            agent_skill::save_policy(&codex, local).unwrap();
            assert_eq!(access(home, &codex).unwrap(), Access::Legacy { local });
            fs::write(agent_skill::master_path(&codex), "false").unwrap();
            assert_eq!(access(home, &codex).unwrap(), Access::Paused);
            assert_eq!(agent_skill::policy(home, &codex).unwrap(), local);
            fs::write(agent_skill::master_path(&codex), "true").unwrap();
            assert_eq!(access(home, &codex).unwrap(), Access::Legacy { local });
        }
    }

    #[test]
    fn delegation_requires_an_enabled_installation_and_policy() {
        let dir = tempfile::tempdir().unwrap();
        let home = dir.path();
        let codex = home.join(".codex");
        let check = || access(home, &codex).unwrap();
        assert_eq!(check(), Access::Missing);
        let legacy = codex.join("skills/palboo");
        fs::create_dir_all(&legacy).unwrap();
        fs::write(legacy.join("SKILL.md"), "fixture").unwrap();
        assert_eq!(check(), Access::Legacy { local: true });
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
            assert_eq!(check().local(), expected);
            assert_eq!(check().setup(), (!active).then_some("enable"));
        }
    }
}
