import { ensureSchema, getDb } from "./db";
import { imageSize } from "./photo-policy";

export const MAX_LOGO_BYTES = 512 * 1024;
export const ALLOWED_LOGO_MIMES = ["image/png", "image/jpeg", "image/webp"] as const;
export type AllowedLogoMime = (typeof ALLOWED_LOGO_MIMES)[number];

export class BrandingValidationError extends Error {
  readonly status: number;
  constructor(message: string, status = 400) {
    super(message);
    this.status = status;
  }
}

export type OrganizationBranding = {
  organization_id: string;
  legal_name: string | null;
  tax_office: string | null;
  tax_number: string | null;
  address: string | null;
  logo_data_url: string | null;
  logo_mime: string | null;
  brand_color: string | null;
  signatory_name: string | null;
  signatory_title: string | null;
  bank_name: string | null;
  iban: string | null;
};

const DANGEROUS_EXT = /\.(svgz?|html?|xhtml|xml|js|mjs|cjs|php|exe|bat|cmd|sh)$/i;
const DANGEROUS_PREFIX = /^\s*(?:<\?xml|<svg\b|<!doctype|<html\b|<script\b|javascript:)/i;

export function detectSafeLogoMime(bytes: Uint8Array): AllowedLogoMime | null {
  if (bytes.length < 12) return null;
  // Reject any XML/SVG/HTML/script prefix outright.
  const headText = new TextDecoder("utf-8", { fatal: false }).decode(bytes.slice(0, 128));
  if (DANGEROUS_PREFIX.test(headText)) return null;

  if (bytes[0] === 0x89 && bytes[1] === 0x50 && bytes[2] === 0x4e && bytes[3] === 0x47) {
    return "image/png";
  }
  if (bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) {
    return "image/jpeg";
  }
  if (
    bytes[0] === 0x52 && bytes[1] === 0x49 && bytes[2] === 0x46 && bytes[3] === 0x46 &&
    bytes[8] === 0x57 && bytes[9] === 0x45 && bytes[10] === 0x42 && bytes[11] === 0x50
  ) {
    return "image/webp";
  }
  return null;
}

export function bytesToBase64(bytes: Uint8Array): string {
  let binary = "";
  const chunkSize = 0x8000;
  for (let i = 0; i < bytes.length; i += chunkSize) {
    binary += String.fromCharCode(...bytes.subarray(i, i + chunkSize));
  }
  return btoa(binary);
}

export function base64ToBytes(base64: string): Uint8Array {
  const cleaned = base64.replace(/\s+/g, "");
  if (!cleaned || !/^[A-Za-z0-9+/]*={0,2}$/.test(cleaned)) {
    throw new BrandingValidationError("Geçersiz base64 görsel verisi.", 400);
  }
  const binary = atob(cleaned);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) {
    bytes[i] = binary.charCodeAt(i);
  }
  return bytes;
}

export function parseDataUrlLogo(dataUrl: string): { declaredMime: string; bytes: Uint8Array } {
  const trimmed = dataUrl.trim();
  const match = /^data:([^;,]+);base64,([A-Za-z0-9+/=\s]+)$/i.exec(trimmed);
  if (!match) {
    throw new BrandingValidationError("Geçersiz görsel veri biçimi. Yalnız PNG, JPEG veya WebP desteklenir.", 400);
  }
  const declaredMime = match[1].toLowerCase().trim();
  if (declaredMime.includes("svg") || declaredMime.includes("html") || declaredMime.includes("javascript") || declaredMime.includes("xml")) {
    throw new BrandingValidationError("SVG, HTML veya aktif içerikli görseller güvenlik nedeniyle kabul edilmez.", 400);
  }
  const base64Body = match[2].replace(/\s+/g, "");
  const estimatedBytes = Math.floor((base64Body.length * 3) / 4);
  if (estimatedBytes > MAX_LOGO_BYTES + 4) {
    throw new BrandingValidationError("Logo boyutu en fazla 512 KB olabilir.", 413);
  }
  const bytes = base64ToBytes(base64Body);
  return { declaredMime, bytes };
}

