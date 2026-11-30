// [INPUT]: 聊天工作目录、提交数量上限及本机 Git 的工作树和本地分支。
// [OUTPUT]: 共用单次 Git 查询时限的分页提交图、工作树状态、提交文件统计和工作树比较。
// [POS]: 只读 Git 数据采集，不依赖聊天查询或 HTTP。
// [PROTOCOL]: 变更时更新此头部，然后检查 AGENTS.md。
use serde::Serialize;
use serde_json::{Value, json};
use std::{
    collections::{BTreeSet, HashMap, hash_map::Entry},
    ffi::OsStr,
    os::unix::ffi::OsStrExt,
    path::Path,
};
use tokio::time::Instant;

mod command;
mod queries;
use command::{GIT_TIMEOUT, capture, git, repository_root};
pub(crate) use queries::{compare, files};

const MAX_LIST_OUTPUT: usize = 4 * 1024 * 1024;

#[derive(Default, Serialize)]
#[serde(rename_all = "camelCase")]
struct Snapshot {
    status: &'static str,
    root: String,
    branch: Option<String>,
    head: Option<String>,
    worktrees: Vec<Worktree>,
    branches: Vec<Branch>,
    commits: Vec<Value>,
    has_more: bool,
}

#[derive(Serialize)]
struct Worktree {
    path: String,
    branch: Option<String>,
    head: Option<String>,
    current: bool,
    ahead: Option<u64>,
    behind: Option<u64>,
}

#[derive(Serialize)]
struct Branch {
    name: String,
    head: String,
}

pub(crate) async fn snapshot(cwd: &Path, limit: usize) -> Value {
    let mut data = Snapshot::default();
    data.status = collect(cwd, limit, &mut data, Instant::now() + GIT_TIMEOUT)
        .await
        .unwrap_or("unavailable");
    json!(data)
}

async fn collect(
    cwd: &Path,
    limit: usize,
    data: &mut Snapshot,
    deadline: Instant,
) -> Option<&'static str> {
    let root = match repository_root(cwd, deadline).await {
        Ok(root) => root,
        Err(status) => return Some(status),
    };
    data.root = root.to_string_lossy().into_owned();
    data.worktrees = worktrees(&root, deadline).await?;
    let current = data.worktrees.iter().find(|tree| tree.current)?;
    data.branch = current.branch.clone();
    data.head = current.head.clone();
    data.branches = branches(&root, deadline).await?;

    // 从同一批已读出的对象 ID 遍历，保留游离 HEAD 和未检出的本地分支。
    let tips: BTreeSet<_> = data
        .worktrees
        .iter()
        .filter_map(|tree| tree.head.as_deref())
        .chain(data.branches.iter().map(|branch| branch.head.as_str()))
        .collect();
    if tips.is_empty() {
        return Some("empty");
    }
    let mut commits = commits(&root, tips, limit, deadline).await?;
    data.has_more = commits.len() > limit;
    commits.truncate(limit);
    data.commits = commits;
    if let Some(head) = data.head.as_deref() {
        set_worktree_counts(&root, head, &mut data.worktrees, deadline).await;
    }
    Some("ready")
}

async fn set_worktree_counts(
    root: &Path,
    current: &str,
    trees: &mut [Worktree],
    deadline: Instant,
) {
    let mut counts = HashMap::from([(current, Some((0, 0)))]);
    for tree in trees {
        let Some(other) = tree.head.as_deref() else {
            continue;
        };
        let comparison = match counts.entry(other) {
            Entry::Occupied(entry) => *entry.get(),
            Entry::Vacant(entry) => {
                *entry.insert(worktree_counts(root, current, other, deadline).await)
            }
        };
        (tree.ahead, tree.behind) = comparison.unzip();
    }
}

