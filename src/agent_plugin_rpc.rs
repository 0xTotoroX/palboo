// [INPUT]: Local Codex app-server on stdio.
// [OUTPUT]: Skill discovery and scoped settings writes for Palboo integration.
use anyhow::{Context, Result, bail, ensure};
use serde_json::{Value, json};
use std::{path::Path, process::Stdio};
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
        .current_dir(home)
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
