const el = id => document.getElementById(id);
const chat = el("chat");
const draftForm = el("draft");
const messageField = el("message");
const composeForm = el("compose");
const ancestorOrigin = location.ancestorOrigins?.[0] || "*";
const maxImages = 5;
const supportedImages = new Set(["image/png", "image/jpeg", "image/webp"]);
const assistantName = "跟班研墨";

let templates = { ...DEFAULT_TEMPLATES };
let templateTarget = el("template-title");
let pageUrl = "";
let pendingImages = [];
let pendingNetwork = [];
let sentImages = [];
let sentNetwork = [];
let history = [];
let searches = [];
let matchingDecision;
let continueAfterMatches = false;
let busy = false;
let submitted = false;
let captureSequence = 0;
let submission;
let aiLabels;

function parentMessage(type, data = {}) {
  window.parent.postMessage({ type, ...data }, ancestorOrigin);
}

function showNotice(text) {
  el("notice").textContent = text;
  el("notice").hidden = !text;
}

function errorMessage(error) {
  return error?.name === "TimeoutError" ? "请求超时，请重试" : cleanText(error?.message, 250) || "操作失败，请重试";
}

function makeButton(text, handler) {
  const button = document.createElement("button");
  button.type = "button";
  button.textContent = text;
  button.addEventListener("click", handler);
  return button;
}

function issueLink(issue, text = issue.identifier) {
  const label = document.createElement("a");
  label.textContent = text;
  try {
    const url = new URL(issue.url);
    if (url.origin === "https://linear.app") {
      label.href = url.href;
      label.target = "_blank";
      label.rel = "noopener noreferrer";
    }
  } catch {
    // 只使用 Linear 返回的有效 Issue 链接。
  }
  return label;
}

function scrollChat() {
  chat.scrollTop = chat.scrollHeight;
}

function appendMessage(role, text, details, error = false) {
  el("welcome").hidden = true;
  const panel = document.createElement("article");
  panel.className = `message ${role}${error ? " error" : ""}`;
  panel.setAttribute("aria-label", role === "user" ? "你" : assistantName);
  if (role === "agent") {
    const avatar = document.createElement("img");
    avatar.className = "agent-avatar";
    avatar.src = "assets/issue-bot-avatar.png";
    avatar.alt = "";
    avatar.width = 28;
    avatar.height = 28;
    const name = document.createElement("strong");
    name.className = "agent-name";
    name.textContent = assistantName;
    panel.append(avatar, name);
  }
  appendMessageContent(panel, text, details);
  el("messages").append(panel);
  scrollChat();
  return panel;
}

function appendMessageContent(panel, text, details) {
  if (text) {
    const paragraph = document.createElement("p");
    paragraph.textContent = text;
    panel.append(paragraph);
  }
  if (details) panel.append(details);
}

function agentMessage(text, turn, details) {
  text = text.replaceAll("工单", "Issue");
  history.push({ role: "assistant", text });
  if (turn) appendMessageContent(turn, text, details);
  else appendMessage("agent", text, details);
}

function setBusy(value, notice = "") {
  busy = value;
  el("send").disabled = value;
  el("submit-issue").disabled = value;
  el("submit-issue").textContent = "确认创建 Issue";
  showNotice(notice);
}

function newShot(blob) {
  return { id: crypto.randomUUID(), original: blob, blob, marks: [] };
}

function editEvidenceImage(shot, collection, update) {
  const conversation = captureSequence;
  const isCurrent = () => conversation === captureSequence;
  editScreenshot(shot, edited => {
    if (!isCurrent()) return;
    const index = collection.findIndex(item => item.id === edited.id);
    if (index !== -1) collection[index] = edited;
    update();
  }, isCurrent).catch(error => {
    if (isCurrent()) showNotice("无法打开截图：" + errorMessage(error));
  });
}

