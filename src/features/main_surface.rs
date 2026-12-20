// [INPUT]: Feature owners, enabled features, startup display preferences, main placement and saved flat/nested layouts.
// [OUTPUT]: Cold-start main visibility/location, validated recursive layouts, named presets, one demand-warmed desktop host and atomic group handoffs with explicit endpoints, a hidden-window wake and presentation notifications in both directions.
// [POS]: Main-surface lifecycle within features; no task or model business logic.
// [PROTOCOL]: Keep features/AGENTS.md in sync.
use super::*;

#[derive(Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub(super) struct LayoutGroup {
    pub ids: Vec<String>,
    pub active: String,
    pub weight: f64,
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    pub collapsed: bool,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub tab_position: Option<TabPosition>,
}
#[derive(Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub(super) struct LayoutSplit {
    pub axis: String,
    pub groups: Vec<LayoutNode>,
    pub weight: f64,
}
#[derive(Clone, PartialEq, Serialize, Deserialize)]
#[serde(untagged)]
pub(super) enum LayoutNode {
    Group(LayoutGroup),
    Split(LayoutSplit),
}
#[derive(Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub(super) enum TabPosition {
    Left,
}
#[derive(Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub(super) struct FeatureLayout {
    pub axis: String,
    pub groups: Vec<LayoutNode>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub visible: Option<Vec<String>>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub tab_position: Option<TabPosition>,
}
impl FeatureLayout {
    fn members(&self) -> Option<std::collections::BTreeSet<&str>> {
        let mut ids = std::collections::BTreeSet::new();
        Self::valid_groups(&self.axis, &self.groups, 0, &mut ids).then_some(ids)
    }
    pub(super) fn default_visible(&mut self, available: impl Fn(&str) -> bool) {
        if self.visible.is_none() {
            self.visible = self.members().map(|ids| {
                ids.into_iter()
                    .filter(|id| available(id))
                    .map(str::to_owned)
                    .collect()
            });
        }
    }
    pub fn valid(&self) -> bool {
        self.members().is_some_and(|ids| {
            self.visible.as_ref().is_none_or(|visible| {
                let mut seen = std::collections::BTreeSet::new();
                !visible.is_empty()
                    && visible
                        .iter()
                        .all(|id| ids.contains(id.as_str()) && seen.insert(id))
            })
        })
    }
    fn valid_groups<'a>(
        axis: &str,
        groups: &'a [LayoutNode],
        depth: usize,
        ids: &mut std::collections::BTreeSet<&'a str>,
    ) -> bool {
        depth < IDS.len()
            && ["auto", "vertical", "horizontal"].contains(&axis)
            && ((if depth == 0 { 1 } else { 2 })..=IDS.len()).contains(&groups.len())
            && groups.iter().all(|node| {
                let weight = match node {
                    LayoutNode::Group(group) => group.weight,
                    LayoutNode::Split(split) => split.weight,
                };
                if !weight.is_finite() || !(0.01..=100.0).contains(&weight) {
                    return false;
                }
                match node {
                    LayoutNode::Group(group) => {
                        !group.ids.is_empty()
                            && group.ids.contains(&group.active)
                            && group
                                .ids
                                .iter()
                                .all(|id| IDS.contains(&id.as_str()) && ids.insert(id))
                    }
                    LayoutNode::Split(split) => {
                        Self::valid_groups(&split.axis, &split.groups, depth + 1, ids)
                    }
                }
            })
    }
}

