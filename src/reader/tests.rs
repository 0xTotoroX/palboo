// [INPUT]: Synthetic vaults, local-only router and reader-specific authorization.
// [OUTPUT]: Search consistency, normalized save budgets, file boundaries and concurrent reader grant tests.
// [POS]: No real user notes, host, network websites or credentials.
// [PROTOCOL]: 变更时更新此头部，然后检查 AGENTS.md。
use super::*;
use crate::{
    config::Paths,
    web_library::{Library, ReaderEndpoint, website_url},
};
use axum::{
    body::{Body, to_bytes},
    http::Request,
};
use serde_json::{Value, json};
use sha2::{Digest, Sha256};
use std::{path::PathBuf, sync::Arc};
use tower::ServiceExt;
struct Fixture {
    _dir: tempfile::TempDir,
    vault: PathBuf,
    library: Arc<Library>,
}
impl Fixture {
    fn new() -> Self {
        let dir = tempfile::tempdir().unwrap();
        let base = dir.path().canonicalize().unwrap();
        let vault = base.join("笔记");
        std::fs::create_dir_all(vault.join("项目/附件")).unwrap();
        std::fs::create_dir_all(vault.join("其他")).unwrap();
        std::fs::create_dir_all(vault.join(".obsidian")).unwrap();
        std::fs::write(vault.join("首页.md"), "# 首页\n中文检索 needle\n[[项目/文章#章节|别名]] [[同名]]\n`[[其他/同名]]`\n```md\n[[其他/同名]]\n```\n").unwrap();
        std::fs::write(
            vault.join("项目/文章.md"),
            "# 文章\n## 章节\n正文 ^block\n[[../首页]]\n![[附件/测试.png|320]]",
        )
        .unwrap();
        std::fs::write(vault.join("项目/同名.md"), "a").unwrap();
        std::fs::write(vault.join("其他/同名.md"), "b").unwrap();
        std::fs::write(vault.join(".obsidian/秘密.md"), "hidden").unwrap();
        std::fs::write(vault.join("项目/附件/测试.png"), b"synthetic-image").unwrap();
        let library = Library::load(&Paths::new(Some(base.join("palboo"))).unwrap());
        library
            .save(serde_json::from_value(json!({"expectedRevision":0,"vault":vault})).unwrap())
            .unwrap();
        Self {
            _dir: dir,
            vault,
            library,
        }
    }
    fn index(&self) -> Index {
        let mut index = Index::default();
        index
            .refresh(&self.library.preferences.lock().unwrap())
            .unwrap();
        index
    }
}
#[test]
fn multiword_snippet_uses_the_body_hit_at_its_original_position() {
    let f = Fixture::new();
    let prefs = f.library.preferences.lock().unwrap().clone();
    let mut index = Index::default();
    for unit in ["İ", "中", "𐐀", "a"] {
        for count in [0usize, 34, 35, 36, 180] {
            let prefix = unit.repeat(count);
            let text = format!("{prefix}needle{}", "尾".repeat(180));
            std::fs::write(f.vault.join("project.md"), &text).unwrap();
            index.refresh(&prefs).unwrap();
            for q in ["project NEEDLE", "NEEDLE project"] {
                let page = index.search(q, 0);
                let snippet = page["results"][0]["snippet"].as_str().unwrap();
                let expected: String = text
                    .chars()
                    .skip(count.saturating_sub(35))
                    .take(150)
                    .collect();
                assert_eq!(snippet, expected, "{q} unit={unit} count={count}");
                assert_eq!(snippet.chars().count(), 150);
            }
        }
    }
}
#[test]
fn search_pages_match_instant_title_order_before_body_matches() {
    let f = Fixture::new();
    for n in 0..60 {
        std::fs::write(
            f.vault.join(format!("zz-project-{n:02}-group.md")),
            "# A note",
        )
        .unwrap();
    }
    std::fs::write(f.vault.join("a-body.md"), "# Body\nproject group").unwrap();
    let mut index = f.index();
    let first = index.search("project group", 0);
    let second = index.search("project group", 50);
    assert_eq!(first["total"], 61);
    let first = first["results"].as_array().unwrap();
    let second = second["results"].as_array().unwrap();
    assert_eq!(first.len(), 50);
    assert_eq!(second.len(), 11);
    assert!(
        first
            .iter()
            .all(|note| note["id"].as_str().unwrap().starts_with("zz-"))
    );
    assert_eq!(second.last().unwrap()["id"], "a-body.md");
    assert!(
        !first
            .iter()
            .any(|a| second.iter().any(|b| a["id"] == b["id"]))
    );
}
#[test]
fn previews_are_bounded_plain_text_and_respect_anchors_and_ambiguity() {
    for stored in ["ab", "aB", "Ab", "AB"] {
        let text = format!("Introduction\n\nTarget ^{stored}");
        for anchor in ["ab", "aB", "Ab", "AB"] {
            assert_eq!(
                preview::excerpt(&text, &format!("^{anchor}")),
                format!("Target ^{stored}")
            );
        }
    }
    let f = Fixture::new();
    let markdown = format!(
        "---\nsecret: metadata\n---\n# Start\nBefore section.\n\n<script>alert('unsafe')</script>\n\n## Target heading\nAfter **bold** and [link](https://example.test).\n\n{}",
        "中文🙂 ".repeat(1000)
    );
    std::fs::write(f.vault.join("preview.md"), markdown).unwrap();
    let index = f.index();
    let preview = index.preview("首页.md", "preview#target-heading").unwrap();
    let excerpt = preview["excerpt"].as_str().unwrap();
    assert!(excerpt.starts_with("Target heading\nAfter bold and link."));
    assert!(excerpt.chars().count() <= 1200);
    assert!(!excerpt.contains("metadata"));
    assert!(!excerpt.contains("Before section"));
    let full = index.preview("首页.md", "preview").unwrap();
    assert!(!full["excerpt"].as_str().unwrap().contains("unsafe"));
    assert!(!full["excerpt"].as_str().unwrap().contains("https://"));
    let block = index.preview("首页.md", "项目/文章#^block").unwrap();
    assert!(block["excerpt"].as_str().unwrap().starts_with("正文"));
    assert_eq!(index.preview("首页.md", "同名").unwrap()["total"], 2);
    assert!(index.preview("首页.md", "同名").unwrap()["excerpt"].is_null());
    assert_eq!(index.preview("首页.md", "missing").unwrap()["total"], 0);
    assert!(index.preview("missing.md", "preview").is_err());
    assert!(
        index.preview("首页.md", "../../outside").unwrap()["candidates"]
            .as_array()
            .unwrap()
            .is_empty()
    );
    assert!(index.preview("首页.md", "https://evil.test").is_err());
    for n in 0..12 {
        let dir = f.vault.join(format!("duplicate-{n}"));
        std::fs::create_dir(&dir).unwrap();
        std::fs::write(dir.join("duplicate.md"), "content").unwrap();
    }
    let many = f.index().preview("首页.md", "duplicate").unwrap();
    assert_eq!(many["total"], 12);
    assert_eq!(many["candidates"].as_array().unwrap().len(), 8);
}
#[test]
fn searches_chinese_content_paths_and_resolves_real_backlinks() {
    let f = Fixture::new();
    let mut index = f.index();
    assert_eq!(index.catalog()["notes"].as_array().unwrap().len(), 4);
    assert_eq!(index.search("中文检索", 0)["results"][0]["id"], "首页.md");
    assert_eq!(index.search("NEEDLE", 0)["total"], 1);
    assert_eq!(
        index.search("项目 文章", 0)["results"][0]["id"],
        "项目/文章.md"
    );
    assert_eq!(
        index.resolve("首页.md", "项目/文章#章节").unwrap(),
        (vec!["项目/文章.md".into()], "章节".into())
    );
    assert_eq!(
        index.resolve("项目/文章.md", "../首页#^block").unwrap().0,
        vec!["首页.md"]
    );
    assert_eq!(index.resolve("首页.md", "同名").unwrap().0.len(), 2);
    assert_eq!(
        index.resolve("项目/文章.md", "同名").unwrap().0,
        vec!["项目/同名.md"]
    );
    let note = index
        .note(&f.library.preferences.lock().unwrap(), "其他/同名.md")
        .unwrap();
    assert_eq!(note["backlinks"], json!([]));
    assert_eq!(
        index
            .note(&f.library.preferences.lock().unwrap(), "项目/文章.md")
            .unwrap()["backlinks"][0]["id"],
        "首页.md"
    );
}
#[test]
fn refresh_detects_changes_rename_delete_and_reads_do_not_modify_sources() {
    let f = Fixture::new();
    let file = f.vault.join("首页.md");
    let before = Sha256::digest(std::fs::read(&file).unwrap());
    let mut index = f.index();
    let p = f.library.preferences.lock().unwrap().clone();
    index.search("needle", 0);
    index.note(&p, "首页.md").unwrap();
    index.image(&p, "项目/文章.md", "附件/测试.png").unwrap();
    index.refresh(&p).unwrap();
    assert_eq!(before, Sha256::digest(std::fs::read(&file).unwrap()));
    std::fs::write(&file, "changed content").unwrap();
    index.refresh(&p).unwrap();
    assert_eq!(index.search("needle", 0)["total"], 0);
    assert_eq!(index.search("changed", 0)["total"], 1);
    std::fs::rename(&file, f.vault.join("移动.md")).unwrap();
    index.refresh(&p).unwrap();
    assert!(index.note(&p, "首页.md").is_err());
    std::fs::remove_file(f.vault.join("移动.md")).unwrap();
    index.refresh(&p).unwrap();
    assert_eq!(index.search("changed", 0)["total"], 0);
}
#[test]
fn atomic_replacement_with_same_timestamp_and_size_reindexes_body_and_links() {
    let f = Fixture::new();
    let p = f.library.preferences.lock().unwrap().clone();
    let src = f.vault.join("replace.md");
    let first = "ONE [[项目/文章]]";
    let second = "TWO [[项目/同名]]";
    assert_eq!(first.len(), second.len());
    std::fs::write(&src, first).unwrap();
    let mut index = f.index();
    let stamp = src.metadata().unwrap().modified().unwrap();
    let replacement = f.vault.join("new.tmp");
    std::fs::write(&replacement, second).unwrap();
    std::fs::File::open(&replacement)
        .unwrap()
        .set_modified(stamp)
        .unwrap();
    std::fs::rename(replacement, src).unwrap();
    index.refresh(&p).unwrap();
    assert_eq!(index.search("one", 0)["total"], 0);
    assert_eq!(index.search("two", 0)["total"], 1);
    assert!(
        index.note(&p, "项目/文章.md").unwrap()["backlinks"]
            .as_array()
            .unwrap()
            .iter()
            .all(|n| n["id"] != "replace.md")
    );
    assert_eq!(
        index.note(&p, "项目/同名.md").unwrap()["backlinks"][0]["id"],
        "replace.md"
    );
    let note = index.note(&p, "replace.md").unwrap();
    index
        .save(
            &p,
            "replace.md",
            note["version"].as_str().unwrap(),
            "[[首页]] [[首页]]",
        )
        .unwrap();
    assert_eq!(
        index.note(&p, "项目/同名.md").unwrap()["backlinks"],
        json!([])
    );
    assert_eq!(
        index.note(&p, "首页.md").unwrap()["backlinks"]
            .as_array()
            .unwrap()
            .iter()
            .filter(|n| n["id"] == "replace.md")
            .count(),
        1
    );
}

