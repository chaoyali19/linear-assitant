if (!window.__LINEAR_LOGS_POOL__) {
  window.__LINEAR_LOGS_POOL__ = { network: [], console: [] };
  const MAX_LOG_SIZE = 10; 
  const LOG_EXPIRE_MS = 3 * 60 * 1000; // 设定报错信息的有效期为 3 分钟

  // 1. 【新增】自动清理过期日志
  const cleanExpired = () => {
    const now = Date.now();
    // 只保留距今 3 分钟以内的报错
    window.__LINEAR_LOGS_POOL__.network = window.__LINEAR_LOGS_POOL__.network.filter(log => now - log._ts < LOG_EXPIRE_MS);
    window.__LINEAR_LOGS_POOL__.console = window.__LINEAR_LOGS_POOL__.console.filter(log => now - log._ts < LOG_EXPIRE_MS);
  };

  // 2. 【新增】监听 SPA 路由变化，切换页面时自动清空历史错误池
  const clearLogs = () => {
    window.__LINEAR_LOGS_POOL__ = { network: [], console: [] };
  };
  window.addEventListener('popstate', clearLogs);
  const originalPushState = history.pushState;
  history.pushState = function(...args) {
    clearLogs();
    return originalPushState.apply(this, args);
  };
  const originalReplaceState = history.replaceState;
  history.replaceState = function(...args) {
    clearLogs();
    return originalReplaceState.apply(this, args);
  };

  const isNoise = (target) => {
    if (!target) return true;
    const noiseKeywords = ['chrome-extension://', 'doubleclick', 'google-analytics', 'analytics.js', 'favicon.ico'];
    return noiseKeywords.some(keyword => String(target).toLowerCase().includes(keyword));
  };

  const getFetchUrl = (target) => {
    if (!target) return "";
    if (typeof target === "string") return target;
    if (target instanceof URL) return target.href;
    if (target instanceof Request) return target.url;
    return String(target);
  };

  // 从响应体里提取可检索的错误摘要：错误码、错误消息、traceId。
  // 这些才是 Linear 查重时真正能命中的关键词，光有 "500" 搜不出任何东西。
  const ERROR_KEY_PATTERN = /^(code|error|errorCode|error_code|errno|status|msg|message|detail|errorMessage|error_message|traceId|trace_id|requestId|request_id|reason)$/i;
  // 这些 key 通常是包装层，内层才是真正的错误字段
  const WRAPPER_KEY_PATTERN = /^(error|errors|data|result|response|payload)$/i;
  const MAX_DETAIL_LENGTH = 200;
  const MAX_BODY_LENGTH = 20000;

  const pickErrorDetail = (value, depth) => {
    if (value == null || depth > 3) return "";
    if (typeof value === "string") return value.trim();
    if (typeof value === "number" || typeof value === "boolean") return String(value);
    if (Array.isArray(value)) {
      return value.map(item => pickErrorDetail(item, depth + 1)).filter(Boolean).join("; ");
    }
    if (typeof value !== "object") return "";
    const parts = [];
    let hasDirectField = false;
    for (const [key, item] of Object.entries(value)) {
      if (!ERROR_KEY_PATTERN.test(key)) continue;
      const text = pickErrorDetail(item, depth + 1);
      if (!text) continue;
      hasDirectField = true;
      // 包装层（error / errors / data ...）只取内层内容，不加 key 前缀
      parts.push(WRAPPER_KEY_PATTERN.test(key) && typeof item === "object" ? text : `${key}=${text}`);
    }
    // 顶层没有可识别字段时，向下钻一层常见包装结构
    if (!hasDirectField) {
      for (const [key, item] of Object.entries(value)) {
        if (!WRAPPER_KEY_PATTERN.test(key)) continue;
        const text = pickErrorDetail(item, depth + 1);
        if (text) parts.push(text);
      }
    }
    return parts.join(", ");
  };

  const extractErrorDetail = (raw) => {
    const text = String(raw || "").slice(0, MAX_BODY_LENGTH).trim();
    if (!text) return "";
    let detail = "";
    try {
      detail = pickErrorDetail(JSON.parse(text), 0);
    } catch {
      // 非 JSON：取首行，压缩空白
      detail = text.split(/\r?\n/).find(line => line.trim()) || "";
    }
    detail = detail.replace(/\s+/g, " ").trim();
    return detail.slice(0, MAX_DETAIL_LENGTH);
  };

  // 读取响应体但不能影响页面：clone 后异步读取，失败就静默跳过。
  const readResponseDetail = (response, onDetail) => {
    try {
      const clone = response.clone();
      clone.text().then(raw => {
        const detail = extractErrorDetail(raw);
        if (detail) onDetail(detail);
      }).catch(() => {});
    } catch {}
  };

  const pushNetworkLog = (log) => {
    if (isNoise(log.url)) return;
    cleanExpired();
    window.__LINEAR_LOGS_POOL__.network.push({
      url: log.url,
      method: log.method || "GET",
      status: log.status,
      detail: log.detail || "",
      time: new Date().toLocaleTimeString(),
      _ts: Date.now()
    });
    if (window.__LINEAR_LOGS_POOL__.network.length > MAX_LOG_SIZE) window.__LINEAR_LOGS_POOL__.network.shift();
  };

  const originalFetch = window.fetch;
  window.fetch = async function(...args) {
    const requestUrl = getFetchUrl(args[0]);
    const requestMethod = args[1]?.method || (args[0] instanceof Request ? args[0].method : "GET");
    try {
      const response = await originalFetch.apply(this, args);
      if (response.status >= 400) {
        const entry = { url: requestUrl, method: requestMethod, status: response.status };
        pushNetworkLog(entry);
        readResponseDetail(response, detail => {
          if (isNoise(requestUrl)) return;
          const pool = window.__LINEAR_LOGS_POOL__.network;
          const target = pool.findLast(item => item.url === entry.url && item.status === entry.status && !item.detail);
          if (target) target.detail = detail;
        });
      }
      return response;
    } catch (error) {
      pushNetworkLog({
        url: requestUrl,
        method: requestMethod,
        status: "FETCH_ERROR",
        detail: extractErrorDetail(error?.message || "")
      });
      throw error;
    }
  };

  const originalXhrOpen = XMLHttpRequest.prototype.open;
  const originalXhrSend = XMLHttpRequest.prototype.send;
  XMLHttpRequest.prototype.open = function(method, url, ...rest) {
    this.__linearAssistantMeta = { method, url: getFetchUrl(url) };
    return originalXhrOpen.call(this, method, url, ...rest);
  };
  XMLHttpRequest.prototype.send = function(...args) {
    this.addEventListener("loadend", function() {
      const meta = this.__linearAssistantMeta || {};
      if (this.status >= 400 && !isNoise(meta.url)) {
        let detail = "";
        try {
          // responseType 为 "" 或 "text" 时才能安全读取文本
          if (!this.responseType || this.responseType === "text") detail = extractErrorDetail(this.responseText);
        } catch {}
        pushNetworkLog({
          url: meta.url,
          method: meta.method,
          status: this.status,
          detail
        });
      }
    });
    this.addEventListener("error", function() {
      const meta = this.__linearAssistantMeta || {};
      pushNetworkLog({
        url: meta.url,
        method: meta.method,
        status: "XHR_ERROR"
      });
    });
    return originalXhrSend.apply(this, args);
  };

  const originalConsoleError = console.error;
  console.error = function(...args) {
    originalConsoleError.apply(console, args); 
    const errMsg = args.map(arg => {
      try {
        return typeof arg === 'object' ? JSON.stringify(arg) : String(arg);
      } catch (e) {
        return String(arg);
      }
    }).join(' ');
    if (!isNoise(errMsg)) {
      cleanExpired(); // 每次记录前，先清理一遍过期数据
      window.__LINEAR_LOGS_POOL__.console.push({ 
        message: errMsg.substring(0, 300), 
        time: new Date().toLocaleTimeString(),
        _ts: Date.now()
      });
      if (window.__LINEAR_LOGS_POOL__.console.length > MAX_LOG_SIZE) window.__LINEAR_LOGS_POOL__.console.shift();
    }
  };
}
