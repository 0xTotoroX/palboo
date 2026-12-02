// [INPUT]: 已保存的批量归档开关、后台签收的预览 ID、本机认证设置或 CLI 的计数、范围预览、确认请求及当前桌面连接。
// [OUTPUT]: 当前宿主负责的置顶或组合保护预览、CLI 分组数量、短时预览、可选会话资料和批量结果。
// [POS]: 仅允许固定归档操作，不接收脚本、聊天 ID 列表或宿主路径。
// [PROTOCOL]: 变更时更新此头部，然后检查 AGENTS.md。
use crate::state::App;
use anyhow::{Context, Result, bail, ensure};
use clap::Args;
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use std::{sync::Arc, time::Duration};

pub(crate) const PATH: &str = "chat-archive";
pub(crate) const TIMEOUT: Duration = Duration::from_secs(180);

// 只在短临界区记录许可；宿主负责执行中的忙状态及分批停用。
pub(crate) struct Access {
    enabled: bool,
    generation: u64,
    preview: Option<String>,
}

impl Access {
    pub(crate) fn new(enabled: bool) -> Self {
        Self {
            enabled,
            generation: 0,
            preview: None,
        }
    }

    pub(crate) fn set_enabled(&mut self, enabled: bool) {
        if self.enabled && !enabled {
            self.generation += 1;
            self.preview = None;
        }
        self.enabled = enabled;
    }
}

#[derive(Args, Default, Serialize, Deserialize)]
#[serde(default, rename_all = "camelCase", deny_unknown_fields)]
pub(crate) struct Filters {
    /// 项目 ID（通过 --list 查看）或 projectless（项目外，含归属不明）
    #[arg(long, conflicts_with_all = ["list", "confirm"])]
    #[serde(skip_serializing_if = "Option::is_none")]
    project: Option<String>,
    /// 日期依据：updated 或 created（默认 updated）
    #[arg(long, value_parser = ["updated", "created"], conflicts_with_all = ["list", "confirm", "inactive_days"])]
    #[serde(skip_serializing_if = "Option::is_none")]
    date_field: Option<String>,
    /// 起始日期 YYYY-MM-DD，包含当天
    #[arg(long, conflicts_with_all = ["list", "confirm", "inactive_days"])]
    #[serde(skip_serializing_if = "Option::is_none")]
    from: Option<String>,
    /// 结束日期 YYYY-MM-DD，包含当天
    #[arg(long, conflicts_with_all = ["list", "confirm", "inactive_days"])]
    #[serde(skip_serializing_if = "Option::is_none")]
    through: Option<String>,
    /// 最近一次活动距今超过的天数
    #[arg(long, conflicts_with_all = ["list", "confirm"])]
    #[serde(skip_serializing_if = "Option::is_none")]
    inactive_days: Option<u32>,
    /// 每个项目保留最近活动的聊天数量
    #[arg(long, conflicts_with_all = ["list", "confirm"])]
    #[serde(skip_serializing_if = "Option::is_none")]
    keep_recent: Option<u32>,
    /// 保留置顶、运行中和有计划任务的聊天，停止于首次失败并复核结果
    #[arg(long, conflicts_with_all = ["list", "confirm"])]
    protect: bool,
    /// 只保留置顶聊天，运行中和关联计划任务的候选仍计入预览
    #[arg(long, conflicts_with_all = ["list", "confirm", "protect"])]
    #[serde(skip_serializing_if = "std::ops::Not::not")]
    keep_pinned: bool,
}

impl Filters {
    pub(crate) fn verify_preview(&self, result: &Value) -> Result<()> {
        let expected = serde_json::to_value(self)?;
        let fields = expected
            .as_object()
            .context("归档规则无效，请检查项目、日期和保留数量。")?;
        ensure!(
            fields.iter().all(|(key, value)| {
                (key == "protect" && value.as_bool() == Some(false))
                    || result["filters"][key] == *value
            }),
            "当前 Palboo 连接未确认所选归档规则，请重新预览。"
        );
        Ok(())
    }
}

const SOURCES: [&str; 4] = ["local", "cloud", "chatgpt", "chatgpt-work"];

pub(crate) fn verify_source(source: Option<&str>, result: &Value) -> Result<()> {
    ensure!(
        match source {
            Some(value) => result["source"] == value,
            None => result["source"].is_null() || result["source"] == "local",
        },
        "当前 Palboo 连接未确认所选聊天归档来源"
    );
    if source == Some("all") {
        let scopes = result["scopes"]
            .as_array()
            .context("未能完整读取四个归档范围，请重新预览。")?;
        ensure!(
            scopes.len() == SOURCES.len()
                && SOURCES
                    .iter()
                    .all(|source| scopes.iter().any(|s| s["source"] == *source))
                && ["total", "count"].iter().all(|key| {
                    if *key == "count" && result.get("id").is_none() {
                        return true;
                    }
                    let sum = scopes
                        .iter()
                        .try_fold(0_u64, |sum, s| sum.checked_add(s[*key].as_u64()?));
                    sum.is_some() && sum == result[*key].as_u64()
                }),
            "未能完整读取四个归档范围，请重新预览。"
        );
    }
    Ok(())
}