#[test]
fn overlapping_attachment_roots_only_count_distinct_images() {
    let f = Fixture::new();
    let mut p = f.library.preferences.lock().unwrap().clone();
    p.attachments.push(f.vault.join("项目/附件"));
    let mut index = Index::default();
    index.refresh(&p).unwrap();
    assert_eq!(
        index.image(&p, "首页.md", "测试.png").unwrap().0,
        b"synthetic-image"
    );
    std::fs::write(f.vault.join("其他/测试.png"), b"second").unwrap();
    index.refresh(&p).unwrap();
    assert!(index.image(&p, "首页.md", "测试.png").is_err());
}
#[test]
fn no_follow_descriptors_refuse_symlinks_traversal_hidden_and_ungranted_images() {
    let f = Fixture::new();
    let outside = f._dir.path().canonicalize().unwrap().join("outside.png");
    std::fs::write(&outside, "private").unwrap();
    std::os::unix::fs::symlink(&outside, f.vault.join("leak.png")).unwrap();
    std::os::unix::fs::symlink(outside.parent().unwrap(), f.vault.join("escape")).unwrap();
    // A read only succeeds for a granted root and when all source bytes fit.
    let roots = [
        f.vault.clone(),
        f._dir.path().canonicalize().unwrap().join("附件"),
    ];
    std::fs::create_dir(&roots[1]).unwrap();
    for (source, root) in roots.iter().enumerate() {
        for length in 0..=3 {
            let path = root.join("fixture.txt");
            let original = vec![b'a' + source as u8; length];
            std::fs::write(&path, &original).unwrap();
            for mask in 0..4 {
                let granted: Vec<_> = roots
                    .iter()
                    .enumerate()
                    .filter(|(i, _)| mask & (1 << i) != 0)
                    .map(|(_, p)| p.clone())
                    .collect();
                for limit in 0..=3 {
                    let actual = files::read(&granted, &path, limit);
                    if mask & (1 << source) != 0 && length <= limit as usize {
                        assert_eq!(actual.unwrap(), original);
                    } else {
                        assert!(actual.is_err());
                    }
                }
            }
            assert_eq!(std::fs::read(path).unwrap(), original);
        }
    }
    let index = f.index();
    let p = f.library.preferences.lock().unwrap().clone();
    for path in [
        "../outside.png",
        "%2e%2e/outside.png",
        "leak.png",
        "escape/outside.png",
        ".obsidian/秘密.md",
        "file:///etc/passwd",
    ] {
        assert!(index.image(&p, "首页.md", path).is_err(), "{path}");
    }
    assert!(files::read(std::slice::from_ref(&f.vault), &outside, 100).is_err());
    assert!(index.note(&p, "../outside.png").is_err());
    assert!(
        index
            .resolve("首页.md", "%2e%2e/secret")
            .unwrap()
            .0
            .is_empty()
    );
    assert_eq!(
        index.image(&p, "项目/文章.md", "附件/测试.png").unwrap().0,
        b"synthetic-image"
    );
}
#[test]
fn attachment_grants_are_explicit_revisioned_and_revoke_the_old_reader_token() {
    let f = Fixture::new();
    let attachments = f._dir.path().canonicalize().unwrap().join("附件");
    std::fs::create_dir(&attachments).unwrap();
    std::fs::write(attachments.join("shared.png"), "shared").unwrap();
    f.library.endpoint.lock().unwrap().token = "old".into();
    let update = json!({"expectedRevision":1,"attachments":[attachments]});
    f.library
        .save(serde_json::from_value(update.clone()).unwrap())
        .unwrap();
    assert_ne!(f.library.endpoint.lock().unwrap().token, "old");
    assert!(
        f.library
            .save(serde_json::from_value(update).unwrap())
            .is_err()
    );
    assert_eq!(
        f.index()
            .image(
                &f.library.preferences.lock().unwrap(),
                "首页.md",
                "shared.png"
            )
            .unwrap()
            .0,
        b"shared"
    );
}
#[test]
fn sites_validate_schemes_credentials_identity_and_persist_order() {
    let f = Fixture::new();
    for url in [
        "javascript:alert(1)",
        "file:///etc/passwd",
        "https://a:b@example.com",
        "//example.com",
        "https://example.com\n",
    ] {
        assert!(website_url(url).is_err());
    }
    let sites = json!([{"id":"two","name":"幕布","url":"https://mubu.com/"},{"id":"one","name":"Cubox","url":"https://cubox.pro/"}]);
    f.library
        .save(serde_json::from_value(json!({"expectedRevision":1,"sites":sites})).unwrap())
        .unwrap();
    assert_eq!(f.library.snapshot()["sites"], sites);
    assert_eq!(f.library.destination("one").unwrap(), "https://cubox.pro/");
    assert!(f.library.destination("missing").is_err());
}
#[tokio::test]
async fn reader_http_rejects_main_credentials_foreign_origins_and_unscoped_writes() {
    let f = Fixture::new();
    let text = "\u{feff}\r\nnot JSON\t<script>literal</script>\r\n";
    std::fs::write(f.vault.join("raw.JSON"), text).unwrap();
    *f.library.endpoint.lock().unwrap() = ReaderEndpoint {
        port: 12345,
        token: "reader-only".into(),
        ..Default::default()
    };
    let router = http::router(http::HttpState {
        library: f.library.clone(),
        port: 12345,
        appearance: None,
        app: None,
    });
    for (method, path, host, token, origin, status) in [
        (
            "GET",
            "/api/preview?id=preview.md&target=missing",
            "127.0.0.1:12345",
            "main-token",
            None,
            401,
        ),
        (
            "GET",
            "/api/preview?id=preview.md&target=missing",
            "127.0.0.1:12345",
            "reader-only",
            Some("https://evil.test"),
            403,
        ),
        (
            "GET",
            "/api/preview?id=%E9%A6%96%E9%A1%B5.md&target=missing",
            "127.0.0.1:12345",
            "reader-only",
            None,
            200,
        ),
        ("GET", "/api/catalog", "127.0.0.1:12345", "", None, 401),
        (
            "GET",
            "/api/text?id=raw.JSON",
            "127.0.0.1:12345",
            "main-token",
            None,
            401,
        ),
        (
            "GET",
            "/api/text?id=raw.JSON",
            "127.0.0.1:12345",
            "reader-only",
            None,
            200,
        ),
        (
            "GET",
            "/api/text?id=..%2Foutside.txt",
            "127.0.0.1:12345",
            "reader-only",
            None,
            400,
        ),
        (
            "GET",
            "/api/catalog",
            "127.0.0.1:12345",
            "main-token",
            None,
            401,
        ),
        (
            "GET",
            "/api/catalog",
            "evil.test:12345",
            "reader-only",
            None,
            403,
        ),
        (
            "GET",
            "/api/catalog",
            "127.0.0.1:12345",
            "reader-only",
            Some("https://evil.test"),
            403,
        ),
        (
            "POST",
            "/api/note",
            "127.0.0.1:12345",
            "reader-only",
            None,
            403,
        ),
        (
            "GET",
            "/api/settings",
            "127.0.0.1:12345",
            "reader-only",
            None,
            400,
        ),
        (
            "GET",
            "/api/catalog",
            "127.0.0.1:12345",
            "reader-only",
            None,
            200,
        ),
        (
            "GET",
            "/api/image?id=%E9%A6%96%E9%A1%B5.md&target=..%2Foutside.png",
            "127.0.0.1:12345",
            "reader-only",
            None,
            400,
        ),
    ] {
        let mut request = Request::builder()
            .method(method)
            .uri(path)
            .header("Host", host)
            .header("Authorization", format!("Bearer {token}"));
        if let Some(origin) = origin {
            request = request.header("Origin", origin);
        }
        let response = router
            .clone()
            .oneshot(request.body(Body::empty()).unwrap())
            .await
            .unwrap();
        assert_eq!(response.status().as_u16(), status, "{method} {path} {host}");
        if status == 200 {
            assert_eq!(response.headers()["cache-control"], "no-store");
            let body = to_bytes(response.into_body(), 1024 * 1024).await.unwrap();
            let value: Value = serde_json::from_slice(&body).unwrap();
            if path == "/api/catalog" {
                assert_eq!(value["notes"].as_array().unwrap().len(), 5);
            } else if path.starts_with("/api/text?") {
                assert_eq!(
                    value,
                    json!({"id":"raw.JSON","title":"raw.JSON","text":text})
                );
            } else {
                assert_eq!(value["total"], 0);
            }
        }
    }
}

