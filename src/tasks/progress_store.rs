// [INPUT]: Authenticated progress commands and the private progress.json.
// [OUTPUT]: Versioned run state and source-checked CLI receipts.
// [POS]: Local storage independent of the task mutex and EventKit worker.
// [PROTOCOL]: Keep tasks/AGENTS.md in sync when changing the contract.
use super::progress::{self, Progress, Report};
use crate::config::write_private;
use anyhow::{Context, Result, ensure};
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use std::path::{Path, PathBuf};
use tokio::sync::Mutex;

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Run {
    #[serde(flatten)]
    pub progress: Progress,
    pub goal: String,
    pub summary: String,
    pub completed: bool,
    pub archived: bool,
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Store {
    pub schema: u32,
    pub revision: u64,
    pub runs: Vec<Run>,
    pub removed_runs: Vec<String>,
}

impl Default for Store {
    fn default() -> Self {
        Self {
            schema: 1,
            revision: 1,
            runs: vec![],
            removed_runs: vec![],
        }
    }
}

pub const FILE: &str = "progress.json";
pub const SYNC_REMOVED: &str = "长任务进度仅保存在本机，已停用提醒事项摘要同步";

impl Store {
    pub(super) fn read(path: &Path) -> Result<Self> {
        let bytes = match std::fs::read(path) {
            Ok(bytes) => bytes,
            Err(error) if error.kind() == std::io::ErrorKind::NotFound => {
                return Ok(Self::default());
            }
            Err(error) => return Err(error.into()),
        };
        let store: Self = serde_json::from_slice(&bytes).context("进度文件损坏，已保留原数据")?;
        ensure!(store.schema == 1, "长任务进度版本不受支持");
        Ok(store)
    }
    pub(super) fn save(&mut self, path: &Path) -> Result<()> {
        self.revision = self.revision.checked_add(1).context("长任务修订号超限")?;
        write_private(path, &serde_json::to_vec_pretty(self)?)
    }
    fn state(&self) -> Value {
        json!({"revision": self.revision, "runs": self.runs})
    }
    fn run(&self, id: &str) -> Option<&Run> {
        self.runs.iter().find(|r| r.progress.run_id == id)
    }
}

pub struct Service {
    path: PathBuf,
    // service.lock excludes other processes. This lock serializes live progress commands.
    lock: Mutex<()>,
    migration_error: Option<String>,
}
impl Service {
    pub(crate) fn new(root: &Path, migration_error: Option<String>) -> Self {
        Self {
            path: root.join(FILE),
            lock: Mutex::new(()),
            migration_error,
        }
    }
    fn read(&self) -> Result<Store> {
        if let Some(error) = &self.migration_error {
            anyhow::bail!("{error}");
        }
        Store::read(&self.path)
    }
    pub async fn state(&self) -> Result<Value> {
        let _guard = self.lock.lock().await;
        Ok(self.read()?.state())
    }
    pub async fn command(&self, input: Value) -> Result<Value> {
        let command: Command = serde_json::from_value(input)?;
        let _guard = self.lock.lock().await;
        let mut store = self.read()?;
        match command {
            Command::Report { report } => {
                let previous = store.run(&report.run_key()?).cloned();
                let id = progress::apply(&mut store, report)?;
                if store.run(&id) != previous.as_ref() {
                    store.save(&self.path)?;
                }
                Ok(
                    json!({"id": id, "revision": store.revision, "modules": store.run(&id).unwrap().progress.modules}),
                )
            }
            Command::Status { run_id, thread_id } => {
                let run = store.run(&run_id).context("长任务不存在")?;
                ensure!(
                    progress::belongs_to(&run.progress.thread_id, &thread_id),
                    "该长任务属于其他聊天"
                );
                Ok(
                    json!({"id":run_id,"modules":run.progress.modules,"completed":run.completed,"archived":run.archived}),
                )
            }
            Command::SetGuidance {
                revision,
                run_id,
                module_id,
                guidance,
                deferred,
            } => {
                ensure!(revision == store.revision, "进度已在别处更新，请刷新后再试");
                progress::guide(&mut store, &run_id, &module_id, &guidance, deferred)?;
                store.save(&self.path)?;
                Ok(store.state())
            }
        }
    }
}

#[derive(Deserialize)]
#[serde(
    tag = "action",
    rename_all = "kebab-case",
    rename_all_fields = "camelCase",
    deny_unknown_fields
)]
enum Command {
    Report {
        report: Report,
    },
    Status {
        run_id: String,
        thread_id: String,
    },
    SetGuidance {
        revision: u64,
        run_id: String,
        module_id: String,
        guidance: String,
        deferred: bool,
    },
}
