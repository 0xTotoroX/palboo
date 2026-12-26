// [INPUT]: Explicit settings actions and the existing local service sessions.
// [OUTPUT]: Offline page index and authenticated operations shared with Web Settings.
// [POS]: No parallel configuration store or arbitrary HTTP passthrough.
// [PROTOCOL]: Keep src/config_cli/AGENTS.md and tests/config-cli.mjs in sync.
use anyhow::{Context, Result, ensure};
use clap::Subcommand;
use serde_json::{Value, json};
use std::{
    path::{Path, PathBuf},
    time::Duration,
};

use crate::{app_mode, lifecycle::LocalApi};

#[derive(Subcommand)]
pub enum Action {
    /// 查看 Codex 连接状态
    Connection,
    /// 通过现有连接规则附加 Codex
    Connect {
        #[arg(long)]
        endpoint: Option<String>,
        #[arg(long)]
        target: Option<String>,
    },
    /// 断开当前 Codex 连接
    Disconnect,
    /// 测试已保存的模型服务，会实际发起测试请求
    TestModel {
        #[arg(long, default_value = "next", value_parser = ["next","prompt-enhancement","terminology"])]
        feature: String,
    },
    /// 刷新当前宿主的模型快切目录
    RefreshModels,
    /// 查看当前和下次启动的运行模式
    Mode,
    /// 切换运行模式，使用同一交接流程
    SwitchMode {
        mode: app_mode::Mode,
        #[arg(long)]
        source: Option<PathBuf>,
        #[arg(long)]
        node: Option<PathBuf>,
        #[arg(long)]
        confirm: bool,
    },
    /// 查看应用版本和可安装状态，不访问远端
    UpdateStatus,
    /// 显式检查应用更新
    CheckUpdate,
    /// 安装已检查并核对版本和摘要的应用更新
    InstallUpdate {
        version: String,
        #[arg(long)]
        sha256: String,
        #[arg(long)]
        confirm: bool,
    },
    /// 列出当前监督进程管理的开发来源
    DevSources,
    /// 在同一个开发监督进程内切换 worktree
    SwitchDevSource {
        path: PathBuf,
        #[arg(long)]
        confirm: bool,
    },
}
impl Action {
    pub(super) fn is_development(&self) -> bool {
        matches!(self, Self::DevSources | Self::SwitchDevSource { .. })
    }
    pub(super) async fn development(self, requested_data: Option<&Path>) -> Result<Value> {
        let prefs = app_mode::read_current()?;
        ensure!(
            prefs.mode == app_mode::Mode::Development,
            "开发来源仅在开发模式可用"
        );
        let source = prefs.source.context("未登记开发来源")?;
        let (data, session) = app_mode::development_settings_session(&source)?;
        if let Some(requested) = requested_data {
            ensure!(
                requested.canonicalize().ok().as_deref() == Some(data.as_path()),
                "数据目录与当前开发来源不一致"
            );
        }
        let mut url = loopback_url(session["url"].as_str().context("开发会话缺少设置地址")?)?;
        ensure!(
            url.path() == "/" && url.query().is_none() && url.fragment().is_none(),
            "开发会话地址无效"
        );
        url.set_path("/api/dev/sources");
        let client = crate::config::local_client_builder()
            .redirect(reqwest::redirect::Policy::none())
            .timeout(Duration::from_secs(600))
            .build()?;
        let request = match self {
            Self::DevSources => client.get(url),
            Self::SwitchDevSource { path, confirm } => {
                ensure!(confirm, "切换开发来源需要 --confirm");
                client.post(url).json(&json!({"path":path.canonicalize()?}))
            }
            _ => unreachable!(),
        };
        let response = request
            .bearer_auth(session["token"].as_str().context("开发会话缺少凭据")?)
            .send()
            .await?;
        let status = response.status();
        let value: Value = response.json().await?;
        ensure!(
            status.is_success(),
            "{}",
            value["message"].as_str().unwrap_or("开发来源请求失败")
        );
        Ok(value)
    }
    pub(super) async fn run(self, runtime: &LocalApi<'_>) -> Result<Value> {
        let timeout = Duration::from_secs(if matches!(self, Self::TestModel { .. }) {
            310
        } else {
            30
        });
        let request = |path, body| runtime.request_with_timeout(path, body, Some(timeout));
        match self {
            Self::Connection => Ok(request("state", None).await?["connection"].clone()),
            Self::Connect { endpoint, target } => {
                request(
                    "connect",
                    Some(json!({"endpoint":endpoint,"targetId":target})),
                )
                .await
            }
            Self::Disconnect => request("disconnect", Some(json!({}))).await,
            Self::TestModel { feature } => {
                let settings = request("settings", None).await?;
                let revision = settings["configurationRevision"]
                    .as_u64()
                    .context("无法确认模型配置修订号")?;
                request(
                    "settings/test",
                    Some(json!({"feature":feature,"expectedRevision":revision})),
                )
                .await
            }
            Self::RefreshModels => request("model-control/refresh", Some(json!({}))).await,
            Self::Mode => request("app-mode", None).await,
            Self::SwitchMode {
                mode,
                source,
                node,
                confirm,
            } => {
                ensure!(confirm, "切换运行模式需要 --confirm");
                let prior = request("app-mode", None).await?;
                let update = json!({"mode":mode,"source":source,"node":node,"expectedRevision":prior["revision"]});
                let ready = request("app-mode", Some(update)).await?;
                wait_for_transition(&ready).await
            }
            Self::UpdateStatus => request("app-update", None).await,
            Self::CheckUpdate => request("app-update/check", Some(json!({}))).await,
            Self::InstallUpdate {
                version,
                sha256,
                confirm,
            } => {
                ensure!(confirm, "安装应用更新需要 --confirm");
                let prior = request("app-update/check", Some(json!({}))).await?;
                ensure!(
                    prior["hasUpdate"] == true
                        && prior["canInstall"] == true
                        && prior["release"]["version"] == version
                        && prior["release"]["asset"]["sha256"] == sha256,
                    "安装前请检查更新并核对版本和摘要"
                );
                let update = json!({"version":version,"sha256":sha256,"currentVersion":prior["currentVersion"],"expectedRevision":prior["revision"]});
                let ready = request("app-update", Some(update)).await?;
                wait_for_transition(&ready).await
            }
            _ => unreachable!(),
        }
    }
}

