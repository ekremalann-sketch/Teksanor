/** Türkiye telefonunu uluslararası biçime çevirir (0532… → 90532…); anlaşılamayan numarada null döner. */
export function internationalPhone(value: string | null | undefined): string | null {
  const text = String(value ?? "");
  const digits = text.replace(/\D/g, "");
  if (/^0[1-9]\d{9}$/.test(digits)) return `9${digits}`;
  if (/^[1-9]\d{9}$/.test(digits) && !text.trim().startsWith("+")) return `90${digits}`;
  if (/^90[1-9]\d{9}$/.test(digits)) return digits;
  if (/^00[1-9]\d{8,13}$/.test(digits)) return digits.slice(2);
  if (text.trim().startsWith("+") && digits.length >= 9 && digits.length <= 15) return digits;
  return null;
}
