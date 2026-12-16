import { FFmpeg } from "./vendor/ffmpeg/index.js";
import { writeWebpExif, readWebpExif } from "./webp-exif.js";

const $ = (id) => document.getElementById(id);
const video = $("sourceVideo");
const canvas = document.createElement("canvas");
canvas.width = canvas.height = 512;
const ctx = canvas.getContext("2d", { alpha: true });
const visualInput = $("visualFile");
const audioInput = $("audioFile");
const startRange = $("startRange");
const durationRange = $("durationRange");
const filmstrip = $("filmstrip");
let visualFile = null;
let visualUrl = null;
/** Tipo de fuente visual cargada: "video" | "image" | null. */
let visualKind = null;
/** true cuando la imagen elegida es un GIF animado (hay que redibujar en bucle). */
let visualAnimated = false;
const sourceImage = $("sourceImage");
let audioFile = null;
let videoDuration = 0;
let audioDuration = 0;
let ffmpeg = null;
let working = false;
let cancelled = false;
let outputWebpUrl = null;
let outputOggUrl = null;
let outputSeconds = 0;
let previewTimer = null;
let mobilePreviewAudio = null;
let mobilePreviewAudioUrl = null;
let filmstripGeneration = 0;
let drawLoopId = 0;
let capturingVideo = false;

// ---- Encuadre del sticker: zoom, desplazamiento y modo (Rellenar/Ajustar) ----
const frameStage = $("frameStage");
const frameBox = $("frameBox");
/** Estado del encuadre en unidades del lienzo 512x512. */
const framing = { mode: "cover", zoom: 1, dx: 0, dy: 0 };
const FRAME_MAX_ZOOM = 5;
const framePointers = new Map();
let frameGesture = null;

/** Dimensiones de la fuente visual: video o imagen (JPG/PNG/GIF). */
function sourceSize() {
  if (visualKind === "image" && sourceImage && sourceImage.naturalWidth) {
    return { w: sourceImage.naturalWidth, h: sourceImage.naturalHeight };
  }
  if (video.videoWidth && video.videoHeight) return { w: video.videoWidth, h: video.videoHeight };
  return { w: 512, h: 512 };
}
/** Elemento que se dibuja en el marco: el video o la imagen elegida. */
function visualElement() {
  return visualKind === "image" ? sourceImage : video;
}
/** Rectángulo (en espacio 512) de la fuente ya encuadrada: es lo que se dibuja. */
function framedRect() {
  const { w: vw, h: vh } = sourceSize();
  const base = framing.mode === "contain" ? 512 / Math.max(vw, vh) : 512 / Math.min(vw, vh);
  const scale = base * framing.zoom;
  const w = vw * scale;
  const h = vh * scale;
  return { x: 256 + framing.dx - w / 2, y: 256 + framing.dy - h / 2, w, h };
}
/** El video siempre cubre el marco (Rellenar) o queda dentro de él (Ajustar). */
function clampFraming() {
  const rect = framedRect();
  const maxX = Math.abs(256 - rect.w / 2);
  const maxY = Math.abs(256 - rect.h / 2);
  framing.dx = Math.max(-maxX, Math.min(maxX, framing.dx));
  framing.dy = Math.max(-maxY, Math.min(maxY, framing.dy));
  framing.zoom = Math.max(1, Math.min(FRAME_MAX_ZOOM, framing.zoom));
}
function renderFraming() {
  if (!frameStage || frameStage.hidden) return;
  const box = frameStage.getBoundingClientRect();
  if (!box.width || !box.height) return;
  const side = Math.min(box.width, box.height);
  const left = (box.width - side) / 2;
  const top = (box.height - side) / 2;
  frameBox.style.width = `${side}px`;
  frameBox.style.height = `${side}px`;
  frameBox.style.left = `${left}px`;
  frameBox.style.top = `${top}px`;
  const k = side / 512;
  const rect = framedRect();
  const visual = visualElement();
  visual.style.left = `${left + rect.x * k}px`;
  visual.style.top = `${top + rect.y * k}px`;
  visual.style.width = `${rect.w * k}px`;
  visual.style.height = `${rect.h * k}px`;
  document.querySelectorAll("[data-frame-mode]").forEach((button) =>
    button.classList.toggle("active", button.dataset.frameMode === framing.mode));
  drawFrame();
}
function framingScaleFactor() {
  const box = frameStage.getBoundingClientRect();
  const side = Math.min(box.width, box.height) || 1;
  return 512 / side;
}

frameStage.addEventListener("pointerdown", (event) => {
  try { frameStage.setPointerCapture(event.pointerId); } catch {}
  framePointers.set(event.pointerId, { x: event.clientX, y: event.clientY });
  if (framePointers.size === 1) {
    frameGesture = { type: "pan", x: event.clientX, y: event.clientY, dx: framing.dx, dy: framing.dy };
  } else if (framePointers.size === 2) {
    const [a, b] = [...framePointers.values()];
    frameGesture = {
      type: "pinch",
      dist: Math.hypot(a.x - b.x, a.y - b.y) || 1,
      zoom: framing.zoom,
      midX: (a.x + b.x) / 2,
      midY: (a.y + b.y) / 2,
      dx: framing.dx,
      dy: framing.dy,
    };
  }
  event.preventDefault();
});
frameStage.addEventListener("pointermove", (event) => {
  if (!framePointers.has(event.pointerId)) return;
  framePointers.set(event.pointerId, { x: event.clientX, y: event.clientY });
  const k = framingScaleFactor();
  if (framePointers.size >= 2 && frameGesture?.type === "pinch") {
    const [a, b] = [...framePointers.values()];
    const dist = Math.hypot(a.x - b.x, a.y - b.y) || 1;
    framing.zoom = frameGesture.zoom * (dist / frameGesture.dist);
    framing.dx = frameGesture.dx + ((a.x + b.x) / 2 - frameGesture.midX) * k;
    framing.dy = frameGesture.dy + ((a.y + b.y) / 2 - frameGesture.midY) * k;
  } else if (frameGesture?.type === "pan") {
    framing.dx = frameGesture.dx + (event.clientX - frameGesture.x) * k;
    framing.dy = frameGesture.dy + (event.clientY - frameGesture.y) * k;
  } else return;
  clampFraming();
  renderFraming();
  event.preventDefault();
});
for (const type of ["pointerup", "pointercancel"]) {
  frameStage.addEventListener(type, (event) => {
    framePointers.delete(event.pointerId);
    if (framePointers.size === 1) {
      const [point] = [...framePointers.values()];
      frameGesture = { type: "pan", x: point.x, y: point.y, dx: framing.dx, dy: framing.dy };
    } else if (framePointers.size === 0) frameGesture = null;
  });
}
frameStage.addEventListener("wheel", (event) => {
  event.preventDefault();
  framing.zoom *= Math.exp(-event.deltaY * 0.0015);
  clampFraming();
  renderFraming();
}, { passive: false });
document.querySelectorAll("[data-frame-mode]").forEach((button) => button.addEventListener("click", () => {
  framing.mode = button.dataset.frameMode === "contain" ? "contain" : "cover";
  framing.zoom = 1;
  clampFraming();
  renderFraming();
}));
$("frameReset").addEventListener("click", () => {
  framing.zoom = 1;
  framing.dx = 0;
  framing.dy = 0;
  clampFraming();
  renderFraming();
});
if (window.ResizeObserver) new ResizeObserver(() => renderFraming()).observe(frameStage);
window.addEventListener("resize", renderFraming);

function showStatus(message, error = false) {
  $("status").textContent = message;
  $("status").dataset.error = String(error);
}
function startAt() { return Number(startRange.value) || 0; }
function clipDuration() { return Math.max(1, Math.min(10, Number(durationRange.value) || 5)); }
function timecode(time, decimal = false) {
  const safe = Math.max(0, Number(time) || 0);
  const mm = String(Math.floor(safe / 60)).padStart(2, "0");
  const ss = String(Math.floor(safe % 60)).padStart(2, "0");
  return `${mm}:${ss}${decimal ? `.${Math.round(safe * 10) % 10}` : ""}`;
}
function updateTimeline() {
  if (!videoDuration) return;
  const duration = clipDuration();
  const start = Math.min(startAt(), Math.max(0, videoDuration - duration));
  if (Math.abs(start - startAt()) > 0.001) startRange.value = String(start);
  startRange.max = String(videoDuration);
  startRange.setAttribute("aria-valuemax", String(Math.max(0, videoDuration - duration)));
  $("selection").style.left = `${start / videoDuration * 100}%`;
  $("selection").style.width = `${Math.min(duration, videoDuration) / videoDuration * 100}%`;
  $("playhead").style.left = `${Math.max(0, Math.min(videoDuration, video.currentTime || 0)) / videoDuration * 100}%`;
  $("selectionLabel").textContent = `${timecode(start, true)} — ${timecode(start + duration, true)}`;
  $("clipEnd").textContent = timecode(videoDuration);
  $("durationLabel").textContent = duration.toFixed(1);
  const maxAudioStart = Math.max(0, audioDuration - duration);
  $("audioStart").max = String(maxAudioStart);
  if ((Number($("audioStart").value) || 0) > maxAudioStart) $("audioStart").value = String(maxAudioStart);
  $("audioStartLabel").textContent = (Number($("audioStart").value) || 0).toFixed(1);
}
/** Filtros visuales (misma tabla que el creador de escritorio). */
const VISUAL_FILTERS = {
  none: "none",
  vivid: "saturate(1.45) contrast(1.08)",
  warm: "sepia(.18) saturate(1.12)",
  cool: "hue-rotate(12deg) saturate(1.08)",
  mono: "grayscale(1) contrast(1.08)",
};

