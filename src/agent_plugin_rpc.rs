// [INPUT]: Local Codex app-server on stdio.
// [OUTPUT]: Scoped settings writes and a read-only snapshot of the local plugin hook.
use anyhow::{Context, Result, bail, ensure};
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use std::{path::Path, process::Stdio, time::Duration};
use tokio::{
    io::{AsyncBufReadExt, AsyncWriteExt, BufReader, Lines},
    process::{ChildStdin, ChildStdout, Command},
};
pub(super) struct Rpc {
    _child: tokio::process::Child,
    input: ChildStdin,
    output: Lines<BufReader<ChildStdout>>,
    id: u64,
}

#[derive(Debug, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub(crate) enum TrustStatus {
    Untrusted,
    Modified,
    Trusted,
    Managed,
}

#[derive(Debug, PartialEq, Serialize)]
#[serde(
    tag = "state",
    rename_all = "camelCase",
    rename_all_fields = "camelCase"
)]
pub(crate) enum ProgressHook {
    Registered {
        trust_status: TrustStatus,
        enabled: bool,
    },
    NotRegistered,
    Unavailable,
}

fn hook_status(reply: &Value, cwd: &Path) -> Option<ProgressHook> {
    let [entry] = reply["data"].as_array()?.as_slice() else {
        return None;
    };
    if Path::new(entry["cwd"].as_str()?) != cwd {
        return None;
    }
    let mut hooks = entry["hooks"].as_array()?.iter().filter(|hook| {
        hook["pluginId"] == crate::agent_plugin::ID
            && hook["source"] == "plugin"
            && hook["eventName"] == "postToolUse"
    });
    let Some(hook) = hooks.next() else {
        return (entry["errors"].as_array()?.is_empty()
            && entry["warnings"].as_array()?.is_empty())
        .then_some(ProgressHook::NotRegistered);
    };
    // An unfamiliar or ambiguous response cannot confirm the status of our hook.
    if hooks.next().is_some() || hook["handlerType"] != "command" {
        return None;
    }
    Some(ProgressHook::Registered {
        trust_status: serde_json::from_value(hook["trustStatus"].clone()).ok()?,
        enabled: hook["enabled"].as_bool()?,
    })
}

pub(crate) async fn progress_hook(home: &Path) -> ProgressHook {
    let inspect = async {
        let mut rpc = connect(home).await?;
        let reply = rpc.request("hooks/list", json!({"cwds":[home]})).await?;
        hook_status(&reply, home).context("无法确认本机进度钩子状态")
    };
    match tokio::time::timeout(Duration::from_secs(5), inspect).await {
        Ok(Ok(status)) => status,
        _ => ProgressHook::Unavailable,
    }
}

impl Rpc {
    async fn send(&mut self, message: Value) -> Result<()> {
        self.input.write_all(message.to_string().as_bytes()).await?;
        self.input.write_all(b"\n").await?;
        self.input.flush().await?;
        Ok(())
    }

    pub(super) async fn request(&mut self, method: &str, params: Value) -> Result<Value> {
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

pub(super) async fn connect(home: &Path) -> Result<Rpc> {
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
        _child: child,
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
    Ok(rpc)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn reports_codex_trust_and_enablement_independently() {
        let cwd = Path::new("/home/local");
        for trust in ["managed", "trusted", "modified", "untrusted"] {
            for enabled in [true, false] {
                let hook = json!({"pluginId":crate::agent_plugin::ID, "source":"plugin",
                    "eventName":"postToolUse","handlerType":"command","trustStatus":trust,"enabled":enabled});
                let reply = json!({"data":[{"cwd":cwd,"hooks":[hook]}]});
                assert_eq!(
                    serde_json::to_value(hook_status(&reply, cwd).unwrap()).unwrap(),
                    json!({"state":"registered","trustStatus":trust,"enabled":enabled})
                );
            }
        }
    }

    #[test]
    fn distinguishes_missing_from_incomplete_or_ambiguous_discovery() {
        let cwd = Path::new("/home/local");
        let hook = json!({"pluginId":crate::agent_plugin::ID, "source":"plugin",
            "eventName":"postToolUse","handlerType":"command","trustStatus":"trusted","enabled":true});
        let mut other = hook.clone();
        other["pluginId"] = json!("task-progress@another-market");
        let mut reply = json!({"data":[{"cwd":cwd,"hooks":[other],"errors":[],"warnings":[]}]});
        assert_eq!(hook_status(&reply, cwd), Some(ProgressHook::NotRegistered));
        reply["data"][0]["errors"] = json!([{"message":"failed to load hook source"}]);
        assert_eq!(hook_status(&reply, cwd), None);
        reply["data"][0]["hooks"] = json!([hook, hook]);
        assert_eq!(hook_status(&reply, cwd), None);
        reply["data"][0]["hooks"] = json!([hook]);
        assert_eq!(hook_status(&reply, Path::new("/another")), None);
        reply["data"][0]["hooks"][0]["trustStatus"] = json!("futureStatus");
        assert_eq!(hook_status(&reply, cwd), None);
        assert_eq!(hook_status(&Value::Null, cwd), None);
    }
}
