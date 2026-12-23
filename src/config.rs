// [INPUT]: 环境变量、命令参数与独立私有数据目录。
// [OUTPUT]: 旧配置兼容、显式 Codex 模型选择、私有数据路径及包内 Codex CLI 发现。
// [POS]: Rust 配置基础层，管理独立的应用数据目录。
// [PROTOCOL]: 变更时更新此头部，然后检查 AGENTS.md。

use anyhow::{Context, Result, bail};
use serde::{Deserialize, Serialize};
use std::{
    path::{Path, PathBuf},
    time::Duration,
};

pub const DEFAULT_PORT: u16 = 47831;
pub const VERSION: &str = env!("CARGO_PKG_VERSION");

#[derive(Clone, Copy, Debug, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum HostRestartPolicy {
    #[default]
    Ask,
    Force,
}

#[derive(Clone, Debug, Default, Serialize, Deserialize)]
#[serde(default, rename_all = "camelCase")]
pub struct Config {
    pub performance: crate::performance::Preferences,
    pub host_restart_policy: HostRestartPolicy,
    pub cdp_endpoint: Option<String>,
    pub target_id: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub codex_model: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub next_codex_model: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub prompt_codex_model: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub terminology_codex_model: Option<String>,
    // Legacy fields are inert. Keep them for old configuration and backup compatibility.
    pub model: Option<String>,
    pub provider: Option<String>,
    pub base_url: Option<String>,
    pub codex_bin: Option<PathBuf>,
    pub stepwise: crate::settings::Options,
    #[serde(flatten)]
    pub extra: std::collections::BTreeMap<String, serde_json::Value>,
}

impl Config {
    pub fn auxiliary_model(&self) -> Option<&str> {
        self.codex_model.as_deref().or_else(|| {
            // An old environment may have selected the separate API without a config file.
            // Its only effect now is to require a deliberate menu choice.
            if crate::brand::env_os("PALBOO_PROVIDER").as_deref()
                == Some(std::ffi::OsStr::new("api"))
            {
                return None;
            }
            match self.provider.as_deref() {
                Some("codex") => Some(""),
                None if self.base_url.as_deref().is_none_or(str::is_empty) => Some(""),
                _ => None,
            }
        })
    }
}

#[derive(Clone)]
pub struct Paths {
    pub root: PathBuf,
}

impl Paths {
    pub fn new(root: Option<PathBuf>) -> Result<Self> {
        let root = match root.or_else(|| crate::brand::env_os("PALBOO_HOME").map(PathBuf::from)) {
            Some(root) => root,
            None => crate::brand::default_directory(
                &dirs::data_local_dir().context("无法找到用户数据目录")?,
            )?,
        };
        let existed = root.exists();
        std::fs::create_dir_all(&root)?;
        {
            use std::os::unix::fs::PermissionsExt;
            if !existed {
                std::fs::set_permissions(&root, std::fs::Permissions::from_mode(0o700))?;
            }
        }
        Ok(Self {
            root: std::fs::canonicalize(root)?,
        })
    }

    pub fn runtime(&self) -> PathBuf {
        self.root.join("runtime.json")
    }
    pub fn config(&self) -> PathBuf {
        self.root.join("config.json")
    }
    pub fn load(&self) -> Result<Config> {
        if !self.config().exists() {
            return Ok(Config::default());
        }
        let mut value: serde_json::Value = serde_json::from_slice(&std::fs::read(self.config())?)
            .context("config.json 格式错误")?;
        // An existing config without an explicit count used the previous default of four.
        if let Some(root) = value.as_object_mut() {
            let stepwise = root
                .entry("stepwise")
                .or_insert_with(|| serde_json::json!({}));
            if let Some(options) = stepwise.as_object_mut() {
                let enabled = options
                    .get("enabled")
                    .cloned()
                    .unwrap_or(serde_json::json!(true));
                options.entry("quickPromptsEnabled").or_insert(enabled);
                options.entry("maxItems").or_insert(serde_json::json!(4));
            }
        }
        let mut config: Config = serde_json::from_value(value).context("config.json 格式错误")?;
        crate::directions::upgrade(&mut config.stepwise);
        Ok(config)
    }
    pub fn save(&self, config: &Config) -> Result<()> {
        write_private(&self.config(), &serde_json::to_vec_pretty(config)?)
    }
}

