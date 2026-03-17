const imageInput = document.getElementById("imageInput");
const imagePreview = document.getElementById("imagePreview");
const imageOverlay = document.getElementById("imageOverlay");
const clearImageRectBtn = document.getElementById("clearImageRectBtn");
const runImageRemoveBtn = document.getElementById("runImageRemoveBtn");
const imageStatus = document.getElementById("imageStatus");
const imageResultWrap = document.getElementById("imageResultWrap");
const imageResultPreview = document.getElementById("imageResultPreview");
const imageResultDownload = document.getElementById("imageResultDownload");

const videoInput = document.getElementById("videoInput");
const videoPreview = document.getElementById("videoPreview");
const videoOverlay = document.getElementById("videoOverlay");
const clearVideoRectBtn = document.getElementById("clearVideoRectBtn");
const runVideoRemoveBtn = document.getElementById("runVideoRemoveBtn");
const videoStatus = document.getElementById("videoStatus");
const videoResultWrap = document.getElementById("videoResultWrap");
const videoResultPreview = document.getElementById("videoResultPreview");
const videoResultDownload = document.getElementById("videoResultDownload");

const enhanceInput = document.getElementById("enhanceInput");
const scaleFactor = document.getElementById("scaleFactor");
const runEnhanceBtn = document.getElementById("runEnhanceBtn");
const enhanceStatus = document.getElementById("enhanceStatus");
const enhanceResultWrap = document.getElementById("enhanceResultWrap");
const enhanceResultPreview = document.getElementById("enhanceResultPreview");
const enhanceResultDownload = document.getElementById("enhanceResultDownload");
const globalTip = document.getElementById("globalTip");

const imageCtx = imageOverlay.getContext("2d");
const videoCtx = videoOverlay.getContext("2d");

let maxUploadMb = 200;
let imageFile = null;
let videoFile = null;
let imageRect = null;
let videoRect = null;
let imagePointerStart = null;
let videoPointerStart = null;
let imageObjectUrl = null;
let videoObjectUrl = null;
let imagePollController = null;
let videoPollController = null;
let enhancePollController = null;

function setStatus(el, text, isError = false) {
  el.textContent = text;
  if (isError) {
    el.classList.add("error");
  } else {
    el.classList.remove("error");
  }
}

function normalizeRect(a, b) {
  const x = Math.min(a.x, b.x);
  const y = Math.min(a.y, b.y);
  const w = Math.max(1, Math.abs(a.x - b.x));
  const h = Math.max(1, Math.abs(a.y - b.y));
  return { x, y, w, h };
}

function getPos(e, canvas) {
  const rect = canvas.getBoundingClientRect();
  return {
    x: e.clientX - rect.left,
    y: e.clientY - rect.top,
  };
}

function drawRect(ctx, canvas, rect) {
  ctx.clearRect(0, 0, canvas.width, canvas.height);
  if (!rect) return;
  ctx.strokeStyle = "#2ce3ff";
  ctx.lineWidth = 2;
  ctx.fillStyle = "rgba(44, 227, 255, 0.2)";
  ctx.strokeRect(rect.x, rect.y, rect.w, rect.h);
  ctx.fillRect(rect.x, rect.y, rect.w, rect.h);
}

function syncImageOverlay() {
  const box = imagePreview.getBoundingClientRect();
  if (!box.width || !box.height) return;
  imageOverlay.width = Math.round(box.width);
  imageOverlay.height = Math.round(box.height);
  drawRect(imageCtx, imageOverlay, imageRect);
}

function syncVideoOverlay() {
  const box = videoPreview.getBoundingClientRect();
  if (!box.width || !box.height) return;
  videoOverlay.width = Math.round(box.width);
  videoOverlay.height = Math.round(box.height);
  drawRect(videoCtx, videoOverlay, videoRect);
}

function mediaRectToNaturalRect(rect, overlayW, overlayH, mediaW, mediaH) {
  const scaleX = mediaW / overlayW;
  const scaleY = mediaH / overlayH;

  const x = Math.round(rect.x * scaleX);
  const y = Math.round(rect.y * scaleY);
  const w = Math.max(1, Math.round(rect.w * scaleX));
  const h = Math.max(1, Math.round(rect.h * scaleY));

  const boundedX = Math.min(Math.max(0, x), Math.max(0, mediaW - 1));
  const boundedY = Math.min(Math.max(0, y), Math.max(0, mediaH - 1));
  const boundedW = Math.min(w, mediaW - boundedX);
  const boundedH = Math.min(h, mediaH - boundedY);

  return {
    x: boundedX,
    y: boundedY,
    w: Math.max(1, boundedW),
    h: Math.max(1, boundedH),
  };
}

function checkUploadSize(file, statusEl) {
  const limitBytes = maxUploadMb * 1024 * 1024;
  if (file.size <= limitBytes) return true;
  setStatus(statusEl, `File is too large. Current limit is ${maxUploadMb}MB.`, true);
  return false;
}

