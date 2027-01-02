// ---- Perf-Check × ST星馆 双向诊断通信适配器（STDIAG v1 · dev.52）----
// 设计原则：
// 1. 仅在检测到 window.StDiagBridge.postMessage 时激活；普通浏览器独立使用零加载、零开销。
// 2. 省电原则：绝不轮询星馆或拉起 DOM；收到 HOST_STATE { bridgeEnabled: false } 后按钮灰显并保持静默。
// 3. 严格校验协议标识、版本号、消息长度与类型白名单；绝不执行任意 JS，不暴露无关接口。
// 4. 所有调用仅转发至受控门面 globalThis.__perfCheckController 与 globalThis.__perfCheckMonitor。
// 5. 传输报告前做敏感参数脱敏，按 28KB 分片并附 FNV-1a 校验和。

const PROTOCOL = "STDIAG";
const PROTOCOL_VERSION = 1;
const MAX_INBOUND_CHARS = 65536;
const MAX_OUTBOUND_CHARS = 60000;
const CHUNK_SIZE_CHARS = 28000;
const CHUNK_INTERVAL_MS = 15;

const ALLOWED_INBOUND_TYPES = new Set([
  "HELLO",
  "HEARTBEAT",
  "GET_STATUS",
  "HOST_STATE",
  "START_TRACE",
  "STOP_TRACE",
  "PAUSE_TRACE",
  "RESUME_TRACE",
  "START_DAILY",
  "STOP_DAILY",
  "GET_DAILY_REPORT",
  "START_CARD_TIMING",
  "CANCEL_CARD_TIMING",
  "START_STARTUP_TEST",
  "RUN_STATIC_SCAN",
  "LIST_REPORTS",
  "GET_REPORT",
  "OPEN_PANEL",
  "CLOCK_SYNC",
  "FULL_BACKEND_SNAPSHOT",
  "DISK_CACHE_RESULT",
  "FRAME_BREAKDOWN_RESULT",
  "CROSS_LAYER_TIMELINE_RESULT",
  "BACKEND_EXPORT_RESULT",
  "SAFE_BACKUP_PRECHECK_RESULT",
  "SAFE_BACKUP_SNAPSHOT_RESULT",
  "ISOLATION_AUDIT_RESULT",
  "NODE_BENCH_RESULT",
  "NODE_PROFILER_RESULT",
  "BACKEND_RESPONSE_CHUNK",
  "COMMAND_ACK",
  "COMMAND_REJECTED",
]);

const SUPPORTED_COMMANDS = [
  "HELLO",
  "HEARTBEAT",
  "GET_STATUS",
  "HOST_STATE",
  "START_TRACE",
  "STOP_TRACE",
  "START_DAILY",
  "STOP_DAILY",
  "GET_DAILY_REPORT",
  "START_CARD_TIMING",
  "CANCEL_CARD_TIMING",
  "START_STARTUP_TEST",
  "RUN_STATIC_SCAN",
  "LIST_REPORTS",
  "GET_REPORT",
  "OPEN_PANEL",
  "CLOCK_SYNC",
];

const UNSUPPORTED_COMMANDS = ["PAUSE_TRACE", "RESUME_TRACE"];

function fnv1aHex(str) {
  let hash = 0x811c9dc5;
  for (let i = 0; i < str.length; i++) {
    hash ^= str.charCodeAt(i);
    hash = Math.imul(hash, 0x01000193) >>> 0;
  }
  return hash.toString(16).padStart(8, "0");
}

