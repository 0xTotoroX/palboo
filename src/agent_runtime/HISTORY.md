# 读取旧委派历史

用 Palboo CLI 读取旧会话。需要 Python 3.9 或更新版本。默认命令只输出计数。枚举和读取均由调用者主动触发，进程输出 JSON 后退出。读取期间无需运行 CodexHost、Codex 或供应商 CLI。

```sh
palboo agent history summary
palboo agent history list
palboo agent history relations
palboo agent history relations PARENT_OR_CHILD_ID
palboo agent history sessions --source grok --cwd /path/to/repo --query 关键词 --limit 10
palboo agent history sessions --source codex --query 关键词 --limit 10
palboo agent history --agy-home ~/.gemini/antigravity sessions --source antigravity --query 关键词
palboo agent history read HOST_THREAD_ID
palboo agent history read NATIVE_SESSION_ID
palboo agent history read NATIVE_SESSION_ID --source grok --merge
palboo agent history read NATIVE_SESSION_ID --source antigravity
palboo agent history --zcode-home /path/to/archived/.zcode read NATIVE_SESSION_ID --source zcode
```

- `sessions` 直接按需检索本机原生会话索引而不读正文：`--source grok` 读取 `~/.grok/sessions/*/*/summary.json`（支持 `--cwd`、`--query`），`--source codex` 读取 `~/.codex/session_index.jsonl`（按 ID 去重取最新），`--source antigravity` 只读查询 `<agy-home>/conversation_summaries.db`（桌面端可传 `--agy-home ~/.gemini/antigravity`）。`read` 可加 `--merge` 合并连续同角色分片文本。

- `summary` 报告索引目录是否存在、各入口的会话数、委派边数及索引异常计数。它和 `list` 都只读映射文件及缓存文件名。正文可用性在 `read` 时核实。
- `list` 的 `origin` 字段标明会话来自线程映射、孤立缓存文件名或仅见于委派关系。可用字段包括 Host ID、供应商、原生 ID、归档标记和分叉来源。归档聊天也可按 ID 读取。标题、预览、任务摘要和工作目录均省略。
- `relations` 输出原始委派 ID、父子 Host ID 及两端供应商。父端可以是外部客户端的逻辑标识，也可以指向原生 Codex 聊天。分叉来源单列在 `list` 的 `forkedFrom` 字段中。
- `read` 可用 Host ID 或已登记且唯一的原生 ID，孤立缓存使用 `list` 给出的 ID。已知供应商原生 ID 时，可用 `--source antigravity|grok|codex|zcode` 直接读原生日志，完全跳过 Host 目录。正文只发往标准输出。
- 输出的 `source` 给出实际文件格式，`messages` 按记录顺序包含 `role` 和 `text`。`available` 表示当次读到双方文字，`partial` 表示只读到一方，两者退出码均为 0。两者都只描述现存文字，完整轮数和任务是否成功需另行判断。`unavailable` 返回原因及退出码 2。脚本省略思考、工具参数、执行结果和图片。
- 数据根目录可在子命令前指定。默认使用 `--host-dir ~/.codexhost`、`--agy-home ~/.gemini/antigravity-cli`、`--grok-home ~/.grok` 、`--codex-home ~/.codex` 和 `--zcode-home ~/.zcode`。Host、Grok、Codex 分别支持原有的 `CODEXHOST_DATA_DIR`、`GROK_HOME`、`CODEX_HOME`。ZCode 沿用供应商的 `ZCODE_DATA_BASE_DIR`，在该目录下寻找 `.zcode`。也可传入自行准备的只读副本。脚本不联网、不建索引、不修改锁和会话。

## 映射和正文格式

