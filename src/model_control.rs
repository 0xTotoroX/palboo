// [INPUT]: 已连接的 CDP Client、原生宿主模型适配器、退出持续模式的显式请求及独立业务偏好。
// [OUTPUT]: 设置页共用的宿主可选模型目录、模型状态、可关闭的账号额度投影、当前聊天的串行模型切换、常用、隐藏档位、顺序、分类与预设保存与私有末次操作诊断，开发版在收藏、持续入口或隐藏档位变化时通知输入区重读；关闭功能回收目录/额度读取，呈现交给 features。
// [POS]: 宿主模型控制服务；不读写建议生成配置或工作台的来源/布局。
// [PROTOCOL]: 变更时更新此头部，然后检查 AGENTS.md。

use crate::{
    config::{Paths, write_private},
    state::App,
};
use anyhow::{Context, Result, bail};
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use std::{collections::BTreeMap, time::Duration};
use tokio::sync::RwLock;

#[derive(Clone, Debug, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct Selection {
    pub model: String,
    pub reasoning: String,
    pub speed: String,
}

#[derive(Clone, Debug, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct Preset {
    pub id: String,
    pub name: String,
    pub selection: Selection,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub agent: Option<String>,
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    pub catalog_pin: bool,
}

#[derive(Clone, Debug, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct ModelGroup {
    pub id: String,
    pub name: String,
}

#[derive(Clone, Debug, Default, Serialize, Deserialize, PartialEq)]
#[serde(default, rename_all = "camelCase", deny_unknown_fields)]
pub struct ModelOverride {
    #[serde(skip_serializing_if = "Option::is_none")]
    pub manufacturer: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub group_id: Option<String>,
}

#[derive(Clone, Debug, Serialize, Deserialize, PartialEq)]
#[serde(default, rename_all = "camelCase", deny_unknown_fields)]
pub struct AgentOrganization {
    pub model_column_width: f64,
    pub pinned: Vec<String>,
    pub model_order: Option<Vec<String>>,
    pub groups: Vec<ModelGroup>,
    pub model_overrides: BTreeMap<String, ModelOverride>,
    pub group_order: Vec<String>,
    pub expanded_groups: Option<Vec<String>>,
}

impl Default for AgentOrganization {
    fn default() -> Self {
        Self {
            model_column_width: 140.,
            pinned: vec![],
            model_order: None,
            groups: vec![],
            model_overrides: BTreeMap::new(),
            group_order: vec![],
            expanded_groups: None,
        }
    }
}

#[derive(Clone, Debug, Serialize, Deserialize, PartialEq)]
#[serde(default, rename_all = "camelCase", deny_unknown_fields)]
pub struct Preferences {
    pub enabled: bool,
    // Legacy preference retained for stored profiles and config clients.
    pub show_usage: bool,
    pub model_column_width: f64,
    pub hidden_reasoning_levels: Vec<String>,
    pub show_persistent: bool,
    pub pinned: Vec<String>,
    pub pinned_agents: Vec<String>,
    pub agent_organizations: BTreeMap<String, AgentOrganization>,
    pub model_order: Option<Vec<String>>,
    pub presets: Vec<Preset>,
    pub groups: Vec<ModelGroup>,
    pub model_overrides: BTreeMap<String, ModelOverride>,
    pub group_order: Vec<String>,
    pub expanded_groups: Option<Vec<String>>,
}

impl Default for Preferences {
    fn default() -> Self {
        Self {
            enabled: false,
            show_usage: true,
            model_column_width: 140.,
            hidden_reasoning_levels: vec![],
            show_persistent: true,
            pinned: vec![],
            pinned_agents: vec![],
            agent_organizations: BTreeMap::new(),
            model_order: None,
            presets: vec![],
            groups: vec![],
            model_overrides: BTreeMap::new(),
            group_order: vec![],
            expanded_groups: None,
        }
    }
}

