import { maskPII } from "./pii";

/** Gerekçe/teyit notu gerçekten bir açıklama mı? Noktalama, tek harf tekrarı veya yalnız rakam kabul edilmez. */
export function isMeaningfulNote(value: string | null | undefined, minimum = 10): boolean {
  const text = String(value ?? "").trim();
  if (text.length < minimum) return false;
  const words = text.match(/\p{L}{2,}/gu) ?? [];
  const letters = new Set((text.toLocaleLowerCase("tr-TR").match(/\p{L}/gu) ?? []));
  return words.length >= 2 && letters.size >= 5;
}

export function maskIban(value: string | null | undefined): string {
  if (!value) return "yok";
  return value.length <= 10 ? `${value.slice(0, 4)}****` : `${value.slice(0, 4)}****${value.slice(-4)}`;
}

/** Denetim kaydına yazılacak serbest metinden IBAN, kimlik, telefon ve e-posta gizlenir. */
export function safeNote(value: string): string {
  return maskPII(value.replace(/\bTR[\s-]?\d{2}(?:[\s-]?\d){22}\b|\b[A-Z]{2}\d{2}[A-Z0-9]{11,30}\b/gi, "[IBAN_MASKELI]"));
}