function drawFrame() {
  ctx.clearRect(0, 0, 512, 512);
  ctx.fillStyle = "#071024";
  ctx.fillRect(0, 0, 512, 512);
  const hasSource = visualKind === "image"
    ? !!(sourceImage && sourceImage.complete && sourceImage.naturalWidth)
    : video.readyState >= 2 && !!video.videoWidth && !!video.videoHeight;
  if (hasSource) {
    const rect = framedRect();
    const shape = $("shapeMode")?.value || "square";
    const filterKey = $("filterMode")?.value || "none";
    ctx.save();
    if (shape === "circle") {
      ctx.beginPath();
      ctx.arc(256, 256, 256, 0, Math.PI * 2);
      ctx.clip();
    } else if (shape === "rounded") {
      ctx.beginPath();
      if (typeof ctx.roundRect === "function") ctx.roundRect(0, 0, 512, 512, 62);
      else {
        ctx.moveTo(62, 0); ctx.lineTo(450, 0); ctx.quadraticCurveTo(512, 0, 512, 62);
        ctx.lineTo(512, 450); ctx.quadraticCurveTo(512, 512, 450, 512);
        ctx.lineTo(62, 512); ctx.quadraticCurveTo(0, 512, 0, 450);
        ctx.lineTo(0, 62); ctx.quadraticCurveTo(0, 0, 62, 0);
      }
      ctx.clip();
    }
    try { ctx.filter = VISUAL_FILTERS[filterKey] || "none"; } catch {}
    ctx.drawImage(visualElement(), rect.x, rect.y, rect.w, rect.h);
    try { ctx.filter = "none"; } catch {}
    ctx.restore();
  }
  const caption = $("caption").value.trim();
  if (caption) {
    ctx.font = "800 34px system-ui, sans-serif";
    ctx.textAlign = "center"; ctx.textBaseline = "middle"; ctx.lineJoin = "round";
    ctx.lineWidth = 7; ctx.strokeStyle = "rgba(0,0,0,.88)"; ctx.fillStyle = "#fff";
    // Sin firma dibujada: el texto del usuario lleva posición fija.
    ctx.strokeText(caption, 256, 452, 460); ctx.fillText(caption, 256, 452, 460);
  }
}
function drawLoop() {
  drawFrame();
  if (capturingVideo || visualAnimated || (!video.paused && !video.ended)) {
    drawLoopId = requestAnimationFrame(drawLoop);
  } else {
    drawLoopId = 0;
  }
}
function startDrawLoop() {
  if (!drawLoopId) drawLoopId = requestAnimationFrame(drawLoop);
}
function stopDrawLoop() {
  if (drawLoopId) {
    cancelAnimationFrame(drawLoopId);
    drawLoopId = 0;
  }
}
drawFrame();
video.addEventListener("loadeddata", drawFrame);
video.addEventListener("play", startDrawLoop);
video.addEventListener("pause", () => { stopDrawLoop(); drawFrame(); });
video.addEventListener("ended", () => { stopDrawLoop(); drawFrame(); });
video.addEventListener("timeupdate", updateTimeline);
video.addEventListener("seeked", () => { updateTimeline(); drawFrame(); });
sourceImage.addEventListener("load", () => { drawFrame(); if (visualAnimated) startDrawLoop(); });
$("caption").addEventListener("input", drawFrame);
// Forma, filtro y sincronía: redibujan al instante y se recuerdan.
for (const id of ["shapeMode", "filterMode"]) {
  $(id).addEventListener("change", () => {
    try { localStorage.setItem(`audistickers${id}`, $(id).value); } catch {}
    drawFrame();
  });
  try {
    const saved = localStorage.getItem(`audistickers${id}`);
    if (saved) $(id).value = saved;
  } catch {}
}
const videoAudioSyncInput = $("videoAudioSync");
function syncOffset() { return Math.max(-2, Math.min(2, Number(videoAudioSyncInput.value) || 0)); }
function updateSyncLabel() {
  const value = syncOffset();
  $("videoAudioSyncValue").textContent = value === 0 ? "0.0 s"
    : value > 0 ? `${value.toFixed(1)} s tarde` : `${Math.abs(value).toFixed(1)} s antes`;
}
videoAudioSyncInput.addEventListener("input", () => {
  updateSyncLabel();
  try { localStorage.setItem("audistickersVideoAudioSync", videoAudioSyncInput.value); } catch {}
});
try {
  const savedSync = localStorage.getItem("audistickersVideoAudioSync");
  if (savedSync !== null) videoAudioSyncInput.value = savedSync;
} catch {}
updateSyncLabel();
let draggingTimeline = false;
$("timelineTrack").addEventListener("pointerdown", (event) => {
  if (!videoDuration || working) return;
  draggingTimeline = true;
  $("timelineTrack").setPointerCapture(event.pointerId);
  const rect = $("timelineTrack").getBoundingClientRect();
  const maxStart = Math.max(0, videoDuration - clipDuration());
  startRange.value = String(Math.round(Math.min(maxStart, Math.max(0, (event.clientX - rect.left) / rect.width * videoDuration)) * 10) / 10);
  video.currentTime = startAt();
  updateTimeline();
  event.preventDefault();
});
$("timelineTrack").addEventListener("pointermove", (event) => {
  if (!draggingTimeline) return;
  const rect = $("timelineTrack").getBoundingClientRect();
  const maxStart = Math.max(0, videoDuration - clipDuration());
  startRange.value = String(Math.round(Math.min(maxStart, Math.max(0, (event.clientX - rect.left) / rect.width * videoDuration)) * 10) / 10);
  video.currentTime = startAt();
  updateTimeline();
});
$("timelineTrack").addEventListener("pointerup", () => { draggingTimeline = false; });
$("timelineTrack").addEventListener("pointercancel", () => { draggingTimeline = false; });

function mediaLength(file) {
  const url = URL.createObjectURL(file);
  const media = new Audio();
  media.preload = "metadata";
  return new Promise((resolve, reject) => {
    const clean = () => { media.removeAttribute("src"); URL.revokeObjectURL(url); };
    const timer = setTimeout(() => { clean(); reject(new Error("No se pudo leer la duración del audio.")); }, 15000);
    media.onloadedmetadata = () => { clearTimeout(timer); const value = media.duration; clean(); resolve(value); };
    media.onerror = () => { clearTimeout(timer); clean(); reject(new Error("El navegador no pudo leer ese audio.")); };
    media.src = url;
    media.load();
  });
}

async function drawFilmstrip(src, duration) {
  const generation = ++filmstripGeneration;
  const stripCtx = filmstrip.getContext("2d");
  stripCtx.clearRect(0, 0, filmstrip.width, filmstrip.height);
  const source = document.createElement("video");
  source.muted = true;
  source.playsInline = true;
  source.preload = "auto";
  source.src = src;
  try {
    await new Promise((resolve, reject) => {
      const timeout = setTimeout(() => reject(new Error("thumbnail timeout")), 12000);
      source.onloadeddata = () => { clearTimeout(timeout); resolve(); };
      source.onerror = () => { clearTimeout(timeout); reject(new Error("thumbnail error")); };
      source.load();
    });
    const count = 12;
    const cell = filmstrip.width / count;
    for (let i = 0; i < count; i++) {
      if (generation !== filmstripGeneration) return;
      const target = Math.min(duration - 0.04, (i + 0.5) / count * duration);
      if (Math.abs(source.currentTime - target) > 0.01) await new Promise((resolve) => {
        const timeout = setTimeout(resolve, 2200);
        source.addEventListener("seeked", () => { clearTimeout(timeout); resolve(); }, { once: true });
        source.currentTime = Math.max(0, target);
      });
      if (generation !== filmstripGeneration) return;
      const scale = Math.max(cell / source.videoWidth, filmstrip.height / source.videoHeight);
      const w = source.videoWidth * scale;
      const h = source.videoHeight * scale;
      stripCtx.save();
      stripCtx.beginPath(); stripCtx.rect(i * cell, 0, cell, filmstrip.height); stripCtx.clip();
      stripCtx.drawImage(source, i * cell + (cell - w) / 2, (filmstrip.height - h) / 2, w, h);
      stripCtx.restore();
    }
  } catch {
    showStatus("No pude crear las miniaturas en este navegador; puedes seguir usando la barra de tiempo.");
  } finally {
    source.pause(); source.removeAttribute("src"); source.load();
  }
}

/** Miniaturas de una imagen fija: la misma foto en las 12 celdas. */
function drawImageFilmstrip() {
  const stripCtx = filmstrip.getContext("2d");
  stripCtx.clearRect(0, 0, filmstrip.width, filmstrip.height);
  const count = 12;
  const cell = filmstrip.width / count;
  const scale = Math.max(cell / sourceImage.naturalWidth, filmstrip.height / sourceImage.naturalHeight);
  const w = sourceImage.naturalWidth * scale;
  const h = sourceImage.naturalHeight * scale;
  for (let i = 0; i < count; i++) {
    stripCtx.save();
    stripCtx.beginPath();
    stripCtx.rect(i * cell, 0, cell, filmstrip.height);
    stripCtx.clip();
    stripCtx.drawImage(sourceImage, i * cell + (cell - w) / 2, (filmstrip.height - h) / 2, w, h);
    stripCtx.restore();
  }
}

