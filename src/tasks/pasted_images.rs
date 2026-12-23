// [INPUT] A saved task edit with optional image additions and exact attachment IDs to remove.
// [OUTPUT] Durable attachment changes. Confirm additions before removing old images.
// [POS] Separate from the ordinary text sync. See tasks/AGENTS.md.
use super::*;
use base64::{Engine, engine::general_purpose::STANDARD};
use serde::{Deserialize, Serialize};
use std::path::PathBuf;

const LIMIT: usize = 8 * 1024 * 1024;

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Batch {
    file: String,
    list: String,
    remote: Option<String>,
    expected: Vec<String>,
    index: usize,
    count: usize,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    remove: Vec<String>,
    review: bool,
}

pub(crate) fn fits(input: &Value) -> bool {
    input["pastedImages"].as_array().is_some_and(|a| {
        !a.is_empty()
            && a.len() <= 16
            && a.iter().all(|s| s.as_str().is_some_and(|s| !s.is_empty()))
            && a.iter()
                .filter_map(Value::as_str)
                .map(str::len)
                .sum::<usize>()
                <= LIMIT.div_ceil(3) * 4 + 60
    })
}

impl Batch {
    fn uploads(&self) -> usize {
        self.count.saturating_sub(self.remove.len())
    }
    fn removal(&self) -> Option<&str> {
        self.index
            .checked_sub(self.uploads())
            .and_then(|i| self.remove.get(i))
            .map(String::as_str)
    }

    fn verified(&self, now: &[String]) -> bool {
        if let Some(id) = self.removal() {
            self.expected.iter().any(|old| old == id)
                && !now.iter().any(|new| new == id)
                && now.len() + 1 == self.expected.len()
                && self
                    .expected
                    .iter()
                    .filter(|old| old.as_str() != id)
                    .all(|old| now.contains(old))
        } else {
            now.len() == self.expected.len() + 1 && self.expected.iter().all(|i| now.contains(i))
        }
    }
    fn path(&self, paths: &Paths) -> Result<PathBuf> {
        let id = uuid::Uuid::parse_str(&self.file)?;
        Ok(paths.root.join(format!("pending-task-image-{id}.json")))
    }
    fn read(&self, paths: &Paths) -> Result<String> {
        let file = self.path(paths)?;
        let meta = std::fs::symlink_metadata(&file)?;
        ensure!(
            meta.is_file() && meta.len() <= native::IMAGE_REQUEST_LIMIT as u64,
            "图片缓存无效"
        );
        let images: Vec<String> = serde_json::from_slice(&std::fs::read(file)?)?;
        ensure!(
            images.len() == self.uploads() && self.index < images.len(),
            "图片缓存不完整"
        );
        Ok(images.into_iter().nth(self.index).unwrap())
    }
    pub(super) fn clean(&self, paths: &Paths) {
        if let Ok(file) = self.path(paths) {
            let _ = std::fs::remove_file(file);
        }
    }
}

fn image_ids(inner: &Inner, list: &str, remote: &str) -> Option<Vec<String>> {
    let info = &inner.native_lists[list];
    serde_json::from_value(info["images"][remote.to_lowercase()].clone()).ok()
}

