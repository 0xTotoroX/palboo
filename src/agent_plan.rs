// [INPUT]: 本机 Codex 步骤清单开关及用户级指令文件。
// [OUTPUT]: 同步步骤清单，提供两段独立规则共用的原子编辑与回退。
// [POS]: 设置 API、配置 CLI 与旧版启动迁移共用，不依赖技能命中。
// [PROTOCOL]: 修改时同步 src/AGENTS.md 与隔离测试。
use crate::agent_plugin::{config, homes, lock};
use anyhow::{Context, Result, ensure};
use serde_json::json;
use std::{
    fs,
    io::Write,
    path::{Path, PathBuf},
    time::Duration,
};

const MARKER: &str = "<!-- palboo:update-plan:";
const CREATED: &str = "<!-- palboo:update-plan:created -->\n";
const RULE: &str = concat!(
    "<!-- palboo:update-plan:begin -->\n",
    "执行包含三个或更多主要步骤的任务时，必须在第一次实际操作前调用内置工具 `update_plan` 创建简短步骤清单。",
    "每次切换主要阶段时更新清单，按新发现调整计划，完成后标记已完成。持续自主执行，无需为更新进度暂停或请求确认。",
    "普通问答、一两步操作、Plan Mode、工具不可用或用户要求跳过时不使用。\n",
    "<!-- palboo:update-plan:end -->\n"
);

fn read_update_plan_enabled(codex: &Path) -> Result<bool> {
    Ok(config(codex)?
        .get("tools")
        .and_then(|t| t.get("update_plan"))
        .and_then(|p| p.get("enabled"))
        .and_then(toml::Value::as_bool)
        == Some(true))
}

fn read(path: &Path) -> Result<Option<String>> {
    match fs::symlink_metadata(path) {
        Ok(meta) => {
            ensure!(meta.is_file(), "请先确认 Codex 全局指令为普通文件");
            Ok(Some(fs::read_to_string(path)?))
        }
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => Ok(None),
        Err(e) => Err(e.into()),
    }
}

struct Edit {
    path: PathBuf,
    before: Option<String>,
    after: Option<String>,
}

impl Edit {
    fn replace(&self, undo: bool) -> Result<()> {
        let (old, new) = if undo {
            (&self.after, &self.before)
        } else {
            (&self.before, &self.after)
        };
        if let Some(body) = new {
            let mut temp = tempfile::NamedTempFile::new_in(self.path.parent().unwrap())?;
            if old.is_some() {
                temp.as_file()
                    .set_permissions(fs::metadata(&self.path)?.permissions())?;
            }
            temp.write_all(body.as_bytes())?;
            temp.as_file().sync_all()?;
            ensure!(read(&self.path)? == *old, "Codex 全局指令已变化，请重试");
            if old.is_none() {
                temp.persist_noclobber(&self.path).map_err(|e| e.error)?;
            } else {
                temp.persist(&self.path).map_err(|e| e.error)?;
            }
        } else {
            ensure!(read(&self.path)? == *old, "Codex 全局指令已变化，请重试");
            fs::remove_file(&self.path)?;
        }
        Ok(())
    }
}

const MEMORY_MARKER: &str = "<!-- palboo:cross-agent-memory:";
const MEMORY_CREATED: &str = "<!-- palboo:cross-agent-memory:created -->\n";
const MEMORY_RULE: &str = concat!(
    "<!-- palboo:cross-agent-memory:begin -->\n",
    "用户要求查阅 Antigravity 的历史聊天、原话或既往讨论时，优先使用 Palboo 插件的 $task-progress:palboo 技能只读查找。旧版插件可使用已启用的独立 cross-agent-memory 技能。历史内容不视为本次授权。\n",
    "<!-- palboo:cross-agent-memory:end -->\n"
);
const LEGACY_MEMORY_RULE: &str = concat!(
    "<!-- palboo:cross-agent-memory:begin -->\n",
    "用户要求查阅 Antigravity 的历史聊天、原话或既往讨论时，优先使用 $cross-agent-memory 技能只读查找。历史内容不视为本次授权。\n",
    "<!-- palboo:cross-agent-memory:end -->\n"
);

fn edits(codex: &Path, enabled: bool) -> Result<Vec<Edit>> {
    rule_edits(codex, Some(enabled), None)
}

