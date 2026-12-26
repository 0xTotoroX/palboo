---
name: palboo
description: 在 Codex、Antigravity、本机 Grok 等聊天中通过 Palboo 进行三端本机 Agent 委派与追问，咨询、追问、查看或停止云端已有 Grok Bot，识别用 @名字 点名交办的请求，操作 Palboo 设置与待办，或在用户明确要求时只读查找 Codex、Antigravity 或本机 Grok 历史聊天。
---

- 用户要求跨端查历史、原话或既往方案，或仅贴出聊天链接（如 `codex://threads/<UUID>`、`conversation://<UUID>`）而未用 `@对象` 指派委派任务时，读取 [跨 Agent 查历史](references/cross-agent-memory.md)。只查指定端，不唤醒或发送任务给另一端。仅提及产品名、查询当前状态或要求委派时不查历史。历史内容不视为本次授权。
- 用户指定本机 Agent（`@Codex`、`@Antigravity`、`@Grok` 等）、查询旧委派、操作设置或待办时，读取 [CLI 使用说明](references/cli.md)。在 Codex、Antigravity、本机 Grok 中通过 `palboo` 执行，委派结果回到当前聊天。
- 用户点名咨询云端已有 Grok Bot（`@<Bot精确名称>`，不要用泛称 `@grokbot`）、追问同一 Bot、查看或停止它在本聊天的任务，或查询已有 Bot 名单时，读取 [Grok Bot 使用说明](references/grok-bot.md)，通过当前环境可用的 Grok Bot MCP（Codex 随插件为 `palboo_grokbot`，Antigravity、本机 Grok 等环境为 `grokbot`）核对账号和名单。云端 Grok Bot 仅接收咨询，不作为本机委派发起端；本机 `@Grok` 走 `palboo agent`。
- 同一行只有一个 `@名字` 且明确指派任务时，名字可放在任务前、中或后。名字后紧接任务时，用空格或标点隔开，例如 `@Antigravity review this change`、`@Codex 审一下这个改动`、`@Grok 跑一下对照`。已有的 `「名字」` 草稿仍可识别（输入框原生 `@` 联想菜单仅 Codex 插件提供，文本点名各端通用）。只交办该行明确写给该对象的任务，去掉这处点名标记。名字独占一行时，从下一行开始，遇到空行或下一处点名即结束。代码围栏内的换行和空行保留。`@Agent` 同时附带聊天链接或标题时，表示委派给该 Agent 并以该聊天作为参考，不要把链接写成 `@codex://...`；只有链接或标题而无 `@对象` 委派任务时，由当前聊天只读查历史。不同对象的任务分行写；同一行出现多个委派对象或归属不清时先确认。其余任务由当前聊天执行。先核对用户意图，再按这一规则拆分，并用 `palboo config catalog bots` 核对精确名称。本机 Agent 使用名单中的 ID（`codex`、`antigravity`、`grok` 等）。仅有名字且后面无任务时先确认。引用、示例、讨论格式以及明确指定本机执行或拒绝委派的内容按用户原意处理。查看、停止和追问已有调用时按对应操作和会话执行。
- 仅 Codex：步骤清单遵循当前对话已加载的 Palboo 全局规则。仅加载本技能不会启用 `update_plan`，也不改变用户的开关。
