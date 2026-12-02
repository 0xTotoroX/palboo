// [INPUT]: Authenticated board commands, local store and EventKit DTO transport.
// [OUTPUT]: Independent board/sync lifecycle, 3-level outline validation/collapse, custom group removal, durable edits and conflict recovery.
// [POS]: Local task service; no dependency on Codex sessions or model control.
// [PROTOCOL]: Keep tasks/AGENTS.md in sync when changing the contract.
mod apple_lists;
mod bridge;
mod hierarchy;
pub mod model;
pub mod native;
pub mod progress;
#[cfg(test)]
mod tests;
pub mod window;
use crate::config::{Paths, write_private};
use anyhow::{Context, Result, bail, ensure};
pub use apple_lists::AppleList;
use model::*;
use serde_json::{Value, json};
use std::{
    process::Child,
    sync::{
        Arc,
        atomic::{AtomicBool, Ordering},
    },
};
use tokio::sync::{Mutex, Notify};

pub struct Service {
    pub inner: Mutex<Inner>,
    paths: Paths,
    desired: AtomicBool,
    progress_desired: AtomicBool,
    wake: Notify,
}
pub struct Inner {
    pub store: Store,
    error: Option<String>,
    pub status: String,
    pub window: Option<Child>,
    pub lease: String,
    pub reveal: u64,
}
fn valid_column(columns: &[BoardColumn], column: &str) -> bool {
    column == "waiting" || columns.iter().any(|c| c.id == column && c.id != "done")
}
fn promote_children(tasks: &mut [Task], parent_id: &str) {
    for child in tasks {
        if child.fields.parent_id.as_deref() == Some(parent_id) {
            child.fields.parent_id = None;
        }
    }
}
fn validate_and_sync_parent(
    tasks: &[Task],
    task_id: Option<&str>,
    fields: &mut Fields,
) -> Result<()> {
    let Some(pid) = fields.parent_id.as_deref() else {
        return Ok(());
    };
    if let Some(id) = task_id {
        ensure!(pid != id, "任务不能设为自身的子任务");
        ensure!(
            !tasks
                .iter()
                .any(|t| t.id != id && t.fields.parent_id.as_deref() == Some(id)),
            "已有子任务的任务不能嵌套到其他任务下"
        );
    }
    let parent = tasks.iter().find(|t| t.id == pid).context("父任务不存在")?;
    ensure!(!parent.archived, "不能嵌套到已归档任务下");
    ensure!(
        parent.fields.parent_id.is_none(),
        "最多支持三级层级，不能在子任务下继续创建子任务"
    );
    fields.column = parent.fields.column.clone();
    Ok(())
}
impl Inner {
    fn window_open(&mut self) -> bool {
        self.window
            .as_mut()
            .is_some_and(|child| !matches!(child.try_wait(), Ok(Some(_))))
    }
}
impl Service {
    pub fn load(paths: &Paths) -> Arc<Self> {
        let loaded = match std::fs::read(paths.root.join("tasks.json")) {
            Ok(bytes) => serde_json::from_slice::<Store>(&bytes)
                .context("任务文件损坏，已停止写入以保留原数据")
                .and_then(|mut s| {
                    ensure!([1, 2].contains(&s.schema), "任务数据版本不受支持");
                    if s.schema == 1 {
                        // Keep an application-managed recovery copy before the first v2 save.
                        let backup = paths.root.join("tasks-v1.json");
                        if !backup.exists() {
                            write_private(&backup, &bytes)?;
                        }
                        s.schema = 2;
                        s.sync_enabled = false;
                        s.bindings.calendar_id.clear();
                        for task in &mut s.tasks {
                            if task.delete_requested {
                                task.archived = true;
                            }
                            task.delete_requested = false;
                            if let Some(conflict) = &mut task.conflict {
                                conflict.fields.retain(|f| {
                                    ["title", "notes", "completed"].contains(&f.as_str())
                                });
                                if conflict.fields.is_empty() {
                                    task.conflict = None;
                                }
                            }
                        }
                        if s.inflight.as_ref().is_some_and(|i| i.action == "delete") {
                            s.inflight = None;
                        }
                    }
                    Ok(s)
                }),
            Err(e) if e.kind() == std::io::ErrorKind::NotFound => Ok(Store::default()),
            Err(e) => Err(e.into()),
        };
        let (store, error) = match loaded {
            Ok(s) => (s, None),
            Err(e) => (Store::default(), Some(e.to_string())),
        };
        Arc::new(Self {
            desired: AtomicBool::new(store.sync_enabled),
            progress_desired: AtomicBool::new(store.progress_sync_enabled),
            paths: paths.clone(),
            wake: Notify::new(),
            inner: Mutex::new(Inner {
                store,
                error,
                status: "尚未同步".into(),
                window: None,
                lease: String::new(),
                reveal: 0,
            }),
        })
    }
    fn save(&self, inner: &mut Inner, mut next: Store) -> Result<()> {
        ensure!(
            inner.error.is_none(),
            "{}",
            inner.error.as_deref().unwrap_or("")
        );
        next.revision = inner.store.revision + 1;
        write_private(
            &self.paths.root.join("tasks.json"),
            &serde_json::to_vec_pretty(&next)?,
        )?;
        inner.store = next;
        Ok(())
    }
    pub async fn board_enabled(&self) -> bool {
        self.inner.lock().await.store.board_enabled
    }
    pub async fn state(&self) -> Value {
        let inner = self.inner.lock().await;
        json!({"store":inner.store,"status":inner.status,"error":inner.error})
    }
    pub async fn view_command(&self, command: Value) -> Result<Value> {
        ensure!(
            [
                "create",
                "update",
                "archive",
                "remove",
                "resolve",
                "restore",
                "keepLocal",
                "reorder",
                "progressGuidance",
                "createColumn",
                "renameColumn",
                "deleteColumn",
                "collapse",
                "sync",
                "uncertain"
            ]
            .contains(&command["op"].as_str().unwrap_or("")),
            "此入口仅支持任务操作；授权及同步设置请使用设置页"
        );
        self.command(command).await
    }
    pub async fn command(&self, command: Value) -> Result<Value> {
        let op = command["op"].as_str().context("缺少操作")?;
        // Stop the next native write before waiting for an in-flight operation.
        if op == "modules" && command["syncEnabled"] == false {
            self.desired.store(false, Ordering::SeqCst);
        }
        if op == "modules" && command["progressSyncEnabled"] == false {
            self.progress_desired.store(false, Ordering::SeqCst);
        }
        if op == "sync" {
            self.wake.notify_one();
            return Ok(json!({"ok":true}));
        }
        let mut inner = self.inner.lock().await;
        ensure!(
            inner.error.is_none(),
            "{}",
            inner.error.as_deref().unwrap_or("")
        );
        if op == "remindersStatus" {
            return bridge::request(&self.paths, json!({"op":"status"})).await;
        }
        if op == "createLists" {
            ensure!(
                command["iCloudConfirmed"] == true,
                "请确认目标为 iCloud 账户"
            );
            ensure!(
                !inner.store.sync_enabled && !inner.store.progress_sync_enabled,
                "请先暂停同步"
            );
            return bridge::request(
                &self.paths,
                json!({"op":"createLists","source":command["source"]}),
            )
            .await;
        }
        if ["authorize", "calendars"].contains(&op) {
            return bridge::request(&self.paths, json!({"op":op})).await;
        }
        if op == "open" {
            ensure!(inner.store.board_enabled, "请先开启任务清单");
            if let Some(child) = inner.window.as_mut() {
                if child.try_wait()?.is_none() {
                    inner.reveal += 1;
                    return Ok(json!({"ok":true}));
                }
                inner.window = None;
            }
            inner.lease = uuid::Uuid::new_v4().to_string();
            inner.window = Some(
                std::process::Command::new(std::env::current_exe()?)
                    .arg("--data-dir")
                    .arg(&self.paths.root)
                    .args(["board-window", "--lease", &inner.lease])
                    .spawn()?,
            );
            return Ok(json!({"ok":true}));
        }
        if op == "windowSize" {
            let size: [u32; 2] = serde_json::from_value(command["size"].clone())?;
            ensure!(
                size[0] >= 640 && size[1] >= 420 && size[0] <= 16384 && size[1] <= 16384,
                "窗口尺寸无效"
            );
            let mut next = inner.store.clone();
            next.window_size = size;
            write_private(
                &self.paths.root.join("tasks.json"),
                &serde_json::to_vec_pretty(&next)?,
            )?;
            inner.store = next;
            return Ok(json!({"ok":true}));
        }
        if op == "window" {
            ensure!(
                command["lease"].as_str() == Some(&inner.lease),
                "看板窗口已失效"
            );
            return Ok(
                json!({"enabled":inner.store.board_enabled,"reveal":inner.reveal,"size":inner.store.window_size}),
            );
        }
        if op == "syncProgress" {
            let id = command["id"].as_str().context("缺少长任务编号")?;
            let progress = inner.store.progress.get(id).context("长任务不存在")?;
            ensure!(
                command["threadId"]
                    .as_str()
                    .is_some_and(|t| progress::belongs_to(&progress.thread_id, t)),
                "该长任务属于其他聊天"
            );
            let outcome = self.sync_progress(&mut inner, id, true).await;
            if !inner.store.sync_enabled && !inner.store.progress_sync_enabled {
                bridge::stop(&self.paths);
            }
            return outcome;
        }
        if command["revision"].as_u64() != Some(inner.store.revision) {
            self.update_sync_flags(&inner.store);
            self.wake.notify_one();
            bail!("任务已在别处更新，请刷新后再试；当前编辑未丢弃");
        }
        let mut next = inner.store.clone();
        match op {
            "progressGuidance" => {
                ensure!(next.board_enabled, "任务清单已停用");
                progress::guide(
                    &mut next,
                    command["id"].as_str().context("缺少任务")?,
                    command["module"].as_str().context("缺少模块")?,
                    command["title"].as_str().context("缺少下一步")?,
                    command["deferred"].as_bool().context("缺少计划状态")?,
                )?;
            }
            "progress" => {
                ensure!(next.board_enabled, "请先在 Palboo 中开启任务清单");
                let id = progress::apply(
                    &mut next,
                    serde_json::from_value(command["report"].clone())?,
                )?;
                if inner.store.progress.get(&id) != next.progress.get(&id)
                    || inner
                        .store
                        .tasks
                        .iter()
                        .find(|t| t.id == id)
                        .map(|t| &t.fields)
                        != next.tasks.iter().find(|t| t.id == id).map(|t| &t.fields)
                {
                    self.save(&mut inner, next)?;
                    self.wake.notify_one();
                }
                return Ok(
                    json!({"id":id,"revision":inner.store.revision,"modules":inner.store.progress[&id].modules}),
                );
            }
            "view" => {
                ensure!(
                    command.get("viewMode").is_some() || command.get("displayMode").is_some(),
                    "缺少任务显示方式"
                );
                if let Some(mode) = command.get("viewMode") {
                    next.view_mode =
                        serde_json::from_value(mode.clone()).context("看板视图无效")?;
                }
                if let Some(mode) = command.get("displayMode") {
                    next.display_mode =
                        serde_json::from_value(mode.clone()).context("任务显示方式无效")?;
                }
            }
            "createColumn" | "renameColumn" => {
                ensure!(next.board_enabled, "看板已停用");
                let title = command["title"].as_str().unwrap_or("").trim();
                ensure!(
                    !title.is_empty() && title.chars().count() <= 40,
                    "分组名称需为 1–40 个字"
                );
                if op == "createColumn" {
                    let index = next
                        .columns
                        .iter()
                        .position(|c| c.id == "done")
                        .unwrap_or(next.columns.len());
                    next.columns.insert(
                        index,
                        BoardColumn {
                            id: uuid::Uuid::new_v4().to_string(),
                            title: title.into(),
                        },
                    );
                } else {
                    let id = command["id"].as_str().context("缺少分组 ID")?;
                    let column = next
                        .columns
                        .iter_mut()
                        .find(|c| c.id == id)
                        .context("分组不存在")?;
                    column.title = title.into();
                }
            }
            "deleteColumn" => {
                ensure!(next.board_enabled, "看板已停用");
                let id = command["id"].as_str().context("缺少分组 ID")?;
                ensure!(id != "todo" && id != "done", "默认分组不能删除");
                let pos = next
                    .columns
                    .iter()
                    .position(|c| c.id == id)
                    .context("分组不存在")?;
                let remaining_active = next
                    .columns
                    .iter()
                    .filter(|c| c.id != id && c.id != "done")
                    .count();
                ensure!(remaining_active > 0, "至少需要保留一个活动分组");
                next.columns.remove(pos);
                let fallback = if next.columns.iter().any(|c| c.id == "todo") {
                    "todo".to_owned()
                } else {
                    next.columns
                        .iter()
                        .find(|c| c.id != "done")
                        .map(|c| c.id.clone())
                        .context("缺少可用的目标分组")?
                };
                for task in &mut next.tasks {
                    if task.fields.column == id {
                        task.fields.column = fallback.clone();
                    }
                }
                next.collapsed_columns.retain(|col_id| col_id != id);
            }
            "collapse" => {
                ensure!(next.board_enabled, "看板已停用");
                let target = command["target"].as_str().context("缺少折叠目标类型")?;
                let id = command["id"].as_str().context("缺少折叠目标 ID")?;
                let collapsed = command["collapsed"].as_bool().context("缺少折叠状态")?;
                let list = match target {
                    "column" => {
                        ensure!(
                            next.columns.iter().any(|c| c.id == id && c.id != "done"),
                            "看板分组不存在"
                        );
                        &mut next.collapsed_columns
                    }
                    "task" => {
                        ensure!(next.tasks.iter().any(|t| t.id == id), "任务不存在");
                        &mut next.collapsed_tasks
                    }
                    _ => bail!("折叠目标无效"),
                };
                if collapsed {
                    if !list.iter().any(|item| item == id) {
                        list.push(id.to_owned());
                    }
                } else {
                    list.retain(|item| item != id);
                }
            }
            "syncScope" => {
                let all = command["allLists"].as_bool().context("缺少同步范围")?;
                ensure!(next.inflight.is_none(), "请先核对此前未完成的同步操作");
                ensure!(
                    !next.bindings.calendar_id.is_empty(),
                    "请先选择新建任务的默认列表"
                );
                next.bindings.all_lists = all;
            }
            "modules" => {
                if let Some(enabled) = command["boardEnabled"].as_bool() {
                    next.board_enabled = enabled;
                }
                if command["syncEnabled"] == true || command["progressSyncEnabled"] == true {
                    let result = bridge::request(&self.paths, json!({"op":"calendars"})).await?;
                    let calendars =
                        serde_json::from_value::<Vec<Calendar>>(result["calendars"].clone())?;
                    if command["syncEnabled"] == true
                        || (next.sync_enabled && command["syncEnabled"] != false)
                    {
                        next.bindings.validate_scope(&calendars)?;
                    } else {
                        next.bindings.validate(&calendars)?;
                    }
                }
                if let Some(enabled) = command["syncEnabled"].as_bool() {
                    next.sync_enabled = enabled;
                }
                if let Some(enabled) = command["progressSyncEnabled"].as_bool() {
                    next.progress_sync_enabled = enabled;
                }
            }
            "bindings" | "repairBindings" => {
                ensure!(
                    !next.sync_enabled && !next.progress_sync_enabled,
                    "请先暂停同步再设置列表"
                );
                ensure!(
                    next.inflight
                        .as_ref()
                        .is_none_or(|i| next.bindings.calendar_id.is_empty()
                            || (op == "repairBindings" && i.action != "create")),
                    "请先核对此前未确认的创建操作"
                );
                ensure!(
                    op == "repairBindings"
                        || next.bindings.calendar_id.is_empty()
                        || !next.tasks.iter().any(|t| t.remote.is_some()),
                    "已有同步关联时不能替换列表，以免重复导入或误移任务"
                );
                let bindings: Bindings = serde_json::from_value(command["bindings"].clone())?;
                let calendars = bridge::request(&self.paths, json!({"op":"calendars"})).await?;
                let calendars =
                    serde_json::from_value::<Vec<Calendar>>(calendars["calendars"].clone())?;
                if op == "repairBindings" {
                    ensure!(
                        command["confirmRepair"] == true,
                        "请确认修复列表后重新核对原任务"
                    );
                    next.bindings.validate_repair(&bindings, &calendars)?;
                    let old_source = next.binding_source.as_deref().or_else(|| {
                        calendars
                            .iter()
                            .find(|c| next.bindings.ids().contains(&c.id.as_str()))
                            .map(|c| c.source.as_str())
                    });
                    let new_source = calendars
                        .iter()
                        .find(|c| c.id == bindings.calendar_id)
                        .map(|c| c.source.as_str());
                    ensure!(
                        old_source.is_some() && old_source == new_source,
                        "修复必须使用原账户；无法确认原账户时请先恢复原列表"
                    );
                } else {
                    bindings.validate(&calendars)?;
                }
                ensure!(
                    command["iCloudConfirmed"] == true,
                    "请确认所选列表来自同一 iCloud 账户"
                );
                next.binding_source = calendars
                    .iter()
                    .find(|c| c.id == bindings.calendar_id)
                    .map(|c| c.source.clone());
                // Retain old mappings as recovery metadata after selecting the single list.
                next.bindings.calendar_id = bindings.calendar_id;
            }
            "create" => {
                ensure!(next.board_enabled, "看板已停用");
                let mut fields: Fields = serde_json::from_value(command["fields"].clone())?;
                fields.validate()?;
                validate_and_sync_parent(&next.tasks, None, &mut fields)?;
                if let Some(parent) = fields
                    .parent_id
                    .as_deref()
                    .and_then(|id| next.tasks.iter().find(|t| t.id == id))
                {
                    fields.calendar_id = parent
                        .remote
                        .as_ref()
                        .and_then(|r| r.calendar_id.clone())
                        .or_else(|| parent.fields.calendar_id.clone());
                }
                if let Some(list) = &fields.calendar_id {
                    ensure!(
                        list == &next.bindings.calendar_id
                            || (next.bindings.all_lists
                                && next
                                    .apple_lists
                                    .iter()
                                    .any(|l| &l.calendar.id == list && l.calendar.writable)),
                        "列表不可写或已移出同步范围"
                    );
                }
                ensure!(
                    valid_column(&next.columns, &fields.column),
                    "看板分组不存在"
                );
                next.tasks.push(Task {
                    id: uuid::Uuid::new_v4().to_string(),
                    fields,
                    archived: false,
                    delete_requested: false,
                    remote: None,
                    remote_missing: false,
                    conflict: None,
                });
            }
            "reorder" => {
                ensure!(next.board_enabled, "看板已停用");
                let ids: Vec<String> = serde_json::from_value(command["ids"].clone())?;
                ensure!(
                    ids.len() == next.tasks.len()
                        && ids.iter().collect::<std::collections::HashSet<_>>().len() == ids.len(),
                    "排序列表无效"
                );
                let mut tasks = Vec::new();
                for id in ids {
                    tasks.push(
                        next.tasks
                            .iter()
                            .find(|t| t.id == id)
                            .context("卡片已移除")?
                            .clone(),
                    );
                }
                next.tasks = tasks;
            }
            "update" | "archive" | "remove" | "resolve" | "restore" | "keepLocal" => {
                ensure!(next.board_enabled, "看板已停用");
                let id = command["id"].as_str().context("缺少任务 ID")?;
                ensure!(
                    next.inflight.as_ref().is_none_or(|i| i.task_id != id),
                    "此任务的远端操作尚待确认，请先同步核对"
                );
                let task_idx = next
                    .tasks
                    .iter()
                    .position(|t| t.id == id)
                    .context("任务不存在")?;
                if let Some(expected) = command.get("expectedTask") {
                    ensure!(
                        expected == &serde_json::to_value(&next.tasks[task_idx])?,
                        "此任务已更新，请核对最新内容后重试"
                    );
                }
                match op {
                    "remove" => {
                        // Keep identities only: never delete in EventKit or re-import this reminder.
                        let task = &next.tasks[task_idx];
                        for remote in task
                            .remote
                            .iter()
                            .chain(task.conflict.iter().map(|c| &c.remote))
                        {
                            let identity = ReminderIdentity::from(remote);
                            if !next.deleted_reminders.contains(&identity) {
                                next.deleted_reminders.push(identity);
                            }
                        }
                        next.tasks.remove(task_idx);
                        if next.progress.remove(id).is_some() {
                            next.removed_progress.push(id.to_owned());
                        }
                        promote_children(&mut next.tasks, id);
                        next.collapsed_tasks.retain(|task_id| task_id != id);
                    }
                    "update" => {
                        let mut fields: Fields = serde_json::from_value(command["fields"].clone())?;
                        fields.validate()?;
                        validate_and_sync_parent(&next.tasks, Some(id), &mut fields)?;
                        ensure!(
                            valid_column(&next.columns, &fields.column),
                            "看板分组不存在"
                        );
                        let task = &mut next.tasks[task_idx];
                        // A normal edit must not move an item or reset a pending creation's destination.
                        ensure!(
                            fields.calendar_id.is_none()
                                || fields.calendar_id == task.fields.calendar_id,
                            "请在 Apple 提醒事项中移动列表"
                        );
                        fields.calendar_id.clone_from(&task.fields.calendar_id);
                        if !fields.synced_eq(&task.fields) {
                            ensure!(
                                task.remote.as_ref().is_none_or(|r| r.writable()),
                                "此提醒为只读，请在 Apple 提醒事项中编辑"
                            );
                            ensure!(task.in_scope(&next.bindings), "该提醒位于当前同步范围外");
                            ensure!(
                                task.conflict.is_none() && !task.remote_missing,
                                "请先处理任务冲突或恢复记录"
                            );
                        }
                        let became_archived =
                            command["archived"].as_bool() == Some(true) && !task.archived;
                        if let Some(archived) = command["archived"].as_bool() {
                            task.archived = archived;
                        }
                        let old_column = task.fields.column.clone();
                        task.fields = fields.clone();
                        if fields.parent_id.is_none() && fields.column != old_column {
                            for child in &mut next.tasks {
                                if child.fields.parent_id.as_deref() == Some(id) {
                                    child.fields.column = fields.column.clone();
                                }
                            }
                        }
                        if became_archived {
                            promote_children(&mut next.tasks, id);
                        }
                    }
                    "archive" => {
                        let archived = command["archived"].as_bool().context("缺少归档状态")?;
                        next.tasks[task_idx].archived = archived;
                        if archived {
                            promote_children(&mut next.tasks, id);
                        }
                    }
                    "resolve" => {
                        let task = &mut next.tasks[task_idx];
                        let conflict = task.conflict.take().context("当前任务没有冲突")?;
                        match command["choice"].as_str() {
                            Some("remote") => {
                                let mut local = serde_json::to_value(&task.fields)?;
                                let remote = serde_json::to_value(&conflict.remote.fields)?;
                                for field in &conflict.fields {
                                    if field != "delete" {
                                        local[field] = remote[field].clone();
                                    }
                                }
                                task.fields = serde_json::from_value(local)?;
                                task.delete_requested = false;
                            }
                            Some("local") => {
                                ensure!(
                                    !task.delete_requested,
                                    "删除冲突需先保留远端，再重新确认删除"
                                );
                            }
                            _ => bail!("请选择保留本地或 Apple 版本"),
                        }
                        task.remote = Some(conflict.remote);
                    }
                    "restore" | "keepLocal" => {
                        let task = &mut next.tasks[task_idx];
                        ensure!(task.remote_missing, "此任务不需要恢复");
                        ensure!(
                            command["confirmNew"] == true,
                            "请确认原任务可能已移动，重新同步会创建一条新提醒"
                        );
                        task.remote = None;
                        task.remote_missing = false;
                        task.delete_requested = false;
                        task.conflict = None;
                        task.archived = op == "keepLocal";
                    }
                    _ => unreachable!(),
                }
                if op == "update"
                    && let Some(before) = command["before"].as_str()
                {
                    ensure!(
                        before != id && next.tasks.iter().any(|t| t.id == before),
                        "排序目标已失效"
                    );
                    let index = next.tasks.iter().position(|t| t.id == id).unwrap();
                    let task = next.tasks.remove(index);
                    let index = next.tasks.iter().position(|t| t.id == before).unwrap();
                    next.tasks.insert(index, task);
                }
            }
            "uncertain" => {
                ensure!(
                    command["confirmChecked"] == true,
                    "请先在 Apple 提醒事项中核实此前操作结果"
                );
                let intent = next.inflight.take().context("没有待确认操作")?;
                // Explicit abandonment keeps a recovery record; never silently retries a create.
                let task = next
                    .tasks
                    .iter_mut()
                    .find(|t| t.id == intent.task_id)
                    .context("任务不存在")?;
                ensure!(intent.action == "create", "此操作需要重新同步核对");
                task.archived = true;
            }
            _ => bail!("未知任务操作"),
        }
        if let Err(error) = self.save(&mut inner, next) {
            self.update_sync_flags(&inner.store);
            self.wake.notify_one();
            return Err(error);
        }
        self.update_sync_flags(&inner.store);
        if !inner.store.board_enabled {
            inner.lease.clear();
            if let Some(mut child) = inner.window.take() {
                let _ = child.kill();
                let _ = child.wait();
            }
        }
        if !inner.store.sync_enabled && !inner.store.progress_sync_enabled {
            bridge::stop(&self.paths);
            inner.status = "同步已暂停；本地修改已保存".into();
        }
        self.wake.notify_one();
        Ok(json!({"store":inner.store,"status":inner.status}))
    }
    fn update_sync_flags(&self, store: &Store) {
        self.desired.store(store.sync_enabled, Ordering::SeqCst);
        self.progress_desired
            .store(store.progress_sync_enabled, Ordering::SeqCst);
    }

