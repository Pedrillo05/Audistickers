import { FFmpeg } from "./vendor/ffmpeg/index.js";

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
let audioFile = null;
let videoDuration = 0;
let audioDuration = 0;
let ffmpeg = null;
let working = false;
let outputWebpUrl = null;
let outputOggUrl = null;
let outputSeconds = 0;
let previewTimer = null;
let mobilePreviewAudio = null;
let mobilePreviewAudioUrl = null;
let filmstripGeneration = 0;

// ---- Encuadre del sticker: zoom, desplazamiento y modo (Rellenar/Ajustar) ----
const frameStage = $("frameStage");
const frameBox = $("frameBox");
/** Estado del encuadre en unidades del lienzo 512x512. */
const framing = { mode: "cover", zoom: 1, dx: 0, dy: 0 };
const FRAME_MAX_ZOOM = 5;
const framePointers = new Map();
let frameGesture = null;

/** Rectángulo (en espacio 512) del video ya encuadrado: es lo que se dibuja y lo que sale. */
function framedRect() {
  const vw = video.videoWidth || 512;
  const vh = video.videoHeight || 512;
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
  video.style.left = `${left + rect.x * k}px`;
  video.style.top = `${top + rect.y * k}px`;
  video.style.width = `${rect.w * k}px`;
  video.style.height = `${rect.h * k}px`;
  document.querySelectorAll("[data-frame-mode]").forEach((button) =>
    button.classList.toggle("active", button.dataset.frameMode === framing.mode));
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
function drawCanvas() {
  ctx.clearRect(0, 0, 512, 512);
  ctx.fillStyle = "#071024";
  ctx.fillRect(0, 0, 512, 512);
  if (video.readyState >= 2 && video.videoWidth && video.videoHeight) {
    const rect = framedRect();
    ctx.drawImage(video, rect.x, rect.y, rect.w, rect.h);
  }
  const caption = $("caption").value.trim();
  if (caption) {
    ctx.font = "800 34px system-ui, sans-serif";
    ctx.textAlign = "center"; ctx.textBaseline = "middle"; ctx.lineJoin = "round";
    ctx.lineWidth = 7; ctx.strokeStyle = "rgba(0,0,0,.88)"; ctx.fillStyle = "#fff";
    ctx.strokeText(caption, 256, 452, 460); ctx.fillText(caption, 256, 452, 460);
  }
  requestAnimationFrame(drawCanvas);
}
drawCanvas();
video.addEventListener("timeupdate", updateTimeline);
video.addEventListener("seeked", updateTimeline);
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

visualInput.addEventListener("change", () => {
  const file = visualInput.files?.[0];
  if (!file) return;
  if (file.size > 80 * 1024 * 1024) {
    visualInput.value = "";
    showStatus("Este video supera 80 MB. Usa un clip más pequeño para evitar que el teléfono se quede sin memoria.", true);
    return;
  }
  visualFile = file;
  if (visualUrl) URL.revokeObjectURL(visualUrl);
  visualUrl = URL.createObjectURL(file);
  video.src = visualUrl;
  video.load();
  video.onloadedmetadata = () => {
    videoDuration = video.duration;
    if (!Number.isFinite(videoDuration) || videoDuration < 1) {
      showStatus("El clip debe durar al menos 1 segundo.", true);
      return;
    }
    $("visualName").textContent = file.name;
    // Nuevo vídeo: encuadre por defecto (Rellenar, sin zoom, centrado).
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
    durationRange.max = String(Math.min(10, Math.floor(videoDuration * 10) / 10));
    if (clipDuration() > Number(durationRange.max)) durationRange.value = durationRange.max;
    startRange.value = "0";
    updateTimeline();
    drawFilmstrip(visualUrl, videoDuration);
    showStatus("Video listo. Busca el instante y prueba el fragmento.");
  };
  video.onerror = () => showStatus("El navegador del teléfono no pudo abrir este video. Prueba MP4 H.264.", true);
});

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
$("audioMode").addEventListener("change", () => {
  $("audioUpload").hidden = $("audioMode").value !== "file";
});
audioInput.addEventListener("change", async () => {
  audioFile = audioInput.files?.[0] || null;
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
});
$("audioStart").addEventListener("input", () => { $("audioStartLabel").textContent = Number($("audioStart").value).toFixed(1); });

$("previewBtn").addEventListener("click", async () => {
  if (!visualFile || working) return;
  if (previewTimer) { clearTimeout(previewTimer); previewTimer = null; video.pause(); mobilePreviewAudio?.pause(); if (mobilePreviewAudioUrl) URL.revokeObjectURL(mobilePreviewAudioUrl); mobilePreviewAudio = null; mobilePreviewAudioUrl = null; $("previewBtn").textContent = "▶ Probar fragmento"; return; }
  try {
    video.currentTime = startAt();
    if ($("audioMode").value === "video") video.muted = false;
    else {
      if (!audioFile) { showStatus("Elige el archivo de audio primero.", true); return; }
      video.muted = true;
      mobilePreviewAudioUrl = URL.createObjectURL(audioFile);
      mobilePreviewAudio = new Audio(mobilePreviewAudioUrl);
      mobilePreviewAudio.currentTime = Number($("audioStart").value) || 0;
      await Promise.all([video.play(), mobilePreviewAudio.play()]);
      previewTimer = setTimeout(() => { video.pause(); mobilePreviewAudio?.pause(); if (mobilePreviewAudioUrl) URL.revokeObjectURL(mobilePreviewAudioUrl); mobilePreviewAudio = null; mobilePreviewAudioUrl = null; previewTimer = null; $("previewBtn").textContent = "▶ Probar fragmento"; }, clipDuration() * 1000);
      $("previewBtn").textContent = "■ Detener prueba";
      return;
    }
    await video.play();
    previewTimer = setTimeout(() => { video.pause(); video.muted = true; previewTimer = null; $("previewBtn").textContent = "▶ Probar fragmento"; }, clipDuration() * 1000);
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
  video.pause();
  await seekVideo(startAt());
  video.muted = true;
  const stream = canvas.captureStream(24);
  const recorder = new MediaRecorder(stream, { mimeType: mime, videoBitsPerSecond: 850000 });
  const chunks = [];
  recorder.ondataavailable = (event) => { if (event.data.size) chunks.push(event.data); };
  const stopped = new Promise((resolve, reject) => { recorder.onstop = resolve; recorder.onerror = () => reject(new Error("Falló la captura del fragmento.")); });
  try {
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
    if (recorder.state !== "inactive") { recorder.stop(); try { await stopped; } catch {} }
    video.pause(); video.muted = true; stream.getTracks().forEach((track) => track.stop());
  }
}

async function getEngine() {
  if (ffmpeg?.loaded) return ffmpeg;
  ffmpeg = new FFmpeg();
  ffmpeg.on("progress", ({ progress }) => { if (Number.isFinite(progress)) $("progress").value = Math.max(0, Math.min(1, progress)); });
  const base = new URL("./vendor/ffmpeg/", location.href).href;
  await ffmpeg.load({ coreURL: `${base}ffmpeg-core.js`, wasmURL: `${base}ffmpeg-core.wasm` });
  return ffmpeg;
}
function extension(file, fallback) { return (file.name.split(".").pop() || fallback).toLowerCase().replace(/[^a-z0-9]/g, "").slice(0, 8) || fallback; }
async function writeLocal(engine, name, file) { await engine.writeFile(name, new Uint8Array(await file.arrayBuffer())); }
function download(name, blob, link) { const url = URL.createObjectURL(blob); link.href = url; link.download = name; return url; }
function blobBase64(blob) {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onerror = () => reject(new Error("No se pudieron preparar los archivos para compartir."));
    reader.onload = () => resolve(String(reader.result).split(",")[1] || "");
    reader.readAsDataURL(blob);
  });
}

$("createBtn").addEventListener("click", async () => {
  if (!visualFile || working) return;
  const external = $("audioMode").value === "file";
  if (external && !audioFile) { showStatus("Elige un archivo de audio para continuar.", true); return; }
  working = true;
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
  $("progress").hidden = false; $("progress").value = 0; $("result").hidden = true;
  const temporary = [];
  try {
    const audioStart = external ? Number($("audioStart").value) || 0 : 0;
    const seconds = Math.min(clipDuration(), videoDuration - startAt(), external ? audioDuration - audioStart : videoDuration);
    if (seconds < 0.5) throw new Error("El fragmento seleccionado no tiene suficiente video o audio.");
    showStatus("Preparando el video en el teléfono…");
    const capture = await captureClip(seconds);
    const engine = await getEngine();
    await engine.writeFile("mobile-visual.webm", new Uint8Array(await capture.blob.arrayBuffer()));
    temporary.push("mobile-visual.webm");
    const soundFile = external ? audioFile : visualFile;
    const soundName = `mobile-sound.${extension(soundFile, "dat")}`;
    await writeLocal(engine, soundName, soundFile);
    temporary.push(soundName);
    const alignedStart = external ? audioStart : capture.actualStart;
    const audioArgs = ["-hide_banner", "-loglevel", "error"];
    if (alignedStart > 0) audioArgs.push("-ss", String(alignedStart));
    audioArgs.push("-i", soundName, "-t", String(seconds), "-vn", "-ac", "1", "-ar", "48000", "-c:a", "libopus", "-b:a", "48k", "-f", "ogg", "mobile-sound.ogg");
    showStatus("Preparando el audio Ogg/Opus…");
    if (await engine.exec(audioArgs, 120000) !== 0) throw new Error("No se pudo extraer el audio. Prueba con un MP4 H.264 o una pista MP3/M4A.");
    temporary.push("mobile-sound.ogg");
    let webp = null;
    for (const fps of [15, 12, 10, 8]) {
      for (const quality of [60, 45, 30, 20]) {
        showStatus(`Creando WebP animado (${fps} cuadros/s)…`);
        const result = await engine.exec(["-hide_banner", "-loglevel", "error", "-i", "mobile-visual.webm", "-t", String(seconds), "-vf", `fps=${fps},scale=512:512:force_original_aspect_ratio=decrease,pad=512:512:(ow-iw)/2:(oh-ih)/2,setsar=1`, "-an", "-c:v", "libwebp_anim", "-lossless", "0", "-quality", String(quality), "-compression_level", "4", "-loop", "0", "mobile-sticker.webp"], 120000);
        if (result !== 0) throw new Error("No se pudo codificar la animación en este teléfono.");
        const bytes = new Uint8Array(await engine.readFile("mobile-sticker.webp"));
        if (bytes.length <= 1_000_000) { webp = bytes; break; }
      }
      if (webp) break;
    }
    if (!webp) throw new Error("El WebP supera 1 MB. Prueba con un fragmento más corto o un video menos detallado.");
    const ogg = new Uint8Array(await engine.readFile("mobile-sound.ogg"));
    const webpBlob = new Blob([webp], { type: "image/webp" });
    const oggBlob = new Blob([ogg], { type: "audio/ogg; codecs=opus" });
    if (outputWebpUrl) URL.revokeObjectURL(outputWebpUrl);
    if (outputOggUrl) URL.revokeObjectURL(outputOggUrl);
    outputWebpUrl = URL.createObjectURL(webpBlob); outputOggUrl = URL.createObjectURL(oggBlob);
    $("webpPreview").src = outputWebpUrl; $("audioPreview").src = outputOggUrl;
    $("webpDownload").href = outputWebpUrl; $("oggDownload").href = outputOggUrl;
    outputSeconds = seconds;
    $("result").hidden = false;
    showStatus(`Listo. WebP ${(webpBlob.size / 1024).toFixed(0)} KB · Ogg/Opus ${(oggBlob.size / 1024).toFixed(0)} KB · encuadre ${encuadre.modo} ×${encuadre.zoom}.`);
    try { await engine.deleteFile("mobile-sticker.webp"); } catch {}
  } catch (error) {
    console.error("Audistickers mobile:", error);
    showStatus(error?.message || "No se pudo crear el sticker en este teléfono.", true);
  } finally {
    try { if (ffmpeg?.loaded) for (const file of temporary) { try { await ffmpeg.deleteFile(file); } catch {} } } catch {}
    $("progress").hidden = true;
    working = false;
    frameStage.style.pointerEvents = "";
    $("createBtn").disabled = !visualFile; $("previewBtn").disabled = !visualFile; visualInput.disabled = false; audioInput.disabled = false; durationRange.disabled = false; startRange.disabled = false;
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
  if (!outputWebpUrl || !outputOggUrl) return;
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
    status.dataset.error = "true";
    status.textContent = error.message || "No se pudo preparar el envío a WhatsApp.";
  } finally {
    button.disabled = false;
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

$("whatsappBtn")?.addEventListener("click", () => {
  if (window.AndroidBridge?.openWhatsApp) {
    try { AndroidBridge.openWhatsApp(); }
    catch (error) { showStatus(error.message || "No se pudo abrir WhatsApp Web.", true); }
    return;
  }
  showStatus("WhatsApp Web solo está disponible en el APK de Android.", true);
});

window.addEventListener("beforeunload", () => {
  if (visualUrl) URL.revokeObjectURL(visualUrl);
  if (outputWebpUrl) URL.revokeObjectURL(outputWebpUrl);
  if (outputOggUrl) URL.revokeObjectURL(outputOggUrl);
  if (ffmpeg?.loaded) ffmpeg.terminate();
});
