// [INPUT]: EventKit calendar identities and optional local Reminders Connector hierarchy.
// [OUTPUT]: Account group directory, ordered lists and section membership for the same reminders that Palboo syncs.
// [POS]: Display metadata. EventKit remains authoritative for item identity and writes.
use super::{hierarchy, model::*};
use serde::{Deserialize, Serialize};
use std::collections::BTreeMap;

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AppleList {
    #[serde(flatten)]
    pub calendar: Calendar,
    #[serde(default)]
    pub group: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub group_id: Option<String>,
    #[serde(default)]
    pub sections: Vec<hierarchy::Section>,
}

pub(super) fn project(
    store: &mut Store,
    snapshot: &Snapshot,
    lookup: Option<&anyhow::Result<hierarchy::Hierarchy>>,
) {
    let hierarchy = lookup.and_then(|result| result.as_ref().ok());
    let previous = std::mem::take(&mut store.apple_lists);
    let order = hierarchy.map(|tree| tree.order.as_slice());
    let old_order: BTreeMap<_, _> = previous
        .iter()
        .enumerate()
        .map(|(index, list)| (list.calendar.id.as_str(), index))
        .collect();
    let mut lists: Vec<_> = snapshot
        .calendars
        .iter()
        .map(|calendar| {
            let id = calendar.id.as_str();
            let prior = old_order.get(id).map(|index| &previous[*index]);
            let observed = hierarchy.filter(|tree| tree.order.iter().any(|s| s == id));
            AppleList {
                calendar: calendar.clone(),
                group: match observed {
                    Some(tree) => tree.groups.get(id).map(|group| group.name.clone()),
                    None => prior.and_then(|list| list.group.clone()),
                },
                group_id: match observed {
                    Some(tree) => tree.groups.get(id).map(|group| group.id.clone()),
                    None => prior.and_then(|list| list.group_id.clone()),
                },
                sections: match observed {
                    Some(tree) => tree.sections.get(id).cloned().unwrap_or_default(),
                    None => prior.map(|list| list.sections.clone()).unwrap_or_default(),
                },
            }
        })
        .collect();
    lists.sort_by_cached_key(|list| {
        (
            order
                .and_then(|ids| ids.iter().position(|id| id == &list.calendar.id))
                .unwrap_or(usize::MAX),
            old_order
                .get(list.calendar.id.as_str())
                .copied()
                .unwrap_or(usize::MAX),
            list.calendar.title.clone(),
            list.calendar.id.clone(),
        )
    });
    if !store.bindings.all_lists {
        store.apple_catalog_accounts.clear();
    } else if let Some(tree) = hierarchy {
        store.apple_catalog_accounts.clone_from(&tree.accounts);
    }
    if let Some(result) = lookup {
        store.apple_sections_fresh = result.as_ref().is_ok_and(|tree| tree.fresh);
    }
    let by_list: BTreeMap<_, _> = lists
        .iter()
        .map(|list| (list.calendar.id.as_str(), list))
        .collect();
    let mut sections = BTreeMap::new();
    for reminder in &snapshot.reminders {
        let Some(list) = reminder
            .calendar_id
            .as_deref()
            .and_then(|id| by_list.get(id))
        else {
            continue;
        };
        let membership = match hierarchy {
            Some(tree) if tree.order.contains(&list.calendar.id) => {
                tree.membership.get(&reminder.id).or_else(|| {
                    (!tree.fresh)
                        .then(|| store.apple_sections.get(&reminder.id))
                        .flatten()
                })
            }
            _ => store.apple_sections.get(&reminder.id),
        };
        if let Some(id) = membership
            && list.sections.iter().any(|s| &s.id == id)
        {
            sections.insert(reminder.id.clone(), id.clone());
        }
    }
    if hierarchy.is_some_and(|tree| tree.fresh) {
        // A later Apple read can settle even a lost assignment receipt.
        store.pending_sections.retain(|key, target| {
            !store.tasks.iter().any(|task| {
                task.id == *key
                    && task.remote.as_ref().is_some_and(|r| {
                        r.calendar_id.as_ref() == Some(&target.list_id)
                            && sections.get(&r.id) == Some(&target.section_id)
                    })
            })
        });
    }
    store.apple_sections = sections;
    store.apple_lists = lists;
}