/** Puntos comunes al cargar cualquier fuente (video o imagen). */
function setupEditor(name, message) {
  $("visualName").textContent = name;
  // Nueva fuente: encuadre por defecto (Rellenar, sin zoom, centrado).
  framing.mode = "cover";
  framing.zoom = 1;
  framing.dx = 0;
  framing.dy = 0;
  $("frameStage").hidden = false;
  $("frameActions").hidden = false;
  $("frameHint").hidden = false;
  clampFraming();
  renderFraming();
  $("editor").hidden = false;
  $("result").hidden = true;
  $("step5Hint").hidden = false;
  // Vuelve al inicio del asistente con la nueva fuente.
  goToStep(1);
  durationRange.max = String(Math.min(10, Math.floor(videoDuration * 10) / 10));
  if (clipDuration() > Number(durationRange.max)) durationRange.value = durationRange.max;
  startRange.value = "0";
  const isImage = visualKind === "image";
  startRange.disabled = isImage;
  updateTimeline();
  if (isImage) {
    $("clipEnd").textContent = "IMAGEN";
    drawImageFilmstrip();
    // La imagen no tiene pista propia: se ofrece elegir audio o grabarlo.
    if (audioModeValue() === "video") {
      $("audioMode").value = "file";
      $("audioMode").dispatchEvent(new Event("change"));
    }
  } else {
    drawFilmstrip(visualUrl, videoDuration);
  }
  drawFrame();
  showStatus(message);
  preloadEngine();
}

visualInput.addEventListener("change", () => {
  handleVisualFile(visualInput.files?.[0]);
});

/**
 * Carga la fuente visual (video o imagen) y la deja lista en el paso 1.
 * Lo usan el selector de archivos y el menú Compartir de Android.
 */
function handleVisualFile(file) {
  if (!file) return;
  if (file.size > 80 * 1024 * 1024) {
    visualInput.value = "";
    showStatus("Este archivo supera 80 MB. Usa uno más pequeño para evitar que el teléfono se quede sin memoria.", true);
    return;
  }
  const isImage = file.type.startsWith("image/");
  const isVideo = file.type.startsWith("video/");
  if (!isImage && !isVideo) {
    visualInput.value = "";
    showStatus("Elige un video (MP4, WebM o MOV) o una imagen (JPG, PNG o GIF).", true);
    return;
  }
  visualFile = file;
  if (visualUrl) URL.revokeObjectURL(visualUrl);
  visualUrl = URL.createObjectURL(file);
  stopDrawLoop();
  video.pause();
  if (isImage) {
    visualKind = "image";
    visualAnimated = file.type === "image/gif";
    video.hidden = true;
    video.removeAttribute("src");
    sourceImage.hidden = false;
    sourceImage.onload = () => {
      if (!sourceImage.naturalWidth) {
        showStatus("No se pudo abrir esta imagen.", true);
        return;
      }
      // Imagen fija: el sticker puede durar de 1 a 10 s sobre la misma foto.
      videoDuration = 10;
      setupEditor(file.name, "Imagen lista. Elige la duración y crea el sticker.");
    };
    sourceImage.onerror = () => showStatus("El navegador no pudo abrir esta imagen. Prueba JPG o PNG.", true);
    sourceImage.src = visualUrl;
    return;
  }
  visualKind = "video";
  visualAnimated = false;
  sourceImage.hidden = true;
  sourceImage.removeAttribute("src");
  video.hidden = false;
  video.src = visualUrl;
  video.load();
  video.onloadedmetadata = () => {
    videoDuration = video.duration;
    if (!Number.isFinite(videoDuration) || videoDuration < 1) {
      showStatus("El clip debe durar al menos 1 segundo.", true);
      return;
    }
    setupEditor(file.name, "Video listo. Busca el instante y prueba el fragmento.");
  };
  video.onerror = () => showStatus("El navegador del teléfono no pudo abrir este video. Prueba MP4 H.264.", true);
}

startRange.addEventListener("input", () => {
  const maxStart = Math.max(0, videoDuration - clipDuration());
  if (startAt() > maxStart) startRange.value = String(maxStart);
  video.currentTime = startAt();
  updateTimeline();
});
durationRange.addEventListener("input", () => {
  updateTimeline();
  document.querySelectorAll("[data-duration]").forEach((button) => button.classList.toggle("active", Math.abs(Number(button.dataset.duration) - clipDuration()) < 0.05));
});
document.querySelectorAll("[data-duration]").forEach((button) => button.addEventListener("click", () => {
  durationRange.value = String(Math.min(Number(button.dataset.duration), Number(durationRange.max)));
  durationRange.dispatchEvent(new Event("input", { bubbles: true }));
}));
function audioModeValue() { return $("audioMode").value; }
function usesExternalAudio() { return audioModeValue() === "file" || audioModeValue() === "record"; }
$("audioMode").addEventListener("change", () => {
  const mode = audioModeValue();
  $("audioUpload").hidden = mode !== "file";
  $("recordBox").hidden = mode !== "record";
  // Se corta la grabación si cambias de modo, pero lo grabado se conserva.
  if (mode !== "record" && recording) stopRecording(true);
});
audioInput.addEventListener("change", () => {
  handleAudioFile(audioInput.files?.[0] || null);
});

/** Carga la pista de audio elegida (selector o menú Compartir de Android). */
async function handleAudioFile(file) {
  audioFile = file;
  if (!audioFile) return;
  if (audioFile.size > 50 * 1024 * 1024) {
    audioInput.value = ""; audioFile = null;
    showStatus("Este audio supera 50 MB. Elige una pista más pequeña.", true);
    return;
  }
  try {
    audioDuration = await mediaLength(audioFile);
    $("audioName").textContent = audioFile.name;
    updateTimeline();
    showStatus(`Audio listo (${audioDuration.toFixed(1)} s).`);
  } catch (error) { showStatus(error.message, true); }
}
$("audioStart").addEventListener("input", () => { $("audioStartLabel").textContent = Number($("audioStart").value).toFixed(1); });

// ---- Grabación directa con el micrófono (RECORD_AUDIO + onPermissionRequest) ----
let mediaRecorder = null;
let recordStream = null;
let recordChunks = [];
let recordStartedAt = 0;
let recordTick = null;
let recording = false;

function setRecordState(text) { $("recordState").textContent = text; }
function stopRecording(keepFile = true) {
  if (recordTick) { clearInterval(recordTick); recordTick = null; }
  const recorder = mediaRecorder;
  mediaRecorder = null;
  if (recorder && recorder.state !== "inactive") {
    try { recorder.stop(); } catch {}
  } else if (!keepFile) {
    recording = false;
    $("recordBtn").textContent = "● Grabar con el micrófono";
    $("recordBtn").classList.remove("recording");
  }
  if (recordStream) {
    recordStream.getTracks().forEach((track) => track.stop());
    recordStream = null;
  }
}
async function finishRecording() {
  recording = false;
  $("recordBtn").textContent = "● Grabar con el micrófono";
  $("recordBtn").classList.remove("recording");
  if (!recordChunks.length) {
    setRecordState("Sin grabación");
    showStatus("La grabación salió vacía. Inténtalo otra vez.", true);
    return;
  }
  const type = recordChunks[0].type || "audio/webm";
  const ext = type.includes("mp4") ? "m4a" : "webm";
  const blob = new Blob(recordChunks, { type });
  recordChunks = [];
  try {
    const file = new File([blob], `grabacion.${ext}`, { type });
    audioFile = file;
    audioDuration = await mediaLength(file);
    $("audioName").textContent = `Grabación (${audioDuration.toFixed(1)} s)`;
    if (audioModeValue() === "record") {
      $("recordBox").hidden = false;
      $("audioUpload").hidden = true;
    }
    updateTimeline();
    setRecordState(`Grabado: ${audioDuration.toFixed(1)} s`);
    showStatus(`Grabación lista (${audioDuration.toFixed(1)} s). Se usará como pista de audio.`);
  } catch (error) {
    setRecordState("Sin grabación");
    showStatus(error.message || "No se pudo leer la grabación.", true);
  }
}
async function startRecording() {
  if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) {
    showStatus("Este dispositivo no permite grabar audio desde el navegador.", true);
    return;
  }
  if (!window.MediaRecorder) {
    showStatus("Este navegador no permite grabar audio. Prueba Chrome actualizado.", true);
    return;
  }
  try {
    recordStream = await navigator.mediaDevices.getUserMedia({ audio: true });
  } catch (error) {
    showStatus(error && error.name === "NotAllowedError"
      ? "Permiso de micrófono denegado. Actívalo en Ajustes de la app y vuelve a intentarlo."
      : "No se pudo abrir el micrófono.", true);
    return;
  }
  const mime = ["audio/webm;codecs=opus", "audio/webm", "audio/mp4"]
    .find((type) => MediaRecorder.isTypeSupported(type));
  recordChunks = [];
  mediaRecorder = mime ? new MediaRecorder(recordStream, { mimeType: mime }) : new MediaRecorder(recordStream);
  mediaRecorder.ondataavailable = (event) => { if (event.data.size) recordChunks.push(event.data); };
  mediaRecorder.onstop = () => {
    const stream = recordStream;
    recordStream = null;
    if (stream) stream.getTracks().forEach((track) => track.stop());
    if (recording) void finishRecording();
  };
  mediaRecorder.start();
  recording = true;
  recordStartedAt = Date.now();
  $("recordBtn").textContent = "■ Detener grabación";
  $("recordBtn").classList.add("recording");
  setRecordState("Grabando… 0.0 s");
  recordTick = setInterval(() => {
    const seconds = (Date.now() - recordStartedAt) / 1000;
    setRecordState(`Grabando… ${seconds.toFixed(1)} s`);
    if (seconds >= 30) stopRecording(true);
  }, 100);
}
$("recordBtn").addEventListener("click", () => {
  if (recording) stopRecording(true);
  else void startRecording();
});

