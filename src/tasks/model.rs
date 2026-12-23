// [INPUT]: JSON task fields and complete EventKit snapshots.
// [OUTPUT]: Durable tasks, completion family IDs, pending image batch metadata, cached account/group directory, list-scoped reminder identities, local outline and three-way field merge.
// [POS]: Pure task domain; no native objects, host connection or model calls.
// [PROTOCOL]: Keep tasks/AGENTS.md in sync when changing the contract.
use serde::{Deserialize, Serialize};
use std::collections::HashMap;

pub fn task_marker_id(marker: &str) -> Option<&str> {
    marker
        .strip_prefix("palboo://task/")
        .or_else(|| marker.strip_prefix("codexbuddy://task/"))
        .filter(|id| !id.is_empty())
}

pub fn task_marker_matches(marker: Option<&str>, task_id: &str) -> bool {
    marker.and_then(task_marker_id) == Some(task_id)
}

#[derive(Clone, Debug, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct Due {
    pub year: i32,
    pub month: u32,
    pub day: u32,
    pub hour: Option<u32>,
    pub minute: Option<u32>,
    pub time_zone: Option<String>,
}
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct Fields {
    pub title: String,
    pub notes: String,
    pub due: Option<Due>,
    pub priority: u32,
    pub column: String,
    pub completed: bool,
    #[serde(default)]
    pub parent_id: Option<String>,
    // Target for a new reminder. Existing reminders move only through the checked relocation command.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub calendar_id: Option<String>,
}
impl Default for Fields {
    fn default() -> Self {
        Self {
            title: String::new(),
            notes: String::new(),
            due: None,
            priority: 0,
            column: "todo".into(),
            completed: false,
            parent_id: None,
            calendar_id: None,
        }
    }
}
impl Fields {
    pub fn synced_eq(&self, other: &Self) -> bool {
        self.title == other.title && self.notes == other.notes && self.completed == other.completed
    }
    pub fn accept_synced(&mut self, remote: &Self) {
        self.title = remote.title.clone();
        self.notes = remote.notes.clone();
        self.completed = remote.completed;
    }

    pub fn validate(&self) -> anyhow::Result<()> {
        anyhow::ensure!(
            !self.title.trim().is_empty() && self.title.len() <= 4096,
            "请填写标题（最多 4096 字节）"
        );
        anyhow::ensure!(self.notes.len() <= 32000, "备注过长");
        anyhow::ensure!(self.priority <= 9, "优先级无效");
        anyhow::ensure!(
            !self.column.is_empty()
                && self.column.len() <= 64
                && self
                    .column
                    .bytes()
                    .all(|c| c.is_ascii_alphanumeric() || c == b'-'),
            "看板列无效"
        );
        if let Some(parent_id) = &self.parent_id {
            anyhow::ensure!(!parent_id.trim().is_empty(), "父任务无效");
        }
        if let Some(id) = &self.calendar_id {
            anyhow::ensure!(!id.trim().is_empty(), "提醒事项列表标识为空");
        }
        if let Some(due) = &self.due {
            let leap = due.year % 4 == 0 && (due.year % 100 != 0 || due.year % 400 == 0);
            let days = match due.month {
                2 => {
                    if leap {
                        29
                    } else {
                        28
                    }
                }
                4 | 6 | 9 | 11 => 30,
                1 | 3 | 5 | 7 | 8 | 10 | 12 => 31,
                _ => 0,
            };
            anyhow::ensure!(
                (1..=9999).contains(&due.year) && due.day > 0 && due.day <= days,
                "截止日期无效"
            );
            anyhow::ensure!(
                matches!((due.hour, due.minute), (None, None))
                    || matches!((due.hour,due.minute),(Some(h),Some(m)) if h<24 && m<60),
                "截止时间无效"
            );
        }
        Ok(())
    }
}
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Remote {
    pub id: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub calendar_id: Option<String>,
    #[serde(default)]
    pub read_only: bool,
    pub external_id: Option<String>,
    pub marker: Option<String>,
    pub fields: Fields,
    pub recurring: bool,
}
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ReminderIdentity {
    pub id: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub calendar_id: Option<String>,
    pub external_id: Option<String>,
    pub marker: Option<String>,
}
impl From<&Remote> for ReminderIdentity {
    fn from(remote: &Remote) -> Self {
        Self {
            id: remote.id.clone(),
            calendar_id: remote.calendar_id.clone(),
            external_id: remote.external_id.clone(),
            marker: remote.marker.clone(),
        }
    }
}
// EventKit item IDs and Palboo markers can survive a move. Server IDs can
// legitimately be shared by copies in different calendars.
#[derive(Clone, Copy, PartialEq, Eq, Hash)]
enum IdentityKey<'a> {
    Item(&'a str),
    Marker(&'a str),
    External(&'a str, &'a str),
}
fn identity_keys<'a>(
    id: &'a str,
    marker: Option<&'a str>,
    external: Option<&'a str>,
    calendar: Option<&'a str>,
    bindings: &'a Bindings,
) -> impl Iterator<Item = IdentityKey<'a>> {
    [
        (!id.is_empty()).then_some(IdentityKey::Item(id)),
        marker.and_then(task_marker_id).map(IdentityKey::Marker),
        external
            .filter(|s| !s.is_empty())
            .map(|s| IdentityKey::External(calendar.unwrap_or(&bindings.calendar_id), s)),
    ]
    .into_iter()
    .flatten()
}
impl ReminderIdentity {
    fn keys<'a>(&'a self, bindings: &'a Bindings) -> impl Iterator<Item = IdentityKey<'a>> {
        identity_keys(
            &self.id,
            self.marker.as_deref(),
            self.external_id.as_deref(),
            self.calendar_id.as_deref(),
            bindings,
        )
    }
}

