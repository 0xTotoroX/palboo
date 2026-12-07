// [INPUT]: Milestones reported by a Codex chat for a stable run and module.
// [OUTPUT]: Source-bound runs, module history and user guidance.
// [POS]: Independent local progress domain, persisted in progress.json.
// [PROTOCOL]: Keep tasks/AGENTS.md in sync when changing the contract.
use super::progress_store::{Run, Store};
use anyhow::{Context, Result, ensure};
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use uuid::Uuid;

fn is_digest(digest: &str) -> bool {
    digest.len() == 64
        && digest
            .bytes()
            .all(|b| b.is_ascii_digit() || (b'a'..=b'f').contains(&b))
}

pub fn source_key(thread: &str) -> String {
    if thread.strip_prefix("sha256:").is_some_and(is_digest) {
        thread.into()
    } else {
        format!("sha256:{:x}", Sha256::digest(thread.as_bytes()))
    }
}

pub fn thread_key(thread_id: &str) -> String {
    let source = source_key(thread_id);
    format!("thread:{}", source.trim_start_matches("sha256:"))
}

fn report_project(key: Option<String>, thread_id: &str) -> Result<String> {
    let fallback = thread_key(thread_id);
    let Some(key) = key else { return Ok(fallback) };
    ensure!(
        key == fallback || key.strip_prefix("project:").is_some_and(is_digest),
        "项目标识无效"
    );
    Ok(key)
}

