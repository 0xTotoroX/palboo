# src/git_history/ — Git 详情查询

> L2 | 父级：[src/AGENTS.md](../AGENTS.md)

- [queries.rs](queries.rs) 读取提交变更文件及增删行数，合并提交与第一父提交比较。工作树对比在读取前后核对当前和目标 HEAD，分别返回两侧独有提交。文件列表最多 500 项，对比每侧最多 50 项，截断通过响应标志告知调用方。
- 调用方 [chat_git.rs](../chat_git.rs) 核验当前聊天并提供工作目录。[git_history.rs](../git_history.rs) 提供只读 Git 环境、工作树解析和真实仓库回归用例。

[PROTOCOL]: 改动查询职责时同步本页和父级地图。
