// [INPUT]: 本机 Codex 技能入口、启用策略与用户级指令。
// [OUTPUT]: 查询或修改跨 Agent 记忆增强，不读取历史、不安装或启停技能。
// [POS]: 设置与 CLI 共用，写入前由 Codex 核实插件技能，兼容旧独立技能。
// [PROTOCOL]: 修改时核对 src/AGENTS.md 与隔离接入测试。
use crate::{agent_plan, agent_plugin, agent_skill};
use anyhow::{Context, Result, ensure};
use serde::Serialize;
use serde_json::json;
use std::{path::Path, time::Duration};

const NAME: &str = "cross-agent-memory";
const BUNDLED: &str = "task-progress:palboo";

fn complete(skill: &Path) -> bool {
    skill.is_file()
        && skill.parent().is_some_and(|root| {
            root.join("references/cross-agent-memory.md").is_file()
                && root.join("scripts/antigravity.py").is_file()
        })
}

fn bundled(codex: &Path, cfg: &toml::Value) -> bool {
    if cfg
        .get("plugins")
        .and_then(|plugins| plugins.get(agent_plugin::ID))
        .and_then(|plugin| plugin.get("enabled"))
        .and_then(toml::Value::as_bool)
        != Some(true)
    {
        return false;
    }
    let cache = codex.join("plugins/cache/palboo-local/task-progress");
    std::fs::read_dir(cache)
        .into_iter()
        .flatten()
        .flatten()
        .any(|version| {
            let path = version.path().join("skills/palboo/SKILL.md");
            complete(&path) && agent_skill::allowed(cfg, BUNDLED, &[path])
        })
}

#[derive(Serialize)]
pub(crate) struct Status {
    enabled: bool,
    available: bool,
}

// 打开总览或重新聚焦时只查本地入口和禁用项，避免反复启动 Codex。
fn available(home: &Path, codex: &Path) -> bool {
    let relative = format!("skills/{NAME}/SKILL.md");
    let paths = [codex.join(&relative), home.join(".agents").join(&relative)];
    agent_plugin::config(codex).is_ok_and(|cfg| {
        bundled(codex, &cfg)
            || (paths.iter().any(|path| path.is_file()) && agent_skill::allowed(&cfg, NAME, &paths))
    })
}

pub(crate) fn read() -> Result<Status> {
    let (home, codex) = agent_plugin::homes()?;
    Ok(Status {
        enabled: agent_plan::memory_enabled(&codex)?,
        available: available(&home, &codex),
    })
}

async fn verify(home: &Path) -> Result<()> {
    let mut rpc = crate::agent_plugin_rpc::connect(home).await?;
    let result = rpc
        .request("skills/list", json!({"cwds":[home], "forceReload":true}))
        .await?;
    ensure!(
        result["data"]
            .as_array()
            .into_iter()
            .flatten()
            .flat_map(|entry| entry["skills"].as_array().into_iter().flatten())
            .any(|s| {
                s["enabled"] == true
                    && s["scope"] == "user"
                    && ((s["name"] == NAME && s["pluginId"].is_null())
                        || (s["name"] == BUNDLED
                            && s["pluginId"] == agent_plugin::ID
                            && s["path"]
                                .as_str()
                                .is_some_and(|path| complete(Path::new(path)))))
            }),
        "Codex 未加载 Palboo 的跨 Agent 记忆功能或旧版 cross-agent-memory 技能"
    );
    Ok(())
}

pub(crate) async fn set_enabled(enabled: bool) -> Result<Status> {
    let (home, codex) = agent_plugin::homes()?;
    if enabled {
        ensure!(
            available(&home, &codex),
            "请先在 Codex 安装或更新并启用 Palboo 插件（cross-agent-memory）"
        );
        tokio::time::timeout(Duration::from_secs(10), verify(&home))
            .await
            .context("核对 Codex 技能超时")??;
    }
    let _lock = agent_plugin::lock(&codex)?;
    ensure!(
        !enabled || available(&home, &codex),
        "技能状态已改变，请重试"
    );
    agent_plan::save_memory(&codex, enabled)?;
    read()
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::fs;

    #[test]
    fn detects_a_disabled_link_without_changing_delegation() -> Result<()> {
        let home = tempfile::tempdir()?;
        let codex = home.path().join(".codex");
        let link = codex.join("skills").join(NAME);
        fs::create_dir_all(link.parent().unwrap())?;
        let library = home.path().join("library");
        fs::create_dir(&library)?;
        let skill = library.join("SKILL.md");
        fs::write(&skill, "test")?;
        std::os::unix::fs::symlink(&library, link)?;
        assert!(available(home.path(), &codex));
        let cfg = codex.join("config.toml");
        fs::write(
            &cfg,
            format!(
                "[[skills.config]]\npath = '{}'\nenabled = false",
                skill.display()
            ),
        )?;
        assert!(!available(home.path(), &codex));
        fs::write(&cfg, "[[skills.config]]\nname = 'palboo'\nenabled = false")?;
        assert!(available(home.path(), &codex));
        fs::write(
            &cfg,
            "[[skills.config]]\nname = 'cross-agent-memory'\nenabled = false",
        )?;
        assert!(!available(home.path(), &codex));
        Ok(())
    }
}