    pub fn start(self: &Arc<Self>) -> tokio::task::JoinHandle<()> {
        let service = self.clone();
        tokio::spawn(async move {
            let mut checked_hierarchy: Option<std::time::Instant> = None;
            let mut lookups = tokio::task::JoinSet::new();
            let mut hierarchy = None;
            loop {
                if service.desired.load(Ordering::SeqCst)
                    || service.progress_desired.load(Ordering::SeqCst)
                {
                    let read_hierarchy = {
                        let inner = service.inner.lock().await;
                        inner.store.sync_enabled && inner.store.bindings.all_lists
                    };
                    if !read_hierarchy {
                        lookups.abort_all();
                        hierarchy = None;
                        checked_hierarchy = None;
                    } else if lookups.is_empty()
                        && checked_hierarchy.is_none_or(|at| at.elapsed().as_secs() >= 30)
                    {
                        checked_hierarchy = Some(std::time::Instant::now());
                        // Slow connector reads must not delay EventKit sync or editing.
                        lookups.spawn(hierarchy::fetch());
                    }
                    let mut inner = service.inner.lock().await;
                    let result =
                        if inner.store.sync_enabled && service.desired.load(Ordering::SeqCst) {
                            service.sync(&mut inner, hierarchy.take().as_ref()).await
                        } else if inner.store.progress_sync_enabled
                            && service.progress_desired.load(Ordering::SeqCst)
                        {
                            service.sync_pending_progress(&mut inner).await
                        } else {
                            Ok(())
                        };
                    if let Err(error) = result {
                        inner.status = error.to_string();
                    }
                }
                if service.desired.load(Ordering::SeqCst)
                    || service.progress_desired.load(Ordering::SeqCst)
                {
                    tokio::select! {
                        _ = service.wake.notified() => {},
                        _ = tokio::time::sleep(std::time::Duration::from_secs(15)) => {},
                        Some(result) = lookups.join_next(), if !lookups.is_empty() => {
                            hierarchy = result.ok();
                            checked_hierarchy = Some(std::time::Instant::now());
                        }
                    }
                } else {
                    lookups.abort_all();
                    while lookups.join_next().await.is_some() {}
                    checked_hierarchy = None;
                    hierarchy = None;
                    service.wake.notified().await;
                }
            }
        })
    }
    async fn sync_pending_progress(&self, inner: &mut Inner) -> Result<()> {
        let mut ids: Vec<_> = inner
            .store
            .tasks
            .iter()
            .filter(|t| inner.store.progress.contains_key(&t.id) && t.sync_intent().is_some())
            .map(|t| t.id.clone())
            .collect();
        if let Some(inflight) = &inner.store.inflight {
            ensure!(
                inner.store.progress.contains_key(&inflight.task_id),
                "请先核对未完成的普通待办同步"
            );
            ids.retain(|id| id != &inflight.task_id);
            ids.insert(0, inflight.task_id.clone());
        }
        for id in ids {
            if !self.progress_desired.load(Ordering::SeqCst) {
                break;
            }
            self.sync_progress(inner, &id, false).await?;
            inner.status = "已与 Apple 提醒事项核对长任务摘要".into();
        }
        Ok(())
    }

