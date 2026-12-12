// ---- 启动期条件化追踪与归属挂钩 ----
// 仅在“启动检测”触发的刷新轮次启用（perfCheck.startupTest.active === true）：
// 1. 包装 EventTarget.prototype.addEventListener 抓控件绑定来源
// 2. 趁 loading_order: -10000 首个扩展窗口，包装 eventSource 记录事件耗时与监听器来源
// 3. 开启 buffered 的 LongTask / LoAF 观察器捕捉启动期阻塞脚本
// APP_READY 后再观察 3 秒即彻底卸载全部钩子并恢复原函数；平时零安装、零开销。
const PC_ATTRIB_RESULT_KEY = "perfCheck.attributionResult";
const STARTUP_TEST_KEY = "perfCheck.startupTest";
const STARTUP_RESULT_KEY = "perfCheck.startupResult";
const DISPLAY_NAME = "性能检测 · 测试版";
const EXTENSION_ID = "third-party/Perf-Check";
const CONTROLS_ID = "perf-check-extension-entry";
const ENTRY_KEY = "perfCheck.entries.v1";
const DEFAULT_ENTRIES = { fab: true, quickReply: false };

globalThis.__perfCheckListenerMeta = globalThis.__perfCheckListenerMeta || new WeakMap();
globalThis.__perfCheckAttribution = [];
globalThis.__perfCheckStartupEvents = [];
globalThis.__perfCheckStartupListeners = [];
globalThis.__perfCheckStartupLongTasks = [];
globalThis.__perfCheckStartupLoaf = [];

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

