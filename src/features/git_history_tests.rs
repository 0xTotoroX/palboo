// [INPUT]: 隔离的旧设置、工作台请求、Git 业务开关与固定窗格的 owner。
// [OUTPUT]: 固定与取消、启动兼容、布局与预设回读、交接失败和只读边界的回归检查。
// [POS]: features 的 Rust 单元测试，使用临时配置目录。
// [PROTOCOL]: 变更时更新此头部，然后检查 AGENTS.md。
use super::{
    tests::{app, open},
    *,
};

async fn toggle(app: &App, enabled: bool) {
    let result = app
        .save_settings(serde_json::from_value(json!({"gitHistoryEnabled":enabled})).unwrap())
        .await
        .unwrap();
    assert_eq!(result["gitHistoryEnabled"], enabled);
    assert!(result.get("presentationError").is_none(), "{result}");
}

#[tokio::test]
async fn git_history_legacy_startup_and_presets_only_use_existing_members() {
    let dir = tempfile::tempdir().unwrap();
    let paths = Paths::new(Some(dir.path().into())).unwrap();
    let legacy =
        json!({"axis":"auto","groups":[{"ids":["outline"],"active":"outline","weight":1.0}]});
    let prefs = json!({"main":{"layouts":{"sidebar":legacy},"layoutPresets":[{"id":"old","name":"old","layout":legacy}]},
        "features":{"outline":{"open":true}}});
    for mode in ["restore", "closed", "open"] {
        std::fs::write(paths.root.join("features.json"), prefs.to_string()).unwrap();
        std::fs::write(
            paths.root.join("panel.json"),
            json!({"startup":{"mode":mode,"location":"inside"}}).to_string(),
        )
        .unwrap();
        let app = App::new(paths.clone(), Default::default(), None, false);
        app.restore_unregistered_main_features().await.unwrap();
        toggle(&app, false).await;
        toggle(&app, true).await;
        let state = Features::load(&paths);
        assert!(!state.entries.contains_key(GIT_HISTORY), "{mode}");
        assert!(
            app.feature_request(json!({"op":"reveal","id":GIT_HISTORY}))
                .await
                .is_err()
        );
        assert_eq!(state.snapshot()["layouts"]["sidebar"], legacy);
        assert_eq!(
            state.snapshot()["layoutPresets"][0]["layout"]["visible"],
            json!(["outline"])
        );
    }

    let app = App::new(paths, Default::default(), None, false);
    open(&app, GIT_HISTORY).await;
    let applied = app
        .feature_request(
            json!({"op":"main-preset-apply","id":"old","placement":"sidebar",
        "expectedRevision":0,"expectedLayout":legacy}),
        )
        .await
        .unwrap();
    let current = &applied["layouts"]["sidebar"];
    assert_eq!(current["visible"], json!(["outline"]));
    assert_eq!(current["groups"], legacy["groups"]);
    let saved = app
        .feature_request(
            json!({"op":"main-preset-save","name":"old client","placement":"sidebar",
        "expectedRevision":0,"expectedLayout":current,"layout":legacy}),
        )
        .await
        .unwrap();
    assert_eq!(saved["layoutPresets"][1]["layout"], *current);
}