impl Selection {
    pub(crate) const SPEEDS: [&'static str; 3] = ["standard", "fast", "ultrafast"];

    fn validate(&self) -> Result<()> {
        if self.model.is_empty()
            || self.model.len() > 256
            || self.reasoning.len() > 64
            || !Self::SPEEDS.contains(&self.speed.as_str())
        {
            bail!("模型配置无效");
        }
        Ok(())
    }
}

impl Preferences {
    fn validate(&self) -> Result<()> {
        if !(100. ..=560.).contains(&self.model_column_width) {
            bail!("模型列宽无效");
        }
        if self.hidden_reasoning_levels.len() > 64
            || self.hidden_reasoning_levels.iter().any(|level| {
                level.len() > 64 || level.trim() != level || level.contains(char::is_control)
            })
        {
            bail!("隐藏的思考等级无效");
        }
        let mut group_ids = std::collections::HashSet::new();
        let mut group_names = std::collections::HashSet::new();
        for group in &self.groups {
            if group.id.trim().is_empty()
                || group.id.len() > 128
                || group.name.trim().is_empty()
                || group.name.chars().count() > 60
                || !group_ids.insert(group.id.as_str())
                || !group_names.insert(group.name.trim().to_lowercase())
            {
                bail!("分组名称或标识无效，名称不能重复");
            }
        }
        for (id, item) in &self.model_overrides {
            if id.is_empty()
                || id.len() > 256
                || item
                    .manufacturer
                    .as_ref()
                    .is_some_and(|name| name.trim().is_empty() || name.chars().count() > 60)
                || item
                    .group_id
                    .as_ref()
                    .is_some_and(|group| !group_ids.contains(group.as_str()))
            {
                bail!("模型分类无效，所选分组可能已被删除");
            }
        }
        let mut ids = std::collections::HashSet::new();
        for preset in &self.presets {
            if preset.id.is_empty()
                || preset.id.len() > 128
                || !ids.insert(&preset.id)
                || preset.name.trim().is_empty()
                || preset.name.len() > 256
                || preset
                    .agent
                    .as_ref()
                    .is_some_and(|id| id.trim().is_empty() || id.len() > 64)
            {
                bail!("预设名称或标识无效");
            }
            preset.selection.validate()?;
        }
        for (models, message) in [
            (
                self.hidden_reasoning_levels.as_slice(),
                "隐藏的思考等级无效",
            ),
            (self.pinned.as_slice(), "常用模型无效"),
            (self.pinned_agents.as_slice(), "常用 CLI 无效"),
            (self.group_order.as_slice(), "分组顺序无效"),
            (
                self.expanded_groups.as_deref().unwrap_or_default(),
                "展开分组无效",
            ),
            (
                self.model_order.as_deref().unwrap_or_default(),
                "模型顺序无效",
            ),
        ] {
            let mut ids = std::collections::HashSet::new();
            if models
                .iter()
                .any(|id| id.is_empty() || id.len() > 256 || !ids.insert(id))
            {
                bail!(message);
            }
        }
        for (id, organization) in &self.agent_organizations {
            if id.is_empty() || id.len() > 64 || id == "codex" || id.trim() != id {
                bail!("CLI 分组标识无效");
            }
            Self {
                model_column_width: organization.model_column_width,
                pinned: organization.pinned.clone(),
                model_order: organization.model_order.clone(),
                groups: organization.groups.clone(),
                model_overrides: organization.model_overrides.clone(),
                group_order: organization.group_order.clone(),
                expanded_groups: organization.expanded_groups.clone(),
                ..Self::default()
            }
            .validate()?;
        }
        Ok(())
    }

    fn patched(&self, patch: &Value) -> Result<Self> {
        let patch = patch.as_object().context("设置必须为对象")?;
        let mut value = serde_json::to_value(self)?;
        for (key, item) in patch {
            value[key] = item.clone();
        }
        let result: Self = serde_json::from_value(value).context("未知模型控制设置")?;
        result.validate()?;
        Ok(result)
    }
}

pub struct Control {
    pub preferences: Preferences,
    pub revision: u64,
    pub operation: std::sync::Arc<RwLock<()>>,
    snapshot: Value,
}

pub(crate) fn backup_preferences(value: &Value) -> Result<Value> {
    let mut value = value.clone();
    if let Some(object) = value.as_object_mut() {
        for key in [
            "edge",
            "position",
            "screen",
            "keepOpen",
            "theme",
            "liquidVariant",
        ] {
            object.remove(key);
        }
    }
    validate_backup(&value)?;
    Ok(value)
}

pub(crate) fn validate_backup(value: &Value) -> Result<()> {
    serde_json::from_value::<Preferences>(value.clone())?.validate()
}

impl Control {
    pub fn load(paths: &Paths) -> Self {
        let preferences = std::fs::read(paths.root.join("model-control.json"))
            .ok()
            .and_then(|bytes| {
                let value: Value = serde_json::from_slice(&bytes).ok()?;
                let value = backup_preferences(&value).ok()?;
                serde_json::from_value::<Preferences>(value).ok()
            })
            .filter(|prefs| prefs.validate().is_ok())
            .unwrap_or_default();
        Self {
            preferences,
            revision: 1,
            operation: std::sync::Arc::new(RwLock::new(())),
            snapshot: unavailable("尚未连接可操作的聊天"),
        }
    }

    fn save(&self, paths: &Paths) -> Result<()> {
        write_private(
            &paths.root.join("model-control.json"),
            &serde_json::to_vec_pretty(&self.preferences)?,
        )
    }

