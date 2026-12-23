// [INPUT]: 认证的启动器命令、绑定的宿主页和持有当前租约的桌面窗口回执。
// [OUTPUT]: 状态栏菜单、显隐操作与隐藏窗口的换位通知。仅转交明确的选择，不向启动器传送视图内容。
// [POS]: 工作台入口，复用窗口菜单、功能归属和已有的布局校验。
// [PROTOCOL]: 变更时检查 features/AGENTS.md。
use super::*;
use tokio::sync::oneshot;

#[derive(Deserialize, Serialize)]
#[serde(tag = "op", rename_all = "lowercase", deny_unknown_fields)]
pub(crate) enum Command {
    State {},
    Show {},
    Hide {},
    Dock {
        foreground: bool,
    },
    Choose {
        kind: String,
        id: String,
        #[serde(rename = "expectedRevision")]
        expected_revision: String,
    },
}

impl App {
    pub(crate) async fn workbench(&self, command: Command) -> Result<Value> {
        if let Command::Choose {
            kind,
            id,
            expected_revision,
        } = &command
        {
            ensure!(
                matches!(kind.as_str(), "placement" | "builtin" | "custom")
                    && !id.is_empty()
                    && id.len() <= 64
                    && !expected_revision.is_empty(),
                "工作台菜单项无效"
            );
        }
        let client = self.desktop_client().await.context("尚未连接 ChatGPT")?;
        let input = serde_json::to_string(&command)?;
        let mut reply = client
            .evaluate_with_timeout(
                format!("window.__companionFloatingPanel?.workbenchControl?.({input})"),
                Duration::from_secs(7),
            )
            .await?;
        ensure!(
            self.desktop_client()
                .await
                .is_some_and(|c| std::sync::Arc::ptr_eq(&c, &client)),
            "工作台连接已变化，请重试"
        );
        ensure!(
            reply["ok"] == true,
            "{}",
            reply["message"].as_str().unwrap_or("工作台尚未就绪。")
        );
        // 窗口 PID 必须来自本机持有的子进程，不能采信网页提供的进程编号。
        let fields = reply.as_object_mut().context("工作台回执无效")?;
        fields.remove("pid");
        if fields.remove("legacy") == Some(Value::Bool(true)) {
            ensure!(
                matches!(
                    command,
                    Command::Show {} | Command::Hide {} | Command::Dock { .. }
                ),
                "工作台回执无效"
            );
            let show = fields
                .get("show")
                .and_then(Value::as_bool)
                .context("缺少显隐状态")?;
            let (pid, receipt) = {
                let mut panel = self.panel.lock().await;
                let pid = panel.presented_window_pid().context("旧工作台正在切换")?;
                (pid, panel.display.request(show)?)
            };
            confirm_display(receipt).await?;
            ensure!(
                self.panel.lock().await.presented_window_pid() == Some(pid),
                "旧工作台已关闭"
            );
            if show {
                reply["pid"] = json!(pid);
            }
        } else if reply["show"] == true {
            if reply["placement"] == "desktop" {
                let f = self.features.lock().await;
                ensure!(
                    f.main.pref.placement == "desktop" && f.main.target.is_none(),
                    "主窗口归属已变化"
                );
                reply["pid"] = json!(f.main.child.as_ref().context("独立窗口尚未就绪")?.id());
            } else {
                client.request("Page.bringToFront", json!({})).await?;
            }
        }
        Ok(reply)
    }
}

pub(super) async fn confirm_display(receipt: oneshot::Receiver<bool>) -> Result<()> {
    // 首次打开还要等原生窗口完成 ready 与入场。仍在外层工作台请求超时之前撤销。
    let confirmed = tokio::time::timeout(Duration::from_secs(5), receipt)
        .await
        .context("独立窗口没有确认操作，请检查窗口")?
        .context("主窗口归属已变化")?;
    ensure!(confirmed, "独立窗口未完成操作，请重试");
    Ok(())
}

// 每个窗口租约只保留一条显隐命令，确认来自原生窗口的实际状态。
#[derive(Default)]
pub(crate) struct Display {
    pub visible: bool,
    pub wake: tokio::sync::watch::Sender<()>,
    placement_revision: u64,
    moving: bool,
    pending: Option<(String, bool, oneshot::Sender<bool>)>,
}