#[test]
fn markdown_save_is_versioned_atomic_and_keeps_newlines_permissions_and_indexes() {
    use std::os::unix::fs::PermissionsExt;
    let f = Fixture::new();
    let p = f.library.preferences.lock().unwrap().clone();
    let file = f.vault.join("首页.md");
    std::fs::write(&file, "\u{feff}# 首页\r\n原文\r\n").unwrap();
    std::fs::set_permissions(&file, std::fs::Permissions::from_mode(0o640)).unwrap();
    let mut index = f.index();
    let version = index.note(&p, "首页.md").unwrap()["version"]
        .as_str()
        .unwrap()
        .to_owned();
    let saved = index
        .save(
            &p,
            "首页.md",
            &version,
            "# 首页\n新内容 unique-edit\n[[项目/文章]]\n",
        )
        .unwrap();
    assert_eq!(
        std::fs::read_to_string(&file).unwrap(),
        "\u{feff}# 首页\r\n新内容 unique-edit\r\n[[项目/文章]]\r\n"
    );
    assert_eq!(
        std::fs::metadata(&file).unwrap().permissions().mode() & 0o777,
        0o640
    );
    assert_eq!(index.search("unique-edit", 0)["total"], 1);
    assert_eq!(
        index.note(&p, "项目/文章.md").unwrap()["backlinks"][0]["id"],
        "首页.md"
    );
    assert_ne!(saved["version"], version);
    assert!(
        index
            .save(&p, "首页.md", &version, "stale")
            .unwrap_err()
            .is::<edit::Conflict>()
    );
    assert!(!std::fs::read_dir(&f.vault).unwrap().any(|entry| {
        entry
            .unwrap()
            .file_name()
            .to_string_lossy()
            .starts_with(".palboo-")
    }));
}

