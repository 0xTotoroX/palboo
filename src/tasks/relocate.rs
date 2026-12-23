// [INPUT]: 清单修订、原任务快照、目标主任务或列表与分区。
// [OUTPUT]: 本地调整一次保存；Apple 按原 ID 移动，核验归属、父项和分区。
// [POS]: 任务服务和既有连接器之间的显式移动操作。禁止复制再删除。
// [PROTOCOL]: 每次 Apple 写入后重新核对，回执不明时停止并唤起同步。见 AGENTS.md。
use super::*;

fn find(store: &Store, id: &str) -> Result<usize> {
    let i = store
        .tasks
        .iter()
        .position(|t| t.id == id)
        .context("任务不存在")?;
    let t = &store.tasks[i];
    ensure!(
        tree::writable(store, t)
            && !t.fields.completed
            && !store.pending_images.contains_key(id)
            && !store.pending_sections.contains_key(id)
            && !store.pending_apple_parents.contains_key(id),
        "待办暂不可移动，请先核对同步状态"
    );
    Ok(i)
}

fn calendar<'a>(t: &'a Task, store: &'a Store) -> &'a str {
    t.remote
        .as_ref()
        .and_then(|r| r.calendar_id.as_deref())
        .or(t.fields.calendar_id.as_deref())
        .unwrap_or(&store.bindings.calendar_id)
}

fn effective_section<'a>(store: &'a Store, task: &'a Task) -> Option<&'a str> {
    let root = task
        .fields
        .parent_id
        .as_ref()
        .and_then(|p| store.tasks.iter().find(|t| &t.id == p))
        .unwrap_or(task);
    root.remote
        .as_ref()
        .and_then(|r| store.apple_sections.get(&r.id))
        .map(String::as_str)
}

fn validate_list(snapshot: &Snapshot, from: &str, to: &str) -> Result<()> {
    let source = |id: &str| snapshot.calendars.iter().find(|c| c.id == id && c.writable);
    let a = source(from).context("原列表不可写")?;
    let b = source(to).context("目标列表不可写")?;
    ensure!(
        !a.source.is_empty() && a.source == b.source,
        "只能在同一账户的可写列表间移动"
    );
    Ok(())
}

async fn snapshot(store: &Store) -> Result<Snapshot> {
    Ok(serde_json::from_value(
        hierarchy::request(json!({"op":"snapshot","bindings":store.bindings})).await?,
    )?)
}

fn verify(snapshot: &Snapshot, r: &Remote, store: &Store) -> Result<()> {
    let mut hits = snapshot
        .reminders
        .iter()
        .filter(|row| row.matches(r, &store.bindings));
    let current = hits.next().context("待办已移除")?;
    ensure!(hits.next().is_none(), "无法确认唯一的待办身份");
    current.validate_update(r, &store.bindings)
}

fn parent_in<'a>(info: &'a Value, id: &str) -> Result<&'a str> {
    info["parents"][id.to_lowercase()]
        .as_str()
        .context("Apple 层级尚未就绪，请刷新")
}

async fn parent_write(lid: &str, id: &str, parent: &str, info: &Value) -> Result<Value> {
    ensure!(
        info["version"].is_string() && info["canParent"] == true,
        "Apple 子任务操作暂不可用"
    );
    if !parent.is_empty() {
        ensure!(
            parent_in(info, parent)?.is_empty() && !parent.eq_ignore_ascii_case(id),
            "子任务不能继续嵌套"
        );
    }
    let reply = hierarchy::native(
        &json!({"action":"parent","listId":lid,"id":id,"parentId":parent,
        "expectedVersion":info["version"]}),
    )
    .await?;
    ensure!(
        reply["verified"] == true && parent_in(&reply["list"], id)?.eq_ignore_ascii_case(parent),
        "父任务归属未确认"
    );
    Ok(reply["list"].clone())
}

struct Destination {
    list: String,
    parent: Option<String>,
    // 外层 None 表示未请求修改（尤其是单列表的本地分类），内层 None 才是明确移出分区。
    section: Option<Option<String>>,
}

