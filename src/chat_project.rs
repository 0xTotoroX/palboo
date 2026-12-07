// [INPUT]: Verified local thread UUID and Codex's read-only thread identity metadata.
// [OUTPUT]: Opaque project keys and legacy run source hashes belonging to the same project.
// [POS]: Shared by the reporting CLI and the host-bound progress routes.
use crate::{cdp::Client, state::App, tasks::progress::source_key};
use anyhow::{Result, ensure};
use serde::Deserialize;
use serde_json::{Value, json};
use sha2::{Digest, Sha256};
use std::sync::Arc;
use std::{
    collections::{BTreeMap, BTreeSet},
    path::{Path, PathBuf},
    process::Command,
    time::{Duration, Instant, SystemTime},
};
use uuid::Uuid;

pub(crate) fn codex_database(file: &str) -> Option<PathBuf> {
    let (_, codex) = crate::agent_plugin::homes().ok()?;
    let config = crate::agent_plugin::config(&codex).ok()?;
    let home = config
        .get("sqlite_home")
        .and_then(toml::Value::as_str)
        .filter(|path| !path.is_empty())
        .map(|path| codex.join(path))
        .or_else(|| {
            std::env::var_os("CODEX_SQLITE_HOME")
                .filter(|path| !path.is_empty())
                .map(PathBuf::from)
        })
        .unwrap_or(codex);
    home.is_absolute().then(|| home.join(file))
}

fn database() -> Option<PathBuf> {
    codex_database("state_5.sqlite")
}

#[derive(Clone, Deserialize)]
struct Row {
    id: String,
    cwd: Option<String>,
    project_id: Option<String>,
}

pub(crate) fn project_key(cwd: Option<&str>, project_id: Option<&str>) -> Option<String> {
    let mut hash = Sha256::new();
    if let Some(id) = project_id {
        if id.trim().is_empty() || id.chars().any(char::is_control) {
            return None;
        }
        hash.update(b"id\0");
        hash.update(id.as_bytes());
    } else {
        let dir = Path::new(cwd?);
        if !dir.is_absolute() {
            return None;
        }
        let canonical = dir.canonicalize().ok()?;
        if !canonical.is_dir() {
            return None;
        }
        hash.update(canonical.as_os_str().as_encoded_bytes());
    }
    Some(format!("project:{:x}", hash.finalize()))
}

// All interpolated query values are canonical UUIDs. SQLite never loads extensions or a user init file.
pub(crate) fn query(db: &Path, sql: &str, json: bool) -> Option<Vec<u8>> {
    if !db.is_file() {
        return None;
    }
    let mut cmd = Command::new("/usr/bin/sqlite3");
    cmd.args(["-batch", "-init", "/dev/null", "-readonly"]);
    if json {
        cmd.arg("-json");
    }
    let result = cmd.arg(db).arg(sql).output().ok()?;
    result.status.success().then_some(result.stdout)
}

fn rows(db: &Path, ids: &BTreeSet<Uuid>) -> Option<Vec<Row>> {
    let mut result = Vec::new();
    let ids: Vec<_> = ids.iter().collect();
    for batch in ids.chunks(200) {
        let values = batch
            .iter()
            .map(|id| format!("'{id}'"))
            .collect::<Vec<_>>()
            .join(",");
        let sql = format!("SELECT id,cwd,project_id FROM threads WHERE id IN ({values})");
        let bytes = query(db, &sql, true)?;
        if !bytes.is_empty() {
            result.extend(serde_json::from_slice::<Vec<Row>>(&bytes).ok()?);
        }
    }
    Some(result)
}

pub(crate) fn thread_project_key(thread: &str) -> Option<String> {
    let id = Uuid::parse_str(thread).ok()?;
    let row = rows(&database()?, &BTreeSet::from([id]))?.pop()?;
    project_key(row.cwd.as_deref(), row.project_id.as_deref())
}

type Stamp = [Option<(SystemTime, u64)>; 2];
fn stamp(db: &Path) -> Stamp {
    [db.to_owned(), db.with_extension("sqlite-wal")].map(|p| {
        let meta = p.metadata().ok()?;
        Some((meta.modified().ok()?, meta.len()))
    })
}

#[derive(Default)]
pub(crate) struct Index {
    db: Option<PathBuf>,
    // Only keep identifiers for legacy active runs, never titles, turns or unrelated rows.
    sources: BTreeMap<String, Uuid>,
    searched: BTreeSet<String>,
    scanned: Option<Instant>,
    cached: Option<(Uuid, Stamp, BTreeSet<String>, Vec<Row>)>,
}

impl Index {
    pub(crate) fn local() -> Self {
        Self {
            db: database(),
            ..Self::default()
        }
    }