function renderPendingImages() {
  const container = el("pending-images");
  container.querySelectorAll("img").forEach(image => URL.revokeObjectURL(image.src));
  container.replaceChildren();
  pendingImages.forEach((shot, index) => {
    const chip = document.createElement("div");
    chip.className = "image-chip";
    const preview = makeButton("", () => editEvidenceImage(shot, pendingImages, renderPendingImages));
    preview.className = "pending-thumbnail";
    preview.setAttribute("aria-label", `打开截图 ${index + 1}${shot.marks.length ? "（已标注）" : ""}`);
    const thumbnail = document.createElement("img");
    thumbnail.src = URL.createObjectURL(shot.blob);
    thumbnail.alt = "";
    preview.prepend(thumbnail);
    const remove = makeButton("×", () => {
      pendingImages = pendingImages.filter(item => item.id !== shot.id);
      renderPendingImages();
    });
    remove.className = "icon";
    remove.setAttribute("aria-label", "移除此截图");
    chip.append(preview, remove);
    container.append(chip);
  });
}

function networkDescription(items) {
  return items.map(({ method, url, status, time, detail }) =>
    [time, method, url, /^\d+$/.test(status) ? `HTTP ${status}` : status, detail && `→ ${detail}`]
      .filter(Boolean).join(" "));
}

function renderNetworkDetails(details, items) {
  details.querySelector(".network-title").textContent = `Network 报错（${items.length} 条）`;
  const list = networkDescription(items).map(text => {
    const item = document.createElement("li");
    item.textContent = text;
    return item;
  });
  details.querySelector("ul").replaceChildren(...list);
}

function renderPendingNetwork() {
  const attachment = el("pending-network");
  attachment.hidden = !pendingNetwork.length;
  renderNetworkDetails(attachment.querySelector(".network-details"), pendingNetwork);
}

function addImages(files) {
  const incoming = [...files].filter(file => supportedImages.has(file.type));
  const room = maxImages - pendingImages.length;
  pendingImages.push(...incoming.slice(0, room).map(file => newShot(file)));
  if (incoming.length > room) showNotice(`每条消息最多附 ${maxImages} 张截图`);
  renderPendingImages();
}

async function capturePage(id) {
  resetConversation();
  const capture = captureSequence;
  try {
    const [screenshot, logs, tab] = await Promise.allSettled([
      chrome.runtime.sendMessage({ type: "CAPTURE_VISIBLE_TAB" }),
      chrome.runtime.sendMessage({ type: "GET_PAGE_ERROR_LOGS" }),
      chrome.runtime.sendMessage({ type: "GET_ACTIVE_TAB" })
    ]);
    if (capture !== captureSequence) return;
    pageUrl = evidenceUrl(tab.value?.tab?.url);

    const notices = [];
    const result = screenshot.value;
    if (result?.ok && result.dataUri) {
      const blob = await fetch(result.dataUri).then(response => response.blob());
      if (capture !== captureSequence) return;
      pendingImages.unshift(newShot(blob));
    } else {
      notices.push("未能自动截屏，可手动添加或粘贴截图");
    }
    if (logs.value?.ok) pendingNetwork = networkEvidence(logs.value.logs.network);
    else notices.push("未能读取当前页 Network 报错");
    renderPendingImages();
    renderPendingNetwork();
    if (!busy) showNotice(notices.join("。"));
  } catch (error) {
    if (capture === captureSequence) showNotice("读取页面证据失败：" + errorMessage(error));
  } finally {
    parentMessage("SCREENSHOT_DONE", { id });
  }
}

function renderFields(fields) {
  const addOptions = (id, items, name) => {
    const select = el(id);
    for (const item of items) select.add(new Option(name(item), item.id));
  };
  for (const member of fields.assignees) {
    const option = new Option(member.displayName || member.name || member.email, member.id);
    option.dataset.name = member.name || "";
    option.dataset.email = member.email || "";
    assigneeSelect.add(option);
  }
  if (document.activeElement === assigneeSearch) showAssigneeOptions(assigneeSearch.value);
  else syncAssigneePicker();
  addOptions("state", fields.states, item => item.name);
  const defaultState = "12c3abcc-dad7-4620-a887-0bd902a1b4a8";
  const stateOption = [...el("state").options].find(option => option.value === defaultState);
  if (stateOption) stateOption.defaultSelected = true;
  const tags = el("labels");
  const usedColors = new Set();
  let fallbackHue = 235;
  for (const item of fields.labels) {
    const label = document.createElement("label");
    label.className = "check";
    const checkbox = document.createElement("input");
    checkbox.type = "checkbox";
    checkbox.value = item.id;
    checkbox.dataset.name = item.name;
    const dot = document.createElement("span");
    dot.className = "label-dot";
    dot.setAttribute("aria-hidden", "true");
    let color = /^#[\da-f]{6}$/i.test(item.color) ? item.color.toLowerCase() : "";
    if (!color || usedColors.has(color)) {
      color = `hsl(${fallbackHue} 64% 44%)`;
      fallbackHue = (fallbackHue + 137.508) % 360;
    }
    usedColors.add(color);
    dot.style.setProperty("--label-color", color);
    label.append(checkbox, dot, document.createTextNode(item.name));
    tags.append(label);
  }
  el("label-options").hidden = !fields.labels.length;
  if (aiLabels) setLabels(aiLabels);
}

