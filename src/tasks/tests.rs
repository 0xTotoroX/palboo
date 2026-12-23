// [INPUT]: Synthetic local tasks and complete remote snapshots.
// [OUTPUT]: Regression checks for completion, restoration, relocation, catalog edit scope, identity, native links, uploads and durable edits.
// [POS]: Task-domain tests; never access EventKit or user reminders.
// [PROTOCOL]: Update tasks/AGENTS.md when adding behavioral contracts.
use super::*;
fn fields(title: &str) -> Fields {
    Fields {
        title: title.into(),
        ..Fields::default()
    }
}
fn remote(id: &str, title: &str) -> Remote {
    Remote {
        id: id.into(),
        calendar_id: None,
        read_only: false,
        external_id: Some(format!("ext-{id}")),
        marker: None,
        fields: fields(title),
        recurring: false,
    }
}

fn all_lists() -> Bindings {
    Bindings {
        calendar_id: "inbox".into(),
        all_lists: true,
        ..Default::default()
    }
}

#[test]
fn list_cleanup_waits_five_continuous_minutes_and_counts_all_reminders() {
    use std::time::{Duration, Instant};
    let mut store = Store {
        bindings: all_lists(),
        ..Default::default()
    };
    let calendar = |id: &str| Calendar {
        id: id.into(),
        title: id.into(),
        source: "account".into(),
        source_title: "iCloud".into(),
        writable: id != "read-only",
    };
    let mut snapshot = Snapshot {
        calendars: ["list", "inbox", "pending", "read-only"]
            .map(calendar)
            .into(),
        reminders: Vec::new(),
    };
    store.tasks.push(Task {
        id: "new".into(),
        fields: Fields {
            calendar_id: Some("pending".into()),
            ..fields("Not yet uploaded")
        },
        archived: false,
        delete_requested: false,
        remote_missing: false,
        remote: None,
        conflict: None,
    });
    let now = Instant::now();
    let mut clock = cleanup::EmptyLists::default();
    let mut tick = |snapshot: &Snapshot, t| {
        clock
            .observe(&store, snapshot, false, now + Duration::from_secs(t))
            .iter()
            .map(|list| list.id.clone())
            .collect::<Vec<_>>()
    };
    for t in (0..300).step_by(30) {
        assert!(tick(&snapshot, t).is_empty());
    }
    snapshot.reminders.push(in_list("only-item", "list"));
    assert!(tick(&snapshot, 299).is_empty());
    snapshot.reminders[0].fields.completed = true;
    for t in (300..=600).step_by(30) {
        assert!(tick(&snapshot, t).is_empty());
    }
    snapshot.reminders.clear();
    for t in (610..910).step_by(30) {
        assert!(tick(&snapshot, t).is_empty());
    }
    assert!(tick(&snapshot, 909).is_empty());
    assert_eq!(tick(&snapshot, 910), ["list"]);
    assert!(tick(&snapshot, 920).is_empty());
    // A suspended or disconnected process cannot count time it did not observe.
    assert!(tick(&snapshot, 1500).is_empty());
}

fn in_list(id: &str, list: &str) -> Remote {
    Remote {
        calendar_id: Some(list.into()),
        ..remote(id, id)
    }
}

fn reminders(items: &[Remote]) -> Snapshot {
    Snapshot {
        reminders: items.to_vec(),
        ..Default::default()
    }
}

#[test]
fn multi_list_contract_reads_old_store_and_validates_creation_targets() {
    let mut old = serde_json::to_value(Store::default()).unwrap();
    old.as_object_mut().unwrap().remove("appleSectionsFresh");
    old["bindings"] = json!({"calendarId":"inbox"});
    let mut store: Store = serde_json::from_value(old).unwrap();
    assert!(!store.bindings.all_lists && !store.apple_sections_fresh);
    assert!(store.apple_lists.is_empty() && store.apple_sections.is_empty());
    let encoded = serde_json::to_value(&store).unwrap();
    assert!(encoded.get("appleLists").is_none() && encoded.get("appleSections").is_none());
    assert!(encoded["bindings"].get("allLists").is_none());
    assert_eq!(serde_json::to_value(all_lists()).unwrap()["allLists"], true);
    let mut old_remote = serde_json::to_value(remote("old", "old")).unwrap();
    old_remote.as_object_mut().unwrap().remove("readOnly");
    let legacy: Remote = serde_json::from_value(old_remote).unwrap();
    assert!(
        legacy.calendar_id.is_none() && legacy.fields.calendar_id.is_none() && legacy.writable()
    );
    reconcile(&mut store, &reminders(&[legacy]));
    let uuid = store.tasks[0].id.clone();
    let mut reset = in_list("new-id", "inbox");
    reset.external_id = Some("ext-old".into());
    reconcile(&mut store, &reminders(&[reset]));
    assert_eq!(store.tasks.len(), 1);
    assert_eq!(store.tasks[0].id, uuid);
    assert_eq!(
        store.tasks[0]
            .remote
            .as_ref()
            .unwrap()
            .calendar_id
            .as_deref(),
        Some("inbox")
    );

    let lists: Vec<_> = [("inbox", true), ("work", true), ("shared", false)]
        .into_iter()
        .map(|(id, writable)| Calendar {
            id: id.into(),
            title: id.into(),
            source: "account".into(),
            source_title: "iCloud".into(),
            writable,
        })
        .collect();
    let mut desired = fields("new");
    assert_eq!(
        store.bindings.create_target(&desired, &lists).unwrap(),
        "inbox"
    );
    desired.calendar_id = Some("work".into());
    assert!(store.bindings.create_target(&desired, &lists).is_err());
    store.bindings.all_lists = true;
    assert_eq!(
        store.bindings.create_target(&desired, &lists).unwrap(),
        "work"
    );
    for id in ["shared", "gone"] {
        desired.calendar_id = Some(id.into());
        assert!(store.bindings.create_target(&desired, &lists).is_err());
    }
    // Losing access to the default target must not stop reads of other lists.
    let shared_only = &lists[2..];
    assert!(store.bindings.validate_scope(shared_only).is_ok());
    assert!(store.bindings.validate(shared_only).is_err());
    assert!(
        store
            .bindings
            .create_target(&fields("new"), shared_only)
            .is_err()
    );
    store.bindings.all_lists = false;
    assert!(store.bindings.validate_scope(shared_only).is_err());
}

#[test]
fn copies_in_different_lists_have_independent_tasks_and_deletion_records() {
    let mut store = Store {
        bindings: all_lists(),
        ..Default::default()
    };
    let a = in_list("a", "inbox");
    let mut b = in_list("b", "work");
    b.external_id.clone_from(&a.external_id);
    let snapshot = reminders(&[a.clone(), b.clone()]);
    reconcile(&mut store, &snapshot);
    assert_eq!(store.tasks.len(), 2);
    let uuid = store.tasks[1].id.clone();
    store.tasks[1].fields.notes = "pending in work".into();
    store.bindings.all_lists = false;
    reconcile(&mut store, &reminders(std::slice::from_ref(&a)));
    let task = &store.tasks[1];
    assert!(!task.in_scope(&store.bindings) && !task.remote_missing);
    assert_eq!(task.fields.notes, "pending in work");
    store.bindings.all_lists = true;
    store.deleted_reminders.push(ReminderIdentity::from(&a));
    store.tasks.remove(0);
    b.id = "work-id-after-reset".into();
    reconcile(&mut store, &reminders(&[b.clone(), a]));
    assert_eq!(store.tasks.len(), 1);
    let task = &store.tasks[0];
    assert_eq!(task.id, uuid);
    assert!(task.in_scope(&store.bindings) && !task.remote_missing);
    assert_eq!(task.sync_intent().unwrap().expected.unwrap(), b);
}

