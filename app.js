const express = require("express");
const ffmpeg = require("fluent-ffmpeg");
const ffmpegPath = require("ffmpeg-static");
const ffprobePath = require("ffprobe-static").path;
const multer = require("multer");
const fs = require("fs");
const os = require("os");
const path = require("path");
const { v4: uuidv4 } = require("uuid");

ffmpeg.setFfmpegPath(ffmpegPath);
ffmpeg.setFfprobePath(ffprobePath);

const app = express();
const isVercel = Boolean(process.env.VERCEL);
const MAX_UPLOAD_MB = Number.parseInt(process.env.MAX_UPLOAD_MB || (isVercel ? "4" : "200"), 10);
const MAX_UPLOAD_BYTES = Math.max(1, MAX_UPLOAD_MB) * 1024 * 1024;
const JOB_RETENTION_HOURS = Number.parseInt(process.env.JOB_RETENTION_HOURS || "24", 10);

const STORAGE_DIR = isVercel
  ? path.join(os.tmpdir(), "watermark-hd-web")
  : path.join(__dirname, "storage");
const UPLOAD_DIR = path.join(STORAGE_DIR, "uploads");
const OUTPUT_DIR = path.join(STORAGE_DIR, "outputs");

for (const dir of [STORAGE_DIR, UPLOAD_DIR, OUTPUT_DIR]) {
  fs.mkdirSync(dir, { recursive: true });
}

const storage = multer.diskStorage({
  destination: (_req, _file, cb) => cb(null, UPLOAD_DIR),
  filename: (_req, file, cb) => {
    const ext = path.extname(file.originalname || "") || ".bin";
    cb(null, `${uuidv4()}${ext}`);
  },
});

const upload = multer({
  storage,
  limits: {
    fileSize: MAX_UPLOAD_BYTES,
  },
});

const jobs = new Map();
const jobQueue = [];
let queueRunning = false;

app.use(express.static(path.join(__dirname, "public")));

function makeOutputPath(ext) {
  return path.join(OUTPUT_DIR, `${uuidv4()}${ext}`);
}

function safeUnlink(filePath) {
  if (!filePath) return;
  try {
    fs.unlinkSync(filePath);
  } catch (_err) {
  }
}

function parsePositiveInt(value, name) {
  const parsed = Number.parseInt(value, 10);
  if (!Number.isFinite(parsed) || parsed < 0) {
    throw new Error(`${name} parameter is invalid`);
  }
  return parsed;
}

function runFfmpeg(command) {
  return new Promise((resolve, reject) => {
    command.on("end", resolve).on("error", reject).run();
  });
}

function runFfprobe(inputPath) {
  return new Promise((resolve, reject) => {
    ffmpeg.ffprobe(inputPath, (err, data) => {
      if (err) {
        reject(err);
        return;
      }
      resolve(data);
    });
  });
}

async function getMediaDimensions(inputPath) {
  const probe = await runFfprobe(inputPath);
  const videoStream = (probe.streams || []).find((stream) => stream.codec_type === "video");
  if (!videoStream || !videoStream.width || !videoStream.height) {
    throw new Error("Unable to detect media dimensions.");
  }
  return {
    width: Number(videoStream.width),
    height: Number(videoStream.height),
  };
}

function clampRectToBounds(rect, bounds) {
  const maxX = Math.max(0, bounds.width - 2);
  const maxY = Math.max(0, bounds.height - 2);
  const x = Math.min(Math.max(0, rect.x), maxX);
  const y = Math.min(Math.max(0, rect.y), maxY);
  const maxW = Math.max(1, bounds.width - x - 1);
  const maxH = Math.max(1, bounds.height - y - 1);
  const w = Math.min(Math.max(2, rect.w), maxW);
  const h = Math.min(Math.max(2, rect.h), maxH);
  return { x, y, w, h };
}

async function processImageRemoveWatermark(inputPath, rectInput) {
  const dimensions = await getMediaDimensions(inputPath);
  const rect = clampRectToBounds(rectInput, dimensions);
  const outputPath = makeOutputPath(".png");
  const vf = `delogo=x=${rect.x}:y=${rect.y}:w=${rect.w}:h=${rect.h}:show=0`;

  await runFfmpeg(
    ffmpeg(inputPath)
      .outputOptions(["-vf", vf, "-frames:v 1", "-update 1"])
      .output(outputPath)
  );
  return outputPath;
}

