// [INPUT]: 内嵌菜单意图、唯一桌面租约、来源快照与退出通知。
// [OUTPUT]: 锁外启动及回收，原位续期、并发接管与可取消的就绪等待。
// [POS]: main_surface 的空窗口生命周期，不持有业务面板或草稿。
// [PROTOCOL]: 变更时核对 src/features/AGENTS.md。
use super::*;

const IDLE: Duration = Duration::from_secs(6);
const GRACE: Duration = Duration::from_millis(500);

pub(super) struct Standby {
    lease: String,
    deadline: Instant,
    wake: tokio::sync::watch::Sender<()>,
    // None 代表已占位、正在等待系统返回窗口进程。
    child: Option<WindowProcess>,
}
impl Standby {
    fn new() -> Self {
        Self {
            lease: format!("warm-{}", uuid::Uuid::new_v4()),
            deadline: Instant::now() + IDLE,
            wake: Default::default(),
            child: None,
        }
    }
    fn usable(&mut self) -> bool {
        Instant::now() < self.deadline
            && self
                .child
                .as_mut()
                .is_none_or(|c| matches!(c.try_wait(), Ok(None)))
    }
}

impl Drop for Standby {
    fn drop(&mut self) {
        // 先唤醒 main-await 让空壳自行 close。仅对逾期未退出的进程使用原有强制回收。
        self.wake.send_replace(());
        if let Some(mut child) = self.child.take() {
            tokio::task::spawn_blocking(move || {
                let until = Instant::now() + GRACE;
                while Instant::now() < until && matches!(child.try_wait(), Ok(None)) {
                    std::thread::sleep(Duration::from_millis(10));
                }
                drop(child);
            });
        }
    }
}

impl MainSurface {
    pub(super) fn reap_standby(&mut self) {
        if self
            .standby
            .as_mut()
            .is_some_and(|s| self.lease == s.lease || !s.usable())
        {
            self.standby = None;
        }
    }

    // 点击和启动回执可以任意先后到达。租约被选定后不再受空闲期限约束。
    pub(super) fn claim_standby(&mut self) -> bool {
        let Some(host) = self.standby.as_mut() else {
            return false;
        };
        if self.lease != host.lease && !host.usable() {
            self.standby = None;
            return false;
        }
        self.lease.clone_from(&host.lease);
        if let Some(child) = host.child.take() {
            self.child = Some(child);
            self.standby = None;
        }
        true
    }
}

impl Features {
    fn can_prepare(&self) -> bool {
        !self.headless_fixture
            && crate::panel::popout_supported()
            && self.main.child.is_none()
            && self.main.target.is_none()
            && self.main.lease.is_empty()
            && self.entries.values().any(|e| {
                e.pref.open
                    && e.closing.is_none()
                    && matches!(e.pref.placement.as_str(), "sidebar" | "overlay")
            })
    }

    fn reserve_standby(&mut self) -> Option<String> {
        if !self.can_prepare() {
            return None;
        }
        if let Some(host) = &mut self.main.standby
            && host.usable()
        {
            host.deadline = Instant::now() + IDLE;
            host.wake.send_replace(());
            return None;
        }
        let host = Standby::new();
        let lease = host.lease.clone();
        self.main.standby = Some(host);
        Some(lease)
    }
}

impl App {
    pub(super) async fn prepare_desktop(
        &self,
        launch: impl FnOnce(&Paths, &str) -> Result<WindowProcess> + Send + 'static,
    ) {
        if *self.closing.borrow() || self.appearance().await.detached {
            return;
        }
        let Some(lease) = self.features.lock().await.reserve_standby() else {
            return;
        };
        let paths = self.paths.clone();
        let features = std::sync::Arc::downgrade(&self.features);
        let closing = self.closing.subscribe();
        tokio::task::spawn_blocking(move || {
            if *closing.borrow() {
                return;
            }
            let child = launch(&paths, &lease);
            let Some(features) = features.upgrade() else {
                return;
            };
            // 不把迟到的回执交给新一轮菜单。未采用的进程在释放业务锁后才析构。
            let mut f = features.blocking_lock();
            if f.main.standby.as_ref().is_none_or(|s| s.lease != lease) {
                return;
            }
            let claimed = f.main.lease == lease && f.desktop_active();
            let eligible = claimed
                || (f.can_prepare() && f.main.standby.as_mut().is_some_and(Standby::usable));
            if !*closing.borrow()
                && eligible
                && let Ok(child) = child
            {
                if claimed {
                    f.main.child = Some(child);
                    f.main.standby = None;
                } else if let Some(host) = &mut f.main.standby {
                    host.child = Some(child);
                }
            } else {
                f.main.standby = None;
                if claimed {
                    // 下次监督检查按原冷启动路径重试，保持草稿和归属不变。
                    f.main.lease.clear();
                }
            }
        });
    }

