// [INPUT]: App、有效模型配置与私有配置/密钥文件。
// [OUTPUT]: 持久批量归档开关与预览撤销、三种方向来源/库/位置/Jev 设置、只读内置目录及独立密钥保存、并发保存版本与有效生成版本；常用语独立开关/点击模式/仅名称显示，短名称选填，快捷指令编辑只接受列表和必填修订号；Codex模型目录复用宿主快切。
// [POS]: 设置事务边界；共享连接和各功能请求分域取消；无关大纲开关与常用提示词修改不取消生成；maxInputChars=0 表示完整最近一问一答，旧正数上限保留。
// [PROTOCOL]: 变更时更新此头部，然后检查 AGENTS.md。

use crate::{model::Model, state::App};
use anyhow::{Context, Result, bail};
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct QuickPrompt {
    #[serde(default)]
    pub label: String,
    pub prompt: String,
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(default, rename_all = "camelCase")]
pub struct Options {
    pub enabled: bool,
    pub quick_prompts_enabled: bool,
    pub quick_prompt_click_mode: Option<String>,
    pub quick_prompt_label_only: bool,
    pub answer_outline_enabled: bool,
    pub prompt_enhancement_enabled: bool,
    // Legacy setting retained for stored profiles and config clients.
    pub token_meter_enabled: bool,
    pub chat_archive_enabled: bool,
    pub git_history_enabled: bool,
    pub grokbot_enabled: bool,
    pub grokbot_auto_sync: bool,
    pub generation_mode: String,
    pub protocol: String,
    pub api_key_env: String,
    pub max_items: usize,
    pub direction_source: crate::directions::DirectionSource,
    pub direction_library: Vec<crate::directions::Direction>,
    #[serde(default)]
    pub direction_catalog_version: u32,
    pub selected_directions: Vec<String>,
    pub jev: crate::jev::Options,
    pub quick_prompts: Vec<QuickPrompt>,
    pub max_input_chars: usize,
    pub max_output_tokens: usize,
    pub timeout_ms: u64,
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::config::{Config, Paths};

    #[tokio::test]
    async fn feature_toggles_isolate_requests_and_shared_connection_invalidates_all() {
        use crate::model_requests::Scope;
        let temp = tempfile::tempdir().unwrap();
        let app = App::new(
            Paths::new(Some(temp.path().into())).unwrap(),
            Config::default(),
            None,
            false,
        );
        let step = app.model_requests.lease(Scope::Stepwise);
        let prompt = app.model_requests.lease(Scope::Prompt);
        let terms = app.model_requests.lease(Scope::Terminology);
        app.save_settings(serde_json::from_value(json!({"enabled":false})).unwrap())
            .await
            .unwrap();
        assert!(step.check().is_err());
        assert!(prompt.check().is_ok());
        assert!(terms.check().is_ok());
        app.save_settings(
            serde_json::from_value(json!({"promptEnhancementEnabled":false})).unwrap(),
        )
        .await
        .unwrap();
        assert!(prompt.check().is_err());
        assert!(terms.check().is_ok());
        app.save_settings(serde_json::from_value(json!({"timeoutMs":121000})).unwrap())
            .await
            .unwrap();
        assert!(terms.check().is_err());
    }

