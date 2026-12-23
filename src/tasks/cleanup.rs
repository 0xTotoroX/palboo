// [INPUT]: Scoped snapshots, confirmed Apple tombstones and fresh list hierarchy.
// [OUTPUT]: Mirror confirmed deletions and retire consistently empty Apple lists, groups and sections.
use super::{hierarchy, model::*, promote_children};
use anyhow::{Context, Result};
use serde_json::json;
use std::collections::{BTreeMap, BTreeSet, HashSet};
use std::time::{Duration, Instant};

const EMPTY_GRACE: Duration = Duration::from_secs(300);

#[derive(Default)]
struct EmptySince {
    since: BTreeMap<String, Instant>,
    last_read: Option<Instant>,
}

impl EmptySince {
    fn observe<'a, T>(
        &mut self,
        candidates: impl Iterator<Item = (&'a str, &'a T)>,
        now: Instant,
    ) -> Vec<&'a T> {
        // Sleep and disconnected intervals do not establish continuous emptiness.
        if self
            .last_read
            .replace(now)
            .is_some_and(|last| now - last > Duration::from_secs(60))
        {
            self.since.clear();
        }
        let mut observed = BTreeMap::new();
        let mut ready = Vec::new();
        for (id, candidate) in candidates {
            let since = self.since.get(id).copied().unwrap_or(now);
            if now - since >= EMPTY_GRACE {
                // A failed final check starts a new grace period.
                ready.push(candidate);
            } else {
                observed.insert(id.to_owned(), since);
            }
        }
        self.since = observed;
        ready
    }
}

#[derive(Default)]
pub(super) struct EmptyLists(EmptySince);

impl EmptyLists {
    pub(super) async fn prune(
        &mut self,
        store: &mut Store,
        snapshot: &mut Snapshot,
        allow_completed: bool,
        enabled: &std::sync::atomic::AtomicBool,
    ) -> Option<anyhow::Error> {
        let mut error_out = None;
        let mut removed = HashSet::new();
        for list in self.observe(store, snapshot, allow_completed, Instant::now()) {
            if !enabled.load(std::sync::atomic::Ordering::SeqCst) {
                break;
            }
            let mut request = json!({
                "op": "editHierarchy", "action": "deleteList",
                "listId": list.id, "expectedTitle": list.title
            });
            if allow_completed {
                let ids: Vec<_> = snapshot
                    .reminders
                    .iter()
                    .filter(|reminder| reminder.calendar_id.as_deref() == Some(&list.id))
                    .map(|reminder| reminder.id.as_str())
                    .collect();
                if !ids.is_empty() {
                    request["action"] = json!("pruneList");
                    request["expectedCompletedIds"] = json!(ids);
                }
            }
            let result = hierarchy::request(request).await;
            match result {
                Ok(receipt)
                    if receipt["id"]
                        .as_str()
                        .is_some_and(|id| id.eq_ignore_ascii_case(&list.id)) =>
                {
                    removed.insert(list.id.clone());
                }
                Ok(_) => error_out = Some(anyhow::anyhow!("删除空列表的回执与原列表不符")),
                Err(error) => error_out = Some(error),
            }
        }
        snapshot
            .calendars
            .retain(|list| !removed.contains(&list.id));
        if !removed.is_empty() {
            let confirmed: HashSet<_> = snapshot
                .reminders
                .iter()
                .filter_map(|reminder| {
                    let list = reminder.calendar_id.as_deref()?;
                    removed
                        .contains(list)
                        .then_some((list, reminder.id.as_str()))
                })
                .collect();
            let deleted_tasks = store
                .tasks
                .iter()
                .filter_map(|task| {
                    let remote = task.remote.as_ref()?;
                    let key = (remote.calendar_id.as_deref()?, remote.id.as_str());
                    (task.fields.completed
                        && task.fields.synced_eq(&remote.fields)
                        && !task.remote_missing
                        && task.conflict.is_none()
                        && confirmed.contains(&key))
                    .then(|| task.id.clone())
                })
                .collect();
            discard_tasks(store, deleted_tasks);
            snapshot.reminders.retain(|reminder| {
                reminder
                    .calendar_id
                    .as_ref()
                    .is_none_or(|list| !removed.contains(list))
            });
        }
        error_out
    }