// ---- Procesado del audio: volumen, normalización y fades ----
function bindRangeLabel(id, labelId, format) {
  const input = $(id);
  const label = $(labelId);
  const update = () => { label.textContent = format(Number(input.value) || 0); };
  input.addEventListener("input", update);
  update();
}
bindRangeLabel("audioVolume", "audioVolumeLabel", (value) => String(Math.round(value)));
bindRangeLabel("audioFadeIn", "audioFadeInLabel", (value) => value.toFixed(1));
bindRangeLabel("audioFadeOut", "audioFadeOutLabel", (value) => value.toFixed(1));

$("previewBtn").addEventListener("click", async () => {
  if (!visualFile || working) return;
  if (previewTimer) { clearTimeout(previewTimer); previewTimer = null; video.pause(); mobilePreviewAudio?.pause(); if (mobilePreviewAudioUrl) URL.revokeObjectURL(mobilePreviewAudioUrl); mobilePreviewAudio = null; mobilePreviewAudioUrl = null; $("previewBtn").textContent = "▶ Probar fragmento"; return; }
  try {
    const external = usesExternalAudio();
    if (external && !audioFile) { showStatus("Elige o graba el audio primero.", true); return; }
    const stopPreview = () => {
      video.pause();
      mobilePreviewAudio?.pause();
      if (mobilePreviewAudioUrl) URL.revokeObjectURL(mobilePreviewAudioUrl);
      mobilePreviewAudio = null;
      mobilePreviewAudioUrl = null;
      previewTimer = null;
      $("previewBtn").textContent = "▶ Probar fragmento";
    };
    if (visualKind === "image") {
      // Imagen fija: solo se puede probar la pista de audio elegida o grabada.
      if (!external) { showStatus("La imagen es fija: no hay video que reproducir. Crea el sticker cuando quieras.", true); return; }
      mobilePreviewAudioUrl = URL.createObjectURL(audioFile);
      mobilePreviewAudio = new Audio(mobilePreviewAudioUrl);
      mobilePreviewAudio.currentTime = Number($("audioStart").value) || 0;
      await mobilePreviewAudio.play();
      previewTimer = setTimeout(stopPreview, clipDuration() * 1000);
      $("previewBtn").textContent = "■ Detener prueba";
      return;
    }
    video.currentTime = startAt();
    if (!external) {
      video.muted = false;
      await video.play();
      previewTimer = setTimeout(() => { stopPreview(); video.muted = true; }, clipDuration() * 1000);
      $("previewBtn").textContent = "■ Detener prueba";
      return;
    }
    video.muted = true;
    mobilePreviewAudioUrl = URL.createObjectURL(audioFile);
    mobilePreviewAudio = new Audio(mobilePreviewAudioUrl);
    mobilePreviewAudio.currentTime = Number($("audioStart").value) || 0;
    await Promise.all([video.play(), mobilePreviewAudio.play()]);
    previewTimer = setTimeout(stopPreview, clipDuration() * 1000);
    $("previewBtn").textContent = "■ Detener prueba";
  } catch { showStatus("No se pudo reproducir el fragmento; revisa el formato del video o audio.", true); }
});

function seekVideo(seconds) {
  return new Promise((resolve) => {
    if (Math.abs(video.currentTime - seconds) < 0.01) return resolve();
    const timer = setTimeout(resolve, 5000);
    video.addEventListener("seeked", () => { clearTimeout(timer); resolve(); }, { once: true });
    video.currentTime = seconds;
  });
}
async function captureClip(seconds) {
  if (!window.MediaRecorder || !HTMLCanvasElement.prototype.captureStream) throw new Error("Este navegador no permite capturar el video. Prueba Chrome actualizado.");
  const mime = ["video/webm;codecs=vp8", "video/webm;codecs=vp9", "video/webm"].find((type) => MediaRecorder.isTypeSupported(type));
  if (!mime) throw new Error("Este navegador no ofrece grabación WebM compatible.");
  if (visualKind === "image") {
    // Imagen fija (JPG/PNG/GIF): se graba el lienzo durante la duración elegida.
    const stream = canvas.captureStream(24);
    const recorder = new MediaRecorder(stream, { mimeType: mime, videoBitsPerSecond: 850000 });
    const chunks = [];
    recorder.ondataavailable = (event) => { if (event.data.size) chunks.push(event.data); };
    const stopped = new Promise((resolve, reject) => { recorder.onstop = resolve; recorder.onerror = () => reject(new Error("Falló la captura de la imagen.")); });
    try {
      capturingVideo = true;
      startDrawLoop();
      recorder.start(150);
      await new Promise((resolve) => setTimeout(resolve, Math.round(seconds * 1000)));
      if (recorder.state !== "inactive") recorder.stop();
      await stopped;
      return { blob: new Blob(chunks, { type: mime }), actualStart: 0 };
    } finally {
      capturingVideo = false;
      stopDrawLoop();
      if (recorder.state !== "inactive") { recorder.stop(); try { await stopped; } catch {} }
      stream.getTracks().forEach((track) => track.stop());
      drawFrame();
    }
  }
  video.pause();
  await seekVideo(startAt());
  video.muted = true;
  const stream = canvas.captureStream(24);
  const recorder = new MediaRecorder(stream, { mimeType: mime, videoBitsPerSecond: 850000 });
  const chunks = [];
  recorder.ondataavailable = (event) => { if (event.data.size) chunks.push(event.data); };
  const stopped = new Promise((resolve, reject) => { recorder.onstop = resolve; recorder.onerror = () => reject(new Error("Falló la captura del fragmento.")); });
  try {
    capturingVideo = true;
    startDrawLoop();
    await video.play();
    let actualStart = video.currentTime;
    if (video.requestVideoFrameCallback) {
      actualStart = await new Promise((resolve) => video.requestVideoFrameCallback((_now, metadata) => resolve(metadata.mediaTime)));
    }
    recorder.start(150);
    await new Promise((resolve) => {
      let frame = 0;
      let ended = false;
      const finish = () => { if (ended) return; ended = true; clearTimeout(watchdog); video.removeEventListener("ended", finish); if (frame) video.cancelVideoFrameCallback?.(frame); resolve(); };
      const watchdog = setTimeout(finish, seconds * 1000 + 3000);
      video.addEventListener("ended", finish, { once: true });
      if (video.requestVideoFrameCallback) {
        const check = (_now, meta) => { if (meta.mediaTime >= actualStart + seconds || video.ended) finish(); else frame = video.requestVideoFrameCallback(check); };
        frame = video.requestVideoFrameCallback(check);
      } else setTimeout(finish, seconds * 1000);
    });
    if (recorder.state !== "inactive") recorder.stop();
    await stopped;
    return { blob: new Blob(chunks, { type: mime }), actualStart };
  } finally {
    capturingVideo = false;
    stopDrawLoop();
    if (recorder.state !== "inactive") { recorder.stop(); try { await stopped; } catch {} }
    video.pause(); video.muted = true; stream.getTracks().forEach((track) => track.stop());
    drawFrame();
  }
}

let enginePromise = null;
function setEngineState(text, ready) {
  const hint = $("engineState");
  if (!hint) return;
  hint.textContent = text;
  hint.dataset.ready = String(!!ready);
}
async function getEngine() {
  if (ffmpeg?.loaded) return ffmpeg;
  if (enginePromise) return enginePromise;
  setEngineState("Motor FFmpeg: cargando…", false);
  enginePromise = (async () => {
    const instance = new FFmpeg();
    instance.on("progress", ({ progress }) => { if (Number.isFinite(progress)) $("progress").value = Math.max(0, Math.min(1, progress)); });
    const base = new URL("./vendor/ffmpeg/", location.href).href;
    await instance.load({ coreURL: `${base}ffmpeg-core.js`, wasmURL: `${base}ffmpeg-core.wasm` });
    ffmpeg = instance;
    setEngineState("Motor FFmpeg: listo", true);
    return instance;
  })().catch((error) => {
    enginePromise = null;
    ffmpeg = null;
    setEngineState("Motor FFmpeg: sin cargar (se cargará al crear)", false);
    throw error;
  });
  return enginePromise;
}
/** Precarga el motor en cuanto se elige el clip, para que crear no espere. */
function preloadEngine() {
  if (ffmpeg?.loaded) { setEngineState("Motor FFmpeg: listo", true); return; }
  if (enginePromise) return;
  getEngine().catch(() => {});
}
/** Cancela la creación en curso: termina el worker de FFmpeg. */
function cancelCreation() {
  if (!working) return;
  cancelled = true;
  showStatus("Cancelando la creación…");
  try {
    if (ffmpeg) { ffmpeg.terminate(); }
  } catch {}
  ffmpeg = null;
  enginePromise = null;
  setEngineState("Motor FFmpeg: sin cargar (se recargará al crear)", false);
}
function extension(file, fallback) { return (file.name.split(".").pop() || fallback).toLowerCase().replace(/[^a-z0-9]/g, "").slice(0, 8) || fallback; }
async function writeLocal(engine, name, file) { await engine.writeFile(name, new Uint8Array(await file.arrayBuffer())); }
/** ID estable del paquete de stickers: se genera una vez y se guarda en localStorage. */
function packId() {
  try {
    let id = localStorage.getItem("audistickersPackId");
    if (!id) {
      id = typeof crypto !== "undefined" && typeof crypto.randomUUID === "function"
        ? crypto.randomUUID()
        : `pack-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`;
      localStorage.setItem("audistickersPackId", id);
    }
    return id;
  } catch { return "pack-audistickers"; }
}
function blobBase64(blob) {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onerror = () => reject(new Error("No se pudieron preparar los archivos para compartir."));
    reader.onload = () => resolve(String(reader.result).split(",")[1] || "");
    reader.readAsDataURL(blob);
  });
}

