// [INPUT]: Fixed feature identities, authenticated UI requests and existing business services.
// [OUTPUT]: Ownership change tokens independent of desktop geometry, display-only agent handoff and bounded rollback diagnostics, shared window preferences, edge model column preferences, owner-checked batched embedded projections, persisted layout and navigation, event-driven desktop startup and checked window handoff with a transient landing timestamp, settings edits and manual term analysis.
// [POS]: Presentation lifecycle and optional Git pin; Git data stays bound to the host chat in chat_git.
// [PROTOCOL]: Keep src/AGENTS.md in sync.
use crate::{
    config::{Paths, write_private},
    state::App,
};
use anyhow::{Context, Result, bail, ensure};
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use std::{
    collections::BTreeMap,
    hash::{DefaultHasher, Hash, Hasher},
    process::Stdio,
    time::{Duration, Instant},
};
use tokio::sync::{Mutex, MutexGuard};

use crate::window_process::WindowProcess;
#[cfg(test)]
use std::process::Command;

pub(crate) mod bot_setup;
mod bots;
mod composer_drag;
mod local_agents;
pub async fn pause_bot_sync() {
    bots::pause_sync().await;
}
#[cfg(test)]
mod git_history_tests;
mod layout_presets;
#[path = "features/main_surface.rs"]
mod main_surface;
pub(crate) mod workbench;
use main_surface::{FeatureLayout, MainSurface, SavedFeatures};

pub(crate) const GIT_HISTORY: &str = "git-history";
pub(crate) const TASK_PROGRESS: &str = "task-progress";
pub const IDS: [&str; 10] = [
    "outline",
    "board",
    TASK_PROGRESS,
    "next",
    "prompts",
    "model",
    "terms",
    "bots",
    "sites",
    GIT_HISTORY,
];

/// Compare an explicit CLI guard with the same typed snapshot used by layout writers.
pub(crate) fn same_layout_snapshot(expected: &Value, stored: &Value) -> Result<bool> {
    Ok(Option::<FeatureLayout>::deserialize(expected)?
        == Option::<FeatureLayout>::deserialize(stored)?)
}

pub(crate) fn backup_preferences(value: &Value) -> Result<Value> {
    let (main, features) = serde_json::from_value::<SavedFeatures>(value.clone())?.parts();
    Ok(json!({"main":main,"features":features}))
}

pub(crate) fn validate_backup(value: &Value) -> Result<()> {
    let (main, prefs) = serde_json::from_value::<SavedFeatures>(value.clone())?.parts();
    ensure!(
        ["sidebar", "overlay", "desktop"].contains(&main.placement.as_str()),
        "主界面位置无效"
    );
    ensure!(
        main.layouts.values().all(FeatureLayout::valid),
        "布局格式无效"
    );
    for (id, pref) in prefs {
        ensure!(
            IDS.contains(&id.as_str()) && valid_placement(&pref.placement),
            "功能位置无效"
        );
    }
    Ok(())
}
#[derive(Clone, Serialize, Deserialize)]
#[serde(default, rename_all = "camelCase", deny_unknown_fields)]
pub struct Preference {
    pub placement: String,
    pub return_placement: String,
    pub open: bool,
    pub size: [u32; 2],
}
impl Default for Preference {
    fn default() -> Self {
        Self {
            placement: "sidebar".into(),
            return_placement: "overlay".into(),
            open: false,
            size: [840, 620],
        }
    }
}
struct Pending {
    placement: String,
    owner: String,
    started: Instant,
    source_ready: bool,
    // 只用于失败诊断，不参与归属提交、持久化或菜单版本计算。
    preview_read: bool,
    target_ready: bool,
    grouped: bool,
    // 首次固定在目标 ready 后才成为持久登记；取消或超时须恢复未固定。
    first_pin: bool,
}
struct Entry {
    pref: Preference,
    owner: String,
    view: Value,
    pending: Option<Pending>,
    reveal: u64,
    closing: Option<Instant>,
}
impl Entry {
    fn restored(pref: Preference) -> Self {
        Self {
            pref,
            owner: uuid::Uuid::new_v4().to_string(),
            view: json!({}),
            pending: None,
            reveal: 1,
            closing: None,
        }
    }
}
pub struct Features {
    pub(crate) headless_fixture: bool,
    saved_revision: u64,
    entries: BTreeMap<String, Entry>,
    main: MainSurface,
    can_restore_missing: bool,
    local_access: local_agents::Access,
    local_checked: Instant,
    local_revision: local_agents::AccessRevision,
    local_catalog: std::sync::Arc<local_agents::Catalog>,
}
impl Features {
    pub fn load(paths: &Paths) -> Self {
        let (saved, can_restore_missing) = match std::fs::read(paths.root.join("features.json")) {
            Ok(bytes) => match serde_json::from_slice::<SavedFeatures>(&bytes) {
                Ok(saved) => (Some(saved), true),
                Err(_) => (None, false),
            },
            Err(error) => (None, error.kind() == std::io::ErrorKind::NotFound),
        };
        let (mut main, mut prefs) = saved.map(SavedFeatures::parts).unwrap_or_default();
        if !["sidebar", "overlay", "desktop"].contains(&main.placement.as_str()) {
            main.placement = "sidebar".into();
        }
        main.layouts.retain(|placement, layout| {
            ["sidebar", "overlay", "desktop"].contains(&placement.as_str()) && layout.valid()
        });
        layout_presets::sanitize(&mut main.layout_presets);
        // Old mixed placements become one main surface; task data and open state stay intact.
        for pref in prefs.values_mut() {
            if pref.placement != "edge" {
                pref.placement = main.placement.clone();
            }
        }
        if !prefs.contains_key("model")
            && std::fs::read(paths.root.join("model-control.json"))
                .ok()
                .and_then(|b| serde_json::from_slice::<Value>(&b).ok())
                .is_some_and(|v| v["enabled"] == true)
        {
            prefs.insert(
                "model".into(),
                Preference {
                    placement: "edge".into(),
                    open: true,
                    ..Default::default()
                },
            );
        }
        Self {
            headless_fixture: false,
            saved_revision: 0,
            main: MainSurface::new(main),
            can_restore_missing,
            local_revision: local_agents::AccessRevision::read(),
            local_access: local_agents::Access::read(),
            local_checked: Instant::now(),
            local_catalog: Default::default(),
            entries: IDS
                .into_iter()
                .filter_map(|id| {
                    prefs
                        .get(id)
                        .filter(|p| {
                            valid_placement(&p.placement)
                                && p.size[0] >= 320
                                && p.size[1] >= 280
                                && p.size[0] <= 20000
                                && p.size[1] <= 20000
                        })
                        .map(|p| (id.into(), Entry::restored(p.clone())))
                })
                .collect(),
        }
    }
    pub(crate) fn restore_configured_features(&mut self, options: &crate::settings::Options) {
        // 仅接续仍启用的常用语；显式的独立位置和关闭状态优先。
        if options.quick_prompts_enabled
            && !self.entries.contains_key("prompts")
            && let Some(pref) = self.entries.get("next").map(|next| next.pref.clone())
        {
            self.entries.insert("prompts".into(), Entry::restored(pref));
        }
        if !self.delegation_available(options.grokbot_enabled)
            && let Some(bots) = self.entries.get_mut("bots")
        {
            bots.pref.open = false;
        }
        if !options.task_progress_enabled
            && let Some(progress) = self.entries.get_mut(TASK_PROGRESS)
        {
            progress.pref.open = false;
        }
        if !options.git_history_enabled
            && let Some(git) = self.entries.get_mut(GIT_HISTORY)
        {
            git.pref.open = false;
        }
    }
    pub(crate) fn delegation_available(&self, grokbot: bool) -> bool {
        self.local_access.master_enabled() && (grokbot || self.local_access.local())
    }

    fn save(&mut self, paths: &Paths) -> Result<()> {
        self.persist(paths)?;
        self.saved_revision = self.saved_revision.wrapping_add(1);
        Ok(())
    }
    fn persist(&self, paths: &Paths) -> Result<()> {
        let prefs: BTreeMap<_, _> = self
            .entries
            .iter()
            .filter(|(_, e)| e.pref.open || !e.pending.as_ref().is_some_and(|p| p.first_pin))
            .map(|(id, e)| {
                (
                    id,
                    Preference {
                        open: e.pref.open && e.closing.is_none(),
                        ..e.pref.clone()
                    },
                )
            })
            .collect();
        write_private(
            &paths.root.join("features.json"),
            &serde_json::to_vec_pretty(&json!({"main":self.main.pref,"features":prefs}))?,
        )
    }
    fn cancel_pending(&mut self, discard: impl Fn(&str, &Pending) -> bool) {
        self.entries.retain(
            |id, entry| match entry.pending.take_if(|p| discard(id, p)) {
                Some(pending) => !pending.first_pin,
                None => true,
            },
        );
    }
    fn read_placement(&self, id: &str, owner: &str, query: bool) -> Result<&str> {
        let entry = self.entries.get(id).context("功能已关闭")?;
        ensure!(
            entry.closing.is_none() && (!query || entry.pending.is_none()),
            "功能正在交接"
        );
        if let Some(p) = entry
            .pending
            .as_ref()
            .filter(|p| p.owner == owner && p.source_ready)
        {
            return Ok(&p.placement);
        }
        ensure!(entry.pref.open && entry.owner == owner, "功能归属已变化");
        Ok(&entry.pref.placement)
    }
    // The existing desktop heartbeat only needs a change hint. Hash the small
    // volatile ownership fields; layouts advance saved_revision on write.
    pub(crate) fn ownership_token(&self) -> u64 {
        let mut hash = DefaultHasher::new();
        (
            self.saved_revision,
            &self.main.active,
            &self.main.lease,
            &self.main.target,
        )
            .hash(&mut hash);
        for (id, e) in &self.entries {
            (
                id,
                &e.owner,
                e.pref.open,
                e.reveal,
                e.closing.is_some(),
                e.pending
                    .as_ref()
                    .map(|p| (&p.owner, p.source_ready, p.target_ready)),
            )
                .hash(&mut hash);
        }
        hash.finish()
    }
    fn main_managed(&self) -> bool {
        // 独立的旧模型条或只固定到贴边的 Git 都可以与未迁移的主工作台并存。
        self.entries.iter().any(|(id, e)| {
            !matches!(id.as_str(), "model" | GIT_HISTORY)
                || e.pref.placement != "edge"
                || e.pending.as_ref().is_some_and(|p| p.placement != "edge")
        })
    }
    fn snapshot(&self) -> Value {
        json!({"workbenchRevision":format!("{:x}",self.ownership_token()),"workbenchArrival":self.main.arrival,"delegationSetupAvailable":self.local_access.setup().is_some(),"mainManaged":self.main_managed(),"layouts":self.main.pref.layouts,"layoutPresets":self.main.pref.layout_presets,"layoutPresetsRevision":self.main.pref.layout_presets_revision,"activeFeature":self.main.active,"mainPlacement":self.main.pref.placement,"returnPlacement":self.main.pref.return_placement,"pendingPlacement":self.main.target,"mainWindow":{"visible":self.main.display.visible,"busy":self.main.display.busy(),"lease":self.main.lease,"pid":self.main.child.as_ref().map(|c|c.id()),"size":self.main.pref.size},"features":self.entries.iter().map(|(id,e)|json!({"id":id,"desktopSupported":crate::panel::popout_supported(),"placement":e.pref.placement,"returnPlacement":e.pref.return_placement,"open":e.pref.open,"closing":e.closing.is_some(),"size":e.pref.size,"owner":e.owner,"view":e.view,"reveal":e.reveal,"pending":e.pending.as_ref().map(|p|json!({"placement":p.placement,"owner":p.owner,"ready":p.source_ready}))})).collect::<Vec<_>>()})
    }
    fn validate(&self, id: &str, owner: &str) -> Result<()> {
        let e = self.entries.get(id).context("功能尚未打开")?;
        ensure!(
            e.pref.open && !owner.is_empty() && e.owner == owner && e.pending.is_none(),
            "功能已移动或正在交接，请刷新后重试"
        );
        Ok(())
    }
}
fn valid_placement(p: &str) -> bool {
    crate::surfaces::PLACEMENTS.contains(&p)
}

const FEATURE_BUSY: &str = "已有功能操作正在进行";

#[derive(Default)]
pub(crate) struct FeatureOperation {
    commands: Mutex<()>,
    lifecycle: Mutex<()>,
}