    fn envelope(&self, mut snapshot: Value) -> Value {
        // 旧页面可能仍上报 Agent 菜单，只保留当前归属。
        if let Some(agent) = snapshot.get_mut("agent").and_then(Value::as_object_mut) {
            agent.insert("options".into(), json!([]));
        }
        json!({"snapshot":snapshot,"preferences":self.preferences,"revision":self.revision})
    }
}

fn unavailable(message: &str) -> Value {
    json!({"target":null,"revision":"","status":"unavailable","message":message,"current":null,"models":[],"generating":false})
}

impl App {
    // 与快切共用已核验的宿主能力目录；不更改当前模型或快切开关。
    pub async fn codex_model_catalog(&self, allow_menu_refresh: bool) -> Result<Vec<String>> {
        let operation = self.model_control.lock().await.operation.clone();
        let (_read_guard, _write_guard) = if allow_menu_refresh {
            (
                None,
                Some(
                    operation
                        .try_write()
                        .map_err(|_| anyhow::anyhow!("正在切换模型，请稍后重试"))?,
                ),
            )
        } else {
            (
                Some(
                    operation
                        .try_read()
                        .map_err(|_| anyhow::anyhow!("正在切换模型，请稍后重试"))?,
                ),
                None,
            )
        };
        let client = self
            .desktop_client()
            .await
            .context("尚未连接 Codex；请先在设置中连接宿主")?;
        let snapshot = client
            .evaluate_with_timeout(
                format!("window.__palbooModelControl?.codexCatalog({allow_menu_refresh}) ?? null"),
                Duration::from_secs(20),
            )
            .await?;
        anyhow::ensure!(
            self.desktop_client()
                .await
                .is_some_and(|now| std::sync::Arc::ptr_eq(&client, &now)),
            "连接已变化，请重新读取模型列表"
        );
        catalog_model_ids(&snapshot)
    }

    pub(crate) async fn resolve_auxiliary_model(
        &self,
        mut model: crate::model::Model,
        source: Option<&std::sync::Arc<crate::cdp::Client>>,
        session_id: Option<&str>,
    ) -> Result<crate::model::Model> {
        model.ensure_available()?;
        let client = source.context("尚未连接 Codex，无法确认辅助生成模型")?;
        let check_source = || async {
            anyhow::ensure!(
                self.desktop_client()
                    .await
                    .is_some_and(|active| std::sync::Arc::ptr_eq(client, &active)),
                "来源宿主连接已变化，请重试"
            );
            Ok(())
        };
        check_source().await?;
        let selection = model.selection.as_deref().expect("checked above");
        let id = model.run_request(async {
            if selection.is_empty() {
                let operation = self.model_control.lock().await.operation.clone();
                let _guard = operation.try_read().context("正在切换模型，请稍后重试")?;
                let resolved = client.evaluate_with_timeout(
                    format!("window.__palbooModelControl?.currentCodexModel({}) ?? null", json!(session_id)),
                    Duration::from_secs(5),
                ).await?;
                Ok(resolved.as_str().filter(|id| !id.is_empty()).context(
                    "无法确认来源会话的当前 Codex 模型。请打开对应 Codex 聊天或在此功能的设置中选择菜单模型。",
                )?.to_owned())
            } else {
                anyhow::ensure!(
                    self.codex_model_catalog(false).await?.iter().any(|id| id == selection),
                    "已选模型不在当前 Codex 模型菜单中，请重新选择"
                );
                Ok(selection.to_owned())
            }
        }).await?;
        check_source().await?;
        model.resolved = Some(id);
        Ok(model)
    }

    // Last explicit user operation only: no chat text, identifiers, DOM dump or credentials.
    fn record_model_control_diagnostic(&self, kind: &str, value: &Value) {
        let record = json!({"kind":kind,"time":std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).map_or(0, |d| d.as_secs()),
            "status":value["status"],"message":value["message"],"diagnostic":value["diagnostic"]});
        if let Err(error) = write_private(
            &self.paths.root.join("model-control-diagnostic.json"),
            &serde_json::to_vec_pretty(&record).unwrap_or_default(),
        ) {
            tracing::warn!(%error, "无法保存模型切换诊断");
        }
    }

    pub async fn model_control_state(&self, refresh: bool) -> Result<Value> {
        {
            let control = self.model_control.lock().await;
            if !control.preferences.enabled {
                return Ok(control.envelope(unavailable("模型快切已停用")));
            }
        }
        let operation = self.model_control.lock().await.operation.clone();
        let (_read_guard, _write_guard) = if refresh {
            let Ok(guard) = operation.try_write() else {
                let control = self.model_control.lock().await;
                let mut snapshot = control.snapshot.clone();
                snapshot["status"] = json!("busy");
                snapshot["message"] = json!("");
                return Ok(control.envelope(snapshot));
            };
            (None, Some(guard))
        } else {
            let Ok(guard) = operation.try_read() else {
                let control = self.model_control.lock().await;
                let mut snapshot = control.snapshot.clone();
                snapshot["status"] = json!("busy");
                snapshot["message"] = json!("");
                return Ok(control.envelope(snapshot));
            };
            (Some(guard), None)
        };
        let snapshot = match self.desktop_client().await {
            Some(client) => {
                let result = client
                    .evaluate_with_timeout(
                        format!("window.__palbooModelControl?.snapshot({refresh}) ?? null"),
                        Duration::from_secs(20),
                    )
                    .await;
                if !self
                    .desktop_client()
                    .await
                    .is_some_and(|now| std::sync::Arc::ptr_eq(&client, &now))
                {
                    unavailable("连接已变化，请重新核对当前聊天")
                } else {
                    match result {
                        Ok(value) if !value.is_null() => value,
                        _ => unavailable("宿主模型连接暂不可用，请稍后刷新"),
                    }
                }
            }
            None => unavailable("尚未连接 Codex；请先在设置中连接宿主"),
        };
        if refresh {
            self.record_model_control_diagnostic("refresh", &snapshot);
        }
        let mut control = self.model_control.lock().await;
        control.snapshot = snapshot.clone();
        Ok(control.envelope(snapshot))
    }