impl Display {
    pub(super) fn refresh_placement(&mut self) {
        self.placement_revision = self.placement_revision.wrapping_add(1);
        self.wake.send_replace(());
    }
    pub(super) fn set_busy(&mut self, busy: bool) {
        self.moving = busy;
    }
    pub(super) fn busy(&self) -> bool {
        self.moving
            || self
                .pending
                .as_ref()
                .is_some_and(|(_, _, done)| !done.is_closed())
    }
    pub(super) fn request(&mut self, visible: bool) -> Result<oneshot::Receiver<bool>> {
        ensure!(!self.busy(), "独立窗口正在切换，请稍后重试");
        let (done, receipt) = oneshot::channel();
        self.pending = Some((uuid::Uuid::new_v4().to_string(), visible, done));
        self.wake.send_replace(());
        Ok(receipt)
    }
    pub(super) fn observe(&mut self, input: &Value) -> Option<Value> {
        if let Some(visible) = input["visible"].as_bool() {
            self.visible = visible;
        }
        if let Some((id, visible, done)) = self.pending.take() {
            if done.is_closed() {
                return None;
            }
            if input["visibilityAck"] == id {
                let _ = done.send(self.visible == visible);
            } else {
                let command = json!({"id":id, "visible":visible});
                self.pending = Some((id, visible, done));
                return Some(command);
            }
        }
        // A hidden WebKit view cannot rely on its normal interval to notice a
        // move. Resend a missed wake until the native receiver echoes its revision.
        let seen = input["placementRevision"].as_u64()?;
        (seen != self.placement_revision)
            .then(|| json!({"refreshPlacement":self.placement_revision}))
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn workbench_only_accepts_public_menu_actions() {
        for body in [
            json!({"op":"state"}),
            json!({"op":"show"}),
            json!({"op":"hide"}),
            json!({"op":"dock","foreground":false}),
            json!({"op":"choose","kind":"builtin","id":"tabs-top","expectedRevision":"123"}),
        ] {
            let command: Command = serde_json::from_value(body.clone()).unwrap();
            assert_eq!(serde_json::to_value(command).unwrap(), body);
        }
        for body in [
            json!({"op":"shutdown"}),
            json!({"op":"show","pid":1}),
            json!({"op":"choose","kind":"placement","id":"desktop"}),
            json!({"op":"dock"}),
        ] {
            assert!(serde_json::from_value::<Command>(body).is_err());
        }
    }

    #[tokio::test]
    async fn placement_wake_survives_a_cancelled_read_without_changing_visibility() {
        let mut display = Display::default();
        let mut wake = display.wake.subscribe();
        let before = json!({"visible":false, "placementRevision":0});
        assert!(display.observe(&before).is_none());
        display.refresh_placement();
        wake.changed().await.unwrap();
        let command = display.observe(&before).unwrap();
        assert_eq!(command, json!({"refreshPlacement":1}));
        assert_eq!(display.observe(&before).unwrap(), command);
        assert!(
            display
                .observe(&json!({"visible":false,"placementRevision":1}))
                .is_none()
        );
        assert!(!display.visible && !display.busy());
    }

    #[tokio::test]
    async fn display_acknowledges_only_the_expected_window_and_discards_late_requests() {
        let mut display = Display::default();
        let shown = display.request(true).unwrap();
        assert!(display.request(false).is_err());
        let action = display.observe(&json!({"visible":false})).unwrap();
        assert_eq!(
            display
                .observe(&json!({"visible":false,"visibilityAck":"old"}))
                .unwrap(),
            action
        );
        assert!(
            display
                .observe(&json!({"visible":true,"visibilityAck":action["id"]}))
                .is_none()
        );
        assert!(shown.await.unwrap() && display.visible);
        drop(display.request(false).unwrap());
        assert!(display.observe(&json!({"visible":true})).is_none());
        assert!(!display.busy());
        let hide = display.request(false).unwrap();
        let action = display.observe(&json!({"visible":true})).unwrap();
        display.observe(&json!({"visible":true,"visibilityAck":action["id"]}));
        assert!(!hide.await.unwrap());
        display.set_busy(true);
        assert!(display.request(true).is_err());
    }

    #[tokio::test]
    async fn explicit_placement_preserves_hidden_state_without_touching_the_edge() {
        let dir = tempfile::tempdir().unwrap();
        let paths = Paths::new(Some(dir.path().to_owned())).unwrap();
        let app = App::new(paths, Default::default(), None, true);
        let before = {
            let mut f = app.features.lock().await;
            f.main.pref.placement = "sidebar".into();
            f.entries.insert(
                "model".into(),
                Entry::restored(Preference {
                    placement: "edge".into(),
                    ..Default::default()
                }),
            );
            f.entries["model"].owner.clone()
        };
        for invalid in [
            json!({"op":"main-placement","placement":"overlay","expectedPlacement":"desktop"}),
            json!({"op":"main-placement","placement":"overlay","lease":"expired"}),
            json!({"op":"main-placement","placement":"edge"}),
            json!({"op":"main-placement","placement":"overlay","visible":"false"}),
        ] {
            assert!(app.feature_request(invalid).await.is_err());
        }
        let state = app.feature_request(json!({"op":"main-placement","placement":"overlay","expectedPlacement":"sidebar","visible":false})).await.unwrap();
        assert_eq!(state["workbenchArrival"]["visible"], false);
        assert_eq!(state["mainPlacement"], "overlay");
        let f = app.features.lock().await;
        assert_eq!(f.entries["model"].owner, before);
        assert_eq!(f.entries["model"].pref.placement, "edge");
    }
}
