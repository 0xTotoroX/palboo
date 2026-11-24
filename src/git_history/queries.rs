// [INPUT]: 已核验的聊天目录、完整提交 ID 或工作树 HEAD 对。
// [OUTPUT]: 有界的只读提交文件统计与工作树对称差，或安全的失败状态。
// [POS]: 复用 git_history 的 Git 环境和工作树解析，不依赖宿主或 HTTP。
// [PROTOCOL]: 变更时更新此头部，然后检查 AGENTS.md。
use super::{git, object_id, parse_worktrees};
use serde_json::{Value, json};
use std::{
    ffi::OsStr,
    os::unix::ffi::OsStrExt,
    path::{Path, PathBuf},
    process::Stdio,
    time::Duration,
};
use tokio::{
    io::{AsyncRead, AsyncReadExt},
    time::{Instant, timeout_at},
};

const GIT_TIMEOUT: Duration = Duration::from_secs(5);
const MAX_OUTPUT: usize = 512 * 1024;
const MAX_FILES: usize = 500;
const MAX_COMMITS: usize = 50;

struct Captured {
    stdout: Vec<u8>,
    stderr: Vec<u8>,
    success: bool,
    truncated: bool,
}

impl Captured {
    fn complete(&self) -> Option<&[u8]> {
        (self.success && !self.truncated).then_some(&self.stdout)
    }

    fn records(&self) -> Option<impl Iterator<Item = &[u8]>> {
        if !self.success && !self.truncated {
            return None;
        }
        let end = self
            .stdout
            .iter()
            .rposition(|&b| b == 0)
            .map_or(0, |i| i + 1);
        if end != self.stdout.len() && !self.truncated {
            return None;
        }
        Some(
            self.stdout[..end]
                .split_inclusive(|&b| b == 0)
                .map(|row| &row[..row.len() - 1]),
        )
    }
}

async fn prefix(reader: impl AsyncRead + Unpin, max: usize) -> std::io::Result<Vec<u8>> {
    let mut bytes = Vec::new();
    reader.take(max as u64).read_to_end(&mut bytes).await?;
    Ok(bytes)
}

async fn capture(cwd: &Path, args: &[&str], max: usize, deadline: Instant) -> Option<Captured> {
    if Instant::now() >= deadline {
        return None;
    }
    let mut child = tokio::process::Command::from(git(cwd))
        .args(args)
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .kill_on_drop(true)
        .spawn()
        .ok()?;
    let stdout = child.stdout.take()?;
    let stderr = child.stderr.take()?;
    timeout_at(deadline, async {
        let (mut stdout, stderr) =
            tokio::try_join!(prefix(stdout, max + 1), prefix(stderr, 4096)).ok()?;
        let truncated = stdout.len() > max;
        if truncated {
            stdout.truncate(max);
            let _ = child.start_kill();
        }
        let success = child.wait().await.ok()?.success();
        Some(Captured {
            stdout,
            stderr,
            success,
            truncated,
        })
    })
    .await
    .ok()?
}

struct Repository {
    root: PathBuf,
    oid_len: usize,
    shallow: bool,
}

async fn repository(cwd: &Path, deadline: Instant) -> Result<Repository, &'static str> {
    let result = capture(cwd, &["rev-parse", "--show-toplevel"], 65_536, deadline)
        .await
        .ok_or("unavailable")?;
    if !result.success && result.stderr.starts_with(b"fatal: not a git repository (") {
        return Err("notRepository");
    }
    let path = result
        .complete()
        .and_then(|raw| raw.strip_suffix(b"\n"))
        .ok_or("unavailable")?;
    let root = PathBuf::from(OsStr::from_bytes(path));
    if !root.is_absolute() {
        return Err("unavailable");
    }
    let format = capture(
        &root,
        &[
            "rev-parse",
            "--is-shallow-repository",
            "--show-object-format",
        ],
        64,
        deadline,
    )
    .await
    .ok_or("unavailable")?;
    let info = format.complete().ok_or("unavailable")?;
    let (shallow, format) = if let Some(rest) = info.strip_prefix(b"true\n") {
        (true, rest)
    } else {
        (false, info.strip_prefix(b"false\n").ok_or("unavailable")?)
    };
    let oid_len = match format {
        b"sha1\n" => 40,
        b"sha256\n" => 64,
        _ => return Err("unavailable"),
    };
    Ok(Repository {
        root,
        oid_len,
        shallow,
    })
}

pub(crate) async fn files(cwd: &Path, commit: &str) -> Value {
    let deadline = Instant::now() + GIT_TIMEOUT;
    let repo = match repository(cwd, deadline).await {
        Ok(repository) => repository,
        Err(status) => return json!({"status":status}),
    };
    commit_files(&repo.root, commit, repo.oid_len, deadline)
        .await
        .unwrap_or_else(|| json!({"status":"unavailable"}))
}