#[test]
fn normalized_save_budget_uses_stored_bytes_and_preserves_rejected_files() {
    let dir = tempfile::tempdir().unwrap();
    let vault = dir.path().canonicalize().unwrap();
    let file = vault.join("note.md");
    // Original EOL convention, existing BOM, draft BOM and draft EOL are independent.
    for (original_line, stored_eol) in [
        ("a", "\n"),
        ("a\n", "\n"),
        ("a\r\n", "\r\n"),
        ("a\r\nb\n", "\n"),
    ] {
        for original_bom in ["", "\u{feff}"] {
            let original = format!("{original_bom}{original_line}");
            let version = edit::version(original.as_bytes());
            for draft_bom in ["", "\u{feff}"] {
                for draft_eol in ["\n", "\r\n"] {
                    for lines in [&[""][..], &["a", "b", ""][..], &["一", "İ"][..]] {
                        let draft = format!("{draft_bom}{}", lines.join(draft_eol));
                        let bom = if original_bom.is_empty() {
                            draft_bom
                        } else {
                            original_bom
                        };
                        let expected = format!("{bom}{}", lines.join(stored_eol));
                        for budget in expected.len().saturating_sub(2)..=expected.len() + 1 {
                            std::fs::write(&file, &original).unwrap();
                            let result = edit::save(&vault, "note.md", &version, &draft, budget);
                            if expected.len() <= budget {
                                assert_eq!(result.unwrap(), expected);
                                assert_eq!(std::fs::read(&file).unwrap(), expected.as_bytes());
                            } else {
                                assert!(result.unwrap_err().to_string().contains("128 MB"));
                                assert_eq!(std::fs::read(&file).unwrap(), original.as_bytes());
                            }
                        }
                    }
                }
            }
        }
    }
}
#[test]
fn markdown_save_refuses_external_edits_links_hidden_and_ungranted_files() {
    use std::os::unix::fs::{PermissionsExt, symlink};
    let f = Fixture::new();
    let p = f.library.preferences.lock().unwrap().clone();
    let mut index = f.index();
    let original = index.note(&p, "首页.md").unwrap();
    let version = original["version"].as_str().unwrap();
    let file = f.vault.join("首页.md");
    std::fs::write(&file, "external").unwrap();
    assert!(
        index
            .save(&p, "首页.md", version, "draft")
            .unwrap_err()
            .is::<edit::Conflict>()
    );
    assert_eq!(std::fs::read_to_string(&file).unwrap(), "external");
    for id in [
        "../outside.md",
        ".obsidian/秘密.md",
        "项目/附件/测试.png",
        "new.md",
    ] {
        assert!(index.save(&p, id, version, "draft").is_err());
    }
    let outside = f._dir.path().join("outside.md");
    std::fs::write(&outside, "outside").unwrap();
    std::fs::remove_file(&file).unwrap();
    symlink(&outside, &file).unwrap();
    assert!(
        index
            .save(&p, "首页.md", &edit::version(b"outside"), "draft")
            .is_err()
    );
    assert_eq!(std::fs::read_to_string(&outside).unwrap(), "outside");
    std::fs::remove_file(&file).unwrap();
    std::fs::hard_link(&outside, &file).unwrap();
    assert!(
        index
            .save(&p, "首页.md", &edit::version(b"outside"), "draft")
            .is_err()
    );
    std::fs::remove_file(&file).unwrap();
    std::fs::write(&file, "locked").unwrap();
    std::fs::set_permissions(&file, std::fs::Permissions::from_mode(0o444)).unwrap();
    assert!(
        index
            .save(&p, "首页.md", &edit::version(b"locked"), "draft")
            .is_err()
    );
}

