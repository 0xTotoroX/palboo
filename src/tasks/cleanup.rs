// [INPUT]: Scoped snapshots, confirmed Apple tombstones and fresh list hierarchy.
// [OUTPUT]: Mirror confirmed deletions and retire consistently empty Apple sections.
use super::{hierarchy, model::*, promote_children};
use anyhow::{Context, Result};
use serde_json::json;
use std::collections::{BTreeMap, BTreeSet, HashSet};

pub(super) async fn mirror_deletions(store: &mut Store, snapshot: &Snapshot) -> Result<()> {
    if store.inflight.is_some() {
        return Ok(());
    }
    let candidates: BTreeMap<_, _> = store
        .tasks
        .iter()
        .filter_map(|t| {
            let r = t.remote.as_ref()?;
            if !t.remote_missing
                || !t.in_scope(&store.bindings)
                || t.conflict.is_some()
                || !t.fields.synced_eq(&r.fields)
                || snapshot.reminders.iter().any(|other| {
                    other.id == r.id
                        || r.external_id.is_some() && r.external_id == other.external_id
                        || r.marker.is_some() && r.marker == other.marker
                })
            {
                return None;
            }
            Some((t.id.clone(), [r.id.clone(), r.calendar_id.clone()?]))
        })
        .collect();
    if candidates.is_empty() {
        return Ok(());
    }
    let pairs: Vec<_> = candidates.values().collect();
    let response = hierarchy::request(json!({"op":"verifiedDeletions","pairs":pairs})).await?;
    let confirmed: HashSet<[String; 2]> =
        serde_json::from_value(response["pairs"].clone()).context("无法核实 Apple 删除记录")?;
    for (id, pair) in candidates {
        if confirmed.contains(&pair) {
            store.tasks.retain(|task| task.id != id);
            store.collapsed_tasks.retain(|entry| entry != &id);
            promote_children(&mut store.tasks, &id);
        }
    }
    Ok(())
}

pub(super) type Sections = BTreeSet<(String, String)>;

pub(super) async fn prune_sections(
    store: &Store,
    snapshot: &Snapshot,
    tree: &hierarchy::Hierarchy,
    previous: &mut Sections,
) -> Result<()> {
    let occupied: HashSet<_> = tree.membership.values().collect();
    let mut empty = Sections::new();
    if tree.fresh {
        for list in &snapshot.calendars {
            if list.writable && store.bindings.includes(&list.id) {
                for section in tree.sections.get(&list.id).into_iter().flatten() {
                    if !occupied.contains(&section.id) {
                        empty.insert((list.id.clone(), section.id.clone()));
                    }
                }
            }
        }
    }
    let twice: Vec<_> = empty.intersection(previous).cloned().collect();
    *previous = empty;
    for (list, section) in twice {
        hierarchy::request(json!({"op":"pruneEmptySection","listId":list,"sectionId":section}))
            .await?;
    }
    Ok(())
}