#[test]
fn move_preserves_uuid_with_item_id_or_marker_but_never_with_external_id_alone() {
    for evidence in ["id", "marker", "external"] {
        let mut store = Store {
            bindings: all_lists(),
            ..Default::default()
        };
        let mut old = in_list("a", "work");
        if evidence == "marker" {
            old.marker = Some("codexbuddy://task/one".into());
        }
        reconcile(&mut store, &reminders(std::slice::from_ref(&old)));
        let uuid = store.tasks[0].id.clone();
        store.tasks[0].fields.notes = "local change".into();
        let mut moved = old.clone();
        moved.calendar_id = Some("inbox".into());
        moved.fields.completed = true;
        if evidence != "id" {
            moved.id = "new-id".into();
        }
        if evidence == "marker" {
            moved.marker = Some("palboo://task/one".into());
        }
        assert!(moved.validate_update(&old, &store.bindings).is_err());
        reconcile(&mut store, &reminders(std::slice::from_ref(&moved)));
        assert_eq!(store.tasks[0].id, uuid);
        if evidence == "external" {
            assert!(store.tasks[0].remote_missing && store.tasks[0].sync_intent().is_none());
            assert_eq!(store.tasks.len(), 2);
        } else {
            assert_eq!(store.tasks.len(), 1);
            let intent = store.tasks[0].sync_intent().unwrap();
            assert_eq!(intent.expected.unwrap(), moved);
            assert!(intent.desired.completed);
            assert_eq!(intent.desired.notes, "local change");
        }
    }
}

#[test]
fn readonly_and_recurring_import_remote_changes_and_reject_pending_and_stale_writes() {
    let mut store = Store {
        bindings: all_lists(),
        ..Default::default()
    };
    let original = in_list("a", "work");
    reconcile(&mut store, &reminders(std::slice::from_ref(&original)));
    store.tasks[0].fields.notes = "pending".into();
    let expected = store.tasks[0].sync_intent().unwrap().expected.unwrap();
    assert!(original.validate_update(&expected, &store.bindings).is_ok());
    for recurring in [false, true] {
        let mut changed = original.clone();
        changed.read_only = !recurring;
        changed.recurring = recurring;
        assert!(changed.validate_update(&expected, &store.bindings).is_err());
        changed.fields.completed = true;
        reconcile(&mut store, &reminders(&[changed]));
        assert!(store.tasks[0].fields.completed);
        assert_eq!(store.tasks[0].fields.notes, "pending");
        assert!(store.tasks[0].sync_intent().is_none());
    }
    let mut changed = original.clone();
    changed.fields.title = "phone edit".into();
    assert!(changed.validate_update(&expected, &store.bindings).is_err());
    changed = original.clone();
    changed.external_id = Some("replacement".into());
    assert!(changed.validate_update(&expected, &store.bindings).is_err());
    changed = original.clone();
    changed.calendar_id = Some("other writable list".into());
    assert!(changed.validate_update(&expected, &store.bindings).is_err());
    store.bindings.all_lists = false;
    assert!(
        original
            .validate_update(&expected, &store.bindings)
            .is_err()
    );
}

#[test]
fn multiple_local_claimants_cannot_write_the_same_apple_item() {
    let mut store = Store {
        bindings: all_lists(),
        ..Default::default()
    };
    let mut a = in_list("a", "inbox");
    let mut b = in_list("b", "work");
    b.marker = Some("palboo://task/imported".into());
    reconcile(&mut store, &reminders(&[a.clone(), b.clone()]));
    for t in &mut store.tasks {
        t.fields.notes = "pending".into();
    }
    a.marker = b.marker;
    reconcile(&mut store, &reminders(&[a]));
    assert_eq!(store.tasks.len(), 2);
    assert!(
        store
            .tasks
            .iter()
            .all(|t| t.remote_missing && t.sync_intent().is_none())
    );
}

#[test]
fn uncertain_creation_survives_duplicate_markers_then_recovers_after_a_move() {
    let mut store = Store {
        bindings: all_lists(),
        ..Default::default()
    };
    let task = Task {
        id: "uuid".into(),
        fields: Fields {
            calendar_id: Some("work".into()),
            ..fields("new")
        },
        archived: false,
        remote: None,
        remote_missing: false,
        conflict: None,
        delete_requested: false,
    };
    store.inflight = task.sync_intent();
    store.tasks.push(task);
    let mut a = in_list("a", "work");
    a.marker = Some("codexbuddy://task/uuid".into());
    let mut b = in_list("b", "shared");
    b.marker = Some("palboo://task/uuid".into());
    b.read_only = true;
    let duplicate = reminders(&[a, b.clone()]);
    recover_inflight(&mut store, &duplicate);
    reconcile(&mut store, &duplicate);
    assert!(store.inflight.is_some() && store.tasks.len() == 1);
    let mut store: Store = serde_json::from_slice(&serde_json::to_vec(&store).unwrap()).unwrap();
    let moved = reminders(std::slice::from_ref(&b));
    recover_inflight(&mut store, &moved);
    reconcile(&mut store, &moved);
    assert!(store.inflight.is_none() && store.tasks.len() == 1);
    assert_eq!(store.tasks[0].id, "uuid");
    assert_eq!(store.tasks[0].remote.as_ref(), Some(&b));
    assert_eq!(store.tasks[0].fields.title, b.fields.title);
    assert!(store.tasks[0].sync_intent().is_none());
}
#[test]
fn merges_independent_fields_and_retains_same_field_conflicts() {
    let base = fields("one");
    let mut local = base.clone();
    local.notes = "local notes".into();
    let mut apple = base.clone();
    apple.completed = true;
    let (merged, conflicts) = merge(&base, &local, &apple);
    assert!(conflicts.is_empty());
    assert!(merged.completed);
    assert_eq!(merged.notes, "local notes");
    local.title = "local".into();
    apple.title = "apple".into();
    let (merged, conflicts) = merge(&base, &local, &apple);
    assert_eq!(merged.title, "local");
    assert_eq!(conflicts, vec!["title"]);
}
#[test]
fn missing_remote_preserves_recovery_and_unique_external_id_rebinds() {
    let mut store = Store::default();
    reconcile(
        &mut store,
        &Snapshot {
            reminders: vec![remote("one", "same")],
            ..Default::default()
        },
    );
    reconcile(&mut store, &Snapshot::default());
    assert!(store.tasks[0].remote_missing);
    assert_eq!(store.tasks[0].fields.title, "same");
    let mut changed = remote("one", "changed");
    changed.id = "new".into();
    reconcile(
        &mut store,
        &Snapshot {
            reminders: vec![changed],
            ..Default::default()
        },
    );
    assert_eq!(store.tasks.len(), 1);
    assert!(!store.tasks[0].remote_missing);
    assert_eq!(store.tasks[0].fields.title, "changed");
    assert_eq!(store.tasks[0].remote.as_ref().unwrap().id, "new");
}
#[test]
fn never_matches_same_titles_or_ambiguous_external_identity() {
    let mut store = Store::default();
    reconcile(
        &mut store,
        &Snapshot {
            reminders: vec![remote("one", "same"), remote("two", "same")],
            ..Default::default()
        },
    );
    assert_eq!(store.tasks.len(), 2);
    let mut duplicate = remote("other", "same");
    duplicate.external_id = Some("ext-one".into());
    reconcile(
        &mut store,
        &Snapshot {
            reminders: vec![remote("one", "same"), duplicate],
            ..Default::default()
        },
    );
    assert!(store.tasks[0].remote_missing);
}
#[test]
fn delete_and_remote_edit_is_a_conflict() {
    let mut store = Store::default();
    reconcile(
        &mut store,
        &Snapshot {
            reminders: vec![remote("one", "old")],
            ..Default::default()
        },
    );
    store.tasks[0].delete_requested = true;
    reconcile(
        &mut store,
        &Snapshot {
            reminders: vec![remote("one", "new")],
            ..Default::default()
        },
    );
    assert!(
        store.tasks[0]
            .conflict
            .as_ref()
            .unwrap()
            .fields
            .contains(&"delete".into())
    );
}
#[tokio::test]
async fn durable_edit_revision_and_module_independence() {
    let dir = tempfile::tempdir().unwrap();
    let paths = Paths::new(Some(dir.path().to_path_buf())).unwrap();
    let service = Service::load(&paths);
    service
        .command(json!({"op":"modules","revision":1,"boardEnabled":true}))
        .await
        .unwrap();
    service
        .command(json!({"op":"create","revision":2,"fields":fields("task")}))
        .await
        .unwrap();
    assert!(
        service
            .command(json!({"op":"create","revision":2,"fields":fields("stale")}))
            .await
            .is_err()
    );
    let restored = Service::load(&paths);
    let state = restored.state().await;
    assert_eq!(state["store"]["tasks"].as_array().unwrap().len(), 1);
    assert_eq!(state["store"]["syncEnabled"], false);
    restored
        .command(json!({"op":"modules","revision":3,"boardEnabled":false}))
        .await
        .unwrap();
    assert_eq!(
        restored.state().await["store"]["tasks"]
            .as_array()
            .unwrap()
            .len(),
        1
    );
}
#[tokio::test]
async fn corrupted_store_is_never_overwritten() {
    let dir = tempfile::tempdir().unwrap();
    let paths = Paths::new(Some(dir.path().to_path_buf())).unwrap();
    std::fs::write(paths.root.join("tasks.json"), b"broken").unwrap();
    let service = Service::load(&paths);
    assert!(
        service
            .command(json!({"op":"modules","revision":1,"boardEnabled":true}))
            .await
            .is_err()
    );
    assert_eq!(
        std::fs::read(paths.root.join("tasks.json")).unwrap(),
        b"broken"
    );
}
#[test]
fn dates_keep_all_day_semantics_and_validate_leap_years() {
    let mut f = fields("task");
    f.due = Some(Due {
        year: 2026,
        month: 2,
        day: 29,
        ..Default::default()
    });
    assert!(f.validate().is_err());
    f.due.as_mut().unwrap().year = 2028;
    assert!(f.validate().is_ok());
    assert_eq!(f.due.unwrap().hour, None);
}