function sanitizeSensitiveText(input) {
  if (typeof input !== "string" || !input) return "";
  return input
    .replace(/([?&](?:token|key|api_key|apikey|access_token|secret|password|passwd|auth|cookie|session)=)[^&#\s"'<>]+/gi, "$1[REDACTED]")
    .replace(/\b(Bearer\s+)[A-Za-z0-9._~+/=-]{8,}/gi, "$1[REDACTED]")
    .replace(/\bsk-[A-Za-z0-9_-]{12,}\b/g, "sk-[REDACTED]");
}

function sanitizeReportSummary(summary) {
  if (!summary || typeof summary !== "object") return null;
  try {
    return JSON.parse(sanitizeSensitiveText(JSON.stringify(summary)));
  } catch {
    return null;
  }
}

function buildFallbackBlindSpots(caps) {
  const c = caps || {};
  const spots = [];
  if (!c.loaf) spots.push("当前内核不支持 LoAF（长动画帧脚本归因不可用）");
  if (!c.longTask) spots.push("当前内核不支持 LongTasks");
  if (!c.eventTiming) spots.push("当前内核不支持 Event Timing（慢交互拆解不可用）");
  if (!c.layoutShift) spots.push("当前内核不支持 Layout Shift（CLS 不可用）");
  if (!c.memory) spots.push("当前内核未暴露 performance.memory");
  if (typeof BroadcastChannel !== "function") spots.push("当前环境不支持 BroadcastChannel（多标签协调受限）");
  spots.push("纯前端无法直接观测 Node.js 内部函数、Android 帧率与温控（需星馆协同采集）");
  return spots;
}

function createAdapter() {
  const bridge = globalThis.StDiagBridge;
  if (!bridge || typeof bridge.postMessage !== "function") return null;
  if (globalThis.__stDiagAdapterInstalled) return globalThis.__stDiagAdapterInstalled;

  const pageInstanceId = `pc-page-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 7)}`;
  let msgSeq = 0;
  let sendingReport = false;
  const hostState = {
    inHost: true,
    bridgeEnabled: false,
    connected: false,
    jointRunning: false,
    fullBackendReady: false,
    autoDegradeOnLowMem: true,
    lockedPolicy: null,
  };

  // ---- 星馆全端后端透传请求池 & 48KB 分片重组器 ----
  const pendingBackendRequests = new Map();
  const backendChunks = new Map();
  const BACKEND_CHUNK_TIMEOUT_MS = 15000;
  let backendReqSeq = 0;

  function makeBackendError(code, message, extra = null) {
    const err = new Error(message || code || "星馆后端请求失败");
    err.code = code || "BACKEND_ERROR";
    err.reason = message || code || "";
    if (extra && typeof extra === "object") {
      if (extra.requestedTier !== undefined) err.requestedTier = extra.requestedTier;
      if (extra.effectiveTier !== undefined) err.effectiveTier = extra.effectiveTier;
      if (extra.degraded !== undefined) err.degraded = Boolean(extra.degraded);
      if (extra.degradeReason !== undefined) err.degradeReason = extra.degradeReason;
      if (extra.command !== undefined) err.command = extra.command;
    }
    return err;
  }

  function settlePendingBackend(requestId, responseType, payload) {
    if (!requestId) return false;
    const entry = pendingBackendRequests.get(requestId);
    if (!entry) return false;
    pendingBackendRequests.delete(requestId);
    backendChunks.delete(requestId);
    if (entry.timer) clearTimeout(entry.timer);
    if (responseType === "COMMAND_REJECTED") {
      const reason = payload?.reason || payload?.message || "星馆拒绝了该请求";
      entry.reject(makeBackendError(payload?.code || "COMMAND_REJECTED", reason, payload));
      return true;
    }
    if (entry.expectTypes && !entry.expectTypes.has(responseType)) {
      entry.reject(makeBackendError("UNEXPECTED_RESPONSE", `收到非预期响应类型：${responseType}`));
      return true;
    }
    entry.resolve(payload);
    return true;
  }

  function handleBackendChunk(requestId, payload) {
    if (!requestId) return;
    const totalChunks = Number(payload?.totalChunks || 0);
    const chunkIndex = Number(payload?.chunkIndex);
    const checksum = String(payload?.checksum || "");
    const responseType = String(payload?.responseType || "");
    const data = typeof payload?.data === "string" ? payload.data : "";
    if (!responseType || totalChunks <= 0 || totalChunks > 200 || !Number.isInteger(chunkIndex) || chunkIndex < 0 || chunkIndex >= totalChunks) {
      settlePendingBackend(requestId, "COMMAND_REJECTED", { code: "INVALID_CHUNK", reason: "分片头参数非法" });
      return;
    }
    let st = backendChunks.get(requestId);
    if (!st || Date.now() - st.startedAt > BACKEND_CHUNK_TIMEOUT_MS) {
      st = { responseType, totalChunks, checksum, chunks: new Array(totalChunks), received: 0, startedAt: Date.now() };
      backendChunks.set(requestId, st);
    }
    if (st.totalChunks !== totalChunks || st.responseType !== responseType) {
      backendChunks.delete(requestId);
      settlePendingBackend(requestId, "COMMAND_REJECTED", { code: "CHUNK_MISMATCH", reason: "分片元信息不一致" });
      return;
    }
    if (st.chunks[chunkIndex] === undefined) st.received += 1;
    st.chunks[chunkIndex] = data;
    if (st.received < st.totalChunks) return;

    backendChunks.delete(requestId);
    const joined = st.chunks.join("");
    if (st.checksum && fnv1aHex(joined) !== st.checksum) {
      settlePendingBackend(requestId, "COMMAND_REJECTED", { code: "CHECKSUM_MISMATCH", reason: "后端分片校验和不一致，已丢弃损坏数据" });
      return;
    }
    try {
      const parsed = JSON.parse(joined);
      settlePendingBackend(requestId, st.responseType, parsed);
    } catch {
      settlePendingBackend(requestId, "COMMAND_REJECTED", { code: "CHUNK_PARSE_ERROR", reason: "后端分片 JSON 解析失败" });
    }
  }

  function rejectAllPendingBackend(code, message) {
    for (const [reqId, entry] of Array.from(pendingBackendRequests.entries())) {
      pendingBackendRequests.delete(reqId);
      if (entry.timer) clearTimeout(entry.timer);
      entry.reject(makeBackendError(code, message));
    }
    backendChunks.clear();
  }

  function sendBackendRequest(type, payload, expectTypes, timeoutMs = 8000) {
    if (!hostState.bridgeEnabled || !hostState.connected) {
      return Promise.reject(makeBackendError("HOST_DISCONNECTED", "星馆 App 双向桥接未开启或未连接"));
    }
    backendReqSeq += 1;
    const reqId = `pc-be-${backendReqSeq.toString(36)}-${Date.now().toString(36)}`;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        pendingBackendRequests.delete(reqId);
        backendChunks.delete(reqId);
        reject(makeBackendError("TIMEOUT", `请求 ${type} 超时（${timeoutMs}ms）`));
      }, Math.max(1000, Math.min(30000, Number(timeoutMs) || 8000)));
      pendingBackendRequests.set(reqId, {
        type,
        expectTypes: new Set(expectTypes),
        timer,
        resolve,
        reject,
      });
      const ok = send(type, payload || {}, { requestId: reqId });
      if (!ok) {
        pendingBackendRequests.delete(reqId);
        clearTimeout(timer);
        reject(makeBackendError("SEND_FAILED", `发送 ${type} 失败`));
      }
    });
  }

  const adapterOverhead = {
    rxCount: 0,
    txCount: 0,
    totalMs: 0,
    maxMs: 0,
    bytesSent: 0,
    errors: 0,
  };

  function emitHostState() {
    try {
      globalThis.dispatchEvent?.(new CustomEvent("perf-check:st-host-state", { detail: { ...hostState } }));
    } catch { /* 忽略事件派发异常 */ }
  }

  function recordCost(startPerf) {
    const dt = Math.max(0, performance.now() - startPerf);
    adapterOverhead.totalMs = Math.round((adapterOverhead.totalMs + dt) * 10) / 10;
    if (dt > adapterOverhead.maxMs) adapterOverhead.maxMs = Math.round(dt * 10) / 10;
  }

  function nextMsgId() {
    msgSeq += 1;
    return `pc-msg-${msgSeq.toString(36)}-${Date.now().toString(36)}`;
  }

  function send(type, payload = {}, opts = {}) {
    const t0 = performance.now();
    try {
      const env = {
        protocol: PROTOCOL,
        protocolVersion: PROTOCOL_VERSION,
        messageId: nextMsgId(),
        requestId: typeof opts.requestId === "string" ? opts.requestId : "",
        sessionId: typeof opts.sessionId === "string" ? opts.sessionId : "",
        pageInstanceId,
        timestamp: Date.now(),
        type,
        payload: payload && typeof payload === "object" ? payload : {},
      };
      const raw = JSON.stringify(env);
      if (raw.length > MAX_OUTBOUND_CHARS) {
        adapterOverhead.errors += 1;
        return false;
      }
      bridge.postMessage(raw);
      adapterOverhead.txCount += 1;
      adapterOverhead.bytesSent += raw.length;
      return true;
    } catch {
      adapterOverhead.errors += 1;
      return false;
    } finally {
      recordCost(t0);
    }
  }

  function readProbeHealth() {
    const mon = globalThis.__perfCheckMonitor;
    if (!mon) {
      return {
        probeInstalled: false,
        dailyEnabled: false,
        activeObserverCount: 0,
        observerErrorCount: 1,
        lastError: "monitor_missing",
        probeHealthy: false,
        stoppedAtMs: 0,
      };
    }
    try {
      if (typeof mon.getHealth === "function") {
        const h = mon.getHealth() || {};
        return {
          probeInstalled: Boolean(h.probeInstalled !== false),
          dailyEnabled: Boolean(h.dailyEnabled),
          activeObserverCount: Number(h.activeObserverCount || 0) || 0,
          observerErrorCount: Number(h.observerErrorCount || 0) || 0,
          lastError: String(h.lastError || "").slice(0, 120),
          probeHealthy: Boolean(h.probeHealthy),
          stoppedAtMs: Number(h.stoppedAtMs || h.lastStoppedAt || 0) || 0,
        };
      }
      const enabled = Boolean(mon.isEnabled?.());
      return {
        probeInstalled: true,
        dailyEnabled: enabled,
        activeObserverCount: 0,
        observerErrorCount: 0,
        lastError: "monitor_getHealth_unavailable",
        probeHealthy: false,
        stoppedAtMs: 0,
      };
    } catch (err) {
      return {
        probeInstalled: true,
        dailyEnabled: false,
        activeObserverCount: 0,
        observerErrorCount: 1,
        lastError: String(err?.message || err || "probe_health_read_error").slice(0, 120),
        probeHealthy: false,
        stoppedAtMs: 0,
      };
    }
  }

  function readStatusSnapshot() {
    const ctrl = globalThis.__perfCheckController;
    const mon = globalThis.__perfCheckMonitor;
    const probeHealth = readProbeHealth();
    if (ctrl && typeof ctrl.getStatus === "function") {
      return {
        ...ctrl.getStatus(),
        probeHealth,
        adapterOverhead: { ...adapterOverhead },
      };
    }
    const monSummary = mon?.getSummary?.() || null;
    const caps = mon?.capabilities || null;
    return {
      pluginVersion: globalThis.__perfCheckVersion || "1.0.0-dev.55",
      mounted: false,
      traceState: "idle",
      cardState: "idle",
      staticScanning: false,
      sessionId: "",
      modePreset: "extreme",
      manualMode: true,
      durationMs: 0,
      elapsedMs: 0,
      collectors: null,
      dailyEnabled: Boolean(mon?.isEnabled?.()),
      dailyUptimeMs: monSummary?.uptimeMs || 0,
      dailyAnomalies: monSummary?.anomalyTotal || 0,
      capabilities: caps,
      blindSpots: buildFallbackBlindSpots(caps),
      monitorSelfOverhead: monSummary?.selfOverhead || null,
      latestReportId: "",
      recordCount: 0,
      probeHealth,
      adapterOverhead: { ...adapterOverhead },
    };
  }

  async function ensureController() {
    if (globalThis.__perfCheckController) return globalThis.__perfCheckController;
    if (typeof globalThis.__perfCheckMount === "function") {
      try {
        await globalThis.__perfCheckMount();
      } catch {
        return null;
      }
    }
    return globalThis.__perfCheckController || null;
  }

  function sendHelloAck(requestId, announcement = false) {
    const status = readStatusSnapshot();
    send("HELLO_ACK", {
      announcement: Boolean(announcement),
      pluginVersion: status.pluginVersion,
      protocolVersion: PROTOCOL_VERSION,
      buildIdentity: {
        perfCheckBuildId: globalThis.__perfCheckBuildId || `perf-check-v${status.pluginVersion}`,
        diagSchemaVersion: globalThis.__perfCheckSchemaVersion || "1.1",
      },
      pageInstanceId,
      mounted: Boolean(status.mounted),
      capabilities: status.capabilities,
      blindSpots: status.blindSpots,
      supportedCommands: SUPPORTED_COMMANDS,
      unsupportedCommands: UNSUPPORTED_COMMANDS,
      status,
    }, { requestId, sessionId: status.sessionId || "" });
  }

  function sendReportObjectChunked(requestId, sessionId, report) {
    if (sendingReport) {
      send("COMMAND_REJECTED", {
        code: "REPORT_BUSY",
        message: "上一份报告正在分片传输中，请稍候重试",
      }, { requestId, sessionId });
      return;
    }
    if (!report) {
      send("COMMAND_REJECTED", {
        code: "REPORT_NOT_FOUND",
        message: "未找到可导出的检测报告",
      }, { requestId, sessionId });
      return;
    }

    const safeFullText = sanitizeSensitiveText(report.fullText || "");
    const safeSummary = sanitizeReportSummary(report.structuredSummary);
    const totalChars = safeFullText.length;
    const totalChunks = Math.max(1, Math.ceil(totalChars / CHUNK_SIZE_CHARS));
    const checksum = fnv1aHex(safeFullText);

    sendingReport = true;
    send("COMMAND_ACK", {
      status: "accepted",
      command: "GET_REPORT",
      reportId: report.reportId,
      type: report.type,
      title: report.title,
      createdAt: report.createdAt,
      summaryText: report.summary,
      structuredSummary: safeSummary,
      totalChunks,
      totalChars,
      checksum,
    }, { requestId, sessionId });

    let idx = 0;
    const sendNext = () => {
      try {
        if (idx < totalChunks) {
          const start = idx * CHUNK_SIZE_CHARS;
          const data = safeFullText.slice(start, start + CHUNK_SIZE_CHARS);
          send("REPORT_CHUNK", {
            reportId: report.reportId,
            chunkIndex: idx,
            totalChunks,
            data,
          }, { requestId, sessionId });
          idx += 1;
          globalThis.setTimeout(sendNext, CHUNK_INTERVAL_MS);
          return;
        }
        send("REPORT_COMPLETED", {
          reportId: report.reportId,
          totalChunks,
          totalChars,
          checksum,
          type: report.type,
          title: report.title,
          createdAt: report.createdAt,
          summaryText: report.summary,
        }, { requestId, sessionId });
      } finally {
        if (idx >= totalChunks) sendingReport = false;
      }
    };
    globalThis.setTimeout(sendNext, 0);
  }

  async function sendReportChunked(requestId, sessionId, reportId) {
    const ctrl = await ensureController();
    if (!ctrl || typeof ctrl.getReport !== "function") {
      send("COMMAND_REJECTED", {
        code: "NOT_READY",
        message: "Perf-Check 面板尚未挂载完成，暂时无法读取报告",
      }, { requestId, sessionId });
      return;
    }
    const report = reportId === "daily-live" && typeof ctrl.getDailyReport === "function"
      ? await ctrl.getDailyReport()
      : ctrl.getReport(reportId || "");
    sendReportObjectChunked(requestId, sessionId, report);
  }

  async function handleMessage(rawJson) {
    const t0 = performance.now();
    adapterOverhead.rxCount += 1;
    let msg;
    try {
      if (typeof rawJson !== "string" || !rawJson || rawJson.length > MAX_INBOUND_CHARS) {
        adapterOverhead.errors += 1;
        send("ERROR", { code: "INVALID_MESSAGE_SIZE", message: "消息为空或超过 64KB 限制" });
        return;
      }
      msg = JSON.parse(rawJson);
    } catch {
      adapterOverhead.errors += 1;
      send("ERROR", { code: "INVALID_JSON", message: "消息不是合法 JSON" });
      return;
    } finally {
      recordCost(t0);
    }

    if (!msg || typeof msg !== "object" || Array.isArray(msg)) {
      adapterOverhead.errors += 1;
      send("ERROR", { code: "INVALID_ENVELOPE", message: "消息结构非法" });
      return;
    }
    const requestId = typeof msg.requestId === "string" ? msg.requestId.slice(0, 64) : "";
    const sessionId = typeof msg.sessionId === "string" ? msg.sessionId.slice(0, 64) : "";

    if (msg.protocol !== PROTOCOL) {
      adapterOverhead.errors += 1;
      send("ERROR", { code: "INVALID_PROTOCOL", message: "协议标识不匹配" }, { requestId, sessionId });
      return;
    }
    if (msg.protocolVersion !== PROTOCOL_VERSION) {
      adapterOverhead.errors += 1;
      send("ERROR", {
        code: "PROTOCOL_VERSION_MISMATCH",
        message: `不支持的协议版本：${msg.protocolVersion}`,
        supportedVersion: PROTOCOL_VERSION,
      }, { requestId, sessionId });
      return;
    }
    if (typeof msg.type !== "string" || !ALLOWED_INBOUND_TYPES.has(msg.type)) {
      adapterOverhead.errors += 1;
      send("COMMAND_REJECTED", {
        code: "UNKNOWN_COMMAND",
        message: `不支持的指令类型：${String(msg.type || "")}`,
      }, { requestId, sessionId });
      return;
    }

    const payload = msg.payload && typeof msg.payload === "object" && !Array.isArray(msg.payload)
      ? msg.payload
      : {};

    switch (msg.type) {
      case "HELLO": {
        hostState.bridgeEnabled = true;
        hostState.connected = true;
        emitHostState();
        sendHelloAck(requestId, false);
        return;
      }
      case "HOST_STATE": {
        hostState.bridgeEnabled = Boolean(payload.bridgeEnabled);
        hostState.connected = Boolean(payload.connected ?? payload.bridgeEnabled);
        hostState.jointRunning = Boolean(payload.jointRunning);
        if (payload.fullBackendReady !== undefined) hostState.fullBackendReady = Boolean(payload.fullBackendReady);
        if (payload.autoDegradeOnLowMem !== undefined) hostState.autoDegradeOnLowMem = Boolean(payload.autoDegradeOnLowMem);
        if (payload.lockedPolicy && typeof payload.lockedPolicy === "object") hostState.lockedPolicy = payload.lockedPolicy;
        if (!hostState.bridgeEnabled || !hostState.connected) {
          rejectAllPendingBackend("HOST_DISCONNECTED", "星馆双向桥接已关闭或断开");
        }
        emitHostState();
        return;
      }
      case "BACKEND_RESPONSE_CHUNK": {
        handleBackendChunk(requestId, payload);
        return;
      }
      case "FULL_BACKEND_SNAPSHOT":
      case "DISK_CACHE_RESULT":
      case "FRAME_BREAKDOWN_RESULT":
      case "CROSS_LAYER_TIMELINE_RESULT":
      case "BACKEND_EXPORT_RESULT":
      case "SAFE_BACKUP_PRECHECK_RESULT":
      case "SAFE_BACKUP_SNAPSHOT_RESULT":
      case "ISOLATION_AUDIT_RESULT":
      case "NODE_BENCH_RESULT":
      case "NODE_PROFILER_RESULT":
      case "COMMAND_ACK":
      case "COMMAND_REJECTED": {
        settlePendingBackend(requestId, msg.type, payload);
        return;
      }
      case "HEARTBEAT": {
        const snap = readStatusSnapshot();
        send("HEARTBEAT", {
          serverTimeMs: Date.now(),
          perfNowMs: Math.round(performance.now() * 100) / 100,
          traceState: snap.traceState,
          elapsedMs: snap.elapsedMs,
          mounted: snap.mounted,
          dailyEnabled: Boolean(snap.dailyEnabled),
          probeHealth: snap.probeHealth,
          adapterOverhead: { ...adapterOverhead },
        }, { requestId, sessionId: snap.sessionId || sessionId });
        return;
      }
      case "CLOCK_SYNC": {
        send("CLOCK_SYNC", {
          clientTs: Number(payload.clientTs || 0),
          webWallMs: Date.now(),
          webPerfMs: Math.round(performance.now() * 1000) / 1000,
        }, { requestId, sessionId });
        return;
      }
      case "GET_STATUS": {
        send("STATUS_UPDATE", readStatusSnapshot(), { requestId, sessionId });
        return;
      }
      case "START_DAILY":
      case "STOP_DAILY": {
        const wantEnable = msg.type === "START_DAILY";
        const ctrl = await ensureController();
        const mon = globalThis.__perfCheckMonitor;
        let res;
        if (ctrl?.setDailyEnabled) {
          res = ctrl.setDailyEnabled(wantEnable);
        } else if (mon?.setEnabled) {
          mon.setEnabled(wantEnable);
          const s = mon.getSummary?.();
          res = { ok: true, enabled: Boolean(s?.enabled), uptimeMs: s?.uptimeMs || 0, anomalies: s?.anomalyTotal || 0 };
        } else {
          res = { ok: false, code: "MONITOR_NOT_READY", message: "日常监听未就绪" };
        }
        if (!res?.ok) {
          send("COMMAND_REJECTED", { code: res?.code || "DAILY_FAILED", message: res?.message || "操作失败" }, { requestId, sessionId });
          return;
        }
        send("COMMAND_ACK", { status: "accepted", command: msg.type, enabled: res.enabled }, { requestId, sessionId });
        send("DAILY_STATUS", { enabled: res.enabled, uptimeMs: res.uptimeMs, anomalies: res.anomalies, probeHealth: readProbeHealth() }, { requestId, sessionId });
        return;
      }
      case "GET_DAILY_REPORT": {
        await sendReportChunked(requestId, sessionId, "daily-live");
        return;
      }
      case "START_CARD_TIMING": {
        const ctrl = await ensureController();
        if (!ctrl?.armCardTiming) {
          send("COMMAND_REJECTED", { code: "NOT_READY", message: "面板未就绪" }, { requestId, sessionId });
          return;
        }
        const res = ctrl.armCardTiming({
          onCompleted(cardRes) {
            send("CARD_TIMING_COMPLETED", cardRes, { sessionId });
            send("STATUS_UPDATE", readStatusSnapshot(), { sessionId });
          },
        });
        if (!res?.ok) {
          send("COMMAND_REJECTED", { code: res?.code || "CARD_FAILED", message: res?.message || "无法开始打开聊天计时" }, { requestId, sessionId });
          return;
        }
        send("COMMAND_ACK", { status: "armed", command: "START_CARD_TIMING" }, { requestId, sessionId });
        send("STATUS_UPDATE", readStatusSnapshot(), { sessionId });
        return;
      }
      case "CANCEL_CARD_TIMING": {
        const ctrl = globalThis.__perfCheckController;
        ctrl?.cancelCardTiming?.();
        send("COMMAND_ACK", { status: "cancelled", command: "CANCEL_CARD_TIMING" }, { requestId, sessionId });
        send("STATUS_UPDATE", readStatusSnapshot(), { sessionId });
        return;
      }
      case "START_STARTUP_TEST": {
        const ctrl = await ensureController();
        if (!ctrl?.startStartupTest) {
          send("COMMAND_REJECTED", { code: "NOT_READY", message: "面板未就绪" }, { requestId, sessionId });
          return;
        }
        send("COMMAND_ACK", { status: "accepted", command: "START_STARTUP_TEST", reloading: true }, { requestId, sessionId });
        ctrl.startStartupTest();
        return;
      }
      case "RUN_STATIC_SCAN": {
        const ctrl = await ensureController();
        if (!ctrl?.runStaticScan) {
          send("COMMAND_REJECTED", { code: "NOT_READY", message: "面板未就绪" }, { requestId, sessionId });
          return;
        }
        const res = ctrl.runStaticScan({
          onCompleted(scanRes) {
            send("STATIC_SCAN_COMPLETED", scanRes, { sessionId });
            send("STATUS_UPDATE", readStatusSnapshot(), { sessionId });
          },
        });
        if (!res?.ok) {
          send("COMMAND_REJECTED", { code: res?.code || "SCAN_FAILED", message: res?.message || "静态扫描正在运行" }, { requestId, sessionId });
          return;
        }
        send("COMMAND_ACK", { status: "scanning", command: "RUN_STATIC_SCAN" }, { requestId, sessionId });
        send("STATUS_UPDATE", readStatusSnapshot(), { sessionId });
        return;
      }
      case "LIST_REPORTS": {
        const ctrl = await ensureController();
        if (!ctrl) {
          send("COMMAND_REJECTED", { code: "NOT_READY", message: "面板未就绪" }, { requestId, sessionId });
          return;
        }
        const limit = Math.max(1, Math.min(40, Number(payload.limit || 20) || 20));
        const list = typeof ctrl.listAllReports === "function" ? ctrl.listAllReports(limit) : ctrl.listReports(limit);
        send("REPORT_LIST", { items: list }, { requestId, sessionId });
        return;
      }
      case "OPEN_PANEL": {
        const ctrl = await ensureController();
        ctrl?.openPanel?.();
        send("COMMAND_ACK", { status: "accepted", command: "OPEN_PANEL" }, { requestId, sessionId });
        return;
      }
      case "START_TRACE": {
        const presetRaw = typeof payload.preset === "string" ? payload.preset : "extreme";
        const preset = (presetRaw === "standard" || presetRaw === "deep" || presetRaw === "extreme")
          ? presetRaw
          : "extreme";
        const durationSec = Math.max(0, Math.min(3600, Math.floor(Number(payload.durationSec || 0) || 0)));
        const ctrl = await ensureController();
        if (!ctrl || typeof ctrl.startTrace !== "function") {
          send("COMMAND_REJECTED", {
            code: "PANEL_MOUNT_FAILED",
            message: "Perf-Check 面板挂载失败，无法启动定向检测",
          }, { requestId, sessionId });
          return;
        }
        const res = ctrl.startTrace({
          source: "st-host",
          preset,
          durationSec,
          externalSessionId: sessionId,
          silentUi: payload.silentUi !== false,
          onProgress(progress) {
            send("TRACE_PROGRESS", progress, { sessionId: progress?.sessionId || sessionId });
          },
          onCompleted(done) {
            hostState.jointRunning = false;
            emitHostState();
            const safeSummary = sanitizeReportSummary(done?.summary);
            send("TRACE_COMPLETED", {
              status: done?.status || "completed",
              reason: done?.reason || "",
              message: done?.message || "",
              reportId: done?.reportId || "",
              summary: safeSummary,
            }, { sessionId: done?.sessionId || sessionId });
            send("STATUS_UPDATE", readStatusSnapshot(), { sessionId: done?.sessionId || sessionId });
          },
        });
        if (!res?.ok) {
          send("COMMAND_REJECTED", {
            code: res?.code || "START_FAILED",
            message: res?.message || "无法启动定向检测",
            activeSessionId: res?.sessionId || "",
          }, { requestId, sessionId: res?.sessionId || sessionId });
          return;
        }
        hostState.jointRunning = true;
        emitHostState();
        send("COMMAND_ACK", {
          status: "accepted",
          command: "START_TRACE",
          sessionId: res.sessionId,
          preset: res.preset,
          durationSec: res.durationSec,
          collectors: res.collectors,
        }, { requestId, sessionId: res.sessionId });
        send("STATUS_UPDATE", readStatusSnapshot(), { sessionId: res.sessionId });
        return;
      }
      case "STOP_TRACE": {
        const ctrl = globalThis.__perfCheckController;
        if (!ctrl || typeof ctrl.stopTrace !== "function") {
          send("COMMAND_REJECTED", { code: "NOT_READY", message: "Perf-Check 尚未就绪" }, { requestId, sessionId });
          return;
        }
        const res = ctrl.stopTrace();
        if (!res?.ok) {
          send("COMMAND_REJECTED", {
            code: res?.code || "STOP_FAILED",
            message: res?.message || "当前没有运行中的定向检测",
          }, { requestId, sessionId });
          return;
        }
        send("COMMAND_ACK", {
          status: res.status || "stopping",
          command: "STOP_TRACE",
          sessionId: res.sessionId || sessionId,
        }, { requestId, sessionId: res.sessionId || sessionId });
        send("STATUS_UPDATE", readStatusSnapshot(), { sessionId: res.sessionId || sessionId });
        return;
      }
      case "PAUSE_TRACE":
      case "RESUME_TRACE": {
        send("COMMAND_REJECTED", {
          code: "UNSUPPORTED_COMMAND",
          message: "当前版本暂不支持暂停或恢复定向检测",
        }, { requestId, sessionId });
        return;
      }
      case "GET_REPORT": {
        const targetId = typeof payload.reportId === "string" ? payload.reportId.slice(0, 80) : "";
        await sendReportChunked(requestId, sessionId, targetId);
        return;
      }
    }
  }

  globalThis.__stDiagReceive = function (rawJson) {
    try {
      void handleMessage(rawJson).catch(() => {
        adapterOverhead.errors += 1;
        send("ERROR", { code: "HANDLER_ERROR", message: "适配器处理消息异常" });
      });
    } catch {
      adapterOverhead.errors += 1;
    }
  };

  if (typeof globalThis.addEventListener === "function") {
    globalThis.addEventListener("perf-check:monitor-changed", () => {
      if (!hostState.bridgeEnabled || !hostState.connected) return;
      const mon = globalThis.__perfCheckMonitor;
      const s = mon?.getSummary?.() || null;
      const ph = readProbeHealth();
      send("DAILY_STATUS", {
        enabled: Boolean(ph.dailyEnabled),
        uptimeMs: s?.uptimeMs || 0,
        anomalies: s?.anomalyTotal || 0,
        probeHealth: ph,
      });
    });
    globalThis.addEventListener("pagehide", () => {
      rejectAllPendingBackend("PAGE_EXIT", "页面已退出，挂起请求已取消");
      if (hostState.bridgeEnabled) {
        send("DISCONNECTED", { reason: "pagehide", pageInstanceId });
      }
    });
  }

  const api = {
    pageInstanceId,
    getOverhead: () => ({ ...adapterOverhead }),
    getHostState: () => ({ ...hostState }),
    announce: () => sendHelloAck("", true),
    requestJointTrace(preset = "extreme", durationSec = 0) {
      if (!hostState.bridgeEnabled || !hostState.connected) return false;
      return send("REQUEST_JOINT_TRACE", { preset, durationSec: Math.max(0, Math.floor(Number(durationSec) || 0)) });
    },
    openHostPanel() {
      if (!hostState.bridgeEnabled || !hostState.connected) return false;
      return send("OPEN_HOST_PANEL", {});
    },
    // ---- 阶段 C：6 条星馆全端诊断后端透传请求 ----
    requestFullBackendSnapshot(timeoutMs = 8000) {
      return sendBackendRequest("GET_FULL_BACKEND_SNAPSHOT", {}, ["FULL_BACKEND_SNAPSHOT"], timeoutMs);
    },
    requestDiskCacheScan(timeoutMs = 12000) {
      return sendBackendRequest("REQUEST_DISK_CACHE_SCAN", {}, ["DISK_CACHE_RESULT"], timeoutMs);
    },
    requestFrameBreakdown(action = "snapshot", timeoutMs = 5000) {
      const act = String(action || "snapshot").toLowerCase();
      if (act !== "start" && act !== "stop" && act !== "snapshot") {
        return Promise.reject(makeBackendError("INVALID_ACTION", `不支持的细帧动作：${act}`));
      }
      return sendBackendRequest("REQUEST_FRAME_BREAKDOWN", { action: act }, ["FRAME_BREAKDOWN_RESULT"], timeoutMs);
    },
    requestCrossLayerTimeline(sinceEpochMs, timeoutMs = 8000) {
      const since = Number.isFinite(Number(sinceEpochMs)) && Number(sinceEpochMs) > 0
        ? Math.floor(Number(sinceEpochMs))
        : (Date.now() - 60000);
      return sendBackendRequest("REQUEST_CROSS_LAYER_TIMELINE", { sinceEpochMs: since }, ["CROSS_LAYER_TIMELINE_RESULT"], timeoutMs);
    },
    requestBackendExport(mode, timeoutMs = 10000) {
      const cleanMode = typeof mode === "string" ? mode.trim() : "";
      if (cleanMode !== "full_local" && cleanMode !== "share_redacted") {
        return Promise.reject(makeBackendError("MANUAL_MODE_REQUIRED", "必须由用户手动选择导出模式：full_local 或 share_redacted"));
      }
      return sendBackendRequest("REQUEST_BACKEND_EXPORT", { mode: cleanMode }, ["BACKEND_EXPORT_RESULT"], timeoutMs);
    },
    requestSafeBackupPrecheck(timeoutMs = 8000) {
      return sendBackendRequest("REQUEST_SAFE_BACKUP_PRECHECK", {}, ["SAFE_BACKUP_PRECHECK_RESULT"], timeoutMs);
    },
    requestSafeBackupSnapshot(relPaths = [], timeoutMs = 18000) {
      const list = Array.isArray(relPaths) ? relPaths.slice(0, 200).map((s) => String(s || "").trim()).filter(Boolean) : [];
      return sendBackendRequest("REQUEST_SAFE_BACKUP_SNAPSHOT", { relPaths: list, timeoutMs: 15000 }, ["SAFE_BACKUP_SNAPSHOT_RESULT"], timeoutMs);
    },
    requestIsolationAudit(params = {}, timeoutMs = 8000) {
      const action = String(params?.action || "baseline").toLowerCase();
      return sendBackendRequest("REQUEST_ISOLATION_AUDIT", {
        action,
        auditId: String(params?.auditId || ""),
        testPath: String(params?.testPath || ""),
        triggerSource: String(params?.triggerSource || "perf_check"),
      }, ["ISOLATION_AUDIT_RESULT"], timeoutMs);
    },
    requestNodeBench(timeoutMs = 5500) {
      return sendBackendRequest("REQUEST_NODE_BENCH", { timeoutMs: 2500 }, ["NODE_BENCH_RESULT"], timeoutMs);
    },
    requestNodeProfiler(action = "latest", durationMs = 10000, timeoutMs = 6000) {
      const act = String(action || "latest").toLowerCase();
      if (act !== "start" && act !== "stop" && act !== "latest") {
        return Promise.reject(makeBackendError("INVALID_ACTION", `不支持的 Node 采样动作：${act}`));
      }
      const dur = Math.max(1000, Math.min(10000, Math.floor(Number(durationMs) || 10000)));
      return sendBackendRequest("REQUEST_NODE_PROFILER", { action: act, durationMs: dur }, ["NODE_PROFILER_RESULT"], timeoutMs);
    },
    cancelBackendTask(kind = "all", timeoutMs = 5000) {
      const cleanKind = typeof kind === "string" && kind.trim() ? kind.trim() : "all";
      return sendBackendRequest("CANCEL_BACKEND_TASK", { kind: cleanKind }, ["COMMAND_ACK"], timeoutMs);
    },
  };
  globalThis.__stDiagAdapterInstalled = api;
  sendHelloAck("", true);
  emitHostState();
  return api;
}

try {
  createAdapter();
} catch { /* 隔离初始化异常，绝不影响 Perf-Check 独立使用 */ }

export { createAdapter, sanitizeSensitiveText, fnv1aHex };
