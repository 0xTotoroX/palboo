// [INPUT]: CDP binding 事件、App 设置与模型服务。
// [OUTPUT]: 桌面请求分发、当前聊天 Git 历史只读请求、受限快捷指令编辑、角色分明的最近一问一答快照及完整性标记、建议 items 转换及结果回送；生成请求不套用普通设置的字节上限，任务图片上传单独限量。
// [POS]: renderer 与独立后台的受限操作边界，在途等待页面失效事件，模型阶段及交付时复核问答和配置。
// [PROTOCOL]: 变更时更新此头部，然后检查 AGENTS.md。

use crate::{cdp::Client, model::Suggestion, settings::Update, state::App};
use anyhow::{Context, Result, bail};
use serde::Deserialize;
use serde_json::{Value, json};
use std::sync::{Arc, Weak, atomic::Ordering};
use tokio::{sync::mpsc, task::JoinSet, time::Duration};

#[derive(Deserialize)]
pub(crate) struct Request {
    pub id: String,
    pub path: String,
    #[serde(default)]
    pub payload: Value,
}

pub fn items(suggestions: Vec<Suggestion>) -> Value {
    json!(
        suggestions
            .into_iter()
            .map(|item| json!({"label":item.title,"summary":item.detail,"prompt":item.prompt}))
            .collect::<Vec<_>>()
    )
}

pub fn listen(client: Weak<Client>, app: Weak<App>, mut events: mpsc::Receiver<Value>) {
    tokio::spawn(async move {
        let mut tasks = JoinSet::new();
        loop {
            tokio::select! {
                event = events.recv() => {
                    let Some(event) = event else { break; };
                    let Some(raw) = event["payload"].as_str() else { continue; };
                    let Ok(request) = serde_json::from_str::<Request>(raw) else { continue; };
                    if request.id.len() > 120 { continue; }
                    let Some(client) = client.upgrade() else { break; };
                    let Some(app) = app.upgrade() else { break; };
                    let context_id = event["executionContextId"].clone();
                    if request.path != "/stepwise/generate" && raw.len() > 262144
                        && !(raw.len() <= crate::tasks::native::IMAGE_REQUEST_LIMIT
                            && crate::tasks::native::image_request(&request.path,&request.payload)) {
                        let _ = reply(&client, &request.id, context_id, json!({"error":"请求内容过大"})).await;
                        continue;
                    }
                    if tasks.len() >= 8 {
                        let _ = reply(&client, &request.id, context_id, json!({"error":"请求较多，请稍后再试"})).await;
                        continue;
                    }
                    tasks.spawn(async move {
                        let result = dispatch(&app, Some(&client), &request).await;
                        let value = result.unwrap_or_else(|error| json!({"error":error.to_string(),"items":[]}));
                        let _ = reply(&client, &request.id, context_id, value).await;
                    });
                },
                _ = tasks.join_next(), if !tasks.is_empty() => {},
            }
        }
        tasks.abort_all();
    });
}

async fn reply(client: &Client, id: &str, context_id: Value, value: Value) -> Result<()> {
    let expression = format!(
        "window.__companionDesktop?.complete({}, {}); true",
        json!(id),
        value
    );
    client
        .request(
            "Runtime.evaluate",
            json!({"expression":expression,"contextId":context_id,"returnByValue":true}),
        )
        .await?;
    Ok(())
}