impl Store {
    pub(super) fn isolate(&mut self, mut identity: ReminderIdentity) {
        // Resolve an old single-list external ID before a future rebind changes its scope.
        if identity.external_id.is_some() && identity.calendar_id.is_none() {
            identity.calendar_id = Some(self.bindings.calendar_id.clone());
        }
        if !self.isolated_reminders.contains(&identity) {
            self.isolated_reminders.push(identity);
        }
    }

    pub(super) fn exclude_isolated(&mut self, snapshot: &mut Snapshot) {
        if self.isolated_reminders.is_empty() {
            return;
        }
        let reserved: std::collections::HashSet<_> = self
            .isolated_reminders
            .iter()
            .flat_map(|r| r.keys(&self.bindings))
            .collect();
        let mut observed = Vec::new();
        snapshot.reminders.retain(|r| {
            if r.keys(&self.bindings).any(|key| reserved.contains(&key)) {
                // An interrupted create may have had only a marker at migration time.
                observed.push(ReminderIdentity::from(r));
                false
            } else {
                true
            }
        });
        for identity in observed {
            self.isolate(identity);
        }
    }
}
impl Remote {
    fn keys<'a>(&'a self, bindings: &'a Bindings) -> impl Iterator<Item = IdentityKey<'a>> {
        identity_keys(
            &self.id,
            self.marker.as_deref(),
            self.external_id.as_deref(),
            self.calendar_id.as_deref(),
            bindings,
        )
    }
    pub fn matches(&self, other: &Remote, bindings: &Bindings) -> bool {
        self.keys(bindings)
            .any(|key| other.keys(bindings).any(|k| k == key))
    }
    pub fn writable(&self) -> bool {
        !self.recurring && !self.read_only
    }
    pub fn validate_update(&self, expected: &Remote, bindings: &Bindings) -> anyhow::Result<()> {
        let calendar = self.calendar_id.as_deref().unwrap_or(&bindings.calendar_id);
        anyhow::ensure!(
            bindings.includes(calendar)
                && expected
                    .calendar_id
                    .as_deref()
                    .unwrap_or(&bindings.calendar_id)
                    == calendar,
            "提醒事项已移到其他列表，请重新同步"
        );
        anyhow::ensure!(
            self.writable() && expected.writable(),
            "只读列表或重复提醒无法写入"
        );
        anyhow::ensure!(
            self.id == expected.id
                && self.external_id == expected.external_id
                && self.marker == expected.marker
                && self.fields.synced_eq(&expected.fields),
            "远端刚刚发生变化，请重新同步后处理冲突"
        );
        Ok(())
    }
}
#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Conflict {
    pub fields: Vec<String>,
    pub remote: Remote,
}
#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Task {
    pub id: String,
    pub fields: Fields,
    pub archived: bool,
    pub delete_requested: bool,
    pub remote: Option<Remote>,
    pub remote_missing: bool,
    pub conflict: Option<Conflict>,
}
impl Task {
    pub fn in_scope(&self, bindings: &Bindings) -> bool {
        let calendar = match &self.remote {
            Some(remote) => remote.calendar_id.as_deref(),
            None => self.fields.calendar_id.as_deref(),
        };
        calendar.is_none_or(|id| bindings.includes(id))
    }
    pub(super) fn restore_calendar(
        &self,
        bindings: &Bindings,
        snapshot: &Snapshot,
    ) -> anyhow::Result<String> {
        bindings.validate_scope(&snapshot.calendars)?;
        let source = |calendar_id: &str| {
            snapshot
                .calendars
                .iter()
                .find(|calendar| calendar.id == calendar_id)
                .map(|calendar| calendar.source.as_str())
        };
        anyhow::ensure!(
            !snapshot.reminders.iter().any(|current| {
                task_marker_matches(current.marker.as_deref(), &self.id)
                    || self.remote.as_ref().is_some_and(|prior| {
                        if prior.matches(current, bindings) {
                            return true;
                        }
                        let prior_source = source(
                            prior
                                .calendar_id
                                .as_deref()
                                .unwrap_or(&bindings.calendar_id),
                        );
                        let current_source = current.calendar_id.as_deref().and_then(source);
                        prior.external_id.as_ref().is_some_and(|id| !id.is_empty())
                            && prior.external_id == current.external_id
                            && (prior_source.is_none()
                                || current_source.is_none()
                                || prior_source == current_source)
                    })
            }),
            "Apple 已找到原提醒，请先重新同步"
        );
        let mut desired = self.fields.clone();
        if let Some(id) = self
            .remote
            .as_ref()
            .and_then(|remote| remote.calendar_id.as_ref())
        {
            desired.calendar_id = Some(id.clone());
        }
        if bindings
            .create_target(&desired, &snapshot.calendars)
            .is_err()
        {
            desired.calendar_id = None;
        }
        Ok(bindings
            .create_target(&desired, &snapshot.calendars)?
            .to_owned())
    }

