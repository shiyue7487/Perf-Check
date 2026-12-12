# Perf-Check 项目记忆

## 当前状态（2026-12-12）

- 本地项目路径 = `d:\tavern_extension_template-main\性能检测Perf-Check`（2026-12-12 迁入；旧 `性能检测` 目录已删，仓库历史与远端不变）。
- main = c3c85ee（1.0.0 正式版）；dev = 9f1db0f（1.0.0-dev.2，M0 源码审计 + 扩展与加载顺序页）。
- PC 酒馆已装 dev 并实测：悬浮球正常、扩展页「性能检测 · 测试版」、自检跑分 98、APP_READY 启动 4.35s、报告弹层正常、快捷回复入口「性能检测」点击可打开面板。控制台无相关错误。
- 1.0.0-dev.2 PC 实测：18 个扩展（17 启用 / 1 停用）读取正常；搜索、筛选、详情、取消启停、无冲突不给建议、JSON 导出和页面回切均通过。本轮 APP_READY 为 3.10s。
- 手机端：待用户按 `docs/INSTALL_TEST.md` 的 dev 方式安装实测。
- 卸载方式：网页扩展面板直接删除（调用 `/api/extensions/delete`，删目录即可，无需重启）；localStorage 里 `perfCheck.*` 键会保留，属开关和耗时数据。
- 用户只会前端安装：测试版在前端安装弹窗的「分支或标签名（可选）」填 `dev`，或装完正式版后用扩展详情的「切换分支」选 dev。文档统一在根目录 `用户手册.md`（`docs/INSTALL_TEST.md` 已删除）。
- 2026-12-12 主题跟随 + 计时浮窗 + 报告可读性改造（#20261212-05）：`loading_order` 已由 120 改为 **-1000**（最早加载，为归属挂钩腾出时机；AGENTS.md 旧值 120 已同步修正）；面板/悬浮球改跟随酒馆 SmartTheme 变量，去掉独立深紫皮肤；计时改为「任意聊天区点击起表 + DOM 签名/CHAT_CHANGED 结算 + 8 秒兜底」，布防后收成迷你浮窗；全项目措辞「开卡」→「打开聊天」；报告加文件名功能推测注释 + 扩展显示名 + 第六节控件归属（条件挂钩，仅启动检测轮次生效）。
- PC 实测（酒馆 1.18.0）：主题跟随、浮窗计时、结算写入（8.29s）、文案均通过；签名变化快速结算未单独验证（兜底已验证）；右下角本扩展悬浮球与双马尾插件球位置重叠，自动化点击易误触，走扩展设置页入口更稳。
- 本改造在 dev 分支，版本已升至 1.0.0-dev.3 并 push 到 origin/dev（2026-12-12 13:41，用户确认推送）；尚未合 main。改动此前只在本地和 PC 酒馆目录 `D:\SillyTavern-1.18.0\public\scripts\extensions\third-party\Perf-Check`（5 文件校验一致），手机端需从 GitHub 更新才可见。

## 技术要点（踩过的坑）

- 手机端 html 有 transform，面板高度必须 `100dvh` 兜底。
- 快捷回复入口必须放进 `#qr--bar > .qr--buttons` 才套主题样式；结构 `div.qr--button.menu_button` + `.qr--button-icon` + `.qr--button-label`。
- 入口点击：`data-perf-check-open` + document 捕获阶段委托 + 元素自身监听；打开时把 `#perf-check-root` 移到 body 末尾防层级被压。
- 酒馆重绘会删掉入口：MutationObserver(send_form) + 每 2.5s 兜底补回。
- dist 与面板同步：`__perfCheckApplyEntries` 全局函数 + `perf-check:entries` 事件 + storage 事件。
- 启动检测：写 `perfCheck.startupTest` → location.reload → APP_READY 时记 `__perfCheckAppReady` 并自动开面板。
- 扩展资源统计：resource timing 按 `/scripts/extensions/(third-party/)?目录/` 分组；缓存命中时记录可能不全，属正常。
- 扩展顺序检测按真实规则 `parseInt(loading_order) || display_name 排序` 比较位置；`requires` 是 Extras 模块，`dependencies` 才是扩展依赖，且 dependencies 按内部名称精确匹配。无冲突时不显示建议顺序。
- 官方最新 release 已审计为 1.19.1（commit 82b64a45）；本机 1.18.0 仅作实测对照。CHAT_CHANGED 在核心首屏渲染后触发，但不代表媒体稳定，且请求失败也可能触发。

## 关联项目

- **Gadget-Casket 万物匣子**：整理归纳，未开始，独立仓库；不承担 STCC 扩展顺序功能。
- **Moon-Vault 藏宝阁**：已清空（main 空树 d4a0a2e，dev/stcc-server 远程分支已删）。本地 `d:\tavern_extension_template-main\藏宝阁\.git` 保留全部历史；STCC 等旧代码可用 `git show afc6be9:modules/stcc/index.js` 取回。`stcc-server-wt` worktree 也有文件副本。

## 签名（已读 / 改完）

- Kimi（2026-12-12）：拆分独立 + 迁入目录 + dev.2 审计与扩展顺序页。
- WorkBuddy（2026-12-12 13:37）：已读 AGENTS.md；主题跟随 / 计时浮窗 / 报告可读性改造（#20261212-05）落盘并 PC 实测，三件套已补签。
- WorkBuddy（2026-12-12 13:41）：版本升 1.0.0-dev.3 并 commit / push 到 origin/dev（#20261212-07），解决手机端拉取不到改造的问题。
