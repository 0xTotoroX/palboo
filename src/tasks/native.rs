// [INPUT]: Private bridge requests, EventKit and the native helper App identity.
// [OUTPUT]: Authorized list snapshots and preflight-checked reminder mutations.
// [POS]: All native objects stay inside this helper process; only DTOs cross IPC.
// [PROTOCOL]: Keep tasks/AGENTS.md in sync when changing the contract.
use super::model::*;
use crate::{
    config::{Paths, write_private},
    lifecycle::Runtime,
};
use anyhow::{Context, Result, bail, ensure};
use block2::RcBlock;
use objc2::{MainThreadMarker, rc::autoreleasepool};
use objc2_app_kit::{NSApplication, NSApplicationActivationPolicy};
use objc2_event_kit::{EKAuthorizationStatus, EKCalendar, EKEntityType, EKEventStore, EKReminder};
use objc2_foundation::{NSArray, NSDate, NSError, NSRunLoop, NSString, NSURL};
use serde_json::{Value, json};
use std::{
    sync::mpsc,
    time::{Duration, Instant},
};

fn wait<T>(rx: mpsc::Receiver<T>) -> Result<T> {
    let until = Instant::now() + Duration::from_secs(120);
    loop {
        if let Ok(value) = rx.try_recv() {
            return Ok(value);
        }
        ensure!(Instant::now() < until, "提醒事项请求超时；已保留待确认操作");
        NSRunLoop::currentRunLoop().runUntilDate(&NSDate::dateWithTimeIntervalSinceNow(0.05));
    }
}
fn authorized() -> bool {
    unsafe {
        EKEventStore::authorizationStatusForEntityType(EKEntityType::Reminder)
            == EKAuthorizationStatus::FullAccess
    }
}
fn calendars(store: &EKEventStore) -> Vec<Calendar> {
    unsafe {
        store
            .calendarsForEntityType(EKEntityType::Reminder)
            .iter()
            .map(|c| {
                let source = c.source();
                Calendar {
                    id: c.calendarIdentifier().to_string(),
                    title: c.title().to_string(),
                    source: source
                        .as_ref()
                        .map(|s| s.sourceIdentifier().to_string())
                        .unwrap_or_default(),
                    source_title: source
                        .as_ref()
                        .map(|s| s.title().to_string())
                        .unwrap_or_default(),
                    writable: c.allowsContentModifications(),
                }
            })
            .collect()
    }
}
fn marker(reminder: &EKReminder) -> Option<String> {
    unsafe { reminder.URL() }
        .and_then(|url| url.absoluteString())
        .map(|s| s.to_string())
        .filter(|s| task_marker_id(s).is_some())
}
fn remote(reminder: &EKReminder, bindings: &Bindings) -> Result<Remote> {
    unsafe {
        let calendar = reminder.calendar().context("提醒事项没有列表")?;
        let calendar_id = calendar.calendarIdentifier().to_string();
        ensure!(bindings.includes(&calendar_id), "提醒事项已移到同步范围外");
        let due = reminder.dueDateComponents().map(|d| Due {
            year: d.year() as i32,
            month: d.month() as u32,
            day: d.day() as u32,
            hour: (d.hour() != isize::MAX).then(|| d.hour() as u32),
            minute: (d.minute() != isize::MAX).then(|| d.minute() as u32),
            time_zone: d.timeZone().map(|z| z.name().to_string()),
        });
        Ok(Remote {
            id: reminder.calendarItemIdentifier().to_string(),
            calendar_id: Some(calendar_id),
            read_only: !calendar.allowsContentModifications(),
            external_id: reminder
                .calendarItemExternalIdentifier()
                .map(|s| s.to_string())
                .filter(|s| !s.is_empty()),
            marker: marker(reminder),
            fields: Fields {
                title: reminder.title().to_string(),
                notes: reminder.notes().map(|s| s.to_string()).unwrap_or_default(),
                due,
                priority: reminder.priority() as u32,
                column: "todo".into(),
                completed: reminder.isCompleted(),
                parent_id: None,
                calendar_id: None,
            },
            recurring: reminder.hasRecurrenceRules(),
        })
    }
}
fn snapshot(
    store: &EKEventStore,
    bindings: &Bindings,
    marker_for: Option<&str>,
) -> Result<Snapshot> {
    ensure!(
        authorized(),
        "未获得提醒事项完整访问权限，请在系统设置中允许 Palboo Reminders"
    );
    let initial = calendars(store);
    bindings.validate_scope(&initial)?;
    let selected = if bindings.all_lists {
        None // EventKit includes all available reminder calendars, including read-only.
    } else {
        let calendar =
            unsafe { store.calendarWithIdentifier(&NSString::from_str(&bindings.calendar_id)) }
                .context("列表已不可用")?;
        Some(NSArray::from_retained_slice(&[calendar]))
    };
    let predicate = unsafe { store.predicateForRemindersInCalendars(selected.as_deref()) };
    let (tx, rx) = mpsc::channel();
    let scope = bindings.clone();
    let marker_for = marker_for.map(str::to_owned);
    let callback = RcBlock::new(move |items: *mut NSArray<EKReminder>| {
        let value = unsafe { items.as_ref() }
            .context("读取提醒事项失败，未把失败解释为空列表")
            .and_then(|items| {
                items
                    .iter()
                    .filter(|r| {
                        marker_for
                            .as_ref()
                            .is_none_or(|id| task_marker_matches(marker(r).as_deref(), id))
                    })
                    .map(|r| remote(&r, &scope))
                    .collect::<Result<Vec<_>>>()
            });
        let _ = tx.send(value);
    });
    let fetch = unsafe { store.fetchRemindersMatchingPredicate_completion(&predicate, &callback) };
    let result = wait(rx);
    if result.is_err() {
        unsafe { store.cancelFetchRequest(&fetch) };
    }
    let reminders = result??;
    ensure!(authorized(), "提醒事项权限已变化");
    let calendars = calendars(store);
    let scope = |lists: &[Calendar]| -> std::collections::BTreeMap<String, bool> {
        lists
            .iter()
            .filter(|c| bindings.includes(&c.id))
            .map(|c| (c.id.clone(), c.writable))
            .collect()
    };
    let current = scope(&calendars);
    ensure!(
        current == scope(&initial)
            && reminders
                .iter()
                .all(|r| r.calendar_id.as_ref().and_then(|id| current.get(id))
                    == Some(&!r.read_only)),
        "读取期间提醒事项列表或权限发生变化，请重新同步"
    );
    Ok(Snapshot {
        calendars,
        reminders,
    })
}
fn write(store: &EKEventStore, bindings: &Bindings, intent: Intent) -> Result<Value> {
    ensure!(authorized(), "提醒事项权限已撤销");
    let lists = calendars(store);
    bindings.validate_scope(&lists)?;
    intent.desired.validate()?;
    ensure!(
        matches!(
            (intent.action.as_str(), &intent.expected),
            ("create", None) | ("update", Some(_))
        ),
        "提醒事项写入操作与远端身份不一致"
    );
    // Fetch a fresh object immediately before changing only the editable fields.
    let item = if let Some(expected) = &intent.expected {
        let item = unsafe { store.calendarItemWithIdentifier(&NSString::from_str(&expected.id)) }
            .context("提醒事项标识失效或已移除，请先重新同步")?;
        let item = item
            .downcast::<EKReminder>()
            .map_err(|_| anyhow::anyhow!("目标不是提醒事项"))?;
        ensure!(unsafe { item.refresh() }, "提醒事项已移除，请重新同步");
        let calendar = unsafe { item.calendar() }.context("提醒事项列表已移除")?;
        ensure!(
            unsafe { calendar.refresh() },
            "提醒事项列表已变化，请重新同步"
        );
        remote(&item, bindings)?.validate_update(expected, bindings)?;
        item
    } else {
        let marker = format!("palboo://task/{}", intent.task_id);
        let existing = snapshot(store, bindings, Some(&intent.task_id))?.reminders;
        ensure!(existing.len() <= 1, "创建标记重复，请人工核对");
        if let Some(existing) = existing.first() {
            return Ok(json!({"remote":existing}));
        }
        let target = bindings.create_target(&intent.desired, &lists)?;
        let calendar = unsafe { store.calendarWithIdentifier(&NSString::from_str(target)) }
            .context("目标列表已不可用")?;
        ensure!(
            unsafe { calendar.refresh() && calendar.allowsContentModifications() },
            "目标列表已不可写"
        );
        let reminder = unsafe { EKReminder::reminderWithEventStore(store) };
        let url = NSURL::URLWithString(&NSString::from_str(&marker)).context("创建标记无效")?;
        unsafe {
            reminder.setCalendar(Some(&calendar));
            reminder.setURL(Some(&url));
        }
        reminder
    };
    unsafe {
        let desired = intent.desired;
        let old = intent.expected.as_ref().map(|r| &r.fields);
        if old.is_none_or(|o| o.title != desired.title) {
            item.setTitle(Some(&NSString::from_str(&desired.title)));
        }
        if old.is_none_or(|o| o.notes != desired.notes) {
            item.setNotes(Some(&NSString::from_str(&desired.notes)));
        }
        if old.is_none_or(|o| o.completed != desired.completed) {
            item.setCompleted(desired.completed);
        }
        store
            .saveReminder_commit_error(&item, true)
            .map_err(|e| anyhow::anyhow!("保存失败：{e}"))?;
    }
    Ok(json!({"remote":remote(&item,bindings)?}))
}
fn handle(store: &EKEventStore, request: &Value) -> Result<Value> {
    // No native objects escape a request. Discard any unsaved edits left by a
    // failed commit before reading a snapshot or attempting another write.
    unsafe { store.reset() };
    match request["op"].as_str().unwrap_or("") {
        "status" => Ok(json!({"authorized":authorized()})),
        "authorize" => {
            let (tx, rx) = mpsc::channel();
            let callback =
                RcBlock::new(move |granted: objc2::runtime::Bool, error: *mut NSError| {
                    let result = if granted.as_bool() {
                        Ok(())
                    } else {
                        Err(anyhow::anyhow!(
                            "{}",
                            unsafe { error.as_ref() }
                                .map(|e| e.to_string())
                                .unwrap_or_else(|| "用户未授予提醒事项访问权限".into())
                        ))
                    };
                    let _ = tx.send(result);
                });
            unsafe {
                store.requestFullAccessToRemindersWithCompletion(RcBlock::as_ptr(&callback) as *mut _)
            };
            wait(rx)??;
            Ok(json!({"authorized":authorized(),"calendars":calendars(store)}))
        }
        "calendars" => {
            ensure!(authorized(), "请先授权访问提醒事项");
            Ok(json!({"calendars":calendars(store)}))
        }
        "createLists" => {
            ensure!(authorized(), "请先授权访问提醒事项");
            let source_id = request["source"].as_str().context("请选择账户")?;
            let source = unsafe { store.sourceWithIdentifier(&NSString::from_str(source_id)) }
                .context("账户不存在")?;
            let mut ids = Vec::new();
            for title in ["Palboo"] {
                let existing: Vec<_> = calendars(store)
                    .into_iter()
                    .filter(|c| c.source == source_id && c.title.eq_ignore_ascii_case(title))
                    .collect();
                ensure!(existing.len() <= 1, "同名列表不唯一，请手动选择");
                if let Some(c) = existing.first() {
                    ensure!(c.writable, "同名列表不可写");
                    ids.push(c.id.clone());
                    continue;
                }
                unsafe {
                    let calendar =
                        EKCalendar::calendarForEntityType_eventStore(EKEntityType::Reminder, store);
                    calendar.setTitle(&NSString::from_str(title));
                    calendar.setSource(Some(&source));
                    store
                        .saveCalendar_commit_error(&calendar, true)
                        .map_err(|e| anyhow::anyhow!("创建列表失败：{e}"))?;
                    ids.push(calendar.calendarIdentifier().to_string());
                }
            }
            Ok(json!({"calendars":calendars(store),"bindings":{"calendarId":ids[0]}}))
        }
        "snapshot" => Ok(serde_json::to_value(snapshot(
            store,
            &serde_json::from_value(request["bindings"].clone())?,
            None,
        )?)?),
        "write" => write(
            store,
            &serde_json::from_value(request["bindings"].clone())?,
            serde_json::from_value(request["intent"].clone())?,
        ),
        _ => bail!("不支持的提醒事项操作"),
    }
}

