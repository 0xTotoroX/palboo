# Palboo 长任务进度

两个插件共用 Palboo 的本地市场，可单独安装。技能、钩子与命令都随 App 签名分发。

| 入口 | 职责 |
| --- | --- |
| `skills/task-progress/SKILL.md` | 当前 Codex 主聊天识别长任务、在关键节点提炼进度、按 run 与模块更新，执行已报告的下一步前回读用户选择 |
| `scripts/task.sh` | 保留环境中的聊天身份与 CLI 参数，调用 Palboo 的 `tasks progress` 或 `tasks progress-status`，附加 `--local-only --active-only` 核验本地独立存储与完成后清除正文两项能力。优先使用显式的 `PALBOO_BIN`，其次是标准位置的 App、PATH 和源码安装位置 |
| `hooks/hooks.json` | 受信任后，在 `PostToolUse` 精确匹配更新计划、创建／更新目标、桌面更新工作摘要这四个工具名时返回固定的技能提示。忽略输入，不读取转录文件。普通终端命令、目标查询、结束一轮都不匹配 |
| `.codex-plugin/plugin.json` | 指定技能目录、版本和钩子路径。桌面内置 Codex 0.171.0-alpha.13.2 与 CLI 0.172.0 的注册验收须同时核对技能和钩子 |

**触发边界。** Codex 可按任务和技能描述自动选用。不同宿主提供的工具各异。本轮调用匹配工具时，钩子会再提示代理判断是否到了报告时机。`turn/plan/updated` 提供本轮计划文字及三种计划状态。一个计划项完成或一轮结束都不足以确认整个长任务交付。实际阻塞、用户干预、稳定模块身份仍由执行代理判断。插件按需运行，没有聊天监视器。[Codex hooks](https://developers.openai.com/codex/hooks) · [技能发现](https://developers.openai.com/codex/skills)

**验收。** 用随包市场在隔离的 Codex 用户目录安装插件，从仓库外的空工作目录核对 `skills/list` 和 `hooks/list`。用合成任务、关闭同步的独立 Palboo 数据目录检查同一 UUID 的进度与回读。暂缓的下一步应跳过，编辑过的下一步按最新授权执行。普通操作无须创建 run。回读与实际动作之间仍有时间差，已经开始的进程不会因此取消。

从源码根目录验收一份已经构建的 App。以下命令只读取指定的 App，安装、任务数据及模拟的用户修改都在临时目录。两项测试均应通过。

```sh
PALBOO_TEST_APP="/Applications/Palboo.app" \
PALBOO_TEST_CODEX="/Applications/ChatGPT.app/Contents/Resources/codex-cli/bin/codex" \
node --test tests/task-progress.test.mjs
```