fn loopback_url(raw: &str) -> Result<reqwest::Url> {
    let url = reqwest::Url::parse(raw).map_err(|_| anyhow::anyhow!("本机设置地址无效"))?;
    ensure!(
        url.scheme() == "http"
            && matches!(url.host_str(), Some("127.0.0.1"))
            && url.username().is_empty()
            && url.password().is_none()
            && url.port().is_some(),
        "设置地址必须在本机回环"
    );
    Ok(url)
}

// Acknowledge the same one-time handover as the settings UI. Keep its private URLs
// out of terminal output, including transport errors and the final return link.
async fn wait_for_transition(ready: &Value) -> Result<Value> {
    let url = loopback_url(ready["url"].as_str().context("缺少交接地址")?)?;
    let id = url
        .path()
        .strip_prefix("/switch/")
        .context("交接地址无效")?;
    ensure!(
        id.len() == 32
            && id.bytes().all(|c| c.is_ascii_hexdigit())
            && url.query().is_none()
            && url.fragment().is_none(),
        "交接地址无效"
    );
    let state = format!("{url}/state");
    let client = crate::config::local_client_builder()
        .redirect(reqwest::redirect::Policy::none())
        .timeout(Duration::from_secs(10))
        .build()?;
    let read = |request: reqwest::RequestBuilder| async move {
        let response = request.send().await?.error_for_status()?;
        response.json::<Value>().await
    };
    let ack = read(client.post(format!("{state}/start")))
        .await
        .map_err(reqwest::Error::without_url)?;
    ensure!(ack["ok"] == true, "交接未确认，请核对当前运行状态");
    tokio::time::timeout(Duration::from_secs(900), async {
        loop {
            let status = read(client.get(&state))
                .await
                .map_err(reqwest::Error::without_url)?;
            match status["phase"].as_str() {
                Some("done") => return Ok(json!({"started":true,"phase":"done"})),
                Some("failed") => {
                    anyhow::bail!("{}", status["message"].as_str().unwrap_or("交接失败"))
                }
                Some("preparing" | "switching" | "downloading" | "verifying" | "installing") => (),
                _ => anyhow::bail!("未知交接状态，请核对当前运行状态"),
            }
            tokio::time::sleep(Duration::from_millis(700)).await;
        }
    })
    .await
    .context("等待交接超时，请核对当前运行状态，勿重复提交")?
}