function setLabels(names) {
  aiLabels = names;
  const selected = new Set(names.filter(name => typeof name === "string").map(name => name.toLowerCase()));
  for (const input of el("labels").querySelectorAll("input")) {
    input.checked = selected.has(input.dataset.name.toLowerCase());
  }
}

function selectedLabels() {
  return [...el("labels").querySelectorAll("input:checked")];
}

function readDraft() {
  return {
    title: el("title").value,
    description: stripNetworkSummary(el("description").value),
    priority: Number(el("priority").value),
    labels: selectedLabels().map(input => input.dataset.name),
    assignee: el("assignee").selectedOptions[0]?.textContent,
    state: el("state").selectedOptions[0]?.textContent
  };
}

function editableFieldNames() {
  return {
    assignees: [...el("assignee").options].map(option => option.textContent),
    states: [...el("state").options].map(option => option.textContent),
    labels: [...el("labels").querySelectorAll("input")].map(input => input.dataset.name)
  };
}

function showDraft(action, turn) {
  const draft = issueDraftFromAction(action, templates);
  el("title").value = draft.title;
  showDraftDescription(draft.description);
  el("priority").value = String(draft.priority);
  setLabels(draft.labels);
  el("draft-status").textContent = "待确认";
  messageField.placeholder = "告诉 AI 怎么改，或直接编辑草稿…";
  draftForm.hidden = false;
  turn.append(draftForm);
}

function applyDraftEdit(changes, original, turn) {
  const current = readDraft();
  let applied = 0;
  let conflicts = 0;
  const update = (name, value, setter) => {
    if (JSON.stringify(current[name]) !== JSON.stringify(original[name])) conflicts++;
    else if (JSON.stringify(current[name]) !== JSON.stringify(value)) {
      setter(value);
      applied++;
    }
  };
  const title = cleanText(changes.title, 250);
  const description = cleanText(changes.description, 50000);
  if (title) update("title", title, value => { el("title").value = value; });
  if (description) update("description", description, showDraftDescription);
  if (Number.isInteger(changes.priority) && changes.priority >= 0 && changes.priority <= 4) {
    update("priority", changes.priority, value => { el("priority").value = String(value); });
  }
  if (Array.isArray(changes.labels)) update("labels", changes.labels, setLabels);
  for (const name of ["assignee", "state"]) {
    const requested = cleanText(changes[name], 150).toLowerCase();
    if (!requested) continue;
    const select = el(name);
    const matches = [...select.options].filter(option => option.textContent.toLowerCase() === requested);
    if (matches.length === 1) update(name, matches[0].textContent, () => {
      select.value = matches[0].value;
      if (name === "assignee") syncAssigneePicker();
    });
  }
  if (applied) el("draft-status").textContent = "AI 已更新";
  const result = applied ? "已更新草稿。" : "草稿没有变化。";
  agentMessage(result + (conflicts ? "已保留你刚刚手动修改的字段。" : ""), turn);
  if (applied || conflicts) {
    turn.append(draftForm);
  }
}

function displayMatches(issues, turn) {
  const list = document.createElement("ul");
  list.className = "match-list";
  for (const issue of issues) {
    const item = document.createElement("li");
    item.className = "issue-match";
    item.append(issueLink(issue, `${issue.identifier} · ${issue.title}`));
    if (issue.status) {
      const status = document.createElement("small");
      status.textContent = issue.status;
      item.append(status);
    }
    list.append(item);
  }
  const message = "找到相似 Issue。可以先打开查看，再决定是否起草新 Issue。";
  agentMessage(message, turn, list);
  matchingDecision = makeButton("继续起草新 Issue", () => {
    if (busy || !matchingDecision) return;
    matchingDecision.remove();
    matchingDecision = undefined;
    continueAfterMatches = true;
    history.push({ role: "user", text: "已查看相似 Issue，请继续起草新 Issue。" });
    void advanceConversation();
  });
  matchingDecision.className = "secondary";
  turn.append(matchingDecision);
}

