# Palboo Codex 插件

一个插件随 App 签名分发。沿用 task-progress@palboo-local 的安装身份升级。Palboo 设置负责首次安装，启动时只自动升级已启用的安装。聚合技能按需加载委派、Grok Bot 和进度说明。

| 入口 | 职责 |
| --- | --- |
| `skills/palboo/references/progress.md` | 当前 Codex 主聊天识别长任务、在关键节点提炼进度、按 run 与模块更新，执行已报告的下一步前回读用户选择 |
| `skills/palboo/SKILL.md` | 唯一聚合技能；按请求读取 references 中的 CLI、Bot 或进度说明 |
| `.mcp.json`、`scripts/grokbot.py` | stdio MCP，连接本机 BDK，按名单、账号与可用性调用四种限定工具；原生 `@` 搜索复用 Palboo CLI 的现有 Bot 和本机 Agent 目录，选取只读引用 |
| `scripts/task.sh` | 保留环境中的聊天身份与 CLI 参数，调用 Palboo 的 `tasks progress` 或 `tasks progress-status`，附加 `--local-only --active-only` 核验本地独立存储与完成后清除正文两项能力。优先使用显式的 `PALBOO_BIN`，其次是标准位置的 App、PATH 和源码安装位置 |
| `hooks/hooks.json` | 分别审阅两个钩子。`UserPromptSubmit` 通过 `scripts/grokbot.py --prompt-submit` 识别同行任务前、中、后的 `@名称`，也接受旧草稿的 `「名称」`。同行任务只占本行，独占行的标记向后收集到空行或下一标记，保留代码围栏内容。复用本机目录核对名称、类型与可用性，只把行号和已核对目标经 additionalContext 交给当前聊天。不可用或重名的标记仍结束上一个范围。钩子不派发任务，不回显正文。`PostToolUse` 仅匹配更新计划、创建／更新目标、桌面更新工作摘要这四个工具名，忽略输入并返回固定进度提示。 |
| `.codex-plugin/plugin.json`、`assets/icon.png` | 指定技能、MCP、钩子和版本；插件详情与输入菜单共用从 `ui/icon.png` 缩放的正式 Palboo 图标。注册验收同时核对技能和钩子 |

命令行 `palboo plugin status/install/update` 与设置页共用管理实现。显式 install 可重装当前版本。升级只停用内容精确匹配的旧独立技能；保留自定义技能和已有全局 MCP 注册。Codex 为本地 stdio 命令传入 CODEX_HOME；入口按随包版本定位已安装脚本。升版时同步 manifest 与 .mcp.json 并验收自定义 CODEX_HOME。

**触发边界。** Codex 可按任务和技能描述自动选用。不同宿主提供的工具各异。本轮调用匹配工具时，钩子会再提示代理判断是否到了报告时机。`turn/plan/updated` 提供本轮计划文字及三种计划状态。一个计划项完成或一轮结束都不足以确认整个长任务交付。实际阻塞、用户干预、稳定模块身份仍由执行代理判断。插件按需运行，没有聊天监视器。[Codex hooks](https://developers.openai.com/codex/hooks) · [技能发现](https://developers.openai.com/codex/skills)

**验收。** 用随包市场在隔离的 Codex 用户目录安装插件，从仓库外的空工作目录核对 `skills/list` 和 `hooks/list`。用合成任务、关闭同步的独立 Palboo 数据目录检查同一 UUID 的进度与回读。暂缓的下一步应跳过，编辑过的下一步按最新授权执行。普通操作无须创建 run。回读与实际动作之间仍有时间差，已经开始的进程不会因此取消。

从源码根目录验收一份已经构建的 App。以下命令只读取指定的 App，安装、任务数据及模拟的用户修改都在临时目录。三项测试均应通过。

```sh
PALBOO_TEST_APP="/Applications/Palboo.app" \
PALBOO_TEST_CODEX="/Applications/ChatGPT.app/Contents/Resources/codex-cli/bin/codex" \
node --test tests/task-progress.test.mjs
```
