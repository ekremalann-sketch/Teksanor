// Saha fotoğrafı kuralı. Tarama hizmeti bağlı değilken yalnız şu kabul edilir: telefonda tarayıcının canvas ile
// YENİDEN KODLADIĞI ve ek bilgileri temizlenmiş WebP, JPEG veya PNG; en çok 3 MB ve 4096 px.
// Sunucu dosyayı baştan sona parça parça okur. Konum (EXIF/GPS), XMP, yorum, metin, renk profili gibi görsel
// olmayan her parça ve dosya sonuna eklenmiş her veri reddedilir. Tarama hizmeti tanımlıysa fotoğraf AYRICA taranır.
export const PHOTO_MAX_BYTES = 3 * 1024 * 1024;
export const PHOTO_MAX_SIDE = 4096;

type Size = { width: number; height: number };
type Options = { allowMetadata?: boolean };

function u32le(b: Uint8Array, o: number) { return (b[o] | (b[o + 1] << 8) | (b[o + 2] << 16) | (b[o + 3] << 24)) >>> 0; }
function u32be(b: Uint8Array, o: number) { return ((b[o] << 24) | (b[o + 1] << 16) | (b[o + 2] << 8) | b[o + 3]) >>> 0; }
function u24le(b: Uint8Array, o: number) { return b[o] | (b[o + 1] << 8) | (b[o + 2] << 16); }
function u16be(b: Uint8Array, o: number) { return (b[o] << 8) | b[o + 1]; }
function ascii(b: Uint8Array, o: number, n: number) { return String.fromCharCode(...b.subarray(o, o + n)); }

/** Tek bir VP8/VP8L parçasının iç başlığından boyut; geçersizse null. */
function webpFrameSize(b: Uint8Array, tag: string, data: number, size: number): Size | null {
  if (tag === "VP8 ") {
    if (size < 10 || (b[data] & 0x01) !== 0) return null; // anahtar kare olmalı
    if (b[data + 3] !== 0x9d || b[data + 4] !== 0x01 || b[data + 5] !== 0x2a) return null;
    return { width: (b[data + 6] | (b[data + 7] << 8)) & 0x3fff, height: (b[data + 8] | (b[data + 9] << 8)) & 0x3fff };
  }
  if (size < 6 || b[data] !== 0x2f) return null;
  const bits = u32le(b, data + 1);
  if (bits >>> 29 !== 0) return null; // sürüm alanı 0 olmalı
  return { width: (bits & 0x3fff) + 1, height: ((bits >> 14) & 0x3fff) + 1 };
}

/** WebP genişlik/yükseklik; yapı bozuksa, ek veri veya görsel dışı parça varsa null. */
export function webpSize(buffer: ArrayBuffer, options: Options = {}): Size | null {
  const b = new Uint8Array(buffer);
  if (b.length < 26 || ascii(b, 0, 4) !== "RIFF" || ascii(b, 8, 4) !== "WEBP" || u32le(b, 4) + 8 !== b.length) return null;
  const first = ascii(b, 12, 4);
  let canvas: Size | null = null;
  let offset = 12;
  if (first === "VP8X") {
    if (u32le(b, 16) !== 10 || b.length < 38) return null;
    // Yalnız saydamlık bayrağına izin verilir; renk profili, EXIF, XMP ve animasyon bayrakları reddedilir.
    if (!options.allowMetadata && (b[20] & ~0x10) !== 0) return null;
    if (b[21] || b[22] || b[23]) return null;
    canvas = { width: u24le(b, 24) + 1, height: u24le(b, 27) + 1 };
    offset = 30;
  }
  let image: Size | null = null;
  while (offset < b.length) {
    if (offset + 8 > b.length) return null;
    const tag = ascii(b, offset, 4);
    const size = u32le(b, offset + 4);
    const next = offset + 8 + size + (size & 1);
    if (next > b.length) return null;
    if (tag === "VP8 " || tag === "VP8L") {
      if (image) return null; // ikinci görüntü gizlenemez
      image = webpFrameSize(b, tag, offset + 8, size);
      if (!image) return null;
    } else if (!(tag === "ALPH" && canvas && !image) && !options.allowMetadata) return null;
    offset = next;
  }
  if (!image) return null;
  if (canvas && (canvas.width !== image.width || canvas.height !== image.height)) return null;
  return image;
}