    pub(super) fn observe<'a>(
        &mut self,
        store: &Store,
        snapshot: &'a Snapshot,
        allow_completed: bool,
        now: Instant,
    ) -> Vec<&'a Calendar> {
        if store.inflight.is_some() || !store.bindings.all_lists {
            *self = Self::default();
            return Vec::new();
        }
        // Use the full Apple snapshot, including completed and isolated reminders.
        let mut occupied = HashSet::new();
        for reminder in &snapshot.reminders {
            let Some(id) = reminder.calendar_id.as_deref() else {
                *self = Self::default();
                return Vec::new();
            };
            if !allow_completed || !reminder.fields.completed {
                occupied.insert(id);
            }
        }
        for task in &store.tasks {
            let pending = task.remote_missing
                || task.conflict.is_some()
                || task
                    .remote
                    .as_ref()
                    .is_none_or(|remote| !task.fields.synced_eq(&remote.fields));
            if task.archived && (task.remote.is_none() || !pending) {
                continue;
            }
            if allow_completed && task.fields.completed && !pending {
                continue;
            }
            occupied.extend(task.fields.calendar_id.as_deref());
            occupied.extend(task.remote.as_ref().and_then(|r| r.calendar_id.as_deref()));
            occupied.extend(
                task.conflict
                    .as_ref()
                    .and_then(|c| c.remote.calendar_id.as_deref()),
            );
        }
        self.0.observe(
            snapshot.calendars.iter().filter_map(|list| {
                (list.writable
                    && list.id != store.bindings.calendar_id
                    && !occupied.contains(list.id.as_str()))
                .then_some((list.id.as_str(), list))
            }),
            now,
        )
    }
}

#[derive(Default)]
pub(super) struct EmptyGroups(EmptySince);

impl EmptyGroups {
    fn observe<'a>(
        &mut self,
        tree: &'a hierarchy::Hierarchy,
        now: Instant,
    ) -> Vec<&'a hierarchy::Group> {
        let Some(empty) = &tree.empty_group_ids else {
            *self = Self::default();
            return Vec::new();
        };
        self.0.observe(
            tree.accounts
                .iter()
                .flat_map(|account| account.groups())
                .filter_map(|group| {
                    (empty.contains(&group.id) && !group.name.trim().is_empty())
                        .then_some((group.id.as_str(), group))
                }),
            now,
        )
    }

    pub(super) async fn prune(
        &mut self,
        tree: &mut hierarchy::Hierarchy,
        enabled: &std::sync::atomic::AtomicBool,
    ) -> (bool, Option<anyhow::Error>) {
        let mut error_out = None;
        let mut removed = BTreeSet::new();
        for group in self.observe(tree, Instant::now()) {
            if !enabled.load(std::sync::atomic::Ordering::SeqCst) {
                break;
            }
            let result = hierarchy::request(json!({
                "op": "pruneEmptyGroup", "groupId": group.id, "expectedTitle": group.name
            }))
            .await;
            match result {
                Ok(receipt)
                    if receipt["id"]
                        .as_str()
                        .is_some_and(|id| id.eq_ignore_ascii_case(&group.id)) =>
                {
                    removed.insert(group.id.clone());
                }
                Ok(_) => error_out = Some(anyhow::anyhow!("删除空群组的回执与原群组不符")),
                Err(error) => error_out = Some(error),
            }
        }
        tree.remove_groups(&removed);
        (!removed.is_empty(), error_out)
    }
}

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
    discard_tasks(
        store,
        candidates
            .into_iter()
            .filter_map(|(id, pair)| confirmed.contains(&pair).then_some(id))
            .collect(),
    );
    Ok(())
}

