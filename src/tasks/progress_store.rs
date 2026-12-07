// [INPUT]: Authenticated progress commands and the private progress.json.
// [OUTPUT]: Versioned run state and source-checked CLI receipts.
// [POS]: Local storage independent of the task mutex and shared Reminders connector.
// [PROTOCOL]: Keep tasks/AGENTS.md in sync when changing the contract.
use super::goal::{Goal, Goals, Status};
use super::progress::{self, Progress, Report};
use crate::config::write_private;
use anyhow::{Context, Result, ensure};
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use std::{
    collections::{BTreeMap, BTreeSet},
    path::{Path, PathBuf},
};
use tokio::sync::Mutex;
use uuid::Uuid;

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Run {
    #[serde(flatten)]
    pub progress: Progress,
    pub goal: String,
    pub summary: String,
    pub completed: bool,
    pub archived: bool,
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    pub(super) goal_bound: bool,
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Store {
    pub schema: u32,
    pub revision: u64,
    pub runs: Vec<Run>,
    pub removed_runs: Vec<String>,
    // Minimal receipt: canonical run UUID -> source hash. No project or module data.
    #[serde(default, skip_serializing_if = "BTreeMap::is_empty")]
    pub finished_runs: BTreeMap<String, String>,
}

impl Default for Store {
    fn default() -> Self {
        Self {
            schema: 1,
            revision: 1,
            runs: vec![],
            removed_runs: vec![],
            finished_runs: BTreeMap::new(),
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
    /// A tombstone also wins over an active copy restored from an older backup.
    pub(crate) fn discard_history(&mut self) -> bool {
        let before = self.runs.len();
        self.runs.retain(|run| {
            let id = &run.progress.run_id;
            if run.completed {
                self.finished_runs
                    .entry(id.clone())
                    .or_insert_with(|| progress::source_key(&run.progress.thread_id));
                return false;
            }
            if run.archived && !self.removed_runs.contains(id) {
                self.removed_runs.push(id.clone());
            }
            !self.finished_runs.contains_key(id) && !self.removed_runs.contains(id)
        });
        before != self.runs.len()
    }

    // Normalize in memory for backups; install the change once when opening the local file.
    fn open_active(path: &Path) -> Result<Self> {
        let mut store = Self::read(path)?;
        if store.discard_history() {
            store.save(path)?;
        }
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

struct Project<'a> {
    key: &'a str,
    sources: &'a BTreeSet<String>,
}
impl Project<'_> {
    fn includes(&self, run: &Run) -> bool {
        match run.progress.project_key.as_deref() {
            Some(key) if key.starts_with("project:") => key == self.key,
            _ => self
                .sources
                .contains(&progress::source_key(&run.progress.thread_id)),
        }
    }
    fn state(&self, store: &Store, goals: &BTreeMap<Uuid, Goal>) -> Value {
        let runs: Vec<_> = store
            .runs
            .iter()
            .filter(|r| self.includes(r))
            .filter_map(|run| {
                let goal = bound_goal(run, goals)?;
                let mut projection = json!(run);
                projection["goalStatus"] = json!(goal.status);
                Some(projection)
            })
            .collect();
        json!({"revision":store.revision, "runs":runs})
    }
}

fn bound_goal<'a>(run: &Run, goals: &'a BTreeMap<Uuid, Goal>) -> Option<&'a Goal> {
    if !run.goal_bound {
        return None;
    }
    let goal = goals.get(&Uuid::parse_str(&run.progress.run_id).ok()?)?;
    (goal.status != Status::Complete
        && progress::belongs_to(&run.progress.thread_id, &goal.thread.to_string()))
    .then_some(goal)
}

pub struct Service {
    path: PathBuf,
    // service.lock excludes other processes. This lock serializes live progress commands.
    lock: Mutex<()>,
    migration_error: Option<String>,
    goals: Goals,
    #[cfg(test)]
    test_goals: std::sync::OnceLock<Goals>,
}
impl Service {
    pub(crate) fn new(root: &Path, migration_error: Option<String>) -> Self {
        let path = root.join(FILE);
        let migration_error =
            migration_error.or_else(|| Store::open_active(&path).err().map(|e| e.to_string()));
        Self {
            path,
            lock: Mutex::new(()),
            migration_error,
            goals: Goals::local(),
            #[cfg(test)]
            test_goals: std::sync::OnceLock::new(),
        }
    }
    #[cfg(test)]
    pub(crate) fn use_test_goals(&self, database: PathBuf) {
        assert!(self.test_goals.set(Goals::fixture(database)).is_ok());
    }

    fn goals(&self) -> &Goals {
        #[cfg(test)]
        if let Some(goals) = self.test_goals.get() {
            return goals;
        }
        &self.goals
    }
    fn read(&self) -> Result<Store> {
        if let Some(error) = &self.migration_error {
            anyhow::bail!("{error}");
        }
        Store::open_active(&self.path)
    }
    pub async fn state(&self) -> Result<Value> {
        let _guard = self.lock.lock().await;
        Ok(self.read()?.state())
    }
    pub async fn unbound_sources(&self) -> Result<BTreeSet<String>> {
        let _guard = self.lock.lock().await;
        Ok(self
            .read()?
            .runs
            .into_iter()
            .filter(|r| {
                r.progress
                    .project_key
                    .as_deref()
                    .is_none_or(|k| k.starts_with("thread:"))
            })
            .map(|r| progress::source_key(&r.progress.thread_id))
            .collect())
    }
    pub async fn project_state(
        &self,
        project_key: &str,
        source_keys: &BTreeSet<String>,
    ) -> Result<Value> {
        let _guard = self.lock.lock().await;
        let mut store = self.read()?;
        let goals = self.reconcile_goals(&mut store)?;
        Ok(Project {
            key: project_key,
            sources: source_keys,
        }
        .state(&store, &goals))
    }
    fn reconcile_goals(&self, store: &mut Store) -> Result<BTreeMap<Uuid, Goal>> {
        let ids = store
            .runs
            .iter()
            .filter(|run| run.goal_bound)
            .filter_map(|run| Uuid::parse_str(&run.progress.run_id).ok());
        let Ok(goals) = self.goals().for_runs(ids) else {
            // A locked or unavailable Codex database cannot establish that a goal was cleared.
            return Ok(BTreeMap::new());
        };
        for run in &mut store.runs {
            if run.goal_bound && bound_goal(run, &goals).is_none() {
                run.completed = true;
            }
        }
        if store.discard_history() {
            store.save(&self.path)?;
        }
        Ok(goals)
    }
    pub async fn project_command(
        &self,
        project_key: &str,
        source_keys: &BTreeSet<String>,
        input: Value,
    ) -> Result<Value> {
        let Command::SetGuidance {
            revision,
            run_id,
            module_id,
            guidance,
            deferred,
        } = serde_json::from_value(input)?
        else {
            anyhow::bail!("该操作不属于项目视图");
        };
        let project = Project {
            key: project_key,
            sources: source_keys,
        };
        let _guard = self.lock.lock().await;
        let mut store = self.read()?;
        let goals = self.reconcile_goals(&mut store)?;
        ensure!(
            store
                .run(&run_id)
                .is_some_and(|r| project.includes(r) && bound_goal(r, &goals).is_some()),
            "当前项目中没有该长任务"
        );
        ensure!(revision == store.revision, "进度已在别处更新，请刷新后再试");
        progress::guide(&mut store, &run_id, &module_id, &guidance, deferred)?;
        store.save(&self.path)?;
        Ok(project.state(&store, &goals))
    }
    pub async fn command(&self, input: Value) -> Result<Value> {
        let command: Command = serde_json::from_value(input)?;
        if matches!(command, Command::Probe) {
            return Ok(json!({"localProgress":true,"activeOnly":true,"goalOnly":true}));
        }
        let _guard = self.lock.lock().await;
        let mut store = self.read()?;
        match command {
            Command::Report { report } => {
                let id = report.run_key()?;
                if let Some(source) = store.finished_runs.get(&id) {
                    ensure!(
                        progress::belongs_to(source, &report.thread_id),
                        "该长任务属于其他聊天"
                    );
                    ensure!(report.finish, "长任务已收尾");
                    return Ok(
                        json!({"id":id,"revision":store.revision,"completed":true,"modules":[]}),
                    );
                }
                ensure!(!store.removed_runs.contains(&id), "该长任务已由用户移除");
                let thread =
                    Uuid::parse_str(&report.thread_id).context("缺少有效的 Codex 聊天身份")?;
                let goal = self
                    .goals()
                    .for_thread(thread)?
                    .context("请先在当前 Codex 聊天设置 /goal")?;
                ensure!(
                    goal.id.to_string() == id,
                    "Codex 目标已变化，请重新读取目标编号"
                );
                ensure!(
                    goal.status == Status::Active
                        || (report.finish
                            && goal.status == Status::Complete
                            && store.run(&id).is_some()),
                    "当前 Codex 目标暂停或已结束"
                );
                let previous = store.run(&id).cloned();
                let finish = report.finish;
                progress::apply(&mut store, report)?;
                if finish {
                    store.discard_history();
                    store.save(&self.path)?;
                    return Ok(
                        json!({"id":id,"revision":store.revision,"completed":true,"modules":[]}),
                    );
                }
                if store.run(&id) != previous.as_ref() {
                    store.save(&self.path)?;
                }
                Ok(
                    json!({"id": id, "revision": store.revision, "modules": store.run(&id).unwrap().progress.modules}),
                )
            }
            Command::Status { run_id, thread_id } => {
                let goals = self.reconcile_goals(&mut store)?;
                if let Some(source) = store.finished_runs.get(&run_id) {
                    ensure!(
                        progress::belongs_to(source, &thread_id),
                        "该长任务属于其他聊天"
                    );
                    return Ok(json!({"id":run_id,"completed":true,"modules":[]}));
                }
                let run = store.run(&run_id).context("长任务不存在")?;
                ensure!(
                    progress::belongs_to(&run.progress.thread_id, &thread_id),
                    "该长任务属于其他聊天"
                );
                let mut value = json!({"id":run_id,"modules":run.progress.modules,"completed":run.completed,"archived":run.archived});
                if run.goal_bound {
                    let goal = bound_goal(run, &goals).context("无法确认当前 Codex 目标")?;
                    value["goalStatus"] = json!(goal.status);
                }
                Ok(value)
            }
            Command::SetGuidance { .. } => anyhow::bail!("请从已核验的项目修改进度"),
            Command::Probe => unreachable!(),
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
    Probe,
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

#[cfg(test)]
mod tests {
    use super::*;
    use uuid::Uuid;

    fn report(run: &str, thread: &str, project_key: Option<&str>) -> Value {
        json!({"action":"report","report":{"runId":run,"threadId":thread,"projectKey":project_key,
            "goal":"goal-content","module":"module-content","title":"title-content","status":"running",
            "step":"step-content","owner":"owner-content","next":"next-content","reason":"reason-content"}})
    }

    #[tokio::test]
    async fn finish_erases_text_atomically_and_retries_cannot_reopen() {
        let root = tempfile::tempdir().unwrap();
        let service = Service::new(root.path(), None);
        let id = Uuid::new_v4().to_string();
        let source = Uuid::new_v4().to_string();
        let db = root.path().join("goals_1.sqlite");
        super::super::goal::test_goal(&db, &source, &id, "active");
        service.use_test_goals(db);
        assert_eq!(
            service.command(json!({"action":"probe"})).await.unwrap(),
            json!({"localProgress":true,"activeOnly":true,"goalOnly":true})
        );
        let first = report(&id, &source, None);
        let receipt = service.command(first.clone()).await.unwrap();
        let mut guide = json!({"action":"set-guidance","revision":receipt["revision"],"runId":id,
            "moduleId":"module-content","guidance":"user-content","deferred":true});
        let sources = BTreeSet::from([progress::source_key(&source)]);
        let project = format!("project:{}", "a".repeat(64));
        service
            .project_command(&project, &sources, guide.clone())
            .await
            .unwrap();
        let mut finish = first.clone();
        finish["report"]["finish"] = true.into();
        let path = root.path().join(FILE);
        let before = std::fs::read(&path).unwrap();
        assert!(service.command(finish.clone()).await.is_err());
        assert_eq!(std::fs::read(&path).unwrap(), before);
        finish["report"]["status"] = "done".into();
        let done = service.command(finish.clone()).await.unwrap();
        assert_eq!(done["id"], id);
        assert_eq!(done["completed"], true);
        assert_eq!(done["modules"], json!([]));
        let bytes = std::fs::read(&path).unwrap();
        assert!(!String::from_utf8_lossy(&bytes).contains("-content"));
        let reopened = Service::new(root.path(), None);
        assert_eq!(reopened.state().await.unwrap()["runs"], json!([]));
        assert!(reopened.unbound_sources().await.unwrap().is_empty());
        assert_eq!(reopened.command(finish.clone()).await.unwrap(), done);
        assert!(reopened.command(first).await.is_err());
        finish["report"]["threadId"] = Uuid::new_v4().to_string().into();
        assert!(reopened.command(finish).await.is_err());
        guide["revision"] = done["revision"].clone();
        assert!(
            reopened
                .project_command(&project, &sources, guide)
                .await
                .is_err()
        );
        assert_eq!(bytes, std::fs::read(&path).unwrap());
    }

    #[tokio::test]
    async fn project_state_and_guidance_share_membership_for_bound_fallback_and_legacy_runs() {
        let root = tempfile::tempdir().unwrap();
        let service = Service::new(root.path(), None);
        let a = format!("project:{}", "a".repeat(64));
        let b = format!("project:{}", "b".repeat(64));
        let ids = (0..4)
            .map(|_| Uuid::new_v4().to_string())
            .collect::<Vec<_>>();
        let threads = (0..4)
            .map(|_| Uuid::new_v4().to_string())
            .collect::<Vec<_>>();
        let sources = BTreeSet::from([
            progress::source_key(&threads[2]),
            progress::source_key(&threads[3]),
        ]);
        let database = root.path().join("goals_1.sqlite");
        service.use_test_goals(database.clone());
        for ((id, thread), key) in
            ids.iter()
                .zip(&threads)
                .zip([Some(a.as_str()), Some(b.as_str()), None, None])
        {
            super::super::goal::test_goal(&database, thread, id, "active");
            service.command(report(id, thread, key)).await.unwrap();
        }
        let path = root.path().join(FILE);
        let mut disk = Store::read(&path).unwrap();
        disk.runs[3].progress.project_key = None; // pre-project active run
        disk.save(&path).unwrap();
        assert_eq!(service.unbound_sources().await.unwrap(), sources);
        let visible = service.project_state(&a, &sources).await.unwrap();
        let run_ids = |v: &Value| {
            v["runs"]
                .as_array()
                .unwrap()
                .iter()
                .map(|r| r["runId"].as_str().unwrap().to_owned())
                .collect::<Vec<_>>()
        };
        assert_eq!(
            run_ids(&visible),
            [&ids[0], &ids[2], &ids[3]].map(String::clone)
        );
        assert_eq!(
            run_ids(&service.project_state(&b, &BTreeSet::new()).await.unwrap()),
            [ids[1].clone()]
        );
        let mut guide = json!({"action":"set-guidance","revision":visible["revision"],"runId":ids[1],
            "moduleId":"module-content","guidance":"check","deferred":true});
        assert!(
            service
                .project_command(&a, &sources, guide.clone())
                .await
                .is_err()
        );
        guide["runId"] = ids[3].clone().into();
        let updated = service
            .project_command(&a, &sources, guide.clone())
            .await
            .unwrap();
        assert_eq!(run_ids(&updated), run_ids(&visible));
        assert!(service.project_command(&a, &sources, guide).await.is_err());
        // A newer report can bind a previously unknown run. A known project stays fixed.
        service
            .command(report(&ids[2], &threads[2], Some(&a)))
            .await
            .unwrap();
        service
            .command(report(&ids[2], &threads[2], Some(&b)))
            .await
            .unwrap();
        assert!(
            run_ids(&service.project_state(&a, &BTreeSet::new()).await.unwrap()).contains(&ids[2])
        );
    }

    #[tokio::test]
    async fn only_the_current_goal_can_report_and_paused_goals_resume_the_same_run() {
        let root = tempfile::tempdir().unwrap();
        let db = root.path().join("goals_1.sqlite");
        let service = Service::new(root.path(), None);
        service.use_test_goals(db.clone());
        let thread = Uuid::new_v4().to_string();
        let id = Uuid::new_v4().to_string();
        let input = report(&id, &thread, None);
        assert!(service.command(input.clone()).await.is_err());
        assert!(!root.path().join(FILE).exists());
        super::super::goal::test_goal(&db, &thread, &id, "active");
        service.command(input.clone()).await.unwrap();
        let project = format!("project:{}", "a".repeat(64));
        let sources = BTreeSet::from([progress::source_key(&thread)]);
        super::super::goal::test_goal(&db, &thread, &id, "paused");
        assert!(service.command(input.clone()).await.is_err());
        assert_eq!(
            service.project_state(&project, &sources).await.unwrap()["runs"][0]["goalStatus"],
            "paused"
        );
        super::super::goal::test_goal(&db, &thread, &id, "active");
        let resumed = service.command(input.clone()).await.unwrap();
        assert_eq!(resumed["id"], id);
        let replacement = Uuid::new_v4().to_string();
        super::super::goal::test_goal(&db, &thread, &replacement, "active");
        assert!(service.command(input.clone()).await.is_err());
        assert_eq!(
            service.project_state(&project, &sources).await.unwrap()["runs"],
            json!([])
        );
        assert!(
            !std::fs::read_to_string(root.path().join(FILE))
                .unwrap()
                .contains("-content")
        );
        assert_eq!(
            service
                .command(report(&replacement, &thread, None))
                .await
                .unwrap()["id"],
            replacement
        );
    }
}
