# Perf-Check · Android WebView 原生浏览器桥接协议（v1）

本文档用于将自研 Android WebView 浏览器与 SillyTavern 前端扩展 **Perf-Check** 联动，在保持纯前端兼容的同时，把 Android 原生侧指标（App 进程内存、WebView 版本、渲染进程无响应 ANR、WebView Tracing 状态等）合并进同一份诊断包。

普通浏览器环境（Chrome / Edge / Safari / Via）下该桥接自动静默跳过，不影响任何功能。

---

## 一、推荐注入方式（AndroidX WebKit）

推荐使用 `WebViewCompat.addWebMessageListener`（安全限定允许的 `origin`，如 `http://127.0.0.1:8000` / `http://localhost:8000`），向页面暴露对象名：

```text
PerfCheckNative
```

Perf-Check 前端会自动检测以下任一接口：
1. `window.PerfCheckNative.postMessage(jsonString)`（AndroidX `addWebMessageListener` 暴露的 `WebMessageListener` 对象，推荐）
2. 或标准 `window.addEventListener("message", ...)` 接收原生侧推送

---

## 二、消息协议（JSON 字符串）

### 1. 前端 → Android 原生

| `type` | 触发时机 | 示例载荷 |
| --- | --- | --- |
| `PERF_CHECK_HELLO` | Perf-Check 挂载完成 | `{ "type": "PERF_CHECK_HELLO", "version": "1.0.0-dev.11" }` |
| `START_RECORDING` | 用户开始主动检测 / 打开聊天 | `{ "type": "START_RECORDING", "sessionId": "pc-...", "mode": "extreme", "at": 1760000000000 }` |
| `STOP_RECORDING` | 用户停止检测 | `{ "type": "STOP_RECORDING", "sessionId": "pc-...", "at": 1760000000000 }` |
| `REQUEST_NATIVE_SNAPSHOT` | 生成报告前请求最新原生快照 | `{ "type": "REQUEST_NATIVE_SNAPSHOT", "sessionId": "pc-..." }` |

### 2. Android 原生 → 前端

原生侧可通过 `JavaScriptReplyProxy.postMessage(jsonString)` 或 `window.dispatchEvent(new CustomEvent("perf-check:native", { detail: payload }))` 回传：

```json
{
  "type": "NATIVE_METRICS",
  "sessionId": "pc-...",
  "data": {
    "androidVersion": "Android 15",
    "deviceModel": "Pixel / Xiaomi ...",
    "appVersion": "1.0.0",
    "webviewVersion": "131.0.6778.104",
    "appMemoryMB": 312.5,
    "systemAvailMemoryMB": 2480,
    "lowMemory": false,
    "renderProcessUnresponsiveCount": 0,
    "tracingSupported": true,
    "tracingActive": false,
    "notes": "可选补充说明"
  }
}
```

### 3. 安全与隐私红线
- 仅对本地酒馆白名单 origin 注入 `PerfCheckNative`，禁止对任意公网网页开放；
- 不回传账号、Cookie、聊天正文或私密文件路径；
- 不可用的原生指标填 `null` 或标注不支持，不得填 `0` 冒充正常值。