#[test]
fn repeated_remote_changes_do_not_create_false_conflicts() {
    let mut store = Store::default();
    let base = remote("one", "old");
    reconcile(
        &mut store,
        &Snapshot {
            reminders: vec![base.clone()],
            ..Default::default()
        },
    );
    store.tasks[0].fields.title = "local".into();
    let mut changed = base;
    changed.fields.title = "remote".into();
    changed.fields.notes = "first note".into();
    reconcile(
        &mut store,
        &Snapshot {
            reminders: vec![changed.clone()],
            ..Default::default()
        },
    );
    changed.fields.notes = "second note".into();
    reconcile(
        &mut store,
        &Snapshot {
            reminders: vec![changed],
            ..Default::default()
        },
    );
    assert_eq!(store.tasks[0].fields.notes, "second note");
    assert_eq!(
        store.tasks[0].conflict.as_ref().unwrap().fields,
        vec!["title"]
    );
}
#[test]
fn uncertain_create_preserves_remote_edits_and_does_not_import_twice() {
    for scheme in ["palboo", "codexbuddy"] {
        let mut store = Store::default();
        let desired = fields("created title");
        store.tasks.push(Task {
            id: "local-one".into(),
            fields: desired.clone(),
            archived: false,
            delete_requested: false,
            remote: None,
            remote_missing: false,
            conflict: None,
        });
        store.inflight = Some(Intent {
            task_id: "local-one".into(),
            action: "create".into(),
            expected: None,
            desired,
        });
        let mut changed = remote("apple-one", "edited on phone");
        changed.marker = Some(format!("{scheme}://task/local-one"));
        let snapshot = Snapshot {
            reminders: vec![changed],
            ..Default::default()
        };
        recover_inflight(&mut store, &snapshot);
        reconcile(&mut store, &snapshot);
        assert_eq!(store.tasks.len(), 1);
        assert_eq!(store.tasks[0].fields.title, "edited on phone");
        assert!(store.inflight.is_none());
    }
}
#[test]
fn uncertain_create_absence_is_not_retried() {
    let mut store = Store {
        inflight: Some(Intent {
            task_id: "one".into(),
            action: "create".into(),
            expected: None,
            desired: fields("pending"),
        }),
        ..Default::default()
    };
    recover_inflight(&mut store, &Snapshot::default());
    assert!(store.inflight.is_some());
}
#[tokio::test]
async fn stale_disable_does_not_leave_worker_silently_paused() {
    let dir = tempfile::tempdir().unwrap();
    let paths = Paths::new(Some(dir.path().into())).unwrap();
    let service = Service::load(&paths);
    service.inner.lock().await.store.sync_enabled = true;
    service.desired.store(true, Ordering::SeqCst);
    assert!(
        service
            .command(json!({"op":"modules","revision":0,"syncEnabled":false}))
            .await
            .is_err()
    );
    assert!(service.desired.load(Ordering::SeqCst));
    assert!(service.inner.lock().await.store.sync_enabled);
}
#[tokio::test]
async fn resolving_remote_conflict_preserves_uncontested_local_edits() {
    let dir = tempfile::tempdir().unwrap();
    let paths = Paths::new(Some(dir.path().into())).unwrap();
    let service = Service::load(&paths);
    let id = {
        let mut inner = service.inner.lock().await;
        inner.store.board_enabled = true;
        reconcile(
            &mut inner.store,
            &Snapshot {
                reminders: vec![remote("one", "base")],
                ..Default::default()
            },
        );
        inner.store.tasks[0].fields.title = "local".into();
        inner.store.tasks[0].fields.notes = "keep me".into();
        reconcile(
            &mut inner.store,
            &Snapshot {
                reminders: vec![remote("one", "apple")],
                ..Default::default()
            },
        );
        inner.store.tasks[0].id.clone()
    };
    service
        .command(json!({"op":"resolve","revision":1,"id":id,"choice":"remote"}))
        .await
        .unwrap();
    let inner = service.inner.lock().await;
    assert_eq!(inner.store.tasks[0].fields.title, "apple");
    assert_eq!(inner.store.tasks[0].fields.notes, "keep me");
}

#[test]
fn repairing_missing_lists_preserves_valid_bindings_and_recovery_records() {
    let bindings = Bindings {
        calendar_id: "deleted".into(),
        ..Default::default()
    };
    let calendars: Vec<Calendar> = ["new", "doing", "waiting", "other"]
        .into_iter()
        .map(|id| Calendar {
            id: id.into(),
            title: id.into(),
            source: "account".into(),
            source_title: "iCloud".into(),
            writable: true,
        })
        .collect();
    let replacement = Bindings {
        calendar_id: "new".into(),
        ..bindings.clone()
    };
    assert!(bindings.validate_repair(&replacement, &calendars).is_ok());
    let mut unknown_source = calendars.clone();
    unknown_source[0].source.clear();
    assert!(
        bindings
            .validate_repair(&replacement, &unknown_source)
            .is_err()
    );
    assert!(
        replacement
            .validate_repair(
                &Bindings {
                    calendar_id: "other".into(),
                    ..replacement.clone()
                },
                &calendars
            )
            .is_err()
    );
    assert!(
        replacement
            .validate_repair(&replacement, &calendars)
            .is_err()
    );
    let mut store = Store::default();
    let mut surviving = remote("surviving", "retained");
    surviving.fields.column = "waiting".into();
    reconcile(
        &mut store,
        &Snapshot {
            reminders: vec![remote("missing", "recover me"), surviving.clone()],
            ..Default::default()
        },
    );
    store.bindings = replacement;
    reconcile(
        &mut store,
        &Snapshot {
            reminders: vec![surviving],
            calendars,
        },
    );
    assert_eq!(store.tasks.len(), 2);
    assert!(store.tasks[0].remote_missing);
    assert!(store.tasks[0].remote.is_some());
    assert_eq!(store.tasks[0].fields.title, "recover me");
    assert!(!store.tasks[1].remote_missing);
}

