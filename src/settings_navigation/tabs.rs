// [INPUT]: Explicit settings opens from the connected host and its local browser targets.
// [OUTPUT]: Mark verified in-host settings pages for native sizing and hand off the selected tab.
// [POS]: On-demand tab handoff. The host selects the destination, never an arbitrary target ID.
// [PROTOCOL]: Keep src/AGENTS.md in sync.
use crate::{
    cdp::{self, Client, Target},
    state::App,
};
use anyhow::{Context, Result, bail, ensure};
use futures_util::future::join_all;
use reqwest::Url;
use serde_json::{Value, json};
use std::{sync::Arc, time::Duration};
use tokio::time::{Instant, sleep, timeout};
use uuid::Uuid;

pub(crate) struct Opening {
    ticket: Uuid,
    endpoint: String,
    destination: Url,
    previous: Vec<Target>,
}

fn local_settings(target: &Target) -> Option<Url> {
    if target.kind != "page" || !matches!(target.title.as_str(), "Palboo Settings" | "Palboo 设置")
    {
        return None;
    }
    let url = Url::parse(&target.url).ok()?;
    (url.scheme() == "http"
        && matches!(url.host_str(), Some("127.0.0.1" | "localhost"))
        && url.path() == "/"
        && url.username().is_empty()
        && url.password().is_none())
    .then_some(url)
}

// Older dev tabs can outlive their local port. Require the supervisor's own settings module as
// well as the rendered product UI. An unrelated loopback page with the same title is insufficient.
const INSPECT: &str = r#"(expected => {
    const root = document.querySelector('#root > .settings-app[data-settings-category]');
    if (location.origin !== expected || location.pathname !== '/' || !root?.querySelector('nav.settings-nav') || !root.querySelector('a[href="https://palboo.0xtotoro.com/"]')) return null;
    // The same URL can be opened externally. Only this host's browser targets get the marker.
    document.documentElement.dataset.settingsEmbedded = 'true';
    try { sessionStorage.setItem('palboo-settings-embedded', 'true'); } catch {}
    const ready = document.documentElement.dataset.palbooSettingsReady;
    return { ready: ready === 'true', legacy: ready === undefined, visible: !document.hidden,
        dev: Array.from(document.scripts).some(s => s.src === location.origin + '/__buddy_dev.js'),
        tab: new URL(location.href).searchParams.get('settings-tab') };
})"#;

async fn inspect(target: &Target, origin: &str) -> Option<(Value, String)> {
    let page = Client::connect(&target.web_socket_debugger_url)
        .await
        .ok()?;
    let state = page
        .evaluate(format!("{INSPECT}({})", json!(origin)))
        .await
        .ok()?;
    if !state.is_object() {
        return None;
    }
    let info = page.request("Target.getTargetInfo", json!({})).await.ok()?;
    let info = &info["targetInfo"];
    if info["targetId"] != target.id {
        return None;
    }
    Some((state, info["browserContextId"].as_str()?.to_owned()))
}

impl Opening {
    fn matches_tab(&self, url: &Url, key: &str) -> bool {
        url.origin() == self.destination.origin()
            && url.path() == self.destination.path()
            && url
                .query_pairs()
                .any(|(k, v)| k == "settings-tab" && v == key)
    }

    async fn winner(&self, key: &str) -> Result<(String, String)> {
        let deadline = Instant::now() + Duration::from_secs(5);
        let origin = self.destination.origin();
        loop {
            let pages = cdp::discover_all(&self.endpoint).await?;
            let candidates = pages
                .iter()
                .filter(|t| local_settings(t).is_some_and(|url| self.matches_tab(&url, key)));
            let found = join_all(candidates.map(|t| async {
                let (state, context) = inspect(t, &origin.ascii_serialization()).await?;
                (state["ready"] == true && state["visible"] == true && state["tab"] == key)
                    .then_some((t.id.clone(), context))
            }))
            .await
            .into_iter()
            .flatten()
            .collect::<Vec<_>>();
            if let [winner] = found.as_slice() {
                return Ok(winner.clone());
            }
            if Instant::now() >= deadline {
                bail!("新设置页尚未确认就绪，已保留原页，请重试");
            }
            sleep(Duration::from_millis(150)).await;
        }
    }

