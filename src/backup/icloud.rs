// [INPUT]: Current local profile, opt-in revision and an existing iCloud Drive root.
// [OUTPUT]: Immutable settings overlays and local success/error checkpoints.
// [POS]: Runs under the existing server lock. The scheduler never imports an archive.
// [PROTOCOL]: Update backup/AGENTS.md when changing this contract.
use super::{archive, icloud_folder, portable, snapshot};
use crate::config::{Paths, write_private};
use anyhow::{Context, Result, ensure};
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use std::{fs, path::Path, time::Duration};
use uuid::Uuid;

const FILE: &str = "icloud-backup.json";
const DAY: u64 = 24 * 60 * 60;
const RETRY: u64 = 15 * 60;

#[derive(Serialize, Deserialize, Clone)]
struct Export {
    at: u64,
    id: String,
    fingerprint: String,
}
#[derive(Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct State {
    enabled: bool,
    revision: u64,
    writer: String,
    last: Option<Export>,
    last_success: Option<u64>,
    pending: Option<Export>,
    error: Option<String>,
}
impl State {
    fn load(paths: &Paths) -> Result<Self> {
        let Some(bytes) = snapshot::read(&paths.root, FILE)? else {
            return Ok(Self::default());
        };
        let state: Self = serde_json::from_slice(&bytes).context("无法读取自动备份设置")?;
        for id in std::iter::once(&state.writer)
            .chain(state.last.iter().chain(&state.pending).map(|e| &e.id))
        {
            ensure!(
                Uuid::parse_str(id).is_ok() && id.len() == 32,
                "自动备份编号无效"
            );
        }
        Ok(state)
    }
    fn save(&self, paths: &Paths) -> Result<()> {
        write_private(&paths.root.join(FILE), &serde_json::to_vec(self)?)?;
        fs::File::open(&paths.root)?.sync_all()?;
        Ok(())
    }
    fn filename(&self, paths: &Paths, export: &Export) -> String {
        let env = if paths.root.ends_with("target/dev/real") {
            "Dev"
        } else {
            "Local"
        };
        let date = chrono::DateTime::from_timestamp(export.at as i64, 0)
            .map(|t| t.format("%Y-%m-%d").to_string())
            .unwrap_or_else(|| export.at.to_string());
        format!(
            "Palboo-{date}-{env}-{}-{}.palboo",
            &self.writer[..8],
            export.id
        )
    }
    fn status(&self, paths: &Paths) -> Value {
        let folder =
            dirs::home_dir().map(|p| p.join(icloud_folder::DRIVE).join(icloud_folder::FOLDER));
        json!({"enabled":self.enabled, "revision":self.revision, "folder":folder,
            "lastSuccess": self.last_success,
            "lastFile":self.last.as_ref().and_then(|e|folder.as_ref().map(|p| p.join(self.filename(paths,e)))),
            "error":self.error})
    }
}
#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct Update {
    #[serde(rename = "op")]
    _op: String,
    enabled: bool,
    expected_revision: u64,
}
pub(super) fn configure(paths: &Paths, input: Value) -> Result<Value> {
    let update: Update = serde_json::from_value(input).context(crate::i18n::text(
        "自动备份设置无效",
        "Invalid automatic backup settings",
    ))?;
    let mut state = State::load(paths)?;
    ensure!(
        state.revision == update.expected_revision,
        crate::i18n::text(
            "自动备份设置已变化，请刷新",
            "Backup settings changed. Refresh and try again."
        )
    );
    if state.enabled != update.enabled {
        state.enabled = update.enabled;
        state.revision = state.revision.checked_add(1).context("自动备份修订无效")?;
        state.error = None;
        if state.writer.is_empty() {
            state.writer = Uuid::new_v4().simple().to_string();
        }
        state.save(paths)?;
    }
    Ok(state.status(paths))
}
fn export(state: &mut State, paths: &Paths, home: Option<&Path>, now: u64) -> Result<bool> {
    let dir = home
        .and_then(|p| icloud_folder::open(p).ok())
        .context("folderUnavailable")?;
    let mut archive = snapshot::stable_capture(paths, false, false)
        .and_then(portable::settings)
        .map_err(|_| anyhow::anyhow!("snapshotFailed"))?;
    let fingerprint = snapshot::fingerprint(&archive)?;
    if let Some(last) = &state.last
        && last.fingerprint == fingerprint
        && icloud_folder::contains(&dir, &state.filename(paths, last))
            .context("folderUnavailable")?
    {
        return Ok(false);
    }
    // Persist the identity before publishing. A restart after rename but before recording
    // success reconciles the same bytes at the same name without overwriting anything.
    let checkpoint = match &state.pending {
        Some(e) if e.fingerprint == fingerprint => e.clone(),
        _ => {
            let e = Export {
                at: now,
                id: Uuid::new_v4().simple().to_string(),
                fingerprint,
            };
            state.pending = Some(e.clone());
            state.save(paths).context("checkpointFailed")?;
            e
        }
    };
    archive.created_at = checkpoint.at;
    let bytes = archive::encode(&archive, "").map_err(|_| anyhow::anyhow!("snapshotFailed"))?;
    icloud_folder::publish(&dir, &state.filename(paths, &checkpoint), &bytes)
        .context("writeFailed")?;
    state.last = Some(checkpoint);
    state.last_success = Some(now);
    Ok(true)
}
#[derive(Debug, PartialEq)]
enum Next {
    Disabled,
    After(u64),
    OnChange,
}

