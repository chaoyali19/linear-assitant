// ─── 页面浮动面板注入器 ───
// 点击插件图标时，在当前页面插入/切换浮动面板
// 面板通过 iframe 加载 popup.html，切换页签不会消失

(function () {
  const PANEL_ID = "__linear_assistant_panel__";
  const IFRAME_ID = "__linear_assistant_iframe__";
  const ANNOTATOR_ID = "__linear_assistant_annotator__";
  const PANEL_WIDTH = 420;
  const PANEL_MIN_HEIGHT = 100;

  // 如果面板已存在则切换显隐
  let panel = document.getElementById(PANEL_ID);
  if (panel) {
    const isHidden = panel.style.display === "none";
    panel.style.display = isHidden ? "flex" : "none";
    if (isHidden) {
      // 重新打开时先隐藏，通知 iframe 截图完成后才显示
      panel.style.visibility = "hidden";
      const iframe = document.getElementById(IFRAME_ID);
      if (iframe) iframe.contentWindow?.focus?.();
      // 通知 iframe 重新截图
      if (iframe?.contentWindow) {
        iframe.contentWindow.postMessage({ type: "PANEL_VISIBLE" }, "*");
      }
    }
    return; // ⚠️ 此处 return，但下面的 listener 会在首次注入时注册
  }

  // ─── 创建面板 DOM（初始不可见，等截图完成后再显示） ───
  panel = document.createElement("div");
  panel.id = PANEL_ID;
  panel.style.cssText = `
    position: fixed !important;
    z-index: 2147483647 !important;
    top: 0 !important;
    right: 0 !important;
    width: ${PANEL_WIDTH}px !important;
    height: 100vh !important;
    visibility: hidden !important;
    display: flex !important;
    flex-direction: column !important;
    background: #fff !important;
    box-shadow: -4px 0 24px rgba(0,0,0,0.15) !important;
    font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif !important;
    border: none !important;
    margin: 0 !important;
    padding: 0 !important;
    box-sizing: border-box !important;
  `;

  // ─── 拖拽手柄 ───
  const dragHandle = document.createElement("div");
  dragHandle.id = PANEL_ID + "_drag";
  dragHandle.style.cssText = `
    position: absolute !important;
    top: 0 !important;
    left: 0 !important;
    width: 6px !important;
    height: 100% !important;
    cursor: col-resize !important;
    background: transparent !important;
    z-index: 1 !important;
  `;
  // 双击拖拽手柄关闭面板
  dragHandle.addEventListener("dblclick", closePanel);

  // ─── 关闭按钮 ───
  const closeBtn = document.createElement("div");
  closeBtn.id = PANEL_ID + "_close";
  closeBtn.textContent = "✕";
  closeBtn.title = "关闭面板";
  closeBtn.style.cssText = `
    position: absolute !important;
    top: 8px !important;
    left: -28px !important;
    width: 24px !important;
    height: 24px !important;
    background: #5e6ad2 !important;
    color: white !important;
    border: none !important;
    border-radius: 4px 0 0 4px !important;
    font-size: 13px !important;
    line-height: 24px !important;
    text-align: center !important;
    cursor: pointer !important;
    z-index: 2 !important;
    box-shadow: -2px 0 6px rgba(0,0,0,0.1) !important;
    font-family: sans-serif !important;
  `;
  closeBtn.addEventListener("mouseenter", () => {
    closeBtn.style.background = "#e53e3e";
  });
  closeBtn.addEventListener("mouseleave", () => {
    closeBtn.style.background = "#5e6ad2";
  });
  closeBtn.addEventListener("click", closePanel);

  // ─── iframe 加载 popup.html ───
  const iframe = document.createElement("iframe");
  iframe.id = IFRAME_ID;
  iframe.src = chrome.runtime.getURL("popup.html");
  iframe.style.cssText = `
    width: 100% !important;
    height: 100% !important;
    border: none !important;
    flex: 1 !important;
    background: #fff !important;
  `;
  iframe.setAttribute("allow", "clipboard-read");

  panel.appendChild(dragHandle);
  panel.appendChild(closeBtn);
  panel.appendChild(iframe);
  document.documentElement.appendChild(panel);

  let annotatorState = {
    index: 0,
    total: 0,
    dataUri: "",
    originalDataUri: "",
    annotations: [],
    draft: null,
    start: null,
    drawing: false,
    draggingIndex: -1,
    dragOffset: null,
    mode: "rect",
    syncTimer: null
  };

  function ensureAnnotator() {
    let overlay = document.getElementById(ANNOTATOR_ID);
    if (overlay) return overlay;

    overlay = document.createElement("div");
    overlay.id = ANNOTATOR_ID;
    overlay.style.cssText = `
      position: fixed !important;
      inset: 0 !important;
      z-index: 2147483647 !important;
      display: none !important;
      align-items: center !important;
      justify-content: center !important;
      background: rgba(0,0,0,0.82) !important;
      font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif !important;
    `;
    overlay.innerHTML = `
      <div style="position:relative; width:min(96vw, 1400px); height:92vh; display:flex; flex-direction:column; align-items:center; justify-content:center;">
        <button data-action="close" style="position:absolute; top:8px; right:8px; width:36px; height:36px; border:none; border-radius:18px; background:rgba(255,255,255,0.18); color:#fff; font-size:24px; line-height:36px; cursor:pointer; z-index:2;">×</button>
        <div data-role="stage" style="position:relative; max-width:100%; max-height:calc(92vh - 72px); cursor:crosshair; isolation:isolate;">
          <img data-role="img" style="display:block; max-width:96vw; max-height:calc(92vh - 64px); object-fit:contain; border-radius:6px; user-select:none; box-shadow:0 14px 50px rgba(0,0,0,0.45);">
          <canvas data-role="canvas" style="position:absolute; left:0; top:0; width:100%; height:100%; border-radius:6px; z-index:1;"></canvas>
        </div>
        <div style="min-height:56px; display:flex; align-items:center; justify-content:center; gap:8px; color:white; flex-wrap:wrap; padding-top:8px;">
          <span data-role="counter" style="font-size:13px; min-width:42px; text-align:center;"></span>
          <button data-mode="rect" style="border:none; background:#e53e3e; color:white; border-radius:5px; padding:7px 12px; cursor:pointer; font-weight:700;">红框</button>
          <button data-mode="text" style="border:1px solid rgba(255,255,255,0.38); background:rgba(255,255,255,0.15); color:white; border-radius:5px; padding:7px 12px; cursor:pointer;">文字</button>
          <button data-mode="arrow" style="border:1px solid rgba(255,255,255,0.38); background:rgba(255,255,255,0.15); color:white; border-radius:5px; padding:7px 12px; cursor:pointer;">箭头</button>
          <button data-action="undo" style="border:1px solid rgba(255,255,255,0.38); background:rgba(255,255,255,0.15); color:white; border-radius:5px; padding:7px 12px; cursor:pointer;">撤销</button>
          <button data-action="clear" style="border:1px solid rgba(255,255,255,0.38); background:rgba(255,255,255,0.15); color:white; border-radius:5px; padding:7px 12px; cursor:pointer;">清除全部</button>
          <span data-role="autosave-status" style="font-size:12px; color:rgba(255,255,255,0.76); min-width:64px;">自动保存</span>
        </div>
      </div>
    `;

    const img = overlay.querySelector('[data-role="img"]');
    const canvas = overlay.querySelector('[data-role="canvas"]');
    const closeBtn = overlay.querySelector('[data-action="close"]');
    const clearBtn = overlay.querySelector('[data-action="clear"]');
    const undoBtn = overlay.querySelector('[data-action="undo"]');
    const rectModeBtn = overlay.querySelector('[data-mode="rect"]');
    const textModeBtn = overlay.querySelector('[data-mode="text"]');
    const arrowModeBtn = overlay.querySelector('[data-mode="arrow"]');

    const syncCanvas = () => {
      canvas.width = img.clientWidth;
      canvas.height = img.clientHeight;
      canvas.style.width = `${img.clientWidth}px`;
      canvas.style.height = `${img.clientHeight}px`;
      drawAnnotator();
    };

    const setMode = (mode) => {
      removeTextEditor();
      annotatorState.mode = mode;
      annotatorState.draft = null;
      annotatorState.drawing = false;
      annotatorState.draggingIndex = -1;
      annotatorState.dragOffset = null;
      rectModeBtn.style.background = mode === "rect" ? "#e53e3e" : "rgba(255,255,255,0.15)";
      rectModeBtn.style.border = mode === "rect" ? "none" : "1px solid rgba(255,255,255,0.38)";
      rectModeBtn.style.fontWeight = mode === "rect" ? "700" : "400";
      textModeBtn.style.background = mode === "text" ? "#e53e3e" : "rgba(255,255,255,0.15)";
      textModeBtn.style.border = mode === "text" ? "none" : "1px solid rgba(255,255,255,0.38)";
      textModeBtn.style.fontWeight = mode === "text" ? "700" : "400";
      arrowModeBtn.style.background = mode === "arrow" ? "#e53e3e" : "rgba(255,255,255,0.15)";
      arrowModeBtn.style.border = mode === "arrow" ? "none" : "1px solid rgba(255,255,255,0.38)";
      arrowModeBtn.style.fontWeight = mode === "arrow" ? "700" : "400";
      canvas.style.cursor = mode === "text" ? "text" : "crosshair";
      drawAnnotator();
    };

    img.addEventListener("load", syncCanvas);
    window.addEventListener("resize", syncCanvas);
    closeBtn.addEventListener("click", closeAnnotator);
    rectModeBtn.addEventListener("click", () => setMode("rect"));
    textModeBtn.addEventListener("click", () => setMode("text"));
    arrowModeBtn.addEventListener("click", () => setMode("arrow"));
    undoBtn.addEventListener("click", () => {
      removeTextEditor();
      annotatorState.annotations.pop();
      annotatorState.draft = null;
      drawAnnotator();
      syncAnnotationToPopup();
    });
    clearBtn.addEventListener("click", () => {
      removeTextEditor();
      annotatorState.annotations = [];
      annotatorState.draft = null;
      drawAnnotator();
      syncAnnotationToPopup();
    });
    overlay.addEventListener("click", (event) => {
      if (event.target === overlay) closeAnnotator();
    });

    canvas.addEventListener("pointerdown", (event) => {
      const point = getAnnotatorPoint(event);
      const textIndex = hitTestTextAnnotation(point);
      if (textIndex !== -1) {
        event.preventDefault();
        event.stopPropagation();
        const item = annotatorState.annotations[textIndex];
        annotatorState.draggingIndex = textIndex;
        annotatorState.dragOffset = { x: point.x - item.x, y: point.y - item.y };
        canvas.setPointerCapture(event.pointerId);
        canvas.style.cursor = "grabbing";
        return;
      }
      if (annotatorState.mode === "text") {
        event.preventDefault();
        event.stopPropagation();
        beginTextAnnotation(event);
        return;
      }
      annotatorState.drawing = true;
      annotatorState.start = point;
      annotatorState.draft = annotatorState.mode === "arrow"
        ? { type: "arrow", x1: point.x, y1: point.y, x2: point.x, y2: point.y }
        : { type: "rect", x: point.x, y: point.y, width: 0, height: 0 };
      canvas.setPointerCapture(event.pointerId);
      drawAnnotator();
    });
    canvas.addEventListener("pointermove", (event) => {
      if (annotatorState.draggingIndex !== -1 && annotatorState.dragOffset) {
        const point = getAnnotatorPoint(event);
        const item = annotatorState.annotations[annotatorState.draggingIndex];
        const metrics = getTextMetrics(item);
        item.x = Math.max(0, Math.min(point.x - annotatorState.dragOffset.x, canvas.width - metrics.width));
        item.y = Math.max(0, Math.min(point.y - annotatorState.dragOffset.y, canvas.height - metrics.height));
        drawAnnotator();
        return;
      }
      if (!annotatorState.drawing || !annotatorState.start) {
        const textIndex = hitTestTextAnnotation(getAnnotatorPoint(event));
        canvas.style.cursor = textIndex !== -1
          ? "grab"
          : (annotatorState.mode === "text" ? "text" : "crosshair");
        return;
      }
      const point = getAnnotatorPoint(event);
      annotatorState.draft = annotatorState.mode === "arrow"
        ? { type: "arrow", x1: annotatorState.start.x, y1: annotatorState.start.y, x2: point.x, y2: point.y }
        : { type: "rect", ...normalizeAnnotatorRect(annotatorState.start, point) };
      drawAnnotator();
    });
    canvas.addEventListener("pointerup", (event) => {
      if (annotatorState.draggingIndex !== -1) {
        annotatorState.draggingIndex = -1;
        annotatorState.dragOffset = null;
        canvas.releasePointerCapture(event.pointerId);
        canvas.style.cursor = annotatorState.mode === "text" ? "text" : "crosshair";
        drawAnnotator();
        syncAnnotationToPopup();
        return;
      }
      if (!annotatorState.drawing) return;
      annotatorState.drawing = false;
      const point = getAnnotatorPoint(event);
      if (annotatorState.mode === "arrow") {
        const arrow = { type: "arrow", x1: annotatorState.start.x, y1: annotatorState.start.y, x2: point.x, y2: point.y };
        if (Math.hypot(arrow.x2 - arrow.x1, arrow.y2 - arrow.y1) >= 10) {
          annotatorState.annotations.push(arrow);
          syncAnnotationToPopup();
        }
      } else {
        const rect = normalizeAnnotatorRect(annotatorState.start, point);
        if (rect.width >= 6 && rect.height >= 6) {
          annotatorState.annotations.push({ type: "rect", ...rect });
          syncAnnotationToPopup();
        }
      }
      annotatorState.draft = null;
      canvas.releasePointerCapture(event.pointerId);
      drawAnnotator();
    });
    canvas.addEventListener("pointercancel", () => {
      annotatorState.drawing = false;
      annotatorState.draggingIndex = -1;
      annotatorState.dragOffset = null;
      annotatorState.draft = null;
      drawAnnotator();
    });

    document.documentElement.appendChild(overlay);
    setMode("rect");
    return overlay;
  }

  function getAnnotatorCanvas() {
    return document.getElementById(ANNOTATOR_ID)?.querySelector('[data-role="canvas"]');
  }

  function getAnnotatorPoint(event) {
    const rect = getAnnotatorCanvas().getBoundingClientRect();
    return {
      x: Math.max(0, Math.min(event.clientX - rect.left, rect.width)),
      y: Math.max(0, Math.min(event.clientY - rect.top, rect.height))
    };
  }

  function normalizeAnnotatorRect(start, end) {
    return {
      x: Math.min(start.x, end.x),
      y: Math.min(start.y, end.y),
      width: Math.abs(end.x - start.x),
      height: Math.abs(end.y - start.y)
    };
  }

  function removeTextEditor() {
    const editor = document.getElementById(ANNOTATOR_ID)?.querySelector('[data-role="text-editor"]');
    if (editor) editor.remove();
  }

  function beginTextAnnotation(event) {
    removeTextEditor();
    const overlay = ensureAnnotator();
    const stage = overlay.querySelector('[data-role="stage"]');
    const point = getAnnotatorPoint(event);
    const anchor = { x: point.x, y: point.y };
    const editor = document.createElement("input");
    editor.type = "text";
    editor.placeholder = "输入说明";
    editor.dataset.role = "text-editor";
    editor.style.cssText = `
      position: absolute !important;
      left: ${point.x}px !important;
      top: ${point.y}px !important;
      z-index: 5 !important;
      min-width: 120px !important;
      max-width: 280px !important;
      padding: 7px 9px !important;
      border-radius: 5px !important;
      border: 2px solid #e53e3e !important;
      background: rgba(255,255,255,0.98) !important;
      color: #111827 !important;
      font: 700 16px -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif !important;
      outline: none !important;
      box-shadow: 0 8px 24px rgba(0,0,0,0.28) !important;
      box-sizing: border-box !important;
      pointer-events: auto !important;
    `;

    let committed = false;
    const commit = () => {
      if (committed) return;
      committed = true;
      const text = editor.value.trim();
      if (text) {
        annotatorState.annotations.push({ type: "text", x: anchor.x, y: anchor.y, text });
        drawAnnotator();
        syncAnnotationToPopup();
      }
      editor.remove();
    };
    const cancel = () => {
      committed = true;
      editor.remove();
    };

    editor.addEventListener("pointerdown", e => e.stopPropagation());
    editor.addEventListener("mousedown", e => e.stopPropagation());
    editor.addEventListener("click", e => e.stopPropagation());
    editor.addEventListener("keydown", (e) => {
      if (e.key === "Enter") {
        e.preventDefault();
        commit();
      }
      if (e.key === "Escape") {
        e.preventDefault();
        cancel();
      }
    });
    editor.addEventListener("blur", commit);
    stage.appendChild(editor);
    requestAnimationFrame(() => {
      anchor.x = Math.max(0, Math.min(anchor.x, stage.clientWidth - editor.offsetWidth));
      anchor.y = Math.max(0, Math.min(anchor.y, stage.clientHeight - editor.offsetHeight));
      editor.style.left = `${anchor.x}px`;
      editor.style.top = `${anchor.y}px`;
      editor.focus({ preventScroll: true });
      editor.select();
    });
  }

  function getTextMetrics(item, scaleX = 1, scaleY = 1) {
    const canvas = getAnnotatorCanvas();
    const ctx = canvas?.getContext("2d") || document.createElement("canvas").getContext("2d");
    const lineScale = Math.max(1, (scaleX + scaleY) / 2);
    const fontSize = Math.max(16, 18 * lineScale);
    const paddingX = Math.max(7, 8 * lineScale);
    const paddingY = Math.max(5, 6 * lineScale);
    ctx.font = `700 ${fontSize}px -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif`;
    const width = ctx.measureText(item.text || "").width + paddingX * 2;
    const height = fontSize + paddingY * 2;
    return { width, height, fontSize, paddingX, paddingY };
  }

  function hitTestTextAnnotation(point) {
    for (let i = annotatorState.annotations.length - 1; i >= 0; i--) {
      const item = annotatorState.annotations[i];
      if (item.type !== "text") continue;
      const metrics = getTextMetrics(item);
      if (
        point.x >= item.x &&
        point.x <= item.x + metrics.width &&
        point.y >= item.y &&
        point.y <= item.y + metrics.height
      ) {
        return i;
      }
    }
    return -1;
  }

  function drawArrow(ctx, item, scaleX = 1, scaleY = 1) {
    const x1 = item.x1 * scaleX;
    const y1 = item.y1 * scaleY;
    const x2 = item.x2 * scaleX;
    const y2 = item.y2 * scaleY;
    const angle = Math.atan2(y2 - y1, x2 - x1);
    const lineScale = Math.max(1, (scaleX + scaleY) / 2);
    const headLength = Math.max(14, 16 * lineScale);
    ctx.save();
    ctx.strokeStyle = "#e53e3e";
    ctx.fillStyle = "#e53e3e";
    ctx.lineWidth = Math.max(4, 5 * lineScale);
    ctx.lineCap = "round";
    ctx.lineJoin = "round";
    ctx.shadowColor = "rgba(255,255,255,0.95)";
    ctx.shadowBlur = Math.max(2, 2 * lineScale);
    ctx.beginPath();
    ctx.moveTo(x1, y1);
    ctx.lineTo(x2, y2);
    ctx.stroke();
    ctx.beginPath();
    ctx.moveTo(x2, y2);
    ctx.lineTo(x2 - headLength * Math.cos(angle - Math.PI / 6), y2 - headLength * Math.sin(angle - Math.PI / 6));
    ctx.lineTo(x2 - headLength * Math.cos(angle + Math.PI / 6), y2 - headLength * Math.sin(angle + Math.PI / 6));
    ctx.closePath();
    ctx.fill();
    ctx.restore();
  }

  function drawAnnotationItem(ctx, item, scaleX = 1, scaleY = 1) {
    if (!item) return;
    const lineScale = Math.max(1, (scaleX + scaleY) / 2);
    if (item.type === "rect") {
      if (item.width < 3 || item.height < 3) return;
      ctx.save();
      ctx.strokeStyle = "#e53e3e";
      ctx.lineWidth = Math.max(4, 5 * lineScale);
      ctx.shadowColor = "rgba(255,255,255,0.95)";
      ctx.shadowBlur = Math.max(2, 2 * lineScale);
      ctx.strokeRect(item.x * scaleX, item.y * scaleY, item.width * scaleX, item.height * scaleY);
      ctx.restore();
      return;
    }
    if (item.type === "arrow") {
      if (Math.hypot(item.x2 - item.x1, item.y2 - item.y1) < 3) return;
      drawArrow(ctx, item, scaleX, scaleY);
      return;
    }
    if (item.type === "text" && item.text) {
      const x = item.x * scaleX;
      const y = item.y * scaleY;
      const { width, height, fontSize, paddingX, paddingY } = getTextMetrics(item, scaleX, scaleY);
      ctx.save();
      ctx.font = `700 ${fontSize}px -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif`;
      ctx.textBaseline = "top";
      ctx.fillStyle = "rgba(229,62,62,0.94)";
      ctx.fillRect(x, y, width, height);
      ctx.strokeStyle = "rgba(255,255,255,0.95)";
      ctx.lineWidth = Math.max(1, 1.5 * lineScale);
      ctx.strokeRect(x, y, width, height);
      ctx.fillStyle = "#ffffff";
      ctx.fillText(item.text, x + paddingX, y + paddingY);
      ctx.restore();
    }
  }

  function drawAnnotator() {
    const canvas = getAnnotatorCanvas();
    if (!canvas) return;
    const ctx = canvas.getContext("2d");
    ctx.clearRect(0, 0, canvas.width, canvas.height);
    annotatorState.annotations.forEach(item => drawAnnotationItem(ctx, item));
    drawAnnotationItem(ctx, annotatorState.draft);
  }

  function openAnnotator(data) {
    const overlay = ensureAnnotator();
    if (annotatorState.syncTimer) clearTimeout(annotatorState.syncTimer);
    annotatorState = {
      index: data.index || 0,
      total: data.total || 1,
      dataUri: data.dataUri || "",
      originalDataUri: data.dataUri || "",
      annotations: [],
      draft: null,
      start: null,
      drawing: false,
      draggingIndex: -1,
      dragOffset: null,
      mode: "rect",
      syncTimer: null
    };
    overlay.querySelector('[data-role="counter"]').textContent = `${annotatorState.index + 1} / ${annotatorState.total}`;
    overlay.querySelector('[data-role="autosave-status"]').textContent = "自动保存";
    overlay.querySelector('[data-role="img"]').src = annotatorState.dataUri;
    overlay.style.display = "flex";
    overlay.querySelector('[data-mode="rect"]').click();
  }

  function closeAnnotator() {
    const overlay = document.getElementById(ANNOTATOR_ID);
    if (overlay) overlay.style.display = "none";
    removeTextEditor();
    if (annotatorState.syncTimer) clearTimeout(annotatorState.syncTimer);
    annotatorState.annotations = [];
    annotatorState.draft = null;
    annotatorState.draggingIndex = -1;
    annotatorState.dragOffset = null;
    annotatorState.syncTimer = null;
    drawAnnotator();
  }

  function syncAnnotationToPopup() {
    if (annotatorState.syncTimer) clearTimeout(annotatorState.syncTimer);
    const overlay = ensureAnnotator();
    overlay.querySelector('[data-role="autosave-status"]').textContent = "保存中...";
    annotatorState.syncTimer = setTimeout(() => {
      annotatorState.syncTimer = null;
      renderAnnotationImage(false);
    }, 120);
  }

  async function renderAnnotationImage(closeAfterSave) {
    const overlay = ensureAnnotator();
    const img = overlay.querySelector('[data-role="img"]');
    const canvas = getAnnotatorCanvas();
    const status = overlay.querySelector('[data-role="autosave-status"]');

    const out = document.createElement("canvas");
    out.width = img.naturalWidth;
    out.height = img.naturalHeight;
    const ctx = out.getContext("2d");

    const baseImg = new Image();
    baseImg.src = annotatorState.originalDataUri || annotatorState.dataUri;
    await new Promise((resolve, reject) => {
      baseImg.onload = resolve;
      baseImg.onerror = reject;
    }).catch(() => null);
    ctx.drawImage(baseImg.complete && baseImg.naturalWidth ? baseImg : img, 0, 0, out.width, out.height);

    const scaleX = img.naturalWidth / canvas.width;
    const scaleY = img.naturalHeight / canvas.height;
    annotatorState.annotations.forEach(item => drawAnnotationItem(ctx, item, scaleX, scaleY));

    const dataUri = out.toDataURL("image/png");
    annotatorState.dataUri = dataUri;
    iframe.contentWindow?.postMessage({
      type: "ANNOTATION_SAVED",
      index: annotatorState.index,
      dataUri
    }, "*");
    if (status) status.textContent = "已自动保存";
    if (closeAfterSave) closeAnnotator();
  }

  // ─── 响应消息（关闭面板、截图完成等） ───
  window.addEventListener("message", function onMessage(e) {
    if (e.data?.type === "CLOSE_ASSISTANT_PANEL") {
      closePanel();
    }
    if (e.data?.type === "OPEN_SCREENSHOT_ANNOTATOR") {
      openAnnotator(e.data);
    }
    // 截图完成，面板可以显示
    if (e.data?.type === "SCREENSHOT_DONE") {
      if (panel) {
        panel.style.visibility = "visible";
      }
    }
  });

  // ─── ESC 键关闭面板 ───
  document.addEventListener("keydown", function onEsc(e) {
    const annotator = document.getElementById(ANNOTATOR_ID);
    if (e.key === "Escape" && annotator?.style.display !== "none") {
      closeAnnotator();
      return;
    }
    if (e.key === "Escape" && panel && panel.style.display !== "none") {
      // 只有面板内没有打开预览弹窗时才关闭
      closePanel();
    }
  });

  // ─── 面板关闭函数 ───
  function closePanel() {
    if (panel) {
      panel.style.display = "none";
    }
    // 通知 iframe 内的 popup 清空表单状态并保存
    if (iframe?.contentWindow) {
      iframe.contentWindow.postMessage({ type: "PANEL_HIDDEN" }, "*");
    }
  }

  // ─── 面板展开函数 ───
  function openPanel() {
    if (panel) {
      panel.style.display = "flex";
      // 重新打开时也保持隐藏，等截图完成后才显示
      if (panel.style.visibility !== "hidden") {
        panel.style.visibility = "hidden";
      }
    }
    // 通知 iframe 重新截屏（表单和截图已被清空）
    if (iframe?.contentWindow) {
      iframe.contentWindow.postMessage({ type: "PANEL_VISIBLE" }, "*");
    }
  }

  // ─── 监听来自 background 的消息 ───
  chrome.runtime.onMessage.addListener(function onMsg(msg, sender, sendResponse) {
    if (msg.type === "TOGGLE_PANEL") {
      if (!panel || panel.style.display === "none") {
        openPanel();
      } else {
        closePanel();
      }
      // 显式回复，避免 background 误判为未注入而再次注入脚本导致面板被二次切换
      sendResponse({ ok: true });
    }
  });

  console.log("[Linear Assistant] 浮动面板已注入");
})();
