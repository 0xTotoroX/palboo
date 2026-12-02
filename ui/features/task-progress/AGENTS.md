# 长任务进度

父级见 [features/AGENTS.md](../AGENTS.md)。工作台通过功能 owner 读取独立进度投影，设置预览通过认证 HTTP 读取同一服务。

- `state.ts` 定义运行、模块、阅读状态和带修订号的 `set-guidance` 命令。
- `view.tsx` 按 runId 渲染运行目标和模块，已完成或归档的运行只读。
- `modules.tsx` 显示当前步骤、转向和下一步。草稿按运行及模块交接，遇到外部修改保留原文并要求重新编辑。
- `styles.css` 在功能根节点内复用工作台颜色和字号。

设置预览只在内存副本调整计划。功能开关 `taskProgressEnabled` 默认关闭，独立于普通清单及本机报告的保存。
