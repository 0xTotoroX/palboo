// [INPUT]: Current-chat or goal UUIDs, and the local Codex goal database.
// [OUTPUT]: Goal identity and lifecycle status. Objective and conversation text stay in Codex.
// [POS]: Read-only validation shared by progress reporting and the project view.
// [PROTOCOL]: Keep tasks/AGENTS.md in sync.
use crate::chat_project::{codex_database, query};
use anyhow::{Context, Result};
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use std::{collections::BTreeMap, path::PathBuf};
use uuid::Uuid;

#[derive(Clone, Copy, Deserialize, Serialize, PartialEq, Eq)]
#[serde(rename_all = "snake_case")]
pub(super) enum Status {
    Active,
    Paused,
    Blocked,
    UsageLimited,
    BudgetLimited,
    Complete,
}

#[derive(Deserialize)]
pub(super) struct Goal {
    #[serde(deserialize_with = "uuid")]
    pub id: Uuid,
    #[serde(deserialize_with = "uuid")]
    pub thread: Uuid,
    pub status: Status,
}

fn uuid<'de, D: serde::Deserializer<'de>>(value: D) -> std::result::Result<Uuid, D::Error> {
    Uuid::parse_str(&String::deserialize(value)?).map_err(serde::de::Error::custom)
}

pub(super) struct Goals(Option<PathBuf>);

impl Goals {
    pub fn local() -> Self {
        Self(codex_database("goals_1.sqlite"))
    }

    #[cfg(test)]
    pub fn fixture(path: PathBuf) -> Self {
        Self(Some(path))
    }

    pub fn for_thread(&self, thread: Uuid) -> Result<Option<Goal>> {
        let db = self.0.as_ref().context("无法定位 Codex 目标数据库")?;
        if !db.try_exists()? {
            return Ok(None);
        }
        Ok(self.read(&format!("thread_id = '{thread}'"))?.pop())
    }

    pub fn for_runs(&self, runs: impl Iterator<Item = Uuid>) -> Result<BTreeMap<Uuid, Goal>> {
        let ids: Vec<_> = runs.collect();
        let mut result = BTreeMap::new();
        for batch in ids.chunks(200) {
            let matching = batch
                .iter()
                .map(|id| format!("'{id}'"))
                .collect::<Vec<_>>()
                .join(",");
            for goal in self.read(&format!("goal_id IN ({matching})"))? {
                result.insert(goal.id, goal);
            }
        }
        Ok(result)
    }

    fn read(&self, filter: &str) -> Result<Vec<Goal>> {
        let Some(db) = &self.0 else {
            anyhow::bail!("无法定位 Codex 目标数据库");
        };
        let sql = format!(
            "SELECT goal_id AS id, thread_id AS thread, status FROM thread_goals WHERE {filter}"
        );
        let data = query(db, &sql, true).context("无法读取 Codex 目标状态")?;
        if data.is_empty() {
            return Ok(vec![]);
        }
        serde_json::from_slice(&data).context("Codex 目标状态格式无法识别")
    }
}

pub(crate) fn current() -> Result<Value> {
    let thread =
        Uuid::parse_str(&std::env::var("CODEX_THREAD_ID").context("需要在来源 Codex 聊天中运行")?)?;
    Ok(Goals::local().for_thread(thread)?.map_or(
        Value::Null,
        |goal| json!({"runId":goal.id.to_string(),"status":goal.status}),
    ))
}

#[cfg(test)]
pub(crate) fn test_goal(db: &std::path::Path, thread: &str, id: &str, status: &str) {
    use std::process::Command;
    let thread = Uuid::parse_str(thread).unwrap();
    let id = Uuid::parse_str(id).unwrap();
    assert!(matches!(status, "active" | "paused" | "complete"));
    assert!(
        Command::new("/usr/bin/sqlite3")
            .arg(db)
            .arg(format!(
                "CREATE TABLE IF NOT EXISTS thread_goals (thread_id TEXT PRIMARY KEY, goal_id TEXT, status TEXT);\
                 INSERT OR REPLACE INTO thread_goals VALUES ('{thread}','{id}','{status}');"
            ))
            .status()
            .unwrap()
            .success()
    );
}