impl Service {
    pub(super) fn stage_images(
        &self,
        inner: &Inner,
        store: &mut Store,
        command: &Value,
    ) -> Result<Option<Batch>> {
        let adding = command.get("pastedImages").is_some();
        let deleting = command.get("removedImages").is_some();
        if !adding && !deleting {
            return Ok(None);
        }
        let remove: Vec<String> = if deleting {
            let ids: Vec<String> = serde_json::from_value(command["removedImages"].clone())?;
            ensure!(
                command["op"] == "update"
                    && !ids.is_empty()
                    && ids.iter().collect::<std::collections::BTreeSet<_>>().len() == ids.len(),
                "请选择原待办的图片"
            );
            ids
        } else {
            Vec::new()
        };
        ensure!(
            (!adding || fits(command))
                && store.sync_enabled
                && inner.native_available
                && self.desired.load(Ordering::SeqCst),
            "当前无法保存粘贴的图片"
        );
        let task = match command["op"].as_str() {
            Some("create") => store.tasks.last(),
            Some("update") => store.tasks.iter().find(|t| command["id"] == t.id),
            _ => None,
        }
        .context("请先选择待办")?;
        ensure!(
            task.in_scope(&store.bindings)
                && !task.archived
                && !task.fields.completed
                && !task.remote_missing
                && task.conflict.is_none()
                && !store.pending_images.contains_key(&task.id),
            "请先核对待办及图片状态"
        );
        let list = task
            .remote
            .as_ref()
            .and_then(|r| r.calendar_id.as_ref())
            .or(task.fields.calendar_id.as_ref())
            .unwrap_or(&store.bindings.calendar_id)
            .to_lowercase();
        ensure!(!list.is_empty(), "提醒事项列表不可用");
        if deleting {
            ensure!(
                task.remote.is_some() && inner.native_lists[&list]["canRemove"] == true,
                "暂时无法移除图片"
            );
        }
        let mut expected = vec![];
        if let Some(r) = &task.remote {
            ensure!(
                !adding || inner.native_lists[&list]["canAdd"] == true,
                "暂时无法添加图片"
            );
            ensure!(
                r.writable() && !r.fields.completed && command["expectedTask"].is_object(),
                "待办不可写"
            );
            expected = image_ids(inner, &list, &r.id).context("图片暂不可用")?;
            ensure!(
                command["expectedImages"] == json!(expected)
                    && remove.iter().all(|i| expected.contains(i)),
                "附件已变化，请刷新"
            );
        }
        let images = command["pastedImages"]
            .as_array()
            .map(Vec::as_slice)
            .unwrap_or_default();
        let mut size = 0;
        for encoded in images {
            let bytes = STANDARD.decode(encoded.as_str().unwrap())?;
            size += bytes.len();
            ensure!(
                size <= LIMIT
                    && (bytes.starts_with(b"\x89PNG\r\n\x1a\n")
                        || bytes.starts_with(&[0xff, 0xd8, 0xff])
                        || bytes.starts_with(b"GIF8")
                        || bytes.starts_with(b"II*\0")
                        || bytes.starts_with(b"MM\0*")
                        || bytes.get(8..12) == Some(b"WEBP")
                        || bytes.get(4..8) == Some(b"ftyp")),
                "请粘贴总计不超过 8 MB 的图片"
            );
        }
        let batch = Batch {
            file: uuid::Uuid::new_v4().to_string(),
            list,
            remote: task.remote.as_ref().map(|r| r.id.clone()),
            expected,
            index: 0,
            count: images.len() + remove.len(),
            remove,
            review: false,
        };
        if adding {
            write_private(&batch.path(&self.paths)?, &serde_json::to_vec(images)?)?;
        }
        store.pending_images.insert(task.id.clone(), batch.clone());
        Ok(Some(batch))
    }

    pub(super) fn review_images(&self, inner: &mut Inner, command: &Value) -> Result<Value> {
        let id = command["id"].as_str().context("缺少待办")?;
        let mut next = inner.store.clone();
        let batch = next.pending_images.get_mut(id).context("图片已处理")?;
        ensure!(command["batch"] == batch.file, "本次粘贴已变化");
        if command["action"] == "discard" {
            next.pending_images.remove(id);
        } else {
            ensure!(command["action"] == "retry" && batch.review, "请先核对附件");
            let r = native::target(&inner.store, id, true)?;
            ensure!(
                batch.remote.as_ref().is_none_or(|i| i == &r.id)
                    && r.calendar_id
                        .as_ref()
                        .is_some_and(|i| i.to_lowercase() == batch.list),
                "待办身份已变化"
            );
            let current = image_ids(inner, &batch.list, &r.id).context("图片暂不可用")?;
            ensure!(
                command["expectedImages"] == json!(current),
                "附件已变化，请刷新"
            );
            batch.expected = current;
            batch.review = false;
        }
        self.save(inner, next)?;
        self.wake.notify_one();
        Ok(inner.state())
    }

