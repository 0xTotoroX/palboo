// [INPUT]: 共享提醒事项连接器的私有发现记录和本机读写 API。
// [OUTPUT]: Apple 提醒事项基础同步、原项跨列表移动、独立原生请求、按 ID 核对分区写入和目录成员。
// [POS]: Palboo 与独立提醒事项连接器的传输边界。
use anyhow::{Context, Result, anyhow, ensure};
use reqwest::{Client, RequestBuilder, Url, redirect::Policy};
use serde::{Deserialize, Serialize, de::DeserializeOwned};
use serde_json::{Value, json};
use std::{
    collections::{BTreeMap, BTreeSet},
    io::ErrorKind,
    net::{IpAddr, Ipv4Addr, SocketAddr},
    os::unix::fs::MetadataExt,
    path::{Path, PathBuf},
    time::Duration,
};
use tokio::{fs::File, io::AsyncReadExt, process::Command, time::timeout};

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub struct Section {
    pub id: String,
    #[serde(alias = "name")]
    pub title: String,
}

#[derive(Clone, Debug, Default, PartialEq, Eq)]
pub struct Hierarchy {
    /// 只收录有直接父群组的列表。键与 EKCalendar.calendarIdentifier 相同。
    pub groups: BTreeMap<String, Group>,
    /// All groups of each account, including those without a list to use as an anchor.
    pub accounts: Vec<CatalogAccount>,
    /// Present only after a complete native read of groups and their children.
    pub empty_group_ids: Option<BTreeSet<String>>,
    /// 包含每个可见列表，即使列表或分区没有事项。分区沿用连接器顺序。
    pub sections: BTreeMap<String, Vec<Section>>,
    /// 键与 EKReminder.calendarItemIdentifier 相同；值是所属列表内的连接器分区 ID。
    pub membership: BTreeMap<String, String>,
    /// Includes unsectioned reminders so a fresh read can verify the writable target before assignment.
    pub item_lists: BTreeMap<String, String>,
    /// 仅表示本次树的分区归属已由连接器实时读取。false 时缺项也不能证明已移出分区。
    pub fresh: bool,
    /// 按连接器 accounts/lists 的原始顺序，含空列表。v2 未承诺 Apple 侧栏的手动顺序。
    pub order: Vec<String>,
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CatalogAccount {
    #[serde(default)]
    name: String,
    list_ids: Vec<String>,
    groups: Vec<Group>,
}

impl CatalogAccount {
    pub(super) fn groups(&self) -> &[Group] {
        &self.groups
    }

