// [INPUT] Authenticated connector metadata, current local task identities and revision-checked UI requests.
// [OUTPUT] Local parent projection and verified attachment / parent / sibling moves and post-sync image delivery.
// [POS] Optional operations outside the ordinary title, note and completion write queue.
// [PROTOCOL] See tasks/AGENTS.md.
use super::*;
use std::collections::{BTreeMap, BTreeSet};
use tokio::sync::MutexGuard;

pub(crate) const IMAGE_REQUEST_LIMIT: usize = 12 * 1024 * 1024;

pub(crate) fn image_request(path: &str, input: &Value) -> bool {
    let command = match path {
        "/tasks/command" => input,
        "/features" if input["op"] == "action" && input["id"] == "board" => &input["data"],
        _ => return false,
    };
    if matches!(command["op"].as_str(), Some("create" | "update")) {
        return pasted_images::fits(command);
    }
    command["op"] == "nativeTasks"
        && command["action"] == "addImage"
        && command["data"]
            .as_str()
            .is_some_and(|data| data.len() <= 11_184_812)
}

fn bound<'a>(task: &'a Task, store: &Store) -> Option<&'a Remote> {
    task.remote.as_ref().filter(|remote| {
        !task.archived
            && !task.remote_missing
            && !task.delete_requested
            && task.conflict.is_none()
            && task.in_scope(&store.bindings)
            && remote.calendar_id.is_some()
            && store.inflight.as_ref().is_none_or(|i| i.task_id != task.id)
    })
}

pub(super) fn scope(store: &Store) -> BTreeSet<String> {
    store
        .tasks
        .iter()
        .filter_map(|t| bound(t, store)?.calendar_id.clone())
        .collect()
}

// Project only verified links. Retain local-only indentation and unavailable remote identities.
pub(super) fn project(store: &mut Store, lists: &Value, explicit: Option<&str>) {
    let mut local = BTreeMap::new();
    for t in &store.tasks {
        if let Some(r) = bound(t, store) {
            let key = (
                r.calendar_id.as_deref().unwrap().to_lowercase(),
                r.id.to_lowercase(),
            );
            local
                .entry(key)
                .and_modify(|v| *v = None)
                .or_insert(Some(t.id.clone()));
        }
    }
    let mut changes = Vec::new();
    for (index, t) in store.tasks.iter().enumerate() {
        let Some(r) = bound(t, store) else { continue };
        let lid = r.calendar_id.as_deref().unwrap().to_lowercase();
        let rid = r.id.to_lowercase();
        if local
            .get(&(lid.clone(), rid.clone()))
            .and_then(Option::as_ref)
            != Some(&t.id)
        {
            continue;
        }
        let parents = &lists[&lid]["parents"];
        let Some(parent) = parents[&rid].as_str() else {
            continue;
        };
        if store.pending_apple_parents.contains_key(&t.id) {
            continue;
        }
        let old = t.fields.parent_id.as_ref();
        if explicit != Some(t.id.as_str())
            && old.is_some()
            && old != store.apple_parent_links.get(&t.id)
        {
            continue;
        }
        let target = if parent.is_empty() {
            None
        } else {
            if parents[parent] != "" || parent == rid {
                continue;
            }
            let Some(Some(id)) = local.get(&(lid, parent.to_owned())) else {
                continue;
            };
            Some(id.clone())
        };
        if target != t.fields.parent_id || explicit == Some(t.id.as_str()) {
            changes.push((index, target));
        }
    }
    for (index, target) in changes {
        let task = &store.tasks[index];
        let mut fields = task.fields.clone();
        fields.parent_id = target.clone();
        if validate_and_sync_parent(&store.tasks, Some(&task.id), &mut fields).is_err() {
            continue;
        }
        if let Some(parent) = target {
            store.apple_parent_links.insert(task.id.clone(), parent);
        } else {
            store.apple_parent_links.remove(&task.id);
        }
        store.tasks[index].fields = fields;
    }
    store.apple_parent_links.retain(|id, parent| {
        store
            .tasks
            .iter()
            .any(|t| &t.id == id && t.fields.parent_id.as_ref() == Some(parent))
    });
}

pub(super) fn target<'a>(store: &'a Store, id: &str, write: bool) -> Result<&'a Remote> {
    let t = store
        .tasks
        .iter()
        .find(|x| x.id == id)
        .context("待办已移除")?;
    let r = bound(t, store).context("待办正在同步或存在冲突，请先核对")?;
    ensure!(
        !write
            || (r.writable()
                && !t.fields.completed
                && !r.fields.completed
                && t.fields.synced_eq(&r.fields)),
        "待办只读或还有改动未同步"
    );
    Ok(r)
}

