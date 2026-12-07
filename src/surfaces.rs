// [INPUT]: Presentation preferences, native window leases and existing host appearance.
// [OUTPUT]: Independent per-surface themes, persisted edge tab order/selection, current feature fonts, optional host window bounds and one shared edge/notch container.
// [POS]: Presentation only; owns no task, model or outline business state.
// [PROTOCOL]: Keep src/AGENTS.md in sync.
use crate::{
    config::{Paths, write_private},
    state::App,
};
use anyhow::{Context, Result, ensure};
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use std::{
    collections::BTreeMap,
    process::{Child, Command, Stdio},
};

pub const PLACEMENTS: [&str; 4] = ["sidebar", "overlay", "desktop", "edge"];

pub(crate) fn validate_backup(value: &Value) -> Result<()> {
    serde_json::from_value::<Preferences>(value.clone())?.validate()
}
#[derive(Clone, Debug, Serialize, Deserialize, PartialEq)]
#[serde(default, rename_all = "camelCase", deny_unknown_fields)]
pub struct Theme {
    pub theme: String,
    pub liquid_variant: String,
}
impl Default for Theme {
    fn default() -> Self {
        Self {
            theme: "matte".into(),
            liquid_variant: "regular".into(),
        }
    }
}
impl Theme {
    fn black() -> Self {
        Self {
            theme: "black".into(),
            ..Self::default()
        }
    }

    // 旧配置按当时的默认值判断是否有自定义，不能用普通模式的显示值判断。
    fn legacy_default(placement: &str) -> Self {
        match placement {
            "sidebar" => Self {
                theme: "native-glass".into(),
                liquid_variant: "clear".into(),
            },
            "edge" => Self::black(),
            _ => Self::default(),
        }
    }
}

