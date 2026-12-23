// [INPUT]: Temporary profiles, a fake iCloud Drive and an explicit scheduling clock.
// [OUTPUT]: Privacy, scheduling, collision, failure recovery and scoped restore regressions.
// [POS]: Never accesses the user's Drive, credentials or real application data.
use super::*;
use std::os::unix::fs::{PermissionsExt, symlink};

fn enable(paths: &Paths, enabled: bool, revision: u64) -> Result<Value> {
    configure(
        paths,
        json!({"op":"icloudConfigure","enabled":enabled,"expectedRevision":revision}),
    )
}

#[test]
fn daily_export_is_private_incremental_and_restores_only_included_fields() -> Result<()> {
    let dir = tempfile::tempdir()?;
    let home = dir.path();
    let paths = Paths::new(Some(home.join("dev/target/dev/real")))?;
    let root = home.join(icloud_folder::DRIVE);
    let dest = root.join(icloud_folder::FOLDER);
    assert_eq!(tick(&paths, Some(home), 100)?, Next::Disabled);
    assert!(!root.exists() && !paths.root.join(FILE).exists());
    enable(&paths, true, 0)?;
    assert!(enable(&paths, false, 0).is_err());
    assert!(configure(&paths,json!({"op":"icloudConfigure","enabled":true,"expectedRevision":1,"includeSecrets":true})).is_err());
    let mut config = paths.load()?;
    config.base_url = Some("https://example.test/private-marker".into());
    config
        .extra
        .insert("legacyApiKey".into(), json!("private-marker"));
    config.stepwise.quick_prompts = vec![crate::settings::QuickPrompt {
        label: String::new(),
        prompt: "private-marker".into(),
    }];
    config.stepwise.enabled = false;
    config.stepwise.side_chat_handoff_enabled = false;
    paths.save(&config)?;
    std::fs::write(paths.root.join("secrets.json"), b"private-marker")?;
    fs::write(paths.root.join("web-library.json"), br#"{"enabled":true,"sites":[{"id":"s","name":"private-marker","url":"https://example.test/?token=private-marker"}],"vault":"/private-marker"}"#)?;
    fs::write(
        paths.root.join("panel.json"),
        br#"{"language":"en","unknown":{"token":"private-marker"}}"#,
    )?;
    fs::write(paths.root.join("tasks.json"), br#"{"boardEnabled":true,"columns":[{"title":"private-marker"}],"tasks":[{"title":"private-marker"}]}"#)?;
    let first = 100;
    assert_eq!(tick(&paths, Some(home), first)?, Next::After(RETRY));
    assert!(!root.exists());
    assert_eq!(
        State::load(&paths)?.error.as_deref(),
        Some("folderUnavailable")
    );
    fs::create_dir_all(&root)?;
    fs::create_dir(home.join("elsewhere"))?;
    symlink(home.join("elsewhere"), &dest)?;
    assert_eq!(tick(&paths, Some(home), first)?, Next::After(RETRY));
    assert_eq!(fs::read_dir(home.join("elsewhere"))?.count(), 0);
    fs::remove_file(&dest)?;
    assert_eq!(tick(&paths, Some(home), first)?, Next::After(DAY));
    let state = State::load(&paths)?;
    let file = dest.join(state.filename(&paths, state.last.as_ref().unwrap()));
    let bytes = fs::read(&file)?;
    assert!(!String::from_utf8_lossy(&bytes).contains("private-marker"));
    assert_eq!(fs::metadata(&file)?.permissions().mode() & 0o777, 0o600);
    let archive = archive::decode(&bytes, "")?;
    assert!(
        archive
            .sections
            .keys()
            .all(|id| archive::portable_section(id))
    );
    assert!(archive.attachments.is_empty() && state.error.is_none());
    assert_eq!(
        archive.sections["settings"].files["config.json"]["stepwise"]["enabled"],
        false
    );
    let target = Paths::new(Some(home.join("release")))?;
    let mut local = target.load()?;
    local.stepwise.quick_prompts = config.stepwise.quick_prompts.clone();
    local.stepwise.side_chat_independent_enabled = false;
    local.base_url = Some("https://example.test/local".into());
    target.save(&local)?;
    let sections = archive.sections.keys().cloned().collect::<Vec<_>>();
    let restored = snapshot::build(&target, &archive, &sections)?;
    let preview: Value = serde_json::from_slice(&restored["config.json"])?;
    assert_eq!(preview["stepwise"]["enabled"], false);
    assert_eq!(preview["stepwise"]["sideChatHandoffEnabled"], false);
    assert_eq!(preview["stepwise"]["sideChatIndependentEnabled"], true);
    assert_eq!(preview["baseUrl"], "https://example.test/local");
    assert_eq!(
        preview["stepwise"]["quickPrompts"][0]["prompt"],
        "private-marker"
    );
    assert!(target.load()?.stepwise.enabled);
    assert_eq!(tick(&paths, Some(home), first + DAY)?, Next::OnChange);
    assert_eq!(fs::read_dir(&dest)?.count(), 1);
    config.stepwise.enabled = true;
    paths.save(&config)?;
    assert_eq!(tick(&paths, Some(home), first + 60)?, Next::After(DAY - 60));
    assert_eq!(fs::read_dir(&dest)?.count(), 1);
    assert_eq!(
        tick(&paths, Some(home), first + DAY + 60)?,
        Next::After(DAY)
    );
    assert_eq!(fs::read_dir(&dest)?.count(), 2);
    enable(&target, true, 0)?;
    tick(&target, Some(home), first + DAY + 60)?;
    assert_eq!(fs::read_dir(&dest)?.count(), 3);
    enable(&paths, false, 1)?;
    assert_eq!(
        tick(&paths, Some(home), first + 2 * DAY + 60)?,
        Next::Disabled
    );
    assert_eq!(fs::read(&file)?, bytes);
    Ok(())
}

#[test]
fn interrupted_publication_reuses_only_its_own_identical_file() -> Result<()> {
    let dir = tempfile::tempdir()?;
    let home = dir.path();
    let root = home.join(icloud_folder::DRIVE);
    fs::create_dir_all(&root)?;
    let paths = Paths::new(Some(home.join("profile")))?;
    enable(&paths, true, 0)?;
    tick(&paths, Some(home), 100)?;
    let mut state = State::load(&paths)?;
    let file = root
        .join(icloud_folder::FOLDER)
        .join(state.filename(&paths, state.last.as_ref().unwrap()));
    let bytes = fs::read(&file)?;
    // Simulate a crash between rename and updating the local success record.
    state.pending = state.last.take();
    state.last_success = None;
    state.save(&paths)?;
    fs::write(&file, b"file from another computer")?;
    assert_eq!(tick(&paths, Some(home), 110)?, Next::After(RETRY));
    assert_eq!(fs::read(&file)?, b"file from another computer");
    assert!(State::load(&paths)?.last.is_none());
    fs::write(&file, &bytes)?;
    assert_eq!(tick(&paths, Some(home), 120)?, Next::After(DAY));
    let state = State::load(&paths)?;
    assert!(state.error.is_none() && state.pending.is_none());
    assert_eq!(state.last_success, Some(120));
    assert_eq!(fs::read_dir(file.parent().unwrap())?.count(), 1);
    Ok(())
}

#[test]
fn complete_layout_drops_stale_visible_ids_and_keeps_private_presets() -> Result<()> {
    let prior = json!({"axis":"auto","groups":[{"ids":["outline"],"active":"outline","weight":1.0}],"visible":["outline"]});
    let next = json!({"axis":"auto","groups":[{"ids":["next"],"active":"next","weight":1.0}]});
    let mut target = json!({"main":{"layouts":{"sidebar":prior},"layoutPresets":[{"name":"local"}]},"features":{}});
    let patch = json!({"main":{"layouts":{"sidebar":next}},"features":{}});
    portable::apply("features.json", &mut target, &patch);
    assert_eq!(target["main"]["layouts"]["sidebar"], next);
    assert_eq!(target["main"]["layoutPresets"][0]["name"], "local");
    Ok(())
}
