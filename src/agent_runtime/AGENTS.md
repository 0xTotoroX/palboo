# Palboo 本地 Agent 委派

从 Palboo 设置安装包含 [palboo Skill](../../plugins/task-progress/skills/palboo/SKILL.md) 的插件后，用户可以在原聊天里说「让 Antigravity 审一下这份改动」和「让它接着查第二点」。移除 Skill 后，原聊天和派活记录仍可保留。普通聊天使用 Codex 自己的工具。CLI 按需运行，空闲时没有监听端口、后台服务或定时扫描。

```mermaid
flowchart LR
    C[原 Codex 聊天] --> S[委派技能]
    S --> D[palboo agent]
    D --> J[(本机派活记录)]
    D --> W[本轮工作进程]
    W <-->|ACP 标准输入输出| A[本机 Agent CLI]
    A --> H[(Agent 原生会话)]
    W --> J
    J -->|结果或授权请求| S
    S --> C
```

| 部件 | 职责 |
| --- | --- |
| `../../plugins/task-progress/skills/palboo/references/cli.md` | 点名派活、选择此前的子会话、等待、向用户展示授权请求和结果 |
| `scripts/delegate.py` | 校验来源聊天（Codex、Antigravity 或本机 Grok），同一请求编号在登记期间并发重试也只派出一次。同一子会话串行处理，每轮按适配器协议启动有时限的工作进程 |
| `scripts/acp.py` | 协商 ACP v1，创建或恢复原生会话，启动供应商前剔除 `CODEX_*` / `CODEXHOST_*` / `CODEX_HOST_*` / `PALBOO_*` / `ANTIGRAVITY_*` / `GROK_*`（保留 `AGY_*`），在发题前选择并回读请求指定的模型和档位，保留供应商输出与失败状态，转发一次性权限，回收本轮进程组 |
| `scripts/codex_turn.py` | 复用工作进程与回收路径，通过 `codex app-server --listen stdio://`（JSON-RPC v2）创建或恢复 Codex 线程、经 `model/list` 校验 `--model`/`--effort`、流式写回答、转发一次性审批并支持 `turn/interrupt` 取消 |
| `scripts/guard.py` | 持有本轮进程组，观察供应商退出与工作进程的生命期管道，回收 Agent 与同组工具 |
| `scripts/jobs.py` | 解析来源聊天身份（显式 `--origin grok:<id>`，或按 `CODEX_THREAD_ID` → `ANTIGRAVITY_CONVERSATION_ID` → `GROK_SESSION_ID`）、原子更新私有记录、工作进程锁、任务目录变更通知与适配器解析 |
| `adapters/antigravity.json` | 启动本机已登录的 `agy acp` |
| `adapters/codex.json` | 启动本机已登录的 `codex app-server --listen stdio://`（`protocol: "codex-app-server"`） |
| `adapters/grok.json` | 选择本机的 `grok agent --no-leader stdio` |
| `scripts/history.py` | 按需只读列出/检索本机原生会话（`sessions --source grok|codex|antigravity`）及读取旧会话与原生日志（含 `--merge` 与归档 ZCode SQLite）。格式、覆盖范围见 [HISTORY.md](HISTORY.md) |

**聊天和故障恢复。** 来源聊天保存主对话和它已经收到的结果。CLI 按来源宿主隔离存储：Codex 聊天（`CODEX_THREAD_ID`）沿用 `~/Library/Application Support/palboo/agent-delegation/<Codex 聊天 UUID>/<任务 UUID>/`，Antigravity 对话（`ANTIGRAVITY_CONVERSATION_ID`）存放在 `.../antigravity/<Antigravity 对话 UUID>/<任务 UUID>/`，本机 Grok 会话（`GROK_SESSION_ID` 或显式 `--origin grok:<安全会话 ID>`）存放在 `.../grok/<会话 ID>/<任务 UUID>/`。未传 `--origin` 时按 `CODEX_THREAD_ID` → `ANTIGRAVITY_CONVERSATION_ID` → `GROK_SESSION_ID` 顺序解析（非法值直接报错，不静默回退）；`--origin` 仅接受 `grok:<id>`，拒绝伪造 Codex 或 Antigravity 身份。每个任务目录保存本次请求、工作目录、供应商会话 ID、状态及原始回答文本。流式回答按片段落盘。外部 Agent 的工具过程和完整上下文由其自有会话库保存。下次追问沿用原工作目录和会话 ID。终端关闭、切换聊天后可重新查询；中途异常退出时，已经接受取消的轮次显示为已取消，其余未完成轮次显示为中断。两种情况都可取回已落盘的回答。无人收取的结果留在本地，用户回到原聊天时可取回。移除 Skill 后，这些文件仍按原路径保存。

**生命周期。** 供应商完成本轮后工作进程收尾；取消、超时以及协议失败都进入回收路径。供应商建立连接前退出，且标准错误中出现明确认证提示时，原聊天会提示检查该 Agent 的登录状态。CLI 只记录错误类别。用户审批和执行均计入本轮时限，默认 30 分钟。外部 Agent 依照其本机权限设置执行。收到审批请求时，`wait/status` 按来源聊天此刻的权限返回 `permission.reviewBy`。仅当来源为 Codex 聊天（未传 `--origin`、存在 `CODEX_THREAD_ID` 且 `CODEX_PERMISSION_PROFILE=:danger-full-access`）时返回 `origin-chat`，由主 Agent 审查具体动作，已获授权的操作经 `decide --from-chat` 单次放行，提交时再次核对当前权限。Antigravity、本机 Grok、受限或无法识别的环境一律返回 `user` 并逐次询问（拒绝 `--from-chat`）；各聊天和各请求的选择独立。宿主浏览器、Computer Use、MCP 与 Palboo 窗口均沿用自己的生命周期。

**接入下一个 Agent。** 在随 CLI 内置的 `adapters/<名称>.json` 或用户的 `~/.config/palboo/agent-adapters/<名称>.json` 登记 `{"command":["已安装的程序","子命令"]}`（默认 ACP v1；Codex 使用 `"protocol":"codex-app-server"`）。命令以独立参数启动。新 Agent 需能创建会话并支持跨进程续问。用该 Agent 实测创建、跨进程续问、权限、取消和退出后再声明支持。随包提供 Antigravity、Codex 和 Grok。新委派与追问解析实际目标后，按本机 Agent 的独立开关校验。用户目录中的同名配置优先，失效的替换配置也会拦截该目标。`palboo agent targets` 与工作台共用适配器解析，按 ID 返回显示名与可执行文件是否存在且可运行。读取名单无需聊天身份，仅检查配置和文件，不启动供应商或查询登录。

Antigravity 未配置代理环境变量时，工作进程把 macOS 已启用的 HTTP/HTTPS 系统代理及绕过地址传给 agy，保留本机环回直连。来自启动环境的代理优先。每次派活读取当时的系统偏好。路由和节点仍由用户现有的代理规则决定。

**分发与兼容。** Rust 的 [agent_cli.rs](../agent_cli.rs) 内嵌脚本及适配器，在本机缓存按内容版本原子展开，已在执行的轮次继续使用原脚本。后台与桌面界面由各自入口管理。聚合的 palboo Skill 随 App 内置的 Codex 插件分发，由 Palboo 设置安装或更新。Python 3.9+ 与已登录的供应商 CLI 沿用本机安装。派活和旧历史命令分别为 `palboo agent` 与 `palboo agent history`。早期插件的请求、任务编号和会话关系继续可读。