#[test]
fn spreadsheet_catalog_resolution_and_csv_paging_are_inert() {
    let f = Fixture::new();
    let csv = "名称,数值\n\"文本,带逗号\",=1+1\n<script>alert(1)</script>,12\n";
    std::fs::write(f.vault.join("项目/表格.csv"), csv).unwrap();
    let mut index = f.index();
    let p = f.library.preferences.lock().unwrap().clone();
    assert_eq!(
        index.resolve("首页.md", "项目/表格.csv").unwrap().0,
        vec!["项目/表格.csv"]
    );
    assert_eq!(index.search("表格", 0)["results"][0]["kind"], "spreadsheet");
    let preview = index.workbook(&p, "项目/表格.csv", "", 1).unwrap();
    assert_eq!(preview["totalRows"], 3);
    assert_eq!(preview["rows"][0], json!(["文本,带逗号", "=1+1"]));
    assert_eq!(preview["rows"][1][0], "<script>alert(1)</script>");
    assert_eq!(
        std::fs::read_to_string(f.vault.join("项目/表格.csv")).unwrap(),
        csv
    );
}

#[test]
fn text_previews_read_current_bytes_only_inside_the_catalog_and_size_limit() {
    let f = Fixture::new();
    let path = f.vault.join("项目/job.log");
    std::fs::write(&path, "not-indexed-body").unwrap();
    std::fs::write(f.vault.join("non-utf8.txt"), [0xff]).unwrap();
    std::fs::write(f.vault.join(".obsidian/private.json"), "{}").unwrap();
    std::fs::File::create(f.vault.join("too-large.log"))
        .unwrap()
        .set_len(files::MAX_TEXT + 1)
        .unwrap();
    let mut index = f.index();
    let p = f.library.preferences.lock().unwrap().clone();
    let id = "项目/job.log";
    assert_eq!(index.search("job.log", 0)["results"][0]["kind"], "text");
    assert_eq!(index.search("not-indexed-body", 0)["total"], 0);
    assert_eq!(index.resolve("首页.md", id).unwrap().0, vec![id]);
    let updated = "\r\nnew line\t中文  \r\n";
    std::fs::write(&path, updated).unwrap();
    assert_eq!(index.text(&p, id).unwrap()["text"], updated);
    assert!(index.workbook(&p, id, "", 0).is_err());
    assert!(index.note(&p, id).is_err());
    assert!(
        index
            .save(&p, id, &edit::version(updated.as_bytes()), "overwrite")
            .is_err()
    );
    assert_eq!(std::fs::read_to_string(&path).unwrap(), updated);
    assert!(index.text(&p, ".obsidian/private.json").is_err());
    assert!(index.text(&p, "too-large.log").is_err());
    assert_eq!(
        index.text(&p, "non-utf8.txt").unwrap_err().to_string(),
        "文本文件需要 UTF-8 编码"
    );
    std::fs::remove_file(&path).unwrap();
    std::os::unix::fs::symlink(f.vault.join(".obsidian/private.json"), &path).unwrap();
    assert!(index.text(&p, id).is_err());
}

#[tokio::test]
async fn writes_require_same_origin_and_version_and_return_conflicts() {
    let f = Fixture::new();
    *f.library.endpoint.lock().unwrap() = ReaderEndpoint {
        port: 12345,
        token: "reader-only".into(),
        ..Default::default()
    };
    let router = http::router(http::HttpState {
        library: f.library.clone(),
        port: 12345,
        appearance: None,
        app: None,
    });
    let p = f.library.preferences.lock().unwrap().clone();
    let note = f.index().note(&p, "首页.md").unwrap();
    for (origin, token, status) in [
        (None, "reader-only", 403),
        (Some("https://evil.test"), "reader-only", 403),
        (Some("http://127.0.0.1:12345"), "wrong", 401),
        (Some("http://127.0.0.1:12345"), "reader-only", 200),
        (Some("http://127.0.0.1:12345"), "reader-only", 409),
    ] {
        let mut request = Request::builder()
            .method("POST")
            .uri("/api/save")
            .header("Host", "127.0.0.1:12345")
            .header("Authorization", format!("Bearer {token}"))
            .header("Content-Type", "application/json");
        if let Some(origin) = origin {
            request = request.header("Origin", origin);
        }
        let response=router.clone().oneshot(request.body(Body::from(json!({"id":"首页.md","expectedVersion":note["version"],"markdown":"saved through authenticated editor"}).to_string())).unwrap()).await.unwrap();
        assert_eq!(response.status().as_u16(), status);
    }
}

