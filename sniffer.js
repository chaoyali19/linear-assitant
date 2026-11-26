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

  const pushNetworkLog = (log) => {
    if (isNoise(log.url)) return;
    cleanExpired();
    window.__LINEAR_LOGS_POOL__.network.push({
      url: log.url,
      method: log.method || "GET",
      status: log.status,
      response: String(log.response || "").substring(0, 500),
      time: new Date().toLocaleTimeString(),
      _ts: Date.now()
    });
    if (window.__LINEAR_LOGS_POOL__.network.length > MAX_LOG_SIZE) window.__LINEAR_LOGS_POOL__.network.shift();
  };

  const getXhrResponseText = (xhr) => {
    try {
      return xhr.responseText || xhr.statusText || "";
    } catch (e) {
      return xhr.statusText || "";
    }
  };

  const originalFetch = window.fetch;
  window.fetch = async function(...args) {
    const requestUrl = getFetchUrl(args[0]);
    const requestMethod = args[1]?.method || (args[0] instanceof Request ? args[0].method : "GET");
    try {
      const response = await originalFetch.apply(this, args);
      if (!response.ok && !isNoise(requestUrl)) {
        try {
          const clone = response.clone();
          const resText = await clone.text();
          pushNetworkLog({
            url: requestUrl,
            method: requestMethod,
            status: response.status,
            response: resText
          });
        } catch (e) {}
      }
      return response;
    } catch (error) {
      pushNetworkLog({
        url: requestUrl,
        method: requestMethod,
        status: "FETCH_ERROR",
        response: error?.message || String(error)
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
        pushNetworkLog({
          url: meta.url,
          method: meta.method,
          status: this.status,
          response: getXhrResponseText(this)
        });
      }
    });
    this.addEventListener("error", function() {
      const meta = this.__linearAssistantMeta || {};
      pushNetworkLog({
        url: meta.url,
        method: meta.method,
        status: "XHR_ERROR",
        response: "XMLHttpRequest network error"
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