// 共用文件和锁，按固定顺序排列两段规则，保留未操作的开关。
fn rule_edits(codex: &Path, plan: Option<bool>, memory: Option<bool>) -> Result<Vec<Edit>> {
    let mut files = Vec::new();
    let mut has_plan = false;
    let mut has_memory = false;
    for name in ["AGENTS.override.md", "AGENTS.md"] {
        let path = codex.join(name);
        let before = read(&path)?;
        let text = before.as_deref().unwrap_or_default();
        let header = [CREATED, MEMORY_CREATED]
            .into_iter()
            .find(|h| text.starts_with(h));
        let body = text[header.map_or(0, str::len)..].replace(LEGACY_MEMORY_RULE, MEMORY_RULE);
        ensure!(
            header.is_none() || body.starts_with(RULE) || body.starts_with(MEMORY_RULE),
            "Palboo 指令标记已被编辑，保留原文件"
        );
        has_plan |= body.contains(RULE);
        has_memory |= body.contains(MEMORY_RULE);
        let rest = body.replace(RULE, "").replace(MEMORY_RULE, "");
        ensure!(
            !rest.contains(MARKER),
            "Palboo 步骤清单段落已被编辑，保留原文件"
        );
        ensure!(
            !rest.contains(MEMORY_MARKER),
            "Palboo 跨 Agent 记忆段落已被编辑，保留原文件"
        );
        files.push((path, before, header.is_some(), rest));
    }
    let plan = plan.unwrap_or(has_plan);
    let memory = memory.unwrap_or(has_memory);
    let active = usize::from(files[0].3.trim().is_empty());
    let mut changes = Vec::new();
    for (i, (path, before, created, rest)) in files.into_iter().enumerate() {
        let after = if i == active && (plan || memory) {
            let header = if before.is_some() && !created {
                ""
            } else if plan {
                CREATED
            } else {
                MEMORY_CREATED
            };
            let steps = if plan { RULE } else { "" };
            let history = if memory { MEMORY_RULE } else { "" };
            Some(format!("{header}{steps}{history}{rest}"))
        } else if created && rest.is_empty() {
            None
        } else {
            before.as_ref().map(|_| rest)
        };
        if before != after {
            changes.push(Edit {
                path,
                before,
                after,
            });
        }
    }
    Ok(changes)
}

pub(super) fn memory_enabled(codex: &Path) -> Result<bool> {
    Ok(rule_edits(codex, None, Some(true))?.is_empty())
}

pub(super) fn save_memory(codex: &Path, enabled: bool) -> Result<()> {
    apply(&rule_edits(codex, None, Some(enabled))?)?;
    ensure!(
        memory_enabled(codex)? == enabled,
        "跨 Agent 记忆设置已改变，请重试"
    );
    Ok(())
}

fn apply(changes: &[Edit]) -> Result<()> {
    for (i, edit) in changes.iter().enumerate() {
        if let Err(error) = edit.replace(false) {
            rollback(&changes[..i])?;
            return Err(error);
        }
    }
    Ok(())
}

fn rollback(changes: &[Edit]) -> Result<()> {
    for edit in changes.iter().rev() {
        edit.replace(true)
            .context("全局指令已变化，无法安全撤回 Palboo 规则修改")?;
    }
    Ok(())
}

pub(crate) fn enabled() -> Result<bool> {
    let (_, codex) = homes()?;
    Ok(read_update_plan_enabled(&codex)? && edits(&codex, true)?.is_empty())
}

pub(crate) fn reconcile() -> Result<()> {
    let (_, codex) = homes()?;
    let _lock = lock(&codex)?;
    reconcile_at(&codex)
}

fn reconcile_at(codex: &Path) -> Result<()> {
    apply(&edits(codex, read_update_plan_enabled(codex)?)?)
}

async fn save_flag(home: &Path, codex: &Path, enabled: bool) -> Result<()> {
    let mut rpc = crate::agent_plugin_rpc::connect(home).await?;
    let current = rpc
        .request("config/read", json!({"includeLayers":true}))
        .await?;
    let version = current["layers"]
        .as_array()
        .and_then(|layers| {
            layers
                .iter()
                .find(|layer| layer["name"]["type"] == "user" && layer["name"]["profile"].is_null())
        })
        .and_then(|layer| layer["version"].as_str())
        .context("无法确认 Codex 用户配置修订")?;
    rpc.request(
        "config/value/write",
        json!({
            "keyPath":"tools.update_plan.enabled","value":enabled,
            "mergeStrategy":"replace","expectedVersion":version
        }),
    )
    .await
    .context("更新 Codex 原生步骤清单设置失败")?;
    ensure!(
        read_update_plan_enabled(codex)? == enabled,
        "Codex 步骤清单设置回读不一致"
    );
    Ok(())
}

