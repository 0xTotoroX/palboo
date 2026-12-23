// [INPUT]: 同一修订的任务快照及完成/恢复动作。
// [OUTPUT]: 同步队列可见的整组状态变化和仅含本地编号的恢复记录。
// [POS]: 任务服务本地事务。Apple 仍由原有逐项写前核对和回读处理。
// [PROTOCOL]: 只改明确关联的成员，失败不保存工作副本。见 AGENTS.md。
use super::*;
use std::collections::HashMap;

pub(super) fn writable(store: &Store, t: &Task) -> bool {
    !t.archived
        && !t.delete_requested
        && !t.remote_missing
        && t.conflict.is_none()
        && t.in_scope(&store.bindings)
        && t.remote.as_ref().is_none_or(Remote::writable)
        && store.inflight.as_ref().is_none_or(|i| i.task_id != t.id)
}

pub(super) fn completion(store: &mut Store, index: usize, done: bool) -> Result<()> {
    let row = &store.tasks[index];
    if row.fields.completed == done {
        return Ok(());
    }
    let id = row.id.clone();
    if let Some(parent) = &row.fields.parent_id {
        if !done
            && let Some(i) = store
                .tasks
                .iter()
                .position(|t| &t.id == parent && t.fields.completed)
        {
            ensure!(
                writable(store, &store.tasks[i]),
                "父任务暂不可修改，请先核对"
            );
            store.completed_children.remove(parent);
            store.tasks[i].fields.completed = false;
        }
        return Ok(());
    }
    let prior = store.completed_children.remove(&id).unwrap_or_default();
    let mut changed = Vec::new();
    for i in 0..store.tasks.len() {
        let child = &store.tasks[i];
        if child.fields.parent_id.as_ref() != Some(&id)
            || child.archived
            || child.fields.completed == done
            || (!done && !prior.contains(&child.id))
        {
            continue;
        }
        ensure!(writable(store, child), "子任务暂不可修改，请先核对");
        changed.push(child.id.clone());
        store.tasks[i].fields.completed = done;
    }
    if done && !changed.is_empty() {
        store.completed_children.insert(id, changed);
    }
    Ok(())
}

pub(super) fn retain_links(store: &mut Store) {
    if store.completed_children.is_empty() {
        return;
    }
    let done: HashMap<_, _> = store
        .tasks
        .iter()
        .filter(|t| !t.archived && t.fields.completed)
        .map(|t| (&t.id, &t.fields.parent_id))
        .collect();
    store.completed_children.retain(|p, ids| {
        ids.retain(|id| done.get(id).is_some_and(|link| link.as_ref() == Some(p)));
        !ids.is_empty() && done.contains_key(p)
    });
}

// 单独恢复一个子项会重新打开其父项。撤销必须同时恢复原父项和联动清单，不能覆盖其他打开的子项。
pub(super) fn recomplete_parent(
    store: &mut Store,
    index: usize,
    fields: &Fields,
    receipt: &Value,
) -> Result<()> {
    let child = &store.tasks[index];
    let id = child
        .fields
        .parent_id
        .as_ref()
        .context("子任务归属已变化")?
        .clone();
    let links: Vec<String> = serde_json::from_value(receipt["children"].clone())?;
    let parent = store
        .tasks
        .iter()
        .position(|t| t.id == id)
        .context("父任务不存在")?;
    ensure!(
        receipt["id"] == id
            && fields.parent_id.as_ref() == Some(&id)
            && fields.completed
            && !child.fields.completed
            && !store.tasks[parent].fields.completed
            && writable(store, &store.tasks[parent])
            && store
                .tasks
                .iter()
                .filter(|t| t.fields.parent_id.as_ref() == Some(&id) && !t.archived)
                .all(|t| t.id == child.id || t.fields.completed)
            && links.iter().all(|key| store
                .tasks
                .iter()
                .any(|t| t.id == *key && t.fields.parent_id.as_ref() == Some(&id))),
        "父任务暂不可修改，请先核对"
    );
    store.tasks[parent].fields.completed = true;
    if !links.is_empty() {
        store.completed_children.insert(id, links);
    }
    Ok(())
}
