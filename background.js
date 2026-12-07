chrome.runtime.onMessage.addListener((request, sender, sendResponse) => {
  if (request.type === "GET_ACTIVE_TAB") {
    resolveTargetTab(sender)
      .then(tab => sendResponse({ ok: true, tab: tab ? { id: tab.id, url: tab.url, windowId: tab.windowId } : null }))
      .catch(error => sendResponse({ ok: false, error: error?.message || String(error) }));
    return true;
  }
  if (request.type === "CAPTURE_VISIBLE_TAB") {
    captureVisibleTab(sender)
      .then(dataUri => sendResponse({ ok: true, dataUri }))
      .catch(error => sendResponse({ ok: false, error: error?.message || String(error) }));
    return true;
  }
  if (request.type === "GET_PAGE_ERROR_LOGS") {
    resolveTargetTab(sender).then(tab => getPageErrorLogs(tab?.id))
      .then(logs => sendResponse({ ok: true, logs }))
      .catch(error => sendResponse({ ok: false, error: error?.message || String(error) }));
    return true;
  }
});

// 消息来自嵌在网页里的面板 iframe 时，sender.tab 就是宿主页面；否则取当前窗口的活动标签页
async function resolveTargetTab(sender) {
  if (sender?.tab?.id) return sender.tab;
  const [tab] = await chrome.tabs.query({ active: true, lastFocusedWindow: true });
  return tab || null;
}

const wait = (ms) => new Promise(resolve => setTimeout(resolve, ms));

async function captureVisibleTab(sender) {
  const tab = await resolveTargetTab(sender);
  if (!tab) throw new Error("未找到当前标签页");
  const verifyActive = async () => {
    const [active] = await chrome.tabs.query({ active: true, windowId: tab.windowId });
    if (active?.id !== tab.id) throw new Error("截屏期间切换了标签页，请重新打开面板");
  };
  const capture = async () => {
    await verifyActive();
    const image = await chrome.tabs.captureVisibleTab(tab.windowId, { format: "png" });
    await verifyActive();
    return image;
  };
  try {
    return await capture();
  } catch (error) {
    // Chrome 限制每秒最多 2 次截屏，等待后重试一次
    if (!/MAX_CAPTURE_VISIBLE_TAB_CALLS_PER_SECOND/i.test(String(error?.message || error))) throw error;
    await wait(600);
    return capture();
  }
}

async function getPageErrorLogs(tabId) {
  if (!tabId) return { network: [] };
  const [result] = await chrome.scripting.executeScript({
    target: { tabId },
    world: "MAIN",
    func: () => {
      const pool = window.__LINEAR_LOGS_POOL__ || { network: [] };
      const now = Date.now();
      const maxAge = 3 * 60 * 1000;
      const clean = (items) => (Array.isArray(items) ? items : [])
        .filter(item => !item._ts || now - item._ts < maxAge)
        .slice(-10)
        .map(item => ({
          url: item.url ? String(item.url) : "",
          method: item.method ? String(item.method) : "",
          status: item.status !== undefined ? String(item.status) : "",
          time: item.time ? String(item.time) : ""
        }));
      return { network: clean(pool.network) };
    }
  });
  return result?.result || { network: [] };
}

// 点击插件图标：在当前页面注入侧栏
chrome.action.onClicked.addListener(async (tab) => {
  if (!tab?.id) return;

  // 通知当前页面切换面板显示
  try {
    await chrome.tabs.sendMessage(tab.id, { type: "TOGGLE_PANEL" });
  } catch (e) {
    // 只有页面里确实没有接收方时才注入，避免面板被切换两次
    if (!/Receiving end does not exist|Could not establish connection/i.test(String(e?.message || e))) {
      console.warn("切换面板失败:", e?.message || e);
      return;
    }
    try {
      await chrome.scripting.executeScript({
        target: { tabId: tab.id },
        files: ["panel-injector.js"]
      });
    } catch (injectError) {
      // chrome://、应用商店、PDF 等受限页面无法注入
      console.warn("当前页面不支持注入面板:", tab.url, injectError?.message || injectError);
    }
  }
});