async function advanceConversation(existingMessage) {
  if (busy || submitted) return;
  const conversation = captureSequence;
  const currentDraft = draftForm.hidden ? undefined : readDraft();
  setBusy(true);
  const panel = existingMessage || appendMessage("agent", "");
  const turn = panel.querySelector(".agent-turn") || document.createElement("div");
  turn.className = "agent-turn";
  panel.classList.remove("error");
  const steps = document.createElement("ul");
  steps.className = "agent-progress";
  turn.replaceChildren(steps);
  panel.append(turn);
  const progress = text => {
    const step = document.createElement("li");
    const label = document.createElement("span");
    label.textContent = text;
    step.append(label);
    steps.append(step);
    scrollChat();
  };
  progress(currentDraft ? "正在更新草稿…" : continueAfterMatches ? "正在根据现有证据生成 Issue 草稿…" : "正在分析 Issue 线索…");
  try {
    const hasNewImages = history.at(-1)?.evidence?.some(item => item.includes("张截图"));
    const images = currentDraft && !hasNewImages ? [] : await Promise.all(sentImages.slice(-maxImages).map(shot => imageDataUrl(shot.blob)));
    if (conversation !== captureSequence) return;
    const action = await runIssueAgent({
      pageUrl,
      history: history.slice(-24),
      annotations: shotAnnotations(sentImages.slice(-maxImages)),
      network: sentNetwork,
      evidence: evidenceBundle(sentImages.slice(-maxImages), sentNetwork),
      currentDraft,
      availableFields: currentDraft ? editableFieldNames() : undefined,
      continueAfterMatches
    }, images, searches, (stage, detail) => {
      if (conversation !== captureSequence) throw new DOMException("会话已关闭", "AbortError");
      if (stage === "search") progress(`正在搜索 Linear：${detail}`);
      if (stage === "searched") progress(detail
        ? `已找到 ${detail} 条搜索结果，正在判断是否相似…`
        : "搜索完成，未找到相关 Issue，正在准备草稿…");
    });
    if (conversation !== captureSequence) return;
    switch (action.action) {
      case "ask":
        agentMessage(action.message, turn);
        break;
      case "matches":
        displayMatches(action.issues, turn);
        break;
      case "draft":
        showDraft(action, turn);
        progress("草稿已生成，可以编辑后提交。");
        break;
      case "edit":
        applyDraftEdit(action.changes, currentDraft, turn);
        break;
    }
  } catch (error) {
    if (conversation !== captureSequence) return;
    const retry = makeButton("重试分析", () => {
      if (busy || submitted) return;
      void advanceConversation(panel);
    });
    panel.classList.add("error");
    appendMessageContent(turn, "分析未完成：" + errorMessage(error), retry);
  } finally {
    if (conversation === captureSequence) {
      setBusy(false);
      scrollChat();
    }
  }
}

function mergeNetwork() {
  const unique = new Map([...sentNetwork, ...pendingNetwork].map(item => [[item.method, item.url, item.status, item.time, item.detail].join("|"), item]));
  sentNetwork = [...unique.values()].slice(-10);
  if (!draftForm.hidden) showDraftDescription(el("description").value);
}

function percent(value) {
  return Math.round((Number(value) || 0) * 100);
}

// 把截图的标注从图片里"捞"出来：文字标注是最强信号，且不会被视觉降采样弄丢。
function shotAnnotations(shots) {
  return shots.map((shot, index) => {
    const texts = shot.marks.filter(mark => mark.mode === "text" && mark.text).map(mark => mark.text);
    const boxes = shot.marks.filter(mark => mark.mode !== "text").map(mark => ({
      from: `${percent(mark.x)}%,${percent(mark.y)}%`,
      to: `${percent(mark.endX)}%,${percent(mark.endY)}%`
    }));
    const entry = { 截图: index + 1 };
    if (texts.length) entry.标注文字 = texts;
    if (boxes.length) entry.框选区域 = boxes.map(box => `${box.from} 到 ${box.to}`);
    return Object.keys(entry).length > 1 ? entry : null;
  }).filter(Boolean);
}