#[derive(Clone, Serialize, Deserialize)]
#[serde(default, rename_all = "camelCase")]
pub(super) struct MainPreference {
    pub placement: String,
    pub return_placement: String,
    pub size: [u32; 2],
    pub layouts: BTreeMap<String, FeatureLayout>,
    pub layout_presets: Vec<super::layout_presets::LayoutPreset>,
    pub layout_presets_revision: u64,
}
impl Default for MainPreference {
    fn default() -> Self {
        Self {
            placement: "sidebar".into(),
            return_placement: "sidebar".into(),
            size: [840, 620],
            layouts: BTreeMap::new(),
            layout_presets: Vec::new(),
            layout_presets_revision: 0,
        }
    }
}
#[derive(Deserialize)]
#[serde(untagged)]
pub(super) enum SavedFeatures {
    Shared {
        main: MainPreference,
        features: BTreeMap<String, Preference>,
    },
    Legacy(BTreeMap<String, Preference>),
}
impl SavedFeatures {
    pub fn parts(self) -> (MainPreference, BTreeMap<String, Preference>) {
        match self {
            Self::Shared { main, features } => (main, features),
            Self::Legacy(features) => {
                let first = IDS
                    .iter()
                    .filter_map(|id| features.get(*id))
                    .find(|p| p.placement != "edge");
                let main = first
                    .map(|p| MainPreference {
                        placement: p.placement.clone(),
                        return_placement: p.return_placement.clone(),
                        size: p.size,
                        ..Default::default()
                    })
                    .unwrap_or_default();
                (main, features)
            }
        }
    }
}
// 菜单打开后只加载窗口程序和静态资源。预备进程没有面板、业务归属或可见窗口。
struct Standby {
    child: WindowProcess,
    lease: String,
    started: Instant,
    wake: tokio::sync::watch::Sender<()>,
}
impl Standby {
    fn usable(&mut self) -> bool {
        self.started.elapsed() < Duration::from_secs(6) && matches!(self.child.try_wait(), Ok(None))
    }
}
pub(super) struct MainSurface {
    standby: Option<Standby>,
    pub pref: MainPreference,
    pub target: Option<String>,
    pub target_visible: Option<bool>,
    pub arrival: Option<Value>,
    pub display: super::workbench::Display,
    pub child: Option<WindowProcess>,
    pub lease: String,
    pub active: String,
}
impl MainSurface {
    pub fn new(pref: MainPreference) -> Self {
        Self {
            pref,
            target: None,
            target_visible: None,
            arrival: None,
            display: Default::default(),
            standby: None,
            child: None,
            lease: String::new(),
            active: String::new(),
        }
    }
    pub fn stop(&mut self) {
        self.standby = None;
        self.stop_active();
    }
    pub(super) fn stop_active(&mut self) {
        if self.standby.as_mut().is_some_and(|s| !s.usable()) {
            self.standby = None;
        }
        if let Some(mut child) = self.child.take() {
            let _ = child.kill();
            let _ = child.wait();
        }
        self.lease.clear();
        self.display = Default::default();
    }
}
impl Features {
    // 只在后台冷启动应用；热重载、重新连接和普通状态回读不重复覆盖用户操作。
    pub(crate) fn apply_startup(
        &mut self,
        panel: &mut crate::panel::Panel,
        enabled: &[(&str, bool)],
    ) {
        let prefs = &mut panel.prefs;
        if prefs.startup.mode == "restore" {
            return;
        }
        let open = prefs.startup.mode == "open";
        let outside = open && prefs.startup.location == "outside" && panel.popout_supported;
        let managed = self.main_managed();
        prefs.detached = outside && !managed;
        prefs.ui.open = open;
        prefs.ui.dock_open = open;
        prefs.return_open = Some(open);
        prefs.revision += 1;
        if !managed {
            return;
        }
        let local = self.local_access.local();
        let enabled = || {
            enabled
                .iter()
                .map(|&(id, on)| (id, on || (id == "bots" && local)))
        };
        for (id, on) in enabled() {
            if on && !matches!(id, "model" | GIT_HISTORY) {
                self.entries.entry(id.into()).or_insert_with(|| Entry {
                    pref: Preference {
                        placement: self.main.pref.placement.clone(),
                        ..Default::default()
                    },
                    owner: uuid::Uuid::new_v4().to_string(),
                    view: json!({}),
                    pending: None,
                    reveal: 1,
                    closing: None,
                });
            }
        }
        if open {
            let inside = if self.main.pref.placement == "desktop" {
                &self.main.pref.return_placement
            } else {
                &self.main.pref.placement
            };
            let inside = if inside == "overlay" {
                "overlay"
            } else {
                "sidebar"
            };
            self.main.pref.placement = if outside { "desktop" } else { inside }.into();
            self.main.pref.return_placement = inside.into();
            prefs.ui.layout_mode = if inside == "sidebar" {
                "workbench"
            } else {
                "capsule"
            }
            .into();
        }
        for (id, entry) in &mut self.entries {
            if entry.pref.placement == "edge" {
                continue;
            }
            entry.pref.open = open && enabled().any(|(key, on)| key == id && on);
            entry.pref.placement = self.main.pref.placement.clone();
            entry.pref.return_placement = self.main.pref.return_placement.clone();
        }
    }
    pub(super) fn desktop_active(&self) -> bool {
        self.entries.values().any(|e| {
            e.pref.open && e.pref.placement == "desktop"
                || e.pending.as_ref().is_some_and(|p| p.placement == "desktop")
        })
    }
    fn prepare_desktop(&mut self, paths: &Paths) -> Result<()> {
        if self.headless_fixture
            || !crate::panel::popout_supported()
            || self.main.child.is_some()
            || self.main.target.is_some()
            || !self
                .entries
                .values()
                .any(|e| e.pref.open && matches!(e.pref.placement.as_str(), "sidebar" | "overlay"))
            || self.main.standby.as_mut().is_some_and(Standby::usable)
        {
            return Ok(());
        }
        self.main.standby = None;
        let lease = format!("warm-{}", uuid::Uuid::new_v4());
        self.main.standby = Some(Standby {
            child: spawn(paths, "main", &lease)?,
            lease,
            started: Instant::now(),
            wake: Default::default(),
        });
        Ok(())
    }
    pub(super) fn ensure_desktop(&mut self, paths: &Paths) -> Result<()> {
        ensure!(!self.headless_fixture, "无头验收不能启动桌面窗口");
        if self.main.child.is_none() {
            if let Some(mut host) = self.main.standby.take()
                && host.usable()
            {
                self.main.child = Some(host.child);
                self.main.lease = host.lease;
                // 释放 wake 后等待方重新核验租约和草稿。冷启动仍走原路径。
                return Ok(());
            }
            let lease = uuid::Uuid::new_v4().to_string();
            self.main.child = Some(spawn(paths, "main", &lease)?);
            self.main.lease = lease;
        }
        Ok(())
    }
    pub(super) fn retire_desktop(&mut self) {
        if !self.desktop_active() {
            self.main.stop_active();
        }
    }
    pub(super) fn cancel_group(&mut self) {
        self.main.target = None;
        self.main.target_visible = None;
        self.cancel_pending(|_, p| p.grouped);
        self.retire_desktop();
    }
    pub(super) fn begin_main(
        &mut self,
        paths: &Paths,
        target: &str,
        include: Option<(&str, &str, bool)>,
        visible: Option<bool>,
    ) -> Result<()> {
        ensure!(
            ["sidebar", "overlay", "desktop"].contains(&target),
            "主界面位置无效"
        );
        ensure!(
            target != "desktop" || crate::panel::popout_supported(),
            "当前系统不支持桌面窗口"
        );
        // Repeated launcher/window requests join the same handoff, retaining its
        // owners, draft snapshots and deadline instead of reporting a busy error.
        if include.is_none() && self.main.target.as_deref() == Some(target) {
            return Ok(());
        }
        ensure!(
            self.entries.values().all(|e| e.pending.is_none()),
            "功能正在交接，请稍后重试"
        );
        if target == self.main.pref.placement {
            return Ok(());
        }
        self.main.target = Some(target.into());
        self.main.target_visible = visible;
        // A menu outside the WebView should start a visible return promptly
        // too, without waiting for the next 400 ms desktop poll.
        if self.main.pref.placement == "desktop" {
            self.main.display.refresh_placement();
        }
        for (id, e) in &mut self.entries {
            let source = include.filter(|(selected, _, _)| *selected == id);
            if (e.pref.placement != "edge" && e.pref.open) || source.is_some() {
                e.pending = Some(Pending {
                    placement: target.into(),
                    owner: uuid::Uuid::new_v4().to_string(),
                    started: Instant::now(),
                    source_ready: !e.pref.open
                        || source.is_some_and(|(_, owner, _)| owner == e.owner),
                    target_ready: false,
                    grouped: true,
                    first_pin: source.is_some_and(|(_, _, first_pin)| first_pin),
                });
            }
        }
        if target == "desktop"
            && self.desktop_active()
            && let Err(error) = self.ensure_desktop(paths)
        {
            self.cancel_group();
            return Err(error);
        }
        self.finish_main(paths)
    }
    pub(super) fn finish_main(&mut self, paths: &Paths) -> Result<()> {
        let Some(target) = self.main.target.clone() else {
            return Ok(());
        };
        if self.entries.values().any(|e| {
            e.pending
                .as_ref()
                .is_some_and(|p| p.grouped && !p.target_ready)
        }) {
            return Ok(());
        }
        let previous = self.main.pref.clone();
        let prefs: BTreeMap<_, _> = self
            .entries
            .iter()
            .map(|(id, e)| (id.clone(), e.pref.clone()))
            .collect();
        if target == "desktop" {
            self.main.pref.return_placement = previous.placement.clone();
        }
        self.main.pref.placement = target.clone();
        for e in self.entries.values_mut() {
            if e.pref.placement != "edge" || e.pending.as_ref().is_some_and(|p| p.grouped) {
                e.pref.placement = target.clone();
                e.pref.return_placement = self.main.pref.return_placement.clone();
                if e.pending.as_ref().is_some_and(|p| p.grouped) {
                    e.pref.open = true;
                }
            }
        }
        if let Err(error) = self.save(paths) {
            self.main.pref = previous;
            for (id, pref) in prefs {
                self.entries.get_mut(&id).unwrap().pref = pref;
            }
            self.cancel_group();
            return Err(error);
        }
        for (id, e) in &mut self.entries {
            if e.pending.as_ref().is_some_and(|p| p.grouped) {
                let completed = e.pending.take().unwrap();
                if completed.first_pin {
                    self.main.active = id.clone();
                }
                e.owner = completed.owner;
                e.reveal += 1;
            }
        }
        self.main.arrival = self.main.target_visible.take().map(|visible|
            json!({"id":uuid::Uuid::new_v4().to_string(), "placement":target, "visible":visible})
        );
        self.main.target = None;
        // Retire the lease before another move can reuse a window already leaving the desktop.
        self.retire_desktop();
        Ok(())
    }
}
impl App {
    pub(super) async fn main_surface_request(&self, input: &Value) -> Result<Value> {
        let op = input["op"].as_str().unwrap_or("");
        if op == "main-prepare" {
            if !self.appearance().await.detached {
                self.features.lock().await.prepare_desktop(&self.paths)?;
            }
            return Ok(json!({}));
        }
        if op == "main-await" {
            // 退出时先结束长请求，避免服务等待空壳、空壳又等待服务回收进程。
            let mut closing = self.closing.subscribe();
            loop {
                let mut wake = {
                    let f = self.features.lock().await;
                    if let Some(host) = &f.main.standby
                        && input["lease"] == host.lease
                    {
                        host.wake.subscribe()
                    } else {
                        ensure!(
                            input["lease"] == f.main.lease
                                && !f.main.lease.is_empty()
                                && f.desktop_active(),
                            "主窗口归属已变化"
                        );
                        if !f.entries.values().any(|entry| {
                            entry
                                .pending
                                .as_ref()
                                .is_some_and(|p| p.placement == "desktop" && !p.source_ready)
                        }) {
                            return Ok(json!({}));
                        }
                        f.main.display.wake.subscribe()
                    }
                };
                tokio::select! {
                    _ = closing.wait_for(|closing| *closing) => bail!("工作台正在退出"),
                    _ = wake.changed() => {},
                }
            }
        }
        if op == "main-display" {
            // 隐藏后 WebKit 可能暂停。按进程和租约核对原生窗口，等待时不占用窗口锁。
            let mut wake = if input["legacy"] == true {
                let mut panel = self.panel.lock().await;
                let pid = panel.window_pid().context("旧工作台已关闭")?;
                ensure!(
                    input["pid"] == pid && input["lease"] == panel.lease,
                    "旧工作台归属已变化"
                );
                if let Some(command) = panel.display.observe(input) {
                    return Ok(command);
                }
                panel.display.wake.subscribe()
            } else {
                let mut f = self.features.lock().await;
                let pid = f.main.child.as_ref().context("独立窗口尚未就绪")?.id();
                ensure!(
                    input["pid"] == pid
                        && input["lease"] == f.main.lease
                        && !f.main.lease.is_empty()
                        && f.desktop_active(),
                    "主窗口归属已变化"
                );
                if let Some(command) = f.main.display.observe(input) {
                    return Ok(command);
                }
                f.main.display.wake.subscribe()
            };
            let mut closing = self.closing.subscribe();
            tokio::select! {
                _ = closing.wait_for(|v| *v) => {},
                _ = tokio::time::sleep(Duration::from_secs(20)) => {},
                _ = wake.changed() => {},
            }
            return Ok(json!({}));
        }
        let mut f = self.features.lock().await;
        let valid =
            !f.main.lease.is_empty() && input["lease"] == f.main.lease && f.desktop_active();
        if op == "main-window" {
            let pid = f.main.child.as_ref().map(|c| c.id());
            if valid {
                f.main.display.set_busy(input["busy"] == true);
            }
            let start_hidden =
                f.main.target.as_deref() == Some("desktop") && f.main.target_visible == Some(false);
            drop(f);
            let prefs = self.appearance().await;
            return Ok(
                json!({"valid":valid,"pid":pid,"alwaysOnTop":prefs.always_on_top,
                "startHidden":start_hidden}),
            );
        }
        ensure!(valid, "主窗口归属已变化");
        if op == "main-visibility" {
            ensure!(
                f.main.target.is_none() && f.main.pref.placement == "desktop",
                "工作台正在切换，请稍后重试。"
            );
            let visible = input["visible"].as_bool().context("缺少显隐状态")?;
            let receipt = f.main.display.request(visible)?;
            drop(f);
            super::workbench::confirm_display(receipt).await?;
            return Ok(json!({"ok":true}));
        }
        if matches!(op, "main-return-prepared" | "main-presented") {
            // A notification only wakes an owner-checked read. Do not hide
            // the source until the whole group has committed to the desktop.
            let notify = if op == "main-presented" {
                f.main.target.is_none()
            } else {
                matches!(f.main.target.as_deref(), Some("overlay" | "sidebar"))
                    && f.entries
                        .values()
                        .filter_map(|e| e.pending.as_ref())
                        .all(|p| p.source_ready)
            };
            if f.main.pref.placement == "desktop" && notify {
                let revision = format!("{op}-{:x}", f.ownership_token());
                drop(f);
                if let Some(client) = self.desktop_client().await {
                    let command = json!({"kind":op,"revision":revision});
                    client
                        .evaluate(format!(
                            "window.__companionFloatingPanel?.panelCommand({command})"
                        ))
                        .await?;
                }
            }
            return Ok(json!({"ok":true}));
        }
        if op == "main-pin" {
            drop(f);
            let prefs = self.appearance().await;
            let saved = self
                .save_appearance(
                    json!({"expectedRevision":prefs.revision,"alwaysOnTop":input["value"]}),
                )
                .await?;
            return Ok(json!({"alwaysOnTop":saved.always_on_top}));
        }
        if op == "main-size" {
            let size: [u32; 2] = serde_json::from_value(input["size"].clone())?;
            ensure!(
                size.iter().all(|v| (280..=20000).contains(v)) && size[0] >= 320,
                "窗口尺寸无效"
            );
            f.main.pref.size = size;
            f.save(&self.paths)?;
            return Ok(f.snapshot());
        }
        if op == "main-settings" {
            drop(f);
            return self.open_settings_in_host(input["section"].as_str()).await;
        }
        ensure!(op == "main-anchor", "未知主窗口操作");
        // The two directions share the same embedded endpoint. Never target
        // the legacy launcher during a main-workspace transfer.
        let destination = match f.main.target.as_deref() {
            Some("sidebar") => Some("sidebar"),
            Some("overlay") => Some("overlay"),
            Some("desktop") if f.main.pref.placement == "sidebar" => Some("sidebar"),
            Some("desktop") if f.main.pref.placement == "overlay" => Some("overlay"),
            _ => None,
        };
        drop(f);
        let anchor = if let Some(client) = self.desktop_client().await {
            client
                .evaluate(format!(
                    "window.__companionFloatingPanel?.panelWindowAnchor({}) ?? null",
                    json!(destination)
                ))
                .await
                .unwrap_or(Value::Null)
        } else {
            Value::Null
        };
        Ok(json!({"anchor":anchor}))
    }
}

