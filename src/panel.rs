// [INPUT]: App、宿主投影、窗口租约与私有 panel 偏好（含下次启动显示/内外位置及独立启停预览选择、逐页预览显隐）。
// [OUTPUT]: 设置页详略偏好、macOS 15+ arm64 弹出能力与入口校验、Panel、独立胶囊/工作台尺寸、分窗口字体族/跟随/字号偏好及旧统一偏好兼容、兼容分功能字号及分呈现方式的排列/比例偏好、带分栏阅读位置与新建任务草稿接续的弹出/收回/受限命令（含常用提示词填入），以及保留原实例的开发唤起目标。
// [POS]: 后台系统浮窗管理层，按原生租约确认状态栏显隐，从准备租约起保护窗口快照，原生呈现后隐藏内嵌胶囊；临时坐标不持久化，收回偏好按版本校验并保存。
// [PROTOCOL]: 变更时更新此头部，然后检查 AGENTS.md。

use crate::window_process::WindowProcess;
use crate::{
    config::{Paths, write_private},
    state::App,
};
use anyhow::{Context, Result, bail, ensure};
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use std::{
    collections::{BTreeMap, BTreeSet},
    time::{Duration, Instant},
};

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(default, rename_all = "camelCase", deny_unknown_fields)]
pub struct WorkbenchLayout {
    pub group: String,
    pub active: String,
    pub mode: String,
    pub first: String,
    #[serde(deserialize_with = "deserialize_split_ratio")]
    pub vertical_ratio: f64,
    #[serde(deserialize_with = "deserialize_split_ratio")]
    pub horizontal_ratio: f64,
}
impl Default for WorkbenchLayout {
    fn default() -> Self {
        Self {
            group: "split".into(),
            active: "outline".into(),
            mode: "auto".into(),
            first: "outline".into(),
            vertical_ratio: 0.45,
            horizontal_ratio: 0.4,
        }
    }
}
impl WorkbenchLayout {
    fn valid(&self) -> bool {
        ["split", "tabs"].contains(&self.group.as_str())
            && ["outline", "next"].contains(&self.active.as_str())
            && ["auto", "vertical", "horizontal"].contains(&self.mode.as_str())
            && ["outline", "next"].contains(&self.first.as_str())
            && (0.2..=0.8).contains(&self.vertical_ratio)
            && (0.2..=0.8).contains(&self.horizontal_ratio)
    }
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(default, rename_all = "camelCase")]
pub struct Ui {
    pub open: bool,
    pub active_tab: String,
    pub width: f64,
    pub height: f64,
    pub layout_mode: String,
    pub feature: String,
    #[serde(deserialize_with = "deserialize_dock_width")]
    pub dock_width: f64,
    #[serde(deserialize_with = "deserialize_split_ratio")]
    pub split_ratio: f64,
    pub dock_layout: Option<WorkbenchLayout>,
    pub popout_layout: Option<WorkbenchLayout>,
    pub dock_open: bool,
    // Retained in stored preferences and the wire format for older versions.
    pub sidebar_new_chat: bool,
    pub sidebar_dots: bool,
    pub material: String,
    pub liquid_variant: String,
    pub font_offset: f64,
    pub font_sizes: BTreeMap<String, f64>,
    pub label_only: bool,
    pub prompt_click_mode: String,
    pub view_order: Vec<String>,
}
impl Default for Ui {
    fn default() -> Self {
        Self {
            open: true,
            active_tab: "next".into(),
            width: 404.,
            height: 420.,
            layout_mode: "capsule".into(),
            feature: "workbench".into(),
            dock_width: 340.,
            split_ratio: 0.45,
            dock_layout: None,
            popout_layout: None,
            dock_open: true,
            sidebar_new_chat: false,
            sidebar_dots: false,
            material: "frosted".into(),
            liquid_variant: "regular".into(),
            font_offset: 0.,
            font_sizes: BTreeMap::new(),
            label_only: false,
            prompt_click_mode: "fill".into(),
            view_order: vec!["next".into(), "outline".into()],
        }
    }
}
impl Ui {
    // Full-UI clients preserve legacy page preferences and missing feature fonts.
    fn preserve_web_preferences(&mut self, previous: &Self) {
        self.sidebar_new_chat = previous.sidebar_new_chat;
        self.sidebar_dots = previous.sidebar_dots;
        if self.font_sizes.is_empty() {
            self.font_sizes = previous.font_sizes.clone();
        }
    }
    fn validate(&self) -> Result<()> {
        if !["next", "outline", "settings"].contains(&self.active_tab.as_str())
            || !["frosted", "matte", "native-glass"].contains(&self.material.as_str())
            || !["regular", "clear"].contains(&self.liquid_variant.as_str())
            || !["fill", "direct", "hybrid"].contains(&self.prompt_click_mode.as_str())
            || !self.width.is_finite()
            || self.width < 300.
            || !self.height.is_finite()
            || self.height < 340.
            || !["capsule", "workbench"].contains(&self.layout_mode.as_str())
            || !["workbench", "outline", "board"].contains(&self.feature.as_str())
            || !self.dock_width.is_finite()
            || self.dock_width < 240.
            || !(0.2..=0.8).contains(&self.split_ratio)
            || self
                .dock_layout
                .as_ref()
                .is_some_and(|layout| !layout.valid())
            || self
                .popout_layout
                .as_ref()
                .is_some_and(|layout| !layout.valid())
            || !(-14. ..=14.).contains(&self.font_offset)
            || self.font_sizes.iter().any(|(id, size)| {
                !crate::features::IDS.contains(&id.as_str()) || !(10. ..=24.).contains(size)
            })
            || self.view_order.len() != 2
            || !self.view_order.contains(&"next".into())
            || !self.view_order.contains(&"outline".into())
        {
            bail!("浮窗偏好无效");
        }
        Ok(())
    }
}

fn deserialize_dock_width<'de, D: serde::Deserializer<'de>>(
    deserializer: D,
) -> Result<f64, D::Error> {
    Ok(f64::deserialize(deserializer)?.max(240.))
}

fn deserialize_split_ratio<'de, D: serde::Deserializer<'de>>(
    deserializer: D,
) -> Result<f64, D::Error> {
    Ok(f64::deserialize(deserializer)?.clamp(0.2, 0.8))
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
pub struct Position {
    pub x: f64,
    pub y: f64,
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(default, rename_all = "camelCase")]
pub struct Preferences {
    #[serde(skip_serializing_if = "Option::is_none")]
    pub settings_advanced: Option<bool>,
    pub hidden_settings_previews: BTreeSet<String>,
    pub startup: StartupPreferences,
    pub lifecycle_preview: LifecyclePreviewPreferences,
    pub typography: TypographyPreferences,
    pub surface_typography: BTreeMap<String, TypographyPreferences>,
    pub revision: u64,
    pub web_revision: u64,
    pub detached: bool,
    pub return_open: Option<bool>,
    pub always_on_top: bool,
    pub settings_target: String,
    pub settings_theme: Option<String>,
    pub settings_style: Option<String>,
    pub settings_accent: SettingsAccent,
    pub language: String,
    pub launcher_action: String,
    pub launcher_double_action: String,
    pub launcher_context_action: String,
    pub position: Option<Position>,
    pub ui: Ui,
}
/// Shared display preferences for the native lifecycle notice and the settings preview.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(default, rename_all = "camelCase", deny_unknown_fields)]
pub struct LifecyclePreviewPreferences {
    pub display: String,
    pub material: String,
    pub progress: String,
    // Older settings pages expect these fields in responses. Always return the center.
    pub placement: String,
    pub position: Position,
    pub screen: Option<u32>,
}
impl Default for LifecyclePreviewPreferences {
    fn default() -> Self {
        Self {
            display: "popup".into(),
            material: "frosted".into(),
            progress: "energy".into(),
            placement: "host-center".into(),
            position: Position { x: 0.5, y: 0.5 },
            screen: None,
        }
    }
}
impl LifecyclePreviewPreferences {
    fn validate(&self) -> Result<()> {
        ensure!(
            ["popup", "menu", "hidden"].contains(&self.display.as_str())
                && ["auto", "glass", "frosted", "matte"].contains(&self.material.as_str())
                && ["line", "segments", "pixels", "energy"].contains(&self.progress.as_str()),
            "启停预览选项无效"
        );
        Ok(())
    }
}
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(default, rename_all = "camelCase", deny_unknown_fields)]
pub struct StartupPreferences {
    pub mode: String,
    pub location: String,
}
impl Default for StartupPreferences {
    fn default() -> Self {
        Self {
            mode: "restore".into(),
            location: "inside".into(),
        }
    }
}
impl StartupPreferences {
    fn validate(&self) -> Result<()> {
        ensure!(
            ["restore", "closed", "open"].contains(&self.mode.as_str())
                && ["inside", "outside"].contains(&self.location.as_str()),
            "启动显示选项无效"
        );
        Ok(())
    }
}
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(default, rename_all = "camelCase", deny_unknown_fields)]
pub struct SettingsAccent {
    pub source: String,
    pub color: String,
}
impl Default for SettingsAccent {
    fn default() -> Self {
        Self {
            source: "chatgpt".into(),
            color: "#ff5a00".into(),
        }
    }
}
impl SettingsAccent {
    fn validate(&self) -> Result<()> {
        ensure!(
            ["chatgpt", "palboo", "custom"].contains(&self.source.as_str())
                && self.color.len() == 7
                && self.color.starts_with('#')
                && self.color.as_bytes()[1..].iter().all(u8::is_ascii_hexdigit),
            "设置页强调色无效"
        );
        Ok(())
    }
}
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(default, rename_all = "camelCase", deny_unknown_fields)]
pub struct TypographyPreferences {
    // Keep the legacy shared object readable by older releases during App rollback.
    #[serde(skip_serializing_if = "String::is_empty")]
    pub font_family: String,
    pub mode: String,
    pub source: String,
    pub scale: f64,
    pub custom_size: f64,
}
impl Default for TypographyPreferences {
    fn default() -> Self {
        Self {
            font_family: String::new(),
            mode: "follow".into(),
            source: "body".into(),
            scale: 100.,
            custom_size: 16.,
        }
    }
}
impl TypographyPreferences {
    fn validate(&self) -> Result<()> {
        if !["follow", "custom"].contains(&self.mode.as_str())
            || !["body", "session", "composer"].contains(&self.source.as_str())
            || !(75. ..=150.).contains(&self.scale)
            || !(10. ..=32.).contains(&self.custom_size)
            || self.font_family.len() > 200
            || self
                .font_family
                .chars()
                .any(|c| c.is_control() || matches!(c, ';' | '{' | '}' | '<' | '>' | '\\'))
        {
            bail!("字体选项无效");
        }
        Ok(())
    }
}
impl Default for Preferences {
    fn default() -> Self {
        Self {
            settings_advanced: None,
            hidden_settings_previews: BTreeSet::new(),
            startup: StartupPreferences::default(),
            lifecycle_preview: LifecyclePreviewPreferences::default(),
            revision: 0,
            web_revision: 0,
            typography: TypographyPreferences::default(),
            surface_typography: BTreeMap::new(),
            detached: false,
            return_open: None,
            always_on_top: true,
            settings_target: "plugin".into(),
            settings_theme: None,
            settings_style: None,
            settings_accent: SettingsAccent::default(),
            language: "system".into(),
            launcher_action: "inside".into(),
            launcher_double_action: "toggle".into(),
            launcher_context_action: "settings".into(),
            position: None,
            ui: Ui::default(),
        }
    }
}
impl Preferences {
    pub(crate) fn advanced(&self) -> bool {
        self.settings_advanced.unwrap_or_else(|| {
            let default_ui = Ui::default();
            // Older versions persisted "auto" for the default startup notice.
            let legacy_notice = LifecyclePreviewPreferences {
                material: "auto".into(),
                ..Default::default()
            };
            self.startup != StartupPreferences::default()
                || (self.lifecycle_preview != LifecyclePreviewPreferences::default()
                    && self.lifecycle_preview != legacy_notice)
                || self.typography != TypographyPreferences::default()
                || self.surface_typography.iter().any(|(surface, prefs)| {
                    surface != "settings" && *prefs != TypographyPreferences::default()
                })
                || matches!(self.settings_theme.as_deref(), Some("light" | "dark"))
                || self.settings_style.as_deref() == Some("chatgpt")
                || self.ui.material != default_ui.material
                || self.ui.liquid_variant != default_ui.liquid_variant
                || self.ui.font_offset != 0.
                || !self.ui.font_sizes.is_empty()
        })
    }