#[tokio::test]
async fn resizing_keeps_edit_revision_and_stale_task_baselines_cannot_overwrite() {
    let dir = tempfile::tempdir().unwrap();
    let paths = Paths::new(Some(dir.path().into())).unwrap();
    let service = Service::load(&paths);
    service
        .command(json!({"op":"modules","revision":1,"boardEnabled":true}))
        .await
        .unwrap();
    service
        .command(json!({"op":"create","revision":2,"fields":fields("original")}))
        .await
        .unwrap();
    let task = service.state().await["store"]["tasks"][0].clone();
    service
        .command(json!({"op":"windowSize","size":[900,600]}))
        .await
        .unwrap();
    assert_eq!(service.state().await["store"]["revision"], 3);
    service.command(json!({"op":"update","revision":3,"id":task["id"],"expectedTask":task,"fields":fields("latest")})).await.unwrap();
    assert!(service.command(json!({"op":"update","revision":4,"id":task["id"],"expectedTask":task,"fields":fields("stale draft")})).await.is_err());
    assert_eq!(
        service.state().await["store"]["tasks"][0]["fields"]["title"],
        "latest"
    );
    assert_eq!(
        Service::load(&paths).state().await["store"]["windowSize"],
        json!([900, 600])
    );
}

#[tokio::test]
async fn embedded_view_cannot_authorize_or_change_sync_configuration() {
    let dir = tempfile::tempdir().unwrap();
    let paths = Paths::new(Some(dir.path().into())).unwrap();
    let service = Service::load(&paths);
    for op in [
        "authorize",
        "calendars",
        "createLists",
        "modules",
        "bindings",
        "repairBindings",
        "open",
        "windowSize",
    ] {
        assert!(
            service
                .view_command(json!({"op":op,"revision":1,"syncEnabled":true}))
                .await
                .is_err(),
            "{op}"
        );
    }
    for action in ["createGroup", "deleteGroup", "deleteList", "deleteSection"] {
        let error = service
            .view_command(json!({"op":"editHierarchy", "action":action, "revision":1}))
            .await
            .unwrap_err();
        assert!(error.to_string().contains("此入口仅支持任务操作"));
    }
    let revision = &service.state().await["store"]["revision"];
    for action in [
        "renameGroup",
        "createList",
        "renameList",
        "createSection",
        "renameSection",
    ] {
        let error = service
            .view_command(json!({"op":"editHierarchy", "action":action, "revision":revision}))
            .await
            .unwrap_err();
        assert!(error.to_string().contains("请先完成提醒事项同步"));
    }
    assert!(!service.board_enabled().await);
    assert_eq!(service.state().await["store"]["syncEnabled"], false);
}

#[test]
fn stages_archive_and_legacy_metadata_never_produce_remote_writes() {
    let mut store = Store::default();
    let snapshot = Snapshot {
        reminders: vec![remote("one", "task")],
        ..Default::default()
    };
    reconcile(&mut store, &snapshot);
    let task = &mut store.tasks[0];
    task.fields.column = "doing".into();
    task.fields.priority = 1;
    task.archived = true;
    assert!(task.sync_intent().is_none());
    let mut changed = snapshot.clone();
    changed.reminders[0].fields.priority = 9;
    changed.reminders[0].fields.column = "todo".into();
    changed.reminders[0].fields.completed = true;
    for _ in 0..3 {
        reconcile(&mut store, &changed);
    }
    let task = &mut store.tasks[0];
    assert_eq!(task.fields.column, "doing");
    assert_eq!(task.fields.priority, 1);
    assert!(task.archived && task.fields.completed && task.conflict.is_none());
    assert!(task.sync_intent().is_none());
    task.fields.notes = "local edit".into();
    assert_eq!(task.sync_intent().unwrap().action, "update");
    task.fields.accept_synced(&changed.reminders[0].fields);
    assert_eq!(task.fields.column, "doing");
    assert_eq!(task.fields.priority, 1);
}

#[tokio::test]
async fn legacy_migration_pauses_sync_preserves_identity_and_never_replays_delete() {
    for action in ["create", "update", "delete"] {
        let dir = tempfile::tempdir().unwrap();
        let paths = Paths::new(Some(dir.path().into())).unwrap();
        let mut old = Store {
            schema: 1,
            sync_enabled: true,
            board_enabled: true,
            ..Default::default()
        };
        reconcile(
            &mut old,
            &Snapshot {
                reminders: vec![remote("old", "keep")],
                ..Default::default()
            },
        );
        old.tasks[0].fields.column = "waiting".into();
        old.tasks[0].delete_requested = action == "delete";
        old.bindings.todo = "original-todo".into();
        old.inflight = Some(Intent {
            task_id: old.tasks[0].id.clone(),
            action: action.into(),
            expected: old.tasks[0].remote.clone(),
            desired: old.tasks[0].fields.clone(),
        });
        let bytes = serde_json::to_vec(&old).unwrap();
        std::fs::write(paths.root.join("tasks.json"), &bytes).unwrap();
        let service = Service::load(&paths);
        let inner = service.inner.lock().await;
        assert_eq!(inner.store.schema, 2);
        assert!(!inner.store.sync_enabled && !service.desired.load(Ordering::SeqCst));
        assert_eq!(inner.store.tasks[0].id, old.tasks[0].id);
        assert_eq!(inner.store.tasks[0].remote, old.tasks[0].remote);
        assert_eq!(inner.store.tasks[0].fields.column, "waiting");
        assert!(!inner.store.tasks[0].delete_requested);
        assert_eq!(inner.store.inflight.is_some(), action != "delete");
        assert_eq!(inner.store.tasks[0].archived, action == "delete");
        assert!(inner.store.bindings.calendar_id.is_empty());
        assert_eq!(inner.store.bindings.todo, "original-todo");
        assert_eq!(
            std::fs::read(paths.root.join("tasks-v1.json")).unwrap(),
            bytes
        );
    }
}

#[test]
fn uncertain_update_checks_only_shared_fields_and_preserves_local_stage() {
    let mut store = Store::default();
    let snapshot = Snapshot {
        reminders: vec![remote("one", "task")],
        ..Default::default()
    };
    reconcile(&mut store, &snapshot);
    store.tasks[0].fields.column = "doing".into();
    store.tasks[0].fields.notes = "sent".into();
    store.inflight = store.tasks[0].sync_intent();
    let mut received = snapshot;
    received.reminders[0].fields.notes = "sent".into();
    received.reminders[0].fields.priority = 9;
    recover_inflight(&mut store, &received);
    reconcile(&mut store, &received);
    assert!(store.inflight.is_none());
    assert_eq!(store.tasks[0].fields.column, "doing");
    assert_eq!(store.tasks[0].fields.priority, 0);
    assert!(store.tasks[0].sync_intent().is_none());
}