pub(crate) fn verify_sessions(result: &Value) -> Result<()> {
    let sessions = result["sessions"]
        .as_array()
        .context("当前 Palboo 连接未返回完整的归档会话列表，请重新预览。")?;
    ensure!(
        Some(sessions.len() as u64) == result["count"].as_u64(),
        "当前 Palboo 连接未返回完整的归档会话列表，请重新预览。"
    );
    if result["source"] == "all" {
        let mut ids = std::collections::HashSet::new();
        let mut counts = [0_u64; 4];
        for row in sessions {
            let index = SOURCES
                .iter()
                .position(|source| row["source"] == *source)
                .context("归档会话来源不明，请重新预览。")?;
            let id = row["id"]
                .as_str()
                .filter(|id| !id.is_empty())
                .context("缺少有效的归档会话标识")?;
            ensure!(ids.insert((index, id)), "归档会话重复，请重新预览。");
            counts[index] += 1;
        }
        let scopes = result["scopes"]
            .as_array()
            .context("未能完整读取四个归档范围，请重新预览。")?;
        ensure!(
            SOURCES.iter().zip(counts).all(|(source, count)| scopes
                .iter()
                .any(|s| s["source"] == *source && s["count"] == count)),
            "各来源的归档会话数量与预览不符，请重新预览。"
        );
    }
    Ok(())
}

pub(crate) async fn command(app: &App, input: Value) -> Result<Value> {
    let (operation, id, cli) = match input["op"].as_str() {
        Some("list") => ("list", None, None),
        Some("preview") => {
            let cli = match &input["cli"] {
                Value::Null => None,
                Value::String(cli) if !cli.trim().is_empty() && cli.chars().count() <= 256 => {
                    Some(cli.as_str())
                }
                _ => bail!("无效的 CLI 归档范围"),
            };
            ("preview", None, cli)
        }
        Some("apply") => {
            let id = input["id"].as_str().context("缺少有效的归档预览标识")?;
            uuid::Uuid::parse_str(id).context("缺少有效的归档预览标识")?;
            ("apply", Some(id), None)
        }
        _ => bail!("未知的本地聊天归档操作"),
    };
    let source = match input.get("source") {
        None => None,
        Some(Value::String(value))
            if matches!(value.as_str(), "all" | "cloud" | "chatgpt" | "chatgpt-work")
                && operation != "apply" =>
        {
            Some(value.as_str())
        }
        _ => bail!("无效的聊天归档来源"),
    };
    let filters = match input.get("filters") {
        Some(value) if operation == "preview" => {
            serde_json::from_value::<Filters>(value.clone())
                .context("归档规则无效，请检查项目、日期和保留数量。")?
        }
        None => Filters::default(),
        _ => bail!("归档规则只能随预览提供"),
    };
    let include_sessions = match input.get("includeSessions") {
        None => false,
        Some(Value::Bool(value)) if operation == "preview" => *value,
        _ => bail!("会话列表只能随归档预览读取"),
    };
    let client = app.desktop_client().await;
    let (client, generation) = {
        let mut access = app.chat_archive_access.lock().unwrap();
        ensure!(access.enabled, "批量归档已关闭。");
        let client = client.context("尚未连接 Codex")?;
        if operation == "apply" {
            ensure!(
                access.preview.as_deref() == id,
                "归档预览已失效，请重新预览。"
            );
            access.preview = None;
        }
        (client, access.generation)
    };
    let expression = format!(
        r#"(async () => {{
          const run = window.__companionFloatingPanel?.archiveLocalChats;
          if (!run) return {{ error: '当前 ChatGPT 桌面版无法批量归档本地聊天。' }};
          try {{ return await run({}, {}, {}, {}, {}, {}); }}
          catch (error) {{ return {{ error: String(error?.message || error) }}; }}
        }})()"#,
        json!(operation),
        json!(id),
        json!(cli),
        json!(filters),
        include_sessions,
        json!(source.unwrap_or("local")),
    );
    let result = client.evaluate_with_timeout(expression, TIMEOUT).await?;
    if let Some(error) = result["error"].as_str() {
        bail!("{error}");
    }
    if operation != "apply" {
        verify_source(source, &result)?;
    }
    if operation == "preview" {
        filters.verify_preview(&result)?;
        if include_sessions {
            verify_sessions(&result)?;
        }
    }
    // Once writes begin, retain the observed partial result even if a different
    // window has since connected. A preview from a former window is unusable.
    if operation != "apply" {
        ensure!(
            app.desktop_client()
                .await
                .is_some_and(|active| Arc::ptr_eq(&client, &active)),
            "Codex 连接已变化，请重试"
        );
    }
    ensure!(
        result.is_object(),
        "未能取得本地聊天归档结果，请在已归档的聊天中核查。"
    );
    if operation != "apply" {
        let mut access = app.chat_archive_access.lock().unwrap();
        ensure!(
            access.generation == generation,
            "归档设置已变化，请重新预览。"
        );
        if operation == "preview" {
            let id = result["id"].as_str().context("缺少有效的归档预览标识")?;
            uuid::Uuid::parse_str(id).context("缺少有效的归档预览标识")?;
            access.preview = Some(id.to_owned());
        }
    }
    Ok(result)
}