async fn wait(next: Next, root: &Path) {
    use notify::{RecursiveMode, Watcher};
    match next {
        Next::Disabled => std::future::pending().await,
        Next::After(secs) => tokio::time::sleep(Duration::from_secs(secs)).await,
        Next::OnChange => {
            // The daily deadline passed with no changes. Only now watch for edits;
            // a periodic pass covers dropped events and unavailable filesystem watches.
            let (changed, mut events) = tokio::sync::mpsc::channel(1);
            let watcher =
                notify::recommended_watcher(move |event: notify::Result<notify::Event>| {
                    if let Ok(event) = event
                        && !matches!(event.kind, notify::EventKind::Access(_))
                        && (event.need_rescan()
                            || event.paths.iter().any(|p| {
                                p.file_name().and_then(|n| n.to_str()).is_some_and(|n| {
                                    snapshot::FILES.contains(&n)
                                        && ![
                                            "secrets.json",
                                            "progress.json",
                                            "terminology-store.json",
                                            "terminology-library.json",
                                            "terminology-manual.json",
                                        ]
                                        .contains(&n)
                                })
                            }))
                    {
                        let _ = changed.try_send(());
                    }
                })
                .and_then(|mut w| {
                    w.watch(root, RecursiveMode::NonRecursive)?;
                    Ok(w)
                });
            if watcher.is_ok() {
                tokio::select! {
                    _ = events.recv() => tokio::time::sleep(Duration::from_secs(3)).await,
                    _ = tokio::time::sleep(Duration::from_secs(RETRY)) => (),
                }
            } else {
                tokio::time::sleep(Duration::from_secs(RETRY)).await;
            }
        }
    }
}

fn tick(paths: &Paths, home: Option<&Path>, now: u64) -> Result<Next> {
    let mut state = State::load(paths)?;
    if !state.enabled {
        return Ok(Next::Disabled);
    }
    if let Some(at) = state.last_success {
        let elapsed = now.saturating_sub(at);
        if elapsed < DAY && now >= at {
            return Ok(Next::After(DAY - elapsed));
        }
    }
    let result = export(&mut state, paths, home, now);
    let delay = match result {
        Ok(written) => {
            if written || state.pending.is_some() || state.error.is_some() {
                state.pending = None;
                state.error = None;
                state.save(paths)?;
            }
            if written {
                Next::After(DAY)
            } else {
                Next::OnChange
            }
        }
        Err(error) => {
            let code = error.to_string();
            if state.error.as_ref() != Some(&code) {
                state.error = Some(code);
                state.save(paths)?;
            }
            Next::After(RETRY)
        }
    };
    Ok(delay)
}

impl super::Coordinator {
    pub(super) fn icloud_status(&self, paths: &Paths) -> Result<Value> {
        let mut status = State::load(paths)?.status(paths);
        if self
            .icloud_checkpoint_error
            .load(std::sync::atomic::Ordering::Acquire)
        {
            status["error"] = "checkpointFailed".into();
        }
        Ok(status)
    }
    pub fn watch_icloud(
        self: &std::sync::Arc<Self>,
        paths: Paths,
        mut closing: tokio::sync::watch::Receiver<bool>,
    ) -> tokio::task::JoinHandle<()> {
        let this = self.clone();
        tokio::spawn(async move {
            loop {
                if *closing.borrow() {
                    break;
                }
                let delay = {
                    let _guard = this.inner.lock().await;
                    let paths = paths.clone();
                    tokio::task::spawn_blocking(move || {
                        tick(&paths, dirs::home_dir().as_deref(), super::now())
                    })
                    .await
                };
                this.icloud_checkpoint_error.store(
                    !matches!(delay, Ok(Ok(_))),
                    std::sync::atomic::Ordering::Release,
                );
                let delay = match delay {
                    Ok(Ok(d)) => d,
                    _ => {
                        tracing::warn!("无法检查本机 iCloud 备份记录");
                        Next::After(RETRY)
                    }
                };
                tokio::select! {
                    _ = closing.wait_for(|v| *v) => break,
                    _ = this.icloud_changed.notified() => {},
                    _ = wait(delay, &paths.root) => {},
                }
            }
        })
    }
}

#[cfg(test)]
#[path = "icloud_tests.rs"]
mod tests;