#[tokio::test]
async fn archive_keeps_remote_identity_and_delete_is_rejected() {
    let dir = tempfile::tempdir().unwrap();
    let paths = Paths::new(Some(dir.path().into())).unwrap();
    let service = Service::load(&paths);
    let id = {
        let mut inner = service.inner.lock().await;
        inner.store.board_enabled = true;
        reconcile(
            &mut inner.store,
            &Snapshot {
                reminders: vec![remote("one", "task")],
                ..Default::default()
            },
        );
        inner.store.tasks[0].id.clone()
    };
    service
        .command(json!({"op":"archive","revision":1,"id":id,"archived":true}))
        .await
        .unwrap();
    assert!(
        service
            .command(json!({"op":"delete","revision":2,"id":id,"confirmBoth":true}))
            .await
            .is_err()
    );
    let inner = service.inner.lock().await;
    assert_eq!(inner.store.tasks.len(), 1);
    assert!(inner.store.tasks[0].archived && !inner.store.tasks[0].fields.completed);
    assert!(inner.store.tasks[0].remote.is_some());
    assert!(inner.store.tasks[0].sync_intent().is_none());
}

#[tokio::test]
async fn local_removal_persists_without_reimporting_or_writing_remote() {
    let dir = tempfile::tempdir().unwrap();
    let paths = Paths::new(Some(dir.path().into())).unwrap();
    let service = Service::load(&paths);
    let mut original = remote("one", "remote task");
    original.marker = Some("palboo://task/old".into());
    let snapshot = Snapshot {
        reminders: vec![original.clone()],
        ..Default::default()
    };
    let task = {
        let mut inner = service.inner.lock().await;
        inner.store.board_enabled = true;
        reconcile(&mut inner.store, &snapshot);
        // A local change awaiting sync must not be written after removal.
        inner.store.tasks[0].fields.notes = "local change".into();
        inner.store.tasks[0].clone()
    };
    assert!(
        service
            .view_command(json!({"op":"remove","revision":0,"id":task.id}))
            .await
            .is_err()
    );
    assert!(
        service
            .view_command(json!({"op":"remove","revision":1,"id":task.id,"expectedTask":null}))
            .await
            .is_err()
    );
    {
        let mut inner = service.inner.lock().await;
        inner.store.inflight = task.sync_intent();
    }
    assert!(
        service
            .view_command(json!({"op":"remove","revision":1,"id":task.id}))
            .await
            .is_err()
    );
    service.inner.lock().await.store.inflight = None;
    service
        .view_command(json!({"op":"remove","revision":1,"id":task.id,"expectedTask":task}))
        .await
        .unwrap();
    let reloaded = Service::load(&paths);
    let mut inner = reloaded.inner.lock().await;
    assert!(inner.store.tasks.is_empty());
    assert!(inner.store.inflight.is_none());
    assert_eq!(inner.store.deleted_reminders.len(), 1);
    reconcile(&mut inner.store, &snapshot);
    let mut changed_id = original.clone();
    changed_id.id = "new-id".into();
    changed_id.fields.title = "Apple edit".into();
    changed_id.marker = None;
    reconcile(
        &mut inner.store,
        &Snapshot {
            reminders: vec![changed_id],
            ..Default::default()
        },
    );
    let mut marker_only = original.clone();
    marker_only.id = "another-id".into();
    marker_only.external_id = None;
    reconcile(
        &mut inner.store,
        &Snapshot {
            reminders: vec![marker_only],
            ..Default::default()
        },
    );
    assert!(inner.store.tasks.is_empty());
    reconcile(
        &mut inner.store,
        &Snapshot {
            reminders: vec![original.clone(), remote("other", "remote task")],
            ..Default::default()
        },
    );
    assert_eq!(
        inner.store.tasks.len(),
        1,
        "a separate same-title reminder still imports"
    );
    assert_eq!(snapshot.reminders[0], original);
}

#[tokio::test]
async fn board_view_modes_persist_without_changing_tasks_or_modules() {
    let dir = tempfile::tempdir().unwrap();
    let paths = Paths::new(Some(dir.path().to_path_buf())).unwrap();
    let mut old = serde_json::to_value(Store::default()).unwrap();
    old.as_object_mut().unwrap().remove("viewMode");
    std::fs::write(
        paths.root.join("tasks.json"),
        serde_json::to_vec(&old).unwrap(),
    )
    .unwrap();
    let service = Service::load(&paths);
    assert_eq!(service.state().await["store"]["viewMode"], "merged");
    for (revision, mode) in [(1, "expanded"), (2, "merged")] {
        service
            .command(json!({"op":"view","viewMode":mode,"revision":revision}))
            .await
            .unwrap();
        let restored = Service::load(&paths).state().await;
        assert_eq!(restored["store"]["viewMode"], mode);
        assert_eq!(restored["store"]["boardEnabled"], false);
        assert_eq!(restored["store"]["syncEnabled"], false);
        assert_eq!(restored["store"]["columns"], old["columns"]);
        assert_eq!(restored["store"]["tasks"], old["tasks"]);
    }
    let saved = std::fs::read(paths.root.join("tasks.json")).unwrap();
    for command in [
        json!({"op":"view","viewMode":"expanded","revision":1}),
        json!({"op":"view","viewMode":"invalid","revision":3}),
        json!({"op":"view","revision":3}),
    ] {
        assert!(service.command(command).await.is_err());
        assert_eq!(std::fs::read(paths.root.join("tasks.json")).unwrap(), saved);
    }
}

#[tokio::test]
async fn list_display_preserves_every_task_group_sync_identity_and_board_layout() {
    let dir = tempfile::tempdir().unwrap();
    let paths = Paths::new(Some(dir.path().into())).unwrap();
    let mut store = Store {
        board_enabled: true,
        view_mode: BoardViewMode::Expanded,
        ..Default::default()
    };
    reconcile(
        &mut store,
        &Snapshot {
            reminders: vec![remote("remote-one", "same"), remote("remote-two", "same")],
            ..Default::default()
        },
    );
    store.tasks[0].fields.column = "doing".into();
    store.tasks[0].fields.notes = "keep notes".into();
    store.tasks[0].fields.priority = 3;
    store.tasks[1].fields.completed = true;
    store.tasks[1].archived = true;
    let mut old = serde_json::to_value(&store).unwrap();
    old.as_object_mut().unwrap().remove("displayMode");
    std::fs::write(
        paths.root.join("tasks.json"),
        serde_json::to_vec(&old).unwrap(),
    )
    .unwrap();
    let service = Service::load(&paths);
    assert_eq!(service.state().await["store"]["displayMode"], "board");
    for (revision, mode) in [(1, "list"), (2, "board"), (3, "list")] {
        service
            .command(json!({"op":"view","displayMode":mode,"revision":revision}))
            .await
            .unwrap();
        let state = Service::load(&paths).state().await;
        assert_eq!(state["store"]["displayMode"], mode);
        for key in [
            "tasks",
            "columns",
            "bindings",
            "inflight",
            "viewMode",
            "boardEnabled",
            "syncEnabled",
            "deletedReminders",
        ] {
            assert_eq!(state["store"][key], old[key], "view must preserve {key}");
        }
    }
    let before = std::fs::read(paths.root.join("tasks.json")).unwrap();
    for command in [
        json!({"op":"view","displayMode":"unknown","revision":4}),
        json!({"op":"view","displayMode":"board","revision":1}),
    ] {
        assert!(service.command(command).await.is_err());
        assert_eq!(
            std::fs::read(paths.root.join("tasks.json")).unwrap(),
            before
        );
    }
}