pub(crate) async fn dispatch(
    app: &Arc<App>,
    client: Option<&Arc<Client>>,
    request: &Request,
) -> Result<Value> {
    match request.path.as_str() {
        "/git/history" => {
            let Some(client) = client else {
                return Ok(crate::chat_git::unavailable());
            };
            let Ok(input) = serde_json::from_value(request.payload.clone()) else {
                return Ok(crate::chat_git::invalid_request());
            };
            Ok(crate::chat_git::read(app, Some(client), input).await)
        }
        #[cfg(debug_assertions)]
        "/model-control/presets" => {
            let client = client.context("只能从关联宿主使用模型收藏")?;
            let current = app.desktop_client().await.context("Codex 已断开")?;
            anyhow::ensure!(Arc::ptr_eq(client, &current), "宿主连接已变化");
            app.composer_model_presets(client, &request.payload).await
        }
        "/features" | "/tasks/state" | "/tasks/command" | "/web-library/launcher" => {
            let client = client.context("只能从关联的 Codex 使用内嵌看板")?;
            let current = app.desktop_client().await.context("Codex 已断开")?;
            if !Arc::ptr_eq(client, &current) {
                bail!("Codex 连接已变化");
            }
            if request.path == "/web-library/launcher" {
                anyhow::ensure!(app.web_library.enabled(), "阅读与网页入口暂不可用");
                return if let Some(id) = request.payload["id"].as_str() {
                    app.open_website(id).await
                } else {
                    Ok(app.web_library.view())
                };
            }
            if request.path == "/features" {
                return app
                    .feature_request_from(request.payload.clone(), Some(client))
                    .await;
            }
            if request.path == "/tasks/state" {
                return Ok(app.tasks.state().await);
            }
            app.tasks.view_command(request.payload.clone()).await
        }
        "/stepwise/settings" => {
            let (master, local) = app.delegation_switches().await;
            Ok(json!({
                "settings": app.settings().await,
                "agentDelegationEnabled": local,
                "agentDelegationMasterEnabled": master,
            }))
        }
        "/settings/set" => {
            if request.payload.get("quickPrompts").is_some() {
                return Ok(
                    json!({"status":"ok","settings":app.save_quick_prompts(request.payload.clone()).await?}),
                );
            }
            let value = request.payload["generationMode"]
                .as_str()
                .context("缺少生成模式")?;
            let settings = app
                .save_settings(Update {
                    generation_mode: Some(value.into()),
                    ..Default::default()
                })
                .await?;
            Ok(json!({"status":"ok","settings":settings}))
        }
        "/terminology" => {
            let client = client.context("宿主未连接")?;
            let current = app.desktop_client().await.context("宿主已断开")?;
            if !Arc::ptr_eq(client, &current) {
                bail!("宿主连接已变化");
            }
            if request.payload["action"] == "prepare-import" {
                let valid = client
                    .evaluate(format!(
                        "window.__palbooTerminologyImports?.verify({}, {}) === true",
                        json!(request.payload["token"].as_str().unwrap_or("")),
                        json!(request.payload["target"].as_str().unwrap_or(""))
                    ))
                    .await?;
                if valid != true {
                    bail!("聊天或草稿已变化，未交接术语任务");
                }
            }
            if request.payload["action"] == "observe" {
                let same = client
                    .evaluate(format!(
                        "window.__palbooTerminology?.contextKey() === {}",
                        json!(request.payload["context"].as_str().unwrap_or(""))
                    ))
                    .await
                    .unwrap_or(Value::Bool(false));
                if same != true {
                    bail!("聊天已变化，未记录旧术语");
                }
            }
            crate::terminology::command(app, request.payload.clone()).await
        }
        "/terminology/analyze" => {
            crate::terminology_lookup::analyze(app, client.context("宿主未连接")?, &request.payload)
                .await
        }
        "/prompt/enhance" => {
            crate::prompt_enhancement::enhance(
                app,
                client.context("只能从关联的 Codex 优化提示词")?,
                &request.payload,
            )
            .await
        }
        "/stepwise/generate" => {
            generate(
                app,
                client.context("只能从关联的 Codex 生成")?,
                &request.payload["request"],
            )
            .await
        }
        "/panel/detach" => {
            let client = client.context("只能从 Codex 弹出胶囊")?;
            let current = app.desktop_client().await.context("Codex 已断开")?;
            if !Arc::ptr_eq(client, &current) {
                bail!("Codex 连接已变化");
            }
            app.detach_panel(Some(serde_json::from_value(request.payload["ui"].clone())?))
                .await?;
            Ok(json!({"ok":true}))
        }
        "/panel/return" => {
            let client = client.context("只能从关联的 Codex 收回工作台")?;
            let current = app.desktop_client().await.context("Codex 已断开")?;
            if !Arc::ptr_eq(client, &current) {
                bail!("Codex 连接已变化");
            }
            app.return_panel(true).await
        }
        "/stepwise/test" => app.test_settings(None, client).await,
        "/settings/open" => {
            if request.payload.get("completed").is_some() || request.payload["singleton"] == true {
                let client = client.context("Codex 已断开")?;
                let current = app.desktop_client().await.context("Codex 已断开")?;
                if !Arc::ptr_eq(client, &current) {
                    bail!("Codex 连接已变化");
                }
                return app.settings_tab_operation(client, &request.payload).await;
            }
            let url = app.settings_destination(request.payload["section"].as_str())?;
            Ok(json!({"status":"ok", "target":"web", "url":url}))
        }
        _ => bail!("不支持的桌面请求"),
    }
}

