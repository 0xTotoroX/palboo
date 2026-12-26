# Palboo Codex 插件

一个插件随 App 签名分发。沿用 task-progress@palboo-local 的安装身份升级。Palboo 设置负责首次安装，启动时只自动升级已启用的安装。聚合技能按需加载委派、Grok Bot 与跨 Agent 历史查找。原生步骤清单由 [Palboo 开关](../../src/agent_plan.rs) 单独管理，启用后新聊天直接读取全局规则。

| 入口 | 职责 |
| --- | --- |
| `skills/palboo/SKILL.md` | 唯一聚合技能（覆盖 Codex、Antigravity、本机 Grok 三端互派与三向只读查历史，云端 Grok Bot 仅接收咨询；仅 Codex 涉及原生 `@` 联想与 `update_plan` 全局规则）；按请求读取 references 中的 CLI、Bot 或历史查找说明，不单独启用步骤清单 |
| `skills/palboo/scripts/antigravity.py` | 用户明确要求时由技能只读查询本机 Antigravity 索引和指定会话的可见消息 |
| `.mcp.json`、`scripts/grokbot.py` | stdio MCP，连接本机 BDK，按名单、账号与可用性调用四种限定工具，咨询另受 Palboo 委派总开关控制（未设 `CODEX_HOME` 时回落 `~/.codex`）；默认提供 Codex 原生 `@` 搜索（复用 Palboo CLI 的现有 Bot 和本机 Agent 目录，选取只读引用），传入 `--no-mentions` 或 `PALBOO_GROKBOT_NO_MENTIONS=1` 时仅暴露 `call_tool`，适配 Magpie 等非 Codex MCP 客户端 |
| `.codex-plugin/plugin.json`、`assets/icon.png` | 指定技能、MCP 和版本。插件详情与输入菜单共用从 `ui/icon.png` 缩放的正式图标 |

命令行 `palboo plugin status/install/update` 与设置页共用管理实现。显式 install 可重装当前版本。升级只停用内容精确匹配的旧独立技能；保留自定义技能和已有全局 MCP 注册。Codex 为本地 stdio 命令传入 CODEX_HOME；入口按随包版本定位已安装脚本。升版时同步 manifest 与 .mcp.json 并验收自定义 CODEX_HOME。

**验收。** 在隔离的 Codex 用户目录安装随包市场，核对 `skills/list` 与 MCP 连接，确认升级后两条旧钩子和旧进度脚本已撤除。

```sh
PALBOO_TEST_APP="/Applications/Palboo.app" \
PALBOO_TEST_CODEX="/Applications/ChatGPT.app/Contents/Resources/codex-cli/bin/codex" \
node --test tests/task-progress.test.mjs
```