    #[tokio::test]
    async fn prompt_enhancement_toggle_persists_without_invalidating_stepwise() {
        let temp = tempfile::tempdir().unwrap();
        let paths = Paths::new(Some(temp.path().into())).unwrap();
        let legacy: Config = serde_json::from_str(r#"{"stepwise":{"enabled":true}}"#).unwrap();
        assert!(legacy.stepwise.prompt_enhancement_enabled);
        let app = App::new(paths.clone(), legacy, None, false);
        let before = app.settings().await;
        let saved = app.save_settings(serde_json::from_value(json!({"promptEnhancementEnabled":false,"expectedRevision":before["configurationRevision"]})).unwrap()).await.unwrap();
        assert_eq!(saved["promptEnhancementEnabled"], false);
        assert_eq!(saved["generationRevision"], before["generationRevision"]);
        assert_eq!(saved["enabled"], before["enabled"]);
        assert!(!paths.load().unwrap().stepwise.prompt_enhancement_enabled);
        assert!(app.save_settings(serde_json::from_value(json!({"promptEnhancementEnabled":true,"expectedRevision":before["configurationRevision"]})).unwrap()).await.is_err());
    }

    #[tokio::test]
    async fn git_history_toggle_defaults_on_and_persists_without_invalidating_generation() {
        let temp = tempfile::tempdir().unwrap();
        let paths = Paths::new(Some(temp.path().into())).unwrap();
        let legacy: Config = serde_json::from_str(r#"{"stepwise":{"enabled":true}}"#).unwrap();
        assert!(legacy.stepwise.git_history_enabled);
        let app = App::new(paths.clone(), legacy, None, false);
        let before = app.settings().await;
        let patch = serde_json::from_value(json!({
            "gitHistoryEnabled": false,
            "expectedRevision": before["configurationRevision"]
        }))
        .unwrap();
        let saved = app.save_settings(patch).await.unwrap();
        assert_eq!(saved["gitHistoryEnabled"], false);
        assert_eq!(saved["generationRevision"], before["generationRevision"]);
        assert!(!app.model.read().await.options.git_history_enabled);
        assert!(!paths.load().unwrap().stepwise.git_history_enabled);
    }

    #[tokio::test]
    async fn token_meter_toggle_persists_without_invalidating_generation() {
        use crate::model_requests::Scope;
        let dir = tempfile::tempdir().unwrap();
        let paths = Paths::new(Some(dir.path().into())).unwrap();
        let legacy: Config = serde_json::from_str(r#"{"stepwise":{"enabled":true}}"#).unwrap();
        assert!(legacy.stepwise.token_meter_enabled);
        let app = App::new(paths.clone(), legacy, None, false);
        let before = app.settings().await;
        let step = app.model_requests.lease(Scope::Stepwise);
        let prompt = app.model_requests.lease(Scope::Prompt);
        let saved = app.save_settings(serde_json::from_value(json!({"tokenMeterEnabled":false,"expectedRevision":before["configurationRevision"]})).unwrap()).await.unwrap();
        assert_eq!(saved["tokenMeterEnabled"], false);
        assert_eq!(saved["generationRevision"], before["generationRevision"]);
        assert!(step.check().is_ok() && prompt.check().is_ok());
        assert!(!paths.load().unwrap().stepwise.token_meter_enabled);
        assert!(app.save_settings(serde_json::from_value(json!({"tokenMeterEnabled":true,"expectedRevision":before["configurationRevision"]})).unwrap()).await.is_err());
    }

    #[tokio::test]
    async fn bot_toggle_is_opt_in_and_does_not_invalidate_generation() {
        let dir = tempfile::tempdir().unwrap();
        let paths = Paths::new(Some(dir.path().into())).unwrap();
        let config: Config = serde_json::from_str(r#"{"stepwise":{"enabled":true}}"#).unwrap();
        assert!(!config.stepwise.grokbot_enabled);
        assert!(config.stepwise.grokbot_auto_sync);
        let app = App::new(paths.clone(), config, None, false);
        let before = app.settings().await;
        let lease = app
            .model_requests
            .lease(crate::model_requests::Scope::Stepwise);
        let saved = app.save_settings(serde_json::from_value(json!({"grokbotEnabled":true,"expectedRevision":before["configurationRevision"]})).unwrap()).await.unwrap();
        assert!(paths.load().unwrap().stepwise.grokbot_enabled);
        assert_eq!(saved["generationRevision"], before["generationRevision"]);
        assert!(lease.check().is_ok());
        let manual = app.save_settings(serde_json::from_value(json!({"grokbotAutoSync":false,"expectedRevision":saved["configurationRevision"]})).unwrap()).await.unwrap();
        assert!(!paths.load().unwrap().stepwise.grokbot_auto_sync);
        assert_eq!(manual["generationRevision"], before["generationRevision"]);
        assert!(lease.check().is_ok());
        assert!(app.save_settings(serde_json::from_value(json!({"grokbotEnabled":false,"expectedRevision":before["configurationRevision"]})).unwrap()).await.is_err());
    }

    #[tokio::test]
    async fn quick_prompts_persist_without_invalidating_suggestions() {
        let dir = tempfile::tempdir().unwrap();
        let paths = Paths::new(Some(dir.path().into())).unwrap();
        let app = App::new(paths.clone(), Config::default(), None, false);
        let before = app.settings().await;
        assert_eq!(before["quickPrompts"][0]["prompt"], "继续");
        let saved = app
            .save_settings(
                serde_json::from_value(
                    json!({"quickPrompts":[{"label":"解释", "prompt":"解释刚才的概念"}]}),
                )
                .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(before["generationRevision"], saved["generationRevision"]);
        assert_eq!(
            paths.load().unwrap().stepwise.quick_prompts[0].prompt,
            "解释刚才的概念"
        );
        assert!(
            app.save_settings(
                serde_json::from_value(json!({"quickPrompts":[{"label":"名称", "prompt":" "}]}))
                    .unwrap()
            )
            .await
            .is_err()
        );
        app.save_settings(serde_json::from_value(json!({"quickPrompts":[]})).unwrap())
            .await
            .unwrap();
        assert!(paths.load().unwrap().stepwise.quick_prompts.is_empty());
    }

    #[tokio::test]
    async fn quick_prompts_allow_optional_names_and_keep_display_out_of_generation() {
        let dir = tempfile::tempdir().unwrap();
        let paths = Paths::new(Some(dir.path().into())).unwrap();
        let app = App::new(paths.clone(), Config::default(), None, false);
        let before = app.settings().await;
        let lease = app
            .model_requests
            .lease(crate::model_requests::Scope::Stepwise);
        assert_eq!(before["quickPromptLabelOnly"], false);
        let saved = app.save_settings(serde_json::from_value(json!({
            "quickPrompts":[{"prompt":"完整内容，不用短名称"},{"label":"  ","prompt":"另一条内容"}],
            "quickPromptLabelOnly":true,
            "expectedRevision":before["configurationRevision"]
        })).unwrap()).await.unwrap();
        assert_eq!(saved["quickPrompts"][0]["label"], "");
        assert_eq!(saved["quickPrompts"][1]["label"], "");
        assert_eq!(saved["generationRevision"], before["generationRevision"]);
        assert!(lease.check().is_ok());
        assert!(paths.load().unwrap().stepwise.quick_prompt_label_only);
        assert!(
            app.save_settings(
                serde_json::from_value(json!({
                    "quickPromptLabelOnly":false,"expectedRevision":before["configurationRevision"]
                }))
                .unwrap()
            )
            .await
            .is_err()
        );
        assert!(
            app.save_settings(
                serde_json::from_value(json!({
                    "quickPrompts":[{"label":"x".repeat(21),"prompt":"有效内容"}]
                }))
                .unwrap()
            )
            .await
            .is_err()
        );
    }

    #[tokio::test]
    async fn quick_prompts_toggle_and_click_mode_are_independent() {
        let dir = tempfile::tempdir().unwrap();
        let paths = Paths::new(Some(dir.path().into())).unwrap();
        let app = App::new(paths.clone(), Config::default(), None, false);
        let step = app
            .model_requests
            .lease(crate::model_requests::Scope::Stepwise);
        let before = app.settings().await;
        let saved = app.save_settings(serde_json::from_value(json!({"quickPromptsEnabled":false,"quickPromptClickMode":"hybrid","expectedRevision":before["configurationRevision"]})).unwrap()).await.unwrap();
        assert_eq!(saved["enabled"], true);
        assert_eq!(saved["quickPromptsEnabled"], false);
        assert_eq!(saved["generationRevision"], before["generationRevision"]);
        assert!(step.check().is_ok());
        let config = paths.load().unwrap();
        assert!(!config.stepwise.quick_prompts_enabled);
        assert!(!config.stepwise.quick_prompt_label_only);
        assert_eq!(
            config.stepwise.quick_prompt_click_mode.as_deref(),
            Some("hybrid")
        );
        assert!(
            app.save_settings(
                serde_json::from_value(json!({"quickPromptClickMode":"other"})).unwrap()
            )
            .await
            .is_err()
        );
        let disabled = app
            .save_settings(
                serde_json::from_value(json!({"enabled":false,"quickPromptsEnabled":true}))
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(disabled["enabled"], false);
        assert_eq!(disabled["quickPromptsEnabled"], true);
        assert_eq!(disabled["quickPrompts"], before["quickPrompts"]);
    }

    #[test]
    fn legacy_quick_prompts_preserve_disabled_state_and_contents() {
        let dir = tempfile::tempdir().unwrap();
        let paths = Paths::new(Some(dir.path().into())).unwrap();
        std::fs::write(
            paths.config(),
            r#"{"stepwise":{"enabled":false,"quickPrompts":[{"label":"保留","prompt":"原文"}]}}"#,
        )
        .unwrap();
        let config = paths.load().unwrap();
        assert!(!config.stepwise.quick_prompts_enabled);
        assert_eq!(config.stepwise.quick_prompts[0].prompt, "原文");
        std::fs::write(
            paths.config(),
            r#"{"stepwise":{"enabled":false,"quickPromptsEnabled":true,"quickPrompts":[]}}"#,
        )
        .unwrap();
        let config = paths.load().unwrap();
        assert!(config.stepwise.quick_prompts_enabled);
        assert!(config.stepwise.quick_prompts.is_empty());
    }

    #[tokio::test]
    async fn complete_context_setting_persists_and_invalidates_generation() {
        let dir = tempfile::tempdir().unwrap();
        let paths = Paths::new(Some(dir.path().into())).unwrap();
        let old: Config = serde_json::from_str(r#"{"stepwise":{"maxInputChars":12000}}"#).unwrap();
        assert_eq!(Options::default().max_input_chars, 0);
        assert_eq!(old.stepwise.max_input_chars, 12000);
        let app = App::new(paths.clone(), old, None, false);
        let before = app.settings().await;
        let saved = app
            .save_settings(serde_json::from_value(json!({"maxInputChars":0})).unwrap())
            .await
            .unwrap();
        assert_eq!(saved["maxInputChars"], 0);
        assert_ne!(saved["generationRevision"], before["generationRevision"]);
        assert_eq!(paths.load().unwrap().stepwise.max_input_chars, 0);
        assert!(
            app.save_settings(serde_json::from_value(json!({"maxInputChars":100})).unwrap())
                .await
                .is_err()
        );
        assert_eq!(paths.load().unwrap().stepwise.max_input_chars, 0);
    }

    #[tokio::test]
    async fn restart_policy_is_persisted_without_changing_generation() {
        let dir = tempfile::tempdir().unwrap();
        let paths = Paths::new(Some(dir.path().into())).unwrap();
        let old: Config = serde_json::from_str(r#"{"model":"fixture"}"#).unwrap();
        let app = App::new(paths.clone(), old, None, false);
        let initial = app.settings().await;
        assert_eq!(initial["hostRestartPolicy"], "ask");
        let saved = app.save_settings(serde_json::from_value(json!({
            "hostRestartPolicy":"force", "expectedRevision": initial["configurationRevision"]
        })).unwrap()).await.unwrap();
        assert_eq!(saved["hostRestartPolicy"], "force");
        assert_eq!(saved["generationRevision"], initial["generationRevision"]);
        assert_eq!(
            paths.load().unwrap().host_restart_policy,
            crate::config::HostRestartPolicy::Force
        );
        assert!(serde_json::from_value::<Update>(json!({"hostRestartPolicy":"kill-all"})).is_err());
        assert!(
            app.save_settings(
                serde_json::from_value(json!({
                    "hostRestartPolicy":"ask", "expectedRevision":initial["configurationRevision"]
                }))
                .unwrap()
            )
            .await
            .is_err()
        );
        app.save_settings(serde_json::from_value(json!({"hostRestartPolicy":"ask"})).unwrap())
            .await
            .unwrap();
        assert_eq!(
            paths.load().unwrap().host_restart_policy,
            crate::config::HostRestartPolicy::Ask
        );
    }

    #[tokio::test]
    async fn outline_and_noop_saves_do_not_cancel_generation() {
        let dir = tempfile::tempdir().unwrap();
        let app = App::new(
            Paths::new(Some(dir.path().into())).unwrap(),
            Config::default(),
            None,
            false,
        );
        let initial = app.settings().await;
        let outline = app
            .save_settings(Update {
                answer_outline_enabled: Some(false),
                ..Default::default()
            })
            .await
            .unwrap();
        assert_ne!(
            outline["configurationRevision"],
            initial["configurationRevision"]
        );
        assert_eq!(outline["generationRevision"], initial["generationRevision"]);
        let noop = app.save_settings(Update::default()).await.unwrap();
        assert_eq!(noop["generationRevision"], initial["generationRevision"]);
        let generation = app
            .save_settings(Update {
                max_items: Some(2),
                ..Default::default()
            })
            .await
            .unwrap();
        assert_ne!(
            generation["generationRevision"],
            initial["generationRevision"]
        );
        assert_eq!(generation["answerOutlineEnabled"], false);
        let disabled = app
            .save_settings(Update {
                enabled: Some(false),
                ..Default::default()
            })
            .await
            .unwrap();
        assert_ne!(
            disabled["generationRevision"],
            generation["generationRevision"]
        );
        assert_eq!(disabled["answerOutlineEnabled"], false);
    }

    #[tokio::test]
    async fn preserves_keys_unrelated_fields_and_rejects_stale_updates() {
        let dir = tempfile::tempdir().unwrap();
        let paths = Paths::new(Some(dir.path().into())).unwrap();
        let mut config = Config {
            provider: Some("api".into()),
            model: Some("example-model".into()),
            cdp_endpoint: Some("http://127.0.0.1:9229".into()),
            ..Default::default()
        };
        config
            .extra
            .insert("futureOption".into(), json!({"keep":true}));
        let app = App::new(paths.clone(), config, None, false);
        let saved = app
            .save_settings(Update {
                api_key: Some("fixture-secret".into()),
                ..Default::default()
            })
            .await
            .unwrap();
        assert_eq!(saved["storedApiKey"], true);
        assert!(!saved.to_string().contains("fixture-secret"));
        app.save_settings(Update {
            api_key: Some(String::new()),
            max_items: Some(2),
            ..Default::default()
        })
        .await
        .unwrap();
        assert_eq!(paths.load_key().unwrap().as_deref(), Some("fixture-secret"));
        assert_eq!(paths.load().unwrap().extra["futureOption"]["keep"], true);
        assert_eq!(
            paths.load().unwrap().cdp_endpoint.as_deref(),
            Some("http://127.0.0.1:9229")
        );
        assert!(
            app.save_settings(Update {
                expected_revision: Some(1),
                model: Some("stale".into()),
                ..Default::default()
            })
            .await
            .is_err()
        );
        assert!(
            app.save_settings(Update {
                max_items: Some(99),
                api_key: Some("must-not-save".into()),
                ..Default::default()
            })
            .await
            .is_err()
        );
        assert_eq!(paths.load_key().unwrap().as_deref(), Some("fixture-secret"));
        assert_eq!(
            paths.load().unwrap().model.as_deref(),
            Some("example-model")
        );
        app.save_settings(Update {
            clear_api_key: true,
            ..Default::default()
        })
        .await
        .unwrap();
        assert!(paths.load_key().unwrap().is_none());
    }
}

impl Default for Options {
    fn default() -> Self {
        Self {
            enabled: true,
            quick_prompts_enabled: true,
            quick_prompt_click_mode: None,
            quick_prompt_label_only: false,
            answer_outline_enabled: true,
            prompt_enhancement_enabled: true,
            token_meter_enabled: true,
            chat_archive_enabled: true,
            git_history_enabled: true,
            grokbot_enabled: false,
            grokbot_auto_sync: true,
            generation_mode: "manual".into(),
            protocol: "responses".into(),
            api_key_env: "PALBOO_API_KEY".into(),
            max_items: 3,
            direction_source: Default::default(),
            direction_library: crate::directions::defaults(),
            direction_catalog_version: crate::directions::CATALOG_VERSION,
            selected_directions: vec![],
            jev: Default::default(),
            quick_prompts: ["继续", "执行"]
                .into_iter()
                .map(|text| QuickPrompt {
                    label: text.into(),
                    prompt: text.into(),
                })
                .collect(),
            max_input_chars: 0,
            max_output_tokens: 2000,
            timeout_ms: 120000,
        }
    }
}

#[derive(Deserialize, Default)]
#[serde(default, rename_all = "camelCase", deny_unknown_fields)]
pub struct Update {
    pub host_restart_policy: Option<crate::config::HostRestartPolicy>,
    pub expected_revision: Option<u64>,
    pub enabled: Option<bool>,
    pub quick_prompts_enabled: Option<bool>,
    pub quick_prompt_click_mode: Option<String>,
    pub quick_prompt_label_only: Option<bool>,
    pub answer_outline_enabled: Option<bool>,
    pub prompt_enhancement_enabled: Option<bool>,
    pub token_meter_enabled: Option<bool>,
    pub chat_archive_enabled: Option<bool>,
    pub git_history_enabled: Option<bool>,
    pub grokbot_enabled: Option<bool>,
    pub grokbot_auto_sync: Option<bool>,
    pub generation_mode: Option<String>,
    pub provider: Option<String>,
    pub model: Option<String>,
    pub base_url: Option<String>,
    pub protocol: Option<String>,
    pub api_key: Option<String>,
    pub clear_api_key: bool,
    pub api_key_env: Option<String>,
    pub max_items: Option<usize>,
    pub direction_source: Option<crate::directions::DirectionSource>,
    pub direction_library: Option<Vec<crate::directions::Direction>>,
    pub selected_directions: Option<Vec<String>>,
    pub jev: Option<crate::jev::Options>,
    pub jev_consent: Option<bool>,
    pub jev_api_key: Option<String>,
    pub clear_jev_api_key: bool,
    pub quick_prompts: Option<Vec<QuickPrompt>>,
    pub max_input_chars: Option<usize>,
    pub max_output_tokens: Option<usize>,
    pub timeout_ms: Option<u64>,
}

impl App {
    pub async fn settings(&self) -> Value {
        let config = self.config.lock().await;
        let model = self.model.read().await;
        let info = model.info();
        let mut value = serde_json::to_value(&config.stepwise).expect("settings serialize");
        let fields = value.as_object_mut().expect("settings object");
        fields.extend(json!({
            "builtInDirections": crate::directions::defaults(),
            "directionLibraryLimit": crate::directions::LIBRARY_LIMIT,
            "hostRestartPolicy": config.host_restart_policy,
            "popoutSupported": self.panel.lock().await.popout_supported,
            "taskBoardEnabled": self.tasks.board_enabled().await,
            "terminologyEnabled": crate::terminology::enabled(&self.paths.root).unwrap_or(false),
            "terminologyImportsPending": crate::terminology_import::pending(&self.paths.root).unwrap_or(false),
            "modelControlEnabled": self.model_control.lock().await.preferences.enabled,
            "webLibraryEnabled": self.web_library.enabled(),
            "provider": model.provider, "model": model.name,
            "baseUrl": model.base_url, "available": info.available, "reason": info.reason,
            "apiKeyConfigured": model.has_key() || model.provider == "codex" && info.available,
            "storedApiKey": self.paths.load_key().ok().flatten().is_some(),
            "jevKeyConfigured": model.has_jev_key(),
            "storedJevApiKey": self.paths.load_named_key("jevApiKey").ok().flatten().is_some(),
            "baseUrlConfigured": model.provider == "codex" || !model.base_url.is_empty(),
            "configurationRevision": self.settings_revision.load(std::sync::atomic::Ordering::SeqCst),
            "generationRevision": self.generation_revision.load(std::sync::atomic::Ordering::SeqCst),
            "environmentOverrides": model.environment_overrides(),
        }).as_object().unwrap().clone());
        value
    }

    pub async fn save_quick_prompts(&self, data: Value) -> Result<Value> {
        let fields = data.as_object().context("快捷指令参数无效")?;
        anyhow::ensure!(
            fields
                .keys()
                .all(|key| ["quickPrompts", "expectedRevision"].contains(&key.as_str())),
            "此视图只能修改快捷指令"
        );
        anyhow::ensure!(
            data["expectedRevision"].as_u64().is_some(),
            "缺少设置修订号"
        );
        anyhow::ensure!(data["quickPrompts"].is_array(), "快捷指令列表无效");
        self.save_settings(serde_json::from_value(data)?).await
    }

    pub async fn save_settings(&self, patch: Update) -> Result<Value> {
        let _guard = self.transition.lock().await;
        let mut config = self.config.lock().await;
        if patch.expected_revision.is_some_and(|revision| {
            revision
                != self
                    .settings_revision
                    .load(std::sync::atomic::Ordering::SeqCst)
        }) {
            bail!("设置已在其他窗口更新，请重新载入后再保存");
        }
        let toggles = [
            (
                "prompts",
                patch
                    .quick_prompts_enabled
                    .filter(|v| *v != config.stepwise.quick_prompts_enabled),
            ),
            (
                "bots",
                patch
                    .grokbot_enabled
                    .filter(|v| *v != config.stepwise.grokbot_enabled),
            ),
            (
                crate::features::GIT_HISTORY,
                patch
                    .git_history_enabled
                    .filter(|v| *v != config.stepwise.git_history_enabled),
            ),
            (
                "outline",
                patch
                    .answer_outline_enabled
                    .filter(|v| *v != config.stepwise.answer_outline_enabled),
            ),
            (
                "next",
                patch.enabled.filter(|v| *v != config.stepwise.enabled),
            ),
        ];
        let mut next = config.clone();
        if let Some(value) = patch.host_restart_policy {
            next.host_restart_policy = value;
        }
        if let Some(value) = patch.provider {
            if !["codex", "api"].contains(&value.as_str()) {
                bail!("不支持的模型来源");
            }
            next.provider = Some(value);
        }
        if let Some(value) = patch.model {
            next.model = Some(value.trim().to_owned());
        }
        if let Some(value) = patch.base_url {
            let value = value.trim();
            if !value.is_empty() {
                crate::model::api_base(value)?;
            }
            next.base_url = Some(value.trim_end_matches('/').to_owned());
        }
        let options = &mut next.stepwise;
        if let Some(value) = patch.enabled {
            options.enabled = value;
        }
        if let Some(value) = patch.quick_prompts_enabled {
            options.quick_prompts_enabled = value;
        }
        if let Some(value) = patch.quick_prompt_label_only {
            options.quick_prompt_label_only = value;
        }
        if let Some(value) = patch.quick_prompt_click_mode {
            anyhow::ensure!(
                ["fill", "direct", "hybrid"].contains(&value.as_str()),
                "常用语执行模式无效"
            );
            options.quick_prompt_click_mode = Some(value);
        }
        if let Some(value) = patch.answer_outline_enabled {
            options.answer_outline_enabled = value;
        }
        if let Some(value) = patch.grokbot_enabled {
            options.grokbot_enabled = value;
        }
        if let Some(value) = patch.grokbot_auto_sync {
            options.grokbot_auto_sync = value;
        }
        if let Some(value) = patch.git_history_enabled {
            options.git_history_enabled = value;
        }
        if let Some(value) = patch.chat_archive_enabled {
            options.chat_archive_enabled = value;
        }
        if let Some(value) = patch.token_meter_enabled {
            options.token_meter_enabled = value;
        }
        if let Some(value) = patch.prompt_enhancement_enabled {
            options.prompt_enhancement_enabled = value;
        }
        if let Some(value) = patch.generation_mode {
            if !["manual", "auto"].contains(&value.as_str()) {
                bail!("生成模式无效");
            }
            options.generation_mode = value;
        }
        if let Some(value) = patch.protocol {
            if ![
                "responses",
                "chat_completions",
                "anthropic_messages",
                "auto",
            ]
            .contains(&value.as_str())
            {
                bail!("API 协议无效");
            }
            options.protocol = value;
        }
        if let Some(value) = patch.api_key_env {
            let value = value.trim();
            if !value.is_empty()
                && (!value.chars().all(|c| c.is_ascii_alphanumeric() || c == '_')
                    || value.starts_with(|c: char| c.is_ascii_digit()))
            {
                bail!("密钥环境变量名无效");
            }
            options.api_key_env = value.to_owned();
        }
        if let Some(mut value) = patch.quick_prompts {
            if value.len() > 8 {
                bail!("常用提示词最多 8 个");
            }
            for item in &mut value {
                item.label = item.label.trim().to_owned();
                item.prompt = item.prompt.trim().to_owned();
                if item.label.chars().count() > 20
                    || item.prompt.is_empty()
                    || item.prompt.chars().count() > 4000
                {
                    bail!("常用语内容需要 1–4000 字，短名称选填且不超过 20 字");
                }
            }
            options.quick_prompts = value;
        }
        if let Some(value) = patch.max_items {
            if !(1..=6).contains(&value) {
                bail!("建议数量应为 1–6");
            }
            options.max_items = value;
        }
        if let Some(value) = patch.max_input_chars {
            if value != 0 && !(500..=32000).contains(&value) {
                bail!("请选择完整最近一次聊天，或将输入字符上限设为 500–32000");
            }
            options.max_input_chars = value;
        }
        if let Some(value) = patch.max_output_tokens {
            if !(128..=16000).contains(&value) {
                bail!("输出 token 上限应为 128–16000");
            }
            options.max_output_tokens = value;
        }
        if let Some(value) = patch.timeout_ms {
            if !(1000..=300000).contains(&value) {
                bail!("超时应为 1–300 秒");
            }
            options.timeout_ms = value;
        }
        if let Some(value) = patch.direction_source {
            options.direction_source = value;
        }
        if let Some(value) = patch.direction_library {
            options.direction_library = value;
        }
        if let Some(value) = patch.selected_directions {
            options.selected_directions = value;
        }
        if let Some(value) = patch.jev {
            options.jev = value;
        }
        if let Some(value) = patch.jev_consent {
            options.jev.consent = value;
        }
        crate::directions::validate(&mut options.direction_library, &options.selected_directions)?;
        options.jev.validate()?;
        let old_jev_key = self.paths.load_named_key("jevApiKey")?;
        let jev_key = if patch.clear_jev_api_key {
            None
        } else {
            patch
                .jev_api_key
                .filter(|key| !key.trim().is_empty())
                .or(old_jev_key.clone())
        };
        if jev_key
            .as_ref()
            .is_some_and(|key| key.len() > 8192 || key.contains(['\r', '\n']))
        {
            bail!("Jev 密钥格式无效");
        }
        let old_key = self.paths.load_key()?;
        let key = if patch.clear_api_key {
            None
        } else {
            patch
                .api_key
                .filter(|key| !key.trim().is_empty())
                .or(old_key.clone())
        };
        if key
            .as_ref()
            .is_some_and(|key| key.len() > 8192 || key.contains(['\r', '\n']))
        {
            bail!("API 密钥格式无效");
        }
        self.paths.save_keys(key.as_deref(), jev_key.as_deref())?;
        if let Err(error) = self.paths.save(&next) {
            self.paths
                .save_keys(old_key.as_deref(), old_jev_key.as_deref())?;
            return Err(error);
        }
        if config.stepwise.chat_archive_enabled != next.stepwise.chat_archive_enabled {
            self.chat_archive_access
                .lock()
                .unwrap()
                .set_enabled(next.stepwise.chat_archive_enabled);
        }
        let model = Model::load(&next).with_key(key).with_jev_key(jev_key);
        {
            let mut current = self.model.write().await;
            if !current.same_service_config(&model) {
                self.model_requests
                    .invalidate(crate::model_requests::Scope::Shared);
            }
            if current.options.prompt_enhancement_enabled
                != model.options.prompt_enhancement_enabled
            {
                self.model_requests
                    .invalidate(crate::model_requests::Scope::Prompt);
            }
            if !current.same_generation_config(&model) {
                self.model_requests
                    .invalidate(crate::model_requests::Scope::Stepwise);
                self.generation_revision
                    .fetch_add(1, std::sync::atomic::Ordering::SeqCst);
            }
            *current = model.clone();
        }
        if !model.options.grokbot_auto_sync {
            crate::features::pause_bot_sync().await;
        }
        *config = next;
        self.settings_revision
            .fetch_add(1, std::sync::atomic::Ordering::SeqCst);
        self.views.send_modify(|view| {
            view.model = model.info();
            view.configuration_revision = self
                .settings_revision
                .load(std::sync::atomic::Ordering::SeqCst);
        });
        drop(config);
        let mut settings = self.settings().await;
        self.sync_desktop_settings(&settings).await;
        for (id, enabled) in toggles {
            if let Some(enabled) = enabled
                && let Err(error) = self.set_feature_enabled(id, enabled).await
            {
                settings["presentationError"] =
                    json!(format!("功能开关已保存，窗口更新失败：{error}"));
            }
        }
        Ok(settings)
    }

    pub async fn test_settings(&self) -> Result<Value> {
        let guard = self.model.read().await;
        let model = guard.clone().with_lease(
            self.model_requests
                .lease(crate::model_requests::Scope::Shared),
        );
        drop(guard);
        let response = self.until_shutdown(model.complete_json(
            "Return the JSON object {\"ok\":true}.",
            "This is a connection test. Return only the requested JSON object.",
            &json!({"type":"object","properties":{"ok":{"type":"boolean"}},"required":["ok"],"additionalProperties":false}),
        )).await?;
        let value: Value = serde_json::from_str(&response)?;
        anyhow::ensure!(value["ok"] == true, "模型未返回有效的连接测试结果");
        Ok(json!({"ok":true,"status":"ok","generationAttempted":true,"items":[]}))
    }

    pub async fn list_models(&self) -> Result<Value> {
        let model = self.model.read().await.clone().with_lease(
            self.model_requests
                .lease(crate::model_requests::Scope::Shared),
        );
        let models = if model.provider == "codex" {
            self.until_shutdown(model.run_request(self.codex_model_catalog()))
                .await?
        } else {
            self.until_shutdown(model.run_request(model.list_models()))
                .await?
        };
        Ok(json!({"models":models}))
    }
}
