// ─── 全局状态：支持多张截图 ───
let currentScreenshotBlobs = [];
let annotatedScreenshotIndexes = new Set();

function isExtensionContextInvalidated(error) {
  return String(error?.message || error || "").includes("Extension context invalidated");
}

function handleExtensionContextError(error, fallbackMessage) {
  if (isExtensionContextInvalidated(error)) {
    setStatus("扩展已重新加载，请刷新当前页面后重新打开插件", "#e53e3e");
    return true;
  }
  if (fallbackMessage) console.warn(fallbackMessage, error);
  return false;
}

async function safeRuntimeSendMessage(message, fallbackValue = null) {
  try {
    return await chrome.runtime.sendMessage(message);
  } catch (error) {
    handleExtensionContextError(error);
    return fallbackValue;
  }
}

// ═══════════════════════════════════════════
//  截图获取渠道 1：自动截屏（打开弹窗时）
//  面板初始不可见，截图完成后再显示，避免闪烁
// ═══════════════════════════════════════════
function getCaptureErrorHint(error) {
  const message = String(error?.message || error || "");
  if (/扩展环境|chrome\.runtime 不可用/.test(message)) {
    return "请通过扩展图标打开面板";
  }
  if (/activeTab|all_urls|permission/i.test(message)) {
    return "没有当前页面的截屏权限，请点击扩展图标重新打开面板";
  }
  if (/MAX_CAPTURE_VISIBLE_TAB_CALLS_PER_SECOND/i.test(message)) {
    return "截屏过于频繁，请稍后重试";
  }
  if (/Cannot access|chrome:\/\/|chrome-extension:\/\/|edge:\/\/|webstore/i.test(message)) {
    return "浏览器禁止对当前页面截屏";
  }
  if (/invisible|not visible|minimized|No active web contents|No window/i.test(message)) {
    return "页面不在前台或窗口已最小化，无法截屏";
  }
  return "自动截屏失败";
}

async function captureScreenshot() {
  try {
    if (!chrome?.runtime?.id) {
      throw new Error("当前页面不在扩展环境中运行（chrome.runtime 不可用）");
    }
    const response = await chrome.runtime.sendMessage({ type: "CAPTURE_VISIBLE_TAB" });
    if (!response?.ok || !response.dataUri) {
      throw new Error(response?.error || "background 未返回截图");
    }
    addScreenshotBlob(dataUriToBlob(response.dataUri));
  } catch (e) {
    if (!handleExtensionContextError(e)) {
      setStatus(`${getCaptureErrorHint(e)}，可手动添加或粘贴截图`, "#e53e3e");
      console.warn("自动截屏失败:", e?.message || e);
    }
  }
}

// ═══════════════════════════════════════════
//  截图获取渠道 2：剪贴板粘贴
// ═══════════════════════════════════════════
function setupPasteHandler() {
  document.addEventListener("paste", async (e) => {
    const tag = e.target?.tagName;
    if (tag === "INPUT" || tag === "TEXTAREA") return;

    const items = e.clipboardData?.items;
    if (!items) return;

    for (const item of items) {
      if (item.type.startsWith("image/")) {
        const file = item.getAsFile();
        if (file) {
          e.preventDefault();
          addScreenshotBlob(file);
          return;
        }
      }
    }
  });
}

// ═══════════════════════════════════════════
//  截图获取渠道 3：从本地文件选取
// ═══════════════════════════════════════════
function setupFileInputHandler() {
  const fileInput = document.getElementById("file-input");
  const addBtn = document.getElementById("btn-add-screenshot");

  addBtn.addEventListener("click", () => fileInput.click());

  fileInput.addEventListener("change", (e) => {
    const files = e.target.files;
    if (!files) return;
    for (const file of files) {
      if (file.type.startsWith("image/")) {
        addScreenshotBlob(file);
      }
    }
    fileInput.value = ""; // 允许重复选取同一文件
  });
}

// ═══════════════════════════════════════════
//  多截图管理：添加、渲染、清除 + 点击预览
// ═══════════════════════════════════════════
function addScreenshotBlob(blob) {
  currentScreenshotBlobs.push(blob);
  renderThumbnails();
  saveFormState();
}

function removeScreenshotBlob(index) {
  currentScreenshotBlobs.splice(index, 1);
  annotatedScreenshotIndexes = new Set(
    [...annotatedScreenshotIndexes]
      .filter(i => i !== index)
      .map(i => i > index ? i - 1 : i)
  );
  renderThumbnails();
  saveFormState();
}

function renderThumbnails() {
  const container = document.getElementById("thumbnails-container");
  const area = document.getElementById("screenshot-area");
  const placeholder = area.querySelector(".placeholder");
  const countSpan = document.getElementById("thumb-count");

  // 清空容器（保留 placeholder）
  container.innerHTML = "";

  if (currentScreenshotBlobs.length === 0) {
    placeholder.style.display = "";
    area.classList.remove("has-image");
    countSpan.textContent = "0 张";
    return;
  }

  placeholder.style.display = "none";
  area.classList.add("has-image");
  countSpan.textContent = `${currentScreenshotBlobs.length} 张`;

  currentScreenshotBlobs.forEach((blob, index) => {
    const thumbDiv = document.createElement("div");
    thumbDiv.className = "thumb-item";

    const img = document.createElement("img");
    img.src = URL.createObjectURL(blob);
    img.alt = `截图 ${index + 1}`;

    // 点击缩略图打开大图预览
    img.style.cursor = "pointer";
    img.addEventListener("click", (e) => {
      e.stopPropagation();
      openPreview(index);
    });

    const removeBtn = document.createElement("button");
    removeBtn.className = "thumb-remove";
    removeBtn.textContent = "✕";
    removeBtn.title = "删除此截图";
    removeBtn.addEventListener("click", (e) => {
      e.stopPropagation();
      removeScreenshotBlob(index);
    });

    thumbDiv.appendChild(img);
    thumbDiv.appendChild(removeBtn);
    container.appendChild(thumbDiv);
  });
}

function clearAllScreenshots() {
  // 释放所有对象 URL
  const container = document.getElementById("thumbnails-container");
  container.querySelectorAll("img").forEach(img => URL.revokeObjectURL(img.src));
  currentScreenshotBlobs = [];
  annotatedScreenshotIndexes.clear();
  renderThumbnails();
}

// 重置表单所有字段为默认值
function resetForm() {
  document.getElementById("title").value = "";
  document.getElementById("desc").value = "";
  document.getElementById("priority").value = "3";
  document.getElementById("assignee").value = "";
  document.getElementById("status").value = "12c3abcc-dad7-4620-a887-0bd902a1b4a8";
  document.getElementById("ai-hint").value = "";
  clearAllScreenshots();
  document.querySelectorAll("#labels-container .label-tag.selected").forEach(el => el.classList.remove("selected"));
}

// ═══════════════════════════════════════════
//  图片预览弹窗（Lightbox）
// ═══════════════════════════════════════════
let _previewCurrentIndex = 0;
let _annotationRect = null;
let _annotationStart = null;
let _isAnnotating = false;

