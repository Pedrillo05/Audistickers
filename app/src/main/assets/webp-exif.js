/**
 * Metadatos EXIF para WebP (contenedor RIFF/WEBP).
 *
 * Formato: se activa el bit EXIF (0x08) de los flags de VP8X y se añade al final
 * del contenedor un chunk «EXIF» cuyo payload es una cabecera TIFF little-endian
 * con una única entrada de tag 0x5741 («WA»), tipo 7 (UNDEFINED), terminador
 * next-IFD (00 00 00 00) y el JSON UTF-8 del paquete de stickers:
 *
 *   49 49 2A 00 | 08 00 00 00 | 01 00 | 41 57 | 07 00 | [len JSON, 4 LE] | 1A 00 00 00 | 00 00 00 00 | JSON
 *   \_ II  *_  / \_ offset IFD / \_ 1 entrada / \_ tag WA / \_ tipo 7 / \_ longitud / \_ offset 26 / \_ next IFD 0 /
 *
 * El offset 26 es 8 (cabecera TIFF) + 2 (contador) + 12 (entrada) + 4 (next IFD).
 */

const encoder = new TextEncoder();
const decoder = new TextDecoder("utf-8");

function u32le(bytes, offset) {
  return (
    (bytes[offset] |
      (bytes[offset + 1] << 8) |
      (bytes[offset + 2] << 16) |
      (bytes[offset + 3] << 24)) >>>
    0
  );
}

function setU32le(bytes, offset, value) {
  bytes[offset] = value & 0xff;
  bytes[offset + 1] = (value >>> 8) & 0xff;
  bytes[offset + 2] = (value >>> 16) & 0xff;
  bytes[offset + 3] = (value >>> 24) & 0xff;
}

function fourcc(bytes, offset) {
  if (offset + 4 > bytes.length) return "";
  return String.fromCharCode(bytes[offset], bytes[offset + 1], bytes[offset + 2], bytes[offset + 3]);
}

/** Recorre los chunks del contenedor RIFF/WEBP respetando el relleno a tamaño par. */
function* riffChunks(bytes) {
  let offset = 12;
  while (offset + 8 <= bytes.length) {
    const id = fourcc(bytes, offset);
    const size = u32le(bytes, offset + 4);
    const dataStart = offset + 8;
    const dataEnd = dataStart + size;
    if (dataEnd > bytes.length) return; // contenedor truncado
    yield { id, size, offset, dataStart, dataEnd };
    offset = dataEnd + (size & 1);
  }
}

function isWebp(bytes) {
  return bytes.length >= 12 && fourcc(bytes, 0) === "RIFF" && fourcc(bytes, 8) === "WEBP";
}

/** Dimensiones del lienzo buscando VP8X, y si no, en el primer frame VP8/VP8L. */
function canvasSize(bytes) {
  for (const chunk of riffChunks(bytes)) {
    if (chunk.id === "VP8X" && chunk.size >= 10) {
      const w = 1 + (bytes[chunk.dataStart + 4] | (bytes[chunk.dataStart + 5] << 8) | (bytes[chunk.dataStart + 6] << 16));
      const h = 1 + (bytes[chunk.dataStart + 7] | (bytes[chunk.dataStart + 8] << 8) | (bytes[chunk.dataStart + 9] << 16));
      return { width: w, height: h };
    }
    if (chunk.id === "VP8 " && chunk.size >= 10) {
      const p = chunk.dataStart;
      if (bytes[p + 3] === 0x9d && bytes[p + 4] === 0x01 && bytes[p + 5] === 0x2a) {
        return {
          width: (bytes[p + 6] | (bytes[p + 7] << 8)) & 0x3fff,
          height: (bytes[p + 8] | (bytes[p + 9] << 8)) & 0x3fff,
        };
      }
    }
    if (chunk.id === "VP8L" && chunk.size >= 5) {
      const p = chunk.dataStart;
      if (bytes[p] === 0x2f) {
        const b1 = bytes[p + 1];
        const b2 = bytes[p + 2];
        const b3 = bytes[p + 3];
        const b4 = bytes[p + 4];
        return {
          width: 1 + ((b1 | ((b2 & 0x03) << 8)) & 0x3fff),
          height: 1 + (((b2 >> 2) & 0x0f) | (b3 << 4) | ((b4 & 0x0f) << 12)),
        };
      }
    }
  }
  return { width: 512, height: 512 };
}