pub fn run(paths: &Paths, lease: &str, runtime_token: &str) -> Result<()> {
    let mtm = MainThreadMarker::new().context("提醒事项辅助进程必须在主线程运行")?;
    let app = NSApplication::sharedApplication(mtm);
    app.setActivationPolicy(NSApplicationActivationPolicy::Accessory);
    let lock = std::fs::OpenOptions::new()
        .create(true)
        .truncate(false)
        .read(true)
        .write(true)
        .open(paths.root.join("reminders.lock"))?;
    fs2::FileExt::try_lock_exclusive(&lock).context("提醒事项辅助进程已在运行")?;
    let store = unsafe { EKEventStore::new() };
    let ready = paths.root.join("reminders-ready.json");
    write_private(
        &ready,
        &serde_json::to_vec(
            &json!({"lease":lease,"pid":std::process::id(),"runtimeToken":runtime_token}),
        )?,
    )?;
    let mut last = Instant::now();
    loop {
        if !Runtime::read(paths).is_ok_and(|r| r.token == runtime_token) {
            break;
        }
        if std::fs::read_to_string(paths.root.join("reminders-lease"))
            .ok()
            .as_deref()
            != Some(lease)
        {
            break;
        }
        let request_path = paths.root.join("reminders-request.json");
        if let Ok(bytes) = std::fs::read(&request_path) {
            std::fs::remove_file(&request_path)?;
            let request: Value = serde_json::from_slice(&bytes)?;
            if request["lease"].as_str() != Some(lease) {
                continue;
            }
            let result = autoreleasepool(|_| handle(&store, &request));
            let response = match result {
                Ok(value) => json!({"id":request["id"],"value":value}),
                Err(error) => json!({"id":request["id"],"error":error.to_string()}),
            };
            write_private(
                &paths.root.join("reminders-response.json"),
                &serde_json::to_vec(&response)?,
            )?;
            last = Instant::now();
        }
        if last.elapsed() > Duration::from_secs(60) {
            break;
        }
        NSRunLoop::currentRunLoop().runUntilDate(&NSDate::dateWithTimeIntervalSinceNow(0.2));
    }
    let _ = std::fs::remove_file(ready);
    Ok(())
}