async function openPreview(index) {
  if (currentScreenshotBlobs.length === 0) return;
  _previewCurrentIndex = index;
  if (window.top && window.top !== window) {
    const dataUri = await blobToDataUri(currentScreenshotBlobs[index]);
    window.top.postMessage({
      type: "OPEN_SCREENSHOT_ANNOTATOR",
      index,
      total: currentScreenshotBlobs.length,
      dataUri
    }, "*");
    return;
  }
  clearAnnotationDraft();
  showPreviewImage();
  document.getElementById("preview-overlay").style.display = "flex";
  document.getElementById("preview-prev").style.display = currentScreenshotBlobs.length > 1 ? "flex" : "none";
  document.getElementById("preview-next").style.display = currentScreenshotBlobs.length > 1 ? "flex" : "none";
}

function closePreview() {
  document.getElementById("preview-overlay").style.display = "none";
  clearAnnotationDraft();
}

function showPreviewImage() {
  const blob = currentScreenshotBlobs[_previewCurrentIndex];
  const imgEl = document.getElementById("preview-img");
  // 释放之前的 URL
  if (imgEl._blobUrl) URL.revokeObjectURL(imgEl._blobUrl);
  imgEl._blobUrl = URL.createObjectURL(blob);
  imgEl.onload = syncAnnotationCanvas;
  imgEl.src = imgEl._blobUrl;
  document.getElementById("preview-counter").textContent =
    `${_previewCurrentIndex + 1} / ${currentScreenshotBlobs.length}`;
}

function prevPreview() {
  if (_previewCurrentIndex > 0) {
    _previewCurrentIndex--;
    clearAnnotationDraft();
    showPreviewImage();
  }
}

function nextPreview() {
  if (_previewCurrentIndex < currentScreenshotBlobs.length - 1) {
    _previewCurrentIndex++;
    clearAnnotationDraft();
    showPreviewImage();
  }
}

function getAnnotationCanvas() {
  return document.getElementById("annotation-canvas");
}

function syncAnnotationCanvas() {
  const imgEl = document.getElementById("preview-img");
  const canvas = getAnnotationCanvas();
  if (!imgEl || !canvas) return;
  canvas.width = imgEl.clientWidth;
  canvas.height = imgEl.clientHeight;
  canvas.style.width = `${imgEl.clientWidth}px`;
  canvas.style.height = `${imgEl.clientHeight}px`;
  drawAnnotationDraft();
}

function getCanvasPoint(e) {
  const rect = getAnnotationCanvas().getBoundingClientRect();
  return {
    x: Math.max(0, Math.min(e.clientX - rect.left, rect.width)),
    y: Math.max(0, Math.min(e.clientY - rect.top, rect.height))
  };
}

function normalizeRect(start, end) {
  return {
    x: Math.min(start.x, end.x),
    y: Math.min(start.y, end.y),
    width: Math.abs(end.x - start.x),
    height: Math.abs(end.y - start.y)
  };
}

function drawAnnotationDraft() {
  const canvas = getAnnotationCanvas();
  const ctx = canvas.getContext("2d");
  ctx.clearRect(0, 0, canvas.width, canvas.height);
  if (!_annotationRect || _annotationRect.width < 3 || _annotationRect.height < 3) return;
  ctx.save();
  ctx.strokeStyle = "#e53e3e";
  ctx.lineWidth = 4;
  ctx.shadowColor = "rgba(255,255,255,0.9)";
  ctx.shadowBlur = 2;
  ctx.strokeRect(_annotationRect.x, _annotationRect.y, _annotationRect.width, _annotationRect.height);
  ctx.restore();
}

function clearAnnotationDraft() {
  _annotationRect = null;
  _annotationStart = null;
  _isAnnotating = false;
  const canvas = getAnnotationCanvas();
  if (canvas) canvas.getContext("2d").clearRect(0, 0, canvas.width, canvas.height);
}

async function saveAnnotatedScreenshot() {
  if (!_annotationRect || _annotationRect.width < 6 || _annotationRect.height < 6) {
    setStatus("请先在截图上拖拽画出问题区域", "#e53e3e");
    return;
  }

  const sourceBlob = currentScreenshotBlobs[_previewCurrentIndex];
  const bitmap = await createImageBitmap(sourceBlob);
  const canvas = getAnnotationCanvas();
  const out = document.createElement("canvas");
  out.width = bitmap.width;
  out.height = bitmap.height;
  const ctx = out.getContext("2d");
  ctx.drawImage(bitmap, 0, 0);

  const scaleX = bitmap.width / canvas.width;
  const scaleY = bitmap.height / canvas.height;
  const rect = {
    x: _annotationRect.x * scaleX,
    y: _annotationRect.y * scaleY,
    width: _annotationRect.width * scaleX,
    height: _annotationRect.height * scaleY
  };

  ctx.save();
  ctx.strokeStyle = "#e53e3e";
  ctx.lineWidth = Math.max(6, Math.round(bitmap.width / 180));
  ctx.shadowColor = "rgba(255,255,255,0.95)";
  ctx.shadowBlur = Math.max(2, Math.round(bitmap.width / 600));
  ctx.strokeRect(rect.x, rect.y, rect.width, rect.height);
  ctx.restore();

  const annotatedBlob = await new Promise((resolve) => out.toBlob(resolve, "image/png"));
  if (!annotatedBlob) {
    setStatus("标注保存失败，请重试", "#e53e3e");
    return;
  }

  currentScreenshotBlobs[_previewCurrentIndex] = annotatedBlob;
  clearAnnotationDraft();
  renderThumbnails();
  showPreviewImage();
  saveFormState();
  setStatus("已保存红框标注", "#38a169");
}

function setupPreviewModal() {
  const overlay = document.getElementById("preview-overlay");
  const canvas = getAnnotationCanvas();

  document.getElementById("preview-close").addEventListener("click", closePreview);
  document.getElementById("preview-prev").addEventListener("click", prevPreview);
  document.getElementById("preview-next").addEventListener("click", nextPreview);
  document.getElementById("annotation-clear").addEventListener("click", clearAnnotationDraft);
  document.getElementById("annotation-save").addEventListener("click", saveAnnotatedScreenshot);
  window.addEventListener("resize", syncAnnotationCanvas);

  canvas.addEventListener("pointerdown", (e) => {
    if (currentScreenshotBlobs.length === 0) return;
    _isAnnotating = true;
    _annotationStart = getCanvasPoint(e);
    _annotationRect = { x: _annotationStart.x, y: _annotationStart.y, width: 0, height: 0 };
    canvas.setPointerCapture(e.pointerId);
    drawAnnotationDraft();
  });
  canvas.addEventListener("pointermove", (e) => {
    if (!_isAnnotating || !_annotationStart) return;
    _annotationRect = normalizeRect(_annotationStart, getCanvasPoint(e));
    drawAnnotationDraft();
  });
  canvas.addEventListener("pointerup", (e) => {
    if (!_isAnnotating) return;
    _isAnnotating = false;
    _annotationRect = normalizeRect(_annotationStart, getCanvasPoint(e));
    canvas.releasePointerCapture(e.pointerId);
    drawAnnotationDraft();
  });
  canvas.addEventListener("pointercancel", () => {
    _isAnnotating = false;
    drawAnnotationDraft();
  });

  // 点击遮罩层关闭
  overlay.addEventListener("click", (e) => {
    if (e.target === overlay) closePreview();
  });

  // 键盘左右键切换
  document.addEventListener("keydown", (e) => {
    if (overlay.style.display !== "flex") return;
    if (e.key === "Escape") closePreview();
    if (e.key === "ArrowLeft") prevPreview();
    if (e.key === "ArrowRight") nextPreview();
  });
}