$("cancelBtn").addEventListener("click", cancelCreation);

/** Codifica el WebP animado una vez y devuelve los bytes (o null si no cabe). */
async function encodeWebp(engine, inputName, fps, quality, seconds, seek) {
  const args = ["-hide_banner", "-loglevel", "error", "-y"];
  if (seek > 0) args.push("-ss", String(seek));
  args.push("-i", inputName, "-t", String(seconds),
    "-vf", `fps=${fps},scale=512:512:force_original_aspect_ratio=decrease,pad=512:512:(ow-iw)/2:(oh-ih)/2,setsar=1`,
    "-an", "-c:v", "libwebp_anim", "-lossless", "0", "-quality", String(quality),
    "-compression_level", "4", "-loop", "0", "mobile-sticker.webp");
  // Nunca se reutiliza un WebP anterior: si quedó de otro intento, no confundir.
  try { await engine.deleteFile("mobile-sticker.webp"); } catch {}
  showStatus(`Creando WebP animado (${fps} cuadros/s, calidad ${quality})…`);
  const result = await engine.exec(args, 120000);
  if (result !== 0) throw new Error("No se pudo codificar la animación en este teléfono.");
  const bytes = new Uint8Array(await engine.readFile("mobile-sticker.webp"));
  try { await engine.deleteFile("mobile-sticker.webp"); } catch {}
  return bytes;
}

/** Opciones de salida configurables desde Ajustes.
 *  El tope duro sigue siendo 1 MB (límite de WhatsApp) pase lo que pase. */
function outputOptions() {
  let limit = 1_000_000;
  let preset = "balanced";
  try {
    const stored = Number(localStorage.getItem("audistickersMaxSize"));
    if (stored >= 100_000 && stored <= 1_000_000) limit = Math.round(stored);
    const quality = localStorage.getItem("audistickersQuality");
    if (quality === "quality" || quality === "small") preset = quality;
  } catch {}
  return { limit, preset };
}

/** Búsqueda inteligente: 2-3 pasadas en lugar de probar los 16 pares fps × calidad. */
async function searchWebp(engine, inputName, seconds, seek) {
  const { limit: LIMIT, preset } = outputOptions();
  const plan = preset === "quality"
    ? { first: [15, 70], up: [[15, 85], [12, 90]], range: [40, 85], lowFps: [12, 10], lowQ: 35 }
    : preset === "small"
      ? { first: [10, 45], up: [[12, 55], [10, 60]], range: [10, 45], lowFps: [8, 6], lowQ: 15 }
      : { first: [12, 60], up: [[15, 60], [12, 78]], range: [15, 55], lowFps: [10, 8], lowQ: 20 };
  const first = await encodeWebp(engine, inputName, plan.first[0], plan.first[1], seconds, seek);
  if (first.length <= LIMIT) {
    // Cabe: se intenta subir a más cuadros/s y, si no, subir la calidad.
    const faster = await encodeWebp(engine, inputName, plan.up[0][0], plan.up[0][1], seconds, seek);
    if (faster.length <= LIMIT) return { bytes: faster, fps: plan.up[0][0], quality: plan.up[0][1] };
    const sharper = await encodeWebp(engine, inputName, plan.up[1][0], plan.up[1][1], seconds, seek);
    if (sharper.length <= LIMIT) return { bytes: sharper, fps: plan.up[1][0], quality: plan.up[1][1] };
    return { bytes: first, fps: plan.first[0], quality: plan.first[1] };
  }
  // No cabe: búsqueda binaria sobre la calidad (3 pasadas como máximo).
  let [low, high] = plan.range;
  let best = null;
  for (let i = 0; i < 3 && low <= high; i++) {
    const quality = Math.round((low + high) / 2);
    const candidate = await encodeWebp(engine, inputName, 12, quality, seconds, seek);
    if (candidate.length <= LIMIT) { best = { bytes: candidate, fps: 12, quality }; low = quality + 1; }
    else high = quality - 1;
  }
  if (best) return best;
  // Sigue sin caber: se reducen los cuadros por segundo.
  for (const fps of plan.lowFps) {
    const candidate = await encodeWebp(engine, inputName, fps, plan.lowQ, seconds, seek);
    if (candidate.length <= LIMIT) return { bytes: candidate, fps, quality: plan.lowQ };
  }
  return null;
}

/** Cadena de filtros de audio: volumen, normalización y fades. */
function audioFilterChain(seconds) {
  const volume = (Number($("audioVolume")?.value) || 100) / 100;
  const normalize = !!$("audioNormalize")?.checked;
  const fadeIn = Math.max(0, Number($("audioFadeIn")?.value) || 0);
  const fadeOut = Math.max(0, Number($("audioFadeOut")?.value) || 0);
  const parts = [];
  if (normalize) parts.push("loudnorm=I=-16:TP=-1.5:LRA=11");
  if (Math.abs(volume - 1) > 0.001) parts.push(`volume=${volume.toFixed(2)}`);
  if (fadeIn > 0) parts.push(`afade=t=in:st=0:d=${Math.min(fadeIn, Math.max(0, seconds - 0.1)).toFixed(2)}`);
  if (fadeOut > 0 && seconds > fadeOut + 0.1) {
    parts.push(`afade=t=out:st=${(seconds - fadeOut).toFixed(2)}:d=${fadeOut.toFixed(2)}`);
  }
  return parts;
}