#[tokio::test]
async fn three_level_outline_validation_subtree_move_and_child_promotion() {
    let dir = tempfile::tempdir().unwrap();
    let paths = Paths::new(Some(dir.path().to_path_buf())).unwrap();
    let service = Service::load(&paths);
    service
        .command(json!({"op":"modules","revision":1,"boardEnabled":true}))
        .await
        .unwrap();

    // Create a parent in "doing".
    let mut parent_fields = fields("Level 2 Parent");
    parent_fields.column = "doing".into();
    let state = service
        .view_command(json!({"op":"create","revision":2,"fields":parent_fields}))
        .await
        .unwrap();
    let parent = state["store"]["tasks"][0].clone();
    let parent_id = parent["id"].as_str().unwrap().to_owned();

    // Child created with default "todo" automatically inherits parent's "doing" column.
    let mut child_fields = fields("Level 3 Child");
    child_fields.parent_id = Some(parent_id.clone());
    let state = service
        .view_command(json!({"op":"create","revision":3,"fields":child_fields}))
        .await
        .unwrap();
    let child = state["store"]["tasks"][1].clone();
    let child_id = child["id"].as_str().unwrap().to_owned();
    assert_eq!(child["fields"]["parentId"], parent_id);
    assert_eq!(child["fields"]["column"], "doing");

    // Cannot create Level 4 under a Level 3 child, nor under a missing parent.
    let mut grandchild = fields("Invalid Level 4");
    grandchild.parent_id = Some(child_id.clone());
    assert!(
        service
            .view_command(json!({"op":"create","revision":4,"fields":grandchild}))
            .await
            .is_err()
    );
    let mut missing = fields("Missing parent");
    missing.parent_id = Some("nonexistent".into());
    assert!(
        service
            .view_command(json!({"op":"create","revision":4,"fields":missing}))
            .await
            .is_err()
    );

    // Create a second root task and verify update validations.
    let state = service
        .view_command(json!({"op":"create","revision":4,"fields":fields("Second Root")}))
        .await
        .unwrap();
    let second = state["store"]["tasks"][2].clone();
    let second_id = second["id"].as_str().unwrap().to_owned();

    // Self-parenting is rejected.
    let mut self_fields = fields("Self");
    self_fields.parent_id = Some(second_id.clone());
    assert!(
        service
            .view_command(json!({"op":"update","revision":5,"id":second_id,"fields":self_fields}))
            .await
            .is_err()
    );

    // Demoting a Level 2 parent that currently has children is rejected.
    let mut demote_parent = parent_fields.clone();
    demote_parent.parent_id = Some(second_id.clone());
    assert!(
        service
            .view_command(json!({"op":"update","revision":5,"id":parent_id,"fields":demote_parent}))
            .await
            .is_err()
    );

    // Moving Level 2 parent to "todo" moves direct children together.
    let mut moved_parent = parent_fields.clone();
    moved_parent.column = "todo".into();
    let state = service
        .view_command(json!({"op":"update","revision":5,"id":parent_id,"fields":moved_parent}))
        .await
        .unwrap();
    assert_eq!(state["store"]["tasks"][0]["fields"]["column"], "todo");
    assert_eq!(state["store"]["tasks"][1]["fields"]["column"], "todo");

    // Archiving a task blocks new children under it, and archiving a parent promotes existing children.
    let state = service
        .view_command(json!({"op":"archive","revision":6,"id":second_id,"archived":true}))
        .await
        .unwrap();
    assert_eq!(state["store"]["tasks"][2]["archived"], true);
    let mut archived_child = fields("Under Archived");
    archived_child.parent_id = Some(second_id.clone());
    assert!(
        service
            .view_command(json!({"op":"create","revision":7,"fields":archived_child}))
            .await
            .is_err()
    );

    // Removing the parent promotes direct children (clears parentId, keeps column).
    let state = service
        .view_command(json!({"op":"remove","revision":7,"id":parent_id}))
        .await
        .unwrap();
    let promoted = state["store"]["tasks"]
        .as_array()
        .unwrap()
        .iter()
        .find(|t| t["id"] == child_id)
        .unwrap();
    assert!(promoted["fields"]["parentId"].is_null());
    assert_eq!(promoted["fields"]["column"], "todo");
}

#[tokio::test]
async fn delete_column_and_collapse_update_outline_state_safely() {
    let dir = tempfile::tempdir().unwrap();
    let paths = Paths::new(Some(dir.path().to_path_buf())).unwrap();
    let service = Service::load(&paths);
    service
        .command(json!({"op":"modules","revision":1,"boardEnabled":true}))
        .await
        .unwrap();

    // Create a custom column, add a task + subtask inside it, and collapse both.
    let state = service
        .view_command(json!({"op":"createColumn","revision":2,"title":"自定义"}))
        .await
        .unwrap();
    let custom_id = state["store"]["columns"]
        .as_array()
        .unwrap()
        .iter()
        .find(|c| c["title"] == "自定义")
        .unwrap()["id"]
        .as_str()
        .unwrap()
        .to_owned();

    let mut parent_fields = fields("Custom Parent");
    parent_fields.column = custom_id.clone();
    let state = service
        .view_command(json!({"op":"create","revision":3,"fields":parent_fields}))
        .await
        .unwrap();
    let parent_id = state["store"]["tasks"][0]["id"]
        .as_str()
        .unwrap()
        .to_owned();

    let mut child_fields = fields("Custom Child");
    child_fields.parent_id = Some(parent_id.clone());
    service
        .view_command(json!({"op":"create","revision":4,"fields":child_fields}))
        .await
        .unwrap();

    // Collapse column & task via view_command.
    let state = service
        .view_command(
            json!({"op":"collapse","revision":5,"target":"column","id":custom_id,"collapsed":true}),
        )
        .await
        .unwrap();
    assert_eq!(state["store"]["collapsedColumns"], json!([custom_id]));
    let state = service
        .view_command(
            json!({"op":"collapse","revision":6,"target":"task","id":parent_id,"collapsed":true}),
        )
        .await
        .unwrap();
    assert_eq!(state["store"]["collapsedTasks"], json!([parent_id]));

    // Collapse rejects "done", invalid targets, and unknown ids.
    for bad in [
        json!({"op":"collapse","revision":7,"target":"column","id":"done","collapsed":true}),
        json!({"op":"collapse","revision":7,"target":"column","id":"missing","collapsed":true}),
        json!({"op":"collapse","revision":7,"target":"task","id":"missing","collapsed":true}),
        json!({"op":"collapse","revision":7,"target":"other","id":parent_id,"collapsed":true}),
    ] {
        assert!(service.view_command(bad).await.is_err());
    }

    // deleteColumn forbids "todo" and "done".
    assert!(
        service
            .view_command(json!({"op":"deleteColumn","revision":7,"id":"todo"}))
            .await
            .is_err()
    );
    assert!(
        service
            .view_command(json!({"op":"deleteColumn","revision":7,"id":"done"}))
            .await
            .is_err()
    );

    // Deleting custom column moves its parent+child tasks to "todo" and cleans collapsedColumns.
    let state = service
        .view_command(json!({"op":"deleteColumn","revision":7,"id":custom_id}))
        .await
        .unwrap();
    assert!(
        !state["store"]["columns"]
            .as_array()
            .unwrap()
            .iter()
            .any(|c| c["id"] == custom_id)
    );
    assert_eq!(state["store"]["collapsedColumns"], json!([]));
    assert_eq!(state["store"]["tasks"][0]["fields"]["column"], "todo");
    assert_eq!(state["store"]["tasks"][1]["fields"]["column"], "todo");
    assert_eq!(state["store"]["tasks"][1]["fields"]["parentId"], parent_id);

    // Deleting "doing" works while "todo" remains, and removing the last active column is forbidden?
    // "todo" itself cannot be deleted, so deleting "doing" leaves "todo" as 1 active column.
    let state = service
        .view_command(json!({"op":"deleteColumn","revision":8,"id":"doing"}))
        .await
        .unwrap();
    assert_eq!(state["store"]["columns"].as_array().unwrap().len(), 2);

    // Uncollapse task.
    let state = service
        .view_command(
            json!({"op":"collapse","revision":9,"target":"task","id":parent_id,"collapsed":false}),
        )
        .await
        .unwrap();
    assert_eq!(state["store"]["collapsedTasks"], json!([]));
}