function parseSourceFromStack(stack, skipPatterns = []) {
  const lines = String(stack || "").split(/\r?\n/);
  for (const rawLine of lines) {
    const line = rawLine.trim();
    if (!line || line === "Error") continue;
    if (/Perf-Check|eventemitter\.js|\/scripts\/events\.js/i.test(line)) continue;
    if (skipPatterns.some((re) => re.test(line))) continue;

    const extMatch = line.match(/(\/scripts\/extensions\/(?:third-party\/)?[^)\s:"']+\.(?:js|mjs)):(\d+):(\d+)/);
    if (extMatch) return { url: extMatch[1], line: Number(extMatch[2]), col: Number(extMatch[3]) };

    const coreMatch = line.match(/(\/scripts\/[^)\s:"']+\.(?:js|mjs)):(\d+):(\d+)/);
    if (coreMatch) return { url: coreMatch[1], line: Number(coreMatch[2]), col: Number(coreMatch[3]) };

    const srcdocMatch = line.match(/(about:srcdoc|blob:[^)\s]+):(\d+):(\d+)/);
    if (srcdocMatch) return { url: srcdocMatch[1], line: Number(srcdocMatch[2]), col: Number(srcdocMatch[3]) };

    const fallbackExt = line.match(/\/scripts\/extensions\/[^)\s:"']+\.(?:js|mjs)/);
    if (fallbackExt) return { url: fallbackExt[0], line: 0, col: 0 };
  }
  return null;
}

const STARTUP_ACTIVE = isStartupTestActive();

if (STARTUP_ACTIVE) {
  const cleanups = [];

  // 1) 控件绑定归属挂钩
  (function installInteractionHook() {
    const records = globalThis.__perfCheckAttribution;
    const LIMIT = 600;
    const INTERACTION_TYPES = new Set(["click", "change", "input"]);
    const nativeAdd = EventTarget.prototype.addEventListener;

    function describeTarget(node) {
      if (!node || typeof node.tagName !== "string") return "";
      const tag = node.tagName.toLowerCase();
      const id = typeof node.id === "string" && node.id ? `#${node.id.slice(0, 60)}` : "";
      let cls = "";
      try {
        cls = typeof node.className === "string" && node.className.trim()
          ? "." + node.className.trim().split(/\s+/).slice(0, 2).join(".") : "";
      } catch { /* 忽略无法读取的 className */ }
      let text = "";
      try { text = (node.textContent || "").replace(/\s+/g, " ").trim().slice(0, 36); } catch { /* 忽略 */ }
      return `${tag}${id}${cls}${text ? " “" + text + "”" : ""}`;
    }

    const wrappedAdd = function (type, listener, options) {
      try {
        if (INTERACTION_TYPES.has(type)) {
          const hit = parseSourceFromStack(new Error().stack);
          const el = describeTarget(this);
          if (hit?.url && el && records.length < LIMIT) {
            records.push({
              type,
              source: hit.url,
              line: hit.line || 0,
              el,
              at: Math.round(performance.now()),
            });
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

  // 2) 启动期 LongTask & LoAF 观察器（支持能力检测）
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
            const scripts = Array.isArray(entry.scripts) ? entry.scripts.map((s) => ({
              url: String(s.sourceURL || ""),
              fn: String(s.sourceFunctionName || ""),
              pos: Number(s.sourceCharPosition || 0),
              invoker: String(s.invokerType || ""),
              duration: Math.round(s.duration || 0),
            })).filter((s) => s.url && !s.url.includes("Perf-Check")) : [];
            if (globalThis.__perfCheckStartupLoaf.length < 200) {
              globalThis.__perfCheckStartupLoaf.push({
                startTime: Math.round(entry.startTime),
                duration: Math.round(entry.duration),
                blockingDuration: Math.round(entry.blockingDuration || 0),
                styleAndLayoutDuration: Math.round(entry.styleAndLayoutDuration || 0),
                scripts,
              });
            }
          }
        });
        loafObs.observe({ type: "long-animation-frame", buffered: true });
        cleanups.push(() => loafObs.disconnect());
      } catch { /* 忽略 */ }
    }
  })();

  // 3) 趁第一个扩展窗口包装 eventSource，跟踪启动事件链与监听器来源
  (async function installStartupEventSourceHook() {
    try {
      const mod = await Promise.race([
        import("/scripts/events.js").catch(() => import("/script.js")),
        new Promise((resolve) => setTimeout(() => resolve(null), 600)),
      ]);
      const es = mod?.eventSource;
      const et = mod?.event_types || {};
      if (!es || typeof es.on !== "function") return;

      const metaMap = globalThis.__perfCheckListenerMeta;
      const trackEvents = new Set([
        et.APP_INITIALIZED || "app_initialized",
        et.APP_READY || "app_ready",
        et.CHAT_CHANGED || "chat_id_changed",
        et.CHAT_LOADED || "chatLoaded",
        et.EXTENSION_SETTINGS_LOADED || "extension_settings_loaded",
        et.SETTINGS_LOADED_AFTER || "settings_loaded_after",
      ]);

      const origMethods = {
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
          const hit = parseSourceFromStack(new Error().stack);
          if (hit?.url && !metaMap.has(listener)) {
            metaMap.set(listener, { sourcePath: hit.url, line: hit.line || 0, eventName });
          }
        } catch { /* 忽略 */ }
      };

      ["on", "once", "makeFirst", "makeLast"].forEach((methodName) => {
        if (typeof origMethods[methodName] !== "function") return;
        es[methodName] = function (eventName, listener) {
          recordMeta(listener, eventName);
          return origMethods[methodName].call(this, eventName, listener);
        };
      });

      const wrapEmit = (origFn, isWait) => function (eventName, ...args) {
        const start = performance.now();
        const name = String(eventName || "");
        const shouldTraceListeners = trackEvents.has(name);
        const listeners = this?.events?.[name] || this?._events?.[name];
        const count = Array.isArray(listeners) ? listeners.length : 0;
        const evRec = {
          name: isWait ? `${name} (wait)` : name,
          startTime: Math.round(start),
          listenerCount: count,
          syncMs: 0,
          totalMs: 0,
        };
        globalThis.__perfCheckStartupEvents.push(evRec);

        const bucket = shouldTraceListeners && Array.isArray(listeners) ? listeners : null;
        const restored = [];
        if (bucket && bucket.length) {
          for (let i = 0; i < bucket.length; i++) {
            const origL = bucket[i];
            if (typeof origL !== "function" || origL.__perfCheckOwn) continue;
            const lStart = { at: 0 };
            const wrappedL = function (...lArgs) {
              lStart.at = performance.now();
              let res;
              try {
                res = origL.apply(this, lArgs);
              } finally {
                const syncMs = performance.now() - lStart.at;
                if (!(res && typeof res.then === "function") && syncMs >= 1) {
                  const meta = metaMap.get(origL);
                  let snippet = "";
                  try { snippet = Function.prototype.toString.call(origL).replace(/\s+/g, " ").slice(0, 120); } catch { /* 忽略 */ }
                  globalThis.__perfCheckStartupListeners.push({
                    eventName: name,
                    index: i + 1,
                    fnName: origL.name || "",
                    sourcePath: meta?.sourcePath || "",
                    line: meta?.line || 0,
                    snippet,
                    syncMs: Number(syncMs.toFixed(1)),
                    totalMs: Number(syncMs.toFixed(1)),
                  });
                }
              }
              if (res && typeof res.then === "function") {
                const syncDone = performance.now() - lStart.at;
                return res.then((v) => {
                  const totalMs = performance.now() - lStart.at;
                  if (totalMs >= 1) {
                    const meta = metaMap.get(origL);
                    let snippet = "";
                    try { snippet = Function.prototype.toString.call(origL).replace(/\s+/g, " ").slice(0, 120); } catch { /* 忽略 */ }
                    globalThis.__perfCheckStartupListeners.push({
                      eventName: name,
                      index: i + 1,
                      fnName: origL.name || "",
                      sourcePath: meta?.sourcePath || "",
                      line: meta?.line || 0,
                      snippet,
                      syncMs: Number(syncDone.toFixed(1)),
                      totalMs: Number(totalMs.toFixed(1)),
                    });
                  }
                  return v;
                });
              }
              return res;
            };
            wrappedL.__perfCheckOriginal = origL;
            restored.push({ idx: i, origL, wrappedL });
            bucket[i] = wrappedL;
          }
        }

        const restoreBucket = () => {
          if (!bucket) return;
          for (const item of restored) {
            if (bucket[item.idx] === item.wrappedL) bucket[item.idx] = item.origL;
          }
        };

        let ret;
        try {
          ret = origFn.call(this, eventName, ...args);
        } catch (err) {
          restoreBucket();
          evRec.syncMs = Number((performance.now() - start).toFixed(1));
          evRec.totalMs = evRec.syncMs;
          throw err;
        }
        evRec.syncMs = Number((performance.now() - start).toFixed(1));
        if (ret && typeof ret.then === "function") {
          return ret.then(
            (val) => {
              restoreBucket();
              evRec.totalMs = Number((performance.now() - start).toFixed(1));
              return val;
            },
            (err) => {
              restoreBucket();
              evRec.totalMs = Number((performance.now() - start).toFixed(1));
              throw err;
            }
          );
        }
        restoreBucket();
        evRec.totalMs = evRec.syncMs;
        return ret;
      };

      if (typeof origMethods.emit === "function") es.emit = wrapEmit(origMethods.emit, false);
      if (typeof origMethods.emitAndWait === "function") es.emitAndWait = wrapEmit(origMethods.emitAndWait, true);

      cleanups.push(() => {
        Object.entries(origMethods).forEach(([k, orig]) => {
          if (typeof orig === "function") es[k] = orig;
        });
      });
    } catch { /* 若无法提前拿到 eventSource，不影响后续常规启动检测 */ }
  })();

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
    } else {
      throw new Error("面板尚未挂载，请查看浏览器控制台。");
    }
    setExtensionStatus("面板已打开。");
  } catch (error) {
    console.error("[性能检测] 打开面板失败。", error);
    setExtensionStatus(`打开失败：${error.message}`, true);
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
  head.appendChild(title);

  const content = document.createElement("div");
  content.className = "inline-drawer-content";
  content.style.display = "block";

  const openButton = document.createElement("button");
  openButton.type = "button";
  openButton.className = "menu_button perf-check-external-entry";
  openButton.dataset.perfCheckOpen = "true";
  openButton.textContent = "打开性能检测";
  openButton.addEventListener("click", () => openFromExtensionPage(openButton));

  const updateButton = document.createElement("button");
  updateButton.type = "button";
  updateButton.className = "menu_button perf-check-external-entry";
  updateButton.textContent = "检查并更新";
  updateButton.addEventListener("click", () => updateExtension(updateButton));

  const status = document.createElement("div");
  status.className = "perf-check-update-status";
  status.style.cssText = "margin: 6px 4px; font-size: 0.85em; line-height: 1.5; opacity: 0.75;";
  status.textContent = "打开后是酒馆卡顿自检面板，可测流畅度、启动和打开聊天耗时。";

  const entriesRow = document.createElement("div");
  entriesRow.style.cssText = "margin: 10px 4px 4px; display: flex; flex-wrap: wrap; gap: 6px 16px; font-size: 0.9em;";
  const entriesTitle = document.createElement("div");
  entriesTitle.textContent = "打开方式";
  entriesTitle.style.cssText = "width: 100%; margin-bottom: 2px; opacity: 0.75;";
  entriesRow.appendChild(entriesTitle);

  const current = readEntries();
  [
    ["fab", "悬浮球"],
    ["quickReply", "快捷回复"],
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
      setExtensionStatus(`已${input.checked ? "开启" : "关闭"}${label}入口。`);
    });
    const text = document.createElement("span");
    text.textContent = label;
    wrapper.append(input, text);
    entriesRow.appendChild(wrapper);
  });

  const entriesNote = document.createElement("div");
  entriesNote.style.cssText = "width: 100%; margin-top: 2px; font-size: 0.85em; opacity: 0.6; line-height: 1.5;";
  entriesNote.textContent = "两项都能关。关掉后可用上方的“打开性能检测”按钮进入。";
  entriesRow.appendChild(entriesNote);

  const actionRow = document.createElement("div");
  actionRow.style.cssText = "display: flex; gap: 6px; margin: 4px;";
  [openButton, updateButton].forEach((button) => {
    button.style.width = "auto";
    button.style.flex = "0 0 auto";
    button.style.padding = "0 12px";
    actionRow.appendChild(button);
  });

  content.append(actionRow, status, entriesRow);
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
  const result = {
    startupMs,
    domReady: navigation?.domContentLoadedEventEnd ? Math.round(navigation.domContentLoadedEventEnd) : null,
    loaded: navigation?.loadEventEnd ? Math.round(navigation.loadEventEnd) : null,
    startedAt: flag?.startedAt || Date.now(),
    finishedAt: Date.now(),
    userAgent: navigator.userAgent,
    events: (globalThis.__perfCheckStartupEvents || []).slice(0, 60),
    slowListeners: (globalThis.__perfCheckStartupListeners || []).slice(0, 120),
    longTasks: (globalThis.__perfCheckStartupLongTasks || []).slice(0, 120),
    loaf: (globalThis.__perfCheckStartupLoaf || []).slice(0, 80),
    attribution: (globalThis.__perfCheckAttribution || []).slice(0, 600),
  };
  try {
    localStorage.setItem(STARTUP_RESULT_KEY, JSON.stringify(result));
    localStorage.setItem(PC_ATTRIB_RESULT_KEY, JSON.stringify(result.attribution));
  } catch { /* 存储不可用时仅保留内存结果 */ }
  return result;
}

async function completeStartupTest() {
  let flag = null;
  try { flag = JSON.parse(localStorage.getItem(STARTUP_TEST_KEY) || "null"); } catch { flag = null; }
  if (!flag?.active) return;

  persistStartupData(flag);
  try { localStorage.removeItem(STARTUP_TEST_KEY); } catch { /* 忽略 */ }

  // APP_READY 后继续保留 3 秒抓齐延迟绑定控件与启动尾音，然后彻底卸载钩子
  window.setTimeout(() => {
    try { startupHooksCleanup?.(); } catch { /* 忽略 */ }
    startupHooksCleanup = null;
    persistStartupData(flag);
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
}

if (document.readyState === "loading") {
  document.addEventListener("DOMContentLoaded", initializePerfCheck, { once: true });
} else {
  initializePerfCheck();
}
