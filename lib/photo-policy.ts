// T9: Saha fotoğrafı için ücretsiz güvenli yol. Tarama hizmeti (karar-sözleşme) bağlı değilken yalnız şu kabul edilir:
// telefonda tarayıcının canvas ile YENİDEN KODLADIĞI WebP (EXIF/konum ve gömülü içerik silinir), en çok 3 MB ve 4096 px.
// Sunucu dosyanın gerçekten tek parça RIFF/WEBP olduğunu ve boyutların sınır içinde olduğunu bayt düzeyinde doğrular.
// Tarama hizmeti tanımlıysa fotoğraf AYRICA taranır (yükleme yolu taramayı atlamaz).
export const PHOTO_MAX_BYTES = 3 * 1024 * 1024;
export const PHOTO_MAX_SIDE = 4096;

function u32le(b: Uint8Array, o: number) { return (b[o] | (b[o + 1] << 8) | (b[o + 2] << 16) | (b[o + 3] << 24)) >>> 0; }
function u32be(b: Uint8Array, o: number) { return ((b[o] << 24) | (b[o + 1] << 16) | (b[o + 2] << 8) | b[o + 3]) >>> 0; }
function u24le(b: Uint8Array, o: number) { return b[o] | (b[o + 1] << 8) | (b[o + 2] << 16); }
function u16be(b: Uint8Array, o: number) { return (b[o] << 8) | b[o + 1]; }

const SAFE_VP8X_SUBCHUNKS = new Set(["VP8 ", "VP8L", "ALPH", "ICCP"]);

/** WebP başlığından genişlik/yükseklik; geçersizse null. */
export function webpSize(buffer: ArrayBuffer): { width: number; height: number } | null {
  const b = new Uint8Array(buffer);
  if (b.length < 30) return null;
  const ascii = (o: number, n: number) => String.fromCharCode(...b.slice(o, o + n));
  if (ascii(0, 4) !== "RIFF" || ascii(8, 4) !== "WEBP") return null;
  if (u32le(b, 4) + 8 !== b.length) return null; // RIFF boyutu dosyayla birebir; sonda ek veri yok
  const chunk = ascii(12, 4);
  const size = u32le(b, 16);
  if (chunk === "VP8 ") {
    if (20 + size + (size & 1) !== b.length) return null;
    if ((b[20] & 0x01) !== 0) return null; // anahtar kare olmalı
    if (b[23] !== 0x9d || b[24] !== 0x01 || b[25] !== 0x2a) return null;
    return { width: (b[26] | (b[27] << 8)) & 0x3fff, height: (b[28] | (b[29] << 8)) & 0x3fff };
  }
  if (chunk === "VP8L") {
    if (20 + size + (size & 1) !== b.length) return null;
    if (b[20] !== 0x2f) return null;
    const bits = u32le(b, 21);
    if ((bits >>> 29) !== 0) return null; // sürüm alanı 0 olmalı
    return { width: (bits & 0x3fff) + 1, height: ((bits >> 14) & 0x3fff) + 1 };
  }
  if (chunk === "VP8X") {
    // Modern Chrome/Safari canvas çıktısı genişletilmiş VP8X kullanabilir (ALPH/ICCP + VP8/VP8L).
    // EXIF (0x08), XMP (0x04), animasyon (0x02) ve ayrılmış bitler güvenlik için reddedilir.
    if (size !== 10 || b.length < 38) return null;
    const flags = b[20];
    if ((flags & 0xcf) !== 0) return null; // Yalnız ALPH (0x10) ve ICCP (0x20) bayraklarına izin verilir
    if (b[21] !== 0 || b[22] !== 0 || b[23] !== 0) return null;
    const width = u24le(b, 24) + 1;
    const height = u24le(b, 27) + 1;
    let offset = 30;
    let hasImageChunk = false;
    while (offset < b.length) {
      if (offset + 8 > b.length) return null;
      const subTag = ascii(offset, 4);
      const subSize = u32le(b, offset + 4);
      if (!SAFE_VP8X_SUBCHUNKS.has(subTag)) return null;
      if (subTag === "VP8 " || subTag === "VP8L") hasImageChunk = true;
      const nextOffset = offset + 8 + subSize + (subSize & 1);
      if (nextOffset > b.length) return null;
      offset = nextOffset;
    }
    if (offset !== b.length || !hasImageChunk) return null;
    return { width, height };
  }
  return null;
}

/** PNG başlığından genişlik/yükseklik; geçersizse null. */
export function pngSize(buffer: ArrayBuffer): { width: number; height: number } | null {
  const b = new Uint8Array(buffer);
  if (b.length < 24) return null;
  if (b[0] !== 0x89 || b[1] !== 0x50 || b[2] !== 0x4e || b[3] !== 0x47 || b[4] !== 0x0d || b[5] !== 0x0a || b[6] !== 0x1a || b[7] !== 0x0a) {
    return null;
  }
  if (String.fromCharCode(b[12], b[13], b[14], b[15]) !== "IHDR") return null;
  const width = u32be(b, 16);
  const height = u32be(b, 20);
  return width > 0 && height > 0 ? { width, height } : null;
}

/** JPEG SOF işaretçisinden genişlik/yükseklik; geçersizse null. */
export function jpegSize(buffer: ArrayBuffer): { width: number; height: number } | null {
  const b = new Uint8Array(buffer);
  if (b.length < 12 || b[0] !== 0xff || b[1] !== 0xd8 || b[2] !== 0xff) return null;
  let offset = 2;
  while (offset + 4 <= b.length) {
    if (b[offset] !== 0xff) return null;
    while (offset < b.length && b[offset] === 0xff) offset++;
    if (offset >= b.length) return null;
    const marker = b[offset++];
    if (marker === 0xd9 || marker === 0xda) break; // EOI veya SOS
    if (marker === 0x01 || (marker >= 0xd0 && marker <= 0xd7)) continue;
    if (offset + 2 > b.length) return null;
    const len = u16be(b, offset);
    if (len < 2 || offset + len > b.length) return null;
    const isSof =
      (marker >= 0xc0 && marker <= 0xc3) ||
      (marker >= 0xc5 && marker <= 0xc7) ||
      (marker >= 0xc9 && marker <= 0xcb) ||
      (marker >= 0xcd && marker <= 0xcf);
    if (isSof) {
      if (len < 7 || offset + 7 > b.length) return null;
      const height = u16be(b, offset + 3);
      const width = u16be(b, offset + 5);
      return width > 0 && height > 0 ? { width, height } : null;
    }
    offset += len;
  }
  return null;
}

export function acceptPhoto(type: string, size: number, buffer: ArrayBuffer): { ok: true } | { ok: false; error: string } {
  if (size > PHOTO_MAX_BYTES) return { ok: false, error: "Fotoğraf 3 MB'tan büyük olamaz." };
  let dim: { width: number; height: number } | null = null;
  if (type === "image/webp") dim = webpSize(buffer);
  else if (type === "image/png") dim = pngSize(buffer);
  else if (type === "image/jpeg") dim = jpegSize(buffer);
  else return { ok: false, error: "Yalnızca WebP, JPEG veya PNG saha fotoğrafı yüklenebilir." };
  if (!dim || !dim.width || !dim.height) return { ok: false, error: "Fotoğraf geçerli bir görsel biçiminde değil." };
  if (dim.width > PHOTO_MAX_SIDE || dim.height > PHOTO_MAX_SIDE) return { ok: false, error: "Fotoğraf boyutu çok büyük." };
  return { ok: true };
}