impl Service {
    pub(super) async fn relocate(&self, inner: &mut Inner, cmd: &Value) -> Result<Value> {
        let mut next = inner.store.clone();
        ensure!(next.board_enabled, "看板已停用");
        let id = cmd["id"].as_str().context("缺少待办编号")?;
        let i = find(&next, id)?;
        let source = &next.tasks[i];
        ensure!(
            cmd["expectedTask"] == serde_json::to_value(source)?,
            "此任务已更新，请核对最新内容后重试"
        );
        let mut fields = source.fields.clone();
        if let Some(value) = cmd.get("title") {
            fields.title = value.as_str().context("标题无效")?.to_owned();
        }
        ensure!(
            cmd.get("parentId").is_some()
                && ["parentId", "listId", "sectionId", "column", "anchorId"]
                    .iter()
                    .all(|key| cmd.get(*key).is_none_or(|value| value.is_null()
                        || value.as_str().is_some_and(|v| !v.trim().is_empty())))
                && cmd.get("after").is_none_or(Value::is_boolean),
            "移动目标无效"
        );
        let mut dest = Destination {
            list: cmd["listId"]
                .as_str()
                .unwrap_or(calendar(source, &next))
                .to_owned(),
            parent: cmd["parentId"].as_str().map(str::to_owned),
            section: (next.bindings.all_lists && cmd.get("sectionId").is_some())
                .then(|| cmd["sectionId"].as_str().map(str::to_owned)),
        };
        if let Some(pid) = &dest.parent {
            let parent = &next.tasks[find(&next, pid)?];
            dest.list = calendar(parent, &next).to_owned();
            // 子任务的显示分区继承父项，不能给子项单独清空或写入分区。
            dest.section = None;
        } else if let Some(column) = cmd["column"].as_str() {
            ensure!(valid_column(&next.columns, column), "看板分组不存在");
            fields.column = column.to_owned();
        }
        fields.parent_id = dest.parent.clone();
        fields.validate()?;
        validate_and_sync_parent(&next.tasks, Some(id), &mut fields)?;
        let cross = calendar(source, &next) != dest.list;
        if cross {
            ensure!(
                next.apple_lists
                    .iter()
                    .any(|l| l.calendar.id == dest.list && l.calendar.writable),
                "目标列表不可写"
            );
        }
        ensure!(
            !cross || next.bindings.all_lists && next.sync_enabled,
            "跨列表移动需要开启全部列表同步"
        );
        if dest.parent.is_some() || cross {
            ensure!(
                !next
                    .tasks
                    .iter()
                    .any(|t| t.fields.parent_id.as_deref() == Some(id)),
                "含子任务的待办不能嵌套或跨列表移动"
            );
        }
        if let Some(Some(sid)) = &dest.section {
            ensure!(
                next.apple_lists
                    .iter()
                    .any(|l| l.calendar.id == dest.list && l.sections.iter().any(|s| &s.id == sid)),
                "原分区已移走、已删除或不可写"
            );
        }
        let prior_section = effective_section(&next, source);
        let same_section = if let Some(parent) = dest.parent.as_deref() {
            prior_section == effective_section(&next, &next.tasks[find(&next, parent)?])
        } else {
            dest.section
                .as_ref()
                .is_none_or(|s| s.as_deref() == prior_section)
        };
        let local_only = !cross && same_section && dest.parent == source.fields.parent_id;
        if next.sync_enabled && !local_only {
            ensure!(
                inner.native_available && self.desired.load(Ordering::SeqCst),
                "Apple 层级尚未就绪，请刷新"
            );
            ensure!(
                cmd.get("anchorId").is_none(),
                "Apple 同级排序需要核对原生顺序"
            );
            inner.catalog_generation += 1;
            inner.native_epoch += 1;
            let result = self.place_apple(inner, &mut next, i, &dest).await;
            self.wake.notify_one();
            if let Err(err) = result {
                inner.native_lists = Value::Null;
                return Err(err.context("移动没有全部确认，请在 Apple 提醒事项核对后刷新"));
            }
            fields.calendar_id = Some(dest.list.clone());
        } else {
            ensure!(!cross && same_section, "跨列表或分区移动需要开启同步");
            ensure!(
                !next.sync_enabled || cmd.get("anchorId").is_none(),
                "Apple 同级排序需要核对原生顺序"
            );
        }
        next.tasks[i].fields = fields.clone();
        if fields.parent_id.is_none() {
            for child in &mut next.tasks {
                if child.fields.parent_id.as_deref() == Some(id) {
                    child.fields.column = fields.column.clone();
                }
            }
        }
        if let Some(anchor) = cmd["anchorId"].as_str() {
            ensure!(anchor != id, "排序目标已失效");
            let row = next.tasks.remove(i);
            let idx = find(&next, anchor)?;
            let sibling = &next.tasks[idx];
            ensure!(
                sibling.fields.column == fields.column
                    && sibling.fields.parent_id == fields.parent_id,
                "排序目标已失效"
            );
            next.tasks
                .insert(idx + usize::from(cmd["after"] == true), row);
        }
        self.save(inner, next)?;
        self.wake.notify_one();
        Ok(inner.state())
    }

