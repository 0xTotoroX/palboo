// [INPUT] Authenticated settings action, fixed loopback endpoint and official BDK project assets.
// [OUTPUT] Setup state only. One owned BDK child follows this backend's stdin lifetime.
use super::bots;
use crate::config::Paths;
use anyhow::{Context, Result, ensure};
use fs2::FileExt;
use serde::Deserialize;
use serde_json::{Value, json};
use std::{
    fs,
    path::{Path, PathBuf},
    process::Stdio,
    time::Duration,
};
use tokio::{
    process::{Child, Command},
    sync::Mutex,
    time::{sleep, timeout},
};

#[derive(Clone, Copy, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub(crate) enum Action {
    Status,
    Install,
    Login,
    Connect,
}
#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub(crate) struct Request {
    action: Action,
}
static CHILD: Mutex<Option<Child>> = Mutex::const_new(None);

fn project(paths: &Paths) -> PathBuf {
    paths.root.join("grokbot-provider-v1")
}

fn installation(dir: &Path) -> Option<String> {
    let manifest: Value =
        serde_json::from_slice(&fs::read(dir.join("palboo-provider.json")).ok()?).ok()?;
    if manifest["version"] != 1 {
        return None;
    }
    uuid::Uuid::parse_str(manifest["id"].as_str()?)
        .ok()
        .map(|id| id.to_string())
}

async fn probe(base: &str, cache: &Path) -> Option<(Value, Option<String>)> {
    let result = match bots::fetch_from(base, true).await {
        Ok(catalog) => catalog,
        Err(error) => {
            // Only ECONNREFUSED means nobody is listening. A stalled or unknown listener owns its port.
            if error.chain().any(|cause| {
                cause
                    .downcast_ref::<std::io::Error>()
                    .is_some_and(|io| io.kind() == std::io::ErrorKind::ConnectionRefused)
            }) {
                return None;
            }
            return Some((json!({"state":"portConflict"}), None));
        }
    };
    let current = bots::active_account(cache);
    let state = if result["stale"] == true || current.is_none() {
        "rosterRequired"
    } else if result["callUnavailable"] == true || result["account"].as_str() != current.as_deref()
    {
        "providerAccountMismatch"
    } else {
        "ready"
    };
    Some((
        json!({"state":state,"count":result["bots"].as_array().map(Vec::len)}),
        result["installationId"].as_str().map(str::to_owned),
    ))
}

fn command(node: &Path, dir: &Path) -> Command {
    let mut cmd = Command::new(node);
    cmd.env_clear()
        .current_dir(dir)
        .kill_on_drop(true)
        .env("HOME", dirs::home_dir().unwrap_or_default())
        .env(
            "PATH",
            format!(
                "{}:/usr/bin:/bin:/usr/sbin:/sbin",
                node.parent().unwrap_or(Path::new("/usr/bin")).display()
            ),
        )
        .env("AGENT_SERVE_CONFIG_DIR", dir.join("auth"))
        .env("CURSOR_API_KEY_FILE", "/dev/null")
        .env("AGENT_SERVE_NO_UPDATE_CHECK", "1")
        .stdin(Stdio::null())
        .stderr(Stdio::null());
    cmd
}

async fn helper(node: &Path, dir: &Path, action: &str) -> Result<String> {
    let output = timeout(
        Duration::from_secs(355),
        command(node, dir).args(["manage.mjs", action]).output(),
    )
    .await??;
    let state = std::str::from_utf8(&output.stdout)?.trim();
    ensure!(
        output.status.success()
            && [
                "nodeRequired",
                "upstreamUnavailable",
                "upstreamIncompatible",
                "loginRequired",
                "loginFailed",
                "identityUnavailable",
                "rosterRequired",
                "accountMismatch",
                "canConnect",
                "setupFailed"
            ]
            .contains(&state),
        "BDK setup failed"
    );
    Ok(state.into())
}

fn stage_assets(dir: &Path) -> Result<()> {
    // Explicit files only. Runtime downloads, auth and user caches can never enter the executable.
    macro_rules! asset {
        ($name:literal) => {{
            let path = dir.join($name);
            fs::create_dir_all(path.parent().unwrap())?;
            fs::write(path, include_bytes!(concat!("grokbot-provider/", $name)))?;
        }};
    }
    asset!("package.json");
    asset!("package-lock.json");
    asset!("catalog.mjs");
    asset!("guard.mjs");
    asset!("rpc.mjs");
    asset!("manage.mjs");
    asset!("serve.mjs");
    asset!("bot/agent.ts");
    asset!("bot/instructions.md");
    asset!("bot/extensions/grokbot/extension.ts");
    asset!("bot/extensions/grokbot/tools/list.ts");
    asset!("bot/extensions/grokbot/tools/ask.ts");
    asset!("bot/extensions/grokbot/tools/check.ts");
    asset!("bot/extensions/grokbot/tools/interrupt.ts");
    Ok(())
}