    pub fn sync_intent(&self) -> Option<Intent> {
        if self.remote_missing
            || self.conflict.is_some()
            || self
                .remote
                .as_ref()
                .is_some_and(|r| !r.writable() || r.fields.synced_eq(&self.fields))
            || (self.remote.is_none() && self.archived)
        {
            return None;
        }
        Some(Intent {
            task_id: self.id.clone(),
            action: if self.remote.is_some() {
                "update"
            } else {
                "create"
            }
            .into(),
            expected: self.remote.clone(),
            desired: self.fields.clone(),
        })
    }
}
#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Calendar {
    pub id: String,
    pub title: String,
    pub source: String,
    pub source_title: String,
    pub writable: bool,
}
#[derive(Clone, Debug, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Snapshot {
    pub calendars: Vec<Calendar>,
    pub reminders: Vec<Remote>,
}
#[derive(Clone, Debug, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct Bindings {
    #[serde(default)]
    pub calendar_id: String,
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    pub all_lists: bool,
    // Legacy list IDs are retained for recovery, never used as active bindings.
    #[serde(default)]
    pub todo: String,
    #[serde(default)]
    pub doing: String,
    #[serde(default)]
    pub waiting: String,
}
impl Bindings {
    pub fn includes(&self, id: &str) -> bool {
        self.all_lists || id == self.calendar_id
    }
    pub fn create_target<'a>(
        &'a self,
        fields: &'a Fields,
        calendars: &[Calendar],
    ) -> anyhow::Result<&'a str> {
        let target = fields.calendar_id.as_deref().unwrap_or(&self.calendar_id);
        anyhow::ensure!(self.includes(target), "新建目标不在同步范围内");
        anyhow::ensure!(
            calendars.iter().any(|c| c.id == target && c.writable),
            "新建目标列表不存在或不可写"
        );
        Ok(target)
    }
    pub fn ids(&self) -> [&str; 1] {
        [&self.calendar_id]
    }
    pub fn validate_scope(&self, calendars: &[Calendar]) -> anyhow::Result<()> {
        if !self.all_lists {
            return self.validate(calendars);
        }
        anyhow::ensure!(!self.calendar_id.is_empty(), "请先选择新建任务的默认列表");
        anyhow::ensure!(!calendars.is_empty(), "没有可读取的提醒事项列表");
        Ok(())
    }
    pub fn validate(&self, calendars: &[Calendar]) -> anyhow::Result<()> {
        anyhow::ensure!(!self.calendar_id.is_empty(), "请选择一个提醒事项列表");
        anyhow::ensure!(
            calendars
                .iter()
                .any(|c| c.id == self.calendar_id && c.writable),
            "列表不存在或不可写，请重新授权并检查列表"
        );
        Ok(())
    }
    pub fn validate_repair(
        &self,
        replacement: &Self,
        calendars: &[Calendar],
    ) -> anyhow::Result<()> {
        replacement.validate(calendars)?;
        anyhow::ensure!(
            calendars
                .iter()
                .any(|c| c.id == replacement.calendar_id && !c.source.is_empty()),
            "无法确认替代列表所属账户"
        );
        anyhow::ensure!(
            self.calendar_id != replacement.calendar_id,
            "请选择替代失效列表"
        );
        anyhow::ensure!(
            !calendars
                .iter()
                .any(|c| c.id == self.calendar_id && c.writable),
            "只能修复缺失或不可写的列表"
        );
        Ok(())
    }
}

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Intent {
    pub task_id: String,
    pub action: String,
    pub expected: Option<Remote>,
    pub desired: Fields,
}
#[derive(Clone, Debug, Serialize, Deserialize)]
pub struct BoardColumn {
    pub id: String,
    pub title: String,
}
pub fn default_columns() -> Vec<BoardColumn> {
    [("todo", "待办"), ("doing", "进行中"), ("done", "完成")]
        .into_iter()
        .map(|(id, title)| BoardColumn {
            id: id.into(),
            title: title.into(),
        })
        .collect()
}
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum BoardViewMode {
    #[default]
    Merged,
    Expanded,
}

