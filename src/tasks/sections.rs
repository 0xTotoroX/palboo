// [INPUT] Explicit target section, local creation ID, confirmed Apple item and fresh hierarchy.
// [OUTPUT] Bind the new reminder once, or retain the same reminder for explicit review.
// [POS] The normal EventKit creation and recovery paths still own the reminder. See tasks/AGENTS.md.
use super::*;
use serde::{Deserialize, Serialize};

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SectionTarget {
    pub list_id: String,
    pub section_id: String,
    pub review: bool,
}

impl SectionTarget {
    fn valid(&self, store: &Store) -> bool {
        store.sync_enabled
            && store.bindings.all_lists
            && store.bindings.includes(&self.list_id)
            && store.apple_lists.iter().any(|l| {
                l.calendar.id == self.list_id
                    && l.calendar.writable
                    && l.sections.iter().any(|s| s.id == self.section_id)
            })
    }
    pub(super) fn for_creation(store: &Store, fields: &Fields, section: &Value) -> Result<Self> {
        let list = fields
            .calendar_id
            .as_ref()
            .context("新建分区待办需要指定列表")?;
        let section = section.as_str().context("分区编号无效")?;
        uuid::Uuid::parse_str(section).context("分区编号无效")?;
        let target = Self {
            list_id: list.clone(),
            section_id: section.to_owned(),
            review: false,
        };
        ensure!(
            fields.parent_id.is_none() && !fields.completed && target.valid(store),
            "原分区已移走、已删除或不可写"
        );
        Ok(target)
    }
    fn matches(&self, tree: &hierarchy::Hierarchy, remote: &str) -> bool {
        tree.fresh
            && tree.item_lists.get(remote) == Some(&self.list_id)
            && tree
                .sections
                .get(&self.list_id)
                .is_some_and(|rows| rows.iter().any(|s| s.id == self.section_id))
    }
}

impl Service {
    pub(super) fn review_section(&self, inner: &mut Inner, cmd: &Value) -> Result<Value> {
        let key = cmd["id"].as_str().context("缺少待办编号")?;
        let mut next = inner.store.clone();
        let target = next.pending_sections.get(key).context("分区归属已更新")?;
        ensure!(
            target.review
                && cmd["sectionId"] == target.section_id
                && cmd["listId"] == target.list_id,
            "分区归属已变化，请刷新"
        );
        match cmd["action"].as_str() {
            Some("retry") => {
                ensure!(target.valid(&next), "原分区已移走、已删除或不可写");
                next.pending_sections.get_mut(key).unwrap().review = false;
            }
            Some("dismiss") => {
                next.pending_sections.remove(key);
            }
            _ => bail!("无法核对分区"),
        }
        self.save(inner, next)?;
        self.wake.notify_one();
        Ok(inner.state())
    }