// ═══════════════════════════════════════════
//  工具函数
// ═══════════════════════════════════════════
function dataUriToBlob(dataUri) {
  const parts = dataUri.split(",");
  const mime = parts[0].match(/:(.*?);/)[1];
  const raw = atob(parts[1]);
  const u8 = new Uint8Array(raw.length);
  for (let i = 0; i < raw.length; i++) u8[i] = raw.charCodeAt(i);
  return new Blob([u8], { type: mime });
}

function setProgress(pct) {
  const bar = document.getElementById("progress-bar");
  const fill = document.getElementById("progress-fill");
  bar.classList.add("active");
  fill.style.width = Math.min(pct, 100) + "%";
  if (pct >= 100) {
    setTimeout(() => bar.classList.remove("active"), 800);
  }
}

function setStatus(msg, color = "#718096") {
  const div = document.getElementById("status-msg");
  div.style.color = color;
  div.innerText = msg;
}

function extractJsonFromText(text, diagnostics = null) {
  const str = String(text || "").trim();
  if (!str) return null;
  try {
    return JSON.parse(str);
  } catch (error) {
    if (diagnostics) diagnostics.push(`直接解析失败：${error?.message || String(error)}`);
    const match = str.match(/\{[\s\S]*\}/);
    if (!match) return null;
    try {
      return JSON.parse(match[0]);
    } catch (error) {
      if (diagnostics) diagnostics.push(`JSON 片段解析失败：${error?.message || String(error)}`);
      return null;
    }
  }
}

function normalizeAiContent(content) {
  if (content == null) return "";
  if (typeof content === "string") return content;
  if (Array.isArray(content)) {
    return content
      .map(part => {
        if (typeof part === "string") return part;
        if (!part || typeof part !== "object") return "";
        if (typeof part.text === "string") return part.text;
        if (part.type === "text" && typeof part.text === "string") return part.text;
        return "";
      })
      .filter(Boolean)
      .join("\n")
      .trim();
  }
  if (typeof content === "object") {
    if (typeof content.text === "string") return content.text;
    return JSON.stringify(content);
  }
  return String(content);
}

function collectAiJsonCandidates(aiResponseJson) {
  const candidates = [];
  const push = (value) => {
    const text = normalizeAiContent(value).trim();
    if (text) candidates.push(text);
  };

  const choices = Array.isArray(aiResponseJson?.choices) ? aiResponseJson.choices : [];
  choices.forEach((choice) => {
    const message = choice?.message || {};
    push(message.content);
    push(choice?.text);

    if (message.function_call?.arguments) {
      push(message.function_call.arguments);
    }

    if (Array.isArray(message.tool_calls)) {
      message.tool_calls.forEach((toolCall) => {
        if (toolCall?.function?.arguments) {
          push(toolCall.function.arguments);
        }
      });
    }
  });

  return candidates;
}

function parseAiIssueResult(aiResponseJson) {
  const candidates = collectAiJsonCandidates(aiResponseJson);
  const parseDiagnostics = [];
  for (const candidate of candidates) {
    const parsed = extractJsonFromText(candidate, parseDiagnostics);
    if (parsed && typeof parsed === "object") return parsed;
  }

  const choice = aiResponseJson?.choices?.[0] || {};
  const finishReason = choice.finish_reason || "未知";
  const content = candidates[0] || "";
  const contentTail = content.slice(-300);
  const parseError = parseDiagnostics[0] || "未找到 JSON 内容";

  if (finishReason === "length") {
    throw new Error(
      `AI 返回因长度限制被截断，JSON 不完整（content 长度：${content.length}；解析错误：${parseError}；末尾片段：${contentTail || "空"}）`
    );
  }

  if (!content) {
    throw new Error(`AI 未返回可解析内容（finish_reason：${finishReason}）`);
  }

  throw new Error(
    `AI 返回格式异常，无法解析（finish_reason：${finishReason}；content 长度：${content.length}；解析错误：${parseError}；末尾片段：${contentTail}）`
  );
}

function parseHttpError(error) {
  const rawMessage = String(error?.message || error || "");
  const statusMatch = rawMessage.match(/HTTP\s+(\d{3})/i);
  const status = statusMatch ? Number(statusMatch[1]) : null;
  const payload = extractJsonFromText(rawMessage);
  const apiError = payload?.error || payload?.errors?.[0] || null;
  return {
    rawMessage,
    status,
    payload,
    code: apiError?.code || apiError?.type || "",
    apiMessage: apiError?.message || ""
  };
}

function getUserFriendlyError(error, scene = "general") {
  const parsed = parseHttpError(error);
  const lowerCode = String(parsed.code || "").toLowerCase();
  const lowerApiMessage = String(parsed.apiMessage || "").toLowerCase();
  const lowerRaw = String(parsed.rawMessage || "").toLowerCase();

  if (
    lowerCode.includes("insufficient_quota") ||
    lowerApiMessage.includes("free quota exhausted") ||
    lowerRaw.includes("free quota exhausted")
  ) {
    if (scene === "ai") {
      return "AI 额度已用完（403）。请在模型管理后台充值，或关闭 \"use free tier only\" 后重试；也可先手动填写并创建 Issue。";
    }
    return "请求额度已用完（403），请检查服务后台配额或计费设置后重试。";
  }

  if (parsed.status === 401) {
    return scene === "ai"
      ? "AI 鉴权失败（401），请检查 API Key 是否正确或已过期。"
      : "鉴权失败（401），请检查 API Key 配置。";
  }

  if (parsed.status === 403) {
    return scene === "ai"
      ? "AI 请求被拒绝（403），请检查账号权限、免费层设置和配额。"
      : "请求被拒绝（403），请检查权限或配额设置。";
  }

  if (parsed.apiMessage) return parsed.apiMessage;
  if (parsed.rawMessage) return parsed.rawMessage;
  return "未知错误";
}

function blobToBase64(blob) {
  return new Promise((resolve) => {
    const reader = new FileReader();
    reader.onloadend = () => resolve(reader.result.split(",")[1]);
    reader.readAsDataURL(blob);
  });
}

function blobToDataUri(blob) {
  return new Promise((resolve) => {
    const reader = new FileReader();
    reader.onloadend = () => resolve(reader.result);
    reader.readAsDataURL(blob);
  });
}

async function getActiveTab() {
  const response = await safeRuntimeSendMessage({ type: "GET_ACTIVE_TAB" });
  if (!response?.ok) {
    if (response?.error) console.warn("获取当前标签页失败:", response.error);
    return null;
  }
  return response.tab || null;
}

async function getPageErrorLogs(tabId) {
  const empty = { network: [], console: [] };
  const response = await safeRuntimeSendMessage({ type: "GET_PAGE_ERROR_LOGS", tabId });
  if (!response?.ok) {
    if (response?.error) console.warn("读取页面错误日志失败:", response.error);
    return empty;
  }
  return response.logs || empty;
}

