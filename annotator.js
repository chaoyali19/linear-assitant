const annotationDialog = document.getElementById("annotator");
const annotationCanvas = document.getElementById("annotation-canvas");
const annotationContext = annotationCanvas.getContext("2d");
const annotationText = document.getElementById("mark-text");
const annotationSave = document.getElementById("save-annotation");
const annotationUndo = document.getElementById("undo-mark");
const annotationModes = [...annotationDialog.querySelectorAll("[data-mode]")];

let annotationImage;
let annotationSession;
let annotationMarks = [];
let annotationMode = "rect";
let activeStroke;
let textEdit;

function setImageOverlay(open) {
  parentMessage("IMAGE_OVERLAY", { open });
}

function chooseAnnotationMode(mode) {
  commitAnnotationText();
  annotationMode = mode;
  annotationCanvas.dataset.mode = mode;
  annotationModes.forEach(button => button.setAttribute("aria-pressed", String(button.dataset.mode === mode)));
  const hint = mode === "text"
    ? "点击截图上的位置输入文字，点击已有文字可以修改。"
    : mode === "arrow" ? "拖动以绘制箭头。" : "在截图上拖动以框选。";
  document.getElementById("mark-hint").textContent = hint + "按 Esc 保存并退出。";
}

function annotationTextBounds(mark) {
  const { width, height } = annotationCanvas;
  const scale = Math.max(1, width / 400);
  const fontSize = 5 * scale;
  annotationContext.font = `600 ${fontSize}px sans-serif`;
  const padding = fontSize * 0.3;
  const boxHeight = Math.min(height, fontSize + padding * 2);
  const boxWidth = Math.min(width, annotationContext.measureText(mark.text).width + padding * 2);
  return {
    left: Math.min(mark.x * width, width - boxWidth),
    top: Math.min(mark.y * height, height - boxHeight),
    width: boxWidth,
    height: boxHeight,
    padding
  };
}

function redrawAnnotation() {
  if (!annotationImage) return;
  const { width, height } = annotationCanvas;
  const ctx = annotationContext;
  ctx.clearRect(0, 0, width, height);
  ctx.drawImage(annotationImage, 0, 0);
  const scale = Math.max(1, width / 400);
  ctx.lineWidth = 2.2 * scale;
  ctx.strokeStyle = "#e52c53";
  ctx.lineJoin = "round";
  ctx.lineCap = "round";

  for (const mark of activeStroke ? [...annotationMarks, activeStroke] : annotationMarks) {
    if (mark === textEdit?.existing) continue;
    const x = mark.x * width;
    const y = mark.y * height;
    if (mark.mode === "text") {
      const box = annotationTextBounds(mark);
      ctx.textBaseline = "middle";
      ctx.fillStyle = "#b51336";
      ctx.fillRect(box.left, box.top, box.width, box.height);
      ctx.fillStyle = "#fff";
      ctx.fillText(mark.text, box.left + box.padding, box.top + box.height / 2, Math.max(1, box.width - box.padding * 2));
      continue;
    }
    const endX = mark.endX * width;
    const endY = mark.endY * height;
    if (mark.mode === "rect") {
      ctx.strokeRect(x, y, endX - x, endY - y);
    } else {
      const angle = Math.atan2(endY - y, endX - x);
      const tip = 10 * scale;
      ctx.beginPath();
      ctx.moveTo(x, y);
      ctx.lineTo(endX, endY);
      ctx.lineTo(endX - tip * Math.cos(angle - Math.PI / 6), endY - tip * Math.sin(angle - Math.PI / 6));
      ctx.moveTo(endX, endY);
      ctx.lineTo(endX - tip * Math.cos(angle + Math.PI / 6), endY - tip * Math.sin(angle + Math.PI / 6));
      ctx.stroke();
    }
  }
  annotationUndo.disabled = !annotationMarks.length;
}

async function editScreenshot(shot, onSave, isCurrent) {
  if (annotationSession) return;
  const session = { shot, onSave };
  annotationSession = session;
  try {
    annotationImage = await createImageBitmap(shot.original);
    if (!isCurrent()) {
      annotationImage.close();
      annotationImage = undefined;
      annotationSession = undefined;
      return;
    }
    annotationCanvas.width = annotationImage.width;
    annotationCanvas.height = annotationImage.height;
    annotationMarks = shot.marks.map(mark => ({ ...mark }));
    annotationText.value = "";
    chooseAnnotationMode("rect");
    redrawAnnotation();
    annotationDialog.showModal();
    setImageOverlay(true);
  } catch (error) {
    annotationImage?.close();
    annotationImage = undefined;
    annotationSession = undefined;
    throw error;
  }
}

function annotationPoint(event) {
  const rect = annotationCanvas.getBoundingClientRect();
  const clamp = value => Math.max(0, Math.min(value, 1));
  return { x: clamp((event.clientX - rect.left) / rect.width), y: clamp((event.clientY - rect.top) / rect.height) };
}

