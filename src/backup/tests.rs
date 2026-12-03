// [INPUT]: Isolated synthetic profiles, archives and interrupted transactions.
// [OUTPUT]: Backup round-trip, selective preservation, encryption and rollback regression checks.
// [POS]: No host, real credentials, user directories or network services are used.
// [PROTOCOL]: 变更时更新此头部，然后检查 AGENTS.md。
use super::*;
fn profile() -> (tempfile::TempDir, Paths) {
    let dir = tempfile::tempdir().unwrap();
    let paths = Paths::new(Some(dir.path().into())).unwrap();
    paths.save(&Default::default()).unwrap();
    (dir, paths)
}
#[test]
fn progress_backup_preserves_runs_separately_and_redacts_the_source_chat() {
    let (_source, source) = profile();
    let (_target, target) = profile();
    let file = crate::tasks::progress_store::FILE;
    let run = uuid::Uuid::new_v4().to_string();
    let thread = uuid::Uuid::new_v4().to_string();
    let progress = json!({"schema":1,"revision":3,"removedRuns":[],"runs":[
        {"runId":run,"threadId":thread,"goal":"Verify samples","summary":"Running","completed":false,"archived":false,"modules":[]}
    ]});
    std::fs::write(source.root.join(file), progress.to_string()).unwrap();
    assert!(
        !snapshot::capture(&source, false, false)
            .unwrap()
            .sections
            .contains_key("data")
    );
    let archive = snapshot::capture(&source, true, false).unwrap();
    let exported = &archive.sections["data"].files[file];
    assert_eq!(
        exported["runs"][0]["threadId"],
        crate::tasks::progress::source_key(&thread)
    );
    assert!(
        archive.sections["data"].files["tasks.json"]["tasks"]
            .as_array()
            .unwrap()
            .is_empty()
    );
    let files = snapshot::build(&target, &archive, &["data".into()]).unwrap();
    let restored: Value = serde_json::from_slice(&files[file]).unwrap();
    assert_eq!(restored["runs"], exported["runs"]);
    assert!(
        !snapshot::build(&target, &archive, &["tasks".into()])
            .unwrap()
            .contains_key(file)
    );
}