#[derive(Clone, Copy, Debug, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum TaskDisplayMode {
    #[default]
    Board,
    List,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Store {
    pub schema: u32,
    pub revision: u64,
    pub board_enabled: bool,
    #[serde(default)]
    pub view_mode: BoardViewMode,
    #[serde(default)]
    pub display_mode: TaskDisplayMode,
    pub sync_enabled: bool,
    #[serde(default)]
    pub prune_empty_sections: bool,
    #[serde(default)]
    pub prune_empty_lists: bool,
    #[serde(default)]
    pub prune_completed_lists: bool,
    pub bindings: Bindings,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub apple_lists: Vec<super::AppleList>,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub apple_catalog_accounts: Vec<super::hierarchy::CatalogAccount>,
    #[serde(default, skip_serializing_if = "std::collections::BTreeMap::is_empty")]
    pub apple_sections: std::collections::BTreeMap<String, String>,
    #[serde(default, skip_serializing_if = "std::collections::BTreeMap::is_empty")]
    pub pending_sections: std::collections::BTreeMap<String, super::sections::SectionTarget>,
    #[serde(default)]
    pub apple_sections_fresh: bool,
    #[serde(default)]
    pub binding_source: Option<String>,
    #[serde(default = "default_columns")]
    pub columns: Vec<BoardColumn>,
    #[serde(default)]
    pub collapsed_columns: Vec<String>,
    #[serde(default)]
    pub collapsed_tasks: Vec<String>,
    // 仅记录随父项一起完成的子项，恢复时保留之前单独完成的子项。
    #[serde(default, skip_serializing_if = "std::collections::BTreeMap::is_empty")]
    pub completed_children: std::collections::BTreeMap<String, Vec<String>>,
    // Local-only links from older releases have no Apple baseline and are never uploaded on upgrade.
    #[serde(default, skip_serializing_if = "std::collections::BTreeMap::is_empty")]
    pub apple_parent_links: std::collections::BTreeMap<String, String>,
    #[serde(default, skip_serializing_if = "std::collections::BTreeMap::is_empty")]
    pub pending_apple_parents: std::collections::BTreeMap<String, String>,
    #[serde(default, skip_serializing_if = "std::collections::BTreeMap::is_empty")]
    pub pending_images: std::collections::BTreeMap<String, super::pasted_images::Batch>,
    pub tasks: Vec<Task>,
    // Historical Apple summaries are reserved by identity even after they move or arrive late.
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub isolated_reminders: Vec<ReminderIdentity>,
    #[serde(default)]
    pub deleted_reminders: Vec<ReminderIdentity>,
    pub inflight: Option<Intent>,
    pub window_size: [u32; 2],
}
impl Default for Store {
    fn default() -> Self {
        Self {
            schema: 2,
            revision: 1,
            board_enabled: false,
            view_mode: BoardViewMode::default(),
            display_mode: TaskDisplayMode::default(),
            sync_enabled: false,
            prune_empty_sections: false,
            prune_empty_lists: false,
            prune_completed_lists: false,
            bindings: Bindings::default(),
            apple_lists: Vec::new(),
            apple_catalog_accounts: Vec::new(),
            apple_sections: Default::default(),
            pending_sections: Default::default(),
            apple_sections_fresh: false,
            binding_source: None,
            columns: default_columns(),
            collapsed_columns: vec![],
            collapsed_tasks: vec![],
            completed_children: Default::default(),
            apple_parent_links: Default::default(),
            pending_apple_parents: Default::default(),
            pending_images: Default::default(),
            tasks: vec![],
            isolated_reminders: vec![],
            deleted_reminders: vec![],
            inflight: None,
            window_size: [1120, 740],
        }
    }
}