    pub(super) async fn await_desktop(&self, lease: &str) -> Result<Value> {
        let mut closing = self.closing.subscribe();
        loop {
            ensure!(!*closing.borrow(), "工作台正在退出");
            let (mut wake, deadline) = {
                let mut f = self.features.lock().await;
                if let Some(host) = &f.main.standby
                    && lease == host.lease
                {
                    let deadline = (lease != f.main.lease).then_some(host.deadline);
                    if deadline.is_some_and(|until| Instant::now() >= until) {
                        f.main.standby = None;
                        bail!("预加载窗口已过期");
                    }
                    (host.wake.subscribe(), deadline)
                } else {
                    ensure!(
                        !lease.is_empty() && lease == f.main.lease && f.desktop_active(),
                        "主窗口归属已变化"
                    );
                    if !f.entries.values().any(|e| {
                        e.pending
                            .as_ref()
                            .is_some_and(|p| p.placement == "desktop" && !p.source_ready)
                    }) {
                        return Ok(json!({}));
                    }
                    (f.main.display.wake.subscribe(), None)
                }
            };
            // 续期、接管和到期可能同帧发生，醒来后在同一把锁下重新核对。
            tokio::select! {
                _ = closing.wait_for(|v| *v) => bail!("工作台正在退出"),
                _ = wake.changed() => {},
                _ = async { if let Some(end) = deadline { tokio::time::sleep_until(end.into()).await } }, if deadline.is_some() => {},
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::features::tests::{app, open};
    use tokio::time::timeout;

    fn child() -> WindowProcess {
        WindowProcess::Standalone(Command::new("/bin/sleep").arg("60").spawn().unwrap())
    }
    fn standby() -> Standby {
        let mut host = Standby::new();
        host.child = Some(child());
        host
    }

    const TICK: Duration = Duration::from_millis(12);
    const LIMIT: Duration = Duration::from_secs(2);

    #[tokio::test]
    async fn standby_is_invisible_until_promotion_and_waits_for_every_draft() {
        let (_dir, app) = app().await;
        open(&app, "outline").await;
        open(&app, "next").await;
        let mut f = app.features.lock().await;
        let before = f.snapshot();
        let host = standby();
        let lease = host.lease.clone();
        let pid = host.child.as_ref().unwrap().id();
        f.main.standby = Some(host);
        assert_eq!(f.reserve_standby(), None);
        assert_eq!(before, f.snapshot());
        drop(f);
        let wait = json!({"op":"main-await","lease":lease,"pid":pid});
        let ready = app.main_surface_request(&wait);
        tokio::pin!(ready);
        assert!(futures_util::poll!(&mut ready).is_pending());
        let moving = app
            .feature_request(json!({"op":"main-placement","placement":"desktop"}))
            .await
            .unwrap();
        assert_eq!(moving["mainWindow"]["pid"], pid);
        let entries = moving["features"].as_array().unwrap();
        assert_eq!(entries.len(), 2);
        for (i, e) in entries.iter().enumerate() {
            assert_eq!(e["owner"], before["features"][i]["owner"]);
            assert!(timeout(TICK, &mut ready).await.is_err());
            app.feature_request(json!({
                "op":"handoff", "id":e["id"], "owner":e["owner"],
                "pendingOwner":e["pending"]["owner"], "view":{"top":48+i}
            }))
            .await
            .unwrap();
        }
        timeout(LIMIT, ready).await.unwrap().unwrap();
        // A reloaded page may recheck the same process. A different process is never admitted.
        assert!(app.main_surface_request(&wait).await.is_ok());
        let wrong = json!({"op":"main-await","lease":lease,"pid":pid+1});
        assert!(app.main_surface_request(&wrong).await.is_err());
        let legacy = json!({"op":"main-await","lease":lease});
        assert!(app.main_surface_request(&legacy).await.is_ok());
        let e = &entries[0];
        let state = app
            .feature_request(json!({
                "op":"cancel-move", "id":e["id"], "owner":e["owner"],
                "pendingOwner":e["pending"]["owner"]
            }))
            .await
            .unwrap();
        for (i, e) in entries.iter().enumerate() {
            assert_eq!(state["features"][i]["owner"], e["owner"]);
            assert_eq!(state["features"][i]["view"]["top"], 48 + i);
        }
        assert!(state["mainWindow"]["pid"].is_null());
        assert!(app.main_surface_request(&wait).await.is_err());
    }

    #[tokio::test]
    async fn slow_launch_does_not_block_state_or_start_a_second_process_on_click() {
        let (_dir, app) = app().await;
        open(&app, "outline").await;
        let (begun, started) = tokio::sync::oneshot::channel();
        let (resume, blocked) = std::sync::mpsc::channel();
        app.prepare_desktop(move |_, lease| {
            let child = child();
            begun.send((lease.to_owned(), child.id())).unwrap();
            blocked.recv_timeout(LIMIT).unwrap();
            Ok(child)
        })
        .await;
        let (lease, pid) = timeout(LIMIT, started).await.unwrap().unwrap();
        let state = timeout(Duration::from_millis(200), app.feature_state())
            .await
            .unwrap();
        assert!(state["mainWindow"]["pid"].is_null());
        let moving = app
            .feature_request(json!({"op":"main-placement","placement":"desktop"}))
            .await
            .unwrap();
        assert_eq!(moving["mainWindow"]["lease"], lease);
        assert!(moving["mainWindow"]["pid"].is_null());
        let wait = app.await_desktop(&lease);
        tokio::pin!(wait);
        assert!(futures_util::poll!(&mut wait).is_pending());
        let e = &moving["features"][0];
        app.feature_request(json!({
            "op":"handoff", "id":e["id"], "owner":e["owner"],
            "pendingOwner":e["pending"]["owner"], "view":{}
        }))
        .await
        .unwrap();
        assert!(futures_util::poll!(&mut wait).is_pending());
        resume.send(()).unwrap();
        timeout(LIMIT, wait).await.unwrap().unwrap();
        assert_eq!(app.feature_state().await["mainWindow"]["pid"], pid);
        app.features.lock().await.cancel_group();
    }

    #[tokio::test]
    async fn renewal_rearms_wait_and_expiry_needs_no_supervisor_tick() {
        let (_dir, app) = app().await;
        open(&app, "outline").await;
        let mut f = app.features.lock().await;
        let lease = f.reserve_standby().unwrap();
        let host = f.main.standby.as_mut().unwrap();
        host.deadline = Instant::now() + TICK;
        drop(f);
        let wait = app.await_desktop(&lease);
        tokio::pin!(wait);
        assert!(futures_util::poll!(&mut wait).is_pending());
        let mut f = app.features.lock().await;
        assert!(f.reserve_standby().is_none());
        let host = f.main.standby.as_mut().unwrap();
        assert_eq!(host.lease, lease);
        assert!(host.deadline > Instant::now() + Duration::from_secs(5));
        host.deadline = Instant::now() + TICK * 6;
        drop(f);
        assert!(timeout(TICK * 2, &mut wait).await.is_err());
        assert!(timeout(LIMIT, wait).await.unwrap().is_err());
        assert!(app.features.lock().await.main.standby.is_none());
        let mut f = app.features.lock().await;
        let mut host = Standby::new();
        host.deadline = Instant::now();
        f.main.standby = Some(host);
        f.retire_desktop();
        assert!(f.main.standby.is_none());
    }

    #[tokio::test]
    async fn waiting_requests_reject_replacement_cancel_and_shutdown() {
        let (_dir, app) = app().await;
        open(&app, "outline").await;
        for action in ["replace", "cancel", "shutdown"] {
            let host = Standby::new();
            let lease = host.lease.clone();
            app.features.lock().await.main.standby = Some(host);
            let wait = app.await_desktop(&lease);
            tokio::pin!(wait);
            assert!(futures_util::poll!(&mut wait).is_pending());
            match action {
                "replace" => app.features.lock().await.main.standby = Some(Standby::new()),
                "cancel" => {
                    app.features
                        .lock()
                        .await
                        .main
                        .standby
                        .as_mut()
                        .unwrap()
                        .child = Some(child());
                    app.feature_request(json!({"op":"main-placement","placement":"desktop"}))
                        .await
                        .unwrap();
                    assert!(futures_util::poll!(&mut wait).is_pending());
                    app.features.lock().await.cancel_group();
                }
                _ => {
                    app.closing.send_replace(true);
                }
            }
            assert!(timeout(LIMIT, wait).await.unwrap().is_err());
        }
        app.features.lock().await.main.stop();
        app.prepare_desktop(|_, _| panic!("launch during shutdown"))
            .await;
        assert!(app.features.lock().await.main.standby.is_none());
    }
}
