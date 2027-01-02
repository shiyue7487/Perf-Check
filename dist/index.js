// ---- Perf-Check 核心入口：L0/L1/轻量L2 常驻监控底座 + 启动深度追踪 + 扩展挂载 ----
// 设计原则：
// 1. 常驻监控（L0/L1/轻量L2）默认开启、低开销、环形缓冲、可随时关闭并彻底释放。
// 2. 不原地篡改 eventSource.events[name] 数组，彻底保留 once / removeListener / this / autoFireAfterEmit 语义。
// 3. 深度 Hook（启动期控件归属、逐监听器追踪）仅在启动检测或用户手动开启时生效，结束立即卸载。
const PERF_CHECK_VERSION = "1.0.0-dev.55";
const PERF_CHECK_BUILD_ID = "perf-check-v1.0.0-dev.55";
const DIAG_SCHEMA_VERSION = "1.1";
globalThis.__perfCheckVersion = PERF_CHECK_VERSION;
globalThis.__perfCheckBuildId = PERF_CHECK_BUILD_ID;
globalThis.__perfCheckSchemaVersion = DIAG_SCHEMA_VERSION;
const PC_ATTRIB_RESULT_KEY = "perfCheck.attributionResult";
const STARTUP_TEST_KEY = "perfCheck.startupTest";
const STARTUP_RESULT_KEY = "perfCheck.startupResult";
const MONITOR_CONFIG_KEY = "perfCheck.monitorConfig.v1";
const DAILY_SESSION_KEY = "perfCheck.dailyLastSession.v1";
const DAILY_HISTORY_KEY = "perfCheck.dailyAutoHistory.v1";
const DAILY_HISTORY_LIMIT = 10;
const DISPLAY_NAME = "性能检测 · 测试版";
const EXTENSION_ID = "third-party/Perf-Check";
const CONTROLS_ID = "perf-check-extension-entry";
const ENTRY_KEY = "perfCheck.entries.v1";
const DEFAULT_ENTRIES = { fab: true, quickReply: false, magicWand: false };

// ---- QR 助手（qr-assistant）第三方按钮注册 ----
// QR 助手每次重建菜单都会读 window.qrAssistantExtensionApi，用 dom_id 捕获并管理按钮；
// 未注册的按钮既不会出现在它的菜单里，也会被它按 .qr--buttons 容器整体显隐逻辑连带隐藏。
const PC_QR_API_CONFIGS = [
  { dom_id: "perf-check-qr-entry", group_name: "性能检测", button_name: "性能检测" },
  { dom_id: "perf-check-qr-entry-popout", group_name: "性能检测", button_name: "性能检测" },
  { dom_id: "perf-check-qr-entry-fallback", group_name: "性能检测", button_name: "性能检测" },
];
function registerQrAssistantApi() {
  const api = Array.isArray(globalThis.qrAssistantExtensionApi)
    ? globalThis.qrAssistantExtensionApi
    : (globalThis.qrAssistantExtensionApi = []);
  for (const config of PC_QR_API_CONFIGS) {
    if (!api.some((item) => item?.dom_id === config.dom_id)) api.push(config);
  }
  // 白名单决定按钮留在输入框上方（原位显示）还是被收进 QR 助手菜单；注册后默认加入白名单，
  // 保证快捷回复栏里可见，同时在 QR 助手「酒馆插件」分组里可识别、可自行移到收纳列表。
  void Promise.all([import("/script.js"), import("/scripts/extensions.js")])
    .then(([script, ext]) => {
      const assistant = ext.extension_settings?.["qr-assistant"];
      if (!assistant || !Array.isArray(assistant.whitelist)) return;
      let changed = false;
      for (const config of PC_QR_API_CONFIGS) {
        if (!assistant.whitelist.includes(config.dom_id)) {
          assistant.whitelist.push(config.dom_id);
          changed = true;
        }
      }
      if (changed) script.saveSettingsDebounced?.();
    })
    .catch(() => { /* QR 助手未安装或模块不可用时不阻塞 */ });
}
registerQrAssistantApi();

// 专项检测中途快照：与完整报告隔离，限频、限体积；不承诺捕获主线程卡死后的数据。
function createCheckpointJournal() {
  const key = "perfCheck.inflight.v1";
  const owner = `${Date.now()}-${Math.random().toString(36).slice(2)}`;
  const lastWrites = new Map();
  let warned = false;
  let channel = null;
  try {
    channel = new BroadcastChannel("perfCheck.checkpointOwners.v1");
    channel.addEventListener("message", ({ data }) => {
      if (data?.ping) channel.postMessage({ pong: data.ping, owner });
    });
  } catch { /* 不支持跨标签通信时，仅恢复同一标签的历史快照 */ }
  let tabId = owner;
  try {
    tabId = sessionStorage.getItem("perfCheck.checkpointTab.v1") || owner;
    sessionStorage.setItem("perfCheck.checkpointTab.v1", tabId);
  } catch { /* sessionStorage 不可用时用本页标识 */ }
  const warn = (error) => {
    if (warned) return;
    warned = true;
    console.warn("[性能检测] 中途快照无法保存，本轮防丢记录可能不完整。", error);
    window.dispatchEvent(new CustomEvent("perf-check:checkpoint-failed"));
  };
  const read = () => {
    try {
      const list = JSON.parse(localStorage.getItem(key) || "[]");
      return Array.isArray(list) ? list.filter((x) => x?.id && x.owner && x.type) : [];
    } catch (error) { warn(error); return []; }
  };
  const write = (list) => {
    try { localStorage.setItem(key, JSON.stringify(list)); return true; }
    catch (error) { warn(error); return false; }
  };
  const markPageExit = (persisted = false) => {
    const list = read();
    let changed = false;
    const now = Date.now();
    list.forEach((entry) => {
      if (entry.owner !== owner) return;
      entry.pageExit = !persisted;
      entry.pageHiddenAt = now;
      changed = true;
    });
    if (changed) write(list);
  };
  const clearPageExit = () => {
    const list = read();
    let changed = false;
    list.forEach((entry) => {
      if (entry.owner !== owner || !entry.pageExit) return;
      delete entry.pageExit;
      changed = true;
    });
    if (changed) write(list);
  };
  // 刷新/关闭时先留下退出标记。这样同一标签的新页面不会因旧页面仍能短暂回应 ping 而延迟恢复。
  window.addEventListener("pagehide", (event) => markPageExit(Boolean(event.persisted)));
  window.addEventListener("pageshow", clearPageExit);
  const compact = (value, depth = 0) => {
    if (depth > 7) return "[层级截断]";
    if (typeof value === "string") return value.slice(0, 1500);
    if (Array.isArray(value)) return value.slice(-30).map((x) => compact(x, depth + 1));
    if (value && typeof value === "object") {
      return Object.fromEntries(Object.entries(value).slice(0, 60).map(([k, v]) => [k, compact(v, depth + 1)]));
    }
    return value;
  };
  function save(id, data, phase, force = false) {
    const now = Date.now();
    if (!force && now - (lastWrites.get(id) || 0) < 5000) return false;
    const list = read();
    const entry = list.find((x) => x.id === id && x.owner === owner);
    if (!entry) return false;
    try {
      const raw = typeof data === "function" ? data() : data;
      let payload = compact(raw);
      if (JSON.stringify(payload).length > 100000) payload = { note: "样本过大，仅保留阶段和进度", elapsedMs: raw?.elapsedMs, progress: raw?.progress, metrics: raw?.metrics };
      Object.assign(entry, { savedAt: now, phase, data: payload });
      if (!write(list)) return false;
      lastWrites.set(id, now);
      return true;
    } catch (error) { warn(error); return false; }
  }
  return {
    begin(type, title, data = {}, phase = "已开始") {
      const id = `checkpoint-${owner}-${Math.random().toString(36).slice(2, 8)}`;
      const list = read();
      list.push({ id, owner, tabId, type, title, phase, startedAt: Date.now(), savedAt: Date.now(), data: {} });
      if (!write(list.slice(-8))) return null;
      save(id, data, phase, true);
      return id;
    },
    save,
    hasFailure: () => warned,
    finish(id) {
      if (!id) return true;
      const ok = write(read().filter((x) => x.id !== id));
      if (ok) lastWrites.delete(id);
      return ok;
    },
    async interrupted() {
      const pending = read().filter((x) => x.owner !== owner);
      if (!channel) return pending.filter((x) => x.tabId === tabId);
      const ping = `${owner}-${Date.now()}`;
      const alive = new Set();
      const listener = ({ data }) => { if (data?.pong === ping) alive.add(data.owner); };
      channel.addEventListener("message", listener);
      channel.postMessage({ ping });
      await new Promise((resolve) => window.setTimeout(resolve, 500));
      channel.removeEventListener("message", listener);
      return pending.filter((x) => {
        if (x.pageExit && x.tabId === tabId) return true;
        return !alive.has(x.owner) && (x.tabId === tabId || Date.now() - x.savedAt > 30000);
      });
    },
  };
}
const checkpoints = createCheckpointJournal();
globalThis.__perfCheckCheckpoints = checkpoints;


globalThis.__perfCheckListenerMeta = globalThis.__perfCheckListenerMeta || new WeakMap();
globalThis.__perfCheckAttribution = [];
globalThis.__perfCheckStartupEvents = [];
globalThis.__perfCheckStartupListeners = [];
globalThis.__perfCheckStartupLongTasks = [];
globalThis.__perfCheckStartupLoaf = [];
globalThis.__perfCheckStartupErrors = [];

let mountPromise = null;
let controlsObserver = null;
let startupHooksCleanup = null;

function isStartupTestActive() {
  try {
    const flag = JSON.parse(localStorage.getItem(STARTUP_TEST_KEY) || "null");
    return Boolean(flag && flag.active);
  } catch {
    return false;
  }
}

function readMonitorConfig() {
  try {
    const raw = JSON.parse(localStorage.getItem(MONITOR_CONFIG_KEY) || "null");
    return {
      enabled: raw?.enabled !== false,
      autoSave: raw?.autoSave !== false,
    };
  } catch {
    return { enabled: true, autoSave: true };
  }
}

function writeMonitorConfig(patch) {
  try {
    const cur = readMonitorConfig();
    const next = {
      enabled: patch?.enabled !== undefined ? Boolean(patch.enabled) : cur.enabled,
      autoSave: patch?.autoSave !== undefined ? Boolean(patch.autoSave) : cur.autoSave,
    };
    localStorage.setItem(MONITOR_CONFIG_KEY, JSON.stringify(next));
  } catch { /* 忽略存储异常 */ }
}

/**
 * 脚本来源细分类：酒馆核心 / 官方扩展 / 第三方扩展 / 浏览器或外部 / 内联与动态 / 未识别路径
 * （空 URL / 根路径 / blob / data 留空 shortPath，交给 recordLoaf 结合 invokerType/invoker/fn 细拆）
 */