pub(super) fn pages() -> Value {
    let pages: &[(&str, &[&str])] = &[
        (
            "overview",
            &[
                "config get",
                "config schema",
                "config set settings (sideChatHandoffEnabled, sideChatIndependentEnabled)",
                "config set layout",
                "config workbench",
                "config set surfaces",
                "config catalog displays",
                "config set appearance",
            ],
        ),
        (
            "prompts",
            &[
                "config set settings (quickPrompts, quickPromptsEnabled, quickPromptLabelOnly, quickPromptClickMode)",
            ],
        ),
        (
            "prompt-enhancement",
            &[
                "config set settings (promptEnhancementEnabled)",
                "config action test-model --feature prompt-enhancement",
            ],
        ),
        (
            "next",
            &[
                "config set settings (enabled, generationMode, directionLibrary, selectedDirections, directionSource)",
                "config action test-model --feature next",
            ],
        ),
        (
            "model-control",
            &[
                "config get model-control",
                "config set model-control",
                "config action refresh-models",
                "config catalog models",
            ],
        ),
        ("outline", &["config set settings (answerOutlineEnabled)"]),
        (
            "terminology",
            &[
                "config get terminology",
                "config set terminology",
                "config import terminology",
                "config export terminology",
                "config action test-model --feature terminology",
            ],
        ),
        (
            "sites",
            &[
                "config get web-library",
                "config set web-library",
                "config catalog vaults",
                "config open-website",
            ],
        ),
        (
            "board",
            &[
                "config get tasks",
                "config set tasks",
                "config reminders status",
                "config reminders calendars",
                "config reminders authorize --confirm",
                "config reminders create-list --source <SOURCE_ID> --confirm",
                "tasks list",
                "tasks sync",
                "tasks remove",
                "tasks delete",
            ],
        ),
        (
            "agent-delegation",
            &[
                "config get agent-delegation",
                "config set agent-delegation",
                "plugin status",
                "agent --help",
            ],
        ),
        (
            "bots",
            &[
                "config set settings (grokbotEnabled, grokbotAutoSync)",
                "config catalog bots",
            ],
        ),
        (
            "codex-update-plan",
            &[
                "config get codex-update-plan",
                "config set codex-update-plan",
            ],
        ),
        (
            "cross-agent-memory",
            &[
                "config get cross-agent-memory",
                "config set cross-agent-memory",
            ],
        ),
        (
            "git-history",
            &[
                "config set settings (gitHistoryEnabled)",
                "config set layout (move, unpin)",
            ],
        ),
        (
            "chat-archive",
            &[
                "config set settings (chatArchiveEnabled)",
                "config archive-local-chats",
            ],
        ),
        ("lifecycle", &["config set appearance (lifecyclePreview)"]),
        (
            "general",
            &[
                "config set appearance (language, startup)",
                "config action mode",
                "config action switch-mode",
                "config action update-status",
                "config action check-update",
                "config action install-update",
            ],
        ),
        (
            "connection",
            &[
                "config action connection",
                "config action connect",
                "config action disconnect",
                "config get performance",
                "config set performance",
                "config set settings (hostRestartPolicy)",
            ],
        ),
        (
            "backup",
            &[
                "backup --help",
                "config get icloud-backup",
                "config set icloud-backup",
            ],
        ),
        (
            "dev",
            &[
                "config action dev-sources",
                "config action switch-dev-source",
            ],
        ),
    ];
    Value::Array(
        pages
            .iter()
            .map(|(page, commands)| json!({"page":page,"commands":commands}))
            .collect(),
    )
}
