// [INPUT]: 伪 Codex CLI、合成宿主、方向配置与临时数据目录。
// [OUTPUT]: 模型读取、请求数据、方向校验、取消与连接测试的回归证据。
// [POS]: 辅助生成集成测试，只访问合成页面与进程。
// [PROTOCOL]: 变更时更新此头部，然后检查 AGENTS.md。

use crate::{
    cdp::Client,
    config::{Config, Paths},
    directions::{DirectionSource, Exchange},
    model::Model,
    requests::{Request, dispatch},
    state::App,
};
use futures_util::{SinkExt, StreamExt};
use serde_json::{Value, json};
use std::{
    os::unix::fs::PermissionsExt,
    path::{Path, PathBuf},
};
use tokio_tungstenite::{accept_async, tungstenite::Message};

pub(crate) fn fake_codex(directory: &Path, command: &str) -> PathBuf {
    let binary = directory.join("fake-codex");
    let script = r#"#!/bin/sh
[ "$1" = exec ] || exit 50
while [ "$#" -gt 0 ]; do
    case "$1" in
        --model) shift; model="$1" ;;
        --output-schema) shift; schema="$1" ;;
        --output-last-message) shift; output="$1" ;;
        developer_instructions=*) instructions=${1#developer_instructions=} ;;
    esac
    shift
done
[ -n "$model" ] && [ -f "$schema" ] && [ -n "$output" ] && [ -n "$instructions" ] || exit 51
fixture=${0%/*}
"#;
    std::fs::write(&binary, format!("{script}{command}\n")).unwrap();
    std::fs::set_permissions(&binary, std::fs::Permissions::from_mode(0o700)).unwrap();
    binary
}

pub(crate) async fn fixture_host(
    app: &App,
    respond: impl Fn(&str) -> Option<Value> + Send + 'static,
) -> std::sync::Arc<Client> {
    let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
    let endpoint = format!("ws://{}", listener.local_addr().unwrap());
    tokio::spawn(async move {
        let (stream, _) = listener.accept().await.unwrap();
        let mut socket = accept_async(stream).await.unwrap();
        while let Some(Ok(Message::Text(raw))) = socket.next().await {
            let request: Value = serde_json::from_str(&raw).unwrap();
            let expression = request["params"]["expression"].as_str().unwrap_or("");
            if let Some(value) = respond(expression) {
                let reply = json!({"id":request["id"],"result":{"result":{"value":value}}});
                if socket
                    .send(Message::Text(reply.to_string().into()))
                    .await
                    .is_err()
                {
                    break;
                }
            }
        }
    });
    let client = Client::connect(&endpoint).await.unwrap();
    app.attach_fixture_client(client.clone()).await;
    client
}

#[tokio::test]
async fn directions_query_cli_once_preserve_order_and_reject_invalid_results() {
    let dir = tempfile::tempdir().unwrap();
    let binary = fake_codex(
        dir.path(),
        r#"cat > "$fixture/input"
printf '%s\n' "$model" >> "$fixture/calls"
cp "$fixture/reply" "$output""#,
    );
    let mut model = Model::fixture(Some(binary));
    let input = Exchange::new("先讨论，不执行、不发布", "实现、验证、文档，请确认。", 0);
    let generate = |model: Model, result: Value| {
        let input = input.clone();
        let reply = dir.path().join("reply");
        async move {
            std::fs::write(reply, result.to_string()).unwrap();
            model
                .generate_exchange_checked(&input, || async { Ok(()) })
                .await
        }
    };
    let first = json!({"title":"整体推进","detail":"保留目标","prompt":"按当前范围继续讨论。","directionId":"advance"});
    let second = json!({"title":"检查遗漏","detail":"核对边界","prompt":"请核对遗漏事项。","directionId":"gaps"});
    let automatic = {
        let mut item = first.clone();
        item.as_object_mut().unwrap().remove("directionId");
        json!({"suggestions":[item]})
    };
    assert_eq!(generate(model.clone(), automatic).await.unwrap().len(), 1);
    let request: Value =
        serde_json::from_slice(&std::fs::read(dir.path().join("input")).unwrap()).unwrap();
    assert_eq!(request["exchange"], json!(input));
    assert_eq!(request["suppliedDirections"], json!([]));
    assert_eq!(
        std::fs::read_to_string(dir.path().join("calls")).unwrap(),
        "fixture\n"
    );

    model.options.direction_source = DirectionSource::Manual;
    model.options.selected_directions = vec!["gaps".into(), "advance".into()];
    model.options.max_items = 1;
    let items = generate(model.clone(), json!({"suggestions":[first,second]}))
        .await
        .unwrap();
    assert_eq!(items[0].direction_id.as_deref(), Some("gaps"));
    assert_eq!(items.len(), 2);
    for id in [Value::Null, json!("absent"), json!("gaps")] {
        let mut invalid = first.clone();
        invalid["directionId"] = id;
        assert!(
            generate(model.clone(), json!({"suggestions":[invalid,second]}))
                .await
                .is_err()
        );
    }
    assert_eq!(
        std::fs::read_to_string(dir.path().join("calls"))
            .unwrap()
            .lines()
            .count(),
        5
    );
}

#[tokio::test]
async fn request_follows_source_each_time_and_tests_saved_catalog_model_without_chat_data() {
    let dir = tempfile::tempdir().unwrap();
    let binary = fake_codex(
        dir.path(),
        r#"cat > "$fixture/input"
printf '%s\n' "$model" >> "$fixture/calls"
case "$(cat "$schema")" in
    *suggestions*) printf '%s' '{"suggestions":[]}' > "$output" ;;
    *prompt*) printf '%s' '{"prompt":"fixture rewrite"}' > "$output" ;;
    *) printf '%s' '{"ok":true}' > "$output" ;;
esac"#,
    );
    let paths = Paths::new(Some(dir.path().into())).unwrap();
    let config = Config {
        codex_bin: Some(binary),
        ..Default::default()
    };
    let app = App::new(paths.clone(), config, None, true);
    let selected = std::sync::Arc::new(std::sync::Mutex::new(json!("source-model-a")));
    let current = selected.clone();
    let client = fixture_host(&app, move |expression| {
        if expression.contains("waitForStepwiseCancellation") {
            return None;
        }
        if expression.contains("verifyRequest")
            || expression.contains("__palbooPromptEnhancer?.verify")
        {
            return Some(json!(true));
        }
        if expression.contains("currentCodexModel(\"source-chat\")") {
            return Some(current.lock().unwrap().clone());
        }
        if expression.contains("codexCatalog(false)") {
            return Some(json!({"models":[{"id":"fixed-menu-model"}]}));
        }
        Some(Value::Null)
    })
    .await;
    let generate = |revision| Request {
        id: "fixture".into(),
        path: "/stepwise/generate".into(),
        payload: json!({"request":{"lastUserMessage":"question","lastAssistantMessage":"answer",
            "generationRevision":revision,"generationMode":"manual","userInitiated":true,
            "context":{"sessionId":"source-chat"},"requestId":1}}),
    };
    let revision = app.settings().await["generationRevision"].as_u64().unwrap();
    for id in ["source-model-a", "source-model-b"] {
        *selected.lock().unwrap() = json!(id);
        assert_eq!(
            dispatch(&app, Some(&client), &generate(revision))
                .await
                .unwrap()["items"],
            json!([])
        );
    }
    *selected.lock().unwrap() = Value::Null;
    assert!(
        dispatch(&app, Some(&client), &generate(revision))
            .await
            .is_err()
    );
    assert_eq!(
        std::fs::read_to_string(dir.path().join("calls")).unwrap(),
        "source-model-a\nsource-model-b\n"
    );

    *selected.lock().unwrap() = json!("source-model-c");
    let prompt = Request {
        id: "fixture".into(),
        path: "/prompt/enhance".into(),
        payload: json!({"requestId":"fixture","sessionId":"source-chat","text":"private fixture draft"}),
    };
    assert_eq!(
        dispatch(&app, Some(&client), &prompt).await.unwrap()["prompt"],
        "fixture rewrite"
    );
    assert!(
        app.save_settings(serde_json::from_value(json!({"codexModel":"unknown"})).unwrap())
            .await
            .is_err()
    );
    let saved = app
        .save_settings(
            serde_json::from_value(json!({"codexModel":"fixed-menu-model","enabled":false}))
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(saved["codexModel"], "fixed-menu-model");
    assert!(app.test_settings(Some(1), None).await.is_err());
    assert_eq!(
        app.test_settings(saved["configurationRevision"].as_u64(), None)
            .await
            .unwrap()["generationAttempted"],
        true
    );
    assert_eq!(
        std::fs::read_to_string(dir.path().join("calls")).unwrap(),
        "source-model-a\nsource-model-b\nsource-model-c\nfixed-menu-model\n"
    );
    assert_eq!(
        std::fs::read_to_string(dir.path().join("input")).unwrap(),
        "Return the JSON object {\"ok\":true}."
    );
    client.close().await;
}

#[tokio::test]
async fn invalidation_stops_running_codex_and_rejects_late_output() {
    use crate::model_requests::{Requests, Scope};
    let dir = tempfile::tempdir().unwrap();
    let binary = fake_codex(
        dir.path(),
        r#"cat >/dev/null
printf '%s' "$$" > "$fixture/started"
exec sleep 30"#,
    );
    let requests = Requests::default();
    let model = Model::fixture(Some(binary)).with_lease(requests.lease(Scope::Prompt));
    let running = tokio::spawn(async move {
        model
            .complete_json(
                "fixture draft",
                "fixture instructions",
                &json!({"type":"object"}),
            )
            .await
    });
    tokio::time::timeout(std::time::Duration::from_secs(3), async {
        while !dir.path().join("started").is_file() {
            tokio::time::sleep(std::time::Duration::from_millis(10)).await;
        }
    })
    .await
    .unwrap();
    requests.invalidate(Scope::Shared);
    let error = tokio::time::timeout(std::time::Duration::from_secs(2), running)
        .await
        .unwrap()
        .unwrap()
        .unwrap_err();
    assert!(error.to_string().contains("已取消"));
}