$("createBtn").addEventListener("click", async () => {
  if (!visualFile || working) return;
  const external = usesExternalAudio();
  if (external && !audioFile) {
    showStatus(audioModeValue() === "record"
      ? "Graba tu audio con el micrófono antes de crear el sticker."
      : "Elige un archivo de audio para continuar.", true);
    return;
  }
  if (!external && visualKind === "image") {
    showStatus("La imagen no tiene audio propio: elige una pista o graba con el micrófono.", true);
    return;
  }
  working = true;
  cancelled = false;
  outputSeconds = 0;
  // Congela el encuadre mientras se graba: si no, el vídeo cambiaría a mitad de captura.
  frameStage.style.pointerEvents = "none";
  const encuadre = {
    modo: framing.mode === "contain" ? "ajustar" : "rellenar",
    zoom: Number(framing.zoom.toFixed(2)),
    x: Math.round(framing.dx),
    y: Math.round(framing.dy),
  };
  $("whatsappSendStatus").textContent = "";
  $("createBtn").disabled = true; $("previewBtn").disabled = true; visualInput.disabled = true; audioInput.disabled = true; durationRange.disabled = true; startRange.disabled = true;
  $("cancelBtn").hidden = false;
  $("wizPrev").disabled = true; $("wizNext").disabled = true;
  $("progress").hidden = false; $("progress").value = 0; $("result").hidden = true;
  const temporary = [];
  try {
    const audioStart = external ? Number($("audioStart").value) || 0 : 0;
    let seconds = Math.min(clipDuration(), videoDuration - startAt(), external ? audioDuration - audioStart : videoDuration);
    if (seconds < 0.5) throw new Error("El fragmento seleccionado no tiene suficiente video o audio.");
    // Sincronía fina (±2 s): solo aplica al audio original del video, como en escritorio.
    const sync = external ? 0 : syncOffset();
    // Ruta directa: sin caption, sin forma/filtro y encuadre por defecto
    // => FFmpeg recorta y escala el archivo original, sin pasar por la captura WebM.
    const direct = visualKind === "video"
      && !$("caption").value.trim()
      && ($("shapeMode")?.value || "square") === "square"
      && ($("filterMode")?.value || "none") === "none"
      && framing.mode === "cover" && framing.zoom === 1 && framing.dx === 0 && framing.dy === 0;
    let engine = null;
    let visualName = null;
    let seek = 0;
    let alignedStart;
    if (direct) {
      showStatus("Preparando el video en el teléfono…");
      engine = await getEngine();
      if (cancelled) throw new Error("Creación cancelada.");
      visualName = `mobile-source.${extension(visualFile, "mp4")}`;
      await writeLocal(engine, visualName, visualFile);
      temporary.push(visualName);
      seek = Math.max(0, startAt());
      alignedStart = Math.max(0, startAt() + sync);
    } else {
      showStatus("Preparando el video en el teléfono…");
      const capture = await captureClip(seconds);
      if (cancelled) throw new Error("Creación cancelada.");
      engine = await getEngine();
      visualName = "mobile-visual.webm";
      await engine.writeFile(visualName, new Uint8Array(await capture.blob.arrayBuffer()));
      temporary.push(visualName);
      alignedStart = external ? audioStart : Math.max(0, capture.actualStart + sync);
    }
    // Con la sincronía aplicada puede faltar audio: se recorta la duración si hace falta.
    if (!external && visualKind === "video" && alignedStart < videoDuration) {
      const clamped = Math.min(seconds, videoDuration - alignedStart);
      if (clamped >= 0.5 && Math.abs(clamped - seconds) > 0.01) seconds = clamped;
    }
    if (cancelled) throw new Error("Creación cancelada.");
    const soundFile = external ? audioFile : visualFile;
    // En la ruta directa el vídeo original ya está en el motor: se reutiliza para
    // el audio y no se copia dos veces (archivos de hasta 80 MB).
    const soundName = (!external && visualKind === "video" && direct)
      ? visualName
      : `mobile-sound.${extension(soundFile, "dat")}`;
    if (soundName !== visualName) await writeLocal(engine, soundName, soundFile);
    if (!temporary.includes(soundName)) temporary.push(soundName);
    const audioArgs = ["-hide_banner", "-loglevel", "error", "-y"];
    if (alignedStart > 0) audioArgs.push("-ss", String(alignedStart));
    audioArgs.push("-i", soundName);
    const filters = audioFilterChain(seconds);
    if (filters.length) audioArgs.push("-af", filters.join(","));
    audioArgs.push("-t", String(seconds), "-vn", "-ac", "1", "-ar", "48000", "-c:a", "libopus", "-b:a", "48k", "-f", "ogg", "mobile-sound.ogg");
    showStatus("Preparando el audio Ogg/Opus…");
    let audioCode = await engine.exec(audioArgs, 120000);
    // Respaldo: si el motor no incluye loudnorm (u otros filtros), se reintenta
    // sin normalizar y, por último, sin ningún filtro, para no perder el sticker.
    if (audioCode !== 0 && filters.length) {
      const withoutNorm = filters.filter((part) => !part.startsWith("loudnorm"));
      const attempts = [];
      if (withoutNorm.length !== filters.length) attempts.push(withoutNorm);
      attempts.push([]);
      for (const attempt of attempts) {
        showStatus(attempt.length
          ? "El motor no admite ese filtro de audio; se continúa sin él…"
          : "El motor no admite filtros de audio; se continúa sin ellos…");
        const retry = audioArgs.slice();
        const at = retry.indexOf("-af");
        if (attempt.length) retry[at + 1] = attempt.join(",");
        else retry.splice(at, 2);
        audioCode = await engine.exec(retry, 120000);
        if (audioCode === 0) break;
      }
    }
    if (audioCode !== 0) throw new Error("No se pudo extraer el audio. Prueba con un MP4 H.264 o una pista MP3/M4A.");
    if (cancelled) throw new Error("Creación cancelada.");
    temporary.push("mobile-sound.ogg");
    const found = await searchWebp(engine, visualName, seconds, seek);
    if (cancelled) throw new Error("Creación cancelada.");
    if (!found) throw new Error("El WebP supera 1 MB. Prueba con un fragmento más corto o un video menos detallado.");
    const webp = found.bytes;
    const ogg = new Uint8Array(await engine.readFile("mobile-sound.ogg"));
    // Metadatos del paquete: se escriben como EXIF dentro del WebP final. Descarga,
    // compartir y envío usan todos estos mismos bytes, así que el EXIF viaja siempre.
    const nombrePaquete = ($("packNameInput")?.value || "").trim();
    const autorPaquete = ($("packAuthorInput")?.value || "").trim();
    // La nota se autogenera desde App + Creador si el usuario la dejó vacía.
    let notaPaquete = ($("packCreditInput")?.value || "").trim();
    if (!notaPaquete && (nombrePaquete || autorPaquete)) {
      notaPaquete = `Creador: ${autorPaquete} · App: ${nombrePaquete}`;
    }
    let exifInfo = null;
    let webpFinal = webp;
    try {
      if (nombrePaquete || autorPaquete || notaPaquete) {
        const conExif = writeWebpExif(webp, {
          packId: packId(),
          packName: nombrePaquete,
          packAuthor: autorPaquete,
          accessibilityText: notaPaquete,
        });
        if (conExif.applied && conExif.bytes.length <= 1_000_000) {
          webpFinal = conExif.bytes;
          exifInfo = { ...readWebpExif(conExif.bytes), applied: true, reason: conExif.reason };
        } else if (conExif.applied) {
          exifInfo = { applied: false, reason: "el EXIF superaría el límite de 1 MB; se exporta sin metadatos" };
        } else {
          exifInfo = { applied: false, reason: conExif.reason };
        }
      } else {
        exifInfo = { applied: false, reason: "sin nombre ni autor; no se escribió EXIF" };
      }
    } catch (error) {
      exifInfo = { applied: false, reason: error?.message || String(error) };
    }
    const webpBlob = new Blob([webpFinal], { type: "image/webp" });
    const oggBlob = new Blob([ogg], { type: "audio/ogg; codecs=opus" });
    if (outputWebpUrl) URL.revokeObjectURL(outputWebpUrl);
    if (outputOggUrl) URL.revokeObjectURL(outputOggUrl);
    outputWebpUrl = URL.createObjectURL(webpBlob); outputOggUrl = URL.createObjectURL(oggBlob);
    $("webpPreview").src = outputWebpUrl; $("audioPreview").src = outputOggUrl;
    $("webpDownload").href = outputWebpUrl; $("oggDownload").href = outputOggUrl;
    outputSeconds = seconds;
    $("result").hidden = false;
    $("step5Hint").hidden = true;
    // Al terminar la creación se avanza solo al paso de envío.
    goToStep(5);
    showStatus(`Listo. WebP ${(webpBlob.size / 1024).toFixed(0)} KB (${found.fps} cuadros/s) · Ogg/Opus ${(oggBlob.size / 1024).toFixed(0)} KB · encuadre ${encuadre.modo} ×${encuadre.zoom} · paquete ${nombrePaquete ? `«${nombrePaquete}»` : "(sin nombre)"} · autor ${autorPaquete || "(sin autor)"}${exifInfo?.applied ? " · EXIF escrito" : " · EXIF no escrito"}.`);
    try { await engine.deleteFile("mobile-sticker.webp"); } catch {}
  } catch (error) {
    console.error("Audistickers mobile:", error);
    if (cancelled) showStatus("Creación cancelada. Nada se ha guardado.");
    else showStatus(error?.message || "No se pudo crear el sticker en este teléfono.", true);
  } finally {
    try { if (ffmpeg?.loaded) for (const file of temporary) { try { await ffmpeg.deleteFile(file); } catch {} } } catch {}
    $("progress").hidden = true;
    $("cancelBtn").hidden = true;
    working = false;
    cancelled = false;
    frameStage.style.pointerEvents = "";
    $("createBtn").disabled = !visualFile; $("previewBtn").disabled = !visualFile; visualInput.disabled = false; audioInput.disabled = false; durationRange.disabled = false; startRange.disabled = visualKind === "image";
    $("wizPrev").disabled = currentStep === 1;
    $("wizNext").disabled = false;
  }
});

$("diagnoseBtn")?.addEventListener("click", () => {
  if (window.AndroidBridge?.diagnoseWhatsApp) {
    try { AndroidBridge.diagnoseWhatsApp(); }
    catch (error) { showStatus(error.message || "No se pudo abrir el diagnóstico.", true); }
    return;
  }
  showStatus("El diagnóstico de WhatsApp Web solo está disponible en el APK de Android.", true);
});

$("sendWhatsAppBtn").addEventListener("click", async () => {
  if (!outputWebpUrl || !outputOggUrl) {
    // Diagnóstico: aquí el botón se quedaba en silencio total.
    console.warn("sendWhatsAppBtn: sin outputWebpUrl/outputOggUrl (¿sticker no creado en esta sesión?)");
    return;
  }
  const button = $("sendWhatsAppBtn");
  const status = $("whatsappSendStatus");
  button.disabled = true;
  status.dataset.error = "false";
  status.textContent = "Preparando los archivos para WhatsApp…";
  try {
    const webpBlob = await (await fetch(outputWebpUrl)).blob();
    const oggBlob = await (await fetch(outputOggUrl)).blob();
    if (!window.AndroidBridge?.sendStickerToWhatsApp) {
      throw new Error("El envío a WhatsApp Web solo está disponible en el APK de Android.");
    }
    AndroidBridge.sendStickerToWhatsApp(
      await blobBase64(webpBlob),
      await blobBase64(oggBlob),
      Math.max(1, Math.round(outputSeconds || clipDuration())),
      $("unlockFlags").checked,
    );
    const chipState = $("whatsappStateChip")?.textContent || "";
    status.textContent = chipState === "Cargando"
      ? "Enviando: esperando a que termine de conectar WhatsApp Web…"
      : "Enviando en segundo plano a tu chat «Tú»…";
  } catch (error) {
    button.disabled = false;
    status.dataset.error = "true";
    status.textContent = error.message || "No se pudo preparar el envío a WhatsApp.";
  }
});

// El overlay nativo devuelve aquí el resultado: actualiza el estado y reactiva el botón.
window.AudistickersSendFinished = (ok, message) => {
  const status = $("whatsappSendStatus");
  const button = $("sendWhatsAppBtn");
  if (button) button.disabled = false;
  if (status) {
    status.dataset.error = String(!ok);
    status.textContent = message || (ok ? "Envío completado." : "Envío fallido.");
  }
};

$("shareBtn").addEventListener("click", async () => {
  if (!outputWebpUrl || !outputOggUrl) return;
  const webpBlob = await (await fetch(outputWebpUrl)).blob();
  const oggBlob = await (await fetch(outputOggUrl)).blob();
  if (window.AndroidBridge?.shareFiles) {
    try { AndroidBridge.shareFiles(await blobBase64(webpBlob), await blobBase64(oggBlob)); }
    catch (error) { showStatus(error.message || "No se pudo abrir Compartir.", true); }
    return;
  }
  const files = [new File([webpBlob], "audistickers.webp", { type: "image/webp" }), new File([oggBlob], "audistickers.ogg", { type: "audio/ogg" })];
  if (navigator.canShare?.({ files }) && navigator.share) {
    try { await navigator.share({ files, title: "Audistickers" }); }
    catch (error) { if (error?.name !== "AbortError") showStatus("No se pudo abrir Compartir. Descarga el WebP y el audio por separado.", true); }
  } else showStatus("Este navegador no admite compartir dos archivos. Descarga el WebP y el Ogg por separado.");
});

for (const [id, name, mime, url] of [["webpDownload", "audistickers.webp", "image/webp", () => outputWebpUrl], ["oggDownload", "audistickers.ogg", "audio/ogg", () => outputOggUrl]]) {
  $(id).addEventListener("click", async (event) => {
    if (!window.AndroidBridge?.saveBase64) return;
    event.preventDefault();
    try { AndroidBridge.saveBase64(name, mime, await blobBase64(await (await fetch(url())).blob())); }
    catch (error) { showStatus(error.message || "No se pudo guardar el archivo.", true); }
  });
}