    // A list is created/edited through the catalog. A section assignment needs an actual EKReminder ID.
    pub(super) async fn assign_sections(&self, inner: &mut Inner) -> Result<()> {
        if inner.store.pending_sections.is_empty() || !inner.store.bindings.all_lists {
            return Ok(());
        }
        let pending = inner.store.pending_sections.clone();
        if pending.values().all(|p| p.review) {
            return Ok(());
        }
        let tree = hierarchy::fetch().await;
        for (key, goal) in pending {
            if !self.desired.load(Ordering::SeqCst) {
                break;
            }
            if goal.review {
                continue;
            }
            let Some(t) = inner.store.tasks.iter().find(|t| t.id == key) else {
                continue;
            };
            let Some(remote) = t.remote.as_ref() else {
                continue;
            };
            let rid = remote.id.clone();
            let valid = goal.valid(&inner.store)
                && !t.archived
                && !t.remote_missing
                && t.conflict.is_none()
                && !t.fields.completed
                && t.fields.parent_id.is_none()
                && remote.writable()
                && task_marker_matches(remote.marker.as_deref(), &key)
                && remote.calendar_id.as_ref() == Some(&goal.list_id)
                && tree.as_ref().is_ok_and(|h| goal.matches(h, &rid));
            let prior = tree.as_ref().ok().and_then(|h| h.membership.get(&rid));
            // Persist before submitting. A missing receipt must never trigger a second create or an
            // automatic move away from a newer assignment made on a phone.
            let mut next = inner.store.clone();
            next.pending_sections.get_mut(&key).unwrap().review = true;
            self.save(inner, next)?;
            if !valid || prior.is_some_and(|s| s != &goal.section_id) {
                continue;
            }
            if prior.is_none() {
                inner.catalog_generation += 1;
                if hierarchy::assign_section(&rid, &goal.section_id)
                    .await
                    .is_err()
                {
                    continue;
                }
            }
            let mut next = inner.store.clone();
            next.pending_sections.remove(&key);
            next.apple_sections.insert(rid, goal.section_id);
            self.save(inner, next)?;
        }
        Ok(())
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    const SID: &str = "a52466ee-e4c5-4245-afea-c2f38b695c35";
    fn store() -> Store {
        let list = serde_json::from_value(json!({
            "id":"L","title":"List","source":"icloud","sourceTitle":"iCloud",
            "writable":true,"sections":[{"id":SID,"title":"Inbox"}]
        }))
        .unwrap();
        Store {
            board_enabled: true,
            sync_enabled: true,
            bindings: Bindings {
                calendar_id: "L".into(),
                all_lists: true,
                ..Default::default()
            },
            apple_lists: vec![list],
            ..Store::default()
        }
    }
    #[test]
    fn section_target_requires_matching_list_and_fresh_membership() {
        let mut s = store();
        let mut fields = Fields {
            calendar_id: Some("L".into()),
            title: "note".into(),
            ..Default::default()
        };
        let target = SectionTarget::for_creation(&s, &fields, &json!(SID)).unwrap();
        let mut tree = hierarchy::Hierarchy::default();
        tree.item_lists.insert("A".into(), "L".into());
        tree.sections
            .insert("L".into(), s.apple_lists[0].sections.clone());
        assert!(!target.matches(&tree, "A"));
        tree.fresh = true;
        assert!(target.matches(&tree, "A"));
        assert!(!target.matches(&tree, "B"));
        tree.item_lists.insert("A".into(), "other".into());
        assert!(!target.matches(&tree, "A"));
        fields.calendar_id = Some("other".into());
        assert!(SectionTarget::for_creation(&s, &fields, &json!(SID)).is_err());
        fields.calendar_id = Some("L".into());
        fields.parent_id = Some("p".into());
        assert!(SectionTarget::for_creation(&s, &fields, &json!(SID)).is_err());
        fields.parent_id = None;
        s.apple_lists[0].calendar.writable = false;
        assert!(SectionTarget::for_creation(&s, &fields, &json!(SID)).is_err());
    }
    #[tokio::test]
    async fn section_target_is_saved_with_create_and_stale_writes_are_rejected() {
        let dir = tempfile::tempdir().unwrap();
        let path = Paths::new(Some(dir.path().into())).unwrap();
        let service = Service::load(&path);
        let mut inner = service.inner.lock().await;
        inner.store = store();
        inner.hierarchy_editable = true;
        drop(inner);
        let mut cmd = json!({"op":"create","revision":1,"fields":Fields{calendar_id:Some("L".into()),title:"note".into(),..Default::default()},"sectionId":uuid::Uuid::new_v4().to_string()});
        assert!(service.view_command(cmd.clone()).await.is_err());
        cmd["sectionId"] = json!(SID);
        let result = service.view_command(cmd.clone()).await.unwrap();
        let local = result["store"]["tasks"][0]["id"].as_str().unwrap();
        let restored = Service::load(&path).state().await;
        assert_eq!(
            restored["store"]["pendingSections"][local]["sectionId"],
            SID
        );
        assert!(service.view_command(cmd).await.is_err());
        assert_eq!(
            service.state().await["store"]["tasks"]
                .as_array()
                .unwrap()
                .len(),
            1
        );
    }
}
