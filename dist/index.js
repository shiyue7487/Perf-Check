// ---- 条件化交互归属挂钩 ----
// 仅在“启动检测”触发的刷新轮次启用：包装 addEventListener，在注册
// click/change/input 监听时抓取调用栈里的扩展脚本路径，建立"控件 -> 来源文件"映射。
// 平时不安装、零开销；抓栈逻辑全部 try/catch，参数原样透传，不改变原有行为。
const PC_ATTRIB_RESULT_KEY = "perfCheck.attributionResult";
(function installInteractionAttribution() {
  let active = false;
  try {
    const flag = JSON.parse(localStorage.getItem("perfCheck.startupTest") || "null");
    active = Boolean(flag && flag.active);
  } catch { active = false; }
  globalThis.__perfCheckAttribution = [];
  if (!active) return;

  const records = globalThis.__perfCheckAttribution;
  const LIMIT = 600;
  const INTERACTION_TYPES = new Set(["click", "change", "input"]);
  const nativeAdd = EventTarget.prototype.addEventListener;

  function sourceFromStack(stack) {
    const found = String(stack || "").match(/\/scripts\/extensions\/[^)\s:"']+\.js/g) || [];
    for (const url of found) {
      if (url.indexOf("Perf-Check") === -1) return url;
    }
    return "";
  }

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

  EventTarget.prototype.addEventListener = function (type, listener, options) {
    try {
      if (INTERACTION_TYPES.has(type)) {
        const source = sourceFromStack(new Error().stack);
        const el = describeTarget(this);
        if (source && el && records.length < LIMIT) {
          records.push({ type, source, el, at: Math.round(performance.now()) });
        }
      }
    } catch { /* 抓栈失败不影响监听注册 */ }
    return nativeAdd.call(this, type, listener, options);
  };
})();

const DISPLAY_NAME = "性能检测 · 测试版";
const EXTENSION_ID = "third-party/Perf-Check";
const CONTROLS_ID = "perf-check-extension-entry";
const ENTRY_KEY = "perfCheck.entries.v1";
const DEFAULT_ENTRIES = { fab: true, quickReply: false };
const STARTUP_TEST_KEY = "perfCheck.startupTest";
const STARTUP_RESULT_KEY = "perfCheck.startupResult";
let mountPromise = null;
let controlsObserver = null;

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

async function completeStartupTest() {
  let flag = null;
  try { flag = JSON.parse(localStorage.getItem(STARTUP_TEST_KEY) || "null"); } catch { flag = null; }
  if (!flag?.active) return;

  const startupMs = Math.round(globalThis.__perfCheckAppReady ?? performance.now());
  const result = {
    startupMs,
    startedAt: flag.startedAt,
    finishedAt: Date.now(),
    userAgent: navigator.userAgent,
    attribution: globalThis.__perfCheckAttribution || [],
  };
  try {
    localStorage.setItem(STARTUP_RESULT_KEY, JSON.stringify(result));
    localStorage.setItem(PC_ATTRIB_RESULT_KEY, JSON.stringify(result.attribution));
    localStorage.removeItem(STARTUP_TEST_KEY);
  } catch { /* 存储不可用时仅保留内存结果 */ }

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
    eventSource.on(event_types.APP_READY, () => {
      if (globalThis.__perfCheckAppReady === undefined) {
        globalThis.__perfCheckAppReady = performance.now();
      }
      void completeStartupTest();
    });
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
