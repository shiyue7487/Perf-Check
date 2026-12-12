# Perf-Check（性能检测）· 协作协议

独立酒馆扩展：酒馆性能体检（流畅度、启动耗时、打开聊天计时、双报告）+ 扩展与加载顺序检查。纯前端，不依赖 Server Plugin，不改写其他扩展的 manifest。

## 新会话阅读顺序

1. 本文件 → 2. memory/MEMORY.md → 3. 进度表.md → 4. 用户手册.md（对外说明的唯一版本）。不要通读全部代码。

## 分支与版本（铁律）

- `main` = 正式版：`display_name: 性能检测`，版本如 `1.0.0`。
- `dev` = 测试版：`display_name: 性能检测(测试版)`，版本如 `1.0.0-dev.N`，扩展页标题「性能检测 · 测试版」。
- **新功能只推 dev；用户实测确认后才合 main**。合 main 时移除测试版标记、版本号转正。
- 酒馆网页安装只能装 main（默认分支）；测试版用 `git clone -b dev` 安装。

## 项目事实

- GitHub：`https://github.com/shiyue7487/Perf-Check`
- 本地：`d:\tavern_extension_template-main\性能检测Perf-Check`（2026-12-12 迁入此目录，旧 `性能检测` 目录已删除）
- 酒馆安装标识：`third-party/Perf-Check`，`loading_order: -1000`（最早加载，为监听器归属挂钩腾出时机；旧值 120 已弃用）
- 文件：`manifest.json` / `index.html`（面板全部：样式+DOM+内联脚本）/ `dist/index.js`（扩展页入口、挂载、启动检测）
- 审计与测试：`docs/SOURCE_AUDIT.md`（最新 release 为 1.19.1，PC 实测环境为 1.18.0）/ `docs/TEST_REPORT.md`
- 用户文档：根目录 `用户手册.md`（安装/测试版分支/使用/更新/卸载/限制全在里面，不再单列安装教程）
- 存储键：`perfCheck.entries.v1`（fab/quickReply）、`perfCheck.startupTest`、`perfCheck.startupResult`
- 入口：**悬浮球 + 快捷回复**（用户明确不要魔法棒，勿加回）

## 实测流程（PC）

1. 酒馆在 `D:\SillyTavern-1.18.0`，扩展目录是 dev 的 git clone。
2. 本地改动 → Copy-Item 同步到酒馆扩展目录 → chrome-devtools 刷新验证。
3. 验证完在酒馆扩展目录 `git checkout -- .` 还原，需要新版走 `/api/extensions/update`。
4. 写酒馆目录需关闭沙箱；停/启酒馆只杀命令行为 `node server.js` 的进程，其他 node 进程勿动。

## 用户手册维护（强制）

`用户手册.md` 是用户唯一会读的文档，每次改动必须同步，不能只改代码：

- 新增/改名按钮、页面、开关 → 更新对应章节的界面名称和操作步骤
- 新增入口或去掉入口 → 更新「三、打开面板」
- 版本号、分支、安装方式变化 → 更新「二、安装」
- 新增限制或无法测量的指标 → 更新「十、已知限制」，禁止把推断写成结论
- 新增存储键 → 更新「六、数据与隐私」和卸载清理命令
- 改完在进度表记一条，写明更新了手册哪些章节

用户只会在前端安装，所以安装步骤必须给网页操作路径；只能命令行完成的操作要单独标注。

## 措辞规则

只说已完成、实测通过的；不承诺未验证的兼容性；破坏性操作（删仓库、force push、改用户文件）先问。

## 签名

- Kimi（2026-12-12）：Perf-Check 从藏宝阁拆分独立，1.0.0-dev.1 已推送并 PC 实测通过。
- Kimi（2026-12-12）：项目迁入 `性能检测Perf-Check`；1.0.0-dev.2 加入 M0 审计与扩展顺序页，附测试版安装卸载教程。
- WorkBuddy（2026-12-12 13:37 已读）：按协作协议核对三件套；主题跟随 / 计时浮窗 / 报告可读性改造落盘（#20261212-05），PC 酒馆 1.18.0 实测通过，尚未合 main。
- WorkBuddy（2026-12-12 13:41）：版本升 1.0.0-dev.3 并 commit / push 到 origin/dev（#20261212-07）。