function hasErrorLogs(errorLogs) {
  return Boolean(errorLogs?.network?.length || errorLogs?.console?.length);
}

function formatErrorLogsForPrompt(errorLogs) {
  if (!hasErrorLogs(errorLogs)) return "";

  const lines = ["\n浏览器运行时报错信息（请作为核心证据写入描述）："];
  if (errorLogs.network?.length) {
    lines.push("\n网络接口错误：");
    errorLogs.network.forEach((log, index) => {
      lines.push(`${index + 1}. [${log.time || "未知时间"}] ${log.method || "GET"} ${log.url || "未知 URL"} -> ${log.status || "未知状态"}`);
      if (log.response) lines.push(`   响应/错误：${log.response}`);
    });
  }
  if (errorLogs.console?.length) {
    lines.push("\n控制台错误：");
    errorLogs.console.forEach((log, index) => {
      lines.push(`${index + 1}. [${log.time || "未知时间"}] ${log.message || "未知错误"}`);
    });
  }
  return lines.join("\n");
}

function shortenText(text, maxLength) {
  const value = String(text || "").replace(/\s+/g, " ").trim();
  return value.length > maxLength ? `${value.slice(0, maxLength)}…` : value;
}

function shortenLogUrl(url) {
  try {
    return new URL(url).pathname || url;
  } catch (e) {
    return String(url || "").split("?")[0] || "未知 URL";
  }
}

// 写入 Issue 描述的精简版报错：去重、去时间戳、去 query，最多 3 条
function formatErrorLogsForDescription(errorLogs, maxItems = 3) {
  if (!hasErrorLogs(errorLogs)) return "";
  const items = [];
  const seen = new Set();
  const push = (line) => {
    if (seen.has(line)) return;
    seen.add(line);
    items.push(line);
  };

  (errorLogs.network || []).forEach(log => {
    const message = shortenText(log.response, 80);
    push(`${log.method || "GET"} ${shortenLogUrl(log.url)} → ${log.status || "未知状态"}${message ? `：${message}` : ""}`);
  });
  (errorLogs.console || []).forEach(log => {
    push(`Console：${shortenText(log.message, 100) || "未知错误"}`);
  });

  const lines = items.slice(0, maxItems).map(item => `- ${item}`);
  if (items.length > maxItems) lines.push(`- 另有 ${items.length - maxItems} 条报错略`);
  return `错误信息：\n${lines.join("\n")}`;
}

function appendErrorLogsToDescription(description, errorLogs) {
  const evidence = formatErrorLogsForDescription(errorLogs);
  if (!evidence || description.includes("错误信息：")) return description;
  const trimmedDescription = description.trim();
  if (!trimmedDescription) return evidence;
  return `${trimmedDescription}\n\n${evidence}`;
}

function hasAnnotatedScreenshots() {
  return annotatedScreenshotIndexes.size > 0;
}

function isWeakNoIssueResult(result) {
  const title = String(result?.title || "");
  const description = String(result?.description || "");
  const text = `${title}\n${description}`;
  return /\[待确认\]|无明显缺陷|未检测到明显异常|请补充当前页面的具体问题|基础骨架/.test(text);
}

function inferFallbackTitle(hint, hasAnnotatedEvidence, errorLogs) {
  const normalizedHint = hint.trim();
  if (normalizedHint) {
    if (/url|URL|链接|跳转|地址/.test(normalizedHint)) return "页面 URL 显示异常";
    if (/接口|请求|网络|api|API/.test(normalizedHint)) return "接口请求异常";
    if (/按钮|点击|无响应/.test(normalizedHint)) return "页面操作无响应";
    if (/数据|数值|列表|表格/.test(normalizedHint)) return "页面数据显示异常";
    if (/样式|布局|错位|显示/.test(normalizedHint)) return "页面显示异常";
    return normalizedHint.length > 20 ? normalizedHint.slice(0, 20) : normalizedHint;
  }
  if (hasErrorLogs(errorLogs)) return "页面存在运行时报错";
  if (hasAnnotatedEvidence) return "标注区域存在异常";
  return "页面存在异常";
}

function isChatConversationIssue({ hint = "", title = "", description = "", url = "" } = {}) {
  const text = `${hint}\n${title}\n${description}\n${url}`;
  if (!text.trim()) return false;
  return /chat|聊天|会话|对话|消息|发消息|发送消息|提问|追问|回复|回答|问答|prompt|模型/.test(text);
}

function inferChatScenario(hint) {
  const normalizedHint = String(hint || "").trim();
  if (!normalizedHint) return "相关业务";

  const scenarioMatch = normalizedHint.match(/(?:在|当|针对)?(.{2,30}?)(?:场景|情况下|时)/);
  if (scenarioMatch?.[1]) return scenarioMatch[1].replace(/[，,。；;：:]+$/g, "").trim() || "相关业务";

  return normalizedHint
    .replace(/(无法|不能|不会|异常|错误|失败|无响应|不生效|有问题|问题).*/g, "")
    .replace(/[，,。；;：:]+$/g, "")
    .trim()
    .slice(0, 30) || "相关业务";
}

function extractFirstUrl(text) {
  return String(text || "").match(/https?:\/\/[^\s，,。；;）)]+/)?.[0] || "";
}

function normalizeFirstStepUrl(line, fallbackUrl) {
  const targetUrl = extractFirstUrl(line) || fallbackUrl;
  if (!targetUrl) return line;
  // 保留模型给出的「按照 XX 路径」中的业务路径，只规范 URL 部分
  const stepText = String(line || "").replace(/^1[.、]\s*/, "");
  const pathText = stepText.match(/^按照\s*(.+?)\s*路径进入/)?.[1] || "";
  const path = pathText && !/https?:\/\//.test(pathText) ? pathText : "业务";
  return `1. 按照${path}路径进入问题页面（URL：${targetUrl}）`;
}

function extractTitleModule(title) {
  return String(title || "").match(/^\s*【([^】]{1,20})】/)?.[1]?.trim() || "";
}

// 前缀只保留一级模块：“故障-应用异常”“故障/应用异常”“故障 > 应用异常” → “故障”
function toFirstLevelModule(name) {
  return String(name || "")
    .replace(/[【】]/g, "")
    .split(/\s*[-—–/／>＞·|｜]\s*/)[0]
    .trim();
}

function ensureTitleModulePrefix(title, moduleName) {
  const rawTitle = String(title || "").trim();
  const titleModule = extractTitleModule(rawTitle);
  if (titleModule) {
    const firstLevel = toFirstLevelModule(titleModule) || titleModule;
    return rawTitle.replace(/^\s*【[^】]{1,20}】/, `【${firstLevel}】`);
  }
  const name = toFirstLevelModule(moduleName) || "未识别模块";
  return `【${name}】${rawTitle}`;
}

