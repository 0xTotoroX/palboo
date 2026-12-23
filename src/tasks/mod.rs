// [INPUT]: Authenticated board commands, local store and EventKit DTO transport.
// [OUTPUT]: Task edits, subtree completion, verified relocation, scoped catalog names, staged images, reminder sync and native capabilities.
// [POS]: Local task service; no dependency on Codex sessions or model control.
// [PROTOCOL]: Keep tasks/AGENTS.md in sync when changing the contract.
mod apple_lists;
mod catalog;
mod cleanup;
mod hierarchy;
pub mod model;
pub(crate) mod native;
mod pasted_images;
mod relocate;
mod sections;
#[cfg(test)]
mod tests;
mod tree;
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

// A command can wait for synchronization and then make its own EventKit request.
pub(crate) const CLI_TIMEOUT: std::time::Duration = std::time::Duration::from_secs(180);

pub struct Service {
    pub inner: Mutex<Inner>,
    paths: Paths,
    desired: AtomicBool,
    wake: Notify,
}
pub struct Inner {
    pub store: Store,
    error: Option<String>,
    pub status: String,
    checked_delete: bool,
    native_available: bool,
    native_epoch: u64,
    native_lists: Value,
    catalog_generation: u64,
    hierarchy_editable: bool,
    group_editable: bool,
    group_management: bool,
    empty_sections: cleanup::Sections,
    empty_lists: cleanup::EmptyLists,
    empty_groups: cleanup::EmptyGroups,
    pub window: Option<Child>,
    pub lease: String,
    pub reveal: u64,
}
fn valid_column(columns: &[BoardColumn], column: &str) -> bool {
    column == "waiting" || columns.iter().any(|c| c.id == column && c.id != "done")
}
fn remove_local_task(store: &mut Store, index: usize) {
    let task = store.tasks.remove(index);
    for remote in task
        .remote
        .iter()
        .chain(task.conflict.iter().map(|c| &c.remote))
    {
        let identity = ReminderIdentity::from(remote);
        if !store.deleted_reminders.contains(&identity) {
            store.deleted_reminders.push(identity);
        }
    }
    promote_children(&mut store.tasks, &task.id);
    store.collapsed_tasks.retain(|id| id != &task.id);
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
    fn state(&self) -> Value {
        let mut result = json!({"store":self.store,"status":self.status,"error":self.error,
            "hierarchyEditable":self.store.sync_enabled && self.hierarchy_editable,
            "groupEditable":self.store.sync_enabled && self.store.bindings.all_lists && self.group_editable,
            "groupManagement":self.store.sync_enabled && self.store.bindings.all_lists && self.group_management,
            "checkedDelete":self.store.sync_enabled && self.checked_delete});
        if self.store.sync_enabled && self.native_available && self.native_lists.is_object() {
            result["store"]["nativeLists"] = self.native_lists.clone();
        }
        result["store"]["inlineImagesEnabled"] =
            json!(self.store.sync_enabled && self.native_available);
        result
    }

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
            paths: paths.clone(),
            wake: Notify::new(),
            inner: Mutex::new(Inner {
                store,
                error,
                status: "尚未同步".into(),
                checked_delete: false,
                native_available: false,
                native_epoch: 0,
                native_lists: Value::Null,
                catalog_generation: 0,
                hierarchy_editable: false,
                group_editable: false,
                group_management: false,
                empty_sections: Default::default(),
                empty_lists: Default::default(),
                empty_groups: Default::default(),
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
        next.pending_images
            .retain(|key, _| next.tasks.iter().any(|t| t.id == *key));
        next.pending_sections.retain(|key, _| {
            next.tasks
                .iter()
                .any(|t| t.id == *key && !t.archived && !t.delete_requested)
        });
        tree::retain_links(&mut next);
        next.revision = inner.store.revision + 1;
        write_private(
            &self.paths.root.join("tasks.json"),
            &serde_json::to_vec_pretty(&next)?,
        )?;
        for (key, pending) in &inner.store.pending_images {
            if !next.pending_images.contains_key(key) {
                pending.clean(&self.paths);
            }
        }
        inner.store = next;
        Ok(())
    }
    pub async fn board_enabled(&self) -> bool {
        self.inner.lock().await.store.board_enabled
    }
    pub async fn state(&self) -> Value {
        self.inner.lock().await.state()
    }
    pub async fn view_command(&self, command: Value) -> Result<Value> {
        ensure!(
            [
                "create",
                "update",
                "archive",
                "remove",
                "deleteBoth",
                "nativeTasks",
                "relocate",
                "reviewImages",
                "reviewSection",
                "resolve",
                "restore",
                "keepLocal",
                "reorder",
                "createColumn",
                "renameColumn",
                "deleteColumn",
                "collapse",
                "sync",
                "uncertain"
            ]
            .contains(&command["op"].as_str().unwrap_or(""))
                || (command["op"] == "editHierarchy"
                    && matches!(
                        command["action"].as_str(),
                        Some(
                            "renameGroup"
                                | "createList"
                                | "renameList"
                                | "createSection"
                                | "renameSection"
                        )
                    )),
            "此入口仅支持任务操作；授权及同步设置请使用设置页"
        );
        self.command(command).await
    }
    pub async fn command(&self, command: Value) -> Result<Value> {
        let op = command["op"].as_str().context("缺少操作")?;
        if matches!(
            op,
            "syncProgress" | "sync-progress" | "progress" | "progressGuidance"
        ) || (op == "modules" && command.get("progressSyncEnabled").is_some())
        {
            bail!("长任务进度功能已下线，请改用 Codex 原生 update_plan");
        }
        // Stop scheduling writes before waiting for any in-flight operation.
        if op == "modules" && command["syncEnabled"] == false {
            self.desired.store(false, Ordering::SeqCst);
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
            return hierarchy::request(json!({"op":"status"})).await;
        }
        if op == "createLists" {
            ensure!(
                command["iCloudConfirmed"] == true,
                "请确认目标为 iCloud 账户"
            );
            ensure!(!inner.store.sync_enabled, "请先暂停同步");
            return hierarchy::request(json!({"op":"createLists","source":command["source"]}))
                .await;
        }
        if ["authorize", "calendars"].contains(&op) {
            return hierarchy::request(json!({"op":op})).await;
        }
        if op == "refreshHierarchy" {
            ensure!(inner.store.sync_enabled, "请先开启 Apple 提醒事项同步");
            return Ok(json!({"accounts":self.refresh_catalog(&mut inner).await?}));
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
        if command["revision"].as_u64() != Some(inner.store.revision) {
            self.update_sync_flags(&inner.store);
            self.wake.notify_one();
            bail!("任务已在别处更新，请刷新后再试；当前编辑未丢弃");
        }
        if op == "editHierarchy" {
            return self.edit_catalog(&mut inner, &command).await;
        }
        if op == "relocate" {
            return self.relocate(&mut inner, &command).await;
        }
        if op == "nativeTasks" {
            return self.native_command(inner, &command).await;
        }
        if op == "reviewImages" {
            return self.review_images(&mut inner, &command);
        }
        if op == "reviewSection" {
            return self.review_section(&mut inner, &command);
        }
        if op == "deleteBoth" {
            return self.delete_both(&mut inner, &command).await;
        }
        let mut next = inner.store.clone();
        match op {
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
                if all != inner.store.bindings.all_lists {
                    inner.empty_lists = Default::default();
                    inner.empty_groups = Default::default();
                }
            }
            "modules" => {
                if let Some(enabled) = command["pruneEmptySections"].as_bool() {
                    next.prune_empty_sections = enabled;
                    inner.empty_sections.clear();
                }
                if let Some(enabled) = command["pruneEmptyLists"].as_bool() {
                    next.prune_empty_lists = enabled;
                    inner.empty_lists = Default::default();
                    inner.empty_groups = Default::default();
                }
                if let Some(enabled) = command["pruneCompletedLists"].as_bool() {
                    next.prune_completed_lists = enabled;
                    inner.empty_lists = Default::default();
                }
                if command["syncEnabled"] == false {
                    inner.empty_sections.clear();
                    inner.empty_lists = Default::default();
                    inner.empty_groups = Default::default();
                }
                if let Some(enabled) = command["boardEnabled"].as_bool() {
                    next.board_enabled = enabled;
                }
                if command["syncEnabled"] == true {
                    let result = hierarchy::request(json!({"op":"calendars"})).await?;
                    let calendars =
                        serde_json::from_value::<Vec<Calendar>>(result["calendars"].clone())?;
                    next.bindings.validate_scope(&calendars)?;
                }
                if let Some(enabled) = command["syncEnabled"].as_bool() {
                    next.sync_enabled = enabled;
                }
            }
            "bindings" | "repairBindings" => {
                ensure!(!next.sync_enabled, "请先暂停同步再设置列表");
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
                let calendars = hierarchy::request(json!({"op":"calendars"})).await?;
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
                if let Some(parent) = fields
                    .parent_id
                    .as_deref()
                    .and_then(|id| next.tasks.iter().find(|t| t.id == id))
                {
                    ensure!(
                        !parent.fields.completed && tree::writable(&next, parent),
                        "父任务暂不可修改，请先核对"
                    );
                }
                let id = uuid::Uuid::new_v4().to_string();
                if let Some(section) = command.get("sectionId") {
                    ensure!(inner.hierarchy_editable, "分区编辑暂不可用");
                    let target = sections::SectionTarget::for_creation(&next, &fields, section)?;
                    next.pending_sections.insert(id.clone(), target);
                }
                if command["nativeParent"] == true
                    && next.sync_enabled
                    && inner.native_available
                    && let Some(parent) = &fields.parent_id
                {
                    next.pending_apple_parents
                        .insert(id.clone(), parent.clone());
                }
                next.tasks.push(Task {
                    id,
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
                    "remove" => remove_local_task(&mut next, task_idx),
                    "update" => {
                        let mut fields: Fields = serde_json::from_value(command["fields"].clone())?;
                        fields.validate()?;
                        validate_and_sync_parent(&next.tasks, Some(id), &mut fields)?;
                        ensure!(
                            valid_column(&next.columns, &fields.column),
                            "看板分组不存在"
                        );
                        tree::completion(&mut next, task_idx, fields.completed)?;
                        if let Some(receipt) = command.get("recompleteParent") {
                            tree::recomplete_parent(&mut next, task_idx, &fields, receipt)?;
                        }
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
                        let calendar = if op == "restore" {
                            ensure!(next.inflight.is_none(), "请先核对此前未确认的创建操作");
                            let mut lookup = next.bindings.clone();
                            lookup.all_lists = true;
                            let snapshot: Snapshot = serde_json::from_value(
                                hierarchy::request(json!({"op":"snapshot","bindings":lookup}))
                                    .await?,
                            )?;
                            Some(task.restore_calendar(&next.bindings, &snapshot)?)
                        } else {
                            None
                        };
                        if let Some(previous) = task.remote.take() {
                            let mut identity = ReminderIdentity::from(&previous);
                            if op == "restore" {
                                // The replacement reuses the Palboo task marker.
                                identity.marker = None;
                            }
                            if !next.deleted_reminders.contains(&identity) {
                                next.deleted_reminders.push(identity);
                            }
                        }
                        task.fields.calendar_id = calendar;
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
        let staged = self.stage_images(&inner, &mut next, &command)?;
        if let Err(error) = self.save(&mut inner, next) {
            if let Some(batch) = staged {
                batch.clean(&self.paths);
            }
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
        if !inner.store.sync_enabled {
            inner.status = "同步已暂停；本地修改已保存".into();
            inner.checked_delete = false;
            inner.native_available = false;
            inner.native_lists = Value::Null;
        }
        self.wake.notify_one();
        Ok(inner.state())
    }
    async fn delete_both(&self, inner: &mut Inner, command: &Value) -> Result<Value> {
        ensure!(
            command["confirmBoth"] == true,
            "请确认同时删除 Palboo 和 Apple 的提醒"
        );
        ensure!(
            inner.store.sync_enabled && self.desired.load(Ordering::SeqCst),
            "请先启用同步"
        );
        ensure!(
            inner.store.inflight.is_none(),
            "请先核对此前未确认的同步操作"
        );
        let id = command["id"].as_str().context("缺少任务 ID")?;
        let index = inner
            .store
            .tasks
            .iter()
            .position(|task| task.id == id)
            .context("任务不存在")?;
        let task = &inner.store.tasks[index];
        ensure!(
            command["expectedTask"] == serde_json::to_value(task)?,
            "此任务已更新，请核对最新内容后重试"
        );
        ensure!(
            task.in_scope(&inner.store.bindings) && !task.remote_missing && task.conflict.is_none(),
            "请先核对 Apple 原提醒"
        );
        let remote = task
            .remote
            .as_ref()
            .filter(|remote| remote.writable())
            .context("没有可删除的 Apple 提醒")?;
        // 撤销新增的确认只涵盖本次创建的空白附件集；再次核对，避免删除手机刚加的图片或孩子。
        if command["undoCreation"] == true {
            ensure!(
                inner.native_available
                    && task_marker_matches(remote.marker.as_deref(), id)
                    && task.fields.synced_eq(&remote.fields)
                    && !inner.store.pending_images.contains_key(id)
                    && !inner
                        .store
                        .tasks
                        .iter()
                        .any(|t| t.fields.parent_id.as_deref() == Some(id)),
                "待办已变化，无法安全撤销或重做。"
            );
            let lid = remote
                .calendar_id
                .as_ref()
                .context("原列表暂不可用")?
                .to_lowercase();
            let rid = remote.id.to_lowercase();
            let live = hierarchy::native(&json!({"action":"read","listIds":[lid]})).await?;
            let layout = &live["lists"][&lid];
            ensure!(
                layout["images"][&rid].as_array().is_some_and(Vec::is_empty)
                    && layout["parents"][&rid].is_string()
                    && layout["parents"][&rid] == inner.native_lists[&lid]["parents"][&rid]
                    && !layout["parents"]
                        .as_object()
                        .context("无法核对层级")?
                        .values()
                        .any(|p| p == &rid),
                "待办已变化，无法安全撤销或重做。"
            );
        }
        let intent = Intent {
            task_id: id.to_owned(),
            action: "deleteBoth".into(),
            expected: Some(remote.clone()),
            desired: task.fields.clone(),
        };
        let expected_id = remote.id.clone();
        let status = hierarchy::request(json!({"op":"status"})).await?;
        ensure!(
            status["checkedDelete"] == true,
            "两端删除需要升级提醒事项连接器至 1.0.0 或更新版本"
        );
        ensure!(self.desired.load(Ordering::SeqCst), "同步已暂停");
        let mut next = inner.store.clone();
        next.inflight = Some(intent.clone());
        self.save(inner, next)?;
        self.wake.notify_one();
        let response = hierarchy::request(
            json!({"op":"write","bindings":inner.store.bindings,"intent":intent}),
        )
        .await?;
        ensure!(
            response["deleted"] == true && response["id"] == expected_id,
            "Apple 删除未确认，本地任务已保留"
        );
        let mut next = inner.store.clone();
        next.inflight = None;
        remove_local_task(&mut next, index);
        self.save(inner, next)?;
        Ok(inner.state())
    }

    fn update_sync_flags(&self, store: &Store) {
        self.desired.store(store.sync_enabled, Ordering::SeqCst);
    }

    pub fn start(self: &Arc<Self>) -> tokio::task::JoinHandle<()> {
        let service = self.clone();
        tokio::spawn(async move {
            let mut checked_hierarchy: Option<std::time::Instant> = None;
            let mut lookups = tokio::task::JoinSet::new();
            let mut native_reads = tokio::task::JoinSet::new();
            let mut hierarchy: Option<(u64, Result<hierarchy::Hierarchy>)> = None;
            loop {
                while native_reads.try_join_next().is_some() {}
                if service.desired.load(Ordering::SeqCst) {
                    let (read_hierarchy, generation) = {
                        let inner = service.inner.lock().await;
                        (inner.store.sync_enabled, inner.catalog_generation)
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
                        lookups.spawn(async move { (generation, hierarchy::fetch().await) });
                    }
                    let mut inner = service.inner.lock().await;
                    let result =
                        if inner.store.sync_enabled && service.desired.load(Ordering::SeqCst) {
                            let fresh = hierarchy
                                .take()
                                .filter(|(generation, _)| *generation == inner.catalog_generation);
                            service.sync(&mut inner, fresh.map(|(_, tree)| tree)).await
                        } else {
                            Ok(())
                        };
                    if let Err(error) = result {
                        inner.empty_lists = Default::default();
                        inner.empty_groups = Default::default();
                        inner.status = error.to_string();
                        inner.checked_delete = false;
                        inner.native_available = false;
                        inner.native_epoch += 1;
                        inner.native_lists = Value::Null;
                    } else if inner.native_available
                        && inner.store.board_enabled
                        && inner.store.sync_enabled
                        && native_reads.is_empty()
                    {
                        let revision = inner.store.revision;
                        let epoch = inner.native_epoch;
                        let lists = native::scope(&inner.store);
                        drop(inner);
                        let reader = service.clone();
                        native_reads.spawn(async move {
                            reader.refresh_native(revision, epoch, lists).await
                        });
                    }
                }
                if service.desired.load(Ordering::SeqCst) {
                    tokio::select! {
                        _ = service.wake.notified() => {},
                        _ = tokio::time::sleep(std::time::Duration::from_secs(15)) => {},
                        Some(result) = lookups.join_next(), if !lookups.is_empty() => {
                            hierarchy = result.ok();
                            checked_hierarchy = Some(std::time::Instant::now());
                        }
                    }
                } else {
                    native_reads.abort_all();
                    lookups.abort_all();
                    while lookups.join_next().await.is_some() {}
                    checked_hierarchy = None;
                    hierarchy = None;
                    service.wake.notified().await;
                }
            }
        })
    }
    async fn sync(
        &self,
        inner: &mut Inner,
        mut hierarchy: Option<Result<hierarchy::Hierarchy>>,
    ) -> Result<()> {
        inner.status = "正在核对提醒事项…".into();
        let data =
            hierarchy::request(json!({"op":"snapshot","bindings":inner.store.bindings})).await?;
        inner.hierarchy_editable = data["hierarchyEditable"] == true;
        inner.group_editable = data["groupEditable"] == true;
        inner.group_management = data["groupManagement"] == true;
        let maintenance = data["verifiedMaintenance"] == true;
        let group_maintenance = data["verifiedGroupCleanup"] == true;
        let completed_list_maintenance = data["verifiedCompletedListCleanup"] == true;
        inner.checked_delete = data["checkedDelete"] == true;
        inner.native_available = data["nativeTasks"] == true;
        let mut snapshot: Snapshot = serde_json::from_value(data)?;
        inner.store.bindings.validate_scope(&snapshot.calendars)?;
        let mut maintenance_error = None;
        let mut next = inner.store.clone();
        if inner.store.prune_empty_lists && inner.hierarchy_editable {
            let previous_count = snapshot.calendars.len();
            let allow_completed = next.prune_completed_lists && completed_list_maintenance;
            maintenance_error = inner
                .empty_lists
                .prune(&mut next, &mut snapshot, allow_completed, &self.desired)
                .await;
            if snapshot.calendars.len() != previous_count {
                inner.catalog_generation += 1;
            }
        } else {
            inner.empty_lists = Default::default();
        }
        if group_maintenance
            && inner.store.prune_empty_lists
            && inner.store.bindings.all_lists
            && inner.store.inflight.is_none()
        {
            match hierarchy.as_mut() {
                Some(Ok(tree)) => {
                    let (removed, error) = inner.empty_groups.prune(tree, &self.desired).await;
                    if removed {
                        inner.catalog_generation += 1;
                    }
                    maintenance_error = error.or(maintenance_error);
                }
                Some(Err(_)) => inner.empty_groups = Default::default(),
                None => {}
            }
        } else {
            inner.empty_groups = Default::default();
        }
        next.exclude_isolated(&mut snapshot);
        apple_lists::project(&mut next, &snapshot, hierarchy.as_ref());
        recover_inflight(&mut next, &snapshot);
        reconcile(&mut next, &snapshot);
        if maintenance {
            if let Err(error) = cleanup::mirror_deletions(&mut next, &snapshot).await {
                maintenance_error = Some(error);
            }
            if next.prune_empty_sections && self.desired.load(Ordering::SeqCst) {
                match hierarchy.as_ref() {
                    Some(Ok(tree)) => {
                        if let Err(error) = cleanup::prune_sections(
                            &next,
                            &snapshot,
                            tree,
                            &mut inner.empty_sections,
                        )
                        .await
                        {
                            maintenance_error = Some(error);
                        }
                    }
                    Some(Err(_)) => inner.empty_sections.clear(),
                    None => {}
                }
            }
        }
        if serde_json::to_value(&next)? != serde_json::to_value(&inner.store)? {
            self.save(inner, next)?;
        }
        if inner.store.inflight.is_some() {
            bail!("有创建结果尚未确认：请先核对 Apple 提醒事项，避免重复创建");
        }
        // 完成时先写子项，恢复时先写父项，避免 Apple 联动使下一项的基线过期。
        let mut ordered: Vec<_> = inner.store.tasks.iter().collect();
        ordered.sort_by_key(|t| t.fields.completed != t.fields.parent_id.is_some());
        let ids: Vec<_> = ordered.into_iter().map(|t| t.id.clone()).collect();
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
            if let Some(expected) = &intent.expected {
                let current = snapshot
                    .reminders
                    .iter()
                    .find(|reminder| reminder.id == expected.id)
                    .context("提醒事项已失效，请重新读取")?;
                current.validate_update(expected, &inner.store.bindings)?;
            }
            self.write_intent(inner, intent).await?;
        }
        self.assign_sections(inner).await?;
        let conflicts = inner
            .store
            .tasks
            .iter()
            .filter(|t| t.conflict.is_some() || t.remote_missing)
            .count();
        inner.status = if let Some(error) = maintenance_error {
            format!("已核对待办；清理暂未完成：{error}")
        } else if inner.store.prune_empty_lists
            && inner.store.prune_completed_lists
            && inner.store.bindings.all_lists
            && !completed_list_maintenance
        {
            "已核对待办；请升级提醒事项连接器至 1.2.0 或更新版本以清理只有完成事项的列表".into()
        } else if inner.store.prune_empty_lists && !inner.hierarchy_editable {
            "已核对待办；请升级提醒事项连接器至 1.0.0 或更新版本以自动清理列表".into()
        } else if inner.store.prune_empty_sections && !maintenance {
            "已核对待办；请升级提醒事项连接器至 1.0.0 或更新版本以自动清理分区".into()
        } else if inner.store.prune_empty_lists
            && inner.store.bindings.all_lists
            && !group_maintenance
        {
            "已核对待办；请升级提醒事项连接器至 1.1.0 或更新版本以自动清理空群组".into()
        } else if unavailable_targets > 0 {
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
        let response = hierarchy::request(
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
        self.desired.store(false, Ordering::SeqCst);
        let mut inner = self.inner.lock().await;
        inner.lease.clear();
        if let Some(mut child) = inner.window.take() {
            let _ = child.kill();
            let _ = child.wait();
        }
    }
}
