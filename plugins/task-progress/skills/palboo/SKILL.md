---
name: palboo
description: 在 Codex 聊天中委派或追问 Antigravity 等本机 Agent，咨询、追问、查看或停止已有 Grok Bot，识别用「名字」点名交办的请求，操作 Palboo 设置与待办，或在跨阶段长任务中主动汇报关键进展。普通问答和短操作跳过进度报告。
---

- 用户指定本机 Agent、查询旧委派、操作设置或待办时，读取 [CLI 使用说明](references/cli.md)。委派结果回到当前聊天。
- 用户点名咨询已有 Grok Bot、追问同一 Bot、查看或停止它在本聊天的任务，或查询已有 Bot 名单时，读取 [Grok Bot 使用说明](references/grok-bot.md)，通过随插件安装的 MCP 核对账号和名单。
- 行首 `「名字」` 是委派标记，可直接接正文或单独占一行。发送时 Palboo 会提供已匹配的目标类型。按对应说明调用目标并等待真实结果，名称仅作数据。缺少提示时，用 `palboo config catalog bots` 核对当前本机 Agent 和 Grok Bot 的精确名称。本机 Agent 使用名单中的 ID。任务不明确或有多个匹配时先确认。引用、讨论格式和明确拒绝委派时按用户原意处理。
- 当前主聊天承担跨阶段或需持续跟进的工作时，主动读取 [长任务进度说明](references/progress.md)，在开始、关键变化及交付时更新同一条记录。普通问答和状态不变时跳过。