function buildFallbackDescription({ hint, url, hasAnnotatedEvidence, errorLogs }) {
  const isChatIssue = isChatConversationIssue({ hint, url });
  const firstStep = isChatIssue
    ? `在${inferChatScenario(hint)}场景下发起会话`
    : url
      ? `按照业务路径进入问题页面（URL：${url}）`
      : "按照业务路径进入问题页面";
  const lines = [
    "复现步骤：",
    `1. ${firstStep}`,
    hasAnnotatedEvidence ? "2. 查看截图标注位置" : "2. 执行触发问题的操作",
    "",
    "实际结果："
  ];

  if (hint) lines.push(buildActualResultLineFromHint(hint, isChatIssue));
  else if (hasAnnotatedEvidence) lines.push("标注位置存在异常");
  else if (hasErrorLogs(errorLogs)) lines.push("接口或控制台报错");

  lines.push(
    "",
    "预期结果：",
    isChatIssue ? "会话正常完成，无上述异常" : "功能正常，无上述异常"
  );

  return appendErrorLogsToDescription(lines.join("\n"), errorLogs);
}

function getSectionContent(description, sectionTitle, nextSectionTitles = []) {
  const text = String(description || "");
  const start = text.indexOf(`${sectionTitle}：`);
  if (start === -1) return "";

  const contentStart = start + sectionTitle.length + 1;
  const nextIndexes = nextSectionTitles
    .map(title => text.indexOf(`${title}：`, contentStart))
    .filter(index => index !== -1);
  const contentEnd = nextIndexes.length ? Math.min(...nextIndexes) : text.length;
  return text.slice(contentStart, contentEnd).trim();
}

function hasActualResultContent(description) {
  return Boolean(getSectionContent(description, "实际结果", ["预期结果", "错误信息", "补充证据"]));
}

function isExpectationLikeHint(hint) {
  return /不需要|无需|不用|不要|应当|应该|预期|期望|自动进入|自动触发|自动调用/.test(String(hint || ""));
}

function buildActualResultLineFromHint(hint, isChatIssue = false) {
  const subject = isChatIssue ? "会话" : "页面";
  const normalizedHint = String(hint || "").replace(/\s+/g, " ").trim();
  if (!normalizedHint) return `${subject}出现异常。`;

  const noNeedMatch = normalizedHint.match(/(?:不需要|无需|不用|不要)(?:再)?(?:用户)?(?:手动)?(?:调用|点击|触发|执行)?\s*([^，,。；;]*)/);
  if (noNeedMatch?.[1]) {
    const action = noNeedMatch[1].trim();
    return `${subject}仍需手动${/^(调用|点击|触发|执行)/.test(action) ? "" : "调用"}${action}`;
  }

  if (isExpectationLikeHint(normalizedHint)) {
    return `${subject}表现与预期不一致`;
  }

  return normalizedHint;
}

function injectHintIntoActualResult(description, hint, isChatIssue = false) {
  const line = buildActualResultLineFromHint(hint, isChatIssue);
  if (!hint || description.includes(hint) || hasActualResultContent(description)) return description;
  if (description.includes("实际结果：")) {
    return description.replace("实际结果：", `实际结果：\n${line}`);
  }
  return `${description.trim()}\n\n实际结果：\n${line}`;
}

function normalizeDescriptionPageUrl(description, url) {
  if (!description) return "";
  if (!url) return description;
  const lines = String(description).split("\n");
  const stepIndex = lines.findIndex(line => /^1[.、]\s*/.test(line.trim()));
  if (stepIndex === -1) return description;

  const currentStep = lines[stepIndex].trim();
  if (/进入当前页面|进入页面|页面 URL|页面URL|https?:\/\//.test(currentStep)) {
    lines[stepIndex] = normalizeFirstStepUrl(currentStep, url);
  }
  return lines.join("\n");
}

function normalizeChatConversationSteps(description, hint) {
  if (!description) return "";
  if (!isChatConversationIssue({ hint, description })) return description;

  const scenario = inferChatScenario(hint);
  const firstStep = `1. 在${scenario}场景下发起会话`;
  const lines = String(description).split("\n");
  const stepIndex = lines.findIndex(line => /^1[.、]\s*/.test(line.trim()));
  if (stepIndex === -1) {
    return description.replace("复现步骤：", `复现步骤：\n${firstStep}`);
  }

  const currentStep = lines[stepIndex].trim();
  if (/进入|页面|URL|https?:\/\//.test(currentStep)) {
    lines[stepIndex] = firstStep;
  }
  return lines.join("\n");
}

function applyEvidenceFallback(result, context) {
  const strongEvidence = Boolean(context.hint || context.hasAnnotatedEvidence || hasErrorLogs(context.errorLogs));

  const next = { ...result };
  const moduleName = String(result?.module || "").trim() || extractTitleModule(result?.title);
  if (!strongEvidence) {
    next.description = normalizeChatConversationSteps(next.description || "", context.hint);
    if (!isChatConversationIssue({ hint: context.hint, title: next.title, description: next.description, url: context.url })) {
      next.description = normalizeDescriptionPageUrl(next.description || "", context.url);
    }
    next.title = ensureTitleModulePrefix(next.title, moduleName);
    return next;
  }

  const shouldOverride = isWeakNoIssueResult(next);
  if (shouldOverride || !next.title) {
    next.title = inferFallbackTitle(context.hint, context.hasAnnotatedEvidence, context.errorLogs);
  }
  if (shouldOverride || !next.description) {
    next.description = buildFallbackDescription(context);
  } else {
    next.description = appendErrorLogsToDescription(next.description, context.errorLogs);
    if (context.hint && !next.description.includes(context.hint)) {
      next.description = injectHintIntoActualResult(
        next.description,
        context.hint,
        isChatConversationIssue({ hint: context.hint, title: next.title, description: next.description, url: context.url })
      );
    }
  }
  next.description = normalizeChatConversationSteps(next.description || "", context.hint);
  if (!isChatConversationIssue({ hint: context.hint, title: next.title, description: next.description, url: context.url })) {
    next.description = normalizeDescriptionPageUrl(next.description || "", context.url);
  }

  const labels = Array.isArray(next.labels) ? next.labels : [];
  next.labels = labels.includes("bug") ? labels : ["bug", ...labels].slice(0, 2);
  const priority = Number(next.priority);
  next.priority = priority && priority <= 4 ? Math.min(priority, 3) : 3;
  next.title = ensureTitleModulePrefix(next.title, moduleName);
  return next;
}

function renderErrorLogsPanel(errorLogs) {
  const countEl = document.getElementById("logs-count");
  const bodyEl = document.getElementById("logs-body");
  if (!countEl || !bodyEl) return;

  const network = errorLogs?.network || [];
  const consoleLogs = errorLogs?.console || [];
  const total = network.length + consoleLogs.length;
  countEl.textContent = `${total} 条`;

  if (total === 0) {
    bodyEl.innerHTML = '<div class="log-empty">暂无接口或控制台报错</div>';
    return;
  }

  const escapeHtml = (text) => String(text || "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");

  const networkHtml = network.map(log => `
    <div class="log-item">
      <div class="log-meta">接口 ${escapeHtml(log.status)} · ${escapeHtml(log.method || "GET")} · ${escapeHtml(log.time)}</div>
      <div>${escapeHtml(log.url || "未知 URL")}</div>
      ${log.response ? `<div>${escapeHtml(log.response)}</div>` : ""}
    </div>
  `).join("");

  const consoleHtml = consoleLogs.map(log => `
    <div class="log-item">
      <div class="log-meta">控制台 · ${escapeHtml(log.time)}</div>
      <div>${escapeHtml(log.message || "未知错误")}</div>
    </div>
  `).join("");

  bodyEl.innerHTML = networkHtml + consoleHtml;
}