#[test]
fn reader_endpoint_survives_restart_but_not_revoked_grants() {
    let f = Fixture::new();
    let paths = Paths::new(Some(f._dir.path().canonicalize().unwrap().join("palboo"))).unwrap();
    let p = f.library.preferences.lock().unwrap().clone();
    f.library
        .persist_endpoint(
            &p,
            &ReaderEndpoint {
                port: 12345,
                token: "a".repeat(32),
                ..Default::default()
            },
        )
        .unwrap();
    let restored = Library::load(&paths);
    assert_eq!(restored.endpoint.lock().unwrap().token, "a".repeat(32));
    restored
        .save(
            serde_json::from_value(
                json!({"expectedRevision":p.revision,"vault":f.vault.join("项目")}),
            )
            .unwrap(),
        )
        .unwrap();
    let revoked = Library::load(&paths);
    assert_ne!(revoked.endpoint.lock().unwrap().token, "a".repeat(32));
    assert_eq!(revoked.endpoint.lock().unwrap().port, 12345);
}

#[test]
fn legacy_folder_configuration_loads_without_rewriting_sources_or_settings() {
    let f = Fixture::new();
    let paths = Paths::new(Some(f._dir.path().canonicalize().unwrap().join("palboo"))).unwrap();
    let file = paths.root.join("web-library.json");
    let legacy = json!({"revision":12,"enabled":true,"vault":f.vault,"attachments":[],"sites":[]})
        .to_string();
    std::fs::write(&file, &legacy).unwrap();
    let restored = Library::load(&paths);
    assert_eq!(restored.snapshot()["folders"][0]["path"], json!(f.vault));
    assert_eq!(restored.snapshot()["folders"][0]["id"], "obsidian");
    assert_eq!(std::fs::read_to_string(file).unwrap(), legacy);
    let invalid = json!({"expectedRevision":12,"folders":[{"id":"a","name":"A","path":f.vault},{"id":"b","name":"B","path":f.vault}]});
    assert!(
        restored
            .save(serde_json::from_value(invalid).unwrap())
            .is_err()
    );
    assert_eq!(restored.snapshot()["revision"], 12);
}

async fn request(
    router: &axum::Router,
    path: &str,
    folder: &str,
    token: &str,
    body: Option<Value>,
) -> (u16, Value) {
    let mut request = Request::builder()
        .method(if body.is_some() { "POST" } else { "GET" })
        .uri(path)
        .header("Host", "127.0.0.1:12345")
        .header("Origin", "http://127.0.0.1:12345")
        .header("X-Palboo-Folder", folder)
        .header("Authorization", format!("Bearer {token}"));
    let payload = if let Some(body) = body {
        request = request.header("Content-Type", "application/json");
        Body::from(body.to_string())
    } else {
        Body::empty()
    };
    let response = router
        .clone()
        .oneshot(request.body(payload).unwrap())
        .await
        .unwrap();
    let status = response.status().as_u16();
    let bytes = to_bytes(response.into_body(), 1_000_000).await.unwrap();
    (
        status,
        serde_json::from_slice(&bytes).unwrap_or(Value::Null),
    )
}

#[tokio::test]
async fn multiple_folder_tabs_isolate_reads_writes_tokens_and_revocation() {
    let f = Fixture::new();
    f.library.endpoint.lock().unwrap().port = 12345;
    let first_url = f.library.destination("obsidian").unwrap();
    let token = first_url.split("#reader=").nth(1).unwrap().to_owned();
    let other = f._dir.path().canonicalize().unwrap().join("其他笔记库");
    std::fs::create_dir(&other).unwrap();
    std::fs::write(other.join("首页.md"), "# other folder\nsecond-only").unwrap();
    let mut folders = f.library.snapshot()["folders"].as_array().unwrap().clone();
    folders.push(json!({"id":"second","name":"Other","path":other,"attachments":[]}));
    f.library
        .save(serde_json::from_value(json!({"expectedRevision":1,"folders":folders})).unwrap())
        .unwrap();
    assert_eq!(f.library.destination("obsidian").unwrap(), first_url);
    let second_url = f.library.destination("folder:second").unwrap();
    let second_token = second_url.split("#reader=").nth(1).unwrap().to_owned();
    assert_ne!(token, second_token);
    let paths = Paths::new(Some(f._dir.path().canonicalize().unwrap().join("palboo"))).unwrap();
    assert_eq!(
        Library::load(&paths).destination("folder:second").unwrap(),
        second_url
    );
    let router = http::router(http::HttpState {
        library: f.library.clone(),
        port: 12345,
        appearance: None,
        app: None,
    });
    assert_eq!(
        request(&router, "/api/catalog", "second", &token, None)
            .await
            .0,
        401
    );
    let (status, first) = request(
        &router,
        "/api/note?id=%E9%A6%96%E9%A1%B5.md",
        "obsidian",
        &token,
        None,
    )
    .await;
    assert_eq!(status, 200);
    assert!(first["markdown"].as_str().unwrap().contains("needle"));
    let first_index = f.library.indexes.lock().unwrap()["obsidian"].clone();
    let (release, held) = std::sync::mpsc::channel();
    let (ready, acquired) = tokio::sync::oneshot::channel();
    let busy = tokio::task::spawn_blocking(move || {
        let _guard = first_index.lock().unwrap();
        ready.send(()).unwrap();
        let _ = held.recv_timeout(std::time::Duration::from_secs(5));
    });
    acquired.await.unwrap();
    let (status, second) = tokio::time::timeout(
        std::time::Duration::from_secs(2),
        request(
            &router,
            "/api/note?id=%E9%A6%96%E9%A1%B5.md",
            "second",
            &second_token,
            None,
        ),
    )
    .await
    .expect("a busy first vault must not block the second");
    release.send(()).unwrap();
    busy.await.unwrap();
    assert_eq!(status, 200);
    assert!(second["markdown"].as_str().unwrap().contains("second-only"));
    assert_eq!(request(&router,"/api/save","second",&second_token,Some(json!({"id":"首页.md","expectedVersion":second["version"],"markdown":"saved in second"}))).await.0,200);
    assert_eq!(
        std::fs::read_to_string(f.vault.join("首页.md")).unwrap(),
        first["markdown"].as_str().unwrap()
    );
    assert_eq!(
        std::fs::read_to_string(other.join("首页.md")).unwrap(),
        "saved in second"
    );
    let (status, destination) = request(
        &router,
        "/api/folder-open",
        "obsidian",
        &token,
        Some(json!({"id":"second"})),
    )
    .await;
    assert_eq!(status, 200);
    assert_eq!(destination["url"], second_url);
    folders.reverse();
    folders[0]["name"] = json!("Renamed");
    f.library
        .save(serde_json::from_value(json!({"expectedRevision":2,"folders":folders})).unwrap())
        .unwrap();
    assert_eq!(f.library.destination("folder:obsidian").unwrap(), first_url);
    assert_eq!(f.library.destination("folder:second").unwrap(), second_url);
    assert_eq!(
        request(&router, "/api/catalog", "obsidian", &token, None)
            .await
            .0,
        200
    );
    folders.remove(0);
    f.library
        .save(serde_json::from_value(json!({"expectedRevision":3,"folders":folders})).unwrap())
        .unwrap();
    assert_eq!(
        request(&router, "/api/catalog", "second", &second_token, None)
            .await
            .0,
        401
    );
    assert_eq!(
        request(&router, "/api/catalog", "obsidian", &token, None)
            .await
            .0,
        200
    );
    assert_eq!(
        std::fs::read_to_string(other.join("首页.md")).unwrap(),
        "saved in second"
    );
    assert_eq!(f.library.indexes.lock().unwrap().len(), 1);
}

