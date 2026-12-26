// [INPUT]: 已认证请求中的宿主/聊天身份和 Git 操作、当前 CDP 连接及宿主线程目录或旧版 thread/read 元数据。
// [OUTPUT]: 固定窗格的轻量聊天身份、当前聊天的 Git 提交图、提交文件统计、工作树比较或可区分的失败状态。
// [POS]: HTTP 与桌面 binding 共用的身份边界；Git 操作交给 git_history。
// [PROTOCOL]: 变更时更新此头部，然后检查 AGENTS.md。

use crate::{cdp::Client, state::App};
use serde::Deserialize;
use serde_json::{Value, json};
use std::{path::PathBuf, sync::Arc, time::Duration};

const HOST_READ: &str = include_str!("chat_git_host.js");
const MAX_LIMIT: usize = 500;

#[derive(Deserialize)]
#[serde(rename_all = "lowercase")]
enum Op {
    Files,
    Compare,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub(crate) struct Input {
    thread_id: Option<String>,
    host_id: Option<String>,
    limit: Option<usize>,
    op: Option<Op>,
    commit: Option<String>,
    base: Option<String>,
    other: Option<String>,
}

enum Query<'a> {
    List(usize),
    Files(&'a str),
    Compare { base: &'a str, other: &'a str },
}

impl Input {
    fn query(&self) -> Option<Query<'_>> {
        let limit = self.limit.unwrap_or(50);
        if !(1..=MAX_LIMIT).contains(&limit) {
            return None;
        }
        let oid = |value: &str| crate::git_history::object_id(value.as_bytes()).is_some();
        match (
            &self.op,
            self.commit.as_deref(),
            self.base.as_deref(),
            self.other.as_deref(),
        ) {
            (None, None, None, None) => Some(Query::List(limit)),
            (Some(Op::Files), Some(commit), None, None) if oid(commit) => {
                Some(Query::Files(commit))
            }
            (Some(Op::Compare), None, Some(base), Some(other)) if oid(base) && oid(other) => {
                Some(Query::Compare { base, other })
            }
            _ => None,
        }
    }
}

pub(crate) fn unavailable() -> Value {
    json!({"status":"unavailable","message":"无法读取当前聊天的项目。"})
}

pub(crate) fn invalid_request() -> Value {
    json!({"status":"unavailable","code":"invalid_request","message":"聊天身份或 Git 读取参数无效。"})
}

async fn current_client(app: &App, expected: Option<&Arc<Client>>) -> Option<Arc<Client>> {
    if !app.model.read().await.options.git_history_enabled {
        return None;
    }
    app.desktop_client().await.filter(|client| {
        !client.is_closed() && expected.is_none_or(|expected| Arc::ptr_eq(expected, client))
    })
}

pub(crate) async fn host_read(
    client: &Client,
    thread: Option<&str>,
    instance: Option<&str>,
) -> Value {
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

pub(crate) async fn feature_read(
    app: &App,
    sender: Option<&Arc<Client>>,
    data: Option<&Value>,
) -> Value {
    if let Some(data) = data {
        return match serde_json::from_value(data.clone()) {
            Ok(input) => read(app, sender, input).await,
            Err(_) => invalid_request(),
        };
    }
    let Some(client) = current_client(app, sender).await else {
        return unavailable();
    };
    // 工作台轮询只取目标；需要列表或详情时才解析 cwd 并访问仓库。
    let result = host_read(&client, None, None).await;
    if current_client(app, Some(&client)).await.is_none() {
        return unavailable();
    }
    match result["status"].as_str() {
        Some("ready") => json!({"status":"ready","chatIdentity":result["chatIdentity"]}),
        Some("noChat") => json!({"status":"noChat", "chatIdentity":null}),
        _ => unavailable(),
    }
}

pub(crate) async fn read(app: &App, sender: Option<&Arc<Client>>, input: Input) -> Value {
    let Some(query) = input.query() else {
        return invalid_request();
    };
    let thread = input.thread_id.as_deref().unwrap_or_default();
    if thread.len() > 256 || thread.chars().any(char::is_control) {
        return invalid_request();
    }
    if thread.trim().is_empty() || input.host_id.as_deref() != Some("local") {
        return json!({"status":"noChat"});
    }
    let Some(client) = current_client(app, sender).await else {
        return unavailable();
    };

    let metadata = host_read(&client, Some(thread), None).await;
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
        || current_client(app, Some(&client)).await.is_none()
    {
        return unavailable();
    }
    let mut snapshot = match query {
        Query::List(limit) => crate::git_history::snapshot(&cwd, limit).await,
        Query::Files(commit) => crate::git_history::files(&cwd, commit).await,
        Query::Compare { base, other } => crate::git_history::compare(&cwd, base, other).await,
    };
    // Git 读取期间，用户可能切换聊天或宿主可能重新连接。
    let binding = host_read(&client, Some(thread), Some(instance)).await;
    if current_client(app, Some(&client)).await.is_none() {
        return unavailable();
    }
    match binding["status"].as_str() {
        Some("bound") => {
            if metadata["source"] == "scope" && metadata["cwd"] != binding["cwd"] {
                return json!({"status":"noChat"});
            }
            if snapshot["status"] == "unavailable" {
                return unavailable();
            }
            if matches!(query, Query::List(MAX_LIMIT)) && snapshot["hasMore"] == true {
                snapshot["limitReached"] = json!(true);
            }
            snapshot
        }
        Some("noChat") => json!({"status":"noChat"}),
        _ => unavailable(),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn accepts_legacy_list_and_bounds_new_request_arguments() {
        let parse = |value| serde_json::from_value::<Input>(value);
        let id = "a".repeat(40);
        let long = "1".repeat(64);
        let legacy = parse(json!({"threadId":"chat","hostId":"local","limit":5})).unwrap();
        assert!(matches!(legacy.query(), Some(Query::List(5))));
        assert!(matches!(
            parse(json!({})).unwrap().query(),
            Some(Query::List(50))
        ));

        let files = parse(json!({"op":"files","commit":id})).unwrap();
        assert!(matches!(files.query(), Some(Query::Files(commit)) if commit == id));
        let compare = parse(json!({"op":"compare","base":long,"other":long})).unwrap();
        assert!(
            matches!(compare.query(), Some(Query::Compare { base, other }) if base == long && other == long)
        );

        for input in [
            json!({"limit":501}),
            json!({"commit":id}),
            json!({"op":"files","commit":"HEAD"}),
            json!({"op":"files","commit":"aaaaaaaa"}),
            json!({"op":"files","commit":id,"other":id}),
            json!({"op":"compare","base":id}),
            json!({"op":"compare","base":id,"other":"--all"}),
        ] {
            assert!(parse(input).unwrap().query().is_none());
        }
        for input in [
            json!({"op":"log"}),
            json!({"op":"files","commit":id,"cwd":"/private"}),
            json!({"op":"compare","base":id,"other":id,"path":"/private"}),
        ] {
            assert!(parse(input).is_err());
        }
    }
}