export function validateLogoUpload(
  bytes: Uint8Array,
  declaredMime?: string | null,
  fileName?: string | null,
): { mime: AllowedLogoMime; dataUrl: string; sizeBytes: number } {
  if (fileName && DANGEROUS_EXT.test(fileName.trim())) {
    throw new BrandingValidationError("SVG, HTML veya çalıştırılabilir dosya türlerine izin verilmez.", 400);
  }
  const normalizedDeclared = declaredMime?.toLowerCase().trim() || null;
  if (
    normalizedDeclared &&
    (normalizedDeclared.includes("svg") || normalizedDeclared.includes("html") || normalizedDeclared.includes("javascript") || normalizedDeclared.includes("xml"))
  ) {
    throw new BrandingValidationError("SVG, HTML veya aktif içerikli dosya türlerine izin verilmez.", 400);
  }
  if (!bytes.length) {
    throw new BrandingValidationError("Boş logo dosyası yüklenemez.", 400);
  }
  if (bytes.length > MAX_LOGO_BYTES) {
    throw new BrandingValidationError("Logo boyutu en fazla 512 KB olabilir.", 413);
  }

  const detectedMime = detectSafeLogoMime(bytes);
  if (!detectedMime) {
    throw new BrandingValidationError("Yalnızca geçerli PNG, JPEG veya WebP logo dosyaları kabul edilir.", 400);
  }
  if (normalizedDeclared && normalizedDeclared !== detectedMime && !(normalizedDeclared === "image/jpg" && detectedMime === "image/jpeg")) {
    throw new BrandingValidationError("Dosya içeriği bildirilen görsel türüyle eşleşmiyor.", 400);
  }

  // İlk baytlar yeterli değildir: dosya baştan sona geçerli bir görsel olmalı ve sonunda ek veri taşımamalı.
  const exact = bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) as ArrayBuffer;
  const dimensions = imageSize(detectedMime, exact, { allowMetadata: true });
  if (!dimensions || dimensions.width > 6000 || dimensions.height > 6000) {
    throw new BrandingValidationError("Logo dosyası bozuk veya geçerli bir görsel değil. PNG, JPEG ya da WebP olarak yeniden kaydedip deneyin.", 400);
  }

  const dataUrl = `data:${detectedMime};base64,${bytesToBase64(bytes)}`;
  return { mime: detectedMime, dataUrl, sizeBytes: bytes.length };
}

export function validateBrandColor(value: unknown): string | null {
  const raw = String(value ?? "").trim();
  if (!raw) return null;
  if (!/^#[0-9A-Fa-f]{6}$/.test(raw)) {
    throw new BrandingValidationError("Marka rengi geçerli bir 6 haneli hex kodu olmalıdır (örn. #0A172A).", 400);
  }
  return raw.toUpperCase();
}

export function normalizeIban(value: unknown): string | null {
  const raw = String(value ?? "").replace(/[\s-]+/g, "").toUpperCase();
  if (!raw) return null;
  if (!/^[A-Z]{2}\d{2}[A-Z0-9]{11,30}$/.test(raw)) {
    throw new BrandingValidationError("Geçerli bir IBAN girin (örn. TR330006100519786457841326).", 400);
  }
  if (raw.startsWith("TR") && !/^TR\d{24}$/.test(raw)) {
    throw new BrandingValidationError("Türkiye IBAN numarası TR ile başlayıp 26 karakter olmalıdır.", 400);
  }
  // ISO 13616 MOD-97-10 checksum
  const rearranged = raw.slice(4) + raw.slice(0, 4);
  let remainder = 0;
  for (const ch of rearranged) {
    const digits = ch >= "A" && ch <= "Z" ? String(ch.charCodeAt(0) - 55) : ch;
    for (const d of digits) {
      remainder = (remainder * 10 + Number(d)) % 97;
    }
  }
  if (remainder !== 1) {
    throw new BrandingValidationError("IBAN kontrol basamakları geçersiz.", 400);
  }
  return raw;
}

export function formatIban(iban: string | null | undefined): string {
  if (!iban) return "";
  return iban.replace(/(.{4})/g, "$1 ").trim();
}

export async function getOrganizationBranding(organizationId: string, fallbackName?: string): Promise<OrganizationBranding> {
  await ensureSchema();
  const row = await getDb()
    .prepare(
      `SELECT organization_id, legal_name, tax_office, tax_number, address,
              logo_data_url, logo_mime, brand_color, signatory_name, signatory_title, bank_name, iban
       FROM organization_profiles WHERE organization_id = ?`,
    )
    .bind(organizationId)
    .first<OrganizationBranding>();

  return {
    organization_id: organizationId,
    legal_name: row?.legal_name ?? fallbackName ?? null,
    tax_office: row?.tax_office ?? null,
    tax_number: row?.tax_number ?? null,
    address: row?.address ?? null,
    logo_data_url: row?.logo_data_url ?? null,
    logo_mime: row?.logo_mime ?? null,
    brand_color: row?.brand_color ?? null,
    signatory_name: row?.signatory_name ?? null,
    signatory_title: row?.signatory_title ?? null,
    bank_name: row?.bank_name ?? null,
    iban: row?.iban ?? null,
  };
}

/** Banka hesabını görebilen yetki profilleri: ödeme alan ve firma bilgisini yöneten roller. */
export const BANK_VIEW_PROFILES: readonly string[] = ["owner", "company_admin", "ceo", "finance"];

/** Banka ve IBAN bilgisi yalnız yetkili profillere döner; diğer çalışanlar logo ve unvanı görür. */
export function withoutBankDetails<T extends { iban?: unknown; bank_name?: unknown }>(profile: T): T {
  return { ...profile, iban: null, bank_name: null };
}