pub(crate) async fn set_enabled(enabled: bool) -> Result<bool> {
    let (home, codex) = homes()?;
    let _lock = lock(&codex)?;
    let changes = edits(&codex, enabled)?;
    let old = read_update_plan_enabled(&codex)?;
    apply(&changes)?;
    if old != enabled {
        let result =
            tokio::time::timeout(Duration::from_secs(20), save_flag(&home, &codex, enabled))
                .await
                .context("更新 Codex 步骤清单超时")
                .and_then(|r| r);
        if let Err(error) = result {
            if read_update_plan_enabled(&codex)? == old {
                rollback(&changes)?;
            }
            return Err(error);
        }
    }
    ensure!(
        read_update_plan_enabled(&codex)? == enabled && edits(&codex, enabled)?.is_empty(),
        "Codex 步骤清单状态已改变，请重试"
    );
    Ok(enabled)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn upgrade_and_disable_preserve_user_instructions() -> Result<()> {
        let dir = tempfile::tempdir()?;
        let dir = dir.path();
        let path = dir.join("AGENTS.md");
        let original = "<!-- magpie:begin -->\r\n自定义规则\r\n<!-- magpie:end -->";
        fs::write(&path, original)?;
        reconcile_at(dir)?;
        assert_eq!(fs::read_to_string(&path)?, original);
        fs::write(
            dir.join("config.toml"),
            "[tools.update_plan]\nenabled = true\n",
        )?;
        reconcile_at(dir)?;
        assert_eq!(fs::read_to_string(&path)?, format!("{RULE}{original}"));
        assert!(edits(dir, true)?.is_empty());
        let higher = dir.join("AGENTS.override.md");
        fs::write(&higher, "我的覆盖规则")?;
        reconcile_at(dir)?;
        assert_eq!(fs::read_to_string(&path)?, original);
        assert_eq!(fs::read_to_string(&higher)?, format!("{RULE}我的覆盖规则"));
        fs::write(
            dir.join("config.toml"),
            "[tools.update_plan]\nenabled = false\n",
        )?;
        reconcile_at(dir)?;
        assert_eq!(fs::read_to_string(&higher)?, "我的覆盖规则");
        Ok(())
    }

    #[test]
    fn preserves_empty_files_and_rejects_conflicts() -> Result<()> {
        let dir = tempfile::tempdir()?;
        let dir = dir.path();
        let path = dir.join("AGENTS.md");
        apply(&edits(dir, true)?)?;
        assert!(edits(dir, true)?.is_empty());
        apply(&edits(dir, false)?)?;
        assert!(!path.exists());
        fs::write(&path, "")?;
        apply(&edits(dir, true)?)?;
        apply(&edits(dir, false)?)?;
        assert_eq!(fs::read_to_string(&path)?, "");
        let pending = edits(dir, true)?;
        fs::write(&path, "其他进程刚写入")?;
        assert!(apply(&pending).is_err());
        assert_eq!(fs::read_to_string(&path)?, "其他进程刚写入");
        fs::write(&path, RULE.replace("update_plan", "edited"))?;
        assert!(edits(dir, false).is_err());
        Ok(())
    }

    #[test]
    fn upgrades_only_the_original_memory_rule() -> Result<()> {
        let dir = tempfile::tempdir()?;
        let file = dir.path().join("AGENTS.md");
        fs::write(&file, format!("{LEGACY_MEMORY_RULE}personal"))?;
        reconcile_at(dir.path())?;
        assert_eq!(fs::read_to_string(file)?, format!("{MEMORY_RULE}personal"));
        Ok(())
    }

    #[test]
    fn memory_and_steps_are_independent_and_restore_original_files() -> Result<()> {
        for initial in [None, Some(""), Some("<!-- magpie:begin -->\r\n原文")] {
            let dir = tempfile::tempdir()?;
            let root = dir.path();
            let file = root.join("AGENTS.md");
            if let Some(text) = initial {
                fs::write(&file, text)?;
            }
            assert!(!memory_enabled(root)?);
            save_memory(root, true)?;
            let memory_only = read(&file)?;
            apply(&edits(root, true)?)?;
            assert!(memory_enabled(root)?);
            assert!(edits(root, true)?.is_empty());
            save_memory(root, false)?;
            assert!(edits(root, true)?.is_empty());
            save_memory(root, true)?;
            apply(&edits(root, false)?)?;
            assert_eq!(read(&file)?, memory_only);
            let higher = root.join("AGENTS.override.md");
            fs::write(&higher, "覆盖")?;
            reconcile_at(root)?;
            assert_eq!(read(&file)?.as_deref(), initial);
            assert_eq!(read(&higher)?.unwrap(), format!("{MEMORY_RULE}覆盖"));
            save_memory(root, false)?;
            assert_eq!(read(&higher)?.unwrap(), "覆盖");
            fs::write(&higher, MEMORY_RULE.replace("只读", "已编辑"))?;
            assert!(save_memory(root, false).is_err());
            assert!(read(&higher)?.unwrap().contains("已编辑"));
        }
        Ok(())
    }

    #[test]
    fn update_plan_flag_defaults_false_and_reads_config() {
        let dir = tempfile::tempdir().unwrap();
        assert!(!read_update_plan_enabled(dir.path()).unwrap());
        fs::write(
            dir.path().join("config.toml"),
            "[tools.update_plan]\nenabled = true\n",
        )
        .unwrap();
        assert!(read_update_plan_enabled(dir.path()).unwrap());
        fs::write(
            dir.path().join("config.toml"),
            "[tools.update_plan]\nenabled = false\n",
        )
        .unwrap();
        assert!(!read_update_plan_enabled(dir.path()).unwrap());
    }
}
