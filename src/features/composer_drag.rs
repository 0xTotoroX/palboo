// [INPUT]: Authenticated desktop drag source and the current Codex binding.
// [OUTPUT]: Owner-checked staging and drop approval. Task rows, image references and optional intro stay local.
// [POS]: Workbench feature dispatch; the host owns drag targets and performs editor writes.
// [PROTOCOL]: Keep src/features/AGENTS.md in sync.
use anyhow::{Context, Result, ensure};
use serde_json::{Value, json};
use std::sync::Arc;

use crate::{cdp::Client, state::App};

impl App {
    pub(super) async fn composer_drag(
        &self,
        op: &str,
        id: &str,
        owner: &str,
        input: &Value,
        sender: Option<&Arc<Client>>,
    ) -> Result<Value> {
        ensure!(matches!(id, "board" | "bots"), "该功能不支持拖入聊天");
        ensure!((op == "drag-drop") == sender.is_some(), "拖动来源无效");
        let _operation = self.feature_operation.lock().await;
        {
            let features = self.features.lock().await;
            features.validate(id, owner)?;
            let entry = &features.entries[id];
            ensure!(
                entry.pref.placement == "desktop" && entry.closing.is_none(),
                "功能已移动或正在交接"
            );
        }
        let client = self.desktop_client().await.context("Codex 已断开")?;
        if let Some(sender) = sender {
            ensure!(Arc::ptr_eq(&client, sender), "Codex 连接已变化");
        }
        if id == "board" && op != "drag-end" {
            ensure!(self.tasks.board_enabled().await, "任务清单已停用");
        }
        if op == "drag-drop" {
            if id == "bots" {
                let data = &input["data"];
                ensure!(agent_selection(data), "委派拖动无效");
                let token = input["token"].as_str().context("缺少聊天身份")?;
                self.bot_view_for_target(Some(data.clone()), Some(token))
                    .await?;
            }
            return Ok(json!({"ok":true}));
        }
        let ticket = input["ticket"].as_str().context("缺少拖动标记")?;
        ensure!(uuid::Uuid::parse_str(ticket).is_ok(), "拖动标记无效");
        if op == "drag-end" {
            client
                .evaluate(format!(
                    "window.__palbooDesktopDrag?.end({}) ?? null",
                    json!(ticket)
                ))
                .await?;
        } else {
            let value = &input["value"];
            ensure!(
                if id == "board" {
                    value["task"]
                        .as_str()
                        .is_some_and(|text| !text.trim().is_empty())
                } else {
                    agent_selection(&value["agent"])
                },
                "拖动内容无效"
            );
            let drag = if id == "board" {
                let images=value["images"].as_array().map(|ids|ids.iter().map(|r|
                    json!({"id":r["id"],"revision":r["revision"],"remoteId":r["remoteId"],"imageId":r["imageId"]})
                ).collect::<Vec<_>>()).unwrap_or_default();
                json!({"task":value["task"],"intro":value["intro"].as_str().unwrap_or_default(),"images":images})
            } else {
                json!({"agent":value["agent"]})
            };
            let stage = json!({"id":id,"owner":owner,"ticket":ticket,"value":drag});
            ensure!(
                client
                    .evaluate(format!(
                        "window.__palbooDesktopDrag?.prepare({stage}) ?? false"
                    ))
                    .await?
                    == true,
                "请先打开可输入的聊天"
            );
        }
        Ok(json!({"ok":true}))
    }
}

fn agent_selection(data: &Value) -> bool {
    matches!(data["action"].as_str(), Some("select-local" | "ask"))
}