/** Chunk VP8X de 18 bytes (8 de cabecera + 10 de payload) con el bit EXIF activo. */
function buildVp8x(width, height) {
  const raw = new Uint8Array(18);
  raw.set([0x56, 0x50, 0x38, 0x58], 0); // "VP8X"
  setU32le(raw, 4, 10);
  raw[8] = 0x08; // flags: bit EXIF
  const w = Math.max(0, Math.min(0xffffff, width - 1));
  const h = Math.max(0, Math.min(0xffffff, height - 1));
  raw[12] = w & 0xff;
  raw[13] = (w >>> 8) & 0xff;
  raw[14] = (w >>> 16) & 0xff;
  raw[15] = h & 0xff;
  raw[16] = (h >>> 8) & 0xff;
  raw[17] = (h >>> 16) & 0xff;
  return raw;
}

/** JSON del paquete + cabecera TIFF little-endian con la entrada 0x5741 («WA»). */
function buildExifPayload(pack) {
  const payloadObj = {
    "sticker-pack-id": String(pack.packId ?? ""),
    "sticker-pack-name": String(pack.packName ?? ""),
    "sticker-pack-publisher": String(pack.packAuthor ?? ""),
    "android-app-store-link": "",
    "ios-app-store-link": "",
    emojis: Array.isArray(pack.emojis) && pack.emojis.length ? pack.emojis : ["🔊"],
  };
  const accessibilityText = String(pack.accessibilityText ?? "").trim();
  if (accessibilityText) {
    payloadObj["accessibility-text"] = accessibilityText.slice(0, 255);
  }
  const json = JSON.stringify(payloadObj);
  const data = encoder.encode(json);
  const tiff = new Uint8Array(26 + data.length);
  tiff.set([0x49, 0x49, 0x2a, 0x00], 0); // II + 42 en little endian
  setU32le(tiff, 4, 8); // offset del primer IFD
  tiff[8] = 0x01;
  tiff[9] = 0x00; // una entrada
  tiff[10] = 0x41;
  tiff[11] = 0x57; // tag 0x5741 «WA»
  tiff[12] = 0x07;
  tiff[13] = 0x00; // tipo 7 (UNDEFINED)
  setU32le(tiff, 14, data.length); // longitud del JSON
  setU32le(tiff, 18, 26); // offset del valor (tras nextIFDOffset = 0)
  setU32le(tiff, 22, 0); // nextIFDOffset = 0
  tiff.set(data, 26);
  return { payload: tiff, json };
}

/**
 * Escribe (o reescribe) el chunk EXIF del WebP y activa su bit en VP8X.
 * Devuelve { bytes, applied, reason }.
 */