async function processVideoRemoveWatermark(inputPath, rectInput) {
  const dimensions = await getMediaDimensions(inputPath);
  const rect = clampRectToBounds(rectInput, dimensions);
  const outputPath = makeOutputPath(".mp4");
  const vf = `delogo=x=${rect.x}:y=${rect.y}:w=${rect.w}:h=${rect.h}:show=0`;

  await runFfmpeg(
    ffmpeg(inputPath)
      .videoFilters(vf)
      .outputOptions(["-c:v libx264", "-preset veryfast", "-crf 22", "-c:a copy", "-movflags +faststart"])
      .output(outputPath)
  );
  return outputPath;
}

async function processImageEnhance(inputPath, scaleFactor) {
  const scale = scaleFactor === 3 ? 3 : 2;
  const outputPath = makeOutputPath(".png");
  const vf = [
    `scale=iw*${scale}:ih*${scale}:flags=lanczos`,
    "hqdn3d=1.5:1.5:6:6",
    "unsharp=7:7:1.5:5:5:0.0",
    "eq=contrast=1.07:brightness=0.01:saturation=1.03",
  ].join(",");

  await runFfmpeg(
    ffmpeg(inputPath)
      .outputOptions(["-vf", vf, "-frames:v 1", "-update 1"])
      .output(outputPath)
  );
  return outputPath;
}

function enqueueJob({ type, inputPath, outputFilename, contentType, processor }) {
  const id = uuidv4();
  const job = {
    id,
    type,
    status: "queued",
    createdAt: Date.now(),
    startedAt: null,
    finishedAt: null,
    inputPath,
    outputPath: null,
    outputFilename,
    contentType,
    error: null,
    processor,
  };
  jobs.set(id, job);
  jobQueue.push(id);
  void processJobQueue();
  return job;
}

async function processJobQueue() {
  if (queueRunning) {
    return;
  }
  queueRunning = true;

  while (jobQueue.length > 0) {
    const jobId = jobQueue.shift();
    const job = jobs.get(jobId);
    if (!job || job.status !== "queued") {
      continue;
    }

    job.status = "processing";
    job.startedAt = Date.now();
    try {
      const outputPath = await job.processor();
      job.outputPath = outputPath;
      job.status = "completed";
      job.finishedAt = Date.now();
    } catch (err) {
      job.error = err instanceof Error ? err.message : String(err);
      job.status = "failed";
      job.finishedAt = Date.now();
      safeUnlink(job.outputPath);
    } finally {
      safeUnlink(job.inputPath);
      job.inputPath = null;
      job.processor = null;
    }
  }

  queueRunning = false;
}

function getQueuePosition(jobId) {
  const index = jobQueue.indexOf(jobId);
  return index >= 0 ? index + 1 : null;
}

function serializeJob(job) {
  const payload = {
    jobId: job.id,
    type: job.type,
    status: job.status,
    createdAt: job.createdAt,
    startedAt: job.startedAt,
    finishedAt: job.finishedAt,
    queuePosition: job.status === "queued" ? getQueuePosition(job.id) : null,
    error: job.status === "failed" ? job.error : null,
  };
  if (job.status === "completed") {
    payload.downloadUrl = `/api/jobs/${job.id}/download`;
    payload.filename = job.outputFilename;
  }
  return payload;
}

function cleanupFiles() {
  const now = Date.now();
  const maxAgeMs = Math.max(1, JOB_RETENTION_HOURS) * 3600 * 1000;

  for (const [jobId, job] of jobs.entries()) {
    const doneAt = job.finishedAt || 0;
    if ((job.status === "completed" || job.status === "failed") && doneAt > 0 && now - doneAt > maxAgeMs) {
      safeUnlink(job.outputPath);
      jobs.delete(jobId);
    }
  }

  for (const dir of [UPLOAD_DIR, OUTPUT_DIR]) {
    for (const fileName of fs.readdirSync(dir)) {
      const fullPath = path.join(dir, fileName);
      try {
        const stat = fs.statSync(fullPath);
        if (stat.isFile() && now - stat.mtimeMs > maxAgeMs) {
          safeUnlink(fullPath);
        }
      } catch (_err) {
      }
    }
  }
}

