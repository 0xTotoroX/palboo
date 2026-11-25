// [INPUT]: Private runtime record and local service router.
// [OUTPUT]: Authenticated CLI requests over an instance-specific Unix socket or a legacy TCP endpoint.
// [POS]: Transport only. Both listeners use the same API and shutdown signal.
// [PROTOCOL]: 变更时更新此头部，然后检查 AGENTS.md。
use crate::{config::Paths, lifecycle::Runtime};
use anyhow::{Context, Result, ensure};
use serde::{Deserialize, Serialize};
use std::{
    os::unix::{fs::PermissionsExt, net::UnixListener},
    path::PathBuf,
};

#[derive(Serialize, Deserialize)]
pub(crate) struct Endpoint {
    #[serde(flatten)]
    pub runtime: Runtime,
    #[serde(
        rename = "configSocket",
        default,
        skip_serializing_if = "Option::is_none"
    )]
    pub socket: Option<PathBuf>,
}

impl Endpoint {
    pub fn read(paths: &Paths) -> Result<Self> {
        let bytes = std::fs::read(paths.runtime()).context("后台未运行；请先打开 Palboo")?;
        serde_json::from_slice(&bytes).context("运行信息无效")
    }

    pub fn client(&self) -> Result<reqwest::Client> {
        let Some(path) = &self.socket else {
            return Ok(crate::config::local_client());
        };
        use std::os::unix::fs::{FileTypeExt, MetadataExt};
        let parent = std::fs::symlink_metadata(path.parent().context("配置套接字路径无效")?)?;
        let socket = std::fs::symlink_metadata(path).context("当前后台的配置套接字不可用")?;
        let uid = unsafe { libc::geteuid() };
        ensure!(
            parent.is_dir()
                && parent.uid() == uid
                && parent.mode() & 0o077 == 0
                && socket.file_type().is_socket()
                && socket.uid() == uid,
            "配置套接字归属或权限无效"
        );
        Ok(crate::config::local_client_builder()
            .unix_socket(path.clone())
            .redirect(reqwest::redirect::Policy::none())
            .build()?)
    }
}

pub(crate) struct Listener {
    directory: tempfile::TempDir,
    socket: UnixListener,
}

impl Listener {
    pub fn bind() -> Result<Self> {
        // Keep sockaddr_un short even for deeply nested source worktrees.
        let directory = tempfile::Builder::new()
            .prefix("palboo-")
            .permissions(std::fs::Permissions::from_mode(0o700))
            .tempdir()?;
        let path = directory.path().join("config.sock");
        let socket = UnixListener::bind(&path)?;
        std::fs::set_permissions(path, std::fs::Permissions::from_mode(0o600))?;
        socket.set_nonblocking(true)?;
        Ok(Self { directory, socket })
    }

    pub fn path(&self) -> PathBuf {
        self.directory.path().join("config.sock")
    }

    pub fn listener(&self) -> std::io::Result<tokio::net::UnixListener> {
        tokio::net::UnixListener::from_std(self.socket.try_clone()?)
    }
}
