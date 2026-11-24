// [INPUT]: 已认证请求中的宿主/聊天身份和数量、当前 CDP 连接及宿主 thread/read 元数据。
// [OUTPUT]: 只读当前聊天的 Git 快照，或可区分的 noChat/unavailable 状态。
// [POS]: HTTP 与桌面 binding 共用的身份边界；Git 操作交给 git_history。
// [PROTOCOL]: 变更时更新此头部，然后检查 AGENTS.md。

use crate::{cdp::Client, state::App};
use serde::Deserialize;
use serde_json::{Value, json};
use std::{path::PathBuf, sync::Arc, time::Duration};

const HOST_READ: &str = include_str!("chat_git_host.js");
const MAX_LIMIT: usize = 500;

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub(crate) struct Input {
    thread_id: Option<String>,
    host_id: Option<String>,
    limit: Option<usize>,
}

pub(crate) fn unavailable() -> Value {
    json!({"status":"unavailable","message":"无法读取当前聊天的项目。"})
}

pub(crate) fn invalid_request() -> Value {
    json!({"status":"unavailable","code":"invalid_request","message":"聊天身份或读取数量无效。"})
}

async fn current(app: &App, client: &Arc<Client>) -> bool {
    !client.is_closed()
        && app
            .desktop_client()
            .await
            .is_some_and(|active| Arc::ptr_eq(&active, client))
}

async fn host_read(client: &Client, thread: &str, instance: Option<&str>) -> Value {
    let expression = format!(
        "({HOST_READ})({}, {}, {})",
        json!(thread),
        json!(crate::cdp::desktop_owner()),
        json!(instance)
    );
    client
        .evaluate_with_timeout(expression, Duration::from_secs(6))
        .await
        .unwrap_or_default()
}

pub(crate) async fn read(app: &App, sender: Option<&Arc<Client>>, input: Input) -> Value {
    let limit = input.limit.unwrap_or(50);
    if !(1..=MAX_LIMIT).contains(&limit) {
        return invalid_request();
    }
    let thread = input.thread_id.as_deref().unwrap_or_default();
    if thread.len() > 256 || thread.chars().any(char::is_control) {
        return invalid_request();
    }
    if thread.trim().is_empty() || input.host_id.as_deref() != Some("local") {
        return json!({"status":"noChat"});
    }
    let Some(client) = app.desktop_client().await else {
        return unavailable();
    };
    if client.is_closed() || sender.is_some_and(|sender| !Arc::ptr_eq(sender, &client)) {
        return unavailable();
    }

    let metadata = host_read(&client, thread, None).await;
    if metadata["status"] == "noChat" {
        return json!({"status":"noChat"});
    }
    let (Some(instance), Some(cwd)) = (metadata["instanceId"].as_str(), metadata["cwd"].as_str())
    else {
        return unavailable();
    };
    let cwd = PathBuf::from(cwd);
    if metadata["status"] != "bound"
        || metadata["threadId"] != thread
        || metadata["hostId"] != "local"
        || instance.is_empty()
        || !cwd.is_absolute()
        || !current(app, &client).await
    {
        return unavailable();
    }
    let snapshot =
        tokio::task::spawn_blocking(move || crate::git_history::snapshot(&cwd, limit)).await;
    // Git 读取期间，用户可能切换聊天或宿主可能重新连接。
    let binding = host_read(&client, thread, Some(instance)).await;
    if !current(app, &client).await {
        return unavailable();
    }
    match binding["status"].as_str() {
        Some("bound") => {
            let Ok(mut snapshot) = snapshot else {
                return unavailable();
            };
            if snapshot["status"] == "unavailable" {
                return unavailable();
            }
            if limit == MAX_LIMIT && snapshot["hasMore"] == true {
                snapshot["limitReached"] = json!(true);
            }
            snapshot
        }
        Some("noChat") => json!({"status":"noChat"}),
        _ => unavailable(),
    }
}