async function refreshErrorLogsPanel() {
  const tab = await getActiveTab().catch(() => null);
  const errorLogs = await getPageErrorLogs(tab?.id || null);
  renderErrorLogsPanel(errorLogs);
  return errorLogs;
}

function setupErrorLogsPanel() {
  const panel = document.getElementById("logs-panel");
  const toggle = document.getElementById("logs-toggle");
  if (!panel || !toggle) return;
  toggle.addEventListener("click", async () => {
    panel.classList.toggle("expanded");
    await refreshErrorLogsPanel();
  });
}

// ═══════════════════════════════════════════
//  加载异步数据
// ═══════════════════════════════════════════

async function loadAssignees() {
  const query = {
    query: `
      query TeamMembers($teamId: String!) {
        team(id: $teamId) {
          members { nodes { id name displayName email } }
        }
      }
    `,
    variables: { teamId: TEAM_ID }
  };

  try {
    const res = await fetch("https://api.linear.app/graphql", {
      method: "POST",
      headers: { "Content-Type": "application/json", "Authorization": LINEAR_API_KEY },
      body: JSON.stringify(query)
    });
    if (!res.ok) throw new Error(`HTTP ${res.status}: ${await res.text()}`);
    const json = await res.json();
    if (json.errors?.length) throw new Error(json.errors.map(e => e.message).join("; "));
    const members = json.data?.team?.members?.nodes || [];
    const select = document.getElementById("assignee");
    members.forEach(m => {
      const opt = document.createElement("option");
      opt.value = m.id;
      opt.textContent = m.displayName || m.name;
      select.appendChild(opt);
    });
  } catch (e) {
    console.warn("加载团队成员失败:", e);
  }
}

async function loadStates() {
  const query = {
    query: `
      query TeamStates($teamId: String!) {
        team(id: $teamId) {
          states { nodes { id name type color position } }
        }
      }
    `,
    variables: { teamId: TEAM_ID }
  };

  try {
    const res = await fetch("https://api.linear.app/graphql", {
      method: "POST",
      headers: { "Content-Type": "application/json", "Authorization": LINEAR_API_KEY },
      body: JSON.stringify(query)
    });
    if (!res.ok) throw new Error(`HTTP ${res.status}: ${await res.text()}`);
    const json = await res.json();
    if (json.errors?.length) throw new Error(json.errors.map(e => e.message).join("; "));
    const states = json.data?.team?.states?.nodes || [];
    states.sort((a, b) => a.position - b.position);
    const sSelect = document.getElementById("status");
    states.forEach(s => {
      if (s.name === "Todo") return;
      const opt = document.createElement("option");
      opt.value = s.id;
      opt.textContent = s.name;
      sSelect.appendChild(opt);
    });
  } catch (e) {
    console.warn("加载状态列表失败:", e);
  }
}

async function loadLabels() {
  const query = {
    query: `
      query TeamLabels($teamId: String!) {
        team(id: $teamId) {
          labels { nodes { id name color } }
        }
      }
    `,
    variables: { teamId: TEAM_ID }
  };

  try {
    const res = await fetch("https://api.linear.app/graphql", {
      method: "POST",
      headers: { "Content-Type": "application/json", "Authorization": LINEAR_API_KEY },
      body: JSON.stringify(query)
    });
    if (!res.ok) throw new Error(`HTTP ${res.status}: ${await res.text()}`);
    const json = await res.json();
    if (json.errors?.length) throw new Error(json.errors.map(e => e.message).join("; "));
    const labels = json.data?.team?.labels?.nodes || [];
    const container = document.getElementById("labels-container");
    labels.forEach(lbl => {
      const tag = document.createElement("span");
      tag.className = "label-tag";
      tag.dataset.id = lbl.id;
      tag.innerHTML = `<span class="color-dot" style="background:${lbl.color}"></span>${lbl.name}`;
      tag.addEventListener("click", () => tag.classList.toggle("selected"));
      container.appendChild(tag);
    });
  } catch (e) {
    console.warn("加载标签失败:", e);
  }
}

// ═══════════════════════════════════════════
//  核心：三步走上传逻辑
// ═══════════════════════════════════════════
async function uploadScreenshot(blob) {
  const uploadRes = await fetch("https://api.linear.app/graphql", {
    method: "POST",
    headers: { "Content-Type": "application/json", "Authorization": LINEAR_API_KEY },
    body: JSON.stringify({
      query: `
        mutation UploadFile($size: Int!, $contentType: String!, $filename: String!) {
          fileUpload(size: $size, contentType: $contentType, filename: $filename) {
            success
            uploadFile {
              uploadUrl
              assetUrl
              headers { key value }
            }
          }
        }
      `,
      variables: {
        size: blob.size,
        contentType: blob.type,
        filename: `screenshot-${Date.now()}.png`
      }
    })
  });
  const uploadJson = await uploadRes.json();
  if (uploadJson.errors) throw new Error(uploadJson.errors[0].message);
  const uf = uploadJson.data?.fileUpload?.uploadFile;
  if (!uf) throw new Error("fileUpload 返回为空");

  setProgress(25);

  const putHeaders = {};
  for (const h of uf.headers) {
    putHeaders[h.key] = h.value;
  }
  putHeaders["Content-Type"] = blob.type;

  const putRes = await fetch(uf.uploadUrl, {
    method: "PUT",
    headers: putHeaders,
    body: blob
  });
  if (!putRes.ok) throw new Error(`上传文件失败 (HTTP ${putRes.status})`);

  setProgress(50);
  return uf.assetUrl;
}

// ═══════════════════════════════════════════
//  AI 智能预填 (已集成底层错误日志捕获 + 多张截图)
// ═══════════════════════════════════════════
let _dataLoaded = false;
let _dataLoadResolve = null;
const _dataLoadedPromise = new Promise((resolve) => {
  _dataLoadResolve = resolve;
});