#[cfg(test)]
mod startup_tests {
    use super::*;

    #[tokio::test]
    async fn standby_is_invisible_until_promotion_and_waits_for_the_current_draft() {
        use crate::features::tests::{app, open};
        let (_dir, app) = app().await;
        let owner = open(&app, "outline").await;
        let standby = || Standby {
            child: WindowProcess::Standalone(Command::new("/bin/sleep").arg("60").spawn().unwrap()),
            lease: "warm-fixture".into(),
            started: Instant::now(),
            wake: Default::default(),
        };
        let wait = json!({"op":"main-await","lease":"warm-fixture"});
        let mut f = app.features.lock().await;
        let before = f.snapshot();
        let mut expired = standby();
        expired.started -= Duration::from_secs(7);
        f.main.standby = Some(expired);
        f.retire_desktop();
        assert!(f.main.standby.is_none());
        let host = standby();
        let pid = host.child.id();
        f.main.standby = Some(host);
        f.prepare_desktop(&app.paths).unwrap();
        assert_eq!(before, f.snapshot());
        drop(f);
        let ready = app.main_surface_request(&wait);
        tokio::pin!(ready);
        let tick = Duration::from_millis(10);
        assert!(tokio::time::timeout(tick, &mut ready).await.is_err());
        let moving = app
            .feature_request(json!({"op":"main-placement","placement":"desktop"}))
            .await
            .unwrap();
        assert_eq!(moving["mainWindow"]["pid"], pid);
        assert_eq!(moving["features"][0]["owner"], owner);
        assert!(tokio::time::timeout(tick, &mut ready).await.is_err());
        let pending = &moving["features"][0]["pending"]["owner"];
        app.feature_request(json!({"op":"handoff","id":"outline","owner":owner,"pendingOwner":pending,"view":{"top":48}})).await.unwrap();
        tokio::time::timeout(Duration::from_secs(1), ready)
            .await
            .unwrap()
            .unwrap();
        let state = app
            .feature_request(
                json!({"op":"cancel-move","id":"outline","owner":owner,"pendingOwner":pending}),
            )
            .await
            .unwrap();
        assert_eq!(state["features"][0]["owner"], owner);
        assert_eq!(state["features"][0]["view"]["top"], 48);
        assert!(state["mainWindow"]["pid"].is_null());
        assert!(app.main_surface_request(&wait).await.is_err());

        app.features.lock().await.main.standby = Some(standby());
        let shutdown = app.main_surface_request(&wait);
        tokio::pin!(shutdown);
        assert!(tokio::time::timeout(tick, &mut shutdown).await.is_err());
        app.closing.send_replace(true);
        assert!(
            tokio::time::timeout(Duration::from_secs(1), shutdown)
                .await
                .unwrap()
                .is_err()
        );
        app.features.lock().await.main.stop();
    }

