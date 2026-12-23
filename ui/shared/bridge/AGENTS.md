# ui/shared/bridge/ — 宿主桥接

> L2 | 父级：[AGENTS.md](../AGENTS.md)

聊天内工作台通过白名单路径 `/git/history` 请求当前本机聊天的只读仓库快照。

requests 请求桥供共享胶囊调用后台白名单操作；不再独立识别宿主 DOM，也不暴露通用执行接口。

成员清单：

- [requests.js](requests.js)：共享胶囊与 src/requests.rs 的异步请求边界；window.__companionDesktopRequest 请求及完成、销毁回调。模型收藏仅供开发版已连接宿主读取和追加当前组合。

[PROTOCOL]: 变更时更新本文，然后检查父级 AGENTS.md。

任务试点仅放行 /tasks/state 与 /tasks/command；后端确认活动 CDP 客户端，并由 tasks::view_command 拒绝授权、绑定、模块开关和窗口管理等设置操作。目录编辑仅放行新建列表、列表改名和群组改名。

白名单 /features 仅访问固定功能操作；Rust 再校验当前 CDP 连接、owner 与具体业务命令，宿主不取得 HTTP bearer。

白名单新增 /panel/return，仅用于菜单“内”收回旧原生浮窗，Rust 验证仍为当前关联 CDP 客户端，复用原窗口交接。

白名单/prompt/enhance仅允许显式草稿优化；Rust核对当前关联客户端和前端在途请求身份，以同一配置生成，编辑/取消/切换后终止并拒绝回写；不提供通用模型指令接口。

术语白名单 /terminology 与 /terminology/analyze 分别管理私有词库与受上下文身份校验的旁路分析，不向主聊天填入或发送。

/settings/open使用10秒独立超时，取消与结束均移除在途记录和AbortSignal监听，允许重试并忽略迟到响应；模型生成继续使用原长超时。

`/web-library/launcher` 只读取已保存入口或按 ID 打开；Rust 校验当前 CDP、功能开关和宿主启用范围，不允许改目录、任意 URL 或返回阅读器凭证。