    pub fn typography_for(&self, surface: &str) -> TypographyPreferences {
        self.surface_typography
            .get(surface)
            .cloned()
            .unwrap_or_else(|| {
                if surface == "settings" {
                    TypographyPreferences::default()
                } else {
                    self.typography.clone()
                }
            })
    }
    fn stored(paths: &Paths) -> Option<Value> {
        let bytes = std::fs::read(paths.root.join("panel.json")).ok()?;
        let mut value = serde_json::from_slice(&bytes).ok()?;
        normalize_backup(&mut value);
        Some(value)
    }

    pub(crate) fn legacy_material(paths: &Paths) -> Option<crate::surfaces::Theme> {
        let mut value = Self::stored(paths)?;
        // A language-only file has no legacy finish to migrate.
        value["ui"]["material"].as_str()?;
        let ui: Ui = serde_json::from_value(value["ui"].take()).ok()?;
        ui.validate().ok()?;
        Some(crate::surfaces::Theme {
            theme: ui.material,
            liquid_variant: ui.liquid_variant,
        })
    }

    pub fn read(paths: &Paths) -> Self {
        let mut prefs = Self::stored(paths)
            .and_then(|value| serde_json::from_value::<Self>(value).ok())
            .map(|mut prefs| {
                if prefs.startup.validate().is_err() {
                    prefs.startup = StartupPreferences::default();
                }
                if prefs.lifecycle_preview.validate().is_err() {
                    prefs.lifecycle_preview = LifecyclePreviewPreferences::default();
                }
                if prefs.detached {
                    prefs.ui.open = true;
                }
                prefs
            })
            .filter(|prefs| prefs.ui.validate().is_ok())
            .unwrap_or_default();
        if prefs.settings_advanced.is_none() && crate::surfaces::has_custom_materials(paths) {
            prefs.settings_advanced = Some(true);
        }
        prefs
    }
    fn save(&self, paths: &Paths) -> Result<()> {
        write_private(
            &paths.root.join("panel.json"),
            &serde_json::to_vec_pretty(self)?,
        )
    }
}

pub(crate) const POPOUT_REQUIREMENT: &str = "桌面浮窗仅支持 macOS 15 及以上的 Apple Silicon 设备";

fn discard_legacy_notice_position(value: &mut Value) {
    if let Some(notice) = value.as_object_mut() {
        for key in ["placement", "position", "screen"] {
            notice.remove(key);
        }
    }
}

pub(crate) fn normalize_backup(value: &mut Value) {
    if let Some(notice) = value.get_mut("lifecyclePreview") {
        discard_legacy_notice_position(notice);
    }
    if (value["ui"]["material"] == "native-glass" && value["ui"]["glassStyle"] == "regular")
        || value["ui"]["material"]
            .as_str()
            .is_some_and(|v| ["clear", "liquid", "crystal", "liquid2"].contains(&v))
    {
        value["ui"]["material"] = json!("frosted");
    }
    if let Some(fonts) = value
        .get_mut("ui")
        .and_then(|ui| ui.get_mut("fontSizes"))
        .and_then(Value::as_object_mut)
    {
        fonts.remove(crate::features::RETIRED_TASK_PROGRESS);
    }
    if let Some(previews) = value
        .get_mut("hiddenSettingsPreviews")
        .and_then(Value::as_array_mut)
    {
        previews.retain(|item| item.as_str() != Some(crate::features::RETIRED_TASK_PROGRESS));
    }
}

pub(crate) fn validate_backup(value: &Value) -> Result<()> {
    let prefs: Preferences = serde_json::from_value(value.clone())?;
    prefs.ui.validate()?;
    prefs.startup.validate()?;
    prefs.lifecycle_preview.validate()?;
    prefs.typography.validate()?;
    for typography in prefs.surface_typography.values() {
        typography.validate()?;
    }
    Ok(())
}

fn platform_supports_popout(os: &str, arch: &str, major: isize) -> bool {
    os == "macos" && arch == "aarch64" && major >= 15
}

pub(crate) fn popout_supported() -> bool {
    static SUPPORTED: std::sync::OnceLock<bool> = std::sync::OnceLock::new();
    *SUPPORTED.get_or_init(|| {
        let major = objc2_foundation::NSProcessInfo::processInfo()
            .operatingSystemVersion()
            .majorVersion;
        platform_supports_popout(std::env::consts::OS, std::env::consts::ARCH, major)
    })
}

pub(crate) fn require_popout(supported: bool) -> Result<()> {
    if !supported {
        bail!(POPOUT_REQUIREMENT);
    }
    Ok(())
}

