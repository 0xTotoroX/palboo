// [INPUT]: Local Codex skill discovery, exact user installation paths and a settings revision.
// [OUTPUT]: Installation/enablement status and native skill configuration updates.
// [POS]: Shared by the authenticated settings route and the agent CLI. No long-running process.

use anyhow::{Context, Result, bail, ensure};
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use sha2::{Digest, Sha256};
use std::{
    io::ErrorKind,
    path::{Path, PathBuf},
    process::Stdio,
    time::Duration,
};
use tokio::{
    io::{AsyncBufReadExt, AsyncWriteExt, BufReader, Lines},
    process::{ChildStdin, ChildStdout, Command},
};

const SKILL: &str = "skills/palboo/SKILL.md";
static CHANGE: tokio::sync::Mutex<()> = tokio::sync::Mutex::const_new(());

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct Status {
    installed: bool,
    enabled: bool,
    revision: String,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub(crate) struct Update {
    enabled: bool,
    expected_revision: String,
}

fn codex_home(home: &Path) -> PathBuf {
    std::env::var_os("CODEX_HOME")
        .filter(|value| !value.is_empty())
        .map(PathBuf::from)
        .unwrap_or_else(|| home.join(".codex"))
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

pub(crate) fn ensure_enabled() -> Result<()> {
    let home = dirs::home_dir().context("无法定位用户目录")?;
    let codex = codex_home(&home);
    let config = match std::fs::read_to_string(codex.join("config.toml")) {
        Ok(contents) => {
            toml::from_str(&contents).map_err(|_| anyhow::anyhow!("无法读取 Codex Skill 设置"))?
        }
        Err(error) if error.kind() == ErrorKind::NotFound => return Ok(()),
        Err(_) => bail!("无法读取 Codex Skill 设置"),
    };
    ensure!(
        allowed(&config, &skill_paths(&home, &codex)),
        "Agent 委派已停用。可在 Palboo 功能开关重新启用。"
    );
    Ok(())
}

struct Rpc {
    input: ChildStdin,
    output: Lines<BufReader<ChildStdout>>,
    id: u64,
}

impl Rpc {
    async fn send(&mut self, message: Value) -> Result<()> {
        self.input.write_all(message.to_string().as_bytes()).await?;
        self.input.write_all(b"\n").await?;
        self.input.flush().await?;
        Ok(())
    }

    async fn request(&mut self, method: &str, params: Value) -> Result<Value> {
        self.id += 1;
        self.send(json!({"id": self.id, "method": method, "params": params}))
            .await?;
        while let Some(line) = self.output.next_line().await? {
            let mut message: Value = serde_json::from_str(&line)?;
            if message["id"] == self.id {
                ensure!(message.get("error").is_none(), "Codex 未能处理 Skill 设置");
                return Ok(message["result"].take());
            }
        }
        bail!("Codex 在返回 Skill 状态前退出")
    }
}

async fn discover(
    rpc: &mut Rpc,
    home: &Path,
    candidates: &[PathBuf],
) -> Result<(Status, Option<String>)> {
    let data = rpc
        .request("skills/list", json!({"cwds":[home],"forceReload":true}))
        .await?;
    let skills = data["data"]
        .as_array()
        .and_then(|entries| entries.first())
        .and_then(|entry| entry["skills"].as_array())
        .context("Codex 未返回 Skill 列表")?;
    let mut installed = skills.iter().filter(|skill| {
        skill["name"] == "palboo"
            && skill["scope"] == "user"
            && skill["pluginId"].is_null()
            && skill["path"]
                .as_str()
                .is_some_and(|path| matches_path(path, candidates))
    });
    let entry = installed.next();
    ensure!(
        installed.next().is_none(),
        "检测到两份 palboo Skill，请只保留日常使用的安装"
    );
    let path = entry
        .and_then(|skill| skill["path"].as_str())
        .map(str::to_owned);
    let enabled = entry.is_some_and(|skill| skill["enabled"] == true);
    let revision = format!("{:x}", Sha256::digest(json!([path, enabled]).to_string()));
    Ok((
        Status {
            installed: path.is_some(),
            enabled,
            revision,
        },
        path,
    ))
}

async fn native(update: Option<Update>) -> Result<Status> {
    let home = dirs::home_dir().context("无法定位用户目录")?;
    let codex = codex_home(&home);
    let candidates = skill_paths(&home, &codex);
    let binary = crate::config::find_codex().context("未找到本机 Codex")?;
    let mut child = Command::new(binary)
        .args(["app-server", "--listen", "stdio://"])
        .current_dir(&home)
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::null())
        .kill_on_drop(true)
        .spawn()
        .context("无法连接本机 Codex Skill 管理")?;
    let mut rpc = Rpc {
        input: child.stdin.take().context("Codex 输入不可用")?,
        output: BufReader::new(child.stdout.take().context("Codex 输出不可用")?).lines(),
        id: 0,
    };
    rpc.request(
        "initialize",
        json!({
            "clientInfo":{"name":"palboo","version":env!("CARGO_PKG_VERSION")},
            "capabilities":{"experimentalApi":true}
        }),
    )
    .await?;
    rpc.send(json!({"method":"initialized"})).await?;
    let (status, path) = discover(&mut rpc, &home, &candidates).await?;
    let Some(update) = update else {
        return Ok(status);
    };
    let path = path.context("尚未安装 palboo Skill")?;
    ensure!(
        status.revision == update.expected_revision,
        "Skill 状态已变化，请刷新后再试"
    );
    if status.enabled == update.enabled {
        return Ok(status);
    }
    let written = rpc
        .request(
            "skills/config/write",
            json!({"path":path,"enabled":update.enabled}),
        )
        .await?;
    ensure!(
        written["effectiveEnabled"] == update.enabled,
        "Codex 未能应用此 Skill 设置"
    );
    let (status, _) = discover(&mut rpc, &home, &candidates).await?;
    ensure!(
        status.installed && status.enabled == update.enabled,
        "无法确认 Codex Skill 设置已生效"
    );
    Ok(status)
}

pub(crate) async fn settings(update: Option<Update>) -> Result<Status> {
    let _guard = if update.is_some() {
        Some(CHANGE.lock().await)
    } else {
        None
    };
    tokio::time::timeout(Duration::from_secs(7), native(update))
        .await
        .context("本机 Codex Skill 设置响应超时")?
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
