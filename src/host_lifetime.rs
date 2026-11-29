// [INPUT]: 已验证的本机 CDP 连接、宿主原生进程身份。
// [OUTPUT]: 正式/开发后台跟随宿主真实退出并在退出完成前核验并发重开。
// [POS]: server 生命周期协调；断连、暂停、热更与来源切换不等于宿主退出。
// [PROTOCOL]: 变更时同步 src/AGENTS.md。
use crate::{host::ProcessIdentity, state::App};
use anyhow::Result;
use std::{sync::Arc, time::Duration};
use tokio::sync::Mutex;

#[derive(Default)]
struct Bound {
    endpoint: Option<String>,
    owner: Option<ProcessIdentity>,
    missing: u8,
    exiting: bool,
}

#[derive(Default)]
pub(crate) struct Tracker(Mutex<Bound>);

impl Bound {
    fn observe(&mut self, live: Result<bool>) -> bool {
        match live {
            Ok(false) => self.missing += 1,
            Ok(true) | Err(_) => self.missing = 0,
        }
        self.missing >= 2
    }
}

impl Tracker {
    pub(crate) fn watch(self: &Arc<Self>, app: Arc<App>) -> tokio::task::JoinHandle<()> {
        let tracker = self.clone();
        tokio::spawn(async move {
            let mut interval = tokio::time::interval(Duration::from_secs(1));
            interval.set_missed_tick_behavior(tokio::time::MissedTickBehavior::Skip);
            loop {
                interval.tick().await;
                let (connected, endpoint) = {
                    let view = app.views.borrow();
                    (
                        view.connection.status == "connected",
                        view.connection.endpoint.clone(),
                    )
                };
                let mut state = tracker.0.lock().await;
                let mut live = state.owner.as_ref().map(ProcessIdentity::alive);
                if (connected || state.owner.is_none())
                    && (endpoint != state.endpoint || matches!(live, Some(Ok(false))))
                    && let Some(endpoint) = endpoint
                {
                    match crate::host::process_for_endpoint(&endpoint).await {
                        Ok(owner) => {
                            live = Some(owner.alive());
                            state.owner = Some(owner);
                            state.endpoint = Some(endpoint);
                            state.missing = 0;
                        }
                        Err(error) => tracing::debug!(%error, "宿主退出跟随等待有效进程身份"),
                    }
                }
                if let Some(live) = live {
                    if let Err(error) = &live {
                        tracing::warn!(%error, "无法确认宿主退出，保留后台");
                    }
                    if state.observe(live) {
                        tracing::info!("宿主进程已退出，正在清理 Palboo");
                        state.exiting = true;
                        crate::startup::phase("exit-start");
                        app.shutdown.notify_one();
                        break;
                    }
                }
            }
        })
    }

    pub(crate) async fn begin_exit(&self) -> bool {
        let mut state = self.0.lock().await;
        if state.exiting {
            return true;
        }
        if let Some(owner) = &state.owner
            && owner.alive().is_ok_and(|alive| !alive)
            && matches!(crate::host::desktop_process(&owner.executable), Ok(None))
        {
            state.exiting = true;
            crate::startup::phase("exit-start");
        }
        state.exiting
    }

    // 清理完 Palboo 的连接后，再次检查宿主是否已被用户重开。
    pub(crate) async fn host_still_exited(&self) -> bool {
        self.0.lock().await.owner.as_ref().is_some_and(|owner| {
            owner.alive().is_ok_and(|alive| !alive)
                && matches!(crate::host::desktop_process(&owner.executable), Ok(None))
        })
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn exits_only_after_confirmed_process_loss_and_retains_unknown_state() {
        let mut bound = Bound::default();
        assert!(!bound.observe(Ok(true)));
        assert!(!bound.observe(Ok(false)));
        assert!(!bound.observe(Err(anyhow::anyhow!("probe failed"))));
        assert!(!bound.observe(Ok(false)));
        assert!(!bound.observe(Ok(true)));
        assert!(!bound.observe(Ok(false)));
        assert!(bound.observe(Ok(false)));
    }

    #[test]
    fn native_identity_detects_pid_reuse_and_process_exit() {
        let identity = ProcessIdentity::read(std::process::id()).unwrap().unwrap();
        assert!(identity.alive().unwrap());
        let mut reused = identity.clone();
        reused.started_at_micros += 1;
        assert!(!reused.alive().unwrap());
        let mut child = std::process::Command::new("/bin/sleep")
            .arg("20")
            .spawn()
            .unwrap();
        let identity = ProcessIdentity::read(child.id()).unwrap().unwrap();
        child.kill().unwrap();
        child.wait().unwrap();
        assert!(!identity.alive().unwrap());
    }
}