    async fn place_apple(
        &self,
        inner: &mut Inner,
        next: &mut Store,
        i: usize,
        dest: &Destination,
    ) -> Result<()> {
        let id = next.tasks[i].id.clone();
        let old = native::target(next, &id, true)?.clone();
        let source = old.calendar_id.as_deref().context("缺少原列表")?;
        let target = &dest.list;
        let parent = dest
            .parent
            .as_deref()
            .map(|p| native::target(next, p, true).cloned())
            .transpose()?;
        let check = snapshot(next).await?;
        validate_list(&check, source, target)?;
        verify(&check, &old, next)?;
        if let Some(p) = &parent {
            verify(&check, p, next)?;
        }
        let src = source.to_lowercase();
        let dst = target.to_lowercase();
        let layout = hierarchy::native(
            &json!({"action":"read","listIds":if src==dst {vec![&src]} else {vec![&src,&dst]}}),
        )
        .await?;
        let from = &layout["lists"][&src];
        let to = &layout["lists"][&dst];
        let previous = parent_in(from, &old.id)?;
        let pid = parent.as_ref().map_or("", |p| p.id.as_str());
        for (lid, info) in [(&src, from), (&dst, to)] {
            ensure!(
                info["version"].is_string()
                    && (inner.native_lists[lid].is_null()
                        || inner.native_lists[lid]["version"] == info["version"]),
                "列表已变化，请刷新"
            );
        }
        if !pid.is_empty() {
            ensure!(
                to["canParent"] == true && parent_in(to, pid)?.is_empty(),
                "目标不是可写的主任务"
            );
        }
        if src != dst || !pid.is_empty() {
            ensure!(
                !from["parents"]
                    .as_object()
                    .context("无法核对层级")?
                    .values()
                    .any(|v| v.as_str().is_some_and(|p| p.eq_ignore_ascii_case(&old.id))),
                "含子任务的待办不能嵌套或跨列表移动"
            );
        }
        let prior = next.apple_sections.get(&old.id).cloned();
        let mut rid = old.id.clone();
        let mut info = to.clone();
        ensure!(self.desired.load(Ordering::SeqCst), "请先开启提醒事项同步");
        if src != dst {
            if !previous.is_empty() {
                parent_write(&src, &rid, "", from).await?;
            }
            ensure!(self.desired.load(Ordering::SeqCst), "请先开启提醒事项同步");
            rid = hierarchy::move_item(&old, target).await?;
            let fresh = snapshot(next).await?;
            let observed = fresh
                .reminders
                .iter()
                .find(|r| r.id == rid)
                .context("移动后未找到原事项")?;
            ensure!(
                observed.calendar_id.as_ref() == Some(target)
                    && observed.fields.synced_eq(&old.fields)
                    && observed.writable()
                    && observed.marker == old.marker
                    && !next
                        .tasks
                        .iter()
                        .any(|t| t.id != id && t.remote.as_ref().is_some_and(|r| r.id == rid)),
                "移动后的待办身份未确认"
            );
            next.tasks[i].remote = Some(observed.clone());
            next.tasks[i].fields.calendar_id = Some(target.clone());
            next.tasks[i].fields.parent_id = None;
            next.apple_parent_links.remove(&id);
            next.apple_sections.remove(&old.id);
            // 先持久化可能变化的原生 ID，后续步骤失败也不能再创建另一条事项。
            self.save(inner, next.clone())?;
            let layouts = hierarchy::native(&json!({"action":"read","listIds":[src,dst]})).await?;
            inner.native_lists[&src] = layouts["lists"][&src].clone();
            info = layouts["lists"][&dst].clone();
            ensure!(parent_in(&info, &rid)?.is_empty(), "待办已移到其他父项");
        }
        let now = parent_in(&info, &rid)?;
        if !now.eq_ignore_ascii_case(pid) {
            ensure!(self.desired.load(Ordering::SeqCst), "请先开启提醒事项同步");
            info = parent_write(&dst, &rid, pid, &info).await?;
        }
        if let Some(parent) = &dest.parent {
            next.apple_parent_links.insert(id, parent.clone());
        } else {
            next.apple_parent_links.remove(&id);
            if let Some(section) = &dest.section {
                if (src != dst && section.is_some())
                    || (src == dst && (&prior != section || !previous.is_empty()))
                {
                    let tree = hierarchy::fetch().await?;
                    ensure!(
                        tree.fresh && tree.item_lists.get(&rid) == Some(target),
                        "无法核对分区"
                    );
                    let actual = tree.membership.get(&rid);
                    if actual != section.as_ref() {
                        ensure!(
                            actual.is_none() || (src == dst && actual == prior.as_ref()),
                            "分区已在别处变化，请刷新"
                        );
                        ensure!(self.desired.load(Ordering::SeqCst), "请先开启提醒事项同步");
                        hierarchy::set_section(&rid, section.as_deref()).await?;
                    }
                }
                if let Some(section) = section {
                    next.apple_sections.insert(rid, section.clone());
                } else {
                    next.apple_sections.remove(&rid);
                }
            }
        }
        inner.native_lists[&dst] = info;
        Ok(())
    }
}