#[tokio::test]
async fn regranting_the_same_folder_rejects_reads_and_writes_queued_on_the_old_index() {
    let f = Fixture::new();
    f.library.endpoint.lock().unwrap().port = 12345;
    let url = f.library.destination("obsidian").unwrap();
    let token = url.split_once("#reader=").unwrap().1;
    let folders = f.library.snapshot()["folders"].clone();
    let router = http::router(http::HttpState {
        library: f.library.clone(),
        port: 12345,
        appearance: None,
        app: None,
    });
    let path = "/api/note?id=%E9%A6%96%E9%A1%B5.md";
    let (status, original) = request(&router, path, "obsidian", token, None).await;
    assert_eq!(status, 200);
    let index = f.library.indexes.lock().unwrap()["obsidian"].clone();
    let (release, held) = std::sync::mpsc::channel();
    let (ready, acquired) = tokio::sync::oneshot::channel();
    let busy = tokio::task::spawn_blocking(move || {
        let _guard = index.lock().unwrap();
        ready.send(()).unwrap();
        let _ = held.recv();
    });
    acquired.await.unwrap();
    let mut read = std::pin::pin!(request(&router, path, "obsidian", token, None));
    let body =
        json!({"id":"首页.md","expectedVersion":original["version"],"markdown":"old queued write"});
    let mut save = std::pin::pin!(request(&router, "/api/save", "obsidian", token, Some(body)));

    // Poll the actual router through authorization and into each blocking operation.
    let handles = || Arc::strong_count(&f.library.indexes.lock().unwrap()["obsidian"]);
    let initial = handles();
    assert!(futures_util::poll!(&mut read).is_pending());
    assert!(handles() > initial);
    let with_read = handles();
    assert!(futures_util::poll!(&mut save).is_pending());
    assert!(handles() > with_read);
    for (revision, folders) in [(1, json!([])), (2, folders)] {
        let patch = json!({"expectedRevision":revision,"folders":folders});
        f.library
            .save(serde_json::from_value(patch).unwrap())
            .unwrap();
    }
    release.send(()).unwrap();
    busy.await.unwrap();
    for (status, result) in [read.await, save.await] {
        assert_eq!(status, 400);
        assert!(
            result["message"]
                .as_str()
                .unwrap()
                .contains("授权目录已更新")
        );
    }
    assert_eq!(request(&router, path, "obsidian", token, None).await.0, 401);
    let url = f.library.destination("obsidian").unwrap();
    let fresh = url.split_once("#reader=").unwrap().1;
    assert_ne!(fresh, token);
    assert_eq!(
        request(&router, path, "obsidian", fresh, None).await,
        (200, original)
    );
}

#[test]
fn full_index_accepts_normalized_saves_at_128_mib_and_releases_shrunk_bytes() {
    let dir = tempfile::tempdir().unwrap();
    let vault = dir.path().canonicalize().unwrap();
    let p = crate::web_library::Preferences {
        vault: Some(vault.clone()),
        ..Default::default()
    };
    let block = vec![b'x'; files::MAX_NOTE as usize];
    let crlf = "\u{feff}a\r\n";
    let lf = "x\n";
    for i in 0..15 {
        std::fs::write(vault.join(format!("pad-{i}.md")), &block).unwrap();
    }
    std::fs::write(
        vault.join("pad-last.md"),
        &block[..block.len() - crlf.len() - lf.len()],
    )
    .unwrap();
    std::fs::write(vault.join("crlf.md"), crlf).unwrap();
    std::fs::write(vault.join("lf.md"), lf).unwrap();
    let mut index = Index::default();
    index.refresh(&p).unwrap();
    let saved = index
        .save(&p, "lf.md", &edit::version(lf.as_bytes()), "y\r\n")
        .unwrap();
    assert_eq!(saved["markdown"], "y\n");
    let version = edit::version(crlf.as_bytes());
    let revision = index.revision;
    let error = index.save(&p, "crlf.md", &version, "ab\n").unwrap_err();
    assert!(error.to_string().contains("128 MB"));
    assert_eq!(
        std::fs::read_to_string(vault.join("crlf.md")).unwrap(),
        crlf
    );
    assert_eq!(index.revision, revision);
    index
        .save(&p, "lf.md", saved["version"].as_str().unwrap(), "y")
        .unwrap();
    let saved = index.save(&p, "crlf.md", &version, "ab\n").unwrap();
    assert_eq!(saved["markdown"], "\u{feff}ab\r\n");
    index.refresh(&p).unwrap();
    std::fs::write(vault.join("extra.md"), "z").unwrap();
    let revision = index.revision;
    assert!(
        index
            .refresh(&p)
            .unwrap_err()
            .to_string()
            .contains("128 MB")
    );
    assert_eq!(index.revision, revision);
    assert_eq!(index.note(&p, "crlf.md").unwrap(), saved);
}

