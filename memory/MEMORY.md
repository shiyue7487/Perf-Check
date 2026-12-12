# Perf-Check 项目记忆

## 占用登记

- 当前：无（Qoder 于 2026-12-12 16:15 完成 #20261212-09 后清锁）

## 当前状态（2026-12-12）

- 本地项目路径 = `d:\tavern_extension_template-main\性能检测Perf-Check`（2026-12-12 迁入；旧 `性能检测` 目录已删，仓库历史与远端不变）。
- main = c3c85ee（1.0.0 正式版，未动）；dev = 1.0.0-dev.11（#20261212-17，已推送 origin/dev）。
- 1.0.0-dev.11 内容（#20261212-17）：新增前置 15 秒+尾部 1.2 秒缓冲、本地存储与缓存体检（配额/localStorage/Cache Storage/IndexedDB 数据库列表）、12 项采集完整性自检清单、「标准/深度/极限」三档一键切换、完整 `.json` 诊断包导出，以及 Android WebView 原生消息桥与对接协议文档 `docs/WEBVIEW_BRIDGE_SPEC.md`。PC 实测通过并还原酒馆目录。
- 1.0.0-dev.10 内容（#20261212-16）：全部 4 类 AI 版报告顶部自带【给 AI 的分析指令 + 本插件 4 大能力与复测引导】；切聊与主动检测补齐底层极客探针（`JSON.parse` / `IndexedDB` / `<style>` 注入 / 外部 DOM 变动排行，测完即卸载零日常负担）+ `ResourceTiming` 回填真实 MB 体积 + 请求发起方穿透代理栈；主动检测 5 项默认全选；通俗版合并同名扩展任务。PC 实测通过并还原酒馆目录。
- 1.0.0-dev.8 内容（#20261212-14）：清零 `identifyListener` 中所有硬编码（含 `MoM-COT`），改为跨 iframe `fn instanceof iframe.contentWindow.Function` 100% 动态识别所有酒馆助手脚本，并自动反查其在前端「全局脚本 / 角色脚本 / 预设脚本及文件夹」中的完整路径。
- 1.0.0-dev.7 内容（#20261212-13）：彻底删除自编别名/类目表，所有扩展名 100% 原样采用酒馆前端扩展页显示的真实 `display_name`（前端显示什么就写什么），酒馆自身代码统一称「酒馆本体」；通俗版报告去掉 LoAF/LongTasks/CLS/APP_READY/DOM 等技术黑话，AI 版保留全部底层日志与 Trace。
- 1.0.0-dev.6 内容（#20261212-12）：启动/打开聊天彻底拆分独立专项报告（绝不串味）+ 记录列表拆分「复制通俗版/复制AI版」；第三方扩展中文名 100% 自动动态读取 `manifest.json`（兜底表仅留官方内置扩展与酒馆核心）；补齐切聊网络请求耗时与体积、聊天体量上下文、`html/body` 样式翻转、慢监听风险标签与源码片段、统一时间轴 Trace 与因果诊断结论；修复启动慢监听降序、控件归属单文件限额 20 条与代理栈穿透。PC 实测通过并还原酒馆目录。
- 1.0.0-dev.5 内容（#20261212-11）：完成 `eventemitter.js` M0 补充审计（分发层安全拦截不改原数组，保留 `once`/`removeListener` 语义）；新增常驻低开销日常全天监听（`perfCheck.monitorConfig.v1`，覆盖 LoAF 标准字段/LongTasks/Event Timing/Layout Shift/Resource Timing/报错/内存DOM趋势/自身开销/盲区声明/脚本五分类）；原流畅度自检升级为「主动定向检测」（默认手动起止 + 4 项 L3 按需深度追踪 + 右下角悬浮停止条 + 独立双报告）；启动与切聊报告整合同期 L1 证据。PC 酒馆 1.18.0 实测全部通过（零自身报错，日常监控自身开销 29.9ms/269次回调）。
- 1.0.0-dev.4 内容（#20261212-10）：检测记录独立保存（`perfCheck.records.v1`，≤30 条，查看/复制/删除 + 独立报告）；打开聊天改为事件驱动起表（哨兵 + fetch 钩子 + DOM 兜底），20s 软超时 / 60s 硬上限，双 rAF 首帧 + 220ms 稳定 + 800ms 绘制兜底。
- PC 实测（酒馆 1.18.0）：点楼层最多的第一个聊天（recentChat）可正确起表并带名称；读盘 3.07s / 扩展监听排队 25.91s（MoM-COT 同步阻塞）/ 绘制 2.61s / 总 31.59s；记录 0→1 条且独立查看正常。`.jd-open-card` 书架卡不真正开聊、会产生假数据，已从选择器移除。
- 待用户复测：启动检测记录、流畅度自检记录的列表新增（逻辑直连，低风险）；手机端 dev.4。
- PC 酒馆已装 dev 并实测：悬浮球正常、扩展页「性能检测 · 测试版」、自检跑分 98、APP_READY 启动 4.35s、报告弹层正常、快捷回复入口「性能检测」点击可打开面板。控制台无相关错误。
- 1.0.0-dev.2 PC 实测：18 个扩展（17 启用 / 1 停用）读取正常；搜索、筛选、详情、取消启停、无冲突不给建议、JSON 导出和页面回切均通过。本轮 APP_READY 为 3.10s。
- 手机端：待用户按 `docs/INSTALL_TEST.md` 的 dev 方式安装实测。
- 卸载方式：网页扩展面板直接删除（调用 `/api/extensions/delete`，删目录即可，无需重启）；localStorage 里 `perfCheck.*` 键会保留，属开关和耗时数据。
- 用户只会前端安装：测试版在前端安装弹窗的「分支或标签名（可选）」填 `dev`，或装完正式版后用扩展详情的「切换分支」选 dev。文档统一在根目录 `用户手册.md`（`docs/INSTALL_TEST.md` 已删除）。
- 2026-12-12 主题跟随 + 计时浮窗 + 报告可读性改造（#20261212-05）：`loading_order` 已由 120 改为 **-1000**（最早加载，为归属挂钩腾出时机；AGENTS.md 旧值 120 已同步修正）；面板/悬浮球改跟随酒馆 SmartTheme 变量，去掉独立深紫皮肤；计时改为「任意聊天区点击起表 + DOM 签名/CHAT_CHANGED 结算 + 8 秒兜底」，布防后收成迷你浮窗；全项目措辞「开卡」→「打开聊天」；报告加文件名功能推测注释 + 扩展显示名 + 第六节控件归属（条件挂钩，仅启动检测轮次生效）。
- PC 实测（酒馆 1.18.0）：主题跟随、浮窗计时、结算写入（8.29s）、文案均通过；签名变化快速结算未单独验证（兜底已验证）；右下角本扩展悬浮球与双马尾插件球位置重叠，自动化点击易误触，走扩展设置页入口更稳。
- 本改造在 dev 分支，版本已升至 1.0.0-dev.3 并 push 到 origin/dev（2026-12-12 13:41，用户确认推送）；尚未合 main。改动此前只在本地和 PC 酒馆目录 `D:\SillyTavern-1.18.0\public\scripts\extensions\third-party\Perf-Check`（5 文件校验一致），手机端需从 GitHub 更新才可见。
- 2026-12-12 16:15 测速与归因全面升级（#20261212-09）：对照 Freesia-Turbo (加速侠) 报告解决三大差距：1) 终点截断问题——旧版在 CHAT_CHANGED 刚 emit 即停止计造成 2.36s 假象，现改为全流程四阶段（读盘插DOM / 监听排队 / 双 rAF 首帧画面绘制 / DOM 稳定）拆解，测量真实 11 秒级耗时；2) 切聊慢监听逐个归因与 LongTask 捕获——切聊时动态抓取各扩展监听耗时与特征（精准定位 MoM-COT 同步阻塞等性能炸弹）；3) 资源明细聚合去重——同扩展内重复挂载文件（如 ST-SevenDaysCal 的 style.css 50次）智能合并，标明独立文件耗时与挂载次数，杜绝虚高刷屏；4) 手册第四与第十章同步。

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
- WorkBuddy（2026-12-12 15:00）：调整 `loading_order` 至 `-10000`；修复未配置 `loading_order` 的扩展（如「构画」）在列表排序中因 `NaN` 导致不稳定或乱序的问题（未设者统一按 `0` 默认处理）。解答用户关于自检秒数选择器（到点自动停止）和打开聊天测速机制的疑问。
- Qoder（2026-12-12 16:15）：已读 AGENTS.md；切聊四阶段拆解（读盘/监听/绘制/稳定）、切聊慢监听排查 Top 归因、长任务捕获与重复资源聚合去重改造完成（#20261212-09），清锁完成并同步酒馆安装目录。
- Qoder（2026-12-12）：#20261212-10 检测记录独立保存 + 打开聊天事件驱动计时 + 报告实测复核完成，版本 dev.4，已 push 到 origin/dev 并核验；酒馆安装目录按流程还原，需前端「检查更新」拉取 dev.4，清锁。
- Antigravity（2026-12-12）：已读 AGENTS.md；完成 #20261212-11（M0 EventEmitter 补充审计 + L0/L1/轻量L2 日常全天监听 + 主动定向深度检测手动起止与 L3 追踪 + 启动/切聊 L1 整合），版本升 1.0.0-dev.5，PC 实测通过并还原酒馆目录，已同步手册并推送 origin/dev。
- Antigravity（2026-12-12）：完成 #20261212-12（启动/切聊独立专项报告隔离 + 第三方扩展中文名 100% 自动动态读取 + 因果结论引擎 + 切聊网络/体量/样式翻转/统一时间轴 Trace + 控件归属限额与慢监听排序），版本升 1.0.0-dev.6，PC 真机实测通过并二次加固 5 处细节，还原酒馆目录并推送 origin/dev。
- Antigravity（2026-12-12）：完成 #20261212-13~16（通俗版前端原样名称与去黑话、清零全部硬编码、跨 iframe 动态识别酒馆助手脚本路径与 UUID 拆分修复、AI 版自带分析指令与底层 JSON.parse/IDB/样式/外部DOM 探针及真实 MB 体积回填），版本升 1.0.0-dev.10，PC 实测通过并还原酒馆目录，推送 origin/dev。
