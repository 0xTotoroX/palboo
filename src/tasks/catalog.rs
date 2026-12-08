// [INPUT]: A scoped Apple list, the selected section and the name shown when editing.
// [OUTPUT]: Checked group, list and section edits and a refreshed directory for settings and the board.
use super::{Inner, Service, Snapshot, apple_lists, hierarchy};
use anyhow::{Context, Result, ensure};
use serde_json::{Value, json};

impl Service {
    pub(super) async fn refresh_catalog(
        &self,
        inner: &mut Inner,
    ) -> Result<Vec<hierarchy::CatalogAccount>> {
        let (data, tree) = tokio::try_join!(
            hierarchy::request(json!({"op":"snapshot", "bindings":inner.store.bindings})),
            hierarchy::fetch()
        )?;
        inner.hierarchy_editable = data["hierarchyEditable"] == true;
        inner.group_editable = data["groupEditable"] == true;
        inner.group_management = data["groupManagement"] == true;
        let mut snapshot: Snapshot = serde_json::from_value(data)?;
        let mut next = inner.store.clone();
        next.bindings.validate_scope(&snapshot.calendars)?;
        next.exclude_isolated(&mut snapshot);
        let scope = if next.bindings.all_lists {
            tree.accounts.clone()
        } else {
            vec![]
        };
        apple_lists::project(&mut next, &snapshot, Some(&Ok(tree)));
        inner.catalog_generation += 1;
        if serde_json::to_value(&next)? != serde_json::to_value(&inner.store)? {
            self.save(inner, next)?;
        }
        Ok(scope)
    }

    pub(super) async fn edit_catalog(&self, inner: &mut Inner, command: &Value) -> Result<Value> {
        let store = &inner.store;
        ensure!(
            store.sync_enabled && store.inflight.is_none(),
            "请先完成提醒事项同步"
        );
        let action = command["action"].as_str().context("缺少目录操作")?;
        let list_id = command["listId"].as_str().context("请选择 Apple 列表")?;
        ensure!(store.bindings.includes(list_id), "所选列表不在同步范围");
        let list = store
            .apple_lists
            .iter()
            .find(|list| list.calendar.id == list_id)
            .context("原列表已变化，请刷新目录")?;
        ensure!(list.calendar.writable, "提醒事项列表只读");
        if action == "deleteList" {
            ensure!(
                !store.tasks.iter().any(|task| task.remote.is_none()
                    && !task.archived
                    && task.fields.calendar_id.as_deref() == Some(list_id)),
                "该列表还有未同步的本地待办"
            );
        }
        let mut payload = json!({"op":"editHierarchy","action":action,"listId":list_id});
        match action {
            "createGroup" | "createList" | "createSection" => {
                ensure!(
                    action == "createSection" || store.bindings.all_lists,
                    "请先选择全部提醒事项列表"
                );
                let id = command["requestId"].as_str().context("缺少创建请求编号")?;
                uuid::Uuid::parse_str(id).context("创建请求编号无效")?;
                payload["requestId"] = json!(id);
                if let Some(group) = command.get("targetGroupId") {
                    ensure!(action == "createList", "只有新列表可以选择群组");
                    if !group.is_null() {
                        uuid::Uuid::parse_str(group.as_str().context("群组编号无效")?)
                            .context("群组编号无效")?;
                    }
                    payload["targetGroupId"] = group.clone();
                }
            }
            "renameGroup" | "deleteGroup" => {
                ensure!(store.bindings.all_lists, "请先选择全部提醒事项列表");
                let id = command["groupId"].as_str().context("请选择 Apple 群组")?;
                uuid::Uuid::parse_str(id).context("群组编号无效")?;
                let group = store
                    .apple_catalog_accounts
                    .iter()
                    .find_map(|account| account.group_for_list(list_id, id))
                    .context("群组或所属账户已变化，请刷新目录")?;
                ensure!(
                    command["expectedTitle"].as_str() == Some(&group.name),
                    "名称已变化，请刷新目录"
                );
                payload["groupId"] = json!(group.id);
                payload["expectedTitle"] = json!(group.name);
            }
            "renameList" | "deleteList" | "renameSection" | "deleteSection" => {
                let title = if action.ends_with("Section") {
                    let section_id = command["sectionId"].as_str().context("请选择分区")?;
                    let section = list
                        .sections
                        .iter()
                        .find(|s| s.id == section_id)
                        .context("原分区已变化，请刷新目录")?;
                    payload["sectionId"] = json!(section_id);
                    &section.title
                } else {
                    ensure!(
                        action != "deleteList" || store.bindings.calendar_id != list_id,
                        "默认写入列表正在使用，不能删除"
                    );
                    &list.calendar.title
                };
                ensure!(
                    command["expectedTitle"].as_str() == Some(title.as_str()),
                    "名称已变化，请刷新目录"
                );
                payload["expectedTitle"] = json!(title);
            }
            _ => anyhow::bail!("未知目录操作"),
        }
        if !action.starts_with("delete") {
            let title = command["title"].as_str().unwrap_or("").trim();
            ensure!(
                !title.is_empty() && title.chars().count() <= 100,
                "名称需为 1–100 个字"
            );
            payload["title"] = json!(title);
        }
        let mut result = hierarchy::request(payload).await?;
        if !action.starts_with("create") {
            let expected = if action.ends_with("Group") {
                command["groupId"].as_str().context("缺少群组编号")?
            } else if action.ends_with("List") {
                list_id
            } else {
                command["sectionId"].as_str().context("缺少分区编号")?
            };
            ensure!(
                result["id"]
                    .as_str()
                    .is_some_and(|id| id.eq_ignore_ascii_case(expected)),
                "目录操作回执与所选条目不符，请先刷新目录"
            );
        }
        // The write already succeeded even if the following tree read fails.
        inner.catalog_generation += 1;
        if self.refresh_catalog(inner).await.is_err() {
            result["presentationError"] = json!("Apple 已保存，请刷新目录查看");
        }
        self.wake.notify_one();
        Ok(result)
    }
}