function positionAnnotationEditor() {
  if (!textEdit) return;
  const width = annotationCanvas.clientWidth;
  const height = annotationCanvas.clientHeight;
  const bounds = textEdit.existing ? annotationTextBounds(textEdit.existing) : null;
  const x = bounds ? bounds.left / annotationCanvas.width : textEdit.point.x;
  const y = bounds ? bounds.top / annotationCanvas.height : textEdit.point.y;
  annotationText.style.left = Math.max(0, Math.min(x * width, width - annotationText.offsetWidth)) + "px";
  annotationText.style.top = Math.max(0, Math.min(y * height, height - annotationText.offsetHeight)) + "px";
}

function startAnnotationText(point) {
  commitAnnotationText();
  const clickX = point.x * annotationCanvas.width;
  const clickY = point.y * annotationCanvas.height;
  const existing = annotationMarks.findLast(mark => {
    if (mark.mode !== "text") return false;
    const box = annotationTextBounds(mark);
    return clickX >= box.left && clickX <= box.left + box.width && clickY >= box.top && clickY <= box.top + box.height;
  });
  textEdit = { point: existing || point, existing };
  annotationText.value = existing?.text || "";
  annotationText.hidden = false;
  positionAnnotationEditor();
  annotationText.focus();
  if (existing) annotationText.select();
  redrawAnnotation();
}

function commitAnnotationText() {
  if (!textEdit) return;
  const { point, existing } = textEdit;
  textEdit = undefined;
  const text = annotationText.value.trim();
  annotationText.hidden = true;
  if (existing) {
    if (text) existing.text = text;
    else annotationMarks = annotationMarks.filter(mark => mark !== existing);
  } else if (text) {
    annotationMarks.push({ mode: "text", ...point, text });
  }
  redrawAnnotation();
}

annotationCanvas.addEventListener("pointerdown", event => {
  if (!event.isPrimary || event.button !== 0) return;
  const point = annotationPoint(event);
  if (annotationMode === "text") {
    event.preventDefault();
    startAnnotationText(point);
    return;
  }
  activeStroke = { mode: annotationMode, ...point, endX: point.x, endY: point.y };
  annotationCanvas.setPointerCapture(event.pointerId);
});

function moveStroke(event) {
  const point = annotationPoint(event);
  Object.assign(activeStroke, { endX: point.x, endY: point.y });
}
annotationCanvas.addEventListener("pointermove", event => {
  if (!activeStroke || !event.isPrimary) return;
  moveStroke(event);
  redrawAnnotation();
});
annotationCanvas.addEventListener("pointerup", event => {
  if (!activeStroke || !event.isPrimary) return;
  moveStroke(event);
  const { mode, x, y, endX, endY } = activeStroke;
  const dx = Math.abs(x - endX);
  const dy = Math.abs(y - endY);
  if (mode === "rect" ? dx > .005 && dy > .005 : Math.hypot(dx, dy) > .008) annotationMarks.push(activeStroke);
  activeStroke = undefined;
  redrawAnnotation();
});
annotationCanvas.addEventListener("pointercancel", () => {
  activeStroke = undefined;
  redrawAnnotation();
});
annotationModes.forEach(button => button.addEventListener("click", () => chooseAnnotationMode(button.dataset.mode)));
annotationText.addEventListener("blur", commitAnnotationText);
annotationText.addEventListener("keydown", event => {
  if (event.key === "Enter" && !event.isComposing && event.keyCode !== 229) {
    event.preventDefault();
    commitAnnotationText();
    annotationModes.find(button => button.dataset.mode === "text").focus();
  }
});
window.addEventListener("resize", positionAnnotationEditor);
annotationUndo.addEventListener("click", () => {
  annotationMarks.pop();
  redrawAnnotation();
});
document.getElementById("cancel-annotation").addEventListener("click", () => annotationDialog.close());
annotationDialog.addEventListener("close", () => {
  setImageOverlay(false);
  annotationImage?.close();
  annotationImage = undefined;
  annotationSession = undefined;
  activeStroke = undefined;
  textEdit = undefined;
  annotationText.hidden = true;
  annotationCanvas.width = 0;
  annotationCanvas.height = 0;
});
function saveAnnotation() {
  const session = annotationSession;
  if (!session || annotationSave.disabled) return;
  commitAnnotationText();
  activeStroke = undefined;
  redrawAnnotation();
  const marks = [...annotationMarks];
  const finish = blob => {
    annotationSave.disabled = false;
    if (annotationSession !== session) return;
    if (!blob) {
      document.getElementById("mark-hint").textContent = "截图保存失败，请重试。";
      return;
    }
    session.onSave({ ...session.shot, blob, marks });
    annotationDialog.close();
  };
  if (!marks.length) finish(session.shot.original);
  else {
    annotationSave.disabled = true;
    annotationCanvas.toBlob(finish, "image/png");
  }
}

annotationSave.addEventListener("click", saveAnnotation);
annotationDialog.addEventListener("cancel", event => {
  event.preventDefault();
  saveAnnotation();
});

const imagePreviewDialog = document.getElementById("image-preview");
const previewImage = document.getElementById("preview-image");
function openScreenshotPreview(url) {
  previewImage.src = url;
  imagePreviewDialog.showModal();
  setImageOverlay(true);
}
document.getElementById("close-preview").addEventListener("click", () => imagePreviewDialog.close());
imagePreviewDialog.addEventListener("close", () => {
  previewImage.removeAttribute("src");
  setImageOverlay(false);
});
