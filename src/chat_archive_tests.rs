// [INPUT]: 隔离配置目录、合成 CDP 宿主与实际 settings/归档命令。
// [OUTPUT]: 快速关开后旧计划及迟到预览失效，确认执行中可立即关闭并保留部分结果。
// [POS]: state 的私有测试模块，只挂载合成连接，不接触真实聊天。
// [PROTOCOL]: 变更时更新此头部，然后检查 AGENTS.md。

use super::{App, Client, Paths, Session};
use crate::{chat_archive::command, settings::Update};
use futures_util::{SinkExt, StreamExt};
use serde_json::{Value, json};
use std::{sync::Arc, time::Duration};
use tokio::{net::TcpListener, sync::Notify, time::timeout};
use tokio_tungstenite::{accept_async, tungstenite::Message};

#[test]
fn chat_archive_combined_receipt_checks_membership_and_counts() {
    use crate::chat_archive::{verify_sessions, verify_source};
    let scopes: Vec<_> = ["local", "cloud", "chatgpt", "chatgpt-work"]
        .into_iter()
        .map(|source| json!({"source":source, "count":1, "total":1}))
        .collect();
    let sessions: Vec<_> = scopes
        .iter()
        .map(|s| json!({"source":s["source"],"id":"same-id"}))
        .collect();
    let mut result =
        json!({"source":"all","id":"plan","count":4,"total":4,"scopes":scopes,"sessions":sessions});
    verify_source(Some("all"), &result).unwrap();
    verify_sessions(&result).unwrap();
    assert!(verify_source(None, &result).is_err());
    result["sessions"][1]["source"] = json!("local");
    assert!(verify_sessions(&result).is_err());
    result["scopes"][3]["source"] = json!("local");
    assert!(verify_source(Some("all"), &result).is_err());
}

#[tokio::test]
async fn chat_archive_switch_revokes_signed_and_inflight_previews_without_waiting_for_apply() {
    let dir = tempfile::tempdir().unwrap();
    let paths = Paths::new(Some(dir.path().into())).unwrap();
    std::fs::write(paths.config(), r#"{"stepwise":{"enabled":false}}"#).unwrap();
    let config = paths.load().unwrap();
    assert!(config.stepwise.chat_archive_enabled);
    let app = App::new(paths.clone(), config, None, true);
    let original_generation = app.settings().await["generationRevision"].clone();
    let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
    let endpoint = format!("ws://{}", listener.local_addr().unwrap());
    let delayed = Arc::new(Notify::new());
    let release = Arc::new(Notify::new());
    let peer = tokio::spawn({
        let delayed = delayed.clone();
        let release = release.clone();
        async move {
            let (stream, _) = listener.accept().await.unwrap();
            let mut socket = accept_async(stream).await.unwrap();
            let mut calls = Vec::new();
            let mut pending = None;
            loop {
                let reply = tokio::select! {
                    _ = release.notified() => pending.take().unwrap(),
                    message = socket.next() => {
                        let Some(Ok(Message::Text(raw))) = message else { break };
                        let req: Value = serde_json::from_str(&raw).unwrap();
                        let expr = req["params"]["expression"].as_str().unwrap();
                        // 此宿主忽略设置，也不检查确认 ID，专门验证后台独立拒绝旧预览。
                        let (value, wait) = if expr.contains(r#"run("preview","#) {
                            calls.push("preview");
                            (json!({"id":uuid::Uuid::new_v4().to_string(),"count":3}), calls.len()==2)
                        } else if expr.contains(r#"run("apply","#) {
                            calls.push("apply");
                            (json!({"archived":1,"failed":0,"skipped":2}), true)
                        } else if expr.contains(r#"run("list","#) {
                            calls.push("list");
                            (json!({"total":3}), false)
                        } else {
                            assert!(expr.contains("syncSettings("), "{expr}");
                            (json!(true),false)
                        };
                        let reply = Message::Text(json!({"id":req["id"],"result":{"result":{"value":value}}}).to_string().into());
                        if wait {
                            assert!(pending.replace(reply).is_none());
                            delayed.notify_one();
                            continue;
                        }
                        reply
                    }
                };
                socket.send(reply).await.unwrap();
            }
            calls
        }
    });
    let client = Client::connect(&endpoint).await.unwrap();
    *app.session.write().await = Some(Session {
        client: client.clone(),
    });
    let preview = || command(&app, json!({"op":"preview"}));
    let apply = |id: Value| command(&app, json!({"op":"apply","id":id}));
    let toggle = |enabled| {
        app.save_settings(Update {
            chat_archive_enabled: Some(enabled),
            ..Default::default()
        })
    };
    let old = preview().await.unwrap()["id"].clone();
    let late = tokio::spawn({
        let app = app.clone();
        async move { command(&app, json!({"op":"preview"})).await }
    });
    let bound = Duration::from_secs(8);
    timeout(bound, delayed.notified()).await.unwrap();
    let off = timeout(bound, toggle(false)).await.unwrap().unwrap();
    assert_eq!(off["generationRevision"], original_generation);
    assert!(!paths.load().unwrap().stepwise.chat_archive_enabled);
    for input in [
        json!({"op":"list"}),
        json!({"op":"preview"}),
        json!({"op":"apply","id":old}),
    ] {
        assert_eq!(
            command(&app, input).await.unwrap_err().to_string(),
            "批量归档已关闭。"
        );
    }
    toggle(true).await.unwrap();
    assert!(
        apply(old)
            .await
            .unwrap_err()
            .to_string()
            .contains("预览已失效")
    );
    let fresh = preview().await.unwrap()["id"].clone();
    release.notify_one();
    assert!(
        late.await
            .unwrap()
            .unwrap_err()
            .to_string()
            .contains("归档设置已变化")
    );
    let stale_write = app
        .save_settings(Update {
            chat_archive_enabled: Some(false),
            expected_revision: Some(0),
            ..Default::default()
        })
        .await;
    assert!(stale_write.is_err());
    assert_eq!(
        command(&app, json!({"op":"list"})).await.unwrap()["total"],
        3
    );
    let applying = tokio::spawn({
        let app = app.clone();
        let id = fresh.clone();
        async move { command(&app, json!({"op":"apply","id":id})).await }
    });
    timeout(bound, delayed.notified()).await.unwrap();
    assert_eq!(
        timeout(bound, toggle(false)).await.unwrap().unwrap()["chatArchiveEnabled"],
        false
    );
    assert!(!applying.is_finished());
    release.notify_one();
    assert_eq!(
        applying.await.unwrap().unwrap(),
        json!({"archived":1,"failed":0,"skipped":2})
    );
    toggle(true).await.unwrap();
    assert!(
        apply(fresh)
            .await
            .unwrap_err()
            .to_string()
            .contains("预览已失效")
    );
    client.close().await;
    assert_eq!(
        peer.await.unwrap(),
        ["preview", "preview", "preview", "list", "apply"]
    );
}
