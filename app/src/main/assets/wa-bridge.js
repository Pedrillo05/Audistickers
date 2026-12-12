/* Copiado de wa-audio-sticker-extension-v2/background.js (funciones MAIN, sin chrome.*). */
(function () {
"use strict";
/** Resumen EXIF (metadatos del paquete) del WebP que se envía. */
function jsonExifDetail(input) {
  try {
    const bytes = input instanceof Uint8Array ? input : new Uint8Array(input);
    const fourcc = (o) => String.fromCharCode(bytes[o], bytes[o + 1], bytes[o + 2], bytes[o + 3]);
    const u32 = (a, o) => ((a[o] | (a[o + 1] << 8) | (a[o + 2] << 16) | (a[o + 3] << 24)) >>> 0);
    if (bytes.length < 12 || fourcc(0) !== "RIFF" || fourcc(8) !== "WEBP") return "no es un WebP (RIFF/WEBP)";
    let flags = null;
    let exif = null;
    let offset = 12;
    while (offset + 8 <= bytes.length) {
      const id = fourcc(offset);
      const size = u32(bytes, offset + 4);
      const start = offset + 8;
      const end = start + size;
      if (end > bytes.length) break;
      if (id === "VP8X" && size >= 1) flags = bytes[start];
      if (id === "EXIF") { exif = bytes.subarray(start, end); break; }
      offset = end + (size & 1);
    }
    const flagOn = flags !== null && (flags & 0x08) !== 0;
    if (!exif) return `sin chunk EXIF (${flags === null ? "sin VP8X" : flagOn ? "bit EXIF activo sin chunk" : "bit EXIF inactivo"})`;
    if (exif.length < 26 || exif[0] !== 0x49 || exif[1] !== 0x49 || exif[2] !== 0x2a || exif[3] !== 0) return "chunk EXIF presente pero cabecera TIFF inválida";
    const ifd = u32(exif, 4);
    const entry = ifd + 2;
    if (entry + 12 > exif.length) return "chunk EXIF presente pero entrada ilegible";
    const count = u32(exif, entry + 4);
    const valueOffset = u32(exif, entry + 8);
    if (valueOffset + count > exif.length) return "chunk EXIF presente pero valor fuera de rango";
    const json = JSON.parse(new TextDecoder("utf-8").decode(exif.subarray(valueOffset, valueOffset + count)));
    const name = String(json["sticker-pack-name"] || "");
    const publisher = String(json["sticker-pack-publisher"] || "");
    const id = String(json["sticker-pack-id"] || "");
    return `EXIF presente${flagOn ? " · bit activo" : " · bit inactivo"} · paquete «${name}» · autor «${publisher}»${id ? ` · id ${id.slice(0, 8)}…` : ""}`;
  } catch (error) {
    return `EXIF ilegible: ${error?.message || String(error)}`;
  }
}

// Lee el estado de la función sonora y del chat activo.
function getActiveChatInfo() {
  const find = (name) => {
    if (typeof window.importNamespace === "function") { try { const m = window.importNamespace(name); if (m) return m; } catch {} }
    if (typeof window.require === "function") { try { const m = window.require(name); if (m) return m; } catch {} }
    return null;
  };
  const gate = find("WAWebSoundStickerGating");
  const gateFound = Boolean(gate && typeof gate.isSoundStickerCreationEnabled === "function");
  let enabled = false;
  if (gateFound) { try { enabled = gate.isSoundStickerCreationEnabled() === true; } catch {} }
  const base = {
    gateFound,
    enabled,
    reason: !gateFound ? "module_missing" : enabled ? "on" : "flag_off",
    overrideActive: Boolean(window.__ssFlagOverride),
  };

  const collection = find("WAWebChatCollection")?.ChatCollection;
  const chat = (typeof collection?.getActive === "function" && collection.getActive()) || collection?.find?.((item) => item.active) || null;
  if (!chat) return { ok: false, message: "Abre primero el chat o canal de destino en WhatsApp Web.", ...base };
  const id = chat.id;
  const candidates = [];
  if (typeof id === "string") candidates.push(id);
  if (typeof id?._serialized === "string") candidates.push(id._serialized);
  try { if (typeof id?.toJid === "function") candidates.push(id.toJid()); } catch {}
  if (typeof id?.user === "string" && typeof id?.server === "string") candidates.push(`${id.user}@${id.server}`);
  try { if (id != null && typeof id.toString === "function") candidates.push(id.toString()); } catch {}
  const token = candidates.find((value) => typeof value === "string" && value.trim() && value !== "[object Object]") || "";
  if (!token) return { ok: false, message: "WhatsApp Web no expuso una identidad estable del destino; por seguridad no se habilitó el envío.", ...base };
  const label = String(chat.formattedTitle || chat.name || chat.contact?.pushname || "chat abierto").slice(0, 100);
  return { ok: true, label, token, ...base };
}

// Informe de qué piezas internas de WhatsApp Web existen en esta versión.
function diagnoseWhatsApp() {
  const find = (name) => {
    if (typeof window.importNamespace === "function") { try { const m = window.importNamespace(name); if (m) return m; } catch {} }
    if (typeof window.require === "function") { try { const m = window.require(name); if (m) return m; } catch {} }
    return null;
  };
  const lines = [];
  const loader = typeof window.require === "function" || typeof window.importNamespace === "function";
  lines.push(`Cargador de módulos: ${loader ? "sí" : "NO (WhatsApp Web cambió su cargador)"}`);
  try { if (window.Debug?.VERSION) lines.push(`Versión de WhatsApp Web: ${window.Debug.VERSION}`); } catch {}

  let openChat = null;
  try {
    const coll = find("WAWebChatCollection")?.ChatCollection;
    openChat = (typeof coll?.getActive === "function" && coll.getActive()) || coll?.find?.((item) => item.active) || null;
  } catch {}
  lines.push(`Chat abierto: ${openChat ? String(openChat.formattedTitle || openChat.name || "sí").slice(0, 60) : "ninguno"}`);

  lines.push("", "Módulos necesarios:");
  const needed = [
    "WAWebChatCollection", "WAWebMmsMediaTypes", "WAWebUploadManagerMainThread", "WAWebUploadManager",
    "WAWebCreateMediaUploadMetrics", "WAWebMediaOpaqueData", "WAWebMediaPrep", "WAWebSendMsgResultAction",
    "WAWebSoundStickerUtils", "WAWebSoundStickerGating", "WAWebABProps",
  ];
  const optional = [
    "WAWebMediaGetUploadOriginForChat", "WAWebUserPrefsMeUser", "WAWebFindChatAction", "WAWebAck",
    "WAWebModalManager", "WAWebMsgCollection", "WAWebStateUtils", "react",
  ];
  for (const name of needed) lines.push(`${find(name) ? "✓" : "✗"} ${name}`);
  lines.push("", "Módulos opcionales (modo «Mi chat» + Reenviar):");
  for (const name of optional) lines.push(`${find(name) ? "✓" : "✗"} ${name}`);
  lines.push(`${find("WAWebForwardMessageFlowLoadable") ? "✓ cargado" : typeof window.requireLazy === "function" ? "• Reenviar: se carga al usarlo" : "✗ Reenviar: no disponible"}`);

  lines.push("", "Estado de la función de stickers sonoros:");
  const gate = find("WAWebSoundStickerGating");
  if (!gate) lines.push("✗ No existe WAWebSoundStickerGating: esta versión de WhatsApp Web no lo tiene o lo renombró.");
  else {
    for (const fn of ["isSoundStickerCreationEnabled", "isSoundStickerConsumptionEnabled", "isSoundStickerPlaybackEnabled"]) {
      if (typeof gate[fn] !== "function") { lines.push(`• ${fn}: no existe`); continue; }
      let value = "error";
      try { value = String(gate[fn]()); } catch {}
      lines.push(`• ${fn}() → ${value}`);
    }
  }
  const ab = find("WAWebABProps");
  if (ab && typeof ab.getABPropConfigValue === "function") {
    for (const flag of ["sound_stickers_creation_enabled", "sound_stickers_consumption_enabled", "sound_stickers_audio_playing_enabled"]) {
      let value = "error";
      try { value = String(ab.getABPropConfigValue(flag)); } catch {}
      lines.push(`• flag ${flag} → ${value}`);
    }
  }
  lines.push(`Modo experimental en esta pestaña: ${window.__ssFlagOverride ? "ACTIVO (" + window.__ssFlagOverride.join(", ") + ")" : "inactivo"}`);

  if (window.__ssLastError) lines.push("", `Último fallo (${window.__ssLastError.at}): ${window.__ssLastError.message}`);
  return { ok: true, text: lines.join("\n") };
}

// Sube el audio y envía el sticker sonoro. Devuelve siempre un objeto {ok, message}.
async function sendSoundStickerInWhatsAppInner(payload) {
  let stage = "preparación";
  const setStage = (value) => {
    stage = value;
    try { window.__audistickersSendStage = value; } catch {}
    return value;
  };
  try { window.__audistickersSendStage = "preparación"; } catch {}
  try {
    const find = (name) => {
      if (typeof window.importNamespace === "function") { try { const m = window.importNamespace(name); if (m) return m; } catch {} }
      if (typeof window.require === "function") { try { const m = window.require(name); if (m) return m; } catch {} }
      return null;
    };
    const get = (name) => {
      const m = find(name);
      if (!m) throw new Error(`WhatsApp Web no expone el módulo «${name}» en esta versión.`);
      return m;
    };
    const main = (name) => { const m = get(name); return m.default !== undefined ? m.default : m; };
    const fromBase64 = (value) => {
      const raw = atob(value);
      const bytes = new Uint8Array(raw.length);
      for (let i = 0; i < raw.length; i++) bytes[i] = raw.charCodeAt(i);
      return bytes;
    };
    const toBase64 = (value) => {
      if (value == null || typeof value === "string") return value;
      const bytes = value instanceof Uint8Array ? value : new Uint8Array(value.buffer || value);
      let raw = "";
      for (let i = 0; i < bytes.length; i += 8192) raw += String.fromCharCode(...bytes.subarray(i, i + 8192));
      return btoa(raw);
    };
    const sha256 = async (bytes) => toBase64(new Uint8Array(await crypto.subtle.digest("SHA-256", bytes)));
    const chatToken = (chat) => {
      const id = chat?.id;
      const list = [];
      if (typeof id === "string") list.push(id);
      if (typeof id?._serialized === "string") list.push(id._serialized);
      try { if (typeof id?.toJid === "function") list.push(id.toJid()); } catch {}
      if (typeof id?.user === "string" && typeof id?.server === "string") list.push(`${id.user}@${id.server}`);
      try { if (id != null && typeof id.toString === "function") list.push(id.toString()); } catch {}
      return list.find((v) => typeof v === "string" && v.trim() && v !== "[object Object]") || "";
    };
    const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
    const inspectAudioStickerMessage = (msg) => {
      if (!msg) return { registered: false, detail: "WhatsApp no devolvió el mensaje enviado." };
      let model = msg;
      try {
        const collection = find("WAWebMsgCollection")?.MsgCollection;
        if (collection && typeof collection.get === "function") model = collection.get(msg.id) || msg;
      } catch {}
      const keys = ["stickerAudio", "soundSticker", "isSoundSticker", "audio", "audioMessage"];
      const found = [];
      const scan = (obj) => {
        if (!obj) return;
        for (const key of keys) {
          try { if (obj[key]) found.push(key); } catch {}
        }
      };
      scan(model);
      scan(model.mediaData);
      scan(model._data);
      scan(model.content);
      return {
        registered: found.length > 0,
        detail: found.length
          ? `Propiedades detectadas: ${found.join(", ")}.`
          : "No se encontró una propiedad de audio en el mensaje devuelto.",
      };
    };

    // Modo experimental, opt-in: hace que, solo en esta pestaña, la función sonora figure como activa.
    const forceFlags = () => {
      if (window.__ssFlagOverride) return;
      const applied = [];
      const flags = ["sound_stickers_creation_enabled", "sound_stickers_consumption_enabled", "sound_stickers_audio_playing_enabled"];
      const ab = find("WAWebABProps");
      if (ab && typeof ab.getABPropConfigValue === "function") {
        const original = ab.getABPropConfigValue;
        try { ab.getABPropConfigValue = function (key) { return flags.includes(key) ? true : original.apply(this, arguments); }; applied.push("ABProps"); } catch {}
      }
      const gate = find("WAWebSoundStickerGating");
      if (gate) {
        for (const fn of ["isSoundStickerCreationEnabled", "isSoundStickerConsumptionEnabled", "isSoundStickerPlaybackEnabled"]) {
          if (typeof gate[fn] !== "function") continue;
          try { gate[fn] = () => true; applied.push(fn); } catch {}
        }
      }
      if (!applied.length) throw new Error("No se pudo aplicar el modo experimental: los módulos de WhatsApp Web son de solo lectura.");
      window.__ssFlagOverride = applied;
    };

    if (!payload || typeof payload.webpBase64 !== "string" || typeof payload.oggBase64 !== "string") {
      throw new Error("Faltan los archivos WebP y Ogg del sticker.");
    }
    const mode = payload.mode === "self" ? "self" : "open";
    const openForward = payload.openForward !== false;
    let audioMetadataAccepted = null;

    setStage("función sonora");
    if (payload.unlockFlags === true) forceFlags();
    const gate = find("WAWebSoundStickerGating");
    const gateOn = Boolean(gate && typeof gate.isSoundStickerCreationEnabled === "function" && gate.isSoundStickerCreationEnabled() === true);
    if (!gateOn) {
      throw new Error(gate
        ? "WhatsApp Web aún no tiene habilitados los stickers con sonido para esta cuenta."
        : "Esta versión de WhatsApp Web no incluye el módulo de stickers con sonido.");
    }

    setStage("buscar chat");
    const chats = get("WAWebChatCollection").ChatCollection;
    let chat = null;
    if (mode === "self") {
      const me = get("WAWebUserPrefsMeUser");
      let wid = null;
      for (const fn of ["getMaybeMePnUser", "getMeUserOrThrow", "getMaybeMeLidUser", "getMaybeMeUser"]) {
        try {
          const w = typeof me[fn] === "function" ? me[fn]() : null;
          if (!w) continue;
          wid = wid || w;
          chat = chats.get(w) || chats.get(String(w._serialized || w)) || null;
          if (chat) break;
        } catch {}
      }
      if (!chat && wid) {
        const found = await get("WAWebFindChatAction").findOrCreateLatestChat(wid, "forwardSelectedModals");
        chat = found?.chat || found || null;
      }
      if (!chat) throw new Error("No pude encontrar tu chat «Tú» (mensajes para ti).");
    } else {
      chat = (typeof chats.getActive === "function" && chats.getActive()) || chats.find?.((item) => item.active) || null;
      if (!chat) throw new Error("Abre primero en WhatsApp Web el chat o canal de destino.");
      const activeToken = chatToken(chat);
      if (!payload.expectedChatToken || !activeToken || activeToken !== payload.expectedChatToken) {
        throw new Error("El destino activo cambió desde la comprobación. No se envió nada; vuelve a comprobar el chat.");
      }
    }

    setStage("subir audio");
    const webpBytes = fromBase64(payload.webpBase64);
    const oggBytes = fromBase64(payload.oggBase64);
    const webp = new Blob([webpBytes], { type: "image/webp" });
    const ogg = new Blob([oggBytes], { type: "audio/ogg; codecs=opus" });
    const mediaTypes = get("WAWebMmsMediaTypes").MEDIA_TYPES;
    let uploadOrigin = 1;
    try { uploadOrigin = main("WAWebMediaGetUploadOriginForChat")(chat); } catch {}
    const uploadRequest = {
      blob: ogg,
      type: mediaTypes.AUDIO,
      signal: new AbortController().signal,
      uploadQpl: new Proxy({}, { get: () => () => undefined }),
      uploadOrigin,
      fileOrigin: undefined,
      userUploadAttemptCount: 0,
      forwardedFromWeb: false,
      isViewOnce: false,
      isHdPhoto: false,
    };
    let uploaded;
    try {
      uploaded = await main("WAWebUploadManagerMainThread").encryptAndUpload(uploadRequest, main("WAWebCreateMediaUploadMetrics")(uploadRequest));
    } catch {
      uploaded = await main("WAWebUploadManager").encryptAndUpload(uploadRequest);
    }
    if (!uploaded?.directPath) throw new Error("WhatsApp no devolvió una ruta válida para el audio.");

    setStage("metadatos del audio");
    const soundAudio = {
      deprecatedMms3Url: uploaded.url || undefined,
      directPath: uploaded.directPath,
      mediaKey: toBase64(uploaded.mediaKey),
      mediaKeyTimestamp: uploaded.mediaKeyTimestamp,
      filehash: await sha256(oggBytes),
      encFilehash: toBase64(uploaded.encFilehash),
      size: oggBytes.length,
      mimetype: "audio/ogg; codecs=opus",
      duration: Math.max(1, Math.round(Number(payload.seconds) || 1)),
    };
    const soundUtils = find("WAWebSoundStickerUtils");
    if (typeof soundUtils?.isCompleteStickerAudio === "function") {
      const accepted = soundUtils.isCompleteStickerAudio(soundAudio);
      audioMetadataAccepted = accepted !== false;
      if (accepted === false) throw new Error("WhatsApp rechazó los metadatos del audio subido.");
    }

    setStage("enviar sticker");
    const opaque = await main("WAWebMediaOpaqueData").createFromData(webp, "image/webp");
    const MediaPrep = main("WAWebMediaPrep");
    const prep = new MediaPrep("sticker", Promise.resolve({
      type: "sticker",
      mediaBlob: opaque,
      mimetype: "image/webp",
      size: webp.size,
      fullWidth: 512,
      fullHeight: 512,
      isAnimated: true,
      emojis: ["🔊"],
    }));
    const result = await prep.sendToChat({ chat, options: { stickerAudio: soundAudio } });
    const okCode = get("WAWebSendMsgResultAction").SendMsgResult.OK;
    if (!result || result.messageSendResult !== okCode) {
      throw new Error(`WhatsApp no confirmó el envío del sticker (${result?.messageSendResult ?? "sin respuesta"}).`);
    }
    const label = String(chat.formattedTitle || chat.name || chat.contact?.pushname || "chat abierto");
    const audioInfo = inspectAudioStickerMessage(result.msg);
    const baseResult = {
      audioMetadataAccepted,
      audioRegistered: audioInfo.registered,
      audioDetail: audioInfo.detail,
      exifDetail: jsonExifDetail(webpBytes),
    };
    if (mode !== "self") {
      return { ...baseResult, ok: true, message: `Sticker sonoro enviado al destino abierto (${label}).` };
    }

    // Modo «Mi chat»: esperar a que salga y abrir el diálogo de Reenviar.
    setStage("esperar confirmación");
    const msg = result.msg;
    if (!msg) return { ...baseResult, ok: true, message: "Sticker guardado en tu chat «Tú». Reenvíalo desde WhatsApp." };
    try {
      const sentAck = get("WAWebAck").ACK.SENT;
      const start = Date.now();
      while (Date.now() - start < 10000 && !(msg.ack >= sentAck)) {
        if (msg.ack < 0) throw new Error("El mensaje quedó con error en tu chat.");
        await wait(300);
      }
    } catch (error) {
      if (/quedó con error/.test(error?.message || "")) throw error;
    }

    if (!openForward) return { ...baseResult, ok: true, message: "Sticker guardado en tu chat «Tú». Reenvíalo desde WhatsApp." };

    setStage("abrir Reenviar");
    try {
      const React = get("react");
      const modals = get("WAWebModalManager");
      let flow = find("WAWebForwardMessageFlowLoadable");
      if (!flow && typeof window.requireLazy === "function") {
        await new Promise((resolve, reject) => {
          const timer = setTimeout(() => reject(new Error("Tiempo agotado cargando el diálogo de Reenviar.")), 15000);
          window.requireLazy(["WAWebForwardMessageFlowLoadable"], () => { clearTimeout(timer); resolve(); });
        });
        flow = get("WAWebForwardMessageFlowLoadable");
      }
      if (!flow?.ForwardMessageFlowLoadable) throw new Error("El diálogo de Reenviar no está disponible.");
      let model = msg;
      try { model = get("WAWebMsgCollection").MsgCollection.get(msg.id) || msg; } catch {}
      const unproxy = find("WAWebStateUtils")?.unproxy;
      const close = modals.closeModalManager || (() => modals.ModalManager.close());
      modals.ModalManager.open(
        React.createElement(flow.ForwardMessageFlowLoadable, { msgs: [typeof unproxy === "function" ? unproxy(model) : model], onClose: close }),
        { transition: "modal-flow" },
      );
      return { ...baseResult, ok: true, message: "Sticker sonoro guardado en tu chat «Tú». Elige en WhatsApp Web a quién reenviarlo." };
    } catch (error) {
      return { ...baseResult, ok: true, message: `Sticker guardado en tu chat «Tú», pero no pude abrir Reenviar (${error?.message || "error"}). Ábrelo y reenvíalo manualmente.` };
    }
  } catch (error) {
    const message = `[${stage}] ${error?.message || "Error desconocido."}`;
    try { window.__ssLastError = { message, at: new Date().toISOString() }; } catch {}
    return { ok: false, message };
  }
}

// Envoltura con tiempo límite: la promesa SIEMPRE se resuelve, para que el lado
// nativo (que solo observa window.__audistickersLastResult) nunca se quede esperando.
async function sendSoundStickerInWhatsApp(payload) {
  let timer = null;
  const timeout = new Promise((resolve) => {
    timer = setTimeout(() => resolve({
      ok: false,
      message: "[enviar sticker] WhatsApp Web no respondió en 40 s. "
        + "El envío puede haberse completado; revisa tu chat «Tú» antes de reintentar.",
    }), 40000);
  });
  try {
    return await Promise.race([sendSoundStickerInWhatsAppInner(payload), timeout]);
  } finally {
    clearTimeout(timer);
  }
}

window.__audistickersWaBridge = {
  getActiveChatInfo: getActiveChatInfo,
  diagnoseWhatsApp: diagnoseWhatsApp,
  sendSoundStickerInWhatsApp: sendSoundStickerInWhatsApp
};
})();