pub fn merge(base: &Fields, local: &Fields, remote: &Fields) -> (Fields, Vec<String>) {
    let mut merged = local.clone();
    let mut conflicts = Vec::new();
    macro_rules! field {
        ($name:ident) => {
            if local.$name == base.$name {
                merged.$name = remote.$name.clone();
            } else if remote.$name != base.$name && remote.$name != local.$name {
                conflicts.push(stringify!($name).to_owned());
            }
        };
    }
    field!(title);
    field!(notes);
    field!(completed);
    (merged, conflicts)
}

fn merge_remote(task: &mut Task, base: &Remote, remote: &Remote) {
    let (fields, mut conflicts) = merge(&base.fields, &task.fields, &remote.fields);
    if task.delete_requested && !remote.fields.synced_eq(&base.fields) {
        conflicts.push("delete".into());
    }
    task.fields = fields;
    if conflicts.is_empty() {
        task.conflict = None;
        task.remote = Some(remote.clone());
    } else {
        // Advance only uncontested fields; preserve the common ancestor for
        // outstanding conflicts across repeated remote refreshes.
        let mut baseline = remote.clone();
        if conflicts.iter().any(|f| f == "delete") {
            baseline.fields = base.fields.clone();
        } else {
            let mut value = serde_json::to_value(&baseline.fields).expect("fields serialize");
            let ancestor = serde_json::to_value(&base.fields).expect("fields serialize");
            for field in &conflicts {
                value[field] = ancestor[field].clone();
            }
            baseline.fields = serde_json::from_value(value).expect("same field schema");
        }
        task.remote = Some(baseline);
        task.conflict = Some(Conflict {
            fields: conflicts,
            remote: remote.clone(),
        });
    }
}