#[tokio::test]
async fn git_history_pin_round_trips_tabs_splits_toggle_and_unpin() {
    let (_dir, app) = app().await;
    open(&app, "outline").await;
    let owner = open(&app, GIT_HISTORY).await;
    let layout = json!({"axis":"horizontal","groups":[
        {"ids":["outline"],"active":"outline","weight":0.4},
        {"axis":"vertical","weight":0.6,"groups":[
            {"ids":["next",GIT_HISTORY],"active":GIT_HISTORY,"weight":1.0},
            {"ids":["model"],"active":"model","weight":1.0,"collapsed":true}]}],
        "visible":["outline",GIT_HISTORY],"tabPosition":"left"});
    app.feature_request(
        json!({"op":"layout","id":GIT_HISTORY,"owner":owner,"placement":"sidebar",
        "expectedLayout":null,"layout":layout}),
    )
    .await
    .unwrap();
    let saved = app
        .feature_request(
            json!({"op":"main-preset-save","name":"Git","placement":"sidebar",
        "expectedRevision":0,"expectedLayout":layout,"layout":layout}),
        )
        .await
        .unwrap();
    let apply = json!({"op":"main-preset-apply","id":saved["layoutPresets"][0]["id"],"placement":"sidebar",
        "expectedRevision":1,"expectedLayout":layout});
    assert_eq!(
        app.feature_request(apply.clone()).await.unwrap()["layouts"]["sidebar"],
        layout
    );
    assert_eq!(
        Features::load(&app.paths).snapshot()["layoutPresets"],
        saved["layoutPresets"]
    );

    toggle(&app, false).await;
    let disabled = Features::load(&app.paths);
    assert!(!disabled.entries[GIT_HISTORY].pref.open);
    assert_eq!(disabled.entries[GIT_HISTORY].pref.placement, "sidebar");
    assert!(
        app.feature_request(json!({"op":"move","id":GIT_HISTORY,"placement":"sidebar"}))
            .await
            .is_err()
    );
    app.feature_request(json!({"op":"disable-ready","id":GIT_HISTORY,"owner":owner}))
        .await
        .unwrap();
    assert!(app.feature_request(apply.clone()).await.is_err());

    let app = App::new(app.paths.clone(), app.paths.load().unwrap(), None, false);
    toggle(&app, true).await;
    let next_owner = app.features.lock().await.entries[GIT_HISTORY]
        .pending
        .as_ref()
        .unwrap()
        .owner
        .clone();
    app.feature_request(json!({"op":"ready","id":GIT_HISTORY,"owner":next_owner}))
        .await
        .unwrap();
    assert!(
        app.feature_request(json!({"op":"unpin","id":GIT_HISTORY,"owner":owner}))
            .await
            .is_err()
    );
    let focused = app
        .feature_request(json!({"op":"reveal","id":GIT_HISTORY}))
        .await
        .unwrap();
    assert_eq!(focused["activeFeature"], GIT_HISTORY);
    let unpinned = app
        .feature_request(json!({"op":"unpin","id":GIT_HISTORY,"owner":next_owner}))
        .await
        .unwrap();
    let cold = Features::load(&app.paths);
    assert!(!cold.entries.contains_key(GIT_HISTORY));
    assert_eq!(unpinned["layoutPresets"], saved["layoutPresets"]);
    assert_eq!(cold.snapshot()["layoutPresets"], saved["layoutPresets"]);
    assert_eq!(cold.snapshot()["layouts"]["sidebar"], layout);
    assert!(app.feature_request(apply).await.is_err());
    toggle(&app, false).await;
    toggle(&app, true).await;
    assert!(!app.feature_managed(GIT_HISTORY).await);
}

#[tokio::test]
async fn git_history_abandoned_first_pin_and_failed_unpin_preserve_previous_membership() {
    let (_dir, app) = app().await;
    open(&app, "outline").await;
    for (placement, expire) in [("sidebar", false), ("overlay", false), ("sidebar", true)] {
        app.feature_request(json!({"op":"move","id":GIT_HISTORY,"placement":placement}))
            .await
            .unwrap();
        let mut features = app.features.lock().await;
        let pending = features.entries[GIT_HISTORY]
            .pending
            .as_ref()
            .unwrap()
            .owner
            .clone();
        features.save(&app.paths).unwrap(); // 另一项设置在交接期间保存
        assert!(!Features::load(&app.paths).entries.contains_key(GIT_HISTORY));
        if expire {
            features
                .entries
                .get_mut(GIT_HISTORY)
                .unwrap()
                .pending
                .as_mut()
                .unwrap()
                .started = Instant::now() - Duration::from_secs(16);
            drop(features);
            app.supervise_features().await;
        } else {
            drop(features);
            app.feature_request(
                json!({"op":"cancel-move","id":GIT_HISTORY,"owner":pending,"pendingOwner":pending}),
            )
            .await
            .unwrap();
        }
        assert!(!app.feature_managed(GIT_HISTORY).await);
        assert_eq!(app.feature_state().await["activeFeature"], "outline");
        assert!(
            app.feature_request(json!({"op":"ready","id":GIT_HISTORY,"owner":pending}))
                .await
                .is_err()
        );
    }
    let owner = open(&app, GIT_HISTORY).await;
    let path = app.paths.root.join("features.json");
    let original = path.with_extension("original");
    std::fs::rename(&path, &original).unwrap();
    std::fs::create_dir(&path).unwrap();
    let remove = json!({"op":"unpin","id":GIT_HISTORY,"owner":owner});
    let before = app.features.lock().await.snapshot();
    assert!(app.feature_request(remove.clone()).await.is_err());
    assert_eq!(app.features.lock().await.snapshot(), before);
    std::fs::remove_dir(&path).unwrap();
    std::fs::rename(original, path).unwrap();
    app.feature_request(remove).await.unwrap();
    assert!(!Features::load(&app.paths).entries.contains_key(GIT_HISTORY));
}