#[test]
fn index_refresh_requires_the_same_no_follow_root_before_publication() {
    use std::{os::unix::fs::symlink, path::Path};
    let f = Fixture::new();
    for invalid in [Path::new("/"), Path::new("relative"), &f.vault.join("..")] {
        assert!(files::open_root(invalid).is_err());
    }
    let root = files::open_root(&f.vault).unwrap();
    let moved = f.vault.with_file_name("original");
    std::fs::rename(&f.vault, &moved).unwrap();
    std::fs::create_dir(&f.vault).unwrap();
    std::fs::write(f.vault.join("outside.md"), "outside").unwrap();
    assert!(files::check_root(&f.vault, &root).is_err());
    assert!(files::read_note_at(&root, Path::new("outside.md")).is_err());
    symlink(&f.vault, moved.join("linked")).unwrap();
    symlink(f.vault.join("outside.md"), moved.join("linked.md")).unwrap();
    for invalid in [
        "linked.md",
        "linked/outside.md",
        ".obsidian/秘密.md",
        "../outside.md",
        "/outside.md",
    ] {
        assert!(
            files::read_note_at(&root, Path::new(invalid)).is_err(),
            "{invalid}"
        );
    }
    let alias = moved.with_file_name("alias");
    symlink(&moved, &alias).unwrap();
    assert!(files::check_root(&alias, &root).is_err());
    assert!(files::check_root(&moved, &root).is_ok());
}

#[test]
fn incremental_backlinks_and_search_agree_with_rebuilding_the_live_two_note_graph() {
    let dir = tempfile::tempdir().unwrap();
    let vault = dir.path().canonicalize().unwrap();
    let p = crate::web_library::Preferences {
        vault: Some(vault.clone()),
        ..Default::default()
    };
    let ids = ["a", "b"];
    // 0 means absent. For a live note the two low bits of (state - 1) select links.
    let body = |state: usize| {
        let mut text = format!("value{state}");
        for (i, id) in ids.iter().enumerate() {
            if (state - 1) & (1 << i) != 0 {
                text.push_str(&format!(" [[{id}]] [[{id}]]"));
            }
        }
        text
    };
    // Every ordered pair of five states occurs once as adjacent entries, including no-ops.
    let cycle = [
        0, 0, 1, 0, 2, 0, 3, 0, 4, 1, 1, 2, 1, 3, 1, 4, 2, 2, 3, 2, 4, 3, 3, 4, 4, 0,
    ];
    assert_eq!(
        cycle
            .windows(2)
            .collect::<std::collections::BTreeSet<_>>()
            .len(),
        25
    );
    for peer in 0..5 {
        for target in 0..2 {
            let mut world = [0, 0];
            world[1 - target] = peer;
            for (i, id) in ids.iter().enumerate() {
                let path = vault.join(format!("{id}.md"));
                if world[i] != 0 {
                    std::fs::write(path, body(world[i])).unwrap();
                } else if path.exists() {
                    std::fs::remove_file(path).unwrap();
                }
            }
            let mut index = Index::default();
            index.refresh(&p).unwrap();
            for &next in &cycle[1..] {
                let id = format!("{}.md", ids[target]);
                let path = vault.join(&id);
                match (world[target], next) {
                    (0, 0) => {
                        index.refresh(&p).unwrap();
                    }
                    (_, 0) => {
                        std::fs::remove_file(path).unwrap();
                        index.refresh(&p).unwrap();
                    }
                    (0, _) => {
                        std::fs::write(path, body(next)).unwrap();
                        index.refresh(&p).unwrap();
                    }
                    (old, _) => {
                        index
                            .save(&p, &id, &edit::version(body(old).as_bytes()), &body(next))
                            .unwrap();
                    }
                }
                world[target] = next;
                let live = index.catalog()["notes"]
                    .as_array()
                    .unwrap()
                    .iter()
                    .map(|v| v["id"].as_str().unwrap().to_owned())
                    .collect::<Vec<_>>();
                let expected: Vec<_> = (0..2)
                    .filter(|&i| world[i] != 0)
                    .map(|i| format!("{}.md", ids[i]))
                    .collect();
                assert_eq!(live, expected, "{world:?}");
                for i in 0..2 {
                    if world[i] == 0 {
                        continue;
                    }
                    let source = 1 - i;
                    let note = index.note(&p, &format!("{}.md", ids[i])).unwrap();
                    let backlinks: Vec<_> = note["backlinks"]
                        .as_array()
                        .unwrap()
                        .iter()
                        .map(|v| v["id"].as_str().unwrap())
                        .collect();
                    let edge = world[source] != 0 && (world[source] - 1) & (1 << i) != 0;
                    assert_eq!(
                        backlinks,
                        if edge {
                            vec![format!("{}.md", ids[source])]
                        } else {
                            vec![]
                        },
                        "{world:?} {i}"
                    );
                }
                for value in 1..5 {
                    let hits: Vec<_> = (0..2)
                        .filter(|&i| world[i] == value)
                        .map(|i| format!("{}.md", ids[i]))
                        .collect();
                    let result = index.search(&format!("VALUE{value}"), 0);
                    assert_eq!(result["total"], hits.len());
                    assert_eq!(
                        result["results"]
                            .as_array()
                            .unwrap()
                            .iter()
                            .map(|v| v["id"].as_str().unwrap())
                            .collect::<Vec<_>>(),
                        hits
                    );
                }
            }
        }
    }
}