#[test]
fn progress_history_is_removed_on_load_export_restore_and_undo() {
    let (_source, source) = profile();
    let (_target, target) = profile();
    let file = crate::tasks::progress_store::FILE;
    let thread = uuid::Uuid::new_v4().to_string();
    let ids = (0..3)
        .map(|_| uuid::Uuid::new_v4().to_string())
        .collect::<Vec<_>>();
    let runs = ids
        .iter()
        .enumerate()
        .map(|(i, id)| {
            json!({"runId":id, "threadId":thread,
        "goal":format!("goal-{i}"), "summary":format!("summary-{i}"), "modules":[],
        "completed":i==1,"archived":i==2})
        })
        .collect::<Vec<_>>();
    let old = json!({"schema":1,"revision":4,"runs":runs,"removedRuns":[]});
    let origin = source.root.join(file);
    std::fs::write(&origin, old.to_string()).unwrap();
    let mut archive = snapshot::capture(&source, true, false).unwrap();
    let active_only = &archive.sections["data"].files[file];
    assert_eq!(active_only["runs"].as_array().unwrap().len(), 1);
    assert_eq!(active_only["finishedRuns"].as_object().unwrap().len(), 1);
    assert_eq!(active_only["removedRuns"], json!([&ids[2]]));
    assert_eq!(std::fs::read_to_string(&origin).unwrap(), old.to_string());
    // Exercise restore of a previously exported file that still contains historical text.
    archive
        .sections
        .get_mut("data")
        .unwrap()
        .files
        .insert(file.into(), old.clone());
    let restored = snapshot::build(&target, &archive, &["data".into()]).unwrap();
    let restored: Value = serde_json::from_slice(&restored[file]).unwrap();
    assert_eq!(restored["runs"], active_runs(&old, &thread));
    assert_eq!(restored["finishedRuns"].as_object().unwrap().len(), 1);
    assert_eq!(archive.sections["data"].files[file], old);

    // A normal upgrade performs exactly one atomic rewrite; the task store is untouched.
    let ordinary = serde_json::to_vec(&crate::tasks::model::Store::default()).unwrap();
    std::fs::write(source.root.join("tasks.json"), &ordinary).unwrap();
    let _loaded = crate::tasks::Service::load(&source);
    let current = std::fs::read(&origin).unwrap();
    assert!(!String::from_utf8_lossy(&current).contains("goal-1"));
    assert!(!String::from_utf8_lossy(&current).contains("summary-2"));
    assert_eq!(
        serde_json::from_slice::<Value>(&current).unwrap()["revision"],
        5
    );
    let _reloaded = crate::tasks::Service::load(&source);
    assert_eq!(std::fs::read(&origin).unwrap(), current);
    assert_eq!(
        std::fs::read(source.root.join("tasks.json")).unwrap(),
        ordinary
    );
    let mut stale = old;
    for run in stale["runs"].as_array_mut().unwrap() {
        run["completed"] = false.into();
        run["archived"] = false.into();
    }
    archive
        .sections
        .get_mut("data")
        .unwrap()
        .files
        .insert(file.into(), stale);
    let outgoing = snapshot::build(&source, &archive, &["data".into()]).unwrap();
    assert_eq!(
        serde_json::from_slice::<Value>(&outgoing[file]).unwrap()["runs"]
            .as_array()
            .unwrap()
            .len(),
        1
    );
    let mut undo = BTreeMap::from([(file.into(), None)]);
    snapshot::prepare_undo(&source, &mut undo).unwrap();
    let undone: Value = serde_json::from_slice(undo[file].as_ref().unwrap()).unwrap();
    assert_eq!(undone["finishedRuns"].as_object().unwrap().len(), 1);
    assert_eq!(undone["runs"], json!([]));
}

fn active_runs(old: &Value, thread: &str) -> Value {
    let mut active = old["runs"][0].clone();
    active["threadId"] = crate::tasks::progress::source_key(thread).into();
    json!([active])
}

#[test]
fn legacy_progress_backup_preserves_ordinary_completed_tasks_and_isolates_retired_roots() {
    let (_source, source) = profile();
    let (_target, target) = profile();
    let run = uuid::Uuid::new_v4().to_string();
    let child = uuid::Uuid::new_v4().to_string();
    let thread = uuid::Uuid::new_v4().to_string();
    let mut store = serde_json::to_value(crate::tasks::model::Store::default()).unwrap();
    let root = json!({"id":run,"fields":{"title":"closed-goal","notes":"private-notes","completed":false,
        "priority":0,"column":"todo"},"archived":true,"deleteRequested":false,"remoteMissing":false});
    let mut ordinary = root.clone();
    ordinary["id"] = child.clone().into();
    ordinary["fields"]["title"] = "ordinary".into();
    ordinary["fields"]["notes"] = "".into();
    ordinary["fields"]["completed"] = true.into();
    ordinary["fields"]["parentId"] = run.clone().into();
    store["tasks"] = json!([root, ordinary]);
    store["progress"] = json!({&run:{"threadId":thread,"runId":run,"modules":[]}});
    let file = "tasks.json";
    std::fs::write(source.root.join(file), store.to_string()).unwrap();
    let mut archive = snapshot::capture(&source, true, false).unwrap();
    let exported = &archive.sections["data"].files[file];
    assert!(!exported.to_string().contains("closed-goal"));
    assert_eq!(exported["tasks"][0]["id"], child);
    assert!(exported["tasks"][0]["fields"]["parentId"].is_null());
    assert_eq!(exported["tasks"][0]["fields"]["completed"], true);
    assert_eq!(
        exported["isolatedReminders"][0]["marker"],
        format!("palboo://task/{run}")
    );
    assert_eq!(exported["removedProgress"], json!([run]));
    // An old archive may still embed the original root. Filter the reconstructed destination as well.
    let incoming = archive
        .sections
        .get_mut("data")
        .unwrap()
        .files
        .get_mut(file)
        .unwrap();
    incoming["tasks"] = store["tasks"].clone();
    incoming["progress"] = store["progress"].clone();
    incoming["removedProgress"] = json!([]);
    let files = snapshot::build(&target, &archive, &["data".into()]).unwrap();
    let restored: Value = serde_json::from_slice(&files[file]).unwrap();
    assert!(!restored.to_string().contains("private-notes"));
    assert_eq!(restored["tasks"][0]["id"], child);
    assert_eq!(restored["removedProgress"], json!([run]));

    std::fs::write(target.root.join(file), store.to_string()).unwrap();
    let stale = archive
        .sections
        .get_mut("data")
        .unwrap()
        .files
        .get_mut(file)
        .unwrap();
    stale["tasks"][0]["archived"] = false.into();
    let files = snapshot::build(&target, &archive, &["data".into()]).unwrap();
    let restored: Value = serde_json::from_slice(&files[file]).unwrap();
    assert_eq!(restored["tasks"].as_array().unwrap().len(), 1);
    assert_eq!(restored["tasks"][0]["id"], child);
    assert_eq!(restored["removedProgress"], json!([run]));
}