pub fn belongs_to(stored: &str, thread: &str) -> bool {
    Uuid::parse_str(thread).is_ok() && (stored == thread || stored == source_key(thread))
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize, clap::ValueEnum)]
#[serde(rename_all = "lowercase")]
pub enum Status {
    Running,
    Pending,
    Blocked,
    Waiting,
    Done,
    Deferred,
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub struct Change {
    pub reason: String,
    pub step: String,
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub struct NextStep {
    pub title: String,
    pub deferred: bool,
    pub edited: bool,
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub struct Module {
    pub id: String,
    pub title: String,
    pub status: Status,
    pub owner: String,
    pub step: String,
    pub changes: Vec<Change>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub next: Option<NextStep>,
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Progress {
    pub thread_id: String,
    pub run_id: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub project_key: Option<String>,
    pub modules: Vec<Module>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct Report {
    pub thread_id: String,
    pub run_id: String,
    #[serde(default)]
    pub project_key: Option<String>,
    pub module: String,
    pub goal: String,
    pub title: String,
    pub status: Status,
    pub step: String,
    #[serde(default)]
    pub reason: String,
    #[serde(default)]
    pub owner: String,
    #[serde(default)]
    pub finish: bool,
    #[serde(default)]
    pub next: Option<String>,
}

impl Progress {
    fn summary(&self, last: &Module, finished: bool) -> String {
        let modules = &self.modules;
        let current = if finished {
            last
        } else {
            modules
                .iter()
                .find(|m| m.status == Status::Blocked)
                .or_else(|| modules.iter().find(|m| m.status == Status::Waiting))
                .or_else(|| (last.status == Status::Running).then_some(last))
                .or_else(|| modules.iter().rev().find(|m| m.status == Status::Running))
                .or_else(|| modules.iter().find(|m| m.status == Status::Pending))
                .unwrap_or(last)
        };
        let status = if finished {
            "已完成"
        } else {
            match current.status {
                Status::Running => "进行中",
                Status::Pending => "下一步",
                Status::Blocked => "受阻",
                Status::Waiting => "等待反馈",
                Status::Done => "已交付",
                Status::Deferred => "已暂缓",
            }
        };
        let mut summary = format!("{status} · {}\n{}", current.title, current.step);
        if !finished && let Some(plan) = &current.next {
            let label = if plan.deferred {
                "已暂缓"
            } else {
                "下一步"
            };
            summary.push_str(&format!("\n{label} · {}", plan.title));
        }
        summary
    }
}

impl Report {
    pub(super) fn run_key(&self) -> Result<String> {
        Ok(Uuid::parse_str(&self.run_id)
            .context("长任务编号必须是 UUID")?
            .to_string())
    }
}

pub(super) fn apply(store: &mut Store, report: Report) -> Result<String> {
    let id = report.run_key()?;
    let thread = Uuid::parse_str(&report.thread_id)
        .context("缺少有效的 Codex 聊天身份")?
        .to_string();
    let project_key = report_project(report.project_key, &thread)?;
    for (value, limit) in [
        (&report.goal, 200),
        (&report.module, 100),
        (&report.title, 120),
        (&report.step, 600),
    ] {
        ensure!(
            !value.trim().is_empty() && value.chars().count() <= limit,
            "必填进度字段为空或过长"
        );
    }
    ensure!(
        report.reason.chars().count() <= 600 && report.owner.chars().count() <= 100,
        "转向原因或负责人过长"
    );
    ensure!(!store.removed_runs.contains(&id), "该长任务已由用户移除");
    let run = match store.runs.iter_mut().find(|r| r.progress.run_id == id) {
        Some(run) => {
            ensure!(
                belongs_to(&run.progress.thread_id, &thread),
                "该长任务属于其他聊天"
            );
            if run
                .progress
                .project_key
                .as_deref()
                .is_none_or(|key| key.starts_with("thread:"))
            {
                run.progress.project_key = Some(project_key);
            }
            ensure!(!run.archived, "长任务已归档");
            ensure!(!run.completed || report.finish, "长任务已收尾");
            run
        }
        None => {
            store.runs.push(Run {
                progress: Progress {
                    thread_id: source_key(&thread),
                    run_id: id.clone(),
                    project_key: Some(project_key),
                    modules: vec![],
                },
                goal: report.goal.trim().into(),
                completed: false,
                archived: false,
                goal_bound: true,
                summary: String::new(),
            });
            store.runs.last_mut().unwrap()
        }
    };
    let progress = &mut run.progress;
    let idx = progress.modules.iter().position(|m| m.id == report.module);
    let mut module = Module {
        id: report.module,
        title: report.title.trim().into(),
        status: report.status,
        step: report.step.trim().into(),
        owner: report.owner.trim().into(),
        changes: vec![],
        next: None,
    };
    if let Some(idx) = idx {
        module.next = progress.modules[idx].next.take();
        module.changes = std::mem::take(&mut progress.modules[idx].changes);
    }
    if let Some(next) = report.next.as_deref() {
        ensure!(next.chars().count() <= 200, "下一步过长");
        if !module.next.as_ref().is_some_and(|n| n.edited) {
            module.next = (!next.trim().is_empty()).then(|| NextStep {
                title: next.trim().into(),
                deferred: false,
                edited: false,
            });
        }
    }
    if module.status == Status::Done {
        module.next = None;
    }
    if !report.reason.trim().is_empty() {
        let change = Change {
            reason: report.reason.trim().into(),
            step: module.step.clone(),
        };
        if module.changes.last() != Some(&change) {
            module.changes.push(change);
        }
    }
    let idx = match idx {
        Some(idx) => {
            progress.modules[idx] = module;
            idx
        }
        None => {
            progress.modules.push(module);
            progress.modules.len() - 1
        }
    };
    ensure!(
        !report.finish
            || progress
                .modules
                .iter()
                .all(|m| matches!(m.status, Status::Done | Status::Deferred)),
        "仍有未收尾的模块"
    );
    run.summary = progress.summary(&progress.modules[idx], report.finish);
    run.completed = report.finish;
    run.goal_bound = true;
    Ok(id)
}

pub(super) fn guide(
    store: &mut Store,
    id: &str,
    key: &str,
    title: &str,
    deferred: bool,
) -> Result<()> {
    let title = title.trim();
    ensure!(
        !title.is_empty() && title.chars().count() <= 200,
        "下一步应为 1–200 个字符"
    );
    let run = store
        .runs
        .iter_mut()
        .find(|r| r.progress.run_id == id)
        .context("长任务不存在")?;
    ensure!(!run.archived && !run.completed, "当前长任务无法修改");
    let progress = &mut run.progress;
    let idx = progress
        .modules
        .iter()
        .position(|m| m.id == key)
        .context("模块不存在")?;
    let plan = progress.modules[idx]
        .next
        .as_mut()
        .context("该模块没有后续计划")?;
    *plan = NextStep {
        title: title.into(),
        deferred,
        edited: true,
    };
    run.summary = progress.summary(&progress.modules[idx], false);
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    fn report(thread: Uuid, run: Uuid, step: &str, reason: &str) -> Report {
        serde_json::from_value(json!({
            "threadId":thread.to_string(), "runId":run.to_string(), "module":"readback", "goal":"恢复旧回答",
            "title":"核验正文", "status":"running", "step":step, "reason": reason
        })).unwrap()
    }

    #[test]
    fn repeated_reports_and_two_turns_keep_one_root_across_reload() {
        let thread = Uuid::new_v4();
        let run = Uuid::new_v4();
        let mut store = Store::default();
        let id = apply(&mut store, report(thread, run, "查索引", "")).unwrap();
        apply(&mut store, report(thread, run, "查缓存", "索引不全")).unwrap();
        apply(&mut store, report(thread, run, "取回执", "缓存截断")).unwrap();
        let mut reopened: Store =
            serde_json::from_value(serde_json::to_value(store).unwrap()).unwrap();
        apply(&mut reopened, report(thread, run, "取回执", "缓存截断")).unwrap();
        assert_eq!(reopened.runs.len(), 1);
        assert_eq!(reopened.runs[0].progress.run_id, id);
        assert_eq!(reopened.runs[0].progress.modules[0].changes.len(), 2);
        assert!(reopened.runs[0].summary.contains("取回执"));
        assert!(!reopened.runs[0].summary.contains("索引不全"));
        assert!(apply(&mut reopened, report(Uuid::new_v4(), run, "别的聊天", "")).is_err());
    }

    #[test]
    fn user_guidance_survives_a_repeated_report_and_updates_the_same_summary() {
        let thread = Uuid::new_v4();
        let run = Uuid::new_v4();
        let mut store = Store::default();
        let mut event = report(thread, run, "核对样本", "");
        event.next = Some("全量核验".into());
        let id = apply(&mut store, event).unwrap();
        guide(&mut store, &id, "readback", "先抽查三条", true).unwrap();
        let mut repeated = report(thread, run, "核对样本", "");
        repeated.next = Some("全量核验".into());
        apply(&mut store, repeated).unwrap();
        let root = &store.runs[0];
        assert!(root.summary.contains("已暂缓 · 先抽查三条"));
        assert_eq!(store.runs.len(), 1);
        let mut finished = report(thread, run, "已确认三条", "");
        finished.status = Status::Done;
        finished.finish = true;
        apply(&mut store, finished).unwrap();
        assert!(store.runs[0].progress.modules[0].next.is_none());
    }

    #[test]
    fn finishing_checks_other_modules_and_blocked_summary_takes_priority() {
        let thread = Uuid::new_v4();
        let run = Uuid::new_v4();
        let mut store = Store::default();
        let mut first = report(thread, run, "需要用户提供材料", "");
        first.status = Status::Blocked;
        apply(&mut store, first).unwrap();
        let mut second = report(thread, run, "已核验编号", "");
        second.module = "id-map".into();
        second.status = Status::Done;
        apply(&mut store, second).unwrap();
        assert!(store.runs[0].summary.starts_with("受阻"));
        let mut last = report(thread, run, "正文已找回", "");
        last.status = Status::Done;
        last.finish = true;
        apply(&mut store, last).unwrap();
        assert!(store.runs[0].completed);
        assert!(apply(&mut store, report(thread, run, "较早报告", "")).is_err());
        assert_eq!(store.runs.len(), 1);
    }
}