// Repair only the exact v1 provider files we shipped. Never update an external listener,
// a customized provider, node_modules, login files or the per-account state.
fn refresh_transport(dir: &Path) -> Result<()> {
    use sha2::{Digest, Sha256};
    const V1_GUARD: &str = "fe7c1342bcfb9e7a5c872c655de46be91be6b9b870b1784fd25bf4dc4dc93d39";
    const V1_CATALOG: &str = "aee10ebb6cf69ee5137a040e50164f5326d5bf0ce1135474664a3ea55959cec2";
    let guard = dir.join("guard.mjs");
    if fs::symlink_metadata(&guard)?.is_file()
        && format!("{:x}", Sha256::digest(fs::read(&guard)?)) == V1_GUARD
    {
        let rpc = dir.join("rpc.mjs");
        let data = include_bytes!("grokbot-provider/rpc.mjs");
        match fs::symlink_metadata(&rpc) {
            Ok(meta) if meta.is_file() && fs::read(&rpc)? == data => {}
            Err(err) if err.kind() == std::io::ErrorKind::NotFound => {
                crate::config::write_private(&rpc, data)?;
            }
            _ => anyhow::bail!("Grok Bot transport has local changes"),
        }
        crate::config::write_private(&guard, include_bytes!("grokbot-provider/guard.mjs"))?;
    }
    let catalog = dir.join("catalog.mjs");
    if fs::symlink_metadata(&catalog).is_ok_and(|meta| meta.is_file())
        && format!("{:x}", Sha256::digest(fs::read(&catalog)?)) == V1_CATALOG
    {
        crate::config::write_private(&catalog, include_bytes!("grokbot-provider/catalog.mjs"))?;
    }
    Ok(())
}

async fn start(dir: &Path, node: &Path, base: &str, cache: &Path, id: &str) -> Result<Value> {
    if let Some((status, _)) = probe(base, cache).await {
        return Ok(status);
    }
    let mut owned = CHILD.lock().await;
    if let Some(child) = owned.as_mut()
        && child.try_wait()?.is_none()
    {
        return Ok(json!({"state":"starting"}));
    }
    refresh_transport(dir)?;
    let port = reqwest::Url::parse(base)?
        .port()
        .context("Missing BDK port")?;
    let mut child = command(node, dir)
        .arg("serve.mjs")
        .env("PALBOO_BDK_PORT", port.to_string())
        .stdin(Stdio::piped())
        .stdout(Stdio::null())
        .spawn()?;
    for _ in 0..80 {
        sleep(Duration::from_millis(250)).await;
        if child.try_wait()?.is_some() {
            break;
        }
        if let Some((status, reported)) = probe(base, cache).await {
            if reported.as_deref() == Some(id) && status["state"] == "ready" {
                crate::config::write_private(&dir.join("enabled"), id.as_bytes())?;
                *owned = Some(child);
                return Ok(json!({"state":"ready","source":"managed","count":status["count"]}));
            }
            if reported.is_some() && reported.as_deref() != Some(id) {
                return Ok(status);
            }
        }
    }
    Ok(json!({"state":"startFailed"}))
}