pub struct Panel {
    pub popout_supported: bool,
    pub prefs: Preferences,
    pub lease: String,
    pub ready: bool,
    pub presented: bool,
    docking: bool,
    child: Option<WindowProcess>,
    pub(crate) display: crate::features::workbench::Display,
    restore_attempted: bool,
    heartbeat: Instant,
    test_window: bool,
}
impl Panel {
    pub fn load(paths: &Paths, allow_fixture: bool) -> Self {
        Self {
            popout_supported: popout_supported(),
            prefs: Preferences::read(paths),
            lease: String::new(),
            ready: false,
            presented: false,
            docking: false,
            child: None,
            display: Default::default(),
            restore_attempted: false,
            heartbeat: Instant::now(),
            test_window: allow_fixture && crate::brand::env_os("PALBOO_PANEL_TEST").is_some(),
        }
    }
    // The legacy window protocol still has its own integration fixture.
    pub(crate) fn legacy_workbench_fixture(&self) -> bool {
        self.test_window && crate::brand::env("PALBOO_PANEL_TEST").as_deref() == Ok("legacy")
    }
    pub(crate) fn owns_legacy_window(&self) -> bool {
        self.prefs.detached || !self.lease.is_empty()
    }
    pub(crate) fn window_pid(&self) -> Option<u32> {
        self.child
            .as_ref()
            .filter(|_| !self.lease.is_empty())
            .map(WindowProcess::id)
    }
    pub(crate) fn presented_window_pid(&self) -> Option<u32> {
        self.window_pid()
            .filter(|_| self.presented && !self.docking)
    }
    fn validate_lease(&self, lease: &str) -> Result<()> {
        if self.lease.is_empty() || lease != self.lease {
            bail!("浮窗已关闭或被新窗口替代");
        }
        Ok(())
    }
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Input {
    #[serde(default)]
    pub expand: bool,
    pub lease: String,
    pub expected_revision: Option<u64>,
    pub ui: Option<Ui>,
    pub always_on_top: Option<bool>,
    pub position: Option<Position>,
    pub presentation: Option<ReadingState>,
    #[serde(default)]
    pub command: Value,
    pub request: Option<crate::requests::Request>,
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct TaskView {
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub editor: Option<Value>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub quick_add: Option<Value>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub grid_left: Option<f64>,
    pub search: String,
    pub tab: String,
    pub stage: String,
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ReadingState {
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub task_view: Option<TaskView>,
    pub view_token: String,
    pub content_token: String,
    pub active_tab: String,
    pub scroll_top: f64,
    pub prompt_preview_index: usize,
    pub prompt_scroll_top: f64,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub panes: Option<ReadingPanes>,
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct ReadingPanes {
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub outline: Option<PaneReadingState>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub next: Option<PaneReadingState>,
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PaneReadingState {
    pub content_token: String,
    pub scroll_top: f64,
}

impl ReadingState {
    fn validate(&self) -> Result<()> {
        if let Some(view) = &self.task_view
            && (view
                .editor
                .as_ref()
                .is_some_and(|v| v.to_string().len() > 128 * 1024)
                || view
                    .quick_add
                    .as_ref()
                    .is_some_and(|v| v.to_string().len() > 8192)
                || view.grid_left.is_some_and(|x| !x.is_finite() || x < 0.)
                || view.search.len() > 4000
                || !["board", "archive", "attention"].contains(&view.tab.as_str())
                || view.stage.is_empty()
                || view.stage.len() > 64
                || !view
                    .stage
                    .bytes()
                    .all(|c| c.is_ascii_alphanumeric() || c == b'-'))
        {
            bail!("任务视图状态无效");
        }
        if self.view_token.len() > 128
            || self.content_token.len() > 128
            || !["next", "outline", "settings"].contains(&self.active_tab.as_str())
            || !self.scroll_top.is_finite()
            || !(0. ..=1_000_000.).contains(&self.scroll_top)
            || self.prompt_preview_index > 24
            || !self.prompt_scroll_top.is_finite()
            || !(0. ..=1_000_000.).contains(&self.prompt_scroll_top)
        {
            bail!("阅读位置无效");
        }
        if let Some(panes) = &self.panes {
            for pane in [&panes.outline, &panes.next].into_iter().flatten() {
                if pane.content_token.len() > 128
                    || !pane.scroll_top.is_finite()
                    || !(0. ..=1_000_000.).contains(&pane.scroll_top)
                {
                    bail!("阅读位置无效");
                }
            }
        }
        Ok(())
    }
}

impl App {
    pub async fn reveal_panel(&self) -> Result<Option<u32>> {
        let panel = self.panel.lock().await;
        if panel.prefs.detached || panel.ready {
            let pid = panel
                .child
                .as_ref()
                .map(|child| child.id())
                .context("开发浮窗正在准备，请稍后重试")?;
            if !panel.presented || panel.docking {
                bail!("开发浮窗正在切换，请稍后重试");
            }
            // The foreground launcher yields activation to this process using AppKit.
            return Ok(Some(pid));
        }
        drop(panel);
        let client = self.desktop_client().await.context("开发宿主尚未连接")?;
        client.request("Page.bringToFront", json!({})).await?;
        let visible = client.evaluate(r#"(() => {
            const panel = window.__companionFloatingPanel;
            if (!panel?.state.runtimeActive) return false;
            if (panel.state.layoutMode === 'workbench') {
                if (!panel.state.dockOpen || ['closed', 'space'].includes(panel.state.dockStatus)) panel.setWorkbench(true);
            } else panel.setOpen(true);
            panel.blinkHandoff();
            return true;
        })()"#.into()).await?;
        if visible != true {
            bail!("开发工作台尚未加载或功能已关闭");
        }
        Ok(None)
    }

    pub async fn detach_panel(&self, ui: Option<Ui>) -> Result<()> {
        let _operation = self.feature_operation.lock().await;
        if self.main_features_managed().await {
            bail!("请在独立功能标题旁选择桌面窗口");
        }
        let activate = ui.is_some();
        let mut panel = self.panel.lock().await;
        require_popout(panel.popout_supported)?;
        if panel.ready
            || !panel.lease.is_empty() && panel.heartbeat.elapsed() < Duration::from_secs(12)
        {
            return Ok(());
        }
        if let Some(mut ui) = ui {
            ui.preserve_web_preferences(&panel.prefs.ui);
            ui.validate()?;
            panel.prefs.return_open = Some(ui.open);
            panel.prefs.ui = ui;
        }
        panel.prefs.ui.open = true;
        if let Some(child) = panel.child.as_mut() {
            let _ = child.kill();
        }
        panel.child = None;
        panel.display = Default::default();
        panel.ready = false;
        panel.presented = false;
        panel.docking = false;
        panel.restore_attempted = true;
        panel.lease = uuid::Uuid::new_v4().simple().to_string();
        panel.heartbeat = Instant::now();
        if !panel.test_window {
            let log = std::fs::OpenOptions::new()
                .create(true)
                .append(true)
                .open(self.paths.root.join("panel.log"))?;
            let mut arguments = vec![
                "--data-dir".into(),
                self.paths.root.as_os_str().to_owned(),
                "panel-window".into(),
                "--lease".into(),
                panel.lease.clone().into(),
            ];
            if activate {
                arguments.push("--activate".into());
            }
            let child =
                crate::window_process::spawn(&arguments, log.into()).context("无法启动桌面浮窗")?;
            panel.child = Some(child);
        }
        // 网页 ready 只表示内容可用；原生窗口已呈现并确认 presented 后才隐藏宿主。
        Ok(())
    }

    pub async fn open_panel(&self) -> Result<Value> {
        require_popout(self.panel.lock().await.popout_supported)?;
        let ui = if let Some(client) = self.desktop_client().await {
            client
                .evaluate("window.__companionFloatingPanel?.panelPreferences() ?? null".into())
                .await
                .ok()
                .and_then(|value| serde_json::from_value(value).ok())
        } else {
            None
        };
        self.detach_panel(ui).await?;
        Ok(json!({"ok":true,"lease":self.panel.lock().await.lease}))
    }

    pub async fn panel_snapshot(&self, input: &Input) -> Result<Value> {
        let (prefs, ready, presented) = {
            let mut panel = self.panel.lock().await;
            panel.validate_lease(&input.lease)?;
            panel.heartbeat = Instant::now();
            (panel.prefs.clone(), panel.ready, panel.presented)
        };
        let snapshot = if let Some(client) = self.desktop_client().await {
            client
                .evaluate("window.__companionFloatingPanel?.exportPanelState() ?? null".into())
                .await
                .unwrap_or(Value::Null)
        } else {
            Value::Null
        };
        Ok(
            json!({"preferences":prefs,"systemLanguage":crate::i18n::system_locale(),"ready":ready,"presented":presented,"snapshot":snapshot,
            "scopeAllowed":true,
            "connection":self.view().connection.status}),
        )
    }

    pub async fn ready_panel(&self, input: &Input) -> Result<Value> {
        {
            let mut panel = self.panel.lock().await;
            panel.validate_lease(&input.lease)?;
            panel.prefs.detached = true;
            panel.prefs.save(&self.paths)?;
            panel.ready = true;
            panel.heartbeat = Instant::now();
        }
        self.panel_anchor(input).await
    }

    pub async fn panel_anchor(&self, input: &Input) -> Result<Value> {
        self.panel.lock().await.validate_lease(&input.lease)?;
        let anchor = if let Some(client) = self.desktop_client().await {
            client
                .evaluate("window.__companionFloatingPanel?.panelWindowAnchor() ?? null".into())
                .await
                .unwrap_or(Value::Null)
        } else {
            Value::Null
        };
        Ok(json!({"ok":true,"anchor":anchor}))
    }

    pub async fn presented_panel(&self, input: &Input) -> Result<Value> {
        {
            let mut panel = self.panel.lock().await;
            panel.validate_lease(&input.lease)?;
            if !panel.ready || panel.docking {
                bail!("浮窗尚未就绪或正在收回");
            }
            panel.presented = true;
            panel.heartbeat = Instant::now();
        }
        self.sync_panel_host(None).await?;
        Ok(json!({"ok":true}))
    }

    pub async fn dock_panel(&self, input: &Input) -> Result<Value> {
        if let Some(presentation) = &input.presentation {
            presentation.validate()?;
        }
        let needs_host = {
            let mut panel = self.panel.lock().await;
            panel.validate_lease(&input.lease)?;
            if panel.docking {
                bail!("窗口正在收回");
            }
            if input.ui.is_some() && input.expected_revision != Some(panel.prefs.revision) {
                bail!("外观已在其他窗口更新，请重试");
            }
            if let Some(ui) = &input.ui {
                ui.validate()?;
                if panel.prefs.ui != *ui {
                    let mut next = panel.prefs.clone();
                    next.ui = ui.clone();
                    next.ui.preserve_web_preferences(&panel.prefs.ui);
                    next.ui.open = true;
                    next.revision += 1;
                    next.save(&self.paths)?;
                    panel.prefs = next;
                }
            }
            if input.expand {
                panel.prefs.return_open = Some(true);
            }
            panel.docking = true;
            panel.ready
        };
        let restored = self.sync_panel_host(input.presentation.as_ref()).await;
        let mut panel = self.panel.lock().await;
        panel.validate_lease(&input.lease)?;
        panel.docking = false;
        if needs_host {
            restored.context("内嵌面板尚未恢复，浮窗保持打开，请重试")?;
        }
        let mut prefs = panel.prefs.clone();
        prefs.detached = false;
        prefs.revision += 1;
        prefs.ui.open = prefs.return_open.unwrap_or(true);
        prefs.save(&self.paths)?;
        panel.prefs = prefs;
        panel.ready = false;
        panel.presented = false;
        panel.lease.clear();
        panel.display = Default::default();
        Ok(json!({"ok":true}))
    }

    pub async fn save_panel_preferences(&self, input: &Input) -> Result<Value> {
        let mut panel = self.panel.lock().await;
        panel.validate_lease(&input.lease)?;
        if input
            .expected_revision
            .is_some_and(|revision| revision != panel.prefs.revision)
        {
            bail!("外观已在其他窗口更新，请重试");
        }
        let mut next = panel.prefs.clone();
        if let Some(ui) = &input.ui {
            ui.validate()?;
            next.ui = ui.clone();
            next.ui.preserve_web_preferences(&panel.prefs.ui);
        }
        if let Some(pinned) = input.always_on_top {
            next.always_on_top = pinned;
        }
        if let Some(position) = &input.position {
            if !position.x.is_finite() || !position.y.is_finite() {
                bail!("窗口位置无效");
            }
            next.position = Some(position.clone());
        }
        if next.detached {
            next.ui.open = true;
        }
        if next != panel.prefs {
            next.revision = panel.prefs.revision + 1;
            next.save(&self.paths)?;
            panel.prefs = next;
        }
        Ok(json!({"ok":true,"revision":panel.prefs.revision}))
    }

    pub async fn panel_command(&self, input: &Input) -> Result<Value> {
        {
            let panel = self.panel.lock().await;
            panel.validate_lease(&input.lease)?;
            if !panel.ready {
                bail!("浮窗尚未就绪");
            }
        }
        self.execute_panel_command(&input.command).await
    }

    pub(crate) async fn execute_panel_command(&self, command: &Value) -> Result<Value> {
        let client = self.desktop_client().await.context("Codex 连接已断开")?;
        let result = client.evaluate(format!(
            "window.__companionFloatingPanel?.panelCommand({command}) ?? {{ok:false,message:'Codex 胶囊正在重载'}}"
        )).await?;
        if result["ok"] == true
            && ["fill", "quick-fill", "outline-jump", "outline-anchor"]
                .contains(&command["kind"].as_str().unwrap_or_default())
        {
            let _ = client.request("Page.bringToFront", json!({})).await;
        }
        Ok(result)
    }

    pub async fn panel_request(self: &std::sync::Arc<Self>, input: &Input) -> Result<Value> {
        self.panel.lock().await.validate_lease(&input.lease)?;
        let request = input.request.as_ref().context("缺少设置请求")?;
        crate::requests::dispatch(self, None, request).await
    }

    pub async fn supervise_panel(&self) {
        let restore = {
            let mut panel = self.panel.lock().await;
            let exited = panel
                .child
                .as_mut()
                .is_some_and(|child| child.try_wait().ok().flatten().is_some());
            let expired =
                !panel.lease.is_empty() && panel.heartbeat.elapsed() > Duration::from_secs(12);
            if exited || expired {
                if let Some(mut child) = panel.child.take() {
                    let _ = child.kill();
                }
                panel.ready = false;
                panel.presented = false;
                panel.docking = false;
                panel.lease.clear();
                panel.display = Default::default();
            }
            panel.popout_supported && panel.prefs.detached && !panel.restore_attempted
        };
        if restore && let Err(error) = self.detach_panel(None).await {
            tracing::warn!("桌面浮窗恢复失败：{error}");
        }
    }

    pub async fn appearance(&self) -> Preferences {
        self.panel.lock().await.prefs.clone()
    }

    // A page toggle is independent of window geometry and pending appearance edits.
    pub async fn save_settings_preview(&self, page: String, expanded: bool) -> Result<()> {
        ensure!(
            matches!(
                page.as_str(),
                "overview"
                    | "outline"
                    | "prompts"
                    | "prompt-enhancement"
                    | "next"
                    | "board"
                    | "model-control"
                    | "terminology"
                    | "sites"
                    | "bots"
                    | "agent-delegation"
                    | "codex-update-plan"
                    | "cross-agent-memory"
                    | "chat-archive"
                    | "git-history"
                    | "lifecycle"
            ),
            "无效的预览页面"
        );
        let mut panel = self.panel.lock().await;
        let mut next = panel.prefs.clone();
        let changed = if expanded {
            next.hidden_settings_previews.remove(&page)
        } else {
            next.hidden_settings_previews.insert(page)
        };
        if changed {
            next.save(&self.paths)?;
            panel.prefs = next;
        }
        Ok(())
    }

    pub async fn save_appearance(&self, input: Value) -> Result<Preferences> {
        let mut panel = self.panel.lock().await;
        if input["expectedRevision"].as_u64() != Some(panel.prefs.revision) {
            bail!("外观已在其他窗口更新，请重试");
        }
        let mut next = panel.prefs.clone();
        if let Some(value) = input.get("settingsAdvanced") {
            next.settings_advanced = Some(value.as_bool().context("高级设置选项无效")?);
        }
        if let Some(mut value) = input.get("lifecyclePreview").cloned() {
            discard_legacy_notice_position(&mut value);
            next.lifecycle_preview = serde_json::from_value(value)?;
            next.lifecycle_preview.validate()?;
        }
        if let Some(value) = input.get("startup") {
            next.startup = serde_json::from_value(value.clone())?;
            next.startup.validate()?;
            if next.startup.mode == "open" && next.startup.location == "outside" {
                require_popout(panel.popout_supported)?;
            }
        }
        if let Some(patch) = input.get("ui") {
            let mut ui = serde_json::to_value(&next.ui)?;
            for (key, value) in patch.as_object().context("外观参数无效")? {
                if ui.get(key).is_none() {
                    bail!("未知外观选项");
                }
                ui[key] = value.clone();
            }
            // Legacy ratio clients still update only the dock's vertical ratio.
            if patch.get("splitRatio").is_some()
                && patch.get("dockLayout").is_none()
                && ui["dockLayout"].is_object()
            {
                ui["dockLayout"]["verticalRatio"] = ui["splitRatio"].clone();
            }
            next.ui = serde_json::from_value(ui)?;
            if patch["dockLayout"].is_object() {
                next.ui.split_ratio = next.ui.dock_layout.as_ref().unwrap().vertical_ratio;
            }
            next.ui.validate()?;
        }
        if let Some(value) = input.get("typography") {
            next.typography = serde_json::from_value(value.clone())?;
            next.typography.validate()?;
        }
        if let Some(patch) = input.get("surfaceTypography") {
            for (surface, value) in patch.as_object().context("窗口字体选项无效")? {
                ensure!(
                    ["settings", "sidebar", "overlay", "desktop", "edge"]
                        .contains(&surface.as_str()),
                    "未知字体窗口"
                );
                let typography: TypographyPreferences = serde_json::from_value(value.clone())?;
                typography.validate()?;
                next.surface_typography.insert(surface.clone(), typography);
            }
        }
        for (key, destination) in [
            ("launcherAction", &mut next.launcher_action),
            ("launcherDoubleAction", &mut next.launcher_double_action),
            ("launcherContextAction", &mut next.launcher_context_action),
        ] {
            if let Some(value) = input.get(key) {
                let action = value.as_str().context("入口动作无效")?;
                ensure!(
                    ["inside", "outside", "settings"].contains(&action)
                        || (key != "launcherAction" && action == "toggle"),
                    "入口动作无效"
                );
                *destination = action.into();
            }
        }
        if let Some(value) = input.get("language") {
            let language = value.as_str().context("界面语言无效")?;
            if !["system", "zh-CN", "en"].contains(&language) {
                bail!("界面语言无效");
            }
            next.language = language.into();
        }
        if let Some(value) = input.get("settingsTheme") {
            let theme = value.as_str().context("设置页主题无效")?;
            if !["codex", "light", "dark"].contains(&theme) {
                bail!("设置页主题无效");
            }
            next.settings_theme = Some(theme.into());
        }
        if let Some(value) = input.get("settingsStyle") {
            let style = value.as_str().context("设置页外观来源无效")?;
            if !["chatgpt", "palboo"].contains(&style) {
                bail!("设置页外观来源无效");
            }
            next.settings_style = Some(style.into());
        }
        if let Some(value) = input.get("settingsAccent") {
            next.settings_accent = serde_json::from_value(value.clone())?;
            next.settings_accent.validate()?;
            next.settings_accent.color.make_ascii_lowercase();
        }
        if let Some(value) = input.get("settingsTarget") {
            let target = value.as_str().context("设置打开方式无效")?;
            if !["plugin", "web"].contains(&target) {
                bail!("设置打开方式无效");
            }
            next.settings_target = target.into();
        }
        if let Some(value) = input.get("alwaysOnTop") {
            next.always_on_top = value.as_bool().context("置顶参数无效")?;
        }
        if let Some(value) = input.get("position") {
            let position: Position = serde_json::from_value(value.clone())?;
            if !position.x.is_finite()
                || !position.y.is_finite()
                || position.x.abs() > 100000.
                || position.y.abs() > 100000.
            {
                bail!("窗口位置无效");
            }
            next.position = Some(position);
        }
        if next.detached {
            next.ui.open = true;
        }
        let dock_changed = next.ui.dock_layout != panel.prefs.ui.dock_layout;
        let desktop_changed = next.ui.popout_layout != panel.prefs.ui.popout_layout;
        if next != panel.prefs {
            next.revision += 1;
            next.web_revision += 1;
            next.save(&self.paths)?;
            panel.prefs = next;
        }
        let saved = panel.prefs.clone();
        crate::i18n::set_language(&saved.language);
        drop(panel);
        if dock_changed || desktop_changed {
            self.reset_feature_layouts(dock_changed, desktop_changed)
                .await?;
        }
        Ok(saved)
    }

    pub async fn close_panel(&self) -> Result<Value> {
        self.return_panel(false).await
    }

    pub async fn return_panel(&self, expand: bool) -> Result<Value> {
        let lease = self.panel.lock().await.lease.clone();
        if lease.is_empty() {
            let mut panel = self.panel.lock().await;
            panel.prefs.detached = false;
            panel.prefs.save(&self.paths)?;
            return Ok(json!({"ok":true}));
        }
        self.dock_panel(&Input {
            expand,
            lease,
            expected_revision: None,
            ui: None,
            always_on_top: None,
            position: None,
            presentation: None,
            command: Value::Null,
            request: None,
        })
        .await
    }

    pub(crate) async fn observe_panel_ui(&self, revision: u64, ui: Value) -> Result<()> {
        let mut panel = self.panel.lock().await;
        if !panel.lease.is_empty()
            || panel.ready
            || panel.prefs.detached
            || panel.prefs.revision != revision
        {
            return Ok(());
        }
        let mut ui: Ui = serde_json::from_value(ui)?;
        ui.preserve_web_preferences(&panel.prefs.ui);
        ui.validate()?;
        if panel.prefs.ui != ui {
            let mut next = panel.prefs.clone();
            next.ui = ui;
            next.revision += 1;
            next.save(&self.paths)?;
            panel.prefs = next;
        }
        Ok(())
    }

    pub(crate) async fn panel_host_state(&self) -> (bool, Value, u64, u64) {
        let panel = self.panel.lock().await;
        let mut ui = panel.prefs.ui.clone();
        if panel.prefs.detached || panel.ready || !panel.lease.is_empty() {
            ui.open = panel.prefs.return_open.unwrap_or(true);
        }
        (
            panel.presented && !panel.docking,
            json!(ui),
            panel.prefs.revision,
            panel.prefs.web_revision,
        )
    }

    async fn sync_panel_host(&self, presentation: Option<&ReadingState>) -> Result<()> {
        let (hidden, ui, _, _) = self.panel_host_state().await;
        let client = self.desktop_client().await.context("Codex 连接已断开")?;
        let restored = client.evaluate(format!(
            "(async()=>{{const p=window.__companionFloatingPanel; if (!p?.state.runtimeActive || !p.state.root?.isConnected) return false; await p.setDetached({}, {}, {}); return p.state.root?.isConnected && p.state.detached === {};}})()",
            hidden, json!(ui), json!(presentation), hidden
        )).await?;
        anyhow::ensure!(restored == true, "Codex 面板未确认显示状态");
        Ok(())
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn panel_input(lease: String) -> Input {
        Input {
            expand: false,
            lease,
            expected_revision: None,
            ui: None,
            always_on_top: None,
            position: None,
            presentation: None,
            command: Value::Null,
            request: None,
        }
    }

    async fn isolated_window() -> (tempfile::TempDir, std::sync::Arc<App>) {
        let dir = tempfile::tempdir().unwrap();
        let paths = Paths::new(Some(dir.path().into())).unwrap();
        let app = App::new(paths, crate::config::Config::default(), None, true);
        {
            let mut panel = app.panel.lock().await;
            panel.popout_supported = true;
            panel.test_window = true;
        }
        (dir, app)
    }

    #[tokio::test]
    async fn offline_panel_acknowledgements_preserve_visibility_lease_and_geometry() {
        // Each prefix is reached through the real commands. No native child or CDP peer is needed.
        for phase in ["closed", "preparing", "ready", "presented"] {
            for event in ["open", "ready", "presented", "dock"] {
                for stale in [false, true] {
                    if stale && event == "open" {
                        continue; // open takes no lease
                    }
                    let (_dir, app) = isolated_window().await;
                    if phase != "closed" {
                        app.detach_panel(Some(Ui::default())).await.unwrap();
                    }
                    let lease = app.panel.lock().await.lease.clone();
                    let mut input = panel_input(lease.clone());
                    let ready = matches!(phase, "ready" | "presented");
                    if ready {
                        app.ready_panel(&input).await.unwrap();
                    }
                    if phase == "presented" {
                        assert!(app.presented_panel(&input).await.is_err()); // offline peer
                    }
                    let before = app.appearance().await;
                    if phase != "closed" {
                        let mut late = before.ui.clone();
                        late.open = false;
                        late.width += 40.;
                        app.observe_panel_ui(before.revision, json!(late))
                            .await
                            .unwrap();
                        assert_eq!(app.appearance().await, before);
                    }
                    if stale {
                        input.lease = "retired-owner".into();
                    }
                    input.presentation = Some(ReadingState {
                        task_view: None,
                        view_token: "view".into(),
                        content_token: "content".into(),
                        active_tab: "outline".into(),
                        scroll_top: 240.,
                        prompt_preview_index: 0,
                        prompt_scroll_top: 12.,
                        panes: None,
                    });
                    let valid = !stale && phase != "closed";
                    let exit = valid && event == "dock" && !ready;
                    let ok = match event {
                        "open" => app.detach_panel(Some(Ui::default())).await.is_ok(),
                        "ready" => app.ready_panel(&input).await.is_ok(),
                        "presented" => app.presented_panel(&input).await.is_ok(),
                        "dock" => app.dock_panel(&input).await.is_ok(),
                        _ => unreachable!(),
                    };
                    let context = (phase, event, stale);
                    assert_eq!(
                        ok,
                        event == "open" || valid && event == "ready" || exit,
                        "{context:?}"
                    );
                    let hidden = phase == "presented" || valid && ready && event == "presented";
                    assert_eq!(app.panel_host_state().await.0, hidden, "{context:?}");
                    let panel = app.panel.lock().await;
                    assert_eq!(
                        panel.ready,
                        ready || valid && event == "ready",
                        "{context:?}"
                    );
                    assert_eq!(panel.presented, hidden, "{context:?}");
                    assert_eq!(panel.prefs.detached, panel.ready, "{context:?}");
                    assert!(!panel.docking, "{context:?}");
                    if phase == "closed" && event == "open" {
                        assert!(!panel.lease.is_empty());
                    } else if exit {
                        assert!(panel.lease.is_empty());
                        assert_eq!(Preferences::read(&app.paths), panel.prefs);
                    } else {
                        assert_eq!(panel.lease, lease, "{context:?}");
                    }
                    if stale || ready && event == "dock" {
                        assert_eq!(panel.prefs, before, "{context:?}");
                    }
                }
            }
        }
    }

    #[tokio::test]
    async fn stale_dock_cannot_overwrite_new_sidebar_preferences() {
        let (_dir, app) = isolated_window().await;
        app.detach_panel(Some(Ui::default())).await.unwrap();
        let lease = app.panel.lock().await.lease.clone();
        let mut input = panel_input(lease);
        app.ready_panel(&input).await.unwrap();
        let _ = app.presented_panel(&input).await;
        let old = app.appearance().await;
        let saved = app
            .save_appearance(json!({
                "expectedRevision":old.revision, "ui":{"layoutMode":"workbench"}
            }))
            .await
            .unwrap();
        input.ui = Some(old.ui);
        for revision in [None, Some(old.revision)] {
            input.expected_revision = revision;
            assert!(
                app.dock_panel(&input)
                    .await
                    .unwrap_err()
                    .to_string()
                    .contains("其他窗口更新")
            );
            assert_eq!(app.appearance().await, saved);
            let panel = app.panel.lock().await;
            assert!(panel.ready && panel.presented && !panel.docking);
            assert_eq!(panel.lease, input.lease);
        }
        input.expected_revision = Some(saved.revision);
        let mut ui = saved.ui.clone();
        ui.width += 20.;
        input.ui = Some(ui.clone());
        assert!(
            app.dock_panel(&input)
                .await
                .unwrap_err()
                .to_string()
                .contains("内嵌面板尚未恢复")
        );
        let actual = app.appearance().await;
        assert_eq!(actual.ui, ui);
        assert_eq!(actual.revision, saved.revision + 1);
        assert!(actual.detached);
        assert_eq!(Preferences::read(&app.paths), actual);
    }

    #[test]
    fn popout_requires_macos_15_and_apple_silicon() {
        for (os, arch, major, expected) in [
            ("macos", "aarch64", 13, false),
            ("macos", "aarch64", 14, false),
            ("macos", "aarch64", 15, true),
            ("macos", "aarch64", 27, true),
            ("macos", "x86_64", 15, false),
            ("windows", "aarch64", 15, false),
            ("linux", "aarch64", 27, false),
        ] {
            let supported = platform_supports_popout(os, arch, major);
            assert_eq!(supported, expected, "{os} {arch} {major}");
            assert_eq!(require_popout(supported).is_ok(), expected);
        }
    }

    #[tokio::test]
    async fn unsupported_popout_rejects_requests_and_skips_saved_restore() {
        let dir = tempfile::tempdir().unwrap();
        let paths = Paths::new(Some(dir.path().into())).unwrap();
        let prefs = Preferences {
            detached: true,
            ..Default::default()
        };
        prefs.save(&paths).unwrap();
        let app = App::new(paths, crate::config::Config::default(), None, true);
        app.panel.lock().await.popout_supported = false;
        assert_eq!(app.settings().await["popoutSupported"], false);
        assert_eq!(
            app.open_panel().await.unwrap_err().to_string(),
            POPOUT_REQUIREMENT
        );
        assert!(app.detach_panel(Some(Ui::default())).await.is_err());
        for _ in 0..2 {
            app.supervise_panel().await;
        }
        let panel = app.panel.lock().await;
        assert!(!panel.ready && !panel.restore_attempted);
        assert!(panel.lease.is_empty() && panel.child.is_none());
        assert_eq!(Preferences::read(&app.paths), prefs);
    }

    #[test]
    fn workbench_defaults_and_clamps_preserve_capsule_geometry() {
        let dir = tempfile::tempdir().unwrap();
        let paths = Paths::new(Some(dir.path().into())).unwrap();
        std::fs::write(
            paths.root.join("panel.json"),
            json!({"ui":{"width":510,"height":600,"material":"matte"}}).to_string(),
        )
        .unwrap();
        let legacy = Preferences::read(&paths);
        assert_eq!(legacy.ui.layout_mode, "capsule");
        assert_eq!(legacy.ui.dock_width, 340.);
        assert_eq!(legacy.ui.split_ratio, 0.45);
        assert!(legacy.ui.dock_open);
        assert!(!legacy.ui.sidebar_new_chat && !legacy.ui.sidebar_dots);
        assert_eq!((legacy.ui.width, legacy.ui.height), (510., 600.));
        assert_eq!(legacy.ui.material, "matte");
        for (width, ratio, expected_width, expected_ratio) in [
            (10., -1., 240., 0.2),
            (900., 2., 900., 0.8),
            (380., 0.6, 380., 0.6),
        ] {
            let ui: Ui = serde_json::from_value(json!({
                "layoutMode":"workbench", "dockWidth":width, "splitRatio":ratio,
                "dockOpen":false, "width":510, "height":600, "launcher":"rail"
            }))
            .unwrap();
            assert!(ui.validate().is_ok());
            assert_eq!(
                (ui.dock_width, ui.split_ratio),
                (expected_width, expected_ratio)
            );
            let prefs = Preferences {
                ui,
                ..Default::default()
            };
            prefs.save(&paths).unwrap();
            assert_eq!(Preferences::read(&paths), prefs);
            assert_eq!((prefs.ui.width, prefs.ui.height), (510., 600.));
            assert!(!prefs.ui.dock_open);
        }
        let invalid: Ui = serde_json::from_value(json!({"layoutMode":"unknown"})).unwrap();
        assert!(invalid.validate().is_err());
        for patch in [
            json!({"dockWidth":"340"}),
            json!({"splitRatio":null}),
            json!({"dockOpen":1}),
            json!({"sidebarNewChat":"true"}),
            json!({"sidebarDots":null}),
        ] {
            assert!(serde_json::from_value::<Ui>(patch).is_err());
        }
    }

    #[tokio::test]
    async fn sidebar_page_switches_are_opt_in_and_preserved_by_host_updates() {
        let dir = tempfile::tempdir().unwrap();
        let paths = Paths::new(Some(dir.path().into())).unwrap();
        let app = App::new(paths, crate::config::Config::default(), None, true);
        let before = app.appearance().await;
        assert!(!before.ui.sidebar_new_chat && !before.ui.sidebar_dots);
        let new_chat = app
            .save_appearance(json!({"expectedRevision":before.revision,
            "ui":{"sidebarNewChat":true}}))
            .await
            .unwrap();
        assert!(new_chat.ui.sidebar_new_chat && !new_chat.ui.sidebar_dots);
        assert!(
            app.save_appearance(json!({"expectedRevision":before.revision,
            "ui":{"sidebarDots":true}}))
                .await
                .is_err()
        );
        let both = app
            .save_appearance(json!({"expectedRevision":new_chat.revision,
            "ui":{"sidebarDots":true}}))
            .await
            .unwrap();
        app.observe_panel_ui(both.revision, json!(Ui::default()))
            .await
            .unwrap();
        let observed = app.appearance().await;
        assert!(observed.ui.sidebar_new_chat && observed.ui.sidebar_dots);
        let dots_only = app
            .save_appearance(json!({"expectedRevision":observed.revision,
            "ui":{"sidebarNewChat":false}}))
            .await
            .unwrap();
        assert!(!dots_only.ui.sidebar_new_chat && dots_only.ui.sidebar_dots);
        assert_eq!(dots_only.ui.dock_open, before.ui.dock_open);
        assert_eq!(Preferences::read(&app.paths), dots_only);
    }

    #[tokio::test]
    async fn workbench_patches_are_independent_and_preserve_feature_settings() {
        let dir = tempfile::tempdir().unwrap();
        let paths = Paths::new(Some(dir.path().into())).unwrap();
        let app = App::new(paths, crate::config::Config::default(), None, true);
        let settings = app.settings().await;
        let before = app.appearance().await;
        let changed = app
            .save_appearance(json!({"expectedRevision":before.revision,
                "ui":{"layoutMode":"workbench","dockWidth":900,"splitRatio":-1,"dockOpen":false}
            }))
            .await
            .unwrap();
        assert_eq!((changed.ui.dock_width, changed.ui.split_ratio), (900., 0.2));
        assert_eq!(
            (changed.ui.width, changed.ui.height),
            (before.ui.width, before.ui.height)
        );
        assert_eq!(changed.ui.material, before.ui.material);
        let resized = app
            .save_appearance(json!({"expectedRevision":changed.revision,
                "ui":{"width":510,"height":600}
            }))
            .await
            .unwrap();
        assert_eq!((resized.ui.dock_width, resized.ui.split_ratio), (900., 0.2));
        assert_eq!(resized.ui.layout_mode, "workbench");
        assert!(!resized.ui.dock_open);
        assert_eq!(app.settings().await, settings);
        assert_eq!(Preferences::read(&app.paths), resized);
        assert!(
            app.save_appearance(json!({"expectedRevision":resized.revision,
                "ui":{"layoutMode":"unknown"}
            }))
            .await
            .is_err()
        );
        assert_eq!(app.appearance().await, resized);
    }

    #[tokio::test]
    async fn settings_style_preserves_business_preferences_and_rejects_stale_changes() {
        let dir = tempfile::tempdir().unwrap();
        let paths = Paths::new(Some(dir.path().into())).unwrap();
        let app = App::new(paths, crate::config::Config::default(), None, true);
        let initial = app.appearance().await;
        let settings = app.settings().await;
        assert_eq!(initial.settings_style, None);
        let saved = app
            .save_appearance(json!({"expectedRevision":initial.revision,
            "settingsStyle":"palboo","settingsTheme":"dark"}))
            .await
            .unwrap();
        assert_eq!(saved.settings_style.as_deref(), Some("palboo"));
        assert_eq!(saved.ui, initial.ui);
        assert_eq!(saved.typography, initial.typography);
        assert_eq!(Preferences::read(&app.paths), saved);
        assert_eq!(app.settings().await, settings);
        assert!(
            app.save_appearance(json!({"expectedRevision":initial.revision,
            "settingsStyle":"chatgpt"}))
                .await
                .is_err()
        );
        assert!(
            app.save_appearance(json!({"expectedRevision":saved.revision,
            "settingsStyle":"invalid"}))
                .await
                .is_err()
        );
        assert_eq!(app.appearance().await, saved);
    }

    #[tokio::test]
    async fn settings_accent_is_independent_validated_and_persistent() {
        let dir = tempfile::tempdir().unwrap();
        let paths = Paths::new(Some(dir.path().into())).unwrap();
        let app = App::new(paths, crate::config::Config::default(), None, true);
        let initial = app.appearance().await;
        let settings = app.settings().await;
        assert_eq!(initial.settings_accent.source, "chatgpt");
        let saved = app
            .save_appearance(json!({"expectedRevision":initial.revision,
            "settingsAccent":{"source":"custom","color":"#ABCDEF"}}))
            .await
            .unwrap();
        assert_eq!(saved.settings_accent.color, "#abcdef");
        assert_eq!(saved.ui, initial.ui);
        assert_eq!(saved.typography, initial.typography);
        assert_eq!(saved.surface_typography, initial.surface_typography);
        assert_eq!(saved.settings_style, initial.settings_style);
        assert_eq!(app.settings().await, settings);
        assert_eq!(Preferences::read(&app.paths), saved);
        for accent in [
            json!({"source":"invalid","color":"#123456"}),
            json!({"source":"custom","color":"red"}),
            json!({"source":"custom","color":"#GGGGGG"}),
            json!({"source":"custom","color":"#123456","extra":true}),
        ] {
            assert!(
                app.save_appearance(json!({"expectedRevision":saved.revision,
                "settingsAccent":accent}))
                    .await
                    .is_err()
            );
        }
        assert!(
            app.save_appearance(json!({"expectedRevision":initial.revision,
            "settingsAccent":{"source":"palboo","color":"#abcdef"}}))
                .await
                .is_err()
        );
        assert_eq!(app.appearance().await, saved);
        let following = app
            .save_appearance(json!({"expectedRevision":saved.revision,
            "settingsAccent":{"source":"chatgpt","color":"#abcdef"}}))
            .await
            .unwrap();
        assert_eq!(following.settings_accent.color, "#abcdef");
        let mut legacy = serde_json::to_value(&saved).unwrap();
        legacy.as_object_mut().unwrap().remove("settingsAccent");
        assert_eq!(
            serde_json::from_value::<Preferences>(legacy)
                .unwrap()
                .settings_accent,
            SettingsAccent::default()
        );
    }

    #[tokio::test]
    async fn interface_language_persists_without_changing_layout_or_model_settings() {
        let dir = tempfile::tempdir().unwrap();
        let paths = Paths::new(Some(dir.path().into())).unwrap();
        let app = App::new(paths, crate::config::Config::default(), None, true);
        let initial = app.appearance().await;
        let settings = app.settings().await;
        assert_eq!(initial.language, "system");
        let saved = app
            .save_appearance(json!({"expectedRevision":initial.revision,"language":"en"}))
            .await
            .unwrap();
        assert_eq!(saved.language, "en");
        assert_eq!(saved.ui, initial.ui);
        assert_eq!(Preferences::read(&app.paths).language, "en");
        assert_eq!(app.settings().await, settings);
        assert!(
            app.save_appearance(json!({"expectedRevision":initial.revision,"language":"zh-CN"}))
                .await
                .is_err()
        );
        assert!(
            app.save_appearance(json!({"expectedRevision":saved.revision,"language":"invalid"}))
                .await
                .is_err()
        );
        assert_eq!(app.appearance().await, saved);
    }

    #[tokio::test]
    async fn workbench_layouts_persist_independently_and_reject_invalid_updates() {
        let dir = tempfile::tempdir().unwrap();
        let paths = Paths::new(Some(dir.path().into())).unwrap();
        std::fs::write(
            paths.root.join("panel.json"),
            json!({"ui":{
                "splitRatio":0.6,"width":510,"height":600,"material":"matte","fontOffset":2
            }})
            .to_string(),
        )
        .unwrap();
        let app = App::new(paths, crate::config::Config::default(), None, true);
        let initial = app.appearance().await;
        assert!(initial.ui.dock_layout.is_none());
        assert!(initial.ui.popout_layout.is_none());
        assert_eq!(initial.ui.split_ratio, 0.6);
        let settings = app.settings().await;
        let dock =
            json!({"mode":"vertical","first":"next","verticalRatio":0.55,"horizontalRatio":0.6});
        let popout = json!({"group":"tabs","active":"next","mode":"horizontal","first":"outline","verticalRatio":0.65,"horizontalRatio":0.4});
        let saved = app
            .save_appearance(json!({"expectedRevision":initial.revision,
            "ui":{"dockLayout":dock,"popoutLayout":popout}}))
            .await
            .unwrap();
        assert_eq!(saved.ui.split_ratio, 0.55);
        assert_eq!(saved.ui.dock_layout.as_ref().unwrap().group, "split");
        assert_eq!(saved.ui.popout_layout.as_ref().unwrap().group, "tabs");
        assert_eq!(saved.ui.popout_layout.as_ref().unwrap().active, "next");
        assert_eq!(saved.ui.material, "matte");
        assert_eq!(
            (saved.ui.width, saved.ui.height, saved.ui.font_offset),
            (510., 600., 2.)
        );
        assert_eq!(Preferences::read(&app.paths), saved);
        let changed = app
            .save_appearance(json!({"expectedRevision":saved.revision,
            "ui":{"splitRatio":0.7}}))
            .await
            .unwrap();
        assert_eq!(changed.ui.dock_layout.as_ref().unwrap().vertical_ratio, 0.7);
        assert_eq!(changed.ui.popout_layout, saved.ui.popout_layout);
        assert_eq!(app.settings().await, settings);
        for invalid in [
            json!({"mode":"diagonal"}),
            json!({"group":"floating"}),
            json!({"active":"unknown"}),
            json!({"first":"unknown"}),
            json!({"verticalRatio":"0.5"}),
            json!({"horizontalRatio":null}),
            json!({"unexpected":true}),
        ] {
            assert!(
                app.save_appearance(json!({"expectedRevision":changed.revision,
                "ui":{"popoutLayout":invalid}}))
                    .await
                    .is_err()
            );
            assert_eq!(app.appearance().await, changed);
        }
    }

    #[test]
    fn reading_panes_are_optional_and_validate_each_content_identity() {
        let legacy = json!({"viewToken":"view","contentToken":"content","activeTab":"outline",
            "scrollTop":240.,"promptPreviewIndex":2,"promptScrollTop":12.});
        let old: ReadingState = serde_json::from_value(legacy.clone()).unwrap();
        assert!(old.validate().is_ok());
        assert_eq!(json!(old), legacy);
        let mut value = legacy;
        value["taskView"] = json!({"search":"task","tab":"board","stage":"group-custom",
            "quickAdd":{"column":"group-custom","title":"未保存任务"},"gridLeft":240.});
        value["panes"] = json!({
            "outline":{"contentToken":"outline-content","scrollTop":320.},
            "next":{"contentToken":"prompt-content","scrollTop":120.}
        });
        let valid: ReadingState = serde_json::from_value(value.clone()).unwrap();
        assert!(valid.validate().is_ok());
        assert_eq!(json!(valid), value);
        for key in ["outline", "next"] {
            for invalid in [
                json!({"contentToken":"x".repeat(129),"scrollTop":0}),
                json!({"contentToken":"ok","scrollTop":-1}),
                json!({"contentToken":"ok","scrollTop":1_000_001}),
            ] {
                let mut bad = value.clone();
                bad["panes"][key] = invalid;
                assert!(
                    serde_json::from_value::<ReadingState>(bad)
                        .unwrap()
                        .validate()
                        .is_err()
                );
            }
        }
        let mut nonfinite = valid.clone();
        nonfinite
            .panes
            .as_mut()
            .unwrap()
            .next
            .as_mut()
            .unwrap()
            .scroll_top = f64::NAN;
        assert!(nonfinite.validate().is_err());
        value["panes"] = json!({"outline":{"contentToken":"x".repeat(128),"scrollTop":1_000_000}});
        assert!(
            serde_json::from_value::<ReadingState>(value.clone())
                .unwrap()
                .validate()
                .is_ok()
        );
        value["panes"] = json!({"settings":{"contentToken":"unknown","scrollTop":0}});
        assert!(serde_json::from_value::<ReadingState>(value).is_err());
    }

    #[test]
    fn liquid_variants_validate_and_default_for_existing_preferences() {
        let old: Ui = serde_json::from_value(json!({"material":"native-glass"})).unwrap();
        assert_eq!(old.liquid_variant, "regular");
        let mut clear = old.clone();
        clear.liquid_variant = "clear".into();
        assert!(clear.validate().is_ok());
        assert_eq!(serde_json::from_value::<Ui>(json!(clear)).unwrap(), clear);
        clear.liquid_variant = "unknown".into();
        assert!(clear.validate().is_err());
    }

    #[tokio::test]
    async fn detached_preferences_reopen_and_ignore_host_collapse() {
        let dir = tempfile::tempdir().unwrap();
        let paths = Paths::new(Some(dir.path().into())).unwrap();
        let prefs = Preferences {
            detached: true,
            ui: Ui {
                open: false,
                width: 510.,
                ..Default::default()
            },
            return_open: Some(false),
            ..Default::default()
        };
        prefs.save(&paths).unwrap();
        let app = App::new(paths, crate::config::Config::default(), None, true);
        let before = app.appearance().await;
        assert!(before.ui.open);
        assert_eq!(before.ui.width, 510.);
        assert_eq!(before.return_open, Some(false));
        assert_eq!(app.panel_host_state().await.1["open"], false);
        app.observe_panel_ui(before.revision, json!(Ui::default()))
            .await
            .unwrap();
        assert_eq!(app.appearance().await, before);
        let changed = app
            .save_appearance(json!({"expectedRevision":before.revision,
            "ui":{"open":false,"liquidVariant":"clear"}}))
            .await
            .unwrap();
        assert!(changed.ui.open);
        assert_eq!(changed.ui.liquid_variant, "clear");
        assert_eq!(changed.return_open, Some(false));
        assert_eq!(Preferences::read(&app.paths).return_open, Some(false));
    }

    #[tokio::test]
    async fn explicit_surface_return_expands_but_gesture_preserves_compact_origin() {
        for expand in [false, true] {
            let dir = tempfile::tempdir().unwrap();
            let paths = Paths::new(Some(dir.path().into())).unwrap();
            let app = App::new(paths, crate::config::Config::default(), None, true);
            {
                let mut panel = app.panel.lock().await;
                panel.lease = "surface-test".into();
                panel.prefs.detached = true;
                panel.prefs.return_open = Some(false);
            }
            let mut input = panel_input("surface-test".into());
            input.expand = expand;
            input.expected_revision = Some(app.appearance().await.revision);
            let ui = Ui {
                layout_mode: "capsule".into(),
                ..Default::default()
            };
            input.ui = Some(ui);
            app.dock_panel(&input).await.unwrap();
            assert_eq!(app.appearance().await.ui.open, expand);
            assert_eq!(app.panel_host_state().await.1["open"], expand);
            assert_eq!(Preferences::read(&app.paths).ui.open, expand);
        }
    }

    #[test]
    fn window_pin_defaults_on_and_preserves_explicit_opt_out() {
        let dir = tempfile::tempdir().unwrap();
        let paths = Paths::new(Some(dir.path().into())).unwrap();
        assert!(Preferences::read(&paths).always_on_top);
        std::fs::write(paths.root.join("panel.json"), "{}").unwrap();
        assert!(Preferences::read(&paths).always_on_top);
        let mut prefs = Preferences::read(&paths);
        prefs.always_on_top = false;
        prefs.save(&paths).unwrap();
        assert!(!Preferences::read(&paths).always_on_top);
        prefs.always_on_top = true;
        prefs.save(&paths).unwrap();
        assert!(Preferences::read(&paths).always_on_top);
    }

    #[test]
    fn old_glass_styles_migrate_to_materials_without_losing_preferences() {
        let dir = tempfile::tempdir().unwrap();
        let paths = Paths::new(Some(dir.path().into())).unwrap();
        for (style, expected) in [("regular", "frosted"), ("clear", "native-glass")] {
            let value = json!({"detached":true,"alwaysOnTop":true,
                "ui":{"material":"native-glass","glassStyle":style,"width":510}});
            std::fs::write(paths.root.join("panel.json"), value.to_string()).unwrap();
            let prefs = Preferences::read(&paths);
            assert_eq!(prefs.ui.material, expected);
            assert_eq!(prefs.ui.width, 510.);
            assert!(prefs.detached && prefs.always_on_top);
            assert!(json!(prefs.ui).get("glassStyle").is_none());
        }
    }

    #[test]
    fn old_materials_migrate_without_resetting_window_preferences() {
        let dir = tempfile::tempdir().unwrap();
        let paths = Paths::new(Some(dir.path().into())).unwrap();
        for old in ["clear", "liquid", "crystal", "liquid2"] {
            let mut prefs = Preferences::default();
            prefs.ui.material = old.into();
            prefs.ui.width = 510.;
            prefs.ui.font_offset = 2.;
            prefs.always_on_top = true;
            prefs.detached = true;
            prefs.position = Some(Position { x: 120., y: 240. });
            prefs.save(&paths).unwrap();
            let migrated = Preferences::read(&paths);
            prefs.ui.material = "frosted".into();
            prefs.ui.open = true;
            assert_eq!(migrated, prefs);
        }
        let mut prefs = Preferences::default();
        prefs.ui.material = "native-glass".into();
        prefs.save(&paths).unwrap();
        assert_eq!(Preferences::read(&paths), prefs);
        for invalid in ["clear", "liquid", "crystal", "unknown"] {
            prefs.ui.material = invalid.into();
            assert!(prefs.ui.validate().is_err());
        }
    }

    #[tokio::test]
    async fn typography_defaults_persist_and_reject_invalid_or_stale_edits() {
        let dir = tempfile::tempdir().unwrap();
        let paths = Paths::new(Some(dir.path().into())).unwrap();
        std::fs::write(
            paths.root.join("panel.json"),
            r#"{"ui":{"width":510,"fontSizes":{"board":17.4}}}"#,
        )
        .unwrap();
        let app = App::new(paths.clone(), crate::config::Config::default(), None, true);
        let initial = app.appearance().await;
        assert_eq!(initial.typography, TypographyPreferences::default());
        let saved = app
            .save_appearance(json!({"expectedRevision":initial.revision,
            "typography":{"mode":"follow","source":"composer","scale":115,"customSize":18.5}}))
            .await
            .unwrap();
        assert_eq!(saved.ui, initial.ui);
        assert_eq!(Preferences::read(&paths).typography, saved.typography);
        for invalid in [
            json!({"mode":"other"}),
            json!({"source":"unknown"}),
            json!({"scale":0}),
            json!({"customSize":100}),
            json!({"unknown":true}),
        ] {
            assert!(
                app.save_appearance(
                    json!({"expectedRevision":saved.revision,"typography":invalid})
                )
                .await
                .is_err()
            );
        }
        assert!(
            app.save_appearance(json!({"expectedRevision":initial.revision,"typography":{}}))
                .await
                .is_err()
        );
        let resized = app
            .save_appearance(json!({"expectedRevision":saved.revision,"ui":{"width":620}}))
            .await
            .unwrap();
        assert_eq!(resized.typography, saved.typography);
        assert_eq!(resized.ui.font_sizes, initial.ui.font_sizes);
    }

    #[tokio::test]
    async fn surface_typography_is_independent_persistent_and_revision_checked() {
        let dir = tempfile::tempdir().unwrap();
        let paths = Paths::new(Some(dir.path().into())).unwrap();
        let legacy = Preferences {
            typography: TypographyPreferences {
                mode: "custom".into(),
                custom_size: 19.,
                ..Default::default()
            },
            settings_style: Some("palboo".into()),
            ..Default::default()
        };
        legacy.save(&paths).unwrap();
        let app = App::new(paths.clone(), crate::config::Config::default(), None, true);
        let settings = app.settings().await;
        assert_eq!(
            app.appearance().await.typography_for("desktop").custom_size,
            19.
        );
        let saved = app
            .save_appearance(json!({"expectedRevision":0,"surfaceTypography":{
                "sidebar":{"mode":"custom","customSize":22,"fontFamily":"serif"},
                "edge":{"source":"session","scale":125}
            }}))
            .await
            .unwrap();
        assert_eq!(saved.ui, legacy.ui);
        assert_eq!(saved.settings_style, legacy.settings_style);
        assert_eq!(saved.typography, legacy.typography);
        assert!(json!(saved.typography).get("fontFamily").is_none());
        assert_eq!(
            saved.typography_for("settings"),
            TypographyPreferences::default()
        );
        let desktop = app
            .save_appearance(
                json!({"expectedRevision":saved.revision,"surfaceTypography":{
                    "desktop":{"mode":"custom","customSize":24,"fontFamily":"monospace"}
                }}),
            )
            .await
            .unwrap();
        assert_eq!(
            desktop.typography_for("sidebar"),
            saved.typography_for("sidebar")
        );
        assert_eq!(Preferences::read(&paths), desktop);
        for surface in ["sidebar", "overlay", "desktop", "edge"] {
            assert_eq!(
                app.surface_appearance(surface).await["typographyPreferences"],
                json!(desktop.typography_for(surface))
            );
        }
        for patch in [
            json!({"unknown":{}}),
            json!({"settings":{"customSize":99}}),
            json!({"desktop":{"fontFamily":"bad; font"}}),
            json!({"edge":null}),
        ] {
            assert!(
                app.save_appearance(
                    json!({"expectedRevision":desktop.revision,"surfaceTypography":patch})
                )
                .await
                .is_err()
            );
        }
        assert!(
            app.save_appearance(
                json!({"expectedRevision":saved.revision,"surfaceTypography":{"sidebar":{}}})
            )
            .await
            .is_err()
        );
        let reset = app
            .save_appearance(
                json!({"expectedRevision":desktop.revision,"surfaceTypography":{"sidebar":{}}}),
            )
            .await
            .unwrap();
        assert_eq!(
            reset.typography_for("sidebar"),
            TypographyPreferences::default()
        );
        assert_eq!(
            reset.typography_for("desktop"),
            desktop.typography_for("desktop")
        );
        assert_eq!(app.settings().await, settings);
    }

    #[tokio::test]
    async fn lifecycle_preview_persists_without_changing_real_startup_or_workspace() {
        let dir = tempfile::tempdir().unwrap();
        let paths = Paths::new(Some(dir.path().into())).unwrap();
        let app = App::new(paths.clone(), crate::config::Config::default(), None, true);
        let before = app.appearance().await;
        assert_eq!(before.lifecycle_preview.placement, "host-center");
        let settings = app.settings().await;
        let saved = app
            .save_appearance(json!({"expectedRevision": before.revision,
            "lifecyclePreview": {"display":"menu","material":"matte","progress":"energy",
                "placement":"remember","position":{"x":0.3,"y":0.4},"screen":42}}))
            .await
            .unwrap();
        assert_eq!(saved.startup, before.startup);
        assert_eq!(saved.ui, before.ui);
        assert_eq!(saved.detached, before.detached);
        assert_eq!(saved.lifecycle_preview.placement, "host-center");
        assert_eq!(
            saved.lifecycle_preview.position,
            Position { x: 0.5, y: 0.5 }
        );
        assert_eq!(saved.lifecycle_preview.screen, None);
        assert_eq!(saved.lifecycle_preview.display, "menu");
        assert_eq!(saved.lifecycle_preview.material, "matte");
        assert_eq!(app.settings().await, settings);
        assert_eq!(
            Preferences::read(&paths).lifecycle_preview,
            saved.lifecycle_preview
        );
        assert!(
            app.save_appearance(json!({"expectedRevision":before.revision,
            "lifecyclePreview":{"display":"hidden"}}))
                .await
                .is_err()
        );
        for invalid in [
            json!({"display":"silent"}),
            json!({"material":"unknown"}),
            json!({"progress":"fake"}),
            json!({"typo":true}),
        ] {
            assert!(
                app.save_appearance(
                    json!({"expectedRevision":saved.revision,"lifecyclePreview":invalid})
                )
                .await
                .is_err()
            );
            assert_eq!(app.appearance().await, saved);
        }
        let reopened = App::new(paths, crate::config::Config::default(), None, true);
        assert_eq!(
            reopened.appearance().await.lifecycle_preview,
            saved.lifecycle_preview
        );
    }

    #[tokio::test]
    async fn startup_preferences_save_for_next_launch_without_moving_current_views() {
        let dir = tempfile::tempdir().unwrap();
        let paths = Paths::new(Some(dir.path().into())).unwrap();
        let app = App::new(paths.clone(), crate::config::Config::default(), None, true);
        let before = app.appearance().await;
        let settings = app.settings().await;
        assert_eq!(before.startup, StartupPreferences::default());
        let saved = app
            .save_appearance(json!({"expectedRevision":before.revision,
            "startup":{"mode":"closed","location":"inside"}}))
            .await
            .unwrap();
        assert_eq!(saved.ui, before.ui);
        assert_eq!(saved.detached, before.detached);
        assert_eq!(app.settings().await, settings);
        assert_eq!(Preferences::read(&paths).startup, saved.startup);
        assert!(
            app.save_appearance(json!({"expectedRevision":before.revision,
            "startup":{"mode":"open","location":"inside"}}))
                .await
                .is_err()
        );
        for invalid in [
            json!({"mode":"invalid"}),
            json!({"location":"edge"}),
            json!({"mode":true}),
        ] {
            assert!(
                app.save_appearance(json!({"expectedRevision":saved.revision,"startup":invalid}))
                    .await
                    .is_err()
            );
        }
        app.panel.lock().await.popout_supported = false;
        assert!(
            app.save_appearance(json!({"expectedRevision":saved.revision,
            "startup":{"mode":"open","location":"outside"}}))
                .await
                .is_err()
        );
        let restarted = App::new(paths, crate::config::Config::default(), None, true);
        let effective = restarted.appearance().await;
        assert!(!effective.ui.open && !effective.ui.dock_open && !effective.detached);
        assert_eq!(restarted.view().panel_preferences, effective);
        assert_eq!(effective.startup, saved.startup);
    }

    #[tokio::test]
    async fn preview_visibility_survives_restart_without_invalidating_appearance_edits() {
        let dir = tempfile::tempdir().unwrap();
        let paths = Paths::new(Some(dir.path().into())).unwrap();
        let app = App::new(paths, crate::config::Config::default(), None, true);
        let before = app.appearance().await;
        assert!(before.hidden_settings_previews.is_empty());
        app.save_settings_preview("git-history".into(), false)
            .await
            .unwrap();
        app.save_settings_preview("cross-agent-memory".into(), false)
            .await
            .unwrap();
        app.save_settings_preview("codex-update-plan".into(), false)
            .await
            .unwrap();
        app.save_settings_preview("codex-update-plan".into(), true)
            .await
            .unwrap();
        app.save_settings_preview("overview".into(), false)
            .await
            .unwrap();
        app.save_settings_preview("overview".into(), true)
            .await
            .unwrap();
        assert!(
            app.save_settings_preview("unknown".into(), false)
                .await
                .is_err()
        );
        app.save_appearance(json!({"expectedRevision":before.revision,"language":"en"}))
            .await
            .unwrap();
        let saved = Preferences::read(&app.paths);
        assert_eq!(
            saved.hidden_settings_previews,
            BTreeSet::from(["git-history".into(), "cross-agent-memory".into()])
        );
        assert_eq!(saved.language, "en");
    }

    #[tokio::test]
    async fn appearance_merges_fields_rejects_stale_writes_and_preserves_other_settings() {
        let dir = tempfile::tempdir().unwrap();
        let paths = Paths::new(Some(dir.path().into())).unwrap();
        let app = App::new(paths, crate::config::Config::default(), None, true);
        let before = app.appearance().await;
        let changed = app
            .save_appearance(json!({"expectedRevision":before.revision,
            "ui":{"material":"native-glass","fontOffset":2.,"fontSizes":{"outline":18.2,"board":17.4},"promptClickMode":"hybrid"},
            "alwaysOnTop":true,"settingsTarget":"web","launcherAction":"settings","launcherDoubleAction":"inside","launcherContextAction":"outside"}))
            .await
            .unwrap();
        assert_eq!(changed.ui.width, before.ui.width);
        assert_eq!(changed.ui.material, "native-glass");
        assert!(changed.always_on_top);
        assert_eq!(before.settings_target, "plugin");
        assert_eq!(changed.settings_target, "web");
        assert_eq!(before.launcher_action, "inside");
        assert_eq!(before.launcher_double_action, "toggle");
        assert_eq!(before.launcher_context_action, "settings");
        let restored = Preferences::read(&app.paths);
        assert_eq!(restored.launcher_double_action, "inside");
        assert_eq!(restored.launcher_context_action, "outside");
        assert_eq!(changed.launcher_action, "settings");
        assert_eq!(Preferences::read(&app.paths).launcher_action, "settings");
        assert!(
            app.save_appearance(
                json!({"expectedRevision":changed.revision,"launcherAction":"invalid"})
            )
            .await
            .is_err()
        );
        assert_eq!(Preferences::read(&app.paths).settings_target, "web");
        assert!(
            app.save_appearance(
                json!({"expectedRevision":changed.revision,"settingsTarget":"invalid"})
            )
            .await
            .is_err()
        );
        assert!(
            app.save_appearance(
                json!({"expectedRevision":before.revision,"ui":{"material":"frosted"}})
            )
            .await
            .is_err()
        );
        assert!(
            app.save_appearance(json!({"expectedRevision":changed.revision,"ui":{"width":0}}))
                .await
                .is_err()
        );
        assert!(
            app.save_appearance(json!({"expectedRevision":changed.revision,"ui":{"unknown":true}}))
                .await
                .is_err()
        );
        assert_eq!(app.appearance().await, changed);
        assert_eq!(Preferences::read(&app.paths), changed);
        app.observe_panel_ui(before.revision, json!(Ui::default()))
            .await
            .unwrap();
        assert_eq!(app.appearance().await, changed);
        let mut legacy_ui = json!(changed.ui);
        legacy_ui.as_object_mut().unwrap().remove("fontSizes");
        app.observe_panel_ui(changed.revision, legacy_ui)
            .await
            .unwrap();
        assert_eq!(app.appearance().await.ui.font_sizes, changed.ui.font_sizes);
        let latest = app.appearance().await;
        for fonts in [json!({"board":30}), json!({"unknown":16})] {
            assert!(
                app.save_appearance(
                    json!({"expectedRevision":latest.revision,"ui":{"fontSizes":fonts}})
                )
                .await
                .is_err()
            );
        }
        assert_eq!(
            app.surface_appearance("sidebar").await["fontSizes"]["board"],
            17.4
        );
    }

    #[test]
    fn preferences_round_trip_without_business_content() {
        let dir = tempfile::tempdir().unwrap();
        let paths = Paths::new(Some(dir.path().into())).unwrap();
        let prefs = Preferences {
            detached: true,
            always_on_top: true,
            position: Some(Position { x: -320., y: 40. }),
            ui: Ui {
                open: true,
                width: 1400.,
                height: 1000.,
                ..Default::default()
            },
            ..Default::default()
        };
        prefs.ui.validate().unwrap();
        prefs.save(&paths).unwrap();
        assert_eq!(Preferences::read(&paths), prefs);
        let invalid = Ui {
            width: f64::INFINITY,
            ..Default::default()
        };
        assert!(invalid.validate().is_err());
        let extra: Ui = serde_json::from_value(json!({"chat":"must not persist"})).unwrap();
        assert!(
            !serde_json::to_string(&extra)
                .unwrap()
                .contains("must not persist")
        );
    }
}