pub(crate) fn has_custom_materials(paths: &Paths) -> bool {
    let Some(prefs) = std::fs::read(paths.root.join("surfaces.json"))
        .ok()
        .and_then(|bytes| serde_json::from_slice::<Preferences>(&bytes).ok())
        .filter(|prefs| prefs.validate().is_ok())
    else {
        return false;
    };
    PLACEMENTS.into_iter().any(|placement| {
        let theme = &prefs.themes[placement];
        theme != &Theme::legacy_default(placement)
            && !(matches!(placement, "overlay" | "desktop")
                && theme.theme == "frosted"
                && theme.liquid_variant == "regular")
    })
}
#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(default, rename_all = "camelCase", deny_unknown_fields)]
pub struct Edge {
    pub edge: String,
    pub screen: String,
    pub position: f64,
    pub keep_open: bool,
}
impl Default for Edge {
    fn default() -> Self {
        Self {
            edge: "right".into(),
            screen: String::new(),
            position: 0.5,
            keep_open: false,
        }
    }
}
#[derive(Clone, Debug, Default, PartialEq, Serialize, Deserialize)]
#[serde(default, rename_all = "camelCase", deny_unknown_fields)]
pub struct EdgeTabs {
    pub order: Vec<String>,
    pub selected: String,
}
impl EdgeTabs {
    fn validate(&self) -> Result<()> {
        let mut seen = std::collections::BTreeSet::new();
        ensure!(
            self.order
                .iter()
                .all(|id| crate::features::IDS.contains(&id.as_str()) && seen.insert(id)),
            "贴边标签顺序无效"
        );
        ensure!(
            self.selected.is_empty() || crate::features::IDS.contains(&self.selected.as_str()),
            "贴边标签无效"
        );
        Ok(())
    }
}
#[derive(Clone, Serialize, Deserialize)]
#[serde(default, rename_all = "camelCase", deny_unknown_fields)]
pub struct Preferences {
    pub themes: BTreeMap<String, Theme>,
    pub edge: Edge,
    pub edge_tabs: EdgeTabs,
}
impl Default for Preferences {
    fn default() -> Self {
        Self {
            themes: PLACEMENTS
                .into_iter()
                .map(|p| {
                    (
                        p.into(),
                        Theme {
                            theme: if p == "edge" { "black" } else { "matte" }.into(),
                            ..Default::default()
                        },
                    )
                })
                .collect(),
            edge: Edge::default(),
            edge_tabs: EdgeTabs::default(),
        }
    }
}
impl Preferences {
    fn validate(&self) -> Result<()> {
        self.edge_tabs.validate()?;
        ensure!(
            self.themes.len() == 4 && PLACEMENTS.iter().all(|p| self.themes.contains_key(*p)),
            "呈现形式无效"
        );
        for theme in self.themes.values() {
            ensure!(
                ["black", "matte", "frosted", "native-glass"].contains(&theme.theme.as_str())
                    && ["regular", "clear"].contains(&theme.liquid_variant.as_str()),
                "主题无效"
            );
        }
        ensure!(
            ["left", "right", "top"].contains(&self.edge.edge.as_str())
                && (0.0..=1.0).contains(&self.edge.position)
                && self.edge.screen.len() <= 256,
            "贴边位置无效"
        );
        Ok(())
    }
}
pub struct Surfaces {
    pub(crate) headless_fixture: bool,
    pub preferences: Preferences,
    pub revision: u64,
    child: Option<Child>,
    lease: String,
    reveal: u64,
    error: Option<String>,
    last_start: Option<std::time::Instant>,
}
impl Surfaces {
    pub fn load(paths: &Paths) -> Self {
        let file = paths.root.join("surfaces.json");
        let loaded = std::fs::read(&file);
        let mut error = None;
        let preferences = match loaded {
            Ok(bytes) => serde_json::from_slice::<Preferences>(&bytes)
                .and_then(|p| {
                    p.validate().map_err(serde::de::Error::custom)?;
                    Ok(p)
                })
                .unwrap_or_else(|e| {
                    error = Some(format!("呈现设置损坏，已停止写入：{e}"));
                    Preferences::default()
                }),
            Err(e) if e.kind() == std::io::ErrorKind::NotFound => {
                let mut p = Preferences::default();
                let previous = crate::panel::Preferences::read(paths);
                for placement in ["overlay", "desktop"] {
                    p.themes.insert(
                        placement.into(),
                        Theme {
                            theme: previous.ui.material.clone(),
                            liquid_variant: previous.ui.liquid_variant.clone(),
                        },
                    );
                }
                p.themes
                    .insert("sidebar".into(), Theme::legacy_default("sidebar"));
                // Import visual preferences once; the old model file remains untouched.
                if let Ok(bytes) = std::fs::read(paths.root.join("model-control.json"))
                    && let Ok(old) = serde_json::from_slice::<Value>(&bytes)
                {
                    let mut edge = serde_json::to_value(&p.edge).unwrap();
                    for key in ["edge", "screen", "position", "keepOpen"] {
                        if let Some(value) = old.get(key) {
                            edge[key] = value.clone();
                        }
                    }
                    if let Ok(value) = serde_json::from_value(edge) {
                        p.edge = value;
                    }
                    let mut theme = serde_json::to_value(p.themes.get("edge").unwrap()).unwrap();
                    for key in ["theme", "liquidVariant"] {
                        if let Some(value) = old.get(key) {
                            theme[key] = value.clone();
                        }
                    }
                    if let Ok(value) = serde_json::from_value(theme) {
                        p.themes.insert("edge".into(), value);
                    }
                    if p.validate().is_err() {
                        p = Preferences::default();
                    }
                }
                if let Err(e) = write_private(&file, &serde_json::to_vec_pretty(&p).unwrap()) {
                    error = Some(e.to_string());
                }
                p
            }
            Err(e) => {
                error = Some(e.to_string());
                Preferences::default()
            }
        };
        Self {
            headless_fixture: false,
            preferences,
            revision: 1,
            child: None,
            lease: String::new(),
            reveal: 0,
            error,
            last_start: None,
        }
    }
    fn state(&self, advanced: bool) -> Value {
        json!({"revision":self.revision,"preferences":self.preferences,"effectiveThemes":self.themes(advanced),"error":self.error})
    }
    pub fn theme(&self, placement: &str) -> Theme {
        self.preferences
            .themes
            .get(placement)
            .cloned()
            .unwrap_or_default()
    }
    fn effective_theme(&self, placement: &str, advanced: bool) -> Theme {
        if advanced {
            self.theme(placement)
        } else {
            Theme::black()
        }
    }
    pub(crate) fn themes(&self, advanced: bool) -> BTreeMap<String, Theme> {
        PLACEMENTS
            .into_iter()
            .map(|p| (p.into(), self.effective_theme(p, advanced)))
            .collect()
    }
    pub fn stop(&mut self) {
        self.lease.clear();
        self.last_start = None;
        if let Some(mut child) = self.child.take() {
            let _ = child.kill();
            let _ = child.wait();
        }
    }
    pub fn open(&mut self, paths: &Paths, reveal: bool) -> Result<()> {
        if !self.headless_fixture
            && self
                .child
                .as_mut()
                .is_none_or(|c| !matches!(c.try_wait(), Ok(None)))
        {
            if !reveal
                && self
                    .last_start
                    .is_some_and(|at| at.elapsed() < std::time::Duration::from_secs(30))
            {
                return Ok(());
            }
            self.last_start = Some(std::time::Instant::now());
            let lease = uuid::Uuid::new_v4().to_string();
            let child = Command::new(std::env::current_exe()?)
                .arg("--data-dir")
                .arg(&paths.root)
                .args(["edge-window", "--lease", &lease])
                .stdin(Stdio::null())
                .stdout(Stdio::null())
                .stderr(Stdio::null())
                .spawn()?;
            self.child = Some(child);
            self.lease = lease;
        }
        if reveal {
            self.reveal += 1;
        }
        Ok(())
    }
}
impl App {
    pub async fn save_edge_tabs(&self, input: Value) -> Result<Value> {
        let next: EdgeTabs = serde_json::from_value(input["tabs"].clone())?;
        let expected: EdgeTabs = serde_json::from_value(input["expected"].clone())?;
        next.validate()?;
        let mut s = self.surfaces.lock().await;
        ensure!(s.error.is_none(), "{}", s.error.as_deref().unwrap_or(""));
        ensure!(
            s.preferences.edge_tabs == expected,
            "贴边标签已在其他窗口更新，请重试"
        );
        let mut preferences = s.preferences.clone();
        preferences.edge_tabs = next;
        write_private(
            &self.paths.root.join("surfaces.json"),
            &serde_json::to_vec_pretty(&preferences)?,
        )?;
        s.preferences = preferences;
        s.revision += 1;
        Ok(json!({"edgeTabs":s.preferences.edge_tabs,"edgeTabsRevision":s.revision}))
    }
    pub async fn surface_appearance(&self, placement: &str) -> Value {
        let view = self.view();
        let prefs = self.appearance().await;
        let advanced = prefs.advanced();
        let theme = self
            .surfaces
            .lock()
            .await
            .effective_theme(placement, advanced);
        let typography = prefs.effective_typography(placement);
        let ui = prefs.ui;
        json!({"language":prefs.language,"systemLanguage":crate::i18n::system_locale(),"theme":view.panel_theme,"fontSize":view.panel_font_base,"typography":view.panel_typography,"typographyPreferences":typography,"fontSizes":advanced.then_some(ui.font_sizes),"legacyFontSize":(advanced && ui.font_offset != 0.).then_some(view.panel_font_base + ui.font_offset),"colors":view.panel_colors,"surface":theme})
    }
    pub async fn surface_request(&self, input: Value) -> Result<Value> {
        let op = input["op"].as_str().unwrap_or("state");
        if op == "window" {
            let active = self.edge_features_active().await;
            let appearance = self.surface_appearance("edge").await;
            let follows_host = self.surfaces.lock().await.preferences.edge.screen == "codex";
            let host_bounds = if follows_host {
                if let Some(client) = self.desktop_client().await {
                    client.window_bounds().await.unwrap_or(Value::Null)
                } else {
                    Value::Null
                }
            } else {
                Value::Null
            };
            let s = self.surfaces.lock().await;
            let mut preferences = serde_json::to_value(&s.preferences.edge)?;
            preferences
                .as_object_mut()
                .unwrap()
                .extend(appearance["surface"].as_object().unwrap().clone());
            return Ok(
                json!({"scopeAllowed":true,"valid":active && !s.lease.is_empty() && input["lease"]==s.lease,"preferences":preferences,"hostBounds":host_bounds,"reveal":s.reveal,"pid":s.child.as_ref().map(|c|c.id()),"appearance":{"hostTheme":{"theme":appearance["theme"],"colors":appearance["colors"]},"fontOffset":appearance["fontSize"].as_f64().unwrap_or(13.)-13.}}),
            );
        }
        let advanced = self.appearance().await.advanced();
        let mut s = self.surfaces.lock().await;
        if op == "state" {
            return Ok(s.state(advanced));
        }
        ensure!(op == "save", "未知呈现设置操作");
        ensure!(s.error.is_none(), "{}", s.error.as_deref().unwrap_or(""));
        if input.get("lease").is_some() {
            ensure!(
                !s.lease.is_empty() && input["lease"] == s.lease,
                "贴边窗口已失效"
            );
        } else {
            ensure!(
                input["revision"].as_u64() == Some(s.revision),
                "呈现设置已更新，请刷新后再试"
            );
        }
        let mut next = s.preferences.clone();
        if let Some(placement) = input["placement"].as_str() {
            ensure!(PLACEMENTS.contains(&placement), "呈现形式无效");
            next.themes.insert(
                placement.into(),
                serde_json::from_value(input["theme"].clone())?,
            );
        }
        if let Some(patch) = input.get("edge") {
            let mut value = serde_json::to_value(&next.edge)?;
            value
                .as_object_mut()
                .unwrap()
                .extend(patch.as_object().context("位置设置无效")?.clone());
            next.edge = serde_json::from_value(value)?;
        }
        next.validate()?;
        write_private(
            &self.paths.root.join("surfaces.json"),
            &serde_json::to_vec_pretty(&next)?,
        )?;
        s.preferences = next;
        s.revision += 1;
        Ok(s.state(advanced))
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[tokio::test]
    async fn ordinary_defaults_leave_legacy_materials_and_fonts_available_in_advanced_mode() {
        let temp = tempfile::tempdir().unwrap();
        let paths = Paths::new(Some(temp.path().into())).unwrap();
        let app = App::new(paths.clone(), Default::default(), None, false);
        let before = app.surface_request(json!({"op":"state"})).await.unwrap();
        assert!(!app.appearance().await.advanced());
        let black = json!({"theme":"black","liquidVariant":"regular"});
        for placement in PLACEMENTS {
            assert_eq!(before["effectiveThemes"][placement], black, "{placement}");
        }
        assert_eq!(
            app.appearance().await.effective_lifecycle().material,
            "frosted"
        );

        let custom = app
            .surface_request(json!({"op":"save","revision":before["revision"],
                "placement":"desktop","theme":{"theme":"native-glass","liquidVariant":"clear"}}))
            .await
            .unwrap();
        let old = app
            .save_appearance(json!({"expectedRevision":app.appearance().await.revision,
            "startup":{"mode":"closed"},"lifecyclePreview":{"display":"menu"},
            "surfaceTypography":{"desktop":{"mode":"custom","customSize":22}}}))
            .await
            .unwrap();
        assert!(old.advanced());
        assert_eq!(
            app.surface_appearance("desktop").await["surface"]["theme"],
            "native-glass"
        );

        let ordinary = app
            .save_appearance(json!({"expectedRevision":old.revision,"settingsAdvanced":false}))
            .await
            .unwrap();
        assert_eq!(ordinary.startup, old.startup);
        assert_eq!(ordinary.lifecycle_preview, old.lifecycle_preview);
        assert_eq!(ordinary.surface_typography, old.surface_typography);
        assert_eq!(ordinary.effective_lifecycle().display, "popup");
        let state = app.surface_request(json!({"op":"state"})).await.unwrap();
        assert_eq!(
            state["preferences"]["themes"],
            custom["preferences"]["themes"]
        );
        assert_eq!(state["effectiveThemes"], before["effectiveThemes"]);
        assert_eq!(
            app.feature_state().await["appearance"]["themes"],
            state["effectiveThemes"]
        );
        for placement in PLACEMENTS {
            assert_eq!(
                app.surface_appearance(placement).await["surface"],
                black,
                "{placement}"
            );
        }
        assert_eq!(
            app.surface_appearance("desktop").await["typographyPreferences"]["mode"],
            "follow"
        );
        let restarted = App::new(paths, Default::default(), None, false);
        assert!(
            restarted.appearance().await.ui.open,
            "ordinary startup restores the saved open state"
        );
        assert_eq!(
            restarted.surface_appearance("desktop").await["surface"],
            black
        );
        restarted
            .save_appearance(json!({"expectedRevision":ordinary.revision,"settingsAdvanced":true}))
            .await
            .unwrap();
        assert_eq!(
            restarted.appearance().await.effective_lifecycle().display,
            "menu"
        );
        assert_eq!(
            restarted.surface_appearance("desktop").await["typographyPreferences"]["customSize"]
                .as_f64(),
            Some(22.)
        );
        assert_eq!(
            restarted.feature_state().await["appearance"]["themes"],
            custom["preferences"]["themes"]
        );
        assert_eq!(
            restarted.surface_appearance("desktop").await["surface"],
            custom["preferences"]["themes"]["desktop"]
        );
    }
    #[tokio::test]
    async fn edge_tabs_preserve_preferences_reject_conflicts_and_restore_on_restart() {
        let temp = tempfile::tempdir().unwrap();
        let paths = Paths::new(Some(temp.path().into())).unwrap();
        let app = App::new(paths.clone(), Default::default(), None, false);
        let before = app.surface_request(json!({"op":"state"})).await.unwrap();
        let empty = json!({"order":[],"selected":""});
        let tabs = json!({"order":["model","board"],"selected":"model"});
        let result = app
            .feature_request(json!({"op":"edge-tabs","tabs":tabs,"expected":empty}))
            .await
            .unwrap();
        assert_eq!(result["edgeTabs"], tabs);
        for bad in [
            json!({"order":["model","model"],"selected":"model"}),
            json!({"order":["unknown"],"selected":""}),
            json!({"order":[],"selected":"unknown"}),
        ] {
            assert!(
                app.save_edge_tabs(json!({"tabs":bad,"expected":tabs}))
                    .await
                    .is_err()
            );
        }
        assert!(
            app.save_edge_tabs(json!({"tabs":empty,"expected":empty}))
                .await
                .is_err()
        );
        let after = app.surface_request(json!({"op":"state"})).await.unwrap();
        assert_eq!(
            before["preferences"]["themes"],
            after["preferences"]["themes"]
        );
        assert_eq!(before["preferences"]["edge"], after["preferences"]["edge"]);
        app.surface_request(
            json!({"op":"save","revision":after["revision"],"edge":{"position":0.7}}),
        )
        .await
        .unwrap();
        assert_eq!(app.feature_state().await["edgeTabs"], tabs);
        let restored = Surfaces::load(&paths);
        assert_eq!(
            serde_json::to_value(restored.preferences.edge_tabs).unwrap(),
            tabs
        );
        assert_eq!(restored.preferences.edge.position, 0.7);
        // A pre-upgrade surfaces file loads without resetting its other preferences.
        let mut legacy = before["preferences"].clone();
        legacy.as_object_mut().unwrap().remove("edgeTabs");
        write_private(
            &paths.root.join("surfaces.json"),
            &serde_json::to_vec(&legacy).unwrap(),
        )
        .unwrap();
        let old = Surfaces::load(&paths);
        assert_eq!(old.preferences.edge_tabs, EdgeTabs::default());
        assert_eq!(
            serde_json::to_value(old.preferences.themes).unwrap(),
            before["preferences"]["themes"]
        );
    }

    #[tokio::test]
    async fn legacy_model_migrates_visual_fields_once_and_preserves_business() {
        let temp = tempfile::tempdir().unwrap();
        let paths = Paths::new(Some(temp.path().into())).unwrap();
        let legacy = json!({"enabled":true,"edge":"top","screen":"saved-screen","position":0.3,"theme":"frosted","pinned":["a"],"presets":[{"id":"p","name":"日常","selection":{"model":"a","reasoning":"high","speed":"standard"}}]});
        write_private(
            &paths.root.join("model-control.json"),
            &serde_json::to_vec(&legacy).unwrap(),
        )
        .unwrap();
        let app = App::new(paths.clone(), Default::default(), None, false);
        let state = app.surface_request(json!({"op":"state"})).await.unwrap();
        assert!(app.appearance().await.advanced());
        assert_eq!(state["preferences"]["edge"]["screen"], "saved-screen");
        assert_eq!(state["preferences"]["themes"]["edge"]["theme"], "frosted");
        let features = app.feature_state().await;
        assert_eq!(features["features"][0]["placement"], "edge");
        assert_eq!(features["features"][0]["open"], true);
        let model = app.model_control_state(false).await.unwrap();
        assert_eq!(model["preferences"]["presets"], legacy["presets"]);
        app.model_control_preferences(json!({"revision":1,"patch":{"pinned":["a","b"]}}))
            .await
            .unwrap();
        app.surface_request(json!({"op":"save","revision":1,"placement":"sidebar","theme":{"theme":"black","liquidVariant":"regular"}})).await.unwrap();
        assert!(
            app.surface_request(json!({"op":"save","revision":1,"edge":{"position":0.9}}))
                .await
                .is_err()
        );
        let cold = Surfaces::load(&paths);
        assert_eq!(cold.theme("edge").theme, "frosted");
        assert_eq!(cold.theme("sidebar").theme, "black");
        assert_eq!(cold.preferences.edge.position, 0.3);
        assert_eq!(
            crate::model_control::Control::load(&paths)
                .preferences
                .presets
                .len(),
            1
        );
    }
}