| 本地来源 | 如何确定会话和正文 |
| --- | --- |
| `mapping-store/threads/<hostId>.json` | 读取版本 1 映射，核对文件名与 `hostThreadId`，再核对 `nativeSessionRef` 的版本、`harnessId` 和 `nativeSessionId`。保留 `archived` 及可选的 `forkSource.hostThreadId`。 |
| `mapping-store/delegations/<delegationId>.json` | 版本 1 的 `parentHostThreadId` 和 `childHostThreadId` 建立有向关系。保留仅出现在关系表中的端点。 |
| `antigravity-history/<hostId>.json` | 文件名对应 **Host ID**，文件内的 `nativeSessionId` 对应**供应商 ID**。有线程映射时两者须对应同一条记录。版本 1 的用户输入在 `turns[].input[]` 的 `text` 项，回复在 `turns[].items[].item` 的 `agentMessage.text`。仅有文件名的孤立缓存在读取时核验版本和原生 ID。 |
| Antigravity 原生日志 | 在 `brain/<nativeId>/.system_generated/logs/` 下依次查找 `transcript_full.jsonl`、`transcript.jsonl`。逐行取来源为 `USER_EXPLICIT` 的 `USER_INPUT.content` 和来源为 `MODEL` 的 `PLANNER_RESPONSE.content`。精简日志标记 `possiblyTruncated`。CLI 自带的 `run-workflow` 文档列出这两种日志。本机已实读完整日志。 |
| Grok 原生会话 | 使用 Grok 随附《Session Management》说明的 `sessions/<工作目录分组>/<nativeId>/updates.jsonl`。每条 `session/update` 的 `params.sessionId` 须匹配，只保留 `user_message_chunk`、`agent_message_chunk` 的文本片段，维持原有空白和顺序。Grok 自带的 `grok export NATIVE_SESSION_ID` 也可向标准输出导出 Markdown，已实测读到双方文字。 |
| Codex 原生会话 | 识别 `sessions/YYYY/MM/DD/` 和 `archived_sessions/` 中的 `rollout-*.jsonl`，兼容带额外后缀的归档文件。用文件名缩小范围，再校验 `session_meta.payload.id`。读取聊天事件 `user_message`、`agent_message` 以及 `item_completed` 中的 `UserMessage`、`AgentMessage`。只取可见文字。同 ID 有多个通过核验的文件时报告歧义。 |
| ZCode 的 `cli/db/db.sqlite` | 先精确匹配原生会话 ID，再按会话和消息两个编号关联分段。按原顺序取界面和转录均标为可见的用户提问、助手回答中的普通文字。工作过程、模型切换、隐藏提示及错误元数据均省略。 |

Host 缓存中能读到文字时优先返回缓存，包括只有一方文字的情况。此时可另用原生 ID 和 `--source` 核对供应商记录。Antigravity 的 `conversations/<id>.db` 和 `.pb` 也能证明原生文件存在，只有这些文件时返回 `native_database_without_transcript`。ZCode 的读取针对已归档且数据已写入主文件的数据库。数据库有尚未合并的日志或在读取中发生变化时返回 `zcode_snapshot_not_settled`。可选用供应商已正常关闭的完整副本，保留原始数据库和日志。未接入的供应商返回 `unsupported_provider`。未来版本、身份冲突、目录缺失、损坏和仅有空轮次均有相应状态。

`mapping-store/backups` 保存历史映射快照，`thread-metadata` 含预览，`sections` 含位置，`exports` 可有用户手动导出的快照。本工具不将这些记录合并进当前聊天。本机所见导出的轮次为空。读工具也不依赖凭据、运行锁、Hook、控制台和诊断日志。保留原始目录才能在将来扩充适配器后重新检查目前无法读取的部分。

## 旧安装的清理边界

Palboo 正式数据目录和开发数据目录各自可能保留 `codex-host-versions`、已选及回退版本、旧运行记录与日志。共享启动器还有固定的会话程序和原生 CLI 缓存。盘点时分别核对两个模式的配置、独立服务登记中的可执行路径、存活进程的启动时间和实际打开的程序文件。独立桌面可以直接运行 Palboo 私有版本里的程序，即使 Palboo 已关闭兼容功能，独立服务也可能继续使用这个目录。

可回收候选包括已结束启动请求的一次性结果、已确认失效的自有进程记录，以及没有活动引用且可再生成的控制器缓存。实际清理前须重新核对占用和回退用途。供应商会话目录、Host 的映射与正文、独立服务和全局 CLI 均有自己的用途。

仓库根目录的专项测试命令如下。

```sh
python3 -B -m unittest discover -s tests -p 'test_agent_history.py'
```