    pub async fn validate_model_edge(&self, _lease: &str) -> Result<()> {
        bail!("旧模型窗口已停用，请从设置重新打开模型快切")
    }
    pub async fn model_control_apply(&self, command: Value) -> Result<Value> {
        let operation = self.model_control.lock().await.operation.clone();
        // 用户点击可以排在短暂的被动回读之后，不能被正常轮询误判为重复操作。
        let _guard = tokio::time::timeout(Duration::from_millis(400), operation.write())
            .await
            .context("已有模型操作正在进行，请稍后重试")?;
        anyhow::ensure!(
            self.model_control.lock().await.preferences.enabled,
            "模型快切已停用"
        );
        anyhow::ensure!(command["agent"].is_null(), "模型快切仅支持当前 Codex 聊天");
        let selection = if command["source"] == "chatgpt" {
            let model = command["selection"]["model"]
                .as_str()
                .filter(|id| !id.is_empty() && id.len() <= 256)
                .context("请选择 ChatGPT 模型")?;
            json!({ "model": model })
        } else {
            let selection: Selection = serde_json::from_value(command["selection"].clone())
                .context("请选择完整模型配置")?;
            selection.validate()?;
            json!(selection)
        };
        if command["target"]["id"].as_str().is_none_or(str::is_empty)
            || command["expectedRevision"]
                .as_str()
                .is_none_or(str::is_empty)
        {
            bail!("聊天来源已过期，请刷新后重试");
        }
        let client = self.desktop_client().await.context("尚未连接 Codex")?;
        let payload = json!({
            "source": command["source"],
            "target": command["target"],
            "expectedRevision": command["expectedRevision"],
            "selection": selection,
            "preserveSpeed": command["preserveSpeed"] == true,
            "exitPersistent": command["exitPersistent"] == true,
        });
        let response = client
            .evaluate_with_timeout(
                format!("window.__palbooModelControl.apply({payload})"),
                Duration::from_secs(100),
            )
            .await;
        let result = match response {
            Ok(value) => value,
            Err(_) => {
                let _ = client
                    .evaluate("window.__palbooModelControl?.cancel(); true".into())
                    .await;
                json!({"status":"failed","message":"连接中断或操作超时，实际配置尚未确认，请刷新核对","snapshot":unavailable("实际配置尚未确认")})
            }
        };
        self.record_model_control_diagnostic("apply", &result);
        let same = self
            .desktop_client()
            .await
            .is_some_and(|now| std::sync::Arc::ptr_eq(&client, &now));
        let snapshot = if same {
            result
                .get("snapshot")
                .cloned()
                .unwrap_or_else(|| unavailable("请刷新核对实际配置"))
        } else {
            unavailable("连接已变化，旧操作结果不再适用于当前聊天")
        };
        let mut control = self.model_control.lock().await;
        control.snapshot = snapshot.clone();
        let mut envelope = control.envelope(snapshot);
        envelope["result"] = if same {
            result
        } else {
            json!({"status":"failed","message":"连接已变化，操作已停止"})
        };
        Ok(envelope)
    }

    pub(crate) async fn composer_model_presets(
        &self,
        client: &std::sync::Arc<crate::cdp::Client>,
        input: &Value,
    ) -> Result<Value> {
        let op = input["op"].as_str().unwrap_or("");
        anyhow::ensure!(matches!(op, "read" | "save"), "不支持此收藏操作");
        let state = self.model_control_state(false).await?;
        anyhow::ensure!(
            self.desktop_client()
                .await
                .is_some_and(|active| std::sync::Arc::ptr_eq(client, &active)),
            "宿主连接已变化"
        );
        if op == "read" {
            return Ok(state);
        }
        let snapshot = &state["snapshot"];
        anyhow::ensure!(
            state["preferences"]["enabled"] == true
                && state["revision"] == input["revision"]
                && snapshot["source"] != "chatgpt"
                && snapshot["status"] == "ready"
                && snapshot["target"]["id"]
                    .as_str()
                    .is_some_and(|id| !id.is_empty())
                && snapshot["target"]["id"] == input["target"]
                && snapshot["revision"] == input["expectedRevision"],
            "收藏来源或修订已变化，请重新打开"
        );
        let selection: Selection =
            serde_json::from_value(snapshot["current"].clone()).context("当前模型配置尚未确认")?;
        let mut presets: Vec<Preset> =
            serde_json::from_value(state["preferences"]["presets"].clone())?;
        if presets.iter().any(|preset| {
            !preset.catalog_pin
                && preset.agent.as_deref() == Some("codex")
                && preset.selection == selection
        }) {
            return Ok(state);
        }
        presets.push(Preset {
            id: uuid::Uuid::new_v4().to_string(),
            name: input["name"].as_str().context("缺少预设名称")?.to_owned(),
            selection,
            agent: Some("codex".to_owned()),
            catalog_pin: false,
        });
        self.model_control_preferences(json!({
            "revision": state["revision"],
            "patch": {"presets": presets}
        }))
        .await
    }