async fn commit_files(
    root: &Path,
    commit: &str,
    oid_len: usize,
    deadline: Instant,
) -> Option<Value> {
    if commit.len() != oid_len || object_id(commit.as_bytes()).is_none() {
        return None;
    }
    let object_type = capture(root, &["cat-file", "-t", commit], 128, deadline).await?;
    if object_type.complete()? != b"commit\n" {
        return None;
    }
    // 只读原始提交头。版本遍历会隐藏浅边界的父提交，误将它当作根。
    let header = capture(root, &["cat-file", "-p", commit], 512, deadline).await?;
    let parent = first_parent(&header, oid_len)?;
    let mut args = vec![
        "diff-tree",
        "--no-commit-id",
        "--root",
        "-r",
        "--numstat",
        "-z",
        "--no-renames",
        "--no-ext-diff",
        "--no-textconv",
        "--no-color",
        "--submodule=short",
        "--ignore-submodules=none",
        "-O/dev/null",
    ];
    if let Some(parent) = parent {
        args.push(parent);
    }
    args.extend([commit, "--"]);
    let result = capture(root, &args, MAX_OUTPUT, deadline).await?;
    let mut rows = result.records()?;
    let files: Vec<_> = rows
        .by_ref()
        .take(MAX_FILES)
        .map(file_row)
        .collect::<Option<_>>()?;
    let truncated = result.truncated || rows.next().is_some();
    Some(json!({"status":"ready","files":files,"truncated":truncated}))
}

fn first_parent(header: &Captured, oid_len: usize) -> Option<Option<&str>> {
    if !header.success && !header.truncated {
        return None;
    }
    let mut lines = header.stdout.splitn(3, |&b| b == b'\n');
    let tree = lines.next()?.strip_prefix(b"tree ")?;
    if tree.len() != oid_len || object_id(tree).is_none() {
        return None;
    }
    let next = lines.next()?;
    if let Some(parent) = next.strip_prefix(b"parent ") {
        lines.next()?;
        if parent.len() != oid_len {
            return None;
        }
        return object_id(parent).map(Some);
    }
    next.starts_with(b"author ").then_some(None)
}

fn file_row(row: &[u8]) -> Option<Value> {
    let mut fields = row.splitn(3, |&b| b == b'\t');
    let count = |field: &[u8]| match field {
        b"-" => Some(None),
        _ => std::str::from_utf8(field)
            .ok()?
            .parse::<u64>()
            .ok()
            .map(Some),
    };
    let added = count(fields.next()?)?;
    let deleted = count(fields.next()?)?;
    let path = String::from_utf8_lossy(fields.next()?);
    Some(json!({"path":path,"added":added,"deleted":deleted}))
}

pub(crate) async fn compare(cwd: &Path, base: &str, other: &str) -> Value {
    let deadline = Instant::now() + GIT_TIMEOUT;
    let repo = match repository(cwd, deadline).await {
        Ok(repository) => repository,
        Err(status) => return json!({"status":status}),
    };
    // 浅历史无法保证找到完整的共同祖先及对称差。
    if repo.shallow {
        return json!({"status":"unavailable"});
    }
    compare_heads(&repo.root, base, other, repo.oid_len, deadline)
        .await
        .unwrap_or_else(|| json!({"status":"unavailable"}))
}

async fn compare_heads(
    root: &Path,
    base: &str,
    other: &str,
    oid_len: usize,
    deadline: Instant,
) -> Option<Value> {
    if [base, other]
        .into_iter()
        .any(|id| id.len() != oid_len || object_id(id.as_bytes()).is_none())
        || !worktree_heads_match(root, base, other, deadline).await?
    {
        return None;
    }

    let range = format!("{base}...{other}");
    let (base_only, other_only) = tokio::join!(
        only_commits(root, &range, "--left-only", deadline),
        only_commits(root, &range, "--right-only", deadline),
    );
    let (base_only, base_more) = base_only?;
    let (other_only, other_more) = other_only?;
    if !worktree_heads_match(root, base, other, deadline).await? {
        return None;
    }
    Some(json!({
        "status":"ready",
        "baseOnly":base_only,
        "otherOnly":other_only,
        "baseMore":base_more,
        "otherMore":other_more
    }))
}

async fn worktree_heads_match(
    root: &Path,
    base: &str,
    other: &str,
    deadline: Instant,
) -> Option<bool> {
    let raw = capture(
        root,
        &["worktree", "list", "--porcelain", "-z"],
        MAX_OUTPUT,
        deadline,
    )
    .await?;
    let trees = parse_worktrees(root, raw.complete()?, false)?;
    let has_head = |head: Option<&str>, id: &str| head.is_some_and(|h| h.eq_ignore_ascii_case(id));
    Some(
        trees
            .iter()
            .any(|tree| tree.current && has_head(tree.head.as_deref(), base))
            && trees
                .iter()
                .any(|tree| has_head(tree.head.as_deref(), other)),
    )
}

async fn only_commits(
    root: &Path,
    range: &str,
    side: &str,
    deadline: Instant,
) -> Option<(Vec<Value>, bool)> {
    let limit = format!("--max-count={}", MAX_COMMITS + 1);
    let result = capture(
        root,
        &[
            "log",
            side,
            "--topo-order",
            &limit,
            "--format=%H%x00%s",
            "--encoding=UTF-8",
            "--no-notes",
            "--no-decorate",
            "--no-show-signature",
            "--no-color",
            "-z",
            range,
            "--",
        ],
        MAX_OUTPUT,
        deadline,
    )
    .await?;
    let mut fields = result.records()?;
    let mut commits = Vec::new();
    for _ in 0..MAX_COMMITS {
        let Some(id) = fields.next() else { break };
        let Some(subject) = fields.next() else {
            if result.truncated {
                break;
            }
            return None;
        };
        commits.push(json!({"id":object_id(id)?,"subject":String::from_utf8_lossy(subject)}));
    }
    Some((commits, result.truncated || fields.next().is_some()))
}
