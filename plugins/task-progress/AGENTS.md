# Palboo Codex 插件

一个插件随 App 签名分发。沿用 task-progress@palboo-local 的安装身份升级。Palboo 设置负责首次安装，启动时只自动升级已启用的安装。聚合技能按需加载委派、Grok Bot 和进度说明。

| 入口 | 职责 |
| --- | --- |
| `skills/palboo/references/progress.md` | 当前 Codex 主聊天按原生目标编号识别需要跟进的任务、在关键节点提炼进度、按 run 与模块更新，执行已报告的下一步前回读用户选择 |
| `skills/palboo/SKILL.md` | 唯一聚合技能；按请求读取 references 中的 CLI、Bot 或进度说明 |
| `.mcp.json`、`scripts/grokbot.py` | stdio MCP，连接本机 BDK，按名单、账号与可用性调用四种限定工具，咨询另受 Palboo 委派总开关控制；原生 `@` 搜索复用 Palboo CLI 的现有 Bot 和本机 Agent 目录，选取只读引用 |
| `scripts/task.sh` | 保留当前聊天身份。用 `progress-goal` 读取原生目标编号与状态，用 `progress`、`progress-status` 写入和回读进度。优先使用显式的 `PALBOO_BIN`，其次是标准位置的 App、PATH 和源码安装位置 |
| `.codex-plugin/plugin.json`、`assets/icon.png` | 指定技能、MCP 和版本。插件详情与输入菜单共用从 `ui/icon.png` 缩放的正式图标 |

命令行 `palboo plugin status/install/update` 与设置页共用管理实现。显式 install 可重装当前版本。升级只停用内容精确匹配的旧独立技能；保留自定义技能和已有全局 MCP 注册。Codex 为本地 stdio 命令传入 CODEX_HOME；入口按随包版本定位已安装脚本。升版时同步 manifest 与 .mcp.json 并验收自定义 CODEX_HOME。

Codex 在已有原生目标的聊天中按聚合技能汇报进展。后端核对当前聊天与目标编号。启动目标后使用同一编号上报，暂停时保留，恢复时接续。真实阻塞、用户调整和交付状态仍由执行聊天报告。

**验收。** 在隔离的 Codex 用户目录安装随包市场，核对 `skills/list` 与 MCP 连接，确认升级后两条旧钩子已撤除。用一个无目标聊天和一个原生目标验证拒报、连续上报、调整回读及收尾。

从源码根目录验收一份已经构建的 App。以下命令只读取指定的 App，安装、任务数据及模拟的用户修改都在临时目录。验收脚本覆盖插件安装和升级、委派目录及目标进度。

```sh
PALBOO_TEST_APP="/Applications/Palboo.app" \
PALBOO_TEST_CODEX="/Applications/ChatGPT.app/Contents/Resources/codex-cli/bin/codex" \
node --test tests/task-progress.test.mjs
```
