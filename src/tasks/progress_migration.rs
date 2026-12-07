// [INPUT]: Legacy task file, including root fields, old reminder identities and dispatched intents.
// [OUTPUT]: Idempotent migration into progress.json and a task store with isolated Apple summaries.
// [POS]: Runs under the data directory's exclusive service.lock before the sync worker starts.
// [PROTOCOL]: Keep tasks/AGENTS.md in sync when changing the contract.
use super::{
    model::{ReminderIdentity, Store, task_marker_id},
    progress, progress_store,
};
use anyhow::{Context, Result, ensure};
use serde::Deserialize;
use std::{
    collections::{BTreeMap, BTreeSet},
    path::Path,
};

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub(super) struct Legacy {
    #[serde(flatten)]
    pub store: Store,
    #[serde(default)]
    pub progress: BTreeMap<String, progress::Progress>,
    #[serde(default)]
    pub removed_progress: Vec<String>,
    #[serde(default)]
    pub progress_sync_enabled: bool,
}

impl Legacy {
    pub fn needs_migration(&self) -> bool {
        self.progress_sync_enabled || !self.progress.is_empty() || !self.removed_progress.is_empty()
    }

    pub fn split(&mut self, root: &Path) -> Result<()> {
        let tasks = &mut self.store;
        let ids: BTreeSet<_> = self
            .progress
            .keys()
            .chain(&self.removed_progress)
            .cloned()
            .collect();
        if !ids.is_empty() {
            let path = root.join(progress_store::FILE);
            let mut runs = progress_store::Store::read(&path)?;
            let mut changed = runs.discard_history();
            for task in &tasks.tasks {
                let Some(old) = self.progress.get(&task.id) else {
                    continue;
                };
                ensure!(old.run_id == task.id, "旧长任务的编号不一致，已保留原数据");
                if let Some(existing) = runs.runs.iter_mut().find(|r| r.progress.run_id == task.id)
                {
                    ensure!(
                        progress::source_key(&old.thread_id)
                            == progress::source_key(&existing.progress.thread_id),
                        "同一长任务编号的来源聊天不一致，已保留原数据"
                    );
                    existing.completed |= task.fields.completed;
                    existing.archived |= task.archived;
                } else if !runs.finished_runs.contains_key(&task.id)
                    && !runs.removed_runs.contains(&task.id)
                    && !self.removed_progress.contains(&task.id)
                {
                    let mut progress = old.clone();
                    progress.thread_id = super::progress::source_key(&progress.thread_id);
                    runs.runs.push(progress_store::Run {
                        goal_bound: false,
                        progress,
                        goal: task.fields.title.clone(),
                        summary: task.fields.notes.clone(),
                        completed: task.fields.completed,
                        archived: task.archived,
                    });
                    changed = true;
                }
            }
            ensure!(
                self.progress
                    .keys()
                    .all(|id| tasks.tasks.iter().any(|t| t.id == *id)
                        || self.removed_progress.contains(id)),
                "旧长任务缺少目标记录，已保留原数据"
            );
            for id in &self.removed_progress {
                if !runs.removed_runs.contains(id) {
                    runs.removed_runs.push(id.clone());
                    changed = true;
                }
            }
            // Install the destination first. A retry keeps the already installed run and its revision.
            changed |= runs.discard_history();
            if changed {
                runs.save(&path)?;
            }
            // Persist the destination directory entry before removing the source records.
            std::fs::File::open(root)?.sync_all()?;
        }

        detach(tasks, &ids);
        tasks.revision = tasks.revision.checked_add(1).context("任务修订号超限")?;
        Ok(())
    }
}

// Backup projections and restore/undo previews operate on copies; never modify a source archive.
pub(crate) fn strip_legacy_history(value: &mut serde_json::Value) -> Result<bool> {
    let Some(progress) = value.get("progress").and_then(|v| v.as_object()) else {
        return Ok(false);
    };
    if progress.is_empty() {
        return Ok(false);
    }
    let mut legacy: Legacy = serde_json::from_value(value.clone())?;
    let ids: BTreeSet<_> = legacy
        .store
        .tasks
        .iter()
        .filter(|t| {
            legacy.progress.contains_key(&t.id)
                && (t.archived || t.fields.completed || legacy.removed_progress.contains(&t.id))
        })
        .map(|t| t.id.clone())
        .collect();
    if ids.is_empty() {
        return Ok(false);
    }
    detach(&mut legacy.store, &ids);
    for id in ids {
        legacy.progress.remove(&id);
        if !legacy.removed_progress.contains(&id) {
            legacy.removed_progress.push(id);
        }
    }
    value["tasks"] = serde_json::to_value(legacy.store.tasks)?;
    value["collapsedTasks"] = serde_json::to_value(legacy.store.collapsed_tasks)?;
    value["inflight"] = serde_json::to_value(legacy.store.inflight)?;
    value["isolatedReminders"] = serde_json::to_value(legacy.store.isolated_reminders)?;
    value["progress"] = serde_json::to_value(legacy.progress)?;
    value["removedProgress"] = serde_json::to_value(legacy.removed_progress)?;
    Ok(true)
}

fn detach(tasks: &mut Store, ids: &BTreeSet<String>) {
    let mut reserved: Vec<_> = ids
        .iter()
        .map(|id| ReminderIdentity {
            id: String::new(),
            calendar_id: None,
            external_id: None,
            marker: Some(format!("palboo://task/{id}")),
        })
        .collect();
    for task in tasks.tasks.iter().filter(|t| ids.contains(&t.id)) {
        reserved.extend(
            task.remote
                .iter()
                .chain(task.conflict.iter().map(|c| &c.remote))
                .map(ReminderIdentity::from),
        );
    }
    reserved.extend(
        tasks
            .deleted_reminders
            .iter()
            .filter(|r| {
                r.marker
                    .as_deref()
                    .and_then(task_marker_id)
                    .is_some_and(|id| ids.contains(id))
            })
            .cloned(),
    );
    if tasks
        .inflight
        .as_ref()
        .is_some_and(|i| ids.contains(&i.task_id))
    {
        // Reserve both a delayed create's marker and an update's baseline before retiring it.
        let intent = tasks.inflight.take().unwrap();
        reserved.extend(intent.expected.iter().map(ReminderIdentity::from));
    }
    for identity in reserved {
        tasks.isolate(identity);
    }
    tasks.tasks.retain(|t| !ids.contains(&t.id));
    tasks.collapsed_tasks.retain(|id| !ids.contains(id));
    for task in &mut tasks.tasks {
        if task
            .fields
            .parent_id
            .as_ref()
            .is_some_and(|id| ids.contains(id))
        {
            task.fields.parent_id = None;
        }
    }
}