async fn operate(paths: &Paths, action: Action, restore: bool) -> Result<Value> {
    let dir = project(paths);
    let base = bots::provider_url();
    let cache = bots::cache_root();
    if let Some((mut status, reported)) = probe(&base, &cache).await {
        status["source"] = json!(if reported.is_some() && installation(&dir) == reported {
            "managed"
        } else {
            "existing"
        });
        return Ok(status);
    }
    let Some(node) = crate::app_mode::find_node() else {
        return Ok(json!({"state":"nodeRequired"}));
    };
    let version = timeout(
        Duration::from_secs(3),
        command(&node, &paths.root).arg("--version").output(),
    )
    .await;
    let usable = version
        .ok()
        .and_then(Result::ok)
        .filter(|v| v.status.success())
        .is_some_and(|v| {
            let raw = String::from_utf8_lossy(&v.stdout);
            let mut parts = raw
                .trim()
                .trim_start_matches('v')
                .split('.')
                .map(|part| part.parse::<u32>().unwrap_or(0));
            (parts.next(), parts.next()) >= (Some(22), Some(16))
        });
    if !usable {
        return Ok(json!({"state":"nodeRequired"}));
    }
    let lock_path = paths.root.join("grokbot-provider.lock");
    let _lock = if action != Action::Status {
        let lock = fs::OpenOptions::new()
            .create(true)
            .truncate(false)
            .write(true)
            .open(&lock_path)?;
        if lock.try_lock_exclusive().is_err() {
            return Ok(json!({"state":"busy"}));
        }
        if let Some((status, _)) = probe(&base, &cache).await {
            return Ok(status);
        }
        Some(lock)
    } else if let Ok(lock) = fs::File::open(&lock_path) {
        if FileExt::try_lock_shared(&lock).is_err() {
            return Ok(json!({"state":"busy"}));
        }
        Some(lock)
    } else {
        None
    };
    if fs::symlink_metadata(&dir).is_err_and(|e| e.kind() == std::io::ErrorKind::NotFound) {
        if action != Action::Install {
            return Ok(json!({"state":"absent"}));
        }
        let tmp = tempfile::Builder::new()
            .prefix(".bdk-")
            .tempdir_in(&paths.root)?;
        // BDK derives its agent slug from the directory name, including during validation.
        let staged = tmp.path().join("grokbot-provider-v1");
        stage_assets(&staged)?;
        let state = helper(&node, &staged, "install").await?;
        if state == "loginRequired" {
            ensure!(installation(&staged).is_some(), "Invalid BDK installation");
            fs::rename(staged, &dir)?;
        }
        return Ok(json!({"state":state}));
    }
    let Some(id) =
        installation(&dir).filter(|_| fs::symlink_metadata(&dir).is_ok_and(|s| s.is_dir()))
    else {
        return Ok(json!({"state":"installConflict"}));
    };
    if restore {
        return start(&dir, &node, &base, &cache, &id).await;
    }
    let step = match action {
        Action::Login => "login",
        Action::Connect => "connect",
        _ => "status",
    };
    let state = helper(&node, &dir, step).await?;
    if action == Action::Connect && state == "canConnect" {
        return start(&dir, &node, &base, &cache, &id).await;
    }
    Ok(json!({"state":state}))
}

pub(crate) async fn request(paths: &Paths, input: Request) -> Result<Value> {
    // Finish an authorized install/login even if its browser tab is closed mid-request.
    let paths = paths.clone();
    tokio::spawn(async move { operate(&paths, input.action, false).await }).await?
}