// 统一证据结构：让模型知道"哪张图的标注"对应"哪条报错"，而不是三个互不相干的数组。
function evidenceBundle(shots, network) {
  const evidence = [];
  if (shots.length) evidence.push({ 类型: "截图", 数量: shots.length });
  evidence.push(...shotAnnotations(shots));
  for (const item of network) {
    evidence.push({
      类型: "Network",
      方法: item.method,
      路径: item.url,
      状态: item.status,
      ...(item.detail ? { 错误: item.detail } : {})
    });
  }
  return evidence;
}

function sentMessageEvidence(shots, network) {
  if (!shots.length && !network.length) return null;
  const attachments = document.createElement("div");
  attachments.className = "message-evidence";
  if (shots.length) {
    const images = document.createElement("div");
    images.className = "sent-images";
    for (const [index, shot] of shots.entries()) {
      const url = URL.createObjectURL(shot.blob);
      const button = makeButton("", () => openScreenshotPreview(url));
      button.className = "sent-image";
      button.setAttribute("aria-label", `预览截图 ${index + 1}${shot.marks.length ? "（已标注）" : ""}`);
      const image = document.createElement("img");
      image.src = url;
      image.alt = "";
      button.append(image);
      images.append(button);
    }
    attachments.append(images);
  }
  if (network.length) {
    const details = document.createElement("div");
    details.className = "network-details";
    const title = document.createElement("p");
    title.className = "network-title";
    details.append(title, document.createElement("ul"));
    renderNetworkDetails(details, network);
    attachments.append(details);
  }
  return attachments;
}

messageField.addEventListener("keydown", event => {
  if (event.key !== "Enter" || event.shiftKey || event.isComposing || event.keyCode === 229) return;
  event.preventDefault();
  if (!event.repeat && !busy && !submitted) composeForm.requestSubmit();
});

composeForm.addEventListener("submit", event => {
  event.preventDefault();
  const text = messageField.value.trim();
  if (busy || submitted || (!text && !pendingImages.length && !pendingNetwork.length)) return;
  const evidence = [];
  if (pendingImages.length) {
    const count = pendingImages.length;
    const marked = pendingImages.filter(shot => shot.marks.length).length;
    sentImages.push(...pendingImages);
    evidence.push(`${count} 张截图${marked ? `（${marked} 张已标注）` : ""}`);
  }
  if (pendingNetwork.length) {
    evidence.push(`${pendingNetwork.length} 条 Network 报错`);
    mergeNetwork();
  }
  appendMessage("user", text, sentMessageEvidence(pendingImages, pendingNetwork));
  history.push({ role: "user", text, evidence });
  pendingImages = [];
  pendingNetwork = [];
  messageField.value = "";
  renderPendingImages();
  renderPendingNetwork();
  if (matchingDecision) {
    agentMessage("已收到补充信息。查看相似 Issue后，可以选择继续起草。");
    return;
  }
  if (!draftForm.hidden && !text) {
    agentMessage("已补充证据，提交时会一并带上。");
    return;
  }
  void advanceConversation();
});

function fileExtension(blob) {
  if (blob.type === "image/jpeg") return "jpg";
  if (blob.type === "image/webp") return "webp";
  return "png";
}

function stripNetworkSummary(description) {
  const summary = /^### Network 报错摘要[ \t]*\n\n(`{3,})\n[\s\S]*?\n\1[ \t]*(?=\n|$)/m.exec(description);
  if (!summary) return description;
  return [
    description.slice(0, summary.index).trimEnd(),
    description.slice(summary.index + summary[0].length).trimStart()
  ].filter(Boolean).join("\n\n");
}

function showDraftDescription(description) {
  el("description").value = descriptionWithNetwork(stripNetworkSummary(description), sentNetwork);
}