function startBackgroundCleanup() {
  cleanupFiles();
  if (!isVercel) {
    setInterval(cleanupFiles, 30 * 60 * 1000);
  }
}

app.get("/api/config", (_req, res) => {
  return res.json({
    mode: isVercel ? "vercel" : "server",
    maxUploadMb: MAX_UPLOAD_MB,
  });
});

app.post("/api/jobs/image/remove-watermark", upload.single("image"), async (req, res) => {
  if (!req.file) {
    return res.status(400).json({ detail: "Please upload an image file." });
  }

  let rectX;
  let rectY;
  let rectW;
  let rectH;
  try {
    rectX = parsePositiveInt(req.body.rect_x, "rect_x");
    rectY = parsePositiveInt(req.body.rect_y, "rect_y");
    rectW = parsePositiveInt(req.body.rect_w, "rect_w");
    rectH = parsePositiveInt(req.body.rect_h, "rect_h");
    if (rectW <= 0 || rectH <= 0) {
      throw new Error("Selected area must be greater than 0.");
    }
  } catch (err) {
    safeUnlink(req.file.path);
    return res.status(400).json({ detail: err.message });
  }

  const job = enqueueJob({
    type: "image_remove_watermark",
    inputPath: req.file.path,
    outputFilename: "watermark_removed.png",
    contentType: "image/png",
    processor: () => processImageRemoveWatermark(req.file.path, { x: rectX, y: rectY, w: rectW, h: rectH }),
  });

  return res.json(serializeJob(job));
});

app.post("/api/jobs/video/remove-watermark", upload.single("video"), async (req, res) => {
  if (!req.file) {
    return res.status(400).json({ detail: "Please upload a video file." });
  }

  let rectX;
  let rectY;
  let rectW;
  let rectH;
  try {
    rectX = parsePositiveInt(req.body.rect_x, "rect_x");
    rectY = parsePositiveInt(req.body.rect_y, "rect_y");
    rectW = parsePositiveInt(req.body.rect_w, "rect_w");
    rectH = parsePositiveInt(req.body.rect_h, "rect_h");
    if (rectW <= 0 || rectH <= 0) {
      throw new Error("Selected area must be greater than 0.");
    }
  } catch (err) {
    safeUnlink(req.file.path);
    return res.status(400).json({ detail: err.message });
  }

  const job = enqueueJob({
    type: "video_remove_watermark",
    inputPath: req.file.path,
    outputFilename: "watermark_removed.mp4",
    contentType: "video/mp4",
    processor: () => processVideoRemoveWatermark(req.file.path, { x: rectX, y: rectY, w: rectW, h: rectH }),
  });

  return res.json(serializeJob(job));
});

app.post("/api/jobs/image/enhance", upload.single("image"), async (req, res) => {
  if (!req.file) {
    return res.status(400).json({ detail: "Please upload an image file." });
  }

  const scaleFactor = req.body.scale_factor === "3" ? 3 : 2;
  const job = enqueueJob({
    type: "image_enhance",
    inputPath: req.file.path,
    outputFilename: "enhanced_hd.png",
    contentType: "image/png",
    processor: () => processImageEnhance(req.file.path, scaleFactor),
  });

  return res.json(serializeJob(job));
});

app.get("/api/jobs/:jobId", (req, res) => {
  const job = jobs.get(req.params.jobId);
  if (!job) {
    return res.status(404).json({ detail: "Job not found." });
  }
  return res.json(serializeJob(job));
});

app.get("/api/jobs/:jobId/download", (req, res) => {
  const job = jobs.get(req.params.jobId);
  if (!job) {
    return res.status(404).json({ detail: "Job not found." });
  }
  if (job.status !== "completed" || !job.outputPath) {
    return res.status(409).json({ detail: "Job is not completed yet." });
  }
  if (!fs.existsSync(job.outputPath)) {
    return res.status(410).json({ detail: "Output has expired. Please submit again." });
  }

  res.type(job.contentType);
  return res.download(job.outputPath, job.outputFilename);
});

app.use((err, _req, res, _next) => {
  if (err instanceof multer.MulterError && err.code === "LIMIT_FILE_SIZE") {
    return res.status(413).json({
      detail: `File too large. Max upload size is ${MAX_UPLOAD_MB}MB.`,
    });
  }
  return res.status(500).json({ detail: "Server internal error." });
});

startBackgroundCleanup();

module.exports = { app };