function cancelPoll(controllerRefSetter) {
  const current = controllerRefSetter();
  if (current) {
    current.abort();
  }
}

async function fetchConfig() {
  try {
    const resp = await fetch("/api/config");
    if (!resp.ok) return;
    const data = await resp.json();
    if (Number.isFinite(data.maxUploadMb) && data.maxUploadMb > 0) {
      maxUploadMb = data.maxUploadMb;
    }
    globalTip.textContent = `Upload, select area, submit async job. Max upload: ${maxUploadMb}MB.`;
  } catch (_err) {
  }
}

async function pollJobUntilDone(jobId, statusEl, signal) {
  while (true) {
    if (signal.aborted) throw new Error("Cancelled");

    const resp = await fetch(`/api/jobs/${jobId}`, { signal });
    if (!resp.ok) {
      throw new Error(await parseError(resp));
    }
    const data = await resp.json();

    if (data.status === "queued") {
      const posText = data.queuePosition ? `Queue #${data.queuePosition}` : "Queued";
      setStatus(statusEl, `${posText}. Waiting...`);
    } else if (data.status === "processing") {
      setStatus(statusEl, "Processing in background...");
    } else if (data.status === "failed") {
      throw new Error(data.error || "Job failed.");
    } else if (data.status === "completed") {
      setStatus(statusEl, "Completed.");
      return data;
    }

    await new Promise((resolve) => setTimeout(resolve, 2000));
  }
}

imageOverlay.addEventListener("pointerdown", (e) => {
  if (!imageFile) return;
  imageOverlay.setPointerCapture(e.pointerId);
  imagePointerStart = getPos(e, imageOverlay);
});

imageOverlay.addEventListener("pointermove", (e) => {
  if (!imagePointerStart) return;
  const now = getPos(e, imageOverlay);
  drawRect(imageCtx, imageOverlay, normalizeRect(imagePointerStart, now));
});

imageOverlay.addEventListener("pointerup", (e) => {
  if (!imagePointerStart) return;
  const now = getPos(e, imageOverlay);
  imageRect = normalizeRect(imagePointerStart, now);
  imagePointerStart = null;
  drawRect(imageCtx, imageOverlay, imageRect);
});

videoOverlay.addEventListener("pointerdown", (e) => {
  if (!videoFile) return;
  videoOverlay.setPointerCapture(e.pointerId);
  videoPointerStart = getPos(e, videoOverlay);
});

videoOverlay.addEventListener("pointermove", (e) => {
  if (!videoPointerStart) return;
  const now = getPos(e, videoOverlay);
  drawRect(videoCtx, videoOverlay, normalizeRect(videoPointerStart, now));
});

videoOverlay.addEventListener("pointerup", (e) => {
  if (!videoPointerStart) return;
  const now = getPos(e, videoOverlay);
  videoRect = normalizeRect(videoPointerStart, now);
  videoPointerStart = null;
  drawRect(videoCtx, videoOverlay, videoRect);
});

window.addEventListener("resize", () => {
  syncImageOverlay();
  syncVideoOverlay();
});

imageInput.addEventListener("change", () => {
  const file = imageInput.files?.[0];
  if (!file) return;
  if (!checkUploadSize(file, imageStatus)) return;

  imageFile = file;
  imageRect = null;
  imageResultWrap.classList.add("hidden");
  setStatus(imageStatus, "Image loaded. Drag to select watermark area.");

  if (imageObjectUrl) URL.revokeObjectURL(imageObjectUrl);
  imageObjectUrl = URL.createObjectURL(file);
  imagePreview.src = imageObjectUrl;
  imagePreview.onload = () => syncImageOverlay();
});

clearImageRectBtn.addEventListener("click", () => {
  imageRect = null;
  drawRect(imageCtx, imageOverlay, imageRect);
});

runImageRemoveBtn.addEventListener("click", async () => {
  if (!imageFile) {
    setStatus(imageStatus, "Please upload an image first.", true);
    return;
  }
  if (!imageRect) {
    setStatus(imageStatus, "Please select watermark area first.", true);
    return;
  }

  cancelPoll(() => imagePollController);
  imagePollController = new AbortController();
  const signal = imagePollController.signal;

  const normalizedRect = mediaRectToNaturalRect(
    imageRect,
    imageOverlay.width,
    imageOverlay.height,
    imagePreview.naturalWidth,
    imagePreview.naturalHeight
  );

  const formData = new FormData();
  formData.append("image", imageFile);
  formData.append("rect_x", String(normalizedRect.x));
  formData.append("rect_y", String(normalizedRect.y));
  formData.append("rect_w", String(normalizedRect.w));
  formData.append("rect_h", String(normalizedRect.h));

  setStatus(imageStatus, "Submitting job...");
  runImageRemoveBtn.disabled = true;
  try {
    const createResp = await fetch("/api/jobs/image/remove-watermark", {
      method: "POST",
      body: formData,
      signal,
    });
    if (!createResp.ok) throw new Error(await parseError(createResp));

    const created = await createResp.json();
    const done = await pollJobUntilDone(created.jobId, imageStatus, signal);
    const downloadUrl = `${done.downloadUrl}?t=${Date.now()}`;
    imageResultPreview.src = downloadUrl;
    imageResultDownload.href = done.downloadUrl;
    imageResultWrap.classList.remove("hidden");
  } catch (err) {
    if (signal.aborted) return;
    setStatus(imageStatus, err.message || "Job failed.", true);
  } finally {
    runImageRemoveBtn.disabled = false;
  }
});