#[test]
fn git_history_backup_round_trips_layout_pin_switch_font_and_edge_tabs() {
    let (_source, source) = profile();
    let (_target, target) = profile();
    let git = crate::features::GIT_HISTORY;
    let layout = json!({"axis":"auto","groups":[{"ids":["outline",git],"active":git,"weight":1.0}],"visible":[git]});
    let preset = json!({"id":"git","name":"Git","scope":"sidebar","layout":layout});
    let tabs = json!({"order":["model",git],"selected":git});
    let mut config = source.load().unwrap();
    config.stepwise.git_history_enabled = false;
    source.save(&config).unwrap();
    let mut surfaces = serde_json::to_value(crate::surfaces::Preferences::default()).unwrap();
    surfaces["edgeTabs"] = tabs.clone();
    for (file, value) in [
        ("surfaces.json", surfaces),
        ("panel.json", json!({"ui":{"fontSizes":{git:16.5}}})),
        (
            "features.json",
            json!({"main":{"layouts":{"sidebar":layout},"layoutPresets":[preset]},
            "features":{git:{"placement":"edge","open":false}}}),
        ),
    ] {
        std::fs::write(source.root.join(file), value.to_string()).unwrap();
    }
    let archive = snapshot::capture(&source, false, false).unwrap();
    let files = snapshot::build(
        &target,
        &archive,
        &[
            "layout".into(),
            "settings".into(),
            "surfaces".into(),
            "appearance".into(),
        ],
    )
    .unwrap();
    let restored = |file: &str| serde_json::from_slice::<Value>(&files[file]).unwrap();
    let features = restored("features.json");
    assert_eq!(features["features"][git]["placement"], "edge");
    assert_eq!(features["main"]["layouts"]["sidebar"], layout);
    assert_eq!(features["main"]["layoutPresets"][0], preset);
    assert_eq!(
        restored("config.json")["stepwise"]["gitHistoryEnabled"],
        false
    );
    assert_eq!(restored("panel.json")["ui"]["fontSizes"][git], 16.5);
    assert_eq!(restored("surfaces.json")["edgeTabs"], tabs);
}
#[test]
fn portable_round_trip_preserves_target_credentials_and_connection() {
    let (_a, a) = profile();
    let (_b, b) = profile();
    let mut config = a.load().unwrap();
    config.stepwise.quick_prompts[0].prompt = "synthetic source instruction".into();
    a.save(&config).unwrap();
    let mut target = b.load().unwrap();
    target.cdp_endpoint = Some("http://127.0.0.1:12345".into());
    target.codex_bin = Some("/synthetic/local/codex".into());
    b.save(&target).unwrap();
    b.save_keys(Some("synthetic-target-secret"), None).unwrap();
    let archive = snapshot::capture(&a, false, false).unwrap();
    let encoded = archive::encode(&archive, "").unwrap();
    assert!(!String::from_utf8_lossy(&encoded).contains("synthetic-target-secret"));
    let decoded = archive::decode(&encoded, "").unwrap();
    let files = snapshot::build(&b, &decoded, &["settings".into()])
        .unwrap()
        .into_iter()
        .map(|(k, v)| (k, Some(v)))
        .collect();
    storage::commit(&b, &files).unwrap();
    let restored = b.load().unwrap();
    assert_eq!(
        restored.stepwise.quick_prompts[0].prompt,
        "synthetic source instruction"
    );
    assert_eq!(restored.cdp_endpoint, target.cdp_endpoint);
    assert_eq!(restored.codex_bin, target.codex_bin);
    assert_eq!(
        b.load_key().unwrap().as_deref(),
        Some("synthetic-target-secret")
    );
}
#[test]
fn all_sections_restore_and_pause_external_work() {
    let (_a, a) = profile();
    let (_b, b) = profile();
    a.save_keys(Some("synthetic-transfer-secret"), None)
        .unwrap();
    let archive = snapshot::capture(&a, true, true).unwrap();
    let selected = archive.sections.keys().cloned().collect::<Vec<_>>();
    let files = snapshot::build(&b, &archive, &selected)
        .unwrap()
        .into_iter()
        .map(|(k, v)| (k, Some(v)))
        .collect();
    storage::commit(&b, &files).unwrap();
    assert_eq!(
        b.load_key().unwrap().as_deref(),
        Some("synthetic-transfer-secret")
    );
    let tasks: Value =
        serde_json::from_slice(&std::fs::read(b.root.join("tasks.json")).unwrap()).unwrap();
    assert_eq!(tasks["syncEnabled"], false);
    assert!(tasks["inflight"].is_null());
    assert!(crate::terminology_import::Store::load(&b.root).is_ok());
}
#[test]
fn task_sections_restore_only_selected_preferences_and_records() {
    let (_source_dir, source) = profile();
    let (_target_dir, target) = profile();
    let make_store = |id: &str| {
        let mut store = serde_json::to_value(crate::tasks::model::Store::default()).unwrap();
        store["tasks"] = json!([{"id":id, "fields":{"title":"保留","column":"todo","notes":"","completed":false,"priority":0,"parentId":null},"archived":false,"remoteMissing":false,"deleteRequested":false}]);
        store["collapsedTasks"] = json!([id]);
        store
    };
    let mut local = make_store("existing");
    local["syncEnabled"] = true.into();
    for source_mode in [None, Some("list"), Some("board")] {
        for has_records in [false, true] {
            let mut incoming = make_store("imported");
            incoming["collapsedColumns"] = json!(["doing"]);
            incoming["boardEnabled"] = true.into();
            if !has_records {
                incoming["tasks"] = json!([]);
                incoming["collapsedTasks"] = json!([]);
            }
            if let Some(mode) = source_mode {
                incoming["displayMode"] = mode.into();
            } else {
                incoming.as_object_mut().unwrap().remove("displayMode");
            }
            std::fs::write(source.root.join("tasks.json"), incoming.to_string()).unwrap();
            let archive = snapshot::capture(&source, true, false).unwrap();
            for field in ["displayMode", "collapsedColumns"] {
                assert!(
                    archive.sections["data"].files["tasks.json"]
                        .get(field)
                        .is_none()
                );
            }
            for local_mode in ["board", "list"] {
                local["displayMode"] = local_mode.into();
                let prior = local.to_string();
                std::fs::write(target.root.join("tasks.json"), &prior).unwrap();
                for sections in [&["tasks"][..], &["data"], &["tasks", "data"]] {
                    let selected = sections.iter().map(|s| s.to_string()).collect::<Vec<_>>();
                    let files = snapshot::build(&target, &archive, &selected).unwrap();
                    let restored: Value = serde_json::from_slice(&files["tasks.json"]).unwrap();
                    let prefs = if sections.contains(&"tasks") {
                        &incoming
                    } else {
                        &local
                    };
                    let records = if sections.contains(&"data") {
                        &incoming
                    } else {
                        &local
                    };
                    // A legacy archive may omit displayMode. The task service reads it as Board.
                    let store: crate::tasks::model::Store =
                        serde_json::from_value(restored.clone()).unwrap();
                    assert_eq!(
                        serde_json::to_value(store.display_mode).unwrap(),
                        prefs["displayMode"].as_str().unwrap_or("board")
                    );
                    for field in ["boardEnabled", "collapsedColumns"] {
                        assert_eq!(restored[field], prefs[field], "{selected:?} {field}");
                    }
                    for field in ["tasks", "collapsedTasks"] {
                        assert_eq!(restored[field], records[field], "{selected:?} {field}");
                    }
                    assert_eq!(restored["syncEnabled"], !sections.contains(&"data"));
                    assert_eq!(
                        std::fs::read(target.root.join("tasks.json")).unwrap(),
                        prior.as_bytes()
                    );
                }
            }
        }
    }
}