    async fn sync(
        &self,
        inner: &mut Inner,
        hierarchy: Option<&Result<hierarchy::Hierarchy>>,
    ) -> Result<()> {
        inner.status = "正在核对提醒事项…".into();
        let snapshot: Snapshot = serde_json::from_value(
            bridge::request(
                &self.paths,
                json!({"op":"snapshot","bindings":inner.store.bindings}),
            )
            .await?,
        )?;
        inner.store.bindings.validate_scope(&snapshot.calendars)?;
        let mut next = inner.store.clone();
        if next.bindings.all_lists {
            apple_lists::project(&mut next, &snapshot, hierarchy);
        }
        recover_inflight(&mut next, &snapshot);
        reconcile(&mut next, &snapshot);
        if serde_json::to_value(&next)? != serde_json::to_value(&inner.store)? {
            self.save(inner, next)?;
        }
        if inner.store.inflight.is_some() {
            bail!("有创建结果尚未确认：请先核对 Apple 提醒事项，避免重复创建");
        }
        let ids: Vec<_> = inner.store.tasks.iter().map(|t| t.id.clone()).collect();
        let mut unavailable_targets = 0;
        for id in ids {
            if !self.desired.load(Ordering::SeqCst) {
                break;
            }
            let Some(task) = inner.store.tasks.iter().find(|t| t.id == id).cloned() else {
                continue;
            };
            if !task.in_scope(&inner.store.bindings) {
                continue;
            }
            let Some(intent) = task.sync_intent() else {
                continue;
            };
            if intent.action == "create"
                && inner
                    .store
                    .bindings
                    .create_target(&intent.desired, &snapshot.calendars)
                    .is_err()
            {
                unavailable_targets += 1;
                continue;
            }
            self.write_intent(inner, intent).await?;
        }
        let conflicts = inner
            .store
            .tasks
            .iter()
            .filter(|t| t.conflict.is_some() || t.remote_missing)
            .count();
        inner.status = if unavailable_targets > 0 {
            format!(
                "已核对；{unavailable_targets} 项的新建目标列表不存在或不可写，{conflicts} 项需要处理同步冲突"
            )
        } else if conflicts > 0 {
            format!("已核对；{conflicts} 项需要处理")
        } else {
            "已与 Apple 提醒事项核对".into()
        };
        Ok(())
    }
    async fn write_intent(&self, inner: &mut Inner, intent: Intent) -> Result<()> {
        let mut next = inner.store.clone();
        next.inflight = Some(intent.clone());
        self.save(inner, next)?;
        let response = bridge::request(
            &self.paths,
            json!({"op":"write","bindings":inner.store.bindings,"intent":intent}),
        )
        .await?;
        let mut next = inner.store.clone();
        next.inflight = None;
        let remote: Remote = serde_json::from_value(response["remote"].clone())?;
        let task = next
            .tasks
            .iter_mut()
            .find(|t| t.id == intent.task_id)
            .context("任务已移除")?;
        task.fields.accept_synced(&remote.fields);
        task.remote = Some(remote);
        self.save(inner, next)?;
        Ok(())
    }