videoInput.addEventListener("change", () => {
  const file = videoInput.files?.[0];
  if (!file) return;
  if (!checkUploadSize(file, videoStatus)) return;

  videoFile = file;
  videoRect = null;
  videoResultWrap.classList.add("hidden");
  setStatus(videoStatus, "Video loaded. Drag to select watermark area.");

  if (videoObjectUrl) URL.revokeObjectURL(videoObjectUrl);
  videoObjectUrl = URL.createObjectURL(file);
  videoPreview.src = videoObjectUrl;
  videoPreview.onloadedmetadata = () => requestAnimationFrame(syncVideoOverlay);
});

clearVideoRectBtn.addEventListener("click", () => {
  videoRect = null;
  drawRect(videoCtx, videoOverlay, videoRect);
});

runVideoRemoveBtn.addEventListener("click", async () => {
  if (!videoFile) {
    setStatus(videoStatus, "Please upload a video first.", true);
    return;
  }
  if (!videoRect) {
    setStatus(videoStatus, "Please select watermark area first.", true);
    return;
  }
  if (!videoPreview.videoWidth || !videoPreview.videoHeight) {
    setStatus(videoStatus, "Video metadata is not ready.", true);
    return;
  }

  cancelPoll(() => videoPollController);
  videoPollController = new AbortController();
  const signal = videoPollController.signal;

  const normalizedRect = mediaRectToNaturalRect(
    videoRect,
    videoOverlay.width,
    videoOverlay.height,
    videoPreview.videoWidth,
    videoPreview.videoHeight
  );

  const formData = new FormData();
  formData.append("video", videoFile);
  formData.append("rect_x", String(normalizedRect.x));
  formData.append("rect_y", String(normalizedRect.y));
  formData.append("rect_w", String(normalizedRect.w));
  formData.append("rect_h", String(normalizedRect.h));

  setStatus(videoStatus, "Submitting job...");
  runVideoRemoveBtn.disabled = true;
  try {
    const createResp = await fetch("/api/jobs/video/remove-watermark", {
      method: "POST",
      body: formData,
      signal,
    });
    if (!createResp.ok) throw new Error(await parseError(createResp));

    const created = await createResp.json();
    const done = await pollJobUntilDone(created.jobId, videoStatus, signal);
    const downloadUrl = `${done.downloadUrl}?t=${Date.now()}`;
    videoResultPreview.src = downloadUrl;
    videoResultDownload.href = done.downloadUrl;
    videoResultWrap.classList.remove("hidden");
  } catch (err) {
    if (signal.aborted) return;
    setStatus(videoStatus, err.message || "Job failed.", true);
  } finally {
    runVideoRemoveBtn.disabled = false;
  }
});

runEnhanceBtn.addEventListener("click", async () => {
  const file = enhanceInput.files?.[0];
  if (!file) {
    setStatus(enhanceStatus, "Please upload an image first.", true);
    return;
  }
  if (!checkUploadSize(file, enhanceStatus)) return;

  cancelPoll(() => enhancePollController);
  enhancePollController = new AbortController();
  const signal = enhancePollController.signal;

  const formData = new FormData();
  formData.append("image", file);
  formData.append("scale_factor", scaleFactor.value);

  setStatus(enhanceStatus, "Submitting job...");
  runEnhanceBtn.disabled = true;
  try {
    const createResp = await fetch("/api/jobs/image/enhance", {
      method: "POST",
      body: formData,
      signal,
    });
    if (!createResp.ok) throw new Error(await parseError(createResp));

    const created = await createResp.json();
    const done = await pollJobUntilDone(created.jobId, enhanceStatus, signal);
    const downloadUrl = `${done.downloadUrl}?t=${Date.now()}`;
    enhanceResultPreview.src = downloadUrl;
    enhanceResultDownload.href = done.downloadUrl;
    enhanceResultWrap.classList.remove("hidden");
  } catch (err) {
    if (signal.aborted) return;
    setStatus(enhanceStatus, err.message || "Job failed.", true);
  } finally {
    runEnhanceBtn.disabled = false;
  }
});

async function parseError(resp) {
  const contentType = resp.headers.get("content-type") || "";
  if (contentType.includes("application/json")) {
    try {
      const data = await resp.json();
      if (data?.detail) return String(data.detail);
    } catch (_err) {
    }
  }

  let text = "";
  try {
    text = (await resp.text()).trim();
  } catch (_err) {
  }
  if (text) return `Request failed (${resp.status}): ${text.slice(0, 180)}`;
  return `Request failed (${resp.status}).`;
}

void fetchConfig();