    #[tokio::test]
    async fn desktop_content_sizes_persist_at_the_native_minimum_and_large_sizes() {
        let dir = tempfile::tempdir().unwrap();
        let paths = Paths::new(Some(dir.path().into())).unwrap();
        write_private(
            &paths.root.join("features.json"),
            &serde_json::to_vec(&json!({
                "main":{"placement":"desktop","size":[840,620]},
                "features":{"outline":{"placement":"desktop","open":true}}
            }))
            .unwrap(),
        )
        .unwrap();
        let app = App::new(paths, Default::default(), None, false);
        app.features.lock().await.main.lease = "size-fixture".into();
        // 原生 344x364 扣除 24pt 留白后为 320x340；大尺寸仍沿用原上限。
        for size in [[320, 340], [321, 340], [1896, 1176], [20000, 20000]] {
            let saved = app
                .main_surface_request(&json!({
                    "op":"main-size","lease":"size-fixture","size":size
                }))
                .await
                .unwrap();
            assert_eq!(saved["mainWindow"]["size"], json!(size));
            assert_eq!(Features::load(&app.paths).main.pref.size, size);
        }
        for size in [[300, 340], [319, 340], [320, 279], [20001, 340]] {
            assert!(
                app.main_surface_request(&json!({
                    "op":"main-size","lease":"size-fixture","size":size
                }))
                .await
                .is_err()
            );
            assert_eq!(Features::load(&app.paths).main.pref.size, [20000, 20000]);
        }
        assert!(
            app.main_surface_request(&json!({
                "op":"main-size","lease":"expired","size":[320,340]
            }))
            .await
            .is_err()
        );
        assert_eq!(Features::load(&app.paths).main.pref.size, [20000, 20000]);
    }