// Estado del WebView de WhatsApp Web en segundo plano (lo llama MainActivity).
const waStateLabels = { loading: "Cargando", connected: "Conectado", disconnected: "Desconectado" };
window.AudistickersWhatsAppState = (state) => {
  const chip = $("whatsappStateChip");
  if (!chip) return;
  chip.textContent = waStateLabels[state] || "Desconectado";
  chip.className = `wa-chip wa-${state}`;
  const note = $("whatsappEntryNote");
  if (note) {
    note.textContent = state === "connected"
      ? "Conectado en segundo plano. El envío no abre esta pantalla."
      : state === "loading"
        ? "Cargando en segundo plano. Espera a que conecte para enviar."
        : "Sin vincular. Usa «Vincular WhatsApp» cuando quieras.";
  }
};
window.AudistickersWhatsAppState("loading");

// ---- Compartir desde otras apps (lo llama MainActivity con el archivo copiado a caché) ----
window.AudistickersSharedFile = async (url, name, mime) => {
  try {
    const response = await fetch(url);
    const blob = await response.blob();
    if (!blob.size) {
      showStatus("No se pudo abrir el archivo compartido.", true);
      return;
    }
    const type = mime || blob.type || "";
    const file = new File([blob], name || "compartido", { type });
    if (type.startsWith("audio/")) {
      // Un audio no puede ser la fuente: se carga como pista del paso 2.
      $("audioMode").value = "file";
      $("audioMode").dispatchEvent(new Event("change"));
      await handleAudioFile(file);
      if (audioFile === file) {
        showStatus(`Audio compartido cargado (${audioDuration.toFixed(1)} s). Se usará en el paso 2.`);
      }
      return;
    }
    if (!type.startsWith("video/") && !type.startsWith("image/")) {
      showStatus("Comparte un video (MP4, WebM o MOV) o una imagen (JPG, PNG o GIF).", true);
      return;
    }
    handleVisualFile(file);
  } catch (error) {
    showStatus("No se pudo abrir el archivo compartido.", true);
  }
};

// Enlace compartido: aviso amable (sin rojo) — esta app no descarga videos.
window.AudistickersSharedNotice = (message) => {
  goToStep(1);
  showStatus(message, false);
};

$("whatsappBtn")?.addEventListener("click", () => {
  if (window.AndroidBridge?.openWhatsApp) {
    try { AndroidBridge.openWhatsApp(); }
    catch (error) { showStatus(error.message || "No se pudo abrir WhatsApp Web.", true); }
    return;
  }
  showStatus("WhatsApp Web solo está disponible en el APK de Android.", true);
});

// Campos del paquete de stickers: valores por defecto (compartidos con Ajustes),
// nota automática, guardado local y ID estable del paquete.
(function initPackFields() {
  const nameInput = $("packNameInput");
  const authorInput = $("packAuthorInput");
  const creditInput = $("packCreditInput");
  const settingsName = $("setPackName");
  const settingsAuthor = $("setPackAuthor");
  if (!nameInput || !authorInput) return;
  const load = (key, fallback) => {
    try {
      const value = localStorage.getItem(key);
      return value === null ? fallback : value;
    } catch { return fallback; }
  };
  const persist = (key, value) => { try { localStorage.setItem(key, value); } catch {} };
  nameInput.value = load("audistickersPackNameV2", "Audistickers");
  authorInput.value = load("audistickersPackAuthorV2", "Who'sPedro");
  if (settingsName) settingsName.value = nameInput.value;
  if (settingsAuthor) settingsAuthor.value = authorInput.value;

  /** Nota automática «Creador: X · App: Y»: solo se pierde si el usuario la escribe. */
  const autoCredit = () => `Creador: ${authorInput.value.trim() || "—"} · App: ${nameInput.value.trim() || "—"}`;
  let creditAuto = false;
  if (creditInput) {
    const stored = load("audistickersPackCreditV2", "");
    creditAuto = !stored;
    creditInput.value = stored || autoCredit();
    creditInput.addEventListener("input", () => {
      creditAuto = false;
      persist("audistickersPackCreditV2", creditInput.value);
    });
  }
  const syncCredit = () => { if (creditInput && creditAuto) creditInput.value = autoCredit(); };
  const bind = (stepInput, settingsInput, key) => {
    const update = (from, to) => {
      persist(key, from.value);
      if (to) to.value = from.value;
      syncCredit();
    };
    stepInput.addEventListener("input", () => update(stepInput, settingsInput));
    if (settingsInput) settingsInput.addEventListener("input", () => update(settingsInput, stepInput));
  };
  bind(nameInput, settingsName, "audistickersPackNameV2");
  bind(authorInput, settingsAuthor, "audistickersPackAuthorV2");
  try { packId(); } catch {}
})();

window.addEventListener("beforeunload", () => {
  if (visualUrl) URL.revokeObjectURL(visualUrl);
  if (outputWebpUrl) URL.revokeObjectURL(outputWebpUrl);
  if (outputOggUrl) URL.revokeObjectURL(outputOggUrl);
  if (ffmpeg?.loaded) ffmpeg.terminate();
});

// ---- Biblioteca local: WebP + Ogg + duración en el almacenamiento interno ----
function libraryBridge() {
  const bridge = window.AndroidBridge;
  return bridge && typeof bridge.saveStickerToLibrary === "function" ? bridge : null;
}
function b64ToBlob(base64, mime) {
  const binary = atob(base64);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
  return new Blob([bytes], { type: mime });
}
function renderLibrary() {
  const list = $("libraryList");
  const empty = $("libraryEmpty");
  if (!list || !empty) return;
  const bridge = libraryBridge();
  if (!bridge) {
    list.innerHTML = "";
    empty.hidden = false;
    empty.textContent = "La biblioteca solo está disponible en el APK de Android.";
    return;
  }
  let items = [];
  try { items = JSON.parse(bridge.listStickersFromLibrary() || "[]"); } catch { items = []; }
  list.innerHTML = "";
  empty.hidden = items.length > 0;
  empty.textContent = "Aún no hay stickers guardados.";
  for (const item of items) {
    const row = document.createElement("div");
    row.className = "library-item";
    const thumb = document.createElement("img");
    thumb.alt = "";
    if (item.thumb) thumb.src = `data:image/png;base64,${item.thumb}`;
    const meta = document.createElement("div");
    meta.className = "library-meta";
    const title = document.createElement("b");
    title.textContent = item.name || "Sticker";
    const sub = document.createElement("span");
    sub.textContent = `${Number(item.seconds) || 0} s · ${item.created || ""}`;
    meta.append(title, sub);
    const actions = document.createElement("div");
    actions.className = "library-actions";
    const send = document.createElement("button");
    send.type = "button";
    send.className = "library-send";
    send.textContent = "Enviar";
    send.addEventListener("click", () => { void useLibrarySticker(item.id, true); });
    const view = document.createElement("button");
    view.type = "button";
    view.textContent = "Ver";
    view.addEventListener("click", () => { void useLibrarySticker(item.id, false); });
    const remove = document.createElement("button");
    remove.type = "button";
    remove.className = "library-del";
    remove.textContent = "Borrar";
    remove.addEventListener("click", () => {
      if (!window.confirm("¿Borrar este sticker de la biblioteca?")) return;
      try { bridge.deleteStickerFromLibrary(item.id); } catch {}
      renderLibrary();
    });
    actions.append(send, view, remove);
    row.append(thumb, meta, actions);
    list.appendChild(row);
  }
}
async function useLibrarySticker(id, sendNow) {
  const bridge = libraryBridge();
  if (!bridge) return;
  try {
    const data = JSON.parse(bridge.loadStickerFromLibrary(id) || "null");
    if (!data || !data.webp || !data.ogg) throw new Error("No se pudo cargar el sticker guardado.");
    if (outputWebpUrl) URL.revokeObjectURL(outputWebpUrl);
    if (outputOggUrl) URL.revokeObjectURL(outputOggUrl);
    outputWebpUrl = URL.createObjectURL(b64ToBlob(data.webp, "image/webp"));
    outputOggUrl = URL.createObjectURL(b64ToBlob(data.ogg, "audio/ogg; codecs=opus"));
    outputSeconds = Number(data.seconds) || 5;
    $("webpPreview").src = outputWebpUrl;
    $("audioPreview").src = outputOggUrl;
    $("webpDownload").href = outputWebpUrl;
    $("oggDownload").href = outputOggUrl;
    $("result").hidden = false;
    $("libraryStatus").dataset.error = "false";
    $("libraryStatus").textContent = `Sticker «${data.name || "Audistickers"}» cargado de la biblioteca.`;
    $("result").scrollIntoView({ behavior: "smooth", block: "start" });
    if (sendNow) $("sendWhatsAppBtn").click();
  } catch (error) {
    $("libraryStatus").dataset.error = "true";
    $("libraryStatus").textContent = error.message || "No se pudo cargar el sticker de la biblioteca.";
  }
}
$("saveLibraryBtn").addEventListener("click", async () => {
  const status = $("libraryStatus");
  if (!outputWebpUrl || !outputOggUrl) {
    status.dataset.error = "true";
    status.textContent = "Crea primero un sticker para guardarlo.";
    return;
  }
  const bridge = libraryBridge();
  if (!bridge) {
    status.dataset.error = "true";
    status.textContent = "La biblioteca solo está disponible en el APK de Android.";
    return;
  }
  try {
    const webpB64 = await blobBase64(await (await fetch(outputWebpUrl)).blob());
    const oggB64 = await blobBase64(await (await fetch(outputOggUrl)).blob());
    const name = ($("packNameInput")?.value || "").trim() || "Audistickers";
    const id = bridge.saveStickerToLibrary(
      webpB64,
      oggB64,
      Math.max(1, Math.round(outputSeconds || clipDuration())),
      name,
    );
    status.dataset.error = id ? "false" : "true";
    status.textContent = id
      ? "Guardado en la biblioteca del teléfono."
      : "No se pudo guardar en la biblioteca.";
    if (id) renderLibrary();
  } catch (error) {
    status.dataset.error = "true";
    status.textContent = error.message || "No se pudo guardar en la biblioteca.";
  }
});
$("openWaAppBtn").addEventListener("click", () => {
  if (!window.AndroidBridge?.openWhatsAppApp) {
    $("libraryStatus").dataset.error = "true";
    $("libraryStatus").textContent = "Abrir WhatsApp solo está disponible en el APK de Android.";
    return;
  }
  try { AndroidBridge.openWhatsAppApp(); }
  catch (error) {
    $("libraryStatus").dataset.error = "true";
    $("libraryStatus").textContent = error.message || "No se pudo abrir WhatsApp.";
  }
});
renderLibrary();