    // A user-requested one-off sync reconciles only this root and never imports the rest of the list.
    async fn sync_progress(&self, inner: &mut Inner, id: &str, manual: bool) -> Result<Value> {
        ensure!(
            !inner.store.bindings.calendar_id.is_empty(),
            "请先在任务设置绑定提醒事项列表"
        );
        ensure!(
            inner
                .store
                .inflight
                .as_ref()
                .is_none_or(|i| i.task_id == id),
            "请先核对此前的同步操作"
        );
        let task = inner
            .store
            .tasks
            .iter()
            .find(|t| t.id == id)
            .context("长任务已移除")?
            .clone();
        let mut bindings = inner.store.bindings.clone();
        bindings.all_lists = false;
        if let Some(list) = task.remote.as_ref().and_then(|r| r.calendar_id.as_ref()) {
            bindings.calendar_id.clone_from(list);
        }
        let mut snapshot: Snapshot = serde_json::from_value(
            bridge::request(&self.paths, json!({"op":"snapshot","bindings":bindings})).await?,
        )?;
        bindings.validate(&snapshot.calendars)?;
        snapshot.reminders.retain(|r| {
            task_marker_matches(r.marker.as_deref(), id)
                || task
                    .remote
                    .as_ref()
                    .is_some_and(|old| old.matches(r, &bindings))
        });
        ensure!(
            snapshot.reminders.len() <= 1,
            "发现多个匹配的提醒事项，需人工核对"
        );
        let mut scope = Store {
            bindings,
            tasks: vec![task.clone()],
            inflight: inner.store.inflight.clone(),
            ..Store::default()
        };
        recover_inflight(&mut scope, &snapshot);
        reconcile(&mut scope, &snapshot);
        ensure!(
            scope.tasks.len() == 1,
            "已有相同来源但未关联的提醒事项，需先处理恢复记录"
        );
        let updated = scope.tasks.remove(0);
        if serde_json::to_value(&task)? != serde_json::to_value(&updated)?
            || serde_json::to_value(&scope.inflight)?
                != serde_json::to_value(&inner.store.inflight)?
        {
            let mut next = inner.store.clone();
            *next.tasks.iter_mut().find(|t| t.id == id).unwrap() = updated.clone();
            next.inflight = scope.inflight;
            self.save(inner, next)?;
        }
        ensure!(
            inner.store.inflight.is_none() && !updated.remote_missing && updated.conflict.is_none(),
            "同步需先核对冲突或未确认的写入"
        );
        ensure!(
            manual || self.progress_desired.load(Ordering::SeqCst),
            "摘要同步已暂停"
        );
        if let Some(intent) = updated.sync_intent() {
            self.write_intent(inner, intent).await?;
        }
        let remote = inner
            .store
            .tasks
            .iter()
            .find(|t| t.id == id)
            .and_then(|t| t.remote.as_ref())
            .context("尚无远端关联")?;
        Ok(
            json!({"id":id, "reminderId":remote.id, "completed":remote.fields.completed, "summary":remote.fields.notes}),
        )
    }
    pub(crate) fn board_for_restore(&self) -> Option<bool> {
        let mut inner = self.inner.try_lock().ok()?;
        Some(inner.store.board_enabled && !inner.window_open())
    }

    pub async fn window_open(&self) -> bool {
        self.inner.lock().await.window_open()
    }

    pub async fn close_window(&self) {
        let mut inner = self.inner.lock().await;
        inner.lease.clear();
        if let Some(mut child) = inner.window.take() {
            let _ = child.kill();
            let _ = child.wait();
        }
    }

    pub async fn stop(&self) {
        self.progress_desired.store(false, Ordering::SeqCst);
        self.desired.store(false, Ordering::SeqCst);
        bridge::stop(&self.paths);
        let mut inner = self.inner.lock().await;
        inner.lease.clear();
        if let Some(mut child) = inner.window.take() {
            let _ = child.kill();
            let _ = child.wait();
        }
    }
}
