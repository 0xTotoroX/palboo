# ui/surfaces/theme/ — 主题与材质

> L2 | 父级：[AGENTS.md](../AGENTS.md)

- `appearance.ts`：各形式的主题语义色、内容字号、控件衬色和边线。磨砂沿用行衬色，液态按 Regular/Clear 区分，供隔离功能视图消费；错误色同样使用宿主danger投影，缺失时按当前主题回退，不跟随系统错配；纯黑保持 #000。宿主强调色通过 `--host-accent` 提供给快切核对动作和大纲、建议加载环。
- `tokens.css`：胶囊语义颜色、材质参数与外壳变量；强调色读取宿主主题强调色，缺失时回退中性文字色，基础尺寸来自 ui/shared/tokens.css。
- `materials.css`：哑光、CSS 磨砂和原生材质透明前景；原生液态不重复叠加网页阴影。
- [glass/AGENTS.md](glass/AGENTS.md)：正式/开发构建共用的自有 SVG 凸面透镜与 Regular/Clear 变体。

各承载形式保留独立主题选择。桌面原生材质由 AppKit 合成，网页材质留在本模块；功能内容只消费语义色，不重复绘制容器底色。

[PROTOCOL]: 结构、职责或接口变化时更新本文；父级描述受影响时同步父级地图。

Appearance 增加只读 typography 快照与 typographyPreferences；surfaceStyle 在支持新协议时应用共享排版，材质与语义色计算不变。