function descriptionWithNetwork(description, network) {
  if (!network.length) return description;
  const summary = networkDescription(network).join("\n");
  const fenceLength = Math.max(3, ...Array.from(summary.matchAll(/`+/g), match => match[0].length + 1));
  const fence = "`".repeat(fenceLength);
  const block = ["### Network 报错摘要", "", fence, summary, fence].join("\n");
  return [description.trimEnd(), block].filter(Boolean).join("\n\n");
}

async function prepareAttachments(cache, images) {
  const attachments = [];
  for (const [index, shot] of images.entries()) {
    if (!cache.has(shot.blob)) {
      const filename = `screenshot-${index + 1}.${fileExtension(shot.blob)}`;
      cache.set(shot.blob, await uploadIssueFile(shot.blob, filename));
    }
    const asset = cache.get(shot.blob);
    attachments.push({ title: `截图 ${index + 1}${shot.marks.length ? "（已标注）" : ""}`, url: asset });
  }
  return attachments;
}

function finishIssue(issue, attachments, conversation) {
  const isCurrent = () => conversation === captureSequence;
  let pending = attachments;
  const status = document.createElement("small");
  const retry = makeButton("重试未完成的附件", () => void attachFiles());

  if (isCurrent()) {
    submitted = true;
    draftForm.hidden = true;
    composeForm.hidden = true;
    if (pending.length) {
      const result = appendMessage("agent", "正在绑定截图附件。");
      result.append(status, retry);
    }
  }

  const attachFiles = async () => {
    retry.hidden = true;
    status.textContent = "";
    const failed = [];
    for (const file of pending) {
      try {
        await attachLinearFile(issue.id, file);
      } catch (error) {
        failed.push(file);
        status.textContent = "部分附件尚未绑定：" + errorMessage(error);
      }
    }
    pending = failed;
    if (!isCurrent()) return;
    if (pending.length) retry.hidden = false;
    else parentMessage("ISSUE_CREATED");
    scrollChat();
  };
  void attachFiles();
  scrollChat();
}

draftForm.addEventListener("input", () => { el("draft-status").textContent = "待确认"; });
draftForm.addEventListener("submit", async event => {
  event.preventDefault();
  const draft = readDraft();
  if (busy || submitted || !draft.title.trim() || !draft.description.trim()) return;
  const conversation = captureSequence;
  const attempt = submission ??= { id: crypto.randomUUID(), sent: false, uploads: new Map() };
  const images = [...sentImages];
  const description = descriptionWithNetwork(draft.description.trim(), sentNetwork);
  const controls = [...draftForm.querySelectorAll("input, textarea, select")];
  const labels = selectedLabels().map(input => input.value);
  const assigneeId = el("assignee").value;
  const stateId = el("state").value;
  setBusy(true, "正在准备提交…");
  el("submit-issue").textContent = "正在提交…";
  controls.forEach(control => { control.disabled = true; });
  try {
    const attachments = await prepareAttachments(attempt.uploads, images);
    let issue = attempt.sent ? await findSubmittedIssue(attempt.id) : undefined;
    if (!issue) {
      if (conversation === captureSequence) showNotice("正在创建 Linear Issue…");
      attempt.sent = true;
      try {
        issue = await createLinearIssue({
          id: attempt.id,
          title: draft.title.trim(),
          description,
          priority: draft.priority,
          labelIds: labels,
          ...(assigneeId && { assigneeId }),
          ...(stateId && { stateId })
        });
      } catch (error) {
        issue = await findSubmittedIssue(attempt.id).catch(() => undefined);
        if (!issue) throw error;
      }
    }
    finishIssue(issue, attachments, conversation);
  } catch (error) {
    if (conversation !== captureSequence) return;
    appendMessage("agent", "提交未确认：" + errorMessage(error) + "。可再次确认提交。", null, true);
    el("messages").append(draftForm);
    scrollChat();
  } finally {
    if (conversation === captureSequence) {
      controls.forEach(control => { control.disabled = false; });
      setBusy(false);
    }
  }
});

function resetConversation() {
  captureSequence++;
  submitted = false;
  pageUrl = "";
  pendingImages = [];
  pendingNetwork = [];
  sentImages = [];
  sentNetwork = [];
  history = [];
  searches = [];
  matchingDecision = undefined;
  continueAfterMatches = false;
  submission = undefined;
  aiLabels = undefined;
  for (const dialog of document.querySelectorAll("dialog[open]")) dialog.close();
  draftForm.reset();
  syncAssigneePicker();
  draftForm.querySelectorAll("input, textarea, select").forEach(control => { control.disabled = false; });
  setBusy(false);
  draftForm.hidden = true;
  chat.append(draftForm);
  el("messages").querySelectorAll(".sent-image img").forEach(image => URL.revokeObjectURL(image.src));
  el("messages").replaceChildren();
  el("welcome").hidden = false;
  composeForm.hidden = false;
  messageField.value = "";
  messageField.placeholder = "描述你遇到的问题…";
  renderPendingImages();
  renderPendingNetwork();
}

const templateDialog = el("templates-dialog");
const templateTitle = el("template-title");
const templateDescription = el("template-description");
el("bold-template-text").addEventListener("click", () => {
  const { value, selectionStart: start, selectionEnd: end } = templateDescription;
  const text = value.slice(start, end);
  templateDescription.setRangeText(`**${text}**`, start, end);
  templateDescription.focus();
  templateDescription.setSelectionRange(start + 2, end + 2);
});
for (const field of [templateTitle, templateDescription]) {
  field.addEventListener("focus", () => { templateTarget = field; });
}
for (const name of TEMPLATE_FIELDS) {
  el("template-variables").append(makeButton(name, () => {
    templateTarget.setRangeText(`{{${name}}}`, templateTarget.selectionStart, templateTarget.selectionEnd, "end");
    templateTarget.focus();
  }));
}
el("edit-templates").addEventListener("click", () => {
  templateTitle.value = templates.title;
  templateDescription.value = templates.description;
  el("template-error").hidden = true;
  templateDialog.showModal();
  templateTitle.focus();
});
el("cancel-templates").addEventListener("click", () => templateDialog.close());
el("templates-form").addEventListener("submit", async event => {
  event.preventDefault();
  const candidate = { title: templateTitle.value.trim(), description: templateDescription.value.trim() };
  let validation = templateErrors(candidate);
  if (!validation) {
    try {
      await chrome.storage.local.set({ issueTemplates: candidate });
      templates = candidate;
      templateDialog.close();
    } catch (error) {
      validation = "保存模板失败：" + errorMessage(error);
    }
  }
  el("template-error").textContent = validation;
  el("template-error").hidden = !validation;
});

el("close-panel").addEventListener("click", () => parentMessage("CLOSE_ASSISTANT_PANEL"));
document.addEventListener("keydown", event => {
  if (event.key === "Escape" && !document.querySelector("dialog[open]")) parentMessage("CLOSE_ASSISTANT_PANEL");
});
el("add-image").addEventListener("click", () => el("image-files").click());
el("image-files").addEventListener("change", event => {
  addImages(event.target.files);
  event.target.value = "";
});
document.addEventListener("paste", event => {
  if (submitted || document.querySelector("dialog[open]")) return;
  const files = [...(event.clipboardData?.files || [])].filter(file => supportedImages.has(file.type));
  if (files.length) {
    event.preventDefault();
    addImages(files);
  }
});
el("remove-network").addEventListener("click", () => {
  pendingNetwork = [];
  renderPendingNetwork();
});
window.addEventListener("message", event => {
  if (event.source !== window.parent || (ancestorOrigin !== "*" && event.origin !== ancestorOrigin)) return;
  if (event.data?.type === "PANEL_HIDDEN") resetConversation();
  if (event.data?.type === "PANEL_VISIBLE" && Number.isSafeInteger(event.data.id)) void capturePage(event.data.id);
  if (event.data?.type === "DISMISS_IMAGE_OVERLAY") {
    if (annotationDialog.open) saveAnnotation();
    if (imagePreviewDialog.open) imagePreviewDialog.close();
  }
});

chrome.storage.local.get("issueTemplates").then(({ issueTemplates }) => {
  if (typeof issueTemplates?.title === "string" && typeof issueTemplates?.description === "string" && !templateErrors(issueTemplates)) {
    templates = {
      title: issueTemplates.title,
      description: issueTemplates.description === PLAIN_DEFAULT_DESCRIPTION ? DEFAULT_TEMPLATES.description : issueTemplates.description
    };
  }
}).catch(error => showNotice("读取模板失败：" + errorMessage(error)));
loadLinearFields().then(renderFields).catch(error => {
  const note = document.createElement("small");
  note.textContent = "未能加载 Linear 字段：" + errorMessage(error);
  draftForm.querySelector("header").after(note);
});