async fn current(client: &Client, request: &Value) -> Result<bool> {
    let expression = format!(
        "(() => {{const panel=window.__companionFloatingPanel; return !!panel && panel.instanceId === {} && panel.verifyRequest({}, {}, {});}})()",
        request["instanceId"], request["context"], request["answerHash"], request["requestId"]
    );
    Ok(client.evaluate(expression).await? == true)
}

async fn generate(app: &Arc<App>, client: &Arc<Client>, request: &Value) -> Result<Value> {
    let answer = request["lastAssistantMessage"]
        .as_str()
        .filter(|value| !value.trim().is_empty())
        .context("未找到可用于生成的回答")?;
    if !current(client, request).await? {
        bail!("回答或任务已经变化，请重新生成");
    }
    let model_guard = app.model.read().await;
    let revision = app.generation_revision.load(Ordering::SeqCst);
    let model = model_guard.clone().with_lease(
        app.model_requests
            .lease(crate::model_requests::Scope::Stepwise),
    );
    drop(model_guard);
    if !model.options.enabled {
        return Ok(json!({"disabled":true,"items":[]}));
    }
    if request["generationRevision"].as_u64() != Some(revision)
        || request["generationMode"] != model.options.generation_mode
        || model.options.generation_mode == "manual" && request["userInitiated"] != true
    {
        bail!("配置已经变化，请等待浮窗同步后重试");
    }
    let user = request["lastUserMessage"].as_str().unwrap_or_default();
    let input = crate::directions::Exchange::new(user, answer, 0);
    let cancelled = client.evaluate_with_timeout(
        format!(
            "(() => {{const panel=window.__companionFloatingPanel; return panel?.instanceId === {} ? panel.waitForStepwiseCancellation({}) : true;}})()",
            request["instanceId"], request["requestId"]
        ),
        crate::model::REQUEST_TIMEOUT + Duration::from_secs(5),
    );
    let suggestions = tokio::select! {
        result = app.until_shutdown(async {
            tokio::time::timeout(crate::model::REQUEST_TIMEOUT, async {
            let model = app.resolve_auxiliary_model(model, Some(client), Some(request["context"]["sessionId"].as_str().unwrap_or(""))).await?;
            model.generate_exchange_checked(&input, || async {
                if !app.desktop_client().await.is_some_and(|active| Arc::ptr_eq(&active, client))
                    || !current(client, request).await?
                    || app.generation_revision.load(Ordering::SeqCst) != revision
                {
                    bail!("回答或配置已经变化，未启动模型请求");
                }
                Ok(())
            }).await
            }).await.context("建议请求超时，请稍后重试")?
        }) => result?,
        _ = cancelled => bail!("回答、模式或模型配置已经变化，旧请求已取消"),
    };
    if app.generation_revision.load(Ordering::SeqCst) != revision
        || !current(client, request).await?
    {
        bail!("回答或配置已经变化，请重新生成");
    }
    Ok(json!({"status":"ok","items":items(suggestions)}))
}