#[tokio::test]
async fn git_history_queries_use_live_owners_and_bypass_the_write_gate() {
    let (_dir, app) = app().await;
    let owner = open(&app, GIT_HISTORY).await;
    let read = json!({"op":"read","id":GIT_HISTORY,"owner":owner});
    let gate = app.feature_operation.lock().await;
    let projection =
        tokio::time::timeout(Duration::from_secs(2), app.feature_request(read.clone()))
            .await
            .unwrap()
            .unwrap();
    assert_eq!(projection["status"], "unavailable");
    assert!(projection.get("chatIdentity").is_none());
    assert!(projection["appearance"].is_object());
    let mut query = read.clone();
    query["data"] = json!({"hostId":"local","threadId":"chat","limit":10});
    let offline = tokio::time::timeout(Duration::from_secs(2), app.feature_request(query.clone()))
        .await
        .unwrap()
        .unwrap();
    assert_eq!(offline, crate::chat_git::unavailable());
    query["data"]["cwd"] = json!("/untrusted");
    assert_eq!(
        app.feature_request(query).await.unwrap(),
        crate::chat_git::invalid_request()
    );
    drop(gate);
    assert!(
        app.feature_request(
            json!({"op":"action","id":GIT_HISTORY,"owner":owner,"data":{"kind":"generate"}})
        )
        .await
        .is_err()
    );
    // 读请求已通过 owner 检查，停在等待业务开关的位置。取消固定能先完成，
    // 释放后旧 owner 的查询应被拒绝，不能把迟到的业务结果交给已卸载的窗格。
    let hold = app.model.write().await;
    let late = app.feature_request(json!({"op":"read","id":GIT_HISTORY,"owner":owner,
        "data":{"hostId":"local","threadId":"chat","limit":1}}));
    tokio::pin!(late);
    assert!(futures_util::poll!(&mut late).is_pending());
    app.feature_request(json!({"op":"unpin","id":GIT_HISTORY,"owner":owner}))
        .await
        .unwrap();
    drop(hold);
    assert!(late.await.is_err());
    assert!(app.feature_request(read).await.is_err());
}

#[tokio::test]
async fn git_history_disabled_cold_start_keeps_even_an_open_edge_pin_closed() {
    let dir = tempfile::tempdir().unwrap();
    let paths = Paths::new(Some(dir.path().into())).unwrap();
    std::fs::write(
        paths.root.join("features.json"),
        json!({"main":{},"features":{GIT_HISTORY:{"open":true,"placement":"edge"}}}).to_string(),
    )
    .unwrap();
    let mut config = crate::config::Config::default();
    config.stepwise.git_history_enabled = false;
    let app = App::new(paths, config, None, false);
    assert!(!app.edge_features_active().await);
    let state = app.feature_state().await;
    let entry = &state["features"][0];
    assert_eq!(entry["id"], GIT_HISTORY);
    assert_eq!(entry["placement"], "edge");
    assert_eq!(entry["open"], false);
    app.feature_request(json!({"op":"unpin","id":GIT_HISTORY,"owner":entry["owner"]}))
        .await
        .unwrap();
    assert!(!Features::load(&app.paths).entries.contains_key(GIT_HISTORY));
}