#[test]
fn reminders_reconcile_preserves_parent_id_and_local_hierarchy() {
    let mut store = Store::default();
    let parent_remote = remote("r-parent", "Parent");
    let child_remote = remote("r-child", "Child");
    reconcile(
        &mut store,
        &Snapshot {
            reminders: vec![parent_remote.clone(), child_remote.clone()],
            ..Default::default()
        },
    );
    let parent_id = store.tasks[0].id.clone();
    store.tasks[0].fields.column = "doing".into();
    store.tasks[1].fields.column = "doing".into();
    store.tasks[1].fields.parent_id = Some(parent_id.clone());

    // Changing only parentId or column must not create a remote sync intent.
    assert!(store.tasks[1].sync_intent().is_none());

    // Remote updates title and completed; reconcile merges without touching parentId or column.
    let mut updated_child = child_remote;
    updated_child.fields.title = "Child updated in Apple".into();
    updated_child.fields.completed = true;
    reconcile(
        &mut store,
        &Snapshot {
            reminders: vec![parent_remote, updated_child.clone()],
            ..Default::default()
        },
    );
    assert_eq!(store.tasks[1].fields.title, "Child updated in Apple");
    assert!(store.tasks[1].fields.completed);
    assert_eq!(store.tasks[1].fields.column, "doing");
    assert_eq!(
        store.tasks[1].fields.parent_id.as_deref(),
        Some(parent_id.as_str())
    );

    // accept_synced also preserves parentId and column.
    store.tasks[1].fields.accept_synced(&fields("Overwritten"));
    assert_eq!(store.tasks[1].fields.title, "Overwritten");
    assert_eq!(store.tasks[1].fields.column, "doing");
    assert_eq!(
        store.tasks[1].fields.parent_id.as_deref(),
        Some(parent_id.as_str())
    );
}

#[tokio::test]
async fn legacy_tasks_file_with_retired_progress_fields_loads_cleanly() {
    let dir = tempfile::tempdir().unwrap();
    let paths = Paths::new(Some(dir.path().into())).unwrap();
    let mut old = Store::default();
    old.sync_enabled = true;
    let mut ordinary = Task {
        id: "ordinary".into(),
        fields: fields("普通任务"),
        archived: false,
        delete_requested: false,
        remote: None,
        remote_missing: false,
        conflict: None,
    };
    ordinary.fields.completed = false;
    old.tasks.push(ordinary.clone());
    let mut legacy = serde_json::to_value(&old).unwrap();
    legacy["progressSyncEnabled"] = true.into();
    legacy["progress"] = json!({"run-1":{"runId":"run-1","threadId":"thread-1","modules":[]}});
    legacy["removedProgress"] = json!(["run-0"]);
    std::fs::write(
        paths.root.join("tasks.json"),
        serde_json::to_vec(&legacy).unwrap(),
    )
    .unwrap();
    let service = Service::load(&paths);
    let state = service.state().await;
    assert!(state["error"].is_null(), "{state}");
    assert_eq!(state["store"]["tasks"].as_array().unwrap().len(), 1);
    assert_eq!(state["store"]["tasks"][0]["id"], "ordinary");
    assert!(state["store"].get("progress").is_none());
    assert!(state["store"].get("progressSyncEnabled").is_none());
}

#[test]
fn restoring_missing_reminder_checks_current_identity_and_falls_back_to_writable_default() {
    let bindings = all_lists();
    let mut store = Store {
        bindings: bindings.clone(),
        ..Default::default()
    };
    let original = in_list("old", "gone");
    reconcile(&mut store, &reminders(std::slice::from_ref(&original)));
    reconcile(&mut store, &Snapshot::default());
    let task = &store.tasks[0];
    assert!(task.remote_missing);
    assert!(task.sync_intent().is_none());
    let calendar = |id: &str, writable| Calendar {
        id: id.into(),
        title: id.into(),
        source: "iCloud".into(),
        source_title: "iCloud".into(),
        writable,
    };
    let mut snapshot = Snapshot {
        calendars: vec![calendar("inbox", true)],
        reminders: vec![],
    };
    assert_eq!(
        task.restore_calendar(&bindings, &snapshot).unwrap(),
        "inbox"
    );
    snapshot.calendars.push(calendar("gone", true));
    assert_eq!(task.restore_calendar(&bindings, &snapshot).unwrap(), "gone");
    snapshot.reminders.push(in_list("old", "inbox"));
    assert!(task.restore_calendar(&bindings, &snapshot).is_err());
    snapshot.reminders.clear();
    snapshot
        .calendars
        .iter_mut()
        .for_each(|list| list.writable = false);
    assert!(task.restore_calendar(&bindings, &snapshot).is_err());
}

#[test]
fn native_parent_projection_keeps_local_links_and_never_writes_fields_or_other_lists() {
    let mut s = Store {
        bindings: all_lists(),
        ..Default::default()
    };
    reconcile(
        &mut s,
        &reminders(&[
            in_list("A", "LIST"),
            in_list("B", "LIST"),
            in_list("C", "LIST"),
            in_list("D", "OTHER"),
        ]),
    );
    let local = |store: &Store, name: &str| {
        store
            .tasks
            .iter()
            .find(|t| t.remote.as_ref().unwrap().id == name)
            .unwrap()
            .id
            .clone()
    };
    let a = local(&s, "A");
    let b = local(&s, "B");
    let c = local(&s, "C");
    let at = |store: &Store, key: &str| store.tasks.iter().position(|t| t.id == key).unwrap();
    let ib = at(&s, &b);
    let ic = at(&s, &c);
    s.tasks[ic].fields.parent_id = Some(a.clone());
    native::project(
        &mut s,
        &json!({"list":{"parents":{"a":"","b":"a","c":""}}}),
        None,
    );
    assert_eq!(s.tasks[ib].fields.parent_id, Some(a.clone()));
    assert_eq!(s.tasks[ic].fields.parent_id, Some(a.clone()));
    assert!(!s.apple_parent_links.contains_key(&c));
    native::project(&mut s, &json!({"list":{"order":["b","a","c"]}}), None);
    assert_eq!(s.tasks[ib].fields.parent_id, Some(a.clone()));
    native::project(
        &mut s,
        &json!({"list":{"parents":{"a":"","b":"d","d":""}}}),
        None,
    );
    assert_eq!(s.tasks[ib].fields.parent_id, Some(a.clone()));
    native::project(&mut s, &json!({"list":{"parents":{"a":"","b":""}}}), None);
    assert!(s.tasks[ib].fields.parent_id.is_none());
    assert_eq!(s.tasks[ic].fields.parent_id, Some(a));
    assert!(
        s.tasks
            .iter()
            .all(|t| t.fields.synced_eq(&t.remote.as_ref().unwrap().fields))
    );
}

#[test]
fn image_size_exception_is_limited_to_the_board_upload() {
    let add = json!({"op":"nativeTasks","action":"addImage","data":"a"});
    assert!(native::image_request("/tasks/command", &add));
    assert!(!native::image_request("/features", &add));
    assert!(!native::image_request(
        "/features",
        &json!({"op":"action","id":"bots","data":add})
    ));
    assert!(native::image_request(
        "/features",
        &json!({"op":"action","id":"board","data":add})
    ));
    assert!(!native::image_request(
        "/tasks/command",
        &json!({"op":"update","data":"a"})
    ));
}