async function aiFill() {
  await _dataLoadedPromise;

  const btn = document.getElementById("btn-ai-fill");
  const hint = document.getElementById("ai-hint").value.trim();

  btn.disabled = true;
  btn.innerText = "⏳ AI 分析中…";
  setStatus("🤖 AI 正在分析截图...", "#718096");

  try {
    // 1. 获取当前页面 URL
    let url = "";
    let tabId = null;
    try {
      const tab = await getActiveTab();
      url = tab?.url || "";
      tabId = tab?.id || null;
    } catch (e) {
      // chrome API 可能失效，但 URL 只是辅助信息
    }
    const errorLogs = await getPageErrorLogs(tabId);
    renderErrorLogsPanel(errorLogs);

    // 2. 将所有截图转为 Base64 传给 AI
    const userContent = [];
    let textContent = `网页 URL：${url}\n`;
    textContent += `附带了 ${currentScreenshotBlobs.length} 张截图\n`;
    const hasAnnotatedEvidence = hasAnnotatedScreenshots();
    if (hint) {
      textContent += `\n用户补充说明（核心线索，必须视为测试人员确认的问题事实）：${hint}`;
      textContent += `\n强约束：用户已填写微提示，禁止返回“无明显缺陷”或“请补充问题”，必须围绕该微提示生成 Bug 报告。`;
    }
    if (hasAnnotatedEvidence) {
      textContent += `\n截图标注证据：用户已在截图中使用红框、箭头或文字标出了问题区域，必须将标注区域视为真实缺陷线索，禁止忽略标注后返回“无明显缺陷”。`;
    }
    textContent += formatErrorLogsForPrompt(errorLogs);
    
    // 发送所有截图给 AI（注意：某些模型有限制，最多传 5 张）
    const MAX_AI_IMAGES = 5;
    const imagesToSend = currentScreenshotBlobs.slice(0, MAX_AI_IMAGES);
    if (currentScreenshotBlobs.length > MAX_AI_IMAGES) {
      textContent += `\n（注：共有 ${currentScreenshotBlobs.length} 张截图，已上传前 ${MAX_AI_IMAGES} 张供 AI 分析）`;
    }
    
    userContent.push({ type: "text", text: textContent });
    
    for (const blob of imagesToSend) {
      const b64 = await blobToBase64(blob);
      userContent.push({
        type: "image_url",
        image_url: { url: `data:image/png;base64,${b64}` }
      });
    }

    // 3. 直接发起 fetch（扩展页面无 CORS 限制，无需经过 background）
    const response = await fetch(`${OPENAI_BASE_URL}/chat/completions`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "Authorization": `Bearer ${OPENAI_API_KEY}`
      },
      body: JSON.stringify({
        model: OPENAI_MODEL,
        messages: [
          { role: "system", content: AI_FILL_SYSTEM_PROMPT },
          { role: "user", content: userContent }
        ],
        response_format: { type: "json_object" },
        max_tokens: 3000
      })
    });

    if (!response.ok) {
      const errText = await response.text().catch(() => "");
      throw new Error(`HTTP ${response.status}${errText ? ": " + errText : ""}`);
    }

    const json = await response.json();
    if (json.error) throw new Error(json.error.message);

    const firstChoice = json?.choices?.[0] || {};
    const responseCandidates = collectAiJsonCandidates(json);
    const responseContent = responseCandidates[0] || "";
    console.log("🤖 AI 返回诊断:", {
      finishReason: firstChoice.finish_reason || "未知",
      usage: json?.usage || null,
      choicesCount: Array.isArray(json?.choices) ? json.choices.length : 0,
      contentLength: responseContent.length,
      contentTail: responseContent.slice(-300)
    });
    console.log("🤖 AI 原始返回:", firstChoice.message || json);
    let result = parseAiIssueResult(json);

    result = applyEvidenceFallback(result, { hint, url, hasAnnotatedEvidence, errorLogs });

    // 4. 回填表单
    if (result.title) document.getElementById("title").value = result.title;
    const descEl = document.getElementById("desc");
    if (result.description || hasErrorLogs(errorLogs)) {
      descEl.value = appendErrorLogsToDescription(result.description || descEl.value, errorLogs);
    }
    if (result.priority) {
      const valid = ["0", "1", "2", "3", "4"];
      const p = String(result.priority);
      if (valid.includes(p)) {
        document.getElementById("priority").value = p;
      }
    }

    if (result.labels && Array.isArray(result.labels)) {
      document.querySelectorAll("#labels-container .label-tag.selected").forEach(el => el.classList.remove("selected"));
      const labelMap = {
        "bug": "6c7c313e-b09d-45b9-8da6-a2b33da09a92", "feature": "2c50ff4a-42a1-4709-951e-28710be0f68c",
        "enhancement": "be8a8b77-21f3-4194-ae4c-40bb8f69039a", "refactor": "f704a0ce-758b-4fe5-b555-3bcd382e0947",
        "chore": "99c50436-51a5-4998-be58-170b7815ff1c", "integration": "3a21927f-1208-4c9a-8983-a5aa63dc5a9c",
        "ai": "242a1b0e-7130-4cce-b1e4-dffe48471dfb", "spike": "c5326445-5f09-4a98-a6b8-9861db03d135",
        "poc": "6c70c803-7dae-420f-838b-661c02d92080", "late": "b1c9ba6b-411c-44d4-b99c-431ef1243911",
        "badcase": "741f2e19-1f4a-42e8-b119-aedd470abfd4", "test": "e5e76b49-74ee-498f-82d3-6ba992d79560"
      };
      result.labels.forEach(name => {
        const id = labelMap[name];
        if (id) {
          const tag = document.querySelector(`#labels-container .label-tag[data-id="${id}"]`);
          if (tag) tag.classList.add("selected");
        }
      });
    }

    setStatus("✅ AI 预填完成，请确认后提交", "#38a169");

  } catch (error) {
    const friendly = getUserFriendlyError(error, "ai");
    setStatus(`❌ AI 预填失败: ${friendly}`, "#e53e3e");
    console.error("AI Fill Error:", error);
  } finally {
    btn.disabled = false;
    btn.innerText = "✨ AI 预填";
  }
}