    pub async fn model_control_preferences(&self, request: Value) -> Result<Value> {
        let operation = self.model_control.lock().await.operation.clone();
        let _guard = operation.write().await;
        let mut control = self.model_control.lock().await;
        if let Some(revision) = request.get("revision") {
            if revision.as_u64() != Some(control.revision) {
                bail!("model_control_conflict");
            }
        } else {
            bail!("保存预设必须提供当前版本");
        }
        let next = control.preferences.patched(&request["patch"])?;
        let composer_changed = next.presets != control.preferences.presets
            || next.show_persistent != control.preferences.show_persistent
            || next.hidden_reasoning_levels != control.preferences.hidden_reasoning_levels;
        let enabled_changed = next.enabled != control.preferences.enabled;
        let enabled = next.enabled;
        write_private(
            &self.paths.root.join("model-control.json"),
            &serde_json::to_vec_pretty(&next)?,
        )?;
        control.preferences = next;
        control.revision += 1;
        let mut result = control.envelope(control.snapshot.clone());
        drop(control);
        if !enabled {
            self.cancel_model_catalog().await;
        }
        drop(_guard);
        // 只通知失效。输入区按当前目标重读，不发送预设内容或沿用已过期的快照。
        if enabled
            && composer_changed
            && let Some(client) = self.desktop_client().await
        {
            let _ = client
                .evaluate(
                    "window.dispatchEvent(new Event('palboo-model-preferences')); true".into(),
                )
                .await;
        }
        if enabled_changed {
            let presentation = if enabled {
                Box::pin(self.feature_request(json!({"op":"reveal","id":"model"})))
                    .await
                    .map(|_| ())
            } else {
                self.close_feature("model").await
            };
            if let Err(error) = presentation {
                result["presentationError"] = json!(error.to_string());
            }
        }
        Ok(result)
    }

    pub async fn open_model_control(&self) -> Result<Value> {
        {
            let mut control = self.model_control.lock().await;
            let previous = control.preferences.enabled;
            control.preferences.enabled = true;
            if let Err(error) = control.save(&self.paths) {
                control.preferences.enabled = previous;
                return Err(error);
            }
            control.revision += 1;
        }
        self.feature_request(json!({"op":"reveal","id":"model"}))
            .await
    }
    async fn cancel_model_catalog(&self) {
        if let Some(client) = self.desktop_client().await {
            let _ = client
                .evaluate_with_timeout(
                    "window.__palbooModelControl?.cancel(); true".to_owned(),
                    Duration::from_secs(2),
                )
                .await;
        }
    }

    pub async fn close_model_control(&self) -> Result<Value> {
        let operation = self.model_control.lock().await.operation.clone();
        let _guard = operation.write().await;
        {
            let mut control = self.model_control.lock().await;
            let previous = control.preferences.enabled;
            control.preferences.enabled = false;
            if let Err(error) = control.save(&self.paths) {
                control.preferences.enabled = previous;
                return Err(error);
            }
            control.revision += 1;
        }
        self.cancel_model_catalog().await;
        drop(_guard);
        self.close_feature("model").await?;
        Ok(json!({"ok":true}))
    }
    pub async fn model_control_window(&self, _lease: &str) -> Value {
        json!({"valid":false})
    }
}

