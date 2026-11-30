// [INPUT]: Authorized vault files and CommonMark/Obsidian links parsed without executing HTML.
// [OUTPUT]: Lazy bounded search cache, link resolution and incremental save backlinks, on-demand workbook and text reads.
// [POS]: In-memory derived state; refreshed explicitly/on reader focus, never persisted into the vault.
// [PROTOCOL]: 变更时更新此头部，然后检查 AGENTS.md。
use super::{edit, files, spreadsheet};
use crate::web_library::Preferences;
use anyhow::{Context, Result, ensure};
use pulldown_cmark::{Event, Options, Parser, Tag};
use serde_json::{Value, json};
use std::{
    borrow::Cow,
    collections::{BTreeMap, BTreeSet},
    os::unix::fs::MetadataExt,
    path::{Path, PathBuf},
    sync::Arc,
};

// Lowercasing can expand one source character (e.g. İ). Map the matched byte
// back to the original text, and only copy the excerpt for the requested page.
fn search_snippet(source: &str, folded_offset: usize) -> String {
    let mut folded_bytes = 0;
    let position = source
        .chars()
        .take_while(|ch| {
            folded_bytes += ch.to_lowercase().map(char::len_utf8).sum::<usize>();
            folded_bytes <= folded_offset
        })
        .count();
    source
        .chars()
        .skip(position.saturating_sub(35))
        .take(150)
        .collect()
}

// Case-folded text is derived. Larger vaults still search every uncached note.
const MAX_INDEX_TEXT: usize = 128 * 1024 * 1024;
const SEARCH_CACHE_BYTES: usize = 16 * 1024 * 1024;