    async fn finish(&self, host: &Client, key: &str) -> Result<()> {
        let (keep, context) = self.winner(key).await?;
        let mut closed = Vec::new();
        for target in self.previous.iter().filter(|t| t.id != keep) {
            let Some(mut old) = local_settings(target) else {
                continue;
            };
            let Some((state, scope)) = inspect(target, &old.origin().ascii_serialization()).await
            else {
                continue;
            };
            if scope != context
                || (old.origin() != self.destination.origin()
                    && state["dev"] != true
                    && state["legacy"] == true)
            {
                continue;
            }
            // Check the replacement again immediately before each close. The old page may have
            // navigated since enumeration, so also verify the target's current URL and identity.
            let fresh = host
                .request("Target.getTargetInfo", json!({"targetId": &target.id}))
                .await?;
            let old_now = &fresh["targetInfo"];
            let old_url = old_now["url"]
                .as_str()
                .and_then(|s| Url::parse(s).ok())
                .map(|mut u| {
                    u.set_fragment(None);
                    u
                });
            old.set_fragment(None);
            if old_url.as_ref() != Some(&old) || old_now["targetId"] != target.id {
                continue;
            }
            let current = host
                .request("Target.getTargetInfo", json!({"targetId": &keep}))
                .await?;
            let current_url = current["targetInfo"]["url"]
                .as_str()
                .and_then(|s| Url::parse(s).ok());
            ensure!(
                current_url.is_some_and(|u| self.matches_tab(&u, key)),
                "当前设置页已变化，已停止回收"
            );
            let result = host
                .request("Target.closeTarget", json!({"targetId": &target.id}))
                .await?;
            ensure!(result["success"] == true, "旧设置页未关闭，请重试");
            closed.push(&target.id);
        }
        if !closed.is_empty() {
            let deadline = Instant::now() + Duration::from_secs(2);
            loop {
                let pages = cdp::discover_all(&self.endpoint).await?;
                ensure!(pages.iter().any(|t| t.id == keep), "当前设置页已关闭");
                if !pages.iter().any(|t| closed.contains(&&t.id)) {
                    break;
                }
                ensure!(Instant::now() < deadline, "旧设置页尚未关闭，请重试");
                sleep(Duration::from_millis(100)).await;
            }
        }
        Ok(())
    }
}

impl App {
    pub(crate) async fn settings_tab_operation(
        &self,
        host: &Arc<Client>,
        data: &Value,
    ) -> Result<Value> {
        let endpoint = self.view().connection.endpoint.context("Codex 已断开")?;
        let mut active = self.settings_opening.lock().await;
        if let Some(done) = data.get("completed") {
            let Some(opening) = active.as_ref().filter(|o| {
                done.as_str().and_then(|s| Uuid::parse_str(s).ok()) == Some(o.ticket)
                    && o.endpoint == endpoint
            }) else {
                return Ok(json!({"cancelled":true}));
            };
            let key = data["tabKey"].as_str().context("缺少设置页标识")?;
            ensure!(Uuid::parse_str(key).is_ok(), "设置页标识无效");
            let result = timeout(Duration::from_secs(8), opening.finish(host, key)).await;
            *active = None;
            result.context("设置页交接未完成，请重试。")??;
            drop(active);
            // A settings tab already on screen receives neither a new document nor a visibility event.
            if data["refreshAppearance"] == true {
                self.refresh_settings_appearance().await;
            }
            return Ok(json!({"status":"ok"}));
        }
        let url = self.settings_destination(data["section"].as_str())?;
        let ticket = Uuid::new_v4();
        let previous = cdp::discover_all(&endpoint)
            .await?
            .into_iter()
            .filter(|t| local_settings(t).is_some())
            .collect();
        *active = Some(Opening {
            ticket,
            endpoint,
            destination: Url::parse(&url)?,
            previous,
        });
        Ok(json!({"status":"ok","target":"web","url":url,"opening":ticket.to_string()}))
    }
}