async fn worktree_counts(
    root: &Path,
    current: &str,
    other: &str,
    deadline: Instant,
) -> Option<(u64, u64)> {
    let range = format!("{current}...{other}");
    let output = capture(
        root,
        &["rev-list", "--left-right", "--count", &range, "--"],
        64,
        deadline,
    )
    .await?;
    // 左侧仅当前聊天可达，右侧仅该工作树可达。
    let (behind, ahead) = std::str::from_utf8(output.complete()?)
        .ok()?
        .trim_end()
        .split_once('\t')?;
    Some((ahead.parse().ok()?, behind.parse().ok()?))
}

pub(crate) fn object_id(bytes: &[u8]) -> Option<&str> {
    if matches!(bytes.len(), 40 | 64) && bytes.iter().all(u8::is_ascii_hexdigit) {
        std::str::from_utf8(bytes).ok()
    } else {
        None
    }
}

async fn worktrees(root: &Path, deadline: Instant) -> Option<Vec<Worktree>> {
    let listing = capture(
        root,
        &["worktree", "list", "--porcelain", "-z"],
        MAX_LIST_OUTPUT,
        deadline,
    )
    .await?;
    parse_worktrees(root, listing.complete()?, true)
}

fn parse_worktrees(root: &Path, listing: &[u8], include_prunable: bool) -> Option<Vec<Worktree>> {
    let mut fields = listing.split(|&b| b == 0);
    let mut trees = Vec::new();
    while let Some(start) = fields.next().filter(|field| !field.is_empty()) {
        let path = Path::new(OsStr::from_bytes(start.strip_prefix(b"worktree ")?));
        let mut tree = Worktree {
            path: path.to_string_lossy().into_owned(),
            // 两个路径均由 Git 返回。过期工作树的旧路径可能已链接到当前目录。
            current: path == root,
            branch: None,
            head: None,
            ahead: None,
            behind: None,
        };
        let mut bare = false;
        let mut prunable = false;
        for field in fields.by_ref().take_while(|field| !field.is_empty()) {
            if let Some(name) = field.strip_prefix(b"branch refs/heads/") {
                tree.branch = Some(String::from_utf8_lossy(name).into_owned());
            } else if let Some(id) = field.strip_prefix(b"HEAD ") {
                let head = object_id(id)?;
                if !id.iter().all(|&b| b == b'0') {
                    tree.head = Some(head.to_owned());
                }
            } else if field == b"bare" {
                bare = true;
            } else if field == b"prunable" || field.starts_with(b"prunable ") {
                prunable = true;
            }
        }
        if !bare && (include_prunable || !prunable) {
            trees.push(tree);
        }
    }
    Some(trees)
}

async fn branches(root: &Path, deadline: Instant) -> Option<Vec<Branch>> {
    let listing = capture(
        root,
        &[
            "for-each-ref",
            "--sort=refname",
            "--format=%(objectname)%00%(refname:lstrip=2)",
            "refs/heads/",
        ],
        MAX_LIST_OUTPUT,
        deadline,
    )
    .await?;
    listing
        .complete()?
        .split(|&b| b == b'\n')
        .filter(|line| !line.is_empty())
        .map(|line| {
            let mut fields = line.splitn(2, |&b| b == 0);
            Some(Branch {
                head: object_id(fields.next()?)?.to_owned(),
                name: String::from_utf8_lossy(fields.next()?).into_owned(),
            })
        })
        .collect()
}

