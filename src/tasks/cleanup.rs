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

type SectionKey = (String, String);
type SectionKeys = BTreeSet<SectionKey>;

#[derive(Default)]
pub(super) struct Sections {
    occupied: SectionKeys,
    eligible_at: BTreeMap<SectionKey, std::time::Instant>,
}

impl Sections {
    pub(super) fn clear(&mut self) {
        *self = Self::default();
    }

    fn observe(
        &mut self,
        empty: SectionKeys,
        occupied: SectionKeys,
        now: std::time::Instant,
    ) -> SectionKeys {
        let ready = empty
            .iter()
            .filter(|key| self.eligible_at.get(*key).is_some_and(|at| *at <= now))
            .cloned()
            .collect();
        self.eligible_at.retain(|key, _| empty.contains(key));
        for key in empty {
            // Allow time to fill a newly created section. An observed last-item removal still takes two reads.
            let at = if self.occupied.contains(&key) {
                now
            } else {
                now + std::time::Duration::from_secs(300)
            };
            self.eligible_at.entry(key).or_insert(at);
        }
        self.occupied = occupied;
        ready
    }
}

pub(super) async fn prune_sections(
    store: &Store,
    snapshot: &Snapshot,
    tree: &hierarchy::Hierarchy,
    previous: &mut Sections,
) -> Result<()> {
    let occupied: HashSet<_> = tree.membership.values().collect();
    let mut empty = SectionKeys::new();
    let mut filled = SectionKeys::new();
    if tree.fresh {
        for list in &snapshot.calendars {
            if list.writable && store.bindings.includes(&list.id) {
                for section in tree.sections.get(&list.id).into_iter().flatten() {
                    let key = (list.id.clone(), section.id.clone());
                    if occupied.contains(&section.id) {
                        filled.insert(key);
                    } else {
                        empty.insert(key);
                    }
                }
            }
        }
    }
    for (list, section) in previous.observe(empty, filled, std::time::Instant::now()) {
        hierarchy::request(json!({"op":"pruneEmptySection","listId":list,"sectionId":section}))
            .await?;
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::time::{Duration, Instant};

    #[test]
    fn new_section_has_time_to_be_filled_and_a_vacated_section_gets_a_second_read() {
        let mut seen = Sections::default();
        let section = SectionKeys::from([("list".to_string(), "section".to_string())]);
        let now = Instant::now();
        assert!(
            seen.observe(section.clone(), SectionKeys::new(), now)
                .is_empty()
        );
        assert!(
            seen.observe(
                section.clone(),
                SectionKeys::new(),
                now + Duration::from_secs(30)
            )
            .is_empty()
        );
        assert_eq!(
            seen.observe(
                section.clone(),
                SectionKeys::new(),
                now + Duration::from_secs(301)
            ),
            section
        );
        assert!(
            seen.observe(
                SectionKeys::new(),
                section.clone(),
                now + Duration::from_secs(302)
            )
            .is_empty()
        );
        assert!(
            seen.observe(
                section.clone(),
                SectionKeys::new(),
                now + Duration::from_secs(303)
            )
            .is_empty()
        );
        assert_eq!(
            seen.observe(
                section.clone(),
                SectionKeys::new(),
                now + Duration::from_secs(333)
            ),
            section
        );
    }
}