impl Service {
    pub(super) async fn refresh_native(&self, revision: u64, epoch: u64, ids: BTreeSet<String>) {
        let mut lists = json!({});
        let ids = ids.into_iter().collect::<Vec<_>>();
        for batch in ids.chunks(256) {
            if !self.desired.load(Ordering::SeqCst) {
                return;
            }
            let response = hierarchy::native(&json!({"action":"read","listIds":batch})).await;
            let Ok(response) = response else { break };
            for id in batch {
                let key = id.to_lowercase();
                if response["lists"][&key].is_object() {
                    lists[&key] = response["lists"][&key].clone();
                }
            }
        }
        let mut inner = self.inner.lock().await;
        if inner.store.revision != revision
            || inner.native_epoch != epoch
            || !inner.store.sync_enabled
            || !inner.native_available
            || !self.desired.load(Ordering::SeqCst)
        {
            return;
        }
        inner.native_lists = lists;
        let mut next = inner.store.clone();
        project(&mut next, &inner.native_lists, None);
        let changed = next.apple_parent_links != inner.store.apple_parent_links
            || next
                .tasks
                .iter()
                .zip(&inner.store.tasks)
                .any(|(a, b)| a.fields != b.fields);
        if changed && self.save(&mut inner, next).is_err() {
            inner.status = "未能保存 Apple 子任务关系，请刷新核对".into();
            return;
        }
        // Only explicitly created subtasks may enqueue a link. Never infer an upload from old data.
        let pending = inner.store.pending_apple_parents.clone();
        for (key, parent) in pending {
            if !self.desired.load(Ordering::SeqCst) {
                return;
            }
            let task = inner.store.tasks.iter().find(|x| x.id == key);
            let linked = task.is_some_and(|t| t.fields.parent_id.as_ref() == Some(&parent));
            if linked && task.is_some_and(|t| t.remote.is_none() && !t.archived) {
                continue;
            }
            let mut next = inner.store.clone();
            next.pending_apple_parents.remove(&key);
            if self.save(&mut inner, next).is_err() {
                return;
            }
            if !linked {
                continue;
            }
            let (Ok(child), Ok(root)) = (
                target(&inner.store, &key, true),
                target(&inner.store, &parent, true),
            ) else {
                continue;
            };
            let lid = child.calendar_id.as_deref().unwrap().to_lowercase();
            let info = &inner.native_lists[&lid];
            let rid = child.id.to_lowercase();
            if child.calendar_id != root.calendar_id
                || info["canParent"] != true
                || info["parents"][&rid] != ""
            {
                continue;
            }
            let payload = json!({"action":"parent","listId":lid,"id":child.id,"parentId":root.id,"expectedVersion":info["version"]});
            if let Err(e) = self.apply_native(&mut inner, &key, &lid, payload).await {
                inner.status = format!("待办已保存，子任务关系需核对：{e}");
            }
        }
        drop(inner);
        if self.flush_images().await.is_err() {
            self.inner.lock().await.status = "待办已保存，请核对图片同步状态".into();
        }
    }

    pub(super) async fn native_command(
        &self,
        mut inner: MutexGuard<'_, Inner>,
        cmd: &Value,
    ) -> Result<Value> {
        let store = &inner.store;
        ensure!(
            store.board_enabled
                && store.sync_enabled
                && inner.native_available
                && self.desired.load(Ordering::SeqCst),
            "原生事项功能不可用"
        );
        let key = cmd["id"].as_str().context("缺少待办")?;
        let action = cmd["action"].as_str().context("缺少操作")?;
        let remote = target(store, key, action != "image")?;
        let lid = remote.calendar_id.as_deref().unwrap().to_lowercase();
        let info = &inner.native_lists[&lid];
        let images = &info["images"][remote.id.to_lowercase()];
        ensure!(cmd["remoteId"] == remote.id, "待办身份已变化");
        let mut payload = json!({"action":action,"id":remote.id,"listId":lid});
        match action {
            "image" | "addImage" | "removeImage" => {
                let ids = images.as_array().context("图片暂不可用")?;
                if action != "addImage" {
                    ensure!(ids.contains(&cmd["imageId"]), "附件已变化");
                    payload["imageId"] = cmd["imageId"].clone();
                }
                if action == "image" {
                    payload["original"] = json!(cmd["original"] == true);
                    drop(inner);
                    return hierarchy::native(&payload).await;
                }
                ensure!(cmd["expectedImages"] == *images, "附件已变化，请刷新");
                payload["expectedImages"] = images.clone();
                if action == "addImage" {
                    ensure!(
                        cmd["data"]
                            .as_str()
                            .is_some_and(|s| !s.is_empty() && s.len() <= 11_184_812),
                        "图片过大或为空"
                    );
                    payload["data"] = cmd["data"].clone();
                }
            }
            "move" | "parent" => {
                ensure!(
                    info["version"].is_string() && cmd["expectedVersion"] == info["version"],
                    "列表已变化，请刷新"
                );
                payload["expectedVersion"] = info["version"].clone();
                let field = if action == "move" {
                    "anchorId"
                } else {
                    "parentId"
                };
                let other = cmd[field].as_str().context("缺少参照任务")?;
                if action == "parent" && other.is_empty() {
                    payload[field] = json!("");
                } else {
                    let anchor = target(store, other, true)?;
                    ensure!(
                        other != key && anchor.calendar_id == remote.calendar_id,
                        "只能调整同一列表中的待办"
                    );
                    payload[field] = json!(anchor.id);
                }
                if action == "move" {
                    payload["after"] = cmd["after"].clone();
                }
            }
            _ => bail!("未知操作"),
        }
        let result = self.apply_native(&mut inner, key, &lid, payload).await;
        self.wake.notify_one();
        result?;
        Ok(inner.state())
    }

    pub(super) async fn apply_native(
        &self,
        inner: &mut Inner,
        key: &str,
        lid: &str,
        payload: Value,
    ) -> Result<()> {
        let result = hierarchy::native(&payload).await?;
        ensure!(
            result["verified"] == true && result["list"].is_object(),
            "原生事项写入尚未核实"
        );
        inner.native_epoch += 1;
        inner.native_lists[lid] = result["list"].clone();
        if payload["action"] == "parent" {
            let mut next = inner.store.clone();
            project(&mut next, &inner.native_lists, Some(key));
            self.save(inner, next)?;
        }
        Ok(())
    }
}