    fn lookup(&mut self, thread: Uuid, legacy: &BTreeSet<String>) -> Vec<Row> {
        let Some(db) = self.db.as_deref() else {
            return vec![];
        };
        let version = stamp(db);
        if version[0].is_none() {
            self.cached = None;
            return vec![];
        }
        self.sources.retain(|key, _| legacy.contains(key));
        let current_source = source_key(&thread.to_string());
        let missing: BTreeSet<_> = legacy
            .iter()
            .filter(|k| !self.sources.contains_key(*k) && **k != current_source)
            .cloned()
            .collect();
        let scan = !missing.is_empty()
            && (!missing.is_subset(&self.searched)
                || self
                    .scanned
                    .is_none_or(|t| t.elapsed() >= Duration::from_secs(60)));
        if scan {
            self.cached = None;
            self.scanned = Some(Instant::now());
            self.searched = missing.clone();
            if let Some(bytes) = query(db, "SELECT id FROM threads", false) {
                for raw in bytes.split(|b| *b == b'\n') {
                    let Ok(id) = Uuid::try_parse_ascii(raw) else {
                        continue;
                    };
                    let key = source_key(&id.to_string());
                    if missing.contains(&key) {
                        self.sources.insert(key, id);
                    }
                }
            }
        }
        if let Some((id, mark, old, values)) = &self.cached
            && *id == thread
            && version == *mark
            && old == legacy
        {
            return values.clone();
        }
        let ids = self.sources.values().copied().chain([thread]).collect();
        let Some(values) = rows(db, &ids) else {
            self.cached = None;
            return vec![];
        };
        self.cached = Some((thread, version, legacy.clone(), values.clone()));
        values
    }
}

struct Binding {
    thread: String,
    instance: String,
    client: Arc<Client>,
    key: String,
    sources: BTreeSet<String>,
}

async fn binding(app: &App, sender: Option<&Arc<Client>>) -> Result<Option<Binding>> {
    let Some(client) = app
        .desktop_client()
        .await
        .filter(|c| !c.is_closed() && sender.is_none_or(|s| Arc::ptr_eq(s, c)))
    else {
        return Ok(None);
    };
    let identity = crate::chat_git::host_read(&client, None, None).await;
    let target = &identity["chatIdentity"];
    let (Some(thread), Some(instance)) =
        (target["threadId"].as_str(), identity["instanceId"].as_str())
    else {
        return Ok(None);
    };
    let Ok(id) = Uuid::parse_str(thread) else {
        return Ok(None);
    };
    if instance.is_empty() || identity["status"] != "ready" || target["hostId"] != "local" {
        return Ok(None);
    }
    let legacy = app.tasks.progress.unbound_sources().await?;
    let index = app.chat_projects.clone();
    let values =
        tokio::task::spawn_blocking(move || index.lock().unwrap().lookup(id, &legacy)).await?;
    let key = if let Some(row) = values.iter().find(|r| r.id == thread) {
        project_key(row.cwd.as_deref(), row.project_id.as_deref())
    } else {
        let metadata = crate::chat_git::host_read(&client, Some(thread), None).await;
        if metadata["status"] != "bound"
            || metadata["hostId"] != "local"
            || metadata["threadId"] != thread
            || metadata["instanceId"] != instance
        {
            return Ok(None);
        }
        project_key(metadata["cwd"].as_str(), metadata["projectId"].as_str())
    };
    let Some(key) = key else { return Ok(None) };
    let sources = values
        .iter()
        .filter(|r| project_key(r.cwd.as_deref(), r.project_id.as_deref()).as_ref() == Some(&key))
        .map(|r| source_key(&r.id))
        .chain([source_key(thread)])
        .collect();
    Ok(Some(Binding {
        thread: thread.into(),
        instance: instance.into(),
        client,
        key,
        sources,
    }))
}

impl Binding {
    async fn current(&self, app: &App) -> bool {
        let result =
            crate::chat_git::host_read(&self.client, Some(&self.thread), Some(&self.instance))
                .await;
        result["status"] == "bound"
            && app
                .desktop_client()
                .await
                .is_some_and(|c| !c.is_closed() && Arc::ptr_eq(&c, &self.client))
    }
}

fn empty() -> Value {
    json!({"scope":null,"revision":0,"runs":[]})
}

pub(crate) async fn progress(
    app: &App,
    sender: Option<&Arc<Client>>,
    command: Option<Value>,
) -> Result<Value> {
    let bound = binding(app, sender).await?;
    let Some(bound) = bound else {
        ensure!(command.is_none(), "无法确认当前聊天的项目");
        return Ok(empty());
    };
    let mut state = if let Some(mut input) = command {
        let scope = input.as_object_mut().and_then(|o| o.remove("scope"));
        ensure!(
            scope.as_ref().and_then(Value::as_str) == Some(&bound.key) && bound.current(app).await,
            "当前项目已切换，请刷新后重试"
        );
        app.tasks
            .progress
            .project_command(&bound.key, &bound.sources, input)
            .await?
    } else {
        app.tasks
            .progress
            .project_state(&bound.key, &bound.sources)
            .await?
    };
    if !bound.current(app).await {
        return Ok(empty());
    }
    state["scope"] = json!(bound.key);
    Ok(state)
}