    pub(super) fn group_for_list(&self, list_id: &str, group_id: &str) -> Option<&Group> {
        if !self
            .list_ids
            .iter()
            .any(|id| id.eq_ignore_ascii_case(list_id))
        {
            return None;
        }
        self.groups
            .iter()
            .find(|group| group.id.eq_ignore_ascii_case(group_id))
    }
}

impl Hierarchy {
    pub(super) fn remove_groups(&mut self, removed: &BTreeSet<String>) {
        for account in &mut self.accounts {
            account.groups.retain(|group| !removed.contains(&group.id));
        }
    }
}

const SHARED: &str = "Library/Application Support/RemindersConnector/runtime.json";
const LEGACY: &str = ".local/share/0xTotoro/runtime.json";
const TREE: &str = "/api/reminders/tree?group=&include_completed=true";

#[derive(Deserialize)]
struct Runtime {
    url: Option<String>,
    port: Option<u16>,
    token: String,
    pid: u32,
}

impl Runtime {
    fn address(&self) -> Result<SocketAddr> {
        ensure!(
            self.pid != 0
                && !self.token.is_empty()
                && self.token.bytes().all(|b| b.is_ascii_graphic()),
            "连接器发现记录无效"
        );
        let Some(raw) = &self.url else {
            let port = self
                .port
                .filter(|p| *p != 0)
                .context("连接器缺少本机端口")?;
            return Ok(SocketAddr::from((Ipv4Addr::LOCALHOST, port)));
        };
        let url = Url::parse(raw).map_err(|_| anyhow!("连接器地址无效"))?;
        ensure!(
            url.scheme() == "http"
                && url.username().is_empty()
                && url.password().is_none()
                && url.query().is_none()
                && url.fragment().is_none()
                && url.path() == "/",
            "连接器必须提供纯本机 HTTP 地址"
        );
        let ip: IpAddr = match url.host_str() {
            Some("127.0.0.1" | "localhost") => Ipv4Addr::LOCALHOST.into(),
            Some("[::1]") => std::net::Ipv6Addr::LOCALHOST.into(),
            _ => anyhow::bail!("连接器地址不在本机回环"),
        };
        let port = url.port_or_known_default().context("连接器缺少端口")?;
        ensure!(
            port != 0 && self.port.is_none_or(|p| p == port),
            "连接器端口不一致"
        );
        Ok(SocketAddr::new(ip, port))
    }
}

async fn discover(home: &Path) -> Result<Runtime> {
    #[cfg(debug_assertions)]
    let shared = std::env::var_os("PALBOO_REMINDERS_RUNTIME")
        .map(std::path::PathBuf::from)
        .unwrap_or_else(|| home.join(SHARED));
    #[cfg(not(debug_assertions))]
    let shared = home.join(SHARED);
    let file = match File::open(&shared).await {
        Err(e) if e.kind() == ErrorKind::NotFound && shared == home.join(SHARED) => {
            File::open(home.join(LEGACY)).await
        }
        other => other,
    }
    .context("找不到或无法读取提醒事项连接器发现文件")?;
    // 共享入口本身可以是安装器建立的软链接；检查实际打开的文件。
    let meta = file.metadata().await?;
    ensure!(
        meta.is_file() && meta.uid() == unsafe { libc::geteuid() } && meta.mode() & 0o077 == 0,
        "连接器发现文件须由当前用户私有"
    );
    let mut bytes = Vec::new();
    file.take(16385).read_to_end(&mut bytes).await?;
    ensure!(bytes.len() <= 16384, "连接器发现文件过大");
    serde_json::from_slice(&bytes).map_err(|_| anyhow!("连接器发现记录无效"))
}

async fn verify_listener(pid: u32, address: SocketAddr) -> Result<()> {
    // 过期的 discovery 可能指向已被其他本机服务占用的端口。只接受登记 PID 的精确回环监听。
    let output = timeout(
        Duration::from_secs(5),
        Command::new("/usr/sbin/lsof")
            .args([
                "-nP",
                "-a",
                "-p",
                &pid.to_string(),
                &format!("-iTCP:{}", address.port()),
                "-sTCP:LISTEN",
                "-Fn",
            ])
            .kill_on_drop(true)
            .output(),
    )
    .await
    .context("核对连接器监听进程超时")??;
    let expected = format!("n{address}");
    ensure!(
        output.status.success()
            && String::from_utf8_lossy(&output.stdout)
                .lines()
                .any(|s| s == expected),
        "登记的连接器进程未在指定回环地址监听"
    );
    Ok(())
}

async fn read_json<T: DeserializeOwned>(request: RequestBuilder) -> Result<T> {
    let response = request
        .send()
        .await
        .map_err(|_| anyhow!("无法读取本机提醒事项连接器"))?;
    let status = response.status();
    ensure!(
        status.is_success(),
        "提醒事项连接器返回 HTTP {}",
        status.as_u16()
    );
    // 服务端错误和反序列化错误都可能携带原文，不向上游传递。
    response
        .json()
        .await
        .map_err(|_| anyhow!("无法解析提醒事项连接器响应"))
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct Health {
    ok: bool,
    service: String,
    protocol_version: u32,
    #[serde(default)]
    connector_build: u32,
    reminders_authorized: bool,
}

async fn connect(home: &Path) -> Result<(Client, SocketAddr, Runtime, Health)> {
    let runtime = discover(home).await?;
    let address = runtime.address()?;
    let client = Client::builder()
        .no_proxy()
        .redirect(Policy::none())
        .connect_timeout(Duration::from_secs(2))
        .timeout(Duration::from_secs(65))
        .build()?;
    let health: Health = read_json(
        client
            .get(format!("http://{address}/api/health"))
            .timeout(Duration::from_secs(8)),
    )
    .await?;
    ensure!(
        health.ok && health.service == "reminders-connector" && health.protocol_version == 1,
        "本机端口不是受支持的提醒事项连接器"
    );
    verify_listener(runtime.pid, address).await?;
    Ok((client, address, runtime, health))
}

async fn read_tree(home: &Path) -> Result<Tree> {
    let (client, address, runtime, health) = connect(home).await?;
    ensure!(health.reminders_authorized, "提醒事项连接器尚未获授权");
    read_json(
        client
            .get(format!("http://{address}{TREE}"))
            .bearer_auth(runtime.token),
    )
    .await
}

async fn connector_bundle_version(path: &Path) -> Option<u32> {
    if !path.is_dir() {
        return None;
    }
    let plist = path.join("Contents/Info.plist");
    let read = async |key| {
        let output = Command::new("/usr/libexec/PlistBuddy")
            .args(["-c", key])
            .arg(&plist)
            .output()
            .await
            .ok()?;
        output
            .status
            .success()
            .then(|| String::from_utf8_lossy(&output.stdout).trim().to_owned())
    };
    if read("Print :CFBundleIdentifier").await?.as_str() != "local.reminders-connector.app" {
        return None;
    }
    read("Print :CFBundleVersion").await?.parse().ok()
}

async fn setup_bundle(home: &Path, running_build: u32) -> Result<Option<(u32, PathBuf)>> {
    let installed =
        home.join("Library/Application Support/RemindersConnector/service/Reminders Connector.app");
    let bundled = crate::app_mode::window_application()?
        .map(|app| app.join("Contents/Helpers/Reminders Connector.app"));
    let floor = running_build
        .max(
            connector_bundle_version(&installed)
                .await
                .unwrap_or_default(),
        )
        .max(6);
    let mut best = None;
    for path in std::iter::once(installed).chain(bundled) {
        if let Some(build) = connector_bundle_version(&path).await
            && build >= floor
            && best.as_ref().is_none_or(|(version, _)| build > *version)
            && Command::new("/usr/bin/codesign")
                .args([
                    "--verify",
                    "--deep",
                    "--strict",
                    "--test-requirement",
                    r#"=anchor apple generic and identifier "local.reminders-connector.app""#,
                ])
                .arg(&path)
                .output()
                .await
                .is_ok_and(|output| output.status.success())
        {
            best = Some((build, path));
        }
    }
    Ok(best)
}

pub(super) async fn native(payload: &Value) -> Result<Value> {
    let home = dirs::home_dir().context("无法定位当前用户目录")?;
    let (client, address, runtime, health) = connect(&home).await?;
    ensure!(
        health.connector_build >= 18 && health.reminders_authorized,
        "当前连接器未提供原生事项操作"
    );
    let response = client
        .post(format!("http://{address}/api/reminders/native"))
        .timeout(Duration::from_secs(10))
        .bearer_auth(runtime.token)
        .json(payload)
        .send()
        .await
        .context("未收到原生事项回执，请先刷新核对")?;
    let ok = response.status().is_success();
    let result: Value = response
        .json()
        .await
        .context("未确认原生事项结果，请刷新")?;
    ensure!(
        ok,
        "{}",
        result["error"]
            .as_str()
            .filter(|s| s.chars().count() <= 120)
            .unwrap_or("原生事项操作未确认，请刷新核对")
    );
    Ok(result)
}

pub async fn request(payload: Value) -> Result<Value> {
    let home = dirs::home_dir().context("无法定位当前用户目录")?;
    let connection = connect(&home).await;
    let operation = payload["op"].as_str();
    if operation == Some("status") {
        return Ok(
            json!({"authorized":connection.as_ref().is_ok_and(|(_, _, _, health)|
            health.connector_build >= 6 && health.reminders_authorized),
            "connectorBuild":connection.as_ref().ok().map(|(_, _, _, health)| health.connector_build),
            "checkedDelete":connection.as_ref().is_ok_and(|(_, _, _, health)|
            health.connector_build >= 9 && health.reminders_authorized)}),
        );
    }
    if operation == Some("authorize") {
        let health = connection.as_ref().ok().map(|(_, _, _, health)| health);
        let running = health.map_or(0, |health| health.connector_build);
        let ready = health.is_some_and(|health| health.reminders_authorized && running >= 6);
        let candidate = setup_bundle(&home, running).await?;
        let upgrade = candidate
            .as_ref()
            .is_some_and(|(build, _)| *build > running);
        if !ready || upgrade {
            let (_, app) = candidate
                .context("请使用随完整 Palboo.app 提供的提醒事项连接器，或单独安装连接器")?;
            let result = Command::new("/usr/bin/open").arg(app).output().await?;
            ensure!(result.status.success(), "无法打开提醒事项连接器");
            return Ok(json!({"setupOpened":true}));
        }
    }
    let (client, address, runtime, health) = connection?;
    ensure!(
        health.connector_build >= 6,
        "请升级提醒事项连接器至 1.0.0 或更新版本"
    );
    ensure!(health.reminders_authorized, "提醒事项连接器尚未获授权");
    if operation == Some("write") && payload["intent"]["action"] == "deleteBoth" {
        ensure!(
            health.connector_build >= 9,
            "两端删除需要升级提醒事项连接器至 1.0.0 或更新版本"
        );
    }
    if operation == Some("pruneEmptyGroup") {
        ensure!(
            health.connector_build >= 14,
            "清理 Apple 空群组需要升级提醒事项连接器至 1.1.0 或更新版本"
        );
    }
    if matches!(operation, Some("editHierarchy" | "pruneEmptyGroup")) {
        ensure!(
            !matches!(
                payload["action"].as_str(),
                Some("createGroup" | "deleteGroup")
            ) || health.connector_build >= 16,
            "新建或删除 Apple 群组需要提醒事项连接器 1.3.0 或更新版本"
        );
        ensure!(
            payload["action"] != "pruneList" || health.connector_build >= 15,
            "清理只有完成事项的 Apple 列表需要升级提醒事项连接器至 1.2.0 或更新版本"
        );
        ensure!(
            payload["action"] != "renameGroup" || health.connector_build >= 12,
            "重命名 Apple 群组需要升级提醒事项连接器至 1.0.0 或更新版本"
        );
        ensure!(
            health.connector_build >= 11,
            "管理 Apple 列表与分区需要升级提醒事项连接器至 1.0.0 或更新版本"
        );
        let response = client
            .post(format!("http://{address}/api/reminders/sync"))
            .bearer_auth(runtime.token)
            .json(&payload)
            .send()
            .await
            .context("未收到目录操作回执，请先刷新目录")?;
        let status = response.status();
        let result: Value = response
            .json()
            .await
            .context("目录操作回执格式无效，请先刷新目录")?;
        if !status.is_success() {
            let message = result["error"]
                .as_str()
                .filter(|s| s.chars().count() <= 150)
                .unwrap_or("目录已变化或无法修改，请刷新后核对");
            anyhow::bail!("{message}");
        }
        ensure!(
            result["id"]
                .as_str()
                .is_some_and(|id| uuid::Uuid::parse_str(id).is_ok()),
            "未确认目录身份，请先刷新目录"
        );
        return Ok(result);
    }
    if operation == Some("authorize") {
        let mut result: Value = read_json(
            client
                .post(format!("http://{address}/api/reminders/sync"))
                .bearer_auth(runtime.token)
                .json(&json!({"op":"calendars"})),
        )
        .await?;
        result["authorized"] = Value::Bool(true);
        return Ok(result);
    }
    let mut result: Value = read_json(
        client
            .post(format!("http://{address}/api/reminders/sync"))
            .bearer_auth(runtime.token)
            .json(&payload),
    )
    .await?;
    if operation == Some("snapshot") {
        result["nativeTasks"] = json!(health.connector_build >= 18);
        result["hierarchyEditable"] = json!(health.connector_build >= 11);
        result["groupEditable"] = json!(health.connector_build >= 12);
        result["groupManagement"] = json!(health.connector_build >= 16);
        result["verifiedGroupCleanup"] = json!(health.connector_build >= 14);
        result["verifiedCompletedListCleanup"] = json!(health.connector_build >= 15);
        result["verifiedMaintenance"] = json!(health.connector_build >= 10);
        result
            .as_object_mut()
            .context("提醒事项快照格式无效")?
            .insert("checkedDelete".into(), json!(health.connector_build >= 9));
    }
    Ok(result)
}

/// 总是读同一发现记录中的端口和凭证。离线、换进程、撤权或树无效均不会重放上次结果。
pub async fn fetch() -> Result<Hierarchy> {
    let home = dirs::home_dir().context("无法定位当前用户目录")?;
    read_tree(&home).await?.into_hierarchy()
}

// 使用连接器已有的原项移动接口。写入前调用方另核对来源、归属和目标账户。
pub(super) async fn move_item(remote: &super::model::Remote, destination: &str) -> Result<String> {
    let id = uuid::Uuid::parse_str(&remote.id).context("无效的 Apple 事项身份")?;
    let home = dirs::home_dir().context("无法定位当前用户目录")?;
    let (client, address, runtime, health) = connect(&home).await?;
    ensure!(
        health.reminders_authorized && health.connector_build >= 18,
        "提醒事项层级暂不可用"
    );
    let fields = &remote.fields;
    let result:Value=read_json(client.patch(format!("http://{address}/api/reminders/items/{id}"))
        .bearer_auth(runtime.token)
        .json(&json!({"list_id":destination, "expected":{"title":fields.title,"notes":fields.notes,"completed":fields.completed}}))).await?;
    ensure!(
        result["list_id"] == destination
            && result["title"] == fields.title
            && result["notes"] == fields.notes
            && result["completed"] == fields.completed,
        "移动后未确认原待办，请刷新核对"
    );
    Ok(result["id"]
        .as_str()
        .context("未确认移动后的事项身份")?
        .to_owned())
}

pub(super) async fn assign_section(item: &str, section: &str) -> Result<()> {
    set_section(item, Some(section)).await
}
pub(super) async fn set_section(item: &str, section: Option<&str>) -> Result<()> {
    let arguments = match section {
        Some(s) => json!([item, "--section", s]),
        None => json!([item, "--unsection"]),
    };
    let home = dirs::home_dir().context("无法定位当前用户目录")?;
    let (client, address, runtime, health) = connect(&home).await?;
    ensure!(
        health.connector_build >= 11 && health.reminders_authorized,
        "分区编辑暂不可用"
    );
    let receipt: Value = read_json(
        client
            .post(format!("http://{address}/api/reminders/organize"))
            .bearer_auth(runtime.token)
            .json(&json!({"operation":"item-section","arguments":arguments})),
    )
    .await?;
    ensure!(
        receipt["verified"] == true
            && receipt["object"]["id"]
                .as_str()
                .is_some_and(|id| id.eq_ignore_ascii_case(item))
            && match section {
                Some(s) => receipt["object"]["section_id"]
                    .as_str()
                    .is_some_and(|id| id.eq_ignore_ascii_case(s)),
                None => receipt["object"]
                    .get("section_id")
                    .is_some_and(Value::is_null),
            },
        "待办分区归属尚未确认"
    );
    Ok(())
}

#[derive(Deserialize)]
struct Tree {
    schema_version: u32,
    #[serde(default = "v2_fresh_default")]
    section_membership_fresh: bool,
    empty_group_ids: Option<BTreeSet<String>>,
    accounts: Vec<Account>,
}

#[derive(Deserialize)]
struct Account {
    #[serde(default)]
    name: String,
    groups: Vec<Group>,
    lists: Vec<List>,
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub struct Group {
    pub id: String,
    pub name: String,
}

#[derive(Deserialize)]
struct List {
    id: String,
    parent_group_id: Option<String>,
    sections: Vec<Section>,
    items: Vec<Item>,
}

#[derive(Deserialize)]
struct Item {
    id: String,
    section_id: Option<String>,
    #[cfg(test)]
    completed: bool,
}

fn eventkit_id(id: &str) -> Result<String> {
    Ok(uuid::Uuid::parse_str(id)
        .map_err(|_| anyhow!("连接器返回了无效的本机 UUID"))?
        .hyphenated()
        .to_string()
        .to_ascii_uppercase())
}

// v2 的直接读取路径省略标志，使用归属缓存时明确返回 false。
fn v2_fresh_default() -> bool {
    true
}

impl Tree {
    fn into_hierarchy(self) -> Result<Hierarchy> {
        ensure!(self.schema_version == 2, "不支持的提醒事项树版本");
        let mut result = Hierarchy {
            fresh: self.section_membership_fresh,
            empty_group_ids: self.empty_group_ids,
            ..Default::default()
        };
        for account in self.accounts {
            result.accounts.push(CatalogAccount {
                name: account.name,
                list_ids: account
                    .lists
                    .iter()
                    .map(|l| eventkit_id(&l.id))
                    .collect::<Result<_>>()?,
                groups: account.groups.clone(),
            });
            let mut groups = BTreeMap::new();
            for group in account.groups {
                ensure!(
                    groups.insert(group.id.clone(), group).is_none(),
                    "连接器返回了重复群组"
                );
            }
            for list in account.lists {
                let calendar = eventkit_id(&list.id)?;
                if let Some(parent) = list.parent_group_id {
                    let group = groups.get(&parent).context("连接器未返回列表的父群组")?;
                    result.groups.insert(calendar.clone(), group.clone());
                }
                let sections: BTreeSet<_> = list.sections.iter().map(|s| s.id.as_str()).collect();
                ensure!(
                    sections.len() == list.sections.len() && !sections.contains(""),
                    "连接器分区标识无效"
                );
                for item in list.items {
                    let reminder = eventkit_id(&item.id)?;
                    ensure!(
                        result
                            .item_lists
                            .insert(reminder.clone(), calendar.clone())
                            .is_none(),
                        "连接器返回了重复事项"
                    );
                    if let Some(section) = item.section_id {
                        if sections.contains(section.as_str()) {
                            result.membership.insert(reminder, section);
                        } else {
                            // 已删除或属于另一列表的分区：丢弃失效关联，不把残缺的快照标成实时。
                            result.fresh = false;
                        }
                    }
                }
                result.order.push(calendar.clone());
                ensure!(
                    result.sections.insert(calendar, list.sections).is_none(),
                    "连接器返回了重复列表"
                );
            }
        }
        Ok(result)
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::{Value, json};
    use std::{fs, os::unix::fs::PermissionsExt};

    const EMPTY: &str = "aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa";
    const LIST: &str = "bbbbbbbb-bbbb-bbbb-bbbb-bbbbbbbbbbbb";
    const ITEM: &str = "cccccccc-cccc-cccc-cccc-cccccccccccc";

    fn fixture() -> Value {
        json!({"schema_version":2,"accounts":[
            {"groups":[{"id":"g","name":"日常"}],"lists":[
                {"id":LIST,"parent_group_id":"g","sections":[{"id":"z","name":"收件"},{"id":"a","name":"收件"}],
                 "items":[{"id":ITEM,"section_id":"z","completed":true}]}
            ]},
            {"groups":[],"lists":[{"id":EMPTY,"parent_group_id":null,"sections":[],"items":[]}]}
        ]})
    }

    fn project(value: Value) -> Result<Hierarchy> {
        serde_json::from_value::<Tree>(value)?.into_hierarchy()
    }

    #[test]
    fn preserves_list_and_section_order_empty_nodes_and_completed_members() -> Result<()> {
        let h = project(fixture())?;
        let list = LIST.to_ascii_uppercase();
        let empty = EMPTY.to_ascii_uppercase();
        assert_eq!(h.order, [list.clone(), empty.clone()]);
        assert_eq!(h.groups[&list].id, "g");
        assert_eq!(h.groups[&list].name, "日常");
        assert!(h.sections[&empty].is_empty());
        assert_eq!(
            h.sections[&list]
                .iter()
                .map(|s| s.id.as_str())
                .collect::<Vec<_>>(),
            ["z", "a"]
        );
        assert_eq!(
            serde_json::to_value(&h.sections[&list][1])?,
            json!({"id":"a","title":"收件"})
        );
        assert_eq!(
            h.membership,
            BTreeMap::from([(ITEM.to_ascii_uppercase(), "z".into())])
        );
        assert!(h.fresh);
        Ok(())
    }

    #[test]
    fn catalog_keeps_empty_groups_in_their_original_account() -> Result<()> {
        let mut tree = fixture();
        tree["accounts"][0]["groups"]
            .as_array_mut()
            .unwrap()
            .push(json!({"id":"empty","name":"Daily"}));
        let catalog = project(tree)?;
        assert!(catalog.accounts[0].groups.iter().any(|g| g.id == "empty"));
        assert!(
            catalog.accounts[0]
                .list_ids
                .iter()
                .all(|id| catalog.order.contains(id))
        );
        Ok(())
    }

    #[test]
    fn projects_the_account_directory_with_lists_and_keeps_it_across_offline_reads() -> Result<()> {
        use crate::tasks::{
            apple_lists,
            model::{Snapshot, Store},
        };

        let mut tree = fixture();
        tree["accounts"][0]["groups"]
            .as_array_mut()
            .unwrap()
            .push(json!({"id": "empty", "name": "Daily"}));
        tree["accounts"][1]["groups"] = json!([{"id":"also-empty","name":"Daily"}]);
        let ids = [LIST.to_ascii_uppercase(), EMPTY.to_ascii_uppercase()];
        let snapshot: Snapshot = serde_json::from_value(json!({
            "calendars": ids.iter().map(|id| json!({"id":id,"title":"List","source":id,
                "sourceTitle":"iCloud","writable":true})).collect::<Vec<_>>(), "reminders":[]
        }))?;
        let mut store = Store::default();
        store.bindings.all_lists = true;
        apple_lists::project(&mut store, &snapshot, Some(&project(tree.clone())));
        let saved = serde_json::to_value(&store)?;
        assert_eq!(saved["appleCatalogAccounts"][0]["groups"][1]["id"], "empty");
        assert_eq!(
            saved["appleCatalogAccounts"][1]["groups"][0]["id"],
            "also-empty"
        );
        assert_eq!(saved["appleCatalogAccounts"][1]["listIds"][0], ids[1]);
        assert_eq!(saved["appleLists"][0]["groupId"], "g");
        let mut cached: Store = serde_json::from_value(saved)?;
        apple_lists::project(&mut cached, &snapshot, Some(&Err(anyhow!("offline"))));
        assert_eq!(cached.apple_catalog_accounts, store.apple_catalog_accounts);
        assert_eq!(cached.apple_lists[0].group_id.as_deref(), Some("g"));
        tree["accounts"][0]["groups"].as_array_mut().unwrap().pop();
        apple_lists::project(&mut cached, &snapshot, Some(&project(tree)));
        assert_eq!(cached.apple_catalog_accounts[0].groups.len(), 1);
        cached.bindings.all_lists = false;
        apple_lists::project(&mut cached, &snapshot, None);
        assert!(
            serde_json::to_value(&cached)?
                .get("appleCatalogAccounts")
                .is_none()
        );
        Ok(())
    }

    #[test]
    fn preserves_cache_signal_and_drops_invalid_links() -> Result<()> {
        let mut value = fixture();
        value["section_membership_fresh"] = json!(false);
        let h = project(value.clone())?;
        assert!(!h.fresh && h.membership.len() == 1);
        value["section_membership_fresh"] = json!(true);
        value["accounts"][1]["lists"][0]["sections"] = json!([{"id":"foreign","name":"Other"}]);
        for invalid in ["foreign", "removed"] {
            value["accounts"][0]["lists"][0]["items"][0]["section_id"] = json!(invalid);
            let h = project(value.clone())?;
            assert!(!h.fresh && h.membership.is_empty());
        }
        value["accounts"][0]["lists"][0]["items"][0]["section_id"] = Value::Null;
        let h = project(value)?;
        assert!(h.fresh && h.membership.is_empty());
        Ok(())
    }

    #[test]
    fn rejects_ambiguous_identities_and_unknown_schema() {
        let mut v = fixture();
        v["accounts"][1]["lists"][0]["id"] = json!(LIST.to_ascii_uppercase());
        assert!(project(v).is_err());
        let mut v = fixture();
        v["accounts"][1]["lists"][0]["items"] =
            json!([{"id":ITEM.to_ascii_uppercase(),"completed":false}]);
        assert!(project(v).is_err());
        let mut v = fixture();
        v["schema_version"] = json!(3);
        assert!(project(v).is_err());
    }

    #[test]
    fn credentials_can_only_target_the_discovered_literal_loopback() {
        let mut runtime = Runtime {
            url: None,
            port: Some(3210),
            token: "fixture".into(),
            pid: 1,
        };
        assert_eq!(runtime.address().unwrap().to_string(), "127.0.0.1:3210");
        for (url, expected) in [
            ("http://localhost:3210", "127.0.0.1:3210"),
            ("http://[::1]:3210", "[::1]:3210"),
        ] {
            runtime.url = Some(url.into());
            assert_eq!(runtime.address().unwrap().to_string(), expected);
        }
        for url in [
            "bad",
            "https://127.0.0.1:3210",
            "http://example.org:3210",
            "http://127.0.0.1:3211",
            "http://localhost:3210/other",
            "http://x@127.0.0.1:3210",
            "http://localhost:3210/?x=1",
            "http://localhost:3210/#x",
            "http://127.0.0.1.example.org:3210",
        ] {
            runtime.url = Some(url.into());
            assert!(runtime.address().is_err());
        }
    }

    #[tokio::test]
    async fn reloads_private_discovery_and_rejects_invalid_preferred_file() -> Result<()> {
        let tmp = tempfile::tempdir()?;
        let shared = tmp.path().join(SHARED);
        let legacy = tmp.path().join(LEGACY);
        for path in [&legacy, &shared] {
            fs::create_dir_all(path.parent().unwrap())?;
        }
        assert!(discover(tmp.path()).await.is_err());
        let save = |path: &Path, port| -> Result<()> {
            fs::write(
                path,
                serde_json::to_vec(&json!({"port":port,"pid":1,"token":"fixture"}))?,
            )?;
            Ok(fs::set_permissions(
                path,
                fs::Permissions::from_mode(0o600),
            )?)
        };
        save(&legacy, 3210)?;
        assert_eq!(discover(tmp.path()).await?.port, Some(3210));
        std::os::unix::fs::symlink(&legacy, &shared)?;
        save(&legacy, 3211)?;
        assert_eq!(discover(tmp.path()).await?.port, Some(3211));
        fs::remove_file(&shared)?;
        save(&shared, 3212)?;
        assert_eq!(discover(tmp.path()).await?.port, Some(3212));
        fs::set_permissions(&shared, fs::Permissions::from_mode(0o644))?;
        assert!(discover(tmp.path()).await.is_err());
        Ok(())
    }

    #[cfg(target_os = "macos")]
    #[tokio::test]
    async fn authenticated_tree_redirect_is_rejected_without_reading_its_body() -> Result<()> {
        use axum::{
            Router,
            extract::OriginalUri,
            http::{HeaderMap, StatusCode, header},
            routing::get,
        };
        let listener = tokio::net::TcpListener::bind((Ipv4Addr::LOCALHOST, 0)).await?;
        let port = listener.local_addr()?.port();
        let app = Router::new()
            .route("/api/health", get(|headers: HeaderMap| async move {
                assert!(!headers.contains_key(header::AUTHORIZATION));
                axum::Json(json!({"ok":true,"service":"reminders-connector","protocolVersion":1,"remindersAuthorized":true}))
            }))
            .route("/api/reminders/tree", get(|headers: HeaderMap, uri: OriginalUri| async move {
                assert_eq!(uri.0.path_and_query().unwrap().as_str(), TREE);
                assert_eq!(headers[header::AUTHORIZATION], "Bearer fixture");
                (StatusCode::FOUND, [(header::LOCATION, "/other")], "private fixture body")
            }))
            .route("/other", get(|| async { "unexpected redirect" }));
        let server = tokio::spawn(async move { axum::serve(listener, app).await });
        let tmp = tempfile::tempdir()?;
        let path = tmp.path().join(SHARED);
        fs::create_dir_all(path.parent().unwrap())?;
        fs::write(
            &path,
            serde_json::to_vec(&json!({
                "port":port, "token":"fixture","pid":std::process::id()
            }))?,
        )?;
        fs::set_permissions(path, fs::Permissions::from_mode(0o600))?;
        let error = read_tree(tmp.path()).await.err().context("应拒绝重定向")?;
        assert_eq!(error.to_string(), "提醒事项连接器返回 HTTP 302");
        server.abort();
        Ok(())
    }

    // 仅手动运行。本机两个已授权客户端各读一次，不落盘、不输出 ID、名称或正文。
    #[cfg(target_os = "macos")]
    #[tokio::test]
    #[ignore = "需要已授权的本机 Reminders Connector 和 remindctl"]
    async fn live_eventkit_ids_match_connector() -> Result<()> {
        #[derive(Deserialize)]
        struct Id {
            id: String,
        }
        #[derive(Deserialize)]
        #[serde(rename_all = "camelCase")]
        struct NativeItem {
            id: String,
            #[serde(rename = "listID")]
            list_id: String,
            is_completed: bool,
        }

        async fn native<T: DeserializeOwned>(cmd: &str) -> Result<Vec<T>> {
            let out = timeout(
                Duration::from_secs(35),
                Command::new("/opt/homebrew/bin/remindctl")
                    .args([cmd, "--no-input", "--json"])
                    .kill_on_drop(true)
                    .output(),
            )
            .await??;
            ensure!(out.status.success(), "EventKit 只读查询失败");
            serde_json::from_slice(&out.stdout).map_err(|_| anyhow!("EventKit 响应无效"))
        }
        let tree = read_tree(&dirs::home_dir().context("缺少用户目录")?).await?;
        let mut expected = BTreeMap::new();
        for list in tree.accounts.iter().flat_map(|a| &a.lists) {
            let calendar = eventkit_id(&list.id)?;
            for item in &list.items {
                expected.insert(eventkit_id(&item.id)?, (calendar.clone(), item.completed));
            }
        }
        let h = tree.into_hierarchy()?;
        let native_lists: BTreeSet<_> = native::<Id>("list")
            .await?
            .into_iter()
            .map(|l| l.id)
            .collect();
        let native_items: BTreeMap<_, _> = native::<NativeItem>("all")
            .await?
            .into_iter()
            .map(|i| (i.id, (i.list_id, i.is_completed)))
            .collect();
        let lists = h
            .order
            .iter()
            .filter(|id| native_lists.contains(*id))
            .count();
        let items = expected
            .iter()
            .filter(|(id, pair)| native_items.get(*id) == Some(*pair))
            .count();
        let completed = expected.values().filter(|(_, done)| *done).count();
        let project_lists = h
            .groups
            .values()
            .filter(|group| group.name == "Project")
            .count();
        let daily_lists = h
            .groups
            .values()
            .filter(|group| group.name == "日常")
            .count();
        let daily_sections: usize = h
            .groups
            .iter()
            .filter(|(_, group)| group.name == "日常")
            .map(|(id, _)| h.sections[id].len())
            .sum();
        let members = h
            .membership
            .iter()
            .filter(|(id, section)| {
                native_items
                    .get(*id)
                    .and_then(|(list, _)| h.sections.get(list))
                    .is_some_and(|ss| ss.iter().any(|s| &s.id == *section))
            })
            .count();
        println!(
            "calendars={lists}/{} items={items}/{} completed={completed} memberships={members}/{} fresh={} project_lists={project_lists} daily_lists={daily_lists} daily_sections={daily_sections}",
            h.order.len(),
            expected.len(),
            h.membership.len(),
            u8::from(h.fresh)
        );
        ensure!(
            !h.order.is_empty() && !expected.is_empty(),
            "没有可交叉核对的真实数据"
        );
        ensure!(
            lists == h.order.len() && items == expected.len() && members == h.membership.len(),
            "部分真实 ID、所属列表或完成状态未匹配"
        );
        Ok(())
    }
}
