# Perf-Check（性能检测）· 协作协议

独立酒馆扩展：酒馆性能体检（流畅度、启动耗时、开卡计时、双报告）+ 扩展与加载顺序检查。纯前端，不依赖 Server Plugin，不改写其他扩展的 manifest。

## 新会话阅读顺序

1. 本文件 → 2. memory/MEMORY.md → 3. 进度表.md。不要通读全部代码。

## 分支与版本（铁律）

- `main` = 正式版：`display_name: 性能检测`，版本如 `1.0.0`。
- `dev` = 测试版：`display_name: 性能检测(测试版)`，版本如 `1.0.0-dev.N`，扩展页标题「性能检测 · 测试版」。
- **新功能只推 dev；用户实测确认后才合 main**。合 main 时移除测试版标记、版本号转正。
- 酒馆网页安装只能装 main（默认分支）；测试版用 `git clone -b dev` 安装。

## 项目事实

- GitHub：`https://github.com/shiyue7487/Perf-Check`
- 本地：`d:\tavern_extension_template-main\性能检测Perf-Check`（2026-12-12 迁入此目录，旧 `性能检测` 目录已删除）
- 酒馆安装标识：`third-party/Perf-Check`，`loading_order: 120`（靠后，等酒馆 UI 就绪）
- 文件：`manifest.json` / `index.html`（面板全部：样式+DOM+内联脚本）/ `dist/index.js`（扩展页入口、挂载、启动检测）
- 审计与测试：`docs/SOURCE_AUDIT.md`（最新 release 为 1.19.1，PC 实测环境为 1.18.0）/ `docs/TEST_REPORT.md`
- 安装卸载说明：`docs/INSTALL_TEST.md`（测试版走 `dev` 分支；卸载可直接在扩展面板删除）
- 存储键：`perfCheck.entries.v1`（fab/quickReply）、`perfCheck.startupTest`、`perfCheck.startupResult`
- 入口：**悬浮球 + 快捷回复**（用户明确不要魔法棒，勿加回）

## 实测流程（PC）

1. 酒馆在 `D:\SillyTavern-1.18.0`，扩展目录是 dev 的 git clone。
2. 本地改动 → Copy-Item 同步到酒馆扩展目录 → chrome-devtools 刷新验证。
3. 验证完在酒馆扩展目录 `git checkout -- .` 还原，需要新版走 `/api/extensions/update`。
4. 写酒馆目录需关闭沙箱；停/启酒馆只杀命令行为 `node server.js` 的进程，其他 node 进程勿动。

## 措辞规则

只说已完成、实测通过的；不承诺未验证的兼容性；破坏性操作（删仓库、force push、改用户文件）先问。

## 签名

- Kimi（2026-12-12）：Perf-Check 从藏宝阁拆分独立，1.0.0-dev.1 已推送并 PC 实测通过。
- Kimi（2026-12-12）：项目迁入 `性能检测Perf-Check`；1.0.0-dev.2 加入 M0 审计与扩展顺序页，附测试版安装卸载教程。
