(() => {
  const panelId = "__linear_assistant_panel__";
  if (document.getElementById(panelId)) return;

  const root = document.documentElement;
  const defaultWidth = "max(30vw, min(320px, 78vw))";
  let width = defaultWidth;
  const frame = document.createElement("iframe");
  const grip = document.createElement("div");
  const toast = document.createElement("div");
  const url = chrome.runtime.getURL("popup.html");
  const extensionOrigin = url.slice(0, url.lastIndexOf("/"));
  frame.id = panelId;
  frame.src = url;
  frame.title = "跟班研墨";
  frame.style.cssText = `
    all: initial !important;
    position: fixed !important;
    inset: 0 0 0 auto !important;
    width: ${width} !important;
    height: 100dvh !important;
    z-index: 2147483647 !important;
    border: 0 !important;
    border-left: 1px solid #dcdce9 !important;
    box-sizing: border-box !important;
    background: #fff !important;
    box-shadow: -5px 0 20px #19182728 !important;
  `;
  grip.tabIndex = 0;
  grip.title = "拖动调整侧栏宽度";
  grip.setAttribute("role", "separator");
  grip.setAttribute("aria-label", "调整侧栏宽度");
  grip.setAttribute("aria-orientation", "vertical");
  grip.setAttribute("aria-controls", panelId);
  grip.style.cssText = `
    all: initial !important;
    position: fixed !important;
    top: 0 !important;
    width: 10px !important;
    height: 100dvh !important;
    z-index: 2147483647 !important;
    cursor: col-resize !important;
    touch-action: none !important;
    user-select: none !important;
    background: linear-gradient(#aaa0d6,#aaa0d6) center / 3px 32px no-repeat !important;
  `;
  toast.setAttribute("role", "status");
  toast.style.cssText = `
    all: initial !important;
    position: fixed !important;
    right: 18px !important;
    top: 18px !important;
    z-index: 2147483647 !important;
    padding: 10px 16px !important;
    border: 1px solid #c5e6d6 !important;
    border-radius: 12px !important;
    background: #ecfbf2 !important;
    color: #155637 !important;
    box-shadow: 0 5px 24px #19182726 !important;
    font: 600 14px/1.5 system-ui, sans-serif !important;
    pointer-events: none !important;
  `;

  let opened = true;
  let ready = false;
  let imageOverlayOpen = false;
  let captureId = 0;
  let capturing = false;
  let restoreTimer;
  let toastTimer;
  let drag;
  frame.style.setProperty("display", "none", "important");
  grip.style.setProperty("display", "none", "important");

  function clearToast() {
    clearTimeout(toastTimer);
    toast.remove();
  }

  function showSuccessToast() {
    clearToast();
    toast.textContent = "Issue 创建成功";
    root.append(toast);
    toastTimer = setTimeout(clearToast, 3200);
  }

  function showPanel() {
    frame.style.setProperty("display", "block", "important");
    updateDockWidth();
  }

  function updateDockWidth() {
    if (!imageOverlayOpen) frame.style.setProperty("width", width, "important");
    const gripVisible = frame.style.display !== "none" && !imageOverlayOpen;
    grip.style.setProperty("right", `calc(${width} - 5px)`, "important");
    grip.style.setProperty("display", gripVisible ? "block" : "none", "important");
    const max = Math.floor(innerWidth * .78);
    grip.setAttribute("aria-valuemin", String(Math.min(max, 320)));
    grip.setAttribute("aria-valuemax", String(max));
    if (gripVisible) {
      grip.setAttribute("aria-valuenow", String(Math.round(frame.getBoundingClientRect().width)));
    }
  }

  function resizeDock(pixels) {
    const max = Math.round(innerWidth * .78);
    const clamped = Math.min(max, Math.max(Math.min(max, 320), Math.round(pixels)));
    width = `clamp(min(320px, 78vw), ${clamped}px, 78vw)`;
    updateDockWidth();
  }

  grip.addEventListener("pointerdown", event => {
    if (!event.isPrimary || event.button !== 0) return;
    drag = { id: event.pointerId, x: event.clientX, width: frame.getBoundingClientRect().width };
    grip.setPointerCapture(event.pointerId);
  });
  grip.addEventListener("pointermove", event => {
    if (drag?.id === event.pointerId) resizeDock(drag.width + drag.x - event.clientX);
  });
  grip.addEventListener("lostpointercapture", () => { drag = undefined; });
  grip.addEventListener("dblclick", () => {
    width = defaultWidth;
    updateDockWidth();
  });
  grip.addEventListener("keydown", event => {
    if (event.key !== "ArrowLeft" && event.key !== "ArrowRight") return;
    event.preventDefault();
    resizeDock(frame.getBoundingClientRect().width + (event.key === "ArrowLeft" ? 24 : -24));
  });
  window.addEventListener("resize", updateDockWidth);

  function requestCapture(options = {}) {
    clearToast();
    const id = ++captureId;
    frame.contentWindow.postMessage({ type: "PANEL_VISIBLE", id, ...options }, extensionOrigin);
    return id;
  }

  function closePanel() {
    opened = false;
    frame.style.setProperty("display", "none", "important");
    resizeForImage(false);
    frame.contentWindow.postMessage({ type: "PANEL_HIDDEN" }, extensionOrigin);
  }

  // 等浏览器真的把「面板已隐藏」的帧画出来，再触发截图。
  // 只等一帧 rAF 是没用的：rAF 回调在绘制之前执行，截图此时仍是上一帧（带面板）。
  function nextPaint() {
    return new Promise(resolve => {
      let settled = false;
      const done = () => {
        if (settled) return;
        settled = true;
        resolve();
      };
      requestAnimationFrame(() => requestAnimationFrame(done));
      // 后台标签页不触发 rAF 时兜底，避免一直卡在隐藏状态
      setTimeout(done, 300);
    });
  }

  // 抓取页面证据前先把插件自己的界面（侧栏 + 拖拽条）藏掉并等重绘完成，
  // 这样截出来的永远只有网页本身，不会出现插件面板。
  async function capturePage() {
    if (capturing) return;
    capturing = true;
    try {
      const wasVisible = frame.style.display !== "none" || grip.style.display !== "none";
      frame.style.setProperty("display", "none", "important");
      grip.style.setProperty("display", "none", "important");
      updateDockWidth();
      if (wasVisible) {
        void frame.offsetWidth; // 强制同步布局，让隐藏立刻生效
        await nextPaint();
        await new Promise(resolve => setTimeout(resolve, 80)); // 再给合成器留一帧
      }
      const id = requestCapture({ capture: true });
      clearTimeout(restoreTimer);
      // 万一截图请求没有回音，别把侧栏永久藏起来
      restoreTimer = setTimeout(() => {
        if (id === captureId && frame.style.display === "none") showPanel();
      }, 12000);
    } finally {
      capturing = false;
    }
  }

  function resizeForImage(fullscreen) {
    imageOverlayOpen = fullscreen;
    frame.style.setProperty("width", fullscreen ? "100vw" : width, "important");
    frame.style.setProperty("border-left-width", fullscreen ? "0" : "1px", "important");
    updateDockWidth();
  }

  frame.addEventListener("load", () => {
    ready = true;
    if (opened) requestCapture();
  });
  window.addEventListener("message", event => {
    if (event.source !== frame.contentWindow || event.origin !== extensionOrigin) return;
    if (event.data?.type === "CLOSE_ASSISTANT_PANEL") closePanel();
    if (event.data?.type === "ISSUE_CREATED" && opened) {
      closePanel();
      showSuccessToast();
    }
    if (event.data?.type === "IMAGE_OVERLAY" && opened) resizeForImage(event.data.open === true);
    if (event.data?.type === "RECAPTURE_PAGE" && opened && ready && !imageOverlayOpen) {
      // 手动抓证据时先隐藏侧栏并等待重绘，避免把面板本身截进图里。
      void capturePage();
    }
    if (event.data?.type === "SCREENSHOT_DONE" && opened && event.data.id === captureId && frame.style.display === "none") {
      clearTimeout(restoreTimer);
      showPanel();
    }
  });
  chrome.runtime.onMessage.addListener((message, sender, respond) => {
    if (message.type !== "TOGGLE_PANEL") return;
    if (imageOverlayOpen) frame.contentWindow.postMessage({ type: "DISMISS_IMAGE_OVERLAY" }, extensionOrigin);
    else if (opened) closePanel();
    else {
      opened = true;
      if (ready) requestCapture();
    }
    respond({ ok: true });
  });
  root.append(frame, grip);
})();