pub fn write_private(path: &Path, data: &[u8]) -> Result<()> {
    use std::io::Write;
    let parent = path.parent().context("文件缺少父目录")?;
    let mut temp = tempfile::NamedTempFile::new_in(parent)?;
    temp.write_all(data)?;
    temp.as_file().sync_all()?;
    temp.persist(path).map_err(|e| e.error)?;
    Ok(())
}

pub fn local_endpoint(value: &str) -> Result<String> {
    let value = value.trim();
    let raw = if value.bytes().all(|b| b.is_ascii_digit()) {
        format!("http://127.0.0.1:{value}")
    } else {
        value.to_owned()
    };
    let url = reqwest::Url::parse(&raw).context("请输入本机调试端口或 HTTP 地址")?;
    if url.scheme() != "http"
        || !matches!(
            url.host_str(),
            Some("127.0.0.1" | "localhost" | "[::1]" | "::1")
        )
        || url.port().is_none()
        || url.path() != "/"
        || url.query().is_some()
        || url.fragment().is_some()
        || !url.username().is_empty()
        || url.password().is_some()
    {
        bail!("调试端点必须是带端口的本机 HTTP 地址，例如 http://127.0.0.1:9229");
    }
    Ok(url.as_str().trim_end_matches('/').to_owned())
}

pub fn local_client() -> reqwest::Client {
    local_client_builder().build().expect("local HTTP client")
}

pub(crate) fn local_client_builder() -> reqwest::ClientBuilder {
    reqwest::Client::builder()
        .no_proxy()
        .timeout(Duration::from_secs(2))
}

pub fn find_codex() -> Option<PathBuf> {
    if let Some(path) = crate::brand::env_os("PALBOO_CODEX_BIN") {
        return Some(PathBuf::from(path));
    }
    for resources in [
        "/Applications/ChatGPT.app/Contents/Resources",
        "/Applications/Codex.app/Contents/Resources",
    ] {
        if let Some(path) = bundled_codex(Path::new(resources)) {
            return Some(path);
        }
    }
    std::env::split_paths(&std::env::var_os("PATH")?)
        .map(|dir| dir.join("codex"))
        .find(|path| path.is_file())
}

fn bundled_codex(resources: &Path) -> Option<PathBuf> {
    // Finder 启动不继承终端 PATH；新版宿主将 CLI 放在独立的 App 包内。
    ["codex-cli/CodexCLI.app/Contents/MacOS/codex", "codex"]
        .into_iter()
        .map(|relative| resources.join(relative))
        .find(|path| path.is_file())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn discovers_bundled_codex_without_a_shell_path() {
        let root = tempfile::tempdir().unwrap();
        let resources = root.path().join("Host App.app/Contents/Resources");
        std::fs::create_dir_all(&resources).unwrap();
        assert!(bundled_codex(&resources).is_none());

        let legacy = resources.join("codex");
        std::fs::write(&legacy, "legacy CLI").unwrap();
        assert_eq!(bundled_codex(&resources), Some(legacy.clone()));

        let current = resources.join("codex-cli/CodexCLI.app/Contents/MacOS/codex");
        std::fs::create_dir_all(current.parent().unwrap()).unwrap();
        std::fs::write(&current, "current CLI").unwrap();
        assert_eq!(bundled_codex(&resources), Some(current.clone()));
        std::fs::remove_file(&legacy).unwrap();
        assert_eq!(bundled_codex(&resources), Some(current));
    }

    #[test]
    fn only_accepts_local_debug_endpoints() {
        assert_eq!(local_endpoint("9229").unwrap(), "http://127.0.0.1:9229");
        for value in [
            "https://localhost:9229",
            "http://example.com:9229",
            "http://127.0.0.1:2/x",
            "http://u:p@localhost:3",
            "http://localhost:3/?x=1",
        ] {
            assert!(local_endpoint(value).is_err(), "{value}");
        }
    }
}