#[tokio::test]
async fn apply_consumes_only_the_current_confirmed_preview_once() {
    for first in 0..4 {
        for second in 0..4 {
            let (_dir, paths) = profile();
            let target = targets::Target {
                id: "offline".into(),
                label: "fixture".into(),
                path: paths.root.clone(),
                version: Some(crate::config::VERSION.into()),
                current: false,
            };
            let bytes = br#"{"sidebarWidth":300}"#;
            let name = "reader-preferences.json";
            let files = BTreeMap::from([(name.into(), Some(bytes.to_vec()))]);
            let (preview, summary) = plan(target, files).unwrap();
            let coordinator = Arc::new(Coordinator::default());
            coordinator.inner.lock().await.preview = Some(preview);
            let mut applied = false;
            for action in [first, second] {
                let current_id = action & 1 != 0;
                let confirmed = action & 2 != 0;
                let id = if current_id {
                    summary["previewId"].as_str().unwrap()
                } else {
                    "previous-preview"
                };
                let input = json!({"op":"apply","previewId":id,"confirm":confirmed});
                let accepted = coordinator.request(paths.clone(), input).await;
                let expected = !applied && current_id && confirmed;
                assert_eq!(accepted.is_ok(), expected, "{first},{second}: {accepted:?}");
                applied |= expected;
                let state = coordinator.inner.lock().await;
                assert_eq!(
                    state.preview.as_ref().map(|p| p.id.as_str()),
                    (!applied).then_some(summary["previewId"].as_str().unwrap()),
                    "{first},{second} action={action}"
                );
                assert_eq!(
                    state.last.as_ref().map(|last| &last["previewId"]),
                    applied.then_some(&summary["previewId"])
                );
                assert_eq!(
                    snapshot::read(&paths.root, name).unwrap().as_deref(),
                    applied.then_some(bytes.as_slice())
                );
            }
        }
    }
}

