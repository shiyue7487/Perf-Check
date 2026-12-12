# SillyTavern 源码审计（M0）

审计日期：2026-12-12
适用项目：Perf-Check（性能检测）

## 1. 审计对象与结论边界

- 官方最新正式 release：**1.19.1**，tag commit：**`82b64a45c34facbc98ff4b9f33c067d3ccab6a17`**。
  - [GitHub release 1.19.1](https://github.com/SillyTavern/SillyTavern/releases/tag/1.19.1)
  - [固定 commit 源码](https://github.com/SillyTavern/SillyTavern/tree/82b64a45c34facbc98ff4b9f33c067d3ccab6a17)
- 本机 PC 实测环境：`D:\SillyTavern-1.18.0`，`package.json` 标注 **1.18.0**。该目录没有 `.git`，因此不能从本地证明其 commit，本报告不编造该值。
- 最新版审计使用官方 tag 的固定 commit；1.18.0 只用于兼容对照和 PC 实测。
- 官方文档：[UI Extensions](https://docs.sillytavern.app/for-contributors/writing-extensions/)。文档明确区分 `activate`、`APP_INITIALIZED` 和 `APP_READY` 的初始化用途，但没有完整列出全部事件常量；事件名称以同版本 `public/scripts/events.js` 为准。
- 本报告只确认源码中真实存在的浏览器端能力。没有确认的“官方完成事件”、扩展内部耗时、单扩展内存或服务端启动耗时，不进入确定事实。

## 2. 版本差异摘要

本次检查的关键接口在 1.18.0 与 1.19.1 中均存在，主要流程一致：

- `APP_INITIALIZED` → 隐藏 loader / 修正 viewport → `APP_READY`。
- 扩展按 `loading_order` 和 `display_name` 排序，依次加载。
- 正常角色开卡经过 `selectCharacterById()` → `getChat()` → `printMessages()` → `CHAT_CHANGED`。
- 聊天首屏受 `power_user.chat_truncation` 限制，旧消息通过 `#show_more_messages` 加载。

1.19.1 额外在加载 manifest 后剔除无法读取 manifest 的扩展，避免形成“幽灵扩展”：`public/scripts/extensions.js:1800-1807`。1.18.0 没有这段过滤。因此 Perf-Check 不能假设“目录被发现”就等于“manifest 可用”。

## 3. 前端启动流程

### 3.1 真实入口与顺序

源码：[public/script.js:693-790](https://github.com/SillyTavern/SillyTavern/blob/82b64a45c34facbc98ff4b9f33c067d3ccab6a17/public/script.js#L693-L790)

`firstLoadInit()` 的关键顺序：

1. 获取 CSRF token，建立启动 loader。
2. 初始化核心模块。
3. `await initExtensions()`：这里主要建立扩展 UI 和事件处理，不是全部第三方扩展已经激活。
4. `await getSettings()`：设置加载期间才真正调用扩展发现和激活流程。
5. 获取角色、背景和其他核心数据。
6. `await eventSource.emit(APP_INITIALIZED)`。
7. 隐藏启动 loader，执行 `fixViewport()`。
8. `await eventSource.emit(APP_READY)`。

角色列表首次加载位于 `APP_INITIALIZED` 之前：`public/script.js:758-759`。因此 `APP_READY` 可以作为“本轮前端启动流程已走到就绪点”的事件锚点，但不能单独解释每个初始化步骤的耗时。

### 3.2 APP_INITIALIZED

- 常量：`public/scripts/events.js:4`，值 `app_initialized`。
- 触发：`public/script.js:787`。
- 参数：无。
- 含义：核心初始化和扩展加载主流程已经执行，启动遮罩仍未隐藏。
- 官方文档建议：用于需要等扩展和 UI 就绪、且仍需阻塞 loader 的初始化。
- 风险：使用 `await eventSource.emit`，事件监听者的异步工作会推迟后续启动；在回调里记录到的时间也可能包含先注册监听者的耗时。

### 3.3 APP_READY

- 常量：`public/scripts/events.js:5`，值 `app_ready`。
- 触发：`public/script.js:790`。
- 参数：无。
- 含义：loader 隐藏和 viewport 修正之后的就绪事件。
- 官方文档建议：不阻塞可用性的异步初始化应延后处理，因为事件处理器会被 await。
- 用途：启动时间线的酒馆端锚点。
- 限制：不是 Node.js 服务启动时间，不保证图片全部加载/解码，也不保证扩展在事件之后另起的异步任务全部完成。

### 3.4 事件导出与兼容检测

`script.js` 从 `scripts/events.js` 导入并重新导出 `event_types`、`eventSource`：`public/script.js:278,298-327`。当前 Perf-Check 的 `import('/script.js')` 路线在审计版本可用。

实现时仍需检测：

- 动态 import 是否成功；
- `eventSource.on` 是否为函数；
- 所需 `event_types` 字段是否存在。

失败时只降级到浏览器 Navigation Timing 和明确标注的 DOM 估算，不使用猜测的事件名。

## 4. 扩展 manifest、加载顺序与错误

### 4.1 发现和 manifest 加载

- 扩展发现：`public/scripts/extensions.js:298-312`，GET `/api/extensions/discover`。
- 设置入口：`public/scripts/extensions.js:1783-1817`。
- 设置中的调用点：`public/script.js:8021-8025`；随后触发 `EXTENSION_SETTINGS_LOADED`。
- 每个 manifest：`public/scripts/extensions.js:537-561`，GET `/scripts/extensions/{name}/manifest.json`，使用 `Promise.allSettled` 隔离单个失败。
- 1.19.1 会剔除 manifest 不可读的扩展：`public/scripts/extensions.js:1800-1807`。
- 可读取的公开状态：
  - `extensionNames`：`public/scripts/extensions.js:20-21`；
  - `extensionTypes`：`public/scripts/extensions.js:23-28`；
  - `modules`：`public/scripts/extensions.js:30-34`；
  - `getExtensionManifest(name)`：`public/scripts/extensions.js:518-530`。

### 4.2 loading_order 的真实排序规则

源码：`public/scripts/extensions.js:48-50,568-576`。

```text
parseInt(a.loading_order) - parseInt(b.loading_order)
    || String(a.display_name).localeCompare(String(b.display_name))
```

结论：

- 数字顺序不是唯一规则，同值时按 `display_name` 排序。
- 缺失或无法解析的 `loading_order` 会产生 `NaN`，随后走名称比较；不能把它简单当成“永远最后”。
- 只比较两个数字会漏掉“数字相同，但名称排序使依赖后加载”的冲突。Perf-Check 必须比较模拟后的实际位置。
- 排序表示酒馆尝试激活的顺序，不等于每个扩展都加载成功。

### 4.3 requires 与 dependencies 不可混用

源码：`public/scripts/extensions.js:578-624`。

- `requires`：要求的 **Extras 模块**，与导出的 `modules` 数组做子集检查。
- `dependencies`：要求的 **其他扩展内部名称**，与本次 `extensionNames` 做精确、区分大小写的包含检查，并检查依赖是否被停用。
- `getExtensionManifest()` 虽允许省略 `third-party/` 并忽略大小写查找，但 `activateExtensions()` 对 `dependencies` 不做这种宽松归一。顺序检测必须按激活流程的精确规则判断，不能把裸目录名直接视为有效依赖。
- `minimum_client_version` 也会阻止加载：`public/scripts/extensions.js:586-590,658-660`。

### 4.4 脚本、样式与初始化时机

- 激活主流程：`public/scripts/extensions.js:568-666`。
- 单个扩展先处理 locale，再并行加载 JS 和 CSS：`public/scripts/extensions.js:628-643`。
- JS：`public/scripts/extensions.js:813-841`，动态创建 `script[type=module]`，`async=true`，由 `onload/onerror` 解决或拒绝 Promise。
- CSS：`public/scripts/extensions.js:781-805`，由 `link.onload/onerror` 判断加载结果。
- 循环中会等待当前扩展的加载 Promise，再进入下一个扩展；最后还有 `Promise.allSettled(promises)`。
- `script.onload` 能证明模块脚本加载和顶层求值走到完成点，**不能证明扩展注册的未来事件回调、定时器或异步初始化任务都完成**。

### 4.5 扩展 hook 不是通用初始化探针

源码：`public/scripts/extensions.js:382-465,634-638`。

- manifest 可声明 `hooks.activate` 等导出函数。
- 激活后会调用可选的 `activate` hook，等待最多 5 秒并记录超时。
- 未声明 hook 的扩展没有这一步；hook 完成也不代表扩展之后的所有异步任务完成。
- 因此不能借 hook 伪造“每个扩展精确初始化耗时”。Resource Timing 只能提供脚本/样式等资源的下载与加载近似数据。

### 4.6 加载错误的位置与可读性

- 私有集合 `extensionLoadErrors`：`public/scripts/extensions.js:42-46`。
- 写入位置：`public/scripts/extensions.js:639-660`。
- UI 渲染：`public/scripts/extensions.js:1101-1119`，显示在扩展详情中。
- 该集合没有导出，不能作为 Perf-Check 的稳定公开 API。
- 可用方案：记录浏览器 `error`、`unhandledrejection`、Resource Timing 失败线索，并标注来源；不劫持 console，不声称读到了酒馆内部错误集合。

## 5. 角色列表流程

### 5.1 数据获取

- 函数：`getCharacters()`，`public/script.js:1294-1336`。
- 请求：POST `/api/characters/all`，`public/script.js:1295-1299`。
- 处理：解析响应、填充 `characters`、清洗名称、补默认聊天名，`public/script.js:1300-1314`。
- 后续：可能恢复当前角色，再等待 `getGroups()` 和 `printCharacters(true)`，`public/script.js:1316-1328`。

没有独立的“角色数据获取完成”事件。可通过 Resource Timing / 受控的性能观察获得请求线索，但默认模式不劫持 `fetch`。

### 5.2 列表渲染与分页

- 函数：`printCharacters()`，`public/script.js:993-1083`。
- 使用 `#rm_print_characters_pagination` 和分页 callback 渲染当前页，`public/script.js:1019-1066`。
- `CHARACTER_PAGE_LOADED` 在分页 callback 末尾触发：`public/script.js:1065`，无参数。
- 常量：`public/scripts/events.js:45`。

可用性：适合作为“某一页角色列表 DOM 已生成”的锚点。它会在翻页等场景重复出现，不等于 `/api/characters/all` 刚完成，也不是“所有角色均已渲染”；列表本身按页显示。

## 6. 角色卡点击、聊天请求与渲染

### 6.1 点击入口

- 实际绑定：`public/script.js:11192-11195`，委托 `.character_select` 点击并调用 `selectCharacterById(id)`。
- 角色块带有 `data-chid`：`public/script.js:946`。
- 切换函数：`public/script.js:875-909`。

不同角色且未处于发送状态时，流程为清空聊天、设置角色 ID、清空元数据、`await getChat()`。重复点击当前角色不会走相同的聊天请求流程，所以“开卡计时”必须识别是否真的发生切换。

### 6.2 聊天请求

- 函数：`getChat()`，`public/script.js:7634-7682`。
- 先执行 `unshallowCharacter(this_chid)`，可能额外请求完整角色卡。
- 主请求：POST `/api/chats/get`，`cache: 'no-cache'`，`public/script.js:7638-7647`。
- JSON 处理后更新 `chat` 和 `chat_metadata`：`public/script.js:7653-7667`。
- 然后进入 `getChatResult()`。

重要限制：请求失败时 catch 仍会调用 `getChatResult()`（`public/script.js:7678-7680`）。所以 **`CHAT_CHANGED` 不是请求成功的证明**，诊断时必须同时看资源/错误线索。

### 6.3 数据处理和 DOM 渲染顺序

`getChatResult()`：`public/script.js:7684-7708`。

1. 空聊天可能补第一条开场消息并保存。
2. `await loadItemizedPrompts(...)`。
3. `await printMessages()`。
4. 更新角色选择 UI。
5. `await eventSource.emit(CHAT_CHANGED, getCurrentChatId())`。
6. 必要时触发 `CHAT_CREATED`。
7. 只有聊天长度为 1 时，额外触发首条消息的 `MESSAGE_RECEIVED` 和 `CHARACTER_MESSAGE_RENDERED`。

`CHAT_LOADED` 在 `getChatResult()` 返回后触发：`public/script.js:7668-7669`，参数为 `{ detail: { id, character } }`。该 emit 没有 await，不能把它当成所有监听者均完成的屏障。

### 6.4 printMessages 与 redisplayChat

- `printMessages()`：`public/script.js:1477-1490`。
- `redisplayChat()`：`public/script.js:1499-1532`。
- 首屏根据 `chat_truncation` 选取末尾一段消息。
- 选中的消息先逐个生成元素，再通过一次 `chatElement.append(newMessageElements)` 批量插入 DOM。
- 控制台会输出本批渲染数量与耗时，但 Perf-Check 默认不劫持 console；不能将该日志当成公开采集 API。

结论：正常开卡时，`CHAT_CHANGED` 位于核心首屏消息批量插入之后，适合作为“核心聊天切换节点”。它仍不覆盖图片加载/解码、扩展后续 DOM 工作和浏览器绘制稳定，页面稳定只能另作估算并明确标注。

## 7. 消息渲染事件的真实语义

常量位置：`public/scripts/events.js:48-49`。

### USER_MESSAGE_RENDERED

- 常量值：`user_message_rendered`。
- 普通发送路径触发示例：`public/script.js:5912,5919`。
- 参数：消息索引。
- 其他模块也可能在命令等场景触发同一事件。

### CHARACTER_MESSAGE_RENDERED

- 常量值：`character_message_rendered`。
- 普通角色消息路径示例：`public/script.js:6693,6718,6740,6783`。
- 参数：`(messageId, type)`。
- 开场消息场景：`public/script.js:7703-7706`，`type` 为 `first_message`。
- 非流式路径会触发；流式更新不能假定每次都走同一完成节点。

### 不可误用

普通多消息开卡的 `redisplayChat()` 不会为每个历史消息依次发出上述两个事件。因此不能用它们推断“首批历史消息”和“最后一批历史消息”全部渲染完成。后续实现只能组合：

- 角色点击时间；
- `CHAT_CHANGED` / `CHAT_LOADED`；
- 限定 `#chat` 的 DOM 观察；
- 长任务与资源活动；
- 非内容的楼层数、图片数。

所有“稳定时间”必须标为估算，不能使用固定 sleep 冒充官方完成事件。

## 8. 消息分页与角色懒加载

### 8.1 消息截断和加载更多

- 首屏：`public/script.js:1477-1486`，使用 `power_user.chat_truncation`；未设置或为 0 时趋向全部加载。
- 加载更多：`showMoreMessages()`，`public/script.js:1433-1475`。
- 点击绑定：`public/script.js:12579-12583`。
- 完成事件：`MORE_MESSAGES_LOADED`，`public/script.js:1474`；常量位于 `public/scripts/events.js:17`，无参数。
- 该事件只表示一次旧消息插入流程完成，不代表媒体已经加载完成。

### 8.2 角色卡懒加载

- 类型定义中的 `shallow` 标记：`public/scripts/char-data.js:122`。
- `unshallowCharacter()`：`public/script.js:7607-7632`，只对 shallow 角色调用 `getOneCharacter()`。
- 开卡请求前会等待该步骤：`public/script.js:7634-7638`。
- 配置线索 `performance.lazyLoadCharacters`：`public/script.js:1333`。

因此角色卡打开耗时可包含“完整角色数据获取”和“聊天获取”两个不同阶段；没有直接阶段事件时只能标注可观察边界，不能把总耗时全部归到聊天接口。

## 9. 事件/API 使用清单

| 名称 | 源码位置 | 可用于 | 触发时机 / 参数 | 版本风险与限制 |
| --- | --- | --- | --- | --- |
| `APP_INITIALIZED` | `events.js:4`；`script.js:787` | 启动时间线 | loader 隐藏前；无参数 | 监听者会被 await；含先注册回调影响 |
| `APP_READY` | `events.js:5`；`script.js:790` | 前端就绪锚点 | loader 隐藏、viewport 修正后；无参数 | 不是服务启动或全部异步任务完成 |
| `CHAT_CHANGED` | `events.js:19`；`script.js:7700` | 开卡/切聊天核心节点 | 首屏核心渲染后；参数为 chat id | 请求失败也可能走到；不保证媒体稳定 |
| `CHAT_LOADED` | `events.js:21`；`script.js:7669` | 辅助聊天节点 | `getChatResult()` 后；`{detail:{id,character}}` | emit 未 await；不能当全部监听者完成 |
| `USER_MESSAGE_RENDERED` | `events.js:48`；`script.js:5912,5919` | 新用户消息渲染观察 | 参数为消息索引 | 不是历史消息批量渲染事件 |
| `CHARACTER_MESSAGE_RENDERED` | `events.js:49`；`script.js:6693,7706` | 角色消息/首条消息观察 | `(messageId,type)` | 流式和多消息历史渲染语义不同 |
| `MORE_MESSAGES_LOADED` | `events.js:17`；`script.js:1474` | 加载旧消息耗时 | 一批旧消息插入后；无参数 | 不含媒体完成信息 |
| `CHARACTER_PAGE_LOADED` | `events.js:45`；`script.js:1065` | 角色列表单页 DOM 锚点 | 分页 callback 末尾；无参数 | 翻页也会触发；不是数据请求完成 |
| `EXTENSION_SETTINGS_LOADED` | `events.js:28`；`script.js:8025` | 启动阶段辅助锚点 | 设置中的扩展加载后 | 不包含之后所有核心初始化 |
| `extensionNames` / `extensionTypes` | `extensions.js:20-28` | 扩展清单 | discover 后更新 | 内部模块状态，跨版本需能力检测 |
| `modules` | `extensions.js:30-34` | 检查 `requires` | Extras 连接后更新 | 无 Extras 时为空；不代表扩展依赖 |
| `getExtensionManifest()` | `extensions.js:518-530` | 读取 manifest 克隆 | 按完整名或短名查询 | 宽松查询规则不等于 dependencies 校验规则 |
| `enableExtension()` / `disableExtension()` | `extensions.js:468-500` | 用户主动启停扩展 | 保存设置，默认刷新页面 | 必须确认后调用；不用于自动修复 |
| `activate` hook | `extensions.js:398-465,634-638` | 仅对声明者理解初始化流程 | 扩展资源加载后 | 可选，不能提供全扩展统一耗时 |

## 10. 对后续实现的硬约束

1. 默认轻量模式，不全局替换 `fetch`、定时器、事件注册或 console。
2. 所有酒馆 import、事件字段和 PerformanceObserver 类型先做能力检测。
3. 启动时间区分 Navigation Timing、核心初始化和扩展资源加载；不测 Node.js 启动耗时。
4. 扩展顺序页只读 manifest 和公开状态；建议顺序不写入文件，不需要 Server Plugin。
5. 扩展启停只走酒馆官方函数，且由用户确认；第一版不做自动修复。
6. Resource Timing 的扩展分组只说明资源活动，不能把 Long Task 或卡顿自动归因给扩展。
7. `CHAT_CHANGED` 只作核心切换锚点；页面稳定必须另标“估算”。
8. 不记录聊天正文、提示词、密钥或完整隐私消息；只记录计数、耗时、URL 中必要的扩展路径和匿名会话标识。
9. 不支持的浏览器 API 显示“不支持”，不生成替代假数据。
10. 所有采集器独立隔离并可停止；停止后释放 Observer、事件监听和定时器。

## 11. EventEmitter 内部实现补充审计（2026-12-12）

审计文件：本机实测环境 `D:\SillyTavern-1.18.0\public\lib\eventemitter.js`（由 `public/scripts/events.js:1,113` 导入并实例化 `new EventEmitter([event_types.APP_READY, event_types.APP_INITIALIZED])`）。

- 监听器存储结构：`this.events[event]` 为普通函数数组；`this.autoFireAfterEmit`（Set）与 `this.autoFireLastArgs`（Map）用于支持 `APP_READY` / `APP_INITIALIZED` 的迟到自动补发。
- `emit(event, ...args)`（第 130–158 行）：`async function`，先 `slice()` 复制当前监听器数组，再按顺序 `await listeners[i].apply(this, args)`，单个回调异常由 `try / catch` 捕获并 `console.error`，不中断后续监听器。
- `emitAndWait(event, ...args)`（第 160–188 行）：实际为**同步遍历调用**（不 `await` 返回值），同样带 `try / catch` 和 `autoFireAfterEmit` 记录。
- `once(event, listener)`（第 190–195 行）：内部包裹 `function g() { this.removeListener(event, g); listener.apply(this, arguments); }` 并调用 `this.on(event, g)`。
- **关键约束（Hook 安全红线）**：禁止原地篡改 `this.events[event][i]` 来套 Wrapper，否则 `once` 触发时 `removeListener(event, g)` 会因引用不匹配而卸载失败，也会破坏外部保存函数引用的注销语义。正确做法是在包装 `emit` / `emitAndWait` 分发层时，基于 `this.events[event].slice()` 的副本做逐个测量，保持原数组内函数引用完全不变；且仅在深度/启动追踪窗口内逐个测量，日常常驻模式仅记录事件计数、时间线与外层总耗时。