#[tokio::test]
async fn task_tree_moves_complete_restore_and_conflicts() -> Result<()> {
    let dir = tempfile::tempdir()?;
    let paths = Paths::new(Some(dir.path().to_owned()))?;
    let svc = Service::load(&paths);
    let mut state = svc
        .command(json!({"op":"modules","boardEnabled":true,"revision":1}))
        .await?;
    for name in ["root", "prior", "child", "peer"] {
        state = svc
            .view_command(
                json!({"op":"create","fields":fields(name),"revision":state["store"]["revision"]}),
            )
            .await?;
    }
    let ids = state["store"]["tasks"]
        .as_array()
        .unwrap()
        .iter()
        .map(|t| t["id"].clone())
        .collect::<Vec<_>>();
    for i in [1, 2] {
        state = svc
            .view_command(
                json!({"op":"relocate","parentId":ids[0],"expectedTask":state["store"]["tasks"][i],
            "id":ids[i],"revision":state["store"]["revision"]}),
            )
            .await?;
        assert_eq!(state["store"]["tasks"][i]["fields"]["parentId"], ids[0]);
    }
    for (i, p) in [(0, 3), (3, 1), (1, 1)] {
        assert!(
            svc.view_command(
                json!({"op":"relocate","parentId":ids[p],"expectedTask":state["store"]["tasks"][i],
            "id":ids[i],"revision":state["store"]["revision"]})
            )
            .await
            .is_err()
        );
    }
    for (i, done) in [(1, true), (0, true), (0, false)] {
        let task = &state["store"]["tasks"][i];
        let mut values = task["fields"].clone();
        values["completed"] = json!(done);
        state=svc.view_command(json!({"op":"update","id":ids[i],"expectedTask":task,"fields":values,"revision":state["store"]["revision"]})).await?;
        if i == 0 {
            assert_eq!(state["store"]["tasks"][2]["fields"]["completed"], done);
            assert_eq!(state["store"]["tasks"][1]["fields"]["completed"], true);
            assert_eq!(state["store"]["tasks"][2]["fields"]["parentId"], ids[0]);
            assert_eq!(state["store"]["tasks"][3]["fields"]["completed"], false);
            assert_eq!(Service::load(&paths).state().await["store"], state["store"]);
        }
    }
    let cmd = json!({"op":"relocate","id":ids[2],"expectedTask":state["store"]["tasks"][2],"column":"doing","parentId":null,"revision":state["store"]["revision"]});
    state = svc.view_command(cmd.clone()).await?;
    assert!(state["store"]["tasks"][2]["fields"]["parentId"].is_null());
    assert_eq!(state["store"]["tasks"][2]["fields"]["column"], "doing");
    assert!(svc.view_command(cmd).await.is_err());
    Ok(())
}

#[tokio::test]
async fn completion_rejects_unwritable_child_without_partial_writes() -> Result<()> {
    let dir = tempfile::tempdir()?;
    let svc = Service::load(&Paths::new(Some(dir.path().to_owned()))?);
    let mut inner = svc.inner.lock().await;
    let mut store = Store {
        board_enabled: true,
        ..Default::default()
    };
    for name in ["parent", "first", "locked"] {
        let mut value = fields(name);
        if name != "parent" {
            value.parent_id = Some("parent".into());
        }
        let mut t = remote(name, name);
        t.read_only = name == "locked";
        store.tasks.push(Task {
            id: name.into(),
            fields: value,
            remote: Some(t),
            archived: false,
            delete_requested: false,
            remote_missing: false,
            conflict: None,
        });
    }
    svc.save(&mut inner, store)?;
    let before = inner.state();
    drop(inner);
    let mut value = fields("parent");
    value.completed = true;
    let cmd =
        json!({"op":"update","id":"parent","revision":before["store"]["revision"],"fields":value});
    assert!(svc.view_command(cmd).await.is_err());
    assert_eq!(svc.state().await, before);
    Ok(())
}

#[tokio::test]
async fn local_column_and_paused_moves_preserve_apple_sections() -> Result<()> {
    let dir = tempfile::tempdir()?;
    let svc = Service::load(&Paths::new(Some(dir.path().to_owned()))?);
    let mut st = Store {
        board_enabled: true,
        sync_enabled: true,
        bindings: Bindings {
            calendar_id: "L".into(),
            ..Default::default()
        },
        ..Default::default()
    };
    st.apple_lists.push(serde_json::from_value(json!({"id":"L","source":"iCloud","sourceTitle":"iCloud","title":"L","writable":true,"sections":[{"id":"s","title":"work"}]}))?);
    for id in ["parent", "child"] {
        let mut r = remote(id, id);
        r.calendar_id = Some("L".into());
        st.apple_sections.insert(id.into(), "s".into());
        st.tasks.push(Task {
            id: id.into(),
            fields: r.fields.clone(),
            remote: Some(r),
            archived: false,
            delete_requested: false,
            remote_missing: false,
            conflict: None,
        });
    }
    {
        let mut guard = svc.inner.lock().await;
        svc.save(&mut guard, st)?;
    }
    let mut s = svc.state().await;
    let place = |s: &Value, parent: Option<&str>| json!({"op":"relocate","revision":s["store"]["revision"],"id":"child","parentId":parent,"column":"doing","expectedTask":s["store"]["tasks"][1]});
    // A column change in single-list mode must not contact the connector.
    s = svc.command(place(&s, None)).await?;
    assert_eq!(s["store"]["appleSections"]["child"], "s");
    {
        let mut guard = svc.inner.lock().await;
        guard.store.sync_enabled = false;
        guard.store.bindings.all_lists = true;
        s = guard.state();
    }
    s = svc.command(place(&s, Some("parent"))).await?;
    let mut clear = place(&s, None);
    clear["sectionId"] = Value::Null;
    assert!(svc.command(clear).await.is_err());
    let mut promote = place(&s, None);
    promote["sectionId"] = json!("s");
    s = svc.command(promote).await?;
    assert!(s["store"]["tasks"][1]["fields"]["parentId"].is_null());
    assert_eq!(s["store"]["appleSections"]["child"], "s");
    Ok(())
}

#[tokio::test]
async fn undoing_child_restore_reinstates_parent_completion_and_baseline() -> Result<()> {
    let dir = tempfile::tempdir()?;
    let svc = Service::load(&Paths::new(Some(dir.path().to_owned()))?);
    let mut store = Store {
        board_enabled: true,
        ..Default::default()
    };
    for id in ["parent", "child", "prior"] {
        let mut value = fields(id);
        value.completed = true;
        if id != "parent" {
            value.parent_id = Some("parent".into());
        }
        store.tasks.push(Task {
            id: id.into(),
            fields: value,
            remote: None,
            archived: false,
            delete_requested: false,
            remote_missing: false,
            conflict: None,
        });
    }
    store
        .completed_children
        .insert("parent".into(), vec!["child".into()]);
    let mut inner = svc.inner.lock().await;
    svc.save(&mut inner, store)?;
    let before = inner.state();
    drop(inner);
    let mut f = before["store"]["tasks"][1]["fields"].clone();
    f["completed"] = json!(false);
    let changed = svc
        .view_command(json!({"revision":2,"op":"update","id":"child","fields":f}))
        .await?;
    assert_eq!(changed["store"]["tasks"][0]["fields"]["completed"], false);
    f["completed"] = json!(true);
    let restored=svc.view_command(json!({"revision":3,"op":"update","id":"child","fields":f,"expectedTask":changed["store"]["tasks"][1],"recompleteParent":{"id":"parent","children":["child"]}})).await?;
    assert_eq!(restored["store"]["tasks"], before["store"]["tasks"]);
    assert_eq!(
        restored["store"]["completedChildren"],
        before["store"]["completedChildren"]
    );
    Ok(())
}