#[test]
fn encryption_rejects_wrong_password_and_tampering() {
    let (_a, a) = profile();
    a.save_keys(Some("synthetic-transfer-secret"), None)
        .unwrap();
    let archive = snapshot::capture(&a, false, true).unwrap();
    assert!(archive::encode(&archive, "").is_err());
    let mut encoded = archive::encode(&archive, "test passphrase for synthetic backup").unwrap();
    assert!(!String::from_utf8_lossy(&encoded).contains("synthetic-transfer-secret"));
    assert!(archive::decode(&encoded, "wrong passphrase").is_err());
    assert!(
        archive::decode(&encoded, "test passphrase for synthetic backup")
            .unwrap()
            .sections
            .contains_key("secrets")
    );
    let last = encoded.len() - 1;
    encoded[last] ^= 1;
    assert!(archive::decode(&encoded, "test passphrase for synthetic backup").is_err());
}
#[test]
fn preview_rejects_concurrent_changes_and_unknown_versions() {
    let (_a, a) = profile();
    let files = BTreeMap::from([("config.json".into(), Some(b"{}".to_vec()))]);
    let target = targets::Target {
        id: "current".into(),
        label: "test".into(),
        path: a.root.clone(),
        version: Some(crate::config::VERSION.into()),
        current: true,
    };
    let (preview, _) = plan(target, files).unwrap();
    let mut config = a.load().unwrap();
    config.model = Some("concurrent".into());
    a.save(&config).unwrap();
    assert!(check(&preview).is_err());
    let mut archive = snapshot::capture(&a, false, false).unwrap();
    archive.version = 99;
    assert!(archive.check().is_err());
}
#[test]
fn transaction_recovers_every_durable_prefix_and_preserves_previous_undo() {
    fn set(path: &std::path::Path, bytes: Option<&[u8]>) {
        if let Some(bytes) = bytes {
            std::fs::write(path, bytes).unwrap();
        } else if path.exists() {
            std::fs::remove_file(path).unwrap();
        }
    }
    for previous in [false, true] {
        let (_dir, paths) = profile();
        let marker = paths.root.join("unrelated.txt");
        std::fs::write(&marker, "local only").unwrap();
        if previous {
            storage::commit(
                &paths,
                &BTreeMap::from([("panel.json".into(), Some(b"{}".to_vec()))]),
            )
            .unwrap();
        }
        let latest = "backups/latest.json";
        let prior_latest = snapshot::read(&paths.root, latest).unwrap();
        let changes = BTreeMap::from([
            ("config.json".into(), Some(b"{}".to_vec())), // replace
            ("features.json".into(), None),               // delete a present, empty file
            (
                "reader-preferences.json".into(),
                Some(br#"{"sidebarWidth":300}"#.to_vec()),
            ), // create
        ]);
        std::fs::write(paths.root.join("features.json"), []).unwrap();
        let before: FileChanges = changes
            .keys()
            .map(|name: &String| (name.clone(), snapshot::read(&paths.root, name).unwrap()))
            .collect();
        storage::commit(&paths, &changes).unwrap();
        let undo = storage::undo_files(&paths).unwrap();
        assert_eq!(undo, before);
        let new_latest = snapshot::read(&paths.root, latest).unwrap().unwrap();
        let mut journal: storage::Recovery = serde_json::from_slice(&new_latest).unwrap();
        // The published recovery point omits the old pointer; the live journal carries it.
        journal.previous_latest = prior_latest.as_deref().map(archive::base64);
        let journal = serde_json::to_vec(&journal).unwrap();
        storage::commit(&paths, &undo).unwrap();
        for (name, original) in &before {
            assert_eq!(&snapshot::read(&paths.root, name).unwrap(), original);
        }
        // Before any file, after each ordered file, and after publishing the new pointer.
        for cut in 0..=changes.len() + 1 {
            for (i, (name, after)) in changes.iter().enumerate() {
                let state = if i < cut { after } else { &before[name] };
                set(&paths.root.join(name), state.as_deref());
            }
            let pointer = if cut > changes.len() {
                Some(new_latest.as_slice())
            } else {
                prior_latest.as_deref()
            };
            set(&paths.root.join(latest), pointer);
            std::fs::write(paths.root.join("backup-transaction.json"), &journal).unwrap();
            for _ in 0..2 {
                recover(&paths).unwrap();
                for (name, original) in &before {
                    assert_eq!(
                        &snapshot::read(&paths.root, name).unwrap(),
                        original,
                        "previous={previous} cut={cut} {name}"
                    );
                }
                assert_eq!(snapshot::read(&paths.root, latest).unwrap(), prior_latest);
                assert!(!paths.root.join("backup-transaction.json").exists());
                assert_eq!(std::fs::read(&marker).unwrap(), b"local only");
            }
        }
    }
}
#[test]
fn rejects_path_traversal_links_and_secret_smuggling() {
    let (_a, a) = profile();
    let (_b, b) = profile();
    assert!(snapshot::check_attachment("terminology-imports/../secrets.json").is_err());
    std::os::unix::fs::symlink(&b.root, a.root.join("terminology-imports")).unwrap();
    assert!(snapshot::read(&a.root, "terminology-imports/secrets.json").is_err());
    let mut archive = snapshot::capture(&b, false, false).unwrap();
    archive
        .sections
        .get_mut("settings")
        .unwrap()
        .files
        .insert("secrets.json".into(), json!({"apiKey":"synthetic"}));
    assert!(archive.check().is_err());
}

#[test]
fn undo_keeps_external_sync_paused_and_refreshes_revision() {
    let (_dir, paths) = profile();
    let mut original = serde_json::to_value(crate::tasks::model::Store::default()).unwrap();
    original["syncEnabled"] = true.into();
    original["revision"] = 1.into();
    let mut current = original.clone();
    current["syncEnabled"] = false.into();
    current["revision"] = 5.into();
    std::fs::write(
        paths.root.join("tasks.json"),
        serde_json::to_vec(&current).unwrap(),
    )
    .unwrap();
    let mut files = BTreeMap::from([(
        "tasks.json".into(),
        Some(serde_json::to_vec(&original).unwrap()),
    )]);
    snapshot::prepare_undo(&paths, &mut files).unwrap();
    let restored: Value = serde_json::from_slice(files["tasks.json"].as_ref().unwrap()).unwrap();
    assert_eq!(restored["syncEnabled"], false);
    assert_eq!(restored["revision"], 6);
    assert!(restored["inflight"].is_null());
}

#[test]
fn old_host_backups_restore_other_settings_and_retain_only_local_history() {
    let (_source_dir, source) = profile();
    let (_target_dir, target) = profile();
    let historic = json!({"enabled":true,"startupUpdate":"automatic","revision":17,
        "executable":"/previous/local/bin","unknown":{"keep":true}});
    let mut installed = target.load().unwrap();
    installed.extra.insert("codexHost".into(), historic.clone());
    target.save(&installed).unwrap();
    for (root, expected_host) in [(&target, Some(&historic)), (&source, None)] {
        let saved = std::fs::read(root.config()).unwrap();
        let mut old = snapshot::capture(root, false, false).unwrap();
        for section in ["machine", "settings"] {
            assert!(
                old.sections[section].files["config.json"]
                    .get("codexHost")
                    .is_none()
            );
        }
        let settings = old
            .sections
            .get_mut("settings")
            .unwrap()
            .files
            .get_mut("config.json")
            .unwrap();
        settings["codexHost"] = json!({"enabled":true,"startupUpdate":"automatic"});
        settings["model"] = json!("archived-model");
        old.sections
            .get_mut("machine")
            .unwrap()
            .files
            .get_mut("config.json")
            .unwrap()["codexHost"] = json!({"executable":"/elsewhere","revision":5});
        let restore = snapshot::build(root, &old, &["settings".into(), "machine".into()]).unwrap();
        let next: Value = serde_json::from_slice(&restore["config.json"]).unwrap();
        assert_eq!(next["model"], "archived-model");
        assert_eq!(next.get("codexHost"), expected_host);
        assert_eq!(std::fs::read(root.config()).unwrap(), saved);
    }
}

#[test]
fn undo_accepts_legacy_missing_option_groups_and_restore_rejects_scalar_groups() {
    let (_dir, paths) = profile();
    let original =
        json!({"provider":"api", "model":"synthetic", "stepwise":{"generationMode":"manual"}});
    let mut files = BTreeMap::from([(
        "config.json".into(),
        Some(serde_json::to_vec(&original).unwrap()),
    )]);
    snapshot::prepare_undo(&paths, &mut files).unwrap();
    let restored: crate::config::Config =
        serde_json::from_slice(files["config.json"].as_ref().unwrap()).unwrap();
    assert_eq!(restored.model.as_deref(), Some("synthetic"));
    for key in ["codexHost", "performance"] {
        let mut archive = snapshot::capture(&paths, false, false).unwrap();
        archive
            .sections
            .get_mut("settings")
            .unwrap()
            .files
            .get_mut("config.json")
            .unwrap()[key] = "invalid scalar".into();
        assert!(snapshot::build(&paths, &archive, &["settings".into()]).is_err());
    }
    let mut archive = snapshot::capture(&paths, true, false).unwrap();
    archive
        .sections
        .get_mut("data")
        .unwrap()
        .files
        .get_mut("terminology-store.json")
        .unwrap()["jobs"] = json!(["invalid job"]);
    assert!(snapshot::build(&paths, &archive, &["data".into()]).is_err());
}

#[test]
fn legacy_preferences_remain_readable_and_future_task_schemas_are_rejected() {
    let (_a, a) = profile();
    let (_b, b) = profile();
    for (file, value) in [
        (
            "features.json",
            json!({"outline":{"placement":"desktop","open":true,"size":[840,620]}}),
        ),
        (
            "model-control.json",
            json!({"enabled":true,"edge":"left","theme":"matte"}),
        ),
        ("panel.json", json!({"ui":{"material":"liquid"}})),
        ("surfaces.json", json!({})),
    ] {
        std::fs::write(a.root.join(file), serde_json::to_vec(&value).unwrap()).unwrap();
    }
    let mut archive = snapshot::capture(&a, true, false).unwrap();
    let selected = vec![
        "layout".into(),
        "models".into(),
        "appearance".into(),
        "surfaces".into(),
    ];
    let files = snapshot::build(&b, &archive, &selected).unwrap();
    let layout: Value = serde_json::from_slice(&files["features.json"]).unwrap();
    assert_eq!(layout["main"]["placement"], "desktop");
    let panel: Value = serde_json::from_slice(&files["panel.json"]).unwrap();
    assert_eq!(panel["ui"]["material"], "frosted");
    let models: Value = serde_json::from_slice(&files["model-control.json"]).unwrap();
    assert_eq!(models["enabled"], true);
    assert!(models.get("edge").is_none());
    archive
        .sections
        .get_mut("data")
        .unwrap()
        .files
        .get_mut("tasks.json")
        .unwrap()["schema"] = 1.into();
    let files = snapshot::build(&b, &archive, &["data".into()]).unwrap();
    let tasks: Value = serde_json::from_slice(&files["tasks.json"]).unwrap();
    assert_eq!(
        tasks["schema"], 1,
        "legacy migration remains with the task service"
    );
    assert_eq!(tasks["syncEnabled"], false);
    archive
        .sections
        .get_mut("data")
        .unwrap()
        .files
        .get_mut("tasks.json")
        .unwrap()["schema"] = 99.into();
    assert!(snapshot::build(&b, &archive, &["data".into()]).is_err());
}
#[test]
fn portable_sections_cannot_restore_machine_grants_or_personal_records() {
    let (_a, a) = profile();
    let (_b, b) = profile();
    for (section, file, field, value) in [
        ("reading", "web-library.json", "vault", json!("/")),
        ("reading", "web-library.json", "folders", json!([])),
        ("tasks", "tasks.json", "tasks", json!([])),
        (
            "terminology",
            "terminology-settings.json",
            "favorites",
            json!(["synthetic"]),
        ),
        ("appearance", "panel.json", "position", json!([1, 2])),
    ] {
        let mut archive = snapshot::capture(&a, false, false).unwrap();
        archive
            .sections
            .get_mut(section)
            .unwrap()
            .files
            .get_mut(file)
            .unwrap()[field] = value;
        assert!(archive.check().is_err(), "{section}/{field}");
        assert!(snapshot::build(&b, &archive, &[section.into()]).is_err());
    }
    let mut archive = snapshot::capture(&a, false, false).unwrap();
    archive
        .sections
        .get_mut("machine")
        .unwrap()
        .files
        .get_mut("web-library.json")
        .unwrap()["vault"] = json!("/");
    assert!(
        snapshot::build(&b, &archive, &["machine".into()]).is_err(),
        "legacy folder grants use the same root restriction"
    );
}