    pub(super) async fn flush_images(&self) -> Result<()> {
        let pending: Vec<_> = self
            .inner
            .lock()
            .await
            .store
            .pending_images
            .keys()
            .cloned()
            .collect();
        for key in pending {
            loop {
                // Yield the board between files. A new edit, cancellation or pause can stop the next write.
                let mut inner = self.inner.lock().await;
                let Some(batch) = inner.store.pending_images.get(&key).cloned() else {
                    break;
                };
                if batch.review || !self.desired.load(Ordering::SeqCst) {
                    break;
                }
                let Ok(remote) = native::target(&inner.store, &key, true) else {
                    break;
                };
                let id = remote.id.clone();
                let same = remote
                    .calendar_id
                    .as_ref()
                    .is_some_and(|i| i.to_lowercase() == batch.list)
                    && batch.remote.as_ref().is_none_or(|i| i == &id);
                let current = image_ids(&inner, &batch.list, &id);
                let mut next = inner.store.clone();
                let job = next.pending_images.get_mut(&key).unwrap();
                // Persist the ambiguous state before any write. No blind replay after a timeout or crash.
                job.review = true;
                if same {
                    job.remote = Some(id.clone());
                }
                self.save(&mut inner, next)?;
                if !same || current.as_ref() != Some(&batch.expected) {
                    break;
                }
                let payload = if let Some(iid) = batch.removal() {
                    if !batch.expected.iter().any(|i| i == iid)
                        || inner.native_lists[&batch.list]["canRemove"] != true
                    {
                        break;
                    }
                    json!({"action":"removeImage","listId":batch.list,"id":id,"expectedImages":batch.expected,"imageId":iid})
                } else {
                    if inner.native_lists[&batch.list]["canAdd"] != true {
                        break;
                    }
                    let Ok(data) = batch.read(&self.paths) else {
                        break;
                    };
                    json!({"action":"addImage","listId":batch.list,"id":id,"expectedImages":batch.expected,"data":data})
                };
                if self
                    .apply_native(&mut inner, &key, &batch.list, payload)
                    .await
                    .is_err()
                {
                    break;
                }
                let Some(now) = image_ids(&inner, &batch.list, &id) else {
                    break;
                };
                if !batch.verified(&now) {
                    break;
                }
                let mut next = inner.store.clone();
                let job = next.pending_images.get_mut(&key).unwrap();
                job.index += 1;
                job.expected = now;
                job.review = false;
                if job.index == job.count {
                    next.pending_images.remove(&key);
                }
                self.save(&mut inner, next)?;
            }
        }
        Ok(())
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::os::unix::fs::PermissionsExt;
    fn setup() -> (tempfile::TempDir, Paths) {
        let dir = tempfile::tempdir().unwrap();
        let paths = Paths::new(Some(dir.path().into())).unwrap();
        (dir, paths)
    }
    async fn ready(paths: &Paths) -> Arc<Service> {
        let service = Service::load(paths);
        let mut inner = service.inner.lock().await;
        inner.store.board_enabled = true;
        inner.store.sync_enabled = true;
        inner.store.bindings.calendar_id = "TEST-LIST".into();
        inner.native_available = true;
        service.desired.store(true, Ordering::SeqCst);
        drop(inner);
        service
    }
    fn create(data: &str) -> Value {
        json!({"op":"create","revision":1,"fields":Fields{title:"Example".into(),..Fields::default()},"pastedImages":[data]})
    }
    #[tokio::test]
    async fn staged_attachments_survive_restart_and_are_removed_only_by_exact_id() {
        let (_dir, paths) = setup();
        let service = ready(&paths).await;
        let data = STANDARD.encode(b"\x89PNG\r\n\x1a\nexample");
        let cmd = create(&data);
        assert!(native::image_request("/tasks/command", &cmd));
        let saved = service.view_command(cmd).await.unwrap();
        let key = saved["store"]["tasks"][0]["id"].as_str().unwrap();
        assert!(!saved.to_string().contains(&data));
        assert!(
            !std::fs::read_to_string(paths.root.join("tasks.json"))
                .unwrap()
                .contains(&data)
        );
        let restored = Service::load(&paths);
        let job = restored.inner.lock().await.store.pending_images[key].clone();
        let file = job.path(&paths).unwrap();
        assert_eq!(job.read(&paths).unwrap(), data);
        assert_eq!(
            std::fs::metadata(&file).unwrap().permissions().mode() & 0o077,
            0
        );
        let mut discard =
            json!({"op":"reviewImages","action":"discard","id":key,"batch":"stale","revision":2});
        assert!(restored.view_command(discard.clone()).await.is_err());
        assert!(file.exists());
        discard["batch"] = json!(job.file);
        let result = restored.view_command(discard).await.unwrap();
        assert!(!file.exists());
        assert_eq!(result["store"]["tasks"][0]["fields"]["title"], "Example");
    }
    #[tokio::test]
    async fn malformed_or_stale_paste_does_not_create_a_task() {
        let (_dir, paths) = setup();
        let service = ready(&paths).await;
        assert!(service.view_command(create("QUJD")).await.is_err());
        let mut cmd = create("iVBORw0KGgo=");
        cmd["revision"] = json!(0);
        assert!(service.view_command(cmd).await.is_err());
        assert!(service.inner.lock().await.store.tasks.is_empty());
        assert!(!fits(&json!({"pastedImages":vec!["test";17]})));
        assert!(!fits(&json!({"pastedImages":[]})));
    }

    #[tokio::test]
    async fn detail_removal_rejects_stale_or_foreign_ids_and_never_overwrites_text() {
        let (_dir, paths) = setup();
        let service = ready(&paths).await;
        let fields = Fields {
            title: "Initial".into(),
            ..Fields::default()
        };
        let t = Task {
            id: "key".into(),
            fields: fields.clone(),
            archived: false,
            remote_missing: false,
            delete_requested: false,
            conflict: None,
            remote: Some(Remote {
                id: "Remote".into(),
                fields: fields.clone(),
                recurring: false,
                read_only: false,
                calendar_id: Some("TEST-LIST".into()),
                external_id: None,
                marker: None,
            }),
        };
        {
            let mut inner = service.inner.lock().await;
            inner.store.tasks.push(t.clone());
            inner.native_lists = json!({"test-list":{"canAdd":true,"canRemove":true,"images":{"remote":["old","keep"]}}});
        }
        let mut edit = json!({"op":"update","revision":1,"id":"key","expectedTask":t,
            "fields":Fields{title:"Changed".into(),..fields},
            "expectedImages":["old"],"removedImages":["old"]});
        assert!(service.view_command(edit.clone()).await.is_err());
        edit["expectedImages"] = json!(["old", "keep"]);
        for disallowed in [json!(["foreign"]), json!(["old", "old"]), json!([])] {
            edit["removedImages"] = disallowed;
            assert!(service.view_command(edit.clone()).await.is_err());
        }
        let before = service.state().await;
        assert_eq!(before["store"]["revision"], 1);
        assert_eq!(before["store"]["tasks"][0]["fields"]["title"], "Initial");
        edit["removedImages"] = json!(["old"]);
        let saved = service.view_command(edit).await.unwrap();
        assert_eq!(saved["store"]["tasks"][0]["fields"]["title"], "Changed");
        let job = service.inner.lock().await.store.pending_images["key"].clone();
        assert_eq!(job.removal(), Some("old"));
        assert!(!job.path(&paths).unwrap().exists());
        assert!(job.verified(&["keep".to_owned()]));
        assert!(!job.verified(&[]));
        assert!(!job.verified(&["old".to_owned()]));
    }

    #[test]
    fn replacement_finishes_new_uploads_before_any_deletion() {
        let mut job = Batch {
            file: String::new(),
            list: "l".into(),
            remote: None,
            expected: vec!["old".into()],
            remove: vec!["old".into()],
            count: 2,
            index: 0,
            review: false,
        };
        assert_eq!(job.removal(), None);
        assert!(!job.verified(&["new".into()]));
        assert!(job.verified(&["old".into(), "new".into()]));
        job.expected.push("new".into());
        job.index += 1;
        assert_eq!(job.removal(), Some("old"));
        assert!(job.verified(&["new".into()]));
    }
}