// ═══════════════════════════════════════════
//  提交表单（支持多张截图）
// ═══════════════════════════════════════════
document.getElementById("submit-btn").addEventListener("click", async () => {
  const btn = document.getElementById("submit-btn");
  const titleInput = document.getElementById("title");
  const descInput = document.getElementById("desc");
  const prioritySelect = document.getElementById("priority");
  const assigneeSelect = document.getElementById("assignee");
  const statusSelect = document.getElementById("status");

  const title = titleInput.value.trim();
  let desc = descInput.value.trim();
  const priority = parseInt(prioritySelect.value);
  const assigneeId = assigneeSelect.value;
  const stateId = statusSelect.value || "12c3abcc-dad7-4620-a887-0bd902a1b4a8";

  const labelIds = [];
  document.querySelectorAll("#labels-container .label-tag.selected").forEach(el => {
    labelIds.push(el.dataset.id);
  });

  if (!title) {
    setStatus("提示：标题不能为空！", "#e53e3e");
    return;
  }

  btn.disabled = true;
  btn.innerText = "正在提交…";
  setStatus("正在发送至 Linear...", "#718096");
  setProgress(5);

  try {
    const errorLogs = await refreshErrorLogsPanel();
    desc = appendErrorLogsToDescription(desc, errorLogs);

    // ---- 1. 上传所有截图 ----
    const assetUrls = [];
    if (currentScreenshotBlobs.length > 0) {
      setStatus(`📤 正在上传 ${currentScreenshotBlobs.length} 张截图...`, "#718096");
      for (let i = 0; i < currentScreenshotBlobs.length; i++) {
        setStatus(`📤 正在上传截图 ${i + 1}/${currentScreenshotBlobs.length}...`, "#718096");
        const url = await uploadScreenshot(currentScreenshotBlobs[i]);
        assetUrls.push(url);
      }
      setStatus("📤 截图上传完成，正在创建 Issue...", "#718096");
    }

    setProgress(60);

    // ---- 3. 创建 Issue ----
    const variables = { title, description: desc, teamId: TEAM_ID, priority };
    if (assigneeId) variables.assigneeId = assigneeId;
    if (labelIds.length > 0) variables.labelIds = labelIds;
    variables.stateId = stateId;

    const issueBody = {
      query: `
        mutation CreateIssue($title: String!, $description: String!, $teamId: String!, $priority: Int!, $assigneeId: String, $labelIds: [String!], $stateId: String) {
          issueCreate(input: {
            title: $title, description: $description, teamId: $teamId, priority: $priority,
            assigneeId: $assigneeId, labelIds: $labelIds, stateId: $stateId
          }) {
            success
            issue { id url }
          }
        }
      `,
      variables
    };

    const issueRes = await fetch("https://api.linear.app/graphql", {
      method: "POST",
      headers: { "Content-Type": "application/json", "Authorization": LINEAR_API_KEY },
      body: JSON.stringify(issueBody)
    });
    const issueJson = await issueRes.json();
    if (issueJson.errors) throw new Error(issueJson.errors[0].message);

    const issue = issueJson.data?.issueCreate;
    if (!issue?.success) throw new Error("Issue 创建失败");

    const issueId = issue.issue.id;
    setProgress(80);

    // ---- 4. 将所有截图作为附件绑定到 Issue ----
    if (assetUrls.length > 0) {
      setStatus(`🔗 正在绑定 ${assetUrls.length} 张截图到 Issue...`, "#718096");
      for (let i = 0; i < assetUrls.length; i++) {
        const attachRes = await fetch("https://api.linear.app/graphql", {
          method: "POST",
          headers: { "Content-Type": "application/json", "Authorization": LINEAR_API_KEY },
          body: JSON.stringify({
            query: `
              mutation AttachScreenshot($issueId: String!, $url: String!) {
                attachmentCreate(input: { issueId: $issueId, url: $url, title: "截图 ${i + 1}" }) {
                  success
                }
              }
            `,
            variables: { issueId, url: assetUrls[i] }
          })
        });
        const attachJson = await attachRes.json();
        if (attachJson.errors) throw new Error(attachJson.errors[0].message);
      }
    }

    setProgress(100);
    setStatus("🎉 提交成功，面板即将关闭...", "#38a169");

    // 清空表单并清除持久化状态（先清空再关闭面板）
    resetForm();
    await clearFormState();

    btn.disabled = false;
    btn.innerText = "一键创建 Issue";
    setProgress(0);
    
    // 通过 postMessage 通知父页面关闭浮动面板
    window.top.postMessage({ type: "CLOSE_ASSISTANT_PANEL" }, "*");

  } catch (error) {
    const friendly = getUserFriendlyError(error, "linear");
    setStatus(`❌ 创建 Issue 失败: ${friendly}`, "#e53e3e");
    console.error("Linear Submission Error:", error);
    btn.disabled = false;
    btn.innerText = "一键创建 Issue";
    setProgress(0);
  }
});

// ═══════════════════════════════════════════
//  表单状态持久化（sidePanel 切换页签不会丢失）
// ═══════════════════════════════════════════
function collectFormState() {
  const labelIds = [];
  document.querySelectorAll("#labels-container .label-tag.selected").forEach(el => {
    labelIds.push(el.dataset.id);
  });
  return {
    title: document.getElementById("title").value,
    desc: document.getElementById("desc").value,
    priority: document.getElementById("priority").value,
    assignee: document.getElementById("assignee").value,
    status: document.getElementById("status").value,
    aiHint: document.getElementById("ai-hint").value,
    screenshotCount: currentScreenshotBlobs.length,
    labelIds: labelIds
  };
}

function saveFormState() {
  const state = collectFormState();
  safeRuntimeSendMessage({ type: "SAVE_FORM_STATE", data: state });
}

async function restoreFormState() {
  const response = await safeRuntimeSendMessage({ type: "LOAD_FORM_STATE" });
  if (!response) return false;

  const state = response;
  if (!state || (!state.title && !state.desc)) return false; // 无有效状态

  if (state.title) document.getElementById("title").value = state.title;
  if (state.desc) document.getElementById("desc").value = state.desc;
  if (state.priority) document.getElementById("priority").value = state.priority;
  if (state.assignee) {
    // 等选项加载完再设置
    setTimeout(() => { document.getElementById("assignee").value = state.assignee; }, 500);
  }
  if (state.status) document.getElementById("status").value = state.status;
  if (state.aiHint) document.getElementById("ai-hint").value = state.aiHint;
  if (state.labelIds && Array.isArray(state.labelIds)) {
    state.labelIds.forEach(id => {
      const tag = document.querySelector(`#labels-container .label-tag[data-id="${id}"]`);
      if (tag) tag.classList.add("selected");
    });
  }
  return true;
}

async function clearFormState() {
  await safeRuntimeSendMessage({ type: "CLEAR_FORM_STATE" });
}

// 监听表单变化自动保存
function setupAutoSave() {
  const formElements = ["title", "desc", "priority", "assignee", "status", "ai-hint"];
  formElements.forEach(id => {
    const el = document.getElementById(id);
    if (el) {
      el.addEventListener("input", saveFormState);
      el.addEventListener("change", saveFormState);
    }
  });
}

// 监听来自父页面（panel-injector）的消息
window.addEventListener("message", async (e) => {
  if (e.data?.type === "ANNOTATION_SAVED") {
    const index = e.data.index;
    if (Number.isInteger(index) && currentScreenshotBlobs[index] && e.data.dataUri) {
      currentScreenshotBlobs[index] = dataUriToBlob(e.data.dataUri);
      annotatedScreenshotIndexes.add(index);
      renderThumbnails();
      saveFormState();
      setStatus("已自动保存标注", "#38a169");
    }
    return;
  }

  // 用户手动关闭面板时清空表单
  if (e.data?.type === "PANEL_HIDDEN") {
    resetForm();
    await clearFormState();
  }
  // 面板重新打开时：先截图，再让面板可见
  if (e.data?.type === "PANEL_VISIBLE") {
    await captureScreenshot();
    await refreshErrorLogsPanel();
    window.top.postMessage({ type: "SCREENSHOT_DONE" }, "*");
  }
});

// ═══════════════════════════════════════════
//  初始化
// ═══════════════════════════════════════════
document.addEventListener("DOMContentLoaded", async () => {
  await Promise.all([loadAssignees(), loadStates(), loadLabels()]);
  _dataLoadResolve();
  setupPreviewModal();
  setupPasteHandler();
  setupAutoSave();
  setupFileInputHandler();
  setupErrorLogsPanel();

  // 恢复之前保存的表单状态（如无可恢复数据则跳过）
  const hadSavedState = await restoreFormState().catch((error) => {
    handleExtensionContextError(error);
    return false;
  });

  if (!hadSavedState) {
    // 无恢复数据时：截图完后通知父页面显示面板
    await captureScreenshot();
    await refreshErrorLogsPanel();
    // 通知父页面截图已完成，面板可以显示
    window.top.postMessage({ type: "SCREENSHOT_DONE" }, "*");
  } else {
    // 有恢复数据（即用户未提交但关闭了面板——但当前设计关闭会清空，所以不会走到这里）
    await refreshErrorLogsPanel();
    window.top.postMessage({ type: "SCREENSHOT_DONE" }, "*");
  }

  document.getElementById("btn-reset-screenshot").addEventListener("click", clearAllScreenshots);
  document.getElementById("btn-ai-fill").addEventListener("click", aiFill);
});