pub(crate) async fn restore(paths: &Paths) {
    let dir = project(paths);
    if let Some(id) = installation(&dir)
        && fs::read_to_string(dir.join("enabled")).ok() == Some(id)
    {
        let _ = operate(paths, Action::Connect, true).await;
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use axum::{Json, Router, routing::post};
    use sha2::{Digest, Sha256};

    #[test]
    fn packaged_transport_ignores_local_changes() {
        let tmp = tempfile::tempdir().unwrap();
        let dir = tmp.path();
        stage_assets(dir).unwrap();
        assert_eq!(
            fs::read(dir.join("rpc.mjs")).unwrap(),
            include_bytes!("grokbot-provider/rpc.mjs")
        );
        fs::write(dir.join("guard.mjs"), "custom").unwrap();
        fs::write(dir.join("catalog.mjs"), "custom-catalog").unwrap();
        fs::remove_file(dir.join("rpc.mjs")).unwrap();
        refresh_transport(dir).unwrap();
        assert_eq!(fs::read(dir.join("guard.mjs")).unwrap(), b"custom");
        assert_eq!(
            fs::read(dir.join("catalog.mjs")).unwrap(),
            b"custom-catalog"
        );
        assert!(!dir.join("rpc.mjs").exists());
    }

    #[tokio::test]
    async fn probe_supports_kblob_account_slot_and_rejects_malformed_kblob() {
        let cache = tempfile::tempdir().unwrap();
        let slot_key = "sand.client.slice.client-meta.account-slot";
        let slot = "kblob-fixture";
        let account = format!("{:x}", Sha256::digest(slot));
        let kblob_name = {
            let alphabet = b"abcdefghijklmnopqrstuvwxyz234567";
            let (mut bits, mut value) = (0, 0u32);
            let mut out = String::new();
            for byte in Sha256::digest(slot_key.as_bytes()) {
                value = (value << 8) | u32::from(byte);
                bits += 8;
                while bits >= 5 {
                    bits -= 5;
                    out.push(alphabet[((value >> bits) & 31) as usize] as char);
                }
            }
            if bits > 0 {
                out.push(alphabet[((value << (5 - bits)) & 31) as usize] as char);
            }
            format!("{out}.kblob")
        };
        let mut content = serde_json::to_vec(slot_key).unwrap();
        content.push(b'\n');
        content.extend_from_slice(
            &serde_json::to_vec(&json!({"schemaVersion":1,"value":slot})).unwrap(),
        );
        fs::write(cache.path().join(&kblob_name), content).unwrap();
        // Legacy .blob with another account should be overridden by .kblob
        fs::write(
            cache
                .path()
                .join("onqw4zbomnwgszlooqxhg3djmnss4y3mnfsw45bnnvsxiyjomfrwg33vnz2c243mn52a.blob"),
            serde_json::to_vec(&json!({"schemaVersion":1,"value":"legacy-other"})).unwrap(),
        )
        .unwrap();

        let envelope = json!({"toolName":"grokbot__list","result":{"catalog":{"version":1,"account":account,"revision":"r","stale":false,"bots":[]}}});
        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let url = format!("http://{}", listener.local_addr().unwrap());
        let body = envelope.clone();
        let router = Router::new().route(
            "/v1/tools/grokbot__list",
            post(move || {
                let body = body.clone();
                async move { Json(body) }
            }),
        );
        let task = tokio::spawn(async { axum::serve(listener, router).await.unwrap() });
        let (status, _) = probe(&url, cache.path()).await.unwrap();
        assert_eq!(status["state"], "ready");

        // Malformed .kblob must yield rosterRequired rather than falling back to legacy .blob
        fs::write(
            cache.path().join(&kblob_name),
            b"\"wrong.slot.key\"\n{\"schemaVersion\":1,\"value\":\"legacy-other\"}",
        )
        .unwrap();
        let (status, _) = probe(&url, cache.path()).await.unwrap();
        assert_eq!(status["state"], "rosterRequired");
        task.abort();
    }

    #[tokio::test]
    async fn probe_refused_compatible_and_occupied_ports() {
        let cache = tempfile::tempdir().unwrap();
        let slot = "fixture";
        fs::write(
            cache
                .path()
                .join("onqw4zbomnwgszlooqxhg3djmnss4y3mnfsw45bnnvsxiyjomfrwg33vnz2c243mn52a.blob"),
            serde_json::to_vec(&json!({"schemaVersion":1,"value":slot})).unwrap(),
        )
        .unwrap();
        let account = format!("{:x}", Sha256::digest(slot));
        let envelope = json!({"toolName":"grokbot__list","result":{"catalog":{"version":1,"account":account,"revision":"r","stale":false,"bots":[]}}});
        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let base = format!("http://{}", listener.local_addr().unwrap());
        drop(listener);
        assert!(probe(&base, cache.path()).await.is_none());
        for (body, expected) in [
            (envelope.clone(), "ready"),
            (
                {
                    let mut b = envelope.clone();
                    b["result"]["catalog"]["account"] = json!("other");
                    b
                },
                "providerAccountMismatch",
            ),
            (
                {
                    let mut b = envelope.clone();
                    b["result"]["catalog"]["callUnavailable"] = json!(true);
                    b
                },
                "providerAccountMismatch",
            ),
            (
                {
                    let mut b = envelope.clone();
                    b["result"]["catalog"]["stale"] = json!(true);
                    b
                },
                "rosterRequired",
            ),
            (
                {
                    let mut b = envelope.clone();
                    b["ok"] = json!(false);
                    b
                },
                "portConflict",
            ),
            (json!({"result":{"configured":[]}}), "portConflict"),
        ] {
            let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
            let url = format!("http://{}", listener.local_addr().unwrap());
            let router = Router::new().route(
                "/v1/tools/grokbot__list",
                post(move || async { Json(body) }),
            );
            let task = tokio::spawn(async { axum::serve(listener, router).await.unwrap() });
            let (status, _) = probe(&url, cache.path()).await.unwrap();
            assert_eq!(status["state"], expected);
            task.abort();
        }
    }
}