#[cfg(test)]
pub(crate) mod tests {
    use super::*;
    use futures_util::{SinkExt, StreamExt};
    use tokio::net::TcpListener;
    use tokio_tungstenite::{accept_async, tungstenite::Message};

    // Mock only CDP evaluation, preserving the actual server, owner and progress store checks.
    pub(crate) async fn attach(app: &App, root: &Path, thread: &str) {
        app.chat_projects.lock().unwrap().db = Some(root.join("state_5.sqlite"));
        let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
        let endpoint = format!("ws://{}", listener.local_addr().unwrap());
        let thread = thread.to_owned();
        let cwd = root.to_owned();
        tokio::spawn(async move {
            let (stream, _) = listener.accept().await.unwrap();
            let mut socket = accept_async(stream).await.unwrap();
            while let Some(Ok(Message::Text(raw))) = socket.next().await {
                let req: Value = serde_json::from_str(&raw).unwrap();
                let expr = req["params"]["expression"].as_str().unwrap_or_default();
                let value = if expr.starts_with("(// [INPUT]")
                    && expr.contains("readChatGitMetadata")
                {
                    let args = expr.rsplit_once(")(").unwrap().1.strip_suffix(')').unwrap();
                    let args: Value = serde_json::from_str(&format!("[{args}]")).unwrap();
                    if args[0].is_null() {
                        json!({"status":"ready","instanceId":"fixture","chatIdentity":{"hostId":"local","threadId":thread}})
                    } else if args[0] != thread {
                        json!({"status":"noChat"})
                    } else if args[2].is_null() {
                        json!({"status":"bound","threadId":thread,"hostId":"local","instanceId":"fixture","cwd":cwd})
                    } else {
                        json!({"status":"bound"})
                    }
                } else {
                    json!(true)
                };
                let reply = json!({"id":req["id"],"result":{"result":{"value":value}}});
                if socket
                    .send(Message::Text(reply.to_string().into()))
                    .await
                    .is_err()
                {
                    break;
                }
            }
        });
        app.attach_fixture_client(Client::connect(&endpoint).await.unwrap())
            .await;
    }

    #[test]
    fn metadata_groups_canonical_directories_and_explicit_projects_without_crossing_sources() {
        let temp = tempfile::tempdir().unwrap();
        let root = temp.path();
        let a = root.join("a/repo");
        let b = root.join("b/repo");
        std::fs::create_dir_all(&a).unwrap();
        std::fs::create_dir_all(&b).unwrap();
        let alias = root.join("alias");
        std::os::unix::fs::symlink(&a, &alias).unwrap();
        let ids: Vec<_> = (0..5).map(|_| Uuid::new_v4()).collect();
        let db = root.join("state_5.sqlite");
        let mut sql =
            "CREATE TABLE threads(id TEXT PRIMARY KEY,cwd TEXT,project_id TEXT);".to_owned();
        for ((cwd, project), id) in [
            (&a, "NULL"),
            (&alias, "NULL"),
            (&b, "NULL"),
            (&a, "'same-id'"),
            (&b, "'same-id'"),
        ]
        .into_iter()
        .zip(&ids)
        {
            sql.push_str(&format!(
                "INSERT INTO threads VALUES('{id}','{}',{project});",
                cwd.display()
            ));
        }
        assert!(
            Command::new("/usr/bin/sqlite3")
                .arg(&db)
                .arg(sql)
                .status()
                .unwrap()
                .success()
        );
        let legacy = ids.iter().map(|id| source_key(&id.to_string())).collect();
        let mut index = Index {
            db: Some(db.clone()),
            ..Default::default()
        };
        let values = index.lookup(ids[0], &legacy);
        assert_eq!(values.len(), ids.len());
        let keys: Vec<_> = ids
            .iter()
            .map(|id| {
                let r = values.iter().find(|r| r.id == id.to_string()).unwrap();
                project_key(r.cwd.as_deref(), r.project_id.as_deref()).unwrap()
            })
            .collect();
        assert_eq!(keys[0], keys[1]);
        assert_ne!(keys[0], keys[2]);
        assert_eq!(keys[3], keys[4]);
        assert_ne!(keys[0], keys[3]);
        let scanned = index.scanned;
        index.lookup(ids[0], &legacy);
        assert_eq!(index.scanned, scanned);
        assert!(
            Command::new("/usr/bin/sqlite3")
                .arg(db)
                .arg(format!(
                    "UPDATE threads SET project_id='new-project' WHERE id='{}'",
                    ids[1]
                ))
                .status()
                .unwrap()
                .success()
        );
        let changed = index.lookup(ids[0], &legacy);
        assert_eq!(
            changed
                .iter()
                .find(|r| r.id == ids[1].to_string())
                .unwrap()
                .project_id
                .as_deref(),
            Some("new-project")
        );
        assert_eq!(index.scanned, scanned);
        assert!(project_key(Some("relative"), None).is_none());
        assert!(project_key(None, None).is_none());
    }
}