export function writeWebpExif(input, pack) {
  const bytes = input instanceof Uint8Array ? input : new Uint8Array(input);
  if (!isWebp(bytes)) return { bytes, applied: false, reason: "el archivo no es un WebP (RIFF/WEBP)" };

  const { payload } = buildExifPayload(pack);

  // Reconstruimos los chunks sin el EXIF anterior: la escritura es idempotente.
  const kept = [];
  let vp8xIndex = -1;
  for (const chunk of riffChunks(bytes)) {
    if (chunk.id === "EXIF") continue;
    const end = chunk.dataEnd + (chunk.size & 1);
    const raw = bytes.slice(chunk.offset, Math.min(end, bytes.length));
    kept.push({ id: chunk.id, raw });
    if (chunk.id === "VP8X") vp8xIndex = kept.length - 1;
  }
  if (!kept.length) return { bytes, applied: false, reason: "contenedor WebP sin chunks" };

  if (vp8xIndex < 0) {
    const size = canvasSize(bytes);
    kept.unshift({ id: "VP8X", raw: buildVp8x(size.width, size.height) });
    vp8xIndex = 0;
  }
  kept[vp8xIndex].raw[8] |= 0x08; // bit EXIF en los flags de VP8X

  const exifChunk = new Uint8Array(8 + payload.length + (payload.length & 1));
  exifChunk.set([0x45, 0x58, 0x49, 0x46], 0); // "EXIF"
  setU32le(exifChunk, 4, payload.length);
  exifChunk.set(payload, 8);

  let total = 12;
  for (const chunk of kept) total += chunk.raw.length;
  total += exifChunk.length;

  const out = new Uint8Array(total);
  out.set(bytes.subarray(0, 12), 0);
  setU32le(out, 4, total - 8); // tamaño total RIFF = longitud del archivo - 8
  let offset = 12;
  for (const chunk of kept) {
    out.set(chunk.raw, offset);
    offset += chunk.raw.length;
  }
  out.set(exifChunk, offset);
  return { bytes: out, applied: true, reason: "" };
}

/** Lee los metadatos del paquete desde el chunk EXIF. */
export function readWebpExif(input) {
  const bytes = input instanceof Uint8Array ? input : new Uint8Array(input);
  const base = { present: false, vp8xExifFlag: false, packId: "", packName: "", packPublisher: "", detail: "" };
  if (!isWebp(bytes)) return { ...base, detail: "el archivo no es un WebP (RIFF/WEBP)" };

  let vp8xFlags = null;
  let exif = null;
  for (const chunk of riffChunks(bytes)) {
    if (chunk.id === "VP8X" && chunk.size >= 1) vp8xFlags = bytes[chunk.dataStart];
    if (chunk.id === "EXIF") {
      exif = bytes.subarray(chunk.dataStart, chunk.dataEnd);
      break;
    }
  }
  const flag = vp8xFlags !== null && (vp8xFlags & 0x08) !== 0;
  if (!exif) {
    return { ...base, vp8xExifFlag: flag, detail: vp8xFlags === null ? "sin chunk VP8X" : "sin chunk EXIF" };
  }
  if (exif.length < 26 || exif[0] !== 0x49 || exif[1] !== 0x49 || exif[2] !== 0x2a || exif[3] !== 0) {
    return { ...base, vp8xExifFlag: flag, detail: "cabecera TIFF inválida en el chunk EXIF" };
  }
  try {
    const ifd = u32le(exif, 4);
    if (ifd + 16 > exif.length) return { ...base, vp8xExifFlag: flag, detail: "IFD fuera de rango" };
    const entry = ifd + 2;
    const count = u32le(exif, entry + 4);
    const valueOffset = u32le(exif, entry + 8);
    if (valueOffset + count > exif.length) {
      return { ...base, vp8xExifFlag: flag, detail: "valor EXIF fuera de rango" };
    }
    const parsed = JSON.parse(decoder.decode(exif.subarray(valueOffset, valueOffset + count)));
    return {
      present: true,
      vp8xExifFlag: flag,
      packId: String(parsed["sticker-pack-id"] ?? ""),
      packName: String(parsed["sticker-pack-name"] ?? ""),
      packPublisher: String(parsed["sticker-pack-publisher"] ?? ""),
      accessibilityText: String(parsed["accessibility-text"] ?? ""),
      detail: flag ? "bit EXIF de VP8X activo" : "bit EXIF de VP8X inactivo",
    };
  } catch (error) {
    return { ...base, vp8xExifFlag: flag, detail: `EXIF ilegible: ${error?.message || error}` };
  }
}
