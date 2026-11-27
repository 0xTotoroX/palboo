// [INPUT]: Palboo 下载并校验的 macOS arm64 CodexHost 0.28.0。
// [OUTPUT]: 具有独立安装路径的标题兼容副本，供原有启动、归属及回退流程使用。
// [POS]: 仅处理临时标题请求中重复关闭 codex_app 的配置。
// [PROTOCOL]: 变更时同步 codex_host/AGENTS.md。
use anyhow::{Context, Result, ensure};
use sha2::{Digest, Sha256};
use std::path::{Path, PathBuf};
use std::time::Duration;

const UPSTREAM_SHA: &str = "a39839bf698f20f6de7fbc149360960d60966e69a90c90b7644ef8a737f02937";
const ORIGINAL: &str = r#"  const servers = params2.config.mcp_servers;
  const entries = Object.entries(servers);
  if (entries.length === 0) return void 0;"#;
const FIXED: &str = r#"  const servers = { ...params2.config.mcp_servers };
  const entry = servers.codex_app;
  const explicit = params2.config["mcp_servers.codex_app"];
  const duplicate = isObject2(entry) && entry.enabled === false && Object.keys(entry).length === 1 &&
    isObject2(explicit) && explicit.enabled === false && explicit.command === "" && Object.keys(explicit).length === 2 &&
    !Object.keys(params2.config).some(key => key.startsWith("mcp_servers.codex_app."));
  if (duplicate) delete servers.codex_app;
  const entries = Object.entries(servers);
  if (entries.length === 0 && !duplicate) return void 0;"#;

pub(super) async fn prepare(directory: &Path, upstream: &Path) -> Result<PathBuf> {
    let package = super::resource_root(upstream)?;
    let runtime = Path::new("app/host-runtime.mjs");
    let original = std::fs::read_to_string(package.join(runtime))?;
    ensure!(
        format!("{:x}", Sha256::digest(original.as_bytes())) == UPSTREAM_SHA
            && original.matches(ORIGINAL).count() == 1,
        "CodexHost 0.28.0 标题模块与已验证发布包不符"
    );
    let fixed = original.replacen(ORIGINAL, FIXED, 1);
    let digest = format!("{:x}", Sha256::digest(fixed.as_bytes()));
    let cache = directory.join(format!("palboo-title-{digest}"));
    let relative = Path::new("node_modules/@codexhost/cli-darwin-arm64");
    if !cache.exists() {
        let stage = tempfile::Builder::new()
            .prefix("title-")
            .tempdir_in(directory)?;
        let copy = stage.path().join(relative);
        std::fs::create_dir_all(copy.parent().context("兼容包路径无效")?)?;
        // APFS 写时复制保留所有资源的相对位置及其原有可执行权限。
        super::output(
            Path::new("/bin/cp"),
            &[
                "-cRp",
                package.to_str().context("安装路径无效")?,
                copy.to_str().context("缓存路径无效")?,
            ],
            Duration::from_secs(60),
        )
        .await?;
        crate::config::write_private(&copy.join(runtime), fixed.as_bytes())?;
        let node = super::find_node().context("需要 Node.js 校验标题兼容副本")?;
        super::output(
            &node,
            &[
                "--check",
                copy.join(runtime).to_str().context("缓存路径无效")?,
            ],
            Duration::from_secs(10),
        )
        .await?;
        if let Err(error) = std::fs::rename(stage.path(), &cache)
            && !cache.is_dir()
        {
            return Err(error.into());
        }
    }
    let copy = cache.join(relative);
    ensure!(
        std::fs::read(copy.join(runtime))? == fixed.as_bytes(),
        "标题兼容副本校验失败"
    );
    Ok(copy.join("bin/codexhost"))
}

#[cfg(test)]
mod tests {
    #[test]
    fn removes_only_the_identical_title_disable() {
        let script = format!(
            r#"const assert = require("node:assert/strict");
const isObject2 = value => value !== null && typeof value === "object" && !Array.isArray(value);
function entriesFor(params2) {{ {} return entries; }}
const disabled = {{enabled:false}};
const explicit = {{command:"", enabled:false}};
function config(entry, separate, more = {{}}) {{
  return {{mcp_servers:{{codex_app:entry,cua_repl:disabled}}, "mcp_servers.codex_app":separate, ...more}};
}}
const exact = config(disabled, explicit);
assert.deepEqual(entriesFor({{config:exact}}), [["cua_repl",disabled]]);
assert.deepEqual(exact,config(disabled,explicit));
assert.deepEqual(entriesFor({{config:{{...exact,mcp_servers:{{codex_app:disabled}}}}}}), []);
for (const candidate of [
    config({{enabled:true}},explicit), config({{...disabled,args:[]}},explicit),
    config(disabled,{{...explicit,enabled:true}}), config(disabled,{{...explicit,command:"node"}}),
    config(disabled,{{...explicit,args:[]}}), config(disabled,undefined),
    config(disabled,explicit,{{"mcp_servers.codex_app.enabled":true}}),
]) assert.deepEqual(entriesFor({{config:candidate}}),Object.entries(candidate.mcp_servers));"#,
            super::FIXED
        );
        let output = std::process::Command::new(super::super::find_node().unwrap())
            .args(["-e", &script])
            .output()
            .unwrap();
        assert!(
            output.status.success(),
            "{}",
            String::from_utf8_lossy(&output.stderr)
        );
    }
}