let crcTable: Uint32Array | null = null;
function crc32(b: Uint8Array, from: number, to: number) {
  if (!crcTable) {
    crcTable = new Uint32Array(256);
    for (let n = 0; n < 256; n++) {
      let c = n;
      for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
      crcTable[n] = c >>> 0;
    }
  }
  let c = 0xffffffff;
  for (let i = from; i < to; i++) c = crcTable[(c ^ b[i]) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}

const PNG_IMAGE_CHUNKS = new Set(["IHDR", "PLTE", "IDAT", "IEND", "tRNS", "sRGB", "gAMA", "cHRM", "sBIT", "pHYs"]);

/** PNG genişlik/yükseklik; parça zinciri, sağlama toplamı veya son bozuksa null. */
export function pngSize(buffer: ArrayBuffer, options: Options = {}): Size | null {
  const b = new Uint8Array(buffer);
  if (b.length < 45 || ![0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a].every((v, i) => b[i] === v)) return null;
  let offset = 8;
  let size: Size | null = null;
  let hasData = false;
  while (offset + 12 <= b.length) {
    const length = u32be(b, offset);
    const tag = ascii(b, offset + 4, 4);
    const end = offset + 12 + length;
    if (end > b.length || !/^[A-Za-z]{4}$/.test(tag)) return null;
    if (u32be(b, end - 4) !== crc32(b, offset + 4, end - 4)) return null;
    if (!options.allowMetadata && !PNG_IMAGE_CHUNKS.has(tag)) return null;
    if (tag === "IHDR") {
      if (size || length !== 13) return null;
      size = { width: u32be(b, offset + 8), height: u32be(b, offset + 12) };
    } else if (!size) return null;
    if (tag === "IDAT" && length > 0) hasData = true;
    if (tag === "IEND") return length === 0 && end === b.length && hasData && size && size.width > 0 && size.height > 0 ? size : null;
    offset = end;
  }
  return null;
}

type JpegSegment = { marker: number; start: number; end: number };

/** JPEG'i işaretçi işaretçi gezer; yapı bozuksa veya EOI'den sonra veri varsa null. */
function jpegSegments(b: Uint8Array): { size: Size; segments: JpegSegment[] } | null {
  if (b.length < 20 || b[0] !== 0xff || b[1] !== 0xd8) return null;
  const segments: JpegSegment[] = [];
  let size: Size | null = null;
  let scans = 0;
  let offset = 2;
  while (offset < b.length) {
    const start = offset;
    if (b[offset] !== 0xff) return null;
    while (offset < b.length && b[offset] === 0xff) offset++;
    const marker = b[offset++];
    if (marker === undefined || marker === 0x00 || marker === 0xd8) return null;
    if (marker === 0xd9) return offset === b.length && size && scans ? { size, segments } : null;
    if (marker === 0x01 || (marker >= 0xd0 && marker <= 0xd7)) return null;
    if (offset + 2 > b.length) return null;
    const length = u16be(b, offset);
    if (length < 2 || offset + length > b.length) return null;
    if (marker >= 0xc0 && marker <= 0xcf && marker !== 0xc4 && marker !== 0xc8 && marker !== 0xcc) {
      if (size || length < 8) return null;
      size = { height: u16be(b, offset + 3), width: u16be(b, offset + 5) };
      if (!size.width || !size.height) return null;
    }
    offset += length;
    if (marker === 0xda) {
      if (!size) return null;
      scans++;
      // Sıkıştırılmış görüntü verisi: 0xFF00 kaçışı ve yeniden başlatma işaretçileri dışında 0xFF yeni parçadır.
      while (offset < b.length) {
        if (b[offset] !== 0xff) { offset++; continue; }
        const next = b[offset + 1];
        if (next === 0x00 || (next !== undefined && next >= 0xd0 && next <= 0xd7)) { offset += 2; continue; }
        break;
      }
    }
    segments.push({ marker, start, end: offset });
  }
  return null;
}

/** Görüntüyü çizmek için gerekli olmayan parça mı? (EXIF/XMP, renk profili, yorum, üretici bilgisi) */
function isJpegMetadata(b: Uint8Array, segment: JpegSegment) {
  if (segment.marker === 0xfe) return true;
  if (segment.marker < 0xe0 || segment.marker > 0xef) return false;
  if (segment.marker === 0xe0) return !(segment.end - segment.start === 18 && ascii(b, segment.start + 4, 4) === "JFIF");
  if (segment.marker === 0xee) return !(segment.end - segment.start === 16 && ascii(b, segment.start + 4, 5) === "Adobe");
  return true;
}

/** JPEG genişlik/yükseklik; ek bilgi veya ek veri varsa null. */
export function jpegSize(buffer: ArrayBuffer, options: Options = {}): Size | null {
  const b = new Uint8Array(buffer);
  const parsed = jpegSegments(b);
  if (!parsed) return null;
  if (!options.allowMetadata && parsed.segments.some((segment) => isJpegMetadata(b, segment))) return null;
  return parsed.size;
}

/**
 * Tarayıcının ürettiği JPEG'ten görsel olmayan parçaları çıkarır. iPhone tarayıcısı canvas çıktısına
 * EXIF ve üretici parçaları ekler; sunucu bunları reddettiği için yüklemeden önce burada temizlenir.
 */
export function stripJpegMetadata(buffer: ArrayBuffer): ArrayBuffer | null {
  const b = new Uint8Array(buffer);
  const parsed = jpegSegments(b);
  if (!parsed) return null;
  const kept = parsed.segments.filter((segment) => !isJpegMetadata(b, segment));
  const out = new Uint8Array(4 + kept.reduce((sum, segment) => sum + segment.end - segment.start, 0));
  out.set([0xff, 0xd8]);
  let offset = 2;
  for (const segment of kept) { out.set(b.subarray(segment.start, segment.end), offset); offset += segment.end - segment.start; }
  out.set([0xff, 0xd9], offset);
  return out.buffer;
}

/** Genişletilmiş WebP'yi (renk profili taşıyabilir) yalnız görüntü parçasından oluşan yalın WebP'ye çevirir. */
export function stripWebpMetadata(buffer: ArrayBuffer): ArrayBuffer | null {
  const b = new Uint8Array(buffer);
  if (!webpSize(buffer, { allowMetadata: true })) return null;
  if (ascii(b, 12, 4) !== "VP8X") return buffer;
  let offset = 30;
  while (offset + 8 <= b.length) {
    const tag = ascii(b, offset, 4);
    const size = u32le(b, offset + 4);
    const end = offset + 8 + size + (size & 1);
    if (tag === "ALPH") return null; // saydamlık ayrı parçadaysa yalınlaştırılamaz; çağıran JPEG'e geçer
    if (tag === "VP8 " || tag === "VP8L") {
      const out = new Uint8Array(12 + end - offset);
      out.set(b.subarray(0, 12));
      out.set(b.subarray(offset, end), 12);
      new DataView(out.buffer).setUint32(4, out.length - 8, true);
      return out.buffer;
    }
    offset = end;
  }
  return null;
}

/** Tür bağımsız yapısal denetim; kurumsal logo da bunu kullanır (logoda ek bilgiye izin verilir). */
export function imageSize(type: string, buffer: ArrayBuffer, options: Options = {}): Size | null {
  if (type === "image/webp") return webpSize(buffer, options);
  if (type === "image/png") return pngSize(buffer, options);
  if (type === "image/jpeg") return jpegSize(buffer, options);
  return null;
}

export function acceptPhoto(type: string, size: number, buffer: ArrayBuffer): { ok: true } | { ok: false; error: string } {
  if (size > PHOTO_MAX_BYTES) return { ok: false, error: "Fotoğraf 3 MB'tan büyük olamaz." };
  if (!["image/webp", "image/png", "image/jpeg"].includes(type)) return { ok: false, error: "Yalnızca WebP, JPEG veya PNG saha fotoğrafı yüklenebilir." };
  const dim = imageSize(type, buffer);
  if (!dim) {
    return imageSize(type, buffer, { allowMetadata: true })
      ? { ok: false, error: "Fotoğraf konum veya cihaz bilgisi taşıyor. Fotoğrafı servis ekranındaki düğmeyle ekleyin; bilgiler yüklemeden önce silinir." }
      : { ok: false, error: "Fotoğraf geçerli bir görsel biçiminde değil." };
  }
  if (dim.width > PHOTO_MAX_SIDE || dim.height > PHOTO_MAX_SIDE) return { ok: false, error: "Fotoğraf boyutu çok büyük." };
  return { ok: true };
}