pub(crate) struct FeatureOperationGuard<'a> {
    _lifecycle: MutexGuard<'a, ()>,
    _command: MutexGuard<'a, ()>,
}

impl FeatureOperation {
    pub(crate) async fn lock(&self) -> FeatureOperationGuard<'_> {
        let command = self.commands.lock().await;
        FeatureOperationGuard {
            _lifecycle: self.lifecycle.lock().await,
            _command: command,
        }
    }

    pub(crate) async fn lock_action(&self, feature: &str) -> Result<FeatureOperationGuard<'_>> {
        let command = self.commands.try_lock().context(FEATURE_BUSY)?;
        // A model click may wait for a supervisor tick, but never queues behind another command.
        let lifecycle = if feature == "model" {
            tokio::time::timeout(Duration::from_millis(400), self.lifecycle.lock())
                .await
                .context(FEATURE_BUSY)?
        } else {
            self.lifecycle.try_lock().context(FEATURE_BUSY)?
        };
        Ok(FeatureOperationGuard {
            _lifecycle: lifecycle,
            _command: command,
        })
    }

    fn try_supervise(&self) -> Option<MutexGuard<'_, ()>> {
        // Supervision never reserves a command slot or waits on foreground work.
        self.lifecycle.try_lock().ok()
    }
}

fn spawn(paths: &Paths, id: &str, owner: &str) -> Result<WindowProcess> {
    crate::window_process::spawn(
        &[
            "--data-dir".into(),
            paths.root.as_os_str().to_owned(),
            "feature-window".into(),
            "--feature".into(),
            id.into(),
            "--lease".into(),
            owner.into(),
        ],
        Stdio::null(),
    )
    .context("无法打开功能窗口")
}

impl App {
    pub(crate) async fn reset_feature_layouts(&self, dock: bool, desktop: bool) -> Result<()> {
        let mut f = self.features.lock().await;
        let mut changed = false;
        for surface in ["sidebar", "overlay", "desktop"] {
            if if surface == "desktop" { desktop } else { dock } {
                changed |= f.main.pref.layouts.remove(surface).is_some();
            }
        }
        if changed {
            f.save(&self.paths)?;
        }
        Ok(())
    }
    pub async fn feature_state(&self) -> Value {
        let mut state = self.features.lock().await.snapshot();
        state["scopeAllowed"] = json!(true);
        let view = self.view();
        state["legacyLayouts"] = json!({"sidebar":view.panel_preferences.ui.dock_layout,"overlay":view.panel_preferences.ui.dock_layout,"desktop":view.panel_preferences.ui.popout_layout});
        let prefs = self.appearance().await;
        if prefs.detached {
            state["legacyWindowVisible"] = json!(self.panel.lock().await.display.visible);
        }
        let typography = prefs.typography_for(state["mainPlacement"].as_str().unwrap_or("sidebar"));
        let surfaces = self.surfaces.lock().await;
        state["edgeTabs"] = json!(surfaces.preferences.edge_tabs);
        state["edgeTabsRevision"] = json!(surfaces.revision);
        state["appearance"] = json!({"language":prefs.language,"systemLanguage":crate::i18n::system_locale(),"theme":view.panel_theme,"fontSize":view.panel_font_base,"typography":view.panel_typography,"typographyPreferences":typography,"edgeTypographyPreferences":prefs.typography_for("edge"),"colors":view.panel_colors,"themes":surfaces.preferences.themes});
        state
    }
    async fn projected_panel_snapshot(&self) -> Value {
        if let Some(c) = self.desktop_client().await {
            let result = c
                .evaluate("window.__companionFloatingPanel?.exportPanelState() ?? null".into())
                .await
                .unwrap_or(Value::Null);
            if self
                .desktop_client()
                .await
                .is_some_and(|now| std::sync::Arc::ptr_eq(&now, &c))
            {
                result
            } else {
                Value::Null
            }
        } else {
            Value::Null
        }
    }

    // 同一轮可见的大纲、下一步及常用语共用宿主导出，每项仍须匹配自己的 owner。
    async fn embedded_projection(&self, features: &Value, reads: &[Value]) -> Result<Value> {
        ensure!(reads.len() <= 6, "投影请求过多");
        let mut placements = Vec::new();
        let mut appearances = serde_json::Map::new();
        for read in reads {
            let id = read["id"].as_str().unwrap_or("");
            let owner = read["owner"].as_str().unwrap_or("");
            let entry = features
                .as_array()
                .and_then(|entries| entries.iter().find(|e| e["id"] == id));
            let placement = entry
                .and_then(|e| {
                    if owner.is_empty() || !matches!(id, "outline" | "next" | "prompts") {
                        return None;
                    }
                    if e["open"] == true && e["owner"] == owner {
                        e["placement"].as_str()
                    } else if e["pending"]["ready"] == true && e["pending"]["owner"] == owner {
                        e["pending"]["placement"].as_str()
                    } else {
                        None
                    }
                })
                .filter(|p| matches!(*p, "sidebar" | "overlay"));
            placements.push(placement);
            if let Some(p) = placement
                && !appearances.contains_key(p)
            {
                appearances.insert(p.into(), self.surface_appearance(p).await);
            }
        }
        let snapshot = if appearances.is_empty() {
            Value::Null
        } else {
            self.projected_panel_snapshot().await
        };
        Ok(json!({"placements":placements, "appearances":appearances, "snapshot":snapshot}))
    }