fn catalog_model_ids(snapshot: &Value) -> Result<Vec<String>> {
    let mut models = Vec::new();
    if let Some(entries) = snapshot["models"].as_array() {
        for entry in entries {
            if let Some(id) = entry["id"]
                .as_str()
                .map(str::trim)
                .filter(|id| !id.is_empty())
                && !models.iter().any(|value| value == id)
            {
                models.push(id.to_owned());
            }
        }
    }
    anyhow::ensure!(
        !models.is_empty(),
        "{}",
        snapshot["message"]
            .as_str()
            .filter(|text| !text.is_empty())
            .unwrap_or("尚未读取到 Codex 可选模型，请打开宿主模型菜单后重试")
    );
    Ok(models)
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn settings_catalog_preserves_host_ids_and_order_without_current_fallback() {
        assert_eq!(
            catalog_model_ids(
                &json!({"models":[{"id":"beta"},{"id":"alpha"},{"id":"beta"},{"id":""},{}]})
            )
            .unwrap(),
            vec!["beta", "alpha"]
        );
        assert!(
            catalog_model_ids(&json!({"current":{"model":"current-only"},"models":[]})).is_err()
        );
        assert_eq!(
            catalog_model_ids(&json!({"message":"连接已断开"}))
                .unwrap_err()
                .to_string(),
            "连接已断开"
        );
    }
    #[test]
    fn preference_patches_preserve_unrelated_fields_and_validate() {
        let prefs = Preferences {
            presets: vec![Preset {
                agent: None,
                catalog_pin: false,
                id: "a".into(),
                name: "日常".into(),
                selection: Selection {
                    model: "a".into(),
                    reasoning: "high".into(),
                    speed: "standard".into(),
                },
            }],
            ..Default::default()
        };
        assert!(Preferences::default().show_usage);
        let legacy: Preferences = serde_json::from_value(json!({"enabled":true})).unwrap();
        assert!(legacy.show_persistent);
        assert!(legacy.patched(&json!({"showPersistent":"false"})).is_err());
        assert!(
            serde_json::from_value::<Preferences>(json!({"enabled":true}))
                .unwrap()
                .show_usage
        );
        let hidden = prefs.patched(&json!({"showUsage":false})).unwrap();
        assert!(!hidden.show_usage);
        assert_eq!(hidden.presets, prefs.presets);
        let next = prefs.patched(&json!({"pinned":["a"]})).unwrap();
        assert_eq!(next.presets, prefs.presets);
        assert_eq!(next.pinned, vec!["a"]);
        let widened = next.patched(&json!({"modelColumnWidth":560})).unwrap();
        assert_eq!(widened.model_column_width, 560.);
        assert!(next.patched(&json!({"modelColumnWidth":561})).is_err());
        let reordered = next.patched(&json!({"modelOrder":["b","a"]})).unwrap();
        assert_eq!(reordered.pinned, next.pinned);
        assert_eq!(reordered.presets, next.presets);
        for patch in [
            json!({"edge":"free"}),
            json!({"position":1.5}),
            json!({"body":"chat"}),
            json!({"pinned":["a","a"]}),
            json!({"hiddenReasoningLevels":["low","low"]}),
            json!({"hiddenReasoningLevels":[""]}),
            json!({"hiddenReasoningLevels":[" high"]}),
            json!({"modelOrder":["a","a"]}),
            json!({"modelColumnWidth":0}),
        ] {
            assert!(prefs.patched(&patch).is_err());
        }
    }
    #[tokio::test]
    async fn native_model_control_hides_cached_agent_choices_and_rejects_stale_switches() {
        let temp = tempfile::tempdir().unwrap();
        let paths = Paths::new(Some(temp.path().into())).unwrap();
        let app = App::new(paths, Default::default(), None, false);
        let snapshot = json!({
            "status":"ready", "current":{"model":"external","reasoning":"high","speed":"standard"},
            "models":[{"id":"external"}],
            "agent":{"current":"antigravity","locked":true,"options":[
                {"id":"codex","available":true},{"id":"antigravity","available":true}
            ]}
        });
        let operation = {
            let mut control = app.model_control.lock().await;
            control.preferences.enabled = true;
            control.snapshot = snapshot.clone();
            control.operation.clone()
        };
        let busy = operation.write().await;
        let hidden = app.model_control_state(false).await.unwrap();
        assert_eq!(hidden["snapshot"]["status"], "busy");
        assert_eq!(hidden["snapshot"]["agent"]["options"], json!([]));
        assert_eq!(hidden["snapshot"]["agent"]["current"], "antigravity");
        assert_eq!(hidden["snapshot"]["current"], snapshot["current"]);
        assert_eq!(hidden["snapshot"]["models"], snapshot["models"]);
        drop(busy);
        let saved = app
            .model_control_preferences(json!({"revision":1,"patch":{"pinned":["external"]}}))
            .await
            .unwrap();
        assert_eq!(saved["snapshot"]["agent"]["options"], json!([]));
        assert_eq!(saved["preferences"]["pinned"], json!(["external"]));
        assert_eq!(app.model_control.lock().await.snapshot, snapshot);
        let error = app
            .model_control_apply(json!({
                "agent":"codex", "target":{"id":"chat"}, "expectedRevision":"old"
            }))
            .await
            .unwrap_err();
        assert!(error.to_string().contains("仅支持当前 Codex 聊天"));
        let reading = operation.read().await;
        let concurrent = app.model_control_state(false).await.unwrap();
        assert_ne!(concurrent["snapshot"]["status"], "busy");
        drop(reading);
    }

    #[tokio::test]
    async fn apply_waits_for_a_short_state_read_before_validating_the_command() {
        let temp = tempfile::tempdir().unwrap();
        let paths = Paths::new(Some(temp.path().into())).unwrap();
        let app = App::new(paths, Default::default(), None, false);
        app.model_control.lock().await.preferences.enabled = true;
        let operation = app.model_control.lock().await.operation.clone();
        let reading = operation.read().await;
        let mut apply = Box::pin(app.model_control_apply(json!({
            "selection": {"model":"alpha", "reasoning":"high", "speed":"standard"}
        })));
        assert!(
            tokio::time::timeout(Duration::from_millis(25), &mut apply)
                .await
                .is_err()
        );
        drop(reading);
        assert!(
            apply
                .await
                .unwrap_err()
                .to_string()
                .contains("聊天来源已过期")
        );
    }

    #[tokio::test]
    async fn preferences_conflict_cold_restore_and_model_settings_are_independent() {
        let temp = tempfile::tempdir().unwrap();
        let paths = Paths::new(Some(temp.path().into())).unwrap();
        let app = App::new(paths.clone(), Default::default(), None, false);
        let before = app.appearance().await;
        let initial = app.model_control_state(false).await.unwrap();
        assert_eq!(initial["snapshot"]["status"], "unavailable");
        assert!(
            !app.model_control_window("invalid").await["valid"]
                .as_bool()
                .unwrap()
        );
        assert_eq!(initial["preferences"]["hiddenReasoningLevels"], json!([]));
        assert_eq!(initial["preferences"]["showPersistent"], true);
        let result = app
            .model_control_preferences(json!({"revision":1,"patch":{
                "modelOrder":["b","a"],
                "hiddenReasoningLevels":["low","high"],
                "showPersistent":false,
                "presets":[{"id":"p","name":"日常","selection":{"model":"a","reasoning":"high","speed":"standard"}}]
            }}))
            .await
            .unwrap();
        assert_eq!(result["revision"], 2);
        assert!(
            app.model_control_preferences(json!({"revision":1,"patch":{"presets":[]}}))
                .await
                .is_err()
        );
        let loaded = Control::load(&paths);
        assert_eq!(loaded.preferences.presets.len(), 1);
        assert_eq!(loaded.preferences.hidden_reasoning_levels, ["low", "high"]);
        assert!(!loaded.preferences.show_persistent);
        assert_eq!(loaded.preferences.presets[0].selection.reasoning, "high");
        assert_eq!(
            loaded.preferences.model_order,
            Some(vec!["b".into(), "a".into()])
        );
        assert_eq!(before, app.appearance().await);
        assert!(!paths.config().exists());
        assert!(app.model_control_apply(json!({"target":{"id":"a"},"expectedRevision":"old","selection":{"model":"a","reasoning":"high","speed":"fast"}})).await.is_err());
    }
    #[tokio::test]
    async fn model_organization_edits_commit_only_valid_scoped_changes() {
        let temp = tempfile::tempdir().unwrap();
        let paths = Paths::new(Some(temp.path().into())).unwrap();
        let file = paths.root.join("model-control.json");
        let app = App::new(paths.clone(), Default::default(), None, false);
        let selection = json!({"model":"shared", "reasoning":"high", "speed":"standard"});
        let seed = json!({
            "pinned":["shared"], "pinnedAgents":["tool"],
            "presets":[{"id":"legacy","name":"旧预设","selection":selection},
                {"id":"scoped","name":"工具","selection":selection,"agent":"tool","catalogPin":true}],
            "agentOrganizations":{"tool":{"pinned":["shared","other"]},
                "sibling":{"pinned":["other"],"modelOrder":["shared"]}}
        });
        let saved = app
            .model_control_preferences(json!({"revision":1,"patch":seed}))
            .await
            .unwrap();
        let mut expected = saved["preferences"].clone();
        for key in ["pinned", "pinnedAgents", "presets"] {
            assert_eq!(expected[key], seed[key]);
        }
        for id in ["tool", "sibling"] {
            for (key, field) in seed["agentOrganizations"][id].as_object().unwrap() {
                assert_eq!(&expected["agentOrganizations"][id][key], field);
            }
        }
        assert_eq!(expected.get("modelOrder"), Some(&Value::Null));
        assert_eq!(
            expected["agentOrganizations"]["tool"].get("modelOrder"),
            Some(&Value::Null)
        );
        let mut revision = 2;
        for scoped in [false, true] {
            for width in [99.5, 100., 280., 280.5, 560., 560.5] {
                for (order, valid_order) in [
                    (Value::Null, true),
                    (json!([]), true),
                    (json!(["shared"]), true),
                    (json!(["other", "shared"]), true),
                    (json!(["shared", "shared"]), false),
                    (json!([""]), false),
                ] {
                    let mut candidate = expected.clone();
                    let target = if scoped {
                        &mut candidate["agentOrganizations"]["tool"]
                    } else {
                        &mut candidate
                    };
                    target["modelColumnWidth"] = json!(width);
                    target["modelOrder"] = order;
                    let patch = if scoped {
                        json!({"agentOrganizations":candidate["agentOrganizations"]})
                    } else {
                        json!({"modelColumnWidth":width,"modelOrder":candidate["modelOrder"]})
                    };
                    let bytes = std::fs::read(&file).unwrap();
                    let result = app
                        .model_control_preferences(json!({"revision":revision,"patch":patch}))
                        .await;
                    if (100. ..=560.).contains(&width) && valid_order {
                        revision += 1;
                        expected = candidate;
                        let saved = result.unwrap();
                        assert_eq!(saved["preferences"], expected);
                        assert_eq!(saved["revision"], revision);
                    } else {
                        assert!(result.is_err(), "{patch}");
                        assert_eq!(std::fs::read(&file).unwrap(), bytes);
                    }
                    let live = app.model_control_state(false).await.unwrap();
                    assert_eq!(live["preferences"], expected);
                    assert_eq!(live["revision"], revision);
                    assert_eq!(json!(Control::load(&paths).preferences), expected);
                }
            }
        }

        // Block the destination rename after validation, then retry with the same revision.
        let previous = temp.path().join("previous.json");
        std::fs::rename(&file, &previous).unwrap();
        std::fs::create_dir(&file).unwrap();
        let edit = json!({"revision":revision, "patch":{"pinned":["other"]}});
        assert!(app.model_control_preferences(edit.clone()).await.is_err());
        let live = app.model_control_state(false).await.unwrap();
        assert_eq!(live["preferences"], expected);
        assert_eq!(live["revision"], revision);
        assert_eq!(
            serde_json::from_slice::<Value>(&std::fs::read(&previous).unwrap()).unwrap(),
            expected
        );
        std::fs::remove_dir(&file).unwrap();
        std::fs::rename(previous, &file).unwrap();
        let saved = app.model_control_preferences(edit).await.unwrap();
        expected["pinned"] = json!(["other"]);
        assert_eq!(saved["preferences"], expected);
        assert_eq!(saved["revision"], revision + 1);
        assert_eq!(json!(Control::load(&paths).preferences), expected);
    }

    #[test]
    fn model_group_preferences_preserve_legacy_and_validate_references() {
        let original: Preferences = serde_json::from_value(json!({
            "pinned":["route/claude"], "modelOrder":["route/claude", "offline"],
            "presets":[{"id":"p", "name":"旧预设", "selection":{"model":"route/claude", "reasoning":"high", "speed":"standard"}}]
        })).unwrap();
        let next = original
            .patched(&json!({
                "groups":[{"id":"work", "name":"工作"}],
                "modelOverrides":{"offline":{"manufacturer":"自定义厂家", "groupId":"work"}},
                "groupOrder":["custom:work", "vendor:Anthropic"],
                "expandedGroups":["custom:work"]
            }))
            .unwrap();
        assert_eq!(next.pinned, original.pinned);
        assert_eq!(next.model_order, original.model_order);
        assert_eq!(next.presets, original.presets);
        let temp = tempfile::tempdir().unwrap();
        let paths = Paths::new(Some(temp.path().into())).unwrap();
        write_private(
            &paths.root.join("model-control.json"),
            &serde_json::to_vec(&next).unwrap(),
        )
        .unwrap();
        assert_eq!(Control::load(&paths).preferences, next);
        assert!(next.patched(&json!({"groups":[]})).is_err());
        assert!(
            next.patched(&json!({"groups":[{"id":"a","name":"同名"},{"id":"b","name":"同名"}]}))
                .is_err()
        );
        assert!(
            next.patched(&json!({"modelOverrides":{"a":{"manufacturer":" "}}}))
                .is_err()
        );
        assert!(
            next.patched(&json!({"expandedGroups":["unknown","unknown"]}))
                .is_err()
        );
        let removed = next
            .patched(
                &json!({"groups":[],"modelOverrides":{"offline":{"manufacturer":"自定义厂家"}}}),
            )
            .unwrap();
        assert_eq!(removed.presets, original.presets);
        assert_eq!(
            removed.model_overrides["offline"].manufacturer.as_deref(),
            Some("自定义厂家")
        );
    }

    #[test]
    fn cli_organization_keeps_shared_model_ids_and_legacy_presets_separate() {
        let original: Preferences = serde_json::from_value(json!({
            "pinned":["shared"],
            "modelOverrides":{"shared":{"manufacturer":"OpenAI"}},
            "presets":[{"id":"legacy","name":"旧预设","selection":{"model":"shared","reasoning":"high","speed":"standard"}}]
        }))
        .unwrap();
        let updated = original
            .patched(&json!({
                "agentOrganizations": {
                    "antigravity": {
                        "groups":[{"id":"work","name":"工作"}],
                        "modelOverrides":{"shared":{"manufacturer":"Google","groupId":"work"}},
                        "modelOrder":["shared"]
                    }
                }
            }))
            .unwrap();
        assert_eq!(updated.pinned, original.pinned);
        assert_eq!(updated.model_overrides, original.model_overrides);
        assert_eq!(updated.presets, original.presets);
        assert_eq!(updated.presets[0].agent, None);
        let external = &updated.agent_organizations["antigravity"];
        assert!(external.pinned.is_empty());
        assert_eq!(
            external.model_overrides["shared"].manufacturer.as_deref(),
            Some("Google")
        );
        assert!(updated.patched(&json!({
            "agentOrganizations":{"antigravity":{"modelOverrides":{"shared":{"groupId":"missing"}}}}
        })).is_err());
    }

    #[test]
    fn defaults_do_not_open_windows_or_change_workbench() {
        let prefs: Preferences = serde_json::from_value(json!({})).unwrap();
        assert!(!prefs.enabled);
        prefs.validate().unwrap();
    }
}