pub fn reconcile(store: &mut Store, snapshot: &Snapshot) {
    let bindings = &store.bindings;
    let reminders = &snapshot.reminders;
    let mut index = HashMap::<IdentityKey, Vec<usize>>::new();
    for (i, reminder) in reminders.iter().enumerate() {
        if reminder
            .calendar_id
            .as_deref()
            .is_none_or(|id| bindings.includes(id))
        {
            for key in reminder.keys(bindings) {
                index.entry(key).or_default().push(i);
            }
        }
    }
    let candidates = |remote: &Remote| {
        let mut hits: Vec<usize> = remote
            .keys(bindings)
            .filter_map(|key| index.get(&key))
            .flatten()
            .copied()
            .collect();
        hits.sort_unstable();
        hits.dedup();
        hits
    };
    let ambiguous = |remote: &Remote| {
        remote
            .keys(bindings)
            .any(|key| index.get(&key).is_some_and(|hits| hits.len() > 1))
    };
    // Count every claim before modifying a baseline. Iteration order must
    // never decide which local UUID gets to write a contested Apple item.
    let mut claims = vec![0usize; reminders.len()];
    let matches: Vec<_> = store
        .tasks
        .iter()
        .map(|task| {
            let hits = match &task.remote {
                Some(remote) => candidates(remote),
                // A creation marker may reappear after an interrupted operation.
                // Reserve it for the original task; never import it under a new UUID.
                None => index
                    .get(&IdentityKey::Marker(&task.id))
                    .cloned()
                    .unwrap_or_default(),
            };
            for &i in &hits {
                claims[i] += 1;
            }
            hits
        })
        .collect();
    for (task, hits) in store.tasks.iter_mut().zip(matches) {
        if hits.is_empty() {
            if task.remote.is_some() && task.in_scope(bindings) {
                task.remote_missing = true;
            }
            continue;
        }
        let first = hits[0];
        let remote = &reminders[first];
        task.remote_missing = hits.len() != 1 || claims[first] != 1 || ambiguous(remote);
        if !task.remote_missing
            && let Some(base) = task.remote.take()
        {
            merge_remote(task, &base, remote);
        }
    }
    for deleted in &store.deleted_reminders {
        for key in identity_keys(
            &deleted.id,
            deleted.marker.as_deref(),
            deleted.external_id.as_deref(),
            deleted.calendar_id.as_deref(),
            bindings,
        ) {
            if let Some(hits) = index.get(&key) {
                for &i in hits {
                    claims[i] += 1;
                }
            }
        }
    }
    let mut imported = std::collections::HashSet::new();
    for (i, remote) in reminders.iter().enumerate() {
        if claims[i] > 0
            || remote
                .calendar_id
                .as_deref()
                .is_some_and(|id| !bindings.includes(id))
            || store.inflight.as_ref().is_some_and(|intent| {
                intent.action == "create"
                    && task_marker_matches(remote.marker.as_deref(), &intent.task_id)
            })
            || !imported.insert(&remote.id)
        {
            continue;
        }
        store.tasks.push(Task {
            id: uuid::Uuid::new_v4().to_string(),
            fields: remote.fields.clone(),
            archived: false,
            delete_requested: false,
            remote: Some(remote.clone()),
            remote_missing: ambiguous(remote),
            conflict: None,
        });
    }
}

/// Reconcile an operation persisted before dispatch without replaying an unknown create.
pub fn recover_inflight(next: &mut Store, snapshot: &Snapshot) {
    if let Some(intent) = next.inflight.clone() {
        if intent.action == "deleteBoth" {
            // The delete receipt was lost. Reconcile from the current snapshot without replaying it.
            next.inflight = None;
            return;
        }
        let candidates: Vec<_> = snapshot
            .reminders
            .iter()
            .filter(|r| {
                if intent.action == "create" {
                    task_marker_matches(r.marker.as_deref(), &intent.task_id)
                } else {
                    intent
                        .expected
                        .as_ref()
                        .is_some_and(|e| e.matches(r, &next.bindings))
                }
            })
            .collect();
        if intent.action == "delete" && candidates.is_empty() {
            // Absence is ambiguous (moved, deleted, or IDs reset); keep a local recovery record.
            if let Some(task) = next.tasks.iter_mut().find(|t| t.id == intent.task_id) {
                task.remote_missing = true;
                task.delete_requested = false;
                task.archived = true;
            }
            next.inflight = None;
        } else if candidates.len() == 1
            && !next.tasks.iter().any(|task| {
                task.id != intent.task_id
                    && task
                        .remote
                        .as_ref()
                        .is_some_and(|r| r.matches(candidates[0], &next.bindings))
            })
            && (intent.action == "create" || candidates[0].fields.synced_eq(&intent.desired))
        {
            if let Some(task) = next.tasks.iter_mut().find(|t| t.id == intent.task_id) {
                let mut baseline = candidates[0].clone();
                baseline.fields.accept_synced(&intent.desired);
                task.remote = Some(baseline);
            }
            next.inflight = None;
        } else if intent.action != "create" {
            next.inflight = None;
        }
    }
}