    pub(crate) async fn task_command(&self, command: Value) -> Result<Value> {
        let window_guard = if command["op"] == "open" {
            Some(self.feature_operation.lock().await)
        } else {
            None
        };
        if command["op"] == "open"
            && (self.feature_managed("board").await || self.main_features_managed().await)
        {
            drop(window_guard);
            return self
                .feature_request(json!({"op":"reveal","id":"board"}))
                .await;
        }
        let modules_changed = command["op"] == "modules";
        let board_before = self.tasks.board_enabled().await;
        let mut result = self.tasks.command(command).await?;
        if modules_changed {
            let settings = self.settings().await;
            self.sync_desktop_settings(&settings).await;
            let enabled = self.tasks.board_enabled().await;
            if enabled != board_before
                && let Err(error) = self.set_feature_enabled("board", enabled).await
            {
                result["presentationError"] =
                    json!(format!("看板开关已保存，窗口更新失败：{error}"));
            }
        }
        Ok(result)
    }
    pub async fn edge_features_active(&self) -> bool {
        self.features.lock().await.entries.values().any(|e| {
            e.pref.open && e.pref.placement == "edge"
                || e.pending.as_ref().is_some_and(|p| p.placement == "edge")
        })
    }
    pub async fn set_feature_enabled(&self, id: &str, enabled: bool) -> Result<()> {
        if id == "bots" {
            let access = local_agents::Access::read();
            if !access.master_enabled() || access.local() {
                return Ok(());
            }
        }
        if id == GIT_HISTORY && !self.feature_managed(id).await {
            return Ok(());
        }
        if enabled
            && (id == TASK_PROGRESS
                || id == "sites"
                || id == "bots"
                || id == "prompts"
                || self.feature_managed(id).await
                || self.main_features_managed().await)
        {
            self.feature_request(json!({"op":"reveal", "id":id}))
                .await?;
        } else if !enabled {
            self.close_feature(id).await?;
        }
        Ok(())
    }
    pub async fn close_feature(&self, id: &str) -> Result<()> {
        let _operation = self.feature_operation.lock().await;
        let mut f = self.features.lock().await;
        if !f.entries.contains_key(id) {
            return Ok(());
        }
        f.cancel_group();
        f.cancel_pending(|key, _| key == id);
        if let Some(e) = f.entries.get_mut(id) {
            e.closing = e.pref.open.then(Instant::now);
        }
        f.save(&self.paths)?;
        f.retire_desktop();
        Ok(())
    }
    pub async fn main_features_managed(&self) -> bool {
        self.features.lock().await.main_managed()
    }
    pub(crate) async fn delegation_switches(&self) -> (bool, bool) {
        let access = self.features.lock().await.local_access;
        (access.master_enabled(), access.local())
    }
    pub async fn feature_managed(&self, id: &str) -> bool {
        self.features.lock().await.entries.contains_key(id)
    }
    pub async fn feature_request(&self, input: Value) -> Result<Value> {
        if input["op"] == "read" && input["desktopPreview"] == true {
            let id = input["id"].as_str().unwrap_or_default().to_owned();
            let owner = input["owner"].as_str().unwrap_or_default().to_owned();
            let result = self.feature_request_from(input, None).await?;
            let mut features = self.features.lock().await;
            if let Some(pending) = features
                .entries
                .get_mut(&id)
                .and_then(|e| e.pending.as_mut())
                && pending.grouped
                && pending.placement == "desktop"
                && pending.owner == owner
            {
                pending.preview_read = true;
            }
            return Ok(result);
        }
        self.feature_request_from(input, None).await
    }
    pub(crate) async fn feature_request_from(
        &self,
        input: Value,
        sender: Option<&std::sync::Arc<crate::cdp::Client>>,
    ) -> Result<Value> {
        let op = input["op"].as_str().unwrap_or("state");
        if op == "state" {
            let mut state = self.feature_state().await;
            // The collapsed edge panel measures its next width without fetching a chat snapshot.
            if let Some(entry) = state["features"].as_array_mut().and_then(|entries| {
                entries
                    .iter_mut()
                    .find(|e| e["id"] == "model" && e["placement"] == "edge" && e["open"] == true)
            }) {
                let model = self.model_control.lock().await;
                entry["modelColumns"] = json!({
                    "revision": model.revision,
                    "hiddenReasoningLevels": model.preferences.hidden_reasoning_levels,
                    "showPersistent": model.preferences.show_persistent,
                });
            }
            if let Some(reads) = input["projections"].as_array() {
                state["projection"] = self.embedded_projection(&state["features"], reads).await?;
            }
            return Ok(state);
        }
        if op == "bots-catalog" {
            let options = self.model.read().await.options.clone();
            let access = local_agents::Access::read();
            let bot_enabled = access.master_enabled() && options.grokbot_enabled;
            let mut catalog = if bot_enabled {
                bots::catalog(input["refresh"] == true, options.grokbot_auto_sync).await
            } else {
                json!({"version":1,"bots":[],"stale":false})
            };
            let local_enabled = access.local();
            let targets = self
                .local_targets(local_enabled, input["refresh"] == true)
                .await?;
            catalog["localAgents"] = json!(targets);
            catalog["localEnabled"] = json!(local_enabled);
            catalog["botEnabled"] = json!(bot_enabled);
            return Ok(catalog);
        }
        if op == "edge-tabs" {
            return self.save_edge_tabs(input).await;
        }
        if op == "main-placement" {
            ensure!(!self.appearance().await.detached, "请先收回旧工作台");
            let _operation = self.feature_operation.lock().await;
            let mut f = self.features.lock().await;
            let placement = input["placement"].as_str().context("缺少主界面位置")?;
            if let Some(expected) = input.get("expectedPlacement") {
                ensure!(
                    expected == &f.main.pref.placement,
                    "主界面位置已变化，请刷新后重试"
                );
            }
            if let Some(lease) = input.get("lease") {
                ensure!(
                    f.main.pref.placement == "desktop"
                        && !f.main.lease.is_empty()
                        && lease == &f.main.lease,
                    "主窗口归属已变化"
                );
            }
            let visible = input
                .get("visible")
                .map(|v| v.as_bool().context("显隐状态无效"))
                .transpose()?;
            f.begin_main(&self.paths, placement, None, visible)?;
            return Ok(f.snapshot());
        }
        if op == "main-layout" {
            let _operation = self.feature_operation.lock().await;
            let mut f = self.features.lock().await;
            ensure!(f.main.target.is_none(), "功能正在交接");
            let placement = input["placement"].as_str().context("缺少布局位置")?;
            ensure!(
                ["sidebar", "overlay", "desktop"].contains(&placement),
                "布局位置无效"
            );
            let previous = f.main.pref.layouts.get(placement).cloned();
            let expected: Option<FeatureLayout> =
                serde_json::from_value(input.get("expectedLayout").context("缺少原布局")?.clone())?;
            ensure!(expected == previous, "布局已在其他窗口更新，请重新调整");
            let layout: FeatureLayout = serde_json::from_value(input["layout"].clone())?;
            ensure!(layout.valid(), "分栏布局无效");
            f.main.pref.layouts.insert(placement.into(), layout);
            if let Err(error) = f.save(&self.paths) {
                if let Some(previous) = previous {
                    f.main.pref.layouts.insert(placement.into(), previous);
                } else {
                    f.main.pref.layouts.remove(placement);
                }
                return Err(error);
            }
            return Ok(f.snapshot());
        }
        if op.starts_with("main-preset-") {
            return self.layout_preset_request(&input).await;
        }
        if op.starts_with("main-") {
            return self.main_surface_request(&input).await;
        }
        let id = input["id"].as_str().context("缺少功能")?;
        ensure!(IDS.contains(&id), "未知功能");
        let owner = input["owner"].as_str().unwrap_or("");
        if matches!(op, "drag-prepare" | "drag-end" | "drag-drop") {
            return self.composer_drag(op, id, owner, &input, sender).await;
        }
        if op == "unpin" {
            ensure!(id == GIT_HISTORY, "该操作不属于此功能");
            let _operation = self.feature_operation.lock().await;
            let mut f = self.features.lock().await;
            let entry = f.entries.get(id).context("功能尚未打开")?;
            ensure!(owner == entry.owner, "功能归属已变化");
            ensure!(
                entry.pending.is_none() && f.main.target.is_none(),
                "功能正在交接"
            );
            let previous = f.entries.remove(id).unwrap();
            if let Err(error) = f.save(&self.paths) {
                f.entries.insert(id.into(), previous);
                return Err(error);
            }
            if f.main.active == id {
                f.main.active.clear();
            }
            f.retire_desktop();
            return Ok(f.snapshot());
        }
        if op == "layout" {
            let _operation = self.feature_operation.lock().await;
            let mut f = self.features.lock().await;
            f.validate(id, owner)?;
            let placement = input["placement"].as_str().context("缺少布局位置")?;
            ensure!(
                ["sidebar", "overlay", "desktop"].contains(&placement),
                "布局位置无效"
            );
            ensure!(
                f.entries[id].pref.placement == placement && f.main.target.is_none(),
                "功能正在交接"
            );
            // Older window bundles omit this field; current surfaces always send it.
            if let Some(expected) = input.get("expectedLayout") {
                let expected: Option<FeatureLayout> = serde_json::from_value(expected.clone())?;
                ensure!(
                    expected.as_ref() == f.main.pref.layouts.get(placement),
                    "布局已在其他窗口更新，请重新调整"
                );
            }
            let layout: FeatureLayout = serde_json::from_value(input["layout"].clone())?;
            ensure!(layout.valid(), "分栏布局无效");
            let previous = f.main.pref.layouts.insert(placement.into(), layout);
            if let Err(error) = f.save(&self.paths) {
                if let Some(previous) = previous {
                    f.main.pref.layouts.insert(placement.into(), previous);
                } else {
                    f.main.pref.layouts.remove(placement);
                }
                return Err(error);
            }
            return Ok(f.snapshot());
        }
        if op == "anchor" || op == "settings" {
            let f = self.features.lock().await;
            let e = f.entries.get(id).context("功能已关闭")?;
            ensure!(
                e.owner == owner || e.pending.as_ref().is_some_and(|p| p.owner == owner),
                "功能归属已变化"
            );
            drop(f);
            if op == "settings" {
                return self.open_settings_in_host(input["section"].as_str()).await;
            }
            let anchor = if let Some(client) = self.desktop_client().await {
                client
                    .evaluate("window.__companionFloatingPanel?.panelWindowAnchor() ?? null".into())
                    .await
                    .unwrap_or(Value::Null)
            } else {
                Value::Null
            };
            return Ok(json!({"anchor":anchor}));
        }
        if op == "window" {
            let f = self.features.lock().await;
            let e = f.entries.get(id).context("功能已关闭")?;
            let valid = e.pref.open && e.owner == owner && e.pref.placement == "desktop"
                || e.pending
                    .as_ref()
                    .is_some_and(|p| p.owner == owner && p.placement == "desktop");
            let mut result = json!({"valid":valid,"active":e.owner==owner,"pid":f.main.child.as_ref().map(|c|c.id()),"reveal":e.reveal,"size":e.pref.size});
            drop(f);
            result["appearance"] = self.surface_appearance("desktop").await;
            return Ok(result);
        }
        if matches!(id, GIT_HISTORY | TASK_PROGRESS | "bots") && op == "read" {
            let data = input.get("data");
            let (placement, preview) = {
                let f = self.features.lock().await;
                let placement = f.read_placement(id, owner, data.is_some())?.to_owned();
                let preview = f.entries[id]
                    .pending
                    .as_ref()
                    .filter(|p| p.grouped && p.owner == owner)
                    .map(|_| f.local_access);
                (placement, preview)
            };
            let mut result = if id == "bots" {
                ensure!(data.is_none(), "该操作不属于此功能");
                if let Some(access) = preview {
                    self.bot_preview(access).await
                } else {
                    self.bot_view(None).await?
                }
            } else if id == TASK_PROGRESS {
                ensure!(data.is_none(), "该操作不属于此功能");
                ensure!(
                    self.model.read().await.options.task_progress_enabled,
                    "请先在设置页开启该功能"
                );
                crate::chat_project::progress(self, sender, None).await?
            } else {
                crate::chat_git::feature_read(self, sender, data).await
            };
            if data.is_none() {
                result["appearance"] = self.surface_appearance(&placement).await;
            }
            self.features
                .lock()
                .await
                .read_placement(id, owner, data.is_some())?;
            return Ok(result);
        }
        if op == "read" {
            let f = self.features.lock().await;
            let e = f.entries.get(id).context("功能已关闭")?;
            ensure!(
                e.owner == owner || e.pending.as_ref().is_some_and(|p| p.owner == owner),
                "功能归属已变化"
            );
            let placement = e
                .pending
                .as_ref()
                .filter(|p| p.owner == owner)
                .map(|p| p.placement.clone())
                .unwrap_or_else(|| e.pref.placement.clone());
            drop(f);
            let mut result = match id {
                "terms" => crate::terminology::command(self, json!({"action":"view"})).await,
                "board" => Ok(self.tasks.state().await),
                "sites" => Ok(self.web_library.view()),
                "model" => self.model_control_state(false).await,
                _ => Ok(json!({"snapshot":self.projected_panel_snapshot().await})),
            }?;
            result["appearance"] = self.surface_appearance(&placement).await;
            return Ok(result);
        }
        // Moving and writing share a gate. State polling remains available during business operations.
        let _operation = if op == "action" {
            self.feature_operation.lock_action(id).await?
        } else {
            self.feature_operation.lock().await
        };
        if ["move", "reveal"].contains(&op) {
            ensure!(
                !self.appearance().await.detached,
                "请先在旧工作台按 Alt+Enter 返回聊天，再选择位置。阅读状态会保留。"
            );
            let (saved, primary) = {
                let f = self.features.lock().await;
                (
                    f.entries.get(id).map(|e| e.pref.placement.clone()),
                    f.main.pref.placement.clone(),
                )
            };
            let placement = input["placement"].as_str().unwrap_or(
                saved
                    .as_deref()
                    .unwrap_or(if id == "model" { "edge" } else { &primary }),
            );
            ensure!(valid_placement(placement), "该功能不支持此位置");
            if placement == "desktop" {
                ensure!(crate::panel::popout_supported(), "当前系统不支持桌面窗口");
            }
            if matches!(
                id,
                "outline" | "next" | "prompts" | TASK_PROGRESS | GIT_HISTORY
            ) {
                let model = self.model.read().await;
                let enabled = match id {
                    "outline" => model.options.answer_outline_enabled,
                    "prompts" => model.options.quick_prompts_enabled,
                    TASK_PROGRESS => model.options.task_progress_enabled,
                    GIT_HISTORY => model.options.git_history_enabled,
                    _ => model.options.enabled,
                };
                ensure!(enabled, "请先在设置页开启该功能");
            }
            if id == "bots" {
                let access = local_agents::Access::read();
                ensure!(access.master_enabled(), "Agent 委派已停用");
                ensure!(
                    self.model.read().await.options.grokbot_enabled
                        || access.local()
                        || access.setup().is_some(),
                    "请先开启 Agent 委派或 Grok Bot"
                );
            }
            if id == "sites" {
                ensure!(self.web_library.enabled(), "请先在设置页开启阅读与网页");
            }
            if id == "model" {
                ensure!(
                    self.model_control.lock().await.preferences.enabled,
                    "请先在设置页开启模型快切"
                );
            }
            if id == "board" {
                ensure!(
                    self.feature_managed("board").await || !self.tasks.window_open().await,
                    "请先保存草稿并关闭旧独立看板，再选择新位置；原窗口不会自动关闭"
                );
                ensure!(self.tasks.board_enabled().await, "请先在设置页开启任务清单");
            }
            let mut f = self.features.lock().await;
            ensure!(f.main.target.is_none(), "主界面正在切换，请稍后重试");
            let first_pin = id == GIT_HISTORY && !f.entries.contains_key(id);
            ensure!(!first_pin || op == "move", "功能尚未打开");
            if !owner.is_empty() {
                ensure!(
                    f.entries.get(id).is_some_and(|e| owner == e.owner),
                    "功能归属已变化"
                );
            }
            if let Some(view) = input.get("view") {
                ensure!(view.to_string().len() < 128 * 1024, "阅读状态过大");
            }
            if placement != "edge" && !first_pin {
                f.main.active = id.into();
            }
            let e = f.entries.entry(id.into()).or_insert_with(|| Entry {
                pref: Preference {
                    placement: if id == "model" || (first_pin && placement == "edge") {
                        "edge".into()
                    } else {
                        primary.clone()
                    },
                    ..Preference::default()
                },
                owner: uuid::Uuid::new_v4().to_string(),
                view: json!({}),
                pending: None,
                reveal: 0,
                closing: None,
            });
            ensure!(e.pending.is_none(), "功能正在交接");
            let was_closing = e.closing.take().is_some();
            if placement != "edge" && placement != primary {
                if let Some(view) = input.get("view") {
                    e.view = view.clone();
                }
                if let Err(error) =
                    f.begin_main(&self.paths, placement, Some((id, owner, first_pin)), None)
                {
                    if first_pin {
                        f.entries.remove(id);
                    }
                    return Err(error);
                }
                return Ok(f.snapshot());
            }
            if e.pref.open && (op == "reveal" || placement == e.pref.placement) {
                e.reveal += 1;
                let edge = e.pref.placement == "edge";
                if was_closing {
                    f.save(&self.paths)?;
                }
                let result = f.snapshot();
                drop(f);
                if edge {
                    self.surfaces.lock().await.open(&self.paths, true)?;
                }
                return Ok(result);
            }
            if let Some(view) = input.get("view") {
                e.view = view.clone();
            }
            let lease = uuid::Uuid::new_v4().to_string();
            e.pending = Some(Pending {
                placement: placement.into(),
                owner: lease,
                started: Instant::now(),
                source_ready: !e.pref.open || owner == e.owner,
                preview_read: false,
                target_ready: false,
                grouped: false,
                first_pin,
            });
            if placement == "desktop"
                && let Err(error) = f.ensure_desktop(&self.paths)
            {
                f.cancel_pending(|key, _| key == id);
                return Err(error);
            }
            let result = f.snapshot();
            drop(f);
            if placement == "edge"
                && let Err(error) = self.surfaces.lock().await.open(&self.paths, true)
            {
                self.features
                    .lock()
                    .await
                    .cancel_pending(|key, _| key == id);
                return Err(error);
            }
            return Ok(result);
        }
        if op == "cancel-move" {
            let mut f = self.features.lock().await;
            let e = f.entries.get_mut(id).context("功能已关闭")?;
            let pending = e.pending.as_ref().context("交接已取消")?;
            ensure!(e.owner == owner || pending.owner == owner, "功能归属已变化");
            ensure!(input["pendingOwner"] == pending.owner, "交接已变化");
            if pending.grouped {
                f.cancel_group();
            } else {
                f.cancel_pending(|key, _| key == id);
            }
            f.retire_desktop();
            return Ok(f.snapshot());
        }
        if op == "handoff" {
            let mut f = self.features.lock().await;
            let e = f.entries.get_mut(id).context("功能已关闭")?;
            ensure!(e.owner == owner, "功能归属已变化");
            let p = e.pending.as_mut().context("交接已取消")?;
            ensure!(input["pendingOwner"] == p.owner, "交接已变化");
            let view = input.get("view").context("缺少阅读状态")?;
            ensure!(view.to_string().len() < 128 * 1024, "阅读状态过大");
            e.view = view.clone();
            p.source_ready = true;
            let returning = p.grouped && e.pref.placement == "desktop";
            if p.placement == "desktop" {
                f.main.display.wake.send_replace(());
            } else if returning && f.main.landing_at.is_none() {
                // 各面板共用同一次落位。只接受已通过来源和目标归属校验的收回快照。
                f.main.landing_at = input["landingAt"].as_u64();
            }
            let result = f.snapshot();
            drop(f);
            return Ok(result);
        }
        if op == "ready" {
            return self.finish_feature(id, owner).await;
        }
        {
            let mut f = self.features.lock().await;
            let closing = op == "disable-ready";
            if closing {
                let e = f.entries.get(id).context("功能尚未打开")?;
                ensure!(e.owner == owner && e.closing.is_some(), "关闭请求已过期");
            }
            if op == "save" {
                let e = f.entries.get(id).context("功能尚未打开")?;
                ensure!(
                    !owner.is_empty()
                        && e.owner == owner
                        && e.pending.is_none()
                        && (e.pref.open || input.get("size").is_none()),
                    "功能归属已变化"
                );
            } else {
                f.validate(id, owner)?;
            }
            let e = f.entries.get_mut(id).unwrap();
            if matches!(id, TASK_PROGRESS | "bots") && op == "action" {
                ensure!(e.closing.is_none(), "功能正在交接");
            }
            if let Some(view) = input.get("view") {
                ensure!(view.to_string().len() < 128 * 1024, "阅读状态过大");
                e.view = view.clone();
            }
            if op == "save" || op == "close" || closing {
                if let Some(size) = input.get("size") {
                    let s: [u32; 2] = serde_json::from_value(size.clone())?;
                    ensure!(
                        s[0] >= 320 && s[1] >= 280 && s[0] <= 20000 && s[1] <= 20000,
                        "窗口尺寸无效"
                    );
                    e.pref.size = s;
                }
                if op == "close" || closing {
                    e.closing = None;
                    e.pref.open = false;
                }
                if op == "close" || closing || input.get("size").is_some() {
                    f.save(&self.paths)?;
                }
                f.retire_desktop();
                return Ok(f.snapshot());
            }
        }
        ensure!(op == "action", "未知功能操作");
        let data = input["data"].clone();
        match id {
            "terms" => {
                if data["action"] == "analyze" {
                    let context = data["context"]
                        .as_str()
                        .filter(|s| !s.is_empty() && s.len() <= 180)
                        .context("缺少聊天身份")?;
                    let client = self.desktop_client().await.context("宿主未连接")?;
                    let accepted = client
                        .evaluate(format!(
                            "window.__palbooTerminology?.startAnalysis({}) ?? false",
                            json!(context)
                        ))
                        .await?;
                    ensure!(
                        accepted == true,
                        "请确认当前聊天已开启术语分析，并已有完成的回答"
                    );
                } else {
                    ensure!(
                        ["favorite", "unfavorite", "master", "restore", "locate"]
                            .contains(&data["action"].as_str().unwrap_or("")),
                        "术语视图不允许此操作"
                    );
                    crate::terminology::command(self, data).await?;
                }
                crate::terminology::command(self, json!({"action":"view"})).await
            }
            TASK_PROGRESS => {
                ensure!(
                    self.model.read().await.options.task_progress_enabled,
                    "请先在设置页开启该功能"
                );
                ensure!(data["action"] == "set-guidance", "该操作不属于此功能");
                crate::chat_project::progress(self, sender, Some(data)).await
            }
            "board" => self.tasks.view_command(data).await,
            "bots" => self.bot_view(Some(data)).await,
            "sites" => {
                ensure!(self.web_library.enabled(), "阅读与网页功能已停用");
                self.open_website(data["id"].as_str().unwrap_or("")).await
            }
            "model" => match input["action"].as_str().unwrap_or("") {
                "refresh" => {
                    ensure!(
                        self.model_control.lock().await.preferences.enabled,
                        "模型快切已停用"
                    );
                    self.model_control_state(true).await
                }
                "apply" => self.model_control_apply(data).await,
                "preferences" => {
                    ensure!(
                        data["patch"].as_object().is_some_and(|p| p.keys().all(|k| [
                            "pinned",
                            "presets",
                            "agentOrganizations",
                            "modelOrder",
                            "modelColumnWidth",
                            "expandedGroups"
                        ]
                        .contains(&k.as_str()))),
                        "此视图只能调整模型显示和预设"
                    );
                    if let Some(organizations) = data["patch"].get("agentOrganizations") {
                        let next: BTreeMap<String, crate::model_control::AgentOrganization> =
                            serde_json::from_value(organizations.clone())?;
                        let control = self.model_control.lock().await;
                        let previous = &control.preferences.agent_organizations;
                        let empty = crate::model_control::AgentOrganization::default();
                        ensure!(
                            previous.keys().chain(next.keys()).all(|id| {
                                let before = previous.get(id).unwrap_or(&empty);
                                let after = next.get(id).unwrap_or(&empty);
                                before.groups == after.groups
                                    && before.model_overrides == after.model_overrides
                                    && before.group_order == after.group_order
                            }),
                            "此视图只能调整模型显示和预设"
                        );
                    }
                    self.model_control_preferences(data).await
                }
                _ => bail!("未知模型操作"),
            },
            "outline" | "prompts" | "next" => {
                let enabled = {
                    let model = self.model.read().await;
                    if id == "outline" {
                        model.options.answer_outline_enabled
                    } else if id == "prompts" {
                        model.options.quick_prompts_enabled
                    } else {
                        model.options.enabled
                    }
                };
                ensure!(enabled, "功能已停用，请先在设置中开启");
                if ["next", "prompts"].contains(&id) && input["action"] == "quick-prompts" {
                    ensure!(
                        self.model.read().await.options.quick_prompts_enabled,
                        "常用提示词已停用"
                    );
                    return Box::pin(self.save_quick_prompts(data)).await;
                }
                let kind = data["kind"].as_str().unwrap_or("");
                ensure!(
                    if id == "outline" {
                        kind.starts_with("outline-")
                    } else if id == "prompts" {
                        kind == "quick-fill"
                    } else {
                        ["generate", "fill", "quick-fill"].contains(&kind)
                    },
                    "该操作不属于此功能"
                );
                self.execute_panel_command(&data).await
            }
            _ => bail!("该操作不属于此功能"),
        }
    }
    async fn finish_feature(&self, id: &str, owner: &str) -> Result<Value> {
        let mut f = self.features.lock().await;
        let e = f.entries.get_mut(id).context("功能已关闭")?;
        if e.owner == owner && e.pending.is_none() {
            return Ok(f.snapshot());
        }
        let p = e.pending.as_mut().context("交接已取消")?;
        ensure!(p.owner == owner && p.source_ready, "交接尚未就绪或已过期");
        if p.grouped {
            p.target_ready = true;
            f.finish_main(&self.paths)?;
            return Ok(f.snapshot());
        }
        let previous = e.pref.clone();
        let focus_pin = p.first_pin && p.placement != "edge";
        if p.placement == "desktop" && e.pref.placement != "desktop" {
            e.pref.return_placement = e.pref.placement.clone();
        }
        e.pref.placement = p.placement.clone();
        e.pref.open = true;
        if let Err(error) = f.save(&self.paths) {
            f.entries.get_mut(id).unwrap().pref = previous;
            return Err(error);
        }
        let e = f.entries.get_mut(id).unwrap();
        e.owner = e.pending.take().unwrap().owner;
        e.reveal += 1;
        if focus_pin {
            f.main.active = id.into();
        }
        f.retire_desktop();
        let result = f.snapshot();
        drop(f);
        if id == "board" {
            self.tasks.close_window().await;
        }
        Ok(result)
    }
    // Called under feature_operation. Adopt an embedded legacy workbench once; thereafter
    // only fill missing registrations. Closed views and existing owners keep their state.
    async fn restore_unregistered_main_features(&self) -> Result<()> {
        let (sidebar, legacy_open, legacy_fixture) = {
            let panel = self.panel.lock().await;
            if panel.owns_legacy_window() {
                return Ok(());
            }
            let ui = &panel.prefs.ui;
            let sidebar = ui.layout_mode == "workbench";
            (
                sidebar,
                if sidebar { ui.dock_open } else { ui.open },
                panel.legacy_workbench_fixture(),
            )
        };
        let (outline, next, prompts, bots, progress) = {
            let model = self.model.read().await;
            (
                model.options.answer_outline_enabled,
                model.options.enabled,
                model.options.quick_prompts_enabled,
                model.options.grokbot_enabled,
                model.options.task_progress_enabled,
            )
        };
        let mut f = self.features.lock().await;
        let legacy = !f.main_managed();
        if (legacy && (!f.can_restore_missing || legacy_fixture))
            || f.main.target.is_some()
            || (f.main.pref.placement == "desktop" && !crate::panel::popout_supported())
        {
            return Ok(());
        }
        let board = if f.entries.contains_key("board") {
            false
        } else if let Some(enabled) = self.tasks.board_for_restore() {
            enabled
        } else {
            // Reminder sync owns the board. Retry adoption on the next heartbeat.
            return Ok(());
        };
        let terminology = !f.entries.contains_key("terms")
            && crate::terminology::library(&self.paths.root).is_ok_and(|v| !v.is_empty());
        let missing: Vec<_> = [
            ("outline", outline),
            ("next", next),
            ("prompts", prompts),
            ("board", board),
            (TASK_PROGRESS, progress),
            ("terms", terminology),
            ("bots", f.delegation_available(bots)),
            ("sites", self.web_library.enabled()),
        ]
        .into_iter()
        .filter(|(id, enabled)| *enabled && !f.entries.contains_key(*id))
        .map(|(id, _)| id)
        .collect();
        if missing.is_empty() {
            return Ok(());
        }
        let previous_main = f.main.pref.clone();
        let open = if legacy {
            f.main.pref.placement = if sidebar { "sidebar" } else { "overlay" }.into();
            f.main.pref.return_placement = f.main.pref.placement.clone();
            legacy_open
        } else {
            true
        };
        let placement = f.main.pref.placement.clone();
        let return_placement = f.main.pref.return_placement.clone();
        for id in &missing {
            f.entries.insert(
                (*id).into(),
                Entry::restored(Preference {
                    placement: placement.clone(),
                    return_placement: return_placement.clone(),
                    open,
                    ..Default::default()
                }),
            );
        }
        if let Err(error) = f.save(&self.paths) {
            f.main.pref = previous_main;
            for id in missing {
                f.entries.remove(id);
            }
            return Err(error);
        }
        Ok(())
    }
    pub(crate) async fn refresh_local_availability(&self, force: bool) {
        let _refresh = self.delegation_refresh.lock().await;
        let mut f = self.features.lock().await;
        if !force && f.local_checked.elapsed() < Duration::from_secs(3) {
            return;
        }
        f.local_checked = Instant::now();
        let revision = local_agents::AccessRevision::read();
        if !force && f.local_revision == revision {
            return;
        }
        f.local_revision = revision;
        let previous = f.local_access;
        let access = local_agents::Access::read();
        f.local_access = access;
        let enabled = access.local();
        let master = access.master_enabled();
        let master_changed = master != previous.master_enabled();
        if !master_changed && enabled == previous.local() {
            return;
        }
        let plugin_unavailable = matches!(
            access,
            local_agents::Access::Missing | local_agents::Access::Disabled
        );
        let already_open = f
            .entries
            .get("bots")
            .is_some_and(|e| (e.pref.open && e.closing.is_none()) || e.pending.is_some());
        drop(f);

        let bot_enabled = self.model.read().await.options.grokbot_enabled;
        let result = if !master {
            bots::stop().await;
            self.close_feature("bots").await
        } else if master_changed || (!bot_enabled && !plugin_unavailable) {
            if (enabled || bot_enabled) && !already_open {
                self.feature_request(json!({"op":"reveal","id":"bots"}))
                    .await
                    .map(|_| ())
            } else if !enabled && !bot_enabled {
                self.close_feature("bots").await
            } else {
                Ok(())
            }
        } else {
            Ok(())
        };
        if let Err(error) = result {
            tracing::warn!(%error, "无法更新 Agent 委派面板");
        }
        self.sync_desktop_settings(&json!({
            "agentDelegationEnabled": enabled,
            "agentDelegationMasterEnabled": master,
        }))
        .await;
    }
    pub async fn supervise_features(&self) {
        self.refresh_local_availability(false).await;
        let Some(_operation) = self.feature_operation.try_supervise() else {
            return;
        };
        if let Err(error) = self.restore_unregistered_main_features().await {
            tracing::warn!(%error, "无法接续已启用的主界面功能");
        }
        let mut f = self.features.lock().await;
        // 隐藏的 WebView 也可能完全停止响应。弹出不依赖它的 JS 定时器解锁来源。
        let group_limit = if f.main.target.as_deref() == Some("desktop") {
            Duration::from_secs(6)
        } else {
            Duration::from_secs(15)
        };
        if f.entries.values().any(|e| {
            e.pending
                .as_ref()
                .is_some_and(|p| p.grouped && p.started.elapsed() > group_limit)
        }) {
            f.cancel_group();
        }
        for e in f.entries.values_mut() {
            if e.closing
                .is_some_and(|started| started.elapsed() > Duration::from_secs(5))
            {
                e.closing = None;
                e.pref.open = false;
            }
        }
        f.cancel_pending(|_, p| p.started.elapsed() > Duration::from_secs(15));
        if f.main
            .child
            .as_mut()
            .is_some_and(|c| c.try_wait().ok().flatten().is_some())
        {
            f.main.child = None;
            f.cancel_group();
            for e in f.entries.values_mut() {
                if e.pref.placement == "desktop" {
                    e.pref.open = false;
                }
            }
            f.cancel_pending(|_, p| p.placement == "desktop");
            let _ = f.save(&self.paths);
        }
        if f.desktop_active() {
            let _ = f.ensure_desktop(&self.paths);
        } else {
            f.main.stop_active();
        }
        let bots_open = f
            .entries
            .get("bots")
            .is_some_and(|e| e.pref.open && e.closing.is_none());
        let delegation_enabled = f.local_access.master_enabled();
        drop(f);
        if !bots_open
            || !delegation_enabled
            || !self.model.read().await.options.grokbot_enabled
            || self.desktop_client().await.is_none()
        {
            bots::stop().await;
        }
        let active = self.edge_features_active().await;
        let mut surfaces = self.surfaces.lock().await;
        if active {
            if let Err(error) = surfaces.open(&self.paths, false) {
                tracing::warn!(%error,"无法恢复贴边窗口");
            }
        } else {
            surfaces.stop();
        }
    }
    pub async fn stop_features(&self) {
        bots::stop().await;
        self.surfaces.lock().await.stop();
        self.features.lock().await.main.stop();
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[tokio::test]
    async fn model_action_waits_for_supervision_and_keeps_commands_exclusive() {
        let operations = FeatureOperation::default();
        let supervising = operations.try_supervise().unwrap();
        assert!(operations.lock_action("outline").await.is_err());

        let action = operations.lock_action("model");
        tokio::pin!(action);
        assert!(futures_util::poll!(action.as_mut()).is_pending());
        assert!(operations.lock_action("model").await.is_err());
        let move_window = operations.lock();
        tokio::pin!(move_window);
        assert!(futures_util::poll!(move_window.as_mut()).is_pending());

        drop(supervising);
        let applying = action.await.unwrap();
        assert!(operations.try_supervise().is_none());
        assert!(futures_util::poll!(move_window.as_mut()).is_pending());
        drop(applying);

        let moving = move_window.await;
        assert!(operations.lock_action("model").await.is_err());
        assert!(operations.try_supervise().is_none());
        drop(moving);
        assert!(operations.try_supervise().is_some());
    }

    #[test]
    fn model_edge_restore_does_not_take_ownership_of_legacy_main() {
        let dir = tempfile::tempdir().unwrap();
        let paths = Paths::new(Some(dir.path().into())).unwrap();
        assert!(!Features::load(&paths).main_managed());
        std::fs::write(
            paths.root.join("model-control.json"),
            br#"{"enabled":true}"#,
        )
        .unwrap();
        let mut restored = Features::load(&paths);
        assert_eq!(restored.snapshot()["mainManaged"], false);
        assert!(restored.entries["model"].pref.open);
        restored.entries.get_mut("model").unwrap().pending = Some(Pending {
            placement: "sidebar".into(),
            owner: "target".into(),
            started: Instant::now(),
            source_ready: true,
            preview_read: false,
            target_ready: false,
            grouped: false,
            first_pin: false,
        });
        assert!(restored.main_managed());
        for (id, placement, expected) in [
            ("model", "edge", false),
            ("model", "sidebar", true),
            (GIT_HISTORY, "edge", false),
            (GIT_HISTORY, "sidebar", true),
            ("outline", "edge", true),
            ("next", "edge", true),
            ("board", "edge", true),
        ] {
            // Closed managed views still own their content; do not show a legacy duplicate.
            std::fs::write(
                paths.root.join("features.json"),
                json!({id: {"placement":placement,"open":false}}).to_string(),
            )
            .unwrap();
            assert_eq!(
                Features::load(&paths).main_managed(),
                expected,
                "{id}/{placement}"
            );
        }
    }
    pub(super) async fn app() -> (tempfile::TempDir, std::sync::Arc<App>) {
        let dir = tempfile::tempdir().unwrap();
        let app = App::new(
            Paths::new(Some(dir.path().into())).unwrap(),
            Default::default(),
            None,
            false,
        );
        (dir, app)
    }
    pub(super) async fn open(app: &App, id: &str) -> String {
        let state = app
            .feature_request(json!({"op":"move","id":id,"placement":"sidebar"}))
            .await
            .unwrap();
        let owner = state["features"]
            .as_array()
            .unwrap()
            .iter()
            .find(|e| e["id"] == id)
            .unwrap()["pending"]["owner"]
            .as_str()
            .unwrap()
            .to_owned();
        app.feature_request(json!({"op":"ready","id":id,"owner":owner}))
            .await
            .unwrap();
        owner
    }
    #[tokio::test]
    async fn progress_panel_only_edits_guidance_with_current_owner_and_revision() {
        let (_dir, app) = app().await;
        assert!(!app.tasks.board_enabled().await);
        assert!(
            app.feature_request(json!({"op":"move","id":TASK_PROGRESS}))
                .await
                .is_err()
        );
        let run = uuid::Uuid::new_v4().to_string();
        let report = json!({"action":"report","report":{
            "runId":run,"threadId":uuid::Uuid::new_v4().to_string(),"goal":"Inspect samples","module":"check",
            "title":"Check","step":"Read","next":"Inspect two","status":"running"
        }});
        let goal_database = _dir.path().join("goals_1.sqlite");
        crate::tasks::goal::test_goal(
            &goal_database,
            report["report"]["threadId"].as_str().unwrap(),
            &run,
            "active",
        );
        app.tasks.progress.use_test_goals(goal_database);
        app.tasks.progress.command(report.clone()).await.unwrap();
        let settings = app
            .save_settings(serde_json::from_value(json!({"taskProgressEnabled":true})).unwrap())
            .await
            .unwrap();
        assert!(settings.get("presentationError").is_none(), "{settings}");
        let state = app.feature_request(json!({"op":"state"})).await.unwrap();
        let entry = state["features"]
            .as_array()
            .unwrap()
            .iter()
            .find(|e| e["id"] == TASK_PROGRESS)
            .unwrap();
        let owner = &entry["pending"]["owner"];
        app.feature_request(json!({"op":"ready","id":TASK_PROGRESS,"owner":owner}))
            .await
            .unwrap();
        let read = json!({"op":"read","id":TASK_PROGRESS,"owner":owner});
        let detached = app.feature_request(read.clone()).await.unwrap();
        assert_eq!(detached["runs"], json!([]));
        crate::chat_project::tests::attach(
            &app,
            _dir.path(),
            report["report"]["threadId"].as_str().unwrap(),
        )
        .await;
        let projection = app.feature_request(read.clone()).await.unwrap();
        assert_eq!(projection["runs"][0]["runId"], run);
        assert!(projection.get("store").is_none());
        let action = |data: Value, owner: &Value| json!({"op":"action","id":TASK_PROGRESS,"owner":owner,"data":data});
        let guide = json!({"action":"set-guidance","scope":projection["scope"],"runId":run,"moduleId":"check","guidance":"Inspect one","deferred":true,"revision":projection["revision"]});
        assert!(app.feature_request(action(report, owner)).await.is_err());
        assert!(
            app.feature_request(action(guide.clone(), &json!("old")))
                .await
                .is_err()
        );
        let updated = app
            .feature_request(action(guide.clone(), owner))
            .await
            .unwrap();
        assert_eq!(
            updated["runs"][0]["modules"][0]["next"],
            json!({"title":"Inspect one","deferred":true,"edited":true})
        );
        assert!(
            app.feature_request(action(guide.clone(), owner))
                .await
                .is_err()
        );
        app.save_settings(serde_json::from_value(json!({"taskProgressEnabled":false})).unwrap())
            .await
            .unwrap();
        assert!(app.feature_request(read).await.is_err());
        assert!(app.feature_request(action(guide, owner)).await.is_err());
        assert!(!app.tasks.board_enabled().await);
    }

    #[tokio::test]
    async fn embedded_projection_checks_each_owner_and_placement() {
        let (_dir, app) = app().await;
        let owner = open(&app, "outline").await;
        let state = app
            .feature_request(json!({"op":"state","projections":[
                {"id":"outline","owner":"stale"}, {"id":"outline","owner":owner},
                {"id":"next","owner":owner}, {"id":"board","owner":owner}
            ]}))
            .await
            .unwrap();
        let projection = &state["projection"];
        assert_eq!(
            projection["placements"],
            json!([null, "sidebar", null, null])
        );
        assert_eq!(
            projection["appearances"]["sidebar"],
            app.surface_appearance("sidebar").await
        );
        assert!(projection["snapshot"].is_null()); // 无宿主连接
        let entries = json!([{"id":"next","owner":"old","open":true,"placement":"desktop",
            "pending":{"ready":true,"owner":"new","placement":"overlay"}}]);
        let reads = [
            json!({"id":"next","owner":"old"}),
            json!({"id":"next","owner":"new"}),
        ];
        assert_eq!(
            app.embedded_projection(&entries, &reads).await.unwrap()["placements"],
            json!([null, "overlay"])
        );
    }

    #[tokio::test]
    async fn layout_survives_reload_rejects_stale_owner_and_resets_from_settings() {
        let (_dir, app) = app().await;
        let owner = open(&app, "outline").await;
        let layout = json!({"axis":"vertical","groups":[{"ids":["outline","board"],"active":"outline","weight":1.0}]});
        app.feature_request(json!({"op":"layout","id":"outline","owner":owner,"placement":"sidebar","layout":layout})).await.unwrap();
        assert_eq!(
            Features::load(&app.paths).snapshot()["layouts"]["sidebar"],
            layout
        );
        assert!(app.feature_request(json!({"op":"layout","id":"outline","owner":"old","placement":"sidebar","layout":layout})).await.is_err());
        let prefs = app.appearance().await;
        app.save_appearance(json!({"expectedRevision":prefs.revision,"ui":{"dockLayout":{"group":"tabs","active":"outline","mode":"auto","first":"outline","verticalRatio":0.45,"horizontalRatio":0.4}}})).await.unwrap();
        assert!(app.feature_state().await["layouts"]["sidebar"].is_null());
        assert!(Features::load(&app.paths).snapshot()["layouts"]["sidebar"].is_null());
    }

    #[tokio::test]
    async fn settings_layout_preserves_four_features_and_rejects_concurrent_changes() {
        let (_dir, app) = app().await;
        let before = app.appearance().await;
        let layout = json!({"axis":"horizontal","groups":[{"ids":["outline","board"],"active":"board","weight":0.6},{"ids":["next","model"],"active":"model","weight":0.4}]});
        app.feature_request(
            json!({"op":"main-layout","placement":"sidebar","expectedLayout":null,"layout":layout}),
        )
        .await
        .unwrap();
        assert_eq!(
            Features::load(&app.paths).snapshot()["layouts"]["sidebar"],
            layout
        );
        assert_eq!(
            serde_json::to_value(app.appearance().await).unwrap(),
            serde_json::to_value(before).unwrap()
        );
        assert!(
            app.feature_state().await["features"]
                .as_array()
                .unwrap()
                .is_empty()
        );
        assert!(app.feature_request(json!({"op":"main-layout","placement":"sidebar","expectedLayout":null,"layout":layout})).await.is_err());
        assert!(app.feature_request(json!({"op":"main-layout","placement":"sidebar","expectedLayout":layout,"layout":{"axis":"vertical","groups":[]}})).await.is_err());
        app.feature_request(
            json!({"op":"main-layout","placement":"desktop","expectedLayout":null,"layout":layout}),
        )
        .await
        .unwrap();
        assert_eq!(
            Features::load(&app.paths).snapshot()["layouts"]["sidebar"],
            layout
        );
        // JavaScript serializes integral weights as 1, while Rust writes f64 as 1.0.
        let tabs = json!({"axis":"auto","groups":[{"ids":["outline","next","board","model"],"active":"board","weight":1}]});
        app.feature_request(
            json!({"op":"main-layout","placement":"sidebar","expectedLayout":layout,"layout":tabs}),
        )
        .await
        .unwrap();
        app.feature_request(
            json!({"op":"main-layout","placement":"sidebar","expectedLayout":tabs,"layout":layout}),
        )
        .await
        .unwrap();
        let owner = open(&app, "outline").await;
        assert!(app.feature_request(json!({"op":"layout","id":"outline","owner":owner,"placement":"sidebar","expectedLayout":tabs,"layout":tabs})).await.is_err());
        app.feature_request(json!({"op":"layout","id":"outline","owner":owner,"placement":"sidebar","expectedLayout":layout,"layout":tabs})).await.unwrap();
    }

    #[tokio::test]
    async fn all_feature_rows_can_persist_collapsed_and_reopen() {
        let (_dir, app) = app().await;
        let rows: Vec<Value> = IDS
            .iter()
            .map(|id| json!({"ids":[id],"active":id,"weight":1.0,"collapsed":true}))
            .collect();
        let layout = json!({"axis":"vertical","groups":rows});
        for placement in ["sidebar", "overlay", "desktop"] {
            app.feature_request(json!({"op":"main-layout","placement":placement,"expectedLayout":null,"layout":layout})).await.unwrap();
            assert_eq!(
                Features::load(&app.paths).snapshot()["layouts"][placement],
                layout
            );
            let mut reopened = layout.clone();
            reopened["groups"][0]
                .as_object_mut()
                .unwrap()
                .remove("collapsed");
            app.feature_request(json!({"op":"main-layout","placement":placement,"expectedLayout":layout,"layout":reopened})).await.unwrap();
            assert_eq!(
                Features::load(&app.paths).snapshot()["layouts"][placement],
                reopened
            );
            assert!(app.feature_request(json!({"op":"main-layout","placement":placement,"expectedLayout":layout,"layout":layout})).await.is_err());
        }
    }

    #[tokio::test]
    async fn nested_layout_round_trips_and_rejects_duplicate_leaves() {
        let (_dir, app) = app().await;
        let layout = json!({"axis":"vertical","groups":[
            {"ids":["outline"],"active":"outline","weight":1.0},
            {"axis":"horizontal","weight":1.0,"groups":[
                {"ids":["board"],"active":"board","weight":1.0},
                {"ids":["next","model"],"active":"next","weight":1.0}
            ]}
        ]});
        app.feature_request(
            json!({"op":"main-layout","placement":"sidebar","expectedLayout":null,"layout":layout}),
        )
        .await
        .unwrap();
        assert_eq!(
            Features::load(&app.paths).snapshot()["layouts"]["sidebar"],
            layout
        );
        let mut duplicate = layout.clone();
        duplicate["groups"][1]["groups"][0]["ids"] = json!(["outline"]);
        duplicate["groups"][1]["groups"][0]["active"] = json!("outline");
        assert!(app.feature_request(json!({"op":"main-layout","placement":"sidebar","expectedLayout":layout,"layout":duplicate})).await.is_err());
        let mut invalid = layout.clone();
        invalid["groups"][1]["weight"] = json!(0);
        assert!(app.feature_request(json!({"op":"main-layout","placement":"sidebar","expectedLayout":layout,"layout":invalid})).await.is_err());
        assert_eq!(
            Features::load(&app.paths).snapshot()["layouts"]["sidebar"],
            layout
        );
        // Settings can still replace a nested layout with the original flat contract.
        let flat = json!({"axis":"auto","groups":[{"ids":["outline","board","next","model"],"active":"outline","weight":1.0}]});
        app.feature_request(
            json!({"op":"main-layout","placement":"sidebar","expectedLayout":layout,"layout":flat}),
        )
        .await
        .unwrap();
        assert_eq!(
            Features::load(&app.paths).snapshot()["layouts"]["sidebar"],
            flat
        );
    }

    #[tokio::test]
    async fn independent_owners_reject_late_actions_and_preserve_transient_drafts() {
        let (_dir, app) = app().await;
        let owner = open(&app, "outline").await;
        let next = open(&app, "next").await;
        let view = json!({"top":143,"draft":"private transient text"});
        let state = app
            .feature_request(
                json!({"op":"move","id":"outline","placement":"overlay","owner":owner,"view":view}),
            )
            .await
            .unwrap();
        let pending = state["features"]
            .as_array()
            .unwrap()
            .iter()
            .find(|e| e["id"] == "outline")
            .unwrap()["pending"]["owner"]
            .as_str()
            .unwrap()
            .to_owned();
        assert!(app.feature_request(json!({"op":"action","id":"outline","owner":owner,"data":{"kind":"outline-refresh"}})).await.is_err());
        assert!(
            app.feature_request(json!({"op":"ready","id":"outline","owner":"stale"}))
                .await
                .is_err()
        );
        app.feature_request(json!({"op":"ready","id":"outline","owner":pending}))
            .await
            .unwrap();
        let pending_next = state["features"]
            .as_array()
            .unwrap()
            .iter()
            .find(|e| e["id"] == "next")
            .unwrap()["pending"]["owner"]
            .as_str()
            .unwrap()
            .to_owned();
        assert_eq!(
            app.features.lock().await.entries["outline"].owner,
            owner,
            "one ready target cannot commit a partial move"
        );
        app.feature_request(json!({"op":"handoff","id":"next","owner":next,"pendingOwner":pending_next,"view":{"top":25}})).await.unwrap();
        app.feature_request(json!({"op":"ready","id":"next","owner":pending_next}))
            .await
            .unwrap();
        let next = pending_next;
        assert!(
            app.feature_request(json!({"op":"save","id":"outline","owner":owner,"view":{}}))
                .await
                .is_err()
        );
        app.feature_request(json!({"op":"close","id":"outline","owner":pending}))
            .await
            .unwrap();
        app.feature_request(json!({"op":"save","id":"next","owner":next,"view":{"top":25}}))
            .await
            .unwrap();
        let state = app.feature_state().await;
        let outline = state["features"]
            .as_array()
            .unwrap()
            .iter()
            .find(|e| e["id"] == "outline")
            .unwrap();
        assert_eq!(outline["view"], view);
        let saved = std::fs::read_to_string(app.paths.root.join("features.json")).unwrap();
        assert!(!saved.contains("private transient text"));
        let cold = Features::load(&app.paths).snapshot();
        assert_eq!(cold["features"][0]["view"], json!({}));
    }
    #[tokio::test]
    async fn repeated_main_placement_joins_existing_handoff_without_replacing_owners() {
        let (_dir, app) = app().await;
        let owner = open(&app, "outline").await;
        let request = json!({"op":"main-placement","placement":"overlay"});
        let initial = app.feature_request(request.clone()).await.unwrap();
        let target = initial["features"][0]["pending"]["owner"].clone();
        assert_eq!(initial["features"][0]["owner"], owner);
        for _ in 0..3 {
            assert_eq!(app.feature_request(request.clone()).await.unwrap(), initial);
        }
        assert!(
            app.feature_request(json!({"op":"main-placement","placement":"sidebar"}))
                .await
                .is_err(),
            "a different request must not replace the in-flight handoff"
        );
        app.feature_request(json!({"op":"handoff","id":"outline","owner":owner,"pendingOwner":target,"view":{"top":72}}))
            .await
            .unwrap();
        app.feature_request(json!({"op":"ready","id":"outline","owner":target}))
            .await
            .unwrap();
        let completed = app.feature_request(request).await.unwrap();
        assert!(completed["pendingPlacement"].is_null());
        assert_eq!(completed["mainPlacement"], "overlay");
        assert_eq!(completed["features"][0]["owner"], target);
        assert_eq!(completed["features"][0]["view"]["top"], 72);
        assert!(
            app.feature_request(json!({"op":"save","id":"outline","owner":owner,"view":{}}))
                .await
                .is_err(),
            "joining a handoff does not weaken stale owner protection"
        );
    }
    #[tokio::test]
    async fn reminder_sync_does_not_hold_the_workspace_heartbeat() {
        let (_dir, app) = app().await;
        let mut tasks = app.tasks.inner.lock().await;
        tasks.store.board_enabled = true;
        tokio::time::timeout(Duration::from_secs(1), app.supervise_features())
            .await
            .expect("the board is busy; other supervision must continue");
        assert!(!app.feature_managed("board").await);
        drop(tasks);
        app.supervise_features().await;
        assert!(app.feature_managed("board").await);
    }
    #[tokio::test]
    async fn external_move_waits_for_source_and_timeout_retains_original_owner() {
        let (_dir, app) = app().await;
        let owner = open(&app, "outline").await;
        let state = app
            .feature_request(json!({"op":"move","id":"outline","placement":"overlay"}))
            .await
            .unwrap();
        let dest = state["features"][0]["pending"]["owner"]
            .as_str()
            .unwrap()
            .to_owned();
        assert!(
            app.feature_request(json!({"op":"ready","id":"outline","owner":dest}))
                .await
                .is_err()
        );
        app.feature_request(json!({"op":"handoff","id":"outline","owner":owner,"pendingOwner":dest,"view":{"top":72}}))
            .await
            .unwrap();
        app.features
            .lock()
            .await
            .entries
            .get_mut("outline")
            .unwrap()
            .pending
            .as_mut()
            .unwrap()
            .started = Instant::now() - Duration::from_secs(20);
        app.supervise_features().await;
        let state = app.feature_state().await;
        assert_eq!(state["features"][0]["owner"], owner);
        assert_eq!(state["features"][0]["view"]["top"], 72);
        assert!(state["features"][0]["pending"].is_null());
        assert!(
            app.feature_request(json!({"op":"ready","id":"outline","owner":dest}))
                .await
                .is_err()
        );
    }
    #[tokio::test]
    async fn managed_main_recovers_enabled_missing_members_and_preserves_closed_views() {
        let (_dir, app) = app().await;
        app.model.write().await.options.enabled = true;
        app.tasks.inner.lock().await.store.board_enabled = true;
        let owner = open(&app, "outline").await;
        let layout =
            json!({"axis":"auto","groups":[{"ids":["outline"],"active":"outline","weight":1.0}]});
        app.feature_request(json!({"op":"layout","id":"outline","owner":owner,"placement":"sidebar","layout":layout})).await.unwrap();
        app.supervise_features().await;
        let restored = Features::load(&app.paths);
        for id in ["outline", "next", "board"] {
            assert!(restored.entries[id].pref.open);
            assert_eq!(restored.entries[id].pref.placement, "sidebar");
        }
        assert_eq!(restored.snapshot()["layouts"]["sidebar"], layout);
        assert_eq!(app.features.lock().await.entries["outline"].owner, owner);
        app.close_feature("next").await.unwrap();
        app.supervise_features().await;
        assert!(!Features::load(&app.paths).entries["next"].pref.open);
        assert!(app.features.lock().await.entries["next"].closing.is_some());
    }
    #[tokio::test]
    async fn enabling_missing_main_member_and_opening_board_use_shared_surface() {
        let (_dir, app) = app().await;
        app.model.write().await.options.enabled = false;
        app.tasks.inner.lock().await.store.board_enabled = false;
        open(&app, "outline").await;
        app.supervise_features().await;
        assert!(!app.feature_managed("next").await);
        assert!(!app.feature_managed("board").await);
        app.model.write().await.options.enabled = true;
        app.set_feature_enabled("next", true).await.unwrap();
        assert!(app.features.lock().await.entries["next"].pending.is_some());
        app.tasks.inner.lock().await.store.board_enabled = true;
        app.task_command(json!({"op":"open"})).await.unwrap();
        assert!(app.features.lock().await.entries["board"].pending.is_some());
        assert!(!app.tasks.window_open().await);
    }
    #[tokio::test]
    async fn first_board_migration_keeps_existing_window_until_user_handles_draft() {
        let (_dir, app) = app().await;
        {
            let mut tasks = app.tasks.inner.lock().await;
            tasks.store.board_enabled = true;
            tasks.window = Some(
                std::process::Command::new("/bin/sleep")
                    .arg("60")
                    .spawn()
                    .unwrap(),
            );
        }
        let result = app
            .feature_request(json!({"op":"move","id":"board","placement":"sidebar"}))
            .await;
        assert!(result.unwrap_err().to_string().contains("保存草稿"));
        assert!(app.tasks.window_open().await);
        assert!(!app.feature_managed("board").await);
        open(&app, "outline").await;
        app.supervise_features().await;
        assert!(!app.feature_managed("board").await);
        assert!(app.tasks.window_open().await);
        app.tasks.close_window().await;
        open(&app, "board").await;
    }
    #[tokio::test]
    async fn quick_prompt_editor_checks_owner_revision_and_scope() {
        let (_dir, app) = app().await;
        let owner = open(&app, "next").await;
        let before = app.settings().await;
        let data = json!({"quickPrompts":[{"label":"解释","prompt":"解释刚才的概念"}],"expectedRevision":before["configurationRevision"]});
        assert!(app.feature_request(json!({"op":"action","id":"next","owner":"stale-owner","action":"quick-prompts","data":data})).await.is_err());
        for bad in [
            json!({"quickPrompts":[]}),
            json!({"quickPrompts":[],"expectedRevision":before["configurationRevision"],"model":"other"}),
        ] {
            assert!(app.save_quick_prompts(bad).await.is_err());
        }
        let saved = app.feature_request(json!({"op":"action","id":"next","owner":owner,"action":"quick-prompts","data":data})).await.unwrap();
        assert_eq!(saved["quickPrompts"][0]["prompt"], "解释刚才的概念");
        assert_eq!(saved["generationRevision"], before["generationRevision"]);
        assert_eq!(saved["model"], before["model"]);
        assert!(app.feature_request(json!({"op":"action","id":"next","owner":owner,"action":"quick-prompts","data":data})).await.is_err());
        assert_eq!(
            app.paths.load().unwrap().stepwise.quick_prompts[0].label,
            "解释"
        );
        app.model.write().await.options.enabled = false;
        assert!(app.feature_request(json!({"op":"action","id":"next","owner":owner,"action":"quick-prompts","data":{"quickPrompts":[],"expectedRevision":saved["configurationRevision"]}})).await.is_err());
    }

    #[tokio::test]
    async fn legacy_embedded_workbench_keeps_placement_and_open_intent() {
        for (mode, placement, open, next, prompts) in [
            ("capsule", "overlay", true, true, true),
            ("workbench", "sidebar", false, true, false),
            ("capsule", "overlay", false, false, true),
        ] {
            let (_dir, app) = app().await;
            {
                let mut model = app.model.write().await;
                model.options.enabled = next;
                model.options.quick_prompts_enabled = prompts;
            }
            {
                let mut panel = app.panel.lock().await;
                panel.prefs.ui.layout_mode = mode.into();
                panel.prefs.ui.open = if mode == "capsule" { open } else { !open };
                panel.prefs.ui.dock_open = if mode == "workbench" { open } else { !open };
            }
            assert!(!app.main_features_managed().await);
            app.restore_unregistered_main_features().await.unwrap();
            let restored = Features::load(&app.paths);
            assert_eq!(restored.main.pref.placement, placement);
            assert!(restored.main_managed());
            for (id, enabled) in [("outline", true), ("next", next), ("prompts", prompts)] {
                if enabled {
                    assert_eq!(restored.entries[id].pref.placement, placement);
                    assert_eq!(restored.entries[id].pref.open, open);
                } else {
                    assert!(!restored.entries.contains_key(id));
                }
            }
        }
    }

    #[tokio::test]
    async fn automatic_adoption_does_not_replace_unreadable_feature_preferences() {
        let dir = tempfile::tempdir().unwrap();
        let paths = Paths::new(Some(dir.path().into())).unwrap();
        let path = paths.root.join("features.json");
        let contents = b"{invalid";
        std::fs::write(&path, contents).unwrap();
        let app = App::new(paths, Default::default(), None, false);
        app.restore_unregistered_main_features().await.unwrap();
        assert!(!app.main_features_managed().await);
        assert_eq!(std::fs::read(path).unwrap(), contents);
    }

    #[tokio::test]
    async fn legacy_next_preferences_do_not_open_disabled_quick_phrases() {
        let dir = tempfile::tempdir().unwrap();
        let paths = Paths::new(Some(dir.path().into())).unwrap();
        std::fs::write(
            paths.root.join("features.json"),
            br#"{"next":{"placement":"edge","open":true}}"#,
        )
        .unwrap();
        for enabled in [false, true] {
            let mut config = crate::config::Config::default();
            config.stepwise.quick_prompts_enabled = enabled;
            let app = App::new(paths.clone(), config, None, false);
            let features = app.features.lock().await;
            assert!(features.entries["next"].pref.open);
            if enabled {
                assert!(features.entries["prompts"].pref.open);
                assert_eq!(features.entries["prompts"].pref.placement, "edge");
            } else {
                assert!(!features.entries.contains_key("prompts"));
            }
        }
    }

    #[tokio::test]
    async fn independent_prompts_edit_without_stepwise_and_reject_generation() {
        let (_dir, app) = app().await;
        app.save_settings(serde_json::from_value(json!({"enabled": false})).unwrap())
            .await
            .unwrap();
        let owner = open(&app, "prompts").await;
        let before = app.settings().await;
        let saved = app.feature_request(json!({"op":"action","id":"prompts","owner":owner,"action":"quick-prompts","data":{"quickPrompts":[{"label":"继续","prompt":"继续处理"}],"expectedRevision":before["configurationRevision"]}})).await.unwrap();
        assert_eq!(saved["generationRevision"], before["generationRevision"]);
        assert_eq!(saved["enabled"], false);
        assert!(
            app.feature_request(
                json!({"op":"action","id":"prompts","owner":owner,"data":{"kind":"generate"}})
            )
            .await
            .unwrap_err()
            .to_string()
            .contains("不属于")
        );
        app.model.write().await.options.quick_prompts_enabled = false;
        assert!(app.feature_request(json!({"op":"action","id":"prompts","owner":owner,"action":"quick-prompts","data":{"quickPrompts":[],"expectedRevision":saved["configurationRevision"]}})).await.is_err());
    }

    #[tokio::test]
    async fn disabled_features_reject_actions_and_keep_view_state() {
        let (_dir, app) = app().await;
        app.model_control.lock().await.preferences.enabled = true;
        let model_owner = open(&app, "model").await;
        app.model_control.lock().await.preferences.enabled = false;
        assert!(
            app.feature_request(
                json!({"op":"action","id":"model","owner":model_owner,"action":"refresh"})
            )
            .await
            .unwrap_err()
            .to_string()
            .contains("停用")
        );
        for (id, kind) in [("next", "quick-fill"), ("outline", "outline-refresh")] {
            {
                let mut model = app.model.write().await;
                model.options.enabled = true;
                model.options.answer_outline_enabled = true;
            }
            let owner = open(&app, id).await;
            {
                let mut model = app.model.write().await;
                model.options.enabled = false;
                model.options.answer_outline_enabled = false;
            }
            let result = app
                .feature_request(json!({
                    "op":"action", "id":id, "owner":owner, "data":{"kind":kind,"index":0}
                }))
                .await;
            assert!(result.unwrap_err().to_string().contains("功能已停用"));
            app.feature_request(json!({"op":"save","id":id,"owner":owner,"view":{"top":42}}))
                .await
                .unwrap();
            assert_eq!(app.features.lock().await.entries[id].view["top"], 42);
        }
    }
    #[tokio::test]
    async fn model_view_saves_cli_pins_without_changing_groups_or_other_cli_preferences() {
        let (_dir, app) = app().await;
        app.model_control.lock().await.preferences = serde_json::from_value(json!({
            "enabled":true,
            "pinned":["shared"],
            "presets":[{"id":"legacy","name":"来源未知","selection":{"model":"shared","reasoning":"high","speed":"standard"}}],
            "agentOrganizations":{
                "antigravity":{
                    "groups":[{"id":"work","name":"工作"}],
                    "modelOverrides":{"shared":{"manufacturer":"Google","groupId":"work"}},
                    "groupOrder":["custom:work"]
                }
            }
        })).unwrap();
        let owner = open(&app, "model").await;
        let before = app.model_control.lock().await.preferences.clone();
        let revision = app.model_control.lock().await.revision;
        let mut organizations = serde_json::to_value(&before.agent_organizations).unwrap();
        organizations["antigravity"]["pinned"] = json!(["shared"]);
        let saved = app
            .feature_request(json!({
                "op":"action","id":"model","owner":owner,"action":"preferences",
                "data":{"revision":revision,"patch":{"agentOrganizations":organizations}}
            }))
            .await
            .unwrap();
        let preferences = app.model_control.lock().await.preferences.clone();
        assert_eq!(preferences.pinned, before.pinned);
        assert_eq!(preferences.presets, before.presets);
        assert_eq!(
            preferences.agent_organizations["antigravity"].pinned,
            vec!["shared"]
        );
        assert_eq!(
            preferences.agent_organizations["antigravity"].groups,
            before.agent_organizations["antigravity"].groups
        );
        let revision = saved["revision"].as_u64().unwrap();
        let mut invalid = organizations.clone();
        invalid["antigravity"]["groups"][0]["name"] = json!("不允许改名");
        let mut unknown = organizations.clone();
        unknown["antigravity"]["enabled"] = json!(false);
        for (lease, version, replacement) in [
            ("stale", revision, organizations.clone()),
            (owner.as_str(), revision - 1, organizations.clone()),
            (owner.as_str(), revision, invalid),
            (owner.as_str(), revision, unknown),
            (owner.as_str(), revision, json!({})),
        ] {
            assert!(
                app.feature_request(json!({
                    "op":"action","id":"model","owner":lease,"action":"preferences",
                    "data":{"revision":version,"patch":{"agentOrganizations":replacement}}
                }))
                .await
                .is_err()
            );
        }
        assert_eq!(app.model_control.lock().await.preferences, preferences);
        organizations["antigravity"]["pinned"] = json!([]);
        app.feature_request(json!({
            "op":"action","id":"model","owner":owner,"action":"preferences",
            "data":{"revision":revision,"patch":{"agentOrganizations":organizations}}
        }))
        .await
        .unwrap();
        let persisted: crate::model_control::Preferences = serde_json::from_slice(
            &std::fs::read(app.paths.root.join("model-control.json")).unwrap(),
        )
        .unwrap();
        assert_eq!(persisted, before);
    }

    #[tokio::test]
    async fn edge_model_columns_follow_the_saved_preference_revision() {
        let dir = tempfile::tempdir().unwrap();
        let paths = Paths::new(Some(dir.path().into())).unwrap();
        std::fs::write(
            paths.root.join("model-control.json"),
            br#"{"enabled":true}"#,
        )
        .unwrap();
        let app = App::new(paths, Default::default(), None, false);
        let saved = app
            .model_control_preferences(
                json!({"revision":1,"patch":{"hiddenReasoningLevels":["low"],"showPersistent":false}}),
            )
            .await
            .unwrap();
        let state = app.feature_request(json!({"op":"state"})).await.unwrap();
        let entry = state["features"]
            .as_array()
            .unwrap()
            .iter()
            .find(|e| e["id"] == "model")
            .unwrap();
        assert_eq!(
            entry["modelColumns"],
            json!({"revision":saved["revision"],"hiddenReasoningLevels":["low"],"showPersistent":false})
        );
    }
    #[tokio::test]
    async fn model_view_order_saves_through_owner_guard_and_rejects_invalid_updates() {
        let (_dir, app) = app().await;
        app.model_control.lock().await.preferences.enabled = true;
        let owner = open(&app, "model").await;
        let revision = app.model_control.lock().await.revision;
        let result = app.feature_request(json!({"op":"action","id":"model","owner":owner,"action":"preferences","data":{"revision":revision,"patch":{"modelOrder":["b","a"],"expandedGroups":["vendor:OpenAI","custom:work"]}}})).await.unwrap();
        assert_eq!(result["preferences"]["modelOrder"], json!(["b", "a"]));
        let saved: Value = serde_json::from_slice(
            &std::fs::read(app.paths.root.join("model-control.json")).unwrap(),
        )
        .unwrap();
        assert_eq!(saved["modelOrder"], json!(["b", "a"]));
        assert_eq!(
            saved["expandedGroups"],
            json!(["vendor:OpenAI", "custom:work"])
        );
        for (lease, patch, revision) in [
            ("stale", json!({"modelOrder":["a","b"]}), revision + 1),
            (
                owner.as_str(),
                json!({"modelOrder":["a","a"]}),
                revision + 1,
            ),
            (owner.as_str(), json!({"enabled":false}), revision + 1),
            (
                owner.as_str(),
                json!({"expandedGroups":["unknown","unknown"]}),
                revision + 1,
            ),
            (owner.as_str(), json!({"groups":[]}), revision + 1),
            (owner.as_str(), json!({"modelOverrides":{}}), revision + 1),
            (owner.as_str(), json!({"modelOrder":["a","b"]}), revision),
        ] {
            assert!(app.feature_request(json!({"op":"action","id":"model","owner":lease,"action":"preferences","data":{"revision":revision,"patch":patch}})).await.is_err());
        }
        assert_eq!(
            app.model_control.lock().await.preferences.model_order,
            Some(vec!["b".into(), "a".into()])
        );
    }
    #[tokio::test]
    async fn feature_switch_closes_only_its_view_and_reopens_saved_placement() {
        let (_dir, app) = app().await;
        let owner = open(&app, "outline").await;
        let next_owner = open(&app, "next").await;
        app.close_feature("outline").await.unwrap();
        assert!(!Features::load(&app.paths).entries["outline"].pref.open);
        app.set_feature_enabled("outline", true).await.unwrap();
        assert!(Features::load(&app.paths).entries["outline"].pref.open);
        assert!(
            app.feature_request(
                json!({"op":"disable-ready","id":"outline","owner":owner,"view":{}})
            )
            .await
            .is_err()
        );
        let generation = app.settings().await["generationRevision"].clone();
        app.save_settings(serde_json::from_value(json!({"answerOutlineEnabled":false})).unwrap())
            .await
            .unwrap();
        assert_eq!(app.settings().await["generationRevision"], generation);
        assert!(
            app.features.lock().await.entries["outline"]
                .closing
                .is_some()
        );
        app.feature_request(
            json!({"op":"disable-ready","id":"outline","owner":owner,"view":{"top":42}}),
        )
        .await
        .unwrap();
        {
            let f = app.features.lock().await;
            assert!(!f.entries["outline"].pref.open);
            assert!(f.entries["next"].pref.open);
            assert_eq!(f.entries["next"].owner, next_owner);
        }
        assert!(
            app.feature_request(json!({"op":"reveal","id":"outline"}))
                .await
                .is_err()
        );
        app.feature_request(json!({"op":"save","id":"outline","owner":owner,"view":{"top":42}}))
            .await
            .unwrap();
        assert!(
            app.feature_request(json!({"op":"save","id":"outline","owner":"stale","view":{}}))
                .await
                .is_err()
        );
        app.save_settings(serde_json::from_value(json!({"answerOutlineEnabled":true})).unwrap())
            .await
            .unwrap();
        let f = app.features.lock().await;
        assert_eq!(f.entries["outline"].view["top"], 42);
        assert_eq!(
            f.entries["outline"].pending.as_ref().unwrap().placement,
            "sidebar"
        );
        assert!(f.entries["next"].pref.open);
    }
    #[tokio::test]
    async fn disable_captures_desktop_draft_before_exit_and_reports_reopen_failure() {
        let (_dir, app) = app().await;
        let owner = open(&app, "outline").await;
        {
            let mut f = app.features.lock().await;
            f.entries.get_mut("outline").unwrap().pref.placement = "desktop".into();
            f.main.child = Some(WindowProcess::Standalone(
                Command::new("/bin/sleep").arg("60").spawn().unwrap(),
            ));
        }
        app.save_settings(serde_json::from_value(json!({"answerOutlineEnabled":false})).unwrap())
            .await
            .unwrap();
        assert!(
            app.features
                .lock()
                .await
                .main
                .child
                .as_mut()
                .unwrap()
                .try_wait()
                .unwrap()
                .is_none()
        );
        app.feature_request(json!({"op":"disable-ready","id":"outline","owner":owner,"view":{"draft":"latest unsaved input"}})).await.unwrap();
        {
            let mut f = app.features.lock().await;
            assert!(f.main.child.is_none());
            assert_eq!(f.entries["outline"].view["draft"], "latest unsaved input");
            f.main.target = Some("overlay".into());
        }
        let result = app
            .save_settings(serde_json::from_value(json!({"answerOutlineEnabled":true})).unwrap())
            .await
            .unwrap();
        assert_eq!(result["answerOutlineEnabled"], true);
        assert!(
            result["presentationError"]
                .as_str()
                .unwrap()
                .contains("窗口更新失败")
        );
        assert_eq!(
            result["configurationRevision"],
            app.settings().await["configurationRevision"]
        );
    }
    #[tokio::test]
    async fn placement_validation_and_feature_scopes_do_not_enable_business() {
        let (_dir, app) = app().await;
        for (id, placement) in [
            ("outline", "invalid"),
            ("unknown", "sidebar"),
            ("board", "sidebar"),
            ("model", "sidebar"),
        ] {
            assert!(
                app.feature_request(json!({"op":"move","id":id,"placement":placement}))
                    .await
                    .is_err()
            );
        }
        let owner = open(&app, "outline").await;
        assert!(
            app.feature_request(
                json!({"op":"action","id":"outline","owner":owner,"data":{"kind":"fill"}})
            )
            .await
            .is_err()
        );
        assert!(
            app.model_control_apply(json!({}))
                .await
                .unwrap_err()
                .to_string()
                .contains("停用")
        );
        assert!(!app.tasks.board_enabled().await);
    }
    #[tokio::test]
    async fn main_group_cancel_is_atomic_and_leaves_edge_and_closed_features_alone() {
        // Interleave two ordered pairs: 0/2 flush the source, 1/3 acknowledge the target.
        for order in [
            [0, 1, 2, 3],
            [0, 2, 1, 3],
            [0, 2, 3, 1],
            [2, 3, 0, 1],
            [2, 0, 3, 1],
            [2, 0, 1, 3],
        ] {
            for cut in 0..=4 {
                for origin in ["sidebar", "desktop"] {
                    exercise_group_return(origin, order, cut).await;
                }
            }
        }
    }

    async fn exercise_group_return(origin: &str, order: [usize; 4], cut: usize) {
        let (dir, app) = app().await;
        let a = open(&app, "outline").await;
        let b = open(&app, "next").await;
        {
            let mut f = app.features.lock().await;
            f.main.pref.placement = origin.into();
            if origin == "desktop" {
                f.main.lease = "fixture-window".into();
                for entry in f.entries.values_mut() {
                    entry.pref.placement = origin.into();
                }
            }
            f.entries.insert(
                "model".into(),
                Entry {
                    pref: Preference {
                        placement: "edge".into(),
                        open: true,
                        ..Default::default()
                    },
                    owner: "edge-owner".into(),
                    view: json!({"modelSearch":"kept"}),
                    pending: None,
                    reveal: 1,
                    closing: None,
                },
            );
            f.entries.insert(
                "board".into(),
                Entry {
                    pref: Preference::default(),
                    owner: "closed-owner".into(),
                    view: json!({"draft":"kept"}),
                    pending: None,
                    reveal: 1,
                    closing: None,
                },
            );
        }
        let owners = [a, b];
        let ids = ["outline", "next"];
        let request = json!({"op":"main-placement","placement":"overlay"});
        let mut state = app.feature_request(request.clone()).await.unwrap();
        let pending = |state: &Value| {
            ids.map(|id| {
                state["features"]
                    .as_array()
                    .unwrap()
                    .iter()
                    .find(|e| e["id"] == id)
                    .unwrap()["pending"]["owner"]
                    .as_str()
                    .unwrap()
                    .to_owned()
            })
        };
        let mut targets = pending(&state);
        let mut drafts = [Value::Null, Value::Null];
        // After cancellation retry with fresh target owners. Old replies cannot write drafts or commit.
        for (step, event) in order.into_iter().enumerate() {
            if step == cut {
                let cancelled = targets;
                app.feature_request(json!({"op":"cancel-move","id":ids[1],"owner":owners[1],"pendingOwner":cancelled[1]})).await.unwrap();
                {
                    let f = app.features.lock().await;
                    for (index, id) in ids.iter().enumerate() {
                        let entry = &f.entries[*id];
                        assert!(entry.pending.is_none());
                        assert_eq!(entry.owner, owners[index]);
                        if !drafts[index].is_null() {
                            assert_eq!(entry.view, drafts[index]);
                        }
                    }
                    assert_eq!(f.main.pref.placement, origin);
                }
                assert!(
                    app.feature_request(json!({"op":"ready","id":ids[0],"owner":cancelled[0]}))
                        .await
                        .is_err()
                );
                state = app.feature_request(request.clone()).await.unwrap();
                targets = pending(&state);
                assert!(app.feature_request(json!({"op":"cancel-move","id":ids[1],"owner":owners[1],"pendingOwner":cancelled[1]})).await.is_err());
                assert!(app.feature_request(json!({"op":"handoff","id":ids[0],"owner":owners[0],"pendingOwner":cancelled[0],"view":{"draft":"stale"}})).await.is_err());
                break;
            }
            let i = event / 2;
            if event % 2 == 0 {
                drafts[i] = json!({"draft":format!("unsaved-{}",ids[i]),"top":42});
                app.feature_request(json!({"op":"handoff","id":ids[i],"owner":owners[i],"pendingOwner":targets[i],"view":drafts[i]})).await.unwrap();
            } else {
                app.feature_request(json!({"op":"ready","id":ids[i],"owner":targets[i]}))
                    .await
                    .unwrap();
            }
            if step < 3 {
                let f = app.features.lock().await;
                assert_eq!(f.main.pref.placement, origin);
                if origin == "desktop" {
                    assert_eq!(f.main.lease, "fixture-window");
                }
                for (index, id) in ids.iter().enumerate() {
                    assert_eq!(f.entries[*id].owner, owners[index]);
                }
            }
        }
        if cut < 4 {
            for i in 0..2 {
                assert!(
                    app.feature_request(json!({"op":"ready","id":ids[i],"owner":targets[i]}))
                        .await
                        .is_err()
                );
                drafts[i] = json!({"draft":format!("retried-{}",ids[i]),"top":42});
                app.feature_request(json!({"op":"handoff","id":ids[i],"owner":owners[i],"pendingOwner":targets[i],"view":drafts[i]})).await.unwrap();
                app.feature_request(json!({"op":"ready","id":ids[i],"owner":targets[i]}))
                    .await
                    .unwrap();
            }
        }
        let f = app.features.lock().await;
        for (i, id) in ids.iter().enumerate() {
            assert_eq!(f.entries[*id].owner, targets[i]);
            assert_eq!(f.entries[*id].view, drafts[i]);
        }
        assert!(f.main.lease.is_empty());
        assert_eq!(f.main.pref.placement, "overlay");
        assert_eq!(f.entries["model"].owner, "edge-owner");
        assert_eq!(f.entries["model"].view["modelSearch"], "kept");
        assert!(!f.entries["board"].pref.open);
        assert!(f.entries["board"].pending.is_none());
        assert_eq!(f.entries["board"].pref.placement, "overlay");
        assert_eq!(f.entries["board"].view["draft"], "kept");
        let cold = Features::load(&Paths::new(Some(dir.path().into())).unwrap());
        assert_eq!(cold.main.pref.placement, "overlay");
        assert!(!cold.entries["board"].pref.open);
    }
    #[tokio::test]
    async fn legacy_mixed_forms_load_as_one_main_without_changing_open_states_or_edge() {
        let (_dir, app) = app().await;
        std::fs::write(
            app.paths.root.join("features.json"),
            serde_json::to_vec(&json!({
                "outline":{"placement":"sidebar","open":true},
                "board":{"placement":"overlay","open":true},
                "next":{"placement":"desktop","open":false},
                "model":{"placement":"edge","open":true}
            }))
            .unwrap(),
        )
        .unwrap();
        let f = Features::load(&app.paths);
        assert_eq!(f.main.pref.placement, "sidebar");
        for id in ["outline", "board", "next"] {
            assert_eq!(f.entries[id].pref.placement, "sidebar");
        }
        assert!(f.entries["board"].pref.open);
        assert!(!f.entries["next"].pref.open);
        assert_eq!(f.entries["model"].pref.placement, "edge");
    }
}