async fn commits(
    root: &Path,
    tips: BTreeSet<&str>,
    limit: usize,
    deadline: Instant,
) -> Option<Vec<Value>> {
    let mut cmd = git(root);
    cmd.args([
        "rev-list",
        "--topo-order",
        "--no-commit-header",
        "--encoding=UTF-8",
        "--format=%H%x00%P%x00%s%x00%an%x00%ct",
    ]);
    // Git 的 max-count 是有符号整数；极大的 usize 视作读取全部。
    if let Some(count) = limit.checked_add(1).and_then(|n| i32::try_from(n).ok()) {
        cmd.arg(format!("--max-count={count}"));
    }
    cmd.args(["--stdin", "--"]);
    // stdin 只传完整哈希，避免在有大量本地分支时超过系统参数长度上限。
    let mut input = Vec::new();
    for id in tips {
        input.extend_from_slice(id.as_bytes());
        input.push(b'\n');
    }
    let result = command::run(cmd, Some(&input), MAX_LIST_OUTPUT, deadline).await?;
    String::from_utf8_lossy(result.complete()?)
        .lines()
        .map(|line| {
            let mut fields = line.split('\0');
            let id = fields.next()?;
            let parents: Vec<_> = fields.next()?.split_ascii_whitespace().collect();
            let subject = fields.next()?;
            let author = fields.next()?;
            let timestamp: i64 = fields.next()?.parse().ok()?;
            Some(json!({
                "id": id,
                "parents": parents,
                "subject": subject,
                "author": author,
                "timestamp": timestamp
            }))
        })
        .collect()
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::fs;
    use tempfile::tempdir;

    fn run(cwd: &Path, args: &[&str]) -> String {
        let result = git(cwd)
            .env("GIT_AUTHOR_DATE", "1700000000 +0000")
            .env("GIT_COMMITTER_DATE", "1700000060 +0000")
            .args([
                "-c",
                "user.name=测试 Author",
                "-c",
                "user.email=test@example.invalid",
                "-c",
                "core.hooksPath=/dev/null",
                "-c",
                "init.templateDir=",
            ])
            .args(args)
            .output()
            .unwrap();
        assert!(
            result.status.success(),
            "{args:?}: {}",
            String::from_utf8_lossy(&result.stderr)
        );
        String::from_utf8(result.stdout)
            .unwrap()
            .trim_end_matches('\n')
            .to_owned()
    }

    fn init(path: &Path) {
        fs::create_dir_all(path).unwrap();
        run(path, &["init", "-q", "-b", "main"]);
    }

    fn commit(path: &Path, subject: &str) -> String {
        run(path, &["commit", "--allow-empty", "-qm", subject]);
        run(path, &["rev-parse", "HEAD"])
    }

    #[tokio::test]
    async fn stalled_commit_traversal_times_out_and_the_list_can_be_retried() {
        let dir = tempdir().unwrap();
        let repo = dir.path();
        init(repo);
        let head = commit(repo, "slow list");
        let config = repo.join(".git/config");
        let original = repo.join(".git/original-config");
        fs::rename(&config, &original).unwrap();
        assert!(
            std::process::Command::new("/usr/bin/mkfifo")
                .arg(&config)
                .status()
                .unwrap()
                .success()
        );
        // rev-list 会阻塞在读取此测试仓库的配置；整次查询有同一个截止时间。
        let deadline = Instant::now() + std::time::Duration::from_millis(300);
        let stalled = commits(repo, BTreeSet::from([head.as_str()]), 1, deadline);
        assert!(
            tokio::time::timeout(std::time::Duration::from_secs(3), stalled)
                .await
                .unwrap()
                .is_none()
        );
        assert!(Instant::now() >= deadline);
        fs::remove_file(config).unwrap();
        fs::rename(original, repo.join(".git/config")).unwrap();
        assert_eq!(snapshot(repo, 1).await["commits"][0]["id"], head);
    }

    #[tokio::test]
    async fn distinguishes_non_repository_unavailable_and_unborn() {
        let tmp = tempdir().unwrap();
        let root = tmp.path().canonicalize().unwrap();
        assert_eq!(snapshot(&root, 4).await["status"], "notRepository");
        assert_eq!(
            snapshot(&root.join("missing"), 4).await["status"],
            "unavailable"
        );
        let repo = root.join("仓 库\n");
        init(&repo);
        let nested = repo.join("nested");
        fs::create_dir(&nested).unwrap();
        let result = snapshot(&nested, 0).await;
        assert_eq!(
            result,
            json!({
                "status": "empty", "root": repo, "branch": "main", "head": null,
                "worktrees": [{"path": repo, "branch": "main", "head": null, "current": true,
                    "ahead": null, "behind": null}],
                "branches": [], "commits": [], "hasMore": false
            })
        );
        let base = commit(&repo, "base");
        run(&repo, &["checkout", "--orphan", "unborn"]);
        let main = root.join("checkout-main");
        run(&repo, &["worktree", "add", main.to_str().unwrap(), "main"]);
        let result = snapshot(&nested, 8).await;
        assert_eq!(result["status"], "ready");
        assert_eq!(result["branch"], "unborn");
        assert!(result["head"].is_null());
        assert_eq!(result["branches"], json!([{"name": "main", "head": base}]));
        assert_eq!(result["commits"][0]["id"], base);
        for tree in result["worktrees"].as_array().unwrap() {
            assert_eq!(tree.get("ahead"), Some(&Value::Null));
            assert_eq!(tree.get("behind"), Some(&Value::Null));
        }
        let result = snapshot(&main, 1).await;
        let unborn = result["worktrees"]
            .as_array()
            .unwrap()
            .iter()
            .find(|tree| tree["branch"] == "unborn")
            .unwrap();
        assert_eq!(unborn.get("ahead"), Some(&Value::Null));
        assert_eq!(unborn.get("behind"), Some(&Value::Null));
    }

    #[tokio::test]
    async fn includes_all_local_heads_and_detached_worktrees_once() {
        let tmp = tempdir().unwrap();
        let dir = tmp.path().canonicalize().unwrap();
        let main = dir.join("main");
        let twin = dir.join("并行\ncheckout");
        let detached = dir.join("detached");
        init(&main);
        let base = commit(&main, "base");
        run(
            &main,
            &[
                "worktree",
                "add",
                "-b",
                "topic/twin",
                twin.to_str().unwrap(),
                "main",
            ],
        );
        let tree = run(&main, &["rev-parse", "HEAD^{tree}"]);
        let island = run(&main, &["commit-tree", &tree, "-m", "independent root"]);
        run(
            &main,
            &[
                "worktree",
                "add",
                "--detach",
                detached.to_str().unwrap(),
                &island,
            ],
        );
        let topic = run(
            &main,
            &["commit-tree", &tree, "-p", &base, "-m", "unchecked"],
        );
        run(&main, &["branch", "topic/unchecked", &topic]);
        let excluded = run(&main, &["commit-tree", &tree, "-m", "only remote or tag"]);
        run(
            &main,
            &["update-ref", "refs/remotes/origin/other", &excluded],
        );
        run(&main, &["tag", "other", &excluded]);
        let nested = detached.join("nested");
        fs::create_dir(&nested).unwrap();
        let result = snapshot(&nested, 10).await;
        assert_eq!(result["status"], "ready");
        assert_eq!(result["root"], json!(detached));
        assert_eq!(result["head"], island);
        assert!(result["branch"].is_null());
        let trees = result["worktrees"].as_array().unwrap();
        assert_eq!(trees.len(), 3);
        for (path, branch, head, current, ahead, behind) in [
            (&main, Some("main"), &base, false, 1, 1),
            (&twin, Some("topic/twin"), &base, false, 1, 1),
            (&detached, None, &island, true, 0, 0),
        ] {
            assert!(trees.contains(
                &json!({"path": path, "branch": branch, "head": head, "current": current,
                    "ahead": ahead, "behind": behind})
            ));
        }
        assert_eq!(
            result["branches"],
            json!([
                {"name": "main", "head": base}, {"name": "topic/twin", "head": base},
                {"name": "topic/unchecked", "head": topic}
            ])
        );
        let commits = result["commits"].as_array().unwrap();
        let ids: BTreeSet<_> = commits.iter().map(|c| c["id"].as_str().unwrap()).collect();
        assert_eq!(commits.len(), 3);
        assert_eq!(
            ids,
            BTreeSet::from([island.as_str(), base.as_str(), topic.as_str()])
        );
        assert_eq!(snapshot(&twin, 1).await["branch"], "topic/twin");
    }

    #[tokio::test]
    async fn worktree_counts_are_relative_to_the_chat_even_outside_the_commit_page() {
        let tmp = tempdir().unwrap();
        let dir = tmp.path();
        let main = dir.join("main");
        let chat = dir.join("chat");
        init(&main);
        let base = commit(&main, "base");
        run(
            &main,
            &["worktree", "add", "-qb", "chat", chat.to_str().unwrap()],
        );
        commit(&chat, "chat one");
        let chat_head = commit(&chat, "chat two");
        for (name, start) in [("forward", "chat"), ("fork", "main"), ("same", "chat")] {
            run(
                &main,
                &[
                    "worktree",
                    "add",
                    "-qb",
                    name,
                    dir.join(name).to_str().unwrap(),
                    start,
                ],
            );
        }
        commit(&dir.join("forward"), "ahead of chat");
        commit(&dir.join("fork"), "only on fork");
        let result = snapshot(&chat, 1).await;
        assert_eq!(result["status"], "ready");
        assert_eq!(result["head"], chat_head);
        assert_eq!(result["hasMore"], true);
        let page = result["commits"].as_array().unwrap();
        assert_eq!(page.len(), 1);
        assert_ne!(page[0]["id"], base);
        let trees = result["worktrees"].as_array().unwrap();
        for (name, ahead, behind) in [
            ("main", 0, 2),
            ("chat", 0, 0),
            ("forward", 1, 0),
            ("fork", 1, 2),
            ("same", 0, 0),
        ] {
            let tree = trees.iter().find(|tree| tree["branch"] == name).unwrap();
            assert_eq!(tree["ahead"], ahead, "{name} ahead");
            assert_eq!(tree["behind"], behind, "{name} behind");
        }
    }

    #[tokio::test]
    async fn merge_preserves_parent_order_metadata_and_limit_boundaries() {
        let tmp = tempdir().unwrap();
        let repo = tmp.path();
        init(repo);
        let base = commit(repo, "base");
        run(repo, &["checkout", "-qb", "side"]);
        let side = commit(repo, "side");
        run(repo, &["checkout", "-q", "main"]);
        let main = commit(repo, "main");
        let subject = "合并 | side\t<&>";
        run(repo, &["merge", "--no-ff", "-qm", subject, "side"]);
        let head = run(repo, &["rev-parse", "HEAD"]);
        let full = snapshot(repo, usize::MAX).await;
        assert_eq!(full["status"], "ready");
        let all = full["commits"].as_array().unwrap();
        assert_eq!(all.len(), 4);
        assert_eq!(
            all[0],
            json!({"id": head, "parents": [main, side], "subject": subject,
            "author": "测试 Author", "timestamp": 1700000060})
        );
        assert_eq!(all[3]["id"], base);
        assert_eq!(all[3]["parents"], json!([]));
        for (i, child) in all.iter().enumerate() {
            for parent in child["parents"].as_array().unwrap() {
                assert!(all[i + 1..].iter().any(|c| &c["id"] == parent));
            }
        }
        for limit in 0..=5 {
            let result = snapshot(repo, limit).await;
            assert_eq!(result["status"], "ready");
            assert_eq!(result["hasMore"], limit < all.len());
            assert_eq!(
                result["commits"].as_array().unwrap(),
                &all[..limit.min(all.len())]
            );
        }
    }

    #[tokio::test]
    async fn read_preserves_dirty_checkout_and_registered_worktrees() {
        let tmp = tempdir().unwrap();
        let dir = tmp.path().canonicalize().unwrap();
        let repo = dir.join("repo");
        let stale = dir.join("stale");
        init(&repo);
        fs::write(repo.join("tracked"), "original").unwrap();
        run(&repo, &["add", "tracked"]);
        commit(&repo, "base");
        run(
            &repo,
            &["worktree", "add", "-qb", "side", stale.to_str().unwrap()],
        );
        fs::rename(&stale, dir.join("moved")).unwrap();
        std::os::unix::fs::symlink(&repo, &stale).unwrap();
        fs::write(repo.join("tracked"), "dirty").unwrap();

        let watched = [
            "tracked",
            ".git/HEAD",
            ".git/index",
            ".git/refs/heads/main",
            ".git/logs/HEAD",
            ".git/worktrees/stale/gitdir",
        ];
        let read_files = || {
            watched.map(|name| {
                let path = repo.join(name);
                (
                    fs::metadata(&path).unwrap().modified().unwrap(),
                    fs::read(path).unwrap(),
                )
            })
        };
        let before = read_files();
        let result = snapshot(&stale, 1).await;
        assert_eq!(result["status"], "ready");
        assert_eq!(result["root"], json!(repo));
        let current: Vec<_> = result["worktrees"]
            .as_array()
            .unwrap()
            .iter()
            .filter(|tree| tree["current"] == true)
            .collect();
        assert_eq!(current.len(), 1);
        assert_eq!(current[0]["branch"], "main");
        assert_eq!(read_files(), before);
    }

    #[tokio::test]
    async fn missing_local_object_stays_unavailable_and_is_never_fetched() {
        let tmp = tempdir().unwrap();
        let repo = tmp.path().join("checkout");
        let origin = tmp.path().join("origin");
        init(&repo);
        init(&origin);
        let id = commit(&repo, "promised");
        assert_eq!(commit(&origin, "promised"), id);
        let other = tmp.path().join("other");
        run(
            &repo,
            &["worktree", "add", "--detach", other.to_str().unwrap()],
        );
        let other_head = commit(&other, "other head");
        run(
            &repo,
            &["remote", "add", "origin", origin.to_str().unwrap()],
        );
        run(&repo, &["config", "remote.origin.promisor", "true"]);
        run(&repo, &["config", "protocol.file.allow", "always"]);
        let object = repo.join(".git/objects").join(&id[..2]).join(&id[2..]);
        fs::remove_file(&object).unwrap();
        let deadline = Instant::now() + GIT_TIMEOUT;
        let mut trees = worktrees(&other.canonicalize().unwrap(), deadline)
            .await
            .unwrap();
        set_worktree_counts(&other, &other_head, &mut trees, deadline).await;
        let missing = trees
            .iter()
            .find(|tree| tree.branch.as_deref() == Some("main"))
            .unwrap();
        assert_eq!((missing.ahead, missing.behind), (None, None));
        let result = snapshot(&repo, 4).await;
        assert_eq!(result["status"], "unavailable");
        assert!(result["commits"].as_array().unwrap().is_empty());
        assert!(!object.exists());
        assert_eq!(
            fs::read_dir(repo.join(".git/objects/pack"))
                .unwrap()
                .count(),
            0
        );
        assert!(!repo.join(".git/FETCH_HEAD").exists());
    }

    #[tokio::test]
    async fn files_use_empty_tree_and_first_parent_with_raw_paths() {
        let tmp = tempdir().unwrap();
        let repo = tmp.path();
        init(repo);
        let raw_path = "工具 \t改\n.txt";
        fs::write(repo.join(raw_path), "line one\nline two\n").unwrap();
        fs::write(repo.join("image.bin"), b"a\0b").unwrap();
        run(repo, &["add", "--", "."]);
        let root = commit(repo, "root");
        let stats = files(repo, &root).await;
        assert_eq!(stats["status"], "ready");
        assert_eq!(stats["truncated"], false);
        let rows = stats["files"].as_array().unwrap();
        assert_eq!(rows.len(), 2);
        assert!(rows.contains(&json!({"path":raw_path,"added":2,"deleted":0})));
        assert!(rows.contains(&json!({"path":"image.bin","added":null,"deleted":null})));

        run(repo, &["checkout", "-qb", "side"]);
        fs::write(repo.join(raw_path), "line one\nreplacement\nextra\n").unwrap();
        run(repo, &["add", "--", "."]);
        commit(repo, "side change");
        run(repo, &["checkout", "-q", "main"]);
        fs::write(repo.join("main-only"), "main\n").unwrap();
        run(repo, &["add", "--", "."]);
        commit(repo, "main change");
        run(repo, &["merge", "--no-ff", "-qm", "merge", "side"]);
        let merge = run(repo, &["rev-parse", "HEAD"]);
        assert_eq!(
            files(repo, &merge.to_ascii_uppercase()).await,
            json!({
                "status":"ready",
                "files":[{"path":raw_path,"added":2,"deleted":1}],
                "truncated":false
            })
        );
        let tree = run(repo, &["rev-parse", "HEAD^{tree}"]);
        let blob = run(repo, &["rev-parse", "HEAD:main-only"]);
        run(repo, &["tag", "-am", "annotated", "tag"]);
        let tag = run(repo, &["rev-parse", "refs/tags/tag"]);
        for not_a_commit in [tree, blob, tag, "0".repeat(40), "a".repeat(64)] {
            assert_eq!(files(repo, &not_a_commit).await["status"], "unavailable");
        }
    }

    #[tokio::test]
    async fn file_rows_are_capped() {
        let tmp = tempdir().unwrap();
        let repo = tmp.path();
        init(repo);
        for index in 0..501 {
            fs::write(repo.join(format!("file-{index:03}")), "new\n").unwrap();
        }
        run(repo, &["add", "--", "."]);
        let id = commit(repo, "many files");
        let stats = files(repo, &id).await;
        assert_eq!(stats["status"], "ready");
        assert_eq!(stats["files"].as_array().unwrap().len(), 500);
        assert_eq!(stats["truncated"], true);
    }

    #[tokio::test]
    async fn compare_requires_current_and_live_worktree_heads_and_caps_each_side() {
        let tmp = tempdir().unwrap();
        let main = tmp.path().join("main");
        let other = tmp.path().join("other");
        init(&main);
        let common = commit(&main, "shared");
        run(
            &main,
            &[
                "worktree",
                "add",
                "--detach",
                other.to_str().unwrap(),
                &common,
            ],
        );
        let tree = run(&main, &["rev-parse", "HEAD^{tree}"]);
        // Import the same 52 empty commits into the real repository in one Git process.
        let mut stream = String::new();
        for index in 1..=52 {
            use std::fmt::Write;
            let subject = format!("main {index}\n");
            writeln!(stream, "commit refs/heads/main").unwrap();
            writeln!(
                stream,
                "author 测试 Author <test@example.invalid> 1700000000 +0000"
            )
            .unwrap();
            writeln!(
                stream,
                "committer 测试 Author <test@example.invalid> 1700000060 +0000"
            )
            .unwrap();
            write!(stream, "data {}\n{subject}", subject.len()).unwrap();
            if index == 1 {
                writeln!(stream, "from {common}").unwrap();
            }
        }
        let mut import = git(&main);
        import.args(["fast-import", "--quiet"]);
        let mut child = import.stdin(std::process::Stdio::piped()).spawn().unwrap();
        std::io::Write::write_all(&mut child.stdin.take().unwrap(), stream.as_bytes()).unwrap();
        assert!(child.wait().unwrap().success());
        let base = run(&main, &["rev-parse", "HEAD"]);
        let first = commit(&other, "旁支 \t<&>");
        let tip = commit(&other, "other tip");
        let branch_only = run(
            &main,
            &["commit-tree", &tree, "-p", &common, "-m", "branch only"],
        );
        run(&main, &["branch", "branch-only", &branch_only]);

        let result = compare(&main, &base.to_ascii_uppercase(), &tip).await;
        assert_eq!(result["status"], "ready");
        assert_eq!(
            result["baseOnly"][0],
            json!({"id":base,"subject":"main 52"})
        );
        assert_eq!(result["baseOnly"][49]["subject"], "main 3");
        assert_eq!(result["baseOnly"].as_array().unwrap().len(), 50);
        assert_eq!(result["baseMore"], true);
        assert_eq!(result["otherMore"], false);
        assert_eq!(
            result["otherOnly"],
            json!([{"id":tip,"subject":"other tip"},{"id":first,"subject":"旁支 \t<&>"}])
        );
        let reverse = compare(&other, &tip, &base).await;
        assert_eq!(reverse["baseOnly"], result["otherOnly"]);
        assert_eq!(reverse["otherOnly"], result["baseOnly"]);
        assert_eq!(reverse["baseMore"], false);
        assert_eq!(reverse["otherMore"], true);
        assert_eq!(
            compare(&main, &base, &base).await,
            json!({"status":"ready","baseOnly":[],"otherOnly":[],"baseMore":false,"otherMore":false})
        );

        for (left, right) in [
            (&tip, &base),
            (&common, &tip),
            (&base, &branch_only),
            (&base, &first),
        ] {
            assert_eq!(compare(&main, left, right).await["status"], "unavailable");
        }
        fs::rename(&other, tmp.path().join("moved")).unwrap();
        assert_eq!(compare(&main, &base, &tip).await["status"], "unavailable");
    }

    #[tokio::test]
    async fn details_distinguish_non_repositories() {
        let tmp = tempdir().unwrap();
        let repo = tmp.path();
        let unknown = "a".repeat(40);
        assert_eq!(files(repo, &unknown).await["status"], "notRepository");
        assert_eq!(
            compare(repo, &unknown, &unknown).await["status"],
            "notRepository"
        );
    }

    #[tokio::test]
    async fn shallow_files_require_the_real_first_parent_but_allow_true_roots() {
        let tmp = tempdir().unwrap();
        let origin = tmp.path().join("origin");
        let shallow = tmp.path().join("shallow");
        init(&origin);
        let add = |text| {
            fs::write(origin.join("file"), text).unwrap();
            run(&origin, &["add", "file"]);
        };
        add("first\n");
        let original_root = commit(&origin, "original root");
        add("first\nsecond\n");
        let boundary = commit(&origin, "shallow boundary");
        add("first\nsecond\nthird\n");
        let head = commit(&origin, &"long subject ".repeat(80));
        let result = git(tmp.path())
            .env("GIT_ALLOW_PROTOCOL", "file")
            .args(["clone", "-q", "--depth=2", "--no-local", "--"])
            .arg(&origin)
            .arg(&shallow)
            .output()
            .unwrap();
        assert!(
            result.status.success(),
            "{}",
            String::from_utf8_lossy(&result.stderr)
        );
        assert_eq!(
            run(&shallow, &["rev-parse", "--is-shallow-repository"]),
            "true"
        );
        assert!(
            !git(&shallow)
                .args(["cat-file", "-e", &original_root])
                .status()
                .unwrap()
                .success()
        );

        assert_eq!(
            files(&shallow, &head).await,
            json!({"status":"ready","files":[{"path":"file","added":1,"deleted":0}],"truncated":false})
        );
        assert_eq!(files(&shallow, &boundary).await["status"], "unavailable");
        let tree = run(&shallow, &["rev-parse", "HEAD^{tree}"]);
        let true_root = run(&shallow, &["commit-tree", &tree, "-m", "a true local root"]);
        assert_eq!(
            files(&shallow, &true_root).await,
            json!({"status":"ready","files":[{"path":"file","added":3,"deleted":0}],"truncated":false})
        );
        assert_eq!(
            compare(&shallow, &head, &head).await["status"],
            "unavailable"
        );
    }
}