#[derive(Clone, PartialEq, Eq)]
struct FileStamp {
    device: u64,
    inode: u64,
    len: u64,
    modified: (i64, i64),
    changed: (i64, i64),
}
impl From<&std::fs::Metadata> for FileStamp {
    fn from(m: &std::fs::Metadata) -> Self {
        Self {
            device: m.dev(),
            inode: m.ino(),
            len: m.len(),
            modified: (m.mtime(), m.mtime_nsec()),
            changed: (m.ctime(), m.ctime_nsec()),
        }
    }
}
#[derive(Clone)]
struct Note {
    title: String,
    text: Arc<str>,
    folded: Option<Arc<str>>,
    links: Arc<[String]>,
    stamp: Option<FileStamp>,
}
impl Note {
    fn match_offset(
        &mut self,
        words: &[&str],
        name: &str,
        cached_bytes: &mut usize,
    ) -> Option<usize> {
        let Some((first, rest)) = words.split_first() else {
            return Some(0);
        };
        // On a cache miss beyond the budget, an early hit for the first word fixes the
        // snippet offset. End at a newline so Unicode lowercasing has the same context.
        if self.folded.is_none()
            && self.text.len() > SEARCH_CACHE_BYTES - *cached_bytes
            && let Some(start) = self.text.as_bytes().get(..512)
            && let Some(end) = start.iter().rposition(|&byte| byte == b'\n')
        {
            let prefix = self.text[..end].to_lowercase();
            if let Some(hit) = prefix.find(first)
                && rest
                    .iter()
                    .all(|word| name.contains(word) || prefix.contains(word))
            {
                return Some(hit);
            }
        }
        let text = self.search_text(cached_bytes);
        if words
            .iter()
            .all(|word| name.contains(word) || text.contains(word))
        {
            Some(words.iter().find_map(|word| text.find(word)).unwrap_or(0))
        } else {
            None
        }
    }
    fn search_text(&mut self, cached_bytes: &mut usize) -> Cow<'_, str> {
        if self.folded.is_none() {
            let folded = self.text.to_lowercase();
            if folded.len() > SEARCH_CACHE_BYTES - *cached_bytes {
                return Cow::Owned(folded);
            }
            *cached_bytes += folded.len();
            self.folded = Some(folded.into());
        }
        Cow::Borrowed(self.folded.as_ref().unwrap())
    }
}
#[derive(Clone, Copy, PartialEq, Eq)]
enum DocumentKind {
    Spreadsheet,
    Text,
}
impl DocumentKind {
    fn from_path(path: &Path) -> Option<Self> {
        if spreadsheet::supported(path) {
            Some(Self::Spreadsheet)
        } else if ["json", "jsonl", "txt", "log", "srt", "vtt"]
            .iter()
            .any(|ext| {
                path.extension()
                    .is_some_and(|value| value.eq_ignore_ascii_case(ext))
            })
        {
            Some(Self::Text)
        } else {
            None
        }
    }
    fn name(self) -> &'static str {
        match self {
            Self::Spreadsheet => "spreadsheet",
            Self::Text => "text",
        }
    }
}
struct Document {
    title: String,
    kind: DocumentKind,
}
#[derive(Default)]
pub struct Index {
    vault: Option<PathBuf>,
    notes: BTreeMap<String, Note>,
    documents: BTreeMap<String, Document>,
    names: BTreeMap<String, Vec<String>>,
    images: Vec<PathBuf>,
    backlinks: BTreeMap<String, BTreeSet<String>>,
    text_bytes: usize,
    folded_bytes: usize,
    pub skipped: usize,
    pub revision: u64,
}
pub fn decode(value: &str) -> Result<String> {
    let mut bytes = Vec::new();
    let input = value.as_bytes();
    let mut i = 0;
    while i < input.len() {
        if input[i] == b'%'
            && i + 2 < input.len()
            && let Ok(hex) = std::str::from_utf8(&input[i + 1..i + 3])
            && let Ok(byte) = u8::from_str_radix(hex, 16)
        {
            bytes.push(byte);
            i += 3;
            continue;
        }
        bytes.push(input[i]);
        i += 1;
    }
    let text = String::from_utf8(bytes)?;
    ensure!(!text.chars().any(char::is_control), "链接无效");
    Ok(text)
}
fn walk(root: &Path, files: &mut Vec<PathBuf>) -> Result<()> {
    for entry in std::fs::read_dir(root).context("无法读取授权目录")? {
        let entry = entry?;
        if entry.file_name().as_encoded_bytes().starts_with(b".") {
            continue;
        }
        let kind = entry.file_type()?;
        if kind.is_symlink() {
            continue;
        }
        if kind.is_dir() {
            walk(&entry.path(), files)?;
        } else if kind.is_file() {
            files.push(entry.path());
            ensure!(files.len() <= 100_000, "目录文件过多，请选择更小的笔记目录");
        }
    }
    Ok(())
}
fn links(text: &str) -> Vec<String> {
    Parser::new_ext(
        text,
        Options::ENABLE_WIKILINKS | Options::ENABLE_YAML_STYLE_METADATA_BLOCKS,
    )
    .filter_map(|event| match event {
        Event::Start(Tag::Link { dest_url, .. } | Tag::Image { dest_url, .. }) => {
            Some(dest_url.into_string())
        }
        _ => None,
    })
    .collect()
}
fn without_md(value: &str) -> &str {
    if value
        .as_bytes()
        .last_chunk::<3>()
        .is_some_and(|suffix| suffix.eq_ignore_ascii_case(b".md"))
    {
        &value[..value.len() - 3]
    } else {
        value
    }
}
impl Index {
    pub fn refresh(&mut self, preferences: &Preferences) -> Result<()> {
        let vault = preferences
            .vault
            .as_ref()
            .context("尚未选择 Obsidian 笔记库")?;
        let root = files::open_root(vault)?;
        let mut paths = Vec::new();
        walk(vault, &mut paths)?;
        paths.sort();
        let mut notes = BTreeMap::new();
        let mut documents = BTreeMap::new();
        let mut images = Vec::new();
        let mut skipped = 0;
        let mut total = 0usize;
        let mut folded_bytes = 0;
        let mut links_changed = false;
        for path in paths {
            if let Some(kind) = DocumentKind::from_path(&path) {
                documents.insert(
                    path.strip_prefix(vault)?.to_string_lossy().into_owned(),
                    Document {
                        title: path
                            .file_name()
                            .unwrap_or_default()
                            .to_string_lossy()
                            .into_owned(),
                        kind,
                    },
                );
                continue;
            }
            if files::image_type(&path).is_some() {
                images.push(path);
                continue;
            }
            if !path
                .extension()
                .is_some_and(|e| e.eq_ignore_ascii_case("md"))
            {
                continue;
            }
            let relative = path.strip_prefix(vault)?;
            let id = relative.to_string_lossy().into_owned();
            let previous = self
                .notes
                .get(&id)
                .filter(|_| self.vault.as_ref() == Some(vault));
            let note = if let Some(old) = previous
                && let Some(stamp) = &old.stamp
                && stamp == &FileStamp::from(&std::fs::symlink_metadata(&path)?)
            {
                old.clone()
            } else {
                let Ok((text, metadata)) = files::read_note_at(&root, relative) else {
                    skipped += 1;
                    continue;
                };
                let links: Arc<[String]> = links(&text).into();
                links_changed |= previous.is_none_or(|old| old.links != links);
                Note {
                    title: path
                        .file_stem()
                        .unwrap_or_default()
                        .to_string_lossy()
                        .into(),
                    links,
                    text: text.into(),
                    folded: None,
                    stamp: Some(FileStamp::from(&metadata)),
                }
            };
            total += note.text.len();
            ensure!(
                total <= MAX_INDEX_TEXT,
                "笔记正文超过 128 MB 索引上限，请选择较小的目录"
            );
            folded_bytes += note.folded.as_ref().map_or(0, |text| text.len());
            notes.insert(id, note);
        }
        for root in &preferences.attachments {
            let mut paths = Vec::new();
            walk(root, &mut paths)?;
            images.extend(paths.into_iter().filter(|p| files::image_type(p).is_some()));
        }
        images.sort_unstable();
        images.dedup();
        files::check_root(vault, &root)?;
        let targets_changed = self.vault.as_ref() != Some(vault)
            || !self.notes.keys().eq(notes.keys())
            || !self.documents.keys().eq(documents.keys());
        if targets_changed {
            let mut names = BTreeMap::<String, Vec<String>>::new();
            for id in notes.keys().chain(documents.keys()) {
                let parts: Vec<_> = without_md(id).split('/').collect();
                for i in 0..parts.len() {
                    names
                        .entry(parts[i..].join("/").to_lowercase())
                        .or_default()
                        .push(id.clone());
                }
            }
            self.names = names;
        }
        self.vault = Some(vault.clone());
        self.notes = notes;
        self.documents = documents;
        self.images = images;
        self.text_bytes = total;
        self.folded_bytes = folded_bytes;
        self.skipped = skipped;
        self.revision += 1;
        if targets_changed || links_changed {
            self.rebuild_backlinks();
        }
        Ok(())
    }
    fn linked_targets(&self, id: &str, links: &[String]) -> BTreeSet<String> {
        links
            .iter()
            .filter_map(|link| {
                let (mut candidates, _) = self.resolve(id, link).ok()?;
                (candidates.len() == 1 && candidates[0] != id).then(|| candidates.pop().unwrap())
            })
            .collect()
    }
    fn rebuild_backlinks(&mut self) {
        let mut backlinks = BTreeMap::<String, BTreeSet<String>>::new();
        for (id, note) in &self.notes {
            for target in self.linked_targets(id, &note.links) {
                backlinks.entry(target).or_default().insert(id.clone());
            }
        }
        self.backlinks = backlinks;
    }
    pub fn ready(&self, p: &Preferences) -> bool {
        self.vault == p.vault && self.vault.is_some()
    }
    pub fn catalog(&self) -> Value {
        json!({"name":self.vault.as_ref().and_then(|p|p.file_name()).map(|s|s.to_string_lossy()),"revision":self.revision,"skipped":self.skipped,"notes":self.notes.keys().chain(self.documents.keys()).map(|id|self.summary(id)).collect::<Vec<_>>()})
    }
    pub fn summary(&self, id: &str) -> Value {
        let document = self.documents.get(id);
        let title = self
            .notes
            .get(id)
            .map(|n| &n.title)
            .or_else(|| document.map(|d| &d.title));
        let kind = document.map_or("markdown", |d| d.kind.name());
        json!({"id": id, "title": title, "kind": kind})
    }
    pub fn preview(&self, from: &str, target: &str) -> Result<Value> {
        let (candidates, anchor) = self.resolve(from, target)?;
        let excerpt = if candidates.len() == 1 {
            self.notes
                .get(&candidates[0])
                .map(|note| super::preview::excerpt(&note.text, &anchor))
        } else {
            None
        };
        Ok(json!({
            "candidates": candidates.iter().take(8).map(|id| self.summary(id)).collect::<Vec<_>>(),
            "total": candidates.len(), "anchor": anchor, "excerpt": excerpt
        }))
    }
    pub fn search(&mut self, query: &str, offset: usize) -> Value {
        let query = query.trim().to_lowercase();
        let words: Vec<_> = query.split_whitespace().collect();
        let mut matches = Vec::new();
        for (id, note) in &mut self.notes {
            let title = note.title.to_lowercase();
            let name = format!("{title} {}", id.to_lowercase());
            if let Some(hit) = note.match_offset(&words, &name, &mut self.folded_bytes) {
                let rank = if words.iter().all(|word| name.contains(word)) {
                    usize::from(!title.starts_with(&query))
                } else {
                    2
                };
                matches.push((
                    (rank, 0, id),
                    "markdown",
                    &note.title,
                    Some((note.text.as_ref(), hit)),
                ));
            }
        }
        for (id, document) in &self.documents {
            let title = document.title.to_lowercase();
            let name = format!("{title} {}", id.to_lowercase());
            if words.iter().all(|word| name.contains(word)) {
                matches.push((
                    (usize::from(!title.starts_with(&query)), 1, id),
                    document.kind.name(),
                    &document.title,
                    None,
                ));
            }
        }
        // Match the catalog's stable title-first ordering used by instant search.
        matches.sort_by_key(|entry| entry.0);
        let results: Vec<_> = matches
            .iter()
            .skip(offset)
            .take(50)
            .map(|((_, _, id), kind, title, body)| {
                let snippet =
                    body.map_or_else(String::new, |(source, hit)| search_snippet(source, hit));
                json!({"id":id,"title":title,"kind":kind,"snippet":snippet})
            })
            .collect();
        json!({ "total": matches.len(), "offset": offset, "results": results })
    }
    pub fn resolve(&self, from: &str, raw: &str) -> Result<(Vec<String>, String)> {
        ensure!(self.notes.contains_key(from), "来源笔记已不存在，请刷新");
        let (dest, fragment) = raw.split_once('#').unwrap_or((raw, ""));
        let dest = decode(dest)?;
        let fragment = decode(fragment)?;
        ensure!(
            !dest.contains(':') && !dest.starts_with("//"),
            "不是库内链接"
        );
        if dest.is_empty() {
            return Ok((vec![from.to_owned()], fragment));
        }
        let vault = self.vault.as_ref().unwrap();
        let relative = files::normalized(&vault.join(from).parent().unwrap().join(&dest));
        if let Ok(path) = relative
            && let Ok(path) = path.strip_prefix(vault)
        {
            let path = path.to_string_lossy();
            if self.documents.contains_key(path.as_ref()) {
                return Ok((vec![path.into_owned()], fragment));
            }
            let id = format!("{}.md", without_md(&path));
            if self.notes.contains_key(&id) {
                return Ok((vec![id], fragment));
            }
            let key = without_md(&path).to_lowercase();
            let matches: Vec<_> = self
                .names
                .get(&key)
                .into_iter()
                .flatten()
                .filter(|id| without_md(id).to_lowercase() == key)
                .cloned()
                .collect();
            if !matches.is_empty() {
                return Ok((matches, fragment));
            }
        }
        let target = without_md(dest.trim_start_matches('/'));
        if dest.starts_with('.') {
            return Ok((Vec::new(), fragment));
        }
        let direct = format!("{target}.md");
        if self.documents.contains_key(target) {
            return Ok((vec![target.to_owned()], fragment));
        }
        if target.contains('/') && self.notes.contains_key(&direct) {
            return Ok((vec![direct], fragment));
        }
        Ok((
            self.names
                .get(&target.to_lowercase())
                .cloned()
                .unwrap_or_default(),
            fragment,
        ))
    }
    pub fn note(&self, p: &Preferences, id: &str) -> Result<Value> {
        ensure!(self.notes.contains_key(id), "笔记不存在，请刷新目录");
        let vault = p.vault.as_ref().context("尚未选择笔记库")?;
        let text = String::from_utf8(files::read(
            std::slice::from_ref(vault),
            &vault.join(id),
            files::MAX_NOTE,
        )?)?;
        Ok(
            json!({"id":id,"title":self.notes[id].title,"kind":"markdown","version":edit::version(text.as_bytes()),"markdown":text,"backlinks":self.backlinks.get(id).into_iter().flatten().map(|id|self.summary(id)).collect::<Vec<_>>()}),
        )
    }
    pub fn save(
        &mut self,
        p: &Preferences,
        id: &str,
        version: &str,
        markdown: &str,
    ) -> Result<Value> {
        let old = self.notes.get(id).context("笔记不存在，请刷新目录")?;
        let vault = p.vault.as_ref().context("尚未选择笔记库")?;
        let other_bytes = self.text_bytes - old.text.len();
        let available = MAX_INDEX_TEXT - other_bytes;
        let text = edit::save(vault, id, version, markdown, available)?;
        let new_links = links(&text);
        if old.links.as_ref() != new_links.as_slice() {
            let previous = self.linked_targets(id, &old.links);
            let next = self.linked_targets(id, &new_links);
            for target in previous.difference(&next) {
                if let Some(sources) = self.backlinks.get_mut(target) {
                    sources.remove(id);
                    if sources.is_empty() {
                        self.backlinks.remove(target);
                    }
                }
            }
            for target in next.difference(&previous) {
                self.backlinks
                    .entry(target.clone())
                    .or_default()
                    .insert(id.into());
            }
        }
        self.folded_bytes -= old.folded.as_ref().map_or(0, |text| text.len());
        let note = self.notes.get_mut(id).unwrap();
        note.text = text.as_str().into();
        note.links = new_links.into();
        note.stamp = None;
        note.folded = None;
        self.text_bytes = other_bytes + text.len();
        self.revision += 1;
        Ok(
            json!({"id":id,"title":self.notes[id].title,"kind":"markdown","version":edit::version(text.as_bytes()),"markdown":text,"backlinks":self.backlinks.get(id).into_iter().flatten().map(|id|self.summary(id)).collect::<Vec<_>>()}),
        )
    }
    pub fn workbook(&self, p: &Preferences, id: &str, sheet: &str, offset: usize) -> Result<Value> {
        ensure!(
            self.documents
                .get(id)
                .is_some_and(|d| d.kind == DocumentKind::Spreadsheet),
            "表格不存在，请刷新目录"
        );
        let vault = p.vault.as_ref().context("尚未选择笔记库")?;
        let bytes = files::read(
            std::slice::from_ref(vault),
            &vault.join(id),
            spreadsheet::MAX_BYTES,
        )?;
        spreadsheet::preview(id, bytes, sheet, offset)
    }
    pub fn text(&self, p: &Preferences, id: &str) -> Result<Value> {
        let document = self
            .documents
            .get(id)
            .filter(|d| d.kind == DocumentKind::Text)
            .context("文本文件不存在，请刷新目录")?;
        let vault = p.vault.as_ref().context("尚未选择笔记库")?;
        let text = String::from_utf8(files::read(
            std::slice::from_ref(vault),
            &vault.join(id),
            files::MAX_TEXT,
        )?)
        .context("文本文件需要 UTF-8 编码")?;
        Ok(json!({"id": id, "title": document.title, "text": text}))
    }
    pub fn image(&self, p: &Preferences, from: &str, raw: &str) -> Result<(Vec<u8>, &'static str)> {
        ensure!(self.notes.contains_key(from), "来源笔记不存在");
        let dest = decode(raw.split('#').next().unwrap_or(raw))?;
        ensure!(
            !dest.contains(':') && !dest.starts_with("//"),
            "不是本地图片"
        );
        let vault = p.vault.as_ref().context("尚未选择笔记库")?;
        let mut roots = vec![vault.clone()];
        roots.extend(p.attachments.clone());
        let candidates = [
            vault.join(from).parent().unwrap().join(&dest),
            vault.join(dest.trim_start_matches('/')),
        ];
        for path in candidates {
            if let Some(mime) = files::image_type(&path)
                && let Ok(bytes) = files::read(&roots, &path, files::MAX_IMAGE)
            {
                return Ok((bytes, mime));
            }
        }
        if !dest.contains('/') {
            let matches: Vec<_> = self
                .images
                .iter()
                .filter(|p| p.file_name().is_some_and(|name| name == dest.as_str()))
                .collect();
            ensure!(matches.len() <= 1, "存在同名图片，请使用相对路径");
            if let Some(path) = matches.first() {
                return Ok((
                    files::read(&roots, path, files::MAX_IMAGE)?,
                    files::image_type(path).unwrap(),
                ));
            }
        }
        anyhow::bail!("图片不存在、未授权或格式不受支持")
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn only_nonempty_searches_populate_the_cache_and_only_unchanged_notes_keep_it() {
        let dir = tempfile::tempdir().unwrap();
        let vault = dir.path().canonicalize().unwrap();
        let p = Preferences {
            vault: Some(vault.clone()),
            ..Default::default()
        };
        std::fs::write(vault.join("a.md"), "İ").unwrap();
        std::fs::write(vault.join("b.md"), "Ω").unwrap();
        let mut index = Index::default();
        index.refresh(&p).unwrap();
        assert_eq!(index.search("  ", 0)["total"], 2);
        assert_eq!(index.folded_bytes, 0);
        assert_eq!(index.search("i", 0)["total"], 1);
        assert_eq!(index.folded_bytes, "i\u{307}ω".len());
        let retained = index.notes["b.md"].folded.clone().unwrap();
        index.refresh(&p).unwrap();
        assert!(Arc::ptr_eq(
            index.notes["b.md"].folded.as_ref().unwrap(),
            &retained
        ));
        let saved = index
            .save(&p, "a.md", &edit::version("İ".as_bytes()), "new")
            .unwrap();
        assert_eq!(saved["markdown"], "new");
        assert_eq!(index.folded_bytes, "ω".len());
        assert_eq!(index.search("new", 0)["total"], 1);
        std::fs::write(vault.join("a.md"), "external").unwrap();
        index.refresh(&p).unwrap();
        assert_eq!(index.folded_bytes, "ω".len());
        assert_eq!(index.search("new", 0)["total"], 0);
        std::fs::remove_file(vault.join("b.md")).unwrap();
        index.refresh(&p).unwrap();
        assert_eq!(index.folded_bytes, "external".len());
    }

    #[test]
    fn cached_and_uncached_matches_agree_with_whole_text_at_prefix_boundaries() {
        let mut sources = vec![format!("İ ΟΣ\nmarker {}ΟΣΑ tail", "中".repeat(600))];
        for newline in [0, 1, 510, 511, 512, 513] {
            for suffix in ["ΟΣΑ", "İ", "𐐀", "无"] {
                sources.push(format!(
                    "{}\n{suffix} marker ΟΣ\n{} tail",
                    "x".repeat(newline),
                    "中".repeat(180)
                ));
            }
        }
        for source in sources {
            let whole = source.to_lowercase();
            for available in [0, whole.len() - 1, whole.len(), SEARCH_CACHE_BYTES] {
                let mut note = Note {
                    title: "report".into(),
                    text: source.as_str().into(),
                    folded: None,
                    links: Arc::from([]),
                    stamp: None,
                };
                let initial = SEARCH_CACHE_BYTES - available;
                let mut bytes = initial;
                for first in [
                    "", "ος", "i", "οσα", "report", "tail", "marker", "𐐨", "missing",
                ] {
                    for second in ["", "i", "report", "tail", "marker", "missing"] {
                        let words: Vec<_> = [first, second]
                            .into_iter()
                            .filter(|word| !word.is_empty())
                            .collect();
                        let expected = words
                            .iter()
                            .all(|w| "report".contains(w) || whole.contains(w))
                            .then(|| words.iter().find_map(|w| whole.find(w)).unwrap_or(0));
                        assert_eq!(
                            note.match_offset(&words, "report", &mut bytes),
                            expected,
                            "words={words:?}, available={available}, source bytes={}",
                            source.len()
                        );
                        assert_eq!(
                            bytes,
                            initial + note.folded.as_ref().map_or(0, |text| text.len())
                        );
                        assert!(bytes <= SEARCH_CACHE_BYTES);
                    }
                }
                assert_eq!(note.folded.is_some(), whole.len() <= available);
            }
        }
    }

    #[test]
    fn unicode_expansion_over_the_cache_budget_is_searched_without_retention() {
        let mut note = Note {
            title: "a".into(),
            text: "İ".into(),
            links: Arc::from([]),
            folded: None,
            stamp: None,
        };
        let mut bytes = SEARCH_CACHE_BYTES - 2;
        assert_eq!(note.search_text(&mut bytes), "i\u{307}");
        assert!(note.folded.is_none());
        assert_eq!(bytes, SEARCH_CACHE_BYTES - 2);
        bytes -= 1;
        assert_eq!(note.search_text(&mut bytes), "i\u{307}");
        assert_eq!(bytes, SEARCH_CACHE_BYTES);
        assert!(note.folded.is_some());
    }
}