// ---- Asistente por pasos: Fuente · Audio · Estilo · Revisar · Enviar ----
const STEP_COUNT = 5;
let currentStep = 1;

/** Validación antes de avanzar: el aviso sale aquí, no al pulsar «Crear». */
function canLeaveStep(step) {
  if (step === 1) {
    if (!visualFile) {
      showStatus("Carga un video o una imagen para continuar.", true);
      return false;
    }
    if (!videoDuration) {
      showStatus("Espera a que cargue el archivo para continuar.", true);
      return false;
    }
    return true;
  }
  if (step === 2) {
    const external = usesExternalAudio();
    if (external && !audioFile) {
      showStatus(audioModeValue() === "record"
        ? "Graba tu audio con el micrófono antes de continuar."
        : "Elige un archivo de audio antes de continuar.", true);
      return false;
    }
    if (!external && visualKind === "image") {
      showStatus("La imagen no tiene audio propio: elige una pista o graba con el micrófono.", true);
      return false;
    }
    return true;
  }
  return true;
}

function renderStepThumb() {
  const thumb = $("stepThumb");
  if (!thumb) return;
  const target = thumb.getContext("2d");
  target.clearRect(0, 0, thumb.width, thumb.height);
  target.drawImage(canvas, 0, 0, thumb.width, thumb.height);
}

function goToStep(step) {
  const next = Math.max(1, Math.min(STEP_COUNT, step));
  currentStep = next;
  // Cada paso solo muestra sus propios errores: se retira el aviso de validación heredado.
  const statusEl = $("status");
  if (statusEl && statusEl.dataset.error === "true") {
    statusEl.textContent = "";
    statusEl.dataset.error = "false";
  }
  document.querySelectorAll("[data-step]").forEach((panel) => {
    panel.hidden = Number(panel.dataset.step) !== next;
  });
  document.querySelectorAll("[data-goto]").forEach((button) => {
    const index = Number(button.dataset.goto);
    button.classList.toggle("is-active", index === next);
    button.classList.toggle("is-done", index < next);
    button.classList.toggle("is-locked", index > next);
    if (index === next) button.setAttribute("aria-current", "step");
    else button.removeAttribute("aria-current");
  });
  $("wizCount").textContent = `${next} / ${STEP_COUNT}`;
  $("wizPrev").disabled = next === 1 || working;
  // En el paso 4 la única acción es «Crear»: Siguiente se habilita con el resultado.
  $("wizNext").disabled = working || (next === 4 && $("result").hidden);
  $("wizNext").hidden = next === STEP_COUNT;
  if (next === 4) {
    drawFrame();
    renderStepThumb();
  }
  if (next === 1) renderFraming();
  // La biblioteca es sección propia al final: se muestra en el paso 5.
  $("library").hidden = next !== 5;
}

$("wizNext").addEventListener("click", () => {
  if (working) return;
  if (!canLeaveStep(currentStep)) return;
  goToStep(currentStep + 1);
});
$("wizPrev").addEventListener("click", () => {
  if (working) return;
  goToStep(currentStep - 1);
});
document.querySelectorAll("[data-goto]").forEach((button) => button.addEventListener("click", () => {
  if (working) return;
  const target = Number(button.dataset.goto);
  // Solo se puede saltar hacia atrás o al paso alcanzado; para avanzar se valida.
  if (target > currentStep) {
    for (let step = currentStep; step < target; step++) {
      if (!canLeaveStep(step)) return;
    }
  }
  goToStep(target);
}));

// ---- Panel de ajustes (engranaje) ----
$("settingsBtn").addEventListener("click", () => { $("settingsPanel").hidden = false; });
$("settingsClose").addEventListener("click", () => { $("settingsPanel").hidden = true; });
$("settingsPanel").addEventListener("click", (event) => {
  if (event.target === $("settingsPanel")) $("settingsPanel").hidden = true;
});

// ---- Ajustes: calidad/salida, envío experimental, almacenamiento y acerca de ----
(function initOutputSettings() {
  const quality = $("setQuality");
  const maxSize = $("setMaxSize");
  if (!quality || !maxSize) return;
  const load = (key, fallback) => { try { return localStorage.getItem(key) ?? fallback; } catch { return fallback; } };
  quality.value = load("audistickersQuality", "balanced");
  if (!["balanced", "quality", "small"].includes(quality.value)) quality.value = "balanced";
  maxSize.value = load("audistickersMaxSize", "1000000");
  if (!["1000000", "500000", "250000"].includes(maxSize.value)) maxSize.value = "1000000";
  quality.addEventListener("change", () => { try { localStorage.setItem("audistickersQuality", quality.value); } catch {} });
  maxSize.addEventListener("change", () => { try { localStorage.setItem("audistickersMaxSize", maxSize.value); } catch {} });
})();

/** Envío experimental: con el interruptor apagado el botón de envío queda inerte. */
function applySendGate() {
  let enabled = true;
  try { enabled = localStorage.getItem("audistickersExperimentalSend") !== "0"; } catch {}
  const toggle = $("experimentalSend");
  if (toggle) toggle.checked = enabled;
  const button = $("sendWhatsAppBtn");
  if (button) {
    button.disabled = !enabled;
    button.title = enabled ? "" : "Actívalo en Ajustes → Vinculación y envío.";
  }
}
$("experimentalSend")?.addEventListener("change", () => {
  const enabled = $("experimentalSend").checked;
  try { localStorage.setItem("audistickersExperimentalSend", enabled ? "1" : "0"); } catch {}
  applySendGate();
});
applySendGate();

$("settingsLinkBtn")?.addEventListener("click", () => { $("whatsappBtn").click(); });

$("privacyBtn")?.addEventListener("click", () => {
  const text = $("privacyText");
  if (text) text.hidden = !text.hidden;
});

/** Borra la biblioteca guardada (pedir confirmación antes). */
$("clearLibraryBtn")?.addEventListener("click", () => {
  const note = $("storageNote");
  const bridge = libraryBridge();
  if (!bridge) {
    if (note) note.textContent = "La biblioteca solo está disponible en el APK de Android.";
    return;
  }
  let items = [];
  try { items = JSON.parse(bridge.listStickersFromLibrary() || "[]"); } catch { items = []; }
  if (!items.length) {
    if (note) note.textContent = "No hay stickers guardados que borrar.";
    return;
  }
  if (!window.confirm(`¿Borrar los ${items.length} stickers guardados de la biblioteca?`)) return;
  let ok = 0;
  for (const item of items) {
    try { if (bridge.deleteStickerFromLibrary(item.id)) ok++; } catch {}
  }
  renderLibrary();
  if (note) note.textContent = `Borrados ${ok} de ${items.length} stickers de la biblioteca.`;
});

/** Borra archivos temporales del motor, blobs de la sesión y la caché de la WebView. */
$("clearCacheBtn")?.addEventListener("click", async () => {
  const note = $("storageNote");
  const parts = [];
  try {
    if (ffmpeg?.loaded) {
      const listed = await ffmpeg.listDir("/");
      const names = (Array.isArray(listed) ? listed : listed?.files || [])
        .filter((name) => String(name).startsWith("mobile-"));
      for (const name of names) {
        try { await ffmpeg.deleteFile(name); } catch {}
      }
      if (names.length) parts.push(`${names.length} archivos temporales del motor`);
    }
  } catch {}
  try {
    if (window.AndroidBridge?.clearCache) { AndroidBridge.clearCache(); parts.push("caché de la WebView"); }
  } catch {}
  try {
    if (window.caches) {
      const keys = await caches.keys();
      await Promise.all(keys.map((key) => caches.delete(key)));
      if (keys.length) parts.push("caché de datos del navegador");
    }
  } catch {}
  if (outputWebpUrl) { URL.revokeObjectURL(outputWebpUrl); outputWebpUrl = null; }
  if (outputOggUrl) { URL.revokeObjectURL(outputOggUrl); outputOggUrl = null; }
  if (!$("result").hidden) {
    $("result").hidden = true;
    $("step5Hint").hidden = false;
    $("webpPreview").removeAttribute("src");
    $("audioPreview").removeAttribute("src");
    $("webpDownload").removeAttribute("href");
    $("oggDownload").removeAttribute("href");
  }
  if (note) note.textContent = parts.length ? `Caché borrada: ${parts.join(" · ")}.` : "No había caché que borrar.";
});

goToStep(1);