fn discard_tasks(store: &mut Store, ids: HashSet<String>) {
    if ids.is_empty() {
        return;
    }
    store.tasks.retain(|task| !ids.contains(&task.id));
    store.collapsed_tasks.retain(|id| !ids.contains(id));
    for id in ids {
        promote_children(&mut store.tasks, &id);
    }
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
                now + EMPTY_GRACE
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
                    if occupied.contains(&section.id)
                        || store.pending_sections.values().any(|p| {
                            !p.review && p.list_id == list.id && p.section_id == section.id
                        })
                    {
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
    fn lists_with_only_completed_items_need_opt_in_and_five_uninterrupted_minutes() {
        let calendar = |id: &str| Calendar {
            id: id.into(),
            title: id.into(),
            source: "icloud".into(),
            source_title: "iCloud".into(),
            writable: id != "read-only",
        };
        let reminder = |list: &str, completed| Remote {
            id: format!("reminder-{list}"),
            calendar_id: Some(list.into()),
            read_only: false,
            external_id: None,
            marker: None,
            fields: Fields {
                title: "Reminder".into(),
                completed,
                calendar_id: Some(list.into()),
                ..Fields::default()
            },
            recurring: false,
        };
        let mut store = Store {
            bindings: Bindings {
                calendar_id: "default".into(),
                all_lists: true,
                ..Default::default()
            },
            ..Default::default()
        };
        let mut snapshot = Snapshot {
            calendars: [
                "done",
                "reopened",
                "pending",
                "active",
                "default",
                "read-only",
            ]
            .into_iter()
            .map(calendar)
            .collect(),
            reminders: vec![
                reminder("done", true),
                reminder("reopened", true),
                reminder("pending", true),
                reminder("active", false),
            ],
        };
        reconcile(&mut store, &snapshot);
        store
            .tasks
            .iter_mut()
            .find(|task| task.fields.calendar_id.as_deref() == Some("pending"))
            .unwrap()
            .fields
            .title = "Local edit awaiting sync".into();
        let mut opted_in = EmptyLists::default();
        let mut empty_only = EmptyLists::default();
        let start = Instant::now();
        for seconds in (0..=300).step_by(30) {
            snapshot.reminders[1].fields.completed = seconds != 270;
            let now = start + Duration::from_secs(seconds);
            let ready = opted_in.observe(&store, &snapshot, true, now);
            assert!(empty_only.observe(&store, &snapshot, false, now).is_empty());
            if seconds < 300 {
                assert!(ready.is_empty());
            } else {
                assert_eq!(
                    ready
                        .iter()
                        .map(|list| list.id.as_str())
                        .collect::<Vec<_>>(),
                    ["done"]
                );
            }
        }
    }

    #[test]
    fn empty_group_cleanup_requires_continuous_fresh_inventory() {
        let mut tree = hierarchy::Hierarchy {
            accounts: serde_json::from_value(json!([{
                "listIds": [], "groups":[{"id":"empty","name":"日常"},{"id":"occupied","name":"Project"}]
            }])).unwrap(),
            empty_group_ids: Some(BTreeSet::from(["empty".to_owned()])),
            ..Default::default()
        };
        let mut clock = EmptyGroups::default();
        let start = Instant::now();
        let at = |seconds| start + Duration::from_secs(seconds);
        for seconds in (0..300).step_by(30) {
            assert!(clock.observe(&tree, at(seconds)).is_empty());
        }
        let snapshot = tree.empty_group_ids.take();
        assert!(clock.observe(&tree, at(300)).is_empty());
        tree.empty_group_ids = snapshot;
        for seconds in (330..630).step_by(30) {
            assert!(clock.observe(&tree, at(seconds)).is_empty());
        }
        let ready = clock.observe(&tree, at(630));
        assert_eq!(
            ready
                .iter()
                .map(|group| group.id.as_str())
                .collect::<Vec<_>>(),
            ["empty"]
        );
        tree.remove_groups(&BTreeSet::from(["empty".to_owned()]));
        assert_eq!(tree.accounts[0].groups()[0].id, "occupied");
        assert_eq!(tree.accounts[0].groups().len(), 1);
    }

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