function classifyScriptSource(rawUrl) {
  const url = String(rawUrl || "").trim();
  if (!url) return { category: "inline", label: "内联/动态脚本", extDir: "", shortPath: "" };

  let pathname = url;
  let isExternalOrigin = false;
  try {
    if (/^https?:\/\//i.test(url)) {
      const parsed = new URL(url);
      pathname = parsed.pathname;
      if (parsed.origin !== location.origin) isExternalOrigin = true;
    }
  } catch { /* 保留原始字符串 */ }

  if (/^(?:chrome-extension|moz-extension|safari-extension|edge):/i.test(url)) {
    return { category: "browser-ext", label: "浏览器扩展", extDir: "", shortPath: url.slice(0, 80) };
  }
  if (/^(?:blob:|about:srcdoc|data:)/i.test(url)) {
    return { category: "dynamic", label: "动态注入脚本", extDir: "", shortPath: "" };
  }
  if (isExternalOrigin) {
    return { category: "browser-ext", label: "外部域名脚本", extDir: "", shortPath: url.slice(0, 80) };
  }
  if (/__st[A-Z]|AndroidSaver|StDiagBridge|ST星馆/i.test(url)) {
    return { category: "host-shell", label: "ST星馆壳", extDir: "", shortPath: url.slice(0, 80) };
  }

  const tpMatch = pathname.match(/\/scripts\/extensions\/third-party\/([^/?#]+)(?:\/(.*))?/i);
  if (tpMatch) {
    return {
      category: "third-party-ext",
      label: `第三方扩展:${tpMatch[1]}`,
      extDir: tpMatch[1],
      shortPath: `${tpMatch[1]}/${tpMatch[2] || ""}`.replace(/\/$/, ""),
    };
  }

  const offMatch = pathname.match(/\/scripts\/extensions\/([^/?#]+)(?:\/(.*))?/i);
  if (offMatch) {
    return {
      category: "official-ext",
      label: `官方扩展:${offMatch[1]}`,
      extDir: offMatch[1],
      shortPath: `${offMatch[1]}/${offMatch[2] || ""}`.replace(/\/$/, ""),
    };
  }

  if (pathname === "/" || pathname === "/index.html") {
    return { category: "inline", label: "页面内联脚本", extDir: "", shortPath: "" };
  }

  if (/^\/(?:script\.js|scripts\/|lib\/|assets\/|dist\/|public\/|node_modules\/|webpack)/i.test(pathname)) {
    return {
      category: "core",
      label: "酒馆核心/静态库",
      extDir: "",
      shortPath: pathname.replace(/^\//, ""),
    };
  }

  const tail = pathname.split("/").filter(Boolean).pop() || pathname;
  return { category: "unknown", label: `未识别路径:${tail.slice(0, 36)}`, extDir: "", shortPath: pathname.slice(0, 80) };
}

// ---- 高频英文/技术词 → 通俗大白话词典（与 Android UnifiedReportFormatter 对齐）----
const PLAIN_TERM_DICT = Object.freeze({
  LongTask: "主线程长卡顿(>50ms)",
  LoAF: "长动画帧(画面掉帧)",
  "Forced Reflow": "强制重排(网页反复重新算布局)",
  "Layout Shift": "画面突然跳动",
  "Event Timing": "点击/打字响应慢",
  keydown: "按键打字触发",
  input: "输入框内容变化",
  beforeinput: "输入前处理",
  compositionend: "中文输入法上屏",
  click: "点击按钮/区域触发",
  pointerdown: "手指按下瞬间触发",
  scroll: "页面滚动触发",
  chat_id_changed: "切换聊天记录",
  STREAM_TOKEN_RECEIVED: "AI 流式逐字吐字刷新",
  setInterval: "定时循环任务",
  setTimeout: "延时回调任务",
  TTFB: "等服务端返回首字节耗时(网络等待)",
  "Event Loop Lag": "后台 Node 主线程堵车",
  "Event Loop": "后台 Node 主线程",
  ELU: "后台主线程忙碌占比(不等同CPU%)",
  Thermal: "手机发热降频",
  RSS: "后台实际占用内存",
  "V8 Heap": "后台脚本堆内存",
  "Backdrop-filter": "毛玻璃模糊特效",
  MutationObserver: "监听网页变化的小助手",
  ResourceTiming: "图片/脚本加载耗时",
});

function translateTermToPlain(raw) {
  const s = String(raw || "");
  if (!s) return "";
  if (PLAIN_TERM_DICT[s]) return PLAIN_TERM_DICT[s];
  let out = s;
  for (const [k, v] of Object.entries(PLAIN_TERM_DICT)) {
    if (out.includes(k) && !out.includes(v)) {
      out = out.split(k).join(`${k}（${v}）`);
    }
  }
  return out;
}

// ---- 通用库识别与 1~3 帧调用栈回溯归因 ----
const GENERIC_LIB_RE = /(?:^|\/)(?:lib\.js|lib\/[^/]+\.(?:js|mjs)|lodash|jquery|moment|dayjs|showdown|marked|dompurify|hljs|highlight\.js|handlebars|axios|fuse\.js|uuid|katex|mermaid)(?:[?#]|$)/i;

// ---- 前端真实扩展显示名映射（缓存 30s，低开销安全读取）----
let friendlyNameCache = { builtAt: 0, map: {} };
const BUILTIN_FRIENDLY_EXT_ALIASES = Object.freeze({
  "Perf-Check": "性能检测",
  "qr-assistant": "QR 助手",
  "JS-Slash-Runner": "酒馆助手",
  "SillyTavern-Character-Expressions": "角色表情",
  "Extension-QuickReplies": "快捷回复",
  "Extension-Regex": "正则替换",
  "Extension-Memory": "摘要记忆",
  "Extension-Vectors": "向量记忆",
  "Extension-TTS": "语音朗读",
  "Extension-SD": "文生图",
});

function buildFriendlyPluginNameMap(force = false) {
  const now = Date.now();
  if (!force && now - friendlyNameCache.builtAt < 30000 && Object.keys(friendlyNameCache.map).length > 0) {
    return friendlyNameCache.map;
  }
  const map = { ...BUILTIN_FRIENDLY_EXT_ALIASES };
  try {
    // 1. 从 ST 扩展设置 DOM 抽取真实展示名称（兼容 inline-drawer-header / data-extension-name）
    if (typeof document !== "undefined" && document.querySelectorAll) {
      const nodes = document.querySelectorAll("[data-extension-name], #extensions_settings .inline-drawer, #extensions_settings2 .inline-drawer, .extension_container");
      for (let i = 0; i < Math.min(nodes.length, 200); i++) {
        const node = nodes[i];
        const key = String(node.getAttribute?.("data-extension-name") || node.id || "").replace(/^third-party\//, "").trim();
        if (!key) continue;
        const headerEl = node.querySelector?.(".inline-drawer-header b, .inline-drawer-header span, .extension_name, h3, h4");
        const title = String(headerEl?.textContent || node.getAttribute?.("title") || "").replace(/\s+/g, " ").trim().slice(0, 48);
        if (title && title.length >= 2 && !/^settings?$/i.test(title)) {
          map[key] = title;
        }
      }
    }
    // 2. 尝试读取全局扩展列表元数据（只读）
    const ctx = globalThis.SillyTavern?.getContext?.();
    const extList = ctx?.extensions || globalThis.extensionNames || null;
    if (Array.isArray(extList)) {
      for (const item of extList) {
        if (typeof item === "string") {
          const clean = item.replace(/^third-party\//, "");
          if (!map[clean]) map[clean] = clean;
        } else if (item && typeof item === "object") {
          const id = String(item.name || item.id || "").replace(/^third-party\//, "").trim();
          const disp = String(item.display_name || item.displayName || item.title || "").trim();
          if (id && disp) map[id] = disp.slice(0, 48);
        }
      }
    }
  } catch { /* 只读安全兜底，绝不影响酒馆 */ }
  friendlyNameCache = { builtAt: now, map };
  return map;
}

function resolveFriendlyPluginName(extDir, rawPath = "") {
  const dir = String(extDir || "").replace(/^third-party\//, "").trim();
  const map = buildFriendlyPluginNameMap(false);
  if (dir && map[dir]) {
    return { name: map[dir], rawKey: dir, resolved: true, note: "" };
  }
  if (rawPath) {
    const m = String(rawPath).match(/\/scripts\/extensions\/(?:third-party\/)?([^/?#]+)/i);
    if (m && m[1]) {
      const k = m[1];
      if (map[k]) return { name: map[k], rawKey: k, resolved: true, note: "" };
      return { name: k, rawKey: k, resolved: false, note: "未在前端找到中文展示名" };
    }
  }
  return { name: dir || String(rawPath || "未知来源"), rawKey: dir, resolved: false, note: "未在前端找到中文展示名" };
}

function attributeGenericLibCaller(stack, rawUrl = "") {
  const urlStr = String(rawUrl || "").trim();
  const libMatch = urlStr.match(/([^/?#]+(?:\.(?:js|mjs))?)(?:[?#]|$)/i);
  const libName = libMatch ? libMatch[1] : (urlStr || "/lib.js");
  const isGeneric = GENERIC_LIB_RE.test(urlStr);
  if (!isGeneric) return null;

  const lines = String(stack || "").split(/\r?\n/);
  let scanned = 0;
  for (const rawLine of lines) {
    const line = rawLine.trim();
    if (!line || line === "Error") continue;
    if (/Perf-Check|eventemitter\.js|\/scripts\/events\.js/i.test(line)) continue;
    if (GENERIC_LIB_RE.test(line)) continue;
    scanned += 1;
    const extMatch = line.match(/\/scripts\/extensions\/(?:third-party\/)?([^/?#)\s:"']+)/i);
    if (extMatch && extMatch[1]) {
      const info = resolveFriendlyPluginName(extMatch[1], line);
      return {
        isGenericLib: true,
        libName,
        callerExtDir: extMatch[1],
        callerDisplayName: info.name,
        displayLabel: `${info.name} 调用通用库 ${libName}`,
        sourceCertainty: "stack_caller",
        note: "调用栈命中来源，不等同因果实锤",
      };
    }
    if (scanned >= 3) break;
  }
  return {
    isGenericLib: true,
    libName,
    callerExtDir: "",
    callerDisplayName: "",
    displayLabel: `通用库 ${libName}（未能从调用栈识别具体调用扩展）`,
    sourceCertainty: "unattributed_lib",
    note: "通用库本身不一定是罪魁祸首，需结合事件时间轴判断",
  };
}

function parseSourceFromStack(stack, skipPatterns = []) {
  const lines = String(stack || "").split(/\r?\n/);
  let proxyFallback = null;
  for (const rawLine of lines) {
    const line = rawLine.trim();
    if (!line || line === "Error") continue;
    if (/Perf-Check|eventemitter\.js|\/scripts\/events\.js/i.test(line)) continue;
    if (skipPatterns.some((re) => re.test(line))) continue;

    const extMatch = line.match(/(\/scripts\/extensions\/(?:third-party\/)?[^)\s:"']+\.(?:js|mjs)):(\d+):(\d+)/);
    if (extMatch) {
      const hit = { url: extMatch[1], line: Number(extMatch[2]), col: Number(extMatch[3]) };
      if (/Freesia-Turbo\/modules\/turbo-suite\.js/i.test(hit.url)) {
        if (!proxyFallback) proxyFallback = hit;
        continue;
      }
      return hit;
    }

    const coreMatch = line.match(/(\/scripts\/[^)\s:"']+\.(?:js|mjs)):(\d+):(\d+)/);
    if (coreMatch) return { url: coreMatch[1], line: Number(coreMatch[2]), col: Number(coreMatch[3]) };

    const srcdocMatch = line.match(/(about:srcdoc|blob:[^)\s]+):(\d+):(\d+)/);
    if (srcdocMatch) {
      if (!proxyFallback) proxyFallback = { url: srcdocMatch[1], line: Number(srcdocMatch[2]), col: Number(srcdocMatch[3]) };
      continue;
    }

    const fallbackExt = line.match(/\/scripts\/extensions\/[^)\s:"']+\.(?:js|mjs)/);
    if (fallbackExt) return { url: fallbackExt[0], line: 0, col: 0 };
  }
  return proxyFallback;
}

function describeElementBrief(node) {
  if (!node || typeof node.tagName !== "string") return "";
  const tag = node.tagName.toLowerCase();
  const id = typeof node.id === "string" && node.id ? `#${node.id.slice(0, 48)}` : "";
  let cls = "";
  try {
    cls = typeof node.className === "string" && node.className.trim()
      ? "." + node.className.trim().split(/\s+/).slice(0, 2).join(".") : "";
  } catch { /* 忽略 */ }
  let text = "";
  try { text = (node.textContent || "").replace(/\s+/g, " ").trim().slice(0, 28); } catch { /* 忽略 */ }
  return `${tag}${id}${cls}${text ? " “" + text + "”" : ""}`;
}

/**
 * 精准描述加载失败的资源元素（标签、id/class、原始 src/href 属性值及最多 2 层父容器）
 */
function describeResourceElement(node) {
  if (!node || typeof node.tagName !== "string") return "";
  const fmtNode = (el) => {
    if (!el || typeof el.tagName !== "string") return "";
    const tag = el.tagName.toLowerCase();
    const id = typeof el.id === "string" && el.id ? `#${el.id.slice(0, 40)}` : "";
    let cls = "";
    try {
      cls = typeof el.className === "string" && el.className.trim()
        ? "." + el.className.trim().split(/\s+/).slice(0, 2).join(".") : "";
    } catch { /* 忽略 */ }
    let extra = "";
    try {
      const mesid = el.getAttribute?.("mesid");
      if (mesid != null && mesid !== "") extra = `[mesid=${mesid}]`;
    } catch { /* 忽略 */ }
    return `${tag}${id}${cls}${extra}`;
  };
  const selfDesc = fmtNode(node);
  let rawAttr = "";
  try {
    if (node.tagName === "LINK") {
      const h = node.getAttribute("href");
      rawAttr = h === null ? "(无href属性)" : `href="${h.slice(0, 60)}"`;
    } else {
      const s = node.getAttribute("src");
      rawAttr = s === null ? "(无src属性)" : `src="${s.slice(0, 60)}"`;
    }
  } catch { /* 忽略 */ }
  let altPart = "";
  try {
    const alt = node.getAttribute?.("alt");
    if (alt) altPart = ` alt="${alt.slice(0, 20)}"`;
  } catch { /* 忽略 */ }
  const parents = [];
  try {
    let p = node.parentElement;
    for (let i = 0; i < 2 && p && p !== document.body && p !== document.documentElement; i++) {
      const d = fmtNode(p);
      if (d) parents.unshift(d);
      p = p.parentElement;
    }
  } catch { /* 忽略 */ }
  const chain = parents.length ? `${parents.join(" > ")} > ${selfDesc}` : selfDesc;
  return `${chain} [${rawAttr}${altPart}]`;
}

/**
 * 穿透 window.fetch 代理包装层，返回真实业务发起者并标注代理中转扩展
 */
function parseFetchSourceFromStack(stack) {
  const lines = String(stack || "").split(/\r?\n/);
  const frames = [];
  for (const rawLine of lines) {
    const line = rawLine.trim();
    if (!line || line === "Error") continue;
    if (/Perf-Check|eventemitter\.js/i.test(line)) continue;
    const extMatch = line.match(/(\/scripts\/extensions\/(?:third-party\/)?[^)\s:"']+\.(?:js|mjs)):(\d+):(\d+)/);
    if (extMatch) {
      const cls = classifyScriptSource(extMatch[1]);
      frames.push({
        url: extMatch[1],
        line: Number(extMatch[2]),
        col: Number(extMatch[3]),
        extDir: cls.extDir || "",
        shortPath: cls.shortPath,
        isExt: true,
        isProxyHint: /fetch|proxy|wrapper|patch|hook|intercept|turbo-suite/i.test(line),
      });
      continue;
    }
    const coreMatch = line.match(/(\/scripts\/[^)\s:"']+\.(?:js|mjs)):(\d+):(\d+)/);
    if (coreMatch) {
      const cls = classifyScriptSource(coreMatch[1]);
      frames.push({
        url: coreMatch[1],
        line: Number(coreMatch[2]),
        col: Number(coreMatch[3]),
        extDir: "",
        shortPath: cls.shortPath,
        isExt: false,
        isProxyHint: false,
      });
    }
  }
  if (!frames.length) return null;
  // 若首个帧来自某扩展且具备 fetch 代理特征（或 window.fetch 非原生实现且下方存在其他扩展/核心调用者），穿透到真实业务调用者
  const first = frames[0];
  let fetchIsWrapped = false;
  try {
    const fnStr = Function.prototype.toString.call(window.fetch);
    fetchIsWrapped = !fnStr.includes("[native code]");
  } catch { /* 忽略 */ }
  if (first.isExt && frames.length > 1 && (first.isProxyHint || fetchIsWrapped)) {
    const realCaller = frames.slice(1).find((f) => !f.isExt || (f.extDir && f.extDir !== first.extDir));
    if (realCaller) {
      return {
        url: realCaller.url,
        line: realCaller.line,
        col: realCaller.col,
        proxiedBy: {
          url: first.url,
          line: first.line,
          extDir: first.extDir,
          shortPath: first.shortPath,
        },
      };
    }
  }
  return { url: first.url, line: first.line, col: first.col, proxiedBy: null };
}

/**
 * 标准 LoAF 条目解析（修正 styleAndLayoutStart / renderStart / invoker）
 */
function parseLoafEntry(entry) {
  const startTime = Math.round(entry.startTime || 0);
  const duration = Math.round(entry.duration || 0);
  const blockingDuration = Math.round(entry.blockingDuration || 0);
  const end = (entry.startTime || 0) + (entry.duration || 0);
  const renderMs = entry.renderStart > 0 ? Math.max(0, Math.round(end - entry.renderStart)) : 0;
  const styleAndLayoutMs = entry.styleAndLayoutStart > 0
    ? Math.max(0, Math.round(end - entry.styleAndLayoutStart))
    : Math.round(entry.styleAndLayoutDuration || 0);

  const scripts = Array.isArray(entry.scripts)
    ? entry.scripts
        .map((s) => {
          const url = String(s.sourceURL || "");
          const cls = classifyScriptSource(url);
          const friendly = cls.extDir ? resolveFriendlyPluginName(cls.extDir, url) : null;
          const isGenericLib = GENERIC_LIB_RE.test(url);
          const invokerStr = String(s.invoker || "").slice(0, 80);
          let displayLabel = friendly?.resolved ? `${friendly.name} (${cls.extDir})` : cls.label;
          let sourceCertainty = cls.extDir ? "extension_url" : (isGenericLib ? "generic_lib" : cls.category);
          if (isGenericLib) {
            const libCaller = attributeGenericLibCaller(invokerStr, url);
            displayLabel = libCaller ? libCaller.displayLabel : `通用库 ${cls.shortPath || url}`;
            sourceCertainty = libCaller ? libCaller.sourceCertainty : "unattributed_lib";
          }
          return {
            url,
            shortPath: cls.shortPath,
            category: cls.category,
            categoryLabel: displayLabel,
            extDir: cls.extDir,
            displayName: friendly?.name || displayLabel,
            sourceCertainty,
            isGenericLib,
            fn: String(s.sourceFunctionName || ""),
            pos: Number(s.sourceCharPosition || 0),
            invoker: invokerStr,
            invokerType: String(s.invokerType || ""),
            duration: Math.round(s.duration || 0),
            forcedLayoutMs: Math.round(s.forcedStyleAndLayoutDuration || 0),
          };
        })
        .filter((s) => !s.url.includes("Perf-Check"))
    : [];

  return {
    at: Date.now(),
    startTime,
    duration,
    blockingDuration,
    renderMs,
    styleAndLayoutMs,
    scripts,
  };
}

function pushRing(arr, item, limit) {
  if (arr.length >= limit) arr.shift();
  arr.push(item);
}

// ============================================================
// 常驻低开销监控底座（L0 基础记录 + L1 浏览器原生探针 + 轻量 L2 事件追踪）
// ============================================================
function createAlwaysOnMonitor() {
  const supportedTypes = typeof PerformanceObserver === "function" && Array.isArray(PerformanceObserver.supportedEntryTypes)
    ? PerformanceObserver.supportedEntryTypes
    : [];

  const capabilities = {
    performanceObserver: typeof PerformanceObserver === "function",
    longTask: supportedTypes.includes("longtask"),
    loaf: supportedTypes.includes("long-animation-frame"),
    eventTiming: supportedTypes.includes("event"),
    layoutShift: supportedTypes.includes("layout-shift"),
    resourceTiming: supportedTypes.includes("resource"),
    navigationTiming: supportedTypes.includes("navigation"),
    memory: Boolean(performance?.memory),
  };

  const sessionId = `daily_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 6)}`;

  function readAutoHistoryRaw() {
    let list = [];
    try {
      const parsed = JSON.parse(localStorage.getItem(DAILY_HISTORY_KEY) || "[]");
      if (Array.isArray(parsed)) {
        list = parsed.filter((x) => x && x.sessionId && (x.uptimeMs >= 3000 || x.anomalyTotal > 0 || (x.totals?.errors || 0) > 0));
      }
    } catch { list = []; }
    // 兼容迁移旧版单条落盘键 perfCheck.dailyLastSession.v1
    try {
      const legacy = JSON.parse(localStorage.getItem(DAILY_SESSION_KEY) || "null");
      if (legacy && legacy.sessionId && !list.some((x) => x.sessionId === legacy.sessionId)) {
        if (legacy.uptimeMs >= 3000 || legacy.anomalyTotal > 0 || (legacy.totals?.errors || 0) > 0) {
          list.unshift(legacy);
          list = list.slice(0, DAILY_HISTORY_LIMIT);
          localStorage.setItem(DAILY_HISTORY_KEY, JSON.stringify(list));
        }
      }
      if (legacy) localStorage.removeItem(DAILY_SESSION_KEY);
    } catch { /* 忽略旧键迁移异常 */ }
    return list.slice(0, DAILY_HISTORY_LIMIT);
  }

  function writeAutoHistoryRaw(list) {
    const trimmed = list.slice(0, DAILY_HISTORY_LIMIT);
    for (let len = trimmed.length; len >= 1; len--) {
      try {
        localStorage.setItem(DAILY_HISTORY_KEY, JSON.stringify(trimmed.slice(0, len)));
        return true;
      } catch { /* 配额紧张时自动淘汰最旧条目重试 */ }
    }
    return false;
  }

  let autoHistory = readAutoHistoryRaw();
  let previousSession = autoHistory.find((x) => x.sessionId !== sessionId) || null;
  let lastPersistAt = 0;

  const state = {
    enabled: false,
    sessionId,
    startedAt: Date.now(),
    startedPerf: performance.now(),
    loafs: [],
    topLoafs: [], // 全程保留 Top 15 最严重卡顿事件，不被环形缓冲挤掉
    longTasks: [],
    interactions: [],
    layoutShifts: [],
    clsTotal: 0,
    errors: [],
    errorGroups: new Map(), // fingerprint -> { kind, source, line, message, categoryLabel, count, firstAt, lastAt, nearbyEvents: Set }
    totals: {
      loafs: 0,
      longTasks: 0,
      interactions: 0,
      layoutShifts: 0,
      errors: 0,
      droppedLoafs: 0,
      droppedLongTasks: 0,
      droppedInteractions: 0,
      droppedErrors: 0,
    },
    visibilityEvents: [],
    snapshots: [],
    eventTimeline: [],
    eventStats: new Map(), // eventName -> { count, totalSyncMs, totalMs, maxSyncMs, maxTotalMs, lastAt }
    scriptStats: new Map(), // key -> { key, category, label, extDir, shortPath, count, totalMs, maxMs, fnSamples: Set }
    unattributedLoafCount: 0,
    unattributedLoafMs: 0,
    resourceStats: new Map(), // shortPath -> { url, shortPath, category, label, count, maxMs, totalMs, failCount }
    selfOverhead: { callbacks: 0, totalMs: 0, maxMs: 0 },
    activeObservers: [],
    observerErrorCount: 0,
    lastObserverError: "",
    lastStoppedAt: 0,
    interactionBreakdown: {
      typing: { count: 0, totalMs: 0, maxSingleMs: 0, lastAt: 0, lastTarget: "" },
      click: { count: 0, totalMs: 0, maxSingleMs: 0, lastAt: 0, lastTarget: "" },
      other: { count: 0, totalMs: 0, maxSingleMs: 0, lastAt: 0, lastTarget: "" },
    },
    streamStats: {
      currentTokens: 0,
      lastTokenAt: 0,
      maxTokenGapMs: 0,
      rafLagSamples: 0,
      rafLagTotalMs: 0,
      rafLagMaxMs: 0,
      rafPending: false,
      lastCompleted: null,
    },
  };

  function resetCurrentStreamStats(saveLast = true) {
    const st = state.streamStats;
    if (saveLast && st.currentTokens > 0) {
      st.lastCompleted = {
        tokens: st.currentTokens,
        maxTokenGapMs: Math.round(st.maxTokenGapMs),
        avgRafLagMs: st.rafLagSamples > 0 ? Math.round(st.rafLagTotalMs / st.rafLagSamples) : 0,
        maxRafLagMs: Math.round(st.rafLagMaxMs),
        endedAt: Date.now(),
      };
    }
    st.currentTokens = 0;
    st.lastTokenAt = 0;
    st.maxTokenGapMs = 0;
    st.rafLagSamples = 0;
    st.rafLagTotalMs = 0;
    st.rafLagMaxMs = 0;
    st.rafPending = false;
  }

  function recordStreamTokenReadOnly() {
    const now = performance.now();
    const st = state.streamStats;
    if (st.lastTokenAt > 0) {
      const gap = now - st.lastTokenAt;
      if (gap > st.maxTokenGapMs && gap < 15000) st.maxTokenGapMs = gap;
    }
    st.lastTokenAt = now;
    st.currentTokens += 1;
    if (!st.rafPending && typeof requestAnimationFrame === "function") {
      st.rafPending = true;
      const t0 = now;
      requestAnimationFrame(() => {
        st.rafPending = false;
        const lag = performance.now() - t0;
        st.rafLagSamples += 1;
        st.rafLagTotalMs += lag;
        if (lag > st.rafLagMaxMs) st.rafLagMaxMs = lag;
      });
    }
  }

  function getInteractionAndStreamSummary() {
    const st = state.streamStats;
    return {
      typing: { ...state.interactionBreakdown.typing, label: "打字输入响应" },
      click: { ...state.interactionBreakdown.click, label: "点击交互响应" },
      other: { ...state.interactionBreakdown.other, label: "其他慢交互" },
      streaming: {
        activeTokens: st.currentTokens,
        maxTokenGapMs: Math.round(st.maxTokenGapMs),
        avgRafLagMs: st.rafLagSamples > 0 ? Math.round(st.rafLagTotalMs / st.rafLagSamples) : 0,
        maxRafLagMs: Math.round(st.rafLagMaxMs),
        lastCompleted: st.lastCompleted ? { ...st.lastCompleted } : null,
        readOnly: true,
      },
    };
  }

  const cleanups = [];
  let eventBusHooked = false;
  let eventBusRestore = null;
  let deepEventCallback = null; // 启动检测或手动 L3 深度模式挂载的逐监听器回调

  function measureSelf(fn) {
    const t0 = performance.now();
    try {
      return fn();
    } catch (err) {
      /* 监控器内部异常完全隔离，同时计入探针健康状态 */
      state.observerErrorCount += 1;
      state.lastObserverError = String(err?.message || err || "observer_callback_error").slice(0, 120);
    } finally {
      const dt = performance.now() - t0;
      state.selfOverhead.callbacks += 1;
      state.selfOverhead.totalMs += dt;
      if (dt > state.selfOverhead.maxMs) state.selfOverhead.maxMs = dt;
    }
  }

  function resolveLoafScriptKey(sc) {
    let key = sc.shortPath;
    let label = sc.categoryLabel;
    if (!key) {
      const itype = String(sc.invokerType || "").toLowerCase();
      const hint = String(sc.invoker || sc.fn || "").trim().slice(0, 40);
      if (itype === "event-listener") {
        key = `内联事件监听:${hint || "匿名"}`;
      } else if (itype === "user-callback") {
        key = `定时器/回调:${hint || "setTimeout/rAF"}`;
      } else if (itype === "resolve-promise" || itype === "reject-promise") {
        key = `异步微任务:${hint || "Promise"}`;
      } else if (itype === "classic-script" || itype === "module-script") {
        key = `内联/角色卡脚本:${hint || "inline"}`;
      } else {
        key = `动态/匿名脚本:${hint || itype || "无文件名"}`;
      }
      label = key;
    }
    return { key, label };
  }

  function recordLoaf(parsed) {
    state.totals.loafs += 1;
    if (state.loafs.length >= 150) state.totals.droppedLoafs += 1;
    pushRing(state.loafs, parsed, 150);

    // 维护全程 Top 15 最严重卡顿（附同期酒馆事件与内存快照）
    const enriched = {
      ...parsed,
      nearbyEvents: findNearbyEvents(parsed.startTime, 600),
      memUsedMB: performance?.memory ? Number((performance.memory.usedJSHeapSize / 1048576).toFixed(0)) : null,
    };
    if (state.topLoafs.length < 15 || enriched.duration > state.topLoafs[state.topLoafs.length - 1].duration) {
      state.topLoafs.push(enriched);
      state.topLoafs.sort((a, b) => b.duration - a.duration);
      if (state.topLoafs.length > 15) state.topLoafs.pop();
    }

    if (!parsed.scripts.length) {
      state.unattributedLoafCount += 1;
      state.unattributedLoafMs += parsed.duration;
      return;
    }
    for (const sc of parsed.scripts) {
      const { key, label } = resolveLoafScriptKey(sc);
      let item = state.scriptStats.get(key);
      if (!item) {
        if (state.scriptStats.size >= 160) continue;
        item = {
          key,
          category: sc.category,
          label,
          extDir: sc.extDir,
          shortPath: sc.shortPath || key,
          count: 0,
          totalMs: 0,
          maxMs: 0,
          forcedLayoutMs: 0,
          fnSamples: new Set(),
        };
        state.scriptStats.set(key, item);
      }
      item.count += 1;
      item.totalMs += sc.duration;
      if (sc.duration > item.maxMs) item.maxMs = sc.duration;
      item.forcedLayoutMs += sc.forcedLayoutMs || 0;
      if (sc.fn && item.fnSamples.size < 4) item.fnSamples.add(sc.fn);
    }
  }

  function recordError(kind, message, source = "", line = 0, elementInfo = "") {
    const cls = classifyScriptSource(source);
    const nowAt = Date.now();
    const perfAt = Math.round(performance.now());
    const cleanMsg = String(message || "未知错误").slice(0, 220);
    const cleanEl = String(elementInfo || "").slice(0, 140);
    const rec = {
      at: nowAt,
      perfAt,
      kind,
      message: cleanMsg,
      source: cls.shortPath,
      category: cls.category,
      categoryLabel: cls.label,
      line: Number(line || 0),
      elementInfo: cleanEl,
    };
    state.totals.errors += 1;
    if (state.errors.length >= 100) state.totals.droppedErrors += 1;
    pushRing(state.errors, rec, 100);

    // 按 (kind + source + line + message + elementInfo) 指纹聚合去重，保留首次/最后发生时间与次数
    const fp = `${kind}|${cls.shortPath}|${rec.line}|${cleanMsg}|${cleanEl}`;
    let grp = state.errorGroups.get(fp);
    if (!grp) {
      if (state.errorGroups.size < 120) {
        grp = {
          kind,
          source: cls.shortPath,
          line: rec.line,
          message: cleanMsg,
          elementInfo: cleanEl,
          category: cls.category,
          categoryLabel: cls.label,
          count: 0,
          firstAt: nowAt,
          lastAt: nowAt,
          nearbyEvents: new Set(),
        };
        state.errorGroups.set(fp, grp);
      }
    }
    if (grp) {
      grp.count += 1;
      grp.lastAt = nowAt;
      findNearbyEvents(perfAt, 800).forEach((ev) => {
        if (grp.nearbyEvents.size < 4) grp.nearbyEvents.add(ev);
      });
    }

    if (STARTUP_ACTIVE && globalThis.__perfCheckStartupErrors.length < 60) {
      globalThis.__perfCheckStartupErrors.push(rec);
    }
  }

  function takeSnapshot() {
    if (document.hidden) return;
    measureSelf(() => {
      const mem = performance?.memory;
      pushRing(state.snapshots, {
        at: Date.now(),
        perfAt: Math.round(performance.now()),
        domCount: document.getElementsByTagName("*").length,
        mesCount: document.querySelectorAll("#chat .mes").length,
        memUsedMB: mem ? Number((mem.usedJSHeapSize / 1048576).toFixed(1)) : null,
        memLimitMB: mem ? Number((mem.jsHeapSizeLimit / 1048576).toFixed(0)) : null,
      }, 60);
    });
  }

  function recordEventDispatch(name, isWait, startPerf, syncMs, totalMs, listenerCount) {
    const stat = state.eventStats.get(name) || {
      name,
      count: 0,
      totalSyncMs: 0,
      totalMs: 0,
      maxSyncMs: 0,
      maxTotalMs: 0,
      lastAt: 0,
    };
    stat.count += 1;
    stat.totalSyncMs += syncMs;
    stat.totalMs += totalMs;
    if (syncMs > stat.maxSyncMs) stat.maxSyncMs = syncMs;
    if (totalMs > stat.maxTotalMs) stat.maxTotalMs = totalMs;
    stat.lastAt = Date.now();
    if (!state.eventStats.has(name) && state.eventStats.size < 120) {
      state.eventStats.set(name, stat);
    }
    pushRing(state.eventTimeline, {
      at: Date.now(),
      startTime: Math.round(startPerf),
      name: isWait ? `${name} (sync)` : name,
      rawName: name,
      listenerCount,
      syncMs: Number(syncMs.toFixed(1)),
      totalMs: Number(totalMs.toFixed(1)),
    }, 80);
  }

  /**
   * 安全挂钩 eventSource：
   * - 不修改 this.events[event] 数组，完全保留 once / removeListener / 原始函数身份
   * - 日常仅统计事件频率、时间线与外层总耗时
   * - 当 deepEventCallback 存在时，按 eventemitter.js 真实语义遍历 slice() 副本逐个测耗时
   */
  async function attachEventBus() {
    if (eventBusHooked) return;
    try {
      const mod = await Promise.race([
        import("/scripts/events.js").catch(() => import("/script.js")),
        new Promise((resolve) => setTimeout(() => resolve(null), 1500)),
      ]);
      const es = mod?.eventSource;
      if (!es || typeof es.emit !== "function") return;
      if (eventBusHooked) return;
      eventBusHooked = true;

      const metaMap = globalThis.__perfCheckListenerMeta;
      const orig = {
        on: es.on,
        once: es.once,
        makeFirst: es.makeFirst,
        makeLast: es.makeLast,
        emit: es.emit,
        emitAndWait: es.emitAndWait,
      };

      const recordMeta = (listener, eventName) => {
        if (typeof listener !== "function") return;
        try {
          if (metaMap.has(listener)) return;
          const hit = parseSourceFromStack(new Error().stack);
          if (hit?.url) {
            metaMap.set(listener, { sourcePath: hit.url, line: hit.line || 0, eventName });
          }
        } catch { /* 忽略 */ }
      };

      const keyTraceEvents = new Set(["chat_id_changed", "chatLoaded", "app_ready", "app_initialized", "character_message_rendered", "message_received"]);
      // 启动检测/深度追踪时记录全部注册栈；平时仅对关键事件在注册瞬间记一次（几十次调用，几乎零开销）
      ["on", "once", "makeFirst", "makeLast"].forEach((methodName) => {
        if (typeof orig[methodName] !== "function") return;
        es[methodName] = function (eventName, listener) {
          if (STARTUP_ACTIVE || deepEventCallback || keyTraceEvents.has(String(eventName || ""))) {
            recordMeta(listener, eventName);
          }
          return orig[methodName].call(this, eventName, listener);
        };
      });

      const makeWrappedEmit = (origFn, isSync) => {
        if (!isSync) {
          return async function (eventName, ...args) {
            const name = String(eventName || "");
            const bucket = Array.isArray(this?.events?.[name]) ? this.events[name] : null;
            const listenerCount = bucket ? bucket.length : 0;
            const start = performance.now();

            // 深度逐监听器模式（不修改原数组，严格复刻 eventemitter.js emit 语义）
            const deepCb = deepEventCallback;
            if (deepCb && bucket) {
              const listeners = bucket.slice();
              let syncSum = 0;
              for (let i = 0; i < listeners.length; i++) {
                const fn = listeners[i];
                if (typeof fn !== "function") continue;
                if (fn.__perfCheckOwn) {
                  try { await fn.apply(this, args); } catch (err) { console.error(err); }
                  continue;
                }
                const lStart = performance.now();
                let syncDone = 0;
                try {
                  const res = fn.apply(this, args);
                  syncDone = performance.now() - lStart;
                  syncSum += syncDone;
                  if (res && typeof res.then === "function") {
                    await res;
                  }
                } catch (err) {
                  if (!syncDone) syncDone = performance.now() - lStart;
                  console.error(err);
                  console.trace("Error in event listener");
                }
                const totalL = performance.now() - lStart;
                try {
                  deepCb({
                    eventName: name,
                    index: i + 1,
                    fn,
                    meta: metaMap.get(fn) || null,
                    syncMs: Number(syncDone.toFixed(1)),
                    totalMs: Number(totalL.toFixed(1)),
                    startTime: Math.round(lStart),
                  });
                } catch { /* 隔离回调异常 */ }
              }
              if (this.autoFireAfterEmit?.has?.(name)) {
                this.autoFireLastArgs?.set?.(name, args);
              }
              const totalMs = performance.now() - start;
              if (state.enabled) recordEventDispatch(name, false, start, syncSum, totalMs, listenerCount);
              return;
            }

            // 日常轻量模式：直接走原函数，仅记录外层计数与总耗时
            try {
              return await origFn.apply(this, arguments);
            } finally {
              if (state.enabled) {
                const totalMs = performance.now() - start;
                recordEventDispatch(name, false, start, totalMs, totalMs, listenerCount);
              }
            }
          };
        }

        // emitAndWait（源码实为同步循环）
        return function (eventName, ...args) {
          const name = String(eventName || "");
          const bucket = Array.isArray(this?.events?.[name]) ? this.events[name] : null;
          const listenerCount = bucket ? bucket.length : 0;
          const start = performance.now();

          const deepCb = deepEventCallback;
          if (deepCb && bucket) {
            const listeners = bucket.slice();
            for (let i = 0; i < listeners.length; i++) {
              const fn = listeners[i];
              if (typeof fn !== "function") continue;
              if (fn.__perfCheckOwn) {
                try { fn.apply(this, args); } catch (err) { console.error(err); }
                continue;
              }
              const lStart = performance.now();
              try {
                fn.apply(this, args);
              } catch (err) {
                console.error(err);
                console.trace("Error in event listener");
              }
              const totalL = performance.now() - lStart;
              try {
                deepCb({
                  eventName: name,
                  index: i + 1,
                  fn,
                  meta: metaMap.get(fn) || null,
                  syncMs: Number(totalL.toFixed(1)),
                  totalMs: Number(totalL.toFixed(1)),
                  startTime: Math.round(lStart),
                });
              } catch { /* 隔离 */ }
            }
            if (this.autoFireAfterEmit?.has?.(name)) {
              this.autoFireLastArgs?.set?.(name, args);
            }
            const totalMs = performance.now() - start;
            if (state.enabled) recordEventDispatch(name, true, start, totalMs, totalMs, listenerCount);
            return;
          }

          try {
            return origFn.apply(this, arguments);
          } finally {
            if (state.enabled) {
              const totalMs = performance.now() - start;
              recordEventDispatch(name, true, start, totalMs, totalMs, listenerCount);
            }
          }
        };
      };

      es.emit = makeWrappedEmit(orig.emit, false);
      if (typeof orig.emitAndWait === "function") {
        es.emitAndWait = makeWrappedEmit(orig.emitAndWait, true);
      }

      eventBusRestore = () => {
        Object.entries(orig).forEach(([k, fn]) => {
          if (typeof fn === "function") es[k] = fn;
        });
        eventBusHooked = false;
        eventBusRestore = null;
      };
    } catch { /* 忽略无法连接 eventSource */ }
  }

  function getHealth() {
    const activeCount = state.activeObservers.length;
    return {
      probeInstalled: true,
      dailyEnabled: Boolean(state.enabled),
      activeObserverCount: activeCount,
      activeObservers: state.activeObservers.slice(),
      observerErrorCount: state.observerErrorCount,
      lastError: state.lastObserverError,
      probeHealthy: Boolean(state.enabled && activeCount > 0 && state.observerErrorCount === 0),
      startedAt: state.startedAt,
      lastStoppedAt: state.lastStoppedAt,
      stoppedAtMs: state.enabled ? 0 : state.lastStoppedAt,
      uptimeMs: state.enabled ? Math.max(0, Math.round(performance.now() - state.startedPerf)) : 0,
    };
  }

  function emitMonitorHealthChanged() {
    try {
      window.dispatchEvent(new CustomEvent("perf-check:monitor-changed", {
        detail: { enabled: Boolean(state.enabled), probeHealth: getHealth() },
      }));
    } catch { /* 忽略派发异常 */ }
  }

  function start() {
    if (state.enabled) return;
    state.enabled = true;
    state.startedAt = Date.now();
    state.startedPerf = performance.now();
    state.activeObservers = [];
    state.observerErrorCount = 0;
    state.lastObserverError = "";

    // 1. LongTask
    if (capabilities.longTask) {
      try {
        const obs = new PerformanceObserver((list) => measureSelf(() => {
          if (document.hidden) return;
          for (const entry of list.getEntries()) {
            let attr = "";
            try {
              const a0 = entry.attribution?.[0];
              if (a0) attr = a0.containerId || a0.containerName || (a0.name && a0.name !== "unknown" ? a0.name : "");
            } catch { /* 忽略 */ }
            state.totals.longTasks += 1;
            if (state.longTasks.length >= 200) state.totals.droppedLongTasks += 1;
            pushRing(state.longTasks, {
              at: Date.now(),
              startTime: Math.round(entry.startTime),
              duration: Math.round(entry.duration),
              attribution: attr,
            }, 200);
          }
        }));
        obs.observe({ type: "longtask", buffered: true });
        state.activeObservers.push("longtask");
        cleanups.push(() => obs.disconnect());
      } catch (err) {
        state.observerErrorCount += 1;
        state.lastObserverError = String(err?.message || err || "longtask_observe_failed").slice(0, 120);
      }
    }

    // 2. LoAF (Long Animation Frames)
    if (capabilities.loaf) {
      try {
        const obs = new PerformanceObserver((list) => measureSelf(() => {
          if (document.hidden) return;
          for (const entry of list.getEntries()) {
            recordLoaf(parseLoafEntry(entry));
          }
        }));
        obs.observe({ type: "long-animation-frame", buffered: true });
        state.activeObservers.push("long-animation-frame");
        cleanups.push(() => obs.disconnect());
      } catch (err) {
        state.observerErrorCount += 1;
        state.lastObserverError = String(err?.message || err || "loaf_observe_failed").slice(0, 120);
      }
    }

    // 3. Event Timing（点击/输入/按键等交互延迟 >= 40ms）
    if (capabilities.eventTiming) {
      try {
        const obs = new PerformanceObserver((list) => measureSelf(() => {
          if (document.hidden) return;
          for (const entry of list.getEntries()) {
            if ((entry.duration || 0) < 40) continue;
            const processingMs = entry.processingEnd && entry.processingStart
              ? Math.max(0, Math.round(entry.processingEnd - entry.processingStart))
              : 0;
            const inputDelayMs = entry.processingStart && entry.startTime
              ? Math.max(0, Math.round(entry.processingStart - entry.startTime))
              : 0;
            const renderWaitMs = Math.max(0, Math.round((entry.duration || 0) - inputDelayMs - processingMs));
            const evName = String(entry.name || "event");
            const durVal = Math.round(entry.duration || 0);
            const targetBrief = describeElementBrief(entry.target);
            const bucketKey = /^(keydown|keyup|keypress|input|beforeinput|compositionend)$/i.test(evName)
              ? "typing"
              : (/^(click|pointerdown|pointerup|mousedown|mouseup|touchstart|touchend)$/i.test(evName) ? "click" : "other");
            const b = state.interactionBreakdown[bucketKey];
            b.count += 1;
            b.totalMs += durVal;
            if (durVal > b.maxSingleMs) b.maxSingleMs = durVal;
            b.lastAt = Date.now();
            b.lastTarget = targetBrief;

            state.totals.interactions += 1;
            if (state.interactions.length >= 150) state.totals.droppedInteractions += 1;
            pushRing(state.interactions, {
              at: Date.now(),
              startTime: Math.round(entry.startTime || 0),
              name: evName,
              plainName: translateTermToPlain(evName),
              bucket: bucketKey,
              duration: durVal,
              inputDelayMs,
              processingMs,
              renderWaitMs,
              target: targetBrief,
            }, 150);
          }
        }));
        obs.observe({ type: "event", buffered: true, durationThreshold: 40 });
        state.activeObservers.push("event");
        cleanups.push(() => obs.disconnect());
      } catch (err) {
        state.observerErrorCount += 1;
        state.lastObserverError = String(err?.message || err || "event_observe_failed").slice(0, 120);
      }
    }

    // 4. Layout Shift（非用户主动输入导致的布局抖动）
    if (capabilities.layoutShift) {
      try {
        const obs = new PerformanceObserver((list) => measureSelf(() => {
          if (document.hidden) return;
          for (const entry of list.getEntries()) {
            if (entry.hadRecentInput) continue;
            const val = Number(entry.value || 0);
            state.clsTotal += val;
            if (val >= 0.01) {
              state.totals.layoutShifts += 1;
              const sources = Array.isArray(entry.sources)
                ? entry.sources.slice(0, 2).map((s) => describeElementBrief(s?.node)).filter(Boolean)
                : [];
              pushRing(state.layoutShifts, {
                at: Date.now(),
                startTime: Math.round(entry.startTime || 0),
                value: Number(val.toFixed(4)),
                sources,
              }, 80);
            }
          }
        }));
        obs.observe({ type: "layout-shift", buffered: true });
        state.activeObservers.push("layout-shift");
        cleanups.push(() => obs.disconnect());
      } catch (err) {
        state.observerErrorCount += 1;
        state.lastObserverError = String(err?.message || err || "layout_shift_observe_failed").slice(0, 120);
      }
    }

    // 5. Resource Timing（高频重复请求 & 慢请求）
    if (capabilities.resourceTiming) {
      try {
        const obs = new PerformanceObserver((list) => measureSelf(() => {
          for (const entry of list.getEntries()) {
            const rawUrl = String(entry.name || "");
            if (!rawUrl || rawUrl.includes("Perf-Check")) continue;
            let cleanUrl = rawUrl;
            try {
              const u = new URL(rawUrl, location.origin);
              cleanUrl = u.origin === location.origin ? u.pathname : `${u.origin}${u.pathname}`;
            } catch { /* 保留 */ }
            const cls = classifyScriptSource(rawUrl);
            const dur = Math.round(entry.duration || 0);
            const key = cleanUrl;
            let rec = state.resourceStats.get(key);
            if (!rec) {
              if (state.resourceStats.size >= 250) continue;
              rec = {
                url: cleanUrl,
                category: cls.category,
                label: cls.label,
                initiatorType: entry.initiatorType || "",
                count: 0,
                maxMs: 0,
                totalMs: 0,
                statusErrorCount: 0,
              };
              state.resourceStats.set(key, rec);
            }
            rec.count += 1;
            rec.totalMs += dur;
            if (dur > rec.maxMs) rec.maxMs = dur;
            if (typeof entry.responseStatus === "number" && entry.responseStatus >= 400) {
              rec.statusErrorCount += 1;
            }
          }
        }));
        obs.observe({ type: "resource", buffered: true });
        state.activeObservers.push("resource");
        cleanups.push(() => obs.disconnect());
      } catch (err) {
        state.observerErrorCount += 1;
        state.lastObserverError = String(err?.message || err || "resource_observe_failed").slice(0, 120);
      }
    }

    // 6. L0 全局错误 / 未捕获 Promise / 资源加载失败
    const onWinError = (ev) => measureSelf(() => {
      const target = ev.target;
      if (target && target !== window && (target.tagName === "SCRIPT" || target.tagName === "LINK" || target.tagName === "IMG")) {
        const src = target.src || target.href || "";
        const elDesc = describeResourceElement(target);
        recordError("resource-error", `${target.tagName} 加载失败: ${src.slice(0, 120)}`, src, 0, elDesc);
        return;
      }
      if (ev.message || ev.error) {
        recordError("js-error", ev.message || ev.error?.message || "Script error", ev.filename || "", ev.lineno || 0);
      }
    });
    const onUnhandled = (ev) => measureSelf(() => {
      const reason = ev.reason;
      const msg = reason?.message || String(reason || "Unhandled Promise Rejection");
      const hit = parseSourceFromStack(reason?.stack || "");
      recordError("unhandledrejection", msg, hit?.url || "", hit?.line || 0);
    });
    const onVis = () => measureSelf(() => {
      pushRing(state.visibilityEvents, {
        at: Date.now(),
        perfAt: Math.round(performance.now()),
        state: document.visibilityState,
      }, 60);
      if (document.hidden && readMonitorConfig().autoSave) {
        persistSession(true);
      }
    });
    const onPageHide = () => {
      if (readMonitorConfig().autoSave) persistSession(true);
    };

    window.addEventListener("error", onWinError, true);
    window.addEventListener("unhandledrejection", onUnhandled);
    document.addEventListener("visibilitychange", onVis);
    window.addEventListener("pagehide", onPageHide);
    cleanups.push(() => {
      window.removeEventListener("error", onWinError, true);
      window.removeEventListener("unhandledrejection", onUnhandled);
      document.removeEventListener("visibilitychange", onVis);
      window.removeEventListener("pagehide", onPageHide);
    });

    // 7. 低频内存与 DOM 趋势快照（每 30 秒）+ 每 60 秒自动落盘兜底（防强杀进程丢失）
    const snapTimer = window.setInterval(takeSnapshot, 30000);
    const persistTimer = window.setInterval(() => {
      if (readMonitorConfig().autoSave) persistSession(false);
    }, 60000);
    window.setTimeout(takeSnapshot, 4000);
    cleanups.push(() => {
      window.clearInterval(snapTimer);
      window.clearInterval(persistTimer);
    });

    // 8. 轻量 L2 酒馆事件总线追踪 + 纯只读流式出字延迟观测（绝不修改 ST StreamingProcessor）
    void attachEventBus();
    void (async () => {
      try {
        const mod = await import("/script.js");
        const es = mod?.eventSource;
        const et = mod?.event_types;
        if (!es || typeof es.on !== "function") return;
        const onToken = () => measureSelf(() => recordStreamTokenReadOnly());
        const onChatSwitch = () => measureSelf(() => resetCurrentStreamStats(true));
        const tokEvt = et?.STREAM_TOKEN_RECEIVED || "STREAM_TOKEN_RECEIVED";
        const chatEvt = et?.CHAT_CHANGED || "chat_id_changed";
        es.on(tokEvt, onToken);
        es.on(chatEvt, onChatSwitch);
        cleanups.push(() => {
          try { es.removeListener?.(tokEvt, onToken); } catch {}
          try { es.removeListener?.(chatEvt, onChatSwitch); } catch {}
        });
      } catch { /* 非酒馆环境或旧版事件总线忽略 */ }
    })();
    emitMonitorHealthChanged();
  }

  function stop() {
    if (!state.enabled) return;
    state.enabled = false;
    state.activeObservers = [];
    state.lastStoppedAt = Date.now();
    while (cleanups.length) {
      const fn = cleanups.pop();
      try { fn(); } catch { /* 忽略 */ }
    }
    if (!deepEventCallback && !STARTUP_ACTIVE && typeof eventBusRestore === "function") {
      try { eventBusRestore(); } catch { /* 忽略 */ }
    }
    emitMonitorHealthChanged();
  }

  function clear() {
    state.startedAt = Date.now();
    state.startedPerf = performance.now();
    state.loafs = [];
    state.topLoafs = [];
    state.longTasks = [];
    state.interactions = [];
    state.layoutShifts = [];
    state.clsTotal = 0;
    state.errors = [];
    state.errorGroups.clear();
    state.totals = {
      loafs: 0, longTasks: 0, interactions: 0, layoutShifts: 0, errors: 0,
      droppedLoafs: 0, droppedLongTasks: 0, droppedInteractions: 0, droppedErrors: 0,
    };
    state.visibilityEvents = [];
    state.snapshots = [];
    state.eventTimeline = [];
    state.eventStats.clear();
    state.scriptStats.clear();
    state.unattributedLoafCount = 0;
    state.unattributedLoafMs = 0;
    state.resourceStats.clear();
    state.selfOverhead = { callbacks: 0, totalMs: 0, maxMs: 0 };
    takeSnapshot();
  }

  function findNearbyEvents(perfStartMs, windowMs = 600) {
    return state.eventTimeline
      .filter((e) => Math.abs(e.startTime - perfStartMs) <= windowMs)
      .slice(-3)
      .map((e) => `${e.rawName}(${e.totalMs}ms)`);
  }

  function getWindowSummary(fromPerfMs, toPerfMs) {
    const lo = Number(fromPerfMs || 0);
    const hi = Number(toPerfMs || performance.now());
    const loafs = state.loafs.filter((x) => x.startTime >= lo - 50 && x.startTime <= hi + 50);
    const longTasks = state.longTasks.filter((x) => x.startTime >= lo - 50 && x.startTime <= hi + 50);
    const interactions = state.interactions.filter((x) => x.startTime >= lo - 50 && x.startTime <= hi + 50);
    const layoutShifts = state.layoutShifts.filter((x) => x.startTime >= lo - 50 && x.startTime <= hi + 50);
    const errors = state.errors.filter((x) => x.perfAt >= lo - 50 && x.perfAt <= hi + 50);
    const events = state.eventTimeline.filter((x) => x.startTime >= lo - 50 && x.startTime <= hi + 50);
    return { loafs, longTasks, interactions, layoutShifts, errors, events };
  }

  /**
   * P0-4：基于现有环形缓冲按需计算最近 N 毫秒窗口统计（零新增定时器/监听器）
   * 严格区分窗口离散累计（cumulativeMs）与单次最长（maxSingleMs），绝不将累计等同连续卡顿。
   */
  function computeRecentWindowStats(windowMs = 60000) {
    const winMs = Math.max(1000, Number(windowMs) || 60000);
    const now = Date.now();
    const cutoff = now - winMs;
    const uptimeMs = Math.max(0, Math.round(performance.now() - state.startedPerf));

    const oldestLoafAt = state.loafs.length ? (Number(state.loafs[0].at) || now) : now;
    const oldestLtAt = state.longTasks.length ? (Number(state.longTasks[0].at) || now) : now;
    const loafBufferOverflowedInWindow = state.totals.droppedLoafs > 0 && oldestLoafAt > cutoff;
    const ltBufferOverflowedInWindow = state.totals.droppedLongTasks > 0 && oldestLtAt > cutoff;
    const truncated = loafBufferOverflowedInWindow || ltBufferOverflowedInWindow;

    const effectiveStart = Math.max(
      Number(state.startedAt) || cutoff,
      cutoff,
      loafBufferOverflowedInWindow ? oldestLoafAt : cutoff,
      ltBufferOverflowedInWindow ? oldestLtAt : cutoff,
    );
    const coveredMs = Math.max(0, Math.min(winMs, now - effectiveStart));
    const windowComplete = !truncated && uptimeMs >= winMs;

    const recentLoafs = state.loafs.filter((x) => (Number(x.at) || 0) >= cutoff);
    const recentLongTasks = state.longTasks.filter((x) => (Number(x.at) || 0) >= cutoff);

    let totalLoafMs = 0;
    let maxSingleLoafMs = 0;
    let blockingTotalMs = 0;
    let maxSingleBlockingMs = 0;
    let unattributedCount = 0;
    let unattributedMs = 0;
    let unattributedMaxMs = 0;
    const statsMap = new Map();

    for (const lf of recentLoafs) {
      const dur = Number(lf.duration) || 0;
      const blk = Number(lf.blockingDuration) || 0;
      totalLoafMs += dur;
      if (dur > maxSingleLoafMs) maxSingleLoafMs = dur;
      blockingTotalMs += blk;
      if (blk > maxSingleBlockingMs) maxSingleBlockingMs = blk;

      const scripts = Array.isArray(lf.scripts) ? lf.scripts : [];
      if (!scripts.length) {
        unattributedCount += 1;
        unattributedMs += dur;
        if (dur > unattributedMaxMs) unattributedMaxMs = dur;
        continue;
      }
      for (const sc of scripts) {
        const { key, label } = resolveLoafScriptKey(sc);
        const scDur = Number(sc.duration) || 0;
        let cur = statsMap.get(key);
        if (!cur) {
          cur = {
            key,
            label,
            shortPath: sc.shortPath || key,
            category: sc.category || "unknown",
            count: 0,
            totalMs: 0,
            maxMs: 0,
            forcedLayoutMs: 0,
          };
          statsMap.set(key, cur);
        }
        cur.count += 1;
        cur.totalMs += scDur;
        if (scDur > cur.maxMs) cur.maxMs = scDur;
        cur.forcedLayoutMs += Number(sc.forcedLayoutMs) || 0;
      }
    }

    const scriptRank60s = [...statsMap.values()]
      .map((s) => ({
        ...s,
        totalMs: Number(s.totalMs.toFixed(1)),
        cumulativeMs: Number(s.totalMs.toFixed(1)),
        maxMs: Number(s.maxMs.toFixed(1)),
        maxSingleMs: Number(s.maxMs.toFixed(1)),
        avgMs: s.count ? Number((s.totalMs / s.count).toFixed(1)) : 0,
        scope: "recent_60s",
      }))
      .sort((a, b) => (b.maxSingleMs - a.maxSingleMs) || (b.cumulativeMs - a.cumulativeMs));

    let longTaskTotalMs = 0;
    let longTaskMaxSingleMs = 0;
    for (const lt of recentLongTasks) {
      const d = Number(lt.duration) || 0;
      longTaskTotalMs += d;
      if (d > longTaskMaxSingleMs) longTaskMaxSingleMs = d;
    }

    return {
      windowMs: winMs,
      coveredMs,
      windowComplete,
      truncated,
      loafCount: recentLoafs.length,
      totalLoafMs: Number(totalLoafMs.toFixed(1)),
      maxSingleLoafMs: Number(maxSingleLoafMs.toFixed(1)),
      blockingTotalMs: Number(blockingTotalMs.toFixed(1)),
      maxSingleBlockingMs: Number(maxSingleBlockingMs.toFixed(1)),
      longTaskCount: recentLongTasks.length,
      longTaskTotalMs: Number(longTaskTotalMs.toFixed(1)),
      longTaskMaxSingleMs: Number(longTaskMaxSingleMs.toFixed(1)),
      unattributedCount,
      unattributedMs: Number(unattributedMs.toFixed(1)),
      unattributedMaxMs: Number(unattributedMaxMs.toFixed(1)),
      scriptRank60s,
      semanticsNote: "60秒窗口统计与会话累计分开计算；cumulativeMs 为多次离散执行累计，不等于用户连续卡顿时长，单次体感卡顿以 maxSingleMs 为准",
    };
  }

  // ---- C03：酒馆本体高频必遇的图片与媒体加载/解码负担分析（零保留图片内容，纯内存统计）----
  function collectImageAndMediaBurden() {
    let imgCount = 0;
    let decodedMemBytes = 0;
    let oversizedCount = 0;
    let downscaleWasteCount = 0;
    let bgImgCount = 0;
    const wasteList = [];
    const sanitizeImgUrl = (u) => {
      try {
        const s = String(u || "");
        if (/^data:/i.test(s)) return "data:image/(内联base64)";
        const parsed = new URL(s, typeof location !== "undefined" ? location.href : "http://127.0.0.1:8000");
        return parsed.pathname.slice(0, 72);
      } catch {
        return String(u || "").split("?")[0].slice(0, 72);
      }
    };
    try {
      const imgs = (typeof document !== "undefined" && document.querySelectorAll) ? document.querySelectorAll("img") : [];
      imgCount = imgs.length;
      for (let i = 0; i < imgs.length; i++) {
        const im = imgs[i];
        const nw = Number(im.naturalWidth || 0);
        const nh = Number(im.naturalHeight || 0);
        const cw = Number(im.clientWidth || 0);
        const ch = Number(im.clientHeight || 0);
        if (nw > 0 && nh > 0) {
          decodedMemBytes += nw * nh * 4;
          if (nw * nh >= 2250000) oversizedCount += 1;
          if (nw >= 1000 && cw > 0 && nw / cw >= 2) {
            downscaleWasteCount += 1;
            if (wasteList.length < 20) {
              wasteList.push({
                path: sanitizeImgUrl(im.currentSrc || im.src),
                natural: `${nw}x${nh}`,
                display: `${Math.round(cw)}x${Math.round(ch || 0)}`,
                ratio: Number((nw / cw).toFixed(1)),
                estMb: Number(((nw * nh * 4) / 1048576).toFixed(1)),
              });
            }
          }
        }
      }
      wasteList.sort((a, b) => b.estMb - a.estMb);
      if (typeof document !== "undefined" && typeof getComputedStyle === "function") {
        const els = document.querySelectorAll("#chat .mes, body, #bg1, .character_select, .avatar");
        const limit = Math.min(els.length, 240);
        for (let i = 0; i < limit; i++) {
          const cs = getComputedStyle(els[i]);
          if (cs && cs.backgroundImage && cs.backgroundImage !== "none" && cs.backgroundImage.includes("url(")) {
            bgImgCount += 1;
          }
        }
      }
    } catch { /* 安全兜底 */ }

    let resImgCount = 0;
    let resTotalMs = 0;
    let resMaxMs = 0;
    let resDupCount = 0;
    try {
      const entries = (typeof performance !== "undefined" && performance.getEntriesByType)
        ? (performance.getEntriesByType("resource") || [])
        : [];
      const seen = new Map();
      for (let i = 0; i < entries.length; i++) {
        const r = entries[i];
        const name = String(r.name || "");
        const isImg = r.initiatorType === "img" || /\.(?:png|jpe?g|webp|gif|avif|bmp)(?:[?#]|$)/i.test(name);
        if (!isImg) continue;
        resImgCount += 1;
        const d = Math.max(0, Number(r.duration || 0));
        resTotalMs += d;
        if (d > resMaxMs) resMaxMs = d;
        const key = sanitizeImgUrl(name);
        seen.set(key, (seen.get(key) || 0) + 1);
      }
      for (const c of seen.values()) if (c >= 2) resDupCount += 1;
    } catch {}

    const decodedMemMb = Number((decodedMemBytes / 1048576).toFixed(1));
    const frequentRisk = (decodedMemMb >= 60 || downscaleWasteCount >= 2 || oversizedCount >= 2 || resMaxMs >= 600)
      ? "high"
      : ((decodedMemMb >= 25 || downscaleWasteCount >= 1 || imgCount >= 15) ? "medium" : "low");
    return {
      imgCount,
      decodedMemMb,
      oversizedCount,
      downscaleWasteCount,
      bgImgCount,
      topWaste: wasteList.slice(0, 5),
      resourceImgCount: resImgCount,
      resourceTotalMs: Math.round(resTotalMs),
      resourceMaxMs: Math.round(resMaxMs),
      resourceDupUrls: resDupCount,
      frequentRisk,
      categoryLabel: "酒馆本体高频必遇的日常加载负担（非代码缺陷，但每次打开/滑屏都会遇到）",
    };
  }

  // ---- C08：8 维实测设备承载画像 ----
  function buildDeviceCapabilityProfile(androidRuntime = null, idleRafAvgMs = -1) {
    const cores = Number((typeof navigator !== "undefined" && navigator.hardwareConcurrency) || 0);
    const devMemGb = Number((typeof navigator !== "undefined" && navigator.deviceMemory) || 0);
    const dpr = Number((typeof window !== "undefined" && window.devicePixelRatio) || 1);
    const ua = String((typeof navigator !== "undefined" && navigator.userAgent) || "");
    const chromeM = ua.match(/Chrome\/(\d+)/i);
    const webViewVer = chromeM ? `Chromium ${chromeM[1]}` : "未知内核";
    const pssMb = Number(androidRuntime?.appPss?.totalPssMb ?? -1);
    const availMb = Number(androidRuntime?.systemMemory?.availMemMb ?? androidRuntime?.systemMem?.availMb ?? -1);
    const thermalLabel = String(androidRuntime?.thermal?.label || "未知");
    const idleMs = Number(idleRafAvgMs);

    let tier = "主流标准";
    if (
      (availMb > 0 && availMb < 650) ||
      (devMemGb > 0 && devMemGb <= 4) ||
      (cores > 0 && cores <= 4) ||
      (idleMs > 30) ||
      (thermalLabel && thermalLabel !== "正常" && thermalLabel !== "未知")
    ) {
      tier = "旧机轻载";
    } else if (
      (availMb >= 2500 || devMemGb >= 8) &&
      (cores >= 8 || cores === 0) &&
      (idleMs <= 0 || idleMs <= 20) &&
      (thermalLabel === "正常" || thermalLabel === "未知")
    ) {
      tier = "充裕";
    }
    return {
      cores: cores || null,
      deviceMemoryGb: devMemGb || null,
      appPssMb: pssMb >= 0 ? pssMb : null,
      systemAvailMb: availMb >= 0 ? availMb : null,
      thermalLabel,
      dpr: Number(dpr.toFixed(2)),
      webViewVer,
      idleRafAvgMs: idleMs > 0 ? Number(idleMs.toFixed(1)) : null,
      tier,
    };
  }

  function getSummary() {
    const scriptRank = [...state.scriptStats.values()]
      .map((s) => ({
        ...s,
        fnSamples: [...s.fnSamples],
        totalMs: Number(s.totalMs.toFixed(1)),
        cumulativeMs: Number(s.totalMs.toFixed(1)),
        maxMs: Number(s.maxMs.toFixed(1)),
        maxSingleMs: Number(s.maxMs.toFixed(1)),
        avgMs: s.count ? Number((s.totalMs / s.count).toFixed(1)) : 0,
        scope: "session_cumulative",
      }))
      .sort((a, b) => b.totalMs - a.totalMs);

    const eventRank = [...state.eventStats.values()]
      .map((e) => ({
        ...e,
        avgMs: e.count ? Number((e.totalMs / e.count).toFixed(1)) : 0,
        maxTotalMs: Number(e.maxTotalMs.toFixed(1)),
      }))
      .sort((a, b) => b.count - a.count);

    const slowEventRank = [...eventRank].sort((a, b) => b.maxTotalMs - a.maxTotalMs);

    const repeatResources = [...state.resourceStats.values()]
      .filter((r) => r.count >= 3 || r.maxMs >= 800 || r.statusErrorCount > 0)
      .sort((a, b) => (b.statusErrorCount - a.statusErrorCount) || (b.count - a.count) || (b.maxMs - a.maxMs));

    const errorGroupRank = [...state.errorGroups.values()]
      .map((g) => ({ ...g, nearbyEvents: [...g.nearbyEvents] }))
      .sort((a, b) => b.count - a.count);

    const anomalyTotal = state.totals.loafs + state.totals.longTasks + state.totals.interactions;

    return {
      enabled: state.enabled,
      autoSave: readMonitorConfig().autoSave,
      sessionId: state.sessionId,
      startedAt: state.startedAt,
      endedAt: Date.now(),
      uptimeMs: Math.max(0, Math.round(performance.now() - state.startedPerf)),
      hasPreviousSession: Boolean(previousSession),
      capabilities,
      anomalyTotal,
      totals: { ...state.totals },
      loafs: state.loafs.slice(),
      topLoafs: state.topLoafs.slice(),
      longTasks: state.longTasks.slice(),
      interactions: state.interactions.slice(),
      layoutShifts: state.layoutShifts.slice(),
      clsTotal: Number(state.clsTotal.toFixed(4)),
      errors: state.errors.slice(),
      errorGroupRank,
      visibilityEvents: state.visibilityEvents.slice(),
      snapshots: state.snapshots.slice(),
      eventTimeline: state.eventTimeline.slice(),
      scriptRank,
      eventRank,
      slowEventRank,
      repeatResources,
      unattributedLoafCount: state.unattributedLoafCount,
      unattributedLoafMs: state.unattributedLoafMs,
      recent60s: computeRecentWindowStats(60000),
      selfOverhead: {
        callbacks: state.selfOverhead.callbacks,
        totalMs: Number(state.selfOverhead.totalMs.toFixed(1)),
        maxMs: Number(state.selfOverhead.maxMs.toFixed(1)),
      },
    };
  }

  /**
   * 将当前日常会话的紧凑摘要同步写入 10 条历史队列，防止手机强杀进程导致数据丢失
   */
  function persistSession(force = false) {
    if (!state.enabled) return false;
    const now = Date.now();
    if (!force && now - lastPersistAt < 15000) return false;
    const uptimeMs = Math.max(0, Math.round(performance.now() - state.startedPerf));
    if (!force && uptimeMs < 3000 && state.totals.loafs === 0 && state.totals.errors === 0) return false;
    try {
      const full = getSummary();
      const compact = {
        savedAt: now,
        sessionId: full.sessionId,
        startedAt: full.startedAt,
        endedAt: full.endedAt,
        uptimeMs: full.uptimeMs,
        capabilities: full.capabilities,
        anomalyTotal: full.anomalyTotal,
        totals: full.totals,
        clsTotal: full.clsTotal,
        topLoafs: full.topLoafs.slice(0, 10).map((lf) => ({ ...lf, scripts: (lf.scripts || []).slice(0, 2) })),
        interactions: full.interactions.slice(-15),
        errorGroupRank: full.errorGroupRank.slice(0, 15),
        snapshots: full.snapshots.slice(-15),
        scriptRank: full.scriptRank.slice(0, 25),
        eventRank: full.eventRank.slice(0, 15),
        slowEventRank: full.slowEventRank.slice(0, 10),
        repeatResources: full.repeatResources.slice(0, 12),
        unattributedLoafCount: full.unattributedLoafCount,
        unattributedLoafMs: full.unattributedLoafMs,
        selfOverhead: full.selfOverhead,
      };
      const curList = readAutoHistoryRaw().filter((x) => x.sessionId !== compact.sessionId);
      curList.unshift(compact);
      if (writeAutoHistoryRaw(curList)) {
        autoHistory = curList.slice(0, DAILY_HISTORY_LIMIT);
        previousSession = autoHistory.find((x) => x.sessionId !== sessionId) || null;
        lastPersistAt = now;
        window.dispatchEvent(new CustomEvent("perf-check:auto-history-changed"));
        return true;
      }
    } catch { /* 存储配额满时静默忽略 */ }
    return false;
  }

  return {
    capabilities,
    classifyScriptSource,
    resolveFriendlyPluginName,
    getFriendlyNameMap: () => ({ ...buildFriendlyPluginNameMap(false) }),
    translateTermToPlain,
    attributeGenericLibCaller,
    getInteractionAndStreamSummary,
    collectImageAndMediaBurden,
    buildDeviceCapabilityProfile,
    parseLoafEntry,
    parseSourceFromStack,
    parseFetchSourceFromStack,
    describeElementBrief,
    describeResourceElement,
    start,
    stop,
    clear,
    isEnabled: () => state.enabled,
    getHealth,
    setEnabled(flag) {
      writeMonitorConfig({ enabled: Boolean(flag) });
      if (flag) start();
      else stop();
      emitMonitorHealthChanged();
    },
    isAutoSaveEnabled: () => readMonitorConfig().autoSave,
    setAutoSaveEnabled(flag) {
      writeMonitorConfig({ autoSave: Boolean(flag) });
      if (flag && state.enabled) persistSession(true);
      window.dispatchEvent(new CustomEvent("perf-check:monitor-changed", { detail: { autoSave: Boolean(flag) } }));
    },
    getPreviousSession: () => previousSession,
    getAutoHistory: () => {
      autoHistory = readAutoHistoryRaw();
      previousSession = autoHistory.find((x) => x.sessionId !== sessionId) || null;
      return autoHistory.slice();
    },
    deleteAutoHistory(targetSessionId) {
      const next = readAutoHistoryRaw().filter((x) => x.sessionId !== targetSessionId);
      try { localStorage.setItem(DAILY_HISTORY_KEY, JSON.stringify(next)); } catch { /* 忽略 */ }
      autoHistory = next;
      previousSession = autoHistory.find((x) => x.sessionId !== sessionId) || null;
      window.dispatchEvent(new CustomEvent("perf-check:auto-history-changed"));
      window.dispatchEvent(new CustomEvent("perf-check:monitor-changed", { detail: { hasPreviousSession: Boolean(previousSession) } }));
    },
    clearPreviousSession() {
      autoHistory = [];
      previousSession = null;
      try {
        localStorage.removeItem(DAILY_HISTORY_KEY);
        localStorage.removeItem(DAILY_SESSION_KEY);
      } catch { /* 忽略 */ }
      window.dispatchEvent(new CustomEvent("perf-check:auto-history-changed"));
      window.dispatchEvent(new CustomEvent("perf-check:monitor-changed", { detail: { hasPreviousSession: false } }));
    },
    persistNow: () => persistSession(true),
    setDeepEventTracing(cb) {
      deepEventCallback = typeof cb === "function" ? cb : null;
      if (deepEventCallback) void attachEventBus();
      else if (!state.enabled && !STARTUP_ACTIVE && typeof eventBusRestore === "function") {
        try { eventBusRestore(); } catch { /* 忽略 */ }
      }
    },
    findNearbyEvents,
    getWindowSummary,
    getSummary,
  };
}

const monitor = createAlwaysOnMonitor();
globalThis.__perfCheckMonitor = monitor;

function initStDiagAdapter() {
  try {
    if (!window.StDiagBridge || typeof window.StDiagBridge.postMessage !== "function") return;
    import("./st-diag-adapter.js").catch((err) => {
      console.warn("[性能检测] 星馆诊断适配器加载失败，不影响独立运行。", err);
    });
  } catch { /* 隔离异常，绝不影响 Perf-Check 独立使用 */ }
}
initStDiagAdapter();

if (readMonitorConfig().enabled) {
  monitor.start();
}

// ============================================================
// 启动期条件化深度追踪（仅点击“开始启动检测”的刷新轮次生效）
// ============================================================
const STARTUP_ACTIVE = isStartupTestActive();
let startupCheckpoint = null;
let startupCheckpointTimer = 0;
let startupTestFlag = null;
function saveStartupCheckpoint(force = false) {
  if (!startupCheckpoint) return;
  checkpoints.save(startupCheckpoint, {
    startupStartedAt: startupTestFlag?.startedAt || null,
    elapsedMs: Math.round(performance.now()),
    appReadyMs: globalThis.__perfCheckAppReady ?? null,
    slowListeners: globalThis.__perfCheckStartupListeners.slice(-30),
    longTasks: globalThis.__perfCheckStartupLongTasks.slice(-30),
    loaf: globalThis.__perfCheckStartupLoaf.slice(-10),
    errors: globalThis.__perfCheckStartupErrors.slice(-20),
    events: globalThis.__perfCheckStartupEvents.slice(-30),
  }, globalThis.__perfCheckAppReady == null ? "等待酒馆启动完成" : "启动完成，补充尾部数据", force);
}

if (STARTUP_ACTIVE) {
  startupTestFlag = null;
  try { startupTestFlag = JSON.parse(localStorage.getItem(STARTUP_TEST_KEY) || "null"); } catch { /* 忽略 */ }
  startupCheckpoint = checkpoints.begin("开机检测", "开机检测", { elapsedMs: Math.round(performance.now()), startupStartedAt: startupTestFlag?.startedAt || null }, "扩展已加载，等待酒馆启动");
  startupCheckpointTimer = window.setInterval(saveStartupCheckpoint, 5000);
  document.addEventListener("visibilitychange", () => { if (document.hidden) saveStartupCheckpoint(true); });
  window.addEventListener("pagehide", () => saveStartupCheckpoint(true));
  const cleanups = [];

  // 1) 控件绑定归属挂钩（按单文件配额限流，防止单一核心文件占满 600 条）
  (function installInteractionHook() {
    const records = globalThis.__perfCheckAttribution;
    const TOTAL_LIMIT = 600;
    const PER_SOURCE_LIMIT = 20;
    const perSourceCount = new Map();
    const INTERACTION_TYPES = new Set(["click", "change", "input"]);
    const nativeAdd = EventTarget.prototype.addEventListener;

    const wrappedAdd = function (type, listener, options) {
      try {
        if (INTERACTION_TYPES.has(type) && records.length < TOTAL_LIMIT) {
          const hit = parseSourceFromStack(new Error().stack);
          const el = describeElementBrief(this);
          if (hit?.url && el) {
            const c = perSourceCount.get(hit.url) || 0;
            if (c < PER_SOURCE_LIMIT) {
              perSourceCount.set(hit.url, c + 1);
              records.push({
                type,
                source: hit.url,
                line: hit.line || 0,
                el,
                at: Math.round(performance.now()),
              });
            }
          }
        }
      } catch { /* 抓栈失败不影响监听注册 */ }
      return nativeAdd.call(this, type, listener, options);
    };

    EventTarget.prototype.addEventListener = wrappedAdd;
    cleanups.push(() => {
      if (EventTarget.prototype.addEventListener === wrappedAdd) {
        EventTarget.prototype.addEventListener = nativeAdd;
      }
    });
  })();

  // 2) 启动期 LongTask & LoAF 观察器（修正标准 LoAF 字段）
  (function installStartupObservers() {
    if (typeof PerformanceObserver !== "function") return;
    const supported = PerformanceObserver.supportedEntryTypes || [];
    if (supported.includes("longtask")) {
      try {
        const ltObs = new PerformanceObserver((list) => {
          for (const entry of list.getEntries()) {
            let attr = "";
            try {
              const a0 = entry.attribution?.[0];
              if (a0) attr = a0.containerId || a0.containerName || (a0.name && a0.name !== "unknown" ? a0.name : "");
            } catch { /* 忽略 */ }
            if (globalThis.__perfCheckStartupLongTasks.length < 300) {
              globalThis.__perfCheckStartupLongTasks.push({
                startTime: Math.round(entry.startTime),
                duration: Math.round(entry.duration),
                attribution: attr,
              });
            }
          }
        });
        ltObs.observe({ type: "longtask", buffered: true });
        cleanups.push(() => ltObs.disconnect());
      } catch { /* 忽略 */ }
    }
    if (supported.includes("long-animation-frame")) {
      try {
        const loafObs = new PerformanceObserver((list) => {
          for (const entry of list.getEntries()) {
            if (globalThis.__perfCheckStartupLoaf.length < 200) {
              globalThis.__perfCheckStartupLoaf.push(parseLoafEntry(entry));
            }
          }
        });
        loafObs.observe({ type: "long-animation-frame", buffered: true });
        cleanups.push(() => loafObs.disconnect());
      } catch { /* 忽略 */ }
    }
  })();

  // 3) 借助安全 EventBus 分发层记录启动期逐监听器耗时（不篡改原数组）
  const startupTrackEvents = new Set([
    "app_initialized",
    "app_ready",
    "chat_id_changed",
    "chatLoaded",
    "extension_settings_loaded",
    "settings_loaded_after",
  ]);
  monitor.setDeepEventTracing((info) => {
    if (!startupTrackEvents.has(info.eventName)) return;
    if (info.totalMs < 1) return;
    if (globalThis.__perfCheckStartupListeners.length >= 200) return;
    let snippet = "";
    try { snippet = Function.prototype.toString.call(info.fn).replace(/\s+/g, " ").slice(0, 120); } catch { /* 忽略 */ }
    const cls = classifyScriptSource(info.meta?.sourcePath || "");
    globalThis.__perfCheckStartupListeners.push({
      eventName: info.eventName,
      index: info.index,
      fnName: info.fn?.name || "",
      sourcePath: info.meta?.sourcePath || "",
      category: cls.category,
      categoryLabel: cls.label,
      line: info.meta?.line || 0,
      snippet,
      syncMs: info.syncMs,
      totalMs: info.totalMs,
    });
  });
  cleanups.push(() => monitor.setDeepEventTracing(null));

  startupHooksCleanup = () => {
    while (cleanups.length) {
      const fn = cleanups.pop();
      try { fn(); } catch { /* 忽略清理异常 */ }
    }
  };
}

function readEntries() {
  try {
    return { ...DEFAULT_ENTRIES, ...JSON.parse(localStorage.getItem(ENTRY_KEY) || "null") };
  } catch {
    return { ...DEFAULT_ENTRIES };
  }
}

function writeEntries(entries) {
  try {
    localStorage.setItem(ENTRY_KEY, JSON.stringify(entries));
  } catch {
    /* 存储不可用时仅本次生效 */
  }
  if (typeof globalThis.__perfCheckApplyEntries === "function") {
    globalThis.__perfCheckApplyEntries(entries);
  }
  window.dispatchEvent(new CustomEvent("perf-check:entries", { detail: entries }));
}

function setExtensionStatus(message, isError = false) {
  const status = document.querySelector(`#${CONTROLS_ID} .perf-check-update-status`);
  if (!status) return;
  status.textContent = message;
  status.style.color = isError ? "#ef949c" : "";
}

async function openFromExtensionPage(button) {
  button.disabled = true;
  setExtensionStatus("正在打开面板…");
  try {
    await mountPerfCheck();
    if (typeof globalThis.__perfCheckOpenPanel === "function") {
      globalThis.__perfCheckOpenPanel();
    } else if (typeof globalThis.__perfCheckOpenNewUi === "function") {
      globalThis.__perfCheckOpenNewUi();
    } else {
      throw new Error("面板尚未挂载，请查看浏览器控制台。");
    }
    setExtensionStatus("面板已打开。");
  } catch (error) {
    console.error("[性能检测] 打开面板失败。", error);
    setExtensionStatus(`打开失败：${error.message}`, true);
    globalThis.toastr?.error?.(`打开失败：${error.message}`, "性能检测");
    if (typeof globalThis.__perfCheckOpenNewUi === "function") {
      try { globalThis.__perfCheckOpenNewUi(`检测发动机挂载异常：${error.message}`); } catch { /* 忽略二次异常 */ }
    }
  } finally {
    button.disabled = false;
  }
}

async function updateExtension(button) {
  button.disabled = true;
  button.textContent = "正在检查…";
  setExtensionStatus("正在连接酒馆更新服务，请稍候…");
  try {
    const [{ getRequestHeaders }, { extensionTypes }] = await Promise.all([
      import("/script.js"),
      import("/scripts/extensions.js"),
    ]);
    const response = await fetch("/api/extensions/update", {
      method: "POST",
      headers: getRequestHeaders(),
      body: JSON.stringify({
        extensionName: EXTENSION_ID.replace("third-party", ""),
        global: extensionTypes[EXTENSION_ID] === "global",
      }),
    });
    if (!response.ok) throw new Error(await response.text() || `HTTP ${response.status}`);

    const data = await response.json();
    if (data.isUpToDate) {
      setExtensionStatus("已是最新版本，无需更新。");
      globalThis.toastr?.success?.("性能检测已是最新版本");
    } else {
      const commit = data.shortCommitHash ? `（${data.shortCommitHash}）` : "";
      setExtensionStatus(`更新成功${commit}，即将刷新页面…`);
      globalThis.toastr?.success?.("性能检测更新成功，刷新后生效");
      setTimeout(() => location.reload(), 1000);
    }
  } catch (error) {
    console.error("[性能检测] 更新失败。", error);
    setExtensionStatus(`更新失败：${error.message}`, true);
    globalThis.toastr?.error?.(error.message, "性能检测更新失败");
  } finally {
    button.disabled = false;
    button.textContent = "检查并更新";
  }
}

function ensureExtensionControls() {
  const host = document.getElementById("extensions_settings2") || document.getElementById("extensions_settings");
  if (!host || document.getElementById(CONTROLS_ID)) return;

  const section = document.createElement("div");
  section.id = CONTROLS_ID;
  section.className = "inline-drawer";

  const head = document.createElement("div");
  head.className = "inline-drawer-toggle inline-drawer-header";
  const title = document.createElement("b");
  title.textContent = DISPLAY_NAME;
  const icon = document.createElement("div");
  icon.className = "fa-solid fa-circle-chevron-down inline-drawer-icon down";
  head.append(title, icon);

  const content = document.createElement("div");
  content.className = "inline-drawer-content";

  const openButton = document.createElement("button");
  openButton.type = "button";
  openButton.className = "menu_button perf-check-card-entry";
  openButton.dataset.perfCheckOpen = "true";
  openButton.textContent = "打开性能检测";
  openButton.addEventListener("click", () => openFromExtensionPage(openButton));

  const updateButton = document.createElement("button");
  updateButton.type = "button";
  updateButton.className = "menu_button perf-check-card-entry";
  updateButton.textContent = "更新";
  updateButton.addEventListener("click", () => updateExtension(updateButton));

  const footer = document.createElement("div");
  footer.style.cssText = "display: flex; align-items: center; justify-content: space-between; gap: 8px; padding: 6px 4px 2px;";
  const version = document.createElement("span");
  version.textContent = PERF_CHECK_VERSION;
  version.style.cssText = "font-size: 0.8em; opacity: 0.75;";
  const actions = document.createElement("div");
  actions.style.cssText = "display: inline-flex; align-items: center; gap: 6px;";
  [updateButton, openButton].forEach((button) => {
    button.style.width = "auto";
    button.style.flex = "0 0 auto";
    button.style.minHeight = "28px";
    button.style.padding = "3px 10px";
    button.style.fontSize = "0.9em";
    actions.appendChild(button);
  });
  footer.append(version, actions);

  const entriesRow = document.createElement("div");
  entriesRow.style.cssText = "margin: 10px 4px 4px; display: flex; flex-wrap: wrap; gap: 6px 16px; font-size: 0.9em;";
  const entriesTitle = document.createElement("div");
  entriesTitle.textContent = "放置位置";
  entriesTitle.style.cssText = "width: 100%; margin-bottom: 2px; opacity: 0.75;";
  entriesRow.appendChild(entriesTitle);

  const current = readEntries();
  [
    ["fab", "悬浮球"],
    ["quickReply", "快捷回复"],
    ["magicWand", "魔法棒"],
  ].forEach(([key, label]) => {
    const wrapper = document.createElement("label");
    wrapper.style.cssText = "display: inline-flex; align-items: center; gap: 6px; cursor: pointer;";
    const input = document.createElement("input");
    input.type = "checkbox";
    input.checked = Boolean(current[key]);
    input.addEventListener("change", () => {
      const entries = readEntries();
      entries[key] = input.checked;
      writeEntries(entries);
    });
    const text = document.createElement("span");
    text.textContent = label;
    wrapper.append(input, text);
    entriesRow.appendChild(wrapper);
  });

  const statusNote = document.createElement("div");
  statusNote.className = "perf-check-update-status";
  statusNote.style.cssText = "margin: 6px 4px 2px; font-size: 0.8em; line-height: 1.45; opacity: 0.85; word-break: break-word;";

  content.append(footer, entriesRow, statusNote);
  section.append(head, content);
  host.appendChild(section);
  controlsObserver?.disconnect();
  controlsObserver = null;
}

function watchExtensionControls() {
  ensureExtensionControls();
  if (document.getElementById(CONTROLS_ID) || controlsObserver) return;
  controlsObserver = new MutationObserver(ensureExtensionControls);
  controlsObserver.observe(document.body, { childList: true, subtree: true });
}

function persistStartupData(flag) {
  const startupMs = Math.round(globalThis.__perfCheckAppReady ?? performance.now());
  const navigation = performance.getEntriesByType("navigation")[0];
  const monSummary = monitor.getSummary();
  const sortedStartupListeners = (globalThis.__perfCheckStartupListeners || [])
    .slice()
    .sort((a, b) => (b.syncMs - a.syncMs) || (b.totalMs - a.totalMs))
    .slice(0, 120);
  const sortedStartupLongTasks = (globalThis.__perfCheckStartupLongTasks || [])
    .slice()
    .sort((a, b) => b.duration - a.duration)
    .slice(0, 120);
  const sortedStartupLoaf = (globalThis.__perfCheckStartupLoaf || [])
    .slice()
    .sort((a, b) => b.duration - a.duration)
    .slice(0, 80);
  const result = {
    startupMs,
    domReady: navigation?.domContentLoadedEventEnd ? Math.round(navigation.domContentLoadedEventEnd) : null,
    loaded: navigation?.loadEventEnd ? Math.round(navigation.loadEventEnd) : null,
    startedAt: flag?.startedAt || Date.now(),
    finishedAt: Date.now(),
    userAgent: navigator.userAgent,
    capabilities: monSummary.capabilities,
    events: (monSummary.eventTimeline || []).slice(0, 60),
    slowListeners: sortedStartupListeners,
    longTasks: sortedStartupLongTasks,
    loaf: sortedStartupLoaf,
    errors: (globalThis.__perfCheckStartupErrors || []).slice(0, 60),
    attribution: (globalThis.__perfCheckAttribution || []).slice(0, 600),
  };
  let saved = false;
  try {
    localStorage.setItem(STARTUP_RESULT_KEY, JSON.stringify(result));
    saved = true;
    localStorage.setItem(PC_ATTRIB_RESULT_KEY, JSON.stringify(result.attribution));
  } catch { /* 存储不可用时保留中途快照 */ }
  return saved;
}

async function completeStartupTest() {
  let flag = null;
  try { flag = JSON.parse(localStorage.getItem(STARTUP_TEST_KEY) || "null"); } catch { flag = null; }
  if (!flag?.active) return;

  persistStartupData(flag);
  try { localStorage.removeItem(STARTUP_TEST_KEY); } catch { /* 忽略 */ }

  // APP_READY 后继续保留 3 秒抓齐延迟绑定控件与启动尾音，然后彻底卸载启动期钩子
  window.setTimeout(() => {
    try { startupHooksCleanup?.(); } catch { /* 忽略 */ }
    startupHooksCleanup = null;
    const saved = persistStartupData(flag);
    window.clearInterval(startupCheckpointTimer);
    if (saved) {
      checkpoints.finish(startupCheckpoint);
      startupCheckpoint = null;
    }
    window.dispatchEvent(new CustomEvent("perf-check:startup-updated"));
  }, 3000);

  try {
    await mountPerfCheck();
    globalThis.__perfCheckOpenPanel?.();
  } catch (error) {
    console.error("[性能检测] 启动检测结果面板打开失败。", error);
  }
}

async function captureTavernStartup() {
  try {
    const { eventSource, event_types } = await import("/script.js");
    const onAppReady = () => {
      if (globalThis.__perfCheckAppReady === undefined) {
        globalThis.__perfCheckAppReady = performance.now();
      }
      void completeStartupTest();
    };
    onAppReady.__perfCheckOwn = true;
    eventSource.on(event_types.APP_READY, onAppReady);
  } catch (error) {
    console.warn("[性能检测] 无法订阅酒馆启动事件，将使用页面导航计时。", error);
  }
}

async function mountPerfCheck() {
  const existingRoot = document.getElementById("perf-check-root");
  if (existingRoot) return existingRoot;
  if (mountPromise) return mountPromise;

  mountPromise = (async () => {
    const response = await fetch(new URL("../index.html", import.meta.url), { cache: "no-cache" });
    if (!response.ok) throw new Error(`界面文件读取失败：HTTP ${response.status}`);

    const documentFragment = new DOMParser().parseFromString(await response.text(), "text/html");
    const sourceRoot = documentFragment.getElementById("perf-check-root");
    const sourceStyle = documentFragment.querySelector("style");
    const sourceScript = documentFragment.querySelector("script");
    if (!sourceRoot || !sourceStyle || !sourceScript) throw new Error("界面文件结构不完整。");

    const style = document.createElement("style");
    style.dataset.perfCheck = "style";
    style.textContent = sourceStyle.textContent;
    document.head.appendChild(style);

    const root = document.importNode(sourceRoot, true);
    document.body.appendChild(root);

    const runtime = document.createElement("script");
    runtime.dataset.perfCheck = "runtime";
    runtime.textContent = sourceScript.textContent;
    document.body.appendChild(runtime);
    runtime.remove();
    return root;
  })();

  try {
    return await mountPromise;
  } catch (error) {
    mountPromise = null;
    document.getElementById("perf-check-root")?.remove();
    document.querySelector('style[data-perf-check="style"]')?.remove();
    console.error("[性能检测] 扩展加载失败。", error);
    throw error;
  }
}
globalThis.__perfCheckMount = mountPerfCheck;

// ---- 唯一新版 5 目录主界面浮层壳（懒创建同源 iframe，优先 fetch+srcdoc 绕开中文 URL / CSP 拦截，旧 index.html 仅在后台充当检测发动机） ----
let newUiKeyListenerBound = false;
let newUiLoadedOnce = false;
let newUiLoading = false;

function showNewUiErrorCard(overlay, errText) {
  let card = document.getElementById("perf-check-v2-error");
  if (!card) {
    card = document.createElement("div");
    card.id = "perf-check-v2-error";
    card.style.cssText = [
      "position:relative",
      "width:min(92vw,380px)",
      "background:#ffffff",
      "color:#27333d",
      "border-radius:16px",
      "padding:18px 16px",
      "box-shadow:0 18px 48px rgba(0,0,0,0.28)",
      "font:14px/1.6 -apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,sans-serif",
      "box-sizing:border-box",
    ].join(";");
    overlay.appendChild(card);
  }
  const safeMsg = String(errText || "页面未能加载")
    .replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
  card.innerHTML = `<div style="font-weight:700;font-size:15px;margin-bottom:8px;">性能检测界面加载失败</div>` +
    `<div style="font-size:12px;color:#6e7b86;word-break:break-word;margin-bottom:14px;">${safeMsg}</div>` +
    `<div style="display:flex;gap:8px;">` +
    `<button type="button" data-pc-err="retry" style="flex:1;padding:9px 12px;border:0;border-radius:10px;background:#d65c61;color:#fff;font-weight:700;cursor:pointer;">重试</button>` +
    `<button type="button" data-pc-err="close" style="flex:1;padding:9px 12px;border:1px solid #d7dfe4;border-radius:10px;background:#edf1f3;color:#27333d;font-weight:700;cursor:pointer;">关闭</button>` +
    `</div>`;
  card.style.display = "block";
  const frame = document.getElementById("perf-check-v2-frame");
  if (frame) frame.style.display = "none";
  card.querySelector('[data-pc-err="retry"]')?.addEventListener("click", () => {
    card.style.display = "none";
    newUiLoadedOnce = false;
    if (frame) frame.style.display = "block";
    void loadNewUiContent(overlay, frame);
  });
  card.querySelector('[data-pc-err="close"]')?.addEventListener("click", closeNewUi);
}

async function loadNewUiContent(overlay, frame) {
  if (newUiLoadedOnce || newUiLoading) return;
  newUiLoading = true;
  const asciiUrl = new URL("../panel-v2.html", import.meta.url).href;
  const zhUrl = new URL("../性能检测页面.html", import.meta.url).href;
  let lastErr = "";
  const supportsSrcdoc = "srcdoc" in frame;
  try {
    for (const url of [asciiUrl, zhUrl]) {
      try {
        const resp = await fetch(url, { cache: "no-cache" });
        if (!resp.ok) throw new Error(`HTTP ${resp.status} (${url})`);
        const htmlText = await resp.text();
        if (!htmlText || htmlText.length < 200) throw new Error(`页面内容异常 (${url})`);
        if (supportsSrcdoc) {
          frame.srcdoc = htmlText;
        } else {
          frame.src = url;
        }
        const errCard = document.getElementById("perf-check-v2-error");
        if (errCard) errCard.style.display = "none";
        frame.style.display = "block";
        newUiLoadedOnce = true;
        return;
      } catch (err) {
        lastErr = err?.message || String(err);
      }
    }
    // 兜底直接切 iframe src（兼容不支持 fetch 同源脚本的极老 WebView）
    if (!supportsSrcdoc) {
      frame.src = asciiUrl;
      frame.style.display = "block";
      newUiLoadedOnce = true;
      return;
    }
    throw new Error(lastErr || "无法读取界面文件");
  } catch (err) {
    console.error("[性能检测] 新版界面加载失败。", err);
    setExtensionStatus(`界面加载失败：${err?.message || err}`, true);
    showNewUiErrorCard(overlay, err?.message || String(err));
  } finally {
    newUiLoading = false;
  }
}

function ensureNewUiOverlay() {
  let overlay = document.getElementById("perf-check-v2-overlay");
  if (overlay) return overlay;

  overlay = document.createElement("div");
  overlay.id = "perf-check-v2-overlay";
  overlay.style.cssText = [
    "position:fixed !important",
    "top:0 !important",
    "right:0 !important",
    "bottom:0 !important",
    "left:0 !important",
    "width:100vw !important",
    "height:100vh !important",
    "height:100dvh !important",
    "z-index:2147483000 !important",
    "display:none",
    "align-items:center",
    "justify-content:center",
    "background:rgba(15,23,35,0.34)",
    "padding:0",
    "box-sizing:border-box",
    "pointer-events:auto !important",
    "visibility:visible !important",
    "opacity:1 !important",
  ].join(";");

  const frame = document.createElement("iframe");
  frame.id = "perf-check-v2-frame";
  frame.title = "ST 星馆 · 性能检测";
  frame.setAttribute("allow", "clipboard-write");
  frame.addEventListener("error", () => {
    newUiLoadedOnce = false;
    showNewUiErrorCard(overlay, "iframe 渲染失败，请点重试或检查酒馆扩展文件是否完整。");
  });
  const syncFrameSize = () => {
    const wide = (window.innerWidth || 0) >= 600;
    overlay.style.padding = wide ? "16px" : "0";
    frame.style.cssText = wide
      ? "width:100%;max-width:540px;height:min(92vh,880px);height:min(92dvh,880px);border:0;border-radius:18px;box-shadow:0 18px 48px rgba(0,0,0,0.28);background:#f5f6f4;display:block;"
      : "width:100%;height:100%;border:0;border-radius:0;box-shadow:none;background:#f5f6f4;display:block;";
  };
  syncFrameSize();
  window.addEventListener("resize", syncFrameSize);

  overlay.addEventListener("click", (ev) => {
    if (ev.target === overlay) closeNewUi();
  });
  if (!newUiKeyListenerBound) {
    newUiKeyListenerBound = true;
    window.addEventListener("keydown", (ev) => {
      if (ev.key === "Escape" && overlay.style.display !== "none") {
        closeNewUi();
      }
    });
  }

  overlay.appendChild(frame);
  document.body.appendChild(overlay);
  return overlay;
}

function openNewUi(warnMsg = "") {
  const overlay = ensureNewUiOverlay();
  if (overlay.parentElement === document.body && document.body.lastElementChild !== overlay) {
    document.body.appendChild(overlay);
  }
  overlay.style.setProperty("display", "flex", "important");
  const frame = document.getElementById("perf-check-v2-frame");
  if (warnMsg) {
    showNewUiErrorCard(overlay, warnMsg);
  } else if (frame) {
    void loadNewUiContent(overlay, frame);
  }
  try {
    window.dispatchEvent(new CustomEvent("perf-check:ui-opened"));
  } catch { /* 忽略派发异常 */ }
}

function closeNewUi() {
  const overlay = document.getElementById("perf-check-v2-overlay");
  if (overlay) overlay.style.setProperty("display", "none", "important");
}

globalThis.__perfCheckOpenNewUi = openNewUi;
globalThis.__perfCheckCloseNewUi = closeNewUi;

async function initializePerfCheck() {
  try { performance.setResourceTimingBufferSize?.(2000); } catch { /* 浏览器不支持时忽略 */ }
  watchExtensionControls();
  await captureTavernStartup();
  try {
    await mountPerfCheck();
  } catch (error) {
    console.error("[性能检测] 面板加载失败。", error);
    setExtensionStatus(`面板加载失败：${error.message}`, true);
  }
  // 冷启动全自动跑分续跑钩子：读取后立刻移除防无限刷新循环
  try {
    const rawResume = sessionStorage.getItem("perfCheck.liveBenchResume.v1");
    if (rawResume) {
      sessionStorage.removeItem("perfCheck.liveBenchResume.v1");
      const parsed = JSON.parse(rawResume);
      const startedAt = Number(parsed?.reloadStartedAtMs || 0);
      const elapsed = startedAt > 0 ? Math.max(0, Date.now() - startedAt) : 0;
      if (startedAt > 0 && elapsed < 90000) {
        globalThis.__perfCheckPendingLiveBench = {
          ...parsed,
          coldStartMs: elapsed,
        };
        setTimeout(() => {
          try { openNewUi(); } catch { /* 忽略打开异常 */ }
        }, 650);
      }
    }
  } catch { /* 忽略 sessionStorage 限制 */ }
}

if (document.readyState === "loading") {
  document.addEventListener("DOMContentLoaded", initializePerfCheck, { once: true });
} else {
  initializePerfCheck();
}