    #[test]
    fn startup_preserves_old_defaults_and_only_changes_enabled_main_views() {
        let dir = tempfile::tempdir().unwrap();
        let paths = Paths::new(Some(dir.path().into())).unwrap();
        let saved = json!({"main":{"placement":"desktop","returnPlacement":"overlay","size":[920,680]},
        "features":{
            "next":{"placement":"desktop","open":false},
            "board":{"placement":"desktop","open":false},
            "bots":{"placement":"desktop","open":true},
            "model":{"placement":"edge","open":true}
        }});
        write_private(
            &paths.root.join("features.json"),
            &serde_json::to_vec(&saved).unwrap(),
        )
        .unwrap();
        for (mode, location, supported, local_agents, grok_bots) in [
            ("restore", "inside", true, false, false),
            ("closed", "outside", true, true, true),
            ("open", "inside", true, false, false),
            ("open", "inside", true, true, false),
            ("open", "outside", true, false, true),
            ("open", "outside", false, true, true),
        ] {
            let mut features = Features::load(&paths);
            features.local_access = super::local_agents::Access::Ready {
                local: local_agents,
            };
            let mut panel = crate::panel::Panel::load(&paths, false);
            panel.popout_supported = supported;
            panel.prefs.startup = crate::panel::StartupPreferences {
                mode: mode.into(),
                location: location.into(),
            };
            panel.prefs.detached = true;
            let before = panel.prefs.clone();
            let old_state = features.snapshot();
            features.apply_startup(
                &mut panel,
                &[
                    ("next", true),
                    ("prompts", true),
                    ("board", false),
                    ("bots", grok_bots),
                ],
            );
            assert!(features.entries["model"].pref.open);
            assert_eq!(features.entries["model"].pref.placement, "edge");
            assert_eq!(features.main.pref.size, [920, 680]);
            if mode == "restore" {
                assert_eq!(features.snapshot(), old_state);
                assert_eq!(panel.prefs, before);
                continue;
            }
            assert!(
                !panel.prefs.detached,
                "managed content must not spawn the legacy window"
            );
            let open = mode == "open";
            assert_eq!(panel.prefs.ui.open, open);
            assert_eq!(panel.prefs.ui.dock_open, open);
            assert_eq!(features.entries["next"].pref.open, open);
            assert_eq!(features.entries["prompts"].pref.open, open);
            assert!(!features.entries["board"].pref.open);
            assert_eq!(
                features.entries["bots"].pref.open,
                open && (local_agents || grok_bots)
            );
            if open {
                let target = if location == "outside" && supported {
                    "desktop"
                } else {
                    "overlay"
                };
                assert_eq!(features.main.pref.placement, target);
                assert_eq!(features.entries["next"].pref.placement, target);
                assert_eq!(features.main.pref.return_placement, "overlay");
            }
            assert_eq!(panel.prefs.startup.location, location);
        }
        let actual: Value =
            serde_json::from_slice(&std::fs::read(paths.root.join("features.json")).unwrap())
                .unwrap();
        assert_eq!(
            actual, saved,
            "startup does not rewrite saved layouts or feature choices"
        );
    }

    #[test]
    fn startup_legacy_popout_respects_platform_without_overwriting_choice() {
        let dir = tempfile::tempdir().unwrap();
        let paths = Paths::new(Some(dir.path().into())).unwrap();
        for supported in [false, true] {
            let mut features = Features::load(&paths);
            let mut panel = crate::panel::Panel::load(&paths, false);
            panel.popout_supported = supported;
            panel.prefs.startup = crate::panel::StartupPreferences {
                mode: "open".into(),
                location: "outside".into(),
            };
            features.apply_startup(&mut panel, &[("next", true)]);
            assert_eq!(panel.prefs.detached, supported);
            assert!(panel.prefs.ui.open);
            assert_eq!(panel.prefs.startup.location, "outside");
            assert!(!features.main_managed());
        }
    }
}
