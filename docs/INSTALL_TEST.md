# 测试版安装 / 更新 / 卸载

适用对象：Perf-Check（性能检测）测试版 `1.0.0-dev.2`

## 一、测试版和正式版的区别

| | 正式版 main | 测试版 dev |
| --- | --- | --- |
| 扩展页显示名 | 性能检测 | 性能检测(测试版) |
| 面板标题 | 性能检测 | 性能检测 · 测试版 |
| 版本号 | 1.0.0 | 1.0.0-dev.N |
| 稳定性 | 用户已实测确认 | 新功能先放这里验证 |

两个分支同一个仓库。网页安装默认拉 `main`，所以装测试版必须显式指定分支 `dev`。

## 二、安装测试版（网页操作，推荐）

1. 打开酒馆，点顶部的「扩展」图标，进入扩展面板。
2. 点「安装扩展」（Install Extension）。
3. 在地址栏填仓库地址：

```text
https://github.com/shiyue7487/Perf-Check
```

4. **分支填 `dev`**（这一步不能漏，留空会装成正式版）。
5. 安装目标按需要选「所有用户」或「当前用户」。
6. 点安装，成功后刷新酒馆页面。

刷新后确认：

- 扩展列表里出现「性能检测(测试版)」；
- 页面右下角出现悬浮球；
- 点开扩展详情，有「打开性能检测」和「检查并更新」两个按钮；
- 面板顶部是「性能体检 / 扩展顺序」两个页面。

## 三、安装测试版（命令行，手机或网页安装失败时用）

在酒馆根目录执行：

```bash
ST=$(dirname "$(find ~ -maxdepth 4 -name server.js -not -path '*/node_modules/*' 2>/dev/null | head -1)")
cd "$ST/public/scripts/extensions/third-party"
git clone -b dev https://github.com/shiyue7487/Perf-Check.git Perf-Check
```

目录名必须是 `Perf-Check`，不要改名，否则酒馆内部标识 `third-party/Perf-Check` 会变，之后网页更新会失败。

然后刷新酒馆页面。

## 四、更新测试版

两种方式，任选：

- 扩展详情里的「检查并更新」：只在扩展更新，成功后自动刷新页面。
- 酒馆自带的扩展更新按钮：在扩展面板点更新。

命令行方式：

```bash
cd "$ST/public/scripts/extensions/third-party/Perf-Check"
git pull
```

更新后刷新页面生效。

## 五、卸载

可以直接在网页前端删，不需要命令行，也不用停酒馆。

### 网页卸载（推荐）

1. 打开酒馆 → 扩展面板。
2. 找到「性能检测(测试版)」。
3. 点该扩展的删除（垃圾桶）图标。
4. 确认删除。

删除动作会直接移除 `public/scripts/extensions/third-party/Perf-Check` 整个目录，刷新页面后入口和面板都不再出现。酒馆不需要重启。

### 命令行卸载（网页删除失败时）

```bash
ST=$(dirname "$(find ~ -maxdepth 4 -name server.js -not -path '*/node_modules/*' 2>/dev/null | head -1)")
rm -rf "$ST/public/scripts/extensions/third-party/Perf-Check"
```

### 残留数据说明

删除目录不会清除浏览器本地存储。会留下这几个键，内容只是开关和启动耗时，不含聊天内容：

- `perfCheck.entries.v1`：入口开关
- `perfCheck.startupTest`：启动检测的临时标记
- `perfCheck.startupResult`：上次启动耗时

想清干净，可在浏览器控制台执行：

```js
["perfCheck.entries.v1", "perfCheck.startupTest", "perfCheck.startupResult"].forEach((key) => localStorage.removeItem(key));
```

不清理也不影响酒馆运行，重装后会沿用上次的入口开关。

## 六、常见问题

**装完没看到悬浮球？**
先刷新页面。仍没有就看扩展是否处于启用状态，以及控制台有没有 `[性能检测]` 开头的报错。

**点「检查并更新」提示已是最新，但版本没变？**
确认当初是用 `dev` 分支安装的。若装成了 main（正式版），需要卸载后按本文第二节重装。

**扩展顺序页显示「读取失败」？**
说明当前酒馆版本没有暴露可识别的扩展清单接口。页面会明确报错，不会伪造数据。

**卸载后想再装正式版？**
按第二节操作，分支留空（默认 main）即可。
